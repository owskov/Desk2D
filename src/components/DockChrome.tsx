import React, { useEffect, useRef } from 'react';
import type { AppLanguage } from '@core/i18n';
import type { DockSide, SidePanelId } from '@core/sidePanelLayout';

const PANEL_LABELS: Record<SidePanelId, { en: string; da: string }> = {
  props: { en: 'Properties', da: 'Egenskaber' },
  layers: { en: 'Layers', da: 'Lag' },
};

export function sidePanelLabel(id: SidePanelId, uiLang: AppLanguage | undefined): string {
  return uiLang === 'da' ? PANEL_LABELS[id].da : PANEL_LABELS[id].en;
}

const PinIcon: React.FC<{ pinned: boolean }> = ({ pinned }) => (
  <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.4">
    <g transform={pinned ? undefined : 'rotate(45 8 8)'}>
      <path d="M5.5 2h5M6.5 2v4.2L4.5 9h7L9.5 6.2V2M8 9v5" strokeLinecap="round" strokeLinejoin="round" />
      {pinned && <path d="M4.5 9h7" strokeWidth="2" />}
    </g>
  </svg>
);

const SwapSideIcon: React.FC = () => (
  <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
    <path d="M2.5 5.5h10M10 3l2.5 2.5L10 8M13.5 10.5h-10M6 8l-2.5 2.5L6 13" />
  </svg>
);

interface DockHeaderControlsProps {
  id: SidePanelId;
  side: DockSide;
  pinned: boolean;
  uiLang?: AppLanguage;
  onTogglePin: () => void;
  onSwapSide: () => void;
}

/** Pin / auto-hide and move-to-other-side buttons shown in the Properties and Layers dock headers. */
export const DockHeaderControls: React.FC<DockHeaderControlsProps> = ({ id, side, pinned, uiLang, onTogglePin, onSwapSide }) => {
  const da = uiLang === 'da';
  const pinTitle = pinned
    ? da
      ? 'Skjul automatisk: panelet folder sig ind til en fane i kanten og glider frem, når du peger på fanen'
      : 'Auto-hide: collapse to an edge tab that slides the panel out when you point at it'
    : da
      ? 'Fastgør panelet ved siden af tegningen'
      : 'Pin the panel next to the drawing';
  const otherSide = side === 'left' ? 'right' : 'left';
  const swapTitle = da
    ? `Flyt til ${otherSide === 'left' ? 'venstre' : 'højre'} side`
    : `Move to the ${otherSide} side`;
  return (
    <>
      <button
        type="button"
        className={`dock-close dock-pin${pinned ? ' is-pinned' : ''}`}
        data-testid={`dock-pin-${id}`}
        aria-pressed={pinned}
        title={pinTitle}
        aria-label={pinned ? (da ? 'Skjul automatisk' : 'Auto-hide') : (da ? 'Fastgør' : 'Pin')}
        onClick={onTogglePin}
      >
        <PinIcon pinned={pinned} />
      </button>
      <button
        type="button"
        className="dock-close dock-swap-side"
        data-testid={`dock-swap-${id}`}
        title={swapTitle}
        aria-label={swapTitle}
        onClick={onSwapSide}
      >
        <SwapSideIcon />
      </button>
    </>
  );
};

interface SidePanelEdgeRailProps {
  side: DockSide;
  tabs: SidePanelId[];
  visible: Record<SidePanelId, boolean>;
  pinned: Record<SidePanelId, boolean>;
  uiLang?: AppLanguage;
  onOpen: (id: SidePanelId) => void;
}

const HOVER_OPEN_DELAY_MS = 220;

/**
 * Slim strip on a workspace edge with one vertical tab per collapsed or auto-hide panel, so a closed
 * panel always stays one click away. Pointing at the tab of an auto-hide panel slides it out.
 */
