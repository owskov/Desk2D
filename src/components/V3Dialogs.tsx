import React, { useEffect, useMemo, useRef, useState } from 'react';
import { DEG2RAD, Point2D } from '@geom/index';
import {
  compareResultToCsv,
  exportMultiLayoutPdf,
  filterCompareResult,
  parseAutoCadPlotStyleFile,
  serializeCtbFile,
  serializeStbFile,
  summarizePdfExportSimplifications,
} from '@export/index';
import {
  addAttributeDefToBlock,
  applyTextStyleToDoc,
  bindXrefIntoDocument,
  BlockAttributeDef,
  CadDocument,
  CadEntity,
  clearRecentSymbolIds,
  compareDrawings,
  computeBlockLocalBounds,
  countDrawingObjects,
  createCountTableEntity,
  createId,
  createToleranceEntity,
  dataExtractionToCsv,
  dataExtractionToTable,
  DimensionalConstraintKind,
  DimStyle,
  DwgCompareResult,
  ExpandedSymbolCategory,
  ExpandedSymbolItem,
  extractDrawingData,
  GDT_SYMBOL_CHAR,
  GdtSymbol,
  GeometricConstraintKind,
  importCompareEntities,
  insertExpandedSymbolsBatch,
  LayoutConfig,
  makeBaseProps,
  PAPER_SIZES_MM,
  PaperSizeName,
  PaperViewport,
  ParametricConstraint,
  PlotStyleEntry,
  readRecentSymbolIds,
  recordRecentSymbolIds,
  removeAttributeDefFromBlock,
  restoreLayerState,
  saveLayerState,
  searchSymbolLibrary,
  spellCheckDocument,
  SymbolBatchLayout,
  syncBlockAttributes,
  TextStyle,
  ToleranceEntity,
  TraceOverlay,
  updateInsertAttributes,
  upsertDimStyle,
  UserParameter,
} from '@core/index';
import { SymbolSvgPreview } from './SymbolPreview';
import { autoConstrainEntities, deleteConstraintsForEntities, resolveParameters, solveConstraints } from '@parametric/index';
import { evaluateFieldText, HostHistoryState, refreshDocumentFields, runAutoLisp, runCadScript, UndoControlMode } from '@scripting/index';

export type V3DialogName =
  | 'parameters'
  | 'constraints'
  | 'scripting'
  | 'compare'
  | 'count'
  | 'extract'
  | 'palettes'
  | 'tolerance'
  | 'styles'
  | 'xref'
  | 'trace'
  | 'layouts'
  | 'spell'
  | 'aliases'
  | 'field'
  | 'attributes';

export interface V3DialogsProps {
  dialog: V3DialogName;
  initialTab?: string;
  doc: CadDocument;
  otherDocs: CadDocument[];
  selectedIds: Set<string>;
  cursorWorld: Point2D;
  onClose: () => void;
  onCommitDoc: (patch: (d: CadDocument) => CadDocument, pushUndo?: boolean) => void;
  onLog: (lines: string[]) => void;
  onSelectIds: (ids: Set<string>) => void;
  onAttachXrefFile: () => void;
  onReloadXrefFile?: (xrefId: string) => void;
  lispEnv?: Map<string, unknown>;
  undoStack?: CadDocument[];
  redoStack?: CadDocument[];
  hostHistory?: HostHistoryState;
  onApplyScriptHistory?: (
    doc: CadDocument,
    undoStack: CadDocument[],
    redoStack: CadDocument[],
    undoMeta?: { undoGroupStarts?: number[]; undoMarks?: number[]; undoControl?: UndoControlMode; undoAuto?: boolean },
  ) => void;
  onUpdateUndoMeta?: (undoMeta: { undoGroupStarts?: number[]; undoMarks?: number[]; undoControl?: UndoControlMode; undoAuto?: boolean }) => void;
  onRegisterLispCommands?: (cmds: Record<string, string>, nextEnv: Map<string, unknown>) => void;
  onSetCompareOverlay: (res: DwgCompareResult | null) => void;
  onDownloadBlob: (blob: Blob, filename: string) => void;
  onRunHostAction?: (action: string, overrideDoc?: CadDocument, keepDirty?: boolean) => void;
  onEnterBedit?: (blockName: string) => void;
  exportDoc?: CadDocument;
}

const GEOM_KINDS: GeometricConstraintKind[] = [
  'horizontal', 'vertical', 'parallel', 'perpendicular', 'coincident',
  'collinear', 'concentric', 'tangent', 'equal', 'symmetric', 'smooth', 'fix',
];
const DIM_KINDS: DimensionalConstraintKind[] = [
  'distance', 'horizontalDist', 'verticalDist', 'radius', 'diameter', 'angle',
];

export const V3Dialogs: React.FC<V3DialogsProps> = (props) => {
  switch (props.dialog) {
    case 'parameters': return <ParametersModal {...props} />;
    case 'constraints': return <ConstraintsModal {...props} />;
    case 'scripting': return <ScriptingModal {...props} />;
    case 'compare': return <CompareModal {...props} />;
    case 'count': return <CountModal {...props} />;
    case 'extract': return <ExtractModal {...props} />;
    case 'palettes': return <PalettesModal {...props} />;
    case 'tolerance': return <ToleranceModal {...props} />;
    case 'styles': return <StylesModal {...props} />;
    case 'xref': return <XrefModal {...props} />;
    case 'trace': return <TraceModal {...props} />;
    case 'layouts': return <LayoutsModal {...props} />;
    case 'spell': return <SpellModal {...props} />;
    case 'aliases': return <AliasesModal {...props} />;
    case 'field': return <FieldModal {...props} />;
    case 'attributes': return <AttributesModal {...props} />;
  }
};

