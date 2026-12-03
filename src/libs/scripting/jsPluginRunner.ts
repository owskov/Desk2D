import { Point2D, pt } from '@geom/index';
import {
  CadDocument,
  CadEntity,
  createId,
  makeBaseProps,
  rotateEntity,
  scaleEntity,
  translateEntity,
} from '@core/index';

/**
 * FR-045: Pure-TypeScript Capability-Isolated JavaScript Macro & Plugin Interpreter (JSRUN / JSPLUGIN).
 * ZERO `eval()`, ZERO `new Function()`, ZERO host-realm execution!
 * Works 100% under strict web & Tauri CSP (`script-src 'self' 'wasm-unsafe-eval'`),
 * enforces hard step & entity quotas, and makes host/global/prototype escapes impossible.
 */

export interface JsPluginOptions {
  maxEntitiesCreated?: number;
  maxSteps?: number;
  maxStringLength?: number;
  maxArrayLength?: number;
  maxLogs?: number;
}

export interface JsPluginResult {
  ok: boolean;
  doc: CadDocument;
  logs: string[];
  createdIds: string[];
  addedEntities?: CadEntity[];
  deletedIds?: string[];
  modifiedEntities?: CadEntity[];
  stepsExecuted: number;
  error?: string;
}

/**
 * Validate and apply a JS plugin delta cleanly onto a live document, returning whether the
 * commit succeeded or was rejected due to concurrent document/unit/entity edits.
 */
export function tryApplyJsPluginDelta(
  liveDoc: CadDocument,
  res: JsPluginResult,
  snapshotDoc?: CadDocument,
): { applied: boolean; doc: CadDocument; conflictReason?: string } {
  if (!res.ok) return { applied: false, doc: liveDoc, conflictReason: res.error ?? 'Plugin failed' };
  const createdSet = new Set(res.createdIds ?? []);
  const externalDeletedIds = (res.deletedIds ?? []).filter((id) => !createdSet.has(id));
  const externalModified = (res.modifiedEntities ?? []).filter((e) => !createdSet.has(e.id));

  if (snapshotDoc) {
    if (liveDoc.id !== snapshotDoc.id || liveDoc.settings.units !== snapshotDoc.settings.units) {
      return {
        applied: false,
        doc: liveDoc,
        conflictReason: 'Plugin result discarded: drawing or units changed while plugin was running.',
      };
    }
    const snapById = new Map(snapshotDoc.entities.map((e) => [e.id, e]));
    const liveById = new Map(liveDoc.entities.map((e) => [e.id, e]));
    const touchedIds = new Set<string>([
      ...externalDeletedIds,
      ...externalModified.map((e) => e.id),
    ]);
    for (const id of touchedIds) {
      const snapE = snapById.get(id);
      const liveE = liveById.get(id);
      if (!snapE || !liveE || JSON.stringify(snapE) !== JSON.stringify(liveE)) {
        return {
          applied: false,
          doc: liveDoc,
          conflictReason: 'Plugin result discarded: target entity changed while plugin was running.',
        };
      }
    }
  }
  const delSet = new Set(externalDeletedIds);
  const modMap = new Map(externalModified.map((e) => [e.id, e]));
  const existingIds = new Set(liveDoc.entities.map((e) => e.id));
  const nextEntities: CadEntity[] = [];
  for (const e of liveDoc.entities) {
    if (delSet.has(e.id)) continue;
    nextEntities.push(modMap.get(e.id) ?? e);
  }
  for (const added of res.addedEntities ?? []) {
    if (!existingIds.has(added.id)) nextEntities.push(added);
  }
  return {
    applied: true,
    doc: { ...liveDoc, entities: nextEntities, modifiedAt: new Date().toISOString() },
  };
}

export function applyJsPluginDelta(
  liveDoc: CadDocument,
  res: JsPluginResult,
  snapshotDoc?: CadDocument,
): CadDocument {
  return tryApplyJsPluginDelta(liveDoc, res, snapshotDoc).doc;
}

type TokKind = 'num' | 'str' | 'id' | 'op' | 'punc' | 'eof';
interface Tok {
  kind: TokKind;
  val: string;
  pos: number;
}

const MULTI_OPS = new Set(['===', '!==', '==', '!=', '<=', '>=', '&&', '||', '++', '--', '+=', '-=', '*=', '/=', '**']);
const SINGLE_OPS = new Set(['+', '-', '*', '/', '%', '<', '>', '=', '!', '?', ':']);
const PUNCS = new Set(['(', ')', '{', '}', '[', ']', ',', ';', '.']);
const FORBIDDEN_PROPS = new Set(['__proto__', 'constructor', 'prototype', '__defineGetter__', '__defineSetter__']);

