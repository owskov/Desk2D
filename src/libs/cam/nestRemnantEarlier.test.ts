/**
 * User Test core-pladerest-01, round 1.
 *  Bug 1: a leftover plate that an earlier remnant nesting used was offered as a part, also from an open tab.
 *  Bug 2: the remnant reason said "at most" in English, and the NESTREMNANT start line stayed English.
 *  Bug 3: numbers in the Studio used a decimal point next to numbers with a decimal comma.
 * The plate is known as stock because every packed part of a remnant nest records it (nestCopy.remnantIds). A plain
 * outline with no remnant word and no earlier nesting stays a part: nothing is guessed from the shape.
 */
import { describe, expect, it } from 'vitest';
import { createBlankDocument, createId, makeBaseProps, type CadDocument, type CadEntity } from '@core/index';
import { commandFileHistoryLine } from '@core/historyMessage';
import { createNestRemnantPickState } from '../../engine/nestRemnantCommand';
import { buildCompositeNestDocument, type NestExternalSource } from './nestingBatch';
import { extractNestableParts, nestParts2D } from './nestingEngine';
import { findRemnantSuspects, nestRemnantStockIds } from './nestPrep';
import { resolveNestRemnant } from './nestRemnant';
import { localizeUnplacedReason } from './nestSheetOverview';
import { layoutNestSheetTitle } from './nestSheetTitle';

const OPTS = {
  groupHoles: true,
  attachMarkings: true,
  autoChainOpenContours: true,
  resolveBlocks: true,
  excludeNonCuttingLayers: true,
  layerChoices: {},
  undecidedLayers: 'mark' as const,
};

const poly = (doc: CadDocument, pts: Array<[number, number]>): CadEntity => {
  const e: CadEntity = { ...makeBaseProps(doc), id: createId(), layer: '0', type: 'polyline', closed: true, vertices: pts.map(([x, y]) => ({ x, y })) };
  doc.entities.push(e);
  return e;
};
const rect = (doc: CadDocument, x: number, y: number, w: number, h: number) => poly(doc, [[x, y], [x + w, y], [x + w, y + h], [x, y + h]]);

/** The inch drawing of the test: four parts, a skewed plate used for a remnant nesting, and a second plain plate. */
function inchJob() {
  const doc = createBlankDocument('brackets-inch', 'in');
  const parts = [rect(doc, 0, 0, 6, 4), rect(doc, 8, 0, 4, 3), rect(doc, 14, 0, 3, 3)];
  const plate = poly(doc, [[0, -20], [24, -19.6], [24.6, -9.6], [0.2, -9.9]]);
  const plain = poly(doc, [[30, -20], [40, -19.7], [40.4, -12.4], [30.2, -12.7]]);
  const r = resolveNestRemnant(doc, plate.id);
  if (!r.ok) throw new Error(`remnant not resolved: ${JSON.stringify(r)}`);
  const res = nestParts2D(doc, parts.map((p) => p.id), { sheetWidth: 0, sheetHeight: 0, quality: 'fast', timeBudgetMs: 3000, sheetContour: r.contour, spacing: 0.2, sheetMargin: 0.2 });
  expect(res.placedCount).toBe(3);
  doc.entities.push(...res.addedEntities);
  return { doc, parts, plate, plain };
}

const tab = (doc: CadDocument, sourceId: string): NestExternalSource => ({ sourceId, tabId: `t-${sourceId}`, fileName: `${doc.name}.dxf`, kind: 'tab', doc, originalUnits: doc.settings.units });

describe('a leftover plate that an earlier nesting used is not offered as a part', () => {
  it('in its own drawing: the used plate starts unticked as a remnant, the plain plate and the parts stay parts', () => {
    const { doc, parts, plate, plain } = inchJob();
    expect([...nestRemnantStockIds(doc)]).toEqual([plate.id]);
    const ids = [...parts, plate, plain].map((e) => e.id);
    const extracted = extractNestableParts(doc, ids, OPTS).parts;
    const found = findRemnantSuspects(doc, extracted);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ kind: 'remnant', remnantEarlier: true, remnantEntityId: plate.id });
    expect(extracted.find((p) => p.id === found[0].partId)!.sourceEntityIds).toContain(plate.id);
  });

  it('from an open tab ("Open Tabs"): the used plate of the tab starts unticked, its parts and the plain plate do not', () => {
    const { doc: inch, plate, plain } = inchJob();
    const base = createBlankDocument('new job', 'mm');
    rect(base, 0, 0, 80, 50);
    rect(base, 100, 0, 50, 40);
    const comp = buildCompositeNestDocument(base, base.entities.map((e) => e.id), true, [tab(inch, 'tab-inch')], OPTS);
    const found = findRemnantSuspects(comp.compositeDoc, comp.parts, new Set(), comp.earlierRemnantIds);
    expect(found).toHaveLength(1);
    expect(found[0].remnantEarlier).toBe(true);
    const flagged = comp.parts.find((p) => p.id === found[0].partId)!;
    expect(flagged.sourceEntityIds.some((id) => id.endsWith(`:${plate.id}`))).toBe(true);
    const plainPart = comp.parts.find((p) => p.sourceEntityIds.some((id) => id.endsWith(`:${plain.id}`)));
    expect(plainPart).toBeDefined();
    expect(found.some((s) => s.partId === plainPart!.id)).toBe(false);
  });

  it('once that nesting is gone from the drawing, the plate is an outline like any other again', () => {
    const { doc, parts, plate } = inchJob();
    doc.entities = doc.entities.filter((e) => !e.nestCopy);
    const extracted = extractNestableParts(doc, [...parts, plate].map((e) => e.id), OPTS).parts;
    expect(findRemnantSuspects(doc, extracted)).toEqual([]);
  });
});

describe('texts of the remnant flow in the UI language', () => {
  it('"at most" in the reason a part is larger than the remnant is translated, with the decimal comma', () => {
    const raw = 'Larger than the remnant inside its margin (510.0×350.0 mm at most)';
    expect(localizeUnplacedReason(raw, 'en')).toBe('Larger than the remnant inside its margin (at most 510.0×350.0 mm)');
    expect(localizeUnplacedReason(raw, 'da')).toBe('Større end pladeresten inden for margen (højst 510,0×350,0 mm)');
  });

  it('the NESTREMNANT start line in the command history has its own text in every language', () => {
    const line = createNestRemnantPickState().prompt;
    expect(commandFileHistoryLine(line, 'da')).toBe('NESTREMNANT: Klik på pladerestens omrids (lukket polylinje, cirkel eller region), eller klik inden i den. Esc afbryder.');
  });

  it('the sheet title uses the decimal comma where the UI language does', () => {
    const sheet = { sheetIndex: 0, width: 520, height: 360, placedCount: 4, utilizationPct: 27.04 };
    const da = layoutNestSheetTitle({ sheet, units: 'mm', dimPrec: 1, remnant: true, lang: 'da' }).text;
    const en = layoutNestSheetTitle({ sheet, units: 'mm', dimPrec: 1, remnant: true, lang: 'en' }).text;
    expect(da).toContain('27,0');
    expect(da).not.toContain('27.0');
    expect(en).toContain('27.0');
    const stock = layoutNestSheetTitle({ sheet: { ...sheet, width: 600.5 }, units: 'mm', dimPrec: 1, remnant: false, lang: 'da' }).text;
    expect(stock).toContain('600,5');
  });
});
