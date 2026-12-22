import { useFieldHistory } from './useFieldHistory';
import { commandOptionLabel, commandPrompt, commandHistoryLine } from '@core/commandDisplay';
import { localizeCommandMeta } from '@core/commands';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AppLanguage,
  filterCommandAutocompleteSuggestions,
  formatCommandAliasHint,
  formatCommandHintTooltip,
  getEffectiveRibbonTabs,
  isCommandInPreview,
  isCommandVisibleInUi,
  isFeatureEnabled,
  isShortPrefixOfOtherCommand,
  resolveCliRibbonTarget,
  RibbonTabId,
  searchCommands,
  tUi,
  VerifiedAutocompleteSuggestion,
} from '@core/index';
import { ActiveCommandState, CommandPointMeta, isCommandTextStep, isObjectPickStep } from '../engine/commandRunner';
import {
  clearCliHint,
  clearRibbonHighlight,
  setCliPreviewCommand,
  subscribePreviewCancel,
  useCliCommandHint,
  useCommandLearningEnabled,
} from './commandLearningStore';
import { useUiI18n } from './UiLanguageContext';

const CLI_PREVIEW_DEBOUNCE_MS = 160;
const CLI_SHORT_PREFIX_DEBOUNCE_MS = 340;

export interface CommandBarActions {
  clear(): void;
  submit(): void;
  leaveReferenceAngle(value: string, backwards: boolean): void;
}

interface CommandBarProps {
  actionsRef?: React.Ref<CommandBarActions>;
  onRotationDraft?: (text: string) => void;
  logs: string[];
  activeCommand: ActiveCommandState | null;
  customAliases?: Record<string, string>;
  lispCommands?: Record<string, string>;
  uiLang?: AppLanguage;
  showPreviewFeatures?: boolean;
  hiddenRibbonTabs?: readonly RibbonTabId[];
  aiEnabled?: boolean;
  inputRef: React.RefObject<HTMLInputElement | null>;
  historyExpanded?: boolean;
  notice?: React.ReactNode;
  onToggleHistory?: () => void;
  onClearLogs?: () => void;
  onSubmit: (value: string, inputMeta?: CommandPointMeta) => void;
  onOptionClick: (keyword: string) => void;
  onCancel: () => void;
}

