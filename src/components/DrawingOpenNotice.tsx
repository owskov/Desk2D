import { trUi, type AppLanguage } from '../libs/core/i18n';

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
