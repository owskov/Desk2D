import { setConvertedTolerancePrecision, overridesForDimStyle, chooseLinearFormat, fractional } from '@core/dimensionUnits';
import { DimensionFormat, dimensionPrecision, fractionOptions } from './DimensionFormat';
import { usePanelState } from './panelUndo';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { Point2D } from '@geom/index';
import {
  type AppLanguage,
  trBi,
  AssociativeArrayMeta,
  CadDocument,
  CadEntity,
  CadUnit,
  CameraState,
  DimStyle,
  type DimDecimalSeparator,
  withoutOwnDecimalMark,
  NamedView,
  TextStyle,
  addCustomSpellWord,
  applySpellWordReplacement,
  applyTextStyleToDoc,
  buildEditedDimStyle,
  buildEditedTextStyle,
  createPathArray,
  createPolarArray,
  createRectangularArray,
  findDimStyleByName,
  ucsRotation,
  entityBBox,
  type FindMatchItem,
  FIND_DEFAULTS,
  findReplaceHistoryLines,
  friendlyEntityTypeName,
  replaceAllTextMatches,
  replaceSingleTextMatch,
  searchText,
  loadCustomSpellDictionary,
  loadEnglishSpellDictionary,
  getLoadedEnglishSpellDictionary,
  type EnglishSpellDictionary,
  type SpellDictionaryLoadState,
  purgeDocument,
  removeCustomSpellWord,
  setCurrentDimStyle,
  spellCheckDocument,
  spellCheckDocumentReport,
  updateAssociativeArray,
  upsertDimStyle,
} from '@core/index';
import { lockedRefusalLine, lockedSkippedLine, splitLocked } from '@core/lockedLayers';
import type { UxCanvasOverlay, UxInspectMarker } from '@renderer/index';
import { boundsToPaddedWindow, fitWindowInCurrentCanvas } from '../libs/ui/fitAroundPanels';
import { NumberInput } from './NumberInput';
import { formatNumberForInput } from './numberInputModel';
import { ToolDock, type ToolPanelId } from './ToolDock';
import { CountDialog, PreflightDialog, TraceDialog } from './CompareDataDialogs';
import type { CommandOutcomeBanner } from './CommandOutcomeBar';
import { SectionStylesPanel } from './SectionStylesPanel';
import { DimLayerChoice } from './DimLayerChoice';
import { createVerbFirstPickState, placementBlockedReason } from '../engine/annotatePlacement';
import type { ActiveCommandState } from '../engine/commandRunner';
import { useUiI18n } from './UiLanguageContext';
import { entityTypeLabel } from './entityTypeLabel';
import { trFmt } from '@core/i18n';
import { purgeRemovedText } from '@core/commandDisplay';
import { ARRAY_DEFAULTS, defaultArraySpacing } from '@core/arrayCreate';
import { evaluateQuickCalc, MM_PER_UNIT } from '@core/quickCalcExpr';

/** The Dim Styles form's own labels, shown on the style cards in the UI language. */
const DIM_TICK_LABEL: Record<string, string> = { arrow: 'Closed Arrow', archtick: 'Architectural Tick', dot: 'Dot' };
const DIM_TOL_LABEL: Record<string, string> = { symmetrical: 'Symmetrical (±)', deviation: 'Deviation (+ / -)', limits: 'Limits (Max / Min)' };

// Find & Replace runs on the core engine, so the panel, findAndReplaceText and the tests count and change the same
// text (find-erstat-alt-01). Re-exported for the tests that import them from here.
export { findTextMatches, replaceAllTextMatches, replaceSingleTextMatch, type FindMatchItem } from '@core/index';

/**
 * What was typed in Find & Replace, kept for the session. The panel closes when Layers takes its dock on a narrow
 * screen (the locked-layer note sends you there), and reopening Find must not lose the search.
 */
const lastFindInput: {
  query: string;
  replacement: string;
  matchCase: boolean;
  wholeWord: boolean;
  includeHidden: boolean;
  includeBlocks: boolean;
} = { query: '', replacement: '', matchCase: false, ...FIND_DEFAULTS, includeBlocks: false };

interface FindReplacePanelProps {
  doc: CadDocument;
  selectedIds: Set<string>;
  uiLang: AppLanguage;
  onClose: () => void;
  onSelectIds: (ids: Set<string>) => void;
  /** `sheetMm`: the window is in sheet millimetres on a layout (paper entities), not model units. */
  onZoomWindow: (p1: Point2D, p2: Point2D, options?: { sheetMm?: boolean }) => void;
  onCommitDoc: (
    patch: (d: CadDocument) => CadDocument,
    pushUndo?: boolean,
    opts?: { onOutcome?: (applied: boolean) => void; undoLabel?: string },
  ) => void;
  onLog: (lines: string[]) => void;
  onUxOverlayChange: (overlay: UxCanvasOverlay | null) => void;
  onPublishOutcome: (outcome: Omit<CommandOutcomeBanner, 'id'>) => void;
  /** Shows a match on another layout or in Model space. */
  onSwitchSpace?: (space: string) => void;
  /** Opens the Layers panel, to unlock a layer. */
  onOpenLayers?: () => void;
  /** In the Block Editor only the block is searched. */
  blockEditor?: boolean;
}

const sameSlot = (a: FindMatchItem, b: FindMatchItem) =>
  a.entityId === b.entityId && a.blockEntityId === b.blockEntityId && a.space === b.space && a.field === b.field && a.rowIdx === b.rowIdx && a.colIdx === b.colIdx && a.attrTag === b.attrTag;

export const FindReplacePanel: React.FC<FindReplacePanelProps> = ({
  doc,
  selectedIds,
  uiLang,
  onClose,
  onSelectIds,
  onZoomWindow,
  onCommitDoc,
  onLog,
  onUxOverlayChange,
  onPublishOutcome,
  onSwitchSpace,
  onOpenLayers,
  blockEditor = false,
}) => {
  const { tr } = useUiI18n();
  const [query, setQuery] = useState(() => lastFindInput.query);
  const [replacement, setReplacement] = useState(() => lastFindInput.replacement);
  const [matchCase, setMatchCase] = usePanelState(() => lastFindInput.matchCase);
  // On from the start: a match too few is named in the panel, a match too many changes the drawing unseen (K5).
  const [wholeWord, setWholeWord] = usePanelState(() => lastFindInput.wholeWord);
  const [includeHidden, setIncludeHidden] = usePanelState(() => lastFindInput.includeHidden);
  // Text inside blocks (a customer's title block) changes every copy of the block: only when asked for.
  const [includeBlocks, setIncludeBlocks] = usePanelState(() => lastFindInput.includeBlocks);
  const [useSelection, setUseSelection] = usePanelState(false);
  /** Said after Replace stepped past a match it does not change. Cleared by the next input. */
  const [stepNote, setStepNote] = useState<string | null>(null);
  useEffect(() => {
    lastFindInput.query = query;
    lastFindInput.replacement = replacement;
    lastFindInput.matchCase = matchCase;
    lastFindInput.wholeWord = wholeWord;
    lastFindInput.includeHidden = includeHidden;
    lastFindInput.includeBlocks = includeBlocks;
    setStepNote(null);
  }, [query, replacement, matchCase, wholeWord, includeHidden, includeBlocks]);
  const [activeIdx, setActiveIdx] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  const scopeIds = useSelection && selectedIds.size > 0 ? selectedIds : undefined;
  const findOpts = useMemo(
    () => ({ modelOnly: blockEditor, wholeWord, includeHidden, replacement, includeBlocks }),
    [blockEditor, wholeWord, includeHidden, replacement, includeBlocks],
  );
  const search = useMemo(
    () => searchText(doc, query, matchCase, scopeIds, findOpts),
    [doc, query, matchCase, scopeIds, findOpts],
  );
  const matches = search.items;
  // Replace All changes every match that is not locked, not a left-out hidden one and not already the replacement,
  // also those past the list. The engine counts it, so the button and the message say the same number.
  const replaceable = search.replaceable;
  const canChange = (m: FindMatchItem) => !m.locked && !(m.hidden && !includeHidden) && m.matchText !== replacement;
  const safeIdx = matches.length > 0 ? Math.min(activeIdx, matches.length - 1) : 0;
  const activeMatch = matches[safeIdx] ?? null;
  const activeSpace = doc.activeSpace ?? 'model';

  useEffect(() => {
    // Only the matches drawn in the space on screen get a box; the others are in the list with their layout name.
    const here = matches.filter((m) => m.space === activeSpace);
    if (here.length === 0) {
      onUxOverlayChange(null);
      return;
    }
    const markers: UxInspectMarker[] = here.slice(0, 120).map((m) => ({
      id: m.entityId,
      box: m.bbox ?? undefined,
      kind: 'match',
      label: m === activeMatch ? `${safeIdx + 1}/${search.total}` : undefined,
    }));
    onUxOverlayChange({
      highlightIds: new Set(here.map((m) => m.entityId)),
      activeHighlightId: activeMatch && activeMatch.space === activeSpace ? activeMatch.entityId : null,
      markers,
      activeIndex: Math.max(0, here.indexOf(activeMatch as FindMatchItem)),
    });
  }, [matches, safeIdx, activeMatch, activeSpace, search.total, onUxOverlayChange]);

  useEffect(() => () => onUxOverlayChange(null), [onUxOverlayChange]);

  /** Shows match `idx` of `list` (the current matches unless a Replace just made new ones). */
  const focusMatch = (idx: number, zoom = true, list: readonly FindMatchItem[] = matches) => {
    if (list.length === 0) return;
    const wrapped = ((idx % list.length) + list.length) % list.length;
    setActiveIdx(wrapped);
    const m = list[wrapped];
    if (!m) return;
    if (m.space !== activeSpace) onSwitchSpace?.(m.space);
    onSelectIds(new Set([m.entityId]));
    if (zoom && m.bbox) {
      if (m.space === 'model') {
        const win = fitWindowInCurrentCanvas(boundsToPaddedWindow(m.bbox, 24));
        onZoomWindow(win[0], win[1]);
      } else {
        // Paper text is a few millimetres high: frame some of the sheet around it, in sheet millimetres.
        const win = fitWindowInCurrentCanvas(boundsToPaddedWindow(m.bbox, 80));
        onZoomWindow(win[0], win[1], { sheetMm: true });
      }
    }
  };

  /** The first match from `from` on (wrapping) that Replace changes, or -1. `skip` leaves out what was just written. */
  const nextChangeable = (list: readonly FindMatchItem[], from: number, skip?: (m: FindMatchItem) => boolean) => {
    for (let k = 0; k < list.length; k++) {
      const i = (from + k) % list.length;
      if (canChange(list[i]) && !skip?.(list[i])) return i;
    }
    return -1;
  };

  /** One message for Replace and Replace All: the history lines and the banner say what was changed and skipped. */
  const report = (
    count: number,
    skippedLocked: number,
    lockedLayers: readonly string[],
    changedIds: string[],
    bounds?: FindMatchItem['bbox'],
    skippedHidden = 0,
    hiddenLayers: readonly string[] = [],
  ) => {
    onLog(findReplaceHistoryLines(query, replacement, count, skippedLocked, lockedLayers, skippedHidden, hiddenLayers));
    const replaced = count === 1
      ? trFmt("Replaced 1 occurrence of \"{v1}\" with \"{v2}\"", { v1: query, v2: replacement }, uiLang)
      : trFmt("Replaced {v0} occurrences of \"{v1}\" with \"{v2}\"", { v0: count, v1: query, v2: replacement }, uiLang);
    const skipped = [
      skippedLocked > 0
        ? trFmt("{v0} on locked layers not changed ({v1}). Unlock the layer in the Layers panel and replace again.", { v0: skippedLocked, v1: lockedLayers.join(', ') }, uiLang)
        : '',
      skippedHidden > 0
        ? trFmt("{v0} not visible (layer off or frozen, or hidden) not changed ({v1}).", { v0: skippedHidden, v1: hiddenLayers.join(', ') }, uiLang)
        : '',
    ].filter(Boolean).join(' ');
    onPublishOutcome({
      cmd: 'FIND',
      summary: count > 0 ? (skipped ? `${replaced}. ${skipped}` : replaced) : skipped,
      tone: count > 0 && skippedLocked === 0 ? 'success' : 'warn',
      changedIds,
      ...(bounds ? { bounds } : {}),
    });
  };

  const handleReplaceOne = () => {
    if (!activeMatch) return;
    if (!canChange(activeMatch)) {
      // Replace steps past what it does not change (locked, left out, already the text) by itself, and changes
      // nothing the user has not seen: the next one is shown first.
      const next = nextChangeable(matches, safeIdx + 1);
      if (next < 0) return;
      setStepNote(tr("Replace went on to the next match that can change. Press Replace again to change it."));
      focusMatch(next);
      return;
    }
    const target = activeMatch;
    const targetIdx = safeIdx;
    const result = replaceSingleTextMatch(doc, target, replacement, { includeHidden });
    if (!result.changed) return;
    onCommitDoc((d) => (d === doc ? result.doc : d), true, {
      undoLabel: `Find & Replace ("${query}" → "${replacement}")`,
      onOutcome: (applied) => {
        if (!applied) return;
        setStepNote(null);
        // The banner's Zoom works in Model units: give it the box only for a Model match.
        report(1, 0, [], [target.entityId], target.space === 'model' ? target.bbox : undefined);
        // Go on to the next match that can change, past the text just written (it may contain the query again).
        const after = searchText(result.doc, query, matchCase, scopeIds, findOpts).items;
        const written = target.matchStart + replacement.length;
        const next = nextChangeable(after, Math.min(targetIdx, Math.max(0, after.length - 1)), (m) => sameSlot(m, target) && m.matchStart < written && m.matchStart >= target.matchStart);
        if (next >= 0) focusMatch(next, true, after);
      },
    });
  };

  const handleReplaceAll = () => {
    if (!query || search.total === 0) return;
    const result = replaceAllTextMatches(doc, query, replacement, matchCase, scopeIds, findOpts);
    if (result.count === 0) {
      report(0, result.skippedLocked, result.lockedLayers, [], undefined, result.skippedHidden, result.hiddenLayers);
      return;
    }
    // One document for every space: one Ctrl+Z takes the whole Replace All back.
    onCommitDoc((d) => (d === doc ? result.doc : d), true, {
      undoLabel: `Replace All (${result.count} × "${query}")`,
      onOutcome: (applied) => {
        if (applied) report(result.count, result.skippedLocked, result.lockedLayers, result.changedIds, undefined, result.skippedHidden, result.hiddenLayers);
      },
    });
  };

  const quoted = (words: readonly string[]) => words.map((w) => `"${w}"`).join(', ');
  const hiddenLeftOut = includeHidden ? 0 : search.hidden;
  const alreadySame = Math.max(0, search.total - search.locked - hiddenLeftOut - replaceable);
  /** Why Replace All changes nothing, said in the panel (not only in a tooltip). */
  const nothingReason = !query || search.total === 0 || replaceable > 0
    ? null
    : search.locked === 0 && hiddenLeftOut === 0
      ? trFmt("Already \"{v0}\": nothing to change.", { v0: replacement }, uiLang)
      : trFmt("Nothing to change: {v0}.", {
        v0: [
          search.locked > 0 ? trFmt("{v0} on locked layers", { v0: search.locked }, uiLang) : '',
          hiddenLeftOut > 0 ? trFmt("{v0} not visible and left out", { v0: hiddenLeftOut }, uiLang) : '',
          alreadySame > 0 ? trFmt("{v0} already read \"{v1}\"", { v0: alreadySame, v1: replacement }, uiLang) : '',
        ].filter(Boolean).join('; '),
      }, uiLang);
  /** Why the match on screen is not changed by Replace. */
  const activeReason = !activeMatch || canChange(activeMatch)
    ? null
    : activeMatch.locked
      ? tr("This match is on a locked layer and is not changed. Replace goes on to the next match that can change.")
      : activeMatch.hidden && !includeHidden
        ? tr("This match is not visible in the drawing and is left out. Replace goes on to the next match that can change.")
        : trFmt("Already \"{v0}\": nothing to change.", { v0: replacement }, uiLang);

  return (
    <ToolDock
      id="find"
      title={tr("Find & Replace")}
      commandBadge="FIND"
      uiLang={uiLang}
      onClose={onClose}
      footer={
        <div className="tool-dock-footer-row">
          <button
            type="button"
            className="mini-btn"
            disabled={!activeMatch || replaceable === 0}
            data-testid="find-replace-one"
            title={activeReason ?? undefined}
            onClick={handleReplaceOne}
          >
            {tr("Replace")}
          </button>
          <button
            type="button"
            className="btn-primary"
            disabled={!query || replaceable === 0}
            data-testid="find-replace-all"
            title={nothingReason ?? undefined}
            onClick={handleReplaceAll}
          >
            {trFmt("Replace All ({v0})", { v0: replaceable }, uiLang)}
          </button>
        </div>
      }
    >
      <div className="tool-dock-form">
        <label>
          {tr("Find What")}
          <input
            type="text"
            data-autofocus="true"
            data-testid="find-query-input"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIdx(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && matches.length > 0) {
                e.preventDefault();
                focusMatch(e.shiftKey ? safeIdx - 1 : safeIdx + 1);
              }
            }}
            placeholder={tr("TEXT, MTEXT, LEADER, TABLE, DIM, ATTR...")}
          />
        </label>
        <label>
          {tr("Replace With")}
          <input
            type="text"
            data-testid="find-replace-input"
            value={replacement}
            onChange={(e) => setReplacement(e.target.value)}
          />
        </label>
        <div className="tool-dock-inline-options">
          <label className="check-inline">
            <input type="checkbox" checked={matchCase} onChange={(e) => setMatchCase(e.target.checked)} />
            {tr("Match Case")}
          </label>
          <label className="check-inline">
            <input
              type="checkbox"
              data-testid="find-whole-word"
              checked={wholeWord}
              onChange={(e) => {
                setWholeWord(e.target.checked);
                setActiveIdx(0);
              }}
            />
            {tr("Whole words only")}
          </label>
          <label className="check-inline" title={selectedIds.size === 0 ? 'Select objects on canvas first' : undefined}>
            <input
              type="checkbox"
              disabled={selectedIds.size === 0}
              checked={useSelection && selectedIds.size > 0}
              onChange={(e) => setUseSelection(e.target.checked)}
            />
            {trFmt("Selection ({v0})", { v0: selectedIds.size }, uiLang)}
          </label>
        </div>
        {/* What is searched: before a search and when nothing is found. With matches the list names each sheet. */}
        {(!query || search.total === 0) && (
          <p className="prop-hint" data-testid="find-scope-hint">
            {blockEditor
              ? tr("Searches the block you are editing: text, MText, leaders, tables, dimension text and attributes of blocks in it.")
              : includeBlocks
                ? tr("Searches Model and every layout: text, MText, leaders, tables, dimension text, block attributes and text inside blocks. Not included: field expressions and the engineering title block that Print adds.")
                : tr("Searches Model and every layout: text, MText, leaders, tables, dimension text and block attributes. Not included: text inside block definitions, field expressions and the engineering title block that Print adds.")}
          </p>
        )}
        {query && !blockEditor && (search.inBlocks > 0 || includeBlocks) && (
          <div className="prop-hint" role="status" data-testid="find-blocks-note">
            {includeBlocks
              ? trFmt("{v0} of these are inside blocks. Replacing one changes the block, so every copy of it.", { v0: search.inBlocks }, uiLang)
              : trFmt("{v0} more inside blocks (for example a title block from another program).", { v0: search.inBlocks }, uiLang)}
            <label className="check-inline">
              <input
                type="checkbox"
                data-testid="find-include-blocks"
                checked={includeBlocks}
                onChange={(e) => {
                  setIncludeBlocks(e.target.checked);
                  setActiveIdx(0);
                }}
              />
              {tr("Include text in blocks")}
            </label>
          </div>
        )}
        {query && search.partial > 0 && (
          <p className="prop-hint" role="status" data-testid="find-partial-note">
            {wholeWord
              ? trFmt("Part of a longer word, not included: {v0} (e.g. {v1}). Turn off Whole words only to include them.", { v0: search.partial, v1: quoted(search.partialWords) }, uiLang)
              : trFmt("Part of a longer word: {v0} of these (e.g. {v1}). Replace All changes them too.", { v0: search.partial, v1: quoted(search.partialWords) }, uiLang)}
          </p>
        )}
        {search.hidden > 0 && (
          <div className="prop-hint" role="status" data-testid="find-hidden-note">
            {trFmt("Not visible in the drawing (layer off or frozen, or hidden): {v0} ({v1}).", { v0: search.hidden, v1: search.hiddenLayers.join(', ') }, uiLang)}
            <label className="check-inline">
              <input
                type="checkbox"
                data-testid="find-include-hidden"
                checked={includeHidden}
                onChange={(e) => setIncludeHidden(e.target.checked)}
              />
              {tr("Replace these too")}
            </label>
          </div>
        )}
        {search.locked > 0 && (
          <p className="prop-hint" role="status" data-testid="find-locked-note">
            {trFmt("{v0} on locked layers will not be changed ({v1}). Unlock the layer in the Layers panel to replace them.", { v0: search.locked, v1: search.lockedLayers.join(', ') }, uiLang)}
            {onOpenLayers && (
              <>
                {' '}
                <button type="button" className="mini-btn" data-testid="find-open-layers" onClick={onOpenLayers}>
                  {tr("Layers")}
                </button>
              </>
            )}
          </p>
        )}
        {nothingReason && (
          <p className="prop-hint" role="status" data-testid="find-nothing-reason">
            {nothingReason}
          </p>
        )}
        {!nothingReason && activeReason && (
          <p className="prop-hint" data-testid="find-active-reason">
            {activeReason}
          </p>
        )}
        {stepNote && !activeReason && (
          <p className="prop-hint" role="status" data-testid="find-step-note">
            {stepNote}
          </p>
        )}
        <div className="tool-dock-nav-bar" data-testid="find-match-nav">
          <span className="tool-dock-nav-count" data-testid="find-match-count">
            {matches.length === 0
              ? query
                ? tr("0 matches")
                : tr("Type to search")
              : `${safeIdx + 1} / ${search.total}`}
          </span>
          <div className="tool-dock-nav-btns">
            <button
              type="button"
              className="mini-btn"
              disabled={matches.length === 0}
              data-testid="find-prev-btn"
              onClick={() => focusMatch(safeIdx - 1)}
              title={tr("Previous (Shift+Enter)")}
            >
              ‹
            </button>
            <button
              type="button"
              className="mini-btn"
              disabled={matches.length === 0}
              data-testid="find-next-btn"
              onClick={() => focusMatch(safeIdx + 1)}
              title={tr("Next (Enter)")}
            >
              ›
            </button>
            <button
              type="button"
              className="mini-btn"
              disabled={!activeMatch?.bbox}
              data-testid="find-zoom-btn"
              onClick={() => focusMatch(safeIdx, true)}
            >
              {tr("Zoom")}
            </button>
          </div>
        </div>

        {matches.length > 0 && (
          <div ref={listRef} className="tool-dock-match-list" data-testid="find-match-list">
            {matches.slice(0, 100).map((m, i) => (
              <button
                key={m.key}
                type="button"
                className={`tool-dock-match-row${i === safeIdx ? ' active' : ''}`}
                data-testid={`find-match-row-${i}`}
                data-locked={m.locked ? 'true' : undefined}
                data-hidden={m.hidden ? 'true' : undefined}
                data-partial={m.partOf !== undefined ? 'true' : undefined}
                title={m.locked ? tr("This match is on a locked layer. Unlock the layer to replace it.") : undefined}
                onClick={() => focusMatch(i, true)}
              >
                <span className="tool-dock-match-layer">
                  {m.space !== 'model' ? `${m.spaceName} · ` : ''}
                  {m.blockName ? `${trFmt("Block {v0}", { v0: m.blockName }, uiLang)} · ` : ''}
                  {m.layer}
                  {m.locked ? ' 🔒' : ''}
                  {m.hidden ? ` · ${tr("not visible")}` : ''}
                </span>
                <span className="tool-dock-match-snippet">
                  {m.snippet}
                  {m.partOf !== undefined ? ` · ${trFmt("part of \"{v0}\"", { v0: m.partOf }, uiLang)}` : ''}
                </span>
              </button>
            ))}
          </div>
        )}
      </div>
    </ToolDock>
  );
};

