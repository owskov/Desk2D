import { beforeAll, describe, expect, it } from 'vitest';
import { APP_LANGUAGES, type AppLanguage, loadAppLanguage, trUi } from '@core/i18n';
import { HELP_PLACES, type HelpPlace, type HelpPlaceField, type HelpPlacesData, placeText } from '@core/helpButtons';
import agentOnDisk from '@core/helpAgentPlace.json';
import placesOnDisk from '@core/helpPlaces.json';
import { collectButtons, contextMenuFromSource, type SeenButton } from './ribbonInventory';
import canvasSource from './CadCanvas.tsx?raw';

/**
 * F1 Help shows each function's button and where it sits. Its data (src/libs/core/helpPlaces.json) is
 * generated here from the real Ribbon, Quick Access bar, File menu, status bar and right-click menu in all
 * 13 languages, Preview off and on, wide and narrow. If the Ribbon changes, this test fails until the
 * data is regenerated: UPDATE_HELP_PLACES=1 npx vitest run src/components/helpPlaces.test.ts
 */
/** Relative to the repository root, where Vitest runs. */
const DATA = 'src/libs/core/helpPlaces.json';
const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
const nodeFs = 'node:fs'; // node-only module, kept out of the browser type set
const LANGS = APP_LANGUAGES.map((l) => l.code) as AppLanguage[];
const FIELDS: HelpPlaceField[] = ['group', 'slide', 'narrowSlide', 'label'];

type Draft = Omit<HelpPlace, 'mode' | 'order'>;

const keyOf = (b: { cmd: string; at: string; tab?: string }) => `${b.at}|${b.tab ?? ''}|${b.cmd}`;

/** Attach narrow-window slide-outs: the n-th occurrence of a command on a tab in the wide and narrow render. */
function withNarrow(wide: SeenButton[], narrow: SeenButton[]): Array<SeenButton & { narrowSlide?: string; narrowSlideId?: string }> {
  const seen = new Map<string, number>();
  const narrowBy = new Map<string, SeenButton[]>();
  for (const b of narrow) narrowBy.set(keyOf(b), [...(narrowBy.get(keyOf(b)) ?? []), b]);
  return wide.map((b) => {
    const k = keyOf(b);
    const n = seen.get(k) ?? 0;
    seen.set(k, n + 1);
    const nb = narrowBy.get(k)?.[n];
    return nb && nb.slideId && nb.slideId !== b.slideId ? { ...b, narrowSlide: nb.slide, narrowSlideId: nb.slideId } : b;
  });
}

function contextPlaces(): SeenButton[] {
  return contextMenuFromSource(canvasSource).map((x) => ({ cmd: x.cmd, at: 'context' as never, label: x.label }));
}

function drafts(preview: boolean): Draft[] {
  const en = withNarrow(collectButtons('en', preview, false), collectButtons('en', preview, true));
  const ctx = contextPlaces();
  const base: Draft[] = [...en, ...ctx].map((b) => {
    const d: Draft = { cmd: b.cmd, at: b.at as HelpPlace['at'], label: b.label };
    for (const k of ['tab', 'group', 'slide', 'slideId', 'narrowSlide', 'narrowSlideId', 'icon', 'large'] as const) {
      const v = (b as unknown as Record<string, unknown>)[k];
      if (v !== undefined && v !== '') (d as Record<string, unknown>)[k] = v;
    }
    return d;
  });
  for (const lang of LANGS) {
    if (lang === 'en') continue;
    const seen = [...withNarrow(collectButtons(lang, preview, false), collectButtons(lang, preview, true)),
      ...ctx.map((c) => ({ ...c, label: trUi(c.label, lang) }))];
    expect(seen.map(keyOf), `${lang}: same buttons in the same order as English`).toEqual(base.map(keyOf));
    seen.forEach((b, i) => {
      const d = base[i];
      for (const f of FIELDS) {
        const shown = (b as unknown as Record<string, unknown>)[f] as string | undefined;
        if (!d[f] && !shown) continue;
        if (placeText({ ...d, mode: 'both', order: [0, 0] }, f, lang, {}) === (shown ?? '')) continue;
        d.l10n = d.l10n ?? {};
        d.l10n[lang] = { ...(d.l10n[lang] ?? {}), [f]: shown ?? '' };
      }
    });
  }
  return base;
}

/** Move overrides into one table per language; keep a per-place one only where the same English text differs. */
function hoist(places: HelpPlace[]): HelpPlacesData {
  const text: HelpPlacesData['text'] = {};
  for (const lang of LANGS) {
    const seen = new Map<string, Set<string>>();
    for (const p of places) for (const f of FIELDS) {
      const v = p.l10n?.[lang]?.[f];
      if (v === undefined) continue;
      const k = p[f] as string;
      seen.set(k, (seen.get(k) ?? new Set()).add(v));
    }
    const table: Record<string, string> = {};
    for (const [k, vs] of seen) if (vs.size === 1) table[k] = [...vs][0];
    if (Object.keys(table).length === 0) continue;
    text[lang] = table;
    for (const p of places) {
      const own = p.l10n?.[lang];
      if (!own) continue;
      for (const f of FIELDS) if (own[f] !== undefined && table[p[f] as string] === own[f]) delete own[f];
      if (Object.keys(own).length === 0) delete p.l10n![lang];
    }
  }
  for (const p of places) if (p.l10n && Object.keys(p.l10n).length === 0) delete p.l10n;
  return { text, places };
}

