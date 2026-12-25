import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildResultFeedbackMeta,
  disableResultFeedback,
  isResultFeedbackEmailValid,
  markResultFeedbackAnswered,
  markResultFeedbackShown,
  notePdfExportOutcome,
  onResultFeedbackTask,
  readResultFeedbackState,
  recordResultFeedbackTask,
  RESULT_FEEDBACK_ANSWERED_COOLDOWN_MS,
  RESULT_FEEDBACK_COOLDOWN_MS,
  RESULT_FEEDBACK_MIN_EXPORTS,
  RESULT_FEEDBACK_STORAGE_KEY,
  submitFeedbackMultipart,
} from '@core/index';
// @ts-expect-error — plain ESM Cloudflare Function module: the report must pass the real server validation
import { onRequestPost } from '../../../website/functions/api/feedback.js';
import componentSrc from '../../components/ResultFeedbackPrompt.tsx?raw';
import appSrc from '../../App.tsx?raw';
import dialogSrc from '../../components/FeedbackDialog.tsx?raw';

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    map,
  };
}

const T0 = Date.UTC(2026, 11, 22, 12);

describe('result feedback rarity', () => {
  it('asks first on the 3rd finished PDF export, then waits 30 days after showing', () => {
    const storage = memoryStorage();
    expect(RESULT_FEEDBACK_MIN_EXPORTS).toBe(3);
    expect(recordResultFeedbackTask('ok', { storage, now: T0 })).toBe(false);
    expect(recordResultFeedbackTask('ok', { storage, now: T0 })).toBe(false);
    expect(recordResultFeedbackTask('ok', { storage, now: T0 })).toBe(true);
    markResultFeedbackShown({ storage, now: T0 });
    for (let i = 0; i < 10; i++) expect(recordResultFeedbackTask('ok', { storage, now: T0 + i })).toBe(false);
    expect(recordResultFeedbackTask('failed', { storage, now: T0 + 1000 })).toBe(false);
    // After the cooldown a further export may ask again (counter already passed the threshold).
    expect(recordResultFeedbackTask('ok', { storage, now: T0 + RESULT_FEEDBACK_COOLDOWN_MS + 1 })).toBe(true);
  });

  it('a failed export may ask before the 3rd export, but never inside the cooldown', () => {
    const storage = memoryStorage();
    expect(recordResultFeedbackTask('failed', { storage, now: T0 })).toBe(true);
    markResultFeedbackShown({ storage, now: T0 });
    expect(recordResultFeedbackTask('failed', { storage, now: T0 + 60_000 })).toBe(false);
  });

  it('waits 90 days after an answer was sent', () => {
    const storage = memoryStorage();
    markResultFeedbackShown({ storage, now: T0 });
    markResultFeedbackAnswered({ storage, now: T0 });
    for (let i = 0; i < 5; i++) recordResultFeedbackTask('ok', { storage, now: T0 + RESULT_FEEDBACK_COOLDOWN_MS + 1 });
    expect(recordResultFeedbackTask('ok', { storage, now: T0 + RESULT_FEEDBACK_ANSWERED_COOLDOWN_MS - 1 })).toBe(false);
    expect(recordResultFeedbackTask('ok', { storage, now: T0 + RESULT_FEEDBACK_ANSWERED_COOLDOWN_MS + 1 })).toBe(true);
  });

  it('"Don\'t ask again" is remembered locally and stops counting', () => {
    const storage = memoryStorage();
    disableResultFeedback({ storage });
    for (let i = 0; i < 20; i++) expect(recordResultFeedbackTask('failed', { storage, now: T0 + 400 * 86400000 })).toBe(false);
    const state = readResultFeedbackState(storage);
    expect(state.off).toBe(true);
    // Only a counter, a time and the flag are stored: no id, no file name, no session data.
    expect(Object.keys(JSON.parse(storage.map.get(RESULT_FEEDBACK_STORAGE_KEY)!)).sort()).toEqual(['exports', 'nextAt', 'off']);
  });

  it('tolerates broken or blocked storage', () => {
    const broken = { getItem: () => '{not json', setItem: () => { throw new Error('blocked'); }, removeItem: () => {} };
    expect(readResultFeedbackState(broken)).toEqual({ exports: 0, nextAt: 0, off: false });
    expect(() => recordResultFeedbackTask('ok', { storage: broken, now: T0 })).not.toThrow();
    expect(recordResultFeedbackTask('failed', { storage: null, now: T0 })).toBe(true);
  });

  it('a throwing listener never affects the export', () => {
    const seen: string[] = [];
    const off1 = onResultFeedbackTask(() => { throw new Error('boom'); });
    const off2 = onResultFeedbackTask((task, outcome) => seen.push(`${task}:${outcome}`));
    expect(() => notePdfExportOutcome('failed')).not.toThrow();
    off1();
    off2();
    notePdfExportOutcome('ok');
    expect(seen).toEqual(['pdf-export:failed']);
  });
});

