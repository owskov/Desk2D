/**
 * Smart domain tools of the `symbol_library` preview group (FR-042 / FR-044):
 * WALLOPENING, ROOMTAG, WIRECONNECT, AUTOWIRENUM and WIREREPORT.
 *
 * Kept in its own module so the shared command runners only delegate here. All three pick tools
 * run continuously (stamp/connect again until Esc or Enter), accept noun-first selections, and
 * give a live preview where it helps (pin highlight + rubber band for WIRECONNECT).
 */
import { dist, Point2D, pt } from '@geom/index';
import {
  CadDocument,
  CadEntity,
  InsertEntity,
  isEntityLocked,
  isEntityVisible,
  makeBaseProps,
  mmPerUnit,
  pickBestEntity,
  readAppLanguage,
  resolveCommandName,
} from '@core/index';
import {
  autoNumberWireNets,
  chooseBestPinPair,
  connectBlockPinsWithWire,
  createRoomAreaTag,
  currentOpeningCenter,
  cutOpeningInLineWall,
  isInsertInLineWallOpening,
  findNearestBlockPin,
  findPinNearPoint,
  generateElectricalCrossRefReport,
  insertSmartWallOpening,
  resolveComponentDesignators,
  resolvePinOnInsert,
} from '@niche/index';
import type { ActiveCommandState, CommandActionResult, CommandPreview } from './commandRunner';

export const SYMBOL_DOMAIN_COMMANDS = new Set(['WALLOPENING', 'ROOMTAG', 'WIRECONNECT', 'AUTOWIRENUM', 'WIREREPORT']);

const DONE_CHIP = { label: 'Done (Enter)', keyword: 'DONE' };

