import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { openExternalHelpUrl, trBi, type AppLanguage, type HelpVideoTutorial } from '@core/index';
import { openHelpVideoWindow, trFmt, type AcademyView, type HelpVideoOpenResult } from '@core/index';
import { AcademyResizeHandle, AcademyViewPicker, AcademyWidthButtons, keepFocus } from './AcademyControls';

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
  /** How the panel shows itself (F-061). Without it the panel behaves as before (fold button, no picker). */
  view?: AcademyView;
  onChangeView?: (view: AcademyView) => void;
  /** The width the user chose (px), or null for the standard width. */
  width?: number | null;
  onResize?: (width: number, commit: boolean) => void;
  /** Called with the outcome after Play (for the anonymous Academy counters). */
  onPlayed?: (how: HelpVideoOpenResult) => void;
}

/**
 * Academy Mode (Preview): a slim, non-modal column docked beside the canvas with the short guide for the
 * command just started. It sits next to the drawing, never on top of it, and never takes focus by itself,
 * so the command keeps the keyboard and mouse. Only the self-hosted poster and the title are shown; YouTube
 * opens in the browser on Play.
 */
export const AcademyPanel: React.FC<AcademyPanelProps> = ({
  cmd,
  film,
  collapsed,
  uiLang,
  onToggleCollapsed,
  onClose,
  view,
  onChangeView,
  width = null,
  onResize,
  onPlayed,
}) => {
  const L = (en: string, da: string) => trBi(en, da, uiLang);
  const bodyId = useId();
  const rootRef = useRef<HTMLElement>(null);
  const [posters, setPosters] = useState<PosterMap | null>(null);
  const [posterFailed, setPosterFailed] = useState(false);
  const [playStatus, setPlayStatus] = useState<'opened' | 'failed' | null>(null);
  // The browser did not allow a separate window, so the film went to a new tab as before (F-061).
  const [tabFallback, setTabFallback] = useState(false);
  const [measuredWidth, setMeasuredWidth] = useState(0);
  useLayoutEffect(() => {
    if (!collapsed && rootRef.current) setMeasuredWidth(rootRef.current.offsetWidth);
  }, [collapsed, width]);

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
    setTabFallback(false);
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
    // Desk2D's own film addresses open in a separate window; any other address the way it always did.
    const how: HelpVideoOpenResult = await openHelpVideoWindow(url).then((r) =>
      r === 'failed' ? openExternalHelpUrl(url).then((ok) => (ok ? 'browser' : 'failed')) : r,
    );
    setPlayStatus(how === 'failed' ? 'failed' : 'opened');
    setTabFallback(how === 'tab');
    onPlayed?.(how);
  };
  const panelWidthNow = () => rootRef.current?.offsetWidth ?? measuredWidth;
  const widthStyle = width ? { width: `${width}px` } : undefined;

  if (collapsed) {
    return (
      <aside
        ref={rootRef}
        className="academy-panel academy-dock is-collapsed"
        data-academy-view={view ?? ''}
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
          {film && <span className="academy-tab-film" data-testid="academy-tab-film" aria-hidden="true">▶</span>}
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
      data-academy-view={view ?? ''}
      aria-label={L('Academy Mode', 'Academy Mode')}
      onKeyDown={onKeyDown}
      style={widthStyle}
    >
      {onResize && (
        <AcademyResizeHandle valueNow={width ?? measuredWidth} getWidth={panelWidthNow} uiLang={uiLang} onResize={onResize} />
      )}
      <div className="academy-header">
        <span className="academy-title-row">
          <span className="academy-kicker">{L('Academy', 'Academy')}</span>
          {cmd && <span className="academy-cmd-chip">{cmd}</span>}
        </span>
        {view !== 'always' && (
        <button
          type="button"
          className="academy-icon-btn"
          data-testid="academy-collapse"
          aria-expanded={true}
          aria-controls={bodyId}
          aria-label={L('Fold the Academy panel', 'Fold Academy-panelet sammen')}
          title={view === 'dynamic'
            ? L('Fold the panel (it opens again at the next command with a film)', 'Fold panelet sammen (det åbner igen ved næste kommando med en film)')
            : L('Fold the panel (it stays folded for the next commands)', 'Fold panelet sammen (det forbliver sammenfoldet ved de næste kommandoer)')}
          onClick={onToggleCollapsed}
        >
          <span aria-hidden="true">›</span>
        </button>
        )}
        <button
          type="button"
          className="academy-icon-btn"
          data-testid="academy-close"
          aria-label={L('Close the Academy panel (Esc)', 'Luk Academy-panelet (Esc)')}
          title={L('Close (Esc) and turn Academy Mode off. Turn it on again in View → Academy.', 'Luk (Esc), og slå Academy Mode fra. Slå den til igen under Visning → Academy.')}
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
              // User Test F-061 R1-3: a mouse click on Play must not move the keyboard away from the running command.
              onMouseDown={keepFocus}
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
              {playStatus === 'opened' && !tabFallback
                ? L('Opened in your browser.', 'Åbnet i din browser.')
                : playStatus === 'failed'
                  ? L(
                      `Could not open the browser. The video is at ${film.url.replace(/^https:\/\//, '')}`,
                      `Browseren kunne ikke åbnes. Filmen ligger på ${film.url.replace(/^https:\/\//, '')}`,
                    )
                  : ''}
            </p>

            {tabFallback && (() => {
              // User Test F-061 R1-5: one message only, and the address is a link the user can click.
              const [before, after = ''] = trFmt(
                'Your browser did not open a separate window. If no new tab opened either, the film is at {v0}',
                { v0: '\u0000' },
                uiLang,
              ).split('\u0000');
              return (
                <p className="academy-note" data-testid="academy-fallback">
                  {before}
                  <a href={film.url} target="_blank" rel="noopener noreferrer" data-testid="academy-fallback-link">
                    {film.url.replace(/^https:\/\//, '')}
                  </a>
                  {after}
                </p>
              );
            })()}
          </>
        )}
      </div>
      {((view && onChangeView) || onResize) && (
        <div className="academy-footer">
          {view && onChangeView && <AcademyViewPicker view={view} uiLang={uiLang} onChange={onChangeView} />}
          {onResize && <AcademyWidthButtons getWidth={panelWidthNow} uiLang={uiLang} onResize={onResize} />}
        </div>
      )}
    </aside>
  );
};
