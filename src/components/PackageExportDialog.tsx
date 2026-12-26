import React, { useEffect, useMemo, useRef, useState } from 'react';
import { type AppLanguage, type CadDocument, type CadEntity, noPackagePdfText, nothingToPrintLine, nothingToPrintText, sheetPrintsNothing, trBi, trFmt } from '@core/index';
import { noteFileWrite } from '@core/savedDrawing';
import { historyLine, historyLineCount, historyPart, renderHistoryText } from '@core/historyMessage';
import { defaultPublishLayouts, drawingBaseName, paperLayoutsForPublishing, resolveSheetTitle } from '@core/paperSheet';
import {
  createETransmitPackageWithListing,
  exportMultiLayoutPdf,
  readDwgVersionMagic,
  serializeProjectCanonical,
  serializeTemplate,
} from '@export/index';
import { describeDwgVersion, exportDwgExchange } from '@export/dwgExchange';
import { exportTemplateDwt } from '@export/templateIO';
import { serializeDrawingDwg } from '@export/drawingDwg';
import { dwgLossQuestion, dxfLossQuestion } from '@export/saveNotice';
import { tUi } from '@core/i18n';
import { dxfLosses, inspectDxfExport } from '@dxf/index';
import { inspectNestExport, nestExportQuestionText, nestExportWarning, nestExportWarningLine, nestSheetsExportedLog, nestSheetsOnlyDoc, nestSheetsStaleKerf, staleKerfFileText, staleKerfRefreshLabel } from '@cam/index';
import { NestExportChoice } from './NestExportChoice';
import type { DwgR2000WriteReport } from '@dwg/r2000Writer';
import { PdfExportButton } from './PdfExportButton';

/**
 * Package & Export (ETRANSMIT / TEMPLATE / SAVEGIT / DWGOUTMODERN) — preview group `sheets_publish_packaging`.
 * Every export shows its options first and a visible result afterwards (files, sizes, DWG version),
 * instead of silently downloading files with only a log line as the trace (AGENTS.md §7.3).
 */

export type PackageMode = 'etransmit' | 'template' | 'git' | 'dwg';

export function resolvePackageMode(tab?: string): PackageMode {
  return tab === 'template' || tab === 'git' || tab === 'dwg' ? tab : 'etransmit';
}

export function packageDxfArrayNotice(
  doc: CadDocument,
  mode: PackageMode,
  includeDxf: boolean,
  uiLang: AppLanguage = 'en',
): string | undefined {
  return mode === 'dwg' && includeDxf ? inspectDxfExport(doc, uiLang).arrayNotice : undefined;
}

function allImagesHaveEmbeddedData(doc: CadDocument): boolean {
  let ok = true;
  const visit = (list: readonly CadEntity[]) => {
    for (const e of list) {
      if (e.type === 'image' && !/^data:/i.test(e.dataUrl)) ok = false;
      else if (e.type === 'xref') visit(e.entities);
    }
  };
  visit(doc.entities);
  for (const block of Object.values(doc.blocks)) visit(block.entities);
  for (const layout of doc.layouts) visit(layout.paperEntities ?? []);
  return ok;
}

/**
 * What the files in the package cannot keep, said before it is saved (dwg-xref-tab-01): the DWG question's text, and
 * for the DXF in the package what it does not keep (dxf-xref-tab-01). The XREF sentence is said once: both files keep
 * the XREFs as blocks. Empty when nothing is lost.
 */
export function packageLossNotice(doc: CadDocument, mode: PackageMode, includeDxf: boolean, uiLang: AppLanguage = 'en'): string {
  if (mode !== 'etransmit' && mode !== 'dwg') return '';
  const withDxf = mode === 'etransmit' || includeDxf;
  try {
    const dwg = dwgLossQuestion(
      serializeDrawingDwg(doc).notices,
      uiLang,
      mode === 'etransmit'
        ? { imageNoticeMode: allImagesHaveEmbeddedData(doc) ? 'etransmit' : 'etransmitUnembedded' }
        : undefined,
    );
    const losses = withDxf ? dxfLosses(doc) : undefined;
    const dxf = losses && (dwg ? dxfLossQuestion({ ...losses, xrefs: 0 }, uiLang) : dxfLossQuestion(losses, uiLang));
    const text = [dwg?.message, dxf?.message].filter(Boolean).join(' ');
    return text ? text + ' ' + tUi(mode === 'etransmit' ? 'dwgAsk.inZip' : 'dwgAsk.detailFiles', uiLang) : '';
  } catch {
    return '';
  }
}

