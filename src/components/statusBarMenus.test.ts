import { describe, expect, it } from 'vitest';
import statusBarSrc from './StatusBar.tsx?raw';
import {
  ALL_STATUS_BAR_MENUS,
  decideStatusBarKeyDown,
  decideStatusBarOutsidePointer,
  shouldDismissMenusOnCommand,
} from './statusBarMenus';

describe('StatusBar menu dismissal (requirement A)', () => {
  it('closes every status bar menu (polar, osnap, constr, lang) on Escape and consumes the key', () => {
    for (const menu of ALL_STATUS_BAR_MENUS) {
      expect(decideStatusBarKeyDown(menu, 'Escape')).toEqual({
        close: true,
        suppressViewportClick: false,
        consumeEscape: true,
      });
      expect(decideStatusBarKeyDown(menu, 'Enter')).toEqual({
        close: false,
        suppressViewportClick: false,
        consumeEscape: false,
      });
    }
    expect(decideStatusBarKeyDown(null, 'Escape').close).toBe(false);
  });

  it('closes every menu on canvas click and suppresses viewport selection/placement', () => {
    for (const menu of ALL_STATUS_BAR_MENUS) {
      expect(decideStatusBarOutsidePointer(menu, false, true)).toEqual({
        close: true,
        suppressViewportClick: true,
        consumeEscape: false,
      });
    }
  });

  it('closes every menu on Ribbon/outside UI click without blocking the clicked tool', () => {
    for (const menu of ALL_STATUS_BAR_MENUS) {
      expect(decideStatusBarOutsidePointer(menu, false, false)).toEqual({
        close: true,
        suppressViewportClick: false,
        consumeEscape: false,
      });
    }
  });

  it('keeps the active menu open when clicking inside its own wrapper', () => {
    for (const menu of ALL_STATUS_BAR_MENUS) {
      expect(decideStatusBarOutsidePointer(menu, true, false)).toEqual({
        close: false,
        suppressViewportClick: false,
        consumeEscape: false,
      });
    }
  });

  it('dismisses menus when commands start, except CONSTRAINTINFER toggled inside the CONSTR popover', () => {
    expect(shouldDismissMenusOnCommand('LINE')).toBe(true);
    expect(shouldDismissMenusOnCommand('RECTANG')).toBe(true);
    expect(shouldDismissMenusOnCommand('CIRCLE')).toBe(true);
    expect(shouldDismissMenusOnCommand('ZOOM')).toBe(true);
    expect(shouldDismissMenusOnCommand('CONSTRAINTINFER')).toBe(false);
    expect(shouldDismissMenusOnCommand('')).toBe(false);
  });

  it('wires wrapper refs for polar, osnap, constr, and lang popovers in StatusBar.tsx', () => {
    expect(statusBarSrc).toContain('ref={polarWrapRef}');
    expect(statusBarSrc).toContain('ref={osnapWrapRef}');
    expect(statusBarSrc).toContain('ref={constrWrapRef}');
    expect(statusBarSrc).toContain('ref={langWrapRef}');
    expect(statusBarSrc).toContain('commandStartSeq');
  });
});
