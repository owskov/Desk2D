import { beforeAll, describe, expect, it } from 'vitest';
import {
  CadDocument,
  createBlankDocument,
  createId,
} from '@core/index';
import { COMMAND_CATALOG, localizeCommandMeta } from '@core/commands';
import { getHelpFunctions, searchHelpFunctions, type HelpPlaceContext } from '@core/helpButtons';
import { APP_LANGUAGES, loadAppLanguage, loadHelpLocale, trUi, type AppLanguage } from '@core/i18n';
import { searchHelpContent } from '@core/helpContent';
import {
  analyzeSplitParts,
  applySplitTextCleanupToDocument,
  createDefaultSplitProfile,
  parsePartMetadataFromTexts,
  resolveSplitPartsForExport,
} from './partSplitter';

function baseProps(_doc: CadDocument, layer = '0') {
  return {
    layer,
    color: '#ffffff',
    linetype: 'BYLAYER' as const,
    lineweight: 0.25,
    ltscale: 1,
    visible: true,
    locked: false,
  };
}

function addRect(doc: CadDocument, x: number, y: number, w: number, h: number, layer = '0'): string {
  const id = createId();
  doc.entities.push({
    ...baseProps(doc, layer),
    id,
    type: 'polyline',
    closed: true,
    vertices: [
      { x, y },
      { x: x + w, y },
      { x: x + w, y: y + h },
      { x, y: y + h },
    ],
  });
  return id;
}

function addCircle(doc: CadDocument, cx: number, cy: number, r: number, layer = '0'): string {
  const id = createId();
  doc.entities.push({
    ...baseProps(doc, layer),
    id,
    type: 'circle',
    center: { x: cx, y: cy },
    radius: r,
  });
  return id;
}

function addText(doc: CadDocument, x: number, y: number, text: string, layer = '0', height = 5): string {
  const id = createId();
  doc.entities.push({
    ...baseProps(doc, layer),
    id,
    type: 'text',
    position: { x, y },
    text,
    height,
    rotation: 0,
    align: 'left',
  });
  return id;
}

/** Synthetic order sheet matching K1 from UX review: 460x260 border on layer 0, 6 parts with holes, sheet material note. */
function makeOrderSheetDoc(): CadDocument {
  const doc = createBlankDocument('Ordreblad_4471', 'mm');
  // Outer sheet border on layer 0 (no BORDER layer name)
  addRect(doc, 0, 0, 460, 260, '0');
  // Sheet-wide note near top edge (must apply to all parts without own material/thickness, NOT attach to D-103 alone)
  addText(doc, 20, 242, 'Orderblad 4471 · 3 mm stål', '0', 6);

  // Row 1: 3 parts with holes
  addRect(doc, 20, 145, 110, 75, '0');
  addCircle(doc, 45, 182, 8, '0');
  addCircle(doc, 105, 182, 8, '0');
  addText(doc, 25, 134, 'D-101 (2 st)', '0', 5);

  addRect(doc, 175, 145, 110, 75, '0');
  addCircle(doc, 230, 182, 12, '0');
  addText(doc, 180, 134, 'D-102 (4 st) Alu 5mm', '0', 5);

  addRect(doc, 330, 145, 110, 75, '0');
  addCircle(doc, 385, 182, 10, '0');
  addText(doc, 335, 134, 'D-103', '0', 5);

  // Row 2: 3 parts with holes
  addRect(doc, 20, 30, 110, 75, '0');
  addCircle(doc, 75, 67, 9, '0');
  addText(doc, 25, 18, 'D-104 (2 st)', '0', 5);

  addRect(doc, 175, 30, 110, 75, '0');
  addCircle(doc, 205, 67, 6, '0');
  addCircle(doc, 255, 67, 6, '0');
  addText(doc, 180, 18, 'P-104 (2 pcs)', '0', 5);

  addRect(doc, 330, 30, 110, 75, '0');
  addCircle(doc, 385, 67, 8, '0');
  addText(doc, 335, 18, 'D-106 3x', '0', 5);

  return doc;
}

