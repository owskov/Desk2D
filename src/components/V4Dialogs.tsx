import React, { useEffect, useMemo, useRef, useState } from 'react';
import { parsePatFile, pt } from '@geom/index';
import {
  addDynamicBlockParam,
  BlockDefinition,
  CadDocument,
  CadEntity,
  createId,
  detectHardwareCapabilities,
  dispatchWorkerOrFallback,
  ExpandedSymbolCategory,
  parseLffFont,
  searchSymbolLibrary,
  SectionStyle,
  StrokeFontFamily,
} from '@core/index';
import {
  applyKerfCompensation,
  CAM_TOOL_LIBRARY,
  CamCutterComp,
  CamDrillCycle,
  CamPostProcessor,
  exportDocumentToGcode,
  GcodeSimulationResult,
  generateFingerJointPanel,
  generateTabAndSlotPair,
  getDefaultCamParamsForUnits,
  nestParts2D,
  simulateGcodeToolpath,
} from '@cam/index';
import { generateElectricalCrossRefReport } from '@niche/index';
import { applyJsPluginDelta, runSandboxedJsPlugin, tryApplyJsPluginDelta } from '@scripting/index';

export type V4StudioTab = 'cam' | 'dynblock' | 'styles' | 'js' | 'symbols';

interface V4StudioDialogProps {
  doc: CadDocument;
  selectedIds: ReadonlySet<string>;
  initialTab?: V4StudioTab;
  onApplyDoc: (
    updater: (d: CadDocument) => CadDocument,
    logMsg: string,
    nextSelection?: Set<string>,
    onOutcome?: (applied: boolean) => void,
  ) => void;
  onDownloadText: (fileName: string, content: string, mime?: string) => void;
  onOpenNesting?: () => void;
  onClose: () => void;
}

const DEFAULT_JS_SNIPPET = `// Desk2D Sandboxed JS Macro Example (FR-045)
// Available: cad.addLine, cad.addCircle, cad.addRect, cad.addPolyline, cad.addText, cad.getEntities, cad.translate, cad.rotate, cad.scale, cad.log
cad.setLayer("0");
const r = 40;
for (let i = 0; i < 6; i++) {
  const a = (i * Math.PI * 2) / 6;
  cad.addCircle(Math.cos(a) * r, Math.sin(a) * r, 4);
}
cad.addCircle(0, 0, r + 15);
cad.log("Generated 6-bolt flange pattern!");
`;

/** Lightweight inline SVG vector preview for any built-in or custom CAD symbol block (FR-028). */
const SymbolSvgPreview: React.FC<{ block: BlockDefinition; zoom: number }> = ({ block, zoom }) => {
  const { viewBox, elements, strokeW } = useMemo(() => {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const expand = (x: number, y: number) => {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    };
    for (const e of block.entities) {
      if (e.type === 'line') {
        expand(e.p1.x, -e.p1.y);
        expand(e.p2.x, -e.p2.y);
      } else if (e.type === 'circle' || e.type === 'arc') {
        expand(e.center.x - e.radius, -(e.center.y + e.radius));
        expand(e.center.x + e.radius, -(e.center.y - e.radius));
      } else if (e.type === 'polyline') {
        for (const v of e.vertices) expand(v.x, -v.y);
      } else if (e.type === 'text') {
        expand(e.position.x - e.height, -(e.position.y + e.height));
        expand(e.position.x + e.height, -(e.position.y - e.height));
      }
    }
    if (!Number.isFinite(minX)) {
      return { viewBox: '-10 -10 20 20', elements: [] as CadEntity[], strokeW: 0.8 };
    }
    const spanX = Math.max(1, maxX - minX);
    const spanY = Math.max(1, maxY - minY);
    const pad = Math.max(spanX, spanY) * 0.14;
    return {
      viewBox: `${(minX - pad).toFixed(2)} ${(minY - pad).toFixed(2)} ${(spanX + pad * 2).toFixed(2)} ${(spanY + pad * 2).toFixed(2)}`,
      elements: block.entities,
      strokeW: Math.max(spanX, spanY) * 0.022,
    };
  }, [block]);

  const h = Math.round(52 * zoom);
  return (
    <svg
      viewBox={viewBox}
      style={{
        width: '100%',
        height: h,
        background: 'rgba(15,23,42,0.55)',
        borderRadius: 4,
        border: '1px solid rgba(148,163,184,0.16)',
      }}
    >
      {elements.map((e, idx) => {
        if (e.type === 'line') {
          return (
            <line
              key={idx}
              x1={e.p1.x}
              y1={-e.p1.y}
              x2={e.p2.x}
              y2={-e.p2.y}
              stroke="#38bdf8"
              strokeWidth={strokeW}
              strokeDasharray={e.linetype === 'DASHED' || e.linetype === 'CENTER' ? `${strokeW * 3} ${strokeW * 2}` : undefined}
            />
          );
        }
        if (e.type === 'circle') {
          return (
            <circle
              key={idx}
              cx={e.center.x}
              cy={-e.center.y}
              r={e.radius}
              stroke="#38bdf8"
              strokeWidth={strokeW}
              fill="none"
            />
          );
        }
        if (e.type === 'arc') {
          const sx = e.center.x + e.radius * Math.cos(e.startAngle);
          const sy = -(e.center.y + e.radius * Math.sin(e.startAngle));
          const ex = e.center.x + e.radius * Math.cos(e.endAngle);
          const ey = -(e.center.y + e.radius * Math.sin(e.endAngle));
          let sweep = e.endAngle - e.startAngle;
          while (sweep < 0) sweep += Math.PI * 2;
          const large = sweep > Math.PI ? 1 : 0;
          return (
            <path
              key={idx}
              d={`M ${sx.toFixed(2)} ${sy.toFixed(2)} A ${e.radius.toFixed(2)} ${e.radius.toFixed(2)} 0 ${large} 0 ${ex.toFixed(2)} ${ey.toFixed(2)}`}
              stroke="#38bdf8"
              strokeWidth={strokeW}
              fill="none"
            />
          );
        }
        if (e.type === 'polyline' && e.vertices.length >= 2) {
          const pts = e.vertices.map((v) => `${v.x.toFixed(2)},${(-v.y).toFixed(2)}`).join(' ');
          return e.closed ? (
            <polygon key={idx} points={pts} stroke="#38bdf8" strokeWidth={strokeW} fill="rgba(56,189,248,0.08)" />
          ) : (
            <polyline key={idx} points={pts} stroke="#38bdf8" strokeWidth={strokeW} fill="none" />
          );
        }
        if (e.type === 'text') {
          return (
            <text
              key={idx}
              x={e.position.x}
              y={-e.position.y}
              fontSize={Math.max(strokeW * 3.5, e.height)}
              fill="#e2e8f0"
              textAnchor="middle"
            >
              {e.text}
            </text>
          );
        }
        return null;
      })}
    </svg>
  );
};

