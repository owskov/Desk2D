import appSource from '../../App.tsx?raw';
import canvasSource from '../../components/CadCanvas.tsx?raw';
import ribbonSource from '../../components/Ribbon.tsx?raw';
import scriptConsoleSource from '../../components/ScriptConsolePanel.tsx?raw';
import superHatchSource from '../../components/SuperHatchDialog.tsx?raw';
import { beforeAll, describe, expect, it } from 'vitest';
import { COMMAND_CATALOG, resolveCommandName } from './commands';
import { RIBBON_TAB_DISPLAY_INFO } from './featureRegistry';
import { HELP_ARTICLES, HELP_SHORTCUTS, HELP_VIDEO_TUTORIALS, POWER_EDIT_HELP_ARTICLE_ID, searchHelpContent } from './helpContent';
import { APP_LANGUAGES, getLoadedHelpLocale, loadAppLanguage, loadHelpLocale, tUi, type AppLanguage } from './i18n';

/**
 * F1 Help names only commands, shortcuts and Ribbon places that exist in the app, in all 13 languages
 * (gns-hjaelp-passer-01). These are the cheap mistakes: a typed name that is not a command, an alias that opens
 * another command, a key the app does not handle or a translated key name (Strg+Z), and a Ribbon path that is not
 * on the Ribbon. The names of tabs, groups and buttons in each language are checked in helpRibbonNames.test.ts.
 *
 * The lists below hold the capital words in the Help that are not commands. A new capital word that is neither a
 * command nor listed here fails, so it is either fixed or added with its kind.
 */

