import { describe, expect, it } from 'vitest';
import {
  applyEntityGripMove, computeDimensionGeometry, computeDimensionTicks, createBlankDocument, dimensionTextMiddle,
  explodeEntity, getEntityGrips, makeBaseProps, mirrorEntity, rotateEntity, scaleEntity, stretchEntityMulti,
  translateEntity, resetDimensionTextPosition,
  type CadDocument, type CadEntity, type DimensionEntity, type DimStyle,
} from '@core/index';
import type { Point2D } from '@geom/index';
import { parseDxf } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { writeDwgR2000 } from '../dwg/r2000Writer';
import { parseDwg } from '../dwg/reader';
import { deserializeProject, serializeProject } from '../export/projectIO';
import { searchHelpContent } from './helpContent';
import { COMMAND_CATALOG } from './commands';
import { loadAppLanguage, loadHelpLocale } from './i18n';

/**
 * maal-tekst-udenfor-01: the value of a straight dimension may stand outside its dimension line. Facit measured in
 * AutoCAD LT 2027 (ISO-25: text and arrows 2,5, DIMGAP 0,625, text above the line), see the task's FACIT.md:
 * a moved value follows DIMTMOVE (0 the line moves with it and is extended, 1 a leader and a line under the value,
 * 2 nothing), a value or arrows without room move outside (DIMATFIT, DIMTIX, DIMTOFL), and the place is kept in
 * DXF (group 11 + flag 128) and DWG (text point + flag).
 */
const H = 2.5;
const W = 0.62 * H; // Desk2D's width of one character of dimension lettering
const GAP = 0.25 * H;

function isoDoc(style: Partial<DimStyle> = {}): CadDocument {
  const doc = createBlankDocument('Facit');
  doc.dimStyle = { ...doc.dimStyle, name: 'ISO-25', textHeight: H, arrowSize: 2.5, extOffset: 0.625, extExtend: 1.25, precision: 0, ...style };
  doc.dimStyles = [doc.dimStyle];
  return doc;
}

function dim(doc: CadDocument, d: Partial<DimensionEntity>): DimensionEntity {
  return { ...makeBaseProps(doc), id: d.id ?? 'd', type: 'dimension', dimType: 'linear', linearDir: 'horizontal',
    p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 }, textPos: { x: 50, y: 10 }, ...d } as DimensionEntity;
}

const R = (n: number) => Math.round(n * 1e4) / 1e4;
const P = (p: Point2D) => [R(p.x), R(p.y)];
const lines = (g: { extraLines?: Array<[Point2D, Point2D]> }) => (g.extraLines ?? []).map(([a, b]) => [...P(a), ...P(b)]);

