import { trFmt, type AppLanguage } from './i18n';
import { historyPart, renderHistoryText } from './historyMessage';

// tekstfejl-samlekort-2 item 12: the prompt of the canvas placement after an annotation dialog (TABLE, TOLERANCE,
// FIELD …, engine/annotatePlacement.ts) in the UI language, in the command line and in the history. The command name
// and typed values stay as written. The object's name ("table (4×3)", "field "Part no."") uses the same catalog keys
// as the "Placed …" history line. A prompt with an unknown object name stays English, so no line is half translated.

export const PLACEMENT_CTX = 'placement';

/** English template → its regular expression. `{label}` is the command name, `{noun}` the object. */
const PROMPTS: ReadonlyArray<readonly [RegExp, string]> = [
  [/^([A-Z][A-Z0-9_]*): Click the edge for the arrow tip, or type x,y:$/, '{label}: Click the edge for the arrow tip, or type x,y:'],
  [/^([A-Z][A-Z0-9_]*): Click where the (.+) goes \(Esc cancels\):$/s, '{label}: Click where the {noun} goes (Esc cancels):'],
  [/^([A-Z][A-Z0-9_]*): Click to place the (.+) \(OSNAP on\), or type x,y\. Esc cancels:$/s,
    '{label}: Click to place the {noun} (OSNAP on), or type x,y. Esc cancels:'],
];

export const PLACEMENT_PROMPT_KEYS: readonly string[] = PROMPTS.map(([, key]) => key);

/** The placed object's name in `lang`, or null when it is not one of the names the placement uses. */
function nounText(noun: string, lang: AppLanguage): string | null {
  const table = /^(linked table|table) \((\d+)×(\d+)\)$/.exec(noun);
  if (table) {
    const vars = { rows: table[2], cols: table[3] };
    return renderHistoryText(historyPart(table[1] === 'linked table' ? 'linked table ({rows}×{cols})' : 'table ({rows}×{cols})', vars), lang);
  }
  const field = /^field "(.*)"$/s.exec(noun);
  if (field) return renderHistoryText(historyPart('field "{field}"', { field: field[1] }), lang);
  // "object" (a placement without a name) has no caller; its catalog value is written for another sentence.
  if (noun === 'GD&T frame') return renderHistoryText(historyPart(noun), lang);
  return null;
}

/** A placement prompt (or the history line that repeats it) in `lang`; null for any other text. */
export function placementPromptText(text: string, lang: AppLanguage): string | null {
  if (lang === 'en') return null;
  for (const [re, key] of PROMPTS) {
    const m = re.exec(text);
    if (!m) continue;
    const noun = m[2] === undefined ? '' : nounText(m[2], lang);
    if (noun === null) return null;
    return trFmt(key, { label: m[1], noun }, lang, PLACEMENT_CTX);
  }
  return null;
}
