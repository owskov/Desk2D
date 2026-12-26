import { describe, expect, it } from 'vitest';
import { createBlankDocument } from '@core/index';
import { parseDxf, writeDxf } from '@dxf/index';
import { convertDwgToDxf, parseDwg } from '@dwg/index';
import { importAsciiPointsToDocument, parseAsciiPoints } from './asciiPoints';
import { serializeDrawingDwg } from './drawingDwg';
import { deserializeProject, serializeProject } from './projectIO';

/**
 * Independent DXF group-code reader for POINT entities in the ENTITIES section.
 * Reads raw DXF text directly without using Desk2D's parser.
 */
function independentReadDxfPoints(dxfText: string): Array<{ x: number; y: number }> {
  const lines = dxfText.replace(/\r\n?/g, '\n').split('\n');
  const points: Array<{ x: number; y: number }> = [];
  let inEntities = false;
  let inPoint = false;
  let x: number | null = null;
  let y: number | null = null;

  const flush = () => {
    if (inPoint && x !== null && y !== null) {
      points.push({ x, y });
    }
    inPoint = false;
    x = null;
    y = null;
  };

  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = lines[i].trim();
    const val = lines[i + 1].trim();
    if (code === '0' && val === 'SECTION') {
      continue;
    }
    if (code === '2' && val === 'ENTITIES') {
      inEntities = true;
      continue;
    }
    if (code === '0' && val === 'ENDSEC') {
      flush();
      inEntities = false;
      continue;
    }
    if (!inEntities) continue;
    if (code === '0') {
      flush();
      if (val === 'POINT') inPoint = true;
      continue;
    }
    if (inPoint) {
      if (code === '10') x = Number(val);
      else if (code === '20') y = Number(val);
    }
  }
  flush();
  return points;
}

