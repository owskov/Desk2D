import { describe, expect, it } from 'vitest';
import { parseDxf, writeDxf } from '@dxf/index';
import { deserializeProject, serializeProject } from './projectIO';
import {
  cubicPoint,
  DEFAULT_CURVE_TOLERANCE_MM,
  importPdfToCadDocument,
  PT_TO_MM,
  subdivideCubicAdaptive,
} from './pdfImporter';

const MM_TO_PT = 1 / PT_TO_MM;
const KAPPA = (4 * (Math.SQRT2 - 1)) / 3;
const ascii = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0));

function buildPdf(bodies: Array<string | { dict: string; stream: Uint8Array }>): Uint8Array {
  const chunks: Uint8Array[] = [ascii('%PDF-1.6\n')];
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

describe('PDF default layer visibility', () => {
  const content = '/OC /A BDC 72 36 m 216 36 l S EMC /OC /B BDC 36 90 m 324 90 l S EMC';
  async function drawing(config: string, page = content, second = 'Detail') {
    return importPdfToCadDocument(buildPdf([
      `<< /Type /Catalog /Pages 2 0 R /OCProperties << /OCGs [5 0 R 6 0 R] /D << ${config} >> >> >>`,
      '<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 360 216] >>',
      '<< /Type /Page /Parent 2 0 R /Resources << /Properties << /A 5 0 R /B 6 0 R >> /XObject << /F 7 0 R /G 8 0 R >> >> /Contents 4 0 R >>',
      { dict: '', stream: ascii(page) },
      '<< /Type /OCG /Name (Cut) >>',
      `<< /Type /OCG /Name (${second}) >>`,
      { dict: '/Subtype /Form /OC 5 0 R /BBox [0 0 72 72]', stream: ascii('-10 18 m 100 18 l S') },
      { dict: '/Subtype /Form /OC 6 0 R /BBox [0 0 72 72]', stream: ascii('0 27 m 72 27 l S') },
    ]));
  }

  const cut = ['Cut', 25.4, 12.7, 76.2, 12.7];
  const detail = ['Detail', 12.7, 31.75, 114.3, 31.75];
  it.each([
    ['/BaseState /OFF /ON [5 0 R]', [cut]],
    ['/BaseState /OFF /ON [6 0 R]', [detail]],
    ['/BaseState /OFF /ON [6 0 R 5 0 R]', [cut, detail]],
    ['/BaseState /OFF', []],
    ['/BaseState /ON /OFF [5 0 R]', [detail]],
    ['/OFF [6 0 R]', [cut]],
    ['', [cut, detail]],
  ] as const)('imports only painted lines for %s', async (config, expected) => {
    const { doc } = await drawing(config);
    expect(doc.entities.map(e => e.type === 'line'
      ? [e.layer, ...[e.p1.x, e.p1.y, e.p2.x, e.p2.y].map(n => +n.toFixed(6))]
      : e.type)).toEqual(expected);
    for (const layer of ['Cut', 'Detail']) {
      expect(doc.layers.find(l => l.name === layer)?.visible).toBe(expected.some(line => line[0] === layer));
    }
  });

  it('does not save a hidden line in either F2D or DXF', async () => {
    const { doc } = await drawing('/BaseState /OFF /ON [5 0 R]');
    const f2d = serializeProject(doc);
    const dxf = writeDxf(doc);
    expect(dxf.match(/^LINE\r?$/gm)).toHaveLength(1);
    for (const saved of [JSON.parse(f2d).document, deserializeProject(f2d), parseDxf(dxf)]) {
      expect(saved.entities).toMatchObject([{
        type: 'line', layer: 'Cut',
        p1: { x: expect.closeTo(25.4, 6), y: expect.closeTo(12.7, 6) },
        p2: { x: expect.closeTo(76.2, 6), y: expect.closeTo(12.7, 6) },
      }]);
    }
  });

  it('uses group identity even when a hidden group has the same name as a visible one', async () => {
    const { doc } = await drawing('/BaseState /OFF /ON [6 0 R]', content, 'Cut');
    expect(doc.entities).toMatchObject([{ layer: 'Cut', p1: { y: expect.closeTo(31.75) } }]);
    expect(doc.layers.find(l => l.name === 'Cut')?.visible).toBe(true);
  });

  it('honors hidden parents, direct Form groups, text and scope boundaries', async () => {
    const result = await drawing('/BaseState /OFF /ON [5 0 R]', [
      '/OC /B BDC /Artifact BMC /OC /A BDC /F Do 0 1 m 72 1 l S EMC EMC',
      '0 2 m 72 2 l S BT (Hidden) Tj ET EMC',
      '/F Do /G Do 0 9 m 72 9 l S',
    ].join(' '));
    expect(result.rawTexts).toEqual([]);
    expect(result.doc.entities).toMatchObject([
      { type: 'line', layer: 'Cut', p1: { x: expect.closeTo(0, 9) }, p2: { x: expect.closeTo(25.4, 9) } },
      { type: 'line', layer: 'PDF_Geometry', p1: { y: expect.closeTo(3.175) } },
    ]);
  });
});

describe('PDF optional content membership', () => {
  const marked = '/OC /Both BDC 36 90 m 324 90 l S EMC';
  async function drawing(policy: string, members: string, config: string, page = marked, retainHiddenLayers = false) {
    return importPdfToCadDocument(buildPdf([
      `<< /Type /Catalog /Pages 2 0 R /OCProperties << /OCGs [5 0 R 6 0 R] /D << ${config} >> >> >>`,
      '<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 360 216] >>',
      '<< /Type /Page /Parent 2 0 R /Resources << /Properties << /Both 7 0 R /A 5 0 R /B 6 0 R >> /XObject << /F 8 0 R >> >> /Contents 4 0 R >>',
      { dict: '', stream: ascii('72 36 m 216 36 l S ' + page) },
      '<< /Type /OCG /Name (Cut) >>',
      '<< /Type /OCG /Name (Guide) >>',
      `<< /Type /OCMD /OCGs ${members} ${policy ? '/P /' + policy : ''} >>`,
      { dict: '/Subtype /Form /OC 7 0 R /BBox [0 0 360 216]', stream: ascii('36 90 m 324 90 l S') },
    ]), 'layers.pdf', { retainHiddenLayers });
  }

  function check(doc: Awaited<ReturnType<typeof drawing>>['doc'], show: boolean) {
    const lines = doc.entities.map(e => e.type === 'line'
      ? [doc.layers.find(l => l.name === e.layer)?.visible, ...[e.p1.x, e.p1.y, e.p2.x, e.p2.y].map(n => +n.toFixed(6))]
      : e.type);
    const base = [true, 25.4, 12.7, 76.2, 12.7];
    expect(lines).toEqual(show ? [base, [true, 12.7, 31.75, 114.3, 31.75]] : [base]);
  }

  const mixed = '/BaseState /ON /OFF [6 0 R]';
  const reversed = '[6 0 R 5 0 R]';
  it('keeps the AnyOn path visible through F2D and DXF when the first member is off', async () => {
    const { doc } = await drawing('AnyOn', reversed, mixed);
    for (const saved of [doc, deserializeProject(serializeProject(doc)), parseDxf(writeDxf(doc))]) {
      check(saved, true);
      expect(saved.layers.find(l => l.name === 'Guide')?.visible).toBe(false);
    }
  });

  // Columns: neither on, only A on, only B on, both on.
  it.each([
    ['AnyOn',  [false, true, true, true]],
    ['',       [false, true, true, true]],
    ['AllOn',  [false, false, false, true]],
    ['AnyOff', [true, true, true, false]],
    ['AllOff', [true, false, false, false]],
  ] as const)('evaluates /P "%s" independently of member order', async (policy, expected) => {
    const configs = ['/BaseState /OFF', mixed, '/BaseState /OFF /ON [6 0 R]', ''];
    for (const [i, config] of configs.entries()) {
      for (const members of ['[5 0 R 6 0 R]', reversed]) {
        check((await drawing(policy, members, config)).doc, expected[i]);
      }
    }
  });

  it('applies the same rules to Forms and respects enclosing direct groups', async () => {
    check((await drawing('AnyOn', reversed, mixed, '/F Do')).doc, true);
    check((await drawing('AllOn', '[5 0 R 6 0 R]', mixed, '/F Do')).doc, false);
    check((await drawing('AnyOn', reversed, mixed, '/OC /B BDC /F Do EMC')).doc, false);
    const nested = await drawing('AnyOn', reversed, mixed, `/OC /A BDC ${marked} EMC`);
    check(nested.doc, true);
    expect(nested.doc.entities[1].layer).toBe('Cut');
  });

  it('handles a single group, absent members and cyclic non-group references', async () => {
    check((await drawing('AnyOff', '6 0 R', mixed)).doc, true);
    check((await drawing('AllOff', '5 0 R', mixed)).doc, false);
    check((await drawing('AnyOn', '[]', mixed)).doc, true);
    check((await drawing('AnyOn', '[7 0 R 99 0 R]', mixed)).doc, true);
  });

  it('retains hidden artwork on a hidden layer when requested', async () => {
    const { doc } = await drawing('AllOn', '[5 0 R 6 0 R]', mixed, marked, true);
    expect(doc.entities).toHaveLength(2);
    expect(doc.layers.find(l => l.name === doc.entities[1].layer)?.visible).toBe(false);
  });
});

describe('PDF layer name collisions and visibility expressions', () => {
  const ordinary = '72 36 m 216 36 l S';
  const shared = '/OC /M BDC 36 90 m 324 90 l S EMC';
  const direct = '/OC /B BDC 36 150 m 324 150 l S EMC';
  const any = '/OCGs [5 0 R 6 0 R] /P /AnyOn';
  async function drawing(names: string[], stream: string, rule = any, retainHiddenLayers = false, reverse = false) {
    const groups = names.map((_, i) => (i < 2 ? i + 5 : i + 7) + ' 0 R');
    const order = (reverse ? groups.reverse() : groups).join(' ');
    return (await importPdfToCadDocument(buildPdf([
      `<< /Type /Catalog /Pages 2 0 R /OCProperties << /OCGs [${order}] /D << /BaseState /OFF /ON [5 0 R] >> >> >>`,
      '<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 360 216] >>',
      '<< /Type /Page /Parent 2 0 R /Resources << /Properties << /M 7 0 R /A 5 0 R /B 6 0 R >> /XObject << /F 8 0 R >> >> /Contents 4 0 R >>',
      { dict: '', stream: ascii(stream) },
      `<< /Type /OCG /Name (${names[0]}) >>`,
      `<< /Type /OCG /Name (${names[1]}) >>`,
      `<< /Type /OCMD ${rule} >>`,
      { dict: '/Subtype /Form /OC 7 0 R /BBox [0 0 360 216]', stream: ascii('/OC /A BDC 36 90 m 324 90 l S EMC') },
      ...names.slice(2).map(name => `<< /Type /OCG /Name (${name}) >>`),
    ]), 'drawing.pdf', { retainHiddenLayers })).doc;
  }

  function visibility(doc: Awaited<ReturnType<typeof drawing>>) {
    return doc.entities.map(e => doc.layers.find(l => l.name === e.layer)?.visible);
  }

  it.each(['PDF_Geometry', 'PDF/Geometry', 'pdf_geometry'])('keeps visible paths separate from disabled %s and its suffixes', async name => {
    for (const reverse of [false, true]) {
      const doc = await drawing(['Cut', name, 'PDF_Geometry_2', 'pdf_geometry_3'],
        `/OC /A BDC ${ordinary} EMC ${shared} ${direct}`, any, false, reverse);
      for (const d of [doc, deserializeProject(serializeProject(doc)), parseDxf(writeDxf(doc))]) {
        expect(d.entities.map(e => e.layer)).toEqual(['Cut', 'PDF_Geometry_4']);
        expect(visibility(d)).toEqual([true, true]);
        expect(d.layers.find(l => l.name.toUpperCase() === 'PDF_GEOMETRY')?.visible).toBe(false);
      }
    }
  });

  it('separates text and plain geometry from disabled direct layers', async () => {
    const doc = await drawing(['Cut', 'PDF_Text', 'PDF_Geometry'], ordinary + ' BT /F1 12 Tf 72 72 Td (Hi) Tj ET');
    expect(doc.entities.map(e => e.type)).toEqual(['line', 'text']);
    expect(visibility(doc)).toEqual([true, true]);
  });

  it.each([['Cut/A', 'Cut:A'], ['Cut', 'cut'], ['Cut', '0'], ['Cut', 'DIMENSIONS']])(
    'keeps retained direct groups %s and %s independent', async (a, b) => {
      const doc = await drawing([a, b], `/OC /A BDC ${ordinary} EMC ${direct}`, any, true, true);
      for (const d of [doc, deserializeProject(serializeProject(doc)), parseDxf(writeDxf(doc))]) {
        expect(visibility(d)).toEqual([true, false]);
        expect(new Set(d.layers.map(l => l.name.toUpperCase())).size).toBe(d.layers.length);
      }
    });

  it('keeps hidden parents hidden through inner layers and Forms even with a reserved name', async () => {
    const doc = await drawing(['PDF/Hidden', 'pdf_hidden_2', 'PDF_Hidden_3'],
      `/OC /M BDC /OC /A BDC ${ordinary} EMC EMC /F Do ${shared} /OC /A BDC ${ordinary} EMC`,
      '/OCGs [6 0 R]', true);
    expect(visibility(doc)).toEqual([false, false, false, true]);
    expect(doc.entities[2].layer).toBe('PDF_Hidden_4');
  });

  it('rejects invalid visibility expressions instead of painting a potentially hidden path', async () => {
    await expect(drawing(['Cut', 'Guide'], shared, any + ' /VE [/Not 5 0 R 6 0 R]')).rejects.toThrow(/visibility expression/);
    await expect(drawing(['Cut', 'Guide'], shared, any + ' /VE 7 0 R')).rejects.toThrow(/visibility expression/);
    const deep = '[/Not '.repeat(65) + '5 0 R' + ']'.repeat(65);
    await expect(drawing(['Cut', 'Guide'], shared, any + ' /VE ' + deep)).rejects.toThrow(/visibility expression/);
  });

  it('reserves original suffixes and keeps truncated names distinct in DXF', async () => {
    const long = 'X'.repeat(128);
    const reserved = long.slice(2) + '_2';
    const doc = await drawing([long + 'A', long + 'B', reserved], `/OC /A BDC ${ordinary} EMC ${direct}`, any, true);
    expect(doc.entities.map(e => e.layer)).toEqual([long, long.slice(2) + '_3']);
    expect(doc.layers.find(l => l.name === reserved)?.visible).toBe(false);
    expect(visibility(parseDxf(writeDxf(doc)))).toEqual([true, false]);
  });

  it.each([
    [any + ' /VE [/And 5 0 R 6 0 R]', false],
    ['/OCGs [6 0 R 5 0 R] /P /AllOn /VE [/Or 5 0 R 6 0 R]', true],
    ['/VE [/Not 5 0 R]', false],
    ['/OCGs 6 0 R /VE [/And 5 0 R [/Not 6 0 R]]', true],
  ] as const)('uses the visibility expression before the fallback policy for %s', async (rule, show) => {
    const doc = await drawing(['Cut', 'Guide'], `${ordinary} ${shared} /F Do`, rule);
    expect(visibility(doc)).toEqual(show ? [true, true, true] : [true]);
  });
});

describe('PDF Form XObject bounds', () => {
  const across = '-36 36 m 108 36 l S';
  const shifted = '1 0 0 1 72 54';
  const points = (mm: number) => Number((mm / PT_TO_MM).toFixed(7));

  async function form(matrix: string, content = across, page = '/F Do', box = '0 0 72 72') {
    const pdf = buildPdf([
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 360 180] >>',
      '<< /Type /Page /Parent 2 0 R /Resources << /XObject << /F 5 0 R >> >> /Contents 4 0 R >>',
      { dict: '', stream: ascii(page) },
      {
        dict: `/Subtype /Form /BBox [${box}] /Matrix [${matrix}] /Resources << /XObject << /Inner 6 0 R >> >>`,
        stream: ascii(content),
      },
      { dict: '/Subtype /Form /BBox [0 0 72 72] /Matrix [1 0 0 1 18 0]', stream: ascii(across) },
    ]);
    return (await importPdfToCadDocument(pdf)).doc.entities;
  }

  async function lines(...args: Parameters<typeof form>) {
    return (await form(...args)).map(e => {
      if (e.type !== 'line') throw new Error(`Unexpected ${e.type}`);
      return [e.p1.x, e.p1.y, e.p2.x, e.p2.y].map(points);
    });
  }

  it('clips a crossing stroke and drops only the hidden stroke', async () => {
    expect(await lines(shifted, across + ' 90 18 m 126 18 l S 18 18 m 54 18 l S'))
      .toEqual([[72, 90, 144, 90], [90, 72, 126, 72]]);
  });

  it.each([
    ['0 1 -1 0 144 54', [108, 54, 108, 126]],
    ['1 0 0.5 1 72 54', [90, 90, 162, 90]],
    ['-1 0 0 1 144 54', [144, 90, 72, 90]],
    ['0.8 0.6 -0.6 0.8 144 36', [122.4, 64.8, 180, 108]],
  ] as const)('uses the transformed quadrilateral for %s', async (matrix, expected) => {
    expect(await lines(matrix)).toEqual([expected]);
  });

  it('intersects both nested frames and the caller mask', async () => {
    expect(await lines('2 0 0 1 72 54', '/Inner Do', '90 0 144 180 re W n /F Do'))
      .toEqual([[108, 90, 216, 90]]);
  });

  it('splits the stroke at a hole in the inherited clip', async () => {
    expect(await lines(shifted, across, '36 18 180 144 re 90 72 36 36 re W* n /F Do'))
      .toEqual([[72, 90, 90, 90], [126, 90, 144, 90]]);
  });

  it('clips a solid fill without stroking the frame', async () => {
    const entities = await form(shifted, '-36 18 144 36 re f');
    expect(entities).toHaveLength(1);
    const [fill] = entities;
    if (fill.type !== 'hatch') throw new Error(`Unexpected ${fill.type}`);
    expect(fill.loops).toHaveLength(1);
    expect(fill.loops[0].map(p => [points(p.x), points(p.y)]).sort())
      .toEqual([[72, 72], [144, 72], [144, 108], [72, 108]].sort());
  });

  it('retains a visible cubic touching the frame as a native curve', async () => {
    expect(await form(shifted, '0 36 m 18 0 54 72 72 36 c S')).toMatchObject([{ type: 'spline' }]);
  });

  it('keeps the form clip fixed across cm, restores it on Q and leaves the caller unchanged', async () => {
    const content = 'q 0 0 36 72 re W n ' + across + ' Q 1 0 0 1 12 18 cm ' + across;
    expect(await lines('1 0 0 1 0 0', content, 'q 1 0 0 1 72 54 cm /F Do Q 36 36 m 324 36 l S'))
      .toEqual([[72, 90, 108, 90], [72, 108, 144, 108], [36, 36, 324, 36]]);
  });

  it('preserves strokes on either edge, even when both endpoints are outside', async () => {
    expect(await lines(shifted, '-36 0 m 108 0 l S -36 72 m 108 72 l S'))
      .toEqual([[72, 54, 144, 54], [72, 126, 144, 126]]);
  });

  it('keeps a short visible span of a very long line', async () => {
    expect(await lines(shifted, '-50000000 36 m 50000000 36 l S')).toEqual([[72, 90, 144, 90]]);
  });

  it('keeps disjoint and zero-area frames empty and accepts reversed corners', async () => {
    const page = 'q 150 0 54 180 re W n /F Do Q 36 36 m 324 36 l S';
    expect(await lines(shifted, across, page)).toEqual([[36, 36, 324, 36]]);
    expect(await lines(shifted, across, '/F Do 36 36 m 324 36 l S', '0 0 0 72')).toEqual([[36, 36, 324, 36]]);
    expect(await lines(shifted, across, '/F Do', '72 72 0 0')).toEqual([[72, 90, 144, 90]]);
  });
});

