import { describe, expect, it } from 'vitest';
import { fileFingerprint, findOpenDuplicate, opensAsOwnTab, type OpenedTabLike } from './duplicateOpen';

// ny-fane-navne-dubletfil-01: the same file opened again switches to its tab; an unconfirmed match is explained.
const bytes = (text: string) => new Blob([new TextEncoder().encode(text)]);

describe('file fingerprint', () => {
  it('is equal for the same bytes and different for other bytes or another length', async () => {
    const a = await fileFingerprint(bytes('0\nSECTION\n2\nENTITIES\n0\nENDSEC\n0\nEOF\n'));
    const b = await fileFingerprint(bytes('0\nSECTION\n2\nENTITIES\n0\nENDSEC\n0\nEOF\n'));
    const c = await fileFingerprint(bytes('0\nSECTION\n2\nENTITIES\n0\nENDSEC\n0\nEOF\r\n'));
    expect(a).toBeTruthy();
    expect(a).toBe(b);
    expect(c).not.toBe(a);
    expect(await fileFingerprint(new Blob([]))).toMatch(/^0:/);
  });

  it('reads a large file in parts and still sees a change after the first part', async () => {
    const size = (4 << 20) + 10;
    const one = new Uint8Array(size);
    const two = new Uint8Array(size);
    two[size - 1] = 1;
    const a = await fileFingerprint(new Blob([one]));
    expect(a).toBe(await fileFingerprint(new Blob([one.slice()])));
    expect(await fileFingerprint(new Blob([two]))).not.toBe(a);
  });

  it('never reads a file above 12 MiB before it opens (1 GiB DXF confirmation, Cancel on the banner)', async () => {
    for (const size of [12 * 1024 * 1024 + 1, 1024 ** 3 + 1]) {
      let reads = 0;
      const huge = { size, slice: () => { reads++; return new Blob([]); } } as unknown as Blob;
      expect(await fileFingerprint(huge)).toBeNull();
      expect(reads).toBe(0);
    }
    expect(await fileFingerprint(new Blob([new Uint8Array(12 * 1024 * 1024)]))).toMatch(/^12582912:/);
  });
});

describe('a file that is already open', () => {
  const tabs: OpenedTabLike[] = [
    {},
    { sourceFileName: 'Bracket.dxf', openedContentHash: 'h1' },
    { sourceFileName: 'Shim-plate.dxf' },
  ];

  it('is the same only with the same name and the same bytes', () => {
    expect(findOpenDuplicate(tabs, 'Bracket.dxf', 'h1')).toEqual({ kind: 'same', index: 1 });
    expect(findOpenDuplicate(tabs, 'bracket.DXF', 'h1')).toEqual({ kind: 'same', index: 1 });
    expect(findOpenDuplicate(tabs, 'Other.dxf', 'h1')).toBeNull();
  });

  it('differs when the name matches but the bytes do not', () => {
    expect(findOpenDuplicate(tabs, 'Bracket.dxf', 'h2')).toEqual({ kind: 'differs', index: 1 });
  });

  it('cannot be decided without a fingerprint on either side', () => {
    expect(findOpenDuplicate(tabs, 'Bracket.dxf', null)).toEqual({ kind: 'unknown', index: 1 });
    expect(findOpenDuplicate(tabs, 'Shim-plate.dxf', 'h3')).toEqual({ kind: 'unknown', index: 2 });
  });

  it('prefers the tab with the same bytes when several tabs share the name', () => {
    const two: OpenedTabLike[] = [
      { sourceFileName: 'Bracket.dxf', openedContentHash: 'old' },
      { sourceFileName: 'Bracket.dxf', openedContentHash: 'h1' },
    ];
    expect(findOpenDuplicate(two, 'Bracket.dxf', 'h1')).toEqual({ kind: 'same', index: 1 });
  });

  it('never counts a new drawing that was never a file, whatever name it will be saved under', () => {
    const fresh: OpenedTabLike[] = [{ sourceFileName: 'Drawing1.f2d', newDrawing: true }];
    expect(findOpenDuplicate(fresh, 'Drawing1.f2d', 'h1')).toBeNull();
    expect(findOpenDuplicate(fresh, 'Drawing1.f2d', null)).toBeNull();
    // Once saved it is a file like any other.
    expect(findOpenDuplicate([{ sourceFileName: 'Drawing1.f2d' }], 'Drawing1.f2d', null)).toEqual({ kind: 'unknown', index: 0 });
  });

  it('never applies to templates, which make a new drawing each time', () => {
    expect(opensAsOwnTab('Title-block.dwt')).toBe(false);
    expect(opensAsOwnTab('Title-block.f2dt')).toBe(false);
    expect(findOpenDuplicate([{ sourceFileName: 'A3.dwt', openedContentHash: 'h' }], 'A3.dwt', 'h')).toBeNull();
    for (const name of ['a.dwg', 'a.dxf', 'a.f2d', 'a.pdf', 'a.ai', 'a.svg']) expect(opensAsOwnTab(name), name).toBe(true);
  });
});
