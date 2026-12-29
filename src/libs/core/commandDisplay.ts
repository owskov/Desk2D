import { danishBoltHolesLine } from './boltHolesDisplay';
import { APP_LANGUAGES, trFmt, trUi, tUi, hasUiKey, type AppLanguage } from './i18n';
import { roomTagText } from './roomTagMessages';
import { pdfClipText } from './pdfClipText';
import { laserCleanHistoryLine } from '../laser/laserCleanSummary';
import { runnerResultLine } from './runnerResultText';
import { smartDimHistoryLine, smartDimPrompt } from './smartDimDisplay';
import { scriptHistoryLine } from './scriptConsoleText';
import { engraveHistoryLine } from '../cam/engraveStudioText';
import { splitPartsHistoryLine } from '../../components/splitPartsSaveText';
import { historyRestLine, openedDetails } from './historyRestText';
import { catalogPrompt, promptTemplate } from './commandPromptText';
import { appHistoryLine } from './appHistoryText';
import { commandFileHistoryLine, writtenHistoryLine } from './historyMessage';
import { previewGateHistoryLine } from './previewGate';
import { placementPromptText } from './placementPromptText';
import { isoLinkDisplayText } from './isoLinkText';

/** First line of every LIST report in the command history. */
export const LIST_REPORT_HEADER = '--- LIST REPORT ---';
/** Rows of the newest LIST report shown above the command line before the next action. */
export const LIST_PEEK_ROWS = 14;

// Keep the parser's command names and option keywords intact in both UI surfaces.
const instructions = new Map([
  ['Click objects or drag a box. Enter lists, Esc cancels.', 'Klik på objekter eller træk en ramme. Enter viser listen, Esc afbryder.'],
  ['Type reference angle in degrees and press Enter', 'Indtast referencevinklen i grader og tryk Enter'],
  ['Type reference angle in degrees + Enter · Esc cancels', 'Skriv referencevinklen i grader + Enter · Esc afbryder'],
  ['Specify start point:', 'Angiv startpunkt:'],
  ['Specify first point:', 'Angiv første punkt:'],
  ['Specify base point:', 'Angiv basispunkt:'],
  ['Select objects (click to pick, Enter when done):', 'Vælg objekter med klik. Afslut med Enter.'],
  ['Specify second point of displacement:', 'Angiv flytningens andet punkt:'],
  ['Specify scale factor or [Copy/Reference]:', 'Angiv skalafaktor eller [Kopi/Reference]:'],
  ['(Copy) Specify scale factor or [Reference]:', '(Kopi) Angiv skalafaktor eller [Reference]:'],
  ['(Reference) Enter reference length:', '(Reference) Angiv referencelængde:'],
  ['Specify first point of mirror line:', 'Angiv spejllinjens første punkt:'],
  ['Specify second point of mirror line:', 'Angiv spejllinjens andet punkt:'],
  ['Erase source objects? [Yes/No] <No>:', 'Slet originalerne? [Ja/Nej] <Nej>:'],
  ['Specify destination point (click multiple or Esc to finish):', 'Angiv målpunkt (klik flere gange, eller afslut med Esc):'],
  ['Specify next point or [Undo]:', 'Angiv næste punkt eller [Undo]:'],
  ['Specify next point or [Close/Undo]:', 'Angiv næste punkt eller [Close/Undo]:'],
  ['Specify point location (Esc to finish):', 'Angiv punktets placering (Esc afslutter):'],
  ['Specify center point or [3P/2P/TTR]:', 'Angiv centrum eller [3P/2P/TTR]:'],
  ['Specify radius or [Diameter]:', 'Angiv radius eller [Diameter]:'],
  ['Specify diameter of circle:', 'Angiv cirklens diameter:'],
  ['Specify first corner point or [Chamfer/Fillet/Rotation]:', 'Angiv første hjørne eller [Chamfer/Fillet/Rotation]:'],
  ['Specify opposite corner or [Dimensions/Rotation]:', 'Angiv modsat hjørne eller [Dimensions/Rotation]:'],
  ['Specify first corner of window or [Extents/All/Window/Object/Previous]:', 'Angiv vinduets første hjørne eller [Extents/All/Window/Object/Previous]:'],
  ['Select objects to zoom to, then press Enter:', 'Vælg de objekter, der skal zoomes til, og tryk Enter:'],
  ['WINDOW Specify first corner:', 'WINDOW Angiv første hjørne:'],
  ['Specify opposite corner:', 'Angiv modsat hjørne:'],
  ['Specify opposite corner (drag the window larger):', 'Angiv modsat hjørne (gør vinduet større):'],
  ['Click a segment to trim at the nearest intersections or [Boundary] for one cut:', 'Klik på det stykke, der skal fjernes, eller vælg skærekant [Boundary] til næste snit:'],
  ['Click the cutting boundary to use for the next cut:', 'Klik på skærekanten til næste snit:'],
  ['Click the segment to cut against this boundary only (Esc cancels):', 'Klik på det stykke, der skal beskæres ved den valgte kant (Esc afbryder):'],
  ['Click object segment to trim at intersections (Esc/Enter to finish):', 'Klik på det stykke, der skal fjernes ved skæringspunkterne (Esc/Enter afslutter):'],
  ['Specify first extension line origin:', 'Angiv første målepunkt:'],
  ['Specify second extension line origin:', 'Angiv andet målepunkt:'],
  ['Specify dimension line location:', 'Angiv mållinjens placering:'],
]);

// Danish, Turkish and Simplified Chinese show FILLET, RESTORECORNER and TEXT instructions with their
// live values (#217). Danish TEXT has no templates yet and keeps the fixed Danish phrases below.
// Numbers outside [options] become {v0}, {v1}… in the locale key. Command names, option keywords
// and user text are copied unchanged into the translated template.
const LIVE_LANGUAGES: ReadonlySet<AppLanguage> = new Set<AppLanguage>(['da', 'tr', 'zh']);
const LIVE_NUMBER = /-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/g;

function lookupLive(key: string, lang: AppLanguage, ctx: 'prompt' | 'log'): string | null {
  const hit = trUi(key, lang, ctx);
  return hit === key ? null : hit;
}

function fillLive(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(/\{(\w+)\}/g, (match, name: string) => values[name] ?? match);
}

export function liveCommandText(text: string, lang: AppLanguage, ctx: 'prompt' | 'log'): string | null {
  if (!LIVE_LANGUAGES.has(lang)) return null;
  const invalid = ctx === 'log' ? /^Invalid input (".*") for (FILLET|TEXT)\.$/s.exec(text) : null;
  if (invalid) {
    const template = lookupLive('Invalid input {input} for {cmd}.', lang, ctx);
    return template && fillLive(template, { input: invalid[1], cmd: invalid[2] });
  }
  const finished = ctx === 'log' ? /^(FILLET): Finished — starting ([A-Z0-9_.-]+)\.$/.exec(text) : null;
  if (finished) {
    const template = lookupLive('{cmd}: Finished — starting {next}.', lang, ctx);
    return template && fillLive(template, { cmd: finished[1], next: finished[2] });
  }
  if (!/^(?:FILLET|RESTORECORNER|TEXT)\b/.test(text)) return null;
  const exact = lookupLive(text, lang, ctx);
  if (exact) return exact;
  const created = ctx === 'log' ? /^TEXT created: (".*")( \[.*\])?\.$/s.exec(text) : null;
  if (created) {
    const template = lookupLive(created[2] ? 'TEXT created: {text} {style}.' : 'TEXT created: {text}.', lang, ctx);
    return template && fillLive(template, { text: created[1], style: created[2]?.trim() ?? '' });
  }
  const values: Record<string, string> = {};
  let count = 0;
  const key = text.split(/(\[[^\]]*\])/).map((part, i) => i % 2 ? part : part.replace(LIVE_NUMBER, (value) => {
    values[`v${count}`] = value;
    return `{v${count++}}`;
  })).join('');
  if (!count) return null;
  const template = lookupLive(key, lang, ctx);
  return template && fillLive(template, values);
}

/** Option chip label. A command-specific `option:CMD::` entry wins, e.g. TEXT Center means aligned text, not an arc centre. */
export function commandOptionLabel(label: string, command: string, lang: AppLanguage): string {
  const routerBit = /^Router bit Ø(.+)$/.exec(label);
  if (routerBit) return trFmt('Router bit Ø{v0}', { v0: routerBit[1] }, lang, 'option');
  const makeAnno = /^Make (\d+) selected annotative$/.exec(label);
  if (makeAnno) return trFmt('Make {v0} selected annotative', { v0: makeAnno[1] }, lang, 'option');
  const own = `option:${command}::${label}`;
  const hit = trUi(own, lang);
  return hit === own ? trUi(label, lang, 'option') : hit;
}

// FINDBLOCKS prompts and messages come from the UI catalog in every language. Block names and numbers are copied
// unchanged into the {placeholders}.
export function findBlocksText(text: string, lang: AppLanguage): string | null {
  if (lang === 'en' || !text.startsWith('FINDBLOCKS: ')) return null;
  let m: RegExpExecArray | null;
  if ((m = /^FINDBLOCKS: Copies found: (\d+) \(highlighted\)\. Block name <(.*)> or \[Tolerance\]:$/s.exec(text))) {
    return trFmt('FINDBLOCKS: Copies found: {count} (highlighted). Block name <{name}> or [Tolerance]:', { count: m[1], name: m[2] }, lang);
  }
  if ((m = /^FINDBLOCKS: No copies found\. Enter a larger tolerance <([^>]*)>, or press Esc:$/.exec(text))) {
    return trFmt('FINDBLOCKS: No copies found. Enter a larger tolerance <{tol}>, or press Esc:', { tol: m[1] }, lang);
  }
  if ((m = /^FINDBLOCKS: Enter the tolerance in drawing units <([^>]*)>:$/.exec(text))) {
    return trFmt('FINDBLOCKS: Enter the tolerance in drawing units <{tol}>:', { tol: m[1] }, lang);
  }
  if ((m = /^FINDBLOCKS: Only lines, polylines, arcs, circles, ellipses and points can be compared\. Left out: (\d+)\. Press Enter to search with the rest, or pick other objects\.$/.exec(text))) {
    return trFmt('FINDBLOCKS: Only lines, polylines, arcs, circles, ellipses and points can be compared. Left out: {count}. Press Enter to search with the rest, or pick other objects.', { count: m[1] }, lang);
  }
  if ((m = /^FINDBLOCKS: Block "(.*)" created — inserts: (\d+) \(your selection \+ copies found: (\d+)\)\.$/s.exec(text))) {
    return trFmt('FINDBLOCKS: Block "{name}" created — inserts: {inserts} (your selection + copies found: {found}).', { name: m[1], inserts: m[2], found: m[3] }, lang);
  }
  if ((m = /^FINDBLOCKS: Block "(.*)" already exists\. Type another name\.$/s.exec(text))) {
    return trFmt('FINDBLOCKS: Block "{name}" already exists. Type another name.', { name: m[1] }, lang);
  }
  if ((m = /^FINDBLOCKS: Block "(.*)" could not be created\. Type another name\.$/s.exec(text))) {
    return trFmt('FINDBLOCKS: Block "{name}" could not be created. Type another name.', { name: m[1] }, lang);
  }
  switch (text) {
    case 'FINDBLOCKS: Select one copy of the repeated geometry on the canvas (click, or W/C window), then press Enter:':
      return trUi('FINDBLOCKS: Select one copy of the repeated geometry on the canvas (click, or W/C window), then press Enter:', lang);
    case 'FINDBLOCKS: Select at least one object — one copy of the geometry that repeats.':
      return trUi('FINDBLOCKS: Select at least one object — one copy of the geometry that repeats.', lang);
    case 'FINDBLOCKS: Select at least one visible object on an unlocked layer.':
      return trUi('FINDBLOCKS: Select at least one visible object on an unlocked layer.', lang);
    case 'FINDBLOCKS: Constraints, associative dimensions, hatches or arrays use some of the selected objects. Select other objects, or remove those links first.':
      return trUi('FINDBLOCKS: Constraints, associative dimensions, hatches or arrays use some of the selected objects. Select other objects, or remove those links first.', lang);
    case 'FINDBLOCKS: No other exact copies found. Copies must have the same size, layer, colour and linetype, and mirrored copies do not count. Select a single copy only, or enter a larger tolerance.':
      return trUi('FINDBLOCKS: No other exact copies found. Copies must have the same size, layer, colour and linetype, and mirrored copies do not count. Select a single copy only, or enter a larger tolerance.', lang);
    case 'FINDBLOCKS: Switch to the Model tab to find repeated geometry.':
      return trUi('FINDBLOCKS: Switch to the Model tab to find repeated geometry.', lang);
    case 'FINDBLOCKS: Exit Trace first, then find repeated geometry.':
      return trUi('FINDBLOCKS: Exit Trace first, then find repeated geometry.', lang);
    case 'FINDBLOCKS: A block name cannot be empty, start with * or contain < > / \\ " : ; ? * | = `. Type another name.':
      return trUi('FINDBLOCKS: A block name cannot be empty, start with * or contain < > / \\ " : ; ? * | = `. Type another name.', lang);
    case 'FINDBLOCKS: Type a positive number, for example 0.001.':
      return trUi('FINDBLOCKS: Type a positive number, for example 0.001.', lang);
    default:
      return null;
  }
}

// RENAME prompts and messages come from the UI catalog in every language. Names are copied unchanged.
const RENAME_KINDS = '(block|layer|text style|dimension style)';
const RENAME_TEMPLATES: ReadonlyArray<readonly [RegExp, (m: RegExpExecArray) => readonly [string, Record<string, string>]]> = [
  [new RegExp(`^RENAME: Old ${RENAME_KINDS} name <(.*)>:$`, 's'), (m) => [`RENAME: Old ${m[1]} name <{name}>:`, { name: m[2] }]],
  [new RegExp(`^RENAME: New name for ${RENAME_KINDS} "(.*)":$`, 's'), (m) => [`RENAME: New name for ${m[1]} "{name}":`, { name: m[2] }]],
  [new RegExp(`^RENAME: Renamed ${RENAME_KINDS} "(.*)" to "(.*)"\\.$`, 's'), (m) => [`RENAME: Renamed ${m[1]} "{from}" to "{to}".`, { from: m[2], to: m[3] }]],
  [new RegExp(`^RENAME: No ${RENAME_KINDS} named "(.*)"\\. Type a name from the list\\.$`, 's'), (m) => [`RENAME: No ${m[1]} named "{name}". Type a name from the list.`, { name: m[2] }]],
  [new RegExp(`^RENAME: "(.*)" keeps its name\\. Choose another ${RENAME_KINDS}\\.$`, 's'), (m) => [`RENAME: "{name}" keeps its name. Choose another ${m[2]}.`, { name: m[1] }]],
  [/^RENAME: The name "(.*)" is already used by "(.*)"\. Type another name\.$/s, (m) => ['RENAME: The name "{name}" is already used by "{existing}". Type another name.', { name: m[1], existing: m[2] }]],
];
const RENAME_LINES: ReadonlySet<string> = new Set([
  'RENAME: Rename [Block/Layer/Text style/Dimension style] <Block>:',
  'RENAME: Type B (Block), L (Layer), T (Text style) or D (Dimension style).',
  'RENAME: The drawing has no named blocks yet.',
  'RENAME: The drawing has no text styles yet.',
  'RENAME: A name cannot be empty, start with * or contain < > / \\ " : ; ? * | , = or `. Type another name.',
  'RENAME: That is the current name. Type a new name, or press Esc.',
  'RENAME: Save or close the Block Editor (BEDIT) first, then rename.',
]);

/** RENAME prompt or history line in `lang`, or null for other lines (and English). */
export function renameText(text: string, lang: AppLanguage): string | null {
  if (lang === 'en' || !text.startsWith('RENAME: ')) return null;
  if (RENAME_LINES.has(text)) return trUi(text, lang);
  for (const [re, build] of RENAME_TEMPLATES) {
    const m = re.exec(text);
    if (m) {
      const [key, values] = build(m);
      return trFmt(key, values, lang);
    }
  }
  return null;
}

export interface CommandChoice {
  readonly label: string;
  readonly labelDa?: string;
  readonly keyword: string;
}

/** Text of an option chip. The PLINE prompt uses it too, so prompt and chip always use the same word. */
export function commandChoiceLabel(opt: CommandChoice, command: string, lang: AppLanguage): string {
  if (lang === 'da' && opt.labelDa) return opt.labelDa;
  return commandOptionLabel(opt.label, command, lang);
}

const PLINE_STEP = /^PLINE (Specify next point|Specify arc endpoint) \[[^\]]*\]( \(Enter to finish\))?:$/;

