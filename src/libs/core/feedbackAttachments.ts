import { type CapturedSourceFile, formatBytes, MAX_CAPTURED_SOURCE_BYTES, MAX_FEEDBACK_UPLOAD_BYTES } from './diagnostics';
import { type AppLanguage, formatUi, tUi } from './i18n';

/**
 * View model for the "Your drawing" block in the in-app feedback dialog.
 *
 * The current drawing (.f2d) and the original opened file (e.g. .dwg) are two
 * versions of the SAME drawing. Users found two look-alike checkboxes confusing
 * ("it looks like the same drawing can be attached several times"), so the dialog
 * groups them under one heading and explains the difference in plain words.
 */
export interface FeedbackDrawingAttachmentView {
  /**
   * 'single': no original file; 'two-versions': the tab was opened from the original file;
   * 'split-from': the tab is a part split out of the original file (not the same drawing).
   */
  mode: 'single' | 'two-versions' | 'split-from';
  heading: string;
  /** Short line under the heading (not for 'single'). */
  intro: string | null;
  currentFileName: string;
  currentLabel: string;
  currentDetail: string;
  originalFileName: string | null;
  /** Upper-case extension of the original file, e.g. "DWG"; null when unknown. */
  originalExt: string | null;
  originalLabel: string | null;
  /** Recommendation (or why it is unavailable) shown under the original file option. */
  originalHint: string | null;
  /** True when the original bytes are kept in memory and can be attached. */
  originalAvailable: boolean;
  /** Line under "+ Attach another file": other files only, or how to add an original that was not kept. */
  extraHint: string;
}

export function feedbackFileExtension(name: string): string | null {
  const m = /\.([a-z0-9]{1,8})$/i.exec(name.trim());
  return m ? m[1].toUpperCase() : null;
}

/** Localized reason why a captured file's bytes are not available. */
function unavailableHint(src: CapturedSourceFile, lang: AppLanguage): string {
  const vars = { size: formatBytes(src.size), limit: formatBytes(MAX_FEEDBACK_UPLOAD_BYTES) };
  // Above the upload limit even a manual attach is refused — do not point to it.
  if (src.size > MAX_FEEDBACK_UPLOAD_BYTES) return formatUi(tUi('feedback.drawing.originalTooLargeToSend', lang), vars);
  if (src.unavailableReason === 'too-large') return formatUi(tUi('feedback.drawing.originalTooLarge', lang), vars);
  if (src.unavailableReason === 'memory-budget') return tUi('feedback.drawing.originalReleased', lang);
  // `truncatedReason` is English diagnostics text; keep the UI in the user's language.
  return tUi('feedback.drawing.originalUnavailable', lang);
}

/** Hint under "+ Attach another file", matching what the user can (and cannot) attach above. */
function extraFileHint(src: CapturedSourceFile | null, lang: AppLanguage): string {
  if (!src || src.size > MAX_FEEDBACK_UPLOAD_BYTES) return tUi('feedback.extra.anyFile', lang);
  return tUi(src.bytes ? 'feedback.extra.notOpenDrawing' : 'feedback.extra.addOriginalManually', lang);
}

export function describeFeedbackDrawingAttachments(input: {
  docName: string | null | undefined;
  entityCount: number;
  sourceFile: CapturedSourceFile | null | undefined;
  lang?: AppLanguage;
}): FeedbackDrawingAttachmentView {
  const lang = input.lang ?? 'en';
  const currentFileName = `${(input.docName || '').trim() || 'Drawing1'}.f2d`;
  const entityWord = tUi(input.entityCount === 1 ? 'feedback.drawing.entity' : 'feedback.drawing.entities', lang);
  const currentDetail = `${input.entityCount} ${entityWord}`;
  const src = input.sourceFile ?? null;

  if (!src) {
    return {
      mode: 'single',
      heading: tUi('feedback.drawing.headingSingle', lang),
      intro: null,
      currentFileName,
      currentLabel: tUi('feedback.drawing.currentSingle', lang),
      currentDetail,
      originalFileName: null,
      originalExt: null,
      originalLabel: null,
      originalHint: null,
      originalAvailable: false,
      extraHint: extraFileHint(null, lang),
    };
  }

  const ext = feedbackFileExtension(src.name);
  const extWord = ext ?? tUi('feedback.drawing.fileWord', lang);
  const originalAvailable = Boolean(src.bytes);
  const split = src.relation === 'split-from';
  let originalLabel: string;
  if (split) originalLabel = formatUi(tUi('feedback.drawing.originalSplit', lang), { ext: extWord });
  // An opened .f2d has the same name as the current drawing — say how it differs.
  else if (ext === 'F2D') originalLabel = tUi('feedback.drawing.originalF2d', lang);
  else originalLabel = formatUi(tUi('feedback.drawing.original', lang), { ext: extWord });

  return {
    mode: split ? 'split-from' : 'two-versions',
    heading: tUi(split ? 'feedback.drawing.headingSplit' : 'feedback.drawing.headingTwo', lang),
    intro: tUi(split ? 'feedback.drawing.introSplit' : 'feedback.drawing.introTwo', lang),
    currentFileName,
    currentLabel: tUi(split ? 'feedback.drawing.currentPart' : 'feedback.drawing.current', lang),
    currentDetail,
    originalFileName: src.name,
    originalExt: ext,
    originalLabel,
    originalHint: originalAvailable ? tUi('feedback.drawing.originalHint', lang) : unavailableHint(src, lang),
    originalAvailable,
    extraHint: extraFileHint(src, lang),
  };
}

