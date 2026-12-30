import { describe, expect, it } from 'vitest';
import {
  CadDocument,
  createBlankDocument,
  createMechanicalFlangeSample,
  LayoutConfig,
  makeBaseProps,
} from '@core/index';
import { exportMultiLayoutPdf, resolveCtbStyle } from './multiPagePdf';
import { exportDocumentToPdf } from './pdfExporter';
import { importPdfToCadDocument } from './pdfImporter';
import { deserializeTemplate, serializeTemplate } from './templateIO';
import { crc32, createETransmitPackage, createZipArchive } from './zipPackager';

const latin1 = (bytes: Uint8Array) => Array.from(bytes, (b) => String.fromCharCode(b)).join('');
const ascii = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0));

/** Assemble a minimal PDF from object bodies; object N is bodies[N - 1] */
function buildPdf(bodies: Array<string | { dict: string; stream: Uint8Array }>): Uint8Array {
  const chunks: Uint8Array[] = [ascii('%PDF-1.4\n')];
  bodies.forEach((body, i) => {
    if (typeof body === 'string') {
      chunks.push(ascii(`${i + 1} 0 obj\n${body}\nendobj\n`));
    } else {
      chunks.push(ascii(`${i + 1} 0 obj\n<< ${body.dict} /Length ${body.stream.length} >>\nstream\n`));
      chunks.push(body.stream, ascii('\nendstream\nendobj\n'));
    }
  });
  chunks.push(ascii('trailer\n<< /Root 1 0 R >>\n%%EOF\n'));
  const out = new Uint8Array(chunks.reduce((a, c) => a + c.length, 0));
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.length;
  }
  return out;
}

async function deflate(text: string): Promise<Uint8Array> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Read entry names and payloads back through the central directory */
function readZip(zip: Uint8Array): Map<string, Uint8Array> {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const eocd = zip.length - 22;
  expect(view.getUint32(eocd, true)).toBe(0x06054b50);
  const count = view.getUint16(eocd + 10, true);
  let p = view.getUint32(eocd + 16, true);
  const out = new Map<string, Uint8Array>();
  for (let i = 0; i < count; i++) {
    expect(view.getUint32(p, true)).toBe(0x02014b50);
    const crc = view.getUint32(p + 16, true);
    const size = view.getUint32(p + 24, true);
    const nameLen = view.getUint16(p + 28, true);
    const local = view.getUint32(p + 42, true);
    const name = new TextDecoder().decode(zip.subarray(p + 46, p + 46 + nameLen));
    expect(view.getUint32(local, true)).toBe(0x04034b50);
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const data = zip.subarray(start, start + size);
    expect(crc32(data)).toBe(crc);
    out.set(name, data);
    p += 46 + nameLen;
  }
  return out;
}

describe('PDFIMPORT', () => {
  it('reads ASCII85 zero groups, short tails and mixed-case ASCIIHex without changing the lines', async () => {
    const pdf = buildPdf([
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 612 792] >>',
      '<< /Type /Page /Parent 2 0 R /Contents [4 0 R 5 0 R] >>',
      { dict: '/Filter /ASCII85Decode', stream: ascii("z0d&1nD'1SV1*CBU;[N~>") },
      { dict: '/Filter /ASCIIHexDecode', stream: ascii('31 20 31 20 6D 20 32 20 32 20 6c 20 53 0a 0>') },
    ]);
    const { doc } = await importPdfToCadDocument(pdf);
    expect(doc.entities).toHaveLength(2);
    expect(doc.entities[1]).toEqual({ ...doc.entities[0], id: doc.entities[1].id });
  });

  it('rejects a stream over the decompression budget instead of returning just the first stream', async () => {
    const pdf = buildPdf([
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 612 792] >>',
      '<< /Type /Page /Parent 2 0 R /Contents [4 0 R 5 0 R] >>',
      { dict: '', stream: ascii('1 1 m 2 2 l S') },
      { dict: '/Filter /FlateDecode', stream: await deflate(' '.repeat(16 * 1024 * 1024) + '1 2 m 2 3 l S') },
    ]);
    await expect(importPdfToCadDocument(pdf)).rejects.toThrow(/safety limit.*16 MiB/);
  });

  it('round-trips a Free2dCad vector PDF into editable geometry and text', async () => {
    const source = createMechanicalFlangeSample();
    const pdf = exportDocumentToPdf(source, source.layouts[0]);
    const result = await importPdfToCadDocument(pdf, 'flange.pdf');

    expect(result.pageCount).toBe(1);
    expect(result.doc.name).toBe('flange');
    expect(result.vectorCount).toBeGreaterThan(20);
    expect(result.vectorCount + result.textCount).toBe(result.doc.entities.length);
    expect(result.textCount).toBeGreaterThan(5);

    const texts = result.doc.entities.flatMap((e) => (e.type === 'text' ? [e.text] : []));
    expect(texts).toContain('FRONT VIEW');
    expect(texts).toContain('SECTION A-A');
  });

  it('applies the CTM stack, colors, curves and string escapes from FlateDecode streams', async () => {
    const content = [
      'q 2 0 0 2 72 72 cm 1 0 0 RG 0 0 m 36 0 l S Q',
      '0 0 1 RG 0 0 72 36 re S',
      '10 10 m 20 40 40 40 50 10 c S',
      'BT /F1 12 Tf 1 0 0 1 100 100 Tm (A\\(1\\) \\\\ \\101) Tj 0 -20 Td [(Hel) 20 (lo) -300 (CAD)] TJ ET',
    ].join('\n');
    const pdf = buildPdf([
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 612 792] >>',
      '<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
      { dict: '/Filter /FlateDecode', stream: await deflate(content) },
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ]);

    const { doc, vectorCount, textCount } = await importPdfToCadDocument(pdf);
    expect(vectorCount).toBe(3);
    expect(textCount).toBe(2);

    const line = doc.entities.find((e) => e.type === 'line');
    if (line?.type !== 'line') throw new Error('expected a line');
    expect(line.color).toBe('#ff0000');
    // (72,72) pt = 25.4 mm; 36 pt scaled by 2 = 25.4 mm long
    expect(line.p1.x).toBeCloseTo(25.4, 3);
    expect(line.p1.y).toBeCloseTo(25.4, 3);
    expect(line.p2.x).toBeCloseTo(50.8, 3);

    const rect = doc.entities.find((e) => e.type === 'polyline');
    if (rect?.type !== 'polyline') throw new Error('expected a polyline');
    expect(rect.closed).toBe(true);
    expect(rect.vertices).toHaveLength(4);
    expect(rect.color).toBe('#0000ff');
    // Q restored the identity CTM
    expect(rect.vertices[2].x).toBeCloseTo(25.4, 3);

    expect(doc.entities.some((e) => e.type === 'spline')).toBe(true);
    const texts = doc.entities.flatMap((e) => (e.type === 'text' ? [e.text] : []));
    expect(texts).toEqual(['A(1) \\ A', 'Hello CAD']);
  });

  it('rejects data that is not a PDF', async () => {
    await expect(importPdfToCadDocument(ascii('hello'))).rejects.toThrow(/Not a PDF/);
  });
});