interface NamedViewsPanelProps {
  views: NamedView[];
  uiLang: AppLanguage;
  onClose: () => void;
  onSave: (name: string) => void;
  onRestore: (cam: CameraState) => void;
  onDelete: (id: string) => void;
}

export const NamedViewsPanel: React.FC<NamedViewsPanelProps> = ({
  views,
  uiLang,
  onClose,
  onSave,
  onRestore,
  onDelete,
}) => {
  const { tr } = useUiI18n();
  const [name, setName] = useState(`View_${views.length + 1}`);
  return (
    <ToolDock
      id="views"
      title={tr("Named Views")}
      commandBadge="VIEW"
      subtitle={tr("Jump between saved views while inspecting")}
      uiLang={uiLang}
      onClose={onClose}
    >
      <div className="tool-dock-form">
        <div style={{ display: 'flex', gap: 6 }}>
          <input
            type="text"
            data-autofocus="true"
            style={{ flex: 1, minWidth: 0 }}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={tr("Bookmark name…")}
          />
          <button
            type="button"
            className="btn-primary"
            style={{ whiteSpace: 'nowrap', flexShrink: 0 }}
            disabled={!name.trim()}
            onClick={() => {
              onSave(name.trim());
              setName(`View_${views.length + 2}`);
            }}
          >
            {tr("+ Save Current View")}
          </button>
        </div>
        {views.length === 0 ? (
          <p className="prop-hint">
            {tr("No saved views yet. Save your current pan/zoom position for 1-click navigation.")}
          </p>
        ) : (
          <div className="layer-list">
            {views.map((v) => (
              <div
                key={v.id}
                className="layer-card"
                style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}
                onDoubleClick={() => onRestore(v.camera)}
              >
                <div style={{ minWidth: 0 }}>
                  <strong>{v.name}</strong>
                  <div style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                    ({v.camera.x.toFixed(1)}, {v.camera.y.toFixed(1)}) · {Math.round(v.camera.zoom * 100)}%
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 6, flexShrink: 0, alignItems: 'center' }}>
                  <button
                    type="button"
                    className="mini-btn accent"
                    style={{ whiteSpace: 'nowrap', flexShrink: 0 }}
                    onClick={() => onRestore(v.camera)}
                  >
                    {tr("Go To")}
                  </button>
                  <button type="button" className="mini-btn" style={{ flexShrink: 0 }} onClick={() => onDelete(v.id)}>
                    ×
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </ToolDock>
  );
};

export const QuickCalcPanel = React.memo(function QuickCalcPanel({
  open, drawingUnit, uiLang, onClose,
}: { open: boolean; drawingUnit: CadUnit; uiLang: AppLanguage; onClose: () => void }) {
  const { tr } = useUiI18n();
  const [expr, setExpr] = useState('');
  const [uVal, setUVal] = useState<number | null>(null);
  // Follow the drawing until the user starts a conversion. Keep its units with the draft.
  const [units, setUnits] = useState<{ from: CadUnit; to: CadUnit } | null>(null);
  if (!open) return null;

  const defaultTo: CadUnit = drawingUnit === 'in' || drawingUnit === 'ft' ? 'mm' : 'in';
  const { from, to } = units ?? { from: drawingUnit, to: defaultTo };
  const calc = evaluateQuickCalc(expr, drawingUnit);
  const rounded = calc.ok ? Number(calc.value.toFixed(6)) : null;
  const resultUnit = !calc.ok || calc.dim === 0 ? '' : calc.dim === 1 ? drawingUnit : `${drawingUnit}²`;
  const invalidReason = calc.ok || calc.reason === 'empty' ? null : calc.reason;
  const converted = uVal === null ? null : (uVal * MM_PER_UNIT[from]) / MM_PER_UNIT[to];

  return (
    <ToolDock
      id="calc"
      title={tr("QuickCalc")}
      commandBadge="CAL"
      uiLang={uiLang}
      onClose={onClose}
    >
      <div className="tool-dock-form">
        <label>
          {tr("Expression (e.g. 1250/4 + 32.5 or 3.75 in + 10 mm)")}
          <input
            type="text"
            data-autofocus="true"
            placeholder={tr("3.75 in + 10 mm")}
            value={expr}
            onChange={(e) => setExpr(e.target.value)}
            // The result is already shown; Enter selects the sum, so typing the next one replaces it.
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.select(); } }}
          />
        </label>
        <div className="prop-kv" style={{ background: 'var(--bg-chrome)', padding: '8px 10px', borderRadius: 4, flexWrap: 'wrap', gap: '4px 8px' }}>
          <span>{tr("Result")}</span>
          <strong data-quickcalc-result="" style={{ color: invalidReason ? 'var(--red)' : 'var(--green)', fontSize: 14, whiteSpace: 'nowrap' }}>
            {rounded !== null ? `${rounded}${resultUnit ? ` ${resultUnit}` : ''}` : invalidReason ? tr("Invalid expression") : '—'}
          </strong>
        </div>
        {invalidReason && (
          <div className="prop-hint" role="status" style={{ marginTop: 0 }}>
            {invalidReason === 'units'
              ? tr("Give every length a unit, e.g. 3.75 in + 10 mm. A number without a unit is not a length.")
              : tr("Use numbers, + - * / ( ) and the units mm, cm, m, in or ft.")}
          </div>
        )}
        <div className="prop-kv" style={{ flexWrap: 'wrap', gap: '4px 8px', alignItems: 'center' }}>
          <span>{tr("Drawing units")}</span>
          <strong style={{ whiteSpace: 'nowrap' }}>{drawingUnit}</strong>
          {rounded !== null && calc.ok && calc.dim < 2 && (
            <button
              type="button"
              className="btn-secondary"
              style={{ marginLeft: 'auto', padding: '2px 8px', fontSize: 11 }}
              onClick={() => {
                // A length result is in drawing units, so convert from them.
                if (calc.dim === 1) setUnits({ from: drawingUnit, to: to === drawingUnit ? defaultTo : to });
                else if (!units) setUnits({ from, to });
                setUVal(rounded);
              }}
            >
              {tr("Use in converter")} ↓
            </button>
          )}
        </div>
        <div className="prop-section-title" style={{ marginTop: 8 }}>
          {tr("Engineering Unit Converter")}
        </div>
        <div className="grid-2">
          <label className="span-2">
            {tr("Value")}
            <NumberInput value={uVal ?? ''} placeholder="100" onChange={(e) => {
              if (!units) setUnits({ from, to });
              setUVal(Number(e.target.value));
            }} />
          </label>
          <label>
            {tr("From")}
            <select value={from} onChange={(e) => setUnits({ from: e.target.value as CadUnit, to })}>
              <option value="mm">mm</option>
              <option value="cm">cm</option>
              <option value="m">m</option>
              <option value="in">in</option>
              <option value="ft">ft</option>
            </select>
          </label>
          <label>
            {tr("To")}
            <select value={to} onChange={(e) => setUnits({ from, to: e.target.value as CadUnit })}>
              <option value="mm">mm</option>
              <option value="cm">cm</option>
              <option value="m">m</option>
              <option value="in">in</option>
              <option value="ft">ft</option>
            </select>
          </label>
          <div className="span-2 prop-kv" style={{ flexWrap: 'wrap', gap: '4px 8px', padding: '6px 8px', background: 'var(--bg-chrome)', borderRadius: 4 }}>
            <span style={{ whiteSpace: 'nowrap' }}>{tr("Converted")}</span>
            <strong style={{ color: 'var(--accent)', whiteSpace: 'nowrap' }}>
              {converted === null ? '—' : converted.toFixed(4)} {to}
            </strong>
          </div>
        </div>
      </div>
    </ToolDock>
  );
});

