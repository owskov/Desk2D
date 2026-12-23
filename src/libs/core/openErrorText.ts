import { trFmt, trUi, type AppLanguage } from './i18n';
import type { DiagnosticErrorSource } from './diagnostics';

/** The sentence in the error-report banner that follows a failed open, save or other error, in every UI language (F-032). */
export function errorReportOfferText(source: DiagnosticErrorSource, lang: AppLanguage): string {
  return trUi(source === 'import'
    ? 'Error while opening a file. Send an error report? You can review it before sending.'
    : source === 'export'
      ? 'Error while saving/exporting. Send an error report? You can review it before sending.'
      : 'Error. Send an error report? You can review it before sending.', lang);
}

/**
 * The notice for a DXF that needs more memory than the app can use (F-032). English keeps the
 * engine's own message; the catalog key repeats that wording so every other UI language gets it translated.
 */
export function dxfTooLargeText(fileName: string, englishMessage: string, lang: AppLanguage): string {
  if (lang === 'en') return englishMessage;
  return trFmt('"{v0}" is too large to open on this device: it needs more memory than the app can use. Nothing was changed. Close other open drawings (or restart Desk2D) and try again. If it still does not open, split the drawing, purge unused blocks/layers (PURGE) or export only the needed area/layers.', { v0: fileName }, lang);
}
