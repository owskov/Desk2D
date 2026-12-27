import { beforeAll, describe, expect, it } from 'vitest';
import {
  SUPPORTED_APP_LANGUAGES, UI_TRANSLATIONS, loadAppLanguage, loadHelpLocale, trUi, type AppLanguage,
} from '@core/i18n';
import { commandChoiceLabel, commandHistoryLine, commandPrompt } from '@core/commandDisplay';
import { FEATURE_REGISTRY } from '@core/featureRegistry';
import { PLACEMENT_PROMPT_KEYS } from '@core/placementPromptText';
import { loweredNote, saveDetail } from '../libs/export/saveNotice';
import { engraveHistoryLine } from '../libs/cam/engraveStudioText';
import { createPlaceEntitiesCommandState } from '../engine/annotatePlacement';
import { sheetPresetLabel } from './NestingDialog';
import appSource from '../App.tsx?raw';
import dialogsSource from './Dialogs.tsx?raw';
import nestingSource from './NestingDialog.tsx?raw';
import scriptSource from './ScriptConsolePanel.tsx?raw';
import ribbonSource from './Ribbon.tsx?raw';
import progressSource from './ProgressSettings.tsx?raw';
import engraveSource from '../engine/engraveCommands.ts?raw';
import helpEn from '../locales/help/en.json';

// Tekstfejl-samlekort-2: the 18 collected text bugs. Each block is one numbered item of the card. Items 1, 2 and 6
// were already fixed before this card (7bbe1203 and f211e6a7); their blocks keep them fixed.
const OTHER_LANGS = SUPPORTED_APP_LANGUAGES.filter((l): l is Exclude<AppLanguage, 'en'> => l !== 'en');
const cat = (lang: AppLanguage) => UI_TRANSLATIONS[lang] as Record<string, string>;
const placeholders = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort();

beforeAll(async () => {
  await Promise.all(OTHER_LANGS.flatMap((l) => [loadAppLanguage(l), loadHelpLocale(l)]));
});

/** The key exists in all 13 catalogs, is translated in the 12 others and keeps its {placeholders}. */
function expectTranslated(key: string, same: readonly string[] = []) {
  const en = cat('en')[key];
  expect(en, `en.json: ${key}`).toBeTruthy();
  for (const lang of OTHER_LANGS) {
    const value = cat(lang)[key];
    expect(value?.trim(), `${lang}.json: ${key}`).toBeTruthy();
    if (!same.includes(lang)) expect(value, `${lang}.json still English: ${key}`).not.toBe(en);
    expect(placeholders(value), `${lang}.json placeholders: ${key}`).toEqual(placeholders(en));
    expect(value, `${lang}.json: ${key}`).not.toMatch(/\((?:s|er|e|es|en|i|y|ów)\)/);
  }
}

/** A history line or prompt is shown translated, without "(s)"-style plural, in every other language. */
function expectShown(text: string, show: (text: string, lang: AppLanguage) => string, same: readonly string[] = []) {
  for (const lang of OTHER_LANGS) {
    const shown = show(text, lang);
    if (!same.includes(lang)) expect(shown, `${lang}: ${text}`).not.toBe(text);
    expect(shown, `${lang}: ${text}`).not.toMatch(/\((?:s|er|e|es|en)\)/);
  }
}
const history = (line: string, lang: AppLanguage) => commandHistoryLine(line, lang);