/** Keywords each interactive state understands (anything else that is a command name interrupts it). */
const STATE_KEYWORDS: Record<string, ReadonlySet<string>> = {
  WALLOPENING: new Set(['DONE', 'D']),
  ROOMTAG: new Set(['DONE', 'D', 'N', 'NAME']),
  WIRECONNECT: new Set(['DONE', 'D']),
  PLACEBLOCK: new Set(['DONE', 'D', 'R', 'R90', 'R-90', 'R270', 'A', 'ANGLE', 'ROTATE', 'S', 'SCALE', 'F', 'FLIP']),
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
  const keywords = STATE_KEYWORDS[state.name];
  if (!keywords) return null;
  // Typed text in ROOMTAG is always a room name ("Area", "Copy" …): finish with Enter/Esc, then type a command
  if (state.name === 'ROOMTAG') return null;
  if (state.name === 'PLACEBLOCK' && (state.mode === 'ROTATE_INPUT' || state.mode === 'SCALE_INPUT')) return null;
  const up = rawInput.trim().toUpperCase();
  if (!up || keywords.has(up) || /^[-+@\d.(]/.test(up)) return null;
  return resolveCommandName(up, customAliases);
}

function useDecimalComma(): boolean {
  try {
    return readAppLanguage() === 'da';
  } catch {
    return false;
  }
}

function defaultRoomName(): string {
  return useDecimalComma() ? 'Rum' : 'Room';
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

// ---------------------------------------------------------------------------------------------
// WALLOPENING
// ---------------------------------------------------------------------------------------------

function isWallCandidate(e: CadEntity, doc?: CadDocument): boolean {
  if (e.type !== 'mline' && e.type !== 'line' && e.type !== 'polyline') return false;
  return !doc || (isEntityVisible(e, doc) && !isEntityLocked(e, doc));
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

const OPENING_NAME_RE = /(DOOR|WINDOW|OPENING|DØR|VINDUE)/i;

/**
 * Real wall openings only: doors/windows (built-in or a block named like one, or one that defines its
 * wall centre line). Furniture, title blocks, bolts and electrical symbols are never set into a wall.
 */
export function isOpeningSymbol(doc: CadDocument, e: CadEntity): boolean {
  if (e.type !== 'insert' || !isEntityVisible(e, doc)) return false;
  const blk = doc.blocks[e.blockName];
  if (!blk || blk.connectionPins?.length) return false;
  return blk.wallCenterY !== undefined || OPENING_NAME_RE.test(e.blockName) || OPENING_NAME_RE.test(blk.description ?? '');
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
): CommandActionResult {
  const wall = doc.entities.find((e) => e.id === wallId);
  if (!wall) return { nextState: wallOpeningState(count), logs: ['WALLOPENING: That wall no longer exists.'] };
  if (!isWallCandidate(wall, doc)) return { nextState: wallOpeningState(count), logs: ['WALLOPENING: That wall is on a hidden or locked layer.'] };
  if (wall.type === 'mline') {
    const check = insertSmartWallOpening(doc, wallId, insId);
    if (!check.aligned) return { nextState: wallOpeningState(count), logs: ['WALLOPENING: Could not align the door/window to that wall.'] };
    return {
      nextState: wallOpeningState(count + 1),
      docPatch: (d) => insertSmartWallOpening(d, wallId, insId).doc,
      pushUndo: true,
      selection: new Set([insId]),
      logs: ['WALLOPENING: Door/window centred in the MLINE wall and opening cut (it follows the door on MOVE and closes on delete).'],
    };
  }
  const check = cutOpeningInLineWall(doc, wallId, insId, pickPt);
  if (check.alreadyOpen) return { nextState: wallOpeningState(count), logs: ['WALLOPENING: This door/window already has its opening.'] };
  if (!check.aligned) return { nextState: wallOpeningState(count), logs: [`WALLOPENING: ${check.reason ?? 'Could not cut that LINE/PLINE wall.'}`] };
  return {
    nextState: wallOpeningState(count + 1),
    docPatch: (d) => cutOpeningInLineWall(d, wallId, insId, pickPt).doc,
    pushUndo: true,
    selection: new Set([insId]),
    logs: [
      check.partnerFound
        ? 'WALLOPENING: Opening cut in the LINE/PLINE wall (both faces + jambs). Note: unlike MLINE walls this cut is fixed — it does not follow the door if you move it.'
        : 'WALLOPENING: Only one wall line found — cut that line. Tip: draw walls with MLINE for openings that follow the door.',
    ],
  };
}

// ---------------------------------------------------------------------------------------------
// ROOMTAG
// ---------------------------------------------------------------------------------------------

function roomTagState(name: string, count: number, mode: 'PICK' | 'NAME' = 'PICK'): ActiveCommandState {
  return {
    name: 'ROOMTAG',
    step: 0,
    mode,
    pendingText: name,
    prompt:
      mode === 'NAME'
        ? `ROOMTAG: Type the room name <${name}>:`
        : `ROOMTAG "${name}"${count > 0 ? ` (${count} tagged)` : ''}: Click inside a room · type a new name (e.g. Kitchen) or N · Enter/Esc = done:`,
    options: mode === 'NAME' ? [] : [{ label: 'Name…', keyword: 'N' }, DONE_CHIP],
    points: [],
    numbers: [count],
  };
}

// ---------------------------------------------------------------------------------------------
// WIRECONNECT
// ---------------------------------------------------------------------------------------------

function wireState(count: number, extra?: Partial<ActiveCommandState>): ActiveCommandState {
  return {
    name: 'WIRECONNECT',
    step: 0,
    prompt: `WIRECONNECT${count > 0 ? ` (${plural(count, 'wire', 'wires')})` : ''}: Click the FIRST pin (pin ends light up) · Enter/Esc = done:`,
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
function pickPin(doc: CadDocument, worldPt: Point2D, pickTol: number): { insertId: string; pinId: string; point: Point2D } | { error: string } | null {
  const near = findPinNearPoint(doc, worldPt, pickTol * PIN_PICK_FACTOR);
  if (near) return near;
  const ins = pickBestEntity(doc, worldPt, pickTol, (e) => e.type === 'insert') as InsertEntity | null;
  if (!ins) return null;
  const blk = doc.blocks[ins.blockName];
  if (!blk?.connectionPins || blk.connectionPins.length === 0) {
    return { error: `WIRECONNECT: "${ins.blockName}" has no connection pins. Use the Electrical symbols from the Symbol Library.` };
  }
  const pinId = findNearestBlockPin(doc, ins.id, worldPt);
  if (!pinId) return null;
  const r = resolvePinOnInsert(doc, ins, pinId, true);
  return r ? { insertId: ins.id, pinId, point: r.point } : null;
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
          const res = runWallCut(doc, auto, ins.id, 0);
          // Already cut / not cuttable: start verb-first instead of a dead end
          return res.docPatch ? res : { nextState: wallOpeningState(0), logs: res.logs };
        }
        return {
          nextState: wallOpeningState(0, 'WALLOPENING: No wall near the selected door/window — click the wall to cut:', { step: 1, mode: 'WALL', entityIds: [ins.id] }),
        };
      }
      return { nextState: wallOpeningState(0) };
    }
    case 'ROOMTAG':
      return { nextState: roomTagState(defaultRoomName(), 0) };
    case 'WIRECONNECT': {
      const selInserts = doc.entities.filter((e): e is InsertEntity => selectedIds.has(e.id) && e.type === 'insert');
      if (selInserts.length >= 2) {
        const pair = chooseBestPinPair(doc, selInserts[0].id, selInserts[1].id);
        if (!pair) {
          return {
            nextState: null,
            logs: ['WIRECONNECT: Selected symbols need connection pins (use the Electrical symbols from the Symbol Library).'],
          };
        }
        const res = connectBlockPinsWithWire(doc, pair.from, pair.to);
        if (!res.wireNet) return { nextState: null, logs: ['WIRECONNECT: Failed to connect pins.'] };
        const designators = resolveComponentDesignators(doc);
        return {
          nextState: wireState(1),
          docPatch: (d) => connectBlockPinsWithWire(d, pair.from, pair.to).doc,
          pushUndo: true,
          selection: new Set(),
          logs: [
            `WIRECONNECT: Connected ${componentLabel(doc, pair.from.insertId, designators)}:${pair.from.pinId} → ${componentLabel(doc, pair.to.insertId, designators)}:${pair.to.pinId} (${res.wireNet.wireNumber}) — the closest free pins.`,
            'WIRECONNECT: Wrong pins? Ctrl+Z, then click the exact pin ends. Click more pins to add wires, Enter/Esc when done.',
          ],
        };
      }
      return { nextState: wireState(0) };
    }
    case 'AUTOWIRENUM': {
      const res = autoNumberWireNets(doc);
      if (res.count === 0) {
        return { nextState: null, logs: ['AUTOWIRENUM: No wires yet. Connect Electrical symbols with WIRECONNECT first.'] };
      }
      return {
        nextState: null,
        docPatch: (d) => autoNumberWireNets(d).doc,
        pushUndo: true,
        logs: [`AUTOWIRENUM: Renumbered ${plural(res.count, 'wire', 'wires')} W001…W${String(res.count).padStart(3, '0')} (labels on the drawing updated).`],
      };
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
                `WIREREPORT: ${plural(rep.wires.length, 'wire', 'wires')} — opened the wire list (table + CSV).`,
                ...rep.wires.map((w) => `  ${w.wireNumber}: ${w.fromComponent}:${w.fromPin} → ${w.toComponent}:${w.toPin}${w.signal ? ` (${w.signal})` : ''}`),
              ],
      };
    }
    default:
      return null;
  }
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
      if (state.step === 1 && state.mode === 'DOOR') {
        const wallId = state.entityIds?.[0];
        const ins = pickBestEntity(doc, worldPt, pickTol, (e) => isOpeningSymbol(doc, e));
        if (!ins || !wallId) return { nextState: state, logs: ['WALLOPENING: Click a door or window symbol.'] };
        return runWallCut(doc, wallId, ins.id, count, state.points[0]);
      }
      const ins = pickBestEntity(doc, worldPt, pickTol, (e) => isOpeningSymbol(doc, e)) as InsertEntity | null;
      if (ins && isInsertInLineWallOpening(doc, ins.id)) {
        return { nextState: state, logs: ['WALLOPENING: This door/window already has its opening — click another door or window.'] };
      }
      if (ins) {
        const auto = findNearbyMlineWall(doc, insertCenter(ins, doc)) ?? findNearbyLineWall(doc, insertCenter(ins, doc), new Set([ins.id]));
        if (auto) return runWallCut(doc, auto, ins.id, count);
        return {
          nextState: wallOpeningState(count, 'WALLOPENING: No wall near this door/window — now click the wall to cut:', { step: 1, mode: 'WALL', entityIds: [ins.id] }),
        };
      }
      const other = pickBestEntity(doc, worldPt, pickTol, (e) => e.type === 'insert');
      if (other) {
        return { nextState: state, logs: ['WALLOPENING: That is not a door or window — click a door or window symbol (or a wall).'] };
      }
      const wall = pickBestEntity(doc, worldPt, pickTol, (e) => isWallCandidate(e, doc));
      if (wall) {
        return {
          nextState: wallOpeningState(count, 'WALLOPENING: Now click the door/window to set into this wall:', { step: 1, mode: 'DOOR', entityIds: [wall.id], points: [worldPt] }),
        };
      }
      return { nextState: state, logs: ['WALLOPENING: Click a door/window symbol (or a wall). Draw walls with MLINE for openings that follow the door.'] };
    }

    case 'ROOMTAG': {
      const name = state.pendingText || defaultRoomName();
      const count = state.numbers?.[0] ?? 0;
      const opts = { decimalComma: useDecimalComma() };
      const res = createRoomAreaTag(doc, worldPt, name, opts);
      if (!res.tagEntity) {
        return { nextState: state, logs: ['ROOMTAG: No closed room found here. Click inside an area closed by walls/lines (check for gaps).'] };
      }
      return {
        nextState: roomTagState(name, count + 1),
        docPatch: (d) => createRoomAreaTag(d, worldPt, name, opts).doc,
        pushUndo: true,
        logs: [`ROOMTAG: Tagged "${name}" — ${res.formattedArea}. Type the next room name or click another room.`],
      };
    }

    case 'WIRECONNECT': {
      const count = state.numbers?.[0] ?? 0;
      const hit = pickPin(doc, worldPt, pickTol);
      if (!hit) return { nextState: state, logs: ['WIRECONNECT: Click near a pin end of an Electrical symbol.'] };
      if ('error' in hit) return { nextState: state, logs: [hit.error] };
      const designators = resolveComponentDesignators(doc);
      const label = `${componentLabel(doc, hit.insertId, designators)}:${hit.pinId}`;
      if (state.step === 0) {
        return {
          nextState: wireState(count, {
            step: 1,
            entityIds: [hit.insertId],
            mode: hit.pinId,
            points: [hit.point],
            basePoint: hit.point,
            prompt: `WIRECONNECT (from ${label}): Click the SECOND pin · Esc = cancel this wire:`,
          }),
        };
      }
      const idA = state.entityIds?.[0];
      const pinA = state.mode;
      if (!idA || !pinA || (idA === hit.insertId && pinA === hit.pinId)) {
        return { nextState: state, logs: ['WIRECONNECT: Pick a different pin for the other end.'] };
      }
      const fromRef = { insertId: idA, pinId: pinA };
      const toRef = { insertId: hit.insertId, pinId: hit.pinId };
      const check = connectBlockPinsWithWire(doc, fromRef, toRef);
      if (!check.wireNet) return { nextState: wireState(count), logs: ['WIRECONNECT: Connection failed.'] };
      return {
        nextState: wireState(count + 1),
        docPatch: (d) => connectBlockPinsWithWire(d, fromRef, toRef).doc,
        pushUndo: true,
        logs: [`WIRECONNECT: ${check.wireNet.wireNumber} ${componentLabel(doc, idA, designators)}:${pinA} → ${label}. Click the next first pin, or Enter/Esc when done.`],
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
  if (state.name !== 'WALLOPENING' && state.name !== 'ROOMTAG' && state.name !== 'WIRECONNECT') return null;
  const trimmed = rawInput.trim();
  const up = trimmed.toUpperCase();
  const count = state.numbers?.[0] ?? 0;

  if (state.name === 'ROOMTAG' && state.mode === 'NAME') {
    const name = trimmed || state.pendingText || defaultRoomName();
    return { nextState: roomTagState(name, count), logs: [`ROOMTAG: Room name set to "${name}". Click inside the room.`] };
  }
  if (!trimmed || up === 'DONE' || up === 'D') {
    const what =
      state.name === 'WALLOPENING'
        ? plural(count, 'opening', 'openings')
        : state.name === 'ROOMTAG'
          ? plural(count, 'room tag', 'room tags')
          : plural(count, 'wire', 'wires');
    return { nextState: null, logs: [`${state.name}: Done (${what}).`] };
  }
  if (state.name === 'ROOMTAG') {
    const xy = /^\s*(-?\d+(?:\.\d+)?)\s*[,;]\s*(-?\d+(?:\.\d+)?)\s*$/.exec(trimmed);
    if (xy && doc) {
      // Typed "x,y" is a point inside the room, never a room name
      return handleSymbolDomainPoint(state, pt(Number(xy[1]), Number(xy[2])), doc, 0);
    }
    if (up === 'N' || up === 'NAME') {
      return { nextState: roomTagState(state.pendingText || defaultRoomName(), count, 'NAME'), expectText: true };
    }
    // Any other text names the next room ("Kitchen", "Stue" …)
    return { nextState: roomTagState(trimmed, count), logs: [`ROOMTAG: Room name set to "${trimmed}". Click inside the room.`] };
  }
  return { nextState: state, logs: [`${state.name}: Click on the drawing, or press Enter/Esc when done.`] };
}

const PIN_HILITE = '#f59e0b';

function pinMarker(doc: CadDocument, center: Point2D, r: number): CadEntity {
  return { ...makeBaseProps(doc), color: PIN_HILITE, type: 'circle', center: { ...center }, radius: r };
}

/** Live WIRECONNECT feedback: highlight the pin under the cursor and rubber-band from the first pin. */
export function computeSymbolDomainPreview(state: ActiveCommandState, cursor: Point2D, doc: CadDocument): CommandPreview | null {
  if (state.name !== 'WIRECONNECT') return null;
  const zoom = Math.max(doc.camera?.zoom ?? 1, 1e-9);
  const tol = 16 / zoom;
  const r = 5 / zoom;
  const entities: CadEntity[] = [];
  const rubberBands: CommandPreview['rubberBands'] = [];
  const hover = findPinNearPoint(doc, cursor, tol);
  if (hover) entities.push(pinMarker(doc, hover.point, r));
  if (state.step === 1 && state.points[0]) {
    const start = state.points[0];
    entities.push(pinMarker(doc, start, r));
    const end = hover && !(hover.insertId === state.entityIds?.[0] && hover.pinId === state.mode) ? hover.point : cursor;
    if (dist(start, end) > 1e-9) {
      if (Math.abs(start.x - end.x) > 1e-9 && Math.abs(start.y - end.y) > 1e-9) {
        const midX = (start.x + end.x) / 2;
        rubberBands.push(
          { p1: start, p2: pt(midX, start.y), color: PIN_HILITE, dashed: true },
          { p1: pt(midX, start.y), p2: pt(midX, end.y), color: PIN_HILITE, dashed: true },
          { p1: pt(midX, end.y), p2: end, color: PIN_HILITE, dashed: true },
        );
      } else {
        rubberBands.push({ p1: start, p2: end, color: PIN_HILITE, dashed: true });
      }
    }
  }
  return { entities, rubberBands };
}
