import { CadDocument, CadEntity, getEntityMetrics, insertAttributeSlots, LayoutConfig, TableEntity } from '@core/index';

// ---------- DYNAMIC FIELD EVALUATOR ----------

export interface FieldEvalContext {
  /** Space where the entity (or its containing INSERT) lives: `'model'`, a layout id, or a layout object. */
  space?: 'model' | string | Pick<LayoutConfig, 'id' | 'name'>;
  /** When true, space-dependent fields (such as Layout) stay unexpanded instead of baking a layout name in. */
  preserveSpaceFields?: boolean;
}

function findEntitySpace(doc: CadDocument, entity: CadEntity): 'model' | LayoutConfig | null {
  if (doc.entities.some((e) => e === entity || e.id === entity.id)) return 'model';
  for (const layout of doc.layouts ?? []) {
    if (layout.paperEntities?.some((e) => e === entity || e.id === entity.id)) return layout;
  }
  return null;
}

function resolveLayoutName(doc: CadDocument, entity?: CadEntity, context?: FieldEvalContext): string {
  if (context?.space !== undefined) {
    if (context.space === 'model') return 'Model';
    if (typeof context.space === 'object') return context.space.name;
    const found = doc.layouts.find((l) => l.id === context.space);
    return found ? found.name : context.space;
  }
  if (entity) {
    const owned = findEntitySpace(doc, entity);
    if (owned === 'model') return 'Model';
    if (owned) return owned.name;
  }
  if (doc.activeSpace === 'model') return 'Model';
  const found = doc.layouts.find((l) => l.id === doc.activeSpace);
  return found ? found.name : doc.activeSpace;
}

function getEntityArea(entity: CadEntity | undefined, doc: CadDocument): number | undefined {
  if (!entity) return undefined;
  // One net-area rule for every fill (even-odd, as drawn): getEntityMetrics covers hatch, gradient and region.
  return getEntityMetrics(entity, doc).area;
}

function resolveFieldValue(
  category: 'AcVar' | 'AcObjProp',
  propName: string,
  doc: CadDocument,
  entity?: CadEntity,
  context?: FieldEvalContext,
): string | null {
  const key = propName.trim().toUpperCase();
  const prec = doc.settings.precision ?? 2;

  if (category === 'AcVar') {
    switch (key) {
      case 'DATE':
        return new Date().toISOString().slice(0, 10);
      case 'FILENAME':
        return doc.name || 'Untitled';
      case 'ENTITYCOUNT':
      case 'COUNT':
        return String(doc.entities.length);
      case 'LAYERCOUNT':
        return String(doc.layers.length);
      case 'UNITS':
        return doc.settings.units;
      case 'LAYOUT':
        if (context?.preserveSpaceFields) return null;
        return resolveLayoutName(doc, entity, context);
      case 'CLAYER':
        return doc.currentLayer;
      case 'LAYER':
        return entity?.layer ?? doc.currentLayer;
      default:
        return null;
    }
  }

  // AcObjProp
  switch (key) {
    case 'AREA': {
      const area = getEntityArea(entity, doc);
      return area !== undefined ? area.toFixed(prec) : (0).toFixed(prec);
    }
    case 'LENGTH': {
      const m = entity ? getEntityMetrics(entity, doc) : undefined;
      const len = m?.length ?? m?.perimeter;
      return len !== undefined ? len.toFixed(prec) : (0).toFixed(prec);
    }
    case 'RADIUS': {
      const m = entity ? getEntityMetrics(entity, doc) : undefined;
      return m?.radius !== undefined ? m.radius.toFixed(prec) : (0).toFixed(prec);
    }
    case 'LAYER':
      return entity?.layer ?? doc.currentLayer;
    default:
      return null;
  }
}

const AC_FIELD_RE = /%<\\(AcVar|AcObjProp)\s+((?:(?!>%).)+?)>%/gi;
const MUSTACHE_FIELD_RE = /\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g;

