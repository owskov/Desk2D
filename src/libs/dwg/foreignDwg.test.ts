import { describe, expect, it } from 'vitest';
import { createBlankDocument } from '@core/index';
import { serializeDrawingDwg } from '@export/drawingDwg';
import { foreignDwgNote } from '@export/saveNotice';
import { parseDwg } from './reader';

/**
 * A DWG from another program is never overwritten, and its first DWG save says what the new file lacks (director,
 * 24/12). What reading the file leaves out is counted by type. Facit: AutoCAD LT 2027 Core Console counts in the
 * public corpus (r2018 sample: 1 SHAPE, 1 IMAGE, 1 PDFUNDERLAY, 2 ACAD_TABLE and 6 3D objects: 2 3DSOLID,
 * 1 REGION, 2 MESH, 1 polyface mesh; r2004: 1 LIGHT, 1 ACAD_TABLE and 4 3D objects: 1 3DSOLID, 2 REGION,
 * 1 polyface mesh; a light counts as a 3D object).
 */
const fsName = 'node:fs';
const read = async (name: string) => {
  const fs = (await import(/* @vite-ignore */ fsName)) as { readFileSync: (p: string) => Uint8Array };
  return new Uint8Array(fs.readFileSync('test-lab/corpus/public/dwg/' + name));
};

describe('a DWG from another program', () => {
  it('counts the images, PDF underlays, shapes, 3D objects and tables that reading leaves out or lowers', async () => {
    const r2018 = await parseDwg(await read('r2018-ac1032-sample.dwg'), 'r2018-ac1032-sample.dwg');
    // billede-i-dxf-01: the IMAGE is read now, as a placeholder that links to its picture file (only its name).
    expect(r2018.sourceLosses).toEqual({ dropped: { SHAPE: 1, PDFUNDERLAY: 1, '3DSOLID': 2 }, omitted3d: 4, tables: 2 });
    const image = r2018.doc.entities.find((e) => e.type === 'image');
    expect(image).toMatchObject({ file: 'image.JPG', name: 'image.JPG', dataUrl: '', pixels: { w: 994, h: 965 }, position: { x: 0, y: 15 } });
    const r2004 = await parseDwg(await read('r2004-ac1018-example.dwg'), 'r2004-ac1018-example.dwg');
    expect(r2004.sourceLosses).toEqual({ dropped: { '3DSOLID': 1, LIGHT: 1 }, omitted3d: 3, tables: 1 });
    // The counts the command history already showed are unchanged, but for the image, which is read now.
    expect([r2018.unknownEntityCount, r2004.unknownEntityCount]).toEqual([7, 4]);
    expect(foreignDwgNote(r2018.sourceLosses!, 'en')).toBe('The new DWG has what you see in Desk2D. Some DWG-specific data is not ' +
      'included, such as named views and styles. Left out when the original was opened: 1 PDF underlay, ' +
      '1 shape (SHAPE), and 6 3D objects. 2 tables became lines and text. Your original file is not changed.');
    expect(foreignDwgNote(r2004.sourceLosses!, 'da')).toBe('Den nye DWG har det, du ser i Desk2D. Nogle DWG-specifikke data kommer ' +
      'ikke med, fx navngivne visninger og stilarter. Udeladt, da originalen blev åbnet: 5 3D-objekter. ' +
      '1 tabel blev til streger og tekst. Din originale fil er ikke ændret.');
    // Older files (read through DXF) and Desk2D's own losses have no counts: only the general sentences.
    expect(foreignDwgNote({}, 'en')).toBe('The new DWG has what you see in Desk2D. Some DWG-specific data is not included, ' +
      'such as named views and styles. Your original file is not changed.');
    expect(foreignDwgNote({ dropped: { OLE2FRAME: 2, UNKNOWN: 1 } }, 'en')).toContain('opened: 3 other objects.');
  });

  it('keeps a layer lineweight of Default through a DWG save, and an explicit 0.25 mm stays 0.25 mm', async () => {
    const opened = (await parseDwg(await read('r2004-ac1018-example.dwg'), 'r2004-ac1018-example.dwg')).doc;
    const defaults = opened.layers.filter(l => l.lineweightDefault).map(l => l.name);
    expect(defaults.length).toBeGreaterThan(0);
    expect(opened.layers.filter(l => l.lineweightDefault).every(l => l.lineweight === 0.25)).toBe(true);
    const back = (await parseDwg(serializeDrawingDwg(opened).bytes, 'again.dwg')).doc;
    expect(back.layers.filter(l => l.lineweightDefault).map(l => l.name)).toEqual(expect.arrayContaining(defaults));

    const doc = createBlankDocument('Weights');
    doc.layers.push({ ...doc.layers[0], name: 'FIXED', lineweight: 0.25 }, { ...doc.layers[0], name: 'DEFAULT', lineweight: 0.25, lineweightDefault: true },
      { ...doc.layers[0], name: 'CHANGED', lineweight: 0.5, lineweightDefault: true });
    const again = (await parseDwg(serializeDrawingDwg(doc).bytes, 'Weights.dwg')).doc;
    const layer = (n: string) => again.layers.find(l => l.name === n);
    expect([layer('FIXED')?.lineweight, layer('FIXED')?.lineweightDefault]).toEqual([0.25, undefined]);
    expect([layer('DEFAULT')?.lineweight, layer('DEFAULT')?.lineweightDefault]).toEqual([0.25, true]);
    expect([layer('CHANGED')?.lineweight, layer('CHANGED')?.lineweightDefault]).toEqual([0.5, undefined]);
  });
});
