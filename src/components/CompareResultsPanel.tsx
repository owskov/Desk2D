import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ContextFeedbackButton } from './ContextFeedback';
import type { Point2D } from '@geom/index';
import {
  CadDocument,
  CadEntity,
  DwgCompareResult,
  REVISION_CLOUD_LAYER,
  addRevisionClouds,
  compareDrawings,
  compareResultCounts,
  computeDimensionGeometry,
  entityBBox,
  friendlyEntityTypeName,
  importCompareEntitiesSafe,
  type ChangeBox,
  type DwgCompareChangeKind,
} from '@core/index';
import type { CompareFileFacts, CompareOrderBasis } from '@core/compareOrder';
import { CompareFilterKind, compareChangeText, compareResultToCsv, filterCompareResult } from '@export/index';
import { csvDelimiterForLang } from '../libs/cam/nestSheetOverview';
import { computeTiledViewportRects } from '@renderer/index';
import { fitWindowAroundPanels, type ScreenRect } from '../libs/ui/fitAroundPanels';
import { useUiI18n } from './UiLanguageContext';
import { trBi, trFmt, type AppLanguage } from '@core/i18n';
import { compareCopyLabel } from '@export/compareCopyText';

/** A finished DWG Compare run, kept on the tab so the result panel survives closing the Compare dialog. */
export interface CompareSession {
  raw: DwgCompareResult;
  filter: CompareFilterKind;
  currentName: string;
  comparedName: string;
  comparedDocId: string;
  /** The tab the compared drawing came from (copies of one drawing share the doc id). */
  comparedTabId?: string;
  /** The open drawing is the NEWER revision (then objects only in it are "added"). Default: it is the older one. */
  currentIsNewer?: boolean;
  dxfIdentity?: 'positions' | 'handles';
  matchDxfSaveMove?: boolean;
  /** Identifies one compare run (the panel zooms to the changes once per run, not on every tab switch). */
  runId?: number;
  /** The date shown beside each drawing (saved in the file, the file's date or when it was opened). */
  currentDate?: CompareSideDate;
  comparedDate?: CompareSideDate;
  /** What set the older/newer order: a suggestion's basis, or 'chosen' by the user. */
  orderBasis?: CompareOrderBasis | 'chosen';
  /** The change picked in the list ("A:id" / "B:id"): marked on the canvas. */
  focusKey?: string;
}

export function compareSessionOverlay(session: CompareSession | null | undefined): DwgCompareResult | null {
  if (!session) return null;
  const shown = filterCompareResult(session.raw, session.filter);
  return {
    ...shown,
    ...(session.currentIsNewer ? { currentIsNewer: true } : {}),
    ...(session.focusKey ? { focusKey: session.focusKey } : {}),
  };
}

/** The date shown for one side: the date saved in the file, else the file's date on disk, else when it was opened. */
export interface CompareSideDate { ms: number; kind: 'saved' | 'file-date' | 'opened' }
export function compareSideDate(facts: CompareFileFacts): CompareSideDate | undefined {
  if (facts.savedAtMs !== undefined) return { ms: facts.savedAtMs, kind: 'saved' };
  if (facts.fileModifiedMs !== undefined) return { ms: facts.fileModifiedMs, kind: 'file-date' };
  if (facts.openedAtMs !== undefined) return { ms: facts.openedAtMs, kind: 'opened' };
  return undefined;
}

type Tr = (text: string) => string;
export function formatCompareSideDate(date: CompareSideDate | undefined, tr: Tr, lang: AppLanguage): string {
  if (!date) return tr("no date");
  let when: string;
  try {
    when = new Date(date.ms).toLocaleString(tr("en-US"), { dateStyle: 'medium', timeStyle: 'short' });
  } catch {
    when = new Date(date.ms).toISOString().slice(0, 16).replace('T', ' ');
  }
  const text = date.kind === 'saved' ? 'saved {v0}' : date.kind === 'file-date' ? 'file date {v0}' : 'opened {v0}';
  return trFmt(text, { v0: when }, lang);
}

/** One line on why the order is what it is. */
export function orderBasisText(
  s: { chosen?: boolean; basis?: CompareOrderBasis; currentIsNewer?: boolean | null; current?: string; other?: string },
  tr: Tr,
): string {
  if (s.chosen) return tr("Order chosen by you.");
  const codes = s.current && s.other ? (s.currentIsNewer ? `${s.other} → ${s.current}` : `${s.current} → ${s.other}`) : '';
  switch (s.basis) {
    case 'revision': return `${tr("Suggested from the revision in the drawings")}${codes ? ` (${codes})` : ''}.`;
    case 'file-name': return codes ? `${tr("Suggested from the revision in the file names")} (${codes}).` : tr("Suggested from the file names (old, new, final …).");
    case 'saved': return tr("Suggested from the date saved in the files.");
    case 'file-date': return tr("Suggested from the dates of the files.");
    case 'opened': return tr("Suggested from the order they were opened in: the one opened last is newer.");
    default: return '';
  }
}

/** One change in the list: where it is ("A:id" / "B:id" boxes), what to select in this drawing, and its text. */
interface ChangeRow { key: string; boxKeys: string[]; selectId?: string; text: string }
const LIST_LIMIT = 200;

const zoomedRuns = new Set<number>();

