import React, { useEffect, useMemo } from 'react';
import type { CadDocument } from '@core/index';
import type { UxCanvasOverlay } from '@renderer/index';
import { autoNumberWireNets, findDuplicateDesignators, fixComponentDesignators, generateElectricalCrossRefReport, wireReportToTableEntity } from '@niche/index';
import { useUiI18n } from './UiLanguageContext';

export interface WireReportDialogProps {
  doc: CadDocument;
  onClose: () => void;
  onCommitDoc: (patch: (d: CadDocument) => CadDocument, pushUndo?: boolean) => void;
  onLog: (lines: string[]) => void;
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
  onSelectIds,
  onDownloadBlob,
  onOpenSymbolLibrary,
  onRunHostAction,
  onUxOverlayChange,
}) => {
  const { tr: __tr } = useUiI18n();
  const report = useMemo(() => generateElectricalCrossRefReport(doc), [doc]);
  const duplicates = useMemo(() => findDuplicateDesignators(doc), [doc]);
  const rows = report.wires;
  const fileBase = (doc.name || 'drawing').replace(/[\\/:*?"<>|]+/g, '_');
  const needsRenumber = rows.some((w, i) => w.wireNumber !== `W${String(i + 1).padStart(3, '0')}`);

  useEffect(() => () => onUxOverlayChange?.(null), [onUxOverlayChange]);

  const wireIdsForNumber = (wireNumber: string): string[] => {
    const ids: string[] = [];
    for (const net of doc.wireNets ?? []) {
      if (net.wireNumber === wireNumber) {
        if (net.entityId) ids.push(net.entityId);
        if (net.labelEntityId) ids.push(net.labelEntityId);
      }
    }
    return ids;
  };

  return (
    <>
      <div className="modal-header">
        <h3>{__tr("Wire List (WIREREPORT)")}</h3>
        <button type="button" onClick={onClose} aria-label={__tr("Close dialog")} title={__tr("Close (Esc)")}>✕</button>
      </div>
      <div className="modal-body" data-testid="wire-report-dialog">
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
              {rows.length} {__tr("wire")}{rows.length === 1 ? '' : 's'}{__tr(". Components are named by their designation (F1, S1, H1 …) — edit it in Properties (attribute TAG).")}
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
            <div style={{ maxHeight: 340, overflow: 'auto', border: '1px solid var(--border)', borderRadius: 4 }}>
              <table data-testid="wire-report-table" style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                <thead>
                  <tr style={{ position: 'sticky', top: 0, background: 'var(--bg-chrome)' }}>
                    {['Wire', 'From', 'Pin', 'To', 'Pin', 'Signal'].map((h, i) => (
                      <th key={`${h}-${i}`} scope="col" style={{ textAlign: 'left', padding: '4px 8px', borderBottom: '1px solid var(--border)' }}>
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((w, i) => {
                    const ids = wireIdsForNumber(w.wireNumber);
                    return (
                      <tr
                        key={`${w.wireNumber}-${i}`}
                        style={{ cursor: ids.length > 0 ? 'pointer' : undefined }}
                        title={ids.length > 0 ? 'Hover to highlight wire on canvas · Click to select' : undefined}
                        onMouseEnter={() => {
                          if (ids.length > 0) onUxOverlayChange?.({ highlightIds: new Set(ids) });
                        }}
                        onMouseLeave={() => onUxOverlayChange?.(null)}
                        onClick={() => {
                          if (ids.length > 0) {
                            onSelectIds(new Set(ids));
                            onUxOverlayChange?.({ highlightIds: new Set(ids) });
                          }
                        }}
                      >
                        <td style={{ padding: '3px 8px', fontFamily: 'var(--font-mono)' }}>{w.wireNumber}</td>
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
              onLog([`WIREREPORT: Downloaded "${fileBase}_wires.csv" (${rows.length} wires).`]);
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
              const tbl = wireReportToTableEntity(report, doc, place);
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
