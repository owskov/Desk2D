import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  COMMAND_CATALOG,
  MAX_USER_ALIASES,
  builtinMeaningOf,
  canSaveUserAliases,
  formatPgp,
  listBuiltinAliases,
  parsePgp,
  validateAliasBinding,
  type AliasValidation,
  type CadDocument,
} from '@core/index';
import { useUiI18n } from './UiLanguageContext';

export interface AliasEditorProps {
  doc: CadDocument;
  userAliases: Record<string, string>;
  /** False while Scripts & Macros (Preview) is off: "all drawings" shortcuts only work with the group on. */
  userAliasesActive?: boolean;
  onSetUserAliases: (next: Record<string, string>) => void;
  lispCommands: Record<string, string>;
  onCommitDoc: (patch: (d: CadDocument) => CadDocument, pushUndo?: boolean) => void;
  onLog: (lines: string[]) => void;
  onDownloadBlob: (blob: Blob, filename: string) => void;
  onClose: () => void;
}

type Scope = 'user' | 'drawing';

/** ALIASEDIT: create, check and manage command shortcuts. */
export const AliasEditor: React.FC<AliasEditorProps> = ({ doc, userAliases, userAliasesActive = true, onSetUserAliases, lispCommands, onCommitDoc, onLog, onDownloadBlob, onClose }) => {
  const { tr } = useUiI18n();
  const [alias, setAlias] = useState('');
  const [target, setTarget] = useState('');
  // With Preview off only drawing shortcuts are active, so never offer a save that would not work.
  const [scope, setScope] = useState<Scope>(userAliasesActive ? 'user' : 'drawing');
  const [problem, setProblem] = useState<AliasValidation | null>(null);
  const [pendingOverride, setPendingOverride] = useState<AliasValidation | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [pendingImport, setPendingImport] = useState<{ file: string; ok: Record<string, string>; overrides: Array<{ alias: string; target: string; current: string }>; note: string } | null>(null);
  const pgpRef = useRef<HTMLInputElement>(null);
  const mountedRef = useRef(true);
  const importSeqRef = useRef(0);
  const [loadedPgp, setLoadedPgp] = useState<{ file: string; text: string; scope: Scope } | null>(null);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const drawingAliases = doc.customAliases ?? {};
  // Only shortcuts that are active right now count for warnings and override checks.
  const merged = useMemo(() => (userAliasesActive ? { ...userAliases, ...drawingAliases } : { ...drawingAliases }), [userAliasesActive, userAliases, drawingAliases]);
  const lispNames = Object.keys(lispCommands).map((k) => k.replace(/^C:/, ''));
  const builtins = useMemo(() => listBuiltinAliases(), []);
  const shownBuiltins = useMemo(() => {
    const q = filter.trim().toUpperCase();
    return q ? builtins.filter((b) => b.alias.includes(q) || b.command.includes(q) || b.label.toUpperCase().includes(q)) : builtins;
  }, [builtins, filter]);

  const aliasUp = alias.trim().toUpperCase();
  const liveMeaning = aliasUp ? (merged[aliasUp] ? { current: merged[aliasUp], builtin: false } : builtinMeaningOf(aliasUp) ? { current: builtinMeaningOf(aliasUp)!, builtin: true } : null) : null;

  // Same cap in both scopes: thousands of shortcuts would slow down every Ribbon tooltip.
  const scopeAliases = scope === 'user' ? userAliases : drawingAliases;
  const userFull = (a: string) => !(a in scopeAliases) && Object.keys(scopeAliases).length >= MAX_USER_ALIASES;

  // A pending confirmation belongs to the scope it was checked in: changing scope cancels it.
  const changeScope = (s: Scope) => {
    setScope(s);
    setPendingOverride(null);
    setPendingImport(null);
    setNotice(null);
  };

  const save = (v: AliasValidation) => {
    if (userFull(v.alias)) {
      setNotice(
        scope === 'user'
          ? `Not saved: all drawings already have ${MAX_USER_ALIASES} shortcuts. Remove one below, or choose "This drawing only".`
          : `Not saved: this drawing already has ${MAX_USER_ALIASES} shortcuts. Remove one below first.`,
      );
      setPendingOverride(null);
      return;
    }
    if (scope === 'user') {
      onSetUserAliases({ ...userAliases, [v.alias]: v.target });
    } else {
      onCommitDoc((d) => ({ ...d, customAliases: { ...(d.customAliases ?? {}), [v.alias]: v.target } }), true);
    }
    const where = scope === 'user' ? 'all drawings' : 'this drawing';
    const shadow = scope === 'user' && drawingAliases[v.alias] && drawingAliases[v.alias] !== v.target ? drawingAliases[v.alias] : null;
    onLog([`ALIASEDIT: ${v.alias} now runs ${v.target}${v.targetKind === 'lisp' ? ' (LISP command)' : ''} in ${where}.`]);
    const sessionOnly = scope === 'user' && !canSaveUserAliases();
    setNotice(
      shadow
        ? `Saved for all drawings — but this drawing has its own ${v.alias} → ${shadow}, which still wins here. Remove it below to use ${v.target}.`
        : sessionOnly
          ? `Type ${v.alias} to run ${v.target} — for this session only: this browser does not allow saving settings (private window or blocked site data). Choose "This drawing only" to keep it in the .f2d file.`
          : `Saved: type ${v.alias} to run ${v.target} (${where}).`,
    );
    setAlias('');
    setTarget('');
    setProblem(null);
    setPendingOverride(null);
  };

  // Confirm overwriting what the chosen scope would replace: a user-wide save replaces the user-wide binding
  // (a drawing's own shortcut only shadows it here); a drawing save overrides what runs in this drawing now.
  const overrideBasis = scope === 'user' ? userAliases : merged;

  const bind = () => {
    const v = validateAliasBinding(alias, target, { customAliases: overrideBasis, lispCommands });
    setNotice(null);
    if (!v.ok) {
      setProblem(v);
      setPendingOverride(null);
      return;
    }
    setProblem(null);
    if (v.overrides) {
      setPendingOverride(v);
      return;
    }
    save(v);
  };

  const removeAlias = (a: string, from: Scope) => {
    if (from === 'user') {
      const next = { ...userAliases };
      delete next[a];
      onSetUserAliases(next);
    } else {
      onCommitDoc((d) => {
        const next = { ...(d.customAliases ?? {}) };
        delete next[a];
        return { ...d, customAliases: next };
      }, true);
    }
    onLog([`ALIASEDIT: Removed shortcut ${a}.`]);
  };

  const importPgp = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    const importScope = scope;
    const seq = ++importSeqRef.current;
    void f.text().then((txt) => {
      if (!mountedRef.current) return; // ALIASEDIT was closed while the file was read: import nothing
      if (seq !== importSeqRef.current) return; // a newer file was picked meanwhile: only the last one is imported
      // Validated and merged in the next render, against the shortcuts as they are THEN (not when the file was picked).
      setLoadedPgp({ file: f.name, text: txt, scope: importScope });
    });
  };

  const processPgp = (fileName: string, txt: string) => {
    {
      const f = { name: fileName };
      const { aliases, skipped } = parsePgp(txt);
      const ok: Record<string, string> = {};
      const bad: string[] = [];
      const overrides: Array<{ alias: string; target: string; current: string }> = [];
      let same = 0;
      for (const [a, t] of Object.entries(aliases)) {
        const v = validateAliasBinding(a, t, { customAliases: overrideBasis, lispCommands });
        if (!v.ok) {
          bad.push(`${a}→${t}`);
          continue;
        }
        // "Already set": for all drawings, what the user-wide list says. For this drawing, only what the drawing
        // itself stores (so the .f2d carries it to others), or an untouched built-in. A user-wide L → CIRCLE still
        // makes L, *LINE a real change here, which the override check (against what runs here) asks about.
        const current =
          scope === 'user'
            ? (userAliases[v.alias] ?? builtinMeaningOf(v.alias))
            : (drawingAliases[v.alias] ?? (merged[v.alias] ? undefined : builtinMeaningOf(v.alias)));
        if (current && current.toUpperCase() === v.target) {
          same++; // already does exactly this — nothing to import
          continue;
        }
        if (v.overrides) overrides.push({ alias: v.alias, target: v.target, current: v.overrides.current });
        else ok[v.alias] = v.target;
      }
      const skippedTotal = bad.length + skipped;
      const note = [
        same ? `${same} already set the same way` : '',
        skippedTotal ? `skipped ${skippedTotal} (unknown command or unreadable line${bad.length ? `: ${bad.slice(0, 5).join(', ')}${bad.length > 5 ? ' …' : ''}` : ''})` : '',
      ]
        .filter(Boolean)
        .join('; ');
      if (overrides.length) {
        // Changing existing / built-in shortcuts always needs an explicit OK (same rule as adding one by hand).
        setPendingImport({ file: f.name, ok, overrides, note });
        setNotice(null);
        return;
      }
      finishImport(f.name, ok, note);
    }
  };

  useEffect(() => {
    if (!loadedPgp) return;
    setLoadedPgp(null);
    if (loadedPgp.scope !== scope) {
      // The scope changed while the file was read: never validate for one scope and save into another.
      setNotice(`Import of ${loadedPgp.file} cancelled because "Where to save" changed. Pick the file again.`);
      return;
    }
    processPgp(loadedPgp.file, loadedPgp.text);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once per loaded file with the current lists
  }, [loadedPgp]);

  const finishImport = (file: string, addAll: Record<string, string>, note: string) => {
    // Import into the scope chosen above (with Preview off only "this drawing" is active).
    // All-drawings shortcuts are capped: only what fits is imported, and the rest is reported.
    let add = addAll;
    {
      let room = MAX_USER_ALIASES - Object.keys(scopeAliases).length;
      add = {};
      let dropped = 0;
      for (const [a, t] of Object.entries(addAll)) {
        if (a in scopeAliases) add[a] = t;
        else if (room > 0) {
          add[a] = t;
          room--;
        } else dropped++;
      }
      if (dropped) note = [note, `${dropped} not imported: ${scope === 'user' ? 'all drawings are' : 'a drawing is'} limited to ${MAX_USER_ALIASES} shortcuts`].filter(Boolean).join('; ');
    }
    if (Object.keys(add).length === 0) {
      // Nothing new: no undo step, no dirty drawing.
    } else if (scope === 'user') onSetUserAliases({ ...userAliases, ...add });
    else onCommitDoc((d) => ({ ...d, customAliases: { ...(d.customAliases ?? {}), ...add } }), true);
    const where = scope === 'user' ? (canSaveUserAliases() ? 'all drawings' : 'all drawings, this session only') : 'this drawing';
    const msg = `Imported ${Object.keys(add).length} shortcut(s) from ${file} into ${where}${note ? ` — ${note}` : ''}.`;
    setNotice(msg);
    setPendingImport(null);
    onLog([`ALIASEDIT: ${msg}`]);
  };

  const rows: Array<{ a: string; t: string; from: Scope }> = [
    ...Object.entries(userAliases).map(([a, t]) => ({ a, t, from: 'user' as const })),
    ...Object.entries(drawingAliases).map(([a, t]) => ({ a, t, from: 'drawing' as const })),
  ].sort((x, y) => x.a.localeCompare(y.a));

  return (
    <>
      <div className="modal-header">
        <h3>{tr("Command Shortcuts (ALIASEDIT)")}</h3>
        <button type="button" onClick={onClose} aria-label={tr("Close dialog")} title={tr("Close (Esc)")}>✕</button>
      </div>
      <div className="modal-body" style={{ display: 'grid', gap: 8 }}>
        <p className="prop-hint" style={{ margin: 0 }}>
          {tr("A shortcut is a short name you type in the command line instead of the full command, e.g.")} <code>HUL</code> → <code>CIRCLE</code>{tr(". Letters are not case sensitive.")}
        </p>
        <div style={{ display: 'grid', gridTemplateColumns: '110px 1fr auto', gap: 6, alignItems: 'end' }}>
          <label>
            {tr("Shortcut")}
            <input
              type="text"
              data-testid="alias-input"
              value={alias}
              onChange={(e) => {
                setAlias(e.target.value);
                setProblem(null);
                setPendingOverride(null);
              }}
              placeholder={tr("e.g. HUL")}
              autoCapitalize="characters"
            />
          </label>
          <label>
            {tr("Runs command")}
            <input
              type="text"
              list="alias-command-list"
              data-testid="alias-target"
              value={target}
              onChange={(e) => {
                setTarget(e.target.value);
                setProblem(null);
                setPendingOverride(null);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') bind();
              }}
              placeholder={tr("Pick or type, e.g. CIRCLE")}
            />
            <datalist id="alias-command-list">
              {lispNames.map((n) => (
                <option key={`lisp-${n}`} value={`C:${n}`}>{`${n} (your LISP command)`}</option>
              ))}
              {COMMAND_CATALOG.map((c) => (
                <option key={c.name} value={c.name}>{c.label}</option>
              ))}
            </datalist>
          </label>
          <button type="button" className="btn-primary" data-testid="alias-bind" disabled={!alias.trim() || !target.trim()} onClick={bind}>
            {tr("Add")}
          </button>
        </div>
        <div className="mini-row" role="radiogroup" aria-label={tr("Where to save")}>
          <label className="check-inline">
            <input type="radio" name="alias-scope" data-testid="alias-scope-user" checked={scope === 'user'} disabled={!userAliasesActive} onChange={() => changeScope('user')} /> {tr("All drawings (this computer)")}
            {!userAliasesActive && <span className="prop-hint"> {tr("— needs Scripts &amp; Macros (Settings → Preview features)")}</span>}
          </label>
          <label className="check-inline">
            <input type="radio" name="alias-scope" checked={scope === 'drawing'} onChange={() => changeScope('drawing')} /> {tr("This drawing only (saved in .f2d)")}
          </label>
        </div>
        {liveMeaning && !pendingOverride && !problem && (
          <div className="prop-hint" style={{ margin: 0, color: 'var(--amber)' }} data-testid="alias-live-warning">
            {tr("Note:")} {aliasUp} {tr("already runs")} {liveMeaning.current}
            {liveMeaning.builtin ? ' (built-in shortcut)' : ''}.
          </div>
        )}
        {problem?.error && (
          <div role="alert" data-testid="alias-error" style={{ color: 'var(--red)', fontSize: 12, overflowWrap: 'anywhere' }}>
            {problem.error}{' '}
            {(problem.suggestions ?? []).map((s) => (
              <button key={s} type="button" className="mini-btn" onClick={() => { setTarget(s); setProblem(null); setPendingOverride(null); }}>
                {tr("Use")} {s}
              </button>
            ))}
          </div>
        )}
        {pendingOverride && (
          <div role="alert" data-testid="alias-override-confirm" style={{ border: '1px solid var(--amber)', borderRadius: 4, padding: 8, fontSize: 12 }}>
            <strong>{pendingOverride.alias}</strong> {tr("already runs")} <strong>{pendingOverride.overrides!.current}</strong>
            {pendingOverride.overrides!.kind === 'builtin' ? ' (a built-in shortcut many users rely on)' : ''}{tr(". Change it to")}{' '}
            <strong>{pendingOverride.target}</strong>?
            <div className="mini-row" style={{ marginTop: 6 }}>
              <button type="button" className="mini-btn accent" data-testid="alias-override-yes" onClick={() => save(pendingOverride)}>
                {tr("Yes, change")} {pendingOverride.alias}
              </button>
              <button type="button" className="mini-btn" onClick={() => setPendingOverride(null)}>
                {tr("Cancel")}
              </button>
            </div>
          </div>
        )}
        {pendingImport && (
          <div role="alert" data-testid="alias-import-confirm" style={{ border: '1px solid var(--amber)', borderRadius: 4, padding: 8, fontSize: 12 }}>
            {pendingImport.file} {tr("would change")} {pendingImport.overrides.length} {tr("existing shortcut")}{pendingImport.overrides.length === 1 ? '' : 's'}:{' '}
            {pendingImport.overrides.slice(0, 8).map((o) => `${o.alias} (${o.current} → ${o.target})`).join(', ')}
            {pendingImport.overrides.length > 8 ? ' …' : ''}
            <div className="mini-row" style={{ marginTop: 6 }}>
              <button
                type="button"
                className="mini-btn accent"
                data-testid="alias-import-all"
                onClick={() =>
                  finishImport(pendingImport.file, { ...pendingImport.ok, ...Object.fromEntries(pendingImport.overrides.map((o) => [o.alias, o.target])) }, pendingImport.note)
                }
              >
                {tr("Import all, change them")}
              </button>
              <button
                type="button"
                className="mini-btn"
                data-testid="alias-import-skip"
                onClick={() => finishImport(pendingImport.file, pendingImport.ok, [pendingImport.note, `kept ${pendingImport.overrides.length} existing`].filter(Boolean).join('; '))}
              >
                {tr("Import the rest, keep existing")}
              </button>
              <button type="button" className="mini-btn" onClick={() => setPendingImport(null)}>
                {tr("Cancel")}
              </button>
            </div>
          </div>
        )}
        {notice && <div className="prop-hint" style={{ margin: 0, color: 'var(--green)' }} role="status">{notice}</div>}

        <div>
          <strong style={{ fontSize: 12 }}>{tr("Your shortcuts")}</strong>
          {rows.length === 0 ? (
            <p className="prop-hint" style={{ margin: '4px 0' }}>{tr("None yet.")}</p>
          ) : (
            rows.map(({ a, t, from }) => {
              // The shortcut's own name is now a loaded LISP command: the LISP command wins when typed.
              const clash = Boolean(lispCommands[a] ?? lispCommands[`C:${a}`]);
              const lispTarget = /^C:/i.test(t) ? t.slice(2).toUpperCase() : null;
              const unknown = lispTarget
                ? !(lispCommands[lispTarget] ?? lispCommands[`C:${lispTarget}`])
                : !clash && !validateAliasBinding(a, t, { lispCommands }).ok;
              const inactive = from === 'user' && !userAliasesActive;
              const shadowed = from === 'user' && drawingAliases[a] !== undefined && drawingAliases[a] !== t;
              return (
                <div key={`${from}-${a}`} className="layer-card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                  <span>
                    <code>{a}</code> → <code>{t}</code>{' '}
                    <span className="prop-hint" style={{ margin: 0 }}>{from === 'user' ? 'all drawings' : 'this drawing'}</span>
                    {unknown && <span style={{ color: 'var(--amber)', fontSize: 11 }}> {tr("· command not loaded")}</span>}
                    {clash && <span style={{ color: 'var(--amber)', fontSize: 11 }}> {tr("· a loaded LISP command has the same name and wins")}</span>}
                    {inactive && (
                      <span style={{ color: 'var(--amber)', fontSize: 11 }} data-testid={`alias-inactive-${a}`}>
                        {' '}
                        {tr("· inactive (turn on Scripts &amp; Macros in Preview features)")}
                      </span>
                    )}
                    {shadowed && (
                      <span style={{ color: 'var(--amber)', fontSize: 11 }} data-testid={`alias-shadowed-${a}`}>
                        {' '}
                        {tr("· this drawing uses")} {a} → {drawingAliases[a]}
                      </span>
                    )}
                  </span>
                  <button type="button" className="mini-btn" style={{ flex: '0 0 auto' }} aria-label={`Remove shortcut ${a}`} onClick={() => removeAlias(a, from)}>
                    ×
                  </button>
                </div>
              );
            })
          )}
        </div>
        <div className="mini-row">
          <button type="button" className="mini-btn" onClick={() => pgpRef.current?.click()}>{tr("Import .pgp…")}</button>
          <input ref={pgpRef} type="file" accept=".pgp,.txt" style={{ display: 'none' }} onChange={importPgp} />
          <button
            type="button"
            className="mini-btn"
            disabled={Object.keys(merged).length === 0}
            onClick={() => onDownloadBlob(new Blob([formatPgp(merged)], { type: 'text/plain;charset=utf-8' }), 'desk2d-aliases.pgp')}
          >
            {tr("Export .pgp…")}
          </button>
        </div>
        <details>
          <summary style={{ cursor: 'pointer' }}>{tr("Built-in shortcuts (")}{builtins.length})</summary>
          <input type="search" className="alias-shortcut-filter" placeholder={tr("Filter, e.g. L or CIRCLE")} value={filter} onChange={(e) => setFilter(e.target.value)} />
          <div style={{ maxHeight: 180, overflow: 'auto', fontSize: 12, display: 'grid', gridTemplateColumns: '70px 1fr', gap: '2px 8px' }}>
            {shownBuiltins.map((b) => (
              <React.Fragment key={`${b.alias}-${b.command}`}>
                <code>{b.alias}</code>
                <span>
                  {b.command} <span className="prop-hint" style={{ margin: 0 }}>{b.label}</span>
                </span>
              </React.Fragment>
            ))}
          </div>
        </details>
      </div>
      <div className="modal-footer">
        <button type="button" className="btn-primary" onClick={onClose}>{tr("Close")}</button>
      </div>
    </>
  );
};
