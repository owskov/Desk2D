import { lengthSpace } from '@core/coords';
import { isLengthSpaceStep } from '../engine/commandStepComma';
import { useFieldHistory } from './useFieldHistory';
import { commandChoiceLabel, commandPrompt, commandHistoryLine, LIST_PEEK_ROWS, LIST_REPORT_HEADER } from '@core/commandDisplay';
import { COMMAND_CATALOG, localizeCommandMeta, resolveCommandName } from '@core/commands';
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AppLanguage,
  filterCommandAutocompleteSuggestions,
  formatCommandAliasHint,
  formatCommandHintTooltip,
  getEffectiveRibbonTabs,
  getPreviewGateForCommand,
  isCommandInPreview,
  isCommandVisibleInUi,
  isFeatureEnabled,
  isShortPrefixOfOtherCommand,
  resolveCliRibbonTarget,
  RibbonTabId,
  searchCommands,
  tUi,
  type TypedCommaMode,
  VerifiedAutocompleteSuggestion,
} from '@core/index';
import { ActiveCommandState, CommandPointMeta, isCommandTextStep, isObjectPickStep, isPickingRotationReference, TEXT_HEIGHT_STEP, TEXT_ROTATION_STEP } from '../engine/commandRunner';
import {
  clearCliHint,
  clearRibbonHighlight,
  setCliPreviewCommand,
  subscribePreviewCancel,
  useCliCommandHint,
  useCommandLearningEnabled,
} from './commandLearningStore';
import { useUiI18n } from './UiLanguageContext';
import { correctedScroll, readPosition, resolvePosition, type ReadingPosition } from './commandHistory';
import { addRecall, isRecalling, recallItems, RECALL_START, stepRecall, type RecallCursor, type RecallEntry } from './commandRecall';

const CLI_PREVIEW_DEBOUNCE_MS = 160;
const CLI_SHORT_PREFIX_DEBOUNCE_MS = 340;

export interface CommandBarActions {
  clear(): void;
  /** `viaSpace`: the line was ended with Space (a space ends the input like Enter). */
  submit(viaSpace?: boolean): void;
  leaveReferenceAngle(value: string, backwards: boolean): void;
  /** Put text back on the line and focus it (Esc in the comma dialog, or select-all on a refused comma input). */
  restore(value: string, selectAll?: boolean): void;
}

/** Where submitted text came from: pasted text is read like a script (comma = x,y, never a dialog, #252). */
export interface CommandBarSubmitOrigin {
  pasted?: boolean;
  /** Ended with Space instead of Enter, so the next text may be the rest of "6 3/4" (broek-indtastning-01). */
  space?: boolean;
}

interface CommandBarProps {
  actionsRef?: React.Ref<CommandBarActions>;
  onDraft?: (text: string) => string | void;
  logs: string[];
  logIds: number[];
  logReset: number;
  activeCommand: ActiveCommandState | null;
  customAliases?: Record<string, string>;
  lispCommands?: Record<string, string>;
  units?: string;
  uiLang?: AppLanguage;
  showPreviewFeatures?: boolean;
  hiddenRibbonTabs?: readonly RibbonTabId[];
  aiEnabled?: boolean;
  inputRef: React.RefObject<HTMLInputElement | null>;
  historyExpanded?: boolean;
  smartDimDockRef?: React.Ref<HTMLDivElement>;
  notice?: React.ReactNode;
  /** Drawing open errors: a full-width card above the history, never squeezed into the tools area. */
  drawingNotice?: React.ReactNode;
  multipleNotices?: boolean;
  onToggleHistory?: () => void;
  onClearLogs?: () => void;
  onSubmit: (value: string, inputMeta?: CommandPointMeta, origin?: CommandBarSubmitOrigin) => string | void;
  /** "Comma on the command line" choice (#252): with the decimal mark, the prompt shows points as 10,5;20. */
  commaMode?: TypedCommaMode | null;
  hatchRepair?: { label: string; onClick: () => void };
  onOptionClick: (keyword: string) => void;
  onEscape: () => void;
  onCancelCommand: () => void;
}

