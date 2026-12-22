import type { CadUnit } from './types';

/** Millimetres per drawing unit. */
export const MM_PER_UNIT: Record<CadUnit, number> = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 };

const UNIT_WORDS: Array<[RegExp, CadUnit]> = [
  [/^(?:mm|millimet(?:er|re)s?)(?![a-z])/i, 'mm'],
  [/^(?:cm|centimet(?:er|re)s?)(?![a-z])/i, 'cm'],
  [/^(?:inch(?:es)?|in)(?![a-z])/i, 'in'],
  [/^"/, 'in'],
  [/^(?:ft|feet|foot)(?![a-z])/i, 'ft'],
  [/^'/, 'ft'],
  [/^(?:m|met(?:er|re)s?)(?![a-z])/i, 'm'],
];

export type QuickCalcResult =
  | { ok: true; value: number; dim: 0 | 1 | 2; hasUnits: boolean }
  | { ok: false; reason: 'empty' | 'syntax' | 'units' };

type Qty = { v: number; dim: number };
type Tok =
  | { kind: 'num'; value: number }
  | { kind: 'unit'; unit: CadUnit }
  | { kind: 'op'; value: '+' | '-' | '*' | '/' | '(' | ')' };

class UnitMismatch extends Error {}

/**
 * Evaluate a QuickCalc expression. Plain numbers stay unitless. A unit after a number or a
 * bracket makes it a length (e.g. "3.75 in + 10 mm"). Length results are given in the drawing
 * unit, areas in the drawing unit squared. Adding a length to a plain number is refused.
 */
export function evaluateQuickCalc(raw: string, drawingUnit: CadUnit): QuickCalcResult {
  const s = raw.trim();
  if (!s) return { ok: false, reason: 'empty' };

  const tokens: Tok[] = [];
  let idx = 0;
  while (idx < s.length) {
    const ch = s[idx];
    if (/\s/.test(ch)) { idx++; continue; }
    if (ch === '+' || ch === '-' || ch === '*' || ch === '/' || ch === '(' || ch === ')') {
      tokens.push({ kind: 'op', value: ch });
      idx++;
      continue;
    }
    const rest = s.slice(idx);
    const num = rest.match(/^(?:\d+(?:[.,]\d*)?|[.,]\d+)(?:[eE][+-]?\d+)?/);
    if (num) {
      const v = Number(num[0].replace(',', '.'));
      if (!Number.isFinite(v)) return { ok: false, reason: 'syntax' };
      tokens.push({ kind: 'num', value: v });
      idx += num[0].length;
      continue;
    }
    const unit = UNIT_WORDS.find(([re]) => re.test(rest));
    if (!unit) return { ok: false, reason: 'syntax' };
    tokens.push({ kind: 'unit', unit: unit[1] });
    idx += rest.match(unit[0])![0].length;
  }

  let pos = 0;
  let hasUnits = false;
  const isOp = (v: string) => {
    const t = tokens[pos];
    return t?.kind === 'op' && t.value === v;
  };

  const parsePrimary = (): Qty | null => {
    const t = tokens[pos];
    if (!t) return null;
    if (t.kind === 'num') { pos++; return { v: t.value, dim: 0 }; }
    if (t.kind === 'op' && t.value === '(') {
      pos++;
      const inner = parseExpr();
      if (!inner || !isOp(')')) return null;
      pos++;
      return inner;
    }
    return null;
  };
  const parsePostfix = (): Qty | null => {
    const q = parsePrimary();
    if (!q) return null;
    const t = tokens[pos];
    if (t?.kind !== 'unit') return q;
    pos++;
    hasUnits = true;
    return { v: q.v * MM_PER_UNIT[t.unit], dim: q.dim + 1 };
  };
  const parseUnary = (): Qty | null => {
    if (isOp('+')) { pos++; return parseUnary(); }
    if (isOp('-')) { pos++; const q = parseUnary(); return q ? { v: -q.v, dim: q.dim } : null; }
    return parsePostfix();
  };
  const parseTerm = (): Qty | null => {
    let left = parseUnary();
    while (left && (isOp('*') || isOp('/'))) {
      const op = (tokens[pos++] as { value: string }).value;
      const right = parseUnary();
      if (!right) return null;
      if (op === '*') left = { v: left.v * right.v, dim: left.dim + right.dim };
      else {
        if (right.v === 0) return null;
        left = { v: left.v / right.v, dim: left.dim - right.dim };
      }
    }
    return left;
  };
  const parseExpr = (): Qty | null => {
    let left = parseTerm();
    while (left && (isOp('+') || isOp('-'))) {
      const op = (tokens[pos++] as { value: string }).value;
      const right = parseTerm();
      if (!right) return null;
      if (right.dim !== left.dim) throw new UnitMismatch();
      left = { v: op === '+' ? left.v + right.v : left.v - right.v, dim: left.dim };
    }
    return left;
  };

  let q: Qty | null;
  try {
    q = parseExpr();
  } catch (e) {
    if (e instanceof UnitMismatch) return { ok: false, reason: 'units' };
    throw e;
  }
  if (!q || pos !== tokens.length || !Number.isFinite(q.v)) return { ok: false, reason: 'syntax' };
  if (q.dim !== 0 && q.dim !== 1 && q.dim !== 2) return { ok: false, reason: 'units' };
  const value = q.v / MM_PER_UNIT[drawingUnit] ** q.dim;
  return { ok: true, value, dim: q.dim, hasUnits };
}
