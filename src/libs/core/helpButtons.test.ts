import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadAppLanguage } from '@core/i18n';
import {
  HELP_PLACES,
  getHelpFunctions,
  groupHelpFunctions,
  placeAvailability,
  placeSteps,
  searchHelpFunctions,
  type HelpPlaceContext,
} from '@core/helpButtons';
import { HELP_EVERYDAY_WORDS } from '@core/helpEverydayWords';

const da: HelpPlaceContext = { lang: 'da', showPreviewFeatures: false };
const en: HelpPlaceContext = { lang: 'en', showPreviewFeatures: false };

beforeAll(async () => {
  await loadAppLanguage('da');
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const best = (q: string, ctx: HelpPlaceContext) => searchHelpFunctions(q, getHelpFunctions(ctx), ctx).best?.fn.id;

describe('F1 Help: every function with its button and where it sits', () => {
  it('opens with the functions ordered like the Ribbon: tab › group, then the other places', () => {
    const sections = groupHelpFunctions(getHelpFunctions(da), da);
    expect(sections[0].title).toBe('Start › Tegn');
    expect(sections[0].items[0].fn.id).toBe('LINE');
    const kinds = sections.map((s) => s.at);
    // Ribbon sections first, then Quick Access, File menu, status bar, right-click and »Only as a command«.
    expect(kinds.indexOf('qat')).toBeGreaterThan(kinds.lastIndexOf('ribbon'));
    expect(kinds.indexOf('file')).toBeGreaterThan(kinds.indexOf('qat'));
    expect(kinds.at(-1)).toBe('command');
    expect(sections.find((s) => s.at === 'command')?.title).toBe('Kun som kommando');
  });

  it('gives every function a button place or explains that it is only a command', () => {
    for (const ctx of [da, { ...da, showPreviewFeatures: true }]) {
      const fns = getHelpFunctions(ctx);
      expect(fns.length).toBeGreaterThan(250);
      for (const fn of fns) {
        const avail = placeAvailability(fn, ctx);
        if (fn.places.length === 0) expect(avail?.kind === 'command-only' || avail?.kind === 'hidden-tab', fn.id).toBe(true);
        else expect(placeSteps(fn.places[0], ctx, fn.name).length, fn.id).toBeGreaterThan(0);
      }
    }
  });

  it('finds the rail button on Annotate in Core and Preview, including the narrow menu', () => {
    for (const showPreviewFeatures of [false, true]) {
      const ctx = { ...da, showPreviewFeatures };
      const rail = searchHelpFunctions('skinne', getHelpFunctions(ctx), ctx).best?.fn;
      expect(rail?.id).toBe('MAKERAIL');
      expect(rail?.places[0]).toMatchObject({ at: 'ribbon', tab: 'annotate', narrowSlideId: 'ribbon-rooms-wiring-more' });
      expect(placeSteps(rail!.places[0], ctx, rail!.name)).toEqual(['Noter', 'Ledninger', 'Gør til skinne']);
    }
  });

  it('shows the Danish path to Fillet as Start › Redigér › Afrunding', () => {
    const fillet = getHelpFunctions(da).find((f) => f.id === 'FILLET')!;
    expect(placeSteps(fillet.places[0], da, fillet.name)).toEqual(['Start', 'Redigér', 'Afrunding']);
  });

  it('explains a hidden tab instead of a dead »Show on the Ribbon«', () => {
    // A function whose only buttons are on the Parametric tab.
    const onlyParametric = getHelpFunctions(da).find((f) => f.places.length > 0 && f.places.every((p) => p.tab === 'parametric'))!;
    expect(onlyParametric).toBeTruthy();
    const ctx: HelpPlaceContext = { ...da, hiddenTabs: ['parametric'] };
    const fn = getHelpFunctions(ctx).find((f) => f.id === onlyParametric.id)!;
    expect(fn.places).toEqual([]);
    expect(placeAvailability(fn, ctx)).toEqual({ kind: 'hidden-tab', tab: 'parametric' });
  });

  it('keeps Preview-only buttons out of the default (Core) help', () => {
    const preview = HELP_PLACES.filter((p) => p.mode === 'preview').map((p) => p.cmd);
    expect(preview.length).toBeGreaterThan(0);
    const core = getHelpFunctions(da);
    for (const cmd of preview) {
      const fn = core.find((f) => f.id === cmd);
      if (fn) expect(fn.places.some((p) => p.mode === 'preview'), cmd).toBe(false);
    }
  });

  it('answers the 8 searches from the user study with the right button first (Danish)', () => {
    expect(best('mål', da)).toBe('DIMLINEAR');
    expect(best('runde hjørner', da)).toBe('FILLET');
    expect(best('gem som dwg', da)).toBe('SAVEAS');
    expect(best('laser', da)).toBe('DXFOUT');
    expect(best('trim', da)).toBe('TRIM');
    expect(best('lag', da)).toBe('LAYER');
    expect(best('skravering', da)).toBe('HATCH');
    expect(best('udskriv pdf', da)).toBe('PLOT');
  });

  it('understands the same everyday words in English', () => {
    expect(best('round corners', en)).toBe('FILLET');
    expect(best('save as dwg', en)).toBe('SAVEAS');
    expect(best('dimension', en)).toBe('DIMLINEAR');
    expect(best('print pdf', en)).toBe('PLOT');
  });

  it('offers »Or did you mean« for an ambiguous word and keeps the rest folded', () => {
    const r = searchHelpFunctions('mål', getHelpFunctions(da), da);
    const alt = r.alternatives.map((h) => h.fn.id);
    expect(alt.length).toBeGreaterThan(0);
    expect(alt.length).toBeLessThanOrEqual(3);
    expect(alt).toContain('DIST');
    expect(r.more.length).toBeGreaterThan(0);
  });

  it('does not offer AI Chat or the AI agent connection in the browser edition (User Test R1)', () => {
    const preview = { ...da, showPreviewFeatures: true };
    expect(getHelpFunctions(preview).map((f) => f.id)).toContain('AICHAT');
    vi.stubGlobal('__FREE2DCAD_ENABLE_AI__', false);
    vi.stubGlobal('__DESK2D_ENABLE_MCP__', false);
    const ids = getHelpFunctions(preview).map((f) => f.id);
    for (const id of ['AICHAT', 'AICONNECT', 'AISCRIPT']) expect(ids).not.toContain(id);
    expect(searchHelpFunctions('ai chat', getHelpFunctions(preview), preview).best?.fn.id).not.toBe('AICHAT');
  });

  it('leaves out the AI agent and AI script where the app refuses them: MCP build in a plain browser (User Test R2)', () => {
    const preview = { ...da, showPreviewFeatures: true };
    vi.stubGlobal('__FREE2DCAD_ENABLE_AI__', false);
    vi.stubGlobal('__DESK2D_ENABLE_MCP__', true);
    const fns = getHelpFunctions(preview);
    for (const id of ['AICHAT', 'AICONNECT', 'AISCRIPT']) expect(fns.map((f) => f.id)).not.toContain(id);
    const hits = searchHelpFunctions('ai', fns, preview);
    for (const h of [hits.best, ...hits.alternatives, ...hits.more]) expect(['AICHAT', 'AICONNECT', 'AISCRIPT']).not.toContain(h?.fn.id);
  });

  it('finds the cleanup tools by the group name and everyday words (User Test R2)', () => {
    expect(best('oprydning', da)).toBe('PURGE');
    expect(best('ryd op', da)).toBe('PURGE');
    expect(best('cleanup', en)).toBe('PURGE');
    expect(best('clean up', en)).toBe('PURGE');
    const r = searchHelpFunctions('oprydning', getHelpFunctions(da), da);
    expect([r.best, ...r.alternatives].map((h) => h?.fn.id)).toContain('OVERKILL');
    // The group »Oprydning og opsætning« itself: Enheder og skala sits there too.
    expect([r.best, ...r.alternatives, ...r.more].map((h) => h?.fn.id)).toContain('UNITS');
    // An abbreviated button name (»DXF Laser-oprydn.«) still matches the whole word.
    const pv = { ...da, showPreviewFeatures: true };
    const p = searchHelpFunctions('oprydning', getHelpFunctions(pv), pv);
    expect([p.best, ...p.alternatives, ...p.more].map((h) => h?.fn.id)).toContain('LASERCLEAN');
  });

  it('has a slot for everyday words in all 13 languages', () => {
    expect(Object.keys(HELP_EVERYDAY_WORDS).sort()).toEqual(['da', 'de', 'en', 'es', 'fr', 'it', 'nl', 'no', 'pl', 'pt', 'sv', 'tr', 'zh']);
    const known = new Set(getHelpFunctions({ ...da, showPreviewFeatures: true }).map((f) => f.id));
    for (const [lang, words] of Object.entries(HELP_EVERYDAY_WORDS)) {
      for (const [phrase, cmds] of words) for (const c of cmds) expect(known.has(c), `${lang}: ${phrase} → ${c}`).toBe(true);
    }
  });
});