export const SidePanelEdgeRail: React.FC<SidePanelEdgeRailProps> = ({ side, tabs, visible, pinned, uiLang, onOpen }) => {
  const hoverTimer = useRef<number | null>(null);
  const clearHover = () => {
    if (hoverTimer.current !== null) {
      window.clearTimeout(hoverTimer.current);
      hoverTimer.current = null;
    }
  };
  useEffect(() => clearHover, []);
  if (tabs.length === 0) return null;
  const da = uiLang === 'da';
  return (
    <div className={`dock-edge-rail ${side}-rail`} data-testid={`dock-rail-${side}`} role="toolbar" aria-label={da ? 'Paneler' : 'Panels'}>
      {tabs.map((id) => {
        const label = sidePanelLabel(id, uiLang);
        const title = pinned[id]
          ? da
            ? `Åbn ${label}`
            : `Open ${label}`
          : da
            ? `${label} (skjules automatisk): peg eller klik for at vise`
            : `${label} (auto-hide): point or click to show`;
        return (
          <button
            key={id}
            type="button"
            className={`dock-edge-tab${visible[id] ? ' active' : ''}`}
            data-dock-tab={id}
            data-testid={`dock-tab-${id}`}
            aria-expanded={visible[id]}
            title={title}
            onClick={() => {
              clearHover();
              onOpen(id);
            }}
            onPointerEnter={(e) => {
              if (e.pointerType !== 'mouse' || pinned[id] || visible[id]) return;
              clearHover();
              hoverTimer.current = window.setTimeout(() => {
                hoverTimer.current = null;
                onOpen(id);
              }, HOVER_OPEN_DELAY_MS);
            }}
            onPointerLeave={clearHover}
          >
            <span className="dock-edge-tab-label">{label}</span>
          </button>
        );
      })}
    </div>
  );
};

const HOVER_CLOSE_DELAY_MS = 450;
const KEEP_OPEN_FOCUS_SELECTOR =
  'input:not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]), select, textarea';

/**
 * Auto-hide behaviour for an unpinned side panel that is currently slid out: it closes when the mouse
 * leaves it (unless you are typing in one of its fields), when you click or tap outside it, or on Esc.
 */
export function useSidePanelAutoHide(id: SidePanelId, active: boolean, close: () => void): void {
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (!active) return;
    const panel = document.querySelector<HTMLElement>(`[data-side-panel="${id}"]`);
    if (!panel) return;
    const tab = () => document.querySelector<HTMLElement>(`[data-dock-tab="${id}"]`);
    let timer: number | null = null;
    const cancel = () => {
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
    };
    const typingInside = () => {
      const a = document.activeElement;
      return a instanceof HTMLElement && panel.contains(a) && a.matches(KEEP_OPEN_FOCUS_SELECTOR);
    };
    const scheduleClose = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse') return;
      cancel();
      timer = window.setTimeout(() => {
        timer = null;
        if (!typingInside()) closeRef.current();
      }, HOVER_CLOSE_DELAY_MS);
    };
    const onOutsideDown = (e: PointerEvent) => {
      const t = e.target;
      if (!(t instanceof Element)) return;
      if (panel.contains(t) || tab()?.contains(t)) return;
      // Dialogs opened from the panel (e.g. a colour picker) must not slide it away underneath.
      if (t.closest('.modal-backdrop, .modal-card')) return;
      closeRef.current();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const t = e.target;
      if (t instanceof HTMLElement && t.matches(KEEP_OPEN_FOCUS_SELECTOR)) return; // Esc first just leaves the field
      e.stopPropagation();
      closeRef.current();
      tab()?.focus();
    };
    const tabEl = tab();
    panel.addEventListener('pointerenter', cancel);
    panel.addEventListener('pointerleave', scheduleClose);
    panel.addEventListener('keydown', onKey);
    tabEl?.addEventListener('pointerenter', cancel);
    tabEl?.addEventListener('pointerleave', scheduleClose);
    document.addEventListener('pointerdown', onOutsideDown, true);
    return () => {
      cancel();
      panel.removeEventListener('pointerenter', cancel);
      panel.removeEventListener('pointerleave', scheduleClose);
      panel.removeEventListener('keydown', onKey);
      tabEl?.removeEventListener('pointerenter', cancel);
      tabEl?.removeEventListener('pointerleave', scheduleClose);
      document.removeEventListener('pointerdown', onOutsideDown, true);
    };
  }, [id, active]);
}
