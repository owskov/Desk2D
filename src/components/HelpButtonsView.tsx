import React from 'react';
import {
  type AppLanguage,
  getRibbonTabLabel,
  getVisibleRibbonTabs,
  type HelpVideoTutorial,
  trFmt,
  trUi,
  tUi,
} from '@core/index';
import {
  type HelpFunction,
  type HelpPlace,
  type HelpPlaceContext,
  HELP_PLACES,
  helpVideoPath,
  placeAvailability,
  placeSteps,
  placeText,
  plainButtonText,
  ribbonTabLayout,
  typedCommandHint,
  withoutEndStop,
} from '@core/helpButtons';
import { previewGateButtonLabel } from '@core/previewGate';
import { CadIcon } from './CadIcons';

/** The button as it looks on the Ribbon, Quick Access bar, File menu or status bar (not clickable). */
export const HelpButtonFace: React.FC<{ place?: HelpPlace; fn: HelpFunction; lang: AppLanguage; big?: boolean }> = ({ place, fn, lang, big }) => {
  if (!place) {
    return (
      <span className="help-face help-face-cmd" aria-hidden="true">
        <code>{fn.command?.name ?? fn.id}</code>
      </span>
    );
  }
  const label = placeText(place, 'label', lang);
  if (place.at === 'ribbon') {
    const large = big || place.large;
    return (
      <span className={`help-face cad-tool-btn ${large ? 'large' : 'compact'}`} aria-hidden="true">
        {place.icon && <CadIcon name={place.icon} size={large ? 20 : 15} />}
        <span>{label}</span>
      </span>
    );
  }
  if (place.at === 'qat') {
    return (
      <span className="help-face qat-btn" aria-hidden="true">
        {place.icon && <CadIcon name={place.icon} size={14} />}
        {label && <span>{label}</span>}
      </span>
    );
  }
  if (place.at === 'status') {
    return <span className="help-face st-btn" aria-hidden="true">{label}</span>;
  }
  return <span className="help-face help-face-menu" aria-hidden="true">{label}</span>;
};

/** »Home › Modify › Fillet« as separate steps. */
export const HelpPlacePath: React.FC<{ steps: string[]; className?: string }> = ({ steps, className }) => (
  <span className={`help-path ${className ?? ''}`}>
    {steps.map((s, i) => (
      <React.Fragment key={i}>
        {i > 0 && <><span className="help-path-sep" aria-hidden="true"> › </span><span className="help-sr-only">, </span></>}
        <span className={i === steps.length - 1 ? 'help-path-last' : undefined}>{s}</span>
      </React.Fragment>
    ))}
  </span>
);

