import { beforeAll, describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, type CadDocument, type CadEntity, type ImageEntity } from '@core/index';
import { parseDwg } from '@dwg/reader';
import { writeDwg } from '@dwg/writer';
import { inspectDxfExport, parseDxf, parseDxfBytesWithStats, writeDxf, writeDxfBlob } from '@dxf/index';
import { fillLinkedImages } from '@core/imageExchange';
import { exportDocumentToGcode, extractNestableParts } from '@cam/index';
import { loadAppLanguage, SUPPORTED_APP_LANGUAGES } from '@core/i18n';
import { AgentSessionManager, executeAgentTool } from '@agent/index';
import { cleanDocumentForLaser, getDefaultLaserProfile, writeLaserDxf } from '../laser/laserCleanup';
import { getAiLaserPreset, prepareAiForLaser, writeAiLaserOutput } from '../laser/aiToLaser';
import { serializeDrawingDwg } from './drawingDwg';
import { deserializeProject, serializeProject } from './projectIO';
import { analyzeSplitParts, buildSplitPartsExportBatch, createDefaultSplitProfile } from './partSplitter';
import { buildBatchFormatZip, buildSaveAllArtifacts } from './batchFileOps';
import { createETransmitPackageWithListing } from './zipPackager';
import { dwgLossQuestion } from './saveNotice';

/**
 * billede-i-dxf-01: a picture placed with IMAGEATTACH (a scan to trace over) was saved in DXF and DWG as a closed
 * polyline round the picture, among the user's own lines, and only the command history said so. A laser would cut it.
 *
 * Answer key: DXF keeps the picture as a real IMAGE that links to its picture file (checked in a CAD core console:
 * no audit errors, right size, rotation and clip, and the file is found next to the DXF or in images/ of the
 * package). DWG has no IMAGE in Desk2D's R2000 writer, so the picture is left out and the save asks first. No
 * format ever has a frame among the user's own lines: DXF, DWG, the old DWG writer, batch, Save All, eTransmit,
 * the AI tools and the cutting files.
 */

const pt = (x: number, y: number) => ({ x, y });

/** A real 40 × 20 px PNG (four coloured quarters). */
const PNG_40X20 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACgAAAAUCAIAAABwJOjsAAAAL0lEQVR42mO4syWKbCRHAWIYtXjU4lGLRy0m32KbKLKRHAVo1OJRi0ctHrWYbAQAu1EXHQF3KLYAAAAASUVORK5CYII=';
const pngDataUrl = () => PNG_40X20;

// The picture sits at (777.125, 333.375), 100 × 50, so its corners are easy to find in any output.
const IMG = { minX: 700, minY: 300, maxX: 900, maxY: 460 };
const inPicture = (x: number, y: number) => x >= IMG.minX && x <= IMG.maxX && y >= IMG.minY && y <= IMG.maxY;

type Variant = 'plain' | 'rotated' | 'clipped' | 'hidden' | 'block' | 'xref' | 'sheet';
const VARIANTS: Variant[] = ['plain', 'rotated', 'clipped', 'hidden', 'block', 'xref', 'sheet'];

function picture(doc: CadDocument, extra: Partial<ImageEntity> = {}): ImageEntity {
  return { ...makeBaseProps(doc), id: 'img', type: 'image', name: 'scan.png', position: pt(777.125, 333.375), width: 100, height: 50,
    rotation: 0, opacity: 0.85, dataUrl: pngDataUrl(), ...extra } as ImageEntity;
}

/** The user's own part (a plate with a hole) and one picture placed as `variant` says. */
function drawing(variant: Variant = 'plain'): CadDocument {
  let doc = createBlankDocument('Billede', 'mm');
  doc = { ...doc, layers: [...doc.layers, { ...doc.layers[0], name: 'SCAN', visible: variant !== 'hidden' }] };
  const base = makeBaseProps(doc);
  const own: CadEntity[] = [
    { ...base, id: 'own-plate', type: 'polyline', closed: true, vertices: [pt(0, 0), pt(100, 0), pt(100, 60), pt(0, 60)] },
    { ...base, id: 'own-hole', type: 'circle', center: pt(50, 30), radius: 10 },
  ] as CadEntity[];
  const img = picture(doc, {
    layer: 'SCAN',
    ...(variant === 'rotated' ? { rotation: Math.PI / 6 } : {}),
    ...(variant === 'clipped' ? { clipPolygon: [pt(790, 340), pt(850, 340), pt(850, 370), pt(790, 370)] } : {}),
  });
  if (variant === 'block') {
    return {
      ...doc,
      blocks: { ...doc.blocks, REF: { name: 'REF', basePoint: pt(0, 0), entities: [img] } as CadDocument['blocks'][string] },
      entities: [...own, { ...base, id: 'ins', type: 'insert', blockName: 'REF', position: pt(0, 0), scaleX: 1, scaleY: 1, rotation: 0 } as CadEntity],
    };
  }
  if (variant === 'xref') {
    return { ...doc, entities: [...own, { ...base, id: 'xr', type: 'xref', name: 'scan', fileName: 'scan.f2d', position: pt(0, 0), scaleX: 1,
      scaleY: 1, rotation: 0, opacity: 1, loaded: true, entities: [img] } as CadEntity] };
  }
  if (variant === 'sheet') {
    return { ...doc, entities: own, layouts: doc.layouts.map((l, i) => (i === 0 ? { ...l, paperEntities: [...(l.paperEntities ?? []), img] } : l)) };
  }
  return { ...doc, entities: [...own, img] };
}

