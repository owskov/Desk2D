import { describe, expect, it } from 'vitest';
import {
  computeDimensionGeometry,
  createBlankDocument,
  resolveDimStyle,
  type CadDocument,
  type CadEntity,
  type DimensionEntity,
} from '@core/index';
import { parseDxf } from './parser';
import { writeDxf } from './writer';

/**
 * AutoCAD discards a whole DXF ("Invalid dimension style name ... drawing discarded") when a DIMENSION names a
 * dimension style that is not in the DIMSTYLE table. A drawing opened from a file without that style (or made by
 * another program) still names it, so Desk2D must write every style and block it refers to.
 */

type Pair = { code: number; value: string };
const pairsOf = (dxf: string): Pair[] => {
  const lines = dxf.split(/\r?\n/);
  const out: Pair[] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) out.push({ code: Number(lines[i].trim()), value: lines[i + 1].trim() });
  return out;
};

/** Names defined in a table (`0 <record>` then `2 <name>`), upper case as AutoCAD compares them. */
const tableNames = (pairs: Pair[], record: string): string[] => {
  const names: string[] = [];
  for (let i = 0; i < pairs.length; i++) {
    if (pairs[i].code !== 0 || pairs[i].value !== record) continue;
    for (let j = i + 1; j < pairs.length && pairs[j].code !== 0; j++) {
      if (pairs[j].code === 2) {
        names.push(pairs[j].value.toUpperCase());
        break;
      }
    }
  }
  return names;
};

/** Values of `code` in every `0 <entity>` record. */
const refs = (pairs: Pair[], entity: string, code: number): string[] => {
  const found: string[] = [];
  for (let i = 0; i < pairs.length; i++) {
    if (pairs[i].code !== 0 || pairs[i].value !== entity) continue;
    for (let j = i + 1; j < pairs.length && pairs[j].code !== 0; j++) {
      if (pairs[j].code === code && pairs[j].value) found.push(pairs[j].value.toUpperCase());
    }
  }
  return found;
};