interface PurgePanelProps {
  doc: CadDocument;
  uiLang: AppLanguage;
  onClose: () => void;
  onCommitDoc: (patch: (d: CadDocument) => CadDocument, pushUndo?: boolean, undoLabel?: string) => void;
  onLog: (lines: string[]) => void;
  onPublishOutcome: (outcome: Omit<CommandOutcomeBanner, 'id'>) => void;
}

export const PurgePanel: React.FC<PurgePanelProps> = ({
  doc,
  uiLang,
  onClose,
  onCommitDoc,
  onLog,
  onPublishOutcome,
}) => {
  const { tr } = useUiI18n();
  const candidates = useMemo(() => purgeDocument(doc), [doc]);
  const [checkedLayers, setCheckedLayers] = usePanelState<Set<string>>(() => new Set(candidates.removedLayers));
  const [checkedBlocks, setCheckedBlocks] = usePanelState<Set<string>>(() => new Set(candidates.removedBlocks));

  // Keep selections synced with live doc candidates
  useEffect(() => {
    setCheckedLayers((prev) => {
      const valid = new Set(candidates.removedLayers);
      const next = new Set<string>();
      for (const l of candidates.removedLayers) {
        if (prev.size === 0 || prev.has(l)) next.add(l);
      }
      return valid.size === 0 ? new Set() : next;
    });
    setCheckedBlocks((prev) => {
      const valid = new Set(candidates.removedBlocks);
      const next = new Set<string>();
      for (const b of candidates.removedBlocks) {
        if (prev.size === 0 || prev.has(b)) next.add(b);
      }
      return valid.size === 0 ? new Set() : next;
    });
  }, [candidates.removedLayers, candidates.removedBlocks]);

  const totalCandidates = candidates.removedLayers.length + candidates.removedBlocks.length;
  const selectedTotal = checkedLayers.size + checkedBlocks.size;

  const handlePurge = () => {
    if (selectedTotal === 0) return;
    const layerFilter = new Set(checkedLayers);
    const blockFilter = new Set(checkedBlocks);
    const preview = purgeDocument(doc, { layers: layerFilter, blocks: blockFilter });
    const count = preview.removedLayers.length + preview.removedBlocks.length;
    if (count === 0) return;
    onCommitDoc(
      (d) => purgeDocument(d, { layers: layerFilter, blocks: blockFilter }).doc,
      true,
      `Purge (${count} unused)`,
    );
    const details = [
      ...preview.removedLayers.map((l) => `Layer: ${l}`),
      ...preview.removedBlocks.map((b) => `Block: ${b}`),
    ];
    onLog([
      `PURGE: ${purgeRemovedText(preview.removedLayers.length, preview.removedBlocks.length)}`,
    ]);
    onPublishOutcome({
      cmd: 'PURGE',
      summary:
        purgeRemovedText(preview.removedLayers.length, preview.removedBlocks.length, uiLang),
      tone: 'success',
      details,
    });
  };

  return (
    <ToolDock
      id="purge"
      title={tr("Purge Unused")}
      commandBadge="PURGE"
      subtitle={
        tr("Choose which unused layers and block definitions to remove")
      }
      uiLang={uiLang}
      onClose={onClose}
      footer={
        <div className="tool-dock-footer-row">
          <button type="button" className="mini-btn" onClick={onClose}>
            {tr("Close")}
          </button>
          <button
            type="button"
            className="btn-primary"
            disabled={selectedTotal === 0}
            data-testid="purge-apply-btn"
            onClick={handlePurge}
          >
            {trFmt("Purge Selected ({v0})", { v0: selectedTotal }, uiLang)}
          </button>
        </div>
      }
    >
      {totalCandidates === 0 ? (
        <p className="prop-hint" data-testid="purge-empty">
          {tr("✓ No unused layers or block definitions in this drawing.")}
        </p>
      ) : (
        <div className="tool-dock-form">
          {candidates.removedLayers.length > 0 && (
            <div className="purge-section">
              <div className="prop-section-title">
                {trFmt("Unused Layers ({v0})", { v0: candidates.removedLayers.length }, uiLang)}
              </div>
              {candidates.removedLayers.map((layer) => (
                <label key={layer} className="check-inline purge-item">
                  <input
                    type="checkbox"
                    checked={checkedLayers.has(layer)}
                    onChange={(e) => {
                      setCheckedLayers((prev) => {
                        const next = new Set(prev);
                        if (e.target.checked) next.add(layer);
                        else next.delete(layer);
                        return next;
                      });
                    }}
                  />
                  <span>{layer}</span>
                </label>
              ))}
            </div>
          )}
          {candidates.removedBlocks.length > 0 && (
            <div className="purge-section">
              <div className="prop-section-title">
                {trFmt("Unused Blocks ({v0})", { v0: candidates.removedBlocks.length }, uiLang)}
              </div>
              {candidates.removedBlocks.map((blk) => (
                <label key={blk} className="check-inline purge-item">
                  <input
                    type="checkbox"
                    checked={checkedBlocks.has(blk)}
                    onChange={(e) => {
                      setCheckedBlocks((prev) => {
                        const next = new Set(prev);
                        if (e.target.checked) next.add(blk);
                        else next.delete(blk);
                        return next;
                      });
                    }}
                  />
                  <span>{blk}</span>
                </label>
              ))}
            </div>
          )}
        </div>
      )}
    </ToolDock>
  );
};

const QSELECT_ENTITY_TYPES: readonly CadEntity['type'][] = [
  'line', 'polyline', 'circle', 'arc', 'ellipse', 'spline', 'mline', 'wipeout', 'table', 'image', 'pdfunderlay',
  'hatch', 'gradient', 'region', 'dimension', 'tolerance', 'arctext', 'text', 'mtext', 'leader', 'insert', 'xref',
  'point', 'xline', 'ray', 'donut',
];

export const ARRAY_PREVIEW_CAP = 250;

/**
 * Pure live ghost-preview generator for ArrayPanel (capped at 250 entities for 120 FPS).
 */
export function computeArrayGhostPreview(
  doc: CadDocument,
  selectedIds: ReadonlySet<string>,
  params:
    | { kind: 'rect'; rows: number; cols: number; rowSp: number; colSp: number }
    | { kind: 'polar'; center: Point2D; count: number; fillDeg: number; rotateItems: boolean }
    | { kind: 'path'; pathId: string; pathMode: 'count' | 'distance'; pathVal: number; pathAlign: boolean },
  editArrayId?: string,
): { ghosts: CadEntity[]; totalCopies: number; truncated: boolean } {
  if (editArrayId) {
    const patch: Partial<AssociativeArrayMeta> =
      params.kind === 'rect'
        ? { rows: Math.max(1, Math.min(100, Math.round(params.rows))), cols: Math.max(1, Math.min(100, Math.round(params.cols))), rowSpacing: params.rowSp, colSpacing: params.colSp }
        : params.kind === 'polar'
          ? { center: params.center, count: Math.max(2, Math.min(360, Math.round(params.count))), fillAngleDeg: params.fillDeg, rotateItems: params.rotateItems }
          : params.pathMode === 'distance'
            ? { pathSpacing: params.pathVal, rotateItems: params.pathAlign }
            : { count: Math.max(2, Math.round(params.pathVal)), rotateItems: params.pathAlign };
    const updated = updateAssociativeArray(doc, editArrayId, patch);
    // The originals are already on the canvas. Use the rebuilt metadata, including inferred legacy sources.
    const members = updated.doc.entities.filter((e) => e.arrayMeta?.arrayId === editArrayId);
    const originals = new Set(members[0]?.arrayMeta?.sourceIds);
    const copies = members.filter((e) => !originals.has(e.id));
    return {
      ghosts: copies.slice(0, ARRAY_PREVIEW_CAP),
      totalCopies: copies.length,
      truncated: copies.length > ARRAY_PREVIEW_CAP,
    };
  }

  const sources = doc.entities.filter((e) => selectedIds.has(e.id));
  if (sources.length === 0) return { ghosts: [], totalCopies: 0, truncated: false };

  let copies: CadEntity[] = [];
  if (params.kind === 'rect') {
    const r = Math.max(1, Math.min(100, Math.round(params.rows)));
    const c = Math.max(1, Math.min(100, Math.round(params.cols)));
    const totalEst = Math.max(0, r * c - 1) * sources.length;
    if (totalEst > ARRAY_PREVIEW_CAP) {
      // Bound generation so huge 100x100 inputs stay instant
      const maxCells = Math.max(2, Math.ceil(ARRAY_PREVIEW_CAP / Math.max(1, sources.length)) + 1);
      const boundedCols = Math.min(c, maxCells);
      const boundedRows = Math.min(r, Math.max(1, Math.ceil(maxCells / Math.max(1, boundedCols))));
      copies = createRectangularArray(sources, boundedRows, boundedCols, params.rowSp, params.colSp, ucsRotation(doc.ucs)).slice(0, ARRAY_PREVIEW_CAP);
      return { ghosts: copies, totalCopies: totalEst, truncated: true };
    }
    copies = createRectangularArray(sources, r, c, params.rowSp, params.colSp, ucsRotation(doc.ucs));
  } else if (params.kind === 'polar') {
    const n = Math.max(2, Math.min(360, Math.round(params.count)));
    if (!Number.isFinite(params.center.x) || !Number.isFinite(params.center.y) || params.fillDeg === 0) {
      return { ghosts: [], totalCopies: 0, truncated: false };
    }
    copies = createPolarArray(sources, params.center, n, params.fillDeg, params.rotateItems, doc);
  } else {
    const pathEnt = doc.entities.find((e) => e.id === params.pathId);
    if (!pathEnt || !(params.pathVal > 0)) return { ghosts: [], totalCopies: 0, truncated: false };
    copies = createPathArray(sources, pathEnt, doc, params.pathMode, params.pathVal, params.pathAlign);
  }

  const totalCopies = copies.length;
  return {
    ghosts: copies.slice(0, ARRAY_PREVIEW_CAP),
    totalCopies,
    truncated: totalCopies > ARRAY_PREVIEW_CAP,
  };
}

interface ArrayPanelProps {
  doc: CadDocument;
  selectedIds: Set<string>;
  defaultCenter: Point2D;
  uiLang: AppLanguage;
  editArrayId?: string;
  pickedCenter?: { x: number; y: number; seq: number } | null;
  pickedPathId?: { id: string; seq: number } | null;
  subscribeCursor?: (listener: (point: Point2D) => void) => () => void;
  onStopPick?: () => void;
  pickingKind?: 'array-center' | 'array-path' | null;
  /** Starts the pick on the drawing; `current` is the center in the fields, the base of a typed @dx,dy. */
  onStartPickCenter: (current?: Point2D) => void;
  onStartPickPath: () => void;
  onPickObjects?: () => void;
  onRect: (rows: number, cols: number, rowSp: number, colSp: number) => void;
  onPolar: (center: Point2D, count: number, fillDeg: number, rotateItems: boolean) => void;
  onPath: (pathEntityId: string, mode: 'count' | 'distance', value: number, align: boolean) => void;
  onUpdate?: (arrayId: string, patch: Partial<AssociativeArrayMeta>) => void;
  onUxOverlayChange: (overlay: UxCanvasOverlay | null) => void;
  onClose: () => void;
}

