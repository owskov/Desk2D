import { beforeAll, describe, expect, it } from 'vitest';
import {
  buildBom,
  createBlankDocument,
  createId,
  loadAppLanguage,
  planAudit,
  reloadXrefEntity,
  SUPPORTED_APP_LANGUAGES,
  type CadDocument,
} from '@core/index';
import { getHelpFunctions, placeAvailability, type HelpPlaceContext } from '@core/helpButtons';
import { cutListToTableEntity, generateWoodworkingCutList } from '@niche/index';
import { startCommand } from '../engine/commandRunner';
import glossary from '../locales/glossary.json';
import zhLocale from '../locales/ui/zh.json';
import nestingDialogSrc from './NestingDialog.tsx?raw';
import sheetsDialogSrc from './SheetsDialog.tsx?raw';

function makeDocWithZeroLine(): CadDocument {
  const doc = createBlankDocument('test');
  return {
    ...doc,
    entities: [
      {
        id: createId(),
        type: 'line',
        layer: '0',
        color: 'BYLAYER',
        linetype: 'BYLAYER',
        lineweight: -1,
        ltscale: 1,
        p1: { x: 10, y: 20 },
        p2: { x: 10, y: 20 },
      },
    ],
  };
}

function makeDocWithPanel(): CadDocument {
  const doc = createBlankDocument('panel');
  return {
    ...doc,
    entities: [
      {
        id: createId(),
        type: 'polyline',
        layer: '0',
        color: 'BYLAYER',
        linetype: 'BYLAYER',
        lineweight: -1,
        ltscale: 1,
        closed: true,
        vertices: [
          { x: 0, y: 0 },
          { x: 200, y: 0 },
          { x: 200, y: 100 },
          { x: 0, y: 100 },
        ],
      },
    ],
  };
}

describe('Help UI fixes & tekstfejl-samlekort-3 regressions', () => {
  beforeAll(async () => {
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      await loadAppLanguage(lang);
    }
  });

  it('A: conditional File menu items VERSIONS and AUTOSAVERESTORE report unavailable when not present in menu', () => {
    const ctx: HelpPlaceContext = {
      lang: 'en',
      showPreviewFeatures: false,
      hasDrawingVersions: false,
      hasAutosave: false,
    };
    const fns = getHelpFunctions(ctx);
    const versions = fns.find((f) => f.id === 'VERSIONS')!;
    const autosave = fns.find((f) => f.id === 'AUTOSAVERESTORE')!;
    expect(placeAvailability(versions, ctx)?.kind).toBe('conditional-unavailable');
    expect(placeAvailability(autosave, ctx)?.kind).toBe('conditional-unavailable');
  });

  it('B1: planAudit localizes detail lines for non-English languages', () => {
    const doc = makeDocWithZeroLine();
    for (const lang of ['da', 'de', 'fr'] as const) {
      const plan = planAudit(doc, lang);
      const texts = [...plan.repairs, ...plan.deletions].map((i) => i.text).join('\n');
      expect(texts.length).toBeGreaterThan(0);
      expect(texts, `${lang} still has English zero-length text`).not.toContain('has zero length');
      expect(texts, `${lang} still has English "on layer"`).not.toContain('on layer');
    }
  });

  it('B2: HATCH command exposes a Pattern option chip', () => {
    const doc = createBlankDocument('hatch-test');
    const res = startCommand('HATCH', doc, new Set());
    expect(res.nextState?.options?.some((o) => o.label === 'Pattern' && (o.keyword === 'P' || o.keyword === 'PATTERN'))).toBe(true);
  });

  it('B4: glossary.json has corrected DE and IT terms', () => {
    expect(glossary.terms.explode.de).toBe('Auflösen');
    expect(glossary.terms.extension.de).toBe('Verlängerung');
    expect(glossary.terms.insertion.de).toBe('Einfügepunkt');
    expect(glossary.terms.endpoint.it).toBe('Punto finale');
  });

  it('B6b: PERSISTSEL output has no Rhino-style wording', () => {
    const doc = createBlankDocument('persistsel-test');
    const res = startCommand('PERSISTSEL', doc, new Set());
    expect(res?.logs?.join(' ') ?? '').not.toMatch(/rhino/i);
  });

  it('B9: reloadXrefEntity updates fileName and name when reloaded from a renamed file', () => {
    const base = createBlankDocument('host');
    const xrefId = createId();
    const doc: CadDocument = {
      ...base,
      entities: [
        {
          id: xrefId,
          type: 'xref',
          layer: '0',
          color: 'BYLAYER',
          linetype: 'BYLAYER',
          lineweight: -1,
          ltscale: 1,
          name: 'old-plan',
          fileName: 'old-plan.dxf',
          position: { x: 0, y: 0 },
          scaleX: 1,
          scaleY: 1,
          rotation: 0,
          opacity: 1,
          loaded: true,
          entities: [],
        },
      ],
    };
    const fresh = createBlankDocument('new-plan');
    const updated = reloadXrefEntity(doc, xrefId, fresh, 'new-plan.dxf');
    const xr = updated.entities.find((e) => e.id === xrefId);
    expect(xr?.type === 'xref' && xr.fileName).toBe('new-plan.dxf');
    expect(xr?.type === 'xref' && xr.name).toBe('new-plan');
  });

  it('B11: zh.json has no stray 己 typo outside 自己', () => {
    const bad = Object.entries(zhLocale as Record<string, string>).filter(([, v]) => /(?<!自)己/.test(v));
    expect(bad).toEqual([]);
  });

  it('B13: cutListToTableEntity and buildBom localize headers in Swedish (not English)', () => {
    const doc = makeDocWithPanel();
    const report = generateWoodworkingCutList(doc);
    const tbl = cutListToTableEntity(report, doc, { x: 0, y: 0 }, 'sv');
    expect(tbl.cells[0][0]).not.toBe('Part');
    expect(tbl.cells[0][3]).not.toMatch(/^Length /);
    expect(tbl.title).not.toMatch(/^Cut list /);

    const bom = buildBom(doc, { lang: 'sv' });
    const labels = bom.columns.map((c) => c.label);
    expect(labels).not.toContain('Item');
    expect(labels).not.toContain('Qty');
    expect(labels).not.toContain('Layer');
  });

  it('B16 & B17: NestingDialog aria-label does not conflict with Done and SheetsDialog avoids duplicate (A3) (A3)', () => {
    expect(nestingDialogSrc).not.toContain('aria-label={__tr("Close Options")}');
    expect(sheetsDialogSrc).not.toContain("{modelOnly ? t('Whole model', 'Hele modellen') : l.name} ({l.paperSize})");
  });
});
