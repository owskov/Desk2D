import { trFmt, type AppLanguage } from '@core/i18n';

/**
 * Label of the DWG Compare button that copies the objects found only in the compared drawing. It says what is
 * copied and from where into where (sammenlign-retning-01).
 * `newer`: the open drawing is the newer revision, so those objects were removed from it.
 */
export function compareCopyLabel(count: number, newer: boolean, lang: AppLanguage, names: { from: string; into: string }): string {
  const one = count === 1;
  const text = newer
    ? (one ? 'Copy {v0} removed object from “{v1}” back into “{v2}” (this drawing)…' : 'Copy {v0} removed objects from “{v1}” back into “{v2}” (this drawing)…')
    : (one ? 'Copy {v0} added object from “{v1}” into “{v2}” (this drawing)…' : 'Copy {v0} added objects from “{v1}” into “{v2}” (this drawing)…');
  return trFmt(text, { v0: count, v1: names.from, v2: names.into }, lang);
}
