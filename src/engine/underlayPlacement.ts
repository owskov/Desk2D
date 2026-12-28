/**
 * billede-placering-01 (K5 of finde-ux-20261225-1015, AGENTS.md §7.2): a picture (IMAGEATTACH) or a PDF underlay
 * (PDFATTACH) is placed on the canvas like a block (PLACEBLOCK): it hangs on the cursor as a ghost, the first click sets
 * its corner (OSNAP on), then the width is dragged or typed and Enter keeps the size offered. Angle (A), Scale (S) and
 * R = +90° are typed while placing, with the same prompts and number reading as blocks and Xrefs. Nothing enters the
 * drawing before the last step, so Esc leaves no trace and one Undo removes the placed underlay.
 *
 * Without a mouse (command line, old habits): type x,y for the corner and a width, or press Enter twice for the old
 * spot (the middle of the view at the size offered). A script still only asks the host for the file (exportAction).
 */
import { Point2D } from '@geom/index';
import { DEG2RAD } from '@geom/types';
import {
  CadDocument,
  ImageEntity,
  makeBaseProps,
  parseCadInput,
  parseCommandNumber,
  PdfUnderlayEntity,
  getPdfUnderlayPageSize,
  ucsRotation,
} from '@core/index';
import { formatImageLength } from '@core/imageSize';
import { historyLine } from '@core/historyMessage';
import type { ActiveCommandState, CommandActionResult, CommandPreview } from './commandRunner';

/** History lines (cmd.history catalog, 13 languages). */
export const NOT_A_POINT = '{cmd}: "{input}" is not a point. Type x,y (e.g. 100,50), or click the corner.';
export const NOT_A_WIDTH = '{cmd}: "{input}" is not a width. Type a number (e.g. 250), or press Enter to keep {width}.';

export type UnderlayCommand = 'IMAGEATTACH' | 'PDFATTACH';
export type UnderlayTemplate = ImageEntity | PdfUnderlayEntity;

/** What is being placed: the files still to place (the first is on the cursor), the angle and the size factor. */
export interface UnderlayPlacement {
  queue: UnderlayTemplate[];
  /** Angle typed (A) or turned (R), in degrees from the UCS X axis, kept for the next file. */
  rotDeg: number;
  /** Size factor typed with S, on the size offered (1 = as offered; for a PDF that is 1:1). */
  factor: number;
  placed: number;
}

/** Same chips as block placement (PLACEBLOCK), without Flip: a picture is never mirrored. */
const OPTIONS: NonNullable<ActiveCommandState['options']> = [
  { label: 'Rotate +90° (R)', labelDa: 'Drej +90° (R)', keyword: 'R90' },
  { label: 'Angle…', labelDa: 'Vinkel…', keyword: 'A' },
  { label: 'Scale…', labelDa: 'Skala…', keyword: 'S' },
];

export function isUnderlayPlacement(state: ActiveCommandState | null | undefined): state is ActiveCommandState & { underlay: UnderlayPlacement } {
  return Boolean(state && (state.name === 'IMAGEATTACH' || state.name === 'PDFATTACH') && state.underlay && state.underlay.queue.length > 0);
}

/** Width and height of the template at the size offered (factor 1, before the width is dragged). */
function baseSize(t: UnderlayTemplate): { w: number; h: number } {
  if (t.type === 'image') return { w: t.width, h: t.height };
  const page = getPdfUnderlayPageSize(t);
  return { w: page.width * t.scale, h: page.height * t.scale };
}

const fileName = (t: UnderlayTemplate) => (t.type === 'image' ? t.name : t.fileName) || (t.type === 'image' ? 'Image' : 'PDF');

/** The width the next Enter keeps. */
function offeredWidth(u: UnderlayPlacement): number {
  return baseSize(u.queue[0]).w * u.factor;
}

const rotationOf = (u: UnderlayPlacement, doc: CadDocument) => u.rotDeg * DEG2RAD + ucsRotation(doc.ucs);
const numText = (v: number) => formatImageLength(v);

function cornerPrompt(cmd: string, u: UnderlayPlacement): string {
  return `${cmd}: Click the corner of "${fileName(u.queue[0])}" (OSNAP on), or type x,y · Enter = middle of the view · Esc cancels:`;
}

function widthPrompt(cmd: string, u: UnderlayPlacement): string {
  const width = numText(offeredWidth(u));
  return `${cmd}: Drag or type the width of "${fileName(u.queue[0])}" <${width}> · Enter keeps it · Esc cancels:`;
}

function withPrompt(state: ActiveCommandState, u: UnderlayPlacement): ActiveCommandState {
  return { ...state, mode: 'PLACE', underlay: u, prompt: state.step === 1 ? widthPrompt(state.name, u) : cornerPrompt(state.name, u) };
}