interface HistoryProps {
  lines: string[];
  ids: number[];
  reset: number;
  emptyText?: string;
  // Include width changes in the same snapshot as the rows.
  besideTools: boolean;
  multipleNotices?: boolean;
  ariaLabel?: string;
}

// Each pane owns its scroll intent. Snapshot the old DOM before React changes
// the rows, even if a wheel/scrollbar movement hasn't delivered its event yet.
class HistoryPane extends React.PureComponent<HistoryProps, {}, ReadingPosition> {
  private pane = React.createRef<HTMLDivElement>();
  private observer?: ResizeObserver;
  private anchor: ReadingPosition = null;
  private scroll = 0;
  private width = 0;
  private height = 0;

  private remember(ids: number[]) {
    const pane = this.pane.current;
    if (!pane || pane.clientWidth === 0 || pane.clientHeight === 0 || pane.scrollTop === this.scroll) return;
    // A reflow can clamp scrollTop before ResizeObserver runs.
    if (pane.clientWidth !== this.width || pane.clientHeight !== this.height) return;
    const origin = pane.getBoundingClientRect().top + pane.clientTop;
    const tail = pane.lastElementChild as HTMLElement;
    if (tail.style.height && pane.scrollTop <= pane.scrollHeight - pane.clientHeight - tail.offsetHeight) {
      tail.style.removeProperty('height');
    }
    this.scroll = pane.scrollTop;
    this.anchor = readPosition(ids, this.scroll, pane.scrollHeight - pane.clientHeight, i => {
      const rect = pane.children[i].getBoundingClientRect();
      return { top: rect.top - origin, bottom: rect.bottom - origin };
    });
  }

  private restore(before: number[], anchor: ReadingPosition) {
    const pane = this.pane.current;
    if (!pane) return;
    if (pane.clientWidth === 0 || pane.clientHeight === 0) {
      if (anchor === null) this.anchor = null;
      return;
    }
    const target = resolvePosition(anchor, before, this.props.ids);
    // Clear temporary scroll range before measuring the new natural bottom.
    const tail = pane.lastElementChild as HTMLElement;
    if (tail.style.height) tail.style.removeProperty('height');
    if (target.kind === 'bottom') {
      pane.scrollTop = pane.scrollHeight;
      this.anchor = null;
    } else {
      const origin = pane.getBoundingClientRect().top + pane.clientTop;
      const row = pane.children[target.index].getBoundingClientRect();
      const wanted = correctedScroll(pane.scrollTop, { top: row.top - origin, height: row.height }, target.top);
      // Unwrapping can put a manual anchor just beyond the new scroll range.
      // Keep only the missing distance, never reserve space in follow mode.
      const extra = Math.ceil(wanted - (pane.scrollHeight - pane.clientHeight));
      if (extra > 0 && target.kind === 'retained') tail.style.height = extra + 'px';
      pane.scrollTop = wanted;
      this.anchor = { id: this.props.ids[target.index], top: target.top };
    }
    this.scroll = pane.scrollTop;
    this.width = pane.clientWidth;
    this.height = pane.clientHeight;
  }

  componentDidMount() {
    this.restore([], null);
    this.observer = new ResizeObserver(() => {
      const pane = this.pane.current;
      if (pane && pane.clientWidth > 0 && pane.clientHeight > 0 && (pane.clientWidth !== this.width || pane.clientHeight !== this.height)) {
        this.restore(this.props.ids, this.anchor);
      }
    });
    this.observer.observe(this.pane.current!);
  }

  componentWillUnmount() {
    this.observer?.disconnect();
  }

  getSnapshotBeforeUpdate(prev: HistoryProps) {
    if (prev.reset !== this.props.reset) return null;
    this.remember(prev.ids);
    return this.anchor;
  }