function publishDocument(): { doc: CadDocument; layouts: LayoutConfig[] } {
  const doc = createMechanicalFlangeSample();
  doc.layers.push({ name: 'SECRET', color: '#ff00ff', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true });
  const base = { ...makeBaseProps(doc), layer: 'SECRET' };
  doc.entities.push({ ...base, id: 'secret', type: 'text', position: { x: 0, y: 0 }, text: 'SECRETLABEL', height: 8, rotation: 0, align: 'left' });

  const viewport = { camera: { x: 0, y: 0, zoom: 1 }, locked: false };
  const mview: LayoutConfig = {
    ...doc.layouts[1],
    id: 'mview',
    monochrome: false,
    viewports: [
      { ...viewport, id: 'v1', x: 15, y: 40, width: 100, height: 140, scale: 2, frozenLayers: ['secret', 'DIMENSIONS'] },
      {
        ...viewport,
        id: 'v2',
        x: 130,
        y: 40,
        width: 150,
        height: 140,
        scale: 0,
        frozenLayers: ['SECRET'],
        clipPolygon: [{ x: 130, y: 40 }, { x: 280, y: 40 }, { x: 205, y: 180 }],
      },
    ],
    paperEntities: [
      { ...makeBaseProps(doc), id: 'note', type: 'text', position: { x: 20, y: 190 }, text: 'PAPERNOTE', height: 5, rotation: 0, align: 'left' },
    ],
  };
  return { doc, layouts: [doc.layouts[0], mview] };
}

