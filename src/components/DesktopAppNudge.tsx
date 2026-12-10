import React from 'react';
import {
  AppLanguage,
  DesktopNudgePlatform,
  resolveDesktopNudgeAllPlatformsUrl,
  resolveDesktopNudgeUrl,
  tUi,
} from '@core/index';

export interface DesktopAppNudgeProps {
  platform: DesktopNudgePlatform;
  uiLang: AppLanguage;
  onDismiss: () => void;
}

export const DesktopAppNudge: React.FC<DesktopAppNudgeProps> = ({ platform, uiLang, onDismiss }) => {
  const downloadUrl = resolveDesktopNudgeUrl(platform, uiLang);
  const allPlatformsUrl = resolveDesktopNudgeAllPlatformsUrl(uiLang);
  const ctaKey =
    platform === 'windows'
      ? 'desktopNudge.ctaWindows'
      : platform === 'macos'
        ? 'desktopNudge.ctaMacos'
        : platform === 'linux'
          ? 'desktopNudge.ctaLinux'
          : 'desktopNudge.ctaGeneric';

  return (
    <aside
      className="desktop-nudge-toast"
      role="region"
      aria-label={tUi('desktopNudge.ariaLabel', uiLang)}
      data-testid="desktop-app-nudge"
    >
      <div className="desktop-nudge-toast__head">
        <span className="desktop-nudge-toast__title">{tUi('desktopNudge.title', uiLang)}</span>
        <button
          type="button"
          className="desktop-nudge-toast__close"
          aria-label={tUi('desktopNudge.closeAria', uiLang)}
          title={tUi('desktopNudge.closeAria', uiLang)}
          data-testid="desktop-app-nudge-close"
          onClick={onDismiss}
        >
          ×
        </button>
      </div>
      <p className="desktop-nudge-toast__body">{tUi('desktopNudge.body', uiLang)}</p>
      <div className="desktop-nudge-toast__actions">
        <a
          className="desktop-nudge-toast__cta"
          href={downloadUrl}
          target="_blank"
          rel="noopener noreferrer"
          data-testid="desktop-app-nudge-cta"
          onClick={onDismiss}
        >
          {tUi(ctaKey, uiLang)}
        </a>
        <a
          className="desktop-nudge-toast__link"
          href={allPlatformsUrl}
          target="_blank"
          rel="noopener noreferrer"
          onClick={onDismiss}
        >
          {tUi('desktopNudge.allPlatforms', uiLang)}
        </a>
      </div>
    </aside>
  );
};
