import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { _resetAppUpdaterForTest, checkForAppUpdates, initAppUpdater } from '../libs/core/appUpdater';
import { loadAppLanguage, SUPPORTED_APP_LANGUAGES, UI_TRANSLATIONS } from '../libs/core/i18n';
import { UiLanguageProvider } from './UiLanguageContext';
import { UpdateDialog } from './UpdateDialog';

it('explains an unidentified Windows installation in every UI language without a website request', async () => {
  _resetAppUpdaterForTest();
  const fetchFn = vi.fn();
  const noop = () => {};
  try {
    initAppUpdater({
      currentVersion: '1.0.0', runtime: 'tauri', platform: 'windows', storage: null,
      tauriInvoke: async () => { throw new Error('Host unavailable'); },
      fetchFn, startupDelayMs: Infinity,
    });
    const updateState = await checkForAppUpdates({ manual: true });
    expect(updateState.status).toBe('error');
    for (const uiLang of SUPPORTED_APP_LANGUAGES) {
      expect(await loadAppLanguage(uiLang), uiLang).toBe(true);
      const dialog = createElement(UpdateDialog, {
        updateState, uiLang, hasUnsavedWork: false, onClose: noop, onCheckNow: noop,
        onApplyUpdate: noop, onSkipVersion: noop, onChangeMode: noop,
      });
      const html = renderToStaticMarkup(createElement(UiLanguageProvider, { lang: uiLang, children: dialog }));
      const alert = html.match(/data-testid="update-error-card">([\s\S]*?)<\/div>/)?.[1];
      expect(alert, uiLang).toBeTruthy();
      expect(alert, uiLang).not.toContain('INSTALLATION_TYPE_UNAVAILABLE');
      const text = UI_TRANSLATIONS[uiLang]['update.dialog.errorInstallationType'];
      expect(text, uiLang).toBeTruthy();
      expect(alert, uiLang).toContain(renderToStaticMarkup(createElement('p', { className: 'update-status-sub' }, text)));
    }
    expect(fetchFn).not.toHaveBeenCalled();
  } finally {
    _resetAppUpdaterForTest();
  }
});