export const CommandBar: React.FC<CommandBarProps> = ({
  actionsRef,
  onRotationDraft,
  logs: rawLogs,
  activeCommand,
  customAliases,
  lispCommands,
  uiLang = 'en',
  showPreviewFeatures = false,
  hiddenRibbonTabs,
  aiEnabled = false,
  inputRef,
  historyExpanded = false,
  notice,
  onToggleHistory,
  onClearLogs,
  onSubmit,
  onOptionClick,
  onCancel,
}) => {
  const { tr, localeRev } = useUiI18n();
  const logs = useMemo(() => uiLang === 'en' ? rawLogs : rawLogs.map(line => commandHistoryLine(line, uiLang)), [rawLogs, uiLang, localeRev]);
  const [text, setText] = useState('');
  const rotationDraft = activeCommand?.name === 'ROTATE' && activeCommand.step === 1 &&
    !activeCommand.pointModifier && (activeCommand.mode === 'REF_NEW' ||
      (!activeCommand.mode && activeCommand.pendingText !== 'COPY')) ? text.trim() : '';
  React.useLayoutEffect(() => onRotationDraft?.(rotationDraft), [onRotationDraft, rotationDraft]);
  const [focused, setFocused] = useState(false);
  const [cmdHistory, setCmdHistory] = useState<string[]>([]);
  const [histIdx, setHistIdx] = useState(-1);
  // -1 means no explicit choice. Enter still submits the typed command.
  const [selectedAuto, setSelectedAuto] = useState(-1);
  const userPickedAuto = selectedAuto >= 0;
  const [copiedHistory, setCopiedHistory] = useState(false);
  const logEndRef = useRef<HTMLDivElement>(null);
  const expandedLogEndRef = useRef<HTMLDivElement>(null);
  const copyTimerRef = useRef<number | null>(null);
  const previewTimerRef = useRef<number | null>(null);
  const activePreviewTargetRef = useRef<string | null>(null);

  const learningEnabled = useCommandLearningEnabled();
  const cliHint = useCliCommandHint();
  const visibleTabs = useMemo(
    () => getEffectiveRibbonTabs(showPreviewFeatures, hiddenRibbonTabs),
    [showPreviewFeatures, hiddenRibbonTabs],
  );

  const scriptingVisible = isFeatureEnabled('automation_scripting', showPreviewFeatures);
  // Preparation can be retried after either cancellation or normal completion.
  // Observe the actual bar state, including edits and mouse-driven commands.
  const idle = !activeCommand && !text.trim();
  useEffect(() => {
    if (idle) inputRef.current?.dispatchEvent(new Event('desk2d:cli-idle', { bubbles: true }));
  }, [idle, inputRef]);

  const isLispExpr = !activeCommand && text.trim().startsWith('(');
  const verifiedSuggestions: VerifiedAutocompleteSuggestion[] = useMemo(
    () =>
      focused && !activeCommand && !isLispExpr && text.trim().length > 0
        ? filterCommandAutocompleteSuggestions(
            searchCommands(text, 32, customAliases).filter((c) =>
              isCommandVisibleInUi(c.name, showPreviewFeatures),
            ),
            customAliases,
            lispCommands,
          ).slice(0, 7)
        : [],
    [focused, activeCommand, isLispExpr, text, customAliases, lispCommands, showPreviewFeatures],
  );
  const suggestionMetas = useMemo(() => verifiedSuggestions.map((s) => s.meta), [verifiedSuggestions]);
  const suggestionSubmitTokens = useMemo(
    () => verifiedSuggestions.map((s) => s.submitToken),
    [verifiedSuggestions],
  );

  const formattedCliHint = useMemo(
    () => (learningEnabled && cliHint ? formatCommandAliasHint(cliHint.cmd, customAliases, lispCommands) : null),
    [learningEnabled, cliHint, customAliases, lispCommands],
  );

  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: 'auto' });
  }, [logs]);

  useEffect(() => {
    if (historyExpanded) {
      expandedLogEndRef.current?.scrollIntoView({ behavior: 'auto' });
    }
  }, [logs, historyExpanded]);

  useEffect(() => {
    const unsubCancel = subscribePreviewCancel(() => {
      if (previewTimerRef.current !== null) {
        window.clearTimeout(previewTimerRef.current);
        previewTimerRef.current = null;
      }
      activePreviewTargetRef.current = null;
    });
    return () => {
      unsubCancel();
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      if (previewTimerRef.current !== null) {
        window.clearTimeout(previewTimerRef.current);
      }
    };
  }, []);

  // Direction A (CLI -> Ribbon): debounced, anti-flicker highlight while typing or arrow-picking
  useEffect(() => {
    if (previewTimerRef.current !== null) {
      window.clearTimeout(previewTimerRef.current);
      previewTimerRef.current = null;
    }
    if (text.length > 0) {
      clearCliHint();
    }
    if (!focused || !learningEnabled || activeCommand || !text.trim()) {
      activePreviewTargetRef.current = null;
      setCliPreviewCommand(null);
      return;
    }
    const target = resolveCliRibbonTarget({
      rawText: text,
      suggestions: suggestionMetas,
      suggestionSubmitTokens,
      userPickedAuto,
      selectedAuto,
      customAliases,
      lispCommands,
      showPreviewFeatures,
      aiEnabled,
      visibleTabs,
    });
    if (userPickedAuto) {
      activePreviewTargetRef.current = target;
      setCliPreviewCommand(target);
      return;
    }
    if (!target) {
      activePreviewTargetRef.current = null;
      setCliPreviewCommand(null);
      return;
    }
    // Keep same target stably highlighted while extending `lin` -> `line`;
    // clear stale highlight immediately when switching to a different target.
    if (activePreviewTargetRef.current && activePreviewTargetRef.current !== target) {
      activePreviewTargetRef.current = null;
      setCliPreviewCommand(null);
    }
    if (activePreviewTargetRef.current === target) {
      return;
    }
    const delayMs = isShortPrefixOfOtherCommand(text, target, customAliases, showPreviewFeatures)
      ? CLI_SHORT_PREFIX_DEBOUNCE_MS
      : CLI_PREVIEW_DEBOUNCE_MS;
    previewTimerRef.current = window.setTimeout(() => {
      previewTimerRef.current = null;
      activePreviewTargetRef.current = target;
      setCliPreviewCommand(target);
    }, delayMs);
  }, [
    focused,
    learningEnabled,
    activeCommand,
    text,
    suggestionMetas,
    suggestionSubmitTokens,
    userPickedAuto,
    selectedAuto,
    customAliases,
    lispCommands,
    showPreviewFeatures,
    aiEnabled,
    visibleTabs,
  ]);

  const handleCopyHistory = () => {
    if (logs.length === 0) return;
    const payload = logs.join('\n');
    const markCopied = () => {
      setCopiedHistory(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopiedHistory(false), 1500);
    };
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(payload).then(markCopied).catch(() => {});
    }
  };

  useEffect(() => {
    setSelectedAuto(-1);
  }, [text]);

  const editor = useFieldHistory(text, setText, true);
  const clearText = () => {
    editor.reset();
    setHistIdx(-1);
    setSelectedAuto(-1);
    setText('');
  };
  const submitValue = (val: string, suppressConstraints = false) => {
    if (previewTimerRef.current !== null) {
      window.clearTimeout(previewTimerRef.current);
      previewTimerRef.current = null;
    }
    activePreviewTargetRef.current = null;
    const trimmed = val.trim();
    if (trimmed || !activeCommand) {
      clearCliHint();
    }
    if (trimmed) {
      setCmdHistory((prev) => [trimmed, ...prev.slice(0, 49)]);
    }
    if (!activeCommand) {
      setCliPreviewCommand(null);
    }
    inputRef.current?.dispatchEvent(new Event('desk2d:cli-submit'));
    editingLine.current = false;
    clearText();
    onSubmit(val, suppressConstraints ? { suppressConstraints: true } : undefined);
  };

  React.useImperativeHandle(actionsRef, () => ({
    clear: clearText,
    submit: () => submitValue(text),
    leaveReferenceAngle(value: string, backwards: boolean) {
      editor.edit(value);
      const input = inputRef.current;
      const next = backwards ? input : input?.parentElement?.querySelector<HTMLButtonElement>('.cli-history-toggle');
      (next ?? input)?.focus({ preventScroll: true });
    },
  }));

  // An explicitly focused editor owns edit keys even when its last character was removed.
  const editingLine = useRef(false);
  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    // An input method (Chinese Pinyin, Japanese, Korean) owns Enter, Space and arrows until its text is committed.
    if (e.nativeEvent.isComposing || e.keyCode === 229) {
      e.stopPropagation();
      return;
    }
    if (text || e.key === 'Backspace') editingLine.current = true;
    if (editingLine.current && (e.key === 'Delete' || ((e.ctrlKey || e.metaKey) && ['a', 'x'].includes(e.key.toLowerCase())))) {
      e.stopPropagation();
      return;
    }
    if (e.key === 'Escape' || e.key === 'Enter') editingLine.current = false;
    if (e.key === 'Escape') {
      if (previewTimerRef.current !== null) {
        window.clearTimeout(previewTimerRef.current);
        previewTimerRef.current = null;
      }
      clearRibbonHighlight();
      clearCliHint();
      // An idle command line has nothing to cancel before the surrounding UI handles Escape.
      if (!activeCommand && text === '' && !editor.hasHistory()) return;
      e.preventDefault();
      e.stopPropagation();
      clearText();
      onCancel();
      return;
    }
    // ROOMTAG click prompt: a typed room name may hold spaces; an empty Space still finishes like Enter.
    const isTextStep =
      isCommandTextStep(activeCommand ?? null) || (activeCommand?.name === 'ROOMTAG' && text.trim().length > 0);
    if (e.key === 'Enter' || (e.key === ' ' && !isLispExpr && !isTextStep)) {
      if (e.key === ' ' && isTextStep) return;
      e.preventDefault();
      e.stopPropagation();
      const suppressConstraints = Boolean(activeCommand && (e.ctrlKey || e.metaKey));
      if (isLispExpr) {
        submitValue(text);
        return;
      }
      // Only accept an autocomplete suggestion on Enter if user explicitly navigated to it via Arrow keys!
      // Otherwise submit the user's exact typed text so custom aliases & unknown commands are NEVER hijacked!
      if (userPickedAuto && verifiedSuggestions.length > 0 && e.key === 'Enter' && text.trim().length > 0) {
        submitValue(verifiedSuggestions[selectedAuto]?.submitToken ?? text, suppressConstraints);
      } else {
        submitValue(text, suppressConstraints);
      }
      return;
    }
    if (e.key === 'Tab' && verifiedSuggestions.length > 0) {
      e.preventDefault();
      editor.edit(verifiedSuggestions[selectedAuto]?.submitToken ?? verifiedSuggestions[0].submitToken);
      return;
    }
    // Use the visible angle editor only when a new ROTATE direction is expected.
    if (e.key === 'Tab' && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey && !text &&
        activeCommand?.name === 'ROTATE' && activeCommand.mode === 'REF_NEW') {
      const angle = document.querySelector<HTMLInputElement>('[data-reference-angle]');
      if (angle) {
        e.preventDefault();
        angle.focus({ preventScroll: true });
        return;
      }
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (verifiedSuggestions.length > 0) {
        setSelectedAuto(prev => prev <= 0 ? verifiedSuggestions.length - 1 : prev - 1);
      } else if (cmdHistory.length > 0) {
        const next = Math.min(cmdHistory.length - 1, histIdx + 1);
        setHistIdx(next);
        editor.edit(cmdHistory[next] ?? '');
      }
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (verifiedSuggestions.length > 0) {
        setSelectedAuto((prev) => (prev + 1) % verifiedSuggestions.length);
      } else if (histIdx > 0) {
        const next = histIdx - 1;
        setHistIdx(next);
        editor.edit(cmdHistory[next] ?? '');
      } else {
        setHistIdx(-1);
        setText('');
      }
    }
  };

  return (
    <div className="cad-cli">
      {notice}
      {/* Expanded Command History Text Window (F2 / TEXTSCR) */}
      {historyExpanded && (
        <div
          className="cli-history-drawer"
          data-testid="cli-history-expanded"
          role="region"
          aria-label={tUi('cli.history.title', uiLang)}
        >
          <div className="cli-history-drawer-header">
            <div className="cli-history-drawer-title">
              <span>{tUi('cli.history.title', uiLang)}</span>
              <span className="cli-history-count">{logs.length}</span>
            </div>
            <div className="cli-history-drawer-actions">
              <button
                type="button"
                className="cli-history-action-btn"
                onClick={handleCopyHistory}
                disabled={logs.length === 0}
              >
                {copiedHistory ? tUi('cli.history.copied', uiLang) : tUi('cli.history.copy', uiLang)}
              </button>
              {onClearLogs && (
                <button
                  type="button"
                  className="cli-history-action-btn"
                  onClick={onClearLogs}
                  disabled={logs.length === 0}
                >
                  {tUi('cli.history.clear', uiLang)}
                </button>
              )}
              {onToggleHistory && (
                <button
                  type="button"
                  className="cli-history-action-btn"
                  onClick={onToggleHistory}
                  title={tUi('cli.history.collapse', uiLang)}
                  aria-label={tUi('cli.history.collapse', uiLang)}
                >
                  ×
                </button>
              )}
            </div>
          </div>
          <div className="cli-history-drawer-body">
            {logs.length === 0 ? (
              <div className="cli-history-empty">{tUi('cli.history.empty', uiLang)}</div>
            ) : (
              logs.map((line, i) => (
                <div
                  key={i}
                  className={`cli-log-line${line.startsWith('> ') ? ' cli-log-cmd' : ''}`}
                >
                  {line}
                </div>
              ))
            )}
            <div ref={expandedLogEndRef} />
          </div>
        </div>
      )}

      {/* Autocomplete Popup */}
      {verifiedSuggestions.length > 0 && (
        <div className="cli-autocomplete">
          {verifiedSuggestions.map((entry, idx) => {
            const s = entry.meta;
            return (
              <button
                key={s.name}
                type="button"
                className={`cli-auto-item ${userPickedAuto && idx === selectedAuto ? 'active' : ''}`}
                onMouseDown={(e) => {
                  e.preventDefault();
                  submitValue(entry.submitToken);
                }}
              >
                <span className="cli-auto-name">{s.name}</span>
                {entry.validAliases.length > 0 && (
                  <span className="cli-auto-alias">({entry.validAliases.join(', ')})</span>
                )}
                {showPreviewFeatures && isCommandInPreview(s.name) && (
                  <span className="preview-badge">{tr("Preview")}</span>
                )}
                <span className="cli-auto-desc">{localizeCommandMeta(s, uiLang).description}</span>
              </button>
            );
          })}
        </div>
      )}

      {/* Command Log History */}
      <div className="cli-history" data-testid="cli-history">
        {logs.slice(-40).map((line, i) => (
          <div key={i} className="cli-log-line">
            {line}
          </div>
        ))}
        <div ref={logEndRef} />
      </div>

      {/* Prompt + Clickable Option Chips + Input */}
      <div className={`cli-input-row${activeCommand ? ' cli-input-row-active' : ''}${activeCommand?.name === 'PLACEBLOCK' ? ' cli-place-block' : ''}${activeCommand?.name === 'VPLAYER' || activeCommand?.name === 'MVIEW' ? ' cli-sheet-command' : ''}`}>
        <span id="cli-prompt" className="cli-prompt" data-testid="cli-prompt">
          {activeCommand
            ? commandPrompt(activeCommand, uiLang)
            : uiLang === 'da'
              ? scriptingVisible
                ? 'Kommando (skriv L, C, PL, TR, F, O, (lisp)...):'
                : 'Kommando (skriv L, C, PL, TR, F, O...):'
              : uiLang !== 'en'
                ? tr('Command') + (scriptingVisible ? ' (L, C, PL, TR, F, O, (lisp)...):' : ' (L, C, PL, TR, F, O...):')
                : scriptingVisible
                ? 'Command (type L, C, PL, TR, F, O, (lisp)...):'
                : 'Command (type L, C, PL, TR, F, O...):'}
        </span>

        {activeCommand && activeCommand.options.length > 0 && (
          <div className="cli-options">
            {activeCommand.options.map((opt) => {
              const label = uiLang === 'da' ? opt.labelDa ?? tr(opt.label, 'option') : commandOptionLabel(opt.label, activeCommand.name, uiLang);
              return <button
                key={opt.keyword}
                type="button"
                className={[
                  'cli-opt-chip',
                  activeCommand.name === 'MVIEW' && opt.keyword === 'ARRANGE' ? 'cli-opt-start-group' : '',
                  activeCommand.name === 'VPLAYER' && opt.keyword.includes(',') ? 'cli-opt-layer' : '',
                ].filter(Boolean).join(' ')}
                title={label}
                aria-pressed={opt.pressed}
                onClick={() => {
                  // Return keyboard control to the command before the option can open another UI.
                  inputRef.current?.focus({ preventScroll: true });
                  clearText();
                  setHistIdx(-1);
                  onOptionClick(opt.keyword);
                }}
              >
                {opt.colorSwatches?.map((color, i) => (
                  <span key={i} className="cli-color-swatch" style={{ backgroundColor: color }} aria-hidden="true" />
                ))}
                {label}
              </button>;
            })}
          </div>
        )}

        <input
          ref={inputRef}
          data-testid="cli-input"
          type="text"
          className="cli-input"
          aria-labelledby="cli-prompt"
          aria-describedby={formattedCliHint && !text.trim() ? 'cli-command-hint' : undefined}
          value={text}
          {...editor.handlers}
          onPointerDown={() => { editingLine.current = true; }}
          onFocus={() => setFocused(true)}
          onBlur={() => {
            editingLine.current = false;
            editor.handlers.onBlur();
            setFocused(false);
            setSelectedAuto(-1);
          }}
          onKeyDown={handleKeyDown}
          placeholder={
            activeCommand
              ? isObjectPickStep(activeCommand) || activeCommand.name === 'SMARTDIM' ||
                (activeCommand.name === 'ROTATE' && (activeCommand.mode === 'REF_BASE' || activeCommand.mode === 'REF_NEW'))
                ? undefined
                : isCommandTextStep(activeCommand)
                  ? tr("Type text and press Enter...")
                  : activeCommand.name === 'FILLET' && activeCommand.mode === 'R'
                    ? tr("Type the radius and press Enter, e.g. 25 or 12.5...")
                    : tr("Enter coordinate, M2P, FROM, distance, or option...")
              : uiLang !== 'en'
                ? tUi('cli.placeholder', uiLang)
                : scriptingVisible
                  ? 'Type a command, alias, or (CAD LISP)...'
                  : 'Type a drawing command or alias...'
          }
          spellCheck={false}
          autoComplete="off"
        />

        {formattedCliHint && !text.trim() && (
          <span
            id="cli-command-hint"
            className="cli-cmd-hint"
            data-testid="cli-command-hint"
            data-hint-cmd={formattedCliHint.cmd}
            title={formatCommandHintTooltip(formattedCliHint, uiLang)}
          >
            <span className="cli-cmd-hint-icon" aria-hidden="true">⌨</span>
            {formattedCliHint.boldPrefix ? (
              <span className="cli-cmd-hint-text">
                <strong className="cli-cmd-hint-alias">{formattedCliHint.boldPrefix}</strong>
                {formattedCliHint.remainder}
              </span>
            ) : formattedCliHint.separateAlias ? (
              <span className="cli-cmd-hint-text">
                {formattedCliHint.remainder}
                <span className="cli-cmd-hint-sep" aria-hidden="true">·</span>
                <strong className="cli-cmd-hint-alias">{formattedCliHint.separateAlias}</strong>
              </span>
            ) : (
              <span className="cli-cmd-hint-text">
                <strong className="cli-cmd-hint-alias">
                  {uiLang === 'da' && formattedCliHint.cmd === 'NEW' ? 'Ny'
                    : uiLang === 'da' && formattedCliHint.cmd === 'SAVE' ? 'Gem' : formattedCliHint.displayName}
                </strong>
              </span>
            )}
            {formattedCliHint.shortcut &&
              (!formattedCliHint.primaryAlias || formattedCliHint.displayName === 'U') && (
                <>
                  <span className="cli-cmd-hint-sep" aria-hidden="true">·</span>
                  <span className="cli-cmd-hint-kbd">{formattedCliHint.shortcut}</span>
                </>
              )}
          </span>
        )}

        {onToggleHistory && (
          <button
            type="button"
            data-testid="cli-history-toggle"
            className={`cli-history-toggle${historyExpanded ? ' active' : ''}`}
            onClick={onToggleHistory}
            aria-expanded={historyExpanded}
            title={
              historyExpanded
                ? tUi('cli.history.collapse', uiLang)
                : tUi('cli.history.expand', uiLang)
            }
          >
            F2 {historyExpanded ? '▾' : '▴'}
          </button>
        )}
      </div>
    </div>
  );
};
