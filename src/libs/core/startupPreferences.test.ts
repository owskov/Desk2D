import { afterEach, describe, expect, it, vi } from 'vitest';
import { readStartupPreferences, saveStartupPreferences } from './startupPreferences';

function useStorage(initial: Record<string, unknown> = {}) {
  const data = new Map([['desk2d_startup_v1', JSON.stringify(initial)]]);
  const localStorage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
  };
  vi.stubGlobal('localStorage', localStorage);
  vi.stubGlobal('window', {localStorage});
  vi.stubGlobal('navigator', {language: 'en'});
}

describe('welcome preferences', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('keeps legacy drawing defaults without treating Skip as confirmation or opt-out', () => {
    useStorage({configured: true, drawing: 'blank', units: 'in', theme: 'light'});
    expect(readStartupPreferences()).toMatchObject({
      configured: true, drawing: 'blank', units: 'in', theme: 'light',
      welcomeConfirmed: false, hideWelcome: false,
    });
  });

  it('retains the confirmation when startup visibility changes', () => {
    useStorage();
    const prefs = {...readStartupPreferences(), configured: true, welcomeConfirmed: true, language: 'da' as const};
    for (const hideWelcome of [false, true, false]) {
      saveStartupPreferences({...prefs, hideWelcome});
      expect(readStartupPreferences()).toEqual({...prefs, hideWelcome});
    }
  });

  it('requires explicit booleans to suppress the dialog or the pulse', () => {
    useStorage({hideWelcome: 'false', welcomeConfirmed: 1});
    expect(readStartupPreferences()).toMatchObject({hideWelcome: false, welcomeConfirmed: false});
  });
});