function tokenize(src: string): Tok[] {
  const toks: Tok[] = [];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const ch = src[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === '/' && src[i + 1] === '/') {
      i += 2;
      while (i < n && src[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && src[i + 1] === '*') {
      i += 2;
      while (i + 1 < n && !(src[i] === '*' && src[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch;
      const start = i++;
      let out = '';
      while (i < n && src[i] !== quote) {
        if (src[i] === '\\' && i + 1 < n) {
          const esc = src[++i];
          out += esc === 'n' ? '\n' : esc === 't' ? '\t' : esc === 'r' ? '\r' : esc;
          i++;
        } else {
          out += src[i++];
        }
      }
      if (i >= n) throw new Error(`Unterminated string literal at ${start}`);
      i++;
      toks.push({ kind: 'str', val: out, pos: start });
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(src[i + 1] ?? ''))) {
      const start = i;
      while (i < n && /[0-9.]/.test(src[i])) i++;
      if ((src[i] === 'e' || src[i] === 'E') && /[0-9+-]/.test(src[i + 1] ?? '')) {
        i++;
        if (src[i] === '+' || src[i] === '-') i++;
        while (i < n && /[0-9]/.test(src[i])) i++;
      }
      toks.push({ kind: 'num', val: src.slice(start, i), pos: start });
      continue;
    }
    if (/[a-zA-Z_$]/.test(ch)) {
      const start = i++;
      while (i < n && /[a-zA-Z0-9_$]/.test(src[i])) i++;
      toks.push({ kind: 'id', val: src.slice(start, i), pos: start });
      continue;
    }
    const three = src.slice(i, i + 3);
    if (MULTI_OPS.has(three)) {
      toks.push({ kind: 'op', val: three, pos: i });
      i += 3;
      continue;
    }
    const two = src.slice(i, i + 2);
    if (MULTI_OPS.has(two)) {
      toks.push({ kind: 'op', val: two, pos: i });
      i += 2;
      continue;
    }
    if (SINGLE_OPS.has(ch)) {
      toks.push({ kind: 'op', val: ch, pos: i++ });
      continue;
    }
    if (PUNCS.has(ch)) {
      toks.push({ kind: 'punc', val: ch, pos: i++ });
      continue;
    }
    throw new Error(`Unexpected character "${ch}" at position ${i}`);
  }
  toks.push({ kind: 'eof', val: '', pos: n });
  return toks;
}

type AstNode =
  | { type: 'program'; body: AstNode[] }
  | { type: 'block'; body: AstNode[] }
  | { type: 'var'; name: string; init: AstNode | null }
  | { type: 'if'; test: AstNode; cons: AstNode; alt: AstNode | null }
  | { type: 'while'; test: AstNode; body: AstNode }
  | { type: 'for'; init: AstNode | null; test: AstNode | null; update: AstNode | null; body: AstNode }
  | { type: 'fn'; name: string; params: string[]; body: AstNode }
  | { type: 'return'; arg: AstNode | null }
  | { type: 'break' }
  | { type: 'continue' }
  | { type: 'lit'; val: number | string | boolean | null | undefined }
  | { type: 'id'; name: string }
  | { type: 'arr'; items: AstNode[] }
  | { type: 'obj'; props: Array<{ key: string; val: AstNode }> }
  | { type: 'member'; obj: AstNode; prop: AstNode; computed: boolean }
  | { type: 'call'; callee: AstNode; args: AstNode[] }
  | { type: 'unary'; op: string; arg: AstNode }
  | { type: 'update'; op: '++' | '--'; name: string; prefix: boolean }
  | { type: 'binary'; op: string; left: AstNode; right: AstNode }
  | { type: 'assign'; op: string; target: AstNode; right: AstNode }
  | { type: 'ternary'; test: AstNode; cons: AstNode; alt: AstNode };

class Parser {
  private idx = 0;
  constructor(private readonly toks: Tok[]) {}

  private peek(off = 0): Tok {
    return this.toks[this.idx + off] ?? this.toks[this.toks.length - 1];
  }
  private next(): Tok {
    return this.toks[this.idx++];
  }
  private eat(kind: TokKind, val?: string): boolean {
    const t = this.peek();
    if (t.kind === kind && (val === undefined || t.val === val)) {
      this.idx++;
      return true;
    }
    return false;
  }
  private expect(kind: TokKind, val?: string): Tok {
    const t = this.peek();
    if (t.kind !== kind || (val !== undefined && t.val !== val)) {
      throw new Error(`Expected ${val ?? kind}, got "${t.val || t.kind}" at ${t.pos}`);
    }
    return this.next();
  }

  parseProgram(): AstNode {
    const body: AstNode[] = [];
    while (this.peek().kind !== 'eof') {
      if (this.eat('punc', ';')) continue;
      body.push(this.parseStmt());
    }
    return { type: 'program', body };
  }

  private parseStmt(): AstNode {
    const t = this.peek();
    if (t.kind === 'punc' && t.val === '{') {
      this.next();
      const body: AstNode[] = [];
      while (!(this.peek().kind === 'punc' && this.peek().val === '}') && this.peek().kind !== 'eof') {
        if (this.eat('punc', ';')) continue;
        body.push(this.parseStmt());
      }
      this.expect('punc', '}');
      return { type: 'block', body };
    }
    if (t.kind === 'id' && (t.val === 'let' || t.val === 'const' || t.val === 'var')) {
      this.next();
      const name = this.expect('id').val;
      const init = this.eat('op', '=') ? this.parseExpr() : null;
      this.eat('punc', ';');
      return { type: 'var', name, init };
    }
    if (t.kind === 'id' && t.val === 'if') {
      this.next();
      this.expect('punc', '(');
      const test = this.parseExpr();
      this.expect('punc', ')');
      const cons = this.parseStmt();
      const alt = this.eat('id', 'else') ? this.parseStmt() : null;
      return { type: 'if', test, cons, alt };
    }
    if (t.kind === 'id' && t.val === 'while') {
      this.next();
      this.expect('punc', '(');
      const test = this.parseExpr();
      this.expect('punc', ')');
      const body = this.parseStmt();
      return { type: 'while', test, body };
    }
    if (t.kind === 'id' && t.val === 'for') {
      this.next();
      this.expect('punc', '(');
      let init: AstNode | null = null;
      if (!this.eat('punc', ';')) {
        if (this.peek().kind === 'id' && (this.peek().val === 'let' || this.peek().val === 'var' || this.peek().val === 'const')) {
          init = this.parseStmt(); // consumes trailing ;
        } else {
          init = this.parseExpr();
          this.expect('punc', ';');
        }
      }
      const test = this.peek().val === ';' ? null : this.parseExpr();
      this.expect('punc', ';');
      const update = this.peek().val === ')' ? null : this.parseExpr();
      this.expect('punc', ')');
      const body = this.parseStmt();
      return { type: 'for', init, test, update, body };
    }
    if (t.kind === 'id' && t.val === 'function') {
      this.next();
      const name = this.expect('id').val;
      this.expect('punc', '(');
      const params: string[] = [];
      while (!(this.peek().kind === 'punc' && this.peek().val === ')')) {
        params.push(this.expect('id').val);
        if (!this.eat('punc', ',')) break;
      }
      this.expect('punc', ')');
      const body = this.parseStmt();
      return { type: 'fn', name, params, body };
    }
    if (t.kind === 'id' && t.val === 'return') {
      this.next();
      const arg = this.peek().val === ';' || this.peek().val === '}' || this.peek().kind === 'eof' ? null : this.parseExpr();
      this.eat('punc', ';');
      return { type: 'return', arg };
    }
    if (t.kind === 'id' && t.val === 'break') {
      this.next();
      this.eat('punc', ';');
      return { type: 'break' };
    }
    if (t.kind === 'id' && t.val === 'continue') {
      this.next();
      this.eat('punc', ';');
      return { type: 'continue' };
    }
    const expr = this.parseExpr();
    this.eat('punc', ';');
    return expr;
  }

  private parseExpr(): AstNode {
    const left = this.parseTernary();
    const t = this.peek();
    if (t.kind === 'op' && (t.val === '=' || t.val === '+=' || t.val === '-=' || t.val === '*=' || t.val === '/=')) {
      this.next();
      const right = this.parseExpr();
      return { type: 'assign', op: t.val, target: left, right };
    }
    return left;
  }

  private parseTernary(): AstNode {
    const test = this.parseOr();
    if (this.eat('op', '?')) {
      const cons = this.parseExpr();
      this.expect('op', ':');
      const alt = this.parseTernary();
      return { type: 'ternary', test, cons, alt };
    }
    return test;
  }

  private parseOr(): AstNode {
    let left = this.parseAnd();
    while (this.eat('op', '||')) left = { type: 'binary', op: '||', left, right: this.parseAnd() };
    return left;
  }

  private parseAnd(): AstNode {
    let left = this.parseEq();
    while (this.eat('op', '&&')) left = { type: 'binary', op: '&&', left, right: this.parseEq() };
    return left;
  }

  private parseEq(): AstNode {
    let left = this.parseRel();
    while (this.peek().kind === 'op' && ['===', '!==', '==', '!='].includes(this.peek().val)) {
      const op = this.next().val;
      left = { type: 'binary', op, left, right: this.parseRel() };
    }
    return left;
  }

  private parseRel(): AstNode {
    let left = this.parseAdd();
    while (this.peek().kind === 'op' && ['<', '<=', '>', '>='].includes(this.peek().val)) {
      const op = this.next().val;
      left = { type: 'binary', op, left, right: this.parseAdd() };
    }
    return left;
  }

  private parseAdd(): AstNode {
    let left = this.parseMul();
    while (this.peek().kind === 'op' && (this.peek().val === '+' || this.peek().val === '-')) {
      const op = this.next().val;
      left = { type: 'binary', op, left, right: this.parseMul() };
    }
    return left;
  }

  private parseMul(): AstNode {
    let left = this.parsePow();
    while (this.peek().kind === 'op' && (this.peek().val === '*' || this.peek().val === '/' || this.peek().val === '%')) {
      const op = this.next().val;
      left = { type: 'binary', op, left, right: this.parsePow() };
    }
    return left;
  }

  private parsePow(): AstNode {
    let left = this.parseUnary();
    if (this.eat('op', '**')) {
      left = { type: 'binary', op: '**', left, right: this.parsePow() };
    }
    return left;
  }

  private parseUnary(): AstNode {
    const t = this.peek();
    if (t.kind === 'op' && (t.val === '-' || t.val === '+' || t.val === '!')) {
      this.next();
      return { type: 'unary', op: t.val, arg: this.parseUnary() };
    }
    if (t.kind === 'op' && (t.val === '++' || t.val === '--')) {
      this.next();
      const id = this.expect('id').val;
      return { type: 'update', op: t.val, name: id, prefix: true };
    }
    return this.parsePostfix();
  }

  private parsePostfix(): AstNode {
    let node = this.parsePrimary();
    while (true) {
      if (this.eat('punc', '.')) {
        const prop = this.expect('id').val;
        node = { type: 'member', obj: node, prop: { type: 'lit', val: prop }, computed: false };
      } else if (this.eat('punc', '[')) {
        const prop = this.parseExpr();
        this.expect('punc', ']');
        node = { type: 'member', obj: node, prop, computed: true };
      } else if (this.eat('punc', '(')) {
        const args: AstNode[] = [];
        while (!(this.peek().kind === 'punc' && this.peek().val === ')')) {
          args.push(this.parseExpr());
          if (!this.eat('punc', ',')) break;
        }
        this.expect('punc', ')');
        node = { type: 'call', callee: node, args };
      } else if (node.type === 'id' && this.peek().kind === 'op' && (this.peek().val === '++' || this.peek().val === '--')) {
        const op = this.next().val as '++' | '--';
        node = { type: 'update', op, name: node.name, prefix: false };
      } else {
        break;
      }
    }
    return node;
  }

  private parsePrimary(): AstNode {
    const t = this.peek();
    if (t.kind === 'num') {
      this.next();
      return { type: 'lit', val: Number(t.val) };
    }
    if (t.kind === 'str') {
      this.next();
      return { type: 'lit', val: t.val };
    }
    if (t.kind === 'id') {
      this.next();
      if (t.val === 'true') return { type: 'lit', val: true };
      if (t.val === 'false') return { type: 'lit', val: false };
      if (t.val === 'null') return { type: 'lit', val: null };
      if (t.val === 'undefined') return { type: 'lit', val: undefined };
      return { type: 'id', name: t.val };
    }
    if (this.eat('punc', '(')) {
      const e = this.parseExpr();
      this.expect('punc', ')');
      return e;
    }
    if (this.eat('punc', '[')) {
      const items: AstNode[] = [];
      while (!(this.peek().kind === 'punc' && this.peek().val === ']')) {
        items.push(this.parseExpr());
        if (!this.eat('punc', ',')) break;
      }
      this.expect('punc', ']');
      return { type: 'arr', items };
    }
    if (this.eat('punc', '{')) {
      const props: Array<{ key: string; val: AstNode }> = [];
      while (!(this.peek().kind === 'punc' && this.peek().val === '}')) {
        const kt = this.next();
        const key = kt.kind === 'id' || kt.kind === 'str' || kt.kind === 'num' ? kt.val : '';
        if (!key) throw new Error(`Invalid object key at ${kt.pos}`);
        this.expect('op', ':');
        const val = this.parseExpr();
        props.push({ key, val });
        if (!this.eat('punc', ',')) break;
      }
      this.expect('punc', '}');
      return { type: 'obj', props };
    }
    throw new Error(`Unexpected token "${t.val || t.kind}" at ${t.pos}`);
  }
}

interface Env {
  vars: Map<string, unknown>;
  parent: Env | null;
}

class ReturnSignal {
  constructor(public readonly value: unknown) {}
}
class BreakSignal {}
class ContinueSignal {}

interface UserFn {
  __userFn: true;
  params: string[];
  body: AstNode;
  closure: Env;
}

function makeNullObj(entries: Record<string, unknown>): Record<string, unknown> {
  const o = Object.create(null) as Record<string, unknown>;
  for (const [k, v] of Object.entries(entries)) o[k] = v;
  return Object.freeze(o);
}

export function runSandboxedJsPlugin(
  sourceCode: string,
  doc: CadDocument,
  options?: JsPluginOptions,
): JsPluginResult {
  const logs: string[] = [];
  const createdIds: string[] = [];
  const deletedIdSet = new Set<string>();
  const modifiedIdSet = new Set<string>();
  const maxCreated = Math.max(1, options?.maxEntitiesCreated ?? 5000);
  const maxSteps = Math.max(100, options?.maxSteps ?? 50000);
  const maxStrLen = Math.max(256, options?.maxStringLength ?? 32768);
  const maxArrLen = Math.max(64, options?.maxArrayLength ?? 4096);
  const maxLogs = Math.max(10, options?.maxLogs ?? 200);
  const maxLogChars = 16384;
  let totalLogChars = 0;
  let steps = 0;

  if (sourceCode.length > 65536) {
    return { ok: false, doc, logs, createdIds, stepsExecuted: 0, error: 'Plugin source exceeds 64 KB limit.' };
  }

  let ast: AstNode;
  try {
    ast = new Parser(tokenize(sourceCode)).parseProgram();
  } catch (err) {
    return { ok: false, doc, logs, createdIds, stepsExecuted: 0, error: `Syntax error: ${(err as Error).message}` };
  }

  let working: CadDocument = structuredClone(doc);
  let activeLayer = working.currentLayer;
  let activeColor = 'BYLAYER';

  const charge = (cost = 1) => {
    steps += Math.max(1, cost);
    if (steps > maxSteps) throw new Error(`Sandbox step limit exceeded (max ${maxSteps} steps)`);
  };

  const checkString = (s: string): string => {
    if (s.length > maxStrLen) throw new Error(`Sandbox string length limit exceeded (max ${maxStrLen} chars)`);
    if (s.length > 256) charge(Math.ceil(s.length / 256));
    return s;
  };

  const assertFinite = (v: unknown, label: string): number => {
    const n = Number(v);
    if (!Number.isFinite(n)) throw new Error(`${label} must be a finite number`);
    return n;
  };

  const pushEnt = (ent: CadEntity): string => {
    charge(2);
    if (createdIds.length >= maxCreated) throw new Error(`Entity quota exceeded (max ${maxCreated})`);
    working.entities.push(ent);
    createdIds.push(ent.id);
    return ent.id;
  };

  const base = () => ({ ...makeBaseProps(working), id: createId(), layer: activeLayer, color: activeColor });

  // Bounded recursive formatter so cad.log NEVER invokes unbounded JSON.stringify on huge/cyclic graphs!
  const boundedFormatValue = (val: unknown, budget: { rem: number }, depth = 0): string => {
    if (budget.rem <= 0) return '…';
    if (val === null) { budget.rem -= 4; return 'null'; }
    if (val === undefined) { budget.rem -= 9; return 'undefined'; }
    const t = typeof val;
    if (t === 'string') {
      const s = (val as string).slice(0, Math.max(0, budget.rem));
      budget.rem -= s.length;
      return s;
    }
    if (t === 'number' || t === 'boolean') {
      const s = String(val);
      budget.rem -= s.length;
      return s;
    }
    if (depth >= 3) {
      budget.rem -= 8;
      return Array.isArray(val) ? '[Array]' : '[Object]';
    }
    if (Array.isArray(val)) {
      const parts: string[] = [];
      budget.rem -= 2;
      const limit = Math.min(val.length, 32);
      for (let i = 0; i < limit && budget.rem > 0; i++) {
        charge(1);
        parts.push(boundedFormatValue(val[i], budget, depth + 1));
      }
      if (val.length > limit) parts.push(`...+${val.length - limit}`);
      return `[${parts.join(', ')}]`;
    }
    if (t === 'object') {
      const entries = Object.entries(val as Record<string, unknown>);
      const parts: string[] = [];
      budget.rem -= 2;
      const limit = Math.min(entries.length, 24);
      for (let i = 0; i < limit && budget.rem > 0; i++) {
        charge(1);
        const [k, v] = entries[i];
        budget.rem -= k.length + 2;
        parts.push(`${k}: ${boundedFormatValue(v, budget, depth + 1)}`);
      }
      if (entries.length > limit) parts.push(`...+${entries.length - limit}`);
      return `{${parts.join(', ')}}`;
    }
    return '[Function]';
  };

  const cadApi = makeNullObj({
    log: (...args: unknown[]) => {
      charge(1 + args.length);
      if (logs.length >= maxLogs) throw new Error(`Sandbox log count limit exceeded (max ${maxLogs})`);
      const budget = { rem: 1024 };
      const line = args.map((a) => boundedFormatValue(a, budget, 0)).join(' ').slice(0, 1024);
      totalLogChars += line.length;
      if (totalLogChars > maxLogChars) throw new Error(`Sandbox log byte limit exceeded (max ${maxLogChars} chars)`);
      logs.push(line);
    },
    setLayer: (name: unknown) => {
      charge(1);
      if (typeof name === 'string' && name.trim()) activeLayer = name.trim().slice(0, 128);
    },
    setColor: (c: unknown) => {
      charge(1);
      if (typeof c === 'string' && c.trim()) activeColor = c.trim().slice(0, 32);
    },
    addLine: (x1: unknown, y1: unknown, x2: unknown, y2: unknown) =>
      pushEnt({ ...base(), type: 'line', p1: pt(assertFinite(x1, 'x1'), assertFinite(y1, 'y1')), p2: pt(assertFinite(x2, 'x2'), assertFinite(y2, 'y2')) }),
    addCircle: (cx: unknown, cy: unknown, r: unknown) => {
      const rad = assertFinite(r, 'radius');
      if (!(rad > 0)) throw new Error('Circle radius must be > 0');
      return pushEnt({ ...base(), type: 'circle', center: pt(assertFinite(cx, 'cx'), assertFinite(cy, 'cy')), radius: rad });
    },
    addRect: (x: unknown, y: unknown, w: unknown, h: unknown) => {
      const rx = assertFinite(x, 'x'), ry = assertFinite(y, 'y'), rw = assertFinite(w, 'w'), rh = assertFinite(h, 'h');
      return pushEnt({
        ...base(),
        type: 'polyline',
        closed: true,
        vertices: [{ x: rx, y: ry }, { x: rx + rw, y: ry }, { x: rx + rw, y: ry + rh }, { x: rx, y: ry + rh }],
      });
    },
    addPolyline: (points: unknown, closed = false) => {
      if (!Array.isArray(points) || points.length < 2) throw new Error('addPolyline requires >= 2 points');
      if (points.length > maxArrLen) throw new Error(`addPolyline exceeds point limit (max ${maxArrLen})`);
      charge(points.length);
      const verts = points.map((p) => {
        if (Array.isArray(p)) return { x: assertFinite(p[0], 'x'), y: assertFinite(p[1], 'y') };
        if (p && typeof p === 'object') {
          const r = p as Record<string, unknown>;
          return { x: assertFinite(r.x, 'x'), y: assertFinite(r.y, 'y') };
        }
        throw new Error('Invalid point in addPolyline');
      });
      return pushEnt({ ...base(), type: 'polyline', closed: Boolean(closed), vertices: verts });
    },
    addText: (x: unknown, y: unknown, text: unknown, height?: unknown) => {
      const txt = checkString(String(text ?? ''));
      if (txt.length > 4096) throw new Error('Text entity content exceeds 4096 characters');
      return pushEnt({
        ...base(),
        type: 'text',
        position: pt(assertFinite(x, 'x'), assertFinite(y, 'y')),
        text: txt,
        height: Math.max(0.1, height !== undefined ? assertFinite(height, 'height') : working.settings.textHeight || 10),
        rotation: 0,
        align: 'left',
      });
    },
    getEntities: (filter?: unknown) => {
      charge(1 + Math.ceil(working.entities.length / 8));
      const f = filter && typeof filter === 'object' ? (filter as Record<string, unknown>) : null;
      const matched = working.entities.filter(
        (e) => (!f?.type || e.type === f.type) && (!f?.layer || e.layer === f.layer),
      );
      if (matched.length > maxArrLen) throw new Error(`getEntities result exceeds array limit (max ${maxArrLen})`);
      charge(Math.ceil(matched.length / 4));
      return matched.map((e) => makeNullObj({ id: e.id, type: e.type, layer: e.layer, color: e.color }));
    },
    deleteEntities: (ids: unknown) => {
      if (!Array.isArray(ids)) return 0;
      if (ids.length > maxArrLen) throw new Error(`deleteEntities exceeds array limit (max ${maxArrLen})`);
      charge(1 + Math.ceil(working.entities.length / 8) + ids.length);
      const del = new Set(ids.map(String));
      const before = working.entities.length;
      working.entities = working.entities.filter((e) => {
        if (del.has(e.id)) {
          deletedIdSet.add(e.id);
          return false;
        }
        return true;
      });
      return before - working.entities.length;
    },
    translate: (ids: unknown, dx: unknown, dy: unknown) => {
      if (!Array.isArray(ids)) return;
      if (ids.length > maxArrLen) throw new Error(`translate exceeds array limit (max ${maxArrLen})`);
      charge(1 + Math.ceil(working.entities.length / 8) + ids.length);
      const set = new Set(ids.map(String));
      const ox = assertFinite(dx, 'dx'), oy = assertFinite(dy, 'dy');
      working.entities = working.entities.map((e) => {
        if (!set.has(e.id)) return e;
        modifiedIdSet.add(e.id);
        return translateEntity(e, ox, oy);
      });
    },
    rotate: (ids: unknown, cx: unknown, cy: unknown, angleDeg: unknown) => {
      if (!Array.isArray(ids)) return;
      if (ids.length > maxArrLen) throw new Error(`rotate exceeds array limit (max ${maxArrLen})`);
      charge(1 + Math.ceil(working.entities.length / 8) + ids.length);
      const set = new Set(ids.map(String));
      const rad = (assertFinite(angleDeg, 'angleDeg') * Math.PI) / 180;
      const c = pt(assertFinite(cx, 'cx'), assertFinite(cy, 'cy'));
      working.entities = working.entities.map((e) => {
        if (!set.has(e.id)) return e;
        modifiedIdSet.add(e.id);
        return rotateEntity(e, c, rad);
      });
    },
    scale: (ids: unknown, cx: unknown, cy: unknown, factor: unknown) => {
      if (!Array.isArray(ids)) return;
      if (ids.length > maxArrLen) throw new Error(`scale exceeds array limit (max ${maxArrLen})`);
      charge(1 + Math.ceil(working.entities.length / 8) + ids.length);
      const set = new Set(ids.map(String));
      const sc = assertFinite(factor, 'factor');
      if (Math.abs(sc) < 1e-9) throw new Error('Scale factor cannot be 0');
      const c = pt(assertFinite(cx, 'cx'), assertFinite(cy, 'cy'));
      working.entities = working.entities.map((e) => {
        if (!set.has(e.id)) return e;
        modifiedIdSet.add(e.id);
        return scaleEntity(e, c, sc);
      });
    },
    getInfo: () => {
      charge(1);
      return makeNullObj({ name: working.name, units: working.settings.units, entityCount: working.entities.length });
    },
  });

  const mathApi = makeNullObj({
    PI: Math.PI, E: Math.E, SQRT2: Math.SQRT2,
    abs: Math.abs, sin: Math.sin, cos: Math.cos, tan: Math.tan,
    asin: Math.asin, acos: Math.acos, atan: Math.atan, atan2: Math.atan2,
    sqrt: Math.sqrt, pow: Math.pow, min: Math.min, max: Math.max,
    floor: Math.floor, ceil: Math.ceil, round: Math.round, hypot: Math.hypot,
  });

  const rootEnv: Env = {
    parent: null,
    vars: new Map<string, unknown>([
      ['cad', cadApi],
      ['Math', mathApi],
    ]),
  };

  const lookup = (env: Env, name: string): unknown => {
    let cur: Env | null = env;
    while (cur) {
      if (cur.vars.has(name)) return cur.vars.get(name);
      cur = cur.parent;
    }
    throw new Error(`Sandbox ReferenceError: "${name}" is not defined`);
  };

  const setVar = (env: Env, name: string, val: unknown): void => {
    let cur: Env | null = env;
    while (cur) {
      if (cur.vars.has(name)) {
        cur.vars.set(name, val);
        return;
      }
      cur = cur.parent;
    }
    env.vars.set(name, val);
  };

  const tick = () => {
    if (++steps > maxSteps) throw new Error(`Sandbox step limit exceeded (max ${maxSteps} steps)`);
  };

  const safeGetProp = (obj: unknown, key: unknown): unknown => {
    const k = String(key);
    if (FORBIDDEN_PROPS.has(k)) {
      throw new Error(`Sandbox security block: access to property "${k}" is forbidden`);
    }
    if (obj === null || obj === undefined) throw new Error(`Cannot read property "${k}" of ${String(obj)}`);
    if (Array.isArray(obj)) {
      if (k === 'length') return obj.length;
      if (k === 'push') {
        return (...items: unknown[]) => {
          if (obj.length + items.length > maxArrLen) {
            throw new Error(`Sandbox array length limit exceeded (max ${maxArrLen})`);
          }
          charge(items.length);
          return obj.push(...items);
        };
      }
      const idx = Number(k);
      if (Number.isInteger(idx) && idx >= 0 && idx < obj.length) return obj[idx];
      return undefined;
    }
    if (typeof obj === 'string') {
      if (k === 'length') return obj.length;
      if (k === 'toUpperCase') return () => obj.toUpperCase();
      if (k === 'toLowerCase') return () => obj.toLowerCase();
      return undefined;
    }
    if (typeof obj === 'object') {
      if (!Object.prototype.hasOwnProperty.call(obj, k)) return undefined;
      return (obj as Record<string, unknown>)[k];
    }
    throw new Error(`Sandbox security block: property access on primitive "${typeof obj}" is forbidden`);
  };

  const evalNode = (node: AstNode, env: Env, depth = 0): unknown => {
    tick();
    if (depth > 80) throw new Error('Sandbox recursion depth limit exceeded');
    switch (node.type) {
      case 'program': {
        let last: unknown = undefined;
        for (const stmt of node.body) last = evalNode(stmt, env, depth + 1);
        return last;
      }
      case 'block': {
        const child: Env = { parent: env, vars: new Map() };
        let last: unknown = undefined;
        for (const stmt of node.body) last = evalNode(stmt, child, depth + 1);
        return last;
      }
      case 'var': {
        const val = node.init ? evalNode(node.init, env, depth + 1) : undefined;
        env.vars.set(node.name, val);
        return val;
      }
      case 'fn': {
        const fn: UserFn = { __userFn: true, params: node.params, body: node.body, closure: env };
        env.vars.set(node.name, fn);
        return fn;
      }
      case 'return':
        throw new ReturnSignal(node.arg ? evalNode(node.arg, env, depth + 1) : undefined);
      case 'break':
        throw new BreakSignal();
      case 'continue':
        throw new ContinueSignal();
      case 'if':
        return evalNode(node.test, env, depth + 1)
          ? evalNode(node.cons, env, depth + 1)
          : node.alt
            ? evalNode(node.alt, env, depth + 1)
            : undefined;
      case 'while': {
        while (evalNode(node.test, env, depth + 1)) {
          tick();
          try {
            evalNode(node.body, env, depth + 1);
          } catch (sig) {
            if (sig instanceof BreakSignal) break;
            if (sig instanceof ContinueSignal) continue;
            throw sig;
          }
        }
        return undefined;
      }
      case 'for': {
        const loopEnv: Env = { parent: env, vars: new Map() };
        if (node.init) evalNode(node.init, loopEnv, depth + 1);
        while (!node.test || evalNode(node.test, loopEnv, depth + 1)) {
          tick();
          try {
            evalNode(node.body, loopEnv, depth + 1);
          } catch (sig) {
            if (sig instanceof BreakSignal) break;
            if (sig instanceof ContinueSignal) {
              if (node.update) evalNode(node.update, loopEnv, depth + 1);
              continue;
            }
            throw sig;
          }
          if (node.update) evalNode(node.update, loopEnv, depth + 1);
        }
        return undefined;
      }
      case 'lit':
        return node.val;
      case 'id':
        return lookup(env, node.name);
      case 'arr': {
        if (node.items.length > maxArrLen) throw new Error(`Sandbox array length limit exceeded (max ${maxArrLen})`);
        return node.items.map((it) => evalNode(it, env, depth + 1));
      }
      case 'obj': {
        const obj = Object.create(null) as Record<string, unknown>;
        for (const p of node.props) {
          if (FORBIDDEN_PROPS.has(p.key)) throw new Error(`Sandbox security block: forbidden key "${p.key}"`);
          obj[p.key] = evalNode(p.val, env, depth + 1);
        }
        return obj;
      }
      case 'member': {
        const obj = evalNode(node.obj, env, depth + 1);
        const key = node.computed ? evalNode(node.prop, env, depth + 1) : (node.prop as { val: string }).val;
        return safeGetProp(obj, key);
      }
      case 'call': {
        const callee = evalNode(node.callee, env, depth + 1);
        const args = node.args.map((a) => evalNode(a, env, depth + 1));
        if (typeof callee === 'function') {
          return (callee as (...a: unknown[]) => unknown)(...args);
        }
        if (callee && typeof callee === 'object' && (callee as UserFn).__userFn) {
          const ufn = callee as UserFn;
          const fnEnv: Env = { parent: ufn.closure, vars: new Map() };
          ufn.params.forEach((p, idx) => fnEnv.vars.set(p, args[idx]));
          try {
            evalNode(ufn.body, fnEnv, depth + 1);
            return undefined;
          } catch (sig) {
            if (sig instanceof ReturnSignal) return sig.value;
            throw sig;
          }
        }
        throw new Error('Callee is not callable in sandbox');
      }
      case 'unary': {
        const v = evalNode(node.arg, env, depth + 1);
        if (node.op === '-') return -Number(v);
        if (node.op === '+') return +Number(v);
        return !v;
      }
      case 'update': {
        const cur = Number(lookup(env, node.name));
        const next = node.op === '++' ? cur + 1 : cur - 1;
        setVar(env, node.name, next);
        return node.prefix ? next : cur;
      }
      case 'ternary':
        return evalNode(node.test, env, depth + 1)
          ? evalNode(node.cons, env, depth + 1)
          : evalNode(node.alt, env, depth + 1);
      case 'binary': {
        if (node.op === '&&') return evalNode(node.left, env, depth + 1) && evalNode(node.right, env, depth + 1);
        if (node.op === '||') return evalNode(node.left, env, depth + 1) || evalNode(node.right, env, depth + 1);
        const l = evalNode(node.left, env, depth + 1);
        const r = evalNode(node.right, env, depth + 1);
        switch (node.op) {
          case '+': return typeof l === 'string' || typeof r === 'string' ? checkString(String(l) + String(r)) : Number(l) + Number(r);
          case '-': return Number(l) - Number(r);
          case '*': return Number(l) * Number(r);
          case '/': return Number(l) / Number(r);
          case '%': return Number(l) % Number(r);
          case '**': return Number(l) ** Number(r);
          case '<': return Number(l) < Number(r);
          case '<=': return Number(l) <= Number(r);
          case '>': return Number(l) > Number(r);
          case '>=': return Number(l) >= Number(r);
          case '===': return l === r;
          case '!==': return l !== r;
          case '==': return l == r;
          case '!=': return l != r;
          default: throw new Error(`Unsupported operator "${node.op}"`);
        }
      }
      case 'assign': {
        const rVal = evalNode(node.right, env, depth + 1);
        const applyOp = (cur: unknown) => {
          if (node.op === '=') return rVal;
          if (node.op === '+=') return typeof cur === 'string' || typeof rVal === 'string' ? checkString(String(cur) + String(rVal)) : Number(cur) + Number(rVal);
          if (node.op === '-=') return Number(cur) - Number(rVal);
          if (node.op === '*=') return Number(cur) * Number(rVal);
          return Number(cur) / Number(rVal);
        };
        if (node.target.type === 'id') {
          const next = node.op === '=' ? rVal : applyOp(lookup(env, node.target.name));
          setVar(env, node.target.name, next);
          return next;
        }
        if (node.target.type === 'member') {
          const obj = evalNode(node.target.obj, env, depth + 1);
          const key = String(node.target.computed ? evalNode(node.target.prop, env, depth + 1) : (node.target.prop as { val: string }).val);
          if (FORBIDDEN_PROPS.has(key)) throw new Error(`Sandbox security block: cannot assign "${key}"`);
          if (!obj || typeof obj !== 'object' || Object.isFrozen(obj)) throw new Error(`Cannot assign property "${key}"`);
          if (Array.isArray(obj)) {
            const idx = Number(key);
            if (!Number.isInteger(idx) || idx < 0 || idx >= maxArrLen) {
              throw new Error(`Sandbox array index out of bounds (max ${maxArrLen - 1})`);
            }
          }
          const next = node.op === '=' ? rVal : applyOp(safeGetProp(obj, key));
          (obj as Record<string, unknown>)[key] = next;
          return next;
        }
        throw new Error('Invalid assignment target');
      }
    }
  };

  try {
    evalNode(ast, rootEnv, 0);
    const createdSet = new Set(createdIds);
    const addedEntities = working.entities.filter((e) => createdSet.has(e.id));
    const modifiedEntities = working.entities.filter((e) => modifiedIdSet.has(e.id) && !createdSet.has(e.id));
    const deletedIds = [...deletedIdSet].filter((id) => !createdSet.has(id));
    return {
      ok: true,
      doc: working,
      logs,
      createdIds,
      addedEntities,
      deletedIds,
      modifiedEntities,
      stepsExecuted: steps,
    };
  } catch (err) {
    return {
      ok: false,
      doc,
      logs,
      createdIds: [],
      stepsExecuted: steps,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
