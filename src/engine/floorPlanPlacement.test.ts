import { applyEntityGripMove, stretchEntity } from '@core/entityOps';
import { applyDynamicGripAction } from '@core/blockOps';
import { applyUnlinkedDimensionLinks, detectUnlinkedDimensionsAfterEdit } from '@core/unlinkedDimensionGuard';
import { dimensionAssociationsLostOnSave } from '@core/dimensionAssociation';
import { inspectDxfExport } from '@dxf/writer';
import { serializeDrawingDwg } from '@export/drawingDwg';
import { commandOutcomeText } from '@core/commandOutcomeText';
import type { Point2D } from '@geom/index';
import { describe, expect, it } from 'vitest';
import { computeDimensionGeometry, createBlankDocument, makeBaseProps, explodeEntity, getAllBuiltInSymbols, type CadDocument, type InsertEntity, type MLineEntity } from '@core/index';
import { createEmptyFloorPlanSheetMm } from '@core/drawingTemplates';
import { searchCommands, localizeCommandMeta } from '@core/commands';
import { loadAppLanguage, type AppLanguage } from '@core/i18n';
import { parseDwg, writeDwgR2000 } from '@dwg/index';
import { parseDxf } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { serializeProject, deserializeProject } from '@export/projectIO';
import { exportDocumentToPdf } from '@export/index';
import { createRoomAreaTag, currentOpeningCenter, healSmartWallOpenings, setInsertFlip } from '@niche/index';
import { bindDimensionAssociations, syncAssociativeDimensions } from '@parametric/index';
import { createPlaceBlockCommandState, switchPlaceBlockSymbol, handleCommandInput, handleCommandPoint, startCommand, computeCommandPreview, type ActiveCommandState } from './commandRunner';

const p = (x: number, y: number) => ({ x, y });
function wall(doc: CadDocument, ...points: Point2D[]) {
  let st = startCommand('MLINE', doc, new Set()).nextState!;
  for (const pt of points) st = handleCommandPoint(st, pt, doc, 2).nextState!;
  return handleCommandInput(st, '', doc, null, 2).docPatch!(doc);
}
function lines(doc: CadDocument, i: number) {
  return explodeEntity(doc.entities[i], doc)!.map(e => {
    if (e.type !== 'line') throw Error('Expected line');
    return [e.p1, e.p2];
  });
}
function stamp(name = 'DOOR-SINGLE-90') {
  const block = getAllBuiltInSymbols().find(x => x.id === name)!.block;
  return { ...createPlaceBlockCommandState(name, 10, 10, 0, block), fromSymbolLibrary: true };
}

function flipDoor(doc: CadDocument, checked: boolean, id = 'flip_x') {
  const door = doc.entities.filter(e => e.type === 'insert').at(-1)!;
  const param = doc.blocks[door.blockName].dynamicParams!.find(p => p.id === id)!;
  const copy = { ...door };
  setInsertFlip(doc, copy, param, checked);
  const updated = { ...doc, entities: doc.entities.map(e => e === door ? copy : e) };
  const synced = syncAssociativeDimensions(healSmartWallOpenings(updated).doc, doc);
  return deserializeProject(serializeProject(synced));
}

