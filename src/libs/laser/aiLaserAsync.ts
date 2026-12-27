/**
 * F-031: run `prepareAiForLaser` (with engraving text, `prepareAiForLaserWithText`) off the UI thread.
 *
 * In the browser and the desktop app the job runs in its own CAD worker, reports progress while it runs, and stops
 * at once when `signal` aborts (the worker is terminated). Where there are no workers (Node, tests) it runs
 * directly. The result is the same either way.
 */
import { dispatchWorkerOrFallback, type CadDocument } from '@core/index';
import { uiCatalogsFor, type AppLanguage } from '@core/i18n';
import type { AiLaserProgress } from './aiToLaser';
import { prepareAiForLaserWithText, type AiLaserTextOptions, type AiLaserTextResult } from './aiLaserText';
import { checkCutPaths, type CutPathCheck } from './cutPathCheck';

export interface PrepareAiForLaserAsyncOptions {
  /** Abort to stop the job (rejects with a `WorkerAbortError` whose reason is 'cancelled'). */
  signal?: AbortSignal;
  onProgress?: (p: AiLaserProgress) => void;
}

export async function prepareAiForLaserAsync(
  doc: CadDocument,
  /** With `engraveTextLayers`: the layers whose texts the user chose to engrave (ailaser-gravyrtekst-01). */
  options: AiLaserTextOptions,
  scopeIds: readonly string[] | null,
  lang: AppLanguage,
  opts: PrepareAiForLaserAsyncOptions = {},
): Promise<AiLaserTextResult> {
  const { result } = await dispatchWorkerOrFallback<AiLaserTextResult>(
    { kind: 'aiLaser', doc, options, scopeIds: scopeIds ? [...scopeIds] : null, lang, catalogs: uiCatalogsFor(lang) },
    () => prepareAiForLaserWithText(doc, options, scopeIds ? new Set(scopeIds) : null, lang, opts.onProgress),
    {
      // Large drawings can take a while; the user stops a job with the signal, never a timer.
      timeoutMs: 0,
      signal: opts.signal,
      dedicatedWorker: true,
      onProgress: opts.onProgress ? (p) => opts.onProgress?.(p as AiLaserProgress) : undefined,
    },
  );
  return result;
}

/**
 * The check before export (`checkCutPaths`) off the UI thread, the same way: on a large drawing it can take seconds,
 * and the studio runs it next to every analysis. Where there are no workers it runs directly; the result is the same.
 */
export async function checkCutPathsAsync(
  doc: CadDocument,
  scopeIds: readonly string[] | null,
  opts: Pick<PrepareAiForLaserAsyncOptions, 'signal'> = {},
): Promise<CutPathCheck> {
  const { result } = await dispatchWorkerOrFallback<CutPathCheck>(
    { kind: 'cutPathCheck', doc, scopeIds: scopeIds ? [...scopeIds] : null },
    () => checkCutPaths(doc, scopeIds ? new Set(scopeIds) : null),
    { timeoutMs: 0, signal: opts.signal, dedicatedWorker: true },
  );
  return result;
}
