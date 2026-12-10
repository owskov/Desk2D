import { describe, expect, it } from 'vitest';
import { DEFAULT_SIDE_PANEL_LAYOUT, edgeTabsForSide, parseSidePanelLayout, resolveSidePanelPinned } from './sidePanelLayout';

describe('sidePanelLayout', () => {
  it('falls back to the default layout for missing or broken storage', () => {
    expect(parseSidePanelLayout(null)).toEqual(DEFAULT_SIDE_PANEL_LAYOUT);
    expect(parseSidePanelLayout('{not json')).toEqual(DEFAULT_SIDE_PANEL_LAYOUT);
    expect(parseSidePanelLayout('"x"')).toEqual(DEFAULT_SIDE_PANEL_LAYOUT);
  });

  it('keeps valid fields and repairs invalid ones per field', () => {
    const layout = parseSidePanelLayout(
      JSON.stringify({ props: { side: 'right', pinned: false, open: 'yes' }, layers: { side: 'top' } }),
    );
    expect(layout.props).toEqual({ side: 'right', pinned: false, open: true });
    expect(parseSidePanelLayout(JSON.stringify({ props: { pinned: null } })).props.pinned).toBeNull();
    expect(layout.layers).toEqual(DEFAULT_SIDE_PANEL_LAYOUT.layers);
  });

  it('docks Properties by default only on wide screens; Layers always; an explicit choice wins', () => {
    const d = DEFAULT_SIDE_PANEL_LAYOUT;
    expect(resolveSidePanelPinned('props', d.props, true)).toBe(true);
    expect(resolveSidePanelPinned('props', d.props, false)).toBe(false);
    expect(resolveSidePanelPinned('layers', d.layers, false)).toBe(true);
    expect(resolveSidePanelPinned('props', { ...d.props, pinned: true }, false)).toBe(true);
    expect(resolveSidePanelPinned('layers', { ...d.layers, pinned: false }, true)).toBe(false);
  });

  it('shows an edge tab for closed pinned panels and every auto-hide panel on that side', () => {
    const layout = parseSidePanelLayout(JSON.stringify({ props: { side: 'left' }, layers: { side: 'left' } }));
    const pinned = { props: true, layers: false };
    expect(edgeTabsForSide(layout, pinned, { props: true, layers: true }, 'left')).toEqual(['layers']);
    expect(edgeTabsForSide(layout, pinned, { props: false, layers: false }, 'left')).toEqual(['props', 'layers']);
    expect(edgeTabsForSide(layout, pinned, { props: false, layers: false }, 'right')).toEqual([]);
  });
});
