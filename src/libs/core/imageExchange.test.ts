import { beforeAll, describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, type CadDocument, type CadEntity, type ImageEntity } from '@core/index';
import { loadAppLanguage, SUPPORTED_APP_LANGUAGES, tUi } from '@core/i18n';
import { inspectDxfExport, parseDxf, parseDxfWithStats, writeDxf } from '@dxf/index';
import { parseDwg } from '@dwg/reader';
import { exportDocumentToGcode, extractNestableParts } from '@cam/index';
import { serializeDrawingDwg } from '@export/drawingDwg';
import { deserializeProject, serializeProject } from '@export/projectIO';
import { exportDocumentToSvg } from '@export/svgExporter';
import { cleanDocumentForLaser, getDefaultLaserProfile, writeLaserDxf } from '../laser/laserCleanup';
import {
  fillLinkedImages,
  imageFileName,
  imagePlaceholderLabel,
  imagesInDrawing,
  linkedImagePath,
  missingImageFiles,
  rasterInfo,
} from './imageExchange';

/**
 * billede-i-dxf-01, opening: a DXF or DWG from another program has an IMAGE that links to a picture file. Desk2D shows
 * the picture when its file is opened with the drawing (or dropped on it later), else a clear placeholder that names
 * the missing file. The placeholder is a picture: never a cut line, and saving DXF again keeps the link.
 */

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACgAAAAUCAIAAABwJOjsAAAAL0lEQVR42mO4syWKbCRHAWIYtXjU4lGLRy0m32KbKLKRHAVo1OJRi0ctHrWYbAQAu1EXHQF3KLYAAAAASUVORK5CYII=';

/**
 * An R2000 DXF as another CAD program writes it: classes, a rotated and clipped IMAGE (40 × 20 px, 5 units a pixel, at
 * 100,50 turned 30°), and an IMAGEDEF with the path on the author's pc. The same records opened in a CAD core console
 * with no audit errors.
 */
function foreignDxf(path: string, clip = true): string {
  const c = Math.cos(Math.PI / 6);
  const s = Math.sin(Math.PI / 6);
  const rows: Array<[number, string | number]> = [
    [0, 'SECTION'], [2, 'HEADER'], [9, '$ACADVER'], [1, 'AC1015'], [9, '$INSUNITS'], [70, 4], [0, 'ENDSEC'],
    [0, 'SECTION'], [2, 'CLASSES'],
    [0, 'CLASS'], [1, 'IMAGE'], [2, 'AcDbRasterImage'], [3, 'ISM'], [90, 127], [280, 0], [281, 1],
    [0, 'CLASS'], [1, 'IMAGEDEF'], [2, 'AcDbRasterImageDef'], [3, 'ISM'], [90, 0], [280, 0], [281, 0],
    [0, 'CLASS'], [1, 'IMAGEDEF_REACTOR'], [2, 'AcDbRasterImageDefReactor'], [3, 'ISM'], [90, 1], [280, 0], [281, 0],
    [0, 'ENDSEC'],
    [0, 'SECTION'], [2, 'ENTITIES'],
    [0, 'CIRCLE'], [5, '2A'], [100, 'AcDbEntity'], [8, '0'], [100, 'AcDbCircle'], [10, 50], [20, 30], [30, 0], [40, 10],
    [0, 'IMAGE'], [5, 'FFF01'], [100, 'AcDbEntity'], [8, 'SCAN'], [100, 'AcDbRasterImage'], [90, 0],
    [10, 100], [20, 50], [30, 0], [11, 5 * c], [21, 5 * s], [31, 0], [12, -5 * s], [22, 5 * c], [32, 0], [13, 40], [23, 20],
    [340, 'FFF02'], [70, clip ? 7 : 3], [280, clip ? 1 : 0], [281, 50], [282, 50], [283, 20], [360, 'FFF03'],
    ...(clip
      ? [[71, 2], [91, 5], [14, -0.5], [24, -0.5], [14, 19.5], [24, -0.5], [14, 19.5], [24, 9.5], [14, -0.5], [24, 9.5], [14, -0.5], [24, -0.5]] as Array<[number, number]>
      : [[71, 1], [91, 2], [14, -0.5], [24, -0.5], [14, 39.5], [24, 19.5]] as Array<[number, number]>),
    [0, 'ENDSEC'],
    [0, 'SECTION'], [2, 'OBJECTS'],
    [0, 'DICTIONARY'], [5, 'C'], [330, '0'], [100, 'AcDbDictionary'], [281, 1], [3, 'ACAD_IMAGE_DICT'], [350, 'FFF04'],
    [0, 'DICTIONARY'], [5, 'FFF04'], [330, 'C'], [100, 'AcDbDictionary'], [281, 1], [3, 'scan'], [350, 'FFF02'],
    [0, 'IMAGEDEF'], [5, 'FFF02'], [102, '{ACAD_REACTORS'], [330, 'FFF04'], [330, 'FFF03'], [102, '}'], [330, 'FFF04'],
    [100, 'AcDbRasterImageDef'], [90, 0], [1, path], [10, 40], [20, 20], [11, 1], [21, 1], [280, 1], [281, 0],
    [0, 'IMAGEDEF_REACTOR'], [5, 'FFF03'], [330, 'FFF01'], [100, 'AcDbRasterImageDefReactor'], [90, 2], [330, 'FFF01'],
    [0, 'ENDSEC'], [0, 'EOF'],
  ];
  return rows.map(([code, value]) => `${String(code).padStart(3)}\n${value}`).join('\n') + '\n';
}

