import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  collectDiagnosticSnapshot,
  createBlankDocument,
  DEFAULT_DESKTOP_FEEDBACK_ENDPOINT,
  deriveReportTitle,
  detectRuntimeMode,
  formatBytes,
  formatFeedbackSummaryMarkdown,
  getDiagnosticCommands,
  getDiagnosticErrors,
  recordDiagnosticCommand,
  recordDiagnosticError,
  redactLocalPaths,
  resetDiagnosticsForTests,
  resolveFeedbackEndpoint,
  sanitizeAttachmentFilename,
  submitFeedbackMultipart,
  subscribeDiagnosticErrors,
  isReportableDiagnosticError,
  createErrorReportPromptGate,
  buildErrorReportDescription,
  buildCrashReportMeta,
  buildLocalDiagnosticReport,
} from '@core/index';
import tauriConf from '../../../src-tauri/tauri.conf.json';
import { buildFeedbackZipBundle, dataUrlToPngBytes } from '@export/index';

describe('Desk2D diagnostics & feedback bundle', () => {
  beforeEach(() => {
    resetDiagnosticsForTests();
  });

  it('redacts Windows, macOS, and Linux user paths and drawing filenames from error logs', () => {
    const winPath = ['C:', 'Users', 'alice', 'Drawings', 'secret.dwg'].join('\\');
    const winRedacted = redactLocalPaths(`Failed reading ${winPath}`);
    expect(winRedacted).toContain('<USER_DIR>');
    expect(winRedacted).not.toContain('alice');
    expect(winRedacted).not.toContain('secret.dwg');

    const macRedacted = redactLocalPaths('Error at /Users/bob/project/a.dxf');
    expect(macRedacted).toContain('<USER_DIR>');
    expect(macRedacted).not.toContain('bob');
    expect(macRedacted).not.toContain('a.dxf');

    const linuxRedacted = redactLocalPaths('Error at /home/carol/cad/b.f2d');
    expect(linuxRedacted).toContain('<USER_DIR>');
    expect(linuxRedacted).not.toContain('carol');
    expect(linuxRedacted).not.toContain('b.f2d');
  });

  it('keeps bounded ring buffers for commands and errors', () => {
    const sampleWinPath = ['C:', 'Users', 'sampleuser', 'file.dwg'].join('\\');
    for (let i = 0; i < 40; i++) {
      recordDiagnosticCommand(`CMD_${i}`, `ok ${i}`);
      recordDiagnosticError('import', `Err ${i} in ${sampleWinPath}`);
    }
    const cmds = getDiagnosticCommands();
    const errs = getDiagnosticErrors();
    expect(cmds).toHaveLength(25);
    expect(cmds[0].command).toBe('CMD_15');
    expect(cmds[24].command).toBe('CMD_39');
    expect(errs).toHaveLength(25);
    expect(errs[24].message).toContain('<USER_DIR>');
    expect(errs[24].message).not.toContain('sampleuser');
  });

  it('derives concise titles automatically from the first sentence', () => {
    expect(
      deriveReportTitle('bug', 'dwg-dxf-import', 'Arcs disappear after importing AC1032 file. Tried twice on Windows.'),
    ).toBe('Arcs disappear after importing AC1032 file.');
    expect(deriveReportTitle('feature', 'cnc-laser-cam', '')).toBe('CNC / Laser / CAM feature request');
    expect(deriveReportTitle('bug', 'other', 'ignored body', 'Custom title')).toBe('Custom title');
  });

  it('collects privacy-safe aggregate document metadata without leaking entity text or coordinates', () => {
    const doc = createBlankDocument('SecretClientFloorplan_2026', 'mm');
    doc.entities.push({
      id: 't1',
      type: 'text',
      layer: '0',
      color: 'BYLAYER',
      linetype: 'BYLAYER',
      lineweight: 0.25,
      ltscale: 1,
      position: { x: 123, y: 456 },
      text: 'TOP SECRET CLIENT ADDRESS',
      height: 5,
      rotation: 0,
      align: 'left',
    });
    const fakeSourcePath = ['C:', 'Users', 'sampleuser', 'ConfidentialClient.dwg'].join('\\');
    const snap = collectDiagnosticSnapshot({
      doc,
      selectedCount: 1,
      undoDepth: 3,
      redoDepth: 1,
      theme: 'dark',
      defaultSaveFormat: 'dwg',
      activeCommand: 'TRIM',
      sourceFile: {
        name: fakeSourcePath,
        size: 51200,
        mimeType: 'application/octet-stream',
        capturedAt: new Date().toISOString(),
        bytes: null,
      },
    });
    const serialized = JSON.stringify(snap);
    expect(serialized).not.toContain('TOP SECRET CLIENT ADDRESS');
    expect(serialized).not.toContain('ConfidentialClient');
    expect(serialized).not.toContain('SecretClientFloorplan');
    expect(snap.document.entityCount).toBe(1);
    expect(snap.document.entityCountsByType.text).toBe(1);
    expect(snap.document.sourceFile).toEqual({ ext: '.dwg', sizeBytes: 51200 });
  });

  it('builds a valid PKZIP bundle with metadata only by default and opt-in drawing/original/screenshot', () => {
    const doc = createBlankDocument('Bracket_A', 'mm');
    const snap = collectDiagnosticSnapshot({
      doc,
      selectedCount: 0,
      undoDepth: 0,
      redoDepth: 0,
      theme: 'dark',
      defaultSaveFormat: 'dwg',
      activeCommand: null,
    });
    const meta = {
      kind: 'bug' as const,
      category: 'dwg-dxf-import' as const,
      title: 'Missing hatch on import',
      description: 'Hatch disappears on DWG open',
      source: 'in-app' as const,
      includeDiagnostics: true,
      attachedFiles: [],
      createdAt: '2026-12-04T12:00:00.000Z',
    };

    // Default: metadata only (no drawing, no original, no screenshot)
    const metaOnly = buildFeedbackZipBundle({ meta, diagnostics: snap });
    expect(metaOnly.zipBytes[0]).toBe(0x50); // 'P'
    expect(metaOnly.zipBytes[1]).toBe(0x4b); // 'K'
    expect(metaOnly.includedFiles.map((f) => f.name)).toEqual(['summary.md', 'report.json', 'diagnostics.json']);
    expect(metaOnly.exceedsUploadLimit).toBe(false);

    // Opt-in: current drawing + original file + screenshot
    const tinyPng = dataUrlToPngBytes(
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    );
    expect(tinyPng).not.toBeNull();
    const full = buildFeedbackZipBundle({
      meta,
      diagnostics: snap,
      currentDoc: doc,
      originalSourceFile: {
        name: 'my part (v2).dwg',
        size: 16,
        mimeType: 'application/octet-stream',
        capturedAt: '2026-12-04T12:00:00.000Z',
        bytes: new Uint8Array([0x41, 0x43, 0x31, 0x30, 0x33, 0x32]),
      },
      screenshotPngBytes: tinyPng,
    });
    expect(full.includedFiles.map((f) => f.name)).toEqual([
      'summary.md',
      'report.json',
      'diagnostics.json',
      'drawing-Bracket_A.f2d',
      'original-my_part_v2_.dwg',
      'screenshot.png',
    ]);
    expect(full.summaryMarkdown).toContain('drawing-Bracket_A.f2d');
    expect(full.summaryMarkdown).toContain('original-my_part_v2_.dwg');
    expect(full.summaryMarkdown).toContain('screenshot.png');
  });

  it('formats sizes, filenames, and markdown summary cleanly', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2.0 KB');
    expect(formatBytes(2 * 1024 * 1024)).toBe('2.00 MB');
    expect(sanitizeAttachmentFilename('../../etc/passwd')).toBe('passwd');
    const md = formatFeedbackSummaryMarkdown(
      {
        kind: 'feature',
        category: 'cad-command',
        title: 'Add batch DXF export',
        description: 'Would love a batch export button.',
        source: 'in-app',
        includeDiagnostics: false,
        attachedFiles: [],
        createdAt: '2026-12-04T12:00:00.000Z',
      },
      null,
    );
    expect(md).toContain('# [Feature Request] Add batch DXF export');
    expect(md).not.toContain('Technical Diagnostics');
  });

  describe('endpoint resolution and submission error handling', () => {
    afterEach(() => {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    });

    it('routes packaged Tauri origins directly to desk2d.com/api/feedback while keeping web/dev/loopback relative', () => {
      vi.stubGlobal('window', { location: { protocol: 'http:', hostname: 'tauri.localhost' } });
      expect(detectRuntimeMode()).toBe('tauri');
      expect(resolveFeedbackEndpoint()).toBe(DEFAULT_DESKTOP_FEEDBACK_ENDPOINT);

      vi.stubGlobal('window', { location: { protocol: 'https:', hostname: 'tauri.localhost' } });
      expect(detectRuntimeMode()).toBe('tauri');
      expect(resolveFeedbackEndpoint()).toBe(DEFAULT_DESKTOP_FEEDBACK_ENDPOINT);

      vi.stubGlobal('window', { location: { protocol: 'tauri:', hostname: 'localhost' } });
      expect(detectRuntimeMode()).toBe('tauri');
      expect(resolveFeedbackEndpoint()).toBe(DEFAULT_DESKTOP_FEEDBACK_ENDPOINT);

      // Tauri devUrl on localhost should NOT hit production endpoint
      vi.stubGlobal('window', {
        __TAURI_INTERNALS__: {},
        location: { protocol: 'http:', hostname: 'localhost' },
      });
      expect(detectRuntimeMode()).toBe('tauri');
      expect(resolveFeedbackEndpoint()).toBe('/api/feedback');

      // Online web app uses same-origin /api/feedback
      vi.stubGlobal('window', { location: { protocol: 'https:', hostname: 'desk2d.com' } });
      expect(detectRuntimeMode()).toBe('web');
      expect(resolveFeedbackEndpoint()).toBe('/api/feedback');

      // Local loopback launcher / preview server uses relative /api/feedback
      vi.stubGlobal('window', { location: { protocol: 'http:', hostname: '127.0.0.1' } });
      expect(detectRuntimeMode()).toBe('desktop-loopback');
      expect(resolveFeedbackEndpoint()).toBe('/api/feedback');

      // Tauri CSP explicitly permits https://desk2d.com without wildcard https:
      const csp = tauriConf.app.security.csp;
      expect(csp).toContain('https://desk2d.com');
      expect(/\bhttps:(\s|;|$)/.test(csp)).toBe(false);
    });

    const sampleMeta = {
      kind: 'bug' as const,
      category: 'drawing-editing' as const,
      title: 'Test bug',
      description: 'test',
      source: 'in-app' as const,
      includeDiagnostics: false,
      attachedFiles: [],
      createdAt: '2026-12-05T06:00:00.000Z',
    };

    it('triggers offline ZIP fallback instead of "Submission failed (HTTP 200)." on HTML SPA fallback responses', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(
          new Response('<!doctype html><html><body>Desk2D</body></html>', {
            status: 200,
            headers: { 'Content-Type': 'text/html; charset=utf-8' },
          }),
        ),
      );
      const res = await submitFeedbackMultipart({
        endpoint: '/api/feedback',
        meta: sampleMeta,
        diagnostics: null,
      });
      expect(res.ok).toBe(false);
      expect(res.fallbackRequired).toBe(true);
      expect(res.error).not.toContain('HTTP 200');
      expect(res.error).toContain('unavailable');
    });

    it('handles malformed JSON 200 responses safely without crashing or showing HTTP 200', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(
          new Response('not-valid-json', {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        ),
      );
      const res = await submitFeedbackMultipart({
        endpoint: '/api/feedback',
        meta: sampleMeta,
        diagnostics: null,
      });
      expect(res.ok).toBe(false);
      expect(res.fallbackRequired).toBe(true);
      expect(res.error).not.toContain('HTTP 200');
    });

    it('preserves server validation errors (HTTP 400 JSON) without triggering offline fallback', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(
          new Response(JSON.stringify({ ok: false, error: 'Contact email does not look valid.' }), {
            status: 400,
            headers: { 'Content-Type': 'application/json' },
          }),
        ),
      );
      const res = await submitFeedbackMultipart({
        endpoint: '/api/feedback',
        meta: sampleMeta,
        diagnostics: null,
      });
      expect(res.ok).toBe(false);
      expect(res.fallbackRequired).toBe(false);
      expect(res.error).toBe('Contact email does not look valid.');
    });

    it('returns ok=true with reference ID on valid JSON success response', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(
          new Response(JSON.stringify({ ok: true, id: 'D2D-20261205-ABC123', delivered: ['r2', 'email'] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        ),
      );
      const res = await submitFeedbackMultipart({
        endpoint: DEFAULT_DESKTOP_FEEDBACK_ENDPOINT,
        meta: sampleMeta,
        diagnostics: null,
      });
      expect(res.ok).toBe(true);
      expect(res.id).toBe('D2D-20261205-ABC123');
      expect(res.delivered).toEqual(['r2', 'email']);
    });
  });
});

