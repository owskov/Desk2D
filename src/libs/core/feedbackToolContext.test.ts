import { describe, expect, it } from 'vitest';
import {
  collectDiagnosticSnapshot,
  createBlankDocument,
  deriveReportTitle,
  formatContextualFeedbackTitle,
  formatFeedbackSummaryMarkdown,
  sanitizeFeedbackToolContext,
  type FeedbackReportMeta,
} from '@core/index';

describe('contextual feedback (tool context)', () => {
  it('keeps a stable id and a short visible label only', () => {
    expect(sanitizeFeedbackToolContext({ toolId: 'batch:ai-to-laser', toolLabel: 'Illustrator → Laser Studio' })).toEqual({
      toolId: 'batch:ai-to-laser',
      toolLabel: 'Illustrator → Laser Studio',
    });
    // Path-like / markup characters are stripped from the id; control chars and brackets from the label.
    expect(
      sanitizeFeedbackToolContext({ toolId: 'a\\b/../split Parts', toolLabel: '  <b>Split\u0000 Parts</b> [x](y)  ' }),
    ).toEqual({ toolId: 'absplitParts', toolLabel: 'b Split Parts /b x (y)' });
    expect(sanitizeFeedbackToolContext({ toolId: 'x', toolLabel: 'L'.repeat(200) })?.toolLabel.length).toBe(60);
    expect(sanitizeFeedbackToolContext({ toolId: '', toolLabel: 'Split Parts' })).toBeNull();
    expect(sanitizeFeedbackToolContext({ toolId: 'splitParts', toolLabel: '   ' })).toBeNull();
    expect(sanitizeFeedbackToolContext(null)).toBeNull();
  });

  it('prefixes the report title with the tool name and stays within the title limit', () => {
    const base = deriveReportTitle('bug', 'drawing-editing', 'The part labels overlap. More text here.');
    expect(formatContextualFeedbackTitle({ toolId: 'splitParts', toolLabel: 'Split Parts' }, base)).toBe(
      'Split Parts: The part labels overlap.',
    );
    expect(formatContextualFeedbackTitle(null, base)).toBe('The part labels overlap.');
    const long = formatContextualFeedbackTitle({ toolId: 'nesting', toolLabel: 'Nesting Studio' }, 'x'.repeat(200));
    expect(long.length).toBeLessThanOrEqual(90);
    expect(long.startsWith('Nesting Studio: ')).toBe(true);
  });

  it('adds the tool to diagnostics and the summary, without any drawing content', () => {
    const doc = createBlankDocument();
    const withCtx = collectDiagnosticSnapshot({
      doc,
      selectedCount: 0,
      undoDepth: 0,
      redoDepth: 0,
      theme: 'dark',
      defaultSaveFormat: 'dxf',
      activeCommand: null,
      uiContext: { toolId: 'compare', toolLabel: 'DWG Compare' },
    });
    expect(withCtx.uiContext).toEqual({ toolId: 'compare', toolLabel: 'DWG Compare' });
    const without = collectDiagnosticSnapshot({
      doc,
      selectedCount: 0,
      undoDepth: 0,
      redoDepth: 0,
      theme: 'dark',
      defaultSaveFormat: 'dxf',
      activeCommand: null,
    });
    expect('uiContext' in without).toBe(false);

    const meta: FeedbackReportMeta = {
      kind: 'feature',
      category: 'cad-command',
      title: 'DWG Compare: Show moved objects',
      description: 'Show moved objects',
      source: 'in-app',
      includeDiagnostics: false,
      attachedFiles: [],
      createdAt: '2026-12-11T00:00:00.000Z',
      context: { toolId: 'compare', toolLabel: 'DWG Compare' },
    };
    expect(formatFeedbackSummaryMarkdown(meta, null)).toContain('- **Opened from:** DWG Compare (`compare`)');
    const { context: _omit, ...plain } = meta;
    void _omit;
    expect(formatFeedbackSummaryMarkdown(plain, null)).not.toContain('Opened from');
  });
});
