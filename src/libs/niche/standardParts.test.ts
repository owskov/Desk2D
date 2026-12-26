import { describe, expect, it } from 'vitest';
import { createBlankDocument } from '@core/index';
import { pt } from '@geom/index';
import { parseDxf, writeDxf } from '@dxf/index';
import { convertDwgToDxf, parseDwg } from '@dwg/index';
import { deserializeProject, serializeProject } from '@export/projectIO';
import { serializeDrawingDwg } from '@export/drawingDwg';
import {
  buildStandardPartBlock,
  insertStandardPartInDocument,
  METRIC_FASTENER_TABLE,
  METRIC_SIZES,
} from './standardParts';

/**
 * Independent DXF group-code reader for CIRCLE entities inside a named BLOCK.
 * Reads raw DXF text directly without using Desk2D's parser.
 */
function independentReadDxfBlockCircles(
  dxfText: string,
  targetBlockName: string,
): Array<{ cx: number; cy: number; r: number; linetype: string }> {
  const lines = dxfText.replace(/\r\n?/g, '\n').split('\n');
  const circles: Array<{ cx: number; cy: number; r: number; linetype: string }> = [];
  let inBlocks = false;
  let inTargetBlock = false;
  let readingBlockHeader = false;
  let inCircle = false;
  let cx = 0;
  let cy = 0;
  let r: number | null = null;
  let linetype = 'BYLAYER';

  const flushCircle = () => {
    if (inCircle && r !== null) {
      circles.push({ cx, cy, r, linetype });
    }
    inCircle = false;
    cx = 0;
    cy = 0;
    r = null;
    linetype = 'BYLAYER';
  };

  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = lines[i].trim();
    const val = lines[i + 1].trim();
    if (code === '2' && val === 'BLOCKS') {
      inBlocks = true;
      continue;
    }
    if (code === '0' && val === 'ENDSEC') {
      flushCircle();
      inBlocks = false;
      inTargetBlock = false;
      readingBlockHeader = false;
      continue;
    }
    if (!inBlocks) continue;
    if (code === '0' && val === 'BLOCK') {
      flushCircle();
      inTargetBlock = false;
      readingBlockHeader = true;
      continue;
    }
    if (code === '0' && val === 'ENDBLK') {
      flushCircle();
      inTargetBlock = false;
      readingBlockHeader = false;
      continue;
    }
    if (readingBlockHeader) {
      if (code === '2') {
        inTargetBlock = val.toUpperCase() === targetBlockName.toUpperCase();
        continue;
      }
      if (code === '0') {
        readingBlockHeader = false;
        // fall through to entity dispatch below
      } else {
        continue;
      }
    }
    if (!inTargetBlock) continue;
    if (code === '0') {
      flushCircle();
      if (val === 'CIRCLE') inCircle = true;
      continue;
    }
    if (inCircle) {
      if (code === '10') cx = Number(val);
      else if (code === '20') cy = Number(val);
      else if (code === '40') r = Number(val);
      else if (code === '6') linetype = val;
    }
  }
  flushCircle();
  return circles;
}

