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

  it('starts a new user on a blank sheet in the chosen units (nybegynder-emne-02)', () => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined });
    vi.stubGlobal('window', {});
    vi.stubGlobal('navigator', {language: 'en'});
    expect(readStartupPreferences()).toMatchObject({drawing: 'blank-mm', units: 'mm', configured: false});
    useStorage({units: 'in'});
    expect(readStartupPreferences()).toMatchObject({drawing: 'blank-in', units: 'in'});
    useStorage({units: 'cm'});
    expect(readStartupPreferences()).toMatchObject({drawing: 'blank', units: 'cm'});
  });

  it('keeps every saved start drawing, the sample floor plan included', () => {
    useStorage({configured: true, drawing: 'sample', units: 'mm'});
    expect(readStartupPreferences().drawing).toBe('sample');
    useStorage({configured: true, drawing: 'workshop-part-mm', units: 'mm'});
    expect(readStartupPreferences().drawing).toBe('workshop-part-mm');
    useStorage({configured: true, drawing: 'floorplan', units: 'mm'});
    expect(readStartupPreferences().drawing).toBe('sample');
  });

  it('requires explicit booleans to suppress the dialog or the pulse', () => {
    useStorage({hideWelcome: 'false', welcomeConfirmed: 1});
    expect(readStartupPreferences()).toMatchObject({hideWelcome: false, welcomeConfirmed: false});
  });
});
