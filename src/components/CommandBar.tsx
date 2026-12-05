import React, { useEffect, useRef, useState } from 'react';
import {
  AppLanguage,
  CommandMeta,
  isCommandInPreview,
  isCommandVisibleInUi,
  isFeatureEnabled,
  searchCommands,
  tUi,
} from '@core/index';
import { ActiveCommandState, CommandPointMeta } from '../engine/commandRunner';

interface CommandBarProps {
  logs: string[];
  activeCommand: ActiveCommandState | null;
  customAliases?: Record<string, string>;
  uiLang?: AppLanguage;
  showPreviewFeatures?: boolean;
  inputRef: React.RefObject<HTMLInputElement | null>;
  historyExpanded?: boolean;
  onToggleHistory?: () => void;
  onClearLogs?: () => void;
  onSubmit: (value: string, inputMeta?: CommandPointMeta) => void;
  onOptionClick: (keyword: string) => void;
  onCancel: () => void;
}

export const CommandBar: React.FC<CommandBarProps> = ({
  logs,
  activeCommand,
  customAliases,
  uiLang = 'en',
  showPreviewFeatures = false,
  inputRef,
  historyExpanded = false,
  onToggleHistory,
  onClearLogs,
  onSubmit,
  onOptionClick,
  onCancel,
}) => {
  const [text, setText] = useState('');
  const [cmdHistory, setCmdHistory] = useState<string[]>([]);
  const [histIdx, setHistIdx] = useState(-1);
  const [selectedAuto, setSelectedAuto] = useState(0);
  const [userPickedAuto, setUserPickedAuto] = useState(false);
  const [copiedHistory, setCopiedHistory] = useState(false);
  const logEndRef = useRef<HTMLDivElement>(null);
  const expandedLogEndRef = useRef<HTMLDivElement>(null);
  const copyTimerRef = useRef<number | null>(null);

  const scriptingVisible = isFeatureEnabled('automation_scripting', showPreviewFeatures);
  const isLispExpr = !activeCommand && text.trim().startsWith('(');
  const suggestions: CommandMeta[] =
    !activeCommand && !isLispExpr && text.trim().length > 0
      ? searchCommands(text, 32, customAliases)
          .filter((c) => isCommandVisibleInUi(c.name, showPreviewFeatures))
          .slice(0, 7)
      : [];

  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: 'auto' });
  }, [logs]);

  useEffect(() => {
    if (historyExpanded) {
      expandedLogEndRef.current?.scrollIntoView({ behavior: 'auto' });
    }
  }, [logs, historyExpanded]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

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
    setSelectedAuto(0);
    setUserPickedAuto(false);
  }, [text]);

  const submitValue = (val: string, suppressConstraints = false) => {
    if (val.trim()) {
      setCmdHistory((prev) => [val.trim(), ...prev.slice(0, 49)]);
    }
    setHistIdx(-1);
    setUserPickedAuto(false);
    setText('');
    onSubmit(val, suppressConstraints ? { suppressConstraints: true } : undefined);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setText('');
      onCancel();
      return;
    }
    const isTextStep =
      (activeCommand?.name === 'TEXT' && activeCommand.step === 1) ||
      activeCommand?.name === 'ARCTEXT' ||
      activeCommand?.name === 'GOTOURL' ||
      activeCommand?.mode === 'TEXT';
    if (e.key === 'Enter' || (e.key === ' ' && !isLispExpr && !isTextStep)) {
      if (e.key === ' ' && isTextStep) return;
      e.preventDefault();
      e.stopPropagation();
      const suppressConstraints = Boolean(activeCommand && e.ctrlKey);
      if (isLispExpr) {
        submitValue(text);
        return;
      }
      // Only accept an autocomplete suggestion on Enter if user explicitly navigated to it via Arrow keys!
      // Otherwise submit the user's exact typed text so custom aliases & unknown commands are NEVER hijacked!
      if (userPickedAuto && suggestions.length > 0 && e.key === 'Enter' && text.trim().length > 0) {
        submitValue(suggestions[selectedAuto]?.name ?? text, suppressConstraints);
      } else {
        submitValue(text, suppressConstraints);
      }
      return;
    }
    if (e.key === 'Tab' && suggestions.length > 0) {
      e.preventDefault();
      setText(suggestions[selectedAuto]?.name ?? suggestions[0].name);
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (suggestions.length > 0) {
        setUserPickedAuto(true);
        setSelectedAuto((prev) => (prev - 1 + suggestions.length) % suggestions.length);
      } else if (cmdHistory.length > 0) {
        const next = Math.min(cmdHistory.length - 1, histIdx + 1);
        setHistIdx(next);
        setText(cmdHistory[next] ?? '');
      }
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (suggestions.length > 0) {
        setUserPickedAuto(true);
        setSelectedAuto((prev) => (prev + 1) % suggestions.length);
      } else if (histIdx > 0) {
        const next = histIdx - 1;
        setHistIdx(next);
        setText(cmdHistory[next] ?? '');
      } else {
        setHistIdx(-1);
        setText('');
      }
    }
  };

  return (
    <div className="cad-cli">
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
      {suggestions.length > 0 && (
        <div className="cli-autocomplete">
          {suggestions.map((s, idx) => (
            <button
              key={s.name}
              type="button"
              className={`cli-auto-item ${userPickedAuto && idx === selectedAuto ? 'active' : ''}`}
              onMouseDown={(e) => {
                e.preventDefault();
                submitValue(s.name);
              }}
            >
              <span className="cli-auto-name">{s.name}</span>
              <span className="cli-auto-alias">({s.aliases.join(', ')})</span>
              {showPreviewFeatures && isCommandInPreview(s.name) && (
                <span className="preview-badge">Preview</span>
              )}
              <span className="cli-auto-desc">{s.description}</span>
            </button>
          ))}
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
      <div className="cli-input-row">
        <span className="cli-prompt" data-testid="cli-prompt">
          {activeCommand
            ? activeCommand.prompt
            : uiLang === 'da'
              ? scriptingVisible
                ? 'Kommando (skriv L, C, PL, TR, F, O, (lisp)...):'
                : 'Kommando (skriv L, C, PL, TR, F, O...):'
              : scriptingVisible
                ? 'Command (type L, C, PL, TR, F, O, (lisp)...):'
                : 'Command (type L, C, PL, TR, F, O...):'}
        </span>

        {activeCommand && activeCommand.options.length > 0 && (
          <div className="cli-options">
            {activeCommand.options.map((opt) => (
              <button
                key={opt.keyword}
                type="button"
                className="cli-opt-chip"
                onClick={() => onOptionClick(opt.keyword)}
              >
                {opt.label}
              </button>
            ))}
          </div>
        )}

        <input
          ref={inputRef}
          data-testid="cli-input"
          type="text"
          className="cli-input"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={
            activeCommand
              ? uiLang === 'da'
                ? 'Indtast koordinat, M2P, FROM, afstand eller valgmulighed...'
                : 'Enter coordinate, M2P, FROM, distance, or option...'
              : uiLang === 'da'
                ? tUi('cli.placeholder', 'da')
                : scriptingVisible
                  ? 'Type a command, alias, or (CAD LISP)...'
                  : 'Type a drawing command or alias...'
          }
          spellCheck={false}
          autoComplete="off"
        />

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
