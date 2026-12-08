/**
 * ENGRAVETEXT — "Engrave File Name" operation on top of the shared BatchFileStudio.
 * The open drawing is always the first row; files / folders can be added for a batch of 100+ DXF files.
 * Engine: `src/libs/cam/engraveText.ts`. Canvas placement: `ENGRAVEPLACE` in `src/engine/engraveCommands.ts`.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { Point2D } from '@geom/index';
import { aciToHex, entityToPrimitives, isEntityVisible, type CadDocument } from '@core/index';
import { writeDxf } from '@dxf/index';
import {
  applyEngravePlan,
  DEFAULT_ENGRAVE_PROFILE,
  ENGRAVE_TEMPLATE_TOKENS,
  engraveFontHasLowercase,
  normalizeEngraveText,
  planEngraving,
  renderEngraveTemplate,
  renderEngraveTemplateDetailed,
  sanitizeEngraveProfile,
  textEntityStrokes,
  type EngraveFileInput,
  type EngraveFrameConfirmation,
  type EngravePlan,
  type EngraveProfile,
  engraveViewDoc,
} from '@cam/engraveText';
import { BatchFileStudio, type BatchItemApi, type BatchOperation } from './batch/BatchFileStudio';
import type { BatchItem, BatchSource } from '../libs/batch/batchModel';
import { parseExternalCadFileForNesting } from './nestingFileLoader';
import type { EngravePlacePayload } from '../engine/engraveCommands';
import { takeLastEngravePlacement } from '../engine/engraveCommands';

export interface EngraveResult {
  plan: EngravePlan;
  autoText: string;
  autoSub: string;
  seq: number;
  units: CadDocument['settings']['units'];
}

interface DrawingSourceData {
  doc: CadDocument;
  entityIds?: string[];
}

export interface EngraveDialogProps {
  doc: CadDocument;
  /** Display name of the open drawing tab (used as {name} for the open drawing). */
  drawingFileName: string;
  /** Noun-first: restrict the open drawing to these objects. */
  selectionIds?: string[];
  onApplyDoc: (updater: (doc: CadDocument) => CadDocument, logMsg: string) => void;
  /** `keepStudio` = other files are in the studio: park it while placing and bring it back afterwards. */
  onStartCanvasPlace: (payload: EngravePlacePayload, keepStudio: boolean) => void;
  onDownload: (blob: Blob, fileName: string) => void;
  onLog: (msg: string) => void;
  onClose: () => void;
  /** Parked while ENGRAVEPLACE runs on the canvas (kept mounted so the batch is not lost). */
  hidden?: boolean;
  /** False when another drawing tab became active since the studio opened: the drawing row must not act on it. */
  drawingActive?: boolean;
}

const PROFILE_KEY = 'desk2d.engrave.profile.v1';
const PRESETS_KEY = 'desk2d.engrave.presets.v1';

function loadJson<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}
function saveJson(key: string, value: unknown): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage blocked — presets just are not remembered */
  }
}

const FIT_LABEL: Record<EngravePlan['status'], string> = {
  ok: 'Fits',
  scaled: 'Shrunk',
  manual: 'Moved',
  'no-fit': "Doesn't fit",
  'no-contour': 'No contour',
  empty: 'No text',
  unsupported: 'Bad chars',
  'unsupported-units': 'Unsupported units',
  'layer-conflict': 'Layer clash',
  'template-error': 'Template error',
};

/** Rows that cannot be placed until the text / template / layer is fixed (moving them would not help). */
const BLOCKED_STATUSES: ReadonlySet<EngravePlan['status']> = new Set(['empty', 'layer-conflict', 'unsupported', 'unsupported-units', 'template-error']);

function placementBlocked(plan: EngravePlan): boolean {
  return BLOCKED_STATUSES.has(plan.status) || plan.outerFrame === true || plan.onlyFrames === true;
}

/** Internal per-file field (not searchable, see BatchItem.fields) holding a manual placement. */
const MANUAL_KEY = '_manual';
/** Internal per-file field: the user confirmed saving a file whose reader skipped objects. */
const LOSSY_OK_KEY = '_lossyOk';
/** Row confirmation: the closed shapes on the engraving layer are marks / old engraving, not cuts. */
const MARKS_OK_KEY = '_marksOk';
/** Row confirmation: large closed shapes on this layer are only reference frames. */
const FRAME_OK_KEY = '_frameOk';
/** Internal per-file field bumped to re-plan the open-drawing row when the live drawing changed. */
const REV_KEY = '_rev';

/** Reader warnings meaning the saved file would lack objects of the original. */
function lossyWarning(warnings: readonly string[]): string | null {
  return warnings.find((w) => /skipped|recovered with|could not be read/i.test(w)) ?? null;
}

interface ManualField {
  x: number;
  y: number;
  r: number;
  /** Main-line height in drawing units at the time of the move (kept so a move never resets the size). */
  h?: number;
}
function readManual(item: BatchItem<EngraveResult>): ManualField | null {
  const raw = item.fields?.[MANUAL_KEY];
  if (!raw) return null;
  try {
    const m = JSON.parse(raw) as ManualField;
    if (!(Number.isFinite(m.x) && Number.isFinite(m.y) && Number.isFinite(m.r))) return null;
    return { x: m.x, y: m.y, r: m.r, h: typeof m.h === 'number' && Number.isFinite(m.h) && m.h > 0 ? m.h : undefined };
  } catch {
    return null;
  }
}
/** The row's marks (or frame) confirmation (layer + the exact shapes confirmed), or undefined. */
function readMarks(item: BatchItem<EngraveResult>, key = MARKS_OK_KEY): EngraveFrameConfirmation | undefined {
  const raw = item.fields?.[key];
  if (!raw) return undefined;
  try {
    const v = JSON.parse(raw) as { layer?: unknown; ids?: unknown; keepOuter?: unknown; signature?: unknown };
    if (typeof v.layer !== 'string' || !Array.isArray(v.ids)) return undefined;
    return {
      layer: v.layer,
      ids: v.ids.filter((x): x is string => typeof x === 'string'),
      ...(typeof v.signature === 'string' ? { signature: v.signature } : {}),
      ...(v.keepOuter === true ? { keepOuter: true as const } : {}),
    };
  } catch {
    return undefined;
  }
}

function manualField(m: ManualField): Record<string, string> {
  const r4 = (v: number) => Number(v.toPrecision(12)); // exact enough that a spot checked on canvas re-checks the same
  return { [MANUAL_KEY]: JSON.stringify({ x: r4(m.x), y: r4(m.y), r: m.r, ...(m.h ? { h: r4(m.h) } : {}) }) };
}

// ───────────────────────────── preview geometry (cached per document) ─────────────────────────────

interface DocShape {
  d: string;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}
const shapeCache = new WeakMap<CadDocument, Map<string, DocShape>>();