interface ResultRow {
  name: string;
  detail: string;
}

export interface PackageExportDialogProps {
  doc: CadDocument;
  initialTab?: string;
  uiLang?: AppLanguage;
  onClose: () => void;
  onDownloadBlob: (blob: Blob, filename: string) => void;
  onLog: (lines: string[]) => void;
  onConfirmArrayCopy?: (message: string) => Promise<boolean>;
  /** The one click when the sheets-only files would carry out-of-date kerf toolpaths: make them again in the drawing. */
  onRefreshKerf?: () => void;
}

function sanitizeBase(name: string): string {
  return name.replace(/\.(dwg|dxf|f2d|dwt|f2dt|zip)$/i, '').replace(/[\\/<>:"|?*\x00-\x1f]/g, '_').trim() || 'Drawing';
}

function formatBytes(n: number): string {
  return n >= 1024 * 1024 ? `${(n / (1024 * 1024)).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`;
}

async function sha256Short(text: string): Promise<string | null> {
  try {
    const subtle = globalThis.crypto?.subtle;
    if (!subtle) return null;
    const digest = await subtle.digest('SHA-256', new TextEncoder().encode(text));
    return Array.from(new Uint8Array(digest).slice(0, 6)).map((b) => b.toString(16).padStart(2, '0')).join('');
  } catch {
    return null;
  }
}

function dwgNotes(report: Omit<DwgR2000WriteReport, 'bytes'>, lang: AppLanguage, extension: '.dwg' | '.dwt' = '.dwg'): string[] {
  const { kept, trimmed, dropped } = report.layoutViewports;
  const notes: string[] = [];
  if (kept) notes.push(trFmt(
    'Desk2D reopens {v0} saved viewports from the {v1} file. Other CAD programs show the sheets from this file without these viewports.',
    { v0: kept, v1: extension }, lang,
  ));
  if (trimmed || dropped) notes.push(trFmt(
    'Viewport export limits: {v0} omitted, {v1} saved without layer settings.', { v0: dropped, v1: trimmed }, lang,
  ));
  const simplified = Object.entries(report.simplified).map(([type, count]) => `${type} (${count})`).join(', ');
  const skipped = Object.entries(report.skippedByType).map(([type, count]) => `${type} (${count})`).join(', ');
  if (simplified) notes.push(trFmt('Written as basic geometry: {v0}.', { v0: simplified }, lang));
  if (skipped) notes.push(trFmt('Omitted objects: {v0}.', { v0: skipped }, lang));
  if (report.blockMetaDropped.length) notes.push(trFmt(
    'Desk2D block settings omitted: {v0}.', { v0: report.blockMetaDropped.join(', ') }, lang,
  ));
  return notes;
}

type SaveFilePicker = (options: {
  suggestedName: string;
  types: { description: string; accept: Record<string, string[]> }[];
  excludeAcceptAllOption: boolean;
}) => Promise<{
  name: string;
  createWritable(): Promise<{ write(blob: Blob): Promise<void>; close(): Promise<void>; abort(): Promise<void> }>;
}>;

export const PackageExportDialog: React.FC<PackageExportDialogProps> = ({ doc, initialTab, uiLang = 'en', onClose, onDownloadBlob, onLog, onConfirmArrayCopy, onRefreshKerf }) => {
  const da = uiLang === 'da';
  const t = (en: string, dk: string) => trBi(en, dk, uiLang);
  const [mode, setMode] = useState<PackageMode>(resolvePackageMode(initialTab));
  useEffect(() => setMode(resolvePackageMode(initialTab)), [initialTab]);
  const [baseName, setBaseName] = useState(sanitizeBase(drawingBaseName(doc.name)));
  const [includePlotStyles, setIncludePlotStyles] = useState(true);
  const [includePdf, setIncludePdf] = useState(false);
  const [includeF2dt, setIncludeF2dt] = useState(true);
  const [includeDxf, setIncludeDxf] = useState(true);
  // After NEST the drawing holds originals + packed copies (or sheet frames): DWG + DXF and Send as ZIP offer the sheets
  // only, as the ribbon export does, and start on it (bank-f-054 R2b B-1, nest-eksport-rest R1 B3). The drawing itself
  // is never changed.
  const nestInfo = inspectNestExport(doc);
  const [nestSheetsOnly, setNestSheetsOnly] = useState(nestInfo.ask);
  const nestText = nestInfo.ask ? nestExportQuestionText(nestInfo, uiLang) : undefined;
  const [result, setResult] = useState<{ mode: PackageMode; rows: ResultRow[]; notes: string[]; savedToFile?: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  /** kerf-foraeldet-skaerefil-01: the sheets-only files were not written because of out-of-date kerf toolpaths. */
  const [staleKerf, setStaleKerf] = useState(false);
  useEffect(() => setStaleKerf(false), [doc]);
  const saveFilePicker = (window as Window & { showSaveFilePicker?: SaveFilePicker }).showSaveFilePicker;

  useEffect(() => {
    setResult(null);
    setError(null);
  }, [mode]);

  const MULTI_DOWNLOAD_NOTE = () =>
    t(
      'Use the download button beside any missing file.',
      'Brug henteknappen ud for en fil, hvis du mangler den.',
    );
  const hasPlotStyles = (doc.ctbTable?.length ?? 0) > 0 || (doc.stbTable?.length ?? 0) > 0;
  const base = sanitizeBase(baseName);
  const dxfArrayNotice = packageDxfArrayNotice(doc, mode, includeDxf, uiLang);
  // What the DWG in the package cannot keep is named before it is saved (dwg-xref-tab-01), as the DWG question does.
  const wantsDwg = mode === 'etransmit' || mode === 'dwg';
  const dwgLossText = useMemo(() => (wantsDwg ? packageLossNotice(doc, mode, includeDxf, uiLang) : ''), [doc, mode, uiLang, wantsDwg, includeDxf]);

  // Every written file can be downloaded again from the result card (e.g. if the browser blocked file 2).
  const savedBlobs = useRef(new Map<string, Blob>());
  const save = (blob: Blob, name: string) => {
    savedBlobs.current.set(name, blob);
    onDownloadBlob(blob, name);
  };

  const run = async (chooseFile = false) => {
    setError(null);
    setStaleKerf(false);
    // A sheet file never carries an out-of-date kerf toolpath: nothing is written (the same rule as the G-code).
    const staleSheets = (mode === 'etransmit' || mode === 'dwg') && nestInfo.ask && nestSheetsOnly ? nestSheetsStaleKerf(doc).length : 0;
    if (staleSheets > 0) {
      const text = staleKerfFileText(staleSheets, uiLang);
      setError(text);
      setStaleKerf(true);
      onLog([text]);
      return;
    }
    setRunning(true);
    try {
      if (mode === 'etransmit') {
        // Sheets only: every file in the package (DWG, DXF, .f2d and the optional PDF) holds the packed parts only.
        const sheetsOnly = nestInfo.ask && nestSheetsOnly;
        const pkgBase = sheetsOnly ? `${base}_sheets` : base;
        const namedDoc = sheetsOnly ? nestSheetsOnlyDoc({ ...doc, name: pkgBase }, '') : { ...doc, name: base };
        const extraFiles: Array<{ name: string; data: Uint8Array }> = [];
        // The sheets would print as empty pages (all objects on Plot-off, hidden or frozen layers): no PDF, and say why.
        let pdfLeftOut = false;
        if (includePdf) {
          // Choose the sheets first (same default as Publish), then give them real titles.
          const plotDoc = sheetsOnly ? nestSheetsOnlyDoc({ ...doc, name: pkgBase }, '', { forPlot: true }) : namedDoc;
          const layouts = paperLayoutsForPublishing(plotDoc);
          const ids = defaultPublishLayouts(layouts).map((l) => l.id);
          const titled = { ...plotDoc, layouts: layouts.map((l) => ({ ...l, title: resolveSheetTitle(l, base) })) };
          // After NEST "_sheets" means the packed parts only (nest-eksport-rest-01 R3 S3): the PDF of a nested drawing is
          // named like the package, so a whole-drawing PDF is never called "…_sheets.pdf". Other drawings keep the name.
          const pdfName = nestInfo.ask ? `${pkgBase}.pdf` : `${base}_sheets.pdf`;
          pdfLeftOut = ids.length > 0 && titled.layouts.filter((l) => ids.includes(l.id)).every((l) => sheetPrintsNothing(titled, l));
          if (ids.length > 0 && !pdfLeftOut) extraFiles.push({ name: pdfName, data: exportMultiLayoutPdf(titled, ids, { includeLayers: true, title: base, lang: uiLang }) });
        }
        const pkg = createETransmitPackageWithListing(namedDoc, { includePlotStyles, extraFiles });
        const zipName = `${pkgBase}_eTransmit.zip`;
        save(new Blob([pkg.zip as unknown as BlobPart], { type: 'application/zip' }), zipName);
        const fileCountLabel = pkg.files.length === 1
          ? tUi('package.fileCount.one', uiLang)
          : tUi('package.fileCount.many', uiLang).replace('{n}', String(pkg.files.length));
        const hasPackagedImages = pkg.files.some((f) => f.name.startsWith('images/'));
        setResult({
          mode,
          rows: [
            { name: zipName, detail: `${fileCountLabel} · ${formatBytes(pkg.zip.length)}` },
            ...pkg.files.map((f) => ({
              name: `  ${f.name}`,
              detail: f.name === pkg.dwgName ? `${formatBytes(f.bytes)} · ${describeDwgVersion(pkg.dwgVersion)}` : formatBytes(f.bytes),
            })),
          ],
          notes: [
            sheetsOnly && nestText
              ? nestText.detail
              : t('The .f2d file is the complete Desk2D drawing. Use the DXF for paper-space viewports in other CAD programs.', '.f2d-filen er hele Desk2D-tegningen. Brug DXF-filen til viewports på arkene i andre CAD-programmer.'),
            ...(hasPackagedImages ? [tUi('package.etransmitImagesNote', uiLang)] : []),
            ...dwgNotes(pkg.dwgReport, uiLang),
            ...(pdfLeftOut ? [`${noPackagePdfText(uiLang)} ${nothingToPrintText(uiLang)}`] : []),
          ],
        });
        onLog([
          historyLineCount(pkg.files.length, 'ETRANSMIT: Packaged 1 file into "{zip}" ({bytes} bytes){hidden}.',
            'ETRANSMIT: Packaged {count} files into "{zip}" ({bytes} bytes){hidden}.', {
              zip: zipName, bytes: pkg.zip.length, hidden: '',
            }),
          ...(sheetsOnly ? [nestSheetsExportedLog(zipName, nestInfo, uiLang)] : []),
          ...(nestInfo.doubled && !sheetsOnly ? [nestExportWarningLine('etransmit')] : []),
          ...(pdfLeftOut ? [nothingToPrintLine('ETRANSMIT')] : []),
        ]);
      } else if (mode === 'template') {
        const namedDoc = { ...doc, name: base };
        const { bytes: dwt, ...report } = exportTemplateDwt(namedDoc);
        const version = readDwgVersionMagic(dwt);
        save(new Blob([dwt as unknown as BlobPart], { type: 'application/octet-stream' }), `${base}.dwt`);
        const rows: ResultRow[] = [
          {
            name: `${base}.dwt`,
            detail: `${formatBytes(dwt.length)} · DWG ${describeDwgVersion(version)}`,
          },
        ];
        if (includeF2dt) {
          const json = serializeTemplate(namedDoc, base);
          const sheetCount = doc.layouts.length;
          const blockCount = Object.keys(doc.blocks).length;
          const penCount = (doc.ctbTable?.length ?? 0) + (doc.stbTable?.length ?? 0);
          const stateCount = doc.layerStates?.length ?? 0;
          const summary = [
            `${sheetCount} ${t(sheetCount === 1 ? 'sheet' : 'sheets', 'ark')}`,
            `${blockCount} ${t(blockCount === 1 ? 'block' : 'blocks', blockCount === 1 ? 'blok' : 'blokke')}`,
            `${penCount} ${t(penCount === 1 ? 'pen rule' : 'pen rules', penCount === 1 ? 'penneregel' : 'penneregler')}`,
            `${stateCount} ${t(stateCount === 1 ? 'layer state' : 'layer states', stateCount === 1 ? 'lagtilstand' : 'lagtilstande')}`,
          ];
          save(new Blob([json], { type: 'application/json' }), `${base}.f2dt`);
          rows.push({
            name: `${base}.f2dt`,
            detail: `${formatBytes(json.length)} · ${summary.join(', ')}`,
          });
        }
        setResult({
          mode,
          rows,
          notes: [
            t('Open a template with File › Open: it becomes a NEW drawing with the template\'s layers and styles.', 'Åbn en skabelon med Filer › Åbn: den bliver en NY tegning med skabelonens lag og stile.'),
            ...dwgNotes(report, uiLang, '.dwt'),
            ...(includeF2dt ? [MULTI_DOWNLOAD_NOTE()] : []),
          ],
        });
        onLog([historyLine('TEMPLATE: Saved DWG template "{name}.dwt" ({version}){f2dt}.', {
          name: base, version: version ?? 'DWG', f2dt: includeF2dt ? historyPart(' + Desk2D template "{name}.f2dt"', { name: base }) : '',
        })]);
      } else if (mode === 'git') {
        const handle = chooseFile ? await saveFilePicker?.call(window, {
          suggestedName: `${base}.f2d`,
          types: [{ description: t('Desk2D drawing', 'Desk2D-tegning'), accept: { 'application/json': ['.f2d'] } }],
          excludeAcceptAllOption: true,
        }) : undefined;
        const name = handle?.name ?? `${base}.f2d`;
        const text = serializeProjectCanonical({ ...doc, name: sanitizeBase(name) }, { deterministicTimestamp: true });
        const blob = new Blob([text], { type: 'application/json' });
        if (handle) {
          const writable = await handle.createWritable();
          try {
            await writable.write(blob);
            await writable.close();
            noteFileWrite(name);
          } catch (writeError) {
            await writable.abort().catch(() => undefined);
            throw writeError;
          }
        } else {
          save(blob, name);
        }
        const hash = await sha256Short(text);
        setResult({
          mode,
          rows: [{ name, detail: `${formatBytes(blob.size)}${hash ? ` · ${t('fingerprint', 'fingeraftryk')} ${hash}` : ''}` }],
          notes: handle ? [] : [t('Browsers may add a number to filenames already in Downloads.', 'Browseren kan føje et tal til filnavne, der allerede ligger i Overførsler.')],
          savedToFile: Boolean(handle),
        });
        const fingerprint = hash ? historyPart(' (fingerprint {hash})', { hash }) : '';
        onLog([handle ? historyLine('SAVEGIT: Wrote "{name}"{fingerprint}.', { name, fingerprint })
          : historyLine('SAVEGIT: Requested download of "{name}"{fingerprint}.', { name, fingerprint })]);
      } else {
        if (includeDxf && dxfArrayNotice && onConfirmArrayCopy && !(await onConfirmArrayCopy(dxfArrayNotice))) {
          return;
        }
        const sheetsOnly = nestInfo.ask && nestSheetsOnly;
        const outBase = sheetsOnly ? `${base}_sheets` : base;
        const exportDoc = sheetsOnly ? nestSheetsOnlyDoc({ ...doc, name: outBase }, '') : { ...doc, name: base };
        const out = exportDwgExchange(exportDoc, { includeDxf });
        save(new Blob([out.dwgBytes as unknown as BlobPart], { type: 'application/octet-stream' }), `${outBase}.dwg`);
        const rows: ResultRow[] = [{ name: `${outBase}.dwg`, detail: `${formatBytes(out.dwgBytes.length)} · ${describeDwgVersion(out.dwgVersion)}` }];
        if (out.dxfText) {
          const dxfName = `${outBase}_${out.dxfVersion}.dxf`;
          save(new Blob([out.dxfText], { type: 'application/dxf' }), dxfName);
          rows.push({ name: dxfName, detail: `${formatBytes(out.dxfText.length)} · DXF ${out.dxfVersion} — R2000 ${t('and newer', 'og nyere')}` });
        }
        setResult({
          mode,
          rows,
          notes: [
            ...(out.dxfText && dxfArrayNotice ? [dxfArrayNotice] : []),
            ...dwgNotes(out.report, uiLang),
            ...(out.dxfText ? [MULTI_DOWNLOAD_NOTE()] : []),
          ],
        });
        onLog([
          historyLine('DWGOUTMODERN: Saved "{name}.dwg" ({version}){dxf}{omitted}.', {
            name: outBase, version: out.dwgVersion ?? 'DWG',
            dxf: out.dxfText ? historyPart(' + "{name}_{version}.dxf"', { name: outBase, version: out.dxfVersion ?? '' }) : '',
            omitted: '',
          }),
          ...(sheetsOnly ? [nestSheetsExportedLog(`${outBase}.dwg`, nestInfo, uiLang)] : []),
          ...(nestInfo.doubled && !sheetsOnly ? [`DWG + DXF: ${nestExportWarning(uiLang)}`] : []),
          ...(out.dxfText && dxfArrayNotice ? [dxfArrayNotice] : []),
        ]);
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      const m = err instanceof Error ? err.message : String(err);
      setError(m);
      onLog([historyLine('{cmd} failed: {error}', { cmd: mode.toUpperCase(), error: m })]);
    } finally {
      setRunning(false);
    }
  };

  const modeBtn = (id: PackageMode, label: string, cmd: string) => (
    <button
      type="button"
      role="tab"
      aria-selected={mode === id}
      data-testid={`package-mode-${id}`}
      className={`mini-btn ${mode === id ? 'accent' : ''}`}
      title={cmd}
      onClick={() => setMode(id)}
    >
      {label}
    </button>
  );

  const primaryLabel =
    mode === 'etransmit'
      ? t('Create ZIP package', 'Lav ZIP-pakke')
      : mode === 'template'
        ? t('Save template', 'Gem skabelon')
        : mode === 'git'
        ? t('Download .f2d', 'Hent .f2d')
          : t('Save DWG', 'Gem DWG');

  return (
    <>
      <div className="modal-header">
        <h3>{t('Package & Export', 'Pak og eksportér')}</h3>
        <button type="button" onClick={onClose} aria-label={t('Close dialog', 'Luk vindue')} title={t('Close (Esc)', 'Luk (Esc)')}>✕</button>
      </div>
      <div className="modal-body" data-testid="package-export-dialog">
        <div className="mini-row package-mode-tabs" role="tablist" style={{ marginBottom: 10, flexWrap: 'wrap' }}>
          {modeBtn('etransmit', t('Send package (ZIP)', 'Send-pakke (ZIP)'), 'ETRANSMIT')}
          {modeBtn('template', t('Template (.dwt)', 'Skabelon (.dwt)'), 'TEMPLATE')}
          {modeBtn('git', t('Version control (.f2d)', 'Versionsstyring (.f2d)'), 'SAVEGIT')}
          {modeBtn('dwg', t('DWG + DXF', 'DWG + DXF'), 'DWGOUTMODERN')}
        </div>
        <p className="prop-hint" style={{ marginTop: 0 }}>
          {mode === 'etransmit' &&
            t(
              'One ZIP you can e-mail: DWG, DXF and the complete Desk2D drawing (.f2d), plus images and a readable list of layers, sheets and references.',
              'Én ZIP, du kan sende: DWG, DXF og hele Desk2D-tegningen (.f2d), plus billeder og en læsbar liste over lag, ark og referencer.',
            )}
          {mode === 'template' &&
            t(
              'Use .f2dt in Desk2D to keep sheets, viewports, pen tables and layer states. Use .dwt to share layers, styles and blocks with other CAD apps. Both start a fresh drawing.',
              'Brug .f2dt i Desk2D for at bevare ark, viewports, pennetabeller og lagtilstande. Brug .dwt til at dele lag, stile og blokke med andre CAD-programmer. Begge starter en ny tegning.',
            )}
          {mode === 'git' &&
            t(
              'Save the same file in your working folder each time. An unchanged drawing gives an identical .f2d. Git commits and pushes are done in your Git client.',
              'Gem i den samme fil i din arbejdsmappe hver gang. En uændret tegning giver en identisk .f2d. Commit og push foretages i dit Git-program.',
            )}
          {mode === 'dwg' &&
            t(
              'Export a DWG in R2000 format (AC1015). Include a DXF for native paper-space viewports in other CAD programs.',
              'Eksportér en DWG i R2000-format (AC1015). Medtag en DXF for at få viewports på arkene i andre CAD-programmer.',
            )}
        </p>
        <label>
          {t('File name', 'Filnavn')}
          <input type="text" value={baseName} onChange={(e) => setBaseName(e.target.value)} data-testid="package-file-name" />
        </label>
        <div className="modal-checks" style={{ marginTop: 8 }}>
          {mode === 'etransmit' && (
            <>
              <label className="check-inline" title={hasPlotStyles ? undefined : t('This drawing has no pen table', 'Tegningen har ingen pennetabel')}>
                <input type="checkbox" checked={includePlotStyles && hasPlotStyles} disabled={!hasPlotStyles} onChange={(e) => setIncludePlotStyles(e.target.checked)} />
                {t('Include pen tables as .ctb/.stb files', 'Medtag pennetabeller som .ctb/.stb-filer')}
              </label>
              <label className="check-inline">
                <input type="checkbox" checked={includePdf} onChange={(e) => setIncludePdf(e.target.checked)} />
                {t('Include a PDF of the sheets', 'Medtag en PDF af arkene')}
              </label>
              <NestExportChoice info={nestInfo} uiLang={uiLang} sheetsOnly={nestSheetsOnly} onChange={setNestSheetsOnly} name="package-nest" />
            </>
          )}
          {mode === 'template' && (
            <label className="check-inline">
              <input type="checkbox" checked={includeF2dt} onChange={(e) => setIncludeF2dt(e.target.checked)} />
              {t('Also save Desk2D template (.f2dt) with sheets, pen tables & layer states', 'Gem også Desk2D-skabelon (.f2dt) med ark, pennetabeller og lagtilstande')}
            </label>
          )}
          {mode === 'dwg' && (
            <>
              <label className="check-inline">
                <input type="checkbox" checked={includeDxf} onChange={(e) => setIncludeDxf(e.target.checked)} />
                {t('Also save DXF (AC1015 — R2000 and newer)', 'Gem også DXF (AC1015 — R2000 og nyere)')}
              </label>
              <NestExportChoice info={nestInfo} uiLang={uiLang} sheetsOnly={nestSheetsOnly} onChange={setNestSheetsOnly} name="package-nest" />
              {dxfArrayNotice && (
                <div className="file-action-notice warning" role="note" data-testid="package-dxf-array-notice" style={{ marginTop: 6, marginBottom: 0 }}>
                  {dxfArrayNotice}
                </div>
              )}
            </>
          )}
        </div>
        {dwgLossText && (
          <div className="file-action-notice warning" role="note" data-testid="package-dwg-loss-notice" style={{ marginTop: 8, marginBottom: 0 }}>
            {dwgLossText}
          </div>
        )}
        {error && <p className="prop-hint" role="alert" style={{ color: 'var(--red)' }}>{error}</p>}
        {error && staleKerf && onRefreshKerf && (
          <button type="button" className="mini-btn accent" data-testid="package-refresh-kerf"
            onClick={() => {
              setError(null);
              setStaleKerf(false);
              onRefreshKerf();
            }}>{staleKerfRefreshLabel(uiLang)}</button>
        )}
        {result && result.mode === mode && (
          <div role="status" data-testid="package-result" className="layer-card" style={{ marginTop: 8, fontSize: 12 }}>
            <strong style={{ color: 'var(--green)' }}>✓ {result.savedToFile ? t('Saved file', 'Fil gemt') : t('Files ready to download', 'Filer klar til download')}</strong>
            {result.rows.map((r) => (
              <div key={r.name} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, whiteSpace: 'pre' }}>
                <code>{r.name}</code>
                <span style={{ color: 'var(--text-dim)', whiteSpace: 'normal', textAlign: 'right' }}>{r.detail}</span>
                {savedBlobs.current.has(r.name) && (
                  <button
                    type="button"
                    className="mini-btn"
                    style={{ flex: '0 0 auto', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', minWidth: 24, height: 22, padding: '0 6px' }}
                    title={t('Download this file again', 'Hent denne fil igen')}
                    aria-label={`${t('Download again', 'Hent igen')}: ${r.name}`}
                    onClick={() => onDownloadBlob(savedBlobs.current.get(r.name)!, r.name)}
                  >
                    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M8 2.5v7.5M5 7.5L8 10.5l3-3M3 13h10" />
                    </svg>
                  </button>
                )}
              </div>
            ))}
            {result.notes.map((n) => (
              <p key={n} className="prop-hint" style={{ margin: '6px 0 0' }}>{n}</p>
            ))}
          </div>
        )}
      </div>
      <div className="modal-footer">
        {mode === 'git' && saveFilePicker && (
          <button type="button" className="btn-secondary" disabled={running} onClick={() => void run(true)}>{t('Save to file…', 'Gem i fil…')}</button>
        )}
        <PdfExportButton
          source={mode === 'etransmit' && includePdf ? doc : null}
          lang={uiLang} disabled={running} data-testid="package-run" onExport={() => void run()}
        >
          {primaryLabel}
        </PdfExportButton>
        <button type="button" className="btn-secondary" onClick={onClose}>{t('Close', 'Luk')}</button>
      </div>
    </>
  );
};