  componentDidUpdate(prev: HistoryProps, _state: {}, anchor?: ReadingPosition) {
    this.restore(prev.ids, anchor ?? null);
  }

  render() {
    const { lines, ids, emptyText, ariaLabel } = this.props;
    const expanded = emptyText !== undefined;
    return (
      <div
        ref={this.pane}
        onScroll={() => this.remember(ids)}
        className={expanded ? 'cli-history-drawer-body' : 'cli-history'}
        data-testid={expanded ? undefined : 'cli-history'}
        role={expanded ? undefined : 'log'}
        aria-live={expanded ? undefined : 'polite'}
        aria-relevant={expanded ? undefined : 'additions'}
        aria-label={expanded ? undefined : ariaLabel}
      >
        {expanded && !lines.length && <div className="cli-history-empty">{emptyText}</div>}
        {lines.map((line, i) => (
          <div key={ids[i]} className={expanded && line.startsWith('> ') ? 'cli-log-line cli-log-cmd' : 'cli-log-line'}>
            {line}
          </div>
        ))}
        <div />
      </div>
    );
  }
}

/** True when the items of a flex row no longer share one line. */
function rowWraps(row: HTMLElement): boolean {
  // Two lines fit beside F2. Give the prompt more room before it needs a third.
  const prompt = row.querySelector<HTMLElement>('.cli-prompt');
  if (prompt && prompt.offsetHeight > 2 * parseFloat(getComputedStyle(prompt).lineHeight) + 1) return true;
  const boxes = Array.from(row.children, (child) => child.getBoundingClientRect()).filter((r) => r.width > 0 && r.height > 2);
  if (boxes.length < 2) return false;
  const firstBottom = Math.min(...boxes.map((r) => r.bottom));
  return boxes.some((r) => r.top >= firstBottom - 0.5);
}

