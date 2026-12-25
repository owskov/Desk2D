/**
 * A press on the drawing while a field in a side panel (Properties, Layers …) still has the keyboard focus
 * (egenskaber-klik-flytter-01).
 *
 * Panel fields keep an unfinished value until they lose focus (a number in Properties, a block field value). The
 * browser only moves the focus after the canvas has handled the press, and by then the press may already have
 * selected another object, so the value was dropped or could reach the wrong object. The canvas therefore finishes
 * the field first: the value is saved on the object it was typed for, and the press counts as a fresh click on the
 * drawing (it selects, or clears), never as the end of a grip edit started before the user went to the panel.
 *
 * Anything focused in a side panel counts, not only fields: Tab from a block field moves to that editor's Save button,
 * and the unsaved values belong to the editor until the focus leaves it.
 */

/** The panels docked beside the drawing (Properties, Layers and the other side panels). */
const SIDE_PANEL = '.cad-dock-panel';

/** Minimal element shape, so the rule can be tested without a DOM. */
export interface FocusedElementLike {
  closest(selector: string): unknown;
  blur(): void;
}

/** True when `el` is inside a side panel, i.e. where the user may have left an edit unfinished. */
export function isInSidePanel(el: FocusedElementLike | null | undefined): el is FocusedElementLike {
  return Boolean(el && typeof el.closest === 'function' && el.closest(SIDE_PANEL));
}

/**
 * Finish the edit in a side panel before the drawing handles a press: blurring the focused element runs the panel's
 * own save (as Tab would), so the value lands on the object it belongs to. Returns true when the panel was left.
 */
export function finishSidePanelEdit(active: FocusedElementLike | null | undefined): boolean {
  if (!isInSidePanel(active)) return false;
  active.blur();
  return true;
}