function extractAcPropName(rawBody: string): string {
  const withoutFmt = rawBody.split(/\\f\s+/i)[0].trim();
  const dotIdx = withoutFmt.lastIndexOf('.');
  return dotIdx >= 0 ? withoutFmt.slice(dotIdx + 1).trim() : withoutFmt;
}

/**
 * True when `template` contains a field whose value depends on the space/layout where it stands (currently `Layout`).
 */
export function hasSpaceDependentField(template: string | undefined): boolean {
  if (!template || (!template.includes('%<') && !template.includes('{{'))) return false;
  AC_FIELD_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = AC_FIELD_RE.exec(template)) !== null) {
    if (m[1].toLowerCase() === 'acvar' && extractAcPropName(m[2]).toUpperCase() === 'LAYOUT') {
      AC_FIELD_RE.lastIndex = 0;
      return true;
    }
  }
  MUSTACHE_FIELD_RE.lastIndex = 0;
  while ((m = MUSTACHE_FIELD_RE.exec(template)) !== null) {
    if (m[1].toUpperCase() === 'LAYOUT') {
      MUSTACHE_FIELD_RE.lastIndex = 0;
      return true;
    }
  }
  return false;
}

/**
 * True when a block definition (directly, via a constant ATTDEF, or via nested blocks/attributes)
 * renders a space-dependent field that varies per layout insertion.
 */
export function blockHasSpaceDependentField(
  blockName: string,
  doc: CadDocument,
  visited: Set<string> = new Set(),
): boolean {
  if (!blockName || visited.has(blockName) || !Object.prototype.hasOwnProperty.call(doc.blocks, blockName)) {
    return false;
  }
  const block = doc.blocks[blockName];
  if (!block) return false;
  visited.add(blockName);
  try {
    for (const att of block.attDefs ?? []) {
      if (att.constant && hasSpaceDependentField(att.defaultValue)) return true;
    }
    for (const ent of block.entities ?? []) {
      if (ent.type === 'text' || ent.type === 'mtext') {
        if (hasSpaceDependentField(ent.fieldExpr || ent.text)) return true;
      } else if (ent.type === 'leader' || ent.type === 'arctext') {
        if (hasSpaceDependentField(ent.text)) return true;
      } else if (ent.type === 'dimension') {
        if (hasSpaceDependentField(ent.textOverride)) return true;
      } else if (ent.type === 'table') {
        if (hasSpaceDependentField(ent.title)) return true;
        for (const row of ent.cells ?? []) {
          for (const cell of row) {
            if (hasSpaceDependentField(cell)) return true;
          }
        }
      } else if (ent.type === 'insert') {
        const childBlk = Object.prototype.hasOwnProperty.call(doc.blocks, ent.blockName)
          ? doc.blocks[ent.blockName]
          : undefined;
        for (const slot of insertAttributeSlots(ent, childBlk)) {
          if (hasSpaceDependentField(slot.value)) return true;
        }
        if (blockHasSpaceDependentField(ent.blockName, doc, visited)) return true;
      }
    }
    return false;
  } finally {
    visited.delete(blockName);
  }
}

/**
 * Evaluate AutoCAD `%<\AcVar ...>%`, `%<\AcObjProp ...>%`, and shorthand `{{...}}` fields.
 */
export function evaluateFieldText(
  template: string,
  doc: CadDocument,
  entity?: CadEntity,
  context?: FieldEvalContext,
): string {
  if (!template || (!template.includes('%<') && !template.includes('{{'))) return template;

  let result = template.replace(AC_FIELD_RE, (full, rawCat: string, rawBody: string) => {
    const category: 'AcVar' | 'AcObjProp' =
      rawCat.toLowerCase() === 'acobjprop' ? 'AcObjProp' : 'AcVar';
    // Strip optional format flags `\f "..."` and optional `Object(...).Prop` prefix
    const propName = extractAcPropName(rawBody);
    const val = resolveFieldValue(category, propName, doc, entity, context);
    return val !== null ? val : full;
  });

  result = result.replace(MUSTACHE_FIELD_RE, (full, rawKey: string) => {
    const key = rawKey.toUpperCase();
    const varVal = resolveFieldValue('AcVar', key, doc, entity, context);
    if (varVal !== null) return varVal;
    const objVal = resolveFieldValue('AcObjProp', key, doc, entity, context);
    if (objVal !== null) return objVal;
    return full;
  });

  return result;
}

