/**
 * Side panel layout (Properties + Layers docks): which edge each panel lives on, whether it is pinned
 * (docked, takes canvas width) or auto-hides behind an edge tab, and whether a pinned panel is open.
 * Saved per computer so a closed panel never "disappears": it always leaves a tab on its screen edge.
 */
export const SIDE_PANEL_LAYOUT_STORAGE_KEY = 'desk2d_side_panel_layout_v1';

export type SidePanelId = 'props' | 'layers';
export type DockSide = 'left' | 'right';

export interface SidePanelPref {
  side: DockSide;
  /** true = docked beside the canvas; false = auto-hide flyout opened from the edge tab. */
  pinned: boolean;
  /** Only meaningful while pinned: open (docked) or collapsed to its edge tab. */
  open: boolean;
}

export type SidePanelLayout = Record<SidePanelId, SidePanelPref>;

export const SIDE_PANEL_IDS: readonly SidePanelId[] = ['props', 'layers'];

export const DEFAULT_SIDE_PANEL_LAYOUT: SidePanelLayout = {
  props: { side: 'left', pinned: true, open: true },
  layers: { side: 'right', pinned: true, open: true },
};

function sanitizePref(raw: unknown, fallback: SidePanelPref): SidePanelPref {
  if (!raw || typeof raw !== 'object') return { ...fallback };
  const r = raw as Partial<Record<keyof SidePanelPref, unknown>>;
  return {
    side: r.side === 'left' || r.side === 'right' ? r.side : fallback.side,
    pinned: typeof r.pinned === 'boolean' ? r.pinned : fallback.pinned,
    open: typeof r.open === 'boolean' ? r.open : fallback.open,
  };
}

export function parseSidePanelLayout(raw: string | null | undefined): SidePanelLayout {
  let parsed: unknown = null;
  if (raw) {
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = null;
    }
  }
  const obj = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  return {
    props: sanitizePref(obj.props, DEFAULT_SIDE_PANEL_LAYOUT.props),
    layers: sanitizePref(obj.layers, DEFAULT_SIDE_PANEL_LAYOUT.layers),
  };
}

export function readSidePanelLayout(): SidePanelLayout {
  try {
    return parseSidePanelLayout(window.localStorage.getItem(SIDE_PANEL_LAYOUT_STORAGE_KEY));
  } catch {
    return parseSidePanelLayout(null);
  }
}

export function writeSidePanelLayout(layout: SidePanelLayout): void {
  try {
    window.localStorage.setItem(SIDE_PANEL_LAYOUT_STORAGE_KEY, JSON.stringify(layout));
  } catch {
    /* storage blocked (private window): layout just lasts for this session */
  }
}

/**
 * Panels that show a tab on the given edge: every auto-hide panel on that side, plus pinned panels
 * that are currently closed. A pinned, open panel is docked and needs no tab.
 */
export function edgeTabsForSide(
  layout: SidePanelLayout,
  visible: Record<SidePanelId, boolean>,
  side: DockSide,
): SidePanelId[] {
  return SIDE_PANEL_IDS.filter((id) => layout[id].side === side && (!layout[id].pinned || !visible[id]));
}
