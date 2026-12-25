import { beforeAll, describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  createPdfUnderlayEntity,
  makeBaseProps,
  setPdfUnderlayClip,
  type CadDocument,
  type CadEntity,
} from '@core/index';
import { parseDwg } from '@dwg/reader';
import { writeDwg } from '@dwg/writer';
import { dxfLosses, inspectDxfExport, parseDxf, writeDxf } from '@dxf/index';
import { exportDocumentToGcode, extractNestableParts } from '@cam/index';
import { cleanDocumentForLaser, getDefaultLaserProfile, writeLaserDxf } from '../laser/laserCleanup';
import { getAiLaserPreset, prepareAiForLaser, writeAiLaserOutput } from '../laser/aiToLaser';
import { serializeDrawingDwg } from './drawingDwg';
import { exportDocumentToSvg } from './svgExporter';
import { analyzeSplitParts, buildSplitPartsExportBatch, createDefaultSplitProfile } from './partSplitter';
import { buildBatchFormatZip, buildSaveAllArtifacts } from './batchFileOps';
import { createETransmitPackageWithListing } from './zipPackager';
import { dwgLossQuestion, dwgLossQuestionFiles, dxfLossQuestion, saveDetail, withDxfLossText } from './saveNotice';
import { exportMultiLayoutPdf } from './multiPagePdf';
import { loadAppLanguage, SUPPORTED_APP_LANGUAGES, tUi } from '@core/i18n';
import { pdfUnderlaysInDrawing } from '@core/pdfUnderlayExchange';

/**
 * underlag-i-dxf-01 (K1): a drawing traced over a PDF underlay at 1:2 was saved as DXF and sent on. The receiver got
 * the underlay's outline, holes and text as ordinary lines among the user's own, also with the underlay's layer
 * hidden, and without a word. A laser would cut them.
 *
 * Answer key: DXF and DWG leave the underlay out (Desk2D keeps no PDF file to point a reference at), and the save says
 * so before it writes. No cutting file (laser, SVG, G-code, nesting, Laser Clean, Split Parts) ever holds it, however
 * it is placed: clipped, on a hidden or frozen layer, in a block or in an XREF. EXPLODE still gives the lines.
 */

const pt = (x: number, y: number) => ({ x, y });
const MARK = 'ULMARK';
// The underlay sits at (777.125, 333.375) at scale 2, so its geometry is easy to find in any output.
const UL = { minX: 777, minY: 333, maxX: 878, maxY: 414 };

function pageEntities(doc: CadDocument): CadEntity[] {
  const base = makeBaseProps(doc);
  return [
    { ...base, id: 'p-rect', type: 'polyline', closed: true, vertices: [pt(0, 0), pt(50, 0), pt(50, 40), pt(0, 40)] },
    { ...base, id: 'p-hole', type: 'circle', center: pt(10, 10), radius: 3.0625 },
    { ...base, id: 'p-line', type: 'line', p1: pt(5, 30), p2: pt(45, 30) },
    { ...base, id: 'p-text', type: 'text', position: pt(20, 20), text: MARK, height: 2.5, rotation: 0 },
  ] as CadEntity[];
}

type Variant = 'plain' | 'hidden' | 'frozen' | 'clipped' | 'block' | 'xref' | 'image';

