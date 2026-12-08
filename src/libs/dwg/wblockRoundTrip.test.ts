import { describe, expect, it } from 'vitest';
import {
  BlockDefinition,
  createBlankDocument,
  createWBlockDocument,
  getWBlockModelSpaceAttDefs,
  InsertEntity,
  makeBaseProps,
} from '@core/index';
import { getLibreDwg } from './reader';
import { describeBlockMetaDropped, detectDwgVersion, parseDwg, writeDwgR2000, writeDwgR2000WithReport } from './index';

/** Optional: `DESK2D_DWG_TEST_OUT=<dir>` keeps the generated files for external validation (dwgread, AutoCAD, …). */
const OUT_DIR = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env
  ?.DESK2D_DWG_TEST_OUT;
async function keep(name: string, bytes: Uint8Array): Promise<void> {
  if (!OUT_DIR) return;
  const fsModName = 'node:fs';
  const fs = (await import(/* @vite-ignore */ fsModName)) as {
    mkdirSync: (p: string, o: { recursive: boolean }) => void;
    writeFileSync: (p: string, d: Uint8Array) => void;
  };
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(`${OUT_DIR.replace(/[\\/]+$/, '')}/${name}`, bytes);
}

/** WBLOCK writes the same thing App.handleExportWBlock does: createWBlockDocument + model-space field definitions. */
function office() {
  const doc = createBlankDocument('Kontor', 'mm');
  const blk: BlockDefinition = {
    name: 'SKRIVEBORD',
    basePoint: { x: 0, y: 0 },
    entities: [
      {
        ...makeBaseProps(doc),
        id: 'r',
        type: 'polyline',
        closed: true,
        vertices: [
          { x: 0, y: 0 },
          { x: 1600, y: 0 },
          { x: 1600, y: 800 },
          { x: 0, y: 800 },
        ],
      },
    ],
    attDefs: [{ tag: 'SEAT', prompt: 'Seat no.', defaultValue: '?', position: { x: 800, y: 400 }, height: 120, align: 'center' }],
    dynamicParams: [{ id: 'p1', kind: 'stretch', name: 'Width', position: { x: 1600, y: 400 }, axis: 'x' }],
  };
  doc.blocks.SKRIVEBORD = blk;
  const ins: InsertEntity = {
    ...makeBaseProps(doc),
    id: 't4',
    type: 'insert',
    blockName: 'SKRIVEBORD',
    position: { x: 6000, y: 0 },
    scaleX: 1,
    scaleY: 1,
    rotation: 0,
    attributes: { SEAT: '4' },
  };
  doc.entities = [ins];
  return doc;
}

