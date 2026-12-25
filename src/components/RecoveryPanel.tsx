import React, { useEffect, useRef, useState } from 'react';
import { appLanguageTag, formatUi, trUi, type AppLanguage } from '@core/i18n';
import type { RecoveryRow } from '@core/recoveryDrawings';

/** gendan-besked-01: the unsaved drawings Desk2D kept, first on the start card (or alone when it is turned off). */
export interface RecoveryStatus {
  kind: 'busy' | 'error' | 'info';
  text: string;
}

interface Props {
  rows: readonly RecoveryRow[];
  lang: AppLanguage;
  busy: boolean;
  status: RecoveryStatus | null;
  onRestoreAll: () => void;
  onRestore: (row: RecoveryRow) => void;
  onDiscard: (row: RecoveryRow) => void;
  /** Shown only on the card of its own; on the start card its buttons continue without losing anything. */
  onLater?: () => void;
  autoFocus?: boolean;
}

const tr = (text: string, lang: AppLanguage) => trUi(text, lang, 'recovery');

export function recoveryObjectsText(count: number | null, lang: AppLanguage): string {
  if (count === null) return '–';
  return count === 1 ? tr('1 object', lang) : formatUi(tr('{count} objects', lang), { count: count.toLocaleString(appLanguageTag(lang)) });
}

function timeText(ms: number, lang: AppLanguage): string {
  if (!ms) return '–';
  try {
    return new Intl.DateTimeFormat(appLanguageTag(lang), { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(ms));
  } catch {
    return new Date(ms).toLocaleString();
  }
}

export function RecoveryPanel({ rows, lang, busy, status, onRestoreAll, onRestore, onDiscard, onLater, autoFocus }: Props) {
  const [confirmKey, setConfirmKey] = useState<string | null>(null);
  const restoreAllRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (autoFocus) restoreAllRef.current?.focus({ preventScroll: true });
  }, [autoFocus]);
  useEffect(() => {
    if (confirmKey) confirmRef.current?.focus({ preventScroll: true });
  }, [confirmKey]);
  useEffect(() => {
    if (confirmKey && !rows.some((r) => r.key === confirmKey)) setConfirmKey(null);
  }, [rows, confirmKey]);
  useEffect(() => {
    if (!confirmKey) return;
    // Esc while the discard question is open closes only the question, wherever the keyboard is: the start card
    // and the card around the list leave Esc to it (they check for `.recovery-row.confirming`).
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      setConfirmKey(null);
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [confirmKey]);
  const many = rows.length > 1;
  return (
    <section className="recovery-section" data-testid="recovery-section" aria-labelledby="recovery-title"
      onKeyDown={(e) => {
        // Esc in the discard question only closes the question: it never deletes anything.
        if (e.key === 'Escape' && confirmKey) {
          e.preventDefault();
          e.stopPropagation();
          e.nativeEvent.stopImmediatePropagation();
          setConfirmKey(null);
        }
      }}>
      <h3 id="recovery-title">{tr('Unsaved work', lang)}</h3>
      <p className="recovery-lead">
        {many
          ? formatUi(tr('{count} drawings were not saved when Desk2D closed. They are kept until you choose what to do.', lang), { count: rows.length })
          : tr('A drawing was not saved when Desk2D closed. It is kept until you choose what to do.', lang)}
      </p>
      <ul className="recovery-list">
        {rows.map((row) => (
          <li key={row.key} className={`recovery-row${row.damaged ? ' damaged' : ''}${confirmKey === row.key ? ' confirming' : ''}`} data-testid="recovery-row">
            <div className="recovery-row-info">
              <span className="recovery-row-name" data-testid="recovery-row-name" title={row.name}>{row.name}</span>
              <span className="recovery-row-meta">
                <span data-testid="recovery-row-time">{timeText(row.updatedAt, lang)}</span>
                {' · '}
                <span data-testid="recovery-row-count">{recoveryObjectsText(row.objects, lang)}</span>
              </span>
              {row.damaged && <span className="recovery-row-damaged">{tr('This copy is damaged and cannot be opened.', lang)}</span>}
            </div>
            {confirmKey === row.key ? (
              <div className="recovery-row-actions recovery-confirm" role="group" aria-label={tr('Discard this unsaved drawing for good?', lang)}>
                <span className="recovery-confirm-text">{tr('Discard this unsaved drawing for good?', lang)}</span>
                <button type="button" ref={confirmRef} className="recovery-btn danger" data-testid="recovery-discard-confirm" disabled={busy}
                  onClick={() => { setConfirmKey(null); onDiscard(row); }}>{tr('Discard', lang)}</button>
                <button type="button" className="recovery-btn" data-testid="recovery-discard-cancel"
                  onClick={() => setConfirmKey(null)}>{tr('Keep', lang)}</button>
              </div>
            ) : (
              <div className="recovery-row-actions">
                {/* One drawing: the main button below restores it, so the line does not repeat it (User Test R1). */}
                {rows.length > 1 && (
                  <button type="button" className="recovery-btn" data-testid="recovery-restore-one" disabled={busy}
                    onClick={() => onRestore(row)}>{tr('Restore', lang)}</button>
                )}
                <button type="button" className="recovery-btn quiet" data-testid="recovery-discard" disabled={busy}
                  onClick={() => setConfirmKey(row.key)}>{tr('Discard…', lang)}</button>
              </div>
            )}
          </li>
        ))}
      </ul>
      {status && (
        <p className={`recovery-status ${status.kind}`} role={status.kind === 'error' ? 'alert' : 'status'} data-testid="recovery-status">
          {status.text}
        </p>
      )}
      <div className="recovery-actions">
        {onLater && (
          <button type="button" className="recovery-btn" data-testid="recovery-later" onClick={onLater}>{tr('Later', lang)}</button>
        )}
        <button type="button" ref={restoreAllRef} className="recovery-btn primary" data-testid="recovery-restore-all" disabled={busy}
          onClick={onRestoreAll}>{many ? formatUi(tr('Restore all ({count})', lang), { count: rows.length }) : tr('Restore', lang)}</button>
      </div>
      {!onLater && <p className="recovery-hint">{tr('You can also continue without restoring: nothing is lost, and the button in the tab bar shows this list again.', lang)}</p>}
    </section>
  );
}

/** The list on a card of its own: when the start card is turned off, or opened from the tab bar or File menu. */
export function RecoveryCard(props: Props & { onLater: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const { onLater } = props;
  useEffect(() => {
    const outside = (e: Event) => !box.current?.contains(e.target as Node);
    const click = (e: PointerEvent) => {
      if (outside(e) && !(e.target instanceof Element && e.target.closest('[data-recovery-opener]'))) onLater();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !box.current?.querySelector('.recovery-row.confirming')) onLater();
    };
    window.addEventListener('pointerdown', click, true);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('pointerdown', click, true);
      window.removeEventListener('keydown', key);
    };
  }, [onLater]);
  return (
    <div className="recovery-card" role="dialog" aria-labelledby="recovery-title" ref={box}>
      <RecoveryPanel {...props} />
    </div>
  );
}
