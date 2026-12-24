import { useState } from 'react';
import { trFmt, trUi, type AppLanguage } from '../libs/core/i18n';
import { OPENABLE_FILE_TYPES_LABEL, refusedFileKind } from '../libs/core/openFileType';
import { failureReason, technicalDetail, type Failure } from './DrawingOpenNotice';

export interface UnsupportedOpen {
  name: string;
  zip: boolean;
}

/** The next step for a refused file: unzip an archive, or export DXF/DWG from the program that made it. */
export function refusedFileHint({ name, zip }: UnsupportedOpen, lang: AppLanguage): string {
  const kind = zip ? 'zip' : refusedFileKind(name);
  if (kind === 'zip') return trUi('This is a ZIP archive. Unzip it first, then open the drawings inside.', lang);
  if (kind === 'model3d') {
    return trUi('This is a 3D model. Export a 2D drawing as DXF or DWG from the program that made it, then open that file.', lang);
  }
  if (kind === 'plot') {
    return trUi('This is a plot file. Export the drawing as DXF, DWG or PDF from the program that made it, then open that file.', lang);
  }
  return trUi('If this is a drawing, export it as DXF, DWG, PDF or SVG from the program that made it, then open that file.', lang);
}

/** Command-history line for a refused file, in the user's language. */
export function unsupportedOpenLog(file: UnsupportedOpen, lang: AppLanguage): string {
  return trFmt('Cannot open "{v0}": Desk2D does not support this file type.', { v0: file.name }, lang) + ' ' +
    refusedFileHint(file, lang) + ' ' +
    trFmt('Supported file types: {v0}.', { v0: OPENABLE_FILE_TYPES_LABEL }, lang);
}

/**
 * One card for every file that did not open (F-040): refused file types and damaged Desk2D drawings
 * share it, so two problems never stack two cards over the canvas. Each line names its file and says
 * what to do next. The card stays until it is dismissed; Open another file… only clears the refused
 * lines it answers, so a damaged drawing and its error report stay available.
 */
export function FileOpenNotice({ refused, failures, lang, close, openAnother, report }: {
  refused: UnsupportedOpen[];
  failures: Failure[];
  lang: AppLanguage;
  close: () => void;
  openAnother: () => void;
  report: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const total = refused.length + failures.length;
  // Files with the same next step share one line, so six files never need six long lines (User Test bank-f-040-02).
  const groups: { hint: string; zip: boolean; names: string[] }[] = [];
  for (const f of refused) {
    const hint = refusedFileHint(f, lang);
    const group = groups.find(g => g.hint === hint);
    if (group) group.names.push(f.name);
    else groups.push({ hint, zip: f.zip, names: [f.name] });
  }
  // Damaged drawings first: they carry the error report. From four lines on, only the first two are shown in
  // full and one visible line names the rest with a Show all button (User Test bank-f-040-02: no hidden scrolling).
  const items = [
    ...failures.map(f => ({
      key: 'f' + f.name, testid: 'drawing-open-line', names: [f.name],
      text: failureReason(f, lang) + ' ' + trUi('Try again with a complete copy of the original.', lang) +
        (expanded ? ' (' + technicalDetail(f, lang) + ')' : ''),
    })),
    ...groups.map(g => ({ key: 'r' + g.hint, testid: g.zip ? 'unsupported-file-zip' : 'unsupported-file-line', names: g.names, text: g.hint })),
  ];
  const shown = items.length > 3 ? 2 : items.length;
  const single = total === 1 && refused.length === 1 ? refused[0] : null;
  const title = single
    ? trFmt('Cannot open "{v0}": Desk2D does not support this file type.', { v0: single.name }, lang)
    : failures.length === 0
      ? trFmt('Cannot open {v0} files: Desk2D does not support their file type.', { v0: refused.length }, lang)
      : trFmt('Could not open {v0} files', { v0: total }, lang);
  return (
    <div className="drawing-open-notice file-open-notice sw-update-banner" data-testid="file-open-notice"
      onKeyDown={e => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          close();
        }
      }}>
      <div role="alert" className="sw-update-banner__text">
        <strong>{title}</strong>
        {single
          ? <div data-testid={single.zip ? 'unsupported-file-zip' : undefined}>{refusedFileHint(single, lang)}</div>
          : <ul>
            {(showAll ? items : items.slice(0, shown)).map(item => (
              <li key={item.key} data-testid={item.testid}>
                {item.names.map((name, i) => <span key={name}>{i > 0 && ', '}<bdi className="file-open-notice__name">{name}</bdi></span>)}
                {' — '}{item.text}
              </li>
            ))}
            {items.length > shown && (
              <li className="file-open-notice__more" data-testid="file-open-more">
                {!showAll && trFmt('More files: {v0}', { v0: items.slice(shown).flatMap(i => i.names).join(', ') }, lang) + ' '}
                <button type="button" className="file-open-notice__toggle" aria-expanded={showAll}
                  data-testid="file-open-show-all" onClick={() => setShowAll(!showAll)}>
                  {showAll ? trUi('Show less', lang) : trUi('Show all', lang)}
                </button>
              </li>
            )}
          </ul>}
        {refused.length > 0 && (
          <div className="file-open-notice__types">{trFmt('Supported file types: {v0}.', { v0: OPENABLE_FILE_TYPES_LABEL }, lang)}</div>
        )}
      </div>
      <div className="sw-update-banner__actions">
        {refused.length > 0 && (
          <button type="button" className="sw-update-banner__btn sw-update-banner__btn--primary"
            data-testid="unsupported-file-open" onClick={openAnother}>
            {trUi('Open another file…', lang)}
          </button>
        )}
        {failures.length > 0 && <>
          <button type="button" className="sw-update-banner__btn" onClick={report}>
            {trUi('Review error report…', lang)}
          </button>
          <button type="button" className="sw-update-banner__btn" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
            {trUi('Technical details', lang)}
          </button>
        </>}
        <button type="button" className="sw-update-banner__btn" data-testid="file-open-notice-dismiss" onClick={close}>
          {trUi('Dismiss', lang)}
        </button>
      </div>
    </div>
  );
}

/** Refused files only (kept for callers and tests that show just this case). */
export function UnsupportedFileNotice({ files, lang, close, openFile }: {
  files: UnsupportedOpen[];
  lang: AppLanguage;
  close: () => void;
  openFile: () => void;
}) {
  return <FileOpenNotice refused={files} failures={[]} lang={lang} close={close}
    openAnother={() => { close(); openFile(); }} report={() => {}} />;
}