describe('tekstfejl-samlekort-2', () => {
  it('(1) "100% (real size)" and (2) the symbol names are in every UI language (already fixed in 7bbe1203)', () => {
    expectTranslated('100% (real size)');
    for (const key of ['symbol::Single Swing Door', 'symbol::Double Swing Door', 'symbol::Bathtub']) expectTranslated(key);
  });

  it('(3) the drawing tab tooltip is in every UI language', () => {
    expect(appSource).toContain("trUi('Right-click for actions · Double-click to rename', uiLang, 'tekstfejl')");
    expect(appSource).not.toContain('Højreklik for handlinger');
    expectTranslated('tekstfejl::Right-click for actions · Double-click to rename');
  });

  it('(3) the Insert and Annotate ribbon group titles are in every UI language, for every feature set', () => {
    for (const title of [
      'Blocks & Symbols', 'Fills & Regions', 'Fills & Boundaries',
      'Xref, PDF/Illustrator, Trace & Parts', 'Xref, PDF, Trace & Parts', 'PDF/Illustrator, Image, Trace & Parts', 'PDF, Image, Trace & Parts',
      'Text, Tables & GD&T', 'Text & Leaders', 'Styles & QA', 'Text Search',
    ]) {
      expect(ribbonSource).toContain(`'${title}'`);
      expectTranslated(`ribbonGroup::${title}`);
    }
    expect(ribbonSource).not.toMatch(/da \? 'Blokke og symboler'|da \? 'Fyld og|'sporing og emner'|da \? 'Tekst, tabeller|da \? 'Stile og kontrol'/);
  });

  it('(4) App.tsx writes singular and plural, and the history shows them in every UI language', () => {
    for (const old of ['operation(s)', 'hidden object(s)', 'page(s)', 'artboard(s)', 'object(s) to clipboard', 'object(s) into active Trace',
      '} object(s).`', 'tab(s)', "'sheet(s)'", "'drawing(s)'", 'layer(s):', '} entities)']) {
      expect(appSource, old).not.toContain(old);
    }
    for (const line of [
      'BLOCK "Door" defined (1 entity).', 'BLOCK "Door" defined (3 entities).',
      'BATCHEXPORT: Exported 1 drawing to "plans.zip" (1200 bytes).', 'EXPORTALLPDF: Exported 2 sheets to "set.pdf" (1200 bytes).',
      'PDFIMPORT: Imported "plan.pdf" (1 page, 1 vector, 1 text).', 'PDFIMPORT: Imported "plan.pdf" (2 pages, 30 vectors, 4 texts).',
      'PDFIMPORT: Joined 248 text pieces into 47 texts.', 'PDFIMPORT: Joined 3 text pieces into 1 text.',
      'Copied 1 object to clipboard.', 'Cut 3 objects to clipboard.', 'Pasted 1 object.', 'Pasted 2 objects into active Trace.',
      'UNDO: Reverted 1 operation.', 'UNDO: Reverted 4 operations.', 'UNDO Back: Reverted 2 operations to mark.',
      'UNDO Back: Reverted 1 operation (no mark set — reverted to start of history).',
      'CLOSEALL: Closed 1 drawing tab.', 'CLOSEALL: Closed 3 drawing tabs.', 'Closed 2 saved tabs.',
    ]) expectShown(line, history);
    for (const key of ['UNDO: Reverted 1 operation.', 'UNDO: Reverted {count} operations.', 'UNDO Back: Reverted 1 operation to mark.',
      'UNDO Back: Reverted {count} operations to mark.', 'UNDO Back: Reverted 1 operation (no mark set — reverted to start of history).',
      'UNDO Back: Reverted {count} operations (no mark set — reverted to start of history).']) expectTranslated(key);
    // The "(s)" keys the singular and plural replaced are gone.
    for (const key of ['UNDO: Reverted {count} operation(s).', 'Pasted {count} object(s).', 'Copied {count} object(s) to clipboard.']) {
      for (const lang of SUPPORTED_APP_LANGUAGES) expect(cat(lang)[key], `${lang}: ${key}`).toBeUndefined();
    }
    expect(history('UNDO: Reverted 3 operations.', 'pl')).toBe(trUi('UNDO: Reverted {count} operations.', 'pl').replace('{count}', '3'));
  });

  it('(5) ENGRAVETEXT and the ENGRAVE placement write singular and plural in every UI language', () => {
    expect(engraveSource).toContain("${sel.length === 1 ? 'object' : 'objects'}");
    expect(engraveSource).not.toContain('object(s)');
    const one = 'ENGRAVETEXT: Engrave studio opened for the 1 selected object — add more files for a batch.';
    const two = 'ENGRAVETEXT: Engrave studio opened for the 2 selected objects — add more files for a batch.';
    for (const lang of OTHER_LANGS) {
      expect(engraveHistoryLine(one, lang), lang).toBeTruthy();
      expect(engraveHistoryLine(one, lang), lang).not.toMatch(/\((?:s|er|e|es|en)\)/);
      // Turkish and Chinese keep the noun unchanged after a number ("1 nesne", "2 nesne").
      if (lang !== 'tr' && lang !== 'zh') expect(engraveHistoryLine(one, lang), lang).not.toBe(engraveHistoryLine(two, lang)?.replace('2', '1'));
    }
    for (const line of ['ENGRAVE: Cancelled.', 'ENGRAVE: Cancelled — nothing was added.', 'ENGRAVE: Rotation 90°.',
      'ENGRAVE: Placed "A1" on layer ENGRAVE (pen 7) at (10, 20), rot 90°. Ctrl+Z undoes it.',
      'ENGRAVE: Placed "A1" on layer ENGRAVE (pen 7) at (10, 20), rot 0° (shrunk to keep the margin). Ctrl+Z undoes it.',
      'ENGRAVE: Click inside the part, type R to rotate +90°, a number for the angle, or Esc to cancel.']) {
      // "ENGRAVE: Rotation 90°." uses the shared "{cmd}: Rotation {angle}°." key; Swedish keeps "Rotation".
      expectShown(line, history, line.startsWith('ENGRAVE: Rotation') ? ['sv'] : []);
      for (const lang of OTHER_LANGS) expect(history(line, lang), `${lang}: ${line}`).toMatch(/^ENGRAVE/);
    }
  });

  it('(6) the Save All note names the object types in the UI language (already fixed in f211e6a7)', () => {
    const note = loweredNote({ hatch: 1, dimension: 2, leader: 1 });
    for (const lang of OTHER_LANGS) {
      const shown = saveDetail(note, lang);
      expect(shown, lang).not.toMatch(/hatch|leader|×/);
    }
  });

  it('(7) "Choose Done" names the chip with the word the chip shows, in every UI language', () => {
    for (const key of ['{cmd}: Selected the only unlocked visible object. Choose Done or press Enter.',
      '{cmd}: Selected all {count} unlocked visible objects. Choose Done or press Enter.']) {
      expectTranslated(key);
      for (const lang of OTHER_LANGS) {
        const chip = commandChoiceLabel({ label: 'Done', keyword: 'DONE' }, 'SMARTDIM', lang);
        expect(cat(lang)[key], `${lang}: chip "${chip}"`).toContain(chip);
      }
    }
    expect(cat('da')['{cmd}: Selected all {count} unlocked visible objects. Choose Done or press Enter.']).toContain('Vælg Færdig');
  });

  it('(8) the Purge undo label reads right for 1 and for many', () => {
    expect(cat('pl')['Purge ({count} unused)']).toBe('Oczyść nieużywane ({count})');
    expect(cat('fr')['Purge ({count} unused)']).not.toContain('inutilisés)');
  });

  it('(9) the texts that were in the code but not in the catalogs are in all 13 languages', () => {
    expectTranslated(' object', ['nl']);
    for (const key of ['call', 'Applying…', 'Updated', 'Discard profile changes?',
      'Cannot access the local library. Check free space and app storage permissions. Retry or attach the file directly with PDF +.']) {
      expectTranslated(key);
    }
    expectTranslated('Page', ['fr']);
    const sketch = FEATURE_REGISTRY.find((s) => s.id === 'sketch_dimensions')!;
    expectTranslated(`featureGroupSummary::${sketch.summary}`);
  });

  it('(10) the feature group table in Settings shows the names in the UI language, without names of other CAD programs', () => {
    expect(dialogsSource).toContain('<strong>{getFeatureGroupLabel(spec, uiLang)}</strong>');
    expect(dialogsSource).not.toContain('<strong>{spec.label}</strong>');
    for (const spec of FEATURE_REGISTRY) expect(spec.label).not.toMatch(/Inventor|AutoCAD|SolidWorks/);
    expectTranslated('featureGroup::Sketch Dimensions (driving dimensions)');
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      for (const [key, value] of Object.entries(cat(lang))) {
        if (key.startsWith('featureGroup')) expect(value, `${lang}: ${key}`).not.toMatch(/Inventor/);
      }
    }
  });

  it('(11) the update statistics texts name what the code sends, with the website’s words', () => {
    const en = cat('en');
    expect(en['update.dialog.statsOptIn']).toContain('country, region and time zone');
    expect(en['settings.updates.telemetryToggle']).toContain('country, region and time zone');
    const desc = en['settings.updates.telemetryDesc'];
    // updateTelemetry.ts: event, trigger, runtime, bundleKind, os, arch, fromVersion, toVersion, lang, window size, errorCode;
    // track.js adds country, region and timezone (website: cookie policy §4).
    for (const item of ['start, completion or failure', 'old and new version', 'manual or automatic', 'OS', 'desktop app vs. browser',
      'package type', 'CPU architecture', 'UI language', 'window size category', 'any error type',
      'Country, region and time zone are server-derived without IP storage']) expect(desc, item).toContain(item);
    const tip = helpEn.articles['desktop-associations-faq'].tips[1];
    expect(tip).toContain('country, region and time zone');
    expect(progressSource).toContain('friction and error types, how often the built-in sample drawings are opened, and coarse');
    const merged = Object.keys(en).find((k) => k.startsWith('usage::On by default') && k.includes('how they are started'))!;
    expect(merged).toContain('how often the built-in sample drawings are opened');
    for (const key of ['update.dialog.statsOptIn', 'settings.updates.telemetryToggle', 'settings.updates.telemetryDesc', merged]) expectTranslated(key);
    expect(cat('da')['settings.updates.telemetryDesc']).toContain('Land, region og tidszone udledes af serveren uden at gemme IP-adressen.');
    expect(cat('da')[merged]).toContain('hvor ofte de indbyggede eksempeltegninger åbnes');
  });

  it('(12) the TABLE placement, its default headers and the NESTREMNANT lines are in every UI language', () => {
    for (const key of PLACEMENT_PROMPT_KEYS) expectTranslated(`placement::${key}`);
    const table = createPlaceEntitiesCommandState({ label: 'TABLE', entities: [], anchor: { x: 0, y: 0 }, noun: 'table (4×3)' });
    const frame = createPlaceEntitiesCommandState({ label: 'TOLERANCE', entities: [], anchor: { x: 0, y: 0 }, noun: 'GD&T frame', allowLeader: true, startWithLeader: true });
    for (const state of [table, frame]) {
      expectShown(state.prompt, (prompt, lang) => commandPrompt({ prompt, name: state.name }, lang));
      expectShown(state.prompt, history);
      for (const lang of OTHER_LANGS) expect(commandPrompt({ prompt: state.prompt }, lang)).toMatch(/^(TABLE|TOLERANCE)/);
    }
    for (const lang of OTHER_LANGS) expect(commandPrompt({ prompt: table.prompt }, lang), lang).toContain('4×3');
    expect(dialogsSource).toContain("['ITEM', 'DESCRIPTION', 'QTY'].map((h) => trUi(h, uiLang, 'tableHeader'))");
    for (const h of ['ITEM', 'DESCRIPTION', 'QTY']) expectTranslated(`tableHeader::${h}`, ['pt'].filter(() => h === 'ITEM'));
    expect(['ITEM', 'DESCRIPTION', 'QTY'].map((h) => trUi(h, 'da', 'tableHeader'))).toEqual(['POS.', 'BESKRIVELSE', 'ANTAL']);
    expect(trUi('QTY', 'de', 'tableHeader')).not.toBe('QTY');
    for (const line of [
      'NESTREMNANT: The largest selected outline is the remnant; the other selected object is the part.',
      'NESTREMNANT: The selected outline is the remnant; every other closed contour in the drawing is a part.',
      'NESTREMNANT: No outline there. Click on the edge of the remnant, or inside it.',
      'NESTREMNANT: Remnant picked — set quantities and nest in the Studio.',
      'NESTREMNANT: No remnant picked — back to the Nesting Studio.',
      'NESTREMNANT: Cancelled (no remnant picked).',
      'NESTREMNANT: Click the remnant outline on the canvas, or press Esc to cancel.',
      'NESTREMNANT: Closed the remnant outline with a straight segment between its ends (Ctrl+Z undoes).',
    ]) expectShown(line, history);
  });

  it('(13) the DWG save refusal says what happened and what to do, in every UI language', () => {
    expect(appSource).not.toContain('cannot be safely preserved');
    const key = 'tekstfejl::The original file is protected, so it is not overwritten. Choose a new name to save a copy.';
    expectTranslated(key);
    expect(cat('en')['Original protected. Its location, version or contents cannot be safely preserved. Choose a new name.']).toBeUndefined();
    for (const k of ['Existing drawings are protected, so none was overwritten. Choose a new name for the copy.',
      'The backup copy could not be saved. Check the free space, or use Save As with a new name.',
      'The earlier file location is not available. Choose the file again with Save As.',
      'The file was changed outside Desk2D, so it was not overwritten. Use Save As to save a separate copy.']) expectTranslated(`tekstfejl::${k}`);
    expect(appSource).not.toMatch(/lang === 'da' && res\.error/);
  });

  it('(14) the download question names its button and the button says "Not yet", in every UI language', () => {
    const key = 'app.history::Has “{name}” finished downloading? Click Download verified to remove the * from the tab.';
    expectTranslated(key);
    for (const lang of OTHER_LANGS) expect(cat(lang)[key], lang).toContain(cat(lang)['Download verified']);
    expectTranslated('download::Not yet');
    expect(appSource).not.toContain('Confirm to clear the *');
    expect(appSource).not.toContain('"Not verified"');
    for (const lang of SUPPORTED_APP_LANGUAGES) expect(cat(lang)['Not verified'], lang).toBeUndefined();
  });

  it('(15) the Nesting title, quality, sheet presets and engine use the words of the UI language', () => {
    for (const lang of OTHER_LANGS) {
      expect(cat(lang)['2D True-Shape Nesting Studio'], lang).toBe(cat(lang)['featureGroup::2D Sheet Nesting Studio']);
      expect(sheetPresetLabel('2500 × 1250 mm (Euro Metal)', (t, c) => trUi(t, lang, c)), lang).not.toContain('Euro Metal');
    }
    expect(cat('da')['2D True-Shape Nesting Studio']).toBe('2D Nesting-studie');
    expect(cat('de')['nestQuality::Bal']).toBe('Mittel');
    expect(sheetPresetLabel('2500 × 1250 mm (Euro Metal)', (t, c) => trUi(t, 'en', c))).toBe('2500 × 1250 mm (Euro Metal)');
    for (const name of ['4×8 ft Standard', '5×10 ft Metal', 'Laser Bed', 'Compact Laser', 'Standard Sheet', 'Metal Sheet', 'CNC Table',
      'Euro Metal', 'Large Metal', 'Plywood / MDF', 'Small Metal', 'Desktop Laser']) expectTranslated(`nestPreset::${name}`, name === '4×8 ft Standard' ? ['de'] : []);
    expect(nestingSource).not.toContain("' · Worker'");
    expectTranslated('nestEngine::in background');
  });

  it('(16) the SKETCHDIM Preview line and the NESTREMNANT lines written by App.tsx are in every UI language', () => {
    const sketch = 'SKETCHDIM is a Preview feature. Turn on “Show Preview / Experimental Features” in Settings to use Sketch Dim.';
    expectShown(sketch, history);
    for (const lang of OTHER_LANGS) {
      expect(history(sketch, lang), lang).toContain(cat(lang)['Show Preview / Experimental Features']);
      expect(history(sketch, lang), lang).toContain(cat(lang)['Settings']);
    }
    for (const line of ['NESTREMNANT: Cancelled — back to the Nesting Studio.', 'NESTREMNANT: Switch to Model Space to pick a remnant outline.']) {
      expect(appSource).toContain(`appendLogs(['${line}'])`);
      expectShown(line, history);
    }
  });

  it('(17) the unused symbolCategory:: keys are gone', () => {
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      expect(Object.keys(cat(lang)).filter((k) => k.startsWith('symbolCategory::')), lang).toEqual([]);
    }
  });

  it('(18) Nesting and Scripts each have their own "Running…"', () => {
    expect(nestingSource).toContain("__tr('Running…', 'nest')");
    expect(scriptSource).toContain("trUi('Running…', l, 'script')");
    expect(scriptSource).toContain("tr('Running…', 'script')");
    for (const lang of SUPPORTED_APP_LANGUAGES) expect(cat(lang)['Running…'], lang).toBeUndefined();
    expectTranslated('nest::Running…');
    expectTranslated('script::Running…');
  });
});
