import { describe, expect, it } from 'vitest';
import { createBlankDocument, getToleranceDisplayRows, makeBaseProps, type CadDocument, type ToleranceEntity } from '@core/index';
import { toleranceFrameText } from '@core/gdtFrameText';
import { parseDxf } from '@dxf/parser';
import { serializeDrawingDwg } from '@export/drawingDwg';
import { writeDxf } from '@dxf/writer';
import { parseDwg, writeDwgR2000WithReport } from './index';

// dwg-tolerance: a GD&T feature control frame is saved as a real TOLERANCE in DWG R2000, like in DXF, so the frame,
// its symbols, its rotation and its dimension style come back, never as the text "[concentricity|1|2|||]".
// Set DESK2D_DWG_TEST_OUT=<dir> to keep the files for a check in another CAD program's console.
const OUT_DIR = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.DESK2D_DWG_TEST_OUT;
async function keep(name: string, data: Uint8Array | string): Promise<void> {
  if (!OUT_DIR) return;
  const fsModName = 'node:fs';
  const fs = (await import(/* @vite-ignore */ fsModName)) as {
    mkdirSync: (p: string, o: { recursive: boolean }) => void;
    writeFileSync: (p: string, d: Uint8Array | string) => void;
  };
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(`${OUT_DIR.replace(/[\\/]+$/, '')}/${name}`, data);
}

function frames(): CadDocument {
  const doc = createBlankDocument('Frames');
  doc.dimStyles = [{ ...doc.dimStyle, name: 'MECH', textHeight: 5 }];
  const base = (id: string) => ({ ...makeBaseProps(doc), id, layer: '0' });
  const t = (e: Omit<ToleranceEntity, 'type' | keyof ReturnType<typeof base>> & { id: string }): ToleranceEntity =>
    ({ ...base(e.id), type: 'tolerance', ...e }) as ToleranceEntity;
  doc.entities = [
    // As read from a DWG: concentricity, 1, datum 2, with the file's empty cells kept.
    t({ id: 'conc', position: { x: 10, y: 20 }, height: 2.5, symbol: 'concentricity', diameterSymbol: false, toleranceValue: '1',
      materialCondition: '', datum1: '2', rawRows: [['◎', '1', '2', '', '', '']] }),
    // Position ⌀0.25 Ⓜ to A B C, a second row, turned 30°, in the drawing's own MECH style.
    t({ id: 'pos', position: { x: 100, y: 50 }, height: 3.5, symbol: 'position', diameterSymbol: true, toleranceValue: '0.25',
      materialCondition: 'M', datum1: 'A', datum2: 'B', datum3: 'C', extraRows: ['⊥|0.1|A'], rotation: Math.PI / 6, styleName: 'MECH' }),
  ];
  return doc;
}

const tolerances = (doc: CadDocument) => doc.entities.filter((e): e is ToleranceEntity => e.type === 'tolerance');

function expectSameFrames(back: ToleranceEntity[], original: ToleranceEntity[]): void {
  expect(back).toHaveLength(original.length);
  for (const want of original) {
    const got = back.find((e) => Math.hypot(e.position.x - want.position.x, e.position.y - want.position.y) < 1e-6);
    expect(got, `frame at ${want.position.x},${want.position.y}`).toBeTruthy();
    expect(getToleranceDisplayRows(got!)).toEqual(getToleranceDisplayRows(want));
    expect(got!.rotation ?? 0).toBeCloseTo(want.rotation ?? 0, 9);
    expect(got!.height).toBeCloseTo(want.height, 9);
    expect(got!.styleName?.toUpperCase()).toBe(want.styleName?.toUpperCase());
  }
}

describe('TOLERANCE in DWG R2000 (dwg-tolerance)', () => {
  it('is written as its own object, not as simplified text, and comes back with frame, symbols, rotation and style', async () => {
    const doc = frames();
    const report = writeDwgR2000WithReport(doc);
    await keep('tolerance-frames.dwg', report.bytes);
    expect(report.simplified.tolerance).toBeUndefined();
    // The save notice no longer says the frames were simplified.
    expect(serializeDrawingDwg(doc).notices.join(' ')).not.toMatch(/tolerance/i);
    const back = (await parseDwg(report.bytes, 'tolerance-frames.dwg')).doc;
    expect(back.entities.filter((e) => e.type === 'text' || e.type === 'mtext')).toHaveLength(0);
    expectSameFrames(tolerances(back), tolerances(doc));
  });

  it('is written the same way in DXF, with the style it came with', async () => {
    const doc = frames();
    const dxf = writeDxf(doc);
    await keep('tolerance-frames.dxf', dxf);
    expect(dxf).toContain('{\\Fgdt;r}%%v1%%v2%%v%%v%%v');
    expect(dxf).toMatch(/AcDbFcf\r?\n\s*3\r?\nMECH\r?\n/);
    expectSameFrames(tolerances(parseDxf(dxf, 'tolerance-frames.dxf')), tolerances(doc));
  });

  it('keeps the style through DWG → DXF → DWG', async () => {
    const once = (await parseDwg(writeDwgR2000WithReport(frames()).bytes, 'a.dwg')).doc;
    const twice = parseDxf(writeDxf(once), 'b.dxf');
    const thrice = (await parseDwg(writeDwgR2000WithReport(twice).bytes, 'c.dwg')).doc;
    expectSameFrames(tolerances(thrice), tolerances(frames()));
  });

  it('splits rows with the line break itself in DWG and with ^J in DXF', () => {
    // AutoCAD shows a literal `^J` stored in a DWG as one long row; in DXF `^J` is how a line break is written.
    const pos = tolerances(frames()).find((e) => e.id === 'pos')!;
    const rows = '{\\Fgdt;j}%%v{\\Fgdt;n}0.25{\\Fgdt;m}%%vA%%vB%%vC#{\\Fgdt;b}%%v0.1%%vA';
    expect(toleranceFrameText(pos, (ch) => ch, '\n')).toBe(rows.replace('#', '\n'));
    expect(toleranceFrameText(pos, (ch) => ch, '^J')).toBe(rows.replace('#', '^J'));
  });
});
