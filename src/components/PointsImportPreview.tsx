import React from 'react';
import { MAX_ASCII_INPUT_CHARS, MAX_ASCII_POINTS, MAX_LABELLED_POINTS, type AsciiPointsParseResult } from '@export/asciiPoints';
import { useUiI18n } from './UiLanguageContext';

/** How many of the read points the IMPORTPOINTS dialog shows before Import (billede-placering-01). */
export const POINTS_PREVIEW_ROWS = 5;

/** The delimiter choices in the IMPORTPOINTS dialog; 'other' uses the typed character. */
export const POINTS_DELIMITER_CHOICES = ['auto', ',', ';', '\t', 'whitespace', '|', '/', 'other'] as const;

/** The delimiter to parse with for a choice in the dialog: 'other' without a character finds it automatically. */
export function pointsDelimiterOption(choice: string, other: string): string {
  if (choice === 'other') return other ? other : 'auto';
  return choice || 'auto';
}

function delimiterName(d: string, tr: (s: string) => string): string {
  switch (d) {
    case ',': return tr('Comma ( , )');
    case ';': return tr('Semicolon ( ; )');
    case '\t': return tr('Tab');
    case 'whitespace': return tr('Spaces');
    case '|': return tr('Pipe ( | )');
    case '/': return tr('Slash ( / )');
    default: return `“${d}”`;
  }
}

const num = (v: number | undefined) => (v === undefined ? '' : String(Number(v.toFixed(4))));

/** The delimiter select with an "Other character" box, next to the coordinate format. */
export const PointsDelimiterField: React.FC<{
  choice: string;
  other: string;
  onChoice: (choice: string) => void;
  onOther: (other: string) => void;
}> = ({ choice, other, onChoice, onOther }) => {
  const { tr } = useUiI18n();
  return (
    <label>
      {tr('Delimiter')}
      <span style={{ display: 'flex', gap: 6 }}>
        <select value={choice} onChange={(e) => onChoice(e.target.value)} data-testid="points-delimiter" style={{ flex: 1 }}>
          {POINTS_DELIMITER_CHOICES.map((d) => (
            <option key={d} value={d}>
              {d === 'auto' ? tr('Auto-detect') : d === 'other' ? tr('Other character…') : delimiterName(d, tr)}
            </option>
          ))}
        </select>
        {choice === 'other' && (
          <input
            type="text"
            maxLength={1}
            value={other}
            aria-label={tr('Other character')}
            data-testid="points-delimiter-other"
            onChange={(e) => onOther(e.target.value)}
            style={{ width: 36, textAlign: 'center', fontFamily: 'monospace' }}
          />
        )}
      </span>
    </label>
  );
};

/** The first points read, with number, X, Y and Z, and the delimiter, so wrong columns show before Import. */
export const PointsImportPreview: React.FC<{ parsed: AsciiPointsParseResult; chosen?: boolean; tooManyLabels?: boolean }> = ({ parsed, chosen, tooManyLabels }) => {
  const { tr, trFmt } = useUiI18n();
  if (parsed.limit || tooManyLabels) {
    const message = parsed.limit === 'chars'
      ? trFmt('The file exceeds {limit} characters. Split it into smaller files.', { limit: MAX_ASCII_INPUT_CHARS })
      : parsed.limit === 'rows'
        ? trFmt('The file exceeds {limit} data rows. Split it into smaller files.', { limit: MAX_ASCII_POINTS })
        : trFmt('More than {limit} points with labels. Choose points without labels or split the file.', { limit: MAX_LABELLED_POINTS });
    return <div data-testid="points-preview" role="alert" style={{ color: 'var(--amber)' }}>{message}</div>;
  }
  const name = delimiterName(parsed.detectedDelimiter, tr);
  const shown = parsed.points.slice(0, POINTS_PREVIEW_ROWS);
  return (
    <div data-testid="points-preview" style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 4 }}>
      <div>
        {chosen ? trFmt('Delimiter used: {name}', { name }) : trFmt('Delimiter found: {name}', { name })}
        {' · '}
        {trFmt('Points read: {count}', { count: parsed.points.length })}
      </div>
      {shown.length === 0 ? (
        <div role="alert" style={{ color: 'var(--amber)' }}>
          {tr('No points could be read. Each line needs an X and a Y number. Choose the delimiter and the coordinate format that match the file.')}
        </div>
      ) : (
        <table style={{ borderCollapse: 'collapse', fontFamily: 'monospace' }}>
          <thead>
            <tr>
              <th style={{ textAlign: 'left', paddingRight: 12 }}>{tr('Point no.')}</th>
              <th style={{ textAlign: 'right', paddingRight: 12 }}>X</th>
              <th style={{ textAlign: 'right', paddingRight: 12 }}>Y</th>
              <th style={{ textAlign: 'right' }}>Z</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((p) => (
              <tr data-point-row={p.index} key={p.index}>
                <td style={{ paddingRight: 12 }}>{p.id ?? String(p.index)}</td>
                <td style={{ textAlign: 'right', paddingRight: 12 }}>{num(p.x)}</td>
                <td style={{ textAlign: 'right', paddingRight: 12 }}>{num(p.y)}</td>
                <td style={{ textAlign: 'right' }}>{num(p.z)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
};
