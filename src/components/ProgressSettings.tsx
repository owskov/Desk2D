import React, { useState } from 'react';
import { purposes, sectors, progressChoice, setProgressOptIn } from '@core/progressMetrics';

export function ProgressSettings({ da, onDisableUsage }: { da: boolean; onDisableUsage?: () => void }) {
  const [choice, setChoice] = useState(progressChoice);
  React.useEffect(() => {
    const sync = () => setChoice(progressChoice());
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);
  const [purpose, setPurpose] = useState<(typeof purposes)[number]>('unknown');
  const [sector, setSector] = useState<(typeof sectors)[number]>('unknown');
  const [share, setShare] = useState(false);
  const [failed, setFailed] = useState(false);
  const enabled = choice !== false;
  const labels = da
    ? ['Arbejde', 'Privat / hobby', 'Uddannelse', 'Blandet', 'Spring over']
    : ['Work', 'Personal / hobby', 'Education', 'Mixed', 'Skip'];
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
        'Spring over',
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
        'Skip',
      ];
  function choose(next: boolean, saveAnswers = false) {
    if (saveAnswers) setProgressOptIn(next, purpose, sector, share);
    else setProgressOptIn(next);
    const saved = progressChoice();
    setChoice(saved);
    setFailed(saved !== next);
    setPurpose('unknown');
    setSector('unknown');
    setShare(false);
  }

  const details = (
    <details>
      <summary>{da ? 'Hvilke oplysninger deles?' : 'What is shared?'}</summary>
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
      <div className="progress-questions">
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
          {da ? 'Medtag også branche i tal for start, tilbagevenden og resultater i de første 14 dage, inklusive tidligere aktivitet.'
              : 'Also include industry in start, return and outcome counts for the first 14 days, including earlier activity.'}
        </label>}
      </div>
      <p className="prop-hint">{da ? 'Svar er frivillige og sendes kun én gang, når du gemmer dem her.' : 'Answers are optional and sent once only if you save them here.'}</p>
    </>
  );
  if (onDisableUsage) {
    const off = <button type="button" className="usage-choice" onClick={onDisableUsage}>
      {da ? 'Slå statistik fra' : 'Turn off statistics'}
    </button>;
    if (choice !== null) return (
      <div className="progress-status">
        <p role="status">{enabled
          ? (da ? 'Brugsstatistik er slået til.' : 'Usage statistics are on.')
          : (da ? 'Kun basisstatistik er slået til.' : 'Only basic statistics are on.')}</p>
        {off}
      </div>
    );
    return (
      <section className="welcome-progress" aria-labelledby="usage-heading">
        <strong id="usage-heading">{da ? 'Anonym brugsstatistik' : 'Anonymous usage statistics'}</strong>
        <p>{da ? 'Slået til som standard. Vi tæller bl.a. aktiv tid, tilbagevenden, funktioner og fejl. Ingen cookies eller tegninger.'
               : 'On by default. We count active time, return visits, feature use and errors. No cookies or drawings.'}</p>
        {details}
        {questions}
        <div className="usage-actions">
          {off}
          <button type="button" className="usage-choice" onClick={() => choose(true, true)}>{da ? 'Behold og gem' : 'Keep on & save'}</button>
        </div>
        {error}
      </section>
    );
  }
  return (
    <div className="progress-settings">
      <label className="check-inline">
        <input type="checkbox" data-testid="settings-progress-toggle" checked={enabled} onChange={(e) => choose(e.target.checked)} />
        {da ? 'Udvidet brugsstatistik (til som standard)' : 'Extended usage statistics (on by default)'}
      </label>
      {details}
      {choice === null && <details>
        <summary>{da ? 'Frivillige svar om formål og branche' : 'Optional purpose and industry questions'}</summary>
        {questions}
        <button type="button" className="usage-choice" disabled={purpose === 'unknown'} onClick={() => choose(true, true)}>
          {da ? 'Gem svar' : 'Save answers'}
        </button>
      </details>}
      {choice === true && <span role="status">{da ? 'Slået til' : 'On'}</span>}
      {error}
    </div>
  );
}
