import { markTrimmedUndoStack, undoStepsToKeep } from '@core/undoBudget';
import {
  CadDocument,
  COMMAND_CATALOG,
  dashCommandName,
  layersStructurallyEqual,
  preserveViewLayerFlags,
  resolveCommandName,
  routeAndProtectActiveTrace,
  suggestCommands,
  withScriptCommaReading,
  spaceSplitFraction,
  parseAngleExpr,
} from '@core/index';
import { hasCollapsedConstrainedEntity } from '@parametric/index';
import { isPdfClipInput } from '@core/pdfClipText';
import { unavailableCommandHint } from '@core/commandWords';
import {
  ActiveCommandState,
  applyDraftingToggle,
  clearCommandPointModifier,
  CommandActionResult,
  DRAFTING_TOGGLE_COMMANDS,
  handleCommandInput,
  startCommand,
  syncCommandStateWithDoc,
  TEXT_HEIGHT_STEP,
  TEXT_ROTATION_STEP,
} from '../../engine/commandRunner';
import { isAngleInputStep, readTypedAngle } from '../../engine/angleInput';
import { ARRAY_CLI_CMD, scriptArrayPreset, startArrayPrompts } from '../../engine/arrayCommandLine';
import { isDashWord, scriptDashNoOptionsText, scriptDialogStopText } from '@core/scriptDialogStop';
import {
  finalizeScriptDocMutation,
  HostActionSnapshot,
  HostHistoryState,
  LispEnv,
  runAutoLisp,
  SCRIPT_TIME_LIMIT_MS,
  UndoControlMode,
  OBJECTS_FIRST_COMMANDS,
} from './lisp';
import { nextEraseBuffer, restoreErased, type EraseBuffer } from '../../engine/eraseBuffer';
import { SCRIPT_OOPS_NOTHING } from './scriptOops';
import { questionOf, scriptDashCommand, startScriptDashCommand } from '../../engine/scriptDashCommands';
import { keyword } from '../../engine/scriptDashPrompts';
import { scriptFilePickerNotice, scriptWaitingEndText, scriptWaitingText, SCRIPT_FILE_PICKER_ACTIONS } from '@core/scriptAnswerText';

export interface CadScriptResult {
  doc: CadDocument;
  logs: string[];
  commandsExecuted: number;
  /** Commands that ran before the error: the command the error stopped counts only if it changed the drawing. */
  commandsBeforeError?: number;
  /** Host-level action names requested by the script (e.g. 'save', 'dxf', 'dwg', 'svg', 'undo', 'redo') */
  requestedActions?: string[];
  /** Exact document snapshots captured at the moment each host action executed */
  requestedHostActions?: HostActionSnapshot[];
  /** Updated host undo/redo stacks when the script popped entries from hostHistory */
  hostHistoryMutated?: boolean;
  undoStack?: CadDocument[];
  redoStack?: CadDocument[];
  /** Updated persistent UNDO group/mark/control metadata for the host tab */
  undoMetaMutated?: boolean;
  undoGroupStarts?: number[];
  undoMarks?: number[];
  undoControl?: UndoControlMode;
  undoAuto?: boolean;
  /** User-defined AutoLISP c:* commands registered by inline LISP expressions in this script */
  registeredCommands?: string[];
  /** Updated AutoLISP environment after inline LISP expressions */
  lispEnv?: Map<string, unknown>;
  /** What the run left out and why (IMAGEATTACH and other file pickers), in English; the console shows them translated. */
  notices?: string[];
  error?: string;
}

interface ScriptToken {
  value: string;
  quoted: boolean;
  isLisp?: boolean;
  lineIdx: number;
  startCol: number;
}

/**
 * Tokenize an AutoCAD `.scr` script into ordered command/input tokens.
 * - Lines whose first non-whitespace character is `;` are comments (skipped, no Enter emitted).
 * - Whitespace-only lines emit an empty string `""` (Enter / finish command).
 * - Unquoted `;` outside strings/LISP starts an inline comment to end of line.
 * - Quoted `"..."` strings preserve spaces and internal escaped quotes (`\"`).
 * - Balanced top-level `(...)` S-expressions are captured as inline AutoLISP tokens.
 * - Empty quotes `""` emit an empty string `""` (Enter).
 */
/** A space between inputs, as on the command line (also a no-break space pasted from a document or web page). */
const isScriptSpace = (ch: string | undefined): boolean => ch !== undefined && ch !== '\r' && ch !== '\n' && /\s/.test(ch);

function tokenizeScript(scriptText: string): { tokens: ScriptToken[]; lines: string[]; error?: string } {
  // CRLF, LF and old Mac CR-only files all give one script line per line.
  const lines = scriptText.split(/\r\n|\r|\n/);
  const tokens: ScriptToken[] = [];

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    let rawLine = lines[lineIdx];
    const trimmed = rawLine.trim();

    if (trimmed.length === 0) {
      tokens.push({ value: '', quoted: false, lineIdx, startCol: 0 });
      continue;
    }

    if (trimmed.startsWith(';')) {
      continue;
    }

    let i = 0;
    let len = rawLine.length;
    let lineHadToken = false;
    while (i < len) {
      let wsCount = 0;
      while (i < len && isScriptSpace(rawLine[i])) {
        wsCount++;
        i++;
      }
      if (i >= len) {
        // AutoCAD .scr convention: a trailing space at end-of-line acts as Enter!
        if (lineHadToken && wsCount > 0) {
          tokens.push({ value: '', quoted: false, lineIdx, startCol: i });
        }
        break;
      }

      if (rawLine[i] === ';') {
        break;
      }

      // AutoCAD .scr convention: two spaces between tokens (`MOVE L  0,0 10,10`) acts as Enter!
      if (lineHadToken && wsCount >= 2) {
        tokens.push({ value: '', quoted: false, lineIdx, startCol: i });
      }

      // Inline AutoLISP S-expression `(...)`:
      // - When `(` is the FIRST token on its line (`!lineHadToken`), allow multi-line `(defun ...)` expressions
      //   (including `;| ... |;` block comments and `;` inline comments).
      // - When `(` appears MID-LINE (`lineHadToken`, e.g. `TEXT 0,0 5 0 SEE NOTE (REF`), ONLY scan the current line
      //   so an unclosed parenthesis inside a text note NEVER swallows subsequent script commands!
      if (rawLine[i] === '(') {
        const startLineIdx = lineIdx;
        const startCol = i;
        const maxScanLine = lineHadToken ? lineIdx : lines.length - 1;
        let scanLineIdx = lineIdx;
        let scanPos = i;
        let depth = 0;
        let blockCommentDepth = 0;
        let inStr = false;
        let buf = '';
        outer: while (scanLineIdx <= maxScanLine) {
          const scanLine = lines[scanLineIdx];
          while (scanPos < scanLine.length) {
            const ch = scanLine[scanPos];
            if (blockCommentDepth > 0) {
              if (ch === ';' && scanPos + 1 < scanLine.length && scanLine[scanPos + 1] === '|') {
                blockCommentDepth++;
                buf += ';|';
                scanPos += 2;
              } else if (ch === '|' && scanPos + 1 < scanLine.length && scanLine[scanPos + 1] === ';') {
                blockCommentDepth--;
                buf += '|;';
                scanPos += 2;
              } else {
                buf += ch;
                scanPos++;
              }
              continue;
            }
            if (inStr) {
              buf += ch;
              scanPos++;
              if (ch === '\\' && scanPos < scanLine.length) {
                buf += scanLine[scanPos++];
              } else if (ch === '"') {
                inStr = false;
              }
            } else {
              if (ch === ';' && scanPos + 1 < scanLine.length && scanLine[scanPos + 1] === '|') {
                blockCommentDepth++;
                buf += ';|';
                scanPos += 2;
                continue;
              }
              if (ch === ';') {
                // AutoLISP inline comment runs to end of line
                break;
              }
              buf += ch;
              scanPos++;
              if (ch === '"') inStr = true;
              else if (ch === '(') depth++;
              else if (ch === ')') {
                depth--;
                if (depth === 0) break outer;
              }
            }
          }
          if (depth === 0 && blockCommentDepth === 0) break;
          scanLineIdx++;
          scanPos = 0;
          if (scanLineIdx <= maxScanLine) buf += '\n';
        }
        if (depth === 0 && blockCommentDepth === 0) {
          tokens.push({ value: buf, quoted: false, isLisp: true, lineIdx: startLineIdx, startCol });
          lineHadToken = true;
          if (scanLineIdx !== lineIdx) {
            lineIdx = scanLineIdx;
            rawLine = lines[lineIdx];
            len = rawLine.length;
          }
          i = scanPos;
          continue;
        }
        // Only reject an unclosed `(` as a LISP error when it begins the line!
        if (!lineHadToken) {
          return {
            tokens,
            lines,
            error: `Unterminated inline CAD LISP expression starting on script line ${startLineIdx + 1}.`,
          };
        }
      }

      if (rawLine[i] === '"') {
        const startCol = i;
        // A standalone `"` followed by whitespace or end-of-line inside an existing command line (e.g. `TEXT 0,0 5 0 PIPE " DIA`)
        // is a literal inch/ditto mark rather than a quoted-string delimiter!
        if (lineHadToken && (i + 1 >= len || isScriptSpace(rawLine[i + 1]))) {
          tokens.push({ value: '"', quoted: false, lineIdx, startCol });
          i++;
          continue;
        }
        const savedI = i;
        i++;
        let buf = '';
        let closed = false;
        while (i < len) {
          const ch = rawLine[i];
          if (ch === '\\' && i + 1 < len && (rawLine[i + 1] === '"' || rawLine[i + 1] === '\\')) {
            buf += rawLine[i + 1];
            i += 2;
            continue;
          }
          if (ch === '"') {
            closed = true;
            i++;
            break;
          }
          buf += ch;
          i++;
        }
        if (!closed) {
          if (lineHadToken) {
            // Unpaired literal `"` mid-line: preserve as plain unquoted token instead of aborting the script!
            i = savedI + 1;
            let plain = '"';
            while (i < len && !isScriptSpace(rawLine[i]) && rawLine[i] !== ';') {
              plain += rawLine[i++];
            }
            tokens.push({ value: plain, quoted: false, lineIdx, startCol });
            continue;
          }
          return {
            tokens,
            lines,
            error: `Unterminated quoted string on script line ${lineIdx + 1}.`,
          };
        }
        tokens.push({ value: buf, quoted: true, lineIdx, startCol });
        lineHadToken = true;
        continue;
      }

      const startCol = i;
      let buf = '';
      while (
        i < len &&
        !isScriptSpace(rawLine[i]) &&
        rawLine[i] !== ';'
      ) {
        buf += rawLine[i];
        i++;
      }
      if (buf.length > 0) {
        tokens.push({ value: buf, quoted: false, lineIdx, startCol });
        lineHadToken = true;
      }
    }
  }

  return { tokens, lines };
}

