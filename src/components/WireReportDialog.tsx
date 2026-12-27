import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { entityBBox, isEntityVisible, type CadDocument } from '@core/index';
import type { UxCanvasOverlay, UxInspectMarker } from '@renderer/index';
import { autoNumberWireNets, findDuplicateDesignators, fixComponentDesignators, generateElectricalCrossRefReport, selectedWireConnection, wireReportToTableEntity } from '@niche/index';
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
  const needsRenumber = rows.some((w, i) => w.wireNumber !== `W${String(i + 1).padStart(3, '0')}`);

  const wires = useMemo(() => {
    const byNumber = new Map<string, { line?: string; ids: Set<string> }>();
    for (const net of doc.wireNets ?? []) {
      const wire = byNumber.get(net.wireNumber) ?? { line: net.entityId, ids: new Set<string>() };
      if (net.entityId) wire.ids.add(net.entityId);
      if (net.labelEntityId) wire.ids.add(net.labelEntityId);
      byNumber.set(net.wireNumber, wire);
    }
    return byNumber;
  }, [doc.wireNets]);

  const [previewNumber, setPreviewNumber] = useState<string | null>(null);
  const selected = rows.filter(({ wireNumber }) => {
    const line = wires.get(wireNumber)?.line;
    return line && selectedIds.has(line);
  });
  const selectedNumber = selected.length === 1 ? selected[0].wireNumber : null;
  const selectedLine = selectedNumber && wires.get(selectedNumber)?.line;
  const initialFocusWire = selected[0]?.wireNumber ?? rows.find(w => wires.get(w.wireNumber)?.ids.size)?.wireNumber ?? null;
  const preview = previewNumber && previewNumber !== selectedNumber ? wires.get(previewNumber) : null;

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
              {rows.length} {__tr(rows.length === 1 ? "wire" : "wires")} · {__tr("Hover to highlight a wire. Click a row to replace the selection.")}
            </p>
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
                  {rows.map((w, i) => {
                    const wire = wires.get(w.wireNumber);
                    const isSelected = !!wire?.line && selectedIds.has(wire.line);
                    const show = () => setPreviewNumber(w.wireNumber);
                    const clear = () => setPreviewNumber(null);
                    return (
                      <tr
                        key={`${w.wireNumber}-${i}`}
                        className={preview && previewNumber === w.wireNumber ? 'wire-preview' : undefined}
                        onMouseEnter={show}
                        onMouseLeave={clear}
                        onClick={() => {
                          if (wire?.ids.size) onSelectIds(new Set(wire.ids));
                        }}
                      >
                        <td style={{ padding: '0 8px', fontFamily: 'var(--font-mono)' }}>
                          {wire?.ids.size ? (
                            <button
                              type="button"
                              aria-pressed={isSelected}
                              data-autofocus={w.wireNumber === initialFocusWire ? '' : undefined}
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
                            </button>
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
      <div className="modal-footer">
        <button type="button" className="btn-secondary" onClick={onClose}>{__tr("Close")}</button>
        {rows.length > 0 && needsRenumber && (
          <button
            type="button"
            className="btn-secondary"
            title={__tr("Renumber all wires W001, W002 … in drawing order (AUTOWIRENUM)")}
            onClick={() => {
              onCommitDoc((d) => autoNumberWireNets(d).doc, true);
              onLog([`AUTOWIRENUM: Renumbered ${rows.length} wire(s).`]);
            }}
          >
            {__tr("Renumber W001…")}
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
