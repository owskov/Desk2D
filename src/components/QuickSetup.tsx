import { ProgressSettings } from './ProgressSettings';
import React, { useEffect, useRef } from 'react';
import {
  BLANK_DRAWING_TEMPLATES,
  SAMPLE_DRAWING_TEMPLATES,
  type DrawingTemplateId,
} from '@core/drawingTemplates';
import {
  normalizeStartupDrawing,
  startupUnits,
  type StartupDrawingOption,
  type StartupPreferences,
} from '@core/startupPreferences';
import { APP_LANGUAGES, normalizeAppLanguage, trUi } from '@core/i18n';

interface Props {
  value: StartupPreferences;
  onChange: (p: StartupPreferences) => void;
}

function templateToStartupDrawing(id: DrawingTemplateId): StartupDrawingOption {
  return id === 'floorplan' ? 'sample' : id;
}

function startupDrawingToOptionValue(value: StartupPreferences): StartupDrawingOption {
  if (value.drawing === 'blank') {
    if (value.units === 'mm') return 'blank-mm';
    if (value.units === 'in') return 'blank-in';
    return 'blank';
  }
  return value.drawing;
}

function applyDrawingChoice(value: StartupPreferences, next: StartupDrawingOption): StartupPreferences {
  if (next === 'blank-mm' || next === 'floorplan-empty-mm' || next === 'workshop-part-mm') {
    return { ...value, drawing: next, units: 'mm' };
  }
  if (next === 'blank-in') {
    return { ...value, drawing: next, units: 'in' };
  }
  return { ...value, drawing: next };
}

function applyUnitsChoice(value: StartupPreferences, nextUnits: StartupPreferences['units']): StartupPreferences {
  if (value.drawing === 'blank-mm' && nextUnits === 'in') {
    return { ...value, drawing: 'blank-in', units: nextUnits };
  }
  if (value.drawing === 'blank-in' && nextUnits === 'mm') {
    return { ...value, drawing: 'blank-mm', units: nextUnits };
  }
  if ((value.drawing === 'blank-mm' || value.drawing === 'blank-in') && nextUnits !== 'mm' && nextUnits !== 'in') {
    return { ...value, drawing: 'blank', units: nextUnits };
  }
  return { ...value, units: nextUnits };
}

