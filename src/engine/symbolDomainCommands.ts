/**
 * Smart domain tools of the `symbol_library` preview group (FR-042 / FR-044):
 * WALLOPENING, ROOMTAG, WIRECONNECT, AUTOWIRENUM and WIREREPORT.
 *
 * Kept in its own module so the shared command runners only delegate here. All three pick tools
 * run continuously (stamp/connect again until Esc or Enter), accept noun-first selections, and
 * give a live preview where it helps (pin highlight + rubber band for WIRECONNECT).
 */
import { dist, Point2D, pt } from '@geom/index';
import { commandStepCommaRole } from './commandStepComma';
import { PICK_WORD_COMMANDS, readPickWord } from './pickWords';
import { isBoundaryOptionInput } from './curveEditOptions';
import { isRepeatingUndoCommand, isFreeTextUndoStep } from './commandUndoGuard';
import { lengthenModeKeyword } from '@core/lengthenText';
import { isOffsetLayerOptionKeyword, offsetLayerKeyword } from '@core/offsetLayer';
import { isRail, projectRail, railAxis, validRailName, type Rail } from '@core/wireRails';
import { isPdfClipInput } from '@core/pdfClipText';
import {
  CadDocument,
  createId,
  LineEntity,
  WirePinRef,
  WireRailRef,
  CadEntity,
  entityBBox,
  entityDistanceToPoint,
  InsertEntity,
  isEntityLocked,
  isEntityVisible,
  makeBaseProps,
  mmPerUnit,
  parseCadInput,
  pickBestEntity,
  PolylineEntity,
  readAppLanguage,
  resolveCommandName,
  roomTagLine,
  roomTagSentence,
  trUi,
} from '@core/index';
import {
  autoNumberWireNets,
  buildOrthogonalRoute,
  chooseBestPinPair,
  connectBlockPinsWithWire,
  createRoomAreaTag,
  currentOpeningCenter,
  cutOpeningInLineWall,
  isInsertInLineWallOpening,
  findNearestBlockPin,
  createOutlineRoomTag,
  DEFAULT_ROOM_OPENING_MM,
  replaceRoomTagWithFullArea,
  ROOM_TAG_LAYER,
  roomOpeningLimitInUnits,
  type RoomOpeningBridge,
  WIRE_LAYER,
  wireLayerFor,
  findPinNearPoint,
  generateElectricalCrossRefReport,
  insertSmartWallOpening,
  pinTerminalLabel,
  isOpeningBlockInsert,
  resolveBlockPinWorldPosition,
  resolveComponentDesignators,
  resolvePinOnInsert,
  wireRoute,
  wireReportToTableEntity,
} from '@niche/index';
import type { ActiveCommandState, CommandActionResult, CommandPreview } from './commandRunner';
import { historyCount, historyJoin, historyLine, historyLineCount, historyPart, type HistoryText } from '@core/historyMessage';

export const SYMBOL_DOMAIN_COMMANDS = new Set(['WALLOPENING', 'ROOMTAG', 'MAKERAIL', 'WIRECONNECT', 'AUTOWIRENUM', 'WIREREPORT']);

const DONE_CHIP = { label: 'Done (Enter)', labelDa: 'Afslut (Enter)', keyword: 'DONE' };

/** Keywords each interactive state understands (anything else that is a command name interrupts it). */
const STATE_KEYWORDS: Record<string, ReadonlySet<string>> = {
  WALLOPENING: new Set(['DONE', 'D', 'U']),
  ROOMTAG: new Set(['DONE', 'D', 'N', 'NAME', 'W', 'U']),
  WIRECONNECT: new Set(['DONE', 'D', 'AUTO', 'A', 'U']),
  WIREREPORT: new Set(['DONE', 'D']),
  AUTOWIRENUM: new Set(['KEEP', 'K', 'ALL', 'A']),
  PLACEBLOCK: new Set(['DONE', 'D', 'R', 'R90', 'R-90', 'R270', 'A', 'ANGLE', 'ROTATE', 'S', 'SCALE', 'F', 'FLIP', 'U']),
  CHAMFER: new Set(['D', 'DISTANCE']),
  XLINE: new Set(['H', 'HOR', 'V', 'VER', 'A', 'ANG']),
  DONUT: new Set(['D']),
  SYMOFFSET: new Set(['LINE', 'ARC', 'NONE']),
  HATCH: new Set(['P', 'PATTERN', 'S', 'NORMAL', 'OUTER', 'IGNORE']),
  GRADIENT: new Set(['LINEAR', 'RADIAL', 'CYLINDRICAL', 'S', 'SETTINGS', 'COLORS', 'COLOURS']),
  SKETCH: new Set(['TOL', 'SMOOTH', 'TYPE']),
  SKETCHDIM: new Set(['REPICK', 'CANCEL', 'ANNULLER']),
  PLACEENTITIES: new Set(['R', 'ROTATE']),
  MVIEW: new Set(['FIT', 'ARRANGE']),
  // FILLET repeats after each corner and its result points to RESTORECORNER: typing that (or another command) starts it
  // L / LAST / PREVIOUS / ALL choose objects at FILLET's pick (tastatur-valg-01); P stays Polyline.
  FILLET: new Set(['R', 'RADIUS', 'P', 'POLYLINE', 'ZERO', 'U', 'L', 'LAST', 'PREVIOUS', 'ALL']),
};

/**
 * When the user types a command name while one of these pick tools waits for a click, finish the
 * tool and run the new command instead of answering `Invalid input "WIREREPORT" for WIRECONNECT`.
 * Returns the command to start, or null when the input belongs to the active tool.
 */
