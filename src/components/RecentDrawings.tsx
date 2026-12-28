import React, { useState } from 'react';
import { appLanguageTag, trFmt, trUi, type AppLanguage } from '@core/i18n';
import type { RecentEntry } from '@core/recentDrawings';

/** "Today 10:42", "Yesterday 09:10" or a date, in the user's language. */
/** `inSentence`: the relative day stays lower-case inside a sentence (»gemt i dag 14.24«). */
export function recentTimeText(ms: number, lang: AppLanguage, now = Date.now(), inSentence = false, timeStyle: 'short' | 'medium' = 'short'): string {
  try {
    const tag = appLanguageTag(lang);
    const time = new Intl.DateTimeFormat(tag, { timeStyle }).format(new Date(ms));
    const day = (t: number) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
    const diff = Math.round((day(now) - day(ms)) / 86_400_000);
    if (diff === 0 || diff === 1) {
      const word = new Intl.RelativeTimeFormat(tag, { numeric: 'auto' }).format(-diff, 'day');
      return (inSentence ? word : word.charAt(0).toLocaleUpperCase(tag) + word.slice(1)) + ' ' + time;
    }
    return new Intl.DateTimeFormat(tag, { dateStyle: 'medium', timeStyle }).format(new Date(ms));
  } catch {
    return new Date(ms).toLocaleString();
  }
}

/** Only the comparison needs second precision. Keep the recent list compact. */
export function recentComparisonTimes(copy: number, file: number, lang: AppLanguage, now = Date.now()) {
  const format = (ms: number) => recentTimeText(ms, lang, now, true, 'medium');
  return { time: format(copy), fileTime: format(file) };
}

/** Where the drawing went, in plain words. */
export function recentWhereText(entry: RecentEntry, lang: AppLanguage): string {
  if (entry.how === 'downloaded') return trUi('Downloaded to your Downloads folder', lang);
  if (entry.how === 'picked') return trUi('Saved where you chose', lang);
  return trUi('Opened from your computer', lang);
}

interface Props {
  place: 'menu' | 'welcome';
  entries: readonly RecentEntry[];
  lang: AppLanguage;
  max: number;
  onOpen: (entry: RecentEntry) => void;
  onRemove: (entry: RecentEntry) => void;
  onClear: () => void;
}

/** Recent Drawings in the File menu and on Welcome: shown only when the list is not empty. */
export function RecentDrawingsList({ place, entries, lang, max, onOpen, onRemove, onClear }: Props) {
  const [confirming, setConfirming] = useState(false);
  const shown = entries.slice(0, max);
  if (!shown.length) return null;
  const tr = (text: string) => trUi(text, lang);
  const menu = place === 'menu';
  const anyCopy = entries.some((e) => e.copy);
  return (
    <div className={`recent-drawings recent-drawings-${place}`} data-testid={`recent-drawings-${place}`}
      role="group" aria-label={tr(menu ? 'Recent Drawings' : 'Continue where you left off')}>
      <div className="recent-drawings-head">
        <span className={menu ? 'file-menu-section-label' : 'quick-template-title'}>
          {tr(menu ? 'Recent Drawings' : 'Continue where you left off')}
        </span>
        {!confirming && (
          <button type="button" className="recent-clear" data-testid="recent-clear" onClick={() => setConfirming(true)}>
            {tr('Clear list')}
          </button>
        )}
      </div>
      {confirming && (
        <div className="recent-clear-question" role="group">
          <span>{tr(anyCopy ? 'Delete the list and its local copies?' : 'Delete the list?')}</span>
          <button type="button" className="recent-btn danger" data-testid="recent-clear-confirm"
            onClick={() => { setConfirming(false); onClear(); }}>{tr('Clear')}</button>
          <button type="button" className="recent-btn" data-testid="recent-clear-cancel"
            onClick={() => setConfirming(false)}>{tr('Cancel')}</button>
        </div>
      )}
      {shown.map((entry) => (
        <div key={entry.id} className="recent-row-wrap">
          <button type="button" className="recent-row" data-testid="recent-row" role={menu ? 'menuitem' : undefined}
            title={entry.name} onClick={() => onOpen(entry)}>
            <span className="recent-row-name" data-testid="recent-row-name">{entry.name}</span>
            <span className="recent-row-meta" data-testid="recent-row-meta">
              {recentTimeText(entry.at, lang)} · {recentWhereText(entry, lang)}
            </span>
            {entry.copy && <span className="recent-row-copy" data-testid="recent-row-copy">{tr('Local copy')}</span>}
          </button>
          <button type="button" className="recent-row-remove" data-testid="recent-row-remove"
            aria-label={trFmt('Remove “{name}” from the list', { name: entry.name }, lang)}
            title={trFmt('Remove “{name}” from the list', { name: entry.name }, lang)}
            onClick={() => onRemove(entry)}>×</button>
        </div>
      ))}
      {anyCopy && (
        <p className="recent-copy-note" data-testid="recent-copy-note">
          {tr('Desk2D keeps a local copy of these drawings in this browser only. Clear list deletes the copies too.')}
        </p>
      )}
    </div>
  );
}

/** Your own templates under New from Template. */
export function MyTemplatesList({ entries, lang, onOpen, onRemove }: {
  entries: readonly RecentEntry[]; lang: AppLanguage; onOpen: (e: RecentEntry) => void; onRemove: (e: RecentEntry) => void;
}) {
  if (!entries.length) return null;
  return (
    <div className="recent-drawings recent-templates" data-testid="file-menu-my-templates" role="group" aria-label={trUi('My Templates', lang)}>
      <div className="file-menu-section-label">{trUi('My Templates', lang)}</div>
      {entries.map((entry) => (
        <div key={entry.id} className="recent-row-wrap">
          <button type="button" role="menuitem" className="recent-row" data-testid="my-template-row" title={entry.name} onClick={() => onOpen(entry)}>
            <span className="recent-row-name">{entry.name}</span>
            <span className="recent-row-meta">{recentTimeText(entry.at, lang)} · {recentWhereText(entry, lang)}</span>
            {entry.copy && <span className="recent-row-copy">{trUi('Local copy', lang)}</span>}
          </button>
          <button type="button" className="recent-row-remove" data-testid="my-template-remove"
            aria-label={trFmt('Remove “{name}” from the list', { name: entry.name }, lang)}
            title={trFmt('Remove “{name}” from the list', { name: entry.name }, lang)}
            onClick={() => onRemove(entry)}>×</button>
        </div>
      ))}
    </div>
  );
}
