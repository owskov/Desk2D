import type { AppLanguage } from '@core/index';
import { trFmt, trUi } from '@core/i18n';

// Properties supplies its own hint because committing an edit moves focus to the command line.
export function dockCloseTitle(panelName: string, lang: AppLanguage, keys = trUi('Esc in the panel', lang)): string {
  return trFmt('Close {v0} ({v1})', { v0: panelName, v1: keys }, lang);
}
