import React, { useEffect, useRef, useState } from 'react';
import { createId, isEntityLocked, isEntityVisible, type CadDocument, type TableEntity } from '@core/index';
import { applyDataLinkToDocument, parseDelimitedTable, parseXlsxWorkbook } from '@export/index';
import { historyLine } from '@core/historyMessage';
import { annotationLayerFor, placementBlockedReason, type PlaceEntitiesRequest } from '../engine/annotatePlacement';
import { stashDialogDraft, useDialogDraft } from './dialogDrafts';
import { NumberInput } from './NumberInput';
import { useUiI18n } from './UiLanguageContext';

interface SourceHandle {
  getFile(): Promise<File>;
  requestPermission?(): Promise<PermissionState>;
}

interface SourceFile {
  name: string;
  data: string | Uint8Array;
  sheets: string[];
  handle?: SourceHandle;
  sessionSourceId?: string;
}

type FilePicker = (options: {
  multiple: false;
  types: { description: string; accept: Record<string, string[]> }[];
}) => Promise<SourceHandle[]>;

// The binding's id survives placement clones and Undo/Redo. The file handles stay in this browser session.
const sessionHandles = new Map<string, SourceHandle>();

interface Props {
  doc: CadDocument;
  selectedIds: ReadonlySet<string>;
  onClose(): void;
  onCommitDoc(patch: (doc: CadDocument) => CadDocument, pushUndo?: boolean): void;
  onStartPlaceEntities?: (request: PlaceEntitiesRequest) => void;
  onLog(lines: string[]): void;
}

