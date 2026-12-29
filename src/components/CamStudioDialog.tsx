import { isoCutNotice } from '@core/isoLinkText';
import { PreviewControls, useStudioWindow } from './StudioWindow';
import { withoutSurfaceMarks } from '@core/cutAnnotations';
import { usePanelState } from './panelUndo';
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { isBBoxValid, Point2D, pt } from '@geom/index';
import { CadDocument, CadEntity, entityBBox, isEntityVisible, trBi, type AppLanguage } from '@core/index';
import { checkProgramSheets, measureWork, workOrigin, type ZeroChoice } from '@cam/camWorkZero';
import { reachesBottom } from '@cam/camDepthCheck';
import { CamMarkers, CamOverview } from './CamOverview';
import { productionDataDropped } from '@cam/productionExchange';
import { writeDxf } from '@dxf/index';
import { exportDocumentToSvg, svgConstructionLinesLeftOutText } from '@export/index';
import {
  analyzeCamContours,
  applyKerfToolpathPlan,
  CAM_KERF_LAYER,
  CAM_NON_PART_LAYER_RE,
  CAM_TOOL_LIBRARY,
  camClosedRing,
  camSkippedScopeReasons,
  camPassCount,
  CamCutterComp,
  CamDrillCycle,
  CamPostProcessor,
  type CamToolPreset,
  compareCutDepthToSheet,
  describeLeftOutOutlines,
  expandPartsWithHoles,
  exportDocumentToGcode,
  GcodeSimulationResult,
  type GcodeExportResult,
  getCamCutterPresets,
  getContourDepths,
  getDefaultCamParamsForUnits,
  getKerfPaths,
  kerfScope,
  kerfWidthMatches,
  getRememberedCamBit,
  initialSheetThicknessForCam,
  kerfPlanChangesDoc,
  isCamPartCandidate,
  findCutterInterference,
  findDuplicateOutlines,
  findLikelySheetBorders,
  makeCustomRouterTool,
  matchLibraryRouterTool,
  moveToDefpoints,
  densifyCurvesForCutFile,
  referenceLayerOutlines,
  selectionIsMarkingOnly,
  rememberCamBitMm,
  resolveCamContourIds,
  resolveSelectionAfterKerfReplace,
  isDrillableDiameter,
  planKerfToolpaths,
  simulateGcodeToolpath,
  inspectNestExport,
  checkCamExportSafety,
  cutExtent,
  extentOnSheet,
  nestSheetSuffix,
  nestSheetsZipName,
  sanitizeExportFileSegment,
  sheetLocalCutDoc,
  splitCutByNestSheet,
  type NestCutSplit,
  type SheetExportIssue,
  checkNestGap,
  defaultRouterToolId,
  fitRouterToolFor,
  nestAgainRequest,
  outlineGap,
  roundGapUp,
  routerGapNeed,
  routerPartSpacing,
  type NestAgainRequest,
  fitBitForOutlines,
  leftOutHeaderText,
  leftOutSizes,
  narrowKerfLeftOut,
  referenceOutlinesOf,
} from '@cam/index';
import { checkCutPaths } from '../libs/laser/cutPathCheck';
import { createZipArchive } from '@export/zipPackager';
import { buildGcodeExportFeedback, type ExportFeedback } from '@export/exportFeedback';
import { useUiI18n } from './UiLanguageContext';
import { NumberInput } from './NumberInput';
import {
  camAddedHolesText, camBordersMovedLog, camBorderWarningText, camChooseDrillCycleText, camCompensationNoteText, camCutFileExportedText,
  camDoubleCompText, camDrilledText, camDuplicateOutlinesText, camExactFitNote, camExportBlockedText, camFileKerfWidthText, camGcodeBlockedText,
  camGcodeExportedText, camHiddenKerfText, camInterferenceText, camKerfLayerHintText, camKerfReadyText, camKerfRemovedText,
  camKerfCompLog, camKerfWidthWrongText, camMakeKerfForBitText, camMissingKerfText, camMoveAllBordersText, camMoveBorderText,
  camMovedBordersText, camNoKerfOnTheLineText, camNoToolpathsText, camOnTheLineText, camPartsOnTheLineText,
  camReapplyForBitText, camReapplyForKerfText, camSkippedMarkingTextText, camReferenceLayerText, camRoundedNote, camScopeCountText, camScopeDrilledText, camScopeOutlinesText, camSelectedDrillPointsText,
  camSameDepthText, camSimulatedText, camSkippedNarrowText, camStaleKerfText, camTooNarrowNote, camTooSmallText,
  camOffSheetText, camOriginNoteText, camPerFileText, camSavedAsText, camSheetName, camSimSheetLabel, camToolpathCountText,
  camCutPathWarningText, camNestAgainButtonText, camNestGapText, camShowTwoPartsText, camTabClashText, camUseBitButtonText,
  camAlsoCutOutlinesText, camHoleFileButtonText, camHoleFileReadyText, camLeftOutSizesText, camReferenceOutlinesText,
  camSheetSafetyBlockedText, camUseDrawingCoordsButtonText, camUsedDrawingCoordsText,
  camSkippedBlocksText, camSkippedMarkingNoteText,
  camConfirmToolDepthLabel, camConfirmToolDepthRequiredText, camCutDirectionText, camDepthSummaryText, camSetThroughDepthButtonText,
  camUseKerfBitText, camUseKerfBitAppliedText, camReapplyConfirmText, camReapplyConfirmBtnText, camKerfReplacedText,
  camSwitchFittingBitText, camSwitchedFittingBitText, camLeftOutDetailsText, camConfirmLeftOutLabel,
  camLeftOutExportBlockedText, camGcodePartialExportedText, camZ0NoteText, camThroughDepthHintText, camSimMoveLabel,
  camContourIssuesText,
} from './camStudioText';

/** One file of the cut job: the parts of one nest sheet zeroed at its corner, or (sheet null) the drawing's coordinates. */
interface CutJob {
  /** 1-based sheet number, null for outlines on no sheet / a drawing without a nest. */
  sheet: number | null;
  origin: Point2D | null;
  size: { w: number; h: number } | null;
  material?: string;
  ids: string[];
}

/** One job per sheet (in sheet order), then the outlines on no sheet; a drawing without a nest is one job as before. */
function cutJobs(split: NestCutSplit, allIds: readonly string[]): CutJob[] {
  if (split.sheets.length === 0) return [{ sheet: null, origin: null, size: null, ids: [...allIds] }];
  const jobs: CutJob[] = split.sheets.map((s) => ({
    sheet: s.sheet + 1,
    origin: s.origin,
    size: s.size,
    ...(s.material ? { material: s.material } : {}),
    ids: s.ids,
  }));
  if (split.rest.length > 0) jobs.push({ sheet: null, origin: null, size: null, ids: split.rest });
  return jobs;
}

/** File name of a job: "<base>_sheet_2.nc" (or "<base>_<material>_sheet_2.nc" when tagged with a material); outlines on no sheet next to sheets: "<base>_drawing.nc"; no nest: "<base>.nc". */
function jobFileName(base: string, job: CutJob, jobs: readonly CutJob[], ext: string): string {
  if (job.sheet !== null) {
    const mat = job.material ? `_${sanitizeExportFileSegment(job.material, 'mat')}` : '';
    return `${base}${mat}_${nestSheetSuffix(job.sheet - 1)}.${ext}`;
  }
  return jobs.length > 1 ? `${base}_drawing.${ext}` : `${base}.${ext}`;
}

/**
 * CNC / CAM Studio (GCODEOUT) — one guided workflow:
 * 1. Clean geometry (GEOMDOCTOR) → 2. Dog-bone corners (DOGBONE) → 3. Kerf toolpaths (layer CAM_KERF) → 4. Router G-code.
 * Canvas steps close the studio and run the real command so the user sees the result on the canvas;
 * the studio remembers its settings for the next time it is opened.
 */
export interface CamStudioScope {
  mode: ScopeMode;
  cutRefOutlines: boolean;
}

export interface CamStudioDialogProps {
  resumeScope?: CamStudioScope;
  doc: CadDocument;
  uiLang?: AppLanguage;
  selectedIds: ReadonlySet<string>;
  onApplyDoc: (
    updater: (d: CadDocument) => CadDocument,
    logMsg: string,
    nextSelection?: Set<string>,
    onOutcome?: (applied: boolean) => void,
  ) => void;
  /** Downloads one file: text, or bytes (the ZIP of one file per nest sheet). */
  onDownloadText: (fileName: string, content: string | Uint8Array, mime?: string, skipLog?: boolean) => void;
  /** Publishes the concise export summary and expandable details list after G-code export. */
  onExportOutcome?: (cmd: string, feedback: ExportFeedback) => void;
  /** Close the studio and start a canvas command (GEOMDOCTOR, DOGBONE, CUTLIST). */
  /** Start a canvas command; `scopeIds` (empty = whole drawing) becomes its noun-first selection. */
  onRunCommand: (cmd: string, scopeIds?: readonly string[], resume?: CamStudioScope) => void;
  onZoomWindow?: (p1: Point2D, p2: Point2D) => void;
  /** Select these entities on the canvas (used to show parts that need attention). */
  onSelectEntities?: (ids: readonly string[]) => void;
  /**
   * Open 2D Nesting. `request` carries the router gap (cam-tommer-afstand-01): only the gap for a new nest, or the
   * earlier nest to repeat with that gap (same parts, quantities and sheet; Apply replaces it).
   */
  onOpenNesting?: (request?: NestAgainRequest | { gap: number }) => void;
  onClose: () => void;
}

const UNIT_TO_MM: Record<CadDocument['settings']['units'], number> = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 };

type CutterChoice = 'tool' | 'laser' | 'plasma' | 'custom';
type ScopeMode = 'selection' | 'all' | 'sheets';

