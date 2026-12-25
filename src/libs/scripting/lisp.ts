import { lockedRefusalLine, lockedSkippedLine, splitLocked } from '@core/lockedLayers';
import {
  arcMidpoint,
  bboxCenter,
  dist,
  intersectInfiniteLines,
  intersectSegments,
  isBBoxValid,
  normalizeAngle,
  Point2D,
  pointOnEllipse,
  polarPoint,
  RAD2DEG,
} from '@geom/index';
import {
  aciToHex,
  ALL_LINETYPES,
  allocateUniqueTableHandle,
  CadDocument,
  CadEntity,
  defaultOffsetDistance,
  dxfTrueColorToHex,
  entityBBox,
  entityDistanceToPoint,
  entityMatchesBox,
  findUniqueVertexMatchMap,
  hexToClosestAci,
  hexToDxfTrueColor,
  isEntityLocked,
  isEntityVisible,
  Layer,
  LAYER_HANDLE_PREFIX,
  layersStructurallyEqual,
  LinetypeName,
  makeBaseProps,
  preserveViewLayerFlags,
  pruneStalePolylineTopologyConstraints,
  remapPolylineConstraintsByGeometryMatch,
  resolveAllTableHandles,
  resolveCommandName,
  dashCommandName,
  routeAndProtectActiveTrace,
  sampleSplineEntity,
  STYLE_HANDLE_PREFIX,
  TextStyle,
  upsertDimStyle,
  withScriptCommaReading,
} from '@core/index';
import {
  computeSolveScope,
  hasCollapsedConstrainedEntity,
  pruneOrphanedConstraints,
  remapConstraintsAfterReverse,
  repairDimensionVertexRefs,
  resolveCoincidentPointIndices,
  resolveGeometryEditRollback,
  solveConstraintsSafe,
  syncAssociativeDimensions,
  syncAssociativeHatches,
} from '@parametric/index';
import { evaluateTableFormulas } from './fieldsAndFormulas';
import {
  ActiveCommandState,
  applyDraftingToggle,
  clearCommandPointModifier,
  CommandActionResult,
  DRAFTING_TOGGLE_COMMANDS,
  handleCommandInput,
  handleCommandPoint,
  isObjectPickStep,
  startCommand,
  syncCommandStateWithDoc,
  TEXT_HEIGHT_STEP,
} from '../../engine/commandRunner';
import { readTypedAngle } from '../../engine/angleInput';
import { ARRAY_CLI_CMD, scriptArrayPreset, startArrayPrompts } from '../../engine/arrayCommandLine';
import { isDashWord, scriptDashNoOptionsText, scriptDialogStopText } from '@core/scriptDialogStop';
import { nextScriptEraseBuffer, restoreScriptErased, SCRIPT_OOPS_NOTHING, type ScriptEraseBuffer } from './scriptOops';

export interface LispSymbol {
  __sym: string;
}

export interface LispDottedPair {
  __pair: true;
  car: LispValue;
  cdr: LispValue;
}

export interface LispSelectionSet {
  __ss: true;
  ids: string[];
}

export interface LispClosure {
  __fn: 'closure';
  name?: string;
  params: string[];
  locals: string[];
  body: LispAst[];
  env: EnvFrame;
}

export interface LispBuiltin {
  __fn: 'builtin';
  name: string;
  impl: (args: LispValue[], ctx: RuntimeCtx) => LispValue;
}

export interface LispReal {
  __real: true;
  value: number;
}

export interface LispCatchError {
  __vlerr: true;
  message: string;
}

export interface HostActionSnapshot {
  action: string;
  doc: CadDocument;
  keepDirty?: boolean;
}

export type LispValue =
  | null
  | boolean
  | number
  | LispReal
  | string
  | LispSymbol
  | LispDottedPair
  | LispSelectionSet
  | LispCatchError
  | LispClosure
  | LispBuiltin
  | LispValue[];

export type LispEnv = Record<string, unknown> | Map<string, unknown>;

export type UndoControlMode = 'ALL' | 'ONE' | 'NONE';

export interface HostHistoryState {
  undoStack: CadDocument[];
  redoStack: CadDocument[];
  undoGroupStarts?: number[];
  undoMarks?: number[];
  undoControl?: UndoControlMode;
  undoAuto?: boolean;
}

export interface LispRunResult {
  doc: CadDocument;
  output: string[];
  registeredCommands: string[];
  /** Host-level action names requested via `(command "SAVE")` / `"DXFOUT"` / `"UNDO"` etc. */
  requestedActions?: string[];
  /** Exact document snapshots captured at the moment each host action executed */
  requestedHostActions?: HostActionSnapshot[];
  /** Updated host undo/redo stacks when the script popped entries from hostHistory */
  hostHistoryMutated?: boolean;
  undoStack?: CadDocument[];
  redoStack?: CadDocument[];
  /** Updated persistent UNDO group/mark/control/auto metadata for the host tab */
  undoMetaMutated?: boolean;
  undoGroupStarts?: number[];
  undoMarks?: number[];
  undoControl?: UndoControlMode;
  undoAuto?: boolean;
  error?: string;
  lastValue: unknown;
  /** Human-readable AutoLISP representation of lastValue */
  formattedValue: string;
  /** Persistent user bindings (variables & defuns) for follow-up CLI evaluations without replaying side effects */
  env: Map<string, LispValue>;
}

type LispAst =
  | { kind: 'nil' }
  | { kind: 'bool'; value: true }
  | { kind: 'num'; value: number; isReal?: boolean }
  | { kind: 'str'; value: string }
  | { kind: 'sym'; name: string }
  | { kind: 'list'; items: LispAst[] }
  | { kind: 'dotted'; head: LispAst[]; tail: LispAst };

interface EnvFrame {
  bindings: Map<string, LispValue>;
  parent: EnvFrame | null;
}

interface RuntimeCtx {
  doc: CadDocument;
  initialDoc: CadDocument;
  undoStack: CadDocument[];
  redoStack: CadDocument[];
  initialHostUndoLen: number;
  hostHistoryProvided: boolean;
  hostHistoryMutated: boolean;
  didPushHistory: boolean;
  undoMetaMutated: boolean;
  undoGroupStarts: number[];
  undoMarks: number[];
  undoControl: UndoControlMode;
  undoAuto: boolean;
  mutationSeq: number;
  requestedActions: string[];
  requestedHostActions: Array<{ action: string; doc: CadDocument; seq: number }>;
  selection: Set<string>;
  prevSelection: Set<string>;
  activeCmd: ActiveCommandState | null;
  /** What the latest ERASE of this LISP run took away, for (command "OOPS") (erase-oops-alt). */
  eraseBuffer?: ScriptEraseBuffer | null;
  output: string[];
  outputChars?: number;
  registeredCommands: Set<string>;
  globalEnv: EnvFrame;
  tblnextCursors: Map<string, number>;
  steps: number;
  maxSteps: number;
  /** Wall-clock end of the run (performance.now()); checked every CLOCK_CHECK_STEPS steps. */
  deadline: number;
  timeLimitMs: number;
  nextClockCheck: number;
  depth: number;
  maxDepth: number;
}

class LispError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LispError';
  }
}

const DEFAULT_MAX_STEPS = 250000;
const DEFAULT_MAX_DEPTH = 256;
/**
 * LISP runs on the app's main thread, so a loop whose body draws (each (command …) costs far more than a step) could
 * freeze Desk2D for a long time before the step limit is reached. The run stops after this long instead, the same
 * 10 s a JavaScript macro gets (gns-scripts-01). In a .scr the limit applies to each LISP expression on its own.
 */
export const SCRIPT_TIME_LIMIT_MS = 10_000;
const CLOCK_CHECK_STEPS = 256;
const clockNow = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/**
 * The engine error of LISP code that hit the time limit (it can loop). A .scr cannot loop, so it has no time limit:
 * only each LISP expression in it is stopped (script-lang-koersel-01).
 */
export function scriptTimeLimitMessage(ms: number): string {
  return `Time limit (${Math.round(ms / 1000)} s) exceeded (possible infinite loop).`;
}

function checkClock(ctx: RuntimeCtx): void {
  if (ctx.steps < ctx.nextClockCheck) return;
  ctx.nextClockCheck = ctx.steps + CLOCK_CHECK_STEPS;
  if (clockNow() > ctx.deadline) throw new LispError(scriptTimeLimitMessage(ctx.timeLimitMs));
}

// ---------- TYPE GUARDS & VALUE HELPERS ----------

function isReal(v: LispValue): v is LispReal {
  return typeof v === 'object' && v !== null && '__real' in v;
}

function makeReal(n: number): LispReal {
  return { __real: true, value: n };
}

function isNumeric(v: LispValue): boolean {
  return (typeof v === 'number' && Number.isFinite(v)) || (isReal(v) && Number.isFinite(v.value));
}

function numOut(n: number, anyReal: boolean): LispValue {
  return anyReal || !Number.isInteger(n) ? makeReal(n) : n;
}

const MAX_LISP_UNWRAP_DEPTH = 64;
const MAX_LISP_UNWRAP_NODES = 50_000;

function unwrapLispValue(
  v: LispValue,
  depth = 0,
  memo: WeakMap<object, unknown> = new WeakMap(),
  budget: { nodes: number } = { nodes: 0 },
): unknown {
  if (isReal(v)) return v.value;
  if (v === null || typeof v !== 'object') return v;
  if (memo.has(v)) return memo.get(v);
  if (depth > MAX_LISP_UNWRAP_DEPTH || ++budget.nodes > MAX_LISP_UNWRAP_NODES) {
    return '[truncated]';
  }
  if (Array.isArray(v)) {
    const out: unknown[] = new Array(v.length);
    memo.set(v, out);
    for (let i = 0; i < v.length; i++) {
      out[i] = unwrapLispValue(v[i], depth + 1, memo, budget);
    }
    return out;
  }
  if (isDottedPair(v)) {
    const out: { __pair: true; car: unknown; cdr: unknown } = { __pair: true, car: null, cdr: null };
    memo.set(v, out);
    out.car = unwrapLispValue(v.car, depth + 1, memo, budget);
    out.cdr = unwrapLispValue(v.cdr, depth + 1, memo, budget);
    return out;
  }
  return v;
}

function isSymbol(v: LispValue): v is LispSymbol {
  return typeof v === 'object' && v !== null && '__sym' in v;
}

function isDottedPair(v: LispValue): v is LispDottedPair {
  return typeof v === 'object' && v !== null && '__pair' in v;
}

/**
 * Commands whose first prompt is "Select objects:". Only for these does a selection keyword typed right after the
 * command (P, L, ALL, or a selection set in LISP) replace the PICKFIRST objects; elsewhere such a letter can be an option (PDFCLIP P = page).
 */
export const OBJECTS_FIRST_COMMANDS: ReadonlySet<string> = new Set([
  'MOVE', 'COPY', 'ROTATE', 'SCALE', 'MIRROR', 'ERASE', 'STRETCH', 'ARRAY', '-ARRAY', 'CHPROP', 'CHANGE', 'EXPLODE',
]);

function isSelectionSet(v: LispValue): v is LispSelectionSet {
  return typeof v === 'object' && v !== null && '__ss' in v;
}

function isCatchError(v: LispValue): v is LispCatchError {
  return typeof v === 'object' && v !== null && '__vlerr' in v;
}

function isCallable(v: LispValue): v is LispClosure | LispBuiltin {
  return typeof v === 'object' && v !== null && '__fn' in v;
}

function isNil(v: LispValue): boolean {
  return v === null || v === undefined || v === false || (Array.isArray(v) && v.length === 0);
}

function isListLike(v: LispValue): boolean {
  return v === null || Array.isArray(v) || isDottedPair(v);
}

function asNumber(v: LispValue, fnName: string): number {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (isReal(v) && Number.isFinite(v.value)) return v.value;
  throw new LispError(`${fnName}: expected number, got ${formatLispValue(v)}`);
}

function asString(v: LispValue, fnName: string): string {
  if (typeof v === 'string') return v;
  throw new LispError(`${fnName}: expected string, got ${formatLispValue(v)}`);
}

function asPoint(v: LispValue, fnName: string): Point2D {
  if (!Array.isArray(v) || v.length < 2) {
    throw new LispError(`${fnName}: expected 2D/3D point list, got ${formatLispValue(v)}`);
  }
  const x = asNumber(v[0], fnName);
  const y = asNumber(v[1], fnName);
  return { x, y };
}

function lispCar(v: LispValue): LispValue {
  if (isNil(v)) return null;
  if (Array.isArray(v)) return v[0] ?? null;
  if (isDottedPair(v)) return v.car;
  throw new LispError(`car: expected list or pair, got ${formatLispValue(v)}`);
}

function lispCdr(v: LispValue): LispValue {
  if (isNil(v)) return null;
  if (Array.isArray(v)) return v.length <= 1 ? null : v.slice(1);
  if (isDottedPair(v)) return v.cdr;
  throw new LispError(`cdr: expected list or pair, got ${formatLispValue(v)}`);
}

function lispCons(a: LispValue, b: LispValue): LispValue {
  if (isNil(b)) return [a];
  if (Array.isArray(b)) return [a, ...b];
  return { __pair: true, car: a, cdr: b };
}

const MAX_LISP_EQUAL_DEPTH = 64;
const MAX_LISP_EQUAL_NODES = 100_000;

interface LispEqualState {
  nodes: number;
  memo: WeakMap<object, WeakMap<object, boolean>>;
}

function createLispEqualState(): LispEqualState {
  return { nodes: 0, memo: new WeakMap() };
}

function lispEqual(
  a: LispValue,
  b: LispValue,
  fuzz?: number,
  depth = 0,
  state: LispEqualState = createLispEqualState(),
): boolean {
  // Always charge every comparison step BEFORE identity/nil fast exits so wide lists of identical elements stay budgeted
  if (depth > MAX_LISP_EQUAL_DEPTH || ++state.nodes > MAX_LISP_EQUAL_NODES) {
    throw new LispError(`equal: maximum structural comparison budget (${MAX_LISP_EQUAL_NODES}) exceeded`);
  }
  if (a === b) return true;
  if (isNil(a) && isNil(b)) return true;
  if (isNumeric(a) && isNumeric(b)) {
    const na = asNumber(a, '=');
    const nb = asNumber(b, '=');
    return fuzz !== undefined ? Math.abs(na - nb) <= fuzz : na === nb;
  }
  if (isSymbol(a) && isSymbol(b)) return a.__sym === b.__sym;
  const bothObj = typeof a === 'object' && a !== null && typeof b === 'object' && b !== null;
  if (bothObj) {
    const cached = state.memo.get(a)?.get(b);
    if (cached !== undefined) return cached;
  }
  let res = false;
  if (isDottedPair(a) && isDottedPair(b)) {
    res = lispEqual(a.car, b.car, fuzz, depth + 1, state) && lispEqual(a.cdr, b.cdr, fuzz, depth + 1, state);
  } else if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length === b.length) {
      res = true;
      for (let i = 0; i < a.length; i++) {
        if (!lispEqual(a[i], b[i], fuzz, depth + 1, state)) {
          res = false;
          break;
        }
      }
    }
  }
  if (bothObj) {
    let inner = state.memo.get(a);
    if (!inner) {
      inner = new WeakMap<object, boolean>();
      state.memo.set(a, inner);
    }
    inner.set(b, res);
  }
  return res;
}

const MAX_LISP_FORMAT_DEPTH = 64;
const MAX_LISP_FORMAT_NODES = 10_000;
const MAX_LISP_FORMAT_CHARS = 64_000;
const MAX_LISP_OUTPUT_CHARS = 512_000;
const MAX_LISP_OUTPUT_LINES = 10_000;

function appendLispOutput(ctx: RuntimeCtx, line: string): void {
  if (ctx.output.length >= MAX_LISP_OUTPUT_LINES) {
    throw new LispError(`output exceeds maximum line count (${MAX_LISP_OUTPUT_LINES})`);
  }
  const currentChars = ctx.outputChars ?? ctx.output.reduce((acc: number, s: string) => acc + s.length + 1, 0);
  const cost = line.length + 1; // charge at least 1 char per entry/newline (bounds TERPRI floods too)
  if (currentChars + cost > MAX_LISP_OUTPUT_CHARS) {
    throw new LispError(`output exceeds maximum cumulative size (${MAX_LISP_OUTPUT_CHARS} chars)`);
  }
  ctx.output.push(line);
  ctx.outputChars = currentChars + cost;
}

interface FormatBudget {
  nodes: number;
  chars: number;
  truncated: boolean;
}

function formatLispValueBounded(v: LispValue, readable: boolean, depth: number, budget: FormatBudget): string {
  if (budget.truncated) return '…';
  if (depth > MAX_LISP_FORMAT_DEPTH || ++budget.nodes > MAX_LISP_FORMAT_NODES || budget.chars >= MAX_LISP_FORMAT_CHARS) {
    budget.truncated = true;
    return '…';
  }
  const emit = (s: string): string => {
    const remain = MAX_LISP_FORMAT_CHARS - budget.chars;
    if (s.length > remain) {
      budget.truncated = true;
      budget.chars = MAX_LISP_FORMAT_CHARS;
      return `${s.slice(0, Math.max(0, remain))}…`;
    }
    budget.chars += s.length;
    return s;
  };
  if (v === null || v === undefined || v === false) return emit('nil');
  if (v === true) return emit('T');
  if (typeof v === 'number') return emit(String(v));
  if (isReal(v)) {
    const s = String(v.value);
    return emit(Number.isInteger(v.value) && !s.includes('.') && !s.includes('e') && !s.includes('E') ? `${s}.0` : s);
  }
  if (typeof v === 'string') return emit(readable ? JSON.stringify(v) : v);
  if (isSymbol(v)) return emit(v.__sym);
  if (isSelectionSet(v)) return emit(`<Selection set: ${v.ids.length}>`);
  if (isCatchError(v)) return emit(`#<%catch-all-apply-error% ${v.message}>`);
  if (isCallable(v)) return emit(`<Function ${v.name ?? 'LAMBDA'}>`);
  if (isDottedPair(v)) {
    const parts: string[] = [];
    let cur: LispValue = v;
    while (isDottedPair(cur)) {
      if (budget.truncated) break;
      parts.push(formatLispValueBounded(cur.car, readable, depth + 1, budget));
      cur = cur.cdr;
    }
    if (budget.truncated) {
      return `(${parts.join(' ')} …)`;
    }
    if (isNil(cur)) {
      return `(${parts.join(' ')})`;
    }
    if (Array.isArray(cur)) {
      for (const x of cur) {
        if (budget.truncated) break;
        parts.push(formatLispValueBounded(x, readable, depth + 1, budget));
      }
      return `(${parts.join(' ')})`;
    }
    return `(${parts.join(' ')} . ${formatLispValueBounded(cur, readable, depth + 1, budget)})`;
  }
  if (Array.isArray(v)) {
    if (v.length === 0) return emit('nil');
    const parts: string[] = [];
    for (const x of v) {
      if (budget.truncated) {
        parts.push('…');
        break;
      }
      parts.push(formatLispValueBounded(x, readable, depth + 1, budget));
    }
    return `(${parts.join(' ')})`;
  }
  return emit(String(v));
}

export function formatLispValue(v: LispValue, readable = true): string {
  return formatLispValueBounded(v, readable, 0, { nodes: 0, chars: 0, truncated: false });
}

// ---------- TOKENIZER & PARSER (ZERO eval()) ----------

type Token =
  | { kind: 'lparen' }
  | { kind: 'rparen' }
  | { kind: 'quote' }
  | { kind: 'dot' }
  | { kind: 'num'; value: number; isReal?: boolean }
  | { kind: 'str'; value: string }
  | { kind: 'sym'; name: string };

const NUMBER_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

function tokenizeLisp(code: string, starts?: number[], cursor?: { at: number }): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const n = code.length;
  let tokStart = 0;
  const pushTok = (t: Token): void => {
    tokens.push(t);
    starts?.push(tokStart);
  };

  while (i < n) {
    const ch = code[i];
    tokStart = i;
    if (cursor) cursor.at = i;

    // Whitespace
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      i++;
      continue;
    }

    // Block comment ;| ... |; (supports nesting) or line comment ; ...
    if (ch === ';') {
      if (i + 1 < n && code[i + 1] === '|') {
        i += 2;
        let depth = 1;
        while (i < n && depth > 0) {
          if (code[i] === ';' && i + 1 < n && code[i + 1] === '|') {
            depth++;
            i += 2;
          } else if (code[i] === '|' && i + 1 < n && code[i + 1] === ';') {
            depth--;
            i += 2;
          } else {
            i++;
          }
        }
        if (depth > 0) {
          throw new LispError('Unterminated block comment ;| ... |;');
        }
        continue;
      }
      while (i < n && code[i] !== '\n') {
        i++;
      }
      continue;
    }

    if (ch === '(') {
      pushTok({ kind: 'lparen' });
      i++;
      continue;
    }
    if (ch === ')') {
      pushTok({ kind: 'rparen' });
      i++;
      continue;
    }
    if (ch === "'") {
      pushTok({ kind: 'quote' });
      i++;
      continue;
    }

    // String literal
    if (ch === '"') {
      i++;
      let buf = '';
      let closed = false;
      while (i < n) {
        const c = code[i];
        if (c === '\\' && i + 1 < n) {
          const esc = code[i + 1];
          if (esc === 'n') buf += '\n';
          else if (esc === 't') buf += '\t';
          else if (esc === 'r') buf += '\r';
          else buf += esc;
          i += 2;
          continue;
        }
        if (c === '"') {
          closed = true;
          i++;
          break;
        }
        buf += c;
        i++;
      }
      if (!closed) {
        throw new LispError('Unterminated string literal.');
      }
      pushTok({ kind: 'str', value: buf });
      continue;
    }

    // Atom (number, dot, or symbol)
    let raw = '';
    while (i < n) {
      const c = code[i];
      if (
        c === ' ' ||
        c === '\t' ||
        c === '\r' ||
        c === '\n' ||
        c === '(' ||
        c === ')' ||
        c === "'" ||
        c === '"' ||
        c === ';'
      ) {
        break;
      }
      raw += c;
      i++;
    }

    if (raw === '.') {
      pushTok({ kind: 'dot' });
    } else if (NUMBER_RE.test(raw)) {
      const num = Number(raw);
      if (!Number.isFinite(num)) {
        throw new LispError(`Invalid numeric literal "${raw}".`);
      }
      pushTok({ kind: 'num', value: num, isReal: /[.eE]/.test(raw) });
    } else {
      pushTok({ kind: 'sym', name: raw.toUpperCase() });
    }
  }

  return tokens;
}

/** 1-based line number of a character offset. */
function lineOfOffset(code: string, offset: number): number {
  let line = 1;
  for (let k = 0; k < offset && k < code.length; k++) if (code.charCodeAt(k) === 10) line++;
  return line;
}

