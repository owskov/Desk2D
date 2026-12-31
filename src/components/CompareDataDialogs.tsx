import { ExportCleanupError, planExportCleanup } from '@core/exportCleanup';
/**
 * Dialogs for the `compare_data_qa` preview group: DWG Compare, Count, BOM / parts list (DATAEXTRACTION),
 * Review Trace and the pre-export drawing check (PREEXPORTAUDIT).
 *
 * AGENTS.md §7: every dialog works noun-first (uses the current selection) and verb-first (offers
 * "Pick objects on canvas →"), tables are placed on the canvas with ghost preview + OSNAP, and results
 * never stay hidden behind a modal.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { Point2D } from '@geom/index';
import {
  applyPreflightFix,
  AppLanguage,
  AuditPlan,
  BOM_TABLE_MAX_ROWS,
  boundsOfEntities,
  bomToCsv,
  bomToTable,
  buildBom,
  BomGroupBy,
  CadDocument,
  CadEntity,
  compareDocInUnits,
  compareDrawings,
  countDrawingObjects,
  createCountTableEntity,
  createId,
  DwgCompareResult,
  pickDefaultCompareIndex,
  planAudit,
  PreflightCategory,
  PreflightFix,
  getPreExportCheck,
  isPreExportIssue,
  TableEntity,
  TraceOverlay,
} from '@core/index';
import { CompareSession, compareChangeWindow, compareSideDate, formatCompareSideDate, orderBasisText } from './CompareResultsPanel';
import { suggestCompareOrder, type CompareFileFacts } from '@core/compareOrder';
import type { UxCanvasOverlay, UxInspectMarker } from '@renderer/index';
import type { CommandOutcomeBanner } from './CommandOutcomeBar';
import { useUiI18n } from './UiLanguageContext';
import { NumberInput } from './NumberInput';
import { trFmt } from '@core/i18n';
import { historyLine } from '@core/historyMessage';
import { readShowPreviewFeatures } from '@core/appPreferences';
import { isCommandVisibleInUi } from '@core/featureRegistry';
import { convertSketchDimsToDimensions, planSketchDimConversion, sketchDimConversionMessage, sketchDimSkipNote } from '../libs/parametric/sketchDimExport';

/** Bundled sample drawings are never the default "other revision" in DWG Compare. */
export const SAMPLE_DRAWING_NAMES = ['Studio_FloorPlan', 'Mounting_Flange_DN80'];

export interface CompareDataDialogProps {
  uiLang?: AppLanguage;
  doc: CadDocument;
  otherDocs: CadDocument[];
  /** Tab ids, same order as otherDocs. */
  otherTabIds?: string[];
  currentTabIndex?: number;
  previousCompare?: CompareSession;
  /** DWG Compare: what each tab knows about its file (current tab, then the other tabs in otherDocs order). */
  compareFacts?: { current: CompareFileFacts; others: CompareFileFacts[] };
  /** DWG Compare: the drawing just opened with "Open drawing to compare →" (compared with right away). */
  compareOpened?: { tabId: string; n: number } | null;
  selectedIds: Set<string>;
  /** True when rendered inside the modeless right ToolDock (no modal header/backdrop, stays open on Select & zoom). */
  modeless?: boolean;
  /** Optional initial focus section (e.g. 'audit' opens Drawing errors confirmation immediately). */
  initialTab?: string;
  onClose: () => void;
  onCommitDoc: (
    patch: (d: CadDocument) => CadDocument,
    pushUndo?: boolean,
    opts?: { preFinalized?: boolean; onOutcome?: (applied: boolean) => void; undoLabel?: string },
  ) => void;
  onLog: (lines: string[]) => void;
  onSelectIds: (ids: Set<string>) => void;
  onDownloadBlob: (blob: Blob, filename: string) => void;
  onSetCompareOverlay: (res: DwgCompareResult | null) => void;
  onSetCompareSession?: (session: CompareSession | null) => void;
  onStartPlaceTable?: (table: TableEntity, label: string) => void;
  onZoomWindow?: (p1: Point2D, p2: Point2D) => void;
  onStartDialogPick?: (dialog: 'extract' | 'count') => void;
  onRunHostAction?: (action: string) => void;
  onUxOverlayChange?: (overlay: UxCanvasOverlay | null) => void;
  onPublishOutcome?: (outcome: Omit<CommandOutcomeBanner, 'id'>) => void;
}

export type StandaloneCompareToolProps = Omit<
  CompareDataDialogProps,
  'otherDocs' | 'onDownloadBlob' | 'onSetCompareOverlay'
> &
  Partial<Pick<CompareDataDialogProps, 'otherDocs' | 'onDownloadBlob' | 'onSetCompareOverlay'>>;

function useDefaultSeparator(): ',' | ';' {
  return useMemo(() => {
    try {
      // Locales that write decimals with a comma (da, de, nl, fr…) expect ';' in Excel CSV files.
      return (1.5).toLocaleString().includes(',') ? ';' : ',';
    } catch {
      return ',';
    }
  }, []);
}

// =============================================================================================
// DWG Compare
// =============================================================================================

