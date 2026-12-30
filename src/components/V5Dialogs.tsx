import { usePanelState } from './panelUndo';
import React, { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { NumberInput } from './NumberInput';
import { PdfExportButton } from './PdfExportButton';
import { notePdfExportOutcome } from '@core/resultFeedback';
import { arcEndpoints, arcSweepCCW, bulgeToArc, dist, pt, type Point2D } from '@geom/index';
import { isSteelFamily, steelFamilies, steelSizes, type HollowStandard } from '@niche/steelSections';
import {
  AppLanguage,
  BlockDefinition,
  CadDocument,
  CadEntity,
  ImageEntity,
  trBi,
  trFmt,
  tUi,
} from '@core/index';
import {
  calibrateEntitiesBy2Points,
  addDocumentToSheetSet,
  AsciiPointFormat,
  AsciiPointImportMode,
  autoNumberSheetSet,
  createSheetSetProject,
  deserializeProject,
  generateSheetSetTocTable,
  importAsciiPointsToDocument,
  parseAsciiPoints,
  parseSheetSet,
  publishSheetSetToPdf,
  refreshSheetSetDocument,
  attachOpenDrawing,
  openDrawingMatch,
  isOpenDrawingDetached,
  isSheetSetModified,
  removeSheetSetEntry,
  reorderSheetSetEntry,
  serializeSheetSet,
  SheetSetProject,
  traceImageUnderlayEntity,
} from '@export/index';
import { parseDxfWithStats } from '@dxf/index';
import { openReplacementsLine } from '@core/openReplacements';
import { commandHistoryLine } from '@core/commandDisplay';
import { paperSpaceView } from '@core/paperSpaceView';
import { docUnitToMm, drawingBaseName } from '@core/paperSheet';
import { historyLine, historyLineCount, historyPart } from '@core/historyMessage';

// IMPORTPOINTS: how the points were imported, as the history line says it.
const POINT_MODE_TEXT: Record<AsciiPointImportMode, string> = {
  points: 'points', polyline: 'a polyline', 'closed-polyline': 'a closed polyline', 'points-and-labels': 'points with labels',
};
import {
  buildStandardPartBlock,
  insertStandardPartInDocument,
  METRIC_FASTENER_TABLE,
  MetricSize,
  StandardPartKind,
} from '@niche/index';
import { useUiI18n } from './UiLanguageContext';
import { PointsDelimiterField, PointsImportPreview, pointsDelimiterOption } from './PointsImportPreview';
import { MAX_LABELLED_POINTS } from '@export/asciiPoints';
import { resolveSheetSetOutput, type SheetSetBlockSession } from './v5SheetSetPdf';

export type V5StudioTab = 'trace' | 'points' | 'sheetset' | 'stdpart';

interface V5StudioDialogProps {
  doc: CadDocument;
  drawingTabName: string;
  beditSession: SheetSetBlockSession | null;
  selectedIds: ReadonlySet<string>;
  initialTab?: V5StudioTab;
  initialPartKind?: StandardPartKind;
  uiLang: AppLanguage;
  /** SHEETSET Index Table: place the table on the canvas with a live ghost + OSNAP (AGENTS.md §7.2). */
  /** Starts canvas placement; returns false (with the reason) when the drawing is protected, e.g. TRACE. */
  onStartPlaceSheetIndex: (label: string, entities: CadEntity[], anchor: { x: number; y: number }, logTemplate: string, destination: string) => true | string;
  onApplyDoc: (
    updater: (d: CadDocument) => CadDocument,
    logMsg: string,
    nextSelection?: Set<string>,
    revealTrace?: boolean,
  ) => boolean;
  onDownloadText: (fileName: string, content: string, mime?: string) => void;
  onDownloadBlob: (fileName: string, bytes: Uint8Array, mime: string) => void;
  onStartPlaceSymbol?: (block: BlockDefinition, displayName: string, scale: number, rotDeg: number) => void;
  /** Canvas-first placement with ghost + OSNAP for a new linked table (AGENTS.md §7.2). */
  onAttachImage?: () => void;
  onClose: () => void;
}

const PartSvgPreview: React.FC<{
  block: BlockDefinition;
  trace?: boolean;
  reference?: Point2D[];
  pick?: (p: Point2D) => void;
}> = ({ block, trace, reference, pick }) => {
  const { tr } = useUiI18n();
  const anchors = useMemo(() => pick ? block.entities.flatMap((e): Point2D[] => {
    if (e.type === 'line') return [e.p1, e.p2];
    if (e.type === 'polyline') return e.vertices;
    if (e.type === 'circle') return [e.center];
    if (e.type === 'arc') return [e.center, arcEndpoints(e).start, arcEndpoints(e).end];
    return [];
  }) : [], [block, !!pick]);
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
      } else if (e.type === 'circle') {
        expand(e.center.x - e.radius, -(e.center.y + e.radius));
        expand(e.center.x + e.radius, -(e.center.y - e.radius));
      } else if (e.type === 'arc') {
        expand(e.center.x - e.radius, -(e.center.y + e.radius));
        expand(e.center.x + e.radius, -(e.center.y - e.radius));
      } else if (e.type === 'polyline') {
        for (const v of e.vertices) expand(v.x, -v.y);
      }
    }
    if (!Number.isFinite(minX)) return { viewBox: '-20 -20 40 40', elements: [] as CadEntity[], strokeW: 0.5 };
    const sx = Math.max(1, maxX - minX);
    const sy = Math.max(1, maxY - minY);
    const pad = Math.max(sx, sy) * 0.14;
    return {
      viewBox: `${(minX - pad).toFixed(2)} ${(minY - pad).toFixed(2)} ${(sx + pad * 2).toFixed(2)} ${(sy + pad * 2).toFixed(2)}`,
      elements: block.entities,
      strokeW: Math.max(sx, sy) * (trace ? 0.005 : 0.014),
    };
  }, [block, trace]);

  return (
    <svg
      viewBox={viewBox}
      aria-label={trace ? tr('Preview') : undefined}
      onClick={pick ? (event) => {
        const ctm = event.currentTarget.getScreenCTM();
        if (!ctm) return;
        const cursor = new DOMPoint(event.clientX, event.clientY).matrixTransform(ctm.inverse());
        const p = pt(cursor.x, -cursor.y);
        let closest = p, tolerance = 12 / Math.abs(ctm.a);
        for (const a of anchors) {
          const d = dist(p, a);
          if (d < tolerance) { closest = a; tolerance = d; }
        }
        pick(closest);
      } : undefined}
      style={{
        width: '100%',
        height: trace ? 'clamp(170px, 30vh, 360px)' : 150,
        cursor: pick ? 'crosshair' : undefined,
        background: 'var(--bg-canvas)',
        borderRadius: 6,
        border: '1px solid var(--border-bright)',
      }}
    >
      {elements.map((e, i) => {
        const dash =
          e.linetype === 'CENTER'
            ? `${strokeW * 4} ${strokeW * 2} ${strokeW} ${strokeW * 2}`
            : e.linetype === 'HIDDEN'
              ? `${strokeW * 2.5} ${strokeW * 2}`
              : undefined;
        const stroke = e.linetype === 'CENTER' ? '#f59e0b' : e.linetype === 'HIDDEN' ? '#94a3b8' : '#38bdf8';
        if (e.type === 'line') {
          return <line key={i} x1={e.p1.x} y1={-e.p1.y} x2={e.p2.x} y2={-e.p2.y} stroke={stroke} strokeWidth={strokeW} strokeDasharray={dash} />;
        }
        if (e.type === 'circle') {
          return <circle key={i} cx={e.center.x} cy={-e.center.y} r={e.radius} fill="none" stroke={stroke} strokeWidth={strokeW} strokeDasharray={dash} />;
        }
        if (e.type === 'arc') {
          const { start, end } = arcEndpoints(e);
          const ccwSweep = arcSweepCCW(e.startAngle, e.endAngle);
          const sweep = e.clockwise ? Math.PI * 2 - ccwSweep : ccwSweep;
          const largeArc = sweep > Math.PI ? 1 : 0;
          const sweepFlag = e.clockwise ? 1 : 0;
          const d = `M ${start.x.toFixed(2)} ${(-start.y).toFixed(2)} A ${e.radius.toFixed(2)} ${e.radius.toFixed(2)} 0 ${largeArc} ${sweepFlag} ${end.x.toFixed(2)} ${(-end.y).toFixed(2)}`;
          return <path key={i} d={d} fill="none" stroke={stroke} strokeWidth={strokeW} strokeDasharray={dash} />;
        }
        if (e.type === 'polyline' && e.vertices.length >= 2) {
          if (e.vertices.some(v => v.bulge)) {
            const vs = e.vertices;
            let d = `M ${vs[0].x} ${-vs[0].y}`;
            for (let j = 0; j < vs.length - (e.closed ? 0 : 1); j++) {
              const v = vs[j], end = vs[(j + 1) % vs.length];
              const arc = v.bulge && bulgeToArc(v, end, v.bulge);
              d += arc ? ` A ${arc.radius} ${arc.radius} 0 ${Math.abs(v.bulge!) > 1 ? 1 : 0} ${arc.clockwise ? 1 : 0}` : ' L';
              d += ` ${end.x} ${-end.y}`;
            }
            return <path key={i} d={d + (e.closed ? ' Z' : '')} fill="none" stroke={stroke} strokeWidth={strokeW} />;
          }
          const pts = e.vertices.map((v) => `${v.x.toFixed(2)},${(-v.y).toFixed(2)}`).join(' ');
          return e.closed
            ? <polygon key={i} points={pts} fill="none" stroke={stroke} strokeWidth={strokeW} />
            : <polyline key={i} points={pts} fill="none" stroke={stroke} strokeWidth={strokeW} />;
        }
        return null;
      })}
      {anchors.map((p, i) => <circle key={'snap' + i} cx={p.x} cy={-p.y} r={strokeW * 2.4} fill="#fbbf24" />)}
      {reference?.length === 2 && <line x1={reference[0].x} y1={-reference[0].y} x2={reference[1].x} y2={-reference[1].y}
        stroke="#f97316" strokeWidth={strokeW * 1.5} />}
      {reference?.map((p, i) => <circle key={'ref' + i} cx={p.x} cy={-p.y} r={strokeW * 4} fill="#f97316" />)}
    </svg>
  );
};