describe('dimension value outside its dimension line (maal-tekst-udenfor-01)', () => {
  it('leaves a dimension with room and an unmoved value exactly as before', () => {
    const doc = isoDoc();
    const g = computeDimensionGeometry(dim(doc, {}), doc);
    expect(g.extraLines).toBeUndefined();
    expect(g.arrowsOutside).toBeUndefined();
    expect(g.dimLineHidden).toBeUndefined();
    expect(P(g.textPoint)).toEqual([50, 10]);
  });

  it('DIMTMOVE 0: the dimension line runs through the moved value and is extended to its end', () => {
    const doc = isoDoc();
    const g = computeDimensionGeometry(dim(doc, { textPos: { x: 100, y: 35 }, userTextPos: { x: 130, y: 35 }, p1: { x: 0, y: 20 }, p2: { x: 100, y: 20 } }), doc);
    expect(P(g.dimLineStart)).toEqual([0, 35]);
    expect(P(g.textPoint)).toEqual([130, 35]);
    expect(lines(g)).toEqual([[100, 35, R(130 + 1.5 * W), 35]]);
  });

  it('DIMTMOVE 1: a leader from the middle of the dimension line and a line under the value', () => {
    const doc = isoDoc({ textMove: 1 });
    const g = computeDimensionGeometry(dim(doc, { p1: { x: 0, y: 50 }, p2: { x: 100, y: 50 }, textPos: { x: 50, y: 60 }, userTextPos: { x: 130, y: 70 } }), doc);
    expect(P(g.dimLineStart)).toEqual([0, 60]);
    const end = 130 - GAP;
    expect(lines(g)).toEqual([[50, 60, end, 70], [end, 70, R(end + 3 * W), 70]]);
    expect(P(g.textPoint)).toEqual([R(end + 1.5 * W), 70]);
    // On the left of the middle the line under the value goes to the left.
    const left = computeDimensionGeometry(dim(doc, { textPos: { x: 50, y: 10 }, userTextPos: { x: -30, y: 20 } }), doc);
    expect(lines(left)).toEqual([[50, 10, -30 + GAP, 20], [-30 + GAP, 20, R(-30 + GAP - 3 * W), 20]]);
  });

  it('DIMTMOVE 2: the middle of the value stands on the point, without a line', () => {
    const doc = isoDoc({ textMove: 2 });
    const e = dim(doc, { userTextPos: { x: 130, y: 100 } });
    const g = computeDimensionGeometry(e, doc);
    expect(g.extraLines).toBeUndefined();
    expect(P(dimensionTextMiddle(g, H))).toEqual([130, 100]);
  });

  it('an aligned dimension follows the same rules along its own direction', () => {
    const doc = isoDoc({ textMove: 1 });
    const e = dim(doc, { dimType: 'aligned', linearDir: undefined, p1: { x: 0, y: 0 }, p2: { x: 100, y: 20 }, textPos: { x: -4.2308, y: 21.1538 }, userTextPos: { x: 150, y: 60 } });
    const g = computeDimensionGeometry(e, doc);
    const u = { x: 100 / Math.hypot(100, 20), y: 20 / Math.hypot(100, 20) };
    const end = { x: 150 - u.x * GAP, y: 60 - u.y * GAP };
    expect(lines(g)[0]).toEqual([...P({ x: 45.7692, y: 31.1538 }), ...P(end)]);
    expect(lines(g)[1]).toEqual([...P(end), ...P({ x: end.x + u.x * 3 * W, y: end.y + u.y * 3 * W })]); // "102"
  });

  it('moves the arrows outside when they have no room, and keeps the value inside when it fits (DIMATFIT 3)', () => {
    const doc = isoDoc();
    const g = computeDimensionGeometry(dim(doc, { p2: { x: 3, y: 0 }, textPos: { x: 1.5, y: 10 } }), doc);
    expect(g.arrowsOutside).toBe(true);
    expect(P(g.textPoint)).toEqual([1.5, 10]);
    expect(lines(g)).toEqual([[-2.5, 10, -5, 10], [5.5, 10, 8, 10]]);
    const ticks = computeDimensionTicks(dim(doc, { p2: { x: 3, y: 0 }, textPos: { x: 1.5, y: 10 } }), g, doc);
    // The arrows point in from outside: their back lies outside the extension lines.
    const back = (t: (typeof ticks)[number]) => (t.kind === 'arrow' ? t.triangle.reduce((x, p) => x + p.x, 0) / 3 : NaN);
    expect(back(ticks[0])).toBeLessThan(0);
    expect(back(ticks[1])).toBeGreaterThan(3);
  });

  it('moves the value outside the second extension line when it has no room either', () => {
    const doc = isoDoc();
    const g = computeDimensionGeometry(dim(doc, { p2: { x: 1.5, y: 0 }, textPos: { x: 0, y: 10 } }), doc);
    expect(g.arrowsOutside).toBe(true);
    expect(P(g.textPoint)).toEqual([R(1.5 + 5 + 0.5 * W), 10]);
    expect(lines(g)).toEqual([[-2.5, 10, -5, 10], [4, 10, R(1.5 + 5 + W), 10]]);
  });

  it('follows DIMATFIT 0, DIMTIX and DIMTOFL', () => {
    const both = isoDoc({ fit: 0 });
    expect(P(computeDimensionGeometry(dim(both, { p2: { x: 4, y: 0 }, textPos: { x: 0, y: 10 } }), both).textPoint)).toEqual([R(4 + 5 + 0.5 * W), 10]);
    const inside = isoDoc({ textInside: true });
    expect(P(computeDimensionGeometry(dim(inside, { p2: { x: 1.5, y: 0 }, textPos: { x: 0, y: 10 } }), inside).textPoint)).toEqual([0.75, 10]);
    const noLine = isoDoc({ lineInside: false });
    expect(computeDimensionGeometry(dim(noLine, { p2: { x: 3, y: 0 }, textPos: { x: 0, y: 10 } }), noLine).dimLineHidden).toBe(true);
    expect(computeDimensionGeometry(dim(noLine, {}), noLine).dimLineHidden).toBeUndefined();
  });

  it('draws the same pieces when exploded (as in DXF and DWG blocks)', () => {
    const doc = isoDoc({ textMove: 1 });
    const e = dim(doc, { userTextPos: { x: 130, y: 20 } });
    const segs = (explodeEntity(e, doc) ?? []).filter((p) => p.type === 'line');
    expect(segs.some((s) => s.type === 'line' && R(s.p1.x) === 50 && R(s.p2.x) === R(130 - GAP))).toBe(true);
    // No dimension line between the extension lines when the style draws none.
    const noLine = isoDoc({ lineInside: false });
    const narrow = (explodeEntity(dim(noLine, { p2: { x: 3, y: 0 } }), noLine) ?? []).filter((p) => p.type === 'line');
    expect(narrow.some((s) => s.type === 'line' && R(s.p1.x) === 0 && R(s.p2.x) === 3 && R(s.p1.y) === 10)).toBe(false);
  });

  it('has a grip on the value: drag it, and put it back with one choice', () => {
    for (const textMove of [0, 1, 2] as const) {
      const doc = isoDoc({ textMove });
      const e = dim(doc, {});
      const grip = getEntityGrips(e, doc).find((g) => g.gripId === 'text');
      expect(grip, `DIMTMOVE ${textMove}`).toBeDefined();
      expect(P(grip!.point)).toEqual(P(dimensionTextMiddle(computeDimensionGeometry(e, doc), H)));
      const moved = applyEntityGripMove(e, 'text', { x: 140, y: 30 }, doc) as DimensionEntity;
      expect(moved.userTextPos, `DIMTMOVE ${textMove}`).toBeDefined();
      // The value's middle is where it was dropped.
      expect(P(dimensionTextMiddle(computeDimensionGeometry(moved, doc), H)), `DIMTMOVE ${textMove}`).toEqual([140, 30]);
      if (textMove !== 0) expect(P(computeDimensionGeometry(moved, doc).dimLineStart)).toEqual([0, 10]);
      expect(resetDimensionTextPosition(moved).userTextPos).toBeUndefined();
    }
  });

  it('keeps the grip of the dimension line in the middle of the line when the line follows the value (User Test B2)', () => {
    const doc = isoDoc({ textMove: 0 });
    const moved = applyEntityGripMove(dim(doc, {}), 'text', { x: 140, y: 30 }, doc) as DimensionEntity;
    const g = computeDimensionGeometry(moved, doc);
    const lineGrip = getEntityGrips(moved, doc).find((gr) => gr.gripId === 'textPos')!;
    // The line moved up with the value, but its grip stays between the extension lines, not out at the value.
    expect(R(lineGrip.point.x)).toBe(50);
    expect(R(lineGrip.point.y)).toBe(R(g.dimLineStart.y));
    expect(R(g.dimLineStart.y)).toBe(R(30 - 0.7 * H));
    // Put back: the value returns to the middle of the line, and no grip is left at its old place.
    const back = resetDimensionTextPosition(moved);
    const grips = getEntityGrips(back, doc).map((gr) => P(gr.point));
    expect(grips.some(([x]) => x > 100)).toBe(false);
  });

  it('keeps an angle and an arc length on their side when their value is moved (User Test B1)', () => {
    const doc = isoDoc({ textMove: 0 });
    const angle = dim(doc, { dimType: 'angular', p1: { x: 0, y: 0 }, p2: { x: 50, y: 0 }, p3: { x: 0, y: 50 }, textPos: { x: 21.2132, y: 21.2132 } });
    const arc = dim(doc, { dimType: 'arcLength', p1: { x: 0, y: 0 }, p2: { x: 50, y: 0 }, p3: { x: 0, y: 50 }, textPos: { x: 42.4264, y: 42.4264 } });
    for (const e of [angle, arc]) {
      const before = computeDimensionGeometry(e, doc).arc!;
      const moved = applyEntityGripMove(e, 'text', { x: 80, y: 20 }, doc) as DimensionEntity;
      expect(moved.userTextPos, e.dimType).toBeDefined();
      const a = Math.atan2(moved.textPos.y, moved.textPos.x);
      expect(R(a), e.dimType).toBe(R(Math.PI / 4));
      const after = computeDimensionGeometry(moved, doc).arc!;
      expect(R(after.startAngle), e.dimType).toBe(R(before.startAngle));
    }
  });

  it('moves the value with MOVE, ROTATE, SCALE and MIRROR, and with STRETCH only when it is in the window', () => {
    const doc = isoDoc({ textMove: 1 });
    const e = dim(doc, { userTextPos: { x: 130, y: 20 } });
    expect(P((translateEntity(e, 10, 5) as DimensionEntity).userTextPos!)).toEqual([140, 25]);
    expect(P((rotateEntity(e, { x: 0, y: 0 }, Math.PI / 2) as DimensionEntity).userTextPos!)).toEqual([-20, 130]);
    expect(P((scaleEntity(e, { x: 0, y: 0 }, 2) as DimensionEntity).userTextPos!)).toEqual([260, 40]);
    expect(P((mirrorEntity(e, { x: 0, y: 0 }, { x: 100, y: 0 }) as DimensionEntity).userTextPos!)).toEqual([130, -20]);
    const box = (x1: number, y1: number, x2: number, y2: number) => [{ minX: x1, minY: y1, maxX: x2, maxY: y2 }];
    const s1 = stretchEntityMulti(e, box(95, -5, 105, 5), { x: 20, y: 0 }) as DimensionEntity;
    expect([P(s1.p2), P(s1.userTextPos!)]).toEqual([[120, 0], [130, 20]]);
    const s2 = stretchEntityMulti(e, box(125, 15, 135, 25), { x: 20, y: 0 }) as DimensionEntity;
    expect([P(s2.p2), P(s2.userTextPos!)]).toEqual([[100, 0], [150, 20]]);
  });
});