describe('WBLOCK → DWG R2000 round-trip', () => {
  it('a block saved as a file is a modern DWG (AC1015) that keeps its fields and dynamic grips', async () => {
    const doc = office();
    const wdoc = createWBlockDocument(doc, { kind: 'block', blockName: 'SKRIVEBORD' });
    const bytes = writeDwgR2000(wdoc, { modelSpaceAttDefs: getWBlockModelSpaceAttDefs(doc, 'SKRIVEBORD') });
    expect(detectDwgVersion(bytes)).toBe('AC1015');

    const res = await parseDwg(bytes, 'SKRIVEBORD.dwg');
    expect(res.version).toBe('AC1015');
    // Geometry of the block is in model space of the new file.
    expect(res.doc.entities.some((e) => e.type === 'polyline')).toBe(true);
    expect(res.doc.entities.filter((e) => e.type === 'text').map((e) => e.text)).toEqual(['SEAT']);
    // The block definition travels along with its attribute field and stretch grip.
    const back = res.doc.blocks.SKRIVEBORD;
    expect(back).toBeDefined();
    expect(back.attDefs).toEqual([expect.objectContaining({ tag: 'SEAT', defaultValue: '?' })]);
    expect(back.dynamicParams).toEqual([expect.objectContaining({ kind: 'stretch', name: 'Width', axis: 'x', position: { x: 1600, y: 400 } })]);
  });

  it('a WBLOCK of selected objects keeps a block copy with its value and grip, relative to the picked base point', async () => {
    const doc = office();
    const wdoc = createWBlockDocument(doc, { kind: 'selection', entityIds: new Set(['t4']), basePoint: { x: 6000, y: 0 }, name: 'part' });
    const res = await parseDwg(writeDwgR2000(wdoc), 'part.dwg');
    expect(res.version).toBe('AC1015');
    const ins = res.doc.entities.find((e): e is InsertEntity => e.type === 'insert');
    expect(ins?.blockName).toBe('SKRIVEBORD');
    expect(ins?.position.x).toBeCloseTo(0, 6);
    expect(ins?.attributes?.SEAT).toBe('4');
    expect(res.doc.blocks.SKRIVEBORD.dynamicParams?.[0].name).toBe('Width');
  });

  it('a stretched copy stays an editable copy of its block (value, stretch, grips) and other CAD programs see the stretched shape', async () => {
    const doc = office();
    const ins = doc.entities[0] as InsertEntity;
    ins.dynamicValues = { stretchX: 400 };
    const wdoc = createWBlockDocument(doc, { kind: 'selection', entityIds: new Set(['t4']), basePoint: { x: 6000, y: 0 }, name: 'stretched' });
    const bytes = writeDwgR2000(wdoc);
    await keep('wblock-stretched-copy.dwg', bytes);
    const res = await parseDwg(bytes, 'stretched.dwg');
    expect(res.recoveredWithError).toBeFalsy();

    const inserts = res.doc.entities.filter((e): e is InsertEntity => e.type === 'insert');
    expect(inserts).toHaveLength(1);
    const back = inserts[0];
    expect(back.blockName).toBe('SKRIVEBORD');
    expect(back.dynamicValues?.stretchX).toBe(400);
    expect(back.attributes?.SEAT).toBe('4');
    expect(back.position.x).toBeCloseTo(0, 6);
    expect(back.scaleX).toBe(1);
    expect(back.rotation).toBeCloseTo(0, 9);
    expect(res.doc.blocks.SKRIVEBORD.dynamicParams?.[0]).toEqual(expect.objectContaining({ kind: 'stretch', name: 'Width' }));
    // The `*U` helper block only served the stretched copy, so it is not kept as a Desk2D block.
    expect(Object.keys(res.doc.blocks).filter((k) => k.startsWith('*'))).toEqual([]);

    // What other CAD programs see: an INSERT of an anonymous block whose outline is 400 wider.
    const libredwg = await getLibreDwg();
    const ptr = libredwg.dwg_read_data(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, 0);
    expect(ptr).toBeTruthy();
    const { database } = libredwg.convertEx(ptr!);
    libredwg.dwg_free(ptr!);
    type RawBlock = { name: string; entities?: Array<Record<string, unknown>> };
    const recs = database.tables.BLOCK_RECORD.entries as unknown as RawBlock[];
    const ms = recs.find((b) => b.name.toUpperCase() === '*MODEL_SPACE');
    const rawIns = (ms?.entities ?? []).find((e) => e.type === 'INSERT') as { name?: string } | undefined;
    expect(rawIns?.name).toMatch(/^\*U\d+$/);
    const anon = recs.find((b) => b.name === rawIns?.name);
    const outline = (anon?.entities ?? []).find((e) => e.type === 'LWPOLYLINE') as { vertices?: Array<{ x: number }> } | undefined;
    expect(Math.max(...(outline?.vertices ?? []).map((v) => v.x))).toBeCloseTo(2000, 6);
  });

  it('flipped and visibility-state copies come back with the same transform and state', async () => {
    const doc = office();
    const blk = doc.blocks.SKRIVEBORD;
    blk.entities.push({ ...makeBaseProps(doc), id: 'lamp', type: 'circle', center: { x: 200, y: 600 }, radius: 80 });
    blk.dynamicParams = [
      ...(blk.dynamicParams ?? []),
      { id: 'v1', kind: 'visibility', name: 'Lamp', position: { x: 0, y: 800 }, states: { On: [0, 1], Off: [0] } },
    ];
    const ins = doc.entities[0] as InsertEntity;
    ins.rotation = 0.5;
    ins.dynamicValues = { stretchY: -100, flipX: true, extraRotation: 0.25, visibilityState: 'Off' };
    const bytes = writeDwgR2000(createWBlockDocument(doc, { kind: 'selection', entityIds: new Set(['t4']), basePoint: { x: 6000, y: 0 }, name: 'flip' }));
    await keep('wblock-flipped-visibility.dwg', bytes);
    const res = await parseDwg(bytes, 'flip.dwg');
    const back = res.doc.entities.find((e): e is InsertEntity => e.type === 'insert')!;
    expect(back.blockName).toBe('SKRIVEBORD');
    expect(back.dynamicValues).toEqual({ stretchY: -100, flipX: true, extraRotation: 0.25, visibilityState: 'Off' });
    expect(back.scaleX).toBeCloseTo(1, 9);
    expect(back.scaleY).toBeCloseTo(1, 9);
    expect(back.rotation).toBeCloseTo(0.5, 9);
    expect(back.attributes?.SEAT).toBe('4');
  });

  it('visibility states still point at the same geometry when a patterned hatch is written as many lines', async () => {
    const doc = office();
    const blk = doc.blocks.SKRIVEBORD;
    blk.entities = [
      {
        ...makeBaseProps(doc),
        id: 'h',
        type: 'hatch',
        pattern: 'ANSI31',
        angle: 0,
        scale: 1,
        loops: [[{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }]],
      } as unknown as BlockDefinition['entities'][number],
      { ...makeBaseProps(doc), id: 'c', type: 'circle', center: { x: 500, y: 500 }, radius: 50 },
    ];
    blk.dynamicParams = [{ id: 'v', kind: 'visibility', name: 'Show', position: { x: 0, y: 0 }, states: { CircleOnly: [1], All: [0, 1] } }];
    const wdoc = createWBlockDocument(doc, { kind: 'selection', entityIds: new Set(['t4']), basePoint: { x: 6000, y: 0 }, name: 'vis' });
    const res = await parseDwg(writeDwgR2000(wdoc), 'vis.dwg');
    const back = res.doc.blocks.SKRIVEBORD;
    const states = back.dynamicParams?.find((p) => p.kind === 'visibility')?.states ?? {};
    expect(back.entities.length).toBeGreaterThan(2); // the hatch became several lines
    expect(states.CircleOnly?.map((i) => back.entities[i]?.type)).toEqual(['circle']);
    expect(states.All).toHaveLength(back.entities.length);
  });
  it('block data too large for the file is reported, never claimed as saved', async () => {
    const doc = office();
    // A description this long pushes the block's Desk2D data over the XDATA size limit.
    doc.blocks.SKRIVEBORD.description = 'x'.repeat(20000);
    const wdoc = createWBlockDocument(doc, { kind: 'block', blockName: 'SKRIVEBORD' });
    const report = writeDwgR2000WithReport(wdoc, { modelSpaceAttDefs: getWBlockModelSpaceAttDefs(doc, 'SKRIVEBORD') });
    expect(report.blockMetaDropped).toEqual(['SKRIVEBORD']);
    expect(describeBlockMetaDropped(report.blockMetaDropped)).toMatch(/grips .*"SKRIVEBORD".*not in the file/);
    const res = await parseDwg(report.bytes, 'SKRIVEBORD.dwg');
    // Geometry and fields still travel; the grips honestly do not.
    expect(res.doc.blocks.SKRIVEBORD.attDefs?.map((a) => a.tag)).toEqual(['SEAT']);
    expect(res.doc.blocks.SKRIVEBORD.dynamicParams ?? []).toHaveLength(0);
  });
});
