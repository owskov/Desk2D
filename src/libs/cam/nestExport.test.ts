import { describe, expect, it } from 'vitest';
import { CadDocument, CircleEntity, createBlankDocument, createId, makeBaseProps, PolylineEntity } from '@core/index';
import { pt } from '@geom/index';
import { writeDxf } from '@dxf/index';
import { deserializeProject, serializeProject } from '@export/projectIO';
import { nestParts2D, type NestOptions } from './nestingEngine';
import { resolveNestRemnant } from './nestRemnant';
import { analyzeNestCandidates } from './camOps';
import { serializeDrawingForFormat } from '@export/batchFileOps';
import {
  hasNestedParts,
  inspectNestExport,
  nestAppliedNotice,
  nestExportQuestionText,
  nestExportWarning,
  nestRememberedWholeNotice,
  nestSheetsOnlyDoc,
} from './nestExport';

function rect(doc: CadDocument, x: number, y: number, w: number, h: number): PolylineEntity {
  return {
    ...makeBaseProps(doc),
    id: createId(),
    type: 'polyline',
    closed: true,
    vertices: [pt(x, y), pt(x + w, y), pt(x + w, y + h), pt(x, y + h)],
  };
}
function circle(doc: CadDocument, cx: number, cy: number, r: number): CircleEntity {
  return { ...makeBaseProps(doc), id: createId(), type: 'circle', center: pt(cx, cy), radius: r };
}

/** Independent DXF reading: count the closed outlines in ENTITIES by size, never with the Desk2D parser. */
function countDxfParts(dxf: string): Map<string, number> {
  const lines = dxf.split(/\r?\n/);
  const pairs: Array<[string, string]> = [];
  for (let i = 0; i + 1 < lines.length; i += 2) pairs.push([lines[i].trim(), lines[i + 1].trim()]);
  const start = pairs.findIndex(([c, v], i) => c === '2' && v === 'ENTITIES' && pairs[i - 1]?.[1] === 'SECTION');
  const out = new Map<string, number>();
  let cur: { type: string; xs: number[]; ys: number[]; r?: number } | null = null;
  const flush = () => {
    if (!cur) return;
    let key: string | null = null;
    if (cur.type === 'LWPOLYLINE' && cur.xs.length >= 4) {
      const w = Math.max(...cur.xs) - Math.min(...cur.xs);
      const h = Math.max(...cur.ys) - Math.min(...cur.ys);
      key = `rect ${Math.round(Math.max(w, h))}x${Math.round(Math.min(w, h))}`;
    } else if (cur.type === 'CIRCLE' && cur.r !== undefined) key = `circle r${Math.round(cur.r)}`;
    if (key) out.set(key, (out.get(key) ?? 0) + 1);
    cur = null;
  };
  for (let i = start + 1; i < pairs.length; i++) {
    const [c, v] = pairs[i];
    if (c === '0') {
      flush();
      if (v === 'ENDSEC') break;
      cur = { type: v, xs: [], ys: [] };
    } else if (cur && c === '10') cur.xs.push(Number(v));
    else if (cur && c === '20') cur.ys.push(Number(v));
    else if (cur && c === '40' && cur.type === 'CIRCLE') cur.r = Number(v);
  }
  flush();
  return out;
}

function partsDoc() {
  const doc = createBlankDocument('mm');
  doc.name = 'Brackets';
  const a = rect(doc, 0, 0, 100, 60);
  const b = rect(doc, 0, 100, 50, 40);
  const c = circle(doc, 200, 50, 15);
  doc.entities.push(a, b, c);
  return { doc, a, b, c };
}

const SHEET: NestOptions = { sheetWidth: 600, sheetHeight: 400, spacing: 5, timeBudgetMs: 1500 };