function build(): HelpPlacesData {
  const core = drafts(false);
  const prev = drafts(true);
  const sig = (d: Draft) => JSON.stringify(d);
  const coreIdx = new Map<string, number[]>();
  core.forEach((d, i) => coreIdx.set(sig(d), [...(coreIdx.get(sig(d)) ?? []), i]));
  const used = new Set<number>();
  const places: HelpPlace[] = prev.map((d, pi) => {
    const ci = (coreIdx.get(sig(d)) ?? []).find((i) => !used.has(i));
    if (ci !== undefined) used.add(ci);
    return { ...d, mode: ci !== undefined ? 'both' : 'preview', order: [ci ?? -1, pi] };
  });
  core.forEach((d, ci) => {
    if (!used.has(ci)) places.push({ ...d, mode: 'core', order: [ci, -1] });
  });
  return hoist(places);
}

describe('F1 Help button places match the real Ribbon, menus and status bar', () => {
  let built: HelpPlacesData;
  beforeAll(async () => {
    for (const l of LANGS) await loadAppLanguage(l);
    built = build();
    if (env.UPDATE_HELP_PLACES) {
      const fs = (await import(/* @vite-ignore */ nodeFs)) as { writeFileSync: (p: string, d: string) => void };
      fs.writeFileSync(DATA, JSON.stringify(built, null, 1) + '\n');
    }
  }, 120_000);

  it('helpPlaces.json is what the Ribbon shows today (regenerate with UPDATE_HELP_PLACES=1)', () => {
    expect(HELP_PLACES.length, 'helpPlaces.json is empty').toBeGreaterThan(200);
    if (env.UPDATE_HELP_PLACES) return;
    expect(JSON.parse(JSON.stringify(placesOnDisk))).toEqual(JSON.parse(JSON.stringify(built)));
  });

  // Keep the installed app's Preview button in a separate module so browser builds can omit it.
  it('uses the installed Ribbon for the agent tutorials', async () => {
    const button = (lang: AppLanguage) => withNarrow(
      collectButtons(lang, true, false, true), collectButtons(lang, true, true, true),
    ).find(p => p.at === 'ribbon' && p.cmd === 'AICONNECT')!;
    const place: HelpPlace = { ...button('en'), mode: 'preview', order: [-1, 0] };
    for (const lang of LANGS) {
      const shown = button(lang);
      for (const field of FIELDS) expect(placeText(place, field, lang)).toBe(shown[field] ?? '');
    }
    if (env.UPDATE_HELP_PLACES) {
      const fs = (await import(/* @vite-ignore */ nodeFs)) as { writeFileSync: (p: string, d: string) => void };
      fs.writeFileSync('src/libs/core/helpAgentPlace.json', JSON.stringify(place, null, 1) + '\n');
    } else {
      expect(agentOnDisk).toEqual(place);
    }
  }, 30_000);

  // core-find-scripts-01 (user test): F1 said "Only as a command" for tools that are on the Ribbon in Core mode.
  it('Find Blocks and Scripts & Macros have a Ribbon place with Preview off', () => {
    for (const cmd of ['FINDBLOCKS', 'SCRIPT', 'APPLOAD', 'JSRUN', 'ALIASEDIT']) {
      const p = HELP_PLACES.find((x) => x.cmd === cmd && x.at === 'ribbon');
      expect(p?.mode, cmd).toBe('both');
    }
  });

  it('every place resolves to the text on the button in all 13 languages', () => {
    for (const p of built.places) for (const lang of LANGS) {
      expect(placeText(p, 'label', lang, built.text).length, `${p.cmd} ${lang}`).toBeGreaterThanOrEqual(p.at === 'qat' && !p.label ? 0 : 1);
    }
  });

  it('knows where Fillet, Save As, OSNAP, Move and Sketch sit', () => {
    const find = (cmd: string, at: HelpPlace['at']) => built.places.find((p) => p.cmd === cmd && p.at === at);
    const fillet = find('FILLET', 'ribbon')!;
    expect([fillet.tab, placeText(fillet, 'group', 'da', built.text), placeText(fillet, 'label', 'da', built.text)]).toEqual(['home', 'Redigér', 'Afrunding']);
    expect(placeText(find('SAVEAS', 'file')!, 'label', 'da', built.text)).toBe('Gem som…');
    expect(find('OSNAP', 'status')).toBeTruthy();
    expect(find('MOVE', 'context')).toBeTruthy();
    expect(find('SKETCH', 'ribbon')?.slideId).toBe('ribbon-draw-more');
  });
});
