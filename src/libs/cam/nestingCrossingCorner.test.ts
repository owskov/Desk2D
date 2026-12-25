import { describe, expect, it } from 'vitest';
import { createBlankDocument, createId, makeBaseProps, type CadDocument, type LineEntity } from '@core/index';
import { pt } from '@geom/index';
import { extractNestableParts } from './nestingEngine';
import { diagnoseOpenOutlines } from './nestPrep';

function makeLine(doc: CadDocument, x1: number, y1: number, x2: number, y2: number, layer = '0'): LineEntity {
  return {
    ...makeBaseProps(doc),
    id: createId(),
    layer,
    type: 'line',
    p1: pt(x1, y1),
    p2: pt(x2, y2),
  };
}

describe('A.1 · Crossing corner overhangs in loose-line outlines', () => {
  it.each([0.05, 0.5, 3])('trims a 2 mm crossing corner to exact 200×100 mm even at chainTolerance=%s mm (overhaeng-kryds facit)', (tol) => {
    const doc = createBlankDocument('overhaeng-kryds', 'mm');
    // Part 1: 200×100 with both lines crossing 2 mm past (0, 0)
    const bottom = makeLine(doc, -2, 0, 200, 0);
    const right = makeLine(doc, 200, 0, 200, 100);
    const top = makeLine(doc, 200, 100, 0, 100);
    const left = makeLine(doc, 0, 100, 0, -2);
    // Part 2: clean 200×100 rectangle at x=300..500
    const clean = [
      makeLine(doc, 300, 0, 500, 0),
      makeLine(doc, 500, 0, 500, 100),
      makeLine(doc, 500, 100, 300, 100),
      makeLine(doc, 300, 100, 300, 0),
    ];
    doc.entities.push(bottom, right, top, left, ...clean);

    const ext = extractNestableParts(doc, doc.entities.map((e) => e.id), {
      autoChainOpenContours: true,
      chainTolerance: tol,
    });

    expect(ext.parts).toHaveLength(2);
    expect(ext.skipped).toHaveLength(0);
    for (const part of ext.parts) {
      expect(part.width).toBeCloseTo(200, 4);
      expect(part.height).toBeCloseTo(100, 4);
      expect(part.grossArea).toBeCloseTo(20000, 2);
      expect(part.netArea).toBeCloseTo(20000, 2);
    }
    const trimmedPart = ext.parts.find((p) => p.sourceEntityIds.includes(bottom.id))!;
    expect(trimmedPart.trimmedSourceGeometry?.[bottom.id]).toEqual([pt(0, 0), pt(200, 0)]);
    expect(trimmedPart.trimmedSourceGeometry?.[left.id]).toEqual([pt(0, 100), pt(0, 0)]);
  });

  it('trims two crossing corners on the same rectangle to exact 200×100 mm', () => {
    const doc = createBlankDocument('two-crossing-corners', 'mm');
    const ls = [
      makeLine(doc, -1.5, 0, 200, 0),
      makeLine(doc, 200, 0, 200, 101.5),
      makeLine(doc, 201.5, 100, 0, 100),
      makeLine(doc, 0, 100, 0, -1.5),
    ];
    doc.entities.push(...ls);
    const ext = extractNestableParts(doc, ls.map((l) => l.id), { autoChainOpenContours: true, chainTolerance: 0.05 });
    expect(ext.parts).toHaveLength(1);
    expect(ext.parts[0].width).toBeCloseTo(200, 4);
    expect(ext.parts[0].height).toBeCloseTo(100, 4);
    expect(ext.parts[0].grossArea).toBeCloseTo(20000, 2);
  });

  it('trims an angled crossing corner on a triangle cleanly', () => {
    const doc = createBlankDocument('angled-cross', 'mm');
    // Triangle (0,0), (100,0), (50,100) with both legs overshooting past apex (50,100)
    // Left leg: (0,0) -> (50,100) extended by 1 mm along (1,2)/sqrt(5)
    const dx = 1 / Math.sqrt(5);
    const dy = 2 / Math.sqrt(5);
    const ls = [
      makeLine(doc, 0, 0, 100, 0),
      makeLine(doc, 100, 0, 50 - dx * 1.5, 100 + dy * 1.5),
      makeLine(doc, 0, 0, 50 + dx * 1.5, 100 + dy * 1.5),
    ];
    doc.entities.push(...ls);
    const ext = extractNestableParts(doc, ls.map((l) => l.id), { autoChainOpenContours: true, chainTolerance: 0.05 });
    expect(ext.parts).toHaveLength(1);
    expect(ext.parts[0].width).toBeCloseTo(100, 3);
    expect(ext.parts[0].height).toBeCloseTo(100, 3);
    expect(ext.parts[0].grossArea).toBeCloseTo(5000, 1);
  });

  it('does not create a part from two loose lines crossing in an X', () => {
    const doc = createBlankDocument('loose-x', 'mm');
    const ls = [makeLine(doc, -2, 0, 50, 0), makeLine(doc, 0, -2, 0, 50)];
    doc.entities.push(...ls);
    const ext = extractNestableParts(doc, ls.map((l) => l.id), { autoChainOpenContours: true });
    expect(ext.parts).toHaveLength(0);
  });

  it('ignores non-cutting layer lines crossing a dangling corner', () => {
    const doc = createBlankDocument('dim-cross', 'mm');
    const ls = [
      makeLine(doc, -2, 0, 200, 0, '0'),
      makeLine(doc, 200, 0, 200, 100, '0'),
      makeLine(doc, 200, 100, 0, 100, '0'),
      makeLine(doc, 0, 100, 0, -2, 'DIM'),
    ];
    doc.entities.push(...ls);
    const ext = extractNestableParts(doc, ls.map((l) => l.id), { autoChainOpenContours: true });
    expect(ext.parts).toHaveLength(0);
  });

  it('diagnoses a large crossing overhang (12 mm) as crossing lines, NOT a missing-piece gap', () => {
    const doc = createBlankDocument('large-cross', 'mm');
    const ls = [
      makeLine(doc, -12, 0, 200, 0),
      makeLine(doc, 200, 0, 200, 100),
      makeLine(doc, 200, 100, 0, 100),
      makeLine(doc, 0, 100, 0, -12),
    ];
    doc.entities.push(...ls);
    const ids = ls.map((l) => l.id);
    const ext = extractNestableParts(doc, ids, { autoChainOpenContours: true, chainTolerance: 0.05 });
    expect(ext.parts).toHaveLength(0);

    const outlines = diagnoseOpenOutlines(doc, ext.skipped, ext.parts, { chainTolerance: 0.05, scopeIds: ids });
    expect(outlines).toHaveLength(1);
    const o = outlines[0];
    expect(o.fix).toBe('none');
    expect(o.gap).toBeNull();
    expect(o.crossing).not.toBeNull();
    expect(o.crossing?.count).toBe(1);
    expect(o.crossing?.overshoot).toBeCloseTo(12, 3);
    expect(o.crossing?.at.x).toBeCloseTo(0, 3);
    expect(o.crossing?.at.y).toBeCloseTo(0, 3);
  });
});