const PAPER_SPACE_SAFE_SCRIPT_COMMANDS = new Set([
  'PLOT', 'PUBLISH', 'TILEDPLOT', 'SHEETSET', 'LANGUAGE', 'LAYOUT', 'MVIEW', 'PSPACE', 'MSPACE', 'PAGESETUP',
  'DWGOUT', 'DXFOUT', 'SVGOUT', 'SAVE', 'HELP', 'TEXTSCR', 'GRAPHSCR', 'UNITS', 'LAYER', '-LAYER', 'PROPERTIES', 'CAL',
  'UNDO', 'REDO', 'ZE', 'ZA', 'ZW', 'ZOOM', 'PAN', 'ISOPLANE',
  'ORTHO', 'GRID', 'SNAP', 'POLAR', 'OSNAP', 'OTRACK', 'DYNMODE', 'LWT',
  'LIST', 'COUNT', 'DIST', 'ID', 'AREA', 'VIEW', 'REGEN', 'REDRAW',
  'DIMSTYLE', 'STYLE', 'LAYERSTATE', 'PLOTSTYLE', 'CTB', 'ALIASEDIT', 'CUI',
  'COMPARE', 'DWGCOMPARE', 'DATAEXTRACTION', 'DX',
]);

const TRANSPARENT_SCRIPT_COMMANDS = new Set([
  'ORTHO', 'GRID', 'SNAP', 'POLAR', 'OSNAP', 'OTRACK', 'DYNMODE', 'LWT',
  'ZE', 'ZA', 'ZW', 'ZOOM', 'PAN', 'LAYER', '-LAYER', 'CAL', 'TEXTSCR', 'GRAPHSCR',
]);

const TOGGLE_ARG_RE = /^(ON|OFF|1|0|T|F|TOGGLE)$/i;

function isPlainNumberToken(tok: ScriptToken | undefined): boolean {
  if (!tok || tok.quoted || tok.isLisp) return false;
  return /^[+-]?(\d+\.?\d*|\.\d+)$/.test(tok.value.trim());
}