// The English [Arc/Close/Undo] list shows each key as the first letter. A translated word does not, e.g. Danish
// "Luk" closes with C, and L is the Line toggle (#322). So translated prompts name each key: "Luk (C)".
// The steps after a PLINE Width, Halfwidth or arc choice (tegn-pline-ellipse-01); the value stays as written.
const PLINE_ASKS: ReadonlyArray<readonly [RegExp, string]> = [
  [/^PLINE Specify starting width <(.*)>:$/, 'PLINE Specify starting width <{value}>:'],
  [/^PLINE Specify ending width <(.*)>:$/, 'PLINE Specify ending width <{value}>:'],
  [/^PLINE Specify starting half-width <(.*)>:$/, 'PLINE Specify starting half-width <{value}>:'],
  [/^PLINE Specify ending half-width <(.*)>:$/, 'PLINE Specify ending half-width <{value}>:'],
  [/^PLINE Specify endpoint of arc \(R=(.*)\):$/, 'PLINE Specify endpoint of arc (R={value}):'],
  [/^PLINE Specify endpoint of arc \(angle=(.*)°\):$/, 'PLINE Specify endpoint of arc (angle={value}°):'],
  [/^PLINE Specify radius of arc:$/, 'PLINE Specify radius of arc:'],
  [/^PLINE Specify center point of arc:$/, 'PLINE Specify center point of arc:'],
  [/^PLINE Specify endpoint of arc, or type the included angle:$/, 'PLINE Specify endpoint of arc, or type the included angle:'],
  [/^PLINE Specify included angle:$/, 'PLINE Specify included angle:'],
  [/^PLINE Specify second point on arc:$/, 'PLINE Specify second point on arc:'],
  [/^PLINE Specify end point of arc:$/, 'PLINE Specify end point of arc:'],
];

function polylinePrompt(prompt: string, options: readonly CommandChoice[] | undefined, lang: AppLanguage): string | null {
  for (const [re, key] of PLINE_ASKS) {
    const m = re.exec(prompt);
    if (m) return trFmt(key, { value: m[1] ?? '' }, lang);
  }
  const step = PLINE_STEP.exec(prompt);
  if (!step || !options?.length) return null;
  const choices = options.map((opt) => `${commandChoiceLabel(opt, 'PLINE', lang)} (${opt.keyword})`).join(', ');
  const parts = [tUi(step[1] === 'Specify next point' ? 'pline.prompt.next' : 'pline.prompt.arcEnd', lang), choices];
  if (step[2]) parts.push(tUi('pline.prompt.finish', lang));
  return `PLINE ${parts.join(' · ')}`;
}

const LINE_STEP = /^LINE Specify next point or \[[^\]]*\]:$/;

// LINE names its keys like PLINE (#327): "Luk (C), Fortryd (U)", so the translated word never hides the key to type.
function linePrompt(prompt: string, options: readonly CommandChoice[] | undefined, lang: AppLanguage): string | null {
  if (!LINE_STEP.test(prompt) || !options?.length) return null;
  const choices = options.map((opt) => `${commandChoiceLabel(opt, 'LINE', lang)} (${opt.keyword})`).join(', ');
  return `LINE ${tUi('pline.prompt.next', lang)} · ${choices}`;
}

// The shared verb-first pick step (createVerbFirstPickState) and its running count (#327 punkt 14).
// The engine keeps English; the display rebuilds it from catalog keys, with singular and plural.
const PICK_STEP = /^(\S+): Select (.+) on the canvas \(click, or W\/C window\), then press Enter:$/;
const PICKED_PROMPT = /^(\S+) (\d+) object\(s\) selected — click more or press Enter:$/;
const PICKED_LINE = /^(\S+): (\d+) object\(s\) selected\.$/;
const PICKED_ALL_LINE = /^(\S+): Selected all (\d+) unlocked visible object\(s\)\. Press Enter to continue\.$/;
const PICKED_ALL_ERASE_LINE = /^(\S+): Selected all (\d+) unlocked visible object\(s\)\. Press Enter to erase\.$/;

function pickStepPrompt(prompt: string, lang: AppLanguage): string | null {
  let m = PICK_STEP.exec(prompt);
  if (m) {
    return `${m[1]}: ${trFmt('Select {what} on the canvas (click, or W/C window), then press Enter:',
      { what: trUi(m[2], lang, 'tekstfejl') }, lang, 'tekstfejl')}`;
  }
  m = PICKED_PROMPT.exec(prompt);
  if (m) {
    const n = Number(m[2]);
    return `${m[1]} ${trFmt(n === 1 ? '1 object selected — click more or press Enter:' : '{count} objects selected — click more or press Enter:',
      { count: n }, lang, 'tekstfejl')}`;
  }
  return null;
}

function pickStepHistoryLine(line: string, lang: AppLanguage): string | null {
  let m = PICKED_LINE.exec(line);
  if (m) {
    const n = Number(m[2]);
    return `${m[1]}: ${trFmt(n === 1 ? '1 object selected.' : '{count} objects selected.', { count: n }, lang, 'tekstfejl')}`;
  }
  m = PICKED_ALL_LINE.exec(line);
  if (m) {
    const n = Number(m[2]);
    return `${m[1]}: ${trFmt(n === 1 ? 'Selected the 1 unlocked visible object. Press Enter to continue.' : 'Selected all {count} unlocked visible objects. Press Enter to continue.',
      { count: n }, lang, 'tekstfejl')}`;
  }
  m = PICKED_ALL_ERASE_LINE.exec(line);
  if (m) {
    const n = Number(m[2]);
    return `${m[1]}: ${trFmt(n === 1 ? 'Selected the 1 unlocked visible object. Press Enter to erase.' : 'Selected all {count} unlocked visible objects. Press Enter to erase.',
      { count: n }, lang, 'tekstfejl')}`;
  }
  // REDO logs only the command word; say what it did (#327 punkt 15). UNDO without a label gets the same.
  if (line === 'REDO') return `REDO: ${trUi('Redid the last undone change.', lang, 'tekstfejl')}`;
  if (line === 'UNDO') return `UNDO: ${trUi('Undid the last change.', lang, 'tekstfejl')}`;
  return null;
}

type PromptState = { mode?: string; prompt: string; promptDa?: string; name?: string; options?: readonly CommandChoice[] };

/**
 * The prompt of the active command step in the UI language. The texts written for Danish, Turkish and Chinese
 * come first; a prompt they leave in English uses its `prompt.*` catalog key, which every language has (F9).
 */
export function commandPrompt(state: PromptState, lang: AppLanguage): string {
  if (state.name === 'PLACEBLOCK') {
    if (state.mode === 'NORTH_BASE' || state.mode === 'NORTH_DIRECTION') {
      return trUi('Click the base, then the north direction.', lang, 'site');
    }
    const bar = /^PLACEBLOCK "SCALEBAR 1:([^"]+)" .*rot ([^°]+)°/.exec(state.prompt);
    if (bar) return trUi('Scale bar', lang) + ' 1:' + bar[1] + ' · ' + bar[2] + '° · R +90° · Esc / Enter';
  }
  const command = state.name ?? state.prompt.split(/[ :]/)[0];
  if (command === 'DIMLUNIT') return state.prompt.replace(/Decimal|Engineering|Architectural|Fractional/g, word => trUi(word, lang));
  const buttons = (list: string) => promptOptionList(list, state.options, command, lang);
  const shown = builtInPrompt(state, lang);
  if (shown === state.prompt) return catalogPrompt(state.prompt, lang, buttons) ?? shown;
  // An older translation copies the English [option list]; it shows the button words too (oversaet-prompter-rest).
  return lang === 'en' || !state.options?.length ? shown
    : shown.replace(/\[[^\][]*\]/g, (list) => (state.prompt.includes(list) ? buttons(list) : list));
}

/**
 * An [option list] of a translated prompt with the words on the option buttons (oversaet-prompter-rest). A choice
 * whose button word differs from the English one gets the key to type, as in LINE and PLINE: "[Odległość (D)]".
 * A choice without a button stays as written.
 */
export function promptOptionList(list: string, options: readonly CommandChoice[] | undefined, command: string, lang: AppLanguage): string {
  if (!options?.length) return list;
  const same = (a: string, b: string) => a.toUpperCase() === b.toUpperCase();
  const starts = (a: string, b: string) => b.length >= 3 && a.toUpperCase().startsWith(b.toUpperCase());
  const choice = (item: string) => options.find((o) => same(o.label, item)) ?? options.find((o) => same(o.keyword, item))
    ?? options.find((o) => starts(o.label, item) || starts(item, o.label));
  // A default in <angle brackets> is what Enter chooses, so it shows the button word alone.
  if (!/^\[.*\]$/s.test(list)) {
    const opt = choice(list);
    const label = opt && commandChoiceLabel(opt, command, lang);
    return opt && label !== opt.label ? label! : list;
  }
  return `[${list.slice(1, -1).split('/').map((item) => {
    const opt = choice(item);
    if (!opt) return item;
    const label = commandChoiceLabel(opt, command, lang);
    // A button still in English, or a word that already names its key, e.g. "Drej +90° (R)".
    if (label === opt.label) return item;
    if (same(label, item) || label.includes('(')) return label;
    return `${label} (${opt.keyword})`;
  }).join('/')}]`;
}

function builtInPrompt({ prompt, promptDa, name, options }: PromptState, lang: AppLanguage): string {
  if (lang === 'en') return prompt;
  // Clipping, DOGBONE and layer commands write their prompts with historyLine (cmd.history catalog).
  if (/^(?:DOGBONE|LAYMRG|LAYDEL|LAYMCUR|LAYFRZ|LAYOFF|LAYLCK|LAYULK|LAYISO): /.test(prompt) || prompt.startsWith('XCLIP') || prompt.startsWith('IMAGECLIP')) {
    const merge = commandFileHistoryLine(prompt, lang);
    if (merge !== null) return merge;
  }
  const roomTag = roomTagText(prompt, lang);
  if (roomTag) return roomTag;
  const pdfClip = pdfClipText(prompt, lang);
  if (pdfClip !== null) return pdfClip;
  const pline = polylinePrompt(prompt, options, lang);
  if (pline) return pline;
  const line = linePrompt(prompt, options, lang);
  if (line) return line;
  if (lang === 'da' && promptDa) return promptDa;
  if (prompt === 'PLINE Specify start point:') return `PLINE ${trUi('Specify start point:', lang, 'tekstfejl')}`;
  if (name === 'SMARTDIM') {
    const smart = smartDimPrompt(prompt, lang);
    if (smart !== null) return smart;
  }
  const isoLink = isoLinkDisplayText(prompt, lang);
  if (isoLink) return isoLink;
  if (lang === 'da' && prompt === 'BOUNDARY Pick internal point inside any enclosed region of lines/arcs/polylines:') {
    return 'BOUNDARY Klik inde i et lukket område af linjer, buer eller polylinjer:';
  }
  if (lang === 'da' && prompt.startsWith('PLACEBLOCK')) return prompt
    .replace(/^PLACEBLOCK (".*") \((?:(\d+) placed · )?scale (.+), rot (.+°)\) — Click to place · R rotate 90° · F flip · Esc\/Enter done:$/,
      (_, name, count, scale, angle) => `PLACEBLOCK ${name} (${count ? `${count} placeret · ` : ''}skala ${scale}, vinkel ${angle}) — Klik for at placere · R drejer 90° · F spejler · Esc/Enter afslutter:`)
    .replace(/^PLACEBLOCK: Enter rotation angle in degrees </, 'PLACEBLOCK: Angiv drejevinkel i grader <')
    .replace(/^PLACEBLOCK: Enter uniform scale factor </, 'PLACEBLOCK: Angiv fælles skalafaktor <');
  const plan = floorPlanText(prompt, lang, FLOOR_PLAN_PROMPTS, 'prompt');
  if (plan) return plan;
  const findBlocks = findBlocksText(prompt, lang);
  if (findBlocks) return findBlocks;
  const renamed = renameText(prompt, lang);
  if (renamed) return renamed;
  const placement = placementPromptText(prompt, lang);
  if (placement) return placement;
  const live = liveCommandText(prompt, lang, 'prompt');
  if (live) return live;
  // These pick instructions include the command prefix in the translation key.
  if (prompt.startsWith('ARRAY: ') || prompt.startsWith('ARRAYPATH: ')) return trUi(prompt, lang);
  if (lang === 'da' && prompt.startsWith('ARRAY')) {
    if (prompt === 'ARRAY Select objects (click to pick, Enter when done):') return 'ARRAY Vælg objekter med klik. Afslut med Enter.';
    if (prompt === 'ARRAYEDIT: Click any object of an array made with Array:') return 'ARRAYEDIT: Klik på et objekt i mønstret.';
    return prompt
      .replace(/^ARRAY \((\d+) selected\) Click more objects or press Enter to continue:$/, 'ARRAY ($1 valgt) Vælg flere eller tryk Enter.')
      .replace(/^ARRAY (\d+) object\(s\) selected — click more or press Enter:$/, 'ARRAY ($1 valgt) Vælg flere eller tryk Enter.');
  }
  const pick = pickStepPrompt(prompt, lang);
  if (pick) return pick;
  const start = prompt.indexOf(' ') + 1;
  // The first HATCH step has its own prompt.* key (catalogPrompt); other variants only translate the instruction.
  if (prompt.startsWith('HATCH Pick internal point (') && !promptTemplate(prompt)) {
    return prompt.replace('Pick internal point', trUi('Pick internal point', lang));
  }
  const translated = trUi(prompt.slice(start), lang);
  if (translated !== prompt.slice(start) || lang !== 'da') return prompt.slice(0, start) + translated;
  const instruction = instructions.get(prompt.slice(start));
  if (instruction) return prompt.slice(0, start) + instruction;
  const picked = /^(\d+) object\(s\) selected — click more or press Enter:$/.exec(prompt.slice(start));
  const more = /^\((\d+) selected\) Click more objects or press Enter to continue:$/.exec(prompt.slice(start));
  if (more) return `${prompt.slice(0, start)}(${more[1]} valgt) Klik på flere objekter, eller tryk Enter for at fortsætte:`;
  if (picked) return `${prompt.slice(0, start)}${picked[1]} ${picked[1] === '1' ? 'objekt' : 'objekter'} valgt — klik på flere, eller tryk Enter:`;
  // Box selection in a select step (drag a window or crossing box).
  const box = /^\((Window|Crossing)\) Specify opposite corner:$/.exec(prompt.slice(start));
  if (box) return `${prompt.slice(0, start)}(${box[1] === 'Window' ? 'Vindue' : 'Krydsvalg'}) Angiv modsat hjørne:`;
  const newLength = /^\(Ref=([^)]+)\) Enter new length:$/.exec(prompt.slice(start));
  if (newLength) return `${prompt.slice(0, start)}(Ref=${newLength[1]}) Angiv ny længde:`;
  if (prompt.startsWith('TEXT ')) return prompt
    .replace('Specify start point', 'Angiv startpunkt')
    .replace('Specify center point', 'Angiv centrum')
    .replace('(Height=', '(Højde=')
    .replace(' or [Height', ' eller [Height');
  if (!prompt.startsWith('OFFSET ')) return prompt;
  return prompt
    .replace(/^OFFSET Specify distance <([^>]+)> or click object/, 'OFFSET Angiv afstand <$1> eller klik på objektet')
    .replace(/^OFFSET \(Dist=([^)]+)\) (Select object or enter distance|Select object to offset|Select next object to offset or type new distance) ·/, 'OFFSET ($1) Vælg objekt eller angiv afstand ·')
    .replace(/^OFFSET Specify distance <([^>]+)> ·/, 'OFFSET Angiv afstand <$1> ·')
    .replace('Layer: Current', 'Lag: Aktivt lag')
    .replace('Layer: Source', 'Lag: Kildelag')
    .replace(/^OFFSET Specify offset distance <([^>]+)> or click object to offset:$/, 'OFFSET Angiv afstand <$1> eller klik på objektet:')
    .replace(/^OFFSET \(Dist=([^)]+)\) Click side to offset:$/, 'OFFSET ($1) Klik på den ønskede side:')
    .replace(/^OFFSET \(Dist=([^)]+)\) Select object to offset:$/, 'OFFSET ($1) Vælg objekt:')
    .replace(/^OFFSET \(Dist=([^)]+)\) Select next object to offset or type new distance:$/, 'OFFSET ($1) Vælg næste objekt eller angiv en ny afstand:');
}

