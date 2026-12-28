import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { downloadBlob, type CadDocument } from '@core/index';
import {
  JS_MACRO_API_DOC,
  applyJsPluginDelta,
  decodeScriptFile,
  isJsMacroSupported,
  beginScriptRunLock,
  readStartupLisp,
  removeStartupLisp,
  runAutoLisp,
  runJsMacro,
  SCRIPT_RUN_STOP_TESTID,
  startCadScript,
  tryApplyJsPluginDelta,
  upsertStartupLisp,
  type CadScriptJob,
  type CadScriptResult,
  type HostHistoryState,
  type ScriptProgress,
  type UndoControlMode,
} from '@scripting/index';
import { useUiI18n } from './UiLanguageContext';
import { SUPPORTED_APP_LANGUAGES, trBi, trFmt as trFmtLang, trUi, type AppLanguage } from '@core/i18n';
import { commandHistoryLine } from '@core/commandDisplay';
import {
  drawingDiffText,
  loadedFileText,
  localizeExampleCode,
  newCommandsReadyText,
  otherDrawingText,
  ranBeforeErrorText,
  runFinishedText,
  scriptErrorText,
  jsErrorNoteText,
  fileLineCount,
  scriptFinishedText,
  selectionText,
  staleNoteText,
} from '@core/scriptConsoleText';
import { scriptNoticeText } from '@core/scriptAnswerText';

// AI script help (AISCRIPT) exists only in builds with AI support; the browser edition compiles it out.
const SCRIPT_AI_COMPILED =
  (typeof __FREE2DCAD_ENABLE_AI__ !== 'undefined' ? __FREE2DCAD_ENABLE_AI__ : true) ||
  (typeof __DESK2D_ENABLE_MCP__ !== 'undefined' ? __DESK2D_ENABLE_MCP__ : true);
const ScriptAiAssist = SCRIPT_AI_COMPILED ? React.lazy(() => import('./ScriptAiAssist')) : null;

export type ScriptLang = 'lisp' | 'scr' | 'js';

/** Set while the editor holds code written by AI script help (AISCRIPT). */
export interface ScriptAiMeta {
  /** What the editor held before the suggestion: Discard restores it. */
  previous: ScriptBuffer;
  /** The user's own description. */
  request: string;
  explanation: string;
  risks: Array<{ id: string; detail: string }>;
  otherLanguage?: string;
  /** The user changed the AI's code by hand: the explanation describes the original suggestion. */
  edited?: boolean;
  /** The language the user asked in, when the AI answered in this tab's language instead. */
  movedFrom?: ScriptLang;
  fixedError?: boolean;
  /** Shown as a suggestion, not run yet. */
  pending: boolean;
}

export interface ScriptBuffer {
  code: string;
  fileName?: string;
  ai?: ScriptAiMeta;
}

type UndoMeta = { undoGroupStarts?: number[]; undoMarks?: number[]; undoControl?: UndoControlMode; undoAuto?: boolean };

export interface ScriptConsolePanelProps {
  lang: ScriptLang;
  onLangChange: (lang: ScriptLang) => void;
  buffers: Record<ScriptLang, ScriptBuffer>;
  onBufferChange: (lang: ScriptLang, next: ScriptBuffer) => void;
  doc: CadDocument;
  selectedIds: ReadonlySet<string>;
  /** Command shortcuts in effect, so a .scr can use them like the command line. */
  aliases?: Record<string, string>;
  startupActive: boolean;
  lispEnv: Map<string, unknown>;
  hostHistory: HostHistoryState;
  onApplyScriptHistory: (
    doc: CadDocument,
    undoStack: CadDocument[],
    redoStack: CadDocument[],
    undoMeta?: UndoMeta,
    onOutcome?: (applied: boolean, rejected?: boolean) => void,
    undoLabel?: string,
  ) => void;
  onUpdateUndoMeta: (undoMeta: UndoMeta) => void;
  onCommitDoc: (
    patch: (d: CadDocument) => CadDocument,
    pushUndo?: boolean,
    opts?: { preFinalized?: boolean; undoLabel?: string; onOutcome?: (applied: boolean, rejected?: boolean, finalDoc?: CadDocument) => void },
  ) => void;
  onLog: (lines: string[]) => void;
  /** Save unsaved work right away (autosave) before running code that could exhaust memory and crash the tab. */
  onBeforeJsRun?: () => void;
  /** Called once per completed, accepted script/LISP/JS run (never on errors or rejected commits). */
  onRunSuccess?: () => void;
  /** A long .scr started (true) or ended (false) running in slices: the app treats it as unsaved work meanwhile. */
  onLongRunChange?: (running: boolean) => void;
  onRegisterLispCommands: (cmds: Record<string, string>, nextEnv: Map<string, unknown>) => void;
  onRunHostAction: (action: string, overrideDoc?: CadDocument, keepDirty?: boolean, payload?: unknown) => void;
  onRunCommand: (cmd: string, fromCli?: boolean) => void;
  onSetCurrentLayer: (name: string) => void;
  /** Make sure the given objects are visible on the canvas (zoom out if needed). */
  onRevealEntities: (doc: CadDocument, ids: string[]) => void;
  onOpenHelp: (articleId: string) => void;
  /** `forResult`: closed to show a script result (narrow screens), not by the user. */
  onClose: (forResult?: boolean) => void;
  /** Show AI script help (desktop, Preview features and AI enabled). */
  aiAssist?: boolean;
  /** Most recent explicit request to open the console. */
  aiOpenSignal?: { withAi: boolean };
}

export function commitScriptMutationAndReportSuccess(params: {
  hasError: boolean;
  docChanged: boolean;
  nextDoc: CadDocument;
  hostHistoryMutated?: boolean;
  undoStack?: CadDocument[];
  redoStack?: CadDocument[];
  undoMeta?: UndoMeta;
  onApplyScriptHistory: ScriptConsolePanelProps['onApplyScriptHistory'];
  onCommitDoc: ScriptConsolePanelProps['onCommitDoc'];
  onUpdateUndoMeta: ScriptConsolePanelProps['onUpdateUndoMeta'];
  onRunSuccess?: () => void;
  /** AI-written code: the whole run is ONE undo step, whatever UNDO commands or settings the code uses. */
  singleUndoStep?: boolean;
  /** Needed with `singleUndoStep`: the drawing before the run. */
  baseDoc?: CadDocument;
  undoLabel?: string;
}): void {
  const {
    hasError,
    docChanged,
    nextDoc,
    hostHistoryMutated,
    undoStack,
    redoStack,
    undoMeta,
    onApplyScriptHistory,
    onCommitDoc,
    onUpdateUndoMeta,
    onRunSuccess,
    singleUndoStep,
    baseDoc,
    undoLabel,
  } = params;
  const notifySuccess = hasError ? undefined : onRunSuccess;
  if (singleUndoStep) {
    // Ignore the script's own undo stacks and marks: commit the end result as one step on the host history.
    if (docChanged || (hostHistoryMutated && baseDoc !== undefined && nextDoc !== baseDoc)) {
      onCommitDoc(() => nextDoc, true, {
        preFinalized: true,
        undoLabel,
        onOutcome: (applied, rejected) => {
          if (applied && !rejected) notifySuccess?.();
        },
      });
      return;
    }
    notifySuccess?.();
    return;
  }
  if (hostHistoryMutated && undoStack && redoStack) {
    onApplyScriptHistory(
      nextDoc,
      undoStack,
      redoStack,
      undoMeta,
      (applied, rejected) => {
        if (applied && !rejected) notifySuccess?.();
      },
      undoLabel,
    );
    return;
  }
  if (docChanged) {
    onCommitDoc(() => nextDoc, true, {
      preFinalized: true,
      undoLabel,
      onOutcome: (applied, rejected) => {
        if (applied && !rejected) notifySuccess?.();
      },
    });
    if (undoMeta) onUpdateUndoMeta(undoMeta);
    return;
  }
  if (undoMeta) onUpdateUndoMeta(undoMeta);
  notifySuccess?.();
}

