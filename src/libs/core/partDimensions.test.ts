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
import { handleCommandInput, handleCommandPoint } from '../../engine/commandRunner';
import { runPreExportCheck } from './compareDataQa';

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
  for (const dir of ['horizontal', 'vertical'] as const) {
    it.each(['auto', 'baseline', 'chain'] as const)('places %s on a free ' + dir + ' span without moving locked dimensions', strategy => {
      const horizontal = dir === 'horizontal';
      const point = (along: number, across: number) => horizontal ? { x: along, y: across } : { x: across, y: along };
      const doc = plate(horizontal ? 160 : 80, horizontal ? 80 : 160);
      doc.entities = doc.entities.filter(e => e.type !== 'circle');
      for (const x of [20, 140]) for (const y of [20, 60]) {
        doc.entities.push({ ...makeBaseProps(doc), type: 'circle', center: point(x, y), radius: 5 });
      }
      doc.layers.push({ ...doc.layers[0], name: 'Existing', locked: true });
      const add = (from: number, to: number, row: number) => doc.entities.push({
        ...makeBaseProps(doc), layer: 'Existing', type: 'dimension', dimType: 'linear', linearDir: dir,
        p1: point(from, 0), p2: point(to, 0), textPos: point((from + to) / 2, row),
      });
      const options = { strategy, textHeight: 2.5, layer: 'New', holes: false, centerMarks: false, overall: false };
      function check(row: number, review = false) {
        const original = structuredClone(doc.entities);
        const plan = autoDimensionDocument(doc, options);
        const created = dims(plan.doc).filter(d => d.layer === 'New' && d.linearDir === dir);
        expect(created).toHaveLength(1);
        expect(plan.quality?.unresolved.includes(created[0].id)).toBe(review);
        const g = computeDimensionGeometry(created[0], plan.doc);
        const start = strategy === 'chain' ? 20 : 0;
        expect(g.value).toBeCloseTo(140 - start);
        const axis = horizontal ? 'x' : 'y', normal = horizontal ? 'y' : 'x';
        expect(g.dimLineStart[axis]).toBeCloseTo(start);
        expect(g.dimLineEnd[axis]).toBeCloseTo(140);
        expect(g.dimLineStart[normal]).toBeCloseTo(row);
        expect(g.dimLineEnd[normal]).toBeCloseTo(row);
        expect(plan.doc.entities.slice(0, original.length)).toEqual(original);
        expect(plan.doc.layers.find(l => l.name === 'Existing')?.locked).toBe(true);
        expect(autoDimensionDocument(plan.doc, options).added).toBe(0);
      }
      add(20, 0, -25);
      check(-10);
      doc.entities.pop();
      add(20, 0, -10); // Reversed endpoints. A chain may still start at 20.
      check(strategy === 'chain' ? -10 : -17.5);
      add(0, 160, -17.5);
      check(strategy === 'chain' ? -10 : 90);
      add(0, 20, 90);
      check(strategy === 'chain' ? -10 : 97.5);
      add(0, 160, 97.5); // Both inside rows full: never fall back onto the first arrow.
      check(strategy === 'chain' ? -10 : -25, strategy !== 'chain');
    });
  }

  it('requires the outline before using hole positions as part dimensions', () => {
    const doc = plate(160, 80);
    for (const holes of [doc.entities.slice(1, 2), doc.entities.slice(1)]) {
      const selection = new Set(holes.map(e => e.id));
      const plan = autoDimensionDocument(doc, { strategy: 'auto', selection });
      expect(plan.overall).toBeNull();
      expect(plan.doc).toBe(doc);
      const pick = startSmartDim(doc, selection).nextState!;
      expect(pick.mode).toBe('SELECT');
      expect(pick.prompt).toMatch(/outline/i);
      expect(pick.entityIds).toEqual([...selection]);
      expect(pick.pendingEntities).toBeUndefined();
      const complete = handleCommandPoint(pick, {x: 80, y: 0}, doc, 0.1).nextState!;
      const preview = handleCommandInput(complete, 'DONE', doc, null, 0.1).nextState!;
      expect(preview.mode).toBe('auto');
      const applied = smartDimInput(preview, 'APPLY', doc).docPatch!(doc);
      const values = dims(applied).map(e => Number(computeDimensionGeometry(e, applied).value.toFixed(6)));
      expect(values).toEqual(expect.arrayContaining([160, 80, 10]));
    }
  });

  it('does not use a partial edge plus holes as the outline of an exploded plate', () => {
    const doc = plate(120,80);
    doc.entities.shift();
    const corners = [{x:0,y:0},{x:120,y:0},{x:120,y:80},{x:0,y:80}];
    corners.forEach((p1,i) => doc.entities.push({ ...makeBaseProps(doc), type: 'line', p1, p2: corners[(i+1)%4] }));
    const selection = new Set(doc.entities.slice(0,5).map(e => e.id));
    const plan = () => autoDimensionDocument(doc, { strategy:'auto', selection });
    expect(plan().overall).toBeNull();
    for (const e of doc.entities) selection.add(e.id);
    expect(plan().overall).toEqual({width:120, height:80});
  });

  it('never infers an outline around several separate circles in a raw file', async () => {
    const doc = plate(120, 80);
    doc.entities.shift();
    const mgr = new AgentSessionManager();
    mgr.setSessionDocument('default', doc, { resetHistory: true });
    for (const planOnly of [true, false]) {
      const result = await executeAgentTool(mgr, 'cad_auto_dimension', { planOnly });
      expect(result.ok).toBe(false);
      expect(result.summary).toMatch(/outline/i);
      expect(mgr.getDocument().entities).toEqual(doc.entities);
    }
  });

  it('accepts Done, Enter, All and drag while Window is awaiting either corner', () => {
    const doc = plate(120, 80);
    const input = (s: Parameters<typeof handleCommandInput>[0], key: string) =>
      handleCommandInput(s, key, doc, null, 0.1).nextState!;
    const pick = input(startSmartDim(doc, new Set()).nextState!, 'PICK');
    const window = input(pick, 'W');
    for (const state of [window, handleCommandPoint(window, {x:-10, y:-10}, doc, 0.1).nextState!]) {
      for (const key of ['DONE', '']) {
        expect(input(state, key).mode).toBe('SELECT');
        expect(input({...state, entityIds: [doc.entities[0].id]}, key).mode).toBe('auto');
      }
      const all = input(state, 'ALL');
      expect(all.mode).toBe('SELECT');
      expect(all.points).toEqual([]);
      expect(all.entityIds).toHaveLength(5);
    }
    const drag = handleCommandPoint(window, {x:-10,y:-10}, doc, 0.1, {selectBoxTo: {x:130,y:90}});
    expect(drag.selection?.size).toBe(5);
    expect(drag.nextState?.mode).toBe('SELECT');
  });

  it('keeps centre marks out of the open contour report without hiding a loose cut', () => {
    const made = autoDimensionDocument(plate(120,80), {strategy: 'auto'}).doc;
    for (const doc of [made, parseDxf(writeDxf(made))]) {
      const loose = () => runPreExportCheck(doc).find(c => c.key === 'openEnds')!;
      expect(loose().count).toBe(0);
      // kontrol-foer-eksport-laser-01: the check reads layers like Laser Studio, which does not cut layer CENTER, so a
      // solid line there is no open end; the same loose line on a cut layer still is.
      const onCenter = { ...makeBaseProps(doc), type: 'line' as const, layer: 'CENTER', linetype: 'CONTINUOUS' as const,
        p1: {x:4,y:4}, p2: {x:31,y:9} };
      doc.entities.push(onCenter);
      expect(loose().count).toBe(0);
      const cut = { ...makeBaseProps(doc), type: 'line' as const, layer: '0', linetype: 'CONTINUOUS' as const,
        p1: {x:4,y:4}, p2: {x:31,y:9} };
      doc.entities.push(cut);
      expect(loose().count).toBe(2);
      expect(loose().entityIds).toEqual([cut.id]);
    }
  });

  it('starts extension strokes beyond the centre marks, including after DXF export', () => {
    const made = autoDimensionDocument(plate(120,80), {strategy: 'chain'}).doc;
    for (const doc of [made, parseDxf(writeDxf(made))]) {
      for (const d of dims(doc).filter(e => e.dimType === 'linear')) {
        const g = computeDimensionGeometry(d, doc);
        for (const p of [g.ext1Start!, g.ext2Start!]) {
          for (const hole of doc.entities) if (hole.type === 'circle') {
            expect(Math.hypot(p.x - hole.center.x, p.y - hole.center.y)).toBeGreaterThan(hole.radius);
          }
        }
      }
    }
  });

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

