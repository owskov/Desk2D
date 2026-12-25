import { ProgressSettings } from './ProgressSettings';
import React, { useEffect, useRef } from 'react';
import { startupUnits, type StartupPreferences } from '@core/startupPreferences';
import { APP_LANGUAGES, normalizeAppLanguage, trUi } from '@core/i18n';

interface Props {
  value: StartupPreferences;
  onChange: (p: StartupPreferences) => void;
}

export function StartupFields({ value, onChange, compact }: Props & { compact?: boolean }) {
  const lang = value.language;
  const tr = (text: string, ctx?: string) => trUi(text, lang, ctx);
  return <div className="startup-fields">
    <label>{tr('Start with')}
      <select value={value.drawing} onChange={e => onChange({ ...value, drawing: e.target.value === 'blank' ? 'blank' : 'sample' })}>
        <option value="sample">{tr('Sample drawing')}</option>
        <option value="blank">{tr('Blank drawing')}</option>
      </select>
    </label>
    <label>{tr('Theme')}
      <select value={value.theme} onChange={e => onChange({ ...value, theme: e.target.value === 'light' ? 'light' : 'dark' })}>
        <option value="dark">{tr('Dark')}</option><option value="light">{tr('Light')}</option>
      </select>
    </label>
    <label>{tr('Language')}
      <select
        data-testid="settings-language-select"
        value={value.language}
        onChange={e => onChange({ ...value, language: normalizeAppLanguage(e.target.value) })}
      >
        {APP_LANGUAGES.map((entry) => (
          <option key={entry.code} value={entry.code}>
            {entry.nativeName} ({entry.shortCode})
          </option>
        ))}
      </select>
    </label>
    <label>{tr('New drawing units')}
      <select value={value.units} onChange={e => onChange({ ...value, units: e.target.value as StartupPreferences['units'] })}>
        {startupUnits.filter(u => !compact || u === 'mm' || u === 'in' || u === value.units).map(u => <option key={u} value={u}>{u === 'mm' ? 'mm · A3 / A4' : u === 'in' ? 'in · Letter / Arch D' : u}</option>)}
      </select>
    </label>
    <label className="startup-visibility">
      <input type="checkbox" checked={value.hideWelcome} onChange={e => onChange({ ...value, hideWelcome: e.target.checked })} />
      {tr("Don't show the welcome screen at startup")}
    </label>
  </div>;
}

export function QuickSetup({ value, manual, onChange, onAccept, onDismiss, onSkip, usageCounterEnabled, onDisableUsage, recovery }: Props & {
  usageCounterEnabled: boolean;
  /** gendan-besked-01: unsaved work found at start, shown first. */
  recovery?: React.ReactNode;
  onDisableUsage: () => void;
  manual: boolean; onSkip: () => void; onAccept: () => void; onDismiss: (reason: 'outside' | 'cancel') => void }) {
  const box = useRef<HTMLDivElement>(null);
  const lang = value.language;
  const tr = (text: string, ctx?: string) => trUi(text, lang, ctx);
  const restoreFocusAfterClose = () => {
    requestAnimationFrame(() => {
      if (document.activeElement && document.activeElement !== document.body) return;
      if (manual) {
        const trigger = document.querySelector<HTMLElement>('[aria-controls="quick-setup"]');
        if (trigger && trigger.getClientRects().length > 0) {
          trigger.focus({ preventScroll: true });
          return;
        }
      }
      document.querySelector<HTMLElement>('[data-testid="cli-input"]')?.focus({ preventScroll: true });
    });
  };
  useEffect(() => {
    const first = box.current?.querySelector<HTMLElement>(
      'select:not([disabled]), input:not([disabled]), button:not([disabled]), [tabindex]:not([tabindex="-1"])',
    );
    (first ?? box.current)?.focus({ preventScroll: true });
  }, [manual]);
  useEffect(() => {
    const outside = (e: Event) => !box.current?.contains(e.target as Node);
    const click = (e: PointerEvent) => {
      if (outside(e) && !(e.target instanceof Element && e.target.closest('[aria-controls="quick-setup"]'))) onDismiss('outside');
    };
    const key = (e: KeyboardEvent) => {
      // Esc in the unsaved-work discard question closes only that question (RecoveryPanel handles it).
      if (e.key === 'Escape' && box.current?.querySelector('.recovery-row.confirming')) return;
      if (e.key === 'Escape') {
        // One Esc closes Quick setup and nothing else (it must not also close the Academy panel behind it).
        e.preventDefault();
        e.stopImmediatePropagation();
        onDismiss('cancel');
        restoreFocusAfterClose();
        return;
      }
      if (e.key === 'Tab') {
        const focusables = Array.from(
          box.current?.querySelectorAll<HTMLElement>(
            'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
          ) ?? [],
        ).filter((el) => el.getClientRects().length > 0);
        if (focusables.length > 0) {
          const first = focusables[0];
          const last = focusables[focusables.length - 1];
          const active = document.activeElement as HTMLElement | null;
          if (e.shiftKey) {
            if (!active || active === first || !box.current?.contains(active)) {
              e.preventDefault();
              last.focus({ preventScroll: true });
            }
          } else if (!active || active === last || !box.current?.contains(active)) {
            e.preventDefault();
            first.focus({ preventScroll: true });
          }
        }
        return;
      }
      if (outside(e)) onDismiss('outside');
    };
    window.addEventListener('pointerdown', click, true);
    window.addEventListener('keydown', key, true);
    return () => {
      window.removeEventListener('pointerdown', click, true);
      window.removeEventListener('keydown', key, true);
    };
  }, [manual, onDismiss]);
  return <div id="quick-setup" className="quick-setup" role="dialog" aria-modal="true" aria-labelledby="quick-title" tabIndex={-1} ref={box} onKeyDown={e => e.stopPropagation()}>
    <div className="quick-setup-body">
      {recovery}
      <h3 id="quick-title">{tr('Quick setup')}</h3>
      <p>{manual
        ? tr('Your open drawings will stay unchanged.')
        : tr('Use Welcome on the Home tab to reopen these settings anytime.')}</p>
      {__DESK2D_ENABLE_MCP__ && <p className="quick-ai-hint">{tr('To use AI Chat, go to Settings → Show Preview / Experimental Features.')}</p>}
      <StartupFields compact value={value} onChange={onChange} />
      {usageCounterEnabled
        ? <ProgressSettings lang={lang} onDisableUsage={onDisableUsage} />
        : <p className="progress-status" role="status">{trUi('Usage statistics are off. You can turn them on in Settings.', lang, 'usage')}</p>}
    </div>
    <div className="quick-actions">
      <button type="button" className="btn-secondary" onClick={() => { if (manual) onDismiss('cancel'); else onSkip(); restoreFocusAfterClose(); }}>{manual ? tr('Cancel') : tr('Skip')}</button>
      <button type="button" className="btn-primary" onClick={() => { onAccept(); restoreFocusAfterClose(); }}>{manual ? tr('Save settings') : tr('Start drawing')}</button>
    </div>
  </div>;
}
