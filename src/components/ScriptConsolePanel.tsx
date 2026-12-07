import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { CadDocument } from '@core/index';
import {
  JS_MACRO_API_DOC,
  applyJsPluginDelta,
  isJsMacroSupported,
  readStartupLisp,
  removeStartupLisp,
  runAutoLisp,
  runCadScript,
  runJsMacro,
  tryApplyJsPluginDelta,
  upsertStartupLisp,
  type HostHistoryState,
  type UndoControlMode,
} from '@scripting/index';

export type ScriptLang = 'lisp' | 'scr' | 'js';

export interface ScriptBuffer {
  code: string;
  fileName?: string;
}

type UndoMeta = { undoGroupStarts?: number[]; undoMarks?: number[]; undoControl?: UndoControlMode; undoAuto?: boolean };

export interface ScriptConsolePanelProps {
  lang: ScriptLang;
  onLangChange: (lang: ScriptLang) => void;
  buffers: Record<ScriptLang, ScriptBuffer>;
  onBufferChange: (lang: ScriptLang, next: ScriptBuffer) => void;
  doc: CadDocument;
  selectedIds: ReadonlySet<string>;
  lispEnv: Map<string, unknown>;
  hostHistory: HostHistoryState;
  onApplyScriptHistory: (doc: CadDocument, undoStack: CadDocument[], redoStack: CadDocument[], undoMeta?: UndoMeta) => void;
  onUpdateUndoMeta: (undoMeta: UndoMeta) => void;
  onCommitDoc: (
    patch: (d: CadDocument) => CadDocument,
    pushUndo?: boolean,
    opts?: { preFinalized?: boolean; onOutcome?: (applied: boolean) => void },
  ) => void;
  onLog: (lines: string[]) => void;
  onRegisterLispCommands: (cmds: Record<string, string>, nextEnv: Map<string, unknown>) => void;
  onRunHostAction: (action: string, overrideDoc?: CadDocument, keepDirty?: boolean) => void;
  onRunCommand: (cmd: string, fromCli?: boolean) => void;
  onSetCurrentLayer: (name: string) => void;
  /** Make sure the given objects are visible on the canvas (zoom out if needed). */
  onRevealEntities: (doc: CadDocument, ids: string[]) => void;
  onOpenHelp: (articleId: string) => void;
  onClose: () => void;
}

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
    intro: 'AutoCAD-style LISP: loops, maths and your own commands with (defun c:NAME …).',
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

export const SCRIPT_EXAMPLES: Record<ScriptLang, Array<{ label: string; code: string }>> = {
  scr: [
    {
      label: 'Row of 6 holes',
      code: '; Row of 6 holes Ø12 with 50 mm spacing\n; Each line is what you would type in the command line.\nCIRCLE 35,60 6\nCIRCLE 85,60 6\nCIRCLE 135,60 6\nCIRCLE 185,60 6\nCIRCLE 235,60 6\nCIRCLE 285,60 6\n',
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
      code: '; Defines the command NUMBER. Select circles, then type NUMBER.\n(defun c:NUMBER (/ ss i pt)\n  (setq ss (ssget "I" \'((0 . "CIRCLE"))))\n  (if (null ss)\n    (princ "Select some circles first, then run NUMBER.")\n    (progn\n      (setq i 0)\n      (repeat (sslength ss)\n        (setq pt (cdr (assoc 10 (entget (ssname ss i)))))\n        (entmake (list \'(0 . "TEXT") (cons 10 (list (- (car pt) 3) (+ (cadr pt) 12))) \'(40 . 8) (cons 1 (itoa (1+ i)))))\n        (setq i (1+ i))\n      )\n      (princ (strcat (itoa i) " holes numbered."))\n    )\n  )\n  (princ)\n)\n',
    },
  ],
  js: [
    {
      label: 'Flange with 6 holes',
      code: '// Flange: 6 holes on a circle + outer ring\nconst r = 40;\nfor (let i = 0; i < 6; i++) {\n  const a = (i * 2 * Math.PI) / 6;\n  cad.addCircle(Math.cos(a) * r, Math.sin(a) * r, 4);\n}\ncad.addCircle(0, 0, r + 15);\ncad.log(`Flange with ${6} holes drawn.`);\n',
    },
    {
      label: 'Number selected holes',
      code: '// Select circles first, then Run.\nconst holes = cad.getSelection().filter((e) => e.type === "circle");\nif (holes.length === 0) cad.log("Select some circles first.");\nholes.forEach((h, i) => cad.addText(h.cx - 3, h.cy + 12, `${i + 1}`, 8));\ncad.log(`${holes.length} holes numbered.`);\n',
    },
  ],
};

