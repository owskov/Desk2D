/**
 * Laser Clean texts (warnings, notes, studio labels) in all 13 UI languages, with their own wording for 1 and more.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { SUPPORTED_APP_LANGUAGES, loadAppLanguage, trUi, type AppLanguage } from '../core/i18n';
import { BUILTIN_LASER_PROFILES, LASER_RULES, cleanDocumentForLaser, cloneLaserProfile, parseDxfForLaser } from './laserCleanup';
import { LASER_CLEAN_CTX, laserCleanMessage, laserCleanTextKeys, laserCountsSummary } from './laserCleanText';
import { buildDxf, makeSheetMetalDrawing } from '../../../test-lab/fixtures/synthetic-laser-dxf.mjs';

const OTHER = SUPPORTED_APP_LANGUAGES.filter((l): l is Exclude<AppLanguage, 'en'> => l !== 'en');
beforeAll(() => Promise.all(OTHER.map((l) => loadAppLanguage(l))));

const placeholders = (s: string) => [...new Set(s.match(/\{\w+\}/g) ?? [])].sort();
// The same word in English and that language (headers, "OK").
const SAME_AS_ENGLISH = new Set([
  'de:Text', 'sv:Text', 'nl:Open', 'nl:1 open', 'nl:{count} open', 'nl:1 open contour', 'it:1 file', 'es:1 error', 'es:Error', 'da:Status', 'da:Note', 'de:Status', 'fr:Note', 'nl:Status', 'no:Status', 'pl:Status', 'sv:Status',
]);
const BATCH_KEYS = ['Status', 'Note', '1 file', '{count} files', '1 error', '{count} errors', 'Queued', 'Working…', 'Check', 'Error'];

describe('Laser Clean catalog', () => {
  it('has every Laser Clean text in all 12 other languages with the same placeholders', () => {
    expect(OTHER).toHaveLength(12);
    const keys = laserCleanTextKeys(LASER_RULES);
    expect(keys.length).toBeGreaterThan(100);
    for (const lang of OTHER) {
      for (const key of keys) {
        const value = trUi(key, lang, LASER_CLEAN_CTX);
        expect(placeholders(value), `${lang}: ${key}`).toEqual(placeholders(key));
        if (!SAME_AS_ENGLISH.has(`${lang}:${key}`)) expect(value, `${lang} still English: ${key}`).not.toBe(key);
      }
      for (const key of BATCH_KEYS) {
        const value = trUi(key, lang, 'batch');
        expect(placeholders(value), `${lang}: batch ${key}`).toEqual(placeholders(key));
        if (!SAME_AS_ENGLISH.has(`${lang}:${key}`)) expect(value, `${lang} still English: batch ${key}`).not.toBe(key);
      }
    }
  });
});

// Every warning and note template in the engine, with each ${…} filled in. A changed English text fails here
// until laserCleanText.ts reads the new wording.
async function readSource(file: string): Promise<string> {
  const fsModule = 'node:fs'; // node-only module, kept out of the browser type set
  const { readFileSync } = (await import(/* @vite-ignore */ fsModule)) as { readFileSync: (p: string, enc: string) => string };
  return readFileSync(file, 'utf8');
}

