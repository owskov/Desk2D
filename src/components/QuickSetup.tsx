import { ProgressSettings } from './ProgressSettings';
import React, { useEffect, useRef } from 'react';
import { getTauriInvoke } from '@core/appPreferences';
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
  useEffect(() => {
    if (manual) box.current?.querySelector('select')?.focus();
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
        e.stopImmediatePropagation();
        if (!outside(e) && manual) document.querySelector<HTMLElement>('[aria-controls="quick-setup"]')?.focus({ preventScroll: true });
        onDismiss('cancel');
      }
      else if (outside(e) && e.key !== 'Tab') onDismiss('outside');
    };
    window.addEventListener('pointerdown', click, true);
    window.addEventListener('keydown', key, true);
    return () => {
      window.removeEventListener('pointerdown', click, true);
      window.removeEventListener('keydown', key, true);
    };
  }, [manual, onDismiss]);
  return <div id="quick-setup" className="quick-setup" role="dialog" aria-labelledby="quick-title" ref={box} onKeyDown={e => e.stopPropagation()}>
    <div className="quick-setup-body">
      {recovery}
      <h3 id="quick-title">{tr('Quick setup')}</h3>
      <p>{manual
        ? tr('Your open drawings will stay unchanged.')
        : tr('Use Welcome on the Home tab to reopen these settings anytime.')}</p>
      {(__FREE2DCAD_ENABLE_AI__ || (__DESK2D_ENABLE_MCP__ && Boolean(getTauriInvoke()))) && (
        <p className="quick-ai-hint">{tr('To use AI Chat, go to Settings → Show Preview / Experimental Features.')}</p>
      )}
      <StartupFields compact value={value} onChange={onChange} />
      {usageCounterEnabled
        ? <ProgressSettings lang={lang} onDisableUsage={onDisableUsage} />
        : <p className="progress-status" role="status">{trUi('Usage statistics are off. You can turn them on in Settings.', lang, 'usage')}</p>}
    </div>
    <div className="quick-actions">
      <button className="btn-secondary" onClick={manual ? () => onDismiss('cancel') : onSkip}>{manual ? tr('Cancel') : tr('Skip')}</button>
      <button className="btn-primary" onClick={onAccept}>{manual ? tr('Save settings') : tr('Start drawing')}</button>
    </div>
  </div>;
}
