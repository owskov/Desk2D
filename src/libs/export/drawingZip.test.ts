import { describe, expect, it } from 'vitest';
import { createBlankDocument, createFloorPlanSample } from '@core/index';
import { buildSaveAllArtifacts, buildSaveAllZip } from './batchFileOps';
import { DrawingZipError, isUnsafeZipPath, MAX_DRAWING_ZIP_UNPACKED_BYTES, readDrawingZip } from './drawingZip';
import { createZipArchive } from './zipPackager';
import { commandHistoryLine } from '@core/commandDisplay';
import { loadAppLanguage, APP_LANGUAGES } from '@core/i18n';

const enc = new TextEncoder();

function problemOf(bytes: Uint8Array): string {
  try {
    readDrawingZip(bytes);
    return 'opened';
  } catch (err) {
    return err instanceof DrawingZipError ? err.problem : `other: ${(err as Error).message}`;
  }
}

/** A ZIP whose second entry has exactly `name` (the app's own ZIP writer cleans names, as it should). */
function zipWithRawName(name: string): Uint8Array {
  const placeholder = 'q'.repeat(name.length);
  const zip = createZipArchive([{ name: 'ok.dxf', data: enc.encode('x') }, { name: placeholder, data: enc.encode('x') }]);
  const from = enc.encode(placeholder);
  const to = enc.encode(name);
  expect(to.length).toBe(from.length);
  for (let i = 0; i + from.length <= zip.length; i++) {
    if (from.every((b, k) => zip[i + k] === b)) zip.set(to, i);
  }
  return zip;
}

/** Offsets of every central-directory header in a ZIP made by createZipArchive. */
function centralHeaders(zip: Uint8Array): number[] {
  const dv = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const out: number[] = [];
  for (let i = 0; i + 4 <= zip.length; i++) if (dv.getUint32(i, true) === 0x02014b50) out.push(i);
  return out;
}