/** The user's own part (a plate with a hole) plus one PDF underlay placed as `variant` says. */
function drawing(variant: Variant = 'plain'): CadDocument {
  let doc = createBlankDocument('Underlag', 'mm');
  doc = { ...doc, layers: [...doc.layers, { ...doc.layers[0], name: 'PDF', visible: variant !== 'hidden', frozen: variant === 'frozen' }] };
  const base = makeBaseProps(doc);
  const own: CadEntity[] = [
    { ...base, id: 'own-plate', type: 'polyline', closed: true, vertices: [pt(0, 0), pt(100, 0), pt(100, 60), pt(0, 60)] },
    { ...base, id: 'own-hole', type: 'circle', center: pt(50, 30), radius: 10 },
  ] as CadEntity[];
  doc = { ...doc, entities: own };
  const created = createPdfUnderlayEntity(doc, { fileName: 'plan.pdf', pages: [pageEntities(doc)], width: 50, height: 40,
    position: pt(777.125, 333.375), scale: 2 });
  doc = { ...created.doc, entities: created.doc.entities.map((e) => (e.id === created.entity.id ? { ...e, layer: 'PDF' } : e)) };
  if (variant === 'clipped') {
    doc = setPdfUnderlayClip(doc, created.entity.id, [pt(770, 330), pt(830, 330), pt(830, 420), pt(770, 420)]);
  }
  const underlay = doc.entities.find((e) => e.id === created.entity.id)!;
  if (variant === 'block') {
    doc = {
      ...doc,
      blocks: { ...doc.blocks, REF: { name: 'REF', basePoint: pt(0, 0), entities: [underlay] } as CadDocument['blocks'][string] },
      entities: [...own, { ...base, id: 'ins', type: 'insert', blockName: 'REF', position: pt(0, 0), scaleX: 1, scaleY: 1, rotation: 0 } as CadEntity],
    };
  }
  if (variant === 'xref') {
    doc = {
      ...doc,
      entities: [...own, { ...base, id: 'xr', type: 'xref', name: 'plan', fileName: 'plan.f2d', position: pt(0, 0), scaleX: 1, scaleY: 1,
        rotation: 0, opacity: 1, loaded: true, entities: [underlay] } as CadEntity],
    };
  }
  if (variant === 'image') {
    // A raster picture in the same place: also a reference, never a cut.
    doc = {
      ...doc,
      entities: [...own, { ...base, id: 'img', type: 'image', name: 'scan.png', position: pt(777.125, 333.375), width: 100, height: 80,
        rotation: 0, opacity: 1, dataUrl: 'data:image/png;base64,iVBORw0KGgo=' } as CadEntity],
    };
  }
  return doc;
}

const inUnderlay = (x: number, y: number) => x >= UL.minX && x <= UL.maxX && y >= UL.minY && y <= UL.maxY;

/** True when a list of drawing objects has any point inside the underlay's area, or its text. */
function hasUnderlay(entities: readonly CadEntity[]): boolean {
  return entities.some((e) => {
    const s = JSON.stringify(e);
    if (s.includes(MARK)) return true;
    const nums = [...s.matchAll(/"x":(-?[\d.e+-]+),"y":(-?[\d.e+-]+)/g)];
    return nums.some((m) => inUnderlay(Number(m[1]), Number(m[2])));
  });
}

/** True when a text file (DXF, SVG, G-code) has the underlay's text or one of its coordinates. */
const textHasUnderlay = (text: string) => text.includes(MARK) || /\b(?:777\.125|797\.125|877\.125|353\.375|413\.375)/.test(text);

const VARIANTS: Variant[] = ['plain', 'hidden', 'frozen', 'clipped', 'block', 'xref'];

