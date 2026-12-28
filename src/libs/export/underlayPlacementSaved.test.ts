// billede-placering-01: a picture placed with the mouse and then clipped keeps its place, size and clip after save and
// reopen, in mm, cm, m and inches: F2D and DXF keep the picture, DWG leaves it out (as before: no IMAGE in the DWG
// writer) and keeps the user's own line, and the PDF prints it at the same place with the same clip. A picture in a
// drawing saved before this change opens where it was.
import { beforeAll, describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  entityBBox,
  makeBaseProps,
  type CadDocument,
  type CadUnit,
  type ImageEntity,
  type PdfUnderlayEntity,
} from '@core/index';
import { clipImageEntity } from '@core/blockOps';
import { parseDxf, writeDxf } from '@dxf/index';
import { parseDwg } from '@dwg/reader';
import { handleCommandInput, handleCommandPoint, type CommandActionResult } from '../../engine/commandRunner';
import { createUnderlayPlacementState } from '../../engine/underlayPlacement';
import { serializeDrawingDwg } from './drawingDwg';
import { exportDocumentToPdf } from './pdfExporter';
import { deserializeProject, serializeProject } from './projectIO';

/** A real 40 × 20 px PNG (four coloured quarters). */
const PNG_40X20 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACgAAAAUCAIAAABwJOjsAAAAL0lEQVR42mO4syWKbCRHAWIYtXjU4lGLRy0m32KbKLKRHAVo1OJRi0ctHrWYbAQAu1EXHQF3KLYAAAAASUVORK5CYII=';
const UNITS: CadUnit[] = ['mm', 'cm', 'm', 'in'];
const near = (a: number, b: number, eps = 1e-9) => Math.abs(a - b) <= eps * Math.max(1, Math.abs(b));
const apply = (doc: CadDocument, res: CommandActionResult) => (res.docPatch ? res.docPatch(doc) : doc);
const BLANK = createBlankDocument();
const pictureOf = (doc: CadDocument) => doc.entities.find((e): e is ImageEntity => e.type === 'image');

/** The user's line, a picture placed on the cursor at its corner with a typed width, then clipped. */
function drawing(units: CadUnit): CadDocument {
  let doc = createBlankDocument('Foto', units);
  doc = { ...doc, entities: [{ ...makeBaseProps(doc), id: 'own', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 12.5, y: 0 } } as CadDocument['entities'][number]] };
  const tpl: ImageEntity = {
    ...makeBaseProps(doc), id: 'tpl', type: 'image', name: 'foto.png', position: { x: 0, y: 0 }, width: 40, height: 20,
    rotation: 0, opacity: 0.85, dataUrl: PNG_40X20, pixels: { w: 40, h: 20 },
  } as ImageEntity;
  const st = createUnderlayPlacementState('IMAGEATTACH', tpl, doc);
  const corner = handleCommandPoint(st, { x: 12.5, y: 0 }, doc, 1);
  doc = apply(doc, corner);
  const placed = handleCommandInput(corner.nextState!, '30', doc, null, 1);
  doc = apply(doc, placed);
  const img = pictureOf(doc)!;
  const clipped = clipImageEntity(img, [{ x: 17.5, y: 2.5 }, { x: 32.5, y: 2.5 }, { x: 32.5, y: 12.5 }, { x: 17.5, y: 12.5 }]);
  return { ...doc, entities: doc.entities.map((e) => (e.id === img.id ? clipped : e)) };
}

function expectSamePicture(got: ImageEntity | undefined, want: ImageEntity) {
  expect(got).toBeDefined();
  expect(near(got!.position.x, want.position.x) && near(got!.position.y, want.position.y), JSON.stringify(got!.position)).toBe(true);
  expect(near(got!.width, want.width) && near(got!.height, want.height), `${got!.width}×${got!.height}`).toBe(true);
  expect(near(got!.rotation, want.rotation)).toBe(true);
  expect(got!.clipPolygon).toHaveLength(want.clipPolygon!.length);
  for (const p of want.clipPolygon!) {
    expect(got!.clipPolygon!.some((q) => near(q.x, p.x, 1e-7) && near(q.y, p.y, 1e-7)), JSON.stringify(p)).toBe(true);
  }
  const a = entityBBox(got!, BLANK);
  const b = entityBBox(want, BLANK);
  expect([a.minX, a.minY, a.maxX, a.maxY].every((v, i) => near(v, [b.minX, b.minY, b.maxX, b.maxY][i], 1e-7))).toBe(true);
}

