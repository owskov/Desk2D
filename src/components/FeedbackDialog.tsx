import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BUG_CATEGORIES,
  CadDocument,
  CapturedSourceFile,
  collectDiagnosticSnapshot,
  DefaultDrawingFormat,
  deriveReportTitle,
  extractClipboardImageFiles,
  FEATURE_CATEGORIES,
  FeedbackCategory,
  FeedbackKind,
  FeedbackReportMeta,
  FeedbackToolContext,
  formatBytes,
  formatContextualFeedbackTitle,
  formatFeedbackSummaryMarkdown,
  getDiagnosticErrors,
  guessPreviewImageMime,
  MAX_FEEDBACK_EXTRA_FILES,
  MAX_FEEDBACK_UPLOAD_BYTES,
  readClipboardImagesViaAsyncApi,
  submitFeedbackMultipart,
} from '@core/index';
import { buildFeedbackZipBundle, dataUrlToPngBytes, FeedbackBundleExtraFile } from '@export/index';
import { registerFeedbackDismissGuard } from './feedbackDismissGuard';

interface AttachedExtraFile extends FeedbackBundleExtraFile {
  id: string;
  mimeType?: string;
  previewUrl?: string;
}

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
  /** Set when opened from a tool's own Feedback button: shown in the dialog, the report title and diagnostics. */
  context?: FeedbackToolContext | null;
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
  context = null,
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
  const [extraFiles, setExtraFiles] = useState<AttachedExtraFile[]>([]);
  const [isDragOver, setIsDragOver] = useState(false);
  const [pasteNotice, setPasteNotice] = useState<string | null>(null);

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

  // Discard guard: Esc, a backdrop click or ✕ ask "Discard your feedback?" before throwing away typed input.
  // "Cancel" is the labelled, deliberate discard action and closes straight away (see feedbackDismissGuard.ts).
  // While a report is being sent nothing would be lost, and closing would hide the result: those gestures wait.
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const keepEditingRef = useRef<HTMLButtonElement>(null);
  const headerRef = useRef<HTMLDivElement>(null);
  const successBackRef = useRef<HTMLButtonElement>(null);
  const focusBeforeConfirmRef = useRef<HTMLElement | null>(null);
  const hasTypedInput =
    !submittedResult &&
    (description.trim() !== initialDescription.trim() || contactEmail.trim() !== '' || extraFiles.length > 0);
  const dismissStateRef = useRef({ hasTypedInput, confirmDiscard, submitting });
  useEffect(() => {
    dismissStateRef.current = { hasTypedInput, confirmDiscard, submitting };
  });
  const keepEditing = useCallback(() => {
    dismissStateRef.current = { ...dismissStateRef.current, confirmDiscard: false };
    setConfirmDiscard(false);
    const back = focusBeforeConfirmRef.current;
    focusBeforeConfirmRef.current = null;
    window.requestAnimationFrame(() => {
      // The question was opened again meanwhile (fast repeated Esc): its own effect owns focus now.
      if (dismissStateRef.current.confirmDiscard) return;
      const card = headerRef.current?.closest<HTMLElement>('.modal-card') ?? null;
      // Back to where the user was; if that control is gone or disabled, fall back to the description box or the
      // first usable control (never the question's own buttons) so focus never drops to <body> behind the modal.
      const usable = (el: Element | null | undefined): el is HTMLElement =>
        el instanceof HTMLElement &&
        document.contains(el) &&
        !(el as HTMLButtonElement).disabled &&
        el.offsetParent !== null &&
        !el.closest('[inert], .feedback-discard-layer');
      const fallback = card
        ? [card.querySelector('textarea'), ...card.querySelectorAll<HTMLElement>('button, [href], input, select, textarea')].find(usable)
        : undefined;
      const target = usable(back) ? back : fallback;
      target?.focus();
    });
  }, []);
  const guardDismiss = useCallback((): boolean => {
    const st = dismissStateRef.current;
    if (st.confirmDiscard) {
      keepEditing(); // Esc on the confirmation keeps editing
      return true;
    }
    if (st.submitting) return true; // "Sending…": stay open until the result is shown
    if (!st.hasTypedInput) return false;
    focusBeforeConfirmRef.current = document.activeElement as HTMLElement | null;
    dismissStateRef.current = { ...st, confirmDiscard: true };
    setConfirmDiscard(true);
    return true;
  }, [keepEditing]);
  useEffect(() => registerFeedbackDismissGuard(guardDismiss), [guardDismiss]);
  const showDiscardConfirm = confirmDiscard && !submittedResult;
  useEffect(() => {
    if (showDiscardConfirm) keepEditingRef.current?.focus();
  }, [showDiscardConfirm]);
  // Report sent: drop any question and move focus to "Back to …" (the focused Send button has just unmounted).
  useEffect(() => {
    if (!submittedResult) return;
    setConfirmDiscard(false);
    const raf = window.requestAnimationFrame(() => successBackRef.current?.focus());
    return () => window.cancelAnimationFrame(raf);
  }, [submittedResult]);
  const requestDismiss = () => {
    if (!guardDismiss()) onClose();
  };

  const extraInputRef = useRef<HTMLInputElement>(null);
  const extraFilesRef = useRef<AttachedExtraFile[]>([]);
  const previewUrlsRef = useRef<Set<string>>(new Set());
  const mountedRef = useRef(true);
  const dragDepthRef = useRef(0);
  const nextExtraIdRef = useRef(1);
  const pasteNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    extraFilesRef.current = extraFiles;
  }, [extraFiles]);

  useEffect(() => {
    mountedRef.current = true;
    const urls = previewUrlsRef.current;
    return () => {
      mountedRef.current = false;
      if (pasteNoticeTimerRef.current) {
        clearTimeout(pasteNoticeTimerRef.current);
        pasteNoticeTimerRef.current = null;
      }
      if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        for (const url of urls) {
          URL.revokeObjectURL(url);
        }
      }
      urls.clear();
    };
  }, []);

  const createImagePreviewUrl = useCallback((bytes: Uint8Array, name: string, explicitMime?: string): string | undefined => {
    const mime = guessPreviewImageMime(name, explicitMime);
    if (!mime || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return undefined;
    const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    const url = URL.createObjectURL(new Blob([ab], { type: mime }));
    previewUrlsRef.current.add(url);
    return url;
  }, []);

  const revokeImagePreviewUrl = useCallback((url?: string) => {
    if (!url) return;
    if (previewUrlsRef.current.delete(url) && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(url);
    }
  }, []);

  const showTransientPasteNotice = useCallback((msg: string) => {
    setPasteNotice(msg);
    if (pasteNoticeTimerRef.current) clearTimeout(pasteNoticeTimerRef.current);
    pasteNoticeTimerRef.current = setTimeout(() => {
      if (mountedRef.current) setPasteNotice(null);
      pasteNoticeTimerRef.current = null;
    }, 4000);
  }, []);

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
        uiContext: context,
      }),
    [doc, selectedCount, undoDepth, redoDepth, theme, defaultSaveFormat, activeCommand, sourceFile, context],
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
    const title = formatContextualFeedbackTitle(context, deriveReportTitle(kind, category, description));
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
      ...(context ? { context } : {}),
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

  const handleAddExtraFiles = useCallback(
    async (files: FileList | File[] | null, opts?: { fromPaste?: boolean }) => {
      if (!files || files.length === 0) return;
      setErrorMsg(null);
      const list = Array.from(files);
      const added: AttachedExtraFile[] = [];
      let currentCount = extraFilesRef.current.length;
      let currentBytes = extraFilesRef.current.reduce((sum, f) => sum + f.bytes.length, 0);
      let firstErr: string | null = null;

      for (const file of list) {
        if (currentCount + added.length >= MAX_FEEDBACK_EXTRA_FILES) {
          firstErr ??= `You can attach up to ${MAX_FEEDBACK_EXTRA_FILES} extra files.`;
          break;
        }
        if (file.size <= 0) {
          firstErr ??= `"${file.name}" is empty (0 B) and cannot be attached.`;
          continue;
        }
        if (file.size > MAX_FEEDBACK_UPLOAD_BYTES) {
          firstErr ??= `"${file.name}" exceeds the ${formatBytes(MAX_FEEDBACK_UPLOAD_BYTES)} upload limit.`;
          continue;
        }
        if (currentBytes + file.size > MAX_FEEDBACK_UPLOAD_BYTES) {
          firstErr ??= `Attachments exceed the ${formatBytes(MAX_FEEDBACK_UPLOAD_BYTES)} upload limit.`;
          continue;
        }
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (!mountedRef.current) return;
        const previewUrl = createImagePreviewUrl(bytes, file.name, file.type);
        currentBytes += bytes.length;
        added.push({
          id: `extra-${nextExtraIdRef.current++}`,
          name: file.name,
          bytes,
          mimeType: file.type || undefined,
          previewUrl,
        });
      }

      if (!mountedRef.current) {
        for (const item of added) revokeImagePreviewUrl(item.previewUrl);
        return;
      }

      if (added.length > 0) {
        const prev = extraFilesRef.current;
        const next = [...prev];
        const accepted: AttachedExtraFile[] = [];
        let totalBytes = prev.reduce((sum, f) => sum + f.bytes.length, 0);
        for (const item of added) {
          if (next.length >= MAX_FEEDBACK_EXTRA_FILES) {
            firstErr ??= `You can attach up to ${MAX_FEEDBACK_EXTRA_FILES} extra files.`;
            revokeImagePreviewUrl(item.previewUrl);
            continue;
          }
          if (totalBytes + item.bytes.length > MAX_FEEDBACK_UPLOAD_BYTES) {
            firstErr ??= `Attachments exceed the ${formatBytes(MAX_FEEDBACK_UPLOAD_BYTES)} upload limit.`;
            revokeImagePreviewUrl(item.previewUrl);
            continue;
          }
          next.push(item);
          accepted.push(item);
          totalBytes += item.bytes.length;
        }
        extraFilesRef.current = next;
        setExtraFiles(next);
        if (opts?.fromPaste && accepted.length > 0) {
          showTransientPasteNotice(
            accepted.length === 1
              ? `Pasted ${accepted[0].name}`
              : `Pasted ${accepted.length} screenshots`,
          );
        }
      }
      if (firstErr) setErrorMsg(firstErr);
    },
    [createImagePreviewUrl, revokeImagePreviewUrl, showTransientPasteNotice],
  );

  const handleRemoveExtraFile = useCallback(
    (id: string) => {
      const prev = extraFilesRef.current;
      const target = prev.find((f) => f.id === id);
      if (target?.previewUrl) revokeImagePreviewUrl(target.previewUrl);
      const next = prev.filter((f) => f.id !== id);
      extraFilesRef.current = next;
      setExtraFiles(next);
    },
    [revokeImagePreviewUrl],
  );

  const handlePasteButtonClick = useCallback(async () => {
    setErrorMsg(null);
    const clip = typeof navigator !== 'undefined' ? navigator.clipboard : null;
    const res = await readClipboardImagesViaAsyncApi(
      clip,
      extraFilesRef.current.map((f) => f.name),
    );
    if (!mountedRef.current) return;
    if (res.error) {
      setErrorMsg(res.error);
      return;
    }
    if (res.files.length > 0) {
      await handleAddExtraFiles(res.files, { fromPaste: true });
    }
  }, [handleAddExtraFiles]);

  // Direct Ctrl+V clipboard screenshot paste while the dialog form is open.
  // Never intercepts plain text pasting into the description textarea or email input.
  useEffect(() => {
    if (submittedResult) return;
    const onPaste = (e: ClipboardEvent) => {
      const images = extractClipboardImageFiles(
        e.clipboardData,
        extraFilesRef.current.map((f) => f.name),
      );
      if (images.length === 0) return;
      e.preventDefault();
      void handleAddExtraFiles(images, { fromPaste: true });
    };
    window.addEventListener('paste', onPaste);
    return () => {
      window.removeEventListener('paste', onPaste);
    };
  }, [submittedResult, handleAddExtraFiles]);

  const hasDraggedFiles = (dt: DataTransfer | null): boolean =>
    Boolean(dt && Array.from(dt.types || []).includes('Files'));

  const handleAttachDragEnter = (e: React.DragEvent) => {
    if (!hasDraggedFiles(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current += 1;
    setIsDragOver(true);
  };

  const handleAttachDragOver = (e: React.DragEvent) => {
    if (!hasDraggedFiles(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'copy';
  };

  const handleAttachDragLeave = (e: React.DragEvent) => {
    if (!hasDraggedFiles(e.dataTransfer)) return;
    e.stopPropagation();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setIsDragOver(false);
  };

  const handleAttachDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = 0;
    setIsDragOver(false);
    if (e.dataTransfer?.files?.length) {
      void handleAddExtraFiles(e.dataTransfer.files);
    }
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
      <div className="modal-header" ref={headerRef} inert={showDiscardConfirm || undefined}>
        <h3 id="feedback-dialog-title">{context ? `Feedback on ${context.toolLabel}` : 'Send Bug Report or Feature Request (FEEDBACK)'}</h3>
        <button type="button" onClick={requestDismiss} aria-label="Close">✕</button>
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
            <button ref={successBackRef} type="button" className="btn-primary" data-testid="feedback-success-back" onClick={onClose}>
              {context ? `Back to ${context.toolLabel}` : 'Back to Drawing'}
            </button>
          </div>
        </>
      ) : (
        <form onSubmit={handleSubmit} inert={showDiscardConfirm || undefined}>
          <div className="modal-body feedback-body">
            {context && (
              <p className="feedback-context-note" data-testid="feedback-context">
                About: <strong>{context.toolLabel}</strong> — the report title starts with this tool&apos;s name. Your work there
                stays open; Cancel discards this feedback and takes you back to it.
              </p>
            )}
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
            <div
              className={`feedback-attach-box${isDragOver ? ' is-drag-over' : ''}`}
              onDragEnter={handleAttachDragEnter}
              onDragOver={handleAttachDragOver}
              onDragLeave={handleAttachDragLeave}
              onDrop={handleAttachDrop}
            >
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

              {/* Extra files & direct clipboard paste */}
              <div
                className={`feedback-extra-dropzone${isDragOver ? ' is-drag-over' : ''}`}
                data-testid="feedback-extra-dropzone"
              >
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
                    data-testid="feedback-attach-file"
                    onClick={() => extraInputRef.current?.click()}
                  >
                    + Attach extra file (DWG, DXF, image…)
                  </button>
                  <button
                    type="button"
                    className="mini-btn"
                    data-testid="feedback-paste-screenshot"
                    onClick={() => void handlePasteButtonClick()}
                    title="Read an image from your clipboard, or press Ctrl+V anywhere in this dialog"
                  >
                    + Paste screenshot (Ctrl+V)
                  </button>
                </div>
                <div className="feedback-paste-hint">
                  Tip: Press <kbd>Ctrl+V</kbd> anywhere in this dialog to paste a screenshot directly, or drag &amp; drop files here (max {MAX_FEEDBACK_EXTRA_FILES} extra files).
                </div>
                {pasteNotice && (
                  <div className="feedback-paste-notice" role="status" aria-live="polite" data-testid="feedback-paste-notice">
                    {pasteNotice}
                  </div>
                )}
                {extraFiles.length > 0 && (
                  <div className="feedback-extra-list" data-testid="feedback-extra-list">
                    {extraFiles.map((f) => (
                      <span key={f.id} className="feedback-file-tag" data-testid="feedback-file-tag">
                        {f.previewUrl && (
                          <img
                            className="feedback-file-thumb"
                            src={f.previewUrl}
                            alt={`Preview of ${f.name}`}
                          />
                        )}
                        <span className="feedback-file-label">
                          {f.name} ({formatBytes(f.bytes.length)})
                        </span>
                        <button
                          type="button"
                          aria-label={`Remove ${f.name}`}
                          onClick={() => handleRemoveExtraFile(f.id)}
                        >
                          ×
                        </button>
                      </span>
                    ))}
                  </div>
                )}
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

      {showDiscardConfirm && (
        // A click on the question's text or padding must not pull focus off its buttons onto the dialog card.
        <div
          className="feedback-discard-layer"
          onMouseDown={(e) => {
            if (!(e.target as Element).closest('button')) e.preventDefault();
          }}
        >
          <div
            className="feedback-discard-card"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="feedback-discard-title"
            aria-describedby="feedback-discard-desc"
            data-testid="feedback-discard-confirm"
          >
            <h4 id="feedback-discard-title">Discard your feedback?</h4>
            <p id="feedback-discard-desc">What you have typed or attached will be lost.</p>
            <div className="feedback-discard-actions">
              <button type="button" className="btn-secondary" data-testid="feedback-discard-yes" onClick={onClose}>
                Discard
              </button>
              <button ref={keepEditingRef} type="button" className="btn-primary" data-testid="feedback-discard-keep" onClick={keepEditing}>
                Keep editing
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
