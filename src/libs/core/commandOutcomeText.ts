import { type AppLanguage } from './i18n';
import { commandHistoryLine } from './commandDisplay';
import { catalogTemplateText } from './commandPromptText';

// UT bank-f-033-02 F9: the result toast above the command line stayed English while the same result in the
// history was translated. A toast shows the engine's English summary without the command name, e.g.
// "Removed 6 unused layer(s) and 0 unused block(s)." for the history line "PURGE: Removed …". So the toast uses the
// translation of the summary itself, or else the translation of its history line with the command name taken off.
// A toast follows each history line as soon as that line is translated, and there is one catalog for both.
// A toast without a history twin has its own `toast.*` key, with the placeholders of the prompt keys
// (commandPromptText.ts): numbers become {v0}, {v1} …, a style name stays as written in {t0}.

/** English toast template → catalog key. The English catalog value is the template itself. */
export const TOAST_KEYS: ReadonlyArray<readonly [key: string, template: string]> = [
  ['toast.purge.none', 'No unused layers or blocks found.'],
  // oversaet-prompter-rest: the Text Styles and Dimension Styles panels (Wave1ToolPanels).
  ['toast.style.appliedOne', 'Applied text style "{t0}" to {v0} text object'],
  ['toast.style.applied', 'Applied text style "{t0}" to {v0} text objects'],
  ['toast.dimstyle.appliedOne', 'Applied dim style "{t0}" to {v0} dimension'],
  ['toast.dimstyle.applied', 'Applied dim style "{t0}" to {v0} dimensions'],
  // friktion-smartdim-join-01: SMARTDIM 0-new-dimensions canvas banner.
  ['toast.smartdim.alreadyInPlace', 'All dimensions for this part are already in place.'],
  ['toast.trim.one', 'Trimmed 1 segment.'],
  ['toast.trim.many', 'Trimmed {v0} segments.'],
  ['toast.extend.one', 'Extended 1 segment.'],
  ['toast.extend.many', 'Extended {v0} segments.'],
];

function catalogToast(summary: string, lang: AppLanguage): string | null {
  return catalogTemplateText(summary, TOAST_KEYS, lang);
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
