import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BUG_CATEGORIES,
  CadDocument,
  CapturedSourceFile,
  collectDiagnosticSnapshot,
  DefaultDrawingFormat,
  deriveReportTitle,
  FEATURE_CATEGORIES,
  FeedbackCategory,
  FeedbackKind,
  FeedbackReportMeta,
  formatBytes,
  formatFeedbackSummaryMarkdown,
  getDiagnosticErrors,
  MAX_FEEDBACK_UPLOAD_BYTES,
  submitFeedbackMultipart,
} from '@core/index';
import { buildFeedbackZipBundle, dataUrlToPngBytes, FeedbackBundleExtraFile } from '@export/index';

export interface FeedbackDialogProps {
  initialMode?: FeedbackKind;
  /** Editable prefill, e.g. when opened from the "Send error report?" prompt. */
  initialDescription?: string;
  doc: CadDocument;
  selectedCount: number;
  undoDepth: number;
  redoDepth: number;
  theme: 'dark' | 'light';
  defaultSaveFormat: DefaultDrawingFormat;
  activeCommand: string | null;
  sourceFile: CapturedSourceFile | null;
  onCaptureCanvasPng: () => string | null;
  onDownloadBlob: (blob: Blob, filename: string) => void;
  onLog: (lines: string[]) => void;
  onClose: () => void;
}

function defaultCategoryForKind(kind: FeedbackKind): FeedbackCategory {
  if (kind === 'feature') return 'cad-command';
  const lastErr = getDiagnosticErrors().slice(-1)[0];
  if (lastErr?.source === 'import') return 'dwg-dxf-import';
  if (lastErr?.source === 'export') return 'export-pdf';
  if (lastErr?.source === 'window' || lastErr?.source === 'promise') return 'ui-crash';
  return 'drawing-editing';
}

