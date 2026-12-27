import { trFmt, trUi, type AppLanguage } from './i18n';

/**
 * SMARTDIM prompts and history lines in the app language.
 *
 * partDimensions.ts and engine/smartDim.ts write English text, which the agent tools and the
 * working-drawing dialog also use. The command line translates it here from the UI catalog: every
 * template below is the key `smartdim::<template>` in src/locales/ui/<lang>.json. Values in braces
 * (counts, diameters, layer and block names) are copied unchanged. Text that matches no template stays
 * English, so a new message in partDimensions.ts needs a template here (smartDimFilmTitlesI18n.test.ts).
 */
const CTX = 'smartdim';

/** Notes and warnings from partDimensions.ts that SMARTDIM shows in its prompt and history. */
export const SMARTDIM_NOTE_TEMPLATES: readonly string[] = [
  'Switch to Model and select one part to dimension.',
  'Replace existing dimensions is unavailable with a partial selection.',
  'Open a single part in a separate drawing for Smart Dimension.',
  'Select the part outline and its holes.',
  'Draw or open a part first. Make sure its layers are visible and printable.',
  'The geometry has no measurable size.',
  'Block "{name}" has no definition in this drawing (or refers to itself): what it contains could not be measured.',
  'Block "{name}": {count} circle(s) are stretched to ovals by unequal X/Y scale (of this block reference or of one inside it) and got no hole dimension.',
  'Check the circular outline and select one complete part with its holes.',
  'Only holes selected. Add the part outline to measure its size and locate the holes.',
  'Round part. Locate holes from the centre manually. Position dimensions were omitted.',
  'Incomplete outline or circle outside the part. Select one closed outline and its holes.',
  'Overlapping or nested holes. Check the circles and select only the holes in material.',
  'Duplicate or nearly coincident circles counted once. Check overlaps with OVERKILL.',
  'Multiple parts selected. Selection cleared. Drag a box around one part and its holes.',
  'Separate outlines or gaps. Select one part or extend the edges to meet at the corners.',
  'Cannot verify holes. Pick a closed outline and its holes only. For gaps, extend the edges or close the polyline.',
  'A circle crosses the outline or lies outside the material. Select the part and its holes without frames or extra geometry.',
  'Missing horizontal or vertical reference edges. Overall and position dimensions omitted. Align straight edges with the axes or dimension curved ends manually.',
  '{count} internal or disconnected contour was not dimensioned. Check the outline.',
  '{count} internal or disconnected contours were not dimensioned. Check the outline.',
  'Duplicate or overlapping edges counted once. Check them with OVERKILL.',
  'Open lines or unsupported details were not dimensioned. Check the part before use.',
  'Steps, notches or radii in the outline were not dimensioned. Add these dimensions manually.',
  'Open outline detected. Check the edges before using these dimensions.',
  'Skipped the {axis} position chain: {count} distinct hole positions would be unreadable.',
  'New sheet dimensions use actual sizes without inherited scale factors, rounding increments or tolerances. Confirm the specifications.',
  'Layer "{layer}" is locked, frozen, hidden or not printable. Show, thaw, unlock and enable printing for it in Layers.',
  'Missing {axis} hole positions. Use a hole table or dimension a smaller selection.',
  'Different hole diameters round to {diameter}. Increase precision and verify the callouts.',
  'Cannot verify the hole count for ⌀{diameter}. Check the existing dimension text or referenced note. The label was preserved.',
  'The drawing already has a hole callout for {covered} x ⌀{diameter}{where}, but there is 1 hole of that size. Nothing was changed there: {remedy}',
  'The drawing already has a hole callout for {covered} x ⌀{diameter}{where}, but there are {holes} holes of that size. Nothing was changed there: {remedy}',
  'The drawing already has {callouts} hole callouts for {covered} x ⌀{diameter}{where}, but there is 1 hole of that size. Nothing was changed there: {remedy}',
  'The drawing already has {callouts} hole callouts for {covered} x ⌀{diameter}{where}, but there are {holes} holes of that size. Nothing was changed there: {remedy}',
  'Overlapping hole counts possible for ⌀{diameter}. No new diameter label added. Select the complete part and check existing counts.',
  'Check that existing and selected hole groups do not overlap before using these counts.',
  'Partly selected. Up to {count} hole omitted. Check which circles belong to the part.',
  'Partly selected. Up to {count} holes omitted. Check which circles belong to the part.',
  'Partly selected. Counts and positions cover the selection only. Include the outline and all holes to verify symmetry.',
  'Duplicate edges or circles counted once. Check overlaps with OVERKILL.',
  'Hidden or non-printing dimensions were preserved. Check which measurements will appear on the sheet.',
  '{count} dimension label needs review. Inspect the preview before export.',
  '{count} dimension labels need review. Inspect the preview before export.',
  'The other dimensions are already in the drawing.',
  'The drawing already has these dimensions — nothing added.',
  'Nothing to add.',
];