/**
 * Refresh all TEXT and MTEXT entities in `doc` that carry a `fieldExpr`.
 * Each space (Model and each layout) evaluates against its own layout name;
 * block definitions refresh non-space fields without writing any layout name into the block definition.
 */
export function refreshDocumentFields(doc: CadDocument): CadDocument {
  const updateEntities = (
    entities: CadEntity[],
    context: FieldEvalContext,
  ): { list: CadEntity[]; changed: boolean } => {
    let changed = false;
    const list = entities.map((ent) => {
      if ((ent.type === 'text' || ent.type === 'mtext') && ent.fieldExpr) {
        const nextText = evaluateFieldText(ent.fieldExpr, doc, ent, context);
        if (nextText !== ent.text) {
          changed = true;
          return { ...ent, text: nextText };
        }
      }
      return ent;
    });
    return { list, changed };
  };

  const modelRes = updateEntities(doc.entities, { space: 'model' });
  let layoutsChanged = false;
  const nextLayouts = doc.layouts.map((layout) => {
    if (!layout.paperEntities || layout.paperEntities.length === 0) return layout;
    const paperRes = updateEntities(layout.paperEntities, { space: layout });
    if (!paperRes.changed) return layout;
    layoutsChanged = true;
    return { ...layout, paperEntities: paperRes.list };
  });

  let blocksChanged = false;
  const nextBlocks: CadDocument['blocks'] = {};
  for (const [bName, blk] of Object.entries(doc.blocks ?? {})) {
    if (!blk.entities || blk.entities.length === 0) {
      nextBlocks[bName] = blk;
      continue;
    }
    const blkRes = updateEntities(blk.entities, { preserveSpaceFields: true });
    if (blkRes.changed) {
      blocksChanged = true;
      nextBlocks[bName] = { ...blk, entities: blkRes.list };
    } else {
      nextBlocks[bName] = blk;
    }
  }

  if (!modelRes.changed && !layoutsChanged && !blocksChanged) return doc;
  return {
    ...doc,
    entities: modelRes.list,
    layouts: layoutsChanged ? nextLayouts : doc.layouts,
    blocks: blocksChanged ? nextBlocks : doc.blocks,
  };
}

// ---------- TABLE EXCEL-LIKE FORMULA EVALUATOR ----------

function colLettersToIndex(letters: string): number {
  let idx = 0;
  const up = letters.toUpperCase();
  for (let i = 0; i < up.length; i++) {
    idx = idx * 26 + (up.charCodeAt(i) - 64);
  }
  return idx - 1;
}