/** Capital words in the English Help (and kept in every translation) that are not command names. */
const NOT_COMMANDS: Readonly<Record<string, readonly string[]>> = {
  'file formats and versions': ['DWG', 'DXF', 'F2D', 'PDF', 'SVG', 'PNG', 'CSV', 'JSON', 'XLSX', 'HTML', 'TXT', 'ZIP', 'MSI', 'XMP', 'ICC', 'OCG', 'TOC', 'R12', 'R15', 'R2000', 'NURBS'],
  'paper, standards and units': ['A0', 'A3', 'A4', 'ANSI', 'IEC', 'DK', 'DE', 'EN', 'RPM'],
  'steel section designations': ['HEA', 'HEB', 'IPE', 'UPN', 'SHS', 'RHS', 'CHS'],
  'object snap modes and options typed at a prompt': ['END', 'MID', 'CEN', 'QUA', 'INT', 'PER', 'TAN', 'EXT', 'INS', 'NOD', 'NEA', 'TTR', 'FIT', 'ARRANGE', 'CCW', 'BOTH', 'AND', 'CE', 'AN'],
  'layer, pattern and property names in the drawing': ['BYLAYER', 'CENTER', 'DEFPOINTS', 'CURVES', 'BEND', 'SCORE', 'HOLES', 'OTWORY', 'AGUJEROS', 'TROUS', 'HULLENE', 'DELIKLER', 'NESTED', 'SOLID', 'ANSI31', 'ANSI32', 'ANSI37', 'CROSS', 'BRICK', 'CONC', 'HEX', 'GAS_LINE', 'ZIGZAG', 'GRASS', 'ROOM', 'CUSTOMPROPERTY', 'WCS', 'NOTES', 'NOTITIES', 'NOTIZEN', 'NOTAS', 'NOTE', 'UWAGI', 'ANTECKNINGAR', 'NOTATER', 'NOTLAR', 'ETCH', 'GRAVERING', 'GRAVUR', 'GRABADO', 'GRAVURE', 'INCISIONE', 'GRAWER', 'GRAVURA', 'GRAVYR', 'GRAVÜR'],
  'example values the user types or sees': ['FURNITURE', 'WALLS', 'STOOL', 'UPPERCASE', 'NAME', 'HUL', 'HULLER', 'CIRCEL', 'W001', 'F1', 'S1', 'H1', 'K1', 'A1', 'A2', 'C2', 'C4', 'C5', 'SUM', 'AVERAGE', 'MIN', 'MAX', 'VALUE', 'ERR', 'CIRC', 'DIV', 'M8', 'H7', 'R32', 'R60', 'DN100', 'XY', 'VALVE', 'SENSOR', 'TITLE', 'REMNANT', 'OFFCUT', 'RESTPLADE'],
  'sheet metal bend allowance and deduction': ['BA', 'BD'],
  'G-code words': ['G02', 'G03', 'G2', 'G3', 'G4', 'G20', 'G21', 'GRBL', 'X0', 'Y0', 'Z0'],
  'function keys (checked as shortcuts below)': ['F2', 'F3', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12'],
  'other technical words': ['CAD', 'CNC', 'CLI', 'API', 'JS', 'UI', 'HUD', 'BOM', 'BVH', 'RDS', 'PC', 'IP', 'LM', 'CS', 'CV', 'CSK', 'CO2', 'EDM', 'PV', 'CCTV', 'MDF'],
};

/**
 * Capital words that only a translation uses: the translated example values above (STOOL, WALLS, UPPERCASE …) and
 * translated technical words (AI is KI, IA, CAO). Status bar labels in each language (SIATKA, ORTO) are read from the
 * UI locale instead.
 */
const LOCAL_WORDS: Readonly<Partial<Record<AppLanguage, readonly string[]>>> = {
  da: ['TABURET', 'NAVN', 'STORE', 'BOGSTAVER', 'BEGGE', 'OG', 'PLADEREST'],
  de: ['MOEBEL', 'HOCKER', 'GROSSBUCHSTABEN', 'BOHRUNGEN', 'LOCH', 'BEIDEN', 'UND', 'KI', 'RESTBLECH'],
  es: ['TAL', 'TABURETE', 'NOMBRE', 'MUROS', 'TALADROS', 'AMBOS', 'IA', 'GDL', 'RETAL'],
  fr: ['TABOURET', 'MAJUSCULES', 'MURS', 'DEUX', 'IA', 'CAO', 'SCU', 'DDL', 'CHUTE'],
  it: ['SGABELLO', 'NOME', 'MURI', 'FORO', 'FORI', 'ARREDI', 'MAIUSCOLO', 'ENTRAMBI', 'IA', 'AVANZO', 'LAMIERA', 'RITAGLIO'],
  nl: ['KRUK', 'NAAM', 'MUREN', 'MEUBELS', 'HOOFDLETTERS', 'GAT', 'GATEN', 'BEIDE', 'RESTPLAAT'],
  no: ['KRAKK', 'MOBLER', 'NAVN', 'STORE', 'BOKSTAVER', 'VEGGER', 'HULL', 'BEGGE', 'OG', 'PLATEREST', 'RESTPLATE'],
  pl: ['TABORET', 'NAZWA', 'MEBLE', 'WIELKIE', 'LITERY', 'OTWORY', 'OTW', 'OBIE', 'ORAZ', 'RESZTKA', 'BLACHY'],
  pt: ['BANQUETA', 'NOME', 'PAREDES', 'FURO', 'FUROS', 'AMBOS', 'IA', 'RETALHO', 'SOBRA', 'CHAPA'],
  sv: ['HAL', 'PALL', 'NAMN', 'VERSALER', 'OCH', 'DA'],
  tr: ['TABURE', 'DUVARLAR', 'HARF', 'VE', 'ARTIK', 'SAC'],
};

/**
 * Words that are also a command alias but name something else in the English text, so a translation may write them
 * out: OS (operating system, the OSNAP alias), AI (artificial intelligence), DOF (the DOF Check button).
 */
// LT: also the Properties field "LT Scale", which translations name in their own words (stregtype-indgang-01).
const ALSO_PLAIN_WORDS = new Set(['OS', 'AI', 'DOF', 'LT']);

/** Status bar buttons whose label is translated in some languages (Polish SIATKA for GRID). */
const STATUS_LABELS: Readonly<Record<string, string>> = {
  GRID: 'status.grid', SNAP: 'status.snap', ORTHO: 'status.ortho', POLAR: 'status.polar', OSNAP: 'status.osnap',
  OTRACK: 'status.otrack', DYN: 'status.dyn', LWT: 'status.lwt',
};

/** Keys that work only in one place, with the code that handles them there. */
const PLACE_KEYS: ReadonlyArray<{ keys: string; source: string; handler: RegExp; where: string }> = [
  { keys: 'Ctrl+Enter', source: scriptConsoleSource, handler: /e\.key === 'Enter' && \(e\.ctrlKey \|\| e\.metaKey\)/, where: 'Scripts & Macros editor' },
  { keys: 'Ctrl+click', source: superHatchSource, handler: /e\.ctrlKey \|\| e\.metaKey \|\| e\.shiftKey/, where: 'SuperHatch item list' },
  { keys: 'Shift+R', source: appSource, handler: /\(k === 'r' \|\| \(stampingBlock && k === 'f'\)\)[\s\S]{0,200}e\.shiftKey \? 'R-90' : 'R90'/, where: 'symbol placement (PLACEBLOCK)' },
];

const LANGS = APP_LANGUAGES.map((l) => l.code);
const COMMAND_NAMES = new Set(COMMAND_CATALOG.map((c) => c.name));
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Words in capitals of two or more letters. A command is ASCII, so a word with other letters (MØBLER) is not one.
 * "-ARRAY" keeps its dash after a space; a word in a compound (vektor-PDF, CNC/CAM, cad.*-API) is a word of its own.
 */
function capitalWords(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/(?<![\p{L}\p{N}_.$])(?:(?<=^|[\s(`'"“„«])-)?[\p{L}\p{N}_]+(?![\p{L}\p{N}_])/gu)) {
    if (/^-?[A-Z][A-Z0-9]+$/.test(m[0])) out.push(m[0]);
  }
  return out;
}

interface Line { where: string; text: string }

/** Every line F1 shows in this language: guides, films and the shortcut table, with Preview on and off. */
function helpLines(lang: AppLanguage): Line[] {
  const lines = new Map<string, Line>();
  for (const preview of [true, false]) {
    const r = searchHelpContent('', COMMAND_CATALOG, preview, lang);
    const add = (where: string, text: string | undefined) => {
      if (text) lines.set(`${where}\n${text}`, { where: `${lang} ${where}`, text });
    };
    for (const a of r.articles) {
      add(`${a.id}.title`, a.title);
      add(`${a.id}.summary`, a.summary);
      a.steps.forEach((s, i) => add(`${a.id}.steps[${i}]`, s));
      a.tips?.forEach((s, i) => add(`${a.id}.tips[${i}]`, s));
    }
    for (const v of r.videos) {
      add(`video ${v.slug}.title`, v.title);
      add(`video ${v.slug}.summary`, v.summary);
    }
    for (const s of r.shortcuts) {
      add(`shortcut ${s.keys}.keys`, s.keys);
      add(`shortcut ${s.keys}.action`, s.action);
    }
  }
  return [...lines.values()];
}

/** English and translated line side by side, by article id and line number (as helpRibbonNames.test.ts). */
function alignedPairs(lang: AppLanguage): Array<{ where: string; en: string; local: string }> {
  const bundle = getLoadedHelpLocale(lang);
  const pairs: Array<{ where: string; en: string; local: string }> = [];
  const add = (where: string, en: string | undefined, local: string | undefined) => {
    if (en && local) pairs.push({ where: `${lang} ${where}`, en, local });
  };
  const addList = (where: string, en: readonly string[] | undefined, local: readonly string[] | undefined) => {
    if (!en || !local) return;
    if (en.length === local.length) en.forEach((line, i) => add(`${where}[${i}]`, line, local[i]));
    else add(where, en.join('\n'), local.join('\n'));
  };
  for (const art of HELP_ARTICLES) {
    const tr = bundle?.articles?.[art.id] ?? art.inlineTranslations?.[lang];
    if (!tr) continue;
    add(`${art.id}.title`, art.title, tr.title);
    add(`${art.id}.summary`, art.summary, tr.summary);
    if (art.id !== POWER_EDIT_HELP_ARTICLE_ID) addList(`${art.id}.steps`, art.steps, tr.steps);
    addList(`${art.id}.tips`, art.tips, tr.tips);
  }
  for (const sc of HELP_SHORTCUTS) add(`shortcut ${sc.keys}.action`, sc.action, bundle?.shortcuts?.[sc.keys]?.action);
  for (const vid of HELP_VIDEO_TUTORIALS) add(`video ${vid.slug}.summary`, vid.summary, bundle?.videos?.[vid.slug]?.summary);
  return pairs;
}

/** Key combinations named in a line: Ctrl+S, Ctrl+Shift+S, Alt+N, Shift+R, Ctrl+click, F3, and translated ones (Strg+Z). */
function keyCombos(text: string): string[] {
  const mod = '(?:Ctrl|Strg|Alt|Shift|Umschalt|Maj|Cmd)';
  const re = new RegExp(`(?<![\\p{L}\\p{N}])(?:${mod}\\s*\\+\\s*)+(?:F(?:1[0-2]|[1-9])|Enter|Esc|[A-Za-z0-9](?![\\p{L}\\p{N}])|\\p{L}+)|(?<![\\p{L}\\p{N}+])F(?:1[0-2]|[1-9])(?![\\p{L}\\p{N}])`, 'gu');
  return [...text.matchAll(re)].map((m) => m[0].replace(/\s+/g, ''));
}

/** The F-keys and Ctrl/Alt keys the app's own keyboard handler (App.tsx) acts on. */
function appKeys(): Set<string> {
  const keys = new Set<string>();
  for (const m of appSource.matchAll(/e\.key === '(F(?:1[0-2]|[1-9]))'/g)) keys.add(m[1]);
  const ctrlBlock = appSource.slice(appSource.indexOf('// Ctrl shortcuts'), appSource.indexOf("if (e.key === 'Escape') {", appSource.indexOf('// Ctrl shortcuts')));
  for (const m of ctrlBlock.matchAll(/\bk === '([a-z0-9])'/g)) keys.add(`Ctrl+${m[1].toUpperCase()}`);
  if (/k === 's'[\s\S]{0,200}e\.shiftKey[\s\S]{0,80}handleOpenSaveAs/.test(ctrlBlock)) keys.add('Ctrl+Shift+S');
  if (/k === 's'[\s\S]{0,120}e\.altKey[\s\S]{0,40}handleSaveAll/.test(ctrlBlock)) keys.add('Ctrl+Alt+S');
  for (const m of appSource.matchAll(/\(e\.ctrlKey \|\| e\.metaKey\) && !e\.shiftKey && !e\.altKey && k === '([a-z])'/g)) keys.add(`Ctrl+${m[1].toUpperCase()}`);
  for (const m of appSource.matchAll(/e\.altKey && !e\.ctrlKey && !e\.metaKey && !e\.shiftKey && k === '([a-z])'/g)) keys.add(`Alt+${m[1].toUpperCase()}`);
  return keys;
}

/** Ribbon paths in English Help: "Output -> Laser Clean", "Insert › Find Blocks", "Home → Modify → PowerScale". */
function ribbonPaths(text: string): Array<{ tab: string; rest: string }> {
  const out: Array<{ tab: string; rest: string }> = [];
  for (const info of Object.values(RIBBON_TAB_DISPLAY_INFO)) {
    const re = new RegExp(`(?<![\\w-])${escapeRe(info.labelEn)}(?: tab)?\\s*(?:›|->|→)\\s*([^\\n]+)`, 'g');
    for (const m of text.matchAll(re)) out.push({ tab: info.labelEn, rest: m[1] });
  }
  return out;
}

/** The text after the arrow starts with a name the Ribbon shows (a group, a slide-out or a button). */
function startsWithRibbonName(rest: string): boolean {
  const words = rest.split(/\s+/);
  for (let n = Math.min(words.length, 6); n >= 1; n--) {
    const name = words.slice(0, n).join(' ').replace(/[.,;:)]+$/, '');
    if (name.length < 3) continue;
    if (new RegExp(`["']${escapeRe(name)}(?=["' ·(])`).test(ribbonSource)) return true;
  }
  return false;
}

describe('F1 Help names commands, shortcuts and Ribbon places that exist (all 13 languages)', () => {
  beforeAll(async () => {
    for (const lang of LANGS) {
      await loadAppLanguage(lang);
      await loadHelpLocale(lang);
    }
  });

  it('finds what it guards (self-check)', () => {
    expect(capitalWords('Type -ARRAY or LINE (L), vektor-PDF, CNC/CAM, cad.*-API, not MØBLER')).toEqual(['-ARRAY', 'LINE', 'PDF', 'CNC', 'CAM', 'API']);
    expect(keyCombos('Press Ctrl+Shift+S, Strg+Z or F12; Ctrl+klik a tile; not F13 or Fx')).toEqual(['Ctrl+Shift+S', 'Strg+Z', 'F12', 'Ctrl+klik']);
    const keys = appKeys();
    for (const k of ['F1', 'F3', 'F12', 'Ctrl+S', 'Ctrl+Shift+S', 'Ctrl+Z', 'Ctrl+E', 'Ctrl+1', 'Ctrl+N', 'Alt+N', 'Ctrl+W']) expect(keys.has(k), k).toBe(true);
    expect(keys.has('Ctrl+Q')).toBe(false);
    expect(ribbonPaths('Open Output -> Laser Clean (or type LASERCLEAN)')).toEqual([{ tab: 'Output', rest: 'Laser Clean (or type LASERCLEAN)' }]);
    expect(startsWithRibbonName('Laser Clean (or type LASERCLEAN)')).toBe(true);
    expect(startsWithRibbonName('Magic Wand Cleaner')).toBe(false);
    for (const { handler, source, where } of PLACE_KEYS) expect(handler.test(source), where).toBe(true);
  });

  it.each(LANGS)('%s: every capital word is a command, an alias, a status bar label or a listed non-command', (lang) => {
    const known = new Set([...Object.values(NOT_COMMANDS).flat(), ...(LOCAL_WORDS[lang] ?? [])]);
    const status = new Set(Object.values(STATUS_LABELS).map((key) => tUi(key, lang)));
    const problems: string[] = [];
    for (const { where, text } of helpLines(lang)) {
      for (const word of capitalWords(text)) {
        if (resolveCommandName(word) || known.has(word) || status.has(word)) continue;
        problems.push(`${where}: "${word}" is not a command: ${text.slice(0, 140)}`);
      }
    }
    expect(problems).toEqual([]);
  });

  it.each(LANGS.filter((l) => l !== 'en'))('%s: the translation keeps every command name of the English line', (lang) => {
    const problems: string[] = [];
    for (const { where, en, local } of alignedPairs(lang)) {
      for (const word of new Set(capitalWords(en))) {
        // A plural or an ending in the translation is fine (PDFs, PDF-en); a longer name is not (PDFIMPORT).
        const named = new RegExp(`(?<![A-Za-z0-9])${escapeRe(word)}(?![A-Z0-9])`).test(local);
        if (ALSO_PLAIN_WORDS.has(word) || !resolveCommandName(word) || named) continue;
        const statusKey = STATUS_LABELS[word];
        if (statusKey && local.includes(tUi(statusKey, lang))) continue;
        problems.push(`${where}: ${word} missing in: ${local.slice(0, 160)}`);
      }
    }
    expect(problems).toEqual([]);
  });

  it.each(LANGS)('%s: an alias in brackets opens the command it follows (HATCH (H, BH))', (lang) => {
    const problems: string[] = [];
    for (const { where, text } of helpLines(lang)) {
      for (const m of text.matchAll(/(?<![\w-])([A-Z][A-Z0-9]+) \(([A-Z][A-Z0-9]*(?:, ?[A-Z][A-Z0-9]*)*)\)/g)) {
        const cmd = resolveCommandName(m[1]);
        if (!cmd) continue;
        for (const alias of m[2].split(/, ?/)) {
          // "DYN (F12)" names the key; "XREF (XATTACH)" is a button label followed by its own command.
          if (/^F(?:1[0-2]|[1-9])$/.test(alias) || COMMAND_NAMES.has(alias)) continue;
          if (resolveCommandName(alias) !== cmd) problems.push(`${where}: ${alias} opens ${resolveCommandName(alias) ?? 'nothing'}, not ${cmd}`);
        }
      }
    }
    expect(problems).toEqual([]);
  });

  it.each(LANGS)('%s: every key the Help names is spelled Ctrl/Shift/Alt and works in the app', (lang) => {
    const keys = appKeys();
    const problems: string[] = [];
    for (const { where, text } of helpLines(lang)) {
      // "F1, S1, H1" are the designations Desk2D gives electrical symbols, not keys.
      const scan = text.replace(/\(F1, S1, H1 …\)/, '');
      for (const combo of keyCombos(scan)) {
        if (/Strg|Umschalt|Maj|Cmd/.test(combo)) {
          problems.push(`${where}: "${combo}" — write the key as on the keyboard: Ctrl, Shift, Alt`);
          continue;
        }
        const [mods, key] = [combo.split('+').slice(0, -1).join('+'), combo.split('+').at(-1)!];
        const normalized = mods ? `${mods}+${key.length === 1 ? key.toUpperCase() : key}` : key;
        if (keys.has(normalized)) continue;
        // Ctrl+click in any language ("Ctrl+klik", "Ctrl+clic") is the SuperHatch multi-pick.
        const place = PLACE_KEYS.find((p) => p.keys === normalized || (p.keys === 'Ctrl+click' && mods === 'Ctrl' && key.length > 1 && key !== 'Enter'));
        if (place && place.handler.test(place.source)) continue;
        problems.push(`${where}: "${combo}" is not a key the app handles: ${text.slice(0, 120)}`);
      }
    }
    expect(problems).toEqual([]);
  });

  it('every Ribbon path in the English Help goes to a group or button on the Ribbon', () => {
    const problems: string[] = [];
    for (const { where, text } of helpLines('en')) {
      for (const { tab, rest } of ribbonPaths(text)) {
        if (!startsWithRibbonName(rest)) problems.push(`${where}: "${tab} › ${rest.slice(0, 40)}" is not on the Ribbon`);
      }
    }
    expect(problems).toEqual([]);
  });
});