export const V4StudioDialog: React.FC<V4StudioDialogProps> = ({
  doc,
  selectedIds,
  initialTab = 'cam',
  onApplyDoc,
  onDownloadText,
  onOpenNesting,
  onClose,
}) => {
  const [tab, setTab] = useState<V4StudioTab>(initialTab);
  const hw = useMemo(() => detectHardwareCapabilities(), []);

  // CAM / Nesting / Joinery state (initialized & synced from document units so inch drawings never get 25.4x mm defaults!)
  const initialCam = useMemo(() => getDefaultCamParamsForUnits(doc.settings.units), []); // eslint-disable-line react-hooks/exhaustive-deps
  const camGcodeUnit: 'mm' | 'in' = doc.settings.units === 'in' ? 'in' : 'mm';
  const docStep = doc.settings.units === 'm' ? 'any' : doc.settings.units === 'ft' ? '0.01' : doc.settings.units === 'in' ? '0.05' : doc.settings.units === 'cm' ? '0.1' : '1';
  const kerfStep = doc.settings.units === 'm' ? 'any' : doc.settings.units === 'ft' ? '0.0001' : doc.settings.units === 'in' ? '0.001' : doc.settings.units === 'cm' ? '0.005' : '0.05';
  const thkStep = doc.settings.units === 'm' ? 'any' : doc.settings.units === 'ft' ? '0.005' : doc.settings.units === 'in' ? '0.025' : doc.settings.units === 'cm' ? '0.05' : '0.5';
  const [sheetW, setSheetW] = useState(initialCam.sheetW);
  const [sheetH, setSheetH] = useState(initialCam.sheetH);
  const [partSpacing, setPartSpacing] = useState(initialCam.partSpacing);
  const [kerfW, setKerfW] = useState(initialCam.kerfW);
  const [camToolId, setCamToolId] = useState<string>(CAM_TOOL_LIBRARY[0].id);
  const [camPost, setCamPost] = useState<CamPostProcessor>('grbl');
  const [camComp, setCamComp] = useState<CamCutterComp>('none');
  const [camDrill, setCamDrill] = useState<CamDrillCycle>('none');
  const [camSim, setCamSim] = useState<GcodeSimulationResult | null>(null);
  const [camSimStep, setCamSimStep] = useState(0);
  const [cutDepth, setCutDepth] = useState(initialCam.cutDepth);
  const [stepDown, setStepDown] = useState(initialCam.stepDown);
  const [feedRate, setFeedRate] = useState(initialCam.feedRate);
  const [holdingTabs, setHoldingTabs] = useState(2);
  const [fingerW, setFingerW] = useState(initialCam.fingerW);
  const [fingerH, setFingerH] = useState(initialCam.fingerH);
  const [matThk, setMatThk] = useState(initialCam.matThk);
  const prevDocUnitsRef = useRef(doc.settings.units);
  useEffect(() => {
    if (prevDocUnitsRef.current === doc.settings.units) return;
    prevDocUnitsRef.current = doc.settings.units;
    const next = getDefaultCamParamsForUnits(doc.settings.units);
    setSheetW(next.sheetW);
    setSheetH(next.sheetH);
    setPartSpacing(next.partSpacing);
    setKerfW(next.kerfW);
    setCutDepth(next.cutDepth);
    setStepDown(next.stepDown);
    setFeedRate(next.feedRate);
    setFingerW(next.fingerW);
    setFingerH(next.fingerH);
    setMatThk(next.matThk);
  }, [doc.settings.units]);
  const [keepOrigKerf, setKeepOrigKerf] = useState(false);
  const [camBusy, setCamBusy] = useState(false);
  const [camMsg, setCamMsg] = useState('');
  const mountedRef = useRef(true);
  const liveDocRef = useRef(doc);
  liveDocRef.current = doc;
  const nestJobRef = useRef(0);
  const jsJobRef = useRef(0);
  const nestAbortRef = useRef<AbortController | null>(null);
  const jsAbortRef = useRef<AbortController | null>(null);

  const cardRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    openerRef.current = document.activeElement as HTMLElement | null;
    const card = cardRef.current;
    const getVisibleFocusable = () =>
      card
        ? Array.from(
            card.querySelectorAll<HTMLElement>(
              'input:not([type="hidden"]):not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled])',
            ),
          ).filter((el) => {
            const st = window.getComputedStyle(el);
            return st.display !== 'none' && st.visibility !== 'hidden' && el.offsetParent !== null;
          })
        : [];
    if (card) {
      const focusable = getVisibleFocusable();
      const firstPreferred = focusable.find((el) => el.tagName !== 'BUTTON') ?? focusable[0] ?? card;
      firstPreferred.focus();
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Tab' || !card) return;
      const items = getVisibleFocusable();
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    card?.addEventListener('keydown', onKeyDown);
    return () => {
      card?.removeEventListener('keydown', onKeyDown);
      if (openerRef.current && document.contains(openerRef.current)) {
        openerRef.current.focus();
      }
      openerRef.current = null;
      mountedRef.current = false;
      nestJobRef.current++;
      jsJobRef.current++;
      nestAbortRef.current?.abort();
      jsAbortRef.current?.abort();
    };
  }, []);

  // Dynamic Block Authoring state
  const blockNames = Object.keys(doc.blocks);
  const [selBlock, setSelBlock] = useState(blockNames[0] ?? '');
  const [paramName, setParamName] = useState('Width');
  const [paramKind, setParamKind] = useState<'stretch' | 'flip' | 'rotate' | 'visibility'>('stretch');
  const [paramAxis, setParamAxis] = useState<'x' | 'y'>('x');
  const [gripX, setGripX] = useState(20);
  const [gripY, setGripY] = useState(0);
  const [visStatesRaw, setVisStatesRaw] = useState('Default,Compact');
  const [linkTag, setLinkTag] = useState('');

  // Section Styles, .PAT & Stroke Font state
  const [styleName, setStyleName] = useState('Concrete Cut');
  const [styleStroke, setStyleStroke] = useState('#e2e8f0');
  const [styleFill, setStyleFill] = useState('#475569');
  const [styleLw, setStyleLw] = useState(0.35);
  const [patInput, setPatInput] = useState('*MYDIAG, 45-deg custom\n45, 0,0, 0,10');
  const [lffInput, setLffInput] = useState('# LetterSpacing: 2\n[0041]\n0,0;3,9;6,0\n1,3;5,3');
  const [activeStrokeFam, setActiveStrokeFam] = useState<StrokeFontFamily | 'none'>('simplex');
  const [styleMsg, setStyleMsg] = useState('');

  // JS Plugin state
  const [jsCode, setJsCode] = useState(DEFAULT_JS_SNIPPET);
  const [jsBusy, setJsBusy] = useState(false);
  const [jsLogs, setJsLogs] = useState<string[]>([]);
  const [jsError, setJsError] = useState<string | null>(null);

  // Expanded Symbol Library & Custom Palette state
  const [symQuery, setSymQuery] = useState('');
  const [symCat, setSymCat] = useState<ExpandedSymbolCategory | 'All'>('All');
  const [previewZoom, setPreviewZoom] = useState(1);
  const [customFolderName, setCustomFolderName] = useState('My Custom Parts');

  const filteredSymbols = useMemo(
    () => searchSymbolLibrary(symQuery, symCat, doc.paletteFolders),
    [symQuery, symCat, doc.paletteFolders],
  );

  const activeBlock = selBlock ? doc.blocks[selBlock] : undefined;

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div
        ref={cardRef}
        className="modal-card"
        role="dialog"
        aria-modal="true"
        aria-label="Desk2D Studio"
        tabIndex={-1}
        style={{ width: 780, maxWidth: '94vw', maxHeight: '86vh', overflow: 'auto' }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div>
            <h3 style={{ margin: 0 }}>Desk2D Studio</h3>
            <span style={{ fontSize: 11, opacity: 0.72 }}>
              {hw.hardwareConcurrency} cores · {hw.workerSupported ? 'Web Worker Pool Ready' : 'Main-Thread Fallback'}
            </span>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close dialog" title="Close (Esc)">✕</button>
        </div>

        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 12 }}>
          {(
            [
              ['cam', 'CNC / Laser / Nesting'],
              ['dynblock', 'Dynamic Block Editor'],
              ['styles', 'Section Styles, .PAT & SHX/LFF'],
              ['symbols', `Symbol Library (${filteredSymbols.length})`],
              ['js', 'JS Plugin Console'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              className={`mini-btn ${tab === id ? 'accent' : ''}`}
              onClick={() => setTab(id)}
            >
              {label}
            </button>
          ))}
        </div>

        {tab === 'cam' && (
          <div style={{ display: 'grid', gap: 12 }}>
            {onOpenNesting ? (
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, padding: '10px 12px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--bg-panel-alt)' }}>
                <span style={{ fontSize: 12 }}>
                  <strong>2D True-Shape Nesting Studio</strong> — Interactive sheet preview, presets, part quantities, holes, part-in-hole packing &amp; bed-zeroed DXF/G-code export.
                </span>
                <button type="button" className="mini-btn accent" onClick={onOpenNesting}>
                  Open Nesting Studio ↗
                </button>
              </div>
            ) : (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8 }}>
                <label>Sheet Width ({doc.settings.units})<input type="number" step={docStep} value={sheetW} onChange={(e) => setSheetW(Number(e.target.value))} /></label>
                <label>Sheet Height ({doc.settings.units})<input type="number" step={docStep} value={sheetH} onChange={(e) => setSheetH(Number(e.target.value))} /></label>
                <label>Part Spacing ({doc.settings.units})<input type="number" step={thkStep} value={partSpacing} onChange={(e) => setPartSpacing(Number(e.target.value))} /></label>
              </div>
            )}
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {!onOpenNesting && (
              <button
                type="button"
                className="mini-btn accent"
                disabled={camBusy}
                onClick={() => {
                  const ids = selectedIds.size > 0 ? [...selectedIds] : doc.entities.map((e) => e.id);
                  const jobId = ++nestJobRef.current;
                  const origDocId = doc.id;
                  const origUnits = doc.settings.units;
                  const snapById = new Map(doc.entities.filter((e) => ids.includes(e.id)).map((e) => [e.id, JSON.stringify(e)]));
                  nestAbortRef.current?.abort();
                  const ctrl = new AbortController();
                  nestAbortRef.current = ctrl;
                  setCamBusy(true);
                  setCamMsg('Running 2D true-shape nesting in background worker...');
                  void dispatchWorkerOrFallback(
                    { kind: 'nest', doc, entityIds: ids, options: { sheetWidth: sheetW, sheetHeight: sheetH, spacing: partSpacing } },
                    () => nestParts2D(doc, ids, { sheetWidth: sheetW, sheetHeight: sheetH, spacing: partSpacing }),
                    { timeoutMs: 15000, signal: ctrl.signal },
                  )
                    .then(({ result: res, usedWorker }) => {
                      if (!mountedRef.current || nestJobRef.current !== jobId) return;
                      const delta = res.addedEntities ?? [];
                      const curLive = liveDocRef.current;
                      const hasConflict = (d: CadDocument): boolean => {
                        if (d.id !== origDocId || d.settings.units !== origUnits) return true;
                        for (const [sid, snapJson] of snapById) {
                          const liveEnt = d.entities.find((e) => e.id === sid);
                          if (!liveEnt || JSON.stringify(liveEnt) !== snapJson) return true;
                        }
                        return false;
                      };
                      if (hasConflict(curLive)) {
                        setCamMsg('Nesting discarded: drawing units or source parts changed while worker was running.');
                        return;
                      }
                      onApplyDoc(
                        (d) => {
                          if (hasConflict(d)) return d;
                          const existingIds = new Set(d.entities.map((e) => e.id));
                          const fresh = delta.filter((e) => !existingIds.has(e.id));
                          return { ...d, entities: [...d.entities, ...fresh], modifiedAt: new Date().toISOString() };
                        },
                        `NEST${usedWorker ? ' (Worker)' : ''}: Packed ${res.placedCount} part(s) on ${res.sheetsUsed} sheet(s) (${res.utilizationPct}% utilization${res.unplacedIds.length ? `, ${res.unplacedIds.length} oversized/unplaced` : ''}).`,
                        undefined,
                        (applied) => {
                          if (!mountedRef.current || nestJobRef.current !== jobId) return;
                          setCamMsg(
                            applied
                              ? `Packed ${res.placedCount} parts on ${res.sheetsUsed} sheet(s) — ${res.utilizationPct}% utilization${
                                  res.unplacedIds.length > 0 ? ` (${res.unplacedIds.length} part(s) exceeded sheet size!)` : ''
                                }.`
                              : 'Nesting discarded: drawing units or source parts changed while worker was running.',
                          );
                        },
                      );
                    })
                    .catch((err: unknown) => {
                      if (!mountedRef.current || nestJobRef.current !== jobId) return;
                      setCamMsg(`Nesting error: ${err instanceof Error ? err.message : String(err)}`);
                    })
                    .finally(() => {
                      if (mountedRef.current && nestJobRef.current === jobId) setCamBusy(false);
                    });
                }}
              >
                {camBusy ? 'Nesting...' : 'Run 2D True-Shape Nesting (Worker)'}
              </button>
              )}
              <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                Kerf ({doc.settings.units}): <input type="number" step={kerfStep} style={{ width: 72 }} value={kerfW} onChange={(e) => setKerfW(Number(e.target.value))} />
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11 }}>
                <input type="checkbox" checked={keepOrigKerf} onChange={(e) => setKeepOrigKerf(e.target.checked)} />
                Keep originals
              </label>
              <button
                type="button"
                className="mini-btn"
                disabled={camBusy}
                onClick={() => {
                  const ids = selectedIds.size > 0 ? [...selectedIds] : doc.entities.map((e) => e.id);
                  // Compute ONCE and commit the EXACT createdEntities so nextSelection matches committed IDs 100%!
                  const res = applyKerfCompensation(doc, ids, { kerfWidth: kerfW, keepOriginal: keepOrigKerf });
                  const repSet = new Set(res.replacedIds);
                  const createdEnts = res.createdEntities;
                  if (createdEnts.length > 0) {
                    onApplyDoc(
                      (d) => {
                        const kept = keepOrigKerf ? d.entities : d.entities.filter((e) => !repSet.has(e.id));
                        return { ...d, entities: [...kept, ...createdEnts], modifiedAt: new Date().toISOString() };
                      },
                      `KERFCOMP: ${res.outerCompensated} outer + ${res.innerCompensated} inner contours offset by ±${(kerfW / 2).toFixed(3)} ${doc.settings.units}.`,
                      new Set(res.createdIds),
                      (applied) => {
                        if (!mountedRef.current) return;
                        setCamMsg(
                          applied
                            ? `Kerf compensated ${res.outerCompensated} outer & ${res.innerCompensated} inner contours${
                                res.collapsedIds.length > 0 ? ` (${res.collapsedIds.length} collapsed hole(s) skipped)` : ''
                              }${keepOrigKerf ? ' (new toolpaths selected for G-code export)' : ' (originals replaced)'}.`
                            : 'Kerf offset blocked (active TRACE protection or document unchanged).',
                        );
                      },
                    );
                  } else {
                    setCamMsg(
                      `No contours offset (${res.collapsedIds.length > 0 ? `${res.collapsedIds.length} collapsed hole(s) skipped` : 'select closed polylines/circles first'}).`,
                    );
                  }
                }}
              >
                Apply Kerf Offset
              </button>
            </div>

            <hr style={{ opacity: 0.2 }} />
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8 }}>
              <label>Panel W ({doc.settings.units})<input type="number" step={docStep} value={fingerW} onChange={(e) => setFingerW(Number(e.target.value))} /></label>
              <label>Panel H ({doc.settings.units})<input type="number" step={docStep} value={fingerH} onChange={(e) => setFingerH(Number(e.target.value))} /></label>
              <label>Material Thk ({doc.settings.units})<input type="number" step={thkStep} value={matThk} onChange={(e) => setMatThk(Number(e.target.value))} /></label>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="mini-btn"
                disabled={camBusy}
                onClick={() => {
                  const panel = generateFingerJointPanel(fingerW, fingerH, matThk, 7, kerfW, doc, pt(0, 0));
                  onApplyDoc(
                    (d) => ({ ...d, entities: [...d.entities, panel] }),
                    `FINGERJOINT: Generated ${fingerW}×${fingerH} ${doc.settings.units} panel (thk ${matThk} ${doc.settings.units}).`,
                    new Set([panel.id]),
                    (applied) => {
                      if (!mountedRef.current) return;
                      setCamMsg(
                        applied
                          ? `Inserted parametric finger-joint panel (${fingerW}×${fingerH} ${doc.settings.units}).`
                          : 'Finger-joint panel blocked (active TRACE protection or document unchanged).',
                      );
                    },
                  );
                }}
              >
                Insert Finger-Joint Panel
              </button>
              <button
                type="button"
                className="mini-btn"
                disabled={camBusy}
                onClick={() => {
                  const defaultTabW = Math.max(matThk * 3, fingerW * 0.12);
                  const pair = generateTabAndSlotPair(fingerW, matThk, defaultTabW, 3, kerfW, doc, pt(0, 0));
                  if (!pair.feasible) {
                    setCamMsg(pair.error ?? 'Tab-and-slot geometry is infeasible for these dimensions.');
                    return;
                  }
                  onApplyDoc(
                    (d) => ({ ...d, entities: [...d.entities, pair.tabEdge, ...pair.slots] }),
                    `TABSLOT: Inserted tab edge + ${pair.slots.length} interlocking slots.`,
                    undefined,
                    (applied) => {
                      if (!mountedRef.current) return;
                      setCamMsg(
                        applied
                          ? `Inserted interlocking tab-and-slot pair (${pair.slots.length} slot(s)).`
                          : 'Tab-and-slot insertion blocked (active TRACE protection or document unchanged).',
                      );
                    },
                  );
                }}
              >
                Insert Tab-and-Slot Pair
              </button>
              <button
                type="button"
                className="mini-btn"
                disabled={camBusy}
                onClick={() => {
                  const rep = generateElectricalCrossRefReport(doc);
                  onDownloadText(`${doc.name.replace(/\W+/g, '_')}_wire_xref.csv`, rep.csv, 'text/csv');
                  setCamMsg(`Exported electrical wire cross-reference CSV (${rep.wires.length} net(s)).`);
                }}
              >
                Export Electrical Wire CSV
              </button>
            </div>

            <hr style={{ opacity: 0.2 }} />
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8 }}>
              <label>
                Tool Library
                <select
                  value={camToolId}
                  onChange={(e) => {
                    setCamToolId(e.target.value);
                    const tool = CAM_TOOL_LIBRARY.find((t) => t.id === e.target.value);
                    if (tool) {
                      const k = camGcodeUnit === 'in' ? 1 / 25.4 : 1;
                      setStepDown(Number((tool.stepDownMm * k).toFixed(3)));
                      setFeedRate(Math.round(tool.feedRateMmMin * k));
                    }
                  }}
                >
                  {CAM_TOOL_LIBRARY.map((t) => (
                    <option key={t.id} value={t.id}>T{t.toolNumber}: {t.name}</option>
                  ))}
                </select>
              </label>
              <label>
                Post-Processor
                <select value={camPost} onChange={(e) => setCamPost(e.target.value as CamPostProcessor)}>
                  <option value="grbl">GRBL (ISO)</option>
                  <option value="linuxcnc">LinuxCNC</option>
                  <option value="mach3">Mach3 / Mach4</option>
                  <option value="fanuc">Fanuc (O-prog)</option>
                  <option value="marlin">Marlin CNC</option>
                </select>
              </label>
              <label>
                Radius Comp
                <select value={camComp} onChange={(e) => setCamComp(e.target.value as CamCutterComp)}>
                  <option value="none">None (Centerline)</option>
                  <option value="G41">G41 (Left)</option>
                  <option value="G42">G42 (Right)</option>
                </select>
              </label>
              <label>
                Drill Cycle
                <select value={camDrill} onChange={(e) => setCamDrill(e.target.value as CamDrillCycle)}>
                  <option value="none">None</option>
                  <option value="G81">G81 (Standard Drill)</option>
                  <option value="G83">G83 (Peck Drill)</option>
                </select>
              </label>
              <label>Cut Depth ({camGcodeUnit})<input type="number" step={camGcodeUnit === 'in' ? '0.025' : '0.5'} value={cutDepth} onChange={(e) => setCutDepth(Number(e.target.value))} /></label>
              <label>Step Down ({camGcodeUnit})<input type="number" step={camGcodeUnit === 'in' ? '0.01' : '0.25'} value={stepDown} onChange={(e) => setStepDown(Number(e.target.value))} /></label>
              <label>Feed Rate ({camGcodeUnit}/min)<input type="number" step={camGcodeUnit === 'in' ? '5' : '50'} value={feedRate} onChange={(e) => setFeedRate(Number(e.target.value))} /></label>
              <label>Holding Tabs (0 = off)<input type="number" min={0} max={16} step={1} value={holdingTabs} onChange={(e) => setHoldingTabs(Math.min(16, Math.max(0, Math.floor(Number(e.target.value) || 0))))} /></label>
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                className="mini-btn"
                disabled={camBusy}
                onClick={() => {
                  const ids = selectedIds.size > 0 ? [...selectedIds] : undefined;
                  const tool = CAM_TOOL_LIBRARY.find((t) => t.id === camToolId);
                  const res = exportDocumentToGcode(doc, ids, {
                    cutDepth,
                    stepDown,
                    feedRate,
                    holdingTabs,
                    units: camGcodeUnit,
                    postProcessor: camPost,
                    toolNumber: tool?.toolNumber ?? 1,
                    toolDiameter: tool ? (camGcodeUnit === 'in' ? tool.diameterMm / 25.4 : tool.diameterMm) : undefined,
                    spindleRpm: tool?.spindleRpm ?? 12000,
                    cutterComp: camComp,
                    drillCycle: camDrill,
                  });
                  if (res.error) {
                    setCamSim(null);
                    setCamMsg(`Simulation blocked: ${res.error}`);
                    return;
                  }
                  const sim = simulateGcodeToolpath(res.gcode);
                  setCamSim(sim);
                  setCamSimStep(sim.segments.length);
                  setCamMsg(
                    `Simulated [${camPost.toUpperCase()}]: ${sim.segments.length} moves, cut ${sim.totalCutDistance.toFixed(1)} ${sim.units}, rapid ${sim.totalRapidDistance.toFixed(1)} ${sim.units}, drills=${sim.drillCount}, est. ${sim.estimatedTimeSec.toFixed(1)}s.`,
                  );
                }}
              >
                Simulate 2D Toolpath
              </button>
              <button
                type="button"
                className="mini-btn accent"
                disabled={camBusy}
                onClick={() => {
                  const ids = selectedIds.size > 0 ? [...selectedIds] : undefined;
                  const tool = CAM_TOOL_LIBRARY.find((t) => t.id === camToolId);
                  const res = exportDocumentToGcode(doc, ids, {
                    cutDepth,
                    stepDown,
                    feedRate,
                    holdingTabs,
                    units: camGcodeUnit,
                    postProcessor: camPost,
                    toolNumber: tool?.toolNumber ?? 1,
                    toolDiameter: tool ? (camGcodeUnit === 'in' ? tool.diameterMm / 25.4 : tool.diameterMm) : undefined,
                    spindleRpm: tool?.spindleRpm ?? 12000,
                    cutterComp: camComp,
                    drillCycle: camDrill,
                  });
                  if (res.error) {
                    setCamMsg(`G-code export blocked: ${res.error}`);
                    return;
                  }
                  onDownloadText(`${doc.name.replace(/\W+/g, '_')}.nc`, res.gcode, 'text/plain');
                  setCamMsg(
                    `Exported ${camPost.toUpperCase()} G-code (${res.pathCount} paths, ${res.passCount} passes${
                      res.skippedCount > 0 ? `, ${res.skippedCount} non-cut entity/entities skipped` : ''
                    }).`,
                  );
                }}
              >
                Export 2D CAM G-Code (.nc)
              </button>
            </div>
            {camSim && camSim.segments.length > 0 && (() => {
              const spanX = Math.max(1e-3, camSim.bbox.maxX - camSim.bbox.minX);
              const spanY = Math.max(1e-3, camSim.bbox.maxY - camSim.bbox.minY);
              const span = Math.max(spanX, spanY);
              const pad = span * 0.08;
              const sw = span * 0.008;
              return (
                <div style={{ border: '1px solid var(--border-bright)', borderRadius: 6, padding: 8, background: 'var(--bg-elevated)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11, marginBottom: 4 }}>
                    <span>2D Toolpath Preview (step {camSimStep}/{camSim.segments.length}) — Cyan: Cut · Amber: Rapid · Green: Drill</span>
                    <input
                      type="range"
                      aria-label="Simulation step"
                      min={1}
                      max={camSim.segments.length}
                      value={Math.min(camSimStep, camSim.segments.length)}
                      onChange={(e) => setCamSimStep(Number(e.target.value))}
                      style={{ width: 150 }}
                    />
                  </div>
                  <svg
                    viewBox={`${camSim.bbox.minX - pad} ${-camSim.bbox.maxY - pad} ${spanX + pad * 2} ${spanY + pad * 2}`}
                    style={{ width: '100%', height: 140, background: 'var(--bg-canvas)', borderRadius: 4, border: '1px solid var(--border)' }}
                  >
                    {camSim.segments.slice(0, camSimStep).map((seg, idx) => {
                      if (seg.kind === 'drill') {
                        return <circle key={idx} cx={seg.to.x} cy={-seg.to.y} r={sw * 2.5} fill="#22c55e" />;
                      }
                      return (
                        <line
                          key={idx}
                          x1={seg.from.x}
                          y1={-seg.from.y}
                          x2={seg.to.x}
                          y2={-seg.to.y}
                          stroke={seg.kind === 'rapid' ? '#f59e0b' : '#38bdf8'}
                          strokeWidth={sw}
                          strokeDasharray={seg.kind === 'rapid' ? `${sw * 3} ${sw * 2}` : undefined}
                        />
                      );
                    })}
                  </svg>
                </div>
              );
            })()}
            {camMsg && <div style={{ fontSize: 12, color: 'var(--accent)' }}>{camMsg}</div>}
          </div>
        )}

        {tab === 'dynblock' && (
          <div style={{ display: 'grid', gap: 10 }}>
            {blockNames.length === 0 ? (
              <p style={{ opacity: 0.75 }}>No block definitions in this drawing yet. Create a block with BLOCK (B) or insert a symbol first.</p>
            ) : (
              <>
                <label>
                  Block Definition:
                  <select value={selBlock} onChange={(e) => setSelBlock(e.target.value)}>
                    {blockNames.map((b) => <option key={b} value={b}>{b}</option>)}
                  </select>
                </label>
                {activeBlock && (
                  <>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <input
                        type="checkbox"
                        checked={Boolean(activeBlock.autoWipeout)}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          onApplyDoc(
                            (d) => {
                              const cur = d.blocks[selBlock];
                              if (!cur) return d;
                              return { ...d, blocks: { ...d.blocks, [selBlock]: { ...cur, autoWipeout: checked } } };
                            },
                            `DYNBLOCKEDITOR: Auto-Wipeout ${checked ? 'enabled' : 'disabled'} for "${selBlock}".`,
                          );
                        }}
                      />
                      Auto-Wipeout background mask behind block (FR-026)
                    </label>

                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr 1fr', gap: 8 }}>
                      <input value={paramName} onChange={(e) => setParamName(e.target.value)} placeholder="Parameter name" />
                      <select value={paramKind} onChange={(e) => setParamKind(e.target.value as 'stretch' | 'flip' | 'rotate' | 'visibility')}>
                        <option value="stretch">Stretch Grip</option>
                        <option value="flip">Flip Grip</option>
                        <option value="rotate">Rotate Grip</option>
                        <option value="visibility">Visibility State</option>
                      </select>
                      <select value={paramAxis} onChange={(e) => setParamAxis(e.target.value as 'x' | 'y')}>
                        <option value="x">X Axis</option>
                        <option value="y">Y Axis</option>
                      </select>
                      <input value={linkTag} onChange={(e) => setLinkTag(e.target.value)} placeholder="Linked Attr Tag (opt)" />
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 2fr', gap: 8 }}>
                      <label>Grip X<input type="number" value={gripX} onChange={(e) => setGripX(Number(e.target.value))} /></label>
                      <label>Grip Y<input type="number" value={gripY} onChange={(e) => setGripY(Number(e.target.value))} /></label>
                      {paramKind === 'visibility' && (
                        <label>
                          States (comma-separated)
                          <input value={visStatesRaw} onChange={(e) => setVisStatesRaw(e.target.value)} />
                        </label>
                      )}
                    </div>
                    <button
                      type="button"
                      className="mini-btn accent"
                      onClick={() => {
                        const states =
                          paramKind === 'visibility'
                            ? Object.fromEntries(
                                visStatesRaw
                                  .split(',')
                                  .map((s) => s.trim())
                                  .filter(Boolean)
                                  .map((s, idx) => [
                                    s,
                                    activeBlock.entities.map((_, ei) => ei).filter((ei) => idx === 0 || ei % 2 === 0),
                                  ]),
                              )
                            : undefined;
                        onApplyDoc(
                          (d) =>
                            addDynamicBlockParam(
                              d,
                              selBlock,
                              {
                                name: paramName,
                                kind: paramKind,
                                axis: paramAxis,
                                position: pt(gripX, gripY),
                                ...(states ? { states } : {}),
                              },
                              linkTag.trim()
                                ? {
                                    tag: linkTag.trim().toUpperCase(),
                                    prop:
                                      paramKind === 'rotate'
                                        ? 'extraRotation'
                                        : paramKind === 'visibility'
                                          ? 'visibilityState'
                                          : paramAxis === 'y'
                                            ? 'stretchY'
                                            : 'stretchX',
                                  }
                                : undefined,
                            ),
                          `DYNBLOCKEDITOR: Added ${paramKind} parameter "${paramName}" to "${selBlock}".`,
                        );
                      }}
                    >
                      + Add Dynamic Parameter
                    </button>
                    <div style={{ fontSize: 12, opacity: 0.8 }}>
                      Existing parameters: {(activeBlock.dynamicParams ?? []).map((p) => `${p.name} (${p.kind} @ ${p.position.x},${p.position.y})`).join(', ') || 'None'}
                    </div>
                  </>
                )}
              </>
            )}
          </div>
        )}

        {tab === 'styles' && (
          <div style={{ display: 'grid', gap: 10 }}>
            <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr 1fr 1fr auto', gap: 8, alignItems: 'end' }}>
              <label>Section Style Name<input value={styleName} onChange={(e) => setStyleName(e.target.value)} /></label>
              <label>Stroke<input type="color" value={styleStroke} onChange={(e) => setStyleStroke(e.target.value)} /></label>
              <label>Fill<input type="color" value={styleFill} onChange={(e) => setStyleFill(e.target.value)} /></label>
              <label>LW (mm)<input type="number" step="0.05" value={styleLw} onChange={(e) => setStyleLw(Number(e.target.value))} /></label>
              <button
                type="button"
                className="mini-btn accent"
                onClick={() => {
                  const st: SectionStyle = { id: createId('sec'), name: styleName, strokeColor: styleStroke, lineweight: styleLw, fillColor: styleFill, fillOpacity: 0.3 };
                  onApplyDoc(
                    (d) => ({ ...d, sectionStyles: [...(d.sectionStyles ?? []), st] }),
                    `SECTIONSTYLE: Added "${styleName}".`,
                    undefined,
                    (applied) => {
                      if (!mountedRef.current) return;
                      setStyleMsg(applied ? `Added section style "${styleName}".` : 'Could not add section style (blocked or unchanged).');
                    },
                  );
                }}
              >
                + Save Style
              </button>
            </div>
            {(doc.sectionStyles ?? []).length > 0 && (
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                <span style={{ fontSize: 12, opacity: 0.75 }}>Assign to selection ({selectedIds.size}):</span>
                {(doc.sectionStyles ?? []).map((st) => (
                  <button
                    key={st.id}
                    type="button"
                    className="mini-btn"
                    disabled={selectedIds.size === 0}
                    onClick={() => {
                      const sel = new Set(selectedIds);
                      onApplyDoc(
                        (d) => ({
                          ...d,
                          entities: d.entities.map((e) => (sel.has(e.id) ? { ...e, sectionStyleId: st.id } : e)),
                        }),
                        `SECTIONSTYLE: Assigned "${st.name}" to ${sel.size} object(s).`,
                        undefined,
                        (applied) => {
                          if (!mountedRef.current) return;
                          setStyleMsg(
                            applied
                              ? `Assigned "${st.name}" to ${sel.size} object(s).`
                              : 'Section style assignment blocked (active TRACE protection or document unchanged).',
                          );
                        },
                      );
                    }}
                  >
                    <span style={{ display: 'inline-block', width: 8, height: 8, borderRadius: 2, background: st.strokeColor, marginRight: 4 }} />
                    {st.name}
                  </button>
                ))}
              </div>
            )}

            <hr style={{ opacity: 0.2 }} />
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <label style={{ fontSize: 12 }}>
                Active TextStyle Stroke Font (FR-023):{' '}
                <select
                  value={activeStrokeFam}
                  onChange={(e) => setActiveStrokeFam(e.target.value as StrokeFontFamily | 'none')}
                >
                  <option value="none">None (TrueType/Sans)</option>
                  <option value="simplex">Simplex (SHX)</option>
                  <option value="romans">RomanS (Serif SHX)</option>
                  <option value="iso">ISO (Italic SHX)</option>
                  <option value="gothic">Gothic (Bold Stroke)</option>
                </select>
              </label>
              <button
                type="button"
                className="mini-btn"
                onClick={() => {
                  const fam = activeStrokeFam;
                  onApplyDoc(
                    (d) => {
                      const styleNameCur = d.currentTextStyle || 'Standard';
                      const existing = d.textStyles ?? [];
                      const found = existing.some((s) => s.name.toLowerCase() === styleNameCur.toLowerCase());
                      const nextStyles = found
                        ? existing.map((s) => (s.name.toLowerCase() === styleNameCur.toLowerCase() ? { ...s, strokeFont: fam } : s))
                        : [...existing, { name: styleNameCur, fontFamily: 'sans' as const, height: d.settings.textHeight, widthFactor: 1, obliqueDeg: 0, bold: false, italic: false, strokeFont: fam }];
                      return { ...d, textStyles: nextStyles };
                    },
                    `STROKEFONT: Set active text style strokeFont="${fam}".`,
                    undefined,
                    (applied) => {
                      if (!mountedRef.current) return;
                      setStyleMsg(applied ? `Updated active text style strokeFont to "${fam}".` : 'Could not update text style (blocked or unchanged).');
                    },
                  );
                }}
              >
                Apply to Active Text Style
              </button>
            </div>

            <label>
              Import Custom `.PAT` Hatch Pattern:
              <textarea rows={3} value={patInput} onChange={(e) => setPatInput(e.target.value)} style={{ width: '100%', fontFamily: 'monospace' }} />
            </label>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="mini-btn"
                onClick={() => {
                  const parsed = parsePatFile(patInput);
                  if (parsed.length === 0) {
                    setStyleMsg('No valid *PATTERN definitions found in .PAT text.');
                    return;
                  }
                  const existingCount = doc.customHatchPatterns?.length ?? 0;
                  const available = Math.max(0, 256 - existingCount);
                  if (available === 0) {
                    setStyleMsg('Custom .PAT pattern limit reached (max 256 patterns per document).');
                    return;
                  }
                  const toAdd = parsed.slice(0, available);
                  onApplyDoc(
                    (d) => ({ ...d, customHatchPatterns: [...(d.customHatchPatterns ?? []), ...toAdd].slice(0, 256) }),
                    `SECTIONSTYLE: Imported ${toAdd.length} custom .PAT hatch pattern(s).`,
                    undefined,
                    (applied) => {
                      if (!mountedRef.current) return;
                      setStyleMsg(applied ? `Imported ${toAdd.map((p) => p.name).join(', ')}.` : 'Could not import .PAT pattern(s) (blocked or unchanged).');
                    },
                  );
                }}
              >
                Import .PAT Pattern(s)
              </button>
              <button
                type="button"
                className="mini-btn"
                onClick={() => {
                  const parsedFont = parseLffFont(lffInput, 'custom_lff');
                  const glyphCount = Object.keys(parsedFont.glyphs).length;
                  setStyleMsg(`Validated .LFF stroke font: ${glyphCount} glyph(s) parsed cleanly (letterSpacing=${parsedFont.letterSpacing.toFixed(2)}).`);
                }}
              >
                Validate .LFF Stroke Font
              </button>
            </div>
            <textarea rows={3} value={lffInput} onChange={(e) => setLffInput(e.target.value)} style={{ width: '100%', fontFamily: 'monospace', fontSize: 11 }} />
            {styleMsg && <div style={{ fontSize: 12, color: 'var(--accent)' }}>{styleMsg}</div>}
          </div>
        )}

        {tab === 'symbols' && (
          <div style={{ display: 'grid', gap: 10 }}>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <input
                style={{ flex: 1, minWidth: 180 }}
                placeholder="Search 69+ symbols (door, bolt, plc, sofa, valve...)"
                value={symQuery}
                onChange={(e) => setSymQuery(e.target.value)}
              />
              <select value={symCat} onChange={(e) => setSymCat(e.target.value as ExpandedSymbolCategory | 'All')}>
                <option value="All">All Categories</option>
                <option value="Architectural">Architectural</option>
                <option value="Interior">Interior</option>
                <option value="Plumbing">Plumbing</option>
                <option value="Mechanical">Mechanical</option>
                <option value="Electrical">Electrical</option>
                <option value="HVAC">HVAC</option>
                <option value="Annotation">Annotation</option>
                <option value="Custom">Custom Folders</option>
              </select>
              <label style={{ fontSize: 12 }}>
                Preview Scale: <input type="range" min={0.8} max={2.0} step={0.2} value={previewZoom} onChange={(e) => setPreviewZoom(Number(e.target.value))} />
              </label>
            </div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', fontSize: 12 }}>
              <input
                value={customFolderName}
                onChange={(e) => setCustomFolderName(e.target.value)}
                placeholder="Custom palette folder name"
                style={{ width: 180 }}
              />
              <button
                type="button"
                className="mini-btn"
                disabled={Object.keys(doc.blocks).length === 0}
                onClick={() => {
                  const name = customFolderName.trim() || 'Custom Folder';
                  onApplyDoc(
                    (d) => ({
                      ...d,
                      paletteFolders: [
                        ...(d.paletteFolders ?? []),
                        { id: createId('pal'), name, blocks: structuredClone(d.blocks) },
                      ],
                    }),
                    `SYMBOLS: Saved ${Object.keys(doc.blocks).length} drawing block(s) into custom palette folder "${name}".`,
                  );
                }}
              >
                + Save Drawing Blocks to Custom Folder
              </button>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: `repeat(auto-fill, minmax(${Math.round(168 * previewZoom)}px, 1fr))`, gap: 8, maxHeight: 330, overflow: 'auto' }}>
              {filteredSymbols.map((sym) => (
                <div
                  key={sym.id}
                  style={{
                    border: '1px solid rgba(148,163,184,0.25)',
                    borderRadius: 6,
                    padding: 8,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 4,
                  }}
                >
                  <SymbolSvgPreview block={sym.block} zoom={previewZoom} />
                  <strong style={{ fontSize: 12 }}>{sym.name}</strong>
                  <span style={{ fontSize: 11, opacity: 0.7 }}>{sym.category}</span>
                  <button
                    type="button"
                    className="mini-btn accent"
                    onClick={() => {
                      onApplyDoc(
                        (d) => {
                          let blockKey = sym.block.name;
                          if (d.blocks[blockKey] && d.blocks[blockKey].description !== sym.block.description) {
                            let n = 2;
                            while (d.blocks[`${blockKey}_${n}`]) n++;
                            blockKey = `${blockKey}_${n}`;
                          }
                          return {
                            ...d,
                            blocks: { ...d.blocks, [blockKey]: { ...sym.block, name: blockKey } },
                            entities: [
                              ...d.entities,
                              {
                                id: createId(),
                                type: 'insert',
                                layer: d.currentLayer,
                                color: 'BYLAYER',
                                linetype: 'BYLAYER',
                                lineweight: -1,
                                ltscale: 1,
                                blockName: blockKey,
                                position: pt(d.camera.x, d.camera.y),
                                scaleX: 1,
                                scaleY: 1,
                                rotation: 0,
                              },
                            ],
                          };
                        },
                        `SYMBOLS: Inserted "${sym.name}" at viewport center.`,
                      );
                    }}
                  >
                    Insert Block
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {tab === 'js' && (
          <div style={{ display: 'grid', gap: 8 }}>
            <textarea
              rows={10}
              value={jsCode}
              onChange={(e) => setJsCode(e.target.value)}
              style={{ width: '100%', fontFamily: 'ui-monospace, Consolas, monospace', fontSize: 12 }}
            />
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                className="mini-btn accent"
                disabled={jsBusy || !hw.workerSupported}
                title={hw.workerSupported ? undefined : 'Sandboxed JS plugins require Web Worker isolation (unavailable in this browser).'}
                onClick={() => {
                  const jobId = ++jsJobRef.current;
                  const snapDoc = doc;
                  const codeSnap = jsCode;
                  jsAbortRef.current?.abort();
                  const ctrl = new AbortController();
                  jsAbortRef.current = ctrl;
                  setJsBusy(true);
                  setJsError(null);
                  void dispatchWorkerOrFallback(
                    { kind: 'plugin', doc: snapDoc, sourceCode: codeSnap },
                    () => runSandboxedJsPlugin(codeSnap, snapDoc),
                    { timeoutMs: 10000, signal: ctrl.signal, dedicatedWorker: true, allowFallbackOnError: false },
                  )
                    .then(({ result: res, usedWorker }) => {
                      if (!mountedRef.current || jsJobRef.current !== jobId) return;
                      setJsLogs(res.logs);
                      if (!res.ok) {
                        setJsError(res.error ?? 'Plugin error');
                      } else {
                        const check = tryApplyJsPluginDelta(liveDocRef.current, res, snapDoc);
                        if (!check.applied) {
                          setJsError(check.conflictReason ?? 'Plugin result discarded due to concurrent drawing edits.');
                        } else {
                          onApplyDoc(
                            (d) => applyJsPluginDelta(d, res, snapDoc),
                            `JSRUN${usedWorker ? ' (Worker)' : ''}: Executed sandboxed JS plugin (${res.addedEntities?.length ?? res.createdIds.length} objects created, ${res.stepsExecuted} steps).`,
                            undefined,
                            (applied) => {
                              if (!mountedRef.current || jsJobRef.current !== jobId) return;
                              setJsError(
                                applied
                                  ? null
                                  : 'Plugin result discarded: drawing changed while plugin was running.',
                              );
                            },
                          );
                        }
                      }
                    })
                    .catch((err: unknown) => {
                      if (!mountedRef.current || jsJobRef.current !== jobId) return;
                      setJsError(err instanceof Error ? err.message : String(err));
                    })
                    .finally(() => {
                      if (mountedRef.current && jsJobRef.current === jobId) setJsBusy(false);
                    });
                }}
              >
                {!hw.workerSupported
                  ? 'JS Plugins Require Web Worker (Unavailable)'
                  : jsBusy
                    ? 'Running Plugin in Worker...'
                    : 'Run Sandboxed JS Plugin (Worker / CSP-Safe)'}
              </button>
              {jsBusy && (
                <button
                  type="button"
                  className="mini-btn"
                  onClick={() => {
                    jsJobRef.current++;
                    jsAbortRef.current?.abort();
                    setJsBusy(false);
                    setJsError('Plugin execution cancelled by user.');
                  }}
                >
                  Cancel
                </button>
              )}
            </div>
            {jsError && <div style={{ color: 'var(--red)', fontSize: 12 }}>{jsError}</div>}
            {jsLogs.length > 0 && (
              <pre style={{ background: 'rgba(0,0,0,0.25)', padding: 8, fontSize: 11, margin: 0 }}>
                {jsLogs.join('\n')}
              </pre>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
