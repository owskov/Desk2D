import { describe, expect, it, vi } from 'vitest';
import { createBlankDocument, makeBaseProps } from '@core/index';
import { writeDxf } from './writer';

function extractDxfHandles(dxfText: string): { handles: string[]; handseed: string | null } {
  const lines = dxfText.split(/\r?\n/);
  const handles: string[] = [];
  let handseed: string | null = null;
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = lines[i].trim();
    const val = lines[i + 1].trim();
    if (code === '9' && val === '$HANDSEED') {
      if (i + 3 < lines.length && lines[i + 2].trim() === '5') {
        handseed = lines[i + 3].trim();
        i += 2;
      }
      continue;
    }
    // Group 5 is object handle everywhere except DIMSTYLE (where group 5 is DIMBLK name, often empty).
    if (code === '5' && /^[0-9A-F]{1,16}$/i.test(val)) {
      handles.push(val);
    }
  }
  return { handles, handseed };
}

describe('DXF writer fast handle allocation and number formatting (§3.6.2)', () => {
  it('avoids adding every sequential handle to Set once past reserved handles', () => {
    const doc = createBlankDocument('FastDxfHandles', 'mm');
    for (let i = 0; i < 2000; i++) {
      doc.entities.push({
        ...makeBaseProps(doc),
        id: `ln_${i}`,
        type: 'line',
        p1: { x: i * 1.25, y: 0.123456789 },
        p2: { x: i * 1.25 + 10.5, y: -0.000000001 },
      });
    }

    const addSpy = vi.spyOn(Set.prototype, 'add');
    let dxf = '';
    try {
      dxf = writeDxf(doc);
      // Deterministic counter bound: 2,000 sequential entity handles must NOT cause 2,000+ Set.add() calls!
      expect(addSpy.mock.calls.length).toBeLessThan(400);
    } finally {
      addSpy.mockRestore();
    }

    const { handles, handseed } = extractDxfHandles(dxf);
    expect(handles.length).toBeGreaterThan(2000);
    expect(new Set(handles).size).toBe(handles.length);
    expect(handseed).toBeTruthy();
    const maxHandle = handles.reduce((m, h) => {
      const v = BigInt(`0x${h}`);
      return v > m ? v : m;
    }, 0n);
    expect(BigInt(`0x${handseed!}`)).toBeGreaterThan(maxHandle);
  });

  it('guarantees unique handles and exact $HANDSEED with reserved, duplicate, lowercase, and 64-bit handles', () => {
    const doc = createBlankDocument('ReservedHandles', 'mm');
    const reservedSpecs = ['10', '11', '1F', '20', '2a', '00002B', '100', '100', '123456789ABCDEF0', 'FFFFFFFFFFFFFFFE'];
    reservedSpecs.forEach((h, idx) => {
      doc.entities.push({
        ...makeBaseProps(doc),
        id: `res_${idx}`,
        type: 'line',
        dxfHandle: h,
        p1: { x: idx * 10, y: 0 },
        p2: { x: idx * 10 + 5, y: 5 },
      });
    });
    // Mix in 50 unhanded entities (crossing over reserved '10'..'100' and continuing past '100')
    for (let i = 0; i < 50; i++) {
      doc.entities.push({
        ...makeBaseProps(doc),
        id: `auto_${i}`,
        type: 'line',
        p1: { x: i, y: 20 },
        p2: { x: i + 1, y: 25 },
      });
    }

    const dxf = writeDxf(doc);
    const { handles, handseed } = extractDxfHandles(dxf);
    // Every handle in the DXF file MUST be unique!
    expect(new Set(handles).size).toBe(handles.length);
    // All distinct valid reserved handles must be preserved (normalized uppercase without leading zeros)
    for (const expected of ['10', '11', '1F', '20', '2A', '2B', '100', '123456789ABCDEF0', 'FFFFFFFFFFFFFFFE']) {
      expect(handles).toContain(expected);
    }
    // $HANDSEED must exceed the max 64-bit issued handle (FFFFFFFFFFFFFFFE -> FFFFFFFFFFFFFFFF)
    expect(handseed).toBe('FFFFFFFFFFFFFFFF');
  });

  it('preserves exact numeric formatting across integers, tiny decimals, boundary ties, and large coordinates', () => {
    const doc = createBlankDocument('FormatNumParity', 'mm');
    const tricky = [
      0,
      -0,
      1,
      -42,
      1e-12,
      -1e-12,
      1e-10,
      -1e-10,
      1e-9,
      1e-8,
      0.1234567894,
      0.1234567895,
      0.1234567896,
      1234567.890123456,
      -999999.5,
      1e12,
    ];
    for (let i = 0; i < tricky.length; i += 2) {
      doc.entities.push({
        ...makeBaseProps(doc),
        id: `num_${i}`,
        type: 'line',
        p1: { x: tricky[i], y: tricky[i + 1] },
        p2: { x: tricky[i] + 1, y: tricky[i + 1] + 1 },
      });
    }
    const dxf = writeDxf(doc);
    const expectedNum = (n: number) => (!Number.isFinite(n) ? '0' : Number.isInteger(n) ? String(n) : Number(n.toFixed(9)).toString());
    for (const v of tricky) {
      expect(dxf).toContain(`\n${expectedNum(v)}\n`);
    }
  });
});
