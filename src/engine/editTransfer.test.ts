import { commandPrompt } from '@core/commandDisplay';
import { editConflict } from './contourTransfer';
import { loadAppLanguage, SUPPORTED_APP_LANGUAGES } from '@core/i18n';
import { commandOutcomeText } from '@core/commandOutcomeText';
import { expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, scaleEntity, type CadDocument, type CadEntity, type PolylineEntity } from '@core/index';
import { syncAssociativeDimensions, syncAssociativeHatches, pruneOrphanedConstraints } from '@parametric/index';
import { applyLaserCleanupToDocument, cleanDocumentForLaser, getDefaultLaserProfile } from '../libs/laser/laserCleanup';
import { deserializeProject, serializeProject } from '@export/projectIO';
import { exportDocumentToPdf } from '@export/pdfExporter';
import { parseDxf, writeDxf } from '@dxf/index';
import { startCommand, handleCommandInput, handleCommandPoint } from './commandRunner';

const p = (x: number, y = 0) => ({ x, y });
const corners = [p(0), p(100), p(100, 60), p(0, 60)];
const meta = { groupId: 'plate', url: 'https://example.org/plate', cutListMeta: { partName: 'Plate', quantity: 1 } };
function plate(kind: 'edges' | 'closed' | 'open' = 'edges') {
  const d = createBlankDocument('Plate', 'mm');
  const base = makeBaseProps(d);
  const closed = kind === 'closed';
  const pl: PolylineEntity = { ...base, ...meta, id: 'a', type: 'polyline', vertices: closed ? corners : corners.slice(0, 2), closed };
  const edges = corners.map((pt, i): CadEntity => ({ ...base, ...meta, type: 'line', id: 'abcd'[i], p1: pt, p2: corners[(i + 1) % 4] }));
  d.entities = kind === 'edges' ? edges : closed ? [pl] : [pl, ...edges.slice(1)];
  const ids = d.entities.map(e => e.id);
  d.entities.push({ ...makeBaseProps(d), type: 'dimension', dimType: 'linear', p1: p(0), p2: p(100), textPos: p(50, -20),
    assocRef1: kind === 'edges' ? { entityId: 'a', pointRole: 'p1' } : { entityId: 'a', pointRole: 'vertex', vertexIndex: 0 },
    assocRef2: kind === 'edges' ? { entityId: 'a', pointRole: 'p2' } : { entityId: 'a', pointRole: 'vertex', vertexIndex: 1 } },
  { ...makeBaseProps(d), type: 'hatch', pattern: 'ANSI31', scale: 1, angle: 0, loops: [corners],
    ...(closed ? { associativeIds: ids } : { associativeLoopGroups: [ids] }) });
  d.constraints = [{ id: 'lock', kind: 'fix', category: 'geometric', entityIds: ['a'] },
    { id: 'length', kind: 'distance', category: 'dimensional', entityIds: ['a'], pointIndices: [0, 1], targetValue: 100 }];
  return d;
}
function click(d: CadDocument, cmd: string, a: ReturnType<typeof p>, b?: ReturnType<typeof p>) {
  let state = startCommand(cmd, d, new Set()).nextState!;
  if (cmd === 'LENGTHEN') state = handleCommandInput(state, '10', d, null, 2).nextState!;
  const res = handleCommandPoint(state, a, d, 0.1);
  return b && res.nextState ? handleCommandPoint(res.nextState, b, d, 0.1) : res;
}
const edgesOf = (d: CadDocument) => d.entities.filter(e => ['line', 'polyline', 'arc'].includes(e.type));
function apply(d: CadDocument, cmd: string) {
  const ids = new Set(edgesOf(d).map(e => e.id));
  if (cmd === 'LASERCLEAN') return applyLaserCleanupToDocument(d, cleanDocumentForLaser(d, getDefaultLaserProfile(), { scopeIds: ids }));
  const res = startCommand(cmd, d, ids);
  const edit = cmd === 'PEDIT' ? handleCommandInput(res.nextState!, 'J', d, null, 2) : res;
  expect(edit.pushUndo, edit.logs?.join(' ')).toBe(true);
  return edit.docPatch!(d);
}

