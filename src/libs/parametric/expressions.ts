import type { UserParameter } from '../core/types';
import { DEG2RAD, RAD2DEG } from '../geom/types';

const unaryFunctions = new Map<string, (x: number) => number>([
  ['sin', x => Math.sin(x * DEG2RAD)], ['cos', x => Math.cos(x * DEG2RAD)],
  ['tan', x => Math.tan(x * DEG2RAD)], ['asin', x => Math.asin(x) * RAD2DEG],
  ['acos', x => Math.acos(x) * RAD2DEG], ['atan', x => Math.atan(x) * RAD2DEG],
  ['sinr', Math.sin], ['cosr', Math.cos], ['rad', x => x * DEG2RAD], ['deg', x => x * RAD2DEG],
  ['sqrt', Math.sqrt], ['abs', Math.abs], ['round', Math.round], ['floor', Math.floor], ['ceil', Math.ceil],
]);

function finite(value: number): number {
  if (!Number.isFinite(value)) throw new Error('Non-finite result');
  return value;
}

/** The formula tokenizer shared by the evaluator and the variable-reference helpers below. */
const TOKEN_RE = /(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|[A-Za-z_]\w*|[^\s]/g;

function evaluate(input: string, lookup: (name: string) => number): number {
  const tokens = input.match(TOKEN_RE) ?? [];
  let pos = 0;
  function take(token: string) {
    if (tokens[pos] !== token) return false;
    pos++;
    return true;
  }
  function close() {
    if (!take(')')) throw new Error('Expected closing parenthesis');
  }
  function primary(): number {
    if (take('(')) {
      const value = sum();
      close();
      return value;
    }
    const token = tokens[pos++];
    if (!token) throw new Error('Expected operand');
    if (/^[\d.]/.test(token)) return finite(Number(token));
    if (!/^[A-Za-z_]/.test(token)) throw new Error('Unexpected token ' + token);
    if (!take('(')) return token.toLowerCase() === 'pi' ? Math.PI : finite(lookup(token));
    const args = [sum()];
    while (take(',')) args.push(sum());
    close();
    const name = token.toLowerCase();
    if (name === 'min' || name === 'max') {
      return args.reduce(name === 'min' ? (a, b) => Math.min(a, b) : (a, b) => Math.max(a, b));
    }
    const fn = unaryFunctions.get(name);
    if (!fn || args.length !== 1) throw new Error('Invalid function call ' + token);
    return finite(fn(args[0]));
  }
  function unary(): number {
    if (take('+')) return unary();
    if (take('-')) return -unary();
    const base = primary();
    return take('^') ? finite(base ** unary()) : base;
  }
  function product(): number {
    let value = unary();
    for (;;) {
      if (take('*')) value = finite(value * unary());
      else if (take('/')) value = finite(value / unary());
      else return value;
    }
  }
  function sum(): number {
    let value = product();
    for (;;) {
      if (take('+')) value = finite(value + product());
      else if (take('-')) value = finite(value - product());
      else return value;
    }
  }
  const result = sum();
  if (pos !== tokens.length) throw new Error('Unexpected token ' + tokens[pos]);
  return result;
}

/** Trig consumes degrees and inverse trig returns degrees. rad(degrees) and deg(radians)
 * convert units explicitly. sinr and cosr take radians. Parameter names are case-sensitive. */
export function evalParamExpr(expr: string, vars: Record<string, number>): number | null {
  try {
    return evaluate(expr, name => Object.hasOwn(vars, name) ? vars[name] : NaN);
  } catch {
    return null;
  }
}

export function resolveParameters(params: readonly UserParameter[]): {
  resolved: UserParameter[]; values: Record<string, number>; errors: string[];
} {
  const values: Record<string, number> = Object.create(null);
  const definitions = new Map<string, UserParameter>();
  const failures = new Map<string, string>();
  const visiting = new Set<string>();
  for (const param of params) {
    if (definitions.has(param.name)) failures.set(param.name, 'Duplicate parameter');
    if (!/^[A-Za-z_]\w*$/.test(param.name) || param.name.toLowerCase() === 'pi') {
      failures.set(param.name, 'Invalid or reserved parameter name');
    }
    definitions.set(param.name, param);
  }
  function resolve(name: string): number {
    if (Object.hasOwn(values, name)) return values[name];
    if (failures.has(name)) throw new Error(failures.get(name));
    const param = definitions.get(name);
    if (!param) throw new Error('Unknown parameter ' + name);
    if (visiting.has(name)) {
      const path = [...visiting];
      throw new Error('Circular dependency: ' + [...path.slice(path.indexOf(name)), name].join(' -> '));
    }
    visiting.add(name);
    try {
      return values[name] = param.expression.trim() ? evaluate(param.expression, resolve) : finite(param.value);
    } catch (err) {
      failures.set(name, err instanceof Error ? err.message : 'Invalid expression');
      throw err;
    } finally {
      visiting.delete(name);
    }
  }
  for (const name of definitions.keys()) {
    try { resolve(name); } catch { /* Retain the editable expression and its last value. */ }
  }
  return {
    resolved: params.map(p => Object.hasOwn(values, p.name) ? { ...p, value: values[p.name] } : { ...p }),
    values,
    errors: Array.from(failures, ([name, message]) => name + ': ' + message),
  };
}

/**
 * Positions of `name` used as a VARIABLE in a formula, found with the evaluator's own tokenizer: digits inside a
 * number such as `1.e-7` and function calls such as `sin(30)` are never mistaken for a variable called `e` or `sin`.
 */
function variableRefs(expr: string, name: string): Array<{ index: number; length: number }> {
  const out: Array<{ index: number; length: number }> = [];
  const re = new RegExp(TOKEN_RE.source, 'g');
  const toks: Array<{ text: string; index: number }> = [];
  for (let m = re.exec(expr); m; m = re.exec(expr)) toks.push({ text: m[0], index: m.index });
  for (let i = 0; i < toks.length; i++) {
    if (toks[i].text !== name) continue;
    if (toks[i + 1]?.text === '(') continue; // a function call, not the variable
    out.push({ index: toks[i].index, length: name.length });
  }
  return out;
}

/** True when `expr` reads the variable `name`. */
export function exprUsesVariable(expr: string, name: string): boolean {
  return variableRefs(expr, name).length > 0;
}

/** Replace every use of the variable `name` in `expr` by `replacement` (spacing and everything else kept). */
export function replaceVariable(expr: string, name: string, replacement: string): string {
  const refs = variableRefs(expr, name);
  let out = expr;
  for (let i = refs.length - 1; i >= 0; i--) out = out.slice(0, refs[i].index) + replacement + out.slice(refs[i].index + refs[i].length);
  return out;
}

/**
 * Text for a measured size that is stored as a dimension value: 12 significant digits, so the geometry does not move
 * (relative error ~1e-12), tiny sizes such as 4e-7 never round to 0, and float noise (119.99999999999999) reads 120.
 */
export function exactValueText(v: number): string {
  return String(Number(v.toPrecision(12)));
}

/**
 * One shared value rule for every entry point (commands, Builder, Parameters, badge editor, Quick-Dim):
 * lengths and sizes must be > 0, while horizontal / vertical distances are signed offsets in pick order and angles
 * may be negative.
 */
export function dimensionValueMustBePositive(kind: string): boolean {
  return kind === 'distance' || kind === 'radius' || kind === 'diameter';
}
