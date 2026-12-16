import type { CadUnit } from './types';
import {
  APP_LANGUAGE_STORAGE_KEY,
  detectBrowserAppLanguage,
  readAppLanguage,
  writeAppLanguage,
  type AppLanguage,
} from './i18n';

export interface StartupPreferences {
  drawing: 'blank' | 'sample';
  units: CadUnit;
  theme: 'dark' | 'light';
  language: AppLanguage;
  // Older versions also set configured on Skip and on unrelated theme changes.
  configured: boolean;
  welcomeConfirmed: boolean;
  hideWelcome: boolean;
}

const key = 'desk2d_startup_v1';
export const startupUnits: CadUnit[] = ['mm', 'in', 'cm', 'm', 'ft'];

export function readStartupPreferences(): StartupPreferences {
  let prefs: Partial<StartupPreferences> = {};
  let language = readAppLanguage();
  try {
    prefs = JSON.parse(localStorage.getItem(key) ?? '{}') ?? {};
    if (!localStorage.getItem(APP_LANGUAGE_STORAGE_KEY)) {
      language = detectBrowserAppLanguage();
    }
  } catch { /* Settings are optional on restricted devices. */ }
  return {
    drawing: prefs.drawing === 'blank' ? 'blank' : 'sample',
    units: startupUnits.find(u => u === prefs.units) ?? 'mm',
    theme: prefs.theme === 'light' ? 'light' : 'dark',
    language,
    configured: prefs.configured === true,
    welcomeConfirmed: prefs.welcomeConfirmed === true,
    hideWelcome: prefs.hideWelcome === true,
  };
}

export function saveStartupPreferences({ language, ...prefs }: StartupPreferences) {
  writeAppLanguage(language);
  try { localStorage.setItem(key, JSON.stringify(prefs)); } catch { /* Keep the in-session choice. */ }
}