/** `intro` (the hint under the tabs) and `run` are English catalog keys: show them with `tr()`. */
export const SCRIPT_LANG_INFO: Record<ScriptLang, { tab: string; ext: string; help: string; intro: string; run: string }> = {
  scr: {
    tab: 'Script (.scr)',
    ext: '.scr',
    help: 'scripts-scr',
    intro: 'Command-line input, one command per line — exactly what you would type. No loops or variables.',
    run: 'Run Script',
  },
  lisp: {
    tab: 'LISP (.lsp)',
    ext: '.lsp',
    help: 'scripts-lisp',
    intro: 'Classic CAD LISP: loops, maths and your own commands with (defun c:NAME …).',
    run: 'Run LISP',
  },
  js: {
    tab: 'JavaScript (.js)',
    ext: '.js',
    help: 'scripts-js',
    intro: 'Normal JavaScript with a cad.* API. Runs isolated: no internet, files or other data. Stops after 10 s.',
    run: 'Run JavaScript',
  },
};

/** Each `label` is an English catalog key: show it with `tr()`. Insert `code` with `localizeExampleCode`. */
export const SCRIPT_EXAMPLES: Record<ScriptLang, Array<{ label: string; code: string }>> = {
  scr: [
    {
      label: 'Row of 6 holes',
      code: '; Row of 6 holes Ø12, spaced 50 apart\n; Each line is what you would type in the command line.\nCIRCLE 35,60 6\nCIRCLE 85,60 6\nCIRCLE 135,60 6\nCIRCLE 185,60 6\nCIRCLE 235,60 6\nCIRCLE 285,60 6\n',
    },
    { label: 'Rectangle + circle', code: '; Closed rectangle and a circle\nLINE 0,0 200,0 200,100 0,100 C\nCIRCLE 100,50 30\n' },
  ],
  lisp: [
    {
      label: 'Bolt circle',
      code: '; Bolt circle: 6 holes on a circle with radius 80\n(setq n 6 r 80 i 0)\n(repeat n\n  (setq ang (* i (/ (* 2 pi) n)))\n  (command "CIRCLE" (polar \'(0 0) ang r) 10)\n  (setq i (1+ i))\n)\n(princ "Bolt circle done.")\n',
    },
    {
      label: 'New command: number selected holes',
      code: '; Defines the command NUMBER. Select circles, then type NUMBER.\n(defun c:NUMBER (/ ss i pt)\n  (setq ss (ssget "I" \'((0 . "CIRCLE"))))\n  (if (null ss)\n    (princ "Select some circles first, then run NUMBER.")\n    (progn\n      (setq i 0)\n      (repeat (sslength ss)\n        (setq pt (cdr (assoc 10 (entget (ssname ss i)))))\n        (entmake (list \'(0 . "TEXT") (cons 10 (list (- (car pt) 3) (+ (cadr pt) 12))) \'(40 . 8) (cons 1 (itoa (1+ i)))))\n        (setq i (1+ i))\n      )\n      (princ (strcat "Holes numbered: " (itoa i)))\n    )\n  )\n  (princ)\n)\n',
    },
  ],
  js: [
    {
      label: 'Flange with 6 holes',
      code: '// Flange: 6 holes on a circle + outer ring\nconst r = 40;\nfor (let i = 0; i < 6; i++) {\n  const a = (i * 2 * Math.PI) / 6;\n  cad.addCircle(Math.cos(a) * r, Math.sin(a) * r, 4);\n}\ncad.addCircle(0, 0, r + 15);\ncad.log("Flange with 6 holes drawn.");\n',
    },
    {
      label: 'Number selected holes',
      code: '// Select circles first, then Run.\nconst holes = cad.getSelection().filter((e) => e.type === "circle");\nif (holes.length === 0) cad.log("Select some circles first.");\nholes.forEach((h, i) => cad.addText(h.cx - 3, h.cy + 12, `${i + 1}`, 8));\ncad.log(`Holes numbered: ${holes.length}`);\n',
    },
  ],
};

interface OutputLine {
  kind: 'ok' | 'error' | 'info';
  /** English: this is what goes to the command history. */
  text: string;
  /** The panel's own text in the UI language; without it `text` is shown as it is (script output, errors). */
  view?: (lang: AppLanguage) => string;
}

const trIn = (lang: AppLanguage, text: string) => trUi(text, lang);
const trFmtIn = (lang: AppLanguage, template: string, vars: Record<string, string | number>) => trFmtLang(template, vars, lang);

/** A line written by the panel itself: English in the history, the UI language on screen (also after a switch). */
const appLine = (kind: OutputLine['kind'], view: (lang: AppLanguage) => string): OutputLine => ({ kind, text: view('en'), view });

const LANG_ORDER: ScriptLang[] = ['scr', 'lisp', 'js'];

function lineRange(code: string, line: number): [number, number] {
  let start = 0;
  for (let l = 1; l < line; l++) {
    const nl = code.indexOf('\n', start);
    if (nl < 0) return [code.length, code.length];
    start = nl + 1;
  }
  const end = code.indexOf('\n', start);
  return [start, end < 0 ? code.length : end];
}

export interface DrawingDiff {
  created: string[];
  changed: number;
  /** Ids of existing objects that changed (moved, rotated, edited…). */
  changedIds: string[];
  deleted: number;
  layers: number;
}

/** What a run did to the drawing (new, changed and deleted objects). */
export function diffDrawing(before: CadDocument, after: CadDocument): DrawingDiff {
  const prev = new Map(before.entities.map((e) => [e.id, e]));
  const created: string[] = [];
  const changedIds: string[] = [];
  for (const e of after.entities) {
    const old = prev.get(e.id);
    if (!old) created.push(e.id);
    else if (old !== e) changedIds.push(e.id);
    prev.delete(e.id);
  }
  const hadLayer = new Set(before.layers.map((l) => l.name));
  const layers = after.layers.filter((l) => !hadLayer.has(l.name)).length;
  return { created, changed: changedIds.length, changedIds, deleted: prev.size, layers };
}