describe('NEST export: the sheets only, never every part twice', () => {
  it('a whole-drawing DXF holds the originals and the copies; the sheets-only DXF holds each part exactly as often as ordered', () => {
    const { doc, a, b, c } = partsDoc();
    const res = nestParts2D(doc, [a.id, b.id, c.id], {
      ...SHEET,
      quantities: { [a.id]: 3, [b.id]: 2, [c.id]: 4 },
      origin: { x: 400, y: 0 },
    });
    expect(res.placedCount).toBe(9);
    const nested = res.doc;

    // The problem this guards against: the whole drawing holds 1 original + the ordered copies.
    const whole = countDxfParts(writeDxf(nested));
    expect(whole.get('rect 100x60')).toBe(4);
    expect(whole.get('rect 50x40')).toBe(3);
    expect(whole.get('circle r15')).toBe(5);

    const info = inspectNestExport(nested);
    expect(info).toMatchObject({ packedParts: 9, originals: 3, doubled: true });
    expect(info.key).not.toBe('');

    const sheets = nestSheetsOnlyDoc(nested);
    expect(sheets.name).toBe('Brackets_sheets');
    const cut = countDxfParts(writeDxf(sheets));
    expect(cut.get('rect 100x60')).toBe(3);
    expect(cut.get('rect 50x40')).toBe(2);
    expect(cut.get('circle r15')).toBe(4);
    // No sheet frame (600×400) and no original in the cutting file.
    expect(cut.get('rect 600x400')).toBeUndefined();
    expect(sheets.entities.some((e) => [a.id, b.id, c.id].includes(e.id))).toBe(false);
    expect(nested.entities).toHaveLength(doc.entities.length + res.addedEntities.length);
  });

  it('multiple sheets: every sheet is in the sheets-only file, the frames are not', () => {
    const { doc, a } = partsDoc();
    const res = nestParts2D(doc, [a.id], { ...SHEET, sheetWidth: 230, sheetHeight: 150, quantities: { [a.id]: 9 }, origin: { x: 400, y: 0 } });
    expect(res.sheetsUsed).toBeGreaterThan(1);
    expect(res.placedCount).toBe(9);
    const cut = countDxfParts(writeDxf(nestSheetsOnlyDoc(res.doc)));
    expect(cut.get('rect 100x60')).toBe(9);
    expect(cut.get('rect 230x150')).toBeUndefined();
    expect(countDxfParts(writeDxf(res.doc)).get('rect 230x150')).toBe(res.sheetsUsed);
    expect(inspectNestExport(res.doc)).toMatchObject({ packedParts: 9, originals: 1, doubled: true });
  });

  it('remnant: the parts on the remnant are kept, the remnant outline and the originals are not', () => {
    const doc = createBlankDocument('mm');
    const remnant = rect(doc, 0, 0, 300, 200);
    const part = rect(doc, 500, 0, 60, 40);
    doc.entities.push(remnant, part);
    const r = resolveNestRemnant(doc, remnant.id);
    if (!r.ok) throw new Error('remnant');
    const res = nestParts2D(doc, [part.id], { sheetWidth: 0, sheetHeight: 0, spacing: 4, quantities: { [part.id]: 5 }, sheetContour: r.contour });
    expect(res.placedCount).toBe(5);
    const cut = countDxfParts(writeDxf(nestSheetsOnlyDoc(res.doc)));
    expect(cut.get('rect 60x40')).toBe(5);
    expect(cut.get('rect 300x200')).toBeUndefined();
    expect(inspectNestExport(res.doc).doubled).toBe(true);
  });

  it('no question without both originals and copies: plain drawings, "Replace originals", deleted originals and Undo', () => {
    const { doc, a, b, c } = partsDoc();
    expect(inspectNestExport(doc).doubled).toBe(false);
    const res = nestParts2D(doc, [a.id, b.id, c.id], { ...SHEET, quantities: { [a.id]: 2 }, origin: { x: 400, y: 0 } });
    const withoutOriginals = { ...res.doc, entities: res.doc.entities.filter((e) => ![a.id, b.id, c.id].includes(e.id)) };
    // "Replace originals": nothing is doubled, but the sheet frame would still be cut (User Test R1 B4).
    expect(inspectNestExport(withoutOriginals)).toMatchObject({ doubled: false, packedParts: 4, originals: 0, sheetMarks: 1, ask: true });
    const bare = { ...withoutOriginals, entities: withoutOriginals.entities.filter((e) => e.nestCopy?.role === 'part') };
    expect(inspectNestExport(bare)).toMatchObject({ doubled: false, sheetMarks: 0, ask: false });
    // Undo restores the drawing before NEST: no packed copies left.
    expect(inspectNestExport(doc).doubled).toBe(false);
    // Deleting one original leaves the others doubled.
    const oneGone = { ...res.doc, entities: res.doc.entities.filter((e) => e.id !== a.id) };
    expect(inspectNestExport(oneGone)).toMatchObject({ doubled: true, originals: 2 });
  });

  it('save and reopen as .f2d keeps the answer; a second NEST run changes the key', () => {
    const { doc, a, b } = partsDoc();
    const res = nestParts2D(doc, [a.id, b.id], { ...SHEET, quantities: { [a.id]: 2, [b.id]: 2 }, origin: { x: 400, y: 0 } });
    const before = inspectNestExport(res.doc);
    const reopened = deserializeProject(serializeProject(res.doc));
    expect(inspectNestExport(reopened)).toEqual(before);
    const cut = countDxfParts(writeDxf(nestSheetsOnlyDoc(reopened)));
    expect(cut.get('rect 100x60')).toBe(2);
    expect(cut.get('rect 50x40')).toBe(2);

    const again = nestParts2D(res.doc, [a.id], { ...SHEET, quantities: { [a.id]: 1 }, origin: { x: 1200, y: 0 } });
    const second = inspectNestExport(again.doc);
    expect(second.doubled).toBe(true);
    expect(second.key).not.toBe(before.key);
    expect(second.packedParts).toBe(5);
  });

  it('an SVG of a nested drawing has no white page rectangle that a cutter would cut (User Test R2b B-2)', () => {
    const doc = createBlankDocument('mm');
    const plate = rect(doc, 0, 0, 120, 80);
    doc.entities.push(plate);
    const plain = new TextDecoder().decode(serializeDrawingForFormat(doc, 'svg', 'plain').bytes);
    expect(plain).toMatch(/<rect [^>]*fill="#ffffff"/);
    const res = nestParts2D(doc, [plate.id], { ...SHEET, quantities: { [plate.id]: 2 }, origin: { x: 500, y: 0 } });
    const nested = new TextDecoder().decode(serializeDrawingForFormat(res.doc, 'svg', 'nested').bytes);
    expect(nested).not.toMatch(/<rect [^>]*fill="#ffffff"/);
    expect(hasNestedParts(res.doc)).toBe(true);
    expect(hasNestedParts(doc)).toBe(false);
  });

  it('NEST again on a nested drawing counts only the originals, also discs and holes (User Test R1 B5)', () => {
    const doc = createBlankDocument('mm');
    const plate = rect(doc, 0, 0, 120, 80);
    const hole = circle(doc, 60, 40, 10);
    const disc = circle(doc, 300, 50, 25);
    doc.entities.push(plate, hole, disc);
    const res = nestParts2D(doc, [plate.id, hole.id, disc.id], { ...SHEET, quantities: { [plate.id]: 3, [disc.id]: 2 }, origin: { x: 500, y: 0 } });
    expect(res.placedCount).toBe(5);
    const again = analyzeNestCandidates(res.doc, res.doc.entities.map((e) => e.id), { excludeNestedOutput: true });
    expect(new Set(again.closedIds)).toEqual(new Set([plate.id, hole.id, disc.id]));
  });

  it('the question and the command-line warning are translated in all 13 languages', async () => {
    const { SUPPORTED_APP_LANGUAGES, loadAppLanguage } = await import('@core/i18n');
    await Promise.all(SUPPORTED_APP_LANGUAGES.map((l) => loadAppLanguage(l)));
    const info = { packedParts: 4, originals: 2, doubled: true, sheetMarks: 1, ask: true, key: 'k' };
    const en = nestExportQuestionText(info, 'en');
    expect(en.sheets).toBe('Sheets only (recommended)');
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      if (lang === 'en') continue;
      const t = nestExportQuestionText(info, lang);
      for (const key of ['title', 'message', 'detail', 'sheets', 'whole'] as const) {
        expect(t[key], `${lang} ${key}`).not.toBe(en[key]);
      }
      expect(t.detail).toContain('4');
      expect(nestExportWarning(lang), lang).not.toBe(nestExportWarning('en'));
      const frames = { ...info, doubled: false, sheetMarks: 2, ask: true };
      expect(nestExportQuestionText(frames, lang).message, lang).not.toBe(nestExportQuestionText(frames, 'en').message);
      expect(nestAppliedNotice(lang, false), lang).not.toBe(nestAppliedNotice('en', false));
      expect(nestAppliedNotice(lang), lang).not.toBe(nestAppliedNotice('en'));
      expect(nestRememberedWholeNotice(lang), lang).not.toBe(nestRememberedWholeNotice('en'));
    }
  });
});
