import { trFmt, type AppLanguage } from '@core/i18n';

/**
 * Label of the DWG Compare button that copies the objects found only in the compared drawing.
 * `newer`: the open drawing is the newer revision, so those objects were removed from it.
 */
export function compareCopyLabel(count: number, newer: boolean, lang: AppLanguage): string {
  const one = count === 1;
  const text = newer
    ? (one ? 'Copy {v0} removed object back into this drawing…' : 'Copy {v0} removed objects back into this drawing…')
    : (one ? 'Copy {v0} added object into this drawing…' : 'Copy {v0} added objects into this drawing…');
  return trFmt(text, { v0: count }, lang);
}
