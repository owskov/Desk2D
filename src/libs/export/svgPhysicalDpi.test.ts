import { describe, expect, it } from 'vitest';
import type { CadDocument, CadEntity, PolylineEntity, TextEntity } from '@core/index';
import { ARIAL_CAP_EM } from '@core/index';
import { parseDwg, writeDwg } from '@dwg/index';
import { parseDxf } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { deserializeProject, serializeProject } from './projectIO';
import { importSvgToCadDocument, inspectSvgSize } from './svgImporter';

const DPIS = [72, 96, 300] as const;

/** Independent extents computed directly from CAD entities (never using importer's sizeMm). */
function entityExtents(entities: CadEntity[]) {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  const add = (x: number, y: number) => {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  };
  for (const e of entities) {
    if (e.type === 'line') {
      add(e.p1.x, e.p1.y);
      add(e.p2.x, e.p2.y);
    } else if (e.type === 'polyline') {
      for (const v of e.vertices) add(v.x, v.y);
    } else if (e.type === 'circle') {
      add(e.center.x - e.radius, e.center.y - e.radius);
      add(e.center.x + e.radius, e.center.y + e.radius);
    } else if (e.type === 'ellipse') {
      const c = Math.cos(e.rotation), s = Math.sin(e.rotation);
      const dx = Math.hypot(e.rx * c, e.ry * s);
      const dy = Math.hypot(e.rx * s, e.ry * c);
      add(e.center.x - dx, e.center.y - dy);
      add(e.center.x + dx, e.center.y + dy);
    } else if (e.type === 'text') {
      add(e.position.x, e.position.y);
    }
  }
  return { minX, maxX, minY, maxY, width: maxX - minX, height: maxY - minY };
}

/** Round-trip a CadDocument through F2D, DXF, and R2000 DWG and measure extents in all three. */
async function roundTripExtents(doc: CadDocument) {
  const f2dDoc = deserializeProject(serializeProject(doc), 'check.f2d');
  const dxfDoc = parseDxf(writeDxf(doc), 'check.dxf');
  const dwgDoc = (await parseDwg(writeDwg(doc), 'check.dwg')).doc;
  return {
    f2d: entityExtents(f2dDoc.entities),
    dxf: entityExtents(dxfDoc.entities),
    dwg: entityExtents(dwgDoc.entities),
  };
}

