import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  type AppLanguage,
  BUG_CATEGORIES,
  CadDocument,
  CapturedSourceFile,
  collectClientIdentity,
  collectDiagnosticSnapshot,
  DefaultDrawingFormat,
  deriveReportTitle,
  describeFeedbackDrawingAttachments,
  describeFeedbackFailedOpen,
  extractClipboardImageFiles,
  feedbackDiagnosticsSourceFile,
  FEATURE_CATEGORIES,
  FeedbackCategory,
  FeedbackKind,
  FeedbackReportMeta,
  FeedbackToolContext,
  formatBytes,
  formatContextualFeedbackTitle,
  formatFeedbackSummaryMarkdown,
  formatUi,
  getDiagnosticErrors,
  getLastSwBuildStatus,
  guessPreviewImageMime,
  isStaleSwStatus,
  mightBeCapturedSourceFile,
  MAX_FEEDBACK_EXTRA_FILES,
  MAX_FEEDBACK_UPLOAD_BYTES,
  probePortableLauncher,
  probeSwBuildStatus,
  readClipboardImagesViaAsyncApi,
  readShowPreviewFeatures,
  sameCapturedBytes,
  submitFeedbackMultipart,
  type SwBuildStatus,
  toClientIdentityDiagnostics,
  tUi,
} from '@core/index';
import { buildFeedbackZipBundle, dataUrlToPngBytes, FeedbackBundleExtraFile } from '@export/index';
import { registerFeedbackDismissGuard } from './feedbackDismissGuard';
import { FEEDBACK_NO_EMAIL_KEYS, needsContactEmailQuestion } from './feedbackEmailQuestion';
import { useUiI18n } from './UiLanguageContext';

interface AttachedExtraFile extends FeedbackBundleExtraFile {
  id: string;
  mimeType?: string;
  previewUrl?: string;
}

