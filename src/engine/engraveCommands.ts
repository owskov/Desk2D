/**
 * ENGRAVETEXT (open the Engrave studio) and ENGRAVEPLACE (canvas placement of one engraving text with
 * ghost preview + OSNAP) — feature group `dxf_engrave_filename`.
 */
import type { Point2D } from '@geom/index';
import { aciToHex, createId, parseAngleExpr, type CadDocument, type CadEntity } from '@core/index';
import {
  applyEngravePlan,
  engraveColour,
  engravePen,
  planEngraving,
  sanitizeEngraveProfile,
  type EngraveFrameConfirmation,
  type EngraveMarksConfirmation,
  type EngraveProfile,
} from '@cam/engraveText';
import type { ActiveCommandState, CommandActionResult, CommandPreview } from './commandRunner';

export const ENGRAVE_PLACE_COMMAND = 'ENGRAVEPLACE';

export interface EngravePlacePayload {
  fileName: string;
  text: string;
  subText: string;
  profile: EngraveProfile;
  /** Noun-first restriction carried over from the studio. */
  entityIds?: string[];
  /** Main-line height (drawing units) shown in the studio; may still shrink to the minimum at the clicked spot. */
  height?: number;
  /** Optional per-file preferred height in mm (overrides `profile.textHeightMm` when larger than the profile height). */
  heightOverrideMm?: number;
  /** Rotation shown in the studio (degrees); the canvas ghost starts with it. */
  rotationDeg?: number;
  /** The user confirmed the closed shapes on the engraving layer are marks, not cuts (studio row). */
  marksOk?: EngraveMarksConfirmation;
  /** The one closed shape the user confirmed as a reference frame (layer + its objects). */
  frameOk?: EngraveFrameConfirmation;
  /** Engraving this row already added (Replace off): not an obstacle. */
  ownIds?: string[];
}

function readPayload(state: ActiveCommandState): EngravePlacePayload | null {
  try {
    const raw = JSON.parse(state.pendingText ?? '') as Partial<EngravePlacePayload>;
    if (typeof raw.text !== 'string') return null;
    return {
      fileName: typeof raw.fileName === 'string' ? raw.fileName : 'Drawing',
      text: raw.text,
      subText: typeof raw.subText === 'string' ? raw.subText : '',
      profile: sanitizeEngraveProfile(raw.profile),
      entityIds: Array.isArray(raw.entityIds) ? raw.entityIds.filter((x): x is string => typeof x === 'string') : undefined,
      rotationDeg: typeof raw.rotationDeg === 'number' && Number.isFinite(raw.rotationDeg) ? raw.rotationDeg : undefined,
      height: typeof raw.height === 'number' && Number.isFinite(raw.height) && raw.height > 0 ? raw.height : undefined,
      heightOverrideMm:
        typeof raw.heightOverrideMm === 'number' && Number.isFinite(raw.heightOverrideMm) && raw.heightOverrideMm > 0
          ? raw.heightOverrideMm
          : undefined,
      marksOk:
        raw.marksOk && typeof raw.marksOk.layer === 'string' && Array.isArray(raw.marksOk.ids)
          ? { layer: raw.marksOk.layer, ids: raw.marksOk.ids.filter((x): x is string => typeof x === 'string') }
          : undefined,
      frameOk:
        raw.frameOk && typeof raw.frameOk.layer === 'string' && Array.isArray(raw.frameOk.ids)
          ? {
              layer: raw.frameOk.layer,
              ids: raw.frameOk.ids.filter((x): x is string => typeof x === 'string'),
              ...(typeof raw.frameOk.signature === 'string' ? { signature: raw.frameOk.signature } : {}),
              ...(raw.frameOk.keepOuter === true ? { keepOuter: true as const } : {}),
            }
          : undefined,
      ownIds: Array.isArray(raw.ownIds) ? raw.ownIds.filter((x): x is string => typeof x === 'string') : undefined,
    };
  } catch {
    return null;
  }
}

function promptFor(p: EngravePlacePayload, rotDeg: number): string {
  return `ENGRAVE: Click inside the part to place "${p.text}${p.subText ? ` / ${p.subText}` : ''}" (rot ${rotDeg}°) [Rotate +90°/Cancel]:`;
}

export function createEngravePlaceState(payload: EngravePlacePayload, rotationDeg = payload.rotationDeg ?? 0): ActiveCommandState {
  return {
    name: ENGRAVE_PLACE_COMMAND,
    step: 0,
    prompt: promptFor(payload, rotationDeg),
    options: [
      { label: 'Rotate +90°', keyword: 'R' },
      { label: 'Cancel', keyword: 'C' },
    ],
    points: [],
    pendingText: JSON.stringify(payload),
    numbers: [rotationDeg],
  };
}

function planAt(doc: CadDocument, p: EngravePlacePayload, center: Point2D, rotDeg: number) {
  return planEngraving(
    doc,
    {
      fileName: p.fileName,
      index: 1,
      textOverride: p.text,
      subTextOverride: p.subText,
      heightOverrideMm: p.heightOverrideMm,
      manual: { center, rotationDeg: rotDeg, height: p.height },
      entityIds: p.entityIds,
      marksOk: p.marksOk,
      frameOk: p.frameOk,
      ownIds: p.ownIds,
    },
    p.profile,
  );
}

