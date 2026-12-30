import { useEffect, useRef, useState } from 'react';
import { trFmt, trUi, type AppLanguage } from '../libs/core/i18n';
import { OPENABLE_FILE_TYPES_LABEL, refusedFileKind } from '../libs/core/openFileType';
import { failureReason, technicalDetail, unreadableDwg, type Failure } from './DrawingOpenNotice';

export interface UnsupportedOpen {
  name: string;
  zip: boolean;
  noDrawingsNotice?: string;
}

/** The next step for a refused file: unzip an archive, or export DXF/DWG from the program that made it. */
export function refusedFileHint({ name, zip, noDrawingsNotice }: UnsupportedOpen, lang: AppLanguage): string {
  if (noDrawingsNotice) return trUi('This is a ZIP archive with no DWG, DXF or F2D drawings.', lang);
  const kind = zip ? 'zip' : refusedFileKind(name);
  if (kind === 'zip') return trUi('This is a ZIP archive. Unzip it first, then open the drawings inside.', lang);
  if (kind === 'dgn') return trUi('Save the drawing as DXF or DWG in the program that created the DGN file.', lang);
  if (kind === 'model3d') {
    return trUi('This is a 3D model. Export a 2D drawing as DXF or DWG from the program that made it, then open that file.', lang);
  }
  if (kind === 'script') {
    return trUi('This is a script. Opening a file never runs a script. To use it, click Load… under Tools › Run Script, LISP or JS Macro.', lang);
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
 * Said when a new open closes the card that was showing (bank-f-047 S1/S2/N3): the card always shows the files
 * from the latest open, and the earlier ones stay in the command history.
 */
export function closedOpenNoticeText(names: readonly string[], lang: AppLanguage): string {
  return names.length === 1
    ? trFmt('You opened more files, so the notice about “{v0}” was closed. It is still listed in the command history.', { v0: names[0] }, lang)
    : trFmt('You opened more files, so the notice about {v0} files that did not open was closed. They are still listed in the command history.', { v0: names.length }, lang);
}

/**
 * One card for every file that did not open (F-040, bank-f-047): refused file types and damaged Desk2D drawings
 * share it, so two problems never stack two cards. Each line names its file and says what to do next. The actions
 * keep one order: Open another file… · Report this problem… (only with a damaged drawing, since a file type Desk2D
 * does not read is not a malfunction) · Close. The card stays until it is closed or the next open replaces it.
 * While a dialog is open it is only hidden, so Show all is still on when the user comes back.
 * When it appears after an open from the toolbar, a drop or an OS launch (focus on the page or the Ribbon), the card
 * itself takes the focus (User Test bank-f-047-01 R1 F-01): Tab reaches its actions at once and Esc closes it. The
 * card is not a control, so typed commands still go to the command line and Enter still repeats the last command.
 * It never takes the focus from the command line or another field.
 */
export function FileOpenNotice({ refused, failures, lang, close, openAnother, report, hidden = false }: {
  refused: UnsupportedOpen[];
  failures: Failure[];
  lang: AppLanguage;
  close: () => void;
  openAnother: () => void;
  report: () => void;
  hidden?: boolean;
}) {
  const [showAll, setShowAll] = useState(false);
  const card = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const at = document.activeElement;
    if (!hidden && (!at || at === document.body || at.closest('.cad-header, .cad-ribbon'))) card.current?.focus({ preventScroll: true });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- only when the card appears
  const total = refused.length + failures.length;
  // Files with the same next step share one line, so six files never need six long lines (User Test bank-f-040-02).
  const groups: { hint: string; zip: boolean; names: string[] }[] = [];
  for (const f of refused) {
    const hint = refusedFileHint(f, lang);
    const group = groups.find(g => g.hint === hint);
    if (group) group.names.push(f.name);
    else groups.push({ hint, zip: f.zip, names: [f.name] });
  }
  // The technical category sits on the line itself (bank-f-047 S3): one toggle fewer, and nothing to remember.
  const failureText = (f: Failure) => failureReason(f, lang) +
    (unreadableDwg(f) || f.reason === 'tableLimit' || f.reason === 'vectorSize' || f.reason === 'vectorCount'
      ? '' : ' ' + trUi('Try again with a complete copy of the original.', lang));
  // Damaged drawings first: they carry the error report. From four lines on, only the first two are shown in
  // full and one visible line names the rest with a Show all button (User Test bank-f-040-02: no hidden scrolling).
  const items = [
    ...failures.map(f => ({
      key: 'f' + f.name, testid: 'drawing-open-line', names: [f.name], text: failureText(f), detail: technicalDetail(f, lang),
    })),
    ...groups.map(g => ({
      key: 'r' + g.hint, testid: g.zip ? 'unsupported-file-zip' : 'unsupported-file-line', names: g.names, text: g.hint, detail: '',
    })),
  ];
  const shown = items.length > 3 ? 2 : items.length;
  const single = total === 1 ? items[0] : null;
  // One title for one file, whatever went wrong (bank-f-047 N5): the line below says why.
  const title = single
    ? trFmt('Could not open “{v0}”', { v0: single.names[0] }, lang)
    : trFmt('Could not open {v0} files', { v0: total }, lang);
  const detail = (d: string) => d && <> <span className="file-open-notice__detail">({d})</span></>;
  return (
    <div ref={card} className="drawing-open-notice file-open-notice sw-update-banner" data-testid="file-open-notice"
      role="region" aria-label={title} tabIndex={-1} hidden={hidden} style={hidden ? { display: 'none' } : undefined}
      onKeyDown={e => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          close();
        }
      }}>
      <div role="alert" className="sw-update-banner__text">
        <strong>{title}</strong>
        {single
          ? <div data-testid={single.testid}>{single.text}{detail(single.detail)}</div>
          : <ul>
            {(showAll ? items : items.slice(0, shown)).map(item => (
              <li key={item.key} data-testid={item.testid}>
                {item.names.map((name, i) => <span key={name}>{i > 0 && ', '}<bdi className="file-open-notice__name">{name}</bdi></span>)}
                {' — '}{item.text}{detail(item.detail)}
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
        <button type="button" className="sw-update-banner__btn sw-update-banner__btn--primary"
          data-testid="unsupported-file-open" onClick={openAnother}>
          {trUi('Open another file…', lang)}
        </button>
        {failures.length > 0 && (
          <button type="button" className="sw-update-banner__btn" data-testid="file-open-report" onClick={report}>
            {trUi('Report this problem…', lang)}
          </button>
        )}
        <button type="button" className="sw-update-banner__btn" data-testid="file-open-notice-dismiss" onClick={close}>
          {trUi('Close', lang)}
        </button>
      </div>
    </div>
  );
}