export const CompareDialog: React.FC<CompareDataDialogProps> = ({
  doc, otherDocs, otherTabIds, currentTabIndex, previousCompare, compareFacts, compareOpened, onClose, onLog, onSetCompareOverlay, onSetCompareSession, onZoomWindow, onRunHostAction,
}) => {
  const { tr, lang } = useUiI18n();
  const [selection, setSelection] = useState(() => {
    const index = initialTarget();
    return { index, id: otherTabIds?.[index] };
  });
  function initialTarget() {
    if (!previousCompare) return Math.max(0, pickDefaultCompareIndex(doc, otherDocs, SAMPLE_DRAWING_NAMES));
    if (previousCompare.comparedTabId) return otherTabIds?.indexOf(previousCompare.comparedTabId) ?? -1;
    return otherDocs.findIndex((other) => other.id === previousCompare.comparedDocId && other.name === previousCompare.comparedName);
  }
  const targetIdx = selection.id ? otherTabIds?.indexOf(selection.id) ?? -1 : selection.index;
  const [skipHidden, setSkipHidden] = useState(() => !previousCompare || previousCompare.raw.skippedHidden !== undefined);
  const target = otherDocs[targetIdx] ?? null;
  const tabLabel = (name: string, otherIndex?: number) => {
    if (currentTabIndex === undefined) return name;
    const index = otherIndex === undefined ? currentTabIndex : otherIndex < currentTabIndex ? otherIndex : otherIndex + 1;
    return `#${index + 1} ${name}`;
  };
  const countLabel = (d: CadDocument) =>
    `${d.entities.length} ${d.entities.length === 1 ? tr("object") : tr("objects")}`;
  const currentLabel = tabLabel(doc.name);
  const targetLabel = target ? tabLabel(target.name, targetIdx) : '';
  const currentFacts = compareFacts?.current ?? {};
  const targetFacts = compareFacts?.others[targetIdx] ?? {};
  // Which one is older? Suggested from the revision, the dates and the opening order; asked when nothing tells.
  const suggestion = useMemo(
    () => (target ? suggestCompareOrder({ name: doc.name, doc, ...currentFacts }, { name: target.name, doc: target, ...targetFacts }) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [doc, target, currentFacts.fileName, currentFacts.savedAtMs, currentFacts.fileModifiedMs, currentFacts.openedAtMs,
      targetFacts.fileName, targetFacts.savedAtMs, targetFacts.fileModifiedMs, targetFacts.openedAtMs],
  );
  const [newerChoice, setNewerChoice] = useState<boolean | null>(() =>
    targetIdx >= 0 ? previousCompare?.currentIsNewer ?? null : null);
  const currentIsNewer: boolean | null = newerChoice ?? suggestion?.currentIsNewer ?? null;
  const known = currentIsNewer !== null;
  const currentDate = compareSideDate(currentFacts), targetDate = compareSideDate(targetFacts);
  const basis = newerChoice !== null ? orderBasisText({ chosen: true }, tr) : suggestion ? orderBasisText(suggestion, tr) : '';

  // A drawing in another unit is compared at its real size, in this drawing's unit (sammenlign-panel-01).
  const compared = target ? compareDocInUnits(target, doc.settings) : null;
  const unitsDiffer = Boolean(target && compared && compared !== target);
  const run = () => {
    if (!target || !compared || currentIsNewer === null) return;
    const raw = compareDrawings(doc, compared, 1e-6, { skipHiddenLayers: skipHidden, detectMoves: true, detectChanges: true });
    const session: CompareSession = {
      raw, filter: 'all', currentName: doc.name, comparedName: target.name, comparedDocId: target.id,
      comparedTabId: otherTabIds?.[targetIdx], currentIsNewer, runId: Date.now() + Math.random(),
      ...(currentDate ? { currentDate } : {}), ...(targetDate ? { comparedDate: targetDate } : {}),
      orderBasis: newerChoice !== null ? 'chosen' : suggestion?.basis,
    };
    if (onSetCompareSession) onSetCompareSession(session);
    else onSetCompareOverlay(raw);
    // Counted in the chosen direction (older → newer), like the result card.
    const added = currentIsNewer ? raw.onlyInA.length : raw.onlyInB.length;
    const removed = currentIsNewer ? raw.onlyInB.length : raw.onlyInA.length;
    const outcome = raw.moveMatchingIncomplete
      ? 'Move matching incomplete. Run Compare again with fewer objects.'
      : `${removed} removed, ${added} added, ${raw.moved?.length ?? 0} moved, ${raw.changed?.length ?? 0} changed, ${raw.unchanged.length} unchanged.`;
    if (unitsDiffer) onLog([`DWGCOMPARE: "${target.name}" is drawn in ${target.settings.units}: compared at real size in ${doc.settings.units}.`]);
    onLog([`DWGCOMPARE: "${doc.name}" (${currentIsNewer ? 'newer' : 'older'}) compared with "${target.name}" (${currentIsNewer ? 'older' : 'newer'}): ${outcome}`]);
    // §7.3 visible outcome: close the dialog and zoom to the changes; the small result panel stays open.
    // With the result panel, the panel itself zooms (it knows its own size and keeps the changes beside it).
    if (!onSetCompareSession) {
      const win = compareChangeWindow(raw, doc, compared);
      if (win && onZoomWindow) onZoomWindow(win[0], win[1]);
    }
    onClose();
  };
  // The drawing opened with "Open drawing to compare →" becomes the drawing to compare with, and when the order is
  // known the result is shown right away; otherwise the dialog asks which one is newer first.
  const [autoRunId, setAutoRunId] = useState<string | null>(null);
  useEffect(() => {
    if (!compareOpened) return;
    const index = otherTabIds?.indexOf(compareOpened.tabId) ?? -1;
    if (index < 0) return;
    setSelection({ index, id: compareOpened.tabId });
    setNewerChoice(null);
    setAutoRunId(compareOpened.tabId);
    onLog([`DWGCOMPARE: Opened "${otherDocs[index]?.name ?? ''}" to compare with "${doc.name}".`]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [compareOpened?.n]);
  useEffect(() => {
    if (!autoRunId || selection.id !== autoRunId || !target) return;
    setAutoRunId(null);
    if (known) run();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoRunId, selection.id, target, known]);
  const openToCompare = () => {
    if (!onRunHostAction) return;
    // Compare stays open; a cancelled file picker leaves everything as it was.
    onRunHostAction('open-compare');
  };

  const side = (label: string, date: ReturnType<typeof compareSideDate>, d: CadDocument, older: boolean, testId: string) => (
    <div className="compare-flow-side" data-testid={testId}>
      <span className={older ? 'compare-flow-tag' : 'compare-flow-tag accent'}>{older ? tr("Older (Base)") : tr("Newer (Target)")}</span>
      <strong>{label}</strong>
      <span className="compare-flow-count">{formatCompareSideDate(date, tr, lang)} · {countLabel(d)}</span>
    </div>
  );

  return (
    <>
      <div className="modal-header">
        <h3>{tr("DWG Compare (DWGCOMPARE)")}</h3>
        <button type="button" onClick={onClose} aria-label={tr("Close dialog")} title={tr("Close (Esc)")}>✕</button>
      </div>
      <div className="modal-body">
        {otherDocs.length === 0 ? (
          <>
            <p className="prop-hint">{tr("Compare needs two drawings. Open the other revision (.dwg, .dxf or .f2d) in a second tab, then run DWG Compare again.")}</p>
            {onRunHostAction && (
              <button type="button" className="btn-primary" data-testid="compare-open-first-btn" onClick={openToCompare}>
                {tr("Open drawing to compare →")}
              </button>
            )}
          </>
        ) : (
          <>
            <div className="compare-legend-row" aria-label={tr("Change color legend")}>
              <span className="compare-legend-chip removed">{tr("− Red = removed")}</span>
              <span className="compare-legend-chip added">{tr("+ Green = added")}</span>
              <span className="compare-legend-chip moved">{tr("→ Blue = moved")}</span>
              <span className="compare-legend-chip changed">{tr("Δ Orange = changed")}</span>
            </div>
            <label>
              <span>{tr("Compare this drawing (")}<strong>{currentLabel}</strong>{tr(") with:")}</span>
              <select data-testid="compare-target-select" value={String(targetIdx)} onChange={(e) => {
                const index = Number(e.target.value);
                setSelection({ index, id: otherTabIds?.[index] });
                setNewerChoice(null);
              }}>
                {targetIdx < 0 && <option value="-1" disabled>{tr("Select the drawing to compare")}</option>}
                {otherDocs.map((d, i) => (
                  <option key={i} value={String(i)}>{tabLabel(d.name, i)} ({countLabel(d)})</option>
                ))}
              </select>
            </label>
            {target && known && (
              <div className="compare-flow-card" data-testid="compare-flow-card">
                {currentIsNewer
                  ? side(targetLabel, targetDate, target, true, 'compare-flow-older')
                  : side(currentLabel, currentDate, doc, true, 'compare-flow-older')}
                <button
                  type="button"
                  className="mini-btn compare-swap-btn"
                  data-testid="compare-swap-btn"
                  title={tr("Swap which drawing is older vs newer")}
                  onClick={() => setNewerChoice(!currentIsNewer)}
                >
                  {tr("⇄ Swap")}
                </button>
                {currentIsNewer
                  ? side(currentLabel, currentDate, doc, false, 'compare-flow-newer')
                  : side(targetLabel, targetDate, target, false, 'compare-flow-newer')}
              </div>
            )}
            {target && known && basis && <p className="prop-hint" data-testid="compare-order-basis">{basis}</p>}
            {unitsDiffer && target && (
              <p className="prop-hint" data-testid="compare-units-note">
                {trFmt('"{v0}" is drawn in {v1}. It is compared at its real size in {v2}, the unit of this drawing.',
                  { v0: targetLabel, v1: target.settings.units, v2: doc.settings.units }, lang)}
              </p>
            )}
            {target && !known && (
              <div className="warning-box" role="status" data-testid="compare-order-question">
                <strong>{tr("Which drawing is newer?")}</strong>{' '}
                {suggestion?.conflict
                  ? tr("The revision in the drawings and the revision in the file names point in opposite directions.")
                  : tr("Neither a revision nor a date tells the two drawings apart.")}
                <br />
                {currentLabel}: {formatCompareSideDate(currentDate, tr, lang)} · {targetLabel}: {formatCompareSideDate(targetDate, tr, lang)}
              </div>
            )}
            <div className="scope-row" role="radiogroup" aria-label={tr("Which drawing is older")}>
              <span>{tr("This drawing is the")}</span>
              <label>
                <input type="radio" name="compare-direction" data-testid="compare-current-older" checked={currentIsNewer === false} onChange={() => setNewerChoice(false)} /> {tr("older revision")}
              </label>
              <label>
                <input type="radio" name="compare-direction" data-testid="compare-current-newer" checked={currentIsNewer === true} onChange={() => setNewerChoice(true)} /> {tr("newer revision")}
              </label>
            </div>
            <label className="checkbox-row">
              <input type="checkbox" checked={skipHidden} onChange={(e) => setSkipHidden(e.target.checked)} />
              {tr("Ignore objects on hidden (off/frozen) layers")}
            </label>
          </>
        )}
      </div>
      <div className="modal-footer">
        <button type="button" className="btn-secondary" onClick={onClose}>{tr("Cancel")}</button>
        {/* §7.1: always a way forward, also while Compare waits for the direction (e.g. a blank drawing and one other). */}
        {otherDocs.length > 0 && onRunHostAction && (
          <button type="button" className="btn-secondary" data-testid="compare-open-other-btn" onClick={openToCompare}>
            {tr("Open drawing to compare →")}
          </button>
        )}
        {otherDocs.length > 0 && (
          <button type="button" className="btn-primary" data-testid="compare-run-btn" disabled={!target || !known}
            title={target && !known ? tr("Choose first whether this drawing is the older or the newer revision.") : undefined} onClick={run}>{tr("Compare")}</button>
        )}
      </div>
    </>
  );
};

// =============================================================================================
// COUNT
// =============================================================================================

/** Empty drawing: explain why nothing can be listed and offer a 1-click way forward (AGENTS.md §7.1 / §7.3). */
const EmptyDrawingNote: React.FC<{ doc: CadDocument }> = ({ doc }) =>
  {
  const { tr } = useUiI18n();
  return (doc.entities.length === 0 ? (
    <p className="warning-box" role="status" data-testid="empty-drawing-note">
      {tr("This drawing is empty — there is nothing to count or list yet. Open a drawing, or draw / insert blocks first.")}
    </p>
  ) : null);
};

const OpenDrawingButton: React.FC<{ doc: CadDocument; onClose: () => void; onRunHostAction?: (action: string) => void }> = ({ doc, onClose, onRunHostAction }) =>
  {
  const { tr } = useUiI18n();
  return (doc.entities.length === 0 && onRunHostAction ? (
    <button type="button" className="btn-secondary" data-testid="open-drawing-btn" onClick={() => { onClose(); onRunHostAction('open'); }}>
      {tr("Open a drawing →")}
    </button>
  ) : null);
};

export const CountDialog: React.FC<StandaloneCompareToolProps> = ({
  doc, selectedIds, modeless, onClose, onLog, onSelectIds, onStartPlaceTable, onCommitDoc, onZoomWindow, onStartDialogPick, onRunHostAction, onUxOverlayChange,
}) => {
  const { tr: __tr, lang: uiLang } = useUiI18n();
  const hasSelection = selectedIds.size > 0;
  const [useSelection, setUseSelection] = useState(hasSelection);
  const internalSelectRef = useRef(false);
  // Objects picked on the canvas arrive with (or just after) the dialog: follow a new external selection,
  // but never collapse the whole-drawing table when the user clicks a row's Select button inside the modeless panel!
  useEffect(() => {
    if (internalSelectRef.current) {
      internalSelectRef.current = false;
      return;
    }
    if (selectedIds.size > 0 && !modeless) setUseSelection(true);
  }, [selectedIds, modeless]);
  useEffect(() => () => onUxOverlayChange?.(null), [onUxOverlayChange]);
  const scopeIds = useSelection && hasSelection ? selectedIds : undefined;
  const report = useMemo(() => countDrawingObjects(doc, { ids: scopeIds }), [doc, scopeIds]);
  const extraIds = report.duplicates.flatMap((d) => d.extraIds);
  const nestedTotal = report.items.reduce((n, it) => n + (it.nestedCount ?? 0), 0);

  const selectFromPanel = (ids: string[], logLine: string, zoom = false) => {
    internalSelectRef.current = true;
    onSelectIds(new Set(ids));
    onUxOverlayChange?.(ids.length > 0 ? { highlightIds: new Set(ids) } : null);
    if (zoom) {
      const win = boundsOfEntities(doc, ids);
      if (win && onZoomWindow) onZoomWindow(win[0], win[1]);
    }
    onLog([logLine]);
    if (!modeless) onClose();
  };

  const placeTable = () => {
    const tbl = createCountTableEntity(doc, { x: 0, y: 0 }, { ids: scopeIds });
    if (onStartPlaceTable) {
      onStartPlaceTable(tbl, 'Count table');
    } else {
      const place = { x: Math.round(doc.camera.x), y: Math.round(doc.camera.y) };
      onCommitDoc((d) => ({ ...d, entities: [...d.entities, { ...tbl, position: place }] }), true);
      onLog([`COUNT: Inserted count table at (${place.x}, ${place.y}).`]);
    }
    onClose();
  };

  return (
    <>
      {!modeless && (
        <div className="modal-header">
          <h3>{__tr("Count Objects & Blocks (COUNT)")}</h3>
          <button type="button" onClick={onClose} aria-label={__tr("Close dialog")} title={__tr("Close (Esc)")}>✕</button>
        </div>
      )}
      <div className={modeless ? 'tool-dock-inner' : 'modal-body'}>
        <EmptyDrawingNote doc={doc} />
        <div className="scope-row" role="radiogroup" aria-label={__tr("What to count")}>
          <label><input type="radio" name="count-scope" checked={!useSelection || !hasSelection} onChange={() => setUseSelection(false)} /> {__tr("Whole drawing")}</label>
          <label title={hasSelection ? undefined : 'Select objects first, or use "Pick objects on canvas"'}>
            <input type="radio" name="count-scope" disabled={!hasSelection} checked={useSelection && hasSelection} onChange={() => setUseSelection(true)} /> {__tr("Selected objects (")}{selectedIds.size})
          </label>
          {onStartDialogPick && (
            <button type="button" className="mini-btn" onClick={() => { onClose(); onStartDialogPick('count'); }}>{__tr("Pick objects on canvas →")}</button>
          )}
        </div>
        <p className="prop-hint">{__tr("Visible objects counted:")} <strong data-testid="count-total">{report.totalObjects}</strong> (objects on hidden layers are not counted).</p>
        {nestedTotal > 0 && (
          <p className="prop-hint" data-testid="count-nested-note">
            {nestedTotal === 1
              ? trFmt('Qty also counts {count} block inside other blocks.', { count: nestedTotal }, uiLang)
              : trFmt('Qty also counts {count} blocks inside other blocks.', { count: nestedTotal }, uiLang)}
          </p>
        )}
        {report.rings.length > 0 && (
          <div className="warning-box" role="status" data-testid="count-ring-warning">
            {report.rings.map((name) => (
              <div key={name}>{trFmt('⚠ Block {name} contains itself through other blocks. Each copy is counted once; the loop is not followed.', { name }, uiLang)}</div>
            ))}
          </div>
        )}
        {report.duplicates.length > 0 && (
          <div className="warning-box" role="alert">
            {report.duplicates.map((d) => (
              <div key={d.keepId}>⚠ {d.extraIds.length + 1} {__tr("× block")} <strong>{d.blockName}</strong> {__tr("lie exactly on top of each other at (")}{Math.round(d.position.x)}, {Math.round(d.position.y)}{__tr(") — probably an accidental copy.")}</div>
            ))}
            <div className="mini-row">
              <button
                type="button"
                className="mini-btn accent"
                data-testid="count-select-duplicates"
                onClick={() =>
                  selectFromPanel(
                    extraIds,
                    `COUNT: Selected ${extraIds.length} extra stacked copy/copies — press Delete to remove them.`,
                    true,
                  )
                }
              >
                {__tr("Select the extra copies (")}{extraIds.length})
              </button>
            </div>
          </div>
        )}
        <div style={{ maxHeight: modeless ? 320 : 240, overflowY: 'auto' }}>
          <table className="help-table">
            <thead><tr><th>{__tr("Item")}</th><th>{__tr("Kind")}</th><th>{__tr("Qty")}</th><th /></tr></thead>
            <tbody>
              {report.items.map((it) => {
                const nested = it.nestedCount ?? 0;
                const loose = it.looseCount ?? it.count;
                const hosts = (it.hostNames ?? []).join(', ');
                // Copies inside other blocks cannot be selected on their own: select the blocks that hold them.
                const ids = nested > 0 ? [...new Set([...it.entityIds, ...(it.hostIds ?? [])])] : it.entityIds;
                return (
                <tr key={`${it.kind}:${it.key}`} data-testid={`count-row-${it.key}`}>
                  <td><strong>{it.kind === 'block' ? it.key : it.label}</strong>{it.warning ? <span className="warn-chip" title={it.warning}> ⚠</span> : null}</td>
                  <td>{it.kind === 'block' ? 'Block' : 'Object'}</td>
                  <td>
                    <strong>{it.count}</strong>
                    {nested > 0 && (
                      <div className="prop-hint" data-testid="count-split">
                        {trFmt('({loose} in the drawing, {nested} inside other blocks)', { loose, nested }, uiLang)}
                      </div>
                    )}
                  </td>
                  <td>
                    <button
                      type="button"
                      className="mini-btn"
                      title={nested > 0 ? trFmt('Selects the {loose} in the drawing and the blocks that hold the other {nested}: {hosts}', { loose, nested, hosts }, uiLang) : undefined}
                      onClick={() =>
                        selectFromPanel(
                          ids,
                          nested > 0
                            ? historyLine('COUNT: Selected {loose} × block {name} and the blocks that hold the other {nested}: {hosts}.', { loose, name: it.key, nested, hosts })
                            : `COUNT: Selected ${it.count} × ${it.kind === 'block' ? `block ${it.key}` : it.label}.`,
                          Boolean(modeless) || (nested > 0 && loose === 0),
                        )
                      }
                    >
                      {__tr("Select")}
                    </button>
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
      <div className={modeless ? 'tool-dock-footer-row' : 'modal-footer'} style={modeless ? { marginTop: 10 } : undefined}>
        <button type="button" className="btn-secondary" onClick={onClose}>{__tr("Close")}</button>
        <OpenDrawingButton doc={doc} onClose={onClose} onRunHostAction={onRunHostAction} />
        <button type="button" className="btn-primary" data-testid="count-place-table" disabled={report.items.length === 0} onClick={placeTable}>
          {__tr("Place Count Table on Canvas →")}
        </button>
      </div>
    </>
  );
};

// =============================================================================================
// BOM / parts list (DATAEXTRACTION)
// =============================================================================================

export const BomDialog: React.FC<CompareDataDialogProps> = ({
  doc, selectedIds, onClose, onLog, onDownloadBlob, onStartPlaceTable, onCommitDoc, onStartDialogPick, onRunHostAction, onSelectIds, onZoomWindow, onUxOverlayChange,
}) => {
  const { tr: __tr, lang: uiLang } = useUiI18n();
  const hasSelection = selectedIds.size > 0;
  useEffect(() => () => onUxOverlayChange?.(null), [onUxOverlayChange]);
  const [useSelection, setUseSelection] = useState(hasSelection);
  // Objects picked on the canvas arrive with (or just after) the dialog: follow a new selection.
  useEffect(() => { if (selectedIds.size > 0) setUseSelection(true); }, [selectedIds]);
  const [groupBy, setGroupBy] = useState<BomGroupBy>('blockAndAttributes');
  const [includeHidden, setIncludeHidden] = useState(false);
  // A parts list normally counts every copy, also the ones inside other blocks (each copy once, in its own row).
  const [countNested, setCountNested] = useState(true);
  const [blocksOnlyChoice, setBlocksOnlyChoice] = useState<boolean | null>(null);
  const [blockFilter, setBlockFilter] = useState<Set<string> | null>(null);
  const defaultSep = useDefaultSeparator();
  const [separator, setSeparator] = useState<',' | ';'>(defaultSep);
  const scopeIds = useSelection && hasSelection ? selectedIds : undefined;
  // Another scope has other block types: a filter from the old scope could hide everything with no way back.
  useEffect(() => setBlockFilter(null), [scopeIds]);
  const bom = useMemo(
    () => buildBom(doc, {
      ids: scopeIds,
      includeHidden,
      groupBy,
      nested: countNested,
      lang: uiLang,
      ...(blocksOnlyChoice !== null ? { blocksOnly: blocksOnlyChoice } : {}),
      ...(blockFilter ? { blockNames: blockFilter } : {}),
    }),
    [doc, scopeIds, includeHidden, groupBy, countNested, uiLang, blocksOnlyChoice, blockFilter],
  );
  const [tableHeight, setTableHeight] = useState(String(doc.settings.textHeight));
  const blocksOnly = blocksOnlyChoice ?? bom.hasBlocks;
  const [columnKeys, setColumnKeys] = useState<string[] | null>(null);
  // Re-seed the chosen columns whenever the available columns change (new scope / attributes).
  const columnSig = bom.columns.map((c) => c.key).join('|');
  useEffect(() => { setColumnKeys(null); }, [columnSig]);
  const chosen = columnKeys ?? bom.defaultColumnKeys;
  const chosenCols = bom.columns.filter((c) => chosen.includes(c.key));

  const toggleColumn = (key: string) => {
    const set = new Set(chosen);
    if (set.has(key)) set.delete(key);
    else set.add(key);
    setColumnKeys(bom.columns.map((c) => c.key).filter((k) => set.has(k)));
  };
  const skippedParts = [
    bom.skipped.hidden > 0 ? `${bom.skipped.hidden} on hidden layers` : '',
    bom.skipped.empty > 0 ? `${bom.skipped.empty} empty/zero-length` : '',
    bom.skipped.notBlock > 0 ? `${bom.skipped.notBlock} non-block objects` : '',
    bom.skipped.otherBlock > 0 ? `${bom.skipped.otherBlock} other blocks` : '',
  ].filter(Boolean);
  const totalQty = bom.rows.reduce((n, r) => n + Number(r.values.qty || 0), 0);
  const columnLabel = (label: string) => label;
  const fileBase = doc.name.replace(/[\\/:*?"<>|]+/g, '_');

  return (
    <>
      <div className="modal-header">
        <h3>{__tr("Parts List / BOM (DATAEXTRACTION)")}</h3>
        <button type="button" onClick={onClose} aria-label={__tr("Close dialog")} title={__tr("Close (Esc)")}>✕</button>
      </div>
      <div className="modal-body bom-body">
        <EmptyDrawingNote doc={doc} />
        <div className="scope-row" role="radiogroup" aria-label={__tr("Objects to list")}>
          <label><input type="radio" name="bom-scope" checked={!useSelection || !hasSelection} onChange={() => setUseSelection(false)} /> {__tr("Whole drawing")}</label>
          <label title={hasSelection ? undefined : 'Select objects first, or use "Pick objects on canvas"'}>
            <input type="radio" name="bom-scope" data-testid="bom-scope-selection" disabled={!hasSelection} checked={useSelection && hasSelection} onChange={() => setUseSelection(true)} /> {__tr("Selected objects (")}{selectedIds.size})
          </label>
          {onStartDialogPick && (
            <button type="button" className="mini-btn" data-testid="bom-pick-btn" onClick={() => { onClose(); onStartDialogPick('extract'); }}>{__tr("Pick objects on canvas →")}</button>
          )}
        </div>
        <div className="bom-options">
          <label>
            {__tr("Rows:")}
            <select value={groupBy} onChange={(e) => setGroupBy(e.target.value as BomGroupBy)}>
              <option value="blockAndAttributes">{__tr("One row per block + attribute values (with Qty)")}</option>
              <option value="block">{__tr("Group by variant (with Qty)")}</option>
              <option value="none">{__tr("One row per object")}</option>
            </select>
          </label>
          {bom.hasBlocks && (
            <label className="checkbox-row">
              <input type="checkbox" checked={blocksOnly} onChange={(e) => setBlocksOnlyChoice(e.target.checked)} /> {__tr("Blocks only (skip lines, walls, text…)")}
            </label>
          )}
          {bom.hasBlocks && (
            <label className="checkbox-row">
              <input type="checkbox" data-testid="bom-count-nested" checked={countNested} onChange={(e) => setCountNested(e.target.checked)} /> {__tr("Count blocks inside other blocks")}
            </label>
          )}
          <label className="checkbox-row">
            <input type="checkbox" checked={includeHidden} onChange={(e) => setIncludeHidden(e.target.checked)} /> {__tr("Include objects on hidden layers")}
          </label>
        </div>
        {groupBy === 'block' && bom.hasBlocks && <p className="prop-hint">{__tr("Within each block name, a field with a different non-empty value on every copy is listed together. Other differences create separate rows. The placed table follows block edits.")}</p>}
        {bom.hasBlocks && countNested && bom.nestedQty > 0 && (
          <p className="prop-hint" data-testid="bom-nested-note">
            {__tr("A block that holds other blocks has its own row, and each block inside it is counted once in its own row (column “Inside other blocks”). Nothing is counted twice.")}
          </p>
        )}
        {bom.blockNames.length > 1 && (
          <fieldset className="bom-fieldset">
            <legend>{__tr("Block types")}</legend>
            {bom.blockNames.map((n) => (
              <label key={n} className="chip-check">
                <input
                  type="checkbox"
                  checked={!blockFilter || blockFilter.has(n)}
                  onChange={(e) => {
                    const next = new Set(blockFilter ?? bom.blockNames);
                    if (e.target.checked) next.add(n);
                    else next.delete(n);
                    setBlockFilter(next.size === bom.blockNames.length ? null : next);
                  }}
                />
                {n}
              </label>
            ))}
          </fieldset>
        )}
        <fieldset className="bom-fieldset">
          <legend>{__tr("Columns")}</legend>
          {bom.columns.map((c) => (
            <label key={c.key} className="chip-check">
              <input type="checkbox" checked={chosen.includes(c.key)} onChange={() => toggleColumn(c.key)} />
              {c.kind === 'attribute' ? <em>{c.label}</em> : columnLabel(c.label)}
            </label>
          ))}
        </fieldset>
        <p className="prop-hint" data-testid="bom-summary">
          <strong>{bom.rows.length}</strong> {bom.rows.length === 1 ? 'row' : 'rows'}, <strong>{totalQty}</strong> {totalQty === 1 ? 'object' : 'objects'} {__tr("in total.")}
          {skippedParts.length > 0 && <> {__tr("Not listed:")} {skippedParts.join(', ')}.</>}
        </p>
        {bom.stackedCopyIds.length > 0 && (
          <div className="warning-box" role="alert" data-testid="bom-stacked-warning">
            {__tr("⚠ Qty includes")} {bom.stackedCopyIds.length} {bom.stackedCopyIds.length === 1 ? 'extra copy' : 'extra copies'} {__tr("stacked on identical blocks.")}
            <div className="mini-row">
              <button
                type="button"
                className="mini-btn accent"
                onClick={() => {
                  onSelectIds(new Set(bom.stackedCopyIds));
                  const win = boundsOfEntities(doc, bom.stackedCopyIds);
                  if (win && onZoomWindow) onZoomWindow(win[0], win[1]);
                  onLog([`DATAEXTRACTION: Selected ${bom.stackedCopyIds.length} stacked copy/copies — press Delete to remove them, then open the parts list again.`]);
                  onClose();
                }}
              >
                {__tr("Select the extra copies (")}{bom.stackedCopyIds.length})
              </button>
            </div>
          </div>
        )}
        {!bom.source && bom.rows.length > BOM_TABLE_MAX_ROWS && (
          <p className="warning-box" role="status">
            {__tr("The table placed on the drawing holds the first")} {BOM_TABLE_MAX_ROWS} {__tr("of")} {bom.rows.length} {__tr("rows. Download CSV for the complete list.")}
          </p>
        )}
        {bom.rows.length > 100 && <p className="prop-hint">{__tr("The preview below shows the first 100 rows.")}</p>}
        <div style={{ maxHeight: 220, overflowY: 'auto' }}>
          <table className="help-table" data-testid="bom-table">
            <thead><tr>{chosenCols.map((c) => <th key={c.key}>{c.kind === 'attribute' ? c.label : columnLabel(c.label)}</th>)}</tr></thead>
            <tbody>
              {bom.rows.slice(0, 100).map((r) => {
                const clickable = r.entityIds.length > 0;
                const zoomToRow = () => {
                  if (!clickable) return;
                  onSelectIds(new Set(r.entityIds));
                  onUxOverlayChange?.({ highlightIds: new Set(r.entityIds) });
                  const win = boundsOfEntities(doc, r.entityIds);
                  if (win && onZoomWindow) onZoomWindow(win[0], win[1]);
                };
                return (
                <tr
                  key={String(r.values.item)}
                  tabIndex={clickable ? 0 : undefined}
                  role={clickable ? 'button' : undefined}
                  style={{ cursor: clickable ? 'pointer' : undefined }}
                  title={clickable ? __tr('Hover to highlight on canvas · Click to zoom') : undefined}
                  onMouseEnter={() => {
                    if (clickable) onUxOverlayChange?.({ highlightIds: new Set(r.entityIds) });
                  }}
                  onMouseLeave={() => onUxOverlayChange?.(null)}
                  onFocus={() => {
                    if (clickable) onUxOverlayChange?.({ highlightIds: new Set(r.entityIds) });
                  }}
                  onBlur={() => onUxOverlayChange?.(null)}
                  onClick={zoomToRow}
                  onKeyDown={clickable ? (e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      zoomToRow();
                    }
                  } : undefined}
                >
                  {chosenCols.map((c) => <td key={c.key} style={bom.source ? { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } : undefined}>{String(r.values[c.key] ?? '')}</td>)}
                </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
      <div className="modal-footer bom-footer">
        <label>{__tr("Text height")} ({doc.settings.units}){' '}
          <NumberInput step="any" min="0" style={{ width: 82 }} value={tableHeight}
            onChange={(e) => setTableHeight(e.currentTarget.value)} onDraftChange={(t) => t.trim() === '' && setTableHeight('')} />
        </label>
        <label className="inline-label" title={__tr("Danish/European Excel uses ; between columns")}>
          {__tr("CSV separator")}
          <select value={separator} onChange={(e) => setSeparator(e.target.value as ',' | ';')}>
            <option value=";">{__tr("; (Excel, comma decimals)")}</option>
            <option value=",">{__tr(", (standard)")}</option>
          </select>
        </label>
        <OpenDrawingButton doc={doc} onClose={onClose} onRunHostAction={onRunHostAction} />
        <button
          type="button"
          className="btn-secondary"
          disabled={bom.rows.length === 0 || chosenCols.length === 0}
          onClick={() => {
            const csv = bomToCsv(bom, chosen, separator);
            onDownloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `${fileBase}_parts_list.csv`);
            onLog([`DATAEXTRACTION: Saved parts list with ${bom.rows.length} row(s) to "${fileBase}_parts_list.csv".`]);
          }}
        >
          {__tr("Download CSV")}
        </button>
        <button
          type="button"
          className="btn-primary"
          data-testid="bom-place-table"
          disabled={bom.rows.length === 0 || chosenCols.length === 0 || !(Number(tableHeight) > 0 && Number(tableHeight) <= 1e9)}
          onClick={() => {
            const tbl = bomToTable(bom, chosen, { ...doc, settings: { ...doc.settings, textHeight: Number(tableHeight) } }, { x: 0, y: 0 });
            if (!bom.source && bom.rows.length > BOM_TABLE_MAX_ROWS) {
              onLog([`DATAEXTRACTION: The table holds the first ${BOM_TABLE_MAX_ROWS} of ${bom.rows.length} rows — the CSV has all of them.`]);
            }
            if (onStartPlaceTable) onStartPlaceTable(tbl, 'Parts list table');
            else {
              const place = { x: Math.round(doc.camera.x), y: Math.round(doc.camera.y) };
              onCommitDoc((d) => ({ ...d, entities: [...d.entities, { ...tbl, position: place }] }), true);
              onLog([`DATAEXTRACTION: Inserted parts list table at (${place.x}, ${place.y}).`]);
            }
            onClose();
          }}
        >
          {__tr("Place Table on Canvas →")}
        </button>
      </div>
    </>
  );
};

// =============================================================================================
// Review Trace
// =============================================================================================

export function ShareReviewDialog({ doc, onClose, onSave }: {
  doc: CadDocument;
  onClose: () => void;
  onSave: (selected: ReadonlySet<CadEntity>) => void;
}) {
  const { tr, lang } = useUiI18n();
  const [selected, setSelected] = useState<Set<CadEntity>>(() => new Set());
  const traces = (doc.traces ?? []).filter(layer => layer.entities.length > 0);
  const comments = traces.flatMap(layer => layer.entities);
  const count = comments.filter(e => selected.has(e)).length;
  return <>
    <div className="modal-header">
      <h3 id="share-review-title">{tr('Share for Review')}</h3>
      <button type="button" onClick={onClose} aria-label={tr('Close dialog')}>✕</button>
    </div>
    <div className="modal-body share-comments" data-testid="share-comments">
      <p>{tr('Only tick the comments you want to share. Leave all unchecked to share just the drawing.')}</p>
      <label className="check-row">
        <input type="checkbox" checked={count === comments.length}
          ref={box => { if (box) box.indeterminate = count > 0 && count < comments.length; }}
          onChange={event => setSelected(new Set(event.target.checked ? comments : []))} />
        {tr('Select all')}
      </label>
      {traces.map(layer => (
        <fieldset key={layer.id}>
          <legend><strong>{layer.name}</strong>{layer.author && layer.author !== 'Reviewer' && ' · ' + layer.author}</legend>
          {layer.entities.map((entity, index) => (
            <label key={index} className="check-row">
              <input type="checkbox" checked={selected.has(entity)} onChange={event => {
                const next = new Set(selected);
                if (event.target.checked) next.add(entity);
                else next.delete(entity);
                setSelected(next);
              }} />
              <span>{index + 1}. {entity.type === 'text' || entity.type === 'mtext' ? entity.text : tr('Drawing')}</span>
            </label>
          ))}
        </fieldset>
      ))}
    </div>
    <div className="modal-footer">
      <strong aria-live="polite">{trFmt('Comments to share: {count} of {total}', { count, total: comments.length }, lang)}</strong>
      <button type="button" className="btn-secondary" onClick={onClose}>{tr('Cancel')}</button>
      <button type="button" className="btn-primary" data-testid="share-save" onClick={() => { onClose(); onSave(selected); }}>{tr('Save')}</button>
    </div>
  </>;
}

function nextTraceName(traces: readonly TraceOverlay[], lang: AppLanguage): string {
  const used = new Set(traces.map((t) => t.name));
  let n = traces.length + 1;
  const candidate = () => trFmt('Review {n}', { n }, lang);
  while (used.has(candidate())) n++;
  return candidate();
}

export const TraceDialog: React.FC<{
  doc: CadDocument;
  modeless?: boolean;
  onClose: () => void;
  onCommitDoc: (patch: (d: CadDocument) => CadDocument, pushUndo?: boolean) => void;
  onLog: (lines: string[]) => void;
}> = ({ doc, modeless, onClose, onCommitDoc, onLog }) => {
  const { tr: __tr, lang } = useUiI18n();
  const traces = doc.traces ?? [];
  const [name, setName] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const suggested = nextTraceName(traces, lang);
  return (
    <>
      {!modeless && (
        <div className="modal-header">
          <h3>{__tr("Review Trace — comment layer (TRACE)")}</h3>
          <button type="button" onClick={onClose} aria-label={__tr("Close dialog")} title={__tr("Close (Esc)")}>✕</button>
        </div>
      )}
      <div className={modeless ? 'tool-dock-inner' : 'modal-body'}>
        <p className="prop-hint">
          {__tr("A review trace is a comment layer on top of the drawing. While it is active, everything you draw (lines, clouds, text) goes into the comment layer in red, and the drawing itself is never changed. Click")}
          <strong> {__tr("Exit Trace")}</strong> {__tr("in the blue bar when you are done.")}
        </p>
        <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
          <input
            type="text"
            style={{ flex: 1, minWidth: 0 }}
            value={name}
            placeholder={`${__tr("Name")} · ${suggested}`}
            aria-label={__tr("Name of the new review trace")}
            onChange={(e) => setName(e.target.value)}
          />
          <button
            type="button"
            className="btn-primary"
            data-testid="trace-new-btn"
            onClick={() => {
              // Strictly non-destructive: NEVER remove or move base-drawing entities into a Trace!
              const tr: TraceOverlay = {
                id: createId('trace'),
                name: name.trim() || suggested,
                author: 'Reviewer',
                createdAt: new Date().toISOString(),
                visible: true,
                entities: [],
              };
              onCommitDoc((d) => ({ ...d, traces: [...(d.traces ?? []), tr], activeTraceId: tr.id }), true);
              onLog([historyLine('TRACE: Drawing on "{name}".', { name: tr.name })]);
              onClose();
            }}
          >
            {__tr("+ New & Start Drawing")}
          </button>
        </div>
        {traces.length === 0 ? (
          <p className="prop-hint">{__tr("No review traces yet.")}</p>
        ) : (
          traces.map((tr) => {
            const isActive = doc.activeTraceId === tr.id;
            return (
              <div key={tr.id} className="layer-card trace-layer-row">
                <span className="trace-layer-name">
                  <strong>{tr.name}</strong> · {trFmt('Comments: {count}', { count: tr.entities.length }, lang)}
                  {tr.author && tr.author !== 'Reviewer' && ' · ' + tr.author}
                  {isActive && ' · ' + __tr('Drawing now')}
                </span>
                <div className="trace-layer-actions">
                  <button
                    type="button"
                    className={`mini-btn ${isActive ? 'accent' : ''}`}
                    title={isActive ? __tr('Exit Trace') : __tr('Draw On')}
                    onClick={() => {
                      // Drawing on a layer you cannot see makes no sense: Draw On also shows the layer.
                      onCommitDoc((d) => ({
                        ...d,
                        activeTraceId: isActive ? null : tr.id,
                        traces: isActive ? d.traces : (d.traces ?? []).map((t) => (t.id === tr.id ? { ...t, visible: true } : t)),
                      }), false);
                      if (!isActive) onClose();
                    }}
                  >
                    {isActive ? __tr('Exit Trace') : __tr('Draw On')}
                  </button>
                  <button
                    type="button"
                    className={`mini-btn ${tr.visible ? 'accent' : ''}`}
                    aria-pressed={tr.visible}
                    title={tr.visible ? __tr('Hide') : __tr('Show')}
                    onClick={() => onCommitDoc((d) => ({
                      ...d,
                      // Hiding the layer you draw on also stops drawing on it.
                      activeTraceId: tr.visible && d.activeTraceId === tr.id ? null : d.activeTraceId,
                      traces: (d.traces ?? []).map((t) => (t.id === tr.id ? { ...t, visible: !t.visible } : t)),
                    }), false)}
                  >
                    {tr.visible ? __tr('Shown') : __tr('Hidden')}
                  </button>
                  <button
                    type="button"
                    className={confirmDeleteId === tr.id ? 'mini-btn trace-delete-confirm' : 'mini-btn'}
                    aria-label={confirmDeleteId === tr.id ? undefined : trFmt('Delete review trace {name}', { name: tr.name }, lang)}
                    title={__tr("Delete this comment layer (Ctrl+Z to undo)")}
                    onClick={() => {
                      if (tr.entities.length > 0 && confirmDeleteId !== tr.id) { setConfirmDeleteId(tr.id); return; }
                      setConfirmDeleteId(null);
                      onCommitDoc((d) => ({
                        ...d,
                        activeTraceId: d.activeTraceId === tr.id ? null : d.activeTraceId,
                        traces: (d.traces ?? []).filter((t) => t.id !== tr.id),
                      }), true);
                      onLog([historyLine('TRACE: Deleted "{name}". Ctrl+Z restores it.', { name: tr.name })]);
                    }}
                  >
                    {confirmDeleteId === tr.id
                      ? tr.entities.length === 1 ? __tr('Delete 1 comment?') : trFmt('Delete {count} comments?', { count: tr.entities.length }, lang)
                      : '×'}
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>
      {!modeless && (
        <div className="modal-footer">
          <button type="button" className="btn-secondary" onClick={onClose}>{__tr("Close")}</button>
        </div>
      )}
    </>
  );
};

// =============================================================================================
// Pre-export check (PREEXPORTAUDIT)
// =============================================================================================

export const PreflightDialog: React.FC<StandaloneCompareToolProps> = ({
  doc, modeless, initialTab, onClose, onCommitDoc, onLog, onSelectIds, onZoomWindow, onUxOverlayChange, onPublishOutcome, onRunHostAction, uiLang,
}) => {
  const { tr } = useUiI18n();
  const [cleaning, setCleaning] = useState(false);
  const [join, setJoin] = useState(false);
  const cancelPreview = () => { setCleaning(false); setJoin(false); };
  useEffect(() => {
    if (!cleaning) return;
    const escape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return;
      if (document.querySelector('[aria-modal="true"]') && modeless) return;
      e.preventDefault();
      e.stopPropagation();
      cancelPreview();
    };
    window.addEventListener('keydown', escape, true);
    return () => window.removeEventListener('keydown', escape, true);
  }, [cleaning, modeless]);
  // A trace stays active throughout preview. Only an explicit confirmation may leave it.
  const base = useMemo(() => doc.activeTraceId ? { ...doc, activeTraceId: null } : doc, [doc]);
  const cleanup = useMemo(() => {
    if (!cleaning) return null;
    try { return planExportCleanup(base, join); }
    catch (err) {
      return {error: err instanceof ExportCleanupError ? err.message : 'Cleanup failed. Run AUDIT and try again.'};
    }
  }, [cleaning, base, join]);
  const proposal = cleanup && 'doc' in cleanup ? cleanup : null;
  useEffect(() => {
    if (!proposal || !onUxOverlayChange) return;
    onUxOverlayChange({highlightIds: new Set(proposal.affected)});
    return () => onUxOverlayChange(null);
  }, [proposal, onUxOverlayChange]);
  const applyCleanup = () => {
    if (!proposal?.changed) return;
    // Queue the normal view-only trace exit before the undoable edit. Both require the exact preview revision.
    if (doc.activeTraceId) onCommitDoc(live => live === doc ? base : live, false);
    onCommitDoc(live => live === base && !live.activeTraceId ? proposal.doc : live, true, {
      undoLabel: 'Clean & prepare',
      onOutcome: applied => {
        if (!applied) { onLog(['Drawing changed. Check the cleanup preview again.']); return; }
        cancelPreview();
        onSelectIds(new Set());
        const summary = trFmt("Cleaned {v0} → {v1} objects. {v2} checks need review.", { v0: proposal.before, v1: proposal.after, v2: proposal.remaining.length }, uiLang);
        onLog([`PREEXPORTAUDIT: ${summary} Ctrl+Z to undo.`]);
        onPublishOutcome?.({cmd:'PREEXPORT', summary, tone:'success'});
      },
    });
  };
  const cats = useMemo(() => getPreExportCheck(doc), [doc]);
  // The same findings worded in the UI language, for display only. Logs, undo labels and fixes keep the English
  // categories above, which the history display translates on its own.
  const shownCats = useMemo(() => new Map(getPreExportCheck(doc, uiLang).map((c) => [c.key, c])), [doc, uiLang]);
  const shown = (c: PreflightCategory) => shownCats.get(c.key) ?? c;
  // Sketch dimensions the button can show and the ones it cannot (named next to the item, before the click).
  const sketchPlan = useMemo(() => planSketchDimConversion(doc), [doc]);
  // Opened from the PDF dialog (tab `plot:<item>`): name the item, show it first and offer the way back.
  const fromPlot = initialTab?.startsWith('plot:') ? initialTab.slice(5) : null;
  const plotItem = fromPlot ? cats.find((c) => c.key === fromPlot) : undefined;
  const [confirmAudit, setConfirmAudit] = useState(initialTab === 'audit');
  const [activeCatKey, setActiveCatKey] = useState<string | null>(initialTab === 'audit' ? 'audit' : fromPlot || null);
  useEffect(() => {
    if (!fromPlot) return;
    setActiveCatKey(fromPlot);
  }, [fromPlot]);
  const [stepIdx, setStepIdx] = useState(0);
  const traceActive = Boolean(doc.activeTraceId);
  // One plan for both the confirmation text and the repair: exactly the listed objects are deleted.
  const audit = useMemo(() => (confirmAudit ? planAudit(doc, uiLang) : null), [confirmAudit, doc, uiLang]);
  const confirmRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => { if (confirmAudit) confirmRef.current?.scrollIntoView({ block: 'nearest' }); }, [confirmAudit]);
  useEffect(() => () => onUxOverlayChange?.(null), [onUxOverlayChange]);

  // Highlight audit deletion/repair targets on canvas while the confirmation box is open
  useEffect(() => {
    if (!confirmAudit || !audit || !onUxOverlayChange) return;
    const ids = new Set<string>();
    for (const d of audit.deletions) if (d.entityId) ids.add(d.entityId);
    for (const r of audit.repairs) if (r.entityId) ids.add(r.entityId);
    if (ids.size > 0) {
      onUxOverlayChange({ highlightIds: ids });
    }
  }, [confirmAudit, audit, onUxOverlayChange]);

  const problems = cats.filter(isPreExportIssue);
  // A plan or diagram (not cut work): its open ends and double paths are one short note, not a list of items (K4).
  const laserNotes = cats.filter((c) => c.laser && c.informational && c.count > 0);
  // Dimensions left behind are only tracked for edits in the open session, not in a saved or opened drawing, so an
  // empty result proves nothing about the drawing: show that row only when it has findings (no green tick).
  const findings = cats.filter((c) => !laserNotes.includes(c) && !(c.key === 'unlinkedDims' && c.count === 0));
  // Keep the PDF return button in view and put the requested finding first without scrolling past other titles.
  const requested = plotItem ? findings.indexOf(plotItem) : -1;
  if (requested > 0) findings.unshift(...findings.splice(requested, 1));
  const laserNoteCat: PreflightCategory | null = laserNotes.length > 0
    ? {
      key: laserNotes[0].key,
      title: tr('Laser/CNC cutting'),
      explanation: '',
      count: laserNotes.reduce((n, c) => n + c.count, 0),
      entityIds: [...new Set(laserNotes.flatMap((c) => c.entityIds))],
      points: laserNotes.flatMap((c) => c.points),
    }
    : null;
  // Laser Studio is a Preview feature: offer it only where the user can open it (never a button that does nothing).
  const canOpenLaserStudio = !!onRunHostAction && isCommandVisibleInUi('AILASER', readShowPreviewFeatures());
  const openLaserStudio = () => {
    if (!onRunHostAction) return;
    // Laser Studio works on the selection when there is one: clear it so the whole drawing is checked.
    onSelectIds(new Set());
    onUxOverlayChange?.(null);
    onRunHostAction('command:AILASER');
    if (!modeless) onClose();
  };

  const publishCategoryOverlay = (c: PreflightCategory, focusIdx?: number) => {
    if (!onUxOverlayChange) return;
    const markers: UxInspectMarker[] = [];
    if (c.points.length > 0) {
      c.points.forEach((pt, i) => {
        markers.push({
          point: pt,
          kind: c.key === 'openEnds' ? 'gap' : 'issue',
          label: focusIdx === i ? `${i + 1}/${c.points.length}` : undefined,
        });
      });
    }
    const activeId = focusIdx !== undefined && c.entityIds[focusIdx] ? c.entityIds[focusIdx] : null;
    onUxOverlayChange({
      highlightIds: c.entityIds.length > 0 ? new Set(c.entityIds) : undefined,
      activeHighlightId: activeId,
      markers: markers.length > 0 ? markers : undefined,
      activeIndex: focusIdx,
    });
  };

  const show = (c: PreflightCategory) => {
    setActiveCatKey(c.key);
    setStepIdx(0);
    onSelectIds(new Set(c.entityIds));
    publishCategoryOverlay(c, c.entityIds.length > 1 || c.points.length > 1 ? 0 : undefined);
    const win = boundsOfEntities(doc, c.entityIds, c.points);
    if (win && onZoomWindow) onZoomWindow(win[0], win[1]);
    onLog([c.entityIds.length > 0
      ? `PREEXPORTAUDIT: ${c.title}: selected ${c.entityIds.length} object(s).`
      : `PREEXPORTAUDIT: ${c.title}: zoomed to ${c.points.length} place(s).`]);
    if (!modeless) onClose();
  };

  const stepCategory = (c: PreflightCategory, nextRaw: number) => {
    const total = c.entityIds.length > 0 ? c.entityIds.length : c.points.length;
    if (total === 0) return;
    const idx = ((nextRaw % total) + total) % total;
    setActiveCatKey(c.key);
    setStepIdx(idx);
    if (c.entityIds.length > 0) {
      const id = c.entityIds[idx];
      onSelectIds(new Set([id]));
      publishCategoryOverlay(c, idx);
      const win = boundsOfEntities(doc, [id], []);
      if (win && onZoomWindow) onZoomWindow(win[0], win[1]);
    } else if (c.points[idx]) {
      publishCategoryOverlay(c, idx);
      const win = boundsOfEntities(doc, [], [c.points[idx]]);
      if (win && onZoomWindow) onZoomWindow(win[0], win[1]);
    }
  };

  const traceMessage = 'A review trace is active. Exit it first to change the drawing.';
  const commitFix = (action: PreflightFix, category?: PreflightCategory, plan?: AuditPlan) => {
    const affectedIds = category?.entityIds ?? [];
    const removedBefore = affectedIds.length > 0 ? doc.entities.filter((e) => affectedIds.includes(e.id)) : [];
    let result: ReturnType<typeof applyPreflightFix> | undefined;
    let blockedReason: string | undefined;
    let sketchLog: string | undefined;
    onCommitDoc((live) => {
      blockedReason = live.activeTraceId ? traceMessage
        : plan && live !== doc ? 'The drawing changed. Review the repair list again before applying it.'
        : undefined;
      if (blockedReason) result = undefined;
      else if (action === 'showSketchDims') {
        // Parametric code (core cannot import it): one linked dimension per sketch dimension, one Undo step.
        const conv = convertSketchDimsToDimensions(live);
        result = { doc: conv.doc, changed: conv.dimensionIds.length, log: sketchDimConversionMessage(conv) };
        sketchLog = sketchDimConversionMessage(conv, uiLang);
      } else result = applyPreflightFix(live, action, plan);
      return result?.changed ? result.doc : live;
    }, true, {
      undoLabel: `Pre-Export: ${category?.title ?? action}`,
      onOutcome: (applied) => {
        if (applied && result) {
          const summary = sketchLog ?? (!uiLang || uiLang === 'en' ? result.log
            : `${category ? shown(category).title : tr('Drawing errors')} · ${trFmt('Changes made: {count}.', { count: result.changed }, uiLang)}`);
          onLog([sketchLog ? `PREEXPORTAUDIT: ${summary}` : `PREEXPORTAUDIT: ${summary} Ctrl+Z to undo.`]);
          onUxOverlayChange?.(null);
          onPublishOutcome?.({
            cmd: 'PREEXPORT',
            summary,
            tone: 'success',
            removedEntities: action === 'deleteZeroLength' || action === 'deleteStackedCopies' || action === 'audit' ? removedBefore : undefined,
            changedIds: action === 'flattenZ' ? affectedIds : action === 'showSketchDims' && result.doc !== doc
              ? result.doc.entities.filter((e) => e.type === 'dimension' && !doc.entities.some((x) => x.id === e.id)).map((e) => e.id) : undefined,
          });
        } else if (blockedReason) {
          onLog([blockedReason === traceMessage ? `PREEXPORTAUDIT: ${traceMessage}` : 'Drawing changed. Check the cleanup preview again.']);
        } else if (result?.changed === 0) {
          const explanation = category ? shown(category).explanation : '';
          onLog([`PREEXPORTAUDIT: ${!uiLang || uiLang === 'en' ? 'Nothing changed.' : tr('Nothing to change.')} ${explanation}`]);
        }
      },
    });
  };
  const fix = (c: PreflightCategory) => {
    if (!c.fix) return;
    if (doc.activeTraceId) {
      onLog([`PREEXPORTAUDIT: ${traceMessage}`]);
      return;
    }
    setCleaning(false);
    if (c.fix === 'audit') { setConfirmAudit(true); return; }
    commitFix(c.fix, c);
  };

  return (
    <>
      {!modeless && (
        <div className="modal-header">
          <h3>{tr("Check Drawing Before Export (PREEXPORTAUDIT)")}</h3>
          <button type="button" onClick={onClose} aria-label={tr("Close dialog")} title={tr("Close (Esc)")}>✕</button>
        </div>
      )}
      <div className={modeless ? 'tool-dock-inner preflight-body' : 'modal-body preflight-body'}>
        {fromPlot !== null && onRunHostAction && (
          <div className="preflight-from-plot warning-box" data-testid="preflight-from-plot" role="status">
            <span>
              {plotItem && plotItem.key !== 'unlinkedDims'
                ? trFmt('From the PDF dialog: {item} ({count})', { item: tr(plotItem.title), count: plotItem.count }, uiLang)
                : tr('From the PDF dialog')}
            </span>
            <button
              type="button"
              className="mini-btn accent"
              data-testid="preflight-back-to-plot"
              title={tr('Your paper, scale and title block choices are kept.')}
              onClick={() => onRunHostAction('plot')}
            >
              {tr('‹ Back to PDF dialog')}
            </button>
          </div>
        )}
        <p className="prop-hint" data-testid="preflight-summary">
          {problems.length === 0
            ? (proposal?.changed
              ? (tr("Review the proposed cleanup below."))
              : laserNotes.length > 0
                ? tr("No drawing errors found.")
                : (tr("No pre-export issues found. Use Clean & prepare to check for duplicate geometry.")))
            : problems.length === 1
              ? trFmt('{count} item to check before you send or export. Nothing changes until you choose a fix.', { count: 1 }, uiLang)
              : trFmt('{count} items to check before you send or export. Nothing changes until you choose a fix.', { count: problems.length }, uiLang)}
        </p>
        {laserNoteCat && (
          <div className="prop-hint preflight-laser-note" data-testid="preflight-laser-note" role="note">
            <span>
              {trFmt('For laser/CNC cutting: {list}. This is normal in plans and diagrams; check it only if this drawing is to be cut.', {
                list: laserNotes.map((c) => `${shown(c).title} (${c.count})`).join(', '),
              }, uiLang)}
            </span>
            <span className="mini-row" style={{ flexWrap: 'wrap' }}>
              <button type="button" className="mini-btn" data-testid="preflight-laser-note-show" onClick={() => show(laserNoteCat)}>{tr("Select & zoom")}</button>
              {canOpenLaserStudio && <button type="button" className="mini-btn" style={{ whiteSpace: 'nowrap', flex: 'none' }} data-testid="preflight-laser-note-studio" onClick={openLaserStudio}>{tr("Clean up in Laser Studio…")}</button>}
            </span>
          </div>
        )}
        {!confirmAudit && <div className="export-cleanup">
          {!cleaning && <button className="mini-btn accent" onClick={() => setCleaning(true)}>{tr("Clean & prepare…")}</button>}
          {cleanup && <>
            <strong>{tr("Cleanup preview")}</strong>
            {'error' in cleanup ? <p role="alert">{tr(cleanup.error)}</p> : <>
              {(traceActive || doc.activeSpace !== 'model') && <p>{tr('Cleanup affects only the model. Sheets and review comments stay unchanged.')}</p>}
              <div role="status">{tr("Objects")} {cleanup.before} → {cleanup.after}
                <ul>
                  <li>{cleanup.counts.repaired} {tr("repairs")}</li>
                  <li>{cleanup.counts.broken + cleanup.counts.zero} {tr("broken or zero-length objects removed")}</li>
                  <li>{cleanup.counts.flattened} {tr("flattened to Z = 0")}</li>
                  <li>{cleanup.counts.duplicates} {cleanup.counts.duplicates === 1 ? (tr("duplicate")) : (tr("duplicates"))}</li>
                  <li>{cleanup.counts.overlaps} {tr("overlaps merged")}</li>
                  <li>{cleanup.counts.joined} {tr("lines joined")}</li>
                </ul>
              </div>
              <label><input type="checkbox" checked={join} onChange={e => setJoin(e.target.checked)}/> {tr("Join matching lines on the same layer (0.001 mm)")}</label>
              {cleanup.skipped.map(note => <div key={note}>{tr(note)}</div>)}
              <div>{cleanup.remaining.length ? (tr("Still to review: ")) + cleanup.remaining.map(c =>
                c.key === 'unlinkedDims' ? tr(c.title) : tr(c.title, 'preflightRemaining') + ' (' + c.count + ')').join(', ') : (tr("No remaining pre-export findings."))}</div>
              {cleanup.changed ? <button className="mini-btn accent" onClick={applyCleanup}>{traceActive ? tr('Exit trace and apply cleanup') : tr("Apply cleanup")}</button> : <span>{tr("Nothing to change.")}</span>}
            </>}
            <button className="mini-btn" onClick={cancelPreview}>{tr("Cancel preview")}</button>
          </>}
          {!traceActive && !problems.some(c => c.key !== 'hidden') && !proposal?.changed && !(cleanup && 'error' in cleanup) && onRunHostAction && <button className="mini-btn" onClick={() => onRunHostAction('dxf')}>{tr("Export DXF")}</button>}
        </div>}
        {traceActive && !cleaning && (
          <p className="warning-box" data-testid="preflight-trace-active">
            {tr("A review trace is active. The fix buttons change the drawing itself — exit the trace first (blue banner on the canvas).")}
          </p>
        )}
        <ul className="preflight-list">
          {findings.map((c) => {
            const stepTotal = c.entityIds.length > 0 ? c.entityIds.length : c.points.length;
            const showStepper = modeless && c.key !== 'hidden' && stepTotal > 1;
            const currentPos = activeCatKey === c.key ? Math.min(stepIdx, stepTotal - 1) : 0;
            return (
              <li
                key={c.key}
                className={`${isPreExportIssue(c) ? 'has-issue' : ''}${c.key === fromPlot ? ' is-focused' : ''}`}
                data-testid={`preflight-${c.key}`}
                aria-current={c.key === fromPlot ? 'true' : undefined}
              >
                <div className="preflight-head">
                  <span className="preflight-badge">{c.key === 'unlinkedDims' ? '!' : c.count > 0 ? c.count : '✓'}</span>
                  <strong>{tr(c.title)}</strong>
                </div>
                <div className="preflight-text">
                  {shown(c).explanation}
                  {c.key === 'unexportedSketchDims' && sketchPlan.skipped.length > 0 && ' ' + sketchDimSkipNote(sketchPlan.skipped, uiLang)}
                </div>
                {c.count > 0 && (
                  <div className="mini-row" style={{ flexWrap: 'wrap' }}>
                    {c.key !== 'hidden' && (c.entityIds.length > 0 || c.points.length > 0) && (
                      <button type="button" className="mini-btn" onClick={() => show(c)}>{tr("Select & zoom")}</button>
                    )}
                    {showStepper && (
                      <div className="preflight-stepper" data-testid={`preflight-stepper-${c.key}`}>
                        <button type="button" className="mini-btn" onClick={() => stepCategory(c, currentPos - 1)} aria-label={tr("Previous item")}>‹</button>
                        <span>{currentPos + 1}/{stepTotal}</span>
                        <button type="button" className="mini-btn" onClick={() => stepCategory(c, currentPos + 1)} aria-label={tr("Next item")}>›</button>
                      </div>
                    )}
                    {c.fix && !(c.fix === 'showSketchDims' && sketchPlan.convertible === 0) && <button type="button" className="mini-btn accent" data-testid={`preflight-fix-${c.key}`} disabled={traceActive} title={traceActive ? tr('Exit the review trace first') : undefined} onClick={() => fix(c)}>{shown(c).fixLabel}</button>}
                    {c.action === 'laserStudio' && canOpenLaserStudio && (
                      <button type="button" className="mini-btn accent" style={{ whiteSpace: 'nowrap', flex: 'none' }} data-testid={`preflight-action-${c.key}`} onClick={openLaserStudio}>{shown(c).actionLabel}</button>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
        {confirmAudit && audit && (
          <div ref={confirmRef} className="warning-box" role="alertdialog" aria-label={tr("Confirm repair")} data-testid="preflight-audit-confirm">
            {audit.repairs.length > 0 && <p><strong>{tr("Will be repaired (")}{audit.repairs.length}):</strong></p>}
            <ul className="preflight-confirm-list">{audit.repairs.map((i, n) => <li key={`r${n}`}>{i.text}</li>)}</ul>
            {audit.deletions.length > 0 && <p><strong>{tr("Will be deleted (")}{audit.deletions.length}):</strong></p>}
            <ul className="preflight-confirm-list" data-testid="preflight-audit-deletions">{audit.deletions.map((i, n) => <li key={`d${n}`}>{i.text}</li>)}</ul>
            {(audit.locked?.length ?? 0) > 0 && (
              <p data-testid="preflight-audit-locked">{tr("Not deleted (")}{audit.locked!.length}{tr("): on locked layers — unlock the layer and check again.")}</p>
            )}
            <div className="mini-row">
              <button
                type="button"
                className="btn-primary"
                disabled={audit.repairs.length + audit.deletions.length === 0}
                onClick={() => {
                  commitFix('audit', cats.find((x) => x.key === 'database'), audit);
                  setConfirmAudit(false);
                }}
              >
                {tr("Repair now")}
              </button>
              <button type="button" className="btn-secondary" onClick={() => { setConfirmAudit(false); onUxOverlayChange?.(null); }}>{tr("Cancel")}</button>
            </div>
          </div>
        )}
      </div>
      {!modeless && (
        <div className="modal-footer">
          <button type="button" className="btn-primary" onClick={onClose}>{tr("Close")}</button>
        </div>
      )}
    </>
  );
};