/** Sheet Set drafts per drawing id (session only) — survives closing/reopening the studio. */
const SHEET_SET_DRAFTS = new Map<string, {
  project: SheetSetProject;
  doc: CadDocument;
  includeLayers: boolean;
  pdfA: boolean;
  indexScale?: number;
  indexTextMm: number;
}>();
const INDEX_SCALE_RANGE = { min: 0.01, max: 100000 };
const INDEX_TEXT_MM_RANGE = { min: 0.1, max: 100 };

export const V5StudioDialog: React.FC<V5StudioDialogProps> = ({
  doc,
  drawingTabName,
  beditSession,
  selectedIds,
  initialTab = 'trace',
  initialPartKind,
  uiLang,
  onStartPlaceSheetIndex,
  onApplyDoc,
  onDownloadText,
  onDownloadBlob,
  onStartPlaceSymbol,
  onAttachImage,
  onClose,
}) => {
  const { tr } = useUiI18n();
  const [tab, setTab] = useState<V5StudioTab>(initialTab);
  const [statusMsg, setStatusMsg] = useState<string | { reset: SheetSetProject }>('');
  const cardRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  // Accessible Tab focus trap & Escape close (matching Dialogs / V4StudioDialog)
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    const card = cardRef.current;
    const getFocusable = () =>
      card
        ? Array.from(
            card.querySelectorAll<HTMLElement>(
              'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
            ),
          ).filter((el) => el.offsetParent !== null)
        : [];
    const initialList = getFocusable();
    (initialList[0] ?? card)?.focus();

    const onKeyDown = (e: KeyboardEvent) => {
      if (card?.querySelector('dialog[open]')) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) onClose();
        return;
      }
      if (e.key === 'Tab' && card) {
        const list = getFocusable();
        if (list.length === 0) return;
        const first = list[0];
        const last = list[list.length - 1];
        const active = document.activeElement as HTMLElement | null;
        if (e.shiftKey) {
          if (!active || active === first || !card.contains(active)) {
            e.preventDefault();
            last.focus();
          }
        } else if (!active || active === last || !card.contains(active)) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      if (prev && document.contains(prev)) prev.focus();
    };
  }, [onClose]);

  // --- GAP-01: Image Tracer state ---
  const imageEntities = useMemo(
    () => doc.entities.filter((e): e is ImageEntity => e.type === 'image'),
    [doc.entities],
  );
  const [traceImgId, setTraceImgId] = useState(
    () => imageEntities.find((e) => selectedIds.has(e.id))?.id ?? imageEntities[0]?.id ?? '',
  );
  const [traceThresh, setTraceThresh] = usePanelState(128);
  const [traceInvert, setTraceInvert] = usePanelState(false);
  const [traceDespeckle, setTraceDespeckle] = usePanelState(true);
  const [traceEps, setTraceEps] = usePanelState(1.0);
  const [traceFitArcs, setTraceFitArcs] = usePanelState(false);
  const [traceLayer, setTraceLayer] = useState('TRACED_VECTORS');
  const [sketch, setSketch] = useState(false);
  const [filterText, setFilterText] = useState(true);
  const [calibrate, setCalibrate] = useState(false);
  const [reference, setReference] = useState<Point2D[]>([]);
  const [target, setTarget] = useState('');
  const [unit, setUnit] = useState<'mm' | 'in'>('mm');
  const [tracePixels, setTracePixels] = useState<{ key: string; sketch: boolean; reduced: boolean; width: number; height: number; rgba: Uint8ClampedArray } | null>(null);

  const deferredThresh = useDeferredValue(traceThresh);
  const deferredEps = useDeferredValue(traceEps);

  const activeTraceImage = imageEntities.find((e) => e.id === traceImgId) ?? imageEntities[0];

  useEffect(() => {
    setReference([]);
    setTracePixels(null);
    if (tab !== 'trace' || !activeTraceImage?.dataUrl) {
      return;
    }
    let cancelled = false;
    const img = new Image();
    img.onload = () => {
      if (cancelled) return;
      const maxDim = sketch ? 2048 : 512;
      const ratio = Math.min(1, maxDim / Math.max(1, img.naturalWidth, img.naturalHeight));
      const w = Math.max(2, Math.round(img.naturalWidth * ratio));
      const h = Math.max(2, Math.round(img.naturalHeight * ratio));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(img, 0, 0, w, h);
      const data = ctx.getImageData(0, 0, w, h);
      setTracePixels({ key: activeTraceImage.id, sketch, reduced: ratio < 1, width: w, height: h, rgba: data.data });
    };
    img.onerror = () => {
      if (!cancelled) {
        setTracePixels(null);
        setStatusMsg('Could not decode attached image for tracing.');
      }
    };
    img.src = activeTraceImage.dataUrl;
    return () => {
      cancelled = true;
    };
  }, [tab, activeTraceImage?.id, activeTraceImage?.dataUrl, sketch]);

  const tracePreview = useMemo(() => {
    if (!activeTraceImage || !tracePixels || tracePixels.key !== activeTraceImage.id || tracePixels.sketch !== sketch) return null;
    return traceImageUnderlayEntity(doc, activeTraceImage, tracePixels, {
      mode: sketch ? 'sketch' : 'contour', filterText,
      threshold: deferredThresh,
      invert: traceInvert,
      despeckle: traceDespeckle,
      simplifyEpsilon: deferredEps,
      fitArcs: traceFitArcs,
      layer: traceLayer,
    });
  }, [doc, activeTraceImage, tracePixels, deferredThresh, traceInvert, traceDespeckle, deferredEps, traceFitArcs, traceLayer, sketch, filterText]);

  useEffect(() => { setReference([]); }, [traceInvert, deferredThresh, deferredEps, filterText, traceFitArcs, traceDespeckle]);

  const tracePreviewBlock = useMemo<BlockDefinition | null>(() => {
    if (!tracePreview || tracePreview.createdEntities.length === 0) return null;
    return {
      name: 'TRACE_PREVIEW',
      basePoint: pt(0, 0),
      entities: tracePreview.createdEntities,
    };
  }, [tracePreview]);

  const length = reference.length === 2 ? dist(reference[0], reference[1]) : 0;
  const inputLength = target.trim().replace(',', '.');
  const targetLength = (/^(?:\d+\.?\d*|\.\d+)$/.test(inputLength) ? Number(inputLength) : 0) * (unit === 'in' ? 25.4 : 1) / docUnitToMm(doc.settings.units);
  const factor = calibrate ? targetLength / length : 1;
  const validScale = !calibrate || (length > 1e-9 && targetLength > 1e-9 && factor >= 1e-6 && factor <= 1e6);
  const traceStats = useMemo(() => {
    if (!tracePreview) return '';
    const counts = new Map<string, number>();
    for (const e of tracePreview.createdEntities) counts.set(e.type, (counts.get(e.type) || 0) + 1);
    return Array.from(counts, ([type, n]) => n + ' × ' + type.toUpperCase()).join(' · ');
  }, [tracePreview]);

  // --- GAP-04: ASCII / CSV Points state ---
  const [ptsText, setPtsText] = useState('ID,X,Y,Z\nP1,0,0,10.5\nP2,100,0,10.8\nP3,100,60,11.2\nP4,0,60,10.9');
  const [ptsFormat, setPtsFormat] = usePanelState<AsciiPointFormat>('auto');
  const [ptsMode, setPtsMode] = usePanelState<AsciiPointImportMode>('points-and-labels');
  const [ptsScale, setPtsScale] = usePanelState(1);
  const [ptsLayer, setPtsLayer] = useState('SURVEY_POINTS');
  const [ptsDelim, setPtsDelim] = usePanelState('auto');
  const [ptsDelimOther, setPtsDelimOther] = useState('');
  const ptsDelimiter = pointsDelimiterOption(ptsDelim, ptsDelimOther);
  const parsedPts = useMemo(() => parseAsciiPoints(ptsText, { format: ptsFormat, scale: ptsScale, delimiter: ptsDelimiter }), [ptsText, ptsFormat, ptsScale, ptsDelimiter]);
  const tooManyLabels = ptsMode === 'points-and-labels' && parsedPts.points.length > MAX_LABELLED_POINTS;

  // --- GAP-09: Multi-file Sheet Set Manager state ---
  // The current drawing stays LIVE in the set: edits made after the studio opened are re-synced.
  // The set is kept per drawing while the app runs, so closing the studio (e.g. to place the index
  // table on the canvas) never throws away added drawings, order, project name or number.
  const currentSheetFileRef = useRef(`${drawingBaseName(doc.name || 'Drawing1')}.f2d`);
  const prevSheetDocRef = useRef<CadDocument>(doc);
  const [sheetSet, setSheetSet] = useState<SheetSetProject>(() => {
    const cached = SHEET_SET_DRAFTS.get(doc.id);
    if (cached) {
      const refreshed = refreshSheetSetDocument(
        { ...cached.project, sheets: cached.project.sheets.map((s) => ({ ...s })) },
        currentSheetFileRef.current,
        doc,
        cached.doc,
      );
      return refreshed;
    }
    return createSheetSetProject(drawingBaseName(doc.name || 'Project Sheet Set'), [{ fileName: currentSheetFileRef.current, doc }]);
  });
  useEffect(() => {
    const prevDoc = prevSheetDocRef.current;
    prevSheetDocRef.current = doc;
    if (prevDoc === doc) return;
    const sheetFile = currentSheetFileRef.current;
    setSheetSet((prev) => refreshSheetSetDocument({ ...prev, sheets: prev.sheets.map((s) => ({ ...s })) }, sheetFile, doc, prevDoc));
  }, [doc]);
  const [ssmOcg, setSsmOcg] = usePanelState(() => SHEET_SET_DRAFTS.get(doc.id)?.includeLayers ?? true);
  const [ssmPdfA, setSsmPdfA] = usePanelState(() => SHEET_SET_DRAFTS.get(doc.id)?.pdfA ?? false);
  const sheetSetPdfBase = `${sheetSet.projectNumber ? `${sheetSet.projectNumber} ` : ''}${sheetSet.name || 'SheetSet'}`.replace(/[\\/<>:"|?*\x00-\x1f]/g, '_').trim() || 'SheetSet';
  const tss = (en: string, dk: string) => trBi(en, dk, uiLang);
  const sheetSetForDownload = (kind: 'pdf' | 'set') => {
    const source = resolveSheetSetOutput(sheetSet, doc, beditSession, currentSheetFileRef.current);
    if (typeof source !== 'string') return source;
    const message = kind === 'pdf'
      ? tss('No PDF created.', 'Ingen PDF oprettet.')
      : tss('Sheet set not saved.', 'Arksættet blev ikke gemt.');
    const next = source === 'dirty'
      ? tss(
          'Close this window and save the block changes with BSAVE or discard them with BCLOSE. Then reopen SHEETSET.',
          'Luk vinduet, og gem blokændringerne med BSAVE eller kassér dem med BCLOSE. Åbn derefter SHEETSET igen.',
        )
      : tss(
          'The drawing or its layouts could not be verified. Exit BEDIT, reopen SHEETSET and check the drawing and sheets.',
          'Tegningen eller dens layouts kunne ikke bekræftes. Afslut BEDIT, åbn SHEETSET igen, og kontrollér tegningen og arkene.',
        );
    setStatusMsg(message + ' ' + next);
    return null;
  };
  const confirmNewSet = typeof statusMsg !== 'string' && statusMsg.reset === sheetSet;
  const sheetStatus = confirmNewSet
    ? tss('This discards the changes in the set. Click "Really start over?" to continue.', 'Det kasserer ændringerne i sættet. Klik "Start forfra?" for at fortsætte.')
    : typeof statusMsg === 'string' ? statusMsg : '';
  const indexBlocked = tss(
    'Close this window and finish block editing with BSAVE or BCLOSE. Then reopen SHEETSET to place the index in the drawing.',
    'Luk vinduet, og afslut blokredigeringen med BSAVE eller BCLOSE. Åbn derefter SHEETSET igen for at placere arklisten i tegningen.',
  );
  // Derived from the set itself, so the choice survives closing and reopening the studio.
  const offerOpenDrawing = isOpenDrawingDetached(sheetSet, currentSheetFileRef.current, doc);
  function drawingHint() {
    if (offerOpenDrawing) {
      return tss(
        'This set uses a saved copy. Use the button below to replace it with the open drawing.',
        'Sættet bruger en gemt kopi. Brug knappen nedenfor for at erstatte den med den åbne tegning.',
      );
    }
    if (!sheetSet.sheets.some(sheet => sheet.doc === doc)) {
      return tss(
        'No sheets are linked to this tab. Add a drawing file to include its sheets.',
        'Ingen ark følger denne fane. Tilføj en tegningsfil for at få dens ark med.',
      );
    }
    if (!beditSession) {
      return tss('Sheets from this tab follow your drawing edits.', 'Ark fra denne fane følger ændringerne i tegningen.');
    }
    return beditSession.dirty === false
      ? tss(
          'BEDIT · PDF and saved sets use the drawing as it was when you opened the block editor.',
          'BEDIT · PDF og gemte sæt bruger tegningen, som den var, da du åbnede blokeditoren.',
        )
      : tss(
          'BEDIT · Save or discard block edits with BSAVE or BCLOSE before publishing or saving this set.',
          'BEDIT · Gem eller kassér blokændringer med BSAVE eller BCLOSE, før du udgiver eller gemmer sættet.',
        );
  }
  const [customIndexScale, setIndexScale] = usePanelState(() => SHEET_SET_DRAFTS.get(doc.id)?.indexScale);
  const [indexTextMm, setIndexTextMm] = usePanelState(() => SHEET_SET_DRAFTS.get(doc.id)?.indexTextMm ?? 2.5);
  const sheet = doc.layouts.find((layout) => layout.id === doc.activeSpace) ?? doc.layouts[0];
  const indexScale = customIndexScale ?? (sheet?.viewports?.find((viewport) => viewport.scale > 0)?.scale || sheet?.scale || 1);
  const [destination, setDestination] = useState(doc.activeSpace);
  const onPaper = destination !== 'model';
  const validIndexScale = indexScale >= INDEX_SCALE_RANGE.min && indexScale <= INDEX_SCALE_RANGE.max;
  const validIndexText = indexTextMm >= INDEX_TEXT_MM_RANGE.min && indexTextMm <= INDEX_TEXT_MM_RANGE.max;
  useEffect(() => {
    SHEET_SET_DRAFTS.set(doc.id, {
      project: sheetSet, doc, includeLayers: ssmOcg, pdfA: ssmPdfA,
      indexScale: validIndexScale ? customIndexScale : undefined,
      indexTextMm: validIndexText ? indexTextMm : 2.5,
    });
  }, [sheetSet, doc, ssmOcg, ssmPdfA, customIndexScale, indexTextMm, validIndexScale, validIndexText]);

  // --- GAP-14: ISO/DIN Standard Parts state ---
  const [partKind, setPartKind] = useState<StandardPartKind>(initialPartKind ?? 'iso4017-bolt');
  const [steelChoice, setSteelChoice] = useState('');
  const [hollowStandard, setHollowStandard] = useState<HollowStandard>('EN 10210');
  const sizes = useMemo(() => isSteelFamily(partKind) ? steelSizes(partKind) : [], [partKind]);
  const steelSize = sizes.includes(steelChoice) ? steelChoice : sizes[0];
  const hollow = partKind === 'SHS' || partKind === 'RHS' || partKind === 'CHS';
  const [partSize, setPartSize] = useState<MetricSize>('M8');
  const [partView, setPartView] = useState<'top' | 'side'>('top');
  const [partLen, setPartLen] = useState(30);
  const [gearMod, setGearMod] = useState(2);
  const [gearTeeth, setGearTeeth] = useState(20);
  const [gearBore, setGearBore] = useState(10);
  const [gearKeyway, setGearKeyway] = useState(true);
  const [partX, setPartX] = useState(() => Number((doc.camera?.x ?? 0).toFixed(2)));
  const [partY, setPartY] = useState(() => Number((doc.camera?.y ?? 0).toFixed(2)));

  useEffect(() => {
    if (initialPartKind) setPartKind(initialPartKind);
  }, [initialPartKind]);

  const previewPartBlock = useMemo(
    () =>
      buildStandardPartBlock({
        kind: partKind,
        steelSize,
        hollowStandard,
        size: partSize,
        view: partView,
        lengthMm: partLen,
        gearModule: gearMod,
        gearTeeth,
        boreDiameter: gearBore,
        includeKeyway: gearKeyway,
      }),
    [partKind, steelSize, hollowStandard, partSize, partView, partLen, gearMod, gearTeeth, gearBore, gearKeyway],
  );

  const handleUploadPointsFile = (file: File) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setPtsText(reader.result);
        setStatusMsg(`Loaded ${file.name}.`);
      }
    };
    reader.onerror = () => {
      setStatusMsg(`Failed to read ${file.name}.`);
    };
    reader.readAsText(file);
  };

  const handleAddSheetFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const next: SheetSetProject = { ...sheetSet, sheets: [...sheetSet.sheets] };
    let added = 0;
    const failedFiles: string[] = [];
    // dxf-besked-erstattet-01: a DXF says what reading it replaced, as Open does.
    const replacedNotes: string[] = [];
    for (const f of Array.from(files)) {
      try {
        const text = await f.text();
        const lower = f.name.toLowerCase();
        let loadedDoc: CadDocument;
        if (lower.endsWith('.dxf')) {
          const read = parseDxfWithStats(text, f.name);
          loadedDoc = read.doc;
          const line = openReplacementsLine(f.name, read.replaced);
          if (line) replacedNotes.push(commandHistoryLine(line, uiLang));
        } else {
          loadedDoc = deserializeProject(text, f.name);
        }
        addDocumentToSheetSet(next, f.name, loadedDoc);
        added++;
      } catch (err) {
        failedFiles.push(`${f.name} (${err instanceof Error ? err.message : String(err)})`);
      }
    }
    if (added > 0) {
      autoNumberSheetSet(next);
      setSheetSet(next);
      setStatusMsg(
        (failedFiles.length > 0
          ? `Added ${added} drawing file(s) -> ${next.sheets.length} total sheet(s); ${failedFiles.length} failed: ${failedFiles.join('; ')}`
          : `Added ${added} drawing file(s) -> ${next.sheets.length} total sheet(s).`)
        + replacedNotes.map((n) => ` ${n}`).join(''),
      );
    } else if (failedFiles.length > 0) {
      setStatusMsg(`Failed to load ${failedFiles.join('; ')}`);
    }
  };

  const tabItems: Array<{ id: V5StudioTab; label: string }> = [
    { id: 'trace', label: tr("Image Tracer") },
    { id: 'points', label: tr("ASCII Points") },
    { id: 'sheetset', label: tr("Sheet Set") },
    { id: 'stdpart', label: tr("Parts & Steel") },
  ];

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div
        ref={cardRef}
        className="modal-card modal-wide"
        role="dialog"
        aria-modal="true"
        aria-labelledby="v5-dialog-title"
        aria-describedby={tab === 'sheetset' ? 'sheet-set-owner' : undefined}
        tabIndex={-1}
        onMouseDown={(e) => e.stopPropagation()}
        style={{ maxWidth: tab === 'trace' ? 940 : 820, width: '94vw' }}
      >
        <div className="modal-header">
          <h3 id="v5-dialog-title">
            {tab === 'trace'
              ? tUi('dialog.imagetrace.title', uiLang)
              : tab === 'points'
                ? tUi('dialog.points.title', uiLang)
                : tab === 'sheetset'
                  ? tUi('dialog.sheetset.title', uiLang)
                  : tUi('dialog.stdpart.title', uiLang)}
          </h3>
          <button type="button" onClick={onClose} aria-label={tUi('dialog.close', uiLang)} title={tr("Close (Esc)")}>✕</button>
        </div>

        {!initialTab && (
        <div className="modal-tabs" role="tablist" aria-label={tr("Tools")} style={{ flexWrap: 'wrap' }}>
          {tabItems.map((it) => (
            <button
              key={it.id}
              type="button"
              role="tab"
              aria-selected={tab === it.id}
              className={tab === it.id ? 'active' : ''}
              onClick={() => setTab(it.id)}
            >
              {it.label}
            </button>
          ))}
        </div>
        )}

        {tab === 'sheetset' && (
          <div id="sheet-set-owner" style={{ padding: '10px 14px 0', fontSize: 13, overflowWrap: 'anywhere' }}>
            <strong>{tss('Drawing tab', 'Tegningsfane')} · {drawingTabName}</strong>{' — '}
            {tss('Each drawing has its own set. Return to its tab to continue.',
              'Hver tegning har sit eget sæt. Vend tilbage til tegningens fane for at fortsætte.')}
          </div>
        )}
        <div className="modal-body" style={{ maxHeight: tab === 'sheetset' ? '72vh' : '64vh', overflowY: 'auto' }}>
          {tab === 'trace' && (
            <div className="grid-2">
              {imageEntities.length === 0 ? (
                <div style={{ gridColumn: '1 / -1', padding: 12 }}>
                  {tr("No attached raster images in this drawing. Attach a PNG/JPG blueprint first with")} <code>IMAGEATTACH</code>{tr(", then run")} <code>IMAGETRACE</code>.
                </div>
              ) : (
                <>
                  <div style={{ display: 'grid', alignContent: 'start', gap: 9, minWidth: 0 }}>
                    <label>
                      {tr("Tracing mode")}
                      <select value={sketch ? 'sketch' : 'contour'} onChange={e => setSketch(e.target.value === 'sketch')}>
                        <option value="contour">{tr("Outline – logo or silhouette")}</option>
                        <option value="sketch">{tr("Line drawing – centerlines")}</option>
                      </select>
                    </label>
                    <label>
                      {tr("Attached Image")}
                      <select value={activeTraceImage?.id ?? ''} onChange={(e) => setTraceImgId(e.target.value)}>
                        {imageEntities.map((im) => (
                          <option key={im.id} value={im.id}>{im.name} ({im.width.toFixed(0)} × {im.height.toFixed(0)})</option>
                        ))}
                      </select>
                    </label>
                    <label>
                      {tr("Target Layer")}
                      <input type="text" value={traceLayer} onChange={(e) => setTraceLayer(e.target.value)} />
                    </label>
                    <label>
                      {tr("Threshold (")}{traceThresh})
                      <input type="range" min={10} max={245} value={traceThresh} onChange={(e) => setTraceThresh(Number(e.target.value))} />
                    </label>
                    <label>
                      {tr("Simplify Tolerance (")}{traceEps.toFixed(1)} {tr("px)")}
                      <input type="range" min={0.2} max={4} step={0.1} value={traceEps} onChange={(e) => setTraceEps(Number(e.target.value))} />
                    </label>
                    <label className="check-inline">
                      <input type="checkbox" checked={traceInvert} onChange={(e) => setTraceInvert(e.target.checked)} />
                      {tr("Invert (bright lines on dark background)")}
                    </label>
                    {sketch ? (
                      <label className="check-inline">
                        <input type="checkbox" checked={filterText} onChange={e => setFilterText(e.target.checked)} />
                        {tr("Skip likely text and small specks")}
                      </label>
                    ) : <>
                      <label className="check-inline">
                        <input type="checkbox" checked={traceDespeckle} onChange={(e) => setTraceDespeckle(e.target.checked)} />
                        {tr("Despeckle noise pixels")}
                      </label>
                      <label className="check-inline">
                        <input type="checkbox" checked={traceFitArcs} onChange={(e) => setTraceFitArcs(e.target.checked)} />
                        {tr("Fit smooth circular arcs")}
                      </label>
                    </>}
                    {tracePixels?.reduced && <small>{tr("Reduced resolution")} · {tracePixels.width} × {tracePixels.height} px</small>}
                  </div>
                  <div style={{ display: 'grid', alignContent: 'start', gap: 8, minWidth: 0, fontSize: 12 }}>
                    {tracePreviewBlock && (
                      <PartSvgPreview trace block={tracePreviewBlock} reference={calibrate ? reference : undefined}
                        pick={calibrate ? p => setReference(prev => prev.length === 1 ? [prev[0], p] : [p]) : undefined} />
                    )}
                    <div role="status">
                      {tracePreview && !tracePreviewBlock ? tr("No geometry. Adjust the threshold or invert the image.") : traceStats}
                      {!!tracePreview?.skipped && <div>{tr("Skipped groups")} · {tracePreview.skipped}</div>}
                    </div>
                    <label className="check-inline">
                      <input type="checkbox" checked={calibrate} onChange={e => { setCalibrate(e.target.checked); setReference([]); }} />
                      {tr("Scale new objects by a known length")}
                    </label>
                    {calibrate && <>
                      <span>{tr("Pick two points in the preview. Yellow dots snap. The image stays unchanged.")}</span>
                      <div style={{ display: 'flex', gap: 8, alignItems: 'end' }}>
                        <label style={{ minWidth: 0, flex: 1 }}>{tr("Known length")}
                          <input type="text" inputMode="decimal" value={target} onChange={e => setTarget(e.target.value)} />
                        </label>
                        <select aria-label={tr("Units")} value={unit} onChange={e => setUnit(e.target.value as 'mm' | 'in')}>
                          <option value="mm">mm</option><option value="in">in</option>
                        </select>
                        <button className="btn-secondary" type="button" onClick={() => setReference([])}>{tr("Reset")}</button>
                      </div>
                      <div role="status">{reference.length} / 2 · {validScale
                        ? length.toFixed(3) + ' → ' + targetLength.toFixed(3) + ' ' + doc.settings.units + ' (×' + factor.toPrecision(5) + ')'
                        : reference.length === 2 ? tr("Pick distinct points and enter a positive length.") : tr("Known length")}</div>
                    </>}
                  </div>
                </>
              )}
            </div>
          )}

          {tab === 'points' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div className="grid-2">
                <label>
                  {tr("Upload .CSV / .TXT File")}
                  <input
                    type="file"
                    accept=".csv,.txt,.xyz,.pts,.tsv"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) handleUploadPointsFile(f);
                      e.target.value = '';
                    }}
                  />
                </label>
                <label>
                  {tr("Coordinate Format")}
                  <select value={ptsFormat} onChange={(e) => setPtsFormat(e.target.value as AsciiPointFormat)}>
                    <option value="auto">{tr("Auto-detect")}</option>
                    <option value="xy">X, Y</option>
                    <option value="xyz">X, Y, Z</option>
                    <option value="id-xy">{tr("ID, X, Y")}</option>
                    <option value="id-xyz">{tr("ID, X, Y, Z")}</option>
                    <option value="id-xy-label">{tr("ID, X, Y, Label")}</option>
                    <option value="pnezd">{tr("PNEZD (Pt#, Northing→Y, Easting→X, Z, Desc)")}</option>
                    <option value="penzd">{tr("PENZD (Pt#, Easting→X, Northing→Y, Z, Desc)")}</option>
                  </select>
                </label>
                <PointsDelimiterField choice={ptsDelim} other={ptsDelimOther} onChoice={setPtsDelim} onOther={setPtsDelimOther} />
                <label>
                  {tr("Create Entities As")}
                  <select value={ptsMode} onChange={(e) => setPtsMode(e.target.value as AsciiPointImportMode)}>
                    <option value="points">{tr("POINT markers")}</option>
                    <option value="points-and-labels">{tr("POINT + Text Labels (with ID/Z)")}</option>
                    <option value="polyline">{tr("Connected Open PLINE")}</option>
                    <option value="closed-polyline">{tr("Closed Boundary PLINE")}</option>
                  </select>
                </label>
                <label>
                  {tr("Target Layer")}
                  <input type="text" value={ptsLayer} onChange={(e) => setPtsLayer(e.target.value)} />
                </label>
                <label>
                  {tr("Coordinate Scale Factor")}
                  <NumberInput step="any" min={0.0001} value={ptsScale} onChange={(e) => setPtsScale(Math.max(0.0001, Number(e.target.value) || 1))} />
                </label>
                <div style={{ alignSelf: 'end', fontSize: 12 }}>
                  {tr("Parsed:")} <strong>{parsedPts.points.length}</strong> {tr("point(s) · Format:")} <code>{parsedPts.detectedFormat}</code>
                </div>
              </div>
              {!parsedPts.limit && parsedPts.warnings.length > 0 && (
                <div style={{ fontSize: 12, color: 'var(--amber)' }}>{parsedPts.warnings.join(' ')}</div>
              )}
              <PointsImportPreview parsed={parsedPts} chosen={ptsDelimiter !== 'auto'} tooManyLabels={tooManyLabels} />
              <label>
                {tr("Coordinate Data (CSV / TSV / Whitespace)")}
                <textarea rows={6} value={ptsText} onChange={(e) => setPtsText(e.target.value)} style={{ fontFamily: 'monospace', width: '100%' }} />
              </label>
            </div>
          )}

          {tab === 'sheetset' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div className="grid-2">
                <label className={onPaper ? undefined : 'span-2'}>
                  {tss('Place sheet index in', 'Placér tegningslisten i')}
                  <select data-testid="index-destination" value={destination} onChange={e => setDestination(e.target.value)}>
                    {doc.layouts.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
                    <option value="model">{tUi('status.model', uiLang)}</option>
                  </select>
                </label>
                {!onPaper && <label>
                  {tss('Index print scale (1:N)', 'Tegningsliste: printmålestok (1:N)')}
                  <NumberInput {...INDEX_SCALE_RANGE} step="any" value={indexScale} onChange={(e) => setIndexScale(Number(e.target.value))} />
                  {!validIndexScale && <span role="alert">{tss('Enter a scale between 0.01 and 100,000.', 'Indtast en målestok mellem 0,01 og 100.000.')}</span>}
                </label>}
                <label>
                  {tss('Index text on paper (mm)', 'Tegningsliste: teksthøjde på papir (mm)')}
                  <NumberInput {...INDEX_TEXT_MM_RANGE} step={0.1} value={indexTextMm} onChange={(e) => setIndexTextMm(Number(e.target.value))} />
                  {!validIndexText && <span role="alert">{tss('Enter a text height between 0.1 and 100 mm.', 'Indtast en teksthøjde mellem 0,1 og 100 mm.')}</span>}
                </label>
                <p className="prop-hint span-2" style={{ margin: 0 }}>
                  {onPaper ? tss('Place a copy on the sheet at 1:1. Replace it after changing the set.',
                    'Placér en kopi på arket i 1:1. Erstat den, hvis du ændrer sættet.')
                    : tss('Match the viewport print scale. The index is a copy in Model Space. Replace it after changing the set.',
                    'Brug viewportens printmålestok. Arklisten er en kopi i modelrummet. Erstat den, når du ændrer sættet.')}
                </p>
              </div>
              <div className="grid-2">
                <label>{tss('Project name', 'Projektnavn')}<input type="text" value={sheetSet.name} onChange={(e) => {
                  setSheetSet({ ...sheetSet, name: e.target.value });
                  setStatusMsg('');
                }} /></label>
                <label>{tss('Project number (optional)', 'Projektnummer (valgfrit)')}<input type="text" placeholder={tss('e.g. PRJ-001', 'fx PRJ-001')} value={sheetSet.projectNumber} onChange={(e) => {
                  setSheetSet({ ...sheetSet, projectNumber: e.target.value });
                  setStatusMsg('');
                }} /></label>
                <label title={tss('Used on sheets without their own Drawn by. A drawing\'s own Drawn by is kept.', 'Bruges på ark uden eget Tegnet af. En tegnings eget Tegnet af bevares.')}>
                  {tss('Author / studio', 'Tegnet af / tegnestue')}
                  <input
                    type="text"
                    data-testid="sheetset-author"
                    placeholder={tss('Only where a sheet has no Drawn by', 'Kun hvor et ark ikke har Tegnet af')}
                    value={sheetSet.author}
                    onChange={(e) => setSheetSet({ ...sheetSet, author: e.target.value })}
                  />
                </label>
                <label>{tss('Sheet number prefix', 'Præfiks for arknumre')}<input type="text" value={sheetSet.numberingPrefix} onChange={(e) => {
                  const next = { ...sheetSet, sheets: sheetSet.sheets.map((s) => ({ ...s })) };
                  autoNumberSheetSet(next, e.target.value, next.numberingStart, next.numberingPad);
                  setSheetSet(next);
                }} /></label>
                <label className="btn-secondary sheet-file-button">
                  {tss('Add more drawings (.f2d / .dxf)', 'Tilføj flere tegninger (.f2d / .dxf)')}
                  <input
                    type="file"
                    multiple
                    accept=".f2d,.dxf,.json"
                    onChange={(e) => {
                      void handleAddSheetFiles(e.target.files);
                      e.target.value = '';
                    }}
                  />
                </label>
                <label className="btn-secondary sheet-file-button">
                  {tss('Open a saved sheet set (.f2dst)', 'Åbn et gemt tegningssæt (.f2dst)')}
                  <input
                    type="file"
                    accept=".f2dst,.json"
                    onChange={async (e) => {
                      const inputEl = e.target;
                      const f = inputEl.files?.[0];
                      if (!f) return;
                      try {
                        const loadedSet = parseSheetSet(await f.text());
                        const match = openDrawingMatch(loadedSet, currentSheetFileRef.current, beditSession?.savedDoc ?? doc);
                        setSheetSet(match === 'same' ? attachOpenDrawing(loadedSet, currentSheetFileRef.current, doc, true) : loadedSet);
                        setStatusMsg(
                          match === 'differs'
                            ? trFmt('Loaded {v0}. The open drawing differs from the copy saved in the set, so the set keeps its saved copy.', { v0: f.name }, uiLang)
                            : trFmt('Loaded sheet set {v0}.', { v0: f.name }, uiLang),
                        );
                      } catch (err) {
                        setStatusMsg(err instanceof Error ? err.message : String(err));
                      } finally {
                        inputEl.value = '';
                      }
                    }}
                  />
                </label>
              </div>
              <div className="modal-checks">
                <label className="check-inline">
                  <input type="checkbox" checked={ssmOcg} onChange={(e) => { setSsmOcg(e.target.checked); setStatusMsg(''); }} />
                  {tss('PDF layers — CAD layers can be switched on/off in the PDF reader', 'PDF-lag — CAD-lag kan slås til/fra i PDF-læseren')}
                </label>
                <label className="check-inline">
                  <input type="checkbox" checked={ssmPdfA} onChange={(e) => { setSsmPdfA(e.target.checked); setStatusMsg(''); }} />
                  {tss('Include colour profile and document details for archiving', 'Medtag farveprofil og dokumentoplysninger til arkivering')}
                </label>
                {ssmPdfA && <p className="prop-hint">{tss('PDF/A certification requires a separate check.', 'PDF/A-certificering kræver en separat kontrol.')}</p>}
              </div>
              <div style={{ border: '1px solid var(--border-bright)', borderRadius: 6, padding: 8, background: 'var(--bg-elevated)' }}>
                <strong>{tss('Sheets', 'Ark')} ({sheetSet.sheets.length})</strong>
                <p className="prop-hint" style={{ margin: '4px 0 0' }}>
                  {drawingHint()}{' '}
                  {tss('Drawings without sheets of their own add one sheet showing the whole model.',
                       'Tegninger uden egne ark giver ét ark med hele modellen.')}
                </p>
                {sheetSet.sheets.map((sh, idx) => (
                  <div key={sh.id} style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 6, fontSize: 12 }}>
                    <code style={{ minWidth: 56 }}>{sh.sheetNumber}</code>
                    <span style={{ flex: 1 }}>{sh.sheetTitle} ({sh.fileName} / {sh.layoutName})</span>
                    <button
                      type="button"
                      className="btn-secondary"
                      aria-label={trFmt('Move {v0} up', { v0: sh.sheetNumber }, uiLang)}
                      disabled={idx === 0}
                      onClick={() => {
                        const next = { ...sheetSet, sheets: [...sheetSet.sheets] };
                        reorderSheetSetEntry(next, idx, idx - 1);
                        autoNumberSheetSet(next);
                        setSheetSet(next);
                      }}
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      className="btn-secondary"
                      aria-label={trFmt('Move {v0} down', { v0: sh.sheetNumber }, uiLang)}
                      disabled={idx === sheetSet.sheets.length - 1}
                      onClick={() => {
                        const next = { ...sheetSet, sheets: [...sheetSet.sheets] };
                        reorderSheetSetEntry(next, idx, idx + 1);
                        autoNumberSheetSet(next);
                        setSheetSet(next);
                      }}
                    >
                      ↓
                    </button>
                    <button
                      type="button"
                      className="btn-secondary"
                      aria-label={trFmt('Remove {v0}', { v0: sh.sheetNumber }, uiLang)}
                      onClick={() => {
                        const next = { ...sheetSet, sheets: [...sheetSet.sheets] };
                        removeSheetSetEntry(next, sh.id);
                        autoNumberSheetSet(next);
                        setSheetSet(next);
                      }}
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {tab === 'stdpart' && (
            <div className="grid-2">
              <div style={{ gridColumn: '1 / -1' }}>
                <PartSvgPreview block={previewPartBlock} />
                <div aria-live="polite" style={{ fontSize: sizes.length ? 13 : 11, marginTop: 4 }}>
                  {previewPartBlock.description}
                  {!sizes.length && <> {tr("(Block:")} <code>{previewPartBlock.name}</code>)</>}
                </div>
              </div>
              <label>
                {tr("Part Type")}
                <select value={partKind} onChange={(e) => setPartKind(e.target.value as StandardPartKind)}>
                  <option value="iso4017-bolt">{tr("ISO 4017 / DIN 933 Hex Bolt")}</option>
                  <option value="iso4032-nut">{tr("ISO 4032 / DIN 934 Hex Nut")}</option>
                  <option value="iso7089-washer">{tr("ISO 7089 / DIN 125 Plain Washer")}</option>
                  <option value="iso4762-shcs">{tr("ISO 4762 / DIN 912 Socket Head Cap Screw")}</option>
                  <option value="iso273-hole">{tr("ISO 273 Clearance & Counterbore Hole")}</option>
                  <option value="din867-gear">{tr("DIN 867 / ISO 53 Involute Spur Gear")}</option>
                  <optgroup label={tr("Steel sections")}>
                    {steelFamilies.map(family => (
                      <option key={family} value={family}>
                        {family} · {family === 'SHS' ? tr("Square tube") : family === 'RHS' ? tr("Rectangular tube")
                          : family === 'CHS' ? tr("Round tube") : tr("Steel sections")}
                      </option>
                    ))}
                  </optgroup>
                </select>
              </label>
              {sizes.length ? (
                <>
                  <label>
                    {tr("Section size (mm)")}
                    <select value={steelSize} onChange={e => setSteelChoice(e.target.value)}>
                      {sizes.map(size => <option key={size} value={size}>{partKind} {size.replaceAll('x', ' × ')}</option>)}
                    </select>
                  </label>
                  {hollow && (
                    <label>
                      {tr("Section standard")}
                      <select value={hollowStandard} onChange={e => setHollowStandard(e.target.value as HollowStandard)}>
                        <option value="EN 10210">EN 10210 · {tr("Hot finished")}</option>
                        <option value="EN 10219">EN 10219 · {tr("Cold formed")}</option>
                      </select>
                    </label>
                  )}
                </>
              ) : partKind !== 'din867-gear' ? (
                <>
                  <label>
                    {tr("Metric Thread Size")}
                    <select value={partSize} onChange={(e) => setPartSize(e.target.value as MetricSize)}>
                      {(Object.keys(METRIC_FASTENER_TABLE) as MetricSize[]).map((sz) => (
                        <option key={sz} value={sz}>{sz} (Ø{METRIC_FASTENER_TABLE[sz].d} {tr("mm)")}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    {tr("View")}
                    <select value={partView} onChange={(e) => setPartView(e.target.value as 'top' | 'side')}>
                      <option value="top">{tr("Top / Plan View")}</option>
                      <option value="side">{tr("Side Elevation / Section")}</option>
                    </select>
                  </label>
                  {partView === 'side' && (partKind === 'iso4017-bolt' || partKind === 'iso4762-shcs' || partKind === 'iso273-hole') && (
                    <label>
                      {tr("Length / Depth (mm)")}
                      <NumberInput min={5} max={500} value={partLen} onChange={(e) => setPartLen(Math.max(5, Number(e.target.value) || 25))} />
                    </label>
                  )}
                </>
              ) : (
                <>
                  <label>{tr("Module m (mm)")}<NumberInput step={0.25} min={0.25} max={20} value={gearMod} onChange={(e) => setGearMod(Math.max(0.25, Number(e.target.value) || 2))} /></label>
                  <label>{tr("Teeth z (8–120)")}<NumberInput min={8} max={120} value={gearTeeth} onChange={(e) => setGearTeeth(Math.max(8, Math.min(120, Number(e.target.value) || 20)))} /></label>
                  <label>{tr("Bore Ø (mm)")}<NumberInput min={0} max={500} value={gearBore} onChange={(e) => setGearBore(Math.max(0, Number(e.target.value) || 0))} /></label>
                  <label className="check-inline">
                    <input type="checkbox" checked={gearKeyway} onChange={(e) => setGearKeyway(e.target.checked)} />
                    {tr("Include DIN 6885-1 Keyway")}
                  </label>
                </>
              )}
              <label>{tr("Insert X")}<NumberInput step="any" value={partX} onChange={(e) => setPartX(Number(e.target.value) || 0)} /></label>
              <label>{tr("Insert Y")}<NumberInput step="any" value={partY} onChange={(e) => setPartY(Number(e.target.value) || 0)} /></label>
            </div>
          )}

          {tab !== 'sheetset' && typeof statusMsg === 'string' && statusMsg && (
            <div style={{ marginTop: 10, fontSize: 12, color: 'var(--accent)' }}>{statusMsg}</div>
          )}
          {tab === 'sheetset' && offerOpenDrawing && (
            <button
              type="button"
              className="mini-btn"
              style={{ marginTop: 6 }}
              onClick={() => {
                const sheetFile = currentSheetFileRef.current;
                setSheetSet((prev) => attachOpenDrawing({ ...prev, sheets: prev.sheets.map((s) => ({ ...s })) }, sheetFile, doc, true));
                setStatusMsg(tss('The set now uses the open drawing and follows its edits.', 'Sættet bruger nu den åbne tegning og følger dens ændringer.'));
              }}
            >
              {tss('Use the open drawing instead (replace the saved copy)', 'Brug den åbne tegning i stedet (erstat den gemte kopi)')}
            </button>
          )}
        </div>

        {tab === 'sheetset' && (
          <div role="status" style={{ flexShrink: 0, padding: '6px 16px', fontSize: 13, overflowWrap: 'anywhere' }}>
            {sheetStatus || (
              <div aria-live="off" title={`${sheetSetPdfBase}.pdf`} style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                PDF · {sheetSetPdfBase}.pdf
              </div>
            )}
          </div>
        )}
        <div className="modal-footer">
          <button type="button" className="btn-secondary" data-cancel="" onClick={onClose}>{tab === 'sheetset' ? tss('Close', 'Luk') : tUi('dialog.cancel', uiLang)}</button>
          {tab === 'trace' && (
            imageEntities.length === 0 && onAttachImage ? (
              <button
                type="button"
                className="btn-primary"
                onClick={() => {
                  onClose();
                  onAttachImage();
                }}
              >
                {tr("Attach Image (PNG/JPG)… →")}
              </button>
            ) : (
              <button
                type="button"
                className="btn-primary"
                disabled={!validScale || !tracePreview || tracePreview.contourCount === 0 || deferredThresh !== traceThresh || deferredEps !== traceEps}
                onClick={() => {
                  if (!validScale || !tracePreview || tracePreview.contourCount === 0) return;
                  const { createdEntities, createdIds } = tracePreview;
                  const scaled = calibrate ? calibrateEntitiesBy2Points(
                    { ...doc, entities: createdEntities }, createdIds, reference[0], reference[1], targetLength,
                  ).doc.entities : createdEntities;
                  const applied = onApplyDoc(
                    d => ({ ...d, entities: [...d.entities, ...scaled], layers: tracePreview.doc.layers }),
                    historyLine('IMAGETRACE: {objects} on layer {layer}.', { objects: traceStats, layer: createdEntities[0].layer }),
                    new Set(createdIds), calibrate,
                  );
                  if (applied) onClose();
                  else setStatusMsg('Drawing is currently protected (e.g. active TRACE overlay). Exit TRACE to commit.');
                }}
              >
                {tr("Insert geometry")}
              </button>
            )
          )}
          {tab === 'points' && (
            <button
              type="button"
              className="btn-primary"
              disabled={parsedPts.points.length === 0 || tooManyLabels}
              onClick={() => {
                const res = importAsciiPointsToDocument(doc, parsedPts.points, { mode: ptsMode, layer: ptsLayer });
                const applied = onApplyDoc(
                  () => res.doc,
                  historyLineCount(res.pointCount, 'IMPORTPOINTS: Imported 1 point as {mode} on layer {layer}.',
                    'IMPORTPOINTS: Imported {count} points as {mode} on layer {layer}.', { mode: historyPart(POINT_MODE_TEXT[ptsMode]), layer: ptsLayer }),
                  new Set(res.createdIds),
                );
                if (applied) onClose();
                else setStatusMsg('Drawing is currently protected (e.g. active TRACE overlay). Exit TRACE to import.');
              }}
            >
              {tr("Import")} {parsedPts.points.length} {tr("Point(s)")}
            </button>
          )}
          {tab === 'sheetset' && (
            <>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => {
                  const source = sheetSetForDownload('set');
                  if (!source) return;
                  onDownloadText(`${sheetSetPdfBase}.f2dst`, serializeSheetSet(source), 'application/json');
                  setStatusMsg(trFmt('Saved "{v0}.f2dst" to your Downloads folder.', { v0: sheetSetPdfBase }, uiLang));
                }}
              >
                {tss('Save set (.f2dst)', 'Gem sæt (.f2dst)')}
              </button>
              <button
                type="button"
                className="btn-secondary"
                title={tss('Start over with only the current drawing', 'Start forfra med kun den aktuelle tegning')}
                onClick={() => {
                  const hasWork = ssmPdfA || !ssmOcg || customIndexScale !== undefined || indexTextMm !== 2.5 || isSheetSetModified(sheetSet, currentSheetFileRef.current, doc, drawingBaseName(doc.name || 'Project Sheet Set'));
                  if (hasWork && !confirmNewSet) {
                    setStatusMsg({ reset: sheetSet });
                    return;
                  }
                  setSsmOcg(true);
                  setSsmPdfA(false);
                  setIndexScale(undefined);
                  setIndexTextMm(2.5);
                  SHEET_SET_DRAFTS.delete(doc.id);
                  setSheetSet(createSheetSetProject(drawingBaseName(doc.name || 'Project Sheet Set'), [{ fileName: currentSheetFileRef.current, doc }]));
                  setStatusMsg(tss('Started a new sheet set with the current drawing.', 'Startede et nyt tegningssæt med den aktuelle tegning.'));
                }}
              >
                {confirmNewSet ? tss('Really start over?', 'Start forfra?') : tss('New set', 'Nyt sæt')}
              </button>
              <button
                type="button"
                className="btn-secondary"
                data-commit=""
                disabled={sheetSet.sheets.length === 0 || (!onPaper && !validIndexScale) || !validIndexText}
                data-testid="place-index"
                style={{ overflowWrap: 'anywhere' }}
                title={beditSession ? indexBlocked : undefined}
                onClick={() => {
                  if (beditSession) {
                    setStatusMsg(indexBlocked);
                    return;
                  }
                  const anchor = pt(0, 0);
                  const target = onPaper ? paperSpaceView({ ...doc, activeSpace: destination }) : doc;
                  if (!target) {
                    setStatusMsg(tss('Select a sheet.', 'Vælg et ark.'));
                    return;
                  }
                  const toc = generateSheetSetTocTable(target, sheetSet, anchor, {
                    scale: onPaper ? 1 : indexScale, textHeightMm: indexTextMm, lang: uiLang,
                  });
                  const started = onStartPlaceSheetIndex(
                    tss('SHEETSET Index Table', 'Tegningsliste'),
                    [toc],
                    anchor,
                    tss('SHEETSET: Placed the index at (%x, %y). Ctrl+Z removes it.', 'SHEETSET: Placerede arklisten ved (%x, %y). Ctrl+Z fjerner den.'),
                    destination,
                  );
                  if (started === true) onClose();
                  else setStatusMsg(started);
                }}
              >
                {onPaper
                  ? trFmt('Place index on {sheet} →', { sheet: doc.layouts.find(l => l.id === destination)?.name ?? '' }, uiLang)
                  : tss('Place Index Table on Canvas →', 'Placér tegningsliste i Model →')}
              </button>
              <PdfExportButton
                source={sheetSet.sheets}
                lang={uiLang}
                disabled={sheetSet.sheets.length === 0}
                onExport={() => {
                  try {
                    const source = sheetSetForDownload('pdf');
                    if (!source) return;
                    const pdf = publishSheetSetToPdf(source, { includeLayers: ssmOcg, pdfA: ssmPdfA, lang: uiLang });
                    onDownloadBlob(`${sheetSetPdfBase}.pdf`, pdf, 'application/pdf');
                    setStatusMsg(
                      trFmt(ssmOcg
                        ? 'Saved "{v0}.pdf" — {v1} page(s) with PDF layers — to your Downloads folder.'
                        : 'Saved "{v0}.pdf" — {v1} page(s) — to your Downloads folder.',
                      { v0: sheetSetPdfBase, v1: sheetSet.sheets.length }, uiLang),
                    );
                  } catch (err) {
                    setStatusMsg(`Publish failed: ${err instanceof Error ? err.message : String(err)}`);
                    notePdfExportOutcome('failed');
                  }
                }}
              >
                {tss('Publish combined PDF', 'Publicér samlet PDF')}
              </PdfExportButton>
            </>
          )}
          {tab === 'stdpart' && (
            <>
              {onStartPlaceSymbol && (
                <button
                  type="button"
                  data-testid="stdpart-place-canvas-btn"
                  className="btn-primary"
                  onClick={() => {
                    if (doc.activeSpace !== 'model') {
                      setStatusMsg('Switch to Model Space before placing standard parts on canvas.');
                      return;
                    }
                    if (doc.activeTraceId) {
                      setStatusMsg('Drawing is currently protected (active TRACE overlay). Exit TRACE first.');
                      return;
                    }
                    const unitScale =
                      doc.settings.units === 'in'
                        ? 1 / 25.4
                        : doc.settings.units === 'ft'
                          ? 1 / 304.8
                          : doc.settings.units === 'm'
                            ? 0.001
                            : doc.settings.units === 'cm'
                              ? 0.1
                              : 1;
                    onStartPlaceSymbol(previewPartBlock, previewPartBlock.name, unitScale, 0);
                    onClose();
                  }}
                >
                  {tr("Place on Canvas")}
                </button>
              )}
              <button
                type="button"
                className={onStartPlaceSymbol ? 'btn-secondary' : 'btn-primary'}
                data-commit=""
                onClick={() => {
                  const res = insertStandardPartInDocument(
                    doc,
                    {
                      kind: partKind,
                      steelSize,
                      hollowStandard,
                      size: partSize,
                      view: partView,
                      lengthMm: partLen,
                      gearModule: gearMod,
                      gearTeeth,
                      boreDiameter: gearBore,
                      includeKeyway: gearKeyway,
                    },
                    pt(partX, partY),
                  );
                  const applied = onApplyDoc(
                    () => res.doc,
                    historyLine('STDPART: Inserted {block} at ({x}, {y}).', { block: res.blockName, x: partX, y: partY }),
                    new Set([res.insertId]),
                  );
                  if (applied) onClose();
                  else setStatusMsg('Drawing is currently protected (e.g. active TRACE overlay).');
                }}
              >
                {tr("Insert Standard Part")}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
