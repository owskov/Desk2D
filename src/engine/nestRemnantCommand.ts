/**
 * NESTREMNANT (Preview): pick a closed outline on the canvas as the remnant sheet for 2D Nesting.
 *
 * Noun-first: with objects selected, the largest selected closed contour is the remnant and the rest are parts.
 * Verb-first: with nothing selected, click the remnant's outline (or inside it); the Nesting Studio then opens
 * with that remnant as its sheet. Invalid outlines still open the Studio, which explains the problem and offers
 * a 1-click repair where one exists (AGENTS.md §7.1/§7.3).
 */
import { bboxFromPoints, dist, Point2D, pointInPolygon } from '@geom/index';
import { CadDocument, CadEntity, isEntityVisible, isFeatureEnabled, pickBestEntity, readShowPreviewFeatures } from '@core/index';
import { pickRemnantFromSelection } from '@cam/index';
import { isKerfToolpath } from '../libs/cam/kerfSources';
import { historyLineCount } from '@core/historyMessage';
import type { ActiveCommandState, CommandActionResult } from './commandRunner';

export const NEST_REMNANT_CMD = 'NESTREMNANT';
/** `pendingText` marker: the pick was started from the Nesting Studio, so Esc returns there. */
export const NEST_REMNANT_FROM_DIALOG = 'fromDialog';

const OUTLINE_TYPES = new Set<CadEntity['type']>(['polyline', 'circle', 'ellipse', 'spline', 'region', 'line', 'arc']);

export function createNestRemnantPickState(fromDialog = false): ActiveCommandState {
  return {
    name: NEST_REMNANT_CMD,
    step: 0,
    mode: 'PICKOBJ',
    pendingText: fromDialog ? NEST_REMNANT_FROM_DIALOG : undefined,
    prompt: 'NESTREMNANT: Click the outline of the remnant (closed polyline, circle or region), or click inside it. Esc cancels.',
    promptDa: 'NESTREMNANT: Klik på pladerestens kontur (lukket polylinje, cirkel eller region), eller klik inde i den. Esc annullerer.',
    options: [],
    points: [],
  };
}

function openWithRemnant(id: string, log: string): CommandActionResult {
  return { nextState: null, openDialog: 'nesting', dialogTab: `remnant:${id}`, logs: [log] };
}

export const NEST_REMNANT_PREVIEW_OFF_LOG =
  'NESTREMNANT is a Preview feature. Turn on Settings → Show Preview / Experimental Features, then run Nest on Remnant again. 2D Nesting (NEST) on stock sheets works without it.';

export function startNestRemnant(
  doc: CadDocument,
  selectedIds: ReadonlySet<string>,
  previewOn: boolean = readShowPreviewFeatures(),
): CommandActionResult {
  // Typed with Preview off: the Studio would hide the remnant switch, so the pick would be silently dropped.
  if (!isFeatureEnabled('nesting_remnant', previewOn)) {
    return { nextState: null, logs: [NEST_REMNANT_PREVIEW_OFF_LOG] };
  }
  if (doc.activeSpace && doc.activeSpace !== 'model') {
    return { nextState: null, logs: ['NESTREMNANT: Switch to Model Space to pick a remnant outline.'] };
  }
  if (selectedIds.size > 0) {
    const id = pickRemnantFromSelection(doc, selectedIds);
    if (id) {
      const others = selectedIds.size - 1;
      return openWithRemnant(
        id,
        others > 0
          ? historyLineCount(others, 'NESTREMNANT: The largest selected outline is the remnant; the other selected object is the part.',
            'NESTREMNANT: The largest selected outline is the remnant; the other {count} selected objects are the parts.')
          : 'NESTREMNANT: The selected outline is the remnant; every other closed contour in the drawing is a part.',
      );
    }
  }
  const st = createNestRemnantPickState();
  return { nextState: st, logs: [st.prompt] };
}

/** Smallest closed outline that contains `p` (lets the user click inside a remnant instead of on its edge). */
function enclosingOutline(doc: CadDocument, p: Point2D): CadEntity | null {
  let best: CadEntity | null = null;
  let bestArea = Infinity;
  for (const e of doc.entities) {
    if (isKerfToolpath(e) || !isEntityVisible(e, doc)) continue;
    let inside = false;
    let area = Infinity;
    if (e.type === 'circle') {
      inside = dist(p, e.center) < e.radius;
      area = Math.PI * e.radius * e.radius;
    } else {
      const ring =
        e.type === 'polyline' && e.closed
          ? e.vertices
          : e.type === 'region'
            ? e.loops.reduce<Point2D[]>((a, l) => (l.length > a.length ? l : a), [])
            : e.type === 'spline' && e.closed
              ? e.points
              : null;
      if (!ring || ring.length < 3) continue;
      const b = bboxFromPoints(ring as Point2D[]);
      if (p.x < b.minX || p.x > b.maxX || p.y < b.minY || p.y > b.maxY) continue;
      inside = pointInPolygon(p, ring);
      area = (b.maxX - b.minX) * (b.maxY - b.minY);
    }
    if (inside && area < bestArea) {
      bestArea = area;
      best = e;
    }
  }
  return best;
}

export function handleNestRemnantPoint(
  state: ActiveCommandState,
  worldPt: Point2D,
  doc: CadDocument,
  pickTol: number,
): CommandActionResult | null {
  if (state.name !== NEST_REMNANT_CMD || state.mode !== 'PICKOBJ') return null;
  const hit =
    pickBestEntity(doc, worldPt, pickTol, (e) => OUTLINE_TYPES.has(e.type) && !isKerfToolpath(e) && isEntityVisible(e, doc)) ??
    enclosingOutline(doc, worldPt);
  if (!hit) {
    return {
      nextState: state,
      logs: ['NESTREMNANT: No outline there. Click on the edge of the remnant, or inside it.'],
    };
  }
  // A locked layer is fine: using an outline as the sheet never edits it.
  return openWithRemnant(hit.id, 'NESTREMNANT: Remnant picked — set quantities and nest in the Studio.');
}

export function handleNestRemnantInput(state: ActiveCommandState, rawInput: string): CommandActionResult | null {
  if (state.name !== NEST_REMNANT_CMD) return null;
  const up = rawInput.trim().toUpperCase();
  if (up === '' || up === 'DONE') {
    return state.pendingText === NEST_REMNANT_FROM_DIALOG
      ? { nextState: null, openDialog: 'nesting', dialogTab: 'resume', logs: ['NESTREMNANT: No remnant picked — back to the Nesting Studio.'] }
      : { nextState: null, logs: ['NESTREMNANT: Cancelled (no remnant picked).'] };
  }
  return { nextState: state, logs: ['NESTREMNANT: Click the remnant outline on the canvas, or press Esc to cancel.'] };
}