describe('Standard parts — GEAR small bore and hidden lower-bound audit', () => {
  it('Fund 8: GEAR draws the central bore circle for Ø0.5 mm and smaller positive values, and omits it only for 0', () => {
    for (const boreDia of [0.5, 0.25, 0.1, 0.05, 0.005]) {
      const blk = buildStandardPartBlock({
        kind: 'din867-gear',
        gearModule: 2,
        gearTeeth: 20,
        boreDiameter: boreDia,
        includeKeyway: false,
      });
      expect(blk.name).not.toMatch(/_B0$/);
      const boreCircles = blk.entities.filter(
        (e) => e.type === 'circle' && e.linetype === 'CONTINUOUS',
      );
      expect(boreCircles, `expected bore circle for Ø${boreDia} mm`).toHaveLength(1);
      if (boreCircles[0].type === 'circle') {
        expect(boreCircles[0].center).toEqual({ x: 0, y: 0 });
        expect(boreCircles[0].radius).toBeCloseTo(boreDia * 0.5, 6);
      }
    }

    // Ø0.5 mm on minimum-module gear (m=0.25, z=8, rf=0.6875, max bore=1.1)
    const microGear = buildStandardPartBlock({
      kind: 'din867-gear',
      gearModule: 0.25,
      gearTeeth: 8,
      boreDiameter: 0.5,
      includeKeyway: true,
    });
    expect(microGear.name).toBe('DIN867_GEAR_M0p25_Z8_PA20_B0p5');
    const microBore = microGear.entities.find(
      (e) => e.type === 'circle' && e.linetype === 'CONTINUOUS',
    );
    expect(microBore?.type === 'circle' && microBore.radius).toBeCloseTo(0.25, 6);

    // boreDiameter === 0 means NO bore circle
    const solidGear = buildStandardPartBlock({
      kind: 'din867-gear',
      gearModule: 2,
      gearTeeth: 20,
      boreDiameter: 0,
      includeKeyway: true,
    });
    expect(solidGear.name).toBe('DIN867_GEAR_M2_Z20_PA20_B0');
    expect(
      solidGear.entities.filter((e) => e.type === 'circle' && e.linetype === 'CONTINUOUS'),
    ).toHaveLength(0);
    // Pitch circle (CENTER) is still present
    const pitchCircle = solidGear.entities.find((e) => e.type === 'circle' && e.linetype === 'CENTER');
    expect(pitchCircle?.type === 'circle' && pitchCircle.radius).toBeCloseTo(20, 6);
  });

  it('Other standard parts: no arbitrary hidden spec.d*1.5 or cboreDepth*2.5 floor on lengths/depths accepted by dialog', () => {
    // ISO 4017 Hex Bolt (side): M24 default 30 mm and dialog min 5 mm, plus M10 x 10 mm
    for (const [size, lengthMm] of [
      ['M24', 30],
      ['M24', 5],
      ['M10', 10],
      ['M8', 8],
    ] as const) {
      const bolt = buildStandardPartBlock({ kind: 'iso4017-bolt', size, view: 'side', lengthMm });
      expect(bolt.name).toBe(`ISO4017_${size}_L${lengthMm}_SIDE`);
      const shaftPoly = bolt.entities.find(
        (e) => e.type === 'polyline' && e.closed && e.vertices.length === 6,
      );
      expect(shaftPoly).toBeDefined();
      if (shaftPoly?.type === 'polyline') {
        const maxX = Math.max(...shaftPoly.vertices.map((v) => v.x));
        const minX = Math.min(...shaftPoly.vertices.map((v) => v.x));
        expect(minX).toBeCloseTo(0, 6);
        expect(maxX).toBeCloseTo(lengthMm, 6);
        // Chamfer must not exceed shaft length (vertex 1 x > 0)
        expect(shaftPoly.vertices[1].x).toBeGreaterThan(0);
        expect(shaftPoly.vertices[1].x).toBeLessThan(lengthMm);
      }
    }

    // ISO 4762 SHCS (side): M24 x 30, M24 x 5, M10 x 10
    for (const [size, lengthMm] of [
      ['M24', 30],
      ['M24', 5],
      ['M10', 10],
    ] as const) {
      const shcs = buildStandardPartBlock({ kind: 'iso4762-shcs', size, view: 'side', lengthMm });
      expect(shcs.name).toBe(`ISO4762_${size}_L${lengthMm}_SIDE`);
      const shaftPoly = shcs.entities.find(
        (e) => e.type === 'polyline' && e.closed && e.vertices.some((v) => v.x > 0),
      );
      expect(shaftPoly).toBeDefined();
      if (shaftPoly?.type === 'polyline') {
        const maxX = Math.max(...shaftPoly.vertices.map((v) => v.x));
        expect(maxX).toBeCloseTo(lengthMm, 6);
      }
    }

    // ISO 273 Counterbore Hole (side): honors requested depth whenever depth > cboreDepth (no 2.5x floor)
    for (const [size, lengthMm] of [
      ['M8', 20],   // cboreDepth=8.6, previously silently bumped to 21.5!
      ['M8', 10],
      ['M24', 30],  // cboreDepth=24.6, previously silently bumped to 61.5!
      ['M24', 25],
    ] as const) {
      const hole = buildStandardPartBlock({ kind: 'iso273-hole', size, view: 'side', lengthMm });
      expect(hole.name).toBe(`ISO273_${size}_CBORE_D${lengthMm}_SIDE`);
      const profile = hole.entities.find((e) => e.type === 'polyline');
      expect(profile).toBeDefined();
      if (profile?.type === 'polyline') {
        const minY = Math.min(...profile.vertices.map((v) => v.y));
        expect(-minY).toBeCloseTo(lengthMm, 6);
        // Bottom must be strictly below counterbore depth
        expect(-minY).toBeGreaterThan(METRIC_FASTENER_TABLE[size].cboreDepth);
      }
    }

    // ISO 273 Counterbore Hole with impossible shallow depth <= cboreDepth clamps cleanly just below cboreDepth
    const shallowHole = buildStandardPartBlock({ kind: 'iso273-hole', size: 'M10', view: 'side', lengthMm: 5 });
    const shallowProfile = shallowHole.entities.find((e) => e.type === 'polyline');
    expect(shallowProfile?.type === 'polyline').toBe(true);
    if (shallowProfile?.type === 'polyline') {
      const minY = Math.min(...shallowProfile.vertices.map((v) => v.y));
      expect(-minY).toBeGreaterThan(METRIC_FASTENER_TABLE.M10.cboreDepth);
      expect(-minY).toBeLessThan(METRIC_FASTENER_TABLE.M10.cboreDepth + 1);
    }

    // ISO 4032 Nut & ISO 7089 Washer across all M3-M24 sizes have all expected geometry
    for (const size of METRIC_SIZES) {
      const nutTop = buildStandardPartBlock({ kind: 'iso4032-nut', size, view: 'top' });
      expect(nutTop.entities.filter((e) => e.type === 'circle')).toHaveLength(3);
      const washerTop = buildStandardPartBlock({ kind: 'iso7089-washer', size, view: 'top' });
      const wCircles = washerTop.entities.filter((e) => e.type === 'circle');
      expect(wCircles).toHaveLength(2);
      if (wCircles[0].type === 'circle' && wCircles[1].type === 'circle') {
        expect(wCircles[0].radius * 2).toBeCloseTo(METRIC_FASTENER_TABLE[size].washerD2, 6);
        expect(wCircles[1].radius * 2).toBeCloseTo(METRIC_FASTENER_TABLE[size].washerD1, 6);
      }
    }
  });

  it('Independent F2D, DXF, and DWG verification of GEAR Ø0.5 mm bore (present) and Ø0 mm bore (absent)', async () => {
    const baseDoc = createBlankDocument('GearBoreCheck', 'mm');
    const withBore = insertStandardPartInDocument(
      baseDoc,
      { kind: 'din867-gear', gearModule: 2, gearTeeth: 20, boreDiameter: 0.5, includeKeyway: false },
      pt(0, 0),
    );
    const noBore = insertStandardPartInDocument(
      withBore.doc,
      { kind: 'din867-gear', gearModule: 2, gearTeeth: 20, boreDiameter: 0, includeKeyway: false },
      pt(60, 0),
    );
    const doc = noBore.doc;
    const boreBlock = withBore.blockName;
    const solidBlock = noBore.blockName;
    expect(boreBlock).toBe('DIN867_GEAR_M2_Z20_PA20_B0p5');
    expect(solidBlock).toBe('DIN867_GEAR_M2_Z20_PA20_B0');

    // 1. F2D independent raw JSON check + deserialize roundtrip
    const f2dRaw = serializeProject(doc);
    const f2dJson = JSON.parse(f2dRaw);
    const f2dBoreCircles = f2dJson.document.blocks[boreBlock].entities.filter(
      (e: { type: string }) => e.type === 'circle',
    );
    const f2dBoreRadii = f2dBoreCircles.map((c: { radius: number }) => c.radius).sort((a: number, b: number) => a - b);
    expect(f2dBoreRadii).toHaveLength(2);
    expect(f2dBoreRadii[0] * 2).toBeCloseTo(0.5, 6);  // Ø0.5 mm bore
    expect(f2dBoreRadii[1] * 2).toBeCloseTo(40.0, 6); // Ø40 mm pitch circle

    const f2dSolidCircles = f2dJson.document.blocks[solidBlock].entities.filter(
      (e: { type: string }) => e.type === 'circle',
    );
    expect(f2dSolidCircles).toHaveLength(1);
    expect(f2dSolidCircles[0].radius * 2).toBeCloseTo(40.0, 6);

    const f2dBack = deserializeProject(f2dRaw, 'GearBoreCheck.f2d');
    expect(f2dBack.blocks[boreBlock].entities.some((e) => e.type === 'circle' && Math.abs(e.radius - 0.25) < 1e-6)).toBe(true);

    // 2. DXF independent group-code check + parseDxf roundtrip
    const dxfText = writeDxf(doc);
    const indepDxfBore = independentReadDxfBlockCircles(dxfText, boreBlock).sort((a, b) => a.r - b.r);
    expect(indepDxfBore).toHaveLength(2);
    expect(indepDxfBore[0].r * 2).toBeCloseTo(0.5, 6);
    expect(indepDxfBore[0].cx).toBeCloseTo(0, 6);
    expect(indepDxfBore[0].cy).toBeCloseTo(0, 6);
    expect(indepDxfBore[1].r * 2).toBeCloseTo(40.0, 6);

    const indepDxfSolid = independentReadDxfBlockCircles(dxfText, solidBlock);
    expect(indepDxfSolid).toHaveLength(1);
    expect(indepDxfSolid[0].r * 2).toBeCloseTo(40.0, 6);

    const dxfBack = parseDxf(dxfText, 'GearBoreCheck.dxf');
    expect(dxfBack.blocks[boreBlock].entities.some((e) => e.type === 'circle' && Math.abs(e.radius - 0.25) < 1e-6)).toBe(true);
    expect(dxfBack.blocks[solidBlock].entities.filter((e) => e.type === 'circle')).toHaveLength(1);

    // 3. DWG roundtrip via parseDwg AND independent inspection via convertDwgToDxf
    const dwgOut = serializeDrawingDwg(doc);
    const dwgBack = (await parseDwg(dwgOut.bytes, 'GearBoreCheck.dwg')).doc;
    const dwgBoreEnts = dwgBack.blocks[boreBlock]?.entities.filter((e) => e.type === 'circle') ?? [];
    const dwgBoreRadii = dwgBoreEnts
      .map((e) => (e.type === 'circle' ? e.radius : 0))
      .sort((a, b) => a - b);
    expect(dwgBoreRadii).toHaveLength(2);
    expect(dwgBoreRadii[0] * 2).toBeCloseTo(0.5, 6);
    expect(dwgBoreRadii[1] * 2).toBeCloseTo(40.0, 6);

    const dwgSolidEnts = dwgBack.blocks[solidBlock]?.entities.filter((e) => e.type === 'circle') ?? [];
    expect(dwgSolidEnts).toHaveLength(1);

    const dwgAsDxf = await convertDwgToDxf(dwgOut.bytes);
    const indepDwgBore = independentReadDxfBlockCircles(dwgAsDxf, boreBlock).sort((a, b) => a.r - b.r);
    expect(indepDwgBore).toHaveLength(2);
    expect(indepDwgBore[0].r * 2).toBeCloseTo(0.5, 6);
    expect(indepDwgBore[1].r * 2).toBeCloseTo(40.0, 6);

    const indepDwgSolid = independentReadDxfBlockCircles(dwgAsDxf, solidBlock);
    expect(indepDwgSolid).toHaveLength(1);
    expect(indepDwgSolid[0].r * 2).toBeCloseTo(40.0, 6);
  });
});
