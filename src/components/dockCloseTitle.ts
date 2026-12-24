import type { AppLanguage } from '@core/index';
import { trFmt, trUi } from '@core/i18n';

/**
 * One tooltip for the ✕ of every side panel (Layers, Properties, QuickCalc and the other tool panels,
 * Symbol Library): "Close <panel name> (Esc in the panel[ · shortcut])". The ✕, Esc in the panel and the panel's
 * Ribbon button all close it the same way, so the tooltip names the panel the way its button does and says
 * where Esc works (Esc in the drawing cancels the command and the selection, as in other CAD programs).
 */
export function dockCloseTitle(panelName: string, lang: AppLanguage, shortcut?: string): string {
  const keys = trUi('Esc in the panel', lang) + (shortcut ? ` · ${shortcut}` : '');
  return trFmt('Close {v0} ({v1})', { v0: panelName, v1: keys }, lang);
}
