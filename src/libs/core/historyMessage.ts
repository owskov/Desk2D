import { UI_TRANSLATIONS, type AppLanguage } from './i18n';

// oversaet-rest-kommandoer-01: the history lines the command files write (v3/v4/v5 commands, power edit, blocks and
// xrefs, symbols, sheets and CAM). The engine keeps writing English, so scripts, MCP and tests read the same text.
// A fixed line is looked up as it is. A line with values is written with `historyLine`: it returns the same English
// text and remembers the key and values, so the history can show the line again in any UI language, also after a
// language switch. Command names, typed keywords, numbers and names users gave are values and stay as written.
// Lines with a count get a singular and a plural key. The keys live under the `cmd.history::` prefix.

export const HISTORY_CTX = 'cmd.history';
export type HistoryValue = string | number | HistoryText;
type Vars = Readonly<Record<string, HistoryValue>>;

/** A translatable part of a history line: a catalog key with its values (which may be parts themselves). */
export class HistoryText {
  constructor(readonly key: string, readonly vars: Vars = {}) {}
  toString(): string {
    return renderHistoryText(this, 'en');
  }
}

function translatedKey(key: string, lang: AppLanguage): string {
  if (lang === 'en' || /^(\{p\d+\}(, |; | · |)?)+$/.test(key)) return key;
  const value = UI_TRANSLATIONS[lang]?.[`${HISTORY_CTX}::${key}`];
  return typeof value === 'string' && value ? value : key;
}

export function renderHistoryText(text: HistoryText, lang: AppLanguage): string {
  return translatedKey(text.key, lang).replace(/\{(\w+)\}/g, (all, name: string) => {
    if (!Object.prototype.hasOwnProperty.call(text.vars, name)) return all;
    const value = text.vars[name];
    return value instanceof HistoryText ? renderHistoryText(value, lang) : String(value);
  });
}

/** A part of a line, e.g. an optional note. */
export const historyPart = (key: string, vars?: Vars): HistoryText => new HistoryText(key, vars);
/** A part with a count: the singular key for 1, else the plural key. `{count}` is filled in. */
export const historyCount = (count: number, one: string, other: string, vars?: Vars): HistoryText =>
  new HistoryText(count === 1 ? one : other, { count, ...vars });

// The lines written in this session, by their English text. Bounded; the oldest line falls back to English.
const WRITTEN = new Map<string, HistoryText>();
const MAX_WRITTEN = 5000;

function remember(text: HistoryText): string {
  const english = renderHistoryText(text, 'en');
  WRITTEN.delete(english);
  WRITTEN.set(english, text);
  if (WRITTEN.size > MAX_WRITTEN) WRITTEN.delete(WRITTEN.keys().next().value as string);
  return english;
}

/** The English history line for `key` with its values; the history shows it in the UI language. */
export const historyLine = (key: string, vars?: Vars): string => remember(new HistoryText(key, vars));
/** The English text of a part (e.g. a phrase a prompt shows as {w1}); a prompt can show it in the UI language too. */
export const historyWordText = (text: HistoryText): string => remember(text);
/** As `historyLine`, with the singular key for a count of 1 and the plural key otherwise. */
export const historyLineCount = (count: number, one: string, other: string, vars?: Vars): string =>
  remember(historyCount(count, one, other, vars));

/** A line the command files wrote with historyLine/historyLineCount, in `lang` (null: not such a line). */
export function writtenHistoryLine(line: string, lang: AppLanguage): string | null {
  if (lang === 'en') return null;
  const written = WRITTEN.get(line);
  return written ? renderHistoryText(written, lang) : null;
}

/** A fixed line of the command files with a `cmd.history::` catalog key, in `lang` (null: no such key). */
export function commandFileHistoryLine(line: string, lang: AppLanguage): string | null {
  if (lang === 'en') return null;
  const written = writtenHistoryLine(line, lang);
  if (written !== null) return written;
  const key = `${HISTORY_CTX}::${line}`;
  if (!Object.prototype.hasOwnProperty.call(UI_TRANSLATIONS.en, key)) return null;
  return translatedKey(line, lang);
}

/** Parts joined by `separator` (", " by default); each part is shown in the UI language. */
export function historyJoin(parts: readonly HistoryValue[], separator = ', '): HistoryText {
  const vars: Record<string, HistoryValue> = {};
  parts.forEach((part, i) => { vars[`p${i}`] = part; });
  return new HistoryText(parts.map((_, i) => `{p${i}}`).join(separator), vars);
}
