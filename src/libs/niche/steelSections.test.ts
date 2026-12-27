import { describe, expect, it } from 'vitest';
import { buildBom, computeBlockLocalBounds, createBlankDocument, type BlockDefinition } from '@core/index';
import { bulgeToArc, polylineSignedArea, pt } from '@geom/index';
import { parseDxf, writeDxf } from '@dxf/index';
import { parseDwg } from '@dwg/index';
import { deserializeProject, serializeProject } from '@export/projectIO';
import { serializeDrawingDwg } from '@export/drawingDwg';
import { exportDocumentToPdf } from '@export/pdfExporter';
import { importPdfToCadDocument } from '@export/pdfImporter';
import { buildStandardPartBlock, insertStandardPartInDocument, searchParametricStandardParts } from './standardParts';
import { steelSizes, type SteelFamily } from './steelSections';

const metrics = (block: BlockDefinition) => {
  const { width, height } = computeBlockLocalBounds(block);
  const radii: number[] = [];
  let area = 0;
  for (const e of block.entities) {
    if (e.type === 'circle') {
      area += Math.PI * e.radius ** 2 * (radii.length ? -1 : 1);
      radii.push(e.radius);
      continue;
    }
    if (e.type !== 'polyline') throw new Error(e.type);
    expect(e.closed).toBe(true);
    area += polylineSignedArea(e.vertices);
    e.vertices.forEach((v, i, vs) => {
      const end = vs[(i + 1) % vs.length];
      expect(Math.hypot(end.x - v.x, end.y - v.y)).toBeGreaterThan(1e-6);
      if (v.bulge) radii.push(+bulgeToArc(v, end, v.bulge)!.radius.toFixed(5));
    });
  }
  return { width, height, area, radii };
};

// Nominal catalogue areas (cm², rounded to one decimal) in designation order.
// The UPN tables round some toe radii and areas independently.
const reference = {
  HEA: [21.2, 25.3, 31.4, 38.8, 45.3, 53.8, 64.3, 76.8, 86.8, 97.3, 112.5, 124.4, 133.5, 142.8, 159],
  HEB: [26, 34, 43, 54.3, 65.3, 78.1, 91, 106, 118.4, 131.4, 149.1, 161.3, 170.9, 180.6, 197.8],
  IPE: [7.6, 10.3, 13.2, 16.4, 20.1, 23.9, 28.5, 33.4, 39.1, 45.9, 53.8, 62.6, 72.7, 84.5],
  UPN: [7.1, 9, 11, 13.5, 17, 20.4, 24, 28, 32.2, 37.4, 42.3, 48.3, 53.3, 58.8, 75.8, 77.3, 80.4, 91.5],
};

const dimensions = {
  HEA: [
    [96, 100, 5, 8, 12], [114, 120, 5, 8, 12], [133, 140, 5.5, 8.5, 12],
    [152, 160, 6, 9, 15], [171, 180, 6, 9.5, 15], [190, 200, 6.5, 10, 18],
    [210, 220, 7, 11, 18], [230, 240, 7.5, 12, 21], [250, 260, 7.5, 12.5, 24],
    [270, 280, 8, 13, 24], [290, 300, 8.5, 14, 27], [310, 300, 9, 15.5, 27],
    [330, 300, 9.5, 16.5, 27], [350, 300, 10, 17.5, 27], [390, 300, 11, 19, 27],
  ],
  HEB: [
    [100, 100, 6, 10, 12], [120, 120, 6.5, 11, 12], [140, 140, 7, 12, 12],
    [160, 160, 8, 13, 15], [180, 180, 8.5, 14, 15], [200, 200, 9, 15, 18],
    [220, 220, 9.5, 16, 18], [240, 240, 10, 17, 21], [260, 260, 10, 17.5, 24],
    [280, 280, 10.5, 18, 24], [300, 300, 11, 19, 27], [320, 300, 11.5, 20.5, 27],
    [340, 300, 12, 21.5, 27], [360, 300, 12.5, 22.5, 27], [400, 300, 13.5, 24, 27],
  ],
  IPE: [
    [80, 46, 3.8, 5.2, 5], [100, 55, 4.1, 5.7, 7], [120, 64, 4.4, 6.3, 7],
    [140, 73, 4.7, 6.9, 7], [160, 82, 5, 7.4, 9], [180, 91, 5.3, 8, 9],
    [200, 100, 5.6, 8.5, 12], [220, 110, 5.9, 9.2, 12], [240, 120, 6.2, 9.8, 15],
    [270, 135, 6.6, 10.2, 15], [300, 150, 7.1, 10.7, 15], [330, 160, 7.5, 11.5, 18],
    [360, 170, 8, 12.7, 18], [400, 180, 8.6, 13.5, 21],
  ],
  UPN: [
    [50, 38, 5, 7, 3.5, 7], [65, 42, 5.5, 7.5, 4, 7.5], [80, 45, 6, 8, 4, 8],
    [100, 50, 6, 8.5, 4.5, 8.5], [120, 55, 7, 9, 4.5, 9], [140, 60, 7, 10, 5, 10],
    [160, 65, 7.5, 10.5, 5.5, 10.5], [180, 70, 8, 11, 5.5, 11], [200, 75, 8.5, 11.5, 6, 11.5],
    [220, 80, 9, 12.5, 6.5, 12.5], [240, 85, 9.5, 13, 6.5, 13], [260, 90, 10, 14, 7, 14],
    [280, 95, 10, 15, 7.5, 15], [300, 100, 10, 16, 8, 16], [320, 100, 14, 17.5, 8.8, 17.5],
    [350, 100, 14, 16, 8, 16], [380, 102, 13.5, 16, 8, 16], [400, 110, 14, 18, 9, 18],
  ],
};

