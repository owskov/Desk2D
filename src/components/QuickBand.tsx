import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  formatRibbonButtonTitle,
  getQuickBandEpoch,
  getQuickBandHistory,
  getQuickBandPrefs,
  QUICK_BAND_BUTTONS,
  QUICK_BAND_RECENT_MAX,
  quickBandLayout,
  quickBandMostUsed,
  subscribeQuickBand,
  trBi,
  trFmt,
  trUi,
  type AppLanguage,
  type QuickBandLayout,
  type QuickBandReason,
} from '@core/index';
import { CadIcon } from './CadIcons';
import { useCommandLearningEnabled } from './commandLearningStore';

/**
 * Quick Bar (Preview, `quick_band`): one row right below the Ribbon with three groups of icon buttons — Recently used,
 * Most used and Suggested next. Every button shows exactly the command's Ribbon icon; its name, how to type it and
 * why it is suggested show on hover and on keyboard focus and are read by screen readers.
 *
 * Nothing moves under the pointer: while the pointer is over the band or a button has focus, the buttons stay as they
 * are and change 300 ms after the pointer leaves. Most used is worked out when the band appears and after Clear
 * history, so it never reorders while you work.
 */
export interface QuickBandProps {
  uiLang: AppLanguage;
  activeCommand: string | null;
  selectionCount: number;
  /** A sheet (paper space) is active. */
  paper: boolean;
  customAliases?: Record<string, string>;
  lispCommands?: Record<string, string>;
  /** Whether a command may be shown (its feature group is on). */
  isVisible: (cmd: string) => boolean;
  onRunCommand: (cmd: string) => void;
  onHide: () => void;
  onToggleSuggestions: (on: boolean) => void;
  onClearHistory: () => void;
}

const SETTLE_MS = 300;
/** Keeps the tooltip (at most 320 px wide, centred on its button) inside the window. */
const tipX = (r: DOMRect) => Math.min(Math.max(r.left + r.width / 2, 168), window.innerWidth - 168);

function useQuickBandStore() {
  const history = useSyncExternalStore(subscribeQuickBand, getQuickBandHistory, getQuickBandHistory);
  const prefs = useSyncExternalStore(subscribeQuickBand, getQuickBandPrefs, getQuickBandPrefs);
  const epoch = useSyncExternalStore(subscribeQuickBand, getQuickBandEpoch, getQuickBandEpoch);
  return { history, prefs, epoch };
}

/** Width of one button slot (button + gap), read from the CSS so touch screens get their larger buttons. */
function slotWidth(el: HTMLElement | null): number {
  if (!el) return 40;
  const v = parseFloat(getComputedStyle(el).getPropertyValue('--quick-band-slot'));
  return Number.isFinite(v) && v > 0 ? v : 40;
}

function reasonText(reason: QuickBandReason, lang: AppLanguage): string {
  switch (reason.kind) {
    case 'selection':
      return trBi('Suggested for the selected objects', 'Forslag til de valgte objekter', lang);
    case 'paper':
      return trBi('Suggested for a sheet', 'Forslag til et ark', lang);
    case 'start':
      return trBi('Suggested for a new drawing', 'Forslag til en ny tegning', lang);
    case 'after': {
      const b = QUICK_BAND_BUTTONS[reason.cmd];
      return trFmt('Suggested after {v0}', { v0: b ? trUi(b.label, lang) : reason.cmd }, lang);
    }
  }
}

type Group = 'recent' | 'most' | 'next';

