import { beforeAll, describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps } from '@core/index';
import { commandChoiceLabel, commandPrompt } from '../libs/core/commandDisplay';
import { PROMPT_KEYS, promptTemplate } from '../libs/core/commandPromptText';
import { PROMPT_KEYS_REST, PROMPT_WORDS } from '../libs/core/commandPromptRest';
import { commandOutcomeText, TOAST_KEYS } from '../libs/core/commandOutcomeText';
import { loadAppLanguage, SUPPORTED_APP_LANGUAGES, UI_TRANSLATIONS, type AppLanguage } from '../libs/core/i18n';
import { handleCommandInput, handleCommandPoint, startCommand, type ActiveCommandState, type CommandActionResult } from './commandRunner';

// UT bank-f-033-02 F9: in Polish (and the other languages without their own prompt texts) the command-line
// prompt and the canvas banner were English while the history line was translated.
const TRANSLATED = SUPPORTED_APP_LANGUAGES.filter((l): l is Exclude<AppLanguage, 'en'> => l !== 'en');

beforeAll(async () => {
  await Promise.all(TRANSLATED.map((l) => loadAppLanguage(l)));
});

type Act = [number, number] | string;
/** Mouse and keyboard steps per command: a point is a click, a string is typed + Enter. */
const FLOWS: Record<string, Act[][]> = {
  CIRCLE: [[[0, 0], '5'], [[0, 0], 'D', '10'], ['2P', [0, 0], [10, 0]], ['3P', [0, 0], [10, 0], [5, 5]], ['TTR', [50, 0], [0, 50], '5']],
  ARC: [
    [[0, 0], [5, 5], [10, 0]], ['C', [0, 0], [5, 0], [0, 5]], ['SCE', [0, 0], [5, 5], [10, 0]], ['CONTINUE'],
    ['SER', [0, 0], [10, 0], '5'], ['SEA', [0, 0], [10, 0], '90'], ['SED', [0, 0], [10, 0], '45'], ['SCA', [0, 0], [5, 0], '90'],
    ['SCL', [0, 0], [5, 0], '3'], ['CSA', [0, 0], [5, 0], '90'], ['CSL', [0, 0], [5, 0], '3'],
  ],
  RECTANG: [[[0, 0], [10, 10]], ['C', '2', [0, 0], [10, 10]], ['F', '2', [0, 0], [10, 10]], ['R', '30', [0, 0], [10, 10]], [[0, 0], 'D', '10', '5', [10, 10]], [[0, 0], 'R', '15', [10, 10]]],
  MOVE: [[[50, 0], '', [0, 0], [10, 0]]],
  COPY: [[[50, 0], '', [0, 0], [10, 0], [20, 0], '']],
  ROTATE: [[[50, 0], '', [0, 0], '30'], [[50, 0], '', [0, 0], 'C', '30'], [[50, 0], '', [0, 0], 'R', [0, 0], [10, 0], [0, 10]]],
  SCALE: [[[50, 0], '', [0, 0], '2'], [[50, 0], '', [0, 0], 'C', 'R', '2', '3'], [[50, 0], '', [0, 0], 'R', [0, 0], [10, 0], '5']],
  TRIM: [[[50, 0], ''], ['B', [50, 10], [70, 0], '']],
  EXTEND: [[[5, 50], '']],
  OFFSET: [['5', [50, 0], [50, 5], ''], [[50, 0], [50, 5], ''], ['L', 'S', '5', [50, 0], [50, 5]]],
  FILLET: [[[50, 0], [0, 50]], ['R', '3', [50, 0], [0, 50]], ['P', [400, 0]]],
  ERASE: [[[50, 0], ''], ['ALL', '']],
  DIMLINEAR: [[[0, 0], [10, 0], [5, 5]]],
  DIMALIGNED: [[[0, 0], [10, 10], [5, 5]]],
  DIMANGULAR: [[[50, 0], [0, 50], [20, 20]], ['', [0, 0], [10, 0], [0, 10], [5, 5]]],
  DIMRADIUS: [[[220, 0], [240, 10]]],
  DIMDIAMETER: [[[220, 0], [240, 10]]],
  DIMARC: [[[320, 0], [330, 30]]],
  DIMORDINATE: [[[0, 0], [10, 10]]],
  DIMJOGGED: [[[220, 0], [240, 10], [230, 5], [235, 5]]],
  QDIM: [[[50, 0], '', [5, 5]]],
  DIMBREAK: [[[5, 5]]],
  DIMSPACE: [[[5, 5]]],
};