/** World window around every change (removed, added and moved objects), padded for visibility. */
export function compareChangeWindow(res: DwgCompareResult, current: CadDocument, compared: CadDocument | null): [Point2D, Point2D] | null {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const add = (e: CadEntity, d: CadDocument | null) => {
    // Prefer the box the comparison stored (only what is shown); also works when the other drawing was closed.
    const side = d === current ? 'A' : 'B';
    const stored = res.changeBoxes?.[`${side}:${e.id}`];
    if (!d && !stored) return;
    const b = stored ?? entityBBox(e, d!);
    if (![b.minX, b.minY, b.maxX, b.maxY].every(Number.isFinite)) return;
    minX = Math.min(minX, b.minX); minY = Math.min(minY, b.minY); maxX = Math.max(maxX, b.maxX); maxY = Math.max(maxY, b.maxY);
  };
  res.onlyInA.forEach((e) => add(e, current));
  res.onlyInB.forEach((e) => add(e, compared));
  (res.moved ?? []).forEach((m) => { add(m.from, current); add(m.to, compared); });
  (res.changed ?? []).forEach((c) => { add(c.from, current); add(c.to, compared); });
  if (!Number.isFinite(minX)) return null;
  const pad = Math.max((maxX - minX + maxY - minY) * 0.12, 10);
  return [{ x: minX - pad, y: minY - pad }, { x: maxX + pad, y: maxY + pad }];
}

interface CompareResultsPanelProps {
  session: CompareSession;
  currentTabNumber?: number;
  comparedTabNumber?: number;
  doc: CadDocument;
  hasActiveCommand: boolean;
  parametricDockOpen: boolean;
  comparedDoc: CadDocument | null;
  onChangeSession: (next: CompareSession | null) => void;
  onCommitDoc: (patch: (d: CadDocument) => CadDocument, pushUndo?: boolean, opts?: { onOutcome: (applied: boolean) => void }) => void;
  onLog: (lines: string[]) => void;
  onZoomWindow: (p1: Point2D, p2: Point2D) => void;
  /** Selects objects in this drawing (a click in the list of changes). */
  onSelectIds?: (ids: Set<string>) => void;
  onDownloadBlob: (blob: Blob, filename: string) => void;
  onReopenCompare: () => void;
}

const FILTERS: Array<{ key: CompareFilterKind; label: string }> = [
  { key: 'all', label: 'All' },
  { key: 'geometry', label: 'Geometry' },
  { key: 'dimensions', label: 'Dimensions' },
  { key: 'text', label: 'Text' },
];

/**
 * Non-blocking DWG Compare result panel (AGENTS.md §7.3): the drawing with the red/green/blue overlay stays
 * fully visible and usable while the legend, filters, CSV export and import live in a small floating card.
 */
