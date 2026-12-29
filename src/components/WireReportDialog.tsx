import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { entityBBox, isEntityVisible, type CadDocument } from '@core/index';
import type { UxCanvasOverlay, UxInspectMarker } from '@renderer/index';
import { autoNumberWireNets, duplicateWireNumbers, findDuplicateDesignators, fixComponentDesignators, generateElectricalCrossRefReport, selectedWireConnection, setWireNumber, wireReportToTableEntity } from '@niche/index';
import { historyLine, historyLineCount } from '@core/historyMessage';
import { useUiI18n } from './UiLanguageContext';
import './wireReport.css';

export interface WireReportDialogProps {
  doc: CadDocument;
  onClose: () => void;
  onCommitDoc: (patch: (d: CadDocument) => CadDocument, pushUndo?: boolean) => void;
  onLog: (lines: string[]) => void;
  selectedIds: ReadonlySet<string>;
  onSelectIds: (ids: Set<string>) => void;
  onDownloadBlob: (blob: Blob, filename: string) => void;
  onOpenSymbolLibrary?: () => void;
  onRunHostAction?: (action: string) => void;
  onUxOverlayChange?: (overlay: UxCanvasOverlay | null) => void;
}

/**
 * WIREREPORT: the single place for the electrical wire list — a full table (no truncation) with
 * component designators (F1, S1, H1 …), CSV download and "Place Table on Drawing" (click where the table goes).
 */
