import React, { useEffect, useMemo, useRef, useState } from 'react';
import { isBBoxValid, Point2D, pt } from '@geom/index';
import { CadDocument, entityBBox } from '@core/index';
import {
  analyzeNestCandidates,
  applyKerfCompensation,
  CAM_TOOL_LIBRARY,
  CamCutterComp,
  CamDrillCycle,
  CamPostProcessor,
  exportDocumentToGcode,
  GcodeSimulationResult,
  getCamCutterPresets,
  getDefaultCamParamsForUnits,
  simulateGcodeToolpath,
} from '@cam/index';

/**
 * CNC / CAM Studio (GCODEOUT) — one guided workflow for router / laser / plasma output:
 * 1. Clean geometry (GEOMDOCTOR) → 2. Dog-bone corners (DOGBONE) → 3. Kerf offset → 4. Simulate & export G-code.
 * Canvas steps close the studio and run the real command so the user sees the result on the canvas.
 */
export interface CamStudioDialogProps {
  doc: CadDocument;
  selectedIds: ReadonlySet<string>;
  onApplyDoc: (
    updater: (d: CadDocument) => CadDocument,
    logMsg: string,
    nextSelection?: Set<string>,
    onOutcome?: (applied: boolean) => void,
  ) => void;
  onDownloadText: (fileName: string, content: string, mime?: string) => void;
  /** Close the studio and start a canvas command (GEOMDOCTOR, DOGBONE, CUTLIST). */
  onRunCommand: (cmd: string) => void;
  onZoomWindow?: (p1: Point2D, p2: Point2D) => void;
  onOpenNesting?: () => void;
  onClose: () => void;
}

const UNIT_TO_MM: Record<CadDocument['settings']['units'], number> = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 };

type CutterChoice = 'tool' | 'laser' | 'plasma' | 'custom';

