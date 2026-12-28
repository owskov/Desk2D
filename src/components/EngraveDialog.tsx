import { withoutSurfaceMarks } from '@core/cutAnnotations';
import { usePanelState } from './panelUndo';
/**
 * ENGRAVETEXT — "Engrave File Name" operation on top of the shared BatchFileStudio.
 * The open drawing is always the first row; files / folders can be added for a batch of 100+ DXF files.
 * Engine: `src/libs/cam/engraveText.ts`. Canvas placement: `ENGRAVEPLACE` in `src/engine/engraveCommands.ts`.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { Point2D } from '@geom/index';
import { entityToPrimitives, isEntityVisible, type CadDocument } from '@core/index';
import { writeDxf } from '@dxf/index';
import {
  applyEngravePlan,
  DEFAULT_ENGRAVE_PROFILE,
  ENGRAVE_TEMPLATE_TOKENS,
  engraveColour,
  engravePen,
  engraveFontHasLowercase,
  normalizeEngraveText,
  planEngraving,
  engravingOutlines,
  type SignList,
  resolveEngraveProfileTexts,
  sanitizeEngraveProfile,
  textEntityStrokes,
  type EngraveExtraTextPosition,
  type EngraveFileInput,
  type EngraveFrameConfirmation,
  type EngraveNameRule,
  type EngravePlacement,
  type EngravePlan,
  type EngraveProfile,
  engraveViewDoc,
} from '@cam/engraveText';
import { BatchFileStudio, type BatchItemApi, type BatchOperation, type BatchPreviewViewport } from './batch/BatchFileStudio';
import { batchItemOutputName, type BatchItem, type BatchSource } from '../libs/batch/batchModel';
import { appendEngraveToDocument } from '../libs/batch/batchApply';
import { trFmt } from '@core/i18n';
import { parseExternalCadFileForNesting } from './nestingFileLoader';
import type { EngravePlacePayload } from '../engine/engraveCommands';
import { takeLastEngravePlacement } from '../engine/engraveCommands';
import { useUiI18n } from './UiLanguageContext';
import {
  SIGN_EXAMPLE, SIGN_LIST, SIGN_ONE, SIGN_HINT, SIGN_COUNT, SIGN_MISSING, SIGN_HEIGHT, SIGN_MAX, SIGN_BAD, SIGN_UP, SIGN_DOWN,
  ADDS_ANOTHER, APPLY_TO_DRAWING, CLICK_TO_PLACE, COL_FIT, COL_FIT_TITLE, COL_SUB, COL_SUB_ARIA, COL_SUB_PLACEHOLDER, COL_SUB_TITLE,
  COL_TEXT, COL_TEXT_TITLE, ENGRAVE_PLACEMENTS, ENGRAVE_SUBTITLE, ENGRAVE_TITLE, EXAMPLE_EXTRA_ERROR, EXAMPLE_SUB_ERROR,
  EXAMPLE_TEXT_ERROR, FRAME_ENGRAVE_INSIDE, FRAME_FIND_INSIDE, FRAME_INNER_NOTE, FRAME_OUTER_QUESTION, FRAME_OUTER_USED,
  FRAME_SHAPE_USED, HEIGHT_SHRUNK, KEEPS_EXISTING, PEN_FROM_LAYER, PEN_FROM_LAYER_TITLE, SAVED_AS_TEXT, LOAD_PRESET, MAX_RULES, NO_PRESETS, OUTSIDE_PART, OVERLAPS_EDGE, PREVIEW_AFTER,
  PREVIEW_BEFORE, PREVIEW_CLICK, PREVIEW_CLICK_DRAG, REPLACES_IN_PART, REPLACES_ROW, RULE_COUNT, RULE_DELIMITER,
  RULE_DIRECTION, RULE_DOWN, RULE_FIND, RULE_OCCURRENCE, RULE_REMOVE, RULE_REPLACE, RULE_REPLACE_WITH, RULE_TRIM_LEFT,
  RULE_TRIM_RIGHT, RULE_TYPE, RULE_UP, engraveAlreadyHasText, engraveBlockReasonText, engraveFitLabel, engraveHolesAvoidedText, engravePlaceAtLabel,
  engravePlacementLabel, engraveReadError, engraveFramesKeptText, engraveSavedAsLinesText, engraveTemplateError, engraveText, engraveWarning, unitsAssumedWarning,
} from '../libs/cam/engraveStudioText';
import { NumberInput } from './NumberInput';

export interface EngraveResult {
  plan: EngravePlan;
  outlines: Point2D[][];
  autoText: string;
  autoSub: string;
  seq: number;
  units: CadDocument['settings']['units'];
}

interface DrawingSourceData {
  doc: CadDocument;
  entityIds?: string[];
}

export interface EngravePreferences {
  profile: Pick<EngraveProfile, 'font' | 'placement' | 'textHeightMm' | 'rotation' | 'output'>;
  height?: string;
  manual?: string;
  signHeight?: number;
}

export interface EngraveDialogProps {
  preferences?: EngravePreferences;
  remember?: (settings: EngravePreferences) => void;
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

/** Rows that cannot be placed until the text / template / layer is fixed (moving them would not help). */
const BLOCKED_STATUSES: ReadonlySet<EngravePlan['status']> = new Set(['empty', 'layer-conflict', 'unsupported', 'unsupported-units', 'template-error']);

function placementBlocked(plan: EngravePlan): boolean {
  return BLOCKED_STATUSES.has(plan.status) || plan.outerFrame === true || plan.onlyFrames === true;
}

/** Internal per-file field (not searchable, see BatchItem.fields) holding a manual placement. */
const MANUAL_KEY = '_manual';
/** Internal per-file field holding an optional per-file preferred cap height in mm. */
const HEIGHT_KEY = '_height';
/** Internal per-file field: the user confirmed saving a file whose reader skipped objects. */
const LOSSY_OK_KEY = '_lossyOk';
/** Row confirmation: the closed shapes on the engraving layer are marks / old engraving, not cuts. */
const MARKS_OK_KEY = '_marksOk';
/** Row confirmation: large closed shapes on this layer are only reference frames. */
const FRAME_OK_KEY = '_frameOk';
/** Internal per-file field bumped to re-plan the open-drawing row when the live drawing changed. */
const REV_KEY = '_rev';

function readSigns(item: BatchItem<EngraveResult>): SignList | undefined {
  return item.fields._signs ? JSON.parse(item.fields._signs) : undefined;
}

function blankSigns(count: number, heightMm?: number): SignList {
  return { texts: Array(count).fill(''), order: Array.from({ length: count }, (_, i) => i), heightMm };
}

function pastedSigns(list: SignList, text: string) {
  // A spreadsheet copies a final record separator. Keep all other empty cells in their original positions.
  const texts = text.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n');
  return { _signs: JSON.stringify(texts.length !== list.order.length
    ? { ...list, rejectedCount: texts.length }
    : { ...list, texts, rejectedCount: undefined }) };
}

/** Reader warnings meaning the saved file would lack objects of the original. */
function lossyWarning(warnings: readonly string[]): string | null {
  return warnings.find((w) => /skipped|recovered with|could not be read/i.test(w)) ?? null;
}

