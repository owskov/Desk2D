import { describe, expect, it } from 'vitest';
import { createBlankDocument, type BlockDefinition, type CadDocument, type CadEntity, type CadUnit, type DimensionEntity } from './types';
import { clipboardUnitsOf, formatUnitFactor, planPasteUnits, scalePayloadForUnits } from './pasteUnits';
import { computeDimensionGeometry, resolveDimStyle } from './entityOps';

// kopi-enheder-01 (G1 of finde-fejl-20261224-1044): a copy from a mm drawing pasted into an inch drawing came out
// 25.4 times too large. The answer key was written from the DXF $INSUNITS lengths before the code was read:
// a length L becomes L · m(source) / m(target).
const METERS: Record<CadUnit, number> = { mm: 0.001, cm: 0.01, m: 1, in: 0.0254, ft: 0.3048 };
const ALL: CadUnit[] = ['mm', 'cm', 'm', 'in', 'ft'];
const base = { layer: '0', color: 'BYLAYER', linetype: 'DASHED', lineweight: -1, ltscale: 1 } as const;

function settings(units: CadUnit, extra: Partial<CadDocument['settings']> = {}) {
  return { ...createBlankDocument('T', units).settings, ...extra };
}

describe('planPasteUnits: the answer key (all units the app offers)', () => {
  const KEY: Array<[CadUnit, CadUnit, number, string]> = [
    ['mm', 'in', 3.937007874015748, '1/25.4'],
    ['in', 'mm', 2540, '25.4'],
    ['mm', 'm', 0.1, '1/1000'],
    ['m', 'mm', 100000, '1000'],
    ['mm', 'cm', 10, '1/10'],
    ['cm', 'mm', 1000, '10'],
    ['in', 'ft', 8.333333333333334, '1/12'],
    ['ft', 'in', 1200, '12'],
    ['ft', 'mm', 30480, '304.8'],
    ['mm', 'ft', 0.32808398950131235, '1/304.8'],
    ['m', 'ft', 328.0839895013123, '3.28084'],
    ['m', 'in', 3937.0078740157483, '39.3701'],
  ];
  it.each(KEY)('%s → %s: a 100 long line becomes %d (shown %s)', (from, to, expected, shown) => {
    const plan = planPasteUnits({ units: from, declared: true, sourceKey: 'a' }, settings(to), 'b');
    expect(plan.kind).toBe('scaled');
    expect(100 * plan.factor).toBeCloseTo(expected, 9);
    expect(formatUnitFactor(from, to)).toBe(shown);
  });

  it('every pair of the five units matches m(source)/m(target)', () => {
    for (const from of ALL) {
      for (const to of ALL) {
        const plan = planPasteUnits({ units: from, declared: true }, settings(to));
        const want = METERS[from] / METERS[to];
        if (from === to) expect(plan).toEqual({ kind: 'same', factor: 1 });
        else expect(Math.abs(plan.factor - want) / want, `${from}->${to}`).toBeLessThan(1e-12);
      }
    }
  });

  it('says the conversion in the history with numbers', () => {
    expect(planPasteUnits({ units: 'mm', declared: true }, settings('in'))).toMatchObject({
      kind: 'scaled', line: 'PASTE: Scaled 1/25.4: millimeters to inches.',
    });
    expect(planPasteUnits({ units: 'ft', declared: true }, settings('m'), undefined, 'XATTACH')).toMatchObject({
      line: 'XATTACH: Scaled 0.3048: feet to meters.',
    });
  });

  it('never converts when either drawing has no declared units, and says so', () => {
    const undeclared = settings('mm', { importUnitsNote: 'The DXF does not declare units — read as mm; check the size before cutting.' });
    expect(planPasteUnits(clipboardUnitsOf(undeclared, 'a'), settings('in'), 'b')).toEqual({
      kind: 'undeclared', factor: 1, side: 'source', line: 'PASTE: Not scaled: the copied drawing does not declare its units.',
    });
    expect(planPasteUnits({ units: 'mm', declared: true }, settings('in', { unsupportedSourceUnits: 'yards' }))).toEqual({
      kind: 'undeclared', factor: 1, side: 'target', line: 'PASTE: Not scaled: this drawing does not declare its units.',
    });
  });

  it('pasting back into the drawing it came from never converts or reports', () => {
    const undeclared = settings('mm', { importUnitsNote: 'x' });
    expect(planPasteUnits(clipboardUnitsOf(undeclared, 'tab1'), undeclared, 'tab1')).toEqual({ kind: 'same', factor: 1 });
    expect(planPasteUnits(undefined, settings('in'))).toEqual({ kind: 'same', factor: 1 });
  });
});

