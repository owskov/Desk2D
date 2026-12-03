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

function evaluate(input: string, lookup: (name: string) => number): number {
  const tokens = input.match(/(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|[A-Za-z_]\w*|[^\s]/g) ?? [];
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