export const CommandBar: React.FC<CommandBarProps> = ({
  actionsRef,
  onDraft,
  logs: rawLogs,
  logIds,
  logReset,
  activeCommand,
  customAliases,
  lispCommands,
  units = 'mm',
  uiLang = 'en',
  showPreviewFeatures = false,
  hiddenRibbonTabs,
  aiEnabled = false,
  inputRef,
  historyExpanded = false,
  smartDimDockRef,
  notice,
  drawingNotice,
  multipleNotices,
  onToggleHistory,
  onClearLogs,
  onSubmit,
  commaMode = null,
  hatchRepair,
  onOptionClick,
  onEscape,
  onCancelCommand,
}) => {
  const { tr, trFmt, localeRev } = useUiI18n();
  const logs = useMemo(() => uiLang === 'en' ? rawLogs : rawLogs.map(line => commandHistoryLine(line, uiLang)), [rawLogs, uiLang, localeRev]);
  const compact = useMemo(() => ({ lines: logs.slice(-40), ids: logIds.slice(-40) }), [logs, logIds]);
  // The compact history shows three rows. Show the newest LIST report whole above the command
  // line until the next pointer, key or wheel action or the next message. It never takes clicks,
  // so grips under it stay usable. F2 keeps the full history.
  const listAt = rawLogs.lastIndexOf(LIST_REPORT_HEADER);
  const listId = listAt >= 0 ? logIds[listAt] : undefined;
  const lastLogId = logIds[logIds.length - 1];
  const [listPeek, setListPeek] = useState<{ id: number; tail: number } | null>(null);
  const seenListId = useRef(listId);
  useEffect(() => {
    if (listId === undefined || listId === seenListId.current) return;
    seenListId.current = listId;
    setListPeek({ id: listId, tail: lastLogId });
  }, [listId, lastLogId]);
  const peekLines = listPeek && listPeek.id === listId && listPeek.tail === lastLogId && !historyExpanded
    ? logs.slice(listAt) : null;
  useEffect(() => {
    if (!peekLines) return;
    const close = () => setListPeek(null);
    const opts = { capture: true, passive: true } as const;
    window.addEventListener('pointerdown', close, opts);
    window.addEventListener('keydown', close, opts);
    window.addEventListener('wheel', close, opts);
    return () => {
      window.removeEventListener('pointerdown', close, opts);
      window.removeEventListener('keydown', close, opts);
      window.removeEventListener('wheel', close, opts);
    };
  }, [!!peekLines]);
  const [text, setText] = useState('');
  const draft = activeCommand ? text.trim() : '';
  React.useLayoutEffect(() => {
    const corrected = onDraft?.(draft);
    if (typeof corrected === 'string') setText(corrected);
  }, [onDraft, draft]);
  const [focused, setFocused] = useState(false);
  const [recallLog, setRecallLog] = useState<RecallEntry[]>([]);
  const [recall, setRecall] = useState<RecallCursor>(RECALL_START);
  const recallList = useMemo(() => recallItems(recallLog, Boolean(activeCommand)), [recallLog, activeCommand]);
  // A line that Up/Down recalled shows no list of look-alikes: the next Up goes on back through the history.
  const recalling = isRecalling(recallList, recall, text);
  // -1 means no explicit choice. Enter still submits the typed command.
  const [selectedAuto, setSelectedAuto] = useState(-1);
  const userPickedAuto = selectedAuto >= 0;
  const [copiedHistory, setCopiedHistory] = useState(false);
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
  // The exact name or alias of a Preview command (Preview off) gets no list of look-alikes: Enter explains it instead.
  const typedPreviewCommand = useMemo(() => {
    const resolved = text.trim() ? resolveCommandName(text, customAliases) : null;
    return !!resolved && !lispCommands?.[resolved] && !!getPreviewGateForCommand(resolved, showPreviewFeatures);
  }, [text, customAliases, lispCommands, showPreviewFeatures]);
  const verifiedSuggestions: VerifiedAutocompleteSuggestion[] = useMemo(
    () =>
      focused && !activeCommand && !isLispExpr && !typedPreviewCommand && !recalling && text.trim().length > 0
        ? filterCommandAutocompleteSuggestions(
            searchCommands(text, 32, customAliases, uiLang).filter((c) =>
              isCommandVisibleInUi(c.name, showPreviewFeatures),
            ),
            customAliases,
            lispCommands,
          ).slice(0, 7)
        : [],
    [focused, activeCommand, isLispExpr, typedPreviewCommand, recalling, text, customAliases, lispCommands, showPreviewFeatures, uiLang],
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
  const inputRowRef = useRef<HTMLDivElement>(null);
  const [hintFit, setHintFit] = useState(0);
  const [inputRowWidth, setInputRowWidth] = useState(0);
  useEffect(() => {
    const row = inputRowRef.current;
    if (!row || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => setInputRowWidth(Math.round(row.clientWidth)));
    observer.observe(row);
    return () => observer.disconnect();
  }, []);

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

  const editor = useFieldHistory(text, setText, true,
    activeCommand?.name === 'TEXT' || activeCommand?.name === 'ARCTEXT');
  // Text that came in by paste (a copied command list) keeps the AutoCAD x,y reading (#252).
  const pastedRef = useRef(false);
  const clearText = () => {
    pastedRef.current = false;
    editor.reset();
    setRecall(RECALL_START);
    setSelectedAuto(-1);
    setText('');
  };
  const submitValue = (val: string, suppressConstraints = false, viaSpace = false) => {
    if (previewTimerRef.current !== null) {
      window.clearTimeout(previewTimerRef.current);
      previewTimerRef.current = null;
    }
    activePreviewTargetRef.current = null;
    const trimmed = val.trim();
    if (trimmed || !activeCommand) {
      clearCliHint();
    }
    if (!activeCommand) {
      setCliPreviewCommand(null);
    }
    inputRef.current?.dispatchEvent(new Event('desk2d:cli-submit'));
    editingLine.current = false;
    const pasted = pastedRef.current;
    clearText();
    const origin: CommandBarSubmitOrigin | undefined = pasted || viaSpace
      ? { ...(pasted ? { pasted: true } : {}), ...(viaSpace ? { space: true } : {}) }
      : undefined;
    const submitted = onSubmit(val, suppressConstraints ? { suppressConstraints: true } : undefined, origin);
    // Placement keys can be part of a word or separate actions. Recall the actual answer.
    const answer = typeof submitted === 'string' ? submitted.trim() : trimmed;
    if (answer) setRecallLog((prev) => addRecall(prev, answer, Boolean(activeCommand)));
  };

  const pendingSelectAllRef = useRef(false);
  useLayoutEffect(() => {
    if (!pendingSelectAllRef.current) return;
    pendingSelectAllRef.current = false;
    const el = inputRef.current;
    if (el) {
      el.focus({ preventScroll: true });
      el.select();
    }
  }, [text]);

  React.useImperativeHandle(actionsRef, () => ({
    clear: clearText,
    submit: (viaSpace?: boolean) => submitValue(text, false, Boolean(viaSpace)),
    restore(value: string, selectAll = false) {
      if (selectAll) pendingSelectAllRef.current = true;
      editor.edit(value);
      const el = inputRef.current;
      el?.focus({ preventScroll: true });
      if (selectAll && el && el.value === value) {
        pendingSelectAllRef.current = false;
        el.select();
      }
    },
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
      onEscape();
      return;
    }
    // ROOMTAG click prompt: a typed room name may hold spaces; an empty Space still finishes like Enter.
    const isTextStep =
      isCommandTextStep(activeCommand ?? null, text) || (activeCommand?.name === 'ROOMTAG' && text.trim().length > 0);
    // Keep a space typed right after a comma ("100, 50" or "95,5, 52,25") inside the input instead of splitting on
    // Space and submitting a dangling trailing comma ("95,5," -> komma-forvalg-tal-01).
    // A plain number or coordinate commits immediately. A foot mark or a
    // relative distance can still be followed by the fractional part.
    if (e.key === ' ' && activeCommand && (/['′]/.test(text) || /^\s*@[^,;]+$/.test(text)) &&
        lengthSpace(text, units) && isLengthSpaceStep(activeCommand)) return;
    const afterTrailingComma = Boolean(activeCommand) && /,\s*$/.test(text);
    if (e.key === 'Enter' || (e.key === ' ' && !isLispExpr && !isTextStep && !afterTrailingComma)) {
      if (e.key === ' ' && (isTextStep || afterTrailingComma)) return;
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
        submitValue(text, suppressConstraints, e.key === ' ');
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
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      const up = e.key === 'ArrowUp';
      // Up on a half-typed name goes to the history like on an empty line (the list hides while recalling and the
      // typed text comes back with Down). Down, or Up once the person has moved into the list, moves in the list.
      if (verifiedSuggestions.length > 0 && (userPickedAuto || !up || !recallList.length)) {
        setSelectedAuto((prev) => up ? (prev <= 0 ? verifiedSuggestions.length - 1 : prev - 1) : (prev + 1) % verifiedSuggestions.length);
        return;
      }
      // Up walks back through every earlier command (or answer, inside a command); Down comes forward again and
      // ends on what was being typed before the first Up.
      const step = stepRecall(recallList, recall, text, up ? 'up' : 'down');
      if (step) {
        setRecall(step.cursor);
        editor.edit(step.text);
      }
    }
  };

  const popup = verifiedSuggestions.length > 0 && (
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
                <span className="preview-badge">{tr("Preview feature")}</span>
              )}
              <span className="cli-auto-desc">{localizeCommandMeta(s, uiLang).description}</span>
            </button>
          );
        })}
      </div>
    );
  const hasTools = !!notice || (historyExpanded && verifiedSuggestions.length > 0);
  const promptText = activeCommand
    ? (() => {
        let p = commandPrompt(activeCommand, uiLang);
        if (commaMode === 'decimal') p = p.replace(/\bx,y\b/g, 'x;y');
        if (activeCommand.name === 'MEASUREGEOM') {
          // The MEASUREGEOM chips right beside the prompt carry each option + key letter, so drop the duplicate [list] here to keep 1280px single-line and jitter-free.
          p = p.replace(/(?:\s+(?:or|eller|oder|o|ou|oppure|of|albo|lub|veya|ya da)|,\s*eller|，或|\s*或)?\s*\[[^\]]*\]\s*([:：])$/, '$1');
        }
        return p;
      })()
    : uiLang === 'da'
      ? scriptingVisible
        ? 'Kommando (skriv L, C, PL, TR, F, O, (lisp)...):'
        : 'Kommando (skriv L, C, PL, TR, F, O...):'
      : uiLang !== 'en'
        ? tr('Command') + (scriptingVisible ? ' (L, C, PL, TR, F, O, (lisp)...):' : ' (L, C, PL, TR, F, O...):')
        : scriptingVisible
        ? 'Command (type L, C, PL, TR, F, O, (lisp)...):'
        : 'Command (type L, C, PL, TR, F, O...):';
  const hintShown = !!formattedCliHint && !text.trim();
  // The Ribbon chip gives way before the command line wraps onto a second row, in every language.
  // 0 = translated name · alias, 1 = command name · alias, 2 = alias only. The prompt keeps every word. 3 = the
  // row wraps even with the alias only (a long prompt with many choices), so the chip shows its full name again.
  const hintFitKey = hintShown
    ? [uiLang, promptText, hatchRepair?.label, formattedCliHint?.cmd, ...(activeCommand?.options ?? []).map((o) => o.keyword), inputRowWidth].join('\u0001')
    : '';
  React.useLayoutEffect(() => { setHintFit(0); }, [hintFitKey]);
  React.useLayoutEffect(() => {
    const row = inputRowRef.current;
    if (!hintFitKey || !row || hintFit >= 3 || !rowWraps(row)) return;
    setHintFit(hintFit + 1);
  }, [hintFitKey, hintFit]);
  const hintLevel = hintFit === 3 ? 0 : hintFit;
  return (
    <div className="cad-cli" data-expanded={historyExpanded} data-tools={hasTools} data-multiple={multipleNotices}>
      {drawingNotice}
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
          <HistoryPane besideTools={hasTools} lines={logs} ids={logIds} reset={logReset} emptyText={tUi('cli.history.empty', uiLang)} />
        </div>
      )}

      {peekLines && !popup && (
        <div className="cli-list-peek" data-testid="cli-list-peek" role="status" aria-live="polite">
          {peekLines.slice(0, LIST_PEEK_ROWS).map((line, i) => (
            <div key={i} className="cli-log-line">{line}</div>
          ))}
          {peekLines.length > LIST_PEEK_ROWS && (
            <div className="cli-log-line cli-list-peek-more">
              {trFmt('… {count} more lines. F2 shows the full report.', { count: peekLines.length - LIST_PEEK_ROWS })}
            </div>
          )}
        </div>
      )}
      {!historyExpanded && popup}
      {/* Command Log History. The compact tools sit beside it, below a drawing error card when one is shown. */}
      <div className="cli-history-row">
        <div className="cli-tools">
          {notice}
          {historyExpanded && popup}
        </div>
        <HistoryPane besideTools={!!notice && !historyExpanded} multipleNotices={multipleNotices} ariaLabel={tUi('cli.history.title', uiLang)} {...compact} reset={logReset} />
        <div className="smartdim-dock" ref={smartDimDockRef} />
      </div>

      {/* Prompt + Clickable Option Chips + Input */}
      <div ref={inputRowRef} className={`cli-input-row${activeCommand ? ' cli-input-row-active' : ''}${activeCommand?.name === 'PLACEBLOCK' ? ' cli-place-block' : ''}${activeCommand?.name === 'VPLAYER' || activeCommand?.name === 'MVIEW' || activeCommand?.name === 'TCOUNT' ? ' cli-sheet-command' : ''}${activeCommand?.name === 'MEASUREGEOM' ? ' cli-measure-geom' : ''}`}>
        {/* The FILLET prompt can sit directly over the next edge. Keep its close target off the drawing. */}
        {activeCommand?.name === 'FILLET' && (
          <button type="button" className="cmd-cancel-x" aria-label={tr("Cancel")} title={tr("Cancel")}
            onClick={onCancelCommand}>
            ✕
          </button>
        )}
        <span id="cli-prompt" className="cli-prompt" data-testid="cli-prompt">
          {promptText}
        </span>

        {activeCommand && activeCommand.options.length > 0 && (
          <div className="cli-options">
            {hatchRepair && (
              <button type="button" className="cli-opt-chip" data-testid="outcome-hatch-bridge-btn"
                onClick={() => {
                  inputRef.current?.focus({ preventScroll: true });
                  clearText();
                  hatchRepair.onClick();
                }}>
                {hatchRepair.label}
              </button>
            )}
            {activeCommand.options.map((opt) => {
              const word = commandChoiceLabel(opt, activeCommand.name, uiLang);
              const circleDiameter = activeCommand.name === 'CIRCLE' && opt.keyword === 'D' && opt.label === 'Diameter';
              const label = activeCommand.name === 'MLINE' && opt.keyword === 'W'
                ? `${word} ${activeCommand.numbers?.[0]} ${units}` : word;
              return <button
                key={opt.keyword}
                type="button"
                className={[
                  'cli-opt-chip',
                  circleDiameter ? 'cli-opt-diameter' : '',
                  (activeCommand.name === 'MVIEW' && opt.keyword === 'ARRANGE') || (activeCommand.name === 'TCOUNT' && opt.keyword === ',1,1') ? 'cli-opt-start-group' : '',
                  activeCommand.name === 'VPLAYER' && opt.keyword.includes(',') ? 'cli-opt-layer' : '',
                  activeCommand.name === 'MEASUREGEOM' && opt.keyword === 'Q' ? 'cli-opt-quick' : '',
                ].filter(Boolean).join(' ')}
                title={label}
                aria-pressed={opt.pressed}
                onClick={() => {
                  // Return keyboard control to the command before the option can open another UI.
                  inputRef.current?.focus({ preventScroll: true });
                  clearText();
                  onOptionClick(opt.keyword);
                }}
              >
                {opt.colorSwatches?.map((color, i) => (
                  <span key={i} className="cli-color-swatch" style={{ backgroundColor: color }} aria-hidden="true" />
                ))}
                {circleDiameter && <span aria-hidden="true">Ø </span>}
                {activeCommand.name === 'MEASUREGEOM' && opt.keyword !== 'CALC' && !label.includes('(')
                  ? `${label} (${opt.keyword})`
                  : label}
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
          onPaste={() => { pastedRef.current = true; }}
          onInput={(e) => {
            // Typing or deleting after a paste makes it the person's own text again (#252).
            const kind = (e.nativeEvent as InputEvent).inputType ?? '';
            if (!kind.startsWith('insertFromPaste') && !kind.startsWith('insertFromDrop')) pastedRef.current = false;
          }}
          placeholder={
            activeCommand
              ? isObjectPickStep(activeCommand) || activeCommand.name === 'SMARTDIM' ||
                isPickingRotationReference(activeCommand) || (activeCommand.name === 'ROTATE' && activeCommand.mode === 'REF_NEW') ||
                (activeCommand.name === 'DRAWORDER' && activeCommand.step === 0 && !activeCommand.mode)
                ? undefined
                : isCommandTextStep(activeCommand)
                  ? tr("Type text and press Enter...")
                  : activeCommand.name === 'TEXT' && activeCommand.step === TEXT_HEIGHT_STEP
                    ? tr("Height and Enter, Enter to keep it, or type the text...")
                    : activeCommand.name === 'TEXT' && activeCommand.step === TEXT_ROTATION_STEP
                      ? tr("Angle and Enter, Enter to keep it, or type the text...")
                  : activeCommand.name === 'FILLET' && activeCommand.mode === 'R'
                    ? tr("Type the radius and press Enter, e.g. 25 or 12.5...")
                    : commaMode === 'decimal'
                      ? tr("Point as 10,5;20 · number as 12,5 · or an option...")
                      : tr("Enter coordinate, M2P, FROM, distance, or option...")
              : uiLang !== 'en'
                ? (commaMode === 'decimal'
                  ? tUi('cli.placeholder', uiLang).replace('@100,0', '@100;0')
                  : tUi('cli.placeholder', uiLang))
                : scriptingVisible
                  ? 'Type a command, alias, or (CAD LISP)...'
                  : 'Type a drawing command or alias...'
          }
          spellCheck={false}
          autoComplete="off"
        />

        {formattedCliHint && hintShown && (() => {
          const localizedHintLabel =
            uiLang !== 'en' && hintLevel === 0
              ? (() => {
                  const meta = COMMAND_CATALOG.find((c) => c.name.toUpperCase() === formattedCliHint.cmd.toUpperCase());
                  return meta ? localizeCommandMeta(meta, uiLang).label : null;
                })()
              : null;
          return (
          <span
            id="cli-command-hint"
            className="cli-cmd-hint"
            data-testid="cli-command-hint"
            data-hint-cmd={formattedCliHint.cmd}
            data-hint-fit={hintLevel}
            title={formatCommandHintTooltip(formattedCliHint, uiLang)}
          >
            <span className="cli-cmd-hint-icon" aria-hidden="true">⌨</span>
            {hintLevel >= 2 ? (
              <span className="cli-cmd-hint-text">
                <strong className="cli-cmd-hint-alias">{formattedCliHint.primaryAlias ?? formattedCliHint.displayName}</strong>
              </span>
            ) : formattedCliHint.boldPrefix ? (
              <span className="cli-cmd-hint-text">
                <strong className="cli-cmd-hint-alias">{formattedCliHint.boldPrefix}</strong>
                {formattedCliHint.remainder}
              </span>
            ) : formattedCliHint.separateAlias ? (
              <span className="cli-cmd-hint-text">
                {localizedHintLabel || formattedCliHint.remainder}
                <span className="cli-cmd-hint-sep" aria-hidden="true">·</span>
                <strong className="cli-cmd-hint-alias">{formattedCliHint.separateAlias}</strong>
              </span>
            ) : (
              <span className="cli-cmd-hint-text">
                {localizedHintLabel &&
                localizedHintLabel.toLowerCase() !== formattedCliHint.displayName.toLowerCase() &&
                !formattedCliHint.shortcut ? (
                  <>
                    {localizedHintLabel}
                    <span className="cli-cmd-hint-sep" aria-hidden="true">·</span>
                    <strong className="cli-cmd-hint-alias">{formattedCliHint.displayName}</strong>
                  </>
                ) : (
                  <strong className="cli-cmd-hint-alias">
                    {localizedHintLabel || formattedCliHint.displayName}
                  </strong>
                )}
              </span>
            )}
            {formattedCliHint.shortcut && hintLevel < 2 &&
              (!formattedCliHint.primaryAlias || formattedCliHint.displayName === 'U') && (
                <>
                  <span className="cli-cmd-hint-sep" aria-hidden="true">·</span>
                  <span className="cli-cmd-hint-kbd">{formattedCliHint.shortcut}</span>
                </>
              )}
          </span>
          );
        })()}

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
