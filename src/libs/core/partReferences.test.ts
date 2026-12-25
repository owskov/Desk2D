import { describe, expect, it } from 'vitest';
import { parseDxf, writeDxf } from '../dxf';
import { computeDimensionGeometry, entityBBox, makeBaseProps, resolveDimStyle } from './entityOps';
import { autoDimensionDocument as dimension } from './partDimensions';
import { smartDimInput, startSmartDim } from '../../engine/smartDim';
import { handleCommandInput, handleCommandPoint } from '../../engine/commandRunner';
import { AgentSessionManager } from '../agent/sessionManager';
import { executeAgentTool } from '../agent/toolExecutor';
import { createBlankDocument, type CadDocument, type DimensionEntity } from './types';

// Synthetic DXF records, including representations that the native writer does not emit.
type RecordFields = (string | number)[];
const entity = (type: string, ...fields: RecordFields) => [0, type, 8, '0', ...fields];
const raw = (records: RecordFields[], units = 4) => parseDxf([0,'SECTION',2,'HEADER',9,'$INSUNITS',70,units,
  0,'ENDSEC',0,'SECTION',2,'ENTITIES',...records.flat(),0,'ENDSEC',0,'EOF',''].join('\n'));
const circle = (x: number, y: number, r = 5) => entity('CIRCLE',10,x,20,y,40,r);
const arc = (x: number, y: number, a: number, b: number) => entity('ARC',10,x,20,y,40,5,50,a,51,b);
const bulge = (x: number, y: number) => entity('LWPOLYLINE',90,2,70,1,10,x-5,20,y,42,1,10,x+5,20,y,42,1);
function rectangle(w = 160, h = 80, dx = 0, dy = 0, angle = 0) {
  const c = Math.cos(angle), s = Math.sin(angle);
  const v = [[0,0],[w,0],[w,h],[0,h]].map(([x,y]) => [dx+x*c-y*s,dy+x*s+y*c]);
  return v.map(([x,y],i) => entity('LINE',10,x,20,y,11,v[(i+1)%4][0],21,v[(i+1)%4][1]));
}
const plate = rectangle();
const holes = [[20,20],[20,60],[140,20],[140,60]];
const auto = { strategy: 'auto' } as const;
const dims = (doc: CadDocument) => doc.entities.filter((e): e is DimensionEntity => e.type === 'dimension');