/** English (history) text of a run's drawing changes. */
export function describeDrawingDiff(d: { created: number; changed: number; deleted: number; layers?: number }): string {
  return drawingDiffText(d);
}

/** What the commands of a .scr wrote (e.g. "CIRCLE created (R=6.00)."), in the UI language like the command history. */
const scrLogLines = (logs: readonly string[]): OutputLine[] =>
  logs.map((t) => ({ kind: 'info' as const, text: t, view: (l: AppLanguage) => commandHistoryLine(t, l) }));

function errorLineOf(msg: string): number | null {
  const m = /^Line (\d+):/.exec(msg) ?? /script line (\d+)/.exec(msg);
  return m ? Number(m[1]) : null;
}

/** A .scr that needs longer than this runs in slices of it, with a progress window and Stop (script-lang-koersel-01). */
const SCR_SLICE_MS = 40;

/** The run is applied only to the drawing it started from; the view (zoom, pan) does not count. */
function drawingChangedSince(base: CadDocument, live: CadDocument): boolean {
  return (
    live !== base &&
    (live.entities !== base.entities ||
      live.layers !== base.layers ||
      live.blocks !== base.blocks ||
      live.traces !== base.traces ||
      live.layouts !== base.layouts ||
      live.constraints !== base.constraints ||
      live.settings !== base.settings ||
      live.dimStyle !== base.dimStyle ||
      live.currentLayer !== base.currentLayer ||
      live.activeSpace !== base.activeSpace ||
      live.activeTraceId !== base.activeTraceId)
  );
}

const SCRIPT_DISCARDED = 'Script result discarded: the drawing changed while the script ran. Nothing was changed. Run it again.';

/**
 * The next slice runs as a new task, after the browser has drawn and handled input. A message, not a timer: browsers
 * slow chained timers in a hidden tab to about one a second (later one a minute), which would all but stop the run.
 */
function sliceScheduler(): { next: (fn: () => void) => void; close: () => void } {
  if (typeof MessageChannel === 'undefined') return { next: (fn) => void setTimeout(fn, 0), close: () => undefined };
  const ch = new MessageChannel();
  let pending: (() => void) | null = null;
  ch.port1.onmessage = () => {
    const fn = pending;
    pending = null;
    fn?.();
  };
  return {
    next: (fn) => {
      pending = fn;
      ch.port2.postMessage(null);
    },
    close: () => {
      pending = null;
      ch.port1.close();
    },
  };
}

