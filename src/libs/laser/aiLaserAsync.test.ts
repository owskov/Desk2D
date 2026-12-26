import { afterEach, describe, expect, it } from 'vitest';
import { WorkerAbortError } from '@core/index';
import { installUiCatalogs, trFmt, uiCatalogsFor, UI_TRANSLATIONS, type UiCatalogs } from '@core/i18n';
import { getAiLaserPreset, type AiLaserProgress } from './aiToLaser';
import { checkCutPathsAsync, prepareAiForLaserAsync } from './aiLaserAsync';
import { checkCutPaths } from './cutPathCheck';
import { prepareAiForLaserWithText } from './aiLaserText';
import { buildStencilFixture, ORDINARY_STENCIL_SPECS } from './stencilFixtures';

type Msg = { data: unknown };

/** JSON without the random entity ids. */
const ID = /^[a-z]+_[0-9a-z]+_[0-9a-z]+$/;
const canon = (v: unknown): string =>
  JSON.stringify(v, (k, x) => (k === 'id' ? undefined : typeof x === 'string' && ID.test(x) ? '<id>' : x));

/** Stand-in for the dedicated CAD worker: records what it was sent and replies the way `cadWorker.ts` does. */
class FakeWorker {
  static all: FakeWorker[] = [];
  static reply: 'progress-then-result' | 'never' = 'progress-then-result';
  onmessage: ((ev: Msg) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  onmessageerror: ((ev: unknown) => void) | null = null;
  sent: Array<Record<string, unknown>> = [];
  terminated = false;
  constructor() {
    FakeWorker.all.push(this);
  }
  postMessage(msg: Record<string, unknown>): void {
    this.sent.push(msg);
    if (FakeWorker.reply === 'never') return;
    const id = msg.id;
    setTimeout(() => {
      this.onmessage?.({ data: { id, progress: { step: 8, steps: 12, fraction: 0.5 } } });
      this.onmessage?.({ data: { id: 999_999, progress: { step: 1, steps: 12, fraction: 0 } } }); // another job: ignored
      this.onmessage?.({ data: { id, ok: true, result: { fromWorker: true } } });
    }, 0);
  }
  terminate(): void {
    this.terminated = true;
  }
}

const g = globalThis as { window?: unknown; Worker?: unknown };
const saved = { window: g.window, Worker: g.Worker };
function useFakeWorker(reply: typeof FakeWorker.reply): void {
  FakeWorker.all = [];
  FakeWorker.reply = reply;
  g.window = {};
  g.Worker = FakeWorker;
}
afterEach(() => {
  if (saved.window === undefined) delete g.window;
  else g.window = saved.window;
  if (saved.Worker === undefined) delete g.Worker;
  else g.Worker = saved.Worker;
});

describe('prepareAiForLaserAsync (F-031: AI → Laser off the UI thread)', () => {
  const fx = buildStencilFixture(ORDINARY_STENCIL_SPECS[2]);

  it('without workers (Node) returns exactly the direct result and still reports progress', async () => {
    const seen: AiLaserProgress[] = [];
    const res = await prepareAiForLaserAsync(fx.doc, getAiLaserPreset('auto'), null, 'en', {
      onProgress: (p) => seen.push(p),
    });
    // The worker runs the pipeline with engraving text (ailaser-gravyrtekst-01); the fallback must give the same.
    expect(canon(res)).toBe(canon(prepareAiForLaserWithText(fx.doc, getAiLaserPreset('auto'))));
    expect(seen.length).toBeGreaterThan(0);
    expect(seen[seen.length - 1].step).toBe(12);
  });

  it('sends the job to a dedicated worker, passes its progress on and ends the worker', async () => {
    useFakeWorker('progress-then-result');
    const seen: AiLaserProgress[] = [];
    const res = await prepareAiForLaserAsync(fx.doc, getAiLaserPreset('auto'), ['a', 'b'], 'da', {
      onProgress: (p) => seen.push(p),
    });
    expect(res).toEqual({ fromWorker: true });
    expect(seen).toEqual([{ step: 8, steps: 12, fraction: 0.5 }]);
    expect(FakeWorker.all).toHaveLength(1);
    const msg = FakeWorker.all[0].sent[0];
    expect(msg.kind).toBe('aiLaser');
    expect(msg.scopeIds).toEqual(['a', 'b']);
    expect(msg.lang).toBe('da');
    // The production worker bundle has no catalog of its own: the job brings the strings it writes with.
    const catalogs = msg.catalogs as Record<string, Record<string, string>>;
    expect(Object.keys(catalogs).sort()).toEqual(['da', 'en']);
    expect(catalogs.da['Stopped by you — nothing was changed.']).toBe('Afbrudt af dig — intet blev ændret.');
    expect(FakeWorker.all[0].terminated).toBe(true);
  });

  it('a worker with empty catalogs writes the same messages once the sent catalogs are installed', () => {
    const de = { 'Scaled uniformly by {v0}% to target width {v1} mm.': 'Gleichmäßig um {v0}% skaliert.' };
    const before = trFmt('Scaled uniformly by {v0}% to target width {v1} mm.', { v0: 50, v1: 10 }, 'zh');
    installUiCatalogs({ zh: de, xx: { a: 'b' } } as unknown as UiCatalogs);
    expect(trFmt('Scaled uniformly by {v0}% to target width {v1} mm.', { v0: 50, v1: 10 }, 'zh')).toBe('Gleichmäßig um 50% skaliert.');
    expect(before).not.toBe('Gleichmäßig um 50% skaliert.');
    expect(uiCatalogsFor('en')).toEqual({ en: UI_TRANSLATIONS.en });
  });

  it('Stop (abort) ends the worker at once and never reruns the job on the UI thread', async () => {
    useFakeWorker('never');
    const ctrl = new AbortController();
    const job = prepareAiForLaserAsync(fx.doc, getAiLaserPreset('auto'), null, 'en', { signal: ctrl.signal });
    await new Promise((r) => setTimeout(r, 0));
    ctrl.abort();
    await expect(job).rejects.toBeInstanceOf(WorkerAbortError);
    await expect(job).rejects.toMatchObject({ reason: 'cancelled' });
    expect(FakeWorker.all[0].terminated).toBe(true);
  });

  it('a job aborted before it starts is never sent', async () => {
    useFakeWorker('progress-then-result');
    const ctrl = new AbortController();
    ctrl.abort();
    await expect(
      prepareAiForLaserAsync(fx.doc, getAiLaserPreset('auto'), null, 'en', { signal: ctrl.signal }),
    ).rejects.toMatchObject({ reason: 'cancelled' });
    expect(FakeWorker.all).toHaveLength(0);
  });
});

describe('checkCutPathsAsync (the check before export, off the UI thread)', () => {
  const fx = buildStencilFixture(ORDINARY_STENCIL_SPECS[2]);

  it('without workers (Node) returns exactly the direct check', async () => {
    expect(await checkCutPathsAsync(fx.doc, null)).toEqual(checkCutPaths(fx.doc, null));
    const ids = fx.doc.entities.slice(0, 3).map((e) => e.id);
    expect(await checkCutPathsAsync(fx.doc, ids)).toEqual(checkCutPaths(fx.doc, new Set(ids)));
  });

  it('sends the check to a dedicated worker (a large drawing took seconds on the UI thread) and ends it', async () => {
    useFakeWorker('progress-then-result');
    expect(await checkCutPathsAsync(fx.doc, ['a'])).toEqual({ fromWorker: true });
    expect(FakeWorker.all).toHaveLength(1);
    const msg = FakeWorker.all[0].sent[0];
    expect(msg.kind).toBe('cutPathCheck');
    expect(msg.scopeIds).toEqual(['a']);
    expect(FakeWorker.all[0].terminated).toBe(true);
  });

  it('Stop (abort) ends the check worker too', async () => {
    useFakeWorker('never');
    const ctrl = new AbortController();
    const job = checkCutPathsAsync(fx.doc, null, { signal: ctrl.signal });
    await new Promise((r) => setTimeout(r, 0));
    ctrl.abort();
    await expect(job).rejects.toMatchObject({ reason: 'cancelled' });
    expect(FakeWorker.all[0].terminated).toBe(true);
  });
});
