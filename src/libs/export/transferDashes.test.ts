import { describe, expect, it } from 'vitest';
import {
  bindXrefGroup, clipboardLinetypesOf, createBlankDocument, createWBlockDocument, createXrefWithLinetypes, makeBaseProps, planPasteLinetypes,
  purgeDocument, reloadXrefEntity, switchDocumentUnits, symbolUnitScale, type CadDocument, type InsertEntity, type LineEntity,
} from '@core/index';
import { scalePayloadForUnits } from '@core/pasteUnits';
import { collectCopyTables } from '@core/pasteTables';
import { parseDwg, writeDwgR2000 } from '@dwg/index';
import { writeDxf } from '@dxf/writer';
import { parseDxf } from '@dxf/parser';
import { serializeDrawingDwg } from './drawingDwg';
import { entryFromDrawing, myBlocksFileText, parseMyBlocksFile, prepareInsert } from './myBlocks';
import { exportDocumentToPdf } from './pdfExporter';
import { deserializeProject, serializeProject } from './projectIO';
import { exportDocumentToSvg } from './svgExporter';

const zero = { x: 0, y: 0 };
function insert(doc: CadDocument, blockName: string, scale = 1): InsertEntity {
  return { ...makeBaseProps(doc), type: 'insert', blockName, position: zero, rotation: 0, scaleX: scale, scaleY: scale };
}

function drawing(unit: 'in' | 'mm', filePattern = false) {
  const d = createBlankDocument('Lines', unit);
  const mm = unit === 'in' ? 25.4 : 1;
  if (filePattern) {
    d.settings.linetypeUnits = 'drawing';
    d.settings.linetypePatterns = { DASHED: [2.54 / mm, -1.27 / mm] };
  }
  const line = (height: number, ltscale: number): LineEntity => {
    const y = height / mm;
    return { ...makeBaseProps(d), type: 'line', linetype: 'DASHED', ltscale, p1: { x: 0, y }, p2: { x: 127 / mm, y } };
  };
  d.blocks.B = { name: 'B', basePoint: zero, entities: [line(20, 1), line(30, 2)] };
  d.entities = [line(0, 1), line(10, 2), insert(d, 'B')];
  return d;
}

// Read the actual PDF dash operator in points, after a save/open, at 1:1.
function printed(doc: CadDocument) {
  const d = deserializeProject(serializeProject(doc));
  const bytes = exportDocumentToPdf(d, {
    ...d.layouts[0], paperSize: 'A3', orientation: 'landscape', scale: 1, viewports: [], paperEntities: [], showTitleBlock: false,
  });
  const pdf = new TextDecoder('latin1').decode(bytes);
  return [...pdf.matchAll(/\[([\d. ]+)\] 0 d/g)].map((m) =>
    m[1].trim().split(/ +/).map((pt) => Number((Number(pt) * 25.4 / 72).toFixed(3))));
}

describe.each([['in', 'mm'], ['mm', 'in'], ['in', 'in'], ['mm', 'mm']] as const)('1:1 dashes %s to %s', (from, to) => {
  const factor = symbolUnitScale(from, to);

  it('only compensates for different paper LTSCALE when converting units', () => {
    const src = drawing(from);
    const target = drawing(to);
    src.settings.ltscale = 1.5;
    target.settings.ltscale = 0.75;
    const plan = planPasteLinetypes(clipboardLinetypesOf(src.settings), target.settings, factor, ['DASHED']);
    expect(plan.ltscaleFactor).toBe(from === to ? 1 : 2);
  });

  it('converts pasted geometry once and keeps paper dashes on lines and in blocks', () => {
    const src = drawing(from);
    const target = createBlankDocument('Target', to);
    const payload = scalePayloadForUnits({ entities: src.entities, blocks: src.blocks, textStyles: [], dimStyles: [] }, factor);
    const result = printed({ ...target, ...payload });
    expect(result.map(([dash]) => dash)).toEqual([1.905, 3.81, 1.905, 3.81]);
    expect(result).toEqual(printed(src));
  });

  it('INSERT from a My Blocks file, including the nested block', () => {
    const src = drawing(from);
    src.blocks.Part = { name: 'Part', basePoint: zero, entities: src.entities };
    const file = myBlocksFileText([entryFromDrawing(src, 'Part', 'part', '2020-01-01T00:00:00Z')]);
    const [entry] = parseMyBlocksFile(file, () => 'read');
    const target = createBlankDocument('Target', to);
    const prep = prepareInsert(target, entry, 'keep');
    target.blocks = prep.defs;
    target.entities = [insert(target, prep.rootName, symbolUnitScale(entry.unit, to))];
    expect(printed(target)).toEqual(printed(src));
  });

  for (const file of [false, true]) {
    it(`UNITSWITCH with ${file ? 'file' : 'paper'} patterns`, () => {
      const src = drawing(from, file);
      const before = printed(src);
      expect(printed(switchDocumentUnits(src, to).doc)).toEqual(before);
      expect(printed(src)).toEqual(before);
    });

    it(`WBLOCK selection via DWG and UNITSWITCH with ${file ? 'file' : 'paper'} patterns`, async () => {
      const src = drawing(from, file);
      const part = createWBlockDocument(src, { kind: 'selection', name: 'Part', basePoint: zero, entityIds: new Set(src.entities.map(e => e.id)) });
      expect(printed(part)).toEqual(printed(src));
      const reopened = (await parseDwg(writeDwgR2000(part), 'part.dwg')).doc;
      expect(printed(reopened)).toEqual(printed(src));
      expect(printed(switchDocumentUnits(reopened, to).doc)).toEqual(printed(src));
    });

    it.each(['bind', 'insert'] as const)(`XATTACH and %s with ${file ? 'file' : 'paper'} patterns`, (mode) => {
      const src = drawing(from, file);
      const host = createBlankDocument('Target', to);
      if (from !== to) src.entities[2] = insert(src, 'B', 1.5);
      if (file) host.settings.linetypeUnits = 'drawing';
      const { xref, patterns } = createXrefWithLinetypes(host, src, 'part.f2d', zero, factor);
      host.entities = [xref];
      if (patterns) host.settings.linetypePatterns = patterns;
      const attached = deserializeProject(serializeProject(host));
      expect(printed(attached)).toEqual(printed(src));
      expect(printed(bindXrefGroup(attached, xref.id, mode))).toEqual(printed(src));
      const switched = switchDocumentUnits(attached, from).doc;
      expect(printed(bindXrefGroup(switched, xref.id, mode))).toEqual(printed(src));
    });
  }
});

