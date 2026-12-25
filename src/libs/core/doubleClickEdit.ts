import type { Point2D } from '@geom/index';
import type { CadDocument, CadEntity, InsertEntity, TableEntity } from './types';
import { getInsertAttributeRows } from './blockOps';
import { isEntityLocked } from './colors';
import { entityBBox, resolveBlockAttributeTexts } from './entityOps';
import { TABLE_TITLE_ROW } from './textMetrics';

/**
 * What a double-click on an object edits (dobbeltklik-redigerer-01). Every target is an edit Desk2D already has:
 * a field in Properties, or ATTEDIT for a text in a block. `null` = nothing to edit, the double-click only selects.
 */
export type DoubleClickEdit =
  | { kind: 'field'; field: 'content' | 'override' | 'callout' | 'title' }
  | { kind: 'cell'; row: number; col: number }
  | { kind: 'attribute'; key: string }
  | { kind: 'locked'; layer: string };

/** Maximum table rows rendered directly in Properties (see PropertiesPanel). */
export const PROPERTIES_TABLE_ROWS = 100;

/** The table cell (or title row) under `at` (within `tol` of the outer border), or null outside the table. */
function tableTarget(table: TableEntity, at: Point2D, tol: number): DoubleClickEdit | null {
  const x0 = table.position.x;
  const y0 = table.position.y;
  const totalW = table.colWidths.reduce((a, b) => a + b, 0);
  const titleH = table.title ? table.textHeight * TABLE_TITLE_ROW : 0;
  const totalH = titleH + table.rowHeights.reduce((a, b) => a + b, 0);
  const pad = Math.max(0, tol);
  if (at.x < x0 - pad || at.x > x0 + totalW + pad || at.y > y0 + pad || at.y < y0 - totalH - pad) return null;
  const px = Math.max(x0, Math.min(at.x, x0 + totalW));
  const py = Math.min(y0, Math.max(at.y, y0 - totalH));
  let y = y0;
  if (table.title) {
    y -= titleH;
    if (py >= y) return { kind: 'field', field: 'title' };
  }
  let row = -1;
  for (let r = 0; r < table.rows; r++) {
    const next = y - (table.rowHeights[r] ?? table.textHeight * 2);
    if (py >= next || r === table.rows - 1) { row = r; break; }
    y = next;
  }
  let col = -1;
  let x = x0;
  for (let c = 0; c < table.cols; c++) {
    const next = x + (table.colWidths[c] ?? 60);
    if (px <= next || c === table.cols - 1) { col = c; break; }
    x = next;
  }
  if (row < 0 || col < 0) return null;
  return { kind: 'cell', row, col };
}

/** The field of the insert whose text is under `at` (nearest, within `tol`), or null. */
function attributeTarget(insert: InsertEntity, doc: CadDocument, at: Point2D, tol: number): DoubleClickEdit | null {
  const blk = doc.blocks[insert.blockName];
  if (!blk) return null;
  const editable = new Set(getInsertAttributeRows(insert, doc).filter((r) => !r.constant).map((r) => r.tag));
  if (editable.size === 0) return null;
  const prefix = `${insert.id}_att_`;
  let best: { key: string; d: number } | null = null;
  for (const text of resolveBlockAttributeTexts(insert, blk)) {
    const key = text.id.startsWith(prefix) ? text.id.slice(prefix.length) : '';
    if (!editable.has(key)) continue;
    const bb = entityBBox(text, doc);
    if (!Number.isFinite(bb.minX)) continue;
    const dx = Math.max(bb.minX - at.x, 0, at.x - bb.maxX);
    const dy = Math.max(bb.minY - at.y, 0, at.y - bb.maxY);
    const d = Math.hypot(dx, dy);
    if (d <= tol && (!best || d < best.d)) best = { key, d };
  }
  return best ? { kind: 'attribute', key: best.key } : null;
}

/**
 * The edit for a double-click at `at` (world or sheet units, `tol` in the same units) on `entity`. An object on a
 * locked layer that would be edited gives `locked`, so the caller can say so instead of editing.
 */
export function doubleClickEditFor(entity: CadEntity, doc: CadDocument, at: Point2D, tol: number): DoubleClickEdit | null {
  let edit: DoubleClickEdit | null = null;
  switch (entity.type) {
    case 'text':
    case 'mtext':
      edit = { kind: 'field', field: 'content' };
      break;
    case 'dimension':
      edit = { kind: 'field', field: 'override' };
      break;
    case 'leader':
      edit = { kind: 'field', field: 'callout' };
      break;
    case 'table':
      edit = tableTarget(entity, at, tol);
      break;
    case 'insert':
      edit = attributeTarget(entity, doc, at, tol);
      break;
    default:
      return null;
  }
  if (edit && isEntityLocked(entity, doc)) return { kind: 'locked', layer: entity.layer };
  return edit;
}
