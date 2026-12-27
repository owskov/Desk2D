import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { HELP_EVERYDAY_WORDS } from './helpEverydayWords';
import { COMMAND_CATALOG } from './commands';
import { FEATURE_REGISTRY, isCommandVisibleInUi } from './featureRegistry';
import {
  getHelpFunctions,
  missingInThisEdition,
  searchHelpFunctions,
  searchHelpFunctionsWithPreview,
  type HelpPlaceContext,
} from './helpButtons';
import { loadAppLanguage, SUPPORTED_APP_LANGUAGES } from './i18n';

beforeAll(async () => {
  for (const lang of SUPPORTED_APP_LANGUAGES) {
    await loadAppLanguage(lang);
  }
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const mixedCase = (s: string) =>
  s.length <= 1 ? s.toLowerCase() : s[0].toUpperCase() + s.slice(1).toLowerCase();

const caseVariant = (s: string, index: number): string => {
  const mode = index % 3;
  if (mode === 0) return s.toUpperCase();
  if (mode === 1) return s.toLowerCase();
  return mixedCase(s);
};

describe('F1 Help: exact command name and alias always wins across all 13 languages', () => {
  it('every registry command and alias ranks that exact command #1 with Preview ON (all 13 languages, case-insensitive)', () => {
    const regCmds = new Set(FEATURE_REGISTRY.flatMap((g) => g.commands));
    const catalogNames = new Set(COMMAND_CATALOG.map((c) => c.name));
    expect(regCmds).toEqual(catalogNames);

    const failures: string[] = [];
    for (let li = 0; li < SUPPORTED_APP_LANGUAGES.length; li++) {
      const lang = SUPPORTED_APP_LANGUAGES[li];
      const ctx: HelpPlaceContext = { lang, showPreviewFeatures: true };
      const fns = getHelpFunctions(ctx);
      for (let ci = 0; ci < COMMAND_CATALOG.length; ci++) {
        const cmd = COMMAND_CATALOG[ci];
        if (missingInThisEdition(cmd.name)) continue;
        const tokens = Array.from(new Set([cmd.name, ...cmd.aliases]));
        for (let ti = 0; ti < tokens.length; ti++) {
          const variant = caseVariant(tokens[ti], li + ci + ti);
          const withPreview = searchHelpFunctionsWithPreview(variant, fns, ctx);
          if (withPreview.best?.fn.id !== cmd.name || withPreview.top?.fn.id !== cmd.name || withPreview.previewPromoted) {
            failures.push(`${lang} Preview=ON "${variant}" (want ${cmd.name}) => ${withPreview.top?.fn.id ?? 'NONE'}`);
          }
        }
      }
    }
    expect(failures, `Preview ON exact-match failures (${failures.length}):\n${failures.slice(0, 30).join('\n')}`).toEqual([]);
  }, 60000);

  it('every registry command and alias ranks that exact command #1 with Preview OFF, and Preview-only tools never lose to a Core tool', () => {
    const failures: string[] = [];
    for (let li = 0; li < SUPPORTED_APP_LANGUAGES.length; li++) {
      const lang = SUPPORTED_APP_LANGUAGES[li];
      const ctx: HelpPlaceContext = { lang, showPreviewFeatures: false };
      const coreFns = getHelpFunctions(ctx);
      const coreIds = new Set(coreFns.map((f) => f.id));
      const previewExtra = getHelpFunctions({ ...ctx, showPreviewFeatures: true }).filter((f) => !coreIds.has(f.id));
      for (let ci = 0; ci < COMMAND_CATALOG.length; ci++) {
        const cmd = COMMAND_CATALOG[ci];
        if (missingInThisEdition(cmd.name)) continue;
        const isCore = isCommandVisibleInUi(cmd.name, false);
        const tokens = Array.from(new Set([cmd.name, ...cmd.aliases]));
        for (let ti = 0; ti < tokens.length; ti++) {
          const variant = caseVariant(tokens[ti], li + ci + ti + 1);
          const res = searchHelpFunctionsWithPreview(variant, coreFns, ctx, previewExtra);
          if (res.top?.fn.id !== cmd.name) {
            failures.push(
              `${lang} Preview=OFF "${variant}" (want ${cmd.name}${isCore ? '' : '[PREVIEW]'}) => ${res.top?.fn.id ?? 'NONE'}`,
            );
            continue;
          }
          if (isCore) {
            if (res.previewPromoted || res.best?.fn.id !== cmd.name) {
              failures.push(`${lang} Preview=OFF Core "${variant}" promoted preview or missed best`);
            }
          } else {
            if (!res.previewPromoted || res.best !== null || res.previewHits[0]?.fn.id !== cmd.name) {
              failures.push(
                `${lang} Preview=OFF Preview "${variant}" (want promoted ${cmd.name} with best=null) => promoted=${res.previewPromoted} best=${res.best?.fn.id ?? 'null'}`,
              );
            }
          }
        }
      }
    }
    expect(failures, `Preview OFF exact-match failures (${failures.length}):\n${failures.slice(0, 30).join('\n')}`).toEqual([]);
  }, 60000);

  it('case-insensitivity holds for uppercase, lowercase, and mixed case on key commands and aliases', () => {
    for (const lang of ['en', 'da', 'pt', 'tr'] as const) {
      for (const showPreviewFeatures of [false, true]) {
        const ctx: HelpPlaceContext = { lang, showPreviewFeatures };
        const fns = getHelpFunctions(ctx);
        for (const [tok, want] of [
          ['SPLITPARTS', 'SPLITPARTS'],
          ['SPLIT', 'SPLITPARTS'],
          ['ID', 'ID'],
          ['MEASURE', 'MEASURE'],
          ['ZOOM', 'ZOOM'],
          ['SAVE', 'SAVE'],
          ['UNDO', 'UNDO'],
          ['U', 'UNDO'],
          ['CUT', 'CUTCLIP'],
          ['PAR', 'PARAMETERS'],
          ['LAS', 'LAYERSTATE'],
          ['SPE', 'SPLINEDIT'],
          ['TOLERANCE', 'TOLERANCE'],
          ['LASERCLEAN', 'LASERCLEAN'],
        ] as const) {
          for (const variant of [tok.toUpperCase(), tok.toLowerCase(), mixedCase(tok)]) {
            const res = searchHelpFunctionsWithPreview(variant, fns, ctx);
            expect(res.top?.fn.id, `${lang} preview=${showPreviewFeatures} "${variant}"`).toBe(want);
          }
        }
      }
    }
  });

  it('SPLITPARTS (all 13 languages, Preview OFF) promotes SPLITPARTS with no Core best answer and no REGEN noise', () => {
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      const ctx: HelpPlaceContext = { lang, showPreviewFeatures: false };
      const coreFns = getHelpFunctions(ctx);
      for (const q of ['SPLITPARTS', 'splitparts', 'SplitParts', '  splitparts  ']) {
        const res = searchHelpFunctionsWithPreview(q, coreFns, ctx);
        expect(res.top?.fn.id, `${lang} "${q}"`).toBe('SPLITPARTS');
        expect(res.previewPromoted, `${lang} "${q}"`).toBe(true);
        expect(res.best, `${lang} "${q}" must not show a Core tool as Best answer`).toBeNull();
        expect(res.previewHits[0]?.fn.id, `${lang} "${q}"`).toBe('SPLITPARTS');
        expect(res.alternatives.map((h) => h.fn.id), `${lang} "${q}" must not suggest REGEN`).not.toContain('REGEN');
      }
    }
  });

  it('browser edition still excludes AI commands even on exact name/alias search', () => {
    vi.stubGlobal('__FREE2DCAD_ENABLE_AI__', false);
    vi.stubGlobal('__DESK2D_ENABLE_MCP__', false);
    for (const showPreviewFeatures of [false, true]) {
      const ctx: HelpPlaceContext = { lang: 'en', showPreviewFeatures };
      const fns = getHelpFunctions(ctx);
      for (const q of ['AICHAT', 'AICONNECT', 'AISCRIPT']) {
        const res = searchHelpFunctionsWithPreview(q, fns, ctx);
        const all = [res.top, res.best, ...res.previewHits, ...res.alternatives, ...res.more]
          .filter((h): h is NonNullable<typeof h> => Boolean(h))
          .map((h) => h.fn.id);
        expect(all, `browser ${showPreviewFeatures} "${q}"`).not.toContain(q);
      }
    }
  });

  it('shows Split Parts first for its everyday phrases with Preview off', () => {
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      const ctx: HelpPlaceContext = { lang, showPreviewFeatures: false };
      const core = getHelpFunctions(ctx);
      for (const [phrase, commands] of HELP_EVERYDAY_WORDS[lang]) {
        if (commands[0] !== 'SPLITPARTS') continue;
        const result = searchHelpFunctionsWithPreview(phrase, core, ctx);
        expect(result.top?.fn.id, lang + ' ' + phrase).toBe('SPLITPARTS');
        expect(result.previewPromoted).toBe(true);
        expect(result.best).toBeNull();
      }
    }
  });

  it('ordinary non-exact everyday words keep their Core answers', () => {
    const da: HelpPlaceContext = { lang: 'da', showPreviewFeatures: false };
    const en: HelpPlaceContext = { lang: 'en', showPreviewFeatures: false };
    const daFns = getHelpFunctions(da);
    const enFns = getHelpFunctions(en);

    expect(searchHelpFunctionsWithPreview('pdf', daFns, da).top?.fn.id).toBe('PLOT');
    expect(searchHelpFunctionsWithPreview('pdf', enFns, en).top?.fn.id).toBe('PLOT');
    expect(searchHelpFunctionsWithPreview('skraveringsgab', daFns, da).top?.fn.id).toBe('HATCHLEAKS');
    expect(searchHelpFunctionsWithPreview('skraver', daFns, da).top?.fn.id).toBe('HATCH');
    expect(searchHelpFunctionsWithPreview('skravering', daFns, da).top?.fn.id).toBe('HATCH');
    expect(searchHelpFunctionsWithPreview('laser', daFns, da).top?.fn.id).toBe('DXFOUT');
    expect(searchHelpFunctionsWithPreview('laser', enFns, en).top?.fn.id).toBe('DXFOUT');
    expect(searchHelpFunctionsWithPreview('oprydning', daFns, da).top?.fn.id).toBe('PURGE');
    expect(searchHelpFunctionsWithPreview('cleanup', enFns, en).top?.fn.id).toBe('PURGE');
    expect(searchHelpFunctionsWithPreview('mål', daFns, da).top?.fn.id).toBe('DIMLINEAR');
    expect(searchHelpFunctionsWithPreview('runde hjørner', daFns, da).top?.fn.id).toBe('FILLET');
    expect(searchHelpFunctionsWithPreview('fortryd', daFns, da).top?.fn.id).toBe('UNDO');
  });
});
