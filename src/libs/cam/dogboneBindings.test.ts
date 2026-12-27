import { describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, scaleEntity, translateEntity, type CadDocument, type DimensionEntity } from '@core/index';
import { pt } from '@geom/index';
import { parseDxf, writeDxf } from '@dxf/index';
import { deserializeProject, serializeProject } from '@export/projectIO';
import { bindDimensionAssociations, movesPinnedPoint, repairDimensionVertexRefs, solveConstraints, syncAssociativeDimensions, syncAssociativeHatches } from '@parametric/index';
import { commandPrompt } from '@core/commandDisplay';
import { loadAppLanguage, SUPPORTED_APP_LANGUAGES } from '@core/i18n';
import { handleCommandInput, handleCommandPoint, startCommand } from '../../engine/commandRunner';
import { analyzeCamContours, exportDocumentToGcode, planKerfToolpaths, applyKerfToolpathPlan } from './camOps';

function bracket(degrees = 90, reverse = false) {
  const d = createBlankDocument('L', 'mm');
  const v = [pt(0, 0), pt(100, 0), pt(100, 30), pt(40, 30), pt(40 + 30 / Math.tan(degrees * Math.PI / 180), 60), pt(0, 60)];
  if (reverse) v.reverse();
  d.entities = v.map((p1, i) => ({ ...makeBaseProps(d), type: 'line', p1, p2: v[(i + 1) % v.length] }));
  return d;
}

function relieve(doc: CadDocument, ...steps: string[]) {
  let r = startCommand('DOGBONE', doc, new Set([doc.entities[0].id]));
  for (const step of steps) r = handleCommandInput(r.nextState!, step, doc, null, 2);
  return r;
}
const reopen = (doc: CadDocument) => deserializeProject(serializeProject(doc));
const sync = (prev: CadDocument, doc: CadDocument) =>
  syncAssociativeHatches(syncAssociativeDimensions(repairDimensionVertexRefs(prev, doc)), prev);

