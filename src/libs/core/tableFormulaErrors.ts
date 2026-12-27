import type { Point2D } from '@geom/index';
import { getLayerMap, isEntityVisible } from './colors';
import { TABLE_TITLE_ROW } from './textMetrics';
import type { CadDocument, CadEntity, TableEntity } from './types';

export type TableFormulaErrorCode = '#VALUE!' | '#ERR!' | '#CIRC!' | '#DIV/0!';

export function isTableFormulaErrorCode(s: string): s is TableFormulaErrorCode {
  return s === '#VALUE!' || s === '#ERR!' || s === '#CIRC!' || s === '#DIV/0!';
}

export function tableColLetters(col: number): string {
  let n = col + 1;
  let s = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

export function tableCellRef(row: number, col: number): string {
  return `${tableColLetters(col)}${row + 1}`;
}

export interface TableCellWorldRect {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  center: Point2D;
}

/** World/sheet bounding rectangle of cell (row, col) in `table`, matching canvasRenderer.ts and doubleClickEdit.ts. */
export function tableCellWorldRect(table: TableEntity, row: number, col: number): TableCellWorldRect {
  const titleH = table.title ? table.textHeight * TABLE_TITLE_ROW : 0;
  let minX = table.position.x;
  for (let c = 0; c < col; c++) {
    minX += table.colWidths[c] ?? 60;
  }
  const cw = table.colWidths[col] ?? 60;
  const maxX = minX + cw;

  let maxY = table.position.y - titleH;
  for (let r = 0; r < row; r++) {
    maxY -= table.rowHeights[r] ?? table.textHeight * 2;
  }
  const rh = table.rowHeights[row] ?? table.textHeight * 2;
  const minY = maxY - rh;
  return {
    minX,
    minY,
    maxX,
    maxY,
    center: { x: (minX + maxX) * 0.5, y: (minY + maxY) * 0.5 },
  };
}

/** Cell (row, col) under world/sheet point `pt`, or null if outside all cells (including the title row). */
export function tableCellAtWorldPoint(table: TableEntity, pt: Point2D): { row: number; col: number } | null {
  const x0 = table.position.x;
  let y = table.position.y;
  if (pt.x < x0 || pt.y > y) return null;
  if (table.title) {
    y -= table.textHeight * TABLE_TITLE_ROW;
    if (pt.y > y) return null;
  }
  let row = -1;
  for (let r = 0; r < table.rows; r++) {
    const next = y - (table.rowHeights[r] ?? table.textHeight * 2);
    if (pt.y >= next) {
      row = r;
      break;
    }
    y = next;
  }
  if (row < 0) return null;
  let col = -1;
  let x = x0;
  for (let c = 0; c < table.cols; c++) {
    const next = x + (table.colWidths[c] ?? 60);
    if (pt.x <= next) {
      col = c;
      break;
    }
    x = next;
  }
  if (col < 0) return null;
  return { row, col };
}

export interface TableFormulaErrorHit {
  entityId: string;
  space: 'model' | string;
  row: number;
  col: number;
  ref: string;
  code: TableFormulaErrorCode;
  center: Point2D;
  tableTitle?: string;
}

export function findTableFormulaErrorsInEntity(
  table: TableEntity,
  space: 'model' | string = 'model',
): TableFormulaErrorHit[] {
  const hits: TableFormulaErrorHit[] = [];
  // Linked parts lists contain literal block attributes, never formula results.
  if (table.bomBinding) return hits;
  for (let r = 0; r < table.rows; r++) {
    const row = table.cells[r];
    if (!row) continue;
    for (let c = 0; c < table.cols; c++) {
      const val = (row[c] ?? '').trim();
      if (!isTableFormulaErrorCode(val)) continue;
      const rect = tableCellWorldRect(table, r, c);
      hits.push({
        entityId: table.id,
        space,
        row: r,
        col: c,
        ref: tableCellRef(r, c),
        code: val,
        center: rect.center,
        tableTitle: table.title,
      });
    }
  }
  return hits;
}

export interface FindTableErrorsOptions {
  /** Limit to `'model'` or a specific layout id. Omit to scan model space and all layouts. */
  space?: 'model' | string;
  /** Skip tables on layers set not to print (used by PDF export precheck). */
  printableOnly?: boolean;
  /** When `space` is a layout id that has viewports (or plots model), also include visible model-space tables. */
  includeModelForLayout?: boolean;
}

export function findDocumentTableFormulaErrors(
  doc: CadDocument,
  opts?: FindTableErrorsOptions,
): TableFormulaErrorHit[] {
  const hits: TableFormulaErrorHit[] = [];
  const layers = opts?.printableOnly ? getLayerMap(doc) : null;
  const collectList = (entities: readonly CadEntity[] | undefined, space: 'model' | string) => {
    if (!entities?.length) return;
    for (const ent of entities) {
      if (ent.type !== 'table') continue;
      if (!isEntityVisible(ent, doc)) continue;
      if (layers) {
        const layer = layers.get(ent.layer);
        if (layer && layer.printable === false) continue;
      }
      const found = findTableFormulaErrorsInEntity(ent, space);
      if (found.length) hits.push(...found);
    }
  };

  if (!opts?.space) {
    collectList(doc.entities, 'model');
    for (const l of doc.layouts ?? []) {
      collectList(l.paperEntities, l.id);
    }
    return hits;
  }

  if (opts.space === 'model') {
    collectList(doc.entities, 'model');
    return hits;
  }

  const layout = (doc.layouts ?? []).find((l) => l.id === opts.space);
  if (layout) {
    collectList(layout.paperEntities, layout.id);
    if (opts.includeModelForLayout) {
      collectList(doc.entities, 'model');
    }
  }
  return hits;
}
