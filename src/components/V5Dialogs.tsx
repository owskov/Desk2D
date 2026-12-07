import React, { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { NumberInput } from './NumberInput';
import { annotationLayerFor, placementBlockedReason, type PlaceEntitiesRequest } from '../engine/annotatePlacement';
import { stashDialogDraft, useDialogDraft } from './dialogDrafts';
import { arcEndpoints, arcSweepCCW, pt } from '@geom/index';
import {
  AppLanguage,
  BlockDefinition,
  CadDocument,
  CadEntity,
  ImageEntity,
  TableEntity,
  tUi,
} from '@core/index';
import {
  addDocumentToSheetSet,
  applyDataLinkToDocument,
  AsciiPointFormat,
  AsciiPointImportMode,
  autoNumberSheetSet,
  createSheetSetProject,
  deserializeProject,
  generateSheetSetTocTable,
  importAsciiPointsToDocument,
  parseAsciiPoints,
  parseDelimitedTable,
  parseSheetSet,
  parseXlsxWorkbook,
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
import { parseDxf } from '@dxf/index';
import { drawingBaseName } from '@core/paperSheet';
import {
  buildStandardPartBlock,
  insertStandardPartInDocument,
  METRIC_FASTENER_TABLE,
  MetricSize,
  StandardPartKind,
} from '@niche/index';

export type V5StudioTab = 'trace' | 'points' | 'sheetset' | 'datalink' | 'stdpart';

interface V5StudioDialogProps {
  doc: CadDocument;
  selectedIds: ReadonlySet<string>;
  initialTab?: V5StudioTab;
  initialPartKind?: StandardPartKind;
  uiLang: AppLanguage;
  /** SHEETSET Index Table: place the table on the canvas with a live ghost + OSNAP (AGENTS.md §7.2). */
  /** Starts canvas placement; returns false (with the reason) when the drawing is protected, e.g. TRACE. */
  onStartPlaceSheetIndex: (label: string, entities: CadEntity[], anchor: { x: number; y: number }, logTemplate: string) => true | string;
  onApplyDoc: (
    updater: (d: CadDocument) => CadDocument,
    logMsg: string,
    nextSelection?: Set<string>,
  ) => boolean;
  onDownloadText: (fileName: string, content: string, mime?: string) => void;
  onDownloadBlob: (fileName: string, bytes: Uint8Array, mime: string) => void;
  onStartPlaceSymbol?: (block: BlockDefinition, displayName: string, scale: number, rotDeg: number) => void;
  /** Canvas-first placement with ghost + OSNAP for a new linked table (AGENTS.md §7.2). */
  onStartPlaceEntities?: (req: PlaceEntitiesRequest) => void;
  onAttachImage?: () => void;
  onClose: () => void;
}

const PartSvgPreview: React.FC<{ block: BlockDefinition }> = ({ block }) => {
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
      strokeW: Math.max(sx, sy) * 0.014,
    };
  }, [block]);

  return (
    <svg
      viewBox={viewBox}
      style={{
        width: '100%',
        height: 150,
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
          const pts = e.vertices.map((v) => `${v.x.toFixed(2)},${(-v.y).toFixed(2)}`).join(' ');
          return e.closed
            ? <polygon key={i} points={pts} fill="none" stroke={stroke} strokeWidth={strokeW} />
            : <polyline key={i} points={pts} fill="none" stroke={stroke} strokeWidth={strokeW} />;
        }
        return null;
      })}
    </svg>
  );
};


/** Sheet Set drafts per drawing id (session only) — survives closing/reopening the studio. */
const SHEET_SET_DRAFTS = new Map<string, { project: SheetSetProject; doc: CadDocument }>();
const INDEX_SCALE_RANGE = { min: 0.01, max: 100000 };
const INDEX_TEXT_MM_RANGE = { min: 0.1, max: 100 };