const pictureOf = (doc: CadDocument) => doc.entities.find((e): e is ImageEntity => e.type === 'image')!;
const flat = (list: readonly CadEntity[]): CadEntity[] => list.flatMap((e) => (e.type === 'xref' ? flat(e.entities) : [e]));
/** A cut path (anything but the picture) where the picture is: between x 50..300, y 50..220, but off the circle. */
const frameIn = (entities: readonly CadEntity[]) => flat(entities).some((e) => e.type !== 'image' && e.type !== 'circle' &&
  [...JSON.stringify(e).matchAll(/"x":(-?[\d.e+-]+),"y":(-?[\d.e+-]+)/g)].some((m) => Number(m[1]) > 60 && Number(m[2]) > 45));

describe('billede-i-dxf-01: an IMAGE from another program opens as a picture or a clear placeholder', () => {
  beforeAll(async () => {
    await parseDwg(serializeDrawingDwg(createBlankDocument('w', 'mm')).bytes);
    await Promise.all(SUPPORTED_APP_LANGUAGES.map(loadAppLanguage));
  });

  it('reads the IMAGE: size, rotation, clip and fade; only the file name, never the author\'s folder', () => {
    const res = parseDxfWithStats(foreignDxf('E:\\Survey\\Someone\\Pictures\\scan.png'), 'foreign.dxf');
    expect(res.skippedTypes).not.toContain('IMAGE');
    const img = pictureOf(res.doc);
    expect(img).toMatchObject({ file: 'scan.png', name: 'scan.png', dataUrl: '', pixels: { w: 40, h: 20 }, layer: 'SCAN' });
    expect(img.position.x).toBeCloseTo(100, 9);
    expect(img.position.y).toBeCloseTo(50, 9);
    expect(img.width).toBeCloseTo(200, 9);
    expect(img.height).toBeCloseTo(100, 9);
    expect(img.rotation).toBeCloseTo(Math.PI / 6, 9);
    expect(img.opacity).toBeCloseTo(0.8, 9);
    // The clip is the left half of the top half of the picture (pixels 0..20 × 0..10, y down from the top).
    expect(img.clipPolygon).toHaveLength(4);
    const at = (along: number, up: number) => ({ x: 100 + along * Math.cos(Math.PI / 6) - up * Math.sin(Math.PI / 6), y: 50 + along * Math.sin(Math.PI / 6) + up * Math.cos(Math.PI / 6) });
    for (const want of [at(0, 50), at(100, 50), at(100, 100), at(0, 100)]) {
      expect(img.clipPolygon!.some((p) => Math.hypot(p.x - want.x, p.y - want.y) < 1e-6), JSON.stringify(want)).toBe(true);
    }
    expect(JSON.stringify(res.doc)).not.toMatch(/Survey|Someone|Pictures/);
  });

  it('keeps a path relative to the drawing, and never one that leaves its folder', () => {
    expect(pictureOf(parseDxf(foreignDxf('.\\images\\scan.png', false), 'a.dxf')).file).toBe('images/scan.png');
    expect(pictureOf(parseDxf(foreignDxf('../../secret/scan.png', false), 'a.dxf')).file).toBe('scan.png');
    expect(linkedImagePath('/home/user/scan.png')).toBe('scan.png');
    expect(linkedImagePath('file:///C:/x/scan.png')).toBe('scan.png');
    expect(imageFileName('C:\\a\\b\\scan.png')).toBe('scan.png');
  });

  it('a placeholder says which file is missing, and is never a cut line', () => {
    const doc = parseDxf(foreignDxf('scan.png'), 'a.dxf');
    expect(missingImageFiles(doc)).toEqual(['scan.png']);
    expect(imagePlaceholderLabel(pictureOf(doc), 'en')).toBe('Picture file not found: scan.png');
    expect(imagePlaceholderLabel(pictureOf(doc), 'da')).toBe('Billedfilen findes ikke: scan.png');
    expect(frameIn(cleanDocumentForLaser(doc, getDefaultLaserProfile()).kept)).toBe(false);
    expect(writeLaserDxf(cleanDocumentForLaser(doc, getDefaultLaserProfile()), getDefaultLaserProfile().output).text).not.toMatch(/IMAGE/);
    expect(extractNestableParts(doc).parts.length).toBeLessThanOrEqual(1);
    expect(exportDocumentToGcode(doc, doc.entities.map((e) => e.id), { cutDepth: 3 }).gcode).not.toMatch(/X(?:2[0-9]{2}|1[5-9][0-9])\./);
    // SVG has no picture data to show: nothing, not a frame.
    expect(exportDocumentToSvg(doc, { theme: 'light', background: false })).not.toMatch(/<image /);
  });

  it('saving a placeholder as DXF keeps its link; DWG leaves it out and says so', async () => {
    const doc = parseDxf(foreignDxf('images/scan.png'), 'a.dxf');
    expect(inspectDxfExport(doc)).toMatchObject({ hasLinkedImages: true, arrayNotice: expect.stringContaining('scan.png') });
    expect(inspectDxfExport({ ...doc, entities: [] }).hasLinkedImages).toBe(false);
    const dxf = writeDxf(doc);
    expect(dxf).toMatch(/\n\s*1\r?\nimages\/scan\.png\r?\n/);
    const again = pictureOf(parseDxf(dxf, 'b.dxf'));
    expect(again).toMatchObject({ file: 'images/scan.png', pixels: { w: 40, h: 20 }, dataUrl: '' });
    expect(again.rotation).toBeCloseTo(Math.PI / 6, 9);
    expect(again.clipPolygon).toHaveLength(4);
    expect(frameIn(parseDxf(dxf, 'b.dxf').entities)).toBe(false);
    const dwg = serializeDrawingDwg(doc);
    expect(dwg.notices).toContain('Images left out (1: images/scan.png)');
    expect(frameIn((await parseDwg(dwg.bytes)).doc.entities)).toBe(false);
  });

  it('the picture file shows the picture in every placeholder that links to it (name, any case), also in blocks', () => {
    const read = parseDxf(foreignDxf('scan.png'), 'a.dxf');
    const img = pictureOf(read);
    const doc = { ...read, blocks: { ...read.blocks, B: { name: 'B', basePoint: { x: 0, y: 0 }, entities: [{ ...img, id: 'b1' }] } as CadDocument['blocks'][string] } };
    expect(fillLinkedImages(doc, 'other.png', PNG).filled).toBe(0);
    expect(fillLinkedImages(doc, 'other.png', PNG).doc).toBe(doc);
    const filled = fillLinkedImages(doc, 'SCAN.PNG', PNG);
    expect(filled.filled).toBe(2);
    expect(pictureOf(filled.doc).dataUrl).toBe(PNG);
    expect(missingImageFiles(filled.doc)).toEqual([]);
    // Saved again, the DXF still links to scan.png.
    expect(writeDxf(filled.doc)).toMatch(/\n\s*1\r?\nscan\.png\r?\n/);
    // The .f2d keeps the link, the pixel size and the picture.
    const back = pictureOf(deserializeProject(serializeProject(filled.doc)));
    expect(back).toMatchObject({ file: 'scan.png', pixels: { w: 40, h: 20 }, dataUrl: PNG });
  });

  it('reads the pixel size of PNG, JPEG, GIF and BMP pictures; others cannot be linked and are named', () => {
    expect(rasterInfo(PNG)).toEqual({ mime: 'image/png', ext: 'png', w: 40, h: 20 });
    const jpeg = 'data:image/jpeg;base64,' + btoa(String.fromCharCode(0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8, 0, 30, 0, 50, 3, 0, 0, 0, 0, 0, 0, 0));
    expect(rasterInfo(jpeg)).toMatchObject({ ext: 'jpg', w: 50, h: 30 });
    expect(rasterInfo('data:image/gif;base64,' + btoa('GIF89a' + String.fromCharCode(7, 0, 9, 0) + '\0\0\0'))).toMatchObject({ w: 7, h: 9 });
    const bmp = new Uint8Array(30);
    bmp.set([0x42, 0x4d]);
    bmp.set([12, 0, 0, 0], 18);
    bmp.set([5, 0, 0, 0], 22);
    expect(rasterInfo('data:image/bmp;base64,' + btoa(String.fromCharCode(...bmp)))).toMatchObject({ w: 12, h: 5 });
    expect(rasterInfo('data:image/webp;base64,UklGRg==')).toBeNull();
    const doc = createBlankDocument('w', 'mm');
    doc.entities.push({ ...makeBaseProps(doc), id: 'w', type: 'image', name: 'photo.webp', position: { x: 0, y: 0 }, width: 10, height: 10,
      rotation: 0, opacity: 1, dataUrl: 'data:image/webp;base64,UklGRg==' } as CadEntity);
    expect(imagesInDrawing(doc)).toMatchObject({ count: 1, linkedCount: 0, lostCount: 1, lost: ['photo.webp'] });
    expect(writeDxf(doc)).not.toMatch(/\nIMAGE\n/);
  });

  it('opens the IMAGE of the public DWG sample as a placeholder linked to image.JPG', async () => {
    const fsName = 'node:fs';
    const fs = (await import(/* @vite-ignore */ fsName)) as { readFileSync: (p: string) => Uint8Array };
    const res = await parseDwg(new Uint8Array(fs.readFileSync('test-lab/corpus/public/dwg/r2018-ac1032-sample.dwg')), 'r2018.dwg');
    const img = pictureOf(res.doc);
    expect(img).toMatchObject({ file: 'image.JPG', dataUrl: '', pixels: { w: 994, h: 965 } });
    expect(img.width).toBeCloseTo(994 * 0.010416666666666664, 9);
    expect(missingImageFiles(res.doc)).toEqual(['image.JPG']);
  });

  it('every UI language has the texts, with the commands and without other CAD product names', () => {
    const keys = ['dxf', 'dxfLost', 'dwgAsk', 'part', 'log', 'open', 'found'].flatMap((k) => [`imageLink.${k}.one`, `imageLink.${k}.many`]);
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      for (const key of [...keys, 'imageLink.placeholder']) {
        const text = tUi(key, lang);
        expect(text, `${lang} ${key}`).not.toBe(key);
        if (key.endsWith('.many') && !key.includes('found')) expect(text, `${lang} ${key}`).toContain('{n}');
        expect(text, `${lang} ${key}`).not.toMatch(/AutoCAD|BricsCAD|DraftSight|LibreCAD|QCAD|Autodesk/i);
        if (/\.(dxf|dwgAsk)\./.test(key)) expect(text, `${lang} ${key}`).toContain('ETRANSMIT');
        if (/\.(dxf|dwgAsk|log|dxfLost|open)\./.test(key)) expect(text, `${lang} ${key}`).toContain('{names}');
      }
    }
    // Forms of address: DE Sie, FR vous, NL je, ES usted (Guarde/Envíe), PT-BR você, IT tu.
    expect(tUi('imageLink.dxf.one', 'de')).toMatch(/Senden Sie/);
    expect(tUi('imageLink.dxf.one', 'fr')).toMatch(/Envoyez/);
    expect(tUi('imageLink.open.one', 'nl')).toMatch(/Sleep /);
    expect(tUi('imageLink.dxf.one', 'es')).toMatch(/Envíe/);
    expect(tUi('imageLink.dxfLost.one', 'pt')).toMatch(/mantê-la/);
    expect(tUi('imageLink.dxf.one', 'it')).toMatch(/Invia /);
  });

  it('keeps exact U/V vectors for rotated U and non-square pixels, and skips mirrored or skewed IMAGEs safely in DXF and DWG', async () => {
    const { parseDxfWithStats } = await import('@dxf/index');
    const { imageFromFileRecord, imageToFileRecord } = await import('./imageExchange');

    const makeImageDxf = (ux: number, uy: number, vx: number, vy: number, w = 40, h = 20) => [
      0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1021', 9, '$INSUNITS', 70, 4, 0, 'ENDSEC',
      0, 'SECTION', 2, 'ENTITIES',
      0, 'IMAGE', 5, 'A1', 100, 'AcDbEntity', 8, '0', 100, 'AcDbRasterImage', 90, 0,
      10, 0, 20, 5, 30, 0,
      11, ux, 21, uy, 31, 0,
      12, vx, 22, vy, 32, 0,
      13, w, 23, h,
      340, 'B1', 70, 3, 280, 0, 281, 50, 282, 50, 283, 0,
      0, 'ENDSEC',
      0, 'SECTION', 2, 'OBJECTS',
      0, 'IMAGEDEF', 5, 'B1', 100, 'AcDbRasterImageDef', 90, 0, 1, 'scan.png', 10, w, 20, h, 11, 1, 21, 1, 280, 1, 281, 0,
      0, 'ENDSEC', 0, 'EOF',
    ].join('\n') + '\n';

    const readImageVectors = (dxfText: string) => {
      const lines = dxfText.split(/\r?\n/).map((l) => l.trim());
      let inImage = false;
      const g: Record<number, number> = {};
      for (let i = 0; i + 1 < lines.length; i += 2) {
        const code = Number(lines[i]);
        const val = lines[i + 1];
        if (code === 0) {
          if (inImage) break;
          inImage = val === 'IMAGE';
          continue;
        }
        if (inImage && [10, 20, 11, 21, 12, 22].includes(code)) g[code] = Number(val);
      }
      return g;
    };

    // 1) Rotated U (30°): round-trip keeps exact U and V vectors.
    const rad = Math.PI / 6;
    const c = Math.cos(rad);
    const s = Math.sin(rad);
    const rotRead = parseDxfWithStats(makeImageDxf(c, s, -s, c), 'rot.dxf');
    expect(rotRead.skippedCount).toBe(0);
    expect(rotRead.doc.entities.filter((e) => e.type === 'image')).toHaveLength(1);
    const rotVec = readImageVectors(writeDxf(rotRead.doc));
    expect(rotVec[11]).toBeCloseTo(c, 6);
    expect(rotVec[21]).toBeCloseTo(s, 6);
    expect(rotVec[12]).toBeCloseTo(-s, 6);
    expect(rotVec[22]).toBeCloseTo(c, 6);

    // 2) Non-square pixels (rotated 30°, uLen = 2, vLen = 0.5): round-trip keeps exact U and V vectors.
    const nsRead = parseDxfWithStats(makeImageDxf(2 * c, 2 * s, -0.5 * s, 0.5 * c), 'nonsq.dxf');
    expect(nsRead.skippedCount).toBe(0);
    const nsImg = pictureOf(nsRead.doc);
    const nsRec = imageToFileRecord(nsImg, undefined, 'scan.png')!;
    expect(nsRec.u.x).toBeCloseTo(2 * c, 6);
    expect(nsRec.u.y).toBeCloseTo(2 * s, 6);
    expect(nsRec.v.x).toBeCloseTo(-0.5 * s, 6);
    expect(nsRec.v.y).toBeCloseTo(0.5 * c, 6);
    const nsVec = readImageVectors(writeDxf(nsRead.doc));
    expect(nsVec[11]).toBeCloseTo(2 * c, 6);
    expect(nsVec[21]).toBeCloseTo(2 * s, 6);
    expect(nsVec[12]).toBeCloseTo(-0.5 * s, 6);
    expect(nsVec[22]).toBeCloseTo(0.5 * c, 6);

    // 3) V mirrored (mirror1.dxf: u=(1,0), v=(0,-1)) and U mirrored (u=(-1,0), v=(0,1)): skipped with IMAGE notice (never flipped!).
    for (const [ux, uy, vx, vy] of [[1, 0, 0, -1], [-1, 0, 0, 1]]) {
      expect(imageFromFileRecord({ position: { x: 0, y: 5 }, u: { x: ux, y: uy }, v: { x: vx, y: vy }, pixels: { w: 40, h: 20 }, file: 'scan.png' })).toBeNull();
      const mirRead = parseDxfWithStats(makeImageDxf(ux, uy, vx, vy), 'mirror.dxf');
      expect(mirRead.doc.entities.filter((e) => e.type === 'image')).toHaveLength(0);
      expect(mirRead.skippedCount).toBe(1);
      expect(mirRead.skippedTypes).toContain('IMAGE');
    }

    // 4) V skewed (u=(1,0), v=(0.5,1)): skipped with IMAGE notice (never distorted!).
    expect(imageFromFileRecord({ position: { x: 0, y: 5 }, u: { x: 1, y: 0 }, v: { x: 0.5, y: 1 }, pixels: { w: 40, h: 20 }, file: 'scan.png' })).toBeNull();
    const skewRead = parseDxfWithStats(makeImageDxf(1, 0, 0.5, 1), 'skew.dxf');
    expect(skewRead.doc.entities.filter((e) => e.type === 'image')).toHaveLength(0);
    expect(skewRead.skippedCount).toBe(1);
    expect(skewRead.skippedTypes).toContain('IMAGE');
  });
});