/** Keep the path in sync when the Ribbon folds a group into a menu. */
export function useNarrowHelpRibbon() {
  const [narrow, setNarrow] = React.useState(() => typeof window !== 'undefined' && window.innerWidth < 1400);
  React.useEffect(() => {
    const media = window.matchMedia?.('(max-width: 1399px)');
    if (!media) return;
    const update = () => setNarrow(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  return narrow;
}

export const HelpVideoPath: React.FC<{
  video: HelpVideoTutorial;
  ctx: HelpPlaceContext;
  buttons: ReadonlyMap<string, HelpFunction>;
}> = ({ video, ctx, buttons }) => {
  const path = helpVideoPath(video, ctx, buttons);
  if (!path) return null;
  const { lang } = ctx;
  return (
    <div className="help-video-path">
      {path.desktopOnly ? trUi('In the desktop app:', lang) : trUi('In your app:', lang)}{' '}
      <HelpPlacePath steps={path.steps} />
      {path.preview && <span className="help-video-preview"> · {trUi('Preview feature', lang)}</span>}
      {path.hidden && <div>{trFmt('On the {tab} tab, which you have hidden', { tab: path.steps[0] }, lang)}</div>}
    </div>
  );
};

/** A small map of where the button sits: the Ribbon tabs and groups, the File menu, the status bar. */
export const HelpPlaceMap: React.FC<{ place: HelpPlace; ctx: HelpPlaceContext }> = ({ place, ctx }) => {
  const { lang } = ctx;
  if (place.at === 'ribbon' && place.tab) {
    const tabs = getVisibleRibbonTabs(ctx.showPreviewFeatures);
    const hidden = new Set(ctx.hiddenTabs ?? []);
    const groups = ribbonTabLayout(place.tab, ctx);
    return (
      <div className="help-map" aria-hidden="true" data-testid="help-map">
        <div className="help-map-tabs">
          {tabs.map((t) => (
            <span key={t} className={`help-map-tab${t === place.tab ? ' on' : ''}${hidden.has(t) ? ' hidden' : ''}`}>
              {getRibbonTabLabel(t, lang)}
            </span>
          ))}
        </div>
        <div className="help-map-strip">
          {groups.map((g) => {
            const on = g.key === (place.group ?? '');
            return (
              <div key={g.key} className={`help-map-group${on ? ' on' : ''}`}>
                <div className="help-map-btns">
                  {g.buttons.map((b, i) => {
                    const target = b.cmd === place.cmd && b.label === place.label && b.slideId === place.slideId;
                    return <span key={i} className={`help-map-btn${b.large ? ' large' : ''}${b.slideId ? ' slide' : ''}${target ? ' on' : ''}`} />;
                  })}
                </div>
                <div className="help-map-gtitle">{g.group}</div>
              </div>
            );
          })}
        </div>
      </div>
    );
  }
  // The File menu is long: show only the section the button is in, so the card stays short.
  const same = HELP_PLACES.filter((p) => p.at === place.at
    && (p.mode === 'both' || p.mode === (ctx.showPreviewFeatures ? 'preview' : 'core'))
    && (place.at !== 'file' || p.group === place.group));
  const title = place.at === 'qat' ? trUi('Quick Access bar', lang)
    : place.at === 'file' ? `${trUi('File ▾', lang)}${place.group ? ` › ${placeText(place, 'group', lang)}` : ''}`
      : place.at === 'status' ? trUi('Status bar', lang) : trUi('Right-click on the drawing', lang);
  return (
    <div className={`help-map help-map-${place.at}`} aria-hidden="true" data-testid="help-map">
      <div className="help-map-title">{title}</div>
      <div className="help-map-items">
        {same.map((p, i) => (
          <span key={i} className={`help-map-item${p.cmd === place.cmd && p.label === place.label ? ' on' : ''}`}>
            {plainButtonText(placeText(p, 'label', lang)) || (p.icon === 'UNDO' ? '↶' : p.icon === 'REDO' ? '↷' : '•')}
          </span>
        ))}
      </div>
    </div>
  );
};

export interface HelpFunctionCardProps {
  fn: HelpFunction;
  ctx: HelpPlaceContext;
  /** Heading level text above the card, e.g. »Best answer«. */
  badge?: string;
  video?: React.ReactNode;
  canRun: boolean;
  onShow: (fn: HelpFunction, place: HelpPlace) => void;
  onRun: (fn: HelpFunction) => void;
  showRef?: React.Ref<HTMLButtonElement>;
  /** A Preview tool shown while Preview features are off: it has no button yet, so say how to get it. */
  previewOff?: boolean;
  /** Turns Preview features on so the user gets the button right away. */
  onEnablePreview?: () => void;
}

/** The answer: the button as it looks, what it does, where it sits, a map, and »Show on the Ribbon«. */
export const HelpFunctionCard: React.FC<HelpFunctionCardProps> = ({ fn, ctx, badge, video, canRun, onShow, onRun, showRef, previewOff, onEnablePreview }) => {
  const { lang } = ctx;
  const place = fn.places[0];
  const avail = placeAvailability(fn, ctx);
  const typed = typedCommandHint(fn);
  const others = fn.places.slice(1, 4);
  const headingId = `help-card-${fn.id}`;
  return (
    <section className="help-card" aria-labelledby={headingId} data-testid="help-card" data-cmd={fn.id}>
      {badge && <div className="help-card-badge">{badge}</div>}
      <div className="help-card-top">
        <HelpButtonFace place={place ?? fn.hiddenPlaces[0]} fn={fn} lang={lang} big />
        <div className="help-card-title">
          <h4 id={headingId}>{fn.name}</h4>
          {fn.description && <p>{fn.description}</p>}
        </div>
      </div>
      {place ? (
        <div className="help-card-where">
          <span className="help-card-where-label">{trUi('Where:', lang)}</span>
          <HelpPlacePath steps={placeSteps(place, ctx, fn.name)} />
        </div>
      ) : avail?.kind === 'hidden-tab' ? (
        <p className="help-card-note" role="note">
          {trFmt('The button is on the {tab} tab, which you have hidden. Show the tab again with the »{button}« button to the right of the Ribbon tabs.', {
            tab: getRibbonTabLabel(avail.tab, lang),
            button: tUi('ribbon.customize.buttonTitle', lang),
          }, lang)}
        </p>
      ) : (
        <p className="help-card-note" role="note">
          {typed ? trFmt('Only as a command: type {cmd} on the command line and press Enter.', { cmd: fn.command?.name ?? fn.id }, lang)
            : trUi('This function has no button of its own.', lang)}
        </p>
      )}
      {place && <HelpPlaceMap place={place} ctx={ctx} />}
      <div className="help-card-actions">
        {place && !previewOff && avail?.kind !== 'context' && avail?.kind !== 'conditional-unavailable' && (
          <button type="button" ref={showRef} className="help-card-show" data-testid="help-show-on-ribbon" onClick={() => onShow(fn, place)}>
            {place.at === 'ribbon' ? trUi('Show on the Ribbon', lang) : trUi('Show the button', lang)}
          </button>
        )}
        {previewOff && onEnablePreview && (
          <button type="button" ref={showRef} className="help-card-show" data-testid="help-turn-on-preview" onClick={onEnablePreview}>
            {previewGateButtonLabel(lang)}
          </button>
        )}
        {place?.at === 'context' && !previewOff && (
          <span className="help-card-note">{trUi('Right-click on the drawing to open this menu.', lang)}</span>
        )}
        {avail?.kind === 'conditional-unavailable' && (
          <p className="help-card-note" role="note" data-testid="help-conditional-note">
            {avail.reason === 'versions'
              ? trUi('Available in File ▾ once this drawing has been saved in the desktop app.', lang)
              : trUi('Appears in File ▾ and next to the tabs whenever Desk2D has unsaved work to recover.', lang)}
          </p>
        )}
        {canRun && fn.command && (
          <button type="button" className="mini-btn help-card-run" data-testid="help-run" onClick={() => onRun(fn)}>
            {trFmt('Start {name}', { name: fn.name }, lang)}
          </button>
        )}
      </div>
      {fn.preview && (
        <p className="help-card-note help-card-preview" role="note">
          {previewOff
            ? trUi('Preview feature: turn on Preview features in Settings to get its button.', lang)
            : trUi('Preview feature: it is shown because Preview features are on in Settings, and it may still change.', lang)}
        </p>
      )}
      {place && ctx.narrow && place.narrowSlide && (
        <p className="help-card-note" role="note">{trFmt('In a narrow window the button is under {menu} ▾.', { menu: placeText(place, 'narrowSlide', lang) }, lang)}</p>
      )}
      {others.length > 0 && (
        <div className="help-card-also">
          <span className="help-card-where-label">{trUi('Also here:', lang)}</span>
          <ul>
            {others.map((p, i) => <li key={i}><HelpPlacePath steps={placeSteps(p, ctx, fn.name)} /></li>)}
          </ul>
        </div>
      )}
      {typed && place && (
        <div className="help-card-typed">
          {trUi('Or type:', lang)} <code>{typed}</code>
        </div>
      )}
      {video}
    </section>
  );
};

/** One function in the list: the button, its name, a short line and where it sits. */
export const HelpFunctionRow: React.FC<{
  fn: HelpFunction;
  place?: HelpPlace;
  ctx: HelpPlaceContext;
  selected: boolean;
  onSelect: (fn: HelpFunction, place?: HelpPlace) => void;
  onKeyNav: (e: React.KeyboardEvent<HTMLButtonElement>) => void;
  showPath?: boolean;
}> = ({ fn, place, ctx, selected, onSelect, onKeyNav, showPath = true }) => {
  const steps = place ? placeSteps(place, ctx, fn.name) : null;
  const hiddenTab = !place ? fn.hiddenPlaces[0]?.tab : undefined;
  const typed = !place && !hiddenTab && fn.command ? fn.command.name : null;
  const hiddenText = hiddenTab ? trFmt('On the {tab} tab, which you have hidden', { tab: getRibbonTabLabel(hiddenTab, ctx.lang) }, ctx.lang) : null;
  return (
    <button
      type="button"
      className={`help-fn-row${selected ? ' selected' : ''}`}
      data-testid="help-fn-row"
      data-cmd={fn.id}
      aria-pressed={selected}
      // One clear name for screen readers: »Trim. Trim objects to … Where: Start, Redigér, Trim«.
      aria-label={[
        fn.name,
        fn.description,
        steps ? `${trUi('Where:', ctx.lang)} ${steps.join(', ')}` : hiddenText ?? (typed ? trFmt('Only as a command: type {cmd}', { cmd: typed }, ctx.lang) : ''),
      ].map((part) => withoutEndStop(part)).filter(Boolean).join('. ')}
      onClick={() => onSelect(fn, place)}
      onFocus={() => onSelect(fn, place)}
      onKeyDown={onKeyNav}
    >
      <HelpButtonFace place={place} fn={fn} lang={ctx.lang} />
      <span className="help-fn-text">
        <span className="help-fn-name">{fn.name}</span>
        {fn.description && <span className="help-fn-desc">{fn.description}</span>}
        {showPath && steps && <HelpPlacePath steps={steps} className="help-fn-path" />}
        {hiddenText && <span className="help-fn-path">{hiddenText}</span>}
        {typed && <span className="help-fn-path">{trFmt('Only as a command: type {cmd}', { cmd: typed }, ctx.lang)}</span>}
      </span>
    </button>
  );
};
