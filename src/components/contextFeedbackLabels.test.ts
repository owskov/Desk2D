import { describe, expect, it } from 'vitest';
import { feedbackDialogToolLabel } from './ContextFeedback';
import { loadAppLanguage, trUi } from '@core/i18n';

describe('contextual feedback tool names', () => {
  it('uses the English report name even when the tool UI is Danish', () => {
    expect(feedbackDialogToolLabel('splitParts', 'Opdel emner')).toBe('Split Parts');
    expect(feedbackDialogToolLabel('batch:ai-to-laser', 'Illustrator → Laser Studio (.ai-filer til laserskæring)')).toBe('Illustrator → Laser Studio');
    expect(feedbackDialogToolLabel('batch:laser-clean', 'DXF Laser Cleanup')).toBe('DXF Laser Cleanup');
  });
  it('translates the displayed tool name without changing the report name', async () => {
    await loadAppLanguage('da');
    const reportName = feedbackDialogToolLabel('splitParts', 'Opdel emner');
    expect(trUi(reportName, 'da')).toBe('Opdel emner');
    expect(trUi(reportName, 'en')).toBe('Split Parts');
  });
  it('falls back to the tool label for an unknown id', () => {
    expect(feedbackDialogToolLabel('someNewTool', 'Some New Tool')).toBe('Some New Tool');
  });
});
