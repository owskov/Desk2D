import { distSegmentToSegment, type PolylineVertex } from '@geom/index';
import { makeBaseProps, type CadDocument, type CadEntity, type Layer } from '@core/index';
import type { PlaceEntitiesRequest } from '../../engine/annotatePlacement';

export interface Bend {
  angle: number;
  up: boolean;
  mode: 'K' | 'BA' | 'BD';
  value: number;
}

export interface Profile {
  lengths: number[];
  bends: Bend[];
  thickness: number;
  radius: number;
  width: number;
  inside: boolean;
}

export function profileFromPoints(points: readonly PolylineVertex[]) {
  if (points.length < 3 || points.some(p => p.bulge)) return null;
  const lengths: number[] = [];
  const bends: Bend[] = [];
  let previous = 0;
  for (let i = 1; i < points.length; i++) {
    const dx = points[i].x - points[i-1].x, dy = points[i].y - points[i-1].y;
    const heading = Math.atan2(dy, dx);
    lengths.push(Math.hypot(dx, dy));
    if (i > 1) {
      const turn = heading - previous;
      const signed = Math.atan2(Math.sin(turn), Math.cos(turn)) * 180 / Math.PI;
      bends.push({ angle: Math.abs(signed), up: signed > 0, mode: 'K', value: 0.44 });
    }
    previous = heading;
  }
  return { lengths, bends };
}

export function profilePoints(p: Profile) {
  const points = [{x: 0, y: 0}];
  // Orient the hat with its feet on the baseline.
  let heading = p.bends.length === 4 && p.bends.map(b => +b.up).join('') === '1001' ? 0 : -Math.PI / 2;
  p.lengths.forEach((length, i) => {
    points.push({x: points[i].x + length * Math.cos(heading), y: points[i].y + length * Math.sin(heading)});
    const bend = p.bends[i];
    if (bend) heading += (bend.up ? 1 : -1) * bend.angle * Math.PI / 180;
  });
  return points;
}

type Issue = { field: 'thickness' | 'radius' | 'width' | 'length' | 'angle' | 'value' | 'profile'; index?: number; min?: number };
interface Development {
  length: number;
  bends: { x: number; ba: number; outsideSetback: number }[];
  issue?: Issue;
}

const positive = (v: number) => Number.isFinite(v) && v > 0;
function invalid(field: Issue['field'], index?: number, min?: number): Development {
  return { length: 0, bends: [], issue: {field, index, min} };
}

/** Dimensions run to virtual sharps. A deduction is always relative to OUTSIDE sharps.
 * Between two corners both tangent setbacks consume part of the same straight flange. */
export function unfold(p: Profile): Development {
  const { thickness, radius, inside } = p;
  for (const field of ['thickness','radius','width'] as const) if (!positive(p[field])) return invalid(field);
  if (!p.bends.length || p.lengths.length !== p.bends.length + 1) return invalid('profile');
  const setbacks = [0];
  const bends: Development['bends'] = [];
  for (const [i, b] of p.bends.entries()) {
    if (!(b.angle > 1e-9 && b.angle < 180 - 1e-9)) return invalid('angle',i);
    const radians = b.angle * Math.PI / 180;
    const tan = Math.tan(radians / 2);
    const outsideSetback = (radius + thickness) * tan;
    setbacks.push(inside ? radius * tan : outsideSetback);
    if (!Number.isFinite(b.value) || (b.mode === 'K' && (b.value < 0 || b.value > 1))) return invalid('value',i);
    const ba = b.mode === 'K' ? radians * (radius + b.value * thickness)
      : b.mode === 'BD' ? 2 * outsideSetback - b.value : b.value;
    if (!positive(ba)) return invalid('value',i);
    bends.push({ba, outsideSetback, x:0});
  }
  setbacks.push(0);
  let length = 0;
  for (const [i, flange] of p.lengths.entries()) {
    const min = setbacks[i] + setbacks[i+1];
    if (!positive(flange) || flange < min - 1e-12 * min) return invalid('length',i,min);
    length += Math.max(0, flange - min);
    if (bends[i]) {
      bends[i].x = length + bends[i].ba / 2;
      length += bends[i].ba;
    }
  }
  if (!positive(length)) return invalid('profile');
  const pts = profilePoints(p);
  for (let i = 1; i < pts.length; i++) {
    for (let j = i + 2; j < pts.length; j++) {
      if (distSegmentToSegment(pts[i-1],pts[i],pts[j-1],pts[j]) < 1e-9) return invalid('profile');
    }
  }
  return {length,bends};
}

export function flatPattern(doc: CadDocument, p: Profile, flat: Development, notes: boolean, up: string, down: string): PlaceEntitiesRequest {
  if (flat.issue) throw Error('Invalid profile');
  const layers: Layer[] = [];
  function layer(name: string, color: string, linetype: Layer['linetype']) {
    const found = doc.layers.find(l => l.name.toUpperCase() === name);
    if (found) return found.name;
    layers.push({name,color,linetype,lineweight:0.25,visible:true,frozen:false,locked:false,printable:true});
    return name;
  }
  const cut = layer('CUT','#ffffff','CONTINUOUS');
  const marking = layer('BEND','#38bdf8','DASHED');
  const w = p.width, l = flat.length;
  const entities: CadEntity[] = [{...makeBaseProps(doc),type:'polyline',layer:cut,closed:true,
    vertices:[{x:0,y:0},{x:l,y:0},{x:l,y:w},{x:0,y:w}]}];
  flat.bends.forEach(({x},i) => {
    const b = p.bends[i];
    entities.push({...makeBaseProps(doc),type:'line',layer:marking,linetype:'DASHED',p1:{x,y:0},p2:{x,y:w}});
    if (!notes) return;
    const text = `${i+1}  ${+b.angle.toFixed(5)}° ${b.up ? up : down} R${+p.radius.toPrecision(8)}`;
    const height = Math.min(w / (text.length * 1.3), w / 32, (x - (flat.bends[i-1]?.x ?? 0)) / 3);
    entities.push({...makeBaseProps(doc),type:'text',layer:marking,text,height,align:'center',
      position:{x:x-height*0.6,y:w/2},rotation:Math.PI/2});
  });
  const units = doc.settings.units;
  const n = (value: number) => +value.toPrecision(12);
  const report = p.bends.map(({angle,mode,value},i) => {
    const {x,ba} = flat.bends[i];
    const formula = mode === 'K' ? `${n(angle)} × π/180 × (${n(p.radius)} + ${n(value)} × ${n(p.thickness)}) = `
      : mode === 'BD' ? `2 × (${n(p.radius)} + ${n(p.thickness)}) × tan(${n(angle/2)}°) − ${n(value)} = ` : '';
    return `UNFOLD #${i+1} · ${mode} = ${n(value)} · BA = ${formula}${n(ba)} ${units} · x = ${n(x)} ${units}`;
  });
  report.push(`UNFOLD · S = ${p.inside?'R':'(R + t)'} × tan(α/2) · L = Σ l − 2Σ S + Σ BA = ${n(l)} ${units}`);
  return {label:'UNFOLD',entities,layers,report,anchor:{x:0,y:0},stamp:true,returnTo:{dialog:'unfold',draftKey:'UNFOLD'}};
}
