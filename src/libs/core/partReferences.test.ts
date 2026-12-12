import { describe, expect, it } from 'vitest';
import { parseDxf, writeDxf } from '../dxf';
import { makeBaseProps, resolveDimStyle } from './entityOps';
import { autoDimensionDocument as dimension } from './partDimensions';
import { startSmartDim } from '../../engine/smartDim';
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
    for (const change of [{locked:true},{printable:false},{visible:false},{frozen:true}]) {
      const doc = raw(plate);
      doc.layers = [...doc.layers.filter(l=>l.name!=='DIMENSIONS'),{...doc.layers[0],name:'DIMENSIONS',...change}];
      const result = startSmartDim(doc,new Set());
      expect(result.nextState).toBeNull();
      expect(result.logs?.join(' ')).toMatch(/DIMENSIONS/);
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
