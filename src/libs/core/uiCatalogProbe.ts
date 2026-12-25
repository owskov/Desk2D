/**
 * Every text the UI can produce from the UI catalog, for one language: key lookups, phrase lookups, the bilingual
 * helper and the command history lines. Used to prove that trimming the English catalog at build time
 * (uiCatalogTrim.ts) changes no text — by the unit test and, in test builds only, by Suite 08 on the built app.
 */
import { UI_TRANSLATIONS, loadAppLanguage, trBi, trUi, tUi, type AppLanguage } from './i18n';
import { identityUiText } from './uiCatalogTrim';
import { commandHistoryLine } from './commandDisplay';
import { commandFileHistoryLine } from './historyMessage';
import { appHistoryLine } from './appHistoryText';
import { openedDetails } from './historyRestText';

const HISTORY_PREFIXES = ['cmd.history::', 'app.history::', 'log::', 'opened::'];

export function renderUiCatalog(keys: readonly string[], lang: AppLanguage): string[] {
  const out: string[] = [];
  for (const key of keys) {
    const text = identityUiText(key);
    out.push(tUi(key, lang), trUi(key, lang), trUi(text, lang), trBi(text, `da:${text}`, lang));
    if (lang !== 'en' && HISTORY_PREFIXES.some((p) => key.startsWith(p))) {
      out.push(commandHistoryLine(text, lang), String(commandFileHistoryLine(text, lang)), String(appHistoryLine(text, lang)));
      if (key.startsWith('opened::')) out.push(openedDetails(` [${text}]`, lang));
    }
  }
  return out;
}

export interface UiCatalogProbeResult {
  loaded: boolean;
  keys: number;
  shippedEnglishEntries: number;
  texts: number;
  differences: number;
  examples: string[];
}

/**
 * Renders every key of the full source catalog with the catalog this build ships, then again with the full English
 * catalog put back, and reports every text that differs. The shipped catalog is restored afterwards.
 */
export async function probeShippedUiCatalog(lang: AppLanguage, fullEnglish: Record<string, string>): Promise<UiCatalogProbeResult> {
  const loaded = await loadAppLanguage(lang);
  const keys = Object.keys(fullEnglish);
  const en = UI_TRANSLATIONS.en;
  const shippedEnglishEntries = Object.keys(en).length;
  const shipped = renderUiCatalog(keys, lang);
  const added = keys.filter((k) => !Object.prototype.hasOwnProperty.call(en, k));
  for (const k of added) en[k] = fullEnglish[k];
  let full: string[];
  try {
    full = renderUiCatalog(keys, lang);
  } finally {
    for (const k of added) delete en[k];
  }
  const examples: string[] = [];
  let differences = 0;
  for (let i = 0; i < full.length; i++) {
    if (full[i] === shipped[i]) continue;
    differences++;
    if (examples.length < 5) examples.push(`${JSON.stringify(full[i])} → ${JSON.stringify(shipped[i])}`);
  }
  if (full.length !== shipped.length) differences++;
  return { loaded, keys: keys.length, shippedEnglishEntries, texts: full.length, differences, examples };
}
