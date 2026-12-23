import { trFmt, trUi, type AppLanguage } from '../libs/core/i18n';
import { OPENABLE_FILE_TYPES_LABEL } from '../libs/core/openFileType';

export interface UnsupportedOpen {
  name: string;
  zip: boolean;
}

/** Command-history line for a refused file, in the user's language. */
export function unsupportedOpenLog({ name, zip }: UnsupportedOpen, lang: AppLanguage): string {
  return trFmt('Cannot open "{v0}": Desk2D does not support this file type.', { v0: name }, lang) + ' ' +
    (zip ? trUi('This is a ZIP archive. Unzip it first, then open the drawings inside.', lang) + ' ' : '') +
    trFmt('Supported file types: {v0}.', { v0: OPENABLE_FILE_TYPES_LABEL }, lang);
}

/**
 * Shown instead of a parser error and an error-report offer when the user opens or drops a file type
 * Desk2D cannot read. It is not a malfunction, so it offers the next step (Open another file) only.
 */
export function UnsupportedFileNotice({ files, lang, close, openFile }: {
  files: UnsupportedOpen[];
  lang: AppLanguage;
  close: () => void;
  openFile: () => void;
}) {
  const title = files.length === 1
    ? trFmt('Cannot open "{v0}": Desk2D does not support this file type.', { v0: files[0].name }, lang)
    : trFmt('Cannot open {v0} files: Desk2D does not support their file type.', { v0: files.length }, lang);
  return (
    <div className="drawing-open-notice sw-update-banner" data-testid="unsupported-file-notice"
      onKeyDown={e => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          close();
        }
      }}>
      <div role="alert" className="sw-update-banner__text">
        <strong>{title}</strong>
        {files.some(f => f.zip) && (
          <div data-testid="unsupported-file-zip">{trUi('This is a ZIP archive. Unzip it first, then open the drawings inside.', lang)}</div>
        )}
        <div>{trFmt('Supported file types: {v0}.', { v0: OPENABLE_FILE_TYPES_LABEL }, lang)}</div>
      </div>
      <div className="sw-update-banner__actions">
        <button type="button" className="sw-update-banner__btn sw-update-banner__btn--primary"
          data-testid="unsupported-file-open" onClick={() => { close(); openFile(); }}>
          {trUi('Open another file…', lang)}
        </button>
        <button type="button" className="sw-update-banner__btn" onClick={close}>
          {trUi('Dismiss', lang)}
        </button>
      </div>
      {files.length > 1 && <ul>
        {files.map((f, i) => <li key={i}><bdi>{f.name}</bdi></li>)}
      </ul>}
    </div>
  );
}