describe('a placed and clipped picture after save and reopen (billede-placering-01)', () => {
  beforeAll(async () => {
    await parseDwg(serializeDrawingDwg(createBlankDocument('w', 'mm')).bytes);
  });

  for (const units of UNITS) {
    it(`${units}: placed at the clicked corner with the typed width, and the grips' box is the clip`, () => {
      const img = pictureOf(drawing(units))!;
      expect(img.position).toEqual({ x: 12.5, y: 0 });
      expect([img.width, img.height]).toEqual([30, 15]);
      expect(entityBBox(img, BLANK)).toMatchObject({ minX: 17.5, minY: 2.5, maxX: 32.5, maxY: 12.5 });
    });

    it(`${units}: F2D keeps place, size and clip`, () => {
      const doc = drawing(units);
      const back = deserializeProject(serializeProject(doc));
      expect(back.settings.units).toBe(units);
      expectSamePicture(pictureOf(back), pictureOf(doc)!);
    });

    it(`${units}: DXF keeps place, size and clip`, () => {
      const doc = drawing(units);
      const back = parseDxf(writeDxf(doc), 'foto.dxf');
      expect(back.settings.units).toBe(units);
      expectSamePicture(pictureOf(back), pictureOf(doc)!);
    });

    it(`${units}: DWG leaves the picture out and keeps the user's line where it was`, async () => {
      const doc = drawing(units);
      const back = (await parseDwg(serializeDrawingDwg(doc).bytes)).doc;
      expect(back.entities.some((e) => e.type === 'image')).toBe(false);
      const line = back.entities.find((e) => e.type === 'line');
      expect(line && line.type === 'line' && near(line.p2.x, 12.5, 1e-9)).toBe(true);
    });

    it(`${units}: the PDF prints the picture with the clip at the same place relative to the line`, () => {
      const doc = drawing(units);
      const pdf = new TextDecoder('latin1').decode(exportDocumentToPdf(doc, doc.layouts[0]));
      const m = /([-\d.]+) ([-\d.]+) ([-\d.]+) ([-\d.]+) ([-\d.]+) ([-\d.]+) cm \/Im\w+ Do Q/.exec(pdf);
      expect(m, 'the picture must be drawn').not.toBeNull();
      const [a, b, , d, ox, oy] = m!.slice(1).map(Number);
      expect(Math.abs(b)).toBeLessThan(1e-6);
      expect(a / d).toBeCloseTo(2, 3);
      // The clip path just before the picture: its corners relative to the picture's corner, in picture widths.
      const before = pdf.slice(0, m!.index);
      const end = before.lastIndexOf('h W n');
      const pts = [...before.slice(Math.max(0, end - 600), end).matchAll(/([-\d.]+) ([-\d.]+) [ml]\b/g)].slice(-4);
      const xs = pts.map((g) => Number(g[1]));
      const ys = pts.map((g) => Number(g[2]));
      expect(xs.length).toBeGreaterThanOrEqual(4);
      expect((Math.min(...xs) - ox) / a).toBeCloseTo(5 / 30, 2);
      expect((Math.max(...xs) - ox) / a).toBeCloseTo(20 / 30, 2);
      expect((Math.min(...ys) - oy) / d).toBeCloseTo(2.5 / 15, 2);
      expect((Math.max(...ys) - oy) / d).toBeCloseTo(12.5 / 15, 2);
    });
  }

  it('a picture saved before this change opens where it was, also clipped', () => {
    const doc = createBlankDocument('Old', 'mm');
    const old: ImageEntity = {
      ...makeBaseProps(doc), id: 'old', type: 'image', name: 'scan.png', position: { x: 777.125, y: 333.375 }, width: 160, height: 109,
      rotation: Math.PI / 6, opacity: 0.85, dataUrl: PNG_40X20, clipPolygon: [{ x: 800, y: 360 }, { x: 850, y: 360 }, { x: 850, y: 400 }, { x: 800, y: 400 }],
    } as ImageEntity;
    const text = serializeProject({ ...doc, entities: [old] });
    const back = pictureOf(deserializeProject(text))!;
    expect(back.position).toEqual(old.position);
    expect([back.width, back.height, back.rotation]).toEqual([160, 109, Math.PI / 6]);
    expect(back.clipPolygon).toEqual(old.clipPolygon);
  });

  it('a clipped PDF underlay keeps its place, scale and clip in F2D', () => {
    const doc = createBlankDocument('Pdf', 'cm');
    const tpl: PdfUnderlayEntity = {
      ...makeBaseProps(doc), id: 'tpl', type: 'pdfunderlay', name: 'plan', fileName: 'plan.pdf', pageNumber: 1, pageCount: 1,
      position: { x: 0, y: 0 }, scale: 0.1, rotation: 0, opacity: 0.8, width: 297, height: 210,
      pageDimensions: [{ width: 297, height: 210 }], showFrame: true, snapEnabled: true, pages: [[]],
    } as PdfUnderlayEntity;
    const st = createUnderlayPlacementState('PDFATTACH', tpl, doc);
    const corner = handleCommandPoint(st, { x: 5, y: 5 }, doc, 1);
    const placed = handleCommandInput(corner.nextState!, '14.85', apply(doc, corner), null, 1);
    const withPdf = apply(apply(doc, corner), placed);
    const u = withPdf.entities.find((e): e is PdfUnderlayEntity => e.type === 'pdfunderlay')!;
    expect(u.position).toEqual({ x: 5, y: 5 });
    expect(u.scale).toBeCloseTo(0.05, 12);
    const clipped = { ...u, clipPolygon: [{ x: 6, y: 6 }, { x: 12, y: 6 }, { x: 12, y: 10 }, { x: 6, y: 10 }] };
    const back = deserializeProject(serializeProject({ ...withPdf, entities: [clipped] })).entities[0] as PdfUnderlayEntity;
    expect(back.position).toEqual(clipped.position);
    expect(back.scale).toBe(clipped.scale);
    expect(back.clipPolygon).toEqual(clipped.clipPolygon);
    expect(entityBBox(back, BLANK)).toMatchObject({ minX: 6, minY: 6, maxX: 12, maxY: 10 });
  });
});
