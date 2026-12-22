import { useEffect, useRef } from 'react';
import type { AppMessage } from '../libs/core/appMessages';
import { trBi, type AppLanguage } from '../libs/core/i18n';

/**
 * A message from Desk2D to users of selected versions (see `appMessages.ts`).
 *
 * It sits above the command line like other notices and never takes focus on its own, so drawing and typing
 * commands continue undisturbed. Esc inside the message closes it for this session. Focus goes back to where it was
 * before the user moved into the message, or to the command input when it came from the command line area.
 */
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

  return (
    <section
      ref={ref}
      className="drawing-open-notice sw-update-banner app-message-notice"
      data-testid="app-message"
      data-message-id={message.id}
      aria-labelledby={titleId}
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
        <span className="app-message-notice__from">{trBi('Message from Desk2D', 'Besked fra Desk2D', lang)}</span>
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