function parseLisp(code: string, formLines?: number[]): LispAst[] {
  const starts: number[] = [];
  const cursor = { at: 0 };
  let tokens: Token[];
  try {
    tokens = tokenizeLisp(code, starts, cursor);
  } catch (err) {
    // Tokenizer errors (unterminated string/comment, bad number) point at the token being read.
    throw new LispError(`Line ${lineOfOffset(code, cursor.at)}: ${(err as Error).message}`);
  }
  let pos = 0;

  const parseExpr = (): LispAst => {
    const tok = tokens[pos];
    if (!tok) {
      throw new LispError('Unexpected end of input.');
    }

    if (tok.kind === 'rparen') {
      throw new LispError('Unexpected closing parenthesis ")".');
    }
    if (tok.kind === 'dot') {
      throw new LispError('Unexpected "." outside dotted pair.');
    }

    if (tok.kind === 'quote') {
      pos++;
      if (pos >= tokens.length) {
        throw new LispError('Unexpected end of input after quote.');
      }
      return {
        kind: 'list',
        items: [{ kind: 'sym', name: 'QUOTE' }, parseExpr()],
      };
    }

    if (tok.kind === 'num') {
      pos++;
      return { kind: 'num', value: tok.value, ...(tok.isReal ? { isReal: true } : {}) };
    }
    if (tok.kind === 'str') {
      pos++;
      return { kind: 'str', value: tok.value };
    }
    if (tok.kind === 'sym') {
      pos++;
      if (tok.name === 'NIL') return { kind: 'nil' };
      if (tok.name === 'T') return { kind: 'bool', value: true };
      return { kind: 'sym', name: tok.name };
    }

    // List or dotted pair
    pos++; // consume '('
    const items: LispAst[] = [];
    while (pos < tokens.length && tokens[pos].kind !== 'rparen') {
      if (tokens[pos].kind === 'dot') {
        if (items.length === 0) {
          throw new LispError('Dotted pair cannot start with ".".');
        }
        pos++; // consume '.'
        const tail = parseExpr();
        const close = tokens[pos];
        if (!close || close.kind !== 'rparen') {
          throw new LispError('Expected ")" after dotted pair tail.');
        }
        pos++;
        return { kind: 'dotted', head: items, tail };
      }
      items.push(parseExpr());
    }

    if (pos >= tokens.length) {
      throw new LispError('Unclosed parenthesis "(".');
    }
    pos++; // consume ')'
    if (items.length === 0) {
      return { kind: 'nil' };
    }
    return { kind: 'list', items };
  };

  const exprs: LispAst[] = [];
  while (pos < tokens.length) {
    const formStart = pos;
    try {
      exprs.push(parseExpr());
    } catch (err) {
      const at = starts[Math.min(formStart, starts.length - 1)] ?? 0;
      const msg = err instanceof Error ? err.message : String(err);
      throw new LispError(/^Line \d+:/.test(msg) ? msg : `Line ${lineOfOffset(code, at)}: ${msg}`);
    }
    formLines?.push(lineOfOffset(code, starts[formStart] ?? 0));
  }
  return exprs;
}

// ---------- ENVIRONMENT ----------

function lookupEnv(env: EnvFrame, name: string): LispValue | undefined {
  let cur: EnvFrame | null = env;
  while (cur) {
    if (cur.bindings.has(name)) {
      return cur.bindings.get(name);
    }
    cur = cur.parent;
  }
  return undefined;
}

function setEnv(env: EnvFrame, name: string, value: LispValue, globalEnv: EnvFrame): void {
  let cur: EnvFrame | null = env;
  while (cur) {
    if (cur.bindings.has(name)) {
      cur.bindings.set(name, value);
      return;
    }
    cur = cur.parent;
  }
  globalEnv.bindings.set(name, value);
}

// ---------- QUOTE EVALUATION ----------

function evalQuoted(ast: LispAst): LispValue {
  switch (ast.kind) {
    case 'nil':
      return null;
    case 'bool':
      return true;
    case 'num':
      return ast.isReal ? makeReal(ast.value) : ast.value;
    case 'str':
      return ast.value;
    case 'sym':
      return { __sym: ast.name };
    case 'list':
      return ast.items.map(evalQuoted);
    case 'dotted': {
      let tail = evalQuoted(ast.tail);
      for (let i = ast.head.length - 1; i >= 0; i--) {
        tail = lispCons(evalQuoted(ast.head[i]), tail);
      }
      return tail;
    }
  }
}

// ---------- CAD COMMAND & DATABASE HELPERS ----------

function restoreScriptFixedEntityGeometry(prev: CadEntity, next: CadEntity): CadEntity {
  if (prev.type !== next.type) return prev;
  return {
    ...prev,
    layer: next.layer,
    color: next.color,
    linetype: next.linetype,
    lineweight: next.lineweight,
    ltscale: next.ltscale,
    visible: next.visible,
    transparency: next.transparency,
    annotative: next.annotative,
    url: next.url,
    groupId: next.groupId,
  };
}