/** Every drawing object of a read file: model space, blocks and sheets. */
const flat = (list: readonly CadEntity[]): CadEntity[] => list.flatMap((e) => (e.type === 'xref' ? flat(e.entities) : [e]));
const everything = (doc: CadDocument): CadEntity[] => flat([...doc.entities, ...Object.values(doc.blocks).flatMap((b) => b.entities),
  ...doc.layouts.flatMap((l) => l.paperEntities ?? [])]);

/** A line, polyline or other cut path with a point where the picture is: the frame. Pictures themselves are no cut. */
function hasFrame(entities: readonly CadEntity[]): boolean {
  return flat(entities).some((e) => {
    if (e.type === 'image') return false;
    const s = JSON.stringify(e);
    return [...s.matchAll(/"x":(-?[\d.e+-]+),"y":(-?[\d.e+-]+)/g)].some((m) => inPicture(Number(m[1]), Number(m[2])));
  });
}

/** Coordinates of the picture's corners in a text file (DXF, SVG, G-code), outside its IMAGE record. */
function textHasFrame(text: string): boolean {
  // A DXF is read as code/value pairs: IMAGE records and the extents in its HEADER (which take the picture in) are skipped.
  const lines = text.split(/\r?\n/);
  const isDxf = /^\s*0$/.test(lines[0] ?? '') || /^\s*999$/.test(lines[0] ?? '');
  let rest = text;
  if (isDxf) {
    const kept: string[] = [];
    let skip = false;
    let inHeader = false;
    for (let i = 0; i + 1 < lines.length; i += 2) {
      const code = lines[i].trim();
      const value = lines[i + 1].trim();
      if (code === '0') skip = value === 'IMAGE';
      if (code === '2' && value === 'HEADER') inHeader = true;
      if (code === '0' && value === 'ENDSEC') inHeader = false;
      if (!skip && !inHeader) kept.push(value);
    }
    rest = kept.join('\n');
  }
  return /\b(?:777\.125|877\.125|383\.375)\b/.test(rest);
}

/** The DXF files in a stored ZIP, each checked on its own as pairs (its .f2d keeps the picture, its DWG is binary). */
const zipHasFrame = (text: string) => {
  const dxfs = text.match(/0\r?\nSECTION[\s\S]*?\n0\r?\nEOF/g) ?? [];
  return dxfs.some((d) => textHasFrame(d));
};

