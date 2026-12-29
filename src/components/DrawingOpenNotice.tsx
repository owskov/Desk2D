import { trFmt, trUi, type AppLanguage } from '../libs/core/i18n';
import { TableImportLimitError } from '../libs/dxf/tableImportLimit';
import { VECTOR_COUNT_ERROR, VECTOR_IMPORT_ENTITIES, VECTOR_IMPORT_MIB, VECTOR_SIZE_ERROR } from '../libs/export/vectorImportLimits';

// Workers return plain error messages. Match only our exact, input-independent limits.
export function vectorImportReason(message: string) {
  if (message === VECTOR_SIZE_ERROR) return 'vectorSize';
  if (message === VECTOR_COUNT_ERROR) return 'vectorCount';
  return undefined;
}

export function vectorImportGuidance(reason: 'vectorSize' | 'vectorCount', lang: AppLanguage) {
  return reason === 'vectorSize'
    ? trFmt('The file exceeds {limit} MiB. Split it into smaller files in the original program.', { limit: VECTOR_IMPORT_MIB }, lang)
    : trFmt('The drawing exceeds {limit} objects. Export fewer layers or split the drawing.', { limit: VECTOR_IMPORT_ENTITIES }, lang);
}

/** Which reader the file went to, from its name. A binary .dwt template is read as DWG but labelled with templates. */
export type FailureFormat = 'f2d' | 'template' | 'dwg' | 'dxf' | 'other';

function formatOf(name: string): FailureFormat {
  if (/\.(dwt|f2dt)$/i.test(name)) return 'template';
  if (/\.(f2d|json)$/i.test(name)) return 'f2d';
  if (/\.dwg$/i.test(name)) return 'dwg';
  return /\.dxf$/i.test(name) ? 'dxf' : 'other';
}

// Parser exceptions can contain fragments of a private drawing. Only expose known categories.
// gns-importfejl-01: every drawing that does not open gets one of them, not only .f2d and templates.
// `startsLikeDxf`: the file begins like a DXF, so a DXF reader that finds no complete section met a cut-off file.
export function drawingFailure(name: string, error: unknown, size?: number, startsLikeDxf = false) {
  const format = formatOf(name);
  const template = format === 'template';
  const message = error instanceof Error ? error.message : '';
  const reason = vectorImportReason(message) ?? (size === 0 || /: file is empty\.$/.test(message) ? 'empty'
    : error instanceof TableImportLimitError ? 'tableLimit'
    : error instanceof SyntaxError ? 'json'
    : message.startsWith('Unsupported Free2dCad (.f2d) schemaVersion:') ? 'version'
    // A DWG header with too few bytes after it, or a DXF that stops before its first section ends.
    : /unrecognized DWG signature \("AC10\d\d"\)/.test(message) || (startsLikeDxf && /non-DXF content/.test(message)) ? 'damaged'
    : /^Invalid (Free2dCad|Desk2D) /.test(message) ||
      /unrecognized DWG signature|non-DXF content|renamed as \.dxf|Binary DXF format is not supported/.test(message) ? 'structure'
    : /^Failed to decode (DWG|Binary DXF)|truncated or corrupt/.test(message) ? 'damaged'
    : 'read');
  return { name, template, format, reason } as const;
}

export type Failure = ReturnType<typeof drawingFailure>;

/** Short category text. Diagnostics pass 'en', the command history and the notice the UI language. */
export function technicalDetail({ reason, template, format: kind, name }: Failure, lang: AppLanguage) {
  const format = template ? 'F2DT / DWT'
    : kind === 'dwg' ? 'DWG'
    : kind === 'dxf' ? 'DXF'
    : kind === 'other' ? (/\.([^.]+)$/.exec(name)?.[1].toUpperCase() ?? '?')
    : 'F2D / JSON';
  const detail = {
    vectorSize: trUi('File too large', lang),
    vectorCount: trUi('Too many objects', lang),
    tableLimit: trUi('Table too large', lang),
    json: trUi('Invalid or incomplete JSON', lang),
    version: trUi('Unsupported file version', lang),
    structure: trUi('Invalid file structure', lang),
    read: trUi('File read error', lang),
    empty: trUi('Empty file', lang),
    damaged: trUi('Damaged or incomplete file', lang),
  };
  return format + ' · ' + detail[reason];
}

/** Why one damaged drawing could not be read, in the UI language. */
export function unreadableDwg(failure: Failure): boolean {
  return failure.format === 'dwg' && (failure.reason === 'damaged' || failure.reason === 'structure');
}

export function failureReason(failure: Failure, lang: AppLanguage) {
  if (unreadableDwg(failure)) {
    return trUi('The file is not a readable drawing. Save it again as DWG or DXF in the program that created it.', lang);
  }
  const { reason } = failure;
  if (reason === 'vectorSize' || reason === 'vectorCount') return vectorImportGuidance(reason, lang);
  return {
    tableLimit: trUi('To keep all cells, split the table across separate drawings in the original program.', lang),
    json: trUi('The file may be incomplete.', lang),
    version: trUi('This file version is not supported.', lang),
    structure: trUi('The contents do not match the expected format.', lang),
    read: trUi('Desk2D could not read the file.', lang),
    empty: trUi('The file is empty.', lang),
    damaged: trUi('The file may be incomplete.', lang),
  }[reason];
}

/**
 * Which failed file the error report attaches (it takes one): the latest one with contents, since an empty file shows
 * nothing about the problem (User Test gns-importfejl-01 R1 bug 2). Without one, the latest failure.
 */
export function failureToReport(failures: readonly Failure[], sourceOf: (name: string) => { size: number } | null | undefined): Failure | undefined {
  return [...failures].reverse().find(f => (sourceOf(f.name)?.size ?? 0) > 0) ?? failures.at(-1);
}
