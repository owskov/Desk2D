import React, { useEffect, useMemo, useRef, useState } from 'react';
import { NumberInput } from './NumberInput';
import { stashDialogDraft, useDialogDraft } from './dialogDrafts';
import { SectionStylesPanel } from './SectionStylesPanel';
import { annotationLayerFor, placementBlockedReason, type PlaceEntitiesRequest } from '../engine/annotatePlacement';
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
  BlockDefinition,
  CadDocument,
  CadEntity,
  compareDrawings,
  countDrawingObjects,
  createCountTableEntity,
  createId,
  createToleranceEntity,
  dataExtractionToCsv,
  dataExtractionToTable,
  DimensionalConstraintKind,
  DimStyle,
  DwgCompareResult,
  extractDrawingData,
  GDT_SYMBOL_CHAR,
  GdtSymbol,
  GeometricConstraintKind,
  importCompareEntities,
  isEntityLocked,
  isEntityVisible,
  LayoutConfig,
  makeBaseProps,
  PAPER_SIZES_MM,
  PaperSizeName,
  PaperViewport,
  PlotStyleEntry,
  removeAttributeDefFromBlock,
  restoreLayerState,
  saveLayerState,
  spellCheckDocument,
  syncBlockAttributes,
  TextStyle,
  ToleranceEntity,
  TraceOverlay,
  updateInsertAttributes,
  upsertDimStyle,
  UserParameter,
} from '@core/index';
import { isMutantActive } from '@core/testHooks';
import {
  autoConstrainEntities,
  deleteConstraintsForEntities,
  getConstraintEntityBounds,
  type InteractiveConstraintPickSpec,
  isEntityCompatibleWithConstraint,
  resolveParameters,
  solveConstraints,
  solveConstraintsSafe,
  tryApplyConstraintSafely,
  validateConstraintEntities,
} from '@parametric/index';
import { evaluateFieldText, HostHistoryState, refreshDocumentFields, runAutoLisp, runCadScript, UndoControlMode } from '@scripting/index';
import { SymbolLibraryBrowser } from './V4Dialogs';
import type { StandardPartKind } from '@niche/index';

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
  onCommitDoc: (
    patch: (d: CadDocument) => CadDocument,
    pushUndo?: boolean,
    opts?: { preFinalized?: boolean },
  ) => void;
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
  onStartPlaceSymbol?: (block: BlockDefinition, displayName: string, scale: number, rotDeg: number) => void;
  /** Canvas-first placement with ghost + OSNAP for annotation objects built in a dialog. */
  onStartPlaceEntities?: (req: PlaceEntitiesRequest) => void;
  /** Section Styles: "Select Objects on Canvas →" pick, then the Section tab reopens. */
  onStartSectionStylePick?: () => void;
  /** Run a command by name (used for "Select Objects on Canvas →" escape hatches). */
  onRunCommand?: (cmd: string) => void;
  onStartConstrainPick?: (spec: InteractiveConstraintPickSpec, preselectedIds?: readonly string[]) => void;
  onOpenSymbolLibrary?: () => void;
  onOpenStandardParts?: (kind?: StandardPartKind) => void;
  onOpenCreateBlock?: () => void;
  activeBeditBlock?: string | null;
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
    if (doc.activeTraceId) {
      setFormError('TRACE review mode is active: exit Trace before editing user parameters.');
      return;
    }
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
    const solved = solveConstraintsSafe({ ...doc, parameters: validation.resolved });
    if (solved.rolledBack || !Number.isFinite(solved.maxError) || (solved.totalCount > 0 && !solved.converged && solved.maxError > 0.5)) {
      const msg = solved.warning ?? `Could not satisfy constraints with "${clean} = ${exprClean}"; drawing left unchanged.`;
      setFormError(msg);
      onLog([`PARAMETERS: ${msg}`]);
      return;
    }
    setFormError(null);
    const solvedDoc = solved.doc;
    onCommitDoc(() => solvedDoc, true);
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

