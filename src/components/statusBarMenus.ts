/**
 * Dismissal rules for all StatusBar popovers (POLAR, OSNAP, CONSTR, Language).
 * Every menu closes on Escape, outside click (including Ribbon and canvas), and command start.
 * An outside click landing inside `.cad-viewport` is suppressed so it never starts a selection
 * box or places a point while closing the menu.
 */

export type StatusBarMenuId = 'polar' | 'osnap' | 'constr' | 'lang';

export const ALL_STATUS_BAR_MENUS: readonly StatusBarMenuId[] = ['polar', 'osnap', 'constr', 'lang'];

export interface StatusBarMenuDismissDecision {
  close: boolean;
  suppressViewportClick: boolean;
  consumeEscape: boolean;
}

const NO_ACTION: StatusBarMenuDismissDecision = {
  close: false,
  suppressViewportClick: false,
  consumeEscape: false,
};

export function decideStatusBarOutsidePointer(
  openMenu: StatusBarMenuId | null,
  insideActiveWrap: boolean,
  insideViewport: boolean,
): StatusBarMenuDismissDecision {
  if (!openMenu || insideActiveWrap) return NO_ACTION;
  return {
    close: true,
    suppressViewportClick: insideViewport,
    consumeEscape: false,
  };
}

export function decideStatusBarKeyDown(
  openMenu: StatusBarMenuId | null,
  key: string,
): StatusBarMenuDismissDecision {
  if (!openMenu || key !== 'Escape') return NO_ACTION;
  return {
    close: true,
    suppressViewportClick: false,
    consumeEscape: true,
  };
}

export function shouldDismissMenusOnCommand(rawCmd: string | null | undefined): boolean {
  const upper = (rawCmd ?? '').trim().toUpperCase().replace(/^['._]+/, '');
  if (!upper) return false;
  // Toggling live inference from the checkbox inside the CONSTR popover keeps that popover open.
  if (upper === 'CONSTRAINTINFER' || upper.startsWith('CONSTRAINTINFER ')) return false;
  return true;
}