async function engineTemplates(n: string): Promise<string[]> {
  const src = await readSource('src/libs/laser/laserCleanup.ts');
  const found = [...src.matchAll(/(?:warnings|notes|warnings : notes\))\.push\(`([^`]*)`\)/g)].map((m) => m[1]);
  return found
    // The "choose R2000" tail is an inline condition; samples below cover both forms.
    .filter((t) => !t.includes('cannot be written to'))
    .map((t) => t.replace(/\$\{[^}]*\}/g, n));
}

const SAMPLES = (n: string) => [
  `${n} kept object(s) (spline, ellipse) cannot be written to R12 and will be left out of the saved file — choose R2000 to keep them.`,
  `${n} kept object(s) (xline) cannot be written to R12 and will be left out of the saved file.`,
  'The file contains no drawable objects.',
  'No cut geometry left — review the highlighted layers and clear Remove under “Batch layers”, or adjust the cleanup rules.',
  'No cut geometry left — every object matched a cleanup rule. Turn a rule off for this file (Exceptions) or add the part layer to “Keep layers”.',
  'Geometry rules are off in this profile — only layer/block names, types and linetypes were used.',
  'No units in file — assumed millimetres.',
  'Unit declaration corrected to millimetres for this file. Coordinates were used at their original values.',
];

describe('Laser Clean warnings and notes', () => {
  it('reads every engine template in every language', async () => {
    const templates = await engineTemplates('3');
    expect(templates.length).toBeGreaterThanOrEqual(20);
    for (const lang of OTHER) {
      for (const text of [...templates, ...SAMPLES('3')]) {
        const shown = laserCleanMessage(text, lang);
        expect(shown, `${lang}: ${text}`).not.toBe(text);
        expect(shown, `${lang}: ${text}`).not.toMatch(/\(s\)|\(es\)/);
      }
    }
  });

  it('uses the singular for 1 and the plural for more', () => {
    expect(laserCleanMessage('1 open contour(s) — the laser path will not close (red dots in the preview).', 'da')).toBe(
      '1 åben kontur — laserbanen lukker ikke (røde prikker i forhåndsvisningen).',
    );
    expect(laserCleanMessage('4 open contour(s) — the laser path will not close (red dots in the preview).', 'da')).toBe(
      '4 åbne konturer — laserbanen lukker ikke (røde prikker i forhåndsvisningen).',
    );
    expect(laserCleanMessage('1 overlapping line(s)/arc(s) — the laser would cut twice.', 'de')).toBe('1 überlappende Linie/Bogen — der Laser würde sie zweimal schneiden.');
    expect(laserCleanMessage('2 overlapping line(s)/arc(s) — the laser would cut twice.', 'de')).toBe('2 überlappende Linien/Bögen — der Laser würde sie zweimal schneiden.');
    // Polish: "label: N" for more than one, so 2–4 and 5+ are both right.
    expect(laserCleanMessage('5 open contour(s) — the laser path will not close (red dots in the preview).', 'pl')).toBe(
      'Otwarte kontury: 5 — ścieżka lasera nie zamyka się (czerwone kropki w podglądzie).',
    );
    for (const lang of OTHER) {
      const one = laserCleanMessage('1 thread arc(s) removed by geometry without a thread callout (M8, gevind…) at the hole — check in Before/After that they are not slits to cut (Exceptions → Thread markings off).', lang);
      const three = laserCleanMessage('3 thread arc(s) removed by geometry without a thread callout (M8, gevind…) at the hole — check in Before/After that they are not slits to cut (Exceptions → Thread markings off).', lang);
      expect(one.replace('1', '3'), lang).not.toBe(three); // its own singular sentence, not the plural with 1
    }
  });

  it('keeps user and file text as written', () => {
    expect(laserCleanMessage('Could not resolve 2 block reference path(s): DOOR, WIN_7. Cut geometry may be missing. Restore the block definitions in the source drawing and reopen it.', 'da')).toBe(
      'Kunne ikke finde 2 blokreferencer: DOOR, WIN_7. Der kan mangle skæregeometri. Gendan blokdefinitionerne i kildetegningen, og åbn den igen.',
    );
    expect(laserCleanMessage('1 closed shape(s) on switched-off/frozen layer(s) (PLADE_FROSSET) were removed — check that no part layer is frozen (Exceptions → Construction off keeps them).', 'de')).toContain('(PLADE_FROSSET)');
    expect(laserCleanMessage('Closed gap(s) up to 0.05 mm while joining.', 'da')).toBe('Lukkede mellemrum på op til 0.05 mm ved samlingen.');
    expect(laserCleanMessage('Recognised by geometry: 1 thread arc(s), 0 centre-mark line(s).', 'da')).toBe('Genkendt ud fra geometrien: 1 gevindbue.');
    expect(laserCleanMessage('Recognised by geometry: 2 thread arc(s), 1 centre-mark line(s).', 'de')).toBe('Anhand der Geometrie erkannt: 2 Gewindebögen, 1 Mittelpunktmarkierungslinie.');
    // Reader messages are not Laser Clean texts: unchanged.
    expect(laserCleanMessage('Some other warning.', 'da')).toBe('Some other warning.');
    expect(laserCleanMessage('1 open contour(s) — the laser path will not close (red dots in the preview).', 'en')).toBe('1 open contour(s) — the laser path will not close (red dots in the preview).');
  });

  it('translates what the engine reports on synthetic parts in every language', () => {
    const profile = (id: string) => cloneLaserProfile(BUILTIN_LASER_PROFILES.find((p) => p.id === id)!);
    const docs = [
      makeSheetMetalDrawing({ frame: 'geometry' }).dxf,
      buildDxf({
        layers: [{ name: 'KONTUR' }],
        entities: [
          { t: 'LINE', layer: 'KONTUR', a: [0, 0], b: [100, 0] },
          { t: 'LINE', layer: 'KONTUR', a: [100, 0], b: [100, 50] },
          { t: 'LINE', layer: 'KONTUR', a: [20, 10], b: [20, 30] },
          { t: 'LINE', layer: 'KONTUR', a: [60, 25], b: [80, 25] },
          { t: 'LINE', layer: 'KONTUR', a: [70, 25], b: [90, 25] },
          { t: 'CIRCLE', layer: 'KONTUR', c: [95, 22], r: 3.4 },
          { t: 'ARC', layer: 'KONTUR', c: [95, 22], r: 4, s: 0, e: 270 },
        ],
      }),
    ].map((dxf) => parseDxfForLaser(dxf, 'synthetic.dxf').doc);
    let seen = 0;
    for (const doc of docs) {
      for (const id of ['standard', 'names-only']) {
        const r = cleanDocumentForLaser(doc, profile(id));
        for (const text of [...r.warnings, ...r.notes]) {
          seen++;
          for (const lang of OTHER) expect(laserCleanMessage(text, lang), `${lang}: ${text}`).not.toBe(text);
        }
      }
    }
    expect(seen).toBeGreaterThanOrEqual(6);
  });
});

describe('Laser Clean removed-categories summary', () => {
  const counts = { titleblock: 1, text: 2, dimension: 0, bend: 0, countersink: 0, thread: 1, centerline: 0, hatch: 0, construction: 0, duplicates: 0, tiny: 0, custom: 1, unsupported: 0 };
  it('names the categories in the UI language', () => {
    expect(laserCountsSummary(counts, LASER_RULES, 'en')).toBe('title block & frame 1, texts & attributes 2, thread markings 1, your layer/colour rules 1');
    expect(laserCountsSummary(counts, LASER_RULES, 'da')).toBe('titelblok og ramme 1, tekst og attributter 2, gevindmarkeringer 1, dine lag- og farveregler 1');
    // German nouns keep their capital letter.
    expect(laserCountsSummary(counts, LASER_RULES, 'de')).toMatch(/^Schriftfeld|^[A-ZÄÖÜ]/);
    expect(laserCountsSummary({ ...counts, titleblock: 0, text: 0, thread: 0, custom: 0 }, LASER_RULES, 'da')).toBe('intet fjernet');
  });
});