export function resolveInterruptingCommand(
  state: ActiveCommandState | null,
  rawInput: string,
  customAliases?: Record<string, string>,
): string | null {
  if (!state) return null;
  const up = rawInput.trim().toUpperCase();
  // U inside an active command belongs to in-command step undo (or free text), never top-level UNDO.
  if (up === 'U') return null;
  // PDFCLIP stays open after a page change: a typed command name ends it, its own keywords (any language) do not.
  if (state.name === 'PDFCLIP') {
    return !up || isPdfClipInput(up) || /^[-+@\d.(]/.test(up) ? null : resolveCommandName(up, customAliases);
  }
  const keywords = STATE_KEYWORDS[state.name];
  if (!isRepeatingUndoCommand(state) && state.name !== 'AUTOWIRENUM' && state.name !== 'WIREREPORT') return null;
  // Both offset tools also accept a canvas pick at the distance prompt.
  if (state.name !== 'OFFSET' && state.name !== 'SYMOFFSET' && commandStepCommaRole(state) === 'number-only') return null;
  if (!up || /^(?:[+@#<,(\d]|[.-]\d|-[.])/.test(up) || isFreeTextUndoStep(state)) return null;
  if (keywords?.has(up) || state.options.some(option => option.keyword.toUpperCase() === up)) return null;
  // L/P select objects at single-object picks. OFFSET's side prompt takes a point instead.
  if (PICK_WORD_COMMANDS.has(state.name) && readPickWord(up) &&
      !(state.name === 'OFFSET' && state.entityIds?.length)) return null;
  if (up === 'DONE' || up === 'FROM' || up === 'M2P' || up === 'MTP') return null;
  if (state.mode?.startsWith('SELECT') && /^(ALL|L|LAST|P|PREVIOUS|W|WINDOW|C|CROSSING|D)$/.test(up)) return null;

  // Only abandon a pick. Numeric prompts, names and the command's own options take precedence over aliases.
  switch (state.name) {
    case 'TRIM':
    case 'EXTEND':
      if (up === 'A' || up === 'ALL' || isBoundaryOptionInput(up)) return null;
      break;
    case 'OFFSET':
      if (state.mode === 'LAYER' || offsetLayerKeyword(up) || isOffsetLayerOptionKeyword(up)) return null;
      break;
    case 'LENGTHEN':
      if (lengthenModeKeyword(up)) return null;
      break;
    case 'HATCH':
      if (state.mode?.startsWith('WAIT_PAT')) return null;
      break;
    case 'ROOMTAG':
      return null;
  }
  return resolveCommandName(up, customAliases);
}

function useDecimalComma(): boolean {
  try {
    return readAppLanguage() === 'da';
  } catch {
    return false;
  }
}

/** The room name used until the user types one, in the app language ("Rum", "Estancia", "Raum" …). */
function defaultRoomName(): string {
  try {
    return trUi('Room', readAppLanguage(), 'roomname');
  } catch {
    return 'Room';
  }
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

// ---------------------------------------------------------------------------------------------
// WALLOPENING
// ---------------------------------------------------------------------------------------------

function isWallCandidate(e: CadEntity, doc?: CadDocument): boolean {
  if (e.type !== 'mline' && e.type !== 'line' && e.type !== 'polyline') return false;
  if (!doc) return true;
  // an electrical wire (WIRECONNECT polyline) is never a wall face
  if (e.type === 'polyline' && doc.wireNets?.some((n) => n.entityId === e.id)) return false;
  return isEntityVisible(e, doc) && !isEntityLocked(e, doc);
}

function wallOpeningState(count: number, prompt?: string, extra?: Partial<ActiveCommandState>): ActiveCommandState {
  return {
    name: 'WALLOPENING',
    step: 0,
    prompt:
      prompt ??
      `WALLOPENING${count > 0 ? ` (${count} cut)` : ''}: Click a door/window (the nearest wall is found automatically) or a wall first · Enter/Esc = done:`,
    options: [DONE_CHIP],
    points: [],
    entityIds: [],
    numbers: [count],
    ...extra,
  };
}

/** Nearest MLINE wall to `p` (within ~1.5 wall widths, at least 30 cm) — so a door click alone is enough. */
function findNearbyMlineWall(doc: CadDocument, p: Point2D): string | null {
  let best: string | null = null;
  let bestD = Infinity;
  const minReach = 300 / mmPerUnit(doc.settings.units);
  for (const e of doc.entities) {
    if (e.type !== 'mline' || e.points.length < 2 || !isWallCandidate(e, doc)) continue;
    const reach = Math.max(minReach, e.width * 1.5);
    const segs = e.closed ? e.points.length : e.points.length - 1;
    for (let i = 0; i < segs; i++) {
      const a = e.points[i];
      const b = e.points[(i + 1) % e.points.length];
      const dx = b.x - a.x, dy = b.y - a.y;
      const l2 = dx * dx + dy * dy;
      if (l2 < 1e-12) continue;
      const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
      const d = Math.hypot(a.x + t * dx - p.x, a.y + t * dy - p.y);
      if (d <= reach && d < bestD) {
        bestD = d;
        best = e.id;
      }
    }
  }
  return best;
}

/** Nearest LINE/PLINE wall face to `p` within 80 cm (used when the drawing has no MLINE walls). */
function findNearbyLineWall(doc: CadDocument, p: Point2D, excludeIds: ReadonlySet<string>): string | null {
  const reach = 800 / mmPerUnit(doc.settings.units);
  const hit = pickBestEntity(doc, p, reach, (e) => (e.type === 'line' || e.type === 'polyline') && isWallCandidate(e, doc) && !excludeIds.has(e.id));
  return hit?.id ?? null;
}

/**
 * Real wall openings only: doors/windows (built-in or a block named like one, or one that defines its
 * wall centre line). Furniture, title blocks, bolts and electrical symbols are never set into a wall.
 */
export function isOpeningSymbol(doc: CadDocument, e: CadEntity): boolean {
  // Name only: free-text descriptions ("Wardrobe with rod & doors") must not turn furniture into a door
  return e.type === 'insert' && isEntityVisible(e, doc) && isOpeningBlockInsert(doc, e);
}

/**
 * A click inside a door's swing area / a window's outline (not exactly on its lines) still means that
 * door/window: the smallest opening symbol whose bounding box contains the point.
 */
function openingSymbolAround(doc: CadDocument, p: Point2D): InsertEntity | null {
  let best: InsertEntity | null = null;
  let bestArea = Infinity;
  for (const e of doc.entities) {
    if (e.type !== 'insert' || !isOpeningSymbol(doc, e)) continue;
    const bb = entityBBox(e, doc);
    if (p.x < bb.minX || p.x > bb.maxX || p.y < bb.minY || p.y > bb.maxY) continue;
    const area = (bb.maxX - bb.minX) * (bb.maxY - bb.minY);
    if (area < bestArea) {
      bestArea = area;
      best = e;
    }
  }
  return best;
}

function insertCenter(ins: InsertEntity, doc: CadDocument): Point2D {
  return currentOpeningCenter(ins, doc);
}

function runWallCut(
  doc: CadDocument,
  wallId: string,
  insId: string,
  count: number,
  pickPt?: Point2D,
  partnerPick?: { point: Point2D; entityId: string },
  /** wall found automatically near the door (not clicked) */
  autoFace = false,
): CommandActionResult {
  const wall = doc.entities.find((e) => e.id === wallId);
  if (!wall) return { nextState: wallOpeningState(count), logs: ['WALLOPENING: That wall no longer exists.'] };
  if (!isWallCandidate(wall, doc)) return { nextState: wallOpeningState(count), logs: ['WALLOPENING: That wall is on a hidden or locked layer.'] };
  const ins = doc.entities.find((e) => e.id === insId);
  if (ins && isEntityLocked(ins, doc)) {
    return { nextState: wallOpeningState(count), logs: ['WALLOPENING: That door/window is on a locked layer — unlock it first.'] };
  }
  if (wall.type === 'mline') {
    // the leg the user clicked (wall-first or WALL step), else the leg nearest the door
    const check = insertSmartWallOpening(doc, wallId, insId, undefined, pickPt);
    if (!check.aligned) return { nextState: wallOpeningState(count), logs: [historyLine('WALLOPENING: {reason}', { reason: historyPart(check.reason ?? 'Could not align the door/window to that wall.') })] };
    return {
      nextState: wallOpeningState(count + 1),
      docPatch: (d) => insertSmartWallOpening(d, wallId, insId, undefined, pickPt).doc,
      pushUndo: true,
      selection: new Set([insId]),
      logs: ['WALLOPENING: Door/window centred in the MLINE wall and opening cut (it follows the door on MOVE and closes on delete).'],
    };
  }
  const check = cutOpeningInLineWall(doc, wallId, insId, pickPt, partnerPick, autoFace);
  if (check.alreadyOpen) return { nextState: wallOpeningState(count), logs: ['WALLOPENING: This door/window already has its opening.'] };
  if (check.needFace) {
    return {
      nextState: wallOpeningState(count, 'WALLOPENING: Click the wall FACE line to cut (several parallel lines here) · Esc = cancel:', {
        step: 1,
        mode: 'WALL',
        entityIds: [insId],
      }),
      logs: [historyLine('WALLOPENING: {reason}', { reason: historyPart(check.reason ?? '') })],
    };
  }
  if (check.ambiguous) {
    return {
      nextState: wallOpeningState(count, 'WALLOPENING: Click the OTHER face line of this wall · Esc = cancel:', {
        step: 1,
        mode: 'PARTNER',
        entityIds: [insId, wallId],
        points: pickPt ? [pickPt] : [],
      }),
      logs: [historyLine('WALLOPENING: {reason}', { reason: historyPart(check.reason ?? '') })],
    };
  }
  if (!check.aligned) return { nextState: wallOpeningState(count), logs: [historyLine('WALLOPENING: {reason}', { reason: historyPart(check.reason ?? 'Could not cut that LINE/PLINE wall.') })] };
  return {
    nextState: wallOpeningState(count + 1),
    docPatch: (d) => cutOpeningInLineWall(d, wallId, insId, pickPt, partnerPick, autoFace).doc,
    pushUndo: true,
    selection: new Set([insId]),
    logs: [
      check.partnerFound
        ? check.cavityCutCount && check.cavityCutCount > 0
          ? historyLineCount(check.cavityCutCount,
            'WALLOPENING: Opening cut in the LINE/PLINE wall (both faces, 1 inner wall line + jambs). Note: unlike MLINE walls this cut is fixed — it does not follow the door if you move it.',
            'WALLOPENING: Opening cut in the LINE/PLINE wall (both faces, {count} inner wall lines + jambs). Note: unlike MLINE walls this cut is fixed — it does not follow the door if you move it.')
          : 'WALLOPENING: Opening cut in the LINE/PLINE wall (both faces + jambs). Note: unlike MLINE walls this cut is fixed — it does not follow the door if you move it.'
        : 'WALLOPENING: Only one wall line found — cut that line. Tip: draw walls with MLINE for openings that follow the door.',
    ],
  };
}

// ---------------------------------------------------------------------------------------------
// ROOMTAG
// ---------------------------------------------------------------------------------------------

/** Widest door/wall opening ROOMTAG closes (mm, kept for the session and the next start of the app). */
const ROOM_OPENING_STORAGE_KEY = 'desk2d_roomtag_opening_mm_v1';
const ROOM_OPENING_MAX_MM = 20000;
let roomOpeningMemo: number | null = null;

export function roomTagOpeningMm(): number {
  if (roomOpeningMemo !== null) return roomOpeningMemo;
  let v = DEFAULT_ROOM_OPENING_MM;
  try {
    const raw = globalThis.localStorage?.getItem(ROOM_OPENING_STORAGE_KEY);
    const n = raw == null ? NaN : Number(raw);
    if (Number.isFinite(n) && n >= 0 && n <= ROOM_OPENING_MAX_MM) v = n;
  } catch {
    // storage unavailable: the default applies
  }
  roomOpeningMemo = v;
  return v;
}

export function setRoomTagOpeningMm(mm: number): void {
  roomOpeningMemo = mm;
  try {
    globalThis.localStorage?.setItem(ROOM_OPENING_STORAGE_KEY, String(mm));
  } catch {
    // storage unavailable: kept for this session
  }
}

/** A length in the drawing's units, e.g. "900 mm", "90 cm", "0.9 m". */
function roomLength(value: number, units: CadDocument['settings']['units']): string {
  const dec = units === 'mm' ? 0 : units === 'cm' ? 1 : units === 'm' ? 3 : 2;
  return `${Number(value.toFixed(dec))} ${units}`;
}

function roomTagState(name: string, count: number, mode: 'PICK' | 'NAME' | 'WIDTH' = 'PICK', units: CadDocument['settings']['units'] = 'mm'): ActiveCommandState {
  const widthMm = roomTagOpeningMm();
  const width = roomLength(widthMm / mmPerUnit(units), units);
  const head = `ROOMTAG "${name}"${count > 0 ? ` (${count} tagged)` : ''}: `;
  return {
    name: 'ROOMTAG',
    step: 0,
    mode,
    pendingText: name,
    prompt:
      mode === 'NAME'
        ? roomTagLine(roomTagSentence('askName', { name }))
        : mode === 'WIDTH'
          ? roomTagLine(roomTagSentence('askWidth', { width }))
          : head + (widthMm > 0 ? roomTagSentence('pick', { width }) : roomTagSentence('pickNoOpenings')),
    options:
      mode === 'PICK'
        ? [{ label: 'Name…', keyword: 'N' }, { label: 'Opening width…', labelDa: 'Åbningsbredde…', keyword: 'W' }, DONE_CHIP]
        : [],
    points: [],
    numbers: [count],
  };
}

/** Most selected symbols the Enter suggestion compares pairwise (n² pin pairs). */
const WIRE_PAIR_SCAN_LIMIT = 40;

/** A tag/wire layer that is off or frozen: the result would be invisible — say so (AGENTS.md §7.3). Room Tag says it
 *  in its own sentences (roomTagSentence); the other lines keep the note as a history part (oversaet-rest-kommandoer-01). */
function hiddenLayerNote(doc: CadDocument, layerName: string): HistoryText | string {
  const l = doc.layers.find((x) => x.name.toLowerCase() === layerName.toLowerCase());
  if (!l || (l.visible && !l.frozen)) return '';
  if (layerName === ROOM_TAG_LAYER) return ' ' + roomTagSentence(l.frozen ? 'layerFrozen' : 'layerOff', { layer: l.name });
  return l.frozen
    ? historyPart(' Note: layer {name} is frozen — turn it on (Layers) to see the result.', { name: l.name })
    : historyPart(' Note: layer {name} is off — turn it on (Layers) to see the result.', { name: l.name });
}

/**
 * el-numre-01 (fund 3): at the start of WIRECONNECT, say which layer the wires go on when that is not obvious: the
 * current layer the first time it gets wires, or E-WIRE when the current layer cannot be used or E-WIRE is new.
 */
function wireLayerStartNote(doc: CadDocument): string | null {
  const { layer, why, current } = wireLayerFor(doc);
  const onLayer = (name: string) => (doc.wireNets ?? []).some((n) => doc.entities.find((e) => e.id === n.entityId)?.layer.toLowerCase() === name.toLowerCase());
  switch (why) {
    case 'current':
      return onLayer(layer) ? null : historyLine('WIRECONNECT: Wires go on the current layer {layer}.', { layer });
    case 'hidden':
      return historyLine('WIRECONNECT: Layer {current} is off or frozen, so wires go on layer {layer}.', { current, layer });
    case 'locked':
      return historyLine('WIRECONNECT: Layer {current} is locked, so wires go on layer {layer}.', { current, layer });
    case 'startLayer':
      return doc.layers.some((l) => l.name.toUpperCase() === WIRE_LAYER)
        ? null
        : historyLine('WIRECONNECT: Wires go on layer {layer}. To use a layer of your own, make it current first (Layers).', { layer });
    default:
      return null;
  }
}

/** Tag each selected closed outline with `name` + its area (one undo step), then keep tagging by click. */
function tagSelectedOutlines(doc: CadDocument, outlineIds: readonly string[], name: string, count: number, useOutlineArea = false): CommandActionResult {
  const opts = { decimalComma: useDecimalComma(), skipIfTagged: true, useOutlineArea };
  const tagged: string[] = [];
  const areas: string[] = [];
  let probe = doc;
  let crossed = 0;
  let already = 0;
  let asDrawn = 0;
  for (const id of outlineIds) {
    const res = createOutlineRoomTag(probe, id, name, opts);
    if (res.alreadyTagged) already++;
    else if (res.mode === 'crossed' || res.mode === 'invalid') crossed++;
    if (!res.tagEntity) continue;
    if (res.mode === 'outline') asDrawn++;
    tagged.push(id);
    areas.push(res.formattedArea);
    probe = res.doc;
  }
  const notes =
    (crossed > 0 ? ' ' + (crossed === 1 ? roomTagSentence('skipped1') : roomTagSentence('skippedN', { count: crossed })) : '') +
    (already > 0 ? ' ' + (already === 1 ? roomTagSentence('alreadyOutline1') : roomTagSentence('alreadyOutlineN', { count: already })) : '') +
    (asDrawn > 0 ? ' ' + roomTagSentence(useOutlineArea ? 'usedOutline' : 'grossOutline') : '');
  const units = doc.settings.units;
  if (tagged.length === 0) {
    return {
      nextState: roomTagState(name, count, 'PICK', units),
      logs: [`ROOMTAG: ${roomTagSentence('nothing')}${notes || ' ' + roomTagSentence('notClosedOutline')}${already > 0 ? hiddenLayerNote(doc, ROOM_TAG_LAYER) : ''}`],
    };
  }
  return {
    nextState: roomTagState(name, count + tagged.length, 'PICK', units),
    // the probe already holds the tags: reuse it unless the document changed in between
    docPatch: (d) => (d === doc ? probe : tagged.reduce((acc, id) => createOutlineRoomTag(acc, id, name, opts).doc, d)),
    pushUndo: true,
    logs: [`ROOMTAG: ${roomTagSentence('taggedOutlines', { name, areas: areas.join(', ') })}${notes}${hiddenLayerNote(doc, ROOM_TAG_LAYER)} ${roomTagSentence('next')}`],
  };
}

const ROOM_CLOSED = '#22c55e';
const ROOM_GAP = '#f59e0b';

/**
 * A click inside a room: tag it (door/wall openings up to the opening width are closed along the wall face, and
 * shown in green), or say where it is open and mark that on the drawing (amber) — never a tag on an open area.
 */
function roomTagClick(state: ActiveCommandState, worldPt: Point2D, doc: CadDocument): CommandActionResult {
  const name = state.pendingText || defaultRoomName();
  const count = state.numbers?.[0] ?? 0;
  const units = doc.settings.units;
  const widthMm = roomTagOpeningMm();
  const maxOpening = roomOpeningLimitInUnits(units, widthMm);
  const decimalComma = useDecimalComma();
  const opts = { decimalComma, skipIfTagged: true, maxOpening };
  const res = createRoomAreaTag(doc, worldPt, name, opts);
  const pick = roomTagState(name, count, 'PICK', units);
  if (res.alreadyTagged) {
    return { nextState: pick, logs: [roomTagLine(roomTagSentence('already') + hiddenLayerNote(doc, ROOM_TAG_LAYER))] };
  }
  const pair = (b: RoomOpeningBridge): [Point2D, Point2D] => [{ ...b.a }, { ...b.b }];
  const widths = (list: readonly RoomOpeningBridge[]) => list.map((b) => roomLength(b.width, units)).join(', ');
  const limit = roomLength(maxOpening, units);
  if (!res.tagEntity) {
    const gaps = res.gaps ?? [];
    const ends = res.openEnds ?? [];
    let why: string;
    if (res.inOpening) why = roomTagSentence('inOpening');
    else if (res.inWall) why = roomTagSentence('inWall');
    else if (gaps.length > 0) {
      const wide = gaps.filter((g) => g.width > opts.maxOpening + 1e-9);
      if (wide.length === 0) why = roomTagSentence('gapOdd', { width: widths(gaps) });
      else if (widthMm <= 0) why = roomTagSentence('gapOff', { width: widths(wide) });
      else why = wide.length === 1 ? roomTagSentence('gapWide', { width: widths(wide), limit }) : roomTagSentence('gapsWide', { widths: widths(wide), limit });
    } else if (ends.length > 0) why = roomTagSentence('openEnds');
    else why = roomTagSentence('noRoomHint');
    const summary = `${roomTagSentence('noRoom')} ${why}`;
    const gapPoints = [...gaps.flatMap((g) => [g.a, g.b]), ...ends].map((p) => ({ ...p }));
    return {
      nextState: { ...pick, roomTagMarks: { closed: [], gaps: gaps.map(pair), ends: ends.map((p) => ({ ...p })) } },
      logs: [roomTagLine(summary)],
      ...(gapPoints.length > 0 ? { outcome: { cmd: 'ROOMTAG', summary, tone: 'warn' as const, zero: true, persistent: true, gapPoints } } : {}),
    };
  }
  const openings = res.openings ?? [];
  const ambiguous = res.ambiguousOpenings ?? [];
  const neighborBridges = res.neighborBridges ?? [];
  const hasNeighbor = Boolean(res.hasNeighbor && neighborBridges.length > 0);
  const openingNote =
    openings.length === 0
      ? ''
      : hasNeighbor
        ? roomTagSentence(neighborBridges.length === 1 ? 'closedToNeighbor' : 'closedToNeighbors', { widths: widths(neighborBridges) })
        : roomTagSentence(openings.length === 1 ? 'opening' : 'openings', { widths: widths(openings) });
  const ambiguousNote =
    ambiguous.length === 0
      ? ''
      : res.ambiguousReason === 'multiple'
        ? roomTagSentence('multiOpenings', { widths: widths(ambiguous) })
        : roomTagSentence(ambiguous.length === 1 ? 'widePassage' : 'widePassages', { widths: widths(ambiguous), limit });
  const tagged = roomTagSentence('tagged', { name, area: res.formattedArea, perimeter: res.formattedPerimeter ?? '' });
  const summaryParts = [tagged, openingNote, ambiguousNote].filter(Boolean).join(' ');
  const replacedIds = res.partIds!;
  const hasMarks = openings.length > 0 || ambiguous.length > 0;
  const gapPoints = [...openings, ...ambiguous].flatMap((b) => [{ ...b.a }, { ...b.b }]);
  return {
    nextState: {
      ...roomTagState(name, count + 1, 'PICK', units),
      ...(hasMarks ? { roomTagMarks: { closed: openings.map(pair), gaps: ambiguous.map(pair), ends: [] } } : {}),
    },
    // Reuse the computed doc when unchanged (avoids double boundary tracing on large 5,000-object plans).
    docPatch: (d) => (d === doc ? res.doc : createRoomAreaTag(d, worldPt, name, opts).doc),
    pushUndo: true,
    logs: [roomTagLine(summaryParts + hiddenLayerNote(doc, ROOM_TAG_LAYER), roomTagSentence('next'))],
    ...(hasMarks
      ? {
          outcome: {
            cmd: 'ROOMTAG',
            summary: summaryParts,
            tone: openings.length > 0 ? ('success' as const) : ('info' as const),
            persistent: hasNeighbor,
            gapPoints,
            ...(hasNeighbor
              ? {
                  roomTagIncludeNeighbor: {
                    seedPt: { ...worldPt },
                    roomName: name,
                    decimalComma,
                    maxOpening,
                    replacedIds,
                    openingWidths: widths(neighborBridges),
                    openingCount: neighborBridges.length,
                    excludedBridges: neighborBridges.map((b) => ({
                      a: { ...b.a },
                      b: { ...b.b },
                      width: b.width,
                      ...(b.single !== undefined ? { single: b.single } : {}),
                      ...(b.collinear !== undefined ? { collinear: b.collinear } : {}),
                    })),
                  },
                }
              : {}),
          },
        }
      : {}),
  };
}

/** Execute the one-click "Include next room" action from the ROOMTAG outcome banner. */
export function applyRoomTagIncludeNeighbor(
  doc: CadDocument,
  offer: NonNullable<NonNullable<CommandActionResult['outcome']>['roomTagIncludeNeighbor']>,
): { doc: CadDocument; logLine: string; summary: string; changedIds: string[]; absorbedTags: number } | null {
  const res = replaceRoomTagWithFullArea(doc, offer.seedPt, offer.roomName, offer.replacedIds, {
    decimalComma: offer.decimalComma,
    maxOpening: offer.maxOpening,
    excludedBridges: offer.excludedBridges,
  });
  if (!res.tagEntity) return null;
  const tagged = roomTagSentence('tagged', {
    name: offer.roomName,
    area: res.formattedArea,
    perimeter: res.formattedPerimeter ?? '',
  });
  const note = roomTagSentence(offer.openingCount === 1 ? 'includedNeighbor' : 'includedNeighbors', {
    widths: offer.openingWidths,
  });
  const summary = `${tagged} ${note}`;
  const changedIds = res.partIds!;
  return {
    doc: res.doc,
    logLine: roomTagLine(summary, roomTagSentence('next')),
    summary,
    changedIds,
    absorbedTags: res.absorbedTags ?? 0,
  };
}

/** Updated ROOMTAG active state after one-click "Include next room" (clears door marks and keeps the tagged count accurate). */
export function roomTagStateAfterIncludeNeighbor(
  state: ActiveCommandState,
  absorbedTags: number,
  units: CadDocument['settings']['units'],
): ActiveCommandState {
  const prevCount = state.numbers?.[0] ?? 1;
  const nextCount = Math.max(1, prevCount - Math.max(0, absorbedTags));
  const nextBase = roomTagState(state.pendingText || defaultRoomName(), nextCount, 'PICK', units);
  return {
    ...state,
    ...nextBase,
    roomTagMarks: undefined,
  };
}

// ---------------------------------------------------------------------------------------------
// WIRECONNECT
// ---------------------------------------------------------------------------------------------

const railText = (message: string) => trUi(message, readAppLanguage());
const railError = () => railText('Select one unlocked horizontal or vertical line in model space.');
const railOptions = ['L', 'N', 'PE', 'L1', 'L2', 'L3', '+24V', '0V'].map(keyword => ({ label: keyword, keyword }));
function railName(line: LineEntity, drawn = false): ActiveCommandState {
  return {
    name: 'MAKERAIL', mode: 'NAME', step: 2, options: railOptions,
    prompt: railText('Choose a rail name or type a unique name and press Enter.') + (line.rail ? ' (' + line.rail.name + ')' : ''),
    entityIds: drawn ? [] : [line.id], points: [line.p1, line.p2],
  };
}

function canName(doc: CadDocument, line?: CadEntity): line is LineEntity {
  return doc.activeSpace === 'model' && line?.type === 'line' && !!railAxis(line)
    && isEntityVisible(line, doc) && !isEntityLocked(line, doc);
}

function railEnd(a: Point2D, b: Point2D) {
  return Math.abs(a.x - b.x) >= Math.abs(a.y - b.y) ? pt(b.x, a.y) : pt(a.x, b.y);
}

function drawRailState(p?: Point2D): ActiveCommandState {
  return {
    name: 'MAKERAIL', mode: 'DRAW', step: p ? 1 : 0, points: p ? [p] : [], basePoint: p, options: [],
    prompt: railText(p ? 'Click the other end of the rail.' : 'Click the start of the rail.'),
  };
}

function railInput(state: ActiveCommandState, doc: CadDocument, raw: string): CommandActionResult {
  const name = raw.trim();
  if (state.mode === 'PICK' && name === 'DRAW') return { nextState: drawRailState() };
  if (state.mode !== 'NAME') return { nextState: state, logs: [state.prompt] };
  const id = state.entityIds?.[0];
  const line = id ? doc.entities.find(e => e.id === id) :
    { ...makeBaseProps(doc), type: 'line' as const, p1: state.points[0], p2: state.points[1] };
  if (!canName(doc, line)) return { nextState: state, logs: [railError()] };
  if (!validRailName(name) || doc.entities.some(e => isRail(e) && e.id !== id && e.rail.name.toUpperCase() === name.toUpperCase())) {
    const prompt = railText('Use a unique rail name of 1–80 characters.');
    return { nextState: { ...state, prompt }, logs: [prompt] };
  }
  const named = { ...line, rail: { key: line.rail?.key ?? createId(), name } };
  return {
    nextState: null, pushUndo: true, selection: new Set(),
    docPatch: d => ({ ...d, entities: id ? d.entities.map(e => e.id === id ? named : e) : [...d.entities, named] }),
    logs: [historyLine('Rail {name}', { name })],
  };
}

function wireState(count: number, extra?: Partial<ActiveCommandState>): ActiveCommandState {
  return {
    name: 'WIRECONNECT',
    step: 0,
    prompt: railText('Click a pin or a rail. Enter or Esc finishes.') + (count ? ' (' + count + ')' : ''),
    options: [DONE_CHIP],
    points: [],
    entityIds: [],
    numbers: [count],
    ...extra,
  };
}

/** Pins are small: accept clicks a bit farther away than the normal pick box. */
const PIN_PICK_FACTOR = 1.6;

/** Pin under the cursor: a click near a pin end wins, else the nearest pin of the symbol clicked. */
type WireHit = { id: string; point: Point2D } & (
  | { ref: WirePinRef; rail?: undefined }
  | { ref: WireRailRef; rail: Rail }
);

function pickPin(
  doc: CadDocument,
  worldPt: Point2D,
  pickTol: number,
  only?: readonly string[] | null,
): WireHit | { error: string } | null {
  const near = findPinNearPoint(doc, worldPt, pickTol * PIN_PICK_FACTOR, only);
  if (near?.tied && !only && doc.entities.some(isRail)) {
    return { error: railText('Two pins are equally close. Click the pin you want.') };
  }
  if (near) return { ref: { insertId: near.insertId, pinId: near.pinId }, id: near.insertId, point: near.point };
  let best: WireHit | undefined;
  let distance = pickTol, tied = false;
  if (!only && doc.activeSpace === 'model') {
    for (const e of doc.entities) {
      if (!isRail(e) || !isEntityVisible(e, doc) || isEntityLocked(e, doc)) continue;
      const tap = projectRail(e, worldPt);
      if (!tap) continue;
      const d = dist(tap.point, worldPt);
      if (d > distance + 1e-9) continue;
      tied = !!best && Math.abs(distance - d) <= 1e-9;
      best = { ...tap, id: e.id, rail: e };
      distance = d;
    }
  }
  if (tied) return { error: railText('Two rails are equally close. Click farther from the crossing.') };
  if (best) return best;
  const ins = pickBestEntity(doc, worldPt, pickTol, (e) => e.type === 'insert' && (!only || only.includes(e.id))) as InsertEntity | null;
  if (!ins) return null;
  const blk = doc.blocks[ins.blockName];
  if (!blk?.connectionPins || blk.connectionPins.length === 0) {
    return { error: `WIRECONNECT: "${ins.blockName}" has no connection pins. Use the Electrical symbols from the Symbol Library.` };
  }
  const pinId = findNearestBlockPin(doc, ins.id, worldPt);
  if (!pinId) return null;
  const r = resolvePinOnInsert(doc, ins, pinId, true);
  return r ? { ref: { insertId: ins.id, pinId }, id: ins.id, point: r.point } : null;
}

/** Noun-first pair: until its first wire is drawn, only pins of the two selected symbols can be picked. */
function pairOnly(state: ActiveCommandState): readonly string[] | null {
  if (state.step === 0 && state.mode === 'PAIR' && state.entityIds && state.entityIds.length >= 2) return state.entityIds;
  if (state.step === 1 && state.entityIds && state.entityIds.length >= 2) return state.entityIds.slice(1);
  return null;
}

/** The terminal number the drawing shows at a pin ("23"), else the pin id. */
function terminalOf(doc: CadDocument, insertId: string, pinId: string): string {
  return pinTerminalLabel(doc, doc.entities.find((e): e is InsertEntity => e.id === insertId && e.type === 'insert'), pinId);
}

/** "K1:23" — the designation and the terminal number as the drawing shows them. */
function pinLabel(doc: CadDocument, insertId: string, pinId: string, designators?: Map<string, string>): string {
  return `${componentLabel(doc, insertId, designators)}:${terminalOf(doc, insertId, pinId)}`;
}

function componentLabel(doc: CadDocument, insertId: string, designators?: Map<string, string>): string {
  const map = designators ?? resolveComponentDesignators(doc);
  const ins = doc.entities.find((e): e is InsertEntity => e.id === insertId && e.type === 'insert');
  return map.get(insertId) ?? ins?.blockName ?? insertId;
}

// ---------------------------------------------------------------------------------------------
// Entry points used by v4Commands
// ---------------------------------------------------------------------------------------------

export function startSymbolDomainCommand(
  name: string,
  doc: CadDocument,
  selectedIds: ReadonlySet<string>,
): CommandActionResult | null {
  switch (name) {
    case 'WALLOPENING': {
      const sel = doc.entities.filter((e) => selectedIds.has(e.id));
      // Only door/window-like symbols qualify (never electrical symbols with connection pins).
      const ins = sel.find((e): e is InsertEntity => isOpeningSymbol(doc, e));
      const wall = sel.find((e) => e.type === 'mline' && isWallCandidate(e, doc)) ?? sel.find((e) => e.type !== 'insert' && isWallCandidate(e, doc));
      if (ins && wall) return runWallCut(doc, wall.id, ins.id, 0);
      if (ins && isInsertInLineWallOpening(doc, ins.id)) {
        return { nextState: wallOpeningState(0), logs: ['WALLOPENING: This door/window already has its opening — click another door or window.'] };
      }
      if (ins) {
        const auto = findNearbyMlineWall(doc, insertCenter(ins, doc)) ?? findNearbyLineWall(doc, insertCenter(ins, doc), new Set([ins.id]));
        if (auto) {
          const res = runWallCut(doc, auto, ins.id, 0, undefined, undefined, true);
          // Other face unclear: keep the "click the other face" step; already cut / not cuttable: start
          // verb-first instead of a dead end
          return res.docPatch || res.nextState?.mode === 'PARTNER' || res.nextState?.mode === 'WALL' ? res : { nextState: wallOpeningState(0), logs: res.logs };
        }
        return {
          nextState: wallOpeningState(0, 'WALLOPENING: No wall near the selected door/window — click the wall to cut:', { step: 1, mode: 'WALL', entityIds: [ins.id] }),
        };
      }
      return { nextState: wallOpeningState(0) };
    }
    case 'ROOMTAG': {
      // Noun-first: selected closed room outlines (PLINE/RECTANG) are tagged after typing the name
      const outlines = doc.entities.filter(
        (e) => selectedIds.has(e.id) && e.type === 'polyline' && e.closed && e.vertices.length >= 3 && isEntityVisible(e, doc),
      );
      if (outlines.length > 0) {
        const n = outlines.length;
        return {
          nextState: {
            ...roomTagState(defaultRoomName(), 0, 'NAME', doc.settings.units),
            entityIds: outlines.map((e) => e.id),
            options: [{ label: 'Use outline area', keyword: '_OUTLINE' }],
          },
          expectText: true,
          selection: new Set(),
          logs: [roomTagLine(n === 1 ? roomTagSentence('outline1') : roomTagSentence('outlineN', { count: n }))],
        };
      }
      if (selectedIds.size > 0) {
        return {
          nextState: roomTagState(defaultRoomName(), 0, 'PICK', doc.settings.units),
          selection: new Set(),
          logs: [roomTagLine(roomTagSentence('notOutline'))],
        };
      }
      return { nextState: roomTagState(defaultRoomName(), 0, 'PICK', doc.settings.units) };
    }
    case 'MAKERAIL': {
      if (doc.activeSpace !== 'model') return { nextState: null, logs: [railError()] };
      const line = selectedIds.size === 1 ? doc.entities.find(e => selectedIds.has(e.id)) : undefined;
      if (canName(doc, line)) return { nextState: railName(line) };
      return {
        nextState: {
          name, mode: 'PICK', step: 0, points: [],
          prompt: railText('Pick a line or choose Draw Rail to snap two points.'),
          options: [{ label: railText('Draw Rail'), keyword: 'DRAW' }],
        },
        logs: selectedIds.size ? [railError()] : [], selection: new Set(),
      };
    }
    case 'WIRECONNECT': {
      if (doc.entities.some(e => isRail(e) && selectedIds.has(e.id))) return { nextState: wireState(0) };
      // only visible symbols with connection pins take part (a selected door or note is ignored)
      const selInserts = doc.entities.filter(
        (e): e is InsertEntity =>
          selectedIds.has(e.id) && e.type === 'insert' && isEntityVisible(e, doc) && (doc.blocks[e.blockName]?.connectionPins?.length ?? 0) > 0,
      );
      if (selInserts.length >= 2) {
        // Enter = the closest FREE pin pair among the selected symbols: fewer already-wired pins first,
        // then distance, across the whole selection (bounded so a huge selection stays instant).
        let pair: ReturnType<typeof chooseBestPinPair> = null;
        const cand = selInserts.slice(0, WIRE_PAIR_SCAN_LIMIT);
        for (let i = 0; i < cand.length; i++) {
          for (let j = i + 1; j < cand.length; j++) {
            const p = chooseBestPinPair(doc, cand[i].id, cand[j].id);
            if (!p) continue;
            if (!pair || p.usedPins < pair.usedPins || (p.usedPins === pair.usedPins && p.distance < pair.distance)) pair = p;
          }
        }
        if (!pair) {
          return {
            nextState: wireState(0, {
              mode: 'PAIR',
              entityIds: selInserts.map((insert) => insert.id),
              prompt: 'WIRECONNECT: No new automatic connection found. Click a pin on a selected symbol · Enter/Esc = done:',
            }),
            selection: new Set(),
          };
        }
        // Noun-first: ask which pins (they light up under the cursor); Enter takes the closest free pair
        const designators = resolveComponentDesignators(doc);
        const auto = `${componentLabel(doc, pair.from.insertId, designators)}:${terminalOf(doc, pair.from.insertId, pair.from.pinId)} → ${componentLabel(doc, pair.to.insertId, designators)}:${terminalOf(doc, pair.to.insertId, pair.to.pinId)}`;
        const busyNote =
          pair.usedPins > 0 ? historyPart(' Note: no free pin pair left — the suggested pins are already wired; click the pins you want instead.') : '';
        const scanNote = selInserts.length > cand.length
          ? historyPart(' (closest pair searched among the first {searched} of {count} selected)', { searched: cand.length, count: selInserts.length }) : '';
        return {
          nextState: wireState(0, {
            mode: 'PAIR',
            // the auto pair first (Enter), then any other selected symbol: picks stay on the selection
            entityIds: [pair.from.insertId, pair.to.insertId, ...selInserts.map((s) => s.id).filter((id) => id !== pair.from.insertId && id !== pair.to.insertId)],
            pendingText: `${pair.from.pinId}\u0000${pair.to.pinId}`,
            prompt: `WIRECONNECT: Click the FIRST pin, or Enter = closest pins (${auto}) · Esc = cancel:`,
            options: [{ label: `Closest pins (${auto})`, keyword: 'AUTO' }, { label: 'Cancel (Esc)', keyword: 'DONE' }],
          }),
          selection: new Set(),
          logs: [historyLine('WIRECONNECT: {count} symbols selected — click the pins to connect, or press Enter for the closest pins ({pins}){scan}.{busy}', {
            count: selInserts.length, pins: auto, scan: scanNote, busy: busyNote,
          }), ...[wireLayerStartNote(doc)].filter((n): n is string => n !== null)],
        };
      }
      const layerNote = wireLayerStartNote(doc);
      return { nextState: wireState(0), ...(layerNote ? { logs: [layerNote] } : {}) };
    }
    case 'AUTOWIRENUM': {
      if (!doc.wireNets?.length) {
        return { nextState: null, logs: ['AUTOWIRENUM: No wires yet. Connect Electrical symbols with WIRECONNECT first.'] };
      }
      const res = autoNumberWireNets(doc);
      // The user's own numbers are never changed without asking: Enter keeps them, All renumbers every wire.
      if (res.kept > 0) return { nextState: renumberAskState(res.kept, res.count) };
      return renumberWires(doc, false);
    }
    case 'WIREREPORT': {
      const rep = generateElectricalCrossRefReport(doc);
      return {
        nextState: null,
        executed: true,
        openDialog: 'wireReport',
        logs:
          rep.wires.length === 0
            ? ['WIREREPORT: No wires yet. Place Electrical symbols (Symbol Library) and connect them with WIRECONNECT.']
            : [
                historyLineCount(rep.wires.length, 'WIREREPORT: 1 wire — opened the wire list (table + CSV).', 'WIREREPORT: {count} wires — opened the wire list (table + CSV).'),
                ...rep.wires.map((w) => `  ${w.wireNumber}: ${w.fromComponent}${w.fromPin ? ':' + w.fromPin : ''} → ${w.toComponent}:${w.toPin}${w.signal ? ` (${w.signal})` : ''}`),
              ],
      };
    }
    default:
      return null;
  }
}

const RENUMBER_KEEP = 'KEEP';
const RENUMBER_ALL = 'ALL';

function renumberAskState(keptCount: number, otherCount: number): ActiveCommandState {
  return {
    name: 'AUTOWIRENUM',
    step: 0,
    mode: 'ASK',
    prompt: `AUTOWIRENUM: Wire numbers you set yourself: ${keptCount} (kept). Enter = renumber the others (${otherCount}), or choose [Keep/All]:`,
    options: [
      { label: 'Keep my numbers (Enter)', keyword: RENUMBER_KEEP },
      { label: 'Renumber all wires', keyword: RENUMBER_ALL },
    ],
    points: [],
  };
}

/** One Undo step: the other wires get free numbers, or with `all` every wire is numbered again. */
function renumberWires(doc: CadDocument, all: boolean): CommandActionResult {
  const res = autoNumberWireNets(doc, undefined, 1, undefined, { all });
  if (res.count === 0) {
    return {
      nextState: null,
      logs: [historyLineCount(res.kept,
        'AUTOWIRENUM: Nothing to renumber. The 1 wire number you set yourself is kept.',
        'AUTOWIRENUM: Nothing to renumber. All {count} wire numbers you set yourself are kept.')],
    };
  }
  return {
    nextState: null,
    docPatch: (d) => autoNumberWireNets(d, undefined, 1, undefined, { all }).doc,
    pushUndo: true,
    logs: [
      historyLineCount(res.count,
        'AUTOWIRENUM: Renumbered 1 wire {first}…{last} (labels on the drawing updated).',
        'AUTOWIRENUM: Renumbered {count} wires {first}…{last} (labels on the drawing updated).', { first: res.first, last: res.last }),
      ...(res.kept > 0 && !all ? [historyLineCount(res.kept,
        'AUTOWIRENUM: Kept 1 wire number you set yourself.',
        'AUTOWIRENUM: Kept {count} wire numbers you set yourself.')] : []),
      ...(res.skipped.length ? [historyLineCount(res.skipped.length,
        'AUTOWIRENUM: Skipped {numbers}: already on the drawing as text of a wire that is no longer connected.',
        'AUTOWIRENUM: Skipped {numbers}: already on the drawing as text of wires that are no longer connected.', { numbers: res.skipped.join(', ') })] : []),
    ],
  };
}

export function handleSymbolDomainPoint(
  state: ActiveCommandState,
  worldPt: Point2D,
  doc: CadDocument,
  pickTol: number,
): CommandActionResult | null {
  switch (state.name) {
    case 'WALLOPENING': {
      const count = state.numbers?.[0] ?? 0;
      if (state.step === 1 && state.mode === 'WALL') {
        const insId = state.entityIds?.[0];
        const wall = pickBestEntity(doc, worldPt, pickTol, (e) => isWallCandidate(e, doc) && e.id !== insId);
        if (!wall || !insId) return { nextState: state, logs: ['WALLOPENING: Click a wall (MLINE, LINE or PLINE).'] };
        return runWallCut(doc, wall.id, insId, count, worldPt);
      }
      if (state.step === 1 && state.mode === 'PARTNER') {
        const [insId, wallId] = state.entityIds ?? [];
        const face = pickBestEntity(doc, worldPt, pickTol, (e) => (e.type === 'line' || e.type === 'polyline') && isWallCandidate(e, doc));
        if (!insId || !wallId || !face) return { nextState: state, logs: ['WALLOPENING: Click the other face line of the wall (or Esc).'] };
        return runWallCut(doc, wallId, insId, count, state.points[0], { point: worldPt, entityId: face.id });
      }
      if (state.step === 1 && state.mode === 'DOOR') {
        const wallId = state.entityIds?.[0];
        // a click inside the swing area / window outline counts, like door-first
        const ins = pickBestEntity(doc, worldPt, pickTol, (e) => isOpeningSymbol(doc, e)) ?? openingSymbolAround(doc, worldPt);
        if (!ins || !wallId) return { nextState: state, logs: ['WALLOPENING: Click a door or window symbol.'] };
        return runWallCut(doc, wallId, ins.id, count, state.points[0]);
      }
      const pickedIns =
        (pickBestEntity(doc, worldPt, pickTol, (e) => isOpeningSymbol(doc, e)) as InsertEntity | null) ?? openingSymbolAround(doc, worldPt);
      if (pickedIns && isInsertInLineWallOpening(doc, pickedIns.id)) {
        return { nextState: state, logs: ['WALLOPENING: This door/window already has its opening — click another door or window.'] };
      }
      if (pickedIns) {
        const auto = findNearbyMlineWall(doc, insertCenter(pickedIns, doc)) ?? findNearbyLineWall(doc, insertCenter(pickedIns, doc), new Set([pickedIns.id]));
        if (auto) return runWallCut(doc, auto, pickedIns.id, count, undefined, undefined, true);
        return {
          nextState: wallOpeningState(count, 'WALLOPENING: No wall near this door/window — now click the wall to cut:', { step: 1, mode: 'WALL', entityIds: [pickedIns.id] }),
        };
      }
      // A wall click right next to a non-door symbol (socket, sofa, label …) picks the wall when the wall is closer
      const nearestInsert = pickBestEntity(doc, worldPt, pickTol, (e) => e.type === 'insert');
      const wallHit = pickBestEntity(doc, worldPt, pickTol, (e) => isWallCandidate(e, doc));
      const wallFirst =
        wallHit &&
        nearestInsert &&
        entityDistanceToPoint(wallHit, worldPt, doc) < entityDistanceToPoint(nearestInsert, worldPt, doc) - 1e-9;
      if (nearestInsert && !wallFirst) {
        return { nextState: state, logs: ['WALLOPENING: That is not a door or window — click a door or window symbol (or a wall).'] };
      }
      const wall = wallHit;
      if (wall) {
        return {
          nextState: wallOpeningState(count, wall.type === 'mline'
            ? 'WALLOPENING: Now click the door/window to set into this wall:'
            : 'WALLOPENING: Click the door/window for a fixed cut. Use MLINE for an opening that follows the door:', { step: 1, mode: 'DOOR', entityIds: [wall.id], points: [worldPt] }),
        };
      }
      return { nextState: state, logs: ['WALLOPENING: Click a door/window symbol (or a wall). Draw walls with MLINE for openings that follow the door.'] };
    }

    case 'ROOMTAG':
      return roomTagClick(state, worldPt, doc);

    case 'WIREREPORT': {
      if (state.mode !== 'TABLE') return null;
      const tbl = wireTableAt(doc, worldPt);
      if (!tbl) return { nextState: null, logs: ['WIREREPORT: No wires to list. Connect Electrical symbols with WIRECONNECT first.'] };
      const rows = generateElectricalCrossRefReport(doc).wires.length;
      return {
        nextState: null,
        docPatch: (d) => {
          const t = wireTableAt(d, worldPt);
          return t ? { ...d, entities: [...d.entities, { ...t, id: tbl.id }] } : d;
        },
        pushUndo: true,
        selection: new Set([tbl.id]),
        logs: [historyLineCount(rows,
          'WIREREPORT: Wire list placed as a table (1 wire). It is a snapshot — run Wire List again after changes.',
          'WIREREPORT: Wire list placed as a table ({count} wires). It is a snapshot — run Wire List again after changes.')],
      };
    }

    case 'MAKERAIL': {
      if (state.mode === 'NAME') return { nextState: state, logs: [state.prompt] };
      if (state.mode === 'PICK') {
        const line = pickBestEntity(doc, worldPt, pickTol, () => true);
        if (line) return canName(doc, line) ? { nextState: railName(line), selection: new Set([line.id]) }
          : { nextState: state, logs: [railError()] };
      }
      if (!state.points.length) return { nextState: drawRailState(worldPt) };
      const p1 = state.points[0], p2 = railEnd(p1, worldPt);
      const line: LineEntity = { ...makeBaseProps(doc), type: 'line', p1, p2 };
      return canName(doc, line) ? { nextState: railName(line, true) } : { nextState: state, logs: [railError()] };
    }
    case 'WIRECONNECT': {
      const count = state.numbers?.[0] ?? 0;
      const only = pairOnly(state);
      const hit = pickPin(doc, worldPt, pickTol, only);
      if (!hit) {
        return {
          nextState: state,
          logs: [only ? 'WIRECONNECT: Click a pin on the selected symbol' + (only.length > 1 ? 's' : '') + (state.step === 0 && state.pendingText ? ' (Enter = closest pins).' : ' (Esc = cancel).') : doc.entities.some(isRail) ? 'Click a pin or a rail. Enter or Esc finishes.' : 'WIRECONNECT: Click near a pin end of an Electrical symbol.'],
        };
      }
      if ('error' in hit) return { nextState: state, logs: [hit.error] };
      const designators = resolveComponentDesignators(doc);
      const label = hit.rail ? hit.rail.rail.name : pinLabel(doc, hit.id, hit.ref.pinId, designators);
      if (state.step === 0) {
        return {
          nextState: wireState(count, {
            step: 1, wireStart: hit.ref,
            entityIds: only && only.length >= 2 ? [hit.id, ...only.filter(id => id !== hit.id)] : [hit.id],
            mode: hit.ref.pinId,
            points: [hit.point],
            basePoint: hit.point,
            prompt: label + ' → ' + railText(hit.rail ? 'Click a symbol pin. Esc cancels.' : 'Click another pin or a rail. Esc cancels.'),
          }),
        };
      }
      const fromRef = state.wireStart;
      const toRef = hit.ref;
      if (!fromRef || (fromRef.kind === 'rail' && hit.rail)) {
        return { nextState: state, logs: ['Click a symbol pin. Esc cancels.'] };
      }
      if (fromRef.insertId === toRef.insertId && fromRef.pinId === toRef.pinId) {
        return { nextState: state, logs: ['WIRECONNECT: Pick a different pin for the other end.'] };
      }
      const check = connectBlockPinsWithWire(doc, fromRef, toRef);
      if (check.existingWire) {
        return { nextState: state, logs: [historyLine('WIRECONNECT: These pins are already connected by {wire}. Pick a different second pin, or press Enter/Esc to finish.', { wire: check.existingWire.wireNumber })] };
      }
      if (!check.wireNet) return { nextState: state, logs: ['No clear route. Pick another point on the rail or press Esc.'] };
      const source = doc.entities.find(e => e.id === state.entityIds?.[0]);
      const firstLabel = fromRef.kind === 'rail'
        ? source && isRail(source) ? source.rail.name : ''
        : pinLabel(doc, fromRef.insertId, fromRef.pinId, designators);
      return {
        nextState: wireState(count + 1),
        docPatch: (d) => connectBlockPinsWithWire(d, fromRef, toRef).doc,
        pushUndo: true,
        logs: [check.wireNet.from.kind === 'rail'
          ? historyLine('WIRECONNECT: {wire} {from} → {to}.{hidden} Click a pin or a rail. Enter or Esc finishes.', {
              wire: check.wireNet.wireNumber, from: hit.rail ? label : firstLabel, to: hit.rail ? firstLabel : label, hidden: hiddenLayerNote(doc, wireLayerFor(doc).layer),
            })
          : historyLine('WIRECONNECT: {wire} {from} → {to}.{hidden} Click the next first pin, or Enter/Esc when done.', {
              wire: check.wireNet.wireNumber, from: firstLabel, to: label, hidden: hiddenLayerNote(doc, wireLayerFor(doc).layer),
            })],
      };
    }
    default:
      return null;
  }
}

export function handleSymbolDomainInput(
  state: ActiveCommandState,
  rawInput: string,
  doc?: CadDocument,
): CommandActionResult | null {
  if (state.name === 'MAKERAIL' && doc) return railInput(state, doc, rawInput);
  if (state.name === 'WIREREPORT' && state.mode === 'TABLE') {
    if (!rawInput.trim() || /^(DONE|D)$/i.test(rawInput.trim())) return { nextState: null, logs: ['WIREREPORT: Table not placed.'] };
    if (doc && /[,<]/.test(rawInput)) {
      const parsed = parseCadInput(rawInput.trim(), null, null, doc.ucs);
      if (parsed.kind === 'point') return handleSymbolDomainPoint(state, parsed.point, doc, 0);
    }
    return { nextState: state, logs: ['WIREREPORT: Click on the drawing to place the table, or Esc to cancel.'] };
  }
  if (state.name === 'AUTOWIRENUM' && state.mode === 'ASK') {
    const up = rawInput.trim().toUpperCase();
    if (!doc || !doc.wireNets?.length) return { nextState: null };
    if (!up || up === RENUMBER_KEEP || up === 'K') return renumberWires(doc, false);
    if (up === RENUMBER_ALL || up === 'A') return renumberWires(doc, true);
    return { nextState: state, logs: ['AUTOWIRENUM: Press Enter to keep your own numbers, or type ALL to renumber every wire (Esc = cancel).'] };
  }
  if (state.name !== 'WALLOPENING' && state.name !== 'ROOMTAG' && state.name !== 'WIRECONNECT') return null;
  const trimmed = rawInput.trim();
  const up = trimmed.toUpperCase();
  const count = state.numbers?.[0] ?? 0;

  if (state.name === 'ROOMTAG' && state.mode === 'WIDTH') {
    const units = doc?.settings.units ?? 'mm';
    const name = state.pendingText || defaultRoomName();
    if (!trimmed) return { nextState: roomTagState(name, count, 'PICK', units) };
    const widthMatch = /^([+-]?(?:\d+(?:[.,]\d+)?|[.,]\d+))\s*(mm|cm|m|in|"|ft)?$/i.exec(trimmed);
    const v = widthMatch ? Number(widthMatch[1].replace(',', '.')) : NaN;
    const rawUnit = widthMatch?.[2]?.toLowerCase();
    const typedUnit: CadDocument['settings']['units'] =
      rawUnit === '"' || rawUnit === 'in'
        ? 'in'
        : rawUnit === 'mm' || rawUnit === 'cm' || rawUnit === 'm' || rawUnit === 'ft'
          ? rawUnit
          : units;
    const mm = v * mmPerUnit(typedUnit);
    if (!Number.isFinite(v) || v < 0 || mm > ROOM_OPENING_MAX_MM) {
      return { nextState: state, expectText: true, logs: [roomTagLine(roomTagSentence('widthBad', { example: roomLength(DEFAULT_ROOM_OPENING_MM / mmPerUnit(units), units) }))] };
    }
    setRoomTagOpeningMm(mm);
    return {
      nextState: roomTagState(name, count, 'PICK', units),
      logs: [roomTagLine(mm > 0 ? roomTagSentence('widthSet', { width: roomLength(mm / mmPerUnit(units), units) }) : roomTagSentence('widthOff'))],
    };
  }
  if (state.name === 'ROOMTAG' && state.mode === 'NAME') {
    if (up === '_OUTLINE' && state.options.some((option) => option.keyword === '_OUTLINE')) {
      return {
        nextState: { ...state, options: [], numbers: [count, 1], prompt: roomTagLine(roomTagSentence('askNameOutline', { name: state.pendingText ?? '' })) },
        expectText: true,
      };
    }
    const name = trimmed || state.pendingText || defaultRoomName();
    if (doc && state.entityIds && state.entityIds.length > 0) {
      return tagSelectedOutlines(doc, state.entityIds, name, count, state.numbers?.[1] === 1);
    }
    return { nextState: roomTagState(name, count, 'PICK', doc?.settings.units), logs: [roomTagLine(roomTagSentence('nameSet', { name }))] };
  }
  if (state.name === 'WIRECONNECT' && state.mode === 'PAIR' && state.step === 0 && doc && (!trimmed || up === 'AUTO' || up === 'A')) {
    const [idA, idB] = state.entityIds ?? [];
    const [pinA, pinB] = (state.pendingText ?? '').split('\u0000');
    if (idA && idB && pinA && pinB) {
      const fromRef = { insertId: idA, pinId: pinA };
      const toRef = { insertId: idB, pinId: pinB };
      const res = connectBlockPinsWithWire(doc, fromRef, toRef);
      if (res.existingWire) {
        return { nextState: wireState(count), logs: [historyLine('WIRECONNECT: These pins are already connected by {wire}. Click the first pin for a new connection.', { wire: res.existingWire.wireNumber })] };
      }
      if (!res.wireNet) return { nextState: wireState(count), logs: ['WIRECONNECT: Connection failed.'] };
      const designators = resolveComponentDesignators(doc);
      const isBusy = (r: { insertId: string; pinId: string }) =>
        (doc.wireNets ?? []).some((n) => [n.from, n.to].some((x) => x.insertId === r.insertId && x.pinId === r.pinId));
      const which = isBusy(fromRef) || isBusy(toRef) ? historyPart('closest pins — already wired, no free pair was left') : historyPart('closest free pins');
      return {
        nextState: wireState(count + 1),
        docPatch: (d) => connectBlockPinsWithWire(d, fromRef, toRef).doc,
        pushUndo: true,
        logs: [
          historyLine('WIRECONNECT: {wire} {from} → {to} ({which}).{hidden} Click more pins, or Enter/Esc when done.', {
            wire: res.wireNet.wireNumber,
            from: pinLabel(doc, idA, pinA, designators),
            to: pinLabel(doc, idB, pinB, designators),
            which,
            hidden: hiddenLayerNote(doc, wireLayerFor(doc).layer),
          }),
        ],
      };
    }
  }
  if (state.name === 'ROOMTAG' && (!trimmed || up === 'DONE' || up === 'D')) {
    return { nextState: null, logs: [roomTagLine(count === 1 ? roomTagSentence('done1') : roomTagSentence('doneN', { count }))] };
  }
  if (!trimmed || up === 'DONE' || up === 'D') {
    const what =
      state.name === 'WALLOPENING'
        ? historyCount(count, '1 opening', '{count} openings')
        : state.name === 'ROOMTAG'
          ? historyCount(count, '1 room tag', '{count} room tags')
          : historyCount(count, '1 wire', '{count} wires');
    return { nextState: null, logs: [historyLine('{cmd}: Done ({what}).', { cmd: state.name, what })] };
  }
  if (state.name === 'ROOMTAG') {
    // Typed coordinates ("x,y", "@dx,dy", polar, UCS-aware) are a point inside the room; a lone number
    // ("101") or a word is a room name
    if (doc && /[,<]/.test(trimmed)) {
      const parsed = parseCadInput(trimmed, state.basePoint ?? null, null, doc.ucs);
      if (parsed.kind === 'point') return handleSymbolDomainPoint(state, parsed.point, doc, 0);
    }
    if (up === 'N' || up === 'NAME') {
      return { nextState: roomTagState(state.pendingText || defaultRoomName(), count, 'NAME', doc?.settings.units), expectText: true };
    }
    if (up === 'W') {
      return { nextState: roomTagState(state.pendingText || defaultRoomName(), count, 'WIDTH', doc?.settings.units), expectText: true };
    }
    // Any other text names the next room ("Kitchen", "Stue" …)
    return { nextState: roomTagState(trimmed, count, 'PICK', doc?.settings.units), logs: [roomTagLine(roomTagSentence('nameSet', { name: trimmed }))] };
  }
  return { nextState: state, logs: [historyLine('{cmd}: Click on the drawing, or press Enter/Esc when done.', { cmd: state.name })] };
}

const PIN_HILITE = '#f59e0b';

function pinMarker(doc: CadDocument, center: Point2D, r: number): CadEntity {
  return { ...makeBaseProps(doc), color: PIN_HILITE, type: 'circle', center: { ...center }, radius: r };
}

/** Wire list table ghost per drawing state (built once per document revision, moved with the cursor). */
const wireTableGhostCache = new WeakMap<CadDocument, CadEntity | null>();

function wireTableAt(doc: CadDocument, p: Point2D): CadEntity | null {
  const rep = generateElectricalCrossRefReport(doc);
  return rep.wires.length > 0 ? wireReportToTableEntity(rep, doc, p) : null;
}

/** WIREREPORT → "Place table on drawing": pick the table's insertion point on the canvas (ghost follows). */
export function createWireTablePlacementState(): ActiveCommandState {
  return {
    name: 'WIREREPORT',
    step: 1,
    mode: 'TABLE',
    prompt: 'WIREREPORT: Click where the wire list table goes (its top-left corner) · Esc = cancel:',
    options: [],
    points: [],
  };
}

/** Live feedback: WIRECONNECT pin highlight + the real wire route; WIREREPORT table ghost. */
export function computeSymbolDomainPreview(state: ActiveCommandState, cursor: Point2D, doc: CadDocument, viewZoom?: number): CommandPreview | null {
  if (state.name === 'MAKERAIL' && state.points.length) {
    const p1 = state.points[0], p2 = state.points[1] ?? railEnd(p1, cursor);
    return { entities: [], rubberBands: [{ p1, p2, color: PIN_HILITE, dashed: false }] };
  }
  if (state.name === 'WIREREPORT' && state.mode === 'TABLE') {
    let ghost = wireTableGhostCache.get(doc);
    if (ghost === undefined) {
      ghost = wireTableAt(doc, pt(0, 0));
      wireTableGhostCache.set(doc, ghost);
    }
    if (!ghost || ghost.type !== 'table') return null;
    return { entities: [{ ...ghost, position: { x: cursor.x, y: cursor.y } }], rubberBands: [] };
  }
  if (state.name === 'ROOMTAG') {
    const marks = state.roomTagMarks;
    if (!marks) return null;
    const zoom = Math.max(viewZoom ?? doc.camera?.zoom ?? 1, 1e-6);
    const ring = (p: Point2D, color: string): CadEntity => ({ ...makeBaseProps(doc), color, type: 'circle', center: { ...p }, radius: 7 / zoom });
    const entities: CadEntity[] = [];
    const rubberBands: CommandPreview['rubberBands'] = [];
    for (const [a, b] of marks.closed) rubberBands.push({ p1: a, p2: b, color: ROOM_CLOSED, dashed: true });
    for (const [a, b] of marks.gaps) {
      rubberBands.push({ p1: a, p2: b, color: ROOM_GAP, dashed: true });
      entities.push(ring(a, ROOM_GAP), ring(b, ROOM_GAP));
    }
    for (const p of marks.ends) entities.push(ring(p, ROOM_GAP));
    return { entities, rubberBands };
  }
  if (state.name !== 'WIRECONNECT') return null;
  // the zoom of the view under the cursor (split viewports), exactly as the click computes its pick box
  const zoom = Math.max(viewZoom ?? doc.camera?.zoom ?? 1, 1e-6);
  const r = 5 / zoom;
  const entities: CadEntity[] = [];
  const rubberBands: CommandPreview['rubberBands'] = [];
  // Same resolver and pick box as the click (10 px), incl. "symbol body → its nearest pin": the lit pin
  // and the ghost route are exactly the wire a click there draws
  const picked = pickPin(doc, cursor, 10 / zoom, pairOnly(state));
  const hover = picked && !('error' in picked) ? picked : null;
  if (hover) entities.push(pinMarker(doc, hover.point, r));
  if (state.step === 1 && state.points[0]) {
    const start = state.points[0];
    entities.push(pinMarker(doc, start, r));
    const end = hover?.point ?? cursor;
    if (dist(start, end) > 1e-9) {
      const first = state.wireStart;
      const rA = first && resolveBlockPinWorldPosition(doc, first);
      const route = hover && first ? wireRoute(doc, first, hover.ref)
        : buildOrthogonalRoute(start, end, rA?.direction, undefined, doc.settings.units);
      for (let i = 0; i + 1 < route.length; i++) rubberBands.push({ p1: route[i], p2: route[i + 1], color: PIN_HILITE, dashed: true });
    }
  }
  return { entities, rubberBands };
}