export const CompareResultsPanel: React.FC<CompareResultsPanelProps> = ({
  session,
  currentTabNumber,
  comparedTabNumber,
  doc,
  hasActiveCommand,
  parametricDockOpen,
  comparedDoc,
  onChangeSession,
  onCommitDoc,
  onLog,
  onZoomWindow,
  onSelectIds,
  onDownloadBlob,
  onReopenCompare,
}) => {
  const { tr, lang } = useUiI18n();
  const objects = (n: number) => `${n} ${n === 1 ? trBi('object', 'objekt', lang) : trBi('objects', 'objekter', lang)}`;
  const thisDrawing = ` ${trBi('(this drawing)', '(denne tegning)', lang)}`;
  const shown = filterCompareResult(session.raw, session.filter);
  const moved = shown.moved ?? [];
  // The confirmation is bound to the exact list it was computed for; any change (filter, run, drawing) resets it.
  // (Not on doc itself: zoom and pan change doc.camera and must not drop the confirmation.)
  const previewBasis = [session.raw, session.filter, session.currentIsNewer, doc.entities, doc.blocks, doc.layers, comparedDoc?.entities, comparedDoc?.blocks, comparedDoc?.layers] as const;
  const [storedPreview, setImportPreview] = useState<{ res: ReturnType<typeof importCompareEntitiesSafe>; basis: readonly unknown[] } | null>(null);
  useEffect(() => setImportPreview(null), previewBasis);
  // Checked while rendering too, so a stale confirmation is never shown for even one frame after a change.
  const importPreview = storedPreview && storedPreview.basis.every((v, i) => v === previewBasis[i]) ? storedPreview : null;
  const panelRef = useRef<HTMLDivElement | null>(null);
  const copyButtonRef = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const panel = panelRef.current;
    const viewport = panel?.parentElement;
    if (!parametricDockOpen || !panel || !viewport) return;
    const dock = viewport.closest('.cad-app')?.querySelector<HTMLElement>('.modal-docked-host > .modal-docked');
    if (!dock) return;

    const gap = 12;
    const placePanel = () => {
      const pane = viewport.getBoundingClientRect();
      const obstacle = dock.getBoundingClientRect();
      const paneWidth = pane.width - 2 * gap;
      const left = obstacle.left - pane.left - 2 * gap;
      const right = pane.right - obstacle.right - 2 * gap;
      const dockIntersectsPane = obstacle.right > pane.left && obstacle.left < pane.right &&
        obstacle.bottom > pane.top && obstacle.top < pane.bottom;
      const useSide = dockIntersectsPane && paneWidth > 0 && Math.max(left, right) >= Math.min(200, paneWidth);
      const useStack = dockIntersectsPane && paneWidth > 0 && !useSide;

      // Use the whole height beside the dock. On narrow canvases share the height so both cards can scroll.
      dock.style.maxHeight = useStack ? `${Math.max(80, pane.top + pane.height / 2 - obstacle.top - gap)}px` : '';
      const dockBottom = useStack ? dock.getBoundingClientRect().bottom : obstacle.bottom;
      const keepRight = right >= Math.min(340, left);
      const above = obstacle.top - pane.top - 2 * gap;
      const below = pane.bottom - dockBottom - 2 * gap;
      const placeBelow = below >= above;
      Object.assign(panel.style, {
        right: useSide && !keepRight ? `${pane.right - obstacle.left + gap}px` : '',
        maxWidth: useSide ? `${keepRight ? right : left}px` : '',
        top: useStack ? `${placeBelow ? dockBottom - pane.top + gap : gap}px` : '',
        bottom: useStack ? 'auto' : '',
        maxHeight: useStack ? `${Math.max(0, placeBelow ? below : above)}px` : '',
      });
    };

    placePanel();
    const observer = new ResizeObserver(placePanel);
    observer.observe(viewport);
    observer.observe(dock);
    window.addEventListener('resize', placePanel);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', placePanel);
      dock.style.maxHeight = '';
      Object.assign(panel.style, { right: '', maxWidth: '', top: '', bottom: '', maxHeight: '' });
    };
  }, [parametricDockOpen]);

  const restoreCopyFocus = useRef(false);
  const cancelCopy = useCallback(() => {
    restoreCopyFocus.current = true;
    setImportPreview(null);
  }, []);
  useEffect(() => {
    if (!importPreview) return;
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      // Let focused editors and overlays handle Escape before the Copy confirmation.
      if (document.querySelector('.modal-backdrop:not(.modal-docked-host), [aria-modal="true"], .cad-context-menu, .ribbon-slideout')) return;
      const target = event.target;
      if (hasActiveCommand && !(target instanceof Node && panelRef.current?.contains(target))) return;
      if (target instanceof HTMLElement && (
        target.closest('.ai-dock, .modal-docked') ||
        (target.closest('.cad-dock-panel') &&
          (target.isContentEditable || target.matches('textarea, input:not([type]), input[type="text"], input[type="number"], input[type="search"], input[type="url"]')))
      )) return;
      event.preventDefault();
      event.stopPropagation();
      cancelCopy();
    };
    document.addEventListener('keydown', onEscape);
    return () => document.removeEventListener('keydown', onEscape);
  }, [importPreview, hasActiveCommand, cancelCopy]);
  useEffect(() => {
    if (!importPreview && restoreCopyFocus.current) {
      restoreCopyFocus.current = false;
      copyButtonRef.current?.focus();
    }
  }, [importPreview]);
  // The compared drawing was edited after this comparison: copying would mix old results with new content.
  const sourceChanged = useMemo(() => {
    if (!comparedDoc) return false;
    if (session.raw.comparedBlocks && session.raw.comparedBlocks !== comparedDoc.blocks) return true;
    if (session.raw.comparedLayers && session.raw.comparedLayers !== comparedDoc.layers) return true;
    const live = new Set(comparedDoc.entities);
    return session.raw.onlyInB.some((e) => !live.has(e));
  }, [comparedDoc, session.raw]);
  // This drawing was edited after the comparison (e.g. a red object deleted): the colours are from before.
  const currentChanged = useMemo(() => {
    const live = new Set(doc.entities);
    return session.raw.onlyInA.some((e) => !live.has(e)) || (session.raw.moved ?? []).some((m) => !live.has(m.from));
  }, [doc.entities, session.raw]);
  const needsIdentityChoice = Boolean(session.raw.needsDxfIdentityChoice);
  const possibleSaveMove = session.raw.possibleDxfSaveMove;
  const possibleSaveMoves = session.raw.possibleDxfSaveMoves;
  const saveMatchCount = possibleSaveMoves?.length ?? (possibleSaveMove ? 1 : 0);
  const needsSaveChoice = saveMatchCount > 0 && session.matchDxfSaveMove === undefined;
  const needsMatchChoice = needsIdentityChoice || needsSaveChoice;
  const incompleteMessage = session.raw.moveMatchingIncomplete
    ? 'Too many objects could match as moves. Compare smaller drawings, or hide some layers and run Compare again with hidden layers ignored.'
    : undefined;
  const exportBlockedReason = incompleteMessage ?? (needsMatchChoice
    ? (!comparedDoc ? 'Reopen the compared drawing and run Compare again.' : 'Choose how to match the DXF objects first.')
    : undefined);
  const copyBlockedReason = !comparedDoc
    ? 'The compared drawing is no longer open.'
    : sourceChanged
      ? 'The compared drawing was changed after this comparison — click "Compare again…" first.'
      : doc.activeTraceId
        ? 'A review trace is active — exit it first so the objects go into the drawing itself.'
        : incompleteMessage ?? (needsMatchChoice ? 'Choose how to match the DXF objects first.' : null);
  const chooseIdentity = (dxfIdentity?: 'positions' | 'handles', matchDxfSaveMove?: boolean) => {
    if (!comparedDoc) return;
    const raw = compareDrawings(doc, comparedDoc, 1e-6, {
      detectMoves: true,
      detectChanges: true,
      skipHiddenLayers: session.raw.skippedHidden !== undefined,
      dxfIdentity,
      matchDxfSaveMove,
    });
    onChangeSession({ ...session, raw, dxfIdentity, matchDxfSaveMove, runId: Date.now() + Math.random() });
    if (raw.moveMatchingIncomplete) {
      onLog(['DWGCOMPARE: Move matching incomplete. Run Compare again with fewer objects.']);
      return;
    }
    onLog([matchDxfSaveMove === undefined
      ? `DWGCOMPARE: Matched DXF objects by ${dxfIdentity === 'positions' ? 'drawing position' : 'DXF handle'}.`
      : `DWGCOMPARE: ${matchDxfSaveMove ? `Matched ${saveMatchCount} ${saveMatchCount === 1 ? 'move' : 'moves'} by position.` : 'Kept objects separate.'}`]);
  };
  const formatLocation = ({ x, y }: { x: number; y: number }) => `(${Number(x.toPrecision(10))}, ${Number(y.toPrecision(10))})`;
  const changed = shown.changed ?? [];
  const totalChanges = shown.onlyInA.length + shown.onlyInB.length + moved.length + changed.length;
  const newer = Boolean(session.currentIsNewer);
  const currentLabel = currentTabNumber ? `#${currentTabNumber} ${session.currentName}` : session.currentName;
  const comparedLabel = comparedTabNumber ? `#${comparedTabNumber} ${session.comparedName}` : session.comparedName;
  const olderName = newer ? comparedLabel : currentLabel;
  const newerName = newer ? currentLabel : comparedLabel;
  const olderDate = formatCompareSideDate(newer ? session.comparedDate : session.currentDate, tr, lang);
  const newerDate = formatCompareSideDate(newer ? session.currentDate : session.comparedDate, tr, lang);
  const counts = compareResultCounts(shown, newer);
  const removedCount = counts.removed;
  const addedCount = counts.added;
  // In the drawing's decimals (sammenlign-panel-01). "+ 0" turns -0 (a zero step mirrored by the swap) into 0,
  // so the list never shows "X -0".
  const precision = Math.max(0, Math.min(8, Math.round(doc.settings.precision ?? 2)));
  // Save the clouds shown as real revision clouds on their own layer (sammenlign-panel-01): one Ctrl+Z removes them.
  // The note is kept as data and worded at render time, so it follows a language switch; it goes away once Ctrl+Z
  // has taken the clouds out of the drawing again.
  const [cloudNote, setCloudNote] = useState<{ added: number } | null>(null);
  useEffect(() => setCloudNote(null), [session.raw, session.filter]);
  const cloudsInDrawing = useMemo(
    () => cloudNote !== null && addRevisionClouds(doc, shown.revClouds).added === 0,
    [cloudNote, doc, shown.revClouds],
  );
  const cloudNoteText = !cloudNote || !cloudsInDrawing ? null
    : cloudNote.added === 0 ? tr("The clouds are already saved in the drawing.")
    : cloudNote.added === 1 ? trFmt('1 cloud saved on layer {v0}. Ctrl+Z removes it.', { v0: REVISION_CLOUD_LAYER }, lang)
    : trFmt('{v0} clouds saved on layer {v1}. Ctrl+Z removes them.', { v0: cloudNote.added, v1: REVISION_CLOUD_LAYER }, lang);
  const saveClouds = () => {
    const clouds = shown.revClouds;
    if (addRevisionClouds(doc, clouds).added === 0) {
      setCloudNote({ added: 0 });
      return;
    }
    let added = 0;
    onCommitDoc((d) => {
      const res = addRevisionClouds(d, clouds);
      added = res.added;
      return res.doc;
    }, true, {
      onOutcome: (applied) => {
        if (!applied || added === 0) return;
        setCloudNote({ added });
        onLog([`DWGCOMPARE: Saved ${added} revision cloud(s) on layer ${REVISION_CLOUD_LAYER}. Ctrl+Z removes them.`]);
      },
    });
  };
  const localeTag = tr("en-US");
  const number = (v: number) => (Number(v.toFixed(precision)) + 0).toLocaleString(localeTag, { maximumFractionDigits: precision, useGrouping: false });
  // No thousands separator: "(2,100, 60)" would read as three numbers.
  let decimalMark: ',' | '.' = '.';
  try { decimalMark = (1.5).toLocaleString(localeTag).includes(',') ? ',' : '.'; } catch { /* keep '.' */ }
  const changeFormat = { lang, units: doc.settings.units, precision, decimalMark } as const;
  const typeName = (e: CadEntity) => tr(friendlyEntityTypeName(e.type));
  const KIND_LABEL: Record<DwgCompareChangeKind, string> = { radius: tr("Diameter / radius"), length: tr("Length"), text: tr("Text"), layer: tr("Layer"), dimension: tr("Value") };
  const where = (e: CadEntity) => {
    const p = 'position' in e && e.position ? e.position as Point2D : 'center' in e && e.center ? e.center as Point2D : 'p1' in e && e.p1 ? e.p1 as Point2D : null;
    return p ? `(${number(p.x)}, ${number(p.y)})` : '';
  };
  /** A dimension names the value it shows, so a removed or added dimension is never just "Dimension (0, 0)". */
  const shownValue = (e: CadEntity, d: CadDocument) => {
    if (e.type !== 'dimension') return '';
    try { return computeDimensionGeometry(e, d).label; } catch { return ''; }
  };
  const label = (e: CadEntity, d: CadDocument = doc) => {
    const name = e.type === 'insert' ? e.blockName : 'text' in e && typeof e.text === 'string' ? e.text : shownValue(e, d);
    return [typeName(e), name ? `“${name.length > 40 ? `${name.slice(0, 40)}…` : name}”` : '', where(e)].filter(Boolean).join(' ');
  };
  // The list of changes, older → newer. Objects of this drawing are selected on a click; all are marked.
  const olderOnly = newer ? shown.onlyInB : shown.onlyInA, newerOnly = newer ? shown.onlyInA : shown.onlyInB;
  const olderSide = newer ? 'B' : 'A', newerSide = newer ? 'A' : 'B';
  const groups: Array<{ key: string; title: string; glyph: string; rows: ChangeRow[]; detail?: string }> = [
    { key: 'removed', glyph: '−', title: tr("Removed"), rows: olderOnly.map((e) => ({ key: `${olderSide}:${e.id}`, boxKeys: [`${olderSide}:${e.id}`], ...(olderSide === 'A' ? { selectId: e.id } : {}), text: label(e, olderSide === 'A' ? doc : comparedDoc ?? doc) })) },
    { key: 'added', glyph: '+', title: tr("Added"), rows: newerOnly.map((e) => ({ key: `${newerSide}:${e.id}`, boxKeys: [`${newerSide}:${e.id}`], ...(newerSide === 'A' ? { selectId: e.id } : {}), text: label(e, newerSide === 'A' ? doc : comparedDoc ?? doc) })) },
    { key: 'moved', glyph: '→', title: tr("Moved"), rows: moved.map((m) => {
      const sign = newer ? -1 : 1;
      return { key: `A:${m.from.id}`, boxKeys: [`A:${m.from.id}`, `B:${m.to.id}`], selectId: m.from.id,
        text: `${label(newer ? m.from : m.to)} · X ${number(sign * m.dx)} / Y ${number(sign * m.dy)}` };
    }) },
    { key: 'changed', glyph: 'Δ', title: tr("Changed"), rows: changed.map((c) => {
      const what = compareChangeText(c, newer, changeFormat);
      return { key: `A:${c.from.id}`, boxKeys: [`A:${c.from.id}`, `B:${c.to.id}`], selectId: c.from.id,
        text: `${typeName(c.from)} ${where(newer ? c.from : c.to)} · ${what.label}: ${what.values}` };
    }), detail: (Object.keys(counts.changedByKind) as DwgCompareChangeKind[]).filter((k) => counts.changedByKind[k] > 0)
      .map((k) => `${KIND_LABEL[k]} ${counts.changedByKind[k]}`).join(' · ') },
  ];

  const fitAroundPanel = (win: [Point2D, Point2D]): [Point2D, Point2D] => {
    const card = panelRef.current?.getBoundingClientRect();
    const viewport = panelRef.current?.parentElement;
    const bounds = viewport?.getBoundingClientRect();
    let fitted = win;
    if (card && viewport && bounds) {
      const panes = doc.activeSpace === 'model' ? computeTiledViewportRects(doc.tiledVports, bounds.width, bounds.height, doc) : [];
      const active = panes[Math.min(Number(viewport.dataset.activePane ?? 0), panes.length - 1)];
      const pane = active ? new DOMRect(bounds.left + active.x, bounds.top + active.y, active.w, active.h) : bounds;
      const parametricDock = parametricDockOpen && viewport.closest('.cad-app')?.querySelector('.modal-docked-host > .modal-docked');
      const sideDocks = Array.from(viewport.parentElement?.querySelectorAll(':scope > .cad-dock-panel') ?? [])
        .map((dock) => dock.getBoundingClientRect())
        .filter((dock) => dock.left < pane.right && dock.right > pane.left && dock.top < pane.bottom && dock.bottom > pane.top);
      const obstacles = [card, ...sideDocks];
      if (parametricDock) obstacles.push(parametricDock.getBoundingClientRect());
      fitted = fitWindowAroundPanels(win, pane, obstacles);
    }
    return fitted;
  };
  const zoomToChanges = () => {
    const win = compareChangeWindow(shown, doc, comparedDoc);
    if (!win) return;
    const fitted = fitAroundPanel(win);
    onZoomWindow(fitted[0], fitted[1]);
  };
  /** A click in the list: zoom to the change (before and after), mark it, and select it when it is in this drawing. */
  const showRow = (row: ChangeRow) => {
    const boxes = row.boxKeys.map((k) => session.raw.changeBoxes?.[k]).filter((b): b is ChangeBox => Boolean(b));
    if (boxes.length === 0) return;
    const minX = Math.min(...boxes.map((b) => b.minX)), minY = Math.min(...boxes.map((b) => b.minY));
    const maxX = Math.max(...boxes.map((b) => b.maxX)), maxY = Math.max(...boxes.map((b) => b.maxY));
    const pad = Math.max((maxX - minX + maxY - minY) * 0.6, 5);
    const fitted = fitAroundPanel([{ x: minX - pad, y: minY - pad }, { x: maxX + pad, y: maxY + pad }]);
    onZoomWindow(fitted[0], fitted[1]);
    onSelectIds?.(new Set(row.selectId ? [row.selectId] : []));
    onChangeSession({ ...session, focusKey: row.key });
  };
  /** "2 × Line, 1 × Circle": what the copy adds to this drawing. */
  const copyTypes = (after: CadDocument) => {
    const before = new Set(doc.entities.map((e) => e.id));
    const byType = new Map<string, number>();
    for (const e of after.entities) if (!before.has(e.id)) byType.set(typeName(e), (byType.get(typeName(e)) ?? 0) + 1);
    return [...byType].map(([t, n]) => `${n} × ${t}`).join(', ');
  };
  // A new compare run zooms to its changes once (visible outcome, AGENTS.md §7.3) — not again when the user
  // comes back to this tab, so their own view is kept.
  useEffect(() => {
    const id = session.runId;
    if (id !== undefined) {
      if (zoomedRuns.has(id)) return;
      zoomedRuns.add(id);
    }
    zoomToChanges();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.raw]);

  return (
    <div ref={panelRef} className="compare-results-panel" data-testid="compare-results-panel" role="region" aria-label={tr("DWG Compare result")} onMouseDown={(e) => e.stopPropagation()}>
      <div className="compare-results-head">
        <strong>{tr("DWG Compare")}</strong>
        <ContextFeedbackButton toolId="compare" toolLabel="DWG Compare" />
        <button type="button" className="cmd-cancel-x" aria-label={tr("Clear compare result")} title={tr("Clear overlay")} onClick={() => { onChangeSession(null); onLog(['DWGCOMPARE: Cleared comparison overlay.']); }}>✕</button>
      </div>
      <div className="compare-results-names">
        <span title={olderName} data-testid="compare-older-name">{tr("Older:")} <strong>{olderName}</strong>{newer ? '' : thisDrawing} <span className="muted">· {olderDate}</span></span>
        <span title={newerName} data-testid="compare-newer-name">{tr("Newer:")} <strong>{newerName}</strong>{newer ? thisDrawing : ''} <span className="muted">· {newerDate}</span></span>
        <button
          type="button"
          className="mini-btn"
          data-testid="compare-panel-swap"
          title={tr("Swap which drawing is older vs newer")}
          onClick={() => {
            onChangeSession({ ...session, currentIsNewer: !newer, orderBasis: 'chosen', focusKey: undefined });
            onLog([`DWGCOMPARE: Swapped: "${newer ? session.currentName : session.comparedName}" is now the newer drawing.`]);
          }}
        >
          {tr("⇄ Swap")}
        </button>
      </div>
      <ul className="compare-legend">
        <li><span className="compare-glyph" aria-hidden="true">−</span><span className="swatch" style={{ background: '#ef4444' }} />{tr("Removed — only in the older drawing:")} <strong data-testid="compare-count-removed">{removedCount}</strong></li>
        <li><span className="compare-glyph" aria-hidden="true">+</span><span className="swatch" style={{ background: '#22c55e' }} />{tr("Added — only in the newer drawing:")} <strong data-testid="compare-count-added">{addedCount}</strong></li>
        <li><span className="compare-glyph" aria-hidden="true">→</span><span className="swatch" style={{ background: '#3b82f6' }} />{tr("Moved (faded = old place, arrow = new place):")} <strong data-testid="compare-count-moved">{moved.length}</strong></li>
        <li><span className="compare-glyph" aria-hidden="true">Δ</span><span className="swatch" style={{ background: '#f59e0b' }} />{tr("Changed (faded = before, solid = after):")} <strong data-testid="compare-count-changed">{changed.length}</strong></li>
        <li className="muted">{tr("Unchanged:")} {shown.unchanged.length}{session.raw.skippedHidden ? ` · ${trBi('Ignored on hidden layers:', 'Ignoreret på skjulte lag:', lang)} ${session.raw.skippedHidden}` : ''}</li>
      </ul>
      {incompleteMessage && <p className="warning-box" data-testid="compare-moves-incomplete">{incompleteMessage}</p>}
      {totalChanges === 0 && <p className="prop-hint">{tr("No differences found")}{session.filter !== 'all' ? ` ${trBi('for this filter', 'for dette filter', lang)}` : ''}.</p>}
      {(needsIdentityChoice || session.dxfIdentity) && (
        <div className={needsIdentityChoice ? 'warning-box' : undefined} data-testid="compare-dxf-identity-choice">
          {needsIdentityChoice && <p>
            {comparedDoc
              ? 'DXF handles and drawing positions suggest different changes. Choose before copying or exporting.'
              : 'Reopen the compared drawing and run Compare again to choose a DXF match before exporting.'}
          </p>}
          {comparedDoc && (
            <div className="compare-action-row" role="group" aria-label={tr("DXF matching method")}>
              <button type="button" className={session.dxfIdentity === 'positions' ? 'mini-btn accent' : 'mini-btn'} aria-pressed={session.dxfIdentity === 'positions'} onClick={() => chooseIdentity('positions')}>{tr("Match positions")}</button>
              <button type="button" className={session.dxfIdentity === 'handles' ? 'mini-btn accent' : 'mini-btn'} aria-pressed={session.dxfIdentity === 'handles'} onClick={() => chooseIdentity('handles')}>{tr("Use preserved handles")}</button>
            </div>
          )}
          {!comparedDoc && session.dxfIdentity && <p>{tr("Matched by")} {session.dxfIdentity === 'positions' ? trBi('drawing position', 'placering i tegningen', lang) : trBi('DXF handle', 'DXF-handle', lang)}.</p>}
        </div>
      )}
      {saveMatchCount > 0 && (comparedDoc || needsSaveChoice) && (
        <div className={needsSaveChoice ? 'warning-box' : undefined} data-testid="compare-dxf-save-choice">
          {comparedDoc ? (
            <>
              {possibleSaveMove && <p>
                {needsSaveChoice
                  ? `Is the object at ${formatLocation(possibleSaveMove.from)} in this drawing the same as the one at ${formatLocation(possibleSaveMove.to)} in the other drawing? Only one has a DXF handle.`
                  : `Compared positions: ${formatLocation(possibleSaveMove.from)} and ${formatLocation(possibleSaveMove.to)}.`}
              </p>}
              {possibleSaveMoves && <details>
                <summary>{saveMatchCount} {tr("possible moves without matching DXF handles")}</summary>
                <ul>
                  {possibleSaveMoves.map(({ from, to }, index) => <li key={index}>{formatLocation(from)} {tr("in this drawing →")} {formatLocation(to)} {tr("in the other drawing")}</li>)}
                </ul>
              </details>}
              <div className="compare-action-row" role="group" aria-label={tr("Position matching for objects with different DXF handles")}>
                <button type="button" className={session.matchDxfSaveMove === false ? 'mini-btn accent' : 'mini-btn'} aria-pressed={session.matchDxfSaveMove === false} onClick={() => chooseIdentity(session.dxfIdentity, false)}>{tr("Keep separate")}</button>
                <button type="button" className={session.matchDxfSaveMove === true ? 'mini-btn accent' : 'mini-btn'} aria-pressed={session.matchDxfSaveMove === true} onClick={() => chooseIdentity(session.dxfIdentity, true)}>{saveMatchCount === 1 ? 'Match as a move' : `Match ${saveMatchCount} moves`}</button>
              </div>
            </>
          ) : <p>{tr("Reopen the compared drawing and run Compare again to resolve the proposed matches before exporting.")}</p>}
        </div>
      )}
      {!comparedDoc && session.matchDxfSaveMove !== undefined && <p className="prop-hint">{session.matchDxfSaveMove ? 'Objects matched as a move.' : 'Objects kept separate.'}</p>}
      <div className="compare-filter-row" role="group" aria-label={tr("Show changes")}>
        {FILTERS.map((f) => (
          <button
            key={f.key}
            type="button"
            className={`mini-btn ${session.filter === f.key ? 'accent' : ''}`}
            aria-pressed={session.filter === f.key}
            onClick={() => onChangeSession({ ...session, filter: f.key })}
          >
            {tr(f.label)}
          </button>
        ))}
      </div>
      <div className="compare-action-row">
        <button type="button" className="mini-btn" disabled={totalChanges === 0} onClick={zoomToChanges}>{tr("Zoom to changes")}</button>
        <button
          type="button"
          className="mini-btn"
          disabled={Boolean(exportBlockedReason)}
          title={exportBlockedReason}
          onClick={() => {
            // In the app language, with its separator and decimal mark, as the other lists (sammenlign-panel-01).
            const csv = compareResultToCsv(shown, { current: session.currentName, compared: session.comparedName, currentIsNewer: newer },
              csvDelimiterForLang(lang), { lang, units: doc.settings.units, precision });
            onDownloadBlob(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }), `${doc.name.replace(/[\\/:*?"<>|\s]+/g, '_')}_compare.csv`);
            onLog(['DWGCOMPARE: Exported the list of changes as CSV.']);
          }}
        >
          {tr("Export CSV")}
        </button>
        <button
          type="button"
          className="mini-btn"
          data-testid="compare-save-clouds-btn"
          disabled={shown.revClouds.length === 0}
          title={tr("Adds the clouds to the drawing as revision clouds on their own layer, REVISION_CLOUDS. They are saved with the drawing and never go into a cutting file.")}
          onClick={saveClouds}
        >
          {tr("Save clouds in drawing")}
        </button>
        <button type="button" className="mini-btn" onClick={onReopenCompare}>{tr("Compare again…")}</button>
      </div>
      {cloudNoteText && <p className="prop-hint" role="status" data-testid="compare-clouds-saved">{cloudNoteText}</p>}
      {totalChanges > 0 && (
        <details className="compare-change-list" data-testid="compare-change-list" open>
          <summary>{trFmt('List of changes ({v0})', { v0: totalChanges }, lang)}</summary>
          {groups.filter((g) => g.rows.length > 0).map((g) => (
            <div key={g.key} className="compare-change-group" data-testid={`compare-list-${g.key}`}>
              <div className="compare-change-group-head">
                <span className="compare-glyph" aria-hidden="true">{g.glyph}</span> {g.title} <strong data-testid={`compare-list-count-${g.key}`}>{g.rows.length}</strong>
                {g.detail && <span className="muted"> · {g.detail}</span>}
              </div>
              <ul>
                {g.rows.slice(0, LIST_LIMIT).map((row) => (
                  <li key={row.key}>
                    <button
                      type="button"
                      className={`compare-change-row${session.focusKey === row.key ? ' active' : ''}`}
                      aria-pressed={session.focusKey === row.key}
                      title={row.selectId ? tr("Zoom to it and select it") : tr("Zoom to it and mark it (it is only in the other drawing)")}
                      onClick={() => showRow(row)}
                    >
                      {g.title}: {row.text}
                    </button>
                  </li>
                ))}
              </ul>
              {g.rows.length > LIST_LIMIT && <p className="muted">{trFmt('… and {v0} more — Export CSV lists them all.', { v0: g.rows.length - LIST_LIMIT }, lang)}</p>}
            </div>
          ))}
        </details>
      )}
      {currentChanged && (
        <p className="compare-copy-note" data-testid="compare-current-changed">{tr("This drawing was changed after the comparison — click \"Compare again…\" to update the colours.")}</p>
      )}
      {shown.onlyInB.length > 0 && !importPreview && (
        <button
          ref={copyButtonRef}
          type="button"
          className="btn-secondary compare-import-btn"
          disabled={Boolean(copyBlockedReason)}
          title={copyBlockedReason ?? undefined}
          onClick={() => comparedDoc && !copyBlockedReason && setImportPreview({ res: importCompareEntitiesSafe(doc, comparedDoc, shown.onlyInB, session.raw.ignoredLayers), basis: previewBasis })}
        >
          {compareCopyLabel(shown.onlyInB.length, newer, lang, { from: comparedLabel, into: currentLabel })}
        </button>
      )}
      {shown.onlyInB.length > 0 && !importPreview && copyBlockedReason && !incompleteMessage &&
        (!needsMatchChoice || !comparedDoc || sourceChanged || doc.activeTraceId) && (
        <p className="compare-copy-note" data-testid="compare-copy-blocked">{copyBlockedReason}</p>
      )}
      {importPreview && (
        <div className="compare-import-confirm" role="alertdialog" aria-label={tr("Confirm import")}>
          <p>
            {tr("Copy")} <strong>{importPreview.res.imported}</strong> {importPreview.res.imported === 1 ? trBi('object', 'objekt', lang) : trBi('objects', 'objekter', lang)} {tr("from")} <strong>{comparedLabel}</strong> {tr("into")} <strong>{currentLabel}</strong>?
            {(importPreview.res.skippedDuplicates > 0 || importPreview.res.skippedEmpty > 0) && (
              <> {tr("Skipped:")} {importPreview.res.skippedDuplicates > 0 && `${importPreview.res.skippedDuplicates} ${importPreview.res.skippedDuplicates === 1 ? 'duplicate' : 'duplicates'}`}{importPreview.res.skippedDuplicates > 0 && importPreview.res.skippedEmpty > 0 && ', '}{importPreview.res.skippedEmpty > 0 && `${importPreview.res.skippedEmpty} zero-length ${importPreview.res.skippedEmpty === 1 ? 'object' : 'objects'}`}.</>
            )}
            {importPreview.res.renamedBlocks && importPreview.res.renamedBlocks.length > 0 && (
              <> {tr("Blocks that look different here are copied under a new name:")} {importPreview.res.renamedBlocks.map((r) => `${r.from} → ${r.to}`).join(', ')}.</>
            )}
            {copyTypes(importPreview.res.doc) && <> ({copyTypes(importPreview.res.doc)})</>}
            {moved.length > 0 && <> {tr("Moved objects stay at their current positions. Copies that would stack on them are skipped.")}</>}
            {changed.length > 0 && <> {trFmt(changed.length === 1 ? '{v0} changed object is not copied: this drawing keeps its own version of it.' : '{v0} changed objects are not copied: this drawing keeps its own version of them.', { v0: changed.length }, lang)}</>}
            {importPreview.res.offDestinationLayers.length > 0 && (
              <strong data-testid="compare-copy-offlayer">
                {' '}{tr("Some go on layers that are off or frozen in this drawing (")}{importPreview.res.offDestinationLayers.join(', ')}{tr("). Turn those layers on or thaw them to see the copies.")}
              </strong>
            )}
            {' '}{tr("One Ctrl+Z undoes the whole copy.")}
          </p>
          <div className="compare-action-row">
            <button
              type="button"
              className="btn-primary"
              disabled={importPreview.res.imported === 0 || Boolean(copyBlockedReason)}
              onClick={() => {
                if (copyBlockedReason) return;
                const res = importPreview.res;
                onCommitDoc((d) => {
                  if (d.activeTraceId || d.entities !== doc.entities || d.blocks !== doc.blocks || d.layers !== doc.layers) return d;
                  return { ...d, entities: res.doc.entities, blocks: res.doc.blocks, layers: res.doc.layers };
                }, true, {
                  onOutcome: (applied) => {
                    if (!applied) {
                      onLog(['DWGCOMPARE: Copy was not applied. Run Compare again to refresh the result.']);
                      return;
                    }
                    onLog([`DWGCOMPARE: Copied ${res.imported} object(s) from "${session.comparedName}" (skipped ${res.skippedDuplicates} duplicate(s), ${res.skippedEmpty} zero-length). Ctrl+Z undoes.`]);
                    onChangeSession(null);
                  },
                });
                setImportPreview(null);
              }}
            >
              {tr("Copy")} {objects(importPreview.res.imported)}
            </button>
            <button type="button" className="btn-secondary" autoFocus onClick={cancelCopy}>{tr("Cancel")}</button>
          </div>
        </div>
      )}
    </div>
  );
};
