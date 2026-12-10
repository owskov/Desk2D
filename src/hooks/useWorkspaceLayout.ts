import { useEffect, useState } from 'react';

export type WorkspaceLayoutTier = 'wide' | 'compact' | 'mobile';

export const WORKSPACE_WIDE_MIN_PX = 1400;
export const WORKSPACE_MOBILE_MAX_PX = 720;

export function classifyWorkspaceTier(width: number): WorkspaceLayoutTier {
  if (width <= WORKSPACE_MOBILE_MAX_PX) return 'mobile';
  if (width < WORKSPACE_WIDE_MIN_PX) return 'compact';
  return 'wide';
}

const PREF_KEY = 'desk2d_workspace_panel_prefs_v1';

export interface WorkspacePanelPrefs {
  widePropsOpen?: boolean;
  wideLayersOpen?: boolean;
  compactPropsPinned?: boolean;
  compactLayersOpen?: boolean;
}

export function readWorkspacePanelPrefs(): WorkspacePanelPrefs {
  try {
    const raw = localStorage.getItem(PREF_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as WorkspacePanelPrefs) : {};
  } catch {
    return {};
  }
}

export function writeWorkspacePanelPrefs(patch: Partial<WorkspacePanelPrefs>): void {
  try {
    const prev = readWorkspacePanelPrefs();
    localStorage.setItem(PREF_KEY, JSON.stringify({ ...prev, ...patch }));
  } catch {
    // ignore storage failures (private browsing / quota)
  }
}

/**
 * Observes `.cad-workspace` width so panel defaults & rail behavior react cleanly
 * to laptop viewports (1280x800, 1366x768, 1440x900) vs wide monitors (1920x1080+).
 */
export function useWorkspaceLayout(workspaceRef: React.RefObject<HTMLDivElement | null>): {
  width: number;
  tier: WorkspaceLayoutTier;
} {
  const [width, setWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1600,
  );

  useEffect(() => {
    const el = workspaceRef.current;
    if (!el || typeof ResizeObserver === 'undefined') {
      const onResize = () => setWidth(window.innerWidth);
      window.addEventListener('resize', onResize);
      return () => window.removeEventListener('resize', onResize);
    }
    const update = (next: number) => {
      if (next > 0) setWidth((prev) => (Math.abs(prev - next) >= 2 ? Math.round(next) : prev));
    };
    update(el.getBoundingClientRect().width);
    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) update(entry.contentRect.width);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [workspaceRef]);

  return { width, tier: classifyWorkspaceTier(width) };
}