/** Outline of the drawing; `hideIds` = old engraving that the "After" view replaces. Cached per doc + hidden set. */
function docShape(doc: CadDocument, hideIds: readonly string[], onlyIds?: readonly string[]): DocShape {
  const key = onlyIds ? `only:${[...onlyIds].sort().join('|')}` : hideIds.length ? [...hideIds].sort().join('|') : '';
  const only = onlyIds ? new Set(onlyIds) : null;
  let perDoc = shapeCache.get(doc);
  if (!perDoc) {
    perDoc = new Map();
    shapeCache.set(doc, perDoc);
  }
  const hit = perDoc.get(key);
  if (hit) return hit;
  const hide = new Set(hideIds);
  const parts: string[] = [];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const add = (pts: Point2D[]) => {
    if (pts.length < 2) return;
    parts.push(`M${pts[0].x.toFixed(3)} ${pts[0].y.toFixed(3)}${pts.slice(1).map((p) => `L${p.x.toFixed(3)} ${p.y.toFixed(3)}`).join('')}`);
    for (const p of pts) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
  };
  for (const e of doc.entities) {
    if (hide.has(e.id) || (only && !only.has(e.id)) || !isEntityVisible(e, doc)) continue;
    if (e.type === 'text' || e.type === 'mtext') {
      // Existing (e.g. earlier engraved) text has no curve primitives: draw it with the stroke font so Before/After show it.
      for (const st of textEntityStrokes(e, doc)) add(st);
      continue;
    }
    let prims: ReturnType<typeof entityToPrimitives> = [];
    try {
      prims = entityToPrimitives(e, doc);
    } catch {
      prims = [];
    }
    for (const p of prims) {
      if (p.kind === 'segment') add([p.p1, p.p2]);
      else if (p.kind === 'circle' || p.kind === 'arc') {
        let a0 = 0;
        let sweep = Math.PI * 2;
        if (p.kind === 'arc') {
          const s = p.clockwise ? p.endAngle : p.startAngle;
          const en = p.clockwise ? p.startAngle : p.endAngle;
          a0 = s;
          sweep = en - s;
          while (sweep <= 0) sweep += Math.PI * 2;
        }
        const n = Math.max(8, Math.ceil((sweep / (Math.PI * 2)) * 48));
        const pts: Point2D[] = [];
        for (let i = 0; i <= n; i++) {
          const a = a0 + (sweep * i) / n;
          pts.push({ x: p.center.x + p.radius * Math.cos(a), y: p.center.y + p.radius * Math.sin(a) });
        }
        add(pts);
      }
    }
  }
  const shape: DocShape = Number.isFinite(minX)
    ? { d: parts.join(''), minX, minY, maxX, maxY }
    : { d: '', minX: 0, minY: 0, maxX: 100, maxY: 100 };
  perDoc.set(key, shape);
  return shape;
}

const docCache = new Map<string, { doc: CadDocument; warnings: string[] }>();

function strokesPath(strokes: Point2D[][], dx = 0, dy = 0): string {
  return strokes
    .filter((s) => s.length >= 2)
    .map((s) => `M${(s[0].x + dx).toFixed(3)} ${(s[0].y + dy).toFixed(3)}${s.slice(1).map((p) => `L${(p.x + dx).toFixed(3)} ${(p.y + dy).toFixed(3)}`).join('')}`)
    .join('');
}

const EngravePreview: React.FC<{
  item: BatchItem<EngraveResult>;
  side: 'before' | 'after';
  api: BatchItemApi;
  doc: CadDocument;
  profile: EngraveProfile;
}> = ({ item, side, api, doc, profile }) => {
  const res = item.result!;
  const plan = res.plan;
  // "After" shows the file as saved: the engraving layer turned on, old engraving replaced.
  const shownDoc = engraveViewDoc(doc, profile.layer);
  const bounds = docShape(shownDoc, []);
  const shape =
    side === 'after' ? docShape(shownDoc, profile.replaceExisting ? plan.removeIds : []) : docShape(doc, []);
  const svgRef = useRef<SVGSVGElement>(null);
  const [drag, setDrag] = useState<{ start: Point2D; cur: Point2D; sx: number; sy: number; moved: boolean } | null>(null);
  let { minX, minY, maxX, maxY } = bounds;
  for (const p of plan.box) {
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y);
    maxY = Math.max(maxY, p.y);
  }
  const span = Math.max(maxX - minX, maxY - minY, 1e-6);
  const pad = span * 0.06;
  const vb = `${minX - pad} ${-(maxY + pad)} ${maxX - minX + 2 * pad} ${maxY - minY + 2 * pad}`;
  const sw = span / 400;
  const toWorld = (e: React.PointerEvent): Point2D | null => {
    const svg = svgRef.current;
    const ctm = svg?.getScreenCTM();
    if (!svg || !ctm) return null;
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(ctm.inverse());
    return { x: p.x, y: -p.y };
  };
  const pen = aciToHex(profile.aci);
  const dx = drag?.moved ? drag.cur.x - drag.start.x : 0;
  const dy = drag?.moved ? drag.cur.y - drag.start.y : 0;
  const interactive = side === 'after' && !placementBlocked(plan);
  const boxPts = plan.box.map((p) => `${(p.x + dx).toFixed(3)},${(p.y + dy).toFixed(3)}`).join(' ');
  return (
    <svg
      ref={svgRef}
      viewBox={vb}
      preserveAspectRatio="xMidYMid meet"
      role="img"
      aria-label={`${side === 'before' ? 'Before' : 'After'}: ${item.fileName}`}
      data-testid={`eng-preview-${side}`}
      style={{ cursor: interactive ? (drag ? 'grabbing' : 'grab') : undefined, touchAction: 'none' }}
      onPointerDown={(e) => {
        if (!interactive || e.button !== 0) return;
        const w = toWorld(e);
        if (!w) return;
        (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
        // The text moves by the pointer delta (no jump on grab); a click without a 3 px move changes nothing.
        setDrag({ start: w, cur: w, sx: e.clientX, sy: e.clientY, moved: false });
      }}
      onPointerMove={(e) => {
        if (!drag) return;
        const w = toWorld(e);
        if (!w) return;
        const moved = drag.moved || Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) >= 3;
        setDrag({ ...drag, cur: w, moved });
      }}
      onPointerUp={() => {
        if (!drag) return;
        const wasMoved = drag.moved;
        const c = { x: plan.center.x + dx, y: plan.center.y + dy };
        setDrag(null);
        if (!wasMoved) return;
        // No height is stored: a moved row starts from the current Height setting and only shrinks where it must.
        api.setFields(manualField({ x: c.x, y: c.y, r: plan.rotationDeg }));
      }}
      onPointerCancel={() => setDrag(null)}
      onLostPointerCapture={() => setDrag(null)}
    >
      <g transform="scale(1,-1)">
        <path d={shape.d} fill="none" stroke="var(--text-main, #e6edf3)" strokeWidth={1} vectorEffect="non-scaling-stroke" data-testid="eng-preview-geometry" />
        {side === 'before' && plan.conflictIds.length > 0 && (
          <path d={docShape(shownDoc, [], plan.conflictIds).d} fill="none" stroke="#ef4444" strokeWidth={2} vectorEffect="non-scaling-stroke" data-testid="eng-preview-conflict" />
        )}
        {side === 'before' && plan.framePolygon && (
          <path d={`${strokesPath([plan.framePolygon])}Z`} fill="none" stroke="var(--amber)" strokeWidth={2} vectorEffect="non-scaling-stroke" data-testid="eng-preview-frame" />
        )}
        {side === 'after' && plan.strokes.length > 0 && (
          <>
            <polygon points={boxPts} fill="none" stroke={plan.fits ? '#22c55e' : '#ef4444'} strokeWidth={sw * 0.8} strokeDasharray={`${sw * 4} ${sw * 3}`} />
            <path d={strokesPath(plan.strokes, dx, dy)} fill="none" stroke={pen} strokeWidth={1.35} vectorEffect="non-scaling-stroke" strokeLinecap="round" strokeLinejoin="round" data-testid="eng-preview-text" />
          </>
        )}
      </g>
    </svg>
  );
};

