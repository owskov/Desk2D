import { describe, expect, it } from 'vitest';
import { createBlankDocument, createDefaultLayouts, makeBaseProps, type PaperViewport } from '@core/index';
import { deserializeProject, serializeProject } from '../export/projectIO';
import { getLibreDwg, parseDwg, convertDwgToDxf } from './reader';
import { describeLayoutViewportReport, writeDwgR2000WithReport } from './r2000Writer';
import { dwgLossQuestion } from '../export/saveNotice';
import { parseDxf } from '../dxf/parser';

function drawing(units: 'mm' | 'in') {
  const doc = createBlankDocument('Sheets', units);
  doc.layers.push({ ...doc.layers[0], name: 'NoPrint' });
  doc.entities = [{ ...makeBaseProps(doc), type: 'circle', center: { x: 10, y: 20 }, radius: 5 }];
  const vp: PaperViewport = {
    id: 'detail', x: 20, y: 30, width: 100, height: 50, scale: 2,
    camera: { x: 10, y: 20, zoom: 3 }, locked: true, frozenLayers: ['NoPrint'], viewTwistAngle: Math.PI / 2,
  };
  const [a, b] = createDefaultLayouts(units);
  doc.layouts = [
    { ...a, name: 'Details', viewports: [vp, { ...vp, id: 'side', x: 140, scale: 5, locked: false, frozenLayers: [], viewTwistAngle: undefined }] },
    { ...b, name: 'Plan', orientation: 'portrait', viewports: [{ ...vp, id: 'plan', scale: 0, viewTwistAngle: -0.5 }] },
    { ...b, name: 'Blank', id: 'blank', viewports: [] },
  ];
  return deserializeProject(serializeProject(doc));
}

// Inspect only LibreDWG's native entities, before any Desk2D metadata is decoded.
async function paperBlocks(bytes: Uint8Array) {
  const ld = await getLibreDwg();
  const ptr = ld.dwg_read_data(bytes.slice().buffer, 0);
  expect(ptr).toBeTruthy();
  try {
    const { database } = ld.convertEx(ptr!);
    // AutoCAD creates a second overall viewport and leaves the user views inactive without this chain.
    const head = ld.dwg_dynapi_header_data<number>(ptr!, 'VX_TABLE_RECORD');
    expect(head).toBeTruthy();
    let next = head;
    const active: string[] = [];
    while (next && ld.dwg_ref_get_id(next)) {
      expect(active.length).toBeLessThan(3);
      const record = ld.dwg_object_to_object_tio(ld.dwg_ref_object(ptr!, next));
      expect(ld.dwg_dynapi_entity_data<number>(record, 'is_on')).toBe(1);
      active.push(ld.dwg_ref_get_id(ld.dwg_dynapi_entity_data<number>(record, 'viewport'))!);
      next = ld.dwg_dynapi_entity_data<number>(record, 'prev_entry');
    }
    const paper = database.tables.BLOCK_RECORD.entries.filter(b => b.name.toUpperCase().startsWith('*PAPER_SPACE'));
    const layer = database.tables.LAYER.entries.find(l => l.name === 'NoPrint')!;
    return paper.map(block => {
      const views = (block.entities ?? []).filter(e => e.type === 'VIEWPORT');
      if (block === paper[0]) expect(active).toEqual(views.map(v => v.handle));
      const layout = database.objects.LAYOUT.find(l => l.paperSpaceTableId === block.handle);
      expect(layout?.viewportId).toBe(views[0]?.handle);
      for (const v of views) {
        expect(v.ownerBlockRecordSoftId).toBe(block.handle);
        expect(v.layer).toBe('0');
      }
      if (views.length > 1) expect(views[1]).toMatchObject({ frozenLayerIds: [layer.handle] });
      return views;
    });
  } finally {
    ld.dwg_free(ptr!);
  }
}