/** View model for "The file that failed to open" (an import that threw, so no tab holds it). */
export interface FeedbackFailedOpenView {
  fileName: string;
  label: string;
  hint: string;
  available: boolean;
}

export function describeFeedbackFailedOpen(
  failed: CapturedSourceFile | null | undefined,
  lang: AppLanguage = 'en',
): FeedbackFailedOpenView | null {
  if (!failed) return null;
  const available = Boolean(failed.bytes);
  return {
    fileName: failed.name,
    label: tUi('feedback.failedOpen.label', lang),
    hint: available ? tUi('feedback.failedOpen.hint', lang) : unavailableHint(failed, lang),
    available,
  };
}

/**
 * Which file the diagnostics describe (format/size only, never bytes). While a file has just failed to open, the
 * global report is usually about that failure, so it describes that file; otherwise the active tab's original.
 * A report sent from inside a tool (contextual feedback) is about the drawing that tool works on, so it always
 * describes the active tab's original — an earlier failed open stays offered as an opt-in attachment only.
 */
export function feedbackDiagnosticsSourceFile(input: {
  fromTool: boolean;
  sourceFile: CapturedSourceFile | null | undefined;
  failedOpenFile: CapturedSourceFile | null | undefined;
}): CapturedSourceFile | null {
  if (input.fromTool) return input.sourceFile ?? null;
  return input.failedOpenFile ?? input.sourceFile ?? null;
}

/**
 * Cheap pre-check: could this picked file be one of the captured files (same name, case-insensitive, and size)?
 * Name + size alone do NOT prove identity — confirm with {@link sameCapturedBytes} before treating it as a duplicate.
 */
export function mightBeCapturedSourceFile(
  file: { name: string; size: number },
  captured: CapturedSourceFile | null | undefined,
): boolean {
  if (!captured || !captured.bytes) return false;
  return file.name.trim().toLowerCase() === captured.name.trim().toLowerCase() && file.size === captured.size;
}

/** True only when the picked bytes are byte-for-byte identical to the captured file. */
export function sameCapturedBytes(bytes: Uint8Array, captured: CapturedSourceFile | null | undefined): boolean {
  const ref = captured?.bytes;
  if (!ref || ref.length !== bytes.length) return false;
  for (let i = 0; i < ref.length; i++) {
    if (ref[i] !== bytes[i]) return false;
  }
  return true;
}

/** Total memory budget for original files kept per tab (4 × the per-file capture cap). */
export const MAX_CAPTURED_SOURCE_TOTAL_BYTES = 4 * MAX_CAPTURED_SOURCE_BYTES;

/**
 * Keeps the opened-file bytes held by tabs under a total budget. Shared buffers (split parts reuse their
 * parent's bytes) count once. The oldest captures are released first (bytes → null with a reason the
 * feedback dialog explains); the tab at `keepIdx` is never released. Returns the same array when nothing changes.
 */
export function enforceCapturedSourceBudget<T extends { openedSourceFile?: CapturedSourceFile | null }>(
  tabs: T[],
  keepIdx: number,
  maxTotal: number = MAX_CAPTURED_SOURCE_TOTAL_BYTES,
): T[] {
  const keep = tabs[keepIdx]?.openedSourceFile?.bytes ?? null;
  const buffers = new Map<Uint8Array, string>();
  for (const t of tabs) {
    const f = t.openedSourceFile;
    if (f?.bytes && !buffers.has(f.bytes)) buffers.set(f.bytes, f.capturedAt);
  }
  let total = 0;
  for (const b of buffers.keys()) total += b.length;
  if (total <= maxTotal) return tabs;

  const candidates = [...buffers.entries()]
    .filter(([b]) => b !== keep)
    .sort((a, b) => a[1].localeCompare(b[1]));
  const release = new Set<Uint8Array>();
  for (const [b] of candidates) {
    if (total <= maxTotal) break;
    release.add(b);
    total -= b.length;
  }
  if (release.size === 0) return tabs;
  return tabs.map((t) => {
    const f = t.openedSourceFile;
    if (!f?.bytes || !release.has(f.bytes)) return t;
    return {
      ...t,
      openedSourceFile: {
        ...f,
        bytes: null,
        unavailableReason: 'memory-budget' as const,
        truncatedReason: 'Released to keep memory use low (many opened files)',
      },
    };
  });
}