describe('Desk2D user-confirmed error report prompt', () => {
  beforeEach(() => {
    resetDiagnosticsForTests();
  });

  it('notifies subscribers of recorded errors and stops after unsubscribe', () => {
    const seen: string[] = [];
    const unsubscribe = subscribeDiagnosticErrors((entry) => seen.push(entry.message));
    recordDiagnosticError('app', 'first failure');
    unsubscribe();
    recordDiagnosticError('app', 'second failure');
    expect(seen).toEqual(['first failure']);
  });

  it('keeps recording errors when a listener throws', () => {
    subscribeDiagnosticErrors(() => {
      throw new Error('listener bug');
    });
    expect(() => recordDiagnosticError('app', 'still recorded')).not.toThrow();
  });

  it('filters benign browser noise and non-reportable sources', () => {
    expect(isReportableDiagnosticError({ source: 'window', message: 'TypeError: x is undefined' })).toBe(true);
    expect(isReportableDiagnosticError({ source: 'window', message: 'ResizeObserver loop limit exceeded' })).toBe(false);
    expect(isReportableDiagnosticError({ source: 'window', message: 'Script error.' })).toBe(false);
    expect(isReportableDiagnosticError({ source: 'promise', message: 'AbortError: The user aborted a request.' })).toBe(false);
  });

  it('gate offers at most once per cooldown and honours session suppression', () => {
    const gate = createErrorReportPromptGate(1000);
    const entry = { source: 'window', message: 'TypeError: boom' } as Parameters<typeof gate.offer>[0];
    expect(gate.offer(entry, 0)).toBe(true);
    expect(gate.offer(entry, 500)).toBe(false);
    expect(gate.offer(entry, 1500)).toBe(true);
    gate.suppressForSession();
    expect(gate.isSuppressed()).toBe(true);
    expect(gate.offer(entry, 10_000)).toBe(false);
  });

  it('prefills a short description with a context hint', () => {
    const da = buildErrorReportDescription({ source: 'import', message: 'Error opening "Plate.dwg": AC1024' }, 'da');
    expect(da).toContain('Kunne ikke åbne "<DRAWING_FILE>": AC1024');
    expect(da).toContain('Det gjorde jeg');
    const text = buildErrorReportDescription({ source: 'import', message: 'Bad DXF group code' } as Parameters<typeof buildErrorReportDescription>[0]);
    expect(text).toContain('while opening/importing a file');
    expect(text).toContain('Bad DXF group code');
    expect(text.trimEnd().endsWith('What I was doing:')).toBe(true);
  });

  it('builds crash report metadata without drawing data and within server limits', () => {
    const report = buildLocalDiagnosticReport(new TypeError('Cannot read properties of undefined'), '');
    const meta = buildCrashReportMeta(report, '2026-12-06T00:00:00.000Z');
    expect(meta.kind).toBe('bug');
    expect(meta.category).toBe('ui-crash');
    expect(meta.attachedFiles).toEqual([]);
    expect(meta.title.length).toBeLessThanOrEqual(84);
    expect(meta.description.length).toBeLessThan(10_000);
    expect(meta.description).toContain('TypeError: Cannot read properties of undefined');
    expect(meta.createdAt).toBe('2026-12-06T00:00:00.000Z');
  });
  it('packages the file that failed to open only when opted in, as failed-open-<name>', () => {
    const meta = {
      kind: 'bug' as const,
      category: 'dwg-dxf-import' as const,
      title: 'DWG will not open',
      description: 'Import error',
      source: 'in-app' as const,
      includeDiagnostics: false,
      attachedFiles: [],
      createdAt: '2026-12-11T12:00:00.000Z',
    };
    const failed = {
      name: 'broken.dwg',
      size: 4,
      mimeType: 'application/acad',
      capturedAt: '2026-12-11T12:00:00.000Z',
      bytes: new Uint8Array([1, 2, 3, 4]),
    };
    const without = buildFeedbackZipBundle({ meta, diagnostics: null });
    expect(without.includedFiles.some((f) => f.name.startsWith('failed-open-'))).toBe(false);
    const withFailed = buildFeedbackZipBundle({ meta, diagnostics: null, failedOpenFile: failed });
    expect(withFailed.includedFiles.map((f) => f.name)).toContain('failed-open-broken.dwg');
    const noBytes = buildFeedbackZipBundle({ meta, diagnostics: null, failedOpenFile: { ...failed, bytes: null } });
    expect(noBytes.includedFiles.some((f) => f.name.startsWith('failed-open-'))).toBe(false);
  });
});