it.each([false, true])('XRELOAD preserves converted dashes through repeat reload, save and bind (name conflict: %s)', async (conflict) => {
  const src = drawing('in', true);
  src.settings.linetypePatterns = { DASHED: [0.5, -0.25] };
  src.blocks.B.entities = src.blocks.B.entities.slice(0, 1);
  src.entities = [insert(src, 'B', 2)];
  const host = createBlankDocument('Target', 'mm');
  host.settings.linetypeUnits = 'drawing';
  host.settings.ltscale = 2;
  if (conflict) host.settings.linetypePatterns = { DASHED: [4, -2] };
  const { xref, patterns } = createXrefWithLinetypes(host, src, 'part.f2d', zero, 25.4);
  host.entities = [xref];
  host.settings.linetypePatterns = { ...host.settings.linetypePatterns, ...patterns };
  // The block doubles the line's length, not the 0.5 in dash or the 0.25 in gap.
  const expected = [[12.7, 6.35]];
  expect(printed(src)).toEqual(expected);
  expect(printed(host)).toEqual(expected);
  let doc = host;
  for (let i = 0; i < 2; i++) {
    doc = reloadXrefEntity(deserializeProject(serializeProject(doc)), xref.id, src);
    expect(printed(doc)).toEqual(expected);
    expect(printed(bindXrefGroup(doc, xref.id))).toEqual(expected);
  }
  for (const opened of [parseDxf(writeDxf(doc, { xrefsAsBlocks: true })), (await parseDwg(serializeDrawingDwg(doc).bytes, 'host.dwg')).doc]) {
    expect(printed(opened)).toEqual(expected);
    expect(printed(bindXrefGroup(opened, opened.entities[0].id))).toEqual(expected);
  }
});

it('COPYCLIP collects styles after a back edge and copies a shared definition just once', () => {
  const d = drawing('mm');
  d.blocks.A = { name: 'A', basePoint: zero, entities: [insert(d, 'B')] };
  d.blocks.B.entities.push(insert(d, 'A'), {
    ...makeBaseProps(d), type: 'text', styleName: 'label', text: 'T', height: 2, align: 'left', rotation: 0, position: zero,
  }, {
    ...makeBaseProps(d), type: 'dimension', dimType: 'aligned', p1: zero, p2: { x: 10, y: 0 }, textPos: zero, styleName: 'size',
  });
  d.textStyles = [{ name: 'Label', fontFamily: 'sans', height: 0, widthFactor: 1, obliqueDeg: 0, bold: false, italic: false }];
  d.dimStyles = [{ ...d.dimStyle, name: 'Size' }];
  const copy = collectCopyTables(d, [insert(d, 'A'), insert(d, 'B')]);
  expect(copy.blocks).toEqual(d.blocks);
  expect(copy.blocks.B.entities).not.toBe(d.blocks.B.entities);
  expect(copy.textStyles).toEqual(d.textStyles);
  expect(copy.dimStyles).toEqual(d.dimStyles);
});

it('a block cycle still permits WBLOCK, PURGE and file exports', () => {
  const d = drawing('mm');
  d.blocks.A = { name: 'A', basePoint: zero, entities: [insert(d, 'B')] };
  d.blocks.B.entities.push(insert(d, 'A'));
  d.entities = [insert(d, 'A')];
  const part = createWBlockDocument(d, { kind: 'block', blockName: 'A' });
  expect(Object.keys(purgeDocument(part).doc.blocks).sort()).toEqual(['A', 'B']);
  expect(printed(part).length).toBeGreaterThan(0);
  expect(exportDocumentToSvg(part)).toContain('<svg');
  expect(writeDxf(part)).toContain('EOF');
  expect(writeDwgR2000(part).length).toBeGreaterThan(0);
});