interface OutputLine {
  kind: 'ok' | 'error' | 'info';
  text: string;
}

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

function errorLineOf(msg: string): number | null {
  const m = /^Line (\d+):/.exec(msg) ?? /script line (\d+)/.exec(msg);
  return m ? Number(m[1]) : null;
}

export const ScriptConsolePanel: React.FC<ScriptConsolePanelProps> = (props) => {
  const { lang, buffers, doc, selectedIds } = props;
  const buf = buffers[lang];
  const info = SCRIPT_LANG_INFO[lang];
  const [output, setOutput] = useState<OutputLine[]>([]);
  const [newCommands, setNewCommands] = useState<string[]>([]);
  const [jsBusy, setJsBusy] = useState(false);
  const [startupNames, setStartupNames] = useState<string[]>(() => readStartupLisp().map((f) => f.name));
  const [startupMsg, setStartupMsg] = useState<string | null>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const gutterRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const jsAbortRef = useRef<AbortController | null>(null);
  const jobRef = useRef(0);
  const liveDocRef = useRef(doc);
  liveDocRef.current = doc;
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      jobRef.current++;
      jsAbortRef.current?.abort();
    };
  }, []);
  useEffect(() => {
    setOutput([]);
    setNewCommands([]);
  }, [lang]);

  const lineCount = useMemo(() => Math.max(1, buf.code.split('\n').length), [buf.code]);
  const selCount = useMemo(() => doc.entities.reduce((n, e) => n + (selectedIds.has(e.id) ? 1 : 0), 0), [doc.entities, selectedIds]);
  const startupName = buf.fileName ?? 'console.lsp';
  const inStartup = startupNames.some((n) => n.toLowerCase() === startupName.toLowerCase());

  const setCode = (code: string, fileName = buf.fileName) => props.onBufferChange(lang, { code, fileName });

  const focusLine = (line: number | null) => {
    const ta = taRef.current;
    if (!ta || !line) return;
    const [s, e] = lineRange(ta.value, line);
    ta.focus();
    ta.setSelectionRange(s, e);
    const lh = parseFloat(getComputedStyle(ta).lineHeight) || 16;
    ta.scrollTop = Math.max(0, (line - 3) * lh);
  };

  const reportError = (msg: string, logs: string[] = []) => {
    setOutput([{ kind: 'error', text: msg }, ...logs.map((t) => ({ kind: 'info' as const, text: t }))]);
    props.onLog([`${info.run}: ${msg}`]);
    focusLine(errorLineOf(msg));
  };

  const newIdsBetween = (before: CadDocument, after: CadDocument): string[] => {
    const had = new Set(before.entities.map((e) => e.id));
    return after.entities.filter((e) => !had.has(e.id)).map((e) => e.id);
  };

  const describeResult = (created: number, changed: number) => {
    const parts: string[] = [];
    if (created) parts.push(`${created} new object${created === 1 ? '' : 's'}`);
    if (changed) parts.push(`${changed} changed`);
    return parts.length ? parts.join(', ') : 'no drawing changes';
  };

  const runLisp = () => {
    const res = runAutoLisp(buf.code, doc, props.lispEnv, props.hostHistory, { selection: selectedIds });
    if (res.error) {
      reportError(res.error, res.output);
      return;
    }
    const undoMeta = res.undoMetaMutated
      ? { undoGroupStarts: res.undoGroupStarts, undoMarks: res.undoMarks, undoControl: res.undoControl, undoAuto: res.undoAuto }
      : undefined;
    if (res.hostHistoryMutated && res.undoStack && res.redoStack) {
      props.onApplyScriptHistory(res.doc, res.undoStack, res.redoStack, undoMeta);
    } else {
      if (res.doc !== doc) props.onCommitDoc(() => res.doc, true, { preFinalized: true });
      if (undoMeta) props.onUpdateUndoMeta(undoMeta);
    }
    const cmdMap: Record<string, string> = {};
    for (const c of res.registeredCommands) cmdMap[c.toUpperCase()] = c;
    props.onRegisterLispCommands(cmdMap, res.env as Map<string, unknown>);
    const hostActions = res.requestedHostActions ?? (res.requestedActions ?? []).map((a) => ({ action: a, doc: res.doc, keepDirty: false }));
    for (const ha of hostActions) props.onRunHostAction(ha.action, ha.doc, ha.keepDirty);
    const created = newIdsBetween(doc, res.doc);
    const lines: OutputLine[] = res.output.map((t) => ({ kind: 'info', text: t }));
    lines.push({ kind: 'ok', text: `LISP finished: ${describeResult(created.length, 0)}.` });
    if (res.registeredCommands.length) {
      lines.push({
        kind: 'ok',
        text: `New command${res.registeredCommands.length > 1 ? 's' : ''} ready: ${res.registeredCommands.map((c) => c.toUpperCase()).join(', ')} — type it in the command line or click Run below.`,
      });
    }
    setOutput(lines);
    setNewCommands(res.registeredCommands.map((c) => c.toUpperCase()));
    props.onLog(lines.map((l) => l.text));
    if (created.length) props.onRevealEntities(res.doc, created);
  };

  const runScr = () => {
    const res = runCadScript(buf.code, doc, props.hostHistory, props.lispEnv, selectedIds);
    const undoMeta = res.undoMetaMutated
      ? { undoGroupStarts: res.undoGroupStarts, undoMarks: res.undoMarks, undoControl: res.undoControl, undoAuto: res.undoAuto }
      : undefined;
    if (!(res.error && res.commandsExecuted === 0)) {
      if (res.hostHistoryMutated && res.undoStack && res.redoStack) {
        props.onApplyScriptHistory(res.doc, res.undoStack, res.redoStack, undoMeta);
      } else {
        if (res.commandsExecuted > 0 && res.doc !== doc) props.onCommitDoc(() => res.doc, true, { preFinalized: true });
        if (undoMeta) props.onUpdateUndoMeta(undoMeta);
      }
      if (res.lispEnv) {
        const cmdMap: Record<string, string> = {};
        for (const c of res.registeredCommands ?? []) cmdMap[c.toUpperCase()] = c;
        props.onRegisterLispCommands(cmdMap, res.lispEnv as Map<string, unknown>);
      }
      const hostActions = res.requestedHostActions ?? (res.requestedActions ?? []).map((a) => ({ action: a, doc: res.doc, keepDirty: false }));
      for (const ha of hostActions) props.onRunHostAction(ha.action, ha.doc, ha.keepDirty);
    }
    const created = newIdsBetween(doc, res.doc);
    if (res.error) {
      reportError(`${res.error}${res.commandsExecuted ? ` (${res.commandsExecuted} command(s) ran before the error)` : ''}`, res.logs.slice(-6));
      if (created.length) props.onRevealEntities(res.doc, created);
      return;
    }
    const lines: OutputLine[] = [
      { kind: 'ok', text: `Script finished: ${res.commandsExecuted} command(s), ${describeResult(created.length, 0)}.` },
      ...res.logs.slice(-8).map((t) => ({ kind: 'info' as const, text: t })),
    ];
    setOutput(lines);
    setNewCommands([]);
    props.onLog([lines[0].text]);
    if (created.length) props.onRevealEntities(res.doc, created);
  };

  const runJs = () => {
    const jobId = ++jobRef.current;
    const snapDoc = doc;
    jsAbortRef.current?.abort();
    const ctrl = new AbortController();
    jsAbortRef.current = ctrl;
    setJsBusy(true);
    setOutput([{ kind: 'info', text: 'Running…' }]);
    void runJsMacro(buf.code, snapDoc, { selectedIds, signal: ctrl.signal })
      .then((res) => {
        if (!mountedRef.current || jobRef.current !== jobId) return;
        if (!res.ok) {
          reportError(res.error ?? 'Macro failed.', res.logs);
          return;
        }
        const check = tryApplyJsPluginDelta(liveDocRef.current, res, snapDoc);
        if (!check.applied) {
          reportError(check.conflictReason ?? 'Macro result discarded because the drawing changed.', res.logs);
          return;
        }
        const created = res.createdIds.length;
        const changed = (res.modifiedEntities?.length ?? 0) + (res.deletedIds?.length ?? 0);
        props.onCommitDoc((d) => applyJsPluginDelta(d, res, snapDoc), true, {
          onOutcome: (applied) => {
            if (!applied && mountedRef.current) reportError('Macro result discarded because the drawing changed while it ran.');
          },
        });
        const summary = `JavaScript finished: ${describeResult(created, changed)}.`;
        setOutput([...res.logs.map((t) => ({ kind: 'info' as const, text: t })), { kind: 'ok', text: summary }]);
        props.onLog([summary]);
        if (created) props.onRevealEntities(check.doc, res.createdIds);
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
    setOutput([{ kind: 'error', text: 'Macro cancelled.' }]);
  };

  const onLoadFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    const lower = f.name.toLowerCase();
    const target: ScriptLang = lower.endsWith('.scr') ? 'scr' : lower.endsWith('.lsp') ? 'lisp' : lower.endsWith('.js') ? 'js' : lang;
    void f.text().then((txt) => {
      props.onBufferChange(target, { code: txt, fileName: f.name });
      if (target !== lang) props.onLangChange(target);
      setOutput([{ kind: 'info', text: `Loaded "${f.name}" (${txt.split('\n').length} lines). Press ${SCRIPT_LANG_INFO[target].run} to run it.` }]);
      requestAnimationFrame(() => {
        if (taRef.current) taRef.current.scrollTop = 0;
      });
    });
  };

  const onSaveFile = () => {
    const name = buf.fileName ?? `macro${info.ext}`;
    const blob = new Blob([buf.code], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 0);
    setOutput([{ kind: 'info', text: `Saved "${name}" to your downloads.` }]);
  };

  const toggleStartup = (on: boolean) => {
    const r = on ? upsertStartupLisp(startupName, buf.code) : removeStartupLisp(startupName);
    if (!r.ok) {
      setStartupMsg(r.error ?? 'Could not save.');
      return;
    }
    setStartupNames(r.files.map((f) => f.name));
    setStartupMsg(on ? `"${startupName}" now loads in every drawing (its commands only — it never changes a drawing on open).` : `"${startupName}" removed from startup.`);
  };

  const removeStartup = (name: string) => {
    const r = removeStartupLisp(name);
    if (r.ok) setStartupNames(r.files.map((f) => f.name));
  };

  return (
    <aside className="cad-dock-panel right-dock script-dock" data-testid="script-console" aria-label="Scripts and macros">
      <div className="dock-header">
        <span>Scripts &amp; Macros</span>
        <span style={{ display: 'inline-flex', gap: 4 }}>
          <button type="button" className="dock-close" title="Help for this language (F1)" aria-label="Help" onClick={() => props.onOpenHelp(info.help)}>
            ?
          </button>
          <button type="button" className="dock-close" title="Close (your code is kept)" aria-label="Close script console" onClick={props.onClose}>
            ✕
          </button>
        </span>
      </div>
      <div className="dock-body script-dock-body">
        <div className="script-lang-tabs" role="tablist" aria-label="Language">
          {LANG_ORDER.map((l) => (
            <button
              key={l}
              type="button"
              role="tab"
              aria-selected={lang === l}
              data-testid={`script-lang-${l}`}
              className={`mini-btn ${lang === l ? 'accent' : ''}`}
              onClick={() => props.onLangChange(l)}
            >
              {SCRIPT_LANG_INFO[l].tab}
            </button>
          ))}
        </div>
        <p className="prop-hint script-intro">{info.intro}</p>
        <div className="mini-row script-toolbar">
          <button type="button" className="mini-btn" onClick={() => fileRef.current?.click()} data-testid="script-load">
            Load…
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
            Save…
          </button>
          <select
            className="script-example-select"
            aria-label="Insert example"
            value=""
            onChange={(e) => {
              const ex = SCRIPT_EXAMPLES[lang][Number(e.target.value)];
              if (ex) {
                setCode(ex.code, undefined);
                setOutput([{ kind: 'info', text: `Example "${ex.label}" inserted. Press ${info.run}.` }]);
              }
            }}
          >
            <option value="">Example…</option>
            {SCRIPT_EXAMPLES[lang].map((ex, i) => (
              <option key={ex.label} value={i}>
                {ex.label}
              </option>
            ))}
          </select>
        </div>
        {buf.fileName && <div className="prop-hint script-file-name">File: {buf.fileName}</div>}
        <div className="script-editor">
          <div className="script-gutter" ref={gutterRef} aria-hidden="true">
            {Array.from({ length: lineCount }, (_, i) => (
              <div key={i}>{i + 1}</div>
            ))}
          </div>
          <textarea
            ref={taRef}
            data-testid="script-editor"
            aria-label={`${info.tab} code`}
            spellCheck={false}
            value={buf.code}
            onChange={(e) => setCode(e.target.value)}
            onScroll={(e) => {
              if (gutterRef.current) gutterRef.current.scrollTop = e.currentTarget.scrollTop;
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                if (!jsBusy) run();
              }
            }}
          />
        </div>
        <div className="script-context">
          <label>
            New objects go on layer{' '}
            <select value={doc.currentLayer || '0'} onChange={(e) => props.onSetCurrentLayer(e.target.value)} data-testid="script-layer">
              {doc.layers.map((l) => (
                <option key={l.name} value={l.name}>
                  {l.name}
                </option>
              ))}
            </select>
          </label>
          <span className="prop-hint" data-testid="script-selection-info">
            {selCount
              ? `${selCount} selected object${selCount === 1 ? '' : 's'} → ${lang === 'js' ? 'cad.getSelection()' : lang === 'lisp' ? '(ssget "I")' : 'used by MOVE/ERASE…'}`
              : 'Nothing selected (select objects first if the code should work on them).'}
          </span>
        </div>
        <div className="mini-row">
          <button
            type="button"
            className="btn-primary"
            data-testid="script-run"
            disabled={jsBusy || (lang === 'js' && !isJsMacroSupported())}
            title="Run (Ctrl+Enter). One Ctrl+Z undoes the whole run."
            onClick={run}
          >
            {jsBusy ? 'Running…' : info.run}
          </button>
          {jsBusy && (
            <button type="button" className="btn-secondary" onClick={cancelJs}>
              Cancel
            </button>
          )}
        </div>
        {output.length > 0 && (
          <div className="script-output" role="status" aria-live="polite" data-testid="script-output">
            {output.map((o, i) => (
              <div key={i} className={`script-out-${o.kind}`}>
                {o.text}
              </div>
            ))}
          </div>
        )}
        {lang === 'lisp' && newCommands.length > 0 && (
          <div className="script-newcmds">
            {newCommands.map((c) => (
              <button key={c} type="button" className="mini-btn accent" data-testid={`script-run-cmd-${c}`} onClick={() => props.onRunCommand(c, true)}>
                Run {c}
              </button>
            ))}
            <label className="check-inline">
              <input type="checkbox" checked={inStartup} onChange={(e) => toggleStartup(e.target.checked)} data-testid="script-startup-toggle" />
              Load {startupName} in every drawing
            </label>
          </div>
        )}
        {startupMsg && lang === 'lisp' && <div className="prop-hint">{startupMsg}</div>}
        {lang === 'lisp' && startupNames.length > 0 && (
          <details className="script-details">
            <summary>Loaded in every drawing ({startupNames.length})</summary>
            {startupNames.map((n) => (
              <div key={n} className="mini-row" style={{ justifyContent: 'space-between' }}>
                <span>{n}</span>
                <button type="button" className="mini-btn" aria-label={`Stop loading ${n}`} onClick={() => removeStartup(n)}>
                  ×
                </button>
              </div>
            ))}
          </details>
        )}
        {lang === 'js' && (
          <details className="script-details">
            <summary>cad API</summary>
            <pre className="script-api">{JS_MACRO_API_DOC}</pre>
          </details>
        )}
      </div>
    </aside>
  );
};
