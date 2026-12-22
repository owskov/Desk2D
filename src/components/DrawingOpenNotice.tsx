import { useState } from 'react';

// Parser exceptions can contain fragments of a private drawing. Only expose known categories.
export function drawingFailure(name: string, error: unknown) {
  const template = /\.(dwt|f2dt)$/i.test(name);
  const reason = error instanceof SyntaxError ? 'json'
    : error instanceof Error && error.message.startsWith('Unsupported Free2dCad (.f2d) schemaVersion:') ? 'version'
    : error instanceof Error && /^Invalid (Free2dCad|Desk2D) /.test(error.message) ? 'structure'
    : 'read';
  return { name, template, reason } as const;
}

type Failure = ReturnType<typeof drawingFailure>;

export function technicalDetail({ reason, template }: Failure, da: boolean) {
  const format = template ? 'F2DT / DWT' : 'F2D / JSON';
  const detail = {
    json: da ? 'Ugyldig eller ufuldstændig JSON' : 'Invalid or incomplete JSON',
    version: da ? 'Filversionen understøttes ikke' : 'Unsupported file version',
    structure: da ? 'Ugyldig filstruktur' : 'Invalid file structure',
    read: da ? 'Fejl ved læsning af filen' : 'File read error',
  };
  return format + ' · ' + detail[reason];
}

export function DrawingOpenNotice({ failures, da, close, report }: {
  failures: Failure[];
  da: boolean;
  close: () => void;
  report: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const first = failures[0];
  const reason = failures.length > 1 ? '' : {
    json: da ? 'Filen kan være ufuldstændig. ' : 'The file may be incomplete. ',
    version: da ? 'Denne filversion understøttes ikke. ' : 'This file version is not supported. ',
    structure: da ? 'Indholdet har ikke det forventede format. ' : 'The contents do not match the expected format. ',
    read: da ? 'Desk2D kunne ikke læse filen. ' : 'Desk2D could not read the file. ',
  }[first.reason];
  const title = failures.length === 1
    ? (da ? 'Kunne ikke åbne ' : 'Could not open ') + '“' + first.name + '”'
    : da ? `${failures.length} filer kunne ikke åbnes` : `Could not open ${failures.length} files`;
  const formats = [];
  if (failures.some(f => !f.template)) formats.push(da ? 'en Desk2D-tegning (.f2d)' : 'a Desk2D drawing (.f2d)');
  if (failures.some(f => f.template)) formats.push(da ? 'en skabelon (.f2dt eller .dwt)' : 'a template (.f2dt or .dwt)');
  return (
    <div className="drawing-open-notice sw-update-banner" data-testid="drawing-open-notice">
      <div role="alert" className="sw-update-banner__text">
        <strong>{title}</strong>
        <div>{reason}{da ? 'Tjek, at du har valgt ' : 'Check that you selected '}
          {formats.join(da ? ' eller ' : ' or ')}
          {da ? '. Prøv igen med en komplet kopi af originalen. Du kan fortsætte i dine åbne faner.' : '. Try again with a complete copy of the original. You can keep working in your open tabs.'}</div>
      </div>
      <div className="sw-update-banner__actions">
        <button type="button" className="sw-update-banner__btn sw-update-banner__btn--primary" onClick={close}>
          {da ? 'Luk besked' : 'Dismiss'}
        </button>
        <button type="button" className="sw-update-banner__btn" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {da ? 'Tekniske detaljer' : 'Technical details'}
        </button>
        <button type="button" className="sw-update-banner__btn" onClick={report}>
          {da ? 'Gennemse fejlrapport…' : 'Review error report…'}
        </button>
      </div>
      {(expanded || failures.length > 1) && <ul>
        {failures.map((f, i) => <li key={i}><bdi>{f.name}</bdi>{expanded && ' — ' + technicalDetail(f, da)}</li>)}
      </ul>}
    </div>
  );
}
