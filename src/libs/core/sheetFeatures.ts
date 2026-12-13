import type { BBox, Point2D } from '@geom/index';
import type { CadDocument } from './types';
import type { AutoDimensionResult } from './partDimensions';
import type { SheetDetail } from './sheetDetails';
import type { SheetOrigin } from './drawingReview';
import { entityToPrimitives } from './entityOps';
import { mmPerUnit } from './v4SymbolLibrary';

type Features = NonNullable<AutoDimensionResult['sheetFeatures']>;
export interface Coordinate { ref:string; point:Point2D; group:string }

export function locateFeatures(doc:CadDocument,f:Features,b:BBox,datum:SheetOrigin) {
  const size=Math.max(b.maxX-b.minX,b.maxY-b.minY);
  const tol=Math.max(1e-9,size*1e-6);
  const near=(a:number,c:number)=>Math.abs(a-c)<=tol;
  const name=datum==='auto'?(f.circular?'centre':'lower left'):datum;
  const origin=name==='centre'?{x:(b.minX+b.maxX)/2,y:(b.minY+b.maxY)/2}:
    {x:name.endsWith('left')?b.minX:b.maxX,y:name.startsWith('upper')?b.maxY:b.minY};
  if (f.circular !== (name==='centre')) throw new Error('Use Centre for round stock and a corner for straight reference edges.');
  let xEdge=false,yEdge=false;
  const coordinates:Coordinate[]=[];
  const warnings:string[]=[];
  let bends=0,steps=0;
  for(const e of f.geometry) {
    if(e.type==='circle')continue;
    if (e.type==='line' && /^(bend|fold|buk)(?:$|[-_ ])/i.test(e.layer)) {
      bends++;
      for(const point of [e.p1,e.p2]) coordinates.push({ref:'B'+bends,point,group:'Bend'});
      continue;
    }
    for(const p of entityToPrimitives(e,doc)) {
      if(p.kind!=='segment') continue;
      for(const [u,v] of [[p.p1,p.p2],[p.p2,p.p1]]) {
        if(!near(u.x,origin.x)||!near(u.y,origin.y)) continue;
        if(near(v.y,origin.y)&&!near(v.x,origin.x)) xEdge=true;
        if(near(v.x,origin.x)&&!near(v.y,origin.y)) yEdge=true;
      }
    }
    // Preserve vertex order on closed, orthogonal outlines. Do not assign
    // machining meaning to diagonals or chord endpoints on a bulged polyline.
    if(e.type!=='polyline'||!e.closed||e.vertices.length<=4) continue;
    const vs=e.vertices;
    if (vs.some((p,i)=>{
      const q=vs[(i+1)%vs.length];
      return p.bulge || (!near(p.x,q.x)&&!near(p.y,q.y));
    })) continue;
    if(!vs.some(p=>near(p.x,b.minX))||!vs.some(p=>near(p.x,b.maxX))||
       !vs.some(p=>near(p.y,b.minY))||!vs.some(p=>near(p.y,b.maxY)))continue;
    for(const p of vs) coordinates.push({ref:'P'+(++steps),point:{x:p.x,y:p.y},group:'Outline'});
  }
  if (!f.circular && !(xEdge&&yEdge)) {
    if (datum!=='auto') throw new Error('The selected corner lacks two meeting straight edges. Choose another corner or Auto.');
    warnings.push('Virtual lower-left origin. Verify the reference edges before machining.');
  }
  if (bends) warnings.push('Bend layer endpoints only. Check direction, allowance and angles separately.');
  if (steps) warnings.push('Outline points follow the closed polyline. Verify the step locations.');
  if (coordinates.length>100) {
    warnings.push('Too many outline or bend points for a coordinate table. Check them manually.');
    coordinates.length=0;
  }
  return {origin,name,coordinates,warnings,bends,steps};
}

export function inspectFeatures(doc:CadDocument,f:Features,details:SheetDetail[],scale:number,b:BBox) {
  const tol=Math.max(b.maxX-b.minX,b.maxY-b.minY)*1e-6;
  const near=(a:number,c:number)=>Math.abs(a-c)<=tol;
  const nearPoint=(a:Point2D,b:Point2D)=>Math.hypot(a.x-b.x,a.y-b.y)<=tol;
  const patterns:string[]=[];
  const views:{reason:string;centre:Point2D; magnification:number}[]=[];
  const suggest=(reason:string,p:Point2D,length:number)=>{
    const onPaper=length*mmPerUnit(doc.settings.units)/scale;
    if (views.length>=8 || onPaper>=6 || onPaper<=0 || views.some(v=>nearPoint(v.centre,p)))return;
    views.push({reason,centre:p,magnification:onPaper<1.5?10:onPaper<3?5:2});
  };
  for (const d of details) {
    if(d.kind==='chamfer')suggest('Corner clip',d.corner,Math.min(d.dx,d.dy));
    else suggest(d.kind==='slot'?'Slot width':'Arc radius',d.center,d.kind==='slot'?d.width:d.radius);
  }
  for(const h of f.holes)suggest('Small hole',h.center,h.radius*2);
  const fmt=(n:number)=>String(Number(n.toPrecision(8)));
  if(f.circular) {
    const centre=f.origin;
    const holes=f.holes.filter(h=>!nearPoint(h.center,centre));
    const radius=(p:Point2D)=>Math.hypot(p.x-centre.x,p.y-centre.y);
    if(holes.length>=3 && holes.every(h=>near(h.radius,holes[0].radius)&&near(radius(h.center),radius(holes[0].center)))) {
      const angles=holes.map(h=>Math.atan2(h.center.y-centre.y,h.center.x-centre.x)).sort((a,b)=>a-b);
      if(angles.every((a,i)=>Math.abs(a-angles[0]-i*2*Math.PI/holes.length)<1e-6))
        patterns.push(holes.length+' holes on PCD '+fmt(2*radius(holes[0].center))+' at '+fmt(360/holes.length)+'°');
    }
  } else if (f.holes.length>=3 && f.holes.length<=1000 && f.holes.every(h=>near(h.radius,f.holes[0].radius))) {
    const axis=(key:'x'|'y')=>{
      const sorted=f.holes.map(h=>h.center[key]).sort((a,b)=>a-b);
      const points:number[]=[];
      for(const n of sorted)if(!points.length||!near(n,points[points.length-1]))points.push(n);
      const pitch=points.length>1?points[1]-points[0]:0;
      return {points,pitch,regular:points.every((v,i)=>near(v,points[0]+pitch*i))};
    };
    const x=axis('x'),y=axis('y');
    if(x.regular && y.regular && x.points.length*y.points.length===f.holes.length &&
        x.points.every(x=>y.points.every(y=>f.holes.some(h=>nearPoint(h.center,{x,y})))))
      patterns.push(x.points.length+' × '+y.points.length+' hole pattern. Pitch X '+fmt(x.pitch)+', Y '+fmt(y.pitch));
  }
  return {patterns,views};
}