describe('scalePayloadForUnits: same real size for every kind of object', () => {
  const f = 1 / 25.4;
  const dim: DimensionEntity = {
    ...base, id: 'd', type: 'dimension', dimType: 'aligned', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 }, textPos: { x: 50, y: 10 },
    styleName: 'ISO-25', styleOverrides: { arrowSize: 3, precision: 2 },
  };
  const block: BlockDefinition = {
    name: 'BOLT', basePoint: { x: 5, y: 5 },
    entities: [{ ...base, id: 'b1', type: 'circle', center: { x: 5, y: 5 }, radius: 4 } as CadEntity],
    attDefs: [{ tag: 'TAG', prompt: 'Tag', defaultValue: 'A', position: { x: 0, y: 8 }, height: 2.5 } as NonNullable<BlockDefinition['attDefs']>[number]],
    wallCenterY: 50,
  };
  const entities: CadEntity[] = [
    { ...base, id: 'l', type: 'line', p1: { x: 1000, y: 0 }, p2: { x: 1100, y: 0 } } as CadEntity,
    { ...base, id: 't', type: 'text', position: { x: 0, y: 0 }, text: 'A', height: 2.5, rotation: 0.5 } as CadEntity,
    { ...base, id: 'h', type: 'hatch', loops: [[{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }]], pattern: 'ANSI31', scale: 2, angle: 45 } as CadEntity,
    { ...base, id: 'i', type: 'insert', blockName: 'BOLT', position: { x: 254, y: 0 }, scaleX: 2, scaleY: 2, rotation: 0,
      attributes: { TAG: 'B7' }, attributeOverrides: { TAG: { position: { x: 254, y: 8 }, height: 2.5 } } } as CadEntity,
    dim,
  ];
  const payload = {
    entities, blocks: { BOLT: block },
    textStyles: [{ name: 'Fixed', fontFamily: 'sans', height: 5, widthFactor: 1, obliqueDeg: 0, bold: false, italic: false } as const],
    dimStyles: [createBlankDocument('S', 'mm').dimStyle],
  };

  it('same units: returned untouched, every decimal kept', () => {
    expect(scalePayloadForUnits(payload, 1)).toBe(payload);
  });

  it('mm → inch: coordinates, sizes, blocks, dimensions, hatch, linetype scale and styles', () => {
    const out = scalePayloadForUnits(payload, f);
    const [line, text, hatch, ins, d] = out.entities as [any, any, any, any, DimensionEntity];
    expect(line.p1.x).toBeCloseTo(39.37007874015748, 12);
    expect(line.p2.x - line.p1.x).toBeCloseTo(3.937007874015748, 12);
    expect(text.height).toBeCloseTo(0.09842519685039369, 14);
    expect(text.rotation).toBe(0.5);
    expect(hatch.scale).toBeCloseTo(2 / 25.4, 14);
    expect(hatch.angle).toBe(45);
    expect(line.ltscale).toBeCloseTo(f, 14);
    // Insert: moves, keeps its own scale (the definition is converted), attributes keep their values.
    expect(ins.position.x).toBeCloseTo(10, 12);
    expect(ins.scaleX).toBe(2);
    expect(ins.attributes).toEqual({ TAG: 'B7' });
    expect(ins.attributeOverrides.TAG.height).toBeCloseTo(2.5 / 25.4, 14);
    const blk = out.blocks.BOLT;
    expect(blk.basePoint.x).toBeCloseTo(5 / 25.4, 14);
    expect((blk.entities[0] as any).radius).toBeCloseTo(4 / 25.4, 14);
    expect(blk.attDefs![0].height).toBeCloseTo(2.5 / 25.4, 14);
    expect(blk.wallCenterY).toBeCloseTo(50 / 25.4, 12);
    // Dimension: points scale, length overrides scale, precision stays; the new style is converted too.
    expect(d.p2.x).toBeCloseTo(100 / 25.4, 12);
    expect(d.styleOverrides!.arrowSize).toBeCloseTo(3 / 25.4, 14);
    expect(d.styleOverrides!.precision).toBe(2);
    expect(out.dimStyles[0].textHeight).toBeCloseTo(payload.dimStyles[0].textHeight / 25.4, 14);
    expect(out.dimStyles[0].precision).toBe(payload.dimStyles[0].precision);
    expect(out.textStyles[0].height).toBeCloseTo(5 / 25.4, 14);
    // The source objects are not changed.
    expect((payload.entities[0] as any).p1.x).toBe(1000);
  });

  it('a pasted mm dimension measures the inch value in an inch drawing, with text of the same real size', () => {
    const inch = createBlankDocument('In', 'in');
    const out = scalePayloadForUnits(payload, f);
    const target: CadDocument = { ...inch, dimStyles: [...(inch.dimStyles ?? []), ...out.dimStyles], entities: [out.entities[4]] };
    const g = computeDimensionGeometry(out.entities[4] as DimensionEntity, target);
    expect(g.label).toBe('3.94');
    const style = resolveDimStyle(out.entities[4] as DimensionEntity, target);
    expect(style.textHeight * 25.4).toBeCloseTo(payload.dimStyles[0].textHeight, 12);
    expect(style.arrowSize * 25.4).toBeCloseTo(3, 12);
  });
});
