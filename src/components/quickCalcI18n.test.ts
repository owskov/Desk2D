import { describe, expect, it } from 'vitest';
import src from './Wave1ToolPanels.tsx?raw';
import en from '../locales/ui/en.json';
import da from '../locales/ui/da.json';

// A tr() key that is missing from the locale files falls back to English in every language.
describe('QuickCalc panel texts', () => {
  const panel = src.slice(src.indexOf('export const QuickCalcPanel'), src.indexOf('interface PurgePanelProps'));
  const keys = [...panel.matchAll(/tr\("([^"]+)"\)/g)].map((m) => m[1]);

  it('uses only keys that exist in the locale files', () => {
    expect(keys.length).toBeGreaterThan(10);
    expect(keys.filter((k) => !(k in en))).toEqual([]);
    expect(keys.filter((k) => !(k in da))).toEqual([]);
  });
});