export const V5StudioDialog: React.FC<V5StudioDialogProps> = ({
  doc,
  selectedIds,
  initialTab = 'trace',
  initialPartKind,
  uiLang,
  onStartPlaceSheetIndex,
  onApplyDoc,
  onDownloadText,
  onDownloadBlob,
  onStartPlaceSymbol,
  onStartPlaceEntities,
  onAttachImage,
  onClose,
}) => {
  const [tab, setTab] = useState<V5StudioTab>(initialTab);
  const [statusMsg, setStatusMsg] = useState('');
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
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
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
  const [traceThresh, setTraceThresh] = useState(128);
  const [traceInvert, setTraceInvert] = useState(false);
  const [traceDespeckle, setTraceDespeckle] = useState(true);
  const [traceEps, setTraceEps] = useState(1.0);
  const [traceFitArcs, setTraceFitArcs] = useState(false);
  const [traceLayer, setTraceLayer] = useState('TRACED_VECTORS');
  const [tracePixels, setTracePixels] = useState<{ width: number; height: number; rgba: Uint8ClampedArray } | null>(null);

  const deferredThresh = useDeferredValue(traceThresh);
  const deferredEps = useDeferredValue(traceEps);

  const activeTraceImage = imageEntities.find((e) => e.id === traceImgId) ?? imageEntities[0];

  useEffect(() => {
    if (tab !== 'trace' || !activeTraceImage?.dataUrl) {
      setTracePixels(null);
      return;
    }
    let cancelled = false;
    const img = new Image();
    img.onload = () => {
      if (cancelled) return;
      const maxDim = 512;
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
      setTracePixels({ width: w, height: h, rgba: data.data });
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
  }, [tab, activeTraceImage?.id, activeTraceImage?.dataUrl]);

  const tracePreview = useMemo(() => {
    if (!activeTraceImage || !tracePixels) return null;
    return traceImageUnderlayEntity(doc, activeTraceImage, tracePixels, {
      threshold: deferredThresh,
      invert: traceInvert,
      despeckle: traceDespeckle,
      simplifyEpsilon: deferredEps,
      fitArcs: traceFitArcs,
      layer: traceLayer,
    });
  }, [doc, activeTraceImage, tracePixels, deferredThresh, traceInvert, traceDespeckle, deferredEps, traceFitArcs, traceLayer]);

  const tracePreviewBlock = useMemo<BlockDefinition | null>(() => {
    if (!tracePreview || tracePreview.createdEntities.length === 0) return null;
    return {
      name: 'TRACE_PREVIEW',
      basePoint: pt(0, 0),
      entities: tracePreview.createdEntities,
    };
  }, [tracePreview]);

  // --- GAP-04: ASCII / CSV Points state ---
  const [ptsText, setPtsText] = useState('ID,X,Y,Z\nP1,0,0,10.5\nP2,100,0,10.8\nP3,100,60,11.2\nP4,0,60,10.9');
  const [ptsFormat, setPtsFormat] = useState<AsciiPointFormat>('auto');
  const [ptsMode, setPtsMode] = useState<AsciiPointImportMode>('points-and-labels');
  const [ptsScale, setPtsScale] = useState(1);
  const [ptsLayer, setPtsLayer] = useState('SURVEY_POINTS');
  const parsedPts = useMemo(() => parseAsciiPoints(ptsText, { format: ptsFormat, scale: ptsScale }), [ptsText, ptsFormat, ptsScale]);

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
    setSheetSet((prev) => refreshSheetSetDocument({ ...prev, sheets: prev.sheets.map((s) => ({ ...s })) }, currentSheetFileRef.current, doc, prevDoc));
  }, [doc]);
  useEffect(() => {
    SHEET_SET_DRAFTS.set(doc.id, { project: sheetSet, doc });
  }, [sheetSet, doc]);
  const sheetSetPdfBase = `${sheetSet.projectNumber ? `${sheetSet.projectNumber} ` : ''}${sheetSet.name || 'SheetSet'}`.replace(/[\\/<>:"|?*\x00-\x1f]/g, '_').trim() || 'SheetSet';
  const tss = (en: string, dk: string) => (uiLang === 'da' ? dk : en);
  const focusedSheetSet = initialTab === 'sheetset';
  const [confirmNewSet, setConfirmNewSet] = useState(false);
  // Derived from the set itself, so the choice survives closing and reopening the studio.
  const offerOpenDrawing = isOpenDrawingDetached(sheetSet, currentSheetFileRef.current, doc);
  // The "Really start over?" confirmation only applies to the set as it was when it was asked.
  useEffect(() => setConfirmNewSet(false), [sheetSet]);
  const [ssmOcg, setSsmOcg] = useState(true);
  const [ssmPdfA, setSsmPdfA] = useState(false);
  const [indexScale, setIndexScale] = useState(() => {
    const sheet = doc.layouts.find((layout) => layout.id === doc.activeSpace) ?? doc.layouts[0];
    return sheet?.viewports?.find((viewport) => viewport.scale > 0)?.scale || sheet?.scale || 1;
  });
  const [indexTextMm, setIndexTextMm] = useState(2.5);
  const validIndexScale = indexScale >= INDEX_SCALE_RANGE.min && indexScale <= INDEX_SCALE_RANGE.max;
  const validIndexText = indexTextMm >= INDEX_TEXT_MM_RANGE.min && indexTextMm <= INDEX_TEXT_MM_RANGE.max;

  // --- GAP-11: Data Link state ---
  const existingTables = useMemo(
    () => doc.entities.filter((e): e is TableEntity => e.type === 'table'),
    [doc.entities],
  );
  const dlDraft = useDialogDraft<{ name: string; text: string; bytes: Uint8Array | null; sheets: string[]; sheet: string }>('DATALINK');
  const [dlSourceName, setDlSourceName] = useState(dlDraft.name ?? 'Schedule.csv');
  const [dlText, setDlText] = useState(dlDraft.text ?? 'Item,Material,Width,Height,Qty\nPanel A,Birch 18mm,600,400,2\nPanel B,Birch 18mm,600,250,4');
  const [dlBytes, setDlBytes] = useState<Uint8Array | null>(dlDraft.bytes ?? null);
  const [dlSheetNames, setDlSheetNames] = useState<string[]>(dlDraft.sheets ?? []);
  const [dlSheetName, setDlSheetName] = useState(dlDraft.sheet ?? '');
  const [dlTargetTableId, setDlTargetTableId] = useState('');
  // Counts files read in this dialog. 0 = nothing uploaded yet (default name / sample rows / pasted text):
  // then the dialog always starts on "Create New", so it can never overwrite a linked table with sample rows.
  const [dlUploads, setDlUploads] = useState(0);
  const [dlLoading, setDlLoading] = useState(false);
  // Only the latest upload may change the dialog: an older, slower read must never mix its rows with a newer name.
  const dlUploadSeq = useRef(0);
  const dlLastUploadOk = useRef(false);
  // Re-uploading a linked file updates its table in place — but only when file name AND worksheet identify
  // exactly one table; with several candidates the user picks the target (never overwrite the wrong sheet).
  const dlLinkMatches = useMemo(() => {
    const sameFile = existingTables.filter((t) => t.dataLinkMeta?.sourceName === dlSourceName);
    return sameFile.filter(
      (t) =>
        !dlBytes ||
        (t.dataLinkMeta?.sheetName ?? '') === dlSheetName ||
        // Linked before the worksheet was stored: still the table for this file when it is the only one.
        (!t.dataLinkMeta?.sheetName && sameFile.length === 1),
    );
  }, [existingTables, dlSourceName, dlSheetName, dlBytes]);
  useEffect(() => {
    if (dlUploads === 0 || !dlLastUploadOk.current) return;
    // Keep a target the user picked if it still matches; otherwise take the single match, or none.
    setDlTargetTableId((prev) =>
      dlLinkMatches.some((t) => t.id === prev) ? prev : dlLinkMatches.length === 1 ? dlLinkMatches[0].id : '',
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dlUploads, dlSheetName]);

  // --- GAP-14: ISO/DIN Standard Parts state ---
  const [partKind, setPartKind] = useState<StandardPartKind>(initialPartKind ?? 'iso4017-bolt');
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
        size: partSize,
        view: partView,
        lengthMm: partLen,
        gearModule: gearMod,
        gearTeeth,
        boreDiameter: gearBore,
        includeKeyway: gearKeyway,
      }),
    [partKind, partSize, partView, partLen, gearMod, gearTeeth, gearBore, gearKeyway],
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
    for (const f of Array.from(files)) {
      try {
        const text = await f.text();
        const lower = f.name.toLowerCase();
        const loadedDoc = lower.endsWith('.dxf') ? parseDxf(text, f.name) : deserializeProject(text, f.name);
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
        failedFiles.length > 0
          ? `Added ${added} drawing file(s) -> ${next.sheets.length} total sheet(s); ${failedFiles.length} failed: ${failedFiles.join('; ')}`
          : `Added ${added} drawing file(s) -> ${next.sheets.length} total sheet(s).`,
      );
    } else if (failedFiles.length > 0) {
      setStatusMsg(`Failed to load ${failedFiles.join('; ')}`);
    }
  };

  const handleUploadDataLinkFile = async (file: File) => {
    const seq = ++dlUploadSeq.current;
    const stale = () => seq !== dlUploadSeq.current;
    // Nothing in the dialog changes until this file has been read and parsed: a failed or outdated read leaves
    // file name, rows, worksheet and target table exactly as they were. Update is disabled while reading.
    setDlLoading(true);
    const loaded = () => {
      setDlSourceName(file.name);
      // The target table is re-matched on file name + worksheet (see the effect above).
      setDlTargetTableId('');
      dlLastUploadOk.current = true;
      setDlUploads((n) => n + 1);
    };
    try {
      if (file.name.toLowerCase().endsWith('.xlsx')) {
        const buf = new Uint8Array(await file.arrayBuffer());
        if (stale()) return;
        const probe = parseXlsxWorkbook(buf);
        const sheets = probe.sheetNames ?? (probe.sheetName ? [probe.sheetName] : []);
        // Validate before switching: use the first worksheet that has rows (a blank "Cover" sheet is fine);
        // a workbook with no readable rows at all never replaces the previous file.
        // A sheet counts only when a cell holds text (a formatted but empty "Cover" sheet does not).
        const hasData = (rows: ReadonlyArray<ReadonlyArray<unknown>>) => rows.some((r) => r.some((c) => String(c ?? '').trim() !== ''));
        const firstName = probe.sheetName ?? sheets[0];
        let sheet = hasData(probe.rows) ? firstName : undefined;
        let rowCount = probe.rows.length;
        for (const name of sheets) {
          if (sheet) break;
          if (name === firstName) continue; // already parsed above
          const p = parseXlsxWorkbook(buf, name);
          if (hasData(p.rows)) {
            sheet = name;
            rowCount = p.rows.length;
          }
        }
        if (!sheet) {
          setStatusMsg(`Excel parse error in ${file.name}: ${probe.warnings.join(' ') || 'No readable rows found.'} Nothing was changed.`);
          return;
        }
        loaded();
        setDlBytes(buf);
        setDlSheetNames(sheets);
        setDlSheetName(sheet);
        setStatusMsg(
          sheet !== firstName
            ? `Loaded ${file.name} (${sheets.length} sheets; showing "${sheet}", the first one with rows — ${rowCount} rows).`
            : `Loaded Excel workbook ${file.name} (${sheets.length} sheet(s), ${rowCount} rows).`,
        );
      } else {
        const txt = await file.text();
        if (stale()) return;
        const parsed = parseDelimitedTable(txt, file.name.toLowerCase().endsWith('.tsv') ? 'tsv' : undefined);
        if (parsed.rows.length === 0) {
          setStatusMsg(`Could not read ${file.name}: ${parsed.warnings.join(' ') || 'No rows found.'} Nothing was changed.`);
          return;
        }
        loaded();
        setDlBytes(null);
        setDlSheetNames([]);
        setDlSheetName('');
        setDlText(txt);
        setStatusMsg(`Loaded delimited table ${file.name} (${parsed.rows.length} rows).`);
      }
    } catch (err) {
      if (stale()) return;
      setStatusMsg(`Failed to load ${file.name}: ${err instanceof Error ? err.message : String(err)} Nothing was changed.`);
    } finally {
      if (!stale()) setDlLoading(false);
    }
  };

  const tabItems: Array<{ id: V5StudioTab; label: string }> = [
    { id: 'trace', label: uiLang === 'da' ? 'Billedsporing' : 'Image Tracer' },
    { id: 'points', label: uiLang === 'da' ? 'ASCII Punkter' : 'ASCII Points' },
    { id: 'sheetset', label: uiLang === 'da' ? 'Tegningssæt' : 'Sheet Set' },
    { id: 'datalink', label: uiLang === 'da' ? 'Data Link (.xlsx/.csv)' : 'Data Link (.xlsx/.csv)' },
    { id: 'stdpart', label: uiLang === 'da' ? 'ISO/DIN Dele & Tandhjul' : 'ISO/DIN Parts & Gears' },
  ];

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div
        ref={cardRef}
        className="modal-card modal-wide"
        role="dialog"
        aria-modal="true"
        aria-labelledby="v5-dialog-title"
        tabIndex={-1}
        onMouseDown={(e) => e.stopPropagation()}
        style={{ maxWidth: 820, width: '94vw' }}
      >
        <div className="modal-header">
          <h3 id="v5-dialog-title">
            {tab === 'trace'
              ? tUi('dialog.imagetrace.title', uiLang)
              : tab === 'points'
                ? tUi('dialog.points.title', uiLang)
                : tab === 'sheetset'
                  ? tUi('dialog.sheetset.title', uiLang)
                  : tab === 'datalink'
                    ? tUi('dialog.datalink.title', uiLang)
                    : tab === 'stdpart'
                      ? tUi('dialog.stdpart.title', uiLang)
                      : tUi('dialog.isoproj.title', uiLang)}
          </h3>
          <button type="button" onClick={onClose} aria-label={tUi('dialog.close', uiLang)} title="Close (Esc)">✕</button>
        </div>

        {!focusedSheetSet && (
        <div className="modal-tabs" role="tablist" aria-label="Desk2D v5 Studio" style={{ flexWrap: 'wrap' }}>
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

        <div className="modal-body" style={{ maxHeight: '64vh', overflowY: 'auto' }}>
          {tab === 'trace' && (
            <div className="grid-2">
              {imageEntities.length === 0 ? (
                <div style={{ gridColumn: '1 / -1', padding: 12 }}>
                  No attached raster images in this drawing. Attach a PNG/JPG blueprint first with <code>IMAGEATTACH</code>, then run <code>IMAGETRACE</code>.
                </div>
              ) : (
                <>
                  {tracePreviewBlock && (
                    <div style={{ gridColumn: '1 / -1' }}>
                      <PartSvgPreview block={tracePreviewBlock} />
                    </div>
                  )}
                  <label>
                    Attached Image
                    <select value={activeTraceImage?.id ?? ''} onChange={(e) => setTraceImgId(e.target.value)}>
                      {imageEntities.map((im) => (
                        <option key={im.id} value={im.id}>{im.name} ({im.width.toFixed(0)} × {im.height.toFixed(0)})</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Target Layer
                    <input type="text" value={traceLayer} onChange={(e) => setTraceLayer(e.target.value)} />
                  </label>
                  <label>
                    Threshold ({traceThresh})
                    <input type="range" min={10} max={245} value={traceThresh} onChange={(e) => setTraceThresh(Number(e.target.value))} />
                  </label>
                  <label>
                    Simplify Tolerance ({traceEps.toFixed(1)} px)
                    <input type="range" min={0.2} max={4} step={0.1} value={traceEps} onChange={(e) => setTraceEps(Number(e.target.value))} />
                  </label>
                  <label className="check-inline">
                    <input type="checkbox" checked={traceInvert} onChange={(e) => setTraceInvert(e.target.checked)} />
                    Invert (bright lines on dark background)
                  </label>
                  <label className="check-inline">
                    <input type="checkbox" checked={traceDespeckle} onChange={(e) => setTraceDespeckle(e.target.checked)} />
                    Despeckle noise pixels
                  </label>
                  <label className="check-inline">
                    <input type="checkbox" checked={traceFitArcs} onChange={(e) => setTraceFitArcs(e.target.checked)} />
                    Fit smooth circular arcs
                  </label>
                  <div style={{ gridColumn: '1 / -1', fontSize: 12 }}>
                    Preview contours detected: <strong>{tracePreview?.contourCount ?? 0}</strong> closed vector polyline(s).
                  </div>
                </>
              )}
            </div>
          )}

          {tab === 'points' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div className="grid-2">
                <label>
                  Upload .CSV / .TXT File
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
                  Coordinate Format
                  <select value={ptsFormat} onChange={(e) => setPtsFormat(e.target.value as AsciiPointFormat)}>
                    <option value="auto">Auto-detect</option>
                    <option value="xy">X, Y</option>
                    <option value="xyz">X, Y, Z</option>
                    <option value="id-xy">ID, X, Y</option>
                    <option value="id-xyz">ID, X, Y, Z</option>
                    <option value="id-xy-label">ID, X, Y, Label</option>
                    <option value="pnezd">PNEZD (Pt#, Northing→Y, Easting→X, Z, Desc)</option>
                    <option value="penzd">PENZD (Pt#, Easting→X, Northing→Y, Z, Desc)</option>
                  </select>
                </label>
                <label>
                  Create Entities As
                  <select value={ptsMode} onChange={(e) => setPtsMode(e.target.value as AsciiPointImportMode)}>
                    <option value="points">POINT markers</option>
                    <option value="points-and-labels">POINT + Text Labels (with ID/Z)</option>
                    <option value="polyline">Connected Open PLINE</option>
                    <option value="closed-polyline">Closed Boundary PLINE</option>
                  </select>
                </label>
                <label>
                  Target Layer
                  <input type="text" value={ptsLayer} onChange={(e) => setPtsLayer(e.target.value)} />
                </label>
                <label>
                  Coordinate Scale Factor
                  <NumberInput step="any" min={0.0001} value={ptsScale} onChange={(e) => setPtsScale(Math.max(0.0001, Number(e.target.value) || 1))} />
                </label>
                <div style={{ alignSelf: 'end', fontSize: 12 }}>
                  Parsed: <strong>{parsedPts.points.length}</strong> point(s) · Format: <code>{parsedPts.detectedFormat}</code>
                </div>
              </div>
              {parsedPts.warnings.length > 0 && (
                <div style={{ fontSize: 12, color: 'var(--amber)' }}>{parsedPts.warnings.join(' ')}</div>
              )}
              <label>
                Coordinate Data (CSV / TSV / Whitespace)
                <textarea rows={6} value={ptsText} onChange={(e) => setPtsText(e.target.value)} style={{ fontFamily: 'monospace', width: '100%' }} />
              </label>
            </div>
          )}

          {tab === 'sheetset' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div className="grid-2">
                <label>{tss('Project name (also the PDF name)', 'Projektnavn (også PDF-navnet)')}<input type="text" value={sheetSet.name} onChange={(e) => setSheetSet({ ...sheetSet, name: e.target.value })} /></label>
                <label>{tss('Project number (optional)', 'Projektnummer (valgfrit)')}<input type="text" placeholder={tss('e.g. PRJ-001', 'fx PRJ-001')} value={sheetSet.projectNumber} onChange={(e) => setSheetSet({ ...sheetSet, projectNumber: e.target.value })} /></label>
                <label>{tss('Author / studio', 'Tegnet af / tegnestue')}<input type="text" value={sheetSet.author} onChange={(e) => setSheetSet({ ...sheetSet, author: e.target.value })} /></label>
                <label>{tss('Sheet number prefix', 'Præfiks for arknumre')}<input type="text" value={sheetSet.numberingPrefix} onChange={(e) => {
                  const next = { ...sheetSet, sheets: sheetSet.sheets.map((s) => ({ ...s })) };
                  autoNumberSheetSet(next, e.target.value, next.numberingStart, next.numberingPad);
                  setSheetSet(next);
                }} /></label>
                <label>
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
                <label>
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
                        const match = openDrawingMatch(loadedSet, currentSheetFileRef.current, doc);
                        setSheetSet(attachOpenDrawing(loadedSet, currentSheetFileRef.current, doc));
                        setStatusMsg(
                          match === 'differs'
                            ? tss(
                                `Loaded ${f.name}. The open drawing differs from the copy saved in the set, so the set keeps its saved copy.`,
                                `Indlæste ${f.name}. Den åbne tegning er forskellig fra kopien i sættet, så sættet beholder sin gemte kopi.`,
                              )
                            : tss(`Loaded sheet set ${f.name}.`, `Indlæste tegningssættet ${f.name}.`),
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
                  <input type="checkbox" checked={ssmOcg} onChange={(e) => setSsmOcg(e.target.checked)} />
                  {tss('PDF layers — CAD layers can be switched on/off in the PDF reader', 'PDF-lag — CAD-lag kan slås til/fra i PDF-læseren')}
                </label>
                <label className="check-inline">
                  <input type="checkbox" checked={ssmPdfA} onChange={(e) => setSsmPdfA(e.target.checked)} />
                  {tss('Include colour profile and document details for archiving', 'Medtag farveprofil og dokumentoplysninger til arkivering')}
                </label>
                {ssmPdfA && <p className="prop-hint">{tss('PDF/A certification requires a separate check.', 'PDF/A-certificering kræver en separat kontrol.')}</p>}
              </div>
              <div style={{ border: '1px solid var(--border-bright)', borderRadius: 6, padding: 8, background: 'var(--bg-elevated)' }}>
                <strong>{tss('Sheets', 'Ark')} ({sheetSet.sheets.length})</strong>
                <p className="prop-hint" style={{ margin: '4px 0 0' }}>
                  {offerOpenDrawing
                    ? tss(
                        'The set uses the copy of the current drawing saved in the set (it differs from the open drawing). Use the button below to switch to the open drawing. Drawings without sheets of their own add one sheet showing the whole model.',
                        'Sættet bruger den kopi af den aktuelle tegning, der er gemt i sættet (den er forskellig fra den åbne tegning). Brug knappen nedenfor for at skifte til den åbne tegning. Tegninger uden egne ark giver ét ark med hele modellen.',
                      )
                    : tss(
                        'The current drawing is kept up to date automatically. Drawings without sheets of their own add one sheet showing the whole model.',
                        'Den aktuelle tegning holdes automatisk opdateret. Tegninger uden egne ark giver ét ark med hele modellen.',
                      )}
                </p>
                {sheetSet.sheets.map((sh, idx) => (
                  <div key={sh.id} style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 6, fontSize: 12 }}>
                    <code style={{ minWidth: 56 }}>{sh.sheetNumber}</code>
                    <span style={{ flex: 1 }}>{sh.sheetTitle} ({sh.fileName} / {sh.layoutName})</span>
                    <button
                      type="button"
                      className="btn-secondary"
                      aria-label={tss(`Move ${sh.sheetNumber} up`, `Flyt ${sh.sheetNumber} op`)}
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
                      aria-label={tss(`Move ${sh.sheetNumber} down`, `Flyt ${sh.sheetNumber} ned`)}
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
                      aria-label={tss(`Remove ${sh.sheetNumber}`, `Fjern ${sh.sheetNumber}`)}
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
              <div className="grid-2">
                <label>
                  {tss('Index print scale (1:N)', 'Arkliste: printmålestok (1:N)')}
                  <NumberInput {...INDEX_SCALE_RANGE} step="any" value={indexScale} onChange={(e) => setIndexScale(Number(e.target.value))} />
                  {!validIndexScale && <span role="alert">{tss('Enter a scale between 0.01 and 100,000.', 'Indtast en målestok mellem 0,01 og 100.000.')}</span>}
                </label>
                <label>
                  {tss('Index text on paper (mm)', 'Arkliste: teksthøjde på papir (mm)')}
                  <NumberInput {...INDEX_TEXT_MM_RANGE} step={0.1} value={indexTextMm} onChange={(e) => setIndexTextMm(Number(e.target.value))} />
                  {!validIndexText && <span role="alert">{tss('Enter a text height between 0.1 and 100 mm.', 'Indtast en teksthøjde mellem 0,1 og 100 mm.')}</span>}
                </label>
                <p className="prop-hint span-2" style={{ margin: 0 }}>
                  {tss('Use the print scale of the viewport where the index will appear.', 'Brug printmålestokken for den viewport, hvor arklisten skal vises.')}
                </p>
              </div>
            </div>
          )}

          {tab === 'datalink' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div className="grid-2">
                <label>
                  Upload .XLSX / .CSV / .TSV
                  <input
                    type="file"
                    accept=".xlsx,.csv,.tsv,.txt"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void handleUploadDataLinkFile(f);
                      e.target.value = '';
                    }}
                  />
                </label>
                <label>
                  Target Table
                  <select
                    value={dlTargetTableId}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      setDlTargetTableId(nextId);
                      const tb = existingTables.find((t) => t.id === nextId);
                      if (dlBytes && tb?.dataLinkMeta?.sheetName && !dlSheetName) {
                        setDlSheetName(tb.dataLinkMeta.sheetName);
                      }
                    }}
                  >
                    <option value="">Create New Linked Table</option>
                    {existingTables.map((tb) => (
                      <option key={tb.id} value={tb.id}>
                        Update: {tb.title || tb.id}{tb.dataLinkMeta?.sheetName ? ` [${tb.dataLinkMeta.sheetName}]` : ''}
                      </option>
                    ))}
                  </select>
                </label>
                {dlBytes && dlSheetNames.length > 0 && (
                  <label className="span-2">
                    Excel Worksheet
                    <select value={dlSheetName} onChange={(e) => setDlSheetName(e.target.value)}>
                      {dlSheetNames.map((sn) => (
                        <option key={sn} value={sn}>{sn}</option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
              <p className="prop-hint" style={{ margin: 0 }}>
                The browser cannot watch the file for changes. After editing it, choose the same file again: a file that is
                already linked updates its table in place.
              </p>
              {dlLinkMatches.length > 1 && !dlTargetTableId && (
                <p className="prop-hint" role="status" style={{ margin: 0, color: 'var(--accent)' }}>
                  {dlLinkMatches.length} tables are linked to this file and worksheet — choose which one to update under Target Table.
                </p>
              )}
              {!dlBytes && (
                <label>
                  CSV / TSV Content ({dlSourceName})
                  <textarea rows={6} value={dlText} onChange={(e) => setDlText(e.target.value)} style={{ fontFamily: 'monospace', width: '100%' }} />
                </label>
              )}
            </div>
          )}

          {tab === 'stdpart' && (
            <div className="grid-2">
              <div style={{ gridColumn: '1 / -1' }}>
                <PartSvgPreview block={previewPartBlock} />
                <div style={{ fontSize: 11, marginTop: 4 }}>{previewPartBlock.description} (Block: <code>{previewPartBlock.name}</code>)</div>
              </div>
              <label>
                Part Type
                <select value={partKind} onChange={(e) => setPartKind(e.target.value as StandardPartKind)}>
                  <option value="iso4017-bolt">ISO 4017 / DIN 933 Hex Bolt</option>
                  <option value="iso4032-nut">ISO 4032 / DIN 934 Hex Nut</option>
                  <option value="iso7089-washer">ISO 7089 / DIN 125 Plain Washer</option>
                  <option value="iso4762-shcs">ISO 4762 / DIN 912 Socket Head Cap Screw</option>
                  <option value="iso273-hole">ISO 273 Clearance & Counterbore Hole</option>
                  <option value="din867-gear">DIN 867 / ISO 53 Involute Spur Gear</option>
                </select>
              </label>
              {partKind !== 'din867-gear' ? (
                <>
                  <label>
                    Metric Thread Size
                    <select value={partSize} onChange={(e) => setPartSize(e.target.value as MetricSize)}>
                      {(Object.keys(METRIC_FASTENER_TABLE) as MetricSize[]).map((sz) => (
                        <option key={sz} value={sz}>{sz} (Ø{METRIC_FASTENER_TABLE[sz].d} mm)</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    View
                    <select value={partView} onChange={(e) => setPartView(e.target.value as 'top' | 'side')}>
                      <option value="top">Top / Plan View</option>
                      <option value="side">Side Elevation / Section</option>
                    </select>
                  </label>
                  {partView === 'side' && (partKind === 'iso4017-bolt' || partKind === 'iso4762-shcs' || partKind === 'iso273-hole') && (
                    <label>
                      Length / Depth (mm)
                      <NumberInput min={5} max={500} value={partLen} onChange={(e) => setPartLen(Math.max(5, Number(e.target.value) || 25))} />
                    </label>
                  )}
                </>
              ) : (
                <>
                  <label>Module m (mm)<NumberInput step={0.25} min={0.25} max={20} value={gearMod} onChange={(e) => setGearMod(Math.max(0.25, Number(e.target.value) || 2))} /></label>
                  <label>Teeth z (8–120)<NumberInput min={8} max={120} value={gearTeeth} onChange={(e) => setGearTeeth(Math.max(8, Math.min(120, Number(e.target.value) || 20)))} /></label>
                  <label>Bore Ø (mm)<NumberInput min={0} max={500} value={gearBore} onChange={(e) => setGearBore(Math.max(0, Number(e.target.value) || 0))} /></label>
                  <label className="check-inline">
                    <input type="checkbox" checked={gearKeyway} onChange={(e) => setGearKeyway(e.target.checked)} />
                    Include DIN 6885-1 Keyway
                  </label>
                </>
              )}
              <label>Insert X<NumberInput step="any" value={partX} onChange={(e) => setPartX(Number(e.target.value) || 0)} /></label>
              <label>Insert Y<NumberInput step="any" value={partY} onChange={(e) => setPartY(Number(e.target.value) || 0)} /></label>
            </div>
          )}

          {statusMsg && (
            <div style={{ marginTop: 10, fontSize: 12, color: 'var(--accent)' }}>{statusMsg}</div>
          )}
          {tab === 'sheetset' && offerOpenDrawing && (
            <button
              type="button"
              className="mini-btn"
              style={{ marginTop: 6 }}
              onClick={() => {
                setSheetSet((prev) => attachOpenDrawing({ ...prev, sheets: prev.sheets.map((s) => ({ ...s })) }, currentSheetFileRef.current, doc, true));
                setStatusMsg(tss('The set now uses the open drawing and follows its edits.', 'Sættet bruger nu den åbne tegning og følger dens ændringer.'));
              }}
            >
              {tss('Use the open drawing instead (replace the saved copy)', 'Brug den åbne tegning i stedet (erstat den gemte kopi)')}
            </button>
          )}
        </div>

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
                Attach Image (PNG/JPG)… →
              </button>
            ) : (
              <button
                type="button"
                className="btn-primary"
                disabled={!tracePreview || tracePreview.contourCount === 0}
                onClick={() => {
                  if (!tracePreview || tracePreview.contourCount === 0) return;
                  const applied = onApplyDoc(
                    () => tracePreview.doc,
                    `IMAGETRACE: Traced ${tracePreview.contourCount} vector polyline(s) onto layer ${traceLayer}.`,
                    new Set(tracePreview.createdIds),
                  );
                  if (applied) onClose();
                  else setStatusMsg('Drawing is currently protected (e.g. active TRACE overlay). Exit TRACE to commit.');
                }}
              >
                Commit Traced Polylines
              </button>
            )
          )}
          {tab === 'points' && (
            <button
              type="button"
              className="btn-primary"
              disabled={parsedPts.points.length === 0}
              onClick={() => {
                const res = importAsciiPointsToDocument(doc, parsedPts.points, { mode: ptsMode, layer: ptsLayer });
                const applied = onApplyDoc(
                  () => res.doc,
                  `IMPORTPOINTS: Imported ${res.pointCount} point(s) as ${ptsMode} on layer ${ptsLayer}.`,
                  new Set(res.createdIds),
                );
                if (applied) onClose();
                else setStatusMsg('Drawing is currently protected (e.g. active TRACE overlay). Exit TRACE to import.');
              }}
            >
              Import {parsedPts.points.length} Point(s)
            </button>
          )}
          {tab === 'sheetset' && (
            <>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => {
                  onDownloadText(`${sheetSetPdfBase}.f2dst`, serializeSheetSet(sheetSet), 'application/json');
                  setStatusMsg(tss(`Saved "${sheetSetPdfBase}.f2dst" to your Downloads folder.`, `Gemt "${sheetSetPdfBase}.f2dst" i mappen Overførsler.`));
                }}
              >
                {tss('Save set (.f2dst)', 'Gem sæt (.f2dst)')}
              </button>
              <button
                type="button"
                className="btn-secondary"
                title={tss('Start over with only the current drawing', 'Start forfra med kun den aktuelle tegning')}
                onClick={() => {
                  const hasWork = isSheetSetModified(sheetSet, currentSheetFileRef.current, doc, drawingBaseName(doc.name || 'Project Sheet Set'));
                  if (hasWork && !confirmNewSet) {
                    setConfirmNewSet(true);
                    setStatusMsg(tss('This throws away the changes in the set (other drawings, project info, numbering, order). Click "Really start over?" to continue.', 'Det kasserer ændringerne i sættet (andre tegninger, projektoplysninger, nummerering, rækkefølge). Klik "Start forfra?" for at fortsætte.'));
                    return;
                  }
                  setConfirmNewSet(false);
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
                disabled={sheetSet.sheets.length === 0 || !validIndexScale || !validIndexText}
                title={tss('Close this window and click where the sheet list table should go (switches to Model Space). Your sheet set is kept.', 'Luk vinduet og klik, hvor arklisten skal stå (skifter til Model). Dit tegningssæt bliver gemt.')}
                onClick={() => {
                  const anchor = pt(0, 0);
                  const toc = generateSheetSetTocTable(doc, sheetSet, anchor, { scale: indexScale, textHeightMm: indexTextMm });
                  const started = onStartPlaceSheetIndex(
                    tss('SHEETSET Index Table', 'SHEETSET Arkliste'),
                    [toc],
                    anchor,
                    tss('SHEETSET: Placed the index at (%x, %y). Ctrl+Z removes it.', 'SHEETSET: Placerede arklisten ved (%x, %y). Ctrl+Z fjerner den.'),
                  );
                  if (started === true) onClose();
                  else setStatusMsg(started);
                }}
              >
                {tss('Place Index Table on Canvas →', 'Placér arkliste på tegningen →')}
              </button>
              <button
                type="button"
                className="btn-primary"
                disabled={sheetSet.sheets.length === 0}
                onClick={() => {
                  try {
                    const pdf = publishSheetSetToPdf(sheetSet, { includeLayers: ssmOcg, pdfA: ssmPdfA });
                    onDownloadBlob(`${sheetSetPdfBase}.pdf`, pdf, 'application/pdf');
                    setStatusMsg(
                      tss(
                        `Saved "${sheetSetPdfBase}.pdf" — ${sheetSet.sheets.length} page(s)${ssmOcg ? ' with PDF layers' : ''} — to your Downloads folder.`,
                        `Gemt "${sheetSetPdfBase}.pdf" — ${sheetSet.sheets.length} side(r)${ssmOcg ? ' med PDF-lag' : ''} — i Overførsler.`,
                      ),
                    );
                  } catch (err) {
                    setStatusMsg(`Publish failed: ${err instanceof Error ? err.message : String(err)}`);
                  }
                }}
              >
                {tss('Publish combined PDF', 'Publicér samlet PDF')}
              </button>
            </>
          )}
          {tab === 'datalink' && (
            <button
              type="button"
              className="btn-primary"
              disabled={dlLoading}
              title={dlLoading ? 'Reading the file…' : undefined}
              onClick={() => {
                const target = existingTables.find((t) => t.id === dlTargetTableId);
                const tLayer = target && doc.layers.find((l) => l.name === target.layer);
                if (tLayer && (tLayer.locked || tLayer.frozen || tLayer.visible === false)) {
                  setStatusMsg(`The linked table is on layer "${tLayer.name}", which is locked, frozen or hidden — unlock or show it in the Layers panel, then update.`);
                  return;
                }
                const res = applyDataLinkToDocument(doc, dlBytes ?? dlText, {
                  sourceName: dlSourceName,
                  sheetName: dlSheetName || undefined,
                  targetTableId: dlTargetTableId || undefined,
                  position: pt(doc.camera?.x ?? 0, doc.camera?.y ?? 0),
                });
                if (!res.tableId) {
                  setStatusMsg(res.warnings.join(' ') || 'No rows found.');
                  return;
                }
                const found = !dlTargetTableId ? res.doc.entities.find((e) => e.id === res.tableId) : undefined;
                // Same layer rule as TABLE / FIELD / WORKSHEET (the drawing's text layer, never a hidden one).
                const newTable = found && found.type === 'table' ? { ...found, layer: annotationLayerFor(doc, 'text') } : undefined;
                if (newTable && onStartPlaceEntities) {
                  const blocked = placementBlockedReason(doc);
                  if (blocked) {
                    stashDialogDraft('DATALINK', { name: dlSourceName, text: dlText, bytes: dlBytes, sheets: dlSheetNames, sheet: dlSheetName });
                    setStatusMsg(blocked);
                    return;
                  }
                  stashDialogDraft('DATALINK', { name: dlSourceName, text: dlText, bytes: dlBytes, sheets: dlSheetNames, sheet: dlSheetName });
                  onStartPlaceEntities({
                    label: 'DATALINK',
                    entities: [newTable],
                    anchor: newTable.position,
                    noun: `linked table (${res.rows}×${res.cols})`,
                    returnTo: { dialog: 'v5Studio', tab: 'datalink', draftKey: 'DATALINK' },
                  });
                  onClose();
                  return;
                }
                const applied = onApplyDoc(
                  () => res.doc,
                  `DATALINK: Linked ${res.rows}×${res.cols} table from "${dlSourceName}"${dlSheetName ? ` [${dlSheetName}]` : ''}.`,
                  new Set([res.tableId]),
                );
                if (applied) onClose();
                else setStatusMsg('Drawing is currently protected (e.g. active TRACE overlay).');
              }}
            >
              {dlTargetTableId ? 'Update Linked Table' : 'Place Table on Canvas →'}
            </button>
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
                  Place on Canvas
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
                    `STDPART: Inserted ${res.blockName} at (${partX}, ${partY}).`,
                    new Set([res.insertId]),
                  );
                  if (applied) onClose();
                  else setStatusMsg('Drawing is currently protected (e.g. active TRACE overlay).');
                }}
              >
                Insert Standard Part
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
