import {
  CadDocument,
  CapturedSourceFile,
  DiagnosticSnapshot,
  feedbackCurrentDrawingFileName,
  FeedbackReportMeta,
  formatFeedbackSummaryMarkdown,
  MAX_FEEDBACK_UPLOAD_BYTES,
  sanitizeAttachmentFilename,
} from '@core/index';
import { serializeProject } from './projectIO';
import { createZipArchive } from './zipPackager';

export interface FeedbackBundleExtraFile {
  name: string;
  bytes: Uint8Array;
}

export interface BuildFeedbackBundleOptions {
  meta: FeedbackReportMeta;
  diagnostics: DiagnosticSnapshot | null;
  /** Only populated when the user explicitly opts in to attach their current drawing */
  currentDoc?: CadDocument | null;
  /** Only populated when the user explicitly opts in to attach the original opened file (.dwg/.dxf/etc.) */
  originalSourceFile?: CapturedSourceFile | null;
  /** Only populated when the user explicitly opts in to attach the file that failed to open (no tab holds it) */
  failedOpenFile?: CapturedSourceFile | null;
  /** Only populated when the user explicitly opts in to attach a PNG canvas screenshot */
  screenshotPngBytes?: Uint8Array | null;
  /** Optional extra user-selected files */
  extraFiles?: FeedbackBundleExtraFile[];
}

export interface BuiltFeedbackBundle {
  fileName: string;
  zipBytes: Uint8Array;
  summaryMarkdown: string;
  includedFiles: Array<{ name: string; size: number }>;
  exceedsUploadLimit: boolean;
}

export function dataUrlToPngBytes(dataUrl: string): Uint8Array | null {
  const m = /^data:image\/png;base64,([A-Za-z0-9+/=\s]+)$/i.exec(dataUrl.trim());
  if (!m) return null;
  try {
    const raw = atob(m[1].replace(/\s+/g, ''));
    const out = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

export function buildFeedbackZipBundle(opts: BuildFeedbackBundleOptions): BuiltFeedbackBundle {
  const encoder = new TextEncoder();
  const entries: Array<{ name: string; data: Uint8Array | string }> = [];
  const attachedMeta: FeedbackReportMeta['attachedFiles'] = [];

  if (opts.currentDoc) {
    // Same name the feedback dialog shows next to "your drawing" (bank-f-039).
    const f2dName = feedbackCurrentDrawingFileName(opts.currentDoc.name);
    const f2dBytes = encoder.encode(serializeProject(opts.currentDoc));
    entries.push({ name: f2dName, data: f2dBytes });
    attachedMeta.push({ name: f2dName, size: f2dBytes.length, kind: 'current-drawing' });
  }

  if (opts.originalSourceFile && opts.originalSourceFile.bytes && opts.originalSourceFile.bytes.length > 0) {
    const origName = `original-${sanitizeAttachmentFilename(opts.originalSourceFile.name, 'source.dwg')}`;
    entries.push({ name: origName, data: opts.originalSourceFile.bytes });
    attachedMeta.push({ name: origName, size: opts.originalSourceFile.bytes.length, kind: 'original-file' });
  }

  if (opts.failedOpenFile && opts.failedOpenFile.bytes && opts.failedOpenFile.bytes.length > 0) {
    const failedName = `failed-open-${sanitizeAttachmentFilename(opts.failedOpenFile.name, 'source.dwg')}`;
    entries.push({ name: failedName, data: opts.failedOpenFile.bytes });
    attachedMeta.push({ name: failedName, size: opts.failedOpenFile.bytes.length, kind: 'original-file' });
  }

  if (opts.screenshotPngBytes && opts.screenshotPngBytes.length > 0) {
    entries.push({ name: 'screenshot.png', data: opts.screenshotPngBytes });
    attachedMeta.push({ name: 'screenshot.png', size: opts.screenshotPngBytes.length, kind: 'screenshot' });
  }

  if (opts.extraFiles) {
    for (const extra of opts.extraFiles) {
      if (!extra.bytes || extra.bytes.length === 0) continue;
      const safeName = `extra-${sanitizeAttachmentFilename(extra.name, 'attachment.bin')}`;
      entries.push({ name: safeName, data: extra.bytes });
      attachedMeta.push({ name: safeName, size: extra.bytes.length, kind: 'extra' });
    }
  }

  const finalMeta: FeedbackReportMeta = {
    ...opts.meta,
    attachedFiles: attachedMeta,
  };

  const summaryMarkdown = formatFeedbackSummaryMarkdown(finalMeta, opts.diagnostics);
  const reportJson = JSON.stringify(finalMeta, null, 2);

  const zipEntries: Array<{ name: string; data: Uint8Array | string }> = [
    { name: 'summary.md', data: summaryMarkdown },
    { name: 'report.json', data: reportJson },
  ];

  if (opts.diagnostics) {
    zipEntries.push({ name: 'diagnostics.json', data: JSON.stringify(opts.diagnostics, null, 2) });
  }
  zipEntries.push(...entries);

  const zipBytes = createZipArchive(zipEntries);
  const includedFiles = zipEntries.map((e) => ({
    name: e.name,
    size: typeof e.data === 'string' ? encoder.encode(e.data).length : e.data.length,
  }));

  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const fileName = `Desk2D-${opts.meta.kind}-${stamp}.zip`;

  return {
    fileName,
    zipBytes,
    summaryMarkdown,
    includedFiles,
    exceedsUploadLimit: zipBytes.length > MAX_FEEDBACK_UPLOAD_BYTES,
  };
}
