export const DEFAULT_FIELD_EXPR = '%<\\AcVar Filename>% — %<\\AcVar Date>%';

export interface FieldShortcutSpec {
  label: string;
  token: string;
  defaultExpr: string;
}

export const FIELD_SHORTCUTS: readonly FieldShortcutSpec[] = [
  { label: 'Date', token: '%<\\AcVar Date>%', defaultExpr: '%<\\AcVar Date>%' },
  { label: 'Filename', token: '%<\\AcVar Filename>%', defaultExpr: '%<\\AcVar Filename>%' },
  { label: 'Object Count', token: '%<\\AcVar EntityCount>%', defaultExpr: 'Objects: %<\\AcVar EntityCount>%' },
  { label: 'Units', token: '%<\\AcVar Units>%', defaultExpr: 'Units: %<\\AcVar Units>%' },
  { label: 'Layers', token: '%<\\AcVar LayerCount>%', defaultExpr: 'Layers: %<\\AcVar LayerCount>%' },
  { label: 'Sheet name', token: '%<\\AcVar Layout>%', defaultExpr: '%<\\AcVar Layout>%' },
];

/**
 * Insert a dynamic field token at the input cursor without deleting user-typed text.
 * Only when the input is empty or still holds the untouched initial default does a click
 * replace it with `defaultExpr` (e.g. `Units: %<\AcVar Units>%`).
 */
export function insertFieldAtCursor(
  current: string,
  selectionStart: number | null | undefined,
  selectionEnd: number | null | undefined,
  token: string,
  defaultExpr = token,
  untouchedDefault = false,
): { value: string; cursor: number } {
  if (untouchedDefault || current.length === 0) {
    return { value: defaultExpr, cursor: defaultExpr.length };
  }
  const start = Math.max(0, Math.min(current.length, selectionStart ?? current.length));
  const end = Math.max(start, Math.min(current.length, selectionEnd ?? start));
  const value = current.slice(0, start) + token + current.slice(end);
  return { value, cursor: start + token.length };
}