function syncScriptTableFormulas(doc: CadDocument): CadDocument {
  const evalOpts = doc.dimStyle?.decimalSeparator ? { decimalSeparator: doc.dimStyle.decimalSeparator } : undefined;
  const syncList = (list: CadEntity[]): { list: CadEntity[]; changed: boolean } => {
    let changed = false;
    const next = list.map((e) => {
      if (e.type !== 'table') return e;
      const hasFormula =
        (e.formulas && Object.keys(e.formulas).length > 0) ||
        e.cells.some((row) => row.some((cell) => cell.trim().startsWith('=')));
      if (!hasFormula) return e;
      const evaled = evaluateTableFormulas(e, evalOpts);
      if (evaled !== e) changed = true;
      return evaled;
    });
    return { list: changed ? next : list, changed };
  };

  const modelRes = syncList(doc.entities);
  let layoutsChanged = false;
  const nextLayouts = doc.layouts.map((l) => {
    if (!l.paperEntities?.length) return l;
    const res = syncList(l.paperEntities);
    if (!res.changed) return l;
    layoutsChanged = true;
    return { ...l, paperEntities: res.list };
  });
  let blocksChanged = false;
  let nextBlocks = doc.blocks;
  for (const [k, blk] of Object.entries(doc.blocks)) {
    const res = syncList(blk.entities);
    if (res.changed) {
      if (!blocksChanged) nextBlocks = { ...doc.blocks };
      blocksChanged = true;
      nextBlocks[k] = { ...blk, entities: res.list };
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

/**
 * Enforce active 2D parametric `fix` constraints, re-solve geometric/dimensional constraints,
 * and sync associative dimensions, hatches & table formulas inside scripting mutations so
 * live canvas state and scripted SAVE/DXFOUT/DWGOUT snapshots NEVER diverge!
 */
export function finalizeScriptDocMutation(prevDoc: CadDocument, rawNextDoc: CadDocument): CadDocument {
  if (rawNextDoc === prevDoc) return prevDoc;
  let nextDoc = rawNextDoc;
  const isUnitSwitch = prevDoc.settings.units !== nextDoc.settings.units;
  const isTraceActive = Boolean(nextDoc.activeTraceId);
  const prevFixIds = new Set(
    (prevDoc.constraints ?? []).filter((c) => c.kind === 'fix').flatMap((c) => c.entityIds),
  );
  const nextFixIds = new Set(
    (nextDoc.constraints ?? []).filter((c) => c.kind === 'fix').flatMap((c) => c.entityIds),
  );
  if (!isTraceActive && !isUnitSwitch && prevFixIds.size > 0 && nextFixIds.size > 0) {
    const prevById = new Map(prevDoc.entities.map((e) => [e.id, e]));
    let fixed = false;
    const pinnedEntities = nextDoc.entities.map((e) => {
      if (!prevFixIds.has(e.id) || !nextFixIds.has(e.id)) return e;
      const prevE = prevById.get(e.id);
      if (!prevE || prevE === e) return e;
      const restored = restoreScriptFixedEntityGeometry(prevE, e);
      if (JSON.stringify(restored) !== JSON.stringify(e)) {
        fixed = true;
        return restored;
      }
      return e;
    });
    if (fixed) nextDoc = { ...nextDoc, entities: pinnedEntities };
  }
  if (!isTraceActive && nextDoc.entities !== prevDoc.entities && (nextDoc.constraints?.length ?? 0) > 0) {
    nextDoc = pruneStalePolylineTopologyConstraints(prevDoc, nextDoc, (a, b, inc) =>
      resolveCoincidentPointIndices(a, b, undefined, undefined, undefined, inc),
    );
    nextDoc = pruneOrphanedConstraints(nextDoc);
  }
  if (!isTraceActive && !isUnitSwitch && hasCollapsedConstrainedEntity(prevDoc, nextDoc, true)) {
    return prevDoc;
  }
  if (!isTraceActive && (nextDoc.constraints?.length ?? 0) > 0) {
    const solveScope = computeSolveScope(prevDoc, nextDoc);
    if (solveScope.fullSolve || solveScope.priorityEntityIds || solveScope.scopeEntityIds) {
      const solved = solveConstraintsSafe(
        nextDoc,
        solveScope.priorityEntityIds || solveScope.scopeEntityIds ? solveScope : undefined,
      );
      if (solved.rolledBack) {
        if (!isUnitSwitch && (solved.collapsedDuringSolve || hasCollapsedConstrainedEntity(prevDoc, nextDoc, false))) {
          return prevDoc;
        }
        if (!isUnitSwitch) {
          const resolved = resolveGeometryEditRollback(prevDoc, nextDoc, solveScope.priorityEntityIds);
          if (resolved.reject) return prevDoc;
          nextDoc = resolved.doc;
        } else {
          nextDoc = solved.doc;
        }
      } else {
        if (!isUnitSwitch && hasCollapsedConstrainedEntity(nextDoc, solved.doc, true)) {
          return prevDoc;
        }
        nextDoc = solved.doc;
      }
    }
  }
  if (!isTraceActive) {
    nextDoc = repairDimensionVertexRefs(prevDoc, nextDoc);
    nextDoc = syncAssociativeHatches(syncAssociativeDimensions(nextDoc), prevDoc);
    nextDoc = syncScriptTableFormulas(nextDoc);
  }
  return nextDoc;
}

function isSameDocContent(a: CadDocument, b: CadDocument): boolean {
  return (
    a === b ||
    (a.entities === b.entities &&
      a.layers === b.layers &&
      a.blocks === b.blocks &&
      a.traces === b.traces &&
      a.layouts === b.layouts &&
      a.constraints === b.constraints &&
      a.settings === b.settings &&
      a.dimStyle === b.dimStyle &&
      a.currentLayer === b.currentLayer)
  );
}

const SCRIPT_MAX_UNDO_HISTORY = 80;
const SCRIPT_MAX_OPEN_GROUP_HISTORY = 10000;

function shiftAndPruneScriptIndices(arr: number[], droppedFromFront: number, maxLen: number): void {
  const next: number[] = [];
  for (const idx of arr) {
    const shifted = idx - droppedFromFront;
    if (shifted >= 0 && shifted <= maxLen) next.push(shifted);
  }
  arr.length = 0;
  arr.push(...next);
}

function capScriptUndoStack(ctx: RuntimeCtx): void {
  if (ctx.undoControl === 'NONE') {
    ctx.undoStack.length = 0;
    ctx.undoGroupStarts.length = 0;
    ctx.undoMarks.length = 0;
    return;
  }
  if (ctx.undoGroupStarts.length > 0) {
    // Keep all pre-group history (0..groupStart) intact! Only trim intermediate snapshots strictly inside the open group.
    const outerStart = ctx.undoGroupStarts[0];
    const maxLen = Math.max(SCRIPT_MAX_OPEN_GROUP_HISTORY, outerStart + 2);
    if (ctx.undoStack.length > maxLen) {
      const excess = ctx.undoStack.length - maxLen;
      const trimStart = outerStart + 1;
      const maxTrim = Math.max(0, ctx.undoStack.length - trimStart - 1);
      const dropped = Math.min(excess, maxTrim);
      if (dropped > 0) {
        ctx.undoStack.splice(trimStart, dropped);
        for (let i = 1; i < ctx.undoGroupStarts.length; i++) {
          if (ctx.undoGroupStarts[i] > outerStart) {
            ctx.undoGroupStarts[i] = Math.max(trimStart, ctx.undoGroupStarts[i] - dropped);
          }
        }
        const nextMarks: number[] = [];
        for (const m of ctx.undoMarks) {
          if (m <= outerStart) nextMarks.push(m);
          else if (m >= trimStart + dropped) nextMarks.push(m - dropped);
        }
        ctx.undoMarks.length = 0;
        ctx.undoMarks.push(...nextMarks);
      }
    }
    return;
  }
  const maxLen = ctx.undoControl === 'ONE' ? 1 : SCRIPT_MAX_UNDO_HISTORY;
  if (ctx.undoStack.length > maxLen) {
    const dropped = ctx.undoStack.length - maxLen;
    ctx.undoStack.splice(0, dropped);
    shiftAndPruneScriptIndices(ctx.undoGroupStarts, dropped, ctx.undoStack.length);
    shiftAndPruneScriptIndices(ctx.undoMarks, dropped, ctx.undoStack.length);
  }
}

function pushScriptUndoEntry(ctx: RuntimeCtx, prev: CadDocument, clearRedo = true): void {
  ctx.didPushHistory = true;
  if (ctx.undoControl === 'NONE') {
    ctx.undoGroupStarts.length = 0;
    ctx.undoMarks.length = 0;
    if (clearRedo) ctx.redoStack.length = 0;
    return;
  }
  ctx.undoStack.push(prev);
  capScriptUndoStack(ctx);
  if (clearRedo) ctx.redoStack.length = 0;
}

function applyProtectedDocMutation(ctx: RuntimeCtx, nextDoc: CadDocument, pushUndo = true): boolean {
  const prev = ctx.doc;
  if (nextDoc === prev) return false;
  const traceRes = routeAndProtectActiveTrace(prev, nextDoc);
  if (traceRes.blockedBaseEdit) {
    appendLispOutput(ctx, 'TRACE mode active: base drawing is protected (read-only). Exit Trace to edit base geometry.');
    return false;
  }
  const finalDoc = finalizeScriptDocMutation(prev, traceRes.doc);
  if (finalDoc === prev && traceRes.doc !== prev) {
    ctx.output.push(
      hasCollapsedConstrainedEntity(prev, traceRes.doc, false)
        ? 'Edit rejected: constrained geometry cannot collapse to zero length or radius.'
        : 'Edit rejected: constrained geometry could not be satisfied.',
    );
    return false;
  }
  if (pushUndo) {
    pushScriptUndoEntry(ctx, prev);
    ctx.mutationSeq++;
  }
  ctx.doc = finalDoc;
  return true;
}

function applyUndoOrRedoStep(ctx: RuntimeCtx, dir: 'undo' | 'redo'): boolean {
  const stack = dir === 'undo' ? ctx.undoStack : ctx.redoStack;
  if (stack.length === 0) {
    // When real host history is supplied, an empty stack is a clean no-op (never defer a stale undo to run after later script edits!).
    if (ctx.hostHistoryProvided) {
      appendLispOutput(ctx, dir === 'undo' ? 'Nothing to undo.' : 'Nothing to redo.');
      return false;
    }
    ctx.requestedActions.push(dir);
    ctx.requestedHostActions.push({ action: dir, doc: ctx.doc, seq: ctx.mutationSeq });
    return false;
  }
  const target = stack[stack.length - 1];
  if (ctx.doc.activeTraceId) {
    const altersBaseOrExitsTrace =
      target.entities !== ctx.doc.entities ||
      !layersStructurallyEqual(target.layers, ctx.doc.layers) ||
      target.blocks !== ctx.doc.blocks ||
      !(target.traces?.some((t) => t.id === ctx.doc.activeTraceId));
    if (altersBaseOrExitsTrace) {
      appendLispOutput(ctx, `TRACE mode active: base drawing is protected (read-only). Exit Trace to ${dir} base-model edits.`);
      return false;
    }
  }
  stack.pop();
  if (dir === 'undo') {
    ctx.redoStack.push(ctx.doc);
    if (ctx.redoStack.length > SCRIPT_MAX_UNDO_HISTORY) {
      ctx.redoStack.splice(0, ctx.redoStack.length - SCRIPT_MAX_UNDO_HISTORY);
    }
    shiftAndPruneScriptIndices(ctx.undoGroupStarts, 0, ctx.undoStack.length);
    shiftAndPruneScriptIndices(ctx.undoMarks, 0, ctx.undoStack.length);
  } else {
    pushScriptUndoEntry(ctx, ctx.doc, false);
  }
  const preserveView =
    Boolean(ctx.doc.activeTraceId) ||
    (layersStructurallyEqual(target.layers, ctx.doc.layers) &&
      (target.entities !== ctx.doc.entities ||
        target.traces !== ctx.doc.traces ||
        target.blocks !== ctx.doc.blocks ||
        target.layouts !== ctx.doc.layouts ||
        target.constraints !== ctx.doc.constraints));
  const candidateDoc: CadDocument = {
    ...target,
    layers: preserveView ? preserveViewLayerFlags(target.layers, ctx.doc.layers) : target.layers,
    activeTraceId: ctx.doc.activeTraceId ?? null,
    camera: ctx.doc.camera,
    settings: ctx.doc.settings,
    activeSpace:
      ctx.doc.activeSpace === 'model' || target.layouts.some((l) => l.id === ctx.doc.activeSpace)
        ? ctx.doc.activeSpace
        : 'model',
    tiledVports: ctx.doc.tiledVports,
  };
  ctx.doc = isSameDocContent(candidateDoc, ctx.initialDoc) ? ctx.initialDoc : candidateDoc;
  ctx.mutationSeq++;
  if (ctx.hostHistoryProvided && (dir === 'redo' || ctx.undoStack.length < ctx.initialHostUndoLen)) {
    ctx.hostHistoryMutated = true;
  }
  return true;
}

function applyCmdResult(result: CommandActionResult, ctx: RuntimeCtx, sourceCmdName?: string): boolean {
  // A dialog opened in the middle of a command (HATCH S, BLOCK after its objects): LISP cannot answer it either.
  if (result.openDialog) throw new LispError(scriptDialogStopText((sourceCmdName ?? '').replace(/_PICK$/, '') || 'This command', result.openDialog));
  let res = result;
  if (res.exportAction === 'oops') {
    // The host's OOPS cannot see what this run erased: restore it here, or say why there is nothing to restore.
    const { exportAction: _oops, ...rest } = res;
    const buffer = ctx.eraseBuffer;
    if (!buffer) {
      appendLispOutput(ctx, SCRIPT_OOPS_NOTHING);
      res = rest;
    } else {
      const restored = restoreScriptErased(ctx.doc, buffer);
      ctx.eraseBuffer = null;
      res = { ...rest, docPatch: () => restored.doc, pushUndo: true };
    }
  }
  let rejected = false;
  if (res.undoRedo === 'undo') {
    applyUndoOrRedoStep(ctx, 'undo');
  } else if (res.undoRedo === 'redo') {
    applyUndoOrRedoStep(ctx, 'redo');
  } else if (res.docPatch) {
    const prev = ctx.doc;
    const next = res.docPatch(prev);
    if (next !== prev) {
      const applied = applyProtectedDocMutation(ctx, next, res.pushUndo !== false);
      if (!applied) rejected = true;
    }
  }
  if (!rejected) ctx.eraseBuffer = nextScriptEraseBuffer(ctx.eraseBuffer ?? null, res);
  if (!rejected && res.selection) {
    if (res.selection.size > 0) ctx.prevSelection = new Set(res.selection);
    ctx.selection = res.selection;
  }
  if (res.nextState === null && sourceCmdName !== 'SELECTALL') {
    ctx.selection = new Set();
  }
  if (!rejected && res.outcome?.tone === 'warn' && res.outcome.summary) {
    appendLispOutput(ctx, res.outcome.summary);
  }
  if (res.exportAction) {
    ctx.requestedActions.push(res.exportAction);
    ctx.requestedHostActions.push({ action: res.exportAction, doc: ctx.doc, seq: ctx.mutationSeq });
  }
  return rejected;
}

function advanceActiveCmd(ctx: RuntimeCtx, res: CommandActionResult, rejected: boolean): void {
  if (!rejected || res.nextState === null) {
    ctx.activeCmd = syncCommandStateWithDoc(res.nextState, ctx.doc);
  } else if (ctx.activeCmd?.pointModifier) {
    ctx.activeCmd = clearCommandPointModifier(ctx.activeCmd);
  }
}

function flushActiveCommand(ctx: RuntimeCtx): void {
  if (ctx.activeCmd !== null) {
    const cmdName = ctx.activeCmd.name;
    const res = handleCommandInput(ctx.activeCmd, '', ctx.doc, null, 5, ctx.prevSelection);
    const rejected = applyCmdResult(res, ctx, cmdName);
    advanceActiveCmd(ctx, res, rejected);
  }
}

const PAPER_SPACE_SAFE_LISP_COMMANDS = new Set([
  'PLOT', 'PUBLISH', 'LAYOUT', 'MVIEW', 'PSPACE', 'MSPACE', 'PAGESETUP',
  'DWGOUT', 'DXFOUT', 'SVGOUT', 'SAVE', 'HELP', 'TEXTSCR', 'GRAPHSCR', 'UNITS', 'LAYER', '-LAYER', 'PROPERTIES', 'CAL',
  'UNDO', 'REDO', 'ZE', 'ZA', 'ZW', 'ZOOM', 'PAN', 'ISOPLANE',
  'ORTHO', 'GRID', 'SNAP', 'POLAR', 'OSNAP', 'OTRACK', 'DYNMODE', 'LWT',
  'LIST', 'COUNT', 'DIST', 'ID', 'AREA', 'VIEW', 'REGEN', 'REDRAW',
  'DIMSTYLE', 'STYLE', 'LAYERSTATE', 'PLOTSTYLE', 'CTB', 'ALIASEDIT', 'CUI',
  'COMPARE', 'DWGCOMPARE', 'DATAEXTRACTION', 'DX',
]);

function assertPaperSpaceSafeLispCommand(cmdName: string, doc: CadDocument): void {
  if (doc.activeSpace !== 'model' && !PAPER_SPACE_SAFE_LISP_COMMANDS.has(cmdName)) {
    const layoutName = doc.layouts.find((l) => l.id === doc.activeSpace)?.name ?? 'Paper Space';
    throw new LispError(
      `Paper Space is active ("${layoutName}"): (command "${cmdName}") targets Model Space geometry. Switch to Model Space (MSPACE) first.`,
    );
  }
}

const LISP_TOGGLE_ARG_RE = /^(ON|OFF|1|0|T|F|TOGGLE)$/i;

function runLispCommand(args: LispValue[], ctx: RuntimeCtx): LispValue {
  for (let ai = 0; ai < args.length; ai++) {
    const arg = args[ai];
    if (ctx.activeCmd === null) {
      if (isNil(arg)) continue;
      if (typeof arg !== 'string') {
        throw new LispError(`command: expected command name string, got ${formatLispValue(arg)}`);
      }
      const trimmed = arg.trim();
      if (!trimmed) continue;

      const upper = trimmed.toUpperCase();
      // Check user-defined c: command first
      const cName = upper.startsWith('C:') ? upper : `C:${upper}`;
      const userCmd = lookupEnv(ctx.globalEnv, cName);
      if (userCmd && isCallable(userCmd)) {
        invokeCallable(userCmd, [], ctx);
        continue;
      }

      let resolvedCmd = dashCommandName(upper) ?? resolveCommandName(trimmed);
      if (!resolvedCmd) {
        throw new LispError(`command: unknown command "${trimmed}".`);
      }
      // (command "ARRAYRECT" …) cannot fill in the Array panel either: it answers the -ARRAY prompts (array-fra-script-01).
      const arrayPreset = resolvedCmd === 'ARRAY' ? scriptArrayPreset(trimmed) : undefined;
      if (resolvedCmd === 'ARRAY') resolvedCmd = ARRAY_CLI_CMD;
      assertPaperSpaceSafeLispCommand(resolvedCmd, ctx.doc);

      // Handle AutoCAD UNDO sub-options (BE/Begin, E/End, G/Group, M/Mark, B/Back, C/Control, A/Auto, integer N)
      // without popping unrelated user history or misparsing options as BEDIT/ERASE/MOVE/BLOCK!
      const rawBase = upper.replace(/^[_.]*/, '');
      if (resolvedCmd === 'UNDO') {
        if (rawBase === 'U') {
          applyUndoOrRedoStep(ctx, 'undo');
          continue;
        }
        if (ai + 1 < args.length) {
          const nextOpt = args[ai + 1];
          if (isNumeric(nextOpt) || (typeof nextOpt === 'string' && /^[+-]?\d+$/.test(nextOpt.trim()))) {
            const rawCount = isNumeric(nextOpt) ? asNumber(nextOpt, 'UNDO') : Number((nextOpt as string).trim());
            const count = Math.trunc(rawCount);
            ai++;
            if (!Number.isSafeInteger(rawCount) || !Number.isSafeInteger(count) || count <= 0) {
              throw new LispError(`UNDO: expected positive integer step count, got ${formatLispValue(nextOpt)}.`);
            }
            for (let k = 0; k < count; k++) {
              if (!applyUndoOrRedoStep(ctx, 'undo')) break;
            }
            continue;
          }
          if (typeof nextOpt === 'string') {
            const sub = nextOpt.trim().toUpperCase().replace(/^[_.]*/, '');
            if (sub === '') {
              ai++;
              applyUndoOrRedoStep(ctx, 'undo');
              continue;
            }
            if (sub === 'BE' || sub === 'BEGIN' || sub === 'G' || sub === 'GROUP') {
              ai++;
              if (ctx.undoControl === 'NONE') {
                appendLispOutput(ctx, 'UNDO Group is disabled while UNDO Control is NONE.');
                continue;
              }
              ctx.undoGroupStarts.push(ctx.undoStack.length);
              ctx.undoMetaMutated = true;
              if (ctx.hostHistoryProvided) ctx.hostHistoryMutated = true;
              continue;
            }
            if (sub === 'E' || sub === 'END') {
              ai++;
              const startLen = ctx.undoGroupStarts.pop();
              ctx.undoMetaMutated = true;
              if (startLen !== undefined && ctx.undoStack.length > startLen + 1) {
                ctx.undoStack.splice(startLen + 1);
                shiftAndPruneScriptIndices(ctx.undoGroupStarts, 0, ctx.undoStack.length);
                shiftAndPruneScriptIndices(ctx.undoMarks, 0, ctx.undoStack.length);
              }
              capScriptUndoStack(ctx);
              if (ctx.hostHistoryProvided) ctx.hostHistoryMutated = true;
              continue;
            }
            if (sub === 'M' || sub === 'MARK') {
              ai++;
              if (ctx.undoControl === 'NONE') {
                appendLispOutput(ctx, 'UNDO Mark is disabled while UNDO Control is NONE.');
                continue;
              }
              ctx.undoMarks.push(ctx.undoStack.length);
              ctx.undoMetaMutated = true;
              if (ctx.hostHistoryProvided) ctx.hostHistoryMutated = true;
              continue;
            }
            if (sub === 'B' || sub === 'BACK') {
              ai++;
              const targetLen = ctx.undoMarks.length > 0 ? ctx.undoMarks.pop()! : 0;
              ctx.undoMetaMutated = true;
              if (ctx.hostHistoryProvided) ctx.hostHistoryMutated = true;
              while (ctx.undoStack.length > targetLen) {
                if (!applyUndoOrRedoStep(ctx, 'undo')) break;
              }
              continue;
            }
            if (sub === 'C' || sub === 'CONTROL') {
              ai++;
              let modeTok = 'ALL';
              if (ai + 1 < args.length && typeof args[ai + 1] === 'string') {
                const sub2 = (args[ai + 1] as string).trim().toUpperCase().replace(/^[_.]*/, '');
                if (sub2 === 'ALL' || sub2 === 'NONE' || sub2 === 'ONE') {
                  modeTok = sub2;
                  ai++;
                }
              }
              ctx.undoControl = modeTok as UndoControlMode;
              ctx.undoMetaMutated = true;
              if (modeTok === 'NONE') {
                ctx.undoStack.length = 0;
                ctx.redoStack.length = 0;
                ctx.undoGroupStarts.length = 0;
                ctx.undoMarks.length = 0;
              } else if (modeTok === 'ONE' && ctx.undoStack.length > 1) {
                const dropped = ctx.undoStack.length - 1;
                ctx.undoStack.splice(0, dropped);
                shiftAndPruneScriptIndices(ctx.undoGroupStarts, dropped, ctx.undoStack.length);
                shiftAndPruneScriptIndices(ctx.undoMarks, dropped, ctx.undoStack.length);
              }
              if (ctx.hostHistoryProvided) ctx.hostHistoryMutated = true;
              continue;
            }
            if (sub === 'A' || sub === 'AUTO') {
              ai++;
              let autoOn = true;
              if (ai + 1 < args.length && typeof args[ai + 1] === 'string') {
                const sub2 = (args[ai + 1] as string).trim().toUpperCase().replace(/^[_.]*/, '');
                if (sub2 === 'ON' || sub2 === 'OFF') {
                  autoOn = sub2 === 'ON';
                  ai++;
                }
              }
              ctx.undoAuto = autoOn;
              ctx.undoMetaMutated = true;
              continue;
            }
            // Reject `"U"` as an UNDO sub-option (never run two consecutive undos for `(command "UNDO" "U")`)!
            if (sub !== 'U' && sub !== 'UNDO' && resolveCommandName(nextOpt)) {
              applyUndoOrRedoStep(ctx, 'undo');
              continue;
            }
            throw new LispError(`UNDO: unrecognized option "${nextOpt}".`);
          }
          throw new LispError(`UNDO: invalid option ${formatLispValue(nextOpt)}.`);
        }
        applyUndoOrRedoStep(ctx, 'undo');
        continue;
      }

      if (DRAFTING_TOGGLE_COMMANDS.has(resolvedCmd)) {
        let toggleArg: string | undefined;
        const inlineParts = trimmed.split(/\s+/);
        if (inlineParts.length >= 2 && LISP_TOGGLE_ARG_RE.test(inlineParts[1])) {
          toggleArg = inlineParts[1];
        } else if (ai + 1 < args.length) {
          const nxt = args[ai + 1];
          const nxtStr =
            typeof nxt === 'string'
              ? nxt.trim()
              : isNumeric(nxt)
                ? String(asNumber(nxt, 'command'))
                : '';
          if (nxtStr && LISP_TOGGLE_ARG_RE.test(nxtStr)) {
            toggleArg = nxtStr;
            ai++;
          }
        }
        const res = applyDraftingToggle(resolvedCmd, toggleArg, ctx.doc);
        applyCmdResult(res, ctx, resolvedCmd);
        ctx.activeCmd = res.nextState;
        continue;
      }
      const startName = resolvedCmd;
      const begin = (sel: ReadonlySet<string>) =>
        startName === ARRAY_CLI_CMD ? startArrayPrompts(ctx.doc, sel, arrayPreset) : startCommand(startName, ctx.doc, sel, { fromScript: true });
      let res = begin(ctx.selection);
      // Objects selected before the run act as PICKFIRST and skip "Select objects:". When the code passes its
      // own selection right after the command name (`(command "MOVE" ss "" p1 p2)`), ask for it instead.
      if (ctx.selection.size > 0 && OBJECTS_FIRST_COMMANDS.has(resolvedCmd) && res.nextState?.mode !== 'SELECT' && ai + 1 < args.length) {
        const nxt = args[ai + 1];
        if (isSelectionSet(nxt) || (typeof nxt === 'string' && ctx.doc.entities.some((e) => e.id === nxt))) {
          res = begin(new Set<string>());
        }
      }
      // A dialog cannot be answered from LISP: stop, so the next arguments never run as commands.
      if (res.openDialog) throw new LispError(scriptDialogStopText(trimmed, res.openDialog));
      if (res.nextState === null && isDashWord(trimmed) && ai + 1 < args.length) {
        const rest = args.slice(ai + 1).map((a) => (typeof a === 'string' ? a : formatLispValue(a, false))).join(' ').trim();
        if (rest) throw new LispError(scriptDashNoOptionsText(trimmed, rest));
      }
      const unknown = res.logs?.some((l) => l.startsWith('Unknown command'));
      applyCmdResult(res, ctx, resolvedCmd);
      ctx.activeCmd = res.nextState;
      if (unknown) {
        throw new LispError(`command: unknown command "${trimmed}".`);
      }
      continue;
    }

    // Native Selection Set (`__ss`) and Entity Name (`ename`) support inside `(command "ERASE" ss "")`, `(command "MOVE" (entlast) "" pt1 pt2)`, etc.!
    // Window / Crossing corner steps take points (corners), not objects.
    const isCornerStep = ctx.activeCmd.mode === 'SELECT_W' || ctx.activeCmd.mode === 'SELECT_C';
    const isSelectTargetStep =
      !isCornerStep &&
      (ctx.activeCmd.mode === 'SELECT' ||
        ctx.activeCmd.name === 'ERASE' ||
        ctx.activeCmd.name === 'EXPLODE' ||
        isObjectPickStep(ctx.activeCmd));
    if (isSelectTargetStep) {
      const entityIdSet = new Set(ctx.doc.entities.map((e) => e.id));
      let pickedIds: string[] | null = null;
      let explicitPickPt: Point2D | null = null;
      if (isSelectionSet(arg)) {
        pickedIds = arg.ids.filter((id) => entityIdSet.has(id));
      } else if (typeof arg === 'string' && entityIdSet.has(arg)) {
        pickedIds = [arg];
      } else if (
        Array.isArray(arg) &&
        arg.length >= 2 &&
        typeof arg[0] === 'string' &&
        entityIdSet.has(arg[0]) &&
        Array.isArray(arg[1]) &&
        arg[1].length >= 2 &&
        isNumeric(arg[1][0]) &&
        isNumeric(arg[1][1])
      ) {
        // Support AutoLISP `(entsel)` / `(list ename pt)` entity-pick pairs!
        pickedIds = [arg[0]];
        explicitPickPt = { x: asNumber(arg[1][0], 'command'), y: asNumber(arg[1][1], 'command') };
      }
      if (pickedIds !== null) {
        const unlockedIds = pickedIds.filter((id) => {
          const ent = ctx.doc.entities.find((e) => e.id === id);
          return ent ? !isEntityLocked(ent, ctx.doc) : false;
        });
        // Picks on locked layers are left out with the app's words (laast-lag-besked-01), never silently.
        const lockedPicks = splitLocked(ctx.doc, new Set(pickedIds));
        if (lockedPicks.locked.length > 0) {
          appendLispOutput(ctx, unlockedIds.length === 0
            ? lockedRefusalLine(ctx.activeCmd.name, lockedPicks)
            : lockedSkippedLine(ctx.activeCmd.name, lockedPicks.locked.length));
        }
        if (ctx.activeCmd.mode === 'SELECT' || ctx.activeCmd.name === 'ERASE' || ctx.activeCmd.name === 'EXPLODE') {
          const merged = new Set([...(ctx.activeCmd.entityIds ?? []), ...unlockedIds]);
          const nextArr = Array.from(merged);
          ctx.activeCmd = {
            ...ctx.activeCmd,
            mode: 'SELECT',
            entityIds: nextArr,
          };
          if (merged.size > 0) ctx.prevSelection = new Set(merged);
          ctx.selection = merged;
          continue;
        }
        // Single-object pick commands (OFFSET, FILLET, BREAK, TRIM, etc.): pick via an actual point ON the entity's curve!
        const firstEnt = unlockedIds.length > 0 ? ctx.doc.entities.find((e) => e.id === unlockedIds[0]) : undefined;
        if (firstEnt) {
          // For OFFSET object selection (empty entityIds), bind directly to the exact requested ename (never misses hollow shapes or overlapping geometry!)
          if (ctx.activeCmd.name === 'OFFSET' && (!ctx.activeCmd.entityIds || ctx.activeCmd.entityIds.length === 0)) {
            const distance = ctx.activeCmd.numbers?.[0] ?? ctx.doc.settings.offsetDist ?? defaultOffsetDistance(ctx.doc.settings.units);
            ctx.activeCmd = {
              ...ctx.activeCmd,
              step: 1,
              entityIds: [firstEnt.id],
              prompt: `OFFSET (Dist=${distance}) Click side to offset:`,
              options: [],
            };
            continue;
          }
          const pointOnEntityCurve = (e: CadEntity): Point2D | null => {
            switch (e.type) {
              case 'line':
                return { x: (e.p1.x + e.p2.x) * 0.5, y: (e.p1.y + e.p2.y) * 0.5 };
              case 'circle':
                return { x: e.center.x + e.radius, y: e.center.y };
              case 'arc':
                return arcMidpoint(e);
              case 'ellipse': {
                const t =
                  e.startAngle !== undefined && e.endAngle !== undefined
                    ? e.startAngle + (normalizeAngle(e.endAngle - e.startAngle) || Math.PI * 2) * 0.5
                    : 0;
                return pointOnEllipse(e, t);
              }
              case 'polyline':
                return e.vertices.length >= 2
                  ? { x: (e.vertices[0].x + e.vertices[1].x) * 0.5, y: (e.vertices[0].y + e.vertices[1].y) * 0.5 }
                  : e.vertices[0] ?? null;
              case 'spline': {
                const pts = sampleSplineEntity(e, 6);
                return pts.length > 0 ? pts[Math.floor(pts.length / 2)] : null;
              }
              case 'xline':
              case 'ray':
                return e.origin;
              default: {
                const bb = entityBBox(e, ctx.doc);
                return isBBoxValid(bb) ? bboxCenter(bb) : null;
              }
            }
          };
          const pickPt =
            explicitPickPt && entityDistanceToPoint(firstEnt, explicitPickPt, ctx.doc) <= 10
              ? explicitPickPt
              : pointOnEntityCurve(firstEnt);
          if (pickPt) {
            const activeName = ctx.activeCmd.name;
            const res = handleCommandPoint(ctx.activeCmd, pickPt, ctx.doc, 10);
            const rejected = applyCmdResult(res, ctx, activeName);
            advanceActiveCmd(ctx, res, rejected);
            continue;
          }
        }
      }
    }

    // AutoCAD 4-argument `(command "TEXT" pt height rotDeg "text")` support (handles both numeric & numeric string args like "5" "0"!)
    const parseArgNum = (v: LispValue): number | null => {
      if (isNumeric(v)) return asNumber(v, 'command');
      if (typeof v === 'string' && /^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(v.trim())) {
        const n = parseFloat(v.trim());
        return Number.isFinite(n) ? n : null;
      }
      return null;
    };
    // TEXT asks for the height after the point (tekst-i-drejet-ucs-01): a lone last argument there is the text, as
    // before, and a quoted word is always the text.
    if (ctx.activeCmd.name === 'TEXT' && ctx.activeCmd.step === TEXT_HEIGHT_STEP && ai + 1 >= args.length && (typeof arg === 'string' || isNumeric(arg))) {
      const textArg = typeof arg === 'string' ? arg : String(asNumber(arg, 'command'));
      const res = handleCommandInput({ ...ctx.activeCmd, step: 1, mode: undefined }, textArg, ctx.doc, null, 5, ctx.prevSelection);
      const rejected = applyCmdResult(res, ctx, 'TEXT');
      advanceActiveCmd(ctx, res, rejected);
      continue;
    }
    if (ctx.activeCmd.name === 'TEXT' && (ctx.activeCmd.step === 1 || ctx.activeCmd.step === TEXT_HEIGHT_STEP) && ai + 2 < args.length) {
      const hVal = parseArgNum(arg);
      // The rotation is degrees as on the command line, also as text: "45-1/2" is 44.5 (vinkel-broek-og-valg-01).
      const rotArg = args[ai + 1];
      const rotText = typeof rotArg === 'string' && /^[+-]?[\d.(]/.test(rotArg.trim()) ? readTypedAngle(rotArg, ctx.doc.settings?.units ?? null) : null;
      const rotVal = rotText ? rotText.value : parseArgNum(rotArg);
      if (hVal !== null && hVal > 0 && rotVal !== null && typeof args[ai + 2] === 'string') {
        const tweaked: ActiveCommandState = { ...ctx.activeCmd, step: 1, mode: undefined, numbers: [hVal, rotVal] };
        const ran = handleCommandInput(tweaked, args[ai + 2] as string, ctx.doc, null, 5, ctx.prevSelection);
        const res = rotText?.logs.length ? { ...ran, logs: [...rotText.logs, ...(ran.logs ?? [])] } : ran;
        const rejected = applyCmdResult(res, ctx, 'TEXT');
        advanceActiveCmd(ctx, res, rejected);
        ai += 2;
        continue;
      }
    }

    // Command currently active
    if (Array.isArray(arg) && arg.length >= 2 && isNumeric(arg[0]) && isNumeric(arg[1])) {
      const pt: Point2D = { x: asNumber(arg[0], 'command'), y: asNumber(arg[1], 'command') };
      const activeName = ctx.activeCmd.name;
      const res = handleCommandPoint(ctx.activeCmd, pt, ctx.doc, 5);
      const rejected = applyCmdResult(res, ctx, activeName);
      advanceActiveCmd(ctx, res, rejected);
      continue;
    }

    const inputStr =
      arg === null || arg === undefined
        ? ''
        : typeof arg === 'string'
          ? arg
          : isNumeric(arg)
            ? String(asNumber(arg, 'command'))
            : formatLispValue(arg, false);

    const activeName = ctx.activeCmd.name;
    const res = handleCommandInput(ctx.activeCmd, inputStr, ctx.doc, null, 5, ctx.prevSelection);
    const invalid = res.logs?.some((l) => l.startsWith('Invalid input'));

    // If caller started a new multi-letter command directly after forgetting "" on a continuous command
    if (invalid && typeof arg === 'string' && arg.trim().length > 1) {
      const maybeCmd = dashCommandName(arg.trim()) ?? resolveCommandName(arg.trim());
      if (maybeCmd) {
        flushActiveCommand(ctx);
        ctx.activeCmd = null;
        ai--;
        continue;
      }
    }

    const rejected = applyCmdResult(res, ctx, activeName);
    advanceActiveCmd(ctx, res, rejected);
    if (invalid) {
      throw new LispError(`command: ${res.logs?.find((l) => l.startsWith('Invalid input')) ?? 'invalid input'}`);
    }
  }
  return null;
}

function pair(code: number, value: LispValue): LispDottedPair {
  return { __pair: true, car: code, cdr: value };
}

function realPt(code: number, x: number, y: number): LispValue[] {
  return [code, makeReal(x), makeReal(y)];
}

function normalizeHexColor(hex: string): string {
  const clean = hex.trim().replace(/^#/, '').toLowerCase();
  if (clean.length === 3) {
    return `#${clean[0]}${clean[0]}${clean[1]}${clean[1]}${clean[2]}${clean[2]}`;
  }
  return `#${clean.slice(0, 6)}`;
}

function layerHandleOf(l: Layer, allLayers: readonly Layer[]): string {
  return allocateUniqueTableHandle(LAYER_HANDLE_PREFIX, l, allLayers);
}

function findLayerByHandle(layers: readonly Layer[], rawHandle: string): { layer: Layer; index: number } | null {
  const lower = rawHandle.toLowerCase();
  const handles = resolveAllTableHandles(LAYER_HANDLE_PREFIX, layers);
  const byStable = handles.findIndex((h) => h.toLowerCase() === lower);
  if (byStable >= 0) return { layer: layers[byStable], index: byStable };
  return null;
}

function styleHandleOf(s: TextStyle, allStyles: readonly TextStyle[]): string {
  return allocateUniqueTableHandle(STYLE_HANDLE_PREFIX, s, allStyles);
}

function findStyleByHandle(styles: readonly TextStyle[], rawHandle: string): { style: TextStyle; index: number } | null {
  const lower = rawHandle.toLowerCase();
  const handles = resolveAllTableHandles(STYLE_HANDLE_PREFIX, styles);
  const byStable = handles.findIndex((h) => h.toLowerCase() === lower);
  if (byStable >= 0) return { style: styles[byStable], index: byStable };
  return null;
}

function persistDerivedLayerHandle(ctx: RuntimeCtx, index: number, handle: string): void {
  const cur = ctx.doc.layers[index];
  if (!cur || cur.handle === handle) return;
  if (handle.toLowerCase() !== `${LAYER_HANDLE_PREFIX}${cur.name}`.toLowerCase()) {
    ctx.doc = {
      ...ctx.doc,
      layers: ctx.doc.layers.map((l, i) => (i === index ? { ...l, handle } : l)),
    };
  }
}

function persistDerivedStyleHandle(ctx: RuntimeCtx, index: number, handle: string): void {
  const styles = ctx.doc.textStyles ?? [];
  const cur = styles[index];
  if (!cur || cur.handle === handle) return;
  if (handle.toLowerCase() !== `${STYLE_HANDLE_PREFIX}${cur.name}`.toLowerCase()) {
    ctx.doc = {
      ...ctx.doc,
      textStyles: styles.map((s, i) => (i === index ? { ...s, handle } : s)),
    };
  }
}

function computeLiveOsmode(s: CadDocument['settings']): number {
  const m = s.osnapModes;
  const modeBits =
    (m.endpoint ? 1 : 0) |
    (m.midpoint ? 2 : 0) |
    (m.center ? 4 : 0) |
    (m.node ? 8 : 0) |
    (m.quadrant ? 16 : 0) |
    (m.intersection ? 32 : 0) |
    (m.insertion ? 64 : 0) |
    (m.perpendicular ? 128 : 0) |
    (m.tangent ? 256 : 0) |
    (m.nearest ? 512 : 0) |
    (m.geometricCenter ? 1024 : 0) |
    (s.osmode !== undefined ? s.osmode & 2048 : 0) |
    (m.extension ? 4096 : 0) |
    (m.parallel ? 8192 : 0);
  if (s.osnapEnabled) return modeBits;
  if (modeBits > 0) return modeBits | 16384;
  return s.osmode === 16384 ? 16384 : 0;
}

function computeLiveAutosnap(s: CadDocument['settings']): number {
  const displayBits = (s.autosnap ?? 0) & ~24;
  return displayBits | (s.polar ? 8 : 0) | (s.otrack ? 16 : 0);
}

function computeLiveDynmode(s: CadDocument['settings']): number {
  if (s.dynInput) {
    if (s.dynmode !== undefined && s.dynmode > 0) return s.dynmode;
    if (s.dynmode !== undefined && s.dynmode < 0) return Math.abs(s.dynmode);
    return 1;
  }
  if (s.dynmode !== undefined && s.dynmode <= 0) return s.dynmode;
  if (s.dynmode !== undefined && s.dynmode > 0) return -s.dynmode;
  return 0;
}

function entityToAssocList(ent: CadEntity): LispValue[] {
  const out: LispValue[] = [
    pair(-1, ent.id),
    pair(0, ent.type === 'polyline' ? 'LWPOLYLINE' : ent.type.toUpperCase()),
    pair(5, ent.dxfHandle ?? ent.id),
    pair(8, ent.layer),
    pair(6, ent.linetype),
  ];
  if (ent.color === 'BYBLOCK') {
    out.push(pair(62, 0));
  } else if (ent.color !== 'BYLAYER') {
    const normHex = normalizeHexColor(ent.color);
    const validColorAci =
      ent.colorAci !== undefined &&
      ent.colorAci >= 1 &&
      ent.colorAci <= 255 &&
      aciToHex(Math.trunc(ent.colorAci)).toLowerCase() === normHex;
    const aci = validColorAci ? Math.trunc(ent.colorAci!) : hexToClosestAci(ent.color);
    out.push(pair(62, aci));
    const aciHex = aciToHex(aci).toLowerCase();
    // Emit DXF TrueColor (group 420) when explicitly assigned as TrueColor OR when the entity carries a non-ACI RGB color!
    if (ent.colorTrueColor === true || (!validColorAci && normHex !== aciHex)) {
      out.push(pair(420, hexToDxfTrueColor(ent.color)));
    }
  }
  if (ent.ltscale !== 1) {
    out.push(pair(48, makeReal(ent.ltscale)));
  }
  switch (ent.type) {
    case 'line':
      out.push(realPt(10, ent.p1.x, ent.p1.y), realPt(11, ent.p2.x, ent.p2.y));
      break;
    case 'circle':
      out.push(realPt(10, ent.center.x, ent.center.y), pair(40, makeReal(ent.radius)));
      break;
    case 'arc':
      out.push(
        realPt(10, ent.center.x, ent.center.y),
        pair(40, makeReal(ent.radius)),
        pair(50, makeReal(ent.startAngle)),
        pair(51, makeReal(ent.endAngle)),
      );
      break;
    case 'point':
      out.push(realPt(10, ent.position.x, ent.position.y));
      if (ent.angle !== undefined && Number.isFinite(ent.angle)) {
        out.push(pair(50, makeReal(ent.angle)));
      }
      break;
    case 'text':
      out.push(
        realPt(10, ent.position.x, ent.position.y),
        pair(40, makeReal(ent.height)),
        pair(1, ent.text),
        pair(50, makeReal(ent.rotation)),
      );
      break;
    case 'mtext':
      out.push(
        realPt(10, ent.position.x, ent.position.y),
        pair(40, makeReal(ent.height)),
        pair(41, makeReal(ent.width)),
        pair(1, ent.text),
        pair(50, makeReal(ent.rotation)),
      );
      break;
    case 'ellipse': {
      const majDx = ent.rx * Math.cos(ent.rotation);
      const majDy = ent.rx * Math.sin(ent.rotation);
      out.push(
        realPt(10, ent.center.x, ent.center.y),
        realPt(11, Math.abs(majDx) < 1e-12 ? 0 : majDx, Math.abs(majDy) < 1e-12 ? 0 : majDy),
        pair(40, makeReal(ent.rx > 0 ? ent.ry / ent.rx : 1)),
        pair(41, makeReal(ent.startAngle ?? 0)),
        pair(42, makeReal(ent.endAngle ?? Math.PI * 2)),
      );
      break;
    }
    case 'polyline':
      out.push(pair(70, ent.closed ? 1 : 0), pair(90, ent.vertices.length));
      if (ent.width) out.push(pair(43, makeReal(ent.width)));
      for (const v of ent.vertices) {
        out.push(realPt(10, v.x, v.y));
        if (v.bulge) out.push(pair(42, makeReal(v.bulge)));
      }
      break;
    case 'insert':
      out.push(
        pair(2, ent.blockName),
        realPt(10, ent.position.x, ent.position.y),
        pair(41, makeReal(ent.scaleX)),
        pair(42, makeReal(ent.scaleY)),
        pair(50, makeReal(ent.rotation)),
      );
      break;
    case 'leader':
      for (const vp of ent.points) {
        out.push(realPt(10, vp.x, vp.y));
      }
      if (ent.text) out.push(pair(1, ent.text));
      break;
  }
  return out;
}

/** AutoCAD-style wildcard pattern match (`*`, `?`, `#`, `@`, `.`, `[a-z]`, `[~a-z]`, `~` negation, comma-separated alternatives). */
function wcmatchPattern(text: string, pattern: string): boolean {
  // Split top-level commas (outside `[...]`)
  const alts: string[] = [];
  let cur = '';
  let inBracket = false;
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === '`' && i + 1 < pattern.length) {
      cur += ch + pattern[++i];
    } else if (ch === '[') {
      inBracket = true;
      cur += ch;
    } else if (ch === ']') {
      inBracket = false;
      cur += ch;
    } else if (ch === ',' && !inBracket) {
      alts.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  alts.push(cur);

  const matchSingle = (str: string, pat: string): boolean => {
    if (pat.startsWith('~')) return !matchSingle(str, pat.slice(1));
    let re = '^';
    for (let i = 0; i < pat.length; i++) {
      const ch = pat[i];
      if (ch === '`') {
        if (i + 1 < pat.length) re += pat[++i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      } else if (ch === '[') {
        let j = i + 1;
        let cls = '[';
        if (j < pat.length && (pat[j] === '~' || pat[j] === '^')) {
          cls += '^';
          j++;
        }
        while (j < pat.length && pat[j] !== ']') {
          if (pat[j] === '`' && j + 1 < pat.length) {
            cls += pat[++j].replace(/[\\\]^-]/g, '\\$&');
          } else if (pat[j] === '\\') {
            cls += '\\\\';
          } else {
            cls += pat[j];
          }
          j++;
        }
        if (j < pat.length && pat[j] === ']') {
          re += cls + ']';
          i = j;
        } else {
          re += '\\[';
        }
      } else if (ch === '*') {
        re += '.*';
      } else if (ch === '?') {
        re += '.';
      } else if (ch === '#') {
        re += '[0-9]';
      } else if (ch === '@') {
        re += '[A-Za-z]';
      } else if (ch === '.') {
        re += '[^A-Za-z0-9]';
      } else {
        re += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      }
    }
    re += '$';
    try {
      return new RegExp(re).test(str);
    } catch {
      return str === pat;
    }
  };
  return alts.some((alt) => matchSingle(text, alt));
}

function compareRelValue(actual: LispValue, expected: LispValue, op: string): boolean {
  if (op === '*' || op === '') return true;
  if (isNumeric(actual) && isNumeric(expected)) {
    const a = asNumber(actual, 'ssget');
    const b = asNumber(expected, 'ssget');
    if (op === '=' || op === '==') return Math.abs(a - b) <= 1e-9;
    if (op === '!=' || op === '<>' || op === '/=') return Math.abs(a - b) > 1e-9;
    if (op === '>') return a > b;
    if (op === '>=') return a >= b;
    if (op === '<') return a < b;
    if (op === '<=') return a <= b;
  }
  if (Array.isArray(actual) && Array.isArray(expected)) {
    const ops = op.split(',');
    const len = Math.min(actual.length, expected.length);
    for (let k = 0; k < len; k++) {
      const subOp = (ops[k] ?? ops[0] ?? '=').trim();
      if (!compareRelValue(actual[k], expected[k], subOp)) return false;
    }
    return true;
  }
  if (op === '!=' || op === '<>' || op === '/=') return !lispEqual(actual, expected);
  return lispEqual(actual, expected);
}

function entityMatchesFilter(ent: CadEntity, filterList: LispValue): boolean {
  if (!Array.isArray(filterList)) return true;
  const alist = entityToAssocList(ent);

  const matchSingleClause = (code: LispValue, expected: LispValue, relOp: string | null): boolean => {
    const found = alist.find((entry) => lispEqual(lispCar(entry), code));
    let actual: LispValue;
    if (found) {
      actual = lispCdr(found);
    } else if (lispEqual(code, 62) && ent.color === 'BYLAYER') {
      actual = 256;
    } else {
      return false;
    }
    if (relOp) return compareRelValue(actual, expected, relOp);
    if (typeof expected === 'string' && typeof actual === 'string') {
      const expUp = expected.toUpperCase();
      const actUp = actual.toUpperCase();
      return (
        wcmatchPattern(actUp, expUp) ||
        (lispEqual(code, 0) && ent.type === 'polyline' && wcmatchPattern('POLYLINE', expUp))
      );
    }
    return lispEqual(actual, expected);
  };

  let idx = 0;
  const evalGroup = (mode: 'AND' | 'OR' | 'NOT' | 'XOR', endMarker?: string): boolean => {
    const results: boolean[] = [];
    let pendingRel: string | null = null;
    while (idx < filterList.length) {
      const item = filterList[idx++];
      if (!isDottedPair(item) && !Array.isArray(item)) continue;
      const code = lispCar(item);
      const val = lispCdr(item);
      if (lispEqual(code, -4) && typeof val === 'string') {
        const tag = val.trim().toUpperCase();
        if (endMarker && tag === endMarker) break;
        if (tag === '<OR') {
          results.push(evalGroup('OR', 'OR>'));
          pendingRel = null;
          continue;
        }
        if (tag === '<AND') {
          results.push(evalGroup('AND', 'AND>'));
          pendingRel = null;
          continue;
        }
        if (tag === '<NOT') {
          results.push(evalGroup('NOT', 'NOT>'));
          pendingRel = null;
          continue;
        }
        if (tag === '<XOR') {
          results.push(evalGroup('XOR', 'XOR>'));
          pendingRel = null;
          continue;
        }
        pendingRel = tag;
        continue;
      }
      results.push(matchSingleClause(code, val, pendingRel));
      pendingRel = null;
    }
    if (results.length === 0) return true;
    if (mode === 'OR') return results.some(Boolean);
    if (mode === 'NOT') return !results[0];
    if (mode === 'XOR') return results.filter(Boolean).length === 1;
    return results.every(Boolean);
  };

  return evalGroup('AND');
}

// ---------- BUILT-IN FUNCTIONS ----------

function createBuiltins(): Map<string, LispBuiltin> {
  const map = new Map<string, LispBuiltin>();
  const def = (name: string, impl: (args: LispValue[], ctx: RuntimeCtx) => LispValue) => {
    map.set(name.toUpperCase(), { __fn: 'builtin', name: name.toUpperCase(), impl });
  };

  // Math (preserves AutoLISP INT vs REAL semantics end-to-end across variables, apply, mapcar, distance, polar!)
  const hasAnyReal = (args: LispValue[]): boolean =>
    args.some((v) => isReal(v) || (typeof v === 'number' && !Number.isInteger(v)));

  def('+', (args) => {
    const anyReal = hasAnyReal(args);
    const sum = args.reduce<number>((acc, v) => acc + asNumber(v, '+'), 0);
    return numOut(sum, anyReal);
  });
  def('-', (args) => {
    if (args.length === 0) return 0;
    const anyReal = hasAnyReal(args);
    if (args.length === 1) return numOut(-asNumber(args[0], '-'), anyReal);
    let acc = asNumber(args[0], '-');
    for (let i = 1; i < args.length; i++) acc -= asNumber(args[i], '-');
    return numOut(acc, anyReal);
  });
  def('*', (args) => {
    const anyReal = hasAnyReal(args);
    const prod = args.reduce<number>((acc, v) => acc * asNumber(v, '*'), 1);
    return numOut(prod, anyReal);
  });
  def('/', (args) => {
    if (args.length === 0) throw new LispError('/: expected at least 1 argument');
    const anyReal = hasAnyReal(args);
    if (args.length === 1) {
      const d = asNumber(args[0], '/');
      if (d === 0) throw new LispError('/: division by zero');
      return makeReal(1 / d);
    }
    const nums = args.map((v) => asNumber(v, '/'));
    let acc = nums[0];
    for (let i = 1; i < nums.length; i++) {
      const d = nums[i];
      if (d === 0) throw new LispError('/: division by zero');
      acc = anyReal ? acc / d : Math.trunc(acc / d);
    }
    return anyReal ? makeReal(acc) : acc;
  });
  def('1+', (args) => numOut(asNumber(args[0], '1+') + 1, hasAnyReal(args)));
  def('1-', (args) => numOut(asNumber(args[0], '1-') - 1, hasAnyReal(args)));
  def('REM', (args) => {
    const anyReal = hasAnyReal(args);
    const a = asNumber(args[0], 'rem');
    const b = asNumber(args[1], 'rem');
    if (b === 0) throw new LispError('rem: division by zero');
    return numOut(a % b, anyReal);
  });
  def('ABS', (args) => numOut(Math.abs(asNumber(args[0], 'abs')), hasAnyReal(args)));
  def('MIN', (args) => {
    if (args.length === 0) throw new LispError('min: expected at least 1 argument');
    return numOut(Math.min(...args.map((v) => asNumber(v, 'min'))), hasAnyReal(args));
  });
  def('MAX', (args) => {
    if (args.length === 0) throw new LispError('max: expected at least 1 argument');
    return numOut(Math.max(...args.map((v) => asNumber(v, 'max'))), hasAnyReal(args));
  });
  def('SQRT', (args) => {
    const n = asNumber(args[0], 'sqrt');
    if (n < 0) throw new LispError('sqrt: negative argument');
    return makeReal(Math.sqrt(n));
  });
  def('EXPT', (args) => {
    const res = Math.pow(asNumber(args[0], 'expt'), asNumber(args[1], 'expt'));
    return numOut(res, hasAnyReal(args));
  });
  def('SIN', (args) => makeReal(Math.sin(asNumber(args[0], 'sin'))));
  def('COS', (args) => makeReal(Math.cos(asNumber(args[0], 'cos'))));
  def('ATAN', (args) => {
    if (args.length >= 2) {
      return makeReal(Math.atan2(asNumber(args[0], 'atan'), asNumber(args[1], 'atan')));
    }
    return makeReal(Math.atan(asNumber(args[0], 'atan')));
  });
  def('FIX', (args) => Math.trunc(asNumber(args[0], 'fix')));
  def('FLOAT', (args) => makeReal(asNumber(args[0], 'float')));
  def('ZEROP', (args) => (asNumber(args[0], 'zerop') === 0 ? true : null));
  def('MINUSP', (args) => (asNumber(args[0], 'minusp') < 0 ? true : null));

  // Comparison & Predicates
  const cmpChain = (args: LispValue[], fn: (a: number | string, b: number | string) => boolean, name: string): LispValue => {
    if (args.length < 2) return true;
    for (let i = 0; i < args.length - 1; i++) {
      const a = args[i];
      const b = args[i + 1];
      if (isNumeric(a) && isNumeric(b)) {
        if (!fn(asNumber(a, name), asNumber(b, name))) return null;
      } else if (typeof a === 'string' && typeof b === 'string') {
        if (!fn(a, b)) return null;
      } else {
        throw new LispError(`${name}: incompatible types ${formatLispValue(a)} and ${formatLispValue(b)}`);
      }
    }
    return true;
  };
  def('=', (args) => {
    if (args.length < 2) return true;
    const eqState = createLispEqualState();
    for (let i = 0; i < args.length - 1; i++) {
      if (!lispEqual(args[i], args[i + 1], undefined, 0, eqState)) return null;
    }
    return true;
  });
  def('/=', (args) => {
    if (args.length < 2) return null;
    return !lispEqual(args[0], args[1]) ? true : null;
  });
  def('<', (args) => cmpChain(args, (a, b) => a < b, '<'));
  def('<=', (args) => cmpChain(args, (a, b) => a <= b, '<='));
  def('>', (args) => cmpChain(args, (a, b) => a > b, '>'));
  def('>=', (args) => cmpChain(args, (a, b) => a >= b, '>='));
  def('EQ', (args) => {
    const a = args[0] ?? null;
    const b = args[1] ?? null;
    if (a === b) return true;
    if (isNil(a) && isNil(b)) return true;
    if (isReal(a) && isReal(b) && a.value === b.value) return true;
    if (isSymbol(a) && isSymbol(b) && a.__sym === b.__sym) return true;
    return null;
  });
  def('EQUAL', (args) => {
    const fuzz = args.length >= 3 ? asNumber(args[2], 'equal') : undefined;
    return lispEqual(args[0] ?? null, args[1] ?? null, fuzz) ? true : null;
  });
  def('NULL', (args) => (isNil(args[0] ?? null) ? true : null));
  def('NOT', (args) => (isNil(args[0] ?? null) ? true : null));
  def('ATOM', (args) => {
    const v = args[0] ?? null;
    return Array.isArray(v) || isDottedPair(v) ? null : true;
  });
  def('NUMBERP', (args) => (isNumeric(args[0] ?? null) ? true : null));
  def('EXP', (args) => makeReal(Math.exp(asNumber(args[0], 'exp'))));
  def('LOG', (args) => {
    const x = asNumber(args[0], 'log');
    if (x <= 0) throw new LispError(`log: domain error for ${x}`);
    return makeReal(Math.log(x));
  });
  def('GCD', (args) => {
    let a = Math.abs(Math.trunc(asNumber(args[0], 'gcd')));
    let b = Math.abs(Math.trunc(asNumber(args[1], 'gcd')));
    while (b !== 0) { const t = b; b = a % b; a = t; }
    return a;
  });
  def('LOGAND', (args) => args.reduce<number>((acc, v) => acc & Math.trunc(asNumber(v, 'logand')), ~0));
  def('LOGIOR', (args) => args.reduce<number>((acc, v) => acc | Math.trunc(asNumber(v, 'logior')), 0));
  def('~', (args) => ~Math.trunc(asNumber(args[0], '~')));
  def('LSH', (args) => {
    const n = Math.trunc(asNumber(args[0], 'lsh'));
    const bits = Math.trunc(asNumber(args[1] ?? 0, 'lsh'));
    return bits >= 0 ? (n << bits) : (n >>> -bits);
  });
  def('BOOLE', (args) => {
    if (args.length < 3) throw new LispError('boole: expected func and at least 2 integers.');
    const fnCode = Math.trunc(asNumber(args[0], 'boole')) & 15;
    let acc = Math.trunc(asNumber(args[1], 'boole'));
    for (let i = 2; i < args.length; i++) {
      const b = Math.trunc(asNumber(args[i], 'boole'));
      let out = 0;
      for (let bit = 0; bit < 32; bit++) {
        const ab = (acc >>> bit) & 1;
        const bb = (b >>> bit) & 1;
        // Bit truth-table index per Common Lisp / AutoLISP BOOLE
        const idx = (ab << 1) | bb;
        const resBit = (fnCode >>> (3 - idx)) & 1;
        if (resBit) out |= 1 << bit;
      }
      acc = out;
    }
    return acc;
  });
  def('TYPE', (args) => {
    const v = args[0] ?? null;
    if (isNil(v)) return null;
    if (isReal(v)) return { __sym: 'REAL' };
    if (typeof v === 'number') return Number.isInteger(v) ? { __sym: 'INT' } : { __sym: 'REAL' };
    if (typeof v === 'string') return { __sym: 'STR' };
    if (v === true || isSymbol(v)) return { __sym: 'SYM' };
    if (isSelectionSet(v)) return { __sym: 'PICKSET' };
    if (isCatchError(v)) return { __sym: 'VL-CATCH-ALL-APPLY-ERROR' };
    if (isCallable(v)) return { __sym: 'SUBR' };
    if (Array.isArray(v) || isDottedPair(v)) return { __sym: 'LIST' };
    return null;
  });
  def('LISTP', (args) => (isListLike(args[0] ?? null) ? true : null));
  def('BOUNDP', (args, ctx) => {
    const sym = args[0] ?? null;
    if (sym === true) return true;
    if (isNil(sym)) return null;
    if (!isSymbol(sym)) {
      throw new LispError(`boundp: expected symbol, got ${formatLispValue(sym)}`);
    }
    const found = lookupEnv(ctx.globalEnv, sym.__sym);
    return found !== undefined && !isNil(found) ? true : null;
  });

  // Lists & Strings
  def('LIST', (args) => (args.length === 0 ? null : [...args]));
  def('CAR', (args) => lispCar(args[0] ?? null));
  def('CDR', (args) => lispCdr(args[0] ?? null));
  def('CDDR', (args) => lispCdr(lispCdr(args[0] ?? null)));
  def('CDAR', (args) => lispCdr(lispCar(args[0] ?? null)));
  def('CADR', (args) => lispCar(lispCdr(args[0] ?? null)));
  def('CAADR', (args) => lispCar(lispCar(lispCdr(args[0] ?? null))));
  def('CADAR', (args) => lispCar(lispCdr(lispCar(args[0] ?? null))));
  def('CADDR', (args) => lispCar(lispCdr(lispCdr(args[0] ?? null))));
  def('CADDDR', (args) => lispCar(lispCdr(lispCdr(lispCdr(args[0] ?? null)))));
  def('CAAR', (args) => lispCar(lispCar(args[0] ?? null)));
  def('ASCII', (args) => {
    const s = asString(args[0], 'ascii');
    return s.length > 0 ? s.charCodeAt(0) : 0;
  });
  def('CHR', (args) => String.fromCharCode(Math.trunc(asNumber(args[0], 'chr'))));
  def('WCMATCH', (args) => {
    const s = asString(args[0], 'wcmatch');
    const p = asString(args[1], 'wcmatch');
    return wcmatchPattern(s, p) ? true : null;
  });
  def('VL-REMOVE', (args) => {
    const item = args[0] ?? null;
    const lst = args[1] ?? null;
    if (isNil(lst)) return null;
    if (!Array.isArray(lst)) throw new LispError(`vl-remove: expected list, got ${formatLispValue(lst)}`);
    const eqState = createLispEqualState();
    const out = lst.filter((el) => !lispEqual(el, item, undefined, 0, eqState));
    return out.length > 0 ? out : null;
  });
  def('VL-LOAD-COM', () => null);
  def('READ', (args) => {
    const s = asString(args[0] ?? '', 'read');
    const asts = parseLisp(s);
    return asts.length > 0 ? evalQuoted(asts[0]) : null;
  });
  def('SET', (args, ctx) => {
    const sym = args[0] ?? null;
    if (!isSymbol(sym)) throw new LispError(`set: expected symbol, got ${formatLispValue(sym)}`);
    const val = args[1] ?? null;
    ctx.globalEnv.bindings.set(sym.__sym, val);
    return val;
  });
  const MAX_LISP_LIST_LEN = 50_000;
  const MAX_LISP_STRING_LEN = 256_000;
  def('CONS', (args) => lispCons(args[0] ?? null, args[1] ?? null));
  def('APPEND', (args) => {
    const out: LispValue[] = [];
    for (const arg of args) {
      if (isNil(arg)) continue;
      if (!Array.isArray(arg)) {
        throw new LispError(`append: expected list, got ${formatLispValue(arg)}`);
      }
      if (out.length + arg.length > MAX_LISP_LIST_LEN) {
        throw new LispError(`append: result exceeds maximum list length (${MAX_LISP_LIST_LEN})`);
      }
      for (let i = 0; i < arg.length; i++) {
        out.push(arg[i]);
      }
    }
    return out.length === 0 ? null : out;
  });
  def('NTH', (args) => {
    const idx = Math.trunc(asNumber(args[0], 'nth'));
    const lst = args[1] ?? null;
    if (isNil(lst) || idx < 0) return null;
    if (!Array.isArray(lst)) {
      throw new LispError(`nth: expected list, got ${formatLispValue(lst)}`);
    }
    return idx < lst.length ? lst[idx] : null;
  });
  def('LENGTH', (args) => {
    const lst = args[0] ?? null;
    if (isNil(lst)) return 0;
    if (Array.isArray(lst)) return lst.length;
    throw new LispError(`length: expected list, got ${formatLispValue(lst)}`);
  });
  def('REVERSE', (args) => {
    const lst = args[0] ?? null;
    if (isNil(lst)) return null;
    if (!Array.isArray(lst)) {
      throw new LispError(`reverse: expected list, got ${formatLispValue(lst)}`);
    }
    return [...lst].reverse();
  });
  def('ASSOC', (args) => {
    const key = args[0] ?? null;
    const alist = args[1] ?? null;
    if (isNil(alist)) return null;
    if (!Array.isArray(alist)) {
      throw new LispError(`assoc: expected association list, got ${formatLispValue(alist)}`);
    }
    const eqState = createLispEqualState();
    for (const item of alist) {
      if (Array.isArray(item) || isDottedPair(item)) {
        if (lispEqual(lispCar(item), key, undefined, 0, eqState)) return item;
      }
    }
    return null;
  });
  def('STRCAT', (args) => {
    const parts: string[] = [];
    let totalLen = 0;
    for (const v of args) {
      const s = asString(v, 'strcat');
      totalLen += s.length;
      if (totalLen > MAX_LISP_STRING_LEN) {
        throw new LispError(`strcat: result exceeds maximum string length (${MAX_LISP_STRING_LEN})`);
      }
      parts.push(s);
    }
    return parts.join('');
  });
  def('STRLEN', (args) => args.reduce<number>((sum, v) => sum + asString(v, 'strlen').length, 0));
  def('SUBSTR', (args) => {
    const s = asString(args[0], 'substr');
    const start1Based = Math.trunc(asNumber(args[1], 'substr'));
    const start = Math.max(0, start1Based - 1);
    if (args.length >= 3 && !isNil(args[2])) {
      const len = Math.max(0, Math.trunc(asNumber(args[2], 'substr')));
      return s.slice(start, start + len);
    }
    return s.slice(start);
  });
  def('STRCASE', (args) => {
    const s = asString(args[0], 'strcase');
    const toLower = args.length >= 2 && !isNil(args[1]);
    return toLower ? s.toLowerCase() : s.toUpperCase();
  });
  def('RTOS', (args, ctx) => {
    const num = asNumber(args[0], 'rtos');
    const mode = args.length >= 2 && !isNil(args[1]) ? Math.trunc(asNumber(args[1], 'rtos')) : 2;
    const prec =
      args.length >= 3 && !isNil(args[2])
        ? Math.max(0, Math.min(12, Math.trunc(asNumber(args[2], 'rtos'))))
        : ctx.doc.settings.precision;
    if (mode === 1) {
      // Scientific notation (`1.23E+02`, `1.20E-04`)
      return num.toExponential(prec).toUpperCase().replace(/E([+-])(\d)$/, 'E$10$2');
    }
    if (mode === 3) {
      // Engineering (feet + decimal inches: `1'-6.50"`; round total inches first so 11.9999 carries to 1'-0.00"!)
      const sign = num < 0 ? '-' : '';
      const abs = Math.abs(num);
      const scale = Math.pow(10, prec);
      const roundedTotal = Math.round(abs * scale) / scale;
      const feet = Math.floor(roundedTotal / 12 + 1e-12);
      const inches = Math.max(0, roundedTotal - feet * 12);
      return `${sign}${feet}'-${inches.toFixed(prec)}"`;
    }
    if (mode === 4 || mode === 5) {
      // Architectural (`1'-6 1/2"`) or Fractional (`18 1/2`)
      const sign = num < 0 ? '-' : '';
      const abs = Math.abs(num);
      const denom = Math.pow(2, Math.min(8, Math.max(0, prec)));
      const totalUnits = Math.round(abs * denom);
      const wholeAll = Math.floor(totalUnits / denom);
      let rem = totalUnits % denom;
      let d = denom;
      while (rem > 0 && rem % 2 === 0 && d > 1) {
        rem /= 2;
        d /= 2;
      }
      const fracStr = rem > 0 ? `${rem}/${d}` : '';
      if (mode === 4) {
        const feet = Math.floor(wholeAll / 12);
        const inchWhole = wholeAll % 12;
        const inchPart = fracStr ? (inchWhole > 0 ? `${inchWhole} ${fracStr}` : fracStr) : `${inchWhole}`;
        return `${sign}${feet}'-${inchPart}"`;
      }
      return fracStr ? (wholeAll > 0 ? `${sign}${wholeAll} ${fracStr}` : `${sign}${fracStr}`) : `${sign}${wholeAll}`;
    }
    return num.toFixed(prec);
  });
  def('ITOA', (args) => String(Math.trunc(asNumber(args[0], 'itoa'))));
  def('ATOI', (args) => {
    const parsed = Number.parseInt(asString(args[0], 'atoi'), 10);
    return Number.isNaN(parsed) ? 0 : parsed;
  });
  def('ATOF', (args) => {
    const parsed = Number.parseFloat(asString(args[0], 'atof'));
    return makeReal(Number.isNaN(parsed) ? 0 : parsed);
  });
  def('LAST', (args) => {
    const lst = args[0] ?? null;
    if (isNil(lst)) return null;
    if (Array.isArray(lst)) return lst.length > 0 ? lst[lst.length - 1] : null;
    throw new LispError(`last: expected list, got ${formatLispValue(lst)}`);
  });
  def('MEMBER', (args) => {
    const target = args[0] ?? null;
    const lst = args[1] ?? null;
    if (isNil(lst)) return null;
    if (!Array.isArray(lst)) throw new LispError(`member: expected list, got ${formatLispValue(lst)}`);
    const eqState = createLispEqualState();
    for (let i = 0; i < lst.length; i++) {
      if (lispEqual(lst[i], target, undefined, 0, eqState)) return lst.slice(i);
    }
    return null;
  });
  def('SUBST', (args) => {
    const newItem = args[0] ?? null;
    const oldItem = args[1] ?? null;
    const lst = args[2] ?? null;
    if (isNil(lst)) return null;
    if (!Array.isArray(lst)) throw new LispError(`subst: expected list, got ${formatLispValue(lst)}`);
    const eqState = createLispEqualState();
    return lst.map((el) => (lispEqual(el, oldItem, undefined, 0, eqState) ? newItem : el));
  });
  def('VL-STRING-SEARCH', (args) => {
    const needle = asString(args[0], 'vl-string-search');
    const haystack = asString(args[1], 'vl-string-search');
    const startPos = args.length >= 3 && !isNil(args[2]) ? Math.max(0, Math.trunc(asNumber(args[2], 'vl-string-search'))) : 0;
    const idx = haystack.indexOf(needle, startPos);
    return idx >= 0 ? idx : null;
  });
  def('ANGTOS', (args, ctx) => {
    const rad = asNumber(args[0], 'angtos');
    const deg = normalizeAngle(rad) * RAD2DEG;
    const prec =
      args.length >= 3 && !isNil(args[2])
        ? Math.max(0, Math.min(12, Math.trunc(asNumber(args[2], 'angtos'))))
        : ctx.doc.settings.precision;
    return deg.toFixed(prec);
  });

  // CAD Geometry (all real-valued per AutoLISP spec)
  def('POLAR', (args) => {
    const pt = asPoint(args[0] ?? null, 'polar');
    const ang = asNumber(args[1], 'polar');
    const d = asNumber(args[2], 'polar');
    const out = polarPoint(pt, d, ang);
    return [makeReal(out.x), makeReal(out.y)];
  });
  def('DISTANCE', (args) => {
    const p1 = asPoint(args[0] ?? null, 'distance');
    const p2 = asPoint(args[1] ?? null, 'distance');
    return makeReal(dist(p1, p2));
  });
  def('ANGLE', (args) => {
    const p1 = asPoint(args[0] ?? null, 'angle');
    const p2 = asPoint(args[1] ?? null, 'angle');
    return makeReal(normalizeAngle(Math.atan2(p2.y - p1.y, p2.x - p1.x)));
  });
  def('INTERS', (args) => {
    const p1 = asPoint(args[0] ?? null, 'inters');
    const p2 = asPoint(args[1] ?? null, 'inters');
    const p3 = asPoint(args[2] ?? null, 'inters');
    const p4 = asPoint(args[3] ?? null, 'inters');
    // Per AutoLISP: if onseg is omitted or non-nil, check segments; if explicit nil, infinite lines.
    const onSeg = args.length < 5 ? true : !isNil(args[4]);
    const hit = onSeg
      ? intersectSegments(p1, p2, p3, p4)
      : intersectInfiniteLines(p1, p2, p3, p4);
    return hit ? [makeReal(hit.point.x), makeReal(hit.point.y)] : null;
  });

  // CAD Database & Commands
  def('COMMAND', (args, ctx) => runLispCommand(args, ctx));
  def('ENTLAST', (_args, ctx) => {
    const len = ctx.doc.entities.length;
    return len > 0 ? ctx.doc.entities[len - 1].id : null;
  });
  def('ENTNEXT', (args, ctx) => {
    if (args.length === 0 || isNil(args[0])) {
      return ctx.doc.entities.length > 0 ? ctx.doc.entities[0].id : null;
    }
    const curId = args[0];
    if (typeof curId !== 'string') return null;
    const idx = ctx.doc.entities.findIndex((e) => e.id === curId);
    return idx >= 0 && idx + 1 < ctx.doc.entities.length ? ctx.doc.entities[idx + 1].id : null;
  });
  def('ENTGET', (args, ctx) => {
    const id = args[0];
    if (typeof id !== 'string') return null;
    if (id.toLowerCase().startsWith(LAYER_HANDLE_PREFIX.toLowerCase())) {
      const hit = findLayerByHandle(ctx.doc.layers, id);
      if (!hit) return null;
      const l = hit.layer;
      const lh = layerHandleOf(l, ctx.doc.layers);
      persistDerivedLayerHandle(ctx, hit.index, lh);
      const aci = hexToClosestAci(l.color);
      const isTrueColor = normalizeHexColor(l.color) !== normalizeHexColor(aciToHex(aci));
      return [
        pair(-1, lh),
        pair(0, 'LAYER'),
        pair(5, lh),
        pair(2, l.name),
        pair(70, (l.frozen ? 1 : 0) | (l.locked ? 4 : 0)),
        pair(62, l.visible ? aci : -aci),
        ...(isTrueColor ? [pair(420, hexToDxfTrueColor(l.color))] : []),
        pair(6, l.linetype),
      ];
    }
    if (id.toLowerCase().startsWith(STYLE_HANDLE_PREFIX.toLowerCase())) {
      const styles = ctx.doc.textStyles ?? [];
      const hit = findStyleByHandle(styles, id);
      if (!hit) return null;
      const st = hit.style;
      const sh = styleHandleOf(st, styles);
      persistDerivedStyleHandle(ctx, hit.index, sh);
      return [
        pair(-1, sh),
        pair(0, 'STYLE'),
        pair(5, sh),
        pair(2, st.name),
        pair(70, 0),
        pair(40, makeReal(st.height)),
        pair(41, makeReal(st.widthFactor)),
        pair(50, makeReal(((st.obliqueDeg ?? 0) * Math.PI) / 180)),
        pair(3, st.fontFamily),
      ];
    }
    const ent = ctx.doc.entities.find((e) => e.id === id);
    return ent ? entityToAssocList(ent) : null;
  });
  def('HANDENT', (args, ctx) => {
    const h = args[0];
    if (typeof h !== 'string' || !h.trim()) return null;
    const trimmed = h.trim();
    if (trimmed.toLowerCase().startsWith(LAYER_HANDLE_PREFIX.toLowerCase())) {
      const hit = findLayerByHandle(ctx.doc.layers, trimmed);
      if (!hit) return null;
      const lh = layerHandleOf(hit.layer, ctx.doc.layers);
      persistDerivedLayerHandle(ctx, hit.index, lh);
      return lh;
    }
    if (trimmed.toLowerCase().startsWith(STYLE_HANDLE_PREFIX.toLowerCase())) {
      const styles = ctx.doc.textStyles ?? [];
      const hit = findStyleByHandle(styles, trimmed);
      if (!hit) return null;
      const sh = styleHandleOf(hit.style, styles);
      persistDerivedStyleHandle(ctx, hit.index, sh);
      return sh;
    }
    const normHex = trimmed.toUpperCase().replace(/^0+(?=[0-9A-F])/, '');
    const ent =
      ctx.doc.entities.find((e) => e.dxfHandle && e.dxfHandle.toUpperCase() === normHex) ??
      ctx.doc.entities.find((e) => e.id === trimmed) ??
      ctx.doc.entities.find((e) => e.id.toLowerCase() === trimmed.toLowerCase());
    return ent ? ent.id : null;
  });
  def('SSGET', (args, ctx) => {
    const returnSs = (ids: string[]): LispValue => (ids.length > 0 ? { __ss: true, ids } : null);
    const isFilterListArg = (v: LispValue): boolean =>
      Array.isArray(v) && v.length > 0 && (isDottedPair(v[0]) || (Array.isArray(v[0]) && isNumeric(v[0][0])));
    const arg0 = args[0] ?? null;

    // (ssget) or (ssget filterList): in AutoCAD this asks the user to pick objects. Scripts cannot
    // pause for picks here, so we use the objects selected BEFORE the command ran (PICKFIRST)
    // and never silently fall back to the whole drawing.
    if (args.length === 0 || isNil(arg0) || isFilterListArg(arg0)) {
      const filter = isFilterListArg(arg0) ? arg0 : null;
      if (ctx.selection.size === 0) {
        appendLispOutput(
          ctx,
          'ssget: nothing is selected. Select objects on the canvas first and run the command again, or use (ssget "X") for the whole drawing.',
        );
        return null;
      }
      const ids = ctx.doc.entities
        .filter((e) => ctx.selection.has(e.id) && isEntityVisible(e, ctx.doc) && (!filter || entityMatchesFilter(e, filter)))
        .map((e) => e.id);
      return returnSs(ids);
    }
    // (ssget pt [filter])
    if (Array.isArray(arg0) && arg0.length >= 2 && isNumeric(arg0[0]) && isNumeric(arg0[1])) {
      const pt = asPoint(arg0, 'ssget');
      const filter = args.length >= 2 ? args[1] : null;
      const ids = ctx.doc.entities
        .filter((e) => isEntityVisible(e, ctx.doc) && entityDistanceToPoint(e, pt, ctx.doc) <= 5 && (!filter || entityMatchesFilter(e, filter)))
        .map((e) => e.id);
      return returnSs(ids);
    }
    if (typeof arg0 === 'string') {
      const mode = arg0.trim().toUpperCase().replace(/^_/, '');
      if (mode === 'X') {
        const filter = args.length >= 2 ? args[1] : null;
        return returnSs(
          ctx.doc.entities.filter((e) => !filter || entityMatchesFilter(e, filter)).map((e) => e.id),
        );
      }
      if (mode === 'A') {
        const filter = args.length >= 2 ? args[1] : null;
        return returnSs(
          ctx.doc.entities
            .filter((e) => isEntityVisible(e, ctx.doc) && (!filter || entityMatchesFilter(e, filter)))
            .map((e) => e.id),
        );
      }
      if (mode === 'L') {
        const filter = args.length >= 2 ? args[1] : null;
        const last = ctx.doc.entities[ctx.doc.entities.length - 1];
        if (!last || (filter && !entityMatchesFilter(last, filter))) return null;
        return returnSs([last.id]);
      }
      if (mode === 'P') {
        const filter = args.length >= 2 ? args[1] : null;
        return returnSs(
          ctx.doc.entities
            .filter((e) => ctx.prevSelection.has(e.id) && (!filter || entityMatchesFilter(e, filter)))
            .map((e) => e.id),
        );
      }
      if (mode === 'I') {
        const filter = args.length >= 2 ? args[1] : null;
        return returnSs(
          ctx.doc.entities
            .filter((e) => ctx.selection.has(e.id) && (!filter || entityMatchesFilter(e, filter)))
            .map((e) => e.id),
        );
      }
      if (mode === 'W' || mode === 'C') {
        const p1 = asPoint(args[1] ?? null, 'ssget');
        const p2 = asPoint(args[2] ?? null, 'ssget');
        const filter = args.length >= 4 ? args[3] : null;
        const box = {
          minX: Math.min(p1.x, p2.x),
          maxX: Math.max(p1.x, p2.x),
          minY: Math.min(p1.y, p2.y),
          maxY: Math.max(p1.y, p2.y),
        };
        const isCrossing = mode === 'C';
        const ids = ctx.doc.entities
          .filter((e) => {
            if (!isEntityVisible(e, ctx.doc)) return false;
            return entityMatchesBox(e, box, isCrossing, ctx.doc) && (!filter || entityMatchesFilter(e, filter));
          })
          .map((e) => e.id);
        return returnSs(ids);
      }
      throw new LispError(`ssget: unsupported selection mode "${arg0}". Supported modes: X, A, L, P, I, W, C, or point.`);
    }
    throw new LispError(`ssget: invalid mode argument ${formatLispValue(arg0)}.`);
  });
  def('SSLENGTH', (args) => {
    const ss = args[0] ?? null;
    if (isNil(ss)) return 0;
    if (!isSelectionSet(ss)) {
      throw new LispError(`sslength: expected selection set, got ${formatLispValue(ss)}`);
    }
    return ss.ids.length;
  });
  def('SSNAME', (args) => {
    const ss = args[0] ?? null;
    const idx = Math.trunc(asNumber(args[1], 'ssname'));
    if (isNil(ss) || !isSelectionSet(ss)) return null;
    return idx >= 0 && idx < ss.ids.length ? ss.ids[idx] : null;
  });
  def('SSADD', (args) => {
    if (args.length === 0) return { __ss: true, ids: [] };
    const ename = typeof args[0] === 'string' ? args[0] : null;
    if (args.length >= 2 && isSelectionSet(args[1])) {
      // Mutate target selection set in place (AutoLISP semantics!) and return it
      const target = args[1];
      if (ename && !target.ids.includes(ename)) target.ids.push(ename);
      return target;
    }
    return { __ss: true, ids: ename ? [ename] : [] };
  });
  def('SSDEL', (args) => {
    const ename = typeof args[0] === 'string' ? args[0] : null;
    const ss = args[1] ?? null;
    if (!ename || !isSelectionSet(ss)) return null;
    const idx = ss.ids.indexOf(ename);
    if (idx < 0) return null;
    ss.ids.splice(idx, 1);
    return ss;
  });
  def('SSMEMB', (args) => {
    const ename = typeof args[0] === 'string' ? args[0] : null;
    const ss = args[1] ?? null;
    if (!ename || !isSelectionSet(ss)) return null;
    return ss.ids.includes(ename) ? ename : null;
  });
  const pushOutput = (ctx: RuntimeCtx, line: string): void => appendLispOutput(ctx, line);
  def('PRINC', (args, ctx) => {
    if (args.length === 0) return null;
    const val = args[0];
    pushOutput(ctx, typeof val === 'string' ? val : formatLispValue(val, false));
    return val;
  });
  def('PRIN1', (args, ctx) => {
    if (args.length === 0) return null;
    const val = args[0];
    pushOutput(ctx, formatLispValue(val, true));
    return val;
  });
  def('PRINT', (args, ctx) => {
    if (args.length === 0) return null;
    const val = args[0];
    pushOutput(ctx, formatLispValue(val, true));
    return val;
  });
  def('TERPRI', (_args, ctx) => {
    pushOutput(ctx, '');
    return null;
  });
  def('PROMPT', (args, ctx) => {
    const msg = args.length > 0 && !isNil(args[0]) ? asString(args[0], 'prompt') : '';
    if (msg) pushOutput(ctx, msg);
    return null;
  });
  def('ALERT', (args, ctx) => {
    const msg = args.length > 0 ? (typeof args[0] === 'string' ? args[0] : formatLispValue(args[0], false)) : '';
    pushOutput(ctx, `[ALERT] ${msg}`);
    return null;
  });
  def('CDDDR', (args) => lispCdr(lispCdr(lispCdr(args[0] ?? null))));
  def('SYMBOLP', (args) => (isSymbol(args[0] ?? null) ? true : null));
  def('DISTOF', (args) => {
    const raw = asString(args[0] ?? '', 'distof').trim();
    if (!raw || /^0x/i.test(raw) || /^0b/i.test(raw) || /^0o/i.test(raw)) return null;
    // Architectural / Engineering / Fractional: e.g. 1'-6 1/2", 1'6-1/2", 1-1/2, 2'-3.5", 1'-6", 5'
    // Reject dangling hyphens with no inches/fraction (e.g. "1'-", "1'- \"")
    if (/[']\s*-\s*"?$/.test(raw)) return null;
    const archMatch = /^([+-])?(?:(\d+(?:\.\d+)?)\s*'(?:\s*-?\s*)?)?(?:(\d+)(?:(?:\s+|-)(\d+)\/(\d+))?|(\d+)\/(\d+)|(\d+(?:\.\d+)?))?\s*"?$/.exec(raw);
    if (archMatch && (raw.includes("'") || raw.includes('"') || raw.includes('/'))) {
      const sign = archMatch[1] === '-' ? -1 : 1;
      const feet = archMatch[2] ? parseFloat(archMatch[2]) : 0;
      let inches = 0;
      if (archMatch[3]) {
        inches += parseInt(archMatch[3], 10);
        if (archMatch[4] && archMatch[5]) {
          const den = parseInt(archMatch[5], 10);
          if (den === 0) return null;
          inches += parseInt(archMatch[4], 10) / den;
        }
      } else if (archMatch[6] && archMatch[7]) {
        const den = parseInt(archMatch[7], 10);
        if (den === 0) return null;
        inches += parseInt(archMatch[6], 10) / den;
      } else if (archMatch[8]) {
        inches += parseFloat(archMatch[8]);
      }
      const total = sign * (feet * 12 + inches);
      return Number.isFinite(total) ? makeReal(total) : null;
    }
    if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(raw)) return null;
    const num = Number(raw);
    return Number.isFinite(num) ? makeReal(num) : null;
  });
  def('VL-STRING-SUBST', (args) => {
    const newStr = asString(args[0] ?? '', 'vl-string-subst');
    const pattern = asString(args[1] ?? '', 'vl-string-subst');
    const str = asString(args[2] ?? '', 'vl-string-subst');
    const startPos = args.length >= 4 && !isNil(args[3]) ? Math.max(0, Math.trunc(asNumber(args[3], 'vl-string-subst'))) : 0;
    const idx = str.indexOf(pattern, startPos);
    if (idx < 0) return str;
    if (str.length - pattern.length + newStr.length > MAX_LISP_STRING_LEN) {
      throw new LispError(`vl-string-subst: result exceeds maximum string length (${MAX_LISP_STRING_LEN})`);
    }
    return str.slice(0, idx) + newStr + str.slice(idx + pattern.length);
  });
  def('VL-PRINC-TO-STRING', (args) => {
    const v = args[0] ?? null;
    return typeof v === 'string' ? v : formatLispValue(v, false);
  });
  def('VL-POSITION', (args) => {
    const target = args[0] ?? null;
    const lst = args[1] ?? null;
    if (!Array.isArray(lst)) return null;
    const eqState = createLispEqualState();
    const idx = lst.findIndex((item) => lispEqual(item, target, undefined, 0, eqState));
    return idx >= 0 ? idx : null;
  });
  // Interactive / host-filesystem stubs in browser sandbox mode
  for (const stub of ['GETPOINT', 'GETREAL', 'GETSTRING', 'GETINT', 'GETKWORD', 'INITGET', 'ENTSEL', 'FINDFILE']) {
    def(stub, () => null);
  }
  def('LOAD', (args) => {
    const fname = args.length > 0 && typeof args[0] === 'string' ? args[0] : formatLispValue(args[0] ?? null);
    if (args.length >= 2) return args[1];
    throw new LispError(`LOAD failed: "${fname}"`);
  });
  def('VL-CATCH-ALL-ERROR-P', (args) => (isCatchError(args[0] ?? null) ? true : null));
  def('VL-CATCH-ALL-ERROR-MESSAGE', (args) => {
    const err = args[0] ?? null;
    if (!isCatchError(err)) throw new LispError('vl-catch-all-error-message: expected catch-all error object.');
    return err.message;
  });

  // Higher-order functions: APPLY & MAPCAR (supports builtins, closures, symbols, AND quoted '(lambda (x) ...)!)
  const lispValueToAst = (val: LispValue): LispAst => {
    if (val === null) return { kind: 'nil' };
    if (val === true) return { kind: 'bool', value: true };
    if (typeof val === 'number') return { kind: 'num', value: val };
    if (isReal(val)) return { kind: 'num', value: val.value, isReal: true };
    if (typeof val === 'string') return { kind: 'str', value: val };
    if (isSymbol(val)) return { kind: 'sym', name: val.__sym };
    if (isDottedPair(val)) return { kind: 'dotted', head: [lispValueToAst(val.car)], tail: lispValueToAst(val.cdr) };
    if (Array.isArray(val)) return { kind: 'list', items: val.map(lispValueToAst) };
    return { kind: 'nil' };
  };
  const resolveCallable = (v: LispValue, ctx: RuntimeCtx, op: string): LispClosure | LispBuiltin => {
    if (isCallable(v)) return v;
    if (isSymbol(v)) {
      const looked = lookupEnv(ctx.globalEnv, v.__sym);
      if (looked && isCallable(looked)) return looked;
    }
    if (Array.isArray(v) && v.length >= 3 && isSymbol(v[0]) && v[0].__sym === 'LAMBDA') {
      const { params, locals } = parseParamSpec(lispValueToAst(v[1]), 'lambda');
      const body = v.slice(2).map(lispValueToAst);
      return { __fn: 'closure', name: 'lambda', params, locals, body, env: ctx.globalEnv };
    }
    throw new LispError(`${op}: not a callable function: ${formatLispValue(v)}`);
  };
  def('APPLY', (args, ctx) => {
    if (args.length !== 2) throw new LispError('apply: expected function and argument list.');
    const fn = resolveCallable(args[0], ctx, 'apply');
    const argList = args[1] === null ? [] : Array.isArray(args[1]) ? args[1] : null;
    if (!argList) throw new LispError('apply: second argument must be a list.');
    return invokeCallable(fn, argList, ctx);
  });
  def('VL-CATCH-ALL-APPLY', (args, ctx) => {
    if (args.length !== 2) return { __vlerr: true, message: 'vl-catch-all-apply: expected function and argument list.' };
    try {
      const fn = resolveCallable(args[0], ctx, 'vl-catch-all-apply');
      const argList = args[1] === null ? [] : Array.isArray(args[1]) ? args[1] : null;
      if (!argList) throw new LispError('vl-catch-all-apply: second argument must be a list.');
      return invokeCallable(fn, argList, ctx);
    } catch (err) {
      return { __vlerr: true, message: err instanceof Error ? err.message : String(err) };
    }
  });
  def('MAPCAR', (args, ctx) => {
    if (args.length < 2) throw new LispError('mapcar: expected function and at least one list.');
    const fn = resolveCallable(args[0], ctx, 'mapcar');
    const lists = args.slice(1).map((a) => (a === null ? [] : Array.isArray(a) ? a : null));
    if (lists.some((l) => l === null)) throw new LispError('mapcar: arguments after function must be lists.');
    const minLen = Math.min(...(lists as LispValue[][]).map((l) => l.length));
    const out: LispValue[] = [];
    for (let i = 0; i < minLen; i++) {
      out.push(invokeCallable(fn, (lists as LispValue[][]).map((l) => l[i]), ctx));
    }
    return out.length > 0 ? out : null;
  });
  def('VL-SORT', (args, ctx) => {
    const lst = args[0] ?? null;
    if (isNil(lst)) return null;
    if (!Array.isArray(lst)) throw new LispError(`vl-sort: expected list, got ${formatLispValue(lst)}`);
    const cmpFn = resolveCallable(args[1] ?? null, ctx, 'vl-sort');
    const copy = [...lst];
    copy.sort((a, b) => (!isNil(invokeCallable(cmpFn, [a, b], ctx)) ? -1 : !isNil(invokeCallable(cmpFn, [b, a], ctx)) ? 1 : 0));
    return copy;
  });
  def('VL-REMOVE-IF', (args, ctx) => {
    const predFn = resolveCallable(args[0] ?? null, ctx, 'vl-remove-if');
    const lst = args[1] ?? null;
    if (isNil(lst)) return null;
    if (!Array.isArray(lst)) throw new LispError(`vl-remove-if: expected list, got ${formatLispValue(lst)}`);
    const kept = lst.filter((item) => isNil(invokeCallable(predFn, [item], ctx)));
    return kept.length > 0 ? kept : null;
  });
  def('VL-REMOVE-IF-NOT', (args, ctx) => {
    const predFn = resolveCallable(args[0] ?? null, ctx, 'vl-remove-if-not');
    const lst = args[1] ?? null;
    if (isNil(lst)) return null;
    if (!Array.isArray(lst)) throw new LispError(`vl-remove-if-not: expected list, got ${formatLispValue(lst)}`);
    const kept = lst.filter((item) => !isNil(invokeCallable(predFn, [item], ctx)));
    return kept.length > 0 ? kept : null;
  });
  def('EVAL', (args, ctx) => {
    const v = args[0] ?? null;
    return evalAst(lispValueToAst(v), ctx.globalEnv, ctx);
  });
  def('ENTDEL', (args, ctx) => {
    if (ctx.doc.activeSpace !== 'model') throw new LispError('entdel: Paper Space is active. Switch to Model Space first.');
    const id = args[0];
    if (typeof id !== 'string') return null;
    const target = ctx.doc.entities.find((e) => e.id === id);
    if (!target) return null;
    if (isEntityLocked(target, ctx.doc)) return null;
    const nextDoc = { ...ctx.doc, entities: ctx.doc.entities.filter((e) => e.id !== id) };
    return applyProtectedDocMutation(ctx, nextDoc, true) ? id : null;
  });

  // Shared layer/linetype/color validators for ENTMAKE, ENTMAKEX & ENTMOD (validates DXF symbol names, auto-creates layers, rejects undefined linetypes!)
  const VALID_LINETYPE_SET = new Set<string>(['BYLAYER', 'BYBLOCK', ...ALL_LINETYPES]);
  const DXF_INVALID_LAYER_RE = /[<>\/\\":;?*|=,`\x00-\x1f]/;
  const isValidDxfLayerName = (name: string): boolean =>
    name.length > 0 && name.length <= 255 && !DXF_INVALID_LAYER_RE.test(name);
  const parseValidatedLinetype = (raw: LispValue, fallback: LinetypeName): LinetypeName | null => {
    if (raw === null || raw === undefined) return fallback;
    if (typeof raw !== 'string') return null;
    const up = raw.trim().toUpperCase();
    if (!up) return fallback;
    return VALID_LINETYPE_SET.has(up) ? (up as LinetypeName) : null;
  };
  const parseColorCode62 = (
    raw: LispValue,
    fallback: string,
  ): { color: string; colorAci?: number; aciNum?: number } | null => {
    if (raw === null || raw === undefined) return { color: fallback };
    if (isNumeric(raw)) {
      const num = asNumber(raw, 'color');
      if (!Number.isInteger(num)) return null;
      const aci = Math.trunc(num);
      if (aci === 0) return { color: 'BYBLOCK', aciNum: 0 };
      if (aci === 256) return { color: 'BYLAYER', aciNum: 256 };
      if (aci >= 1 && aci <= 255) return { color: aciToHex(aci), colorAci: aci, aciNum: aci };
      return null;
    }
    if (typeof raw === 'string') {
      const s = raw.trim();
      const up = s.toUpperCase();
      if (up === 'BYLAYER') return { color: 'BYLAYER', aciNum: 256 };
      if (up === 'BYBLOCK') return { color: 'BYBLOCK', aciNum: 0 };
      if (/^#[0-9A-Fa-f]{6}$/.test(s)) return { color: s };
    }
    return null;
  };
  const parseColorCode420 = (raw: LispValue): { color: string; intVal: number } | null => {
    if (!isNumeric(raw)) return null;
    const num = asNumber(raw, 'color');
    if (!Number.isInteger(num) || num < 0 || num > 0xffffff) return null;
    return { color: dxfTrueColorToHex(num), intVal: num };
  };
  const ensureLayerOnDoc = (
    docIn: CadDocument,
    rawName: string,
  ): { layers: CadDocument['layers']; layerName: string } | null => {
    const trimmed = rawName.trim() || docIn.currentLayer;
    const existing = docIn.layers.find((l) => l.name.toLowerCase() === trimmed.toLowerCase());
    if (existing) return { layers: docIn.layers, layerName: existing.name };
    if (!isValidDxfLayerName(trimmed)) return null;
    const allocatedHandle = allocateUniqueTableHandle(LAYER_HANDLE_PREFIX, { name: trimmed }, docIn.layers);
    const created: Layer = {
      name: trimmed,
      handle: allocatedHandle,
      color: '#e2e8f0',
      linetype: 'CONTINUOUS' as const,
      lineweight: -1,
      visible: true,
      frozen: false,
      locked: false,
      printable: true,
    };
    return { layers: [...docIn.layers, created], layerName: trimmed };
  };

  def('ENTMOD', (args, ctx) => {
    const alist = Array.isArray(args[0]) ? args[0] : null;
    if (!alist) return null;
    const hasCode = (code: number): boolean => alist.some((entry) => lispEqual(lispCar(entry), code));
    const getCode = (code: number): LispValue => {
      for (const entry of alist) {
        if (lispEqual(lispCar(entry), code)) return lispCdr(entry);
      }
      return null;
    };
    const toPt = (v: LispValue): Point2D | null =>
      Array.isArray(v) && v.length >= 2 && isNumeric(v[0]) && isNumeric(v[1])
        ? { x: asNumber(v[0], 'entmod'), y: asNumber(v[1], 'entmod') }
        : null;
    const entId = getCode(-1);
    if (typeof entId !== 'string') return null;
    // Support modifying LAYER and STYLE table records returned by TBLOBJNAME / ENTMAKEX / HANDENT (allowed in Model AND Paper Space!)
    if (entId.toLowerCase().startsWith(LAYER_HANDLE_PREFIX.toLowerCase())) {
      const hit = findLayerByHandle(ctx.doc.layers, entId);
      if (!hit) return null;
      const { layer: origLayer, index: lIdx } = hit;
      const stableHandle = layerHandleOf(origLayer, ctx.doc.layers);
      let nextName = origLayer.name;
      if (hasCode(2)) {
        const raw2 = getCode(2);
        if (typeof raw2 !== 'string') return null;
        const trimmed2 = raw2.trim();
        if (trimmed2 !== origLayer.name) {
          if (origLayer.name === '0' || !isValidDxfLayerName(trimmed2)) return null;
          if (
            trimmed2.toLowerCase() !== origLayer.name.toLowerCase() &&
            ctx.doc.layers.some((l, i) => i !== lIdx && l.name.toLowerCase() === trimmed2.toLowerCase())
          ) {
            return null;
          }
          nextName = trimmed2;
        }
      }
      const origAci = hexToClosestAci(origLayer.color);
      const orig420 = hexToDxfTrueColor(origLayer.color);
      let nextVisible = origLayer.visible;
      let parsedAciAbs: number | null = null;
      if (hasCode(62)) {
        const raw62 = getCode(62);
        if (!isNumeric(raw62)) return null;
        const aci = Math.trunc(asNumber(raw62, 'entmod'));
        if (aci === 0 || Math.abs(aci) > 255) return null;
        nextVisible = aci > 0;
        parsedAciAbs = Math.abs(aci);
      }
      const parsed420 = hasCode(420) ? parseColorCode420(getCode(420)) : null;
      if (hasCode(420) && !parsed420) return null;

      let nextColor = origLayer.color;
      if (parsed420) {
        if (parsedAciAbs !== null && parsedAciAbs !== origAci && parsed420.intVal === orig420) {
          nextColor = aciToHex(parsedAciAbs);
        } else {
          nextColor = parsed420.color;
        }
      } else if (parsedAciAbs !== null) {
        nextColor = aciToHex(parsedAciAbs);
      }
      const nextLt = hasCode(6) ? parseValidatedLinetype(getCode(6), origLayer.linetype) : origLayer.linetype;
      if (!nextLt || nextLt === 'BYLAYER' || (nextLt as string) === 'BYBLOCK') return null;
      let nextFrozen = origLayer.frozen;
      let nextLocked = origLayer.locked;
      if (hasCode(70)) {
        const raw70 = getCode(70);
        if (!isNumeric(raw70)) return null;
        const f = Math.trunc(asNumber(raw70, 'entmod'));
        nextFrozen = (f & 1) !== 0;
        nextLocked = (f & 4) !== 0;
      }
      // AutoCAD forbids freezing the active current layer
      if (nextFrozen && origLayer.name.toLowerCase() === ctx.doc.currentLayer.toLowerCase()) {
        return null;
      }
      const updatedLayer: Layer = {
        ...origLayer,
        name: nextName,
        // Keep table-record handle permanently stable across renames & recreated-name allocations so saved enames & HANDENT stay valid!
        ...(nextName !== origLayer.name || origLayer.handle || stableHandle !== `${LAYER_HANDLE_PREFIX}${nextName}`
          ? { handle: stableHandle }
          : {}),
        color: nextColor,
        visible: nextVisible,
        linetype: nextLt as Exclude<LinetypeName, 'BYLAYER'>,
        frozen: nextFrozen,
        locked: nextLocked,
      };
      const nextLayers = ctx.doc.layers.map((l, i) => (i === lIdx ? updatedLayer : l));
      let nextDoc: CadDocument = { ...ctx.doc, layers: nextLayers };
      if (nextName !== origLayer.name) {
        const oldLower = origLayer.name.toLowerCase();
        const remapLayerName = (nm: string): string => (nm.toLowerCase() === oldLower ? nextName : nm);
        const remapEntity = <T extends CadEntity>(e: T): T => {
          let next: CadEntity = e.layer.toLowerCase() === oldLower ? { ...e, layer: nextName } : e;
          if (next.type === 'insert' && next.attributeOverrides) {
            let changed = false;
            const nextOverrides: NonNullable<typeof next.attributeOverrides> = {};
            for (const [tag, ov] of Object.entries(next.attributeOverrides)) {
              if (ov.layer && ov.layer.toLowerCase() === oldLower) {
                nextOverrides[tag] = { ...ov, layer: nextName };
                changed = true;
              } else {
                nextOverrides[tag] = ov;
              }
            }
            if (changed) next = { ...next, attributeOverrides: nextOverrides };
          }
          return next as T;
        };
        const nextBlocks: CadDocument['blocks'] = {};
        for (const [k, blk] of Object.entries(ctx.doc.blocks)) {
          nextBlocks[k] = {
            ...blk,
            entities: blk.entities.map(remapEntity),
            ...(blk.attDefs
              ? {
                  attDefs: blk.attDefs.map((ad) =>
                    ad.layer && ad.layer.toLowerCase() === oldLower ? { ...ad, layer: nextName } : ad,
                  ),
                }
              : {}),
          };
        }
        nextDoc = {
          ...nextDoc,
          currentLayer: remapLayerName(ctx.doc.currentLayer),
          entities: ctx.doc.entities.map(remapEntity),
          blocks: nextBlocks,
          ...(ctx.doc.layouts
            ? {
                layouts: ctx.doc.layouts.map((lay) => ({
                  ...lay,
                  ...(lay.paperEntities ? { paperEntities: lay.paperEntities.map(remapEntity) } : {}),
                  ...(lay.viewports
                    ? {
                        viewports: lay.viewports.map((vp) => ({
                          ...vp,
                          frozenLayers: vp.frozenLayers.map(remapLayerName),
                        })),
                      }
                    : {}),
                })),
              }
            : {}),
          ...(ctx.doc.layerStates
            ? {
                layerStates: ctx.doc.layerStates.map((ls) => ({
                  ...ls,
                  layers: ls.layers.map((sl) => (sl.name.toLowerCase() === oldLower ? { ...sl, name: nextName } : sl)),
                })),
              }
            : {}),
          ...(ctx.doc.traces
            ? {
                traces: ctx.doc.traces.map((tr) => ({
                  ...tr,
                  entities: tr.entities.map(remapEntity),
                })),
              }
            : {}),
        };
      }
      return applyProtectedDocMutation(ctx, nextDoc, true) ? alist : null;
    }
    if (entId.toLowerCase().startsWith(STYLE_HANDLE_PREFIX.toLowerCase())) {
      const styles = ctx.doc.textStyles ?? [];
      const hit = findStyleByHandle(styles, entId);
      if (!hit) return null;
      const { style: origStyle, index: sIdx } = hit;
      const stableHandle = styleHandleOf(origStyle, styles);
      let nextName = origStyle.name;
      if (hasCode(2)) {
        const raw2 = getCode(2);
        if (typeof raw2 !== 'string') return null;
        const trimmed2 = raw2.trim();
        if (trimmed2 !== origStyle.name) {
          if (origStyle.name.toLowerCase() === 'standard' || !isValidDxfLayerName(trimmed2)) return null;
          if (
            trimmed2.toLowerCase() !== origStyle.name.toLowerCase() &&
            styles.some((s, i) => i !== sIdx && s.name.toLowerCase() === trimmed2.toLowerCase())
          ) {
            return null;
          }
          nextName = trimmed2;
        }
      }
      let nextFont = origStyle.fontFamily;
      if (hasCode(3)) {
        const raw3 = getCode(3);
        if (typeof raw3 !== 'string') return null;
        const fl = raw3.trim().toLowerCase();
        if (fl === 'sans' || fl === 'sans-serif' || fl === 'arial' || fl === 'helvetica') nextFont = 'sans';
        else if (fl === 'mono' || fl === 'monospace' || fl === 'courier' || fl === 'consolas') nextFont = 'mono';
        else if (fl === 'serif' || fl === 'times' || fl === 'times new roman' || fl === 'georgia') nextFont = 'serif';
        else return null;
      }
      let nextHeight = origStyle.height;
      if (hasCode(40)) {
        const raw40 = getCode(40);
        if (!isNumeric(raw40)) return null;
        const h = asNumber(raw40, 'entmod');
        if (h < 0) return null;
        nextHeight = h;
      }
      let nextWf = origStyle.widthFactor;
      if (hasCode(41)) {
        const raw41 = getCode(41);
        if (!isNumeric(raw41)) return null;
        const wf = asNumber(raw41, 'entmod');
        if (wf <= 0) return null;
        nextWf = wf;
      }
      let nextObl = origStyle.obliqueDeg;
      if (hasCode(50)) {
        const raw50 = getCode(50);
        if (!isNumeric(raw50)) return null;
        const deg = (asNumber(raw50, 'entmod') * 180) / Math.PI;
        if (Math.abs(deg) >= 85) return null;
        nextObl = deg;
      }
      const updatedStyle: TextStyle = {
        ...origStyle,
        name: nextName,
        ...(nextName !== origStyle.name || origStyle.handle || stableHandle !== `${STYLE_HANDLE_PREFIX}${nextName}`
          ? { handle: stableHandle }
          : {}),
        fontFamily: nextFont,
        height: nextHeight,
        widthFactor: nextWf,
        obliqueDeg: nextObl,
      };
      const nextStyles = styles.map((s, i) => (i === sIdx ? updatedStyle : s));
      let nextDoc: CadDocument = { ...ctx.doc, textStyles: nextStyles };
      if (nextName !== origStyle.name) {
        const oldLower = origStyle.name.toLowerCase();
        // Restrict strictly to text-style consumers (TEXT, MTEXT, INSERT attributeOverrides) — NEVER corrupt DimensionEntity.styleName (which is a DimStyle)!
        const remapStyleEnt = <T extends CadEntity>(e: T): T => {
          if ((e.type === 'text' || e.type === 'mtext') && e.styleName && e.styleName.toLowerCase() === oldLower) {
            return { ...e, styleName: nextName } as T;
          }
          if (e.type === 'insert' && e.attributeOverrides) {
            let changed = false;
            const nextOverrides: NonNullable<typeof e.attributeOverrides> = {};
            for (const [tag, ov] of Object.entries(e.attributeOverrides)) {
              if (ov.styleName && ov.styleName.toLowerCase() === oldLower) {
                nextOverrides[tag] = { ...ov, styleName: nextName };
                changed = true;
              } else {
                nextOverrides[tag] = ov;
              }
            }
            if (changed) return { ...e, attributeOverrides: nextOverrides } as T;
          }
          return e;
        };
        const nextBlocks: CadDocument['blocks'] = {};
        for (const [k, blk] of Object.entries(ctx.doc.blocks)) {
          nextBlocks[k] = {
            ...blk,
            entities: blk.entities.map(remapStyleEnt),
            ...(blk.attDefs
              ? {
                  attDefs: blk.attDefs.map((ad) =>
                    ad.styleName && ad.styleName.toLowerCase() === oldLower ? { ...ad, styleName: nextName } : ad,
                  ),
                }
              : {}),
          };
        }
        nextDoc = {
          ...nextDoc,
          currentTextStyle:
            ctx.doc.currentTextStyle && ctx.doc.currentTextStyle.toLowerCase() === oldLower
              ? nextName
              : ctx.doc.currentTextStyle,
          entities: ctx.doc.entities.map(remapStyleEnt),
          blocks: nextBlocks,
          ...(ctx.doc.layouts
            ? {
                layouts: ctx.doc.layouts.map((lay) => ({
                  ...lay,
                  ...(lay.paperEntities ? { paperEntities: lay.paperEntities.map(remapStyleEnt) } : {}),
                })),
              }
            : {}),
          ...(ctx.doc.traces
            ? {
                traces: ctx.doc.traces.map((tr) => ({
                  ...tr,
                  entities: tr.entities.map(remapStyleEnt),
                })),
              }
            : {}),
        };
      }
      return applyProtectedDocMutation(ctx, nextDoc, true) ? alist : null;
    }
    if (ctx.doc.activeSpace !== 'model') throw new LispError('entmod: Paper Space is active. Switch to Model Space first.');
    const idx = ctx.doc.entities.findIndex((e) => e.id === entId);
    if (idx < 0) return null;
    const orig = ctx.doc.entities[idx];
    if (isEntityLocked(orig, ctx.doc)) return null;
    const rawLayer = typeof getCode(8) === 'string' ? (getCode(8) as string) : orig.layer;
    const ensured = ensureLayerOnDoc(ctx.doc, rawLayer);
    if (!ensured) return null;
    const { layers: nextLayers, layerName: nextLayer } = ensured;
    const targetLayerObj = nextLayers.find((l) => l.name.toLowerCase() === nextLayer.toLowerCase());
    if (targetLayerObj?.locked) return null;
    const nextLinetype = hasCode(6) ? parseValidatedLinetype(getCode(6), orig.linetype) : orig.linetype;
    if (!nextLinetype) return null;

    // Color resolution: preserve explicit TrueColor (420) across no-op/field edits, honor explicit (62 . n) substitutions, and preserve ACI 255!
    const parsed62 = hasCode(62) ? parseColorCode62(getCode(62), orig.color) : null;
    if (hasCode(62) && !parsed62) return null;
    const parsed420 = hasCode(420) ? parseColorCode420(getCode(420)) : null;
    if (hasCode(420) && !parsed420) return null;

    let nextColor: string = 'BYLAYER';
    let nextColorAci: number | undefined = undefined;
    let nextColorTrueColor: boolean | undefined = undefined;
    if (parsed420) {
      const origNorm = orig.color !== 'BYLAYER' && orig.color !== 'BYBLOCK' ? normalizeHexColor(orig.color) : '';
      const validOrigAci =
        orig.colorAci !== undefined &&
        orig.colorAci >= 1 &&
        orig.colorAci <= 255 &&
        aciToHex(Math.trunc(orig.colorAci)).toLowerCase() === origNorm;
      const origAci =
        orig.color === 'BYBLOCK'
          ? 0
          : orig.color === 'BYLAYER'
            ? 256
            : validOrigAci
              ? Math.trunc(orig.colorAci!)
              : hexToClosestAci(orig.color);
      const orig420 =
        orig.color !== 'BYLAYER' && orig.color !== 'BYBLOCK' ? hexToDxfTrueColor(orig.color) : null;
      if (parsed62 && parsed62.aciNum !== undefined && parsed62.aciNum !== origAci && parsed420.intVal === orig420) {
        nextColor = parsed62.color;
        nextColorAci = parsed62.colorAci;
        nextColorTrueColor = undefined;
      } else {
        nextColor = parsed420.color;
        nextColorAci = undefined;
        nextColorTrueColor = true;
      }
    } else if (parsed62) {
      nextColor = parsed62.color;
      nextColorAci = parsed62.colorAci;
      nextColorTrueColor = undefined;
    }

    const g48 = getCode(48);
    const nextLtscale = isNumeric(g48) && asNumber(g48, 'entmod') > 0 ? asNumber(g48, 'entmod') : orig.ltscale;

    let updated: CadEntity = {
      ...orig,
      layer: nextLayer,
      linetype: nextLinetype,
      color: nextColor,
      colorAci: nextColorAci,
      colorTrueColor: nextColorTrueColor,
      ltscale: nextLtscale,
    };
    const p10 = getCode(10);
    const p11 = getCode(11);
    const g40 = getCode(40);
    const g41 = getCode(41);
    const g42 = getCode(42);
    const g43 = getCode(43);
    const g50 = getCode(50);
    const g51 = getCode(51);
    const g70 = getCode(70);
    const g1 = getCode(1);
    const g2 = getCode(2);

    if (updated.type === 'line') {
      const pt1 = toPt(p10);
      const pt2 = toPt(p11);
      if (pt1) updated = { ...updated, p1: pt1 };
      if (pt2) updated = { ...updated, p2: pt2 };
    } else if (updated.type === 'circle') {
      const c = toPt(p10);
      if (c) updated = { ...updated, center: c };
      if (isNumeric(g40) && asNumber(g40, 'entmod') > 0) updated = { ...updated, radius: asNumber(g40, 'entmod') };
    } else if (updated.type === 'arc') {
      const c = toPt(p10);
      if (c) updated = { ...updated, center: c };
      if (isNumeric(g40) && asNumber(g40, 'entmod') > 0) updated = { ...updated, radius: asNumber(g40, 'entmod') };
      if (isNumeric(g50)) updated = { ...updated, startAngle: asNumber(g50, 'entmod') };
      if (isNumeric(g51)) updated = { ...updated, endAngle: asNumber(g51, 'entmod') };
    } else if (updated.type === 'point') {
      const pt = toPt(p10);
      if (pt) updated = { ...updated, position: pt };
      if (isNumeric(g50)) updated = { ...updated, angle: asNumber(g50, 'entmod') };
    } else if (updated.type === 'text') {
      const pt = toPt(p10);
      if (pt) updated = { ...updated, position: pt };
      if (isNumeric(g40) && asNumber(g40, 'entmod') > 0) updated = { ...updated, height: asNumber(g40, 'entmod') };
      if (typeof g1 === 'string') updated = { ...updated, text: g1 };
      if (isNumeric(g50)) updated = { ...updated, rotation: asNumber(g50, 'entmod') };
    } else if (updated.type === 'mtext') {
      const pt = toPt(p10);
      if (pt) updated = { ...updated, position: pt };
      if (isNumeric(g40) && asNumber(g40, 'entmod') > 0) updated = { ...updated, height: asNumber(g40, 'entmod') };
      if (isNumeric(g41) && asNumber(g41, 'entmod') > 0) updated = { ...updated, width: asNumber(g41, 'entmod') };
      if (typeof g1 === 'string') updated = { ...updated, text: g1 };
      if (isNumeric(g50)) updated = { ...updated, rotation: asNumber(g50, 'entmod') };
    } else if (updated.type === 'polyline') {
      const verts: Array<{ x: number; y: number; bulge?: number }> = [];
      for (const entry of alist) {
        const c = lispCar(entry);
        const v = lispCdr(entry);
        if (lispEqual(c, 10)) {
          const pt = toPt(v);
          if (pt) verts.push({ x: pt.x, y: pt.y });
        } else if (lispEqual(c, 42) && verts.length > 0 && isNumeric(v)) {
          verts[verts.length - 1].bulge = asNumber(v, 'entmod');
        }
      }
      updated = {
        ...updated,
        ...(verts.length >= 2 ? { vertices: verts } : {}),
        ...(isNumeric(g70) ? { closed: (Math.trunc(asNumber(g70, 'entmod')) & 1) === 1 } : {}),
        ...(isNumeric(g43) && asNumber(g43, 'entmod') >= 0 ? { width: asNumber(g43, 'entmod') } : {}),
      };
    } else if (updated.type === 'insert') {
      const pt = toPt(p10);
      updated = {
        ...updated,
        ...(pt ? { position: pt } : {}),
        ...(typeof g2 === 'string' && g2.trim() ? { blockName: g2.trim() } : {}),
        ...(isNumeric(g41) && Math.abs(asNumber(g41, 'entmod')) > 1e-9 ? { scaleX: asNumber(g41, 'entmod') } : {}),
        ...(isNumeric(g42) && Math.abs(asNumber(g42, 'entmod')) > 1e-9 ? { scaleY: asNumber(g42, 'entmod') } : {}),
        ...(isNumeric(g50) ? { rotation: asNumber(g50, 'entmod') } : {}),
      };
    } else if (updated.type === 'ellipse') {
      const pt = toPt(p10);
      if (pt) updated = { ...updated, center: pt };
      const origRatio = updated.rx > 1e-12 ? updated.ry / updated.rx : 1;
      let nextRatio = origRatio;
      if (hasCode(40)) {
        const r40 = isNumeric(g40) ? asNumber(g40, 'entmod') : NaN;
        if (!Number.isFinite(r40) || r40 <= 0 || r40 > 1 + 1e-9) return null;
        nextRatio = Math.min(1, r40);
      }
      if (hasCode(11)) {
        const maj = toPt(p11);
        if (!maj) return null;
        const majLen = Math.hypot(maj.x, maj.y);
        if (majLen <= 1e-9) return null;
        updated = {
          ...updated,
          rx: majLen,
          ry: majLen * nextRatio,
          rotation: Math.atan2(maj.y, maj.x),
        };
      } else if (hasCode(40)) {
        updated = { ...updated, ry: updated.rx * nextRatio };
      }
      if (isNumeric(g41)) updated = { ...updated, startAngle: asNumber(g41, 'entmod') };
      if (isNumeric(g42)) updated = { ...updated, endAngle: asNumber(g42, 'entmod') };
    }
    let nextDoc: CadDocument = {
      ...ctx.doc,
      layers: nextLayers,
      entities: ctx.doc.entities.map((e, i) => (i === idx ? updated : e)),
    };
    const origEnt = ctx.doc.entities[idx];
    if (
      origEnt?.type === 'polyline' &&
      updated.type === 'polyline' &&
      (ctx.doc.constraints ?? []).some((c) => c.entityIds.includes(origEnt.id))
    ) {
      const oldV = origEnt.vertices;
      const newV = updated.vertices;
      const isExactReversal =
        oldV.length >= 2 &&
        oldV.length === newV.length &&
        origEnt.closed === updated.closed &&
        oldV.every((v, vi) => dist(v, newV[oldV.length - 1 - vi]) <= 1e-6);
      if (isExactReversal) {
        nextDoc = remapConstraintsAfterReverse(nextDoc, [origEnt]);
      } else if (oldV.length === newV.length && origEnt.closed === updated.closed && oldV.length >= 2) {
        // O(V) identity fast-path avoids O(V log V) index construction on normal coordinate-preserving edits (e.g. color/layer).
        let isIdentity = true;
        for (let vi = 0; vi < oldV.length; vi++) {
          if (dist(oldV[vi], newV[vi]) > 1e-6) {
            isIdentity = false;
            break;
          }
        }
        if (!isIdentity) {
          // O(V log V) KD-tree match detects non-reversal same-count vertex permutations (e.g. cyclic shift or reorder)
          // without disturbing normal coordinate moves!
          const matchMap = findUniqueVertexMatchMap(oldV, newV, 1e-6);
          if (matchMap.size === oldV.length) {
            let anyReordered = false;
            for (let vi = 0; vi < oldV.length; vi++) {
              if (matchMap.get(vi) !== vi) {
                anyReordered = true;
                break;
              }
            }
            if (anyReordered) {
              nextDoc = remapPolylineConstraintsByGeometryMatch(nextDoc, origEnt, updated, (a, b, inc) =>
                resolveCoincidentPointIndices(a, b, undefined, undefined, undefined, inc),
              );
            }
          }
        }
      }
    }
    return applyProtectedDocMutation(ctx, nextDoc, true) ? alist : null;
  });
  const tableRecordsFor = (tbl: string, docIn: CadDocument): LispValue[][] => {
    if (tbl === 'LAYER') {
      return docIn.layers.map((l) => {
        const aci = hexToClosestAci(l.color);
        return [
          pair(0, 'LAYER'),
          pair(2, l.name),
          pair(70, (l.frozen ? 1 : 0) | (l.locked ? 4 : 0)),
          pair(62, l.visible ? aci : -aci),
          pair(6, l.linetype),
        ];
      });
    }
    if (tbl === 'LTYPE') {
      return ALL_LINETYPES.map((lt) => [pair(0, 'LTYPE'), pair(2, lt), pair(70, 0)]);
    }
    if (tbl === 'STYLE') {
      return (docIn.textStyles ?? []).map((s) => [
        pair(0, 'STYLE'),
        pair(2, s.name),
        pair(40, makeReal(s.height)),
        pair(41, makeReal(s.widthFactor)),
        pair(50, makeReal(((s.obliqueDeg ?? 0) * Math.PI) / 180)),
        pair(3, s.fontFamily),
      ]);
    }
    if (tbl === 'BLOCK') {
      return Object.values(docIn.blocks).map((bk) => [
        pair(0, 'BLOCK'),
        pair(2, bk.name),
        [10, makeReal(bk.basePoint.x), makeReal(bk.basePoint.y)],
      ]);
    }
    if (tbl === 'DIMSTYLE') {
      return (docIn.dimStyles ?? [docIn.dimStyle]).map((ds) => [
        pair(0, 'DIMSTYLE'),
        pair(2, ds.name),
        pair(40, makeReal(ds.scale)),
        pair(140, makeReal(ds.textHeight)),
      ]);
    }
    return [];
  };
  def('TBLSEARCH', (args, ctx) => {
    const tbl = asString(args[0], 'tblsearch').toUpperCase();
    const nm = asString(args[1], 'tblsearch').toLowerCase();
    const records = tableRecordsFor(tbl, ctx.doc);
    for (let idx = 0; idx < records.length; idx++) {
      const rec = records[idx];
      const namePair = rec.find((p) => lispEqual(lispCar(p), 2));
      const recName = namePair ? lispCdr(namePair) : null;
      if (typeof recName === 'string' && recName.toLowerCase() === nm) {
        if (args.length >= 3 && !isNil(args[2])) {
          ctx.tblnextCursors.set(tbl, idx + 1);
        }
        return rec;
      }
    }
    return null;
  });
  def('TBLOBJNAME', (args, ctx) => {
    const tbl = asString(args[0], 'tblobjname').toUpperCase();
    const nm = asString(args[1], 'tblobjname').toLowerCase();
    if (tbl === 'LAYER') {
      const idx = ctx.doc.layers.findIndex((lay) => lay.name.toLowerCase() === nm);
      if (idx < 0) return null;
      const lh = layerHandleOf(ctx.doc.layers[idx], ctx.doc.layers);
      persistDerivedLayerHandle(ctx, idx, lh);
      return lh;
    }
    if (tbl === 'STYLE') {
      const styles = ctx.doc.textStyles ?? [];
      const idx = styles.findIndex((s) => s.name.toLowerCase() === nm);
      if (idx < 0) return null;
      const sh = styleHandleOf(styles[idx], styles);
      persistDerivedStyleHandle(ctx, idx, sh);
      return sh;
    }
    return null;
  });
  def('TBLNEXT', (args, ctx) => {
    const tbl = asString(args[0], 'tblnext').toUpperCase();
    const rewind = args.length >= 2 && !isNil(args[1]);
    const records = tableRecordsFor(tbl, ctx.doc);
    const curIdx = rewind ? 0 : (ctx.tblnextCursors.get(tbl) ?? 0);
    if (curIdx >= records.length) {
      ctx.tblnextCursors.set(tbl, records.length);
      return null;
    }
    ctx.tblnextCursors.set(tbl, curIdx + 1);
    return records[curIdx];
  });

  // System variables: GETVAR & SETVAR
  def('GETVAR', (args, ctx) => {
    const vName = String(args[0] ?? '').trim().toUpperCase();
    const s = ctx.doc.settings;
    switch (vName) {
      case 'CLAYER': return ctx.doc.currentLayer;
      case 'ORTHOMODE': return s.ortho ? 1 : 0;
      case 'GRIDMODE': return s.gridVisible ? 1 : 0;
      case 'SNAPMODE': return s.snapEnabled ? 1 : 0;
      case 'OSMODE': return computeLiveOsmode(s);
      case 'AUTOSNAP': return computeLiveAutosnap(s);
      case 'DYNMODE': return computeLiveDynmode(s);
      case 'LWDISPLAY': return s.showLineweights ? 1 : 0;
      case 'LTSCALE': return makeReal(s.ltscale);
      case 'TEXTSIZE': return makeReal(s.textHeight);
      case 'FILLETRAD': return makeReal(s.filletRadius);
      case 'CHAMFERA': return makeReal(s.chamferDist1);
      case 'CHAMFERB': return makeReal(s.chamferDist2);
      case 'PDMODE': return s.pdmode;
      case 'PDSIZE': return makeReal(s.pdsize);
      case 'LUPREC': return s.precision;
      case 'DIMSCALE': return makeReal(ctx.doc.dimStyle.scale);
      case 'DIMTXT': return makeReal(ctx.doc.dimStyle.textHeight);
      case 'DIMASZ': return makeReal(ctx.doc.dimStyle.arrowSize);
      case 'DIMDEC': return ctx.doc.dimStyle.precision;
      case 'CTAB': return ctx.doc.activeSpace === 'model' ? 'Model' : (ctx.doc.layouts.find((l) => l.id === ctx.doc.activeSpace)?.name ?? 'Layout1');
      case 'DWGNAME': return ctx.doc.name;
      case 'CMDECHO': return s.cmdecho ?? 1;
      default: return null;
    }
  });
  def('SETVAR', (args, ctx) => {
    if (args.length < 2) throw new LispError('setvar: expected variable name and value.');
    const vName = String(args[0] ?? '').trim().toUpperCase();
    const val = args[1];
    const requireNum = (min?: number, max?: number, strictMin = false): number => {
      if (!isNumeric(val)) throw new LispError(`setvar: "${vName}" expects a numeric value, got ${formatLispValue(val)}.`);
      const n = asNumber(val, 'setvar');
      if (min !== undefined && (strictMin ? n <= min : n < min)) {
        throw new LispError(`setvar: "${vName}" value ${n} is out of range.`);
      }
      if (max !== undefined && n > max) {
        throw new LispError(`setvar: "${vName}" value ${n} is out of range.`);
      }
      return n;
    };
    const requireInt = (min?: number, max?: number): number => {
      const n = requireNum(min, max);
      if (!Number.isInteger(n)) {
        throw new LispError(`setvar: "${vName}" expects an integer value, got ${n}.`);
      }
      return Math.trunc(n);
    };
    const patchSettings = (patch: Partial<CadDocument['settings']>) => {
      pushScriptUndoEntry(ctx, ctx.doc);
      ctx.mutationSeq++;
      ctx.doc = { ...ctx.doc, settings: { ...ctx.doc.settings, ...patch } };
    };
    switch (vName) {
      case 'CLAYER': {
        const ln = String(val ?? '').trim();
        const found = ctx.doc.layers.find((l) => l.name.toLowerCase() === ln.toLowerCase());
        if (!found) throw new LispError(`setvar: layer "${ln}" does not exist.`);
        pushScriptUndoEntry(ctx, ctx.doc);
        ctx.mutationSeq++;
        ctx.doc = { ...ctx.doc, currentLayer: found.name };
        return found.name;
      }
      case 'ORTHOMODE': { const n = requireInt(0, 1); patchSettings({ ortho: n !== 0, ...(n !== 0 ? { polar: false } : {}) }); return n; }
      case 'GRIDMODE': { const n = requireInt(0, 1); patchSettings({ gridVisible: n !== 0 }); return n; }
      case 'SNAPMODE': { const n = requireInt(0, 1); patchSettings({ snapEnabled: n !== 0 }); return n; }
      case 'OSMODE': {
        const n = requireInt(0, 32767);
        const suppressed = (n & 16384) !== 0;
        const activeBits = n & 16383;
        patchSettings({
          osmode: n,
          osnapEnabled: !suppressed && activeBits !== 0,
          osnapModes: {
            ...ctx.doc.settings.osnapModes,
            endpoint: (activeBits & 1) !== 0,
            midpoint: (activeBits & 2) !== 0,
            center: (activeBits & 4) !== 0,
            node: (activeBits & 8) !== 0,
            quadrant: (activeBits & 16) !== 0,
            intersection: (activeBits & 32) !== 0,
            insertion: (activeBits & 64) !== 0,
            perpendicular: (activeBits & 128) !== 0,
            tangent: (activeBits & 256) !== 0,
            nearest: (activeBits & 512) !== 0,
            geometricCenter: (activeBits & 1024) !== 0,
            extension: (activeBits & 4096) !== 0,
            parallel: (activeBits & 8192) !== 0,
          },
        });
        return n;
      }
      case 'AUTOSNAP': {
        const n = requireInt(0, 63);
        const polarOn = (n & 8) !== 0;
        patchSettings({ autosnap: n, polar: polarOn, otrack: (n & 16) !== 0, ...(polarOn ? { ortho: false } : {}) });
        return n;
      }
      case 'DYNMODE': {
        const n = requireInt(-3, 3);
        patchSettings({ dynmode: n, dynInput: n > 0 });
        return n;
      }
      case 'LWDISPLAY': { const n = requireInt(0, 1); patchSettings({ showLineweights: n !== 0 }); return n; }
      case 'LTSCALE': { const n = requireNum(0, 1e6, true); patchSettings({ ltscale: n }); return makeReal(ctx.doc.settings.ltscale); }
      case 'TEXTSIZE': { const n = requireNum(0, 1e9, true); patchSettings({ textHeight: n }); return makeReal(ctx.doc.settings.textHeight); }
      case 'FILLETRAD': { const n = requireNum(0, 1e9); patchSettings({ filletRadius: n }); return makeReal(ctx.doc.settings.filletRadius); }
      case 'CHAMFERA': { const n = requireNum(0, 1e9); patchSettings({ chamferDist1: n }); return makeReal(ctx.doc.settings.chamferDist1); }
      case 'CHAMFERB': { const n = requireNum(0, 1e9); patchSettings({ chamferDist2: n }); return makeReal(ctx.doc.settings.chamferDist2); }
      case 'PDMODE': { const n = requireInt(0, 100); patchSettings({ pdmode: n }); return ctx.doc.settings.pdmode; }
      case 'PDSIZE': { const n = requireNum(-1000, 1e6); patchSettings({ pdsize: n }); return makeReal(ctx.doc.settings.pdsize); }
      case 'LUPREC': { const n = requireInt(0, 8); patchSettings({ precision: n }); return ctx.doc.settings.precision; }
      case 'DIMSCALE': {
        const n = requireNum(0, undefined, true);
        pushScriptUndoEntry(ctx, ctx.doc);
        ctx.mutationSeq++;
        ctx.doc = upsertDimStyle(ctx.doc, { ...ctx.doc.dimStyle, scale: n }, true);
        return makeReal(ctx.doc.dimStyle.scale);
      }
      case 'DIMTXT': {
        const n = requireNum(0, undefined, true);
        pushScriptUndoEntry(ctx, ctx.doc);
        ctx.mutationSeq++;
        ctx.doc = upsertDimStyle(ctx.doc, { ...ctx.doc.dimStyle, textHeight: n }, true);
        return makeReal(ctx.doc.dimStyle.textHeight);
      }
      case 'DIMASZ': {
        const n = requireNum(0, undefined, true);
        pushScriptUndoEntry(ctx, ctx.doc);
        ctx.mutationSeq++;
        ctx.doc = upsertDimStyle(ctx.doc, { ...ctx.doc.dimStyle, arrowSize: n }, true);
        return makeReal(ctx.doc.dimStyle.arrowSize);
      }
      case 'DIMDEC': {
        const n = requireInt(0, 8);
        pushScriptUndoEntry(ctx, ctx.doc);
        ctx.mutationSeq++;
        ctx.doc = upsertDimStyle(ctx.doc, { ...ctx.doc.dimStyle, precision: n }, true);
        return ctx.doc.dimStyle.precision;
      }
      case 'CMDECHO': { const n = requireInt(0, 1); patchSettings({ cmdecho: n }); return n; }
      default:
        throw new LispError(`setvar: unknown or read-only system variable "${vName}".`);
    }
  });

  // Database entity creation: ENTMAKE & ENTMAKEX (DXF alist -> CadEntity; validates DXF layer names, TrueColor 420, ACI 1..255 & linetypes!)
  const createEntityFromAlist = (
    alist: LispValue[],
    ctx: RuntimeCtx,
  ): { ent: CadEntity; nextLayers: CadDocument['layers'] } | null => {
    const hasCode = (code: number): boolean => alist.some((entry) => lispEqual(lispCar(entry), code));
    const assocVal = (code: number): LispValue => {
      for (const entry of alist) {
        if (lispEqual(lispCar(entry), code)) return lispCdr(entry);
      }
      return null;
    };
    const numCode = (code: number, fallback: number): number => {
      const v = assocVal(code);
      return isNumeric(v) ? asNumber(v, 'entmake') : fallback;
    };
    const eType = String(assocVal(0) ?? '').toUpperCase();
    const rawLayer = typeof assocVal(8) === 'string' ? (assocVal(8) as string) : ctx.doc.currentLayer;
    const ensured = ensureLayerOnDoc(ctx.doc, rawLayer);
    if (!ensured) return null;
    const { layers: nextLayers, layerName } = ensured;
    const parsed62 = hasCode(62) ? parseColorCode62(assocVal(62), 'BYLAYER') : null;
    if (hasCode(62) && !parsed62) return null;
    const parsed420 = hasCode(420) ? parseColorCode420(assocVal(420)) : null;
    if (hasCode(420) && !parsed420) return null;
    const colorVal = parsed420 ? parsed420.color : parsed62 ? parsed62.color : 'BYLAYER';
    const colorAciVal = parsed420 ? undefined : parsed62?.colorAci;
    const colorTrueColorVal = parsed420 ? true : undefined;
    const ltVal = hasCode(6) ? parseValidatedLinetype(assocVal(6), 'BYLAYER') : 'BYLAYER';
    if (!ltVal) return null;
    const ltscaleVal = numCode(48, 1);
    const base = {
      ...makeBaseProps(ctx.doc),
      layer: layerName,
      color: colorVal,
      ...(colorAciVal !== undefined ? { colorAci: colorAciVal } : {}),
      ...(colorTrueColorVal ? { colorTrueColor: true } : {}),
      linetype: ltVal,
      ...(ltscaleVal > 0 ? { ltscale: ltscaleVal } : {}),
    };
    const toPt = (v: LispValue): Point2D | null =>
      Array.isArray(v) && v.length >= 2 && isNumeric(v[0]) && isNumeric(v[1])
        ? { x: asNumber(v[0], 'entmake'), y: asNumber(v[1], 'entmake') }
        : null;
    let ent: CadEntity | null = null;
    if (eType === 'LINE') {
      const p1 = toPt(assocVal(10));
      const p2 = toPt(assocVal(11));
      if (p1 && p2) ent = { ...base, type: 'line', p1, p2 };
    } else if (eType === 'CIRCLE') {
      const center = toPt(assocVal(10));
      const r = numCode(40, 0);
      if (center && r > 0) ent = { ...base, type: 'circle', center, radius: r };
    } else if (eType === 'ARC') {
      const center = toPt(assocVal(10));
      const r = numCode(40, 0);
      const sa = numCode(50, 0);
      const ea = numCode(51, Math.PI);
      if (center && r > 0) ent = { ...base, type: 'arc', center, radius: r, startAngle: sa, endAngle: ea, clockwise: false };
    } else if (eType === 'POINT') {
      const pos = toPt(assocVal(10));
      const ang = hasCode(50) && isNumeric(assocVal(50)) ? asNumber(assocVal(50), 'entmake') : undefined;
      if (pos) ent = { ...base, type: 'point', position: pos, ...(ang !== undefined ? { angle: ang } : {}) };
    } else if (eType === 'TEXT') {
      const pos = toPt(assocVal(10));
      const text = String(assocVal(1) ?? '');
      const h = numCode(40, ctx.doc.settings.textHeight) || 10;
      const rot = numCode(50, 0);
      if (pos && text) ent = { ...base, type: 'text', position: pos, text, height: h, rotation: rot, align: 'left' };
    } else if (eType === 'MTEXT') {
      const pos = toPt(assocVal(10));
      const text = String(assocVal(1) ?? '');
      const h = numCode(40, ctx.doc.settings.textHeight) || 10;
      const w = numCode(41, Math.max(40, h * 12));
      const rot = numCode(50, 0);
      if (pos && text) {
        ent = {
          ...base,
          type: 'mtext',
          position: pos,
          text,
          height: h,
          width: w > 0 ? w : Math.max(40, h * 12),
          rotation: rot,
          lineSpacing: 1.35,
        };
      }
    } else if (eType === 'ELLIPSE') {
      const center = toPt(assocVal(10));
      const maj = toPt(assocVal(11));
      const ratio = numCode(40, 1);
      if (center && maj && ratio > 0 && ratio <= 1 + 1e-9) {
        const clampedRatio = Math.min(1, ratio);
        const rx = Math.hypot(maj.x, maj.y);
        if (rx > 1e-9) {
          const sa = hasCode(41) && isNumeric(assocVal(41)) ? asNumber(assocVal(41), 'entmake') : undefined;
          const ea = hasCode(42) && isNumeric(assocVal(42)) ? asNumber(assocVal(42), 'entmake') : undefined;
          const isPartial =
            sa !== undefined &&
            ea !== undefined &&
            Math.abs(ea - sa) > 1e-6 &&
            Math.abs(Math.abs(ea - sa) - Math.PI * 2) > 1e-6;
          ent = {
            ...base,
            type: 'ellipse',
            center,
            rx,
            ry: rx * clampedRatio,
            rotation: Math.atan2(maj.y, maj.x),
            ...(isPartial ? { startAngle: sa, endAngle: ea } : {}),
          };
        }
      }
    } else if (eType === 'INSERT') {
      const blkName = typeof assocVal(2) === 'string' ? (assocVal(2) as string).trim() : '';
      const pos = toPt(assocVal(10));
      const sx = numCode(41, 1);
      const sy = numCode(42, 1);
      const rot = numCode(50, 0);
      const matchedBlk = Object.values(ctx.doc.blocks).find((b) => b.name.toLowerCase() === blkName.toLowerCase());
      if (matchedBlk && pos && Math.abs(sx) > 1e-9 && Math.abs(sy) > 1e-9) {
        ent = { ...base, type: 'insert', blockName: matchedBlk.name, position: pos, scaleX: sx, scaleY: sy, rotation: rot };
      }
    } else if (eType === 'LEADER') {
      const pts: Point2D[] = [];
      for (const entry of alist) {
        if (lispEqual(lispCar(entry), 10)) {
          const pt = toPt(lispCdr(entry));
          if (pt) pts.push(pt);
        }
      }
      if (pts.length >= 2) {
        const text = typeof assocVal(1) === 'string' ? (assocVal(1) as string) : '';
        ent = {
          ...base,
          type: 'leader',
          points: pts,
          text,
          textHeight: numCode(40, ctx.doc.settings.textHeight) || 10,
          arrowSize: ctx.doc.dimStyle.arrowSize,
        };
      }
    } else if (eType === 'LWPOLYLINE' || eType === 'POLYLINE') {
      const verts: Array<{ x: number; y: number; bulge?: number }> = [];
      for (const entry of alist) {
        const c = lispCar(entry);
        const v = lispCdr(entry);
        if (lispEqual(c, 10)) {
          const pt = toPt(v);
          if (pt) verts.push({ x: pt.x, y: pt.y });
        } else if (lispEqual(c, 42) && verts.length > 0 && isNumeric(v)) {
          verts[verts.length - 1].bulge = asNumber(v, 'entmake');
        }
      }
      if (verts.length >= 2) {
        const flags = Math.trunc(numCode(70, 0));
        const width = numCode(43, 0);
        ent = {
          ...base,
          type: 'polyline',
          vertices: verts,
          closed: (flags & 1) === 1,
          ...(width > 0 ? { width } : {}),
        };
      }
    }
    return ent ? { ent, nextLayers } : null;
  };
  const tryCreateLayerTableRecord = (
    alist: LispValue[],
    ctx: RuntimeCtx,
  ): { layerName: string; handle: string; nextLayers: CadDocument['layers'] } | null => {
    const getC = (code: number): LispValue => {
      for (const entry of alist) {
        if (lispEqual(lispCar(entry), code)) return lispCdr(entry);
      }
      return null;
    };
    const rawName = typeof getC(2) === 'string' ? (getC(2) as string).trim() : '';
    if (!isValidDxfLayerName(rawName)) return null;
    const raw62 = getC(62);
    let colHex = '#e2e8f0';
    let visible = true;
    if (isNumeric(raw62)) {
      const aci = Math.trunc(asNumber(raw62, 'entmake'));
      if (aci === 0 || Math.abs(aci) > 255) return null;
      if (aci < 0) visible = false;
      colHex = aciToHex(Math.abs(aci));
    }
    const raw420 = getC(420);
    if (raw420 !== null) {
      const p420 = parseColorCode420(raw420);
      if (!p420) return null;
      colHex = p420.color;
    }
    const rawLt = getC(6);
    const ltVal = rawLt !== null ? parseValidatedLinetype(rawLt, 'CONTINUOUS') : 'CONTINUOUS';
    if (!ltVal || ltVal === 'BYLAYER' || (ltVal as string) === 'BYBLOCK') return null;
    const flags = isNumeric(getC(70)) ? Math.trunc(asNumber(getC(70), 'entmake')) : 0;
    const frozen = (flags & 1) !== 0;
    const locked = (flags & 4) !== 0;
    const existingIdx = ctx.doc.layers.findIndex((l) => l.name.toLowerCase() === rawName.toLowerCase());
    if (existingIdx >= 0) return null;
    const allocatedHandle = allocateUniqueTableHandle(LAYER_HANDLE_PREFIX, { name: rawName }, ctx.doc.layers);
    const newLayer: Layer = {
      name: rawName,
      handle: allocatedHandle,
      color: colHex,
      linetype: ltVal as Exclude<LinetypeName, 'BYLAYER'>,
      lineweight: 0.25,
      visible,
      frozen,
      locked,
      printable: rawName.toUpperCase() !== 'DEFPOINTS',
    };
    const nextLayers = [...ctx.doc.layers, newLayer];
    return { layerName: newLayer.name, handle: allocatedHandle, nextLayers };
  };
  def('ENTMAKE', (args, ctx) => {
    if (ctx.doc.activeSpace !== 'model') {
      throw new LispError('entmake: Paper Space is active. Switch to Model Space (MSPACE) first.');
    }
    const alist = Array.isArray(args[0]) ? args[0] : null;
    if (!alist) return null;
    const headEntry = alist.find((entry) => lispEqual(lispCar(entry), 0));
    if (headEntry && String(lispCdr(headEntry) ?? '').toUpperCase() === 'LAYER') {
      const lr = tryCreateLayerTableRecord(alist, ctx);
      if (!lr) return null;
      const nextDoc = { ...ctx.doc, layers: lr.nextLayers };
      return applyProtectedDocMutation(ctx, nextDoc, true) ? alist : null;
    }
    const created = createEntityFromAlist(alist, ctx);
    if (!created) return null;
    const createdLayerObj = created.nextLayers.find((l) => l.name.toLowerCase() === created.ent.layer.toLowerCase());
    if (createdLayerObj?.locked) return null;
    const nextDoc = { ...ctx.doc, layers: created.nextLayers, entities: [...ctx.doc.entities, created.ent] };
    return applyProtectedDocMutation(ctx, nextDoc, true) ? alist : null;
  });
  def('ENTMAKEX', (args, ctx) => {
    if (ctx.doc.activeSpace !== 'model') {
      throw new LispError('entmakex: Paper Space is active. Switch to Model Space (MSPACE) first.');
    }
    const alist = Array.isArray(args[0]) ? args[0] : null;
    if (!alist) return null;
    const headEntry = alist.find((entry) => lispEqual(lispCar(entry), 0));
    if (headEntry && String(lispCdr(headEntry) ?? '').toUpperCase() === 'LAYER') {
      const lr = tryCreateLayerTableRecord(alist, ctx);
      if (!lr) return null;
      const nextDoc = { ...ctx.doc, layers: lr.nextLayers };
      return applyProtectedDocMutation(ctx, nextDoc, true) ? lr.handle : null;
    }
    const created = createEntityFromAlist(alist, ctx);
    if (!created) return null;
    const createdLayerObj = created.nextLayers.find((l) => l.name.toLowerCase() === created.ent.layer.toLowerCase());
    if (createdLayerObj?.locked) return null;
    const nextDoc = { ...ctx.doc, layers: created.nextLayers, entities: [...ctx.doc.entities, created.ent] };
    return applyProtectedDocMutation(ctx, nextDoc, true) ? created.ent.id : null;
  });

  return map;
}

// ---------- EVALUATOR ----------

function invokeCallable(fn: LispClosure | LispBuiltin, args: LispValue[], ctx: RuntimeCtx): LispValue {
  if (fn.__fn === 'builtin') {
    return fn.impl(args, ctx);
  }

  if (ctx.depth + 1 > ctx.maxDepth) {
    throw new LispError(`Maximum recursion depth (${ctx.maxDepth}) exceeded.`);
  }

  const localFrame: EnvFrame = { bindings: new Map(), parent: fn.env };
  for (let i = 0; i < fn.params.length; i++) {
    localFrame.bindings.set(fn.params[i], i < args.length ? args[i] : null);
  }
  for (const loc of fn.locals) {
    if (!localFrame.bindings.has(loc)) {
      localFrame.bindings.set(loc, null);
    }
  }

  ctx.depth++;
  try {
    let result: LispValue = null;
    for (const expr of fn.body) {
      result = evalAst(expr, localFrame, ctx);
    }
    return result;
  } finally {
    ctx.depth--;
  }
}

function parseParamSpec(specAst: LispAst, formName: string): { params: string[]; locals: string[] } {
  if (specAst.kind === 'nil') return { params: [], locals: [] };
  if (specAst.kind !== 'list') {
    throw new LispError(`${formName}: parameter list must be a list.`);
  }
  const params: string[] = [];
  const locals: string[] = [];
  let inLocals = false;
  for (const item of specAst.items) {
    if (item.kind !== 'sym') {
      throw new LispError(`${formName}: parameter names must be symbols.`);
    }
    if (item.name === '/') {
      inLocals = true;
      continue;
    }
    if (inLocals) locals.push(item.name);
    else params.push(item.name);
  }
  return { params, locals };
}

function evalAst(ast: LispAst, env: EnvFrame, ctx: RuntimeCtx): LispValue {
  if (++ctx.steps > ctx.maxSteps) {
    throw new LispError(
      `Execution step limit (${ctx.maxSteps}) exceeded (possible infinite loop).`,
    );
  }
  checkClock(ctx);

  switch (ast.kind) {
    case 'nil':
      return null;
    case 'bool':
      return true;
    case 'num':
      return ast.isReal ? makeReal(ast.value) : ast.value;
    case 'str':
      return ast.value;
    case 'sym': {
      const val = lookupEnv(env, ast.name);
      return val !== undefined ? val : null;
    }
    case 'dotted':
      throw new LispError('Cannot evaluate improper dotted list directly; quote it with \'');
    case 'list': {
      if (ast.items.length === 0) return null;
      const head = ast.items[0];
      const argsAst = ast.items.slice(1);

      if (head.kind === 'sym') {
        switch (head.name) {
          case 'QUOTE':
          case 'FUNCTION': {
            if (argsAst.length !== 1) {
              throw new LispError(`${head.name.toLowerCase()}: expected exactly 1 argument.`);
            }
            return evalQuoted(argsAst[0]);
          }

          case 'SETQ': {
            if (argsAst.length % 2 !== 0) {
              throw new LispError('setq: expected even number of symbol/value arguments.');
            }
            let last: LispValue = null;
            for (let i = 0; i < argsAst.length; i += 2) {
              const symAst = argsAst[i];
              if (symAst.kind !== 'sym') {
                throw new LispError('setq: target must be a symbol.');
              }
              last = evalAst(argsAst[i + 1], env, ctx);
              setEnv(env, symAst.name, last, ctx.globalEnv);
            }
            return last;
          }

          case 'DEFUN': {
            if (argsAst.length < 2 || argsAst[0].kind !== 'sym') {
              throw new LispError('defun: expected (defun name (params...) body...).');
            }
            const fnName = argsAst[0].name;
            const { params, locals } = parseParamSpec(argsAst[1], 'defun');
            const closure: LispClosure = {
              __fn: 'closure',
              name: fnName,
              params,
              locals,
              body: argsAst.slice(2),
              env,
            };
            ctx.globalEnv.bindings.set(fnName, closure);
            if (fnName.startsWith('C:') && fnName.length > 2) {
              ctx.registeredCommands.add(fnName.slice(2));
            }
            return { __sym: fnName };
          }

          case 'LAMBDA': {
            if (argsAst.length < 1) {
              throw new LispError('lambda: expected (lambda (params...) body...).');
            }
            const { params, locals } = parseParamSpec(argsAst[0], 'lambda');
            const closure: LispClosure = {
              __fn: 'closure',
              params,
              locals,
              body: argsAst.slice(1),
              env,
            };
            return closure;
          }

          case 'IF': {
            if (argsAst.length < 2 || argsAst.length > 3) {
              throw new LispError('if: expected 2 or 3 arguments.');
            }
            const condVal = evalAst(argsAst[0], env, ctx);
            if (!isNil(condVal)) {
              return evalAst(argsAst[1], env, ctx);
            }
            return argsAst.length === 3 ? evalAst(argsAst[2], env, ctx) : null;
          }

          case 'COND': {
            for (const clause of argsAst) {
              if (clause.kind !== 'list' || clause.items.length === 0) {
                throw new LispError('cond: each clause must be a non-empty list.');
              }
              const testVal = evalAst(clause.items[0], env, ctx);
              if (!isNil(testVal)) {
                let res: LispValue = testVal;
                for (let i = 1; i < clause.items.length; i++) {
                  res = evalAst(clause.items[i], env, ctx);
                }
                return res;
              }
            }
            return null;
          }

          case 'WHILE': {
            if (argsAst.length < 1) {
              throw new LispError('while: expected condition expression.');
            }
            let last: LispValue = null;
            while (!isNil(evalAst(argsAst[0], env, ctx))) {
              if (++ctx.steps > ctx.maxSteps) {
                throw new LispError(
                  `Execution step limit (${ctx.maxSteps}) exceeded (possible infinite loop).`,
                );
              }
              for (let i = 1; i < argsAst.length; i++) {
                last = evalAst(argsAst[i], env, ctx);
              }
            }
            return last;
          }

          case 'REPEAT': {
            if (argsAst.length < 1) {
              throw new LispError('repeat: expected repeat count.');
            }
            const count = Math.trunc(asNumber(evalAst(argsAst[0], env, ctx), 'repeat'));
            let last: LispValue = null;
            for (let k = 0; k < count; k++) {
              if (++ctx.steps > ctx.maxSteps) {
                throw new LispError(
                  `Execution step limit (${ctx.maxSteps}) exceeded (possible infinite loop).`,
                );
              }
              for (let i = 1; i < argsAst.length; i++) {
                last = evalAst(argsAst[i], env, ctx);
              }
            }
            return last;
          }

          case 'FOREACH': {
            if (argsAst.length < 2 || argsAst[0].kind !== 'sym') {
              throw new LispError('foreach: expected (foreach sym list body...).');
            }
            const varName = argsAst[0].name;
            const listVal = evalAst(argsAst[1], env, ctx);
            if (isNil(listVal)) return null;
            if (!Array.isArray(listVal)) {
              throw new LispError(`foreach: expected list, got ${formatLispValue(listVal)}`);
            }
            const loopFrame: EnvFrame = { bindings: new Map([[varName, null]]), parent: env };
            let last: LispValue = null;
            for (const item of listVal) {
              if (++ctx.steps > ctx.maxSteps) {
                throw new LispError(
                  `Execution step limit (${ctx.maxSteps}) exceeded (possible infinite loop).`,
                );
              }
              loopFrame.bindings.set(varName, item);
              for (let i = 2; i < argsAst.length; i++) {
                last = evalAst(argsAst[i], loopFrame, ctx);
              }
            }
            return last;
          }

          case 'PROGN': {
            let last: LispValue = null;
            for (const expr of argsAst) {
              last = evalAst(expr, env, ctx);
            }
            return last;
          }

          case 'AND': {
            let last: LispValue = true;
            for (const expr of argsAst) {
              last = evalAst(expr, env, ctx);
              if (isNil(last)) return null;
            }
            return last;
          }

          case 'OR': {
            for (const expr of argsAst) {
              const val = evalAst(expr, env, ctx);
              if (!isNil(val)) return val;
            }
            return null;
          }

          case 'NOT': {
            const val = argsAst.length > 0 ? evalAst(argsAst[0], env, ctx) : null;
            return isNil(val) ? true : null;
          }
        }
      }

      // Function call
      const fnVal = evalAst(head, env, ctx);
      if (!isCallable(fnVal)) {
        // (getenv "PATH") or a typo: name the function instead of "nil", like other CAD LISP consoles do.
        if (head.kind === 'sym' && isNil(fnVal)) throw new LispError(`no function definition: ${head.name.toUpperCase()}`);
        throw new LispError(`Not a callable function: ${formatLispValue(fnVal)}`);
      }
      const evaledArgs = argsAst.map((a) => evalAst(a, env, ctx));
      return invokeCallable(fnVal, evaledArgs, ctx);
    }
  }
}

function toLispValue(v: unknown): LispValue {
  if (v === null || v === undefined || v === false) return null;
  if (v === true) return true;
  if (typeof v === 'number' || typeof v === 'string') return v;
  if (Array.isArray(v)) return v.map(toLispValue);
  if (typeof v === 'object') {
    if ('__sym' in v || '__pair' in v || '__ss' in v || '__fn' in v || '__real' in v || '__vlerr' in v) {
      return v as LispValue;
    }
  }
  return String(v);
}

/**
 * Run AutoLISP code safely in a sandboxed pure-TypeScript interpreter (no JS eval())
 * with direct access to Free2dCad commands and entity database queries.
 */
export interface LispRunOptions {
  /**
   * Objects the user selected before running the code (PICKFIRST). Seen by `(ssget)`,
   * `(ssget "I")`, `(ssget "P")` and by commands started with `(command ...)`.
   */
  selection?: Iterable<string>;
  /** Stop the run after this many ms (default SCRIPT_TIME_LIMIT_MS). */
  timeLimitMs?: number;
}

/** Comma is always x,y in LISP, whatever the "Comma on the command line" choice (#252). */
export function runAutoLisp(...args: Parameters<typeof runAutoLispInner>): LispRunResult {
  return withScriptCommaReading(() => runAutoLispInner(...args));
}

function runAutoLispInner(
  code: string,
  doc: CadDocument,
  customEnv?: LispEnv,
  hostHistory?: HostHistoryState,
  options?: LispRunOptions,
): LispRunResult {
  // A file saved with old Mac line endings (CR only) is still one form per line, and a ; comment ends at its line.
  code = code.replace(/\r(?!\n)/g, '\n');
  const pickfirst = new Set<string>();
  if (options?.selection) {
    const live = new Set(doc.entities.map((e) => e.id));
    for (const id of options.selection) if (live.has(id)) pickfirst.add(id);
  }
  const builtins = createBuiltins();
  const builtinKeys = new Set<string>(['PI', 'T', 'NIL']);
  const globalBindings = new Map<string, LispValue>();
  for (const [k, b] of builtins) {
    globalBindings.set(k, b);
    builtinKeys.add(k);
  }
  globalBindings.set('PI', makeReal(Math.PI));
  globalBindings.set('T', true);
  globalBindings.set('NIL', null);

  const globalEnv: EnvFrame = { bindings: globalBindings, parent: null };

  if (customEnv) {
    const entries =
      customEnv instanceof Map ? Array.from(customEnv.entries()) : Object.entries(customEnv);
    for (const [k, v] of entries) {
      let lv = toLispValue(v);
      // Re-attach persisted top-level closures to the fresh global frame so they see new setq/defun bindings!
      if (lv && typeof lv === 'object' && '__fn' in lv && lv.__fn === 'closure' && lv.env.parent === null) {
        lv = { ...lv, env: globalEnv };
      }
      globalBindings.set(k.toUpperCase(), lv);
    }
  }

  const initUndo = hostHistory ? [...hostHistory.undoStack] : [];
  const initRedo = hostHistory ? [...hostHistory.redoStack] : [];

  const prevTblCursors = (customEnv as (LispEnv & { __tblnextCursors?: Map<string, number> }) | undefined)?.__tblnextCursors;

  const ctx: RuntimeCtx = {
    doc,
    initialDoc: doc,
    undoStack: initUndo,
    redoStack: initRedo,
    initialHostUndoLen: initUndo.length,
    hostHistoryProvided: Boolean(hostHistory),
    hostHistoryMutated: false,
    didPushHistory: false,
    undoMetaMutated: false,
    undoGroupStarts: hostHistory?.undoGroupStarts ? [...hostHistory.undoGroupStarts] : [],
    undoMarks: hostHistory?.undoMarks ? [...hostHistory.undoMarks] : [],
    undoControl: hostHistory?.undoControl ?? 'ALL',
    undoAuto: hostHistory?.undoAuto ?? true,
    mutationSeq: 0,
    requestedActions: [],
    requestedHostActions: [],
    selection: new Set<string>(pickfirst),
    prevSelection: new Set<string>(pickfirst),
    activeCmd: null,
    output: [],
    registeredCommands: new Set<string>(),
    globalEnv,
    tblnextCursors: prevTblCursors ? new Map(prevTblCursors) : new Map<string, number>(),
    steps: 0,
    maxSteps: DEFAULT_MAX_STEPS,
    timeLimitMs: options?.timeLimitMs ?? SCRIPT_TIME_LIMIT_MS,
    deadline: clockNow() + (options?.timeLimitMs ?? SCRIPT_TIME_LIMIT_MS),
    nextClockCheck: 0,
    depth: 0,
    maxDepth: DEFAULT_MAX_DEPTH,
  };

  let lastValue: LispValue = null;
  let error: string | undefined;

  const formLines: number[] = [];
  let formIdx = -1;
  try {
    const asts = parseLisp(code, formLines);
    for (const ast of asts) {
      formIdx++;
      lastValue = evalAst(ast, globalEnv, ctx);
    }
    formIdx = -1;
    flushActiveCommand(ctx);
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
    const multiLine = code.includes('\n');
    if (multiLine && formIdx >= 0 && formLines[formIdx] && !/^Line \d+:/.test(error)) {
      error = `Line ${formLines[formIdx]}: ${error}`;
    }
  }

  const persistedEnv = new Map<string, LispValue>() as Map<string, LispValue> & { __tblnextCursors?: Map<string, number> };
  for (const [k, v] of globalBindings.entries()) {
    if (builtinKeys.has(k) && !(customEnv && (customEnv instanceof Map ? customEnv.has(k) : k in customEnv))) {
      continue;
    }
    persistedEnv.set(k, v);
  }
  if (ctx.tblnextCursors.size > 0) {
    Object.defineProperty(persistedEnv, '__tblnextCursors', {
      value: new Map(ctx.tblnextCursors),
      enumerable: false,
      configurable: true,
    });
  }

  const hostActions: HostActionSnapshot[] = ctx.requestedHostActions.map((h) => ({
    action: h.action,
    doc: h.doc,
    keepDirty: h.seq < ctx.mutationSeq,
  }));

  if (
    ctx.hostHistoryProvided &&
    (ctx.undoMetaMutated || (!ctx.undoAuto && ctx.didPushHistory))
  ) {
    ctx.hostHistoryMutated = true;
  }
  const emitUndoMeta = ctx.undoMetaMutated || ctx.hostHistoryMutated;

  return {
    doc: ctx.doc,
    output: ctx.output,
    registeredCommands: Array.from(ctx.registeredCommands),
    ...(ctx.requestedActions.length > 0 ? { requestedActions: ctx.requestedActions } : {}),
    ...(hostActions.length > 0 ? { requestedHostActions: hostActions } : {}),
    ...(ctx.hostHistoryMutated ? { hostHistoryMutated: true, undoStack: ctx.undoStack, redoStack: ctx.redoStack } : {}),
    ...(emitUndoMeta
      ? {
          undoMetaMutated: true,
          undoGroupStarts: ctx.undoGroupStarts,
          undoMarks: ctx.undoMarks,
          undoControl: ctx.undoControl,
          undoAuto: ctx.undoAuto,
        }
      : {}),
    ...(error ? { error } : {}),
    lastValue: unwrapLispValue(lastValue),
    formattedValue: formatLispValue(lastValue),
    env: persistedEnv,
  };
}

/** Neutral trademark-clean alias for Free2dCad's open-source CAD LISP interpreter. */
export const runCadLisp = runAutoLisp;
