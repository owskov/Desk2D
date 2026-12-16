import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { isBBoxValid, Point2D, pt } from '@geom/index';
import { CadDocument, CadEntity, entityBBox, isEntityVisible, trBi, type AppLanguage } from '@core/index';
import { writeDxf } from '@dxf/index';
import { exportDocumentToSvg } from '@export/index';
import {
  applyKerfToolpathPlan,
  CAM_KERF_LAYER,
  CAM_TOOL_LIBRARY,
  CamCutterComp,
  CamDrillCycle,
  CamPostProcessor,
  expandPartsWithHoles,
  exportDocumentToGcode,
  GcodeSimulationResult,
  getCamCutterPresets,
  getContourDepths,
  getDefaultCamParamsForUnits,
  getKerfPaths,
  kerfPlanChangesDoc,
  isCamPartCandidate,
  findCutterInterference,
  findLikelySheetBorders,
  moveToDefpoints,
  densifyCurvesForCutFile,
  referenceLayerOutlines,
  isDrillableDiameter,
  planKerfToolpaths,
  simulateGcodeToolpath,
} from '@cam/index';
import { useUiI18n } from './UiLanguageContext';

/**
 * CNC / CAM Studio (GCODEOUT) — one guided workflow:
 * 1. Clean geometry (GEOMDOCTOR) → 2. Dog-bone corners (DOGBONE) → 3. Kerf toolpaths (layer CAM_KERF) → 4. Router G-code.
 * Canvas steps close the studio and run the real command so the user sees the result on the canvas;
 * the studio remembers its settings for the next time it is opened.
 */
export interface CamStudioDialogProps {
  doc: CadDocument;
  uiLang?: AppLanguage;
  selectedIds: ReadonlySet<string>;
  onApplyDoc: (
    updater: (d: CadDocument) => CadDocument,
    logMsg: string,
    nextSelection?: Set<string>,
    onOutcome?: (applied: boolean) => void,
  ) => void;
  onDownloadText: (fileName: string, content: string, mime?: string) => void;
  /** Close the studio and start a canvas command (GEOMDOCTOR, DOGBONE, CUTLIST). */
  /** Start a canvas command; `scopeIds` (empty = whole drawing) becomes its noun-first selection. */
  onRunCommand: (cmd: string, scopeIds?: readonly string[]) => void;
  onZoomWindow?: (p1: Point2D, p2: Point2D) => void;
  /** Select these entities on the canvas (used to show parts that need attention). */
  onSelectEntities?: (ids: readonly string[]) => void;
  onOpenNesting?: () => void;
  onClose: () => void;
}

const UNIT_TO_MM: Record<CadDocument['settings']['units'], number> = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 };

type CutterChoice = 'tool' | 'laser' | 'plasma' | 'custom';
type ScopeMode = 'selection' | 'all';

interface StudioSettings {
  toolId: string;
  cutter: CutterChoice;
  customKerf: number | null;
  post: CamPostProcessor;
  comp: CamCutterComp;
  drill: CamDrillCycle;
  cutDepth: number | null;
  stepDown: number | null;
  feedRate: number | null;
  spindleRpm: number | null;
  holdingTabs: number;
  includeOpen: boolean;
  arcs: boolean;
  /** Drawing units the dimensional values above were entered in (they are dropped when the units differ). */
  docUnits: CadDocument['settings']['units'];
}

/** Remembered between openings, so running a canvas step (Geometry Doctor, Dog-bones) never resets the job. */
let rememberedSettings: StudioSettings | null = null;

/** Profile cutting needs an end mill — drills and V-bits cannot cut a part outline. */
const ROUTER_TOOLS = CAM_TOOL_LIBRARY.filter((t) => t.kind === 'endmill');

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

function formatToolpathCount(paths: number, passes: number): string {
  return `${paths} toolpath${paths === 1 ? '' : 's'}, ${passes} ${passes === 1 ? 'pass' : 'passes'}`;
}

const stepCard: React.CSSProperties = {
  border: '1px solid var(--border)',
  borderRadius: 8,
  padding: '10px 12px',
  background: 'var(--bg-panel-alt)',
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
  minWidth: 0,
};
const stepHead: React.CSSProperties = { display: 'flex', alignItems: 'baseline', gap: 8, margin: 0, fontSize: 13, color: 'var(--text-main)' };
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
const field: React.CSSProperties = { minWidth: 0 };
const control: React.CSSProperties = { width: '100%', minWidth: 0, boxSizing: 'border-box' };
const btnRow: React.CSSProperties = { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginTop: 'auto' };
const swatch = (color: string, dashed = false): React.CSSProperties => ({
  display: 'inline-block',
  width: 18,
  height: 0,
  borderTop: `2px ${dashed ? 'dashed' : 'solid'} ${color}`,
  verticalAlign: 'middle',
  marginRight: 4,
});