describe('Floor plan placement', () => {
  it('suggests a physical thickness and remembers an explicit width', () => {
    for (const [unit, width] of [['mm', 150], ['cm', 15], ['m', 0.15], ['ft', 0.5], ['in', 6]] as const) {
      const doc = createBlankDocument('Plan', unit);
      const start = startCommand('MLINE', doc, new Set()).nextState!;
      expect(start.numbers).toEqual([width]);
      const ask = handleCommandInput(start, 'W', doc, null, 2).nextState!;
      const changed = handleCommandInput(ask, '12', doc, null, 2).docPatch!(doc);
      expect(startCommand('MLINE', changed, new Set()).nextState!.numbers).toEqual([12]);
    }
  });

  it('cuts only the facing edge for two T junctions, healing on removal', () => {
    const base = wall(createEmptyFloorPlanSheetMm(), p(0,0), p(6000,0));
    const a = wall(base, p(1000,0), p(1000,3000));
    const b = wall(a, p(4000,3000), p(4000,75));
    expect(lines(b, 0)).toContainEqual([p(1075,75), p(3925,75)]);
    expect(lines(b, 0)).toContainEqual([p(0,-75), p(6000,-75)]);
    expect(lines(b, 1)).toHaveLength(3);
    expect(lines({ ...b, entities: b.entities.slice(0,1) }, 0)).toEqual(lines(base, 0));
    expect(lines(base, 0)).toHaveLength(4);
  });

  it('mitres a new wall with an existing end, including a rotated axis', () => {
    const doc = createEmptyFloorPlanSheetMm();
    const turn = (x: number, y: number) => p(.8*x-.6*y, .6*x+.8*y);
    const plan = wall(wall(doc, turn(0,0), turn(6000,0)), turn(6000,0), turn(6000,3000));
    for (const i of [0,1]) {
      const ends = lines(plan, i).flat();
      for (const target of [turn(6075,-75),turn(5925,75)]) {
        expect(ends.some(pt => Math.hypot(pt.x-target.x, pt.y-target.y)<1e-6)).toBe(true);
      }
    }
  });

  it.each([['DOOR-SINGLE-90','A-DOOR',980,450],['WINDOW-120','A-GLAZ',1200,600]] as const)('places %s in one undoable step, hinge on the point, F to the other side', (name, layer, width, half) => {
    const doc = wall(createEmptyFloorPlanSheetMm(), p(0,0), p(0,6000));
    const pick = p(75,3000);
    const sides: number[] = [];
    for (const state of [stamp(name), handleCommandInput(stamp(name), 'F', doc, null, 2).nextState!]) {
      const ghost = computeCommandPreview(state, pick, doc).entities[0] as InsertEntity;
      const result = handleCommandPoint(state, pick, doc, 2);
      expect(result.pushUndo).toBe(true);
      const after = result.docPatch!(doc);
      const ins = after.entities[1] as InsertEntity;
      expect(ins.layer).toBe(layer);
      expect(ghost.position).toEqual(ins.position);
      // vaeg-doer-maal-01: the symbol's base point (a door's hinge) is on the point, on the wall's centre line.
      expect(ins.position.x).toBeCloseTo(0);
      expect(ins.position.y).toBeCloseTo(3000);
      expect(currentOpeningCenter(ins,after).x).toBeCloseTo(0);
      expect(Math.abs(currentOpeningCenter(ins,after).y-3000)).toBeCloseTo(half);
      sides.push(Math.sign(currentOpeningCenter(ins,after).y-3000));
      expect((after.entities[0] as MLineEntity).openings?.[0].width).toBeCloseTo(width);
      expect((doc.entities[0] as MLineEntity).openings).toBeUndefined();
      expect(healSmartWallOpenings(after).reprojectedCount).toBe(0);
    }
    expect(sides[0]).toBe(-sides[1]);
  });

  it.each(['COPY', 'MIRROR'] as const)('%s keeps copied openings and wall joints independent of the source', command => {
    const base = wall(createEmptyFloorPlanSheetMm(), p(0,0), p(6000,0));
    const room = wall(base, p(1000,0), p(1000,3000));
    const doc = handleCommandPoint(stamp(), p(4000,0), room, 2).docPatch!(room);
    const ids = new Set(doc.entities.map(e => e.id));
    const start = startCommand(command, doc, ids).nextState!;
    const first = handleCommandPoint(start, p(0,0), doc, 2).nextState!;
    const next = handleCommandPoint(first, p(0,8000), doc, 2);
    const result = command === 'COPY' ? next : handleCommandInput(next.nextState!, 'N', doc, null, 2);
    const after = healSmartWallOpenings(result.docPatch!(doc)).doc;
    const [host, branch, door] = after.entities.slice(3);
    if (host.type !== 'mline' || branch.type !== 'mline' || door.type !== 'insert') throw Error('Expected copied plan');
    expect(host.openings?.[0]?.insertId).toBe(door.id);
    expect(host.openings?.[0].id).not.toBe((doc.entities[0] as MLineEntity).openings?.[0].id);
    expect(host.joints?.[0]).toMatchObject({ host: host.id, branch: branch.id });
    expect(branch.joints).toEqual(host.joints);
    expect(lines(after,3)).toHaveLength(lines(doc,0).length);
    expect(lines(after,4)).toHaveLength(3);
    expect(after.entities.slice(0,3)).toEqual(doc.entities);
    const reopened = deserializeProject(serializeProject(after));
    expect(lines(reopened, 3)).toEqual(lines(after, 3));
    expect(lines(reopened, 4)).toEqual(lines(after, 4));
  });

  it('does not bind a copied wall to a door or partition left in the original plan', () => {
    const base = wall(createEmptyFloorPlanSheetMm(), p(0,0), p(6000,0));
    const room = wall(base, p(1000,0), p(1000,3000));
    const doc = handleCommandPoint(stamp(), p(4000,0), room, 2).docPatch!(room);
    const start = startCommand('COPY', doc, new Set([doc.entities[0].id])).nextState!;
    const first = handleCommandPoint(start, p(0,0), doc, 2).nextState!;
    const after = handleCommandPoint(first, p(0,8000), doc, 2).docPatch!(doc);
    const copy = after.entities[3] as MLineEntity;
    expect(copy.openings).toBeUndefined();
    expect(copy.joints).toBeUndefined();
    expect(lines(after,3)).toHaveLength(4);
    expect(lines(after,0)).toEqual(lines(doc,0));
  });

  it('makes dimensions legible at 1:50 when a blank mm plan starts with a wall', () => {
    const doc = createBlankDocument('Flat', 'mm');
    const plan = wall(doc, p(100,100), p(8100,100), p(8100,5100));
    expect(plan.dimStyle.scale).toBe(50);
    expect(plan.dimStyle.textHeight * plan.dimStyle.scale / 50).toBeGreaterThanOrEqual(2.5);
    expect(plan.layouts[0].scale).toBe(50);
    expect(doc.layouts[0].scale).toBe(0);
    expect(doc.dimStyle.scale).toBe(1);
  });

  it('prints whole millimetres without decimal padding and retains fractional measurements', () => {
    const plan = wall(createBlankDocument('Flat','mm'), p(100,100), p(8100,100));
    const label = (length: number) => computeDimensionGeometry({
      ...makeBaseProps(plan), type:'dimension', dimType:'linear', linearDir:'horizontal',
      p1:p(0,0), p2:p(length,0), textPos:p(4100,-600),
    }, plan).label;
    expect(label(8200)).toBe('8200');
    expect(label(5200)).toBe('5200');
    expect(label(8200.25)).toBe('8200.25');
  });

  it('leaves custom dimension and sheet settings and existing geometry alone', () => {
    const doc = createBlankDocument('Custom','mm');
    const draw = (d: CadDocument) => wall(d, p(0,0), p(8000,0));
    const styled = { ...doc, dimStyle: { ...doc.dimStyle, scale: 20 } };
    expect(draw(styled).dimStyle).toEqual(styled.dimStyle);
    doc.layouts[0].scale = 25;
    expect(draw(doc).layouts[0].scale).toBe(25);
    doc.layouts[0].scale = 0;
    doc.entities.push({ ...makeBaseProps(doc), type: 'line', p1:p(0,0), p2:p(50,50) });
    expect(draw(doc).dimStyle).toEqual(doc.dimStyle);
  });

  it('can specify a 900 mm opening instead of the default 900 mm leaf', () => {
    const doc = wall(createEmptyFloorPlanSheetMm(), p(0,0), p(6000,0));
    const result = handleCommandPoint({ ...stamp(), numbers: [900/98,900/98,0] }, p(3000,0), doc, 2);
    expect((result.docPatch!(doc).entities[0] as MLineEntity).openings?.[0].width).toBeCloseTo(900);
  });

  it('starts fresh for a different symbol but keeps repeated transforms', () => {
    const active = { ...stamp(), numbers: [-8,8,90] };
    expect(switchPlaceBlockSymbol(active,'WINDOW-120',10).numbers).toEqual([10,10,0]);
    expect(switchPlaceBlockSymbol(active,active.pendingText!,10).numbers).toEqual([-8,8,90]);
  });

  it('finds room tags by area in each UI language', async () => {
    const terms = { en:'area', da:'areal', no:'areal', sv:'area', de:'Fläche', es:'área', fr:'surface', nl:'oppervlakte', pl:'powierzchnia', it:'area', pt:'área', tr:'alan', zh:'面积' };
    for (const lang of Object.keys(terms) as AppLanguage[]) {
      await loadAppLanguage(lang);
      const match = searchCommands(terms[lang], 7, undefined, lang).find(c => c.name === 'ROOMTAG');
      expect(match, lang).toBeDefined();
      const meta = localizeCommandMeta(match!,lang);
      expect(meta.label.toLowerCase(), lang).toContain(terms[lang].toLowerCase());
      expect(meta.description.toLowerCase(), lang).toContain(terms[lang].toLowerCase());
    }
  });
  it('uses the rotated UCS for typed points without changing unclicked paths', () => {
    const doc = createEmptyFloorPlanSheetMm();
    doc.ucs = { origin: p(600,180), rotation: Math.PI/6 };
    const draw = (d: CadDocument, a: string, b: string) => {
      let state = startCommand('MLINE', d, new Set()).nextState!;
      for (const pt of [a,b]) state = handleCommandInput(state, pt, d, null, 2).nextState!;
      return handleCommandInput(state, '', d, null, 2).docPatch!(d);
    };
    const base = draw(doc, '0,0', '6000,0');
    expect(draw(base, '3000,100', '3000,2000').entities[0]).toBe(base.entities[0]);
    const plan = draw(base, '3000,0', '3000,2000');
    expect(lines(plan,0)).toHaveLength(5);
    expect(lines(plan,1)).toHaveLength(3);
  });

  it('keeps free placement unchanged, refuses locked walls and reports short spans', () => {
    const doc = wall(createEmptyFloorPlanSheetMm(),p(0,0),p(6000,0));
    const free = handleCommandPoint(stamp(),p(4000,76),doc,2).docPatch!(doc);
    expect(free.entities[1]).toMatchObject({position:p(4000,76),layer:'A-DOOR'});
    expect(free.entities[0]).toBe(doc.entities[0]);
    const end = handleCommandPoint(stamp(),p(25,0),doc,2);
    expect(end.logs?.join(' ')).toContain('No opening');
    expect(end.docPatch!(doc).entities[0]).toBe(doc.entities[0]);
    const locked = { ...doc, layers: doc.layers.map(l => l.name === 'A-WALL' ? { ...l, locked:true } : l) };
    const refused = handleCommandPoint(stamp(),p(4000,0),locked,2);
    expect(refused.logs?.join(' ')).toContain('No opening');
    expect(refused.docPatch!(locked).entities[0]).toBe(doc.entities[0]);
  });

  it('places a door the same with a typed point as with the mouse, on and off the wall (vaeg-doer-maal-01)', () => {
    const doc = wall(createEmptyFloorPlanSheetMm(), p(0,0), p(4000,0));
    for (const at of [p(1000,0), p(1000,40), p(1000,1500)]) {
      for (const state of [stamp(), handleCommandInput(stamp(), 'F', doc, null, 2).nextState!, stamp('WINDOW-120')]) {
        // What the ghost shows with the mouse at the point …
        const ghost = computeCommandPreview(state, at, doc).entities[0] as InsertEntity;
        // … is where a click and a typed point put it: the symbol's insertion point (the hinge of a door) is on it.
        const clicked = handleCommandPoint(state, at, doc, 2).docPatch!(doc).entities.find(e => e.type === 'insert') as InsertEntity;
        const typed = handleCommandInput(state, `${at.x},${at.y}`, doc, null, 2).docPatch!(doc).entities.find(e => e.type === 'insert') as InsertEntity;
        expect(clicked.position).toEqual(ghost.position);
        expect(typed.position).toEqual(ghost.position);
        expect(typed.rotation).toBe(ghost.rotation);
        expect(typed.position.x).toBeCloseTo(1000, 6);
        // On the wall it sits on the wall's centre line; off the wall exactly on the point.
        expect(typed.position.y).toBeCloseTo(at.y === 1500 ? 1500 : 0, 6);
      }
    }
  });

  it('a typed point on a wall gives the door its hinge there and cuts the opening around the door', () => {
    const doc = wall(createEmptyFloorPlanSheetMm(), p(0,0), p(4000,0));
    const after = handleCommandInput(stamp(), '1000,0', doc, null, 2).docPatch!(doc);
    const door = after.entities.find(e => e.type === 'insert') as InsertEntity;
    expect(door.position).toEqual(p(1000,0));
    const op = (after.entities[0] as MLineEntity).openings![0];
    // 900 leaf from 1000 to 1900, 980 opening from 960 to 1940.
    expect(op.offsetAlong).toBeCloseTo(1450, 6);
    expect(op.width).toBeCloseTo(980, 6);
    expect(healSmartWallOpenings(after).reprojectedCount).toBe(0);
  });

  it.each(['DOOR-SINGLE-90', 'WINDOW-120'])('rejects overlapping %s by click or FROM and keeps placing', name => {
    const base = wall(createEmptyFloorPlanSheetMm(), p(0,0), p(5000,0));
    const doc = handleCommandPoint(stamp(), p(997.81,0), base, 2).docPatch!(base);
    const from = (drawing: CadDocument) => {
      const first = handleCommandInput(stamp(name), 'FROM', drawing, null, 2).nextState!;
      const offset = handleCommandInput(first, '-75,-75', drawing, null, 2).nextState!;
      return handleCommandInput(offset, '@1000,0', drawing, null, 2);
    };
    const point = p(997.81,0);
    const snapped = handleCommandPoint(stamp(name), point, doc, 2, {
      rawWorldPt: p(1000,0), endSnap: { point, kind: 'endpoint', label: 'Endpoint', guides: [] },
    });
    for (const result of [from(doc), handleCommandPoint(stamp(name), p(925,-75), doc, 2), snapped]) {
      expect(result.docPatch).toBeUndefined();
      expect(result.pushUndo).toBeFalsy();
      expect(result.selection).toBeUndefined();
      expect(result.logs?.join(' ')).toMatch(/overlap/i);
      expect(result.outcome).toMatchObject({ tone: 'warn', summary: result.logs![0] });
      for (const lang of ['da','de','es','fr','it','nl','no','pl','pt','sv','tr','zh'] as const) {
        expect(commandOutcomeText('PLACEBLOCK', result.logs![0], lang), lang).not.toBe(result.logs![0]);
      }
      expect(result.nextState?.name).toBe('PLACEBLOCK');
      expect(result.nextState?.pointModifier).toBeUndefined();
      const retry = handleCommandPoint(result.nextState!, p(3000,0), doc, 2).docPatch!(doc);
      expect((retry.entities[0] as MLineEntity).openings).toHaveLength(2);
      expect(retry.entities).toHaveLength(3);
    }
    const alone = from(base).docPatch!(base);
    expect((alone.entities[1] as InsertEntity).position).toEqual(p(925,0));
    expect((alone.entities[0] as MLineEntity).openings).toHaveLength(1);
  });

  it('measured input places a door: FROM with an offset, and @dx,dy from the last copy (vaeg-doer-maal-01)', () => {
    let doc = wall(createEmptyFloorPlanSheetMm(), p(0,0), p(5000,0));
    let state: ActiveCommandState = stamp();
    const type = (input: string) => {
      const r = handleCommandInput(state, input, doc, null, 2);
      if (r.docPatch) doc = r.docPatch(doc);
      state = r.nextState!;
      return r;
    };
    const doors = () => doc.entities.filter((e): e is InsertEntity => e.type === 'insert');
    // FROM a wall corner, 1000 along the wall: the hinge is at 1000,0, not the centre.
    expect(type('FROM').logs?.join(' ')).toContain('FROM');
    type('0,0');
    expect(doors()).toHaveLength(0);
    type('@1000,0');
    expect(doors().map(d => d.position)).toEqual([p(1000,0)]);
    // The next copy 1500 further on, typed relative to the last one.
    type('@1500,0');
    expect(doors().map(d => d.position)).toEqual([p(1000,0), p(2500,0)]);
    const wallNow = doc.entities.find(e => e.type === 'mline') as MLineEntity;
    expect(wallNow.openings!.map(o => o.offsetAlong).sort((a, b) => a - b)).toEqual([1450, 2950]);
    // M2P between two points on the wall puts the hinge in the middle of them.
    type('M2P');
    type('3500,0');
    type('3700,0');
    expect(doors()[2].position).toEqual(p(3600,0));
  });

  function measuredDoor() {
    const base = wall(createEmptyFloorPlanSheetMm(), p(0,0), p(5000,0));
    let doc = handleCommandPoint(stamp(), p(550,0), base, 2).docPatch!(base);
    for (const [a,b,y] of [[-75,550,-75],[550,1450,-75],[510,1490,75],[550,1450,50],[550,1450,0]]) {
      let state = startCommand('DIMLINEAR', doc, new Set()).nextState!;
      for (const x of [a,b]) state = handleCommandPoint(state, p(x,y), doc, 2).nextState!;
      doc = handleCommandPoint(state, p(1000,-500), doc, 2).docPatch!(doc);
    }
    return doc;
  }
  const dims = (doc: CadDocument) => doc.entities.filter(e => e.type === 'dimension');
  const movedDoor = (doc: CadDocument) => {
    const id = doc.entities.find(e => e.type === 'insert')!.id;
    const start = startCommand('MOVE', doc, new Set([id])).nextState!;
    const to = handleCommandPoint(start, p(0,0), doc, 2).nextState!;
    return syncAssociativeDimensions(handleCommandPoint(to, p(500,0), doc, 2).docPatch!(doc), doc);
  };

  it('tracks both jambs through grip edits, STRETCH, MOVE and deletion after F2D reopen', () => {
    const doc = deserializeProject(serializeProject(measuredDoor()));
    const door = doc.entities.find(e => e.type === 'insert')!;
    const change = (insert: InsertEntity) => syncAssociativeDimensions(healSmartWallOpenings({
      ...doc, entities: doc.entities.map(e => e === door ? insert : e),
    }).doc, doc);
    const grip = applyEntityGripMove(door, 'insert', p(1050,0), doc) as InsertEntity;
    const stretch = stretchEntity(door, { minX:540, maxX:560, minY:-10, maxY:10 }, p(500,0), doc);
    for (const after of [movedDoor(doc), change(grip), change(stretch)]) {
      expect(dims(after).map(e => e.p2.x)).toEqual([1050,1950,1990,1950,1950]);
      expect(dims(after).map(e => e.p1.x)).toEqual([-75,1050,1010,1050,1050]);
      expect(dims(after)[0].textPos.y).toBe(-500);
    }
    const wide = change(applyDynamicGripAction(door, 'stretch_width', p(1550,0), doc));
    expect(dims(wide).map(e => e.p2.x)).toEqual([550,1550,1590,1550,1550]);
    const erased = startCommand('ERASE', doc, new Set([door.id])).docPatch!(doc);
    expect(dims(syncAssociativeDimensions(erased,doc)).map(e => e.textOverride)).toEqual(Array(5).fill('?'));
  });

  it('offers the existing action for legacy dimensions and preserves other loss guards on mixed references', () => {
    const measured = measuredDoor();
    const legacy = { ...measured, entities: measured.entities.map(e => e.type === 'dimension'
      ? { ...e, assocRef1: undefined, assocRef2: undefined } : e) };
    const next = movedDoor(legacy);
    const notice = detectUnlinkedDimensionsAfterEdit(legacy, next, 'MOVE')!;
    expect(notice.unambiguousCount).toBe(5);
    expect(dims(next)[0].p2.x).toBe(550);
    expect(dims(applyUnlinkedDimensionLinks(next,notice,syncAssociativeDimensions).doc)[0].p2.x).toBe(1050);
    const dim = dims(measured)[0];
    const mixed = { ...measured, entities: measured.entities.map(e => e === dim
      ? { ...dim, assocRef1: { entityId: 'missing', pointRole: 'vertex' as const } } : e) };
    expect(dimensionAssociationsLostOnSave(mixed)).toBe(1);
    expect(serializeDrawingDwg(mixed).notices.length).toBeGreaterThan(serializeDrawingDwg(measured).notices.length);
  });

  it.each([false, true])('keeps each dimension on its physical jamb through a hinge change and a move (vertical %s)', vertical => {
    const along = (x: number, y = 0) => vertical ? p(-y,x) : p(x,y);
    const base = wall(createEmptyFloorPlanSheetMm(), along(0), along(4000));
    let doc = handleCommandPoint(stamp(), along(1000), base, 2).docPatch!(base);
    const door = doc.entities[1];
    for (const x of [960,1940]) {
      let state = startCommand('DIMLINEAR', doc, new Set()).nextState!;
      for (const v of [along(0,-75),along(x,-75)]) state = handleCommandPoint(state,v,doc,2).nextState!;
      doc = handleCommandPoint(state,along(x/2,-x/2),doc,2).docPatch!(doc);
    }
    const original = dims(doc);
    const check = (offset: number, flipped: boolean) => {
      const opening = (doc.entities[0] as MLineEntity).openings![0];
      expect(opening).toMatchObject({ insertId: door.id, width: 980 });
      expect(opening.offsetAlong).toBeCloseTo(1450 + offset);
      original.forEach(({ id }, index) => {
        const dim = dims(doc).find(d => d.id === id)!;
        const point = along([960,1940][index] + offset,-75);
        expect(dim.p2.x).toBeCloseTo(point.x);
        expect(dim.p2.y).toBeCloseTo(point.y);
        expect(dim.assocRef2).toEqual(original[flipped ? 1-index : index].assocRef2);
        expect(dim.assocRef2).toMatchObject({ entityId: door.id, pointRole: 'jamb' });
      });
    };
    check(0,false);
    for (const flip of [true,false,true]) {
      doc = flipDoor(doc,flip);
      check(0,flip);
    }
    const start = startCommand('MOVE',doc,new Set([door.id])).nextState!;
    const to = handleCommandPoint(start,p(0,0),doc,2).nextState!;
    doc = syncAssociativeDimensions(handleCommandPoint(to,along(500),doc,2).docPatch!(doc),doc);
    check(500,true);
  });

  it('keeps both ends of a jamb span in place when changing the hinge of a stretched door', () => {
    const base = measuredDoor();
    const wide = syncAssociativeDimensions(healSmartWallOpenings({ ...base, entities: base.entities.map(e =>
      e.type === 'insert' ? applyDynamicGripAction(e, 'stretch_width', p(1550,0), base) : e) }).doc, base);
    const after = flipDoor(wide,true);
    expect(dims(after).map(d => [d.id,d.p1,d.p2])).toEqual(dims(wide).map(d => [d.id,d.p1,d.p2]));
    expect(dims(flipDoor(after,false))).toEqual(dims(wide));
  });

  it('does not pin an anchor on a moving part of the block to a stationary jamb', () => {
    const doc = measuredDoor();
    const dim = dims(doc)[0];
    // A block-local point inside the leaf has no corresponding jamb at its original location.
    dim.assocRef2 = { ...dim.assocRef2!, jambPoint: p(30,0) };
    dim.p2 = p(850,0);
    const changed = dims(flipDoor(doc,true))[0];
    expect(changed.assocRef2).toEqual(dim.assocRef2);
    expect(changed.p2).toEqual(p(1150,0));
  });

  it('keeps mirrored jamb anchors on the copied door', () => {
    const doc = measuredDoor();
    const st = startCommand('MIRROR', doc, new Set(doc.entities.map(e => e.id))).nextState!;
    const axis = handleCommandPoint(st, p(0,0), doc, 2).nextState!;
    const keep = handleCommandPoint(axis, p(0,8000), doc, 2).nextState!;
    const copy = syncAssociativeDimensions(handleCommandInput(keep, 'N', doc, null, 2).docPatch!(doc),doc);
    const door = copy.entities.filter(e => e.type === 'insert')[1];
    expect(dims(copy)[5].assocRef2?.entityId).toBe(door.id);
    const moved = syncAssociativeDimensions({ ...copy, entities: copy.entities.map(e =>
      e === door ? applyEntityGripMove(e, 'insert', p(-1050,0), copy) : e) },copy);
    expect(dims(moved)[5].p2.x).toBeCloseTo(-1050);
    expect(dims(moved)[0].p2.x).toBe(550);
  });

  it.each(['dxf','dwg'])('saves ordinary %s dimensions and offers to link them again after moving the door', async format => {
    const doc = movedDoor(measuredDoor());
    const unlinked = { ...doc, entities: doc.entities.map(e => e.type === 'dimension'
      ? { ...e, assocRef1: undefined, assocRef2: undefined } : e) };
    expect(dimensionAssociationsLostOnSave(doc)).toBe(0);
    expect(inspectDxfExport(doc).arrayNotice).toEqual(inspectDxfExport(unlinked).arrayNotice);
    const dwg = serializeDrawingDwg(doc);
    expect(dwg.notices).toEqual(serializeDrawingDwg(unlinked).notices);
    const reopened = format === 'dxf' ? parseDxf(writeDxf(doc)) : (await parseDwg(dwg.bytes,'door.dwg')).doc;
    expect(dims(reopened).every(e => !e.assocRef1 && !e.assocRef2)).toBe(true);
    expect(dims(reopened).map(e => Math.round(e.p2.x-e.p1.x))).toEqual([1125,900,980,900,900]);
    const next = movedDoor(reopened);
    const analysis = detectUnlinkedDimensionsAfterEdit(reopened, next, 'MOVE');
    expect(analysis?.unambiguousCount).toBe(5);
    const linked = applyUnlinkedDimensionLinks(next, analysis!, syncAssociativeDimensions).doc;
    expect(dims(linked).map(e => Math.round(e.p2.x))).toEqual([1550,2450,2490,2450,2450]);
    expect(inspectDxfExport(linked).arrayNotice).toBeUndefined();
    expect(dimensionAssociationsLostOnSave(linked)).toBe(0);
  });

  it('an older room opens unchanged: a door centred on its point and its dimensions stay put in F2D, DXF, DWG and PDF (vaeg-doer-maal-01)', async () => {
    let doc = createEmptyFloorPlanSheetMm();
    let state = startCommand('MLINE',doc,new Set()).nextState!;
    for (const pt of [p(0,0),p(4000,0),p(4000,3000),p(0,3000)]) state = handleCommandPoint(state,pt,doc,2).nextState!;
    doc = handleCommandInput(state,'C',doc,null,2).docPatch!(doc);
    doc = handleCommandInput(stamp(),'1000,0',doc,null,2).docPatch!(doc);
    // As an older version placed a typed 1000,0: the door centred there, its hinge at 550.
    doc = { ...doc, entities: doc.entities.map(e => e.type === 'insert' ? { ...e, position: p(550,0) }
      : e.type === 'mline' ? { ...e, openings: e.openings!.map(o => ({ ...o, offsetAlong: 1000 })) } : e) };
    expect(healSmartWallOpenings(doc).reprojectedCount).toBe(0);
    for (const [a,b,line] of [[p(-75,-75),p(550,-75),p(0,-500)],[p(-75,-75),p(4075,-75),p(2000,-800)]] as const) {
      let dim = startCommand('DIMLINEAR',doc,new Set()).nextState!;
      for (const pt of [a,b]) dim = handleCommandPoint(dim,pt,doc,2).nextState!;
      doc = handleCommandPoint(dim,line,doc,2).docPatch!(doc);
    }
    const saved = deserializeProject(serializeProject(doc));
    expect(JSON.stringify(saved.entities)).toBe(JSON.stringify(doc.entities));
    expect(healSmartWallOpenings(saved).reprojectedCount).toBe(0);
    const door = (d: CadDocument) => d.entities.find(e => e.type === 'insert') as InsertEntity;
    // The measured points, the height of the dimension line and the value (DXF keeps the line's point at the second point).
    const dims = (d: CadDocument) => d.entities.flatMap(e => e.type === 'dimension'
      ? [[e.p1.x, e.p1.y, e.p2.x, e.p2.y, e.textPos.y, Number(computeDimensionGeometry(e, d).label)]] : []);
    for (const reopened of [parseDxf(writeDxf(saved)), (await parseDwg(writeDwgR2000(saved),'older.dwg')).doc]) {
      expect(door(reopened).position.x).toBeCloseTo(550, 6);
      expect(door(reopened).position.y).toBeCloseTo(0, 6);
      const got = dims(reopened), want = dims(saved);
      expect(want.map(v => v[5])).toEqual([625, 4150]);
      expect(got).toHaveLength(2);
      got.forEach((v, i) => v.forEach((n, j) => expect(n, `dimension ${i} value ${j}`).toBeCloseTo(want[i][j], 6)));
    }
    const pdf = new TextDecoder('latin1').decode(exportDocumentToPdf(saved,saved.layouts[0]));
    expect(pdf).toContain('(625)');
    expect(pdf).toContain('(4150)');
  });

  it('says where a clicked door really is, and the next @dx,dy is measured from there (vaeg-doer-maal-01 User Test)', () => {
    const doc = wall(createEmptyFloorPlanSheetMm(), p(0,0), p(4000,0));
    const click = handleCommandPoint(stamp(), p(997.81,-3.3), doc, 2);
    expect(click.logs?.join(' ')).toContain('at (997.81, 0.00)');
    const after = click.docPatch!(doc);
    const next = handleCommandInput(click.nextState!, '@1500,0', after, null, 2);
    expect(next.logs?.join(' ')).toContain('at (2497.81, 0.00)');
    expect((next.docPatch!(after).entities.filter(e => e.type === 'insert') as InsertEntity[]).map(d => d.position))
      .toEqual([p(997.81,0), p(2497.81,0)]);
  });

  it('a left and a right door (F) keep their hinge on the typed point on a horizontal and a vertical wall', () => {
    for (const [a, b, at] of [[p(0,0), p(4000,0), p(1000,0)], [p(0,0), p(0,4000), p(0,1000)]] as const) {
      const doc = wall(createEmptyFloorPlanSheetMm(), a, b);
      const along = (q: Point2D) => (q.x - a.x) * (b.x - a.x) / 4000 + (q.y - a.y) * (b.y - a.y) / 4000;
      const sides = [stamp(), handleCommandInput(stamp(), 'F', doc, null, 2).nextState!].map(state => {
        const ghost = computeCommandPreview(state, at, doc).entities[0] as InsertEntity;
        const after = handleCommandInput(state, `${at.x},${at.y}`, doc, null, 2).docPatch!(doc);
        const door = after.entities.find(e => e.type === 'insert') as InsertEntity;
        expect(door.position).toEqual(ghost.position);
        expect(door.position.x).toBeCloseTo(at.x, 6);
        expect(door.position.y).toBeCloseTo(at.y, 6);
        const op = (after.entities[0] as MLineEntity).openings![0];
        // 900 leaf from the hinge: the opening's centre is 450 to one side of the point.
        expect(Math.abs(op.offsetAlong - along(at))).toBeCloseTo(450, 6);
        return Math.sign(op.offsetAlong - along(at));
      });
      // F puts the leaf on the other side of the hinge.
      expect(sides[0]).toBe(-sides[1]);
    }
  });

  it.each([[1, 0, 900], [0, 1, 750], [0.8, 0.6, 1120], [-0.6, 0.8, 820]])(
    'flips a placed hinge twice along (%s,%s) with a %s mm leaf, keeping the opening through F2D',
    (x, y, width) => {
      const along = (s: number) => p(700 + x*s, 300 + y*s);
      const base = wall(createEmptyFloorPlanSheetMm(), along(0), along(6000));
      for (const state of [stamp(), handleCommandInput(stamp(), 'F', base, null, 2).nextState!]) {
        const placed = handleCommandPoint(state, along(3000), base, 2).docPatch!(base);
        const door = placed.entities[1] as InsertEntity;
        door.dynamicValues = { stretchX: (width - 900) / 10, flipY: true };
        const sized = healSmartWallOpenings(placed).doc;
        const opening = (sized.entities[0] as MLineEntity).openings![0];
        expect(opening.width).toBeCloseTo(width + 80);
        const opposite = along(2 * opening.offsetAlong - 3000);
        const center = along(opening.offsetAlong);
        let doc = sized;
        for (const flipped of [true, false]) {
          doc = flipDoor(doc, flipped);
          const ins = doc.entities[1] as InsertEntity;
          const hinge = flipped ? opposite : along(3000);
          expect(ins.position.x).toBeCloseTo(hinge.x, 6);
          expect(ins.position.y).toBeCloseTo(hinge.y, 6);
          expect(ins.dynamicValues).toEqual({ ...door.dynamicValues, flipX: flipped });
          expect(currentOpeningCenter(ins, doc).x).toBeCloseTo(center.x, 6);
          expect(currentOpeningCenter(ins, doc).y).toBeCloseTo(center.y, 6);
          expect(doc.entities[0]).toEqual(sized.entities[0]);
          expect(lines(doc, 0)).toEqual(lines(sized, 0));
        }
      }
    },
  );

  it('keeps neighbouring openings separate on the return wall', () => {
    let doc = wall(createEmptyFloorPlanSheetMm(), p(4000,3000), p(0,3000));
    for (const x of [1000, 2000]) doc = handleCommandPoint(stamp(), p(x,3000), doc, 2).docPatch!(doc);
    const flipped = flipDoor(doc, true);
    expect(flipped.entities.slice(0,2)).toEqual(doc.entities.slice(0,2));
    expect((flipped.entities[2] as InsertEntity).position).toEqual(p(2900,3000));
    expect((flipped.entities[0] as MLineEntity).openings).toHaveLength(2);
  });

  it('preserves both existing dimension references to the jambs in a cut line wall', () => {
    let doc = createBlankDocument('Test', 'mm');
    for (const y of [0,150]) doc.entities.push({ ...makeBaseProps(doc), type: 'line', p1: p(0,y), p2: p(6000,y) });
    doc = handleCommandPoint(stamp(), p(2000,75), doc, 2).docPatch!(doc);
    const jambs = doc.entities.filter(e => e.type === 'line' && e.wallJamb);
    expect(jambs).toHaveLength(2);
    let state = startCommand('DIMLINEAR', doc, new Set()).nextState!;
    for (const jamb of jambs) {
      if (jamb.type !== 'line') throw Error('Expected jamb');
      state = handleCommandPoint(state, jamb.p1, doc, 2).nextState!;
    }
    doc = handleCommandPoint(state, p(2400,-500), doc, 2).docPatch!(doc);
    const dim = doc.entities.find(e => e.type === 'dimension')!;
    const linked = bindDimensionAssociations(dim, doc, 1e-4, undefined, undefined, new Set(jambs.map(e => e.id)));
    expect([linked.assocRef1?.entityId, linked.assocRef2?.entityId]).toEqual(jambs.map(e => e.id));
    doc = { ...doc, entities: doc.entities.map(e => e === dim ? linked : e) };
    const after = flipDoor(doc, true);
    expect(after.entities.find(e => e.type === 'insert')?.position).toEqual(p(2900,75));
    const saved = after.entities.find(e => e.type === 'dimension')!;
    expect(saved).toEqual(linked);
    expect(Number(computeDimensionGeometry(saved, after).label)).toBe(980);
    // Prove the reopened dimension still follows its jamb, not just its saved value.
    const shifted = syncAssociativeDimensions({ ...after, entities: after.entities.map(e =>
      e.id === jambs[1].id && e.type === 'line'
        ? { ...e, p1: p(e.p1.x + 50, e.p1.y), p2: p(e.p2.x + 50, e.p2.y) } : e) }, after);
    const updated = shifted.entities.find(e => e.type === 'dimension')!;
    expect(updated.p2.x).toBeCloseTo(saved.p2.x + 50);
  });

  it('keeps the original pivot for a loose door, swing direction and unrelated dynamic blocks', () => {
    const base = wall(createEmptyFloorPlanSheetMm(), p(0,0), p(6000,0));
    const loose = handleCommandPoint(stamp(), p(2000,3000), base, 2).docPatch!(base);
    expect(flipDoor(loose, true).entities[1]).toMatchObject({ position: p(2000,3000), dynamicValues: { flipX: true } });
    const placed = handleCommandPoint(stamp(), p(2000,0), base, 2).docPatch!(base);
    expect(flipDoor(placed, true, 'flip_y').entities[1]).toMatchObject({ position: p(2000,0), dynamicValues: { flipY: true } });
    const door = placed.entities[1] as InsertEntity;
    const block = placed.blocks[door.blockName];
    const other = { ...block, dynamicParams: block.dynamicParams!.map(param => ({ ...param, name: 'Flip layout' })) };
    const doc = { ...placed, blocks: { ...placed.blocks, [door.blockName]: other } };
    expect(flipDoor(doc, true).entities[1]).toMatchObject({ position: p(2000,0), dynamicValues: { flipX: true } });
  });

  it('requires both faces of an imported wall and preserves the current layer without the template', () => {
    const doc = createBlankDocument('Test','mm');
    for (const y of [0,150]) doc.entities.push({ ...makeBaseProps(doc), type:'line', p1:p(0,y), p2:p(6000,y) });
    const after = handleCommandPoint(stamp(),p(2000,75),doc,2).docPatch!(doc);
    expect(after.entities.filter(e => e.type === 'line' && e.wallJamb)).toHaveLength(2);
    expect(after.entities.find(e=>e.type === 'insert')).toMatchObject({layer: doc.currentLayer,position:p(2000,75)});
    const beside = handleCommandPoint(stamp(),p(2000,-10),doc,2).docPatch!(doc);
    expect(beside.entities).toHaveLength(3);
  });

  it('prints two rooms on A3 at 1:50 and reopens the wall gaps and annotations in DXF and DWG', async () => {
    let doc = createEmptyFloorPlanSheetMm();
    let state = startCommand('MLINE',doc,new Set()).nextState!;
    for (const pt of [p(0,0),p(8000,0),p(8000,5000),p(0,5000)]) state = handleCommandPoint(state,pt,doc,2).nextState!;
    doc = handleCommandInput(state,'C',doc,null,2).docPatch!(doc);
    doc = wall(doc,p(4000,0),p(4000,5000));
    for (const [symbol,pt] of [['DOOR-SINGLE-90',p(4000,2500)],['WINDOW-120',p(2000,5000)],['WINDOW-120',p(6000,5000)]] as const) {
      doc = handleCommandPoint(stamp(symbol),pt,doc,2).docPatch!(doc);
    }
    for (const [name,x] of [['Living',1800],['Office',6200]] as const) {
      const room = createRoomAreaTag(doc,p(x,2500),name);
      expect(room.area).toBeCloseTo(3.85*4.85,4);
      doc = room.doc;
    }
    let dim = startCommand('DIMLINEAR',doc,new Set()).nextState!;
    for (const pt of [p(0,0),p(8000,0)]) dim = handleCommandPoint(dim,pt,doc,2).nextState!;
    doc = handleCommandPoint(dim,p(4000,-550),doc,2).docPatch!(doc);
    const saved = deserializeProject(serializeProject(doc));
    expect(lines(saved,0)).toEqual(lines(doc,0));
    const pdf = new TextDecoder('latin1').decode(exportDocumentToPdf(saved,saved.layouts[0]));
    const box = /\/MediaBox\s*\[\s*0\s+0\s+([\d.]+)\s+([\d.]+)/.exec(pdf)!;
    const mm = 25.4/72;
    expect(Number(box[1])*mm).toBeCloseTo(420,1);
    expect(Number(box[2])*mm).toBeCloseTo(297,1);
    expect(pdf).toContain('(8000)');
    expect(pdf).toContain('(Living)');
    expect(pdf).toContain('(Office)');
    const spans = [...pdf.matchAll(/([-\d.]+) ([-\d.]+) m\s+([-\d.]+) ([-\d.]+) l/g)]
      .map(m => Math.hypot(+m[1]-Number(m[3]),+m[2]-Number(m[4]))*mm);
    expect(spans.some(s => Math.abs(s-163)<0.02)).toBe(true); // outer face 8150 mm
    for (const reopened of [parseDxf(writeDxf(saved)), (await parseDwg(writeDwgR2000(saved),'rooms.dwg')).doc]) {
      expect(reopened.entities.filter(e=>e.type==='insert')).toHaveLength(3);
      expect(reopened.entities.filter(e=>e.type==='dimension')).toHaveLength(1);
      expect(reopened.entities.filter(e=>e.type==='text' && /Living|Office/.test(e.text))).toHaveLength(2);
      const faces = reopened.entities.filter(e=>e.type==='line' && e.layer === 'A-WALL');
      for (const i of [0,1]) for (const [a,b] of lines(saved,i)) {
        const same = (u:Point2D,v:Point2D) => Math.hypot(u.x-v.x,u.y-v.y)<1e-4;
        expect(faces.some(e=>e.type==='line' && ((same(e.p1,a)&&same(e.p2,b))||(same(e.p1,b)&&same(e.p2,a)))),JSON.stringify([a,b])).toBe(true);
      }
    }
  });
});
