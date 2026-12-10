import { describe, expect, it } from 'vitest';
import { DEFAULT_SIDE_PANEL_LAYOUT, edgeTabsForSide, parseSidePanelLayout } from './sidePanelLayout';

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
    expect(layout.layers).toEqual(DEFAULT_SIDE_PANEL_LAYOUT.layers);
  });

  it('shows an edge tab for closed pinned panels and every auto-hide panel on that side', () => {
    const layout = parseSidePanelLayout(
      JSON.stringify({ props: { side: 'left', pinned: true }, layers: { side: 'left', pinned: false } }),
    );
    expect(edgeTabsForSide(layout, { props: true, layers: true }, 'left')).toEqual(['layers']);
    expect(edgeTabsForSide(layout, { props: false, layers: false }, 'left')).toEqual(['props', 'layers']);
    expect(edgeTabsForSide(layout, { props: false, layers: false }, 'right')).toEqual([]);
  });
});
