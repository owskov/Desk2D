import type { BBox, Point2D } from '@geom/index';
import type { CadDocument } from './types';
import type { AutoDimensionResult } from './partDimensions';
import type { SheetDetail } from './sheetDetails';
import type { SheetOrigin } from './drawingReview';
import { entityToPrimitives } from './entityOps';
import { mmPerUnit } from './v4SymbolLibrary';

type Features = NonNullable<AutoDimensionResult['sheetFeatures']>;
export interface Coordinate { ref:string; point:Point2D; group:string }
/** A line on a bend layer. axis is the drawing axis it runs along, or null when it is diagonal. */
export interface BendLine { ref:string; id:string; p1:Point2D; p2:Point2D; length:number; axis:'x'|'y'|null; hasReferenceEdge:boolean }

export function locateFeatures(doc:CadDocument,f:Features,b:BBox,datum:SheetOrigin) {
  const size=Math.max(b.maxX-b.minX,b.maxY-b.minY);
  const tol=Math.max(1e-9,size*1e-6);
  const near=(a:number,c:number)=>Math.abs(a-c)<=tol;
  const name=datum==='auto'?(f.circular?'centre':'lower left'):datum;
  const origin=name==='centre'?{x:(b.minX+b.maxX)/2,y:(b.minY+b.maxY)/2}:
    {x:name.endsWith('left')?b.minX:b.maxX,y:name.startsWith('upper')?b.maxY:b.minY};
  if (f.circular !== (name==='centre')) throw new Error('Use Centre for round stock and a corner for straight reference edges.');
  let xEdge=false,yEdge=false;
  let horizontalDatum=false,verticalDatum=false;
  const coordinates:Coordinate[]=[];
  const warnings:string[]=[];
  const bendLines:BendLine[]=[];
  let steps=0;
  for(const e of f.geometry) {
    if(e.type==='circle')continue;
    if (e.type==='line' && /^(bend|fold|buk)(?:$|[-_ ])/i.test(e.layer)) {
      // One row per bend line. Only a line along X or Y has a distance from a straight reference edge.
      const axis=near(e.p1.y,e.p2.y)?'x':near(e.p1.x,e.p2.x)?'y':null;
      // Two inserts of one block share child IDs. Keep each bend's own key.
      const same=bendLines.filter(b=>b.id===e.id||b.id.startsWith(e.id+'#')).length;
      bendLines.push({ref:'B'+(bendLines.length+1),id:same?e.id+'#'+same:e.id,p1:{...e.p1},p2:{...e.p2},
        length:Math.hypot(e.p2.x-e.p1.x,e.p2.y-e.p1.y),axis,hasReferenceEdge:false});
      continue;
    }
    for(const p of entityToPrimitives(e,doc)) {
      if(p.kind!=='segment') continue;
      // A straight datum can remain on one side of a rounded or clipped corner.
      if(near(p.p1.y,origin.y)&&near(p.p2.y,origin.y)&&!near(p.p1.x,p.p2.x)) horizontalDatum=true;
      if(near(p.p1.x,origin.x)&&near(p.p2.x,origin.x)&&!near(p.p1.y,p.p2.y)) verticalDatum=true;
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
  // Exploded DXFs often have unordered LINE edges. Only accept one closed,
  // unbranched orthogonal loop. Never bridge a gap or change the source.
  if (!steps && !bendLines.length && !f.circular && f.geometry.length<=100+f.holes.length) {
    const edges=f.geometry.filter(e=>e.type!=='circle');
    if (edges.length>4 && edges.length<=100 && edges.every(e=>e.type==='line')) {
      const points=orderedSteps(edges);
      for (const point of points) coordinates.push({ref:'P'+(++steps),point,group:'Outline'});
    }
  }
  function orderedSteps(edges:{p1:Point2D;p2:Point2D}[]):Point2D[] {
    const same=(a:Point2D,b:Point2D)=>near(a.x,b.x)&&near(a.y,b.y);
    if(edges.some(({p1:a,p2:b})=>near(a.x,b.x)===near(a.y,b.y)))return [];
    const start=edges.flatMap(e=>[e.p1,e.p2]).sort((a,b)=>a.y-b.y||a.x-b.x)[0];
    const points=[start];
    const left=new Set(edges);
    while(left.size) {
      const current=points[points.length-1];
      const next=[...left].filter(e=>same(current,e.p1)||same(current,e.p2));
      if(next.length!==(points.length===1?2:1))return [];
      const edge=next.find(e=>near(e.p1.y,e.p2.y))??next[0];
      left.delete(edge);
      const end=same(current,edge.p1)?edge.p2:edge.p1;
      if(!left.size)return same(end,start)?points:[];
      if(points.some(p=>same(end,p)))return [];
      points.push(end);
    }
    return [];
  }
  const virtual=!f.circular && !(xEdge&&yEdge);
  if (virtual) {
    if (datum!=='auto') throw new Error('The selected corner lacks two meeting straight edges. Choose another corner or Auto.');
    warnings.push('Virtual lower-left origin. Verify the reference edges before machining.');
  }
  for(const bend of bendLines) {
    bend.hasReferenceEdge=!f.circular && (bend.axis==='x'?horizontalDatum:bend.axis==='y' && verticalDatum);
  }
  if (bendLines.length) warnings.push('One row per bend line: distance from the reference edge, extent and length. Bend allowance is not calculated.');
  if (bendLines.some(b=>!b.axis)) warnings.push('A bend line that is not parallel to X or Y shows ? for its position. Check it on the drawing.');
  if (steps) warnings.push('Outline points follow the closed contour. Verify the step locations.');
  const bends=bendLines.length;
  if (coordinates.length+bendLines.length>100) {
    warnings.push('Too many outline or bend points for a coordinate table. Check them manually.');
    coordinates.length=0;
    bendLines.length=0;
  }
  return {origin,name,virtual,coordinates,bendLines,warnings,bends,steps};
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
