import { describe, expect, it } from 'vitest';
import { bboxIntersects } from '@geom/index';
import { computeDimensionGeometry, createBlankDocument, makeBaseProps, type CadDocument, type DimensionEntity } from '@core/index';
import { parseDxf, writeDxf } from '../dxf';
import { exportDocumentToPdf } from '../export/pdfExporter';
import { importPdfToCadDocument } from '../export/pdfImporter';
import { autoDimensionDocument } from './partDimensions';
import { dimensionLabelBox } from './partLayout';
import { AgentSessionManager } from '../agent/sessionManager';
import { executeAgentTool } from '../agent/toolExecutor';
import { smartDimInput, startSmartDim } from '../../engine/smartDim';

const dims = (doc: CadDocument) => doc.entities.filter((d): d is DimensionEntity => d.type === 'dimension');
function plate(width: number, height: number, offset = 0, diameter = 10) {
  const doc = createBlankDocument('Plate', 'mm');
  doc.entities.push({ ...makeBaseProps(doc), type: 'polyline', closed: true,
    vertices: [[0,0],[width,0],[width,height],[0,height]].map(([x,y]) => ({ x: x + offset, y: y + offset })) });
  for (const x of [width / 6, 5 * width / 6]) for (const y of [height / 5, 4 * height / 5]) {
    doc.entities.push({ ...makeBaseProps(doc), type: 'circle', center: { x: x + offset, y: y + offset }, radius: diameter / 2 });
  }
  return parseDxf(writeDxf(doc));
}

