import { describe, expect, it } from 'vitest';
import { recentTimeText } from './RecentDrawings';

describe('recentTimeText', () => {
  const now = new Date(2026, 11, 26, 14, 30).getTime();
  const earlier = new Date(2026, 11, 26, 14, 24).getTime();
  it('starts a list line with a capital, but stays lower-case inside a sentence', () => {
    expect(recentTimeText(earlier, 'da', now)).toMatch(/^I dag /);
    expect(recentTimeText(earlier, 'da', now, true)).toMatch(/^i dag /);
    expect(recentTimeText(earlier, 'en', now)).toMatch(/^Today /);
    expect(recentTimeText(earlier, 'en', now, true)).toMatch(/^today /);
  });
});