interface ManualField {
  x: number;
  y: number;
  r: number;
  /** Main-line height in drawing units at the time of a canvas move (expires if global Height or per-file H changes). */
  h?: number;
  /** Global `profile.textHeightMm` when `h` was recorded. */
  baseH?: number;
}
function readManual(item: BatchItem<EngraveResult>): ManualField | null {
  const raw = item.fields?.[MANUAL_KEY];
  if (!raw) return null;
  try {
    const m = JSON.parse(raw) as ManualField;
    if (!(Number.isFinite(m.x) && Number.isFinite(m.y) && Number.isFinite(m.r))) return null;
    return {
      x: m.x,
      y: m.y,
      r: m.r,
      h: typeof m.h === 'number' && Number.isFinite(m.h) && m.h > 0 ? m.h : undefined,
      baseH: typeof m.baseH === 'number' && Number.isFinite(m.baseH) && m.baseH > 0 ? m.baseH : undefined,
    };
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

function readHeightOverride(item: BatchItem<EngraveResult>): number | undefined {
  const raw = item.fields?.[HEIGHT_KEY];
  if (!raw) return undefined;
  const v = Number(raw);
  return Number.isFinite(v) && v > 0 ? v : undefined;
}

/** A height in mm as the studio shows it (one decimal, as in the Fit column). */
const fmtMm = (v: number): string => String(Number(v.toFixed(1)));

function manualField(m: ManualField): Record<string, string> {
  const r4 = (v: number) => Number(v.toPrecision(12)); // exact enough that a spot checked on canvas re-checks the same
  return {
    [MANUAL_KEY]: JSON.stringify({
      x: r4(m.x),
      y: r4(m.y),
      r: m.r,
      ...(m.h ? { h: r4(m.h) } : {}),
      ...(m.baseH ? { baseH: r4(m.baseH) } : {}),
    }),
  };
}


const PLACEMENT_GRID: readonly Exclude<EngravePlacement, 'auto'>[] = [
  'top-left',
  'top-center',
  'top-right',
  'middle-left',
  'center',
  'middle-right',
  'bottom-left',
  'bottom-center',
  'bottom-right',
];

function pointInPolygon(p: Point2D, poly: readonly Point2D[]): boolean {
  if (poly.length < 3) return false;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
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

function engravePreviewBounds(doc: CadDocument, profile: EngraveProfile, plan: EngravePlan) {
  const shownDoc = engraveViewDoc(doc, profile.layer);
  const bounds = docShape(shownDoc, []);
  let { minX, minY, maxX, maxY } = bounds;
  for (const p of plan.box) {
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y);
    maxY = Math.max(maxY, p.y);
  }
  const span = Math.max(maxX - minX, maxY - minY, 1e-6);
  const pad = span * 0.06;
  return {
    shownDoc,
    x0: minX - pad,
    y0: minY - pad,
    baseW: maxX - minX + 2 * pad,
    baseH: maxY - minY + 2 * pad,
    cx0: (minX + maxX) / 2,
    cy0: (minY + maxY) / 2,
    span,
  };
}

const EngravePreview: React.FC<{
  item: BatchItem<EngraveResult>;
  side: 'before' | 'after';
  api: BatchItemApi;
  doc: CadDocument;
  profile: EngraveProfile;
  viewport?: BatchPreviewViewport;
  active: number;
  selectSign: (index: number) => void;
}> = ({ item, side, api, doc, profile, viewport, active, selectSign }) => {
  const { lang } = useUiI18n();
  const res = item.result!;
  const plan = res.plan;
  // "After" shows the file as saved: the engraving layer turned on, old engraving replaced.
  const b = engravePreviewBounds(doc, profile, plan);
  const shownDoc = b.shownDoc;
  const shape =
    side === 'after' ? docShape(shownDoc, profile.replaceExisting ? plan.removeIds : []) : docShape(doc, []);
  const svgRef = useRef<SVGSVGElement>(null);
  const [drag, setDrag] = useState<{
    start: Point2D;
    cur: Point2D;
    sx: number;
    sy: number;
    moved: boolean;
    grabbedText: boolean;
  } | null>(null);
  useEffect(() => {
    setDrag(null);
  }, [item.id]);
  let viewX = b.x0;
  let viewY = -(b.y0 + b.baseH);
  let viewW = b.baseW;
  let viewH = b.baseH;
  if (viewport && Number.isFinite(viewport.aspect) && viewport.aspect > 0.05) {
    const z = Math.max(1, Math.min(50, viewport.zoom));
    const aspect = viewport.aspect;
    const fitW = Math.max(b.baseW, b.baseH * aspect);
    const fitH = fitW / aspect;
    viewW = fitW / z;
    viewH = fitH / z;
    const cx = b.cx0 + viewport.panX * b.baseW;
    const cy = b.cy0 + viewport.panY * b.baseH;
    viewX = cx - viewW / 2;
    viewY = -(cy + viewH / 2);
  }
  const vb = `${viewX} ${viewY} ${viewW} ${viewH}`;
  const sw = Math.min(viewW, viewH) / 400;
  const toWorld = (e: React.PointerEvent): Point2D | null => {
    const svg = svgRef.current;
    const ctm = svg?.getScreenCTM();
    if (!svg || !ctm) return null;
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(ctm.inverse());
    return { x: p.x, y: -p.y };
  };
  const pen = engraveColour(doc, profile).color;
  const list = readSigns(item);
  const interactive = !list && !placementBlocked(plan);
  const canDrag = side === 'after' && interactive;
  const dx =
    canDrag && drag?.moved
      ? drag.grabbedText
        ? drag.cur.x - drag.start.x
        : drag.cur.x - plan.center.x
      : 0;
  const dy =
    canDrag && drag?.moved
      ? drag.grabbedText
        ? drag.cur.y - drag.start.y
        : drag.cur.y - plan.center.y
      : 0;
  const boxPts = plan.box.map((p) => `${(p.x + dx).toFixed(3)},${(p.y + dy).toFixed(3)}`).join(' ');
  return (
    <svg
      ref={svgRef}
      viewBox={vb}
      preserveAspectRatio="xMidYMid meet"
      role="img"
      aria-label={engraveText(side === 'before' ? PREVIEW_BEFORE : PREVIEW_AFTER, lang, { file: item.fileName })}
      data-testid={`eng-preview-${side}`}
      style={{
        cursor: interactive ? (canDrag && drag?.moved ? 'grabbing' : 'crosshair') : undefined,
        touchAction: 'none',
      }}
      onPointerDown={(e) => {
        if (!interactive || e.button !== 0 || e.shiftKey) return;
        const w = toWorld(e);
        if (!w) return;
        try {
          (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
        } catch {
          /* synthetic pointer events may not have an active pointer id */
        }
        const grabbedText = side === 'after' && pointInPolygon(w, plan.box);
        setDrag({ start: w, cur: w, sx: e.clientX, sy: e.clientY, moved: false, grabbedText });
      }}
      onPointerMove={(e) => {
        if (!drag) return;
        const w = toWorld(e);
        if (!w) return;
        const moved = drag.moved || Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) >= 3;
        setDrag({ ...drag, cur: w, moved });
      }}
      onPointerUp={(e) => {
        if (!drag) return;
        const w = toWorld(e) ?? drag.cur;
        const wasMoved = drag.moved;
        const grabbedText = drag.grabbedText;
        const start = drag.start;
        setDrag(null);
        if (side === 'before') {
          // Click on Before (or left side of Slider) places the engraving at the clicked spot.
          if (Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) <= 6) {
            api.setFields(manualField({ x: w.x, y: w.y, r: plan.rotationDeg }));
          }
          return;
        }
        const c = !wasMoved
          ? w
          : grabbedText
            ? { x: plan.center.x + (w.x - start.x), y: plan.center.y + (w.y - start.y) }
            : w;
        // No height is stored: a moved row starts from the current Height setting and only shrinks where it must.
        api.setFields(manualField({ x: c.x, y: c.y, r: plan.rotationDeg }));
      }}
      onPointerCancel={() => setDrag(null)}
      onLostPointerCapture={() => setDrag(null)}
    >
      {interactive && (
        <title>
          {side === 'after'
            ? engraveText(PREVIEW_CLICK_DRAG, lang)
            : engraveText(PREVIEW_CLICK, lang)}
        </title>
      )}
      <g transform="scale(1,-1)">
        <path d={shape.d} fill="none" stroke="var(--text-main, #e6edf3)" strokeWidth={1} vectorEffect="non-scaling-stroke" data-testid="eng-preview-geometry" />
        {side === 'before' && !plan.marksConfirmed && plan.conflictIds.length > 0 && (
          <path d={docShape(shownDoc, [], plan.conflictIds).d} fill="none" stroke="#ef4444" strokeWidth={2} vectorEffect="non-scaling-stroke" data-testid="eng-preview-conflict" />
        )}
        {side === 'before' && plan.framePolygon && (
          <path d={`${strokesPath([plan.framePolygon])}Z`} fill="none" stroke="var(--amber)" strokeWidth={2} vectorEffect="non-scaling-stroke" data-testid="eng-preview-frame" />
        )}
        {side === 'after' && plan.strokes.length > 0 && (
          <>
            {!list && <polygon points={boxPts} fill="none" stroke={plan.fits ? '#22c55e' : '#ef4444'} strokeWidth={sw * 0.8} strokeDasharray={`${sw * 4} ${sw * 3}`} />}
            <path d={strokesPath(plan.strokes, dx, dy)} fill="none" stroke={pen} strokeWidth={1.35} vectorEffect="non-scaling-stroke" strokeLinecap="round" strokeLinejoin="round" data-testid="eng-preview-text" />
          </>
        )}
      </g>
      {res.outlines.length > 1 && (list?.order ?? res.outlines.map((_, i) => i)).map((idx, i) => {
        const ring = res.outlines[idx];
        if (!ring?.length) return null;
        let x = Infinity, y = Infinity;
        for (const q of ring) { x = Math.min(x, q.x); y = Math.min(y, -q.y); }
        const radius = Math.min(viewH / 13, viewW / 26);
        const color = list && active === i ? 'var(--accent)' : 'var(--text-muted)';
        return (
          <g key={idx} data-testid={`eng-part-${i + 1}`} style={{ cursor: list ? 'pointer' : undefined }}
            onClick={list ? () => selectSign(i) : undefined}>
            <polygon points={ring.map(q => `${q.x},${-q.y}`).join(' ')}
              fill={color} fillOpacity={list && active === i ? 0.18 : 0}
              stroke={list && active === i ? color : 'none'} strokeWidth={2} vectorEffect="non-scaling-stroke" />
            <circle cx={x + radius / 2} cy={y + radius / 2} r={radius} fill="var(--bg-panel)" stroke={color} strokeWidth={radius / 7} />
            <text x={x + radius / 2} y={y + radius / 2} textAnchor="middle" dominantBaseline="central"
              fontWeight="bold" fontSize={radius * 1.35} fill="var(--text-main)">{i + 1}</text>
          </g>
        );
      })}
    </svg>
  );
};

const PresetRevision = React.createContext(0);

/**
 * Settings input that commits on blur / Enter (or after an optional `debounceMs` pause) instead of on every
 * keystroke, so typing "10" never passes through an intermediate "1" while text rules still update live.
 * `type="number"` renders NumberInput, so "12,5" and "12.5" commit 12.5 in every UI language.
 */
const DraftInput = React.forwardRef<
  HTMLInputElement,
  { value: string | number; onCommit: (v: string) => void; debounceMs?: number } & Omit<
    React.InputHTMLAttributes<HTMLInputElement>,
    'value' | 'onChange'
  >
>(function DraftInput({ value, onCommit, debounceMs, onBlur, onKeyDown, ...rest }, ref) {
  const revision = React.useContext(PresetRevision);
  const [edit, setEdit] = useState<{ text: string; value: string | number; revision: number } | null>(null);
  // Mirrors `edit` at once: NumberInput reports a finished "12," just before its blur / Enter handler runs.
  const editRef = useRef(edit);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onCommitRef = useRef(onCommit);
  onCommitRef.current = onCommit;
  useEffect(
    () => () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    },
    [],
  );
  useEffect(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, [revision]);
  const isNumber = rest.type === 'number';
  const current = (e: typeof edit) => (e?.revision === revision && e.value === value ? e.text : null);
  const draft = current(edit);
  const setBoth = (next: typeof edit) => {
    editRef.current = next;
    setEdit(next);
  };
  const commit = (textOverride?: string) => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const nextText = textOverride ?? current(editRef.current);
    if (nextText === null) return;
    if (nextText !== String(value)) onCommitRef.current(nextText);
    setBoth(null);
  };
  const change = (nextText: string) => {
    setBoth({ text: nextText, value, revision });
    if (timerRef.current) clearTimeout(timerRef.current);
    if (debounceMs && debounceMs > 0) {
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        // Keep an empty/incomplete numeric draft in the field while the user pauses mid-edit; blur/Enter reverts it.
        if (isNumber && (nextText.trim() === '' || !Number.isFinite(Number(nextText)))) return;
        if (nextText !== String(value)) onCommitRef.current(nextText);
        setBoth(null);
      }, debounceMs);
    }
  };
  const handleBlur = (e: React.FocusEvent<HTMLInputElement>) => {
    commit();
    onBlur?.(e);
  };
  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') commit();
    onKeyDown?.(e);
  };
  if (isNumber) {
    const { type: _type, min, max, step, ...others } = rest;
    return (
      <NumberInput
        {...others}
        // A loaded preset replaces a focused draft at once (NumberInput otherwise keeps the text being typed).
        key={revision}
        ref={ref}
        min={min}
        max={max}
        step={step}
        value={draft ?? String(value)}
        onChange={(e) => change(e.target.value)}
        onDraftChange={change}
        onBlur={handleBlur}
        onKeyDown={handleKeyDown}
      />
    );
  }
  return (
    <input
      {...rest}
      ref={ref}
      value={draft ?? String(value)}
      onChange={(e) => change(e.target.value)}
      onBlur={handleBlur}
      onKeyDown={handleKeyDown}
    />
  );
});