const ConstraintsModal: React.FC<V3DialogsProps> = ({
  doc,
  initialTab,
  selectedIds,
  activeBeditBlock,
  onClose,
  onCommitDoc,
  onLog,
  onStartConstrainPick,
}) => {
  const [cat, setCat] = useState<'geometric' | 'dimensional'>(initialTab === 'dim' ? 'dimensional' : 'geometric');
  const [gKind, setGKind] = useState<GeometricConstraintKind>('horizontal');
  const [dKind, setDKind] = useState<DimensionalConstraintKind>('distance');
  const [expr, setExpr] = useState('100');
  const [paramName, setParamName] = useState('');
  const [overwriteExistingParam, setOverwriteExistingParam] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  useEffect(() => {
    if (initialTab === 'dim') setCat('dimensional');
    else if (initialTab === 'geom') setCat('geometric');
  }, [initialTab]);

  const activeKind = cat === 'geometric' ? gKind : dKind;
  const bounds = getConstraintEntityBounds(cat, activeKind);
  const existingParam = useMemo(() => {
    if (cat !== 'dimensional') return undefined;
    const clean = paramName.trim();
    if (!clean) return undefined;
    return (doc.parameters ?? []).find((p) => p.name === clean);
  }, [cat, paramName, doc.parameters]);

  // Filter selected entities to unlocked, visible entities geometrically compatible with the chosen constraint kind
  const { compatibleIds, compatibleEntities, preseedIds, compatibilityWarning } = useMemo(() => {
    const byId = new Map(doc.entities.map((e) => [e.id, e]));
    const picked: CadEntity[] = [];
    for (const id of selectedIds) {
      const ent = byId.get(id);
      if (ent) picked.push(ent);
    }
    let skippedLocked = 0;
    let skippedHidden = 0;
    const compat: CadEntity[] = [];
    for (const ent of picked) {
      if (!isEntityVisible(ent, doc)) {
        skippedHidden++;
        continue;
      }
      if (isEntityLocked(ent, doc)) {
        skippedLocked++;
        continue;
      }
      if (activeKind === 'symmetric' && compat.length === 2) {
        if (ent.type === 'line' || (ent.type === 'polyline' && ent.vertices.length >= 2)) {
          compat.push(ent);
        }
        continue;
      }
      if (isEntityCompatibleWithConstraint(ent, cat, activeKind).ok) {
        compat.push(ent);
      }
    }
    const targetSlice = compat.slice(0, bounds.max);
    const check = validateConstraintEntities(targetSlice, cat, activeKind, true);
    let warn: string | null = null;
    if (picked.length > 0 && !check.ok) {
      if (targetSlice.length === 0 && skippedLocked > 0) {
        warn = `${skippedLocked} selected object(s) are on a locked layer. Unlock the layer first or pick unlocked objects on canvas.`;
      } else if (targetSlice.length === 0 && skippedHidden > 0) {
        warn = `${skippedHidden} selected object(s) are on a hidden/frozen layer.`;
      } else {
        warn = check.reason ?? `Selected object(s) are not compatible with ${activeKind.toUpperCase()}.`;
      }
    }
    const canPreseed =
      targetSlice.length < bounds.min &&
      validateConstraintEntities(targetSlice, cat, activeKind, false).ok;
    return {
      compatibleIds: targetSlice.map((e) => e.id),
      compatibleEntities: targetSlice,
      preseedIds: canPreseed ? targetSlice.map((e) => e.id) : [],
      compatibilityWarning: warn,
    };
  }, [doc, selectedIds, cat, activeKind, bounds.min, bounds.max]);

  const canApplyDirect =
    compatibleEntities.length >= bounds.min &&
    validateConstraintEntities(compatibleEntities, cat, activeKind, true).ok;

  const deadEndMutant =
    typeof __FREE2DCAD_MUTANT_HARNESS__ !== 'undefined' &&
    __FREE2DCAD_MUTANT_HARNESS__ &&
    isMutantActive('M16_CONSTRAINT_DEADEND_DISABLED');

  const startCanvasPick = () => {
    if (doc.activeTraceId) {
      setErrorMsg('TRACE review mode is active: exit Trace before adding parametric constraints.');
      return;
    }
    if (activeBeditBlock) {
      setErrorMsg(`Block Editor ("${activeBeditBlock}") is active: close BEDIT before adding drawing-level constraints.`);
      return;
    }
    if (!onStartConstrainPick) return;
    const spec: InteractiveConstraintPickSpec = {
      category: cat,
      kind: activeKind,
      ...(cat === 'dimensional'
        ? {
            expression: expr.trim() || '50',
            parameterName: paramName.trim() || undefined,
            overwriteExistingParam: Boolean(existingParam && overwriteExistingParam),
          }
        : {}),
    };
    onStartConstrainPick(spec, preseedIds);
    onClose();
  };

  const apply = () => {
    if (doc.activeTraceId) {
      setErrorMsg('TRACE review mode is active: exit Trace before adding parametric constraints.');
      return;
    }
    if (activeBeditBlock) {
      setErrorMsg(`Block Editor ("${activeBeditBlock}") is active: close BEDIT before adding drawing-level constraints.`);
      return;
    }
    if (!canApplyDirect) {
      if (onStartConstrainPick) {
        startCanvasPick();
        return;
      }
      setErrorMsg(compatibilityWarning ?? `Select at least ${bounds.min} compatible object(s) first.`);
      return;
    }
    const outcome = tryApplyConstraintSafely(doc, {
      category: cat,
      kind: activeKind,
      entityIds: compatibleIds,
      ...(cat === 'dimensional'
        ? {
            expression: expr.trim() || '50',
            parameterName: paramName.trim() || undefined,
            overwriteExistingParam: Boolean(existingParam && overwriteExistingParam),
          }
        : {}),
    });
    if (!outcome.ok) {
      const msg = outcome.warning ?? `Could not satisfy ${activeKind.toUpperCase()}; drawing left unchanged.`;
      setErrorMsg(msg);
      onLog([`CONSTRAINT: ${msg}`]);
      return;
    }
    setErrorMsg(null);
    const solvedDoc = outcome.doc;
    onCommitDoc(() => solvedDoc, true);
    onLog([
      `CONSTRAINT: Applied ${activeKind} to ${compatibleIds.length} object(s) and solved (${outcome.solveResult?.satisfiedCount ?? 0}/${outcome.solveResult?.totalCount ?? 0} satisfied).`,
    ]);
    onClose();
  };

  const countHint =
    bounds.min === bounds.max
      ? `${bounds.min} object${bounds.min > 1 ? 's' : ''}`
      : `${bounds.min}–${bounds.max} objects`;

  return (
    <>
      <div className="modal-header">
        <h3>Apply 2D Parametric Constraint (GCON / DCON)</h3>
        <button type="button" onClick={onClose} aria-label="Close dialog" title="Close (Esc)">✕</button>
      </div>
      <div className="modal-body grid-2">
        <div className="span-2 mini-row">
          <button
            type="button"
            data-testid="constraint-tab-geom"
            className={`mini-btn ${cat === 'geometric' ? 'accent' : ''}`}
            onClick={() => { setCat('geometric'); setErrorMsg(null); }}
          >
            Geometric (GCON)
          </button>
          <button
            type="button"
            data-testid="constraint-tab-dim"
            className={`mini-btn ${cat === 'dimensional' ? 'accent' : ''}`}
            onClick={() => { setCat('dimensional'); setErrorMsg(null); }}
          >
            Dimensional (DCON)
          </button>
        </div>
        <p className="span-2 prop-hint">
          Compatible selected: <strong>{compatibleIds.length}</strong> (of {selectedIds.size}) · <code>{activeKind.toUpperCase()}</code> takes <strong>{countHint}</strong>.{' '}
          {canApplyDirect
            ? 'Ready to apply immediately, or pick different objects on canvas.'
            : 'Click "Pick Objects on Canvas" below to click target geometry directly.'}
        </p>
        {(errorMsg || compatibilityWarning) && (
          <div role="alert" className="span-2" style={{ color: 'var(--red)', fontSize: 11.5 }}>
            {errorMsg ?? compatibilityWarning}
          </div>
        )}
        {cat === 'geometric' ? (
          <label className="span-2">
            Geometric Constraint Type
            <select value={gKind} onChange={(e) => { setGKind(e.target.value as GeometricConstraintKind); setErrorMsg(null); }}>
              {GEOM_KINDS.map((k) => <option key={k} value={k}>{k.toUpperCase()}</option>)}
            </select>
          </label>
        ) : (
          <>
            <label>
              Dimensional Type
              <select value={dKind} onChange={(e) => { setDKind(e.target.value as DimensionalConstraintKind); setErrorMsg(null); }}>
                {DIM_KINDS.map((k) => <option key={k} value={k}>{k.toUpperCase()}</option>)}
              </select>
            </label>
            <label>
              Value or Formula
              <input type="text" value={expr} onChange={(e) => { setExpr(e.target.value); setErrorMsg(null); }} placeholder="e.g. 100 or d1*2" />
            </label>
            <label className="span-2">
              Optional Parameter Name
              <input
                type="text"
                value={paramName}
                onChange={(e) => {
                  setParamName(e.target.value);
                  setOverwriteExistingParam(false);
                  setErrorMsg(null);
                }}
                placeholder="e.g. width"
              />
            </label>
            {existingParam && (
              <div className="span-2" style={{ fontSize: 11.5, display: 'grid', gap: 4 }}>
                <span className="prop-hint" style={{ margin: 0 }}>
                  Parameter <code>{existingParam.name}</code> already exists (current value ={' '}
                  <strong>{Number.isFinite(existingParam.value) ? existingParam.value.toFixed(3) : existingParam.expression}</strong>).
                  By default this constraint links to its existing value without modifying other geometry.
                </span>
                <label className="check-inline">
                  <input
                    type="checkbox"
                    data-testid="constraint-overwrite-param-checkbox"
                    checked={overwriteExistingParam}
                    onChange={(e) => setOverwriteExistingParam(e.target.checked)}
                  />
                  Overwrite existing <code>{existingParam.name}</code> with "{expr.trim() || '50'}"
                </label>
              </div>
            )}
          </>
        )}
      </div>
      <div className="modal-footer">
        <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
        {canApplyDirect && onStartConstrainPick && !deadEndMutant && (
          <button type="button" className="btn-secondary" onClick={startCanvasPick}>
            Pick on Canvas…
          </button>
        )}
        <button
          type="button"
          data-testid="constraint-primary-btn"
          className="btn-primary"
          disabled={deadEndMutant && !canApplyDirect}
          onClick={canApplyDirect ? apply : startCanvasPick}
        >
          {deadEndMutant && !canApplyDirect
            ? 'Apply & Solve'
            : canApplyDirect
              ? 'Apply & Solve'
              : `Pick ${Math.max(1, bounds.min - preseedIds.length)} Object${Math.max(1, bounds.min - preseedIds.length) > 1 ? 's' : ''} on Canvas →`}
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
        if (res.doc !== doc) onCommitDoc(() => res.doc, true, { preFinalized: true });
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
        if (res.commandsExecuted > 0 && res.doc !== doc) onCommitDoc(() => res.doc, true, { preFinalized: true });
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

const PalettesModal: React.FC<V3DialogsProps> = ({
  doc,
  onClose,
  onCommitDoc,
  onLog,
  onStartPlaceSymbol,
  onOpenStandardParts,
}) => {
  return (
    <>
      <div className="modal-header">
        <h3>CAD Symbol Library & Tool Palettes (TOOLPALETTES / SYMBOLS)</h3>
        <button type="button" onClick={onClose} aria-label="Close dialog" title="Close (Esc)">✕</button>
      </div>
      <div className="modal-body">
        <SymbolLibraryBrowser
          doc={doc}
          onOpenStandardParts={onOpenStandardParts}
          onSaveFolder={(name) => {
            if (doc.activeTraceId) {
              onLog(['TRACE mode active: exit Trace before saving custom symbol palette folders.']);
              return;
            }
            onCommitDoc(
              (d) => ({
                ...d,
                paletteFolders: [
                  ...(d.paletteFolders ?? []),
                  { id: createId('pal'), name, blocks: structuredClone(d.blocks) },
                ],
              }),
              true,
            );
            onLog([`TOOLPALETTES: Saved ${Object.keys(doc.blocks).length} drawing block(s) to custom folder "${name}".`]);
          }}
          onPlaceSymbol={(block, displayName, scale, rotDeg) => {
            if (onStartPlaceSymbol) {
              onStartPlaceSymbol(block, displayName, scale, rotDeg);
              onClose();
            }
          }}
        />
      </div>
      <div className="modal-footer">
        <button type="button" className="btn-secondary" onClick={onClose}>Close</button>
      </div>
    </>
  );
};

const ToleranceModal: React.FC<V3DialogsProps> = ({ doc, onClose, onCommitDoc, onLog, onSelectIds, onStartPlaceEntities }) => {
  const defaultTolVal = doc.settings.units === 'in' ? '0.002' : doc.settings.units === 'm' ? '0.001' : '0.05';
  const defaultTolH = doc.dimStyle.textHeight > 0 ? doc.dimStyle.textHeight : doc.settings.textHeight > 0 ? doc.settings.textHeight : 0.125;
  // Values come back after "‹ Back to dialog" / Esc during placement (see dialogDrafts.ts).
  const draft = useDialogDraft<{ symbol: GdtSymbol; dia: boolean; val: string; mc: '' | 'M' | 'L' | 'S'; d1: string; d2: string; d3: string; h: number; withLeader: boolean }>('TOLERANCE');
  const [placeBlock, setPlaceBlock] = useState('');
  const [symbol, setSymbol] = useState<GdtSymbol>(draft.symbol ?? 'position');
  const [dia, setDia] = useState(draft.dia ?? true);
  const [val, setVal] = useState(draft.val ?? defaultTolVal);
  const [mc, setMc] = useState<'' | 'M' | 'L' | 'S'>(draft.mc ?? 'M');
  const [d1, setD1] = useState(draft.d1 ?? 'A');
  const [d2, setD2] = useState(draft.d2 ?? 'B');
  const [d3, setD3] = useState(draft.d3 ?? '');
  const [h, setH] = useState(draft.h ?? defaultTolH);
  const [withLeader, setWithLeader] = useState(draft.withLeader ?? true);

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
        <label>Height<NumberInput min={0.001} step="any" value={h} onChange={(e) => setH(Number(e.target.value) || defaultTolH)} /></label>
        <label className="check-inline">
          <input type="checkbox" checked={dia} onChange={(e) => setDia(e.target.checked)} />
          Include Diameter Symbol (Ø)
        </label>
        <label className="check-inline span-2">
          <input type="checkbox" checked={withLeader} onChange={(e) => setWithLeader(e.target.checked)} />
          Leader arrow to the feature (click the hole/edge first, then where the frame goes)
        </label>
        <label>Primary Datum<input type="text" maxLength={3} value={d1} onChange={(e) => setD1(e.target.value.toUpperCase())} /></label>
        <label>Secondary Datum<input type="text" maxLength={3} value={d2} onChange={(e) => setD2(e.target.value.toUpperCase())} /></label>
        <label className="span-2">Tertiary Datum<input type="text" maxLength={3} value={d3} onChange={(e) => setD3(e.target.value.toUpperCase())} /></label>
      </div>
      <div className="modal-footer">
        <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
        {placeBlock && (
          <p className="prop-hint" role="alert" style={{ margin: 0, color: 'var(--red, #ef4444)' }}>
            {placeBlock}
          </p>
        )}
        <button
          type="button"
          className="btn-primary"
          onClick={() => {
            // Placement needs the Model tab and no TRACE overlay: say so here and keep the dialog open.
            const blocked = placementBlockedReason(doc);
            if (blocked) {
              // Keep the values for when the dialog is opened again from the Model tab.
              stashDialogDraft('TOLERANCE', { symbol, dia, val, mc, d1, d2, d3, h, withLeader });
              setPlaceBlock(blocked);
              return;
            }
            const anchor = { x: Math.round(doc.camera.x), y: Math.round(doc.camera.y) };
            const ent: ToleranceEntity = {
              ...createToleranceEntity(doc, {
                position: anchor,
                height: h,
                symbol,
                diameterSymbol: dia,
                toleranceValue: val,
                materialCondition: mc,
                datum1: d1 || undefined,
                datum2: d2 || undefined,
                datum3: d3 || undefined,
              }),
              layer: annotationLayerFor(doc, 'dim'),
            };
            if (onStartPlaceEntities) {
              stashDialogDraft('TOLERANCE', { symbol, dia, val, mc, d1, d2, d3, h, withLeader });
              onStartPlaceEntities({
                label: 'TOLERANCE',
                entities: [ent],
                anchor,
                noun: 'GD&T frame',
                allowLeader: true,
                startWithLeader: withLeader,
                returnTo: { dialog: 'tolerance', draftKey: 'TOLERANCE' },
              });
              onClose();
              return;
            }
            onCommitDoc((d) => ({ ...d, entities: [...d.entities, ent] }), true);
            onSelectIds(new Set([ent.id]));
            onLog([`TOLERANCE: Placed GD&T frame (${GDT_SYMBOL_CHAR[symbol]} ${val}) at the view centre.`]);
            onClose();
          }}
          title="Close the dialog and place the frame on the canvas (ghost preview + OSNAP)"
        >
          Place on Canvas →
        </button>
      </div>
    </>
  );
};

const StylesModal: React.FC<V3DialogsProps> = ({ initialTab, doc, selectedIds, onClose, onCommitDoc, onLog, onDownloadBlob, onSelectIds, onStartSectionStylePick }) => {
  type StylesTab = 'text' | 'dim' | 'layerState' | 'ctb' | 'section';
  const initTab: StylesTab =
    initialTab === 'dim' ? 'dim' : initialTab === 'states' ? 'layerState' : initialTab === 'ctb' ? 'ctb' : initialTab === 'section' ? 'section' : 'text';
  const [tab, setTab] = useState<StylesTab>(initTab);
  const [tsName, setTsName] = useState('CustomStyle');
  const [tsFont, setTsFont] = useState<'sans' | 'mono' | 'serif'>('mono');
  const [tsStroke, setTsStroke] = useState<NonNullable<TextStyle['strokeFont']>>('none');
  // "Apply to existing": selected objects when there is a selection, otherwise every matching object.
  // Objects on locked or frozen layers (e.g. a title block) are never restyled.
  const editableLayer = (name: string) => {
    const l = doc.layers.find((x) => x.name === name);
    return !l || (!l.locked && !l.frozen);
  };
  const selectedEnts = doc.entities.filter((e) => selectedIds.has(e.id));
  const scopeEnts = (selectedEnts.length ? selectedEnts : doc.entities).filter((e) => editableLayer(e.layer));
  const textTargets = scopeEnts.filter((e) => e.type === 'text' || e.type === 'mtext');
  const dimTargets = scopeEnts.filter((e) => e.type === 'dimension');
  const scopeWord = selectedEnts.length ? 'selected' : 'all';
  const scopeLabel = (n: number) => (selectedEnts.length ? `Apply to ${n} selected` : `Apply to all ${n} in drawing`);
  const [applyMsg, setApplyMsg] = useState('');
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
          <button type="button" className={`mini-btn ${tab === 'section' ? 'accent' : ''}`} onClick={() => setTab('section')}>Section Styles</button>
        </div>

        {applyMsg && (tab === 'text' || tab === 'dim') && (
          <div role="status" style={{ fontSize: 12, color: 'var(--accent)', marginBottom: 8 }}>{applyMsg}</div>
        )}
        {tab === 'section' && (
          <SectionStylesPanel
            doc={doc}
            selectedCount={selectedIds.size}
            onCommitDoc={onCommitDoc}
            onLog={onLog}
            onAssignToSelection={(st) => {
              const sel = new Set(selectedIds);
              onCommitDoc((d) => ({ ...d, entities: d.entities.map((e) => (sel.has(e.id) ? { ...e, sectionStyleId: st.id } : e)) }), true);
              onLog([`SECTIONSTYLE: Assigned "${st.name}" to ${sel.size} object(s).`]);
              onSelectIds(sel);
              onClose();
            }}
            onPickObjects={onStartSectionStylePick}
          />
        )}

        {tab === 'text' && (
          <div className="grid-2">
            <label>Style Name<input type="text" value={tsName} onChange={(e) => setTsName(e.target.value)} /></label>
            <label>Font
              <select value={tsFont} onChange={(e) => setTsFont(e.target.value as 'sans' | 'mono' | 'serif')}>
                <option value="sans">Sans</option><option value="mono">Technical Mono</option><option value="serif">Serif</option>
              </select>
            </label>
            <label>Width Factor<NumberInput step={0.05} value={tsWf} onChange={(e) => setTsWf(Number(e.target.value) || 1)} /></label>
            <label>Oblique (°)<NumberInput value={tsObl} onChange={(e) => setTsObl(Number(e.target.value) || 0)} /></label>
            <label className="span-2">Single-line stroke font (for engraving / STROKEFONT)
              <select value={tsStroke} onChange={(e) => setTsStroke(e.target.value as NonNullable<TextStyle['strokeFont']>)}>
                <option value="none">None (normal font)</option>
                <option value="simplex">Simplex</option>
                <option value="romans">RomanS</option>
                <option value="iso">ISO</option>
                <option value="gothic">Gothic</option>
              </select>
            </label>
            <button
              type="button"
              className="btn-primary span-2"
              onClick={() => {
                const st: TextStyle = { name: tsName.trim() || 'Style1', fontFamily: tsFont, height: 0, widthFactor: tsWf, obliqueDeg: tsObl, bold: false, italic: false, ...(tsStroke !== 'none' ? { strokeFont: tsStroke } : {}) };
                onCommitDoc((d) => applyTextStyleToDoc(d, st, true), true);
                onLog([`STYLE: Saved & activated Text Style "${st.name}".`]);
              }}
            >
              Save & Set Current Text Style
            </button>
            <div className="span-2">
              {textStyles.map((s) => (
                <div key={s.name} className="layer-card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span><strong>{s.name}</strong> ({s.fontFamily}, W={s.widthFactor}, Obl={s.obliqueDeg}°{s.strokeFont && s.strokeFont !== 'none' ? `, stroke ${s.strokeFont}` : ''})</span>
                  <button
                    type="button"
                    className="mini-btn"
                    style={{ flex: '0 0 auto', marginLeft: 'auto', marginRight: 4 }}
                    disabled={textTargets.length === 0}
                    title={`Give ${scopeWord} existing text (${textTargets.length}) this style`}
                    onClick={() => {
                      const ids = new Set(textTargets.map((e) => e.id));
                      onCommitDoc((d) => ({
                        ...d,
                        entities: d.entities.map((e) =>
                          ids.has(e.id) && (e.type === 'text' || e.type === 'mtext')
                            ? { ...e, styleName: s.name, fontFamily: s.fontFamily, ...(e.type === 'text' ? { widthFactor: s.widthFactor, obliqueDeg: s.obliqueDeg } : {}) }
                            : e,
                        ),
                      }), true);
                      onLog([`STYLE: Applied "${s.name}" to ${ids.size} existing text object(s).`]);
                      setApplyMsg(`Applied "${s.name}" to ${ids.size} text object(s). Ctrl+Z undoes it.`);
                    }}
                  >
                    {scopeLabel(textTargets.length)}
                  </button>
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
            <label>Text Height<NumberInput min={0.001} step="any" value={dsTextH} onChange={(e) => { const v = Number(e.target.value); setDsTextH(Number.isFinite(v) && v > 0 ? Math.max(0.001, Math.min(1e9, v)) : doc.dimStyle.textHeight); }} /></label>
            <label>Arrow Size<NumberInput min={0} step="any" value={dsArrow} onChange={(e) => { const v = Number(e.target.value); setDsArrow(Number.isFinite(v) && v >= 0 ? Math.min(1e9, v) : doc.dimStyle.arrowSize); }} /></label>
            <label>Precision<NumberInput min={0} max={8} value={dsPrec} onChange={(e) => { const v = Number(e.target.value); setDsPrec(Number.isFinite(v) ? Math.max(0, Math.min(8, Math.round(v))) : 0); }} /></label>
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
                <label>Upper Tol<NumberInput step={0.01} value={dsTolUp} onChange={(e) => setDsTolUp(Number(e.target.value) || 0)} /></label>
                <label>Lower Tol<NumberInput step={0.01} value={dsTolLo} onChange={(e) => setDsTolLo(Number(e.target.value) || 0)} /></label>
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
                    className="mini-btn"
                    style={{ flex: '0 0 auto', marginLeft: 'auto', marginRight: 4 }}
                    disabled={dimTargets.length === 0}
                    title={`Give ${scopeWord} existing dimensions (${dimTargets.length}) this style`}
                    onClick={() => {
                      const ids = new Set(dimTargets.map((e) => e.id));
                      onCommitDoc((d) => ({
                        ...(d.dimStyles?.some((x) => x.name === ds.name) ? d : upsertDimStyle(d, ds, false)),
                        entities: d.entities.map((e) => (ids.has(e.id) && e.type === 'dimension' ? { ...e, styleName: ds.name } : e)),
                      }), true);
                      onLog([`DIMSTYLE: Applied "${ds.name}" to ${ids.size} existing dimension(s).`]);
                      setApplyMsg(`Applied "${ds.name}" to ${ids.size} dimension(s). Ctrl+Z undoes it.`);
                    }}
                  >
                    {scopeLabel(dimTargets.length)}
                  </button>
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
                <label>Plot Pen Weight (mm)<NumberInput step={0.05} value={stbLw} onChange={(e) => setStbLw(Number(e.target.value) || 0.25)} /></label>
                <label>Screening (%)<NumberInput min={0} max={100} step={5} value={stbScreen} onChange={(e) => setStbScreen(Math.max(0, Math.min(100, Number(e.target.value))))} /></label>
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
                <label>Plot Pen Weight (mm)<NumberInput step={0.05} value={ctbLw} onChange={(e) => setCtbLw(Number(e.target.value) || 0.25)} /></label>
                <label>Screening (%)<NumberInput min={0} max={100} step={5} value={ctbScreen} onChange={(e) => setCtbScreen(Math.max(0, Math.min(100, Number(e.target.value))))} /></label>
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
    // Unicode-aware word boundary (JS \b is ASCII-only, so words with Æ/Ø/Å at either end were never replaced).
    const re = new RegExp(`(?<![\\p{L}\\p{N}_])${wrong.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}_])`, 'gu');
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
                    title={`Skip every "${iss.word}" in this drawing until you close the checker (any upper/lower case)`}
                  >
                    Ignore all “{iss.word}”
                  </button>
                </div>
                <div style={{ display: 'flex', gap: 4, marginTop: 4, flexWrap: 'wrap' }}>
                  {iss.suggestions.map((s) => (
                    <button key={s} type="button" className="mini-btn accent" style={{ flex: '0 0 auto' }} onClick={() => replaceWord(iss.entityId, iss.word, s)}>
                      → {s}
                    </button>
                  ))}
                  <form
                    style={{ display: 'flex', gap: 4 }}
                    onSubmit={(e) => {
                      e.preventDefault();
                      const v = (new FormData(e.currentTarget).get('fix') as string | null)?.trim();
                      if (v) replaceWord(iss.entityId, iss.word, v);
                    }}
                  >
                    <input
                      name="fix"
                      type="text"
                      aria-label={`Correct "${iss.word}"`}
                      placeholder={iss.suggestions.length === 0 ? 'No suggestion — type the fix' : 'or type the fix'}
                      style={{ width: 150, padding: '2px 5px', fontSize: 11 }}
                    />
                    <button type="submit" className="mini-btn" style={{ flex: '0 0 auto' }}>Replace</button>
                  </form>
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

const FieldModal: React.FC<V3DialogsProps> = ({ doc, onClose, onCommitDoc, onLog, onStartPlaceEntities }) => {
  const draft = useDialogDraft<{ tpl: string; h: number }>('FIELD');
  const [placeBlock, setPlaceBlock] = useState('');
  const [tpl, setTpl] = useState(draft.tpl ?? '%<\\AcVar Filename>% — %<\\AcVar Date>%');
  const [h, setH] = useState(draft.h ?? (doc.settings.textHeight || 12));
  const px = Math.round(doc.camera.x);
  const py = Math.round(doc.camera.y);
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
        <label>Text Height<NumberInput min={0.001} step="any" value={h} onChange={(e) => setH(Number(e.target.value) || doc.settings.textHeight || 0.125)} /></label>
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
        {placeBlock && (
          <p className="prop-hint" role="alert" style={{ margin: 0, color: 'var(--red, #ef4444)' }}>
            {placeBlock}
          </p>
        )}
        <button
          type="button"
          className="btn-primary"
          onClick={() => {
            // Placement needs the Model tab and no TRACE overlay: say so here and keep the dialog open.
            const blocked = placementBlockedReason(doc);
            if (blocked) {
              // Keep the values for when the dialog is opened again from the Model tab.
              stashDialogDraft('FIELD', { tpl, h });
              setPlaceBlock(blocked);
              return;
            }
            const activeStyle = doc.currentTextStyle
              ? doc.textStyles?.find((s) => s.name === doc.currentTextStyle)
              : undefined;
            const ent: CadEntity = {
              ...makeBaseProps(doc),
              layer: annotationLayerFor(doc, 'text'),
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
            if (onStartPlaceEntities) {
              stashDialogDraft('FIELD', { tpl, h });
              onStartPlaceEntities({
                label: 'FIELD',
                entities: [ent],
                anchor: { x: px, y: py },
                noun: `field "${preview}"`,
                returnTo: { dialog: 'field', draftKey: 'FIELD' },
              });
              onClose();
              return;
            }
            onCommitDoc((d) => ({ ...d, entities: [...d.entities, ent] }), true);
            onLog([`FIELD: Placed dynamic field "${preview}" at the view centre.`]);
            onClose();
          }}
          title="Close the dialog and place the field text on the canvas (ghost preview + OSNAP)"
        >
          Place on Canvas →
        </button>
      </div>
    </>
  );
};

const AttributesModal: React.FC<V3DialogsProps> = ({
  doc,
  selectedIds,
  onClose,
  onCommitDoc,
  onLog,
  onOpenSymbolLibrary,
  onOpenCreateBlock,
}) => {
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
        {blockNames.length === 0 && onOpenCreateBlock && (
          <button
            type="button"
            className="btn-secondary"
            onClick={() => { onClose(); onOpenCreateBlock(); }}
          >
            Create Block →
          </button>
        )}
        {blockNames.length === 0 && onOpenSymbolLibrary ? (
          <button
            type="button"
            className="btn-primary"
            onClick={() => { onClose(); onOpenSymbolLibrary(); }}
          >
            Browse Symbol Library →
          </button>
        ) : (
          <button type="button" className="btn-primary" onClick={onClose}>Close</button>
        )}
      </div>
    </>
  );
};