describe('DOGBONE on attached edges', () => {
  it('keeps an associative dimension after reopening and scaling the outline alone', () => {
    const d = bracket();
    let dim = startCommand('DIMLINEAR', d, new Set());
    for (const p of [pt(0, 60), pt(40, 60), pt(20, 73)]) dim = handleCommandPoint(dim.nextState!, p, d, 0.01);
    const before = dim.docPatch!(d);
    const joined = reopen(sync(before, relieve(before, '6').docPatch!(before)));
    const after = sync(joined, { ...joined, entities: joined.entities.map(e => e.type === 'polyline' ? scaleEntity(e, pt(0, 0), 2) : e) });
    const label = after.entities.find(e => e.type === 'dimension')!;
    expect(label.p2.x - label.p1.x).toBeCloseTo(80);
  });

  it.each(['linear', 'aligned', 'ordinate', 'angular'] as const)('keeps the original sharp corner for %s', dimType => {
    const d = bracket();
    const dim: DimensionEntity = { ...makeBaseProps(d), type: 'dimension', dimType, p1: pt(40, 30), p2: pt(100, 30),
      p3: pt(40, 60), textPos: pt(50, 40), assocRef1: { entityId: d.entities[2].id, pointRole: 'p2' },
      assocRef2: { entityId: d.entities[2].id, pointRole: 'p1' }, assocRef3: { entityId: d.entities[3].id, pointRole: 'p2' } };
    d.entities.push(dim);
    const j = reopen(sync(d, relieve(d, '6').docPatch!(d)));
    const after = sync(j, { ...j, entities: j.entities.map(e => e.type === 'polyline' ? scaleEntity(e, pt(0, 0), 2) : e) });
    const label = after.entities.find(e => e.type === 'dimension')!;
    expect(label.p1.x).toBeCloseTo(80);
    expect(label.p1.y).toBeCloseTo(60);
    expect(label.p2.x).toBeCloseTo(200);
    expect(label.p3?.y).toBeCloseTo(120);
  });

  it('keeps a fixed wall fixed without locking unrelated vertices', () => {
    const d = bracket();
    const fix = handleCommandPoint(startCommand('GCFIX', d, new Set()).nextState!, pt(60, 30), d, 0.01);
    const before = fix.docPatch!(d);
    const joined = reopen(relieve(before, '6').docPatch!(before));
    expect(joined.constraints).toHaveLength(1);
    expect(joined.constraints![0].pointIndices).toHaveLength(2);
    expect(movesPinnedPoint(joined.constraints!, translateEntity(joined.entities[0], 100, 0))).toBe(true);
    expect(movesPinnedPoint(joined.constraints!, joined.entities[0])).toBe(false);
  });

  it('requires an explicit choice for a dimensional rule whose endpoint is cut away', () => {
    const d = bracket();
    d.constraints = [{ id: 'width', category: 'dimensional', kind: 'distance', targetValue: 60, entityIds: [d.entities[2].id] }];
    const ask = relieve(d, '6');
    expect(ask.docPatch).toBeUndefined();
    expect(ask.nextState?.prompt).toContain('60');
    expect(ask.nextState?.options[0].keyword).toBe('CANCEL');
    expect(relieve(d, '6', '').docPatch).toBeUndefined();
    expect(relieve(d, '6', 'CANCEL').docPatch).toBeUndefined();
    expect(relieve(d, '6', 'CONTINUE').docPatch!(d).constraints).toHaveLength(0);
    expect(d.entities).toHaveLength(6);
    expect(d.constraints).toHaveLength(1);
  });

  it('keeps an unchanged driving length, a trimmed wall direction and a perpendicular pair without asking', () => {
    const d = bracket();
    const [a, b, c] = d.entities.map(e => e.id);
    d.constraints = [
      { id: 'width', category: 'dimensional', kind: 'distance', targetValue: 100, entityIds: [a] },
      { id: 'dir', category: 'geometric', kind: 'horizontal', entityIds: [c] },
      { id: 'turn', category: 'geometric', kind: 'perpendicular', entityIds: [b, c] },
      { id: 'projected', category: 'dimensional', kind: 'verticalDist', targetValue: 0, entityIds: [c] },
    ];
    const joined = reopen(relieve(d, '6').docPatch!(d));
    expect(joined.constraints?.map(c => c.pointIndices)).toEqual([[0, 1], [2, 3], [1, 2], [2, 3]]);
    expect(solveConstraints(joined).converged).toBe(true);
  });

  it.each(['radius', 'diameter', 'jogged', 'arcLength'] as const)('maps %s to the arc, even with reversed traversal', dimType => {
    const d = bracket();
    const arc = { ...makeBaseProps(d), type: 'arc' as const, center: pt(20, 60), radius: 20,
      startAngle: Math.PI, endAngle: 0, clockwise: true };
    d.entities[4] = arc;
    const dim: DimensionEntity = { ...makeBaseProps(d), type: 'dimension', dimType, p1: arc.center, p2: pt(0, 60),
      p3: dimType === 'arcLength' ? pt(40, 60) : undefined, textPos: pt(20, 85) };
    d.entities.push(bindDimensionAssociations(dim, d, 0.01, arc.id));
    const j = reopen(sync(d, relieve(d, '6').docPatch!(d)));
    const after = sync(j, { ...j, entities: j.entities.map(e => e.type === 'polyline' ? scaleEntity(e, pt(0, 0), 2) : e) });
    const label = after.entities.find(e => e.type === 'dimension')!;
    expect(label.p1.x).toBeCloseTo(40);
    expect(label.p1.y).toBeCloseTo(120);
    expect(label.p2.x).toBeCloseTo(0);
    if (dimType === 'arcLength') expect(label.p3?.x).toBeCloseTo(80);
  });

  it('leaves an inside corner on an arc intact and says why', () => {
    const d = bracket();
    d.entities[3] = { ...makeBaseProps(d), type: 'arc', center: pt(60, 45), radius: 25,
      startAngle: Math.atan2(-15, -20), endAngle: Math.atan2(15, -20), clockwise: true };
    for (const style of ['TBONE', 'DOGBONE']) {
      const r = relieve(d, style, '6');
      expect(r.docPatch).toBeUndefined();
      expect(r.logs?.join(' ')).toContain('arcs');
    }
  });

  it('carries links, cut list entries and styles on separate pieces when they conflict', () => {
    const d = bracket();
    d.entities[0].url = 'https://example.org/a';
    d.entities[1].url = 'https://example.org/b';
    d.entities[1].color = '#112233';
    d.entities[1].cutListMeta = { partName: 'leg' };
    const j = reopen(relieve(d, '6').docPatch!(d));
    expect(j.entities[0].url).toBe(d.entities[0].url);
    expect(j.entities[1]).toMatchObject({ url: d.entities[1].url, color: '#112233', cutListMeta: { partName: 'leg' } });
    expect(analyzeCamContours(j).contours).toHaveLength(1);
    expect(startCommand('DOGBONE', j, new Set([j.entities[0].id])).nextState).toBeNull();
  });

  it('explains which style wins when joining mixed layers and colors', () => {
    const d = bracket();
    d.layers.push({ ...d.layers[0], name: 'Walls' });
    d.entities[3].layer = 'Walls';
    d.entities[4].color = '#112233';
    const r = relieve(d, '6');
    expect(r.logs?.join(' ')).toContain('layer, color and line style');
    expect(r.docPatch!(d).entities[0].layer).toBe(d.entities[0].layer);
  });

  it('keeps references to the original loose pieces when applying and reapplying kerf', () => {
    const d = bracket();
    d.entities[3].groupId = 'top';
    d.constraints = [{ id: 'keep', category: 'geometric', kind: 'fix', entityIds: [d.entities[3].id] }];
    const ref = { entityId: d.entities[3].id, pointRole: 'p1' as const };
    d.entities.push({ ...makeBaseProps(d), type: 'dimension', dimType: 'aligned', p1: pt(40, 30), p2: pt(40, 60),
      textPos: pt(50, 45), assocRef1: ref, assocRef2: { ...ref, pointRole: 'p2' } });
    const kerf = (doc: CadDocument) => applyKerfToolpathPlan(doc, planKerfToolpaths(doc, undefined, 6));
    const after = reopen(kerf(kerf(d)));
    expect(after.entities.filter(e => e.camKerf)).toHaveLength(1);
    expect(after.entities.filter(e => !e.camKerf)).toEqual(reopen(d).entities);
    expect(after.constraints).toEqual(d.constraints);
  });

  it('updates the associative hatch and keeps the hole when the outline changes', () => {
    const d = bracket();
    const outer = analyzeCamContours(d).contours[0].entity;
    const hole = { ...makeBaseProps(d), type: 'circle' as const, radius: 3, center: pt(10, 10) };
    const before = { ...d, entities: [outer, hole] };
    const filled = startCommand('HATCH', before, new Set([outer.id, hole.id])).docPatch!(before);
    const r = startCommand('DOGBONE', filled, new Set([outer.id]));
    const j = sync(filled, handleCommandInput(r.nextState!, '6', filled, null, 2).docPatch!(filled));
    const hatch = j.entities.find(e => e.type === 'hatch')!;
    expect(hatch.associativeIds).toEqual([outer.id, hole.id]);
    expect(hatch.loops[0].length).toBeGreaterThan(7);
    expect(hatch.loops).toHaveLength(2);
  });

  it('shows both decisions in the UI language and defaults to no change', async () => {
    const d = bracket(45);
    d.constraints = [{ id: 'width', category: 'dimensional', kind: 'distance', targetValue: 60, entityIds: [d.entities[2].id] }];
    for (const r of [relieve(d, 'TBONE', '6'), relieve(d, 'TBONE', '6', 'DOGBONE')]) {
      expect(r.nextState?.options[0].keyword).toBe('CANCEL');
      for (const lang of SUPPORTED_APP_LANGUAGES) {
        await loadAppLanguage(lang);
        const prompt = commandPrompt(r.nextState!, lang);
        if (lang !== 'en') expect(prompt, lang).not.toBe(r.nextState!.prompt);
        expect(prompt).not.toContain('{rules}');
      }
    }
  });

  it('keeps the two groups independently movable through DXF while CAM sees one part', () => {
    const d = bracket();
    d.entities.forEach((e, i) => { e.groupId = i < 3 ? 'bottom' : 'top'; });
    for (const [groupId, center] of [['bottom', pt(10, 10)], ['top', pt(12, 48)]] as const)
      d.entities.push({ ...makeBaseProps(d), type: 'circle', groupId, center, radius: 3 });
    const j = reopen(relieve(d, '6').docPatch!(d));
    expect(analyzeCamContours(j).contours.map(c => c.depth).sort()).toEqual([0, 1, 1]);
    for (const dx of [j, parseDxf(writeDxf(j), 'L.dxf')]) {
      const holes = dx.entities.filter(e => e.type === 'circle');
      expect(holes[0].groupId).not.toEqual(holes[1].groupId);
      for (const hole of holes) {
        const members = dx.entities.filter(e => e.groupId === hole.groupId);
        expect(members.some(e => e.type === 'polyline')).toBe(true);
        const moved = { ...dx, entities: dx.entities.map(e => members.includes(e) ? translateEntity(e, 100, 0) : e) };
        const centers = parseDxf(writeDxf(moved), 'moved.dxf').entities.filter(e => e.type === 'circle').map(e => e.center.x);
        expect(centers).toContain(hole.center.x + 100);
        expect(centers).toContain(holes.find(h => h !== hole)!.center.x);
      }
    }
  });
});

