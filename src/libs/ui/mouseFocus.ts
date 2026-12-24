/**
 * Panel buttons focused by a mouse click (lagpanel-fokus-01).
 *
 * A click on a button in a side panel (Layers, Properties, Symbol Library, tool panels, Academy, the status bar) leaves
 * the browser focus on that button. In a CAD program the next keys belong to the command line: LINE + Enter must start
 * LINE, typed x,y must answer the running command, and Enter / Space must not click the button again. A keyboard user
 * who moved to the same button with Tab still gets Enter and Space on it.
 *
 * Browsers do not say how an element got focus (`:focus-visible` can turn on with the first key press), so the app
 * marks it itself: only the element the mouse pressed on counts. Fields, lists, menus and dialogs are never treated as
 * panel buttons, so they keep their keys.
 */

export const MOUSE_FOCUS_ATTR = 'data-d2d-mouse-focus';

/** Controls whose Enter / Space would "click" them again. */
const BUTTON_LIKE =
  'button, [role="button"], [role="switch"], [role="tab"], [role="checkbox"], input[type="checkbox"], input[type="radio"], input[type="button"], input[type="submit"], input[type="reset"], input[type="color"]';

/** The panels and bars beside the drawing whose buttons hand the keyboard back to the command line. */
const PANELS = '.cad-dock-panel, .academy-panel, .cad-statusbar, .cad-cli';

/** Places that keep their own keys: dialogs (also docked ones), menus, lists and the AI chat. */
const KEEPS_KEYS =
  '[role="dialog"], [aria-modal="true"], .modal-card, .modal-backdrop, [role="menu"], [role="menubar"], [role="listbox"], [role="grid"], [role="tree"], .cad-context-menu, .ai-dock';

const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'AltGraph', 'CapsLock']);

/**
 * Mark the focused element with `data-d2d-mouse-focus` when a pointer press on that element (or on its label) gave it
 * focus. Focus that moves by a key, or that a script hands to another element, is not marked. Returns the cleanup.
 */
export function installMouseFocusMarker(doc: Document = document): () => void {
  let pressed: Element | null = null;
  const onPointerDown = (e: Event) => {
    pressed = e.target instanceof Element ? e.target : null;
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (!MODIFIER_KEYS.has(e.key)) pressed = null;
  };
  const onFocusIn = (e: FocusEvent) => {
    const el = e.target;
    if (!(el instanceof HTMLElement)) return;
    const byPointer = Boolean(pressed && (el.contains(pressed) || pressed.closest('label')?.control === el));
    if (byPointer) el.setAttribute(MOUSE_FOCUS_ATTR, '');
    else el.removeAttribute(MOUSE_FOCUS_ATTR);
  };
  doc.addEventListener('pointerdown', onPointerDown, true);
  doc.addEventListener('mousedown', onPointerDown, true);
  doc.addEventListener('keydown', onKeyDown, true);
  doc.addEventListener('focusin', onFocusIn, true);
  return () => {
    doc.removeEventListener('pointerdown', onPointerDown, true);
    doc.removeEventListener('mousedown', onPointerDown, true);
    doc.removeEventListener('keydown', onKeyDown, true);
    doc.removeEventListener('focusin', onFocusIn, true);
  };
}

function inPanel(el: HTMLElement): boolean {
  return Boolean(el.closest(PANELS)) && !el.closest(KEEPS_KEYS);
}

/**
 * True for a button in a side panel, however it got focus. Typing a letter or digit on it has no meaning of its own,
 * so the character goes to the command line (like on the Ribbon); Enter and Space stay on the button.
 */
export function isPanelButton(el: Element | null | undefined): boolean {
  return el instanceof HTMLElement && el.matches(BUTTON_LIKE) && inPanel(el);
}

/**
 * True for a panel button, or a panel dropdown, that has focus from a mouse click: all its keys go to the command line
 * (letters and digits are typed there, Enter / Space answer or repeat the command). Arrow keys stay on a dropdown, and
 * a dropdown reached with Tab keeps its type-ahead.
 */
export function isMouseFocusedPanelControl(el: Element | null | undefined): boolean {
  if (!(el instanceof HTMLElement) || !el.hasAttribute(MOUSE_FOCUS_ATTR)) return false;
  if (el.matches(BUTTON_LIKE)) return inPanel(el);
  // Dropdowns also on the Ribbon (Current Layer, colour …); its buttons follow the Ribbon's own rule in App.
  return el.tagName === 'SELECT' && (inPanel(el) || Boolean(el.closest('.cad-ribbon, .cad-header') && !el.closest(KEEPS_KEYS)));
}