describe('SPLITPARTS order-sheet reading (splitparts-ordreblad-01)', () => {
  it('1) holds out order-sheet border frame by default, keeps holes inside their parts, and restores frame in 1 click', () => {
    const doc = makeOrderSheetDoc();
    const profile = createDefaultSplitProfile();
    const analysis = analyzeSplitParts(doc, profile);

    // 6 real parts (never 13 with frame + loose holes)
    expect(analysis.parts.length).toBe(6);
    expect(analysis.frames.length).toBeGreaterThanOrEqual(1);
    const borderFrame = analysis.frames[0];
    expect(borderFrame.ignored).toBe(true);

    const byName = new Map(analysis.parts.map((p) => [p.parsed.partName, p]));
    expect(byName.get('D-101')?.holeCount).toBe(2);
    expect(byName.get('D-102')?.holeCount).toBe(1);
    expect(byName.get('D-103')?.holeCount).toBe(1);
    expect(byName.get('D-104')?.holeCount).toBe(1);
    expect(byName.get('P-104')?.holeCount).toBe(2);
    expect(byName.get('D-106')?.holeCount).toBe(1);

    // 1-click re-include restores the frame as a part
    const restored = analyzeSplitParts(doc, profile, {
      overrides: { frameIgnoreOverrides: { [borderFrame.id]: false } },
    });
    expect(restored.frames.find((f) => f.id === borderFrame.id)?.ignored).toBe(false);
    expect(restored.parts.some((p) => Math.abs(p.width - 460) < 1 && Math.abs(p.height - 260) < 1)).toBe(true);
  });

  it('1b) never mistakes a standalone plate with holes and hole callouts for a drawing frame', () => {
    const doc = createBlankDocument('StandalonePlateWithHoles', 'mm');
    addRect(doc, 0, 0, 240, 140, '0');
    addCircle(doc, 30, 30, 8, '0');
    addCircle(doc, 210, 30, 8, '0');
    addCircle(doc, 30, 110, 8, '0');
    addCircle(doc, 210, 110, 8, '0');
    addRect(doc, 90, 50, 60, 40, '0');
    addText(doc, 22, 16, 'Ø16', '0', 4);
    addText(doc, 202, 16, 'Ø16', '0', 4);
    addText(doc, 100, 20, 'D-104 (2 st)', '0', 5);
    addText(doc, 100, 120, '3 mm stål', '0', 5);

    const analysis = analyzeSplitParts(doc, createDefaultSplitProfile());
    expect(analysis.parts.length).toBe(1);
    expect(analysis.parts[0].holeCount).toBe(5);
    expect(analysis.frames.filter((f) => f.ignored).length).toBe(0);
    expect(analysis.parts[0].parsed.partName).toBe('D-104');
    expect(analysis.parts[0].parsed.quantity).toBe(2);
  });

  it('2) parses part name and quantity across all 13 app languages without breaking steel grades like St 37', () => {
    const profile = createDefaultSplitProfile();
    const parseOne = (text: string) =>
      parsePartMetadataFromTexts([{ rawText: text, cleanText: text }], profile, 1);

    const cases: Array<[string, string, number]> = [
      ['D-104 (2 st)', 'D-104', 2],
      ['P-104 (2 pcs)', 'P-104', 2],
      ['D-104 2x', 'D-104', 2],
      ['D-104 3×', 'D-104', 3],
      ['D-104\nAntal: 2', 'D-104', 2],
      ['D-104 (4 stk)', 'D-104', 4],
      ['B-201 (3 Stk.)', 'B-201', 3],
      ['B-202 Menge: 5', 'B-202', 5],
      ['B-203 (6 Stück)', 'B-203', 6],
      ['P-301 (2 uds)', 'P-301', 2],
      ['P-302 Cantidad: 4', 'P-302', 4],
      ['P-303 (3 piezas)', 'P-303', 3],
      ['P-401 (2 pièces)', 'P-401', 2],
      ['P-402 Qté : 5', 'P-402', 5],
      ['P-403 Quantité: 3', 'P-403', 3],
      ['P-501 (2 pz)', 'P-501', 2],
      ['P-502 Quantità: 4', 'P-502', 4],
      ['P-503 (3 pezzi)', 'P-503', 3],
      ['P-601 (2 stuks)', 'P-601', 2],
      ['P-602 Aantal: 6', 'P-602', 6],
      ['D-701 Antall: 3', 'D-701', 3],
      ['P-801 (2 szt.)', 'P-801', 2],
      ['P-802 Ilość: 5', 'P-802', 5],
      ['P-901 (2 pçs)', 'P-901', 2],
      ['P-902 Quantidade: 4', 'P-902', 4],
      ['P-903 (3 peças)', 'P-903', 3],
      ['P-1001 (2 adet)', 'P-1001', 2],
      ['P-1002 Miktar: 4', 'P-1002', 4],
      ['P-1101 (2件)', 'P-1101', 2],
      ['P-1102 数量：3', 'P-1102', 3],
      ['P-1103（4个）', 'P-1103', 4],
    ];

    for (const [input, expectedName, expectedQty] of cases) {
      const parsed = parseOne(input);
      expect(parsed.partName, `name for "${input}"`).toBe(expectedName);
      expect(parsed.quantity, `qty for "${input}"`).toBe(expectedQty);
      expect(parsed.quantityMatched, `quantityMatched for "${input}"`).toBe(true);
      expect(parsed.ambiguities ?? [], `no ambiguity for "${input}"`).toHaveLength(0);
    }

    // Steel grade St 37 / St. 52 must remain material, never quantity 37/52
    const st37 = parseOne('B-10 St 37 5mm');
    expect(st37.material).toMatch(/St\s*37/i);
    expect(st37.quantity).toBe(1);
    expect(st37.quantityMatched).toBe(false);
  });

  it('2b) flags ambiguous part text so the dialog can ask instead of guessing', () => {
    const profile = createDefaultSplitProfile();
    const parseTexts = (list: string[]) =>
      parsePartMetadataFromTexts(list.map((t) => ({ rawText: t, cleanText: t })), profile, 1);

    // Bare parenthesized number without unit: "D-104 (2)" -> quantity 2 OR part of name?
    const bareParen = parseTexts(['D-104 (2)']);
    expect(bareParen.ambiguities?.length).toBeGreaterThanOrEqual(1);
    expect(bareParen.ambiguities?.[0].options.some((o) => o.quantity === 2 && o.partName === 'D-104')).toBe(true);
    expect(bareParen.ambiguities?.[0].options.some((o) => o.quantity === 1 && o.partName === 'D-104 (2)')).toBe(true);

    // Conflicting quantities on the same part
    const conflictQty = parseTexts(['D-104 (2 st)', '4x']);
    expect(conflictQty.ambiguities?.some((a) => a.field === 'quantity')).toBe(true);

    // Conflicting materials on the same part
    const conflictMat = parseTexts(['D-104 S235', '304L']);
    expect(conflictMat.ambiguities?.some((a) => a.field === 'material')).toBe(true);
  });

  it('3) applies sheet-wide material and thickness note to all parts while per-part values win', () => {
    const doc = makeOrderSheetDoc();
    const profile = createDefaultSplitProfile();
    const analysis = analyzeSplitParts(doc, profile);

    const byName = new Map(analysis.parts.map((p) => [p.parsed.partName, p]));
    // 5 parts without own material/thickness inherit "stål" and "3mm" from "Orderblad 4471 · 3 mm stål"
    for (const name of ['D-101', 'D-103', 'D-104', 'P-104', 'D-106']) {
      const part = byName.get(name);
      expect(part, `part ${name} exists`).toBeDefined();
      expect(part!.parsed.material.toLowerCase()).toBe('stål');
      expect(part!.parsed.thickness).toBe('3mm');
    }
    // D-102 has its own "Alu 5mm" -> own material & thickness win!
    expect(byName.get('D-102')?.parsed.material).toMatch(/Alu/i);
    expect(byName.get('D-102')?.parsed.thickness).toBe('5mm');

    // Sheet note stays unassigned (not attached only to D-103, not deleted on cleanup)
    const sheetNote = analysis.texts.find((t) => t.cleanText.includes('Orderblad 4471'));
    expect(sheetNote).toBeDefined();
    expect(sheetNote?.assignedPartId).toBeNull();
    expect(analysis.unassignedTextIds).toContain(sheetNote!.id);

    const cleaned = applySplitTextCleanupToDocument(doc, analysis, profile);
    expect(cleaned.doc.entities.some((e) => e.type === 'text' && e.text.includes('Orderblad 4471'))).toBe(true);

    // Total pieces across all 6 parts: 2 + 4 + 1 + 2 + 2 + 3 = 14
    const resolved = resolveSplitPartsForExport(doc, analysis, profile);
    const totalPieces = resolved.filter((r) => r.enabled).reduce((s, r) => s + r.quantity, 0);
    expect(resolved.length).toBe(6);
    expect(totalPieces).toBe(14);
  });
});