const PresetRevision = React.createContext(0);

/**
 * Settings input that commits on blur / Enter instead of on every keystroke, so typing "10" never passes through
 * an intermediate "1" (which would re-plan the whole batch and could clamp other fields).
 */
const DraftInput = React.forwardRef<
  HTMLInputElement,
  { value: string | number; onCommit: (v: string) => void } & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'>
>(function DraftInput({ value, onCommit, onBlur, onKeyDown, ...rest }, ref) {
  const revision = React.useContext(PresetRevision);
  const [edit, setEdit] = useState<{ text: string; value: string | number; revision: number } | null>(null);
  const draft = edit?.revision === revision && edit.value === value ? edit.text : null;
  const commit = () => {
    if (draft === null) return;
    if (draft !== String(value)) onCommit(draft);
    setEdit(null);
  };
  return (
    <input
      {...rest}
      ref={ref}
      value={draft ?? String(value)}
      onChange={(e) => setEdit({ text: e.target.value, value, revision })}
      onBlur={(e) => {
        commit();
        onBlur?.(e);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit();
        onKeyDown?.(e);
      }}
    />
  );
});

export function EngraveDialog(props: EngraveDialogProps): React.ReactElement {
  const [profile, setProfileState] = useState<EngraveProfile>(() => sanitizeEngraveProfile(loadJson(PROFILE_KEY, DEFAULT_ENGRAVE_PROFILE)));
  const [presetRevision, setPresetRevision] = useState(0);
  const [presets, setPresets] = useState<EngraveProfile[]>(() => {
    const raw = loadJson<unknown[]>(PRESETS_KEY, []);
    return Array.isArray(raw) ? raw.map(sanitizeEngraveProfile) : [];
  });
  const [rotationMode, setRotationMode] = useState<'auto' | 'fixed'>(profile.rotation === 'auto' ? 'auto' : 'fixed');
  const sessionDate = useRef(new Date()).current;
  /** Sequence numbers for `{n}`: files are numbered 1, 2, 3 … in the order added; the open drawing is always 1. */
  const seqRef = useRef(new Map<string, number>());
  const templateRef = useRef<HTMLInputElement>(null);
  const subTemplateRef = useRef<HTMLInputElement>(null);
  const fileRowsRef = useRef(0);
  // Parsed batch files live in a module cache while the studio is mounted; drop them when it unmounts.
  useEffect(() => () => docCache.clear(), []);
  const [confirmedLossyIds, setConfirmedLossyIds] = useState<ReadonlySet<string>>(() => new Set());
  const [lastFocusedTemplate, setLastFocusedTemplate] = useState<'template' | 'subTemplate'>('template');

  const setProfile = (patch: Partial<EngraveProfile> | ((profile: EngraveProfile) => Partial<EngraveProfile>)) => {
    setProfileState((prev) => {
      const next = sanitizeEngraveProfile({ ...prev, ...(typeof patch === 'function' ? patch(prev) : patch) });
      saveJson(PROFILE_KEY, next);
      return next;
    });
  };

  const initialSources = useMemo<BatchSource[]>(
    () => [
      {
        kind: 'custom',
        label: props.drawingFileName,
        data: { doc: props.doc, entityIds: props.selectionIds && props.selectionIds.length > 0 ? props.selectionIds : undefined } as DrawingSourceData,
      },
    ],
    // The open drawing is captured once when the studio opens; Apply re-plans against the live drawing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  /** Why a row is left out of Save (null = it saves). */
  const blockReason = (item: BatchItem<EngraveResult>): string | null => {
      const st = item.result?.plan.status;
      // Only the file reader's own warnings mean lost objects (never the placement warnings).
      const lossy = item.source.kind === 'custom' ? null : lossyWarning(docCache.get(item.id)?.warnings ?? []);
      if (lossy && item.result && !item.fields?.[LOSSY_OK_KEY] && !confirmedLossyIds.has(item.id)) return 'objects could not be read and would be missing — confirm in the details';
      if (!st || item.result?.plan.fits) return null;
      switch (st) {
        case 'no-contour':
          return item.result?.plan.onlyFrames
            ? 'no part remains after excluding reference frames'
            : 'no closed contour — place it manually';
        case 'empty':
          return 'no text';
        case 'unsupported':
          return 'characters the font cannot draw — edit the text';
        case 'unsupported-units':
          return 'unsupported source units — open a corrected file with verified drawing units';
        case 'template-error':
          return 'template error — fix the template or type the text';
        case 'layer-conflict':
          return item.result?.plan.conflictConfirmable
            ? `closed shapes on layer ${profile.layer} could be cuts — confirm they are marks in the details, or pick another engraving layer`
            : `cut geometry is on layer ${profile.layer} — pick another engraving layer`;
        default:
          if (item.result?.plan.outerFrame) return 'confirm whether the outer contour is a drawing frame or the part';
          return item.result?.plan.frameLayer
            ? `the text is inside a closed shape on layer ${item.result.plan.frameLayer} (a cut-out?) — confirm “Only a frame” in the details or move it`
            : 'text does not fit — move or shorten it';
      }
    };

  const inputFor = (item: BatchItem<EngraveResult>, seq: number): EngraveFileInput => {
    const m = readManual(item);
    const data = item.source.kind === 'custom' ? (item.source.data as DrawingSourceData) : null;
    return {
      fileName: item.fileName,
      index: seq,
      textOverride: item.fields?.text,
      subTextOverride: item.fields?.sub,
      manual: m ? { center: { x: m.x, y: m.y }, rotationDeg: m.r, height: m.h } : undefined,
      entityIds: data?.entityIds,
      marksOk: readMarks(item),
      frameOk: readMarks(item, FRAME_OK_KEY),
      ownIds: data ? liveOwnIds() : undefined,
    };
  };

  /**
   * Engraving this studio added to the open drawing (Apply / Place on Canvas). With Replace off it is not an
   * obstacle for the row's own re-check, so the row stays green instead of turning red on its own text.
   */
  const ownIdsRef = useRef<Set<string>>(new Set());
  const awaitingApplyRef = useRef(false);
  const liveOwnIds = (): string[] => {
    // Only what is still in the drawing (Undo drops it) and on the current engraving layer.
    const lay = profile.layer.toUpperCase();
    const live = new Set(liveDocRef.current.entities.filter((e) => e.layer.toUpperCase() === lay).map((e) => e.id));
    return [...ownIdsRef.current].filter((id) => live.has(id));
  };
  // The open-drawing row follows the live drawing (after Apply / Place on Canvas) while its tab is active.
  const liveDocRef = useRef(props.doc);
  liveDocRef.current = props.doc;
  const drawingApiRef = useRef<BatchItemApi | null>(null);
  const docFor = (item: BatchItem<EngraveResult>): CadDocument | null =>
    item.source.kind === 'custom'
      ? props.drawingActive === false
        ? (item.source.data as DrawingSourceData).doc
        : liveDocRef.current
      : (docCache.get(item.id)?.doc ?? null);
  const revRef = useRef(0);
  const lastDocRef = useRef(props.doc);
  /** Set while a parked Place on Canvas runs: the committed position is carried back into the drawing row. */
  const awaitingPlaceRef = useRef<{ rotationDeg: number } | null>(null);
  useEffect(() => {
    if (props.doc === lastDocRef.current || props.drawingActive === false) return;
    const prev = lastDocRef.current;
    lastDocRef.current = props.doc;
    const patch: Record<string, string> = { [REV_KEY]: String(++revRef.current) };
    const placing = awaitingPlaceRef.current;
    if (placing || awaitingApplyRef.current) {
      const before = new Set(prev.entities.map((e) => e.id));
      const added = props.doc.entities.filter((e) => !before.has(e.id) && e.layer.toUpperCase() === profile.layer.toUpperCase());
      // The next drawing change is the Apply's own (or nothing was added): the flag never outlives it.
      awaitingApplyRef.current = false;
      for (const e of added) ownIdsRef.current.add(e.id);
    }
    if (placing) {
      const before = new Set(prev.entities.map((e) => e.id));
      const added = props.doc.entities.filter((e) => !before.has(e.id) && e.layer.toUpperCase() === profile.layer.toUpperCase());
      if (added.length > 0) {
        awaitingPlaceRef.current = null;
        // The command records the rotation it committed (R may have turned it); TEXT carries it too, exploded lines do not.
        const committed = takeLastEngravePlacement();
        const txt = added.find((e) => e.type === 'text');
        const rotDeg = committed ? committed.rotationDeg : txt && txt.type === 'text' ? (txt.rotation * 180) / Math.PI : placing.rotationDeg;
        const rad = (rotDeg * Math.PI) / 180;
        const c = Math.cos(rad);
        const sn = Math.sin(rad);
        let minU = Infinity;
        let maxU = -Infinity;
        let minV = Infinity;
        let maxV = -Infinity;
        for (const e of added) {
          const strokes = e.type === 'polyline' ? [e.vertices] : textEntityStrokes(e, props.doc);
          for (const st of strokes) {
            for (const q of st) {
              const u = q.x * c + q.y * sn;
              const v = -q.x * sn + q.y * c;
              minU = Math.min(minU, u);
              maxU = Math.max(maxU, u);
              minV = Math.min(minV, v);
              maxV = Math.max(maxV, v);
            }
          }
        }
        if (Number.isFinite(minU)) {
          const u = (minU + maxU) / 2;
          const v = (minV + maxV) / 2;
          // The row now shows (and Apply keeps) exactly the spot the user clicked.
          // …at the height it was placed with (it may have shrunk to keep the margin there).
          // The command's own checked centre when known (the stroke box differs from the fit box with SHX room).
          const at = committed ? committed.center : { x: u * c - v * sn, y: u * sn + v * c };
          Object.assign(patch, manualField({ x: at.x, y: at.y, r: Number(rotDeg.toFixed(6)), h: committed?.height }));
        }
      }
    }
    drawingApiRef.current?.setFields(patch, { quiet: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.doc, props.drawingActive]);
  useEffect(() => {
    if (!props.hidden) awaitingPlaceRef.current = null;
  }, [props.hidden]);

  const exampleCtx = { fileName: props.drawingFileName, index: 1, date: sessionDate };
  const mainCheck = renderEngraveTemplateDetailed(profile.template, exampleCtx);
  const subCheck = renderEngraveTemplateDetailed(profile.subTemplate, exampleCtx);
  const templateErrors = [...mainCheck.errors.map((e) => `Text: ${e}`), ...subCheck.errors.map((e) => `Sub line: ${e}`)];

  const insertToken = (token: string) => {
    const key = lastFocusedTemplate;
    // Functional update: a draft typed in the field is committed on blur (when the chip is clicked) just before this.
    setProfileState((prev) => {
      const cur = prev[key];
      const next = sanitizeEngraveProfile({ ...prev, [key]: `${cur}${cur && !cur.endsWith(' ') ? ' ' : ''}${token}` });
      saveJson(PROFILE_KEY, next);
      return next;
    });
    (key === 'subTemplate' ? subTemplateRef : templateRef).current?.focus();
  };

  const num = (v: string) => (v.trim() === '' ? NaN : Number(v));

  const settingsPanel = (
    <div className="eng-settings" data-testid="eng-settings">
      <div className="eng-row">
        <label>
          Preset{' '}
          <select
            data-testid="eng-preset-select"
            value=""
            onChange={(e) => {
              const p = presets.find((x) => x.name === e.target.value);
              if (p) {
                setProfile(p);
                setPresetRevision((n) => n + 1);
                setRotationMode(p.rotation === 'auto' ? 'auto' : 'fixed');
                props.onLog(`ENGRAVETEXT: Loaded preset "${p.name}".`);
              }
            }}
          >
            <option value="">{presets.length ? 'Load preset…' : 'No saved presets'}</option>
            {presets.map((p) => (
              <option key={p.name} value={p.name}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Name{' '}
          <DraftInput type="text" className="eng-w-md" data-testid="eng-preset-name" value={profile.name} onCommit={(v) => setProfile({ name: v })} />
        </label>
        <button
          type="button"
          className="mini-btn"
          data-testid="eng-preset-save"
          onClick={() => {
            const next = [...presets.filter((p) => p.name !== profile.name), profile];
            setPresets(next);
            saveJson(PRESETS_KEY, next);
            props.onLog(`ENGRAVETEXT: Saved preset "${profile.name}".`);
          }}
        >
          Save preset
        </button>
        {presets.some((p) => p.name === profile.name) && (
          <button
            type="button"
            className="mini-btn"
            data-testid="eng-preset-delete"
            onClick={() => {
              const next = presets.filter((p) => p.name !== profile.name);
              setPresets(next);
              saveJson(PRESETS_KEY, next);
            }}
          >
            Delete preset
          </button>
        )}
      </div>
      <div className="eng-row">
        <label>
          Layer{' '}
          <DraftInput type="text" className="eng-w-md" data-testid="eng-layer" value={profile.layer} onCommit={(v) => setProfile({ layer: v })} />
        </label>
        <label title="Pen number = CAD colour index (ACI 1–255), written to each engraving object (and to the layer when Desk2D creates it — an existing layer keeps its colour and the row warns if it differs)">
          Pen / colour{' '}
          <DraftInput type="number" className="eng-w-sm" min={1} max={255} data-testid="eng-pen" value={profile.aci} onCommit={(v) => Number.isFinite(num(v)) && setProfile({ aci: num(v) })} />
          <span className="eng-swatch" style={{ background: aciToHex(profile.aci) }} aria-hidden="true" />
        </label>
        <label>
          Font{' '}
          <select data-testid="eng-font" value={profile.font} onChange={(e) => setProfile({ font: e.target.value as EngraveProfile['font'] })}>
            <option value="simplex">Simplex (single line)</option>
            <option value="romans">Romans (single line)</option>
            <option value="iso">ISO (single line)</option>
            <option value="gothic">Gothic (double line)</option>
          </select>
          {!engraveFontHasLowercase(profile.font) && (
            <span className="bfs-dim" data-testid="eng-caps-note" title="The built-in single-line fonts have capitals only">
              capitals only
            </span>
          )}
        </label>
        <label>
          Output{' '}
          <select
            data-testid="eng-output"
            title="TEXT is drawn by the machine's own SHX font, whose widths can differ slightly from the preview; exploded lines are exactly what you see"
            value={profile.output} onChange={(e) => setProfile({ output: e.target.value as EngraveProfile['output'] })}>
            <option value="text">TEXT (SHX single-line font)</option>
            <option value="polylines">Exploded lines (no TEXT, exact margins)</option>
          </select>
        </label>
        <label title="Replaces existing text on this layer inside the part and strokes created there by Engrave Name. Unmarked strokes are kept.">
          <input type="checkbox" data-testid="eng-replace" checked={profile.replaceExisting} onChange={(e) => setProfile({ replaceExisting: e.target.checked })} /> Replace old engraving
        </label>
        <label title="Comma-separated reference layers to exclude from part detection in every file. Their geometry stays in the drawing.">
          Frame layers{' '}
          <DraftInput
            type="text"
            className="eng-w-md"
            data-testid="eng-frame-layers"
            placeholder="none"
            value={profile.frameLayers}
            onCommit={(v) => setProfile({ frameLayers: v })}
          />
        </label>
      </div>
      <div className="eng-row">
        <label>
          Height (mm){' '}
          <DraftInput type="number" className="eng-w-sm" min={0.1} step={0.5} data-testid="eng-height" value={profile.textHeightMm} onCommit={(v) => Number.isFinite(num(v)) && setProfile({ textHeightMm: num(v) })} />
        </label>
        <label title="Shrink down to this height when the text does not fit">
          Min height{' '}
          <DraftInput type="number" className="eng-w-sm" min={0.1} step={0.5} data-testid="eng-minheight" value={profile.minTextHeightMm} onCommit={(v) => Number.isFinite(num(v)) && setProfile({ minTextHeightMm: num(v) })} />
        </label>
        <label title="0 = only limited by the part">
          Max width{' '}
          <DraftInput type="number" className="eng-w-sm" min={0} step={1} data-testid="eng-maxwidth" value={profile.maxWidthMm} onCommit={(v) => Number.isFinite(num(v)) && setProfile({ maxWidthMm: num(v) })} />
        </label>
        <label title="Clearance from the text to every edge and hole">
          Margin{' '}
          <DraftInput type="number" className="eng-w-sm" min={0} step={0.5} data-testid="eng-margin" value={profile.marginMm} onCommit={(v) => Number.isFinite(num(v)) && setProfile({ marginMm: num(v) })} />
        </label>
        <label>
          Rotation{' '}
          <select
            data-testid="eng-rotation"
            value={rotationMode}
            onChange={(e) => {
              const mode = e.target.value as 'auto' | 'fixed';
              setRotationMode(mode);
              setProfile({ rotation: mode === 'auto' ? 'auto' : typeof profile.rotation === 'number' ? profile.rotation : 0 });
            }}
          >
            <option value="auto">Auto (0° / 90° / long edge)</option>
            <option value="fixed">Fixed angle</option>
          </select>
          {rotationMode === 'fixed' && (
            <DraftInput
              type="number"
              className="eng-w-sm"
              step={15}
              aria-label="Rotation angle in degrees"
              data-testid="eng-rotation-deg"
              value={typeof profile.rotation === 'number' ? profile.rotation : 0}
              onCommit={(v) => Number.isFinite(num(v)) && setProfile({ rotation: num(v) })}
            />
          )}
        </label>
        <label>
          Align{' '}
          <select data-testid="eng-align" value={profile.align} onChange={(e) => setProfile({ align: e.target.value as EngraveProfile['align'] })}>
            <option value="center">Center</option>
            <option value="left">Left</option>
            <option value="right">Right</option>
          </select>
        </label>
      </div>
      <div className="eng-row">
        <label className="eng-grow">
          Text template{' '}
          <DraftInput
            ref={templateRef}
            type="text"
            className="eng-template"
            data-testid="eng-template"
            title="Applied to all files on Enter or when you leave the field"
            value={profile.template}
            onFocus={() => setLastFocusedTemplate('template')}
            onCommit={(v) => setProfile({ template: v })}
          />
        </label>
        <label className="eng-grow">
          Sub line template{' '}
          <DraftInput
            ref={subTemplateRef}
            type="text"
            className="eng-template"
            placeholder="empty = no sub line (free text per file in the list)"
            data-testid="eng-subtemplate"
            title="Applied to all files on Enter or when you leave the field"
            value={profile.subTemplate}
            onFocus={() => setLastFocusedTemplate('subTemplate')}
            onCommit={(v) => setProfile({ subTemplate: v })}
          />
        </label>
      </div>
      <div className="eng-row eng-tokens" role="group" aria-label="Insert template token">
        {ENGRAVE_TEMPLATE_TOKENS.filter((t) => t.token !== '{base|upper}' || engraveFontHasLowercase(profile.font)).map((t) => (
          <button key={t.token} type="button" className="bfs-chip" title={t.help} data-testid={`eng-token-${t.token.replace(/[^a-z0-9]+/gi, '')}`} onClick={() => insertToken(t.token)}>
            {t.token}
          </button>
        ))}
        <span className="bfs-dim" data-testid="eng-template-example">
          {templateErrors.length > 0 ? (
            <span className="bfs-err-text">⚠ {templateErrors.join(' · ')}</span>
          ) : (
            <>
              e.g. “{props.drawingFileName}” → <b>{normalizeEngraveText(mainCheck.text, profile.font) || '(empty)'}</b>
              {subCheck.text && (
                <>
                  {' '}
                  / <b>{normalizeEngraveText(subCheck.text, profile.font)}</b>
                </>
              )}
            </>
          )}
        </span>
      </div>
    </div>
  );

  const operation: BatchOperation<EngraveResult> = {
    id: 'engrave',
    title: 'Engrave File Name / Text',
    subtitle: 'Single-line text inside each part on its own layer & pen',
    accept: '.dxf,.dwg',
    acceptLabel: '.DXF / .DWG',
    outputExt: '.dxf',
    defaultSuffix: '_engraved',
    // Only what changes the result re-processes the batch (not the preset name).
    configKey: JSON.stringify({ ...profile, name: '' }),
    outputKey: JSON.stringify([...confirmedLossyIds]),
    // The open drawing is changed in place (Apply to Drawing / Place on Canvas), never written by batch Save.
    saveCustomSources: false,
    onRemoveItems: (ids) => {
      for (const id of ids) {
        docCache.delete(id);
        seqRef.current.delete(id);
      }
    },
    process: async (item) => {
      let seq = seqRef.current.get(item.id);
      if (seq === undefined) {
        // {n} counts batch files only; the open drawing (changed in place) is always 1.
        seq = item.source.kind === 'custom' ? 1 : ++fileRowsRef.current;
        seqRef.current.set(item.id, seq);
      }
      let doc: CadDocument | null = docFor(item);
      if (!doc && item.source.kind === 'file') {
        const parsed = await parseExternalCadFileForNesting(item.source.file as File, props.doc.settings.units);
        if (!parsed.ok) return { error: `Could not read ${item.fileName}: ${parsed.error}` };
        doc = parsed.doc;
        // The planner reports the actual units in use. The loader can also report its earlier inference.
        const warnings = doc.settings.importUnitsNote
          ? parsed.warnings.filter((warning) => !/^units not declared by \$INSUNITS/i.test(warning))
          : parsed.warnings;
        if (parsed.unitAssumed && !doc.settings.importUnitsNote) warnings.push(`The file does not declare units — assumed ${doc.settings.units}.`);
        docCache.set(item.id, { doc, warnings });
      }
      if (!doc) return { error: `Could not read ${item.fileName}.` };
      const cached = docCache.get(item.id);
      const plan = planEngraving(doc, inputFor(item, seq), profile, { date: sessionDate });
      const ctx = { fileName: item.fileName, index: seq, date: sessionDate };
      const warnings = [...(cached?.warnings ?? []), ...plan.warnings];
      return {
        result: {
          plan,
          autoText: normalizeEngraveText(renderEngraveTemplate(profile.template, ctx), profile.font),
          autoSub: normalizeEngraveText(renderEngraveTemplate(profile.subTemplate, ctx), profile.font),
          seq,
          units: doc.settings.units,
        },
        warnings,
      };
    },
    columns: [
      {
        id: 'text',
        header: 'Engrave text',
        title: 'The text that is engraved. Edit it for one file; ↺ goes back to the template.',
        value: (it) => it.result?.autoText ?? '',
        editable: { ariaLabel: 'Engrave text', maxLength: 200 },
      },
      {
        id: 'sub',
        header: 'Sub line (free text)',
        title: 'Optional second line, e.g. material or order number',
        value: (it) => it.result?.autoSub ?? '',
        editable: { ariaLabel: 'Sub line', placeholder: 'free text…', maxLength: 200 },
      },
      {
        id: 'fit',
        header: 'Fit · height',
        title: 'Whether the text fits inside the part, and the engraved cap height',
        value: ({ result }) => {
          if (!result) return '';
          const label = FIT_LABEL[result.plan.status];
          return result.plan.status === 'unsupported-units' ? label : `${label} ${(result.plan.height * unitToMm(result.units)).toFixed(1)}`;
        },
        render: (it) =>
          it.result ? (
            <span className="eng-fit-cell">
              <span className={`eng-fit eng-fit-${it.result.plan.fits ? 'ok' : 'bad'}`} data-testid="eng-fit" data-fit={it.result.plan.status}>
                {FIT_LABEL[it.result.plan.status]}
              </span>
              {it.result.plan.status !== 'unsupported-units' && (
                <> <span className="bfs-dim">{(it.result.plan.height * unitToMm(it.result.units)).toFixed(1)}</span></>
              )}
            </span>
          ) : (
            ''
          ),
      },
    ],
    renderPreview: (item, side, api) => {
      if (item.source.kind === 'custom') drawingApiRef.current = api;
      const doc = docFor(item);
      if (!doc || !item.result) return null;
      return <EngravePreview item={item} side={side} api={api} doc={doc} profile={profile} />;
    },
    renderDetails: (item, api) => {
      const r = item.result;
      if (!r) return null;
      const p = r.plan;
      const toMm = unitToMm(r.units);
      const manual = readManual(item);
      const isDrawing = item.source.kind === 'custom';
      if (isDrawing) drawingApiRef.current = api;
      const lossy = isDrawing ? null : lossyWarning(docCache.get(item.id)?.warnings ?? []);
      const doc = docFor(item);
      const existing = doc ? doc.entities.filter((e) => e.layer.toUpperCase() === profile.layer.toUpperCase()).length : 0;
      const blockPlacement = placementBlocked(p);
      const unknownUnits = p.status === 'unsupported-units';
      const replacementNote = p.outer ? 'Apply replaces the engraving inside this part.' : p.removeIds.length > 0
        ? 'Apply replaces the engraving added by this row.' : 'Existing engraving is kept because there is no closed part boundary.';
      return (
        <div className="eng-details" data-testid="eng-details" key={item.id}>
          {unknownUnits ? (
            <div className="bfs-err-text" data-testid="eng-units-blocked">
              Unsupported drawing units. Open a corrected file with verified units to engrave it.
            </div>
          ) : (
            <div className="bfs-dim">
              {FIT_LABEL[p.status]} · height {(p.height * toMm).toFixed(1)} mm · rotation {Number(p.rotationDeg.toFixed(1))}° · clearance{' '}
              {p.clearance === Infinity ? '—' : p.clearance < 0 ? 'overlaps an edge/hole' : `${(p.clearance * toMm).toFixed(1)} mm`} · layer <b>{profile.layer}</b> pen <b>{profile.aci}</b>
              {p.holeCount > 0 ? ` · ${p.holeCount} hole(s) avoided` : ''}
            </div>
          )}
          {(p.status === 'layer-conflict' || p.marksConfirmed) && p.conflictIds.length > 0 && (
            <div className={p.marksConfirmed ? 'bfs-dim' : 'bfs-err-text'} data-testid="eng-marks">
              {p.marksConfirmed
                ? `✓ ${p.conflictIds.length} closed shape(s) on layer ${profile.layer} kept as marks. `
                : `${p.conflictIds.length} closed shape(s) on layer ${profile.layer} (red in Before). `}
              {p.marksConfirmed ? (
                <button type="button" className="mini-btn" data-testid="eng-marks-undo" onClick={() => api.setFields({ [MARKS_OK_KEY]: '' })}>
                  Undo confirmation
                </button>
              ) : p.conflictConfirmable ? (
                <>
                <button
                  type="button"
                  className="mini-btn"
                  data-testid="eng-marks-ok"
                  title="Only if they are marking dots, logos or old engraving — cut holes must not share the engraving layer."
                  onClick={() => api.setFields({ [MARKS_OK_KEY]: JSON.stringify({ layer: profile.layer, ids: p.conflictIds }) })}
                >
                  These are marks, not cuts — keep them and engrave
                </button>
                <span className="bfs-dim"> (this file only — every file's shapes are checked on their own)</span>
                </>
              ) : (
                <span>They include the part outline, a shape outside the part or a block — pick another engraving layer.</span>
              )}
            </div>
          )}
          {(p.frameLayer || item.fields?.[FRAME_OK_KEY]) && (
            <div className={p.frameLayer ? 'bfs-err-text' : 'bfs-dim'} data-testid="eng-frame">
              {p.frameLayer
                ? p.outerFrame
                  ? 'The highlighted outer contour looks like a drawing frame. Which contour should be used? '
                  : `The text only fits inside a closed shape on layer ${p.frameLayer} — large, or around the part's holes, so it is treated as a cut-out. `
                : readMarks(item, FRAME_OK_KEY)?.keepOuter
                  ? '✓ The outer contour is used as the part boundary. '
                  : `✓ The closed shape on layer ${readMarks(item, FRAME_OK_KEY)?.layer ?? '?'} is treated as a reference frame (this shape only). `}
              {p.frameLayer ? (
                <>
                  <button
                    type="button"
                    className="mini-btn"
                    data-testid="eng-frame-ok"
                    title="Only if that shape is a drawing/reference frame — if it is a cut-out, the engraving would land on scrap."
                    onClick={() => api.setFields({
                      [FRAME_OK_KEY]: JSON.stringify({ layer: p.frameLayer, ids: p.frameIds, signature: p.frameSignature }),
                      ...(p.outerFrame ? { [MANUAL_KEY]: undefined } : {}),
                    })}
                  >
                    {p.outerFrame ? 'Only a frame — find part inside' : 'Only a frame — engrave inside'}
                  </button>{' '}
                  {p.outerFrame && (
                    <button
                      type="button"
                      className="mini-btn"
                      data-testid="eng-frame-keep-outer"
                      onClick={() => api.setFields({
                        [FRAME_OK_KEY]: JSON.stringify({ layer: p.frameLayer, ids: p.frameIds, signature: p.frameSignature, keepOuter: true }),
                      })}
                    >
                      Use outer contour
                    </button>
                  )}{' '}
                  {p.frameLayer !== '0' && <button
                    type="button"
                    className="mini-btn"
                    data-testid="eng-frame-ok-all"
                    title="Adds the layer to “Frame layers” in the settings: its closed shapes are reference frames in every file"
                    onClick={() => {
                      setProfile((current) => ({ frameLayers: [current.frameLayers, p.frameLayer].filter(Boolean).join(', ') }));
                      props.onLog?.(`ENGRAVETEXT: Layer ${p.frameLayer} treated as reference frames in all files (Settings → Frame layers).`);
                    }}
                  >
                    …in all files
                  </button>}
                </>
              ) : (
                <button type="button" className="mini-btn" data-testid="eng-frame-undo" onClick={() => api.setFields({ [FRAME_OK_KEY]: '' })}>
                  Undo confirmation
                </button>
              )}
            </div>
          )}
          {!isDrawing && blockReason(item) && (
            <div className="bfs-err-text" data-testid="eng-blocked">
              Not included in Save until fixed: {blockReason(item)}.
            </div>
          )}
          {isDrawing && props.drawingActive === false && (
            <div className="bfs-err-text" data-testid="eng-other-tab">
              Another drawing tab is active now — close the studio and switch back to “{item.fileName}” to change it in place.
            </div>
          )}
          {isDrawing && !unknownUnits && (
            <div className="bfs-dim" data-testid="eng-inplace-note">
              Open drawing: changed in place with “Apply to Drawing” or “Place on Canvas” (one Undo step) — not part of the batch Save.
            </div>
          )}
          {isDrawing && !profile.replaceExisting && liveOwnIds().length > 0 && (
            <div className="bfs-dim" data-testid="eng-done">
              ✓ Engraved in this drawing (Ctrl+Z undoes it). To move it, turn on “Replace old engraving” and place it again — with Replace off
              another Apply would add a second copy.
            </div>
          )}
          {isDrawing && existing > 0 && (profile.replaceExisting || liveOwnIds().length === 0) && (
            <div className="bfs-dim" data-testid="eng-already">
              ✓ The drawing already has {existing} object(s) on layer {profile.layer} (shown in Before).{' '}
              {profile.replaceExisting ? replacementNote : 'Apply adds another engraving (Replace old engraving is off).'}
            </div>
          )}
          {lossy && (
            <div className="bfs-err-text eng-lossy" data-testid="eng-lossy">
              {lossy} — those objects cannot be written back and would be MISSING from the saved file.{' '}
              {item.fields?.[LOSSY_OK_KEY] || confirmedLossyIds.has(item.id) ? (
                <span>Confirmed: Save will omit these unreadable objects.</span>
              ) : (
                <>
                  <button type="button" className="mini-btn" data-testid="eng-lossy-ok" onClick={() => api.setFields({ [LOSSY_OK_KEY]: '1' })}>
                    Save anyway without them
                  </button>{' '}
                  <button
                    type="button"
                    className="mini-btn"
                    data-testid="eng-lossy-ok-all"
                    title="Confirm saving without unreadable objects for the files already checked"
                    onClick={() => {
                      const ids = [...docCache].filter(([, entry]) => lossyWarning(entry.warnings)).map(([id]) => id);
                      setConfirmedLossyIds((previous) => new Set([...previous, ...ids]));
                    }}
                  >
                    …for all such files
                  </button>
                </>
              )}
            </div>
          )}
          <div className="eng-detail-actions">
            {!blockPlacement && <span className="bfs-dim">Drag the text in “After” or enter its centre.</span>}
            <button
              type="button"
              className="mini-btn"
              data-testid="eng-rotate"
              disabled={blockPlacement}
              onClick={() => {
                let r2 = p.rotationDeg + 90;
                while (r2 > 180) r2 -= 360;
                api.setFields(manualField({ x: p.center.x, y: p.center.y, r: r2 }));
              }}
            >
              Rotate 90°
            </button>
            <button type="button" className="mini-btn" data-testid="eng-auto" disabled={!manual || blockPlacement} onClick={() => api.setFields({ [MANUAL_KEY]: undefined })}>
              Auto place
            </button>
            {/* Exact spot for any file (e.g. measured from a corner or hole): text centre in drawing units. */}
            <span className="eng-xy" title="Exact text centre in drawing coordinates — type a value and press Enter">
              X{' '}
              <DraftInput
                className="bfs-edit eng-xy-input"
                data-testid="eng-x"
                aria-label="Text centre X"
                inputMode="decimal"
                disabled={blockPlacement}
                value={Number(p.center.x.toFixed(3))}
                onCommit={(v) => {
                  if (!v.trim()) return; // a cleared field keeps the position (never jumps to 0)
                  const x = Number(v.replace(',', '.'));
                  if (Number.isFinite(x)) api.setFields(manualField({ x, y: p.center.y, r: p.rotationDeg }));
                }}
              />{' '}
              Y{' '}
              <DraftInput
                className="bfs-edit eng-xy-input"
                data-testid="eng-y"
                aria-label="Text centre Y"
                inputMode="decimal"
                disabled={blockPlacement}
                value={Number(p.center.y.toFixed(3))}
                onCommit={(v) => {
                  if (!v.trim()) return;
                  const y = Number(v.replace(',', '.'));
                  if (Number.isFinite(y)) api.setFields(manualField({ x: p.center.x, y, r: p.rotationDeg }));
                }}
              />
            </span>
            {isDrawing && (
              <button
                type="button"
                className="mini-btn accent"
                data-testid="eng-place-canvas"
                disabled={
                  props.drawingActive === false ||
                  blockPlacement ||
                  (!profile.replaceExisting && liveOwnIds().length > 0)
                }
                title="Hide the studio and click the position on the drawing (ghost preview + object snaps, R = rotate, Esc = cancel). With other files in the list the studio comes back afterwards."
                onClick={() => {
                  takeLastEngravePlacement(); // drop any stale record from an earlier placement
                  awaitingPlaceRef.current = { rotationDeg: p.rotationDeg };
                  props.onStartCanvasPlace(
                    {
                      fileName: item.fileName,
                      text: p.text,
                      subText: p.subText,
                      profile,
                      entityIds: item.source.kind === 'custom' ? (item.source.data as DrawingSourceData).entityIds : undefined,
                      height: p.height,
                      rotationDeg: p.rotationDeg,
                      marksOk: readMarks(item),
                      frameOk: readMarks(item, FRAME_OK_KEY),
                      ownIds: liveOwnIds(),
                    },
                    api.itemCount > 1,
                  );
                }}
              >
                Place on Canvas →
              </button>
            )}
          </div>
          {profile.output === 'text' && p.fits && (
            <div className="bfs-dim" data-testid="eng-shx-note">
              Fit measured with Desk2D’s single-line {profile.font.toUpperCase()} — the file stores TEXT with an SHX font reference. A CAM program that
              draws it with another font can come out wider; choose Output “Exploded lines” for exact geometry.
            </div>
          )}
        </div>
      );
    },
    saveBlocker: blockReason,
    buildOutput: (item) => {
      const doc = docFor(item);
      const r = item.result;
      if (!doc || !r || !r.plan.fits) return null;
      const out = applyEngravePlan(doc, r.plan, profile).doc;
      return { fileName: item.fileName, bytes: new TextEncoder().encode(writeDxf(out)), mimeType: 'application/dxf' };
    },
    reportFields: (item): Record<string, string | number> => {
      const r = item.result;
      if (!r) return {};
      const unsupportedUnits = r.plan.status === 'unsupported-units';
      return {
        engraved: r.plan.text,
        subLine: r.plan.subText,
        fit: FIT_LABEL[r.plan.status],
        heightMm: unsupportedUnits ? '' : Number((r.plan.height * unitToMm(r.units)).toFixed(2)),
        rotationDeg: unsupportedUnits ? '' : Number(r.plan.rotationDeg.toFixed(2)),
        centerX: unsupportedUnits ? '' : Number(r.plan.center.x.toFixed(3)),
        centerY: unsupportedUnits ? '' : Number(r.plan.center.y.toFixed(3)),
        layer: profile.layer,
        pen: profile.aci,
      };
    },
    reportMeta: () => ({ profile }),
    settingsPanel: <PresetRevision.Provider value={presetRevision}>{settingsPanel}</PresetRevision.Provider>,
    applyToDrawing: {
      label: 'Apply to Drawing',
      // With Replace off, a second Apply would add a duplicate engraving next to the one just made.
      canApply: (item) =>
        item.source.kind === 'custom' &&
        props.drawingActive !== false &&
        Boolean(item.result?.plan.fits) &&
        (profile.replaceExisting || liveOwnIds().length === 0),
      // The row re-checks the live drawing after Apply (Replace on replaces, Replace off disables a duplicate).
      oneShot: false,
      apply: (item) => {
        const seq = item.result?.seq ?? 1;
        const input = inputFor(item, seq);
        // Check against the live drawing and the current settings first: a row result can lag a just-typed setting.
        const now = planEngraving(liveDocRef.current, input, profile, { date: sessionDate });
        if (!now.fits) {
          props.onLog?.(`ENGRAVETEXT: Not applied — ${now.warnings.join(' ') || 'the text does not fit with the current settings.'}`);
          drawingApiRef.current?.setFields({ [REV_KEY]: String(++revRef.current) }, { quiet: true });
          return false; // nothing applied: the studio stays open with the reason in the log
        }
        awaitingApplyRef.current = true;
        props.onApplyDoc(
          (live) => {
            const plan = planEngraving(live, input, profile, { date: sessionDate });
            // The drawing may have changed since the row was shown: never write a plan that no longer fits.
            if (!plan.fits) {
              awaitingApplyRef.current = false;
              return live;
            }
            return applyEngravePlan(live, plan, profile).doc;
          },
          `ENGRAVETEXT: Engraved "${now.text}" on layer ${profile.layer} (pen ${profile.aci}). Ctrl+Z undoes it.`,
        );
        // The studio closes itself when only the open drawing is listed (the result is shown on the canvas).
        return true;
      },
    },
  };

  return (
    <BatchFileStudio
      hidden={props.hidden}
      operation={operation}
      initialSources={initialSources}
      onClose={props.onClose}
      onDownload={props.onDownload}
      onLog={props.onLog}
    />
  );
}

function unitToMm(u: CadDocument['settings']['units']): number {
  return u === 'cm' ? 10 : u === 'm' ? 1000 : u === 'in' ? 25.4 : u === 'ft' ? 304.8 : 1;
}
