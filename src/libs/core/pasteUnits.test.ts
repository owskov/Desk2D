import { describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  type BlockDefinition,
  type CadDocument,
  type CadEntity,
  type CadUnit,
  type DimensionEntity,
  type HatchEntity,
  type InsertClipFilter,
  type InsertEntity,
  type LineEntity,
} from './types';
import { clipboardUnitsOf, formatUnitFactor, planPasteUnits, scaleEntityForUnits, scalePayloadForUnits } from './pasteUnits';
import { computeDimensionGeometry, resolveDimStyle } from './entityOps';
import { clipFilterToWrite, filterDrawingOutline, withInsertClip, withInsertClipOff } from './blockClip';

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
    expect(line.ltscale).toBe(1);
    expect(ins.ltscale).toBe(1);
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

  it('in → mm: a clipped block with XCLIP OFF scales clipFilter so XCLIP ON restores 25.4x clip', () => {
    const src = createBlankDocument('In', 'in');
    const blk: BlockDefinition = {
      name: 'PLATE',
      basePoint: { x: 1, y: 0.5 },
      entities: [{ ...base, id: 'l1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 10, y: 4 } } as CadEntity],
    };
    src.blocks.PLATE = blk;
    const rawIns: InsertEntity = {
      ...base,
      id: 'ins1',
      type: 'insert',
      blockName: 'PLATE',
      position: { x: 3, y: 2 },
      scaleX: 1.5,
      scaleY: 1,
      rotation: 0.4,
    };
    const clipIn = [{ x: 2, y: -1 }, { x: 6, y: -1 }, { x: 6, y: 1 }, { x: 2, y: 1 }];
    const clipped = withInsertClip(rawIns, clipIn);
    const clipOff = withInsertClipOff(clipped, true, src)!;
    expect(clipOff.clipPolygon).toBeUndefined();
    expect(clipOff.clipFilter?.off).toBe(true);

    // Also test a rich filter with non-identity UCS transform, origin, normal, front/back planes, and inverted boundary.
    const richFilter: InsertClipFilter = {
      ...clipOff.clipFilter!,
      transform: [0, -1, 0, 10, 1, 0, 0, -5, 0, 0, 1, 2],
      origin: { x: 1, y: 2, z: 3 },
      normal: { x: 0, y: 0, z: 1 },
      front: 4,
      back: -2,
      inverted: [{ x: 3, y: -0.5 }, { x: 5, y: 0.5 }],
    };
    const richIns: InsertEntity = { ...clipOff, id: 'ins2', clipFilter: richFilter };
    const origRichOutline = filterDrawingOutline(richIns, richFilter, src)!;
    expect(origRichOutline).not.toBeNull();

    const scaled = scalePayloadForUnits(
      { entities: [clipOff, richIns], blocks: { PLATE: blk }, textStyles: [], dimStyles: [] },
      25.4,
    );
    const dst = createBlankDocument('Mm', 'mm');
    dst.blocks.PLATE = scaled.blocks.PLATE;

    const scaledOff = scaled.entities[0] as InsertEntity;
    expect(scaledOff.clipPolygon).toBeUndefined();
    expect(scaledOff.clipFilter?.off).toBe(true);
    const turnedOn = withInsertClipOff(scaledOff, false, dst)!;
    expect(turnedOn).not.toBeNull();
    expect(turnedOn.clipPolygon).toHaveLength(4);
    for (let i = 0; i < 4; i++) {
      expect(turnedOn.clipPolygon![i].x).toBeCloseTo(clipIn[i].x * 25.4, 9);
      expect(turnedOn.clipPolygon![i].y).toBeCloseTo(clipIn[i].y * 25.4, 9);
    }

    // Rich filter: outline scales by exact 25.4, planes/origin/inverted scale, normal stays unit vector.
    const scaledRich = scaled.entities[1] as InsertEntity;
    const sf = scaledRich.clipFilter!;
    const scaledRichOutline = filterDrawingOutline(scaledRich, sf, dst)!;
    expect(scaledRichOutline).toHaveLength(origRichOutline.length);
    for (let i = 0; i < origRichOutline.length; i++) {
      expect(scaledRichOutline[i].x).toBeCloseTo(origRichOutline[i].x * 25.4, 9);
      expect(scaledRichOutline[i].y).toBeCloseTo(origRichOutline[i].y * 25.4, 9);
    }
    expect(sf.origin!.x).toBeCloseTo(25.4, 9);
    expect(sf.origin!.y).toBeCloseTo(50.8, 9);
    expect(sf.origin!.z).toBeCloseTo(76.2, 9);
    expect(sf.normal).toEqual({ x: 0, y: 0, z: 1 });
    expect(sf.front).toBeCloseTo(4 * 25.4, 9);
    expect(sf.back).toBeCloseTo(-2 * 25.4, 9);
    expect(sf.inverted![0].x).toBeCloseTo(3 * 25.4, 9);

    // Active clip with clipFilter: clipFilterToWrite keeps the scaled filter (preserving front/back/inverted).
    const activeRich: InsertEntity = { ...scaledRich, clipFilter: { ...sf, off: undefined }, clipPolygon: scaledRichOutline };
    expect(clipFilterToWrite(activeRich, dst)?.front).toBeCloseTo(4 * 25.4, 9);
  });

  it('scales unit-dependent metadata across entity types and block definitions (arrayMeta, cam, nest, hatch, attDefs)', () => {
    const k = 25.4;
    const lineWithMeta: LineEntity = {
      ...base,
      id: 'lm',
      type: 'line',
      p1: { x: 1, y: 2 },
      p2: { x: 5, y: 2 },
      arrayMeta: { arrayId: 'a1', kind: 'rect', rows: 2, cols: 3, rowSpacing: 10, colSpacing: 20, center: { x: 4, y: 5 }, pathSpacing: 6 },
      camKerf: { sourceId: 's1', width: 0.2, sourceSig: 'x', pathSig: 'y', outer: true },
      camDogbone: { bitDiameter: 0.25, style: 'dogbone' },
      nestCopy: { run: 'r1', role: 'part', sheetBox: { x: 1, y: 2, w: 48, h: 96 } },
      cutListMeta: { partName: 'Side', thickness: 0.75, grainAngleDeg: 90, quantity: 2, kerf: 0.006 },
    };
    const insWithMeta: InsertEntity = {
      ...base,
      id: 'im',
      type: 'insert',
      blockName: 'CAB',
      position: { x: 2, y: 3 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      arrayMeta: { arrayId: 'a2', kind: 'polar', count: 4, center: { x: 10, y: 20 }, fillAngleDeg: 360 },
      cutListMeta: { thickness: 0.5 },
    };
    const hatch: HatchEntity = {
      ...base,
      id: 'hm',
      type: 'hatch',
      loops: [[{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 2, y: 2 }]],
      pattern: 'ANSI31',
      scale: 1,
      angle: 0,
      gapTolerance: 0.05,
    };
    const blk: BlockDefinition = {
      name: 'CAB',
      basePoint: { x: 0, y: 0 },
      entities: [],
      attDefs: [{ tag: 'NOTE', prompt: 'Note', defaultValue: '', position: { x: 1, y: 2 }, height: 0.2, multiline: true, width: 4 }],
      attrParamLinks: [
        { tag: 'W', paramId: 'p1', prop: 'stretchX', baseValue: 24 },
        { tag: 'ANG', paramId: 'p2', prop: 'extraRotation', baseValue: 90 },
      ],
    };

    const out = scalePayloadForUnits(
      { entities: [lineWithMeta, insWithMeta, hatch], blocks: { CAB: blk }, textStyles: [], dimStyles: [] },
      k,
    );
    const outLine = out.entities[0] as LineEntity;
    expect(outLine.arrayMeta!.rowSpacing).toBeCloseTo(10 * k, 9);
    expect(outLine.arrayMeta!.colSpacing).toBeCloseTo(20 * k, 9);
    expect(outLine.arrayMeta!.center).toEqual({ x: 4 * k, y: 5 * k });
    expect(outLine.arrayMeta!.pathSpacing).toBeCloseTo(6 * k, 9);
    expect(outLine.camKerf!.width).toBeCloseTo(0.2 * k, 9);
    expect(outLine.camDogbone!.bitDiameter).toBeCloseTo(0.25 * k, 9);
    expect(outLine.nestCopy!.sheetBox).toEqual({ x: 1 * k, y: 2 * k, w: 48 * k, h: 96 * k });
    expect(outLine.cutListMeta!.thickness).toBeCloseTo(0.75 * k, 9);
    expect(outLine.cutListMeta!.grainAngleDeg).toBe(90);
    expect(outLine.cutListMeta!.kerf).toBeCloseTo(0.006 * k, 9);

    const outIns = out.entities[1] as InsertEntity;
    expect(outIns.arrayMeta!.center).toEqual({ x: 10 * k, y: 20 * k });
    expect(outIns.arrayMeta!.fillAngleDeg).toBe(360);
    expect(outIns.cutListMeta!.thickness).toBeCloseTo(0.5 * k, 9);

    const outHatch = out.entities[2] as HatchEntity;
    expect(outHatch.gapTolerance).toBeCloseTo(0.05 * k, 9);

    const outBlk = out.blocks.CAB;
    expect(outBlk.attDefs![0].width).toBeCloseTo(4 * k, 9);
    expect(outBlk.attrParamLinks![0].baseValue).toBeCloseTo(24 * k, 9);
    expect(outBlk.attrParamLinks![1].baseValue).toBe(90);

    // Direct scaleEntityForUnits also does not mutate the source entity.
    const scaledDirect = scaleEntityForUnits(lineWithMeta, k) as LineEntity;
    expect(scaledDirect.arrayMeta!.rowSpacing).toBeCloseTo(10 * k, 9);
    expect(lineWithMeta.arrayMeta!.rowSpacing).toBe(10);
  });
});
