import { describe, expect, it } from 'vitest';
import src from './FeedbackDialog.tsx?raw';

// The contextual feedback overlay stops keydown at window capture (see contextFeedbackStore.ts), so React key
// handlers inside FeedbackDialog would silently never run there. If one is needed, route it through
// setContextFeedbackKeyHandler (or a native default) so it works in both the normal and the contextual dialog.
describe('FeedbackDialog keyboard contract for the contextual overlay', () => {
  it('uses no React onKey* handlers', () => {
    expect(src).not.toMatch(/\bonKey(Down|Up|Press)(Capture)?\s*=/);
  });
});
