// startup-cleanup-sprog-01: a language picked in Quick setup while its texts still load is kept by every change.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { StartupPreferences } from '@core/startupPreferences';
import { QuickSetup, StartupFields } from './QuickSetup';

const prefs: StartupPreferences = {
  drawing: 'sample',
  units: 'mm',
  theme: 'dark',
  language: 'en',
  configured: false,
  welcomeConfirmed: false,
  hideWelcome: false,
};

type Field = { props: Record<string, unknown> };
/** The elements StartupFields renders, flattened, so their onChange handlers can be called directly. */
function fields(languageChoice: 'de' | null, onChange: (p: StartupPreferences) => void): Field[] {
  const out: Field[] = [];
  const walk = (node: unknown) => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== 'object' || !('props' in node)) return;
    const el = node as Field;
    out.push(el);
    walk(el.props.children);
  };
  walk(StartupFields({ value: prefs, onChange, languageChoice, compact: true }));
  return out;
}

describe('Quick setup language choice while loading', () => {
  it('the list shows the picked language while the texts stay in the loaded one', () => {
    const html = renderToStaticMarkup(createElement(QuickSetup, {
      value: prefs, manual: false, languageChoice: 'de',
      onChange: () => {}, onAccept: () => {}, onDismiss: () => {}, onSkip: () => {},
      usageCounterEnabled: false, onDisableUsage: () => {},
    }));
    expect(html).toMatch(/<option value="de" selected="">/);
    expect(html).toContain('Quick setup');
    expect(html).not.toContain('Schnelleinrichtung');
  });

  it('changing theme, units or the start drawing keeps the picked language', () => {
    const seen: StartupPreferences[] = [];
    const all = fields('de', (p) => seen.push(p));
    const selects = all.filter((f) => typeof f.props.onChange === 'function' && 'value' in f.props && !('type' in f.props));
    const theme = selects.find((f) => f.props.value === 'dark')!;
    (theme.props.onChange as (e: unknown) => void)({ target: { value: 'light' } });
    const units = selects.find((f) => f.props.value === 'mm')!;
    (units.props.onChange as (e: unknown) => void)({ target: { value: 'in' } });
    const chip = all.find((f) => f.props['data-testid'] === 'welcome-template-blank-mm')!;
    (chip.props.onClick as () => void)();
    expect(seen.map((p) => p.language)).toEqual(['de', 'de', 'de']);
    expect(seen[0].theme).toBe('light');
    expect(seen[1].units).toBe('in');
    // Without a language on its way, nothing changes.
    const plain: StartupPreferences[] = [];
    const t2 = fields(null, (p) => plain.push(p)).find((f) => f.props.value === 'dark')!;
    (t2.props.onChange as (e: unknown) => void)({ target: { value: 'light' } });
    expect(plain[0].language).toBe('en');
  });
});
