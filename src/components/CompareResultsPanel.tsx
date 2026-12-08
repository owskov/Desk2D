import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Point2D } from '@geom/index';
import {
  CadDocument,
  CadEntity,
  DwgCompareResult,
  compareDrawings,
  entityBBox,
  importCompareEntitiesSafe,
  localeCsvSeparator,
} from '@core/index';
import { CompareFilterKind, compareResultToCsv, filterCompareResult } from '@export/index';
import { computeTiledViewportRects } from '@renderer/index';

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
}

export function compareSessionOverlay(session: CompareSession | null | undefined): DwgCompareResult | null {
  if (!session) return null;
  const shown = filterCompareResult(session.raw, session.filter);
  return session.currentIsNewer ? { ...shown, currentIsNewer: true } : shown;
}

/**
 * Guess whether `current` is the newer revision from the two names ("Plan_rev_B" vs "Plan_rev_A",
 * "v3" vs "v2", dates): natural sort order, later = newer. Returns false when the names give no hint.
 */
export function guessCurrentIsNewer(currentName: string, otherName: string): boolean {
  // Words beat sorting: "Plan_old" is older than "Plan", "Plan_final" newer than "Plan_draft".
  const word = (n: string, words: string) => new RegExp(`(^|[^a-zæøå])(${words})([^a-zæøå]|$)`, 'i').test(n);
  const rank = (n: string) => (word(n, 'old|older|gammel|previous|forrige|draft|udkast|superseded') ? -1 : word(n, 'new|newer|ny|final|latest|updated|revised') ? 1 : 0);
  const rc = rank(currentName), ro = rank(otherName);
  if (rc !== ro) return rc > ro;
  return currentName.localeCompare(otherName, undefined, { numeric: true, sensitivity: 'base' }) > 0;
}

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
  if (!Number.isFinite(minX)) return null;
  const pad = Math.max((maxX - minX + maxY - minY) * 0.12, 10);
  return [{ x: minX - pad, y: minY - pad }, { x: maxX + pad, y: maxY + pad }];
}

/**
 * Turns a world window into one with the pane's aspect ratio whose content sits in the part of the pane that is
 * NOT covered by a card docked on the right (`reservedRightPx`), so zooming never hides changes behind the card.
 * The canvas fits windows at 92 % of the pane; this is accounted for.
 */
export function fitWindowBesidePanel(
  win: [Point2D, Point2D],
  paneW: number,
  paneH: number,
  reservedRightPx: number,
): [Point2D, Point2D] {
  const minX = Math.min(win[0].x, win[1].x), maxX = Math.max(win[0].x, win[1].x);
  const minY = Math.min(win[0].y, win[1].y), maxY = Math.max(win[0].y, win[1].y);
  const freeW = paneW - reservedRightPx;
  if (!(paneW > 0 && paneH > 0) || freeW < paneW * 0.35) return win;
  const cw = maxX - minX, ch = maxY - minY;
  const visW = Math.max((cw * paneW) / freeW, (ch * paneW) / paneH);
  const visH = (visW * paneH) / paneW;
  const left = minX - ((visW * freeW) / paneW - cw) / 2;
  const cx = left + visW / 2, cy = (minY + maxY) / 2;
  const hw = (visW * 0.92) / 2, hh = (visH * 0.92) / 2;
  return [{ x: cx - hw, y: cy - hh }, { x: cx + hw, y: cy + hh }];
}

type ScreenRect = Pick<DOMRectReadOnly, 'left' | 'top' | 'right' | 'bottom'>;

