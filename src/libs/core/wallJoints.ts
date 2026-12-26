import { computeMLineOutlines, cross, dist, distPointToSegment, intersectInfiniteLines, sub, type Point2D } from '@geom/index';
import { withFirstWallDimensions } from './unitStyleDefaults';
import { isEntityLocked, isEntityVisible } from './colors';
import type { CadDocument, MLineEntity } from './types';

type Segment = [Point2D, Point2D];
type Joint = NonNullable<MLineEntity['joints']>[number];
type Faces = ReturnType<typeof computeMLineOutlines>;
const faces = (w: MLineEntity) => computeMLineOutlines(w.points, w.width, w.justification, w.closed);

// Only a new endpoint explicitly placed on an existing wall can form a joint.
// Keep the original paths intact. Re-evaluate the contact after MOVE, ERASE or Undo.
function contact(branch: MLineEntity, host: MLineEntity, end: 0 | 1, i: number) {
  const n = branch.points.length;
  const k = end ? n - 1 : 0;
  const next = end ? k - 1 : 1;
  const p = branch.points[k], q = branch.points[next];
  const j = (i + 1) % host.points.length;
  const a = host.points[i], b = host.points[j];
  if (!p || !q || !a || !b || (!host.closed && j === 0) || branch.closed) return;
  const len = dist(a,b);
  if (len < 1e-8 || dist(p,q) < 1e-8) return;
  const side = cross(sub(b,a), sub(q,p)) / len;
  if (Math.abs(side) < 1e-6 * dist(p,q)) return;
  const offset = cross(sub(b,a), sub(p,a)) / len;
  const along = ((p.x-a.x)*(b.x-a.x)+(p.y-a.y)*(b.y-a.y)) / len;
  const top = host.justification === 'top' ? 0 : host.justification === 'bottom' ? host.width : host.width/2;
  const eps = 1e-7 * host.width;
  if (offset > top+eps || offset < top-host.width-eps || along < -eps || along > len+eps) return;
  if (host.openings?.some(o => o.segmentIndex === i && Math.abs(o.offsetAlong-along) < (o.width+branch.width)/2)) return;
  const corner = !host.closed && i === 0 && along <= eps ? i
    : !host.closed && j === host.points.length-1 && along >= len-eps ? j : -1;
  return { k, next, j, corner, side, p };
}

export function appendWall(doc: CadDocument, wall: MLineEntity): CadDocument {
  doc = withFirstWallDimensions(doc);
  const joints: Joint[] = [];
  if (wall.closed) return { ...doc, entities: [...doc.entities, wall] };
  const entities = doc.entities.map(host => {
    if (host.type !== 'mline' || !isEntityVisible(host, doc) || isEntityLocked(host, doc)) return host;
    const added: Joint[] = [];
    for (const end of [0,1] as const) {
      for (let i=0; i<host.points.length-(host.closed ? 0 : 1); i++) {
        if (!contact(wall, host, end, i)) continue;
        const joint = { branch: wall.id, host: host.id, end, segment: i };
        added.push(joint);
        joints.push(joint);
        break;
      }
    }
    return added.length ? { ...host, joints: [...(host.joints ?? []), ...added] } : host;
  });
  return { ...doc, entities: [...entities, joints.length ? { ...wall, joints } : wall] };
}

const wallsByScene = new WeakMap<CadDocument['entities'], Map<string,MLineEntity>>();
function wallMap(doc: CadDocument) {
  let walls = wallsByScene.get(doc.entities);
  if (!walls) {
    walls = new Map();
    for (const e of doc.entities) if (e.type === 'mline') walls.set(e.id,e);
    wallsByScene.set(doc.entities,walls);
  }
  return walls;
}

// Modify only the temporary outlines. At an elbow both pairs of faces meet at their
// intersections. At a tee only the face on the branch side gets an interruption.
export function jointOutlines(wall: MLineEntity, doc?: CadDocument) {
  const outlines = faces(wall);
  const cuts: Segment[] = [];
  const caps = [!wall.closed && wall.caps, !wall.closed && wall.caps];
  if (!doc || !wall.joints?.length) return { outlines, cuts, caps };
  const walls = wallMap(doc);
  for (const link of wall.joints) {
    const branch = walls.get(link.branch), host = walls.get(link.host);
    if (!branch || !host || (wall.id !== branch.id && wall.id !== host.id)) continue;
    if (!isEntityVisible(branch,doc) || !isEntityVisible(host,doc)) continue;
    const i = link.segment;
    const hit = contact(branch,host,link.end,i);
    if (!hit) continue;
    const { k, next, j, corner, side, p } = hit;
    const b = faces(branch), h = faces(host);
    const near = side > 0 ? 'left' : 'right';
    const far = side > 0 ? 'right' : 'left';
    // Looking from the junction down each wall, the two inner edges turn towards each other.
    const turnsRight = (side > 0) === (corner === i);
    const inner = turnsRight !== Boolean(link.end) ? 'right' : 'left';
    const meet = (bf: keyof Faces, hf: keyof Faces) => {
      const t = intersectInfiniteLines(b[bf][k], b[bf][next], h[hf][i], h[hf][j]);
      if (!t || t.t1 >= 1 || dist(t.point,p) > 5*(branch.width+host.width)) return;
      if (corner < 0 && (t.t2 < -1e-8 || t.t2 > 1+1e-8)) return;
      return t.point;
    };
    const leftFace = corner < 0 || inner === 'left' ? near : far;
    const rightFace = corner < 0 || inner === 'right' ? near : far;
    const l = meet('left',leftFace), r = meet('right',rightFace);
    if (!l || !r) continue;
    if (wall.id === branch.id) {
      outlines.left[k] = l;
      outlines.right[k] = r;
      caps[link.end] = false;
    } else if (corner >= 0) {
      outlines[leftFace][corner] = l;
      outlines[rightFace][corner] = r;
      caps[corner === 0 ? 0 : 1] = false;
    } else cuts.push([l,r]);
  }
  return { outlines, cuts, caps };
}

export function finishWallSegments(parts: Segment[], { outlines, cuts, caps }: ReturnType<typeof jointOutlines>) {
  for (const [a,b] of cuts) {
    const mid = { x: (a.x+b.x)/2, y: (a.y+b.y)/2 };
    const index = parts.findIndex(([u,v]) => distPointToSegment(mid,u,v)<1e-7 &&
      distPointToSegment(a,u,v)<1e-7 && distPointToSegment(b,u,v)<1e-7);
    if (index < 0) continue;
    const [u,v] = parts[index];
    const [first,last] = dist(u,a)<dist(u,b) ? [a,b] : [b,a];
    parts.splice(index,1);
    if (dist(u,first)>1e-8) parts.push([u,first]);
    if (dist(last,v)>1e-8) parts.push([last,v]);
  }
  const { left, right } = outlines;
  if (left.length > 1) {
    if (caps[0]) parts.push([left[0],right[0]]);
    if (caps[1]) parts.push([left[left.length-1],right[right.length-1]]);
  }
  return parts;
}