function pointToSegmentDist(p: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-12) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

describe('pdfImporter — laser-grade curve fidelity, OCG layers & clean geometry', () => {
  it('subdivides non-circular cubic curves adaptively to <= 0.05 mm max chord error', () => {
    const p0 = { x: 0, y: 0 };
    const p1 = { x: 40, y: 120 };
    const p2 = { x: 120, y: -80 };
    const p3 = { x: 160, y: 40 };

    const pts = [p0, ...subdivideCubicAdaptive(p0, p1, p2, p3, DEFAULT_CURVE_TOLERANCE_MM)];
    expect(pts.length).toBeGreaterThan(12);
    expect(pts.length).toBeLessThanOrEqual(129);

    // Measure worst-case distance from 500 analytical curve points to the adaptive polyline
    let maxErr = 0;
    for (let i = 0; i <= 500; i++) {
      const exact = cubicPoint(p0, p1, p2, p3, i / 500);
      let best = Infinity;
      for (let j = 0; j + 1 < pts.length; j++) {
        const d = pointToSegmentDist(exact, pts[j], pts[j + 1]);
        if (d < best) best = d;
      }
      if (best > maxErr) maxErr = best;
    }
    expect(maxErr).toBeLessThanOrEqual(0.05);
  });

  it('rejects non-circular ellipses from circle recognition so elliptical shapes stay exact splines', async () => {
    // 2:1 ellipse (rx = 40 mm, ry = 20 mm) built from 4 cubics
    const cx = 60 * MM_TO_PT;
    const cy = 40 * MM_TO_PT;
    const rx = 40 * MM_TO_PT;
    const ry = 20 * MM_TO_PT;
    const kx = rx * KAPPA;
    const ky = ry * KAPPA;
    const f = (n: number) => n.toFixed(4);
    const stream = [
      '0 0 0 RG',
      `${f(cx + rx)} ${f(cy)} m`,
      `${f(cx + rx)} ${f(cy + ky)} ${f(cx + kx)} ${f(cy + ry)} ${f(cx)} ${f(cy + ry)} c`,
      `${f(cx - kx)} ${f(cy + ry)} ${f(cx - rx)} ${f(cy + ky)} ${f(cx - rx)} ${f(cy)} c`,
      `${f(cx - rx)} ${f(cy - ky)} ${f(cx - kx)} ${f(cy - ry)} ${f(cx)} ${f(cy - ry)} c`,
      `${f(cx + kx)} ${f(cy - ry)} ${f(cx + rx)} ${f(cy - ky)} ${f(cx + rx)} ${f(cy)} c`,
      'h S',
    ].join('\n');

    const pdf = buildPdf([
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 400 300] >>',
      '<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>',
      { dict: '', stream: ascii(stream) },
    ]);

    const res = await importPdfToCadDocument(pdf, 'ellipse.pdf');
    expect(res.doc.entities).toHaveLength(1);
    expect(res.doc.entities[0].type).toBe('spline');
    expect(res.doc.entities[0].layer).toBe('PDF_Geometry');
  });

  it('preserves PDF OCG layers and respects /CropBox + Form XObject /OC inheritance', async () => {
    // CropBox shifts origin by (+72, +72) pt = (+25.4, +25.4) mm
    const pageStream = [
      '/OC /L0 BDC',
      '1 0 0 RG 72 72 m 144 72 l S',
      'EMC',
      '/Fm0 Do',
    ].join('\n');
    const formStream = '0 0 1 RG 72 100 m 144 100 l S';

    const pdf = buildPdf([
      '<< /Type /Catalog /Pages 2 0 R /OCProperties << /OCGs [6 0 R 7 0 R] >> >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 600 600] /CropBox [72 72 372 372] >>',
      '<< /Type /Page /Parent 2 0 R /Resources << /Properties << /L0 6 0 R >> /XObject << /Fm0 5 0 R >> >> /Contents 4 0 R >>',
      { dict: '', stream: ascii(pageStream) },
      { dict: '/Type /XObject /Subtype /Form /BBox [0 0 300 300] /OC 7 0 R', stream: ascii(formStream) },
      '<< /Type /OCG /Name (Perimeter) >>',
      '<< /Type /OCG /Name (Score) >>',
    ]);

    const res = await importPdfToCadDocument(pdf, 'layers.pdf');
    expect(res.layers).toEqual(expect.arrayContaining(['Perimeter', 'Score']));
    const perim = res.doc.entities.find((e) => e.layer === 'Perimeter');
    const score = res.doc.entities.find((e) => e.layer === 'Score');
    expect(perim?.type).toBe('line');
    expect(score?.type).toBe('line');
    if (perim?.type === 'line') {
      // (72, 72) pt normalized against CropBox (72, 72) => (0, 0) mm; length 72 pt = 25.4 mm
      expect(perim.p1.x).toBeCloseTo(0, 3);
      expect(perim.p1.y).toBeCloseTo(0, 3);
      expect(perim.p2.x).toBeCloseTo(25.4, 3);
    }
  });
});

