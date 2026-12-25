/**
 * Vitest setup: Danish is a lazy chunk like every language except English. The app loads the chosen language
 * before it mounts (`main.tsx`), so tests start with the Danish catalog loaded, as the app does for a Danish user.
 */
import { loadAppLanguage } from '../libs/core/i18n';

await loadAppLanguage('da');