/** Parts of the hole-callout warning: where the callouts are, and what SMARTDIM suggests. */
const WHERE_TEMPLATES = ['inside block {blocks}', '{count} of them inside block {blocks}'];
const REMEDY_TEMPLATES = [
  'edit the existing count in the block definition.',
  'select the diameter and correct the count in Properties → Override.',
];

/** SMARTDIM's own select step in engine/commandRunner.ts: prompts and history lines. */
const SELECT_TEMPLATES = [
  'Drag a box around one part and its holes. Choose Done to preview.',
  'Select the part outline and holes, or choose All. Then choose Done.',
  'Click the opposite corner to select objects fully inside the box.',
  '{count} selected. Click more objects, choose Done or press Enter.',
  '{count} selected. Choose Done or press Enter.',
  'SMARTDIM: Selected all {count} unlocked visible object(s). Choose Done or press Enter.',
];

/** Prompts and history lines from engine/smartDim.ts. */
export const SMARTDIM_PROMPT_TEMPLATES: readonly string[] = [
  'Select one part outline and its holes, then press Enter or choose Done to preview dimensions.',
  'Click objects or draw a box around the outline and holes, then choose Done.',
  '{note} Choose Done after selecting.',
  'Preview',
  'Preview · Update partial dimensions',
  'all visible',
  '{count} selected',
  'auto',
  'chain',
  'From datum',
  '{count} dimension',
  '{count} dimensions',
  '{count} centre line',
  '{count} centre lines',
  '{count} warnings (see history)',
  'Smart Dimension: {message}',
  'Nothing added.',
  'To change method, undo Smart Dimension first (Ctrl+Z if it was your last edit).',
  'Smart Dimension: {dimensions}. Check references and other features. Ctrl+Z undoes.',
  'Smart Dimension: {dimensions}, {lines}. Check references and other features. Ctrl+Z undoes.',
  'Smart Dimension cancelled.',
  'Choose Apply, Pick part, Auto, From datum (Baseline), Chain or Cancel.',
];

/** Every catalog key this module reads, for the locale files and their test. */
export const SMARTDIM_CATALOG_KEYS: readonly string[] = [
  ...SMARTDIM_NOTE_TEMPLATES, ...WHERE_TEMPLATES, ...REMEDY_TEMPLATES, ...SELECT_TEMPLATES, ...SMARTDIM_PROMPT_TEMPLATES,
].map((t) => `${CTX}::${t}`);

const NUMBER = '(-?\\d+(?:\\.\\d+)?)';
const VALUE: Readonly<Record<string, string>> = {
  count: '(\\d+)', covered: '(\\d+)', callouts: '(\\d+)', holes: '(\\d+)', diameter: NUMBER, axis: '([XY])',
  where: '((?: \\(.+?\\))?)', remedy: '(.+?\\.)',
};

type Compiled = { template: string; names: string[]; prefix: RegExp; full: RegExp };

function compile(template: string): Compiled {
  const names: string[] = [];
  const source = template.split(/(\{\w+\})/).map((part, i) => {
    if (i % 2 === 0) return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const name = part.slice(1, -1);
    names.push(name);
    return VALUE[name] ?? '(.+?)';
  }).join('');
  return { template, names, prefix: new RegExp(`^${source}(?= |$)`), full: new RegExp(`^${source}$`) };
}

const NOTES = SMARTDIM_NOTE_TEMPLATES.map(compile);
const WHERE = WHERE_TEMPLATES.map(compile);
const REMEDY = REMEDY_TEMPLATES.map(compile);
const SELECT = SELECT_TEMPLATES.map(compile);

const tr = (text: string, lang: AppLanguage) => trUi(text, lang, CTX);
const fmt = (template: string, vars: Record<string, string>, lang: AppLanguage) => trFmt(template, vars, lang, CTX);

function fromList(list: readonly Compiled[], text: string, lang: AppLanguage): string | null {
  for (const c of list) {
    const m = c.full.exec(text);
    if (m) return fmt(c.template, Object.fromEntries(c.names.map((n, i) => [n, m[i + 1]])), lang);
  }
  return null;
}

function value(name: string, raw: string, lang: AppLanguage): string | null {
  if (name === 'remedy') return fromList(REMEDY, raw, lang);
  if (name !== 'where' || !raw) return raw;
  const inner = fromList(WHERE, raw.slice(2, -1), lang);
  return inner === null ? null : ` (${inner})`;
}