export const ArrayPanel: React.FC<ArrayPanelProps> = ({
  doc,
  selectedIds,
  defaultCenter,
  uiLang,
  editArrayId,
  pickedCenter,
  pickedPathId,
  pickingKind,
  subscribeCursor,
  onStopPick,
  onStartPickCenter,
  onStartPickPath,
  onPickObjects,
  onRect,
  onPolar,
  onPath,
  onUpdate,
  onUxOverlayChange,
  onClose,
}) => {
  const { tr } = useUiI18n();
  const editMembers = editArrayId ? doc.entities.filter((e) => e.arrayMeta?.arrayId === editArrayId) : [];
  const editMeta = editMembers[0]?.arrayMeta;
  const defaultArrSp = defaultArraySpacing(doc.settings.units);

  const [mode, setMode] = usePanelState<'rect' | 'polar' | 'path'>(editMeta?.kind ?? 'rect');
  const [rows, setRows] = usePanelState(editMeta?.rows ?? ARRAY_DEFAULTS.rows);
  const [cols, setCols] = usePanelState(editMeta?.cols ?? ARRAY_DEFAULTS.cols);
  const [rowSp, setRowSp] = usePanelState(editMeta?.rowSpacing ?? defaultArrSp);
  const [colSp, setColSp] = usePanelState(editMeta?.colSpacing ?? defaultArrSp);
  const [startCenter] = useState(() =>
    editArrayId && editMeta?.kind === 'polar'
      ? (updateAssociativeArray(doc, editArrayId, {}).movedCenter ?? editMeta.center)
      : editMeta?.center,
  );
  const [cx, setCx] = usePanelState(startCenter ? startCenter.x : Number(defaultCenter.x.toFixed(2)));
  const [cy, setCy] = usePanelState(startCenter ? startCenter.y : Number(defaultCenter.y.toFixed(2)));
  const [cxText, setCxText] = usePanelState(() => String(Number(cx.toFixed(4))));
  const [cyText, setCyText] = usePanelState(() => String(Number(cy.toFixed(4))));
  const [drafts, setDrafts] = usePanelState<Record<string, string>>({});
  const [count, setCount] = usePanelState(editMeta?.count ?? ARRAY_DEFAULTS.polarCount);
  const [fillDeg, setFillDeg] = usePanelState(editMeta?.fillAngleDeg ?? ARRAY_DEFAULTS.fillDeg);
  const [rotateItems, setRotateItems] = usePanelState(editMeta?.rotateItems ?? ARRAY_DEFAULTS.rotateItems);
  const editing = Boolean(editMeta && editArrayId && onUpdate);

  const pathCandidates = useMemo(
    () =>
      doc.entities.filter(
        (e) =>
          !selectedIds.has(e.id) &&
          (e.type === 'line' || e.type === 'polyline' || e.type === 'arc' || e.type === 'circle' || e.type === 'spline'),
      ),
    [doc.entities, selectedIds],
  );
  const [pathId, setPathId] = usePanelState(pathCandidates[0]?.id ?? '');
  const [pathMode, setPathMode] = usePanelState<'count' | 'distance'>('count');
  const editByDistance = editMeta?.kind === 'path' && editMeta.pathMode === 'distance';
  const [pathVal, setPathVal] = usePanelState(editMeta?.kind === 'path' ? (editByDistance ? editMeta.pathSpacing ?? 10 : editMeta.count ?? 8) : ARRAY_DEFAULTS.pathValue);
  const editPathMissing = editMeta?.kind === 'path' && !doc.entities.some((e) => e.id === editMeta.pathEntityId);
  const [pathAlign, setPathAlign] = usePanelState(editMeta?.rotateItems ?? ARRAY_DEFAULTS.pathAlign);

  const [hoverCenter, setHoverCenter] = useState<Point2D | null>(null);
  useEffect(() => {
    setHoverCenter(null);
    if (pickingKind === 'array-center') return subscribeCursor?.(setHoverCenter);
  }, [pickingKind, subscribeCursor]);
  const previewCenter = pickingKind === 'array-center' ? hoverCenter : null;
  const previewX = previewCenter?.x ?? cx;
  const previewY = previewCenter?.y ?? cy;

  // Sync picked center from canvas OSNAP click
  const lastCenterSeq = useRef(pickedCenter?.seq ?? 0);
  useEffect(() => {
    if (!pickedCenter || pickedCenter.seq === lastCenterSeq.current) return;
    lastCenterSeq.current = pickedCenter.seq;
    setCx(pickedCenter.x);
    setCy(pickedCenter.y);
    setCxText(String(Number(pickedCenter.x.toFixed(4))));
    setCyText(String(Number(pickedCenter.y.toFixed(4))));
  }, [pickedCenter]);

  // Sync picked path curve from canvas click
  const lastPathSeq = useRef(pickedPathId?.seq ?? 0);
  useEffect(() => {
    if (!pickedPathId || pickedPathId.seq === lastPathSeq.current) return;
    lastPathSeq.current = pickedPathId.seq;
    setPathId(pickedPathId.id);
  }, [pickedPathId]);

  const centerOk = (t: string) => t.trim() !== '' && Number.isFinite(Number(t));
  const draftOk = (key: string, ok: (n: number) => boolean = () => true) => {
    const raw = drafts[key];
    return raw === undefined || (raw.trim() !== '' && Number.isFinite(Number(raw)) && ok(Number(raw)));
  };
  const isRectDimOk = (n: number) => Number.isInteger(n) && n >= 1 && n <= 100;
  const isPolarCountOk = (n: number) => Number.isInteger(n) && n >= 2 && n <= 360;
  const isPolarFillOk = (n: number) => n !== 0;
  const isPathValOk = (n: number) => (editing ? (editByDistance ? n > 0 : Number.isInteger(n) && n >= 2) : n > 0);

  const rectFieldsOk = draftOk('rows', isRectDimOk) && draftOk('cols', isRectDimOk) && draftOk('rowSp') && draftOk('colSp');
  // 1×1 is a valid pair of numbers but makes no copies: block it like Total Items = 1.
  const rectTooFew = mode === 'rect' && rectFieldsOk && Math.round(rows) * Math.round(cols) < 2;
  const activeFieldsValid =
    mode === 'rect'
      ? rectFieldsOk && !rectTooFew
      : mode === 'polar'
        ? centerOk(cxText) && centerOk(cyText) && draftOk('count', isPolarCountOk) && draftOk('fill', isPolarFillOk)
        : draftOk('pathVal', isPathValOk);

  const numField = (key: string, value: number, set: (n: number) => void, ok: (n: number) => boolean = () => true, flag = false) => {
    const raw = drafts[key];
    const valid = draftOk(key, ok) && !flag;
    return {
      value: raw ?? String(value),
      'aria-invalid': valid ? undefined : true,
      onChange: (e: { target: { value: string } }) => {
        const v = e.target.value;
        setDrafts((d) => ({ ...d, [key]: v }));
        const n = Number(v);
        if (v.trim() !== '' && Number.isFinite(n) && ok(n)) set(n);
      },
      // Empty or unfinished text ("", "-", "12,") is invalid at once: button off, preview cleared, message shown.
      onDraftChange: (v: string) => setDrafts((d) => ({ ...d, [key]: v })),
    };
  };

  const paramsValid =
    activeFieldsValid &&
    !(!editing && mode === 'path' && !pathId) &&
    !(editing && editPathMissing);

  const preview = useMemo(() => {
    if (!paramsValid) return { ghosts: [] as CadEntity[], totalCopies: 0, truncated: false };
    if (mode === 'rect') {
      return computeArrayGhostPreview(doc, selectedIds, { kind: 'rect', rows, cols, rowSp, colSp }, editing ? editArrayId : undefined);
    }
    if (mode === 'polar') {
      return computeArrayGhostPreview(doc, selectedIds, { kind: 'polar', center: { x: previewX, y: previewY }, count, fillDeg, rotateItems }, editing ? editArrayId : undefined);
    }
    return computeArrayGhostPreview(
      doc,
      selectedIds,
      { kind: 'path', pathId: editing ? (editMeta?.pathEntityId ?? '') : pathId, pathMode: editing ? (editByDistance ? 'distance' : 'count') : pathMode, pathVal, pathAlign },
      editing ? editArrayId : undefined,
    );
  }, [paramsValid, mode, doc, selectedIds, rows, cols, rowSp, colSp, previewX, previewY, count, fillDeg, rotateItems, pathId, pathMode, pathVal, pathAlign, editing, editArrayId, editMeta?.pathEntityId, editByDistance]);

  // Push live PASS 2 ghost preview + polar center marker / path curve highlight to canvas
  useEffect(() => {
    const markers: UxInspectMarker[] = [];
    if (mode === 'polar' && Number.isFinite(cx) && Number.isFinite(cy) && (previewCenter || (centerOk(cxText) && centerOk(cyText)))) {
      markers.push({ point: { x: previewX, y: previewY }, kind: 'match', label: tr("Center", "snap"), stackWithSnap: true });
    }
    const highlightIds =
      mode === 'path' && (editing ? editMeta?.pathEntityId : pathId)
        ? new Set([editing ? editMeta!.pathEntityId! : pathId])
        : undefined;
    if (preview.ghosts.length === 0 && markers.length === 0 && !highlightIds) {
      onUxOverlayChange(null);
      return;
    }
    onUxOverlayChange({
      ghostEntities: preview.ghosts,
      markers: markers.length > 0 ? markers : undefined,
      highlightIds,
    });
  }, [preview.ghosts, mode, previewX, previewY, previewCenter, cxText, cyText, pathId, editing, editMeta, uiLang, tr, onUxOverlayChange]);

  useEffect(() => () => onUxOverlayChange(null), [onUxOverlayChange]);

  // The center the fields show is the base of a typed @dx,dy at the pick (array-centrum-og-markering-01).
  const startPickCenter = () =>
    onStartPickCenter(centerOk(cxText) && centerOk(cyText) ? { x: Number(cxText), y: Number(cyText) } : undefined);

  const selectedCount = selectedIds.size;
  const formatCandidate = (c: CadEntity, idx: number) =>
    `${friendlyEntityTypeName(c.type)} #${idx + 1} — ${c.layer}`;

  return (
    <ToolDock
      id="array"
      title={
        editing
          ? trFmt('Edit Array ({count} items)', { count: editMembers.length }, uiLang)
          : trFmt(selectedCount === 1 ? 'Array ({count} selected object)' : 'Array ({count} selected objects)', { count: selectedCount }, uiLang)
      }
      commandBadge={editing ? 'ARRAYEDIT' : 'ARRAY'}
      subtitle={trBi('Live preview on canvas before committing', 'Se resultatet på tegningen, før du bekræfter', uiLang)}
      uiLang={uiLang}
      onClose={onClose}
      footer={
        <div className="tool-dock-footer-row">
          <button type="button" className="mini-btn" onClick={onClose}>
            {tr("Cancel")}
          </button>
          <button
            type="button"
            className="btn-primary"
            data-testid="array-submit-btn"
            disabled={!paramsValid || (!editing && selectedCount === 0)}
            onClick={() => {
              onUxOverlayChange(null);
              if (editing && editArrayId && onUpdate) {
                if (mode === 'rect') onUpdate(editArrayId, { rows: Math.max(1, Math.round(rows)), cols: Math.max(1, Math.round(cols)), rowSpacing: rowSp, colSpacing: colSp });
                else if (mode === 'polar') onUpdate(editArrayId, { center: { x: cx, y: cy }, count: Math.max(2, Math.round(count)), fillAngleDeg: fillDeg, rotateItems });
                else if (editByDistance) onUpdate(editArrayId, { pathSpacing: pathVal, rotateItems: pathAlign });
                else onUpdate(editArrayId, { count: Math.max(2, Math.round(pathVal)), rotateItems: pathAlign });
                onClose();
                return;
              }
              if (mode === 'rect') onRect(rows, cols, rowSp, colSp);
              else if (mode === 'polar') onPolar({ x: cx, y: cy }, count, fillDeg, rotateItems);
              else if (pathId) onPath(pathId, pathMode, pathVal, pathAlign);
              onClose();
            }}
          >
            {editing ? tr("Update Array") : tr("Generate Array")}
          </button>
        </div>
      }
    >
      <div className="tool-dock-form">
        <div className="modal-tabs" style={{ padding: 0, borderBottom: '1px solid var(--border)', marginBottom: 4 }}>
          <button type="button" className={mode === 'rect' ? 'active' : ''} disabled={editing && mode !== 'rect'} onClick={() => { onStopPick?.(); setMode('rect'); }}>
            {tr("Rectangular")}
          </button>
          <button type="button" className={mode === 'polar' ? 'active' : ''} disabled={editing && mode !== 'polar'} onClick={() => { setMode('polar'); if (!editing) startPickCenter(); }}>
            {tr("Polar")}
          </button>
          <button type="button" className={mode === 'path' ? 'active' : ''} disabled={editing && mode !== 'path'} onClick={() => { setMode('path'); if (!editing) onStartPickPath(); }}>
            {tr("Path Array")}
          </button>
        </div>

        <div className="array-preview-pill" data-testid="array-preview-status">
          {preview.totalCopies > 0
            ? preview.truncated
              ? trFmt("Live preview: showing {v0} of {v1} copies", { v0: ARRAY_PREVIEW_CAP, v1: preview.totalCopies }, uiLang)
              : trFmt(preview.totalCopies === 1 ? 'Live preview: {count} copy' : 'Live preview: {count} copies', { count: preview.totalCopies }, uiLang)
            : tr("Adjust values to preview copies on canvas")}
        </div>
        {!editing && selectedCount === 0 && onPickObjects && (
          <button
            type="button"
            className="mini-btn accent"
            data-testid="array-pick-objects-btn"
            onClick={onPickObjects}
          >
            {tr("Select Objects on Canvas")}
          </button>
        )}

        {mode === 'rect' ? (
          <div className="grid-2">
            <label>{tr("Rows")}<NumberInput min={1} max={100} {...numField('rows', rows, setRows, (n) => Number.isInteger(n) && n >= 1 && n <= 100, rectTooFew)} /></label>
            <label>{tr("Columns")}<NumberInput min={1} max={100} {...numField('cols', cols, setCols, (n) => Number.isInteger(n) && n >= 1 && n <= 100, rectTooFew)} /></label>
            <label>{tr("Row Spacing (ΔY)")}<NumberInput step="any" {...numField('rowSp', rowSp, setRowSp)} /></label>
            <label>{tr("Column Spacing (ΔX)")}<NumberInput step="any" {...numField('colSp', colSp, setColSp)} /></label>
          </div>
        ) : mode === 'polar' ? (
          <div className="grid-2">
            <button
              type="button"
              className={`mini-btn array-center-pick span-2 ${pickingKind === 'array-center' ? 'accent' : ''}`}
              data-testid="array-pick-center-btn"
              aria-pressed={pickingKind === 'array-center'}
              onClick={startPickCenter}
            >
              <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
                <circle cx="8" cy="8" r="5" />
                <path d="M8 0v5m0 6v5M0 8h5m6 0h5" />
              </svg>
              <span>{pickingKind === 'array-center'
                ? tr("Click the center on the canvas (Esc to cancel)")
                : tr("Pick center on canvas")}</span>
            </button>
            <label>{tr("Center X")}<NumberInput step="any" onFocus={onStopPick} aria-invalid={centerOk(cxText) ? undefined : true} value={cxText} onChange={(e) => { setCxText(e.target.value); setCx(Number(e.target.value)); }} onDraftChange={setCxText} /></label>
            <label>{tr("Center Y")}<NumberInput step="any" onFocus={onStopPick} aria-invalid={centerOk(cyText) ? undefined : true} value={cyText} onChange={(e) => { setCyText(e.target.value); setCy(Number(e.target.value)); }} onDraftChange={setCyText} /></label>
            <label>{tr("Total Items")}<NumberInput min={2} max={360} {...numField('count', count, setCount, (n) => Number.isInteger(n) && n >= 2 && n <= 360)} /></label>
            <label>{tr("Fill Angle (°)")}<NumberInput angle step="any" {...numField('fill', fillDeg, setFillDeg, (n) => n !== 0)} /></label>
            <label className="check-inline span-2">
              <input type="checkbox" checked={rotateItems} onChange={(e) => setRotateItems(e.target.checked)} />
              {tr("Rotate items as copied")}
            </label>
          </div>
        ) : editing ? (
          <div className="grid-2">
            {editPathMissing && (
              <p className="span-2" role="alert" style={{ color: 'var(--danger, #f87171)', margin: 0 }}>
                {tr("The path curve of this array was erased, so it cannot be updated. Undo the erase, or use Array again on the objects to make a new array.")}
              </p>
            )}
            <label className="span-2">
              {editByDistance ? tr("Spacing distance") : tr("Items per object (incl. the original)")}
              <NumberInput min={editByDistance ? undefined : 2} step={editByDistance ? 'any' : 1} {...numField('pathVal', pathVal, setPathVal, (n) => (editByDistance ? n > 0 : Number.isInteger(n) && n >= 2))} />
            </label>
            <label className="check-inline span-2">
              <input type="checkbox" checked={pathAlign} onChange={(e) => setPathAlign(e.target.checked)} />
              {tr("Align items tangent to path curve")}
            </label>
          </div>
        ) : (
          <div className="grid-2">
            <button
              type="button"
              className={`mini-btn span-2 ${pickingKind === 'array-path' ? 'accent' : ''}`}
              data-testid="array-pick-path-btn"
              onClick={onStartPickPath}
            >
              {pickingKind === 'array-path'
                ? tr("Click a curve on canvas… (Esc to cancel)")
                : tr("⌖ Pick Path Curve on Canvas")}
            </button>
            <label className="span-2">
              {tr("Path Curve (Line / Polyline / Arc / Circle / Spline)")}
              <select onFocus={onStopPick} value={pathId} onChange={(e) => setPathId(e.target.value)}>
                {pathCandidates.length === 0 && <option value="">{tr("No unselected curve in drawing")}</option>}
                {pathCandidates.map((c, idx) => (
                  <option key={c.id} value={c.id}>{formatCandidate(c, idx)}</option>
                ))}
              </select>
            </label>
            <label>
              {tr("Distribution Mode")}
              <select value={pathMode} onChange={(e) => setPathMode(e.target.value as 'count' | 'distance')}>
                <option value="count">{tr("Divide (Total Items)")}</option>
                <option value="distance">{tr("Measure (Fixed Spacing)")}</option>
              </select>
            </label>
            <label>
              {pathMode === 'count' ? tr("Item Count") : tr("Spacing Distance")}
              <NumberInput min={pathMode === 'count' ? 1 : 0.001} step="any" {...numField('pathVal', pathVal, setPathVal, (n) => n > 0)} />
            </label>
            <label className="check-inline span-2">
              <input type="checkbox" checked={pathAlign} onChange={(e) => setPathAlign(e.target.checked)} />
              {tr("Align items tangent to path curve")}
            </label>
          </div>
        )}

        {!activeFieldsValid && (
          <p role="alert" data-testid="array-invalid-msg" style={{ color: 'var(--danger, #f87171)', margin: 0, fontSize: 11 }}>
            {rectTooFew ? tr("Rows × Columns must give at least 2 items (1×1 makes no copies).") : tr("Enter a valid number in every field: Rows/Columns a whole number 1–100, Total Items a whole number 2–360, items per object a whole number of at least 2, spacing above 0, Center X/Y a number, Fill Angle not 0.")}
          </p>
        )}
      </div>
    </ToolDock>
  );
};

