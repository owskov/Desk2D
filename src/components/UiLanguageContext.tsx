import React, { createContext, useContext, useMemo, useSyncExternalStore } from 'react';
import {
  type AppLanguage,
  DEFAULT_APP_LANGUAGE,
  formatUi,
  getAppLocaleRevision,
  subscribeAppLocale,
  trFmt,
  trUi,
  tUi,
} from '@core/i18n';

export interface UiI18nContextValue {
  readonly lang: AppLanguage;
  readonly localeRev: number;
  readonly t: (key: string, fallback?: string) => string;
  readonly tFmt: (key: string, vars: Record<string, string | number>, fallback?: string) => string;
  readonly tr: (text: string, ctx?: string) => string;
  readonly trFmt: (template: string, vars: Record<string, string | number>, ctx?: string) => string;
  readonly setLanguage?: (lang: AppLanguage) => void;
}

const DEFAULT_VALUE: UiI18nContextValue = {
  lang: DEFAULT_APP_LANGUAGE,
  localeRev: 0,
  t: (key, fallback) => tUi(key, DEFAULT_APP_LANGUAGE, fallback),
  tFmt: (key, vars, fallback) => formatUi(tUi(key, DEFAULT_APP_LANGUAGE, fallback), vars),
  tr: (text, ctx) => trUi(text, DEFAULT_APP_LANGUAGE, ctx),
  trFmt: (template, vars, ctx) => trFmt(template, vars, DEFAULT_APP_LANGUAGE, ctx),
};

const UiLanguageContext = createContext<UiI18nContextValue>(DEFAULT_VALUE);

export const UiLanguageProvider: React.FC<{
  lang: AppLanguage;
  onChangeLanguage?: (lang: AppLanguage) => void;
  children: React.ReactNode;
}> = ({ lang, onChangeLanguage, children }) => {
  const localeRev = useSyncExternalStore(subscribeAppLocale, getAppLocaleRevision, getAppLocaleRevision);
  const value = useMemo<UiI18nContextValue>(
    () => ({
      lang,
      localeRev,
      t: (key: string, fallback?: string) => tUi(key, lang, fallback),
      tFmt: (key: string, vars: Record<string, string | number>, fallback?: string) =>
        formatUi(tUi(key, lang, fallback), vars),
      tr: (text: string, ctx?: string) => trUi(text, lang, ctx),
      trFmt: (template: string, vars: Record<string, string | number>, ctx?: string) =>
        trFmt(template, vars, lang, ctx),
      setLanguage: onChangeLanguage,
    }),
    [lang, localeRev, onChangeLanguage],
  );
  return <UiLanguageContext.Provider value={value}>{children}</UiLanguageContext.Provider>;
};

export function useUiI18n(): UiI18nContextValue {
  return useContext(UiLanguageContext);
}