describe('pdfImporter — a PDF written by Desk2D comes back with its text in every script (gns-pdf-plot-01)', () => {
  const plotted = async (text: string) => {
    const { createBlankDocument } = await import('@core/index');
    const { exportDocumentToPdf } = await import('./pdfExporter');
    const doc = createBlankDocument('Scripts', 'mm');
    doc.entities = [
      { id: 'bar', type: 'line', layer: '0', color: '#ffffff', linetype: 'BYLAYER', lineweight: 0.5, ltscale: 1, p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } },
      { id: 't', type: 'text', layer: '0', color: '#ffffff', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, position: { x: 0, y: 10 }, text, height: 5, rotation: 0, align: 'left' },
    ] as typeof doc.entities;
    const layout = { ...doc.layouts[1], viewports: [], showTitleBlock: false, paperSize: 'A4' as const, orientation: 'landscape' as const, scale: 1 };
    return (await importPdfToCadDocument(exportDocumentToPdf(doc, layout), 'scripts.pdf')).doc;
  };

  it.each([
    ['Cyrillic', 'Привет мир'],
    ['Arabic', 'مرحبا'],
    ['Hebrew', 'שלום'],
    ['Devanagari', 'नमस्ते'],
    ['Thai', 'สวัสดี'],
  ])('%s drawn as strokes returns as one text, without the strokes as loose lines', async (_name, value) => {
    const doc = await plotted(value);
    const texts = doc.entities.filter((e) => e.type === 'text').map((e) => (e as { text: string }).text);
    expect(texts).toEqual([value]);
    const lines = doc.entities.filter((e) => e.type === 'line') as Array<{ p1: { x: number; y: number }; p2: { x: number; y: number } }>;
    expect(lines.map((l) => Math.round(Math.hypot(l.p2.x - l.p1.x, l.p2.y - l.p1.y) * 1000) / 1000)).toEqual([100]);
    const text = doc.entities.find((e) => e.type === 'text') as { height: number; widthFactor?: number };
    expect(text.height).toBeCloseTo(5, 2);
    expect(text.widthFactor).toBeUndefined();
  });

  it('Greek in the Symbol font returns as Greek, not as Latin letters', async () => {
    const doc = await plotted('Ωμέγα');
    expect(doc.entities.filter((e) => e.type === 'text').map((e) => (e as { text: string }).text).join('')).toBe('Ωμέγα');
    // The tonos Desk2D drew over the ε is part of the letter, not a loose line.
    expect(doc.entities.filter((e) => e.type === 'line').length).toBe(1);
  });

  it('Chinese in a predefined Unicode CMap (the PDF written without the embedded font) returns as Chinese', async () => {
    const doc = await plotted('中文测试');
    expect(doc.entities.filter((e) => e.type === 'text').map((e) => (e as { text: string }).text)).toEqual(['中文测试']);
  });
});