const messages = new Map([
  ['MVIEW: This drawing has no sheets yet — opened Sheets & Viewports so you can add one first.', 'MVIEW: Tegningen har ingen ark. Tilføj først et ark i den åbne dialog Ark og visningsvinduer.'],
  ['MVIEW: The sheet no longer exists.', 'MVIEW: Arket findes ikke længere.'],
  ['MVIEW: That rectangle is smaller than 5 mm — click the first corner again.', 'MVIEW: Begge sider skal være mindst 5 mm. Klik på det første hjørne igen.'],
  ['MVIEW: Opened Sheets & Viewports.', 'MVIEW: Åbnede Ark og visningsvinduer.'],
  ['MVIEW: Frame overlaps the title block. Undo or edit its position in Sheets.', 'MVIEW: Rammen overlapper tegningshovedet. Fortryd eller ret placeringen under Ark.'],
  ['MVIEW: Frames overlap. Undo or edit their positions in Sheets.', 'MVIEW: Rammerne overlapper. Fortryd eller ret placeringen under Ark.'],
  ['MVIEW: Placement ended on tab selection. Existing viewports are unchanged.', 'MVIEW: Placering afsluttet ved valg af fane. Eksisterende visningsvinduer er uændrede.'],
  ['MVIEW: No viewports to arrange yet — click two corners on the sheet first.', 'MVIEW: Der er ingen visningsvinduer at arrangere. Klik først på to hjørner på arket.'],
  ['MVIEW: All viewports are locked — unlock one in Sheets › Viewports to arrange it.', 'MVIEW: Alle visningsvinduer er låst. Lås et op under Ark og visningsvinduer for at arrangere det.'],
  ['MVIEW: All viewports on this sheet are locked — unlock one to arrange it.', 'MVIEW: Alle visningsvinduer på arket er låst. Lås et op for at arrangere det.'],
  ['MVIEW: No room to arrange around the locked viewports — unlock or move them first.', 'MVIEW: Der er ikke plads omkring de låste visningsvinduer. Lås dem op eller flyt dem først.'],
  ['MVIEW: Click on the sheet, type x,y in sheet mm, a scale (FIT, 50 = 1:50, or 5:1 to enlarge), ARRANGE or DONE.', 'MVIEW: Klik på arket, eller skriv x,y i mm på arket, en målestok (FIT, 50 = 1:50 eller 5:1 for at forstørre), ARRANGE eller DONE.'],
  ['MVIEW cancelled — no viewport placed, back to Model Space.', 'MVIEW afbrudt. Intet visningsvindue placeret. Tilbage i modelrum.'],
  ['MVIEW cancelled — no viewport placed, back to the previous sheet.', 'MVIEW afbrudt. Intet visningsvindue placeret. Tilbage på det forrige ark.'],
  ['ETRANSMIT: Opened Package & Export (eTransmit ZIP).', 'ETRANSMIT · Pak og eksportér åbnet (eTransmit ZIP).'],
  ['TEMPLATE: Opened Package & Export (drawing template).', 'TEMPLATE · Pak og eksportér åbnet (tegningsskabelon).'],
  ['SAVEGIT: Opened Package & Export (stable .f2d for version control).', 'SAVEGIT · Pak og eksportér åbnet (stabil .f2d til versionsstyring).'],
  ['DWGOUTMODERN: Opened Package & Export (DWG + DXF exchange).', 'DWGOUTMODERN · Pak og eksportér åbnet (DWG + DXF-udveksling).'],
  ['Properties Inspector opened.', 'Egenskaber åbnet.'],
  ['Layer Properties Manager opened.', 'Lagstyring åbnet.'],
  ['PLACEBLOCK: Cancelled.', 'PLACEBLOCK · Placering annulleret.'],
  ['PLACEBLOCK: Kept current rotation.', 'PLACEBLOCK · Vinklen er uændret.'],
  ['PLACEBLOCK: Kept current scale.', 'PLACEBLOCK · Skalaen er uændret.'],
  ['PLACEBLOCK: Switch to Model Space before placing blocks or symbols.', 'PLACEBLOCK · Skift til modelrum for at placere blokke eller symboler.'],
  ['PLACEBLOCK: Skipped — OSNAP pulled this click onto an identical symbol already there. Zoom in, or press F3 to turn OSNAP off.',
    'PLACEBLOCK · OSNAP ramte et identisk symbol. Intet placeret. Zoom ind, eller slå OSNAP fra med F3.'],
  ['PLACEBLOCK: Click on the canvas or type x,y. R = rotate 90°, F = flip, A = angle, S = scale, Enter/Esc = done.',
    'PLACEBLOCK · Klik på lærredet, eller skriv x,y. R drejer 90°, F spejler, A vælger vinkel, S vælger skala og Enter/Esc afslutter.'],
  ['DWGCOMPARE: Opened DWG Compare.', 'DWGCOMPARE: DWG-sammenligning åbnet.'],
  ['DWGCOMPARE: Cleared comparison overlay.', 'DWGCOMPARE: Sammenligningen er fjernet fra tegningen.'],
  ['DWGCOMPARE: Exported the list of changes as CSV.', 'DWGCOMPARE: Listen over ændringer er eksporteret som CSV.'],
  ['DWGCOMPARE: Copy was not applied. Run Compare again to refresh the result.', 'DWGCOMPARE: Kopien blev ikke udført. Kør Sammenlign igen for at opdatere resultatet.'],
  ['DWGCOMPARE: Move matching incomplete. Run Compare again with fewer objects.', 'DWGCOMPARE: Søgningen efter flyttede objekter blev ikke færdig. Kør Sammenlign igen med færre objekter.'],
  ['LIST: No object here. Drag a box or type W for two corners.', 'LIST: Intet objekt her. Træk en ramme eller skriv W for at vælge to hjørner.'],
  ['LIST: Select at least one object. Esc cancels.', 'LIST: Vælg mindst ét objekt. Esc afbryder.'],
  ['ARRAY: Cancelled (select at least 1 object).', 'ARRAY: Annulleret (vælg mindst 1 objekt).'],
  ['ARRAY: No object at click point. Click object or press Enter when done.', 'ARRAY: Intet objekt her. Klik på et objekt eller afslut med Enter.'],
  ['ARRAY: Object is on a locked layer.', 'ARRAY: Objektet ligger på et låst lag.'],
  ['ARRAYEDIT: Click a member of the array — it opens in the Array dialog for editing.', 'ARRAYEDIT: Klik på et objekt i mønstret for at redigere det.'],
  ['ARRAYEDIT: Edit rows, columns, spacing or count in the Array dialog, then click Update Array.', 'ARRAYEDIT: Ret rækker, kolonner, afstand eller antal, og klik på Opdatér mønster.'],
  ['ARRAYEDIT: That object is not part of an array made with Array — click an array member.', 'ARRAYEDIT: Objektet er ikke en del af et mønster. Klik på et objekt i et mønster.'],
  ['ARRAYEDIT: The array no longer exists.', 'ARRAYEDIT: Mønstret findes ikke længere.'],
  ['ROTATE: Type the reference angle in degrees and press Enter.', 'ROTATE: Indtast referencevinklen i grader og tryk Enter.'],
  ['ROTATE: Copy mode active (originals will be preserved).', 'ROTATE: Kopi er slået til (originalerne bevares).'],
  ['SCALE: Copy mode active (originals will be preserved).', 'SCALE: Kopi er slået til (originalerne bevares).'],
  ['SCALE: Pick a point away from the base point.', 'SCALE: Vælg et punkt væk fra basispunktet.'],
  ['ROTATE: Pick the first reference point, or type the reference angle in degrees.', 'ROTATE: Vælg første referencepunkt, eller skriv referencevinklen i grader.'],
  ['ROTATE: Pick the second reference point, or type the reference angle in degrees.', 'ROTATE: Vælg andet referencepunkt, eller skriv referencevinklen i grader.'],
  ['ROTATE: Pick a different second point to define a direction.', 'ROTATE: Vælg et andet punkt som andet referencepunkt, så det giver en retning.'],
  ['ROTATE: Pick a direction away from the base point.', 'ROTATE: Vælg en retning væk fra basispunktet.'],
  ['ROTATE: Pick the base point. Esc cancels.', 'ROTATE: Vælg basispunktet. Esc afbryder.'],
  ['ROTATE: Click a direction or enter the new absolute angle. Esc cancels.', 'ROTATE: Klik en retning, eller skriv den nye absolutte vinkel. Esc afbryder.'],
  ['ROTATE: Click a direction or enter a relative angle. Esc cancels.', 'ROTATE: Klik en retning, eller skriv en relativ vinkel. Esc afbryder.'],
  ['Nothing to undo.', 'Intet at fortryde.'],
  ['Nothing to redo.', 'Intet at gentage.'],
  ['POLYGON: Enter a whole number of sides from 3 to 128.', 'POLYGON: Angiv antal sider som et helt tal fra 3 til 128.'],
  ['POLYGON: Specify an endpoint of the edge.', 'POLYGON: Angiv et endepunkt på kanten.'],
  ['POLYGON: Specify a positive radius or a point.', 'POLYGON: Angiv en positiv radius eller et punkt.'],
  ['POLYGON: Click the center, enter coordinates or choose Edge [E].', 'POLYGON: Klik på centrum, angiv koordinater eller vælg kant [E].'],
  ['PLINE: Place at least 3 points to close the polyline.', 'PLINE: Sæt mindst 3 punkter for at lukke polylinjen.'],
  ['PLINE: Click a point or enter coordinates, e.g. 10,20.', 'PLINE: Klik på et punkt eller skriv koordinater, fx 10,20.'],
  ['PLINE: Line mode is already on. Type C to close.', 'PLINE: Linjetilstand er allerede valgt. Skriv C for at lukke.'],
  ['PLINE: Line mode is already on. Click the next point.', 'PLINE: Linjetilstand er allerede valgt. Klik på næste punkt.'],
  ['PLINE: Arc mode is already on. Type L for lines or C to close.', 'PLINE: Buetilstand er allerede valgt. Skriv L for linjer eller C for at lukke.'],
  ['PLINE: Arc mode is already on. Type L for lines.', 'PLINE: Buetilstand er allerede valgt. Skriv L for linjer.'],
  ['PLINE: Zero-length segment ignored — specify a distinct next point.', 'PLINE: Linjestykke med længden 0 ignoreret. Angiv et andet næste punkt.'],
  ['SPLINE: Fit point ignored — it is the same as the previous point.', 'SPLINE: Punktet er ignoreret, fordi det er det samme som det forrige.'],
  ['XLINE: Pick a through point away from the first point.', 'XLINE: Vælg et gennemløbspunkt et andet sted end det første punkt.'],
  ['RAY: Pick a through point away from the start point.', 'RAY: Vælg et gennemløbspunkt et andet sted end startpunktet.'],
  ['All polyline segments already undone.', 'Alle polylinjens segmenter er allerede fortrudt.'],
  ['POLYGON: Edge length must be > 0.', 'POLYGON: Kantens længde skal være større end 0.'],
  ['Radius must be > 0.', 'Radius skal være større end 0.'],
  ['*Cancel*', '*Annulleret*'],
  ['Zoomed to window.', 'Zoomet til vindue.'],
  ['Zoomed to Extents.', 'Zoomet til tegningens udstrækning.'],
  ['Zoomed to drawing extents.', 'Zoomet til tegningens udstrækning.'],
  ['M2P: Mid Between 2 Points — pick or type two points.', 'M2P: Vælg eller indtast to punkter for at finde midtpunktet.'],
  ['FROM: Pick base point, then enter relative offset @dx,dy.', 'FROM: Vælg basispunkt og angiv forskydningen @dx,dy.'],
  ['TRIM: Trimmed object.', 'TRIM: Objekt beskåret.'],
  ['TRIM: Object is on a locked layer.', 'TRIM: Objektet ligger på et låst lag.'],
  ['TRIM: No cutting intersections found on clicked entity.', 'TRIM: Det valgte objekt har ingen skæringspunkter at beskære ved.'],
  ['Settings: Preview / Experimental Features ENABLED.', 'Indstillinger: Eksperimentelle funktioner er slået til.'],
  ['Settings: Preview / Experimental Features DISABLED.', 'Indstillinger: Eksperimentelle funktioner er slået fra.'],
]);

const COMPILE_ENABLE_AI = typeof __FREE2DCAD_ENABLE_AI__ !== 'undefined' ? __FREE2DCAD_ENABLE_AI__ : true;

// History lines every language takes from the UI catalog (#217 B2/B3). Only exact application messages match;
// user input, layer names and file names are copied unchanged into the {placeholders}.
const CATALOG_HISTORY_LINES: ReadonlySet<string> = new Set([
  // Quick Bar (hurtigbaand-03): View → Quick Bar, its ⋯ menu and Clear history.
  'Quick Bar shown below the Ribbon. Hide it with the arrow at its right end or in View → Quick Bar.',
  'Quick Bar hidden. Show it again in View → Quick Bar.',
  'QUICKBAR: The Quick Bar is a Preview feature. Turn on Settings → Show Preview / Experimental Features first.',
  'Quick Bar: Suggested next is shown.',
  'Quick Bar: Suggested next is off. Turn it on again in the Quick Bar’s ⋯ menu or in Settings.',
  'Quick Bar: history cleared on this computer.',
  'COPYCLIP: No objects selected.',
  'STRETCH: Crossing window — specify first corner.',
  'STRETCH: Specify base point (click or type x,y · Esc to cancel).',
  'COPYCLIP: Block fields have unique names. Use Add Field to create another field.',
  'CUTCLIP: No unlocked objects selected.',
  'BOLTHOLES: Select at least one circle.',
  'PASTE: Switch to Model Space to paste geometry.',
  'TRACE mode active: base drawing is protected (read-only). Exit Trace to cut base geometry.',
  'Zoomed to window.',
  'FINGERBOX: Opened the finger-joint box generator — enter the size, material and kerf, then Place on Canvas.',
  'Zoomed All.',
  'Zoomed to drawing extents.',
  'ZOOM WINDOW: Specify first corner of window.',
  'ZOOM: The window is too small — pick the opposite corner further away (or press F3 if OSNAP pulled both corners to the same point).',
  // ZOOM Object / Previous and the steady-zoom limit far from 0,0 (zoom-meget-smaa-dele-01).
  'Zoomed to the selected objects.',
  'ZOOM: Select at least one object. Esc cancels.',
  'ZOOM: The selected objects have no extents to zoom to.',
  'Zoomed to the previous view.',
  'ZOOM: No previous view.',
  'ZOOM: Zoomed as close as the coordinates allow this far from 0,0. To zoom further, move the drawing nearer to 0,0.',
  'LINE: Zero-length segment ignored — specify a distinct next point.',
  'ARRAYPATH: No curve at that point — click a line, polyline, arc, circle or spline.',
  'ARRAYPATH: Select source object(s) and a valid path curve.',
  'ARRAYEDIT: The array no longer exists.',
  // Paste with nothing in Desk2D's own clipboard (externalPaste.ts).
  'Desk2D can’t paste what was copied in another program. Save it as DXF there, then open the file here.',
  'Nothing to paste. Select objects and press Ctrl+C first. From another program: save as DXF there, then open the file here.',
  'Nothing copied in Desk2D. Select objects and press Ctrl+C first. From another program: save as DXF there, then open the file here.',
  'The DXF text on the clipboard has no objects Desk2D can paste. Save it as a .dxf file, then open the file here.',
  'The SVG text on the clipboard has no shapes Desk2D can paste. Save it as an .svg file, then import the file here.',
  'Could not paste here. See the command history.',
  'UNDO Group is disabled while UNDO Control is NONE.',
  'UNDO Group started.',
  'UNDO Group ended.',
  'UNDO End: No active UNDO group to end.',
  'UNDO Mark is disabled while UNDO Control is NONE.',
  'UNDO Mark placed.',
  'UNDO Back: Already at mark.',
  // JOIN and the edit commands next to it (#290). The command name stays.
  'JOIN: No touching endpoints found among selected objects.',
  'No touching endpoints found among selected objects.',
  'EXPLODE: Selected object(s) cannot be exploded further.',
  'EXPLODE: Arc text cannot be exploded. Use Text to Lines (TXTEXP) to turn it into lines.',
  'UNGROUP: Selected objects are not in a group.',
  // GROUP names (gruppe-navn-01).
  'GROUP: To give it a name, type it in Properties, or type GROUP and the name.',
  'GROUP: The selected objects are already a group. To name it, type GROUP and the name, or use Properties.',
  'GROUP: A group name can have at most 255 characters. Nothing was changed.',
  'GROUP: Type a name for the group. Nothing was changed.',
  'UNISOLATEOBJECTS: All hidden objects restored.',
  'DRAWORDER: Select objects first.',
  'DRAWORDER: Brought selected object(s) to front.',
  'DRAWORDER: Sent selected object(s) to back.',
  'ERASE: Erasing objects on a layout sheet is not supported yet — edit the drawing in the Model tab.',
  'TRACE mode active: base drawing is protected (read-only). Exit Trace to undo base-model edits.',
  'TRACE mode active: base drawing is protected (read-only). Exit Trace to redo base-model edits.',
  // PURGE typed on the command line: its outcome bar shows the same catalog text as the Purge panel.
  'No unused layers or blocks found.',
  'FILLET: The corner is already sharp — nothing changed.',
  'FILLET: The lines are parallel — there is no corner to make sharp.',
  'FILLET: The line and arc already meet — nothing changed.',
  'FILLET: The arcs already meet — nothing changed.',
  'FILLET: Radius 0 cannot make a sharp corner on a circle — set a radius greater than 0.',
  // Only AI builds show this welcome line. Browser builds must not ship its AI Chat text (verify-release-frontend).
  ...(COMPILE_ENABLE_AI
    ? ['Drop .DWG / .DXF / .PDF / .AI / .SVG / .F2D / .DWT / Images, type any CAD command or (LISP), open AI Chat (AICHAT), or press F1 for searchable Help.']
    : []),
  'Drop .DWG / .DXF / .PDF / .AI / .SVG / .F2D / .DWT / Images, type any CAD command, press F1 for Help, or open Settings (OPTIONS) to toggle Preview Features.',
]);