for (const preselect of [false, true]) {
  it('BREAKATPOINT releases a hatch when the two new ends coincide (preselected: ' + preselect + ')', () => {
    const d = plate('closed');
    const pl = d.entities[0] as PolylineEntity;
    pl.width = 2;
    pl.vertices = [p(0), p(80), p(80, 30), p(40, 30), p(40, 60), p(0, 60)];
    d.constraints = [];
    const dim = d.entities.find(e => e.type === 'dimension')!;
    dim.p1 = p(0, 60);
    dim.p2 = p(40, 60);
    dim.assocRef1!.vertexIndex = 5;
    dim.assocRef2!.vertexIndex = 4;
    const fill = d.entities.find(e => e.type === 'hatch')!;
    fill.loops = [pl.vertices];
    let state = startCommand('BREAKATPOINT', d, new Set(preselect ? [pl.id] : [])).nextState!;
    if (!preselect) state = handleCommandPoint(state, p(40), d, 0.1).nextState!;
    const edit = handleCommandPoint(state, p(40), d, 0.1);
    const saved = deserializeProject(serializeProject(edit.docPatch!(d)));
    const edge = saved.entities[0] as PolylineEntity;
    expect(edge).toMatchObject({ ...meta, closed: false, width: 2 });
    expect(edge.vertices[0]).toEqual(edge.vertices.at(-1));
    const hatch = saved.entities.find(e => e.type === 'hatch')!;
    expect(hatch.loops).toEqual(fill.loops);
    expect.soft(hatch.associativeIds).toBeUndefined();
    expect.soft(edit.outcome).toMatchObject({ tone: 'warn', persistent: true, summary: expect.stringMatching(/fill/i) });
    expect(fill.associativeIds).toEqual([pl.id]);
    const scaled = syncAssociativeHatches(syncAssociativeDimensions({ ...saved,
      entities: saved.entities.map(e => e === edge ? scaleEntity(e, p(0), 2) : e) }), saved);
    expect(scaled.entities.find(e => e.type === 'dimension')?.p2.x).toBe(80);
    expect(scaled.entities.find(e => e.type === 'hatch')?.loops).toEqual(fill.loops);
  });
}

it('LENGTHEN releases just the opened hatch boundary with a visible warning', () => {
  const d = plate();
  d.constraints = [];
  const hatch = d.entities.find(e => e.type === 'hatch')!;
  const edit = click(d, 'LENGTHEN', p(95));
  const result = edit.docPatch!(d).entities.find(e => e.type === 'hatch')!;
  expect(result.loops).toEqual(hatch.loops);
  expect(result.associativeLoopGroups).toBeUndefined();
  expect(edit.outcome).toMatchObject({ tone: 'warn', summary: expect.stringMatching(/fill/i) });
  expect(hatch.associativeLoopGroups).toEqual([['a', 'b', 'c', 'd']]);
});

it('PEDIT shows the Danish curve and direction choices with their shortcuts', async () => {
  await loadAppLanguage('da');
  const state = startCommand('PEDIT', plate('open'), new Set(['a'])).nextState!;
  expect(commandPrompt(state, 'da')).toContain('Tilpas buer (F)/Spline/Ret ud (D)/Vend retning (R)');
});

for (const reverse of [false, true]) {
  it('JOIN keeps the nominal dimension of a trimmed wall ' + (reverse ? 'backwards' : 'forwards'), () => {
    const d = plate('open');
    d.constraints = [];
    const pl = d.entities[0] as PolylineEntity;
    if (reverse) pl.vertices = [...pl.vertices].reverse();
    const dim = d.entities.find(e => e.type === 'dimension')!;
    dim.p2 = p(125);
    dim.assocRef2 = { entityId: 'a', pointRole: 'vertex', vertexIndex: 0, wallFraction: reverse ? -0.25 : 1.25 };
    const joined = deserializeProject(serializeProject(apply(d, 'JOIN')));
    const bound = syncAssociativeDimensions(joined).entities.find(e => e.type === 'dimension')!;
    expect(bound.p2.x).toBeCloseTo(125);
    expect(bound.assocRef2?.wallFraction).toBeDefined();
  });
}

