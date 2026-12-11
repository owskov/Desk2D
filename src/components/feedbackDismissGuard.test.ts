import { describe, expect, it, vi } from 'vitest';
import { interceptFeedbackDismiss, registerFeedbackDismissGuard } from './feedbackDismissGuard';

describe('feedback discard guard', () => {
  it('lets hosts close when no dialog guard is registered', () => {
    expect(interceptFeedbackDismiss()).toBe(false);
  });

  it('asks the open dialog and only unregisters its own guard', () => {
    const first = vi.fn(() => true);
    const second = vi.fn(() => false);
    const offFirst = registerFeedbackDismissGuard(first);
    expect(interceptFeedbackDismiss()).toBe(true);
    const offSecond = registerFeedbackDismissGuard(second);
    offFirst(); // stale unregister from an older dialog must not remove the current guard
    expect(interceptFeedbackDismiss()).toBe(false);
    expect(second).toHaveBeenCalledTimes(1);
    offSecond();
    expect(interceptFeedbackDismiss()).toBe(false);
    expect(second).toHaveBeenCalledTimes(1);
  });
});
