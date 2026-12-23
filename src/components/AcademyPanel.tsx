import React, { useEffect, useId, useRef, useState } from 'react';
import { openExternalHelpUrl, trBi, type AppLanguage, type HelpVideoTutorial } from '@core/index';

type PosterMap = Readonly<Record<string, { readonly src: string; readonly ratio: number }>>;

let postersPromise: Promise<PosterMap> | null = null;
/** The poster list is a separate lazy chunk: it is only loaded once Academy Mode shows its first film. */
function loadPosters(): Promise<PosterMap> {
  if (postersPromise) return postersPromise;
  postersPromise = import('virtual:desk2d-academy-posters')
    .then((m) => m.default)
    .catch(() => {
      postersPromise = null;
      return {};
    });
  return postersPromise;
}

export interface AcademyPanelProps {
  /** Canonical command the film belongs to (LINE, OFFSET …). */
  cmd: string;
  film: HelpVideoTutorial;
  collapsed: boolean;
  uiLang: AppLanguage;
  onToggleCollapsed: () => void;
  onClose: () => void;
}

/**
 * Academy Mode (Preview): a small, non-modal panel at the right edge of the canvas with the short guide
 * for the command just started. It never takes focus by itself, so the command keeps the keyboard and mouse.
 * Only the self-hosted poster and the title are shown; YouTube opens in the browser on Play.
 */
export const AcademyPanel: React.FC<AcademyPanelProps> = ({ cmd, film, collapsed, uiLang, onToggleCollapsed, onClose }) => {
  const L = (en: string, da: string) => trBi(en, da, uiLang);
  const bodyId = useId();
  const rootRef = useRef<HTMLElement>(null);
  const [posters, setPosters] = useState<PosterMap | null>(null);
  const [posterFailed, setPosterFailed] = useState(false);
  const [playStatus, setPlayStatus] = useState<'opened' | 'failed' | null>(null);

  useEffect(() => {
    let alive = true;
    void loadPosters().then((map) => {
      if (alive) setPosters(map);
    });
    return () => {
      alive = false;
    };
  }, []);
  useEffect(() => {
    setPosterFailed(false);
    setPlayStatus(null);
  }, [film.slug]);

  const poster = posters?.[film.slug];
  const shortLink = film.url.replace(/^https:\/\//, '');

  const close = () => {
    // Keep keyboard users in the drawing: hand focus back to the command line.
    if (rootRef.current?.contains(document.activeElement)) {
      const cli = document.querySelector<HTMLInputElement>('[data-testid="cli-input"]');
      cli?.focus();
    }
    onClose();
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    // Esc inside the panel closes the panel only; Esc in the drawing still cancels the command.
    e.preventDefault();
    e.stopPropagation();
    close();
  };
  const play = async () => {
    const ok = await openExternalHelpUrl(film.url);
    setPlayStatus(ok ? 'opened' : 'failed');
  };

  if (collapsed) {
    return (
      <aside
        ref={rootRef}
        className="academy-panel is-collapsed"
        data-testid="academy-panel"
        data-academy-cmd={cmd}
        data-academy-slug={film.slug}
        aria-label={L('Academy Mode', 'Academy Mode')}
        onKeyDown={onKeyDown}
      >
        <button
          type="button"
          className="academy-tab"
          data-testid="academy-expand"
          aria-expanded={false}
          title={L(`Show the short video for ${cmd}`, `Vis den korte film om ${cmd}`)}
          onClick={onToggleCollapsed}
        >
          <span className="academy-tab-icon" aria-hidden="true">▶</span>
          <span className="academy-tab-label">{L('Academy', 'Academy')}</span>
          <span className="academy-cmd-chip">{cmd}</span>
        </button>
      </aside>
    );
  }

  return (
    <aside
      ref={rootRef}
      className="academy-panel"
      data-testid="academy-panel"
      data-academy-cmd={cmd}
      data-academy-slug={film.slug}
      aria-label={L('Academy Mode', 'Academy Mode')}
      onKeyDown={onKeyDown}
    >
      <div className="academy-header">
        <span className="academy-title-row">
          <span className="academy-kicker">{L('Academy', 'Academy')}</span>
          <span className="academy-cmd-chip">{cmd}</span>
        </span>
        <button
          type="button"
          className="academy-icon-btn"
          data-testid="academy-collapse"
          aria-expanded={true}
          aria-controls={bodyId}
          aria-label={L('Fold the Academy panel', 'Fold Academy-panelet sammen')}
          title={L('Fold the panel (it stays folded for the next commands)', 'Fold panelet sammen (det forbliver sammenfoldet ved de næste kommandoer)')}
          onClick={onToggleCollapsed}
        >
          <span aria-hidden="true">›</span>
        </button>
        <button
          type="button"
          className="academy-icon-btn"
          data-testid="academy-close"
          aria-label={L('Close the Academy panel (Esc)', 'Luk Academy-panelet (Esc)')}
          title={L('Close (Esc). It opens again at the next command with a video. Turn Academy off in View → Academy.', 'Luk (Esc). Det åbner igen ved næste kommando med en film. Slå Academy fra under Vis → Academy.')}
          onClick={close}
        >
          <span aria-hidden="true">✕</span>
        </button>
      </div>
      <div id={bodyId} className="academy-body">
        <button
          type="button"
          className="academy-poster"
          data-testid="academy-play"
          style={{ aspectRatio: poster ? `${1 / poster.ratio}` : '16 / 9' }}
          aria-label={L(
            `Play “${film.title}” (${film.duration}) on YouTube. Opens in your browser.`,
            `Afspil “${film.title}” (${film.duration}) på YouTube. Åbner i din browser.`,
          )}
          onClick={() => void play()}
        >
          {poster && !posterFailed ? (
            <img
              src={poster.src}
              alt=""
              loading="lazy"
              decoding="async"
              draggable={false}
              onError={() => setPosterFailed(true)}
            />
          ) : (
            <span className="academy-poster-fallback" aria-hidden="true" />
          )}
          <span className="academy-play-glyph" aria-hidden="true">▶</span>
          <span className="academy-duration" aria-hidden="true">{film.duration}</span>
        </button>
        <h3 className="academy-film-title" data-testid="academy-film-title">{film.title}</h3>
        <p className="academy-note">
          {L('Click to play on YouTube in your browser.', 'Klik for at afspille på YouTube i din browser.')}
        </p>
        <p className="academy-status" role="status" data-testid="academy-status">
          {playStatus === 'opened'
            ? L('Opened in your browser.', 'Åbnet i din browser.')
            : playStatus === 'failed'
              ? L(`Could not open the browser. The video is at ${shortLink}`, `Browseren kunne ikke åbnes. Filmen ligger på ${shortLink}`)
              : ''}
        </p>
      </div>
    </aside>
  );
};