it('FILLET gives the new arc the common properties even when neither circle is trimmed', () => {
  const d = createBlankDocument('Hubs', 'mm');
  d.settings.filletRadius = 60;
  d.entities = [
    { ...makeBaseProps(d), ...meta, type: 'circle', center: p(0), radius: 20 },
    { ...makeBaseProps(d), ...meta, type: 'circle', center: p(120, 30), radius: 12 },
  ];
  const edit = click(d, 'FILLET', p(0, 20), p(120, 42));
  expect(edit.docPatch!(d).entities[2]).toMatchObject({ type: 'arc', ...meta });
});

for (const cmd of ['EXPLODE', 'JOIN', 'PEDIT', 'LASERCLEAN']) {
  it(cmd + ' keeps the measured and locked edge and the fill on reload', () => {
    const d = plate(cmd === 'EXPLODE' ? 'closed' : cmd === 'PEDIT' ? 'open' : 'edges');
    if (cmd === 'PEDIT') {
      (d.entities[0] as PolylineEntity).width = 2;
      d.constraints = d.constraints!.slice(1);
    }
    const saved = deserializeProject(serializeProject(pruneOrphanedConstraints(apply(d, cmd))));
    const edges = edgesOf(saved);
    expect(edges).toHaveLength(cmd === 'EXPLODE' ? 4 : 1);
    for (const edge of edges) expect.soft(edge).toMatchObject(meta);
    if (cmd === 'PEDIT') expect.soft(edges[0]).toMatchObject({ width: 2 });
    expect.soft(saved.constraints?.some(c => c.kind === 'distance' && c.targetValue === 100)).toBe(true);
    expect.soft(saved.constraints?.filter(c => c.kind === 'fix')).toHaveLength(cmd === 'EXPLODE' ? 4 : cmd === 'PEDIT' ? 0 : 1);
    for (const c of saved.constraints ?? []) expect(c.entityIds.every(id => edges.some(e => e.id === id))).toBe(true);
    // Release the dimensional and geometric locks deliberately for the scaling check.
    const scaled = syncAssociativeHatches(syncAssociativeDimensions({ ...saved, constraints: [],
      entities: saved.entities.map(e => edges.includes(e) ? scaleEntity(e, p(0), 2) : e) }), saved);
    expect.soft(scaled.entities.find(e => e.type === 'dimension')?.p2.x).toBe(200);
    expect.soft(Math.max(...scaled.entities.find(e => e.type === 'hatch')!.loops[0].map(pt => pt.x))).toBe(200);
    const pdf = exportDocumentToPdf(scaled, { ...scaled.layouts[0], paperSize: 'A3', scale: 1, viewports: [], showTitleBlock: false });
    expect(new TextDecoder('latin1').decode(pdf).includes('200.00')).toBe(true);
    expect(edgesOf(parseDxf(writeDxf(scaled)))).toHaveLength(edges.length);
  });
}
it('JOIN refuses incompatible groups before changing the drawing', () => {
  const d = plate();
  d.entities[1].groupId = 'other';
  const res = startCommand('JOIN', d, new Set(['a', 'b']));
  expect(res.outcome).toMatchObject({ tone: 'warn', summary: expect.stringMatching(/group/i) });
  expect(res.docPatch).toBeUndefined();
});
for (const cmd of ['FILLET', 'CHAMFER']) {
  it(cmd + ' adds the corner to its group', () => {
    const d = plate();
    d.entities = d.entities.slice(0, 2);
    d.constraints = [];
    d.settings.filletRadius = d.settings.chamferDist1 = d.settings.chamferDist2 = 5;
    const r = click(d, cmd, p(80), p(100, 20));
    expect(r.docPatch!(d).entities[2]).toMatchObject({ groupId: 'plate' });
  });
}
for (const cmd of ['LENGTHEN', 'FILLET', 'TRIM', 'BREAK']) {
  it(cmd + ' makes the loss of a pinned endpoint visible', () => {
    const d = plate();
    d.entities = d.entities.slice(0, 2);
    d.settings.filletRadius = 5;
    d.constraints = [{ ...d.constraints![0], pointIndices: [1], anchorPoints: [p(100)] }];
    if (cmd === 'TRIM') d.entities[1] = { ...makeBaseProps(d), type: 'line', p1: p(70, -5), p2: p(70, 5) };
    const r = click(d, cmd, p(90), cmd === 'FILLET' ? p(100, 20) : cmd === 'BREAK' ? p(100) : undefined);
    expect(r.docPatch).toBeUndefined();
    expect(r.outcome?.summary ?? r.nextState?.notice).toMatch(/lock|fix|pin/i);
  });
}