export const WireReportDialog: React.FC<WireReportDialogProps> = ({
  doc,
  onClose,
  onCommitDoc,
  onLog,
  selectedIds,
  onSelectIds,
  onDownloadBlob,
  onOpenSymbolLibrary,
  onRunHostAction,
  onUxOverlayChange,
}) => {
  const { tr: __tr, lang, localeRev } = useUiI18n();
  const report = useMemo(() => generateElectricalCrossRefReport(doc, lang), [doc, lang, localeRev]);
  const duplicates = useMemo(() => findDuplicateDesignators(doc), [doc]);
  const sameNumbers = useMemo(() => duplicateWireNumbers(doc), [doc]);
  const rows = report.wires;
  const bodyRef = useRef<HTMLDivElement>(null);

  // The dialog host sits outside the workspace. Follow its usable height as the
  // command log or ribbon resizes, without resizing or moving the drawing again.
  useLayoutEffect(() => {
    const card = bodyRef.current?.closest<HTMLElement>('.modal-card');
    const workspace = card?.closest('.cad-app')?.querySelector<HTMLElement>('.cad-workspace');
    if (!card || !workspace || !rows.length) return;
    const align = () => {
      const { top, height } = workspace.getBoundingClientRect();
      if (height >= 260) {
        card.style.setProperty('--wire-top', top + 'px');
        card.style.setProperty('--wire-height', height + 'px');
      } else {
        card.style.removeProperty('--wire-top');
        card.style.removeProperty('--wire-height');
      }
    };
    align();
    const observer = new ResizeObserver(align);
    observer.observe(workspace);
    return () => {
      observer.disconnect();
      card.style.removeProperty('--wire-top');
      card.style.removeProperty('--wire-height');
    };
  }, [rows.length]);
  const fileBase = (doc.name || 'drawing').replace(/[\\/:*?"<>|]+/g, '_');
  // What Renumber would do: the user's own numbers are kept unless the user chooses to renumber every wire.
  const plan = useMemo(() => autoNumberWireNets(doc), [doc]);
  const planChanges = plan.count > 0 && (plan.doc.wireNets ?? []).some((n, i) => n.wireNumber !== doc.wireNets?.[i]?.wireNumber);
  const needsRenumber = planChanges || plan.kept > 0;
  const [askRenumber, setAskRenumber] = useState(false);
  const renumber = (all: boolean) => {
    setAskRenumber(false);
    const res = autoNumberWireNets(doc, undefined, 1, undefined, { all });
    if (res.count === 0) return;
    onCommitDoc((d) => autoNumberWireNets(d, undefined, 1, undefined, { all }).doc, true);
    onLog([
      historyLineCount(res.count,
        'AUTOWIRENUM: Renumbered 1 wire {first}…{last} (labels on the drawing updated).',
        'AUTOWIRENUM: Renumbered {count} wires {first}…{last} (labels on the drawing updated).', { first: res.first, last: res.last }),
      ...(res.kept > 0 && !all ? [historyLineCount(res.kept,
        'AUTOWIRENUM: Kept 1 wire number you set yourself.',
        'AUTOWIRENUM: Kept {count} wire numbers you set yourself.')] : []),
    ]);
  };

  // By connection, not by number: two wires may have the same number (the list warns, it does not refuse).
  const wires = useMemo(() => {
    const byNet = new Map<string, { line?: string; ids: Set<string> }>();
    for (const net of doc.wireNets ?? []) {
      const wire = { line: net.entityId, ids: new Set<string>() };
      if (net.entityId) wire.ids.add(net.entityId);
      if (net.labelEntityId) wire.ids.add(net.labelEntityId);
      byNet.set(net.id, wire);
    }
    return byNet;
  }, [doc.wireNets]);

  const [previewNet, setPreviewNet] = useState<string | null>(null);
  const [editingNet, setEditingNetState] = useState<string | null>(null);
  // Enter and the blur that follows must commit once (one Undo step).
  const editingRef = useRef<string | null>(null);
  const setEditingNet = (id: string | null) => {
    editingRef.current = id;
    setEditingNetState(id);
  };
  const selected = rows.filter(({ netId }) => {
    const line = wires.get(netId)?.line;
    return line && selectedIds.has(line);
  });
  const selectedNet = selected.length === 1 ? selected[0].netId : null;
  const selectedNumber = selected.length === 1 ? selected[0].wireNumber : null;
  const selectedLine = selectedNet && wires.get(selectedNet)?.line;
  const initialFocusWire = selected[0]?.netId ?? rows.find(w => wires.get(w.netId)?.ids.size)?.netId ?? null;
  const preview = previewNet && previewNet !== selectedNet ? wires.get(previewNet) : null;

  const commitNumber = (netId: string, oldNumber: string, value: string) => {
    if (editingRef.current !== netId) return;
    setEditingNet(null);
    const typed = value.trim();
    if (!typed || typed === oldNumber) return;
    const next = setWireNumber(doc, netId, typed);
    if (!next) return;
    onCommitDoc((d) => setWireNumber(d, netId, typed) ?? d, true);
    const others = duplicateWireNumbers(next).includes(typed) ? 1 : 0;
    onLog([
      historyLine('WIREREPORT: Wire {old} is now {new}.', { old: oldNumber, new: typed }),
      ...(others > 0 ? [historyLine('WIREREPORT: Note: another wire also has number {new}.', { new: typed })] : []),
    ]);
  };

  // Keep the selected wire outlined while the user inspects a different row.
  const markers = useMemo(() => {
    const items: UxInspectMarker[] = [];
    const mark = (id: string, hover: boolean) => {
      const line = doc.entities.find(entity => entity.id === id);
      if (!line || !isEntityVisible(line, doc)) return;
      const box = !hover && entityBBox(line, doc);
      if (box) items.push({ kind: 'match', box });
      const wire = selectedWireConnection(doc, new Set([id]));
      for (const pin of wire?.terminals ?? []) {
        items.push({ ...pin, terminal: true, kind: hover ? 'issue' : 'match' });
      }
    };
    if (selectedLine) mark(selectedLine, false);
    if (preview?.line) mark(preview.line, true);
    return items.length ? items : undefined;
  }, [doc, selectedLine, preview]);
  useEffect(() => {
    onUxOverlayChange?.(markers || preview
      ? { markers, highlightIds: preview?.ids, activeHighlightId: preview?.line }
      : null);
  }, [markers, preview, onUxOverlayChange]);
  useEffect(() => () => onUxOverlayChange?.(null), [onUxOverlayChange]);

  return (
    <>
      <div className="modal-header">
        <h3 title="WIREREPORT">{__tr("Wire List")}</h3>
        <span className="wire-selection" role="status">
          {selected.length > 0 && <>{__tr("Selected")} · {selectedNumber ?? selected.length}</>}
        </span>
        <button type="button" onClick={onClose} aria-label={__tr("Close dialog")} title={__tr("Close (Esc)")}>✕</button>
      </div>
      <div ref={bodyRef} className="modal-body" data-testid="wire-report-dialog">
        {rows.length === 0 ? (
          <div data-testid="wire-report-empty" style={{ display: 'grid', gap: 10, fontSize: 12.5 }}>
            <p style={{ margin: 0 }}>
              {__tr("No wires in this drawing yet. Place")} <strong>{__tr("Electrical")}</strong> {__tr("symbols from the Symbol Library, then connect their pin ends with")} <strong>{__tr("Connect Wire")}</strong> {__tr("(WIRECONNECT). Each wire gets a number (W001 …) shown on the drawing.")}
            </p>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {onOpenSymbolLibrary && (
                <button
                  type="button"
                  className="btn-primary"
                  data-autofocus=""
                  onClick={() => {
                    onClose();
                    onOpenSymbolLibrary();
                  }}
                >
                  {__tr("Open Symbol Library →")}
                </button>
              )}
              {onRunHostAction && (
                <button
                  type="button"
                  className="btn-secondary"
                  data-autofocus={!onOpenSymbolLibrary ? '' : undefined}
                  onClick={() => {
                    onClose();
                    onRunHostAction('command:WIRECONNECT');
                  }}
                >
                  {__tr("Connect Wires on Canvas →")}
                </button>
              )}
            </div>
          </div>
        ) : (
          <>
            <p className="prop-hint" style={{ margin: '0 0 8px' }}>
              {rows.length} {__tr(rows.length === 1 ? "wire" : "wires")} · {__tr("Hover to highlight a wire. Click a row to replace the selection.")} {__tr("✎ changes a wire number.")}
            </p>
            {sameNumbers.length > 0 && (
              <div className="prop-hint wire-same-numbers" role="status" data-testid="wire-report-same-numbers" style={{ margin: '0 0 8px' }}>
                {__tr("⚠ Several wires have the same number:")} <strong>{sameNumbers.join(', ')}</strong>
              </div>
            )}
            {duplicates.length > 0 && (
              <div className="prop-hint" data-testid="wire-report-duplicates" style={{ margin: '0 0 8px', display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <span>
                  {__tr("⚠ Same designation on several components:")} <strong>{duplicates.join(', ')}</strong> (copied symbols?).
                </span>
                <button
                  type="button"
                  className="mini-btn"
                  data-testid="wire-report-fix-designators"
                  onClick={() => {
                    const res = fixComponentDesignators(doc);
                    onCommitDoc((d) => fixComponentDesignators(d).doc, true);
                    onLog([`WIREREPORT: Gave ${res.changed} component(s) a unique designation.`]);
                  }}
                >
                  {__tr("Fix designations")}
                </button>
              </div>
            )}
            <div className="wire-table-scroll" style={{ overflow: 'auto', border: '1px solid var(--border)', borderRadius: 4 }}>
              <table className="wire-list" data-testid="wire-report-table" style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                <thead>
                  <tr style={{ position: 'sticky', top: 0, background: 'var(--bg-chrome)' }}>
                    {['Wire', 'From', 'Pin', 'To', 'Pin', 'Signal'].map((h, i) => (
                      <th key={`${h}-${i}`} scope="col" style={{ textAlign: 'left', padding: '4px 8px', borderBottom: '1px solid var(--border)' }}>
                        {__tr(h)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((w) => {
                    const wire = wires.get(w.netId);
                    const isSelected = !!wire?.line && selectedIds.has(wire.line);
                    const show = () => setPreviewNet(w.netId);
                    const clear = () => setPreviewNet(null);
                    const twin = sameNumbers.includes(w.wireNumber);
                    return (
                      <tr
                        key={w.netId}
                        className={preview && previewNet === w.netId ? 'wire-preview' : undefined}
                        onMouseEnter={show}
                        onMouseLeave={clear}
                        onClick={() => {
                          if (wire?.ids.size) onSelectIds(new Set(wire.ids));
                        }}
                      >
                        <td className="wire-number-cell" style={{ padding: '0 8px', fontFamily: 'var(--font-mono)' }}>
                          {editingNet === w.netId ? (
                            <input
                              className="wire-number-input"
                              data-testid="wire-number-input"
                              aria-label={__tr("Wire number")}
                              defaultValue={w.wireNumber}
                              autoFocus
                              maxLength={40}
                              onFocus={(event) => event.currentTarget.select()}
                              onClick={(event) => event.stopPropagation()}
                              onKeyDown={(event) => {
                                event.stopPropagation();
                                if (event.key === 'Enter') commitNumber(w.netId, w.wireNumber, event.currentTarget.value);
                                if (event.key === 'Escape') setEditingNet(null);
                              }}
                              onBlur={(event) => commitNumber(w.netId, w.wireNumber, event.currentTarget.value)}
                            />
                          ) : wire?.ids.size ? (
                            <>
                            <button
                              type="button"
                              aria-pressed={isSelected}
                              data-autofocus={w.netId === initialFocusWire ? '' : undefined}
                              onDoubleClick={(event) => {
                                event.stopPropagation();
                                setEditingNet(w.netId);
                              }}
                              onFocus={(event) => {
                                const card = bodyRef.current?.closest('.modal-card');
                                if (event.currentTarget.matches(':focus-visible') && event.relatedTarget instanceof Node && card?.contains(event.relatedTarget)) show();
                              }}
                              onBlur={clear}
                              onKeyDown={(event) => {
                                if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
                                event.preventDefault();
                                const row = event.currentTarget.closest('tr');
                                const next = event.key === 'ArrowUp' ? row?.previousElementSibling : row?.nextElementSibling;
                                next?.querySelector('button')?.focus();
                              }}
                            >
                              <span aria-hidden="true" className="wire-check">{isSelected ? '✓' : ''}</span>
                              {w.wireNumber}
                              {twin && <span className="wire-twin" title={__tr("Another wire has the same number")}> ⚠</span>}
                            </button>
                            <button
                              type="button"
                              className="wire-edit"
                              data-testid="wire-number-edit"
                              aria-label={__tr("Change number")}
                              title={__tr("Change this wire's number")}
                              onClick={(event) => {
                                event.stopPropagation();
                                setEditingNet(w.netId);
                              }}
                            >
                              ✎
                            </button>
                            </>
                          ) : w.wireNumber}
                        </td>
                        <td style={{ padding: '3px 8px' }} title={w.fromSymbol}>{w.fromComponent}</td>
                        <td style={{ padding: '3px 8px' }}>{w.fromPin}</td>
                        <td style={{ padding: '3px 8px' }} title={w.toSymbol}>{w.toComponent}</td>
                        <td style={{ padding: '3px 8px' }}>{w.toPin}</td>
                        <td style={{ padding: '3px 8px' }}>{w.signal}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
      {askRenumber && (
        <div className="wire-renumber-ask" role="group" aria-label={__tr("Renumber wires")} data-testid="wire-renumber-ask">
          <p>
            {plan.kept === 1
              ? __tr("1 wire number you set yourself is kept.")
              : __tr("{count} wire numbers you set yourself are kept.").replace('{count}', String(plan.kept))}
          </p>
          <div className="wire-renumber-actions">
            {planChanges && (
              <button type="button" className="btn-primary" data-autofocus="" data-testid="wire-renumber-others" onClick={() => renumber(false)}>
                {__tr("Renumber the others")} ({plan.count})
              </button>
            )}
            <button type="button" className="btn-secondary" data-autofocus={planChanges ? undefined : ''} data-testid="wire-renumber-all" onClick={() => renumber(true)}>
              {__tr("Renumber all wires")}
            </button>
            <button type="button" className="btn-secondary" onClick={() => setAskRenumber(false)}>{__tr("Cancel")}</button>
          </div>
        </div>
      )}
      <div className="modal-footer">
        <button type="button" className="btn-secondary" onClick={onClose}>{__tr("Close")}</button>
        {rows.length > 0 && needsRenumber && (
          <button
            type="button"
            className="btn-secondary"
            data-testid="wire-renumber"
            aria-expanded={plan.kept > 0 ? askRenumber : undefined}
            title={__tr("Renumber the wires in drawing order. Numbers you set yourself are kept unless you choose all.")}
            onClick={() => (plan.kept > 0 ? setAskRenumber((v) => !v) : renumber(false))}
          >
            {__tr("Renumber…")}
          </button>
        )}
        {rows.length > 0 && (
          <button
            type="button"
            className="btn-secondary"
            data-testid="wire-report-csv"
            onClick={() => {
              onDownloadBlob(new Blob([`﻿${report.csv}`], { type: 'text/csv;charset=utf-8' }), `${fileBase}_wires.csv`);
              onLog([`WIREREPORT: ${__tr('CSV downloaded')} · ${fileBase}_wires.csv · ${__tr('Wire List')} (${rows.length})`]);
            }}
          >
            {__tr("Download CSV")}
          </button>
        )}
        {rows.length > 0 && (
          <button
            type="button"
            className="btn-primary"
            data-testid="wire-report-insert-table"
            title={__tr("Close this list and click on the drawing where the table goes (live preview + OSNAP)")}
            onClick={() => {
              if (onRunHostAction) {
                onClose();
                onRunHostAction('placeWireTable');
                return;
              }
              const place = { x: doc.camera.x, y: doc.camera.y };
              const tbl = wireReportToTableEntity(report, doc, place, lang);
              onCommitDoc((d) => ({ ...d, entities: [...d.entities, tbl] }), true);
              onSelectIds(new Set([tbl.id]));
              onLog([`WIREREPORT: Inserted the wire list as a table (${rows.length} rows) at the view centre.`]);
              onClose();
            }}
          >
            {__tr("Place Table on Drawing →")}
          </button>
        )}
      </div>
    </>
  );
};
