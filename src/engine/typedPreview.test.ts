import { describe, expect, it } from 'vitest';
import { createBlankDocument, getAllBuiltInSymbols, makeBaseProps, withTypedCommaMode, type TypedCommaMode } from '@core/index';
import { createPlaceBlockCommandState, startCommand, handleCommandPoint, handleCommandInput, type ActiveCommandState } from './commandRunner';
import { cursorFieldDraft } from './cursorEntry';
import { typedPointMarker } from '../libs/renderer/canvasRenderer';
import { computeCommandPreviewInSpace, startCommandInSpace, handleCommandInputInSpace } from './paperCommands';

const cursor = { x: 13, y: 24 };
const doc = createBlankDocument();
const line = { ...makeBaseProps(doc), type: 'line' as const, p1: { x: 10, y: 20 }, p2: cursor };
doc.entities = [line];
function command(name: string, ...args: string[]) {
  let state = startCommand(name, doc, new Set([line.id])).nextState!;
  for (const raw of args) state = handleCommandInput(state, raw, doc, cursor, 0).nextState!;
  return state;
}
const preview = (state: ActiveCommandState, draft: string, commaMode: TypedCommaMode | null = null) =>
  computeCommandPreviewInSpace(state, cursor, doc, undefined, { draft, commaMode });

describe('Typed command preview', () => {
  it.each(['1200,300', '@50<30', '@4,7', '15', '12,5;4,5', '#3;5'])('LINE %s matches Enter before changing anything', raw => {
    const state = command('LINE', '10,20');
    const before = structuredClone({ doc, state });
    const ghost = preview(state, raw);
    expect({ doc, state }).toEqual(before);
    const entered = handleCommandInput(state, raw, doc, cursor, 0).docPatch!(doc).entities.at(-1)!;
    expect(ghost.entities[0]).toMatchObject({ type: 'line', p2: entered.type === 'line' && entered.p2 });
    expect(ghost.typedPoint).toEqual(entered.type === 'line' && entered.p2);
  });
  it('distinguishes a first point, a direct distance, and an unfinished value', () => {
    expect(preview(command('LINE'), '12').typedPoint).toBeUndefined();
    expect(preview(command('LINE'), '1,2').typedPoint).toEqual({ x: 1, y: 2 });
    const state = command('LINE', '10,20');
    for (const raw of ['', '12,', '@', '@2<', 'R', '5;', '<45']) {
      expect(preview(state, raw).entities[0]).toMatchObject({ p2: cursor });
      expect(preview(state, raw).typedPoint).toBeUndefined();
    }
    expect(preview(state, '12,5', 'decimal').typedPoint).toEqual({ x: 17.5, y: 30 });
    expect(preview(state, '12,5', 'separator').typedPoint).toEqual({ x: 12, y: 5 });
  });
  it('uses the restored base and final point for FROM and M2P', () => {
    for (const [modifier, raw, end] of [['FROM','4,6',{ x: 24, y: 36 }], ['M2P','4,6',{ x: 12, y: 18 }]] as const) {
      const state = command('LINE', '10,20', modifier, '20,30');
      expect(preview(state, raw).entities[0]).toMatchObject({ p1: line.p1, p2: end });
    }
  });
  it('waits for the comma question and previews a radius or diameter as a size', () => {
    const state = command('CIRCLE','10,20');
    expect(preview(state, '12,5').typedPoint).toBeUndefined();
    expect(preview(state, '12,5', 'decimal').entities[0]).toMatchObject({ radius: 12.5 });
    expect(preview(command('CIRCLE','10,20','D'), '40').entities[0]).toMatchObject({ radius: 20 });
  });
  it.each(['MOVE','COPY','MIRROR','ROTATE','SCALE'])('%s uses the command target', name => {
    const state = command(name, '10,20');
    const raw = name === 'ROTATE' ? '90' : name === 'SCALE' ? '2' : '100,20';
    const ghost = preview(state, raw);
    expect(ghost.typedPoint).toBeDefined();
    if (name === 'MIRROR') {
      expect(ghost.entities[0]).toMatchObject({ p2: { x: 13, y: 16 } });
      return;
    }
    const result = withTypedCommaMode('separator', () => handleCommandInput(state, raw, doc, cursor, 0)).result;
    const entity = result.docPatch!(doc).entities.at(-1)!;
    expect(ghost.entities[0]).toMatchObject({ type: 'line', p2: entity.type === 'line' && entity.p2 });
  });
});