// Read back the rounded NC moves, including intermediate points on circular cuts.
function cornerError(nc: string) {
  let x = 0, y = 0, best = Infinity;
  for (const m of nc.matchAll(/^G([0123]) X([-\d.]+) Y([-\d.]+)(?: I([-\d.]+) J([-\d.]+))?/gm)) {
    const [, g, u, v, i, j] = m.map(Number);
    const sample = (a: number, b: number) => { best = Math.min(best, Math.hypot(a - 40, b - 30)); };
    if (g === 1) {
      const a = u - x, b = v - y;
      const t = Math.max(0, Math.min(1, ((40 - x) * a + (30 - y) * b) / (a * a + b * b || 1)));
      sample(x + t * a, y + t * b);
    } else if (g >= 2) {
      const cx = x + i, cy = y + j, r = Math.hypot(i, j), start = Math.atan2(-j, -i);
      let sweep = Math.atan2(v - cy, u - cx) - start;
      if (g === 2 && sweep >= 0) sweep -= 2 * Math.PI;
      if (g === 3 && sweep <= 0) sweep += 2 * Math.PI;
      for (let k = 0; k <= 2048; k++) {
        const a = start + sweep * k / 2048;
        sample(cx + r * Math.cos(a), cy + r * Math.sin(a));
      }
    }
    x = u; y = v;
  }
  return best - 3;
}

describe.each([false, true])('T-bone, reversed = %s', reverse => {
  it.each([30, 45, 56.309932474, 90, 120])('clears %d degrees to 0.005 mm or offers dog-bone first', angle => {
    const d = bracket(angle, reverse);
    let r = relieve(d, 'TBONE', '6');
    if (angle < 90) {
      expect(r.docPatch).toBeUndefined();
      expect(r.nextState?.options.some(o => o.keyword === 'DOGBONE')).toBe(true);
      r = relieve(d, 'TBONE', '6', 'DOGBONE');
    }
    const joined = reopen(r.docPatch!(d));
    expect(joined.entities[0].camDogbone?.style).toBe(angle < 90 ? 'dogbone' : 'tbone');
    const k = applyKerfToolpathPlan(joined, planKerfToolpaths(joined, undefined, 6));
    const ids = k.entities.filter(e => e.camKerf).map(e => e.id);
    expect(ids).toHaveLength(1);
    const nc = exportDocumentToGcode(k, ids, { units: 'mm', cutDepth: 1, stepDown: 1, arcs: true, toolDiameter: 6 });
    expect(Math.abs(cornerError(nc.gcode))).toBeLessThan(0.005);
  });
});
