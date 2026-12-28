import { describe, expect, it } from 'vitest';
import { createBlankDocument } from '@core/index';
import { startCommand } from '../../engine/commandRunner';
import { findNonPartSuspects } from '../cam/nestPrep';
import { cleanDocumentForLaser, getDefaultLaserProfile } from './laserCleanup';
import { nestParts2D } from '../cam/nestingEngine';
import { nestSheetsOnlyDoc } from '../cam/nestExport';
import { laserFileDocument } from '@dxf/laserFile';
import { parseDxf } from '@dxf/index';
import { writeDxf } from '@dxf/writer';
import { createPlaceEntitiesCommandState, handlePlaceEntitiesPoint } from '../../engine/annotatePlacement';
import { profileFromPoints, unfold, flatPattern, type Profile } from './unfold';

const bend = { angle: 90, up: true, mode: 'K' as const, value: 0.44 };
const u: Profile = { lengths: [40,80,40], bends: [bend,bend], thickness: 2, radius: 2, width: 150, inside: false };

describe('UNFOLD', () => {
  // Synthetic reference profiles, computed independently from outside bend deductions.
  it.each([
    {"units":"mm","thickness":1,"radius":1,"k":0.35,"angles":[90],"lengths":[22,25],"x":[21.060287520586556],"total":45.12057504117311},
    {"units":"mm","thickness":2,"radius":2,"k":0.44,"angles":[90,90],"lengths":[40,80,40],"x":[38.26194671058465,114.78584013175396],"total":153.0477868423386},
    {"units":"mm","thickness":3,"radius":4.5,"k":0.5,"angles":[45,-45],"lengths":[66,75,84],"x":[65.24959277239414,138.7487783171824],"total":221.99837108957652},
    {"units":"mm","thickness":4,"radius":4,"k":0.35,"angles":[135],"lengths":[88,100],"x":[75.04801662453457],"total":162.09603324906914},
    {"units":"mm","thickness":5,"radius":6.25,"k":0.44,"angles":[90,-90,-90,90],"lengths":[110,125,140,155,170],"x":[105.38661448070845,221.15984344212532,351.9330724035422,497.7063013649591],"total":663.0929158456676},
    {"units":"mm","thickness":6,"radius":9,"k":0.5,"angles":[45,-90,135,-45],"lengths":[132,150,168,186,204],"x":[130.49918554478828,273.42314905034596,413.77189051667295,576.1950395670189],"total":778.6942251118071},
    {"units":"mm","thickness":7,"radius":7,"k":0.35,"angles":[90],"lengths":[154,175],"x":[147.42201264410588],"total":315.84402528821175},
    {"units":"mm","thickness":8,"radius":10,"k":0.44,"angles":[90,90],"lengths":[176,200,224],"x":[168.6185831691335,353.8557495074005],"total":570.474332676534},
    {"units":"mm","thickness":9,"radius":13.5,"k":0.5,"angles":[45,-45],"lengths":[198,225,252],"x":[195.7487783171824,416.24633495154717],"total":665.9951132687296},
    {"units":"mm","thickness":10,"radius":10,"k":0.35,"angles":[135],"lengths":[220,250],"x":[187.62004156133642],"total":405.24008312267284},
    {"units":"in","thickness":0.0625,"radius":0.078125,"k":0.44,"angles":[90,-90,-90,90],"lengths":[1.375,1.5625,1.75,1.9375,2.125],"x":[1.3173326810088555,2.7644980430265664,4.399163405044278,6.221328767061989],"total":8.288661448070844},
    {"units":"in","thickness":0.125,"radius":0.1875,"k":0.5,"angles":[45,-90,135,-45],"lengths":[2.75,3.125,3.5,3.875,4.25],"x":[2.718733032183089,5.69631560521554,8.620247719097353,12.004063324312892],"total":16.22279635649598},
  ])('develops $angles at thickness $thickness $units', ({angles, thickness, radius, k, lengths, total, x}) => {
    const result = unfold({...u, thickness, radius, lengths,
      bends:angles.map(a=>({...bend,angle:Math.abs(a),up:a>0,value:k}))});
    expect(result.length).toBeCloseTo(total,9);
    expect(result.bends.map(b=>b.x)).toEqual(x.map(v=>expect.closeTo(v,9)));
  });

  it('opens the tool and carries the marks through nesting without cutting them', () => {
    const doc = createBlankDocument();
    expect(startCommand('UNFOLD',doc,new Set()).openDialog).toBe('unfold');
    const req = flatPattern(doc,u,unfold(u),true,'Up','Down');
    const state = createPlaceEntitiesCommandState(req);
    const placed = handlePlaceEntitiesPoint(state,{x:10,y:15},doc).docPatch!(doc);
    const result = nestParts2D(placed,placed.entities.map(e=>e.id),{
      sheetWidth:500,sheetHeight:400,spacing:4,quality:'fast',attachMarkings:true,
      excludeNonCuttingLayers:true,outputLayer:'NESTED',undecidedLayers:'mark',
    });
    expect.soft(findNonPartSuspects(placed,result.extractedParts)).toEqual([]);
    expect.soft(result.extractedParts[0].partName).toBeUndefined();
    const before = cleanDocumentForLaser(placed,getDefaultLaserProfile()).preview.before;
    const note = before.find(path=>path.cat==='text')!.d.split('Z')[0];
    const coords = note.match(/-?[\d.]+/g)!.map(Number);
    const span = (values:number[]) => Math.max(...values)-Math.min(...values);
    expect(span(coords.filter((_,i)=>i%2===1))).toBeGreaterThan(span(coords.filter((_,i)=>i%2===0)));
    const sheets = nestSheetsOnlyDoc(result.doc);
    expect(sheets.entities.filter(e=>e.nestCopy?.mark && e.layer==='BEND')).toHaveLength(4);
    const laser = parseDxf(writeDxf(laserFileDocument(sheets,true)),'nested.dxf');
    expect(laser.entities.filter(e=>e.layer==='BEND')).toHaveLength(0);
    expect(laser.entities.filter(e=>e.type==='polyline' && e.closed)).toHaveLength(1);
  });

  it('uses the centres of the developed arcs, with equivalent inside and outside dimensions', () => {
    const flat = unfold(u);
    expect(flat.length.toFixed(2)).toBe('153.05');
    expect(flat.bends[0].x).toBeCloseTo(38.26194671,7);
    expect(flat.bends[1].x).toBeCloseTo(114.78584013,7);
    expect(unfold({...u, inside:true, lengths:[38,76,38]}).length).toBeCloseTo(flat.length,10);
    expect(unfold({...u, bends:[{...bend,mode:'BA',value:4},{...bend,mode:'BD',value:3}]}).length).toBeCloseTo(153);
  });

  it('rejects invalid corners, impossible deductions and overlapping bend zones', () => {
    for (const bad of [{radius:0},{width:0},{thickness:-1},{lengths:[40,7,40]},{lengths:[3,80,40]},
      ...[0,180,NaN].map(angle=>({bends:[{...bend,angle},bend]})),
      {bends:[{...bend,mode:'BD' as const,value:8},bend]}]) {
      expect(unfold({...u,...bad}).issue).toBeTruthy();
    }
    expect(unfold({...u,lengths:[40,40,40,60],bends:[bend,bend,bend]}).issue?.field).toBe('profile');
    expect(profileFromPoints([{x:0,y:0},{x:0,y:1}])).toBeNull();
    expect(profileFromPoints([{x:0,y:0},{x:0,y:-40},{x:80,y:-40},{x:80,y:0}])?.lengths).toEqual(u.lengths);
  });

  it('places and reads back a closed cut and two bends with notes on their own layer', () => {
    const doc = createBlankDocument();
    const req = flatPattern(doc,u,unfold(u),true,'Up','Down');
    const state = createPlaceEntitiesCommandState(req);
    const out = handlePlaceEntitiesPoint(state,{x:10,y:15},doc);
    expect(out.logs?.join(' ')).toContain('K = 0.44 · BA = 90 × π/180 × (2 + 0.44 × 2)');
    const placed = out.docPatch!(doc);
    const laser = parseDxf(writeDxf(laserFileDocument(placed,true)),'cut.dxf');
    expect(laser.entities.map(e=>e.layer)).toEqual(['CUT']);
    const back = parseDxf(writeDxf(placed),'bracket.dxf');
    const cut = back.entities.find(e=>e.type==='polyline');
    if (cut?.type!=='polyline') throw Error('missing contour');
    expect(cut.closed && cut.layer).toBe('CUT');
    expect(cut.vertices[1].x - cut.vertices[0].x).toBeCloseTo(153.047787,5);
    const lines = back.entities.filter(e=>e.type==='line' && e.layer==='BEND');
    expect(lines).toHaveLength(2);
    expect(back.entities.filter(e=>e.type==='text' && e.layer==='BEND')).toHaveLength(2);
    expect(back.layers.find(l=>l.name==='BEND')?.linetype).toBe('DASHED');
    for (const [i,line] of lines.entries()) if (line.type==='line') {
      expect(line.p1.x).toBeCloseTo([48.261947,124.78584][i],5);
      expect(line.p2.y-line.p1.y).toBeCloseTo(150);
    }
  });
});