describe('R2000 paper space', () => {
  it.each(['mm', 'in'] as const)('writes native viewports and preserves two generations (%s)', async units => {
    const doc = drawing(units);
    let current = doc;
    for (let generation = 1; generation <= 2; generation++) {
      const { bytes, layoutViewports } = writeDwgR2000WithReport(current);
      expect(layoutViewports).toEqual({ kept: 3, trimmed: 0, dropped: 0 });
      const blocks = await paperBlocks(bytes);
      const dxf = await convertDwgToDxf(bytes);
      // Strip XDATA before reopening LibreDWG's DXF, including split JSON strings.
      const reopened = parseDxf(dxf.replace(/^[ \t]*100[012]\r?\n[^\n]*\n/gm, ''));
      expect(reopened.layouts.map(l => l.viewports?.length ?? 0)).toEqual([2, 1, 0]);
      const [details, plan] = reopened.layouts;
      expect(details.viewports?.map(v => v.scale)).toEqual([2, 5]);
      expect(details.viewports?.[0]).toMatchObject({
        x: 20, y: 30, width: 100, height: 50, locked: true, frozenLayers: ['NoPrint'],
        camera: { x: expect.closeTo(10, 9), y: expect.closeTo(20, 9) }, viewTwistAngle: expect.closeTo(Math.PI / 2, 9),
      });
      expect(plan.viewports?.[0]).toMatchObject({ viewTwistAngle: -0.5, locked: true, frozenLayers: ['NoPrint'] });
      expect(blocks.map(b => b.length)).toEqual([3, 2, 1]);
      const factor = units === 'mm' ? 1 : 25.4;
      expect(blocks[0][0]).toMatchObject({ viewportId: 1, status: 1, width: units === 'mm' ? 420 : 914.4 });
      expect(blocks[0][1]).toMatchObject({
        width: 100, height: 50, viewportCenter: { x: 70, y: 55 }, statusBitFlags: 49184,
        displayCenter: { x: -20, y: expect.closeTo(10, 9) }, viewHeight: expect.closeTo(100 / factor, 9),
      });
      expect(blocks[0][2]).toMatchObject({ statusBitFlags: 32800, viewHeight: expect.closeTo(250 / factor, 9) });
      expect(blocks[1][0]).toMatchObject({ width: units === 'mm' ? 210 : 215.9, height: units === 'mm' ? 297 : 279.4 });
      const result = await parseDwg(bytes, 'Sheets.dwg');
      expect(result.recoveredWithError).toBeFalsy();
      current = result.doc;
      expect(current.layouts.map(l => [l.name, l.paperSize, l.orientation])).toEqual(
        doc.layouts.map(l => [l.name, l.paperSize, l.orientation]),
      );
      expect(current.layouts.map(l => l.viewports ?? [])).toEqual(doc.layouts.map(l => l.viewports ?? []));
    }
  }, 30000);

  it('keeps sheet settings, clips and overrides separate when the first sheet has no model view', async () => {
    const doc = drawing('mm');
    doc.layouts.unshift(doc.layouts.pop()!);
    const vp = doc.layouts[1].viewports![0];
    vp.layerOverrides = { CENTER: { visible: false }, TEXT: { color: '#abcdef' } };
    vp.clipPolygon = [{ x: 25, y: 35 }, { x: 110, y: 45 }, { x: 60, y: 65 }];
    doc.layouts.forEach((l, i) => { l.title = `Sheet ${i}`; });
    const { bytes, layoutViewports } = writeDwgR2000WithReport(doc);
    expect(describeLayoutViewportReport(layoutViewports)).toBe('');
    const back = (await parseDwg(bytes, 'Sheets.dwg')).doc;
    expect(back.layouts.map(l => l.title)).toEqual(doc.layouts.map(l => l.title));
    expect(back.layouts.map(l => l.viewports ?? [])).toEqual(doc.layouts.map(l => l.viewports ?? []));
  });

  it('keeps frozen layers native even if a large override list exceeds the XDATA allowance', async () => {
    const doc = drawing('mm');
    const vp = doc.layouts[1].viewports![0];
    vp.layerOverrides = Object.fromEntries(Array.from({ length: 900 }, (_, i) => [`Missing-${i}`, { visible: false }]));
    vp.layerOverrides['CENTER'] = { frozen: true };
    const { bytes, layoutViewports } = writeDwgR2000WithReport(doc);
    expect(layoutViewports).toEqual({ kept: 3, trimmed: 1, dropped: 0 });
    const warning = describeLayoutViewportReport(layoutViewports);
    expect(dwgLossQuestion([warning], 'da')?.message).toContain('Desk2D-indstillinger');
    const back = (await parseDwg(bytes, 'Sheets.dwg')).doc;
    expect(back.layouts[1].viewports?.[0]).toMatchObject({ id: 'plan', scale: 0, frozenLayers: ['NoPrint', 'CENTER'] });
  });
});
