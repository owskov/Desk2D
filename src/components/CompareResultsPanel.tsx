import React, { useEffect, useRef, useState } from 'react';
import type { Point2D } from '@geom/index';
import {
  CadDocument,
  CadEntity,
  DwgCompareResult,
  entityBBox,
  importCompareEntitiesSafe,
} from '@core/index';
import { CompareFilterKind, compareResultToCsv, filterCompareResult } from '@export/index';

/** A finished DWG Compare run, kept on the tab so the result panel survives closing the Compare dialog. */
export interface CompareSession {
  raw: DwgCompareResult;
  filter: CompareFilterKind;
  currentName: string;
  comparedName: string;
  comparedDocId: string;
}

export function compareSessionOverlay(session: CompareSession | null | undefined): DwgCompareResult | null {
  return session ? filterCompareResult(session.raw, session.filter) : null;
}

/** World window around every change (removed, added and moved objects), padded for visibility. */
export function compareChangeWindow(res: DwgCompareResult, current: CadDocument, compared: CadDocument | null): [Point2D, Point2D] | null {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const add = (e: CadEntity, d: CadDocument | null) => {
    if (!d) return;
    const b = entityBBox(e, d);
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

interface CompareResultsPanelProps {
  session: CompareSession;
  doc: CadDocument;
  comparedDoc: CadDocument | null;
  onChangeSession: (next: CompareSession | null) => void;
  onCommitDoc: (patch: (d: CadDocument) => CadDocument, pushUndo?: boolean) => void;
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
  const [importPreview, setImportPreview] = useState<ReturnType<typeof importCompareEntitiesSafe> | null>(null);
  const totalChanges = shown.onlyInA.length + shown.onlyInB.length + moved.length;

  const panelRef = useRef<HTMLDivElement | null>(null);
  const zoomToChanges = () => {
    const win = compareChangeWindow(shown, doc, comparedDoc);
    if (!win) return;
    const card = panelRef.current?.getBoundingClientRect();
    const pane = panelRef.current?.parentElement?.getBoundingClientRect();
    // Only a card docked at the top right covers the drawing beside it (on narrow screens it docks at the bottom).
    const dockedRight = card && pane && card.top < pane.top + pane.height / 2 && card.left > pane.left + pane.width / 2;
    const fitted = card && pane && dockedRight ? fitWindowBesidePanel(win, pane.width, pane.height, pane.right - card.left + 12) : win;
    onZoomWindow(fitted[0], fitted[1]);
  };
  // A new compare run zooms to its changes once (visible outcome, AGENTS.md §7.3).
  useEffect(() => {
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
        <span title={session.currentName}>This drawing: <strong>{session.currentName}</strong></span>
        <span title={session.comparedName}>Compared with: <strong>{session.comparedName}</strong></span>
      </div>
      <ul className="compare-legend">
        <li><span className="swatch" style={{ background: '#ef4444' }} />Only in this drawing (removed in the other): <strong data-testid="compare-count-removed">{shown.onlyInA.length}</strong></li>
        <li><span className="swatch" style={{ background: '#22c55e' }} />Only in {session.comparedName} (added): <strong data-testid="compare-count-added">{shown.onlyInB.length}</strong></li>
        <li><span className="swatch" style={{ background: '#3b82f6' }} />Moved (faded = old place, arrow = new place): <strong data-testid="compare-count-moved">{moved.length}</strong></li>
        <li className="muted">Unchanged: {shown.unchanged.length}{session.raw.skippedHidden ? ` · ${session.raw.skippedHidden} object(s) on hidden layers ignored` : ''}</li>
      </ul>
      {totalChanges === 0 && <p className="prop-hint">No differences found{session.filter !== 'all' ? ' for this filter' : ''}.</p>}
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
          onClick={() => {
            const csv = compareResultToCsv(shown, { current: session.currentName, compared: session.comparedName });
            onDownloadBlob(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }), `${doc.name.replace(/\W+/g, '_')}_compare.csv`);
            onLog(['DWGCOMPARE: Exported the list of changes as CSV.']);
          }}
        >
          Export CSV
        </button>
        <button type="button" className="mini-btn" onClick={onReopenCompare}>Compare again…</button>
      </div>
      {shown.onlyInB.length > 0 && !importPreview && (
        <button
          type="button"
          className="btn-secondary compare-import-btn"
          disabled={!comparedDoc}
          title={comparedDoc ? undefined : 'The compared drawing is no longer open.'}
          onClick={() => comparedDoc && setImportPreview(importCompareEntitiesSafe(doc, comparedDoc, shown.onlyInB))}
        >
          Copy {shown.onlyInB.length} added object(s) into this drawing…
        </button>
      )}
      {importPreview && (
        <div className="compare-import-confirm" role="alertdialog" aria-label="Confirm import">
          <p>
            Copy <strong>{importPreview.imported}</strong> object(s) into <strong>{session.currentName}</strong>?
            {(importPreview.skippedDuplicates > 0 || importPreview.skippedEmpty > 0) && (
              <> Skipped: {importPreview.skippedDuplicates > 0 && `${importPreview.skippedDuplicates} exact copy/copies of existing objects`}{importPreview.skippedDuplicates > 0 && importPreview.skippedEmpty > 0 && ', '}{importPreview.skippedEmpty > 0 && `${importPreview.skippedEmpty} zero-length object(s)`}.</>
            )}
            {' '}Undo with Ctrl+Z.
          </p>
          <div className="compare-action-row">
            <button
              type="button"
              className="btn-primary"
              disabled={importPreview.imported === 0}
              onClick={() => {
                const src = comparedDoc;
                if (!src) return;
                let count = 0;
                onCommitDoc((d) => {
                  const res = importCompareEntitiesSafe(d, src, shown.onlyInB);
                  count = res.imported;
                  return res.doc;
                }, true);
                onLog([`DWGCOMPARE: Copied ${count || importPreview.imported} added object(s) from "${session.comparedName}" (skipped ${importPreview.skippedDuplicates} duplicate(s), ${importPreview.skippedEmpty} zero-length).`]);
                setImportPreview(null);
                onChangeSession(null);
              }}
            >
              Copy {importPreview.imported} object(s)
            </button>
            <button type="button" className="btn-secondary" onClick={() => setImportPreview(null)}>Cancel</button>
          </div>
        </div>
      )}
    </div>
  );
};
