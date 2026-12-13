import { arcSweepCCW, polarPoint, type BBox, type CurvePrimitive, type Point2D } from '@geom/index';
import type { CadDocument, CadEntity } from './types';
import { entityToPrimitives } from './entityOps';

export type SheetDetail =
  | { kind: 'radius'; center: Point2D; radius: number }
  | { kind: 'slot'; center: Point2D; width: number; length: number; angle: number }
  | { kind: 'chamfer'; corner: Point2D; dx: number; dy: number };

type Segment = Extract<CurvePrimitive, {kind:'segment'}>;
type Arc = Extract<CurvePrimitive, {kind:'arc'}>;
const distance = (a:Point2D,b:Point2D) => Math.hypot(a.x-b.x,a.y-b.y);

// A slot needs two outward-facing semicircles AND both tangent sides.
// Recognise corner clips only between straight edges of the outer envelope.
export function sheetDetails(doc: CadDocument, geometry: CadEntity[], b: BBox) {
  const size = Math.max(b.maxX-b.minX,b.maxY-b.minY);
  const tol = Math.max(1e-9,size*1e-6);
  const near = (a:number,c:number) => Math.abs(a-c) <= tol;
  const lines: Segment[] = [], arcs: Arc[] = [];
  for (const e of geometry) {
    if (!['line','arc','polyline','rect'].includes(e.type)) continue;
    for (const p of entityToPrimitives(e,doc)) {
      if (p.kind==='segment') lines.push(p);
      if (p.kind==='arc') arcs.push(p);
    }
  }
  const details: SheetDetail[] = [];
  if (lines.length + arcs.length > 2000) return {details,limited:true};
  const halves = arcs.filter(a => Math.abs(arcSweepCCW(a.startAngle,a.endAngle)-Math.PI)*a.radius <= tol);
  const used = new Set<Arc>();
  const ends = (a:Arc) => [polarPoint(a.center,a.radius,a.startAngle),polarPoint(a.center,a.radius,a.endAngle)];
  const facesAway = (a:Arc,other:Arc) => {
    const mid = polarPoint(a.center,a.radius,a.startAngle+(a.clockwise?-1:1)*Math.PI/2);
    return near(distance(mid,other.center),distance(a.center,other.center)+a.radius);
  };
  const links = (p:Point2D,q:Point2D) => lines.some(l=>
    (distance(l.p1,p)<=tol && distance(l.p2,q)<=tol) || (distance(l.p2,p)<=tol && distance(l.p1,q)<=tol));
  let budget = 2_000_000;
  for (const a of halves) {
    if (used.has(a)) continue;
    for (const other of halves) {
      if (used.has(other) || !near(a.radius,other.radius)) continue;
      const p=a.center, q=other.center, span=distance(p,q);
      if (span<=tol || !facesAway(a,other) || !facesAway(other,a)) continue;
      const r=a.radius;
      const center={x:(p.x+q.x)/2,y:(p.y+q.y)/2};
      const dx=Math.abs(p.x-q.x)/2+r, dy=Math.abs(p.y-q.y)/2+r;
      if (center.x-dx<=b.minX+tol || center.x+dx>=b.maxX-tol ||
          center.y-dy<=b.minY+tol || center.y+dy>=b.maxY-tol) continue;
      budget -= 2*lines.length;
      if (budget<0) return {details,limited:true};
      const tangent = (sign:number) => {
        const x=sign*r*(q.y-p.y)/span, y=sign*r*(p.x-q.x)/span;
        const u={x:p.x+x,y:p.y+y}, v={x:q.x+x,y:q.y+y};
        return ends(a).some(t=>distance(t,u)<=tol) && ends(other).some(t=>distance(t,v)<=tol) && links(u,v);
      };
      if (!tangent(1) || !tangent(-1)) continue;
      details.push({kind:'slot',center,width:2*r,length:span+2*r,angle:(Math.atan2(q.y-p.y,q.x-p.x)*180/Math.PI+180)%180});
      used.add(a); used.add(other);
      break;
    }
  }
  for (const a of arcs) if (!used.has(a)) details.push({kind:'radius',center:a.center,radius:a.radius});
  for (const {p1,p2} of lines) {
    const dx=Math.abs(p1.x-p2.x),dy=Math.abs(p1.y-p2.y);
    if (dx<=tol || dy<=tol) continue;
    for (const [v,h] of [[p1,p2],[p2,p1]]) {
      if (!(near(v.x,b.minX)||near(v.x,b.maxX)) || !(near(h.y,b.minY)||near(h.y,b.maxY))) continue;
      const continues = (p:Point2D,axis:'x'|'y') => lines.some(l=>
        near(l.p1[axis],l.p2[axis]) && distance(l.p1,l.p2)>tol &&
        (distance(l.p1,p)<=tol || distance(l.p2,p)<=tol));
      if (continues(v,'x') && continues(h,'y')) details.push({kind:'chamfer',corner:{x:v.x,y:h.y},dx,dy});
    }
  }
  return {details,limited:false};
}
