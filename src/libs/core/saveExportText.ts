import { trFmt, type AppLanguage } from './i18n';

/** History line after a DWG copy left out hidden objects, in every UI language. */
export function dwgOmittedText(count: number, lang: AppLanguage): string {
  return trFmt('DWG omits {v0} hidden object(s).', { v0: count }, lang);
}

/** Notice when DUPLICATETAB copies a tab whose block edit (BEDIT) is not saved yet, in every UI language. */
export function duplicatePendingBlockText(blockName: string, lang: AppLanguage): string {
  return trFmt('The copy does not include the unsaved edit of block "{v0}". Save the block (BSAVE), then duplicate again.', { v0: blockName }, lang);
}
