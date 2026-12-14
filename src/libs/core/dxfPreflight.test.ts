import { describe, expect, it, vi } from 'vitest';
import { allowDxfOpen, assessDxf, DXF_BUFFER_LIMIT, DXF_CONFIRM_BYTES } from './dxfPreflight';

const GiB = 1024 ** 3;
const large = GiB + 1;
const heap = { usedJSHeapSize: GiB / 4, jsHeapSizeLimit: 4 * GiB };

describe('DXF preflight before allocating the read buffer', () => {
  it('only asks above 1 GiB and requires less than 2 GiB', () => {
    expect(DXF_CONFIRM_BYTES).toBe(GiB);
    expect(DXF_BUFFER_LIMIT).toBe(2 * GiB);
    expect(assessDxf(GiB, 8 * GiB, heap)).toBe('open');
    expect(assessDxf(large, 8 * GiB, heap)).toBe('confirm');
    expect(assessDxf(2 * GiB - 1, null, null)).toBe('confirm');
    expect(assessDxf(2 * GiB, null, null)).toBe('limit');
  });

  it('checks Windows and renderer headroom separately, including for smaller drawings', () => {
    expect(assessDxf(large, 4 * GiB, heap)).toBe('memory');
    expect(assessDxf(large, null, {...heap, usedJSHeapSize: 2 * GiB})).toBe('memory');
    expect(assessDxf(GiB / 2, GiB, null)).toBe('memory');
    expect(assessDxf(GiB / 2, null, heap)).toBe('open');
  });

  it('keeps the warning in browsers without memory readings and respects Cancel', async () => {
    const prompt = vi.fn().mockResolvedValue(false);
    expect(await allowDxfOpen(large, prompt)).toBe(false);
    expect(prompt).toHaveBeenCalledExactlyOnceWith('confirm');
  });

  it('checks memory again after consent and cannot override either guard', async () => {
    const prompt = vi.fn().mockResolvedValue(true);
    const check = vi.fn().mockResolvedValueOnce('confirm').mockResolvedValueOnce('memory');
    expect(await allowDxfOpen(large, prompt, check)).toBe(false);
    expect(prompt.mock.calls).toEqual([['confirm'], ['memory']]);
    expect(await allowDxfOpen(2 * GiB, prompt, check)).toBe(false);
    expect(prompt).toHaveBeenLastCalledWith('limit');
    expect(check).toHaveBeenCalledTimes(2);
  });

  it('opens after confirmation or without prompting for an ordinary DXF', async () => {
    const prompt = vi.fn().mockResolvedValue(true);
    expect(await allowDxfOpen(large, prompt)).toBe(true);
    expect(await allowDxfOpen(1024, prompt)).toBe(true);
    expect(prompt).toHaveBeenCalledTimes(1);
  });
});
