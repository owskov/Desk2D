import { describe, expect, it } from 'vitest';
import { feedbackDialogToolLabel } from './ContextFeedback';

describe('contextual feedback tool names follow the feedback dialog language', () => {
  it('uses the dialog-language (English) name even when the tool UI is Danish', () => {
    expect(feedbackDialogToolLabel('splitParts', 'Opdel emner')).toBe('Split Parts');
    expect(feedbackDialogToolLabel('batch:ai-to-laser', 'AI → Laser Studio (Illustrator til laserskæring)')).toBe('AI → Laser Studio');
    expect(feedbackDialogToolLabel('batch:laser-clean', 'DXF Laser Cleanup')).toBe('DXF Laser Cleanup');
  });
  it('falls back to the tool label for an unknown id', () => {
    expect(feedbackDialogToolLabel('someNewTool', 'Some New Tool')).toBe('Some New Tool');
  });
});