/** Fit the world window into the largest usable view of its aspect ratio between the visible panels. */
function fitWindowAroundPanels(win: [Point2D, Point2D], pane: DOMRect, panels: ScreenRect[]): [Point2D, Point2D] {
  const gap = 8;
  let free: ScreenRect[] = [{ left: pane.left, top: pane.top, right: pane.right, bottom: pane.bottom }];
  for (const panel of panels) {
    free = free.flatMap((area) => {
      const left = panel.left - gap, right = panel.right + gap;
      const top = panel.top - gap, bottom = panel.bottom + gap;
      if (right <= area.left || left >= area.right || bottom <= area.top || top >= area.bottom) return [area];
      // Any rectangle that avoids this obstacle fits in at least one of these four strips.
      return [
        { ...area, right: left },
        { ...area, left: right },
        { ...area, bottom: top },
        { ...area, top: bottom },
      ].filter((piece) => piece.right > piece.left && piece.bottom > piece.top);
    });
  }

  const worldWidth = win[1].x - win[0].x;
  const worldHeight = win[1].y - win[0].y;
  let best: ScreenRect | undefined;
  let scale = 0;
  for (const area of free) {
    const fit = Math.min((area.right - area.left) / worldWidth, (area.bottom - area.top) / worldHeight);
    if (fit > scale) {
      scale = fit;
      best = area;
    }
  }
  if (!best) return win;
  const x = (win[0].x + win[1].x) / 2 + (pane.left + pane.right - best.left - best.right) / (2 * scale);
  const y = (win[0].y + win[1].y) / 2 + (best.top + best.bottom - pane.top - pane.bottom) / (2 * scale);
  // The canvas fits a zoom window at 92% of the pane. Compensate so the computed scale is applied exactly.
  const halfWidth = pane.width * 0.92 / (2 * scale);
  const halfHeight = pane.height * 0.92 / (2 * scale);
  return [{ x: x - halfWidth, y: y - halfHeight }, { x: x + halfWidth, y: y + halfHeight }];
}