export const CamStudioDialog: React.FC<CamStudioDialogProps> = ({
  doc,
  uiLang = 'en',
  selectedIds,
  onApplyDoc,
  onDownloadText,
  onRunCommand,
  onZoomWindow,
  onSelectEntities,
  onOpenNesting,
  onClose,
}) => {
  const { tr: __tr } = useUiI18n();
  const tr = (en: string, da: string) => trBi(en, da, uiLang);
  const units = doc.settings.units;
  const toDocUnits = (mm: number) => Number((mm / UNIT_TO_MM[units]).toPrecision(4));
  const initialCam = useMemo(() => getDefaultCamParamsForUnits(units), []); // eslint-disable-line react-hooks/exhaustive-deps
  const presets = useMemo(() => getCamCutterPresets(units), [units]);
  const kerfStep = units === 'm' ? 'any' : units === 'ft' ? '0.0001' : units === 'in' ? '0.001' : units === 'cm' ? '0.005' : '0.05';
  const mem = rememberedSettings;
  // Depths, feeds and widths are only reused for a drawing in the same units
  const memU = mem && mem.docUnits === units ? mem : null;

  // G-code units ALWAYS follow the active drawing: inch drawings → G20 inches, everything else → G21 millimetres
  const camGcodeUnit: 'mm' | 'in' = units === 'in' ? 'in' : 'mm';
  const toolUnitK = camGcodeUnit === 'in' ? 1 / 25.4 : 1;

  const [camToolId, setCamToolId] = useState<string>(
    memU && ROUTER_TOOLS.some((t) => t.id === memU.toolId)
      ? memU.toolId
      : units === 'in' || units === 'ft'
        ? 'em-1-4in'
        : ROUTER_TOOLS[0].id,
  );
  const tool = ROUTER_TOOLS.find((t) => t.id === camToolId) ?? ROUTER_TOOLS[0];
  const [cutter, setCutter] = useState<CutterChoice>(mem?.cutter ?? 'tool');
  const [customKerf, setCustomKerf] = useState(memU?.customKerf ?? initialCam.kerfW);
  const laserKerf = presets.find((p) => p.kind === 'laser')?.width ?? initialCam.kerfW;
  const plasmaKerf = presets.find((p) => p.kind === 'plasma')?.width ?? initialCam.kerfW * 8;
  const kerfW =
    cutter === 'tool' ? toDocUnits(tool.diameterMm) : cutter === 'laser' ? laserKerf : cutter === 'plasma' ? plasmaKerf : customKerf;

  const [camPost, setCamPost] = useState<CamPostProcessor>(mem?.post ?? 'grbl');
  const [camComp, setCamComp] = useState<CamCutterComp>(mem?.comp ?? 'none');
  const [camDrill, setCamDrill] = useState<CamDrillCycle>(mem?.drill ?? 'none');
  const [cutDepth, setCutDepth] = useState(memU?.cutDepth ?? initialCam.cutDepth);
  const [stepDown, setStepDown] = useState(memU?.stepDown ?? Number((tool.stepDownMm * toolUnitK).toFixed(3)));
  const [feedRate, setFeedRate] = useState(memU?.feedRate ?? Math.round(tool.feedRateMmMin * toolUnitK));
  const [spindleRpm, setSpindleRpm] = useState(mem?.spindleRpm ?? tool.spindleRpm);
  const [holdingTabs, setHoldingTabs] = useState(mem?.holdingTabs ?? 2);
  const [includeOpen, setIncludeOpen] = useState(mem?.includeOpen ?? false);
  const [arcs, setArcs] = useState(mem?.arcs ?? true);
  const [camSim, setCamSim] = useState<{ sim: GcodeSimulationResult; key: string; comp: 'G41' | 'G42' | null } | null>(null);
  const [camSimStep, setCamSimStep] = useState(0);
  const [camMsg, setCamMsg] = useState('');
  const mountedRef = useRef(true);
  const compSupported = camPost !== 'grbl' && camPost !== 'marlin';

  useEffect(() => {
    rememberedSettings = {
      toolId: camToolId,
      cutter,
      customKerf,
      post: camPost,
      comp: camComp,
      drill: camDrill,
      cutDepth,
      stepDown,
      feedRate,
      spindleRpm,
      holdingTabs,
      includeOpen,
      arcs,
      docUnits: units,
    };
  });

  // Toolpath preview zoom / pan (viewBox in G-code units, Y flipped); height-based span, width follows the box aspect
  const [view, setView] = useState<{ cx: number; cy: number; span: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<{ x: number; y: number; cx: number; cy: number } | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const [aspect, setAspect] = useState(2.4);

  const cardRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const openerWasKeyboardRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    const active = document.activeElement as HTMLElement | null;
    openerRef.current = active;
    openerWasKeyboardRef.current = Boolean(active?.matches?.(':focus-visible'));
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
      const opener = openerRef.current;
      const restoreToHeaderBtn = Boolean(opener?.closest?.('.cad-header, .cad-ribbon'));
      if (opener && document.contains(opener) && (!restoreToHeaderBtn || openerWasKeyboardRef.current)) {
        opener.focus();
      }
      openerRef.current = null;
      openerWasKeyboardRef.current = false;
      mountedRef.current = false;
    };
  }, []);

  // ---------------------------------------------------------------------------------------------
  // Cut scope: the SAME explicit entity list drives the status line, kerf, simulation and export.
  // ---------------------------------------------------------------------------------------------
  const scopeData = useMemo(() => {
    // Parts come from the contour tree (same set the kerf step and G-code use) — this includes outlines on a
    // LOCKED layer: locking protects a drawing from edits, it does not mean "do not cut".
    const depthMap = getContourDepths(doc);
    // An open polyline whose ends meet IS a closed part (it is in the contour tree) — never cut it a second time as an open path
    const isOpenPath = (e: CadEntity) =>
      isCamPartCandidate(doc, e) &&
      !depthMap.has(e.id) &&
      (e.type === 'line' || e.type === 'arc' || e.type === 'ellipse' || (e.type === 'polyline' && !e.closed) || (e.type === 'spline' && !e.closed));
    const allParts = doc.entities.filter((e) => depthMap.has(e.id)).map((e) => e.id);
    const allOpen = doc.entities.filter(isOpenPath).map((e) => e.id);
    // Selecting a kerf toolpath counts as selecting the outline it was made from
    const kerfInfo = getKerfPaths(doc);
    const partOfKerf = new Map<string, string>();
    for (const [part, k] of kerfInfo) partOfKerf.set(k.kerfId, part);
    const selParts = new Set<string>();
    const selOpen: string[] = [];
    for (const e of doc.entities) {
      if (!selectedIds.has(e.id)) continue;
      if (depthMap.has(e.id)) selParts.add(e.id);
      else if (partOfKerf.has(e.id)) selParts.add(partOfKerf.get(e.id)!);
      else if (isOpenPath(e)) selOpen.push(e.id);
    }
    // A selected part always brings its holes along
    const withHoles = new Set(expandPartsWithHoles(doc, [...selParts]));
    return { allParts, allOpen, kerfInfo, selParts: allParts.filter((id) => withHoles.has(id)), selOpen, addedHoles: withHoles.size - selParts.size };
  }, [doc, selectedIds]);

  // An explicit selection is the scope until the user deliberately switches to "All parts"
  const hasSelection = selectedIds.size > 0;
  const [scopeMode, setScopeMode] = useState<ScopeMode>(hasSelection ? 'selection' : 'all');
  const effectiveMode: ScopeMode = scopeMode === 'selection' && hasSelection ? 'selection' : 'all';
  const partIds = effectiveMode === 'selection' ? scopeData.selParts : scopeData.allParts;
  const openIds = effectiveMode === 'selection' ? scopeData.selOpen : scopeData.allOpen;
  // Selected open paths are cut on purpose; in "All parts" open paths need the explicit opt-in
  const cutOpen = effectiveMode === 'selection' || includeOpen;
  const depths = getContourDepths(doc);
  const holeCount = partIds.filter((id) => (depths.get(id) ?? 0) % 2 === 1).length;
  // A drawn sheet / stock border makes every part inside it a "hole" (cut smaller, no tabs): say so, 1-click fix
  const borders = useMemo(
    () => findLikelySheetBorders(doc, effectiveMode === 'selection' ? partIds : undefined),
    [doc, effectiveMode, partIds],
  );
  const borderInfo = borders.map((id) => {
    const e = doc.entities.find((x) => x.id === id);
    const bb = e ? entityBBox(e, doc) : null;
    const size = bb && isBBoxValid(bb) ? `${Number((bb.maxX - bb.minX).toPrecision(5))} × ${Number((bb.maxY - bb.minY).toPrecision(5))} ${units}` : '';
    const locked = !!e && !!doc.layers.find((l) => l.name === e.layer)?.locked;
    const at = bb && isBBoxValid(bb) ? `${tr('at', 'ved')} ${Number(bb.minX.toPrecision(6))}, ${Number(bb.minY.toPrecision(6))}` : '';
    return { id, size, at, locked, layer: e?.layer ?? '' };
  });
  const movableBorders = borderInfo.filter((b) => !b.locked).map((b) => b.id);
  const firstMovable = borderInfo.find((b) => !b.locked);
  const moveBordersToDefpoints = (ids: string[]) =>
    onApplyDoc(
      (d) => ({ ...moveToDefpoints(d, ids), modifiedAt: new Date().toISOString() }),
      `CNC / CAM: moved ${ids.length} sheet border outline(s) to layer DEFPOINTS — the parts inside are cut as parts again.`,
      undefined,
      (applied) => {
        if (mountedRef.current && applied) setCamMsg(tr(
          `Moved ${ids.length} border outline(s) to layer DEFPOINTS (never cut). The parts inside are now parts.`,
          `${ids.length === 1 ? 'Pladerammen er flyttet' : `${ids.length} pladerammer er flyttet`} til DEFPOINTS. De indre omrids skæres nu som emner.`,
        ));
      },
    );
  const referenceLayers = useMemo(() => referenceLayerOutlines(doc), [doc]);
  const freshKerf = partIds.filter((id) => scopeData.kerfInfo.get(id)?.fresh);
  const staleKerf = partIds.filter((id) => scopeData.kerfInfo.has(id) && !scopeData.kerfInfo.get(id)!.fresh);
  const kerfCount = freshKerf.length;
  const toolDiaDoc = toDocUnits(tool.diameterMm);
  const kerfMode = kerfCount + staleKerf.length > 0;
  // Round holes that ARE the bit size are drilled (G81/G83) when a drill cycle is on — also when step 3 made an
  // exact-fit kerf circle for them. Router only: a laser / plasma file never drills.
  const drillIds = useMemo(() => {
    if (camDrill === 'none' || !(toolDiaDoc > 0)) return [] as string[];
    return partIds.filter((id) => {
      const e = doc.entities.find((x) => x.id === id);
      return (depths.get(id) ?? 0) % 2 === 1 && e?.type === 'circle' && isDrillableDiameter(e.radius * 2 * UNIT_TO_MM[units], tool.diameterMm);
    });
  }, [camDrill, toolDiaDoc, tool.diameterMm, units, partIds, doc, depths]);
  // Outlines that cannot be cut to size because (part of) them is narrower than the cutter — asked from the kerf
  // planner itself (rotated slots, L-shaped cut-outs, notches…), never guessed from a bounding box. With kerf
  // toolpaths the step 3 cutter decides (left out of every export); without them the router bit decides (left out
  // of the G-code only — a laser / plasma file cuts on the line anyway).
  const collapsedNoKerf = useMemo(() => {
    const widths = partIds.filter((id) => scopeData.kerfInfo.has(id)).map((id) => scopeData.kerfInfo.get(id)!.width);
    const widest = kerfMode ? Math.max(...widths) : toolDiaDoc;
    const candidates = partIds.filter((id) => !scopeData.kerfInfo.has(id));
    if (candidates.length === 0 || !(widest > 0)) return [] as string[];
    return planKerfToolpaths(doc, candidates, widest).result.collapsedIds;
  }, [kerfMode, partIds, scopeData, doc, toolDiaDoc]);
  const tooSmall = useMemo(() => {
    const drillSet = new Set(drillIds);
    const skip = collapsedNoKerf.filter((id) => !drillSet.has(id));
    return { drill: drillIds, skip, parts: skip.filter((id) => (depths.get(id) ?? 0) % 2 === 0).length, routerOnly: !kerfMode };
  }, [drillIds, collapsedNoKerf, depths, kerfMode]);
  /** Laser / plasma: in kerf mode, outlines too narrow for the step 3 cutter are left out of the file (a laser cannot drill). */
  const fileSkip = useMemo(() => (kerfMode ? collapsedNoKerf : []), [kerfMode, collapsedNoKerf]);
  const collapsedSet = new Set(collapsedNoKerf);
  const drillSet = new Set(drillIds);
  // In kerf mode every other outline must have a toolpath; for the G-code a drilled hole needs none
  const noKerfFile = kerfMode ? partIds.filter((id) => !scopeData.kerfInfo.has(id) && !collapsedSet.has(id)) : [];
  const noKerf = noKerfFile.filter((id) => !drillSet.has(id));
  const hiddenKerf = doc.entities.filter((e) => e.camKerf && e.layer.toUpperCase() === CAM_KERF_LAYER && !isEntityVisible(e, doc)).length;
  // Kerf toolpaths that run closer than the cutter radius to another outline would cut into that neighbour
  const interference = useMemo(() => findCutterInterference(doc, freshKerf), [doc, freshKerf.join(',')]); // eslint-disable-line react-hooks/exhaustive-deps
  const interferenceMsg =
    interference.length > 0
      ? tr(
          `${interference.length} outlines are closer than the cutter to a neighbour — the cutter would cut into them. Move the parts at least one cutter width apart (e.g. nest them with that spacing).`,
          `Fræseren rammer et naboemne ved ${interference.length} omrids. Flyt emnerne mindst én fræserbredde fra hinanden.`,
        )
      : null;
  const staleMsg = staleKerf.length > 0 ? tr(
    `${staleKerf.length} kerf toolpath(s) are out of date (the outline changed after step 3, e.g. dog-bones added). Apply step 3 again.`,
    `Omridset er ændret for ${staleKerf.length} kompenserede baner. Beregn banerne igen i trin 3.`,
  ) : null;
  const missingMsg = (n: number) => tr(
    `${n} outline(s) have no kerf toolpath while the others do (the scope changed after step 3). Apply step 3 again.`,
    `Der mangler kompenserede baner til ${n} omrids. Beregn banerne igen i trin 3.`,
  );
  /** Why the job cannot be cut as shown (null = OK): router G-code … */
  const kerfBlocker = staleMsg ?? (noKerf.length > 0 ? missingMsg(noKerf.length) : null) ?? interferenceMsg;
  /** … and the laser / plasma file (it cannot drill, so drilled holes need a toolpath too). */
  const fileKerfBlocker = staleMsg ?? (noKerfFile.length > 0 ? missingMsg(noKerfFile.length) : null) ?? interferenceMsg;
  const onLineCount = partIds.filter((id) => !scopeData.kerfInfo.get(id)?.fresh && !drillSet.has(id) && !tooSmall.skip.includes(id)).length;
  /** Router without kerf toolpaths and without G41/G42: the bit runs ON the outline, so parts come out undersized. */
  const onTheLine = kerfCount === 0 && !kerfMode && (camComp === 'none' || !compSupported) && onLineCount > 0;
  const onTheLineMsg = tr(
    `cut ON the line: parts come out ${toolDiaDoc} ${units} smaller and holes ${toolDiaDoc} ${units} bigger — apply step 3 for the Ø${toolDiaDoc} ${units} bit first for true-size parts`,
    `Skæring på linjen gør emnerne ${toolDiaDoc} ${units} mindre og hullerne ${toolDiaDoc} ${units} større. Beregn baner i trin 3 for fræser Ø${toolDiaDoc} ${units} for at bevare målene`,
  );
  const kerfWidthsInScope = freshKerf.map((id) => scopeData.kerfInfo.get(id)!.width);
  const fmtW = (ws: number[]) => [...new Set(ws.map((w) => Number(w.toPrecision(4))))].join(' / ');
  /** Router G-code: kerf toolpaths must be made for exactly the bit that cuts them, and never offset twice by G41/G42. */
  const kerfWidthWrong = kerfWidthsInScope.some((w) => Math.abs(w - toolDiaDoc) > Math.max(toolDiaDoc * 0.01, 1e-6));
  const gcodeBlocker =
    kerfWidthWrong
      ? tr(
          `The kerf toolpaths were made for a ${fmtW(kerfWidthsInScope)} ${units} cutter, but the step 4 bit is Ø${toolDiaDoc} ${units} — the parts would come out the wrong size.`,
          `Banerne er beregnet til Ø${fmtW(kerfWidthsInScope)} ${units}. Fræseren i trin 4 er Ø${toolDiaDoc} ${units}, så emnerne ville få forkerte mål.`,
        )
      : camComp !== 'none' && compSupported && kerfCount > 0
        ? tr(
            `Radius compensation ${camComp} would offset the kerf toolpaths a second time. Set Radius compensation to None (Advanced), or delete the kerf toolpaths.`,
            `Radiuskompensation med ${camComp} ville forskyde banerne igen. Slå radiuskompensation fra under Avanceret, eller slet de kompenserede baner.`,
          )
        : null;
  /** Laser / plasma file: every toolpath must be made for the step 3 cutter. */
  const fileBlocker = kerfWidthsInScope.some((w) => Math.abs(w - kerfW) > Math.max(kerfW * 0.01, 1e-9))
    ? tr(
        `The kerf toolpaths were made for a ${fmtW(kerfWidthsInScope)} ${units} kerf, but the step 3 cutter is ${kerfW} ${units}.`,
        `Banerne er beregnet til en snitbredde på ${fmtW(kerfWidthsInScope)} ${units}. Snitbredden i trin 3 er ${kerfW} ${units}.`,
      )
    : null;
  const pointIds = useMemo(
    () =>
      camDrill === 'none'
        ? []
        : doc.entities
            .filter((e) => e.type === 'point' && isCamPartCandidate(doc, e) && (effectiveMode === 'all' || selectedIds.has(e.id)))
            .map((e) => e.id),
    [doc, camDrill, effectiveMode, selectedIds],
  );
  const fileCutIds = useMemo(
    () => [
      ...partIds
        .filter((id) => !fileSkip.includes(id))
        .map((id) => (scopeData.kerfInfo.get(id)?.fresh ? scopeData.kerfInfo.get(id)!.kerfId : id)),
      ...(cutOpen ? openIds : []),
    ],
    [partIds, scopeData, cutOpen, openIds, fileSkip],
  );
  const cutIds = useMemo(
    () => [
      ...partIds
        .filter((id) => !tooSmall.skip.includes(id))
        .map((id) => (drillSet.has(id) ? id : scopeData.kerfInfo.get(id)?.fresh ? scopeData.kerfInfo.get(id)!.kerfId : id)),
      ...(cutOpen ? openIds : []),
      ...pointIds,
    ],
    [partIds, scopeData, cutOpen, openIds, pointIds, tooSmall, drillIds], // eslint-disable-line react-hooks/exhaustive-deps
  );
  // Part / hole classification of the WHOLE drawing travels with the job, so a hole cut on its own is still a hole
  const depthById = useMemo(() => {
    const m = new Map<string, number>();
    for (const id of partIds) {
      const d = depths.get(id) ?? 0;
      m.set(id, d);
      const k = scopeData.kerfInfo.get(id);
      if (k) m.set(k.kerfId, d);
    }
    return m;
  }, [partIds, depths, scopeData]);

  const zoomTo = (ids: readonly string[]) => {
    if (!onZoomWindow) return;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const id of ids) {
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
    const pad = Math.max(maxX - minX, maxY - minY, 1e-6) * 0.08;
    onZoomWindow(pt(minX - pad, minY - pad), pt(maxX + pad, maxY + pad));
  };
  /** Close the Studio, select these outlines and zoom to them (e.g. parts the cutter would cut into). */
  const showOnCanvas = (ids: readonly string[]) => {
    onClose();
    onSelectEntities?.(ids);
    zoomTo(ids);
  };

  const runCanvasCommand = (cmd: string) => {
    onClose();
    // Same scope as the Studio: the selection, or the whole drawing when "All parts" is chosen
    // (Dog-bones get the resolved parts incl. their holes; the doctor / cut list also see selected loose lines)
    onRunCommand(
      cmd,
      effectiveMode === 'selection'
        ? cmd === 'DOGBONE'
          ? [...partIds, ...scopeData.selOpen]
          : [...new Set([...selectedIds, ...partIds])]
        : cmd === 'DOGBONE'
          ? [...partIds]
          : [],
    );
  };

  const gcodeOptions = () => ({
    cutDepth,
    stepDown,
    feedRate,
    spindleRpm,
    holdingTabs,
    units: camGcodeUnit,
    postProcessor: camPost,
    toolNumber: tool.toolNumber,
    toolDiameter: camGcodeUnit === 'in' ? tool.diameterMm / 25.4 : tool.diameterMm,
    plungeRate: Math.round(tool.plungeRateMmMin * toolUnitK),
    cutterComp: camComp,
    drillCycle: camDrill,
    arcs,
    depthById,
  });
  const jobKey = JSON.stringify([cutIds, { ...gcodeOptions(), depthById: [...depthById] }, doc.modifiedAt ?? '', doc.entities.length]);
  const previewRef = useRef<HTMLDivElement>(null);
  const revealResult = () => requestAnimationFrame(() => previewRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
  const simStale = Boolean(camSim && camSim.key !== jobKey);
  const cutDepthInputRef = useRef<HTMLInputElement>(null);
  const cutDepthError = Number.isFinite(cutDepth) && cutDepth > 0
    ? ''
    : tr('Enter a cut depth greater than 0.', 'Indtast en skæredybde større end 0.');
  const validateCutDepth = () => {
    if (!cutDepthError) return true;
    setCamSim(null);
    setCamMsg('');
    cutDepthInputRef.current?.focus();
    return false;
  };

  const compensationNote = (comp: 'G41' | 'G42') => tr(
    `The preview shows the programmed contour before ${comp}. The CNC controller calculates the cutter-centre path using its tool table. Check the diameter there before cutting.`,
    `Forhåndsvisningen viser det programmerede omrids før ${comp}. CNC-styringen beregner fræserens centerbane ud fra sin værktøjstabel. Kontrollér diameteren dér før skæring.`,
  );
  const runSimulation = (gcode: string) => {
    const sim = simulateGcodeToolpath(gcode);
    const comp = gcode.match(/^(G41|G42)\b/m)?.[1];
    setCamSim({ sim, key: jobKey, comp: comp === 'G41' || comp === 'G42' ? comp : null });
    setCamSimStep(sim.segments.length);
    setView(null);
    return sim;
  };

  const selectedDrillPoints = doc.entities.filter((e) => e.type === 'point' && selectedIds.has(e.id) && isCamPartCandidate(doc, e)).length;
  const holeLabel = (n: number) => tr(n === 1 ? 'hole' : 'holes', n === 1 ? 'hul' : 'huller');
  const openPathLabel = (n: number) => tr(n === 1 ? 'open path' : 'open paths', n === 1 ? 'åben bane' : 'åbne baner');
  const chooseDrillCycle = tr(
    `The selection holds ${selectedDrillPoints} drill point(s): choose a Drill cycle (G81 / G83) in step 4 to drill them.`,
    `Der er valgt ${selectedDrillPoints} borepunkter. Vælg en borecyklus (G81 eller G83) i trin 4.`,
  );
  const nothingToCut = () =>
    effectiveMode === 'selection' && selectedDrillPoints > 0 && camDrill === 'none'
      ? chooseDrillCycle
      : effectiveMode === 'selection'
      ? tr('The selection has nothing to cut. Select part outlines or open paths, or choose "All parts in the drawing".', 'Markeringen indeholder ingen skærebaner. Markér emneomrids eller åbne baner, eller vælg Alle emner i tegningen.')
      : tr('Nothing to cut: draw closed part outlines (open paths need "Also cut open paths").', 'Ingen skærebaner. Tegn lukkede emneomrids, eller vælg at medtage åbne baner.');

  const simulate = () => {
    if (!validateCutDepth()) return;
    if (cutIds.length === 0) {
      setCamSim(null);
      setCamMsg(nothingToCut());
      return;
    }
    if (kerfBlocker || gcodeBlocker) {
      setCamSim(null);
      setCamMsg(`${tr('Not simulated', 'Simulering stoppet')}. ${kerfBlocker ?? gcodeBlocker}`);
      return;
    }
    const res = exportDocumentToGcode(doc, cutIds, gcodeOptions());
    if (res.error) {
      setCamSim(null);
      setCamMsg(`${tr('Simulation blocked', 'Simulering stoppet')}. ${res.error}`);
      return;
    }
    const sim = runSimulation(res.gcode);
    setCamMsg(
      tr(
        `Simulated ${formatToolpathCount(res.pathCount, res.passCount)}: cut ${sim.totalCutDistance.toFixed(0)} ${sim.units}, rapid moves ${sim.totalRapidDistance.toFixed(0)} ${sim.units}.${onTheLine ? ` ⚠ Parts are ${onTheLineMsg}.` : ''}`,
        `Simuleret ${res.pathCount} ${res.pathCount === 1 ? 'bane' : 'baner'} i ${res.passCount} gennemløb. Snit ${sim.totalCutDistance.toFixed(0)} ${sim.units}, hurtige bevægelser ${sim.totalRapidDistance.toFixed(0)} ${sim.units}.${onTheLine ? ` ⚠ ${onTheLineMsg}.` : ''}`,
      ),
    );
    revealResult();
  };

  const exportGcode = () => {
    if (!validateCutDepth()) return;
    if (cutIds.length === 0) {
      setCamMsg(nothingToCut());
      return;
    }
    if (kerfBlocker || gcodeBlocker) {
      setCamMsg(tr(`G-code export blocked: ${kerfBlocker ?? gcodeBlocker}`, `Eksport af G-kode stoppet. ${kerfBlocker ?? gcodeBlocker}`));
      return;
    }
    const res = exportDocumentToGcode(doc, cutIds, gcodeOptions());
    if (res.error) {
      setCamMsg(tr(`G-code export blocked: ${res.error}`, `Eksport af G-kode stoppet. ${res.error}`));
      return;
    }
    onDownloadText(`${doc.name.replace(/\W+/g, '_')}.nc`, res.gcode, 'text/plain');
    // Simulate the exported program using the same interpreter as the Simulate button.
    runSimulation(res.gcode);
    const arcCount = (res.gcode.match(/^G[23] /gm) ?? []).length;
    const format = camGcodeUnit === 'in' ? tr('G20 inch', 'G20 tommer') : 'G21 mm';
    const parts = [
      tr(
        `Exported ${camPost.toUpperCase()} G-code (${format}): ${formatToolpathCount(res.pathCount, res.passCount)}`,
        `${camPost.toUpperCase()} G-kode eksporteret (${format}) med ${res.pathCount} ${res.pathCount === 1 ? 'bane' : 'baner'} i ${res.passCount} gennemløb`,
      ) + (arcCount > 0 ? tr(`, ${arcCount} G2/G3 arc move(s).`, ` og ${arcCount} ${arcCount === 1 ? 'G2/G3-bue' : 'G2/G3-buer'}.`) : '.'),
    ];
    if (tooSmall.skip.length > 0) parts.push(tr(
      `${tooSmall.skip.length} outline(s) narrower than the cutter are NOT in the file.`,
      `${tooSmall.skip.length} omrids er smallere end fræseren og er udeladt.`,
    ));
    if (tooSmall.drill.length > 0) parts.push(tr(
      `${tooSmall.drill.length} round hole(s) the bit size (±0.5 %) are drilled (${camDrill}).`,
      `Runde huller med borets diameter (±0,5 %) bores med ${camDrill}. Antal huller: ${tooSmall.drill.length}.`,
    ));
    if (onTheLine) parts.push(tr(`⚠ Parts are ${onTheLineMsg}.`, `⚠ ${onTheLineMsg}.`));
    parts.push(tr('Dry-run the exported program above the sheet before the first real cut.', 'Prøvekør det eksporterede program over pladen før første snit.'));
    setCamMsg(parts.join(' '));
    revealResult();
  };

  /** Laser / plasma: export exactly the cut scope (kerf toolpaths where present) as DXF or SVG for the cutter's software. */
  const exportCutFile = (kind: 'dxf' | 'svg') => {
    const ids = new Set(fileCutIds);
    if (ids.size === 0) {
      setCamMsg(nothingToCut());
      return;
    }
    if (fileKerfBlocker || fileBlocker) {
      setCamMsg(tr(`Export blocked: ${fileKerfBlocker ?? fileBlocker}`, `Eksport stoppet. ${fileKerfBlocker ?? fileBlocker}`));
      return;
    }
    // Only the cut paths: no paper-space layouts (title blocks, viewports) in a laser / plasma file
    const cutDoc: CadDocument = {
      ...doc,
      entities: doc.entities.filter((e) => ids.has(e.id)),
      layouts: doc.layouts.map((l) => ({ ...l, paperEntities: [], viewports: [] })),
      activeSpace: 'model',
    };
    const base = `${doc.name.replace(/\W+/g, '_')}_cut`;
    if (kind === 'dxf') onDownloadText(`${base}.dxf`, writeDxf(cutDoc), 'application/dxf');
    else
      onDownloadText(
        `${base}.svg`,
        // curves within 0.002 mm (the SVG exporter alone flattens big arcs by more than a laser kerf)
        exportDocumentToSvg({ ...cutDoc, entities: densifyCurvesForCutFile(doc, cutDoc.entities) }, { theme: 'light', background: false, minCoordinateDecimals: 8 }),
        'image/svg+xml',
      );
    setCamMsg(tr(
      `Exported ${ids.size} cut path(s) as ${kind.toUpperCase()}${kerfCount > 0 ? ' (kerf-compensated toolpaths)' : ' (on the line — apply step 3 first for a true-size cut)'} in ${units}${
        fileSkip.length > 0 ? `; ${fileSkip.length} outline(s) narrower than the cutter are NOT in the file` : ''
      }. Load it in your laser / plasma software.`,
      `Eksporterede ${ids.size} ${ids.size === 1 ? 'skærebane' : 'skærebaner'} som ${kind.toUpperCase()} i ${units} ${kerfCount > 0 ? 'med snitkompensation' : 'langs omridset. Brug trin 3 for at bevare emnernes mål'}.${
        fileSkip.length > 0 ? ` ${fileSkip.length} omrids er smallere end værktøjet og er udeladt.` : ''
      } Åbn filen i styringen til laser eller plasma.`,
    ));
  };

  const applyKerf = (width: number = kerfW) => {
    if (!(width > 0)) {
      setCamMsg(tr('Enter a kerf width greater than 0.', 'Indtast en snitbredde større end 0.'));
      return;
    }
    if (partIds.length === 0) {
      setCamMsg(tr('No closed part outlines to offset — run step 1 first.', 'Ingen lukkede emneomrids at kompensere. Kør trin 1 først.'));
      return;
    }
    const plan = planKerfToolpaths(doc, partIds, width);
    const res = plan.result;
    if (!kerfPlanChangesDoc(plan)) {
      setCamMsg(
        res.collapsedIds.length > 0
          ? tr(
              `No toolpaths made: ${res.collapsedIds.length} outline(s) are narrower than the ${width} ${units} cutter. Use a smaller cutter, or widen them.`,
              `${res.collapsedIds.length} omrids er smallere end værktøjet på ${width} ${units}. Brug et mindre værktøj, eller gør omridsene bredere.`,
            )
          : tr('No closed outlines in scope.', 'Ingen lukkede omrids i det valgte område.'),
      );
      return;
    }
    const exactNote =
      plan.exactFitIds.length > 0 ? tr(
        ` ${plan.exactFitIds.length} outline(s) with a slot, notch or hole exactly the cutter width are cut as an exact fit.`,
        ` ${plan.exactFitIds.length} omrids har en åbning med samme bredde som værktøjet og skæres med præcis pasning.`,
      ) : '';
    const smallNote =
      res.collapsedIds.length > 0
        ? tr(` ${res.collapsedIds.length} outline(s) are narrower than the cutter and get no toolpath — they are left out of the cut. Use a smaller cutter for them${
            camDrill === 'none' ? '' : ' (round holes the bit size, ±0.5 %, are drilled)'
          }.`,
          ` ${res.collapsedIds.length} omrids er udeladt, fordi værktøjet er for bredt. Brug et mindre værktøj${camDrill === 'none' ? '' : '. Runde huller med borets diameter (±0,5 %) bores'}.`,
        )
        : '';
    const roundNote =
      res.roundedIds.length > 0
        ? tr(
            ` ${res.roundedIds.length} outline(s) have an inside corner, step or curve the cutter cannot follow exactly — it comes out at the cutter radius (DOGBONE for square inside corners).`,
            ` Værktøjets radius afrunder hjørner eller kurver i ${res.roundedIds.length} omrids. Brug Fræsehjørner til indvendige hjørner, hvor et firkantet stykke skal passe.`,
          )
        : '';
    onApplyDoc(
      (d) => ({ ...applyKerfToolpathPlan(d, plan), modifiedAt: new Date().toISOString() }),
      `KERFCOMP: ${res.outerCompensated} outer + ${res.innerCompensated} hole toolpath(s) offset by ±${(width / 2).toFixed(3)} ${units} on layer ${CAM_KERF_LAYER}.`,
      undefined,
      (applied) => {
        if (!mountedRef.current) return;
        setCamMsg(
          applied
            ? res.createdEntities.length === 0
              ? tr(
                  `Removed ${plan.replacedKerfIds.length} earlier kerf path(s) — no outline in scope fits the ${width} ${units} cutter.`,
                  `Fjernede ${plan.replacedKerfIds.length} tidligere baner. Ingen omrids passer til værktøjet på ${width} ${units}.`,
                ) + smallNote
              : tr(`Kerf toolpaths ready on layer ${CAM_KERF_LAYER}: ${res.outerCompensated} outer and ${res.innerCompensated} hole(s)${
                  plan.replacedKerfIds.length > 0 ? `, ${plan.replacedKerfIds.length} earlier path(s) replaced` : ''
                }. Step 4 now cuts these paths.`,
                `Trin 4 bruger banerne på laget ${CAM_KERF_LAYER}, ${res.outerCompensated} yderbaner og ${res.innerCompensated} hulbaner${plan.replacedKerfIds.length > 0 ? `. Erstatter ${plan.replacedKerfIds.length} tidligere baner` : ''}.`,
              ) + exactNote + roundNote + smallNote
            : tr('Kerf offset blocked (active TRACE protection or drawing unchanged).', 'Snitkompensation stoppet. Tegningen er uændret, eller TRACE beskytter den.'),
        );
      },
    );
  };

  const fitView = (sim: GcodeSimulationResult) => {
    const spanX = Math.max(1e-3, sim.bbox.maxX - sim.bbox.minX);
    const spanY = Math.max(1e-3, sim.bbox.maxY - sim.bbox.minY);
    return { cx: (sim.bbox.minX + sim.bbox.maxX) / 2, cy: (sim.bbox.minY + sim.bbox.maxY) / 2, span: Math.max(spanY, spanX / aspect) * 1.12 };
  };
  const curView = camSim ? (view ?? fitView(camSim.sim)) : null;
  const camSimRef = useRef(camSim);
  camSimRef.current = camSim;
  const aspectRef = useRef(aspect);
  aspectRef.current = aspect;
  const zoomBy = (factor: number) => {
    const s = camSimRef.current;
    if (!s) return;
    setView((v) => {
      const spanX = Math.max(1e-3, s.sim.bbox.maxX - s.sim.bbox.minX);
      const spanY = Math.max(1e-3, s.sim.bbox.maxY - s.sim.bbox.minY);
      const base = v ?? {
        cx: (s.sim.bbox.minX + s.sim.bbox.maxX) / 2,
        cy: (s.sim.bbox.minY + s.sim.bbox.maxY) / 2,
        span: Math.max(spanY, spanX / aspectRef.current) * 1.12,
      };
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
  useLayoutEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    const measure = () => {
      if (el.clientWidth > 0 && el.clientHeight > 0) setAspect(el.clientWidth / el.clientHeight);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [camSim]);

  const resetToolDefaults = (toolId: string) => {
    const next = ROUTER_TOOLS.find((t) => t.id === toolId);
    if (!next) return;
    setStepDown(Number((next.stepDownMm * toolUnitK).toFixed(3)));
    setFeedRate(Math.round(next.feedRateMmMin * toolUnitK));
    setSpindleRpm(next.spindleRpm);
  };

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div
        ref={cardRef}
        className="modal-card cam-studio"
        role="dialog"
        aria-modal="true"
        aria-labelledby="cam-studio-title"
        tabIndex={-1}
        style={{ width: 980, maxWidth: '96vw', maxHeight: '92vh', boxSizing: 'border-box' }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div style={{ minWidth: 0 }}>
            <h3 id="cam-studio-title" style={{ margin: 0 }}>{tr('CNC / CAM Studio', 'CNC/CAM-studie')}</h3>
            <span style={{ fontSize: 11.5, color: 'var(--text-dim)' }}>
              {tr('Prepare parts for a CNC router, laser or plasma cutter. Work through the steps in order; G-code (step 4) is for routers.',
                'Klargør emner til CNC-fræser, laser eller plasma. Følg trinnene i rækkefølge. G-kode i trin 4 er til fræsere.')}
            </span>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label={tr('Close dialog', 'Luk dialog')} title={tr('Close (Esc) — your settings are kept', 'Luk med Esc. Indstillingerne gemmes.')}>✕</button>
        </div>

        <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div
            data-testid="cam-scope-status"
            role="status"
            style={{ fontSize: 12, padding: '8px 10px', borderRadius: 6, border: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 6, color: 'var(--text-main)' }}
          >
            <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', alignItems: 'center' }}>
              <strong>{tr('Cut:', 'Skær:')}</strong>
              <label className="check-inline" style={{ display: 'inline-flex', flexDirection: 'row', gap: 4, fontSize: 12, color: 'var(--text-main)' }}>
                <input
                  type="radio"
                  name="cam-scope"
                  data-testid="cam-scope-selection"
                  checked={effectiveMode === 'selection'}
                  disabled={!hasSelection}
                  onChange={() => setScopeMode('selection')}
                />
                {tr('Selection', 'Markering')} ({scopeData.selParts.length} {tr('outline(s)', 'omrids')}{scopeData.selOpen.length > 0 ? `, ${scopeData.selOpen.length} ${openPathLabel(scopeData.selOpen.length)}` : ''})
              </label>
              <label className="check-inline" style={{ display: 'inline-flex', flexDirection: 'row', gap: 4, fontSize: 12, color: 'var(--text-main)' }}>
                <input type="radio" name="cam-scope" data-testid="cam-scope-all" checked={effectiveMode === 'all'} onChange={() => setScopeMode('all')} />
                {tr('All parts in the drawing', 'Alle emner i tegningen')} ({scopeData.allParts.length})
              </label>
            </div>
            <div>
              {effectiveMode === 'selection' && partIds.length === 0 && openIds.length === 0 && pointIds.length === 0 && (
                <>
                  {selectedDrillPoints > 0
                    ? chooseDrillCycle
                    : tr('The selection contains nothing that can be cut — select part outlines, or choose "All parts in the drawing". ', 'Markeringen indeholder ingen skærebaner. Markér emneomrids, eller vælg Alle emner i tegningen. ')}
                </>
              )}
              {effectiveMode === 'selection' && partIds.length === 0 && openIds.length === 0 && pointIds.length > 0 && (
                <>{tr(`The selection holds ${pointIds.length} drill point(s) — they are drilled with the ${camDrill} cycle. `, `De markerede borepunkter (${pointIds.length}) bores med ${camDrill}. `)}</>
              )}
              {effectiveMode === 'selection' && scopeData.addedHoles > 0 && <>{tr(
                `The ${scopeData.addedHoles} ${holeLabel(scopeData.addedHoles)} inside the selected parts ${scopeData.addedHoles === 1 ? 'is' : 'are'} included. `,
                `Valgte emner omfatter også ${scopeData.addedHoles} ${holeLabel(scopeData.addedHoles)}. `,
              )}</>}
              <strong>{partIds.length - holeCount}</strong> {tr('part outline(s)', 'emneomrids')}{holeCount > 0 ? <> + <strong>{holeCount}</strong> {holeLabel(holeCount)}</> : null}
              {kerfCount > 0 ? (
                <>
                  {' '}· <strong>{kerfCount}</strong> {tr('cut on their kerf toolpath (layer', 'skæres langs kompenserede baner (lag')} {CAM_KERF_LAYER})
                  {onLineCount > 0 ? <>, {onLineCount} {tr('on the line', 'på linjen')}</> : null}
                </>
              ) : staleKerf.length === 0 && !kerfMode ? (
                <> · {tr('cut on the line (no kerf toolpaths yet — step 3)', 'skæres på linjen (lav kompenserede baner i trin 3)')}</>
              ) : null}
              .
              {borders.length > 0 && (
                <span data-testid="cam-border-warning" style={{ color: 'var(--amber)' }}>
                  {' '}
                  <strong>
                    ⚠ {tr(
                      `${borderInfo.length === 1 ? `The outline ${borderInfo[0].size} encloses` : `${borderInfo.length} outlines (${borderInfo.map((b) => b.size).join(', ')}) enclose`} your parts, so they are cut as holes (smaller, no holding tabs). If ${borderInfo.length === 1 ? 'it is a sheet border' : 'they are sheet borders'} — not a part with openings such as a face frame — move ${borderInfo.length === 1 ? 'it' : 'them'} out of the cut:`,
                      `Emnerne ligger inden for ${borderInfo.length === 1 ? `omridset ${borderInfo[0].size}` : `omridsene (${borderInfo.map((b) => b.size).join(', ')})`} og skæres derfor som huller, med mindre mål og uden holdetappe. Flyt eventuelle pladerammer ud af skærejobbet.`,
                    )}
                  </strong>{' '}
                  {movableBorders.length > 1 &&
                    borderInfo.map((b, i) =>
                      b.locked ? null : (
                        <button key={b.id} type="button" className="mini-btn" data-testid={`cam-border-move-${i}`} onClick={() => moveBordersToDefpoints([b.id])}>
                          {tr('Move', 'Flyt')} {b.size} {b.at}
                        </button>
                      ),
                    )}{' '}
                  {movableBorders.length > 0 && (
                    <button type="button" className="mini-btn" data-testid="cam-border-to-defpoints" onClick={() => moveBordersToDefpoints(movableBorders)}>
                      {movableBorders.length === 1
                        ? borderInfo.length === 1
                          ? tr('Move border to DEFPOINTS (never cut)', 'Flyt rammen til DEFPOINTS (skæres aldrig)')
                          : tr(`Move ${firstMovable!.size} ${firstMovable!.at} to DEFPOINTS (never cut)`, `Flyt ${firstMovable!.size} ${firstMovable!.at} til DEFPOINTS (skæres aldrig)`)
                        : tr(`Move all ${movableBorders.length} to DEFPOINTS (never cut)`, `Flyt alle ${movableBorders.length} til DEFPOINTS (skæres aldrig)`)}
                    </button>
                  )}
                  {borderInfo.some((b) => b.locked) && (
                    <> {tr('Unlock the layer to move the border', 'Lås laget op for at flytte rammen')} ({[...new Set(borderInfo.filter((b) => b.locked).map((b) => b.layer))].join(', ')}).</>
                  )}
                </span>
              )}
              {referenceLayers.length > 0 && (
                <span data-testid="cam-reference-layers">
                  {' '}
                  ({referenceLayers.map((r) => tr(`${r.count} closed outline${r.count === 1 ? '' : 's'} on layer ${r.layer}`, `${r.count} lukkede omrids på laget ${r.layer}`)).join(', ')}. {tr('Reference geometry is never cut.', 'Referencegeometri skæres ikke.')})
                </span>
              )}
              {kerfBlocker && (
                <strong data-testid="cam-kerf-blocker" style={{ color: 'var(--amber)' }}>
                  {' '}
                  {kerfBlocker}
                </strong>
              )}
              {interference.length > 0 && onSelectEntities && (
                <>
                  {' '}
                  <button type="button" className="mini-btn" data-testid="cam-show-interference" onClick={() => showOnCanvas(interference)}>
                    {tr('Show the clashing parts on the canvas', 'Vis emner, der støder sammen, på tegningen')}
                  </button>
                </>
              )}
              {tooSmall.drill.length > 0 && <> {tr(
                `${tooSmall.drill.length} round hole(s) the bit size (±0.5 %) are drilled (${camDrill}).`,
                `${tooSmall.drill.length} ${holeLabel(tooSmall.drill.length)} med borets diameter (±0,5 %) bores med ${camDrill}.`,
              )}</>}
              {tooSmall.skip.length > 0 && (
                <strong data-testid="cam-small-holes" style={{ color: 'var(--amber)' }}>
                  {' '}
                  {tr(
                    `${tooSmall.skip.length - tooSmall.parts > 0 ? `${tooSmall.skip.length - tooSmall.parts} hole(s)/slot(s)` : ''}${tooSmall.parts > 0 ? `${tooSmall.skip.length - tooSmall.parts > 0 ? ' and ' : ''}${tooSmall.parts} part(s) with a narrow notch` : ''} are narrower than ${tooSmall.routerOnly
                      ? `the Ø${toolDiaDoc} ${units} router bit and are left out of the G-code (a laser / plasma file still includes them)`
                      : 'the cutter and are NOT cut'} — use a smaller bit, or widen them in the drawing.`,
                    `${tooSmall.skip.length} omrids har en åbning eller udskæring, der er for smal til værktøjet. ${tooSmall.routerOnly
                      ? 'De udelades fra G-koden og medtages i laser- eller plasmafilen.'
                      : 'De udelades fra skærejobbet.'} Brug et mindre værktøj, eller gør åbningerne bredere på tegningen.`,
                  )}
                </strong>
              )}
              {hiddenKerf > 0 && <> {tr(
                `${hiddenKerf} kerf toolpath(s) are on a hidden ${CAM_KERF_LAYER} layer and are ignored — show the layer to use them.`,
                `${hiddenKerf} kompenserede baner er skjult på laget ${CAM_KERF_LAYER}. Vis laget for at bruge dem.`,
              )}</>}
              {openIds.length > 0 && (
                <>
                  {' '}
                  <strong>{openIds.length} {openPathLabel(openIds.length)}</strong> {cutOpen
                    ? tr('will be cut on the line (no kerf, no tabs) — close part outlines in step 1.', 'skæres på linjen uden kompensation eller holdetappe. Luk emneomrids i trin 1.')
                    : tr(`${openIds.length === 1 ? 'is' : 'are'} not cut — close part outlines in step 1, or tick "Also cut open paths" in step 4 to engrave/score them.`, 'springes over. Luk emneomrids i trin 1, eller medtag åbne baner i trin 4 for at gravere eller ridse.')}
                </>
              )}
            </div>
          </div>

          <div className="cam-step-strip" data-testid="cam-step-strip" aria-label={tr('CNC workflow steps', 'CNC-arbejdsgang')}>
            <span className={`cam-step-pill ${openIds.length > 0 ? 'warn' : 'ready'}`}>
              1 · {tr('Clean', 'Reparér')} {openIds.length > 0 ? `(${openIds.length} ${tr('open', 'åbne')})` : '✓'}
            </span>
            <span className="cam-step-arrow" aria-hidden="true">→</span>
            <span className="cam-step-pill">
              2 · {tr('Dog-bones', 'Fræsehjørner')}
            </span>
            <span className="cam-step-arrow" aria-hidden="true">→</span>
            <span className={`cam-step-pill ${kerfCount > 0 ? 'ready' : ''}`}>
              3 · {tr('Kerf', 'Snitkomp.')} {kerfCount > 0 ? `(${kerfCount} ✓)` : ''}
            </span>
            <span className="cam-step-arrow" aria-hidden="true">→</span>
            <span className={`cam-step-pill ${partIds.length > 0 ? 'ready' : ''}`}>
              4 · {tr('G-code', 'G-kode')} ({partIds.length - holeCount})
            </span>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(290px, 1fr))', gap: 10 }}>
            <section style={stepCard} aria-labelledby="cam-step-1">
              <h4 id="cam-step-1" style={stepHead}><span style={stepNum}>1</span>{tr('Clean geometry', 'Reparér geometri')}</h4>
              <p style={hint}>
                {tr('Joins loose lines into closed outlines, closes tiny gaps and removes duplicate and zero-length lines, so every part is one closed outline. You see a preview and confirm before anything changes.',
                  'Samler løse linjer til lukkede omrids, lukker små gab og fjerner dubletter og linjer med længde nul. Se og godkend ændringerne, før de anvendes.')}
              </p>
              <div style={btnRow}>
                <button type="button" data-autofocus className="mini-btn" data-testid="cam-run-geomdoctor" onClick={() => runCanvasCommand('GEOMDOCTOR')}>
                  {tr('Run Geometry Doctor…', 'Reparér geometri…')}
                </button>
              </div>
            </section>

            <section style={stepCard} aria-labelledby="cam-step-2">
              <h4 id="cam-step-2" style={stepHead}>
                <span style={stepNum}>2</span>{tr('Dog-bone corners', 'Fræsehjørner')} <span style={{ fontWeight: 400, fontSize: 11, color: 'var(--text-dim)' }}>{tr('(router only)', '(kun fræser)')}</span>
              </h4>
              <p style={hint}>
                {tr('A round bit cannot cut sharp inside corners. Dog-bones add a small round relief so square tabs and slots fit. Do this before the kerf step. Skip it for laser and plasma.',
                  'En rund fræser kan ikke skære skarpe indvendige hjørner. Fræs en lille rund frigang, så firkantede tappe passer. Gør det før snitkompensation. Spring trinnet over ved laser og plasma.')}
              </p>
              <div style={btnRow}>
                <button type="button" className="mini-btn" data-testid="cam-run-dogbone" onClick={() => runCanvasCommand('DOGBONE')}>
                  {tr('Add Dog-bones…', 'Tilføj fræsehjørner…')}
                </button>
              </div>
            </section>

            <section style={stepCard} aria-labelledby="cam-step-3">
              <h4 id="cam-step-3" style={stepHead}><span style={stepNum}>3</span>{tr('Kerf toolpaths', 'Snitkompensation')}</h4>
              <p style={hint}>
                {tr('The cutter removes a strip of material (the kerf). Offset toolpaths keep parts true to size: outer outlines +½ kerf, holes −½ kerf.',
                  'Værktøjet fjerner en stribe materiale. Kompensér med en halv snitbredde udad på omrids og indad i huller, så målene bevares.')}
                {' '}{tr(`Toolpaths go on ${CAM_KERF_LAYER}. Reapplying replaces the toolpaths and keeps your outlines.`,
                  `Banerne lægges på ${CAM_KERF_LAYER}. Genberegning erstatter banerne og bevarer omridsene.`)}
              </p>
              <div style={fieldGrid}>
                <label style={field}>
                  {tr('Cutter', 'Værktøj')}
                  <select style={control} value={cutter} onChange={(e) => setCutter(e.target.value as CutterChoice)}>
                    <option value="tool">{tr('Router: step 4 bit', 'Fræser fra trin 4')} Ø{toDocUnits(tool.diameterMm)} {units}</option>
                    <option value="laser">{__tr("Laser (")}{laserKerf} {units})</option>
                    <option value="plasma">{__tr("Plasma (")}{plasmaKerf} {units})</option>
                    <option value="custom">{tr('Custom width', 'Egen snitbredde')}</option>
                  </select>
                </label>
                <label style={field}>
                  {tr('Kerf', 'Snitbredde')} ({units})
                  <input
                    style={control}
                    type="number"
                    step={kerfStep}
                    min={0}
                    value={kerfW}
                    disabled={cutter !== 'custom'}
                    title={cutter === 'tool' ? tr('For a router the kerf is the bit diameter — change the bit in step 4.', 'Ved fræsning er snitbredden værktøjets diameter. Skift værktøj i trin 4.') : undefined}
                    onChange={(e) => setCustomKerf(Number(e.target.value))}
                  />
                </label>
              </div>
              {fileBlocker !== null && (
                <p style={{ ...hint, color: 'var(--text-main)' }} data-testid="cam-kerf-mismatch">
                  ⚠ {fileBlocker} {tr('Apply again to update them.', 'Beregn banerne igen for at opdatere dem.')}
                </p>
              )}
              <div style={btnRow}>
                <button type="button" className="mini-btn" data-testid="cam-apply-kerf" onClick={() => applyKerf()}>
                  {tr('Apply Kerf Offset', 'Beregn kompenserede baner')}
                </button>
              </div>
            </section>

            <section style={{ ...stepCard, gridColumn: '1 / -1' }} aria-labelledby="cam-step-4">
              <h4 id="cam-step-4" style={stepHead}>
                <span style={stepNum}>4</span>{tr('Router G-code', 'G-kode til fræser')} <span style={{ fontWeight: 400, fontSize: 11, color: 'var(--text-dim)' }}>({camGcodeUnit === 'in' ? tr('G20 inch', 'G20 tommer') : 'G21 mm'})</span>
              </h4>
              <div style={fieldGrid}>
                <label style={field}>
                  {tr('Bit', 'Fræseværktøj')}
                  <select
                    style={control}
                    value={camToolId}
                    onChange={(e) => {
                      setCamToolId(e.target.value);
                      resetToolDefaults(e.target.value);
                    }}
                  >
                    {ROUTER_TOOLS.map((t) => (
                      <option key={t.id} value={t.id}>T{t.toolNumber}: {t.name}</option>
                    ))}
                  </select>
                </label>
                <label style={field}>
                  {tr('Machine (post-processor)', 'Maskine (postprocessor)')}
                  <select
                    style={control}
                    value={camPost}
                    onChange={(e) => {
                      const next = e.target.value as CamPostProcessor;
                      setCamPost(next);
                      if (next === 'grbl' || next === 'marlin') setCamComp('none');
                    }}
                  >
                    <option value="grbl">{tr('GRBL (most hobby routers)', 'GRBL (de fleste hobbyfræsere)')}</option>
                    <option value="linuxcnc">{__tr("LinuxCNC")}</option>
                    <option value="mach3">Mach3 / Mach4</option>
                    <option value="fanuc">{__tr("Fanuc")}</option>
                    <option value="marlin">{__tr("Marlin")}</option>
                  </select>
                </label>
                <div style={field}>
                  <label htmlFor="cam-cut-depth" title={`${tr('To cut through: material thickness + about', 'Ved gennemskæring: materialetykkelse plus ca.')} ${camGcodeUnit === 'in' ? tr('0.01 in', '0,01 in') : tr('0.3 mm', '0,3 mm')}`}>
                    {tr('Cut depth', 'Skæredybde')} ({camGcodeUnit})
                  </label>
                  <input id="cam-cut-depth" ref={cutDepthInputRef} style={control} type="number" min={0} step={camGcodeUnit === 'in' ? '0.025' : '0.5'} value={cutDepth}
                    aria-invalid={Boolean(cutDepthError)} aria-describedby={cutDepthError ? 'cam-cut-depth-error' : undefined}
                    onChange={(e) => setCutDepth(Number(e.target.value))} />
                  {cutDepthError && <p id="cam-cut-depth-error" style={{ ...hint, color: 'var(--amber)' }}>{cutDepthError}</p>}
                </div>
                <label style={field}>{tr('Depth per pass', 'Dybde pr. gennemløb')} ({camGcodeUnit})<input style={control} type="number" min={0} step={camGcodeUnit === 'in' ? '0.01' : '0.25'} value={stepDown} onChange={(e) => setStepDown(Number(e.target.value))} /></label>
                <label style={field}>{tr('Feed F', 'Fremføring F')} ({camGcodeUnit}/min)<input style={control} type="number" min={1} step={camGcodeUnit === 'in' ? '5' : '50'} value={feedRate} onChange={(e) => setFeedRate(Number(e.target.value))} /></label>
                <label style={field}>{tr('Spindle S (rpm)', 'Spindel S (omdr./min.)')}<input style={control} type="number" min={0} step={500} value={spindleRpm} data-testid="cam-spindle" onChange={(e) => setSpindleRpm(Math.max(0, Number(e.target.value) || 0))} /></label>
                <label style={field}>
                  {tr('Holding tabs per part', 'Holdetappe pr. emne')}
                  <input style={control} type="number" min={0} max={16} step={1} value={holdingTabs} onChange={(e) => setHoldingTabs(Math.min(16, Math.max(0, Math.floor(Number(e.target.value) || 0))))} />
                </label>
              </div>
              <p style={hint}>
                {tr('To cut through, set the cut depth to the material thickness + about', 'Ved gennemskæring sættes dybden til materialetykkelsen plus ca.')} {camGcodeUnit === 'in' ? tr('0.01 in', '0,01 in') : tr('0.3 mm', '0,3 mm')}.
                {' '}{tr("Feed and spindle start from the bit's recommended values. Holding tabs keep parts attached to the sheet (0 = off).",
                  'Fremføring og spindelhastighed starter ved værktøjets anbefalede værdier. Holdetappe holder emnerne fast i pladen (0 = slået fra).')}
              </p>
              <p style={hint}>
                <strong>{tr('Laser or plasma?', 'Laser eller plasma?')}</strong> {tr('After step 3, export only the cut paths as', 'Efter trin 3 kan du eksportere selve skærebanerne som')}{' '}
                <button type="button" className="mini-btn" data-testid="cam-export-dxf" onClick={() => exportCutFile('dxf')}>DXF</button>{' '}{tr('or', 'eller')}{' '}
                <button type="button" className="mini-btn" data-testid="cam-export-svg" onClick={() => exportCutFile('svg')}>SVG</button> {tr("for your cutter's software.", 'til maskinens program.')}
              </p>
              <details>
                <summary style={{ fontSize: 12, cursor: 'pointer', color: 'var(--text-main)' }}>{tr('Advanced: arcs, open paths, radius compensation & drilling', 'Avanceret: buer, åbne baner, radiuskompensation og boring')}</summary>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 8 }}>
                  <label className="check-inline" style={{ display: 'flex', flexDirection: 'row', gap: 6, fontSize: 12 }}>
                    <input type="checkbox" checked={arcs} onChange={(e) => setArcs(e.target.checked)} data-testid="cam-arcs" />
                    {tr('Write curves as G2/G3 arcs (smoother, smaller files — recommended)', 'Skriv kurver som G2/G3-buer (jævnere bevægelse og mindre filer)')}
                  </label>
                  <label className="check-inline" style={{ display: 'flex', flexDirection: 'row', gap: 6, fontSize: 12 }}>
                    <input type="checkbox" checked={includeOpen} onChange={(e) => setIncludeOpen(e.target.checked)} data-testid="cam-include-open" />
                    {tr('Also cut open paths on the line in "All parts" (engrave / score — no kerf offset, no tabs; selected open paths are always cut)',
                      'Skær også åbne baner på linjen under alle emner. Brug det til gravering eller ridsning uden kompensation eller holdetappe. Markerede åbne baner medtages altid.')}
                  </label>
                  <div style={fieldGrid}>
                    <label style={field}>
                      {tr('Radius compensation', 'Radiuskompensation')}
                      <select style={control} value={camComp} onChange={(e) => setCamComp(e.target.value as CamCutterComp)}>
                        <option value="none">{tr('None — cut on the path (use step 3)', 'Ingen — skær langs banen (brug trin 3)')}</option>
                        <option value="G41" disabled={!compSupported}>{tr('G41 (left)', 'G41 (venstre)')}{compSupported ? '' : tr(' — not on GRBL/Marlin', ' — understøttes ikke af GRBL/Marlin')}</option>
                        <option value="G42" disabled={!compSupported}>{tr('G42 (right)', 'G42 (højre)')}{compSupported ? '' : tr(' — not on GRBL/Marlin', ' — understøttes ikke af GRBL/Marlin')}</option>
                      </select>
                    </label>
                    <label style={field}>
                      {tr('Drill cycle (points + round holes the bit size, ±0.5 %)', 'Borecyklus (punkter og runde huller med borets diameter, ±0,5 %)')}
                      <select style={control} value={camDrill} onChange={(e) => setCamDrill(e.target.value as CamDrillCycle)}>
                        <option value="none">{tr('None', 'Ingen')}</option>
                        <option value="G81">{tr('G81 (standard drill)', 'G81 (standardboring)')}</option>
                        <option value="G83">{tr('G83 (peck drill)', 'G83 (trinvis boring)')}</option>
                      </select>
                    </label>
                  </div>
                </div>
              </details>
              {gcodeBlocker && (
                <div data-testid="cam-gcode-blocker" style={{ ...hint, color: 'var(--amber)', display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <strong>⚠ {gcodeBlocker}</strong>
                  {kerfWidthWrong ? (
                    <button
                      type="button"
                      className="mini-btn"
                      data-testid="cam-reapply-kerf-for-bit"
                      onClick={() => {
                        setCutter('tool');
                        applyKerf(toolDiaDoc);
                      }}
                    >
                      {tr(`Re-apply step 3 for the Ø${toolDiaDoc} ${units} bit`, `Beregn trin 3 igen for fræser Ø${toolDiaDoc} ${units}`)}
                    </button>
                  ) : (
                    <button type="button" className="mini-btn" data-testid="cam-comp-off" onClick={() => setCamComp('none')}>
                      {tr('Set radius compensation to None', 'Slå radiuskompensation fra')}
                    </button>
                  )}
                </div>
              )}
              {onTheLine && !gcodeBlocker && (
                <div data-testid="cam-online-warning" style={{ ...hint, color: 'var(--amber)', display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <strong>⚠ {tr(`No kerf toolpaths: the bit would ${onTheLineMsg}.`, `Ingen kompenserede baner. ${onTheLineMsg}.`)}</strong>
                  <button
                    type="button"
                    className="mini-btn"
                    data-testid="cam-make-kerf-for-bit"
                    onClick={() => {
                      setCutter('tool');
                      applyKerf(toolDiaDoc);
                    }}
                  >
                    {tr(`Make Ø${toolDiaDoc} ${units} kerf toolpaths`, `Beregn baner for Ø${toolDiaDoc} ${units}`)}
                  </button>
                </div>
              )}
              <div style={btnRow}>
                <button type="button" className="mini-btn" data-testid="cam-simulate" onClick={simulate}>
                  {tr('Simulate Toolpath', 'Simulér værktøjsbane')}
                </button>
                <button type="button" className="mini-btn accent" data-testid="cam-export-gcode" onClick={exportGcode}>
                  {tr('Export G-code (.nc)', 'Eksportér G-kode (.nc)')}
                </button>
              </div>
              {camMsg && (
                <div role="status" aria-live="polite" data-testid="cam-status" style={{ fontSize: 12, color: 'var(--accent)' }}>
                  {camMsg}
                </div>
              )}
            </section>
          </div>

          {camSim && camSim.sim.segments.length > 0 && curView && (() => {
            const sim = camSim.sim;
            const sw = curView.span * 0.004;
            const halfH = curView.span / 2;
            const halfW = halfH * aspect;
            return (
              <div ref={previewRef} data-testid="cam-toolpath-preview" style={{ border: '1px solid var(--border-bright)', borderRadius: 8, padding: 8, background: 'var(--bg-panel-alt)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 12, marginBottom: 6, color: 'var(--text-main)' }}>
                  <span>
                    <strong>{camSim.comp ? tr('Programmed contour', 'Programmeret omrids') : tr('Toolpath preview', 'Visning af værktøjsbane')}</strong> — <span style={swatch('var(--accent)')} />{tr('cut', 'snit')} · <span style={swatch('var(--amber)', true)} />{tr('rapid move', 'hurtig bevægelse')} ·{' '}
                    <span style={{ ...swatch('var(--green)'), width: 8, height: 8, borderTop: 'none', borderRadius: 4, background: 'var(--green)' }} />{tr('drill. Scroll to zoom, drag to pan.', 'boring. Rul for at zoome, og træk for at flytte visningen.')}
                  </span>
                  <span style={{ display: 'flex', gap: 6 }}>
                    <button type="button" className="mini-btn" aria-label={tr('Zoom in', 'Zoom ind')} onClick={() => zoomBy(1 / 1.5)}>＋</button>
                    <button type="button" className="mini-btn" aria-label={tr('Zoom out', 'Zoom ud')} onClick={() => zoomBy(1.5)}>－</button>
                    <button type="button" className="mini-btn" onClick={() => setView(null)}>{tr('Fit', 'Vis alt')}</button>
                  </span>
                </div>
                {camSim.comp && (
                  <p data-testid="cam-comp-preview-note" style={{ ...hint, marginBottom: 6 }}>{compensationNote(camSim.comp)}</p>
                )}
                {simStale && (
                  <p data-testid="cam-sim-stale" style={{ ...hint, color: 'var(--text-main)', marginBottom: 6 }}>
                    {tr('⚠ Settings or drawing changed since this preview — press Simulate again (Export always uses the current settings).',
                      '⚠ Indstillingerne eller tegningen er ændret. Simulér igen. Eksport bruger altid de aktuelle indstillinger.')}
                  </p>
                )}
                <svg
                  ref={svgRef}
                  role="img"
                  aria-label={camSim.comp ? tr('Programmed contour in 2D', 'Programmeret omrids i 2D') : tr('Simulated 2D toolpath', 'Simuleret værktøjsbane i 2D')}
                  viewBox={`${curView.cx - halfW} ${-curView.cy - halfH} ${halfW * 2} ${halfH * 2}`}
                  preserveAspectRatio="xMidYMid meet"
                  style={{
                    width: '100%',
                    height: 'min(380px, 42vh)',
                    background: 'var(--bg-canvas)',
                    borderRadius: 4,
                    border: '1px solid var(--border)',
                    cursor: dragging ? 'grabbing' : 'grab',
                    touchAction: 'none',
                    opacity: simStale ? 0.45 : 1,
                  }}
                  onPointerDown={(e) => {
                    (e.target as Element).setPointerCapture?.(e.pointerId);
                    dragRef.current = { x: e.clientX, y: e.clientY, cx: curView.cx, cy: curView.cy };
                    setDragging(true);
                  }}
                  onPointerMove={(e) => {
                    const d = dragRef.current;
                    const el = svgRef.current;
                    if (!d || !el) return;
                    const pxToUnits = curView.span / Math.max(1, el.clientHeight);
                    setView({ span: curView.span, cx: d.cx - (e.clientX - d.x) * pxToUnits, cy: d.cy + (e.clientY - d.y) * pxToUnits });
                  }}
                  onPointerUp={() => {
                    dragRef.current = null;
                    setDragging(false);
                  }}
                  onPointerCancel={() => {
                    dragRef.current = null;
                    setDragging(false);
                  }}
                >
                  {sim.segments.slice(0, camSimStep).map((seg, idx) =>
                    seg.kind === 'drill' ? (
                      <circle key={idx} cx={seg.to.x} cy={-seg.to.y} r={sw * 2.5} style={{ fill: 'var(--green)' }} />
                    ) : (
                      <line
                        key={idx}
                        x1={seg.from.x}
                        y1={-seg.from.y}
                        x2={seg.to.x}
                        y2={-seg.to.y}
                        style={{ stroke: seg.kind === 'rapid' ? 'var(--amber)' : 'var(--accent)' }}
                        strokeWidth={sw}
                        strokeDasharray={seg.kind === 'rapid' ? `${sw * 3} ${sw * 2}` : undefined}
                      />
                    ),
                  )}
                </svg>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 6, fontSize: 12, color: 'var(--text-main)' }}>
                  <label className="check-inline" style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: 6, flex: 1 }}>
                    {tr('Replay', 'Afspilning')}
                    <input
                      type="range"
                      aria-label={tr('Simulation step', 'Simuleringstrin')}
                      min={1}
                      max={sim.segments.length}
                      value={Math.min(camSimStep, sim.segments.length)}
                      onChange={(e) => setCamSimStep(Number(e.target.value))}
                      style={{ flex: 1 }}
                    />
                  </label>
                  <span>
                    {tr('move', 'bevægelse')} {Math.min(camSimStep, sim.segments.length)}/{sim.segments.length}
                  </span>
                </div>
                <p data-testid="cam-time-estimate" style={{ ...hint, marginTop: 6 }}>
                  {tr('Estimated machine time', 'Estimeret maskintid')} ≈ <strong>{formatMachineTime(sim.estimatedTimeSec)}</strong>
                  {tr(' — cutting at the feed rate plus rapid moves; it ignores acceleration, tool changes and spindle start, so the real job usually takes a little longer.',
                    ' — snittid ved den valgte fremføring plus hurtige bevægelser. Acceleration, værktøjsskift og spindelstart gør normalt arbejdet lidt længere.')}
                </p>
              </div>
            );
          })()}

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', fontSize: 11.5, color: 'var(--text-dim)' }}>
            <span style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
              {tr('Also:', 'Også:')} <button type="button" className="mini-btn" onClick={() => runCanvasCommand('CUTLIST')}>{tr('Cut List…', 'Skæreliste…')}</button>
              {onOpenNesting && (
                <button
                  type="button"
                  className="mini-btn"
                  data-testid="open-nesting-studio-btn"
                  style={{ flex: '0 0 auto', whiteSpace: 'nowrap' }}
                  onClick={onOpenNesting}
              title={tr('Arrange the parts on sheets before cutting (2D Nesting)', 'Fordel emnerne på plader før skæring (2D Nesting)')}
                >
                  {__tr("2D Nesting…")}
                </button>
              )}
            </span>
            {onZoomWindow && partIds.length > 0 && (
              <button
                type="button"
                className="mini-btn"
                onClick={() => {
                  onClose();
                  zoomTo(partIds);
                }}
              >
                {tr('Close & show parts', 'Luk og vis emner')}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