interface StudioSettings {
  toolId: string;
  customBitDia: number;
  customBitUnit: 'mm' | 'in';
  bitSeq: number;
  cutter: CutterChoice;
  customKerf: number | null;
  post: CamPostProcessor;
  comp: CamCutterComp;
  drill: CamDrillCycle;
  cutDepth: number | null;
  sheetThickness: number | null;
  stepDown: number | null;
  feedRate: number | null;
  spindleRpm: number | null;
  holdingTabs: number;
  zeroChoice: ZeroChoice | '';
  tabWidth?: number;
  tabHeight?: number;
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
/** A full row of fieldGrid for selects with long options: two columns of at least 300 px, one when narrower. */
const wideSelectRow: React.CSSProperties = {
  gridColumn: '1 / -1', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 300px), 1fr))', gap: 8,
};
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
  onExportOutcome,
  onRunCommand,
  resumeScope,
  onZoomWindow,
  onSelectEntities,
  onOpenNesting,
  onClose,
}) => {
  const { tr: __tr } = useUiI18n();
  const studio = useStudioWindow('cam');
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

  // Sync router bit from shared memory if DOGBONE / KERFCOMP set one in the same drawing units more recently than Studio was open
  const initialBitState = useMemo(() => {
    const shared = getRememberedCamBit();
    if (shared && shared.docUnits === units && (!mem || mem.docUnits !== units || shared.seq > mem.bitSeq)) {
      const matched = matchLibraryRouterTool(shared.diameterMm, shared.preferredUnit);
      if (matched) {
        return {
          toolId: matched.id,
          customDia: camGcodeUnit === 'in' ? Number((matched.diameterMm / 25.4).toFixed(4)) : Number(matched.diameterMm.toFixed(3)),
          customUnit: shared.preferredUnit,
          fromShared: true,
          seq: shared.seq,
        };
      }
      const u = shared.preferredUnit;
      return {
        toolId: 'custom',
        customDia: u === 'in' ? Number((shared.diameterMm / 25.4).toFixed(4)) : Number(shared.diameterMm.toFixed(3)),
        customUnit: u,
        fromShared: true,
        seq: shared.seq,
      };
    }
    if (memU && (memU.toolId === 'custom' || ROUTER_TOOLS.some((t) => t.id === memU.toolId))) {
      return {
        toolId: memU.toolId,
        customDia: memU.customBitDia,
        customUnit: memU.customBitUnit,
        fromShared: false,
        seq: memU.bitSeq,
      };
    }
    const defId = defaultRouterToolId(units);
    const defTool = ROUTER_TOOLS.find((t) => t.id === defId) ?? ROUTER_TOOLS[0];
    return {
      toolId: defId,
      customDia: camGcodeUnit === 'in' ? Number((defTool.diameterMm / 25.4).toFixed(4)) : defTool.diameterMm,
      customUnit: camGcodeUnit,
      fromShared: false,
      seq: shared?.seq ?? 0,
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const [camToolId, setCamToolId] = usePanelState<string>(initialBitState.toolId);
  const [customBitDia, setCustomBitDia] = usePanelState<number>(initialBitState.customDia);
  const [customBitUnit, setCustomBitUnit] = usePanelState<'mm' | 'in'>(initialBitState.customUnit);
  const customBitInputRef = useRef<HTMLInputElement>(null);
  const bitSeqRef = useRef<number>(initialBitState.seq);

  const customDiaMm = Number.isFinite(customBitDia) && customBitDia > 0
    ? (customBitUnit === 'in' ? customBitDia * 25.4 : customBitDia)
    : 0;
  const bitDiaValid = camToolId !== 'custom' || customDiaMm > 0;
  const bitDiaError = bitDiaValid
    ? ''
    : tr('Enter a bit diameter greater than 0.', 'Indtast en fræserdiameter større end 0.');
  const tool: CamToolPreset =
    camToolId === 'custom'
      ? makeCustomRouterTool(customDiaMm > 0 ? customDiaMm : 3, customBitUnit)
      : (ROUTER_TOOLS.find((t) => t.id === camToolId) ?? ROUTER_TOOLS[0]);
  const [cutter, setCutter] = usePanelState<CutterChoice>(mem?.cutter ?? 'tool');
  const [customKerf, setCustomKerf] = usePanelState(memU?.customKerf ?? initialCam.kerfW);
  const laserKerf = presets.find((p) => p.kind === 'laser')?.width ?? initialCam.kerfW;
  const plasmaKerf = presets.find((p) => p.kind === 'plasma')?.width ?? initialCam.kerfW * 8;
  const kerfW =
    cutter === 'tool' ? toDocUnits(tool.diameterMm) : cutter === 'laser' ? laserKerf : cutter === 'plasma' ? plasmaKerf : customKerf;

  const [camPost, setCamPost] = usePanelState<CamPostProcessor>(mem?.post ?? 'grbl');
  const [camComp, setCamComp] = usePanelState<CamCutterComp>(mem?.comp ?? 'none');
  const [camDrill, setCamDrill] = usePanelState<CamDrillCycle>(mem?.drill ?? 'none');
  const [cutDepth, setCutDepth] = usePanelState(memU?.cutDepth ?? initialCam.cutDepth);
  const [sheetThickness, setSheetThickness] = usePanelState<number | null>(
    () => memU?.sheetThickness ?? initialSheetThicknessForCam(doc, [...selectedIds], camGcodeUnit),
  );
  const [confirmHighlighted, setConfirmHighlighted] = useState(false);
  const confirmToolDepthRef = useRef<HTMLInputElement>(null);
  const [confirmedLeftOut, setConfirmedLeftOut] = useState<boolean>(false);
  const [leftOutHighlighted, setLeftOutHighlighted] = useState(false);
  const confirmLeftOutRef = useRef<HTMLInputElement>(null);
  const [pendingReapply, setPendingReapply] = useState(false);
  const [stepDown, setStepDown] = usePanelState(
    (!initialBitState.fromShared || resumeScope) && memU?.stepDown !== null && memU?.stepDown !== undefined
      ? memU.stepDown
      : Number((tool.stepDownMm * toolUnitK).toFixed(3)),
  );
  const [feedRate, setFeedRate] = usePanelState(
    (!initialBitState.fromShared || resumeScope) && memU?.feedRate !== null && memU?.feedRate !== undefined
      ? memU.feedRate
      : Math.round(tool.feedRateMmMin * toolUnitK),
  );
  const [spindleRpm, setSpindleRpm] = usePanelState(
    (!initialBitState.fromShared || resumeScope) && mem?.spindleRpm !== null && mem?.spindleRpm !== undefined
      ? mem.spindleRpm
      : tool.spindleRpm,
  );
  const [holdingTabs, setHoldingTabs] = usePanelState(mem?.holdingTabs ?? 2);
  const [zeroChoice, setZeroChoice] = usePanelState<ZeroChoice | ''>(() => {
    if (mem) return mem.zeroChoice;
    try {
      const v = localStorage.getItem('desk2d_cam_work_zero_v1');
      return v && ['bottomLeft', 'bottomRight', 'topLeft', 'topRight', 'center', 'drawing'].includes(v) ? v as ZeroChoice : '';
    } catch { return ''; }
  });
  const [tabWidth, setTabWidth] = usePanelState(memU?.tabWidth);
  const [tabHeight, setTabHeight] = usePanelState(memU?.tabHeight);
  const [includeOpen, setIncludeOpen] = usePanelState(mem?.includeOpen ?? false);
  useEffect(() => {
    try { localStorage.setItem('desk2d_cam_work_zero_v1', zeroChoice); } catch { /* Session only */ }
  }, [zeroChoice]);
  const [arcs, setArcs] = usePanelState(mem?.arcs ?? true);
  const [camSim, setCamSim] = useState<{ sim: GcodeSimulationResult; key: string; zeroLabel: string; comp: 'G41' | 'G42' | null; sheet: number | null } | null>(null);
  const [camSimStep, setCamSimStep] = useState(0);
  const [choicePrompt, setChoicePrompt] = useState<'waste' | 'travel' | null>(null);
  const [statusText, setStatusText] = useState('');
  const [camMsgTone, setCamMsgTone] = useState<'ok' | 'warn'>('ok');
  const mountedRef = useRef(true);
  const compSupported = camPost !== 'grbl' && camPost !== 'marlin';

  const setStatusMsg = (msg: string, tone: 'ok' | 'warn' = 'ok') => {
    setChoicePrompt(null);
    setConfirmHighlighted(false);
    setStatusText(msg);
    setCamMsgTone(tone);
  };

  useEffect(() => {
    rememberedSettings = {
      toolId: camToolId,
      customBitDia,
      customBitUnit,
      bitSeq: bitSeqRef.current,
      cutter,
      customKerf,
      post: camPost,
      comp: camComp,
      drill: camDrill,
      cutDepth,
      sheetThickness,
      stepDown,
      feedRate,
      spindleRpm,
      holdingTabs, zeroChoice, tabWidth, tabHeight,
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
  /** Holes selected without their part: also cut the part outline around them (off until the user ticks it). */
  const [cutRefOutlines, setCutRefOutlines] = usePanelState(resumeScope?.cutRefOutlines ?? false);
  const scopeData = useMemo(() => {
    // Parts come from the unified contour analysis (single closed entities + chained loose pieces; same rule as Nesting
    // and KERFCOMP) — includes outlines on a LOCKED layer: locking protects from edits, not from cutting.
    const analysis = analyzeCamContours(doc);
    const depthMap = getContourDepths(doc);
    // An open piece that already formed a closed chained contour is a part (not an open path!), and an open polyline
    // whose ends meet IS a closed part (it is in the contour tree) — never cut it a second time as an open path
    const isOpenPath = (e: CadEntity, allowMarking = false) =>
      isCamPartCandidate(doc, e, allowMarking) &&
      !analysis.contourByEntityId.has(e.id) &&
      !depthMap.has(e.id) &&
      (!allowMarking || !camClosedRing(e, doc)) &&
      (e.type === 'line' || e.type === 'arc' || e.type === 'ellipse' || (e.type === 'polyline' && !e.closed) || (e.type === 'spline' && !e.closed));
    const allParts = analysis.contours.map((c) => c.id);
    const allPartIds = new Set(allParts);
    const allOpen = doc.entities.filter((e) => isOpenPath(e, false)).map((e) => e.id);
    // Selecting a kerf toolpath or any piece of a chained contour counts as selecting that contour
    const kerfInfo = getKerfPaths(doc);
    const partOfKerf = new Map<string, string>();
    for (const [part, k] of kerfInfo) partOfKerf.set(k.kerfId, part);
    // Marking / engraving entities are included ONLY when the entire selection is marking (never after NEST -> Apply,
    // crossing-window selection, or Ctrl+A alongside normal cut parts).
    const allowSelectedMarking = selectionIsMarkingOnly(doc, selectedIds);
    const selParts = new Set<string>(resolveCamContourIds(doc, [...selectedIds]));
    const selOpen: string[] = [];
    for (const e of doc.entities) {
      if (!selectedIds.has(e.id)) continue;
      if (partOfKerf.has(e.id)) selParts.add(partOfKerf.get(e.id)!);
      else if (allowSelectedMarking && isCamPartCandidate(doc, e, true) && camClosedRing(e, doc)) selParts.add(e.id);
      else if (isOpenPath(e, allowSelectedMarking)) selOpen.push(e.id);
    }
    // A selected part always brings its holes along
    const withHoles = new Set(expandPartsWithHoles(doc, [...selParts]));
    // cnc-kun-huller-01: holes selected without their part. The part outline only tells inside from outside (the hole
    // is cut as a hole); it is cut only when the user says so.
    const refOutlines = referenceOutlinesOf(doc, [...withHoles]);
    if (cutRefOutlines) for (const id of refOutlines) withHoles.add(id);
    // bank-f-054: after NEST the packed copies lie next to their originals; "All parts" would cut every part twice.
    const nest = inspectNestExport(doc);
    const packed = new Set(doc.entities.filter((e) => e.nestCopy?.role === 'part').map((e) => e.id));
    const isContourPacked = (cid: string) => {
      const c = analysis.contourById.get(cid);
      return c ? c.sourceEntityIds.some((sid) => packed.has(sid)) : packed.has(cid);
    };
    const selIssues = analysis.issues.filter(
      (iss) => iss.entityIds.some((eid) => selectedIds.has(eid)) || iss.blockedContourIds.some((cid) => selectedIds.has(cid)),
    );
    const sheetIssues = analysis.issues.filter((iss) => iss.entityIds.some((eid) => packed.has(eid)));
    return {
      analysis,
      allParts,
      allOpen,
      kerfInfo,
      // Contour ids in drawing order (a part chained from loose lines has a contour id, not an entity id), then any
      // selected marking ring that is no cut contour.
      selParts: [...allParts.filter((id) => withHoles.has(id)), ...[...withHoles].filter((id) => !allPartIds.has(id))],
      selOpen,
      addedHoles: withHoles.size - selParts.size - (cutRefOutlines ? refOutlines.length : 0),
      refOutlines,
      nest,
      sheetParts: allParts.filter(isContourPacked),
      sheetOpen: allOpen.filter((id) => packed.has(id)),
      allowSelectedMarking,
      allIssues: analysis.issues,
      selIssues,
      sheetIssues,
    };
  }, [doc, selectedIds, cutRefOutlines]);

  // An explicit selection is the scope until the user deliberately switches to "All parts". A drawing with both the
  // nested originals and their packed copies starts on "Sheets only" (the copies), so nothing is cut twice.
  const hasSelection = selectedIds.size > 0;
  const hasSheets = scopeData.nest.packedParts > 0;
  const [scopeMode, setScopeMode] = usePanelState<ScopeMode>(resumeScope?.mode ?? (hasSelection ? 'selection' : scopeData.nest.doubled ? 'sheets' : 'all'));
  const effectiveMode: ScopeMode =
    scopeMode === 'selection' && hasSelection ? 'selection' : scopeMode === 'sheets' && hasSheets ? 'sheets' : 'all';
  const partIds =
    effectiveMode === 'selection' ? scopeData.selParts : effectiveMode === 'sheets' ? scopeData.sheetParts : scopeData.allParts;
  const openIds =
    effectiveMode === 'selection' ? scopeData.selOpen : effectiveMode === 'sheets' ? scopeData.sheetOpen : scopeData.allOpen;
  const contourIssues =
    effectiveMode === 'selection' ? scopeData.selIssues : effectiveMode === 'sheets' ? scopeData.sheetIssues : scopeData.allIssues;
  const contourIssuesMsg = useMemo(() => camContourIssuesText(contourIssues, uiLang), [contourIssues, uiLang]);
  const contourIssueHighlightIds = useMemo(
    () => [...new Set(contourIssues.flatMap((iss) => [...iss.entityIds, ...iss.blockedContourIds]))],
    [contourIssues],
  );
  // Selected open paths are cut on purpose; in "All parts" open paths need the explicit opt-in
  const cutOpen = effectiveMode === 'selection' || includeOpen;
  const depths = getContourDepths(doc);
  const holeCount = partIds.filter((id) => (depths.get(id) ?? 0) % 2 === 1).length;
  // A drawn sheet / stock border makes every part inside it a "hole" (cut smaller, no tabs): say so, 1-click fix
  const borders = useMemo(
    () => findLikelySheetBorders(doc, effectiveMode === 'all' ? undefined : partIds),
    [doc, effectiveMode, partIds],
  );
  const borderInfo = borders.map((id) => {
    const c = scopeData.analysis.contourById.get(id);
    const e = c?.entity ?? doc.entities.find((x) => x.id === id);
    const bb = c ? c.bbox : e ? entityBBox(e, doc) : null;
    const size = bb && isBBoxValid(bb) ? `${Number((bb.maxX - bb.minX).toPrecision(5))} × ${Number((bb.maxY - bb.minY).toPrecision(5))} ${units}` : '';
    const srcEnts = c ? c.sourceEntityIds.map((sid) => doc.entities.find((x) => x.id === sid)).filter(Boolean) as CadEntity[] : e ? [e] : [];
    const locked = srcEnts.some((ent) => !!doc.layers.find((l) => l.name === ent.layer)?.locked);
    const at = bb && isBBoxValid(bb) ? `${tr('at', 'ved')} ${Number(bb.minX.toPrecision(6))}, ${Number(bb.minY.toPrecision(6))}` : '';
    return { id, size, at, locked, layer: e?.layer ?? '' };
  });
  const movableBorders = borderInfo.filter((b) => !b.locked).map((b) => b.id);
  const firstMovable = borderInfo.find((b) => !b.locked);
  const moveBordersToDefpoints = (ids: string[]) =>
    onApplyDoc(
      (d) => ({ ...moveToDefpoints(d, ids), modifiedAt: new Date().toISOString() }),
      camBordersMovedLog(ids.length),
      undefined,
      (applied) => {
        if (mountedRef.current && applied) setStatusMsg(camMovedBordersText(ids.length, uiLang), 'ok');
      },
    );
  const referenceLayers = useMemo(() => referenceLayerOutlines(doc), [doc]);
  const pureReferenceLayers = useMemo(
    () => referenceLayers.filter((r) => CAM_NON_PART_LAYER_RE.test(r.layer)),
    [referenceLayers],
  );
  const skippedScope = useMemo(
    () => camSkippedScopeReasons(doc, effectiveMode === 'selection' ? selectedIds : null),
    [doc, effectiveMode, selectedIds],
  );
  const { fresh: freshKerf, stale: staleKerf, missing, embedded, active: kerfMode } = kerfScope(scopeData.kerfInfo, partIds);
  const embeddedWidths = embedded.map(id => scopeData.kerfInfo.get(id)!.width);
  const plateNote = __tr('Box Maker plates already include the kerf and are cut as drawn (not offset again).');
  const plateMismatch = __tr('Use the kerf of the box or make the box again for this cutter.');
  const kerfCount = freshKerf.length;
  const toolDiaDoc = toDocUnits(tool.diameterMm);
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
  // cnc-kun-huller-01: outlines whose kerf toolpath was made for a narrower bit that this bit does not fit belong to the
  // separate file of that bit, so the G-code of this bit leaves them out (counted and named like any outline too narrow).
  const narrowKerf = useMemo(
    () => narrowKerfLeftOut(doc, partIds, toolDiaDoc, scopeData.kerfInfo),
    [doc, partIds, toolDiaDoc, scopeData],
  );
  const tooSmall = useMemo(() => {
    const drillSet = new Set(drillIds);
    const skip = [...collapsedNoKerf, ...narrowKerf].filter((id) => !drillSet.has(id));
    return { drill: drillIds, skip, parts: skip.filter((id) => (depths.get(id) ?? 0) % 2 === 0).length, routerOnly: !kerfMode };
  }, [drillIds, collapsedNoKerf, narrowKerf, depths, kerfMode]);
  /** The left-out outlines by size ("8 × Ø4 mm"), real reasons (e.g. dog-bone bit mismatch), and fitting bits. */
  const leftOutSizeList = tooSmall.skip.length > 0 ? leftOutSizes(doc, tooSmall.skip) : [];
  const leftOutDetails = useMemo(
    () => (tooSmall.skip.length > 0 ? describeLeftOutOutlines(doc, tooSmall.skip, toolDiaDoc, units) : []),
    [doc, tooSmall.skip.join(','), toolDiaDoc, units], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const hasDogboneMismatch = leftOutDetails.some((d) => d.reason === 'dogbone_bit_too_large');
  const hasNonRoundLeftOut = leftOutDetails.some((d) => d.dia === null);
  const leftOutDetailsMsg = leftOutDetails.length > 0 ? camLeftOutDetailsText(leftOutDetails, toolDiaDoc, units, uiLang) : '';
  const leftOutSizesMsg = leftOutSizeList.length > 0 ? camLeftOutSizesText(leftOutSizeList, units, uiLang) : '';
  const leftOutRoundHolesOnly =
    tooSmall.skip.length > 0 &&
    tooSmall.parts === 0 &&
    leftOutSizeList.length > 0 &&
    leftOutSizeList.every((s) => s.dia !== null);
  const holeFileBit = useMemo(
    () => (tooSmall.skip.length > 0 ? fitBitForOutlines(doc, tooSmall.skip, tool.diameterMm) : null),
    [doc, tooSmall.skip.join(','), tool.diameterMm], // eslint-disable-line react-hooks/exhaustive-deps
  );
  /** Widest narrower bit that fits EVERY outline in scope (including left-out dog-bone cutouts or small holes). */
  const fitAllBit = useMemo(
    () => (tooSmall.skip.length > 0 ? fitBitForOutlines(doc, partIds, tool.diameterMm) : null),
    [doc, partIds.join(','), tool.diameterMm, tooSmall.skip.length], // eslint-disable-line react-hooks/exhaustive-deps
  );
  // Reset deliberate partial-export opt-in whenever skipped outlines or bit diameter change
  useEffect(() => {
    setConfirmedLeftOut(false);
    setLeftOutHighlighted(false);
  }, [tooSmall.skip.join(','), toolDiaDoc]); // eslint-disable-line react-hooks/exhaustive-deps
  /** Laser / plasma: in kerf mode, outlines too narrow for the step 3 cutter are left out of the file (a laser cannot drill). */
  const fileSkip = useMemo(() => (kerfMode ? collapsedNoKerf : []), [kerfMode, collapsedNoKerf]);
  const collapsedSet = new Set(collapsedNoKerf);
  const drillSet = new Set(drillIds);
  // In kerf mode every other outline must have a toolpath; for the G-code a drilled hole needs none
  const noKerfFile = missing.filter(id => !collapsedSet.has(id));
  const noKerf = noKerfFile.filter((id) => !drillSet.has(id));
  const hiddenKerf = doc.entities.filter((e) => e.camKerf && e.layer.toUpperCase() === CAM_KERF_LAYER && !isEntityVisible(e, doc)).length;
  // Kerf toolpaths that run closer than the cutter radius to another outline would cut into that neighbour
  const interference = useMemo(() => findCutterInterference(doc, freshKerf), [doc, freshKerf.join(',')]); // eslint-disable-line react-hooks/exhaustive-deps
  // The same outline drawn twice on top of itself would be cut twice (router and laser file alike)
  const duplicates = useMemo(() => findDuplicateOutlines(doc, partIds), [doc, partIds.join(',')]); // eslint-disable-line react-hooks/exhaustive-deps
  const duplicateMsg = duplicates.length > 0 ? camDuplicateOutlinesText(duplicates.length, uiLang) : null;
  // cam-tommer-afstand-01: after 2D Nesting, are the packed parts far enough apart for the router bit (2 × bit with
  // holding tabs)? Said as soon as the Studio opens, with the numbers, before the user sets up the rest.
  const routerNeed = routerGapNeed(toolDiaDoc, holdingTabs);
  const nestGap = useMemo(
    () => (cutter === 'tool' ? checkNestGap(doc, partIds, routerNeed) : null),
    [doc, partIds.join(','), routerNeed, cutter], // eslint-disable-line react-hooks/exhaustive-deps
  );
  /** The gap to nest with for this bit (rounded up to one a user types, never below the laser gap). */
  const routerGap = routerPartSpacing(units, toolDiaDoc, holdingTabs);
  const nestAgain = useMemo(
    () => (nestGap?.tooClose ? nestAgainRequest(doc, partIds, routerGap) : null),
    [nestGap, doc, partIds.join(','), routerGap], // eslint-disable-line react-hooks/exhaustive-deps
  );
  /** A narrower bit of the library that fits the gap the parts have (null when the bit in use is already the widest). */
  const fitBitFor = (gap: number) => {
    const t = fitRouterToolFor(gap, holdingTabs, units);
    return t && t.id !== tool.id && t.diameterMm < tool.diameterMm ? t : null;
  };
  const nestGapBit = nestGap?.tooClose && nestGap.gap !== null ? fitBitFor(nestGap.gap) : null;
  const rememberBitChoice = (diaMm: number, prefUnit: 'mm' | 'in') => {
    const rec = rememberCamBitMm(diaMm, prefUnit, units);
    if (rec) bitSeqRef.current = rec.seq;
  };
  const applyToolDescriptor = (next: CamToolPreset) => {
    setStepDown(Number((next.stepDownMm * toolUnitK).toFixed(3)));
    setFeedRate(Math.round(next.feedRateMmMin * toolUnitK));
    setSpindleRpm(next.spindleRpm);
  };
  const selectBitByDiameterMm = (diaMm: number, prefUnit: 'mm' | 'in' = camGcodeUnit) => {
    const matched = matchLibraryRouterTool(diaMm, prefUnit);
    if (matched && toDocUnits(matched.diameterMm) === toDocUnits(diaMm)) {
      setCamToolId(matched.id);
      applyToolDescriptor(matched);
      rememberBitChoice(matched.diameterMm, prefUnit);
      return matched;
    }
    const customTool = makeCustomRouterTool(diaMm, prefUnit);
    setCamToolId('custom');
    setCustomBitUnit(prefUnit);
    setCustomBitDia(prefUnit === 'in' ? Number((diaMm / 25.4).toFixed(4)) : Number(diaMm.toFixed(3)));
    applyToolDescriptor(customTool);
    rememberBitChoice(diaMm, prefUnit);
    return customTool;
  };
  const useBit = (id: string) => {
    setCamToolId(id);
    resetToolDefaults(id);
    const chosen = ROUTER_TOOLS.find((t) => t.id === id);
    if (chosen) rememberBitChoice(chosen.diameterMm, camGcodeUnit);
  };
  /** 1-click fix for K2: switch the job to a bit that cuts ALL outlines, and update step 3 kerf paths if active. */
  const switchToFittingBit = (bit: CamToolPreset) => {
    const prefUnit: 'mm' | 'in' = camGcodeUnit;
    selectBitByDiameterMm(bit.diameterMm, prefUnit);
    setCutter('tool');
    setPendingReapply(false);
    const nextDiaDoc = toDocUnits(bit.diameterMm);
    if (kerfMode && partIds.length > 0) {
      const plan = planKerfToolpaths(doc, partIds, nextDiaDoc);
      if (kerfPlanChangesDoc(plan)) {
        const nextSel = resolveSelectionAfterKerfReplace(doc, selectedIds, plan);
        onApplyDoc(
          (d) => ({ ...applyKerfToolpathPlan(d, plan), modifiedAt: new Date().toISOString() }),
          camKerfCompLog(plan.result.outerCompensated, plan.result.innerCompensated, nextDiaDoc, units, CAM_KERF_LAYER),
          nextSel,
          (applied) => {
            if (mountedRef.current && applied) {
              setStatusMsg(camSwitchedFittingBitText(nextDiaDoc, units, true, uiLang), 'ok');
            }
          },
        );
        return;
      }
    }
    setStatusMsg(camSwitchedFittingBitText(nextDiaDoc, units, false, uiLang), 'ok');
  };
  /** The G-code export stopped because a cut would remove a neighbour's holding tabs: which parts, how far apart. */
  const [tabClash, setTabClash] = useState<{ ids: string[]; gap: number; sheet: number | null } | null>(null);
  /** Export-time safety net: sheet-zeroed export was blocked because a cut leaves the sheet or the origin is uncertain. */
  const [unsafeSheetExport, setUnsafeSheetExport] = useState<{ kind: 'gcode' | 'dxf' | 'svg'; issues: SheetExportIssue[]; unitsLabel: string } | null>(null);
  /** The banner text: sheets, the gap, the bit and the gap needed. */
  const nestGapMsg = nestGap?.tooClose && nestGap.gap !== null
    ? `${nestGap.sheets.map((n) => camSheetName(n, uiLang)).join(', ')}: ${camNestGapText(nestGap.gap, toolDiaDoc, routerGap, units, holdingTabs > 0, uiLang)}`
    : null;
  // Kerf toolpaths cut into a neighbour: after nesting say it with the numbers (same as the banner), else in general
  const interferenceMsg = interference.length > 0 ? nestGapMsg ?? camInterferenceText(interference.length, uiLang) : null;
  // A CAM_KERF curve without a verified source is not evidence that the outline changed.
  // Never silently fall back to the original contours when the file lost its path links.
  const unlinked = !kerfMode && partIds.length > 0 && (
    doc.entities.some(e => !e.camKerf && e.layer.toUpperCase() === CAM_KERF_LAYER) ||
    (productionDataDropped(doc) && doc.layers.some(l => l.name.toUpperCase() === CAM_KERF_LAYER))
  );
  const staleMsg = unlinked ? camNoKerfOnTheLineText(camOnTheLineText(toolDiaDoc, units, uiLang), uiLang)
    : staleKerf.length > 0 ? camStaleKerfText(staleKerf.length, uiLang) : null;
  const missingMsg = (n: number) => camMissingKerfText(n, uiLang);
  /** Why the job cannot be cut as shown (null = OK): router G-code … */
  const kerfBlocker = staleMsg ?? (noKerf.length > 0 ? missingMsg(noKerf.length) : null) ?? interferenceMsg;
  /** … and the laser / plasma file (it cannot drill, so drilled holes need a toolpath too). */
  const fileKerfBlocker = staleMsg ?? (noKerfFile.length > 0 ? missingMsg(noKerfFile.length) : null) ?? interferenceMsg;
  const onLineCount = partIds.filter((id) => !scopeData.kerfInfo.get(id)?.fresh && !drillSet.has(id) && !tooSmall.skip.includes(id)).length;
  /** Router without kerf toolpaths and without G41/G42: the bit runs ON the outline, so parts come out undersized. */
  const onTheLine = kerfCount === 0 && !kerfMode && (camComp === 'none' || !compSupported) && onLineCount > 0;
  const onTheLineMsg = camOnTheLineText(toolDiaDoc, units, uiLang);
  const narrowKerfSet = new Set(narrowKerf);
  // Toolpaths of the outlines this bit leaves out are never cut by it, so their (narrower) width is no error here
  const kerfWidthsInScope = freshKerf.filter((id) => !narrowKerfSet.has(id)).map((id) => scopeData.kerfInfo.get(id)!.width);
  const fmtW = (ws: number[], digits = 4) => [...new Set(ws.map((w) => Number(w.toPrecision(digits))))].join(' / ');
  /** Router G-code: kerf toolpaths must be made for the bit that cuts them (shared 0.001 mm tolerance), and never offset twice by G41/G42. */
  const kerfWidthWrong = kerfWidthsInScope.some((w) => !kerfWidthMatches(w, toolDiaDoc, units));
  const plateBitWrong = embeddedWidths.some(w => !kerfWidthMatches(w, toolDiaDoc, units));
  const plateFileWrong = embeddedWidths.some(w => !kerfWidthMatches(w, kerfW, units));
  const gcodeBlocker =
    kerfWidthWrong
      ? camKerfWidthWrongText(fmtW(kerfWidthsInScope), toolDiaDoc, units, uiLang) + (plateBitWrong ? ' ' + plateMismatch : '')
      : camComp !== 'none' && compSupported && kerfCount > 0
        ? camDoubleCompText(camComp, uiLang)
        : null;
  const uniqueKerfWidthsInScope = [...new Set(kerfWidthsInScope.map((w) => Number(w.toPrecision(4))))];
  const singleKerfWidthInScope = uniqueKerfWidthsInScope.length === 1 && uniqueKerfWidthsInScope[0] > 0 ? uniqueKerfWidthsInScope[0] : null;
  // Clear pending Re-apply confirmation whenever bit or mismatch changes
  useEffect(() => {
    setPendingReapply(false);
  }, [kerfWidthWrong, toolDiaDoc, camToolId]);
  const fileKerfWidths = freshKerf.map((id) => scopeData.kerfInfo.get(id)!.width);
  /** Laser / plasma / router file: the same 0.001 mm rule as the G-code (a 1 % margin let Ø3 → Ø3.01 through). */
  const fileBlocker = fileKerfWidths.some((w) => !kerfWidthMatches(w, kerfW, units))
    ? camFileKerfWidthText(fmtW(fileKerfWidths, 6), Number(kerfW.toPrecision(6)), units, uiLang) + (plateFileWrong ? ' ' + plateMismatch : '')
    : null;
  const kerfWarning = kerfBlocker ?? (kerfWidthWrong ? gcodeBlocker : cutter === 'tool' ? null : fileBlocker);
  const pointIds = useMemo(
    () =>
      camDrill === 'none'
        ? []
        : doc.entities
            .filter((e) => e.type === 'point' && isCamPartCandidate(doc, e) &&
              (effectiveMode === 'all' || (effectiveMode === 'sheets' ? e.nestCopy?.role === 'part' : selectedIds.has(e.id))))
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

  const expandContourToEntityIds = (ids: readonly string[]): string[] => {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const id of ids) {
      const c = scopeData.analysis.contourById.get(id);
      const members = c ? c.sourceEntityIds : [id];
      for (const sid of members) {
        if (!seen.has(sid)) {
          seen.add(sid);
          out.push(sid);
        }
      }
    }
    return out;
  };

  const zoomTo = (ids: readonly string[]) => {
    if (!onZoomWindow) return;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const id of expandContourToEntityIds(ids)) {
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
    const entIds = expandContourToEntityIds(ids);
    onClose();
    onSelectEntities?.(entIds);
    zoomTo(entIds);
  };

  /**
   * cnc-kun-huller-01: "Make a separate file for the 8 holes with a narrower bit". Selects exactly the outlines this bit
   * leaves out and the widest bit that fits them; with kerf toolpaths it also makes theirs for that bit. The first
   * file keeps leaving them out (they now have the narrower bit's toolpaths), so the two files cut everything once.
   */
  const makeHoleFile = () => {
    if (!holeFileBit || !onSelectEntities) return;
    const ids = [...tooSmall.skip];
    const bit = toDocUnits(holeFileBit.diameterMm);
    const otherBit = toolDiaDoc;
    // True-size holes: kerf toolpaths for the new bit, unless the controller compensates (G41/G42) itself
    const withKerf = !(camComp !== 'none' && compSupported);
    selectBitByDiameterMm(holeFileBit.diameterMm, camGcodeUnit);
    setCutter('tool');
    setCutRefOutlines(false);
    setScopeMode('selection');
    const ready = () => setStatusMsg(camHoleFileReadyText(ids.length, bit, otherBit, units, withKerf ? CAM_KERF_LAYER : null, uiLang), 'ok');
    if (!withKerf) {
      onSelectEntities(ids);
      ready();
      return;
    }
    const plan = planKerfToolpaths(doc, ids, bit);
    onApplyDoc(
      (d) => ({ ...applyKerfToolpathPlan(d, plan), modifiedAt: new Date().toISOString() }),
      camKerfCompLog(plan.result.outerCompensated, plan.result.innerCompensated, bit, units, CAM_KERF_LAYER),
      new Set(ids),
      (applied) => {
        if (mountedRef.current && applied) ready();
      },
    );
  };

  const runCanvasCommand = (cmd: string) => {
    if (bitDiaValid) rememberBitChoice(tool.diameterMm, camToolId === 'custom' ? customBitUnit : camGcodeUnit);
    onClose();
    // Same scope as the Studio: the selection, or the whole drawing when "All parts" is chosen
    // (Dog-bones get the resolved parts incl. their holes; the doctor / cut list also see selected loose lines)
    onRunCommand(
      cmd,
      effectiveMode === 'selection'
        ? cmd === 'DOGBONE'
          ? expandContourToEntityIds([...partIds, ...scopeData.selOpen])
          : [...new Set([...selectedIds, ...expandContourToEntityIds(partIds)])]
        : cmd === 'DOGBONE'
          ? expandContourToEntityIds([...partIds])
          : effectiveMode === 'sheets'
            ? [...expandContourToEntityIds(partIds), ...openIds]
            : [],
      cmd === 'DOGBONE' ? { mode: effectiveMode, cutRefOutlines } : undefined,
    );
  };

  // The drawing-coordinate alternative is a different program, never an immediate download.
  const [recovery, setRecovery] = useState<{ entities: CadDocument['entities']; scope: string } | null>(null);
  const scope = JSON.stringify([effectiveMode, cutIds]);
  const useDrawingCoords = recovery?.entities === doc.entities && recovery.scope === scope;
  if (recovery && !useDrawingCoords) setRecovery(null);
  const gcodeJobs = useMemo(() => cutJobs(
    useDrawingCoords ? { sheets: [], rest: [...cutIds] } : splitCutByNestSheet(doc, cutIds), cutIds,
  ), [doc, cutIds, useDrawingCoords]);
  const through = reachesBottom(cutDepth, sheetThickness);
  const work = useMemo(() => gcodeJobs.map(job => measureWork(doc, job.ids, depthById, toolDiaDoc, UNIT_TO_MM[units])),
    [doc, gcodeJobs, depthById, toolDiaDoc, units]);
  const freeJob = gcodeJobs.findIndex(j => j.sheet === null);
  const stock = work[freeJob]?.box;
  const zero = useDrawingCoords ? { name: 'drawing' as const, x: 0, y: 0 }
    : stock && zeroChoice ? workOrigin(stock, zeroChoice) : undefined;
  const loose = through || sheetThickness === null ? work.flatMap((w, index) =>
    w.loose.map(part => {
      const job = gcodeJobs[index];
      const origin = job.sheet === null ? zero : job.origin;
      return { ...part, sheet: job.sheet, x: (part.box.minX + part.box.maxX) / 2 - (origin?.x ?? 0),
        y: (part.box.minY + part.box.maxY) / 2 - (origin?.y ?? 0) };
    })) : [];
  const looseKey = JSON.stringify([useDrawingCoords, cutIds, loose.map(p => p.id), cutDepth, sheetThickness, toolDiaDoc, camDrill]);
  const [choice, setChoice] = useState<{ key: string; entities: CadDocument['entities']; hold: boolean } | null>(null);
  const hold = choice && choice.key === looseKey && choice.entities === doc.entities ? choice.hold : null;
  if (choice && hold === null) setChoice(null);
  const innerTabs = hold ? new Set(loose.map(x => x.id)) : undefined;
  const customTabs = !!(zero || innerTabs || tabWidth !== undefined || tabHeight !== undefined);
  const gcodeOptions = () => ({
    tabWidth, tabHeight, innerTabs,
    // With no thickness the export confirmation explicitly requires stock at least this thick.
    stockThickness: sheetThickness ?? cutDepth,
    cutDepth,
    stepDown,
    feedRate,
    spindleRpm,
    holdingTabs,
    units: camGcodeUnit,
    postProcessor: camPost,
    toolNumber: tool.toolNumber,
    toolName: tool.name,
    toolDiameter: camGcodeUnit === 'in' ? tool.diameterMm / 25.4 : tool.diameterMm,
    plungeRate: Math.round(tool.plungeRateMmMin * toolUnitK),
    cutterComp: camComp,
    drillCycle: camDrill,
    arcs,
    depthById,
  });
  // cam-plader-nulpunkt-01: after 2D Nesting every sheet is its own file, zeroed at the sheet's lower-left corner
  // (the split and the names of Nesting Studio's own sheet export). Without a nest there is one job, exactly as before.
  const fileJobs = useMemo(() => cutJobs(splitCutByNestSheet(doc, fileCutIds), fileCutIds), [doc, fileCutIds]);
  const [simJobIdx, setSimJobIdx] = useState(0);
  const simJobIndex = Math.min(simJobIdx, gcodeJobs.length - 1);
  const simJob = gcodeJobs[simJobIndex];
  const originNoteOf = (jobs: readonly CutJob[]) => {
    const sheets = jobs.flatMap((j) => (j.sheet === null ? [] : [j.sheet]));
    const rest = sheets.length > 0 ? (jobs.find((j) => j.sheet === null)?.ids.length ?? 0) : 0;
    return camOriginNoteText(sheets, rest, jobs.filter((j) => j.sheet !== null && !j.origin).map((j) => j.sheet!), uiLang);
  };
  const zeroLabels = {
    bottomLeft: __tr('Lower left'), bottomRight: __tr('Lower right'),
    topLeft: __tr('Upper left'), topRight: __tr('Upper right'),
    center: __tr('Part center'), drawing: __tr('Drawing (0,0)'),
  };
  const zeroText = zeroLabels[!useDrawingCoords && zero && zeroChoice ? zeroChoice : 'drawing'];
  const originNote = !cutIds.length ? '' : !zero ? originNoteOf(gcodeJobs)
    : [freeJob > 0 ? originNoteOf(gcodeJobs.slice(0, freeJob)) : '', 'X0 Y0 · ' + zeroText].filter(Boolean).join(' ');
  const hasSheetJobs = (jobs: readonly CutJob[]) => jobs.some((j) => j.sheet !== null);
  const baseName = doc.name.replace(/\W+/g, '_');
  /** Drawing units → G-code units. */
  const docToOut = UNIT_TO_MM[units] / (camGcodeUnit === 'in' ? 25.4 : 1);
  const num = (v: number) => Number(v.toFixed(3));
  /** One job as G-code: a sheet's parts moved so that its lower-left corner is X0 Y0. */
  // cnc-kun-huller-01: the outlines this bit leaves out, per file (after nesting: per sheet), for the file's header
  const skipSplit = useMemo(() => splitCutByNestSheet(doc, tooSmall.skip), [doc, tooSmall.skip]);
  const leftOutOf = (job: CutJob): readonly string[] => {
    if (!hasSheetJobs(gcodeJobs)) return tooSmall.skip;
    if (job.sheet === null) return skipSplit.rest;
    return skipSplit.sheets.find((x) => x.sheet === job.sheet! - 1)?.ids ?? [];
  };
  const jobGcode = (job: CutJob) => {
    const left = leftOutOf(job);
    const leftDetails = left.length > 0 ? describeLeftOutOutlines(doc, left, toolDiaDoc, units) : [];
    return exportDocumentToGcode(job.origin ? sheetLocalCutDoc(doc, job.ids, job.origin) : doc, job.ids, {
      ...gcodeOptions(),
      workZero: job.sheet === null ? zero : customTabs && job.origin ? { name: 'sheet', x: 0, y: 0 } : undefined,
      leftOut: {
        count: left.length,
        sizes: leftOutHeaderText(leftOutSizes(doc, left), docToOut, camGcodeUnit, leftDetails),
      },
    });
  };
  /**
   * The export's reason in the user's language when a cut would remove a neighbour's holding tabs (K2): which sheet,
   * how far apart the two parts are and what the bit needs; the two parts can then be shown on the canvas.
   */
  const explainGcodeError = (job: CutJob, res: GcodeExportResult): string => {
    if (res.invalidTabs) return __tr('Tabs do not fit. Reduce their width, height or count.');
    if (!res.tabClash) return res.error ?? '';
    const byId = new Map(doc.entities.map((e) => [e.id, e]));
    const src = (id: string) => byId.get(id)?.camKerf?.sourceId ?? id;
    const ids = [src(res.tabClash.tabId), src(res.tabClash.cutId)];
    const gap = outlineGap(doc, ids[0], ids[1]) ?? 0;
    setTabClash({ ids, gap, sheet: job.sheet });
    return camTabClashText(job.sheet, gap, toolDiaDoc, routerGap, units, uiLang);
  };
  /** "⚠ Sheet 2: the cut reaches outside …" when a sheet's cut leaves the sheet (`k` converts the sheet size). */
  const offSheetText = (job: CutJob, ext: ReturnType<typeof cutExtent>, k: number, unitLabel: string, tol: number) => {
    if (job.sheet === null || !job.origin || !job.size || !ext || extentOnSheet(ext, job.size.w * k, job.size.h * k, tol)) return null;
    return camOffSheetText(job.sheet, num(job.size.w * k), num(job.size.h * k), unitLabel, num(ext.minX), num(ext.maxX), num(ext.minY), num(ext.maxY), uiLang);
  };
  const gcodeTol = camGcodeUnit === 'in' ? 0.0005 : 0.01;
  // The download includes every sheet. Changing only the sheet being previewed is harmless.
  // Immutable entity revisions catch edits, Undo and re-generated paths even with identical IDs.
  const programKey = JSON.stringify([
    units, effectiveMode, partIds, cutIds, tooSmall.skip, cutter, kerfW, camToolId, customBitUnit,
    zero, useDrawingCoords, hold, tabWidth, tabHeight, sheetThickness,
    { ...gcodeOptions(), depthById: [...depthById] },
  ]);
  const innerRef = useRef<HTMLButtonElement>(null);
  const riskRef = useRef<HTMLInputElement>(null);
  const [accepted, setAccepted] = useState<{ key: string; entities: CadDocument['entities'] } | null>(null);
  const riskAccepted = accepted?.key === programKey && accepted.entities === doc.entities;
  if (accepted && !riskAccepted) setAccepted(null);
  // Generate from the same immutable job as export. Scrubbing or zooming never rebuilds it.
  const programs = useMemo(() => gcodeJobs.map(job => {
    const res = jobGcode(job);
    return { job, res, sim: res.error ? null : simulateGcodeToolpath(res.gcode) };
  }), [doc, programKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const overview = programs[simJobIndex]?.sim;
  const confirmTabStock = sheetThickness === null && programs.some(p => p.sim?.segments.some(s => s.tab));
  const range = (b: GcodeSimulationResult['bbox']) => {
    const n = (v: number) => Number(v.toFixed(camGcodeUnit === 'in' ? 4 : 3));
    return `X ${n(b.minX)} … ${n(b.maxX)} · Y ${n(b.minY)} … ${n(b.maxY)} ${camGcodeUnit}`;
  };
  const ext = freeJob >= 0 ? cutExtent(programs[freeJob].sim?.segments ?? []) : null;
  const unsure = freeJob >= 0 && (!stock || ((!zero || zero.name === 'drawing') && (stock.minX > 0 || stock.minY > 0 || stock.maxX < 0 || stock.maxY < 0)));
  const outside = stock && ext && !extentOnSheet({
    minX: ext.minX + ((zero?.x ?? 0) - stock.minX)*docToOut,
    maxX: ext.maxX + ((zero?.x ?? 0) - stock.minX)*docToOut,
    minY: ext.minY + ((zero?.y ?? 0) - stock.minY)*docToOut,
    maxY: ext.maxY + ((zero?.y ?? 0) - stock.minY)*docToOut,
  }, (stock.maxX-stock.minX)*docToOut, (stock.maxY-stock.minY)*docToOut, gcodeTol);
  const risk = useDrawingCoords || unsure || outside;
  const recoveryRef = useRef<HTMLButtonElement>(null);
  const travelSummaryRef = useRef<HTMLDivElement>(null);
  const changeCoordinates = (drawing: boolean) => {
    setRecovery(drawing ? { entities: doc.entities, scope } : null);
    setConfirmedLeftOut(false);
    setLeftOutHighlighted(false);
    setConfirmHighlighted(false);
    setChoicePrompt(null);
    setUnsafeSheetExport(null);
    setStatusText('');
    setCamSim(null);
    revealBlocker(travelSummaryRef);
  };
  const prompt = choicePrompt === 'waste' && loose.length && hold === null ? __tr('Choose how to hold the cutouts.')
    : choicePrompt === 'travel' && risk && !riskAccepted ? __tr('Check XY zero and travel before export.') : null;
  if (choicePrompt && !prompt) setChoicePrompt(null);
  const [confirmation, setConfirmation] = useState<{
    programKey: string; entities: CadDocument['entities']; sheetThickness: number | null;
  } | null>(null);
  const confirmedToolDepth = confirmation !== null && confirmation.programKey === programKey
    && confirmation.entities === doc.entities && confirmation.sheetThickness === sheetThickness;
  // Discard the old approval during render, so returning to its values cannot revive it.
  if (confirmation && !confirmedToolDepth) setConfirmation(null);
  const jobKey = `${simJob?.sheet ?? ''}|${doc.modifiedAt ?? ''}|${doc.entities.length}|${programKey}`;
  const previewRef = useRef<HTMLDivElement>(null);
  const revealResult = () => requestAnimationFrame(() => previewRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
  const simStale = Boolean(camSim && camSim.key !== jobKey);
  // A clash or unsafe-sheet block belongs to the job it was found in: changed settings or drawing take it away
  useEffect(() => {
    setTabClash(null);
    setUnsafeSheetExport(null);
  }, [jobKey]);
  const cutDepthInputRef = useRef<HTMLInputElement>(null);
  const toolDiaOut = Number((camGcodeUnit === 'in' ? tool.diameterMm / 25.4 : tool.diameterMm).toFixed(4));
  const camMsg = prompt ?? (confirmHighlighted
    ? camConfirmToolDepthRequiredText(tool.toolNumber, toolDiaOut, cutDepth, camGcodeUnit, uiLang)
    : statusText);
  const plannedPasses = camPassCount(cutDepth, stepDown);
  const depthCmp = compareCutDepthToSheet(cutDepth, sheetThickness, camGcodeUnit);
  const cutFeatures = cutIds.some(id => (depthById.get(id) ?? 0) % 2 === 1) || (cutOpen && openIds.length > 0) || pointIds.length > 0;
  const cutDepthError = Number.isFinite(cutDepth) && cutDepth > 0
    ? ''
    : tr('Enter a cut depth greater than 0.', 'Indtast en skæredybde større end 0.');
  const validateBitDia = () => {
    if (bitDiaValid) return true;
    setCamSim(null);
    setStatusMsg(bitDiaError, 'warn');
    customBitInputRef.current?.focus();
    customBitInputRef.current?.scrollIntoView({ block: 'center' });
    return false;
  };
  const validateCutDepth = () => {
    if (!validateBitDia()) return false;
    if (!cutDepthError) return true;
    setCamSim(null);
    setStatusMsg('', 'ok');
    cutDepthInputRef.current?.focus();
    cutDepthInputRef.current?.scrollIntoView({ block: 'center' });
    return false;
  };

  const compensationNote = (comp: 'G41' | 'G42') => camCompensationNoteText(comp, uiLang);
  const runSimulation = (gcode: string, sheet: number | null = null) => {
    const sim = simulateGcodeToolpath(gcode);
    const comp = gcode.match(/^(G41|G42)\b/m)?.[1];
    setCamSim({ sim, zeroLabel: sheet === null ? zeroText : simJob?.origin ? zeroLabels.bottomLeft : zeroLabels.drawing, key: jobKey, comp: comp === 'G41' || comp === 'G42' ? comp : null, sheet });
    setCamSimStep(sim.segments.length);
    setView(null);
    return sim;
  };

  const selectedDrillPoints = doc.entities.filter((e) => e.type === 'point' && selectedIds.has(e.id) && isCamPartCandidate(doc, e)).length;
  const openPathLabel = (n: number) => tr(n === 1 ? 'open path' : 'open paths', n === 1 ? 'åben bane' : 'åbne baner');
  const chooseDrillCycle = camChooseDrillCycleText(selectedDrillPoints, uiLang);
  /** Selected TEXT / MTEXT on a marking layer: never cut (NC, DXF and SVG alike). Said in the studio and every receipt. */
  const skippedTextMsg = effectiveMode === 'selection' && skippedScope.markingTexts > 0
    ? camSkippedMarkingTextText(skippedScope.markingTexts, uiLang)
    : null;
  const emptyScopeDetail = () => {
    const reasons: string[] = [];
    if (skippedScope.blocks > 0) reasons.push(camSkippedBlocksText(skippedScope.blocks, uiLang));
    if (skippedScope.markingLayers.length > 0) reasons.push(camSkippedMarkingNoteText(skippedScope.markingLayers, uiLang));
    if (skippedTextMsg) reasons.push(skippedTextMsg);
    return reasons.join(' ');
  };
  const nothingToCut = () => {
    if (effectiveMode === 'selection' && selectedDrillPoints > 0 && camDrill === 'none') return chooseDrillCycle;
    const detail = emptyScopeDetail();
    const base = effectiveMode === 'selection'
      ? tr('The selection has nothing to cut. Select part outlines or open paths, or choose "All parts in the drawing".', 'Markeringen indeholder ingen skærebaner. Markér emneomrids eller åbne baner, eller vælg Alle emner i tegningen.')
      : tr('Nothing to cut: draw closed part outlines (open paths need "Also cut open paths").', 'Ingen skærebaner. Tegn lukkede emneomrids, eller vælg at medtage åbne baner.');
    return detail ? `${base} ${detail}` : base;
  };

  const simulate = () => {
    setTabClash(null);
    if (!validateCutDepth()) return;
    if (cutIds.length === 0) {
      setCamSim(null);
      setStatusMsg(nothingToCut(), 'warn');
      return;
    }
    if (kerfBlocker || gcodeBlocker) {
      setCamSim(null);
      setStatusMsg(`${tr('Not simulated', 'Simulering stoppet')}. ${kerfBlocker ?? gcodeBlocker}`, 'warn');
      return;
    }
    // After nesting the chosen sheet is simulated on its own: preview, distances and time are for that file
    const job = simJob;
    const res = programs[simJobIndex].res;
    if (res.error) {
      setCamSim(null);
      setStatusMsg(`${tr('Simulation blocked', 'Simulering stoppet')}. ${explainGcodeError(job, res)}`, 'warn');
      return;
    }
    const sim = runSimulation(res.gcode, job.sheet);
    const text = camSimulatedText(
      res.pathCount, res.passCount, sim.totalCutDistance.toFixed(0), sim.totalRapidDistance.toFixed(0), sim.units, onTheLine ? onTheLineMsg : null, uiLang,
    );
    const off = offSheetText(job, cutExtent(sim.segments), docToOut, camGcodeUnit, gcodeTol);
    const selBlocksNote = effectiveMode === 'selection' && skippedScope.blocks > 0 ? camSkippedBlocksText(skippedScope.blocks, uiLang) : null;
    setStatusMsg([hasSheetJobs(gcodeJobs) ? `${camSheetName(job.sheet, uiLang)}: ${text}` : text, ...(off ? [off] : []), ...(selBlocksNote ? [selBlocksNote] : [])].join(' '), off || tooSmall.skip.length > 0 ? 'warn' : 'ok');
    revealResult();
  };

  /** Narrow outlines left out, per sheet after nesting (they are in no file). */
  const skippedNarrowParts = (jobs: readonly CutJob[], skip: readonly string[], text: (n: number) => string) => {
    if (skip.length === 0) return [] as string[];
    if (!hasSheetJobs(jobs)) return [text(skip.length)];
    return cutJobs(splitCutByNestSheet(doc, skip), skip).map((j) => `${camSheetName(j.sheet, uiLang)}: ${text(j.ids.length)}`);
  };

  const statusRef = useRef<HTMLDivElement>(null);
  const bitRef = useRef<HTMLSelectElement>(null);
  const cutterRef = useRef<HTMLSelectElement>(null);
  const kerfActionRef = useRef<HTMLButtonElement>(null);
  const fileReapplyRef = useRef<HTMLButtonElement>(null);
  const pathWarningRef = useRef<HTMLElement>(null);
  const updatePathsRef = useRef<HTMLButtonElement>(null);
  const clashRef = useRef<HTMLButtonElement>(null);
  const scopeRef = useRef<HTMLInputElement>(null);
  const openPathsRef = useRef<HTMLInputElement>(null);
  const drillRef = useRef<HTMLSelectElement>(null);
  const tabClashRef = useRef<HTMLButtonElement>(null);
  const revealBlocker = (target: React.RefObject<HTMLElement | null>, explanation = target) => {
    // Wait for the message (and possibly its action) to mount before measuring the scroll area.
    requestAnimationFrame(() => {
      const field = target.current ?? statusRef.current;
      const details = field?.closest('details');
      if (details) details.open = true;
      field?.focus({ preventScroll: true });
      (explanation.current ?? field)?.scrollIntoView({ block: 'center' });
    });
  };

  const exportGcode = () => {
    setTabClash(null);
    setUnsafeSheetExport(null);
    if (!validateCutDepth()) return;
    if (cutIds.length === 0) {
      setStatusMsg(nothingToCut(), 'warn');
      revealBlocker(effectiveMode === 'selection'
        ? selectedDrillPoints > 0 && camDrill === 'none' ? drillRef : scopeRef
        : openIds.length > 0 ? openPathsRef : statusRef);
      return;
    }
    if (kerfBlocker || gcodeBlocker) {
      setStatusMsg(camGcodeBlockedText((kerfBlocker ?? gcodeBlocker)!, uiLang), 'warn');
      if (!kerfBlocker) revealBlocker(plateBitWrong ? bitRef : kerfActionRef);
      else if (staleMsg || noKerf.length) revealBlocker(updatePathsRef, pathWarningRef);
      else revealBlocker(clashRef);
      return;
    }
    const results = programs;
    const failed = results.find((r) => r.res.error);
    if (failed) {
      setStatusMsg(camGcodeBlockedText(explainGcodeError(failed.job, failed.res), uiLang), 'warn');
      revealBlocker(failed.res.tabClash ? tabClashRef : statusRef);
      return;
    }
    const safety = checkProgramSheets(results, docToOut, toolDiaDoc * docToOut / 2, gcodeTol);
    if (!safety.ok) {
      setUnsafeSheetExport({ kind: 'gcode', issues: safety.issues, unitsLabel: camGcodeUnit });
      setStatusMsg(camSheetSafetyBlockedText(safety.issues, camGcodeUnit, uiLang), 'warn');
      revealBlocker(recoveryRef, statusRef);
      return;
    }
    if (!confirmedToolDepth) {
      setStatusText('');
      setCamMsgTone('warn');
      setConfirmHighlighted(true);
      revealBlocker(confirmToolDepthRef);
      return;
    }
    if (tooSmall.skip.length > 0 && !confirmedLeftOut) {
      setLeftOutHighlighted(true);
      setStatusMsg(camLeftOutExportBlockedText(tooSmall.skip.length, leftOutDetailsMsg || leftOutSizesMsg, uiLang), 'warn');
      revealBlocker(confirmLeftOutRef);
      return;
    }
    if (loose.length && hold === null) {
      setStatusMsg('', 'warn');
      setChoicePrompt('waste');
      revealBlocker(innerRef);
      return;
    }
    if (risk && !riskAccepted) {
      setStatusMsg('', 'warn');
      setChoicePrompt('travel');
      revealBlocker(riskRef);
      return;
    }
    // All failed programs returned above, so each download has its matching simulation.
    const sims = results.map(r => r.sim!);
    const files = results.map(({ job, res }) => ({ name: jobFileName(baseName, job, gcodeJobs, 'nc'), data: res.gcode }));
    const fileName = files.length === 1 ? files[0].name : nestSheetsZipName(baseName);
    if (files.length === 1) onDownloadText(fileName, files[0].data, 'text/plain', Boolean(onExportOutcome));
    else onDownloadText(fileName, createZipArchive(files), 'application/zip', Boolean(onExportOutcome));
    // Simulate the exported program (the chosen sheet) using the same interpreter as the Simulate button.
    const shown = results[Math.min(simJobIndex, results.length - 1)];
    runSimulation(shown.res.gcode, shown.job.sheet);
    const arcCount = results.reduce((a, r) => a + (r.res.gcode.match(/^G[23] /gm) ?? []).length, 0);
    const pathCount = results.reduce((a, r) => a + r.res.pathCount, 0);
    const passCount = Math.max(...results.map((r) => r.res.passCount));
    const format = camGcodeUnit === 'in' ? tr('G20 inch', 'G20 tommer') : 'G21 mm';
    const isPartial = tooSmall.skip.length > 0;
    const parts = [
      isPartial
        ? camGcodePartialExportedText(camPost.toUpperCase(), format, pathCount, passCount, tooSmall.skip.length, uiLang)
        : camGcodeExportedText(camPost.toUpperCase(), format, pathCount, passCount, arcCount, uiLang),
    ];
    if (useDrawingCoords) {
      parts.push(camUsedDrawingCoordsText(uiLang), camSavedAsText(fileName, uiLang));
    } else if (hasSheetJobs(gcodeJobs)) {
      parts.push(originNote, camSavedAsText(fileName, uiLang));
      parts.push(camPerFileText('gcode', results.map((r, i) => ({
        n: r.job.sheet,
        text: `${camToolpathCountText(r.res.pathCount, r.res.passCount, uiLang)}, ≈ ${formatMachineTime(sims[i].estimatedTimeSec)}`,
      })), uiLang));
    } else {
      parts.push(camSavedAsText(fileName, uiLang));
    }
    parts.push(...skippedNarrowParts(gcodeJobs, tooSmall.skip, (n) => camSkippedNarrowText(n, uiLang)));
    if (hasNonRoundLeftOut && leftOutDetailsMsg) parts.push(leftOutDetailsMsg);
    if (leftOutSizesMsg) parts.push(leftOutSizesMsg);
    if (tooSmall.drill.length > 0) parts.push(camDrilledText(tooSmall.drill.length, camDrill, uiLang));
    if (onTheLine) parts.push(camPartsOnTheLineText(onTheLineMsg, uiLang));
    if (duplicateMsg) parts.push(`⚠ ${duplicateMsg}`);
    // Open ends and double paths by the shared cut-path rules (kontrol-foer-eksport-laser): a warning, never a block.
    // A closed outline drawn twice is already said above.
    const cut = checkCutPaths(doc, new Set(cutIds));
    const cutWarning = camCutPathWarningText(cut.ends, duplicateMsg ? 0 : cut.doublePoints.length, uiLang);
    if (cutWarning) parts.push(cutWarning);
    if (!useDrawingCoords) {
      results.forEach((r, i) => {
        const off = offSheetText(r.job, cutExtent(sims[i].segments), docToOut, camGcodeUnit, gcodeTol);
        if (off) parts.push(off);
      });
    }
    if (effectiveMode === 'selection' && skippedScope.blocks > 0) parts.push(camSkippedBlocksText(skippedScope.blocks, uiLang));
    if (skippedTextMsg) parts.push(`⚠ ${skippedTextMsg}`);
    parts.push(tr('Dry-run the exported program above the sheet before the first real cut.', 'Prøvekør det eksporterede program over pladen før første snit.'));
    const gcodeFeedback = buildGcodeExportFeedback({
      fileName,
      post: camPost.toUpperCase(),
      unitLabel: format,
      pathCount,
      passCount,
      sheetCount: results.length,
      skippedCount: tooSmall.skip.length,
      detailLines: parts.slice(1),
      lang: uiLang,
    });
    onExportOutcome?.('GCODEOUT', gcodeFeedback);
    setStatusMsg(parts.join(' '), isPartial || skippedTextMsg ? 'warn' : 'ok');
    revealResult();
  };

  /** Laser / plasma: export exactly the cut scope (kerf toolpaths where present) as DXF or SVG for the cutter's software. */
  const exportCutFile = (kind: 'dxf' | 'svg', useDrawingCoords = false) => {
    setUnsafeSheetExport(null);
    const ids = new Set(fileCutIds);
    if (ids.size === 0) {
      setStatusMsg(nothingToCut(), 'warn');
      return;
    }
    if (fileKerfBlocker || fileBlocker) {
      setStatusMsg(camExportBlockedText((fileKerfBlocker ?? fileBlocker)!, uiLang), 'warn');
      // Same as the G-code: take the user to the one click that makes the toolpaths again.
      if (!fileKerfBlocker) revealBlocker(plateFileWrong ? cutter === 'tool' ? bitRef : cutterRef : fileReapplyRef);
      else if (staleMsg || noKerfFile.length) revealBlocker(updatePathsRef, pathWarningRef);
      else revealBlocker(clashRef);
      return;
    }
    const base = `${baseName}_cut`;
    const jobs: CutJob[] = useDrawingCoords
      ? [{ sheet: null, origin: null, size: null, ids: [...fileCutIds] }]
      : fileJobs;
    // After nesting: one file per sheet, zeroed at the sheet's lower-left corner (as Nesting Studio's own export)
    const built = jobs.map((job) => {
      const local = job.origin ? sheetLocalCutDoc(doc, job.ids, job.origin) : doc;
      const localAnalysis = analyzeCamContours(local);
      const localById = new Map(local.entities.map((e) => [e.id, e]));
      const exportEnts: CadEntity[] = [];
      for (const id of job.ids) {
        const ch = localAnalysis.contourById.get(id);
        if (ch && ch.chained) {
          exportEnts.push(ch.entity);
        } else {
          const e = localById.get(id);
          if (e && !e.isoLinkId) exportEnts.push(e);
        }
      }
      // Only the cut paths: no paper-space layouts (title blocks, viewports) in a laser / plasma file
      const cutDoc: CadDocument = {
        ...local,
        entities: exportEnts,
        layouts: doc.layouts.map((l) => ({ ...l, paperEntities: [], viewports: [] })),
        activeSpace: 'model',
      };
      const data = kind === 'dxf'
        ? writeDxf(withoutSurfaceMarks(cutDoc))
        // curves within 0.002 mm (the SVG exporter alone flattens big arcs by more than a laser kerf)
        : exportDocumentToSvg({ ...cutDoc, entities: densifyCurvesForCutFile(local, cutDoc.entities) }, { theme: 'light', background: false, minCoordinateDecimals: 8, constructionLines: false });
      let ext: ReturnType<typeof cutExtent> = null;
      for (const e of cutDoc.entities) {
        const bb = entityBBox(e, cutDoc);
        if (!isBBoxValid(bb)) continue;
        ext = ext
          ? { minX: Math.min(ext.minX, bb.minX), minY: Math.min(ext.minY, bb.minY), maxX: Math.max(ext.maxX, bb.maxX), maxY: Math.max(ext.maxY, bb.maxY) }
          : { minX: bb.minX, minY: bb.minY, maxX: bb.maxX, maxY: bb.maxY };
      }
      return { job, name: jobFileName(base, job, jobs, kind), data, ext };
    });
    if (!useDrawingCoords && hasSheetJobs(jobs)) {
      const cutterRadiusDoc = kerfCount > 0 ? Math.max(0, kerfW * 0.5) : 0;
      const safety = checkCamExportSafety(
        built.map((b) => ({
          sheet: b.job.sheet,
          origin: b.job.origin,
          size: b.job.size,
          extent: b.ext,
          unitScale: 1,
          cutterRadius: cutterRadiusDoc,
          roundingTol: 0.01 / UNIT_TO_MM[units],
        })),
      );
      if (!safety.ok) {
        setUnsafeSheetExport({ kind, issues: safety.issues, unitsLabel: units });
        setStatusMsg(camSheetSafetyBlockedText(safety.issues, units, uiLang), 'warn');
        revealResult();
        return;
      }
    }
    const mime = kind === 'dxf' ? 'application/dxf' : 'image/svg+xml';
    const fileName = built.length === 1 ? built[0].name : nestSheetsZipName(base);
    if (built.length === 1) onDownloadText(fileName, built[0].data, mime);
    else onDownloadText(fileName, createZipArchive(built.map((b) => ({ name: b.name, data: b.data }))), 'application/zip');
    const exportedAll = camCutFileExportedText(ids.size, kind.toUpperCase(), kerfCount > 0, units, fileSkip.length, uiLang);
    const sheetParts = useDrawingCoords
      ? [camUsedDrawingCoordsText(uiLang), camSavedAsText(fileName, uiLang)]
      : hasSheetJobs(jobs)
        ? [
            originNoteOf(jobs),
            camSavedAsText(fileName, uiLang),
            camPerFileText('cut', built.map((b) => ({ n: b.job.sheet, text: b.job.ids.length })), uiLang),
            ...built.flatMap((b) => offSheetText(b.job, b.ext, 1, units, 1e-3 / UNIT_TO_MM[units]) ?? []),
          ]
        : [];
    const exported = [exportedAll, ...sheetParts].join(' ');
    // XLINE / RAY are never in the cut scope: say so when the scope holds some, instead of leaving them out silently.
    const construction = doc.entities.filter(
      (e) => (e.type === 'xline' || e.type === 'ray') && isEntityVisible(e, doc) && (effectiveMode !== 'selection' || selectedIds.has(e.id)),
    ).length;
    const parts = [
      exported,
      ...(construction > 0 ? [svgConstructionLinesLeftOutText(construction, uiLang)] : []),
      ...(effectiveMode === 'selection' && skippedScope.blocks > 0 ? [camSkippedBlocksText(skippedScope.blocks, uiLang)] : []),
      ...(skippedTextMsg ? [`⚠ ${skippedTextMsg}`] : []),
    ].join(' ');
    setStatusMsg(duplicateMsg ? `${parts} ⚠ ${duplicateMsg}` : parts, fileSkip.length > 0 || duplicateMsg || skippedTextMsg ? 'warn' : 'ok');
  };

  const applyKerf = (width: number = kerfW, replacedFromWidth?: string) => {
    if (!(width > 0)) {
      setStatusMsg(tr('Enter a kerf width greater than 0.', 'Indtast en snitbredde større end 0.'), 'warn');
      return;
    }
    if (partIds.length === 0) {
      setStatusMsg(
        contourIssuesMsg || tr('No closed part outlines to offset — run step 1 first.', 'Ingen lukkede emneomrids at kompensere. Kør trin 1 først.'),
        'warn',
      );
      return;
    }
    // Box Maker plates already are the cut path: they are never offset twice (kasse-skaereliste-nest-01).
    if (embeddedWidths.some(w => !kerfWidthMatches(w, width, units))) {
      setStatusMsg(plateMismatch, 'warn');
      return;
    }
    const plan = planKerfToolpaths(doc, partIds, width);
    const res = plan.result;
    if (!kerfPlanChangesDoc(plan)) {
      setStatusMsg(
        plan.alreadyKerfIds.length > 0 && plan.sourceIds.length === 0
          ? plateNote
          : res.collapsedIds.length > 0
            ? camNoToolpathsText(res.collapsedIds.length, width, units, uiLang)
            : tr('No closed outlines in scope.', 'Ingen lukkede omrids i det valgte område.'),
        plan.alreadyKerfIds.length > 0 && plan.sourceIds.length === 0 ? 'ok' : 'warn',
      );
      return;
    }
    const exactNote =
      plan.exactFitIds.length > 0 ? camExactFitNote(plan.exactFitIds.length, uiLang) : '';
    const smallNote =
      res.collapsedIds.length > 0
        ? camTooNarrowNote(res.collapsedIds.length, camDrill !== 'none', uiLang)
        : '';
    const roundNote =
      res.roundedIds.length > 0
        ? camRoundedNote(res.roundedIds.length, uiLang)
        : '';
    const nextSel = resolveSelectionAfterKerfReplace(doc, selectedIds, plan);
    setPendingReapply(false);
    onApplyDoc(
      (d) => ({ ...applyKerfToolpathPlan(d, plan), modifiedAt: new Date().toISOString() }),
      camKerfCompLog(res.outerCompensated, res.innerCompensated, width, units, CAM_KERF_LAYER),
      nextSel,
      (applied) => {
        if (!mountedRef.current) return;
        setStatusMsg(
          applied
            ? res.createdEntities.length === 0
              ? camKerfRemovedText(plan.replacedKerfIds.length, width, units, uiLang) + smallNote
              : (replacedFromWidth
                  ? camKerfReplacedText(CAM_KERF_LAYER, replacedFromWidth, width, units, res.outerCompensated, res.innerCompensated, uiLang)
                  : camKerfReadyText(CAM_KERF_LAYER, res.outerCompensated, res.innerCompensated, plan.replacedKerfIds.length, uiLang)) + exactNote + roundNote + smallNote
            : tr('Kerf offset blocked (active TRACE protection or drawing unchanged).', 'Snitkompensation stoppet. Tegningen er uændret, eller TRACE beskytter den.'),
          applied && res.collapsedIds.length === 0 ? 'ok' : 'warn',
        );
      },
    );
  };

  const fitView = (sim: GcodeSimulationResult) => {
    const spanX = Math.max(1e-3, sim.bbox.maxX - sim.bbox.minX);
    const spanY = Math.max(1e-3, sim.bbox.maxY - sim.bbox.minY);
    return { cx: (sim.bbox.minX + sim.bbox.maxX) / 2, cy: (sim.bbox.minY + sim.bbox.maxY) / 2, span: Math.max(spanY, spanX / aspect) * 1.48 };
  };
  const curView = camSim ? (view ?? fitView(camSim.sim)) : null;
  const camSimRef = useRef(camSim);
  camSimRef.current = camSim;
  const aspectRef = useRef(aspect);
  aspectRef.current = aspect;
  const zoomBy = (factor: number, x = 0, y = 0) => {
    const s = camSimRef.current;
    if (!s) return;
    const viewAspect = aspectRef.current;
    setView((v) => {
      const spanX = Math.max(1e-3, s.sim.bbox.maxX - s.sim.bbox.minX);
      const spanY = Math.max(1e-3, s.sim.bbox.maxY - s.sim.bbox.minY);
      const base = v ?? {
        cx: (s.sim.bbox.minX + s.sim.bbox.maxX) / 2,
        cy: (s.sim.bbox.minY + s.sim.bbox.maxY) / 2,
        span: Math.max(spanY, spanX / viewAspect) * 1.48,
      };
      const span = Math.max(1e-3, base.span * factor);
      return { span, cx: base.cx + x * (base.span - span), cy: base.cy - y * (base.span - span) };
    });
  };
  // Non-passive wheel listener so scrolling over the preview zooms instead of scrolling the dialog
  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const box = el.getBoundingClientRect();
      if (box.height && e.deltaY) zoomBy(e.deltaY < 0 ? 1 / 1.25 : 1.25,
        (e.clientX - box.left - box.width / 2) / box.height, (e.clientY - box.top) / box.height - 0.5);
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
        style={{ width: 1180, maxWidth: '96vw', maxHeight: '92vh', boxSizing: 'border-box' }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="modal-header" onDoubleClick={studio.onDoubleClick}>
          <div style={{ minWidth: 0 }}>
            <h3 id="cam-studio-title" style={{ margin: 0 }}>{tr('CNC / CAM Studio', 'CNC/CAM-studie')}</h3>
            <span style={{ fontSize: 11.5, color: 'var(--text-dim)' }}>
              {tr('Prepare parts for a CNC router, laser or plasma cutter. Work through the steps in order; G-code (step 4) is for routers.',
                'Klargør emner til CNC-fræser, laser eller plasma. Følg trinnene i rækkefølge. G-kode i trin 4 er til fræsere.')}
            </span>
          </div>
          {studio.button}
          <button type="button" className="icon-btn" onClick={onClose} aria-label={tr('Close dialog', 'Luk dialog')} title={tr('Close (Esc) — your settings are kept', 'Luk med Esc. Indstillingerne gemmes.')}>✕</button>
        </div>

        <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {doc.isoLinks?.length ? <div role="status" className="file-action-notice warning">{isoCutNotice(uiLang)}</div> : null}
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
                {tr('Selection', 'Markering')} ({camScopeOutlinesText(scopeData.selParts.length, uiLang)}{scopeData.selOpen.length > 0 ? `, ${scopeData.selOpen.length} ${openPathLabel(scopeData.selOpen.length)}` : ''})
              </label>
              <label className="check-inline" style={{ display: 'inline-flex', flexDirection: 'row', gap: 4, fontSize: 12, color: 'var(--text-main)' }}>
                <input type="radio" name="cam-scope" ref={scopeRef} data-testid="cam-scope-all" checked={effectiveMode === 'all'} onChange={() => setScopeMode('all')} />
                {tr('All parts in the drawing', 'Alle emner i tegningen')} ({scopeData.allParts.length})
              </label>
              {hasSheets && (
                <label className="check-inline" style={{ display: 'inline-flex', flexDirection: 'row', gap: 4, fontSize: 12, color: 'var(--text-main)' }}>
                  <input type="radio" name="cam-scope" data-testid="cam-scope-sheets" checked={effectiveMode === 'sheets'} onChange={() => setScopeMode('sheets')} />
                  {tr('Sheets only (packed parts)', 'Kun plader (pakkede dele)')} ({scopeData.sheetParts.length})
                </label>
              )}
            </div>
            {effectiveMode === 'all' && scopeData.nest.doubled && (
              <div data-testid="cam-nest-double-warning" style={{ color: 'var(--amber)' }}>
                <strong>
                  ⚠ {tr('The drawing holds both the original parts and their packed copies: "All parts" cuts every part twice.', 'Tegningen indeholder både de oprindelige dele og deres pakkede kopier: »Alle emner« skærer hver del to gange.')}
                </strong>{' '}
                <button type="button" className="mini-btn" data-testid="cam-nest-sheets-only" onClick={() => setScopeMode('sheets')}>
                  {tr('Cut the sheets only', 'Skær kun pladerne')}
                </button>
              </div>
            )}
            {nestGap?.tooClose && nestGap.gap !== null && (
              <div data-testid="cam-nest-gap-warning" style={{ color: 'var(--amber)' }}>
                <strong>⚠ {nestGapMsg}</strong>{' '}
                {nestAgain && onOpenNesting && (
                  <button type="button" className="mini-btn" data-testid="cam-nest-again" onClick={() => onOpenNesting(nestAgain)}>
                    {camNestAgainButtonText(routerGap, units, uiLang)}
                  </button>
                )}{' '}
                {nestGapBit && (
                  <button type="button" className="mini-btn" data-testid="cam-use-fitting-bit" onClick={() => useBit(nestGapBit.id)}>
                    {camUseBitButtonText(toDocUnits(nestGapBit.diameterMm), units, uiLang)}
                  </button>
                )}{' '}
                {onSelectEntities && (
                  <button type="button" className="mini-btn" data-testid="cam-show-close-parts" onClick={() => showOnCanvas(nestGap.ids)}>
                    {tr('Show them on the canvas', 'Vis dem på tegningen')}
                  </button>
                )}
              </div>
            )}
            {duplicateMsg && (
              <div data-testid="cam-duplicate-warning" style={{ color: 'var(--amber)' }}>
                <strong>⚠ {duplicateMsg}</strong>{' '}
                <button type="button" className="mini-btn" data-testid="cam-show-duplicates" onClick={() => showOnCanvas(duplicates)}>
                  {tr('Show them on the canvas', 'Vis dem på tegningen')}
                </button>
              </div>
            )}
            {contourIssuesMsg && (
              <div data-testid="cam-contour-issues" style={{ color: 'var(--amber)' }}>
                <strong>⚠ {contourIssuesMsg}</strong>{' '}
                {onSelectEntities && contourIssueHighlightIds.length > 0 && (
                  <button type="button" className="mini-btn" data-testid="cam-show-contour-issues" onClick={() => showOnCanvas(contourIssueHighlightIds)}>
                    {tr('Show them on the canvas', 'Vis dem på tegningen')}
                  </button>
                )}
              </div>
            )}
            <div>
              {effectiveMode === 'selection' && partIds.length === 0 && openIds.length === 0 && pointIds.length === 0 && (
                <>
                  {selectedDrillPoints > 0
                    ? chooseDrillCycle
                    : <>{tr('The selection contains nothing that can be cut — select part outlines, or choose "All parts in the drawing". ', 'Markeringen indeholder ingen skærebaner. Markér emneomrids, eller vælg Alle emner i tegningen. ')}{emptyScopeDetail() ? `${emptyScopeDetail()} ` : ''}</>}
                </>
              )}
              {effectiveMode !== 'selection' && partIds.length === 0 && openIds.length === 0 && pointIds.length === 0 && skippedScope.blocks > 0 && (
                <>{camSkippedBlocksText(skippedScope.blocks, uiLang)}{' '}</>
              )}
              {effectiveMode === 'selection' && partIds.length === 0 && openIds.length === 0 && pointIds.length > 0 && (
                <>{camSelectedDrillPointsText(pointIds.length, camDrill, uiLang)}</>
              )}
              {effectiveMode === 'selection' && scopeData.addedHoles > 0 && <>{camAddedHolesText(scopeData.addedHoles, uiLang)}</>}
              {camScopeCountText(partIds.length - holeCount, holeCount, uiLang).split(/(\d+)/).map((part, i) => (i % 2 === 1 ? <strong key={i}>{part}</strong> : part))}
              {embedded.length > 0 && <span data-testid="cam-included-kerf">
                {' '}· {embedded.length} · {plateNote} ({fmtW(embeddedWidths, 6)} {units})
              </span>}
              {kerfWidthWrong ? (
                <strong style={{ color: 'var(--amber)' }}> ⚠ {gcodeBlocker} {!plateBitWrong && camReapplyForBitText(toolDiaDoc, units, uiLang)}</strong>
              ) : kerfCount > embedded.length ? (
                <>
                  {' '}· <strong>{kerfCount - embedded.length - narrowKerf.length}</strong> {tr('cut on their kerf toolpath (layer', 'skæres langs kompenserede baner (lag')} {CAM_KERF_LAYER})
                  {onLineCount > 0 ? <>, {onLineCount} {tr('on the line', 'på linjen')}</> : null}
                </>
              ) : staleKerf.length === 0 && !kerfMode ? (
                <> · {tr('cut on the line (no kerf toolpaths yet — step 3)', 'skæres på linjen (lav kompenserede baner i trin 3)')}</>
              ) : null}
              .
              {effectiveMode === 'selection' && scopeData.refOutlines.length > 0 && (
                <span data-testid="cam-reference-outlines">
                  {' '}
                  {!cutRefOutlines && <>{camReferenceOutlinesText(scopeData.refOutlines.length, uiLang)} </>}
                  <label className="check-inline" style={{ display: 'inline-flex', flexDirection: 'row', gap: 4, fontSize: 12, color: 'var(--text-main)' }}>
                    <input
                      type="checkbox"
                      data-testid="cam-cut-reference-outlines"
                      checked={cutRefOutlines}
                      onChange={(e) => setCutRefOutlines(e.target.checked)}
                    />
                    {camAlsoCutOutlinesText(scopeData.refOutlines.length, uiLang)}
                  </label>{' '}
                </span>
              )}
              {borders.length > 0 && (
                <span data-testid="cam-border-warning" style={{ color: 'var(--amber)' }}>
                  {' '}
                  <strong>
                    ⚠ {camBorderWarningText(borderInfo.map((b) => b.size), uiLang)}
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
                          : camMoveBorderText(firstMovable!.size, firstMovable!.at, uiLang)
                        : camMoveAllBordersText(movableBorders.length, uiLang)}
                    </button>
                  )}
                  {borderInfo.some((b) => b.locked) && (
                    <> {tr('Unlock the layer to move the border', 'Lås laget op for at flytte rammen')} ({[...new Set(borderInfo.filter((b) => b.locked).map((b) => b.layer))].join(', ')}).</>
                  )}
                </span>
              )}
              {pureReferenceLayers.length > 0 && (
                <span data-testid="cam-reference-layers">
                  {' '}
                  ({pureReferenceLayers.map((r) => camReferenceLayerText(r.count, r.layer, uiLang)).join(', ')}. {tr('Reference geometry is never cut.', 'Referencegeometri skæres ikke.')})
                </span>
              )}
              {effectiveMode === 'selection' && skippedScope.blocks > 0 && !(partIds.length === 0 && openIds.length === 0 && pointIds.length === 0) && (
                <span data-testid="cam-skipped-blocks">
                  {' '}
                  ({camSkippedBlocksText(skippedScope.blocks, uiLang)})
                </span>
              )}
              {skippedScope.markingLayers.length > 0 && !(effectiveMode === 'selection' && partIds.length === 0 && openIds.length === 0 && pointIds.length === 0) && (
                <span data-testid="cam-skipped-marking">
                  {' '}
                  ({camSkippedMarkingNoteText(skippedScope.markingLayers, uiLang)})
                </span>
              )}
              {skippedTextMsg && !(partIds.length === 0 && openIds.length === 0 && pointIds.length === 0) && (
                <strong data-testid="cam-skipped-text" style={{ color: 'var(--amber)' }}>
                  {' '}⚠ {skippedTextMsg}
                </strong>
              )}
              {kerfBlocker && kerfBlocker !== nestGapMsg && (
                <strong ref={pathWarningRef} data-testid="cam-kerf-blocker" style={{ color: 'var(--amber)' }}>
                  {' '}
                  {kerfBlocker}
                </strong>
              )}
              {interference.length > 0 && onSelectEntities && (
                <>
                  {' '}
                  <button type="button" className="mini-btn" ref={clashRef} data-testid="cam-show-interference" onClick={() => showOnCanvas(interference)}>
                    {tr('Show the clashing parts on the canvas', 'Vis emner, der støder sammen, på tegningen')}
                  </button>
                </>
              )}
              {tooSmall.drill.length > 0 && <> {camScopeDrilledText(tooSmall.drill.length, camDrill, uiLang)}</>}
              {tooSmall.skip.length > 0 && (
                <>
                  <strong data-testid="cam-small-holes" style={{ color: 'var(--amber)' }}>
                    {' '}
                    {hasDogboneMismatch || hasNonRoundLeftOut
                      ? leftOutDetailsMsg
                      : camTooSmallText(
                          tooSmall.skip.length - tooSmall.parts,
                          tooSmall.parts,
                          tooSmall.routerOnly,
                          toolDiaDoc,
                          units,
                          uiLang,
                          leftOutRoundHolesOnly,
                        )}
                    {!hasDogboneMismatch && !hasNonRoundLeftOut && (
                      <> <span data-testid="cam-left-out-sizes">{leftOutSizesMsg}</span></>
                    )}
                  </strong>
                  {fitAllBit && (
                    <>
                      {' '}
                      <button type="button" className="mini-btn" data-testid="cam-switch-fitting-bit" onClick={() => switchToFittingBit(fitAllBit)}>
                        {camSwitchFittingBitText(toDocUnits(fitAllBit.diameterMm), units, uiLang)}
                      </button>
                    </>
                  )}
                  {onSelectEntities && (
                    <>
                      {' '}
                      <button type="button" className="mini-btn" data-testid="cam-show-left-out" onClick={() => showOnCanvas(tooSmall.skip)}>
                        {tr('Show them on the canvas', 'Vis dem på tegningen')}
                      </button>
                    </>
                  )}
                  {holeFileBit && onSelectEntities && (!fitAllBit || holeFileBit.diameterMm !== fitAllBit.diameterMm || leftOutRoundHolesOnly) && (
                    <>
                      {' '}
                      <button type="button" className="mini-btn" data-testid="cam-hole-file" onClick={makeHoleFile}>
                        {camHoleFileButtonText(tooSmall.skip.length, tooSmall.parts === 0, toDocUnits(holeFileBit.diameterMm), units, uiLang)}
                      </button>
                    </>
                  )}
                </>
              )}
              {hiddenKerf > 0 && <> {camHiddenKerfText(hiddenKerf, CAM_KERF_LAYER, uiLang)}</>}
              {openIds.length > 0 && (
                <>
                  {' '}
                  <strong>{openIds.length} {openPathLabel(openIds.length)}</strong> {cutOpen
                    ? tr('will be cut on the line (no kerf, no tabs) — close part outlines in step 1.', 'skæres på linjen uden kompensation eller holdetappe. Luk emneomrids i trin 1.')
                    : tr(openIds.length === 1
                      ? 'is not cut — close part outlines in step 1, or tick "Also cut open paths" in step 4 to engrave/score them.'
                      : 'are not cut — close part outlines in step 1, or tick "Also cut open paths" in step 4 to engrave/score them.',
                    'springes over. Luk emneomrids i trin 1, eller medtag åbne baner i trin 4 for at gravere eller ridse.')}
                </>
              )}
            </div>
            {originNote && (
              <div data-testid="cam-origin-note" style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                <div>{originNote}</div>
                <div data-testid="cam-z0-note" style={{ color: 'var(--text-dim)' }}>
                  {camZ0NoteText(toolDiaOut, camGcodeUnit, spindleRpm, uiLang)}
                </div>
              </div>
            )}
          </div>

          <div className="cam-step-strip" data-testid="cam-step-strip" aria-label={tr('CNC workflow steps', 'CNC-arbejdsgang')}>
            <span className={`cam-step-pill ${openIds.length > 0 || duplicates.length > 0 ? 'warn' : 'ready'}`} data-testid="cam-step-clean">
              1 · {tr('Clean', 'Reparér')} {openIds.length > 0 ? `(${openIds.length} ${tr('open', 'åbne')})` : duplicates.length > 0 ? '' : '✓'}
            </span>
            <span className="cam-step-arrow" aria-hidden="true">→</span>
            <span className="cam-step-pill">
              2 · {tr('Dog-bones', 'Fræsehjørner')}
            </span>
            <span className="cam-step-arrow" aria-hidden="true">→</span>
            <span className={`cam-step-pill ${kerfWarning ? 'warn' : kerfCount > 0 ? 'ready' : ''}`}>
              3 · {tr('Kerf', 'Snitkomp.')} {kerfWarning ? '⚠' : kerfCount > 0 ? `(${kerfCount} ✓)` : ''}
            </span>
            <span className="cam-step-arrow" aria-hidden="true">→</span>
            <span className={`cam-step-pill ${kerfBlocker || gcodeBlocker ? 'warn' : partIds.length > 0 ? 'ready' : ''}`} data-testid="cam-step-gcode">
              4 · {tr('G-code', 'G-kode')} ({partIds.length - tooSmall.skip.length})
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
                {' '}{camKerfLayerHintText(CAM_KERF_LAYER, uiLang)}
              </p>
              <div style={fieldGrid}>
                {/* Full row: the router option ("Router: step 4 bit Ø3 mm") is long in zh, de and pl and was clipped
                    in the closed select when it shared the row with the kerf field. */}
                <label style={{ ...field, gridColumn: '1 / -1' }}>
                  {tr('Cutter', 'Værktøj')}
                  <select ref={cutterRef} style={control} value={cutter} onChange={(e) => setCutter(e.target.value as CutterChoice)}>
                    <option value="tool">{tr('Router: step 4 bit', 'Fræser fra trin 4')} Ø{toDocUnits(tool.diameterMm)} {units}</option>
                    <option value="laser">{__tr("Laser (")}{laserKerf} {units})</option>
                    <option value="plasma">{__tr("Plasma (")}{plasmaKerf} {units})</option>
                    <option value="custom">{tr('Custom width', 'Egen snitbredde')}</option>
                  </select>
                </label>
                <label style={field}>
                  {tr('Kerf', 'Snitbredde')} ({units})
                  <NumberInput
                    style={control}
                    step={kerfStep}
                    min={0}
                    value={kerfW}
                    disabled={cutter !== 'custom'}
                    title={cutter === 'tool' ? tr('For a router the kerf is the bit diameter — change the bit in step 4.', 'Ved fræsning er snitbredden værktøjets diameter. Skift værktøj i trin 4.') : undefined}
                    onChange={(e) => setCustomKerf(Number(e.target.value))}
                    onDraftChange={(t) => t.trim() === '' && setCustomKerf(0)}
                  />
                </label>
              </div>
              {(plateFileWrong || plateBitWrong) ? (
                <p style={{ ...hint, color: 'var(--amber)' }} data-testid="cam-kerf-mismatch">
                  ⚠ {plateFileWrong ? fileBlocker : gcodeBlocker}
                </p>
              ) : (kerfWidthWrong || (cutter !== 'tool' && fileBlocker)) && (
                <p style={{ ...hint, color: 'var(--text-main)' }} data-testid="cam-kerf-mismatch">
                  ⚠ {kerfWidthWrong ? gcodeBlocker : fileBlocker} {tr('Apply again to update them.', 'Beregn banerne igen for at opdatere dem.')}{' '}
                  <button type="button" className="mini-btn" ref={fileReapplyRef} data-testid="cam-kerf-mismatch-reapply"
                    onClick={() => applyKerf(kerfW, fmtW(fileKerfWidths))}>
                    {camReapplyForKerfText(Number(kerfW.toPrecision(6)), units, uiLang)}
                  </button>
                </p>
              )}
            </section>

            <section style={{ ...stepCard, gridColumn: '1 / -1' }} aria-labelledby="cam-step-4">
              <h4 id="cam-step-4" style={stepHead}>
                <span style={stepNum}>4</span>{tr('Router G-code', 'G-kode til fræser')} <span style={{ fontWeight: 400, fontSize: 11, color: 'var(--text-dim)' }}>({camGcodeUnit === 'in' ? tr('G20 inch', 'G20 tommer') : 'G21 mm'})</span>
              </h4>
              <div style={{ ...fieldGrid, alignItems: 'end' }}>
                {/* Bit and Machine share their own full row: the bit names ("T8: 1/4" (6.35mm) 2F Flat Endmill
                    (Plywood/MDF)") and the translated GRBL option were clipped in the closed select in a 150 px column. */}
                <div style={wideSelectRow}>
                  <div style={field}>
                    <label style={field}>
                      {tr('Bit', 'Fræseværktøj')}
                      <select
                        style={control}
                        ref={bitRef} data-testid="cam-bit"
                        value={camToolId}
                        onChange={(e) => {
                          const nextId = e.target.value;
                          setCamToolId(nextId);
                          if (nextId === 'custom') {
                            const nextDiaMm = customDiaMm > 0 ? customDiaMm : tool.diameterMm;
                            const nextVal = customBitUnit === 'in' ? Number((nextDiaMm / 25.4).toFixed(4)) : Number(nextDiaMm.toFixed(3));
                            setCustomBitDia(nextVal);
                            applyToolDescriptor(makeCustomRouterTool(nextDiaMm, customBitUnit));
                            rememberBitChoice(nextDiaMm, customBitUnit);
                            requestAnimationFrame(() => customBitInputRef.current?.focus());
                          } else {
                            resetToolDefaults(nextId);
                            const chosen = ROUTER_TOOLS.find((t) => t.id === nextId);
                            if (chosen) rememberBitChoice(chosen.diameterMm, camGcodeUnit);
                          }
                        }}
                      >
                        {ROUTER_TOOLS.map((t) => (
                          <option key={t.id} value={t.id}>T{t.toolNumber}: {__tr(t.name)}</option>
                        ))}
                        <option value="custom">{tr('Custom diameter…', 'Egen diameter…')}</option>
                      </select>
                    </label>
                    {camToolId === 'custom' && (
                      <div style={{ display: 'flex', gap: 6, marginTop: 4, alignItems: 'center' }}>
                        <NumberInput
                          ref={customBitInputRef}
                          data-testid="cam-custom-bit-diameter"
                          aria-label={tr('Custom bit diameter', 'Egen fræserdiameter')}
                          style={{ ...control, flex: 1 }}
                          min={0}
                          step={customBitUnit === 'in' ? '0.0156' : '0.5'}
                          placeholder={customBitUnit === 'in' ? '0.1875' : '4'}
                          value={customBitDia}
                          aria-invalid={Boolean(bitDiaError)}
                          onChange={(e) => {
                            const v = Number(e.target.value);
                            setCustomBitDia(v);
                            if (Number.isFinite(v) && v > 0) {
                              rememberBitChoice(customBitUnit === 'in' ? v * 25.4 : v, customBitUnit);
                            }
                          }}
                          onDraftChange={(t) => t.trim() === '' && setCustomBitDia(0)}
                        />
                        <select
                          data-testid="cam-custom-bit-unit"
                          aria-label={tr('Bit diameter unit', 'Enhed for fræserdiameter')}
                          style={{ width: 64, flex: '0 0 auto' }}
                          value={customBitUnit}
                          onChange={(e) => {
                            const nextU = e.target.value as 'mm' | 'in';
                            if (nextU === customBitUnit) return;
                            const curMm = customDiaMm > 0 ? customDiaMm : 3;
                            const converted = nextU === 'in' ? Number((curMm / 25.4).toFixed(4)) : Number(curMm.toFixed(3));
                            setCustomBitUnit(nextU);
                            setCustomBitDia(converted);
                            rememberBitChoice(curMm, nextU);
                          }}
                        >
                          <option value="mm">mm</option>
                          <option value="in">in</option>
                        </select>
                      </div>
                    )}
                    {bitDiaError && <p style={{ ...hint, color: 'var(--amber)', marginTop: 4 }}>{bitDiaError}</p>}
                  </div>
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
                </div>
                <div style={field}>
                  <label htmlFor="cam-sheet-thickness" title={tr('Optional sheet thickness in G-code units, used to check whether the cut goes through.', 'Valgfri pladetykkelse i G-kodens enhed til kontrol af, om snittet skærer igennem.')}>
                    {__tr('Sheet thickness')} ({camGcodeUnit})
                  </label>
                  <NumberInput
                    id="cam-sheet-thickness"
                    data-testid="cam-sheet-thickness"
                    style={control}
                    min={0}
                    step={camGcodeUnit === 'in' ? '0.025' : '0.5'}
                    aria-describedby="cam-depth-summary"
                    value={sheetThickness ?? ''}
                    onChange={(e) => {
                      const raw = e.target.value.trim();
                      if (!raw) {
                        setSheetThickness(null);
                        return;
                      }
                      const v = Number(raw);
                      setSheetThickness(Number.isFinite(v) && v > 0 ? v : null);
                    }}
                    onDraftChange={(t) => {
                      if (t.trim() === '') setSheetThickness(null);
                    }}
                  />
                </div>
                <div style={field}>
                  <label htmlFor="cam-cut-depth" title={`${tr('To cut through: material thickness + about', 'Ved gennemskæring: materialetykkelse plus ca.')} ${camGcodeUnit === 'in' ? tr('0.01 in', '0,01 in') : tr('0.3 mm', '0,3 mm')}`}>
                    {tr('Cut depth', 'Skæredybde')} ({camGcodeUnit})
                  </label>
                  <NumberInput id="cam-cut-depth" ref={cutDepthInputRef} style={control} min={0} step={camGcodeUnit === 'in' ? '0.025' : '0.5'} value={cutDepth}
                    aria-invalid={Boolean(cutDepthError)} aria-describedby={cutDepthError ? 'cam-cut-depth-error' : undefined}
                    onChange={(e) => setCutDepth(Number(e.target.value))} onDraftChange={(t) => t.trim() === '' && setCutDepth(0)} />
                  {cutDepthError && <p id="cam-cut-depth-error" style={{ ...hint, color: 'var(--amber)' }}>{cutDepthError}</p>}
                </div>
                <label style={field}>{tr('Depth per pass', 'Dybde pr. gennemløb')} ({camGcodeUnit})<NumberInput data-testid="cam-step-down" style={control} min={0} step={camGcodeUnit === 'in' ? '0.01' : '0.25'} value={stepDown} onChange={(e) => setStepDown(Number(e.target.value))} onDraftChange={(t) => t.trim() === '' && setStepDown(0)} /></label>
                <label style={field}>{tr('Feed F', 'Fremføring F')} ({camGcodeUnit}/min)<NumberInput style={control} min={1} step={camGcodeUnit === 'in' ? '5' : '50'} value={feedRate} onChange={(e) => setFeedRate(Number(e.target.value))} onDraftChange={(t) => t.trim() === '' && setFeedRate(0)} /></label>
                <label style={field}>{tr('Spindle S (rpm)', 'Spindel S (omdr./min.)')}<NumberInput style={control} min={0} step={500} value={spindleRpm} data-testid="cam-spindle" onChange={(e) => setSpindleRpm(Math.max(0, Number(e.target.value) || 0))} onDraftChange={(t) => t.trim() === '' && setSpindleRpm(0)} /></label>
                <label style={field}>
                  {tr('Holding tabs per part', 'Holdetappe pr. emne')}
                  <NumberInput style={control} min={0} max={16} step={1} value={holdingTabs} onChange={(e) => setHoldingTabs(Math.min(16, Math.max(0, Math.floor(Number(e.target.value) || 0))))} onDraftChange={(t) => t.trim() === '' && setHoldingTabs(0)} />
                </label>
              </div>
              <div style={{ ...fieldGrid, gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 220px), 1fr))' }}>
                {freeJob >= 0 && !useDrawingCoords && <label style={field}>
                  {__tr('Work zero')} · X0 Y0
                  <select data-testid="cam-work-zero" style={control} value={zeroChoice}
                    onChange={e => setZeroChoice(e.target.value as ZeroChoice | '')}>
                    <option value="">{zeroLabels.drawing} · {__tr('Original file')}</option>
                    {Object.entries(zeroLabels).map(([v, label]) => <option key={v} value={v}>{label}</option>)}
                  </select>
                </label>}
                <label style={field}>{__tr('Tab width')} ({camGcodeUnit})
                  <NumberInput data-testid="cam-tab-width" style={control} min={0} step={camGcodeUnit === 'in' ? 0.01 : 0.5}
                    value={tabWidth ?? (camGcodeUnit === 'in' ? 0.16 : 4)} onChange={e => setTabWidth(Number(e.target.value))}
                    onDraftChange={t => t.trim() === '' && setTabWidth(0)} />
                </label>
                <label style={field}>{__tr('Tab height')} ({camGcodeUnit})
                  <NumberInput data-testid="cam-tab-height" style={control} min={0} step={camGcodeUnit === 'in' ? 0.005 : 0.1}
                    value={tabHeight ?? (camGcodeUnit === 'in' ? 0.06 : 1.5)} onChange={e => setTabHeight(Number(e.target.value))}
                    onDraftChange={t => t.trim() === '' && setTabHeight(0)} />
                </label>
              </div>
              {cutDepth > 0 && (
                <div
                  id="cam-depth-summary" data-testid="cam-depth-summary"
                  role="status"
                  style={{
                    fontSize: 12,
                    padding: '7px 10px',
                    borderRadius: 6,
                    border: `1px solid ${depthCmp.status === 'shallower' || depthCmp.status === 'equal' || depthCmp.excessive ? 'var(--amber)' : 'var(--border)'}`,
                    color: depthCmp.status === 'shallower' || depthCmp.status === 'equal' || depthCmp.excessive ? 'var(--amber)' : 'var(--text-main)',
                    display: 'flex',
                    flexWrap: 'wrap',
                    gap: 8,
                    alignItems: 'center',
                  }}
                >
                  <span>
                    {(depthCmp.status === 'shallower' || depthCmp.status === 'equal' || depthCmp.excessive) ? '⚠ ' : ''}
                    {camDepthSummaryText(
                      {
                        toolNumber: tool.toolNumber,
                        dia: toolDiaOut,
                        cutDepth,
                        passes: plannedPasses,
                        sheetThickness,
                        units: camGcodeUnit,
                        cmp: depthCmp,
                      },
                      uiLang,
                    )}
                  </span>
                  {through && cutFeatures && <span style={{ color: 'var(--amber)' }} data-testid="cam-same-depth-note">
                    ⚠ {camSameDepthText(cutDepth, camGcodeUnit, uiLang)}
                  </span>}
                  {(depthCmp.status === 'shallower' || depthCmp.status === 'equal') && depthCmp.throughDepth !== null && (
                    <button
                      type="button"
                      className="mini-btn"
                      data-testid="cam-set-through-depth"
                      onClick={() => setCutDepth(depthCmp.throughDepth!)}
                    >
                      {camSetThroughDepthButtonText(depthCmp.throughDepth, camGcodeUnit, uiLang)}
                    </button>
                  )}
                </div>
              )}
              {cutIds.length > 0 && <div style={{ ...fieldGrid, gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 310px), 1fr))', alignItems: 'center' }}>
                <div style={{ ...stepCard, fontSize: 12 }}>
                  <div ref={travelSummaryRef} tabIndex={-1}>
                    {useDrawingCoords && <button type="button" className="mini-btn" data-testid="cam-back-to-sheets"
                      onClick={() => changeCoordinates(false)}>{__tr('Back')} · {tr('Sheets only (packed parts)', 'Kun plader (pakkede dele)')}</button>}
                    {programs.map(({ job, sim }, idx) => <div data-testid="cam-travel" key={idx}>
                      <strong>{job.sheet === null ? zeroText : camSheetName(job.sheet, uiLang) + ' · ' + (job.origin ? zeroLabels.bottomLeft : zeroLabels.drawing)}</strong>
                      {sim && <div style={{ fontVariantNumeric: 'tabular-nums' }}>{range(sim.bbox)}</div>}
                    </div>)}
                  </div>
                  {loose.length > 0 && <div data-testid="cam-cutouts" style={{ display: 'grid', gap: 6 }}>
                    <strong style={{ color: hold ? 'var(--green)' : 'var(--amber)' }}>
                      {hold === null ? __tr('Cutouts may come loose') : hold ? __tr('Two tabs per cutout') : __tr('Cut loose without tabs')} · {loose.length}
                    </strong>
                    <div style={{ maxHeight: 75, overflowY: 'auto' }}>{loose.map(({ id, box: b, sheet, x, y }) => <div key={id}>
                      {sheet !== null && camSheetName(sheet, uiLang) + ' · '}
                      {num((b.maxX-b.minX)*docToOut)} × {num((b.maxY-b.minY)*docToOut)} {camGcodeUnit} · X {num(x*docToOut)} Y {num(y*docToOut)}
                    </div>)}</div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                      <button type="button" ref={innerRef} className={hold === true ? 'mini-btn accent' : 'mini-btn'} aria-pressed={hold === true} data-testid="cam-hold-inner"
                        onClick={() => setChoice({ key: looseKey, entities: doc.entities, hold: true })}>{__tr('Two tabs per cutout')}</button>
                      <button type="button" className={hold === false ? 'mini-btn accent' : 'mini-btn'} aria-pressed={hold === false} data-testid="cam-release-inner"
                        onClick={() => setChoice({ key: looseKey, entities: doc.entities, hold: false })}>{__tr('Cut loose without tabs')}</button>
                    </div>
                  </div>}
                  {programs.some(p => p.res.invalidTabs) && <strong role="alert" style={{ color: 'var(--amber)' }}>
                    {__tr('Tabs do not fit. Reduce their width, height or count.')}
                  </strong>}
                  {risk && <label className="check-inline" style={{ display: 'flex', flexDirection: 'row', gap: 6, alignItems: 'center', color: 'var(--amber)' }}>
                    <input type="checkbox" ref={riskRef} data-testid="cam-check-travel" checked={riskAccepted}
                      onChange={e => setAccepted(e.target.checked ? { key: programKey, entities: doc.entities } : null)} />
                    <span>{unsure && __tr('Check XY zero and travel before export.')} {outside && __tr('The path extends beyond the part.')} {__tr('I checked the travel and stock.')}</span>
                  </label>}
                </div>
                {overview && <div style={{ textAlign: 'center' }}>
                  <CamOverview sim={overview} />
                  <div style={hint}>{__tr('Cut order')} · 1 → 2 → … · <strong style={{ color: 'var(--green)' }}>{__tr('Holding tabs')}</strong></div>
                </div>}
              </div>}
              <label
                className="check-inline"
                data-testid="cam-confirm-tool-depth-wrap"
                style={{
                  display: 'flex',
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 8,
                  fontSize: 12,
                  padding: '7px 10px',
                  borderRadius: 6,
                  border: `1px solid ${!confirmedToolDepth && confirmHighlighted ? 'var(--amber)' : 'var(--border)'}`,
                  color: !confirmedToolDepth && confirmHighlighted ? 'var(--amber)' : 'var(--text-main)',
                  fontWeight: !confirmedToolDepth ? 600 : 400,
                }}
              >
                <input
                  ref={confirmToolDepthRef}
                  type="checkbox"
                  data-testid="cam-confirm-tool-depth"
                  checked={confirmedToolDepth}
                  onChange={(e) => {
                    setConfirmation(e.target.checked ? { programKey, entities: doc.entities, sheetThickness } : null);
                    if (e.target.checked) setConfirmHighlighted(false);
                  }}
                />
                <span>
                  {camConfirmToolDepthLabel(tool.toolNumber, toolDiaOut, cutDepth, plannedPasses, camGcodeUnit, uiLang)}
                  {confirmTabStock && <strong data-testid="cam-confirm-tab-stock" style={{ display: 'block', color: 'var(--amber)' }}>
                    {__tr('Without sheet thickness, tabs may be too thin or missing. I confirm the sheet is at least as thick as the cut depth.')}
                  </strong>}
                </span>
              </label>
              <p style={hint} data-testid="cam-cut-direction">
                {camCutDirectionText(camComp === 'G42' && compSupported ? 'conventional' : 'climb', uiLang)}
              </p>
              <p style={hint}>
                {camThroughDepthHintText(camGcodeUnit === 'in' ? tr('0.01 in', '0,01 in') : tr('0.3 mm', '0,3 mm'), uiLang)}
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
                    <input type="checkbox" checked={includeOpen} onChange={(e) => setIncludeOpen(e.target.checked)} ref={openPathsRef} data-testid="cam-include-open" />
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
                      <select style={control} ref={drillRef} value={camDrill} onChange={(e) => setCamDrill(e.target.value as CamDrillCycle)}>
                        <option value="none">{tr('None', 'Ingen')}</option>
                        <option value="G81">{tr('G81 (standard drill)', 'G81 (standardboring)')}</option>
                        <option value="G83">{tr('G83 (peck drill)', 'G83 (trinvis boring)')}</option>
                      </select>
                    </label>
                  </div>
                </div>
              </details>
              {tooSmall.skip.length > 0 && (
                <div
                  data-testid="cam-left-out-export-warning"
                  style={{
                    fontSize: 12,
                    padding: '8px 10px',
                    borderRadius: 6,
                    border: `1px solid ${leftOutHighlighted ? 'var(--amber)' : 'var(--amber)'}`,
                    background: leftOutHighlighted ? 'rgba(245, 158, 11, 0.12)' : 'transparent',
                    color: 'var(--amber)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                  }}
                >
                  <div>
                    <strong>⚠ {leftOutDetailsMsg || leftOutSizesMsg}</strong>
                  </div>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                    {fitAllBit && (
                      <button type="button" className="mini-btn" data-testid="cam-step4-switch-bit" onClick={() => switchToFittingBit(fitAllBit)}>
                        {camSwitchFittingBitText(toDocUnits(fitAllBit.diameterMm), units, uiLang)}
                      </button>
                    )}
                    {onSelectEntities && (
                      <button type="button" className="mini-btn" onClick={() => showOnCanvas(tooSmall.skip)}>
                        {tr('Show them on the canvas', 'Vis dem på tegningen')}
                      </button>
                    )}
                    {holeFileBit && onSelectEntities && (!fitAllBit || holeFileBit.diameterMm !== fitAllBit.diameterMm || leftOutRoundHolesOnly) && (
                      <button type="button" className="mini-btn" onClick={makeHoleFile}>
                        {camHoleFileButtonText(tooSmall.skip.length, tooSmall.parts === 0, toDocUnits(holeFileBit.diameterMm), units, uiLang)}
                      </button>
                    )}
                  </div>
                  <label
                    className="check-inline"
                    style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: 8, fontSize: 12, color: 'var(--text-main)', fontWeight: 600 }}
                  >
                    <input
                      ref={confirmLeftOutRef}
                      type="checkbox"
                      data-testid="cam-confirm-left-out"
                      checked={confirmedLeftOut}
                      onChange={(e) => {
                        setConfirmedLeftOut(e.target.checked);
                        if (e.target.checked) setLeftOutHighlighted(false);
                      }}
                    />
                    <span>{camConfirmLeftOutLabel(tooSmall.skip.length, uiLang)}</span>
                  </label>
                </div>
              )}
              {gcodeBlocker && (
                <div className="cam-gcode-blocker" data-testid="cam-gcode-blocker" style={{ ...hint, color: 'var(--amber)', display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    <strong>⚠ {gcodeBlocker}</strong>
                    {kerfWidthWrong ? (
                      <>
                        {singleKerfWidthInScope !== null && (
                          <button
                            type="button"
                            className="mini-btn"
                            data-testid="cam-use-kerf-bit"
                            onClick={() => {
                              selectBitByDiameterMm(singleKerfWidthInScope * UNIT_TO_MM[units], camGcodeUnit);
                              setStatusMsg(camUseKerfBitAppliedText(singleKerfWidthInScope, units, uiLang), 'ok');
                            }}
                          >
                            {camUseKerfBitText(singleKerfWidthInScope, units, uiLang)}
                          </button>
                        )}
                        {!plateBitWrong && <button
                          type="button"
                          className="mini-btn"
                          ref={kerfActionRef} data-testid="cam-reapply-kerf-for-bit"
                          onClick={() => setPendingReapply(true)}
                        >
                          {camReapplyForBitText(toolDiaDoc, units, uiLang)}
                        </button>}
                      </>
                    ) : (
                      <button type="button" className="mini-btn" ref={kerfActionRef} data-testid="cam-comp-off" onClick={() => setCamComp('none')}>
                        {tr('Set radius compensation to None', 'Slå radiuskompensation fra')}
                      </button>
                    )}
                  </div>
                  {kerfWidthWrong && !plateBitWrong && pendingReapply && (
                    <div
                      data-testid="cam-reapply-confirm"
                      style={{
                        padding: '6px 8px',
                        borderRadius: 6,
                        border: '1px solid var(--amber)',
                        color: 'var(--text-main)',
                        display: 'flex',
                        gap: 8,
                        alignItems: 'center',
                        flexWrap: 'wrap',
                      }}
                    >
                      <span>
                        {camReapplyConfirmText(
                          freshKerf.filter((id) => !narrowKerfSet.has(id) && !scopeData.kerfInfo.get(id)?.embedded).length,
                          fmtW(kerfWidthsInScope),
                          toolDiaDoc,
                          units,
                          CAM_KERF_LAYER,
                          uiLang,
                        )}
                      </span>
                      <button
                        type="button"
                        className="mini-btn accent"
                        data-testid="cam-reapply-confirm-btn"
                        onClick={() => {
                          setCutter('tool');
                          applyKerf(toolDiaDoc, fmtW(kerfWidthsInScope));
                        }}
                      >
                        {camReapplyConfirmBtnText(toolDiaDoc, units, uiLang)}
                      </button>
                      <button
                        type="button"
                        className="mini-btn"
                        data-testid="cam-reapply-cancel-btn"
                        onClick={() => setPendingReapply(false)}
                      >
                        {tr('Cancel', 'Annuller')}
                      </button>
                    </div>
                  )}
                </div>
              )}
              {onTheLine && !gcodeBlocker && (
                <div data-testid="cam-online-warning" style={{ ...hint, color: 'var(--amber)', display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <strong style={{ flex: '1 1 420px' }}>⚠ {camNoKerfOnTheLineText(onTheLineMsg, uiLang)}</strong>
                  <button
                    type="button"
                    className="mini-btn"
                    style={{ height: 'auto', minHeight: 24, maxWidth: '100%', paddingBlock: 4, whiteSpace: 'normal' }}
                    data-testid="cam-make-kerf-for-bit"
                    onClick={() => {
                      setCutter('tool');
                      applyKerf(toolDiaDoc);
                    }}
                  >
                    {camMakeKerfForBitText(toolDiaDoc, units, uiLang)}
                  </button>
                </div>
              )}
              {camMsg && (
                <div role="status" aria-live="polite" ref={statusRef} tabIndex={-1} data-testid="cam-status" style={{ fontSize: 12, color: unsafeSheetExport || camMsgTone === 'warn' ? 'var(--amber)' : 'var(--accent)' }}>
                  {camMsg}
                </div>
              )}
              {unsafeSheetExport && (
                <div role="alert" data-testid="cam-unsafe-origin-block" style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="mini-btn"
                    ref={recoveryRef} data-testid="cam-use-drawing-coords"
                    onClick={() =>
                      unsafeSheetExport.kind === 'gcode'
                        ? changeCoordinates(true)
                        : exportCutFile(unsafeSheetExport.kind, true)
                    }
                  >
                    {camUseDrawingCoordsButtonText(uiLang)}
                  </button>
                </div>
              )}
              {tabClash && (() => {
                const bit = tabClash.gap > 1e-9 ? fitBitFor(tabClash.gap) : null;
                return (
                  <div data-testid="cam-tab-clash" style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    {onSelectEntities && (
                      <button type="button" className="mini-btn" ref={tabClashRef} data-testid="cam-show-tab-clash" onClick={() => showOnCanvas(tabClash.ids)}>
                        {camShowTwoPartsText(uiLang)}
                      </button>
                    )}
                    {tabClash.gap > 1e-9 && nestAgain && onOpenNesting && (
                      <button type="button" className="mini-btn" data-testid="cam-tab-clash-nest-again" onClick={() => onOpenNesting(nestAgain)}>
                        {camNestAgainButtonText(routerGap, units, uiLang)}
                      </button>
                    )}
                    {bit && (
                      <button type="button" className="mini-btn" data-testid="cam-tab-clash-use-bit" onClick={() => useBit(bit.id)}>
                        {camUseBitButtonText(toDocUnits(bit.diameterMm), units, uiLang)}
                      </button>
                    )}
                  </div>
                );
              })()}
            </section>
          </div>

          {camSim && camSim.sim.segments.length > 0 && curView && (() => {
            const sim = camSim.sim;
            const sw = curView.span * 0.004;
            const halfH = curView.span / 2;
            const halfW = halfH * aspect;
            return (
              <div ref={previewRef} className="cam-path" data-testid="cam-toolpath-preview" style={{ border: '1px solid var(--border-bright)', borderRadius: 8, padding: 8, background: 'var(--bg-panel-alt)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 12, marginBottom: 6, color: 'var(--text-main)' }}>
                  <span>
                    <strong>{camSim.comp ? tr('Programmed contour', 'Programmeret omrids') : tr('Toolpath preview', 'Visning af værktøjsbane')}</strong>
                    {camSim.sheet !== null && <strong data-testid="cam-sim-sheet-name"> · {camSheetName(camSim.sheet, uiLang)}</strong>} —<span style={swatch('var(--accent)')} />{tr('cut', 'snit')} · <span style={swatch('var(--amber)', true)} />{tr('rapid move', 'hurtig bevægelse')} ·{' '}
                    <span style={{ ...swatch('var(--green)'), width: 8, height: 8, borderTop: 'none', borderRadius: 4, background: 'var(--green)' }} />{tr('drill. Scroll to zoom, drag to pan.', 'boring. Rul for at zoome, og træk for at flytte visningen.')}
                  </span>
                  <span style={{ display: 'flex', gap: 6, flexShrink: 0, alignItems: 'center' }}>
                    <button type="button" className="mini-btn" style={{ whiteSpace: 'nowrap' }} aria-label={tr('Zoom in', 'Zoom ind')} onClick={() => zoomBy(1 / 1.5)}>+</button>
                    <button type="button" className="mini-btn" style={{ whiteSpace: 'nowrap' }} aria-label={tr('Zoom out', 'Zoom ud')} onClick={() => zoomBy(1.5)}>-</button>
                    <button type="button" className="mini-btn" style={{ whiteSpace: 'nowrap' }} onClick={() => setView(null)}>{tr('Fit', 'Vis alt')}</button>
                    <PreviewControls />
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
                  <CamMarkers sim={sim} span={curView.span} step={camSimStep} />
                </svg>
                <div style={{ ...hint, display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                  <strong>X0 Y0 · {camSim.zeroLabel}</strong> {range(sim.bbox)}
                  <strong style={{ color: 'var(--green)' }}>{__tr('Holding tabs')}</strong>
                  {sim.segments[camSimStep-1] && <span>#{sim.segments[camSimStep-1].path ?? '–'} · Z {num(sim.segments[camSimStep-1].zTo)} {sim.units}</span>}
                </div>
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
                  <span style={{ whiteSpace: 'nowrap' }}>
                    {camSimMoveLabel(uiLang)} {Math.min(camSimStep, sim.segments.length)}/{sim.segments.length}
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
                  // A router job nests with the gap its bit needs; a laser / plasma job keeps Nesting's own small gap
                  onClick={() => onOpenNesting(cutter === 'tool' ? { gap: routerGap } : undefined)}
              title={tr('Arrange the parts on sheets before cutting (2D Nesting)', 'Fordel emnerne på plader før skæring (2D Nesting)')}
                >
                  {__tr("2D Nesting…")}
                </button>
              )}
            </span>
          </div>
        </div>
        <div className="modal-footer" style={{ ...btnRow, flexShrink: 0 }}>
          <button type="button" className="mini-btn" ref={updatePathsRef} data-testid="cam-apply-kerf" onClick={() => applyKerf()}>
            {tr('Apply Kerf Offset', 'Beregn kompenserede baner')}
          </button>
          {gcodeJobs.length > 1 && (
            <label className="check-inline" style={{ display: 'inline-flex', flexDirection: 'row', alignItems: 'center', gap: 4, fontSize: 12, color: 'var(--text-main)' }}>
              {camSimSheetLabel(uiLang)}
              <select data-testid="cam-sim-sheet" value={simJobIndex} onChange={(e) => setSimJobIdx(Number(e.target.value))}>
                {gcodeJobs.map((j, i) => (
                  <option key={j.sheet ?? 'rest'} value={i}>
                    {j.material ? `${j.material} · ${camSheetName(j.sheet, uiLang)}` : camSheetName(j.sheet, uiLang)}
                  </option>
                ))}
              </select>
            </label>
          )}
          <button type="button" className="mini-btn" data-testid="cam-simulate" onClick={simulate}>
            {tr('Simulate Toolpath', 'Simulér værktøjsbane')}
          </button>
          <button type="button" className="mini-btn accent" data-commit="" data-testid="cam-export-gcode" onClick={exportGcode}>
            {tr('Export G-code (.nc)', 'Eksportér G-kode (.nc)')}
          </button>
          {onZoomWindow && partIds.length > 0 && (
            <button type="button" className="mini-btn" onClick={() => { onClose(); zoomTo(partIds); }}>
              {tr('Close & show parts', 'Luk og vis emner')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