const ParametersModal: React.FC<V3DialogsProps> = ({ doc, selectedIds, onClose, onCommitDoc, onLog }) => {
  const [name, setName] = useState(`d${(doc.parameters?.length ?? 0) + 1}`);
  const [expr, setExpr] = useState('100');
  const [formError, setFormError] = useState<string | null>(null);
  const params = doc.parameters ?? [];
  const constraints = doc.constraints ?? [];
  const { resolved, errors } = useMemo(() => resolveParameters(params), [params]);

  const addParam = () => {
    const clean = name.trim();
    if (!clean) {
      setFormError('Parameter name cannot be empty.');
      return;
    }
    const exprClean = expr.trim() || '0';
    const candidate: UserParameter[] = [
      ...params.filter((p) => p.name !== clean),
      { name: clean, expression: exprClean, value: 0 },
    ];
    const validation = resolveParameters(candidate);
    if (validation.errors.length > 0) {
      setFormError(validation.errors.join(' | '));
      return;
    }
    setFormError(null);
    onCommitDoc((d) => {
      const next: UserParameter[] = [
        ...(d.parameters ?? []).filter((p) => p.name !== clean),
        { name: clean, expression: exprClean, value: 0 },
      ];
      const r = resolveParameters(next);
      return solveConstraints({ ...d, parameters: r.resolved }).doc;
    }, true);
    setName(`d${params.length + 2}`);
    onLog([`PARAMETERS: Added variable "${clean} = ${exprClean}" and solved constraints.`]);
  };

  return (
    <>
      <div className="modal-header">
        <h3>Parameters & 2D Constraints Manager (PAR)</h3>
        <button type="button" onClick={onClose} aria-label="Close dialog" title="Close (Esc)">✕</button>
      </div>
      <div className="modal-body">
        <div className="prop-section-title">User Variables & Equations</div>
        <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
          <input
            type="text"
            style={{ width: 90 }}
            value={name}
            onChange={(e) => { setName(e.target.value); setFormError(null); }}
            placeholder="Name"
          />
          <input
            type="text"
            style={{ flex: 1 }}
            value={expr}
            onChange={(e) => { setExpr(e.target.value); setFormError(null); }}
            placeholder="Expression (e.g. d1 * 2 + 10)"
          />
          <button type="button" className="btn-primary" onClick={addParam}>+ Set</button>
        </div>
        {(formError || errors.length > 0) && (
          <div style={{ color: 'var(--red)', fontSize: 11, marginBottom: 6 }}>
            {[formError, ...errors].filter(Boolean).join(' | ')}
          </div>
        )}
        {resolved.length === 0 ? (
          <p className="prop-hint">No user parameters yet. Define named equations like <code>w = 120</code> or <code>h = w * 0.5</code>.</p>
        ) : (
          <table className="help-table" style={{ marginBottom: 10 }}>
            <thead><tr><th>Name</th><th>Expression</th><th>Value</th><th /></tr></thead>
            <tbody>
              {resolved.map((p) => (
                <tr key={p.name}>
                  <td><code>{p.name}</code></td>
                  <td><code>{p.expression}</code></td>
                  <td><strong>{Number.isFinite(p.value) ? p.value.toFixed(3) : 'ERR'}</strong></td>
                  <td>
                    <button
                      type="button"
                      className="mini-btn"
                      onClick={() => onCommitDoc((d) => ({ ...d, parameters: (d.parameters ?? []).filter((x) => x.name !== p.name) }), true)}
                    >
                      ×
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        <div className="prop-section-title">Active 2D Constraints ({constraints.length})</div>
        <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
          <button
            type="button"
            className="mini-btn accent"
            onClick={() => {
              const res = solveConstraints(doc);
              onCommitDoc(() => res.doc, true);
              onLog([`SOLVER: ${res.satisfiedCount}/${res.totalCount} constraints satisfied (${res.iterations} iter, maxErr=${res.maxError.toFixed(4)}).`]);
            }}
          >
            Solve All Constraints
          </button>
          <button
            type="button"
            className="mini-btn"
            onClick={() => {
              const ids = selectedIds.size > 0 ? [...selectedIds] : doc.entities.map((e) => e.id);
              const found = autoConstrainEntities(doc, ids);
              onCommitDoc((d) => solveConstraints({ ...d, constraints: [...(d.constraints ?? []), ...found] }).doc, true);
              onLog([`AUTOCONSTRAINT: Added ${found.length} geometric constraint(s).`]);
            }}
          >
            Auto-Constrain ({selectedIds.size || 'All'})
          </button>
          <button
            type="button"
            className="mini-btn"
            onClick={() => {
              onCommitDoc((d) => deleteConstraintsForEntities(d), true);
              onLog(['DELCONSTRAINT: Cleared all constraints.']);
            }}
          >
            Clear All
          </button>
        </div>
        {constraints.length > 0 && (
          <div style={{ maxHeight: 150, overflowY: 'auto' }}>
            <table className="help-table">
              <thead><tr><th>Kind</th><th>Category</th><th>Entities</th><th>Expr / Value</th><th /></tr></thead>
              <tbody>
                {constraints.map((c) => (
                  <tr key={c.id}>
                    <td><code>{c.kind}</code></td>
                    <td>{c.category}</td>
                    <td>{c.entityIds.length}</td>
                    <td>{c.expression ?? (c.targetValue !== undefined ? c.targetValue.toFixed(2) : '—')}</td>
                    <td>
                      <button
                        type="button"
                        className="mini-btn"
                        onClick={() => onCommitDoc((d) => ({ ...d, constraints: (d.constraints ?? []).filter((x) => x.id !== c.id) }), true)}
                      >
                        ×
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <div className="modal-footer">
        <button type="button" className="btn-primary" onClick={onClose}>Close</button>
      </div>
    </>
  );
};

const ConstraintsModal: React.FC<V3DialogsProps> = ({ initialTab, selectedIds, onClose, onCommitDoc, onLog }) => {
  const [cat, setCat] = useState<'geometric' | 'dimensional'>(initialTab === 'dim' ? 'dimensional' : 'geometric');
  const [gKind, setGKind] = useState<GeometricConstraintKind>('horizontal');
  const [dKind, setDKind] = useState<DimensionalConstraintKind>('distance');
  const [expr, setExpr] = useState('100');
  const [paramName, setParamName] = useState('');
  const ids = [...selectedIds];

  const apply = () => {
    if (ids.length === 0) {
      onLog(['Select 1 or 2 objects first before applying a constraint.']);
      return;
    }
    const c: ParametricConstraint = {
      id: createId('con'),
      category: cat,
      kind: cat === 'geometric' ? gKind : dKind,
      entityIds: ids.slice(0, 3),
      ...(cat === 'dimensional'
        ? {
            expression: expr.trim() || '50',
            targetValue: Number.isFinite(Number(expr)) ? Number(expr) : undefined,
            parameterName: paramName.trim() || undefined,
          }
        : {}),
    };
    onCommitDoc((d) => {
      const next = { ...d, constraints: [...(d.constraints ?? []), c] };
      return solveConstraints(next).doc;
    }, true);
    onLog([`CONSTRAINT: Applied ${c.kind} to ${c.entityIds.length} object(s) and solved.`]);
    onClose();
  };

  return (
    <>
      <div className="modal-header">
        <h3>Apply 2D Parametric Constraint (GCON / DCON)</h3>
        <button type="button" onClick={onClose} aria-label="Close dialog" title="Close (Esc)">✕</button>
      </div>
      <div className="modal-body grid-2">
        <div className="span-2 mini-row">
          <button type="button" className={`mini-btn ${cat === 'geometric' ? 'accent' : ''}`} onClick={() => setCat('geometric')}>
            Geometric (GCON)
          </button>
          <button type="button" className={`mini-btn ${cat === 'dimensional' ? 'accent' : ''}`} onClick={() => setCat('dimensional')}>
            Dimensional (DCON)
          </button>
        </div>
        <p className="span-2 prop-hint">Selected entities: <strong>{ids.length}</strong> (1 for Fix/Horiz/Vert/Radius/Diameter, 2 for Coincident/Parallel/Perp/Tangent/Equal/Distance/Angle).</p>
        {cat === 'geometric' ? (
          <label className="span-2">
            Geometric Constraint Type
            <select value={gKind} onChange={(e) => setGKind(e.target.value as GeometricConstraintKind)}>
              {GEOM_KINDS.map((k) => <option key={k} value={k}>{k.toUpperCase()}</option>)}
            </select>
          </label>
        ) : (
          <>
            <label>
              Dimensional Type
              <select value={dKind} onChange={(e) => setDKind(e.target.value as DimensionalConstraintKind)}>
                {DIM_KINDS.map((k) => <option key={k} value={k}>{k.toUpperCase()}</option>)}
              </select>
            </label>
            <label>
              Value or Formula
              <input type="text" value={expr} onChange={(e) => setExpr(e.target.value)} placeholder="e.g. 100 or d1*2" />
            </label>
            <label className="span-2">
              Optional Parameter Name
              <input type="text" value={paramName} onChange={(e) => setParamName(e.target.value)} placeholder="e.g. width" />
            </label>
          </>
        )}
      </div>
      <div className="modal-footer">
        <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
        <button type="button" className="btn-primary" disabled={ids.length === 0} onClick={apply}>
          Apply & Solve
        </button>
      </div>
    </>
  );
};

const ScriptingModal: React.FC<V3DialogsProps> = ({ initialTab, doc, lispEnv, undoStack, redoStack, hostHistory, onApplyScriptHistory, onUpdateUndoMeta, onClose, onCommitDoc, onLog, onRegisterLispCommands, onRunHostAction }) => {
  const [mode, setMode] = useState<'lisp' | 'scr'>(initialTab === 'scr' ? 'scr' : 'lisp');
  const [code, setCode] = useState(
    initialTab === 'scr'
      ? `; CAD .SCR batch script\nLINE 0,0 200,0 200,100 0,100 C\nCIRCLE 100,50 30\n`
      : `; CAD LISP Example: Draw 5 concentric circles\n(setq r 20)\n(repeat 5\n  (command "CIRCLE" '(0 0) r)\n  (setq r (+ r 15))\n)\n(princ "Created 5 concentric circles!")`,
  );
  const [output, setOutput] = useState<string[]>([]);
  const [hasError, setHasError] = useState(false);

  const loadSample = (which: 'lisp' | 'scr') => {
    setMode(which);
    setHasError(false);
    if (which === 'lisp') {
      setCode(
        `; CAD LISP Example: Parametric bolt circle\n(setq n 6 r 80 i 0)\n(repeat n\n  (setq ang (* i (/ (* 2 pi) n)))\n  (setq pt (polar '(0 0) ang r))\n  (command "CIRCLE" pt 10)\n  (setq i (1+ i))\n)\n(princ "Bolt circle generated!")`,
      );
    } else {
      setCode(`; CAD .SCR batch script\nLINE 0,0 200,0 200,100 0,100 C\nCIRCLE 100,50 30\n`);
    }
  };

  const handleLoadScriptFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (!f) return;
    if (f.name.toLowerCase().endsWith('.scr')) setMode('scr');
    else if (f.name.toLowerCase().endsWith('.lsp')) setMode('lisp');
    f.text().then((txt) => {
      setCode(txt);
      setOutput([`Loaded "${f.name}" (${txt.length} chars).`]);
      setHasError(false);
    });
    e.target.value = '';
  };

  const execute = () => {
    const resolvedHistory: HostHistoryState | undefined =
      hostHistory ?? (undoStack && redoStack ? { undoStack, redoStack } : undefined);
    if (mode === 'lisp') {
      const res = runAutoLisp(code, doc, lispEnv, resolvedHistory);
      if (res.error) {
        setHasError(true);
        setOutput([`ERROR: ${res.error}`, ...res.output]);
        onLog([`CAD LISP Error: ${res.error}`]);
        return;
      }
      setHasError(false);
      const undoMeta = res.undoMetaMutated
        ? { undoGroupStarts: res.undoGroupStarts, undoMarks: res.undoMarks, undoControl: res.undoControl, undoAuto: res.undoAuto }
        : undefined;
      if (res.hostHistoryMutated && res.undoStack && res.redoStack && onApplyScriptHistory) {
        onApplyScriptHistory(res.doc, res.undoStack, res.redoStack, undoMeta);
      } else {
        if (res.doc !== doc) onCommitDoc(() => res.doc, true);
        if (undoMeta && onUpdateUndoMeta) onUpdateUndoMeta(undoMeta);
      }
      if (onRegisterLispCommands) {
        const cmdMap: Record<string, string> = {};
        for (const cName of res.registeredCommands) {
          cmdMap[cName.toUpperCase()] = cName;
        }
        onRegisterLispCommands(cmdMap, res.env);
      }
      const hostActions = res.requestedHostActions ?? (res.requestedActions ?? []).map((a) => ({ action: a, doc: res.doc, keepDirty: false }));
      for (const ha of hostActions) {
        onRunHostAction?.(ha.action, ha.doc, ha.keepDirty);
      }
      const msgs = [
        ...res.output,
        `CAD LISP completed (${res.doc.entities.length - doc.entities.length} new entities${res.registeredCommands.length ? `, registered CLI cmd(s): ${res.registeredCommands.join(', ')}` : ''}).`,
      ];
      setOutput(msgs);
      onLog(msgs);
    } else {
      const res = runCadScript(code, doc, resolvedHistory, lispEnv);
      if (res.error && res.commandsExecuted === 0) {
        setHasError(true);
        const msgs = [`SCRIPT ERROR: ${res.error}`, 'Executed 0 command(s) before error.', ...res.logs.slice(-8)];
        setOutput(msgs);
        onLog(msgs);
        return;
      }
      const undoMeta = res.undoMetaMutated
        ? { undoGroupStarts: res.undoGroupStarts, undoMarks: res.undoMarks, undoControl: res.undoControl, undoAuto: res.undoAuto }
        : undefined;
      if (res.hostHistoryMutated && res.undoStack && res.redoStack && onApplyScriptHistory) {
        onApplyScriptHistory(res.doc, res.undoStack, res.redoStack, undoMeta);
      } else {
        if (res.commandsExecuted > 0 && res.doc !== doc) onCommitDoc(() => res.doc, true);
        if (undoMeta && onUpdateUndoMeta) onUpdateUndoMeta(undoMeta);
      }
      if (res.lispEnv && onRegisterLispCommands) {
        const cmdMap: Record<string, string> = {};
        for (const cName of res.registeredCommands ?? []) {
          cmdMap[cName.toUpperCase()] = cName;
        }
        onRegisterLispCommands(cmdMap, res.lispEnv);
      }
      const hostActions = res.requestedHostActions ?? (res.requestedActions ?? []).map((a) => ({ action: a, doc: res.doc, keepDirty: false }));
      for (const ha of hostActions) {
        onRunHostAction?.(ha.action, ha.doc, ha.keepDirty);
      }
      if (res.error) {
        setHasError(true);
        const msgs = [`SCRIPT ERROR: ${res.error}`, `Executed ${res.commandsExecuted} command(s) before error.`, ...res.logs.slice(-8)];
        setOutput(msgs);
        onLog(msgs);
        return;
      }
      setHasError(false);
      const msgs = [`SCRIPT: Executed ${res.commandsExecuted} command(s).`, ...res.logs.slice(-10)];
      setOutput(msgs);
      onLog(msgs);
    }
  };

  return (
    <>
      <div className="modal-header">
        <h3>CAD LISP & Batch Script Console (APPLOAD / SCRIPT)</h3>
        <button type="button" onClick={onClose} aria-label="Close dialog" title="Close (Esc)">✕</button>
      </div>
      <div className="modal-body">
        <div className="mini-row" style={{ marginBottom: 8, flexWrap: 'wrap' }}>
          <button type="button" className={`mini-btn ${mode === 'lisp' ? 'accent' : ''}`} onClick={() => setMode('lisp')}>
            CAD LISP (.lsp)
          </button>
          <button type="button" className={`mini-btn ${mode === 'scr' ? 'accent' : ''}`} onClick={() => setMode('scr')}>
            CAD Script (.scr)
          </button>
          <button type="button" className="mini-btn" onClick={() => loadSample('lisp')}>Sample Bolt Circle</button>
          <button type="button" className="mini-btn" onClick={() => loadSample('scr')}>Sample .SCR</button>
          <label className="mini-btn" style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer' }}>
            Load File…
            <input type="file" accept=".lsp,.scr,.txt" style={{ display: 'none' }} onChange={handleLoadScriptFile} />
          </label>
        </div>
        <textarea
          rows={9}
          style={{ width: '100%', fontFamily: 'var(--font-mono)', fontSize: 12, padding: 8 }}
          value={code}
          onChange={(e) => setCode(e.target.value)}
        />
        {output.length > 0 && (
          <pre
            style={{
              marginTop: 8,
              background: 'var(--bg-chrome)',
              border: `1px solid ${hasError ? 'var(--red)' : 'var(--border)'}`,
              padding: 8,
              borderRadius: 4,
              fontSize: 11,
              maxHeight: 110,
              overflow: 'auto',
              color: hasError ? 'var(--red)' : 'var(--green)',
            }}
          >
            {output.join('\n')}
          </pre>
        )}
      </div>
      <div className="modal-footer">
        <button type="button" className="btn-secondary" onClick={onClose}>Close</button>
        <button type="button" className="btn-primary" onClick={execute}>Run {mode === 'lisp' ? 'CAD LISP' : 'Script'}</button>
      </div>
    </>
  );
};

const CompareModal: React.FC<V3DialogsProps> = ({ doc, otherDocs, onClose, onCommitDoc, onLog, onSetCompareOverlay }) => {
  const [targetId, setTargetId] = useState(otherDocs[0]?.id ?? '');
  const [res, setRes] = useState<DwgCompareResult | null>(null);
  const [filterCat, setFilterCat] = useState<'all' | 'geometry' | 'dimensions' | 'text'>('all');

  const applyFilter = (raw: DwgCompareResult, cat: 'all' | 'geometry' | 'dimensions' | 'text') => {
    const filtered = filterCompareResult(raw, cat);
    onSetCompareOverlay(filtered);
  };

  const runCompare = () => {
    const target = otherDocs.find((d) => d.id === targetId);
    if (!target) return;
    const cmp = compareDrawings(doc, target);
    setRes(cmp);
    applyFilter(cmp, filterCat);
    onLog([`DWGCOMPARE: ${cmp.summary}`]);
  };

  const shownRes = res ? filterCompareResult(res, filterCat) : null;

  const downloadCompareCsv = () => {
    if (!shownRes) return;
    const csv = compareResultToCsv(shownRes);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${doc.name.replace(/\W+/g, '_')}_compare.csv`;
    a.click();
    URL.revokeObjectURL(url);
    onLog(['DWGCOMPARE: Exported revision delta report CSV.']);
  };

  return (
    <>
      <div className="modal-header">
        <h3>DWG Visual Revision Compare (COMPARE)</h3>
        <button type="button" onClick={onClose} aria-label="Close dialog" title="Close (Esc)">✕</button>
      </div>
      <div className="modal-body grid-2">
        {otherDocs.length === 0 ? (
          <p className="span-2 prop-hint">Open a second drawing tab (.dwg, .dxf, or .f2d) to compare revisions side-by-side.</p>
        ) : (
          <>
            <label className="span-2">
              Compare "{doc.name}" against:
              <select value={targetId} onChange={(e) => setTargetId(e.target.value)}>
                {otherDocs.map((d) => (
                  <option key={d.id} value={d.id}>{d.name} ({d.entities.length} objects)</option>
                ))}
              </select>
            </label>
            <div className="span-2 mini-row">
              <button type="button" className="mini-btn accent" onClick={runCompare}>Run Visual Compare</button>
              <button
                type="button"
                className="mini-btn"
                onClick={() => {
                  setRes(null);
                  onSetCompareOverlay(null);
                  onLog(['DWGCOMPARE: Cleared comparison overlay.']);
                }}
              >
                Clear Overlay
              </button>
            </div>
            {shownRes && res && (
              <div className="span-2" style={{ background: 'var(--bg-chrome)', border: '1px solid var(--border)', padding: 10, borderRadius: 4, fontSize: 12 }}>
                <div style={{ display: 'flex', gap: 6, marginBottom: 8, flexWrap: 'wrap' }}>
                  {(['all', 'geometry', 'dimensions', 'text'] as const).map((cat) => (
                    <button
                      key={cat}
                      type="button"
                      className={`mini-btn ${filterCat === cat ? 'accent' : ''}`}
                      onClick={() => {
                        setFilterCat(cat);
                        applyFilter(res, cat);
                      }}
                    >
                      {cat.toUpperCase()}
                    </button>
                  ))}
                  <button type="button" className="mini-btn" onClick={downloadCompareCsv}>
                    Export CSV
                  </button>
                </div>
                <div style={{ color: 'var(--red)' }}>Only in Current (Red): <strong>{shownRes.onlyInA.length}</strong></div>
                <div style={{ color: 'var(--green)' }}>Only in Compared (Green): <strong>{shownRes.onlyInB.length}</strong></div>
                <div style={{ color: 'var(--text-muted)' }}>Unchanged (Gray): <strong>{shownRes.unchanged.length}</strong> · RevClouds: <strong>{shownRes.revClouds.length}</strong></div>
                {shownRes.onlyInB.length > 0 && (
                  <button
                    type="button"
                    className="btn-primary"
                    style={{ marginTop: 8 }}
                    onClick={() => {
                      onCommitDoc((d) => importCompareEntities(d, shownRes.onlyInB), true);
                      onSetCompareOverlay(null);
                      onLog([`DWGCOMPARE: Imported ${shownRes.onlyInB.length} new object(s) from compared revision.`]);
                      onClose();
                    }}
                  >
                    Import {shownRes.onlyInB.length} New Object(s)
                  </button>
                )}
              </div>
            )}
          </>
        )}
      </div>
      <div className="modal-footer">
        <button type="button" className="btn-secondary" onClick={onClose}>Close</button>
      </div>
    </>
  );
};

const CountModal: React.FC<V3DialogsProps> = ({ doc, cursorWorld, onClose, onCommitDoc, onLog, onSelectIds }) => {
  const report = useMemo(() => countDrawingObjects(doc), [doc]);
  return (
    <>
      <div className="modal-header">
        <h3>Automated Block & Object Counter (COUNT)</h3>
        <button type="button" onClick={onClose} aria-label="Close dialog" title="Close (Esc)">✕</button>
      </div>
      <div className="modal-body">
        <p className="prop-hint">Total visible objects: <strong>{report.totalObjects}</strong></p>
        {report.warnings.length > 0 && (
          <div style={{ background: 'rgba(251,191,36,0.12)', border: '1px solid #f59e0b', padding: 6, borderRadius: 4, fontSize: 11, marginBottom: 8 }}>
            {report.warnings.map((w, i) => <div key={i}>⚠ {w}</div>)}
          </div>
        )}
        <div style={{ maxHeight: 240, overflowY: 'auto' }}>
          <table className="help-table">
            <thead><tr><th>Name</th><th>Kind</th><th>Count</th><th /></tr></thead>
            <tbody>
              {report.items.map((it) => (
                <tr key={`${it.kind}:${it.key}`}>
                  <td><strong>{it.key}</strong></td>
                  <td>{it.kind}</td>
                  <td>{it.count}</td>
                  <td>
                    <button
                      type="button"
                      className="mini-btn"
                      onClick={() => {
                        onSelectIds(new Set(it.entityIds));
                        onLog([`COUNT: Selected ${it.count} "${it.key}" object(s).`]);
                        onClose();
                      }}
                    >
                      Select
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      <div className="modal-footer">
        <button
          type="button"
          className="btn-secondary"
          onClick={() => {
            const place = { x: Math.round(doc.camera.x), y: Math.round(doc.camera.y) };
            const tbl = createCountTableEntity(doc, place);
            onCommitDoc((d) => ({ ...d, entities: [...d.entities, tbl] }), true);
            onLog([`COUNT: Inserted Count Summary Table at (${place.x}, ${place.y}).`]);
            onClose();
          }}
        >
          Insert Count Table
        </button>
        <button type="button" className="btn-primary" onClick={onClose}>Close</button>
      </div>
    </>
  );
};

const ExtractModal: React.FC<V3DialogsProps> = ({ doc, cursorWorld, onClose, onCommitDoc, onLog, onDownloadBlob }) => {
  const rows = useMemo(() => extractDrawingData(doc), [doc]);
  return (
    <>
      <div className="modal-header">
        <h3>Data Extraction & BOM Export (DATAEXTRACTION)</h3>
        <button type="button" onClick={onClose} aria-label="Close dialog" title="Close (Esc)">✕</button>
      </div>
      <div className="modal-body">
        <p className="prop-hint">Extracted <strong>{rows.length}</strong> object rows with length, area, layer, block & attribute properties.</p>
        <div style={{ maxHeight: 240, overflowY: 'auto' }}>
          <table className="help-table">
            <thead><tr><th>Type</th><th>Layer</th><th>Length</th><th>Area</th><th>Block / Text</th></tr></thead>
            <tbody>
              {rows.slice(0, 60).map((r) => (
                <tr key={r.id}>
                  <td><code>{r.type}</code></td>
                  <td>{r.layer}</td>
                  <td>{r.length > 0 ? r.length.toFixed(1) : '—'}</td>
                  <td>{r.area > 0 ? r.area.toFixed(1) : '—'}</td>
                  <td>{r.blockName || r.text || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      <div className="modal-footer">
        <button
          type="button"
          className="btn-secondary"
          onClick={() => {
            const csv = dataExtractionToCsv(rows);
            onDownloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `${doc.name}_bom.csv`);
            onLog([`DATAEXTRACTION: Exported ${rows.length} rows to "${doc.name}_bom.csv".`]);
          }}
        >
          Download CSV
        </button>
        <button
          type="button"
          className="btn-primary"
          onClick={() => {
            const maxRows = 200;
            const slice = rows.slice(0, maxRows);
            const place = { x: Math.round(doc.camera.x), y: Math.round(doc.camera.y) };
            const tbl = dataExtractionToTable(slice, doc, place);
            onCommitDoc((d) => ({ ...d, entities: [...d.entities, tbl] }), true);
            onLog([
              `DATAEXTRACTION: Placed BOM Table (${slice.length} of ${rows.length} rows${rows.length > maxRows ? ` — capped at ${maxRows}, use CSV for full export` : ''}) at (${place.x}, ${place.y}).`,
            ]);
            onClose();
          }}
        >
          Insert BOM Table ({Math.min(rows.length, 200)} rows)
        </button>
      </div>
    </>
  );
};

type PaletteCategoryFilter = 'All' | 'Recent' | ExpandedSymbolCategory;

const PALETTE_BASE_CATEGORIES: ReadonlyArray<ExpandedSymbolCategory> = [
  'Architectural',
  'Interior',
  'Plumbing',
  'Mechanical',
  'Electrical',
  'HVAC',
  'Annotation',
];

const PalettesModal: React.FC<V3DialogsProps> = ({ doc, cursorWorld, onClose, onCommitDoc, onLog, onSelectIds }) => {
  const defaultPaletteScale =
    doc.settings.units === 'in'
      ? Number((1 / 25.4).toFixed(4))
      : doc.settings.units === 'ft'
        ? Number((1 / 304.8).toFixed(4))
        : doc.settings.units === 'm'
          ? 0.001
          : doc.settings.units === 'cm'
            ? 0.1
            : 1;

  const [query, setQuery] = useState('');
  const [cat, setCat] = useState<PaletteCategoryFilter>('All');
  const [recentIds, setRecentIds] = useState<string[]>(() => readRecentSymbolIds());
  const [selectedQueue, setSelectedQueue] = useState<Array<{ id: string; quantity: number }>>([]);
  const [focusedId, setFocusedId] = useState<string | null>(null);

  const [scale, setScale] = useState(defaultPaletteScale);
  const [rotDeg, setRotDeg] = useState(0);
  const [insX, setInsX] = useState(Math.round(doc.camera.x));
  const [insY, setInsY] = useState(Math.round(doc.camera.y));
  const [layout, setLayout] = useState<SymbolBatchLayout>('row');
  const [gapInput, setGapInput] = useState('');
  const [keepOpen, setKeepOpen] = useState(true);
  const [sessionInserted, setSessionInserted] = useState(0);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const allSymbols = useMemo(
    () => searchSymbolLibrary('', 'All', doc.paletteFolders),
    [doc.paletteFolders],
  );
  const symbolById = useMemo(() => {
    const map = new Map<string, ExpandedSymbolItem>();
    for (const s of allSymbols) map.set(s.id, s);
    return map;
  }, [allSymbols]);

  const hasCustom = useMemo(
    () => allSymbols.some((s) => s.category === 'Custom'),
    [allSymbols],
  );

  const recentItems = useMemo(() => {
    const out: ExpandedSymbolItem[] = [];
    for (const id of recentIds) {
      const found = symbolById.get(id);
      if (found) out.push(found);
    }
    return out;
  }, [recentIds, symbolById]);

  const filteredItems = useMemo(() => {
    if (cat === 'Recent') {
      const q = query.trim().toLowerCase();
      if (!q) return recentItems;
      const tokens = q.split(/\s+/).filter(Boolean);
      return recentItems.filter((item) => {
        const hay = [item.name, item.id, item.category, item.description, ...item.tags]
          .join(' ')
          .toLowerCase();
        return tokens.every((t) => hay.includes(t));
      });
    }
    return searchSymbolLibrary(query, cat, doc.paletteFolders);
  }, [query, cat, doc.paletteFolders, recentItems]);

  const selectedQtyById = useMemo(() => {
    const map: Record<string, number> = {};
    for (const entry of selectedQueue) map[entry.id] = entry.quantity;
    return map;
  }, [selectedQueue]);

  const selectedEntries = useMemo(() => {
    const entries: Array<{ symbol: ExpandedSymbolItem; quantity: number }> = [];
    for (const entry of selectedQueue) {
      const sym = symbolById.get(entry.id);
      if (sym && entry.quantity > 0) {
        entries.push({ symbol: sym, quantity: entry.quantity });
      }
    }
    return entries;
  }, [selectedQueue, symbolById]);

  const totalSelectedQty = useMemo(
    () => selectedEntries.reduce((sum, e) => sum + e.quantity, 0),
    [selectedEntries],
  );

  const previewItem: ExpandedSymbolItem | null = useMemo(() => {
    if (focusedId && symbolById.has(focusedId)) return symbolById.get(focusedId)!;
    if (selectedEntries.length > 0) return selectedEntries[selectedEntries.length - 1].symbol;
    if (filteredItems.length > 0) return filteredItems[0];
    return allSymbols[0] ?? null;
  }, [focusedId, symbolById, selectedEntries, filteredItems, allSymbols]);

  const previewBounds = useMemo(() => {
    if (!previewItem) return null;
    const safeScale = Number.isFinite(scale) && scale > 0 ? scale : defaultPaletteScale;
    return computeBlockLocalBounds(previewItem.block, rotDeg * DEG2RAD, safeScale);
  }, [previewItem, rotDeg, scale, defaultPaletteScale]);

  const toggleSelect = (id: string) => {
    setFocusedId(id);
    setSelectedQueue((prev) => {
      if (prev.some((x) => x.id === id)) {
        return prev.filter((x) => x.id !== id);
      }
      return [...prev, { id, quantity: 1 }];
    });
  };

  const adjustQty = (id: string, delta: number) => {
    setFocusedId(id);
    setSelectedQueue((prev) => {
      const existing = prev.find((x) => x.id === id);
      if (!existing) {
        return delta > 0 ? [...prev, { id, quantity: Math.min(50, delta) }] : prev;
      }
      const nextVal = Math.max(0, Math.min(50, existing.quantity + delta));
      if (nextVal === 0) {
        return prev.filter((x) => x.id !== id);
      }
      return prev.map((x) => (x.id === id ? { ...x, quantity: nextVal } : x));
    });
  };

  const clearSelection = () => {
    setSelectedQueue([]);
  };

  const selectAllVisible = () => {
    if (filteredItems.length === 0) return;
    setSelectedQueue((prev) => {
      const seen = new Set(prev.map((x) => x.id));
      const next = [...prev];
      for (const item of filteredItems) {
        if (!seen.has(item.id)) {
          seen.add(item.id);
          next.push({ id: item.id, quantity: 1 });
        }
      }
      return next;
    });
    if (!focusedId && filteredItems[0]) setFocusedId(filteredItems[0].id);
  };

  const performInsert = (
    requests: ReadonlyArray<{ symbol: ExpandedSymbolItem; quantity: number }>,
    clearAfterBatch: boolean,
  ) => {
    if (requests.length === 0) return;
    const safeScale = Number.isFinite(scale) && scale > 0 ? scale : defaultPaletteScale;
    const parsedGap = gapInput.trim() === '' ? undefined : Number(gapInput);
    const gap = parsedGap !== undefined && Number.isFinite(parsedGap) && parsedGap > 0 ? parsedGap : undefined;

    const res = insertExpandedSymbolsBatch(doc, requests, {
      position: { x: insX, y: insY },
      scale: safeScale,
      rotationRad: rotDeg * DEG2RAD,
      layout,
      gap,
    });
    if (res.placedCount === 0) return;

    const newEntities = res.doc.entities.slice(doc.entities.length);
    onCommitDoc((latestDoc) => {
      const mergedBlocks = { ...latestDoc.blocks };
      for (const bName of res.blockNames) {
        if (!mergedBlocks[bName] && res.doc.blocks[bName]) {
          mergedBlocks[bName] = res.doc.blocks[bName];
        }
      }
      const existingIds = new Set(latestDoc.entities.map((e) => e.id));
      const fresh = newEntities.filter((e) => !existingIds.has(e.id));
      return {
        ...latestDoc,
        blocks: mergedBlocks,
        entities: [...latestDoc.entities, ...fresh],
        modifiedAt: res.doc.modifiedAt,
      };
    }, true);

    onSelectIds(new Set(res.insertIds));

    const insertedSymbolIds = requests.map((r) => r.symbol.id);
    setRecentIds(recordRecentSymbolIds(insertedSymbolIds));

    const summaryNames =
      requests.length === 1
        ? `"${requests[0].symbol.name}"${requests[0].quantity > 1 ? ` ×${requests[0].quantity}` : ''}`
        : `${res.placedCount} symbols (${requests.length} types)`;
    onLog([
      `TOOLPALETTES: Inserted ${summaryNames} at (${insX.toFixed(1)}, ${insY.toFixed(1)})${
        res.placedCount > 1 ? ` [${layout}]` : ''
      }.`,
    ]);

    setSessionInserted((prev) => prev + res.placedCount);
    setInsX(Math.round(res.nextAnchor.x * 100) / 100);
    setInsY(Math.round(res.nextAnchor.y * 100) / 100);
    setStatusMsg(`Inserted ${summaryNames}`);
    if (clearAfterBatch) {
      clearSelection();
    }
    if (!keepOpen) {
      onClose();
    }
  };

  const categories: Array<{ id: PaletteCategoryFilter; label: string }> = [
    { id: 'All', label: `All (${allSymbols.length})` },
    { id: 'Recent', label: `Recent (${recentItems.length})` },
    ...PALETTE_BASE_CATEGORIES.map((c) => ({ id: c as PaletteCategoryFilter, label: c })),
    ...(hasCustom ? [{ id: 'Custom' as PaletteCategoryFilter, label: 'Custom' }] : []),
  ];

  const showRecentStrip = cat === 'All' && query.trim() === '' && recentItems.length > 0;

  return (
    <>
      <div className="modal-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <h3>CAD Tool Palettes & Symbol Library (TOOLPALETTES / ADC)</h3>
          <span className="palette-badge">{allSymbols.length} symbols</span>
        </div>
        <button type="button" onClick={onClose} aria-label="Close dialog" title="Close (Esc)">✕</button>
      </div>

      <div className="palette-toolbar">
        <div className="palette-search-row">
          <div className="help-search-input-wrap" style={{ flex: 1 }}>
            <input
              type="text"
              className="help-search"
              placeholder="Search symbols by name, category, tag, or ID (e.g. door, toilet, plc, bolt, hvac)..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape' && query) {
                  e.stopPropagation();
                  setQuery('');
                }
              }}
              aria-label="Search symbols"
            />
            {query && (
              <button
                type="button"
                className="help-search-clear"
                onClick={() => setQuery('')}
                aria-label="Clear search"
                title="Clear search"
              >
                ✕
              </button>
            )}
          </div>
          <span className="palette-match-count">
            {filteredItems.length} {filteredItems.length === 1 ? 'symbol' : 'symbols'}
          </span>
        </div>

        <div className="palette-cat-row" role="tablist" aria-label="Symbol categories">
          {categories.map((c) => (
            <button
              key={c.id}
              type="button"
              role="tab"
              aria-selected={cat === c.id}
              className={`mini-btn ${cat === c.id ? 'accent' : ''}`}
              onClick={() => setCat(c.id)}
            >
              {c.label}
            </button>
          ))}
        </div>
      </div>

      <div className="palette-workspace">
        <div className="palette-catalog-col">
          {showRecentStrip && (
            <div className="palette-recent-strip">
              <div className="palette-recent-header">
                <span className="palette-section-title">Recently Used</span>
                <button
                  type="button"
                  className="palette-link-btn"
                  onClick={() => setRecentIds(clearRecentSymbolIds())}
                >
                  Clear recent
                </button>
              </div>
              <div className="palette-recent-chips">
                {recentItems.slice(0, 8).map((item) => {
                  const qty = selectedQtyById[item.id] ?? 0;
                  return (
                    <div
                      key={item.id}
                      className={`palette-recent-chip${qty > 0 ? ' selected' : ''}${previewItem?.id === item.id ? ' focused' : ''}`}
                      onClick={() => toggleSelect(item.id)}
                      onDoubleClick={() => performInsert([{ symbol: item, quantity: 1 }], false)}
                      title={`${item.name} — Click to toggle selection, double-click to insert`}
                    >
                      <SymbolSvgPreview block={item.block} height={30} className="palette-recent-thumb" />
                      <span className="palette-recent-name">{item.name}</span>
                      {qty > 0 && <span className="palette-qty-pill">×{qty}</span>}
                      <button
                        type="button"
                        className="palette-quick-btn"
                        title={`Quick insert "${item.name}"`}
                        aria-label={`Quick insert ${item.name}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          setFocusedId(item.id);
                          performInsert([{ symbol: item, quantity: 1 }], false);
                        }}
                      >
                        +
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          <div className="palette-catalog-actions">
            <span className="palette-hint">
              Click cards to select multiple, or click <strong>+</strong> for instant insert
            </span>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              {filteredItems.length > 0 && (
                <button
                  type="button"
                  className="palette-link-btn"
                  onClick={selectAllVisible}
                >
                  Select visible ({filteredItems.length})
                </button>
              )}
              {selectedEntries.length > 0 && (
                <button
                  type="button"
                  className="palette-link-btn"
                  onClick={clearSelection}
                >
                  Clear ({totalSelectedQty})
                </button>
              )}
            </div>
          </div>

          {filteredItems.length === 0 ? (
            <div className="palette-empty">
              {cat === 'Recent' && !query.trim() ? (
                <>
                  <strong>No recent symbols yet</strong>
                  <span>Insert any symbol and it will be saved here for quick reuse.</span>
                  <button type="button" className="mini-btn accent" onClick={() => setCat('All')}>
                    Browse All Symbols
                  </button>
                </>
              ) : (
                <>
                  <strong>No symbols match &ldquo;{query}&rdquo;</strong>
                  <span>Try another keyword or switch category to All.</span>
                  <button
                    type="button"
                    className="mini-btn"
                    onClick={() => {
                      setQuery('');
                      setCat('All');
                    }}
                  >
                    Reset filters
                  </button>
                </>
              )}
            </div>
          ) : (
            <div className="palette-grid">
              {filteredItems.map((item) => {
                const qty = selectedQtyById[item.id] ?? 0;
                const isSelected = qty > 0;
                const isFocused = previewItem?.id === item.id;
                return (
                  <div
                    key={item.id}
                    className={`palette-card${isSelected ? ' selected' : ''}${isFocused ? ' focused' : ''}`}
                    onClick={() => toggleSelect(item.id)}
                    onDoubleClick={() => performInsert([{ symbol: item, quantity: 1 }], false)}
                  >
                    <div className="palette-card-top">
                      <label
                        className="palette-check-wrap"
                        onClick={(e) => e.stopPropagation()}
                        title="Select for batch insert"
                      >
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => toggleSelect(item.id)}
                          aria-label={`Select ${item.name}`}
                        />
                        <span className="palette-card-cat">{item.category}</span>
                      </label>
                      <button
                        type="button"
                        className="palette-quick-btn"
                        title={`Quick insert "${item.name}"`}
                        aria-label={`Insert ${item.name}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          setFocusedId(item.id);
                          performInsert([{ symbol: item, quantity: 1 }], false);
                        }}
                      >
                        +
                      </button>
                    </div>

                    <div className="palette-card-thumb">
                      <SymbolSvgPreview block={item.block} height={60} />
                    </div>

                    <div className="palette-card-title" title={item.name}>
                      {item.name}
                    </div>

                    {isSelected && (
                      <div className="palette-qty-stepper" onClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          className="palette-qty-btn"
                          onClick={() => adjustQty(item.id, -1)}
                          aria-label={`Decrease ${item.name} quantity`}
                        >
                          −
                        </button>
                        <span className="palette-qty-val">×{qty}</span>
                        <button
                          type="button"
                          className="palette-qty-btn"
                          onClick={() => adjustQty(item.id, 1)}
                          aria-label={`Increase ${item.name} quantity`}
                        >
                          +
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <aside className="palette-inspector-col">
          {previewItem && (
            <div className="palette-preview-panel">
              <div className="palette-preview-head">
                <strong title={previewItem.name}>{previewItem.name}</strong>
                <span className="palette-badge">{previewItem.category}</span>
              </div>
              <SymbolSvgPreview
                block={previewItem.block}
                height={136}
                rotationDeg={rotDeg}
                showOrigin
                className="palette-preview-large"
              />
              <div className="palette-preview-meta">
                {previewBounds && (
                  <span>
                    {previewBounds.width.toFixed(1)} × {previewBounds.height.toFixed(1)} {doc.settings.units}
                  </span>
                )}
                <span>{previewItem.block.entities.length} entities</span>
                {previewItem.block.dynamicParams && previewItem.block.dynamicParams.length > 0 && (
                  <span className="palette-meta-tag">Dynamic</span>
                )}
                {previewItem.block.attDefs && previewItem.block.attDefs.length > 0 && (
                  <span className="palette-meta-tag">Attributes</span>
                )}
                {previewItem.block.connectionPins && previewItem.block.connectionPins.length > 0 && (
                  <span className="palette-meta-tag">Pins</span>
                )}
              </div>
              <div className="palette-preview-desc">{previewItem.description}</div>
            </div>
          )}

          <div className="palette-settings-panel">
            <div className="palette-settings-head">
              <span className="palette-section-title">Placement</span>
              <div style={{ display: 'flex', gap: 4 }}>
                <button
                  type="button"
                  className="palette-link-btn"
                  title="Set coordinates to viewport center"
                  onClick={() => {
                    setInsX(Math.round(doc.camera.x));
                    setInsY(Math.round(doc.camera.y));
                  }}
                >
                  Center
                </button>
                <button
                  type="button"
                  className="palette-link-btn"
                  title="Set coordinates to last cursor position"
                  onClick={() => {
                    setInsX(Math.round(cursorWorld.x));
                    setInsY(Math.round(cursorWorld.y));
                  }}
                >
                  Cursor
                </button>
              </div>
            </div>

            <div className="palette-fields-grid">
              <label>
                Insert X
                <input
                  type="number"
                  step="any"
                  value={insX}
                  onChange={(e) => setInsX(Number(e.target.value) || 0)}
                />
              </label>
              <label>
                Insert Y
                <input
                  type="number"
                  step="any"
                  value={insY}
                  onChange={(e) => setInsY(Number(e.target.value) || 0)}
                />
              </label>
              <label>
                Scale
                <input
                  type="number"
                  step="any"
                  min={0.0001}
                  value={scale}
                  onChange={(e) => setScale(Number(e.target.value) || defaultPaletteScale)}
                />
              </label>
              <label>
                Rotation (°)
                <input
                  type="number"
                  step={15}
                  value={rotDeg}
                  onChange={(e) => setRotDeg(Number(e.target.value) || 0)}
                />
              </label>
            </div>

            <div className="palette-angle-chips">
              {[0, 90, 180, 270].map((deg) => (
                <button
                  key={deg}
                  type="button"
                  className={`mini-btn ${rotDeg === deg ? 'accent' : ''}`}
                  onClick={() => setRotDeg(deg)}
                >
                  {deg}°
                </button>
              ))}
            </div>

            <div className="palette-batch-row">
              <div className="palette-layout-group">
                <span className="palette-field-label">Multi-Layout</span>
                <div className="mini-row">
                  {(
                    [
                      ['row', 'Row'],
                      ['grid', 'Grid'],
                      ['stack', 'Same Pt'],
                    ] as const
                  ).map(([val, lbl]) => (
                    <button
                      key={val}
                      type="button"
                      className={`mini-btn ${layout === val ? 'accent' : ''}`}
                      onClick={() => setLayout(val)}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>
              <label className="palette-gap-field">
                Gap ({doc.settings.units})
                <input
                  type="number"
                  step="any"
                  min={0}
                  placeholder="Auto"
                  value={gapInput}
                  onChange={(e) => setGapInput(e.target.value)}
                />
              </label>
            </div>
          </div>

          {selectedEntries.length > 0 && (
            <div className="palette-queue-panel">
              <div className="palette-settings-head">
                <span className="palette-section-title">
                  Selected ({selectedEntries.length} · {totalSelectedQty} total)
                </span>
                <button type="button" className="palette-link-btn" onClick={clearSelection}>
                  Clear
                </button>
              </div>
              <div className="palette-queue-list">
                {selectedEntries.map(({ symbol, quantity }) => (
                  <div
                    key={symbol.id}
                    className={`palette-queue-item${previewItem?.id === symbol.id ? ' focused' : ''}`}
                    onClick={() => setFocusedId(symbol.id)}
                  >
                    <span className="palette-queue-name" title={symbol.name}>
                      {symbol.name}
                    </span>
                    <div className="palette-queue-controls" onClick={(e) => e.stopPropagation()}>
                      <button
                        type="button"
                        className="palette-qty-btn"
                        onClick={() => adjustQty(symbol.id, -1)}
                        aria-label={`Decrease ${symbol.name} quantity`}
                      >
                        −
                      </button>
                      <span className="palette-qty-val">{quantity}</span>
                      <button
                        type="button"
                        className="palette-qty-btn"
                        onClick={() => adjustQty(symbol.id, 1)}
                        aria-label={`Increase ${symbol.name} quantity`}
                      >
                        +
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </aside>
      </div>

      <div className="modal-footer palette-footer">
        <div className="palette-footer-left">
          <label className="check-inline" style={{ fontSize: 11.5, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={keepOpen}
              onChange={(e) => setKeepOpen(e.target.checked)}
            />
            Keep open after insert
          </label>
          {statusMsg && (
            <span className="palette-status-pill" role="status">
              ✓ {statusMsg}
              {sessionInserted > 1 ? ` (${sessionInserted} in session)` : ''}
            </span>
          )}
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <button type="button" className="btn-secondary" onClick={onClose}>
            {sessionInserted > 0 ? 'Done' : 'Close'}
          </button>
          <button
            type="button"
            className="btn-primary"
            disabled={selectedEntries.length === 0 && !previewItem}
            onClick={() => {
              if (selectedEntries.length > 0) {
                performInsert(selectedEntries, true);
              } else if (previewItem) {
                performInsert([{ symbol: previewItem, quantity: 1 }], false);
              }
            }}
          >
            {selectedEntries.length > 0
              ? `Insert Selected (${totalSelectedQty})`
              : previewItem
                ? 'Insert Previewed'
                : 'Insert'}
          </button>
        </div>
      </div>
    </>
  );
};

const ToleranceModal: React.FC<V3DialogsProps> = ({ doc, onClose, onCommitDoc, onLog, onSelectIds }) => {
  const defaultTolVal = doc.settings.units === 'in' ? '0.002' : doc.settings.units === 'm' ? '0.001' : '0.05';
  const defaultTolH = doc.dimStyle.textHeight > 0 ? doc.dimStyle.textHeight : doc.settings.textHeight > 0 ? doc.settings.textHeight : 0.125;
  const [symbol, setSymbol] = useState<GdtSymbol>('position');
  const [dia, setDia] = useState(true);
  const [val, setVal] = useState(defaultTolVal);
  const [mc, setMc] = useState<'' | 'M' | 'L' | 'S'>('M');
  const [d1, setD1] = useState('A');
  const [d2, setD2] = useState('B');
  const [d3, setD3] = useState('');
  const [h, setH] = useState(defaultTolH);
  const [px, setPx] = useState(Math.round(doc.camera.x));
  const [py, setPy] = useState(Math.round(doc.camera.y));

  return (
    <>
      <div className="modal-header">
        <h3>GD&T Geometric Tolerance Frame (TOLERANCE)</h3>
        <button type="button" onClick={onClose} aria-label="Close dialog" title="Close (Esc)">✕</button>
      </div>
      <div className="modal-body grid-2">
        <div className="span-2" style={{ background: 'var(--bg-chrome)', border: '1px solid var(--border)', padding: 10, borderRadius: 4, textAlign: 'center', fontFamily: 'var(--font-mono)', fontSize: 15 }}>
          [ {GDT_SYMBOL_CHAR[symbol]} | {dia ? 'Ø' : ''}{val}{mc ? ` (${mc})` : ''}{d1 ? ` | ${d1}` : ''}{d2 ? ` | ${d2}` : ''}{d3 ? ` | ${d3}` : ''} ]
        </div>
        <label>
          Characteristic Symbol
          <select value={symbol} onChange={(e) => setSymbol(e.target.value as GdtSymbol)}>
            {(Object.keys(GDT_SYMBOL_CHAR) as GdtSymbol[]).map((k) => (
              <option key={k} value={k}>{GDT_SYMBOL_CHAR[k]} {k}</option>
            ))}
          </select>
        </label>
        <label>Tolerance Value<input type="text" value={val} onChange={(e) => setVal(e.target.value)} /></label>
        <label>
          Material Condition
          <select value={mc} onChange={(e) => setMc(e.target.value as '' | 'M' | 'L' | 'S')}>
            <option value="">None (RFS)</option>
            <option value="M">Ⓜ MMC</option>
            <option value="L">Ⓛ LMC</option>
            <option value="S">Ⓢ RFS</option>
          </select>
        </label>
        <label>Height<input type="number" min={0.001} step="any" value={h} onChange={(e) => setH(Number(e.target.value) || defaultTolH)} /></label>
        <label>Insert X<input type="number" step="any" value={px} onChange={(e) => setPx(Number(e.target.value) || 0)} /></label>
        <label>Insert Y<input type="number" step="any" value={py} onChange={(e) => setPy(Number(e.target.value) || 0)} /></label>
        <label className="check-inline span-2">
          <input type="checkbox" checked={dia} onChange={(e) => setDia(e.target.checked)} />
          Include Diameter Symbol (Ø)
        </label>
        <label>Primary Datum<input type="text" maxLength={3} value={d1} onChange={(e) => setD1(e.target.value.toUpperCase())} /></label>
        <label>Secondary Datum<input type="text" maxLength={3} value={d2} onChange={(e) => setD2(e.target.value.toUpperCase())} /></label>
        <label className="span-2">Tertiary Datum<input type="text" maxLength={3} value={d3} onChange={(e) => setD3(e.target.value.toUpperCase())} /></label>
      </div>
      <div className="modal-footer">
        <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
        <button
          type="button"
          className="btn-primary"
          onClick={() => {
            const ent: ToleranceEntity = createToleranceEntity(doc, {
              position: { x: px, y: py },
              height: h,
              symbol,
              diameterSymbol: dia,
              toleranceValue: val,
              materialCondition: mc,
              datum1: d1 || undefined,
              datum2: d2 || undefined,
              datum3: d3 || undefined,
            });
            onCommitDoc((d) => ({ ...d, entities: [...d.entities, ent] }), true);
            onSelectIds(new Set([ent.id]));
            onLog([`TOLERANCE: Placed GD&T frame (${GDT_SYMBOL_CHAR[symbol]} ${val}) at (${px}, ${py}).`]);
            onClose();
          }}
        >
          Place GD&T Frame
        </button>
      </div>
    </>
  );
};

const StylesModal: React.FC<V3DialogsProps> = ({ initialTab, doc, onClose, onCommitDoc, onLog, onDownloadBlob }) => {
  const initTab: 'text' | 'dim' | 'layerState' | 'ctb' =
    initialTab === 'dim' ? 'dim' : initialTab === 'states' ? 'layerState' : initialTab === 'ctb' ? 'ctb' : 'text';
  const [tab, setTab] = useState<'text' | 'dim' | 'layerState' | 'ctb'>(initTab);
  const [tsName, setTsName] = useState('CustomStyle');
  const [tsFont, setTsFont] = useState<'sans' | 'mono' | 'serif'>('mono');
  const [tsWf, setTsWf] = useState(1);
  const [tsObl, setTsObl] = useState(0);

  // DimStyle creator / editor state
  const [dsName, setDsName] = useState('CustomDim');
  const [dsTextH, setDsTextH] = useState(doc.dimStyle.textHeight);
  const [dsArrow, setDsArrow] = useState(doc.dimStyle.arrowSize);
  const [dsPrec, setDsPrec] = useState(doc.dimStyle.precision);
  const [dsTick, setDsTick] = useState<DimStyle['tickStyle']>(doc.dimStyle.tickStyle);
  const [dsTolMode, setDsTolMode] = useState<NonNullable<DimStyle['toleranceMode']>>(doc.dimStyle.toleranceMode ?? 'none');
  const [dsTolUp, setDsTolUp] = useState(doc.dimStyle.toleranceUpper ?? 0.05);
  const [dsTolLo, setDsTolLo] = useState(doc.dimStyle.toleranceLower ?? 0.05);
  const [dsAlt, setDsAlt] = useState(!!doc.dimStyle.altUnits);

  const [lsName, setLsName] = useState(`State_${(doc.layerStates?.length ?? 0) + 1}`);
  const [ctbSrc, setCtbSrc] = useState('#ef4444');
  const [ctbOut, setCtbOut] = useState('#000000');
  const [ctbLw, setCtbLw] = useState(0.35);
  const [ctbScreen, setCtbScreen] = useState(100);
  const [stbName, setStbName] = useState('Heavy_Black');
  const [stbOut, setStbOut] = useState('#000000');
  const [stbLw, setStbLw] = useState(0.5);
  const [stbScreen, setStbScreen] = useState(100);
  const [stbGrayscale, setStbGrayscale] = useState(false);

  const dimStyles = doc.dimStyles ?? [doc.dimStyle];
  const textStyles = doc.textStyles ?? [];
  const layerStates = doc.layerStates ?? [];
  const ctbTable = doc.ctbTable ?? [];
  const stbTable = doc.stbTable ?? [];
  const isStbMode = doc.plotStyleMode === 'stb';

  return (
    <>
      <div className="modal-header">
        <h3>CAD Standards: Text/Dim Styles, Layer States & CTB</h3>
        <button type="button" onClick={onClose} aria-label="Close dialog" title="Close (Esc)">✕</button>
      </div>
      <div className="modal-body">
        <div className="mini-row" style={{ marginBottom: 10 }}>
          <button type="button" className={`mini-btn ${tab === 'text' ? 'accent' : ''}`} onClick={() => setTab('text')}>Text Styles</button>
          <button type="button" className={`mini-btn ${tab === 'dim' ? 'accent' : ''}`} onClick={() => setTab('dim')}>Dim Styles</button>
          <button type="button" className={`mini-btn ${tab === 'layerState' ? 'accent' : ''}`} onClick={() => setTab('layerState')}>Layer States</button>
          <button type="button" className={`mini-btn ${tab === 'ctb' ? 'accent' : ''}`} onClick={() => setTab('ctb')}>CTB Plot Styles</button>
        </div>

        {tab === 'text' && (
          <div className="grid-2">
            <label>Style Name<input type="text" value={tsName} onChange={(e) => setTsName(e.target.value)} /></label>
            <label>Font
              <select value={tsFont} onChange={(e) => setTsFont(e.target.value as 'sans' | 'mono' | 'serif')}>
                <option value="sans">Sans</option><option value="mono">Technical Mono</option><option value="serif">Serif</option>
              </select>
            </label>
            <label>Width Factor<input type="number" step={0.05} value={tsWf} onChange={(e) => setTsWf(Number(e.target.value) || 1)} /></label>
            <label>Oblique (°)<input type="number" value={tsObl} onChange={(e) => setTsObl(Number(e.target.value) || 0)} /></label>
            <button
              type="button"
              className="btn-primary span-2"
              onClick={() => {
                const st: TextStyle = { name: tsName.trim() || 'Style1', fontFamily: tsFont, height: 0, widthFactor: tsWf, obliqueDeg: tsObl, bold: false, italic: false };
                onCommitDoc((d) => applyTextStyleToDoc(d, st, true), true);
                onLog([`STYLE: Saved & activated Text Style "${st.name}".`]);
              }}
            >
              Save & Set Current Text Style
            </button>
            <div className="span-2">
              {textStyles.map((s) => (
                <div key={s.name} className="layer-card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span><strong>{s.name}</strong> ({s.fontFamily}, W={s.widthFactor}, Obl={s.obliqueDeg}°)</span>
                  <button
                    type="button"
                    className={`mini-btn ${doc.currentTextStyle === s.name ? 'accent' : ''}`}
                    style={{ flex: '0 0 auto' }}
                    onClick={() => onCommitDoc((d) => ({ ...d, currentTextStyle: s.name }), false)}
                  >
                    {doc.currentTextStyle === s.name ? 'Active' : 'Use'}
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {tab === 'dim' && (
          <div className="grid-2">
            <label>Style Name<input type="text" value={dsName} onChange={(e) => setDsName(e.target.value)} /></label>
            <label>Tick Style
              <select value={dsTick} onChange={(e) => setDsTick(e.target.value as DimStyle['tickStyle'])}>
                <option value="arrow">Closed Arrow</option>
                <option value="archtick">Architectural Tick</option>
                <option value="dot">Dot</option>
              </select>
            </label>
            <label>Text Height<input type="number" min={0.001} step="any" value={dsTextH} onChange={(e) => { const v = Number(e.target.value); setDsTextH(Number.isFinite(v) && v > 0 ? Math.max(0.001, Math.min(1e9, v)) : doc.dimStyle.textHeight); }} /></label>
            <label>Arrow Size<input type="number" min={0} step="any" value={dsArrow} onChange={(e) => { const v = Number(e.target.value); setDsArrow(Number.isFinite(v) && v >= 0 ? Math.min(1e9, v) : doc.dimStyle.arrowSize); }} /></label>
            <label>Precision<input type="number" min={0} max={8} value={dsPrec} onChange={(e) => { const v = Number(e.target.value); setDsPrec(Number.isFinite(v) ? Math.max(0, Math.min(8, Math.round(v))) : 0); }} /></label>
            <label>Tolerance Mode
              <select value={dsTolMode} onChange={(e) => setDsTolMode(e.target.value as NonNullable<DimStyle['toleranceMode']>)}>
                <option value="none">None</option>
                <option value="symmetrical">Symmetrical (±)</option>
                <option value="deviation">Deviation (+ / -)</option>
                <option value="limits">Limits (Max / Min)</option>
              </select>
            </label>
            {dsTolMode !== 'none' && (
              <>
                <label>Upper Tol<input type="number" step={0.01} value={dsTolUp} onChange={(e) => setDsTolUp(Number(e.target.value) || 0)} /></label>
                <label>Lower Tol<input type="number" step={0.01} value={dsTolLo} onChange={(e) => setDsTolLo(Number(e.target.value) || 0)} /></label>
              </>
            )}
            <label className="check-inline span-2">
              <input type="checkbox" checked={dsAlt} onChange={(e) => setDsAlt(e.target.checked)} />
              Show Alternate Units [in]
            </label>
            <button
              type="button"
              className="btn-primary span-2"
              onClick={() => {
                const nextStyle: DimStyle = {
                  ...doc.dimStyle,
                  name: dsName.trim() || 'CustomDim',
                  textHeight: Number.isFinite(dsTextH) ? Math.max(0.001, Math.min(1e9, dsTextH)) : doc.dimStyle.textHeight,
                  arrowSize: Number.isFinite(dsArrow) ? Math.max(0, Math.min(1e9, dsArrow)) : doc.dimStyle.arrowSize,
                  precision: Number.isFinite(dsPrec) ? Math.max(0, Math.min(8, Math.round(dsPrec))) : 2,
                  tickStyle: dsTick,
                  toleranceMode: dsTolMode,
                  toleranceUpper: dsTolUp,
                  toleranceLower: dsTolLo,
                  altUnits: dsAlt,
                  altScale: 1 / 25.4,
                  altSuffix: 'in',
                };
                onCommitDoc((d) => upsertDimStyle(d, nextStyle, true), true);
                onLog([`DIMSTYLE: Saved & activated "${nextStyle.name}".`]);
              }}
            >
              Save & Set Current DimStyle
            </button>
            <div className="span-2">
              {dimStyles.map((ds: DimStyle) => (
                <div key={ds.name} className="layer-card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                  <span><strong>{ds.name}</strong> · H={ds.textHeight} · {ds.tickStyle} · Prec={ds.precision}{ds.toleranceMode && ds.toleranceMode !== 'none' ? ` · ${ds.toleranceMode}` : ''}</span>
                  <button
                    type="button"
                    className={`mini-btn ${doc.dimStyle.name === ds.name ? 'accent' : ''}`}
                    style={{ flex: '0 0 auto' }}
                    onClick={() => {
                      onCommitDoc((d) => upsertDimStyle(d, ds, true), true);
                      onLog([`DIMSTYLE: Active dimension style set to "${ds.name}".`]);
                    }}
                  >
                    {doc.dimStyle.name === ds.name ? 'Active' : 'Set Current'}
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {tab === 'layerState' && (
          <div>
            <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
              <input type="text" style={{ flex: 1 }} value={lsName} onChange={(e) => setLsName(e.target.value)} placeholder="Layer state name..." />
              <button
                type="button"
                className="btn-primary"
                onClick={() => {
                  onCommitDoc((d) => saveLayerState(d, lsName.trim() || 'State'), true);
                  setLsName(`State_${layerStates.length + 2}`);
                  onLog([`LAYERSTATE: Saved snapshot "${lsName}".`]);
                }}
              >
                + Save Snapshot
              </button>
            </div>
            {layerStates.length === 0 ? (
              <p className="prop-hint">No saved layer states yet.</p>
            ) : (
              layerStates.map((ls) => (
                <div key={ls.id} className="layer-card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                  <span><strong>{ls.name}</strong> ({ls.layers.length} layers)</span>
                  <button
                    type="button"
                    className="mini-btn accent"
                    style={{ flex: '0 0 auto' }}
                    onClick={() => {
                      onCommitDoc((d) => restoreLayerState(d, ls.id), true);
                      onLog([`LAYERSTATE: Restored "${ls.name}".`]);
                    }}
                  >
                    Restore
                  </button>
                </div>
              ))
            )}
          </div>
        )}

        {tab === 'ctb' && (
          <div className="grid-2">
            {isStbMode ? (
              <>
                <label>Named Style<input type="text" value={stbName} onChange={(e) => setStbName(e.target.value)} /></label>
                <label>Plot Output Color<input type="color" value={stbOut} onChange={(e) => setStbOut(e.target.value)} /></label>
                <label>Plot Pen Weight (mm)<input type="number" step={0.05} value={stbLw} onChange={(e) => setStbLw(Number(e.target.value) || 0.25)} /></label>
                <label>Screening (%)<input type="number" min={0} max={100} step={5} value={stbScreen} onChange={(e) => setStbScreen(Math.max(0, Math.min(100, Number(e.target.value))))} /></label>
                <label className="check-inline span-2">
                  <input type="checkbox" checked={stbGrayscale} onChange={(e) => setStbGrayscale(e.target.checked)} />
                  Convert to Grayscale
                </label>
                <button
                  type="button"
                  className="btn-primary span-2"
                  onClick={() => {
                    const cleanName = stbName.trim() || `Style_${stbTable.length + 1}`;
                    const entry = {
                      name: cleanName,
                      outputColor: stbOut,
                      lineweightMm: stbLw,
                      screening: stbScreen,
                      grayscale: stbGrayscale,
                    };
                    onCommitDoc(
                      (d) => ({
                        ...d,
                        plotStyleMode: 'stb',
                        stbTable: [...(d.stbTable ?? []).filter((x) => x.name.toLowerCase() !== cleanName.toLowerCase()), entry],
                      }),
                      true,
                    );
                    onLog([`STB: Saved named plot style "${cleanName}" (${stbOut}, ${stbLw} mm, ${stbScreen}% screen).`]);
                  }}
                >
                  + Add / Update Named Style (.STB)
                </button>
              </>
            ) : (
              <>
                <label>Source Color<input type="color" value={ctbSrc} onChange={(e) => setCtbSrc(e.target.value)} /></label>
                <label>Plot Output Color<input type="color" value={ctbOut} onChange={(e) => setCtbOut(e.target.value)} /></label>
                <label>Plot Pen Weight (mm)<input type="number" step={0.05} value={ctbLw} onChange={(e) => setCtbLw(Number(e.target.value) || 0.25)} /></label>
                <label>Screening (%)<input type="number" min={0} max={100} step={5} value={ctbScreen} onChange={(e) => setCtbScreen(Math.max(0, Math.min(100, Number(e.target.value))))} /></label>
                <button
                  type="button"
                  className="btn-primary span-2"
                  onClick={() => {
                    const entry: PlotStyleEntry = { sourceColor: ctbSrc, outputColor: ctbOut, lineweightMm: ctbLw, screening: ctbScreen };
                    onCommitDoc((d) => ({ ...d, ctbTable: [...(d.ctbTable ?? []).filter((e) => e.sourceColor !== ctbSrc), entry] }), true);
                    onLog([`CTB: Mapped ${ctbSrc} -> ${ctbOut} (${ctbLw} mm, ${ctbScreen}% screen).`]);
                  }}
                >
                  + Add Pen Rule (.CTB)
                </button>
              </>
            )}
            <div className="span-2" style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
              <label className="mini-btn" style={{ cursor: 'pointer', flex: '0 0 auto' }}>
                Import .CTB / .STB
                <input
                  type="file"
                  accept=".ctb,.stb"
                  style={{ display: 'none' }}
                  onChange={async (ev) => {
                    const inputEl = ev.target;
                    const f = inputEl.files?.[0];
                    if (!f) return;
                    try {
                      const bytes = new Uint8Array(await f.arrayBuffer());
                      const parsed = parseAutoCadPlotStyleFile(bytes, f.name);
                      if (parsed.warnings.length > 0) {
                        onLog(parsed.warnings.map((w) => `PLOTSTYLE warning: ${w}`));
                      }
                      if (parsed.kind === 'stb') {
                        if (parsed.stbTable.length === 0) return;
                        onCommitDoc(
                          (d) => ({
                            ...d,
                            plotStyleMode: 'stb',
                            stbTable: parsed.stbTable,
                            activePlotStyleTableName: f.name,
                          }),
                          true,
                        );
                        onLog([`PLOTSTYLE: Imported ${parsed.stbTable.length} named STB style(s) from "${f.name}".`]);
                      } else {
                        if (parsed.ctbTable.length === 0) return;
                        onCommitDoc(
                          (d) => ({
                            ...d,
                            plotStyleMode: 'ctb',
                            ctbTable: parsed.ctbTable,
                            activePlotStyleTableName: f.name,
                          }),
                          true,
                        );
                        onLog([`PLOTSTYLE: Imported ${parsed.ctbTable.length} CTB pen rule(s) from "${f.name}".`]);
                      }
                    } catch (err) {
                      onLog([`PLOTSTYLE import failed: ${err instanceof Error ? err.message : String(err)}`]);
                    } finally {
                      inputEl.value = '';
                    }
                  }}
                />
              </label>
              <button
                type="button"
                className="mini-btn"
                style={{ flex: '0 0 auto' }}
                onClick={() => {
                  const bytes = serializeCtbFile(ctbTable);
                  onDownloadBlob?.(new Blob([bytes as BlobPart], { type: 'application/octet-stream' }), `${doc.name.replace(/\W+/g, '_')}.ctb`);
                  onLog(['PLOTSTYLE: Exported standard .ctb binary plot style table.']);
                }}
              >
                Export .CTB
              </button>
              <button
                type="button"
                className="mini-btn"
                style={{ flex: '0 0 auto' }}
                onClick={() => {
                  const bytes = serializeStbFile(stbTable);
                  onDownloadBlob?.(new Blob([bytes as BlobPart], { type: 'application/octet-stream' }), `${doc.name.replace(/\W+/g, '_')}.stb`);
                  onLog(['PLOTSTYLE: Exported standard .stb named plot style table.']);
                }}
              >
                Export .STB
              </button>
              <button
                type="button"
                className="mini-btn"
                style={{ flex: '0 0 auto' }}
                onClick={() => {
                  const nextMode = isStbMode ? 'ctb' : 'stb';
                  onCommitDoc(
                    (d) => ({
                      ...d,
                      plotStyleMode: nextMode,
                      stbTable:
                        nextMode === 'stb' && (!d.stbTable || d.stbTable.length === 0)
                          ? [{ name: 'Normal', outputColor: 'OBJECT', lineweightMm: -1, screening: 100 }]
                          : d.stbTable,
                    }),
                    true,
                  );
                  onLog([`PLOTSTYLE: Switched active plot style mode to ${nextMode.toUpperCase()}.`]);
                }}
              >
                Mode: {(doc.plotStyleMode ?? 'ctb').toUpperCase()}
              </button>
            </div>
            <div className="span-2">
              {isStbMode ? (
                stbTable.length === 0 ? (
                  <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>No named .STB styles yet. Add one above or import a .stb file.</div>
                ) : (
                  stbTable.map((st) => (
                    <div key={st.name} className="layer-card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                      <span><strong>{st.name}</strong> → {st.outputColor} ({st.lineweightMm < 0 ? 'ByObject' : `${st.lineweightMm} mm`} · {st.screening}%{st.grayscale ? ' · Gray' : ''})</span>
                      <button
                        type="button"
                        className="mini-btn"
                        style={{ flex: '0 0 auto' }}
                        onClick={() => onCommitDoc((d) => ({ ...d, stbTable: (d.stbTable ?? []).filter((x) => x.name !== st.name) }), true)}
                      >
                        ×
                      </button>
                    </div>
                  ))
                )
              ) : (
                ctbTable.map((e) => (
                  <div key={e.sourceColor} className="layer-card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                    <span>{e.sourceColor} → {e.outputColor} ({e.lineweightMm < 0 ? 'ByObject' : `${e.lineweightMm} mm`} · {e.screening}%)</span>
                    <button
                      type="button"
                      className="mini-btn"
                      style={{ flex: '0 0 auto' }}
                      onClick={() => onCommitDoc((d) => ({ ...d, ctbTable: (d.ctbTable ?? []).filter((x) => x.sourceColor !== e.sourceColor) }), true)}
                    >
                      ×
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </div>
      <div className="modal-footer">
        <button type="button" className="btn-primary" onClick={onClose}>Close</button>
      </div>
    </>
  );
};

const XrefModal: React.FC<V3DialogsProps> = ({ doc, onClose, onCommitDoc, onLog, onAttachXrefFile, onReloadXrefFile }) => {
  const xrefs = doc.entities.filter((e) => e.type === 'xref');
  return (
    <>
      <div className="modal-header">
        <h3>External References Manager (XREF)</h3>
        <button type="button" onClick={onClose} aria-label="Close dialog" title="Close (Esc)">✕</button>
      </div>
      <div className="modal-body">
        <button type="button" className="btn-primary" style={{ marginBottom: 10 }} onClick={() => { onClose(); onAttachXrefFile(); }}>
          + Attach External DWG / DXF / F2D (XATTACH)
        </button>
        {xrefs.length === 0 ? (
          <p className="prop-hint">No External References attached yet.</p>
        ) : (
          xrefs.map((xr) =>
            xr.type === 'xref' ? (
              <div key={xr.id} className="layer-card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                <div>
                  <strong>{xr.name}</strong> ({xr.entities.length} objects)
                  <div style={{ fontSize: 10, color: 'var(--text-dim)' }}>{xr.fileName} · {xr.loaded ? 'Loaded' : 'Unloaded'}</div>
                </div>
                <div style={{ display: 'flex', gap: 4 }}>
                  <button
                    type="button"
                    className="mini-btn"
                    onClick={() => {
                      if (onReloadXrefFile) {
                        onClose();
                        onReloadXrefFile(xr.id);
                      }
                    }}
                    title="Re-read updated file from disk"
                  >
                    Reload File
                  </button>
                  <button
                    type="button"
                    className="mini-btn"
                    onClick={() =>
                      onCommitDoc((d) => ({
                        ...d,
                        entities: d.entities.map((e) => (e.id === xr.id && e.type === 'xref' ? { ...e, loaded: !e.loaded } : e)),
                      }), true)
                    }
                  >
                    {xr.loaded ? 'Unload' : 'Show'}
                  </button>
                  <button
                    type="button"
                    className="mini-btn accent"
                    onClick={() => {
                      onCommitDoc((d) => bindXrefIntoDocument(d, xr.id, 'bind'), true);
                      onLog([`XBIND: Bound Xref "${xr.name}" into drawing (clipping preserved).`]);
                    }}
                  >
                    Bind
                  </button>
                  <button
                    type="button"
                    className="mini-btn"
                    onClick={() => onCommitDoc((d) => ({ ...d, entities: d.entities.filter((e) => e.id !== xr.id) }), true)}
                  >
                    Detach
                  </button>
                </div>
              </div>
            ) : null,
          )
        )}
      </div>
      <div className="modal-footer">
        <button type="button" className="btn-secondary" onClick={onClose}>Close</button>
      </div>
    </>
  );
};

const TraceModal: React.FC<V3DialogsProps> = ({ doc, onClose, onCommitDoc, onLog }) => {
  const [name, setName] = useState(`Review_${(doc.traces?.length ?? 0) + 1}`);
  const traces = doc.traces ?? [];
  return (
    <>
      <div className="modal-header">
        <h3>Non-Destructive Review Traces (TRACE)</h3>
        <button type="button" onClick={onClose} aria-label="Close dialog" title="Close (Esc)">✕</button>
      </div>
      <div className="modal-body">
        <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
          <input type="text" style={{ flex: 1 }} value={name} onChange={(e) => setName(e.target.value)} />
          <button
            type="button"
            className="btn-primary"
            onClick={() => {
              // Strictly non-destructive: NEVER remove or move base-drawing entities into a Trace!
              const tr: TraceOverlay = {
                id: createId('trace'),
                name: name.trim() || 'Review Trace',
                author: 'Reviewer',
                createdAt: new Date().toISOString(),
                visible: true,
                entities: [],
              };
              onCommitDoc(
                (d) => ({
                  ...d,
                  traces: [...(d.traces ?? []), tr],
                  activeTraceId: tr.id,
                }),
                true,
              );
              setName(`Review_${traces.length + 2}`);
              onLog([`TRACE: Activated non-destructive review layer "${tr.name}". New drawing objects now route to this Trace without altering the base drawing until you click Exit Trace.`]);
            }}
          >
            + New & Activate
          </button>
        </div>
        {traces.length === 0 ? (
          <p className="prop-hint">No review traces yet. Create an active Trace to draw non-destructive review markups without altering the base drawing.</p>
        ) : (
          traces.map((tr) => {
            const isActive = doc.activeTraceId === tr.id;
            return (
              <div key={tr.id} className="layer-card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                <span><strong>{tr.name}</strong> ({tr.entities.length} markups){isActive ? ' · ACTIVE' : ''}</span>
                <div style={{ display: 'flex', gap: 4 }}>
                  <button
                    type="button"
                    className={`mini-btn ${isActive ? 'accent' : ''}`}
                    onClick={() =>
                      onCommitDoc((d) => ({ ...d, activeTraceId: isActive ? null : tr.id }), false)
                    }
                  >
                    {isActive ? 'Exit Trace' : 'Draw On'}
                  </button>
                  <button
                    type="button"
                    className={`mini-btn ${tr.visible ? 'accent' : ''}`}
                    onClick={() =>
                      onCommitDoc((d) => ({
                        ...d,
                        traces: (d.traces ?? []).map((t) => (t.id === tr.id ? { ...t, visible: !t.visible } : t)),
                      }), false)
                    }
                  >
                    {tr.visible ? 'Visible' : 'Hidden'}
                  </button>
                  <button
                    type="button"
                    className="mini-btn"
                    onClick={() =>
                      onCommitDoc(
                        (d) => ({
                          ...d,
                          activeTraceId: d.activeTraceId === tr.id ? null : d.activeTraceId,
                          traces: (d.traces ?? []).filter((t) => t.id !== tr.id),
                        }),
                        true,
                      )
                    }
                  >
                    ×
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>
      <div className="modal-footer">
        <button type="button" className="btn-secondary" onClick={onClose}>Close</button>
      </div>
    </>
  );
};

const VIEWPORT_SCALE_PRESETS = [0, 1, 2, 5, 10, 20, 25, 50, 100, 200, 500];

const formatViewportNumber = (n: number): string => {
  if (!Number.isFinite(n)) return '0';
  return Number(n.toFixed(4)).toString();
};

const ViewportNumberInput: React.FC<{
  label: string;
  value: number;
  min?: number;
  max?: number;
  onCommit: (next: number) => void;
}> = ({ label, value, min, max, onCommit }) => {
  const [draft, setDraft] = useState(() => formatViewportNumber(value));
  const cancelOnBlurRef = useRef(false);
  const skipNextBlurRef = useRef(false);

  useEffect(() => {
    setDraft(formatViewportNumber(value));
  }, [value]);

  const commit = () => {
    if (cancelOnBlurRef.current) {
      cancelOnBlurRef.current = false;
      setDraft(formatViewportNumber(value));
      return;
    }
    const trimmed = draft.trim().replace(',', '.');
    const parsed = Number(trimmed);
    if (!trimmed || !Number.isFinite(parsed)) {
      setDraft(formatViewportNumber(value));
      return;
    }
    let next = parsed;
    if (min !== undefined && next < min) next = min;
    if (max !== undefined && next > max) next = max;
    setDraft(formatViewportNumber(next));
    if (Math.abs(next - value) > 1e-6) {
      onCommit(next);
    }
  };

  return (
    <label style={{ fontSize: 10, display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
      <span>{label}</span>
      <input
        type="text"
        inputMode="decimal"
        aria-label={label}
        style={{ width: '100%', boxSizing: 'border-box', minWidth: 0 }}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          if (skipNextBlurRef.current) {
            skipNextBlurRef.current = false;
            return;
          }
          commit();
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            cancelOnBlurRef.current = false;
            commit();
            skipNextBlurRef.current = true;
            e.currentTarget.blur();
          } else if (e.key === 'Escape') {
            e.stopPropagation();
            cancelOnBlurRef.current = true;
            setDraft(formatViewportNumber(value));
            e.currentTarget.blur();
          }
        }}
      />
    </label>
  );
};

const LayoutsModal: React.FC<V3DialogsProps> = ({ doc, exportDoc, onClose, onCommitDoc, onLog, onDownloadBlob }) => {
  const initialLayoutId =
    doc.activeSpace !== 'model' && doc.layouts.some((l) => l.id === doc.activeSpace)
      ? doc.activeSpace
      : doc.layouts[0]?.id ?? '';
  const [selId, setSelId] = useState(initialLayoutId);
  const defaultSize: PaperSizeName = doc.settings.units === 'in' || doc.settings.units === 'ft' ? 'ArchD' : 'A3';
  const [newName, setNewName] = useState(`Layout ${doc.layouts.length + 1} (${defaultSize})`);
  const [newSize, setNewSize] = useState<PaperSizeName>(defaultSize);
  const [newOrientation, setNewOrientation] = useState<'landscape' | 'portrait'>('landscape');
  const activeLayout = doc.layouts.find((l) => l.id === selId) ?? doc.layouts[0];
  const [renameDraft, setRenameDraft] = useState(activeLayout?.name ?? '');

  useEffect(() => {
    setRenameDraft(activeLayout?.name ?? '');
  }, [activeLayout?.id, activeLayout?.name]);

  const addViewport = () => {
    if (!activeLayout) return;
    const existing = activeLayout.viewports ?? [];
    const base = PAPER_SIZES_MM[activeLayout.paperSize] ?? PAPER_SIZES_MM.A3;
    const pw = activeLayout.orientation === 'landscape' ? Math.max(base.width, base.height) : Math.min(base.width, base.height);
    const ph = activeLayout.orientation === 'landscape' ? Math.min(base.width, base.height) : Math.max(base.width, base.height);
    const idx = existing.length;
    const availW = Math.max(80, pw - 34);
    const availH = Math.max(80, ph - 50);
    // Tile cleanly in non-overlapping 2-column × 2-row grid!
    const col = idx % 2;
    const row = Math.floor(idx / 2) % 2;
    const cellW = Math.floor((availW - 8) * 0.5);
    const cellH = Math.floor((availH - 8) * 0.5);
    const vp: PaperViewport = {
      id: createId('vp'),
      x: 15 + col * (cellW + 8),
      y: 36 + (1 - row) * (cellH + 8),
      width: cellW,
      height: cellH,
      camera: { ...doc.camera },
      scale: idx === 0 ? 0 : 50,
      locked: false,
      frozenLayers: [],
    };
    onCommitDoc(
      (d) => ({
        ...d,
        layouts: d.layouts.map((l) => (l.id === activeLayout.id ? { ...l, viewports: [...(l.viewports ?? []), vp] } : l)),
      }),
      true,
    );
    onLog([`MVIEW: Added viewport #${idx + 1} (${cellW}×${cellH} mm) at (${vp.x}, ${vp.y}) on "${activeLayout.name}".`]);
  };

  const updateViewport = (vpId: string, updater: (vp: PaperViewport) => PaperViewport) => {
    if (!activeLayout) return;
    onCommitDoc(
      (d) => ({
        ...d,
        layouts: d.layouts.map((l) =>
          l.id === activeLayout.id
            ? { ...l, viewports: (l.viewports ?? []).map((v) => (v.id === vpId ? updater(v) : v)) }
            : l,
        ),
      }),
      true,
    );
  };

  const commitLayoutRename = () => {
    if (!activeLayout) return;
    const trimmed = renameDraft.trim();
    if (!trimmed) {
      setRenameDraft(activeLayout.name);
      return;
    }
    if (trimmed === activeLayout.name) return;
    onCommitDoc(
      (d) => ({
        ...d,
        layouts: d.layouts.map((l) => (l.id === activeLayout.id ? { ...l, name: trimmed } : l)),
      }),
      true,
    );
    onLog([`LAYOUT: Renamed "${activeLayout.name}" to "${trimmed}".`]);
  };

  const deleteActiveLayout = () => {
    if (!activeLayout || doc.layouts.length <= 1) return;
    const remaining = doc.layouts.filter((l) => l.id !== activeLayout.id);
    const fallback = remaining[0];
    onCommitDoc(
      (d) => {
        const nextLayouts = d.layouts.filter((l) => l.id !== activeLayout.id);
        return {
          ...d,
          layouts: nextLayouts,
          activeSpace: d.activeSpace === activeLayout.id ? (nextLayouts[0]?.id ?? 'model') : d.activeSpace,
        };
      },
      true,
    );
    if (fallback) setSelId(fallback.id);
    onLog([`LAYOUT: Deleted paper space sheet "${activeLayout.name}".`]);
  };

  return (
    <>
      <div className="modal-header">
        <h3>Layouts, MVIEW Viewports & Multi-Sheet Publish (LAYOUT / MV / PUBLISH)</h3>
        <button type="button" onClick={onClose} aria-label="Close dialog" title="Close (Esc)">✕</button>
      </div>
      <div className="modal-body">
        <div style={{ display: 'flex', gap: 6, marginBottom: 10, flexWrap: 'wrap' }}>
          <input type="text" style={{ flex: '1 1 140px', minWidth: 0 }} value={newName} onChange={(e) => setNewName(e.target.value)} />
          <select value={newSize} onChange={(e) => setNewSize(e.target.value as PaperSizeName)}>
            {(Object.keys(PAPER_SIZES_MM) as PaperSizeName[]).map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
          <select value={newOrientation} onChange={(e) => setNewOrientation(e.target.value as 'landscape' | 'portrait')}>
            <option value="landscape">Landscape</option>
            <option value="portrait">Portrait</option>
          </select>
          <button
            type="button"
            className="btn-primary"
            onClick={() => {
              const nl: LayoutConfig = {
                id: createId('layout'),
                name: newName.trim() || `Layout ${doc.layouts.length + 1}`,
                paperSize: newSize,
                orientation: newOrientation,
                scale: 0,
                monochrome: false,
                showTitleBlock: true,
                title: doc.name,
                author: 'Desk2D User',
                drawingNumber: `DWG-00${doc.layouts.length + 1}`,
                revision: 'A',
              };
              onCommitDoc((d) => ({ ...d, layouts: [...d.layouts, nl], activeSpace: nl.id }), true);
              setSelId(nl.id);
              setNewName(`Layout ${doc.layouts.length + 2} (${newSize})`);
              onLog([`LAYOUT: Created paper space sheet "${nl.name}".`]);
            }}
          >
            + Add Layout
          </button>
        </div>

        <div className="mini-row" style={{ marginBottom: 8, flexWrap: 'wrap' }}>
          {doc.layouts.map((l) => (
            <button
              key={l.id}
              type="button"
              className={`mini-btn ${activeLayout?.id === l.id ? 'accent' : ''}`}
              onClick={() => {
                setSelId(l.id);
                onCommitDoc((d) => ({ ...d, activeSpace: l.id }), false);
              }}
            >
              {l.name} ({l.viewports?.length ?? 1} VP)
            </button>
          ))}
        </div>

        {activeLayout && (
          <div className="layer-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginBottom: 6 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flex: '1 1 200px', minWidth: 0 }}>
                <input
                  type="text"
                  aria-label="Layout name"
                  style={{ flex: '1 1 120px', minWidth: 0, fontWeight: 600 }}
                  value={renameDraft}
                  onChange={(e) => setRenameDraft(e.target.value)}
                  onBlur={commitLayoutRename}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      commitLayoutRename();
                      e.currentTarget.blur();
                    }
                  }}
                />
                <span style={{ fontSize: 11, color: 'var(--text-dim)', whiteSpace: 'nowrap' }}>
                  {activeLayout.paperSize} ({activeLayout.orientation})
                </span>
              </div>
              <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
                <button
                  type="button"
                  className="mini-btn"
                  style={{ flex: '0 0 auto' }}
                  onClick={() => {
                    const nextOrient: 'landscape' | 'portrait' = activeLayout.orientation === 'landscape' ? 'portrait' : 'landscape';
                    onCommitDoc(
                      (d) => ({
                        ...d,
                        layouts: d.layouts.map((l) => (l.id === activeLayout.id ? { ...l, orientation: nextOrient } : l)),
                      }),
                      true,
                    );
                  }}
                  title="Toggle Portrait / Landscape"
                >
                  {activeLayout.orientation === 'landscape' ? 'Portrait' : 'Landscape'}
                </button>
                {doc.layouts.length > 1 && (
                  <button
                    type="button"
                    className="mini-btn"
                    style={{ flex: '0 0 auto' }}
                    onClick={deleteActiveLayout}
                  >
                    Delete Sheet
                  </button>
                )}
                <button type="button" className="mini-btn accent" style={{ flex: '0 0 auto' }} onClick={addViewport}>
                  + Add MVIEW Viewport
                </button>
              </div>
            </div>
            {(activeLayout.viewports ?? []).length === 0 ? (
              <p className="prop-hint">Using default single auto-fit sheet viewport. Click "+ Add MVIEW Viewport" for multi-scale detail sheets.</p>
            ) : (
              (activeLayout.viewports ?? []).map((vp, idx) => {
                const scaleOptions = VIEWPORT_SCALE_PRESETS.includes(vp.scale)
                  ? VIEWPORT_SCALE_PRESETS
                  : [...VIEWPORT_SCALE_PRESETS, vp.scale].sort((a, b) => a - b);
                return (
                  <div key={vp.id} style={{ borderTop: '1px solid var(--border)', paddingTop: 6, marginTop: 6, fontSize: 11 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <strong>VP #{idx + 1}</strong>
                      <select
                        value={vp.scale}
                        onChange={(e) => updateViewport(vp.id, (v) => ({ ...v, scale: Number(e.target.value) }))}
                      >
                        {scaleOptions.map((sc) => (
                          <option key={sc} value={sc}>
                            {sc === 0 ? 'Fit' : `1:${formatViewportNumber(sc)}`}
                          </option>
                        ))}
                      </select>
                      <label style={{ display: 'inline-flex', flexDirection: 'row', alignItems: 'center', gap: 3 }}>
                        <input type="checkbox" checked={vp.locked} onChange={(e) => updateViewport(vp.id, (v) => ({ ...v, locked: e.target.checked }))} />
                        Lock
                      </label>
                      <button
                        type="button"
                        className="mini-btn"
                        style={{ flex: '0 0 auto', marginLeft: 'auto' }}
                        onClick={() =>
                          onCommitDoc((d) => ({
                            ...d,
                            layouts: d.layouts.map((l) =>
                              l.id === activeLayout.id ? { ...l, viewports: (l.viewports ?? []).filter((v) => v.id !== vp.id) } : l,
                            ),
                          }), true)
                        }
                      >
                        Remove
                      </button>
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 6, marginTop: 6 }}>
                      <ViewportNumberInput label="X" value={vp.x} min={-5000} max={5000} onCommit={(next) => updateViewport(vp.id, (v) => ({ ...v, x: next }))} />
                      <ViewportNumberInput label="Y" value={vp.y} min={-5000} max={5000} onCommit={(next) => updateViewport(vp.id, (v) => ({ ...v, y: next }))} />
                      <ViewportNumberInput label="W" value={vp.width} min={5} max={5000} onCommit={(next) => updateViewport(vp.id, (v) => ({ ...v, width: next }))} />
                      <ViewportNumberInput label="H" value={vp.height} min={5} max={5000} onCommit={(next) => updateViewport(vp.id, (v) => ({ ...v, height: next }))} />
                      <ViewportNumberInput label="Cam X" value={vp.camera.x} onCommit={(next) => updateViewport(vp.id, (v) => ({ ...v, camera: { ...v.camera, x: next } }))} />
                      <ViewportNumberInput label="Cam Y" value={vp.camera.y} onCommit={(next) => updateViewport(vp.id, (v) => ({ ...v, camera: { ...v.camera, y: next } }))} />
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginTop: 6, flexWrap: 'wrap' }}>
                      <span style={{ fontSize: 10, color: 'var(--text-dim)' }}>VP Freeze:</span>
                      {doc.layers.map((l) => {
                        const frozen = vp.frozenLayers.includes(l.name);
                        return (
                          <button
                            key={l.name}
                            type="button"
                            className={`mini-btn ${frozen ? 'accent' : ''}`}
                            style={{ flex: '0 0 auto', fontSize: 9.5, height: 18, padding: '0 5px' }}
                            onClick={() =>
                              updateViewport(vp.id, (v) => ({
                                ...v,
                                frozenLayers: frozen ? v.frozenLayers.filter((n) => n !== l.name) : [...v.frozenLayers, l.name],
                              }))
                            }
                          >
                            {l.name}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}
      </div>
      <div className="modal-footer">
        <button
          type="button"
          className="btn-primary"
          onClick={() => {
            const targetDoc = exportDoc ?? doc;
            const bytes = exportMultiLayoutPdf(targetDoc);
            const pdfNotices = summarizePdfExportSimplifications(targetDoc);
            onDownloadBlob(new Blob([bytes as unknown as BlobPart], { type: 'application/pdf' }), `${targetDoc.name}_SheetSet.pdf`);
            onLog([
              `PUBLISH: Exported ${targetDoc.layouts.length}-sheet Vector PDF "${targetDoc.name}_SheetSet.pdf".`,
              ...(pdfNotices.length > 0 ? [`PDF export notice: ${pdfNotices.join('; ')}.`] : []),
            ]);
          }}
        >
          Publish All {(exportDoc ?? doc).layouts.length} Sheets to PDF
        </button>
        <button type="button" className="btn-secondary" onClick={onClose}>Close</button>
      </div>
    </>
  );
};

const SpellModal: React.FC<V3DialogsProps> = ({ doc, onClose, onCommitDoc, onLog }) => {
  const [ignored, setIgnored] = useState<string[]>([]);
  const issues = useMemo(() => spellCheckDocument(doc, ignored), [doc, ignored]);
  const replaceWord = (entityId: string, wrong: string, fixed: string) => {
    const re = new RegExp(`\\b${wrong.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'g');
    onCommitDoc(
      (d) => ({
        ...d,
        entities: d.entities.map((e) => {
          if (e.id !== entityId) return e;
          if (e.type === 'text' || e.type === 'mtext' || e.type === 'leader' || e.type === 'arctext') {
            return { ...e, text: e.text.replace(re, fixed) };
          }
          if (e.type === 'table') {
            return {
              ...e,
              ...(e.title ? { title: e.title.replace(re, fixed) } : {}),
              cells: e.cells.map((row) => row.map((cell) => cell.replace(re, fixed))),
            };
          }
          if (e.type === 'dimension') {
            return {
              ...e,
              ...(e.textOverride ? { textOverride: e.textOverride.replace(re, fixed) } : {}),
              ...(e.inspection?.label ? { inspection: { ...e.inspection, label: e.inspection.label.replace(re, fixed) } } : {}),
            };
          }
          if (e.type === 'insert' && e.attributes) {
            const nextAttrs: Record<string, string> = {};
            for (const [k, v] of Object.entries(e.attributes)) {
              nextAttrs[k] = v.replace(re, fixed);
            }
            return { ...e, attributes: nextAttrs };
          }
          return e;
        }),
      }),
      true,
    );
    onLog([`SPELL: Replaced "${wrong}" with "${fixed}".`]);
  };

  return (
    <>
      <div className="modal-header">
        <h3>Drawing Spell Checker (SPELL)</h3>
        <button type="button" onClick={onClose} aria-label="Close dialog" title="Close (Esc)">✕</button>
      </div>
      <div className="modal-body">
        {issues.length === 0 ? (
          <p className="prop-hint" style={{ color: 'var(--green)' }}>✓ No spelling issues found across the drawing.</p>
        ) : (
          <div style={{ maxHeight: 240, overflowY: 'auto' }}>
            {issues.map((iss, idx) => (
              <div key={`${iss.entityId}-${iss.word}-${idx}`} className="layer-card" style={{ marginBottom: 6 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                  <div><strong>{iss.word}</strong> <span style={{ fontSize: 10, color: 'var(--text-dim)' }}>in "{iss.context}"</span></div>
                  <button
                    type="button"
                    className="mini-btn"
                    style={{ flex: '0 0 auto' }}
                    onClick={() => setIgnored((prev) => [...prev, iss.word])}
                  >
                    Ignore
                  </button>
                </div>
                <div style={{ display: 'flex', gap: 4, marginTop: 4, flexWrap: 'wrap' }}>
                  {iss.suggestions.length === 0 ? (
                    <span style={{ fontSize: 10, color: 'var(--text-dim)' }}>No suggestions</span>
                  ) : (
                    iss.suggestions.map((s) => (
                      <button key={s} type="button" className="mini-btn accent" style={{ flex: '0 0 auto' }} onClick={() => replaceWord(iss.entityId, iss.word, s)}>
                        → {s}
                      </button>
                    ))
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="modal-footer">
        <button type="button" className="btn-primary" onClick={onClose}>Close</button>
      </div>
    </>
  );
};

const AliasesModal: React.FC<V3DialogsProps> = ({ doc, onClose, onCommitDoc, onLog }) => {
  const [alias, setAlias] = useState('');
  const [target, setTarget] = useState('LINE');
  const entries = Object.entries(doc.customAliases ?? {});
  return (
    <>
      <div className="modal-header">
        <h3>Custom Command Aliases (ALIASEDIT / CUI)</h3>
        <button type="button" onClick={onClose} aria-label="Close dialog" title="Close (Esc)">✕</button>
      </div>
      <div className="modal-body">
        <div style={{ display: 'flex', gap: 6, marginBottom: 10 }}>
          <input type="text" style={{ width: 90 }} value={alias} onChange={(e) => setAlias(e.target.value.toUpperCase())} placeholder="Alias (e.g. LL)" />
          <input type="text" style={{ flex: 1 }} value={target} onChange={(e) => setTarget(e.target.value.toUpperCase())} placeholder="Target Command (e.g. LINE)" />
          <button
            type="button"
            className="btn-primary"
            disabled={!alias.trim() || !target.trim()}
            onClick={() => {
              const a = alias.trim().toUpperCase();
              const t = target.trim().toUpperCase();
              onCommitDoc((d) => ({ ...d, customAliases: { ...(d.customAliases ?? {}), [a]: t } }), false);
              setAlias('');
              onLog([`ALIASEDIT: Bound alias "${a}" -> "${t}".`]);
            }}
          >
            + Bind
          </button>
        </div>
        {entries.length === 0 ? (
          <p className="prop-hint">No custom aliases defined yet (150+ standard 2D CAD aliases are built in).</p>
        ) : (
          entries.map(([a, t]) => (
            <div key={a} className="layer-card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
              <span><code>{a}</code> → <code>{t}</code></span>
              <button
                type="button"
                className="mini-btn"
                style={{ flex: '0 0 auto' }}
                onClick={() =>
                  onCommitDoc((d) => {
                    const next = { ...(d.customAliases ?? {}) };
                    delete next[a];
                    return { ...d, customAliases: next };
                  }, false)
                }
              >
                ×
              </button>
            </div>
          ))
        )}
      </div>
      <div className="modal-footer">
        <button type="button" className="btn-primary" onClick={onClose}>Close</button>
      </div>
    </>
  );
};

const FieldModal: React.FC<V3DialogsProps> = ({ doc, onClose, onCommitDoc, onLog }) => {
  const [tpl, setTpl] = useState('%<\\AcVar Filename>% — %<\\AcVar Date>%');
  const [h, setH] = useState(doc.settings.textHeight || 12);
  const [px, setPx] = useState(Math.round(doc.camera.x));
  const [py, setPy] = useState(Math.round(doc.camera.y));
  const preview = evaluateFieldText(tpl, doc);

  return (
    <>
      <div className="modal-header">
        <h3>Insert Dynamic CAD Field (FIELD)</h3>
        <button type="button" onClick={onClose} aria-label="Close dialog" title="Close (Esc)">✕</button>
      </div>
      <div className="modal-body grid-2">
        <div className="span-2 mini-row" style={{ flexWrap: 'wrap' }}>
          {[
            ['Date', '%<\\AcVar Date>%'],
            ['Filename', '%<\\AcVar Filename>%'],
            ['Object Count', 'Objects: %<\\AcVar EntityCount>%'],
            ['Units', 'Units: %<\\AcVar Units>%'],
            ['Layers', 'Layers: %<\\AcVar LayerCount>%'],
          ].map(([lbl, expr]) => (
            <button key={lbl} type="button" className="mini-btn" onClick={() => setTpl(expr)}>{lbl}</button>
          ))}
        </div>
        <label className="span-2">Field Expression<input type="text" value={tpl} onChange={(e) => setTpl(e.target.value)} /></label>
        <label>Insert X<input type="number" step="any" value={px} onChange={(e) => setPx(Number(e.target.value) || 0)} /></label>
        <label>Insert Y<input type="number" step="any" value={py} onChange={(e) => setPy(Number(e.target.value) || 0)} /></label>
        <label>Text Height<input type="number" min={0.001} step="any" value={h} onChange={(e) => setH(Number(e.target.value) || doc.settings.textHeight || 0.125)} /></label>
        <div className="prop-kv" style={{ alignSelf: 'end', padding: '6px 8px', background: 'var(--bg-chrome)', border: '1px solid var(--border)', borderRadius: 4 }}>
          <span>Live Value</span>
          <strong style={{ color: 'var(--green)' }}>{preview}</strong>
        </div>
      </div>
      <div className="modal-footer">
        <button
          type="button"
          className="btn-secondary"
          onClick={() => {
            onCommitDoc((d) => refreshDocumentFields(d), true);
            onLog(['FIELD: Refreshed all dynamic fields in drawing.']);
          }}
        >
          Refresh All Fields
        </button>
        <button
          type="button"
          className="btn-primary"
          onClick={() => {
            const activeStyle = doc.currentTextStyle
              ? doc.textStyles?.find((s) => s.name === doc.currentTextStyle)
              : undefined;
            const ent: CadEntity = {
              ...makeBaseProps(doc),
              layer: doc.layers.some((l) => l.name === 'TEXT') ? 'TEXT' : doc.currentLayer,
              type: 'text',
              position: { x: px, y: py },
              text: preview,
              fieldExpr: tpl,
              height: h,
              rotation: 0,
              align: 'left',
              ...(doc.currentTextStyle ? { styleName: doc.currentTextStyle } : {}),
              ...(activeStyle?.fontFamily ? { fontFamily: activeStyle.fontFamily } : {}),
              ...(activeStyle?.widthFactor ? { widthFactor: activeStyle.widthFactor } : {}),
              ...(activeStyle?.obliqueDeg && Math.abs(activeStyle.obliqueDeg) > 1e-4
                ? { obliqueDeg: activeStyle.obliqueDeg }
                : {}),
              ...(activeStyle?.bold ? { bold: true } : {}),
              ...(activeStyle?.italic ? { italic: true } : {}),
              ...(activeStyle?.annotative ? { annotative: true } : {}),
            };
            onCommitDoc((d) => ({ ...d, entities: [...d.entities, ent] }), true);
            onLog([`FIELD: Placed dynamic field "${preview}" at (${px}, ${py}).`]);
            onClose();
          }}
        >
          Insert Field
        </button>
      </div>
    </>
  );
};

const AttributesModal: React.FC<V3DialogsProps> = ({ doc, selectedIds, onClose, onCommitDoc, onLog }) => {
  const blockNames = Object.keys(doc.blocks);
  const selectedInsert = doc.entities.find((e) => selectedIds.has(e.id) && e.type === 'insert');
  const [blkName, setBlkName] = useState(
    selectedInsert?.type === 'insert' ? selectedInsert.blockName : blockNames[0] ?? '',
  );
  const [tag, setTag] = useState('TAG_NO');
  const [prompt, setPrompt] = useState('Enter Tag Number');
  const [defVal, setDefVal] = useState('A-01');
  const blk = doc.blocks[blkName];

  return (
    <>
      <div className="modal-header">
        <h3>Block Attributes Manager (ATTDEF / BATTMAN / ATTEDIT)</h3>
        <button type="button" onClick={onClose} aria-label="Close dialog" title="Close (Esc)">✕</button>
      </div>
      <div className="modal-body grid-2">
        {blockNames.length === 0 ? (
          <p className="span-2 prop-hint">No blocks defined yet. Create a block or insert one from Tool Palettes first.</p>
        ) : (
          <>
            <label className="span-2">
              Block Definition
              <select value={blkName} onChange={(e) => setBlkName(e.target.value)}>
                {blockNames.map((n) => <option key={n} value={n}>{n} ({doc.blocks[n].attDefs?.length ?? 0} attributes)</option>)}
              </select>
            </label>
            <label>Attribute Tag<input type="text" value={tag} onChange={(e) => setTag(e.target.value.toUpperCase())} /></label>
            <label>Default Value<input type="text" value={defVal} onChange={(e) => setDefVal(e.target.value)} /></label>
            <label className="span-2">Prompt<input type="text" value={prompt} onChange={(e) => setPrompt(e.target.value)} /></label>
            <button
              type="button"
              className="btn-primary span-2"
              onClick={() => {
                const attH = doc.settings.textHeight > 0 ? doc.settings.textHeight : 10;
                const def: BlockAttributeDef = {
                  tag: tag.trim().toUpperCase() || 'ATTR',
                  prompt,
                  defaultValue: defVal,
                  position: { x: 0, y: Number((-(blk?.attDefs?.length ?? 0) * attH * 1.4 - attH * 1.6).toFixed(4)) },
                  height: attH,
                };
                onCommitDoc((d) => syncBlockAttributes(addAttributeDefToBlock(d, blkName, def), blkName), true);
                onLog([`ATTDEF: Added attribute "${def.tag}" to block "${blkName}" and synced inserts.`]);
              }}
            >
              + Add Attribute Definition & Sync (ATTSYNC)
            </button>
            <div className="span-2">
              {(blk?.attDefs ?? []).map((ad) => (
                <div key={ad.tag} className="layer-card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                  <span><code>{ad.tag}</code> = "{ad.defaultValue}"</span>
                  <button
                    type="button"
                    className="mini-btn"
                    style={{ flex: '0 0 auto' }}
                    onClick={() => onCommitDoc((d) => syncBlockAttributes(removeAttributeDefFromBlock(d, blkName, ad.tag), blkName), true)}
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
            {selectedInsert && selectedInsert.type === 'insert' && (
              <div className="span-2" style={{ borderTop: '1px solid var(--border)', paddingTop: 8 }}>
                <div className="prop-section-title">Selected Insert Attribute Values (ATTEDIT)</div>
                {Object.entries(selectedInsert.attributes ?? {}).map(([k, v]) => (
                  <label key={k} style={{ display: 'block', marginBottom: 4 }}>
                    {k}
                    <input
                      type="text"
                      value={v}
                      onChange={(e) =>
                        onCommitDoc((d) => updateInsertAttributes(d, selectedInsert.id, { ...(selectedInsert.attributes ?? {}), [k]: e.target.value }), true)
                      }
                    />
                  </label>
                ))}
              </div>
            )}
          </>
        )}
      </div>
      <div className="modal-footer">
        <button type="button" className="btn-primary" onClick={onClose}>Close</button>
      </div>
    </>
  );
};