export function DataLinkDialog({ doc, selectedIds, onClose, onCommitDoc, onStartPlaceEntities, onLog }: Props) {
  const { tr } = useUiI18n();
  const draft = useDialogDraft<{ source: SourceFile; sheet: string; height?: number }>('DATALINK');
  const allTables = doc.entities.filter((e): e is TableEntity => e.type === 'table');
  const tables = allTables.filter((table) => table.dataLinkMeta);
  const selectedTable = tables.find((table) => selectedIds.has(table.id));
  const [targetId, setTargetId] = useState(draft.source ? '' : selectedTable?.id ?? (tables.length === 1 ? tables[0].id : ''));
  const target = allTables.find((table) => table.id === targetId);
  const [source, setSource] = useState<SourceFile | undefined>(draft.source);
  const [sheet, setSheet] = useState(draft.sheet ?? '');
  const [height, setHeight] = useState(draft.height);
  const [pasting, setPasting] = useState(false);
  const [pastedRows, setPastedRows] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [offerUpload, setOfferUpload] = useState(false);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  const fileInput = useRef<HTMLInputElement>(null);
  const picker = (window as Window & { showOpenFilePicker?: FilePicker }).showOpenFilePicker;
  const binding = target?.dataLinkMeta;
  const handle = binding?.sessionSourceId ? sessionHandles.get(binding.sessionSourceId) : undefined;
  const defaultHeight = Number((doc.settings.textHeight * 0.8).toFixed(4)) || 2.5;

  const matches = (file: SourceFile, sheetName: string) => {
    const sameName = tables.filter((table) => table.dataLinkMeta?.sourceName === file.name);
    return sameName.filter((table) => !(file.data instanceof Uint8Array) ||
      table.dataLinkMeta?.sheetName === sheetName ||
      (!table.dataLinkMeta?.sheetName && sameName.length === 1));
  };
  const chooseSheet = (file: SourceFile, name: string, preferredId: string) => {
    const linked = matches(file, name);
    setSheet(name);
    setTargetId(linked.some((table) => table.id === preferredId)
      ? preferredId : linked.length === 1 ? linked[0].id : '');
    setHeight(undefined);
  };

  const loadFile = async (file: File, fileHandle?: SourceHandle, refreshTarget?: TableEntity) => {
    let loaded: SourceFile;
    let sheetName = '';
    if (/\.xlsx$/i.test(file.name)) {
      const data = new Uint8Array(await file.arrayBuffer());
      const first = parseXlsxWorkbook(data);
      const sheets = first.sheetNames ?? (first.sheetName ? [first.sheetName] : []);
      const requested = refreshTarget?.dataLinkMeta?.sheetName;
      const candidates = requested ? sheets.filter((name) => name === requested) : sheets;
      const found = candidates.find((name) => {
        const parsed = name === first.sheetName ? first : parseXlsxWorkbook(data, name);
        return parsed.rows.some((row) => row.some((cell) => cell.trim() !== ''));
      });
      if (!found) throw new Error(requested ? `No readable rows in worksheet “${requested}”.` : first.warnings.join(' ') || 'No readable worksheets.');
      sheetName = found;
      loaded = { name: file.name, data, sheets, handle: fileHandle };
    } else {
      const data = await file.text();
      const parsed = parseDelimitedTable(data, /\.tsv$/i.test(file.name) ? 'tsv' : undefined);
      if (!parsed.rows.some((row) => row.some((cell) => cell.trim() !== ''))) throw new Error('No readable rows.');
      loaded = { name: file.name, data, sheets: [], handle: fileHandle };
    }
    if (!active.current) return;
    if (fileHandle) loaded.sessionSourceId = refreshTarget?.dataLinkMeta?.sessionSourceId ?? createId('data-source');
    setSource(loaded);
    chooseSheet(loaded, sheetName, refreshTarget?.id ?? targetId);
    if (refreshTarget) setTargetId(refreshTarget.id);
    setStatus(`Loaded ${file.name}${sheetName ? ` · ${sheetName}` : ''}.`);
  };

  const readFile = async (read: () => Promise<void>) => {
    setBusy(true);
    setStatus('');
    try {
      await read();
    } catch (error) {
      if (active.current && !(error instanceof DOMException && error.name === 'AbortError')) {
        setStatus(`Could not read the file. ${error instanceof Error ? error.message : String(error)}`);
        if (error instanceof DOMException && error.name === 'SecurityError') setOfferUpload(true);
      }
    } finally {
      if (active.current) setBusy(false);
    }
  };

  const refresh = () => {
    if (!handle || !target || !binding) return;
    void readFile(async () => {
      // Start the permission request directly from the click so the browser can show its prompt.
      if (handle.requestPermission && await handle.requestPermission() !== 'granted') {
        throw new Error('Allow access to the linked file, or choose it again.');
      }
      const file = await handle.getFile();
      if (file.name !== binding.sourceName) throw new Error('Choose the source file for this linked table again.');
      await loadFile(file, handle, target);
    });
  };

  const apply = () => {
    if (!source) return;
    const blocked = placementBlockedReason(doc);
    if (blocked) {
      setStatus(blocked);
      return;
    }
    if (target && (isEntityLocked(target, doc) || !isEntityVisible(target, doc))) {
      setStatus(`Show and unlock layer “${target.layer}” before updating the table.`);
      return;
    }
    const options = {
      sourceName: source.name,
      sheetName: sheet || undefined,
      targetTableId: target?.id,
      textHeight: height ?? (target ? undefined : defaultHeight),
    };
    const result = applyDataLinkToDocument(doc, source.data, options);
    const table = result.doc.entities.find((e): e is TableEntity => e.id === result.tableId && e.type === 'table');
    if (!table) {
      setStatus(result.warnings.join(' ') || 'No readable rows.');
      return;
    }
    if (source.handle && source.sessionSourceId && table.dataLinkMeta) {
      table.dataLinkMeta.sessionSourceId = source.sessionSourceId;
      sessionHandles.set(source.sessionSourceId, source.handle);
    }
    if (target) {
      onCommitDoc((drawing) => ({
        ...drawing,
        entities: drawing.entities.map((entity) => entity.id === target.id ? table : entity),
      }), true);
      onLog([historyLine('DATALINK: Updated {rows}×{cols} table from “{source}”.', { rows: result.rows, cols: result.cols, source: source.name })]);
      onClose();
    } else if (onStartPlaceEntities) {
      stashDialogDraft('DATALINK', { source, sheet, height });
      onStartPlaceEntities({
        label: 'DATALINK',
        entities: [{ ...table, layer: annotationLayerFor(doc, 'text') }],
        anchor: table.position,
        noun: `linked table (${result.rows}×${result.cols})`,
        returnTo: { dialog: 'dataLink', draftKey: 'DATALINK' },
      });
    }
  };

  const linked = source ? matches(source, sheet) : tables;
  const otherTables = source ? allTables.filter((table) => !linked.includes(table)) : [];
  return (
    <>
      <div className="modal-header">
        <h3>{tr("CSV / Excel Data Link (DATALINK)")}</h3>
        <button type="button" onClick={onClose} aria-label={tr("Close dialog")} title={tr("Close (Esc)")}>✕</button>
      </div>
      <div className="modal-body grid-2">
        <div className="span-2 mini-row">
          <button type="button" className="btn-secondary" disabled={busy} onClick={() => {
            if (!picker) {
              fileInput.current?.click();
              return;
            }
            void readFile(async () => {
              const [fileHandle] = await picker.call(window, {
                multiple: false,
                types: [{ description: 'Spreadsheets and delimited tables', accept: {
                  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['.xlsx'],
                  'text/csv': ['.csv'],
                  'text/tab-separated-values': ['.tsv'],
                  'text/plain': ['.txt'],
                } }],
              });
              if (fileHandle) await loadFile(await fileHandle.getFile(), fileHandle);
            });
          }}>{tr("Choose CSV, TSV or Excel file…")}</button>
          <input ref={fileInput} type="file" accept=".xlsx,.csv,.tsv,.txt" hidden onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = '';
            if (file) void readFile(() => loadFile(file));
          }} />
          {handle && <button type="button" className="btn-secondary" disabled={busy} onClick={refresh}>{tr("Read Changes from Linked File")}</button>}
          {offerUpload && <button type="button" className="btn-secondary" disabled={busy} onClick={() => fileInput.current?.click()}>{tr("Import a File Copy")}</button>}
          <button type="button" className="btn-secondary" disabled={busy} onClick={() => setPasting(!pasting)}>{tr("Paste CSV / TSV")}</button>
        </div>
        {pasting && (
          <div className="span-2">
            <label>{tr("CSV / TSV to paste into a new table")}
              <textarea rows={5} value={pastedRows} onChange={(event) => setPastedRows(event.target.value)} />
            </label>
            <button type="button" className="mini-btn" disabled={!pastedRows.trim() || busy} onClick={() => {
              const parsed = parseDelimitedTable(pastedRows);
              if (!parsed.rows.some((row) => row.some((cell) => cell.trim() !== ''))) {
                setStatus('No readable rows.');
                return;
              }
              setSource({ name: parsed.format === 'tsv' ? 'Pasted table.tsv' : 'Pasted table.csv', data: pastedRows, sheets: [] });
              setSheet('');
              setTargetId('');
              setHeight(undefined);
              setPasting(false);
              setStatus('Loaded pasted rows.');
            }}>{tr("Use Pasted Rows")}</button>
          </div>
        )}
        <label>
          {tr("Target Table")}
          <select value={targetId} disabled={busy} onChange={(event) => {
            setTargetId(event.target.value);
            setHeight(undefined);
          }}>
            <option value="">{tr("Create New Linked Table")}</option>
            {linked.map((table) => <option key={table.id} value={table.id}>{table.title || table.dataLinkMeta?.sourceName}</option>)}
            {otherTables.length > 0 && (
              <optgroup label="Replace another table with this source">
                {otherTables.map((table) => <option key={table.id} value={table.id}>{table.title || table.cells[0]?.join(' · ') || 'Untitled table'}</option>)}
              </optgroup>
            )}
          </select>
        </label>
        <label>{tr("Text Height")}<NumberInput min={0.001} step="any" disabled={busy}
          value={height ?? target?.textHeight ?? defaultHeight} onChange={(event) => setHeight(Math.max(0.001, Number(event.target.value)))} />
        </label>
        {source && source.sheets.length > 0 && (
          <label className="span-2">{tr("Excel Worksheet")}
            <select value={sheet} disabled={busy} onChange={(event) => chooseSheet(source, event.target.value, targetId)}>
              {source.sheets.map((name) => <option key={name}>{name}</option>)}
            </select>
          </label>
        )}
        {source && typeof source.data === 'string' && (
          <label className="span-2">{tr("CSV / TSV Content (")}{source.name})
            <textarea rows={5} value={source.data} onChange={(event) => setSource({ ...source, data: event.target.value })} />
          </label>
        )}
        {target && !handle && <p className="span-2 prop-hint">{tr("Choose the source file to update this table. In browsers with local file access, it can then be read again during this session.")}</p>}
        {(status || busy) && <p className="span-2 prop-hint" role="status">{busy ? 'Reading the file…' : status}</p>}
        {source && linked.length > 1 && !targetId && <p className="span-2 prop-hint">{tr("Several tables use this source. Choose the table to update, or create a new one.")}</p>}
      </div>
      <div className="modal-footer">
        <button type="button" className="btn-secondary" onClick={onClose}>{tr("Close")}</button>
        {source && <button type="button" className="btn-primary" disabled={busy} onClick={apply}>
          {target ? 'Update Linked Table' : 'Place Table on Canvas →'}
        </button>}
      </div>
    </>
  );
}