describe('PUBLISH', () => {
  it('writes one page per layout with clipped MVIEW viewports and paper space entities', () => {
    const { doc, layouts } = publishDocument();
    doc.layouts = layouts;
    const bytes = exportMultiLayoutPdf(doc);
    const pdf = latin1(bytes);

    expect(pdf.startsWith('%PDF-1.4')).toBe(true);
    expect(pdf).toContain('/Count 2');
    expect(pdf.trimEnd().endsWith('%%EOF')).toBe(true);
    expect(pdf).toContain('PAPERNOTE');

    // xref offsets must be byte accurate
    const xrefStart = Number(/startxref\n(\d+)/.exec(pdf)![1]);
    expect(pdf.slice(xrefStart, xrefStart + 4)).toBe('xref');
    [...pdf.slice(xrefStart).matchAll(/^(\d{10}) 00000 n /gm)].forEach((m, i) => {
      expect(pdf.slice(Number(m[1])).startsWith(`${i + 1} 0 obj`)).toBe(true);
    });

    // SECRET is visible on the plain layout but frozen in both viewports
    const streams = [...pdf.matchAll(/stream\n([\s\S]*?)endstream/g)].map((m) => m[1]);
    expect(streams).toHaveLength(2);
    expect(streams[0]).toContain('SECRETLABEL');
    expect(streams[1]).not.toContain('SECRETLABEL');
    expect(streams[1].match(/ re W n/g)).toHaveLength(2);
  });

  it('honors the layout id selection and rejects unknown ids', () => {
    const { doc, layouts } = publishDocument();
    doc.layouts = layouts;
    expect(latin1(exportMultiLayoutPdf(doc, ['mview']))).toContain('/Count 1');
    expect(() => exportMultiLayoutPdf(doc, ['nope'])).toThrow(/unknown layout/);
  });

  it('produces pages that PDFIMPORT can read back', async () => {
    const { doc, layouts } = publishDocument();
    doc.layouts = layouts;
    const result = await importPdfToCadDocument(exportMultiLayoutPdf(doc));
    expect(result.pageCount).toBe(2);
    expect(result.vectorCount).toBeGreaterThan(40);
    expect(result.doc.entities.some((e) => e.type === 'text' && e.text === 'PAPERNOTE')).toBe(true);
  });

  it('maps pens through a .ctb plot style table', () => {
    const table = [
      { sourceColor: '#FF0000', outputColor: '#000000', lineweightMm: 0.7, screening: 100 },
      { sourceColor: '#0000ff', outputColor: 'OBJECT', lineweightMm: -1, screening: 50 },
    ];
    expect(resolveCtbStyle('#ff0000', 0.25, table)).toEqual({ color: '#000000', lineweight: 0.7 });
    expect(resolveCtbStyle('#0000ff', 0.25, table)).toEqual({ color: '#8080ff', lineweight: 0.25 });
    expect(resolveCtbStyle('#22c55e', 0.35, table)).toEqual({ color: '#22c55e', lineweight: 0.35 });
    expect(resolveCtbStyle('#22c55e', 0.35, table, true).color).toBe('#000000');
    expect(resolveCtbStyle('#ffffff', 0.25).color).toBe('#111827');
  });
});

describe('ETRANSMIT', () => {
  it('uses the standard IEEE CRC-32', () => {
    expect(crc32(ascii('123456789'))).toBe(0xcbf43926);
  });

  it('sanitizes and de-duplicates entry names', () => {
    const zip = createZipArchive([
      { name: '../a.txt', data: '1' },
      { name: 'a.txt', data: '2' },
    ]);
    expect([...readZip(zip).keys()]).toEqual(['a.txt', 'a_2.txt']);
  });

  it('bundles DWG, DXF, project, manifest and embedded images', () => {
    const doc = createMechanicalFlangeSample();
    doc.entities.push({
      ...makeBaseProps(doc),
      id: 'img',
      type: 'image',
      position: { x: 0, y: 0 },
      width: 10,
      height: 10,
      rotation: 0,
      opacity: 1,
      dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
      name: 'logo.png',
    });
    const zip = createETransmitPackage(doc);
    expect(Array.from(zip.subarray(0, 4))).toEqual([0x50, 0x4b, 0x03, 0x04]);
    expect(Array.from(zip.subarray(zip.length - 22, zip.length - 18))).toEqual([0x50, 0x4b, 0x05, 0x06]);

    const entries = readZip(zip);
    const name = doc.name;
    expect([...entries.keys()]).toEqual([
      `${name}.dwg`,
      `${name}.dxf`,
      `${name}.f2d`,
      'images/logo.png',
      `${name}_manifest.txt`,
    ]);
    expect(latin1(entries.get(`${name}.dwg`)!.subarray(0, 6))).toBe('AC1015');
    expect(Array.from(entries.get('images/logo.png')!.subarray(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);
    const manifest = new TextDecoder().decode(entries.get(`${name}_manifest.txt`)!);
    expect(manifest).toContain('DIMENSIONS');
    expect(manifest).toContain('images/logo.png');
  });
});

describe('.dwt templates', () => {
  it('preserves standards and starts with no entities', () => {
    const doc = createMechanicalFlangeSample();
    doc.blocks.MARK = { name: 'MARK', basePoint: { x: 0, y: 0 }, entities: [] };
    doc.ctbTable = [{ sourceColor: '#ff0000', outputColor: '#000000', lineweightMm: 0.5, screening: 100 }];
    doc.ucs = { origin: { x: 5, y: 6 }, rotation: 0.5 };

    const restored = deserializeTemplate(serializeTemplate(doc, 'ISO A3'), 'NewPart');

    expect(restored.entities).toHaveLength(0);
    expect(restored.name).toBe('NewPart');
    expect(restored.id).not.toBe(doc.id);
    expect(restored.layers).toEqual(doc.layers);
    expect(restored.blocks).toEqual(doc.blocks);
    expect(restored.textStyles).toEqual(doc.textStyles);
    expect(restored.dimStyles).toEqual(doc.dimStyles);
    expect(restored.settings).toEqual(doc.settings);
    expect(restored.layouts).toEqual(doc.layouts);
    expect(restored.ctbTable).toEqual(doc.ctbTable);
    expect(restored.ucs).toEqual(doc.ucs);
    expect(doc.entities.length).toBeGreaterThan(0);
  });

  it('rejects files that are not templates', () => {
    expect(() => deserializeTemplate(JSON.stringify(createBlankDocument()))).toThrow(/template/);
  });
});
