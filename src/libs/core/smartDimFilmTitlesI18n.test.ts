import { beforeAll, describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, type CadDocument } from '@core/index';
import { handleCommandInput } from '../../engine/commandRunner';
import { smartDimInput, startSmartDim } from '../../engine/smartDim';
import { pickAcademyFilm } from './academyMode';
import { commandHistoryLine, commandOptionLabel, commandPrompt } from './commandDisplay';
import { getVisibleHelpVideos } from './helpContent';
import { HELP_COMMAND_VIDEO_SPECS, HELP_TASK_VIDEO_SPECS, HELP_WORKFLOW_VIDEO_SPECS } from './helpVideoCatalog';
import { SUPPORTED_APP_LANGUAGES, UI_TRANSLATIONS, loadAppLanguage, loadHelpLocale, trUi, type AppLanguage } from './i18n';
import { SMARTDIM_CATALOG_KEYS } from './smartDimDisplay';
import partDimensionsSource from './partDimensions.ts?raw';

// SMARTDIM prompts and messages from partDimensions.ts, and the F1 titles of the published films,
// stayed English in every other app language. They now come from the UI catalog in all 13 languages.
const OTHER_LANGS = SUPPORTED_APP_LANGUAGES.filter((l): l is Exclude<AppLanguage, 'en'> => l !== 'en');

beforeAll(async () => {
  await Promise.all(OTHER_LANGS.flatMap((l) => [loadAppLanguage(l), loadHelpLocale(l)]));
});

function plate(): CadDocument {
  const doc = createBlankDocument('Plate', 'mm');
  doc.entities.push({ ...makeBaseProps(doc), type: 'polyline', closed: true,
    vertices: [{ x: 0, y: 0 }, { x: 120, y: 0 }, { x: 120, y: 80 }, { x: 0, y: 80 }] });
  for (const [x, y] of [[20, 16], [100, 16], [20, 64], [100, 64]]) {
    doc.entities.push({ ...makeBaseProps(doc), type: 'circle', center: { x, y }, radius: 5 });
  }
  return doc;
}

const OUTSIDE = 'A circle crosses the outline or lies outside the material. Select the part and its holes without frames or extra geometry.';