const CATALOG_HISTORY_TEMPLATES: ReadonlyArray<readonly [RegExp, string | ((m: RegExpExecArray) => string), readonly string[]]> = [
  // Download from Laser Clean and the other studios. The file name stays as written.
  [/^Exported (".+")\.$/s, 'Exported {file}.', ['file']],
  [/^Invalid input (".*") for (-?[A-Z][A-Z0-9_]*)\.$/s, 'Invalid input {input} for {cmd}.', ['input', 'cmd']],
  [/^Zoomed by (\d*\.?\d+)x\.$/, 'Zoomed by {factor}x.', ['factor']],
  [/^(Desk2D v\S+) (— Strictly 2D CAD Studio: .+)$/, (m) => `{version} ${m[2]}`, ['version']],
  [/^NEW: Opened blank (\w+) drawing (".+" \([^)]+\))\.$/, 'NEW: Opened blank {format} drawing {file}.', ['format', 'file']],
  [/^Already open: (".+")\. Switched to its tab\.$/s, 'Already open: {file}. Switched to its tab.', ['file']],
  // fortryd-graense (skabelon-indgange-01): the oldest Undo steps of a drawing are dropped.
  [/^UNDO: Desk2D keeps the last (\d+) steps of this drawing\. Older steps are removed as you work; the drawing itself does not change\.$/,
    'UNDO: Desk2D keeps the last {count} steps of this drawing. Older steps are removed as you work; the drawing itself does not change.', ['count']],
  [/^Nothing more to undo: only the last (\d+) steps of this drawing are kept\. Older steps were removed\.$/,
    'Nothing more to undo: only the last {count} steps of this drawing are kept. Older steps were removed.', ['count']],
  // gem-alle (skabelon-indgange-01): Save All names its files and the ones copied unchanged.
  [/^SAVEALL: Files: (.+)\.$/s, 'SAVEALL: Files: {files}.', ['files']],
  [/^SAVEALL: Unchanged, copied as opened: (.+)\.$/s, 'SAVEALL: Unchanged, copied as opened: {files}.', ['files']],
  [/^ARRAY \(Rectangular\): Created (\d+) associative copies \((\d+)×(\d+)\)\. Edit live with ARRAYEDIT \(AE\)\.$/,
    'ARRAY (Rectangular): Created {count} associative copies ({rows}×{cols}). Edit live with ARRAYEDIT (AE).', ['count', 'rows', 'cols']],
  [/^ARRAY \(Polar\): Created (\d+) associative copies \((\d+) total items over (-?\d+(?:\.\d+)?)°\)\. Edit live with ARRAYEDIT \(AE\)\.$/,
    'ARRAY (Polar): Created {count} associative copies ({items} total items over {angle}°). Edit live with ARRAYEDIT (AE).', ['count', 'items', 'angle']],
  [/^ARRAYPATH: Created (\d+) associative copies along ([A-Z]+)\.$/, 'ARRAYPATH: Created {count} associative copies along {type}.', ['count', 'type']],
  [/^ARRAY: Polar center set to \((-?\d+(?:\.\d+)?), (-?\d+(?:\.\d+)?)\)\.$/, 'ARRAY: Polar center set to ({x}, {y}).', ['x', 'y']],
  [/^ARRAYPATH: Selected ([A-Z]+) on layer (.+) as path curve\.$/s, 'ARRAYPATH: Selected {type} on layer {layer} as path curve.', ['type', 'layer']],
  [/^ARRAYEDIT: Updated the array \((\d+) items\)\.$/, 'ARRAYEDIT: Updated the array ({count} items).', ['count']],
  // UNDO command results (#284). The command name, its options and keywords (ALL/ONE/NONE, ON/OFF) stay.
  [/^UNDO: Expected positive integer step count, got (".*")\.$/s, 'UNDO: Expected positive integer step count, got {input}.', ['input']],
  // tekstfejl-samlekort-2: 1 operation / 2 operations; older "operation(s)" lines still match.
  [/^UNDO: Reverted (\d+) operations?(?:\(s\))?\.$/,
    (m) => (m[1] === '1' ? 'UNDO: Reverted 1 operation.' : 'UNDO: Reverted {count} operations.'), ['count']],
  [/^UNDO Back: Reverted (\d+) operations?(?:\(s\))? to mark\.$/,
    (m) => (m[1] === '1' ? 'UNDO Back: Reverted 1 operation to mark.' : 'UNDO Back: Reverted {count} operations to mark.'), ['count']],
  [/^UNDO Back: Reverted (\d+) operations?(?:\(s\))? \(no mark set — reverted to start of history\)\.$/,
    (m) => (m[1] === '1' ? 'UNDO Back: Reverted 1 operation (no mark set — reverted to start of history).'
      : 'UNDO Back: Reverted {count} operations (no mark set — reverted to start of history).'), ['count']],
  [/^UNDO Control: Unrecognized mode (".*")\. Use ALL, ONE, or NONE\.$/s, 'UNDO Control: Unrecognized mode {input}. Use ALL, ONE, or NONE.', ['input']],
  [/^UNDO Control set to (\S+)\.$/, 'UNDO Control set to {mode}.', ['mode']],
  [/^UNDO Auto: Unrecognized mode (".*")\. Use ON or OFF\.$/s, 'UNDO Auto: Unrecognized mode {input}. Use ON or OFF.', ['input']],
  [/^UNDO Auto set to (\S+)\.$/, 'UNDO Auto set to {mode}.', ['mode']],
  [/^UNDO: Unrecognized option (".*")\.$/s, 'UNDO: Unrecognized option {input}.', ['input']],
  // The file name stays as written; paper size, orientation and actual scale come from the plotted sheet.
  [/^Plotted Vector PDF (".+") \((\S+) (portrait|landscape)\)\.$/s, (m) => `Plotted Vector PDF {file} ({paper} ${m[3]}).`, ['file', 'paper']],
  [/^Plotted Vector PDF (".+") \((\S+) (portrait|landscape), ([^)]+)\)\.$/s, (m) => `Plotted Vector PDF {file} ({paper} ${m[3]}, {scale}).`, ['file', 'paper', '', 'scale']],
  // JOIN and edit command results (#290). The English "object(s)" lines get a singular and a plural key.
  // Since #297 the English JOIN line itself says "1 polyline" / "2 polylines"; older "polyline(s)" lines still match.
  [/^JOIN: Merged (\d+) objects into (\d+) polyline(?:s|\(s\))?\.$/,
    (m) => (m[2] === '1' ? 'JOIN: Merged {count} objects into 1 polyline.' : 'JOIN: Merged {count} objects into {polylines} polylines.'),
    ['count', 'polylines']],
  [/^JOIN: Merged (\d+) objects into (\d+) (lines?|arcs?|objects?)\.$/,
    (m) => {
      const kind = m[3].replace(/s$/, '');
      return m[2] === '1' ? `JOIN: Merged {count} objects into 1 ${kind}.` : `JOIN: Merged {count} objects into {out} ${kind}s.`;
    },
    ['count', 'out']],
  [/^Merged (\d+) objects into (\d+) polyline(?:s|\(s\))?(?: \((\d+) had a gap\))?\.$/,
    (m) => `Merged {count} objects into ${m[2] === '1' ? '1 polyline' : '{polylines} polylines'}${m[3] ? ' ({gaps} had a gap)' : ''}.`,
    ['count', 'polylines', 'gaps']],
  [/^Merged (\d+) objects into (\d+) (lines?|arcs?|objects?)(?: \((\d+) had a gap\))?\.$/,
    (m) => {
      const kind = m[3].replace(/s$/, '');
      return `Merged {count} objects into ${m[2] === '1' ? `1 ${kind}` : `{out} ${kind}s`}${m[4] ? ' ({gaps} had a gap)' : ''}.`;
    },
    ['count', 'out', '', 'gaps']],
  // friktion-smartdim-join-01: JOIN nearest gap measurement and one-shot tolerance repair (with honest unjoined counts).
  [/^(JOIN: )?No touching endpoints found \(nearest gap: ([0-9.]+) (\S+)\)\.$/,
    (m) => `${m[1] ? 'JOIN: ' : ''}No touching endpoints found (nearest gap: {gap} {unit}).`,
    ['', 'gap', 'unit']],
  [/^JOIN: Joined (\d+) objects into (\d+) polylines? using ([0-9.]+) (\S+) gap tolerance\.$/,
    (m) => `JOIN: Joined {count} objects into ${m[2] === '1' ? '1 polyline' : '{polylines} polylines'} using {tol} {unit} gap tolerance.`,
    ['count', 'polylines', 'tol', 'unit']],
  [/^JOIN: Joined (\d+) objects into (\d+) polylines? using ([0-9.]+) (\S+) gap tolerance \((\d+) not joined\)\.$/,
    (m) => `JOIN: Joined {count} objects into ${m[2] === '1' ? '1 polyline' : '{polylines} polylines'} using {tol} {unit} gap tolerance ({unjoined} not joined).`,
    ['count', 'polylines', 'tol', 'unit', 'unjoined']],
  [/^JOIN: Joined (\d+) objects into (\d+) polylines? using ([0-9.]+) (\S+) gap tolerance \((\d+) not joined; next gap: ([0-9.]+) (\S+)\)\.$/,
    (m) => `JOIN: Joined {count} objects into ${m[2] === '1' ? '1 polyline' : '{polylines} polylines'} using {tol} {unit} gap tolerance ({unjoined} not joined; next gap: {nextGap} {unit}).`,
    ['count', 'polylines', 'tol', 'unit', 'unjoined', 'nextGap']],
  [/^EXPLODE: Exploded (\d+) object\(s\) into (\d+) entities\.$/,
    (m) => (m[1] === '1' ? 'EXPLODE: Exploded 1 object into {entities} entities.' : 'EXPLODE: Exploded {count} objects into {entities} entities.'),
    ['count', 'entities']],
  [/^ERASE: Deleted (\d+) object(?:s|\(s\))?\. \(Type OOPS to restore\.\)$/,
    (m) => (m[1] === '1' ? 'ERASE: Deleted 1 object. (Type OOPS to restore.)' : 'ERASE: Deleted {count} objects. (Type OOPS to restore.)'), ['count']],
  [/^ERASE: Deleted (\d+) objects? from the sheet\. \(Ctrl\+Z to undo\.\)$/,
    (m) => (m[1] === '1' ? 'ERASE: Deleted 1 object from the sheet. (Ctrl+Z to undo.)' : 'ERASE: Deleted {count} objects from the sheet. (Ctrl+Z to undo.)'), ['count']],
  [/^GROUP: Grouped (\d+) objects\.$/, 'GROUP: Grouped {count} objects.', ['count']],
  // The group name stays as written (gruppe-navn-01).
  [/^GROUP: Grouped (\d+) objects as (".+")\.$/s, 'GROUP: Grouped {count} objects as {name}.', ['count', 'name']],
  [/^GROUP: The selected objects are already the group (".+")\. To rename it, type GROUP and the new name, or use Properties\.$/s,
    'GROUP: The selected objects are already the group {name}. To rename it, type GROUP and the new name, or use Properties.', ['name']],
  [/^GROUP: The group is already named (".+")\.$/s, 'GROUP: The group is already named {name}.', ['name']],
  [/^GROUP: Renamed the group (".+") to (".+")\.$/s, 'GROUP: Renamed the group {old} to {name}.', ['old', 'name']],
  [/^GROUP: Named the group (".+")\.$/s, 'GROUP: Named the group {name}.', ['name']],
  [/^GROUP: The new group will be named (".+")\.$/s, 'GROUP: The new group will be named {name}.', ['name']],
  [/^GROUP: There is already a group named (".+")\. Nothing was changed\. Type another name\.$/s,
    'GROUP: There is already a group named {name}. Nothing was changed. Type another name.', ['name']],
  [/^GROUP: A group name cannot start with \* or contain these characters: (.+)\. Nothing was changed\.$/s,
    'GROUP: A group name cannot start with * or contain these characters: {chars}. Nothing was changed.', ['chars']],
  [/^UNGROUP: Ungrouped (\d+) group\(s\)\.$/,
    (m) => (m[1] === '1' ? 'UNGROUP: Ungrouped 1 group.' : 'UNGROUP: Ungrouped {count} groups.'), ['count']],
  [/^ISOLATEOBJECTS: Isolated (\d+) object\(s\)\. Run UNISOLATEOBJECTS to restore all\.$/,
    (m) => `ISOLATEOBJECTS: Isolated ${m[1] === '1' ? '1 object' : '{count} objects'}. Run UNISOLATEOBJECTS to restore all.`, ['count']],
  [/^HIDEOBJECTS: Hid (\d+) object\(s\)\. Run UNISOLATEOBJECTS to restore\.$/,
    (m) => `HIDEOBJECTS: Hid ${m[1] === '1' ? '1 object' : '{count} objects'}. Run UNISOLATEOBJECTS to restore.`, ['count']],
  [/^Removed (\d+) unused layers? and (\d+) unused blocks?\.$/, (m) => purgeRemovedKey(Number(m[1]), Number(m[2])), ['v0', 'v1']],
  [/^Found (\d+) unused layers? and (\d+) unused blocks? — review in panel\.$/, (m) => purgeFoundKey(Number(m[1]), Number(m[2])), ['v0', 'v1']],
  // CNC / CAM Studio (camBordersMovedLog, camKerfCompLog).
  [/^CNC \/ CAM: moved (\d+) sheet border outlines? to layer DEFPOINTS — the parts inside are cut as parts again\.$/,
    (m) => m[1] === '1' ? 'CNC / CAM: moved 1 sheet border outline to layer DEFPOINTS — the parts inside are cut as parts again.'
      : 'CNC / CAM: moved {v0} sheet border outlines to layer DEFPOINTS — the parts inside are cut as parts again.', ['v0']],
  [/^KERFCOMP: (\d+) outer \+ (\d+) hole toolpaths? offset by ±(\d+\.\d+) (\S+) on layer (\S+)\.$/,
    (m) => Number(m[1]) + Number(m[2]) === 1 ? 'KERFCOMP: {v0} outer + {v1} hole toolpath offset by ±{v2} {v3} on layer {v4}.'
      : 'KERFCOMP: {v0} outer + {v1} hole toolpaths offset by ±{v2} {v3} on layer {v4}.', ['v0', 'v1', 'v2', 'v3', 'v4']],
  // Canvas placement from a dialog (PLACEENTITIES): stamping prompts and results (FINGERBOX and others).
  [/^([A-Z][A-Z0-9_]*): Click to place \(OSNAP on\), or type x,y · R rotates 90° · Esc goes back to the dialog:$/,
    '{cmd}: Click to place (OSNAP on), or type x,y · R rotates 90° · Esc goes back to the dialog:', ['cmd']],
  [/^([A-Z][A-Z0-9_]*): Click to place another copy, or type x,y · R rotates 90° · Enter or Esc ends:$/,
    '{cmd}: Click to place another copy, or type x,y · R rotates 90° · Enter or Esc ends:', ['cmd']],
  [/^([A-Z][A-Z0-9_]*): Nothing placed — back in the dialog with your values\.$/, '{cmd}: Nothing placed — back in the dialog with your values.', ['cmd']],
  [/^([A-Z][A-Z0-9_]*): Cancelled — nothing was placed\.$/, '{cmd}: Cancelled — nothing was placed.', ['cmd']],
  [/^FINGERBOX: Placed box plates \((\d+)\) at \(([^)]+)\)\.$/, 'FINGERBOX: Placed box plates ({count}) at ({at}).', ['count', 'at']],
  [/^FINGERBOX: Placed box plates \((\d+)\) at \(([^)]+)\), rotated (\d+)°\.$/, 'FINGERBOX: Placed box plates ({count}) at ({at}), rotated {angle}°.', ['count', 'at', 'angle']],
  [/^([A-Z][A-Z0-9_]*): Rotation (\d+)°\.$/, '{cmd}: Rotation {angle}°.', ['cmd', 'angle']],
  [/^([A-Z][A-Z0-9_]*): Click on the canvas or type x,y\. Esc cancels\.$/, '{cmd}: Click on the canvas or type x,y. Esc cancels.', ['cmd']],
  [/^([A-Z][A-Z0-9_]*): Done — copies placed: (\d+)\.$/, '{cmd}: Done — copies placed: {count}.', ['cmd', 'count']],
  [/^FILLET: The corner already has radius (\S+) — nothing changed\.$/, 'FILLET: The corner already has radius {radius} — nothing changed.', ['radius']],
  [/^FILLET \(Polyline\): The corners already have radius (\S+) — polyline unchanged\.$/,
    'FILLET (Polyline): The corners already have radius {radius} — polyline unchanged.', ['radius']],
];

/** Catalog key of the PURGE result: 1 has its own wording for both the layer and the block count. */
function purgeRemovedKey(layers: number, blocks: number): string {
  if (layers === 1) return blocks === 1 ? 'Removed 1 unused layer and 1 unused block.' : 'Removed 1 unused layer and {v1} unused blocks.';
  return blocks === 1 ? 'Removed {v0} unused layers and 1 unused block.' : 'Removed {v0} unused layers and {v1} unused blocks.';
}

/**
 * "Removed 2 unused layers and 1 unused block." The PURGE command and the Purge panel log it in English and show
 * it in the UI language (commandHistoryLine gives the same text).
 */
export function purgeRemovedText(layers: number, blocks: number, lang: AppLanguage = 'en'): string {
  return trFmt(purgeRemovedKey(layers, blocks), { v0: layers, v1: blocks }, lang, 'log');
}

