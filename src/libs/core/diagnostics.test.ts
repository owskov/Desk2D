import { beforeEach, describe, expect, it } from 'vitest';
import {
  collectDiagnosticSnapshot,
  createBlankDocument,
  deriveReportTitle,
  formatBytes,
  formatFeedbackSummaryMarkdown,
  getDiagnosticCommands,
  getDiagnosticErrors,
  recordDiagnosticCommand,
  recordDiagnosticError,
  redactLocalPaths,
  resetDiagnosticsForTests,
  sanitizeAttachmentFilename,
} from '@core/index';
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
});