/** Prompts the flows above do not reach: box selection, a second pick, the next DIMCONTINUE/DIMBASELINE point. */
const EXTRA_PROMPTS = [
  ...['MOVE', 'COPY', 'ROTATE', 'SCALE'].flatMap((cmd) => [
    `${cmd} (Window) Specify first corner:`, `${cmd} (Window) Specify opposite corner:`,
    `${cmd} (Crossing) Specify first corner:`, `${cmd} (Crossing) Specify opposite corner:`,
    `${cmd} 2 object(s) selected — click more or press Enter:`, `${cmd} (12 selected) Click more objects or press Enter to continue:`,
  ]),
  'DIMCONTINUE Specify next extension line origin (Esc to finish):',
  'DIMBASELINE Specify next extension line origin (Esc to finish):',
  'DIMLINEAR Specify dimension label location:',
  'TRIM Click object segment to trim at intersections (Esc/Enter to finish):',
  'OFFSET Specify distance <12.5> or click object · Layer: Source [Source/Current]:',
  'OFFSET (Dist=12.5) Select object or enter distance · Layer: Current [Source/Current]:',
  'ROTATE 1/2 · Pick two reference points or type degrees + Enter',
];

function testDoc() {
  const doc = createBlankDocument();
  const b = () => makeBaseProps(doc);
  doc.entities = [
    { ...b(), type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } },
    { ...b(), type: 'line', p1: { x: 0, y: 0 }, p2: { x: 0, y: 100 } },
    { ...b(), type: 'line', p1: { x: 60, y: -20 }, p2: { x: 60, y: 20 } },
    { ...b(), type: 'line', p1: { x: 0, y: 50 }, p2: { x: 40, y: 50 } },
    { ...b(), type: 'circle', center: { x: 200, y: 0 }, radius: 20 },
    { ...b(), type: 'arc', center: { x: 300, y: 0 }, radius: 20, startAngle: 0, endAngle: Math.PI },
    { ...b(), type: 'polyline', closed: true, vertices: [{ x: 400, y: 0 }, { x: 450, y: 0 }, { x: 450, y: 50 }, { x: 400, y: 50 }] },
  ] as typeof doc.entities;
  return doc;
}

/** Every prompt state the flows show, keyed by the English prompt. */
export function collectPrompts(): Map<string, ActiveCommandState> {
  const seen = new Map<string, ActiveCommandState>();
  for (const [cmd, runs] of Object.entries(FLOWS)) {
    for (const run of runs) {
      let doc = testDoc();
      const take = (r: CommandActionResult) => {
        if (r.nextState) seen.set(r.nextState.prompt, r.nextState);
        if (r.docPatch) doc = r.docPatch(doc);
        return r.nextState;
      };
      let state = take(startCommand(cmd, doc, new Set()));
      for (const act of run) {
        if (!state) break;
        state = take(typeof act === 'string'
          ? handleCommandInput(state, act, doc, null, 2)
          : handleCommandPoint(state, { x: act[0], y: act[1] }, doc, 2));
      }
    }
  }
  for (const prompt of EXTRA_PROMPTS) seen.set(prompt, { name: prompt.split(/[ :]/)[0], step: 0, prompt, options: [], points: [] });
  return seen;
}