describe('IMPORTPOINTS — delimiter preservation, empty fields, and missing X/Y errors', () => {
  it('Fund 5: preserves leading tab when point ID is empty (30 mm horizontal stays 30 mm horizontal, not 10 mm vertical)', () => {
    const tsv = 'ID\tX\tY\tZ\n\t0\t0\t10\n\t30\t0\t20\n';
    const res = parseAsciiPoints(tsv);

    expect(res.detectedDelimiter).toBe('\t');
    expect(res.points).toHaveLength(2);
    expect(res.points[0]).toMatchObject({ id: undefined, x: 0, y: 0, z: 10 });
    expect(res.points[1]).toMatchObject({ id: undefined, x: 30, y: 0, z: 20 });

    const dx = res.points[1].x - res.points[0].x;
    const dy = res.points[1].y - res.points[0].y;
    expect(dx).toBeCloseTo(30, 6);
    expect(dy).toBeCloseTo(0, 6);
    expect(Math.hypot(dx, dy)).toBeCloseTo(30, 6);
  });

  it('Tab delimiter: empty first, middle, and last fields with header, without header, spaces around fields, and decimal comma', () => {
    // With header + decimal comma + empty first (ID), empty middle (X or Y), empty last (Z)
    const withHeader = [
      'ID\tX\tY\tZ',
      '\t10,5\t20,25\t5,5',        // empty first (ID) -> valid
      '  \t 30,0 \t 20,25 \t 6,0 ', // spaces around fields + empty ID -> valid
      'P3\t\t40,0\t7,0',            // empty middle (X) -> error
      'P4\t50,0\t\t8,0',            // empty middle (Y) -> error
      'P5\t60,0\t20,25\t',          // empty last (Z) -> valid
    ].join('\n');

    const r1 = parseAsciiPoints(withHeader);
    expect(r1.detectedDelimiter).toBe('\t');
    expect(r1.points).toHaveLength(3);
    expect(r1.points[0]).toMatchObject({ id: undefined, x: 10.5, y: 20.25, z: 5.5 });
    expect(r1.points[1]).toMatchObject({ id: undefined, x: 30, y: 20.25, z: 6 });
    expect(r1.points[2]).toMatchObject({ id: 'P5', x: 60, y: 20.25 });
    expect(r1.points[2].z).toBeUndefined();
    expect(r1.warnings.some((w) => /line 4\b/i.test(w) && /\bX\b/.test(w))).toBe(true);
    expect(r1.warnings.some((w) => /line 5\b/i.test(w) && /\bY\b/.test(w))).toBe(true);

    // Header X\tY\tZ: empty first is missing X (must NOT shift Y,Z into X,Y)
    const xyzMissingFirst = 'X\tY\tZ\n\t20\t5\n30\t40\t6\n';
    const r2 = parseAsciiPoints(xyzMissingFirst);
    expect(r2.points).toHaveLength(1);
    expect(r2.points[0]).toMatchObject({ x: 30, y: 40, z: 6 });
    expect(r2.warnings.some((w) => /line 2\b/i.test(w) && /\bX\b/.test(w))).toBe(true);

    // Empty middle Z when Label is last
    const emptyMiddleZ = 'ID\tX\tY\tZ\tLabel\nP1\t10\t20\t\tCorner\n';
    const r3 = parseAsciiPoints(emptyMiddleZ);
    expect(r3.points).toHaveLength(1);
    expect(r3.points[0]).toMatchObject({ id: 'P1', x: 10, y: 20, label: 'Corner' });
    expect(r3.points[0].z).toBeUndefined();

    // Without header: empty first field (ID,X,Y) and empty last field
    const noHeader = '\t10,5\t20,25\nP2\t30,0\t40,5\nP3\t50,0\t\n';
    const r4 = parseAsciiPoints(noHeader);
    expect(r4.detectedDelimiter).toBe('\t');
    expect(r4.points).toHaveLength(2);
    expect(r4.points[0]).toMatchObject({ id: undefined, x: 10.5, y: 20.25 });
    expect(r4.points[1]).toMatchObject({ id: 'P2', x: 30, y: 40.5 });
    expect(r4.warnings.some((w) => /line 3\b/i.test(w) && /\bY\b/.test(w))).toBe(true);

    // Without header, 2 columns: row 1 missing X must NOT be silently eaten as a header!
    const noHeader2ColMissingX = '\t20\n30\t40\n';
    const r5 = parseAsciiPoints(noHeader2ColMissingX);
    expect(r5.points).toHaveLength(1);
    expect(r5.points[0]).toMatchObject({ x: 30, y: 40 });
    expect(r5.warnings.some((w) => /line 1\b/i.test(w) && /\bX\b/.test(w))).toBe(true);
  });

  it('Comma delimiter: empty first, middle, and last fields with and without header', () => {
    const withHeader = [
      'ID,X,Y,Z',
      ',10,20,5',      // empty first (ID) -> valid
      'P2,,20,5',      // empty middle (X) -> error
      'P3,30,,5',      // empty middle (Y) -> error
      'P4,40,50,',     // empty last (Z) -> valid
    ].join('\n');

    const r1 = parseAsciiPoints(withHeader);
    expect(r1.detectedDelimiter).toBe(',');
    expect(r1.points).toHaveLength(2);
    expect(r1.points[0]).toMatchObject({ id: undefined, x: 10, y: 20, z: 5 });
    expect(r1.points[1]).toMatchObject({ id: 'P4', x: 40, y: 50 });
    expect(r1.points[1].z).toBeUndefined();
    expect(r1.warnings.some((w) => /line 3\b/i.test(w) && /\bX\b/.test(w))).toBe(true);
    expect(r1.warnings.some((w) => /line 4\b/i.test(w) && /\bY\b/.test(w))).toBe(true);

    // Without header: row 1 missing Y, row 2 valid, row 3 missing X
    const noHeader = '10,\n30,40\n,60\n';
    const r2 = parseAsciiPoints(noHeader);
    expect(r2.points).toHaveLength(1);
    expect(r2.points[0]).toMatchObject({ x: 30, y: 40 });
    expect(r2.warnings.some((w) => /line 1\b/i.test(w) && /\bY\b/.test(w))).toBe(true);
    expect(r2.warnings.some((w) => /line 3\b/i.test(w) && /\bX\b/.test(w))).toBe(true);

    // Without header, 3 cols: empty first (ID) on row 1, empty last (Y) on row 3
    const noHeader3 = ',10,20\nP2,30,40\nP3,50,\n';
    const r3 = parseAsciiPoints(noHeader3);
    expect(r3.points).toHaveLength(2);
    expect(r3.points[0]).toMatchObject({ id: undefined, x: 10, y: 20 });
    expect(r3.points[1]).toMatchObject({ id: 'P2', x: 30, y: 40 });
    expect(r3.warnings.some((w) => /line 3\b/i.test(w) && /\bY\b/.test(w))).toBe(true);
  });

  it('Semicolon delimiter: empty first, middle, and last fields with and without header, with decimal comma', () => {
    const withHeader = [
      'ID;X;Y;Z',
      ';10,5;20,25;5,5',  // empty first -> valid
      'P2;;20,25;5,5',    // empty middle X -> error
      'P3;30,0;;5,5',     // empty middle Y -> error
      'P4;40,5;50,25;',   // empty last Z -> valid
    ].join('\n');

    const r1 = parseAsciiPoints(withHeader);
    expect(r1.detectedDelimiter).toBe(';');
    expect(r1.points).toHaveLength(2);
    expect(r1.points[0]).toMatchObject({ id: undefined, x: 10.5, y: 20.25, z: 5.5 });
    expect(r1.points[1]).toMatchObject({ id: 'P4', x: 40.5, y: 50.25 });
    expect(r1.points[1].z).toBeUndefined();
    expect(r1.warnings.some((w) => /line 3\b/i.test(w) && /\bX\b/.test(w))).toBe(true);
    expect(r1.warnings.some((w) => /line 4\b/i.test(w) && /\bY\b/.test(w))).toBe(true);

    // Without header + decimal comma + empty first, middle, last
    const noHeader = '10,5;20,25;5,0\n;40,5;6,0\n30,0;;7,0\n50,0;60,0;\n';
    const r2 = parseAsciiPoints(noHeader);
    expect(r2.detectedDelimiter).toBe(';');
    expect(r2.points).toHaveLength(2);
    expect(r2.points[0]).toMatchObject({ x: 10.5, y: 20.25, z: 5 });
    expect(r2.points[1]).toMatchObject({ x: 50, y: 60 });
    expect(r2.points[1].z).toBeUndefined();
    expect(r2.warnings.some((w) => /line 2\b/i.test(w) && /\bX\b/.test(w))).toBe(true);
    expect(r2.warnings.some((w) => /line 3\b/i.test(w) && /\bY\b/.test(w))).toBe(true);
  });

  it('Space delimiter: empty first/last fields, decimal comma, with and without header, no silent shifts', () => {
    // With header ID X Y Z: leading space on empty ID row must NOT shift Y,Z into X,Y
    const withHeaderId = [
      'ID X Y Z',
      'P1 0 0 10',
      ' 30 0 20',
      'P3 60 0',
    ].join('\n');
    const r1 = parseAsciiPoints(withHeaderId);
    expect(r1.detectedDelimiter).toBe('whitespace');
    expect(r1.points).toHaveLength(3);
    expect(r1.points[0]).toMatchObject({ id: 'P1', x: 0, y: 0, z: 10 });
    expect(r1.points[1]).toMatchObject({ id: undefined, x: 30, y: 0, z: 20 });
    expect(r1.points[2]).toMatchObject({ id: 'P3', x: 60, y: 0 });
    expect(r1.points[2].z).toBeUndefined();

    // With header X Y Z: leading space when X is missing must report error, not shift Y,Z into X,Y
    const withHeaderXyz = [
      'X Y Z',
      '0 0 10',
      ' 0 20',
    ].join('\n');
    const r2 = parseAsciiPoints(withHeaderXyz);
    expect(r2.points).toHaveLength(1);
    expect(r2.points[0]).toMatchObject({ x: 0, y: 0, z: 10 });
    expect(r2.warnings.some((w) => /line 3\b/i.test(w) && /\bX\b/.test(w))).toBe(true);

    // Without header + decimal comma + missing Y on line 3
    const decCommaSpace = '10,5 20,25\n30,0 40,5\n50,0 \n';
    const r3 = parseAsciiPoints(decCommaSpace);
    expect(r3.detectedDelimiter).toBe('whitespace');
    expect(r3.points).toHaveLength(2);
    expect(r3.points[0]).toMatchObject({ x: 10.5, y: 20.25 });
    expect(r3.points[1]).toMatchObject({ x: 30, y: 40.5 });
    expect(r3.warnings.some((w) => /line 3\b/i.test(w) && /\bY\b/.test(w))).toBe(true);

    // Uniformly indented rows still parse cleanly
    const indented = '  10 20\n  30 40\n';
    const r4 = parseAsciiPoints(indented);
    expect(r4.points).toHaveLength(2);
    expect(r4.points[0]).toMatchObject({ x: 10, y: 20 });
    expect(r4.points[1]).toMatchObject({ x: 30, y: 40 });

    // Space-delimited with decimal comma only on the last coordinate
    const singleDecCommaSpace = 'P1 -10 20,5\nP2 30 40,25\n';
    const r5 = parseAsciiPoints(singleDecCommaSpace);
    expect(r5.detectedDelimiter).toBe('whitespace');
    expect(r5.points).toHaveLength(2);
    expect(r5.points[0]).toMatchObject({ id: 'P1', x: -10, y: 20.5 });
    expect(r5.points[1]).toMatchObject({ id: 'P2', x: 30, y: 40.25 });
  });

  it('Independent F2D, DXF, and DWG verification of imported TSV points with empty first ID', async () => {
    const tsv = 'ID\tX\tY\tZ\n\t0\t0\t10\n\t30\t0\t20\n';
    const doc = createBlankDocument('TsvEmptyIdCheck', 'mm');
    const imported = importAsciiPointsToDocument(doc, tsv, { mode: 'points', layer: 'SURVEY_POINTS' });
    expect(imported.pointCount).toBe(2);

    // 1. F2D independent raw JSON check + deserialize roundtrip
    const f2dRaw = serializeProject(imported.doc);
    const f2dJson = JSON.parse(f2dRaw);
    const f2dPts = f2dJson.document.entities
      .filter((e: { type: string }) => e.type === 'point')
      .map((e: { position: { x: number; y: number } }) => e.position);
    expect(f2dPts).toHaveLength(2);
    expect(f2dPts[1].x - f2dPts[0].x).toBeCloseTo(30, 6);
    expect(f2dPts[1].y - f2dPts[0].y).toBeCloseTo(0, 6);
    expect(Math.hypot(f2dPts[1].x - f2dPts[0].x, f2dPts[1].y - f2dPts[0].y)).toBeCloseTo(30, 6);

    const f2dBack = deserializeProject(f2dRaw, 'TsvEmptyIdCheck.f2d');
    const f2dBackPts = f2dBack.entities.filter((e) => e.type === 'point');
    expect(f2dBackPts).toHaveLength(2);

    // 2. DXF independent group-code parse + parseDxf roundtrip
    const dxfText = writeDxf(imported.doc);
    const indepDxfPts = independentReadDxfPoints(dxfText);
    expect(indepDxfPts).toHaveLength(2);
    expect(indepDxfPts[1].x - indepDxfPts[0].x).toBeCloseTo(30, 6);
    expect(indepDxfPts[1].y - indepDxfPts[0].y).toBeCloseTo(0, 6);
    expect(Math.hypot(indepDxfPts[1].x - indepDxfPts[0].x, indepDxfPts[1].y - indepDxfPts[0].y)).toBeCloseTo(30, 6);

    const dxfBack = parseDxf(dxfText, 'TsvEmptyIdCheck.dxf');
    const dxfBackPts = dxfBack.entities.filter((e) => e.type === 'point');
    expect(dxfBackPts).toHaveLength(2);

    // 3. DWG roundtrip via parseDwg AND independent inspection via convertDwgToDxf
    const dwgOut = serializeDrawingDwg(imported.doc);
    const dwgBack = (await parseDwg(dwgOut.bytes, 'TsvEmptyIdCheck.dwg')).doc;
    const dwgPts = dwgBack.entities.filter((e) => e.type === 'point');
    expect(dwgPts).toHaveLength(2);
    if (dwgPts[0].type === 'point' && dwgPts[1].type === 'point') {
      expect(dwgPts[1].position.x - dwgPts[0].position.x).toBeCloseTo(30, 6);
      expect(dwgPts[1].position.y - dwgPts[0].position.y).toBeCloseTo(0, 6);
    }

    const dwgAsDxf = await convertDwgToDxf(dwgOut.bytes);
    const indepDwgPts = independentReadDxfPoints(dwgAsDxf);
    expect(indepDwgPts).toHaveLength(2);
    expect(indepDwgPts[1].x - indepDwgPts[0].x).toBeCloseTo(30, 6);
    expect(indepDwgPts[1].y - indepDwgPts[0].y).toBeCloseTo(0, 6);
  });
});