describe('result feedback report', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('a bare rating needs no text and no diagnostics', () => {
    const meta = buildResultFeedbackMeta({ rating: 'up', nowIso: '2026-12-22T12:00:00.000Z' });
    expect(meta).toMatchObject({ kind: 'feature', category: 'export-pdf', source: 'in-app', includeDiagnostics: false, attachedFiles: [] });
    expect(meta.contactEmail).toBeUndefined();
    expect(meta.description).toContain('👍');
    expect(meta.description).toContain('(no comment)');
    expect(meta.description).toContain('Technical details: not included');
  });

  it('technical details contain only version, platform and the chosen work area', () => {
    const meta = buildResultFeedbackMeta({
      rating: 'down',
      comment: '  The title block moved  ',
      technical: { version: '1.0.0-beta.35', platform: 'Desktop app · Windows', workArea: 'metal' },
    });
    expect(meta.description).toContain('What got in the way? The title block moved');
    expect(meta.description).toContain('Technical details: Desk2D 1.0.0-beta.35 · Desktop app · Windows · Work area: Metal and machinery');
  });

  it('is sent through the existing feedback channel without cookies, diagnostics or attachments, and the server accepts it', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const stored: Record<string, unknown>[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      const request = new Request('https://desk2d.com/api/feedback', {
        method: 'POST',
        headers: { Origin: 'https://desk2d.com' },
        body: init.body as FormData,
      });
      return onRequestPost({
        request,
        env: {
          FEEDBACK_BUCKET: {
            put: async (key: string, body: string) => {
              if (key.endsWith('report.json')) stored.push(JSON.parse(body));
            },
          },
        },
      });
    }));
    const res = await submitFeedbackMultipart({
      meta: buildResultFeedbackMeta({ rating: 'up' }),
      diagnostics: null,
      credentials: 'omit',
    });
    expect(res.ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].init.credentials).toBe('omit');
    const form = calls[0].init.body as FormData;
    expect([...form.keys()].sort()).toEqual(['category', 'description', 'kind', 'source', 'title', 'website']);
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ kind: 'feature', category: 'export-pdf', source: 'in-app', diagnostics: null, files: [], contactEmail: null });
  });
});

describe('voluntary email (addendum 1)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('is sent only when valid, trimmed, and only with this report', async () => {
    expect(isResultFeedbackEmailValid(' ole@example.com ')).toBe(true);
    expect(isResultFeedbackEmailValid('ole@example')).toBe(false);
    expect(isResultFeedbackEmailValid('a@b.c'.padStart(200, 'x'))).toBe(false);
    expect(buildResultFeedbackMeta({ rating: 'down', comment: 'x', contactEmail: ' ole@example.com ' }).contactEmail).toBe('ole@example.com');
    expect(buildResultFeedbackMeta({ rating: 'down', comment: 'x', contactEmail: 'not-an-email' }).contactEmail).toBeUndefined();
    expect(buildResultFeedbackMeta({ rating: 'up' }).contactEmail).toBeUndefined();
  });

  it('Send works with and without email through the real server function', async () => {
    const stored: Record<string, unknown>[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) =>
      onRequestPost({
        request: new Request('https://desk2d.com/api/feedback', { method: 'POST', headers: { Origin: 'https://desk2d.com' }, body: init.body as FormData }),
        env: { FEEDBACK_BUCKET: { put: async (key: string, body: string) => { if (key.endsWith('report.json')) stored.push(JSON.parse(body)); } } },
      })));
    for (const contactEmail of [undefined, 'reply@example.com']) {
      const res = await submitFeedbackMultipart({
        meta: buildResultFeedbackMeta({ rating: 'down', comment: 'Lines were too thin', contactEmail }),
        diagnostics: null,
        credentials: 'omit',
      });
      expect(res.ok).toBe(true);
    }
    expect(stored.map((r) => r.contactEmail)).toEqual([null, 'reply@example.com']);
  });

  it('the reminder is text with an icon, linked to the field, in both places, and never blocks Send', () => {
    expect(componentSrc).toContain("tUi('feedback.emailReminder', uiLang)");
    expect(componentSrc).toContain('aria-live="polite"');
    expect(componentSrc).toMatch(/aria-describedby=\{emailInvalid \? `\$\{id\}-ee` : email\.trim\(\) \? undefined : `\$\{id\}-er`\}/);
    expect(dialogSrc).toContain("t('feedback.emailReminder')");
    // An email the server rejected points at that error instead; an empty field still points at the reminder.
    expect(dialogSrc).toContain("aria-describedby={invalidField === 'email' ? 'feedback-error' : contactEmail.trim() ? undefined : 'feedback-email-reminder'}");
    // The email stays in component state only: nothing writes it to browser storage.
    expect(componentSrc).not.toMatch(/localStorage|sessionStorage|indexedDB/);
  });
});

describe('result feedback prompt contract', () => {
  it('is a non-modal region that never takes focus by itself and closes on Escape', () => {
    expect(componentSrc).toContain('role="region"');
    expect(componentSrc).not.toMatch(/aria-modal|showModal|autoFocus|\.focus\(\)\s*;\s*\/\/\s*open/);
    expect(componentSrc).toContain("e.key === 'Escape'");
    expect(componentSrc).toContain("credentials: 'omit'");
    expect(componentSrc).toContain('diagnostics: null');
  });

  it('every PDF export path reports its outcome, and nothing records usage statistics', () => {
    expect(appSrc).toMatch(/\\\.pdf\$\/i\.test\(filename\) && !res\.cancelled\) notePdfExportOutcome/);
    expect(appSrc).toContain("format === 'pdf-zip' && !res.cancelled) notePdfExportOutcome");
    expect(componentSrc).not.toMatch(/recordUsage|progress\(|trackEvent/);
  });
});