const expectEveryReferenceDefined = (dxf: string) => {
  const pairs = pairsOf(dxf);
  const dimStyles = tableNames(pairs, 'DIMSTYLE');
  const blocks = tableNames(pairs, 'BLOCK_RECORD');
  const dimRefs = [...refs(pairs, 'DIMENSION', 3), ...refs(pairs, 'TOLERANCE', 3)];
  expect(dimRefs.length).toBeGreaterThan(0);
  for (const name of dimRefs) expect(dimStyles).toContain(name);
  for (const name of refs(pairs, 'INSERT', 2)) expect(blocks).toContain(name);
  expect(new Set(dimStyles).size).toBe(dimStyles.length);
  expect(new Set(blocks).size).toBe(blocks.length);
  // AutoCAD: "Invalid symbol table record name" discards the file.
  for (const name of dimStyles) expect(name).not.toMatch(/[<>/\\":;?*|=,`]/);
  const header = pairs.findIndex((p) => p.code === 9 && p.value === '$DIMSTYLE');
  expect(dimStyles).toContain(pairs[header + 1].value.toUpperCase());
  return { pairs, dimStyles, blocks };
};

const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true } as const;
const linear = (id: string, styleName?: string, extra: Partial<DimensionEntity> = {}): DimensionEntity => ({
  ...base,
  id,
  type: 'dimension',
  dimType: 'linear',
  p1: { x: 0, y: 0 },
  p2: { x: 100, y: 0 },
  textPos: { x: 50, y: 20 },
  ...(styleName ? { styleName } : {}),
  ...extra,
} as DimensionEntity);

function drawingWithMissingStyle(): CadDocument {
  const doc = createBlankDocument('Missing', 'mm');
  // The style the dimensions are shown with (not named Standard), so a wrong fallback would be visible.
  doc.dimStyle = { ...doc.dimStyle, name: 'ISO-25', textHeight: 3.5, arrowSize: 2.5, precision: 1, extOffset: 0.625 };
  doc.dimStyles = [doc.dimStyle];
  doc.blocks.PART = {
    name: 'PART',
    basePoint: { x: 0, y: 0 },
    entities: [linear('inBlock', 'InBlockOnly')],
  };
  doc.entities = [
    linear('model', 'Standard'),
    linear('override', 'Standard', { styleOverrides: { textHeight: 5 } }),
    { ...base, id: 'ins', type: 'insert', blockName: 'PART', position: { x: 0, y: 50 }, scaleX: 1, scaleY: 1, rotation: 0 } as CadEntity,
  ];
  doc.layouts[0].paperEntities = [linear('paper', 'PaperOnly')];
  return doc;
}

const shown = (doc: CadDocument, d: DimensionEntity) => {
  const ds = resolveDimStyle(d, doc);
  const sc = d.dimScale ?? ds.scale ?? 1;
  return { label: computeDimensionGeometry(d, doc).label, textHeight: ds.textHeight * sc, arrowSize: ds.arrowSize * sc };
};

const allDims = (doc: CadDocument): DimensionEntity[] =>
  [
    ...doc.entities,
    ...Object.values(doc.blocks).flatMap((b) => b.entities),
    ...doc.layouts.flatMap((l) => l.paperEntities ?? []),
  ].filter((e): e is DimensionEntity => e.type === 'dimension');

describe('DXF writer defines every referenced dimension style and block', () => {
  it('writes a missing dimension style with the values the dimension is shown with', () => {
    const doc = drawingWithMissingStyle();
    const dxf = writeDxf(doc);
    const { dimStyles } = expectEveryReferenceDefined(dxf);
    expect(dimStyles).toEqual(expect.arrayContaining(['STANDARD', 'INBLOCKONLY', 'PAPERONLY', 'ISO-25']));

    const back = parseDxf(dxf);
    const before = new Map(allDims(doc).map((d) => [d.id, shown(doc, d)]));
    const reopened = allDims(back);
    expect(reopened).toHaveLength(4);
    // Same labels and sizes after save -> open, including the dimension with its own DSTYLE override.
    expect(reopened.map((d) => shown(back, d)).sort((a, b) => a.textHeight - b.textHeight)).toEqual(
      [...before.values()].sort((a, b) => a.textHeight - b.textHeight),
    );
    const standard = back.dimStyles?.find((s) => s.name.toUpperCase() === 'STANDARD');
    expect(standard).toMatchObject({ textHeight: 3.5, arrowSize: 2.5, precision: 1, extOffset: 0.625 });
  });

  it('opens a file whose dimensions name a style it does not define and saves a complete file', () => {
    const src = [
      '0', 'SECTION', '2', 'HEADER', '9', '$ACADVER', '1', 'AC1009', '9', '$INSUNITS', '70', '4', '0', 'ENDSEC',
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'DIMENSION', '8', '0', '10', '100', '20', '20', '30', '0', '11', '50', '21', '20', '31', '0', '70', '0',
      '3', 'Standard', '13', '0', '23', '0', '33', '0', '14', '100', '24', '0', '34', '0', '50', '0',
      '0', 'ENDSEC', '0', 'EOF', '',
    ].join('\n');
    const doc = parseDxf(src);
    expect(allDims(doc)[0].styleName).toBe('Standard');
    const { dimStyles } = expectEveryReferenceDefined(writeDxf(doc));
    expect(dimStyles).toContain('STANDARD');
  });

  it('gives a reference that differs only in letter case its own record, as Desk2D shows it', () => {
    const doc = drawingWithMissingStyle();
    doc.dimStyles = [doc.dimStyle, { ...doc.dimStyle, name: 'Standard', textHeight: 2.5 }];
    doc.entities = [linear('upper', 'STANDARD'), linear('exact', 'Standard')];
    doc.blocks = {};
    doc.layouts[0].paperEntities = [];
    const dxf = writeDxf(doc);
    const { dimStyles, pairs } = expectEveryReferenceDefined(dxf);
    // Desk2D compares style names exactly, so STANDARD is shown with the current style (3.5), Standard with 2.5.
    expect(dimStyles).toEqual(expect.arrayContaining(['STANDARD', 'STANDARD_2']));
    expect(refs(pairs, 'DIMENSION', 3)).toEqual(['STANDARD_2', 'STANDARD']);
    const back = parseDxf(dxf);
    expect(allDims(back).map((d) => shown(back, d).textHeight)).toEqual([3.5, 2.5]);
  });

  it('renames table names AutoCAD rejects in the saved file only, without clashes, and every reference follows', () => {
    const doc = createBlankDocument('Names', 'mm');
    const layer = (name: string, color: string) => ({ ...doc.layers[0], name, color });
    doc.layers = [doc.layers[0], layer('Walls/Ext', '#ff0000'), layer('Walls_Ext', '#00ff00'), layer(' Lead ', '#0000ff')];
    const line = (id: string, layerName: string) =>
      ({ ...base, id, layer: layerName, type: 'line', p1: { x: 0, y: 0 }, p2: { x: 1, y: 1 } }) as CadEntity;
    const ins = (id: string, blockName: string) =>
      ({ ...base, id, type: 'insert', blockName, position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 }) as CadEntity;
    const block = (name: string, entities: CadEntity[]) => ({ name, basePoint: { x: 0, y: 0 }, entities });
    doc.blocks = {
      'A:B': block('A:B', [line('b1', 'Walls/Ext')]),
      A_B: block('A_B', [line('b2', 'Walls_Ext')]),
      '*I70': block('*I70', [line('b3', ' Lead ')]),
      // A user block with the name the writer would give the first dimension block.
      '*D1': block('*D1', [line('b4', '0')]),
    };
    doc.dimStyle = { ...doc.dimStyle, name: 'ISO=25' };
    doc.dimStyles = [doc.dimStyle];
    doc.entities = [ins('i1', 'A:B'), ins('i2', 'A_B'), ins('i3', '*I70'), ins('i4', '*D1'), linear('d1'), line('l1', 'Walls/Ext')];
    const dxf = writeDxf(doc);
    const { pairs, blocks } = expectEveryReferenceDefined(dxf);
    const layers = tableNames(pairs, 'LAYER');
    expect(layers).toEqual(['0', 'WALLS_EXT_2', 'WALLS_EXT', 'LEAD']);
    // Only an anonymous block may start with '*'.
    for (const name of [...layers, ...blocks]) expect(name.replace(/^\*/, '')).not.toMatch(/[<>/\\":;?*|=,`]|^\s|\s$/);
    expect(blocks).toEqual(expect.arrayContaining(['A_B_2', 'A_B', '*UI70', '*D1', '*D2']));
    // Valid names stay; the renamed ones do not take their place.
    expect(refs(pairs, 'INSERT', 2)).toEqual(['A_B_2', 'A_B', '*UI70', '*D1']);
    expect(refs(pairs, 'LINE', 8)).toEqual(expect.arrayContaining(['WALLS_EXT_2', 'WALLS_EXT', 'LEAD']));
    expect(refs(pairs, 'DIMENSION', 2)).toEqual(['*D2']);
    // Reopened: the same geometry on layers with the same colours.
    const back = parseDxf(dxf);
    const colourOf = (d: CadDocument, layerName: string) => d.layers.find((l) => l.name === layerName)?.color.toLowerCase();
    expect(colourOf(back, 'Walls_Ext_2')).toBe('#ff0000');
    expect(colourOf(back, 'Walls_Ext')).toBe('#00ff00');
    expect(colourOf(back, 'Lead')).toBe('#0000ff');
    // (The DXF reader leaves out *D blocks, as AutoCAD's own dimension blocks.)
    expect(Object.values(back.blocks).map((b) => b.entities.length)).toEqual([1, 1, 1]);
    expect(back.entities.filter((e) => e.type === 'insert')).toHaveLength(4);
  });

  it('defines an empty block for an INSERT whose block is missing, also inside a block', () => {
    const doc = drawingWithMissingStyle();
    doc.blocks.OUTER = {
      name: 'OUTER',
      basePoint: { x: 0, y: 0 },
      entities: [{ ...base, id: 'nested', type: 'insert', blockName: 'GoneInner', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 } as CadEntity],
    };
    doc.entities.push(
      { ...base, id: 'gone', type: 'insert', blockName: 'Gone', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 } as CadEntity,
      { ...base, id: 'outer', type: 'insert', blockName: 'OUTER', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 } as CadEntity,
      // PART in another letter case: Desk2D shows nothing for it (names compared exactly), so it gets its own empty block.
      { ...base, id: 'case', type: 'insert', blockName: 'part', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 } as CadEntity,
    );
    const dxf = writeDxf(doc);
    const { blocks, pairs } = expectEveryReferenceDefined(dxf);
    expect(blocks).toEqual(expect.arrayContaining(['GONE', 'GONEINNER', 'PART', 'OUTER', 'PART_2']));
    expect(tableNames(pairs, 'BLOCK').filter((n) => n === 'GONE')).toHaveLength(1);
    const back = parseDxf(dxf);
    expect(back.entities.filter((e) => e.type === 'insert')).toHaveLength(doc.entities.filter((e) => e.type === 'insert').length);
    expect(back.blocks.Gone?.entities ?? []).toHaveLength(0);
  });

  it('writes a style name AutoCAD accepts for the unnamed style of an old DWG, in the table and every reference', () => {
    const doc = createBlankDocument('R11', 'mm');
    doc.dimStyle = { ...doc.dimStyle, name: '*UNNAMED', textHeight: 3 };
    doc.dimStyles = [doc.dimStyle];
    doc.entities = [linear('d1', '*UNNAMED'), linear('d2')];
    const dxf = writeDxf(doc);
    const { dimStyles } = expectEveryReferenceDefined(dxf);
    expect(dimStyles).toEqual(['_UNNAMED']);
    const back = parseDxf(dxf);
    expect(allDims(back).map((d) => shown(back, d))).toEqual(allDims(doc).map((d) => shown(doc, d)));
  });
});