/** One or more partDimensions.ts notes joined by spaces, or null when any of them is unknown. */
export function smartDimNotes(text: string, lang: AppLanguage): string | null {
  if (lang === 'en' || !text) return null;
  const out: string[] = [];
  let rest = text;
  while (rest) {
    let best: { c: Compiled; m: RegExpExecArray } | null = null;
    for (const c of NOTES) {
      const m = c.prefix.exec(rest);
      if (m && (!best || m[0].length > best.m[0].length)) best = { c, m };
    }
    if (!best) return null;
    const vars: Record<string, string> = {};
    for (let i = 0; i < best.c.names.length; i++) {
      const v = value(best.c.names[i], best.m[i + 1], lang);
      if (v === null) return null;
      vars[best.c.names[i]] = v;
    }
    out.push(fmt(best.c.template, vars, lang));
    rest = rest.slice(best.m[0].length).replace(/^ /, '');
  }
  return out.join(' ');
}

const plural = (count: string, one: string, many: string, lang: AppLanguage) =>
  fmt(count === '1' ? one : many, { count }, lang);

const PREVIEW = /^(Preview(?: · Update partial dimensions)?) · (all visible|\d+ selected) · (From datum|auto|chain) · (\d+) dimensions?(?: · (\d+) centre lines?)?(?: · (\d+) warnings \(see history\))?(?: · (.+))?$/s;
const PICK_NEW = 'Select one part outline and its holes, then press Enter or choose Done to preview dimensions.';
const PICK = 'Click objects or draw a box around the outline and holes, then choose Done.';
const DONE = ' Choose Done after selecting.';

/** The SMARTDIM prompt in `lang`, or null to show it as written. */
export function smartDimPrompt(prompt: string, lang: AppLanguage): string | null {
  if (lang === 'en') return null;
  if (prompt === PICK_NEW) return tr(PICK_NEW, lang);
  if (prompt === PICK) return tr(PICK, lang);
  const select = fromList(SELECT, prompt, lang);
  if (select !== null) return select;
  if (prompt.endsWith(DONE)) {
    const note = smartDimNotes(prompt.slice(0, -DONE.length), lang);
    return note === null ? null : fmt('{note} Choose Done after selecting.', { note }, lang);
  }
  const m = PREVIEW.exec(prompt);
  if (!m) return null;
  const [, head, scope, method, dims, lines, warnings, first] = m;
  const parts = [
    tr(head, lang),
    scope === 'all visible' ? tr(scope, lang) : fmt('{count} selected', { count: scope.split(' ')[0] }, lang),
    tr(method, lang),
    plural(dims, '{count} dimension', '{count} dimensions', lang),
  ];
  if (lines !== undefined) parts.push(plural(lines, '{count} centre line', '{count} centre lines', lang));
  if (warnings) parts.push(fmt('{count} warnings (see history)', { count: warnings }, lang));
  // An unknown warning stays English; the rest of the prompt is still translated.
  if (first) parts.push(smartDimNotes(first, lang) ?? first);
  return parts.join(' · ');
}

const RESULT = /^Smart Dimension: (\d+) dimensions?(?:, (\d+) centre lines?)?\. Check references and other features\. Ctrl\+Z undoes\.$/;
const NOTHING_ADDED = ' Nothing added.';
const UNDO_FIRST = ' To change method, undo Smart Dimension first (Ctrl+Z if it was your last edit).';

/** A SMARTDIM history line in `lang`, or null when it is not one. */
export function smartDimHistoryLine(line: string, lang: AppLanguage): string | null {
  if (lang === 'en') return null;
  if (line === 'Smart Dimension cancelled.' || line === 'Choose Apply, Pick part, Auto, From datum (Baseline), Chain or Cancel.') {
    return tr(line, lang);
  }
  const select = fromList(SELECT, line, lang);
  if (select !== null) return select;
  const result = RESULT.exec(line);
  if (result) {
    const dimensions = plural(result[1], '{count} dimension', '{count} dimensions', lang);
    if (result[2] === undefined) {
      return fmt('Smart Dimension: {dimensions}. Check references and other features. Ctrl+Z undoes.', { dimensions }, lang);
    }
    return fmt('Smart Dimension: {dimensions}, {lines}. Check references and other features. Ctrl+Z undoes.', {
      dimensions,
      lines: plural(result[2], '{count} centre line', '{count} centre lines', lang),
    }, lang);
  }
  if (!line.startsWith('Smart Dimension: ')) return smartDimNotes(line, lang);
  let message = line.slice('Smart Dimension: '.length);
  const tips: string[] = [];
  if (message.endsWith(UNDO_FIRST)) {
    message = message.slice(0, -UNDO_FIRST.length);
    tips.unshift(tr(UNDO_FIRST.trim(), lang));
  }
  if (message.endsWith(NOTHING_ADDED)) {
    message = message.slice(0, -NOTHING_ADDED.length);
    tips.unshift(tr(NOTHING_ADDED.trim(), lang));
  }
  const notes = smartDimNotes(message, lang);
  return notes === null ? null : fmt('Smart Dimension: {message}', { message: [notes, ...tips].join(' ') }, lang);
}