describe('underlag-i-dxf-01: a PDF underlay never becomes loose lines in a saved or cutting file', () => {
  beforeAll(async () => {
    // libredwg-web is loaded on first use.
    await parseDwg(serializeDrawingDwg(createBlankDocument('w', 'mm')).bytes);
    await Promise.all(SUPPORTED_APP_LANGUAGES.map(loadAppLanguage));
  });

  for (const variant of VARIANTS) {
    it(`DXF leaves the underlay out (${variant}) and keeps the user's own part`, () => {
      const dxf = writeDxf(drawing(variant));
      expect(textHasUnderlay(dxf)).toBe(false);
      const back = parseDxf(dxf, 'Underlag.dxf');
      expect(hasUnderlay(back.entities)).toBe(false);
      expect(back.entities.filter((e) => e.type === 'circle').length).toBe(1);
    });

    it(`DWG leaves the underlay out (${variant})`, async () => {
      const back = (await parseDwg(serializeDrawingDwg(drawing(variant)).bytes)).doc;
      expect(hasUnderlay([...back.entities, ...Object.values(back.blocks).flatMap((b) => b.entities)])).toBe(false);
      expect(back.entities.some((e) => e.type === 'circle')).toBe(true);
      const legacy = (await parseDwg(writeDwg(drawing(variant)))).doc;
      expect(hasUnderlay([...legacy.entities, ...Object.values(legacy.blocks).flatMap((b) => b.entities)])).toBe(false);
    });
  }

  // Every cutting file, for every way an underlay (or a raster picture) can sit in the drawing.
  const dec = (b: Uint8Array) => new TextDecoder().decode(b);
  const CUT: Record<string, (doc: CadDocument) => boolean> = {
    // A raster picture stays a picture in an SVG (never a path to cut); its coordinates are left out of the check.
    'SVG export': (doc) => textHasUnderlay(exportDocumentToSvg(doc, { theme: 'light', background: false }).replace(/<image [^>]*>/g, '')),
    'G-code': (doc) => textHasUnderlay(exportDocumentToGcode(doc, undefined, { cutDepth: 3 }).gcode),
    // Select All also picks the underlay: the cut file is still only the part.
    'G-code of everything selected': (doc) => textHasUnderlay(exportDocumentToGcode(doc, doc.entities.map((e) => e.id), { cutDepth: 3 }).gcode),
    nesting: (doc) => {
      const nest = extractNestableParts(doc);
      return nest.parts.length !== 1 ||
        hasUnderlay(nest.parts.map((p) => ({ outer: p.outerPolygon, holes: p.holes }) as unknown as CadEntity));
    },
    'Laser Clean': (doc) => {
      const clean = cleanDocumentForLaser(doc, getDefaultLaserProfile());
      return hasUnderlay(clean.kept) || textHasUnderlay(writeLaserDxf(clean, getDefaultLaserProfile().output).text);
    },
    // The user keeps hatches (and so fills) and writes R2000: an underlay is still no cut.
    'Laser Clean, fills kept, R2000': (doc) => {
      const profile = getDefaultLaserProfile();
      const keep = { ...profile, rules: { ...profile.rules, hatch: false, titleblock: false, text: false, dimension: false } };
      const clean = cleanDocumentForLaser(doc, keep);
      return hasUnderlay(clean.kept) || textHasUnderlay(writeLaserDxf(clean, { ...profile.output, format: 'R2000' }).text);
    },
    'Laser Studio DXF': (doc) => textHasUnderlay(dec(writeAiLaserOutput(prepareAiForLaser(doc, getAiLaserPreset('auto')), 'cut', 'dxf-r2000').bytes)),
    'Laser Studio SVG': (doc) => textHasUnderlay(dec(writeAiLaserOutput(prepareAiForLaser(doc, getAiLaserPreset('auto')), 'cut', 'svg').bytes)),
    'Split Parts': (doc) => {
      const profile = { ...createDefaultSplitProfile(), exportFormat: 'dxf' as const };
      const analysis = analyzeSplitParts(doc, profile);
      if (!analysis.parts.length) return true; // the user's plate must be found as a part
      return buildSplitPartsExportBatch(doc, analysis, profile, undefined, { skipZip: true }).artifacts.some((a) => textHasUnderlay(dec(a.serialized.bytes)));
    },
  };
  for (const [name, leaks] of Object.entries(CUT)) {
    for (const variant of [...VARIANTS, 'image' as const]) {
      it(`${name} never holds the underlay (${variant})`, () => {
        expect(leaks(drawing(variant))).toBe(false);
      });
    }
  }

  // underlag-i-dxf-02: Save as DXF now writes XREFs as blocks (dxf-xref-tab): an underlay inside one is no block content.
  for (const variant of VARIANTS) {
    it(`DXF with XREFs as blocks leaves the underlay out (${variant})`, () => {
      const dxf = writeDxf(drawing(variant), { xrefsAsBlocks: true });
      expect(textHasUnderlay(dxf)).toBe(false);
      const back = parseDxf(dxf, 'Underlag.dxf');
      expect(hasUnderlay([...back.entities, ...Object.values(back.blocks).flatMap((b) => b.entities)])).toBe(false);
    });
  }

  it('a drawing with an XREF, an array and a PDF underlay gets one question before DXF that names all three', () => {
    const doc = drawing('xref');
    const base = makeBaseProps(doc);
    // An array the DXF cannot keep, and the underlay also at the top level.
    doc.entities.push({ ...base, id: 'arr-a', type: 'line', p1: pt(0, 0), p2: pt(10, 0), arrayMeta: { id: 'arr' } } as unknown as CadEntity);
    const { arrayNotice } = inspectDxfExport(doc, 'en');
    const text = withDxfLossText(arrayNotice!, dxfLossQuestion(dxfLosses(doc), 'en'));
    expect(text).toContain('The PDF underlay plan.pdf is left out of the DXF file.');
    expect(text).toMatch(/array/i);
    expect(text).toContain('1 XREF is saved as a block.');
    expect(text.indexOf('plan.pdf')).toBeLessThan(text.indexOf('XREF'));
  });

  it('the SVG frame counts neither underlays nor construction lines, also inside blocks', () => {
    const viewBox = (svg: string) => /viewBox="([^"]+)"/.exec(svg)?.[1];
    const own = drawing('plain');
    const bare = { ...own, entities: own.entities.filter((e) => e.type !== 'pdfunderlay') };
    const base = makeBaseProps(own);
    const underlay = own.entities.find((e) => e.type === 'pdfunderlay')!;
    const xline = { ...base, id: 'xl', type: 'xline', origin: pt(900, 900), dir: pt(1, 0) } as CadEntity;
    const blocked: CadDocument = {
      ...bare,
      blocks: { ...bare.blocks, REF: { name: 'REF', basePoint: pt(0, 0), entities: [underlay, xline] } as CadDocument['blocks'][string] },
      entities: [...bare.entities, underlay, { ...base, id: 'ins', type: 'insert', blockName: 'REF', position: pt(0, 0), scaleX: 1, scaleY: 1, rotation: 0 } as CadEntity],
    };
    const expected = viewBox(exportDocumentToSvg(bare, { theme: 'light', background: false }));
    expect(expected).toBeTruthy();
    expect(viewBox(exportDocumentToSvg(blocked, { theme: 'light', background: false }))).toBe(expected);
    expect(viewBox(exportDocumentToSvg(blocked, { theme: 'light', background: false, constructionLines: false }))).toBe(expected);
    // A picture of the screen draws the underlay, so its frame takes it in.
    expect(viewBox(exportDocumentToSvg(blocked, { theme: 'light', background: false, underlays: true }))).not.toBe(expected);
  });

  it('Batch, Save All and eTransmit write DXF, DWG and SVG without the underlay; the .f2d keeps it', async () => {
    const doc = drawing('hidden');
    const dxfZip = buildBatchFormatZip([{ doc }], 'dxf');
    const svgZip = buildBatchFormatZip([{ doc }], 'svg');
    const dec = new TextDecoder('latin1');
    expect(textHasUnderlay(dec.decode(dxfZip.bytes))).toBe(false);
    expect(textHasUnderlay(dec.decode(svgZip.bytes))).toBe(false);
    for (const a of buildSaveAllArtifacts([{ doc, sourceFileName: 'a.dxf' }], 'dxf')) {
      expect(textHasUnderlay(dec.decode(a.bytes))).toBe(false);
    }
    const pkg = createETransmitPackageWithListing(doc);
    expect(pkg.files.some((f) => f.name.endsWith('.f2d'))).toBe(true);
  });

  it('EXPLODE of an underlay still gives its lines', async () => {
    const { explodeEntity } = await import('@core/index');
    const doc = drawing('plain');
    const ul = doc.entities.find((e) => e.type === 'pdfunderlay')!;
    expect(hasUnderlay(explodeEntity(ul, doc) ?? [])).toBe(true);
  });

  it('a DXF save names the underlay first, in the same question as the other losses, with PDF import, EXPLODE and .f2d', () => {
    for (const variant of VARIANTS) {
      const { arrayNotice, notes } = inspectDxfExport(drawing(variant), 'en');
      expect(arrayNotice, variant).toBe('The PDF underlay plan.pdf is left out of the DXF file. For its lines, use PDF import (PDFIMPORT) or ' +
        'EXPLODE first. Save as .f2d to keep the underlay.');
      expect(notes.some((n) => n.startsWith('The PDF underlay plan.pdf'))).toBe(true);
    }
    expect(inspectDxfExport(drawing('plain'), 'da').arrayNotice).toBe('PDF-underlaget plan.pdf kommer ikke med i DXF-filen. Skal du bruge ' +
      'dets linjer, så brug først PDF-import (PDFIMPORT) eller EXPLODE. Gem som .f2d for at beholde underlaget.');
    // A drawing without an underlay asks nothing new.
    const own = drawing('plain');
    expect(inspectDxfExport({ ...own, entities: own.entities.filter((e) => e.type !== 'pdfunderlay') }, 'en').arrayNotice).toBeUndefined();
  });

  it('a DWG save asks first: the underlay is named, with the way to get its lines, and a .f2d is offered', () => {
    const { notices } = serializeDrawingDwg(drawing('hidden'));
    expect(notices).toContain('PDF underlays left out (1: plan.pdf)');
    // No longer said as "Converted to plain geometry (pdfunderlay × 1)".
    expect(notices.some((n) => /pdfunderlay/i.test(n))).toBe(false);
    const q = dwgLossQuestion(notices, 'en')!;
    expect(q.message).toBe('The PDF underlay plan.pdf is left out of the DWG file. For its lines, use PDF import (PDFIMPORT) or EXPLODE first.');
    expect(q.alsoF2d).toBe('Also save a .f2d (recommended)');
    const files = dwgLossQuestionFiles([{ fileName: 'a.dwg', notices }, { fileName: 'b.dwg', notices }], 'en')!;
    expect(files.message).toBe('Not everything is kept in the DWG files: a.dwg (1 PDF underlay left out); b.dwg (1 PDF underlay left out).');
    expect(saveDetail('PDF underlays left out (2: plan.pdf, el.pdf)', 'de')).toBe('2 PDF-Unterlagen ausgelassen (plan.pdf, el.pdf)');
  });

  it('names only the file, never a folder, and counts underlays in blocks, XREFs and on hidden layers', () => {
    const doc = drawing('block');
    const ul = doc.blocks.REF.entities[0];
    const deep = { ...doc, blocks: { ...doc.blocks, REF: { ...doc.blocks.REF, entities: [{ ...ul, fileName: 'C:\\Kunde\\Projekt\\plan.pdf' } as CadEntity] } } };
    expect(pdfUnderlaysInDrawing(deep)).toEqual({ count: 1, names: ['plan.pdf'] });
    expect(inspectDxfExport(deep, 'en').arrayNotice).not.toMatch(/Kunde|Projekt|\\/);
    expect(pdfUnderlaysInDrawing(drawing('xref')).count).toBe(1);
    expect(pdfUnderlaysInDrawing(drawing('frozen')).count).toBe(1);
  });

  it('eTransmit says the underlay is only in the .f2d', () => {
    const pkg = createETransmitPackageWithListing(drawing('plain'));
    const manifest = new TextDecoder('latin1').decode(pkg.zip);
    expect(manifest).toContain('PDF underlays (only in the .f2d, not in DWG or DXF) (1)');
    expect(manifest).toContain('plan.pdf (page 1)');
  });

  it('PDF still draws the underlay (print and PNG use the canvas, unchanged)', () => {
    const own = drawing('plain');
    const bare = { ...own, entities: own.entities.filter((e) => e.type !== 'pdfunderlay') };
    expect(exportMultiLayoutPdf(own).length).toBeGreaterThan(exportMultiLayoutPdf(bare).length);
    // Pictures of the screen (agent preview, redline view) still show it.
    expect(textHasUnderlay(exportDocumentToSvg(own, { underlays: true }))).toBe(true);
  });

  it('every UI language has the new texts, without other CAD product names', () => {
    const keys = ['dxf', 'dwgAsk', 'svg', 'part', 'log'].flatMap((k) => [`pdfUnderlayLoss.${k}.one`, `pdfUnderlayLoss.${k}.many`]);
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      for (const key of keys) {
        const text = tUi(key, lang);
        expect(text, `${lang} ${key}`).not.toBe(key);
        if (key.endsWith('.many')) expect(text, `${lang} ${key}`).toContain('{n}');
        expect(text, `${lang} ${key}`).not.toMatch(/AutoCAD|BricsCAD|DraftSight|LibreCAD|QCAD/i);
        if (/dxf|dwgAsk/.test(key)) expect(text, `${lang} ${key}`).toMatch(/PDFIMPORT[\s\S]*EXPLODE/);
      }
    }
  });
});