describe('SVG physical units & DPI invariance (svg-fysisk-dpi-01)', () => {
  it.each(DPIS)('Fund 1: 60×30 mm rect without viewBox keeps exact 60×30 mm in CAD, F2D, DXF and DWG at %i dpi', async (dpi) => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="80mm" height="40mm"><rect x="10mm" y="5mm" width="60mm" height="30mm" fill="none" stroke="black"/></svg>';
    const info = inspectSvgSize(svg, dpi);
    expect(info.physical).toBe(true);
    expect(info.widthMm).toBeCloseTo(80, 9);
    expect(info.heightMm).toBeCloseTo(40, 9);

    const res = importSvgToCadDocument(svg, 'fund1', { targetUnits: 'mm', dpi });
    expect(res.physical).toBe(true);
    expect(res.sizeMm.width).toBeCloseTo(60, 9);
    expect(res.sizeMm.height).toBeCloseTo(30, 9);

    const direct = entityExtents(res.doc.entities);
    expect(direct.minX).toBeCloseTo(10, 6);
    expect(direct.maxX).toBeCloseTo(70, 6);
    expect(direct.minY).toBeCloseTo(5, 6);
    expect(direct.maxY).toBeCloseTo(35, 6);

    const rt = await roundTripExtents(res.doc);
    for (const [fmt, ext] of Object.entries(rt)) {
      expect(ext.width, `${fmt} width at ${dpi} dpi`).toBeCloseTo(60, 4);
      expect(ext.height, `${fmt} height at ${dpi} dpi`).toBeCloseTo(30, 4);
    }
  });

  it.each(DPIS)('Fund 1 (%): 80%×80% rect inside 100×50 mm svg without viewBox keeps exact 80×40 mm in F2D, DXF and DWG at %i dpi', async (dpi) => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="50mm"><rect width="80%" height="80%" fill="none" stroke="black"/></svg>';
    const res = importSvgToCadDocument(svg, 'pct', { targetUnits: 'mm', dpi });
    expect(res.physical).toBe(true);
    expect(res.sizeMm.width).toBeCloseTo(80, 9);
    expect(res.sizeMm.height).toBeCloseTo(40, 9);

    const rt = await roundTripExtents(res.doc);
    for (const [fmt, ext] of Object.entries(rt)) {
      expect(ext.width, `${fmt} width at ${dpi} dpi`).toBeCloseTo(80, 4);
      expect(ext.height, `${fmt} height at ${dpi} dpi`).toBeCloseTo(40, 4);
    }
  });

  it.each([
    ['mm', '60mm', '30mm', 60, 30],
    ['cm', '6cm', '3cm', 60, 30],
    ['in', '2in', '1in', 50.8, 25.4],
    ['pt', '72pt', '36pt', 25.4, 12.7],
    ['pc', '6pc', '3pc', 25.4, 12.7],
  ] as const)('all physical units (%s) without viewBox stay identical across 72, 96 and 300 dpi', (_label, wAttr, hAttr, expectedW, expectedH) => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${wAttr}" height="${hAttr}"><rect x="0" y="0" width="${wAttr}" height="${hAttr}" fill="none" stroke="black"/></svg>`;
    for (const dpi of DPIS) {
      const info = inspectSvgSize(svg, dpi);
      expect(info.physical).toBe(true);
      expect(info.widthMm).toBeCloseTo(expectedW, 9);
      expect(info.heightMm).toBeCloseTo(expectedH, 9);

      const res = importSvgToCadDocument(svg, 'unit', { targetUnits: 'mm', dpi });
      expect(res.physical).toBe(true);
      expect(res.sizeMm.width).toBeCloseTo(expectedW, 9);
      expect(res.sizeMm.height).toBeCloseTo(expectedH, 9);
    }
  });

  it('bare <svg> without width/height/viewBox but physical shape keeps exact mm and physical=true across dpi', () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><rect x="10mm" y="5mm" width="60mm" height="30mm" fill="none" stroke="black"/></svg>';
    for (const dpi of DPIS) {
      const res = importSvgToCadDocument(svg, 'bare-phys', { targetUnits: 'mm', dpi });
      expect(res.physical).toBe(true);
      expect(res.sizeMm.width).toBeCloseTo(60, 9);
      expect(res.sizeMm.height).toBeCloseTo(30, 9);
    }
  });

  it('page in metres without viewBox resolves percentage children to exact mm across dpi', () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="0.2m" height="0.1m"><rect width="50%" height="50%" fill="none" stroke="black"/></svg>';
    for (const dpi of DPIS) {
      expect(inspectSvgSize(svg, dpi).physical).toBe(true);
      const res = importSvgToCadDocument(svg, 'metres', { targetUnits: 'mm', dpi });
      expect(res.physical).toBe(true);
      expect(res.sizeMm.width).toBeCloseTo(100, 9);
      expect(res.sizeMm.height).toBeCloseTo(50, 9);
    }
  });

  it('px and unitless shapes follow the chosen dpi (with and without viewBox)', async () => {
    const noVbPx = '<svg xmlns="http://www.w3.org/2000/svg" width="192px" height="96px"><rect width="96px" height="48" fill="none" stroke="black"/></svg>';
    const noVbPct = '<svg xmlns="http://www.w3.org/2000/svg" width="192px" height="96px"><rect width="50%" height="50%" fill="none" stroke="black"/></svg>';
    const withVb = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 192 96"><rect width="96" height="48" fill="none" stroke="black"/></svg>';

    for (const svg of [noVbPx, noVbPct, withVb]) {
      for (const dpi of DPIS) {
        const expectedW = (96 * 25.4) / dpi;
        const expectedH = (48 * 25.4) / dpi;
        const res = importSvgToCadDocument(svg, 'dpi-follow', { targetUnits: 'mm', dpi });
        expect(res.physical).toBe(false);
        expect(res.sizeMm.width).toBeCloseTo(expectedW, 9);
        expect(res.sizeMm.height).toBeCloseTo(expectedH, 9);
      }
    }

    // Verify F2D/DXF/DWG round-trip at 72 and 300 dpi for unitless SVG
    for (const dpi of [72, 300] as const) {
      const res = importSvgToCadDocument(withVb, 'dpi-rt', { targetUnits: 'mm', dpi });
      const rt = await roundTripExtents(res.doc);
      for (const [fmt, ext] of Object.entries(rt)) {
        expect(ext.width, `${fmt} at ${dpi} dpi`).toBeCloseTo((96 * 25.4) / dpi, 4);
        expect(ext.height, `${fmt} at ${dpi} dpi`).toBeCloseTo((48 * 25.4) / dpi, 4);
      }
    }
  });

  it('mixed file (mm on <svg> without viewBox, unitless shapes inside): unitless follows dpi, physical=false', async () => {
    const mixed = '<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="50mm"><rect width="96" height="48" fill="none" stroke="black"/></svg>';
    for (const dpi of DPIS) {
      const res = importSvgToCadDocument(mixed, 'mixed-unitless', { targetUnits: 'mm', dpi });
      expect(res.physical).toBe(false);
      expect(res.sizeMm.width).toBeCloseTo((96 * 25.4) / dpi, 9);
      expect(res.sizeMm.height).toBeCloseTo((48 * 25.4) / dpi, 9);
    }

    // Mixed file with BOTH a 60×30 mm rect and a 300-unit line: rect stays 60×30 mm, line follows dpi
    const mixedBoth = `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="50mm">
      <rect x="0" y="0" width="60mm" height="30mm" fill="none" stroke="black"/>
      <line x1="0" y1="0" x2="300" y2="0" stroke="black"/>
    </svg>`;
    for (const dpi of DPIS) {
      const res = importSvgToCadDocument(mixedBoth, 'mixed-both', { targetUnits: 'mm', dpi });
      expect(res.physical).toBe(false);
      const rect = res.doc.entities[0] as PolylineEntity;
      const rectExt = entityExtents([rect]);
      expect(rectExt.width).toBeCloseTo(60, 9);
      expect(rectExt.height).toBeCloseTo(30, 9);
      const line = res.doc.entities[1];
      const lineExt = entityExtents([line]);
      expect(lineExt.width).toBeCloseTo((300 * 25.4) / dpi, 9);
      expect(res.sizeMm.width).toBeCloseTo(Math.max(60, (300 * 25.4) / dpi), 9);
    }

    const rt300 = await roundTripExtents(importSvgToCadDocument(mixedBoth, 'mixed-rt', { targetUnits: 'mm', dpi: 300 }).doc);
    for (const [fmt, ext] of Object.entries(rt300)) {
      expect(ext.width, `${fmt} combined width at 300 dpi`).toBeCloseTo(60, 4);
      expect(ext.height, `${fmt} combined height at 300 dpi`).toBeCloseTo(30, 4);
    }
  });

  it('preserveAspectRatio with physical viewBox stays identical across dpi; with px viewBox follows dpi', () => {
    for (const [par, expectW, expectH] of [
      ['xMidYMid meet', 80, 40],
      ['xMaxYMax slice', 160, 80],
      ['none', 80, 80],
    ] as const) {
      const physSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="80mm" height="80mm" viewBox="0 0 100 50" preserveAspectRatio="${par}">
        <rect x="0" y="0" width="100" height="50" fill="none" stroke="black"/>
      </svg>`;
      for (const dpi of DPIS) {
        const res = importSvgToCadDocument(physSvg, 'par-phys', { targetUnits: 'mm', dpi });
        expect(res.physical).toBe(true);
        expect(res.sizeMm.width).toBeCloseTo(expectW, 6);
        expect(res.sizeMm.height).toBeCloseTo(expectH, 6);
      }
    }

    const pxParSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="96px" height="96px" viewBox="0 0 100 50" preserveAspectRatio="xMidYMid meet">
      <rect x="0" y="0" width="100" height="50" fill="none" stroke="black"/>
    </svg>`;
    for (const dpi of DPIS) {
      const res = importSvgToCadDocument(pxParSvg, 'par-px', { targetUnits: 'mm', dpi });
      expect(res.physical).toBe(false);
      expect(res.sizeMm.width).toBeCloseTo((96 * 25.4) / dpi, 6);
      expect(res.sizeMm.height).toBeCloseTo((48 * 25.4) / dpi, 6);
    }
  });

  it('nested <svg> (with and without viewBox) and <use>/<symbol> keep physical sizes across dpi', () => {
    const nestedNoVb = `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="50mm">
      <svg x="10mm" y="5mm" width="40mm" height="20mm">
        <rect x="5mm" y="2mm" width="50%" height="50%" fill="none" stroke="black"/>
      </svg>
    </svg>`;
    const nestedWithVb = `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="50mm">
      <svg x="10mm" y="5mm" width="40mm" height="20mm" viewBox="0 0 100 50">
        <rect x="0" y="0" width="100" height="50" fill="none" stroke="black"/>
        <line x1="0" y1="0" x2="25.4mm" y2="0" stroke="black"/>
      </svg>
    </svg>`;
    const useSymbol = `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="50mm">
      <defs><symbol id="box" viewBox="0 0 100 50"><rect x="0" y="0" width="100" height="50" fill="none" stroke="black"/></symbol></defs>
      <use href="#box" x="10mm" y="5mm" width="40mm" height="20mm"/>
    </svg>`;

    for (const dpi of DPIS) {
      const r1 = importSvgToCadDocument(nestedNoVb, 'n1', { targetUnits: 'mm', dpi });
      expect(r1.physical).toBe(true);
      expect(r1.sizeMm.width).toBeCloseTo(20, 9);
      expect(r1.sizeMm.height).toBeCloseTo(10, 9);
      const e1 = entityExtents(r1.doc.entities);
      expect(e1.minX).toBeCloseTo(15, 6);
      expect(e1.maxY).toBeCloseTo(43, 6);

      const r2 = importSvgToCadDocument(nestedWithVb, 'n2', { targetUnits: 'mm', dpi });
      expect(r2.physical).toBe(true);
      const rectExt = entityExtents([r2.doc.entities[0]]);
      const lineExt = entityExtents([r2.doc.entities[1]]);
      expect(rectExt.width).toBeCloseTo(40, 6);
      expect(rectExt.height).toBeCloseTo(20, 6);
      // Inside a 40mm / 100u = 0.4 mm/u physical viewBox, 25.4mm = 96u -> 38.4 mm at every dpi
      expect(lineExt.width).toBeCloseTo(38.4, 6);

      const r3 = importSvgToCadDocument(useSymbol, 'n3', { targetUnits: 'mm', dpi });
      expect(r3.physical).toBe(true);
      expect(r3.sizeMm.width).toBeCloseTo(40, 6);
      expect(r3.sizeMm.height).toBeCloseTo(20, 6);
    }
  });

  it('transform, stroke-width and font-size keep physical units invariant across dpi while px/unitless follow dpi', () => {
    const physFeatures = `<svg xmlns="http://www.w3.org/2000/svg" width="120mm" height="60mm">
      <g transform="scale(2)">
        <rect x="5mm" y="5mm" width="20mm" height="10mm" fill="none" stroke="black" stroke-width="0.5mm"/>
      </g>
      <text x="10mm" y="40mm" font-family="Arial" font-size="10mm">MM</text>
      <text x="10mm" y="55mm" font-family="Arial" font-size="12pt">PT</text>
    </svg>`;
    for (const dpi of DPIS) {
      const res = importSvgToCadDocument(physFeatures, 'features-phys', { targetUnits: 'mm', dpi });
      expect(res.physical).toBe(true);
      const rect = res.doc.entities[0];
      const rectExt = entityExtents([rect]);
      expect(rectExt.width).toBeCloseTo(40, 6);
      expect(rectExt.height).toBeCloseTo(20, 6);
      // 0.5 mm stroke scaled by 2 = 1.0 mm
      expect(rect.lineweight).toBeCloseTo(1.0, 6);
      const tMm = res.doc.entities.find((e): e is TextEntity => e.type === 'text' && e.text === 'MM')!;
      const tPt = res.doc.entities.find((e): e is TextEntity => e.type === 'text' && e.text === 'PT')!;
      expect(tMm.height).toBeCloseTo(10 * ARIAL_CAP_EM, 6);
      expect(tPt.height).toBeCloseTo((12 * 25.4 / 72) * ARIAL_CAP_EM, 6);
    }

    const pxFeatures = `<svg xmlns="http://www.w3.org/2000/svg" width="120mm" height="60mm">
      <line x1="0" y1="10mm" x2="20mm" y2="10mm" stroke="black" stroke-width="2px"/>
      <text x="10mm" y="30mm" font-family="Arial" font-size="16px">PX</text>
    </svg>`;
    for (const dpi of DPIS) {
      const res = importSvgToCadDocument(pxFeatures, 'features-px', { targetUnits: 'mm', dpi });
      expect(res.physical).toBe(false);
      expect(res.doc.entities[0].lineweight).toBeCloseTo((2 * 25.4) / dpi, 6);
      const tPx = res.doc.entities.find((e): e is TextEntity => e.type === 'text' && e.text === 'PX')!;
      expect(tPx.height).toBeCloseTo(((16 * 25.4) / dpi) * ARIAL_CAP_EM, 6);
    }
  });

  it('root font-size in mm on a physical viewBox stays invariant across dpi', () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="50mm" viewBox="0 0 200 100" font-size="10mm">
      <text x="10" y="20" font-family="Arial">ROOT</text>
    </svg>`;
    const expected = (10 * 96 / 25.4) * 0.5 * ARIAL_CAP_EM;
    for (const dpi of DPIS) {
      const res = importSvgToCadDocument(svg, 'root-fs', { targetUnits: 'mm', dpi });
      expect(res.physical).toBe(true);
      const t = res.doc.entities[0] as TextEntity;
      expect(t.height).toBeCloseTo(expected, 6);
    }
  });
});