describe('External radial labels', () => {
  it('connects each outside label to the rim without moving its measured points', () => {
    const doc = createBlankDocument();
    for (const dimType of ['radius', 'diameter'] as const) {
      for (const textPos of [{ x: 80, y: 20 }, { x: -55, y: 110 }, { x: 0, y: -70 }, { x: 6, y: 0 }]) {
        const d: DimensionEntity = { ...makeBaseProps(doc), type: 'dimension', dimType,
          p1: { x: 0, y: 0 }, p2: { x: 15, y: 0 }, textPos };
        const before = structuredClone(d);
        const g = computeDimensionGeometry(d, doc, true);
        expect(computeDimensionGeometry(d, doc).ext1End).toBeUndefined();
        expect(d).toEqual(before);
        expect(g.value).toBe(dimType === 'radius' ? 15 : 30);
        expect(g.textPoint).toEqual(textPos);
        const len = Math.hypot(textPos.x, textPos.y);
        if (len < 15) {
          expect(g.ext1End).toBeUndefined();
          continue;
        }
        expect(g.ext1Start).toEqual(g.dimLineEnd);
        expect(Math.hypot(g.dimLineEnd.x, g.dimLineEnd.y)).toBeCloseTo(15, 8);
        const end = g.ext1End!;
        expect(end.x * textPos.y - end.y * textPos.x).toBeCloseTo(0, 8);
        expect(Math.hypot(end.x, end.y)).toBeGreaterThan(15);
        expect(Math.hypot(end.x, end.y)).toBeLessThan(len);
      }
    }
  });
});