describe('opening a ZIP of drawings (skabelon-indgange-01)', () => {
  it('opens the drawings of the ZIP Save All makes, in order, and leaves out everything else', () => {
    const tabs = [
      { doc: { ...createFloorPlanSample(), name: 'Plan' }, sourceFileName: 'Plan.f2d', dirty: true },
      { doc: createBlankDocument('Plate', 'mm'), sourceFileName: 'Plate.dxf', dirty: true },
    ];
    const zip = buildSaveAllZip(buildSaveAllArtifacts(tabs, 'f2d'));
    const { drawings, skipped } = readDrawingZip(zip.bytes);
    expect(drawings.map((d) => d.name)).toEqual(['Plan.f2d', 'Plate.dxf']);
    expect(new TextDecoder().decode(drawings[1].bytes)).toContain('SECTION');
    expect(skipped).toEqual([]);

    const mixed = createZipArchive([
      { name: 'notes.txt', data: enc.encode('hello') },
      { name: 'run.exe', data: enc.encode('MZ') },
      { name: 'sub/Part.dwg', data: enc.encode('AC1015') },
    ]);
    const res = readDrawingZip(mixed);
    expect(res.drawings.map((d) => d.name)).toEqual(['Part.dwg']);
    expect(res.skipped).toEqual(['notes.txt', 'run.exe']);
  });

  it('refuses a damaged, password-protected, very large or unsafe ZIP before opening anything', () => {
    const good = createZipArchive([{ name: 'a.dxf', data: enc.encode('0\nSECTION\n0\nEOF\n') }]);
    expect(problemOf(good)).toBe('opened');

    expect(problemOf(good.subarray(0, good.length - 30))).toBe('corrupt');
    expect(problemOf(enc.encode('not a zip at all, just text'))).toBe('corrupt');
    const flipped = new Uint8Array(good);
    flipped[40] ^= 0xff; // inside the stored data: the CRC-32 no longer matches
    expect(problemOf(flipped)).toBe('corrupt');

    const locked = new Uint8Array(good);
    const [cd] = centralHeaders(locked);
    locked[cd + 8] |= 0x01;
    expect(problemOf(locked)).toBe('encrypted');

    const huge = new Uint8Array(good);
    new DataView(huge.buffer).setUint32(cd + 24, MAX_DRAWING_ZIP_UNPACKED_BYTES + 1, true);
    expect(problemOf(huge)).toBe('unpacked-too-large');

    for (const name of ['../evil.dxf', 'a/../../evil.dxf', '/etc/evil.dxf', '\\evil.dxf', 'C:/evil.dxf', 'sub\\..\\..\\evil.dxf']) {
      expect(isUnsafeZipPath(name)).toBe(true);
      expect(problemOf(zipWithRawName(name))).toBe('unsafe-path');
    }
    expect(isUnsafeZipPath('sub/ok..dxf')).toBe(false);

    expect(problemOf(createZipArchive([{ name: 'readme.txt', data: enc.encode('x') }]))).toBe('no-drawings');
  });

  it('adds up the unpacked size of all drawings in bytes: 402,653,184 together is read, one byte more is refused (#315)', () => {
    expect(MAX_DRAWING_ZIP_UNPACKED_BYTES).toBe(402_653_184);
    const two = createZipArchive([
      { name: 'a.dxf', data: enc.encode('0\nEOF\n') },
      { name: 'notes.txt', data: enc.encode('not counted') },
      { name: 'b.f2d', data: enc.encode('{}') },
    ]);
    const declare = (first: number, second: number) => {
      const zip = new Uint8Array(two);
      const dv = new DataView(zip.buffer);
      const [a, , b] = centralHeaders(zip);
      dv.setUint32(a + 24, first, true);
      dv.setUint32(b + 24, second, true);
      return problemOf(zip);
    };
    const half = MAX_DRAWING_ZIP_UNPACKED_BYTES / 2;
    // At the limit the sizes pass; the made-up sizes then no longer match the data, so nothing opens either way.
    expect(declare(half, half)).toBe('corrupt');
    expect(declare(half, half + 1)).toBe('unpacked-too-large');
    expect(declare(MAX_DRAWING_ZIP_UNPACKED_BYTES, 0)).toBe('corrupt');
    expect(declare(MAX_DRAWING_ZIP_UNPACKED_BYTES + 1, 0)).toBe('unpacked-too-large');
    expect(declare(0xffffffff, 0)).toBe('unpacked-too-large');
  });

  it('Save All copies an unchanged drawing byte for byte and writes only the changed ones', () => {
    const original = enc.encode('0\nSECTION\n2\nHEADER\n9\n$ACADVER\n1\nAC1009\n0\nENDSEC\n0\nEOF\n');
    const tabs = [
      { doc: { ...createFloorPlanSample(), name: 'Plan' }, sourceFileName: 'Plan.f2d', dirty: true },
      { doc: createBlankDocument('Plate', 'mm'), sourceFileName: 'Plate.dxf', dirty: false, unchangedBytes: original },
      // A changed drawing never uses the bytes it was opened from.
      { doc: createBlankDocument('Edited', 'mm'), sourceFileName: 'Edited.dxf', dirty: true, unchangedBytes: original },
      // An opened SVG is saved as a drawing, never as the SVG bytes under a drawing name.
      { doc: createBlankDocument('Logo', 'mm'), sourceFileName: 'Logo.svg', dirty: false, unchangedBytes: enc.encode('<svg/>') },
    ];
    const artifacts = buildSaveAllArtifacts(tabs, 'f2d');
    expect(artifacts.map((a) => [a.fileName, Boolean(a.unchanged)])).toEqual([
      ['Plan.f2d', false], ['Plate.dxf', true], ['Edited.dxf', false], ['Logo.f2d', false],
    ]);
    expect(artifacts[1].bytes).toBe(original);
    expect(artifacts[1].notices).toEqual([]);
    expect(new TextDecoder().decode(artifacts[2].bytes)).not.toContain('AC1009');
    const back = readDrawingZip(buildSaveAllZip(artifacts).bytes);
    expect(Array.from(back.drawings[1].bytes)).toEqual(Array.from(original));
  });

  it('the Save All lines that name the files are translated in every language', async () => {
    for (const { code: lang } of APP_LANGUAGES) {
      await loadAppLanguage(lang);
      if (lang === 'en') continue;
      for (const line of ['SAVEALL: Files: Plan.f2d, Plate.dxf.', 'SAVEALL: Unchanged, copied as opened: Plate.dxf.']) {
        const shown = commandHistoryLine(line, lang);
        expect(shown, `${lang}: ${line}`).not.toBe(line);
        expect(shown).toContain('Plate.dxf');
      }
    }
  });
});
