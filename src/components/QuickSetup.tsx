import { ProgressSettings } from './ProgressSettings';
import React, { useEffect, useRef } from 'react';
import { getTauriInvoke } from '@core/appPreferences';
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
import { APP_LANGUAGES, normalizeAppLanguage, trUi, type AppLanguage } from '@core/i18n';

interface Props {
  value: StartupPreferences;
  onChange: (p: StartupPreferences) => void;
  /** A language picked in the list whose texts are still loading: the list shows it, the texts follow once loaded. */
  languageChoice?: AppLanguage | null;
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

function applyUnitsChoice(
  value: StartupPreferences,
  nextUnits: StartupPreferences['units'],
  compact?: boolean,
): StartupPreferences {
  if (value.drawing === 'blank-mm' && nextUnits === 'in') {
    return { ...value, drawing: 'blank-in', units: nextUnits };
  }
  if (value.drawing === 'blank-in' && nextUnits === 'mm') {
    return { ...value, drawing: 'blank-mm', units: nextUnits };
  }
  if (value.drawing === 'blank' && nextUnits === 'mm') {
    return { ...value, drawing: 'blank-mm', units: nextUnits };
  }
  if (value.drawing === 'blank' && nextUnits === 'in') {
    return { ...value, drawing: 'blank-in', units: nextUnits };
  }
  if ((value.drawing === 'blank-mm' || value.drawing === 'blank-in') && nextUnits !== 'mm' && nextUnits !== 'in') {
    return { ...value, drawing: 'blank', units: nextUnits };
  }
  // In Quick setup (compact), picking a non-mm unit (cm, m, in, ft) while an mm sample/template is selected
  // switches to a blank drawing in that unit so "Start drawing" opens directly in the chosen unit.
  if (compact && nextUnits !== 'mm' && (value.drawing === 'sample' || value.drawing === 'flange' || value.drawing === 'floorplan-empty-mm' || value.drawing === 'workshop-part-mm')) {
    return { ...value, drawing: nextUnits === 'in' ? 'blank-in' : 'blank', units: nextUnits };
  }
  return { ...value, units: nextUnits };
}

function startupUnitOptionLabel(u: StartupPreferences['units']): string {
  switch (u) {
    case 'mm':
      return 'mm · A3 / A4';
    case 'cm':
      return 'cm · A3 / A4';
    case 'm':
      return 'm · A3 / A4';
    case 'in':
      return 'in · Letter / Arch D';
    case 'ft':
      return 'ft · Letter / Arch D';
    default:
      return u;
  }
}

export function StartupFields({
  value: shown,
  onChange,
  compact,
  languageChoice,
  onQuickPickTemplate,
  myTemplates,
  templatesOnly,
}: Props & {
  compact?: boolean; onQuickPickTemplate?: (p: StartupPreferences) => void;
  /** The user's own templates (browser edition), shown as one more group under Start with. */
  myTemplates?: React.ReactNode;
  /** Day 2 and later: only the drawings to start with, not the settings asked on the first start. */
  templatesOnly?: boolean;
}) {
  // Texts stay in the loaded language; every change carries the language picked in the list.
  const lang = shown.language;
  const value = languageChoice ? { ...shown, language: languageChoice } : shown;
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
        <select
          data-testid="startup-units-select"
          value={value.units}
          onChange={e => onChange(applyUnitsChoice(value, e.target.value as StartupPreferences['units'], compact))}
        >
          {startupUnits
            .filter(u => !compact || u === 'mm' || u === 'cm' || u === 'm' || u === 'in' || u === value.units)
            .map(u => <option key={u} value={u}>{startupUnitOptionLabel(u)}</option>)}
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
        {myTemplates}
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
    {templatesOnly ? null : compact ? <div className="startup-compact-row">{optionControls}</div> : optionControls}
    <label className="startup-visibility">
      <input type="checkbox" checked={value.hideWelcome} onChange={e => onChange({ ...value, hideWelcome: e.target.checked })} />
      {tr("Don't show the welcome screen at startup")}
    </label>
  </div>;
}

const QUICK_SETUP_FOCUSABLE_SELECTOR =
  'button:not([disabled]), select:not([disabled]), input:not([disabled]), textarea:not([disabled]), a[href], summary, [tabindex]:not([tabindex="-1"])';

/** Next focusable index inside Quick setup on Tab / Shift+Tab, wrapping cleanly from outside (-1) or the edges. */
export function nextQuickSetupFocusIndex(currentIndex: number, count: number, shiftKey: boolean): number {
  if (count <= 0) return -1;
  if (shiftKey) {
    return currentIndex <= 0 ? count - 1 : currentIndex - 1;
  }
  return currentIndex < 0 || currentIndex >= count - 1 ? 0 : currentIndex + 1;
}

function getQuickSetupFocusables(container: HTMLElement | null): HTMLElement[] {
  if (!container) return [];
  return Array.from(container.querySelectorAll<HTMLElement>(QUICK_SETUP_FOCUSABLE_SELECTOR)).filter(
    (el) => el.getClientRects().length > 0 && !el.closest('[hidden], [inert]') && !(el.closest('details:not([open])') && !el.closest('summary')),
  );
}

export function QuickSetup({ value, manual, onChange, onAccept, onDismiss, onSkip, usageCounterEnabled, onDisableUsage, recovery, languageChoice,
  returning, recent, myTemplates, onShowSetup }: Props & {
  usageCounterEnabled: boolean;
  /** gendan-besked-01: unsaved work found at start, shown first. */
  recovery?: React.ReactNode;
  /** seneste-filer-web: a later start (Quick setup was answered before) shows Welcome back, not the settings again. */
  returning?: boolean;
  /** Recent Drawings (browser edition), after unsaved work. */
  recent?: React.ReactNode;
  myTemplates?: React.ReactNode;
  /** Opens the full Quick setup from Welcome back. */
  onShowSetup?: () => void;
  onDisableUsage: () => void;
  manual: boolean; onSkip: () => void; onAccept: (draft?: StartupPreferences) => void; onDismiss: (reason: 'outside' | 'cancel') => void }) {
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
    const first = getQuickSetupFocusables(box.current)[0];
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
        // Keep Tab / Shift+Tab focus movement inside Quick setup; Shift+Tab as the first key moves backward into the
        // last control instead of closing the dialog or jumping to the status bar.
        const focusables = getQuickSetupFocusables(box.current);
        if (focusables.length > 0) {
          const active = document.activeElement as HTMLElement | null;
          const idx = active ? focusables.indexOf(active) : -1;
          const nextIdx = nextQuickSetupFocusIndex(idx, focusables.length, e.shiftKey);
          if (nextIdx >= 0) {
            e.preventDefault();
            e.stopImmediatePropagation();
            focusables[nextIdx].focus();
          }
        }
      }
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
      {returning && !manual ? (
        <div className="quick-setup-header">
          <h3 id="quick-title">{tr('Welcome back')}</h3>
          <p>{tr('Continue where you left off, or start a new drawing.')}</p>
        </div>
      ) : (
        <div className="quick-setup-header">
          <h3 id="quick-title">{tr('Quick setup')}</h3>
          <p>{manual
            ? tr('Your open drawings will stay unchanged.')
            : tr('Use Welcome on the Home tab to reopen these settings anytime.')}</p>
        </div>
      )}
      {recent}
      {(__FREE2DCAD_ENABLE_AI__ || (__DESK2D_ENABLE_MCP__ && Boolean(getTauriInvoke()))) && !(returning && !manual) && <p className="quick-ai-hint">{tr('To use AI Chat, go to Settings → Show Preview / Experimental Features.')}</p>}
      <StartupFields
        compact
        value={value}
        onChange={onChange}
        languageChoice={languageChoice}
        onQuickPickTemplate={manual ? undefined : (next) => onAccept(next)}
        myTemplates={myTemplates}
        templatesOnly={returning && !manual}
      />
      {returning && !manual ? null : usageCounterEnabled
        ? <ProgressSettings lang={lang} onDisableUsage={onDisableUsage} />
        : <p className="progress-status" role="status">{trUi('Usage statistics are off. You can turn them on in Settings.', lang, 'usage')}</p>}
    </div>
    <div className="quick-actions">
      {returning && !manual && onShowSetup && (
        <button type="button" className="quick-setup-link" data-testid="welcome-show-setup" onClick={onShowSetup}>{tr('Quick setup…')}</button>
      )}
      <button type="button" className="btn-secondary" onClick={() => { if (manual) onDismiss('cancel'); else onSkip(); restoreFocusAfterClose(); }}>{manual ? tr('Cancel') : returning ? tr('Close') : tr('Skip')}</button>
      <button type="button" className="btn-primary" onClick={() => { onAccept(); restoreFocusAfterClose(); }}>{manual ? tr('Save settings') : tr('Start drawing')}</button>
    </div>
  </div>;
}