interface QSelectPanelProps {
  doc: CadDocument;
  uiLang: AppLanguage;
  onSelect: (ids: Set<string>) => void;
  onUxOverlayChange: (overlay: UxCanvasOverlay | null) => void;
  onClose: () => void;
}

export const QSelectPanel: React.FC<QSelectPanelProps> = ({
  doc,
  uiLang,
  onSelect,
  onUxOverlayChange,
  onClose,
}) => {
  const { tr } = useUiI18n();
  const [typeFilter, setTypeFilter] = usePanelState<string>('ALL');
  const [layerFilter, setLayerFilter] = usePanelState<string>('ALL');

  const matches = useMemo(
    () =>
      doc.entities.filter((e: CadEntity) => {
        if (typeFilter !== 'ALL' && e.type !== typeFilter) return false;
        if (layerFilter !== 'ALL' && e.layer !== layerFilter) return false;
        return true;
      }),
    [doc.entities, typeFilter, layerFilter],
  );

  // Live canvas preview highlight of all matching entities BEFORE clicking Select
  useEffect(() => {
    if (matches.length === 0) {
      onUxOverlayChange(null);
      return;
    }
    onUxOverlayChange({ highlightIds: new Set(matches.map((m) => m.id)) });
  }, [matches, onUxOverlayChange]);

  useEffect(() => () => onUxOverlayChange(null), [onUxOverlayChange]);

  return (
    <ToolDock
      id="qselect"
      title={tr("Quick Select")}
      commandBadge="QSELECT"
      subtitle={tr("Matching objects highlight live on canvas")}
      uiLang={uiLang}
      onClose={onClose}
      footer={
        <div className="tool-dock-footer-row">
          <button type="button" className="mini-btn" onClick={onClose}>
            {tr("Cancel")}
          </button>
          <button
            type="button"
            className="btn-primary"
            data-testid="qselect-apply-btn"
            disabled={matches.length === 0}
            onClick={() => {
              onSelect(new Set(matches.map((m) => m.id)));
              onClose();
            }}
          >
            {tr("Select")} {matches.length} {tr("Object(s)")}
          </button>
        </div>
      }
    >
      <div className="tool-dock-form">
        <label>
          {tr("Object Type")}
          <select data-testid="qselect-type" value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)}>
            <option value="ALL">{tr("All Object Types")}</option>
            {QSELECT_ENTITY_TYPES.map((t) => (
              <option key={t} value={t}>{entityTypeLabel(t, uiLang)}</option>
            ))}
          </select>
        </label>
        <label>
          {tr("Layer")}
          <select data-testid="qselect-layer" value={layerFilter} onChange={(e) => setLayerFilter(e.target.value)}>
            <option value="ALL">{tr("All Layers")}</option>
            {doc.layers.map((l) => (
              <option key={l.name} value={l.name}>{l.name}</option>
            ))}
          </select>
        </label>
        <p className="prop-hint" data-testid="qselect-match-count">
          {tr("Matching objects highlighted on canvas:")} <strong>{matches.length}</strong>
        </p>
      </div>
    </ToolDock>
  );
};

// ═══════════════════════════════════════════════════════════════════════════════
// WAVE 1C MODELESS PANELS: TEXT & DIM STYLES, SPELL CHECKER
// ═══════════════════════════════════════════════════════════════════════════════