/** Start placing `template` (built at its offered size; position and angle are ignored). */
export function createUnderlayPlacementState(cmd: UnderlayCommand, template: UnderlayTemplate, _doc: CadDocument): ActiveCommandState {
  const underlay: UnderlayPlacement = { queue: [template], rotDeg: 0, factor: 1, placed: 0 };
  return {
    name: cmd,
    step: 0,
    mode: 'PLACE',
    points: [],
    basePoint: null,
    underlay,
    options: OPTIONS,
    prompt: cornerPrompt(cmd, underlay),
  };
}

/** One more file chosen or dropped while placing: it is placed after the ones already waiting. */
export function queueUnderlayPlacement(state: ActiveCommandState, template: UnderlayTemplate): ActiveCommandState {
  if (!isUnderlayPlacement(state)) return state;
  return { ...state, underlay: { ...state.underlay, queue: [...state.underlay.queue, template] } };
}

/**
 * The underlay with `corner` as one of its corners, `width` wide (height in proportion) and turned by `rot`.
 * `dirX`/`dirY` = -1 put the far side left of / below the corner (in the underlay's own axes).
 */
function placedAt(t: UnderlayTemplate, corner: Point2D, width: number, rot: number, dirX: number, dirY: number): UnderlayTemplate {
  const base = baseSize(t);
  const w = Math.max(1e-9, width);
  const h = (w * base.h) / base.w;
  const c = Math.cos(rot);
  const s = Math.sin(rot);
  let x = corner.x;
  let y = corner.y;
  if (dirX < 0) { x -= w * c; y -= w * s; }
  if (dirY < 0) { x += h * s; y -= h * c; }
  const position = { x, y };
  if (t.type === 'image') return { ...t, position, width: w, height: h, rotation: rot };
  return { ...t, position, scale: (t.scale * w) / base.w, rotation: rot };
}

/** Size and direction for the far corner at `cursor`: the cursor lies on the edge of the underlay, proportions kept. */
function sizeFromCursor(u: UnderlayPlacement, corner: Point2D, cursor: Point2D, rot: number) {
  const base = baseSize(u.queue[0]);
  const dx0 = cursor.x - corner.x;
  const dy0 = cursor.y - corner.y;
  const c = Math.cos(-rot);
  const s = Math.sin(-rot);
  const dx = dx0 * c - dy0 * s;
  const dy = dx0 * s + dy0 * c;
  const width = Math.max(Math.abs(dx), (Math.abs(dy) * base.w) / base.h);
  return { width: width > 1e-9 ? width : offeredWidth(u), dirX: dx < 0 ? -1 : 1, dirY: dy < 0 ? -1 : 1 };
}

function cornerStep(state: ActiveCommandState, u: UnderlayPlacement, corner: Point2D): CommandActionResult {
  const next: ActiveCommandState = { ...state, step: 1, points: [corner], basePoint: corner };
  return { nextState: withPrompt(next, u) };
}

function commit(state: ActiveCommandState, u: UnderlayPlacement, doc: CadDocument, width: number, dirX: number, dirY: number): CommandActionResult {
  const corner = state.points[0];
  const t = u.queue[0];
  const shaped = placedAt(t, corner, width, rotationOf(u, doc), dirX, dirY);
  // A new id and the current layer at the moment it is placed (the template was built when the file was read).
  const entity = { ...shaped, ...makeBaseProps(doc), type: shaped.type } as UnderlayTemplate;
  const rest = u.queue.slice(1);
  const placed = u.placed + 1;
  const nextU: UnderlayPlacement = { ...u, queue: rest, factor: 1, placed };
  const nextState = rest.length
    ? withPrompt({ ...state, step: 0, points: [], basePoint: null }, nextU)
    : null;
  const at = `(${numText(entity.position.x)}, ${numText(entity.position.y)})`;
  const log = entity.type === 'image'
    ? `IMAGEATTACH: Placed "${entity.name}" (${numText(entity.width)}×${numText(entity.height)}) at ${at}.`
    : pdfAttachedLine(entity);
  return {
    nextState,
    docPatch: (d) => ({ ...d, entities: [...d.entities, entity] }),
    pushUndo: true,
    selection: new Set([entity.id]),
    logs: [log],
  };
}

/** The line PDFATTACH logs once the underlay is in the drawing (same text as before it was placed with the mouse). */
function pdfAttachedLine(e: PdfUnderlayEntity): string {
  const page = getPdfUnderlayPageSize({ ...e, scale: 1 });
  const pages = e.pageCount === 1 ? '1 page' : `${e.pageCount} pages`;
  return `PDFATTACH: Attached live PDF underlay "${e.fileName}" (${pages}, ${page.width.toFixed(0)}×${page.height.toFixed(0)} mm) with OSNAP enabled. Use PDFCLIP to clip or switch pages.`;
}