function indexToColLetters(col: number): string {
  let n = col + 1;
  let s = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function toCellRef(row: number, col: number): string {
  return `${indexToColLetters(col)}${row + 1}`;
}

function parseCellRef(ref: string): { row: number; col: number } | null {
  const m = ref.trim().match(/^\$?([A-Za-z]+)\$?(\d+)$/);
  if (!m) return null;
  const col = colLettersToIndex(m[1]);
  const row = Number.parseInt(m[2], 10) - 1;
  if (col < 0 || row < 0) return null;
  return { row, col };
}

type FormulaToken =
  | { kind: 'num'; value: number }
  | { kind: 'ident'; value: string }
  | { kind: 'op'; value: '+' | '-' | '*' | '/' | '(' | ')' | ',' | ':' };

function tokenizeFormula(expr: string): FormulaToken[] | null {
  const tokens: FormulaToken[] = [];
  let i = 0;
  const n = expr.length;

  while (i < n) {
    const ch = expr[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === '+' || ch === '-' || ch === '*' || ch === '/' || ch === '(' || ch === ')' || ch === ',' || ch === ':') {
      tokens.push({ kind: 'op', value: ch });
      i++;
      continue;
    }
    const rest = expr.slice(i);
    const numMatch = rest.match(/^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/);
    if (numMatch) {
      const val = Number(numMatch[0]);
      if (!Number.isFinite(val)) return null;
      tokens.push({ kind: 'num', value: val });
      i += numMatch[0].length;
      continue;
    }
    const idMatch = rest.match(/^\$?[A-Za-z_][A-Za-z0-9_$]*/);
    if (idMatch) {
      tokens.push({ kind: 'ident', value: idMatch[0].replace(/\$/g, '').toUpperCase() });
      i += idMatch[0].length;
      continue;
    }
    return null;
  }

  return tokens;
}

class FormulaEvalError extends Error {
  constructor(public code: '#DIV/0!' | '#CIRC!' | '#ERR!') {
    super(code);
  }
}

function formatFormulaNumber(val: number): string {
  if (!Number.isFinite(val)) return '#ERR!';
  if (Object.is(val, -0) || Math.abs(val) < 1e-12) return '0';
  return String(Number(val.toFixed(6)));
}

/**
 * Evaluate Excel-style formulas (`=SUM(A1:A5)`, `=AVG(...)`, `=MIN(...)`, `=MAX(...)`,
 * `=COUNT(...)`, `=B2*C2`, `=(B2+C2)*1.25`) inside a `TableEntity`.
 * Original formulas are stored in `table.formulas` so they can be re-evaluated after cell edits.
 */
export function evaluateTableFormulas(table: TableEntity): TableEntity {
  const cells = table.cells.map((row) => [...row]);
  const formulas: Record<string, string> = { ...(table.formulas ?? {}) };

  // Collect raw formulas: cell starting with '=' takes precedence and updates `formulas`,
  // otherwise check stored formula by `"r,c"` or `"A1"` ref.
  const activeFormulas = new Map<string, string>();
  for (let r = 0; r < table.rows; r++) {
    if (!cells[r]) cells[r] = Array(table.cols).fill('');
    for (let c = 0; c < table.cols; c++) {
      const key = `${r},${c}`;
      const a1Key = toCellRef(r, c);
      const raw = cells[r][c] ?? '';
      if (raw.trim().startsWith('=')) {
        const f = raw.trim();
        formulas[key] = f;
        activeFormulas.set(key, f);
      } else if (formulas[key]?.trim().startsWith('=')) {
        activeFormulas.set(key, formulas[key].trim());
      } else if (formulas[a1Key]?.trim().startsWith('=')) {
        activeFormulas.set(key, formulas[a1Key].trim());
      }
    }
  }

  if (activeFormulas.size === 0) {
    return table;
  }

  const memo = new Map<string, string>();
  const visiting = new Set<string>();

  const evalCell = (r: number, c: number): string => {
    if (r < 0 || r >= table.rows || c < 0 || c >= table.cols) return '';
    const key = `${r},${c}`;
    if (memo.has(key)) return memo.get(key)!;
    const formula = activeFormulas.get(key);
    if (!formula) return cells[r]?.[c] ?? '';
    if (visiting.has(key)) {
      return '#CIRC!';
    }
    visiting.add(key);
    try {
      const val = evalFormulaExpr(formula.slice(1));
      const formatted = formatFormulaNumber(val);
      memo.set(key, formatted);
      return formatted;
    } catch (err) {
      const code = err instanceof FormulaEvalError ? err.code : '#ERR!';
      memo.set(key, code);
      return code;
    } finally {
      visiting.delete(key);
    }
  };

  const getCellNumeric = (r: number, c: number): number => {
    const str = evalCell(r, c).trim();
    if (str === '#CIRC!' || str === '#DIV/0!' || str === '#ERR!') {
      throw new FormulaEvalError(str);
    }
    if (str === '') return 0;
    const n = Number(str);
    return Number.isFinite(n) ? n : 0;
  };

  const getRangeNumericValues = (r1: number, c1: number, r2: number, c2: number): number[] => {
    const minR = Math.max(0, Math.min(r1, r2));
    const maxR = Math.min(table.rows - 1, Math.max(r1, r2));
    const minC = Math.max(0, Math.min(c1, c2));
    const maxC = Math.min(table.cols - 1, Math.max(c1, c2));
    const nums: number[] = [];
    for (let r = minR; r <= maxR; r++) {
      for (let c = minC; c <= maxC; c++) {
        const str = evalCell(r, c).trim();
        if (str === '#CIRC!' || str === '#DIV/0!' || str === '#ERR!') {
          throw new FormulaEvalError(str);
        }
        if (str === '') continue;
        const n = Number(str);
        if (Number.isFinite(n)) {
          nums.push(n);
        }
      }
    }
    return nums;
  };

  const evalFormulaExpr = (body: string): number => {
    const tokens = tokenizeFormula(body);
    if (!tokens || tokens.length === 0) throw new FormulaEvalError('#ERR!');

    let pos = 0;
    const peek = (): FormulaToken | undefined => tokens[pos];
    const consume = (): FormulaToken => tokens[pos++];

    const parseExpr = (): number => {
      let left = parseTerm();
      while (true) {
        const t = peek();
        if (t?.kind === 'op' && (t.value === '+' || t.value === '-')) {
          consume();
          const right = parseTerm();
          left = t.value === '+' ? left + right : left - right;
        } else {
          break;
        }
      }
      return left;
    };

    const parseTerm = (): number => {
      let left = parseUnary();
      while (true) {
        const t = peek();
        if (t?.kind === 'op' && (t.value === '*' || t.value === '/')) {
          consume();
          const right = parseUnary();
          if (t.value === '/') {
            if (Math.abs(right) < 1e-12) throw new FormulaEvalError('#DIV/0!');
            left = left / right;
          } else {
            left = left * right;
          }
        } else {
          break;
        }
      }
      return left;
    };

    const parseUnary = (): number => {
      const t = peek();
      if (t?.kind === 'op' && (t.value === '+' || t.value === '-')) {
        consume();
        const val = parseUnary();
        return t.value === '-' ? -val : val;
      }
      return parsePrimary();
    };

    const parseFnArgs = (): number[] => {
      const values: number[] = [];
      const first = peek();
      if (first?.kind === 'op' && first.value === ')') {
        consume();
        return values;
      }

      while (true) {
        // Check for range `A1:B5`
        const t0 = peek();
        const t1 = tokens[pos + 1];
        const t2 = tokens[pos + 2];
        if (
          t0?.kind === 'ident' &&
          t1?.kind === 'op' &&
          t1.value === ':' &&
          t2?.kind === 'ident'
        ) {
          const start = parseCellRef(t0.value);
          const end = parseCellRef(t2.value);
          if (!start || !end) throw new FormulaEvalError('#ERR!');
          pos += 3;
          values.push(...getRangeNumericValues(start.row, start.col, end.row, end.col));
        } else if (
          t0?.kind === 'ident' &&
          (!t1 || (t1.kind === 'op' && (t1.value === ',' || t1.value === ')')))
        ) {
          // Single cell ref inside aggregate function: ignore empty/non-numeric like Excel
          const cell = parseCellRef(t0.value);
          if (cell) {
            pos++;
            values.push(...getRangeNumericValues(cell.row, cell.col, cell.row, cell.col));
          } else {
            values.push(parseExpr());
          }
        } else {
          values.push(parseExpr());
        }

        const sep = peek();
        if (sep?.kind === 'op' && sep.value === ',') {
          consume();
          continue;
        }
        if (sep?.kind === 'op' && sep.value === ')') {
          consume();
          break;
        }
        throw new FormulaEvalError('#ERR!');
      }

      return values;
    };

    const parsePrimary = (): number => {
      const t = peek();
      if (!t) throw new FormulaEvalError('#ERR!');

      if (t.kind === 'num') {
        consume();
        return t.value;
      }

      if (t.kind === 'op' && t.value === '(') {
        consume();
        const inner = parseExpr();
        const close = peek();
        if (!close || close.kind !== 'op' || close.value !== ')') {
          throw new FormulaEvalError('#ERR!');
        }
        consume();
        return inner;
      }

      if (t.kind === 'ident') {
        consume();
        const next = peek();
        if (next?.kind === 'op' && next.value === '(') {
          consume();
          const args = parseFnArgs();
          switch (t.value) {
            case 'SUM':
              return args.reduce((a, b) => a + b, 0);
            case 'AVG':
            case 'AVERAGE':
              return args.length === 0 ? 0 : args.reduce((a, b) => a + b, 0) / args.length;
            case 'MIN':
              return args.length === 0 ? 0 : Math.min(...args);
            case 'MAX':
              return args.length === 0 ? 0 : Math.max(...args);
            case 'COUNT':
              return args.length;
            default:
              throw new FormulaEvalError('#ERR!');
          }
        }

        const ref = parseCellRef(t.value);
        if (!ref) throw new FormulaEvalError('#ERR!');
        return getCellNumeric(ref.row, ref.col);
      }

      throw new FormulaEvalError('#ERR!');
    };

    const res = parseExpr();
    if (pos !== tokens.length) throw new FormulaEvalError('#ERR!');
    return res;
  };

  for (const key of activeFormulas.keys()) {
    const [rStr, cStr] = key.split(',');
    const r = Number(rStr);
    const c = Number(cStr);
    cells[r][c] = evalCell(r, c);
  }

  return {
    ...table,
    cells,
    formulas,
  };
}

// ---------- CSV DATALINK PARSER & EXPORTER (RFC 4180) ----------

/**
 * Parse RFC 4180 CSV text into normalized rectangular table dimensions and cells.
 */
export function parseCsvToTableData(csv: string): { rows: number; cols: number; cells: string[][] } {
  if (!csv) return { rows: 0, cols: 0, cells: [] };

  const parsedRows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let i = 0;
  const n = csv.length;

  while (i < n) {
    const ch = csv[i];

    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < n && csv[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i++;
        continue;
      }
      field += ch;
      i++;
      continue;
    }

    if (ch === '"' && field.length === 0) {
      inQuotes = true;
      i++;
      continue;
    }

    if (ch === ',') {
      row.push(field);
      field = '';
      i++;
      continue;
    }

    if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && i + 1 < n && csv[i + 1] === '\n') {
        i += 2;
      } else {
        i++;
      }
      row.push(field);
      parsedRows.push(row);
      row = [];
      field = '';
      continue;
    }

    field += ch;
    i++;
  }

  // Push trailing row unless EOF immediately followed a newline
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    parsedRows.push(row);
  }

  const cols = parsedRows.reduce((max, r) => Math.max(max, r.length), 0);
  const cells = parsedRows.map((r) => {
    if (r.length === cols) return r;
    return [...r, ...Array(cols - r.length).fill('')];
  });

  return { rows: cells.length, cols, cells };
}

function escapeCsvField(val: string): string {
  if (val.includes(',') || val.includes('"') || val.includes('\n') || val.includes('\r')) {
    return `"${val.replace(/"/g, '""')}"`;
  }
  return val;
}

/**
 * Export a `TableEntity` to RFC 4180 CSV text.
 */
export function exportTableToCsv(table: TableEntity): string {
  const lines: string[] = [];
  for (let r = 0; r < table.rows; r++) {
    const rowCells: string[] = [];
    for (let c = 0; c < table.cols; c++) {
      rowCells.push(escapeCsvField(table.cells[r]?.[c] ?? ''));
    }
    lines.push(rowCells.join(','));
  }
  return lines.join('\n');
}