/** `ENGRAVETEXT` / `ENGRAVE`: open the studio (noun-first passes the selection on via `dialogTab`). */
export function tryStartEngraveCommand(name: string, doc: CadDocument, selectedIds: ReadonlySet<string>): CommandActionResult | null {
  if (name !== 'ENGRAVETEXT') return null;
  if (doc.activeSpace !== 'model') {
    return { nextState: null, rejected: true, logs: ['ENGRAVETEXT: Switch to Model Space first (engraving text is placed on the part in Model Space).'] };
  }
  const sel = [...selectedIds].filter((id) => doc.entities.some((e) => e.id === id));
  return {
    nextState: null,
    openDialog: 'engrave',
    dialogTab: sel.length > 0 ? 'selection' : undefined,
    logs: [
      sel.length > 0
        ? `ENGRAVETEXT: Engrave studio opened for the ${sel.length} selected ${sel.length === 1 ? 'object' : 'objects'} — add more files for a batch.`
        : 'ENGRAVETEXT: Engrave studio opened for the open drawing — add files (or a folder) for a batch.',
    ],
  };
}

/** The last committed canvas placement (read once by the parked studio so exploded lines keep their real rotation). */
let lastPlacement: { rotationDeg: number; height: number; center: Point2D } | null = null;
export function takeLastEngravePlacement(): { rotationDeg: number; height: number; center: Point2D } | null {
  const p = lastPlacement;
  lastPlacement = null;
  return p;
}

export function tryHandleEngravePoint(state: ActiveCommandState, worldPt: Point2D, doc: CadDocument): CommandActionResult | null {
  if (state.name !== ENGRAVE_PLACE_COMMAND) return null;
  const p = readPayload(state);
  if (!p) return { nextState: null, logs: ['ENGRAVE: Placement data lost — open ENGRAVETEXT again.'] };
  const rotDeg = state.numbers?.[0] ?? 0;
  const plan = planAt(doc, p, worldPt, rotDeg);
  const at = `(${worldPt.x.toFixed(2)}, ${worldPt.y.toFixed(2)})`;
  if (!plan.fits) {
    // A red ghost is never committed: the command stays active so the user can click a free spot.
    return {
      nextState: state,
      logs: [
        `ENGRAVE: Not placed at ${at} — ${plan.warnings.join(' ')} Click a spot where the box is green, type R to rotate, or Esc to cancel.`,
      ],
    };
  }
  lastPlacement = { rotationDeg: plan.rotationDeg, height: plan.height, center: { x: plan.center.x, y: plan.center.y } };
  const shrunk = p.height !== undefined && plan.height < p.height - 1e-9;
  const logs = [
    `ENGRAVE: Placed "${plan.text}${plan.subText ? ` / ${plan.subText}` : ''}" on layer ${p.profile.layer} (pen ${engravePen(doc, p.profile)}) at ${at}, rot ${rotDeg}°${shrunk ? ' (shrunk to keep the margin)' : ''}. Ctrl+Z undoes it.`,
  ];
  return {
    nextState: null,
    pushUndo: true,
    docPatch: (d) => applyEngravePlan(d, planAt(d, p, worldPt, rotDeg), p.profile).doc,
    logs,
  };
}

export function tryHandleEngraveInput(state: ActiveCommandState, rawInput: string): CommandActionResult | null {
  if (state.name !== ENGRAVE_PLACE_COMMAND) return null;
  const p = readPayload(state);
  if (!p) return { nextState: null, logs: ['ENGRAVE: Cancelled.'] };
  const up = rawInput.trim().toUpperCase();
  const rotDeg = state.numbers?.[0] ?? 0;
  if (up === 'R' || up === 'R90' || up === 'ROTATE') {
    let next = rotDeg + 90;
    while (next > 180) next -= 360;
    return { nextState: { ...state, numbers: [next], prompt: promptFor(p, next) }, logs: [`ENGRAVE: Rotation ${next}°.`] };
  }
  if (up === 'C' || up === 'CANCEL' || up === '' || up === 'DONE') {
    return { nextState: null, logs: ['ENGRAVE: Cancelled — nothing was added.'] };
  }
  // Degrees as everywhere else: 45-1/2 is 44.5 (vinkel-broek-og-valg-01).
  const deg = parseAngleExpr(up.replace(/^R/, '')) ?? NaN;
  if (Number.isFinite(deg) && up.length > 0) {
    return { nextState: { ...state, numbers: [deg], prompt: promptFor(p, deg) }, logs: [`ENGRAVE: Rotation ${deg}°.`] };
  }
  return { nextState: state, logs: ['ENGRAVE: Click inside the part, type R to rotate +90°, a number for the angle, or Esc to cancel.'] };
}

/** Live ghost of the single-line text in the pen colour, with a red outline when it would hit an edge/hole. */
export function tryComputeEngravePreview(state: ActiveCommandState, cursor: Point2D, doc: CadDocument): CommandPreview | null {
  if (state.name !== ENGRAVE_PLACE_COMMAND) return null;
  const p = readPayload(state);
  if (!p) return { entities: [], rubberBands: [] };
  const plan = planAt(doc, p, cursor, state.numbers?.[0] ?? 0);
  const color = engraveColour(doc, p.profile).color;
  const entities: CadEntity[] = plan.strokes
    .filter((s) => s.length >= 2)
    .map(
      (s) =>
        ({
          id: createId('ghost'),
          type: 'polyline',
          layer: p.profile.layer,
          color,
          linetype: 'CONTINUOUS',
          lineweight: -1,
          ltscale: 1,
          visible: true,
          vertices: s.map((q) => ({ x: q.x, y: q.y })),
          closed: false,
        }) as CadEntity,
    );
  const boxColor = plan.fits ? '#22c55e' : '#ef4444';
  const rubberBands = plan.box.map((a, i) => ({ p1: a, p2: plan.box[(i + 1) % plan.box.length], color: boxColor, dashed: true }));
  return { entities, rubberBands };
}
