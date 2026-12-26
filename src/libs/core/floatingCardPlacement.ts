/**
 * One shared place for the floating cards (the PDF result question and the desktop-app suggestion), so a card
 * never covers a notice, its buttons or the command line (toast-over-gembanner-01).
 *
 * The card sits at the bottom right of the window. Anything it must not cover (the command line with its notices,
 * the history drawer and tool strip, the command outcome strip, status-bar menus, the recovery card, the status
 * bar) is an obstacle: the card moves up above each obstacle in its column. When the space that is left is lower
 * than the card's smallest useful height, there is no room and the card waits (null). Pure, so it is unit tested
 * without a browser; the DOM side lives in components/FloatingCardSlot.tsx.
 */

export interface PlacementRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface FloatingCardPlacementInput {
  viewportWidth: number;
  viewportHeight: number;
  /** The card's laid-out width and its full content height (scrollHeight), in CSS px. */
  cardWidth: number;
  cardHeight: number;
  /** Below this height the card is not useful (its question and first buttons); then it waits for room. */
  minHeight: number;
  /** The card's top may not go above this line (the top of the workspace, below the Ribbon and tabs). */
  topLimit: number;
  /** Distance from the right edge of the window. */
  right?: number;
  /** Free space between the card and anything it moves above. */
  gap?: number;
  obstacles: readonly PlacementRect[];
}

export interface FloatingCardPlacement {
  /** CSS `bottom` of the card, from the bottom of the window. */
  bottom: number;
  /** CSS `max-height`: the card scrolls inside when its content is taller. */
  maxHeight: number;
}

export const FLOATING_CARD_RIGHT = 16;
export const FLOATING_CARD_GAP = 8;

const overlaps = (a: PlacementRect, b: PlacementRect) =>
  a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

export function placeFloatingCard(input: FloatingCardPlacementInput): FloatingCardPlacement | null {
  const right = input.right ?? FLOATING_CARD_RIGHT;
  const gap = input.gap ?? FLOATING_CARD_GAP;
  const { viewportWidth: w, viewportHeight: h } = input;
  if (!(w > 0 && h > 0 && input.cardWidth > 0)) return null;
  const left = w - right - input.cardWidth;
  const column = { left, right: w - right };
  const obstacles = input.obstacles.filter(
    (o) => o.right > o.left && o.bottom > o.top && o.right > column.left && o.left < column.right,
  );
  let bottomEdge = h - gap;
  // Each pass moves the card above one obstacle it overlaps; a pass that finds none ends the search.
  for (let pass = 0; pass <= obstacles.length; pass++) {
    const height = Math.max(0, Math.min(input.cardHeight, bottomEdge - input.topLimit));
    const card = { ...column, top: bottomEdge - Math.max(height, input.minHeight), bottom: bottomEdge };
    const hit = obstacles.filter((o) => overlaps(card, o));
    if (hit.length === 0) break;
    bottomEdge = Math.min(...hit.map((o) => o.top)) - gap;
  }
  const room = bottomEdge - input.topLimit;
  if (room < input.minHeight) return null;
  return { bottom: Math.round(h - bottomEdge), maxHeight: Math.floor(Math.min(input.cardHeight, room)) };
}
