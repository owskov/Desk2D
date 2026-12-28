import { describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, resolveInsertEntities, type CadDocument, type InsertEntity } from '@core/index';
import { insertLibrarySymbol } from '@core/symbolLibrary';
import { writeDxf } from '@dxf/writer';
import { parseDxfBytesWithStats } from '@dxf/parser';
import { parseDwg } from '@dwg/reader';
import { withoutLaserFileExtras } from '@dxf/laserFile';
import { cleanDocumentForLaser, getDefaultLaserProfile } from '../laser/laserCleanup';
import { sheetCutFile } from '../cam/kerfCutFile';
import { serializeDrawingDwg } from './drawingDwg';
import { deserializeProject, serializeProject } from './projectIO';
import { exportDocumentToSvg } from './svgExporter';
import { exportMultiLayoutPdf } from './multiPagePdf';

function shaft() {
  const d = createBlankDocument('Shaft');
  d.dimStyle.decimalSeparator = ',';
  const doc = insertLibrarySymbol(d, 'SURFACE-FINISH-KEEP', { x: 10, y: 25 }, 1, -Math.PI / 2)!.doc;
  const note = doc.entities[0] as InsertEntity;
  note.attributes = { ROUGHNESS: 'Ra 1.6', PROCESS: 'Grind' };
  return doc;
}

describe('Surface texture exchange', () => {
  it('keeps the historic fieldless mark separate from newly placed notes', () => {
    const doc = createBlankDocument();
    const name = 'SURFACE-FINISH';
    doc.blocks[name] = { name, basePoint: { x: 0, y: 0 }, entities: [
      { ...makeBaseProps(doc), type: 'polyline', vertices: [{ x: 0, y: 0 }, { x: -5, y: 8.6603 }, { x: 5, y: 8.6603 }], closed: true },
      { ...makeBaseProps(doc), type: 'polyline', vertices: [{ x: 5, y: 8.6603 }, { x: 10, y: 17.3205 }, { x: 24, y: 17.3205 }], closed: false },
    ] };
    doc.entities.push({ ...makeBaseProps(doc), type: 'insert', blockName: name, position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 });
    const old = deserializeProject(serializeProject(doc));
    const after = insertLibrarySymbol(old, name, { x: 80, y: 0 })!.doc;
    expect(after.blocks[name].attDefs).toBeUndefined();
    expect(resolveInsertEntities(after.entities[0] as InsertEntity, after)).toEqual(resolveInsertEntities(doc.entities[0] as InsertEntity, doc));
    expect((after.entities[1] as InsertEntity).blockName).not.toBe(name);
    expect(withoutLaserFileExtras(after).entities).toHaveLength(0);
  });

  it.each(['F2D', 'DXF', 'DWG'])('preserves editable values and orientation in %s', async format => {
    const doc = shaft();
    const opened: CadDocument = format === 'F2D' ? deserializeProject(serializeProject(doc))
      : format === 'DXF' ? parseDxfBytesWithStats(new TextEncoder().encode(writeDxf(doc)), 'shaft.dxf').doc
      : (await parseDwg(serializeDrawingDwg(doc).bytes, 'shaft.dwg')).doc;
    const copy = opened.entities.find(e => e.type === 'insert')!;
    expect(copy.attributes).toEqual({ ROUGHNESS: 'Ra 1.6', PROCESS: 'Grind' });
    expect(opened.blocks[copy.blockName].attDefs?.map(a => a.tag)).toEqual(['ROUGHNESS', 'PROCESS']);
    const text = resolveInsertEntities(copy, opened).find(e => e.type === 'text')!;
    expect(Math.sin(text.rotation)).toBeCloseTo(1);
  });

  it('plots both fields with the drawing separator', () => {
    const doc = shaft();
    const svg = exportDocumentToSvg(doc);
    const pdf = new TextDecoder().decode(exportMultiLayoutPdf(doc));
    for (const word of ['Ra 1,6', 'Grind']) {
      expect(svg.includes(word), 'SVG ' + word).toBe(true);
      expect(pdf.includes(word), 'PDF ' + word).toBe(true);
    }
  });

  it('omits marks, even nested ones, from cutting output only', () => {
    const doc = shaft();
    const note = doc.entities[0] as InsertEntity;
    doc.blocks.PART = { name: 'PART', basePoint: { x: 0, y: 0 }, entities: [{ ...note, id: 'nested' },
      { ...makeBaseProps(doc), type: 'circle', center: { x: 0, y: 0 }, radius: 25 }] };
    doc.entities.push({ ...makeBaseProps(doc), type: 'insert', blockName: 'PART', position: { x: 40, y: 30 }, scaleX: 1, scaleY: 1, rotation: 0 });
    const raw = writeDxf(doc);
    for (const cut of [withoutLaserFileExtras(doc), sheetCutFile(doc, true).doc!]) {
      expect(writeDxf(cut).includes('SURFACE-FINISH')).toBe(false);
      expect(cut.blocks.PART.entities.map(e => e.type)).toEqual(['circle']);
    }
    const clean = cleanDocumentForLaser(doc, getDefaultLaserProfile());
    expect(clean.kept.map(e => e.type)).toEqual(['circle']);
    expect(writeDxf(doc)).toEqual(raw);
  });
});
