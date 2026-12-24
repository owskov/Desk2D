import { useState } from 'react';
import { trFmt, trUi, type AppLanguage } from '../libs/core/i18n';

// Parser exceptions can contain fragments of a private drawing. Only expose known categories.
export function drawingFailure(name: string, error: unknown) {
  const template = /\.(dwt|f2dt)$/i.test(name);
  const reason = error instanceof SyntaxError ? 'json'
    : error instanceof Error && error.message.startsWith('Unsupported Free2dCad (.f2d) schemaVersion:') ? 'version'
    : error instanceof Error && /^Invalid (Free2dCad|Desk2D) /.test(error.message) ? 'structure'
    : 'read';
  return { name, template, reason } as const;
}

export type Failure = ReturnType<typeof drawingFailure>;

/** Short category text. Diagnostics pass 'en', the command history and the notice the UI language. */
export function technicalDetail({ reason, template }: Failure, lang: AppLanguage) {
  const format = template ? 'F2DT / DWT' : 'F2D / JSON';
  const detail = {
    json: trUi('Invalid or incomplete JSON', lang),
    version: trUi('Unsupported file version', lang),
    structure: trUi('Invalid file structure', lang),
    read: trUi('File read error', lang),
  };
  return format + ' · ' + detail[reason];
}

/** Why one damaged drawing could not be read, in the UI language. */
export function failureReason({ reason }: Failure, lang: AppLanguage) {
  return {
    json: trUi('The file may be incomplete.', lang),
    version: trUi('This file version is not supported.', lang),
    structure: trUi('The contents do not match the expected format.', lang),
    read: trUi('Desk2D could not read the file.', lang),
  }[reason];
}

export function DrawingOpenNotice({ failures, lang, close, report }: {
  failures: Failure[];
  lang: AppLanguage;
  close: () => void;
  report: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const first = failures[0];
  const reason = failures.length > 1 ? '' : failureReason(first, lang) + ' ';
  const title = failures.length === 1
    ? trFmt('Could not open “{v0}”', { v0: first.name }, lang)
    : trFmt('Could not open {v0} files', { v0: failures.length }, lang);
  const drawing = failures.some(f => !f.template), template = failures.some(f => f.template);
  const check = drawing && template
    ? trUi('Check that you selected a Desk2D drawing (.f2d) or a template (.f2dt or .dwt).', lang)
    : drawing ? trUi('Check that you selected a Desk2D drawing (.f2d).', lang)
      : trUi('Check that you selected a template (.f2dt or .dwt).', lang);
  return (
    <div className="drawing-open-notice sw-update-banner" data-testid="drawing-open-notice">
      <div role="alert" className="sw-update-banner__text">
        <strong>{title}</strong>
        <div>{reason}{check} {trUi('Try again with a complete copy of the original. You can keep working in your open tabs.', lang)}</div>
      </div>
      <div className="sw-update-banner__actions">
        <button type="button" className="sw-update-banner__btn sw-update-banner__btn--primary" onClick={close}>
          {trUi('Dismiss', lang)}
        </button>
        <button type="button" className="sw-update-banner__btn" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {trUi('Technical details', lang)}
        </button>
        <button type="button" className="sw-update-banner__btn" onClick={report}>
          {trUi('Review error report…', lang)}
        </button>
      </div>
      {(expanded || failures.length > 1) && <ul>
        {failures.map((f, i) => <li key={i}><bdi>{f.name}</bdi>{expanded && ' — ' + technicalDetail(f, lang)}</li>)}
      </ul>}
    </div>
  );
}