describe('Smart Dimension: synthetic DXF plates', () => {
  it('keeps the existing selection when entering Pick part, including a second time', () => {
    const doc = plate(160, 80);
    const ids = new Set([doc.entities[0].id]);
    const preview = startSmartDim(doc, ids).nextState!;
    const pick = smartDimInput(preview, 'PICK', doc);
    expect(pick.nextState?.entityIds).toEqual([...ids]);
    expect(pick.selection).toEqual(ids);
  });

  it.each([false, true])('avoids a second set of position dimensions after changing strategy (centre hole %s)', middle => {
    const doc = plate(120, 80);
    if (middle) doc.entities.push({ ...makeBaseProps(doc), type: 'circle', center: { x: 60, y: 40 }, radius: 8 });
    for (const strategy of ['chain','baseline'] as const) {
      const made = autoDimensionDocument(doc, { strategy }).doc;
      for (const d of [made, parseDxf(writeDxf(made))]) {
        for (const next of ['auto','baseline','chain'] as const) {
          expect(autoDimensionDocument(d, { strategy: next }).added).toBe(0);
        }
        // Leave the position chain disconnected from the datum. Only its missing link should be added.
        const partial = { ...d, entities: d.entities.filter(e => e.type !== 'dimension' ||
          e.dimType !== 'linear' || Math.abs(computeDimensionGeometry(e, d).value - 20) > 1e-6) };
        expect(autoDimensionDocument(partial, { strategy: 'auto' }).added).toBe(1);
      }
    }
  });

  it('does not paint solid dimension extensions over the centre axes, including in DXF', () => {
    const doc = plate(120, 80);
    doc.entities.push({ ...makeBaseProps(doc), type: 'circle', center: { x: 60, y: 40 }, radius: 8 });
    for (const strategy of ['chain', 'baseline'] as const) {
      const made = autoDimensionDocument(doc, { strategy }).doc;
      for (const d of [made, parseDxf(writeDxf(made))]) {
        let checked = 0;
        for (const dim of dims(d).filter(e => e.dimType === 'linear')) {
          const g = computeDimensionGeometry(dim, d);
          for (const p of [g.ext1Start!, g.ext2Start!]) {
            if (Math.abs(p.x - 60) < 1e-6) { checked++; expect(p.y < 0 || p.y > 80).toBe(true); }
            if (Math.abs(p.y - 40) < 1e-6) { checked++; expect(p.x < 0 || p.x > 120).toBe(true); }
          }
        }
        expect(checked).toBeGreaterThanOrEqual(2);
      }
    }
  });

  for (const w of [90, 150, 300, 600]) for (const h of [60, 120, 200]) for (const strategy of ['baseline','chain'] as const) {
    it(`${w} x ${h} – ${strategy}`, () => {
      const source = plate(w, h, -35);
      const untouched = structuredClone(source.entities);
      const result = autoDimensionDocument(source, { strategy });
      expect(result.doc.entities.slice(0, untouched.length)).toEqual(untouched);
      expect(result.added).toBe(7);
      expect(result.centerLinesAdded).toBe(10);
      expect(result.quality?.markedHoles).toBe(4);
      expect(result.quality?.symmetryAxes).toEqual(['horizontal', 'vertical']);
      expect(result.quality?.unresolved).toEqual([]);
      expect(result.warnings).toEqual([]);
      const dimensions = dims(result.doc);
      const boxes = dimensions.map(d => dimensionLabelBox(result.doc, d));
      for (const [i, b] of boxes.entries()) {
        expect(boxes.slice(i + 1).some(other => bboxIntersects(b, other))).toBe(false);
        expect(bboxIntersects(b, { minX: -35, minY: -35, maxX: w - 35, maxY: h - 35 })).toBe(false);
      }
      const expected = [w, h, 10, w / 6, h / 5, (strategy === 'chain' ? 4 : 5) * w / 6,
        (strategy === 'chain' ? 3 : 4) * h / 5].sort((a,b) => a - b);
      const roundTrip = parseDxf(writeDxf(result.doc));
      for (const doc of [result.doc, roundTrip]) {
        const values = dims(doc).map(d => computeDimensionGeometry(d, doc).value).sort((a,b) => a - b);
        expect(values).toHaveLength(expected.length);
        values.forEach((v, i) => expect(v).toBeCloseTo(expected[i], 5));
        expect(dims(doc).find(d => d.dimType === 'diameter')?.diameterLeader).toBe(true);
        const lines = doc.entities.filter(e => e.type === 'line' && e.layer === 'CENTER');
        expect(lines).toHaveLength(10);
        expect(lines.every(e => e.linetype === 'CENTER')).toBe(true);
        for (const e of doc.entities) if (e.type === 'circle') {
          const {x,y} = e.center;
          expect(lines.some(l => l.type === 'line' && Math.abs(l.p1.x - x) < 1e-6 && l.p1.x === l.p2.x &&
            l.p1.y < y - e.radius && l.p2.y > y + e.radius)).toBe(true);
          expect(lines.some(l => l.type === 'line' && Math.abs(l.p1.y - y) < 1e-6 && l.p1.y === l.p2.y &&
            l.p1.x < x - e.radius && l.p2.x > x + e.radius)).toBe(true);
        }
        expect(autoDimensionDocument(doc, { strategy }).doc).toBe(doc);
      }
    });
  }

  it('marks holes even when contours, holes or partial selection rule out symmetry', () => {
    const doc = plate(120, 80);
    const opts = { strategy: 'auto' } as const;
    const outline = doc.entities[0];
    if (outline.type !== 'polyline') throw Error('Expected outline');
    outline.vertices[0].x += 4;
    expect(autoDimensionDocument(doc, opts).centerLinesAdded).toBe(8);
    outline.vertices[0].x -= 4;
    doc.entities.splice(3);
    expect(autoDimensionDocument(doc, opts).quality?.symmetryAxes).toEqual(['horizontal']);
    doc.entities.pop();
    expect(autoDimensionDocument(doc, opts).quality?.symmetryAxes).toEqual([]);
    const partial = autoDimensionDocument(doc, { ...opts, selection: new Set([outline.id]) });
    expect(partial.quality?.symmetryAxes).toEqual([]);
    expect(partial.quality?.reviewRequired).toBe(true);
  });

  it('reuses axes for concentric holes and reports locked layers', () => {
    const doc = plate(120, 80);
    doc.entities.splice(1);
    for (const radius of [10, 5]) doc.entities.push({ ...makeBaseProps(doc), type: 'circle', center: {x:60,y:40}, radius });
    const opts = { strategy: 'auto' } as const;
    const result = autoDimensionDocument(doc, opts);
    expect(result.centerLinesAdded).toBe(2);
    expect(autoDimensionDocument(doc, { ...opts, symmetryAxes: false }).centerLinesAdded).toBe(2);
    doc.layers = result.doc.layers.map(l => l.name === 'CENTER' ? { ...l, locked: true } : l);
    const locked = autoDimensionDocument(doc, opts);
    expect(locked.centerLinesAdded).toBe(0);
    expect(locked.quality?.reviewRequired).toBe(true);
    expect(locked.quality?.markedHoles).toBe(0);
  });

  it('keeps a downward diameter leader out of its own label, including after DXF export', () => {
    const doc = plate(160, 80);
    doc.entities.pop();
    const result = autoDimensionDocument(doc, { strategy: 'auto' });
    for (const drawing of [result.doc, parseDxf(writeDxf(result.doc))]) {
      const diameter = dims(drawing).find(d => d.dimType === 'diameter')!;
      const g = computeDimensionGeometry(diameter, drawing);
      expect(diameter.textPos.y).toBeLessThan(diameter.p1.y);
      expect(g.ext1End!.y).toBeGreaterThan(dimensionLabelBox(drawing, diameter).maxY);
      expect(g.ext1Start!.y).toBeGreaterThan(g.ext1End!.y);
    }
  });

  it('distinguishes an outer circle from holes and preserves a manually drawn dimension', () => {
    const doc = plate(120, 80);
    doc.entities = [{ ...makeBaseProps(doc), type: 'circle', center: { x: 0, y: 0 }, radius: 25 }];
    const result = autoDimensionDocument(doc, { strategy: 'auto' });
    expect(result.holeGroups).toEqual([]);
    expect(dims(result.doc).map(d => computeDimensionGeometry(d, result.doc).value)).toEqual([50]);
    expect(autoDimensionDocument(result.doc, { strategy: 'auto' }).doc).toBe(result.doc);
  });

  it('warns when more positions are needed than fit, even on a repeat run', () => {
    const doc = plate(300, 80);
    for (let x = 10; x < 280; x += 15) doc.entities.push({
      ...makeBaseProps(doc), type: 'circle', center: { x, y: 40 }, radius: 2,
    });
    const plan = autoDimensionDocument(doc, { strategy: 'auto' });
    expect(plan.quality?.missingPositions).toEqual(['X']);
    expect(plan.warnings.join(' ')).toContain('Missing X');
    expect(autoDimensionDocument(plan.doc, { strategy: 'auto' }).quality?.reviewRequired).toBe(true);
  });

  it('leaves other parts and manually set text untouched for partial selections', () => {
    const doc = plate(300, 180);
    const selection = new Set(doc.entities.map(e => e.id));
    doc.entities.push({ ...makeBaseProps(doc), type: 'circle', center: { x: 600, y: 200 }, radius: 5 });
    doc.entities.push({ ...makeBaseProps(doc), type: 'dimension', dimType: 'linear',
      p1: { x: 400, y: 0 }, p2: { x: 500, y: 0 }, textPos: { x: 450, y: 30 }, textOverride: 'Manual' });
    doc.dimStyle = { ...doc.dimStyle, textHeight: 55 };
    const result = autoDimensionDocument(doc, { strategy: 'auto', selection });
    expect(result.holeGroups[0].count).toBe(4);
    expect(result.doc.dimStyle).toBe(doc.dimStyle);
    expect(result.doc.entities.slice(0, doc.entities.length)).toEqual(doc.entities);
  });

  it('prints all seven labels on an A4 sheet with centre marks', async () => {
    const { doc } = autoDimensionDocument(plate(120, 80), { strategy: 'baseline' });
    const pdf = exportDocumentToPdf(doc, { ...doc.layouts[0], paperSize: 'A4', orientation: 'landscape', scale: 0 });
    const printed = await importPdfToCadDocument(pdf);
    const labels = printed.doc.entities.flatMap(e => e.type === 'text' ? [e.text] : []);
    for (const value of ['120.00','80.00','20.00','100.00','16.00','64.00']) expect(labels).toContain(value);
    expect(labels.some(t => /4x .*10\.00/.test(t))).toBe(true);
  });

  it('MCP plan and apply agree, including Undo', async () => {
    const mgr = new AgentSessionManager();
    const run = (args: object) => executeAgentTool(mgr, 'cad_auto_dimension', args);
    await executeAgentTool(mgr, 'cad_new_drawing', { units: 'mm' });
    await executeAgentTool(mgr, 'cad_add_entities', { entities: [
      { type: 'rect', x: 0, y: 0, width: 120, height: 80 },
      { type: 'circle', center: [20, 20], radius: 5 },
    ] });
    expect((await run({ strategy: 'unknown' })).ok).toBe(false);
    const before = mgr.getDocument();
    const plan = await run({ planOnly: true, strategy: 'baseline' });
    expect(plan.data?.proposed).toBe(5);
    expect(mgr.getDocument()).toBe(before);
    expect((await run({ strategy: 'baseline' })).data?.added).toBe(plan.data?.proposed);
    await executeAgentTool(mgr, 'cad_undo_redo', { action: 'undo' });
    expect(mgr.getDocument().entities).toEqual(before.entities);
  });
});