/** Catalog key of the line PURGE logs when it opens the Purge panel. */
function purgeFoundKey(layers: number, blocks: number): string {
  if (layers === 1) {
    return blocks === 1 ? 'Found 1 unused layer and 1 unused block — review in panel.' : 'Found 1 unused layer and {v1} unused blocks — review in panel.';
  }
  return blocks === 1 ? 'Found {v0} unused layers and 1 unused block — review in panel.' : 'Found {v0} unused layers and {v1} unused blocks — review in panel.';
}

/** "Found 7 unused layers and 1 unused block — review in panel." Logged in English after "PURGE: "; the history shows it in the UI language. */
export function purgeFoundText(layers: number, blocks: number, lang: AppLanguage = 'en'): string {
  return trFmt(purgeFoundKey(layers, blocks), { v0: layers, v1: blocks }, lang, 'log');
}

// Floor-plan tools in every UI language (#255): MLINE, WALLOPENING, ROOMTAG, PLACEBLOCK and symbol placement.
// Only exact application texts match. Room and block names, numbers and [option keywords] are copied unchanged.
type TextTemplate = readonly [RegExp, string, readonly string[]];
const exact = (text: string): TextTemplate => [new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`), text, []];
const MLINE_JUSTIFY: Readonly<Record<string, string>> = { zero: 'Zero', top: 'Top', bottom: 'Bottom' };
const FLOOR_PLAN_PROMPTS: ReadonlyArray<TextTemplate> = [
  [/^MLINE \(Width=([^,]+), Justify=(\w+)\) Specify start point or \[Width\/Scale\/Justify\]:$/,
    'MLINE (Width={width}, Justify={just}) Specify start point or [Width/Scale/Justify]:', ['width', 'just']],
  [/^MLINE \(W=([^,]+), (\w+)\) Specify next point or \[Close\/Undo\] \(Enter to finish\):$/,
    'MLINE (W={width}, {just}) Specify next point or [Close/Undo] (Enter to finish):', ['width', 'just']],
  [/^MLINE Choose justification \[Top\/Zero\/Bottom\] \(current=(\w+)\):$/, 'MLINE Choose justification [Top/Zero/Bottom] (current={just}):', ['just']],
  exact('MLINE Enter wall width (scale):'),
  [/^WALLOPENING \((\d+) cut\): Click a door\/window \(the nearest wall is found automatically\) or a wall first · Enter\/Esc = done:$/,
    'WALLOPENING ({count} cut): Click a door/window (the nearest wall is found automatically) or a wall first · Enter/Esc = done:', ['count']],
  ...[
    'WALLOPENING: Click a door/window (the nearest wall is found automatically) or a wall first · Enter/Esc = done:',
    'WALLOPENING: Click the wall FACE line to cut (several parallel lines here) · Esc = cancel:',
    'WALLOPENING: Click the OTHER face line of this wall · Esc = cancel:',
    'WALLOPENING: No wall near the selected door/window — click the wall to cut:',
    'WALLOPENING: No wall near this door/window — now click the wall to cut:',
    'WALLOPENING: Now click the door/window to set into this wall:',
    'WALLOPENING: Click the door/window for a fixed cut. Use MLINE for an opening that follows the door:',
  ].map(exact),
  [/^ROOMTAG: Type the room name <(.*)>:$/s, 'ROOMTAG: Type the room name <{name}>:', ['name']],
  [/^ROOMTAG: Type the room name for the entire outline <(.*)>:$/s, 'ROOMTAG: Type the room name for the entire outline <{name}>:', ['name']],
  [/^ROOMTAG "(.*)" \((\d+) tagged\): Click inside a room · type a new name \(e\.g\. Kitchen\) or N · Enter\/Esc = done:$/s,
    'ROOMTAG "{name}" ({count} tagged): Click inside a room · type a new name (e.g. Kitchen) or N · Enter/Esc = done:', ['name', 'count']],
  [/^ROOMTAG "(.*)": Click inside a room · type a new name \(e\.g\. Kitchen\) or N · Enter\/Esc = done:$/s,
    'ROOMTAG "{name}": Click inside a room · type a new name (e.g. Kitchen) or N · Enter/Esc = done:', ['name']],
  [/^PLACEBLOCK "(.*)" \((\d+) placed · scale (.+), rot (.+?)°\) — Click to place · R rotate 90° · F flip · Esc\/Enter done:$/s,
    'PLACEBLOCK "{name}" ({count} placed · scale {scale}, rot {rot}°) — Click to place · R rotate 90° · F flip · Esc/Enter done:', ['name', 'count', 'scale', 'rot']],
  [/^PLACEBLOCK "(.*)" \(scale (.+), rot (.+?)°\) — Click to place · R rotate 90° · F flip · Esc\/Enter done:$/s,
    'PLACEBLOCK "{name}" (scale {scale}, rot {rot}°) — Click to place · R rotate 90° · F flip · Esc/Enter done:', ['name', 'scale', 'rot']],
  [/^PLACEBLOCK: Enter rotation angle in degrees <(.+)>:$/, 'PLACEBLOCK: Enter rotation angle in degrees <{rot}>:', ['rot']],
  [/^PLACEBLOCK: Enter uniform scale factor <(.+)>:$/, 'PLACEBLOCK: Enter uniform scale factor <{scale}>:', ['scale']],
];
const FLOOR_PLAN_LOGS: ReadonlyArray<TextTemplate> = [
  ...[
    'MLINE created.',
    'TOOLPALETTES: Opened 2D CAD Symbol & Dynamic Block Library.',
    'MLINE: Wall width must be a positive number.',
    'WALLOPENING: That wall no longer exists.',
    'WALLOPENING: That wall is on a hidden or locked layer.',
    'WALLOPENING: That door/window is on a locked layer — unlock it first.',
    'WALLOPENING: Door/window centred in the MLINE wall and opening cut (it follows the door on MOVE and closes on delete).',
    'WALLOPENING: This door/window already has its opening.',
    'WALLOPENING: This door/window already has its opening — click another door or window.',
    'WALLOPENING: Opening cut in the LINE/PLINE wall (both faces + jambs). Note: unlike MLINE walls this cut is fixed — it does not follow the door if you move it.',
    'WALLOPENING: Only one wall line found — cut that line. Tip: draw walls with MLINE for openings that follow the door.',
    'WALLOPENING: Click a wall (MLINE, LINE or PLINE).',
    'WALLOPENING: Click the other face line of the wall (or Esc).',
    'WALLOPENING: Click a door or window symbol.',
    'WALLOPENING: That is not a door or window — click a door or window symbol (or a wall).',
    'WALLOPENING: Click a door/window symbol (or a wall). Draw walls with MLINE for openings that follow the door.',
    'WALLOPENING: Could not align the door/window to that wall.',
    'WALLOPENING: Could not cut that LINE/PLINE wall.',
    'WALLOPENING: The door/window is wider than the straight wall piece here (corner or wall end) — move it along the wall first.',
    'WALLOPENING: That line is not a parallel wall face within 80 cm along the door — click the OTHER face line of this wall.',
    'WALLOPENING: Several parallel lines run along this door — click the wall face line to cut.',
    'WALLOPENING: The door/window is past the end of this wall line — click the wall line it sits on, or move it along the wall.',
    'WALLOPENING: The other wall line does not run past the whole door/window here — check the wall at this spot.',
    'ROOMTAG: This room is already tagged — click another room (Undo or erase its tag to re-tag it).',
    'ROOMTAG: No closed room found here. Click inside an area closed by walls/lines (check for gaps).',
    'ROOMTAG: The selection is not a closed room outline — click inside the room instead (any area closed by walls/lines).',
    'ROOMTAG: Nothing tagged. The selected outline is not a closed room.',
    'PLACEBLOCK: Switch to Model Space before placing blocks or symbols.',
    'PLACEBLOCK: Skipped — OSNAP pulled this click onto an identical symbol already there. Zoom in, or press F3 to turn OSNAP off.',
    'PLACEBLOCK: Kept current rotation.',
    'PLACEBLOCK: Kept current scale.',
    'PLACEBLOCK: Cancelled.',
    'PLACEBLOCK: Click on the canvas or type x,y. R = rotate 90°, F = flip, A = angle, S = scale, Enter/Esc = done.',
    'SYMBOLS: The symbol on the cursor now uses the new size (the tile shows its real size).',
    'SYMBOLS: Switch to Model Space before placing symbols on canvas.',
  ].map(exact),
  [/^WALLOPENING: Done \((\d+) openings?\)\.$/, 'WALLOPENING: Done (openings: {count}).', ['count']],
  [/^ROOMTAG: Done \((\d+) room tags?\)\.$/, 'ROOMTAG: Done (room tags: {count}).', ['count']],
  [/^ROOMTAG: Room name set to "(.*)"\. Click inside the room\.$/s, 'ROOMTAG: Room name set to "{name}". Click inside the room.', ['name']],
  [/^ROOMTAG: Tagged "([^"]*)" — ((?:(?!\. )[^"])+?)\. Type the next room name or click another room\.$/s,
    'ROOMTAG: Tagged "{name}" — {area}. Type the next room name or click another room.', ['name', 'area']],
  [/^ROOMTAG: (\d+) room outlines? selected — type the room name and press Enter\.$/,
    'ROOMTAG: Room outlines selected: {count} — type the room name and press Enter.', ['count']],
  [/^PLACEBLOCK: Click on the canvas to place "(.*)" \(R rotate 90° · F flip · Esc\/Enter done\)\.$/s,
    'PLACEBLOCK: Click on the canvas to place "{name}" (R rotate 90° · F flip · Esc/Enter done).', ['name']],
  [/^PLACEBLOCK: Placed (".*"(?: \S+)?) at \((-?[\d.]+), (-?[\d.]+)\), rot (.+?)°, scale (.+)\.$/s,
    'PLACEBLOCK: Placed {name} at ({x}, {y}), rot {rot}°, scale {scale}.', ['name', 'x', 'y', 'rot', 'scale']],
  [/^PLACEBLOCK: Done \((\d+) placed\)\.$/, 'PLACEBLOCK: Done (placed: {count}).', ['count']],
  [/^PLACEBLOCK: Done \((\d+) placed\) — starting (.+)\.$/, 'PLACEBLOCK: Done (placed: {count}) — starting {next}.', ['count', 'next']],
  [/^PLACEBLOCK: Block "(.*)" no longer exists in drawing\.$/s, 'PLACEBLOCK: Block "{name}" no longer exists in drawing.', ['name']],
  [/^PLACEBLOCK: (?:Rotation set to|Rotated to) (.+?)°\.$/, 'PLACEBLOCK: Rotation set to {rot}°.', ['rot']],
  [/^PLACEBLOCK: Scale set to (.+)\.$/, 'PLACEBLOCK: Scale set to {scale}.', ['scale']],
  [/^PLACEBLOCK: Finished placing (\d+) "(.*)" instance\(s\)\.$/s, 'PLACEBLOCK: Finished placing {count} "{name}" instance(s).', ['count', 'name']],
  [/^PLACEBLOCK: Flipped horizontally \(scale (.+)\)\.$/, 'PLACEBLOCK: Flipped horizontally (scale {scale}).', ['scale']],
  [/^SYMBOLS: Click on the canvas to place "(.*)" \(live preview & OSNAP · R rotate 90° · F flip · Esc\/Enter done\)\.$/s,
    'SYMBOLS: Click on the canvas to place "{name}" (live preview & OSNAP · R rotate 90° · F flip · Esc/Enter done).', ['name']],
  [/^SYMBOLS: Now placing "(.*)" — keep clicking on the canvas \(R rotate 90° · F flip · Esc\/Enter done\)\.$/s,
    'SYMBOLS: Now placing "{name}" — keep clicking on the canvas (R rotate 90° · F flip · Esc/Enter done).', ['name']],
];

function floorPlanText(text: string, lang: AppLanguage, templates: ReadonlyArray<TextTemplate>, ctx: 'prompt' | 'log'): string | null {
  if (lang === 'en') return null;
  for (const [re, key, names] of templates) {
    const m = re.exec(text);
    if (!m) continue;
    if (!inCatalog(key, lang)) return null;
    const vars: Record<string, string> = {};
    names.forEach((name, i) => {
      const value = m[i + 1] ?? '';
      vars[name] = name === 'just' && MLINE_JUSTIFY[value] ? trUi(MLINE_JUSTIFY[value], lang, 'option') : value;
    });
    return trFmt(key, vars, lang, ctx);
  }
  return null;
}

// Fixed Undo labels (#284). Names users gave (sheets, blocks, layer states, styles, words, files) go into the
// {placeholders} unchanged. A label not listed here keeps its own text; only the UNDO prefix is translated.
const UNDO_LABEL_TEMPLATES: ReadonlyArray<readonly [RegExp, string | ((m: RegExpExecArray) => string), readonly string[]]> = [
  [/^Polar Array \((\d+) items\)$/, 'Polar Array ({count} items)', ['count']],
  [/^Edit Array \((\d+) items\)$/, 'Edit Array ({count} items)', ['count']],
  [/^Rectangular Array \((\d+)×(\d+)\)$/, 'Rectangular Array ({rows}×{cols})', ['rows', 'cols']],
  [/^Path Array \(1 copy\)$/, 'Path Array (1 copy)', []],
  [/^Path Array \((\d+) copies\)$/, 'Path Array ({count} copies)', ['count']],
  [/^Copy \((\d+) copies\)$/, 'Copy ({count} copies)', ['count']],
  [/^Grip edit$/, 'Grip edit', []],
  [/^Sheet (".*") \(([^()]+)\)$/s, 'Sheet {name} ({paper})', ['name', 'paper']],
  [/^(Create|Delete) Block (".*")$/s, (m) => `${m[1]} Block {name}`, ['', 'name']],
  [/^(Save|Restore|Delete) Layer State (.+)$/s, (m) => `${m[1]} Layer State {name}`, ['', 'name']],
  [/^Import redlines \((.*)\)$/s, 'Import redlines ({name})', ['name']],
  [/^(Hatch|Gradient) \(bridged (\S+) (\S+) gap\)$/, (m) => `${m[1]} (bridged {gap} {unit} gap)`, ['', 'gap', 'unit']],
  [/^Clean & prepare$/, 'Clean & prepare', []],
  [/^Point style$/, 'Point style', []],
  [/^Point size$/, 'Point size', []],
  // Linked Iso View (ISOLINK): placing a view, Break link and Switch projection.
  [/^(Linked iso view|Break iso link|Switch iso projection|Add iso originals|Remove iso originals)$/, (m) => m[1], ['']],
  // skitsemaal-eksport-01: sketch dimensions made into drawing dimensions (Save question, Parameters).
  [/^Show sketch dimensions as dimensions$/, 'Show sketch dimensions as dimensions', []],
  // maal-paa-valgt-lag-01: the layer for new dimensions (Dim Styles) and the one-click move in the result banner.
  [/^(Layer for new dimensions|Move to current layer|Link dimensions|Include next room)$/, (m) => m[1], ['']],
  // stregtype-indgang-01: Home › Linetype on the selected objects.
  [/^Linetype$/, 'Linetype', []],
  [/^(Section Style|Text Style|Apply Text Style|Dim Style|Active Dim Style|Apply Dim Style): (.*)$/s, (m) => `${m[1]}: {name}`, ['', 'name']],
  [/^Spell: (".*") → (".*")$/s, 'Spell: {from} → {to}', ['from', 'to']],
  [/^Overkill \((\d+)\)$/, 'Overkill ({count})', ['count']],
  [/^Purge \((\d+) unused\)$/, 'Purge ({count} unused)', ['count']],
  [/^Join \((\d+) → (\d+)\)$/, 'Join ({from} → {to})', ['from', 'to']],
  [/^Join \(tol\. (\S+) (\S+)\)$/, 'Join (tol. {tol} {unit})', ['tol', 'unit']],
  [/^Close gap \((\S+) (\S+)\)$/, 'Close gap ({gap} {unit})', ['gap', 'unit']],
  [/^Smart Dimension$/, 'Smart Dimension', []],
  [/^Flatten \((\d+)\)$/, 'Flatten ({count})', ['count']],
  // mine-blokke-valg-01: INSERT › Fetch blocks from a file.
  [/^Fetch blocks from a file$/, 'Fetch blocks from a file', []],
  [/^Burst \((\d+) blocks?\)$/, (m) => (m[1] === '1' ? 'Burst (1 block)' : 'Burst ({count} blocks)'), ['count']],
  [/^Find Blocks "(.*)" \((\d+)\)$/s, 'Find Blocks "{name}" ({count})', ['name', 'count']],
  [/^Find & Replace \((".*") → (".*")\)$/s, 'Find & Replace ({from} → {to})', ['from', 'to']],
  [/^Replace All \((\d+) × (".*")\)$/s, 'Replace All ({count} × {text})', ['count', 'text']],
  [/^Add Ø([^ ]+) hole dimension$/, 'Add Ø{dia} hole dimension', ['dia']],
];

function fillCatalogTemplate(
  line: string,
  templates: ReadonlyArray<readonly [RegExp, string | ((m: RegExpExecArray) => string), readonly string[]]>,
  lang: AppLanguage,
  vars: (name: string, value: string) => string = (_, value) => value,
): string | null {
  for (const [re, template, names] of templates) {
    const m = re.exec(line);
    if (!m) continue;
    const key = typeof template === 'string' ? template : template(m);
    if (!inCatalog(key, lang)) return null;
    const values: Record<string, string> = {};
    names.forEach((name, i) => { if (name) values[name] = vars(name, m[i + 1]); });
    return trFmt(key, values, lang, 'log');
  }
  return null;
}

function inCatalog(key: string, lang: AppLanguage): boolean {
  return hasUiKey(key, lang);
}

/** Catalog translation of a known history line, or null when the line is not one of them. */
export function catalogHistoryLine(line: string, lang: AppLanguage): string | null {
  if (lang === 'en') return null;
  if (CATALOG_HISTORY_LINES.has(line)) return trUi(line, lang, 'log');
  return fillCatalogTemplate(line, CATALOG_HISTORY_TEMPLATES, lang) ?? runnerResultLine(line, lang) ?? historyRestLine(line, lang);
}

const LANGUAGE_SWITCHED = /^UI language switched to (.+) \(international CAD commands remain active\)\.$/;

/** History line after a UI language change. Stored in English, so it follows later language changes. */
export function languageSwitchedLine(target: AppLanguage): string {
  const name = APP_LANGUAGES.find((l) => l.code === target)?.englishName ?? target;
  return `UI language switched to ${name} (international CAD commands remain active).`;
}

function languageSwitchedHistoryLine(line: string, lang: AppLanguage): string | null {
  const m = LANGUAGE_SWITCHED.exec(line);
  if (!m || !APP_LANGUAGES.some((l) => l.englishName === m[1])) return null;
  return trFmt('UI language switched to {language} (international CAD commands remain active).',
    { language: trUi(m[1], lang, 'tekstfejl') }, lang, 'tekstfejl');
}

function translateJoinDetailPart(part: string, lang: AppLanguage): string | null {
  let m: RegExpExecArray | null;
  if ((m = /^nearest gap: ([0-9.]+) (\S+)$/.exec(part))) {
    return trFmt('nearest gap: {gap} {unit}', { gap: m[1], unit: m[2] }, lang);
  }
  if ((m = /^next gap: ([0-9.]+) (\S+)$/.exec(part))) {
    return trFmt('next gap: {gap} {unit}', { gap: m[1], unit: m[2] }, lang);
  }
  if ((m = /^([0-9.]+) (\S+) gap prevents closing$/.exec(part))) {
    return trFmt('{gap} {unit} gap prevents closing', { gap: m[1], unit: m[2] }, lang);
  }
  if ((m = /^(\d+) not joined \(([0-9.]+) (\S+) gap\)$/.exec(part))) {
    return trFmt(
      m[1] === '1' ? '1 not joined ({gap} {unit} gap)' : '{unjoined} not joined ({gap} {unit} gap)',
      { unjoined: m[1], gap: m[2], unit: m[3] },
      lang,
    );
  }
  if ((m = /^(\d+) not joined$/.exec(part))) {
    return trFmt(m[1] === '1' ? '1 not joined' : '{unjoined} not joined', { unjoined: m[1] }, lang);
  }
  if ((m = /^(\d+) circles? cannot be joined$/.exec(part))) {
    return trFmt(
      m[1] === '1' ? '1 circle cannot be joined' : '{count} circles cannot be joined',
      { count: m[1] },
      lang,
    );
  }
  if ((m = /^(\d+) objects? cannot be joined$/.exec(part))) {
    return trFmt(
      m[1] === '1' ? '1 object cannot be joined' : '{count} objects cannot be joined',
      { count: m[1] },
      lang,
    );
  }
  return null;
}

function translateJoinMainClause(main: string, lang: AppLanguage): string | null {
  let m: RegExpExecArray | null;
  if ((m = /^Merged (\d+) objects into (\d+) (closed|open) polylines?$/.exec(main))) {
    const plural = m[2] === '1' ? `1 ${m[3]} polyline` : `{polylines} ${m[3]} polylines`;
    return trFmt(`Merged {count} objects into ${plural}`, { count: m[1], polylines: m[2] }, lang);
  }
  if ((m = /^Merged (\d+) objects into (\d+) polylines \((\d+) closed, (\d+) open\)$/.exec(main))) {
    return trFmt(
      'Merged {count} objects into {polylines} polylines ({closed} closed, {open} open)',
      { count: m[1], polylines: m[2], closed: m[3], open: m[4] },
      lang,
    );
  }
  if ((m = /^Merged (\d+) objects into (\d+) (lines?|arcs?|objects?)$/.exec(main))) {
    const kind = m[3].replace(/s$/, '');
    const key = `Merged {count} objects into ${m[2] === '1' ? `1 ${kind}` : `{out} ${kind}s`}.`;
    const tr = trFmt(key, { count: m[1], out: m[2] }, lang);
    return tr.endsWith('.') ? tr.slice(0, -1) : tr;
  }
  if ((m = /^Joined (\d+) objects into (\d+) (closed|open) polylines? using ([0-9.]+) (\S+) gap tolerance$/.exec(main))) {
    const plural = m[2] === '1' ? `1 ${m[3]} polyline` : `{polylines} ${m[3]} polylines`;
    return trFmt(
      `Joined {count} objects into ${plural} using {tol} {unit} gap tolerance`,
      { count: m[1], polylines: m[2], tol: m[4], unit: m[5] },
      lang,
    );
  }
  if ((m = /^Joined (\d+) objects into (\d+) polylines \((\d+) closed, (\d+) open\) using ([0-9.]+) (\S+) gap tolerance$/.exec(main))) {
    return trFmt(
      'Joined {count} objects into {polylines} polylines ({closed} closed, {open} open) using {tol} {unit} gap tolerance',
      { count: m[1], polylines: m[2], closed: m[3], open: m[4], tol: m[5], unit: m[6] },
      lang,
    );
  }
  if ((m = /^Closed 1 polyline \(([0-9.]+) (\S+) gap\)$/.exec(main))) {
    return trFmt('Closed 1 polyline ({gap} {unit} gap)', { gap: m[1], unit: m[2] }, lang);
  }
  if ((m = /^Open contour has a ([0-9.]+) (\S+) gap$/.exec(main))) {
    return trFmt('Open contour has a {gap} {unit} gap', { gap: m[1], unit: m[2] }, lang);
  }
  if (main === 'No touching endpoints found') {
    return trUi('No touching endpoints found', lang);
  }
  if (main === 'No touching endpoints found among selected objects') {
    const tr = trUi('No touching endpoints found among selected objects.', lang);
    return tr.endsWith('.') ? tr.slice(0, -1) : tr;
  }
  if (
    main === 'Circles cannot be joined — select open lines, arcs, or open polylines' ||
    main === 'Selected objects cannot be joined — select open lines, arcs, or open polylines' ||
    main === 'Only 1 open object selected — select at least 2 open objects'
  ) {
    return trUi(main, lang);
  }
  if ((m = /^Only 1 open object selected \((.+)\) — select at least 2 open objects$/.exec(main))) {
    const parts = m[1].split('; ').map((p) => translateJoinDetailPart(p, lang));
    if (parts.some((p) => p === null)) return null;
    return trFmt('Only 1 open object selected ({details}) — select at least 2 open objects', { details: parts.join('; ') }, lang);
  }
  return null;
}

/** Find the index of the `" ("` that opens the balanced trailing `(...)` group at the end of `text`. */
function findTrailingParenOpen(text: string): number {
  if (!text.endsWith(')')) return -1;
  let depth = 0;
  for (let i = text.length - 1; i >= 0; i--) {
    const ch = text[i];
    if (ch === ')') depth++;
    else if (ch === '(') {
      depth--;
      if (depth === 0) return i > 0 && text[i - 1] === ' ' ? i - 1 : -1;
    }
  }
  return -1;
}

/** Modular JOIN result-line translator (handles open/closed status, real gaps, and separate non-joinable counts). */
function translateJoinHistoryLine(line: string, lang: AppLanguage): string | null {
  const hasPrefix = line.startsWith('JOIN: ');
  const body = hasPrefix ? line.slice('JOIN: '.length) : line;
  if (!body.endsWith('.')) return null;
  const withoutDot = body.slice(0, -1);

  // Try full main clause directly first (covers lines whose own clause ends with "(1 closed, 1 open)" or "(0.4 mm gap)").
  const directMain = translateJoinMainClause(withoutDot, lang);
  if (directMain !== null) {
    return `${hasPrefix ? 'JOIN: ' : ''}${directMain}.`;
  }

  // Otherwise split trailing " (<details>)" (handling nested parens like "1 not joined (0.4 mm gap)").
  const openIdx = findTrailingParenOpen(withoutDot);
  if (openIdx > 0) {
    const mainCandidate = withoutDot.slice(0, openIdx);
    const detailRaw = withoutDot.slice(openIdx + 2, -1);
    const mainTr = translateJoinMainClause(mainCandidate, lang);
    if (mainTr !== null) {
      const parts = detailRaw.split('; ').map((p) => translateJoinDetailPart(p, lang));
      if (parts.every((p) => p !== null)) {
        return `${hasPrefix ? 'JOIN: ' : ''}${mainTr} (${parts.join('; ')}).`;
      }
    }
  }
  return null;
}

// Translate only known application messages. Never substitute words in user commands or filenames.
export function commandHistoryLine(line: string, lang: AppLanguage): string {
  if (lang === 'en') return line;
  if (line.startsWith('Try again · ')) return trUi('Try again', lang) + line.slice('Try again'.length);
  if (line.startsWith('ISOPROJECT ') || line.startsWith('PURE2D: ')) {
    const prompt = catalogPrompt(line, lang);
    if (prompt) return prompt;
  }
  const isoLink = isoLinkDisplayText(line, lang);
  if (isoLink) return isoLink;
  const previewGate = previewGateHistoryLine(line, lang);
  if (previewGate) return previewGate;
  // oversaet-rest-kommandoer-01: a line written with its catalog key and values is shown from that key first.
  // Danish keeps its reviewed wording from danishHistoryLine where that already covers the line.
  const written = lang === 'da' ? null : writtenHistoryLine(line, lang);
  if (written !== null) return written;
  const roomTag = roomTagText(line, lang);
  if (roomTag) return roomTag;
  const pdfClip = pdfClipText(line, lang);
  if (pdfClip !== null) return pdfClip;
  const switched = languageSwitchedHistoryLine(line, lang);
  if (switched) return switched;
  const laserClean = laserCleanHistoryLine(line, lang);
  if (laserClean) return laserClean;
  const findBlocks = findBlocksText(line, lang);
  if (findBlocks) return findBlocks;
  const renamed = renameText(line, lang);
  if (renamed) return renamed;
  const live = liveCommandText(line, lang, 'log');
  if (live) return live;
  // Floor-plan lines (#255) before the command-runner templates (#297), which cover some of the same
  // PLACEBLOCK/MLINE lines: one translation per line, #255's (integration beta.37).
  // Danish PLACEBLOCK lines keep their own wording in danishHistoryLine.
  const plan = lang === 'da' && line.startsWith('PLACEBLOCK') ? null : floorPlanText(line, lang, FLOOR_PLAN_LOGS, 'log');
  if (plan) return plan;
  const placement = placementPromptText(line, lang);
  if (placement) return placement;
  const catalog = catalogHistoryLine(line, lang);
  if (catalog !== null) return catalog;
  const joinLine = translateJoinHistoryLine(line, lang);
  if (joinLine !== null) return joinLine;
  const purge = purgeHistoryLine(line, lang);
  if (purge) return purge;
  const smartDim = smartDimHistoryLine(line, lang);
  if (smartDim !== null) return smartDim;
  const script = scriptHistoryLine(line, lang);
  if (script !== null) return script;
  const engrave = engraveHistoryLine(line, lang);
  if (engrave !== null) return engrave;
  const split = splitPartsHistoryLine(line, lang);
  if (split !== null) return split;
  const rectangle = /^RECTANG created \((.+)\)\.$/.exec(line);
  if (rectangle) return trFmt('RECTANG created ({size}).', { size: rectangle[1] }, lang);
  const layer = /^Created layer "(.+)"\.$/.exec(line);
  if (layer) return trFmt('Created layer "{name}".', { name: layer[1] }, lang);
  if (line === 'Select one unlocked horizontal or vertical line in model space.' ||
      line === 'Click a pin or a rail. Enter or Esc finishes.' || line === 'Click a symbol pin. Esc cancels.' ||
      line === 'No clear route. Pick another point on the rail or press Esc.' ||
      line === '*Cancel*' || line === 'Settings: Preview / Experimental Features ENABLED.' ||
      line === 'Settings: Preview / Experimental Features DISABLED (showing verified Core 2D Drafting UI only).') {
    return trUi(line, lang);
  }
  const undo = undoRedoHistoryLine(line, lang);
  if (undo) return undo;
  if (lang === 'da') {
    const danish = danishHistoryLine(line);
    if (danish !== line) return danish;
  }
  // oversaet-rest-app-01: the app's own lines. Danish keeps the wording it already had (danishHistoryLine).
  const app = appHistoryLine(line, lang);
  if (app !== null) return app;
  // oversaet-rest-kommandoer-01: the lines the command files write (v3/v4/v5, power edit, blocks, sheets, CAM …).
  const commandFile = commandFileHistoryLine(line, lang);
  if (commandFile !== null) return commandFile;
  if (lang === 'da') return tekstfejlHistoryLine(line, lang) ?? line;
  // #252: the "Opened" line after a drawing opens; #308: with its bracketed import details (version, blocks …).
  const opened = /^Opened (".+") \((\d+) entit(?:y|ies), (\d+) layers?\)(.*)\.$/s.exec(line);
  if (opened) {
    return trFmt('Opened {file} ({count} entities, {layers} layers){details}.',
      { file: opened[1], count: opened[2], layers: opened[3], details: openedDetails(opened[4], lang) }, lang);
  }
  const dim = /^(DIMLINEAR|DIMALIGNED) created( \(associative\))?\.$/.exec(line);
  if (dim) return trFmt(dim[2] ? '{cmd} created (associative).' : '{cmd} created.', { cmd: dim[1] }, lang);
  if (line === 'Nothing to undo.' || line === 'Nothing to redo.' || line === 'Zoomed to Extents.') return trUi(line, lang);
  return tekstfejlHistoryLine(line, lang) ?? line;
}

// Lines translated since #327 (tekstfejl-samlekort). They come after the older translations, so a line the history
// already showed in the UI language keeps its wording (#284, #290, #308, bank-f-033-02); these cover the rest.
function tekstfejlHistoryLine(line: string, lang: AppLanguage): string | null {
  const picked = pickStepHistoryLine(line, lang) ?? pickStepPrompt(line, lang);
  if (picked) return picked;
  const pline = /^PLINE (created|closed) \((\d+) vertices\)\.$/.exec(line);
  if (pline) {
    return trFmt(pline[1] === 'created' ? 'PLINE created ({count} vertices).' : 'PLINE closed ({count} vertices).',
      { count: pline[2] }, lang, 'tekstfejl');
  }
  const erased = /^ERASE: Deleted (\d+) object(?:s|\(s\))?\. \(Type OOPS to restore\.\)$/.exec(line);
  if (erased) {
    const n = Number(erased[1]);
    return trFmt(n === 1 ? 'ERASE: Deleted 1 object. (Type OOPS to restore.)' : 'ERASE: Deleted {count} objects. (Type OOPS to restore.)',
      { count: n }, lang, 'tekstfejl');
  }
  if (line === 'ERASE: Erasing objects on a layout sheet is not supported yet — edit the drawing in the Model tab.') return trUi(line, lang, 'tekstfejl');
  return null;
}

// "PURGE: <result>" logged by PURGE and the Purge panel. The command word stays; the result is the catalog text.
function purgeHistoryLine(line: string, lang: AppLanguage): string | null {
  if (!line.startsWith('PURGE: ')) return null;
  const result = catalogHistoryLine(line.slice('PURGE: '.length), lang);
  return result === null ? null : 'PURGE: ' + result;
}

/**
 * One entry of a command outcome's Details list in the UI language. PURGE lists "Layer: <name>" and
 * "Block: <name>"; the label is translated and the user's layer or block name is shown as it is.
 */
export function commandOutcomeDetail(cmd: string, detail: string, lang: AppLanguage): string {
  if (lang === 'en' || cmd !== 'PURGE') return detail;
  const m = /^(Layer|Block): (.*)$/s.exec(detail);
  if (!m) return detail;
  return m[1] === 'Layer'
    ? trFmt('Layer: {v0}', { v0: m[2] }, lang, 'purge')
    : trFmt('Block: {v0}', { v0: m[2] }, lang, 'purge');
}

// Undo/Redo history lines (#284, fortryd-navne-01): "UNDO", "REDO", "UNDO: <label>", and "REDO: <label>".
// The prefix is translated, and so is any label from UNDO_LABEL_TEMPLATES, cmdLabel::<label>, or UI catalog.
// Names in the label and unknown labels are copied unchanged.
function translateUndoStepLabel(label: string, lang: AppLanguage): string {
  const preExport = /^Pre-Export: (.*)$/s.exec(label);
  if (preExport) return trFmt('Pre-Export: {title}', { title: trUi(preExport[1], lang) }, lang);
  const templated = fillCatalogTemplate(label, UNDO_LABEL_TEMPLATES, lang);
  if (templated !== null) return templated;
  if (hasUiKey(`cmdLabel::${label}`, lang)) return trUi(label, lang, 'cmdLabel');
  if (hasUiKey(label, lang)) return trUi(label, lang);
  return label;
}

function undoRedoHistoryLine(line: string, lang: AppLanguage): string | null {
  if (line === 'UNDO' || line === 'REDO') return trUi(line, lang, 'history');
  const kind = line.startsWith('UNDO: ') ? 'UNDO' : line.startsWith('REDO: ') ? 'REDO' : null;
  if (!kind) return null;
  const label = line.slice(kind.length + 2);
  const text = translateUndoStepLabel(label, lang);
  return trFmt(`${kind}: {label}`, { label: text }, lang, 'log');
}

function danishMviewLine(line: string): string {
  const scale = (value: string) => value === 'Fit' ? 'Tilpas' : value;
  const windows = (count: string) => count === '1' ? 'visningsvindue' : 'visningsvinduer';
  const start = /^MVIEW: (?:Switched to sheet (".*")\. )?Click two corners on the sheet to place a viewport \(snaps to margins, title block & other viewports\)\. Esc\/Enter when done\.$/.exec(line);
  if (start) return 'MVIEW: ' + (start[1] ? 'Skiftede til arket ' + start[1] + '. ' : '') +
    'Klik på to hjørner for at placere et visningsvindue. Der snappes til margener, tegningshoved og andre visningsvinduer. Afslut med Esc/Enter.';
  const added = /^MVIEW: Added viewport (\d+) on (".*") \((.+) mm at (.+) · (.+)\)\. Click the next corner, or Esc\/Enter to finish\.$/.exec(line);
  if (added) return 'MVIEW: Visningsvindue ' + added[1] + ' placeret på ' + added[2] + ' (' + added[3] +
    ' mm ved ' + added[4] + ' · ' + scale(added[5]) + '). Klik på næste hjørne, eller afslut med Esc/Enter.';
  const done = /^MVIEW: Done \((\d+) viewports? placed(, viewports arranged)? on (".*")\)\.$/.exec(line);
  if (done) return 'MVIEW: Afsluttet. ' + done[1] + ' ' + windows(done[1]) + ' placeret på ' + done[3] + '.' +
    (done[2] ? ' Visningsvinduerne er arrangeret.' : '');
  const arranged = /^MVIEW: Arranged (\d+) viewport\(s\) to fill the drawing area of (".*")(?: \((?:(\d+) locked viewport\(s\) left in place|locked viewports stay in place)\))?\.$/.exec(line);
  if (arranged) return 'MVIEW: Arrangerede ' + arranged[1] + ' ' + windows(arranged[1]) + ' i tegningsfeltet på ' + arranged[2] + '.' +
    (arranged[3] ? ' Antal låste visningsvinduer uden ændring: ' + arranged[3] + '.' :
      line.endsWith('(locked viewports stay in place).') ? ' Låste visningsvinduer blev ikke flyttet.' : '');
  return line
    .replace(/^MVIEW: Switch back to sheet (".*") to place viewports \(or press Esc\)\.$/, 'MVIEW: Skift tilbage til arket $1 for at placere visningsvinduer, eller tryk Esc.')
    .replace(/^MVIEW: No room to arrange around the (\d+) locked viewport\(s\) — unlock them in Sheets › Viewports or move them first\.$/, 'MVIEW: Ikke nok plads. Lås de låste visningsvinduer ($1) op under Ark og visningsvinduer, eller flyt dem først.')
    .replace(/^MVIEW: New viewports will use scale (.+)\.$/, (_, value) => 'MVIEW: Målestok for nye visningsvinduer er ' + scale(value) + '.');
}

// LIST report rows (entityOps.ts formatEntityListReport). Only the fixed labels change;
// layer names, block names and text values stay exactly as in the drawing.
function danishListLine(line: string): string {
  if (line === LIST_REPORT_HEADER) return '--- LIST-RAPPORT ---';
  const head = /^ {2}(\S+) {2}id=(\S+) {2}Layer="(.*)" {2}Color=(\S+) {2}Linetype=(\S+)$/.exec(line);
  if (head) return `  ${head[1]}  id=${head[2]}  Lag="${head[3]}"  Farve=${head[4]}  Linjetype=${head[5]}`;
  if (!line.startsWith('    ')) return line;
  const row = line.slice(4);
  let m = /^From \(([^)]+)\) to \(([^)]+)\)$/.exec(row);
  if (m) return `    Fra (${m[1]}) til (${m[2]})`;
  m = /^Length=(\S+) {2}Angle=(\S+) {2}dX=(\S+) {2}dY=(\S+)$/.exec(row);
  if (m) return `    Længde=${m[1]}  Vinkel=${m[2]}  dX=${m[3]}  dY=${m[4]}`;
  m = /^Center \(([^)]+)\) {2}R=(\S+) {2}Ø=(\S+)$/.exec(row);
  if (m) return `    Centrum (${m[1]})  R=${m[2]}  Ø=${m[3]}`;
  m = /^Circumference=(\S+) {2}Area=(\S+)$/.exec(row);
  if (m) return `    Omkreds=${m[1]}  Areal=${m[2]}`;
  m = /^Center \(([^)]+)\) {2}R=(\S+) {2}ArcLen=(\S+) {2}Sweep=(\S+)$/.exec(row);
  if (m) return `    Centrum (${m[1]})  R=${m[2]}  Buelængde=${m[3]}  Vinkel=${m[4]}`;
  m = /^Vertices=(\d+) {2}Closed=(true|false) {2}Length=(\S+)(?: {2}Area=(\S+))?$/.exec(row);
  if (m) return `    Punkter=${m[1]}  Lukket=${m[2] === 'true' ? 'ja' : 'nej'}  Længde=${m[3]}${m[4] ? `  Areal=${m[4]}` : ''}`;
  m = /^At \(([^)]+)\) {2}Height=(\S+) {2}(".*")$/.exec(row);
  if (m) return `    Ved (${m[1]})  Højde=${m[2]}  ${m[3]}`;
  m = /^Block="(.*)" {2}At \(([^)]+)\) {2}Scale=\(([^)]+)\) {2}Rot=(\S+)$/.exec(row);
  if (m) return `    Blok="${m[1]}"  Ved (${m[2]})  Skala=(${m[3]})  Rotation=${m[4]}`;
  m = /^DimType=(\S+) {2}Measured=(\S+)(?: {2}Text=(".*?"))?( {2}Override=".*")?$/.exec(row);
  if (m) return `    Måltype=${m[1]}  Målt=${m[2]}${m[3] ? `  Måltekst=${m[3]}` : ''}${m[4] ? m[4].replace('  Override=', '  Erstatningstekst=') : ''}`;
  m = /^Area=(\S+)$/.exec(row);
  if (m) return `    Areal=${m[1]}`;
  return line;
}

const objects = (n: string) => `${n} ${n === '1' ? 'objekt' : 'objekter'}`;

/** Danish save, download and export results. File names stay as written. */
function danishSaveLine(line: string): string | undefined {
  let m = /^Download started for (“.+”|".+")\.$/.exec(line);
  if (m) return `Download af ${m[1]} er startet.`;
  m = /^(Saved|Exported) (ASCII DXF|binary DWG) (".+") \((?:(AC1015), (\d+) bytes, )?(\d+) entities, (\d+) layers\)\.$/.exec(line);
  if (m) {
    const kind = m[2] === 'binary DWG' ? 'binær DWG' : m[2];
    const size = m[4] ? `${m[4]}, ${m[5]} byte, ` : '';
    return `${m[1] === 'Saved' ? 'Gemte' : 'Eksporterede'} ${kind} ${m[3]} (${size}${objects(m[6])}, ${m[7]} lag).`;
  }
  m = /^Saved project (".+")\.$/.exec(line);
  if (m) return `Gemte projektet ${m[1]}.`;
  m = /^SAVEAS: (Saved|Download started for) (".+") \((\d+) bytes\)\.$/.exec(line);
  if (m) return m[1] === 'Saved' ? `SAVEAS: Gemte ${m[2]} (${m[3]} byte).` : `SAVEAS: Download af ${m[2]} er startet (${m[3]} byte).`;
  m = /^SAVEALL: (Saved|Download started for) (.+)$/.exec(line);
  if (m) return m[1] === 'Saved' ? `SAVEALL: Gemte ${m[2]}` : `SAVEALL: Download startet: ${m[2]}`;
  m = /^Exported (".+")(?: \((\d+) bytes\))?\.$/.exec(line);
  if (m) return `Eksporterede ${m[1]}${m[2] ? ` (${m[2]} byte)` : ''}.`;
  return undefined;
}

export function drawingCounts(entities: number, layers: number): string {
  return `${entities} ${entities === 1 ? 'entity' : 'entities'}, ${layers} ${layers === 1 ? 'layer' : 'layers'}`;
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The sentence OVERKILL adds when it left hidden objects alone, e.g. "2 hidden objects were skipped." */
export function overkillHiddenText(hidden: number, lang: AppLanguage = 'en'): string {
  if (lang === 'da') return hidden === 1 ? '1 skjult objekt blev sprunget over.' : `${hidden} skjulte objekter blev sprunget over.`;
  return hidden === 1 ? '1 hidden object was skipped.' : `${hidden} hidden objects were skipped.`;
}

/** The sentence OVERKILL adds when overlapping objects were kept apart because of imported Z heights. */
export function overkillZSkippedText(zSkipped: number, lang: AppLanguage = 'en'): string {
  if (lang === 'da') {
    return zSkipped === 1
      ? '1 objekt blev sprunget over på grund af højde (Z) — kør FLATTEN først.'
      : `${zSkipped} objekter blev sprunget over på grund af højde (Z) — kør FLATTEN først.`;
  }
  return zSkipped === 1
    ? '1 object was skipped because of height (Z) — run FLATTEN first.'
    : `${zSkipped} objects were skipped because of height (Z) — run FLATTEN first.`;
}

/** Plain-language OVERKILL result with correct singular/plural in English and Danish. */
export function overkillSummary(removed: number, merged: number, checked: number, lang: AppLanguage = 'en', hidden = 0, zSkipped = 0): string {
  const da = lang === 'da';
  const skipped = (hidden > 0 ? ` ${overkillHiddenText(hidden, lang)}` : '')
    + (zSkipped > 0 ? ` ${overkillZSkippedText(zSkipped, lang)}` : '');
  if (removed === 0 && merged === 0) {
    return (da
      ? `Ingen dubletter eller overlap fundet (${count(checked, 'objekt', 'objekter')} kontrolleret).`
      : `No duplicates or overlaps found (${count(checked, 'object', 'objects')} checked).`) + skipped;
  }
  const parts: string[] = [];
  if (removed > 0) parts.push(da ? `fjernede ${count(removed, 'dublet', 'dubletter')}` : `removed ${count(removed, 'duplicate', 'duplicates')}`);
  if (merged > 0) parts.push(da ? `samlede ${count(merged, 'overlappende linje', 'overlappende linjer')}` : `merged ${count(merged, 'overlapping line', 'overlapping lines')}`);
  const text = parts.join(da ? ' og ' : ' and ');
  return text.charAt(0).toUpperCase() + text.slice(1) + '.' + skipped;
}

/** Scope shown in the OVERKILL log line, e.g. "selection, 3 objects" or "whole drawing". */
export function overkillScope(selected: number | null, lang: AppLanguage = 'en'): string {
  if (selected === null) return lang === 'da' ? 'hele tegningen' : 'whole drawing';
  return lang === 'da' ? `markering, ${count(selected, 'objekt', 'objekter')}` : `selection, ${count(selected, 'object', 'objects')}`;
}

/** Translate an English overkillSummary() sentence. Returns null for any other text. */
function danishOverkillSummary(text: string): string | null {
  const zSkip = / (\d+) objects? (?:was|were) skipped because of height \(Z\) — run FLATTEN first\.$/.exec(text);
  if (zSkip) {
    const head = danishOverkillSummary(text.slice(0, zSkip.index));
    return head === null ? null : `${head} ${overkillZSkippedText(Number(zSkip[1]), 'da')}`;
  }
  const hidden = / (\d+) hidden objects? (?:was|were) skipped\.$/.exec(text);
  if (hidden) {
    const head = danishOverkillSummary(text.slice(0, hidden.index));
    return head === null ? null : `${head} ${overkillHiddenText(Number(hidden[1]), 'da')}`;
  }
  const none = /^No duplicates or overlaps found \((\d+) objects? checked\)\.$/.exec(text);
  if (none) return overkillSummary(0, 0, Number(none[1]), 'da');
  const done = /^(?:Removed (\d+) duplicates?)?(?: and )?(?:[Mm]erged (\d+) overlapping lines?)?\.$/.exec(text);
  if (done && (done[1] || done[2])) return overkillSummary(Number(done[1] ?? 0), Number(done[2] ?? 0), 0, 'da');
  return null;
}

export function danishHistoryLine(line: string): string {
  const message = messages.get(line);
  if (message) return message;
  const boltHoles = danishBoltHolesLine(line);
  if (boltHoles) return boltHoles;
  const overkill = /^OVERKILL \((whole drawing|selection, (\d+) objects?)\): (.+)$/.exec(line);
  if (overkill) {
    const text = danishOverkillSummary(overkill[3]);
    if (text) return `OVERKILL (${overkillScope(overkill[2] === undefined ? null : Number(overkill[2]), 'da')}): ${text}`;
  }
  const summary = danishOverkillSummary(line);
  if (summary) return summary;
  const rotated = /^ROTATE: (Rotated|Copied & rotated) (\d+) object\(s\) by (-?\d+(?:\.\d+)?)°\.$/.exec(line);
  if (rotated) return `ROTATE: ${rotated[1] === 'Rotated' ? 'Drejede' : 'Kopierede og drejede'} ${rotated[2]} ${rotated[2] === '1' ? 'objekt' : 'objekter'} ${rotated[3]}°.`;
  // The select step and results shared by MOVE, COPY, ROTATE, SCALE and MIRROR (same wording as ARRAY).
  const objects = (n: string) => `${n} ${n === '1' ? 'objekt' : 'objekter'}`;
  const miss = /^(MOVE|COPY|ROTATE|SCALE|MIRROR|ERASE): No object at click point\. Click object or press Enter when done\.$/.exec(line);
  if (miss) return `${miss[1]}: Intet objekt her. Klik på et objekt eller afslut med Enter.`;
  const none = /^(MOVE|COPY|ROTATE|SCALE|MIRROR|ERASE): Cancelled \(select at least (\d+) objects?\)\.$/.exec(line);
  if (none) return `${none[1]}: Annulleret (vælg mindst ${objects(none[2])}).`;
  const chosen = /^(MOVE|COPY|ROTATE|SCALE|MIRROR|ERASE): (\d+) object\(s\) selected\.$/.exec(line);
  if (chosen) return `${chosen[1]}: ${objects(chosen[2])} valgt.`;
  const help = /^(MOVE|COPY|ROTATE|SCALE|MIRROR|ERASE): Click objects, type x,y \/ ALL \/ L \/ P \/ W \/ C, then press Enter\.$/.exec(line);
  if (help) return `${help[1]}: Klik på objekter, eller skriv x,y / ALL / L / P / W / C, og tryk Enter.`;
  const moved = /^MOVE: Displaced (\d+) object\(s\) by \((.+)\)\.$/.exec(line);
  if (moved) return `MOVE: Flyttede ${objects(moved[1])} med (${moved[2]}).`;
  const scaled = /^SCALE: (Scaled|Copied & scaled) (\d+) object\(s\) by (\d+(?:\.\d+)?)x\.$/.exec(line);
  if (scaled) return `SCALE: ${scaled[1] === 'Scaled' ? 'Skalerede' : 'Kopierede og skalerede'} ${objects(scaled[2])} med faktor ${scaled[3]}.`;
  const mirrored = /^MIRROR: Mirrored (\d+) object\(s\)( \(source erased\))?\.$/.exec(line);
  if (mirrored) return `MIRROR: Spejlede ${objects(mirrored[1])}${mirrored[2] ? ' (originalerne er slettet)' : ''}.`;
  if (line.startsWith('DIST: Distance = ')) return line.replace(/^DIST: Distance = (.+) \| Angle = (.+) \| dX = (.+) \| dY = (.+)$/,
    'DIST: Afstand = $1 | Vinkel = $2 | dX = $3 | dY = $4');
  // Only the ON/OFF form here; PDFCLIP lines are translated in pdfClipText before this point.
  const onOff = /^Invalid input (".*") for (\w+) \(use ON or OFF\)\.$/.exec(line);
  if (onOff) return `Ugyldigt input ${onOff[1]} til ${onOff[2]} (brug ON eller OFF).`;
  if (line === LIST_REPORT_HEADER || line.startsWith('  ')) return danishListLine(line);
  // Dim Styles panel results (Wave1ToolPanels.tsx); the style name stays as written.
  const dimSaved = /^DIMSTYLE: Saved & activated "(.*)"\.$/.exec(line);
  if (dimSaved) return `DIMSTYLE: Gemte og aktiverede "${dimSaved[1]}".`;
  const dimApplied = /^DIMSTYLE: Applied "(.*)" to (\d+) existing dimension\(s\)\.$/.exec(line);
  if (dimApplied) return `DIMSTYLE: Anvendte "${dimApplied[1]}" på ${dimApplied[2]} eksisterende mål.`;
  const dimActive = /^DIMSTYLE: Active dimension style set to "(.*)"\.$/.exec(line);
  if (dimActive) return `DIMSTYLE: Aktuel målstil er nu "${dimActive[1]}".`;
  // Same wording as the "N objekter valgt — klik på flere" prompt above.
  const picked = /^(\w+): (\d+) object\(s\) selected\.$/.exec(line);
  if (picked) return `${picked[1]}: ${objects(picked[2])} valgt.`;
  const all = /^(\w+): Selected all (\d+) unlocked visible object\(s\)\. Press Enter to continue\.$/.exec(line);
  if (all) return `${all[1]}: Valgte alle ${all[2]} ulåste, synlige ${all[2] === '1' ? 'objekt' : 'objekter'}. Tryk Enter for at fortsætte.`;
  const allErase = /^(\w+): Selected all (\d+) unlocked visible object\(s\)\. Press Enter to erase\.$/.exec(line);
  if (allErase) return `${allErase[1]}: Valgte alle ${allErase[2]} ulåste, synlige ${allErase[2] === '1' ? 'objekt' : 'objekter'}. Tryk Enter for at slette.`;
  const compared = /^DWGCOMPARE: (".*") \((newer|older)\) compared with (".*"): (?:(\d+) removed, (\d+) added, (\d+) moved, (\d+) unchanged\.|(Move matching incomplete\. Run Compare again with fewer objects\.))$/.exec(line);
  if (compared) {
    const outcome = compared[8]
      ? 'Søgningen efter flyttede objekter blev ikke færdig. Kør Sammenlign igen med færre objekter.'
      : `${compared[4]} fjernet, ${compared[5]} tilføjet, ${compared[6]} flyttet, ${compared[7]} uændret.`;
    return `DWGCOMPARE: ${compared[1]} (${compared[2] === 'newer' ? 'nyere' : 'ældre'}) sammenlignet med ${compared[3]}: ${outcome}`;
  }
  const copied = /^DWGCOMPARE: Copied (\d+) object\(s\) from (".*") \(skipped (\d+) duplicate\(s\), (\d+) zero-length\)\. Ctrl\+Z undoes\.$/.exec(line);
  if (copied) return `DWGCOMPARE: Kopierede ${objects(copied[1])} fra ${copied[2]} (sprang ${copied[3]} dubletter og ${copied[4]} med længden nul over). Ctrl+Z fortryder.`;
  const boundary = /^BOUNDARY: No enclosed region found at click point\.(?: Open gap near (\(-?\d+\.\d{2}, -?\d+\.\d{2}\))\.)?$/.exec(line);
  if (boundary) {
    const hint = boundary[1] ? ' Åbning nær ' + boundary[1] + '.' : '';
    return 'BOUNDARY: Intet lukket område ved klikpunktet.' + hint;
  }
  const createdBoundary = /^BOUNDARY: Created closed polyline boundary \(([3-9]|[1-9]\d+) vertices(, gap-bridged)?\)\.$/.exec(line);
  if (createdBoundary) {
    const bridge = createdBoundary[2] ? ' Åbningen er lukket i den nye kontur.' : '';
    return `BOUNDARY: Lukket polylinje med ${createdBoundary[1]} punkter oprettet.${bridge}`;
  }
  if (line.startsWith('MVIEW: ')) return danishMviewLine(line);
  if (line.startsWith('Download started for ')) return line.replace('Download started for ', 'Overførsel startet for ');
  if (line.startsWith('Decoding binary DWG ')) return line.replace('Decoding binary DWG ', 'Indlæser binær DWG ');
  if (line.startsWith('Exported ')) {
    const da = line
      .replace(/^Exported ASCII DXF (".*") \((\d+) entit(?:y|ies), (\d+) layers?\)\.$/,
        (_, f, n, l) => `DXF eksporteret: ${f} (${n} ${n === '1' ? 'objekt' : 'objekter'}, ${l} lag).`)
      .replace(/^Exported Vector SVG (".*")\.$/, 'SVG eksporteret: $1.')
      .replace(/^Exported viewport snapshot (".*")\.$/, 'Billede af visningen eksporteret: $1.')
      .replace(/^Exported (".*")\.$/, 'Eksporteret: $1.');
    if (da !== line) return da;
  }
  if (line.startsWith('SAVEALL: ')) {
    const da = line.replace(/^SAVEALL: Download started for /, 'Gem alle · Overførsel startet for ')
      .replace(/^SAVEALL: Saved /, 'Gem alle · Gemt ');
    if (da !== line) return da;
  }
  if (line.startsWith('SAVEAS: ')) {
    const da = line.replace(/^SAVEAS: Download started for /, 'Gem som · Overførsel startet for ')
      .replace(/^SAVEAS: Saved /, 'Gem som · Gemt ')
      .replace(/ \((\d+) bytes\)\.$/, ' ($1 byte).');
    if (da !== line) return da;
  }
  if (/^(Save|SAVEAS) cancelled /.test(line)) return line.replace(/^(Save|SAVEAS) cancelled /, 'Gemning afbrudt ');
  if (line === 'SAVEALL cancelled.') return 'Gem alle afbrudt.';
  if (line === 'CLOSE cancelled (drawing was not saved).') return 'Fanen forbliver åben. Tegningen blev ikke gemt.';
  if (line === 'CLOSE cancelled.') return 'Lukning annulleret.';
  if (line.startsWith('BLOCK "')) return line.replace(/^BLOCK (".+") defined \((\d+) entit(?:y|ies)\)\.$/,
    (_, name, n) => `BLOCK · Blokken ${name} oprettet med ${n} ${n === '1' ? 'objekt' : 'objekter'}.`);
  if (line.startsWith('INSERT: Placed block ')) return line.replace(
    /^INSERT: Placed block (".*") at (\(.*\))\.$/, 'INSERT · Blokken $1 placeret ved $2.');
  if (line.startsWith('PLACEBLOCK: ')) return line
    .replace(/^PLACEBLOCK: Click on the canvas to place (".*") \(R rotate 90° · F flip · Esc\/Enter done\)\.$/,
      'PLACEBLOCK · Klik på lærredet for at placere $1 (R drejer 90° · F spejler · Esc/Enter afslutter).')
    .replace(/^PLACEBLOCK: Placed (".*".*) at (\(.+\)), rot (.+°), scale (.+)\.$/,
      'PLACEBLOCK · $1 placeret ved $2 med vinkel $3 og skala $4.')
    .replace(/^PLACEBLOCK: Done \((\d+) placed\)(?: — starting (.+))?\.$/,
      (_, n, next) => `PLACEBLOCK · Afsluttet (${n} placeret).${next ? ` Starter ${next}.` : ''}`)
    .replace(/^PLACEBLOCK: Finished placing (\d+) (".*") instance\(s\)\.$/, 'PLACEBLOCK · Afsluttet ($1 × $2 placeret).')
    .replace(/^PLACEBLOCK: (?:Rotated to|Rotation set to) (.+°)\.$/, 'PLACEBLOCK · Vinkel ændret til $1.')
    .replace(/^PLACEBLOCK: Scale set to (.+)\.$/, 'PLACEBLOCK · Skala ændret til $1.')
    .replace(/^PLACEBLOCK: Flipped horizontally \(scale (.+)\)\.$/, 'PLACEBLOCK · Spejlet vandret (skala $1).')
    .replace(/^PLACEBLOCK: Block (".*") no longer exists in drawing\.$/, 'PLACEBLOCK · Blokken $1 findes ikke længere i tegningen.');
  if (line.startsWith('COPY: Placed ')) return line.replace(/^COPY: Placed (\d+) copied object\(s\)\.$/,
    (_, n) => `COPY · ${n} ${n === '1' ? 'kopieret objekt' : 'kopierede objekter'} placeret.`);
  if (line.startsWith('DUPLICATETAB: ')) return line.replace(
    /^DUPLICATETAB: Duplicated (".*") to (".*")\.$/, 'Kopi af $1 oprettet som $2.')
    .replace(/^DUPLICATETAB: The copy excludes the unsaved edit of block (".*")\. Save the block \(BSAVE\), then duplicate again\.$/,
      'Kopien er uden den ugemte ændring af blokken $1. Gem blokken (BSAVE), og kopiér igen.');
  if (line.startsWith('RENAMEDWG: ')) return line.replace(
    /^RENAMEDWG: Renamed drawing to (".*")\.$/, 'Tegningen hedder nu $1.');
  if (line.startsWith('Error opening "')) return line
    .replace(/^Error opening (".*"): Failed to decode DWG: unrecognized DWG signature \("(.+)"\)\./,
      (_, file, header) => `Error opening ${file}: Ukendt DWG-signatur (${header === 'empty' ? 'tom' : `"${header}"`}). Kontrollér filtypen.`)
    .replace(/^Error opening (".*"): Failed to decode DWG \[ERR_DWG_CORRUPT\]: corrupt or invalid DWG file \(header "(.+)", LibreDWG error (.+)\)\./,
      'Error opening $1: Beskadiget eller ugyldig DWG-fil (filhoved "$2", LibreDWG-fejl $3) [ERR_DWG_CORRUPT].')
    .replace(/^Error opening (".*"): Failed to decode DWG \[ERR_DWG_AC1004_CORRUPT\]: truncated or corrupt AC1004 DWG file\./,
      'Error opening $1: Ufuldstændig eller beskadiget AC1004 DWG-fil [ERR_DWG_AC1004_CORRUPT].')
    .replace(/^Error opening (".*"): Failed to decode DWG binary data \(detected header "(.+)"\)\./,
      'Error opening $1: Kunne ikke læse binære DWG-data (filhoved "$2").')
    .replace(/^Error opening /, 'Kunne ikke åbne ')
    .replace(' (Type FEEDBACK or click ⚑ Feedback to report with diagnostics.)',
      ' (Skriv FEEDBACK, eller klik på ⚑ Feedback for at sende fejloplysninger.)');
  if (line === 'BCLOSE: Not currently in Block Editor.') return 'BCLOSE · Ingen blok er åben til redigering.';
  if (line.startsWith('BCLOSE: ')) return line
    .replace(/^BCLOSE: Block (".*") has unsaved changes .+$/, 'BCLOSE · Blokken $1 har ugemte ændringer. Vælg Kassér, Bliv her eller Gem blok i den grønne bjælke.')
    .replace(/^BCLOSE: Cancelled geometry edit for block (".*")\.$/, 'BCLOSE · Redigering af blokken $1 annulleret.')
    .replace(/^BCLOSE: Kept editing\.$/, 'BCLOSE · Redigering fortsat.');
  if (line.startsWith('BEDIT: Editing geometry')) return line.replace(/^BEDIT: Editing geometry of block (".*") in isolated canvas .+$/, 'BEDIT · Redigerer blokken $1. Gem blokken med BSAVE.');
  if (line.startsWith('BSAVE: Saved ')) return line.replace(/^BSAVE: Saved .+ to (".*")\. All inserts updated\.$/, 'BSAVE · Blokken $1 er gemt. Alle indsættelser er opdateret.');
  const saved = danishSaveLine(line);
  if (saved) return saved;
  const exported = /^(BATCHEXPORT|EXPORTALLPDF): Exported (\d+) (drawing|sheet)(?:s|\(s\))? to (".+") \((\d+) bytes\)\.$/.exec(line);
  if (exported) {
    const unit = exported[3] === 'sheet' ? 'ark' : exported[2] === '1' ? 'tegning' : 'tegninger';
    return `${exported[1]}: Eksporterede ${exported[2]} ${unit} til ${exported[4]} (${exported[5]} byte).`;
  }
  if (line === 'BATCHEXPORT: Select at least one open drawing to export.') return 'BATCHEXPORT: Vælg mindst én åben tegning at eksportere.';
  const notice = /^Batch export notice: ([^:]+): (.+)\.$/.exec(line);
  if (notice) {
    // DXF export notes (writer.ts summarizeDxfExportSimplifications) use the `app.history::` catalog words, as the batch notice does.
    const notes = notice[2].split('; ').map(n => trUi(n, 'da', 'app.history')).join('; ');
    return `Batch-eksport, bemærk: ${notice[1]}: ${notes}.`;
  }
  if (line.startsWith('ARRAY')) return line
    .replace(/^ARRAY: (\d+) object\(s\) selected\.$/, 'ARRAY: $1 valgt.')
    .replace(/^ARRAY: Polar center set to \(([^)]+)\)\.$/, 'ARRAY: Centrum for polært mønster sat til ($1).')
    .replace(/^ARRAY \(Polar\): Created (\d+) associative copies \((\d+) total items over ([-\d.]+)°\)\. Edit live with ARRAYEDIT \(AE\)\.$/,
      (_, copies, count, angle) => `ARRAY (Polar): Oprettet ${copies} ${copies === '1' ? 'tilknyttet kopi' : 'tilknyttede kopier'} (${count} elementer over ${angle}°). Redigér med ARRAYEDIT (AE).`)
    .replace(/^ARRAY \(Rectangular\): Created (\d+) associative copies \((\d+×\d+)\)\. Edit live with ARRAYEDIT \(AE\)\.$/,
      'ARRAY (Rektangulær): Tilknyttede kopier oprettet: $1 ($2). Redigér med ARRAYEDIT (AE).')
    .replace(/^ARRAYEDIT: Updated the array \((\d+) items\)\.$/, 'ARRAYEDIT: Mønstret er opdateret ($1 elementer).')
    .replace(/^ARRAYEDIT: This array was moved after it was made — the dialog uses its real center ([-\d.]+, [-\d.]+)\.$/,
      'ARRAYEDIT: Mønstret er flyttet. Panelet bruger det aktuelle centrum ($1).');
  if (line.startsWith('Unknown command "')) return line.replace(/^Unknown command (".*")\. Type HELP for all (?:155\+ )?commands\.$/,
    'Ukendt kommando $1. Skriv HELP for at se alle kommandoer.');
  if (line.startsWith('Opened "')) return line.replace(/^Opened (".+") \((\d+) entit(?:y|ies), (\d+) layers?\)(.*)\.$/,
    (_, file, count, layers, details: string) =>
      // DWG details read "[AC1015, 2 blocks]"; DXF details start with the count: "[1 blocks, 3 skipped unsupported (…)]".
      `Åbnede ${file} (${count} ${count === '1' ? 'objekt' : 'objekter'}, ${layers} lag i filen)${openedDetails(details, 'da')}.`);
  if (/^AI Assistant updated drawing \([^)]+\)\.$/.test(line)) return 'AI-assistenten opdaterede tegningen.';
  if (/^(RECTANG|CIRCLE) created \(.+\)\.$/.test(line)) return line.replace(' created ', ' oprettet ');
  if (line.startsWith('PLINE ')) return line
    .replace(/^PLINE created \((\d+) vertices\)\.$/, 'PLINE oprettet ($1 punkter).')
    .replace(/^PLINE closed \((\d+) vertices\)\.$/, 'PLINE lukket ($1 punkter).');
  if (line.startsWith('POLYGON ')) return line
    .replace(/^POLYGON created \((\d+) sides, R=(.+)\)\.$/, 'POLYGON oprettet ($1 sider, R=$2).')
    .replace(/^POLYGON \(Edge\) created \((\d+) sides, edge=(.+)\)\.$/, 'POLYGON oprettet ($1 sider, kantlængde $2).');
  if (line.startsWith('OFFSET: ')) return line
    .replace(/^OFFSET: Created offset copy at distance (.+)\.$/, 'OFFSET: Parallel kopi oprettet med afstanden $1.')
    .replace(/^OFFSET: Created (\d+) offset parts at distance (.+)\.$/, 'OFFSET: $1 parallelle dele oprettet med afstanden $2.')
    .replace(/^OFFSET: Source shape crosses itself — offset skipped\.$/, 'OFFSET: Kildeformen krydser sig selv — forskydning sprunget over.')
    .replace(/^OFFSET: No room left at this distance\.$/, 'OFFSET: Ingen plads tilbage ved denne afstand.');
  if (line.startsWith('NEW: ')) return line.replace(/^NEW: Opened blank (\w+) drawing (".+" \([^)]+\))\.$/, 'Åbnede en tom $1-tegning $2.');
  if (line.startsWith('DIM')) return line.replace(/^(DIMLINEAR|DIMALIGNED) created( \(associative\))?\.$/,
    (_, name, linked) => name + (linked ? ' oprettet (associativt).' : ' oprettet.'));
  if (line.startsWith('Desk2D v')) return line.replace(/^(Desk2D v\S+) — Strictly 2D CAD Studio: .+$/, '$1 — 2D CAD med lag, blokke, målsætning og præcisionstegning.');
  if (line.startsWith('Drop .DWG / .DXF / .PDF / .AI / .SVG / .F2D / .DWT / Images, type any CAD command')) {
    return 'Slip en tegning eller et billede her, skriv en CAD-kommando, tryk F1 for hjælp eller åbn Indstillinger (OPTIONS).';
  }
  return line;
}
