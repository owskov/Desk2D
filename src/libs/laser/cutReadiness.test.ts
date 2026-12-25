// Facit for kontrol-foer-eksport-laser-01: the Pre-Export Check, AUDIT and Laser Studio must agree on whether a file
// can be cut. Written before the fix and red on the old code (which called the cover plate below "no problems").
// Only public entry points that existed before the fix are used, so the same file runs against the old code.
import { describe, expect, it } from 'vitest';
import { getPreExportCheck, isPlotPrecheckIssue } from '@core/compareDataQa';
import { arc, circle, coverPlate, floorPlan, insert, line, makeDoc, rectLines } from '@core/cutPathCheck.fixtures';
import type { CadDocument, CadEntity } from '@core/types';
import { startCommand } from '../../engine/commandRunner';
import { getAiLaserPreset, prepareAiForLaser } from './aiToLaser';

const pre = (doc: CadDocument) => {
  const cats = getPreExportCheck(doc);
  const get = (key: string) => cats.find((c) => c.key === key);
  return { cats, get, count: (key: string) => get(key)?.count ?? 0 };
};

describe('Pre-Export Check uses the Laser Studio rules for open ends and double paths', () => {
  it('the cover plate (K4/K5) is not "no problems": 8 double paths, 0 open ends, and it is an issue', () => {
    const doc = coverPlate();
    const p = pre(doc);
    const dbl = p.get('doublePaths');
    expect(dbl?.count).toBe(8);
    expect(dbl?.informational).toBeFalsy();
    expect(isPlotPrecheckIssue(dbl!, doc)).toBe(true);
    // "Vis dem": every place is marked and the extra copies can be selected
    expect(dbl?.points?.length).toBe(8);
    expect(dbl?.entityIds?.length).toBeGreaterThan(0);
    expect(dbl?.action).toBe('laserStudio');
    // its outlines all close: Laser Studio's "17 open" are pieces it joins, not open ends
    expect(p.count('openEnds')).toBe(0);
  });

  it('gaps: up to 0.001 mm is closed, up to 0.5 mm one small gap (Laser Studio closes it), 1 mm two open ends', () => {
    const at = (g: number) => pre(makeDoc(rectLines(0, 0, 50, 30, g))).get('openEnds')!;
    expect(at(0.001).count).toBe(0);
    for (const g of [0.01, 0.1, 0.3, 0.5]) {
      const c = at(g);
      expect(c.count, `gap ${g}`).toBe(1);
      expect(c.explanation).toMatch(/Small gaps \(0\.001–0\.5 mm\): 1\. Laser Studio closes them/);
    }
    const open = at(1);
    expect(open.count).toBe(2);
    expect(open.explanation).toMatch(/Open ends: 2\./);
  });

  it('double paths: exact copy, partial overlap, arc on a circle, inside a block and on a non-printing layer; not on a hidden layer', () => {
    const rect = () => rectLines(0, 0, 50, 30);
    const cases: Array<[string, CadDocument, number]> = [
      ['exact copy', makeDoc([...rect(), line({ x: 0, y: 0 }, { x: 50, y: 0 })]), 1],
      ['partial overlap', makeDoc([...rect(), line({ x: 10, y: 0 }, { x: 30, y: 0 })]), 1],
      ['arc on circle', makeDoc([circle({ x: 0, y: 0 }, 10), arc({ x: 0, y: 0 }, 10, 0, Math.PI / 2)]), 1],
      ['in a block', makeDoc([insert('P', { x: 0, y: 0 })], [], { P: { name: 'P', basePoint: { x: 0, y: 0 }, entities: [...rectLines(0, 0, 50, 30, 0, '0'), line({ x: 0, y: 0 }, { x: 50, y: 0 }, '0')] } }), 1],
      ['non-printing layer', makeDoc([...rect(), line({ x: 0, y: 0 }, { x: 50, y: 0 }, 'NP')], [{ name: 'NP', printable: false }]), 1],
      ['hidden layer', makeDoc([...rect(), line({ x: 0, y: 0 }, { x: 50, y: 0 }, 'HID')], [{ name: 'HID', visible: false }]), 0],
      ['clean rectangle', makeDoc(rect()), 0],
    ];
    for (const [name, doc, n] of cases) expect(pre(doc).count('doublePaths'), name).toBe(n);
  });

  it('a floor plan with hundreds of open lines gives one note, not an error list', () => {
    const doc = floorPlan(300);
    const ends = pre(doc).get('openEnds')!;
    expect(ends.count).toBe(600);
    expect(ends.informational).toBe(true);
    expect(isPlotPrecheckIssue(ends, doc)).toBe(false);
    expect(ends.explanation).toMatch(/does not look like laser\/CNC work/);
  });

  it('a cut part with one open end is still an issue', () => {
    const doc = makeDoc([...rectLines(0, 0, 50, 30, 1), circle({ x: 25, y: 15 }, 5)]);
    const ends = pre(doc).get('openEnds')!;
    expect(ends.count).toBe(2);
    expect(ends.informational).toBeFalsy();
    expect(isPlotPrecheckIssue(ends, doc)).toBe(true);
  });
});

describe('AUDIT says that it checks the drawing data, not whether the file can be cut', () => {
  it('the cover plate audit points to PREEXPORTAUDIT and Laser Studio', () => {
    const logs = startCommand('AUDIT', coverPlate(), new Set()).logs ?? [];
    expect(logs.join('\n')).toMatch(/not whether it can be cut.*PREEXPORTAUDIT or Laser Studio/s);
  });
});

describe('Laser Studio warns about holes smaller than the sheet thickness', () => {
  const auto = getAiLaserPreset('auto');

  it('3 mm sheet: 8 holes Ø1.5 are counted with their size, kept and cut, and the file is not shown as ready without a warning', () => {
    const res = prepareAiForLaser(coverPlate(), { ...auto, sheetThicknessMm: 3 } as typeof auto);
    expect(res.stats.smallHolesCount).toBe(8);
    expect(res.stats.smallHoleSizesMm).toEqual([1.5]);
    expect(res.stats.holeLimitFrom).toBe('thickness');
    expect(res.warnings.join('\n')).toMatch(/8 holes are smaller than the 3 mm sheet thickness \(Ø1\.5 mm\)/);
    // never deleted: outer + window + 6 holes Ø12 + 8 holes Ø1.5
    expect(res.stats.cutCount).toBe(16);
  });

  it('the thickness set in the drawing (Properties › Cut list) is used when none is typed', () => {
    const doc = coverPlate();
    const first = doc.entities[0] as CadEntity & { cutListMeta?: Record<string, unknown> };
    first.cutListMeta = { thickness: 3 };
    const res = prepareAiForLaser(doc, auto);
    expect(res.stats.smallHolesCount).toBe(8);
    expect(res.stats.holeLimitMm).toBe(3);
  });

  it('no thickness: a clear 1 mm standard limit flags a Ø0.8 hole but not Ø1.5', () => {
    const doc = makeDoc([...rectLines(0, 0, 50, 30), circle({ x: 10, y: 10 }, 0.4), circle({ x: 30, y: 10 }, 0.75)]);
    const res = prepareAiForLaser(doc, auto);
    expect(res.stats.smallHolesCount).toBe(1);
    expect(res.stats.holeLimitFrom).toBe('standard');
    expect(res.warnings.join('\n')).toMatch(/1 hole is smaller than 1 mm \(Ø0\.8 mm\), the standard limit\. It is kept\. Enter the sheet thickness/);
    expect(res.stats.cutCount).toBe(3);
  });
});
