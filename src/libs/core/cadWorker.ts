/// <reference lib="webworker" />
import { type PdfImportOptions, importPdfToCadDocument } from '../export/pdfImporter';
import { importSvgToCadDocument, type SvgImportOptions } from '../export/svgImporter';
import type { CadDocument } from './types';
import { cutPathCounts } from '../laser/auditCutPaths';
import { compareDrawings } from './analysisOps';
import { runGeometryDoctor, type GeometryDoctorOptions } from './v4ModifyOps';
import { nestParts2D, type NestOptions } from '@cam/index';
import { installUiCatalogs, type AppLanguage, type UiCatalogs } from './i18n';
import type { AiLaserOptions, AiLaserProgress } from '../laser/aiToLaser';
import { prepareAiForLaserWithText } from '../laser/aiLaserText';
import { checkCutPaths } from '../laser/cutPathCheck';

export type CadWorkerRequest =
  | { id: number; kind: 'pdfImport'; data: ArrayBuffer; name: string; options?: PdfImportOptions }
  | { id: number; kind: 'svgImport'; text: string; name: string; options: SvgImportOptions }
  | { id: number; kind: 'auditPaths'; doc: CadDocument; scopeIds: string[] | null }
  | { id: number; kind: 'geomDoctor'; doc: CadDocument; options?: GeometryDoctorOptions }
  | { id: number; kind: 'compare'; docA: CadDocument; docB: CadDocument; tol?: number }
  | { id: number; kind: 'nest'; doc: CadDocument; entityIds: string[]; options: NestOptions }
  | {
      id: number;
      kind: 'aiLaser';
      doc: CadDocument;
      options: AiLaserOptions;
      scopeIds: string[] | null;
      lang: AppLanguage;
      /** UI strings for `lang` (the worker bundle has none of its own). */
      catalogs?: UiCatalogs;
    }
  | { id: number; kind: 'cutPathCheck'; doc: CadDocument; scopeIds: string[] | null };

export type CadWorkerResponse =
  | { id: number; ok: true; result: unknown }
  | { id: number; ok: false; error: string }
  /** Interim progress of a long job (only jobs that report it); the final message is one of the above. */
  | { id: number; progress: unknown };

/** Within one step, at most one progress message per this many ms (a new step is always posted). */
const PROGRESS_INTERVAL_MS = 100;

self.onmessage = async (ev: MessageEvent<CadWorkerRequest>) => {
  const msg = ev.data;
  try {
    let result: unknown;
    if (msg.kind === 'pdfImport') {
      result = await importPdfToCadDocument(msg.data, msg.name, msg.options);
    } else if (msg.kind === 'svgImport') {
      result = importSvgToCadDocument(msg.text, msg.name, msg.options);
    } else if (msg.kind === 'auditPaths') {
      result = cutPathCounts(msg.doc, msg.scopeIds);
    } else if (msg.kind === 'geomDoctor') {
      result = runGeometryDoctor(msg.doc, msg.options);
    } else if (msg.kind === 'compare') {
      result = compareDrawings(msg.docA, msg.docB, msg.tol);
    } else if (msg.kind === 'nest') {
      result = nestParts2D(msg.doc, msg.entityIds, msg.options);
    } else if (msg.kind === 'aiLaser') {
      installUiCatalogs(msg.catalogs);
      let lastPost = -Infinity;
      let lastStep = 0;
      const onProgress = (p: AiLaserProgress): void => {
        const now = performance.now();
        if (p.step === lastStep && now - lastPost < PROGRESS_INTERVAL_MS) return;
        lastPost = now;
        lastStep = p.step;
        self.postMessage({ id: msg.id, progress: p } satisfies CadWorkerResponse);
      };
      result = prepareAiForLaserWithText(msg.doc, msg.options, msg.scopeIds ? new Set(msg.scopeIds) : null, msg.lang, onProgress);
    } else if (msg.kind === 'cutPathCheck') {
      result = checkCutPaths(msg.doc, msg.scopeIds ? new Set(msg.scopeIds) : null);
    } else {
      throw new Error('Unknown CAD worker task kind');
    }
    self.postMessage({ id: msg.id, ok: true, result } satisfies CadWorkerResponse);
  } catch (err) {
    self.postMessage({
      id: msg.id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    } satisfies CadWorkerResponse);
  }
};