describe('the place of the value in files (maal-tekst-udenfor-01)', () => {
  // The record AutoCAD LT 2027 wrote for DIMTMOVE 1 after DIMTEDIT to 130,70 (facit1.dxf, *D3).
  const acad = (flags: number, extra = '') => [
    '0', 'SECTION', '2', 'ENTITIES', '0', 'DIMENSION', '5', '306', '8', '0', '100', 'AcDbEntity', '100', 'AcDbDimension',
    '10', '100', '20', '60', '30', '0', '11', '130', '21', '70', '31', '0', '70', String(flags), '71', '5', '3', 'ISO-25',
    '100', 'AcDbAlignedDimension', '13', '0', '23', '50', '33', '0', '14', '100', '24', '50', '34', '0', '50', '0',
    '100', 'AcDbRotatedDimension', extra, '0', 'ENDSEC', '0', 'EOF',
  ].filter((x) => x !== '').join('\n');

  it('reads a moved value from DXF (flag 128), and ignores group 11 without it', () => {
    const moved = parseDxf(acad(160)).entities[0] as DimensionEntity;
    expect(moved.userTextPos).toEqual({ x: 130, y: 70 });
    expect(moved.textPos).toEqual({ x: 100, y: 60 });
    expect((parseDxf(acad(32)).entities[0] as DimensionEntity).userTextPos).toBeUndefined();
  });

  it('reads DIMTMOVE, DIMATFIT, DIMTIX and DIMTOFL from a dimension override', () => {
    const xdata = ['1001', 'ACAD', '1000', 'DSTYLE', '1002', '{', '1070', '279', '1070', '1', '1070', '289', '1070', '0',
      '1070', '174', '1070', '1', '1070', '172', '1070', '0', '1002', '}'].join('\n');
    const d = parseDxf(acad(160, xdata)).entities[0] as DimensionEntity;
    expect(d.styleOverrides).toMatchObject({ textMove: 1, fit: 0, textInside: true, lineInside: false });
    const back = parseDxf(writeDxf({ ...parseDxf(acad(160, xdata)) })).entities.find((e) => e.type === 'dimension') as DimensionEntity;
    expect(back.styleOverrides).toMatchObject({ textMove: 1, fit: 0, textInside: true, lineInside: false });
  });

  it('writes the moved value to DXF and reads it back in the same place', () => {
    const doc = isoDoc({ textMove: 1 });
    doc.entities = [dim(doc, { userTextPos: { x: 130, y: 20 } }), dim(doc, { id: 'plain', p1: { x: 0, y: 50 }, p2: { x: 100, y: 50 }, textPos: { x: 50, y: 60 } })] as CadEntity[];
    const text = writeDxf(doc);
    const back = parseDxf(text).entities.filter((e): e is DimensionEntity => e.type === 'dimension');
    expect(back.map((d) => d.userTextPos && P(d.userTextPos))).toEqual([[130, 20], undefined]);
    expect(text).toMatch(/\n\s*70\n\s*160\n/);
  });

  it('writes the moved value to DWG and reads it back in the same place', async () => {
    const doc = isoDoc({ textMove: 2 });
    doc.entities = [
      dim(doc, { userTextPos: { x: 130, y: 20 } }),
      dim(doc, { id: 'plain', p1: { x: 0, y: 50 }, p2: { x: 100, y: 50 }, textPos: { x: 50, y: 60 } }),
      dim(doc, { id: 'ang', dimType: 'angular', linearDir: undefined, p1: { x: 200, y: 0 }, p2: { x: 250, y: 0 }, p3: { x: 200, y: 50 }, textPos: { x: 230, y: 20 }, userTextPos: { x: 260, y: 60 } }),
    ] as CadEntity[];
    const { doc: back } = await parseDwg(writeDwgR2000(doc), 'facit.dwg');
    const dims = back.entities.filter((e): e is DimensionEntity => e.type === 'dimension');
    expect(dims.map((d) => d.userTextPos && P(d.userTextPos))).toEqual([[130, 20], undefined, [260, 60]]);
    expect(back.dimStyle.textMove ?? back.dimStyles?.find((s) => s.name === 'ISO-25')?.textMove).toBe(2);
  });

  it('reads a moved angle value from DXF and does not let it change the arc', () => {
    const rec = ['0', 'SECTION', '2', 'ENTITIES', '0', 'DIMENSION', '8', '0', '100', 'AcDbDimension', '10', '231.225', '20', '18.0278',
      '11', '260', '21', '60', '70', '165', '3', 'ISO-25', '100', 'AcDb3PointAngularDimension', '13', '250', '23', '0',
      '14', '200', '24', '50', '15', '200', '25', '0', '0', 'ENDSEC', '0', 'EOF'].join('\n');
    const d = parseDxf(rec).entities[0] as DimensionEntity;
    expect(d.userTextPos).toEqual({ x: 260, y: 60 });
    const doc = isoDoc({ textMove: 1 });
    expect(R(computeDimensionGeometry(d, doc).arc!.radius)).toBe(36.0555);
  });

  it('reads the overrides of an arc length dimension, so a moved value keeps its leader', () => {
    const rec = ['0', 'SECTION', '2', 'ENTITIES', '0', 'ARC_DIMENSION', '8', '0', '100', 'AcDbDimension', '10', '355.1135', '20', '31.8198',
      '11', '360', '21', '70', '70', '165', '3', 'ISO-25', '100', 'AcDbArcDimension', '13', '350', '23', '0', '14', '300', '24', '50',
      '15', '300', '25', '0', '1001', 'ACAD', '1000', 'DSTYLE', '1002', '{', '1070', '279', '1070', '1', '1002', '}', '0', 'ENDSEC', '0', 'EOF'].join('\n');
    const d = parseDxf(rec).entities[0] as DimensionEntity;
    expect(d.userTextPos).toEqual({ x: 360, y: 70 });
    expect(d.styleOverrides?.textMove).toBe(1);
  });

  it('lets the header settings for the next dimension count only when the file has no dimension styles', () => {
    const head = (tables: string[]) => ['0', 'SECTION', '2', 'HEADER', '9', '$DIMTMOVE', '70', '1', '9', '$DIMTOFL', '70', '0', '0', 'ENDSEC',
      ...tables, '0', 'SECTION', '2', 'ENTITIES', '0', 'ENDSEC', '0', 'EOF'].join('\n');
    const bare = parseDxf(head([]));
    expect([bare.dimStyle.textMove, bare.dimStyle.lineInside]).toEqual([1, false]);
    const styled = parseDxf(head(['0', 'SECTION', '2', 'TABLES', '0', 'TABLE', '2', 'DIMSTYLE', '0', 'DIMSTYLE', '2', 'ISO-25', '172', '1', '0', 'ENDTAB', '0', 'ENDSEC']));
    expect(styled.dimStyle.textMove ?? 0).toBe(0);
    expect(styled.dimStyle.lineInside).toBe(true);
  });

  it('keeps the moved value and the style choices in a Desk2D project file', () => {
    const doc = isoDoc({ textMove: 1, fit: 2, textInside: true, lineInside: false });
    doc.entities = [dim(doc, { userTextPos: { x: 130, y: 20 } })] as CadEntity[];
    const back = deserializeProject(serializeProject(doc));
    const d = back.entities[0] as DimensionEntity;
    expect(P(d.userTextPos!)).toEqual([130, 20]);
    const st = back.dimStyles?.find((s) => s.name === 'ISO-25') ?? back.dimStyle;
    expect([st.textMove, st.fit, st.textInside, st.lineInside]).toEqual([1, 2, true, false]);
  });
});

describe('help for moving a dimension value (maal-tekst-udenfor-01, User Test B3)', () => {
  it('has its own article that a plain search finds first, in English and Danish, in the default view', async () => {
    await Promise.all([loadAppLanguage('da'), loadHelpLocale('da')]);
    for (const [lang, q] of [['en', 'move dimension value outside'], ['en', 'put value back'], ['en', 'value back in place'], ['en', 'measurement number'], ['da', 'flyt måltal'], ['da', 'tal udenfor'], ['da', 'sæt tallet tilbage']] as const) {
      const hits = searchHelpContent(q, COMMAND_CATALOG, false, lang).articles;
      expect(hits[0]?.id, `${lang}: ${q}`).toBe('dimension-value-place');
    }
    const da = searchHelpContent('flyt måltal', COMMAND_CATALOG, false, 'da').articles[0];
    expect(da.title).toBe('Flyt et måltal eller sæt det udenfor');
    expect(da.steps.join(' ')).toMatch(/Klik på grebet på tallet, og klik derefter/);
  });
});