export const FeedbackDialog: React.FC<FeedbackDialogProps> = ({
  initialMode = 'bug',
  initialDescription = '',
  doc,
  selectedCount,
  undoDepth,
  redoDepth,
  theme,
  defaultSaveFormat,
  activeCommand,
  sourceFile,
  onCaptureCanvasPng,
  onDownloadBlob,
  onLog,
  onClose,
}) => {
  const [kind, setKind] = useState<FeedbackKind>(initialMode);
  const [category, setCategory] = useState<FeedbackCategory>(() => defaultCategoryForKind(initialMode));
  const [description, setDescription] = useState(initialDescription);
  const [contactEmail, setContactEmail] = useState('');

  // Privacy-first defaults: technical metadata ON for bugs; drawing, original file & screenshot are 1-click opt-in
  const [includeDiagnostics, setIncludeDiagnostics] = useState<boolean>(initialMode === 'bug');
  const [includeCurrentDrawing, setIncludeCurrentDrawing] = useState<boolean>(false);
  const [includeOriginalFile, setIncludeOriginalFile] = useState<boolean>(false);
  const [includeScreenshot, setIncludeScreenshot] = useState<boolean>(false);
  const [screenshotDataUrl, setScreenshotDataUrl] = useState<string | null>(null);
  const [screenshotBytes, setScreenshotBytes] = useState<Uint8Array | null>(null);
  const [extraFiles, setExtraFiles] = useState<FeedbackBundleExtraFile[]>([]);

  const [submitting, setSubmitting] = useState(false);
  const [submittedResult, setSubmittedResult] = useState<{
    id?: string;
    delivered?: string[];
    fileCount: number;
    warning?: string;
  } | null>(null);
  const [fallbackState, setFallbackState] = useState<{
    message: string;
    zipBytes: Uint8Array;
    fileName: string;
    summaryMarkdown: string;
  } | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copiedSummary, setCopiedSummary] = useState(false);

  const extraInputRef = useRef<HTMLInputElement>(null);

  const diagnostics = useMemo(
    () =>
      collectDiagnosticSnapshot({
        doc,
        selectedCount,
        undoDepth,
        redoDepth,
        theme,
        defaultSaveFormat,
        activeCommand,
        sourceFile,
      }),
    [doc, selectedCount, undoDepth, redoDepth, theme, defaultSaveFormat, activeCommand, sourceFile],
  );

  // Switch category & diagnostics default smoothly when toggling Bug <-> Feature
  const handleSelectKind = (next: FeedbackKind) => {
    setKind(next);
    setCategory(defaultCategoryForKind(next));
    setIncludeDiagnostics(next === 'bug');
    setErrorMsg(null);
    setFallbackState(null);
  };

  // Capture live canvas screenshot only when the user explicitly checks the box
  useEffect(() => {
    if (!includeScreenshot) {
      setScreenshotDataUrl(null);
      setScreenshotBytes(null);
      return;
    }
    const url = onCaptureCanvasPng();
    if (url) {
      setScreenshotDataUrl(url);
      setScreenshotBytes(dataUrlToPngBytes(url));
    }
  }, [includeScreenshot, onCaptureCanvasPng]);

  const categories = kind === 'bug' ? BUG_CATEGORIES : FEATURE_CATEGORIES;

  // Lightweight live estimate of bundle size (avoids re-serializing huge drawings on every keystroke)
  const estimatedSizeBytes = useMemo(() => {
    let total = 2400; // summary.md + report.json
    if (includeDiagnostics) total += JSON.stringify(diagnostics).length;
    if (includeCurrentDrawing) total += Math.max(1500, doc.entities.length * 220);
    if (includeOriginalFile && sourceFile?.bytes) total += sourceFile.bytes.length;
    if (includeScreenshot && screenshotBytes) total += screenshotBytes.length;
    for (const f of extraFiles) total += f.bytes.length;
    return total;
  }, [diagnostics, doc.entities.length, extraFiles, includeCurrentDrawing, includeDiagnostics, includeOriginalFile, includeScreenshot, screenshotBytes, sourceFile]);

  const buildBundle = () => {
    const cleanEmail = contactEmail.trim();
    const title = deriveReportTitle(kind, category, description);
    const meta: FeedbackReportMeta = {
      kind,
      category,
      title,
      description: description.trim(),
      ...(cleanEmail ? { contactEmail: cleanEmail } : {}),
      source: 'in-app',
      includeDiagnostics,
      attachedFiles: [],
      createdAt: new Date().toISOString(),
    };
    const bundle = buildFeedbackZipBundle({
      meta,
      diagnostics: includeDiagnostics ? diagnostics : null,
      currentDoc: includeCurrentDrawing ? doc : null,
      originalSourceFile: includeOriginalFile ? sourceFile : null,
      screenshotPngBytes: includeScreenshot ? screenshotBytes : null,
      extraFiles,
    });
    return { meta, bundle };
  };

  const handleAddExtraFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setErrorMsg(null);
    const added: FeedbackBundleExtraFile[] = [];
    for (const file of Array.from(files)) {
      if (extraFiles.length + added.length >= 4) {
        setErrorMsg('You can attach up to 4 extra files.');
        break;
      }
      if (file.size > MAX_FEEDBACK_UPLOAD_BYTES) {
        setErrorMsg(`"${file.name}" exceeds the ${formatBytes(MAX_FEEDBACK_UPLOAD_BYTES)} upload limit.`);
        continue;
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      added.push({ name: file.name, bytes });
    }
    if (added.length > 0) setExtraFiles((prev) => [...prev, ...added]);
  };

  const handleDownloadZipOnly = () => {
    const { bundle } = buildBundle();
    const ab = bundle.zipBytes.buffer.slice(
      bundle.zipBytes.byteOffset,
      bundle.zipBytes.byteOffset + bundle.zipBytes.byteLength,
    ) as ArrayBuffer;
    onDownloadBlob(new Blob([ab], { type: 'application/zip' }), bundle.fileName);
    onLog([`FEEDBACK: Saved diagnostic bundle "${bundle.fileName}" (${formatBytes(bundle.zipBytes.length)}).`]);
  };

  const handleCopySummary = async (summaryText?: string) => {
    const text = summaryText ?? formatFeedbackSummaryMarkdown(buildBundle().meta, includeDiagnostics ? diagnostics : null);
    try {
      await navigator.clipboard.writeText(text);
      setCopiedSummary(true);
      setTimeout(() => setCopiedSummary(false), 2500);
    } catch {
      setErrorMsg('Could not copy to clipboard — use Download ZIP instead.');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setFallbackState(null);

    if (!description.trim()) {
      setErrorMsg(kind === 'bug' ? 'Please write at least one short line describing what went wrong.' : 'Please write one short line describing the feature you want.');
      return;
    }

    const { meta, bundle } = buildBundle();
    if (bundle.exceedsUploadLimit) {
      setErrorMsg(
        `Bundle is ${formatBytes(bundle.zipBytes.length)} (max ${formatBytes(MAX_FEEDBACK_UPLOAD_BYTES)} for direct upload). Uncheck a large file or click "Download ZIP".`,
      );
      return;
    }

    setSubmitting(true);
    try {
      const res = await submitFeedbackMultipart({
        meta,
        diagnostics: includeDiagnostics ? diagnostics : null,
        bundleZip: { name: bundle.fileName, bytes: bundle.zipBytes },
      });
      if (res.ok) {
        setSubmittedResult({
          id: res.id,
          delivered: res.delivered,
          fileCount: bundle.includedFiles.length,
          warning: res.warning,
        });
        if (res.partial || res.fallbackRequired) {
          setFallbackState({
            message: res.warning || 'Your report text was received, but attachments could not be archived — save the ZIP bundle below.',
            zipBytes: bundle.zipBytes,
            fileName: bundle.fileName,
            summaryMarkdown: bundle.summaryMarkdown,
          });
        }
        onLog([`FEEDBACK: Submitted ${kind} report${res.id ? ` (${res.id})` : ''}. Thank you!`]);
      } else if (res.fallbackRequired) {
        setFallbackState({
          message: res.error || 'Direct upload is unavailable right now — save the ready-made ZIP bundle in 1 click.',
          zipBytes: bundle.zipBytes,
          fileName: bundle.fileName,
          summaryMarkdown: bundle.summaryMarkdown,
        });
      } else {
        setErrorMsg(res.error || 'Could not submit report.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const recentErrCount = diagnostics.recentErrors.length;

  return (
    <>
      <div className="modal-header">
        <h3>Send Bug Report or Feature Request (FEEDBACK)</h3>
        <button type="button" onClick={onClose} aria-label="Close">✕</button>
      </div>

      {submittedResult ? (
        <>
          <div className="modal-body feedback-body">
            <div className="feedback-success-card" data-testid="feedback-success">
              <div className="feedback-success-title">Thank you — report received</div>
              {submittedResult.id && (
                <div className="feedback-ref-id">
                  Reference ID: <code>{submittedResult.id}</code>
                </div>
              )}
              <p className="prop-hint" style={{ marginTop: 8 }}>
                Your {kind === 'bug' ? 'bug report' : 'feature request'} ({submittedResult.fileCount} item
                {submittedResult.fileCount === 1 ? '' : 's'} packaged) has been sent.
              </p>
            </div>
            {fallbackState && (
              <div className="feedback-fallback-card" data-testid="feedback-fallback">
                <div className="feedback-fallback-title">Attachments not archived — local ZIP ready</div>
                <p className="prop-hint">{fallbackState.message}</p>
                <div className="feedback-fallback-actions">
                  <button
                    type="button"
                    className="btn-primary"
                    onClick={() => {
                      const ab = fallbackState.zipBytes.buffer.slice(
                        fallbackState.zipBytes.byteOffset,
                        fallbackState.zipBytes.byteOffset + fallbackState.zipBytes.byteLength,
                      ) as ArrayBuffer;
                      onDownloadBlob(new Blob([ab], { type: 'application/zip' }), fallbackState.fileName);
                      onLog([`FEEDBACK: Downloaded fallback bundle "${fallbackState.fileName}".`]);
                    }}
                  >
                    Download {fallbackState.fileName} ({formatBytes(fallbackState.zipBytes.length)})
                  </button>
                </div>
              </div>
            )}
          </div>
          <div className="modal-footer">
            <button type="button" className="btn-primary" onClick={onClose}>
              Back to Drawing
            </button>
          </div>
        </>
      ) : (
        <form onSubmit={handleSubmit}>
          <div className="modal-body feedback-body">
            {/* Mode Switcher */}
            <div className="feedback-mode-row" role="tablist" aria-label="Report type">
              <button
                type="button"
                role="tab"
                aria-selected={kind === 'bug'}
                data-testid="feedback-mode-bug"
                className={`feedback-mode-btn ${kind === 'bug' ? 'active bug' : ''}`}
                onClick={() => handleSelectKind('bug')}
              >
                Bug Report
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={kind === 'feature'}
                data-testid="feedback-mode-feature"
                className={`feedback-mode-btn ${kind === 'feature' ? 'active feature' : ''}`}
                onClick={() => handleSelectKind('feature')}
              >
                Feature Request
              </button>
            </div>

            {/* 1-Click Category Chips */}
            <div className="feedback-section">
              <span className="feedback-label">Area (1 click)</span>
              <div className="feedback-chips">
                {categories.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    className={`feedback-chip ${category === c.id ? 'active' : ''}`}
                    onClick={() => setCategory(c.id)}
                  >
                    {c.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Minimal Description Box */}
            <label className="feedback-section">
              <span className="feedback-label">
                {kind === 'bug' ? 'What happened? (1–2 sentences is plenty)' : 'What would you like Desk2D to do?'}
              </span>
              <textarea
                data-testid="feedback-description"
                rows={4}
                autoFocus
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder={
                  kind === 'bug'
                    ? 'Example: Opened a 2024 DWG floor plan and the hatch fills disappeared after ZOOM extents.'
                    : 'Example: Add batch export of all layouts to separate DXF files in one click.'
                }
              />
            </label>

            {/* Attachments & Diagnostics */}
            <div className="feedback-attach-box">
              <div className="feedback-attach-head">
                <span className="feedback-label">Attachments &amp; Diagnostics</span>
                <span className="feedback-size-pill">~{formatBytes(estimatedSizeBytes)}</span>
              </div>

              <label className="feedback-check-row">
                <input
                  type="checkbox"
                  data-testid="feedback-opt-diagnostics"
                  checked={includeDiagnostics}
                  onChange={(e) => setIncludeDiagnostics(e.target.checked)}
                />
                <span>
                  <strong>Technical diagnostics</strong> (Desk2D v{diagnostics.app.version}, OS/browser, entity counts, last{' '}
                  {diagnostics.recentCommands.length} commands
                  {recentErrCount > 0 ? `, ${recentErrCount} recent error${recentErrCount === 1 ? '' : 's'}` : ''}) —{' '}
                  <em>no drawing geometry or text</em>
                </span>
              </label>

              <label className="feedback-check-row">
                <input
                  type="checkbox"
                  data-testid="feedback-opt-drawing"
                  checked={includeCurrentDrawing}
                  onChange={(e) => setIncludeCurrentDrawing(e.target.checked)}
                />
                <span>
                  <strong>Attach current drawing</strong> (<code>{doc.name || 'Drawing1'}.f2d</code> · {doc.entities.length}{' '}
                  entities) — <em>optional opt-in</em>
                </span>
              </label>

              {sourceFile && (
                <label className="feedback-check-row">
                  <input
                    type="checkbox"
                    data-testid="feedback-opt-original"
                    disabled={!sourceFile.bytes}
                    checked={includeOriginalFile && Boolean(sourceFile.bytes)}
                    onChange={(e) => setIncludeOriginalFile(e.target.checked)}
                  />
                  <span>
                    <strong>Attach original opened file</strong> (<code>{sourceFile.name}</code> · {formatBytes(sourceFile.size)})
                    {!sourceFile.bytes && sourceFile.truncatedReason ? ` — ${sourceFile.truncatedReason}` : ' — optional opt-in'}
                  </span>
                </label>
              )}

              <label className="feedback-check-row">
                <input
                  type="checkbox"
                  data-testid="feedback-opt-screenshot"
                  checked={includeScreenshot}
                  onChange={(e) => setIncludeScreenshot(e.target.checked)}
                />
                <span>
                  <strong>Attach viewport screenshot</strong> (PNG snapshot of current canvas) — <em>optional opt-in</em>
                </span>
              </label>

              {includeScreenshot && screenshotDataUrl && (
                <div className="feedback-shot-preview">
                  <img src={screenshotDataUrl} alt="Captured canvas screenshot preview" />
                </div>
              )}

              {/* Extra files */}
              <div className="feedback-extra-row">
                <input
                  ref={extraInputRef}
                  type="file"
                  multiple
                  style={{ display: 'none' }}
                  accept=".dwg,.dxf,.f2d,.dwt,.svg,.pdf,.png,.jpg,.jpeg,.webp,.zip,.txt,.log"
                  onChange={(e) => {
                    void handleAddExtraFiles(e.target.files);
                    e.target.value = '';
                  }}
                />
                <button
                  type="button"
                  className="mini-btn"
                  onClick={() => extraInputRef.current?.click()}
                >
                  + Attach extra file (DWG, DXF, image…)
                </button>
                {extraFiles.map((f, idx) => (
                  <span key={`${f.name}-${idx}`} className="feedback-file-tag">
                    {f.name} ({formatBytes(f.bytes.length)})
                    <button
                      type="button"
                      aria-label={`Remove ${f.name}`}
                      onClick={() => setExtraFiles((prev) => prev.filter((_, i) => i !== idx))}
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>

              {includeDiagnostics && (
                <details className="feedback-inspect">
                  <summary>Inspect exact diagnostic metadata before sending</summary>
                  <pre>{JSON.stringify(diagnostics, null, 2)}</pre>
                </details>
              )}
            </div>

            {/* Optional Contact */}
            <label className="feedback-section">
              <span className="feedback-label">Email (optional — only if you want a follow-up)</span>
              <input
                type="text"
                inputMode="email"
                value={contactEmail}
                onChange={(e) => setContactEmail(e.target.value)}
                placeholder="name@example.com (leave blank to stay anonymous)"
              />
            </label>

            <p className="feedback-privacy-note">
              Local-first privacy: nothing leaves your device until you click Send. Your drawings are never attached unless you explicitly check the box above.
            </p>

            {errorMsg && <div className="feedback-error-banner" role="alert">{errorMsg}</div>}

            {fallbackState && (
              <div className="feedback-fallback-card" data-testid="feedback-fallback">
                <div className="feedback-fallback-title">Direct upload unavailable — 1-click offline package ready</div>
                <p className="prop-hint">{fallbackState.message}</p>
                <div className="feedback-fallback-actions">
                  <button
                    type="button"
                    className="btn-primary"
                    onClick={() => {
                      const ab = fallbackState.zipBytes.buffer.slice(
                        fallbackState.zipBytes.byteOffset,
                        fallbackState.zipBytes.byteOffset + fallbackState.zipBytes.byteLength,
                      ) as ArrayBuffer;
                      onDownloadBlob(new Blob([ab], { type: 'application/zip' }), fallbackState.fileName);
                      onLog([`FEEDBACK: Downloaded fallback bundle "${fallbackState.fileName}".`]);
                    }}
                  >
                    Download {fallbackState.fileName} ({formatBytes(fallbackState.zipBytes.length)})
                  </button>
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => void handleCopySummary(fallbackState.summaryMarkdown)}
                  >
                    {copiedSummary ? 'Copied Summary ✓' : 'Copy Summary'}
                  </button>
                </div>
                <p className="prop-hint" style={{ marginTop: 6 }}>
                  Drop the downloaded ZIP onto <strong>desk2d.com/feedback/</strong> from any browser, or share it with the maintainer.
                </p>
              </div>
            )}
          </div>

          <div className="modal-footer feedback-footer">
            <button
              type="button"
              className="btn-secondary"
              data-testid="feedback-download-zip"
              onClick={handleDownloadZipOnly}
              title="Save a local diagnostic ZIP without sending anything over the network"
            >
              Download ZIP only
            </button>
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" className="btn-secondary" onClick={onClose}>
                Cancel
              </button>
              <button
                type="submit"
                className="btn-primary"
                data-testid="feedback-submit"
                disabled={submitting}
              >
                {submitting ? 'Sending…' : kind === 'bug' ? 'Send Bug Report' : 'Send Feature Request'}
              </button>
            </div>
          </div>
        </form>
      )}
    </>
  );
};
