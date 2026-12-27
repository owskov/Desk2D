import { expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, type CadDocument } from '@core/index';
import { MATERIAL_FAMILIES, type MaterialName } from '@geom/index';
import { writeDxf } from '../dxf/writer';
import { parseDxf } from '../dxf/parser';
import { writeDwgR2000 } from '../dwg/r2000Writer';
import { getLibreDwg, parseDwg } from '../dwg/reader';
import { exportDocumentToSvg } from './svgExporter';
import { exportDocumentToPdf } from './pdfExporter';

const materials = Object.keys(MATERIAL_FAMILIES) as MaterialName[];
function sample() {
  const doc = createBlankDocument('Sections', 'm');
  doc.entities = materials.map((pattern, i) => {
    const x = (i % 3) * 0.6, y = Math.floor(i / 3) * 0.3;
    return { ...makeBaseProps(doc), type: 'hatch', pattern, scale: 0.00125, angle: i === 0 ? -23 : 5,
      loops: [[{ x, y }, { x: x + 0.5, y }, { x: x + 0.5, y: y + 0.23 }, { x, y: y + 0.23 }]] };
  });
  return doc;
}

function check(doc: CadDocument) {
  const hatches = doc.entities.filter(e => e.type === 'hatch');
  expect(hatches.map(h => h.pattern)).toEqual(materials);
  for (const [i, h] of hatches.entries()) {
    expect(h.scale).toBeCloseTo(0.00125, 10);
    expect(h.angle).toBeCloseTo(i === 0 ? -23 : 5, 6);
  }
}

async function keep(name: string, data: Uint8Array | string) {
  const dir = (globalThis as { process?: { env?: Record<string, string> } }).process?.env?.DESK2D_DWG_TEST_OUT;
  if (!dir) return;
  const mod = 'node:fs';
  (await import(/* @vite-ignore */ mod)).writeFileSync(dir + '/' + name, data);
}

it('keeps scale, angle and line definitions in DXF', async () => {
  const dxf = writeDxf(sample());
  await keep('materials.dxf', dxf);
  check(parseDxf(dxf, 'materials.dxf'));
  expect(dxf.split(/\r?\n *53\r?\n/).length - 1).toBeGreaterThanOrEqual(Object.values(MATERIAL_FAMILIES).flat().length);
});

it('writes editable R2000 hatches including the patterns for a reader with no catalogue', async () => {
  const bytes = writeDwgR2000(sample());
  await keep('materials.dwg', bytes);
  const reader = await getLibreDwg();
  const ptr = reader.dwg_read_data(bytes.slice().buffer, 0)!;
  expect(ptr).toBeTruthy();
  try {
    const raw = reader.convertEx(ptr).database.entities.filter(e => e.type === 'HATCH');
    for (const [i, h] of raw.entries()) {
      expect(h).toMatchObject({
        patternName: materials[i], patternType: 2, numberOfDefinitionLines: MATERIAL_FAMILIES[materials[i]].length,
      });
    }
    expect(raw.length).toBe(materials.length);
  } finally { reader.dwg_free(ptr); }
  check((await parseDwg(bytes, 'materials.dwg')).doc);
});

it('uses separated vector marks on paper even when an old dot pattern is dense', async () => {
  const doc = sample();
  const dots = createBlankDocument('Dots', 'mm');
  dots.entities.push({ ...makeBaseProps(dots), type: 'hatch', pattern: 'DOTS', scale: 1, angle: 0,
    loops: [[{ x: 0, y: 0 }, { x: 500, y: 0 }, { x: 500, y: 230 }, { x: 0, y: 230 }]] });
  const svg = exportDocumentToSvg(doc);
  await keep('materials.svg', svg);
  expect(svg).toContain('<path');
  expect(svg).not.toContain('<image');
  for (const scale of [10, 20, 50]) {
    const pdf = exportDocumentToPdf(doc, { ...doc.layouts[1], viewports: [], showTitleBlock: false, paperSize: 'A3', scale });
    await keep('materials-' + scale + '.pdf', pdf);
    expect(new TextDecoder().decode(pdf)).toContain(' l S');
    const ink = exportDocumentToPdf(dots, { ...dots.layouts[1], viewports: [], showTitleBlock: false, paperSize: 'A3', scale });
    await keep('dots-' + scale + '.pdf', ink);
    const marks = [...new TextDecoder().decode(ink).matchAll(/([-\d.]+) ([-\d.]+) m ([-\d.]+) ([-\d.]+) l S/g)];
    expect(marks.length).toBeGreaterThan(30);
    const gap = Math.abs(+marks[1][1] - +marks[0][1]) * 25.4 / 72;
    expect(gap).toBeGreaterThan(0.7);
    expect(gap).toBeLessThan(1.2);
  }
});
