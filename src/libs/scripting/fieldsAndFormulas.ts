import { detectCsvDelimiter } from '@core/csvDelimiter';
import {
  type AppLanguage,
  CadDocument,
  CadEntity,
  getEntityMetrics,
  hasOnlyDecimalCommas,
  insertAttributeSlots,
  isTableFormulaErrorCode,
  LayoutConfig,
  tableCellRef,
  tableColLetters,
  type TableFormulaErrorCode,
  TableEntity,
  trFmt,
  trUi,
} from '@core/index';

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
      case 'SHEETNUMBER':
      case 'SHEETCOUNT': {
        if (context?.preserveSpaceFields) return null;
        if (key === 'SHEETCOUNT') return String(doc.layouts.length);
        const space = context?.space ?? (entity && findEntitySpace(doc, entity)) ?? doc.activeSpace;
        const id = typeof space === 'object' ? space.id : space;
        const index = doc.layouts.findIndex(l => l.id === id);
        return index < 0 ? '' : String(index + 1);
      }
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

const isSpaceField = (name: string) => ['LAYOUT', 'SHEETNUMBER', 'SHEETCOUNT'].includes(name.toUpperCase());

/**
 * True when `template` contains a field whose value depends on the space/layout where it stands.
 */
export function hasSpaceDependentField(template: string | undefined): boolean {
  if (!template || (!template.includes('%<') && !template.includes('{{'))) return false;
  AC_FIELD_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = AC_FIELD_RE.exec(template)) !== null) {
    if (m[1].toLowerCase() === 'acvar' && isSpaceField(extractAcPropName(m[2]))) {
      AC_FIELD_RE.lastIndex = 0;
      return true;
    }
  }
  MUSTACHE_FIELD_RE.lastIndex = 0;
  while ((m = MUSTACHE_FIELD_RE.exec(template)) !== null) {
    if (isSpaceField(m[1])) {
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

export type TableDecimalSeparator = '.' | ',';

export interface EvaluateTableFormulasOptions {
  /** Fallback decimal mark when a table has only integer cells/literals and produces a fraction. */
  decimalSeparator?: TableDecimalSeparator;
  /** On F2D open, preserve unrelated cached results and their original precision. */
  refreshUnitFormulasOnly?: boolean;
}

const COMMA_DECIMAL_UI_LANGS = new Set([
  'da', 'de', 'es', 'fr', 'it', 'nl', 'pl', 'pt', 'sv', 'no', 'tr',
]);

/** Default decimal mark for a table based on drawing dimStyle or UI language (used only when cells have no decimal marks). */
export function tableDefaultDecimalSeparator(
  dimDecimalSeparator?: TableDecimalSeparator,
  uiLang?: string,
): TableDecimalSeparator {
  if (dimDecimalSeparator === ',' || dimDecimalSeparator === '.') return dimDecimalSeparator;
  return uiLang && COMMA_DECIMAL_UI_LANGS.has(uiLang) ? ',' : '.';
}

function colLettersToIndex(letters: string): number {
  let idx = 0;
  const up = letters.toUpperCase();
  for (let i = 0; i < up.length; i++) {
    idx = idx * 26 + (up.charCodeAt(i) - 64);
  }
  return idx - 1;
}

function indexToColLetters(col: number): string {
  return tableColLetters(col);
}

export function tableCellRefKey(row: number, col: number): string {
  return tableCellRef(row, col);
}

function toCellRef(row: number, col: number): string {
  return tableCellRef(row, col);
}

function parseCellRef(ref: string): { row: number; col: number } | null {
  const m = ref.trim().match(/^\$?([A-Za-z]+)\$?(\d+)$/);
  if (!m) return null;
  const col = colLettersToIndex(m[1]);
  const row = Number.parseInt(m[2], 10) - 1;
  if (col < 0 || row < 0) return null;
  return { row, col };
}

type FormulaErrorCode = TableFormulaErrorCode;

function isFormulaErrorCode(s: string): s is FormulaErrorCode {
  return isTableFormulaErrorCode(s);
}

export type TableFormulaErrorKind =
  | 'mixedUnits'
  | 'ambiguousUnit'
  | 'textCell'
  | 'ambiguousNumber'
  | 'missingCell'
  | 'circular'
  | 'divZero'
  | 'unitInFormula'
  | 'unknownFunction'
  | 'invalidFormula';

export interface TableCellCoord {
  row: number;
  col: number;
  ref: string;
}

export interface TableFormulaCellDiagnostic {
  row: number;
  col: number;
  ref: string;
  code: FormulaErrorCode;
  kind: TableFormulaErrorKind;
  causeCell?: TableCellCoord;
  causeRef?: string;
  otherCell?: TableCellCoord;
  unitA?: string;
  unitB?: string;
  rawValue?: string;
  fnName?: string;
  cycleRefs?: string[];
  viaRef?: string;
  /** Best in-bounds cell to jump to so the user can fix the root cause. */
  jumpTarget?: TableCellCoord;
}

interface FormulaErrorDetail {
  kind: TableFormulaErrorKind;
  causeCell?: TableCellCoord;
  causeRef?: string;
  otherCell?: TableCellCoord;
  unitA?: string;
  unitB?: string;
  rawValue?: string;
  fnName?: string;
  cycleRefs?: string[];
  viaRef?: string;
  jumpTarget?: TableCellCoord;
}

class FormulaEvalError extends Error {
  constructor(
    public code: FormulaErrorCode,
    public detail?: FormulaErrorDetail,
  ) {
    super(code);
  }
}

// Canonical units grouped by quantity. No scale conversion is performed.
const UNIT_GROUPS = {
  length: ['nm', 'µm', 'mm', 'cm', 'dm', 'm', 'km', 'Mm', 'in', 'ft', 'yd', 'mil'],
  area: ['mm²', 'cm²', 'dm²', 'm²', 'km²', 'Mm²', 'in²', 'ft²'],
  volume: ['mm³', 'cm³', 'dm³', 'm³', 'Mm³', 'ml', 'Ml', 'cl', 'dl', 'l'],
  mass: ['mg', 'Mg', 'g', 'kg', 't', 'lb', 'oz'],
  angle: ['deg', 'rad'],
  power: ['kw', 'mw', 'Mw'],
  voltage: ['kv', 'mv', 'Mv'],
  current: ['ma', 'Ma'],
  frequency: ['hz', 'khz', 'mhz', 'Mhz'],
  force: ['kn', 'mn', 'Mn'],
  torque: ['Nm', 'knm'],
  pressure: ['pa', 'kpa', 'mpa', 'Mpa', 'gpa', 'bar', 'mbar', 'Mbar', 'psi'],
  count: ['stk', 'pcs', 'ea'],
  currency: ['kr', 'dkk', 'eur', 'usd', 'gbp', 'chf', 'sek', 'nok'],
};
const unitGroup = new Map(Object.entries(UNIT_GROUPS).flatMap(([group, units]) => units.map((u) => [u, group] as const)));

const UNIT_ALIASES = new Map(Object.entries({
  'μm': 'µm', um: 'µm', 'sq in': 'in²', 'sq ft': 'ft²',
  lbs: 'lb', 'stk.': 'stk', 'pcs.': 'pcs', 'kr.': 'kr',
}));

const SYMBOL_UNITS: Record<string, string> = {
  '°': 'deg',
  '€': 'eur',
  '$': 'usd',
  '£': 'gbp',
  '"': 'in', '″': 'in', "'": 'ft', '′': 'ft',
};

// Single-letter units require whitespace before them or a decimal mark in the number,
// so part codes like "3A" or "2L" are never misread as numbers.
const SINGLE_LETTER_UNITS: Record<string, string> = {
  m: 'm',
  g: 'g',
  t: 't',
  l: 'l',
  L: 'l',
};

const PREFIX_CURRENCY_RE = /^([+-−])?\s*([€$£])\s*([+-−])?\s*(.+)$/;
const SUFFIX_UNIT_RE = /^(.+?)(\s*)([A-Za-zµμ°€$£"'′″][A-Za-z0-9²³. ]*)$/;

function suffixUnit(raw: string): string | null {
  const lower = raw.toLowerCase().replace(/2$/, '²').replace(/3$/, '³');
  // Keep the prefix where it changes scale. MM is the customary spelling of mm, unlike Mm.
  if (raw.startsWith('M') && !raw.startsWith('MM')) {
    const mega = 'M' + lower.slice(1);
    if (unitGroup.has(mega)) return mega;
  }
  return UNIT_ALIASES.get(lower) ?? (unitGroup.has(lower) ? lower : null);
}

interface ParsedNumericToken {
  value: number;
  decimalMark: TableDecimalSeparator | null;
  decimals: number;
  hasTrailingZero: boolean;
}

type ParsedCellValue =
  | { kind: 'empty' }
  | { kind: 'error'; code: FormulaErrorCode; detail?: FormulaErrorDetail }
  | ({ kind: 'number'; unit: string | null } & ParsedNumericToken)
  | { kind: 'text'; looksNumeric: boolean; ambiguousUnit?: boolean; ambiguousNumber?: boolean; rawText: string };

const AMBIGUOUS_SEP_RE = /^[1-9]\d{0,2}[.,]\d{3}$/;

function clipDiagText(raw: string): string {
  const trimmed = raw.trim();
  return trimmed.length > 28 ? `${trimmed.slice(0, 27)}…` : trimmed;
}

function parseUnsignedCellNumber(unsigned: string): ParsedNumericToken | null {
  if (!unsigned) return null;
  // Shared app-wide comma rule from src/libs/core/coords.ts: a comma is a decimal mark only when a digit follows.
  if (unsigned.includes(',') && !hasOnlyDecimalCommas(unsigned)) return null;

  const hasDot = unsigned.includes('.');
  const hasComma = unsigned.includes(',');
  const hasSpace = /[ \u00A0\u202F]/.test(unsigned);
  const hasExp = /[eE]/.test(unsigned);

  // Scientific notation (e.g. 1.5e3, 1,5e-2, 2E4)
  if (hasExp) {
    if (hasSpace || (hasDot && hasComma)) return null;
    if (!/^(?:\d+(?:\.\d*|,\d+)?|\.\d+|,\d+)[eE][+-]?\d+$/.test(unsigned)) return null;
    const v = Number(unsigned.replace(',', '.'));
    if (!Number.isFinite(v)) return null;
    return { value: v, decimalMark: hasComma ? ',' : hasDot ? '.' : null, decimals: 0, hasTrailingZero: false };
  }

  // Space / NBSP thousands grouping (e.g. "1 250", "1 250,50", "1 250.50")
  if (hasSpace) {
    if (hasDot && hasComma) return null;
    const m = unsigned.match(/^([1-9]\d{0,2}(?:[ \u00A0\u202F]\d{3})+)(?:([.,])(\d+))?$/);
    if (!m) return null;
    const intPart = m[1].replace(/[ \u00A0\u202F]/g, '');
    const sep = m[2] as TableDecimalSeparator | undefined;
    const frac = m[3] ?? '';
    const v = Number(frac ? `${intPart}.${frac}` : intPart);
    if (!Number.isFinite(v)) return null;
    return {
      value: v,
      decimalMark: sep ?? null,
      decimals: frac.length,
      hasTrailingZero: frac.length > 0 && frac.endsWith('0'),
    };
  }

  // Both '.' and ',' present: unambiguous only when the earlier mark groups exact 3-digit thousands.
  if (hasDot && hasComma) {
    const eu = unsigned.match(/^([1-9]\d{0,2}(?:\.\d{3})+),(\d+)$/);
    if (eu) {
      const v = Number(`${eu[1].replace(/\./g, '')}.${eu[2]}`);
      if (!Number.isFinite(v)) return null;
      return { value: v, decimalMark: ',', decimals: eu[2].length, hasTrailingZero: eu[2].endsWith('0') };
    }
    const en = unsigned.match(/^([1-9]\d{0,2}(?:,\d{3})+)\.(\d+)$/);
    if (en) {
      const v = Number(`${en[1].replace(/,/g, '')}.${en[2]}`);
      if (!Number.isFinite(v)) return null;
      return { value: v, decimalMark: '.', decimals: en[2].length, hasTrailingZero: en[2].endsWith('0') };
    }
    return null;
  }

  // Only '.'
  if (hasDot) {
    const dotCount = unsigned.split('.').length - 1;
    if (dotCount >= 2) {
      if (!/^[1-9]\d{0,2}(?:\.\d{3}){2,}$/.test(unsigned)) return null;
      const v = Number(unsigned.replace(/\./g, ''));
      if (!Number.isFinite(v)) return null;
      return { value: v, decimalMark: null, decimals: 0, hasTrailingZero: false };
    }
    // Single dot with 1-3 non-zero integer digits and 3 trailing digits (e.g. "1.250") is ambiguous
    // between European thousands (1250) and 3-decimal (1.250). Require unambiguous notation.
    if (/^[1-9]\d{0,2}\.\d{3}$/.test(unsigned)) return null;
    const m = unsigned.match(/^(?:\d+\.(\d*)|\.(\d+))$/);
    if (!m) return null;
    const frac = m[1] ?? m[2] ?? '';
    const v = Number(unsigned);
    if (!Number.isFinite(v)) return null;
    return {
      value: v,
      decimalMark: '.',
      decimals: frac.length,
      hasTrailingZero: frac.length > 0 && frac.endsWith('0'),
    };
  }

  // Only ','
  if (hasComma) {
    const commaCount = unsigned.split(',').length - 1;
    if (commaCount >= 2) {
      if (!/^[1-9]\d{0,2}(?:,\d{3}){2,}$/.test(unsigned)) return null;
      const v = Number(unsigned.replace(/,/g, ''));
      if (!Number.isFinite(v)) return null;
      return { value: v, decimalMark: null, decimals: 0, hasTrailingZero: false };
    }
    // Single comma with 1-3 non-zero integer digits and 3 trailing digits (e.g. "1,250") is ambiguous
    // between English thousands (1250) and 3-decimal (1.250). Require unambiguous notation.
    if (/^[1-9]\d{0,2},\d{3}$/.test(unsigned)) return null;
    const m = unsigned.match(/^(?:\d+,(\d+)|,(\d+))$/);
    if (!m) return null;
    const frac = m[1] ?? m[2] ?? '';
    const v = Number(unsigned.replace(',', '.'));
    if (!Number.isFinite(v)) return null;
    return {
      value: v,
      decimalMark: ',',
      decimals: frac.length,
      hasTrailingZero: frac.endsWith('0'),
    };
  }

  // Plain integer
  if (!/^\d+$/.test(unsigned)) return null;
  const v = Number(unsigned);
  if (!Number.isFinite(v)) return null;
  return { value: v, decimalMark: null, decimals: 0, hasTrailingZero: false };
}

function parseTableCellValue(raw: string): ParsedCellValue {
  const s = raw.trim();
  if (!s) return { kind: 'empty' };
  if (isFormulaErrorCode(s)) return { kind: 'error', code: s };

  let sign = 1;
  let numBody = s;
  let unit: string | null = null;

  // Optional currency prefix (e.g. "€ 12,50", "-$1,250.00", "€ -12,50")
  const pref = PREFIX_CURRENCY_RE.exec(s);
  if (pref) {
    if (pref[1] && pref[3]) return { kind: 'text', looksNumeric: true, rawText: clipDiagText(s) };
    const signCh = pref[1] ?? pref[3];
    if (signCh === '-' || signCh === '−') sign = -1;
    unit = SYMBOL_UNITS[pref[2]] ?? null;
    numBody = pref[4].trim();
  } else {
    // Check leading sign
    if (numBody.startsWith('-') || numBody.startsWith('−')) {
      sign = -1;
      numBody = numBody.slice(1).trim();
    } else if (numBody.startsWith('+')) {
      numBody = numBody.slice(1).trim();
    }

    // Optional known unit suffix (only when numBody ends with a non-digit/non-separator unit)
    const suf = SUFFIX_UNIT_RE.exec(numBody);
    if (suf) {
      const candidateBody = suf[1].trim();
      const gap = suf[2];
      const rawUnit = suf[3].trim();
      // Do not mistake scientific notation exponent (e.g. "1,5e3" or "2E4") for a unit suffix.
      if (!/^[eE][+-]?\d+$/.test(rawUnit)) {
        if (rawUnit.toLowerCase() === 'nm') {
          // Nm (torque) and nm (length) are distinct. Never skip an ambiguous value as a header.
          if (rawUnit !== 'Nm' && rawUnit !== 'nm') {
            return { kind: 'text', looksNumeric: true, ambiguousUnit: true, rawText: clipDiagText(s) };
          }
          unit = rawUnit;
        } else if (rawUnit.length > 1) {
          unit = suffixUnit(rawUnit);
        } else if (SYMBOL_UNITS[rawUnit]) {
          unit = SYMBOL_UNITS[rawUnit];
        } else if (SINGLE_LETTER_UNITS[rawUnit] && (gap.length > 0 || /[.,]/.test(candidateBody))) {
          unit = SINGLE_LETTER_UNITS[rawUnit];
        }
        if (unit) numBody = candidateBody;
      }
    }
  }

  const parsed = parseUnsignedCellNumber(numBody);
  if (parsed) {
    return {
      kind: 'number',
      value: sign * parsed.value,
      decimalMark: parsed.decimalMark,
      decimals: parsed.decimals,
      hasTrailingZero: parsed.hasTrailingZero,
      unit,
    };
  }

  // Flag strings that look like ambiguous/malformed numbers so they are never skipped as headers.
  const ambiguousNumber = AMBIGUOUS_SEP_RE.test(numBody);
  const looksNumeric = ambiguousNumber || /^[+-−€$£]?\s*[\d.,\s\u00A0\u202FeE+-]+$/.test(s);
  return { kind: 'text', looksNumeric, ambiguousNumber: ambiguousNumber || undefined, rawText: clipDiagText(s) };
}

type FormulaToken =
  | {
      kind: 'num';
      value: number;
      decimalMark: TableDecimalSeparator | null;
      decimals: number;
      hasTrailingZero: boolean;
    }
  | { kind: 'ident'; value: string }
  | { kind: 'op'; value: '+' | '-' | '*' | '/' | '(' | ')' | ',' | ';' | ':' };

/** Scan ahead from inside `(` to its matching `)` at depth 0 to see whether `;` is used as argument separator. */
function fnCallUsesSemicolon(expr: string, openParenIdx: number): boolean {
  let depth = 0;
  for (let j = openParenIdx + 1; j < expr.length; j++) {
    const c = expr[j];
    if (c === '(') depth++;
    else if (c === ')') {
      if (depth === 0) return false;
      depth--;
    } else if (c === ';' && depth === 0) {
      return true;
    }
  }
  return false;
}

function tokenizeFormula(expr: string): FormulaToken[] | null {
  const tokens: FormulaToken[] = [];
  const parenStack: Array<{ kind: 'group' } | { kind: 'fn'; sep: ',' | ';' }> = [];
  let i = 0;
  const n = expr.length;

  const allowDecimalCommaHere = (): boolean => {
    const top = parenStack[parenStack.length - 1];
    return !(top && top.kind === 'fn' && top.sep === ',');
  };

  while (i < n) {
    const ch = expr[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === '(') {
      const prev = tokens[tokens.length - 1];
      if (prev?.kind === 'ident') {
        parenStack.push({ kind: 'fn', sep: fnCallUsesSemicolon(expr, i) ? ';' : ',' });
      } else {
        parenStack.push({ kind: 'group' });
      }
      tokens.push({ kind: 'op', value: '(' });
      i++;
      continue;
    }
    if (ch === ')') {
      if (parenStack.length > 0) parenStack.pop();
      tokens.push({ kind: 'op', value: ')' });
      i++;
      continue;
    }
    if (ch === '+' || ch === '-' || ch === '*' || ch === '/' || ch === ':' || ch === ';') {
      tokens.push({ kind: 'op', value: ch });
      i++;
      continue;
    }
    if (ch === ',') {
      // Inside a comma-separated function call, ',' is strictly an argument separator.
      if (!allowDecimalCommaHere()) {
        tokens.push({ kind: 'op', value: ',' });
        i++;
        continue;
      }
      // Outside comma-separated fn args, a leading decimal comma (e.g. ",5") is valid only after an operator or '('
      // and only when followed by a digit (coords.ts rule).
      const prev = tokens[tokens.length - 1];
      const canStartLeadingDecimal = !prev || (prev.kind === 'op' && prev.value !== ')');
      const rest = expr.slice(i);
      const leadMatch = canStartLeadingDecimal ? rest.match(/^,(\d+)(?:[eE][+-]?\d+)?/) : null;
      if (leadMatch && hasOnlyDecimalCommas(leadMatch[0])) {
        const val = Number(leadMatch[0].replace(',', '.'));
        if (!Number.isFinite(val)) return null;
        const hasExp = /[eE]/.test(leadMatch[0]);
        tokens.push({
          kind: 'num',
          value: val,
          decimalMark: ',',
          decimals: hasExp ? 0 : leadMatch[1].length,
          hasTrailingZero: !hasExp && leadMatch[1].endsWith('0'),
        });
        i += leadMatch[0].length;
        continue;
      }
      return null;
    }
    const rest = expr.slice(i);
    // Numeric literal: decimal comma allowed only when allowDecimalCommaHere() AND followed by a digit (coords.ts rule).
    const numMatch = allowDecimalCommaHere()
      ? rest.match(/^(?:\d+(?:\.\d*|,\d+)?|\.\d+)(?:[eE][+-]?\d+)?/)
      : rest.match(/^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/);
    if (numMatch) {
      const rawNum = numMatch[0];
      // Reject trailing non-decimal comma right after digits (e.g. "=12, + 4" or "=50,-90") outside comma-arg calls.
      if (allowDecimalCommaHere() && expr[i + rawNum.length] === ',') {
        return null;
      }
      if (rawNum.includes(',') && !hasOnlyDecimalCommas(rawNum)) return null;
      const val = Number(rawNum.replace(',', '.'));
      if (!Number.isFinite(val)) return null;
      const hasComma = rawNum.includes(',');
      const hasDot = rawNum.includes('.');
      const hasExp = /[eE]/.test(rawNum);
      const fracPart = !hasExp && (hasComma || hasDot) ? rawNum.split(/[.,]/)[1] ?? '' : '';
      tokens.push({
        kind: 'num',
        value: val,
        decimalMark: hasComma ? ',' : hasDot ? '.' : null,
        decimals: fracPart.length,
        hasTrailingZero: fracPart.length > 0 && fracPart.endsWith('0'),
      });
      i += rawNum.length;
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

interface FormatSample {
  decimalMark: TableDecimalSeparator | null;
  decimals: number;
  hasTrailingZero: boolean;
  fromCell: boolean;
}

interface EvalValue {
  value: number;
  unit: string | null;
  unitSource?: TableCellCoord;
  sourceCell?: TableCellCoord;
}

interface MemoEntry {
  text: string;
  value?: number;
  decimalMark?: TableDecimalSeparator | null;
  decimals?: number;
  hasTrailingZero?: boolean;
  unit?: string | null;
  unitSource?: TableCellCoord;
  error?: FormulaErrorCode;
  detail?: FormulaErrorDetail;
}

function isKnownUnitIdentifier(raw: string): boolean {
  if (raw.length === 1) return Boolean(SINGLE_LETTER_UNITS[raw] || SINGLE_LETTER_UNITS[raw.toLowerCase()]);
  return Boolean(suffixUnit(raw));
}

function formulaHasSymbolUnit(expr: string): boolean {
  return /\d\s*[€$£°"'′″]|[€$£]\s*\d/.test(expr);
}

function mergeCompatibleUnits(
  a: string | null,
  b: string | null,
  aSrc?: TableCellCoord,
  bSrc?: TableCellCoord,
): { unit: string | null; unitSource?: TableCellCoord } {
  if (a && b && a !== b) {
    throw new FormulaEvalError('#VALUE!', {
      kind: 'mixedUnits',
      unitA: a,
      unitB: b,
      otherCell: aSrc,
      causeCell: bSrc,
      jumpTarget: bSrc ?? aSrc,
    });
  }
  if (a) return { unit: a, unitSource: aSrc };
  if (b) return { unit: b, unitSource: bSrc };
  return { unit: null };
}

function pickDecimalMark(
  samples: readonly FormatSample[],
  tableFallback: TableDecimalSeparator,
  existingCellText?: string,
): TableDecimalSeparator {
  let comma = 0;
  let dot = 0;
  let first: TableDecimalSeparator | null = null;
  for (const s of samples) {
    if (s.decimalMark === ',') {
      comma++;
      if (!first) first = ',';
    } else if (s.decimalMark === '.') {
      dot++;
      if (!first) first = '.';
    }
  }
  if (comma > dot) return ',';
  if (dot > comma) return '.';
  if (first) return first;
  // Preserve comma formatting already stored in a saved cell when the table has only integer inputs.
  if (existingCellText && /^\s*-?\d+,\d+\s*$/.test(existingCellText)) return ',';
  return tableFallback;
}

function formatFormulaNumber(
  val: number,
  samples: readonly FormatSample[],
  tableFallback: TableDecimalSeparator,
  existingCellText?: string,
): { text: string; decimalMark: TableDecimalSeparator | null; decimals: number; hasTrailingZero: boolean } {
  if (!Number.isFinite(val)) {
    throw new FormulaEvalError('#ERR!');
  }
  const cleanVal = Object.is(val, -0) || Math.abs(val) < 1e-12 ? 0 : val;
  const decimalMark = pickDecimalMark(samples, tableFallback, existingCellText);

  const cellSamples = samples.filter((s) => s.fromCell);
  const activeSamples = cellSamples.length > 0 ? cellSamples : samples;
  const decimalSamples = activeSamples.filter((s) => s.decimals > 0);
  const maxInputDecimals = activeSamples.reduce((max, s) => Math.max(max, s.decimals), 0);

  let fixedDecimals: number | null = null;
  if (decimalSamples.length > 0) {
    const firstDec = decimalSamples[0].decimals;
    const allSame = decimalSamples.every((s) => s.decimals === firstDec);
    const anyTrailingZero = decimalSamples.some((s) => s.hasTrailingZero);
    if (allSame && anyTrailingZero) {
      fixedDecimals = Math.min(6, firstDec);
    }
  }

  const rounded6 = Number(cleanVal.toFixed(6));
  const trimmed6 = Object.is(rounded6, -0) ? '0' : String(rounded6);
  const exactDecimals = trimmed6.includes('.') && !/[eE]/.test(trimmed6) ? trimmed6.split('.')[1].length : 0;
  const isNonTerminating = Math.abs(cleanVal - rounded6) > 1e-10 && exactDecimals === 6;

  let formatted: string;
  if (isNonTerminating) {
    if (fixedDecimals !== null) {
      formatted = cleanVal.toFixed(fixedDecimals);
    } else if (maxInputDecimals > 0) {
      const targetDec = Math.min(6, Math.max(2, maxInputDecimals));
      const r = Number(cleanVal.toFixed(targetDec));
      formatted = Object.is(r, -0) ? '0' : String(r);
    } else {
      formatted = trimmed6;
    }
  } else if (fixedDecimals !== null && exactDecimals <= fixedDecimals) {
    formatted = rounded6.toFixed(fixedDecimals);
  } else {
    formatted = trimmed6;
  }

  const hasFrac = formatted.includes('.') && !/[eE]/.test(formatted);
  const outFrac = hasFrac ? formatted.split('.')[1] : '';
  const text = hasFrac && decimalMark === ',' ? formatted.replace('.', ',') : formatted;
  return {
    text,
    decimalMark: hasFrac ? decimalMark : null,
    decimals: outFrac.length,
    hasTrailingZero: outFrac.length > 0 && outFrac.endsWith('0'),
  };
}

function runTableFormulaEvaluation(
  table: TableEntity,
  options: EvaluateTableFormulasOptions | undefined,
  collectDiagnostics: boolean,
): { nextTable: TableEntity; diagnostics: Map<string, TableFormulaCellDiagnostic> } {
  const diagnostics = new Map<string, TableFormulaCellDiagnostic>();
  // Attribute text in generated reports is literal, even when it starts with '='.
  if (table.bomBinding) return { nextTable: table, diagnostics };
  const cells = table.cells.map((row) => [...row]);
  const formulas: Record<string, string> = { ...(table.formulas ?? {}) };

  // Collect raw formulas: cell starting with '=' takes precedence and updates `formulas`,
  // otherwise check stored formula by `"r,c"` or `"A1"` ref.
  const activeFormulas = new Map<string, string>();
  const rawUnevaluated = new Set<string>();
  for (let r = 0; r < table.rows; r++) {
    if (!cells[r]) cells[r] = Array(table.cols).fill('');
    for (let c = 0; c < table.cols; c++) {
      const key = `${r},${c}`;
      const a1Key = toCellRef(r, c);
      const raw = cells[r][c] ?? '';
      if (raw.trim().startsWith('=')) {
        const f = raw.trim();
        rawUnevaluated.add(key);
        formulas[key] = f;
        activeFormulas.set(key, f);
      } else if (typeof formulas[key] === 'string' && formulas[key].trim().startsWith('=')) {
        activeFormulas.set(key, formulas[key].trim());
      } else if (typeof formulas[a1Key] === 'string' && formulas[a1Key].trim().startsWith('=')) {
        activeFormulas.set(key, formulas[a1Key].trim());
      }
    }
  }

  if (activeFormulas.size === 0) {
    if (collectDiagnostics) {
      // Static error tokens left in a table without stored formulas still get a clear explanation.
      for (let r = 0; r < table.rows; r++) {
        for (let c = 0; c < table.cols; c++) {
          const val = (cells[r]?.[c] ?? '').trim();
          if (!isFormulaErrorCode(val)) continue;
          const ref = toCellRef(r, c);
          diagnostics.set(`${r},${c}`, {
            row: r,
            col: c,
            ref,
            code: val,
            kind: val === '#CIRC!' ? 'circular' : val === '#DIV/0!' ? 'divZero' : 'invalidFormula',
            causeRef: ref,
            jumpTarget: { row: r, col: c, ref },
          });
        }
      }
    }
    return { nextTable: table, diagnostics };
  }

  // Determine the table's dominant decimal mark and any fixed-decimal columns (e.g. "12,50", "8,25", "4,00")
  // from all non-formula data cells.
  let tableCommaCount = 0;
  let tableDotCount = 0;
  const colFixedDecimals = new Map<number, number>();
  for (let c = 0; c < table.cols; c++) {
    let colDec: number | null = null;
    let colAllSame = true;
    let colAnyTrailingZero = false;
    for (let r = 0; r < table.rows; r++) {
      if (activeFormulas.has(`${r},${c}`)) continue;
      const parsed = parseTableCellValue(cells[r]?.[c] ?? '');
      if (parsed.kind !== 'number') continue;
      if (parsed.decimalMark === ',') tableCommaCount++;
      else if (parsed.decimalMark === '.') tableDotCount++;
      if (parsed.decimals > 0) {
        if (colDec === null) colDec = parsed.decimals;
        else if (colDec !== parsed.decimals) colAllSame = false;
        if (parsed.hasTrailingZero) colAnyTrailingZero = true;
      }
    }
    if (colDec !== null && colAllSame && colAnyTrailingZero) {
      colFixedDecimals.set(c, Math.min(6, colDec));
    }
  }
  const tableDecimalFallback: TableDecimalSeparator =
    tableCommaCount > tableDotCount
      ? ','
      : tableDotCount > tableCommaCount
        ? '.'
        : (options?.decimalSeparator ?? '.');

  const memo = new Map<string, MemoEntry>();
  const visiting = new Set<string>();
  const visitStack: string[] = [];
  // A product, COUNT or error can depend on a unit even when its result carries none.
  const unitDependent = options?.refreshUnitFormulasOnly ? new Set<string>() : null;
  let evaluatingKey = '';

  const keyToCoord = (key: string): TableCellCoord => {
    const [rStr, cStr] = key.split(',');
    const row = Number(rStr);
    const col = Number(cStr);
    return { row, col, ref: toCellRef(row, col) };
  };

  const evalCellEntry = (r: number, c: number): MemoEntry => {
    if (r < 0 || r >= table.rows || c < 0 || c >= table.cols) return { text: '' };
    const key = `${r},${c}`;
    const cached = memo.get(key);
    if (cached) return cached;
    const formula = activeFormulas.get(key);
    if (!formula) {
      return { text: cells[r]?.[c] ?? '' };
    }
    if (visiting.has(key)) {
      const startIdx = visitStack.indexOf(key);
      const cycleKeys = startIdx >= 0 ? visitStack.slice(startIdx) : [key];
      const cycleRefs = cycleKeys.map((k) => keyToCoord(k).ref);
      const coord = { row: r, col: c, ref: toCellRef(r, c) };
      return {
        text: '#CIRC!',
        error: '#CIRC!',
        detail: {
          kind: 'circular',
          cycleRefs,
          causeCell: coord,
          causeRef: coord.ref,
          jumpTarget: coord,
        },
      };
    }
    visiting.add(key);
    visitStack.push(key);
    const parentKey = evaluatingKey;
    evaluatingKey = key;
    try {
      const samples: FormatSample[] = [];
      const res = evalFormulaExpr(formula.slice(1), samples);
      const formatted = formatFormulaNumber(res.value, samples, tableDecimalFallback, table.cells[r]?.[c]);
      const entry: MemoEntry = {
        text: formatted.text,
        value: res.value,
        decimalMark: formatted.decimalMark,
        decimals: formatted.decimals,
        hasTrailingZero: formatted.hasTrailingZero,
        unit: res.unit,
        unitSource: res.unitSource ?? { row: r, col: c, ref: toCellRef(r, c) },
      };
      memo.set(key, entry);
      return entry;
    } catch (err) {
      const code: FormulaErrorCode = err instanceof FormulaEvalError ? err.code : '#ERR!';
      const selfCoord = { row: r, col: c, ref: toCellRef(r, c) };
      const detail: FormulaErrorDetail =
        err instanceof FormulaEvalError && err.detail
          ? err.detail
          : {
              kind: code === '#DIV/0!' ? 'divZero' : code === '#CIRC!' ? 'circular' : 'invalidFormula',
              causeCell: selfCoord,
              causeRef: selfCoord.ref,
              jumpTarget: selfCoord,
            };
      const entry: MemoEntry = { text: code, error: code, detail };
      memo.set(key, entry);
      return entry;
    } finally {
      evaluatingKey = parentKey;
      visiting.delete(key);
      visitStack.pop();
    }
  };

  const readParsedCell = (r: number, c: number): ParsedCellValue => {
    if (r < 0 || r >= table.rows || c < 0 || c >= table.cols) return { kind: 'empty' };
    const key = `${r},${c}`;
    if (activeFormulas.has(key)) {
      const entry = evalCellEntry(r, c);
      if (unitDependent?.has(key)) unitDependent.add(evaluatingKey);
      if (entry.error) {
        const ref = toCellRef(r, c);
        const detail = entry.detail
          ? {
              ...entry.detail,
              viaRef: entry.detail.viaRef ?? ref,
              jumpTarget: entry.detail.jumpTarget ?? { row: r, col: c, ref },
            }
          : undefined;
        return { kind: 'error', code: entry.error, detail };
      }
      if (entry.value !== undefined) {
        return {
          kind: 'number',
          value: entry.value,
          decimalMark: entry.decimalMark ?? null,
          decimals: entry.decimals ?? 0,
          hasTrailingZero: entry.hasTrailingZero ?? false,
          unit: entry.unit ?? null,
        };
      }
      return parseTableCellValue(entry.text);
    }
    const parsed = parseTableCellValue(cells[r]?.[c] ?? '');
    if (unitDependent && ((parsed.kind === 'number' && parsed.unit) || (parsed.kind === 'text' && parsed.ambiguousUnit))) {
      unitDependent.add(evaluatingKey);
    }
    if (parsed.kind === 'number' && parsed.decimals > 0 && !parsed.hasTrailingZero) {
      const colFixed = colFixedDecimals.get(c);
      if (colFixed !== undefined && colFixed === parsed.decimals) {
        return { ...parsed, hasTrailingZero: true };
      }
    }
    return parsed;
  };

  const makeTextCellError = (r: number, c: number, parsed: Extract<ParsedCellValue, { kind: 'text' }>): FormulaEvalError => {
    const coord = { row: r, col: c, ref: toCellRef(r, c) };
    if (parsed.ambiguousUnit) {
      return new FormulaEvalError('#VALUE!', {
        kind: 'ambiguousUnit',
        causeCell: coord,
        causeRef: coord.ref,
        rawValue: parsed.rawText,
        jumpTarget: coord,
      });
    }
    if (parsed.ambiguousNumber) {
      return new FormulaEvalError('#VALUE!', {
        kind: 'ambiguousNumber',
        causeCell: coord,
        causeRef: coord.ref,
        rawValue: parsed.rawText,
        jumpTarget: coord,
      });
    }
    return new FormulaEvalError('#VALUE!', {
      kind: 'textCell',
      causeCell: coord,
      causeRef: coord.ref,
      rawValue: parsed.rawText,
      jumpTarget: coord,
    });
  };

  const getCellNumeric = (r: number, c: number, samples: FormatSample[]): EvalValue => {
    if (r < 0 || r >= table.rows || c < 0 || c >= table.cols) {
      throw new FormulaEvalError('#ERR!', {
        kind: 'missingCell',
        causeRef: toCellRef(r, c),
      });
    }
    const coord = { row: r, col: c, ref: toCellRef(r, c) };
    const parsed = readParsedCell(r, c);
    if (parsed.kind === 'error') throw new FormulaEvalError(parsed.code, parsed.detail);
    if (parsed.kind === 'empty') return { value: 0, unit: null, sourceCell: coord };
    if (parsed.kind === 'text') throw makeTextCellError(r, c, parsed);
    samples.push({
      decimalMark: parsed.decimalMark,
      decimals: parsed.decimals,
      hasTrailingZero: parsed.hasTrailingZero,
      fromCell: true,
    });
    const entryUnitSrc = activeFormulas.has(`${r},${c}`) ? memo.get(`${r},${c}`)?.unitSource : undefined;
    return {
      value: parsed.value,
      unit: parsed.unit,
      unitSource: parsed.unit ? (entryUnitSrc ?? coord) : undefined,
      sourceCell: coord,
    };
  };

  const getRangeNumericValues = (
    r1: number,
    c1: number,
    r2: number,
    c2: number,
    samples: FormatSample[],
    collectSamples = true,
  ): EvalValue[] => {
    if (r1 < 0 || r1 >= table.rows || c1 < 0 || c1 >= table.cols) {
      throw new FormulaEvalError('#ERR!', { kind: 'missingCell', causeRef: toCellRef(r1, c1) });
    }
    if (r2 < 0 || r2 >= table.rows || c2 < 0 || c2 >= table.cols) {
      throw new FormulaEvalError('#ERR!', { kind: 'missingCell', causeRef: toCellRef(r2, c2) });
    }
    const minR = Math.min(r1, r2);
    const maxR = Math.max(r1, r2);
    const minC = Math.min(c1, c2);
    const maxC = Math.max(c1, c2);
    const skipTopHeader = minR === 0 && maxR > 0;
    const skipLeftHeader = minC === 0 && maxC > 0;
    const nums: EvalValue[] = [];
    for (let r = minR; r <= maxR; r++) {
      for (let c = minC; c <= maxC; c++) {
        const parsed = readParsedCell(r, c);
        if (parsed.kind === 'error') throw new FormulaEvalError(parsed.code, parsed.detail);
        if (parsed.kind === 'empty') continue;
        if (parsed.kind === 'text') {
          const isHeaderCell = !parsed.looksNumeric && ((r === 0 && skipTopHeader) || (c === 0 && skipLeftHeader));
          if (isHeaderCell) continue;
          throw makeTextCellError(r, c, parsed);
        }
        if (collectSamples) {
          samples.push({
            decimalMark: parsed.decimalMark,
            decimals: parsed.decimals,
            hasTrailingZero: parsed.hasTrailingZero,
            fromCell: true,
          });
        }
        const coord = { row: r, col: c, ref: toCellRef(r, c) };
        const entryUnitSrc = activeFormulas.has(`${r},${c}`) ? memo.get(`${r},${c}`)?.unitSource : undefined;
        nums.push({
          value: parsed.value,
          unit: parsed.unit,
          unitSource: parsed.unit ? (entryUnitSrc ?? coord) : undefined,
          sourceCell: coord,
        });
      }
    }
    return nums;
  };

  const evalFormulaExpr = (body: string, samples: FormatSample[]): EvalValue => {
    const tokens = tokenizeFormula(body);
    if (!tokens || tokens.length === 0) {
      if (formulaHasSymbolUnit(body)) {
        throw new FormulaEvalError('#ERR!', { kind: 'unitInFormula' });
      }
      throw new FormulaEvalError('#ERR!', { kind: 'invalidFormula' });
    }

    let pos = 0;
    const peek = (): FormulaToken | undefined => tokens[pos];
    const consume = (): FormulaToken => tokens[pos++];

    const parseExpr = (): EvalValue => {
      let left = parseTerm();
      while (true) {
        const t = peek();
        if (t?.kind === 'op' && (t.value === '+' || t.value === '-')) {
          consume();
          const right = parseTerm();
          const merged = mergeCompatibleUnits(left.unit, right.unit, left.unitSource, right.unitSource);
          left = {
            value: t.value === '+' ? left.value + right.value : left.value - right.value,
            unit: merged.unit,
            unitSource: merged.unitSource,
          };
        } else {
          break;
        }
      }
      return left;
    };

    const parseTerm = (): EvalValue => {
      let left = parseUnary();
      while (true) {
        const t = peek();
        if (t?.kind === 'op' && (t.value === '*' || t.value === '/')) {
          consume();
          const right = parseUnary();
          if (left.unit && right.unit && unitGroup.get(left.unit) === unitGroup.get(right.unit)) {
            mergeCompatibleUnits(left.unit, right.unit, left.unitSource, right.unitSource);
          }
          if (t.value === '/') {
            if (Math.abs(right.value) < 1e-12) {
              throw new FormulaEvalError('#DIV/0!', {
                kind: 'divZero',
                causeCell: right.sourceCell,
                causeRef: right.sourceCell?.ref,
                jumpTarget: right.sourceCell,
              });
            }
            const unit = left.unit && !right.unit ? left.unit : null;
            left = { value: left.value / right.value, unit, unitSource: unit ? left.unitSource : undefined };
          } else {
            const unit = left.unit && !right.unit ? left.unit : !left.unit && right.unit ? right.unit : null;
            const unitSource = left.unit && !right.unit ? left.unitSource : !left.unit && right.unit ? right.unitSource : undefined;
            left = { value: left.value * right.value, unit, unitSource };
          }
        } else {
          break;
        }
      }
      return left;
    };

    const parseUnary = (): EvalValue => {
      const t = peek();
      if (t?.kind === 'op' && (t.value === '+' || t.value === '-')) {
        consume();
        const val = parseUnary();
        return { value: t.value === '-' ? -val.value : val.value, unit: val.unit, unitSource: val.unitSource, sourceCell: val.sourceCell };
      }
      return parsePrimary();
    };

    const parseFnArgs = (collectSamples: boolean): EvalValue[] => {
      const values: EvalValue[] = [];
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
          if (!start || !end) throw new FormulaEvalError('#ERR!', { kind: 'invalidFormula' });
          pos += 3;
          values.push(...getRangeNumericValues(start.row, start.col, end.row, end.col, samples, collectSamples));
        } else if (
          t0?.kind === 'ident' &&
          (!t1 || (t1.kind === 'op' && (t1.value === ',' || t1.value === ';' || t1.value === ')')))
        ) {
          // Single cell ref inside aggregate function: skips empty cells, errors on non-numeric text
          const cell = parseCellRef(t0.value);
          if (cell) {
            pos++;
            values.push(...getRangeNumericValues(cell.row, cell.col, cell.row, cell.col, samples, collectSamples));
          } else {
            values.push(parseExpr());
          }
        } else {
          const subSamples = collectSamples ? samples : [];
          const prevLen = samples.length;
          const exprVal = parseExpr();
          if (!collectSamples) samples.length = prevLen;
          else if (subSamples !== samples) samples.push(...subSamples);
          values.push(exprVal);
        }

        const sep = peek();
        if (sep?.kind === 'op' && (sep.value === ',' || sep.value === ';')) {
          consume();
          continue;
        }
        if (sep?.kind === 'op' && sep.value === ')') {
          consume();
          break;
        }
        if (sep?.kind === 'ident' && tokens[pos - 1]?.kind === 'num' && isKnownUnitIdentifier(sep.value)) {
          throw new FormulaEvalError('#ERR!', { kind: 'unitInFormula', rawValue: sep.value });
        }
        throw new FormulaEvalError('#ERR!', { kind: 'invalidFormula' });
      }

      return values;
    };

    const parsePrimary = (): EvalValue => {
      const t = peek();
      if (!t) throw new FormulaEvalError('#ERR!', { kind: 'invalidFormula' });

      if (t.kind === 'num') {
        consume();
        const after = peek();
        if (after?.kind === 'ident' && isKnownUnitIdentifier(after.value)) {
          throw new FormulaEvalError('#ERR!', { kind: 'unitInFormula', rawValue: after.value });
        }
        samples.push({
          decimalMark: t.decimalMark,
          decimals: t.decimals,
          hasTrailingZero: t.hasTrailingZero,
          fromCell: false,
        });
        return { value: t.value, unit: null };
      }

      if (t.kind === 'op' && t.value === '(') {
        consume();
        const inner = parseExpr();
        const close = peek();
        if (!close || close.kind !== 'op' || close.value !== ')') {
          throw new FormulaEvalError('#ERR!', { kind: 'invalidFormula' });
        }
        consume();
        return inner;
      }

      if (t.kind === 'ident') {
        consume();
        const next = peek();
        if (next?.kind === 'op' && next.value === '(') {
          consume();
          const isCount = t.value === 'COUNT';
          const args = parseFnArgs(!isCount);
          if (isCount) {
            return { value: args.length, unit: null };
          }
          let commonUnit: string | null = null;
          let commonUnitSource: TableCellCoord | undefined;
          for (const a of args) {
            const merged = mergeCompatibleUnits(commonUnit, a.unit, commonUnitSource, a.unitSource);
            commonUnit = merged.unit;
            commonUnitSource = merged.unitSource;
          }
          switch (t.value) {
            case 'SUM':
              return { value: args.reduce((a, b) => a + b.value, 0), unit: commonUnit, unitSource: commonUnitSource };
            case 'AVG':
            case 'AVERAGE':
              return {
                value: args.length === 0 ? 0 : args.reduce((a, b) => a + b.value, 0) / args.length,
                unit: commonUnit,
                unitSource: commonUnitSource,
              };
            case 'MIN':
              return { value: args.length === 0 ? 0 : Math.min(...args.map((a) => a.value)), unit: commonUnit, unitSource: commonUnitSource };
            case 'MAX':
              return { value: args.length === 0 ? 0 : Math.max(...args.map((a) => a.value)), unit: commonUnit, unitSource: commonUnitSource };
            default:
              throw new FormulaEvalError('#ERR!', { kind: 'unknownFunction', fnName: t.value });
          }
        }

        const ref = parseCellRef(t.value);
        if (!ref) throw new FormulaEvalError('#ERR!', { kind: 'invalidFormula' });
        return getCellNumeric(ref.row, ref.col, samples);
      }

      throw new FormulaEvalError('#ERR!', { kind: 'invalidFormula' });
    };

    const res = parseExpr();
    if (pos !== tokens.length) {
      const leftover = tokens[pos];
      if (leftover?.kind === 'ident' && tokens[pos - 1]?.kind === 'num' && isKnownUnitIdentifier(leftover.value)) {
        throw new FormulaEvalError('#ERR!', { kind: 'unitInFormula', rawValue: leftover.value });
      }
      throw new FormulaEvalError('#ERR!', { kind: 'invalidFormula' });
    }
    return res;
  };

  let anyCellChanged = false;
  for (const key of activeFormulas.keys()) {
    const [rStr, cStr] = key.split(',');
    const r = Number(rStr);
    const c = Number(cStr);
    const entry = evalCellEntry(r, c);
    if (collectDiagnostics && entry.error) {
      const ref = toCellRef(r, c);
      const d = entry.detail;
      diagnostics.set(key, {
        row: r,
        col: c,
        ref,
        code: entry.error,
        kind: d?.kind ?? 'invalidFormula',
        causeCell: d?.causeCell,
        causeRef: d?.causeRef ?? d?.causeCell?.ref ?? ref,
        otherCell: d?.otherCell,
        unitA: d?.unitA,
        unitB: d?.unitB,
        rawValue: d?.rawValue,
        fnName: d?.fnName,
        cycleRefs: d?.cycleRefs,
        viaRef: d?.viaRef,
        jumpTarget: d?.jumpTarget ?? { row: r, col: c, ref },
      });
    }
    if (unitDependent && !unitDependent.has(key) && !rawUnevaluated.has(key)) continue;
    if (cells[r][c] !== entry.text) anyCellChanged = true;
    cells[r][c] = entry.text;
  }

  if (collectDiagnostics) {
    // Also surface static error cells that have no formula entry.
    for (let r = 0; r < table.rows; r++) {
      for (let c = 0; c < table.cols; c++) {
        const key = `${r},${c}`;
        if (diagnostics.has(key)) continue;
        const val = (cells[r]?.[c] ?? '').trim();
        if (!isFormulaErrorCode(val)) continue;
        const ref = toCellRef(r, c);
        diagnostics.set(key, {
          row: r,
          col: c,
          ref,
          code: val,
          kind: val === '#CIRC!' ? 'circular' : val === '#DIV/0!' ? 'divZero' : 'invalidFormula',
          causeRef: ref,
          jumpTarget: { row: r, col: c, ref },
        });
      }
    }
  }

  const prevFormulas = table.formulas ?? {};
  const formulasChanged =
    Object.keys(formulas).length !== Object.keys(prevFormulas).length ||
    Object.keys(formulas).some((k) => formulas[k] !== prevFormulas[k]);

  if (!anyCellChanged && !formulasChanged) {
    return { nextTable: table, diagnostics };
  }

  return {
    nextTable: {
      ...table,
      cells,
      formulas,
    },
    diagnostics,
  };
}

/**
 * Evaluate Excel-style formulas (`=SUM(A1:A5)`, `=AVG(...)`, `=MIN(...)`, `=MAX(...)`,
 * `=COUNT(...)`, `=B2*C2`, `=(B2+C2)*1.25`, `=SUM(A1;A2)`) inside a `TableEntity`.
 * Original formulas are stored in `table.formulas` so they can be re-evaluated after cell edits.
 */
export function evaluateTableFormulas(
  table: TableEntity,
  options?: EvaluateTableFormulasOptions,
): TableEntity {
  return runTableFormulaEvaluation(table, options, false).nextTable;
}

const tableDiagnosticsCache = new WeakMap<TableEntity, Map<string, ReadonlyMap<string, TableFormulaCellDiagnostic>>>();

/**
 * Return screen-only formula error diagnostics keyed by `"row,col"` for `table`.
 * Cached per immutable `TableEntity` so hover, selection, and rendering stay O(1) even on large tables.
 * Never mutates `table` or writes explanations into saved files or print output.
 */
export function diagnoseTableFormulas(
  table: TableEntity,
  options?: EvaluateTableFormulasOptions,
): ReadonlyMap<string, TableFormulaCellDiagnostic> {
  const cacheKey = options?.decimalSeparator ?? 'auto';
  let byOpt = tableDiagnosticsCache.get(table);
  if (!byOpt) {
    byOpt = new Map();
    tableDiagnosticsCache.set(table, byOpt);
  }
  const hit = byOpt.get(cacheKey);
  if (hit) return hit;
  const { diagnostics } = runTableFormulaEvaluation(table, options, true);
  byOpt.set(cacheKey, diagnostics);
  return diagnostics;
}

export interface FormattedTableFormulaDiagnostic {
  title: string;
  cause: string;
  fix: string;
  summary: string;
}

/**
 * Format a `TableFormulaCellDiagnostic` into short, plain-language localized text for on-screen display.
 */
export function formatTableFormulaDiagnostic(
  diag: TableFormulaCellDiagnostic,
  lang: AppLanguage = 'en',
): FormattedTableFormulaDiagnostic {
  const title = `${diag.ref} (${diag.code})`;
  let cause: string;
  let fix: string;

  switch (diag.kind) {
    case 'mixedUnits': {
      if (diag.otherCell && diag.causeCell && diag.unitA && diag.unitB) {
        cause = trFmt('Different units: {cellA} ({unitA}) and {cellB} ({unitB}).', {
          cellA: diag.otherCell.ref,
          unitA: diag.unitA,
          cellB: diag.causeCell.ref,
          unitB: diag.unitB,
        }, lang);
      } else if (diag.unitA && diag.unitB) {
        cause = trFmt('Different units ({unitA} and {unitB}).', { unitA: diag.unitA, unitB: diag.unitB }, lang);
      } else {
        cause = trUi('Cells use different units.', lang);
      }
      fix = trUi('Use the same unit in all cells, or remove the units.', lang);
      break;
    }
    case 'ambiguousUnit': {
      cause = trFmt('Unclear unit in {cell} (“{raw}”).', {
        cell: diag.causeRef ?? diag.ref,
        raw: diag.rawValue ?? '',
      }, lang);
      fix = trUi('Write “Nm” or “nm”, or remove the unit.', lang);
      break;
    }
    case 'ambiguousNumber': {
      cause = trFmt('{cell} (“{raw}”) can mean thousands or decimals.', {
        cell: diag.causeRef ?? diag.ref,
        raw: diag.rawValue ?? '',
      }, lang);
      fix = trUi('Write it without a thousands separator (e.g. 1234), or add decimals.', lang);
      break;
    }
    case 'textCell': {
      cause = trFmt('{cell} contains text (“{raw}”) instead of a number.', {
        cell: diag.causeRef ?? diag.ref,
        raw: diag.rawValue ?? '',
      }, lang);
      fix = trFmt('Enter a number in {cell}, or clear the cell.', { cell: diag.causeRef ?? diag.ref }, lang);
      break;
    }
    case 'missingCell': {
      cause = trFmt('Cell {cell} does not exist in this table.', { cell: diag.causeRef ?? diag.ref }, lang);
      fix = trFmt('Change the reference in {cell} to a cell inside the table.', { cell: diag.ref }, lang);
      break;
    }
    case 'circular': {
      const chain = diag.cycleRefs && diag.cycleRefs.length > 1 ? diag.cycleRefs.join(' ↔ ') : diag.ref;
      if (diag.cycleRefs && diag.cycleRefs.length > 1) {
        cause = trFmt('Formulas point to each other ({chain}).', { chain }, lang);
        fix = trUi('Remove one of the references so they do not form a loop.', lang);
      } else {
        cause = trFmt('{cell} refers to itself.', { cell: diag.ref }, lang);
        fix = trFmt('Change the formula in {cell} to reference other cells.', { cell: diag.ref }, lang);
      }
      break;
    }
    case 'divZero': {
      if (diag.causeCell) {
        cause = trFmt('Division by zero ({cell} is 0).', { cell: diag.causeCell.ref }, lang);
        fix = trFmt('Enter a non-zero number in {cell}, or change the formula.', { cell: diag.causeCell.ref }, lang);
      } else {
        cause = trUi('Division by zero.', lang);
        fix = trUi('Change the divisor to a non-zero number.', lang);
      }
      break;
    }
    case 'unitInFormula': {
      cause = trFmt('Units cannot be written inside the formula in {cell}.', { cell: diag.ref }, lang);
      fix = trUi('Use plain numbers in the formula, or put the unit in a data cell.', lang);
      break;
    }
    case 'unknownFunction': {
      cause = trFmt('Unknown function “{fn}” in {cell}.', { fn: diag.fnName ?? '', cell: diag.ref }, lang);
      fix = trUi('Use SUM, AVERAGE, MIN, MAX or COUNT.', lang);
      break;
    }
    case 'invalidFormula':
    default: {
      cause = trFmt('Invalid formula in {cell}.', { cell: diag.ref }, lang);
      fix = trUi('Check parentheses, operators and cell references (e.g. =SUM(C2:C5)).', lang);
      break;
    }
  }

  return {
    title,
    cause,
    fix,
    summary: `${cause} ${fix}`,
  };
}

// ---------- CSV DATALINK PARSER & EXPORTER (RFC 4180) ----------

/**
 * Parse RFC 4180 CSV text into normalized rectangular table dimensions and cells.
 */
export function parseCsvToTableData(text: string): { rows: number; cols: number; cells: string[][] } {
  if (!text) return { rows: 0, cols: 0, cells: [] };
  // An Excel CSV may start with a byte order mark and use ';' (Danish, German …), like Desk2D's cut list.
  const csv = text.replace(/^\uFEFF/, '');
  const sep = detectCsvDelimiter(csv);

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

    if (ch === sep) {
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
  const resolved = evaluateTableFormulas(table);
  const lines: string[] = [];
  for (let r = 0; r < resolved.rows; r++) {
    const rowCells: string[] = [];
    for (let c = 0; c < resolved.cols; c++) {
      rowCells.push(escapeCsvField(resolved.cells[r]?.[c] ?? ''));
    }
    lines.push(rowCells.join(','));
  }
  return lines.join('\n');
}