export interface FeedbackDialogProps {
  initialMode?: FeedbackKind;
  /** Editable prefill, e.g. when opened from the "Send error report?" prompt. */
  initialDescription?: string;
  updateReport?: boolean;
  doc: CadDocument;
  selectedCount: number;
  undoDepth: number;
  redoDepth: number;
  theme: 'dark' | 'light';
  defaultSaveFormat: DefaultDrawingFormat;
  activeCommand: string | null;
  sourceFile: CapturedSourceFile | null;
  /** The most recent file that failed to open (no tab holds it); offered as its own opt-in attachment. */
  failedOpenFile?: CapturedSourceFile | null;
  /** Called after a report that included the failed file was sent, so it is not offered again. */
  onFailedOpenReported?: () => void;
  /** UI language for the attachments section (EN/DA). */
  uiLang?: AppLanguage;
  onCaptureCanvasPng: () => string | null;
  onDownloadBlob: (blob: Blob, filename: string) => void;
  onLog: (lines: string[]) => void;
  onClose: () => void;
  /** Set when opened from a tool's own Feedback button: shown in the dialog, the report title and diagnostics. */
  context?: FeedbackToolContext | null;
  /** In-tool only: the file the tool works on when it is not the drawing open in Desk2D (file name only). */
  toolWorkingFileName?: string | null;
  /** File name shown on the active drawing tab (e.g. "Studio_FloorPlan.dwg"), so the form can say the .f2d is a copy. */
  tabFileName?: string | null;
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
  updateReport = false,
  doc,
  selectedCount,
  undoDepth,
  redoDepth,
  theme,
  defaultSaveFormat,
  activeCommand,
  sourceFile,
  failedOpenFile = null,
  onFailedOpenReported,
  uiLang = 'en',
  onCaptureCanvasPng,
  onDownloadBlob,
  onLog,
  onClose,
  context = null,
  toolWorkingFileName = null,
  tabFileName = null,
}) => {
  const { tr: __tr } = useUiI18n();
  const toolName = context && __tr(context.toolLabel);
  const [kind, setKind] = useState<FeedbackKind>(initialMode);
  const [category, setCategory] = useState<FeedbackCategory>(() => updateReport ? 'other' : defaultCategoryForKind(initialMode));
  const [description, setDescription] = useState(initialDescription);
  const [contactEmail, setContactEmail] = useState('');

  // Privacy-first defaults: technical metadata ON for bugs; drawing, original file & screenshot are 1-click opt-in
  const [includeDiagnostics, setIncludeDiagnostics] = useState<boolean>(initialMode === 'bug' && !updateReport);
  const [includeCurrentDrawing, setIncludeCurrentDrawing] = useState<boolean>(false);
  const [includeOriginalFile, setIncludeOriginalFile] = useState<boolean>(false);
  const [includeFailedOpen, setIncludeFailedOpen] = useState<boolean>(false);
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
  // One-line client ID (version, build, channel, Preview, Service Worker state); no personal data.
  const [swStatus, setSwStatus] = useState<SwBuildStatus>(() => getLastSwBuildStatus());
  const [clientCopy, setClientCopy] = useState<'idle' | 'copied' | 'failed'>('idle');
  // 'checking' until the Service Worker and the Portable launcher have answered (a few milliseconds locally).
  const [clientProbe, setClientProbe] = useState<'checking' | 'ready'>('checking');
  const [launcherSeen, setLauncherSeen] = useState(false);
  const clientCopyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clientLineRef = useRef<HTMLElement>(null);

  // Discard guard: Esc, a backdrop click or ✕ ask "Discard your feedback?" before throwing away typed input.
  // "Cancel" is the labelled, deliberate discard action and closes straight away (see feedbackDismissGuard.ts).
  // While a report is being sent nothing would be lost, and closing would hide the result: those gestures wait.
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const keepEditingRef = useRef<HTMLButtonElement>(null);
  const headerRef = useRef<HTMLDivElement>(null);
  const successBackRef = useRef<HTMLButtonElement>(null);
  const focusBeforeConfirmRef = useRef<HTMLElement | null>(null);
  // "Add your email?" (feedbackEmailQuestion.ts): Send with an empty contact field asks first, on the same layer as the
  // discard question. Esc or a backdrop click go back to the form, "Add email" puts the cursor in the email field and
  // "Send without email" sends anonymously as before. Nothing typed or attached is touched.
  const [askEmail, setAskEmail] = useState(false);
  const addEmailRef = useRef<HTMLButtonElement>(null);
  const emailInputRef = useRef<HTMLInputElement>(null);
  const submitRef = useRef<HTMLButtonElement>(null);
  const descriptionRef = useRef<HTMLTextAreaElement>(null);
  // The field a stopped send asks the user to fix (empty description, or an email the server rejected).
  const [invalidField, setInvalidField] = useState<'description' | 'email' | null>(null);
  const hasTypedInput =
    !submittedResult &&
    (description.trim() !== initialDescription.trim() || contactEmail.trim() !== '' || extraFiles.length > 0);
  const dismissStateRef = useRef({ hasTypedInput, confirmDiscard, submitting, askEmail });
  useEffect(() => {
    dismissStateRef.current = { hasTypedInput, confirmDiscard, submitting, askEmail };
  });
  // After a question closes: back to `preferred`; if that control is gone or disabled, fall back to the description
  // box or the first usable control (never a question's own buttons) so focus never drops to <body> behind the modal.
  // Where focus goes once a question has closed. It is applied after React has committed the close, because until then
  // the form is still inert and cannot take focus (User Test R4: "Add email" left focus on the card).
  const pendingFocusRef = useRef<{ preferred: HTMLElement | null } | null>(null);
  const applyPendingFocus = useCallback(() => {
    const pending = pendingFocusRef.current;
    // A question was opened again meanwhile (fast repeated Esc): its own effect owns focus now.
    if (!pending || dismissStateRef.current.confirmDiscard || dismissStateRef.current.askEmail) return;
    const card = headerRef.current?.closest<HTMLElement>('.modal-card') ?? null;
    const usable = (el: Element | null | undefined): el is HTMLElement =>
      el instanceof HTMLElement &&
      document.contains(el) &&
      !(el as HTMLButtonElement).disabled &&
      el.offsetParent !== null &&
      !el.closest('[inert], .feedback-discard-layer');
    const fallback = card
      ? [card.querySelector('textarea'), ...card.querySelectorAll<HTMLElement>('button, [href], input, select, textarea')].find(usable)
      : undefined;
    const target = usable(pending.preferred) ? pending.preferred : fallback;
    if (!target) return; // still inert: the next commit or the frame after tries again
    pendingFocusRef.current = null;
    target.focus();
  }, []);
  const returnFocusToForm = useCallback(
    (preferred: HTMLElement | null) => {
      pendingFocusRef.current = { preferred };
      // Normally the layout effect below applies it right after the commit; the frame is a backstop.
      window.requestAnimationFrame(applyPendingFocus);
    },
    [applyPendingFocus],
  );
  useLayoutEffect(() => {
    if (!askEmail && !confirmDiscard) applyPendingFocus();
  }, [askEmail, confirmDiscard, applyPendingFocus]);
  // A question's focused button is about to unmount and the form is inert until the next render: hold focus on the
  // dialog card meanwhile, so it is never on <body> behind the modal, not even for one frame (User Test R3).
  const holdFocusOnCard = useCallback(() => {
    headerRef.current?.closest<HTMLElement>('.modal-card')?.focus({ preventScroll: true });
  }, []);
  const keepEditing = useCallback(() => {
    holdFocusOnCard();
    dismissStateRef.current = { ...dismissStateRef.current, confirmDiscard: false };
    setConfirmDiscard(false);
    const back = focusBeforeConfirmRef.current;
    focusBeforeConfirmRef.current = null;
    returnFocusToForm(back);
  }, [returnFocusToForm, holdFocusOnCard]);
  const closeEmailQuestion = useCallback(
    (focus: 'back' | 'email') => {
      holdFocusOnCard();
      dismissStateRef.current = { ...dismissStateRef.current, askEmail: false };
      setAskEmail(false);
      const back = focusBeforeConfirmRef.current;
      focusBeforeConfirmRef.current = null;
      returnFocusToForm(focus === 'email' ? emailInputRef.current : back);
    },
    [returnFocusToForm, holdFocusOnCard],
  );
  const guardDismiss = useCallback((): boolean => {
    const st = dismissStateRef.current;
    if (st.askEmail) {
      closeEmailQuestion('back'); // Esc / backdrop on "Add your email?" go back to the form
      return true;
    }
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
  }, [keepEditing, closeEmailQuestion]);
  useEffect(() => registerFeedbackDismissGuard(guardDismiss), [guardDismiss]);
  const showDiscardConfirm = confirmDiscard && !submittedResult;
  const showEmailQuestion = askEmail && !submittedResult;
  const questionOpen = showDiscardConfirm || showEmailQuestion;
  useEffect(() => {
    if (showDiscardConfirm) keepEditingRef.current?.focus();
  }, [showDiscardConfirm]);
  useEffect(() => {
    if (showEmailQuestion) addEmailRef.current?.focus();
  }, [showEmailQuestion]);
  // Report sent: drop any question and move focus to "Back to …" (the focused Send button has just unmounted).
  // Focus moves right after the commit that shows it, so it never rests on the card or the page meanwhile (User Test
  // R4); the frame is a backstop for a host that moves focus later.
  useLayoutEffect(() => {
    if (!submittedResult) return;
    pendingFocusRef.current = null;
    setConfirmDiscard(false);
    setAskEmail(false);
    successBackRef.current?.focus();
    const raf = window.requestAnimationFrame(() => {
      if (document.activeElement !== successBackRef.current) successBackRef.current?.focus();
    });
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

  const showTransientPasteNotice = useCallback((msg: string, durationMs = 4000) => {
    setPasteNotice(msg);
    if (pasteNoticeTimerRef.current) clearTimeout(pasteNoticeTimerRef.current);
    pasteNoticeTimerRef.current = setTimeout(() => {
      if (mountedRef.current) setPasteNotice(null);
      pasteNoticeTimerRef.current = null;
    }, durationMs);
  }, []);

  // Local questions only: a message to this page's own Service Worker and, on a loopback page, the launcher's
  // same-origin status endpoint. Nothing leaves the device.
  const refreshClientProbes = useCallback(async () => {
    const [sw, launcher] = await Promise.all([probeSwBuildStatus(), probePortableLauncher()]);
    if (mountedRef.current) {
      setSwStatus(sw);
      setLauncherSeen(launcher);
      setClientProbe('ready');
    }
    return sw;
  }, []);

  useEffect(() => {
    void refreshClientProbes();
    return () => {
      if (clientCopyTimerRef.current) clearTimeout(clientCopyTimerRef.current);
    };
  }, [refreshClientProbes]);

  // A newer build can arrive while the dialog is open: ask again when one has been installed or takes control.
  useEffect(() => {
    const container = typeof navigator !== 'undefined' ? navigator.serviceWorker : undefined;
    if (!container?.addEventListener) return undefined;
    let disposed = false;
    let registration: ServiceWorkerRegistration | undefined;
    const reprobe = () => {
      if (!disposed) void refreshClientProbes();
    };
    const onWorkerState = (event: Event) => {
      const state = (event.target as ServiceWorker | null)?.state;
      if (state === 'installed' || state === 'activated') reprobe();
    };
    const onUpdateFound = () => registration?.installing?.addEventListener('statechange', onWorkerState);
    container.addEventListener('controllerchange', reprobe);
    void container
      .getRegistration?.()
      .then((reg) => {
        if (disposed || !reg) return;
        registration = reg;
        reg.addEventListener('updatefound', onUpdateFound);
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
      container.removeEventListener('controllerchange', reprobe);
      registration?.removeEventListener('updatefound', onUpdateFound);
    };
  }, [refreshClientProbes]);

  // Preview cannot change while this modal is open, so it is read once.
  const showPreviewFeatures = useMemo(() => readShowPreviewFeatures(), []);
  const clientInfo = useMemo(
    () => toClientIdentityDiagnostics(collectClientIdentity({ showPreviewFeatures, sw: swStatus })),
    // launcherSeen is read inside collectClientIdentity (it can turn the channel into Portable).
    [showPreviewFeatures, swStatus, launcherSeen],
  );
  const clientStale = isStaleSwStatus(clientInfo.sw);

  const handleCopyClientLine = async () => {
    // Copy what is true now: ask the Service Worker again (a newer build may have arrived meanwhile).
    const sw = await refreshClientProbes();
    const text = toClientIdentityDiagnostics(collectClientIdentity({ showPreviewFeatures, sw })).line;
    let ok = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        ok = true;
      }
    } catch {
      ok = false;
    }
    if (!ok) {
      // Fallback for browsers without the async clipboard (e.g. plain-http intranet hosts).
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        ok = document.execCommand('copy');
        ta.remove();
      } catch {
        ok = false;
      }
    }
    if (!mountedRef.current) return;
    if (!ok && clientLineRef.current) {
      // Leave the line selected so Ctrl+C works at once.
      const range = document.createRange();
      range.selectNodeContents(clientLineRef.current);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
    }
    setClientCopy(ok ? 'copied' : 'failed');
    if (clientCopyTimerRef.current) clearTimeout(clientCopyTimerRef.current);
    clientCopyTimerRef.current = setTimeout(() => {
      if (mountedRef.current) setClientCopy('idle');
      clientCopyTimerRef.current = null;
    }, ok ? 2500 : 6000);
  };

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
        // Format/size only (no bytes): the failed-open file in the global dialog, the tab's original from a tool.
        sourceFile: feedbackDiagnosticsSourceFile({ fromTool: Boolean(context), sourceFile, failedOpenFile }),
        uiContext: context,
        client: clientInfo,
      }),
    [doc, selectedCount, undoDepth, redoDepth, theme, defaultSaveFormat, activeCommand, sourceFile, failedOpenFile, context, clientInfo],
  );

  const drawingView = useMemo(
    () =>
      describeFeedbackDrawingAttachments({ docName: doc.name, entityCount: doc.entities.length, sourceFile, tabFileName, lang: uiLang }),
    [doc.name, doc.entities.length, sourceFile, tabFileName, uiLang],
  );
  const failedOpenView = useMemo(() => describeFeedbackFailedOpen(failedOpenFile, uiLang), [failedOpenFile, uiLang]);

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
    if (includeFailedOpen && failedOpenFile?.bytes) total += failedOpenFile.bytes.length;
    if (includeScreenshot && screenshotBytes) total += screenshotBytes.length;
    for (const f of extraFiles) total += f.bytes.length;
    return total;
  }, [diagnostics, doc.entities.length, extraFiles, failedOpenFile, includeCurrentDrawing, includeDiagnostics, includeFailedOpen, includeOriginalFile, includeScreenshot, screenshotBytes, sourceFile]);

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
      failedOpenFile: includeFailedOpen ? failedOpenFile : null,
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
      let sameAsOpenName: string | null = null;
      let sameAsFailedName: string | null = null;
      const tr = (key: string, vars: Record<string, string | number>) => formatUi(tUi(key, uiLang), vars);
      const limit = formatBytes(MAX_FEEDBACK_UPLOAD_BYTES);

      for (const file of list) {
        // The open drawing (or the file that failed to open) is already offered above — never attach it twice.
        // Name + size is only a pre-filter; the bytes must match exactly (another file can share both).
        let preRead: Uint8Array | null = null;
        if (mightBeCapturedSourceFile(file, sourceFile) || mightBeCapturedSourceFile(file, failedOpenFile)) {
          preRead = new Uint8Array(await file.arrayBuffer());
          if (!mountedRef.current) return;
          if (sameCapturedBytes(preRead, sourceFile)) {
            sameAsOpenName ??= file.name;
            continue;
          }
          if (sameCapturedBytes(preRead, failedOpenFile)) {
            sameAsFailedName ??= file.name;
            continue;
          }
        }
        if (currentCount + added.length >= MAX_FEEDBACK_EXTRA_FILES) {
          firstErr ??= tr('feedback.extra.errMax', { max: MAX_FEEDBACK_EXTRA_FILES });
          break;
        }
        if (file.size <= 0) {
          firstErr ??= tr('feedback.extra.errEmpty', { name: file.name });
          continue;
        }
        if (file.size > MAX_FEEDBACK_UPLOAD_BYTES) {
          firstErr ??= tr('feedback.extra.errTooLarge', { name: file.name, limit });
          continue;
        }
        if (currentBytes + file.size > MAX_FEEDBACK_UPLOAD_BYTES) {
          firstErr ??= tr('feedback.extra.errTotal', { limit });
          continue;
        }
        const bytes = preRead ?? new Uint8Array(await file.arrayBuffer());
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

      // Tick every option the picked files matched (both can match in one selection). The notice names the option
      // exactly as it is labelled above, and stays up longer than a paste confirmation because it changes what is sent.
      if (sameAsOpenName) setIncludeOriginalFile(true);
      if (sameAsFailedName) setIncludeFailedOpen(true);
      if (sameAsOpenName && sameAsFailedName) {
        showTransientPasteNotice(
          tr('feedback.extra.alreadyOfferedBoth', {
            name: sameAsOpenName,
            label: drawingView.originalLabel ?? '',
            name2: sameAsFailedName,
            label2: failedOpenView?.label ?? '',
          }),
          10000,
        );
      } else if (sameAsOpenName || sameAsFailedName) {
        showTransientPasteNotice(
          tr('feedback.extra.alreadyOffered', {
            name: (sameAsOpenName ?? sameAsFailedName) as string,
            label: (sameAsOpenName ? drawingView.originalLabel : failedOpenView?.label) ?? '',
          }),
          10000,
        );
      }

      if (added.length > 0) {
        const prev = extraFilesRef.current;
        const next = [...prev];
        const accepted: AttachedExtraFile[] = [];
        let totalBytes = prev.reduce((sum, f) => sum + f.bytes.length, 0);
        for (const item of added) {
          if (next.length >= MAX_FEEDBACK_EXTRA_FILES) {
            firstErr ??= tr('feedback.extra.errMax', { max: MAX_FEEDBACK_EXTRA_FILES });
            revokeImagePreviewUrl(item.previewUrl);
            continue;
          }
          if (totalBytes + item.bytes.length > MAX_FEEDBACK_UPLOAD_BYTES) {
            firstErr ??= tr('feedback.extra.errTotal', { limit });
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
              ? tr('feedback.extra.pastedOne', { name: accepted[0].name })
              : tr('feedback.extra.pastedMany', { count: accepted.length }),
          );
        }
      }
      if (firstErr) setErrorMsg(firstErr);
    },
    [createImagePreviewUrl, revokeImagePreviewUrl, showTransientPasteNotice, sourceFile, failedOpenFile, uiLang, drawingView, failedOpenView],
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

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void submitReport(false);
  };

  /** `withoutEmail`: the user chose "Send without email" in the question, so it is not asked again. */
  const submitReport = async (withoutEmail: boolean) => {
    setErrorMsg(null);
    setFallbackState(null);
    setInvalidField(null);

    if (!description.trim()) {
      setErrorMsg(tUi(kind === 'bug' ? 'feedback.error.bugEmpty' : 'feedback.error.featureEmpty', uiLang));
      setInvalidField('description');
      focusAfterSendStopped(descriptionRef.current);
      return;
    }

    const { meta, bundle } = buildBundle();
    if (bundle.exceedsUploadLimit) {
      setErrorMsg(
        `Bundle is ${formatBytes(bundle.zipBytes.length)} (max ${formatBytes(MAX_FEEDBACK_UPLOAD_BYTES)} for direct upload). Uncheck a large file or click "Download ZIP".`,
      );
      return;
    }

    // An empty contact field asks "Add your email?" first. A typed but invalid address is not empty: it is sent, and
    // the server's answer is shown as before.
    if (!withoutEmail && needsContactEmailQuestion(contactEmail)) {
      focusBeforeConfirmRef.current = document.activeElement as HTMLElement | null;
      dismissStateRef.current = { ...dismissStateRef.current, askEmail: true };
      setAskEmail(true);
      return;
    }

    // Send is disabled while sending and a question's button is about to go away: keep focus on the dialog card meanwhile
    // so it never drops behind the dialog. Afterwards it moves to "Back to …", or to what needs fixing.
    const card = headerRef.current?.closest<HTMLElement>('.modal-card') ?? null;
    const active = document.activeElement;
    if (card && (!active || active === document.body || active === submitRef.current || !card.contains(active) || active.closest('.feedback-discard-layer'))) {
      card.focus();
    }
    let fixTarget: HTMLElement | null = null;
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
        // The failed file has been delivered with this report — stop offering it.
        if (includeFailedOpen && failedOpenFile?.bytes && !res.partial && !res.fallbackRequired) {
          onFailedOpenReported?.();
        }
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
        // The server rejected the contact email (as before): say so in the app language and put the cursor in that
        // field so it can be corrected.
        if (res.status === 400 && meta.contactEmail && /email/i.test(res.error || '')) {
          setErrorMsg(tUi('resultFeedback.emailInvalid', uiLang));
          setInvalidField('email');
          fixTarget = emailInputRef.current;
        } else {
          setErrorMsg(res.error || 'Could not submit report.');
        }
      }
    } finally {
      setSubmitting(false);
      if (mountedRef.current) focusAfterSendStopped(fixTarget);
    }
  };

  /** After a send stopped: focus `target` (the field to fix), or Send if focus would otherwise be lost. */
  const focusAfterSendStopped = (target: HTMLElement | null) => {
    window.requestAnimationFrame(() => {
      if (!mountedRef.current) return;
      const card = headerRef.current?.closest<HTMLElement>('.modal-card') ?? null;
      const active = document.activeElement;
      const lost = !active || active === document.body || active === card || !card?.contains(active);
      const el = target ?? (lost ? submitRef.current : null);
      if (el && !(el as HTMLButtonElement).disabled && document.contains(el)) el.focus();
    });
  };

  const sendWithoutEmail = () => {
    dismissStateRef.current = { ...dismissStateRef.current, askEmail: false };
    setAskEmail(false);
    focusBeforeConfirmRef.current = null;
    void submitReport(true);
  };

  const recentErrCount = diagnostics.recentErrors.length;
  const t = (key: string) => tUi(key, uiLang);

  return (
    <>
      <div className="modal-header" ref={headerRef} inert={questionOpen || undefined}>
        <h3 id="feedback-dialog-title">{context
          ? formatUi(tUi('feedback.title.tool', uiLang), { tool: toolName || context.toolLabel })
          : __tr('Send Bug Report or Feature Request (FEEDBACK)')}</h3>
        <button type="button" onClick={requestDismiss} aria-label={__tr("Close")}>✕</button>
      </div>

      {submittedResult ? (
        <>
          <div className="modal-body feedback-body">
            <div className="feedback-success-card" data-testid="feedback-success">
              <div className="feedback-success-title">{__tr("Thank you — report received")}</div>
              {submittedResult.id && (
                <div className="feedback-ref-id">
                  {__tr("Reference ID:")} <code>{submittedResult.id}</code>
                </div>
              )}
              <p className="prop-hint" style={{ marginTop: 8 }} data-testid="feedback-success-summary">
                {formatUi(t(`feedback.sent.${kind}.${submittedResult.fileCount === 1 ? 'one' : 'other'}`), { count: submittedResult.fileCount })}
              </p>
            </div>
            {fallbackState && (
              <div className="feedback-fallback-card" data-testid="feedback-fallback">
                <div className="feedback-fallback-title">{__tr("Attachments not archived — local ZIP ready")}</div>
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
                    {__tr("Download")} {fallbackState.fileName} ({formatBytes(fallbackState.zipBytes.length)})
                  </button>
                </div>
              </div>
            )}
          </div>
          <div className="modal-footer">
            <button ref={successBackRef} type="button" className="btn-primary" data-testid="feedback-success-back" onClick={onClose}>
              {context ? formatUi(tUi('feedback.back.tool', uiLang), { tool: toolName || context.toolLabel }) : tUi('feedback.back.drawing', uiLang)}
            </button>
          </div>
        </>
      ) : (
        <form onSubmit={handleSubmit} inert={questionOpen || undefined}>
          <div className="modal-body feedback-body">
            {context && (
              <p className="feedback-context-note" data-testid="feedback-context">
                {__tr("About:")} <strong>{toolName}</strong>{' '}
                {formatUi(tUi('feedback.context.note', uiLang), { report: context.toolLabel })}
              </p>
            )}
            {/* Mode Switcher */}
            <div className="feedback-mode-row" role="tablist" aria-label={__tr("Report type")}>
              <button
                type="button"
                role="tab"
                aria-selected={kind === 'bug'}
                data-testid="feedback-mode-bug"
                className={`feedback-mode-btn ${kind === 'bug' ? 'active bug' : ''}`}
                onClick={() => handleSelectKind('bug')}
              >
                {__tr("Bug Report")}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={kind === 'feature'}
                data-testid="feedback-mode-feature"
                className={`feedback-mode-btn ${kind === 'feature' ? 'active feature' : ''}`}
                onClick={() => handleSelectKind('feature')}
              >
                {__tr("Feature Request")}
              </button>
            </div>

            {/* 1-Click Category Chips */}
            <div className="feedback-section">
              <span className="feedback-label">{__tr("Area (1 click)")}</span>
              <div className="feedback-chips">
                {categories.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    className={`feedback-chip ${category === c.id ? 'active' : ''}`}
                    onClick={() => setCategory(c.id)}
                  >
                    {__tr(c.label)}
                  </button>
                ))}
              </div>
            </div>

            {/* Minimal Description Box */}
            <label className="feedback-section">
              <span className="feedback-label">
                {kind === 'bug' ? __tr('What happened? (1–2 sentences is plenty)') : __tr('What would you like Desk2D to do?')}
              </span>
              <textarea
                data-testid="feedback-description"
                ref={descriptionRef}
                rows={4}
                autoFocus
                value={description}
                aria-invalid={invalidField === 'description' || undefined}
                aria-describedby={invalidField === 'description' ? 'feedback-error' : undefined}
                onChange={(e) => {
                  setDescription(e.target.value);
                  if (invalidField === 'description') setInvalidField(null);
                }}
                placeholder={
                  kind === 'bug'
                    ? __tr('Example: Opened a 2024 DWG floor plan and the hatch fills disappeared after ZOOM extents.')
                    : __tr('Example: Add batch export of all layouts to separate DXF files in one click.')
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
                <span className="feedback-label">{t('feedback.attach.heading')}</span>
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
                  <strong>{t('feedback.diag.title')}</strong> (
                  {formatUi(t('feedback.diag.detail'), {
                    version: diagnostics.app.version,
                    commands: formatUi(
                      t(diagnostics.recentCommands.length === 1 ? 'feedback.diag.command' : 'feedback.diag.commands'),
                      { count: diagnostics.recentCommands.length },
                    ),
                  })}
                  {recentErrCount > 0
                    ? `, ${formatUi(t(recentErrCount === 1 ? 'feedback.diag.error' : 'feedback.diag.errors'), { count: recentErrCount })}`
                    : ''}
                  ) — <em>{t('feedback.diag.noGeometry')}</em>
                </span>
              </label>

              <div className="feedback-client-row" data-testid="feedback-client-id" data-state={clientProbe}>
                <span className="feedback-client-label" id="feedback-client-label">{t('feedback.client.label')}</span>
                <code
                  ref={clientLineRef}
                  className="feedback-client-line"
                  data-testid="feedback-client-line"
                  aria-labelledby="feedback-client-label"
                  aria-describedby="feedback-client-hint"
                >
                  {clientInfo.line}
                </code>
                <button
                  type="button"
                  className="feedback-client-copy"
                  data-testid="feedback-client-copy"
                  aria-label={t('feedback.client.copyAria')}
                  onClick={() => void handleCopyClientLine()}
                >
                  {clientCopy === 'copied' ? `✓ ${t('feedback.client.copied')}` : t('feedback.client.copy')}
                </button>
                <span className="feedback-client-hint" id="feedback-client-hint">{t('feedback.client.hint')}</span>
                <span
                  className={`feedback-client-status${clientCopy === 'copied' ? ' feedback-client-status--sr' : ''}`}
                  role="status"
                  aria-live="polite"
                  data-testid="feedback-client-copy-status"
                >
                  {clientCopy === 'copied' ? t('feedback.client.copied') : clientCopy === 'failed' ? t('feedback.client.copyFailed') : ''}
                </span>
              </div>
              {clientStale && (
                <p className="feedback-client-stale" role="status" data-testid="feedback-client-stale">
                  <span className="feedback-client-stale__icon" aria-hidden="true">!</span>
                  {t('feedback.client.stale')}
                </p>
              )}

              {/* A file that failed to open has no tab, so it is offered on its own (not as a "version" of this drawing). */}
              {failedOpenFile && failedOpenView && (
                <label className="feedback-check-row feedback-failed-open-row">
                  <input
                    type="checkbox"
                    data-testid="feedback-opt-failed-open"
                    disabled={!failedOpenView.available}
                    checked={includeFailedOpen && failedOpenView.available}
                    onChange={(e) => setIncludeFailedOpen(e.target.checked)}
                    aria-describedby="feedback-failed-open-hint"
                  />
                  <span>
                    <strong>{failedOpenView.label}</strong>{' '}
                    <span className="feedback-file-meta">
                      (<code>{failedOpenView.fileName}</code> · {formatBytes(failedOpenFile.size)})
                    </span>
                    <span
                      id="feedback-failed-open-hint"
                      className={`feedback-drawing-hint${failedOpenView.available ? ' is-recommended' : ''}`}
                      data-testid="feedback-failed-open-hint"
                    >
                      {failedOpenView.hint}
                    </span>
                  </span>
                </label>
              )}

              {/* One drawing, up to two versions: what Desk2D shows now (.f2d) and the untouched original file. */}
              <fieldset
                className="feedback-drawing-group"
                data-testid="feedback-drawing-group"
                data-mode={drawingView.mode}
              >
                <legend className="feedback-label">{drawingView.heading}</legend>
                {context && toolWorkingFileName && (
                  <p className="feedback-drawing-intro" data-testid="feedback-tool-file-note">
                    {formatUi(tUi('feedback.toolFile.note', uiLang), { tool: toolName ?? context.toolLabel, file: toolWorkingFileName })}
                  </p>
                )}
                {drawingView.intro && (
                  <p className="feedback-drawing-intro" data-testid="feedback-drawing-intro">
                    {drawingView.intro}
                  </p>
                )}

                <label className="feedback-check-row">
                  <input
                    type="checkbox"
                    data-testid="feedback-opt-drawing"
                    checked={includeCurrentDrawing}
                    onChange={(e) => setIncludeCurrentDrawing(e.target.checked)}
                  />
                  <span>
                    <strong>{drawingView.currentLabel}</strong>{' '}
                    <span className="feedback-file-meta">
                      (<code>{drawingView.currentFileName}</code> · {drawingView.currentDetail})
                    </span>
                    {drawingView.mode === 'single' && (
                      <>
                        {' '}— <em>{t('feedback.attach.optional')}</em>
                      </>
                    )}
                    {drawingView.currentNote && (
                      <span className="feedback-drawing-hint" data-testid="feedback-drawing-copy-note">
                        {drawingView.currentNote}
                      </span>
                    )}
                  </span>
                </label>

                {sourceFile && drawingView.originalLabel && (
                  <label className="feedback-check-row">
                    <input
                      type="checkbox"
                      data-testid="feedback-opt-original"
                      disabled={!drawingView.originalAvailable}
                      checked={includeOriginalFile && drawingView.originalAvailable}
                      onChange={(e) => setIncludeOriginalFile(e.target.checked)}
                      aria-describedby="feedback-original-hint"
                    />
                    <span>
                      <strong>{drawingView.originalLabel}</strong>{' '}
                      <span className="feedback-file-meta">
                        (<code>{sourceFile.name}</code> · {formatBytes(sourceFile.size)})
                      </span>
                      {drawingView.originalHint && (
                        <span
                          id="feedback-original-hint"
                          className={`feedback-drawing-hint${drawingView.originalAvailable ? ' is-recommended' : ''}`}
                          data-testid="feedback-original-hint"
                        >
                          {drawingView.originalHint}
                        </span>
                      )}
                    </span>
                  </label>
                )}
              </fieldset>

              <label className="feedback-check-row">
                <input
                  type="checkbox"
                  data-testid="feedback-opt-screenshot"
                  checked={includeScreenshot}
                  onChange={(e) => setIncludeScreenshot(e.target.checked)}
                />
                <span>
                  <strong>{t('feedback.shot.title')}</strong> ({t('feedback.shot.detail')}) — <em>{t('feedback.attach.optional')}</em>
                </span>
              </label>

              {includeScreenshot && screenshotDataUrl && (
                <div className="feedback-shot-preview">
                  <img src={screenshotDataUrl} alt={t('feedback.shot.previewAlt')} />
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
                    title={t('feedback.extra.attachOtherTitle')}
                    aria-describedby="feedback-extra-not-open"
                  >
                    {t('feedback.extra.attachOther')}
                  </button>
                  <button
                    type="button"
                    className="mini-btn"
                    data-testid="feedback-paste-screenshot"
                    onClick={() => void handlePasteButtonClick()}
                    title={t('feedback.extra.pasteTitle')}
                  >
                    {t('feedback.extra.paste')}
                  </button>
                </div>
                <div className="feedback-paste-hint" id="feedback-extra-not-open" data-testid="feedback-extra-not-open">
                  {drawingView.extraHint}
                </div>
                <div className="feedback-paste-hint">
                  {t('feedback.extra.tipBefore')} <kbd>Ctrl+V</kbd>{' '}
                  {formatUi(t('feedback.extra.tipAfter'), { max: MAX_FEEDBACK_EXTRA_FILES })}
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
                            alt={formatUi(t('feedback.extra.previewAlt'), { name: f.name })}
                          />
                        )}
                        <span className="feedback-file-label">
                          {f.name} ({formatBytes(f.bytes.length)})
                        </span>
                        <button
                          type="button"
                          aria-label={formatUi(t('feedback.extra.removeAria'), { name: f.name })}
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
                  <summary>{t('feedback.diag.inspect')}</summary>
                  <pre>{JSON.stringify(diagnostics, null, 2)}</pre>
                </details>
              )}
            </div>

            {/* Optional Contact */}
            <label className="feedback-section">
              <span className="feedback-label">{__tr("Email (optional — only if you want a follow-up)")}</span>
              <input
                type="text"
                inputMode="email"
                ref={emailInputRef}
                value={contactEmail}
                onChange={(e) => {
                  setContactEmail(e.target.value);
                  if (invalidField === 'email') setInvalidField(null);
                }}
                placeholder={__tr("name@example.com (leave blank to stay anonymous)")}
                aria-invalid={invalidField === 'email' || undefined}
                aria-describedby={invalidField === 'email' ? 'feedback-error' : contactEmail.trim() ? undefined : 'feedback-email-reminder'}
              />
            </label>
            {/* Voluntary reminder while the contact field is empty: text + icon (not colour only), never blocks Send. */}
            {!contactEmail.trim() && (
              <p className="email-reminder" id="feedback-email-reminder" data-testid="feedback-email-reminder">
                <span className="email-reminder__icon" aria-hidden="true">!</span>
                {t('feedback.emailReminder')}
              </p>
            )}

            <p className="feedback-privacy-note">{t('feedback.privacyNote')}</p>

            {fallbackState && (
              <div className="feedback-fallback-card" data-testid="feedback-fallback">
                <div className="feedback-fallback-title">{__tr("Direct upload unavailable — 1-click offline package ready")}</div>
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
                    {__tr("Download")} {fallbackState.fileName} ({formatBytes(fallbackState.zipBytes.length)})
                  </button>
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => void handleCopySummary(fallbackState.summaryMarkdown)}
                  >
                    {tUi(copiedSummary ? 'feedback.copySummary.done' : 'feedback.copySummary', uiLang)}
                  </button>
                </div>
                <p className="prop-hint" style={{ marginTop: 6 }}>
                  {__tr("Drop the downloaded ZIP onto")} <strong>desk2d.com/feedback/</strong> {__tr("from any browser, or share it with the maintainer.")}
                </p>
              </div>
            )}
          </div>

          {/* Between the scrolling body and the buttons, so a stopped send is always visible at any window size. */}
          {errorMsg && (
            <div className="feedback-error-banner feedback-error-banner--pinned" id="feedback-error" role="alert" data-testid="feedback-error">
              {errorMsg}
            </div>
          )}
          <div className="modal-footer feedback-footer">
            <button
              type="button"
              className="btn-secondary"
              data-testid="feedback-download-zip"
              onClick={handleDownloadZipOnly}
              title={__tr("Save a local diagnostic ZIP without sending anything over the network")}
            >
              {__tr("Download ZIP only")}
            </button>
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" className="btn-secondary" onClick={onClose}>
                {__tr("Cancel")}
              </button>
              <button
                ref={submitRef}
                type="submit"
                className="btn-primary"
                data-testid="feedback-submit"
                disabled={submitting}
              >
                {submitting ? __tr('Sending…') : kind === 'bug' ? __tr('Send Bug Report') : __tr('Send Feature Request')}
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
            <h4 id="feedback-discard-title">{__tr("Discard your feedback?")}</h4>
            <p id="feedback-discard-desc">{__tr("What you have typed or attached will be lost.")}</p>
            <div className="feedback-discard-actions">
              <button type="button" className="btn-secondary" data-testid="feedback-discard-yes" onClick={onClose}>
                {__tr("Discard")}
              </button>
              <button ref={keepEditingRef} type="button" className="btn-primary" data-testid="feedback-discard-keep" onClick={keepEditing}>
                {__tr("Keep editing")}
              </button>
            </div>
          </div>
        </div>
      )}

      {showEmailQuestion && (
        // Same layer as "Discard your feedback?": a click on the question's text must not pull focus off its buttons.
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
            aria-labelledby="feedback-email-question-title"
            aria-describedby="feedback-email-question-desc"
            data-testid="feedback-email-question"
          >
            <h4 id="feedback-email-question-title">{t(FEEDBACK_NO_EMAIL_KEYS.title)}</h4>
            <p id="feedback-email-question-desc">{t(FEEDBACK_NO_EMAIL_KEYS.text)}</p>
            <div className="feedback-discard-actions">
              <button type="button" className="btn-secondary" data-testid="feedback-email-send-anyway" onClick={sendWithoutEmail}>
                {t(FEEDBACK_NO_EMAIL_KEYS.send)}
              </button>
              <button
                ref={addEmailRef}
                type="button"
                className="btn-primary"
                data-testid="feedback-email-add"
                onClick={() => closeEmailQuestion('email')}
              >
                {t(FEEDBACK_NO_EMAIL_KEYS.add)}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