// English instruction words. Command names, mode names such as (SER) and the [option] lists stay English on purpose.
const ENGLISH = /\b(Specify|Select|Click|Pick|press|selected|corner|Enter (?:radius|new|reference|included|chord|fillet)|when done|to finish|more objects|of arc|on circle|Layer:|erase|or type|boundary|extension line|dimension (?:line|label|text|arc)|location|vertex|ray|degrees|displacement|opposite|first|second|third|next|Automatically|parallel|distinct|objects|Dist=|Width=|Rot=|Chamfer=|Fillet=)\b/;
const visibleWords = (text: string) => text.replace(/\[[^\]]*\]/g, '').replace(/^[A-Z][A-Z0-9_-]*:? (\([A-Za-z0-9-]+\) )?/, '');

describe('command prompts follow the UI language (UT bank-f-033-02 F9)', () => {
  const prompts = collectPrompts();
  const target = [...prompts.values()].filter((s) => !/^(LINE|PLINE)\b/.test(s.prompt));

  it('reaches the prompts of every command in scope', () => {
    const names = new Set(target.map((s) => s.prompt.split(/[ :]/)[0]));
    for (const cmd of [...Object.keys(FLOWS), 'DIMCONTINUE', 'DIMBASELINE']) expect(names, cmd).toContain(cmd);
    expect(target.length).toBeGreaterThan(110);
  });

  it('gives every prompt in scope a prompt.* catalog key', () => {
    const missing = target.filter((s) => !promptTemplate(s.prompt)).map((s) => s.prompt);
    expect(missing).toEqual([]);
  });

  it.each(TRANSLATED)('%s: shows every prompt in the UI language and keeps command, mode, values and options', (lang) => {
    const english: string[] = [];
    for (const state of target) {
      const shown = commandPrompt(state, lang);
      const hit = promptTemplate(state.prompt)!;
      if (shown === state.prompt || ENGLISH.test(visibleWords(shown))) english.push(`${state.prompt} => ${shown}`);
      expect(shown.startsWith(hit.head), shown).toBe(true);
      if (hit.mode) expect(shown, shown).toContain(`(${hit.mode})`);
      // Danish wrote some option lists out before (e.g. [Kopi/Reference]); every other value is copied unchanged.
      // An [option list] shows each choice as written or with the key to type (oversaet-prompter-rest).
      for (const [name, value] of Object.entries(hit.values)) {
        if (name.startsWith('o')) {
          if (lang === 'da') continue;
          for (const item of value.slice(1, -1).split('/')) {
            const opt = state.options.find((o) => o.label === item || o.keyword.toUpperCase() === item.toUpperCase());
            expect(shown.includes(item) || (!!opt && shown.includes(`(${opt.keyword})`)), `${state.prompt} => ${shown}`).toBe(true);
            // The same word as the button, so the prompt and the button read alike.
            const button = opt && commandChoiceLabel(opt, state.name ?? '', lang);
            if (opt && button !== opt.label) expect(shown, `${state.prompt} => ${shown}`).toContain(button);
          }
        } else if (lang !== 'da' || name.startsWith('v')) expect(shown, `${state.prompt} => ${shown}`).toContain(value);
      }
      expect(commandPrompt(state, 'en')).toBe(state.prompt);
    }
    expect(english).toEqual([]);
  });

  it('keeps the Danish, Turkish and Chinese wording that existed before', () => {
    const byPrompt = (prompt: string, lang: AppLanguage) => commandPrompt(prompts.get(prompt) ?? { prompt }, lang);
    expect(byPrompt('MOVE Specify base point:', 'da')).toBe('MOVE Angiv basispunkt:');
    expect(byPrompt('MOVE Select objects (click to pick, Enter when done):', 'da')).toBe('MOVE Vælg objekter med klik. Afslut med Enter.');
    expect(byPrompt('OFFSET (Dist=5) Click side to offset:', 'da')).toBe('OFFSET (5) Klik på den ønskede side:');
    expect(byPrompt('SCALE (Ref=2) Enter new length:', 'da')).toBe('SCALE (Ref=2) Angiv ny længde:');
    expect(byPrompt('DIMLINEAR Specify first extension line origin:', 'da')).toBe('DIMLINEAR Angiv første målepunkt:');
    expect(byPrompt('FILLET (R=10) Select second line, arc, or circle:', 'da')).toBe(commandPrompt({ prompt: 'FILLET (R=10) Select second line, arc, or circle:' }, 'da'));
    expect(byPrompt('FILLET (R=10) Select second line, arc, or circle:', 'tr')).not.toContain('Select');
  });

  it('shows the Polish prompt from the user test in Polish', () => {
    expect(commandPrompt({ prompt: 'ARRAY Select objects (click to pick, Enter when done):' }, 'pl'))
      .toBe('ARRAY Zaznacz obiekty (kliknij, aby wybrać, Enter kończy):');
    expect(commandPrompt({ prompt: 'CIRCLE Specify center point or [3P/2P/TTR]:' }, 'pl'))
      .toBe('CIRCLE Wskaż środek lub [3P/2P/TTR]:');
  });

  it('leaves LINE and PLINE prompt words to the text-error card (items 10 and 11)', () => {
    expect(promptTemplate('PLINE Specify start point:')).toBeNull();
    expect(promptTemplate('LINE Specify next point or [Close/Undo]:')).toBeNull();
  });
});

