import React, { useState } from 'react';
import { readUsageCounterEnabled, USAGE_COUNTER_ENABLED_STORAGE_KEY } from '@core/appPreferences';
import { purposes, sectors, progressChoice, progressAnswersSaved, setProgressOptIn } from '@core/progressMetrics';

type Props = {
  da: boolean;
  onDisableUsage?: () => void;
  basic?: boolean;
  onChangeBasic?: (enabled: boolean) => void;
  basicLabel?: string;
  basicDetails?: string;
};

export function ProgressSettings({ da, onDisableUsage, basic = true, onChangeBasic, basicLabel, basicDetails }: Props) {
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
  const labels = da
    ? ['Arbejde', 'Privat / hobby', 'Uddannelse', 'Blandet', 'Intet svar']
    : ['Work', 'Personal / hobby', 'Education', 'Mixed', 'No answer'];
  const industry = da
    ? [
        'Bygge og anlæg',
        'Arkitektur og rådgivning',
        'Metal og maskiner',
        'Træ og møbler',
        'El og installation',
        'Landskab',
        'Undervisning og forskning',
        'Anden',
        'Intet svar',
      ]
    : [
        'Construction',
        'Architecture and consulting',
        'Metal and machinery',
        'Wood and furniture',
        'Electrical',
        'Landscaping',
        'Teaching and research',
        'Other',
        'No answer',
      ];
  function resetAnswers() {
    setRetry(false);
    setPurpose('unknown');
    setSector('unknown');
    setShare(false);
  }

  const title = da ? 'Anonym brugsstatistik' : 'Anonymous usage statistics';
  const saveLabel = da ? 'Gem svar' : 'Save answers';
  const finalNote = da ? 'Svarene kan ikke ændres bagefter.' : 'Answers cannot be edited later.';
  const receipt = da ? 'Dine svar er gemt.' : 'Your answers are saved.';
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
      ? (da ? 'Gemt. Al brugsstatistik er slået fra.' : 'Saved. All usage statistics are off.')
      : saved === false
        ? (da ? 'Gemt. Kun grundlæggende brugsstatistik er slået til.' : 'Saved. Only basic usage statistics are on.')
        : (da ? 'Gemt. Begge former for brugsstatistik er slået til.' : 'Saved. Basic and extended usage statistics are on.'));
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

  const details = (
    <details>
      <summary>{da ? 'Hvilke oplysninger deles?' : 'What is shared?'}</summary>
      {basicDetails && <p className="prop-hint">{basicDetails}</p>}
      <p className="prop-hint">
        {da
          ? 'Vi tæller aktive minutter, startuge, tilbagevenden, resultater, gemninger, fejl og brug af funktioner som Preview, hjælp, AI og MCP. Vi tæller også vinduesstørrelse i intervaller, platform, udgivelsestype og land. Ingen cookies, bruger- eller enheds-id, tegninger eller beskeder. Vi gemmer ikke IP-adresser. Fravalg sletter straks lokale tællere og usendte rapporter. Allerede modtagne tal bevares.'
          : 'We count active minutes, starting week, return visits, outcomes, saves, errors and use of features like Preview, help, AI and MCP. We also count window size ranges, platform, package type and country. No cookies, user or device IDs, drawings or messages. We do not store IP addresses. Turning statistics off immediately clears local counters and unsent reports. Previously received counts remain.'}
      </p>
    </details>
  );
  const error = failed && <p role="alert">{da ? 'Valget kunne ikke gemmes.' : 'Could not save your choice.'}</p>;
  const questions = (
    <>
      <div className="progress-questions" onChange={() => setRetry(false)}>
        <label>
          {da ? 'Formål' : 'Purpose'}
          <select value={purpose} onChange={(e) => {
            setPurpose(e.target.value as typeof purpose);
            setSector('unknown');
            setShare(false);
          }}>
            {purposes.map((key, i) => <option key={key} value={key}>{labels[i]}</option>)}
          </select>
        </label>
        <label>
          {da ? 'Branche' : 'Industry'}
          <select value={sector} disabled={purpose === 'unknown'} onChange={(e) => {
            setSector(e.target.value as typeof sector);
            setShare(false);
          }}>
            {sectors.map((key, i) => <option key={key} value={key}>
              {key === 'unknown' && purpose === 'unknown' ? (da ? 'Vælg formål først' : 'Select purpose first') : industry[i]}
            </option>)}
          </select>
        </label>
        {sector !== 'unknown' && <label className="check-inline">
          <input type="checkbox" checked={share} onChange={(e) => setShare(e.target.checked)} />
          {da ? 'Gruppér også start, tilbagevenden og resultater pr. branche for de første 14 dage. Det gælder også tidligere aktivitet i perioden.'
              : 'Group starts, return visits and results by industry for the first 14 days. This includes earlier activity in that period.'}
        </label>}
      </div>
      {retry && <p role="alert">{da
        ? 'Svarene blev hverken gemt eller sendt. Prøv igen, når rapportering er tilgængelig. Lukker du nu, går svarene tabt.'
        : 'Answers were neither saved nor sent. Try again when reporting is available. Closing now discards your answers.'}</p>}
      <p className="prop-hint">{da
        ? 'Frivilligt. Svar sendes kun én gang med “Gem svar”. '
        : 'Optional. Answers are sent once, only with “Save answers”. '}{finalNote}</p>
    </>
  );
  const save = (
    <button type="button" className="usage-choice" disabled={saving || purpose === 'unknown'} onClick={saveAnswers}>
      {retry ? (da ? 'Prøv igen' : 'Try again') : saveLabel}
    </button>
  );
  if (onDisableUsage) {
    const off = <button type="button" className="usage-choice" onClick={onDisableUsage}>
      {da ? 'Slå statistik fra' : 'Turn off statistics'}
    </button>;
    if (choice !== null || answered) return (
      <div className="progress-status">
        <p role="status">{enabled
          ? (da ? 'Brugsstatistik er slået til. ' : 'Usage statistics are on. ') + status
          : (da ? 'Kun grundlæggende brugsstatistik er slået til.' : 'Only basic statistics are on.')}</p>
        {off}
      </div>
    );
    return (
      <section className="welcome-progress" aria-labelledby="usage-heading">
        <strong id="usage-heading">{title}</strong>
        <p>{da ? 'Slået til som standard. Vi tæller bl.a. aktiv tid, tilbagevenden, funktioner og fejl. Ingen cookies eller tegninger.'
               : 'On by default. We count active time, return visits, feature use and errors. No cookies or drawings.'}</p>
        {details}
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
      <p className="prop-hint">{da
        ? 'Ændringer gemmes straks. Annuller fortryder dem ikke.'
        : 'Changes are saved immediately. Cancel does not undo them.'}</p>
      <label className="check-inline">
        <input type="checkbox" data-testid="settings-usage-counter-toggle" checked={basic} onChange={(e) => toggle(e.target.checked, true)} />
        {basicLabel ?? (da ? 'Grundlæggende brugsstatistik · aktive dage og funktioner' : 'Basic usage statistics · active days and features')}
      </label>
      <label className="check-inline">
        <input type="checkbox" data-testid="settings-progress-toggle" disabled={!basic} checked={enabled} onChange={(e) => toggle(e.target.checked, false)} />
        {da ? 'Udvidet brugsstatistik · aktiv tid, tilbagevenden og resultater' : 'Extended usage statistics · active time, return visits and results'}
      </label>
      <p className="prop-hint">{da
        ? 'Slår du grundlæggende statistik fra, slås begge fra. Lokale tællere og usendte rapporter slettes straks.'
        : 'Turning off basic statistics turns both off and immediately clears local counters and unsent reports.'}</p>
      <div role="status">{status}</div>
      {details}
      {basic && choice === null && !answered && <details>
        <summary>{da ? 'Frivillige svar om formål og branche' : 'Optional purpose and industry questions'}</summary>
        {questions}
        {save}
      </details>}
      {error}
    </section>
  );
}
