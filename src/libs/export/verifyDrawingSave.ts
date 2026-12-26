import type { Point2D } from '@geom/index';
import { ordinateMeasurement, withLayerTableSpelling, type CadDocument, type CadEntity } from '@core/index';
import { hasHeapRoomToApplyImport, isJsHeapNearLimit } from '@core/memoryGuard';
import { parseDwg } from '@dwg/reader';
import { parseDxfBytesAsync } from '@dxf/parser';
import { deserializeProject } from './projectIO';

export function openedDxfVersion(buffer: ArrayBuffer) {
  const header = new TextDecoder().decode(new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 65536)));
  if (header.startsWith('AutoCAD Binary DXF')) return;
  const version = /\$ACADVER\s+1\s+(AC\d{4})\b/i.exec(header)?.[1];
  if (version === 'AC1015' || version === 'AC1024' || version === 'AC1032') return version;
}

const near = (a: number, b: number) => Math.abs(a - b) <= 1e-7 + 1e-13 * Math.max(Math.abs(a), Math.abs(b));
const same = (a: Point2D, b: Point2D) => near(a.x, b.x) && near(a.y, b.y);
const ORIGIN: Point2D = { x: 0, y: 0 };
function matches(a: CadEntity, b: CadEntity) {
  if (a.type !== b.type || a.layer !== b.layer) return false;
  switch (a.type) {
    case 'line': return b.type === 'line' && same(a.p1, b.p1) && same(a.p2, b.p2);
    case 'arc': case 'circle':
      return (b.type === 'arc' || b.type === 'circle') && same(a.center, b.center) && near(a.radius, b.radius) &&
        (a.type === 'circle' || (b.type === 'arc' && near(Math.sin(a.startAngle), Math.sin(b.startAngle)) &&
          near(Math.cos(a.startAngle), Math.cos(b.startAngle)) && near(Math.sin(a.endAngle), Math.sin(b.endAngle)) &&
          near(Math.cos(a.endAngle), Math.cos(b.endAngle))));
    case 'insert': return b.type === 'insert' && a.blockName === b.blockName && same(a.position, b.position)
      && near(a.scaleX,b.scaleX) && near(a.scaleY,b.scaleY);
    case 'text': return b.type === 'text' && a.text === b.text && same(a.position, b.position);
    case 'mtext': return b.type === 'mtext' && a.text === b.text && same(a.position, b.position);
    case 'leader': return b.type === 'leader' && a.text === b.text && a.points.length === b.points.length &&
      a.points.every((p,i) => same(p, b.points[i]));
    case 'table': return b.type === 'table' && same(a.position, b.position) && a.rows === b.rows && a.cols === b.cols &&
      a.cells.every((row,r) => row.every((value,c) => value === b.cells[r]?.[c]));
    case 'dimension': return b.type === 'dimension' && a.dimType === b.dimType && same(a.p1, b.p1) &&
      (a.dimType === 'ordinate'
        ? same(a.textPos, b.textPos) &&
          ordinateMeasurement(a).isY === ordinateMeasurement(b).isY &&
          same(a.ordinateOrigin ?? ORIGIN, b.ordinateOrigin ?? ORIGIN) &&
          near(Math.cos(a.ordinateRotation ?? 0), Math.cos(b.ordinateRotation ?? 0)) &&
          near(Math.sin(a.ordinateRotation ?? 0), Math.sin(b.ordinateRotation ?? 0))
        : same(a.p2, b.p2));
    case 'polyline': return b.type === 'polyline' && a.closed === b.closed && a.vertices.length === b.vertices.length &&
      a.vertices.every((p,i) => same(p,b.vertices[i]) && near(p.bulge ?? 0,b.vertices[i].bulge ?? 0));
    default: return true;
  }
}

// Conservative check for a silent overwrite. A different entity order is ambiguous too.
export function consistentDrawing(source: CadDocument, saved: CadDocument): boolean {
  // Reading a file spells layer references as their layer does ("Walls" → "WALLS"); compare the same way.
  source = withLayerTableSpelling(source);
  const layers = new Set(saved.layers.map(l => l.name));
  const compare = (a: CadEntity[], b: CadEntity[]) => a.length === b.length &&
    a.every((e, i) => matches(e, b[i]) && layers.has(e.layer) &&
      (e.type !== 'insert' || Object.hasOwn(saved.blocks, e.blockName)));
  return source.settings.units === saved.settings.units && source.layers.every(l => layers.has(l.name))
    && compare(source.entities, saved.entities)
    && Object.values(source.blocks).every(block => {
      const other = saved.blocks[block.name];
      return !!other && same(block.basePoint, other.basePoint) && compare(block.entities, other.entities);
    })
    && source.layouts.every(layout => {
      if (!layout.paperEntities?.length) return true;
      const other = saved.layouts.find(l => l.name === layout.name);
      return !!other && compare(layout.paperEntities, other.paperEntities ?? []);
    });
}

export async function verifyDrawingSave(doc: CadDocument, blob: Blob, name: string): Promise<boolean> {
  try {
    if (!blob.size || !await hasHeapRoomToApplyImport({fileBytes: blob.size, sceneLeaves: doc.entities.length})) return false;
    if (/\.f2d$/i.test(name)) return consistentDrawing(doc, deserializeProject(await blob.text(), name));
    if (/\.dwg$/i.test(name)) {
      const result = await parseDwg(await blob.arrayBuffer(), name);
      return !result.unknownEntityCount && !result.recoveredWithError && consistentDrawing(doc, result.doc);
    }
    const bytes = new Uint8Array(await blob.arrayBuffer());
    if (!/\b0\s+EOF\s*$/.test(new TextDecoder().decode(bytes.subarray(-128)))) return false;
    const result = await parseDxfBytesAsync(bytes, name, {isMemoryExhausted: () => isJsHeapNearLimit()});
    return !result.skippedCount && consistentDrawing(doc, result.doc);
  } catch {
    return false;
  }
}