describe('SMARTDIM in the app languages', () => {
  it('shows the outside-circle prompt from partDimensions.ts in every language', () => {
    // An L-shaped part with a circle in its notch: inside the part's extents, outside the material.
    const doc = createBlankDocument('L part', 'mm');
    doc.entities.push({ ...makeBaseProps(doc), type: 'polyline', closed: true,
      vertices: [{ x: 0, y: 0 }, { x: 120, y: 0 }, { x: 120, y: 40 }, { x: 60, y: 40 }, { x: 60, y: 80 }, { x: 0, y: 80 }] });
    for (const [x, y] of [[20, 20], [90, 20], [30, 60], [90, 60]]) {
      doc.entities.push({ ...makeBaseProps(doc), type: 'circle', center: { x, y }, radius: 5 });
    }
    const result = startSmartDim(doc, new Set(doc.entities.map((e) => e.id)));
    const state = result.nextState!;
    expect(state.prompt).toBe(`${OUTSIDE} Choose Done after selecting.`);
    expect(result.logs).toEqual([OUTSIDE]);
    const da = commandPrompt(state, 'da');
    expect(da).toBe('En cirkel krydser omridset eller ligger uden for materialet. Vælg emnet og dets huller uden rammer eller ekstra geometri. Vælg Færdig, når du har valgt.');
    expect(commandHistoryLine(OUTSIDE, 'da')).toBe('En cirkel krydser omridset eller ligger uden for materialet. Vælg emnet og dets huller uden rammer eller ekstra geometri.');
    expect(commandPrompt(state, 'de')).toMatch(/^Ein Kreis /);
    for (const lang of OTHER_LANGS) {
      expect(commandPrompt(state, lang), lang).not.toMatch(/circle|Choose Done/);
      expect(commandHistoryLine(OUTSIDE, lang), lang).not.toBe(OUTSIDE);
    }
    expect(commandPrompt(state, 'en')).toBe(state.prompt);
  });

  it('translates the pick prompt, preview prompt, options and result log', () => {
    const doc = plate();
    const pick = smartDimInput(startSmartDim(doc, new Set()).nextState!, 'PICK', doc).nextState!;
    expect(pick.prompt).toBe('Click objects or draw a box around the outline and holes, then choose Done.');
    const preview = startSmartDim(doc, new Set()).nextState!;
    expect(preview.prompt).toBe('Preview · all visible · auto · 7 dimensions · 10 centre lines');
    expect(commandPrompt(preview, 'da')).toBe('Forhåndsvisning · alt synligt · auto · 7 mål · 10 centerlinjer');
    const datum = smartDimInput(preview, 'BASELINE', doc).nextState!;
    expect(trUi('From datum', 'da', 'option')).toBe('Fra nulpunkt');
    expect(commandPrompt(datum, 'da')).toMatch(/^Forhåndsvisning · alt synligt · Fra nulpunkt · \d+ mål · 10 centerlinjer$/);
    const applied = smartDimInput(preview, 'APPLY', doc).logs![0];
    expect(applied).toBe('Smart Dimension: 7 dimensions, 10 centre lines. Check references and other features. Ctrl+Z undoes.');
    expect(commandHistoryLine(applied, 'da')).toBe('Smart mål: 7 mål, 10 centerlinjer. Kontrollér referencer og andre detaljer. Ctrl+Z fortryder.');
    expect(commandHistoryLine('Smart Dimension cancelled.', 'da')).toBe('Smart mål annulleret.');
    for (const lang of OTHER_LANGS) {
      expect(commandPrompt(pick, lang), lang).not.toMatch(/Click objects|choose Done/);
      expect(commandPrompt(preview, lang), lang).not.toMatch(/Preview|all visible|dimensions|centre/);
      expect(commandHistoryLine(applied, lang), lang).not.toMatch(/dimensions|centre|Check references/);
      for (const label of ['From datum', 'Chain']) {
        // CommandBar uses commandOptionLabel, and trUi(label, 'option') for Danish.
        expect(commandOptionLabel(label, 'SMARTDIM', lang), `${lang} ${label}`).not.toBe(label);
        expect(trUi(label, lang, 'option'), `${lang} ${label}`).toBe(commandOptionLabel(label, 'SMARTDIM', lang));
      }
    }
    // SMARTDIM's own select step: Done with nothing selected, then All.
    const empty = handleCommandInput({ ...pick, entityIds: [] }, 'DONE', doc, null, 0.1);
    expect(empty.nextState!.prompt).toBe('Select the part outline and holes, or choose All. Then choose Done.');
    expect(commandPrompt(empty.nextState!, 'da')).toBe('Vælg emnets omrids og huller, eller vælg Alle. Vælg derefter Færdig.');
    const all = handleCommandInput(empty.nextState!, 'ALL', doc, null, 0.1);
    expect(commandPrompt(all.nextState!, 'da')).toBe('5 valgt. Vælg Færdig, eller tryk Enter.');
    expect(commandHistoryLine(all.logs![0], 'da')).toBe('SMARTDIM: Alle 5 synlige, ulåste objekter er valgt. Vælg Færdig, eller tryk Enter.');
    for (const lang of OTHER_LANGS) {
      for (const state of [empty.nextState!, all.nextState!]) expect(commandPrompt(state, lang), lang).not.toBe(state.prompt);
    }
    const done = handleCommandInput(all.nextState!, 'DONE', doc, null, 0.1).nextState!;
    expect(commandPrompt(done, 'da')).toMatch(/^Forhåndsvisning · /);
  });

  it('has every SMARTDIM catalog key in all 13 languages', () => {
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      for (const key of SMARTDIM_CATALOG_KEYS) expect(UI_TRANSLATIONS[lang][key], `${lang} ${key}`).toBeTruthy();
    }
  });

  it('translates every fixed SMARTDIM message written in partDimensions.ts', () => {
    // Messages for the SMARTDIM prompt and history: empty(…), warn(…) and the notes after a run.
    const fixed = [...partDimensionsSource.matchAll(/(?:empty|warn)\(\s*(?:smart \? )?'([^']+)'/g)].map((m) => m[1])
      .concat(['The other dimensions are already in the drawing.', 'The drawing already has these dimensions — nothing added.', 'Nothing to add.']);
    expect(fixed.length).toBeGreaterThan(25);
    expect(fixed).toContain(OUTSIDE);
    for (const lang of OTHER_LANGS) {
      for (const message of fixed) expect(commandHistoryLine(message, lang), `${lang}: ${message}`).not.toBe(message);
    }
    // Messages with values keep the values and translate the words.
    const samples = [
      'Layer "DIM A" is locked, frozen, hidden or not printable. Show, thaw, unlock and enable printing for it in Layers.',
      'Partly selected. Up to 3 holes omitted. Check which circles belong to the part.',
      'Partly selected. Up to 1 hole omitted. Check which circles belong to the part.',
      'Missing X hole positions. Use a hole table or dimension a smaller selection.',
      'Different hole diameters round to 10.0. Increase precision and verify the callouts.',
      'Cannot verify the hole count for ⌀12.5. Check the existing dimension text or referenced note. The label was preserved.',
      'Overlapping hole counts possible for ⌀8. No new diameter label added. Select the complete part and check existing counts.',
      '2 internal or disconnected contours were not dimensioned. Check the outline.',
      '1 internal or disconnected contour was not dimensioned. Check the outline.',
      'Block "PLATE 1": 2 circle(s) are stretched to ovals by unequal X/Y scale (of this block reference or of one inside it) and got no hole dimension.',
      'Block "PLATE 1" has no definition in this drawing (or refers to itself): what it contains could not be measured.',
      'Skipped the Y position chain: 31 distinct hole positions would be unreadable.',
      '3 dimension labels need review. Inspect the preview before export.',
      'The drawing already has a hole callout for 2 x ⌀10 (inside block "PLATE 1"), but there are 4 holes of that size. Nothing was changed there: edit the existing count in the block definition.',
      'The drawing already has 2 hole callouts for 2 x ⌀12.5, but there are 3 holes of that size. Nothing was changed there: select the diameter and correct the count in Properties → Override.',
      'Smart Dimension: The drawing already has these dimensions — nothing added. To change method, undo Smart Dimension first (Ctrl+Z if it was your last edit).',
    ];
    for (const lang of OTHER_LANGS) {
      for (const line of samples) {
        const shown = commandHistoryLine(line, lang);
        expect(shown, `${lang}: ${line}`).not.toBe(line);
        for (const value of line.match(/"[^"]+"|⌀\d+(?:\.\d+)?|\b\d+(?:\.\d+)?\b|Ctrl\+Z|OVERKILL/g) ?? []) {
          expect(shown, `${lang} keeps ${value}`).toContain(value);
        }
      }
    }
    expect(commandHistoryLine(samples[0], 'da')).toBe('Laget "DIM A" er låst, frosset, skjult eller kan ikke udskrives. Vis, tø, lås op og slå udskrivning til for det under Lag.');
  });
});