describe('pdfImporter — /ActualText never drops real geometry (gns-pdf-plot-02)', () => {
  // A one-page PDF with Helvetica as /F1. `content` is the page's content stream.
  const page = (content: string) =>
    buildPdf([
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 400 300] >>',
      '<< /Type /Page /Parent 2 0 R /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
      { dict: '', stream: ascii(content) },
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    ]);
  const utf16 = (text: string) => '<FEFF' + Array.from(text, (c) => c.charCodeAt(0).toString(16).padStart(4, '0').toUpperCase()).join('') + '>';
  const imported = async (content: string) => (await importPdfToCadDocument(page(content), 'span.pdf')).doc;
  const texts = (doc: Awaited<ReturnType<typeof imported>>) => doc.entities.filter((e) => e.type === 'text').map((e) => (e as { text: string }).text);
  const shapes = (doc: Awaited<ReturnType<typeof imported>>) => doc.entities.filter((e) => e.type !== 'text');
  const logo = `/Span << /ActualText ${utf16('Company logo')} >> BDC`;
  const rect = '0 0 0 RG 1 w 50 50 100 50 re S';
  const word = 'BT /F1 12 Tf 60 70 Td (ACME) Tj ET';

  it.each([
    ['after', `${logo} ${word} ${rect} EMC`],
    ['before', `${logo} ${rect} ${word} EMC`],
  ])('visible text with a rectangle drawn %s it in one span: the text keeps its own letters and the rectangle stays', async (_order, content) => {
    const doc = await imported(content);
    expect(texts(doc)).toEqual(['ACME']);
    expect(shapes(doc).length).toBeGreaterThan(0);
  });

  it('a soft hyphen in /ActualText keeps the word\'s hyphen, for visible and for invisible text', async () => {
    const hyphenated = `/Span << /ActualText ${utf16('Ord\u00AD')} >> BDC`;
    expect(texts(await imported(`${hyphenated} BT /F1 12 Tf 60 70 Td (Ord-) Tj ET EMC`))).toEqual(['Ord-']);
    expect(texts(await imported(`${hyphenated} BT /F1 12 Tf 3 Tr 60 70 Td (aaaa) Tj ET EMC`))).toEqual(['Ord-']);
  });

  it('letters drawn before the invisible text of their span are dropped; a line outside the span stays', async () => {
    const doc = await imported(
      `0 0 0 RG 1 w 10 10 m 110 10 l S /Span << /ActualText ${utf16('Привет')} >> BDC 60 70 m 64 80 l S 66 70 m 70 80 l S BT /F1 12 Tf 3 Tr 60 70 Td (aaaa) Tj ET EMC`,
    );
    expect(texts(doc)).toEqual(['Привет']);
    expect(shapes(doc).length).toBe(1);
  });
});