export function formatMachineTime(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '0 s';
  const total = Math.round(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h} h ${m} min`;
  if (m > 0) return `${m} min ${s} s`;
  return `${s} s`;
}

const stepCard: React.CSSProperties = {
  border: '1px solid var(--border)',
  borderRadius: 8,
  padding: '10px 12px',
  background: 'var(--bg-panel-alt)',
  display: 'grid',
  gap: 8,
  minWidth: 0,
};
const stepHead: React.CSSProperties = { display: 'flex', alignItems: 'baseline', gap: 8, margin: 0, fontSize: 13 };
const stepNum: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: 20,
  height: 20,
  borderRadius: 10,
  fontSize: 11,
  fontWeight: 700,
  border: '1.5px solid currentColor',
  flex: '0 0 auto',
};
const hint: React.CSSProperties = { fontSize: 11.5, color: 'var(--text-dim)', margin: 0, lineHeight: 1.4 };
const fieldGrid: React.CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 8 };
const btnRow: React.CSSProperties = { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' };

export const CamStudioDialog: React.FC<CamStudioDialogProps> = ({
  doc,
  selectedIds,
  onApplyDoc,
  onDownloadText,
  onRunCommand,
  onZoomWindow,
  onOpenNesting,
  onClose,
}) => {
  const units = doc.settings.units;
  const camGcodeUnit: 'mm' | 'in' = units === 'in' ? 'in' : 'mm';
  const toDocUnits = (mm: number) => Number((mm / UNIT_TO_MM[units]).toPrecision(4));
  const initialCam = useMemo(() => getDefaultCamParamsForUnits(units), []); // eslint-disable-line react-hooks/exhaustive-deps
  const presets = useMemo(() => getCamCutterPresets(units), [units]);
  const kerfStep = units === 'm' ? 'any' : units === 'ft' ? '0.0001' : units === 'in' ? '0.001' : units === 'cm' ? '0.005' : '0.05';

  const [camToolId, setCamToolId] = useState<string>(CAM_TOOL_LIBRARY[0].id);
  const tool = CAM_TOOL_LIBRARY.find((t) => t.id === camToolId) ?? CAM_TOOL_LIBRARY[0];
  const [cutter, setCutter] = useState<CutterChoice>('tool');
  const [customKerf, setCustomKerf] = useState(initialCam.kerfW);
  const laserKerf = presets.find((p) => p.kind === 'laser')?.width ?? initialCam.kerfW;
  const plasmaKerf = presets.find((p) => p.kind === 'plasma')?.width ?? initialCam.kerfW * 8;
  const kerfW =
    cutter === 'tool' ? toDocUnits(tool.diameterMm) : cutter === 'laser' ? laserKerf : cutter === 'plasma' ? plasmaKerf : customKerf;
  const [keepOrigKerf, setKeepOrigKerf] = useState(true);

  const [camPost, setCamPost] = useState<CamPostProcessor>('grbl');
  const [camComp, setCamComp] = useState<CamCutterComp>('none');
  const [camDrill, setCamDrill] = useState<CamDrillCycle>('none');
  const [cutDepth, setCutDepth] = useState(initialCam.cutDepth);
  const toolUnitK = camGcodeUnit === 'in' ? 1 / 25.4 : 1;
  const [stepDown, setStepDown] = useState(Number((tool.stepDownMm * toolUnitK).toFixed(3)));
  const [feedRate, setFeedRate] = useState(Math.round(tool.feedRateMmMin * toolUnitK));
  const [holdingTabs, setHoldingTabs] = useState(2);
  const [camSim, setCamSim] = useState<GcodeSimulationResult | null>(null);
  const [camSimStep, setCamSimStep] = useState(0);
  const [camMsg, setCamMsg] = useState('');
  const mountedRef = useRef(true);

  // Toolpath preview zoom / pan (viewBox in G-code units, Y flipped)
  const [view, setView] = useState<{ cx: number; cy: number; span: number } | null>(null);
  const dragRef = useRef<{ x: number; y: number; cx: number; cy: number } | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);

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
              'input:not([type="hidden"]):not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled]), summary',
            ),
          ).filter((el) => {
            const st = window.getComputedStyle(el);
            return st.display !== 'none' && st.visibility !== 'hidden' && el.offsetParent !== null;
          })
        : [];
    (card?.querySelector<HTMLElement>('[data-autofocus]') ?? card)?.focus();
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
      if (openerRef.current && document.contains(openerRef.current)) openerRef.current.focus();
      openerRef.current = null;
      mountedRef.current = false;
    };
  }, []);

  // Use the selection only when it contains something cuttable; a selected table/text (e.g. right after CUTLIST)
  // must never silently produce "no paths" — fall back to every visible part and say so.
  const selectionParts = useMemo(
    () => (selectedIds.size > 0 ? analyzeNestCandidates(doc, [...selectedIds], { excludeNestedOutput: false }) : null),
    [doc, selectedIds],
  );
  const useSelection = Boolean(selectionParts && selectionParts.closedIds.length > 0);
  const cutScope: string[] | undefined = useSelection ? [...selectedIds] : undefined;
  const parts = useMemo(
    () =>
      useSelection && selectionParts
        ? selectionParts
        : analyzeNestCandidates(doc, doc.entities.map((e) => e.id), { excludeNestedOutput: false }),
    [doc, useSelection, selectionParts],
  );
  const scopeLabel = useSelection ? `${selectedIds.size} selected object(s)` : 'all visible parts';
  const ignoredSelection = selectedIds.size > 0 && !useSelection;

  const runCanvasCommand = (cmd: string) => {
    onClose();
    onRunCommand(cmd);
  };

  const gcodeOptions = () => ({
    cutDepth,
    stepDown,
    feedRate,
    holdingTabs,
    units: camGcodeUnit,
    postProcessor: camPost,
    toolNumber: tool.toolNumber,
    toolDiameter: camGcodeUnit === 'in' ? tool.diameterMm / 25.4 : tool.diameterMm,
    spindleRpm: tool.spindleRpm,
    cutterComp: camComp,
    drillCycle: camDrill,
  });

  const simulate = () => {
    const res = exportDocumentToGcode(doc, cutScope, gcodeOptions());
    if (res.error) {
      setCamSim(null);
      setCamMsg(`Simulation blocked: ${res.error}`);
      return;
    }
    const sim = simulateGcodeToolpath(res.gcode);
    setCamSim(sim);
    setCamSimStep(sim.segments.length);
    setView(null);
    setCamMsg(
      sim.segments.length > 0
        ? `Simulated ${res.pathCount} toolpath(s) in ${res.passCount} pass(es): cut ${sim.totalCutDistance.toFixed(0)} ${sim.units}, rapid moves ${sim.totalRapidDistance.toFixed(0)} ${sim.units}.`
        : 'Nothing to cut: select closed outlines (or leave nothing selected to use every visible part).',
    );
  };

  const fitView = (sim: GcodeSimulationResult) => {
    const spanX = Math.max(1e-3, sim.bbox.maxX - sim.bbox.minX);
    const spanY = Math.max(1e-3, sim.bbox.maxY - sim.bbox.minY);
    return { cx: (sim.bbox.minX + sim.bbox.maxX) / 2, cy: (sim.bbox.minY + sim.bbox.maxY) / 2, span: Math.max(spanX, spanY) * 1.12 };
  };
  const curView = camSim ? (view ?? fitView(camSim)) : null;
  const camSimRef = useRef(camSim);
  camSimRef.current = camSim;
  const zoomBy = (factor: number) => {
    const sim = camSimRef.current;
    if (!sim) return;
    setView((v) => {
      const base = v ?? fitView(sim);
      return { ...base, span: Math.max(1e-3, base.span * factor) };
    });
  };
  // Non-passive wheel listener so scrolling over the preview zooms instead of scrolling the dialog
  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      zoomBy(e.deltaY < 0 ? 1 / 1.25 : 1.25);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [camSim]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div
        ref={cardRef}
        className="modal-card cam-studio"
        role="dialog"
        aria-modal="true"
        aria-labelledby="cam-studio-title"
        tabIndex={-1}
        style={{ width: 960, maxWidth: '96vw', maxHeight: '90vh', overflow: 'auto', boxSizing: 'border-box' }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div>
            <h3 id="cam-studio-title" style={{ margin: 0 }}>CNC / CAM Studio</h3>
            <span style={{ fontSize: 11.5, color: 'var(--text-dim)' }}>
              Prepare parts for a router, laser or plasma cutter and export G-code — works on {scopeLabel}.
            </span>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close dialog" title="Close (Esc)">✕</button>
        </div>

        <div
          data-testid="cam-scope-status"
          role="status"
          style={{ fontSize: 12, padding: '6px 10px', borderRadius: 6, border: '1px solid var(--border)', marginBottom: 10 }}
        >
          {ignoredSelection && <>The selection has no closed outlines, so all visible parts are used. </>}
          <strong>{parts.closedIds.length}</strong> closed part outline(s) ready
          {parts.openIds.length > 0 ? (
            <>
              {' · '}
              <strong>{parts.openIds.length} open outline(s) will not be cut</strong> — fix them in step 1.
            </>
          ) : (
            '.'
          )}
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 10 }}>
          <section style={stepCard} aria-labelledby="cam-step-1">
            <h4 id="cam-step-1" style={stepHead}><span style={stepNum}>1</span>Clean geometry</h4>
            <p style={hint}>Removes duplicate and zero-length lines and closes tiny gaps so every part is one closed outline. You see a preview before anything changes.</p>
            <div style={btnRow}>
              <button type="button" data-autofocus className="mini-btn" data-testid="cam-run-geomdoctor" onClick={() => runCanvasCommand('GEOMDOCTOR')}>
                Run Geometry Doctor…
              </button>
            </div>
          </section>

          <section style={stepCard} aria-labelledby="cam-step-2">
            <h4 id="cam-step-2" style={stepHead}><span style={stepNum}>2</span>Dog-bone corners <span style={{ fontWeight: 400, fontSize: 11, color: 'var(--text-dim)' }}>(router only)</span></h4>
            <p style={hint}>A round bit cannot cut sharp inside corners. Dog-bones add a small round relief so square parts and slots fit. Skip this for laser and plasma.</p>
            <div style={btnRow}>
              <button type="button" className="mini-btn" data-testid="cam-run-dogbone" onClick={() => runCanvasCommand('DOGBONE')}>
                Add Dog-bones…
              </button>
            </div>
          </section>

          <section style={stepCard} aria-labelledby="cam-step-3">
            <h4 id="cam-step-3" style={stepHead}><span style={stepNum}>3</span>Kerf offset</h4>
            <p style={hint}>The cutter removes a strip of material (the kerf). Offsetting keeps parts true to size: outer outlines move out, holes move in, by half the kerf.</p>
            <div style={fieldGrid}>
              <label>
                Cutter
                <select value={cutter} onChange={(e) => setCutter(e.target.value as CutterChoice)}>
                  <option value="tool">Step 4 tool: T{tool.toolNumber} Ø{toDocUnits(tool.diameterMm)} {units}</option>
                  <option value="laser">Laser ({laserKerf} {units})</option>
                  <option value="plasma">Plasma ({plasmaKerf} {units})</option>
                  <option value="custom">Custom width</option>
                </select>
              </label>
              <label>
                Kerf ({units})
                <input
                  type="number"
                  step={kerfStep}
                  min={0}
                  value={kerfW}
                  disabled={cutter !== 'custom'}
                  title={cutter === 'tool' ? 'For a router the kerf is the bit diameter — change the tool in step 4.' : undefined}
                  onChange={(e) => setCustomKerf(Number(e.target.value))}
                />
              </label>
            </div>
            <div style={btnRow}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11.5 }}>
                <input type="checkbox" checked={keepOrigKerf} onChange={(e) => setKeepOrigKerf(e.target.checked)} />
                Keep original outlines
              </label>
              <button
                type="button"
                className="mini-btn"
                data-testid="cam-apply-kerf"
                onClick={() => {
                  if (!(kerfW > 0)) {
                    setCamMsg('Enter a kerf width greater than 0.');
                    return;
                  }
                  const ids = cutScope ?? doc.entities.map((e) => e.id);
                  // Compute ONCE and commit the EXACT createdEntities so nextSelection matches committed IDs 100%!
                  const res = applyKerfCompensation(doc, ids, { kerfWidth: kerfW, keepOriginal: keepOrigKerf });
                  const repSet = new Set(res.replacedIds);
                  const createdEnts = res.createdEntities;
                  if (createdEnts.length === 0) {
                    setCamMsg(
                      `No outlines offset (${res.collapsedIds.length > 0 ? `${res.collapsedIds.length} hole(s) too small for this kerf` : 'select closed outlines or circles first'}).`,
                    );
                    return;
                  }
                  onApplyDoc(
                    (d) => {
                      const kept = keepOrigKerf ? d.entities : d.entities.filter((e) => !repSet.has(e.id));
                      return { ...d, entities: [...kept, ...createdEnts], modifiedAt: new Date().toISOString() };
                    },
                    `KERFCOMP: ${res.outerCompensated} outer + ${res.innerCompensated} inner outlines offset by ±${(kerfW / 2).toFixed(3)} ${units}.`,
                    new Set(res.createdIds),
                    (applied) => {
                      if (!mountedRef.current) return;
                      setCamSim(null);
                      setCamMsg(
                        applied
                          ? `Kerf offset done: ${res.outerCompensated} outer and ${res.innerCompensated} inner outline(s)${
                              res.collapsedIds.length > 0 ? ` (${res.collapsedIds.length} hole(s) too small, skipped)` : ''
                            }. The new toolpaths are selected, so step 4 exports only them.`
                          : 'Kerf offset blocked (active TRACE protection or drawing unchanged).',
                      );
                    },
                  );
                }}
              >
                Apply Kerf Offset
              </button>
            </div>
          </section>

          <section style={stepCard} aria-labelledby="cam-step-4">
            <h4 id="cam-step-4" style={stepHead}><span style={stepNum}>4</span>Simulate &amp; export G-code</h4>
            <div style={fieldGrid}>
              <label>
                Tool
                <select
                  value={camToolId}
                  onChange={(e) => {
                    setCamToolId(e.target.value);
                    const next = CAM_TOOL_LIBRARY.find((t) => t.id === e.target.value);
                    if (next) {
                      setStepDown(Number((next.stepDownMm * toolUnitK).toFixed(3)));
                      setFeedRate(Math.round(next.feedRateMmMin * toolUnitK));
                    }
                  }}
                >
                  {CAM_TOOL_LIBRARY.map((t) => (
                    <option key={t.id} value={t.id}>T{t.toolNumber}: {t.name}</option>
                  ))}
                </select>
              </label>
              <label>
                Machine (post-processor)
                <select value={camPost} onChange={(e) => setCamPost(e.target.value as CamPostProcessor)}>
                  <option value="grbl">GRBL (most hobby routers)</option>
                  <option value="linuxcnc">LinuxCNC</option>
                  <option value="mach3">Mach3 / Mach4</option>
                  <option value="fanuc">Fanuc</option>
                  <option value="marlin">Marlin</option>
                </select>
              </label>
              <label>Cut depth ({camGcodeUnit})<input type="number" min={0} step={camGcodeUnit === 'in' ? '0.025' : '0.5'} value={cutDepth} onChange={(e) => setCutDepth(Number(e.target.value))} /></label>
              <label>Depth per pass ({camGcodeUnit})<input type="number" min={0} step={camGcodeUnit === 'in' ? '0.01' : '0.25'} value={stepDown} onChange={(e) => setStepDown(Number(e.target.value))} /></label>
              <label>Feed rate ({camGcodeUnit}/min)<input type="number" min={1} step={camGcodeUnit === 'in' ? '5' : '50'} value={feedRate} onChange={(e) => setFeedRate(Number(e.target.value))} /></label>
              <label>
                Holding tabs per part
                <input type="number" min={0} max={16} step={1} value={holdingTabs} onChange={(e) => setHoldingTabs(Math.min(16, Math.max(0, Math.floor(Number(e.target.value) || 0))))} />
              </label>
            </div>
            <p style={hint}>Spindle {tool.spindleRpm} rpm from the tool. Holding tabs keep parts attached to the sheet (0 = off).</p>
            <details>
              <summary style={{ fontSize: 12, cursor: 'pointer' }}>Advanced: controller radius compensation &amp; drilling</summary>
              <div style={{ ...fieldGrid, marginTop: 8 }}>
                <label>
                  Radius compensation
                  <select value={camComp} onChange={(e) => setCamComp(e.target.value as CamCutterComp)}>
                    <option value="none">None — cut on the line (use step 3)</option>
                    <option value="G41">G41 (left)</option>
                    <option value="G42">G42 (right)</option>
                  </select>
                </label>
                <label>
                  Drill cycle for points
                  <select value={camDrill} onChange={(e) => setCamDrill(e.target.value as CamDrillCycle)}>
                    <option value="none">None</option>
                    <option value="G81">G81 (standard drill)</option>
                    <option value="G83">G83 (peck drill)</option>
                  </select>
                </label>
              </div>
            </details>
            <div style={btnRow}>
              <button type="button" className="mini-btn" data-testid="cam-simulate" onClick={simulate}>
                Simulate 2D Toolpath
              </button>
              <button
                type="button"
                className="mini-btn accent"
                data-testid="cam-export-gcode"
                onClick={() => {
                  const res = exportDocumentToGcode(doc, cutScope, gcodeOptions());
                  if (res.error) {
                    setCamMsg(`G-code export blocked: ${res.error}`);
                    return;
                  }
                  onDownloadText(`${doc.name.replace(/\W+/g, '_')}.nc`, res.gcode, 'text/plain');
                  setCamMsg(
                    `Exported ${camPost.toUpperCase()} G-code: ${res.pathCount} toolpath(s), ${res.passCount} pass(es)${
                      res.skippedCount > 0 ? `, ${res.skippedCount} non-cut object(s) skipped` : ''
                    }. Dry-run it above the sheet before the first real cut.`,
                  );
                }}
              >
                Export 2D CAM G-Code (.nc)
              </button>
            </div>
          </section>
        </div>

        {camSim && camSim.segments.length > 0 && curView && (() => {
          const sw = curView.span * 0.004;
          const half = curView.span / 2;
          return (
            <div data-testid="cam-toolpath-preview" style={{ marginTop: 10, border: '1px solid var(--border-bright)', borderRadius: 8, padding: 8, background: 'var(--bg-elevated)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 12, marginBottom: 6 }}>
                <span>
                  <strong>Toolpath preview</strong> — <span style={{ color: '#38bdf8' }}>cut</span> · <span style={{ color: '#f59e0b' }}>rapid move</span> · <span style={{ color: '#22c55e' }}>drill</span>. Scroll to zoom, drag to pan.
                </span>
                <span style={btnRow}>
                  <button type="button" className="mini-btn" aria-label="Zoom in" onClick={() => zoomBy(1 / 1.5)}>＋</button>
                  <button type="button" className="mini-btn" aria-label="Zoom out" onClick={() => zoomBy(1.5)}>－</button>
                  <button type="button" className="mini-btn" onClick={() => setView(null)}>Fit</button>
                </span>
              </div>
              <svg
                ref={svgRef}
                role="img"
                aria-label="Simulated 2D toolpath"
                viewBox={`${curView.cx - half} ${-curView.cy - half} ${curView.span} ${curView.span}`}
                preserveAspectRatio="xMidYMid meet"
                style={{ width: '100%', height: 'min(380px, 42vh)', background: 'var(--bg-canvas)', borderRadius: 4, border: '1px solid var(--border)', cursor: dragRef.current ? 'grabbing' : 'grab', touchAction: 'none' }}
                onPointerDown={(e) => {
                  (e.target as Element).setPointerCapture?.(e.pointerId);
                  dragRef.current = { x: e.clientX, y: e.clientY, cx: curView.cx, cy: curView.cy };
                }}
                onPointerMove={(e) => {
                  const d = dragRef.current;
                  const el = svgRef.current;
                  if (!d || !el) return;
                  const pxToUnits = curView.span / Math.max(1, Math.min(el.clientWidth, el.clientHeight));
                  setView({ span: curView.span, cx: d.cx - (e.clientX - d.x) * pxToUnits, cy: d.cy + (e.clientY - d.y) * pxToUnits });
                }}
                onPointerUp={() => {
                  dragRef.current = null;
                }}
              >
                {camSim.segments.slice(0, camSimStep).map((seg, idx) =>
                  seg.kind === 'drill' ? (
                    <circle key={idx} cx={seg.to.x} cy={-seg.to.y} r={sw * 2.5} fill="#22c55e" />
                  ) : (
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
                  ),
                )}
              </svg>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 6, fontSize: 12 }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, flex: 1 }}>
                  Replay
                  <input
                    type="range"
                    aria-label="Simulation step"
                    min={1}
                    max={camSim.segments.length}
                    value={Math.min(camSimStep, camSim.segments.length)}
                    onChange={(e) => setCamSimStep(Number(e.target.value))}
                    style={{ flex: 1 }}
                  />
                </label>
                <span>
                  move {Math.min(camSimStep, camSim.segments.length)}/{camSim.segments.length}
                </span>
              </div>
              <p data-testid="cam-time-estimate" style={{ ...hint, marginTop: 6 }}>
                Estimated machine time ≈ <strong>{formatMachineTime(camSim.estimatedTimeSec)}</strong> — cutting at the feed rate plus rapid moves; it ignores
                acceleration, tool changes and spindle start, so the real job usually takes a little longer.
              </p>
            </div>
          );
        })()}

        {camMsg && (
          <div role="status" aria-live="polite" data-testid="cam-status" style={{ fontSize: 12, color: 'var(--accent)', marginTop: 10 }}>
            {camMsg}
          </div>
        )}

        <div style={{ ...btnRow, justifyContent: 'space-between', marginTop: 12, fontSize: 11.5, color: 'var(--text-dim)' }}>
          <span>
            Also: <button type="button" className="mini-btn" onClick={() => runCanvasCommand('CUTLIST')}>Cut List…</button>
            {onOpenNesting && (
              <>
                {' '}
                <button type="button" className="mini-btn" data-testid="open-nesting-studio-btn" onClick={onOpenNesting}>
                  Nest parts on sheets…
                </button>
              </>
            )}
          </span>
          {onZoomWindow && parts.closedIds.length > 0 && (
            <button
              type="button"
              className="mini-btn"
              onClick={() => {
                let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
                for (const id of parts.closedIds) {
                  const ent = doc.entities.find((e) => e.id === id);
                  if (!ent) continue;
                  const bb = entityBBox(ent, doc);
                  if (!isBBoxValid(bb)) continue;
                  minX = Math.min(minX, bb.minX);
                  minY = Math.min(minY, bb.minY);
                  maxX = Math.max(maxX, bb.maxX);
                  maxY = Math.max(maxY, bb.maxY);
                }
                if (!Number.isFinite(minX)) return;
                const pad = Math.max(maxX - minX, maxY - minY) * 0.08;
                onClose();
                onZoomWindow(pt(minX - pad, minY - pad), pt(maxX + pad, maxY + pad));
              }}
            >
              Close &amp; show parts
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
