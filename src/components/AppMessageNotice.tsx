import { useEffect, useLayoutEffect, useRef } from 'react';
import type { AppMessage } from '../libs/core/appMessages';
import { trBi, type AppLanguage } from '../libs/core/i18n';

/**
 * A message from Desk2D to users of selected versions (see `appMessages.ts`).
 *
 * It floats over the lower left corner of the drawing area (following the canvas edge, never over a docked panel), just above the command line, so the drawing never jumps
 * or shrinks when it appears. It never takes focus on its own, so drawing and typing commands continue undisturbed.
 * Alt+M (shown on the card) moves the keyboard into it; Esc inside the message closes it for this session. Focus
 * goes back to where it was before, or to the command input when it came from the command line area.
 */
export const APP_MESSAGE_SHORTCUT = 'Alt+M';

export function AppMessageNotice({ message, lang, onNotNow, onDismiss, onOpenLink, restoreFocus }: {
  message: AppMessage;
  lang: AppLanguage;
  /** Hide until the next start of Desk2D. */
  onNotNow: () => void;
  /** Never show this message again. */
  onDismiss: () => void;
  onOpenLink: (url: string) => void;
  /** Fallback when the element that had focus before is gone. */
  restoreFocus: () => void;
}) {
  const da = lang === 'da';
  const ref = useRef<HTMLElement>(null);
  const cameFrom = useRef<HTMLElement | null>(null);
  const titleId = `app-message-title-${message.id}`;

  // Closing moves focus back only if it was inside the message, so a mouse click on the canvas is never stolen.
  const close = (action: () => void) => {
    const hadFocus = !!ref.current?.contains(document.activeElement);
    const back = cameFrom.current;
    action();
    if (!hadFocus) return;
    requestAnimationFrame(() => {
      // Keyboard users reach the message from the command line, passing its history on the way. Back in the
      // command line area, the place to continue is the command input itself.
      const usable = back && back.isConnected && back !== document.body && typeof back.focus === 'function';
      if (usable && !back.closest('.cad-cli')) back.focus();
      else restoreFocus();
    });
  };

  useEffect(() => {
    cameFrom.current = null;
  }, [message.id]);

  // Float over the drawing itself, never over a docked side panel: follow the left edge and width of the canvas.
  useLayoutEffect(() => {
    const el = ref.current;
    const host = el?.closest<HTMLElement>('.cad-cli');
    if (!el || !(host instanceof HTMLElement)) return;
    const workspace = document.querySelector<HTMLElement>('.cad-workspace');
    const edges = () => workspace?.querySelectorAll<HTMLElement>(':scope > .dock-edge-rail, :scope > [data-side-panel]');
    const place = () => {
      const canvas = document.querySelector<HTMLElement>('[data-testid="cad-viewport"]');
      if (!canvas) return;
      const h = host.getBoundingClientRect();
      const c = canvas.getBoundingClientRect();
      let left = Math.max(0, c.left);
      let right = Math.min(c.right, window.innerWidth);
      // Flyouts and phone edge tabs overlay the viewport without resizing it.
      edges()?.forEach((panel) => {
        const r = panel.getBoundingClientRect();
        if (!r.width || !r.height) return;
        if (panel.matches('.left-rail, .left-dock')) left = Math.max(left, r.right);
        if (panel.matches('.right-rail, .right-dock')) right = Math.min(right, r.left);
      });
      // Auto-hide can close a flyout between pointerdown and click. Keep the target still
      // while the pointer is over it, provided the old position still fits.
      const current = el.getBoundingClientRect();
      if (el.matches(':hover') && current.width && current.left >= left && current.right <= right) {
        left = current.left - 6;
        right = current.right + 6;
      }
      const width = right - left;
      const bottom = Math.min(c.bottom, h.top, window.innerHeight);
      const height = bottom - Math.max(c.top, 0);
      // Keep the entire scrollable card inside the visible canvas, including at high browser zoom.
      el.style.setProperty('--app-message-left', `${left - h.left + 6}px`);
      el.style.setProperty('--app-message-width', `${Math.max(0, Math.min(440, width - 12))}px`);
      el.style.setProperty('--app-message-bottom', `${h.top - bottom + 6}px`);
      el.style.setProperty('--app-message-height', `${Math.max(0, height - 12)}px`);
      el.hidden = height < 56 || width < 110;
    };
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place);
    const changes = new MutationObserver(observeLayout);
    function observeLayout() {
      observer?.disconnect();
      changes.disconnect();
      if (workspace) changes.observe(workspace, { childList: true });
      const canvas = document.querySelector<HTMLElement>('[data-testid="cad-viewport"]');
      if (canvas) observer?.observe(canvas);
      if (host) observer?.observe(host);
      edges()?.forEach((panel) => {
        observer?.observe(panel);
        changes.observe(panel, { attributes: true, attributeFilter: ['class'] });
      });
      place();
    }
    observeLayout();
    el.addEventListener('pointerleave', place);
    window.addEventListener('resize', place);
    return () => {
      observer?.disconnect();
      changes.disconnect();
      el.removeEventListener('pointerleave', place);
      window.removeEventListener('resize', place);
    };
  }, []);

  return (
    <section
      ref={ref}
      className="sw-update-banner app-message-notice"
      data-testid="app-message"
      data-message-id={message.id}
      aria-labelledby={titleId}
      aria-keyshortcuts={APP_MESSAGE_SHORTCUT}
      onFocus={(e) => {
        const from = e.relatedTarget as HTMLElement | null;
        if (!ref.current?.contains(from)) cameFrom.current = from;
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.preventDefault();
        e.stopPropagation();
        close(onNotNow);
      }}
    >
      <div className="sw-update-banner__text" role="status" aria-live="polite">
        <span className="app-message-notice__from">
          {trBi('Message from Desk2D', 'Besked fra Desk2D', lang)}
          <kbd className="app-message-notice__keys" aria-hidden="true">{APP_MESSAGE_SHORTCUT}</kbd>
        </span>
        <strong id={titleId} className="app-message-notice__title">{da ? message.titleDa : message.titleEn}</strong>
        <div>{da ? message.bodyDa : message.bodyEn}</div>
      </div>
      <div className="sw-update-banner__actions">
        {message.link && (
          <button
            type="button"
            className="sw-update-banner__btn sw-update-banner__btn--primary"
            data-testid="app-message-link"
            onClick={() => onOpenLink(message.link!.url)}
          >
            {da ? message.link.labelDa : message.link.labelEn}
          </button>
        )}
        <button type="button" className="sw-update-banner__btn" data-testid="app-message-not-now" onClick={() => close(onNotNow)}>
          {trBi('Not now', 'Ikke nu', lang)}
        </button>
        <button type="button" className="sw-update-banner__btn" data-testid="app-message-dismiss" onClick={() => close(onDismiss)}>
          {trBi("Don't show again", 'Vis ikke igen', lang)}
        </button>
      </div>
    </section>
  );
}