const QuickBandRow: React.FC<QuickBandProps> = ({
  uiLang,
  activeCommand,
  selectionCount,
  paper,
  customAliases,
  lispCommands,
  isVisible,
  onRunCommand,
  onHide,
  onToggleSuggestions,
  onClearHistory,
}) => {
  const { history, prefs, epoch } = useQuickBandStore();
  const learningEnabled = useCommandLearningEnabled();
  const baseId = useId();
  const bandRef = useRef<HTMLDivElement>(null);
  const recentRef = useRef<HTMLDivElement>(null);
  const [recentSlots, setRecentSlots] = useState(QUICK_BAND_RECENT_MAX);
  const [menuOpen, setMenuOpen] = useState(false);
  const [tip, setTip] = useState<{ cmd: string; text: string[]; x: number; y: number } | null>(null);

  // Most used: fixed while the band is shown, worked out again after Clear history.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const most = useMemo(() => quickBandMostUsed(getQuickBandHistory(), isVisible), [epoch, isVisible]);

  const ctx = { last: history.last, selectionCount, paper };
  const prevNextRef = useRef<readonly string[]>([]);
  const computed = useMemo<QuickBandLayout>(
    () => quickBandLayout(history, ctx, { most, suggestions: prefs.suggestions, prevNext: prevNextRef.current, isVisible }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [history, ctx.last, ctx.selectionCount > 0, ctx.paper, most, prefs.suggestions, isVisible],
  );

  // Hold the buttons still while the pointer is over the band or a button has focus.
  const [shown, setShown] = useState<QuickBandLayout>(computed);
  const holdRef = useRef({ pointer: false, focus: false });
  const settleTimer = useRef<number | null>(null);
  const latestRef = useRef(computed);
  latestRef.current = computed;
  const apply = useCallback(() => {
    if (holdRef.current.pointer || holdRef.current.focus) return;
    prevNextRef.current = latestRef.current.next;
    setShown(latestRef.current);
  }, []);
  useEffect(() => {
    if (!holdRef.current.pointer && !holdRef.current.focus) apply();
  }, [computed, apply]);
  // Turning suggestions off or Clear history is the user's own choice: show it at once.
  useEffect(() => {
    prevNextRef.current = latestRef.current.next;
    setShown(latestRef.current);
  }, [prefs.suggestions, epoch]);
  const release = useCallback(() => {
    if (settleTimer.current !== null) window.clearTimeout(settleTimer.current);
    settleTimer.current = window.setTimeout(() => {
      settleTimer.current = null;
      apply();
    }, SETTLE_MS);
  }, [apply]);
  useEffect(() => () => {
    if (settleTimer.current !== null) window.clearTimeout(settleTimer.current);
  }, []);

  // Recently used shows as many buttons as fit; the icons never shrink. The room is what the band has left after
  // the other groups, so a wide screen shows up to ten and a narrow one fewer.
  const measure = useCallback(() => {
    const band = bandRef.current;
    const el = recentRef.current;
    if (!band || !el) return;
    const cs = getComputedStyle(band);
    const gap = parseFloat(cs.columnGap) || 0;
    const inner = band.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
    const kids = Array.from(band.children).filter((k): k is HTMLElement => k instanceof HTMLElement && getComputedStyle(k).position !== 'absolute' && getComputedStyle(k).position !== 'fixed');
    const used = kids.reduce((sum, k) => sum + k.offsetWidth, 0) + gap * Math.max(0, kids.length - 1);
    const free = inner - used + el.offsetWidth;
    const n = Math.max(0, Math.min(QUICK_BAND_RECENT_MAX, Math.floor((free + 2) / slotWidth(band))));
    setRecentSlots((prev) => (prev === n ? prev : n));
  }, []);
  useLayoutEffect(() => {
    const band = bandRef.current;
    if (!band || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(band);
    return () => ro.disconnect();
  }, [measure]);
  // The other groups change width with their buttons and the language, so measure again after each render.
  useLayoutEffect(measure);

  const recent = shown.recent.slice(0, recentSlots);
  // Recently used keeps the same width (as many slots as fit, at most ten) whatever it holds, so the other groups
  // never move when it fills up or its text changes (User Test r3). Unused slots show as faint empty frames, so the
  // room reads as places for the next commands, not as a gap (User Test r2).
  const emptySlots = recent.length > 0 ? Math.max(0, recentSlots - recent.length) : 0;

  const groups: { id: Group; heading: string; cmds: readonly string[] }[] = [
    { id: 'recent', heading: trBi('Recently used', 'Senest brugte', uiLang), cmds: recent },
    { id: 'most', heading: trBi('Most used', 'Mest brugte', uiLang), cmds: shown.most },
  ];
  if (prefs.suggestions) groups.push({ id: 'next', heading: trBi('Suggested next', 'Forslag til næste', uiLang), cmds: shown.next });

  const reason = reasonText(shown.reason, uiLang);
  const describe = (cmd: string, group: Group): { name: string; lines: string[] } => {
    const b = QUICK_BAND_BUTTONS[cmd];
    const name = b ? trUi(b.label, uiLang) : cmd;
    const title = formatRibbonButtonTitle(name, cmd, uiLang, customAliases, undefined, learningEnabled, lispCommands);
    const how = title.startsWith(`${name} — `) ? title.slice(name.length + 3) : title === name ? '' : title;
    const lines = how ? [how] : [];
    if (group === 'next') lines.push(reason);
    else if (shown.marked.includes(cmd)) lines.push(`${trBi('Also suggested next (dashed frame)', 'Også et forslag til næste (stiplet ramme)', uiLang)} · ${reason}`);
    return { name, lines };
  };

  const showTip = (cmd: string, group: Group, el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    const { name, lines } = describe(cmd, group);
    setTip({ cmd, text: [name, ...lines], x: tipX(r), y: r.bottom + 6 });
  };
  const showToolTip = (key: string, text: string, el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    setTip({ cmd: key, text: [text], x: tipX(r), y: r.bottom + 6 });
  };

  // Roving tab stop: one Tab into the band, arrows between buttons.
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(bandRef.current?.querySelectorAll<HTMLButtonElement>('button[data-quick-band-item]') ?? []);
    const i = items.indexOf(document.activeElement as HTMLButtonElement);
    if (i < 0) return;
    let j = -1;
    if (e.key === 'ArrowRight') j = (i + 1) % items.length;
    else if (e.key === 'ArrowLeft') j = (i - 1 + items.length) % items.length;
    else if (e.key === 'Home') j = 0;
    else if (e.key === 'End') j = items.length - 1;
    else if (e.key === 'Escape') {
      if (menuOpen) setMenuOpen(false);
      else (document.activeElement as HTMLElement | null)?.blur();
      e.preventDefault();
      return;
    }
    if (j < 0) return;
    e.preventDefault();
    items.forEach((b, k) => (b.tabIndex = k === j ? 0 : -1));
    items[j].focus();
  };
  // Keep exactly one button reachable with Tab after the buttons change.
  useLayoutEffect(() => {
    const items = Array.from(bandRef.current?.querySelectorAll<HTMLButtonElement>('button[data-quick-band-item]') ?? []);
    if (!items.length) return;
    // Tab into the band lands on its first button; while focus is inside, the button in focus keeps the stop.
    const focused = items.indexOf(document.activeElement as HTMLButtonElement);
    const current = focused >= 0 ? focused : 0;
    items.forEach((b, k) => (b.tabIndex = k === current ? 0 : -1));
  });

  const tipId = `${baseId}-tip`;
  const menuId = `${baseId}-menu`;
  const optionsLabel = trBi('Quick Bar options', 'Indstillinger for hurtigbåndet', uiLang);
  const hideLabel = trBi('Hide the Quick Bar', 'Skjul hurtigbåndet', uiLang);

  useEffect(() => {
    if (!menuOpen) return;
    const close = (e: PointerEvent) => {
      if (!bandRef.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    window.addEventListener('pointerdown', close, true);
    return () => window.removeEventListener('pointerdown', close, true);
  }, [menuOpen]);

  return (
    <div
      ref={bandRef}
      className="quick-band"
      role="toolbar"
      aria-label={trBi('Quick Bar', 'Hurtigbånd', uiLang)}
      data-testid="quick-band"
      onKeyDown={onKeyDown}
      onPointerEnter={() => {
        holdRef.current.pointer = true;
        if (settleTimer.current !== null) window.clearTimeout(settleTimer.current);
      }}
      onPointerLeave={() => {
        holdRef.current.pointer = false;
        setTip(null);
        release();
      }}
      onFocus={() => {
        holdRef.current.focus = true;
      }}
      onBlur={(e) => {
        if (bandRef.current?.contains(e.relatedTarget as Node | null)) return;
        holdRef.current.focus = false;
        bandRef.current
          ?.querySelectorAll<HTMLButtonElement>('button[data-quick-band-item]')
          .forEach((b, k) => (b.tabIndex = k === 0 ? 0 : -1));
        setTip(null);
        release();
      }}
    >
      {groups.map((g, gi) => (
        <div
          key={g.id}
          className={`quick-band-group quick-band-${g.id}${gi === groups.length - 1 ? ' quick-band-last' : ''}`}
          role="group"
          aria-labelledby={`${baseId}-${g.id}`}
          data-quick-band-group={g.id}
        >
          <span className="quick-band-heading" id={`${baseId}-${g.id}`}>{g.heading}</span>
          <div
            className="quick-band-buttons"
            ref={g.id === 'recent' ? recentRef : undefined}
            style={g.id === 'recent' ? { width: `calc(var(--quick-band-slot) * ${recentSlots})` } : undefined}
          >
            {g.id === 'recent' && g.cmds.length === 0 && (
              <span className="quick-band-empty" data-testid="quick-band-recent-empty">
                {history.recent.length === 0
                  ? trBi('Your last commands appear here', 'Dine seneste kommandoer kommer her', uiLang)
                  : trBi(
                      'Your last commands are already in the groups to the right',
                      'Dine seneste kommandoer står allerede i grupperne til højre',
                      uiLang,
                    )}
              </span>
            )}
            {g.cmds.map((cmd) => {
              const b = QUICK_BAND_BUTTONS[cmd];
              if (!b) return null;
              const { name, lines } = describe(cmd, g.id);
              const descId = `${baseId}-${g.id}-${cmd}`;
              const marked = g.id === 'most' && shown.marked.includes(cmd);
              return (
                <button
                  key={cmd}
                  type="button"
                  data-quick-band-item=""
                  data-quick-band-cmd={cmd}
                  className={`quick-band-btn${activeCommand === cmd ? ' active' : ''}${marked ? ' suggested' : ''}`}
                  aria-label={name}
                  aria-describedby={lines.length ? descId : undefined}
                  aria-pressed={activeCommand === cmd ? true : undefined}
                  tabIndex={-1}
                  onPointerEnter={(e) => showTip(cmd, g.id, e.currentTarget)}
                  onPointerLeave={() => setTip(null)}
                  onFocus={(e) => {
                    if (e.currentTarget.matches(':focus-visible')) showTip(cmd, g.id, e.currentTarget);
                  }}
                  onBlur={() => setTip(null)}
                  onClick={(e) => {
                    setTip(null);
                    onRunCommand(cmd);
                    // Pointer clicks hand the keyboard back to the drawing, as Ribbon buttons do.
                    if (e.detail > 0) e.currentTarget.blur();
                  }}
                >
                  <CadIcon name={b.icon} size={22} />
                  {lines.length > 0 && <span id={descId} className="quick-band-sr">{lines.join('. ')}</span>}
                </button>
              );
            })}
            {g.id === 'recent' &&
              Array.from({ length: emptySlots }, (_, k) => <span key={`empty-${k}`} className="quick-band-slot" aria-hidden="true" />)}
          </div>
        </div>
      ))}
      <div className="quick-band-tools">
        <button
          type="button"
          data-quick-band-item=""
          className={`quick-band-btn quick-band-tool${menuOpen ? ' active' : ''}`}
          aria-label={optionsLabel}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          aria-controls={menuOpen ? menuId : undefined}
          data-testid="quick-band-options"
          tabIndex={-1}
          onPointerEnter={(e) => showToolTip('options', optionsLabel, e.currentTarget)}
          onPointerLeave={() => setTip(null)}
          onFocus={(e) => {
            if (e.currentTarget.matches(':focus-visible')) showToolTip('options', optionsLabel, e.currentTarget);
          }}
          onBlur={() => setTip(null)}
          onClick={() => {
            setTip(null);
            setMenuOpen((v) => !v);
          }}
        >
          <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <circle cx="5.5" cy="12" r="1.8" />
            <circle cx="12" cy="12" r="1.8" />
            <circle cx="18.5" cy="12" r="1.8" />
          </svg>
        </button>
        <button
          type="button"
          data-quick-band-item=""
          className="quick-band-btn quick-band-tool"
          aria-label={hideLabel}
          data-testid="quick-band-hide"
          tabIndex={-1}
          onPointerEnter={(e) => showToolTip('hide', hideLabel, e.currentTarget)}
          onPointerLeave={() => setTip(null)}
          onFocus={(e) => {
            if (e.currentTarget.matches(':focus-visible')) showToolTip('hide', hideLabel, e.currentTarget);
          }}
          onBlur={() => setTip(null)}
          onClick={() => {
            setTip(null);
            onHide();
          }}
        >
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <polyline points="6,15 12,9 18,15" />
          </svg>
        </button>
        {menuOpen && (
          <div className="quick-band-menu" role="menu" id={menuId} aria-label={optionsLabel} data-testid="quick-band-menu">
            <button
              type="button"
              role="menuitemcheckbox"
              aria-checked={prefs.suggestions}
              data-testid="quick-band-menu-suggestions"
              onClick={() => {
                onToggleSuggestions(!prefs.suggestions);
                setMenuOpen(false);
              }}
            >
              <span className="quick-band-check" aria-hidden="true">{prefs.suggestions ? '✓' : ''}</span>
              {trBi('Show Suggested next', 'Vis Forslag til næste', uiLang)}
            </button>
            <button
              type="button"
              role="menuitem"
              data-testid="quick-band-menu-clear"
              onClick={() => {
                onClearHistory();
                setMenuOpen(false);
              }}
            >
              <span className="quick-band-check" aria-hidden="true" />
              {trBi('Clear history', 'Ryd historik', uiLang)}
            </button>
            <button
              type="button"
              role="menuitem"
              data-testid="quick-band-menu-hide"
              onClick={() => {
                setMenuOpen(false);
                onHide();
              }}
            >
              <span className="quick-band-check" aria-hidden="true" />
              {hideLabel}
            </button>
          </div>
        )}
      </div>
      {tip && (
        <div className="quick-band-tip" id={tipId} role="tooltip" aria-hidden="true" style={{ left: tip.x, top: tip.y }} data-testid="quick-band-tip">
          <strong>{tip.text[0]}</strong>
          {tip.text.slice(1).map((t) => (
            <span key={t}>{t}</span>
          ))}
        </div>
      )}
    </div>
  );
};

/**
 * Memoised: the band renders again only when its own props or its store change, never on every zoom, pan or
 * pointer move of the drawing (hurtigbaand-03 speed check).
 */
export const QuickBand = React.memo(QuickBandRow);