describe('Typed targets across drawing spaces and editors', () => {
  it('uses the same cursor fields for coordinates, signed width and height, angles and undecided commas', () => {
    const rect = command('RECTANG', '10,20');
    const field = (state: ActiveCommandState, d: string, a: string, mode: TypedCommaMode | null = null) =>
      preview(state, cursorFieldDraft(state, doc, cursor, d, a, mode), mode).typedPoint;
    expect(field(rect, '50', '-30')).toEqual({ x: 60, y: -10 });
    expect(field(rect, '50,5', '')).toBeUndefined();
    expect(field(rect, '50,5', '', 'separator')).toEqual({ x: 50, y: 5 });
    expect(field(rect, '50,5', '20,25', 'decimal')).toEqual({ x: 60.5, y: 40.25 });
    expect(field(rect, '50,', '')).toBeUndefined();
    const pline = command('PLINE', '10,20');
    expect(field(pline, '50', '30')?.y).toBeCloseTo(45);
    expect(field(pline, '@4;15', '')).toEqual({ x: 14, y: 35 });
    expect(field(pline, '100', '90')?.y).toBeCloseTo(120);
  });

  it('uses drawing units, the UCS and the last snapped direction even after leaving the canvas', () => {
    const drawing = createBlankDocument('Part', 'in');
    drawing.ucs = { origin: { x: 5, y: 6 }, rotation: Math.PI / 2 };
    const state = command('LINE','10,20');
    for (const raw of ['6-3/4', '3;4', '@4;3', '@6-3/4<30', '*3;4']) {
      const alongGuide = { x: 10, y: 100 };
      const target = computeCommandPreviewInSpace(state, null, drawing, undefined, { draft: raw, draftCursor: alongGuide });
      const end = handleCommandInput(state, raw, drawing, alongGuide, 0).docPatch!(drawing).entities.at(-1)!;
      expect(target.typedPoint).toEqual(end.type === 'line' && end.p2);
    }
    expect(preview(command('LINE','10,20','<45'), '5').typedPoint).toBeUndefined();
  });

  it.each([
    ['PLINE', ['10,20'], '30;50'], ['RECTANG', ['10,20'], '1200;300'],
    ['ARC', ['10,20','30,40'], '50;20'], ['ARC', ['CSA','0,0','10,0'], '90'],
    ['STRETCH', ['14,25','12,23','0,0'], '@2;4'], ['DIMLINEAR', ['10,20','13,24'], '20;60'],
    ['ROTATE', ['10,20','R','30'], '90'], ['SCALE', ['10,20','R','4'], '12'],
  ] as const)('shows the actual %s geometry', (name, args, raw) => {
    const state = command(name, ...args);
    const ghost = preview(state, raw);
    expect(ghost.typedPoint).toBeDefined();
    const result = handleCommandInput(state, raw, doc, cursor, 0);
    const actual = result.docPatch?.(doc).entities.at(-1);
    const e = ghost.entities[0];
    expect(e).toBeDefined();
    if (e.type === 'polyline' && name === 'PLINE') expect(e.vertices.at(-1)).toMatchObject({ x: 30, y: 50 });
    else if (e.type === 'polyline') expect(actual).toMatchObject({ vertices: e.vertices });
    else if (e.type === 'arc') expect(actual).toMatchObject({ center: e.center, radius: e.radius, endAngle: e.endAngle });
    else if (e.type === 'line') expect(actual).toMatchObject({ p1: e.p1, p2: e.p2 });
    else if (e.type === 'dimension') expect(actual).toMatchObject({ p1: e.p1, p2: e.p2, textPos: e.textPos });
    else throw Error(e.type);
  });

  it.each([false, true])('previews the typed OFFSET side (preselected: %s)', preselected => {
    const start = startCommand('OFFSET', doc, new Set(preselected ? [line.id] : [])).nextState!;
    const afterDistance = handleCommandInput(start, '5', doc, cursor, 0).nextState!;
    const state = preselected ? afterDistance : handleCommandPoint(afterDistance, line.p1, doc, 0.1).nextState!;
    expect(state.entityIds).toEqual([line.id]);
    const ghost = preview(state, '100;20');
    expect(ghost.typedPoint).toEqual({ x: 100, y: 20 });
    expect(ghost.entities).toHaveLength(1);
    const e = ghost.entities[0];
    expect(e).toMatchObject({ type: 'line', p1: { x: 14, y: 17 }, p2: { x: 17, y: 21 } });
    if (e.type === 'line') expect(handleCommandInput(state, '100;20', doc, cursor, 0).docPatch!(doc).entities.at(-1))
      .toMatchObject({ p1: e.p1, p2: e.p2 });
  });

  it('INSERT and a library door use the placed position, including adjustment on a wall', () => {
    const block = getAllBuiltInSymbols().find(x => x.id === 'DOOR-SINGLE-90')!.block;
    const wall = command('MLINE', '0,0', '6000,0');
    const plan = handleCommandInput(wall, '', doc, cursor, 0).docPatch!(doc);
    for (const fromSymbolLibrary of [false, true]) {
      const state = { ...createPlaceBlockCommandState(block.name, 10, 10, 0, block), fromSymbolLibrary };
      const ghost = computeCommandPreviewInSpace(state, cursor, plan, undefined, { draft: '1500;70' });
      const placed = handleCommandInput(state, '1500;70', plan, cursor, 0).docPatch!(plan).entities.find(e => e.type === 'insert');
      expect(placed?.position).toBeDefined();
      expect(ghost.typedPoint).toEqual(placed?.position);
      expect(ghost.entities[0]).toMatchObject({ type: 'insert', position: placed?.position, rotation: placed?.rotation });
    }
  });

  it('keeps paper coordinates independent of the model UCS and of the mouse', () => {
    const paper = createBlankDocument();
    paper.activeSpace = paper.layouts[0].id;
    paper.ucs = { origin: cursor, rotation: Math.PI / 2 };
    const first = startCommandInSpace('LINE', paper, new Set()).nextState!;
    const state = handleCommandInputInSpace(first,'10;20',paper,cursor,0).nextState!;
    const entered = handleCommandInputInSpace(state,'@30;50',paper,cursor,0).docPatch!(paper);
    for (const p of [cursor, null, line.p1]) {
      const ghost = computeCommandPreviewInSpace(state,p,paper,undefined,{ draft: '@30;50' });
      expect(ghost.typedPoint).toEqual({ x: 40, y: 70 });
      expect(entered.layouts[0].paperEntities?.at(-1)).toMatchObject({ p2: ghost.typedPoint });
    }
  });

  it('points to off-screen targets from the pane centre, including diagonals', () => {
    expect(typedPointMarker(cursor, 500, 300)).toEqual({ ...cursor, angle: null });
    expect(typedPointMarker({ x: 1250, y: 150 }, 500, 300)).toEqual({ x: 486, y: 150, angle: 0 });
    const arrow = typedPointMarker({ x: -250, y: -350 }, 500, 300);
    expect(arrow.y).toBeCloseTo(14);
    expect(arrow.x).toBeCloseTo(114);
    expect(arrow.angle).toBeCloseTo(-3 * Math.PI / 4);
  });
});
