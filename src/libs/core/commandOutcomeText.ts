import { tUi, type AppLanguage } from './i18n';
import { commandHistoryLine } from './commandDisplay';

// UT bank-f-033-02 F9: the result toast above the command line stayed English while the same result in the
// history was translated. A toast shows the engine's English summary without the command name, e.g.
// "Removed 6 unused layer(s) and 0 unused block(s)." for the history line "PURGE: Removed …". So the toast uses the
// translation of the summary itself, or else the translation of its history line with the command name taken off.
// A toast follows each history line as soon as that line is translated, and there is one catalog for both.
// A toast without a history twin has its own `toast.*` key; numbers in it become {v0}, {v1} …

/** English toast template → catalog key. The English catalog value is the template itself. */
export const TOAST_KEYS: ReadonlyArray<readonly [key: string, template: string]> = [
  ['toast.purge.none', 'No unused layers or blocks found.'],
];
const KEY_BY_TEMPLATE: ReadonlyMap<string, string> = new Map(TOAST_KEYS.map(([key, template]) => [template, key]));
const NUMBER = /-?\d+(?:\.\d+)?/g;

function catalogToast(summary: string, lang: AppLanguage): string | null {
  const values: string[] = [];
  const key = KEY_BY_TEMPLATE.get(summary.replace(NUMBER, (value) => `{v${values.push(value) - 1}}`));
  return key ? tUi(key, lang).replace(/\{v(\d+)\}/g, (match, i: string) => values[Number(i)] ?? match) : null;
}

const HISTORY_HEAD = (cmd: string) => new RegExp(`^${cmd.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*[:：]\\s*`);

/** The summary of a result toast in the UI language. */
export function commandOutcomeText(cmd: string, summary: string, lang: AppLanguage): string {
  if (lang === 'en' || !summary) return summary;
  const own = commandHistoryLine(summary, lang);
  if (own !== summary) return own;
  const line = `${cmd}: ${summary}`;
  const history = commandHistoryLine(line, lang);
  if (history === line) return catalogToast(summary, lang) ?? summary;
  const head = HISTORY_HEAD(cmd);
  return head.test(history) ? history.replace(head, '') : history;
}
