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
  /** Canonical command just started (LINE, OFFSET …), or null before the first command. */
  cmd: string | null;
  /** The command's short guide, or null when it has none yet (neutral empty state). */
  film: HelpVideoTutorial | null;
  collapsed: boolean;
  uiLang: AppLanguage;
  onToggleCollapsed: () => void;
  onClose: () => void;
}

/**
 * Academy Mode (Preview): a slim, non-modal column docked beside the canvas with the short guide for the
 * command just started. It sits next to the drawing, never on top of it, and never takes focus by itself,
 * so the command keeps the keyboard and mouse. Only the self-hosted poster and the title are shown; YouTube
 * opens in the browser on Play.
 */
export const AcademyPanel: React.FC<AcademyPanelProps> = ({ cmd, film, collapsed, uiLang, onToggleCollapsed, onClose }) => {
  const L = (en: string, da: string) => trBi(en, da, uiLang);
  const bodyId = useId();
  const rootRef = useRef<HTMLElement>(null);
  const [posters, setPosters] = useState<PosterMap | null>(null);
  const [posterFailed, setPosterFailed] = useState(false);
  const [playStatus, setPlayStatus] = useState<'opened' | 'failed' | null>(null);

  const slug = film?.slug ?? '';
  useEffect(() => {
    if (!slug || posters) return;
    let alive = true;
    void loadPosters().then((map) => {
      if (alive) setPosters(map);
    });
    return () => {
      alive = false;
    };
  }, [slug, posters]);
  useEffect(() => {
    setPosterFailed(false);
    setPlayStatus(null);
  }, [slug]);

  const poster = slug ? posters?.[slug] : undefined;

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
  const play = async (url: string) => {
    const ok = await openExternalHelpUrl(url);
    setPlayStatus(ok ? 'opened' : 'failed');
  };

  if (collapsed) {
    return (
      <aside
        ref={rootRef}
        className="academy-panel academy-dock is-collapsed"
        data-testid="academy-panel"
        data-academy-cmd={cmd ?? ''}
        data-academy-slug={slug}
        aria-label={L('Academy Mode', 'Academy Mode')}
        onKeyDown={onKeyDown}
      >
        <button
          type="button"
          className="academy-tab"
          data-testid="academy-expand"
          aria-expanded={false}
          title={
            cmd
              ? L(`Show the Academy panel for ${cmd}`, `Vis Academy-panelet for ${cmd}`)
              : L('Show the Academy panel', 'Vis Academy-panelet')
          }
          onClick={onToggleCollapsed}
        >
          <span className="academy-tab-icon" aria-hidden="true">‹</span>
          <span className="academy-tab-label">{L('Academy', 'Academy')}</span>
          {cmd && <span className="academy-cmd-chip">{cmd}</span>}
        </button>
      </aside>
    );
  }

  return (
    <aside
      ref={rootRef}
      className="academy-panel academy-dock"
      data-testid="academy-panel"
      data-academy-cmd={cmd ?? ''}
      data-academy-slug={slug}
      aria-label={L('Academy Mode', 'Academy Mode')}
      onKeyDown={onKeyDown}
    >
      <div className="academy-header">
        <span className="academy-title-row">
          <span className="academy-kicker">{L('Academy', 'Academy')}</span>
          {cmd && <span className="academy-cmd-chip">{cmd}</span>}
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
          title={L('Close (Esc). It opens again at your next command. Turn Academy off in View → Academy.', 'Luk (Esc). Det åbner igen ved din næste kommando. Slå Academy fra under Vis → Academy.')}
          onClick={close}
        >
          <span aria-hidden="true">✕</span>
        </button>
      </div>
      <div id={bodyId} className="academy-body">
        {!film ? (
          <p className="academy-empty" data-testid="academy-empty" role="status">
            {cmd
              ? L(
                  `No short guide video for ${cmd} yet. F1 Help → Videos lists all guides.`,
                  `Der er endnu ingen kort film om ${cmd}. F1-hjælpen → Videoer viser alle film.`,
                )
              : L(
                  'Start a command, for example LINE, to see its short guide video here.',
                  'Start en kommando, fx LINE, for at se dens korte film her.',
                )}
          </p>
        ) : (
          <>
            <button
              type="button"
              className="academy-poster"
              data-testid="academy-play"
              style={{ aspectRatio: poster ? `${1 / poster.ratio}` : '16 / 9' }}
              aria-label={L(
                `Play “${film.title}” (${film.duration}) on YouTube. Opens in your browser.`,
                `Afspil “${film.title}” (${film.duration}) på YouTube. Åbner i din browser.`,
              )}
              onClick={() => void play(film.url)}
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
                  ? L(
                      `Could not open the browser. The video is at ${film.url.replace(/^https:\/\//, '')}`,
                      `Browseren kunne ikke åbnes. Filmen ligger på ${film.url.replace(/^https:\/\//, '')}`,
                    )
                  : ''}
            </p>
          </>
        )}
      </div>
    </aside>
  );
};