export function handleUnderlayPoint(state: ActiveCommandState, worldPt: Point2D, doc: CadDocument): CommandActionResult | null {
  if (!isUnderlayPlacement(state)) return null;
  const u = state.underlay;
  if (state.mode !== 'PLACE') return { nextState: withPrompt(state, u) };
  if (state.step !== 1 || !state.points[0]) return cornerStep(state, u, { x: worldPt.x, y: worldPt.y });
  const size = sizeFromCursor(u, state.points[0], worldPt, rotationOf(u, doc));
  return commit(state, u, doc, size.width, size.dirX, size.dirY);
}

export function handleUnderlayInput(state: ActiveCommandState, rawInput: string, doc: CadDocument, cursorWorld: Point2D | null): CommandActionResult | null {
  if (!isUnderlayPlacement(state)) return null;
  const u = state.underlay;
  const trimmed = rawInput.trim();
  const upper = trimmed.toUpperCase();
  const cmd = state.name;
  if (state.mode === 'ROTATE_INPUT') {
    const ang = trimmed ? parseCommandNumber(trimmed, true) : null;
    if (trimmed && (ang === null || !Number.isFinite(ang))) return { nextState: state, logs: [`Invalid input "${trimmed}" for ${cmd}.`] };
    const rotDeg = ang === null ? u.rotDeg : ((ang % 360) + 360) % 360;
    return { nextState: withPrompt(state, { ...u, rotDeg }) };
  }
  if (state.mode === 'SCALE_INPUT') {
    const f = trimmed ? parseCommandNumber(trimmed) : null;
    if (trimmed && (f === null || !Number.isFinite(f) || f <= 0)) return { nextState: state, logs: [`Invalid input "${trimmed}" for ${cmd}.`] };
    return { nextState: withPrompt(state, { ...u, factor: f ?? u.factor }) };
  }
  if (upper === 'R' || upper === 'R90' || upper === 'R-90' || upper === 'R270') {
    const rotDeg = (((u.rotDeg + (upper === 'R' || upper === 'R90' ? 90 : 270)) % 360) + 360) % 360;
    return { nextState: withPrompt(state, { ...u, rotDeg }) };
  }
  if (upper === 'A' || upper === 'ANGLE' || upper === 'ROTATE') {
    const deg = numText(u.rotDeg);
    return { nextState: { ...state, mode: 'ROTATE_INPUT', prompt: `${cmd}: Enter rotation angle in degrees <${deg}>:` }, expectText: true };
  }
  if (upper === 'S' || upper === 'SCALE') {
    const factor = numText(u.factor);
    return { nextState: { ...state, mode: 'SCALE_INPUT', prompt: `${cmd}: Enter scale factor <${factor}>:` }, expectText: true };
  }
  const rot = rotationOf(u, doc);
  if (state.step !== 1 || !state.points[0]) {
    if (!trimmed) {
      // The old IMAGEATTACH spot: the underlay in the middle of the view at the size offered.
      const base = baseSize(u.queue[0]);
      const w = base.w * u.factor;
      const h = base.h * u.factor;
      const c = Math.cos(rot);
      const s = Math.sin(rot);
      const cam = doc.camera ?? { x: 0, y: 0 };
      return cornerStep(state, u, { x: cam.x - (w * c - h * s) / 2, y: cam.y - (w * s + h * c) / 2 });
    }
    const p = parseCadInput(trimmed, null, cursorWorld, doc.ucs);
    if (p.kind === 'point') return cornerStep(state, u, p.point);
    return { nextState: state, logs: [historyLine(NOT_A_POINT, { cmd, input: trimmed })] };
  }
  if (!trimmed) return commit(state, u, doc, offeredWidth(u), 1, 1);
  const n = parseCommandNumber(trimmed);
  if (n !== null && Number.isFinite(n) && n !== 0) return commit(state, u, doc, Math.abs(n), n < 0 ? -1 : 1, 1);
  const p = parseCadInput(trimmed, state.points[0], cursorWorld, doc.ucs);
  if (p.kind === 'point') {
    const size = sizeFromCursor(u, state.points[0], p.point, rot);
    return commit(state, u, doc, size.width, size.dirX, size.dirY);
  }
  return { nextState: state, logs: [historyLine(NOT_A_WIDTH, { cmd, input: trimmed, width: numText(offeredWidth(u)) })] };
}

export function underlayPlacementPreview(state: ActiveCommandState, cursor: Point2D, doc: CadDocument): CommandPreview | null {
  if (!isUnderlayPlacement(state)) return null;
  const u = state.underlay;
  const rot = rotationOf(u, doc);
  const t = u.queue[0];
  if (state.step === 1 && state.points[0]) {
    const corner = state.points[0];
    const size = state.mode === 'PLACE' ? sizeFromCursor(u, corner, cursor, rot) : { width: offeredWidth(u), dirX: 1, dirY: 1 };
    return { entities: [placedAt(t, corner, size.width, rot, size.dirX, size.dirY)], rubberBands: [{ p1: corner, p2: cursor, dashed: true }] };
  }
  return { entities: [placedAt(t, cursor, offeredWidth(u), rot, 1, 1)], rubberBands: [] };
}
