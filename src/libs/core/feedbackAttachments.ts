import type { CapturedSourceFile } from './diagnostics';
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
  /** 'two-versions' when an original source file was captured, else 'single'. */
  mode: 'single' | 'two-versions';
  heading: string;
  /** Short line under the heading (only for 'two-versions'). */
  intro: string | null;
  currentFileName: string;
  currentLabel: string;
  currentDetail: string;
  originalFileName: string | null;
  /** Upper-case extension of the original file, e.g. "DWG"; null when unknown. */
  originalExt: string | null;
  originalLabel: string | null;
  /** Recommendation shown under the original file option. */
  originalHint: string | null;
  /** True when the original bytes are kept in memory and can be attached. */
  originalAvailable: boolean;
}

export function feedbackFileExtension(name: string): string | null {
  const m = /\.([a-z0-9]{1,8})$/i.exec(name.trim());
  return m ? m[1].toUpperCase() : null;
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
    };
  }

  const ext = feedbackFileExtension(src.name);
  const originalAvailable = Boolean(src.bytes);
  return {
    mode: 'two-versions',
    heading: tUi('feedback.drawing.headingTwo', lang),
    intro: tUi('feedback.drawing.introTwo', lang),
    currentFileName,
    currentLabel: tUi('feedback.drawing.current', lang),
    currentDetail,
    originalFileName: src.name,
    originalExt: ext,
    originalLabel: formatUi(tUi('feedback.drawing.original', lang), { ext: ext ?? tUi('feedback.drawing.fileWord', lang) }),
    originalHint: originalAvailable
      ? tUi('feedback.drawing.originalHint', lang)
      : src.truncatedReason || tUi('feedback.drawing.originalUnavailable', lang),
    originalAvailable,
  };
}

/**
 * True when a file the user is about to add as an "extra file" is the very file
 * that is already open (same name and size as the captured original). Used to
 * steer the user to the "original file" option instead of attaching it twice.
 */
export function isSameAsOpenedSourceFile(
  file: { name: string; size: number },
  sourceFile: CapturedSourceFile | null | undefined,
): boolean {
  if (!sourceFile || !sourceFile.bytes) return false;
  return (
    file.name.trim().toLowerCase() === sourceFile.name.trim().toLowerCase() &&
    file.size === sourceFile.size
  );
}
