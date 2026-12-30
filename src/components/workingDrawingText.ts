import { trFmt, trUi, type AppLanguage } from '@core/i18n';
import { smartDimNotes } from '@core/smartDimDisplay';
import type { compareRevision } from '@core/drawingReview';

// Only translate display text. Profiles, generated entities and messages returned to scripts
// keep the same keys, values and language as the drawing engine.
export function sheetMessage(text: string, lang: AppLanguage): string {
  const prefix = 'Automatic hole table unavailable. ';
  if (text.startsWith(prefix)) {
    return trUi(prefix.trim(), lang) + ' ' + sheetMessage(text.slice(prefix.length), lang);
  }
  const tooLong = /^Text is too long for this sheet\. Shorten “(.*)” or choose a larger paper size\.$/s.exec(text);
  if (tooLong) return trFmt('Shorten “{value}” or choose a larger paper size.', { value: tooLong[1] }, lang);
  const invalid = /^(company|note|material|tolerance|drawingNumber|revision|title) must be one line of up to 64 characters\.$/.exec(text);
  if (invalid) {
    const fields: Record<string, string> = {
      company: 'Company', note: 'Sheet note', material: 'Material', tolerance: 'Tolerance',
      drawingNumber: 'Drawing number', revision: 'Revision', title: 'Part title',
    };
    return trFmt('{field} · One line, up to 64 characters.', { field: trUi(fields[invalid[1]], lang) }, lang);
  }
  const circle = /^(\d+) holes on PCD (\S+) at (\S+)°$/.exec(text);
  if (circle) return trFmt('{n} holes on PCD {d} at {a}°', { n: circle[1], d: circle[2], a: circle[3] }, lang);
  const grid = /^(\d+ × \d+) hole pattern\. Pitch X (\S+), Y (\S+)$/.exec(text);
  if (grid) return trFmt('{grid} hole pattern. Pitch X {x}, Y {y}', { grid: grid[1], x: grid[2], y: grid[3] }, lang);
  return smartDimNotes(text, lang) ?? trUi(text, lang);
}

export function sheetComparison(diff: ReturnType<typeof compareRevision>, lang: AppLanguage) {
  const parts: string[] = [];
  if (diff.annotations) {
    parts.push(trFmt('Model changes · {added} added, {removed} removed, {moved} moved.',
      { added: diff.added, removed: diff.removed, moved: diff.moved }, lang));
    if (diff.annotations.added || diff.annotations.removed) {
      parts.push(trFmt('Including annotations and centre marks · +{added}, −{removed}.', diff.annotations, lang));
    }
    parts.push(trUi('Check sheet text and styles separately.', lang));
  }
  if (diff.warning) parts.push(sheetMessage(diff.warning, lang));
  return parts.join(' ');
}
