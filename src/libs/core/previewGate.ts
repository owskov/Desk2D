/**
 * The Command Line's Preview gate: a Preview command typed while Preview is off does not start. A short notice explains
 * it and offers one click that turns Preview on and then starts the command. The check is `getPreviewGateForCommand`
 * in featureRegistry.ts, so the registry stays the single source of truth.
 *
 * History lines and the notice are kept in English (canonical) and translated when shown, so a later language switch
 * updates them too (`previewGateHistoryLine` is called from `commandHistoryLine`).
 */
import { type AppLanguage, formatUi, trFmt, trUi } from './i18n';
import { FEATURE_REGISTRY, type FeatureGroupSpec, getFeatureGroupLabel } from './featureRegistry';

export const PREVIEW_GATE_BUTTON = 'Turn on Preview';
const LOG_TEMPLATE =
  '{cmd} is a Preview feature ({group}). Preview is turned off: click “Turn on Preview”, or turn on “Show Preview / Experimental Features” in Settings.';
const SUMMARY_TEMPLATE = 'Preview feature: {group}. Preview is turned off.';

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const templateRe = (template: string) =>
  new RegExp(`^${escapeRe(template).replace('\\{cmd\\}', '(\\S+)').replace('\\{group\\}', '(.+)')}$`);
const LOG_RE = templateRe(LOG_TEMPLATE);
const SUMMARY_RE = templateRe(SUMMARY_TEMPLATE);
const SPEC_BY_LABEL = new Map<string, FeatureGroupSpec>(FEATURE_REGISTRY.map((spec) => [spec.label, spec]));

/** History line (English) for a Preview command that was typed while Preview is off. */
export function previewGateLogLine(cmd: string, spec: Pick<FeatureGroupSpec, 'label'>): string {
  return formatUi(LOG_TEMPLATE, { cmd, group: spec.label });
}

/** Short notice text (English) shown next to the command name, above the Command Line. */
export function previewGateSummary(spec: Pick<FeatureGroupSpec, 'label'>): string {
  return formatUi(SUMMARY_TEMPLATE, { group: spec.label });
}

export function previewGateButtonLabel(lang: AppLanguage): string {
  return trUi(PREVIEW_GATE_BUTTON, lang);
}

/** Translate a Preview gate history line or notice for display; `null` when the line is not one of them. */
export function previewGateHistoryLine(line: string, lang: AppLanguage): string | null {
  const log = LOG_RE.exec(line);
  if (log) {
    const spec = SPEC_BY_LABEL.get(log[2]);
    return spec ? trFmt(LOG_TEMPLATE, { cmd: log[1], group: getFeatureGroupLabel(spec, lang) }, lang) : null;
  }
  const summary = SUMMARY_RE.exec(line);
  if (summary) {
    const spec = SPEC_BY_LABEL.get(summary[1]);
    return spec ? trFmt(SUMMARY_TEMPLATE, { group: getFeatureGroupLabel(spec, lang) }, lang) : null;
  }
  return null;
}