const CATALOG_SLUGS = new Set([...HELP_COMMAND_VIDEO_SPECS, ...HELP_WORKFLOW_VIDEO_SPECS, ...HELP_TASK_VIDEO_SPECS].map((v) => v.slug));

describe('F1 film titles in the app languages', () => {
  it('shows every visible film with a translated title and language note', () => {
    for (const preview of [false, true]) {
      const en = new Map(getVisibleHelpVideos(preview, 'en').map((v) => [v.slug, v]));
      for (const lang of OTHER_LANGS) {
        for (const film of getVisibleHelpVideos(preview, lang)) {
          const source = en.get(film.slug)!;
          expect(film.title, `${lang} ${film.slug}`).not.toBe(source.title);
          if (source.langNote) expect(film.langNote, `${lang} ${film.slug} note`).not.toBe(source.langNote);
          // Command names, formats and numbers in a catalog title stay as they are.
          if (!CATALOG_SLUGS.has(film.slug)) continue;
          for (const token of source.title.match(/\b[A-Z][A-Z0-9]+\b|\.dwt|\d+/g) ?? []) {
            expect(film.title, `${lang} ${film.slug} keeps ${token}`).toContain(token);
          }
        }
      }
    }
  });

  it('shows the working drawing film and the Academy film in Danish without touching the English source', () => {
    const da = getVisibleHelpVideos(false, 'da').find((v) => v.slug === 'cmd-workingdrawing')!;
    expect(da.title).toBe('Sådan laver du en arbejdstegning med 1 klik');
    expect(da.langNote).toBe('Lyd på 6 sprog + undertekster på 19');
    expect(getVisibleHelpVideos(false, 'en').find((v) => v.slug === 'cmd-workingdrawing')!.title)
      .toBe('How to Create a 1-Click Working Drawing');
    expect(pickAcademyFilm('OFFSET', false, 'da')?.title).toBe('Sådan bruger du OFFSET (O)');
    expect(pickAcademyFilm('OFFSET', false, 'de')?.title).toBe('So verwenden Sie OFFSET (O)');
    expect(pickAcademyFilm('OFFSET', false, 'en')?.title).toBe('How to Use OFFSET (O)');
  });
});
