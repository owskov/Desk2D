import React, { useEffect, useRef, useState } from 'react';
import type { AppLanguage, CadDocument } from '@core/index';
import { defaultPublishLayouts, drawingBaseName, resolveSheetTitle } from '@core/paperSheet';
import {
  createETransmitPackageWithListing,
  exportMultiLayoutPdf,
  readDwgVersionMagic,
  serializeProjectCanonical,
  serializeTemplate,
  serializeTemplateDwt,
} from '@export/index';
import { describeDwgVersion, exportDwgExchange, isModernDwgVersion } from '@export/dwgExchange';

/**
 * Package & Export (ETRANSMIT / TEMPLATE / SAVEGIT / DWGOUTMODERN) — preview group `sheets_publish_packaging`.
 * Every export shows its options first and a visible result afterwards (files, sizes, DWG version),
 * instead of silently downloading files with only a log line as the trace (AGENTS.md §7.3).
 */

export type PackageMode = 'etransmit' | 'template' | 'git' | 'dwg';

export function resolvePackageMode(tab?: string): PackageMode {
  return tab === 'template' || tab === 'git' || tab === 'dwg' ? tab : 'etransmit';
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

export const PackageExportDialog: React.FC<PackageExportDialogProps> = ({ doc, initialTab, uiLang = 'en', onClose, onDownloadBlob, onLog }) => {
  const da = uiLang === 'da';
  const t = (en: string, dk: string) => (da ? dk : en);
  const [mode, setMode] = useState<PackageMode>(resolvePackageMode(initialTab));
  useEffect(() => setMode(resolvePackageMode(initialTab)), [initialTab]);
  const [baseName, setBaseName] = useState(sanitizeBase(drawingBaseName(doc.name)));
  const [includePlotStyles, setIncludePlotStyles] = useState(true);
  const [includePdf, setIncludePdf] = useState(false);
  const [includeF2dt, setIncludeF2dt] = useState(true);
  const [includeDxf, setIncludeDxf] = useState(true);
  const [result, setResult] = useState<{ mode: PackageMode; rows: ResultRow[]; notes: string[] } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setResult(null);
    setError(null);
  }, [mode]);

  const MULTI_DOWNLOAD_NOTE = () =>
    t(
      'Two files: if your browser asks whether this site may download multiple files, choose Allow — otherwise only the first file is saved.',
      'To filer: spørger browseren, om siden må hente flere filer, så vælg Tillad — ellers gemmes kun den første fil.',
    );
  const hasPlotStyles = (doc.ctbTable?.length ?? 0) > 0 || (doc.stbTable?.length ?? 0) > 0;
  const base = sanitizeBase(baseName);

  // Every written file can be downloaded again from the result card (e.g. if the browser blocked file 2).
  const savedBlobs = useRef(new Map<string, Blob>());
  const save = (blob: Blob, name: string) => {
    savedBlobs.current.set(name, blob);
    onDownloadBlob(blob, name);
  };

  const run = async () => {
    setError(null);
    try {
      if (mode === 'etransmit') {
        const namedDoc = { ...doc, name: base };
        const extraFiles: Array<{ name: string; data: Uint8Array }> = [];
        if (includePdf) {
          // Choose the sheets first (same default as Publish), then give them real titles.
          const ids = defaultPublishLayouts(namedDoc.layouts).map((l) => l.id);
          const titled = { ...namedDoc, layouts: namedDoc.layouts.map((l) => ({ ...l, title: resolveSheetTitle(l, base) })) };
          if (ids.length > 0) extraFiles.push({ name: `${base}_sheets.pdf`, data: exportMultiLayoutPdf(titled, ids, { includeLayers: true, title: base }) });
        }
        const pkg = createETransmitPackageWithListing(namedDoc, { includePlotStyles, extraFiles });
        const zipName = `${base}_eTransmit.zip`;
        save(new Blob([pkg.zip as unknown as BlobPart], { type: 'application/zip' }), zipName);
        setResult({
          mode,
          rows: [{ name: zipName, detail: formatBytes(pkg.zip.length) }, ...pkg.files.map((f) => ({ name: `  ${f.name}`, detail: formatBytes(f.bytes) }))],
          notes: [t('The .f2d file is the complete Desk2D drawing; DWG and DXF are exchange copies.', '.f2d-filen er hele Desk2D-tegningen; DWG og DXF er kopier til udveksling.')],
        });
        onLog([`ETRANSMIT: Packaged ${pkg.files.length} file(s) into "${zipName}" (${pkg.zip.length} bytes).`]);
      } else if (mode === 'template') {
        const namedDoc = { ...doc, name: base };
        const dwt = serializeTemplateDwt(namedDoc);
        const version = readDwgVersionMagic(dwt);
        save(new Blob([dwt as unknown as BlobPart], { type: 'application/octet-stream' }), `${base}.dwt`);
        const rows: ResultRow[] = [
          {
            name: `${base}.dwt`,
            detail: `${formatBytes(dwt.length)} · DWG ${describeDwgVersion(version)} · ${doc.layers.length} ${t('layers', 'lag')}${
              Object.keys(doc.blocks).length === 0
                ? ''
                : isModernDwgVersion(version)
                  ? `, ${Object.keys(doc.blocks).length} ${t('blocks', 'blokke')}`
                  : ` · ${includeF2dt ? t('blocks not included in this DWG version (they are in the .f2dt)', 'blokke er ikke med i denne DWG-version (de er i .f2dt)') : t('blocks not included in this DWG version (tick .f2dt to keep them)', 'blokke er ikke med i denne DWG-version (vælg .f2dt for at beholde dem)')}`
            }`,
          },
        ];
        if (includeF2dt) {
          const json = serializeTemplate(namedDoc, base);
          save(new Blob([json], { type: 'application/json' }), `${base}.f2dt`);
          rows.push({
            name: `${base}.f2dt`,
            detail: `${formatBytes(json.length)} · ${doc.layouts.length} ${t('sheets', 'ark')}, ${Object.keys(doc.blocks).length} ${t('blocks', 'blokke')}, ${(doc.ctbTable?.length ?? 0)} ${t('pen rules', 'penneregler')}, ${(doc.layerStates?.length ?? 0)} ${t('layer states', 'lagtilstande')}`,
          });
        }
        setResult({
          mode,
          rows,
          notes: [
            t('Open a template with File › Open: it becomes a NEW drawing with the template\'s layers and styles.', 'Åbn en skabelon med Filer › Åbn: den bliver en NY tegning med skabelonens lag og stile.'),
            ...(includeF2dt ? [MULTI_DOWNLOAD_NOTE()] : []),
          ],
        });
        onLog([`TEMPLATE: Saved DWG template "${base}.dwt" (${version ?? 'DWG'})${includeF2dt ? ` + Desk2D template "${base}.f2dt"` : ''}.`]);
      } else if (mode === 'git') {
        const text = serializeProjectCanonical({ ...doc, name: base }, { deterministicTimestamp: true });
        save(new Blob([text], { type: 'application/json' }), `${base}.f2d`);
        const hash = await sha256Short(text);
        setResult({
          mode,
          rows: [{ name: `${base}.f2d`, detail: `${formatBytes(text.length)}${hash ? ` · ${t('fingerprint', 'fingeraftryk')} ${hash}` : ''}` }],
          notes: [
            t(
              'Saving the same drawing again gives a byte-identical file (same fingerprint), so Git only shows real changes. Nothing is committed or pushed — put the file in your repository yourself. If your browser already has a file with this name in Downloads it may add " (1)".',
              'Gemmer du samme tegning igen, bliver filen helt ens (samme fingeraftryk), så Git kun viser rigtige ændringer. Intet bliver committet eller pushet — læg selv filen i dit repository. Har browseren allerede en fil med dette navn i Overførsler, kan den tilføje " (1)".',
            ),
          ],
        });
        onLog([`SAVEGIT: Saved stable Git-friendly "${base}.f2d"${hash ? ` (fingerprint ${hash})` : ''}. Nothing was committed or pushed.`]);
      } else {
        const out = exportDwgExchange({ ...doc, name: base }, { includeDxf });
        save(new Blob([out.dwgBytes as unknown as BlobPart], { type: 'application/octet-stream' }), `${base}.dwg`);
        const rows: ResultRow[] = [{ name: `${base}.dwg`, detail: `${formatBytes(out.dwgBytes.length)} · ${describeDwgVersion(out.dwgVersion)}` }];
        if (out.dxfText) {
          const dxfName = `${base}_${out.dxfVersion}.dxf`;
          save(new Blob([out.dxfText], { type: 'application/dxf' }), dxfName);
          rows.push({ name: dxfName, detail: `${formatBytes(out.dxfText.length)} · DXF ${out.dxfVersion} — AutoCAD 2000 ${t('and newer', 'og nyere')}` });
        }
        setResult({
          mode,
          rows,
          notes: [
            ...(out.notices.length > 0 ? [`${t('Simplified in DWG:', 'Forenklet i DWG:')} ${out.notices.join('; ')}.`] : []),
            ...(out.dxfText ? [MULTI_DOWNLOAD_NOTE()] : []),
          ],
        });
        onLog([
          `DWGOUTMODERN: Saved "${base}.dwg" (${out.dwgVersion ?? 'DWG'})${out.dxfText ? ` + "${base}_${out.dxfVersion}.dxf"` : ''}.`,
        ]);
      }
    } catch (err) {
      const m = err instanceof Error ? err.message : String(err);
      setError(m);
      onLog([`${mode.toUpperCase()} failed: ${m}`]);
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
          ? t('Save stable .f2d', 'Gem stabil .f2d')
          : t('Save DWG', 'Gem DWG');

  return (
    <>
      <div className="modal-header">
        <h3>{t('Package & Export', 'Pak og eksportér')}</h3>
        <button type="button" onClick={onClose} aria-label={t('Close dialog', 'Luk vindue')} title={t('Close (Esc)', 'Luk (Esc)')}>✕</button>
      </div>
      <div className="modal-body" data-testid="package-export-dialog">
        <div className="mini-row" role="tablist" style={{ marginBottom: 10, flexWrap: 'wrap' }}>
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
              'Saves your layers and styles — without the drawing itself — as a DWG template (.dwt). The DWG version actually written is shown after saving; older DWG versions keep layers but not block definitions, and some programs may not open them. The Desk2D template (.f2dt) keeps everything: blocks, all dimension styles, sheets, pen tables and layer states.',
              'Gemmer dine lag og stile — uden selve tegningen — som DWG-skabelon (.dwt). Den DWG-version, der faktisk skrives, vises efter gem; ældre DWG-versioner gemmer lag, men ikke blokdefinitioner, og nogle programmer kan ikke åbne dem. Desk2D-skabelonen (.f2dt) gemmer det hele: blokke, alle målestile, ark, pennetabeller og lagtilstande.',
            )}
          {mode === 'git' &&
            t(
              'Saves a stable .f2d file for Git or other version control: keys are sorted and timestamps fixed, so an unchanged drawing gives an identical file. It only downloads a file — it never commits or pushes.',
              'Gemmer en stabil .f2d-fil til Git eller anden versionsstyring: nøgler sorteres og tidsstempler låses, så en uændret tegning giver en identisk fil. Den henter kun en fil — den committer eller pusher aldrig.',
            )}
          {mode === 'dwg' &&
            t(
              'Saves a binary DWG with Desk2D\'s DWG writer and, if chosen, a DXF in AutoCAD 2000 format (AC1015). The result shows the exact DWG version written.',
              'Gemmer en binær DWG med Desk2D\'s DWG-skriver og, hvis valgt, en DXF i AutoCAD 2000-format (AC1015). Resultatet viser præcis, hvilken DWG-version der blev skrevet.',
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
            </>
          )}
          {mode === 'template' && (
            <label className="check-inline">
              <input type="checkbox" checked={includeF2dt} onChange={(e) => setIncludeF2dt(e.target.checked)} />
              {t('Also save Desk2D template (.f2dt) with sheets, pen tables & layer states', 'Gem også Desk2D-skabelon (.f2dt) med ark, pennetabeller og lagtilstande')}
            </label>
          )}
          {mode === 'dwg' && (
            <label className="check-inline">
              <input type="checkbox" checked={includeDxf} onChange={(e) => setIncludeDxf(e.target.checked)} />
              {t('Also save DXF (AC1015 — AutoCAD 2000 and newer)', 'Gem også DXF (AC1015 — AutoCAD 2000 og nyere)')}
            </label>
          )}
        </div>
        {error && <p className="prop-hint" role="alert" style={{ color: 'var(--red)' }}>{error}</p>}
        {result && result.mode === mode && (
          <div role="status" data-testid="package-result" className="layer-card" style={{ marginTop: 8, fontSize: 12 }}>
            <strong style={{ color: 'var(--green)' }}>✓ {t('Saved to your Downloads folder:', 'Gemt i mappen Overførsler:')}</strong>
            {result.rows.map((r) => (
              <div key={r.name} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, whiteSpace: 'pre' }}>
                <code>{r.name}</code>
                <span style={{ color: 'var(--text-dim)', whiteSpace: 'normal', textAlign: 'right' }}>{r.detail}</span>
                {savedBlobs.current.has(r.name) && (
                  <button
                    type="button"
                    className="mini-btn"
                    style={{ flex: '0 0 auto' }}
                    title={t('Download this file again', 'Hent denne fil igen')}
                    aria-label={`${t('Download again', 'Hent igen')}: ${r.name}`}
                    onClick={() => onDownloadBlob(savedBlobs.current.get(r.name)!, r.name)}
                  >
                    ⤓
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
        <button type="button" className="btn-primary" data-testid="package-run" onClick={() => void run()}>{primaryLabel}</button>
        <button type="button" className="btn-secondary" onClick={onClose}>{t('Close', 'Luk')}</button>
      </div>
    </>
  );
};
