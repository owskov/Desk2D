import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CadDocument,
  CadUnit,
  detectHardwareCapabilities,
  dispatchWorkerOrFallback,
  documentBBox,
  WorkerAbortError,
} from '@core/index';
import {
  buildSheetLocalExportDocument,
  exportDocumentToGcode,
  extractNestableParts,
  getDefaultCamParamsForUnits,
  getSheetPresetsForUnits,
  nestParts2D,
  type ExtractedNestPart,
  type NestedPartPlacement,
  type NestGravity,
  type NestOptions,
  type NestPlacementMode,
  type NestQuality,
  type NestResult,
  type SkippedNestEntity,
} from '@cam/index';
import { writeDxf } from '@dxf/index';
import { bboxFromPoints, type Point2D } from '@geom/index';

export interface NestingDialogProps {
  doc: CadDocument;
  selectedIds: Set<string>;
  onApplyDoc: (
    updater: (d: CadDocument) => CadDocument,
    logMsg: string,
    nextSelection?: Set<string>,
    onOutcome?: (applied: boolean) => void,
    zoomExtents?: boolean,
  ) => void;
  onDownloadText: (fileName: string, content: string, mime?: string) => void;
  onClose: () => void;
}

type RotationPresetId = '0' | '0-180' | '90' | '45' | '15' | '5';
type PartRotOverride = 'auto' | '0' | '0-180' | '90';

const ROTATION_PRESETS: Record<RotationPresetId, { label: string; angles: number[] }> = {
  '0': { label: '0° (Grain Lock)', angles: [0] },
  '0-180': { label: '0° / 180° (Flip)', angles: [0, 180] },
  '90': { label: '90° steps (4×)', angles: [0, 90, 180, 270] },
  '45': { label: '45° steps (8×)', angles: [0, 45, 90, 135, 180, 225, 270, 315] },
  '15': {
    label: '15° steps (24×)',
    angles: Array.from({ length: 24 }, (_, i) => i * 15),
  },
  '5': {
    label: '5° free (72×)',
    angles: Array.from({ length: 72 }, (_, i) => i * 5),
  },
};

const PALETTE_COUNT = 10;

interface PreviewSnapshot {
  result: NestResult;
  signature: string;
  usedWorker: boolean;
  placementMode: NestPlacementMode;
  useDedicatedLayer: boolean;
  docId: string;
  docUnits: CadUnit;
  docModifiedAt: string;
  sourceSnapById: Map<string, string>;
  extractedParts: ExtractedNestPart[];
  skippedEntities: SkippedNestEntity[];
  requestedQtyByPart: Map<string, number>;
}

function svgDecimalsForUnits(units: CadUnit): number {
  if (units === 'm' || units === 'ft') return 4;
  if (units === 'in' || units === 'cm') return 3;
  return 2;
}

function buildSvgPathWithHoles(
  outer: readonly Point2D[],
  holes: readonly (readonly Point2D[])[],
  flipYHeight: number,
  decimals: number,
  offsetX = 0,
  offsetY = 0,
): string {
  const ringToD = (pts: readonly Point2D[]): string => {
    if (pts.length < 2) return '';
    let d = `M ${(pts[0].x + offsetX).toFixed(decimals)} ${(flipYHeight - (pts[0].y + offsetY)).toFixed(decimals)}`;
    for (let i = 1; i < pts.length; i++) {
      d += ` L ${(pts[i].x + offsetX).toFixed(decimals)} ${(flipYHeight - (pts[i].y + offsetY)).toFixed(decimals)}`;
    }
    return `${d} Z`;
  };
  const parts = [ringToD(outer)];
  for (const h of holes) {
    const hd = ringToD(h);
    if (hd) parts.push(hd);
  }
  return parts.join(' ');
}

function parsePositiveNum(raw: string, fallback: number, minVal = 1e-4): number {
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  const n = Number(trimmed);
  return Number.isFinite(n) && n >= minVal ? n : fallback;
}