interface CompareResultsPanelProps {
  session: CompareSession;
  doc: CadDocument;
  hasActiveCommand: boolean;
  parametricDockOpen: boolean;
  comparedDoc: CadDocument | null;
  onChangeSession: (next: CompareSession | null) => void;
  onCommitDoc: (patch: (d: CadDocument) => CadDocument, pushUndo?: boolean, opts?: { onOutcome: (applied: boolean) => void }) => void;
  onLog: (lines: string[]) => void;
  onZoomWindow: (p1: Point2D, p2: Point2D) => void;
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
  doc,
  hasActiveCommand,
  parametricDockOpen,
  comparedDoc,
  onChangeSession,
  onCommitDoc,
  onLog,
  onZoomWindow,
  onDownloadBlob,
  onReopenCompare,
}) => {
  const shown = filterCompareResult(session.raw, session.filter);
  const moved = shown.moved ?? [];
  // The confirmation is bound to the exact list it was computed for; any change (filter, run, drawing) resets it.
  // (Not on doc itself: zoom and pan change doc.camera and must not drop the confirmation.)
  const previewBasis = [session.raw, session.filter, doc.entities, doc.blocks, doc.layers, comparedDoc?.entities, comparedDoc?.blocks, comparedDoc?.layers] as const;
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
  const totalChanges = shown.onlyInA.length + shown.onlyInB.length + moved.length;
  const newer = Boolean(session.currentIsNewer);
  const olderName = newer ? session.comparedName : session.currentName;
  const newerName = newer ? session.currentName : session.comparedName;
  const removedCount = newer ? shown.onlyInB.length : shown.onlyInA.length;
  const addedCount = newer ? shown.onlyInA.length : shown.onlyInB.length;

  const zoomToChanges = () => {
    const win = compareChangeWindow(shown, doc, comparedDoc);
    if (!win) return;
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
      if (parametricDock || sideDocks.length > 0) {
        const obstacles = [card, ...sideDocks];
        if (parametricDock) obstacles.push(parametricDock.getBoundingClientRect());
        fitted = fitWindowAroundPanels(win, pane, obstacles);
      } else if (card.top < pane.top + pane.height / 2 && card.left > pane.left + pane.width / 2) {
        fitted = fitWindowBesidePanel(win, pane.width, pane.height, pane.right - card.left + 12);
      }
    }
    onZoomWindow(fitted[0], fitted[1]);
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
    <div ref={panelRef} className="compare-results-panel" data-testid="compare-results-panel" role="region" aria-label="DWG Compare result" onMouseDown={(e) => e.stopPropagation()}>
      <div className="compare-results-head">
        <strong>DWG Compare</strong>
        <button type="button" className="cmd-cancel-x" aria-label="Clear compare result" title="Clear overlay" onClick={() => { onChangeSession(null); onLog(['DWGCOMPARE: Cleared comparison overlay.']); }}>✕</button>
      </div>
      <div className="compare-results-names">
        <span title={olderName}>Older: <strong>{olderName}</strong>{newer ? '' : ' (this drawing)'}</span>
        <span title={newerName}>Newer: <strong>{newerName}</strong>{newer ? ' (this drawing)' : ''}</span>
      </div>
      <ul className="compare-legend">
        <li><span className="swatch" style={{ background: '#ef4444' }} />Removed — only in the older drawing: <strong data-testid="compare-count-removed">{removedCount}</strong></li>
        <li><span className="swatch" style={{ background: '#22c55e' }} />Added — only in the newer drawing: <strong data-testid="compare-count-added">{addedCount}</strong></li>
        <li><span className="swatch" style={{ background: '#3b82f6' }} />Moved (faded = old place, arrow = new place): <strong data-testid="compare-count-moved">{moved.length}</strong></li>
        <li className="muted">Unchanged: {shown.unchanged.length}{session.raw.skippedHidden ? ` · Ignored on hidden layers: ${session.raw.skippedHidden}` : ''}</li>
      </ul>
      {incompleteMessage && <p className="warning-box" data-testid="compare-moves-incomplete">{incompleteMessage}</p>}
      {totalChanges === 0 && <p className="prop-hint">No differences found{session.filter !== 'all' ? ' for this filter' : ''}.</p>}
      {(needsIdentityChoice || session.dxfIdentity) && (
        <div className={needsIdentityChoice ? 'warning-box' : undefined} data-testid="compare-dxf-identity-choice">
          {needsIdentityChoice && <p>
            {comparedDoc
              ? 'DXF handles and drawing positions suggest different changes. Choose before copying or exporting.'
              : 'Reopen the compared drawing and run Compare again to choose a DXF match before exporting.'}
          </p>}
          {comparedDoc && (
            <div className="compare-action-row" role="group" aria-label="DXF matching method">
              <button type="button" className={session.dxfIdentity === 'positions' ? 'mini-btn accent' : 'mini-btn'} aria-pressed={session.dxfIdentity === 'positions'} onClick={() => chooseIdentity('positions')}>Match positions</button>
              <button type="button" className={session.dxfIdentity === 'handles' ? 'mini-btn accent' : 'mini-btn'} aria-pressed={session.dxfIdentity === 'handles'} onClick={() => chooseIdentity('handles')}>Use preserved handles</button>
            </div>
          )}
          {!comparedDoc && session.dxfIdentity && <p>Matched by {session.dxfIdentity === 'positions' ? 'drawing position' : 'DXF handle'}.</p>}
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
                <summary>{saveMatchCount} possible moves without matching DXF handles</summary>
                <ul>
                  {possibleSaveMoves.map(({ from, to }, index) => <li key={index}>{formatLocation(from)} in this drawing → {formatLocation(to)} in the other drawing</li>)}
                </ul>
              </details>}
              <div className="compare-action-row" role="group" aria-label="Position matching for objects with different DXF handles">
                <button type="button" className={session.matchDxfSaveMove === false ? 'mini-btn accent' : 'mini-btn'} aria-pressed={session.matchDxfSaveMove === false} onClick={() => chooseIdentity(session.dxfIdentity, false)}>Keep separate</button>
                <button type="button" className={session.matchDxfSaveMove === true ? 'mini-btn accent' : 'mini-btn'} aria-pressed={session.matchDxfSaveMove === true} onClick={() => chooseIdentity(session.dxfIdentity, true)}>{saveMatchCount === 1 ? 'Match as a move' : `Match ${saveMatchCount} moves`}</button>
              </div>
            </>
          ) : <p>Reopen the compared drawing and run Compare again to resolve the proposed matches before exporting.</p>}
        </div>
      )}
      {!comparedDoc && session.matchDxfSaveMove !== undefined && <p className="prop-hint">{session.matchDxfSaveMove ? 'Objects matched as a move.' : 'Objects kept separate.'}</p>}
      <div className="compare-filter-row" role="group" aria-label="Show changes">
        {FILTERS.map((f) => (
          <button
            key={f.key}
            type="button"
            className={`mini-btn ${session.filter === f.key ? 'accent' : ''}`}
            aria-pressed={session.filter === f.key}
            onClick={() => onChangeSession({ ...session, filter: f.key })}
          >
            {f.label}
          </button>
        ))}
      </div>
      <div className="compare-action-row">
        <button type="button" className="mini-btn" disabled={totalChanges === 0} onClick={zoomToChanges}>Zoom to changes</button>
        <button
          type="button"
          className="mini-btn"
          disabled={Boolean(exportBlockedReason)}
          title={exportBlockedReason}
          onClick={() => {
            const csv = compareResultToCsv(shown, { current: session.currentName, compared: session.comparedName, currentIsNewer: newer }, localeCsvSeparator());
            onDownloadBlob(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }), `${doc.name.replace(/[\\/:*?"<>|\s]+/g, '_')}_compare.csv`);
            onLog(['DWGCOMPARE: Exported the list of changes as CSV.']);
          }}
        >
          Export CSV
        </button>
        <button type="button" className="mini-btn" onClick={onReopenCompare}>Compare again…</button>
      </div>
      {currentChanged && (
        <p className="compare-copy-note" data-testid="compare-current-changed">This drawing was changed after the comparison — click "Compare again…" to update the colours.</p>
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
          {newer
            ? `Copy ${shown.onlyInB.length} removed ${shown.onlyInB.length === 1 ? 'object' : 'objects'} back into this drawing…`
            : `Copy ${shown.onlyInB.length} added ${shown.onlyInB.length === 1 ? 'object' : 'objects'} into this drawing…`}
        </button>
      )}
      {shown.onlyInB.length > 0 && !importPreview && copyBlockedReason && !incompleteMessage &&
        (!needsMatchChoice || !comparedDoc || sourceChanged || doc.activeTraceId) && (
        <p className="compare-copy-note" data-testid="compare-copy-blocked">{copyBlockedReason}</p>
      )}
      {importPreview && (
        <div className="compare-import-confirm" role="alertdialog" aria-label="Confirm import">
          <p>
            Copy <strong>{importPreview.res.imported}</strong> {importPreview.res.imported === 1 ? 'object' : 'objects'} from <strong>{session.comparedName}</strong> into <strong>{session.currentName}</strong>?
            {(importPreview.res.skippedDuplicates > 0 || importPreview.res.skippedEmpty > 0) && (
              <> Skipped: {importPreview.res.skippedDuplicates > 0 && `${importPreview.res.skippedDuplicates} ${importPreview.res.skippedDuplicates === 1 ? 'duplicate' : 'duplicates'}`}{importPreview.res.skippedDuplicates > 0 && importPreview.res.skippedEmpty > 0 && ', '}{importPreview.res.skippedEmpty > 0 && `${importPreview.res.skippedEmpty} zero-length ${importPreview.res.skippedEmpty === 1 ? 'object' : 'objects'}`}.</>
            )}
            {importPreview.res.renamedBlocks && importPreview.res.renamedBlocks.length > 0 && (
              <> Blocks that look different here are copied under a new name: {importPreview.res.renamedBlocks.map((r) => `${r.from} → ${r.to}`).join(', ')}.</>
            )}
            {moved.length > 0 && <> Moved objects stay at their current positions. Copies that would stack on them are skipped.</>}
            {importPreview.res.offDestinationLayers.length > 0 && (
              <strong data-testid="compare-copy-offlayer">
                {' '}Some go on layers that are off or frozen in this drawing ({importPreview.res.offDestinationLayers.join(', ')}).
                Turn those layers on or thaw them to see the copies.
              </strong>
            )}
            {' '}Undo with Ctrl+Z.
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
              Copy {importPreview.res.imported} {importPreview.res.imported === 1 ? 'object' : 'objects'}
            </button>
            <button type="button" className="btn-secondary" autoFocus onClick={cancelCopy}>Cancel</button>
          </div>
        </div>
      )}
    </div>
  );
};