/** A plain number or a calculation in degrees (45-1/2), for TEXT's rotation argument. */
function isAngleToken(tok: ScriptToken | undefined): boolean {
  if (!tok || tok.quoted || tok.isLisp) return false;
  return isPlainNumberToken(tok) || (/^[+-]?[\d.(]/.test(tok.value.trim()) && parseAngleExpr(tok.value) !== null);
}

function unwrapScriptLispValue(v: unknown): unknown {
  if (v && typeof v === 'object' && '__real' in v && typeof (v as unknown as { value?: unknown }).value === 'number') {
    return (v as unknown as { value: number }).value;
  }
  if (Array.isArray(v)) return v.map(unwrapScriptLispValue);
  return v;
}

function formatScriptLispFeed(raw: unknown): string | null {
  const val = unwrapScriptLispValue(raw);
  if (typeof val === 'number' && Number.isFinite(val)) return String(val);
  if (typeof val === 'string') return val;
  if (
    Array.isArray(val) &&
    val.length >= 2 &&
    typeof val[0] === 'number' &&
    Number.isFinite(val[0]) &&
    typeof val[1] === 'number' &&
    Number.isFinite(val[1])
  ) {
    return `${val[0]},${val[1]}`;
  }
  return null;
}

/** The English error when Enter (a line end) or the end of the script ends a draw command that drew nothing. */
export function scriptEndWaitingText(cmd: string): string {
  return `${cmd} ended without drawing anything because it was still waiting for input. Add the missing value to this line.`;
}

/** A draw command (LINE, CIRCLE, RECTANG …): ending it without a new object is never what a script meant. */
const isDrawCommand = (name: string): boolean => COMMAND_CATALOG.some((c) => c.name === name && c.category === 'draw');

/** The English error when a script line starts a command while the previous one still waits for input. */
export function scriptStillWaitingText(cmd: string, word: string): string {
  return `${cmd} is still waiting for input, so "${word}" was read as part of it. Put an empty line before "${word}" to end ${cmd}.`;
}

function unknownCommandMessage(token: string, lispNames: Iterable<string>): string {
  // A word for something Desk2D does not have names the closest thing that does the same, never a look-alike.
  const hint = unavailableCommandHint(token);
  if (hint) return `Unknown command "${token}". ${hint}`;
  const sugg = suggestCommands(token, lispNames);
  return `Unknown command "${token}".${sugg.length ? ` Did you mean ${sugg.join(' or ')}?` : ''}`;
}

/** Where a running script is: the script line of the next input, out of all lines (as numbered in the editor). */
export interface ScriptProgress {
  line: number;
  total: number;
}

/** The error of a run stopped with Esc or Stop; the runner puts "Line N: " in front (the first line that did not run). */
export const SCRIPT_STOPPED_MESSAGE = 'Stopped by the user before this line.';

/**
 * Execute an AutoCAD `.scr` batch script against Free2dCad's command engine, in one go.
 * A comma is always x,y here, whatever the "Comma on the command line" choice (#252).
 * A .scr has no loops, so it always runs to its end; only LISP inside it is stopped after `timeLimitMs`
 * per expression (script-lang-koersel-01).
 */
export function runCadScript(...args: Parameters<typeof runCadScriptSteps>): CadScriptResult {
  return withScriptCommaReading(() => {
    const steps = runCadScriptSteps(...args);
    let step = steps.next();
    while (!step.done) step = steps.next(false);
    return step.value;
  });
}

export interface CadScriptRunOptions {
  hostHistory?: HostHistoryState;
  lispEnv?: LispEnv;
  /** Objects selected before the script ran (PICKFIRST). */
  selection?: Iterable<string>;
  /** Command shortcuts in effect (ALIASEDIT / drawing aliases). */
  aliases?: Record<string, string>;
  /** Limit for each LISP expression in the script (default SCRIPT_TIME_LIMIT_MS). */
  lispTimeLimitMs?: number;
}

/** A script run that can be carried out in slices, so the app keeps drawing the screen and can take a Stop. */
export interface CadScriptJob {
  /** Run for about `budgetMs` (checked between two inputs). Returns the result once the script has ended. */
  runFor(budgetMs: number): CadScriptResult | null;
  /** The line the run has reached. */
  readonly progress: ScriptProgress;
  /** Stop at the next point between two commands; what ran is kept, as after an error. */
  requestStop(): void;
}

const clockNow = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/** Start a .scr run that the caller drives slice by slice (same steps and result as `runCadScript`). */
export function startCadScript(scriptText: string, doc: CadDocument, opts: CadScriptRunOptions = {}): CadScriptJob {
  const steps = runCadScriptSteps(scriptText, doc, opts.hostHistory, opts.lispEnv, opts.selection, opts.aliases, opts.lispTimeLimitMs);
  let result: CadScriptResult | null = null;
  let stop = false;
  let progress: ScriptProgress = { line: 0, total: 0 };
  return {
    get progress() {
      return progress;
    },
    requestStop() {
      stop = true;
    },
    runFor(budgetMs: number) {
      if (result) return result;
      return withScriptCommaReading(() => {
        const end = clockNow() + budgetMs;
        for (;;) {
          const step = steps.next(stop);
          if (step.done) {
            result = step.value;
            progress = { line: progress.total, total: progress.total };
            return result;
          }
          progress = step.value;
          if (clockNow() >= end) return null;
        }
      });
    },
  };
}

/** Run a .scr in slices of about `sliceMs`, pausing between them (default: one macrotask). */
export async function runCadScriptInSlices(
  scriptText: string,
  doc: CadDocument,
  opts: CadScriptRunOptions & {
    sliceMs?: number;
    onProgress?: (p: ScriptProgress) => void;
    shouldStop?: () => boolean;
    pause?: () => Promise<void>;
  } = {},
): Promise<CadScriptResult> {
  const job = startCadScript(scriptText, doc, opts);
  const pause = opts.pause ?? (() => new Promise<void>((r) => setTimeout(r, 0)));
  for (;;) {
    if (opts.shouldStop?.()) job.requestStop();
    const res = job.runFor(opts.sliceMs ?? 40);
    if (res) return res;
    opts.onProgress?.(job.progress);
    await pause();
  }
}

/**
 * The script engine as steps: it yields where it is before each input and receives `true` when the user asked to
 * stop. A stop takes effect only between two commands, so no command is left half-done.
 */
function* runCadScriptSteps(
  scriptText: string,
  doc: CadDocument,
  hostHistory?: HostHistoryState,
  initialLispEnv?: LispEnv,
  /** Objects selected before the script ran (PICKFIRST): used by MOVE/COPY/ERASE etc. and `(ssget "I")`. */
  initialSelection?: Iterable<string>,
  /** Command shortcuts in effect (ALIASEDIT / drawing aliases), applied to command words like on the command line. */
  aliases?: Record<string, string>,
  /** Stop each LISP expression in the script after this many ms; default SCRIPT_TIME_LIMIT_MS. */
  timeLimitMs: number = SCRIPT_TIME_LIMIT_MS,
): Generator<ScriptProgress, CadScriptResult, boolean | undefined> {
  const { tokens, lines, error: lexError } = tokenizeScript(scriptText);
  if (lexError) {
    return { doc, logs: [], commandsExecuted: 0, error: lexError };
  }

  let currentDoc = doc;
  /** The drawing when the command that is still waiting for input started (null when no command waits). */
  let openCmdStartDoc: CadDocument | null = null;
  const undoStack: CadDocument[] = hostHistory ? [...hostHistory.undoStack] : [];
  const redoStack: CadDocument[] = hostHistory ? [...hostHistory.redoStack] : [];
  const initialHostUndoLen = undoStack.length;
  const hostHistoryProvided = Boolean(hostHistory);
  let hostHistoryMutated = false;
  let didPushHistory = false;
  let undoMetaMutated = false;
  const undoGroupStarts: number[] = hostHistory?.undoGroupStarts ? [...hostHistory.undoGroupStarts] : [];
  const undoMarks: number[] = hostHistory?.undoMarks ? [...hostHistory.undoMarks] : [];
  let undoControl: UndoControlMode = hostHistory?.undoControl ?? 'ALL';
  let undoAuto: boolean = hostHistory?.undoAuto ?? true;
  const registeredCommands = new Set<string>();
  let lispEnv: Map<string, unknown> =
    initialLispEnv instanceof Map
      ? new Map(initialLispEnv)
      : initialLispEnv
        ? new Map(Object.entries(initialLispEnv))
        : new Map<string, unknown>();
  const initTblCursors = (initialLispEnv as (LispEnv & { __tblnextCursors?: Map<string, number> }) | undefined)?.__tblnextCursors;
  if (initTblCursors) {
    Object.defineProperty(lispEnv, '__tblnextCursors', {
      value: new Map(initTblCursors),
      enumerable: false,
      configurable: true,
    });
  }
  let mutationSeq = 0;
  const requestedActions: string[] = [];
  const requestedHostActionsRaw: Array<{ action: string; doc: CadDocument; seq: number; payload?: unknown }> = [];
  const notices: string[] = [];
  let activeState: ActiveCommandState | null = null;
  const suspendedStack: ActiveCommandState[] = [];
  // OOPS in the script brings back what the latest ERASE of the same script took away (erase-oops-alt).
  let eraseBuffer: EraseBuffer | null = null;
  const liveIds = initialSelection ? new Set(doc.entities.map((e) => e.id)) : null;
  let selection = new Set<string>(initialSelection ? [...initialSelection].filter((id) => liveIds!.has(id)) : []);
  let prevSelection = new Set<string>(selection);
  const logs: string[] = [];
  let commandsExecuted = 0;
  let error: string | undefined;

  const isSameDocAsInitial = (cand: CadDocument): boolean =>
    cand === doc ||
    (cand.entities === doc.entities &&
      cand.layers === doc.layers &&
      cand.blocks === doc.blocks &&
      cand.traces === doc.traces &&
      cand.layouts === doc.layouts &&
      cand.constraints === doc.constraints &&
      cand.settings === doc.settings &&
      cand.dimStyle === doc.dimStyle &&
      cand.currentLayer === doc.currentLayer);

  const SCRIPT_MAX_OPEN_GROUP_HISTORY = 10000;

  const shiftAndPruneIndices = (arr: number[], droppedFromFront: number, maxLen: number) => {
    const next: number[] = [];
    for (const idx of arr) {
      const shifted = idx - droppedFromFront;
      if (shifted >= 0 && shifted <= maxLen) next.push(shifted);
    }
    arr.length = 0;
    arr.push(...next);
  };

  const capUndoStack = () => {
    if (undoControl === 'NONE') {
      undoStack.length = 0;
      undoGroupStarts.length = 0;
      undoMarks.length = 0;
      return;
    }
    if (undoGroupStarts.length > 0) {
      const outerStart = undoGroupStarts[0];
      const maxLen = Math.max(SCRIPT_MAX_OPEN_GROUP_HISTORY, outerStart + 2);
      if (undoStack.length > maxLen) {
        const trimStart = outerStart + 1;
        const dropped = Math.min(undoStack.length - maxLen, Math.max(0, undoStack.length - trimStart - 1));
        if (dropped > 0) {
          undoStack.splice(trimStart, dropped);
          for (let i = 1; i < undoGroupStarts.length; i++) {
            if (undoGroupStarts[i] > outerStart) {
              undoGroupStarts[i] = Math.max(trimStart, undoGroupStarts[i] - dropped);
            }
          }
          const nextMarks: number[] = [];
          for (const m of undoMarks) {
            if (m <= outerStart) nextMarks.push(m);
            else if (m >= trimStart + dropped) nextMarks.push(m - dropped);
          }
          undoMarks.length = 0;
          undoMarks.push(...nextMarks);
        }
      }
      return;
    }
    // The same memory-based limit as the app's own Undo (at least 80 steps), so a script never cuts it shorter.
    const maxLen = undoControl === 'ONE' ? 1 : undoStepsToKeep(undoStack);
    if (undoStack.length > maxLen) {
      const dropped = undoStack.length - maxLen;
      undoStack.splice(0, dropped);
      if (undoControl !== 'ONE') markTrimmedUndoStack(undoStack);
      shiftAndPruneIndices(undoGroupStarts, dropped, undoStack.length);
      shiftAndPruneIndices(undoMarks, dropped, undoStack.length);
    }
  };

  const pushUndoSnapshot = (prev: CadDocument, clearRedo = true) => {
    didPushHistory = true;
    if (undoControl === 'NONE') {
      undoGroupStarts.length = 0;
      undoMarks.length = 0;
      if (clearRedo) redoStack.length = 0;
      return;
    }
    undoStack.push(prev);
    capUndoStack();
    if (clearRedo) redoStack.length = 0;
  };

  const applyUndoOrRedo = (dir: 'undo' | 'redo'): boolean => {
    const stack = dir === 'undo' ? undoStack : redoStack;
    if (stack.length === 0) {
      if (hostHistoryProvided) {
        logs.push(dir === 'undo' ? 'Nothing to undo.' : 'Nothing to redo.');
        return false;
      }
      requestedActions.push(dir);
      requestedHostActionsRaw.push({ action: dir, doc: currentDoc, seq: mutationSeq });
      return false;
    }
    const target = stack[stack.length - 1];
    if (currentDoc.activeTraceId) {
      const altersBaseOrExitsTrace =
        target.entities !== currentDoc.entities ||
        !layersStructurallyEqual(target.layers, currentDoc.layers) ||
        target.blocks !== currentDoc.blocks ||
        !(target.traces?.some((t) => t.id === currentDoc.activeTraceId));
      if (altersBaseOrExitsTrace) {
        logs.push(`TRACE mode active: base drawing is protected (read-only). Exit Trace to ${dir} base-model edits.`);
        return false;
      }
    }
    stack.pop();
    if (dir === 'undo') {
      redoStack.push(currentDoc);
      const keepRedo = undoStepsToKeep(redoStack);
      if (redoStack.length > keepRedo) redoStack.splice(0, redoStack.length - keepRedo);
      shiftAndPruneIndices(undoGroupStarts, 0, undoStack.length);
      shiftAndPruneIndices(undoMarks, 0, undoStack.length);
    } else {
      pushUndoSnapshot(currentDoc, false);
    }
    const preserveView =
      Boolean(currentDoc.activeTraceId) ||
      (layersStructurallyEqual(target.layers, currentDoc.layers) &&
        (target.entities !== currentDoc.entities ||
          target.traces !== currentDoc.traces ||
          target.blocks !== currentDoc.blocks ||
          target.layouts !== currentDoc.layouts ||
          target.constraints !== currentDoc.constraints));
    const candidateDoc: CadDocument = {
      ...target,
      layers: preserveView ? preserveViewLayerFlags(target.layers, currentDoc.layers) : target.layers,
      activeTraceId: currentDoc.activeTraceId ?? null,
      camera: currentDoc.camera,
      settings: currentDoc.settings,
      activeSpace:
        currentDoc.activeSpace === 'model' || target.layouts.some((l) => l.id === currentDoc.activeSpace)
          ? currentDoc.activeSpace
          : 'model',
      tiledVports: currentDoc.tiledVports,
    };
    currentDoc = isSameDocAsInitial(candidateDoc) ? doc : candidateDoc;
    mutationSeq++;
    if (hostHistoryProvided && (dir === 'redo' || undoStack.length < initialHostUndoLen)) {
      hostHistoryMutated = true;
    }
    logs.push(dir === 'undo' ? 'UNDO: Reverted previous change.' : 'REDO: Restored change.');
    return true;
  };

  const applyResult = (result: CommandActionResult, sourceCmdName?: string) => {
    let res = result;
    if (res.exportAction === 'oops') {
      // The host's OOPS cannot see this script's erases: restore them here, or say why there is nothing to restore.
      const { exportAction: _oops, ...rest } = res;
      const buffer = eraseBuffer;
      if (!buffer) {
        res = { ...rest, logs: [...(rest.logs ?? []), SCRIPT_OOPS_NOTHING] };
      } else {
        const restored = restoreErased(currentDoc, buffer);
        eraseBuffer = null;
        res = { ...rest, docPatch: () => restored.doc, pushUndo: true, logs: [...(rest.logs ?? []), restored.log] };
      }
    }
    const before = currentDoc;
    const startedIdle = activeState === null;
    let blockedByTrace = false;
    if (res.undoRedo === 'undo') {
      applyUndoOrRedo('undo');
    } else if (res.undoRedo === 'redo') {
      applyUndoOrRedo('redo');
    } else if (res.docPatch) {
      const prev = currentDoc;
      const next = res.docPatch(currentDoc);
      if (next !== prev) {
        const traceRes = routeAndProtectActiveTrace(prev, next);
        if (traceRes.blockedBaseEdit) {
          blockedByTrace = true;
          logs.push('TRACE mode active: base drawing is protected (read-only). Exit Trace to edit base geometry.');
        } else {
          const finalDoc = finalizeScriptDocMutation(prev, traceRes.doc);
          if (finalDoc === prev && traceRes.doc !== prev) {
            blockedByTrace = true;
            logs.push(
              hasCollapsedConstrainedEntity(prev, traceRes.doc, false)
                ? 'Edit rejected: constrained geometry cannot collapse to zero length or radius.'
                : 'Edit rejected: constrained geometry could not be satisfied.',
            );
          } else {
            if (res.pushUndo !== false) {
              pushUndoSnapshot(prev);
              mutationSeq++;
            }
            currentDoc = finalDoc;
          }
        }
      }
    }
    if (!blockedByTrace && res.logs && res.logs.length > 0) logs.push(...res.logs);
    if (!blockedByTrace) eraseBuffer = nextEraseBuffer(before, eraseBuffer, res);
    if (!blockedByTrace && res.selection) {
      if (res.selection.size > 0) prevSelection = new Set(res.selection);
      selection = res.selection;
    }
    // In AutoCAD scripts, completed commands populate Previous (`P`) without leaving a pickfirst
    // selection that would prematurely consume the next command's "Select objects:" prompt
    // (only `SELECTALL` carries pickfirst directly into the next command).
    if (res.nextState === null && sourceCmdName !== 'SELECTALL') {
      selection = new Set();
    }
    if (res.exportAction) {
      requestedActions.push(res.exportAction);
      const payload = res.exportAction === 'plotPdf' ? res.plotRequest : res.exportAction === 'wblock' ? res.wblockRequest : undefined;
      requestedHostActionsRaw.push({ action: res.exportAction, doc: currentDoc, seq: mutationSeq, ...(payload ? { payload } : {}) });
    }
    if (!blockedByTrace || res.nextState === null) {
      activeState = syncCommandStateWithDoc(res.nextState, currentDoc);
    } else if (activeState?.pointModifier) {
      activeState = clearCommandPointModifier(activeState);
    }
    if (activeState === null && suspendedStack.length > 0) {
      activeState = suspendedStack.pop()!;
    }
    if (activeState === null) openCmdStartDoc = null;
    else if (startedIdle) openCmdStartDoc = before;
  };

  let errTokIdx = -1;
  const totalLines = lines.length;
  /** What follows token `at` on the same script line, as written (for a dash word that takes no options). */
  const restOfLine = (at: number): string => {
    const parts: string[] = [];
    for (let j = at + 1; j < tokens.length && tokens[j].lineIdx === tokens[at].lineIdx; j++) {
      if (tokens[j].value.trim() !== '') parts.push(tokens[j].value);
    }
    return parts.join(' ');
  };
  /** The command and input that opened a dialog in the middle of a command: "HATCH S", or "BLOCK" after Enter. */
  const midCommandWord = (state: ActiveCommandState, input: string): string =>
    `${state.name.replace(/_PICK$/, '')} ${input.trim()}`.trim();
  for (let i = 0; i < tokens.length; i++) {
    errTokIdx = i;
    // A .scr cannot loop, so there is no step or time limit: it runs to its end (script-lang-koersel-01).
    const stopAsked = yield { line: tokens[i].lineIdx + 1, total: totalLines };
    // Only between commands, so no command is left half-done; what ran so far is kept, as after an error.
    if (stopAsked && activeState === null && suspendedStack.length === 0) {
      error = SCRIPT_STOPPED_MESSAGE;
      break;
    }

    const tok = tokens[i];
    let token = tok.value;

    // Inline AutoLISP evaluation (persists lispEnv & undo marks/groups across lines AND feeds return value to active commands!)
    if (tok.isLisp) {
      const lispHist =
        hostHistoryProvided || undoStack.length > 0 || redoStack.length > 0 || undoGroupStarts.length > 0 || undoMarks.length > 0 || undoControl !== 'ALL' || !undoAuto
          ? { undoStack, redoStack, undoGroupStarts, undoMarks, undoControl, undoAuto }
          : undefined;
      const lispRes = runAutoLisp(token, currentDoc, lispEnv, lispHist, { selection, timeLimitMs });
      if (lispRes.error) {
        error = `CAD LISP Error: ${lispRes.error}`;
        break;
      }
      lispEnv = lispRes.env;
      for (const rc of lispRes.registeredCommands) registeredCommands.add(rc);
      if (lispRes.output.length > 0) logs.push(...lispRes.output);
      if (lispRes.undoMetaMutated) {
        undoMetaMutated = true;
        if (lispRes.undoGroupStarts) {
          undoGroupStarts.length = 0;
          undoGroupStarts.push(...lispRes.undoGroupStarts);
        }
        if (lispRes.undoMarks) {
          undoMarks.length = 0;
          undoMarks.push(...lispRes.undoMarks);
        }
        if (lispRes.undoControl) undoControl = lispRes.undoControl;
        if (lispRes.undoAuto !== undefined) undoAuto = lispRes.undoAuto;
      }
      if (lispRes.hostHistoryMutated && lispRes.undoStack && lispRes.redoStack) {
        undoStack.length = 0;
        undoStack.push(...lispRes.undoStack);
        redoStack.length = 0;
        redoStack.push(...lispRes.redoStack);
        didPushHistory = true;
        if (hostHistoryProvided) hostHistoryMutated = true;
        currentDoc = isSameDocAsInitial(lispRes.doc) ? doc : lispRes.doc;
        mutationSeq++;
      } else if (lispRes.doc !== currentDoc) {
        pushUndoSnapshot(currentDoc);
        mutationSeq++;
        currentDoc = lispRes.doc;
      }
      if (lispRes.requestedActions && lispRes.requestedActions.length > 0) {
        requestedActions.push(...lispRes.requestedActions);
      }
      if (lispRes.requestedHostActions && lispRes.requestedHostActions.length > 0) {
        for (const ha of lispRes.requestedHostActions) {
          requestedHostActionsRaw.push({ action: ha.action, doc: ha.doc, seq: ha.keepDirty ? -1 : mutationSeq });
        }
      }
      // If a command is currently waiting for input (e.g. `CIRCLE 0,0 (* 2 5)`), feed non-nil LISP return value into it!
      if (activeState !== null && lispRes.lastValue !== null && lispRes.lastValue !== undefined) {
        let feed: string | null = null;
        if (typeof lispRes.lastValue === 'number' && Number.isFinite(lispRes.lastValue)) {
          feed = String(lispRes.lastValue);
        } else if (typeof lispRes.lastValue === 'string') {
          feed = lispRes.lastValue;
        } else if (
          Array.isArray(lispRes.lastValue) &&
          lispRes.lastValue.length >= 2 &&
          typeof lispRes.lastValue[0] === 'number' &&
          typeof lispRes.lastValue[1] === 'number'
        ) {
          feed = `${lispRes.lastValue[0]},${lispRes.lastValue[1]}`;
        }
        if (feed !== null) {
          const cur: ActiveCommandState = activeState;
          const cmdRes = handleCommandInput(cur, feed, currentDoc, null, 5, prevSelection);
          if (cmdRes.openDialog) {
            error = scriptDialogStopText(midCommandWord(cur, feed), cmdRes.openDialog);
            break;
          }
          const inv = cmdRes.logs?.some((l) => l.startsWith('Invalid input'));
          applyResult(cmdRes, cur.name);
          if (inv) {
            const invalidLine = cmdRes.logs?.find((l) => l.startsWith('Invalid input'));
            // Shown once, as the error, not again as an output line.
            const at = invalidLine ? logs.lastIndexOf(invalidLine) : -1;
            if (at >= 0) logs.splice(at, 1);
            error = invalidLine ?? `Invalid input "${feed}".`;
            break;
          }
          continue;
        }
      }
      commandsExecuted++;
      continue;
    }

    if (activeState === null) {
      if (token.trim() === '') {
        continue;
      }
      // A command word may be a user shortcut (e.g. HUL → CIRCLE), exactly as typed on the command line.
      const aliasKey = token.trim().toUpperCase().replace(/^'?[_.]*/, '');
      // Same order as the command line: a loaded LISP command of that name wins over a shortcut.
      // A "." prefix (".LINE", "_.LINE") forces the built-in command, so it never uses a shortcut.
      const forcedBuiltin = /^'?_?\./.test(token.trim());
      const aliasHit = forcedBuiltin || lispEnv.has(`C:${aliasKey}`) ? undefined : aliases?.[aliasKey];
      if (aliasHit && /^[A-Za-z0-9_:\-]+$/.test(aliasHit)) {
        const builtinTarget = !/^C:/i.test(aliasHit) && Boolean(resolveCommandName(aliasHit));
        const lispTarget = aliasHit.toUpperCase().replace(/^C:/, '');
        if (!builtinTarget && !lispEnv.has(`C:${lispTarget}`)) {
          error = /^C:/i.test(aliasHit)
            ? `${aliasKey} runs the LISP command ${lispTarget}, which is not loaded. Load its .lsp file first (Tools → LISP).`
            : `${aliasKey} runs ${lispTarget}, which is not available. If this is a LISP command, load its .lsp file first (Tools → LISP). Otherwise, edit the shortcut in Tools → Aliases.`;
          break;
        }
        // A plain built-in target stays the built-in even if a LISP command of that name is loaded.
        token = builtinTarget ? `.${aliasHit}` : aliasHit;
      }
      const rawUp = token.trim().toUpperCase();
      // Support bare invocation of AutoLISP `c:*` commands defined earlier in the script or session!
      const lispCmdKey = rawUp.startsWith('C:') ? rawUp : `C:${rawUp}`;
      if (lispEnv.has(lispCmdKey)) {
        const lispHist =
          hostHistoryProvided || undoStack.length > 0 || redoStack.length > 0 || undoGroupStarts.length > 0 || undoMarks.length > 0 || undoControl !== 'ALL' || !undoAuto
            ? { undoStack, redoStack, undoGroupStarts, undoMarks, undoControl, undoAuto }
            : undefined;
        const lispRes = runAutoLisp(`(${lispCmdKey})`, currentDoc, lispEnv, lispHist, { selection, timeLimitMs });
        if (lispRes.error) {
          error = `CAD LISP Error: ${lispRes.error}`;
          break;
        }
        lispEnv = lispRes.env;
        for (const rc of lispRes.registeredCommands) registeredCommands.add(rc);
        if (lispRes.output.length > 0) logs.push(...lispRes.output);
        if (lispRes.undoMetaMutated) {
          undoMetaMutated = true;
          if (lispRes.undoGroupStarts) { undoGroupStarts.length = 0; undoGroupStarts.push(...lispRes.undoGroupStarts); }
          if (lispRes.undoMarks) { undoMarks.length = 0; undoMarks.push(...lispRes.undoMarks); }
          if (lispRes.undoControl) undoControl = lispRes.undoControl;
          if (lispRes.undoAuto !== undefined) undoAuto = lispRes.undoAuto;
        }
        if (lispRes.hostHistoryMutated && lispRes.undoStack && lispRes.redoStack) {
          undoStack.length = 0;
          undoStack.push(...lispRes.undoStack);
          redoStack.length = 0;
          redoStack.push(...lispRes.redoStack);
          didPushHistory = true;
          if (hostHistoryProvided) hostHistoryMutated = true;
          currentDoc = isSameDocAsInitial(lispRes.doc) ? doc : lispRes.doc;
          mutationSeq++;
        } else if (lispRes.doc !== currentDoc) {
          pushUndoSnapshot(currentDoc);
          mutationSeq++;
          currentDoc = lispRes.doc;
        }
        if (lispRes.requestedActions && lispRes.requestedActions.length > 0) requestedActions.push(...lispRes.requestedActions);
        if (lispRes.requestedHostActions && lispRes.requestedHostActions.length > 0) {
          for (const ha of lispRes.requestedHostActions) {
            requestedHostActionsRaw.push({ action: ha.action, doc: ha.doc, seq: ha.keepDirty ? -1 : mutationSeq });
          }
        }
        commandsExecuted++;
        continue;
      }
      // script-svar-01: -PURGE, -INSERT, -PLOT … take their answers from the script, on this line or the next ones.
      const dashCmd = forcedBuiltin ? null : scriptDashCommand(token);
      if (dashCmd) {
        if (currentDoc.activeSpace !== 'model' && !PAPER_SPACE_SAFE_SCRIPT_COMMANDS.has(dashCmd.slice(1))) {
          const layoutName = currentDoc.layouts.find((l) => l.id === currentDoc.activeSpace)?.name ?? 'Paper Space';
          error = `Paper Space is active ("${layoutName}"): "${dashCmd}" targets Model Space geometry. Switch to Model Space (MSPACE) first.`;
          break;
        }
        applyResult(startScriptDashCommand(dashCmd, currentDoc, selection), dashCmd);
        commandsExecuted++;
        continue;
      }
      let cmdName = dashCommandName(rawUp) ?? resolveCommandName(token);
      if (!cmdName) {
        error = unknownCommandMessage(token, registeredCommands);
        break;
      }
      // A script cannot fill in the Array panel: ARRAY, ARRAYRECT, ARRAYPOLAR and ARRAYPATH answer the -ARRAY
      // prompts on the next lines instead (array-fra-script-01).
      const arrayPreset = cmdName === 'ARRAY' ? scriptArrayPreset(token) : undefined;
      if (cmdName === 'ARRAY') cmdName = ARRAY_CLI_CMD;
      if (currentDoc.activeSpace !== 'model' && !PAPER_SPACE_SAFE_SCRIPT_COMMANDS.has(cmdName)) {
        const layoutName = currentDoc.layouts.find((l) => l.id === currentDoc.activeSpace)?.name ?? 'Paper Space';
        error = `Paper Space is active ("${layoutName}"): "${cmdName}" targets Model Space geometry. Switch to Model Space (MSPACE) first.`;
        break;
      }
      if (cmdName === 'UNDO') {
        const rawBase = rawUp.replace(/^'?[_.]*/, '');
        if (rawBase === 'U') {
          applyUndoOrRedo('undo');
          commandsExecuted++;
          continue;
        }
        const nextTok = i + 1 < tokens.length ? tokens[i + 1] : undefined;
        if (nextTok && !nextTok.quoted && !nextTok.isLisp) {
          const sameLine = nextTok.lineIdx === tok.lineIdx;
          const nextTrim = nextTok.value.trim();
          const sub = nextTrim.toUpperCase().replace(/^[_.]*/, '');
          const nextAfterTok = i + 2 < tokens.length ? tokens[i + 2] : undefined;
          const nextHasSameLineSibling = Boolean(
            nextAfterTok && nextAfterTok.lineIdx === nextTok.lineIdx && nextAfterTok.value.trim() !== '',
          );
          if (nextTrim === '') {
            i++;
            applyUndoOrRedo('undo');
            commandsExecuted++;
            continue;
          }
          if (/^[+-]?\d+$/.test(nextTrim)) {
            const rawCount = Number(nextTrim);
            const count = Math.trunc(rawCount);
            i++;
            if (!Number.isSafeInteger(rawCount) || !Number.isSafeInteger(count) || count <= 0) {
              error = `UNDO: Expected positive integer step count, got "${nextTrim}".`;
              break;
            }
            for (let k = 0; k < count; k++) {
              if (!applyUndoOrRedo('undo')) break;
            }
            commandsExecuted++;
            continue;
          }
          const isUnambiguousGroupBegin = sub === 'BE' || sub === 'BEGIN' || sub === 'GROUP';
          const isUnambiguousGroupEnd = sub === 'END';
          const isUnambiguousMark = sub === 'MARK';
          const isUnambiguousBack = sub === 'BACK';
          const isUnambiguousControl = sub === 'CONTROL';
          const isUnambiguousAuto = sub === 'AUTO';
          const isSingleLetterOpt =
            (sameLine || !nextHasSameLineSibling) &&
            (sub === 'G' || sub === 'E' || sub === 'M' || sub === 'B');
          const nextAfterSub = nextAfterTok ? nextAfterTok.value.trim().toUpperCase().replace(/^[_.]*/, '') : '';
          const isSingleLetterControl =
            sub === 'C' &&
            (sameLine || !nextHasSameLineSibling || nextAfterSub === 'ALL' || nextAfterSub === 'NONE' || nextAfterSub === 'ONE');
          const isSingleLetterAuto =
            sub === 'A' &&
            (sameLine || !nextHasSameLineSibling || nextAfterSub === 'ON' || nextAfterSub === 'OFF');

          if (isUnambiguousGroupBegin || (isSingleLetterOpt && sub === 'G')) {
            i++;
            if (undoControl === 'NONE') {
              logs.push('UNDO Group is disabled while UNDO Control is NONE.');
            } else {
              undoGroupStarts.push(undoStack.length);
              undoMetaMutated = true;
              if (hostHistoryProvided) hostHistoryMutated = true;
            }
            commandsExecuted++;
            continue;
          }
          if (isUnambiguousGroupEnd || (isSingleLetterOpt && sub === 'E')) {
            i++;
            const startLen = undoGroupStarts.pop();
            undoMetaMutated = true;
            if (startLen !== undefined && undoStack.length > startLen + 1) {
              undoStack.splice(startLen + 1);
              shiftAndPruneIndices(undoGroupStarts, 0, undoStack.length);
              shiftAndPruneIndices(undoMarks, 0, undoStack.length);
            }
            capUndoStack();
            if (hostHistoryProvided) hostHistoryMutated = true;
            commandsExecuted++;
            continue;
          }
          if (isUnambiguousMark || (isSingleLetterOpt && sub === 'M')) {
            i++;
            if (undoControl === 'NONE') {
              logs.push('UNDO Mark is disabled while UNDO Control is NONE.');
            } else {
              undoMarks.push(undoStack.length);
              undoMetaMutated = true;
              if (hostHistoryProvided) hostHistoryMutated = true;
            }
            commandsExecuted++;
            continue;
          }
          if (isUnambiguousBack || (isSingleLetterOpt && sub === 'B')) {
            i++;
            const targetLen = undoMarks.length > 0 ? undoMarks.pop()! : 0;
            undoMetaMutated = true;
            if (hostHistoryProvided) hostHistoryMutated = true;
            while (undoStack.length > targetLen) {
              if (!applyUndoOrRedo('undo')) break;
            }
            commandsExecuted++;
            continue;
          }
          if (isUnambiguousControl || isSingleLetterControl) {
            i++;
            let modeTok = 'ALL';
            if (i + 1 < tokens.length && !tokens[i + 1].quoted && !tokens[i + 1].isLisp) {
              const sub2 = tokens[i + 1].value.trim().toUpperCase().replace(/^[_.]*/, '');
              if (sub2 === 'ALL' || sub2 === 'NONE' || sub2 === 'ONE') {
                modeTok = sub2;
                i++;
              }
            }
            undoControl = modeTok as UndoControlMode;
            undoMetaMutated = true;
            if (modeTok === 'NONE') {
              undoStack.length = 0;
              redoStack.length = 0;
              undoGroupStarts.length = 0;
              undoMarks.length = 0;
            } else if (modeTok === 'ONE' && undoStack.length > 1) {
              const dropped = undoStack.length - 1;
              undoStack.splice(0, dropped);
              shiftAndPruneIndices(undoGroupStarts, dropped, undoStack.length);
              shiftAndPruneIndices(undoMarks, dropped, undoStack.length);
            }
            if (hostHistoryProvided) hostHistoryMutated = true;
            commandsExecuted++;
            continue;
          }
          if (isUnambiguousAuto || isSingleLetterAuto) {
            i++;
            let autoOn = true;
            if (i + 1 < tokens.length && !tokens[i + 1].quoted && !tokens[i + 1].isLisp) {
              const sub2 = tokens[i + 1].value.trim().toUpperCase().replace(/^[_.]*/, '');
              if (sub2 === 'ON' || sub2 === 'OFF') {
                autoOn = sub2 === 'ON';
                i++;
              }
            }
            undoAuto = autoOn;
            undoMetaMutated = true;
            commandsExecuted++;
            continue;
          }
          const nextIsResolvableCmd =
            sub !== 'U' &&
            sub !== 'UNDO' &&
            (Boolean(resolveCommandName(nextTrim, aliases)) ||
              // a shortcut to a loaded LISP command (NR → NUMMERER / C:NUMMERER)
              (() => {
                const hit = aliases?.[nextTrim.toUpperCase().replace(/^'?[_.]*/, '')]?.toUpperCase();
                return Boolean(hit && lispEnv.has(hit.startsWith('C:') ? hit : `C:${hit}`));
              })() ||
              lispEnv.has(nextTrim.toUpperCase().startsWith('C:') ? nextTrim.toUpperCase() : `C:${nextTrim.toUpperCase()}`));
          if (!nextIsResolvableCmd) {
            error = `UNDO: Unrecognized option "${nextTrim}".`;
            break;
          }
        }
        applyUndoOrRedo('undo');
        commandsExecuted++;
        continue;
      }
      if (DRAFTING_TOGGLE_COMMANDS.has(cmdName)) {
        let arg: string | undefined;
        if (i + 1 < tokens.length && !tokens[i + 1].quoted && TOGGLE_ARG_RE.test(tokens[i + 1].value.trim())) {
          arg = tokens[++i].value.trim();
        }
        // "-OSNAP END": the mode list after the dash word would run as commands.
        const toggleRest = arg === undefined && isDashWord(token) ? restOfLine(i) : '';
        if (toggleRest) {
          error = scriptDashNoOptionsText(token, toggleRest);
          break;
        }
        const res = applyDraftingToggle(cmdName, arg, currentDoc);
        applyResult(res);
        commandsExecuted++;
        continue;
      }
      const startName = cmdName;
      const begin = (sel: ReadonlySet<string>) =>
        startName === ARRAY_CLI_CMD ? startArrayPrompts(currentDoc, sel, arrayPreset) : startCommand(startName, currentDoc, sel, { fromScript: true });
      let res = begin(selection);
      // Objects selected before the run act as PICKFIRST and skip "Select objects:". When the script names its
      // own selection right after the command (`MOVE P`, `ERASE L`, `COPY ALL`), ask for it instead.
      const nextSel = i + 1 < tokens.length ? tokens[i + 1] : undefined;
      if (
        selection.size > 0 &&
        OBJECTS_FIRST_COMMANDS.has(cmdName) &&
        res.nextState?.mode !== 'SELECT' &&
        nextSel &&
        !nextSel.quoted &&
        !nextSel.isLisp &&
        /^(P|PREVIOUS|L|LAST|ALL)$/i.test(nextSel.value.trim())
      ) {
        res = begin(new Set<string>());
      }
      // A dialog cannot be answered from a script: stop here, so its answers on the next lines never run as commands.
      if (res.openDialog) {
        error = scriptDialogStopText(token, res.openDialog);
        break;
      }
      // IMAGEATTACH and the other file pickers cannot be answered from a script: say so, never skip them silently.
      if (res.exportAction && SCRIPT_FILE_PICKER_ACTIONS.has(res.exportAction)) {
        const pickerRest = restOfLine(i);
        if (pickerRest) {
          error = scriptDialogStopText(token, 'filePicker');
          break;
        }
        notices.push(`Line ${tok.lineIdx + 1}: ${scriptFilePickerNotice(token.trim())}`);
        res = { ...res, exportAction: undefined };
      }
      const dashRest = res.nextState === null && isDashWord(token) ? restOfLine(i) : '';
      if (dashRest) {
        error = scriptDashNoOptionsText(token, dashRest);
        break;
      }
      const unknown = res.logs?.some((l) => l.startsWith('Unknown command'));
      applyResult(res, cmdName);
      if (unknown) {
        error = unknownCommandMessage(token, registeredCommands);
        break;
      }
      commandsExecuted++;
      continue;
    }

    // Check transparent `'command` while another command is active (skip on literal text-entry steps!)
    const curState: ActiveCommandState = activeState;
    // The empty lines at the end of the file are not answers: the end of the script is (see below).
    if (curState.scriptDash?.required && !tok.isLisp && token.trim() === '' && tokens.slice(i + 1).every((t) => !t.isLisp && t.value.trim() === '')) break;
    const isLiteralTextStep =
      (curState.name === 'TEXT' && curState.step === 1) ||
      (curState.name === 'LEADER' && curState.mode === 'TEXT') ||
      (curState.name === 'ARCTEXT' && curState.step === 0) ||
      (curState.name === 'GOTOURL' && curState.step === 0);
    if (!isLiteralTextStep && !tok.quoted && token.trim().startsWith("'")) {
      const rawUp = token.trim().toUpperCase();
      const isDashLayer = /^'[_.]*-(LAYER|LA)$/i.test(rawUp);
      // User shortcuts work transparently too ('MYZOOM), exactly as on the command line.
      const tCmd = isDashLayer ? '-LAYER' : resolveCommandName(token, aliases);
      if (tCmd && TRANSPARENT_SCRIPT_COMMANDS.has(tCmd)) {
        if (DRAFTING_TOGGLE_COMMANDS.has(tCmd)) {
          let arg: string | undefined;
          if (i + 1 < tokens.length && !tokens[i + 1].quoted && TOGGLE_ARG_RE.test(tokens[i + 1].value.trim())) {
            arg = tokens[++i].value.trim();
          }
          const saved = curState;
          const res = applyDraftingToggle(tCmd, arg, currentDoc);
          applyResult({ ...res, nextState: saved });
          continue;
        }
        suspendedStack.push(curState);
        const res = startCommand(tCmd, currentDoc, selection, { fromScript: true });
        applyResult(res);
        continue;
      }
    }

    // TEXT asks for the height and the rotation after the point (tekst-i-drejet-ucs-01). Scripts written for the
    // earlier order keep working: a quoted text, or a lone number that ends the TEXT command (`TEXT 10,10 2500` and
    // then the next command), is the text itself, with the current height and 0°.
    const textSizeStep = curState.name === 'TEXT' && (curState.step === TEXT_HEIGHT_STEP || curState.step === TEXT_ROTATION_STEP);
    if (textSizeStep && !tok.isLisp && token.trim() !== '') {
      const after = i + 1 < tokens.length ? tokens[i + 1] : undefined;
      const endsCommand = !after || (!after.quoted && !after.isLisp && resolveCommandName(after.value, aliases) !== null);
      if (tok.quoted || (curState.step === TEXT_HEIGHT_STEP && isPlainNumberToken(tok) && endsCommand)) {
        const res = handleCommandInput({ ...curState, step: 1, mode: undefined }, token, currentDoc, null, 5, prevSelection);
        applyResult(res, 'TEXT');
        continue;
      }
    }

    // AutoCAD 4-argument `TEXT <pt> <height> <rotDeg> "<text>"` (or unquoted rest-of-line text) compatibility!
    if (
      curState.name === 'TEXT' &&
      (curState.step === 1 || curState.step === TEXT_HEIGHT_STEP) &&
      isPlainNumberToken(tok) &&
      Number(tok.value) > 0 &&
      isAngleToken(tokens[i + 1]) &&
      i + 2 < tokens.length &&
      tokens[i + 2].value.trim() !== ''
    ) {
      const h = parseFloat(tok.value);
      // The rotation is degrees as on the command line: 45-1/2 is 44.5 (vinkel-broek-og-valg-01).
      const rot = readTypedAngle(tokens[i + 1].value, currentDoc.settings?.units ?? null);
      const rotDeg = rot.value ?? 0;
      let txtVal = tokens[i + 2].value;
      const textLine = tokens[i + 2].lineIdx;
      const wasQuoted = tokens[i + 2].quoted;
      i += 2;
      if (!wasQuoted) {
        // Consume the exact raw remainder of the script line so semicolons and double spaces inside text
        // (`TEXT 0,0 5 0 Hello; World` or `TEXT 0,0 5 0 A  B`) are preserved verbatim!
        const rawTail = (lines[textLine] ?? '').slice(tokens[i].startCol);
        txtVal = rawTail.replace(/\s+$/, '') || txtVal;
        while (i + 1 < tokens.length && tokens[i + 1].lineIdx === textLine) {
          i++;
        }
      }
      const tweakedState: ActiveCommandState = { ...curState, step: 1, mode: undefined, numbers: [h, rotDeg] };
      const res = handleCommandInput(tweakedState, txtVal, currentDoc, null, 5, prevSelection);
      applyResult(rot.logs.length ? { ...res, logs: [...rot.logs, ...(res.logs ?? [])] } : res, 'TEXT');
      continue;
    }

    // AutoCAD `.scr` convention: single `POINT x,y` places 1 point and accepts the next command directly (`POINT 1,1\nPOINT 2,2`)!
    // PDFCLIP stays open after a page change, so `PDFCLIP NEXT` followed by a command works the same way.
    if ((curState.name === 'POINT' || (curState.name === 'PDFCLIP' && !isPdfClipInput(token))) && !tok.quoted && token.trim() !== '') {
      const lookUp = token.trim().toUpperCase().replace(/^'?[_.]*/, '');
      const maybeCmd = resolveCommandName(token, aliases) ?? (aliases?.[lookUp] || lispEnv.has(`C:${lookUp}`) ? lookUp : null);
      if (maybeCmd) {
        activeState = null;
        i--;
        continue;
      }
    }

    // A paper size, a device name or an MText line: the answer is the rest of the line, spaces included.
    if (curState.scriptDash?.line && !tok.quoted && token.trim() !== '') {
      // A text line keeps its leading spaces when it is the whole line (-MTEXT "  second line").
      const startsLine = i === 0 || tokens[i - 1].lineIdx !== tok.lineIdx;
      const tail = (lines[tok.lineIdx] ?? '').slice(startsLine ? 0 : tok.startCol).replace(/\s*;.*$/, '').replace(/\s+$/, '');
      while (i + 1 < tokens.length && tokens[i + 1].lineIdx === tok.lineIdx && tokens[i + 1].value.trim() !== '') i++;
      const res = handleCommandInput(curState, tail, currentDoc, null, 5, prevSelection);
      const inv = res.logs?.find((l) => l.startsWith('Invalid input'));
      applyResult(res, curState.name);
      if (inv) {
        error = inv;
        break;
      }
      continue;
    }

    let resolvedToken = token;
    if (!isLiteralTextStep && !tok.quoted && /^![A-Za-z_][A-Za-z0-9_$-]*$/.test(token.trim())) {
      const varName = token.trim().slice(1).toUpperCase();
      if (lispEnv.has(varName)) {
        const substituted = formatScriptLispFeed(lispEnv.get(varName));
        if (substituted !== null) resolvedToken = substituted;
      }
    }

    // "6 3/4": the space ends the input, so 6 and 3/4 would become two inputs (two points). Stop before either is
    // used and show how to write it (broek-indtastning-01).
    const nextTok = i + 1 < tokens.length ? tokens[i + 1] : undefined;
    const split = !isLiteralTextStep && !tok.quoted && nextTok && !nextTok.quoted && !nextTok.isLisp && nextTok.lineIdx === tok.lineIdx
      ? spaceSplitFraction(resolvedToken, nextTok.value, isAngleInputStep(curState) ? null : currentDoc.settings?.units ?? null) : null;
    if (split) {
      errTokIdx = i + 1;
      error = `Invalid input "${split.rest}" after "${split.whole}": a space ends the input like Enter. Type ${split.suggestion} without a space.`;
      break;
    }

    const res = handleCommandInput(curState, resolvedToken, currentDoc, null, 5, prevSelection);
    if (res.openDialog) {
      error = scriptDialogStopText(midCommandWord(curState, resolvedToken), res.openDialog);
      break;
    }
    const invalid = res.logs?.some((l) => l.startsWith('Invalid input'));
    // A command word where a dash command waits for an answer: the answer is missing (-PURGE without A/*/N).
    // Stop with the command and its question instead of using the word as the answer or running it.
    const missing = invalid && !tok.quoted && answerIsMissing(curState, resolvedToken);
    const startDoc = openCmdStartDoc;
    if (!missing) applyResult(res, curState.name);
    // "CIRCLE 0,0" and a line end: Enter ends CIRCLE without a circle. Say so instead of a quiet success
    // (core-find-scripts-01 user test).
    if (!invalid && resolvedToken.trim() === '' && activeState === null && startDoc && currentDoc === startDoc && isDrawCommand(curState.name)) {
      errTokIdx = i > 0 ? i - 1 : i; // the line with the command's last value, not the line break after it
      error = scriptEndWaitingText(curState.name);
      openCmdStartDoc = startDoc;
      break;
    }

    if (missing) {
      error = scriptWaitingText(curState.name.replace(/_PICK$/, ''), questionOf(curState), resolvedToken.trim());
      break;
    }
    if (invalid) {
      // A command name read as input means the running command still waited for more (core-find-scripts-01):
      // "LINE 0,0 50,0" followed by "CIRCLE …" needs an empty line to end LINE first.
      const word = resolvedToken.trim();
      // A dash command's prompt says what it takes instead (script-svar-01: "A" is Add for -GROUP, not ARC).
      const startsOther = !tok.quoted && !curState.scriptDash && resolveCommandName(word, aliases) !== null && resolveCommandName(word, aliases) !== curState.name;
      const invalidLine = res.logs?.find((l) => l.startsWith('Invalid input'));
      if (invalidLine) {
        // The error replaces the engine's "Invalid input" line, so the panel does not show both.
        const at = logs.lastIndexOf(invalidLine);
        if (at >= 0) logs.splice(at, 1);
      }
      error = startsOther ? scriptStillWaitingText(curState.name, word) : invalidLine ?? `Invalid input "${resolvedToken}".`;
      break;
    }
  }

  if (error && errTokIdx >= 0 && tokens[errTokIdx] && !/^Line \d+:/.test(error) && !/script line \d+/.test(error)) {
    error = `Line ${tokens[errTokIdx].lineIdx + 1}: ${error}`;
  }

  // If the script ended while a multi-point command (e.g. PLINE/SPLINE/LINE/-LAYER) was still open,
  // send a final Enter so accumulated geometry is cleanly committed.
  // A dash command's prompts take Enter for their defaults; one without a default stops the run with its question.
  const lastWritten = [...tokens].reverse().find((t) => t.isLisp || t.value.trim() !== '');
  const lastLine = lastWritten ? lastWritten.lineIdx + 1 : totalLines;
  for (let guard = 0; !error && activeState !== null && guard < 64; guard++) {
    const finalState: ActiveCommandState = activeState;
    const startDoc = openCmdStartDoc;
    const res = handleCommandInput(finalState, '', currentDoc, null, 5, prevSelection);
    // The dialog after the last line also names that line (script-svar-01).
    if (res.openDialog) {
      error = `Line ${lastLine}: ${scriptDialogStopText(midCommandWord(finalState, ''), res.openDialog)}`;
      break;
    }
    if (finalState.scriptDash && res.logs?.some((l) => l.startsWith('Invalid input'))) {
      error = `Line ${lastLine}: ${scriptWaitingEndText(finalState.name, questionOf(finalState))}`;
      break;
    }
    applyResult(res, finalState.name);
    // "CIRCLE 0,0" with no radius: Enter ends CIRCLE without a circle. Say so instead of a quiet success
    // (core-find-scripts-01 user test).
    if (startDoc && currentDoc === startDoc && activeState === null && isDrawCommand(finalState.name)) {
      error = `Line ${lastLine}: ${scriptEndWaitingText(finalState.name)}`;
      openCmdStartDoc = startDoc;
      break;
    }
    if (!finalState.scriptDash && !finalState.scriptDashAfterSelect) break;
  }
  // The command an error stopped counts as run only if it already changed the drawing.
  const failedCmdDidNothing = Boolean(error) && openCmdStartDoc !== null && currentDoc === openCmdStartDoc;
  const commandsBeforeError = failedCmdDidNothing ? Math.max(0, commandsExecuted - 1) : commandsExecuted;

  const requestedHostActions: HostActionSnapshot[] = requestedHostActionsRaw.map((h) => ({
    action: h.action,
    doc: h.doc,
    keepDirty: h.seq < mutationSeq,
    ...(h.payload ? { payload: h.payload } : {}),
  }));

  if (
    hostHistoryProvided &&
    (undoMetaMutated || (!undoAuto && didPushHistory))
  ) {
    hostHistoryMutated = true;
  }
  const emitUndoMeta = undoMetaMutated || hostHistoryMutated;
  const hasTblCursors =
    ((lispEnv as Map<string, unknown> & { __tblnextCursors?: Map<string, number> }).__tblnextCursors?.size ?? 0) > 0;

  return {
    doc: currentDoc,
    logs,
    commandsExecuted,
    commandsBeforeError,
    ...(requestedActions.length > 0 ? { requestedActions } : {}),
    ...(requestedHostActions.length > 0 ? { requestedHostActions } : {}),
    ...(hostHistoryMutated ? { hostHistoryMutated: true, undoStack, redoStack } : {}),
    ...(emitUndoMeta ? { undoMetaMutated: true, undoGroupStarts, undoMarks, undoControl, undoAuto } : {}),
    ...(registeredCommands.size > 0 ? { registeredCommands: Array.from(registeredCommands) } : {}),
    ...(lispEnv.size > 0 || hasTblCursors ? { lispEnv } : {}),
    ...(notices.length > 0 ? { notices } : {}),
    ...(error ? { error } : {}),
  };
}

/**
 * The script gave a command where the active command waits for an answer: a word that is a command name (not one of
 * the command's own options), first on its script line.
 */
function answerIsMissing(state: ActiveCommandState, token: string): boolean {
  const t = token.trim();
  // Other commands say it with scriptStillWaitingText (core-find-scripts-01): an empty line ends them.
  if (!state.scriptDash || !t || !/^[A-Za-z_.'-]/.test(t)) return false;
  if (state.options?.some((o) => o.keyword.toUpperCase() === t.toUpperCase())) return false;
  // One of the choices in the question ("A" for Add in "[?/Order/Add/…]") is an answer, even when it is a command too.
  if (state.scriptDash) {
    const choices = /\[([^\]]*)\]/.exec(questionOf(state))?.[1].split('/') ?? [];
    if (keyword(t, choices)) return false;
  }
  return Boolean(resolveCommandName(t) || scriptDashCommand(t));
}
