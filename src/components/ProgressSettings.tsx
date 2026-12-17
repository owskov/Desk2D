import React, { useState } from 'react';
import { purposes, sectors, progressEnabled, setProgressOptIn } from '@core/progressMetrics';

export function ProgressSettings({ da }: { da: boolean }) {
  const [enabled, setEnabled] = useState(progressEnabled);
  React.useEffect(() => {
    const sync = () => setEnabled(progressEnabled());
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);
  const [purpose, setPurpose] = useState<(typeof purposes)[number]>('unknown');
  const [sector, setSector] = useState<(typeof sectors)[number]>('unknown');
  const [share, setShare] = useState(false);
  const [failed, setFailed] = useState(false);
  const work = purpose === 'work' || purpose === 'mixed';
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
  return (
    <details style={{ marginTop: 10 }}>
      <summary style={{ cursor: 'pointer' }}>
        {da ? 'Udvidet brugsstatistik (valgfri)' : 'Extended usage statistics (optional)'} ·{' '}
        {enabled ? (da ? 'Til' : 'On') : da ? 'Fra' : 'Off'}
      </summary>
      <p className="prop-hint">
        {da
          ? 'Hjælp os med at forbedre Desk2D. Vi måler aktive minutter, startuge, tilbagevenden, resultater, fejl, vindueskategori, udgivelsestype, land og brug af funktioner inkl. AI, MCP og hjælp. Kun tællere, ingen tegninger, beskeder eller bruger-ID. Fravalg sletter lokale tællere og køen. Allerede sendte tal bevares.'
          : 'Help improve Desk2D by sharing active minutes, starting week, return visits, outcomes, errors, window size category, package, country and feature use including AI, MCP and help. Counts only. No drawings, messages or user ID. Turning this off clears local counters and pending reports. Previously sent counts remain.'}
      </p>
      {!enabled && (
        <>
          <label>
            {da ? 'Primær brug (frivilligt)' : 'Primary use (optional)'}{' '}
            <select
              value={purpose}
              onChange={(e) => {
                setPurpose(e.target.value as typeof purpose);
                setSector('unknown');
                setShare(false);
              }}
            >
              {purposes.map((k, i) => (
                <option key={k} value={k}>
                  {labels[i]}
                </option>
              ))}
            </select>
          </label>
          {work && (
            <label>
              {da ? 'Branche (frivilligt)' : 'Industry (optional)'}{' '}
              <select
                value={sector}
                onChange={(e) => {
                  setSector(e.target.value as typeof sector);
                  setShare(false);
                }}
              >
                {sectors.map((k, i) => (
                  <option key={k} value={k}>
                    {industry[i]}
                  </option>
                ))}
              </select>
            </label>
          )}
          {sector !== 'unknown' && (
            <label className="check-inline">
              <input type="checkbox" checked={share} onChange={(e) => setShare(e.target.checked)} />
              {da
                ? 'Medtag også branche ved måling af tilbagevenden og intensiv brug i de første to uger'
                : 'Also include industry in return and intensive use metrics for the first two weeks'}
            </label>
          )}
          <p className="prop-hint">
            {da
              ? 'Valgte svar sendes én gang ved tilvalg. Du kan springe begge spørgsmål over.'
              : 'Selected answers are sent once on opt-in. You can skip both questions.'}
          </p>
        </>
      )}
      <label className="check-inline">
        <input
          data-testid="settings-progress-toggle"
          type="checkbox"
          checked={enabled}
          onChange={(e) => {
            const next = setProgressOptIn(e.target.checked, purpose, sector, share);
            setEnabled(next);
            setFailed(next !== e.target.checked);
            setPurpose('unknown');
            setSector('unknown');
            setShare(false);
          }}
        />
        {da ? 'Del udvidet brugsstatistik' : 'Share extended usage statistics'}
      </label>
      {failed && <p role="alert">{da ? 'Valget kunne ikke gemmes.' : 'Could not save your choice.'}</p>}
    </details>
  );
}