describe('Steel sections in STDPART', () => {
  it.each([['160', '5.5 mm · 8%'], ['320', '8.8 mm · 5%']])('keeps the UPN %s slope separate from lengths in the preview and F2D', (steelSize, suffix) => {
    const { doc, blockName } = insertStandardPartInDocument(createBlankDocument('Channel', 'mm'), { kind: 'UPN', steelSize });
    const saved = deserializeProject(serializeProject(doc));
    for (const drawing of [doc, saved]) {
      expect(drawing.blocks[blockName].description).toContain('r₂=' + suffix);
    }
  });

  it.each(['HEA', 'HEB', 'IPE', 'UPN'] as const)('measures all %s sections across the web, flange and fillets', kind => {
    const sizes = steelSizes(kind);
    expect(sizes).toHaveLength(reference[kind].length);
    sizes.forEach((steelSize, i) => {
      const block = buildStandardPartBlock({ kind, steelSize });
      const { width, height, area, radii } = metrics(block);
      // UPN 280 has 53.42 cm² from the nominal faces and circular arcs, 53.3 in the table.
      const published = reference[kind][i];
      expect(Math.abs(area / 100 - published), block.name).toBeLessThan(0.055 + published * 0.0015);
      const e = block.entities[0];
      if (e.type !== 'polyline') throw Error(block.name);
      const v = e.vertices;
      const web = kind === 'UPN' ? v[5].x + width / 2 : 2 * v[4].x;
      let flange = height / 2 + v[2].y;
      if (kind === 'UPN') {
        const rise = (v[4].y - v[3].y) / (v[3].x - v[4].x);
        expect(rise).toBeCloseTo(height <= 300 ? 0.08 : 0.05, 8);
        flange = height / 2 + v[3].y + rise * (v[3].x - (height <= 300 ? 0 : web / 2));
        const turn = Math.PI / 2 - Math.atan(rise);
        const fillets = (2 * Math.tan(turn / 2) - turn) * (radii[1] ** 2 - radii[0] ** 2);
        const mean = flange - (height <= 300 ? web * rise / 2 : 0);
        expect(area).toBeCloseTo(height * web + 2 * (width - web) * mean + fillets, 6);
        expect(radii).toEqual([radii[0], radii[1], radii[1], radii[0]]);
      } else {
        expect(radii).toEqual(Array(4).fill(radii[0]));
      }
      const measured = [height, width, +web.toFixed(4), +flange.toFixed(4), ...new Set(radii)];
      expect(measured, block.name).toEqual(dimensions[kind][i]);
    });
  });

  it.each(['SHS', 'RHS', 'CHS'] as const)('checks both boundaries of %s for every size and wall', kind => {
    for (const steelSize of steelSizes(kind)) {
      for (const hollowStandard of ['EN 10210', 'EN 10219'] as const) {
        const [h, b, wall] = steelSize.split('x').map(Number);
        const t = wall ?? b;
        const block = buildStandardPartBlock({ kind, steelSize, hollowStandard });
        const { width, height, area, radii } = metrics(block);
        expect(block.entities).toHaveLength(2);
        expect(height).toBeCloseTo(h, 8);
        expect(width).toBeCloseTo(wall ? b : h, 8);
        if (kind === 'CHS') {
          expect(radii).toEqual([h / 2, h / 2 - t]);
          expect(area).toBeCloseTo(Math.PI * t * (h - t), 6);
        } else {
          const [outer, inner] = hollowStandard === 'EN 10210' ? [1.5, 1] : t <= 6 ? [2, 1] : t <= 10 ? [2.5, 1.5] : [3, 2];
          const cut = (4 - Math.PI) * t ** 2 * (outer ** 2 - inner ** 2);
          expect(area).toBeCloseTo(2 * t * (b + h - 2 * t) - cut, 6);
          expect(radii).toEqual([outer, inner].flatMap(k => Array(4).fill(+(k * t).toFixed(5))));
        }
      }
    }
  });

  it('preserves profile identity, units and BOM on repeat insertion', () => {
    const params = { kind: 'HEA' as const, steelSize: '200' };
    const a = insertStandardPartInDocument(createBlankDocument('Steel', 'in'), params);
    const b = insertStandardPartInDocument(a.doc, params, pt(5, 6), Math.PI / 2);
    expect(a.blockName).toBe(b.blockName);
    expect(buildBom(b.doc).rows.map(row => row.values)).toMatchObject([
      { qty: 2, 'attr:PART_NO': 'HEA 200', 'attr:STANDARD': 'EN 10365' },
    ]);
    expect(b.doc.entities[1]).toMatchObject({
      type: 'insert', scaleX: 1 / 25.4, rotation: Math.PI / 2,
      attributes: { PART_NO: 'HEA 200', STANDARD: 'EN 10365', SIZE: '200' },
    });
    expect(() => buildStandardPartBlock({ kind: 'HEA', steelSize: '199' })).toThrow();
  });

  it('preserves closed contours, exact arcs and sizes through F2D, DXF and R2000 DWG', async () => {
    let doc = createBlankDocument('Profiles', 'mm');
    const names: string[] = [];
    for (const kind of Object.keys({ ...reference, SHS: 1, RHS: 1, CHS: 1 }) as SteelFamily[]) {
      for (const steelSize of steelSizes(kind)) {
        const part = insertStandardPartInDocument(doc, { kind, steelSize }, pt(names.length * 500, 0));
        names.push(part.blockName);
        doc = part.doc;
      }
    }
    const copies = [
      deserializeProject(serializeProject(doc)),
      parseDxf(writeDxf(doc), 'profiles.dxf'),
      (await parseDwg(serializeDrawingDwg(doc).bytes, 'profiles.dwg')).doc,
    ];
    for (const copy of copies) {
      expect(copy.entities.filter(e => e.type === 'insert')).toHaveLength(names.length);
      for (const name of names) {
        const original = metrics(doc.blocks[name]);
        const saved = metrics(copy.blocks[name]);
        expect(saved.width).toBeCloseTo(original.width, 5);
        expect(saved.height).toBeCloseTo(original.height, 5);
        expect(saved.area, name).toBeCloseTo(original.area, 3);
        expect(saved.radii).toHaveLength(original.radii.length);
        saved.radii.forEach((r, i) => expect(r).toBeCloseTo(original.radii[i], 4));
      }
    }
  }, 60000);

  it('finds named sizes in the symbol library', () => {
    expect(searchParametricStandardParts('HEA200').items.map(i => i.name)).toEqual(['HEA 200']);
    expect(searchParametricStandardParts('RHS 100 × 50 × 6,3').items.map(i => i.name)).toEqual(['RHS 100x50x6.3']);
  });

  it.each(['HEA', 'HEB', 'IPE', 'UPN', 'SHS', 'RHS', 'CHS'] as const)('reopens %s at plot scale with closed vector PDF boundaries', async kind => {
    const steelSize = steelSizes(kind).at(-1)!;
    const { doc, blockName } = insertStandardPartInDocument(createBlankDocument('Steel', 'mm'), { kind, steelSize });
    const pdf = exportDocumentToPdf(doc, { ...doc.layouts[0], scale: 1, paperSize: 'A1', showTitleBlock: false });
    const copy = await importPdfToCadDocument(pdf, 'sections.pdf', { pages: [1], scaleFactor: 1 });
    // The page border is a four-vertex rectangle. Curves return as sampled PDF paths.
    const paths = copy.doc.entities.filter(e => e.type === 'circle' || (e.type === 'polyline' && e.vertices.length > 4));
    const block = doc.blocks[blockName];
    expect(paths).toHaveLength(block.entities.length);
    paths.forEach((e, i) => {
      if (e.type === 'polyline') expect(e.closed).toBe(true);
      const original = computeBlockLocalBounds({ ...block, entities: [block.entities[i]] });
      const saved = computeBlockLocalBounds({ ...block, entities: [e] });
      expect(saved.height).toBeCloseTo(original.height, 2);
      expect(saved.width).toBeCloseTo(original.width, 2);
    });
  });
});