const CATALOG_KEYS = [...PROMPT_KEYS, ...PROMPT_KEYS_REST, ...PROMPT_WORDS, ...TOAST_KEYS];
const PROMPT_TEMPLATES = [...PROMPT_KEYS, ...PROMPT_KEYS_REST];

describe('prompt.* and toast.* catalog keys', () => {
  it('has the English template as English value and one key per template', () => {
    const en = UI_TRANSLATIONS.en;
    for (const [key, template] of CATALOG_KEYS) expect(en[key], key).toBe(template);
    expect(new Set(CATALOG_KEYS.map(([key]) => key)).size).toBe(CATALOG_KEYS.length);
    expect(new Set(PROMPT_TEMPLATES.map(([, t]) => t)).size).toBe(PROMPT_TEMPLATES.length);
    expect(CATALOG_KEYS.every(([key]) => /^(prompt|toast)\./.test(key))).toBe(true);
  });

  it.each(TRANSLATED)('%s: has a translation with the same placeholders for every key', (lang) => {
    const placeholders = (text: string) => (text.match(/\{\w+\}/g) ?? []).sort().join();
    for (const [key, template] of CATALOG_KEYS) {
      const value = UI_TRANSLATIONS[lang]?.[key];
      expect(value, `${lang} ${key}`).toBeTruthy();
      expect(value, `${lang} ${key}`).not.toBe(template);
      expect(placeholders(value!), `${lang} ${key}`).toBe(placeholders(template));
    }
  });
});

describe('the result toast follows the UI language (UT bank-f-033-02 F9)', () => {
  const purge = 'Removed 6 unused layer(s) and 0 unused block(s).';

  it('shows the Polish PURGE toast from the user test in Polish, like its history line', () => {
    expect(commandOutcomeText('PURGE', purge, 'pl')).toBe('Usunięte nieużywane warstwy: 6. Usunięte nieużywane bloki: 0.');
  });

  it.each(TRANSLATED)('%s: translates the PURGE toast and keeps the counts', (lang) => {
    const shown = commandOutcomeText('PURGE', purge, lang);
    expect(shown).not.toMatch(/Removed|unused/);
    expect(shown).toMatch(/6/);
    expect(shown).not.toMatch(/^PURGE/);
    expect(commandOutcomeText('PURGE', purge, 'en')).toBe(purge);
    expect(commandOutcomeText('PURGE', 'No unused layers or blocks found.', lang)).not.toMatch(/unused/);
  });

  it('leaves a toast without a translation unchanged', () => {
    expect(commandOutcomeText('XYZ', 'Something new happened.', 'pl')).toBe('Something new happened.');
  });
});