it('translates every edit warning on the outcome bar', async () => {
  for (const lang of SUPPORTED_APP_LANGUAGES) {
    if (lang === 'en') continue;
    await loadAppLanguage(lang);
    for (const msg of Object.values(editConflict)) expect(commandOutcomeText('JOIN', msg, lang), lang).not.toBe(msg);
  }
});

it('JOIN retains the internal vertex of a fixed line in a collinear chain', () => {
  const d = plate();
  d.entities = [d.entities[0], { ...makeBaseProps(d), type: 'line', p1: p(140), p2: p(100) }];
  const next = apply(d, 'JOIN');
  expect(next.constraints?.[0]).toMatchObject({ pointIndices: [0, 1], anchorPoints: [p(0), p(100)] });
  expect(next.entities[0]).toMatchObject({ type: 'polyline', vertices: [p(0), p(100), p(140)] });
});

it('PEDIT explains why a fixed neighbour cannot be absorbed', () => {
  const d = plate('open');
  d.constraints![0].entityIds = ['b'];
  const state = startCommand('PEDIT', d, new Set(['a'])).nextState!;
  const result = handleCommandInput(state, 'J', d, null, 2);
  expect(result.docPatch).toBeUndefined();
  expect(result.outcome?.summary).toBe(editConflict.lock);
});

it('EXPLODE pins both copies of a fixed corner and warns about width', () => {
  const d = plate('closed');
  (d.entities[0] as PolylineEntity).width = 2;
  d.constraints = [{ ...d.constraints![0], pointIndices: [0], anchorPoints: [p(0)] }];
  const result = startCommand('EXPLODE', d, new Set(['a']));
  const next = result.docPatch!(d);
  expect(next.constraints).toHaveLength(2);
  expect(result.outcome?.summary).toBe(editConflict.width);
  expect(new Set(next.constraints!.map(c => c.entityIds[0])).size).toBe(2);
});

it('LENGTHEN still changes the free end', () => {
  const d = plate();
  d.entities = d.entities.slice(0, 1);
  d.constraints = [{ ...d.constraints![0], pointIndices: [0], anchorPoints: [p(0)] }];
  const next = click(d, 'LENGTHEN', p(90)).docPatch!(d);
  expect(next.entities[0]).toMatchObject({ p1: p(0), p2: p(110) });
  expect(next.constraints).toEqual(d.constraints);
});

it('BREAK keeps the width and part properties of both remaining pieces', () => {
  const d = plate('open');
  d.entities = [d.entities[0], d.entities[4]];
  (d.entities[0] as PolylineEntity).width = 2;
  d.constraints = [];
  const result = click(d, 'BREAK', p(25), p(75));
  const next = result.docPatch!(d);
  expect(edgesOf(next)).toHaveLength(2);
  for (const e of edgesOf(next)) expect(e).toMatchObject({ ...meta, width: 2 });
});

for (const cmd of ['FILLET', 'CHAMFER']) {
  it(cmd + ' keeps the composite hatch on the new corner', () => {
    const d = plate();
    d.constraints = [];
    d.settings.filletRadius = d.settings.chamferDist1 = d.settings.chamferDist2 = 5;
    const r = click(d, cmd, p(80), p(100, 20));
    const next = syncAssociativeHatches(r.docPatch!(d), d);
    const hatch = next.entities.find(e => e.type === 'hatch')!;
    expect(hatch.associativeLoopGroups?.[0]).toContain(next.entities.at(-1)!.id);
    expect(hatch.loops[0].some(q => q.x === 100 && q.y === 0)).toBe(false);
  });
}

it('LASERCLEAN refuses to merge owners instead of dropping a group', () => {
  const d = plate();
  d.entities[1].groupId = 'other';
  expect(apply(d, 'LASERCLEAN')).toBe(d);
});