describe('Smart Dimension references and preservation', () => {
  const polygon = (...points: number[][]) => entity('LWPOLYLINE',90,points.length,70,1,
    ...points.flatMap(([x,y])=>[10,x,20,y]));
  const angle = polygon([0,0],[160,0],[160,40],[100,40],[100,80],[0,80]);
  const four = holes.map(([x,y])=>circle(x,y));
  const overlap = entity('LINE',10,20,20,0,11,140,21,0);
  const outline = polygon([0,0],[160,0],[160,80],[0,80]);
  it('accepts holes on the chord of an arc in either direction, including the centre of a round end', () => {
    const strip = [[20,0],[140,0,1],[140,40],[20,40,1]];
    const curved = (vertices:number[][]) => entity('LWPOLYLINE',90,vertices.length,70,1,
      ...vertices.flatMap(([x,y,b])=>[10,x,20,y,...(b ? [42,b] : [])]));
    const upright = curved(strip.map(([x,y,b])=>[40-y,x,b]));
    for (const edges of [
      [curved(strip)], [upright],
      [curved([[20,0,-1],[20,40],[140,40,-1],[140,0]])],
      [entity('LINE',10,20,20,0,11,140,21,0),entity('ARC',10,140,20,20,40,20,50,270,51,90),
       entity('LINE',10,140,20,40,11,20,21,40),entity('ARC',10,20,20,20,40,20,50,90,51,270)],
    ]) {
      const vertical = edges[0] === upright;
      const doc = raw([...edges,circle(20,20,6),circle(vertical?20:140,vertical?140:20,6)]);
      const r = dimension(doc,auto);
      expect(r.holeGroups).toEqual([{diameter:12,count:2}]);
      expect(r.quality?.markedHoles).toBe(2);
      expect(r.warnings[0]).toMatch(/reference edges/i);
    }
    const ear = curved([[0,0],[160,0],[160,100],[140,100],[140,40],[100,40],[100,70,1],
      [60,70],[60,40],[20,40],[20,100],[0,100]]);
    const plateWithEar = dimension(raw([ear,circle(80,70,8),circle(10,10,4)]),auto);
    expect(plateWithEar.overall).toEqual({width:160,height:100});
    expect(plateWithEar.quality?.markedHoles).toBe(2);
    const shallow = curved([[0,0],[140,0,0.5],[140,40],[0,40]]);
    expect(dimension(raw([shallow,circle(140,20,4)]),auto).holeGroups).toEqual([{diameter:8,count:1}]);
    for (const x of [146,149,150]) expect(dimension(raw([shallow,circle(x,20,4)]),auto).added).toBe(0);
  });
  it('explains omitted linear dimensions first for a rotated rectangle', () => {
    const doc = raw([...rectangle(120,60,0,0,Math.PI/18),circle(50,40)]);
    const preview = startSmartDim(doc,new Set());
    expect(preview.nextState?.prompt).toMatch(/reference edges/i);
    expect(preview.logs?.join(' ')).not.toMatch(/steps|notches/i);
  });
  it('never counts near-coincident holes twice across grid boundaries, input order and DXF round trips', async () => {
    for (const offset of [0,0.00008,0.00016,-0.00008]) for (const reverse of [false,true]) {
      const records = [...rectangle(160,80,offset),...holes.map(([x,y])=>circle(x+offset,y)),circle(20.0001+offset,20)];
      const doc = raw(reverse ? records.reverse() : records);
      for (const d of [doc,parseDxf(writeDxf(doc))]) {
        const r = dimension(d,auto);
        expect(r.warnings.join(' ')).toMatch(/overlap|duplicate/i);
        expect(r.quality?.reviewRequired).toBe(true);
        expect(r.holeGroups).toEqual([{diameter:10,count:4}]);
        const mgr = new AgentSessionManager();
        mgr.setSessionDocument('default',d,{resetHistory:true});
        for (const planOnly of [true,false]) {
          const res = await executeAgentTool(mgr,'cad_auto_dimension',{planOnly});
          expect(res.data?.holeGroups).toEqual(r.holeGroups);
          expect(res.data?.quality).toMatchObject({reviewRequired:true});
        }
        const reopened = parseDxf(writeDxf(mgr.getDocument()));
        expect(dims(reopened).find(d=>d.dimType==='diameter')?.textOverride).toBe('4x <>');
        expect(dimension(reopened,auto).added).toBe(0);
      }
    }
  });
  it.each(['auto','baseline','chain'] as const)('uses the nearest hole in each row regardless of DXF order (%s)', strategy => {
    for (const order of [four, [...four].reverse()]) {
      const doc = raw([outline,...order]);
      const result = dimension(doc,{strategy});
      const positions = dims(result.doc).filter(d=>d.dimType==='linear' &&
        Math.abs(d.p2.x-d.p1.x)<160 && Math.abs(d.p2.y-d.p1.y)<80);
      expect(positions).toHaveLength(4);
      for (const d of positions) {
        const horizontal = d.linearDir==='horizontal';
        const normal = horizontal ? 'y' : 'x';
        const axis = horizontal ? 'x' : 'y';
        expect(d.textPos[normal]).toBeLessThan(0);
        for (const p of [d.p1,d.p2]) if (p[axis]!==0) expect(p[normal]).toBeLessThan(20);
      }
    }
  });
  it('uses the nearer holes when manual totals force positions to the top and right', () => {
    const doc = raw([outline,...four]);
    for (const horizontal of [true,false]) doc.entities.push({
      ...makeBaseProps(doc),type:'dimension',dimType:'linear',linearDir:horizontal?'horizontal':'vertical',
      p1:{x:0,y:0},p2:horizontal?{x:160,y:0}:{x:0,y:80},textPos:horizontal?{x:80,y:-10}:{x:-10,y:40},
    });
    const result = dimension(doc,auto);
    const positions = dims(result.doc).slice(2).filter(d=>d.dimType==='linear');
    expect(positions).toHaveLength(4);
    for (const d of positions) {
      const horizontal = d.linearDir==='horizontal';
      const normal = horizontal ? 'y' : 'x';
      expect(d.textPos[normal]).toBeGreaterThan(horizontal?80:160);
      expect(d.p2[normal]).toBeGreaterThan(horizontal?60:140);
    }
  });
  it('does not announce a style change on repeating Smart Dimension beside a manual dimension', () => {
    const doc = raw([outline,...four]);
    doc.dimStyle = {...doc.dimStyle,textHeight:10};
    doc.entities.push({...makeBaseProps(doc),type:'dimension',dimType:'linear',linearDir:'horizontal',
      p1:{x:0,y:0},p2:{x:160,y:0},textPos:{x:80,y:-45},textOverride:'160 KONTROL'});
    const first = dimension(doc,auto);
    expect(first.doc.dimStyle.textHeight).toBe(10);
    for (const d of [first.doc,parseDxf(writeDxf(first.doc))]) {
      const repeat = startSmartDim(d,new Set());
      expect(repeat.nextState).toBeNull();
      expect(repeat.logs?.join(' ')).toMatch(/nothing added/i);
      expect(repeat.logs?.join(' ')).not.toMatch(/height set|precision set/i);
      const plan = dimension(d,{...auto,precision:3});
      expect(plan.added).toBe(0);
      expect(plan.notes.join(' ')).not.toMatch(/height set|precision set/i);
    }
  });
  function applySelection(doc: CadDocument, ids: string[], strategy: 'auto'|'baseline'|'chain' = 'auto') {
    const preview = startSmartDim(doc,new Set(ids),strategy).nextState!;
    const apply = smartDimInput(preview,'APPLY',doc);
    expect(apply.pushUndo).toBe(true);
    return apply.docPatch!(doc);
  }
  it.each(['auto','baseline','chain'] as const)('expands %s counts when a smaller hole changes the group diameter', strategy => {
    const labels = (d: CadDocument) => dims(d).filter(e=>e.dimType==='diameter').map(e=>e.textOverride);
    // At 160 mm width, the last radius difference puts the diameters outside
    // the grouping tolerance even though they still display the same value.
    for (const delta of [1e-7, 4e-5, 9e-5]) {
      const doc = raw([outline,circle(20,20,5+delta),circle(20,60,5+delta),...four.slice(2)]);
      const ids = doc.entities.map(e=>e.id);
      const two = applySelection(doc,ids.slice(0,3),strategy);
      expect(labels(two)).toEqual(['2x <>']);
      const expected = delta === 9e-5 ? ['2x <>','2x <>'] : ['4x <>'];
      expect(labels(applySelection(two,ids,strategy))).toEqual(expected);
      const three = applySelection(two,ids.slice(0,4),strategy);
      if (delta !== 9e-5) expect(labels(three)).toEqual(['3x <>']);
      expect(labels(applySelection(three,[],strategy))).toEqual(expected);
    }
  });
  it.each(['auto','baseline','chain'] as const)('expands %s counts independently of another diameter, including after Undo', strategy => {
    for (const reopen of [false,true]) {
      const doc = raw([outline,...four,circle(80,40,3)]);
      const marked = applySelection(doc,[doc.entities[0].id,doc.entities[5].id],strategy);
      const base = reopen ? parseDxf(writeDxf(marked)) : marked;
      const small = dims(base).find(d=>d.dimType==='diameter')!;
      const ids = base.entities.slice(0,5).map(e=>e.id);
      const two = applySelection(base,ids.slice(0,3),strategy);
      const three = applySelection(two,ids.slice(0,4),strategy);
      // Reusing an earlier document mirrors the editor restoring its Undo snapshot.
      for (const [result,n] of [[two,2],[three,3],[applySelection(three,[],strategy),4],
        [applySelection(two,base.entities.slice(0,6).map(e=>e.id),strategy),4]] as const) {
        const labels = dims(result).filter(d=>d.dimType==='diameter');
        expect(labels).toContain(small);
        expect(labels.filter(d=>d!==small).map(d=>d.textOverride)).toEqual([n+'x <>']);
      }
    }
  });
  it.each([false,true].flatMap(reopen=>[
    {reopen,copy:'none',extra:[]},
    {reopen,copy:'unselected',extra:[circle(20,60)]},
    {reopen,copy:'near unselected',extra:[circle(20.0001,60)]},
    {reopen,copy:'near selected',extra:[circle(20.0001,20)]},
  ]))('prevents a second two-hole label for overlapping pairs of three holes (reopen: $reopen, copy: $copy)', ({reopen,extra}) => {
    const doc = raw([outline,...four.slice(0,3),...extra]);
    const left = applySelection(doc,doc.entities.slice(0,3).map(e=>e.id));
    const base = reopen ? parseDxf(writeDxf(left)) : left;
    const ids = [0,1,3].map(i=>base.entities[i].id);
    const plan = dimension(base,{...auto,selection:new Set(ids)});
    expect(plan.quality?.reviewRequired).toBe(true);
    expect(startSmartDim(base,new Set(ids)).nextState?.prompt).toMatch(/overlapping hole counts/i);
    const after = applySelection(base,ids);
    expect(dims(after).filter(d=>d.dimType==='diameter').map(d=>d.textOverride)).toEqual(['2x <>']);
  });
  it.each(['<> DP 5','<> (SEE NOTE 3)'])('preserves unverifiable DXF hole counts and requests review for %s', async text => {
    const doc = raw([outline,...four,entity('DIMENSION',10,135,20,60,11,155,21,75,70,35,1,text,
      100,'AcDbDiametricDimension',15,145,25,60,40,20)]);
    const before = structuredClone(doc.entities);
    const mgr = new AgentSessionManager();
    mgr.setSessionDocument('default',doc,{resetHistory:true});
    expect(startSmartDim(doc,new Set()).nextState?.prompt).toMatch(/verify.*hole count/i);
    for (const planOnly of [true,false,false]) {
      const result = await executeAgentTool(mgr,'cad_auto_dimension',{planOnly});
      expect(result.ok).toBe(true);
      expect(result.data?.quality).toMatchObject({reviewRequired:true});
      expect(result.summary).toMatch(/verify.*hole count/i);
      if (planOnly) expect(mgr.getDocument().entities).toEqual(before);
    }
    const reopened = parseDxf(writeDxf(mgr.getDocument()));
    expect(dims(reopened).filter(d=>d.dimType==='diameter').map(d=>d.textOverride)).toEqual([text]);
    const repeat = startSmartDim(reopened,new Set());
    expect(repeat.nextState).toBeNull();
    expect(repeat.logs?.join(' ')).toMatch(/verify.*hole count/i);
  });
  it.each(['auto','baseline','chain'] as const)('keeps both independent %s callouts when selecting the full part', strategy => {
    for (const reopen of [false,true]) {
      const doc = raw([outline,...four]);
      const left = applySelection(doc,doc.entities.slice(0,3).map(e=>e.id),strategy);
      const first = reopen ? parseDxf(writeDxf(left)) : left;
      const both = applySelection(first,[0,3,4].map(i=>first.entities[i].id),strategy);
      const labels = (d:CadDocument) => dims(d).filter(e=>e.dimType==='diameter').map(e=>e.textOverride);
      expect(labels(both)).toEqual(['2x <>','2x <>']);
      for (const ids of [[],both.entities.slice(0,5).map(e=>e.id)]) {
        const preview = startSmartDim(both,new Set(ids),strategy).nextState;
        expect(preview?.previewBaseCount).toBeUndefined();
        const final = preview ? applySelection(both,ids,strategy) : both;
        expect(labels(final)).toEqual(labels(both));
        expect(labels(parseDxf(writeDxf(final)))).toEqual(labels(both));
        expect(dimension(final,auto).added).toBe(0);
      }
    }
  });
  it.each(['auto','baseline','chain'] as const)('expands a partial %s set in one preview and keeps overall dimensions outside', strategy => {
    const doc = raw([outline,...four,overlap]);
    const ids = doc.entities.slice(0,3).map(e=>e.id);
    const partial = applySelection(doc,ids,strategy);
    const before = structuredClone(partial.entities);
    expect(dims(partial).find(d=>d.dimType==='diameter')?.textOverride).toBe('2x <>');
    expect(startSmartDim(partial,new Set(ids),strategy).nextState).toBeNull();
    const preview = startSmartDim(partial,new Set(),strategy).nextState!;
    expect(preview.prompt).toMatch(/update/i);
    expect(preview.prompt).not.toContain('replaceExisting');
    expect(preview.pendingEntities?.some(e=>e.type==='dimension' && e.textOverride==='4x <>')).toBe(true);
    expect(smartDimInput(preview,'CANCEL',partial).docPatch).toBeUndefined();
    expect(partial.entities).toEqual(before);
    const full = applySelection(partial,[],strategy);
    expect(dims(full)).toHaveLength(7);
    expect(dims(full).filter(d=>d.dimType==='diameter').map(d=>d.textOverride)).toEqual(['4x <>']);
    const rows = dims(full).filter(d=>d.linearDir==='horizontal').sort((a,b)=>b.textPos.y-a.textPos.y);
    expect(rows.map(d=>d.p2.x-d.p1.x)).toEqual(strategy==='chain'?[20,120,160]:[20,140,160]);
    expect(rows[2].textPos.y).toBeLessThan(rows[1].textPos.y);
    expect(full.entities.filter(e=>e.type==='line' && e.layer==='CENTER')).toHaveLength(10);
    expect(partial.entities).toEqual(before);
    expect(startSmartDim(full,new Set()).nextState).toBeNull();
    expect(dimension(parseDxf(writeDxf(full)),auto).added).toBe(0);
  });
  it('updates the count even when the centre layer was locked throughout', () => {
    const doc = raw([outline,...four]);
    doc.layers = [...doc.layers.filter(l=>l.name!=='CENTER'),{...doc.layers[0],name:'CENTER',locked:true}];
    const partial = applySelection(doc,doc.entities.slice(0,3).map(e=>e.id));
    const full = applySelection(partial,[]);
    expect(dims(full).filter(d=>d.dimType==='diameter').map(d=>d.textOverride)).toEqual(['4x <>']);
    expect(full.entities.some(e=>e.layer==='CENTER')).toBe(false);
  });
  it('updates only the previous partial set, including when all position rows exist already', () => {
    const doc = raw([outline,...four]);
    const manual: DimensionEntity = {...makeBaseProps(doc),type:'dimension',dimType:'linear',linearDir:'horizontal',
      p1:{x:0,y:0},p2:{x:160,y:0},textPos:{x:80,y:-65},textOverride:'KEEP'};
    doc.entities.push(manual);
    const partial = applySelection(doc,doc.entities.slice(0,4).map(e=>e.id));
    const full = applySelection(partial,doc.entities.slice(0,5).map(e=>e.id));
    expect(full.entities).toContain(manual);
    expect(dims(full).find(d=>d.dimType==='diameter')?.textOverride).toBe('4x <>');
  });
  it('keeps the outer dimensions visible when the partial selection warning wraps', () => {
    const doc = raw([outline, ...four]);
    const ids = new Set(doc.entities.slice(0, 3).map(e => e.id));
    const preview = startSmartDim(doc, ids);
    expect(preview.nextState?.prompt).toMatch(/partly selected/i);
    const fit = preview.zoomAction;
    if (!fit || typeof fit === 'string' || !('window' in fit)) throw Error('Expected a fit window');
    const [min, max] = fit.window;
    // At 1280 x 720 the dock gains a row after fitting. The canvas keeps its top anchor.
    const height = 452;
    const zoom = Math.min(956 / (max.x - min.x), height / (max.y - min.y)) * 0.92;
    const screenY = (y: number) => height / 2 + ((min.y + max.y) / 2 - y) * zoom;
    expect(screenY(-37)).toBeLessThanOrEqual(height - 26);
    expect(screenY(90)).toBeGreaterThanOrEqual(44);
  });
  it('fits a partial ISO-25 plate from a blank drawing after Done wraps the input', () => {
    const doc = createBlankDocument('Plate', 'mm');
    doc.entities.push({
      ...makeBaseProps(doc), type: 'polyline', closed: true,
      vertices: [[0, 0], [160, 0], [160, 80], [0, 80]].map(([x, y]) => ({ x, y, bulge: 0 })),
    });
    for (const [x, y] of [[20, 20], [140, 20], [20, 60], [140, 60]]) {
      doc.entities.push({ ...makeBaseProps(doc), type: 'circle', center: { x, y }, radius: 5 });
    }
    expect(doc.dimStyle).toMatchObject({ name: 'ISO-25', textHeight: 2.5, arrowSize: 2.5 });
    const ids = new Set([0, 1, 3].map(i => doc.entities[i].id));
    const preview = startSmartDim(doc, ids);
    expect(preview.nextState?.prompt).toMatch(/partly selected/i);
    // 2.5 mm ISO-25 already fits a 160x80 plate without needing a separate shrunk style.
    const usedTextH = preview.nextState?.previewDimStyles?.dimStyle.textHeight ?? doc.dimStyle.textHeight;
    expect(usedTextH).toBe(2.5);
    const fit = preview.zoomAction;
    if (!fit || typeof fit === 'string' || !('window' in fit)) throw Error('Expected a fit window');
    const [min, max] = fit.window;
    // The camera fits before the command input moves to a second row, keeping the top fixed.
    const zoom = Math.min(956 / (max.x - min.x), 452 / (max.y - min.y)) * 0.92;
    const screenY = (y: number) => 452 / 2 + ((min.y + max.y) / 2 - y) * zoom;
    expect(956 / 2 + (-27 - (min.x + max.x) / 2) * zoom).toBeGreaterThanOrEqual(0);
    expect(screenY(90)).toBeGreaterThanOrEqual(44);
    expect(screenY(-27)).toBeLessThanOrEqual(426.359375);
  });
  it.each(['preview','apply'])('frames existing dimensions on the reopened part during %s without fitting a remote part', phase => {
    const doc = raw([outline,...four]);
    const partial = applySelection(doc,doc.entities.slice(0,3).map(e=>e.id));
    const reopened = parseDxf(writeDxf(partial));
    const existing = dims(reopened);
    const total = existing.find(d=>Math.abs(d.p2.x-d.p1.x)===160)!;
    const distant = {...total,id:'other',p1:{x:0,y:-800},p2:{x:160,y:-800},textPos:{x:80,y:-900}};
    reopened.entities.push(distant,{...total,id:'hidden',textPos:{x:80,y:-600},visible:false});
    const preview = startSmartDim(reopened,new Set());
    const result = phase==='preview' ? preview : smartDimInput(preview.nextState!,'APPLY',reopened);
    const zoom = result.zoomAction;
    if (!zoom || typeof zoom==='string' || !('window' in zoom)) throw Error('Expected a fit window');
    const [min,max] = zoom.window;
    for (const d of existing) {
      const box = entityBBox(d,reopened);
      expect(min.y).toBeLessThanOrEqual(box.minY);
      expect(min.x).toBeLessThanOrEqual(box.minX);
      expect(max.y).toBeGreaterThanOrEqual(box.maxY);
      expect(max.x).toBeGreaterThanOrEqual(box.maxX);
    }
    expect(min.y).toBeGreaterThan(-100);
  });
  it('preserves an edited or reopened callout and offers a visible remedy', () => {
    const doc = raw([outline,...four]);
    const partial = applySelection(doc,doc.entities.slice(0,3).map(e=>e.id));
    const edited = {...partial,entities:partial.entities.map(e=>e.type==='dimension' && e.dimType==='diameter'
      ? {...e,textOverride:'2x <> REF'} : e)};
    for (const d of [edited,parseDxf(writeDxf(partial))]) {
      const start = startSmartDim(d,new Set());
      expect(start.logs?.join(' ')).not.toContain('replaceExisting');
      expect(start.logs?.join(' ')).toMatch(/Properties/);
      const full = applySelection(d,[]);
      expect(full.entities.slice(0,d.entities.length)).toEqual(d.entities);
      const row = (span: number) => dims(full).find(e=>e.dimType==='linear' && Math.abs(e.p2.x-e.p1.x)===span)!;
      expect(computeDimensionGeometry(row(140),full).dimLineStart.y)
        .toBeGreaterThan(computeDimensionGeometry(row(160),full).dimLineStart.y);
    }
  });
  it.each([
    ['unpicked overlap', [outline], [overlap]],
    ['unpicked exploded copy', [outline], plate],
    ['unpicked polyline copy', plate, [outline]],
    ['unpicked edge spanning a split', [polygon([0,0],[60,0],[160,0],[160,80],[0,80])], [overlap]],
    ['unpicked duplicate hole', [outline], [circle(20,20)]],
    ['unpicked split circle', [outline], [arc(20,20,0,180),arc(20,20,180,360)]],
  ] as const)('keeps verified axes after preselection with %s', (_,edges,extra) => {
    const doc = raw([...edges,...four,...extra]);
    const selection = new Set(doc.entities.slice(0,edges.length+4).map(e=>e.id));
    const r = dimension(doc,{...auto,selection});
    expect(r.quality?.symmetryAxes).toEqual(['horizontal','vertical']);
    expect(r.centerLinesAdded).toBe(10);
    expect(r.warnings.join(' ')).not.toMatch(/partly selected/i);
    expect(r.warnings.join(' ')).toMatch(/overlap|duplicate/i);
    const preview = startSmartDim(doc,selection).nextState!;
    expect(preview.prompt).toContain('7 dimensions · 10 centre lines');
    const applied = smartDimInput(preview,'APPLY',doc);
    expect(applied.pushUndo).toBe(true);
    const after = applied.docPatch!(doc);
    expect(after.entities).toHaveLength(doc.entities.length+17);
    expect(dimension(after,{...auto,selection}).doc).toBe(after);
    expect(startSmartDim(after,selection).logs?.join(' ')).toMatch(/nothing added/i);
  });
  it('handles Pick part and Done after clicks on the visible outline and four holes', () => {
    const doc = raw([outline,...four,overlap]);
    let pick = smartDimInput(startSmartDim(doc,new Set()).nextState!,'PICK',doc).nextState!;
    for (const [x,y] of [[80,80],[25,20],[25,60],[145,20],[145,60]]) {
      pick = handleCommandPoint(pick,{x,y},doc,0.1).nextState!;
    }
    expect(pick.entityIds).toHaveLength(5);
    const preview = handleCommandInput(pick,'DONE',doc,null,0.1).nextState!;
    expect(preview.prompt).toContain('7 dimensions · 10 centre lines');
    expect(preview.prompt).not.toMatch(/partly selected/i);
  });
  it('gives real omissions priority over the duplicate warning in the preview', () => {
    const doc = raw([outline,...four,overlap]);
    const selection = new Set(doc.entities.slice(0,3).map(e=>e.id));
    const preview = startSmartDim(doc,selection).nextState!;
    expect(preview.prompt).toContain('2 holes omitted');
    expect(preview.prompt).toContain('4 centre lines');
  });
  it('recognises an unpicked copy of a circular blank but not a larger outline', () => {
    const doc = raw([circle(0,0,60),circle(-40,0),circle(40,0),circle(0,0,60)]);
    const selection = new Set(doc.entities.slice(0,3).map(e=>e.id));
    const r = dimension(doc,{...auto,selection});
    expect(r.quality?.symmetryAxes).toEqual(['horizontal','vertical']);
    const last = doc.entities[3];
    if (last.type==='circle') last.radius = 65;
    expect(dimension(doc,{...auto,selection}).doc).toBe(doc);
  });
  it.each([
    ['parallel mark',entity('LINE',10,20,20,.001,11,140,21,.001)],
    ['partially coincident polyline',entity('LWPOLYLINE',90,3,70,0,10,20,20,0,10,120,20,0,10,120,20,20)],
    ['extra hole',circle(40,40)],
    ['same centre with a different radius',circle(20,20,8)],
  ] as const)('still detects an omitted %s next to a hidden duplicate', (_,extra) => {
    const doc = raw([outline,...four,overlap,extra]);
    const selection = new Set(doc.entities.slice(0,5).map(e=>e.id));
    const r = dimension(doc,{...auto,selection});
    expect(r.quality?.symmetryAxes).toEqual([]);
    expect(r.centerLinesAdded).toBe(8);
    expect(r.warnings.join(' ')).toMatch(/partly selected/i);
  });
  it.each([
    ['partial overlay', [overlap]],
    ['reversed overlay', [entity('LINE',10,145,20,0,11,12,21,0)]],
    ['one repeated side', [plate[1]]],
    ['several overlapping segments', [overlap,entity('LINE',10,110,20,0,11,158,21,0)]],
  ] as const)('preserves both axes and all four crosses with %s', (_,extra) => {
    const doc = raw([polygon([0,0],[160,0],[160,80],[0,80]),...four,...extra]);
    const before = structuredClone(doc.entities);
    const r = dimension(doc,auto);
    expect(r.quality?.symmetryAxes).toEqual(['horizontal','vertical']);
    expect(r.centerLinesAdded).toBe(10);
    expect(r.added).toBe(7);
    expect(r.doc.entities.slice(0,before.length)).toEqual(before);
    const saved = parseDxf(writeDxf(r.doc));
    const again = dimension(saved,auto);
    expect(again.quality?.symmetryAxes).toEqual(['horizontal','vertical']);
    expect(again.doc).toBe(saved);
  });
  it('still tests true asymmetry after accounting for overlaps', () => {
    const axes = (features: RecordFields[]) => dimension(raw([...plate,overlap,...features]),auto).quality?.symmetryAxes;
    expect(axes([circle(25,20)])).toEqual([]);
    expect(axes([circle(25,20),circle(25,60)])).toEqual(['horizontal']);
    expect(axes([...four,entity('LINE',10,20,20,0.01,11,140,21,0.01)])).toEqual([]);
    expect(dimension(raw([angle,overlap,circle(20,20)]),auto).quality?.symmetryAxes).toEqual([]);
  });
  it('compares the same physical spans across different edge splits and duplicate circles', () => {
    const doc = raw([polygon([0,0],[70,0],[160,0],[160,80],[0,80]),...four,circle(20,20)]);
    const r = dimension(doc,auto);
    expect(r.quality?.symmetryAxes).toEqual(['horizontal','vertical']);
    expect(r.holeGroups).toEqual([{diameter:10,count:4}]);
    expect(r.centerLinesAdded).toBe(10);
  });
  it('ignores a repeated arc while distinguishing the two sides of its chord', () => {
    const cap = entity('ARC',10,0,20,0,40,50,50,0,51,180);
    const doc = raw([cap,cap,entity('LINE',10,-50,20,0,11,50,21,0),circle(0,20)]);
    expect(dimension(doc,auto).quality?.symmetryAxes).toEqual(['vertical']);
  });
  it.each([
    ['bend',entity('LINE',10,80,20,0,11,80,21,80)],
    ['mark',entity('LINE',10,0,20,0,11,20,21,10)],
    ['engraving',entity('SPLINE',70,0,71,2,72,6,73,3,40,0,40,0,40,0,40,1,40,1,40,1,10,60,20,20,10,80,20,30,10,100,20,20)],
    ['ellipse',entity('ELLIPSE',10,80,20,40,11,10,21,0,40,0.5,41,0,42,Math.PI*2)],
    ['duplicate outline',polygon([0,0],[160,0],[160,80],[0,80])],
    ['duplicate edge',plate[1]],
    ['overlap',entity('LINE',10,140,20,0,11,10,21,0)],
  ] as const)('measures a plate with %s and flags the extra detail', (name,detail) => {
    const doc = raw([...plate,...four,detail]);
    const r = dimension(doc,auto);
    expect(r.added).toBe(7);
    expect(r.quality?.markedHoles).toBe(4);
    expect(r.quality?.reviewRequired).toBe(true);
    expect(r.warnings.join(' ')).toMatch(/duplicate|overlap/.test(name) ? /overlap|duplicate/i : /open|internal|detail/i);
    expect(dimension(parseDxf(writeDxf(r.doc)),auto).added).toBe(0);
  });
  it('refuses an ambiguous line through a hole', () => {
    const doc = raw([...plate,...four,entity('LINE',10,20,20,0,11,20,21,80)]);
    expect(dimension(doc,auto).doc).toBe(doc);
  });
  it('explains how to repair real gaps', () => {
    const broken = rectangle();
    broken[0][5] = .01;
    const r = dimension(raw([...broken,...four]),auto);
    expect(r.added).toBe(0);
    expect(r.warnings.join(' ')).toMatch(/extend|close the polyline/i);
    expect(r.warnings.join(' ')).not.toMatch(/JOIN/);
  });
  it('reports omitted steps to the user and agent', async () => {
    const doc = raw([angle,circle(20,60)]);
    expect(startSmartDim(doc,new Set()).nextState?.prompt).toMatch(/steps/i);
    const mgr = new AgentSessionManager();
    mgr.setSessionDocument('default',doc,{resetHistory:true});
    for (const planOnly of [true,false]) {
      const result = await executeAgentTool(mgr,'cad_auto_dimension',{planOnly});
      expect(JSON.stringify(result)).toMatch(/steps/i);
      expect(JSON.stringify(result)).toContain('"reviewRequired":true');
    }
  });
  it.each([95,110])('rejects holes in or across a circular cut at %i', x => {
    const doc = raw([...plate,circle(80,40,30),circle(x,40)]);
    expect(dimension(doc,auto).doc).toBe(doc);
  });
  it.each([circle(80,40,30),arc(80,40,0,360),bulge(80,40)].map(record=>({record,type:record[1]})))('ignores pitch geometry $type', ({record}) => {
    for (const attrs of [{layer:'CENTER'},{linetype:'CENTER2'}]) {
      const doc = raw([...plate,...four,record]);
      Object.assign(doc.entities[doc.entities.length-1],attrs);
      expect(dimension(doc,auto).holeGroups).toEqual([{diameter:10,count:4}]);
    }
  });
  it('verifies actual curved and diagonal slots inside the round outline', () => {
    for (const slot of [
      rectangle(32,4,36*Math.SQRT2,20*Math.SQRT2,Math.PI*.75),
      [entity('ARC',10,0,20,0,40,55,50,0,51,90),entity('ARC',10,0,20,0,40,50,50,0,51,90),
       entity('LINE',10,50,20,0,11,55,21,0),entity('LINE',10,0,20,50,11,0,21,55)],
    ]) {
      const doc = raw([circle(0,0,60),circle(-40,0),...slot]);
      const r = dimension(doc,auto);
      expect(r.added).toBe(2);
      expect(startSmartDim(doc,new Set()).nextState?.prompt).toMatch(/warnings/i);
    }
  });
  it('respects existing outer radius and unselected block spans', () => {
    const doc = raw([circle(0,0,60)]);
    doc.entities.push({...makeBaseProps(doc),type:'dimension',dimType:'radius',p1:{x:0,y:0},p2:{x:60,y:0},textPos:{x:65,y:0}});
    expect(dimension(doc,auto).added).toBe(0);
    const flat = raw(plate);
    const selection = new Set(flat.entities.map(e=>e.id));
    flat.blocks.D = {name:'D',basePoint:{x:0,y:0},entities:[{...makeBaseProps(flat),type:'dimension',
      dimType:'aligned',p1:{x:0,y:0},p2:{x:160,y:0},textPos:{x:80,y:-10}}]};
    flat.entities.push({...makeBaseProps(flat),type:'insert',blockName:'D',position:{x:0,y:0},rotation:0,scaleX:1,scaleY:1});
    for (const opts of [auto,{...auto,selection}]) expect(dimension(flat,opts).added).toBe(1);
  });
  it.each([
    ['notch', [angle,circle(135,65,8)]],
    ['crossing', [angle,circle(98,60,8)]],
    ['corner', [angle,circle(96,36,8)]],
    ['gap', [polygon([0,0],[160,0],[160,80],[100,80],[100,30],[60,30],[60,80],[0,80]),circle(80,65)]],
    ['inside cutout', [...plate,...rectangle(30,30,40,30),circle(55,45)]],
    ['drawing frame', [...plate,...rectangle(400,300,-30,-30),circle(20,20)]],
    ['curved edge', [entity('LINE',10,-50,20,0,11,50,21,0),
      entity('ARC',10,0,20,0,40,50,50,0,51,180),circle(35,32)]],
  ] as const)('rejects uncertain material at %s without modifying the source', (_,records) => {
    const doc = raw([...records]);
    const r = dimension(doc,auto);
    expect(r.quality?.reviewRequired).toBe(true);
    expect(r.doc).toBe(doc);
    expect(r.holeGroups).toEqual([]);
    expect(r.canReselect).toBe(true);
  });
  it('accepts a hole in the material of a concave outline', () => {
    expect(dimension(raw([angle,circle(20,60)]),auto).quality?.markedHoles).toBe(1);
  });
  it('keeps diameters and crosses on a round flange with a rectangular cutout', () => {
    const doc = raw([circle(0,0,60),...rectangle(20,20,-10,-10),circle(40,0),circle(-40,0),circle(0,40),circle(0,-40)]);
    const r = dimension(doc,auto);
    expect(r.holeGroups).toEqual([{diameter:10,count:4}]);
    expect(r.quality?.markedHoles).toBe(4);
    expect(dims(r.doc).map(d=>+computeDimensionGeometry(d,r.doc).value.toFixed(8)).sort((a,b)=>a-b)).toEqual([10,120]);
    expect(r.warnings.join(' ')).toMatch(/internal/i);
    expect(dimension(r.doc,auto).doc).toBe(r.doc);
  });
  it.each([0.0001,0.0005,0.001])('joins near endpoints across cell boundaries for measurement only (%s mm)', gap => {
    const outline = rectangle();
    outline[0][5] = gap;
    outline[0][9] = 160-gap;
    const doc = raw([...outline,circle(20,20)]);
    expect(dimension(doc,auto).added).toBe(5);
  });
  it('preserves existing aligned dimensions and a radius callout', () => {
    const doc = raw([...plate,circle(20,20)]);
    for (const [kind,x,y,x2,y2] of [['aligned',0,0,160,0],['aligned',0,0,0,80],['radius',20,20,25,20]] as const) {
      doc.entities.push({...makeBaseProps(doc),type:'dimension',dimType:kind,p1:{x,y},p2:{x:x2,y:y2},textPos:{x:-10,y:-10}});
    }
    const r = dimension(parseDxf(writeDxf(doc)),auto);
    expect(r.added).toBe(2);
  });
  it('reuses visible transformed crosses from blocks', () => {
    const doc = raw([...plate,circle(80,40)]);
    doc.blocks.M = {name:'M',basePoint:{x:0,y:0},entities:[[10,0],[0,10]].map(([x,y])=>({
      ...makeBaseProps(doc),type:'line',linetype:'CENTER',p1:{x:-x,y:-y},p2:{x,y}}))};
    doc.entities.push({...makeBaseProps(doc),type:'insert',blockName:'M',position:{x:80,y:40},rotation:Math.PI/2,scaleX:1,scaleY:1});
    for (const source of [doc,parseDxf(writeDxf(doc))]) {
      expect(dimension(source,{...auto,symmetryAxes:false}).centerLinesAdded).toBe(0);
      expect(dimension(source,auto).centerLinesAdded).toBe(4);
      const selection = new Set(source.entities.filter(e=>e.type!=='insert').map(e=>e.id));
      const r = dimension(source,{...auto,selection,symmetryAxes:false});
      expect(r.centerLinesAdded).toBe(0);
      expect(r.warnings.join(' ')).not.toMatch(/partly selected/i);
    }
  });
  it.each([false,true])('previews the complete planned style with an existing dimension: %s', existing => {
    const doc = raw([...rectangle(2,1),circle(.4,.5,.125)],1);
    doc.dimStyle = {...doc.dimStyle,arrowSize:0.9,extOffset:0.12,extExtend:0.23};
    if(existing) doc.entities.push({...makeBaseProps(doc),type:'dimension',dimType:'linear',p1:{x:5,y:5},p2:{x:6,y:5},textPos:{x:5,y:6}});
    const preview = startSmartDim(doc,new Set()).nextState!;
    const applied = dimension(doc,auto);
    const expected = dims(applied.doc).slice(-applied.added).map(d=>computeDimensionGeometry(d,applied.doc));
    const rendering = {...doc,...preview.previewDimStyles};
    expect(preview.pendingEntities!.flatMap(d=>d.type==='dimension'?[computeDimensionGeometry(d,rendering)]:[])).toEqual(expected);
  });
  it.each(['two arcs','bulges','full arc','mixed'])('recognises four identical holes from %s', kind => {
    const source = raw([...plate,...holes.flatMap(([x,y],i) => {
      if (kind === 'mixed' && i < 3) return [circle(x,y)];
      if (kind === 'two arcs') return [arc(x,y,270,90), arc(x,y,90,270)];
      if (kind === 'full arc') return [arc(x,y,0,360)];
      return [bulge(x,y)];
    })]);
    const before = structuredClone(source.entities);
    const r = dimension(source,auto);
    expect(r.holeGroups).toEqual([{diameter:10,count:4}]);
    expect(r.doc.entities.slice(0,before.length)).toEqual(before);
    expect(r.quality?.markedHoles).toBe(4);
    expect(r.quality?.symmetryAxes).toEqual(['horizontal','vertical']);
    expect(r.added).toBe(7);
    expect(r.warnings).toEqual([]);
    expect(dimension(parseDxf(writeDxf(r.doc)),auto).added).toBe(0);
  });

  it('does not turn overlapping or open arcs into a hole', () => {
    const r = dimension(raw([...plate,arc(20,20,0,185),arc(20,20,180,355)]),auto);
    expect(r.holeGroups).toEqual([]);
    expect(r.quality?.reviewRequired).toBe(true);
  });

  it.each([
    ['outside', [...plate,circle(200,100)]],
    ['straddling', [...plate,circle(160,20,10)]],
    ['loose line', [plate[0],circle(20,20),circle(80,40)]],
    ['rotated', [...rectangle(160,80,0,0,Math.PI/6),circle(15,35)]],
    ['multiple parts', [...plate,...rectangle(160,80,200)]],
    ['internal cut', [...plate,...rectangle(20,10,30,30)]],
    ['flange', [circle(0,0,60),circle(-20,0),circle(20,0)]],
  ] as const)('reports uncertain references for %s', (kind,parts) => {
    const r = dimension(raw([...parts]),auto);
    expect(r.quality?.reviewRequired).toBe(true);
    expect(r.warnings.length).toBeGreaterThan(0);
    if (kind !== 'internal cut') expect(dims(r.doc).filter(e=>e.dimType === 'linear')).toHaveLength(0);
  });

  it('ignores a non-printing extension and does not mistake an enclosing frame for an omitted feature', () => {
    const d = raw([...plate,circle(20,20),entity('LINE',10,0,20,0,11,210,21,0)]);
    d.layers.push({...d.layers[0],name:'Construction',printable:false});
    d.entities[5].layer = 'Construction';
    expect(dimension(d,auto).overall).toEqual({width:160,height:80});
    const selection = new Set(d.entities.slice(0,5).map(e => e.id));
    d.entities.push({...makeBaseProps(d), type:'polyline',closed:true,
      vertices:[{x:-10,y:-10},{x:190,y:-10},{x:190,y:90},{x:-10,y:90}]});
    expect(dimension(d,{...auto,selection}).warnings).toEqual([]);
  });

  it('reports the omitted hole count and groups only indistinguishable diameters', () => {
    const d = raw([...plate,...holes.map(([x,y],i)=>circle(x,y,i<2?5:5.000005))]);
    expect(dimension(d,auto).holeGroups).toEqual([{diameter:10,count:4}]);
    const selection = new Set(d.entities.slice(0,6).map(e=>e.id));
    expect(dimension(d,{...auto,selection}).warnings.join(' ')).toMatch(/2 holes/i);
    const different = dimension(raw([...plate,circle(20,20),circle(140,20,5.002)]),{...auto,precision:2});
    expect(different.quality?.reviewRequired).toBe(true);
    expect(different.warnings.join(' ')).toMatch(/diameter/i);
  });

  it('fits a small inch drawing and preserves the imported units', () => {
    const r = dimension(raw([...rectangle(2,1),circle(.3,.5,.125),circle(1.7,.5,.125)],1), auto);
    expect(r.doc.settings.units).toBe('in');
    expect(resolveDimStyle(dims(r.doc)[0],r.doc).textHeight).toBeLessThanOrEqual(.125);
    expect(r.quality?.unresolved).toEqual([]);
  });

  it('does not offer an impossible pick step on an empty drawing or blocked dimension layer', () => {
    expect(startSmartDim(raw([]),new Set()).nextState).toBeNull();
    // A non-printing dimension layer is still refused with its name.
    const unprinted = raw(plate);
    unprinted.layers = [...unprinted.layers.filter(l=>l.name!=='DIMENSIONS'),{...unprinted.layers[0],name:'DIMENSIONS',printable:false}];
    const refused = startSmartDim(unprinted,new Set());
    expect(refused.nextState).toBeNull();
    expect(refused.logs?.join(' ')).toMatch(/DIMENSIONS/);
    // A locked, hidden or frozen DIMENSIONS layer is skipped, as by the other dimension commands
    // (annotationLayerFor, explode-et-niveau-01): the dimensions go on a usable layer instead.
    for (const change of [{locked:true},{visible:false},{frozen:true}]) {
      const doc = raw(plate);
      doc.layers = [...doc.layers.filter(l=>l.name!=='DIMENSIONS'),{...doc.layers[0],name:'DIMENSIONS',...change}];
      const plan = dimension(doc,{strategy:'auto'});
      const added = plan.doc.entities.filter(e=>e.type==='dimension');
      expect(added.length).toBeGreaterThan(0);
      expect(added.every(e=>e.layer!=='DIMENSIONS')).toBe(true);
    }
  });

  it.each(['layout','block'])('MCP plan, apply and Undo preserve the active style of an existing %s dimension', async place => {
    const d = raw(plate);
    d.dimStyle = {...d.dimStyle,precision:2};
    const old: DimensionEntity = {...makeBaseProps(d),type:'dimension',dimType:'linear',linearDir:'horizontal',
      p1:{x:5,y:5},p2:{x:25,y:5},textPos:{x:15,y:1}};
    if (place==='layout') d.layouts = [{...createBlankDocument().layouts[0],paperEntities:[old]}];
    else {
      d.blocks.M = {name:'M',basePoint:{x:0,y:0},entities:[old]};
      d.entities.push({...makeBaseProps(d),type:'insert',blockName:'M',position:{x:0,y:0},rotation:0,scaleX:1,scaleY:1});
    }
    const mgr = new AgentSessionManager();
    mgr.setSessionDocument('default',d,{resetHistory:true});
    const style = () => resolveDimStyle(old,mgr.getDocument());
    const before = style();
    for (const planOnly of [true,false]) {
      expect((await executeAgentTool(mgr,'cad_auto_dimension',{precision:3,textHeight:4,planOnly})).ok).toBe(true);
      expect(style()).toEqual(before);
      if (planOnly) expect(dims(mgr.getDocument())).toHaveLength(0);
      else expect(resolveDimStyle(dims(mgr.getDocument())[0],mgr.getDocument())).toMatchObject({precision:3,textHeight:4});
    }
    await executeAgentTool(mgr,'cad_undo_redo',{action:'undo'});
    expect(style()).toEqual(before);
    expect(mgr.getDocument().entities).toEqual(d.entities);
  });

  it('adds only missing axis sections around existing marks, including imported marks', () => {
    const initial = dimension(raw([...plate,circle(80,40,8)]),{...auto,symmetryAxes:false}).doc;
    for (const d of [initial,parseDxf(writeDxf(initial))]) {
      const result = dimension(d,auto);
      expect(result.centerLinesAdded).toBe(4);
      expect(result.doc.entities.slice(0,d.entities.length)).toEqual(d.entities);
      const lines = result.doc.entities.filter(e=>e.type==='line' && e.layer==='CENTER');
      for (const key of ['x','y'] as const) {
        const spans = lines.flatMap(e => e.type==='line' && e.p1[key]!==e.p2[key] ?
          [[e.p1[key],e.p2[key]].sort((a,b)=>a-b)] : []).sort((a,b)=>a[0]-b[0]);
        expect(spans).toHaveLength(3);
        for (let i=1;i<spans.length;i++) expect(spans[i][0]).toBeCloseTo(spans[i-1][1],7);
      }
      expect(dimension(parseDxf(writeDxf(result.doc)),auto).doc.entities).toHaveLength(result.doc.entities.length);
    }
  });
});