const StylesPanel: React.FC<{
  initialTab?: string;
  doc: CadDocument;
  selectedIds: Set<string>;
  uiLang: AppLanguage;
  onClose: () => void;
  onCommitDoc: (
    patch: (d: CadDocument) => CadDocument,
    pushUndo?: boolean,
    opts?: { onOutcome?: (applied: boolean) => void; undoLabel?: string },
  ) => void;
  onLog: (lines: string[]) => void;
  onSelectIds: (ids: Set<string>) => void;
  onStartSectionStylePick?: () => void;
  onStartCommandState?: (state: ActiveCommandState) => void;
  onUxOverlayChange: (overlay: UxCanvasOverlay | null) => void;
  onPublishOutcome: (outcome: Omit<CommandOutcomeBanner, 'id'>) => void;
}> = ({
  initialTab,
  doc,
  selectedIds,
  uiLang,
  onClose,
  onCommitDoc,
  onLog,
  onSelectIds,
  onStartSectionStylePick,
  onStartCommandState,
  onUxOverlayChange,
  onPublishOutcome,
}) => {
  const { tr: __tr } = useUiI18n();
  const da = uiLang === 'da';
  const tr = (en: string, dk: string) => trBi(en, dk, uiLang);
  type StylesTab = 'text' | 'dim' | 'section';
  const resolveTab = (raw?: string): StylesTab =>
    raw === 'dim' ? 'dim' : raw === 'section' ? 'section' : 'text';

  const [tab, setTab] = usePanelState<StylesTab>(() => resolveTab(initialTab));
  useEffect(() => {
    setTab(resolveTab(initialTab));
  }, [initialTab]);

  // Text Style state
  const [tsBase, setTsBase] = usePanelState<TextStyle | null>(null);
  const [tsName, setTsName] = usePanelState('CustomStyle');
  const [tsFont, setTsFont] = usePanelState<'sans' | 'mono' | 'serif'>('mono');
  const [tsStroke, setTsStroke] = usePanelState<NonNullable<TextStyle['strokeFont']>>('none');
  const [tsWf, setTsWf] = usePanelState(1);
  const [tsObl, setTsObl] = usePanelState(0);
  const [tsBold, setTsBold] = usePanelState(false);
  const [tsItalic, setTsItalic] = usePanelState(false);
  const [applyMsg, setApplyMsg] = useState('');

  const loadTextStyleIntoForm = (ts: TextStyle) => {
    setTsBase(ts);
    setTsName(ts.name);
    setTsFont(ts.fontFamily);
    setTsStroke(ts.strokeFont ?? 'none');
    setTsWf(ts.widthFactor);
    setTsObl(ts.obliqueDeg);
    setTsBold(!!ts.bold);
    setTsItalic(!!ts.italic);
  };

  // Dim Style state
  const [dsBase, setDsBase, followDsBase] = usePanelState<DimStyle>(doc.dimStyle);
  const [dsName, setDsName] = usePanelState(doc.dimStyle.name || 'CustomDim');
  const [dsTextH, setDsTextH, followDsTextH] = usePanelState(doc.dimStyle.textHeight);
  const [dsArrow, setDsArrow, followDsArrow] = usePanelState(doc.dimStyle.arrowSize);
  const [dsFormat, setDsFormat, followDsFormat] = usePanelState(doc.dimStyle.unitFormat ?? 2);
  const [dsZero, setDsZero, followDsZero] = usePanelState(doc.dimStyle.zeroSuppression ?? 0);
  const formatPatch = dsFormat !== (dsBase.unitFormat ?? 2) ? chooseLinearFormat(dsBase, doc.settings.units, dsFormat) : {};
  const [dsPrec, setDsPrec, followDsPrec] = usePanelState(doc.dimStyle.precision);
  const [dsSep, setDsSep, followDsSep] = usePanelState<DimDecimalSeparator>(doc.dimStyle.decimalSeparator ?? '.');
  const [dsTick, setDsTick, followDsTick] = usePanelState<DimStyle['tickStyle']>(doc.dimStyle.tickStyle);
  const [dsSuffix, setDsSuffix, followDsSuffix] = usePanelState(doc.dimStyle.unitSuffix ?? '');
  const [dsScale, setDsScale, followDsScale] = usePanelState(doc.dimStyle.scale ?? 1);
  const [dsTolMode, setDsTolMode, followDsTolMode] = usePanelState<NonNullable<DimStyle['toleranceMode']>>(doc.dimStyle.toleranceMode ?? 'none');
  const [dsTolUp, setDsTolUp, followDsTolUp] = usePanelState(doc.dimStyle.toleranceUpper ?? 0.05);
  const [dsTolLo, setDsTolLo, followDsTolLo] = usePanelState(doc.dimStyle.toleranceLower ?? 0.05);
  const [dsAlt, setDsAlt, followDsAlt] = usePanelState(Boolean(doc.dimStyle.altUnits));
  const [dsTextMove, setDsTextMove, followDsTextMove] = usePanelState<0 | 1 | 2>(doc.dimStyle.textMove ?? 0);

  const loadDimStyleIntoForm = (ds: DimStyle) => {
    setDsBase(ds);
    setDsName(ds.name);
    setDsTextH(ds.textHeight);
    setDsArrow(ds.arrowSize);
    setDsFormat(ds.unitFormat ?? 2);
    setDsZero(ds.zeroSuppression ?? 0);
    setDsPrec(ds.precision);
    setDsSep(ds.decimalSeparator ?? '.');
    setDsTick(ds.tickStyle);
    setDsSuffix(ds.unitSuffix ?? '');
    setDsScale(ds.scale ?? 1);
    setDsTolMode(ds.toleranceMode ?? 'none');
    setDsTolUp(ds.toleranceUpper ?? 0.05);
    setDsTolLo(ds.toleranceLower ?? 0.05);
    setDsAlt(Boolean(ds.altUnits));
    setDsTextMove(ds.textMove ?? 0);
  };

  // mtext-lagfarve-01: the style shown here changed outside the panel (the PDF dialog's "Set drawing dimension scale",
  // DIMSCALE, Undo). Every field the user has not changed shows the drawing's new value at once. Following is no edit
  // of the panel's own, so it is no undo step of the panel either.
  const sameStyleName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const storedDim = sameStyleName(doc.dimStyle.name, dsBase.name)
    ? doc.dimStyle
    : (doc.dimStyles ?? []).find((s) => sameStyleName(s.name, dsBase.name));
  useEffect(() => {
    if (!storedDim || storedDim === dsBase) return;
    const follow = <T,>(shown: T, was: T, now: T, set: (v: T) => void) => {
      if (Object.is(shown, was) && !Object.is(was, now)) set(now);
    };
    follow(dsTextH, dsBase.textHeight, storedDim.textHeight, followDsTextH);
    follow(dsArrow, dsBase.arrowSize, storedDim.arrowSize, followDsArrow);
    follow(dsFormat, dsBase.unitFormat ?? 2, storedDim.unitFormat ?? 2, followDsFormat);
    follow(dsZero, dsBase.zeroSuppression ?? 0, storedDim.zeroSuppression ?? 0, followDsZero);
    follow(dsPrec, dsBase.precision, storedDim.precision, followDsPrec);
    follow(dsSep, dsBase.decimalSeparator ?? '.', storedDim.decimalSeparator ?? '.', followDsSep);
    follow(dsTick, dsBase.tickStyle, storedDim.tickStyle, followDsTick);
    follow(dsSuffix, dsBase.unitSuffix ?? '', storedDim.unitSuffix ?? '', followDsSuffix);
    follow(dsScale, dsBase.scale ?? 1, storedDim.scale ?? 1, followDsScale);
    follow(dsTolMode, dsBase.toleranceMode ?? 'none', storedDim.toleranceMode ?? 'none', followDsTolMode);
    follow(dsTolUp, dsBase.toleranceUpper ?? 0.05, storedDim.toleranceUpper ?? 0.05, followDsTolUp);
    follow(dsTolLo, dsBase.toleranceLower ?? 0.05, storedDim.toleranceLower ?? 0.05, followDsTolLo);
    follow(dsAlt, Boolean(dsBase.altUnits), Boolean(storedDim.altUnits), followDsAlt);
    follow(dsTextMove, dsBase.textMove ?? 0, storedDim.textMove ?? 0, followDsTextMove);
    followDsBase(storedDim);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storedDim]);

  const editableLayer = (name: string) => {
    const l = doc.layers.find((x) => x.name === name);
    return !l || (!l.locked && !l.frozen);
  };
  const selectedEnts = doc.entities.filter((e) => selectedIds.has(e.id));
  const scopeEnts = (selectedEnts.length ? selectedEnts : doc.entities).filter((e) => editableLayer(e.layer));
  const textTargets = scopeEnts.filter((e) => e.type === 'text' || e.type === 'mtext' || e.type === 'leader');
  const dimTargets = selectedEnts.filter((e) => e.type === 'dimension' && editableLayer(e.layer));
  const scopeLabel = (n: number) => (selectedEnts.length
    ? trFmt('Apply to {count} selected', { count: n }, uiLang)
    : trFmt('Apply to all {count} in drawing', { count: n }, uiLang));
  const giveStyleTitle = (n: number) => (selectedEnts.length
    ? trFmt('Give selected existing text ({count}) this style', { count: n }, uiLang)
    : trFmt('Give all existing text ({count}) this style', { count: n }, uiLang));

  const dimStyles = doc.dimStyles ?? [doc.dimStyle];
  const textStyles = doc.textStyles ?? [];

  const focusInvalidInput = (container: HTMLElement | null): boolean => {
    if (!container) return false;
    const bad = container.querySelector<HTMLInputElement>('input[aria-invalid="true"]');
    if (bad) {
      bad.focus();
      bad.select?.();
      return true;
    }
    return false;
  };
  const bodyRef = useRef<HTMLDivElement>(null);

  return (
    <ToolDock
      id="styles"
      title={tr('Text & Dim Styles', 'Tekst- & målstile')}
      commandBadge={tab === 'dim' ? 'DIMSTYLE' : tab === 'section' ? 'SECTIONSTYLE' : 'STYLE'}
      subtitle={tab === 'dim' ? __tr("Save to update dimensions on the drawing.") : tr('Live changes update directly on the drawing', 'Ændringer vises direkte på tegningen')}
      uiLang={uiLang}
      onClose={onClose}
    >
      <div ref={bodyRef} className="tool-dock-inner">
        <div className="mini-row" role="tablist" aria-label={tr('Style sections', 'Stilsektioner')} style={{ marginBottom: 8 }}>
          <button type="button" role="tab" aria-selected={tab === 'text'} data-testid="styles-tab-text" className={`mini-btn ${tab === 'text' ? 'accent' : ''}`} onClick={() => setTab('text')}>
            {tr('Text Styles', 'Tekststile')}
          </button>
          <button type="button" role="tab" aria-selected={tab === 'dim'} data-testid="styles-tab-dim" className={`mini-btn ${tab === 'dim' ? 'accent' : ''}`} onClick={() => setTab('dim')}>
            {tr('Dim Styles', 'Målstile')}
          </button>
          <button type="button" role="tab" aria-selected={tab === 'section'} data-testid="styles-tab-section" className={`mini-btn ${tab === 'section' ? 'accent' : ''}`} onClick={() => setTab('section')}>
            {tr('Section', 'Snit')}
          </button>
        </div>

        {applyMsg && (tab === 'text' || tab === 'dim') && (
          <div role="status" data-testid="styles-apply-msg" style={{ fontSize: 11.5, color: 'var(--accent)', marginBottom: 8 }}>
            {applyMsg}
          </div>
        )}

        {tab === 'section' && (
          <SectionStylesPanel
            doc={doc}
            selectedCount={selectedIds.size}
            onCommitDoc={onCommitDoc}
            onLog={onLog}
            onAssignToSelection={(st) => {
              const sel = new Set(selectedIds);
              onCommitDoc((d) => ({ ...d, entities: d.entities.map((e) => (sel.has(e.id) ? { ...e, sectionStyleId: st.id } : e)) }), true, {
                undoLabel: `Section Style: ${st.name}`,
              });
              onLog([`SECTIONSTYLE: Assigned "${st.name}" to ${sel.size} object(s).`]);
              onSelectIds(sel);
              onClose();
            }}
            onPickObjects={onStartSectionStylePick}
          />
        )}

        {tab === 'text' && (
          <div className="tool-dock-form grid-2">
            <label>
              {__tr("Style Name")}
              <input type="text" data-autofocus="true" value={tsName} onChange={(e) => setTsName(e.target.value)} />
            </label>
            <label>
              {__tr("Font")}
              <select value={tsFont} onChange={(e) => setTsFont(e.target.value as 'sans' | 'mono' | 'serif')}>
                <option value="sans">{__tr("Sans")}</option>
                <option value="mono">{__tr("Technical Mono")}</option>
                <option value="serif">{__tr("Serif")}</option>
              </select>
            </label>
            <label>
              {__tr("Width Factor")}
              <NumberInput step={0.05} value={tsWf} onChange={(e) => setTsWf(Number(e.target.value) || 1)} />
            </label>
            <label>
              {__tr("Oblique (°)")}
              <NumberInput angle value={tsObl} onChange={(e) => setTsObl(Number(e.target.value) || 0)} />
            </label>
            <div className="span-2 mini-row" style={{ gap: 12 }}>
              <label className="check-label">
                <input type="checkbox" checked={tsBold} onChange={(e) => setTsBold(e.target.checked)} />
                {__tr("Bold")}
              </label>
              <label className="check-label">
                <input type="checkbox" checked={tsItalic} onChange={(e) => setTsItalic(e.target.checked)} />
                {__tr("Italic")}
              </label>
            </div>
            <label className="span-2">
              {__tr("Single-line stroke font (for engraving / STROKEFONT)")}
              <select value={tsStroke} onChange={(e) => setTsStroke(e.target.value as NonNullable<TextStyle['strokeFont']>)}>
                <option value="none">{__tr("None (normal font)")}</option>
                <option value="simplex">{__tr("Simplex")}</option>
                <option value="romans">{__tr("RomanS")}</option>
                <option value="iso">ISO</option>
                <option value="gothic">{__tr("Gothic")}</option>
              </select>
            </label>
            <button
              type="button"
              className="btn-primary span-2"
              onClick={() => {
                if (focusInvalidInput(bodyRef.current)) return;
                const tsDraft = { fontFamily: tsFont, widthFactor: tsWf, obliqueDeg: tsObl, strokeFont: tsStroke, bold: tsBold, italic: tsItalic };
                const st = buildEditedTextStyle(doc, tsBase, tsName, tsDraft);
                loadTextStyleIntoForm(st);
                onCommitDoc((d) => applyTextStyleToDoc(d, buildEditedTextStyle(d, tsBase, tsName, tsDraft), true), true, { undoLabel: `Text Style: ${st.name}` });
                onLog([`STYLE: Saved & activated Text Style "${st.name}".`]);
                setApplyMsg(`Saved & set current text style "${st.name}".`);
              }}
            >
              {__tr("Save & Set Current Text Style")}
            </button>
            <div className="span-2">
              {textStyles.map((s) => (
                <div key={s.name} className="layer-card" style={{ display: 'flex', flexDirection: 'column', gap: 4, marginBottom: 6 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                    <button
                      type="button"
                      className="mini-btn"
                      style={{ textAlign: 'left', flex: 1, background: 'transparent', border: 'none', padding: 0, color: 'inherit', cursor: 'pointer', fontSize: 12 }}
                      title={__tr("Load this style's parameters into the form above")}
                      onClick={() => loadTextStyleIntoForm(s)}
                    >
                      <strong>{s.name}</strong> ({s.fontFamily}, W={s.widthFactor}{__tr(", Obl=")}{s.obliqueDeg}°{s.bold ? ', B' : ''}{s.italic ? ', I' : ''}{s.strokeFont && s.strokeFont !== 'none' ? `, ${trFmt('stroke {font}', { font: s.strokeFont }, uiLang)}` : ''})
                    </button>
                    <button
                      type="button"
                      className={`mini-btn ${doc.currentTextStyle === s.name ? 'accent' : ''}`}
                      style={{ flex: '0 0 auto' }}
                      onClick={() => {
                        loadTextStyleIntoForm(s);
                        onCommitDoc((d) => ({ ...d, currentTextStyle: s.name }), false);
                      }}
                    >
                      {doc.currentTextStyle === s.name ? tr('Active', 'Aktiv') : tr('Use', 'Brug')}
                    </button>
                  </div>
                  <div style={{ display: 'flex', gap: 4 }}>
                    <button
                      type="button"
                      className="mini-btn"
                      disabled={textTargets.length === 0}
                      title={giveStyleTitle(textTargets.length)}
                      onClick={() => {
                        const ids = new Set(textTargets.map((e) => e.id));
                        onCommitDoc(
                          (d) => ({
                            ...d,
                            entities: d.entities.map((e) =>
                              ids.has(e.id) && (e.type === 'text' || e.type === 'mtext' || e.type === 'leader')
                                ? {
                                    ...e,
                                    styleName: s.name,
                                    fontFamily: s.fontFamily,
                                    bold: Boolean(s.bold),
                                    italic: Boolean(s.italic),
                                    annotative: s.annotative ? true : undefined,
                                    ...(e.type === 'text' || e.type === 'leader' ? { widthFactor: s.widthFactor, obliqueDeg: s.obliqueDeg } : {}),
                                  }
                                : e,
                            ),
                          }),
                          true,
                          { undoLabel: `Apply Text Style: ${s.name}` },
                        );
                        onLog([`STYLE: Applied "${s.name}" to ${ids.size} existing text object(s).`]);
                        setApplyMsg(`Applied "${s.name}" to ${ids.size} text object(s). Ctrl+Z undoes it.`);
                        onPublishOutcome({
                          cmd: 'STYLE',
                          summary: `Applied text style "${s.name}" to ${ids.size} text object${ids.size === 1 ? '' : 's'}`,
                          tone: 'success',
                          changedIds: [...ids],
                        });
                      }}
                    >
                      {scopeLabel(textTargets.length)}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {tab === 'dim' && (
          <div className="tool-dock-form grid-2">
            <p className="prop-hint span-2" style={{ margin: 0 }}>
              {__tr("Set the current style for new dimensions. Select dimensions on canvas to restyle them live.")}
            </p>
            <button
              type="button"
              className="btn-secondary span-2"
              onClick={() => {
                const blocked = placementBlockedReason(doc);
                if (blocked) {
                  setApplyMsg(blocked);
                  return;
                }
                const { nextState } = createVerbFirstPickState('DIMSTYLE', 'the dimensions to restyle');
                if (!nextState || !onStartCommandState) return;
                onClose();
                onStartCommandState(nextState);
              }}
            >
              {__tr("Select Dimensions on Canvas →")}
            </button>
            <DimLayerChoice doc={doc} onCommitDoc={onCommitDoc} onLog={onLog} />
            <label>
              {__tr("Style Name")}
              <input type="text" data-autofocus="true" value={dsName} onChange={(e) => setDsName(e.target.value)} />
            </label>
            <label>
              {__tr("Tick Style")}
              <select value={dsTick} onChange={(e) => setDsTick(e.target.value as DimStyle['tickStyle'])}>
                <option value="arrow">{__tr("Closed Arrow")}</option>
                <option value="archtick">{__tr("Architectural Tick")}</option>
                <option value="dot">{__tr("Dot")}</option>
              </select>
            </label>
            <label className="span-2">
              {__tr("When the value is moved")}
              <select data-testid="dimstyle-text-move" aria-describedby="dimstyle-text-move-hint" value={dsTextMove} onChange={(e) => setDsTextMove(Number(e.target.value) as 0 | 1 | 2)}>
                <option value={0}>{__tr("The dimension line follows the value")}</option>
                <option value={1}>{__tr("A line leads to the value")}</option>
                <option value={2}>{__tr("The value stands alone, without a line")}</option>
              </select>
              <span className="prop-hint" style={{ display: 'block', marginTop: 4 }} id="dimstyle-text-move-hint" data-testid="dimstyle-text-move-hint">
                {__tr("Also for values that have no room between the extension lines and stand outside by themselves.")}
              </span>
            </label>
            <label>
              {__tr("Text Height")}
              <NumberInput min={0.001} step="any" displayDigits={6} value={dsTextH} onChange={(e) => { const v = Number(e.target.value); setDsTextH(Number.isFinite(v) && v > 0 ? Math.max(0.001, Math.min(1e9, v)) : dsBase.textHeight); }} />
            </label>
            <label>
              {__tr("Arrow Size")}
              <NumberInput min={0} step="any" displayDigits={6} value={dsArrow} onChange={(e) => { const v = Number(e.target.value); setDsArrow(Number.isFinite(v) && v >= 0 ? Math.min(1e9, v) : dsBase.arrowSize); }} />
            </label>
            <DimensionFormat
              units={doc.settings.units}
              style={{ ...dsBase, ...formatPatch, zeroSuppression: dsZero, precision: dsPrec, decimalSeparator: dsSep, unitSuffix: dsSuffix }}
              changeFormat={format => {
                const defaults = chooseLinearFormat(dsBase, doc.settings.units, format);
                const draft = chooseLinearFormat({ ...dsBase, ...formatPatch, unitFormat: dsFormat,
                  toleranceUpper: dsTolUp,
                  // A missing symmetric DIMTM is not the form's 0.05 default.
                  toleranceLower: dsTolMode === 'symmetrical' && dsBase.toleranceLower === undefined ? undefined : dsTolLo,
                }, doc.settings.units, format);
                if (draft.toleranceUpper !== undefined && (dsTolMode !== 'none' || dsBase.toleranceUpper !== undefined)) setDsTolUp(draft.toleranceUpper);
                if (draft.toleranceLower !== undefined && (dsTolMode !== 'none' || dsBase.toleranceLower !== undefined)) setDsTolLo(draft.toleranceLower);
                setDsFormat(format);
                if (fractional(format) && !fractional(dsFormat)) setDsPrec(defaults.precision ?? dsBase.precision);
                if (!fractional(format) && fractional(dsFormat) && !fractional(dsBase.unitFormat)) setDsPrec(dsBase.precision);
                if (defaults.zeroSuppression !== undefined && dsZero === 0) setDsZero(defaults.zeroSuppression);
              }}
              changeZero={setDsZero}
            />
            <label>
              {__tr("Precision")}
              {fractional(dsFormat) ? (
                <select value={dsPrec} onChange={e => setDsPrec(Number(e.target.value))}>
                  {fractionOptions(dsPrec).map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
              ) : (
                <NumberInput min={0} max={8} value={dsPrec} onChange={(e) => { const v = Number(e.target.value); setDsPrec(Number.isFinite(v) ? Math.max(0, Math.min(8, Math.round(v))) : 0); }} />
              )}
            </label>
            <label>
              {__tr("Decimal Mark")}
              <select value={dsSep} onChange={(e) => setDsSep(e.target.value === ',' ? ',' : '.')}>
                <option value=".">{__tr("Period (12.5)")}</option>
                <option value=",">{__tr("Comma (12,5)")}</option>
              </select>
            </label>
            <label>
              {__tr("Overall Scale")}
              <NumberInput min={0.001} max={1000000} step="any" value={dsScale} onChange={(e) => { const v = Number(e.target.value); setDsScale(Number.isFinite(v) && v > 0 ? Math.max(0.001, Math.min(1e6, v)) : 1); }} />
            </label>
            <label>
              {__tr("Unit Suffix")}
              <input type="text" placeholder={trFmt('e.g. {unit}', { unit: doc.settings.units }, uiLang)} value={dsSuffix} onChange={(e) => setDsSuffix(e.target.value)} />
            </label>
            <label>
              {__tr("Tolerance Mode")}
              <select value={dsTolMode} onChange={(e) => {
                if ((e.target.value === 'deviation' || e.target.value === 'limits') && dsBase.toleranceLower === undefined &&
                    (dsTolMode === 'symmetrical' || (dsTolMode === 'none' && dsBase.toleranceUpper !== undefined))) setDsTolLo(dsTolUp);
                setDsTolMode(e.target.value as NonNullable<DimStyle['toleranceMode']>);
              }}>
                <option value="none">{__tr("None")}</option>
                <option value="symmetrical">{__tr("Symmetrical (±)")}</option>
                <option value="deviation">{__tr("Deviation (+ / -)")}</option>
                <option value="limits">{__tr("Limits (Max / Min)")}</option>
              </select>
            </label>
            {dsTolMode !== 'none' && (
              <>
                <label>
                  {__tr("Upper Tol")}
                  <NumberInput step={0.01} value={dsTolUp} onChange={(e) => setDsTolUp(Number(e.target.value) || 0)} />
                </label>
                {dsTolMode !== 'symmetrical' && <label>
                  {__tr("Lower Tol")}
                  <NumberInput step={0.01} value={dsTolLo} onChange={(e) => setDsTolLo(Number(e.target.value) || 0)} />
                </label>}
                <p className="prop-hint span-2" style={{ margin: 0 }}>
                  {dsTolMode === 'limits'
                    ? tr('Both limits use the same rounded measurement, retaining a second decimal when needed. Extra digits preserve the entered tolerances.', 'Begge grænser bruger den samme afrundede måling og beholder en ekstra decimal, når det er nødvendigt. Ekstra cifre bevarer de indtastede tolerancer.')
                    : tr('Tolerances use Precision, with extra digits when needed to show the entered tolerances accurately.', 'Tolerancer bruger Præcision med ekstra cifre, når det er nødvendigt for at vise de indtastede tolerancer nøjagtigt.')}
                </p>
              </>
            )}
            <label className="check-inline span-2">
              <input type="checkbox" checked={dsAlt} onChange={(e) => setDsAlt(e.target.checked)} />
              {__tr("Show Alternate Units [in]")}
            </label>
            <button
              type="button"
              className="btn-primary span-2"
              onClick={() => {
                if (focusInvalidInput(bodyRef.current)) return;
                const dsDraft = {
                  textHeight: dsTextH,
                  arrowSize: dsArrow,
                  precision: dsPrec,
                  tickStyle: dsTick,
                  unitSuffix: dsSuffix,
                  scale: dsScale,
                  toleranceMode: dsTolMode,
                  toleranceUpper: dsTolUp,
                  toleranceLower: dsTolLo,
                  altUnits: dsAlt,
                  textMove: dsTextMove,
                  decimalSeparator: dsSep,
                };
                const edited = (d: typeof doc) => {
                  const next = buildEditedDimStyle(d, dsBase, dsName, dsDraft);
                  if (formatPatch.unitFormat !== undefined) {
                    // The two tolerance inputs already show the new unit and may have been edited since.
                    const { toleranceUpper, toleranceLower, ...format } = formatPatch;
                    Object.assign(next, format, { precision: dsPrec });
                    if (toleranceUpper !== undefined) next.toleranceUpper = dsTolUp;
                    if (toleranceLower !== undefined) next.toleranceLower = dsTolLo;
                    if (formatPatch.linearFactor !== undefined) setConvertedTolerancePrecision(dsBase, next);
                  }
                  if (dsZero !== (dsBase.zeroSuppression ?? 0) || formatPatch.zeroSuppression !== undefined) next.zeroSuppression = dsZero;
                  return next;
                };
                const nextStyle = edited(doc);
                loadDimStyleIntoForm(nextStyle);
                onCommitDoc((d) => setCurrentDimStyle(d, edited(d)), true, { undoLabel: `Dim Style: ${nextStyle.name}` });
                onLog([`DIMSTYLE: Saved & activated "${nextStyle.name}".`]);
                setApplyMsg(trFmt("Saved & activated \"{v0}\".", { v0: nextStyle.name }, uiLang));
              }}
            >
              {__tr("Save & Set Current DimStyle")}
            </button>
            <p className="span-2" data-testid="dimstyle-save-apply-hint" style={{ fontSize: 11.5, opacity: 0.8, margin: '2px 0 4px' }}>
              {__tr("Save changes the style; dimensions that use it follow, except values a dimension has of its own. Apply on a style below gives the selected dimensions that saved style, its decimal mark included.")}
            </p>
            <div className="span-2">
              {dimStyles.map((ds: DimStyle) => (
                <div key={ds.name} className="layer-card" style={{ display: 'flex', flexDirection: 'column', gap: 4, marginBottom: 6 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                    <button
                      type="button"
                      className="mini-btn"
                      style={{ textAlign: 'left', flex: 1, height: 'auto', minHeight: 20, lineHeight: 1.35, whiteSpace: 'normal', background: 'transparent', border: 'none', padding: 0, color: 'inherit', cursor: 'pointer', fontSize: 12 }}
                      title={__tr("Load this style's parameters into the form above")}
                      onClick={() => loadDimStyleIntoForm(ds)}
                    >
                      <strong>{ds.name}</strong> · H={formatNumberForInput(ds.textHeight, 6)} · {__tr(DIM_TICK_LABEL[ds.tickStyle] ?? ds.tickStyle)} {__tr("· Prec=")}{dimensionPrecision(ds)}{ds.decimalSeparator === ',' ? ' · 12,5' : ''}{ds.toleranceMode && ds.toleranceMode !== 'none' ? ` · ${__tr(DIM_TOL_LABEL[ds.toleranceMode] ?? ds.toleranceMode)}` : ''}
                    </button>
                    <button
                      type="button"
                      className={`mini-btn ${doc.dimStyle.name === ds.name ? 'accent' : ''}`}
                      style={{ flex: '0 0 auto' }}
                      onClick={() => {
                        loadDimStyleIntoForm(ds);
                        onCommitDoc((d) => setCurrentDimStyle(d, findDimStyleByName(d, ds.name) ?? ds), true, { undoLabel: `Active Dim Style: ${ds.name}` });
                        onLog([`DIMSTYLE: Active dimension style set to "${ds.name}".`]);
                        setApplyMsg(trFmt("Current dimension style is now \"{v0}\".", { v0: ds.name }, uiLang));
                      }}
                    >
                      {doc.dimStyle.name === ds.name ? tr('Active', 'Aktiv') : tr('Set Current', 'Gør aktuel')}
                    </button>
                  </div>
                  <div style={{ display: 'flex', gap: 4 }}>
                    <button
                      type="button"
                      className="mini-btn"
                      disabled={dimTargets.length === 0}
                      title={__tr("Give only the selected dimensions this style")}
                      onClick={() => {
                        const ids = new Set(dimTargets.map((e) => e.id));
                        onCommitDoc(
                          (d) => ({
                            ...(d.dimStyles?.some((x) => x.name === ds.name) ? d : upsertDimStyle(d, ds, false)),
                            // Applying a style gives the dimensions its decimal mark, as DIMSTYLE Apply in AutoCAD drops the
                            // dimension's own DIMDSEP. Other own values stay.
                            entities: d.entities.map((e) => (ids.has(e.id) && e.type === 'dimension' ? { ...e, styleName: ds.name, styleOverrides: withoutOwnDecimalMark(overridesForDimStyle(e, d, ds)) } : e)),
                          }),
                          true,
                          { undoLabel: `Apply Dim Style: ${ds.name}` },
                        );
                        onLog([`DIMSTYLE: Applied "${ds.name}" to ${ids.size} existing dimension(s).`]);
                        setApplyMsg(trFmt("Applied \"{v0}\" to {v1} dimension(s).", { v0: ds.name, v1: ids.size }, uiLang));
                        onPublishOutcome({
                          cmd: 'DIMSTYLE',
                          summary: `Applied dim style "${ds.name}" to ${ids.size} dimension${ids.size === 1 ? '' : 's'}`,
                          tone: 'success',
                          changedIds: [...ids],
                        });
                      }}
                    >
                      {dimTargets.length ? trFmt('Apply to {count} selected', { count: dimTargets.length }, uiLang) : tr('Apply to selection', 'Anvend på markering')}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </ToolDock>
  );
};

const SpellPanel: React.FC<{
  doc: CadDocument;
  uiLang: AppLanguage;
  onClose: () => void;
  onCommitDoc: (
    patch: (d: CadDocument) => CadDocument,
    pushUndo?: boolean,
    opts?: { onOutcome?: (applied: boolean) => void; undoLabel?: string },
  ) => void;
  onLog: (lines: string[]) => void;
  onSelectIds: (ids: Set<string>) => void;
  onZoomWindow: (p1: Point2D, p2: Point2D) => void;
  onUxOverlayChange: (overlay: UxCanvasOverlay | null) => void;
  onPublishOutcome: (outcome: Omit<CommandOutcomeBanner, 'id'>) => void;
}> = ({
  doc,
  uiLang,
  onClose,
  onCommitDoc,
  onLog,
  onSelectIds,
  onZoomWindow,
  onUxOverlayChange,
  onPublishOutcome,
}) => {
  const { tr: __tr } = useUiI18n();
  const da = uiLang === 'da';
  const tr = (en: string, dk: string) => trBi(en, dk, uiLang);
  const [ignored, setIgnored] = useState<string[]>([]);
  const [customDict, setCustomDict] = useState<string[]>(() => loadCustomSpellDictionary());
  const [showCustomDict, setShowCustomDict] = useState(false);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [stepIdx, setStepIdx] = useState(0);
  const [englishDict, setEnglishDict] = useState<EnglishSpellDictionary | null>(() => getLoadedEnglishSpellDictionary());
  const [dictState, setDictState] = useState<SpellDictionaryLoadState>(() => (getLoadedEnglishSpellDictionary() ? 'ready' : 'loading'));
  const [dictAttempt, setDictAttempt] = useState(0);

  useEffect(() => {
    const existing = getLoadedEnglishSpellDictionary();
    if (existing) {
      setEnglishDict(existing);
      setDictState('ready');
      return;
    }
    let cancelled = false;
    setDictState('loading');
    void loadEnglishSpellDictionary().then((dict) => {
      if (cancelled) return;
      if (dict) {
        setEnglishDict(dict);
        setDictState('ready');
      } else {
        setDictState('error');
      }
    });
    return () => {
      cancelled = true;
    };
  }, [dictAttempt]);

  const report = useMemo(() => {
    if (dictState === 'loading') {
      return {
        issues: [] as ReturnType<typeof spellCheckDocument>,
        skippedNonEnglishCount: 0,
        skippedLanguages: [] as string[],
        checkedTextCount: 0,
        lockedIssueCount: 0,
      };
    }
    return spellCheckDocumentReport(doc, [...ignored, ...customDict], englishDict);
  }, [doc, ignored, customDict, englishDict, dictState]);

  const issues = useMemo(() => {
    const groups = new Map<string, ReturnType<typeof spellCheckDocument>>();
    for (const issue of report.issues) {
      const key = issue.word.toLowerCase().replace(/’/g, "'");
      const group = groups.get(key);
      if (group) group.push(issue);
      else groups.set(key, [issue]);
    }
    return [...groups.values()];
  }, [report.issues]);

  useEffect(() => () => onUxOverlayChange(null), [onUxOverlayChange]);

  const locateIssue = (group: ReturnType<typeof spellCheckDocument>, index = 0) => {
    if (group.length === 0) return;
    const safeIdx = ((index % group.length) + group.length) % group.length;
    const target = group[safeIdx];
    const key = target.word.toLowerCase().replace(/’/g, "'");
    setActiveKey(key);
    setStepIdx(safeIdx);
    onSelectIds(new Set([target.entityId]));
    const ent = doc.entities.find((e) => e.id === target.entityId);
    const bbox = ent ? entityBBox(ent, doc) : null;
    if (bbox) {
      const cx = (bbox.minX + bbox.maxX) / 2;
      const cy = (bbox.minY + bbox.maxY) / 2;
      onUxOverlayChange({
        highlightIds: new Set([target.entityId]),
        activeHighlightId: target.entityId,
        markers: [{ id: target.entityId, box: bbox, point: { x: cx, y: cy }, label: target.word, kind: 'issue' }],
      });
      const win = fitWindowInCurrentCanvas(boundsToPaddedWindow(bbox, 2.4));
      onZoomWindow(win[0], win[1]);
    } else {
      onUxOverlayChange({ highlightIds: new Set([target.entityId]), activeHighlightId: target.entityId });
    }
  };

  const replaceWord = (group: ReturnType<typeof spellCheckDocument>, fixed: string) => {
    const targetIds = new Set(group.map((issue) => issue.entityId));
    const lockSplit = splitLocked(doc, targetIds);
    if (lockSplit.editable.length === 0) {
      const msg = lockedRefusalLine('SPELL', lockSplit);
      onLog([msg]);
      onPublishOutcome({
        cmd: 'SPELL',
        summary: __tr('On a locked layer (read-only) — unlock the layer to edit.'),
        tone: 'warn',
      });
      return;
    }

    let resultChangedIds: string[] = [];
    let resultSkippedLocked = 0;
    onCommitDoc(
      (d) => {
        const res = applySpellWordReplacement(d, group, fixed);
        resultChangedIds = res.changedIds;
        resultSkippedLocked = res.skippedLockedIds.length;
        return res.doc;
      },
      true,
      { undoLabel: `Spell: "${group[0].word}" → "${fixed}"` },
    );
    onUxOverlayChange(null);
    const changedCount = resultChangedIds.length || lockSplit.editable.length;
    const logs = [`SPELL: Replaced "${group[0].word}" with "${fixed}" in ${changedCount} object(s).`];
    const skippedCount = resultSkippedLocked || lockSplit.locked.length;
    if (skippedCount > 0) logs.push(lockedSkippedLine('SPELL', skippedCount));
    onLog(logs);
    onPublishOutcome({
      cmd: 'SPELL',
      summary: `Replaced "${group[0].word}" → "${fixed}" (${changedCount} object${changedCount === 1 ? '' : 's'})`,
      tone: 'success',
      changedIds: resultChangedIds.length > 0 ? resultChangedIds : lockSplit.editable.map((e) => e.id),
    });
  };

  return (
    <ToolDock
      id="spell"
      title={tr('Drawing Spell Checker', 'Stavekontrol for tegning')}
      commandBadge="SPELL"
      subtitle={tr('Click any flagged word to zoom on canvas', 'Klik på et ord for at zoome på tegningen')}
      uiLang={uiLang}
      onClose={onClose}
    >
      <div className="tool-dock-inner">
        <p className="prop-hint" style={{ marginTop: 0 }}>
          {tr('Checks drawing annotations. Table cells and generated fields are skipped.', 'Tjekker tegningens tekster og noter. Tabeller og felter springes over.')}
        </p>

        {dictState === 'error' && (
          <div className="layer-card" data-testid="spell-dict-error" style={{ marginBottom: 8, borderColor: 'var(--amber)' }}>
            <p className="prop-hint" style={{ margin: 0 }}>
              {__tr('Could not load the English dictionary. Only built-in CAD terms and your custom dictionary are active.')}
            </p>
            <button
              type="button"
              className="mini-btn"
              style={{ marginTop: 6 }}
              onClick={() => setDictAttempt((n) => n + 1)}
            >
              {__tr('Retry')}
            </button>
          </div>
        )}

        {dictState !== 'loading' && report.skippedNonEnglishCount > 0 && (
          <div className="layer-card" data-testid="spell-unsupported-lang" style={{ marginBottom: 8 }}>
            <p className="prop-hint" style={{ margin: 0 }}>
              {report.checkedTextCount === 0
                ? __tr("Spell Check checks English text only. This drawing's text appears to be in another language, so it was not checked.")
                : report.skippedNonEnglishCount === 1
                  ? __tr('Spell Check checks English text only. 1 text in another language was skipped.')
                  : trFmt('Spell Check checks English text only. {count} texts in another language were skipped.', { count: report.skippedNonEnglishCount }, uiLang)}
            </p>
          </div>
        )}

        {dictState === 'loading' ? (
          <p className="prop-hint" data-testid="spell-loading">
            {__tr('Loading spell-check dictionary…')}
          </p>
        ) : issues.length === 0 ? (
          report.skippedNonEnglishCount > 0 && report.checkedTextCount === 0 ? null : (
            <p className="prop-hint" data-testid="spell-clean" style={{ color: 'var(--green)' }}>
              ✓ {tr('No spelling issues found across the drawing.', 'Ingen stavefejl fundet på tegningen.')}
            </p>
          )
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {issues.map((group) => {
              const [iss] = group;
              const key = iss.word.toLowerCase().replace(/’/g, "'");
              const isActive = activeKey === key;
              const currentPos = isActive ? Math.min(stepIdx, group.length - 1) : 0;
              const allLocked = group.every((item) => item.locked);
              return (
                <div key={key} className={`layer-card${isActive ? ' active' : ''}`} data-testid="spell-issue-card">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 4 }}>
                    <button
                      type="button"
                      style={{ background: 'transparent', border: 'none', padding: 0, textAlign: 'left', color: 'inherit', cursor: 'pointer', minWidth: 0, flex: 1 }}
                      onClick={() => locateIssue(group, currentPos)}
                      title={tr('Select and zoom to this text on canvas', 'Markér og zoom til denne tekst på tegningen')}
                    >
                      <strong>{iss.word}</strong>{' '}
                      <span style={{ fontSize: 10.5, color: 'var(--text-dim)' }}>
                        {group.length > 1 ? `· ${group.length} occurrences` : `in "${iss.context}"`}
                      </span>
                    </button>
                  </div>

                  <div style={{ display: 'flex', gap: 4, marginTop: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                    <button
                      type="button"
                      className="mini-btn"
                      data-testid="spell-locate-btn"
                      onClick={() => locateIssue(group, currentPos)}
                      title={tr('Zoom to word on canvas', 'Zoom til ordet på tegningen')}
                    >
                      ⌖ {tr('Zoom', 'Zoom')}
                    </button>
                    {group.length > 1 && (
                      <span className="preflight-stepper" data-testid="spell-stepper">
                        <button type="button" className="mini-btn" onClick={() => locateIssue(group, currentPos - 1)} aria-label={__tr("Previous occurrence")}>‹</button>
                        <span>{currentPos + 1}/{group.length}</span>
                        <button type="button" className="mini-btn" onClick={() => locateIssue(group, currentPos + 1)} aria-label={__tr("Next occurrence")}>›</button>
                      </span>
                    )}
                    <button
                      type="button"
                      className="mini-btn"
                      data-testid="spell-add-dict"
                      onClick={() => {
                        const next = addCustomSpellWord(iss.word);
                        setCustomDict(next);
                        onUxOverlayChange(null);
                        onLog([`SPELL: Added "${iss.word}" to custom dictionary.`]);
                      }}
                      title={tr('Save word to your personal dictionary for future drawings', 'Gem ordet i din personlige ordbog til fremtidige tegninger')}
                    >
                      + {tr('Add to dict', 'Tilføj ordbog')}
                    </button>
                    <button
                      type="button"
                      className="mini-btn"
                      onClick={() => setIgnored((prev) => [...prev, iss.word])}
                      title={`Skip every "${iss.word}" in this drawing until you close the checker`}
                    >
                      {__tr("Ignore all “")}{iss.word}”
                    </button>
                  </div>

                  {allLocked ? (
                    <p className="prop-hint" data-testid="spell-locked-note" style={{ margin: '6px 0 0' }}>
                      {__tr('On a locked layer (read-only) — unlock the layer to edit.')}
                    </p>
                  ) : (
                    <>
                      <div style={{ display: 'flex', gap: 4, marginTop: 6, flexWrap: 'wrap' }}>
                        {iss.suggestions.map((s) => (
                          <button
                            key={s}
                            type="button"
                            className="mini-btn accent"
                            style={{ flex: '0 0 auto' }}
                            onClick={() => replaceWord(group, s)}
                            title={`Replace all ${group.length} occurrence(s)`}
                          >
                            → {s}
                          </button>
                        ))}
                      </div>
                      <form
                        style={{ display: 'flex', gap: 4, marginTop: 6 }}
                        onSubmit={(e) => {
                          e.preventDefault();
                          const form = e.currentTarget;
                          const v = (new FormData(form).get('fix') as string | null)?.trim();
                          if (v) {
                            replaceWord(group, v);
                            form.reset();
                          }
                        }}
                      >
                        <input
                          name="fix"
                          type="text"
                          placeholder={tr('Custom replacement…', 'Egen rettelse…')}
                          style={{ flex: 1, minWidth: 0, fontSize: 11.5 }}
                        />
                        <button type="submit" className="mini-btn" data-testid="spell-fix-btn" style={{ flex: '0 0 auto' }}>
                          {tr('Fix', 'Ret')}
                        </button>
                      </form>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {customDict.length > 0 && (
          <div style={{ marginTop: 12, paddingTop: 8, borderTop: '1px solid var(--border)' }}>
            <button
              type="button"
              className="mini-btn"
              data-testid="spell-custom-dict-toggle"
              onClick={() => setShowCustomDict((v) => !v)}
            >
              {showCustomDict ? '▾' : '▸'} {tr('Custom dictionary', 'Egen ordbog')} ({customDict.length})
            </button>
            {showCustomDict && (
              <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 6 }}>
                {customDict.map((w) => (
                  <span key={w} className="layer-card" style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '2px 6px', fontSize: 11 }}>
                    {w}
                    <button
                      type="button"
                      className="mini-btn"
                      aria-label={`Remove ${w} from custom dictionary`}
                      onClick={() => setCustomDict(removeCustomSpellWord(w))}
                      style={{ padding: '0 4px' }}
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </ToolDock>
  );
};

export interface ToolDockHostProps {
  panel: { id: ToolPanelId; tab?: string };
  doc: CadDocument;
  /** The drawing (tab) `doc` belongs to. Forms copied from the drawing start over when it changes. */
  drawingKey?: string;
  selectedIds: Set<string>;
  defaultCenter: Point2D;
  uiLang: AppLanguage;
  editArrayId?: string;
  pickedArrayCenter?: { x: number; y: number; seq: number } | null;
  pickedArrayPathId?: { id: string; seq: number } | null;
  subscribeCursor?: (listener: (point: Point2D) => void) => () => void;
  onStopPick?: () => void;
  pickingKind?: 'array-center' | 'array-path' | null;
  onStartPickArrayCenter?: (current?: Point2D) => void;
  onStartPickArrayPath?: () => void;
  onPickArrayObjects?: () => void;
  onArrayRect?: (rows: number, cols: number, rowSp: number, colSp: number) => void;
  onArrayPolar?: (center: Point2D, count: number, fillDeg: number, rotateItems: boolean) => void;
  onArrayPath?: (pathEntityId: string, mode: 'count' | 'distance', value: number, align: boolean) => void;
  onUpdateArray?: (arrayId: string, patch: Partial<AssociativeArrayMeta>) => void;
  onClose: () => void;
  onCommitDoc: (
    patch: (d: CadDocument) => CadDocument,
    pushUndo?: boolean,
    opts?: { onOutcome?: (applied: boolean) => void; undoLabel?: string },
  ) => void;
  onLog: (lines: string[]) => void;
  onSelectIds: (ids: Set<string>) => void;
  onZoomWindow: (p1: Point2D, p2: Point2D, options?: { sheetMm?: boolean }) => void;
  onRestoreCamera: (cam: CameraState) => void;
  onSaveNamedView: (name: string) => void;
  onDeleteNamedView: (id: string) => void;
  onStartPlaceTable: (tableEntity: CadEntity, label: string) => void;
  onStartDialogPick: (dialogId: 'count' | 'extract') => void;
  onStartSectionStylePick?: () => void;
  onStartCommandState?: (state: ActiveCommandState) => void;
  onRunHostAction: (action: string) => void;
  onUxOverlayChange: (overlay: UxCanvasOverlay | null) => void;
  onPublishOutcome: (outcome: Omit<CommandOutcomeBanner, 'id'>) => void;
  /** Switches between Model and a layout (Find & Replace shows a match on another sheet). */
  onSwitchSpace?: (space: string) => void;
  /** The tab is in the Block Editor. */
  blockEditor?: boolean;
}

export const ToolDockHost: React.FC<ToolDockHostProps> = ({
  panel,
  doc,
  drawingKey,
  selectedIds,
  defaultCenter,
  uiLang,
  editArrayId,
  pickedArrayCenter,
  pickedArrayPathId,
  pickingKind,
  subscribeCursor,
  onStopPick,
  onStartPickArrayCenter,
  onStartPickArrayPath,
  onPickArrayObjects,
  onArrayRect,
  onArrayPolar,
  onArrayPath,
  onUpdateArray,
  onClose,
  onCommitDoc,
  onLog,
  onSelectIds,
  onZoomWindow,
  onRestoreCamera,
  onSaveNamedView,
  onDeleteNamedView,
  onStartPlaceTable,
  onStartDialogPick,
  onStartSectionStylePick,
  onStartCommandState,
  onRunHostAction,
  onUxOverlayChange,
  onPublishOutcome,
  onSwitchSpace,
  blockEditor = false,
}) => {
  const { tr } = useUiI18n();
  const simpleCommit = (patch: (d: CadDocument) => CadDocument, pushUndo = true, undoLabel?: string) => {
    onCommitDoc(patch, pushUndo, undoLabel ? { undoLabel } : undefined);
  };

  if (panel.id === 'styles') {
    // The text and dimension style forms copy the drawing's styles. After a tab switch they show the new drawing's
    // styles, so "Save & Set Current" never writes one drawing's style into another (gns-gem-gendan-01).
    return (
      <StylesPanel
        key={drawingKey}
        initialTab={panel.tab}
        doc={doc}
        selectedIds={selectedIds}
        uiLang={uiLang}
        onClose={onClose}
        onCommitDoc={onCommitDoc}
        onLog={onLog}
        onSelectIds={onSelectIds}
        onStartSectionStylePick={onStartSectionStylePick}
        onStartCommandState={onStartCommandState}
        onUxOverlayChange={onUxOverlayChange}
        onPublishOutcome={onPublishOutcome}
      />
    );
  }
  if (panel.id === 'spell') {
    return (
      <SpellPanel
        doc={doc}
        uiLang={uiLang}
        onClose={onClose}
        onCommitDoc={onCommitDoc}
        onLog={onLog}
        onSelectIds={onSelectIds}
        onZoomWindow={onZoomWindow}
        onUxOverlayChange={onUxOverlayChange}
        onPublishOutcome={onPublishOutcome}
      />
    );
  }

  if (panel.id === 'array' && onArrayRect && onArrayPolar && onArrayPath) {
    return (
      <ArrayPanel
        doc={doc}
        selectedIds={selectedIds}
        defaultCenter={defaultCenter}
        uiLang={uiLang}
        editArrayId={editArrayId}
        pickedCenter={pickedArrayCenter}
        pickedPathId={pickedArrayPathId}
        pickingKind={pickingKind}
        subscribeCursor={subscribeCursor}
        onStopPick={onStopPick}
        onStartPickCenter={onStartPickArrayCenter ?? (() => {})}
        onStartPickPath={onStartPickArrayPath ?? (() => {})}
        onPickObjects={onPickArrayObjects}
        onRect={onArrayRect}
        onPolar={onArrayPolar}
        onPath={onArrayPath}
        onUpdate={onUpdateArray}
        onUxOverlayChange={onUxOverlayChange}
        onClose={onClose}
      />
    );
  }
  if (panel.id === 'qselect') {
    return (
      <QSelectPanel
        doc={doc}
        uiLang={uiLang}
        onSelect={onSelectIds}
        onUxOverlayChange={onUxOverlayChange}
        onClose={onClose}
      />
    );
  }
  if (panel.id === 'trace') {
    return (
      <ToolDock
        id="trace"
        title={tr("Review Trace")}
        commandBadge="TRACE"
        uiLang={uiLang}
        onClose={onClose}
      >
        <TraceDialog
          doc={doc}
          modeless
          onClose={onClose}
          onCommitDoc={(patch, pushUndo) => simpleCommit(patch, pushUndo)}
          onLog={onLog}
        />
      </ToolDock>
    );
  }
  if (panel.id === 'find') {
    return (
      <FindReplacePanel
        doc={doc}
        selectedIds={selectedIds}
        uiLang={uiLang}
        onClose={onClose}
        onSelectIds={onSelectIds}
        onZoomWindow={onZoomWindow}
        onCommitDoc={onCommitDoc}
        onLog={onLog}
        onUxOverlayChange={onUxOverlayChange}
        onPublishOutcome={onPublishOutcome}
        onSwitchSpace={onSwitchSpace}
        onOpenLayers={() => onRunHostAction('layers')}
        blockEditor={blockEditor}
      />
    );
  }
  if (panel.id === 'views') {
    return (
      <NamedViewsPanel
        views={doc.namedViews}
        uiLang={uiLang}
        onClose={onClose}
        onSave={onSaveNamedView}
        onRestore={onRestoreCamera}
        onDelete={onDeleteNamedView}
      />
    );
  }
  if (panel.id === 'purge') {
    return (
      <PurgePanel
        doc={doc}
        uiLang={uiLang}
        onClose={onClose}
        onCommitDoc={simpleCommit}
        onLog={onLog}
        onPublishOutcome={onPublishOutcome}
      />
    );
  }
  if (panel.id === 'count') {
    return (
      <ToolDock
        id="count"
        title={tr("Count Objects & Blocks")}
        commandBadge="COUNT"
        uiLang={uiLang}
        onClose={onClose}
      >
        <CountDialog
          doc={doc}
          selectedIds={selectedIds}
          modeless
          onClose={onClose}
          onCommitDoc={(patch, pushUndo, opts) => onCommitDoc(patch, pushUndo, opts)}
          onLog={onLog}
          onSelectIds={onSelectIds}
          onZoomWindow={(p1, p2) => {
            const adj = fitWindowInCurrentCanvas([p1, p2]);
            onZoomWindow(adj[0], adj[1]);
          }}
          onStartPlaceTable={onStartPlaceTable}
          onStartDialogPick={onStartDialogPick}
          onRunHostAction={onRunHostAction}
          onUxOverlayChange={onUxOverlayChange}
        />
      </ToolDock>
    );
  }
  if (panel.id === 'preflight') {
    return (
      <ToolDock
        id="preflight"
        title={tr("Check Drawing Before Export")}
        commandBadge="PREEXPORTAUDIT"
        uiLang={uiLang}
        width="wide"
        onClose={onClose}
      >
        <PreflightDialog
          uiLang={uiLang}
          onRunHostAction={onRunHostAction}
          doc={doc}
          selectedIds={selectedIds}
          modeless
          initialTab={panel.tab}
          onClose={onClose}
          onCommitDoc={(patch, pushUndo, opts) => onCommitDoc(patch, pushUndo, opts)}
          onLog={onLog}
          onSelectIds={onSelectIds}
          onZoomWindow={(p1, p2) => {
            const adj = fitWindowInCurrentCanvas([p1, p2]);
            onZoomWindow(adj[0], adj[1]);
          }}
          onUxOverlayChange={onUxOverlayChange}
          onPublishOutcome={onPublishOutcome}
        />
      </ToolDock>
    );
  }
  return null;
};