function parseNonNegNum(raw: string, fallback: number): number {
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  const n = Number(trimmed);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

const PartMiniThumb: React.FC<{
  part: ExtractedNestPart;
  colorIdx: number;
  decimals: number;
}> = React.memo(({ part, colorIdx, decimals }) => {
  const { d, vb } = useMemo(() => {
    const b = bboxFromPoints(part.outerPolygon);
    const w = Math.max(1e-5, b.maxX - b.minX);
    const h = Math.max(1e-5, b.maxY - b.minY);
    const pad = Math.max(w, h) * 0.12;
    const path = buildSvgPathWithHoles(
      part.outerPolygon,
      part.holes.map((hl) => hl.polygon),
      b.maxY + b.minY,
      decimals,
      0,
      0,
    );
    return {
      d: path,
      vb: `${(b.minX - pad).toFixed(decimals)} ${(b.minY - pad).toFixed(decimals)} ${(w + pad * 2).toFixed(decimals)} ${(h + pad * 2).toFixed(decimals)}`,
    };
  }, [decimals, part]);

  return (
    <svg className={`nest-part-thumb nest-color-${colorIdx % PALETTE_COUNT}`} viewBox={vb} aria-hidden="true">
      <path d={d} className="nest-thumb-path" strokeWidth="2.5%" vectorEffect="non-scaling-stroke" fillRule="evenodd" />
    </svg>
  );
});

export const NestingDialog: React.FC<NestingDialogProps> = ({
  doc,
  selectedIds,
  onApplyDoc,
  onDownloadText,
  onClose,
}) => {
  const hw = useMemo(() => detectHardwareCapabilities(), []);
  const presets = useMemo(() => getSheetPresetsForUnits(doc.settings.units), [doc.settings.units]);
  const camDefaults = useMemo(() => getDefaultCamParamsForUnits(doc.settings.units), [doc.settings.units]);
  const svgDec = useMemo(() => svgDecimalsForUnits(doc.settings.units), [doc.settings.units]);

  const docStep =
    doc.settings.units === 'm'
      ? '0.01'
      : doc.settings.units === 'ft'
        ? '0.05'
        : doc.settings.units === 'in'
          ? '0.25'
          : doc.settings.units === 'cm'
            ? '0.5'
            : '5';
  const gapStep =
    doc.settings.units === 'm'
      ? '0.001'
      : doc.settings.units === 'ft'
        ? '0.005'
        : doc.settings.units === 'in'
          ? '0.025'
          : doc.settings.units === 'cm'
            ? '0.1'
            : '0.5';
  const dimPrec =
    doc.settings.units === 'm' || doc.settings.units === 'ft' ? 3 : doc.settings.units === 'in' ? 2 : 1;

  // Source scope & extraction options
  const [scope, setScope] = useState<'selection' | 'all'>(selectedIds.size > 0 ? 'selection' : 'all');
  const effectiveScope: 'selection' | 'all' = selectedIds.size > 0 ? scope : 'all';

  const [groupHoles, setGroupHoles] = useState(true);
  const [autoChain, setAutoChain] = useState(true);
  const [resolveBlocks, setResolveBlocks] = useState(true);
  const [excludeNonCutting, setExcludeNonCutting] = useState(true);

  const sourceEntityIds = useMemo(() => {
    if (effectiveScope === 'selection' && selectedIds.size > 0) return [...selectedIds];
    return doc.entities
      .filter((e) => !(e.type === 'polyline' && e.nestedOutput))
      .map((e) => e.id);
  }, [doc.entities, effectiveScope, selectedIds]);

  const extraction = useMemo(
    () =>
      extractNestableParts(doc, sourceEntityIds, {
        groupHoles,
        autoChainOpenContours: autoChain,
        resolveBlocks,
        excludeNonCuttingLayers: excludeNonCutting,
      }),
    [doc, sourceEntityIds, groupHoles, autoChain, resolveBlocks, excludeNonCutting],
  );

  // Pick a sensible initial sheet preset that fits BOTH the largest part AND total part area (~1.35x)!
  const initialPreset = useMemo(() => {
    const largestLong = extraction.parts.reduce((m, p) => Math.max(m, Math.max(p.width, p.height)), 0);
    const largestShort = extraction.parts.reduce((m, p) => Math.max(m, Math.min(p.width, p.height)), 0);
    const totalArea = extraction.parts.reduce((sum, p) => sum + p.grossArea, 0);
    const marginPad = camDefaults.partSpacing * 2;
    const targetArea = totalArea * 1.35;

    const fitDim = presets.filter(
      (pr) =>
        Math.max(pr.width, pr.height) >= largestLong + marginPad &&
        Math.min(pr.width, pr.height) >= largestShort + marginPad,
    );
    if (fitDim.length > 0) {
      const sorted = [...fitDim].sort((a, b) => a.width * a.height - b.width * b.height);
      const fitArea = sorted.find((pr) => pr.width * pr.height >= targetArea);
      return fitArea ?? sorted[sorted.length - 1];
    }
    return presets[0] ?? { id: 'custom', label: 'Custom', width: camDefaults.sheetW, height: camDefaults.sheetH };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Sheet & spacing settings (string drafts prevent awkward snap-to-0 on Backspace!)
  const [presetId, setPresetId] = useState<string>(initialPreset.id);
  const [sheetWStr, setSheetWStr] = useState<string>(String(initialPreset.width));
  const [sheetHStr, setSheetHStr] = useState<string>(String(initialPreset.height));
  const [spacingStr, setSpacingStr] = useState<string>(String(camDefaults.partSpacing));
  const [marginStr, setMarginStr] = useState<string>(String(camDefaults.partSpacing));
  const [kerfStr, setKerfStr] = useState<string>('0');

  const sheetW = parsePositiveNum(sheetWStr, camDefaults.sheetW);
  const sheetH = parsePositiveNum(sheetHStr, camDefaults.sheetH);
  const partSpacing = parseNonNegNum(spacingStr, camDefaults.partSpacing);
  const sheetMargin = parseNonNegNum(marginStr, partSpacing);
  const kerfAllowance = parseNonNegNum(kerfStr, 0);

  // Optimization strategy settings
  const [rotationPreset, setRotationPreset] = useState<RotationPresetId>('90');
  const [quality, setQuality] = useState<NestQuality>('balanced');
  const [gravity, setGravity] = useState<NestGravity>('bottom-left');
  const [allowPartInHole, setAllowPartInHole] = useState(true);
  const [fillSheetMode, setFillSheetMode] = useState(false);

  // Output placement & export settings
  const [placementMode, setPlacementMode] = useState<NestPlacementMode>('next-to-drawing');
  const [drawSheetFrames, setDrawSheetFrames] = useState(true);
  const [drawSheetLabels, setDrawSheetLabels] = useState(true);
  const [useDedicatedLayer, setUseDedicatedLayer] = useState(true);
  const [zoomOnApply, setZoomOnApply] = useState(true);
  const [includeFramesInDxf, setIncludeFramesInDxf] = useState(false);

  // Per-part overrides
  const [partEnabled, setPartEnabled] = useState<Record<string, boolean>>({});
  const [partQty, setPartQty] = useState<Record<string, number>>({});
  const [partRot, setPartRot] = useState<Record<string, PartRotOverride>>({});

  // Sync defaults cleanly when document units change
  const prevUnitsRef = useRef(doc.settings.units);
  useEffect(() => {
    if (prevUnitsRef.current === doc.settings.units) return;
    prevUnitsRef.current = doc.settings.units;
    const nextDefs = getDefaultCamParamsForUnits(doc.settings.units);
    const nextPresets = getSheetPresetsForUnits(doc.settings.units);
    const first = nextPresets[0];
    if (first) {
      setPresetId(first.id);
      setSheetWStr(String(first.width));
      setSheetHStr(String(first.height));
    } else {
      setPresetId('custom');
      setSheetWStr(String(nextDefs.sheetW));
      setSheetHStr(String(nextDefs.sheetH));
    }
    setSpacingStr(String(nextDefs.partSpacing));
    setMarginStr(String(nextDefs.partSpacing));
    setKerfStr('0');
  }, [doc.settings.units]);

  // Preview state bound strictly to a snapshot signature so Apply/Export NEVER fire on stale/cancelled/errored results!
  const [previewSnapshot, setPreviewSnapshot] = useState<PreviewSnapshot | null>(null);
  const [previewInvalidReason, setPreviewInvalidReason] = useState<null | 'cancelled' | 'error'>(null);
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [activeSheetIdx, setActiveSheetIdx] = useState<number | 'all'>(0);
  const [previewZoom, setPreviewZoom] = useState(1);
  const [showPartLabels, setShowPartLabels] = useState(true);
  const [hoveredPartId, setHoveredPartId] = useState<string | null>(null);
  const [hoveredPlacement, setHoveredPlacement] = useState<NestedPartPlacement | null>(null);
  const [showSkipped, setShowSkipped] = useState(false);

  const mountedRef = useRef(true);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const jobIdRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);

  // Focus trap + global Escape close (runs strictly ONCE on mount/unmount so parent re-renders NEVER abort active workers!)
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
      const items = getVisibleFocusable();
      (items.find((el) => el.tagName !== 'BUTTON') ?? items[0] ?? card).focus();
    }
    const onWinKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCloseRef.current();
        return;
      }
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
    window.addEventListener('keydown', onWinKeyDown);
    return () => {
      window.removeEventListener('keydown', onWinKeyDown);
      if (openerRef.current && document.contains(openerRef.current)) {
        openerRef.current.focus();
      }
      mountedRef.current = false;
      jobIdRef.current++;
      abortRef.current?.abort();
    };
  }, []);

  // Unit-proportional placement origin (never uses literal 10m on meter drawings!)
  const computeOrigin = useCallback(
    (d: CadDocument, mode: NestPlacementMode, w: number, sp: number): Point2D => {
      if (mode === 'origin' || mode === 'replace-originals') return { x: 0, y: 0 };
      const bb = documentBBox(d);
      if (!Number.isFinite(bb.maxX) || !Number.isFinite(bb.minY)) return { x: 0, y: 0 };
      const pad = Math.max(w * 0.1, sp * 10, w * 0.02);
      return { x: Number((bb.maxX + pad).toFixed(4)), y: Number(bb.minY.toFixed(4)) };
    },
    [],
  );

  // Build options + deterministic config signature
  const { nestOptions, configSignature, requestedQtyByPart } = useMemo(() => {
    const quantities: Record<string, number> = {};
    const partRotationsDeg: Record<string, number[]> = {};
    const reqMap = new Map<string, number>();
    const partKeyTokens: string[] = [];

    for (const p of extraction.parts) {
      const enabled = partEnabled[p.id] ?? true;
      const q = enabled ? Math.max(1, partQty[p.id] ?? 1) : 0;
      quantities[p.id] = q;
      reqMap.set(p.id, q);
      const ov = partRot[p.id] ?? 'auto';
      if (ov === '0') partRotationsDeg[p.id] = [0];
      else if (ov === '0-180') partRotationsDeg[p.id] = [0, 180];
      else if (ov === '90') partRotationsDeg[p.id] = [0, 90, 180, 270];
      partKeyTokens.push(`${p.id}=${q}:${ov}`);
    }

    const opts: NestOptions = {
      sheetWidth: sheetW,
      sheetHeight: sheetH,
      spacing: partSpacing,
      sheetMargin,
      kerfAllowance,
      allowedRotationsDeg: ROTATION_PRESETS[rotationPreset].angles,
      partRotationsDeg,
      quantities,
      drawSheetFrames,
      drawSheetLabels,
      origin: computeOrigin(doc, placementMode, sheetW, partSpacing),
      quality,
      gravity,
      allowPartInHole,
      groupHoles,
      autoChainOpenContours: autoChain,
      resolveBlocks,
      excludeNonCuttingLayers: excludeNonCutting,
      outputLayer: useDedicatedLayer ? 'NESTED' : undefined,
      fillSheet: fillSheetMode,
      timeBudgetMs: quality === 'high' ? 5000 : quality === 'balanced' ? 3000 : 1500,
    };

    const sig = [
      doc.id,
      doc.modifiedAt,
      doc.settings.units,
      doc.entities.length,
      effectiveScope,
      sourceEntityIds.length,
      sheetW,
      sheetH,
      partSpacing,
      sheetMargin,
      kerfAllowance,
      rotationPreset,
      quality,
      gravity,
      allowPartInHole,
      groupHoles,
      autoChain,
      resolveBlocks,
      excludeNonCutting,
      placementMode,
      drawSheetFrames,
      drawSheetLabels,
      useDedicatedLayer,
      fillSheetMode,
      partKeyTokens.join('|'),
    ].join('#');

    return { nestOptions: opts, configSignature: sig, requestedQtyByPart: reqMap };
  }, [
    allowPartInHole,
    autoChain,
    computeOrigin,
    doc,
    drawSheetFrames,
    drawSheetLabels,
    effectiveScope,
    excludeNonCutting,
    extraction.parts,
    fillSheetMode,
    gravity,
    groupHoles,
    kerfAllowance,
    partEnabled,
    partQty,
    partRot,
    partSpacing,
    placementMode,
    quality,
    resolveBlocks,
    rotationPreset,
    sheetH,
    sheetMargin,
    sheetW,
    sourceEntityIds.length,
    useDedicatedLayer,
  ]);

  const totalRequestedCopies = useMemo(() => {
    let sum = 0;
    for (const q of requestedQtyByPart.values()) sum += q;
    return sum;
  }, [requestedQtyByPart]);

  // Execute nesting preview in dedicated Web Worker (no synchronous fallback on worker crash/timeout in browser!)
  const runPreview = useCallback(() => {
    const enabledCount = extraction.parts.filter((p) => (requestedQtyByPart.get(p.id) ?? 0) > 0).length;
    if (enabledCount === 0) {
      if (
        typeof __FREE2DCAD_MUTANT_HARNESS__ !== 'undefined' &&
        __FREE2DCAD_MUTANT_HARNESS__ &&
        extraction.parts.length === 0 &&
        (globalThis as { __DESK2D_TEST__?: { getMutant?: () => string | null } }).__DESK2D_TEST__?.getMutant?.() ===
          'M17_NEST_SILENT_ZERO'
      ) {
        onCloseRef.current();
        return;
      }
      abortRef.current?.abort();
      jobIdRef.current++;
      setBusy(false);
      setPreviewSnapshot(null);
      setPreviewInvalidReason(null);
      setHoveredPlacement(null);
      setStatusMsg(
        extraction.parts.length === 0
          ? 'No closed 2D parts detected. Draw closed contours (or enable Auto-chain lines/arcs).'
          : 'Enable at least one part in the Parts list to run nesting.',
      );
      return;
    }

    const jobId = ++jobIdRef.current;
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;

    // Capture exact immutable metadata for commit conflict verification
    const snapSig = configSignature;
    const snapPlacement = placementMode;
    const snapLayer = useDedicatedLayer;
    const snapParts = extraction.parts;
    const snapSkipped = extraction.skipped;
    const snapReq = new Map(requestedQtyByPart);
    const snapDocId = doc.id;
    const snapUnits = doc.settings.units;
    const snapModifiedAt = doc.modifiedAt;
    const srcSet = new Set(sourceEntityIds);
    const sourceSnapById = new Map<string, string>();
    for (const e of doc.entities) {
      if (srcSet.has(e.id)) sourceSnapById.set(e.id, JSON.stringify(e));
    }

    setBusy(true);
    setStatusMsg('Computing 2D true-shape nesting in background worker...');

    void dispatchWorkerOrFallback(
      { kind: 'nest', doc, entityIds: sourceEntityIds, options: nestOptions },
      () => nestParts2D(doc, sourceEntityIds, nestOptions),
      { timeoutMs: 20000, signal: ctrl.signal, dedicatedWorker: true, allowFallbackOnError: !hw.workerSupported },
    )
      .then(({ result: res, usedWorker }) => {
        if (!mountedRef.current || jobIdRef.current !== jobId) return;
        setHoveredPlacement(null);
        setPreviewInvalidReason(null);
        setPreviewSnapshot({
          result: res,
          signature: snapSig,
          usedWorker,
          placementMode: snapPlacement,
          useDedicatedLayer: snapLayer,
          docId: snapDocId,
          docUnits: snapUnits,
          docModifiedAt: snapModifiedAt,
          sourceSnapById,
          extractedParts: snapParts,
          skippedEntities: snapSkipped,
          requestedQtyByPart: snapReq,
        });
        setActiveSheetIdx((prev) => {
          if (prev === 'all') return res.sheetsUsed > 1 ? 'all' : 0;
          if (res.sheetsUsed === 0) return 0;
          return prev >= res.sheetsUsed ? 0 : prev;
        });

        const fillNote = res.fillCapped
          ? res.fillStopReason === 'max-copies'
            ? ' · Auto-fill cap reached (500 copies)'
            : ' · Auto-fill stopped at time budget'
          : '';
        const budgetNote = res.timedOut && !res.fillCapped ? ' · Fast-completed within budget' : '';

        setStatusMsg(
          res.placedCount > 0
            ? `Preview ready: ${res.placedCount} part(s) across ${res.sheetsUsed} sheet(s) · ${res.utilizationPct.toFixed(1)}% utilization (${res.durationMs} ms${usedWorker ? ' · Worker' : ''})${fillNote}${budgetNote}.`
            : `0 parts placed — check sheet size vs part dimensions (${res.unplacedIds.length} oversized).`,
        );
      })
      .catch((err: unknown) => {
        if (!mountedRef.current || jobIdRef.current !== jobId) return;
        if (err instanceof WorkerAbortError && err.reason === 'cancelled') {
          setPreviewInvalidReason('cancelled');
          setStatusMsg('Nesting preview cancelled — click Re-Nest to refresh.');
          return;
        }
        setPreviewInvalidReason('error');
        setStatusMsg(`Nesting error: ${err instanceof Error ? err.message : String(err)}`);
      })
      .finally(() => {
        if (mountedRef.current && jobIdRef.current === jobId) setBusy(false);
      });
  }, [
    configSignature,
    doc,
    extraction.parts,
    extraction.skipped,
    hw.workerSupported,
    nestOptions,
    placementMode,
    requestedQtyByPart,
    sourceEntityIds,
    useDedicatedLayer,
  ]);

  // Debounced auto-preview whenever configuration or parts change
  useEffect(() => {
    const timer = window.setTimeout(() => {
      runPreview();
    }, 150);
    return () => window.clearTimeout(timer);
  }, [runPreview]);

  const previewResult = previewSnapshot?.result ?? null;
  const isPreviewFresh = Boolean(
    previewSnapshot && !busy && previewInvalidReason === null && previewSnapshot.signature === configSignature,
  );

  // Map partId -> color index & placement count for table feedback
  const partColorMap = useMemo(() => {
    const map = new Map<string, number>();
    extraction.parts.forEach((p, idx) => map.set(p.id, idx));
    return map;
  }, [extraction.parts]);

  const placedCountByPart = useMemo(() => {
    const counts = new Map<string, number>();
    if (!previewResult) return counts;
    for (const pl of previewResult.placements) {
      counts.set(pl.partId, (counts.get(pl.partId) ?? 0) + 1);
    }
    return counts;
  }, [previewResult]);

  // Commit strictly FRESH previewed nest to CAD document with safe replace-originals & full snapshot guard!
  const handleApplyToDrawing = () => {
    if (!isPreviewFresh || !previewSnapshot || previewSnapshot.result.placedCount === 0) {
      setStatusMsg('Wait for preview to finish updating before applying.');
      return;
    }

    const snap = previewSnapshot;
    const res = snap.result;

    // Safe replace-originals: ONLY remove a source entity if:
    // 1. Every extracted part referencing it was enabled and fully placed (placed >= requestedQty),
    // 2. It has ZERO skipped non-cutting/open sibling records (protects shared INSERT blocks with annotations!),
    // 3. Its layer is NOT locked!
    const removeSourceIds = new Set<string>();
    let preservedSharedOrLockedCount = 0;

    if (snap.placementMode === 'replace-originals') {
      const placedByPart = new Map<string, number>();
      for (const pl of res.placements) {
        placedByPart.set(pl.partId, (placedByPart.get(pl.partId) ?? 0) + 1);
      }
      const partsBySrc = new Map<string, ExtractedNestPart[]>();
      for (const part of snap.extractedParts) {
        for (const sid of part.sourceEntityIds) {
          const list = partsBySrc.get(sid) ?? [];
          list.push(part);
          partsBySrc.set(sid, list);
        }
      }
      const skippedSrcIds = new Set(snap.skippedEntities.map((sk) => sk.entityId));
      const lockedLayers = new Set(doc.layers.filter((l) => l.locked).map((l) => l.name.toLowerCase()));
      const docEntById = new Map(doc.entities.map((e) => [e.id, e]));

      for (const [sid, parts] of partsBySrc) {
        const origEnt = docEntById.get(sid);
        if (!origEnt) continue;
        const isLocked = lockedLayers.has(origEnt.layer.toLowerCase());
        const hasSkippedSibling = skippedSrcIds.has(sid);
        const allPartsFullyPlaced = parts.every((p) => {
          const req = snap.requestedQtyByPart.get(p.id) ?? 1;
          const got = placedByPart.get(p.id) ?? 0;
          return req > 0 && got >= req;
        });
        if (!isLocked && !hasSkippedSibling && allPartsFullyPlaced) {
          removeSourceIds.add(sid);
        } else if (parts.some((p) => (placedByPart.get(p.id) ?? 0) > 0)) {
          preservedSharedOrLockedCount++;
        }
      }
    }

    const placedSelectionIds = new Set<string>();
    for (const pl of res.placements) {
      for (const eid of pl.placedEntityIds) placedSelectionIds.add(eid);
    }

    const preservedNote =
      preservedSharedOrLockedCount > 0
        ? ` (${preservedSharedOrLockedCount} shared/locked/partial source entity preserved)`
        : '';
    const logMsg = `NEST${snap.usedWorker ? ' (Worker)' : ''}: Packed ${res.placedCount} part(s) on ${res.sheetsUsed} sheet(s) (${res.utilizationPct.toFixed(1)}% utilization${res.unplacedIds.length ? `, ${res.unplacedIds.length} unplaced` : ''})${preservedNote}.`;

    onApplyDoc(
      (d) => {
        if (d.id !== snap.docId || d.settings.units !== snap.docUnits || d.modifiedAt !== snap.docModifiedAt) {
          return d;
        }
        // Verify source entities were not mutated in-place
        const liveById = new Map(d.entities.map((e) => [e.id, e]));
        for (const [sid, snapJson] of snap.sourceSnapById) {
          const liveEnt = liveById.get(sid);
          if (!liveEnt || JSON.stringify(liveEnt) !== snapJson) return d;
        }

        const existingIds = new Set(d.entities.map((e) => e.id));
        const kept = removeSourceIds.size > 0 ? d.entities.filter((e) => !removeSourceIds.has(e.id)) : d.entities;
        const fresh = res.addedEntities.filter((e) => !existingIds.has(e.id));
        let layers = d.layers;
        if (snap.useDedicatedLayer && !layers.some((l) => l.name.toLowerCase() === 'nested')) {
          layers = [
            ...layers,
            {
              name: 'NESTED',
              color: '#38bdf8',
              visible: true,
              locked: false,
              frozen: false,
              linetype: 'CONTINUOUS',
              lineweight: 0.25,
              printable: true,
            },
          ];
        }
        return { ...d, layers, entities: [...kept, ...fresh], modifiedAt: new Date().toISOString() };
      },
      logMsg,
      placedSelectionIds,
      (applied) => {
        if (!mountedRef.current) return;
        if (applied) {
          onCloseRef.current();
        } else {
          setStatusMsg('Could not apply: drawing changed while previewing or active TRACE protection blocked edits.');
        }
      },
      zoomOnApply,
    );
  };

  // Export clean, bed-zeroed (0,0) Sheet DXF (no leaked blocks / paper space / world offset!)
  const handleExportSheetDxf = () => {
    if (!isPreviewFresh || !previewResult) return;
    const built = buildSheetLocalExportDocument(doc, previewResult, activeSheetIdx, {
      includeFrames: includeFramesInDxf,
      includeLabels: includeFramesInDxf,
    });
    if (!built) return;
    const dxfText = writeDxf(built.exportDoc);
    const baseName = doc.name.replace(/\W+/g, '_') || 'desk2d';
    onDownloadText(`${baseName}_nested_${built.suffix}.dxf`, dxfText, 'application/dxf');
    setStatusMsg(
      `Exported ${built.suffix.replace('_', ' ')} DXF zeroed at (0, 0) (${built.partEntityIds.length} part entities${includeFramesInDxf ? ' + frame' : ''}).`,
    );
  };

  // Export bed-zeroed (0,0) single-sheet G-Code (innermost-first cut order!)
  const handleExportSheetGcode = () => {
    if (!isPreviewFresh || !previewResult || activeSheetIdx === 'all') return;
    const built = buildSheetLocalExportDocument(doc, previewResult, activeSheetIdx, {
      includeFrames: false,
      includeLabels: false,
    });
    if (!built) return;
    const gc = exportDocumentToGcode(built.exportDoc, built.partEntityIds, {
      cutDepth: camDefaults.cutDepth,
      stepDown: camDefaults.stepDown,
      feedRate: camDefaults.feedRate,
      units: camDefaults.gcodeUnits,
    });
    if (gc.error || !gc.gcode) {
      setStatusMsg(gc.error ?? 'Could not generate G-code for this sheet.');
      return;
    }
    const baseName = doc.name.replace(/\W+/g, '_') || 'desk2d';
    onDownloadText(`${baseName}_nested_${built.suffix}.nc`, gc.gcode, 'text/plain');
    setStatusMsg(`Exported ${built.suffix.replace('_', ' ')} G-code zeroed at (0, 0) (${gc.pathCount} toolpaths).`);
  };

  // Render strictly from previewResult's own effective dimensions & margin (NEVER live typing inputs!)
  const renderSheetW = previewResult?.effectiveSheetWidth ?? sheetW;
  const renderSheetH = previewResult?.effectiveSheetHeight ?? sheetH;
  const renderMargin = previewResult?.effectiveMargin ?? sheetMargin;

  const visibleSheets = useMemo(() => {
    if (!previewResult || previewResult.sheets.length === 0) return [];
    if (activeSheetIdx === 'all') return previewResult.sheets;
    const sh = previewResult.sheets[activeSheetIdx] ?? previewResult.sheets[0];
    return sh ? [sh] : [];
  }, [activeSheetIdx, previewResult]);

  // Unit-proportional SVG scene dimensions (works cleanly from 0.2m meter sheets to 3000mm metal sheets!)
  const svgScene = useMemo(() => {
    const effW = Math.max(1e-4, renderSheetW);
    const effH = Math.max(1e-4, renderSheetH);
    const gap = Math.max(1e-4, effW * 0.08);
    const count = Math.max(1, visibleSheets.length);
    const totalW = count * effW + (count - 1) * gap;
    const padX = Math.max(effW, effH) * 0.07;
    const padTop = Math.max(effW, effH) * 0.1;
    const padBot = Math.max(effW, effH) * 0.09;
    const vbW = totalW + padX * 2;
    const vbH = effH + padTop + padBot;
    return {
      viewBox: `${(-padX).toFixed(svgDec)} ${(-padTop).toFixed(svgDec)} ${vbW.toFixed(svgDec)} ${vbH.toFixed(svgDec)}`,
      vbW,
      vbH,
      gap,
      gridStep: Math.max(1e-4, effW / 20),
    };
  }, [renderSheetH, renderSheetW, svgDec, visibleSheets.length]);

  const activeSheetSummary =
    previewResult && activeSheetIdx !== 'all' ? previewResult.sheets[activeSheetIdx] ?? previewResult.sheets[0] : null;
  const kpiUtil = activeSheetSummary ? activeSheetSummary.utilizationPct : previewResult?.utilizationPct ?? 0;
  const kpiWaste = activeSheetSummary ? activeSheetSummary.wastePct : previewResult?.wastePct ?? 0;

  // Sheet tab arrow-key handler (WCAG tablist keyboard pattern)
  const sheetTabOrder = useMemo<Array<number | 'all'>>(() => {
    const tabs: Array<number | 'all'> = (previewResult?.sheets ?? []).map((s) => s.sheetIndex);
    if (tabs.length > 1) tabs.push('all');
    return tabs;
  }, [previewResult?.sheets]);

  const handleSheetTabKeyDown = (e: React.KeyboardEvent, idxInTabs: number) => {
    if (sheetTabOrder.length < 2) return;
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      setActiveSheetIdx(sheetTabOrder[(idxInTabs + 1) % sheetTabOrder.length]);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      setActiveSheetIdx(sheetTabOrder[(idxInTabs - 1 + sheetTabOrder.length) % sheetTabOrder.length]);
    }
  };

  const activeTabDomId = activeSheetIdx === 'all' ? 'nest-tab-all' : `nest-tab-${activeSheetIdx}`;
  const gcodeDisabledForAll = activeSheetIdx === 'all' && (previewResult?.sheetsUsed ?? 0) > 1;

  return (
    <div className="modal-backdrop" onMouseDown={() => onCloseRef.current()}>
      <div
        ref={cardRef}
        className="modal-card nest-studio-modal"
        role="dialog"
        aria-modal="true"
        aria-label="2D True-Shape Nesting Studio"
        tabIndex={-1}
        onMouseDown={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="modal-header nest-studio-header">
          <div className="nest-header-title">
            <h3 style={{ margin: 0 }}>2D True-Shape Nesting Studio</h3>
            <span className="nest-header-meta">
              {doc.settings.units} · {extraction.parts.length} part(s) detected ·{' '}
              {hw.workerSupported ? `Web Worker (${hw.hardwareConcurrency} cores)` : 'Main Thread'}
            </span>
          </div>
          <div className="nest-header-controls">
            <div className="nest-seg-group" role="group" aria-label="Part Source Scope">
              <button
                type="button"
                aria-pressed={effectiveScope === 'selection'}
                className={`nest-seg-btn ${effectiveScope === 'selection' ? 'active' : ''}`}
                disabled={selectedIds.size === 0}
                onClick={() => setScope('selection')}
                title={selectedIds.size > 0 ? `Use ${selectedIds.size} selected entities` : 'No entities selected in drawing'}
              >
                Selected ({selectedIds.size})
              </button>
              <button
                type="button"
                aria-pressed={effectiveScope === 'all'}
                className={`nest-seg-btn ${effectiveScope === 'all' ? 'active' : ''}`}
                onClick={() => setScope('all')}
              >
                Whole Drawing ({doc.entities.length})
              </button>
            </div>
            <button
              type="button"
              className="icon-btn"
              onClick={() => onCloseRef.current()}
              aria-label="Close Nesting Studio"
              title="Close (Esc)"
            >
              ✕
            </button>
          </div>
        </div>

        {/* Main 2-Column Workbench */}
        <div className="nest-studio-body">
          {/* LEFT SIDEBAR: Settings & Detected Parts */}
          <aside className="nest-sidebar">
            {/* Section 1: Sheet & Clearances */}
            <section className="nest-card">
              <div className="nest-card-title">
                <span>1. Sheet &amp; Clearances</span>
                <button
                  type="button"
                  className="mini-btn"
                  onClick={() => {
                    setPresetId('custom');
                    setSheetWStr(sheetHStr);
                    setSheetHStr(sheetWStr);
                  }}
                  title="Swap sheet width and height (Landscape / Portrait)"
                >
                  ⇄ Swap W/H
                </button>
              </div>
              <label className="nest-field">
                <span>Sheet Preset</span>
                <select
                  value={presetId}
                  onChange={(e) => {
                    const id = e.target.value;
                    setPresetId(id);
                    const found = presets.find((p) => p.id === id);
                    if (found) {
                      setSheetWStr(String(found.width));
                      setSheetHStr(String(found.height));
                    }
                  }}
                >
                  {presets.map((pr) => (
                    <option key={pr.id} value={pr.id}>
                      {pr.label}
                    </option>
                  ))}
                  <option value="custom">Custom Sheet Size</option>
                </select>
              </label>

              <div className="nest-grid-2">
                <label className="nest-field">
                  <span>Width ({doc.settings.units})</span>
                  <input
                    data-testid="nest-sheet-w"
                    type="number"
                    min="0.001"
                    step={docStep}
                    value={sheetWStr}
                    onChange={(e) => {
                      setPresetId('custom');
                      setSheetWStr(e.target.value);
                    }}
                    onBlur={() => setSheetWStr(String(sheetW))}
                  />
                </label>
                <label className="nest-field">
                  <span>Height ({doc.settings.units})</span>
                  <input
                    data-testid="nest-sheet-h"
                    type="number"
                    min="0.001"
                    step={docStep}
                    value={sheetHStr}
                    onChange={(e) => {
                      setPresetId('custom');
                      setSheetHStr(e.target.value);
                    }}
                    onBlur={() => setSheetHStr(String(sheetH))}
                  />
                </label>
              </div>

              <div className="nest-grid-3">
                <label className="nest-field" title="Minimum gap between adjacent parts">
                  <span>Part Gap</span>
                  <input
                    type="number"
                    min="0"
                    step={gapStep}
                    value={spacingStr}
                    onChange={(e) => setSpacingStr(e.target.value)}
                    onBlur={() => setSpacingStr(String(partSpacing))}
                  />
                </label>
                <label className="nest-field" title="Border clearance around outer edges of sheet">
                  <span>Sheet Margin</span>
                  <input
                    type="number"
                    min="0"
                    step={gapStep}
                    value={marginStr}
                    onChange={(e) => setMarginStr(e.target.value)}
                    onBlur={() => setMarginStr(String(sheetMargin))}
                  />
                </label>
                <label className="nest-field" title="Extra laser/plasma/mill kerf allowance added to part gap">
                  <span>Kerf Extra</span>
                  <input
                    type="number"
                    min="0"
                    step={gapStep}
                    value={kerfStr}
                    onChange={(e) => setKerfStr(e.target.value)}
                    onBlur={() => setKerfStr(String(kerfAllowance))}
                  />
                </label>
              </div>
            </section>

            {/* Section 2: Optimization Strategy */}
            <section className="nest-card">
              <div className="nest-card-title">
                <span>2. Packing &amp; Geometry</span>
              </div>
              <div className="nest-grid-2">
                <label className="nest-field">
                  <span>Rotations</span>
                  <select value={rotationPreset} onChange={(e) => setRotationPreset(e.target.value as RotationPresetId)}>
                    {(Object.keys(ROTATION_PRESETS) as RotationPresetId[]).map((id) => (
                      <option key={id} value={id}>
                        {ROTATION_PRESETS[id].label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="nest-field">
                  <span>Gravity</span>
                  <select value={gravity} onChange={(e) => setGravity(e.target.value as NestGravity)}>
                    <option value="bottom-left">Bottom-Left (Rows)</option>
                    <option value="left-bottom">Left-Bottom (Columns)</option>
                  </select>
                </label>
              </div>

              <div className="nest-field">
                <span>Optimization Quality</span>
                <div className="nest-seg-group full" role="group" aria-label="Optimization Quality">
                  {(['fast', 'balanced', 'high'] as NestQuality[]).map((q) => (
                    <button
                      key={q}
                      type="button"
                      aria-pressed={quality === q}
                      className={`nest-seg-btn ${quality === q ? 'active' : ''}`}
                      onClick={() => setQuality(q)}
                    >
                      {q === 'fast' ? 'Fast' : q === 'balanced' ? 'Balanced' : 'High Density'}
                    </button>
                  ))}
                </div>
              </div>

              <div className="nest-check-grid">
                <label className="nest-check" title="Nest smaller parts inside holes/cutouts of larger parts">
                  <input type="checkbox" checked={allowPartInHole} onChange={(e) => setAllowPartInHole(e.target.checked)} />
                  <span>Part-in-hole nesting</span>
                </label>
                <label className="nest-check" title="Keep interior bolt holes and cutouts rigidly attached to their parent part">
                  <input type="checkbox" checked={groupHoles} onChange={(e) => setGroupHoles(e.target.checked)} />
                  <span>Keep holes with part</span>
                </label>
                <label className="nest-check" title="Stitch touching LINE, ARC, and open POLYLINE segments into closed parts">
                  <input type="checkbox" checked={autoChain} onChange={(e) => setAutoChain(e.target.checked)} />
                  <span>Auto-chain lines/arcs</span>
                </label>
                <label className="nest-check" title="Extract nestable parts inside block references (INSERT)">
                  <input type="checkbox" checked={resolveBlocks} onChange={(e) => setResolveBlocks(e.target.checked)} />
                  <span>Resolve blocks</span>
                </label>
                <label className="nest-check" title="Skip DEFPOINTS frames, CENTER lines, DIMENSIONS, HATCH, and hidden layers">
                  <input type="checkbox" checked={excludeNonCutting} onChange={(e) => setExcludeNonCutting(e.target.checked)} />
                  <span>Ignore non-cutting layers</span>
                </label>
                <label className="nest-check" title="Fill remaining sheet space with maximum copies of enabled parts (up to 500)">
                  <input type="checkbox" checked={fillSheetMode} onChange={(e) => setFillSheetMode(e.target.checked)} />
                  <span>Fill sheet (max copies)</span>
                </label>
              </div>
            </section>

            {/* Section 3: Output Placement */}
            <section className="nest-card">
              <div className="nest-card-title">
                <span>3. Drawing Output &amp; Export</span>
              </div>
              <label className="nest-field">
                <span>Placement Location</span>
                <select value={placementMode} onChange={(e) => setPlacementMode(e.target.value as NestPlacementMode)}>
                  <option value="next-to-drawing">Next to Drawing (Keep Originals)</option>
                  <option value="origin">At Origin (0, 0) (Keep Originals)</option>
                  <option value="replace-originals">Replace Source Parts at (0, 0)</option>
                </select>
              </label>
              <div className="nest-check-grid">
                <label className="nest-check">
                  <input type="checkbox" checked={drawSheetFrames} onChange={(e) => setDrawSheetFrames(e.target.checked)} />
                  <span>Sheet frames</span>
                </label>
                <label className="nest-check">
                  <input type="checkbox" checked={drawSheetLabels} onChange={(e) => setDrawSheetLabels(e.target.checked)} />
                  <span>Sheet title labels</span>
                </label>
                <label className="nest-check">
                  <input type="checkbox" checked={useDedicatedLayer} onChange={(e) => setUseDedicatedLayer(e.target.checked)} />
                  <span>NESTED layer</span>
                </label>
                <label className="nest-check">
                  <input type="checkbox" checked={zoomOnApply} onChange={(e) => setZoomOnApply(e.target.checked)} />
                  <span>Zoom Extents on apply</span>
                </label>
                <label className="nest-check" title="Include outer sheet boundary rectangle and title in exported DXF (off by default for laser/CNC cutters)">
                  <input type="checkbox" checked={includeFramesInDxf} onChange={(e) => setIncludeFramesInDxf(e.target.checked)} />
                  <span>Frame in DXF export</span>
                </label>
              </div>
            </section>

            {/* Section 4: Detected Parts Table */}
            <section className="nest-card nest-parts-card">
              <div className="nest-card-title">
                <span>
                  4. Detected Parts ({extraction.parts.length}) · {fillSheetMode ? 'Fill Sheet' : `Qty: ${totalRequestedCopies}`}
                </span>
              </div>

              {extraction.parts.length > 0 && (
                <div className="nest-bulk-bar">
                  <button
                    type="button"
                    className="mini-btn"
                    onClick={() => {
                      const next: Record<string, boolean> = {};
                      for (const p of extraction.parts) next[p.id] = true;
                      setPartEnabled(next);
                    }}
                  >
                    All On
                  </button>
                  <button
                    type="button"
                    className="mini-btn"
                    onClick={() => {
                      const next: Record<string, boolean> = {};
                      for (const p of extraction.parts) next[p.id] = false;
                      setPartEnabled(next);
                    }}
                  >
                    All Off
                  </button>
                  {[1, 2, 5, 10].map((q) => (
                    <button
                      key={q}
                      type="button"
                      className="mini-btn"
                      onClick={() => {
                        setFillSheetMode(false);
                        const next: Record<string, number> = {};
                        for (const p of extraction.parts) next[p.id] = q;
                        setPartQty(next);
                      }}
                      title={`Set quantity of every part to ${q}`}
                    >
                      ×{q}
                    </button>
                  ))}
                  <button
                    type="button"
                    className={`mini-btn ${fillSheetMode ? 'accent' : ''}`}
                    aria-pressed={fillSheetMode}
                    onClick={() => setFillSheetMode((v) => !v)}
                    title="Fill remaining sheet space with maximum copies of enabled parts"
                  >
                    {fillSheetMode ? '✓ Fill Sheet' : '▦ Fill Sheet'}
                  </button>
                </div>
              )}

              {extraction.parts.length === 0 ? (
                <div className="nest-empty-parts">
                  No closed 2D contours found in {effectiveScope === 'selection' ? 'current selection' : 'drawing'}.
                  {effectiveScope === 'selection' && doc.entities.length > 0 && (
                    <button type="button" className="mini-btn accent" style={{ marginTop: 6 }} onClick={() => setScope('all')}>
                      Switch to Whole Drawing
                    </button>
                  )}
                </div>
              ) : (
                <div className="nest-parts-list">
                  {extraction.parts.map((part, idx) => {
                    const enabled = partEnabled[part.id] ?? true;
                    const qty = Math.max(1, partQty[part.id] ?? 1);
                    const rotOv = partRot[part.id] ?? 'auto';
                    const placed = placedCountByPart.get(part.id) ?? 0;
                    const unplacedReason = previewResult?.unplacedReasons[part.id];
                    const isOversized = Boolean(unplacedReason && unplacedReason.startsWith('Exceeds'));
                    const isHovered = hoveredPartId === part.id;

                    const statusBadge = isOversized
                      ? 'Oversized'
                      : unplacedReason && placed === 0
                        ? 'Unplaced'
                        : fillSheetMode
                          ? `×${placed}`
                          : `${placed}/${qty}`;

                    return (
                      <div
                        key={part.id}
                        className={`nest-part-row ${!enabled ? 'disabled' : ''} ${isHovered ? 'highlighted' : ''}`}
                        onMouseEnter={() => setHoveredPartId(part.id)}
                        onMouseLeave={() => setHoveredPartId((prev) => (prev === part.id ? null : prev))}
                      >
                        <input
                          type="checkbox"
                          checked={enabled}
                          aria-label={`Include ${part.label}`}
                          onChange={(e) => setPartEnabled((prev) => ({ ...prev, [part.id]: e.target.checked }))}
                        />
                        <PartMiniThumb part={part} colorIdx={idx} decimals={svgDec} />
                        <div className="nest-part-info">
                          <div className="nest-part-name" title={part.label}>
                            {part.label}
                          </div>
                          <div className="nest-part-sub">
                            <span>
                              {part.width.toFixed(dimPrec)} × {part.height.toFixed(dimPrec)} {doc.settings.units}
                            </span>
                            {part.holes.length > 0 && <span className="nest-tag">{part.holes.length} hole(s)</span>}
                            {part.sourceKind === 'chained' && <span className="nest-tag chained">chained</span>}
                            {part.sourceKind === 'block' && <span className="nest-tag">block</span>}
                            {enabled && previewResult && (
                              <span
                                className={`nest-status-pill ${unplacedReason || placed < qty ? 'warn' : 'ok'}`}
                                title={unplacedReason ?? `Placed ${placed} copies`}
                              >
                                {statusBadge}
                              </span>
                            )}
                          </div>
                        </div>
                        <div className="nest-part-actions">
                          <div className="nest-qty-stepper">
                            <button
                              type="button"
                              aria-label={`Decrease quantity of ${part.label}`}
                              disabled={!enabled || qty <= 1}
                              onClick={() => setPartQty((prev) => ({ ...prev, [part.id]: Math.max(1, (prev[part.id] ?? 1) - 1) }))}
                            >
                              −
                            </button>
                            <input
                              data-testid="nest-part-qty"
                              type="number"
                              min="1"
                              max="500"
                              aria-label={`Quantity of ${part.label}`}
                              disabled={!enabled}
                              value={qty}
                              onChange={(e) =>
                                setPartQty((prev) => ({
                                  ...prev,
                                  [part.id]: Math.min(500, Math.max(1, Math.floor(Number(e.target.value) || 1))),
                                }))
                              }
                            />
                            <button
                              type="button"
                              aria-label={`Increase quantity of ${part.label}`}
                              disabled={!enabled}
                              onClick={() => setPartQty((prev) => ({ ...prev, [part.id]: Math.min(500, (prev[part.id] ?? 1) + 1) }))}
                            >
                              +
                            </button>
                          </div>
                          <select
                            className="nest-rot-mini"
                            aria-label={`Rotation override for ${part.label}`}
                            disabled={!enabled}
                            value={rotOv}
                            onChange={(e) => setPartRot((prev) => ({ ...prev, [part.id]: e.target.value as PartRotOverride }))}
                            title="Per-part rotation override"
                          >
                            <option value="auto">Rot: Auto</option>
                            <option value="0">0° Lock</option>
                            <option value="0-180">0/180°</option>
                            <option value="90">90°</option>
                          </select>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Skipped / Diagnostic Entities */}
              {extraction.skipped.length > 0 && (
                <div className="nest-skipped-box">
                  <button
                    type="button"
                    className="nest-skipped-toggle"
                    aria-expanded={showSkipped}
                    onClick={() => setShowSkipped((s) => !s)}
                  >
                    <span>
                      {showSkipped ? '▾' : '▸'} Skipped / Non-nestable Entities ({extraction.skipped.length})
                    </span>
                  </button>
                  {showSkipped && (
                    <div className="nest-skipped-list">
                      {extraction.skipped.slice(0, 60).map((sk, i) => (
                        <div key={`${sk.entityId}-${i}`} className="nest-skipped-item">
                          <span className="nest-skipped-type">{sk.entityType}</span>
                          <span className="nest-skipped-layer">[{sk.layer}]</span>
                          <span className="nest-skipped-reason">{sk.reason}</span>
                        </div>
                      ))}
                      {extraction.skipped.length > 60 && (
                        <div className="nest-skipped-more">… and {extraction.skipped.length - 60} more</div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </section>
          </aside>

          {/* RIGHT PANE: Live KPI Bar + Interactive Sheet Preview */}
          <main className="nest-preview-pane">
            {/* KPI Bar */}
            <div className="nest-kpi-bar">
              <div className="nest-kpi">
                <span className="nest-kpi-label">Sheets Used</span>
                <strong className="nest-kpi-val">{previewResult?.sheetsUsed ?? 0}</strong>
              </div>
              <div className="nest-kpi">
                <span className="nest-kpi-label">Parts Placed</span>
                <strong
                  className={`nest-kpi-val ${
                    previewResult && previewResult.unplacedIds.length > 0
                      ? 'warn'
                      : previewResult && previewResult.placedCount > 0
                        ? 'ok'
                        : ''
                  }`}
                >
                  {previewResult?.placedCount ?? 0}
                  {fillSheetMode ? ' (Fill)' : ` / ${totalRequestedCopies}`}
                </strong>
              </div>
              <div className="nest-kpi nest-kpi-util">
                <div className="nest-kpi-util-head">
                  <span className="nest-kpi-label">
                    {activeSheetSummary ? `Sheet ${activeSheetSummary.sheetIndex + 1} Yield` : 'Total Utilization'}
                  </span>
                  <strong className="nest-kpi-val accent">{kpiUtil.toFixed(1)}%</strong>
                </div>
                <div className="nest-util-bar" aria-hidden="true">
                  <div className="nest-util-fill" style={{ width: `${Math.min(100, Math.max(0, kpiUtil))}%` }} />
                </div>
              </div>
              <div className="nest-kpi">
                <span className="nest-kpi-label">Scrap / Waste</span>
                <strong className="nest-kpi-val">{kpiWaste.toFixed(1)}%</strong>
              </div>
              <div className="nest-kpi">
                <span className="nest-kpi-label">Solver</span>
                <strong className="nest-kpi-val mono">
                  {busy
                    ? 'Running…'
                    : previewInvalidReason === 'error'
                      ? 'Failed'
                      : previewInvalidReason === 'cancelled'
                        ? 'Cancelled'
                        : !isPreviewFresh && previewResult
                          ? 'Updating…'
                          : previewResult
                            ? `${previewResult.durationMs} ms`
                            : '—'}
                </strong>
              </div>
            </div>

            {/* Sheet Tabs + Viewport Toolbar */}
            <div className="nest-preview-toolbar">
              <div className="nest-sheet-tabs" role="tablist" aria-label="Nested Sheets">
                {(previewResult?.sheets ?? []).map((sh, tabIdx) => (
                  <button
                    key={sh.sheetIndex}
                    id={`nest-tab-${sh.sheetIndex}`}
                    type="button"
                    role="tab"
                    aria-selected={activeSheetIdx === sh.sheetIndex}
                    aria-controls="nest-sheet-tabpanel"
                    tabIndex={activeSheetIdx === sh.sheetIndex ? 0 : -1}
                    className={`nest-sheet-tab ${activeSheetIdx === sh.sheetIndex ? 'active' : ''}`}
                    onClick={() => setActiveSheetIdx(sh.sheetIndex)}
                    onKeyDown={(e) => handleSheetTabKeyDown(e, tabIdx)}
                  >
                    Sheet {sh.sheetIndex + 1} <span>({sh.utilizationPct.toFixed(0)}%)</span>
                  </button>
                ))}
                {(previewResult?.sheets.length ?? 0) > 1 && (
                  <button
                    id="nest-tab-all"
                    type="button"
                    role="tab"
                    aria-selected={activeSheetIdx === 'all'}
                    aria-controls="nest-sheet-tabpanel"
                    tabIndex={activeSheetIdx === 'all' ? 0 : -1}
                    className={`nest-sheet-tab ${activeSheetIdx === 'all' ? 'active' : ''}`}
                    onClick={() => setActiveSheetIdx('all')}
                    onKeyDown={(e) => handleSheetTabKeyDown(e, sheetTabOrder.length - 1)}
                  >
                    All ({previewResult?.sheetsUsed})
                  </button>
                )}
              </div>
              <div className="nest-view-controls">
                <button
                  type="button"
                  className={`mini-btn ${fillSheetMode ? 'accent' : ''}`}
                  aria-pressed={fillSheetMode}
                  onClick={() => setFillSheetMode((v) => !v)}
                  title="Fill sheet with maximum copies of enabled parts"
                >
                  {fillSheetMode ? '✓ Fill Sheet' : '▦ Fill Sheet'}
                </button>
                <label className="nest-check compact">
                  <input type="checkbox" checked={showPartLabels} onChange={(e) => setShowPartLabels(e.target.checked)} />
                  <span>Labels</span>
                </label>
                <button
                  type="button"
                  className="mini-btn"
                  aria-label="Zoom out preview"
                  onClick={() => setPreviewZoom((z) => Math.max(0.5, Number((z - 0.25).toFixed(2))))}
                  title="Zoom Out"
                >
                  −
                </button>
                <button
                  type="button"
                  className="mini-btn"
                  aria-label="Reset preview zoom to 100%"
                  onClick={() => setPreviewZoom(1)}
                  title="Fit Sheet (100%)"
                >
                  {Math.round(previewZoom * 100)}%
                </button>
                <button
                  type="button"
                  className="mini-btn"
                  aria-label="Zoom in preview"
                  onClick={() => setPreviewZoom((z) => Math.min(3, Number((z + 0.25).toFixed(2))))}
                  title="Zoom In"
                >
                  +
                </button>
                {busy ? (
                  <button
                    type="button"
                    className="mini-btn danger"
                    onClick={() => {
                      abortRef.current?.abort();
                      jobIdRef.current++;
                      setBusy(false);
                      setPreviewInvalidReason('cancelled');
                      setStatusMsg('Nesting cancelled — click Re-Nest to compute fresh preview.');
                    }}
                  >
                    Stop
                  </button>
                ) : (
                  <button type="button" className="mini-btn accent" onClick={runPreview}>
                    ↻ Re-Nest
                  </button>
                )}
              </div>
            </div>

            {/* Interactive SVG Sheet Viewport */}
            <div
              id="nest-sheet-tabpanel"
              role="tabpanel"
              aria-labelledby={activeTabDomId}
              className="nest-canvas-wrap"
            >
              {(busy || previewInvalidReason !== null || (previewResult && !isPreviewFresh)) && (
                <div className="nest-busy-pill" role="status">
                  {busy
                    ? 'Packing parts in Web Worker…'
                    : previewInvalidReason === 'error'
                      ? 'Nesting failed — click Re-Nest to retry'
                      : previewInvalidReason === 'cancelled'
                        ? 'Preview stopped — click Re-Nest to refresh'
                        : 'Preview out of date — updating…'}
                </div>
              )}

              {hoveredPlacement && (
                <div className="nest-hover-hud">
                  <strong>{hoveredPlacement.partLabel}</strong>
                  <span>
                    {hoveredPlacement.width.toFixed(dimPrec)} × {hoveredPlacement.height.toFixed(dimPrec)} {doc.settings.units}
                  </span>
                  <span>Rot: {hoveredPlacement.rotationDeg}°</span>
                  <span>
                    Sheet Pos: ({hoveredPlacement.localX.toFixed(dimPrec)}, {hoveredPlacement.localY.toFixed(dimPrec)})
                  </span>
                  {hoveredPlacement.nestedInHole && <span className="nest-tag chained">Nested in Hole</span>}
                </div>
              )}

              {!previewResult || previewResult.sheetsUsed === 0 ? (
                <div className="nest-empty-canvas">
                  <div className="nest-empty-icon">▦</div>
                  <div>
                    {busy
                      ? 'Calculating optimal true-shape layout…'
                      : previewInvalidReason === 'cancelled'
                        ? 'Nesting preview cancelled — click Re-Nest to run again.'
                        : previewInvalidReason === 'error'
                          ? 'Nesting failed — check settings or click Re-Nest to retry.'
                          : extraction.parts.length === 0
                            ? 'No nestable closed parts found. Draw closed shapes (or lines/arcs forming closed loops) and try again.'
                            : totalRequestedCopies === 0
                              ? 'All parts are disabled — enable at least one part in the Parts list to nest.'
                              : 'Parts exceed usable sheet dimensions — try a larger sheet preset or smaller sheet margin.'}
                  </div>
                </div>
              ) : (
                <div className="nest-svg-scroller">
                  <svg
                    className={`nest-preview-svg ${!isPreviewFresh ? 'stale' : ''}`}
                    viewBox={svgScene.viewBox}
                    style={{
                      width: `${Math.round(previewZoom * 100)}%`,
                      height: `${Math.round(previewZoom * 100)}%`,
                    }}
                    role="img"
                    aria-label="2D Nesting Sheet Preview"
                  >
                    <defs>
                      <pattern
                        id="nestGridPat"
                        width={svgScene.gridStep}
                        height={svgScene.gridStep}
                        patternUnits="userSpaceOnUse"
                      >
                        <path
                          d={`M ${svgScene.gridStep.toFixed(svgDec)} 0 L 0 0 0 ${svgScene.gridStep.toFixed(svgDec)}`}
                          fill="none"
                          stroke="currentColor"
                          strokeOpacity="0.08"
                          strokeWidth="1"
                          vectorEffect="non-scaling-stroke"
                        />
                      </pattern>
                    </defs>

                    {visibleSheets.map((sh, renderIdx) => {
                      const shW = sh.width;
                      const shH = sh.height;
                      const shOffsetX = renderIdx * (shW + svgScene.gap);
                      const shPlacements = previewResult.placements.filter((pl) => pl.sheetIndex === sh.sheetIndex);
                      const labelFontSize = Math.max(shW, shH) * 0.022;
                      const dimFontSize = Math.max(shW, shH) * 0.017;

                      return (
                        <g key={sh.sheetIndex} transform={`translate(${shOffsetX.toFixed(svgDec)}, 0)`}>
                          {/* Sheet Material Plate */}
                          <rect x={0} y={0} width={shW} height={shH} className="nest-svg-sheet-bg" />
                          <rect x={0} y={0} width={shW} height={shH} fill="url(#nestGridPat)" />
                          <rect
                            x={0}
                            y={0}
                            width={shW}
                            height={shH}
                            fill="none"
                            className="nest-svg-sheet-border"
                            strokeWidth="2"
                            vectorEffect="non-scaling-stroke"
                          />

                          {/* Usable Margin Inner Boundary (strictly from previewResult.effectiveMargin) */}
                          {renderMargin > 0 && shW > renderMargin * 2 && shH > renderMargin * 2 && (
                            <rect
                              x={renderMargin}
                              y={renderMargin}
                              width={shW - renderMargin * 2}
                              height={shH - renderMargin * 2}
                              fill="none"
                              stroke="var(--text-muted)"
                              strokeOpacity="0.45"
                              strokeDasharray="6 4"
                              strokeWidth="1"
                              vectorEffect="non-scaling-stroke"
                            />
                          )}

                          {/* Sheet Header & Dimensions */}
                          <text x={0} y={-labelFontSize * 0.65} fontSize={labelFontSize} className="nest-svg-sheet-title">
                            SHEET {sh.sheetIndex + 1} · {sh.placedCount} parts · {sh.utilizationPct.toFixed(1)}% used
                          </text>
                          <text
                            x={shW * 0.5}
                            y={shH + dimFontSize * 1.45}
                            textAnchor="middle"
                            fontSize={dimFontSize}
                            className="nest-svg-dim"
                          >
                            {shW.toFixed(dimPrec)} {doc.settings.units}
                          </text>
                          <text
                            x={-dimFontSize * 0.9}
                            y={shH * 0.5}
                            textAnchor="middle"
                            fontSize={dimFontSize}
                            transform={`rotate(-90 ${(-dimFontSize * 0.9).toFixed(svgDec)} ${(shH * 0.5).toFixed(svgDec)})`}
                            className="nest-svg-dim"
                          >
                            {shH.toFixed(dimPrec)} {doc.settings.units}
                          </text>

                          {/* Placed Parts (theme-aware CSS colors, focusable for keyboard inspection) */}
                          {shPlacements.map((pl) => {
                            const colorIdx = partColorMap.get(pl.partId) ?? 0;
                            const isHi =
                              hoveredPartId === pl.partId || hoveredPlacement?.placedEntityId === pl.placedEntityId;
                            const pathD = buildSvgPathWithHoles(pl.previewOuter, pl.previewHoles, shH, svgDec);
                            const pb = bboxFromPoints(pl.previewOuter);
                            const cx = (pb.minX + pb.maxX) * 0.5;
                            const cy = shH - (pb.minY + pb.maxY) * 0.5;
                            const pw = pb.maxX - pb.minX;
                            const ph = pb.maxY - pb.minY;
                            const partFontSize = Math.min(Math.max(shW, shH) * 0.018, Math.min(pw, ph) * 0.28);
                            const showThisLabel =
                              showPartLabels && partFontSize * previewZoom > Math.max(shW, shH) * 0.006;

                            return (
                              <g
                                key={pl.placedEntityId}
                                tabIndex={0}
                                role="button"
                                aria-label={`${pl.partLabel}, rotation ${pl.rotationDeg} degrees, sheet position ${pl.localX.toFixed(dimPrec)} by ${pl.localY.toFixed(dimPrec)}`}
                                className={`nest-svg-part nest-color-${colorIdx % PALETTE_COUNT} ${isHi ? 'highlighted' : ''}`}
                                onMouseEnter={() => {
                                  setHoveredPartId(pl.partId);
                                  setHoveredPlacement(pl);
                                }}
                                onMouseLeave={() => {
                                  setHoveredPartId(null);
                                  setHoveredPlacement(null);
                                }}
                                onFocus={() => {
                                  setHoveredPartId(pl.partId);
                                  setHoveredPlacement(pl);
                                }}
                                onBlur={() => {
                                  setHoveredPartId(null);
                                  setHoveredPlacement(null);
                                }}
                              >
                                <path
                                  d={pathD}
                                  className="nest-svg-part-path"
                                  strokeWidth={isHi ? 2.4 : 1.4}
                                  strokeDasharray={pl.nestedInHole ? '4 2' : undefined}
                                  vectorEffect="non-scaling-stroke"
                                  fillRule="evenodd"
                                />
                                {showThisLabel && (
                                  <text
                                    x={cx}
                                    y={cy}
                                    textAnchor="middle"
                                    dominantBaseline="central"
                                    fontSize={partFontSize}
                                    className="nest-svg-part-label"
                                  >
                                    #{colorIdx + 1}
                                    {pl.rotationDeg !== 0 ? ` · ${pl.rotationDeg}°` : ''}
                                  </text>
                                )}
                              </g>
                            );
                          })}
                        </g>
                      );
                    })}
                  </svg>
                </div>
              )}
            </div>
          </main>
        </div>

        {/* Footer Action Bar */}
        <div className="modal-footer nest-studio-footer">
          <div className="nest-status-text" data-testid="nest-status" role="status" aria-live="polite">
            {statusMsg || 'Ready.'}
          </div>
          <div className="nest-footer-actions">
            <button
              type="button"
              className="mini-btn"
              disabled={!isPreviewFresh || !previewResult || previewResult.placedCount === 0}
              onClick={handleExportSheetDxf}
              title="Download active sheet zeroed at (0, 0) as clean DXF"
            >
              Export Sheet DXF
            </button>
            <button
              type="button"
              className="mini-btn"
              disabled={!isPreviewFresh || !previewResult || previewResult.placedCount === 0 || gcodeDisabledForAll}
              onClick={handleExportSheetGcode}
              title={
                gcodeDisabledForAll
                  ? 'Select a single sheet tab to export bed-zeroed G-code'
                  : 'Download active sheet CNC / Laser G-Code (.nc) zeroed at (0, 0)'
              }
            >
              Export G-Code
            </button>
            <button type="button" className="mini-btn" onClick={() => onCloseRef.current()}>
              Cancel
            </button>
            <button
              type="button"
              data-testid="nest-apply-btn"
              className="mini-btn accent nest-apply-btn"
              disabled={!isPreviewFresh || !previewResult || previewResult.placedCount === 0}
              onClick={handleApplyToDrawing}
            >
              Apply {previewResult?.placedCount ?? 0} Part(s) to Drawing
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
