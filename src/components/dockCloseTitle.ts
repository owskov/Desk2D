import type { AppLanguage } from '@core/index';
import { trFmt } from '@core/i18n';

/**
 * One tooltip for the ✕ of every side panel (Layers, Properties, QuickCalc and the other tool panels,
 * Symbol Library): "Close <panel name> (<keys>)". The ✕, Esc in the panel and the panel's Ribbon button all
 * close it the same way, so the tooltip names the panel the way its button does and lists the keys.
 */
export function dockCloseTitle(panelName: string, lang: AppLanguage, keys = 'Esc'): string {
  return trFmt('Close {v0} ({v1})', { v0: panelName, v1: keys }, lang);
}