describe('billede-i-dxf-01: a picture never becomes a frame among the user\'s own lines', () => {
  beforeAll(async () => {
    await parseDwg(serializeDrawingDwg(createBlankDocument('w', 'mm')).bytes);
    await Promise.all(SUPPORTED_APP_LANGUAGES.map(loadAppLanguage));
  });

  for (const variant of VARIANTS) {
    it(`DXF keeps the picture as an IMAGE that links to scan.png, with no frame (${variant})`, () => {
      for (const options of [{}, { xrefsAsBlocks: true }]) {
        const dxf = writeDxf(drawing(variant), options);
        expect(textHasFrame(dxf), variant).toBe(false);
        expect(dxf).toMatch(/\n\s*0\r?\nIMAGE\r?\n/);
        expect(dxf).toMatch(/\n\s*0\r?\nIMAGEDEF\r?\n/);
        expect(dxf).toMatch(/\n\s*1\r?\nscan\.png\r?\n/);
        const back = parseDxf(dxf, 'Billede.dxf');
        const all = everything(back);
        expect(hasFrame(all), variant).toBe(false);
        expect(all.filter((e) => e.type === 'circle').length).toBe(1);
        const images = all.filter((e): e is ImageEntity => e.type === 'image');
        expect(images.length, variant).toBe(1);
        expect(images[0].file).toBe('scan.png');
        expect(images[0].pixels).toEqual({ w: 40, h: 20 });
      }
    });

    it(`DWG leaves the picture out, also with the old writer (${variant})`, async () => {
      const back = (await parseDwg(serializeDrawingDwg(drawing(variant)).bytes)).doc;
      expect(hasFrame(everything(back)), variant).toBe(false);
      expect(back.entities.some((e) => e.type === 'circle')).toBe(true);
      const legacy = (await parseDwg(writeDwg(drawing(variant)))).doc;
      expect(hasFrame(everything(legacy)), variant).toBe(false);
    });
  }

  it('the IMAGE keeps the size, rotation and clip, read back by Desk2D', () => {
    const rotated = everything(parseDxf(writeDxf(drawing('rotated')), 'a.dxf')).find((e): e is ImageEntity => e.type === 'image')!;
    expect(rotated.position.x).toBeCloseTo(777.125, 6);
    expect(rotated.position.y).toBeCloseTo(333.375, 6);
    expect(rotated.width).toBeCloseTo(100, 6);
    expect(rotated.height).toBeCloseTo(50, 6);
    expect(rotated.rotation).toBeCloseTo(Math.PI / 6, 9);
    const clipped = everything(parseDxf(writeDxf(drawing('clipped')), 'a.dxf')).find((e): e is ImageEntity => e.type === 'image')!;
    const want = [pt(790, 340), pt(850, 340), pt(850, 370), pt(790, 370)];
    expect(clipped.clipPolygon?.length).toBe(4);
    clipped.clipPolygon!.forEach((p, i) => {
      expect(p.x).toBeCloseTo(want[i].x, 6);
      expect(p.y).toBeCloseTo(want[i].y, 6);
    });
  });

  it('writes only the picture\'s name, never a folder of the user\'s pc', () => {
    const doc = drawing('plain');
    doc.entities = doc.entities.map((e) => (e.type === 'image' ? { ...e, name: 'E:\\Kunde\\Billeder\\scan.png' } : e));
    const dxf = writeDxf(doc);
    expect(dxf).not.toMatch(/Kunde|Billeder/);
    expect(dxf).toMatch(/\n\s*1\r?\nscan\.png\r?\n/);
    expect(inspectDxfExport(doc, 'en').arrayNotice).not.toMatch(/Kunde|\\/);
  });

  it('billede-til-kollega D1: encodes non-ASCII image and XREF paths as 7-bit \\U+XXXX in AC1015/ANSI_1252 DXF and eTransmit ZIP (Danish æøå and Chinese)', async () => {
    const doc = createBlankDocument('Køkken plan øst', 'mm');
    const base = makeBaseProps(doc);
    // Distinct 1x1 PNG so eTransmit packages both image files separately instead of deduplicating identical bytes.
    const PNG_1X1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const imgDk = picture(doc, { id: 'img-dk', name: 'Køkken foto å.png', position: pt(0, 0) });
    const imgZh = picture(doc, { id: 'img-zh', name: '平面图.png', position: pt(200, 0), dataUrl: PNG_1X1 });
    const docWithAll: CadDocument = {
      ...doc,
      blocks: {
        ...doc.blocks,
        SkabDetalje: {
          name: 'SkabDetalje',
          basePoint: pt(0, 0),
          entities: [],
          xref: { path: 'Skab detalje ø.dxf' },
        },
        ZhRef: {
          name: 'ZhRef',
          basePoint: pt(0, 0),
          entities: [],
          xref: { path: '详图.dxf' },
        },
      },
      entities: [
        { ...base, id: 'c1', type: 'circle', center: pt(50, 30), radius: 10 } as CadEntity,
        imgDk,
        imgZh,
      ],
    };

    // 1. Plain DXF (writeDxf + writeDxfBlob) must be strictly 7-bit ASCII (no raw UTF-8 bytes under ANSI_1252)
    const plainDxf = writeDxf(docWithAll, { xrefsAsBlocks: true });
    expect(/[^\x09\x0a\x0d\x20-\x7e]/.test(plainDxf)).toBe(false);
    expect(plainDxf).toContain('K\\U+00F8kken foto \\U+00E5.png');
    expect(plainDxf).toContain('\\U+5E73\\U+9762\\U+56FE.png');
    expect(plainDxf).toContain('Skab detalje \\U+00F8.dxf');
    expect(plainDxf).toContain('\\U+8BE6\\U+56FE.dxf');

    const blobText = await writeDxfBlob(docWithAll, { xrefsAsBlocks: true }).text();
    expect(/[^\x09\x0a\x0d\x20-\x7e]/.test(blobText)).toBe(false);

    // Real byte-level round-trip through decodeDxfBytes (AC1015 + ANSI_1252 -> Windows-1252): zero mojibake!
    const reopenedPlain = parseDxfBytesWithStats(new TextEncoder().encode(plainDxf), 'Køkken plan øst.dxf').doc;
    const plainImgs = everything(reopenedPlain).filter((e): e is ImageEntity => e.type === 'image');
    expect(plainImgs.map((e) => e.file).sort()).toEqual(['Køkken foto å.png', '平面图.png']);
    expect(reopenedPlain.blocks.SkabDetalje?.xref?.path).toBe('Skab detalje ø.dxf');
    expect(reopenedPlain.blocks.ZhRef?.xref?.path).toBe('详图.dxf');
    expect(fillLinkedImages(reopenedPlain, 'Køkken foto å.png', pngDataUrl()).filled).toBe(1);
    expect(fillLinkedImages(reopenedPlain, '平面图.png', pngDataUrl()).filled).toBe(1);

    // 2. eTransmit ZIP: DXF inside ZIP must also be 7-bit ASCII and match the ZIP's images/ entries after ANSI_1252 byte decode
    const pkg = createETransmitPackageWithListing(docWithAll);
    expect(pkg.files.map((f) => f.name)).toContain('images/Køkken foto å.png');
    expect(pkg.files.map((f) => f.name)).toContain('images/平面图.png');
    // Extract the DXF bytes straight from the stored PKZIP archive
    const zipStr = new TextDecoder('latin1').decode(pkg.zip);
    const dxfMatch = /0\r?\nSECTION[\s\S]*?\n0\r?\nEOF\r?\n?/.exec(zipStr);
    expect(dxfMatch).not.toBeNull();
    const zipDxf = dxfMatch![0];
    expect(/[^\x09\x0a\x0d\x20-\x7e]/.test(zipDxf)).toBe(false);
    expect(zipDxf).toContain('images/K\\U+00F8kken foto \\U+00E5.png');
    expect(zipDxf).toContain('images/\\U+5E73\\U+9762\\U+56FE.png');
    const reopenedZip = parseDxfBytesWithStats(new TextEncoder().encode(zipDxf), 'Køkken plan øst.dxf').doc;
    const zipImgs = everything(reopenedZip).filter((e): e is ImageEntity => e.type === 'image');
    expect(zipImgs.map((e) => e.file).sort()).toEqual(['images/Køkken foto å.png', 'images/平面图.png']);
    expect(fillLinkedImages(reopenedZip, 'Køkken foto å.png', pngDataUrl()).filled).toBe(1);
    expect(fillLinkedImages(reopenedZip, '平面图.png', pngDataUrl()).filled).toBe(1);
  });

  it('a DXF save says first that the picture file must go with the DXF, and how', () => {
    const { arrayNotice } = inspectDxfExport(drawing('plain'), 'en');
    expect(arrayNotice).toBe('The image scan.png is saved as a link to its picture file, not inside the DXF file. Send scan.png ' +
      'with the DXF: eTransmit (ETRANSMIT) puts both in one ZIP. Save as .f2d to keep the image in the drawing.');
    expect(inspectDxfExport(drawing('plain'), 'da').arrayNotice).toBe('Billedet scan.png gemmes som et link til billedfilen, ikke inde ' +
      'i DXF-filen. Send scan.png med DXF-filen: eTransmit (ETRANSMIT) lægger begge i én ZIP. Gem som .f2d for at beholde billedet i tegningen.');
    const bare = drawing('plain');
    expect(inspectDxfExport({ ...bare, entities: bare.entities.filter((e) => e.type !== 'image') }, 'en').arrayNotice).toBeUndefined();
    // The old note "raster IMAGEs exported as boundary frames" is gone.
    expect(inspectDxfExport(drawing('plain'), 'en').notes.join(' ')).not.toMatch(/boundary frame/i);
  });

  it('a DWG save asks first: the picture is named, left out, with DXF and eTransmit to keep it', () => {
    const { notices } = serializeDrawingDwg(drawing('hidden'));
    expect(notices).toContain('Images left out (1: scan.png)');
    expect(notices.some((n) => /image.*(outline|frame|plain geometry)|\(image/i.test(n))).toBe(false);
    const q = dwgLossQuestion(notices, 'en')!;
    expect(q.message).toBe('The image scan.png is left out of the DWG file. Save as DXF or use eTransmit (ETRANSMIT) to keep it as an image.');
  });

  it('Batch, Save All and eTransmit: no frame; eTransmit links the DXF to the picture in images/', () => {
    const dec = new TextDecoder('latin1');
    for (const format of ['dxf', 'dwg'] as const) {
      expect(zipHasFrame(dec.decode(buildBatchFormatZip([{ doc: drawing('plain') }], format).bytes)), format).toBe(false);
      for (const a of buildSaveAllArtifacts([{ doc: drawing('plain'), sourceFileName: 'a.' + format }], format)) {
        expect(textHasFrame(dec.decode(a.bytes)), format).toBe(false);
      }
    }
    const pkg = createETransmitPackageWithListing(drawing('plain'));
    expect(pkg.files.map((f) => f.name)).toContain('images/scan.png');
    const zip = dec.decode(pkg.zip);
    expect(zip).toMatch(/\n\s*1\r?\nimages\/scan\.png\r?\n/);
    expect(zipHasFrame(zip)).toBe(false);
  });

  it('the AI tools export DXF and DWG without a frame', async () => {
    const mgr = new AgentSessionManager();
    const open = await executeAgentTool(mgr, 'cad_open', { sessionId: 'img', content: serializeProject(drawing('plain')), format: 'f2d' });
    expect(open.ok).toBe(true);
    const dxf = await executeAgentTool(mgr, 'cad_save_or_export', { sessionId: 'img', format: 'dxf', returnInline: true });
    expect(textHasFrame(String(dxf.data?.content))).toBe(false);
    expect(String(dxf.summary)).toMatch(/scan\.png/);
    const dwg = await executeAgentTool(mgr, 'cad_save_or_export', { sessionId: 'img', format: 'dwg', returnInline: true });
    const back = (await parseDwg(Uint8Array.from(atob(String(dwg.data?.content)), (c) => c.charCodeAt(0)))).doc;
    expect(hasFrame(everything(back))).toBe(false);
  });

  it('the .f2d keeps the picture unchanged', () => {
    const doc = drawing('clipped');
    const img = doc.entities.find((e) => e.type === 'image')!;
    expect(deserializeProject(serializeProject(doc)).entities.find((e) => e.type === 'image')).toEqual(img);
  });

  // The cutting files were already clean (underlag-i-dxf-01); they still are, however the picture is placed.
  const dec = (b: Uint8Array) => new TextDecoder().decode(b);
  const CUT: Record<string, (doc: CadDocument) => boolean> = {
    'G-code of everything selected': (doc) => textHasFrame(exportDocumentToGcode(doc, doc.entities.map((e) => e.id), { cutDepth: 3 }).gcode),
    nesting: (doc) => extractNestableParts(doc).parts.length !== 1,
    'Laser Clean': (doc) => {
      const clean = cleanDocumentForLaser(doc, getDefaultLaserProfile());
      return hasFrame(clean.kept) || textHasFrame(writeLaserDxf(clean, getDefaultLaserProfile().output).text);
    },
    'Laser Clean, fills kept, R2000': (doc) => {
      const profile = getDefaultLaserProfile();
      const keep = { ...profile, rules: { ...profile.rules, hatch: false, titleblock: false, text: false, dimension: false } };
      const clean = cleanDocumentForLaser(doc, keep);
      return hasFrame(clean.kept) || textHasFrame(writeLaserDxf(clean, { ...profile.output, format: 'R2000' }).text);
    },
    'Laser Studio DXF': (doc) => textHasFrame(dec(writeAiLaserOutput(prepareAiForLaser(doc, getAiLaserPreset('auto')), 'cut', 'dxf-r2000').bytes)),
    'Split Parts': (doc) => {
      const profile = { ...createDefaultSplitProfile(), exportFormat: 'dxf' as const };
      const analysis = analyzeSplitParts(doc, profile);
      if (!analysis.parts.length) return true;
      return buildSplitPartsExportBatch(doc, analysis, profile, undefined, { skipZip: true }).artifacts.some((a) => textHasFrame(dec(a.serialized.bytes)));
    },
  };
  for (const [name, leaks] of Object.entries(CUT)) {
    for (const variant of ['plain', 'rotated', 'clipped', 'block', 'xref'] as Variant[]) {
      it(`${name} never holds the picture (${variant})`, () => {
        expect(leaks(drawing(variant))).toBe(false);
      });
    }
  }
});