export function EngraveDialog(props: EngraveDialogProps): React.ReactElement {
  const { tr, lang } = useUiI18n();
  const et = (k: string, vars?: Record<string, string | number>) => engraveText(k, lang, vars);
  const signProblem = (list: SignList, plan: EngravePlan, count: number) => {
    const mismatch = list.rejectedCount ?? (list.order.length !== count ? list.order.length : undefined);
    if (mismatch !== undefined) return et(SIGN_COUNT, { n: mismatch, count });
    const missing = list.texts.flatMap((v, i) => !v.trim() ? [i + 1] : []);
    if (missing.length) return et(SIGN_MISSING, { parts: missing.join(', ') });
    const bad = plan.signs?.flatMap((p, i) => p.text && !p.fits ? [i + 1] : []) ?? [];
    return bad.length ? et(SIGN_BAD, { parts: bad.join(', ') }) : '';
  };
  const [profile, setProfileState] = usePanelState<EngraveProfile>(() => sanitizeEngraveProfile({
    ...loadJson(PROFILE_KEY, DEFAULT_ENGRAVE_PROFILE), ...props.preferences?.profile,
  }));
  const [showList, setShowList] = useState(false);
  const [activeSign, setActiveSign] = useState(0);
  const signInputs = useRef<(HTMLInputElement | null)[]>([]);
  const selectSign = (index: number) => {
    setActiveSign(index);
    signInputs.current[index]?.focus();
    signInputs.current[index]?.select();
  };
  const lastPrefs = useRef(props.preferences);
  const remember = (item?: BatchItem<EngraveResult>) => {
    const { font, placement, textHeightMm, rotation, output } = profile;
    const prefs = { ...lastPrefs.current, profile: { font, placement, textHeightMm, rotation, output } };
    if (item?.source.kind === 'custom') {
      prefs.height = item.fields[HEIGHT_KEY];
      prefs.manual = item.fields[MANUAL_KEY];
      if (item.fields._signs) prefs.signHeight = readSigns(item)?.heightMm;
    }
    lastPrefs.current = prefs;
    props.remember?.(prefs);
  };
  useEffect(() => { remember(); }, [profile]);
  const [presetRevision, setPresetRevision] = useState(0);
  const [presets, setPresets] = useState<EngraveProfile[]>(() => {
    const raw = loadJson<unknown[]>(PRESETS_KEY, []);
    return Array.isArray(raw) ? raw.map(sanitizeEngraveProfile) : [];
  });
  const [rotationMode, setRotationMode] = usePanelState<'auto' | 'fixed'>(profile.rotation === 'auto' ? 'auto' : 'fixed');
  const sessionDate = useRef(new Date()).current;
  /** Sequence numbers for `{n}`: files are numbered 1, 2, 3 … in the order added; the open drawing is always 1. */
  const seqRef = useRef(new Map<string, number>());
  const templateRef = useRef<HTMLInputElement>(null);
  const subTemplateRef = useRef<HTMLInputElement>(null);
  const fileRowsRef = useRef(0);
  // Parsed batch files live in a module cache while the studio is mounted; drop them when it unmounts.
  useEffect(() => () => docCache.clear(), []);
  const [confirmedLossyIds, setConfirmedLossyIds] = useState<ReadonlySet<string>>(() => new Set());
  const [lastFocusedTemplate, setLastFocusedTemplate] = useState<'template' | 'subTemplate' | 'extraText'>('template');
  const [selectedSample, setSelectedSample] = useState<{ fileName: string; index: number } | null>(null);
  const extraTextRef = useRef<HTMLInputElement>(null);

  const setProfile = (patch: Partial<EngraveProfile> | ((profile: EngraveProfile) => Partial<EngraveProfile>)) => {
    setProfileState((prev) => {
      const next = sanitizeEngraveProfile({ ...prev, ...(typeof patch === 'function' ? patch(prev) : patch) });
      saveJson(PROFILE_KEY, next);
      return next;
    });
  };

  const initialSources = useMemo<BatchSource[]>(() => {
    if (props.doc.entities.length === 0) return [];
    const scope = props.selectionIds && props.selectionIds.length > 0 ? props.selectionIds : undefined;
    const label = scope && scope.length > 0
      ? trFmt('Selection ({v0}) — {v1}', { v0: scope.length, v1: props.drawingFileName }, lang)
      : trFmt('Current drawing — {v0}', { v0: props.drawingFileName }, lang);
    return [
      {
        kind: 'custom',
        label,
        outputName: props.drawingFileName,
        initialFields: {
          ...(props.preferences?.height ? { [HEIGHT_KEY]: props.preferences.height } : {}),
          ...(!scope && props.preferences?.manual ? { [MANUAL_KEY]: props.preferences.manual } : {}),
        },
        data: { doc: props.doc, entityIds: scope } as DrawingSourceData,
      },
    ];
    // The open drawing is captured once when the studio opens; Apply re-plans against the live drawing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Why a row is left out of Save (null = it saves). */
  const blockReason = (item: BatchItem<EngraveResult>): string | null => {
      const st = item.result?.plan.status;
      // Only the file reader's own warnings mean lost objects (never the placement warnings).
      const lossy = item.source.kind === 'custom' ? null : lossyWarning(docCache.get(item.id)?.warnings ?? []);
      if (lossy && item.result && !item.fields?.[LOSSY_OK_KEY] && !confirmedLossyIds.has(item.id)) {
        return engraveBlockReasonText('lossy', lang);
      }
      if (!st || item.result?.plan.fits) return null;
      switch (st) {
        case 'no-contour':
          return engraveBlockReasonText(item.result?.plan.onlyFrames ? 'only-frames' : 'no-contour', lang);
        case 'empty':
          return engraveBlockReasonText('empty', lang);
        case 'unsupported':
          return engraveBlockReasonText('unsupported', lang);
        case 'unsupported-units':
          return engraveBlockReasonText('unsupported-units', lang);
        case 'template-error':
          return engraveBlockReasonText('template-error', lang);
        case 'layer-conflict':
          return engraveBlockReasonText(
            item.result?.plan.conflictConfirmable ? 'layer-conflict-confirmable' : 'layer-conflict',
            lang,
            { layer: profile.layer },
          );
        default:
          if (item.result?.plan.outerFrame) return engraveBlockReasonText('outer-frame', lang);
          return item.result?.plan.frameLayer
            ? engraveBlockReasonText('frame-layer', lang, { layer: item.result.plan.frameLayer })
            : engraveBlockReasonText('does-not-fit', lang);
      }
    };

  const inputFor = (item: BatchItem<EngraveResult>, seq: number): EngraveFileInput => {
    const m = readManual(item);
    const data = item.source.kind === 'custom' ? (item.source.data as DrawingSourceData) : null;
    return {
      fileName: batchItemOutputName(item),
      index: seq,
      signs: readSigns(item),
      textOverride: item.fields?.text,
      subTextOverride: item.fields?.sub,
      heightOverrideMm: readHeightOverride(item),
      manual: m ? { center: { x: m.x, y: m.y }, rotationDeg: m.r, height: m.h, baseHeightMm: m.baseH } : undefined,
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
          Object.assign(
            patch,
            manualField({ x: at.x, y: at.y, r: Number(rotDeg.toFixed(6)), h: committed?.height, baseH: profile.textHeightMm }),
          );
        }
      }
    }
    drawingApiRef.current?.setFields(patch, { quiet: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.doc, props.drawingActive]);
  useEffect(() => {
    if (!props.hidden) awaitingPlaceRef.current = null;
  }, [props.hidden]);

  const sampleFileName = selectedSample?.fileName ?? props.drawingFileName;
  const exampleCtx = { fileName: sampleFileName, index: selectedSample?.index ?? 1, date: sessionDate };
  const exampleCheck = resolveEngraveProfileTexts(profile, exampleCtx);
  const templateErrors = [
    ...exampleCheck.mainErrors.map((e) => et(EXAMPLE_TEXT_ERROR, { error: engraveTemplateError(e, lang) })),
    ...exampleCheck.subErrors.map((e) => et(EXAMPLE_SUB_ERROR, { error: engraveTemplateError(e, lang) })),
    ...exampleCheck.extraErrors.map((e) => et(EXAMPLE_EXTRA_ERROR, { error: engraveTemplateError(e, lang) })),
  ];

  const insertToken = (token: string) => {
    const key = lastFocusedTemplate;
    // Functional update: a draft typed in the field is committed on blur (when the chip is clicked) just before this.
    setProfileState((prev) => {
      const cur = prev[key];
      const next = sanitizeEngraveProfile({ ...prev, [key]: `${cur}${cur && !cur.endsWith(' ') ? ' ' : ''}${token}` });
      saveJson(PROFILE_KEY, next);
      return next;
    });
    (key === 'subTemplate' ? subTemplateRef : key === 'extraText' ? extraTextRef : templateRef).current?.focus();
  };

  const addNameRule = (rule: EngraveNameRule) => {
    setProfile((prev) => ({ nameRules: [...prev.nameRules, rule] }));
  };
  const updateNameRule = (index: number, nextRule: EngraveNameRule) => {
    setProfile((prev) => ({
      nameRules: prev.nameRules.map((r, i) => (i === index ? nextRule : r)),
    }));
  };
  const removeNameRule = (index: number) => {
    setProfile((prev) => ({
      nameRules: prev.nameRules.filter((_, i) => i !== index),
    }));
  };
  const moveNameRule = (index: number, delta: -1 | 1) => {
    setProfile((prev) => {
      const target = index + delta;
      if (target < 0 || target >= prev.nameRules.length) return {};
      const next = prev.nameRules.slice();
      const [moved] = next.splice(index, 1);
      next.splice(target, 0, moved);
      return { nameRules: next };
    });
  };
  const changeNameRuleKind = (index: number, kind: EngraveNameRule['kind']) => {
    const cur = profile.nameRules[index];
    if (!cur || cur.kind === kind) return;
    if (kind === 'trim-left-delim') {
      updateNameRule(index, {
        kind,
        delim: cur.kind === 'trim-right-delim' ? cur.delim : '_',
        count: cur.kind === 'trim-right-delim' ? cur.count : 1,
        from: cur.kind === 'trim-right-delim' ? cur.from : 'left',
        includeDelim: cur.kind === 'trim-right-delim' ? cur.includeDelim : true,
      });
    } else if (kind === 'trim-right-delim') {
      updateNameRule(index, {
        kind,
        delim: cur.kind === 'trim-left-delim' ? cur.delim : '_',
        count: cur.kind === 'trim-left-delim' ? cur.count : 1,
        from: cur.kind === 'trim-left-delim' ? cur.from : 'right',
        includeDelim: cur.kind === 'trim-left-delim' ? cur.includeDelim : true,
      });
    } else if (kind === 'trim-left-chars' || kind === 'trim-right-chars') {
      updateNameRule(index, {
        kind,
        count: cur.kind === 'trim-left-chars' || cur.kind === 'trim-right-chars' ? cur.count : 2,
      });
    } else {
      updateNameRule(index, { kind: 'replace', find: '_', replaceWith: ' ', regex: false, ignoreCase: false });
    }
  };

  const num = (v: string) => (v.trim() === '' ? NaN : Number(v));

  const settingsPanel = (
    <div className="eng-settings" data-testid="eng-settings">
      <div className="eng-row">
        <label>
          {tr("Preset")}{' '}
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
            <option value="">{et(presets.length ? LOAD_PRESET : NO_PRESETS)}</option>
            {presets.map((p) => (
              <option key={p.name} value={p.name}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          {tr("Name")}{' '}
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
          {tr("Save preset")}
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
            {tr("Delete preset")}
          </button>
        )}
        {!showList && <span className="bfs-dim eng-live-example" data-testid="eng-template-example">
          {templateErrors.length > 0 ? (
            <span className="bfs-err-text">⚠ {templateErrors.join(' · ')}</span>
          ) : (
            <>
              {et(SIGN_EXAMPLE)} “{sampleFileName}” → <b>{normalizeEngraveText(exampleCheck.text, profile.font) || '—'}</b>
              {exampleCheck.subText && (
                <>
                  {' '}
                  / <b>{normalizeEngraveText(exampleCheck.subText, profile.font)}</b>
                </>
              )}
            </>
          )}
        </span>}
      </div>
      <div className="eng-row">
        <label>
          {tr("Layer")}{' '}
          <DraftInput type="text" className="eng-w-md" data-testid="eng-layer" value={profile.layer} onCommit={(v) => setProfile({ layer: v })} />
        </label>
        <label title={tr("Pen number = CAD colour index (ACI 1–255), written to each engraving object (and to the layer when Desk2D creates it — an existing layer keeps its colour and the row warns if it differs)")}>
          {tr("Pen / colour")}{' '}
          <DraftInput type="number" className="eng-w-sm" min={1} max={255} data-testid="eng-pen" value={engravePen(props.doc, profile)} onCommit={(v) => Number.isFinite(num(v)) && setProfile({ aci: num(v), penFromLayer: false })} />
          <span className="eng-swatch" style={{ background: engraveColour(props.doc, profile).color }} aria-hidden="true" />
        </label>
        <label title={et(PEN_FROM_LAYER_TITLE)}>
          <input type="checkbox" data-testid="eng-pen-layer" checked={profile.penFromLayer} onChange={(e) => setProfile({ penFromLayer: e.target.checked })} /> {et(PEN_FROM_LAYER)}
        </label>
        <label>
          {tr("Font")}{' '}
          <select data-testid="eng-font" value={profile.font} onChange={(e) => setProfile({ font: e.target.value as EngraveProfile['font'] })}>
            <option value="simplex">{tr("Simplex (single line)")}</option>
            <option value="romans">{tr("Romans (single line)")}</option>
            <option value="iso">{tr("ISO (single line)")}</option>
            <option value="gothic">{tr("Gothic (double line)")}</option>
          </select>
          {!engraveFontHasLowercase(profile.font) && (
            <span className="bfs-dim" data-testid="eng-caps-note" title={tr("The built-in single-line fonts have capitals only")}>
              {tr("capitals only")}
            </span>
          )}
        </label>
        <label>
          {tr("Output")}{' '}
          <select
            data-testid="eng-output"
            title={tr("TEXT is drawn by the machine's own SHX font, whose widths can differ slightly from the preview; exploded lines are exactly what you see")}
            value={profile.output} onChange={(e) => setProfile({ output: e.target.value as EngraveProfile['output'] })}>
            <option value="text">{tr("TEXT (SHX single-line font)")}</option>
            <option value="polylines">{tr("Exploded lines (no TEXT, exact margins)")}</option>
          </select>
        </label>
        <label title={tr("Replaces existing text on this layer inside the part and strokes created there by Engrave Name. Unmarked strokes are kept.")}>
          <input type="checkbox" data-testid="eng-replace" checked={profile.replaceExisting} onChange={(e) => setProfile({ replaceExisting: e.target.checked })} /> {tr("Replace old engraving")}
        </label>
        <label title={tr("Comma-separated reference layers to exclude from part detection in every file. Their geometry stays in the drawing.")}>
          {tr("Frame layers")}{' '}
          <DraftInput
            type="text"
            className="eng-w-md"
            data-testid="eng-frame-layers"
            placeholder={tr("none")}
            value={profile.frameLayers}
            onCommit={(v) => setProfile({ frameLayers: v })}
          />
        </label>
      </div>
      <div className="eng-row">
        <label title={tr("Preferred placement rule inside the part contour (edges and holes are still avoided with Margin)")}>
          {tr("Placement")}{' '}
          <select
            data-testid="eng-placement"
            value={profile.placement}
            onChange={(e) => setProfile({ placement: e.target.value as EngravePlacement })}
          >
            {ENGRAVE_PLACEMENTS.map((pos) => (
              <option key={pos} value={pos}>
                {engravePlacementLabel(pos, lang)}
              </option>
            ))}
          </select>
        </label>
        <div className="eng-pos-grid" role="group" aria-label={tr("Placement position")} data-testid="eng-placement-grid">
          {PLACEMENT_GRID.map((pos) => (
            <button
              key={pos}
              type="button"
              className={`eng-pos-cell ${profile.placement === pos ? 'active' : ''}`}
              aria-label={engravePlaceAtLabel(pos, lang)}
              aria-pressed={profile.placement === pos}
              title={engravePlacementLabel(pos, lang)}
              data-testid={`eng-place-${pos}`}
              onClick={() => setProfile({ placement: pos })}
            />
          ))}
        </div>
        {!showList && <label>
          {tr("Height (mm)")}{' '}
          <DraftInput type="number" className="eng-w-sm" min={0.1} step={0.5} data-testid="eng-height" value={profile.textHeightMm} onCommit={(v) => Number.isFinite(num(v)) && setProfile({ textHeightMm: num(v) })} />
        </label>}
        <label title={tr("Shrink down to this height when the text does not fit")}>
          {tr("Min height")}{' '}
          <DraftInput type="number" className="eng-w-sm" min={0.1} step={0.5} data-testid="eng-minheight" value={profile.minTextHeightMm} onCommit={(v) => Number.isFinite(num(v)) && setProfile({ minTextHeightMm: num(v) })} />
        </label>
        {!showList && <label title={tr("Sub-line height as a percentage of the main text height")}>
          {tr("Sub %")}{' '}
          <DraftInput
            type="number"
            className="eng-w-xs"
            min={20}
            max={150}
            step={5}
            data-testid="eng-subratio"
            value={Math.round(profile.subLineRatio * 100)}
            onCommit={(v) => {
              const pct = num(v);
              if (Number.isFinite(pct) && pct > 0) setProfile({ subLineRatio: pct / 100 });
            }}
          />
        </label>}
        <label title={tr("0 = only limited by the part")}>
          {tr("Max width")}{' '}
          <DraftInput type="number" className="eng-w-sm" min={0} step={1} data-testid="eng-maxwidth" value={profile.maxWidthMm} onCommit={(v) => Number.isFinite(num(v)) && setProfile({ maxWidthMm: num(v) })} />
        </label>
        <label title={tr("Clearance from the text to every edge and hole")}>
          {tr("Margin")}{' '}
          <DraftInput type="number" className="eng-w-sm" min={0} step={0.5} data-testid="eng-margin" value={profile.marginMm} onCommit={(v) => Number.isFinite(num(v)) && setProfile({ marginMm: num(v) })} />
        </label>
        <label>
          {tr("Rotation")}{' '}
          <select
            data-testid="eng-rotation"
            value={rotationMode}
            onChange={(e) => {
              const mode = e.target.value as 'auto' | 'fixed';
              setRotationMode(mode);
              setProfile({ rotation: mode === 'auto' ? 'auto' : typeof profile.rotation === 'number' ? profile.rotation : 0 });
            }}
          >
            <option value="auto">{tr("Auto (0° / 90° / long edge)")}</option>
            <option value="fixed">{tr("Fixed angle")}</option>
          </select>
          {rotationMode === 'fixed' && (
            <DraftInput
              type="number"
              className="eng-w-sm"
              step={15}
              aria-label={tr("Rotation angle in degrees")}
              data-testid="eng-rotation-deg"
              value={typeof profile.rotation === 'number' ? profile.rotation : 0}
              onCommit={(v) => Number.isFinite(num(v)) && setProfile({ rotation: num(v) })}
            />
          )}
        </label>
        <label>
          {tr("Align")}{' '}
          <select data-testid="eng-align" value={profile.align} onChange={(e) => setProfile({ align: e.target.value as EngraveProfile['align'] })}>
            <option value="center">{tr("Center")}</option>
            <option value="left">{tr("Left")}</option>
            <option value="right">{tr("Right")}</option>
          </select>
        </label>
      </div>
      {!showList && <>
      <div className="eng-row eng-rules-bar" data-testid="eng-name-rules">
        <span className="eng-label" title={tr("Extract part of each file name before rendering {base} — e.g. 1_1234-rev3_dex2.dxf → 1234-rev3")}>
          {tr("Filename rules")}
        </span>
        <button
          type="button"
          className="mini-btn"
          data-testid="eng-rule-add-trim-left"
          disabled={profile.nameRules.length >= 16}
          title={
            profile.nameRules.length >= 16
              ? et(MAX_RULES)
              : et(RULE_TRIM_LEFT)
          }
          onClick={() => addNameRule({ kind: 'trim-left-delim', delim: '_', count: 1, from: 'left', includeDelim: true })}
        >
          {tr("+ Trim left")}
        </button>
        <button
          type="button"
          className="mini-btn"
          data-testid="eng-rule-add-trim-right"
          disabled={profile.nameRules.length >= 16}
          title={
            profile.nameRules.length >= 16
              ? et(MAX_RULES)
              : et(RULE_TRIM_RIGHT)
          }
          onClick={() => addNameRule({ kind: 'trim-right-delim', delim: '_', count: 1, from: 'right', includeDelim: true })}
        >
          {tr("+ Trim right")}
        </button>
        <button
          type="button"
          className="mini-btn"
          data-testid="eng-rule-add-replace"
          disabled={profile.nameRules.length >= 16}
          title={
            profile.nameRules.length >= 16
              ? et(MAX_RULES)
              : et(RULE_REPLACE)
          }
          onClick={() => addNameRule({ kind: 'replace', find: '_', replaceWith: ' ', regex: false, ignoreCase: false })}
        >
          {tr("+ Replace")}
        </button>
        {profile.nameRules.length > 0 && (
          <button type="button" className="mini-btn" data-testid="eng-rule-clear" onClick={() => setProfile({ nameRules: [] })}>
            {tr("Clear (")}{profile.nameRules.length})
          </button>
        )}
        <span className="eng-sep" aria-hidden="true" />
        <label
          className="eng-extra-wrap"
          title={tr("Text added to every file without a per-file override on that line (click ↺ on edited rows to inherit; supports tokens like {date})")}
        >
          {tr("Add to all files")}{' '}
          <DraftInput
            ref={extraTextRef}
            type="text"
            className="eng-extra-input"
            placeholder={tr("e.g. charge 41235")}
            data-testid="eng-extra-text"
            debounceMs={250}
            value={profile.extraText}
            onFocus={() => setLastFocusedTemplate('extraText')}
            onCommit={(v) => setProfile({ extraText: v })}
          />
        </label>
        <label aria-label={tr("Extra text placement")}>
          <select
            data-testid="eng-extra-pos"
            aria-label={tr("Where to place extra text")}
            value={profile.extraTextPosition}
            onChange={(e) => setProfile({ extraTextPosition: e.target.value as EngraveExtraTextPosition })}
          >
            <option value="after">{tr("After text (same line)")}</option>
            <option value="below">{tr("Below text (2nd line)")}</option>
            <option value="before">{tr("Before text (same line)")}</option>
          </select>
        </label>
      </div>
      {profile.nameRules.length > 0 && (
        <div className="eng-rules-list" data-testid="eng-name-rules-list">
          {profile.nameRules.map((rule, idx) => (
            <div key={idx} className="eng-rule-item" data-testid="eng-name-rule" data-rule-index={idx}>
              <span className="bfs-dim eng-rule-num">{idx + 1}.</span>
              <select
                data-testid="eng-rule-kind"
                aria-label={et(RULE_TYPE, { n: idx + 1 })}
                value={rule.kind}
                onChange={(e) => changeNameRuleKind(idx, e.target.value as EngraveNameRule['kind'])}
              >
                <option value="trim-left-delim">{tr("Trim left at delimiter")}</option>
                <option value="trim-right-delim">{tr("Trim right at delimiter")}</option>
                <option value="trim-left-chars">{tr("Trim left N chars")}</option>
                <option value="trim-right-chars">{tr("Trim right N chars")}</option>
                <option value="replace">{tr("Find &amp; replace")}</option>
              </select>
              {(rule.kind === 'trim-left-delim' || rule.kind === 'trim-right-delim') && (
                <>
                  <label>
                    #
                    <DraftInput
                      type="number"
                      className="eng-w-xs"
                      min={1}
                      max={50}
                      data-testid="eng-rule-count"
                      aria-label={et(RULE_OCCURRENCE, { n: idx + 1 })}
                      debounceMs={250}
                      value={rule.count}
                      onCommit={(v) => {
                        const c = Math.round(num(v));
                        if (Number.isFinite(c) && c >= 1) updateNameRule(idx, { ...rule, count: c });
                      }}
                    />
                  </label>
                  <select
                    data-testid="eng-rule-from"
                    aria-label={et(RULE_DIRECTION, { n: idx + 1 })}
                    value={rule.from}
                    onChange={(e) => updateNameRule(idx, { ...rule, from: e.target.value === 'right' ? 'right' : 'left' })}
                  >
                    <option value="left">{tr("from left")}</option>
                    <option value="right">{tr("from right")}</option>
                  </select>
                  <label>
                    {tr("sep")}{' '}
                    <DraftInput
                      type="text"
                      className="eng-w-xs eng-mono"
                      data-testid="eng-rule-delim"
                      aria-label={et(RULE_DELIMITER, { n: idx + 1 })}
                      placeholder="_"
                      debounceMs={250}
                      value={rule.delim}
                      onCommit={(v) => updateNameRule(idx, { ...rule, delim: v })}
                    />
                  </label>
                  <label title={tr("Also remove the delimiter itself")}>
                    <input
                      type="checkbox"
                      data-testid="eng-rule-include-delim"
                      checked={rule.includeDelim}
                      onChange={(e) => updateNameRule(idx, { ...rule, includeDelim: e.target.checked })}
                    />{' '}
                    {tr("incl. sep")}
                  </label>
                </>
              )}
              {(rule.kind === 'trim-left-chars' || rule.kind === 'trim-right-chars') && (
                <label>
                  <DraftInput
                    type="number"
                    className="eng-w-xs"
                    min={0}
                    max={500}
                    data-testid="eng-rule-count"
                    aria-label={et(RULE_COUNT, { n: idx + 1 })}
                    debounceMs={250}
                    value={rule.count}
                    onCommit={(v) => {
                      const c = Math.round(num(v));
                      if (Number.isFinite(c) && c >= 0) updateNameRule(idx, { ...rule, count: c });
                    }}
                  />{' '}
                  {tr("chars")}
                </label>
              )}
              {rule.kind === 'replace' && (
                <>
                  <DraftInput
                    type="text"
                    className="eng-w-sm eng-mono"
                    data-testid="eng-rule-find"
                    aria-label={et(RULE_FIND, { n: idx + 1 })}
                    placeholder={tr("find…")}
                    debounceMs={250}
                    value={rule.find}
                    onCommit={(v) => updateNameRule(idx, { ...rule, find: v })}
                  />
                  <span className="bfs-dim">→</span>
                  <DraftInput
                    type="text"
                    className="eng-w-sm eng-mono"
                    data-testid="eng-rule-replace"
                    aria-label={et(RULE_REPLACE_WITH, { n: idx + 1 })}
                    placeholder={tr("replace…")}
                    debounceMs={250}
                    value={rule.replaceWith}
                    onCommit={(v) => updateNameRule(idx, { ...rule, replaceWith: v })}
                  />
                  <label title={tr("Interpret Find as a regular expression")}>
                    <input
                      type="checkbox"
                      data-testid="eng-rule-regex"
                      checked={Boolean(rule.regex)}
                      onChange={(e) => updateNameRule(idx, { ...rule, regex: e.target.checked })}
                    />{' '}
                    {tr("Regex")}
                  </label>
                  <label title={tr("Case-insensitive match")}>
                    <input
                      type="checkbox"
                      data-testid="eng-rule-icase"
                      checked={Boolean(rule.ignoreCase)}
                      onChange={(e) => updateNameRule(idx, { ...rule, ignoreCase: e.target.checked })}
                    />{' '}
                    {tr("Ignore case")}
                  </label>
                </>
              )}
              <span className="eng-rule-actions">
                {profile.nameRules.length > 1 && (
                  <>
                    <button
                      type="button"
                      className="bfs-remove"
                      aria-label={et(RULE_UP, { n: idx + 1 })}
                      title={tr("Move up")}
                      disabled={idx === 0}
                      onClick={() => moveNameRule(idx, -1)}
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      className="bfs-remove"
                      aria-label={et(RULE_DOWN, { n: idx + 1 })}
                      title={tr("Move down")}
                      disabled={idx === profile.nameRules.length - 1}
                      onClick={() => moveNameRule(idx, 1)}
                    >
                      ↓
                    </button>
                  </>
                )}
                <button
                  type="button"
                  className="bfs-remove"
                  data-testid="eng-rule-remove"
                  aria-label={et(RULE_REMOVE, { n: idx + 1 })}
                  title={tr("Remove rule")}
                  onClick={() => removeNameRule(idx)}
                >
                  ✕
                </button>
              </span>
            </div>
          ))}
        </div>
      )}
      <div className="eng-row">
        <label className="eng-grow">
          {tr("Text template")}{' '}
          <DraftInput
            ref={templateRef}
            type="text"
            className="eng-template"
            data-testid="eng-template"
            title={tr("Applied to all files on Enter or when you leave the field")}
            value={profile.template}
            onFocus={() => setLastFocusedTemplate('template')}
            onCommit={(v) => setProfile({ template: v })}
          />
        </label>
        <label className="eng-grow">
          {tr("Sub line template")}{' '}
          <DraftInput
            ref={subTemplateRef}
            type="text"
            className="eng-template"
            placeholder={tr("empty = no sub line (free text per file in the list)")}
            data-testid="eng-subtemplate"
            title={tr("Applied to all files on Enter or when you leave the field")}
            value={profile.subTemplate}
            onFocus={() => setLastFocusedTemplate('subTemplate')}
            onCommit={(v) => setProfile({ subTemplate: v })}
          />
        </label>
      </div>
      <div className="eng-row eng-tokens" role="group" aria-label={tr("Insert template token")}>
        {ENGRAVE_TEMPLATE_TOKENS.filter((t) => t.token !== '{base|upper}' || engraveFontHasLowercase(profile.font)).map((t) => (
          <button key={t.token} type="button" className="bfs-chip" title={t.help} data-testid={`eng-token-${t.token.replace(/[^a-z0-9]+/gi, '')}`} onClick={() => insertToken(t.token)}>
            {t.token}
          </button>
        ))}
      </div>
      </>}
    </div>
  );

  const operation: BatchOperation<EngraveResult> = {
    id: 'engrave',
    title: et(ENGRAVE_TITLE),
    subtitle: et(ENGRAVE_SUBTITLE),
    accept: '.dxf,.dwg',
    acceptLabel: '.DXF / .DWG',
    outputExt: '.dxf',
    defaultSuffix: '_engraved',
    // Only what changes the result re-processes the batch (not the preset name).
    configKey: JSON.stringify({ ...profile, name: '' }),
    outputKey: JSON.stringify([...confirmedLossyIds]),
    previewZoomPan: true,
    previewLeftClickPlaces: true,
    getPreviewSize: (item) => {
      const doc = docFor(item);
      if (!doc || !item.result) return null;
      const b = engravePreviewBounds(doc, profile, item.result.plan);
      return { width: b.baseW, height: b.baseH };
    },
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
        if (!parsed.ok) return { error: engraveReadError(item.fileName, parsed.error, lang) };
        doc = parsed.doc;
        // The planner reports the actual units in use. The loader can also report its earlier inference.
        const warnings = doc.settings.importUnitsNote
          ? parsed.warnings.filter((warning) => !/^units not declared by \$INSUNITS/i.test(warning))
          : parsed.warnings;
        if (parsed.unitAssumed && !doc.settings.importUnitsNote) warnings.push(unitsAssumedWarning(doc.settings.units));
        docCache.set(item.id, { doc, warnings });
      }
      if (!doc) return { error: engraveReadError(item.fileName, undefined, lang) };
      const cached = docCache.get(item.id);
      const input = inputFor(item, seq);
      const plan = planEngraving(doc, input, profile, { date: sessionDate });
      const outlines = item.source.kind === 'custom' ? engravingOutlines(doc, input, profile) : [];
      const ctx = { fileName: batchItemOutputName(item), index: seq, date: sessionDate };
      const resolved = resolveEngraveProfileTexts(profile, ctx);
      const warnings = [...(cached?.warnings ?? []), ...plan.warnings];
      // The list has a numbered, actionable error instead of the single-text placement instructions.
      const shown = warnings.filter(w => !plan.signs || !/^(Nothing to engrave:|Text does not fit inside the part)/.test(w));
      const problem = input.signs && signProblem(input.signs, plan, outlines.length);
      const messages = shown.map(w => engraveWarning(w, lang));
      if (problem) messages.push(problem);
      return {
        result: {
          plan, outlines,
          autoText: normalizeEngraveText(resolved.text, profile.font),
          autoSub: normalizeEngraveText(resolved.subText, profile.font),
          seq,
          units: doc.settings.units,
        },
        // The cache and the plan keep English (lossyWarning, reports); the studio shows the UI language.
        warnings: messages,
      };
    },
    columns: [
      {
        id: 'text',
        header: et(COL_TEXT),
        title: et(COL_TEXT_TITLE),
        value: (it) => it.result?.autoText ?? '',
        render: () => et(SIGN_LIST),
        editable: {
          ariaLabel: et(COL_TEXT), maxLength: 200, readOnly: it => !!it.fields._signs,
          paste: (it, text) => {
            const count = it.result?.outlines.length ?? 0;
            if (count > 1 && /[\r\n]/.test(text)) return pastedSigns(blankSigns(count, lastPrefs.current?.signHeight), text);
          },
        },
      },
      {
        id: 'sub',
        header: et(COL_SUB),
        title: et(COL_SUB_TITLE),
        value: (it) => it.result?.autoSub ?? '',
        editable: { readOnly: it => !!it.fields._signs, ariaLabel: et(COL_SUB_ARIA), placeholder: et(COL_SUB_PLACEHOLDER), maxLength: 200 },
      },
      {
        id: 'fit',
        header: et(COL_FIT),
        title: et(COL_FIT_TITLE),
        value: ({ result }) => {
          if (!result) return '';
          const label = engraveFitLabel(result.plan.status, lang);
          return result.plan.status === 'unsupported-units' ? label : `${label} ${(result.plan.height * unitToMm(result.units)).toFixed(1)}`;
        },
        render: (it) =>
          it.result ? (
            <span className="eng-fit-cell">
              <span className={`eng-fit eng-fit-${it.result.plan.fits ? 'ok' : 'bad'}`} data-testid="eng-fit" data-fit={it.result.plan.status}>
                {engraveFitLabel(it.result.plan.status, lang)}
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
    renderSidePanel: (item, api) => {
      if (!api || !item?.result) return null;
      const { plan, outlines } = item.result;
      const count = outlines.length;
      const list = readSigns(item);
      if (!list && count < 2) return null;
      const write = (value: SignList) => api.setFields({ _signs: JSON.stringify(value) });
      const blank = () => blankSigns(count, lastPrefs.current?.signHeight);
      if (!list) return (
        <button type="button" className="mini-btn accent" data-testid="eng-sign-list"
          onClick={() => write(item.fields._savedSigns ? JSON.parse(item.fields._savedSigns) : blank())}>
          {et(SIGN_LIST)} ({count})
        </button>
      );
      const move = (i: number, j: number) => {
        const order = [...list.order];
        [order[i], order[j]] = [order[j], order[i]];
        write({ ...list, order });
        selectSign(j);
      };
      const height = list.heightMm ?? Number((plan.height * unitToMm(item.result.units)).toFixed(2));
      const problem = signProblem(list, plan, count);
      return (
        <section className="eng-signs" aria-label={et(SIGN_LIST)}>
          <div className="eng-detail-actions">
            <strong>{et(SIGN_LIST)} ({count})</strong>
            <label>{et(SIGN_HEIGHT)} <DraftInput className="bfs-edit eng-xy-input" data-testid="eng-sign-height"
              inputMode="decimal" value={height} onCommit={raw => {
                const value = Number(raw.replace(',', '.'));
                if (!raw.trim()) write({ ...list, heightMm: undefined });
                else if (value >= 0.1 && value <= 1000) write({ ...list, heightMm: value });
              }} /></label>
            <button type="button" className="mini-btn" data-testid="eng-sign-max" aria-pressed={list.heightMm === undefined}
              onClick={() => write({ ...list, heightMm: undefined })}>{et(SIGN_MAX)}</button>
            <button type="button" className="mini-btn" onClick={() => api.setFields({ _savedSigns: item.fields._signs, _signs: undefined })}>
              {et(SIGN_ONE)}
            </button>
          </div>
          <div className="bfs-dim">{et(SIGN_HINT)}</div>
          <div role="status">
            {problem && <span className="bfs-err-text">{problem}</span>}
          </div>
          {list.texts.map((text, i) => (
            <div className="eng-sign-row" key={i} data-active={activeSign === i}>
              <label htmlFor={`eng-sign-${i}`}>{i + 1}</label>
              <input ref={el => { signInputs.current[i] = el; }} id={`eng-sign-${i}`} className="bfs-edit"
                aria-label={`${et(COL_TEXT)} ${i + 1}`} aria-invalid={!!text.trim() && plan.signs?.[i]?.fits === false}
                data-testid="eng-sign-text" value={text} onFocus={() => setActiveSign(i)}
                onChange={e => {
                  const texts = [...list.texts];
                  texts[i] = e.target.value;
                  write({ ...list, texts, rejectedCount: undefined });
                }}
                onKeyDown={e => {
                  if (e.key === 'Enter' && i + 1 < count) { e.preventDefault(); selectSign(i + 1); }
                }}
                onPaste={e => {
                  const raw = e.clipboardData.getData('text/plain');
                  if (!raw) return;
                  e.preventDefault();
                  api.setFields(pastedSigns(list.order.length === count ? list : blank(), raw));
                }} />
              {([-1, 1] as const).map(delta => {
                const label = et(delta < 0 ? SIGN_UP : SIGN_DOWN, { n: i + 1 });
                return <button type="button" key={delta} className="mini-btn" title={label} aria-label={label}
                  disabled={i + delta < 0 || i + delta >= count} onClick={() => move(i, i + delta)}>
                  {delta < 0 ? '↑' : '↓'}
                </button>;
              })}
            </div>
          ))}
        </section>
      );
    },
    renderPreview: (item, side, api, viewport) => {
      if (item.source.kind === 'custom') drawingApiRef.current = api;
      const doc = docFor(item);
      if (!doc || !item.result) return null;
      return <EngravePreview item={item} side={side} api={api} doc={doc} profile={profile} viewport={viewport} active={activeSign} selectSign={selectSign} />;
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
      const replacementNote = et(p.outer ? REPLACES_IN_PART : p.removeIds.length > 0 ? REPLACES_ROW : KEEPS_EXISTING);
      return (
        <div className="eng-details" data-testid="eng-details" key={item.id}>
          {unknownUnits ? (
            <div className="bfs-err-text" data-testid="eng-units-blocked">
              {tr("Unsupported drawing units. Open a corrected file with verified units to engrave it.")}
            </div>
          ) : p.signs ? null : (
            <div className="eng-detail-actions">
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
                {tr("Rotate 90°")}
              </button>
              <button
                type="button"
                className="mini-btn"
                data-testid="eng-auto"
                title={tr("Reset manual position back to the active Placement rule")}
                disabled={!manual || blockPlacement}
                onClick={() => api.setFields({ [MANUAL_KEY]: undefined })}
              >
                {tr("Auto place")}
              </button>
              {/* Exact spot for any file (e.g. measured from a corner or hole): text centre in drawing units. */}
              <span className="eng-xy" title={tr("Exact text centre in drawing coordinates — type a value and press Enter")}>
                X{' '}
                <DraftInput
                  className="bfs-edit eng-xy-input"
                  data-testid="eng-x"
                  aria-label={tr("Text centre X")}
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
                  aria-label={tr("Text centre Y")}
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
              {(() => {
                const heightOverride = readHeightOverride(item);
                const clearManualHeight =
                  manual?.h !== undefined || manual?.baseH !== undefined ? manualField({ x: manual.x, y: manual.y, r: manual.r }) : {};
                return (
                  <span className="eng-xy" title={tr("Text height in mm for this file only — clear or click ↺ to use the global Height")}>
                    H{' '}
                    <DraftInput
                      className={`bfs-edit eng-xy-input eng-h-input ${heightOverride !== undefined ? 'bfs-edited' : ''}`}
                      data-testid="eng-item-height"
                      aria-label={tr("Text height (mm) for this file")}
                      inputMode="decimal"
                      disabled={blockPlacement}
                      value={Number((p.height * toMm).toFixed(2))}
                      onCommit={(v) => {
                        if (!v.trim()) {
                          api.setFields({ [HEIGHT_KEY]: undefined, ...clearManualHeight });
                          return;
                        }
                        const raw = Number(v.replace(',', '.'));
                        if (Number.isFinite(raw) && raw > 0) {
                          const clamped = Math.min(1000, Math.max(0.1, raw));
                          api.setFields({ [HEIGHT_KEY]: String(clamped), ...clearManualHeight });
                        }
                      }}
                    />
                    {heightOverride !== undefined && (
                      <button
                        type="button"
                        className="bfs-remove"
                        data-testid="eng-item-height-reset"
                        aria-label={tr("Reset file text height to global setting")}
                        title={tr("Back to global Height (mm)")}
                        onClick={() => api.setFields({ [HEIGHT_KEY]: undefined, ...clearManualHeight })}
                      >
                        ↺
                      </button>
                    )}
                    {/* graveringsramme-konflikt-01: the field shows the height the text gets; say why when it is lower. */}
                    {p.fits && (heightOverride ?? profile.textHeightMm) - p.height * toMm > 0.05 && (
                      <span className="bfs-dim" data-testid="eng-height-shrunk">
                        {' '}
                        {et(HEIGHT_SHRUNK, { wanted: fmtMm(heightOverride ?? profile.textHeightMm), actual: fmtMm(p.height * toMm) })}
                      </span>
                    )}
                  </span>
                );
              })()}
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
                  title={tr("Hide the studio and click the position on the drawing (ghost preview + object snaps, R = rotate, Esc = cancel). With other files in the list the studio comes back afterwards.")}
                  onClick={() => {
                    takeLastEngravePlacement(); // drop any stale record from an earlier placement
                    awaitingPlaceRef.current = { rotationDeg: p.rotationDeg };
                    props.onStartCanvasPlace(
                      {
                        fileName: batchItemOutputName(item),
                        text: p.text,
                        subText: p.subText,
                        profile,
                        entityIds: item.source.kind === 'custom' ? (item.source.data as DrawingSourceData).entityIds : undefined,
                        height: p.height,
                        heightOverrideMm: readHeightOverride(item),
                        rotationDeg: p.rotationDeg,
                        marksOk: readMarks(item),
                        frameOk: readMarks(item, FRAME_OK_KEY),
                        ownIds: liveOwnIds(),
                      },
                      api.itemCount > 1,
                    );
                  }}
                >
                  {tr("Place on Canvas →")}
                </button>
              )}
            </div>
          )}
          {!unknownUnits && !p.signs && (
            <div className="bfs-dim">
              {engraveFitLabel(p.status, lang)} {tr("· height")} {(p.height * toMm).toFixed(1)} {tr("mm · rotation")} {Number(p.rotationDeg.toFixed(1))}{tr("° · clearance")}{' '}
              {p.outsidePart
                ? et(OUTSIDE_PART)
                : p.clearance === Infinity
                  ? '—'
                  : p.clearance < 0
                    ? et(OVERLAPS_EDGE)
                    : `${(p.clearance * toMm).toFixed(1)} mm`}{' '}
              {tr("· layer")} <b>{profile.layer}</b> {tr("pen")} <b data-testid="eng-row-pen">{doc ? engravePen(doc, profile) : profile.aci}</b>
              {p.holeCount > 0 ? ` ${engraveHolesAvoidedText(p.holeCount, lang)}` : ''}
              {!blockPlacement ? ` ${et(CLICK_TO_PLACE)}` : ''}
            </div>
          )}
          {p.marksByLayerName && p.conflictIds.length > 0 && (
            <div className="bfs-dim" data-testid="eng-marks-layer">
              {engraveFramesKeptText(p.conflictIds.length, profile.layer, lang)}
            </div>
          )}
          {(p.status === 'layer-conflict' || p.marksConfirmed) && !p.marksByLayerName && p.conflictIds.length > 0 && (
            <div className={p.marksConfirmed ? 'bfs-dim' : 'bfs-err-text'} data-testid="eng-marks">
              {p.marksConfirmed
                ? `✓ ${p.conflictIds.length} closed shape(s) on layer ${profile.layer} kept as marks. `
                : `${p.conflictIds.length} closed shape(s) on layer ${profile.layer} (red in Before). `}
              {p.marksConfirmed ? (
                <button type="button" className="mini-btn" data-testid="eng-marks-undo" onClick={() => api.setFields({ [MARKS_OK_KEY]: '' })}>
                  {tr("Undo confirmation")}
                </button>
              ) : p.conflictConfirmable ? (
                <>
                <button
                  type="button"
                  className="mini-btn"
                  data-testid="eng-marks-ok"
                  title={tr("Only if they are marking dots, logos or old engraving — cut holes must not share the engraving layer.")}
                  onClick={() => api.setFields({ [MARKS_OK_KEY]: JSON.stringify({ layer: profile.layer, ids: p.conflictIds }) })}
                >
                  {tr("These are marks, not cuts — keep them and engrave")}
                </button>
                <span className="bfs-dim"> (this file only — every file's shapes are checked on their own)</span>
                </>
              ) : (
                <span>{tr("They include the part outline, a shape outside the part or a block — pick another engraving layer.")}</span>
              )}
            </div>
          )}
          {(p.frameLayer || item.fields?.[FRAME_OK_KEY]) && (
            <div className={p.frameLayer ? 'bfs-err-text' : 'bfs-dim'} data-testid="eng-frame">
              {p.frameLayer
                ? p.outerFrame
                  ? `${et(FRAME_OUTER_QUESTION)} `
                  : `${et(FRAME_INNER_NOTE, { layer: p.frameLayer })} `
                : readMarks(item, FRAME_OK_KEY)?.keepOuter
                  ? `${et(FRAME_OUTER_USED)} `
                  : `${et(FRAME_SHAPE_USED, { layer: readMarks(item, FRAME_OK_KEY)?.layer ?? '?' })} `}
              {p.frameLayer ? (
                <>
                  <button
                    type="button"
                    className="mini-btn"
                    data-testid="eng-frame-ok"
                    title={tr("Only if that shape is a drawing/reference frame — if it is a cut-out, the engraving would land on scrap.")}
                    onClick={() => api.setFields({
                      [FRAME_OK_KEY]: JSON.stringify({ layer: p.frameLayer, ids: p.frameIds, signature: p.frameSignature }),
                      ...(p.outerFrame ? { [MANUAL_KEY]: undefined } : {}),
                    })}
                  >
                    {et(p.outerFrame ? FRAME_FIND_INSIDE : FRAME_ENGRAVE_INSIDE)}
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
                      {tr("Use outer contour")}
                    </button>
                  )}{' '}
                  {p.frameLayer !== '0' && <button
                    type="button"
                    className="mini-btn"
                    data-testid="eng-frame-ok-all"
                    title={tr("Adds the layer to “Frame layers” in the settings: its closed shapes are reference frames in every file")}
                    onClick={() => {
                      setProfile((current) => ({ frameLayers: [current.frameLayers, p.frameLayer].filter(Boolean).join(', ') }));
                      props.onLog?.(`ENGRAVETEXT: Layer ${p.frameLayer} treated as reference frames in all files (Settings → Frame layers).`);
                    }}
                  >
                    {tr("…in all files")}
                  </button>}
                </>
              ) : (
                <button type="button" className="mini-btn" data-testid="eng-frame-undo" onClick={() => api.setFields({ [FRAME_OK_KEY]: '' })}>
                  {tr("Undo confirmation")}
                </button>
              )}
            </div>
          )}
          {!isDrawing && blockReason(item) && (
            <div className="bfs-err-text" data-testid="eng-blocked">
              {tr("Not included in Save until fixed:")} {blockReason(item)}.
            </div>
          )}
          {isDrawing && props.drawingActive === false && (
            <div className="bfs-err-text" data-testid="eng-other-tab">
              {tr("Another drawing tab is active now — close the studio and switch back to “")}{item.fileName}{tr("” to change it in place.")}
            </div>
          )}
          {isDrawing && !unknownUnits && !p.signs && (
            <div className="bfs-dim" data-testid="eng-inplace-note">
              {tr("Open drawing: click “Apply to Drawing” or “Place on Canvas” to update in place (one Undo step), or tick “Save” to export a copy.")}
            </div>
          )}
          {isDrawing && !profile.replaceExisting && liveOwnIds().length > 0 && (
            <div className="bfs-dim" data-testid="eng-done">
              {tr("✓ Engraved in this drawing (Ctrl+Z undoes it). To move it, turn on “Replace old engraving” and place it again — with Replace off another Apply would add a second copy.")}
            </div>
          )}
          {isDrawing && existing > 0 && (!p.signs || p.removeIds.length > 0) && (profile.replaceExisting || liveOwnIds().length === 0) && (
            <div className="bfs-dim" data-testid="eng-already">
              {engraveAlreadyHasText(existing, profile.layer, lang)}{' '}
              {profile.replaceExisting ? replacementNote : et(ADDS_ANOTHER)}
            </div>
          )}
          {lossy && (
            <div className="bfs-err-text eng-lossy" data-testid="eng-lossy">
              {lossy} {tr("— those objects cannot be written back and would be MISSING from the saved file.")}{' '}
              {item.fields?.[LOSSY_OK_KEY] || confirmedLossyIds.has(item.id) ? (
                <span>{tr("Confirmed: Save will omit these unreadable objects.")}</span>
              ) : (
                <>
                  <button type="button" className="mini-btn" data-testid="eng-lossy-ok" onClick={() => api.setFields({ [LOSSY_OK_KEY]: '1' })}>
                    {tr("Save anyway without them")}
                  </button>{' '}
                  <button
                    type="button"
                    className="mini-btn"
                    data-testid="eng-lossy-ok-all"
                    title={tr("Confirm saving without unreadable objects for the files already checked")}
                    onClick={() => {
                      const ids = [...docCache].filter(([, entry]) => lossyWarning(entry.warnings)).map(([id]) => id);
                      setConfirmedLossyIds((previous) => new Set([...previous, ...ids]));
                    }}
                  >
                    {tr("…for all such files")}
                  </button>
                </>
              )}
            </div>
          )}
          {unknownUnits && isDrawing && (
            <div className="eng-detail-actions">
              <button type="button" className="mini-btn accent" data-testid="eng-place-canvas" disabled>
                {tr("Place on Canvas →")}
              </button>
            </div>
          )}
          {p.fits && (
            <div className="bfs-dim" data-testid="eng-saved-as" data-output={profile.output}>
              {profile.output === 'text' ? et(SAVED_AS_TEXT) : engraveSavedAsLinesText(p.strokes.filter((s) => s.length >= 2).length, lang)}
            </div>
          )}
          {profile.output === 'text' && p.fits && (
            <div className="bfs-dim" data-testid="eng-shx-note">
              {tr("Fit measured with Desk2D’s single-line")} {profile.font.toUpperCase()} {tr("— the file stores TEXT with an SHX font reference. A CAM program that draws it with another font can come out wider; choose Output “Exploded lines” for exact geometry.")}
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
      return { fileName: item.fileName, bytes: new TextEncoder().encode(writeDxf(withoutSurfaceMarks(out))), mimeType: 'application/dxf' };
    },
    reportFields: (item): Record<string, string | number> => {
      const r = item.result;
      if (!r) return {};
      const unsupportedUnits = r.plan.status === 'unsupported-units';
      return {
        engraved: r.plan.text,
        subLine: r.plan.subText,
        fit: engraveFitLabel(r.plan.status, 'en'),
        heightMm: unsupportedUnits ? '' : Number((r.plan.height * unitToMm(r.units)).toFixed(2)),
        rotationDeg: unsupportedUnits ? '' : Number(r.plan.rotationDeg.toFixed(2)),
        centerX: unsupportedUnits ? '' : Number(r.plan.center.x.toFixed(3)),
        centerY: unsupportedUnits ? '' : Number(r.plan.center.y.toFixed(3)),
        layer: profile.layer,
        pen: (() => {
          const d = docFor(item);
          return d ? engravePen(d, profile) : profile.aci;
        })(),
      };
    },
    reportMeta: () => ({ profile }),
    settingsPanel: <PresetRevision.Provider value={presetRevision}>{settingsPanel}</PresetRevision.Provider>,
    applyToDrawing: {
      label: et(APPLY_TO_DRAWING),
      allowUploadedFiles: true,
      // With Replace off, a second Apply on the open drawing would add a duplicate engraving next to the one just made.
      canApply: (item) =>
        props.drawingActive !== false &&
        Boolean(item.result?.plan.fits) &&
        (item.source.kind !== 'custom' || profile.replaceExisting || liveOwnIds().length === 0),
      // The row re-checks the live drawing after Apply (Replace on replaces, Replace off disables a duplicate).
      oneShot: false,
      apply: (item) => {
        if (item.source.kind !== 'custom') {
          const srcDoc = docFor(item);
          const plan = item.result?.plan;
          if (!srcDoc || !plan || !plan.fits) return false;
          props.onApplyDoc(
            (live) => appendEngraveToDocument(live, srcDoc, plan, profile),
            `ENGRAVETEXT: Added "${item.fileName}" with "${plan.text}" on layer ${profile.layer} (pen ${engravePen(srcDoc, profile)}). Ctrl+Z undoes it.`,
          );
          return true;
        }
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
          `ENGRAVETEXT: Engraved "${now.text}" on layer ${profile.layer} (pen ${engravePen(liveDocRef.current, profile)}). Ctrl+Z undoes it.`,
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
      onSelectionChange={(sel) => {
        setShowList(!!sel?.fields._signs);
        if (!sel) {
          setSelectedSample((prev) => (prev === null ? prev : null));
          return;
        }
        remember(sel);
        const nextFileName = batchItemOutputName(sel);
        const nextIndex = sel.result?.seq ?? seqRef.current.get(sel.id) ?? 1;
        setSelectedSample((prev) =>
          prev && prev.fileName === nextFileName && prev.index === nextIndex
            ? prev
            : { fileName: nextFileName, index: nextIndex },
        );
      }}
    />
  );
}

function unitToMm(u: CadDocument['settings']['units']): number {
  return u === 'cm' ? 10 : u === 'm' ? 1000 : u === 'in' ? 25.4 : u === 'ft' ? 304.8 : 1;
}
