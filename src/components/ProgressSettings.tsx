import React, { useState } from 'react';
import { readUsageCounterEnabled, USAGE_COUNTER_ENABLED_STORAGE_KEY } from '@core/appPreferences';
import { purposes, sectors, progressChoice, progressAnswersSaved, setProgressOptIn } from '@core/progressMetrics';
import { trUi, type AppLanguage } from '@core/i18n';

type Props = {
  lang: AppLanguage;
  onDisableUsage?: () => void;
  basic?: boolean;
  onChangeBasic?: (enabled: boolean) => void;
};

// Every text below is translated in src/locales/ui/*.json under the `usage::` prefix.
export function ProgressSettings({ lang, onDisableUsage, basic = true, onChangeBasic }: Props) {
  const t = (text: string) => trUi(text, lang, 'usage');
  const [choice, setChoice] = useState(progressChoice);
  const [answered, setAnswered] = useState(progressAnswersSaved);
  const [notice, setNotice] = useState('');
  const [saving, setSaving] = useState(false);
  const [retry, setRetry] = useState(false);
  React.useEffect(() => {
    const sync = (event: StorageEvent) => {
      const current = progressChoice();
      setChoice(current);
      setAnswered(progressAnswersSaved());
      if (current !== choice || event.key === USAGE_COUNTER_ENABLED_STORAGE_KEY || event.key === null) {
        setNotice('');
        setFailed(false);
        resetAnswers();
      }
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, [choice]);
  const [purpose, setPurpose] = useState<(typeof purposes)[number]>('unknown');
  const [sector, setSector] = useState<(typeof sectors)[number]>('unknown');
  const [share, setShare] = useState(false);
  const [failed, setFailed] = useState(false);
  const enabled = basic && choice !== false;
  const labels = [t('Work'), t('Personal / hobby'), t('Education'), t('Mixed'), t('No answer')];
  const industry = [
    t('Construction'),
    t('Architecture and consulting'),
    t('Metal and machinery'),
    t('Wood and furniture'),
    t('Electrical'),
    t('Landscaping'),
    t('Teaching and research'),
    t('Other'),
    t('No answer'),
  ];
  function resetAnswers() {
    setRetry(false);
    setPurpose('unknown');
    setSector('unknown');
    setShare(false);
  }

  const title = t('Anonymous usage statistics');
  const saveLabel = t('Save answers');
  const finalNote = t('Answers cannot be edited later.');
  const receipt = t('Your answers are saved.');
  const status = notice || (answered && enabled ? receipt + ' ' + finalNote : '');

  function toggle(next: boolean, main: boolean) {
    if (main) onChangeBasic?.(next);
    else void setProgressOptIn(next);
    const saved = progressChoice();
    const ok = main ? readUsageCounterEnabled() === next : saved === next;
    setChoice(saved);
    setAnswered(progressAnswersSaved());
    setFailed(!ok);
    setNotice(!ok ? '' : !readUsageCounterEnabled()
      ? t('Saved. All usage statistics are off.')
      : saved === false
        ? t('Saved. Only basic usage statistics are on.')
        : t('Saved. Basic and extended usage statistics are on.'));
    resetAnswers();
  }

  async function saveAnswers() {
    if (saving || purpose === 'unknown') return;
    setSaving(true);
    await setProgressOptIn(true, purpose, sector, share);
    const saved = progressChoice();
    const recorded = progressAnswersSaved();
    setChoice(saved);
    setAnswered(recorded);
    setFailed(false);
    setNotice('');
    if (recorded || saved !== null) resetAnswers();
    else setRetry(true);
    setSaving(false);
  }

  // One explanation per view: Settings shows the merged text, never two overlapping ones.
  const details = (text: string) => (
    <details>
      <summary>{t('What is shared?')}</summary>
      <p className="prop-hint">{text}</p>
    </details>
  );
  const error = failed && <p role="alert">{t('Could not save your choice.')}</p>;
  const questions = (
    <>
      <div className="progress-questions" onChange={() => setRetry(false)}>
        <label>
          {t('Purpose')}
          <select value={purpose} onChange={(e) => {
            setPurpose(e.target.value as typeof purpose);
            setSector('unknown');
            setShare(false);
          }}>
            {purposes.map((key, i) => <option key={key} value={key}>{labels[i]}</option>)}
          </select>
        </label>
        <label>
          {t('Industry')}
          <select value={sector} disabled={purpose === 'unknown'} onChange={(e) => {
            setSector(e.target.value as typeof sector);
            setShare(false);
          }}>
            {sectors.map((key, i) => <option key={key} value={key}>
              {key === 'unknown' && purpose === 'unknown' ? t('Select purpose first') : industry[i]}
            </option>)}
          </select>
        </label>
        {sector !== 'unknown' && <label className="check-inline">
          <input type="checkbox" checked={share} onChange={(e) => setShare(e.target.checked)} />
          {t('Group starts, return visits and results by industry for the first 14 days. This includes earlier activity in that period.')}
        </label>}
      </div>
      {retry && <p role="alert">{t('Answers were neither saved nor sent. Try again when reporting is available. Closing now discards your answers.')}</p>}
      <p className="prop-hint">{t('Optional. Answers are sent once, only with “Save answers”.')} {finalNote}</p>
    </>
  );
  const save = (
    <button type="button" className="usage-choice" disabled={saving || purpose === 'unknown'} onClick={saveAnswers}>
      {retry ? t('Try again') : saveLabel}
    </button>
  );
  if (onDisableUsage) {
    const off = <button type="button" className="usage-choice" onClick={onDisableUsage}>
      {t('Turn off statistics')}
    </button>;
    if (choice !== null || answered) return (
      <div className="progress-status">
        <p role="status">{enabled
          ? t('Usage statistics are on.') + ' ' + status
          : t('Only basic statistics are on.')}</p>
        {off}
      </div>
    );
    return (
      <section className="welcome-progress" aria-labelledby="usage-heading">
        <strong id="usage-heading">{title}</strong>
        <p>{t('On by default. We count active time, return visits, feature use and errors. No cookies or drawings.')}</p>
        {details(t('We count active minutes, starting week, return visits, outcomes, saves, errors and use of features like Preview, help, AI and MCP. We also count window size ranges, platform, package type and country. No cookies, user or device IDs, drawings or messages. We do not store IP addresses. Turning statistics off immediately clears local counters and unsent reports. Previously received counts remain.'))}
        {questions}
        <div className="usage-actions">
          {off}
          {save}
        </div>
        {error}
      </section>
    );
  }
  return (
    <section className="span-2 progress-settings" aria-labelledby="usage-settings-title">
      <strong id="usage-settings-title">{title}</strong>
      <p className="prop-hint">{t('Changes are saved immediately. Cancel does not undo them.')}</p>
      <label className="check-inline">
        <input type="checkbox" data-testid="settings-usage-counter-toggle" checked={basic} onChange={(e) => toggle(e.target.checked, true)} />
        {t('Basic usage statistics · active days and features')}
      </label>
      <label className="check-inline">
        <input type="checkbox" data-testid="settings-progress-toggle" disabled={!basic} checked={enabled} onChange={(e) => toggle(e.target.checked, false)} />
        {t('Extended usage statistics · active time, return visits and results')}
      </label>
      <p className="prop-hint">{t('Turning off basic statistics turns both off and immediately clears local counters and unsent reports.')}</p>
      <div role="status">{status}</div>
      {details(t('On by default, effective immediately. At most once per UTC day, an ID-free active-day ping sends platform, desktop app or browser, package type, CPU architecture, version and language. Country is server-derived without IP storage. We also count active minutes, starting week, return visits, outcomes, saves, errors, window size ranges and use of features like Preview, help, AI and MCP, plus aggregated, allowlisted counts of features, file formats, workflows, F1 Help, friction and error types, and coarse workspace settings (units, theme, Preview toggle, drawing size range). This helps us prioritize development and guides. Never cookies, user or device IDs, IP addresses, drawings, filenames, search text or messages. We do not store IP addresses. Turn off anytime with one click: this immediately clears local counters and unsent reports. Previously received counts remain.'))}
      {basic && choice === null && !answered && <details>
        <summary>{t('Optional purpose and industry questions')}</summary>
        {questions}
        {save}
      </details>}
      {error}
    </section>
  );
}
