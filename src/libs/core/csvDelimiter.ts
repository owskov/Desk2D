/**
 * ',' or ';' for a CSV file, read from its first lines. Excel in Danish, German and other decimal-comma languages
 * writes ';' (and Desk2D's cut list does so for them); a title line on its own (one cell, maybe with a decimal comma
 * such as "0,2 m²") must not decide it, so the separators outside quotes of the first five lines are counted.
 * ';' only wins when it is the more common one, so a plain comma file reads as before.
 */
export function detectCsvDelimiter(text: string): ',' | ';' {
  const clean = text.replace(/^\uFEFF/, '');
  let commas = 0;
  let semis = 0;
  let lines = 0;
  let inQuotes = false;
  for (let i = 0; i < clean.length && lines < 5; i++) {
    const ch = clean[i];
    if (ch === '"') inQuotes = !inQuotes;
    else if (!inQuotes && ch === ',') commas++;
    else if (!inQuotes && ch === ';') semis++;
    else if (!inQuotes && ch === '\n') lines++;
  }
  return semis > commas ? ';' : ',';
}