export const ScriptConsolePanel: React.FC<ScriptConsolePanelProps> = (props) => {
  const { tr, trFmt } = useUiI18n();
  const { lang, buffers, doc, selectedIds } = props;
  const aiOn = Boolean(props.aiAssist && ScriptAiAssist);
  const buf = buffers[lang];
  const info = SCRIPT_LANG_INFO[lang];
  // Output belongs to the language that produced it: a JavaScript result that arrives after switching to the
  // LISP or .scr tab is kept for the JS tab (and still logged) instead of appearing under the other editor.
  const langNowRef = useRef(lang);
  langNowRef.current = lang;
  // One result per language: a JS macro finishing later never replaces the LISP result, and switching tabs
  // never shows (or wipes) another language's output.
  const [outputs, setOutputs] = useState<Record<ScriptLang, OutputLine[]>>({ lisp: [], scr: [], js: [] });
  const setOutput = (lines: OutputLine[], forLang: ScriptLang = langNowRef.current) => setOutputs((o) => ({ ...o, [forLang]: lines }));
  const output = outputs[lang];
  const [newCommands, setNewCommands] = useState<string[]>([]);
  // The exact code of the last successful console run: startup only ever stores code that has actually run.
  const [ranCode, setRanCode] = useState<string | null>(null);
  const [jsBusy, setJsBusy] = useState(false);
  const [startupNames, setStartupNames] = useState<string[]>(() => readStartupLisp().map((f) => f.name));
  const [startupMsg, setStartupMsg] = useState<string | null>(null);
  const { lang: uiLang } = useUiI18n();
  // The last failed run of AI code, so the error can go back to the AI with one click.
  const [aiError, setAiError] = useState<{ lang: ScriptLang; message: string; drawingChanged: boolean } | null>(null);
  const buffersRef = useRef(buffers);
  buffersRef.current = buffers;
  // An example nobody has changed (also the one each editor starts with) follows the UI language: its comments
  // and messages. Code from a file, from AI or edited by hand is never touched.
  const { localeRev } = useUiI18n();
  useEffect(() => {
    for (const l of LANG_ORDER) {
      const b = buffersRef.current[l];
      if (b.fileName || b.ai) continue;
      const ex = SCRIPT_EXAMPLES[l].find((e) => SUPPORTED_APP_LANGUAGES.some((ui) => localizeExampleCode(e.code, ui) === b.code));
      if (!ex) continue;
      const code = localizeExampleCode(ex.code, uiLang);
      if (code !== b.code) props.onBufferChange(l, { code });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uiLang, localeRev]);
  const taRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (props.aiAssist && props.aiOpenSignal?.withAi === false) taRef.current?.focus();
  }, [props.aiAssist, props.aiOpenSignal]);
  const pendingFile = useRef<{ lang: ScriptLang; buffer: ScriptBuffer } | null>(null);
  useLayoutEffect(() => {
    const loaded = pendingFile.current;
    const editor = taRef.current;
    if (!editor || loaded?.lang !== lang || loaded.buffer !== buf) return;
    pendingFile.current = null;
    editor.setSelectionRange(0, 0);
    editor.scrollTop = 0;
    editor.scrollLeft = 0;
  }, [lang, buf]);
  const gutterRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const jsAbortRef = useRef<AbortController | null>(null);
  const jobRef = useRef(0);
  const liveDocRef = useRef(doc);
  liveDocRef.current = doc;
  const mountedRef = useRef(true);
  // A long .scr running in slices: its job, the app lock it holds and its progress (line n of m).
  const [scrRun, setScrRun] = useState<ScriptProgress | null>(null);
  const scrJobRef = useRef<CadScriptJob | null>(null);
  const scrReleaseRef = useRef<(() => void) | null>(null);
  const onLongRunChangeRef = useRef(props.onLongRunChange);
  onLongRunChangeRef.current = props.onLongRunChange;
  const stopBtnRef = useRef<HTMLButtonElement>(null);
  const runBtnRef = useRef<HTMLButtonElement>(null);
  const scrReturnFocusRef = useRef<'editor' | 'run' | null>(null);
  const wasScrRunningRef = useRef(false);
  const endLongRun = () => {
    const wasRunning = scrJobRef.current !== null;
    scrJobRef.current = null;
    scrReleaseRef.current?.();
    scrReleaseRef.current = null;
    if (wasRunning) onLongRunChangeRef.current?.(false);
  };
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      jobRef.current++;
      jsAbortRef.current?.abort();
      endLongRun(); // closing the console drops an unfinished run: nothing in the drawing changes
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    const running = scrRun !== null;
    if (running) {
      stopBtnRef.current?.focus({ preventScroll: true });
    } else if (wasScrRunningRef.current) {
      const target = scrReturnFocusRef.current;
      scrReturnFocusRef.current = null;
      if (target === 'editor') taRef.current?.focus({ preventScroll: true });
      else if (target === 'run') runBtnRef.current?.focus({ preventScroll: true });
    }
    wasScrRunningRef.current = running;
  }, [scrRun !== null]); // eslint-disable-line react-hooks/exhaustive-deps
  // Keyboard first: the editor gets focus when the console opens, so Esc / Ctrl+Enter work at once.
  useEffect(() => {
    taRef.current?.focus({ preventScroll: true });
  }, []);
  // While a macro runs, Esc cancels it wherever focus is (also after a mouse click on Run disabled the button).
  const cancelRef = useRef<() => void>(() => undefined);
  useEffect(() => {
    if (!jsBusy) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // Esc in another dialog opened during the run (Help, ALIASEDIT…) closes that dialog, not the macro.
      // Also when such a dialog has not taken focus yet (Esc then lands on the page body).
      const t = e.target instanceof Element ? e.target : null;
      const dlg = t?.closest('[role="dialog"], .modal-card');
      if (dlg && !dlg.closest('[data-testid="script-console"]')) return;
      const openDialog = Array.from(document.querySelectorAll('[role="dialog"], .modal-card')).some(
        (d) => !d.closest('[data-testid="script-console"]') && (d as HTMLElement).offsetParent !== null,
      );
      if (openDialog) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      cancelRef.current();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [jsBusy]);

  // The language can also change from outside (Ribbon button, typed SCRIPT/APPLOAD/JSRUN while open):
  // each tab keeps its own output, and the LISP tab keeps its "Run NEWCMD" buttons (they belong to its output).
  const prevLangRef = useRef(lang);
  useEffect(() => {
    if (prevLangRef.current === lang) return;
    prevLangRef.current = lang;
    if (jsBusy) return; // a running macro reports into its own result
    taRef.current?.focus({ preventScroll: true });
  }, [lang, jsBusy]);

  const switchLang = (l: ScriptLang) => {
    if (l === lang) return;
    props.onLangChange(l);
  };

  const lineCount = useMemo(() => Math.max(1, buf.code.split('\n').length), [buf.code]);
  const selCount = useMemo(() => doc.entities.reduce((n, e) => n + (selectedIds.has(e.id) ? 1 : 0), 0), [doc.entities, selectedIds]);
  // Unsaved console code is stored under its first command's name, so two different commands never overwrite each other.
  const startupNameFor = (cmds: string[]) => buf.fileName ?? (cmds[0] ? `${cmds[0].toLowerCase()}.lsp` : 'console.lsp');
  // Only commands loaded in THIS drawing get a Run button (switching drawing tabs keeps the console open).
  const loadedNewCommands = newCommands.filter((c) => props.lispEnv.has(`C:${c}`));
  const startupName = startupNameFor(newCommands);
  const isInStartup = (name: string) => startupNames.some((n) => n.toLowerCase() === name.toLowerCase());
  const inStartup = isInStartup(startupName);

  // `fileName` null = a new unnamed buffer (e.g. an example), so it never overwrites a startup copy of the previous file.
  // Editing AI code keeps it marked as AI code (one undo step, no file actions); an example replaces it.
  const setCode = (code: string, fileName: string | null | undefined = buf.fileName, keepAi = true) =>
    props.onBufferChange(lang, {
      code,
      fileName: fileName ?? undefined,
      ...(keepAi && buf.ai ? { ai: code === buf.code ? buf.ai : { ...buf.ai, edited: true } } : {}),
    });

  const focusLine = (line: number | null, focus = true) => {
    const ta = taRef.current;
    if (!ta || !line) return;
    const [s, e] = lineRange(ta.value, line);
    if (focus) {
      scrReturnFocusRef.current = null;
      ta.focus();
    }
    ta.setSelectionRange(s, e);
    const lh = parseFloat(getComputedStyle(ta).lineHeight) || 16;
    ta.scrollTop = Math.max(0, (line - 3) * lh);
  };

  const reportError = (
    msg: string,
    logs: string[] = [],
    forLang: ScriptLang = langNowRef.current,
    drawingChanged = false,
    notes: OutputLine[] = [],
  ) => {
    setOutput([{ kind: 'error', text: msg, view: (l) => scriptErrorText(msg, l) }, ...notes, ...logs.map((t) => ({ kind: 'info' as const, text: t }))], forLang);
    const aiCode = Boolean(buffersRef.current[forLang].ai);
    if (aiCode) setAiError({ lang: forLang, message: msg, drawingChanged });
    props.onLog([`${SCRIPT_LANG_INFO[forLang].run}: ${msg}`]);
    // Only mark the error line when that language's code is the one in the editor. For AI code the keyboard
    // goes to "Send error to AI" instead, so Ctrl+Z undoes the drawing rather than editor text.
    if (forLang === langNowRef.current) focusLine(errorLineOf(msg), !aiCode);
  };

  /** Scripts change Model Space geometry: refuse in Paper Space with a 1-step remedy (same rule as the command line). */
  const paperSpaceProblem = (): string | null => {
    if (doc.activeSpace === 'model') return null;
    const layoutName = doc.layouts.find((l) => l.id === doc.activeSpace)?.name ?? 'Paper Space';
    return `Paper Space is active ("${layoutName}"): JavaScript macros change Model Space geometry. Switch to Model Space (click "Model") and run again.`;
  };

  /** Short reason for a read-only macro whose output may be stale (it changed nothing, so no "new objects" wording). */

  /** Show the result: bring new AND changed objects into view, and step aside on narrow screens. */
  const finishRun = (changedDrawing: boolean, revealDoc: CadDocument, touched: string[]) => {
    if (touched.length) props.onRevealEntities(revealDoc, touched);
    // Phones / narrow windows: the dock overlays the canvas, so step aside to show the result.
    if (changedDrawing && typeof window !== 'undefined' && window.innerWidth <= 720) {
      props.onLog(['Script console closed to show the result — your code is kept (Tools → LISP / Run Script / JS Macro).']);
      props.onClose(true);
    }
  };

  /** A run of AI code: the suggestion counts as approved, and an old AI error no longer applies. */
  const markAiRun = () => {
    if (!buf.ai) return;
    if (aiError?.lang === lang) setAiError(null);
    if (buf.ai.pending) props.onBufferChange(lang, { ...buf, ai: { ...buf.ai, pending: false } });
  };

  /** File, export and UNDO requests from AI code are listed instead of carried out. */
  const runHostActionsFor = (
    actions: Array<{ action: string; doc?: CadDocument; keepDirty?: boolean; payload?: unknown }>,
    aiCode: boolean,
    lines: OutputLine[],
  ) => {
    if (!aiCode) {
      for (const ha of actions) props.onRunHostAction(ha.action, ha.doc, ha.keepDirty, ha.payload);
      return;
    }
    if (!actions.length) return;
    const names = [...new Set(actions.map((a) => a.action.replace(/^command:/, '').toUpperCase()))].join(', ');
    lines.push({
      kind: 'info',
      text: trFmt('Skipped for an AI script: {v0}. Run it yourself if you need it.', { v0: names }),
    });
  };

  // LISP and .scr guard Paper Space per command in their engines (PLOT, -LAYER, MSPACE… still work on a layout).
  const runLisp = (codeOverride?: string, label = 'LISP') => {
    const code = codeOverride ?? buf.code;
    const aiCode = Boolean(buf.ai);
    markAiRun();
    const res = runAutoLisp(code, doc, props.lispEnv, props.hostHistory, { selection: selectedIds });
    if (res.error) {
      // LISP runs as a whole: objects drawn before the failing line are not kept, so say so (gns-scripts-01),
      // also when nothing was drawn yet, with the line to fix (core-find-scripts-01 user test).
      const error = codeOverride ? `${label}: ${res.error}` : res.error;
      reportError(error, res.output, langNowRef.current, false, jsErrorNoteText(error) ? [appLine('info', (l) => jsErrorNoteText(error, l, 'Run LISP'))] : []);
      return;
    }
    const undoMeta = res.undoMetaMutated
      ? { undoGroupStarts: res.undoGroupStarts, undoMarks: res.undoMarks, undoControl: res.undoControl, undoAuto: res.undoAuto }
      : undefined;
    commitScriptMutationAndReportSuccess({
      hasError: false,
      docChanged: res.doc !== doc,
      nextDoc: res.doc,
      hostHistoryMutated: res.hostHistoryMutated,
      undoStack: res.undoStack,
      redoStack: res.redoStack,
      undoMeta,
      onApplyScriptHistory: props.onApplyScriptHistory,
      onCommitDoc: props.onCommitDoc,
      onUpdateUndoMeta: props.onUpdateUndoMeta,
      onRunSuccess: props.onRunSuccess,
      singleUndoStep: aiCode,
      baseDoc: doc,
      undoLabel: 'CAD LISP Console',
    });
    const cmdMap: Record<string, string> = {};
    for (const c of res.registeredCommands) cmdMap[c.toUpperCase()] = c;
    props.onRegisterLispCommands(cmdMap, res.env as Map<string, unknown>);
    const hostActions = res.requestedHostActions ?? (res.requestedActions ?? []).map((a) => ({ action: a, doc: res.doc, keepDirty: false }));
    const diff = diffDrawing(doc, res.doc);
    const lines: OutputLine[] = res.output.map((t) => ({ kind: 'info', text: t }));
    runHostActionsFor(hostActions, aiCode, lines);
    const counts = { ...diff, created: diff.created.length };
    lines.push(appLine('ok', (l) => runFinishedText(label, counts, l)));
    const registered = res.registeredCommands.map((c) => c.toUpperCase());
    if (registered.length) {
      lines.push(appLine('ok', (l) => newCommandsReadyText(registered, l)));
      // Keep a startup copy in sync with the code that just ran.
      const name = startupNameFor(registered);
      if (props.startupActive && !codeOverride && isInStartup(name)) {
        const r = upsertStartupLisp(name, code);
        if (r.ok) lines.push(appLine('info', (l) => trFmtIn(l, 'Startup copy "{name}" updated.', { name })));
      }
    }
    setOutput(lines);
    if (!codeOverride) {
      setNewCommands(registered);
      setRanCode(code);
    }
    props.onLog(lines.map((l) => l.text));
    finishRun(res.doc !== doc, res.doc, [...diff.created, ...diff.changedIds]);
  };

  /** "Run NAME" button: runs the new LISP command right here, with its output and result in the console. */
  const runNewCommand = (name: string) => runLisp(`(c:${name})`, name);

  const runScr = () => {
    if (scrJobRef.current) return;
    const aiCode = Boolean(buf.ai);
    markAiRun();
    const baseDoc = doc;
    const job = startCadScript(buf.code, baseDoc, { hostHistory: props.hostHistory, lispEnv: props.lispEnv, selection: selectedIds, aliases: props.aliases });
    // A short script ends in the first slice and is applied at once, as before.
    const first = job.runFor(SCR_SLICE_MS);
    if (first) {
      finishScr(first, baseDoc, aiCode);
      return;
    }
    // A long script: run it in slices, so the screen keeps updating and Esc / Stop work between two commands. The
    // drawing is locked meanwhile and gets the result only at the end (autosave never sees half a run).
    scrReturnFocusRef.current = typeof document !== 'undefined' && document.activeElement === taRef.current ? 'editor' : 'run';
    scrJobRef.current = job;
    const slices = sliceScheduler();
    const release = beginScriptRunLock(() => job.requestStop());
    scrReleaseRef.current = () => {
      release();
      slices.close();
    };
    setScrRun(job.progress);
    onLongRunChangeRef.current?.(true);
    const tick = () => {
      if (scrJobRef.current !== job) return;
      const res = job.runFor(SCR_SLICE_MS);
      if (!res) {
        setScrRun(job.progress);
        slices.next(tick);
        return;
      }
      endLongRun();
      setScrRun(null);
      // Something outside the console (an agent, a sync) changed the drawing: never overwrite that.
      if (drawingChangedSince(baseDoc, liveDocRef.current)) {
        reportErrorRef.current(SCRIPT_DISCARDED, [], 'scr');
        return;
      }
      finishScrRef.current(res, baseDoc, aiCode);
    };
    slices.next(tick);
  };

  /** Apply a finished .scr run (also one that stopped at an error or at Stop: what ran is kept). */
  const finishScr = (res: CadScriptResult, doc: CadDocument, aiCode: boolean) => {
    // What the run left out (IMAGEATTACH and other file pickers), in the UI language (script-svar-01).
    const skipped: OutputLine[] = (res.notices ?? []).map((n) => appLine('info', (l) => scriptNoticeText(n, l)));
    const undoMeta = res.undoMetaMutated
      ? { undoGroupStarts: res.undoGroupStarts, undoMarks: res.undoMarks, undoControl: res.undoControl, undoAuto: res.undoAuto }
      : undefined;
    if (!(res.error && res.commandsExecuted === 0)) {
      commitScriptMutationAndReportSuccess({
        hasError: Boolean(res.error),
        docChanged: res.commandsExecuted > 0 && res.doc !== doc,
        nextDoc: res.doc,
        hostHistoryMutated: res.hostHistoryMutated,
        undoStack: res.undoStack,
        redoStack: res.redoStack,
        undoMeta,
        onApplyScriptHistory: props.onApplyScriptHistory,
        onCommitDoc: props.onCommitDoc,
        onUpdateUndoMeta: props.onUpdateUndoMeta,
        onRunSuccess: props.onRunSuccess,
        singleUndoStep: aiCode,
        baseDoc: doc,
        undoLabel: 'Run Script',
      });
      if (res.lispEnv) {
        const cmdMap: Record<string, string> = {};
        for (const c of res.registeredCommands ?? []) cmdMap[c.toUpperCase()] = c;
        props.onRegisterLispCommands(cmdMap, res.lispEnv as Map<string, unknown>);
      }
      const hostActions = res.requestedHostActions ?? (res.requestedActions ?? []).map((a) => ({ action: a, doc: res.doc, keepDirty: false }));
      runHostActionsFor(hostActions, aiCode, skipped);
    }
    const diff = diffDrawing(doc, res.doc);
    if (res.error) {
      const errText = ranBeforeErrorText(res.error, res.commandsBeforeError ?? res.commandsExecuted);
      reportError(errText, [], langNowRef.current, res.commandsExecuted > 0 && res.doc !== doc, [...scrLogLines(res.logs.slice(-6)), ...skipped]);
      // Partial result before the error: show it. On narrow screens the dock steps aside like after a
      // successful run; reportError already put the error in the command log, where it stays readable.
      const touched = [...diff.created, ...diff.changedIds];
      if (res.doc !== doc) {
        // Also when the partial run only deleted objects: step aside so the result is visible.
        finishRun(true, res.doc, touched);
      }
      return;
    }
    const counts = { ...diff, created: diff.created.length };
    const lines: OutputLine[] = [
      appLine('ok', (l) => scriptFinishedText(res.commandsExecuted, counts, l)),
      ...scrLogLines(res.logs.slice(-8)),
      ...skipped,
    ];
    setOutput(lines);
    props.onLog([lines[0].text]);
    finishRun(res.doc !== doc, res.doc, [...diff.created, ...diff.changedIds]);
  };

  // A long run ends after later renders: use the handlers of the newest render (current props).
  const finishScrRef = useRef(finishScr);
  finishScrRef.current = finishScr;
  const reportErrorRef = useRef(reportError);
  reportErrorRef.current = reportError;

  const runJs = () => {
    const ps = paperSpaceProblem();
    if (ps) {
      reportError(ps);
      return;
    }
    markAiRun();
    const jobId = ++jobRef.current;
    const snapDoc = doc;
    jsAbortRef.current?.abort();
    const ctrl = new AbortController();
    jsAbortRef.current = ctrl;
    setJsBusy(true);
    setOutput([appLine('info', (l) => trUi('Running…', l, 'script'))], 'js');
    props.onBeforeJsRun?.();
    void runJsMacro(buf.code, snapDoc, { selectedIds, signal: ctrl.signal })
      .then((res) => {
        if (!mountedRef.current || jobRef.current !== jobId) return;
        if (!res.ok) {
          const error = res.error ?? 'Macro failed.';
          reportError(error, res.logs, 'js', false, jsErrorNoteText(error) ? [appLine('info', (l) => jsErrorNoteText(error, l))] : []);
          return;
        }
        const counts = {
          created: res.createdIds.length,
          changed: res.modifiedEntities?.length ?? 0,
          deleted: res.deletedIds?.length ?? 0,
          layers: res.addedLayers?.length ?? 0,
        };
        const changedDrawing = counts.created + counts.changed + counts.deleted + counts.layers > 0;
        const check = tryApplyJsPluginDelta(liveDocRef.current, res, snapDoc);
        if (!check.applied) {
          const why = check.conflictReason ?? 'Macro result discarded because the drawing changed.';
          if (!changedDrawing) {
            // A read-only macro changed nothing: show its output, with a note that the values may be out of date.
            setOutput([...res.logs.map((t) => ({ kind: 'info' as const, text: t })), appLine('info', (l) => staleNoteText(why, l))], 'js');
            return;
          }
          reportError(why, res.logs, 'js');
          return;
        }
        const summary = appLine('ok', (l) => runFinishedText('JavaScript', counts, l));
        const succeed = (resultDoc: CadDocument) => {
          if (mountedRef.current) setAiError((e) => (e?.lang === 'js' ? null : e));
          if (mountedRef.current) setOutput([...res.logs.map((t) => ({ kind: 'info' as const, text: t })), summary], 'js');
          props.onLog([summary.text]);
          props.onRunSuccess?.();
          finishRun(changedDrawing, resultDoc, [...res.createdIds, ...(res.modifiedEntities ?? []).map((e) => e.id)]);
        };
        // A read-only macro (e.g. only cad.log) must not dirty the drawing or add an empty undo step.
        if (!changedDrawing) {
          succeed(check.doc);
          return;
        }
        if (mountedRef.current) setOutput([...res.logs.map((t) => ({ kind: 'info' as const, text: t })), appLine('info', (l) => trIn(l, 'Applying the result…'))], 'js');
        // Report success only once the commit has really been applied (TRACE, constraints… can still reject it).
        props.onCommitDoc((d) => applyJsPluginDelta(d, res, snapDoc), true, {
          undoLabel: 'JS Plugin Console',
          onOutcome: (applied, rejected, finalDoc) => {
            if (applied && !rejected) succeed(finalDoc ?? check.doc);
            else
              reportError(
                liveDocRef.current.activeTraceId
                  ? 'TRACE is active: the base drawing is protected, so the macro could not move, delete or restyle it. Nothing was changed. Click "Exit Trace" (or run a macro that only adds new objects) and run it again.'
                  : 'Macro result was not applied: the drawing is protected or changed while it ran. Nothing was changed. Run it again.',
                res.logs,
                'js',
              );
          },
        });
      })
      .finally(() => {
        if (mountedRef.current && jobRef.current === jobId) setJsBusy(false);
      });
  };

  const run = () => {
    if (lang === 'js') runJs();
    else if (lang === 'lisp') runLisp();
    else runScr();
  };

  const cancelJs = () => {
    jobRef.current++;
    jsAbortRef.current?.abort();
    setJsBusy(false);
    setOutput([appLine('error', (l) => trIn(l, 'Macro cancelled.'))], 'js');
    taRef.current?.focus({ preventScroll: true });
  };
  cancelRef.current = cancelJs;

  const onLoadFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    const lower = f.name.toLowerCase();
    const target: ScriptLang = lower.endsWith('.scr') ? 'scr' : lower.endsWith('.lsp') ? 'lisp' : lower.endsWith('.js') ? 'js' : lang;
    // ANSI (Windows-1252) and UTF-16 files keep their æ, ø, å instead of turning into � (gns-scripts-01).
    void f.arrayBuffer().then((bytes) => {
      const txt = decodeScriptFile(bytes);
      if (!mountedRef.current) return; // the console was closed while the file was read
      const buffer = { code: txt, fileName: f.name };
      pendingFile.current = { lang: target, buffer };
      props.onBufferChange(target, buffer);
      if (target === 'lisp') {
        setNewCommands([]);
        setStartupMsg(null);
      }
      if (target !== lang) {
        prevLangRef.current = target;
        props.onLangChange(target);
      }
      const lineTotal = fileLineCount(txt);
      setOutput([appLine('info', (l) => loadedFileText(f.name, lineTotal, SCRIPT_LANG_INFO[target].run, l))], target);
    });
  };

  const onSaveFile = async () => {
    const name = buf.fileName ?? `macro${info.ext}`;
    const blob = new Blob([buf.code], { type: 'text/plain;charset=utf-8' });
    const res = await downloadBlob(blob, name);
    if (res.cancelled) {
      setOutput([appLine('info', (l) => trFmtIn(l, 'Save cancelled ("{name}").', { name }))]);
    } else if (!res.saved) {
      const error = res.error ?? 'Unknown error';
      setOutput([appLine('error', (l) => trFmtIn(l, 'Could not save "{name}": {error}', { name, error: trIn(l, error) }))]);
    } else {
      setOutput([appLine('info', (l) => trFmtIn(l, 'Saved "{name}".', { name }))]);
    }
  };

  const removeStartup = (name: string) => {
    const r = removeStartupLisp(name);
    if (!r.ok) {
      setStartupMsg(r.error ?? 'Could not remove the startup file.');
      return;
    }
    setStartupNames(r.files.map((f) => f.name));
    setStartupMsg(trFmt('"{name}" removed from startup.', { name }));
  };

  const toggleStartup = (on: boolean) => {
    if (!props.startupActive) return;
    if (!on) {
      removeStartup(startupName);
      return;
    }
    if (ranCode !== buf.code) {
      setStartupMsg(tr('The code changed since it last ran — run it again (Ctrl+Enter) before adding it to startup.'));
      return;
    }
    const r = upsertStartupLisp(startupName, ranCode);
    if (!r.ok) {
      setStartupMsg(r.error ?? 'Could not save.');
      return;
    }
    setStartupNames(r.files.map((f) => f.name));
    setStartupMsg(trFmt('"{name}" now loads in every drawing (its commands only — it never changes a drawing on open).', { name: startupName }));
  };

  const applyAiProposal = (target: ScriptLang, code: string, meta: Omit<ScriptAiMeta, 'previous' | 'pending'>) => {
    const current = buffersRef.current[target];
    // Discard goes back to what the user had before AI started, also after "Send error to AI". Once the user
    // has changed the code by hand, that edited code is their work: a new suggestion can be discarded back to it.
    const previous = current.ai && !current.ai.edited ? current.ai.previous : { code: current.code, fileName: current.fileName };
    props.onBufferChange(target, { code, ai: { ...meta, previous, pending: true } });
    setAiError((e) => (e?.lang === target ? null : e));
    if (target !== langNowRef.current) {
      prevLangRef.current = target;
      props.onLangChange(target);
    }
    if (target === 'lisp') {
      setNewCommands([]);
      setStartupMsg(null);
    }
    setOutput([{ kind: 'info', text: trBi('AI suggestion is in the editor. Check it, then click Run, Edit or Discard.', 'AI-forslaget står i editoren. Kontrollér det, og klik så på Kør, Ret eller Kassér.', uiLang) }], target);
  };
  // Edit keeps the suggestion open (Run / Discard stay available) and puts the cursor in the code.
  const editAiProposal = () => {
    const ta = taRef.current;
    if (ta) {
      ta.focus();
      ta.setSelectionRange(0, 0);
      ta.scrollTop = 0;
    }
  };
  const discardAiProposal = () => {
    if (!buf.ai) return;
    props.onBufferChange(lang, buf.ai.previous);
    if (aiError?.lang === lang) setAiError(null);
    setOutput([{ kind: 'info', text: trBi('AI suggestion discarded. Your earlier code is back.', 'AI-forslaget er kasseret. Din tidligere kode er tilbage.', uiLang) }]);
    taRef.current?.focus({ preventScroll: true });
  };

  return (
    <aside
      className="cad-dock-panel right-dock script-dock"
      data-testid="script-console"
      aria-label={tr("Scripts and macros")}
      onKeyDown={(e) => {
        // Esc: stop a running macro first, otherwise close the console (the code is kept).
        if (e.key !== 'Escape' || e.defaultPrevented) return;
        e.preventDefault();
        e.stopPropagation();
        if (jsBusy) cancelJs();
        else props.onClose();
      }}
    >
      <div className="dock-header">
        <span>{tr("Scripts &amp; Macros")}</span>
        <span style={{ display: 'inline-flex', gap: 4 }}>
          <button type="button" className="dock-close" title={tr("Help for this language (F1)")} aria-label={tr("Help")} onClick={() => props.onOpenHelp(info.help)}>
            ?
          </button>
          <button type="button" className="dock-close" title={tr("Close (Esc) — your code is kept")} aria-label={tr("Close script console")} onClick={() => props.onClose()}>
            ✕
          </button>
        </span>
      </div>
      <div className="dock-body script-dock-body">
        <div className="script-lang-tabs" role="tablist" aria-label={tr("Language")}>
          {LANG_ORDER.map((l) => (
            <button
              key={l}
              type="button"
              role="tab"
              aria-selected={lang === l}
              data-testid={`script-lang-${l}`}
              className={`mini-btn ${lang === l ? 'accent' : ''}`}
              onClick={() => switchLang(l)}
            >
              {SCRIPT_LANG_INFO[l].tab}
            </button>
          ))}
        </div>
        <p className="prop-hint script-intro">{tr(info.intro)}</p>
        <div className="mini-row script-toolbar">
          <button type="button" className="mini-btn" onClick={() => fileRef.current?.click()} data-testid="script-load">
            {tr("Load…")}
          </button>
          <input
            ref={fileRef}
            type="file"
            accept=".lsp,.scr,.js,.txt"
            style={{ display: 'none' }}
            data-testid="script-file-input"
            onChange={onLoadFile}
          />
          <button type="button" className="mini-btn" onClick={onSaveFile} data-testid="script-save">
            {tr("Save…")}
          </button>
          <select
            className="script-example-select"
            aria-label={tr("Insert example")}
            value=""
            onChange={(e) => {
              const ex = SCRIPT_EXAMPLES[lang][Number(e.target.value)];
              if (ex) {
                setCode(localizeExampleCode(ex.code, uiLang), null, false);
                if (lang === 'lisp') {
                  setNewCommands([]);
                  setStartupMsg(null);
                }
                setOutput([{ kind: 'info', text: trFmt('Example "{name}" inserted. Press {run}.', { name: tr(ex.label), run: tr(info.run) }) }]);
              }
            }}
          >
            <option value="">{tr("Example…")}</option>
            {SCRIPT_EXAMPLES[lang].map((ex, i) => (
              <option key={ex.label} value={i}>
                {tr(ex.label)}
              </option>
            ))}
          </select>
        </div>
        {aiOn && ScriptAiAssist && (
          <React.Suspense fallback={null}>
            <ScriptAiAssist
              lang={lang}
              buffer={buf}
              doc={doc}
              selectedIds={selectedIds}
              openSignal={props.aiOpenSignal}
              busy={jsBusy || scrRun !== null}
              lastError={aiError}
              onProposal={applyAiProposal}
              onRun={() => {
                if (!jsBusy && !scrRun) run();
              }}
              onEdit={editAiProposal}
              onFocusEditor={() => taRef.current?.focus()}
              onDiscard={discardAiProposal}
              onOpenHelp={props.onOpenHelp}
            />
          </React.Suspense>
        )}
        {buf.fileName && <div className="prop-hint script-file-name">{tr("File:")} {buf.fileName}</div>}
        <div className="script-editor">
          <div className="script-gutter" ref={gutterRef} aria-hidden="true">
            {Array.from({ length: lineCount }, (_, i) => (
              <div key={i}>{i + 1}</div>
            ))}
          </div>
          <textarea
            ref={taRef}
            data-testid="script-editor"
            aria-label={trFmt('{language} code', { language: info.tab })}
            spellCheck={false}
            value={buf.code}
            onChange={(e) => setCode(e.target.value)}
            onScroll={(e) => {
              if (gutterRef.current) gutterRef.current.scrollTop = e.currentTarget.scrollTop;
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                if (!jsBusy && !scrRun) run();
              }
            }}
          />
        </div>
        <div className="script-context">
          <label>
            {tr("New objects go on layer")}{' '}
            <select value={doc.currentLayer || '0'} onChange={(e) => props.onSetCurrentLayer(e.target.value)} data-testid="script-layer">
              {doc.layers.map((l) => (
                <option key={l.name} value={l.name}>
                  {l.name}
                </option>
              ))}
            </select>
          </label>
          <span className="prop-hint" data-testid="script-selection-info">
            {selectionText(selCount, lang === 'js' ? 'cad.getSelection()' : lang === 'lisp' ? '(ssget "I")' : tr('used by MOVE/ERASE…'), uiLang)}
          </span>
        </div>
        <div className="mini-row">
          <button
            ref={runBtnRef}
            type="button"
            className="btn-primary"
            data-testid="script-run"
            disabled={jsBusy || scrRun !== null || (lang === 'js' && !isJsMacroSupported())}
            title={lang === 'js'
              ? tr('Run (Ctrl+Enter). One Ctrl+Z undoes the whole run.')
              : tr('Run (Ctrl+Enter). One Ctrl+Z normally undoes the run. Code or drawing UNDO settings can change this.')}
            onClick={run}
          >
            {jsBusy ? (lang === 'js' ? tr('Running…', 'script') : tr('JS macro running… (Esc cancels)')) : tr(info.run)}
          </button>
          {jsBusy && (
            <button type="button" className="btn-secondary" onClick={cancelJs}>
              {tr("Cancel")}
            </button>
          )}
        </div>
        {lang === 'js' && !isJsMacroSupported() && (
          <div className="prop-hint" data-testid="script-js-unsupported">
            {tr("This browser cannot run JavaScript macros (it has no Web Workers). Switch to the LISP or .scr tab — they work here.")}
          </div>
        )}
        {output.length > 0 && (
          <div className="script-output" role="status" aria-live="polite" data-testid="script-output">
            {output.map((o, i) => (
              <div key={i} className={`script-out-${o.kind}`}>
                {o.view ? o.view(uiLang) : o.text}
              </div>
            ))}
          </div>
        )}
        {lang === 'lisp' && loadedNewCommands.length < newCommands.length && (
          <div className="prop-hint" data-testid="script-cmds-other-drawing">
            {otherDrawingText(newCommands.filter((c) => !loadedNewCommands.includes(c)), uiLang)}
          </div>
        )}
        {lang === 'lisp' && loadedNewCommands.length > 0 && (
          <div className="script-newcmds">
            {loadedNewCommands.map((c) => (
              <button key={c} type="button" className="mini-btn accent" data-testid={`script-run-cmd-${c}`} disabled={jsBusy} onClick={() => runNewCommand(c)}>
                {tr("Run")} {c}
              </button>
            ))}
            <label className="check-inline">
              <input
                type="checkbox"
                checked={inStartup}
                disabled={!props.startupActive || (!inStartup && ranCode !== buf.code)}
                onChange={(e) => toggleStartup(e.target.checked)}
                data-testid="script-startup-toggle"
              />
              <span className="script-startup-name">
                {tr("Load")} {startupName} {tr("in every drawing")}
                {!props.startupActive
                  ? <span className="prop-hint"> {tr('(enable Preview features in Settings first)')}</span>
                  : !inStartup && ranCode !== buf.code && <span className="prop-hint"> {tr('(run the edited code first)')}</span>}
              </span>
            </label>
          </div>
        )}
        {startupMsg && lang === 'lisp' && <div role="status" className="prop-hint script-startup-status">{startupMsg}</div>}
        {lang === 'lisp' && startupNames.length > 0 && (
          <details className="script-details">
            <summary>{props.startupActive ? tr('Loaded in every drawing') : tr('Startup files (Preview features off)')} ({startupNames.length})</summary>
            {startupNames.map((n) => (
              <div key={n} className="mini-row" style={{ justifyContent: 'space-between' }}>
                <span className="script-startup-name">{n}</span>
                <button type="button" className="mini-btn" aria-label={trFmt('Stop loading {name}', { name: n })} onClick={() => removeStartup(n)}>
                  ×
                </button>
              </div>
            ))}
          </details>
        )}
        {lang === 'js' && (
          <details className="script-details">
            <summary>{tr("cad API")}</summary>
            <pre className="script-api">{JS_MACRO_API_DOC}</pre>
          </details>
        )}
      </div>
      {scrRun &&
        typeof document !== 'undefined' &&
        createPortal(
          // Covers the whole app while a long .scr runs: no clicks on the drawing, Ribbon or tabs (keys are blocked
          // by the app's input guard, where Esc stops the run).
          <div
            className="script-run-shield"
            data-testid="script-run-overlay"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="script-run-title"
            aria-describedby="script-run-hint"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => e.preventDefault()}
          >
            <div className="script-run-card">
              <div id="script-run-title" className="script-run-title">
                {tr('Running…', 'script')} {buf.fileName ?? SCRIPT_LANG_INFO.scr.tab}
              </div>
              <div className="script-run-progress" data-testid="script-run-progress">
                {trFmt('Line {line} of {total}', { line: scrRun.line, total: scrRun.total })}
              </div>
              <progress
                className="script-run-bar"
                max={Math.max(1, scrRun.total)}
                value={Math.min(scrRun.line, scrRun.total)}
                aria-label={trFmt('Line {line} of {total}', { line: scrRun.line, total: scrRun.total })}
              />
              <p id="script-run-hint" className="prop-hint">
                {tr('Esc or Stop ends the script between two commands. What has run is kept as one undo step.')}
              </p>
              <button
                ref={stopBtnRef}
                type="button"
                className="btn-secondary"
                data-testid={SCRIPT_RUN_STOP_TESTID}
                onClick={() => scrJobRef.current?.requestStop()}
              >
                {tr('Stop')}
              </button>
            </div>
          </div>,
          document.body,
        )}
    </aside>
  );
};
