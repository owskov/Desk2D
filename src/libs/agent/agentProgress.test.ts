import { describe, expect, it } from 'vitest';
import { createBlankDocument } from '@core/index';
import { advance, beginActivity, formatClock, revealDuration } from './agentProgress';
import { buildPrompt } from './localSession';

describe('local activity', () => {
  it('uses elapsed time, not timer ticks, and only counts measured tool intervals', () => {
    const start = beginActivity(800);
    const tool = advance(start, { kind: 'tool', name: 'cad_add_entities', calls: 1 }, 2500);
    const edit = advance(tool, { kind: 'edit', added: 187 }, 2540);
    const image = advance(edit, { kind: 'image' }, 2546);
    const done = advance(image, { kind: 'result', ok: true }, 2547);
    expect(done).toMatchObject({ added: 187, calls: 1, toolMs: 47, review: 'sent' });
    const checked = advance(done, { kind: 'review', value: 'clear' }, 5000);
    expect(advance(checked, { kind: 'edit', added: 2 }, 5010).review).toBeUndefined();
    const end = advance(checked, { kind: 'end', outcome: 'done' }, 64000);
    expect(formatClock(end.end! - start.start)).toBe('01:03');
    expect(advance(end, { kind: 'phase', name: 'reply' }, 77000)).toBe(end);
  });
  it('never promotes an unresolved tool failure to a clean completion', () => {
    const tool = advance(beginActivity(0), { kind: 'tool', name: 'cad_add_entities', calls: 1 }, 10);
    const failed = advance(tool, { kind: 'result', ok: false }, 22);
    const reply = advance(failed, { kind: 'phase', name: 'reply' }, 50);
    expect(advance(reply, { kind: 'end', outcome: 'done' }, 80).phase).toBe('check');
    const retry = advance(failed, { kind: 'tool', name: 'cad_add_entities', calls: 2 }, 60);
    expect(advance(retry, { kind: 'result', ok: true }, 75).failedTool).toBeUndefined();
  });
  it('keeps actual file counts per batch and does not infer a total from CAD calls', () => {
    const begin = advance(beginActivity(0), { kind: 'tool', name: 'cad_batch', calls: 1 }, 20);
    const bad = advance(begin, { kind: 'batch', done: 1, total: 3, ok: false }, 30);
    const next = advance(bad, { kind: 'batch', done: 2, total: 3, ok: true }, 40);
    expect(next.batch).toEqual({ start: 20, failed: 1, done: 2, total: 3 });
    expect(advance(next, { kind: 'tool', name: 'cad_batch', calls: 2 }, 80).batch).toBeUndefined();
  });
  it('keeps single actions instant, respects reduced motion and slows down demonstrations', () => {
    const doc = createBlankDocument('Test', 'mm');
    expect(revealDuration('live', 1, doc, false)).toBe(0);
    expect(revealDuration('live', 60, doc, true)).toBe(0);
    expect(revealDuration('live', 501, doc, false)).toBe(0);
    expect(revealDuration('demo', 60, doc, false)).toBeGreaterThan(revealDuration('live', 60, doc, false));
    const prompt = buildPrompt('Plate', [], null, false, 'drawing', undefined, false, '', 'mm', 'demo');
    expect(prompt).toContain('separate calls');
    expect(prompt).not.toContain('cad_add_entities once');
    expect(prompt).toContain('visualReview');
  });
});