describe('5) F1 Help search for SPLITPARTS & distinct UNGROUP/SPLITPARTS labels across all 13 languages', () => {
  const langs = APP_LANGUAGES.map((l) => l.code) as AppLanguage[];

  beforeAll(async () => {
    for (const lang of langs) {
      await loadAppLanguage(lang);
      await loadHelpLocale(lang);
    }
  });

  it('UNGROUP and SPLITPARTS never share the same label or button prefix in any of the 13 languages', () => {
    const ungroupMeta = COMMAND_CATALOG.find((c) => c.name === 'UNGROUP')!;
    const splitMeta = COMMAND_CATALOG.find((c) => c.name === 'SPLITPARTS')!;
    for (const lang of langs) {
      const ugLabel = localizeCommandMeta(ungroupMeta, lang).label.trim().toLowerCase();
      const ugBtn = trUi('Ungrp', lang).trim().toLowerCase();
      const spLabel = localizeCommandMeta(splitMeta, lang).label.trim().toLowerCase();
      const spTitle = trUi('Split Parts', lang).trim().toLowerCase();

      expect(ugLabel, `${lang}: UNGROUP label !== SPLITPARTS label`).not.toBe(spLabel);
      expect(ugBtn, `${lang}: Ungrp button !== Split Parts`).not.toBe(spTitle);
      expect(spTitle.startsWith(`${ugBtn} `), `${lang}: Split Parts must not start with Ungrp button "${ugBtn}"`).toBe(false);
    }
  });

  it('F1 Help finds SPLITPARTS in all 13 languages for everyday queries (both Preview on and Preview off)', () => {
    const queries: Record<AppLanguage, string[]> = {
      da: ['opdel', 'del op i emner'],
      en: ['separate parts', 'split parts'],
      de: ['teile trennen', 'in teile aufteilen'],
      es: ['dividir piezas', 'separar piezas'],
      fr: ['séparer les pièces', 'diviser en pièces'],
      it: ['dividi parti', 'separa parti'],
      nl: ['onderdelen splitsen', 'in onderdelen splitsen'],
      no: ['del opp deler', 'del opp i deler'],
      pl: ['podziel części', 'podziel na części'],
      pt: ['dividir peças', 'separar peças'],
      sv: ['dela upp detaljer', 'dela upp i delar'],
      tr: ['parçaları ayır', 'parçalara ayır'],
      zh: ['拆分零件', '拆分为零件'],
    };

    for (const lang of langs) {
      const previewCtx: HelpPlaceContext = { lang, showPreviewFeatures: true };
      const previewFns = getHelpFunctions(previewCtx);
      const coreCtx: HelpPlaceContext = { lang, showPreviewFeatures: false };
      const coreFns = getHelpFunctions(coreCtx);
      const coreIds = new Set(coreFns.map((f) => f.id));
      const previewOnlyFns = previewFns.filter((f) => !coreIds.has(f.id));

      for (const q of queries[lang]) {
        const resOn = searchHelpFunctions(q, previewFns, previewCtx);
        expect(resOn.best?.fn.id, `${lang} "${q}" (Preview ON) -> SPLITPARTS`).toBe('SPLITPARTS');

        const resCore = searchHelpFunctions(q, coreFns, coreCtx);
        const resExtra = searchHelpFunctions(q, previewOnlyFns, previewCtx);
        expect(resExtra.best?.fn.id, `${lang} "${q}" (Preview OFF preview hit) -> SPLITPARTS`).toBe('SPLITPARTS');
        expect(
          resExtra.best!.score,
          `${lang} "${q}" (Preview OFF): SPLITPARTS must outscore any partial Core match`,
        ).toBeGreaterThan(resCore.best?.score ?? 0);

        // Also check Guides search with Preview ON
        const guideRes = searchHelpContent(q, COMMAND_CATALOG, true, lang);
        expect(guideRes.articles.map((a) => a.id), `${lang} "${q}" guide hit`).toContain('split-parts-to-files');
      }
    }
  });
});