export function StartupFields({
  value,
  onChange,
  compact,
  onQuickPickTemplate,
}: Props & { compact?: boolean; onQuickPickTemplate?: (p: StartupPreferences) => void }) {
  const lang = value.language;
  const tr = (text: string, ctx?: string) => trUi(text, lang, ctx);
  const selectedDrawing = startupDrawingToOptionValue(value);
  const hasCustomBlank = selectedDrawing === 'blank';
  const pickTemplate = (next: StartupPreferences) => (onQuickPickTemplate ? onQuickPickTemplate(next) : onChange(next));

  const optionControls = (
    <>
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
        <select value={value.units} onChange={e => onChange(applyUnitsChoice(value, e.target.value as StartupPreferences['units']))}>
          {startupUnits.filter(u => !compact || u === 'mm' || u === 'in' || u === value.units).map(u => <option key={u} value={u}>{u === 'mm' ? 'mm · A3 / A4' : u === 'in' ? 'in · Letter / Arch D' : u}</option>)}
        </select>
      </label>
    </>
  );

  return <div className="startup-fields">
    {compact ? (
      <div className="quick-template-picker" data-testid="welcome-start-templates" role="group" aria-label={tr('Start with')}>
        <div className="quick-template-title">{tr('Start with')}</div>
        <div className="quick-template-group">
          <div className="quick-template-group-label">{tr('Blank Templates')}</div>
          <div className="quick-template-chips">
            {BLANK_DRAWING_TEMPLATES.map((tpl) => {
              const opt = templateToStartupDrawing(tpl.id);
              const active = selectedDrawing === opt;
              return (
                <button
                  key={tpl.id}
                  type="button"
                  data-testid={`welcome-template-${tpl.id}`}
                  className={`quick-template-chip ${active ? 'active' : ''}`}
                  aria-pressed={active}
                  onClick={() => pickTemplate(applyDrawingChoice(value, opt))}
                >
                  <span className="quick-template-chip-label">{tr(tpl.label)}</span>
                  <span className="quick-template-chip-desc">{tr(tpl.description)}</span>
                </button>
              );
            })}
            {hasCustomBlank && (
              <button
                type="button"
                data-testid="welcome-template-blank-custom"
                className="quick-template-chip active"
                aria-pressed={true}
                onClick={() => pickTemplate({ ...value, drawing: 'blank' })}
              >
                {tr('Blank drawing')} ({value.units})
              </button>
            )}
          </div>
        </div>
        <div className="quick-template-group">
          <div className="quick-template-group-label">{tr('Sample Drawings')}</div>
          <div className="quick-template-chips">
            {SAMPLE_DRAWING_TEMPLATES.map((tpl) => {
              const opt = templateToStartupDrawing(tpl.id);
              const active = selectedDrawing === opt;
              return (
                <button
                  key={tpl.id}
                  type="button"
                  data-testid={`welcome-template-${tpl.id}`}
                  className={`quick-template-chip ${active ? 'active' : ''}`}
                  aria-pressed={active}
                  onClick={() => pickTemplate(applyDrawingChoice(value, opt))}
                >
                  <span className="quick-template-chip-label">{tr(tpl.label)}</span>
                  <span className="quick-template-chip-desc">{tr(tpl.description)}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    ) : (
      <label>{tr('Start with')}
        <select
          data-testid="startup-drawing-select"
          value={selectedDrawing}
          onChange={e => onChange(applyDrawingChoice(value, normalizeStartupDrawing(e.target.value)))}
        >
          <optgroup label={tr('Blank Templates')}>
            {BLANK_DRAWING_TEMPLATES.map((tpl) => (
              <option key={tpl.id} value={templateToStartupDrawing(tpl.id)} title={tr(tpl.description)}>
                {tr(tpl.label)}
              </option>
            ))}
            {hasCustomBlank && (
              <option value="blank">{tr('Blank drawing')} ({value.units})</option>
            )}
          </optgroup>
          <optgroup label={tr('Sample Drawings')}>
            {SAMPLE_DRAWING_TEMPLATES.map((tpl) => (
              <option key={tpl.id} value={templateToStartupDrawing(tpl.id)} title={tr(tpl.description)}>
                {tr(tpl.label)}
              </option>
            ))}
          </optgroup>
        </select>
      </label>
    )}
    {compact ? <div className="startup-compact-row">{optionControls}</div> : optionControls}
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
  manual: boolean; onSkip: () => void; onAccept: (draft?: StartupPreferences) => void; onDismiss: (reason: 'outside' | 'cancel') => void }) {
  const box = useRef<HTMLDivElement>(null);
  const lang = value.language;
  const tr = (text: string, ctx?: string) => trUi(text, lang, ctx);
  useEffect(() => {
    if (manual) box.current?.querySelector<HTMLElement>('button.quick-template-chip, select')?.focus();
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
      <div className="quick-setup-header">
        <h3 id="quick-title">{tr('Quick setup')}</h3>
        <p>{manual
          ? tr('Your open drawings will stay unchanged.')
          : tr('Use Welcome on the Home tab to reopen these settings anytime.')}</p>
      </div>
      {__DESK2D_ENABLE_MCP__ && <p className="quick-ai-hint">{tr('To use AI Chat, go to Settings → Show Preview / Experimental Features.')}</p>}
      {/* Recent drawings will slot cleanly above StartupFields in a follow-up task. */}
      <StartupFields
        compact
        value={value}
        onChange={onChange}
        onQuickPickTemplate={manual ? undefined : (next) => onAccept(next)}
      />
      {usageCounterEnabled
        ? <ProgressSettings lang={lang} onDisableUsage={onDisableUsage} />
        : <p className="progress-status" role="status">{trUi('Usage statistics are off. You can turn them on in Settings.', lang, 'usage')}</p>}
    </div>
    <div className="quick-actions">
      <button className="btn-secondary" onClick={manual ? () => onDismiss('cancel') : onSkip}>{manual ? tr('Cancel') : tr('Skip')}</button>
      <button className="btn-primary" onClick={() => onAccept()}>{manual ? tr('Save settings') : tr('Start drawing')}</button>
    </div>
  </div>;
}
