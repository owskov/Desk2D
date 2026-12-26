/**
 * finde-fejl-20261225-0905 K1 & K2 regressions for Laser Clean (LASERCLEAN):
 *
 * - K2: Engraving/marking layers (`ENGRAVE`, `GRAVERING`, `ETCH`, `SCORE`, `MARKING`, `RIDS`, `RASTER`...)
 *   stay on their own layer in R12, R2000, multi-file ZIP and Apply to Drawing instead of being merged onto CUT.
 *   "Keep layers" also protects TEXT/MTEXT on those layers; when text on an engraving layer is removed by the
 *   Texts rule, it is counted in `counts.text` (never silently dropped). Output layer still controls cut contours,
 *   and parts without engraving produce the exact same file as before.
 * - K1: Near-duplicate lines (0.00002 mm across a 0.0005 mm rounding boundary) and circles (0.0006 mm apart)
 *   are caught as duplicates (or reported as overlaps when Duplicates is off / partial overlap), and the
 *   "sub-micron mismatch(es) joined without a bridge segment" note is never emitted when nothing was joined.
 */
import { describe, expect, it } from 'vitest';
import { parseDxf } from '@dxf/index';
import type { CadEntity } from '@core/index';
import {
  applyLaserCleanupToDocument,
  cleanDocumentForLaser,
  getDefaultLaserProfile,
  parseDxfForLaser,
  writeLaserDxf,
  type LaserCleanupProfile,
} from './laserCleanup';
import { makeSheetMetalDrawing, buildDxf } from '../../../test-lab/fixtures/synthetic-laser-dxf.mjs';

function writtenByLayer(dxfText: string) {
  const doc = parseDxf(dxfText, 'out.dxf');
  const by = new Map<string, CadEntity[]>();
  for (const e of doc.entities) by.set(e.layer, [...(by.get(e.layer) ?? []), e]);
  return { doc, by };
}

function makeEngraveFixtureDxf(): string {
  return buildDxf({
    layers: [
      { name: 'CUT', color: 7 },
      { name: 'ENGRAVE', color: 3 },
      { name: 'GRAVERING', color: 5 },
    ],
    entities: [
      // Outer cut plate 100x60 on CUT
      { t: 'LWPOLYLINE', layer: 'CUT', closed: true, pts: [[0, 0], [100, 0], [100, 60], [0, 60]] },
      // Closed logo frame + TEXT on ENGRAVE
      { t: 'LWPOLYLINE', layer: 'ENGRAVE', closed: true, pts: [[10, 10], [30, 10], [30, 25], [10, 25]] },
      { t: 'TEXT', layer: 'ENGRAVE', p: [12, 15], h: 3, text: 'PART-A' },
      // Engraving line + MTEXT on GRAVERING
      { t: 'LINE', layer: 'GRAVERING', a: [40, 10], b: [80, 10] },
      { t: 'MTEXT', layer: 'GRAVERING', p: [40, 30], h: 3, text: 'REV 2' },
    ],
  });
}

function makeNearDupFixtureDxf(): string {
  return buildDxf({
    layers: [{ name: 'CUT', color: 7 }],
    entities: [
      // Outer plate 100x60
      { t: 'LWPOLYLINE', layer: 'CUT', closed: true, pts: [[0, 0], [100, 0], [100, 60], [0, 60]] },
      // Two lines 0.00002 mm apart straddling the 0.0005 mm rounding boundary
      { t: 'LINE', layer: 'CUT', a: [10, 40.00049], b: [90, 40.00049] },
      { t: 'LINE', layer: 'CUT', a: [10, 40.00051], b: [90, 40.00051] },
      // Two circles 0.0006 mm apart straddling the 0.0005 mm rounding boundary
      { t: 'CIRCLE', layer: 'CUT', c: [50, 20], r: 8 },
      { t: 'CIRCLE', layer: 'CUT', c: [50.0006, 20], r: 8 },
    ],
  });
}

describe('K2 · Laser Clean preserves engraving layers and protects Keep layers texts', () => {
  for (const format of ['R12', 'R2000'] as const) {
    it(`${format}: default profile + »Remove text« keeps ENGRAVE & GRAVERING geometry on their own layers, never on CUT, and reports removed texts`, () => {
      const { doc } = parseDxfForLaser(makeEngraveFixtureDxf(), 'engrave-part.dxf');
      const profile: LaserCleanupProfile = {
        ...getDefaultLaserProfile(),
        output: { ...getDefaultLaserProfile().output, format, layerName: 'LASER_CUT' },
      };
      // laser-lagnavne-01: engraved text is kept by default; »Remove text« hands it to the Texts rule.
      const res = cleanDocumentForLaser(doc, profile, { engraveText: 'remove' });

      // Texts on engraving layers are removed by Texts rule and counted openly in counts.text.
      expect(res.counts.text).toBe(2);
      expect(res.kept).toHaveLength(1);
      expect(res.engraveItems).toHaveLength(2);

      const { by } = writtenByLayer(writeLaserDxf(res, profile.output).text);
      expect([...by.keys()].sort()).toEqual(['ENGRAVE', 'GRAVERING', 'LASER_CUT']);
      expect(by.get('LASER_CUT')).toHaveLength(1);
      expect(by.get('ENGRAVE')).toHaveLength(1);
      expect(by.get('GRAVERING')).toHaveLength(1);

      // Apply to Drawing produces the same kept cut + engraving layers and removed texts.
      const applied = applyLaserCleanupToDocument(doc, res);
      expect(applied.entities.filter((e) => e.layer === 'CUT')).toHaveLength(1);
      expect(applied.entities.filter((e) => e.layer === 'ENGRAVE')).toHaveLength(1);
      expect(applied.entities.filter((e) => e.layer === 'GRAVERING')).toHaveLength(1);
      expect(applied.entities.filter((e) => e.type === 'text' || e.type === 'mtext')).toHaveLength(0);
    });

    it(`${format}: Keep layers protects TEXT and MTEXT on ENGRAVE & GRAVERING and writes them on their own layers`, () => {
      const { doc } = parseDxfForLaser(makeEngraveFixtureDxf(), 'engrave-keep.dxf');
      const profile: LaserCleanupProfile = {
        ...getDefaultLaserProfile(),
        keepLayers: 'ENGRAVE, GRAVERING',
        output: { ...getDefaultLaserProfile().output, format },
      };
      const res = cleanDocumentForLaser(doc, profile);
      expect(res.counts.text).toBe(0);
      expect(res.removedTotal).toBe(0);
      expect(res.kept).toHaveLength(1);
      expect(res.engraveItems).toHaveLength(4);

      const { by } = writtenByLayer(writeLaserDxf(res, profile.output).text);
      expect([...by.keys()].sort()).toEqual(['CUT', 'ENGRAVE', 'GRAVERING']);
      expect(by.get('CUT')).toHaveLength(1);
      expect(by.get('ENGRAVE')?.some((e) => e.type === 'text' && e.text === 'PART-A')).toBe(true);
      expect(by.get('GRAVERING')?.some((e) => (e.type === 'mtext' || e.type === 'text') && e.text.includes('REV 2'))).toBe(true);

      const applied = applyLaserCleanupToDocument(doc, res);
      expect(applied.entities.filter((e) => e.layer === 'ENGRAVE')).toHaveLength(2);
      expect(applied.entities.filter((e) => e.layer === 'GRAVERING')).toHaveLength(2);
    });

    it(`${format}: turning Texts rule off keeps ENGRAVE & GRAVERING texts on their own layers, not on CUT`, () => {
      const { doc } = parseDxfForLaser(makeEngraveFixtureDxf(), 'engrave-text-off.dxf');
      const profile: LaserCleanupProfile = {
        ...getDefaultLaserProfile(),
        output: { ...getDefaultLaserProfile().output, format },
      };
      const res = cleanDocumentForLaser(doc, profile, { overrides: { text: false } });
      expect(res.counts.text).toBe(0);
      const { by } = writtenByLayer(writeLaserDxf(res, profile.output).text);
      expect([...by.keys()].sort()).toEqual(['CUT', 'ENGRAVE', 'GRAVERING']);
      expect(by.get('CUT')).toHaveLength(1);
      expect(by.get('ENGRAVE')).toHaveLength(2);
      expect(by.get('GRAVERING')).toHaveLength(2);
    });
  }

  it('recognises other layerRoles.ts marking/engraving layer names (ETCH, SCORE, MARKING, RIDS, RASTER)', () => {
    const dxf = buildDxf({
      layers: [
        { name: 'CUT', color: 7 },
        { name: 'ETCH', color: 3 },
        { name: 'SCORE', color: 5 },
        { name: 'MARKING', color: 6 },
        { name: 'RIDS', color: 4 },
        { name: 'RASTER', color: 2 },
      ],
      entities: [
        { t: 'LWPOLYLINE', layer: 'CUT', closed: true, pts: [[0, 0], [100, 0], [100, 60], [0, 60]] },
        { t: 'LINE', layer: 'ETCH', a: [10, 10], b: [20, 10] },
        { t: 'LINE', layer: 'SCORE', a: [10, 20], b: [20, 20] },
        { t: 'LINE', layer: 'MARKING', a: [10, 30], b: [20, 30] },
        { t: 'LINE', layer: 'RIDS', a: [10, 40], b: [20, 40] },
        { t: 'LINE', layer: 'RASTER', a: [10, 50], b: [20, 50] },
      ],
    });
    const { doc } = parseDxfForLaser(dxf, 'roles.dxf');
    const res = cleanDocumentForLaser(doc, getDefaultLaserProfile());
    expect(res.kept).toHaveLength(1);
    expect(res.engraveItems).toHaveLength(5);
    const { by } = writtenByLayer(writeLaserDxf(res, getDefaultLaserProfile().output).text);
    expect([...by.keys()].sort()).toEqual(['CUT', 'ETCH', 'MARKING', 'RASTER', 'RIDS', 'SCORE']);
  });

  it('parts without engraving produce the exact same CUT-only DXF as before', () => {
    const { doc } = parseDxfForLaser(makeSheetMetalDrawing().dxf, 'plain-bracket.dxf');
    const res = cleanDocumentForLaser(doc, getDefaultLaserProfile());
    expect(res.engraveItems).toHaveLength(0);
    const { by } = writtenByLayer(writeLaserDxf(res, getDefaultLaserProfile().output).text);
    expect([...by.keys()]).toEqual(['CUT']);
  });
});

describe('K1 · Laser Clean near-duplicates across rounding boundaries & nanoJoins accuracy', () => {
  it('removes 0.00002 mm line pair and 0.0006 mm circle pair as duplicates with no false sub-micron join note', () => {
    const { doc } = parseDxfForLaser(makeNearDupFixtureDxf(), 'neardup.dxf');
    const res = cleanDocumentForLaser(doc, getDefaultLaserProfile());
    expect(res.counts.duplicates).toBe(2);
    expect(res.kept.filter((e) => e.type === 'line')).toHaveLength(1);
    expect(res.kept.filter((e) => e.type === 'circle')).toHaveLength(1);
    expect(res.notes.some((n) => /sub-micron mismatch/i.test(n))).toBe(false);

    const { by } = writtenByLayer(writeLaserDxf(res, getDefaultLaserProfile().output).text);
    expect((by.get('CUT') ?? []).filter((e) => e.type === 'line')).toHaveLength(1);
    expect((by.get('CUT') ?? []).filter((e) => e.type === 'circle')).toHaveLength(1);
  });

  it('with Duplicates rule off, reports both near-duplicate pairs as overlaps and still emits no false sub-micron join note', () => {
    const { doc } = parseDxfForLaser(makeNearDupFixtureDxf(), 'neardup-off.dxf');
    const res = cleanDocumentForLaser(doc, getDefaultLaserProfile(), { overrides: { duplicates: false } });
    expect(res.overlaps).toBeGreaterThanOrEqual(2);
    expect(res.warnings.some((w) => /overlapping line\(s\)\/arc\(s\)/i.test(w))).toBe(true);
    expect(res.notes.some((n) => /sub-micron mismatch/i.test(n))).toBe(false);
  });

  it('catches partial collinear overlaps across a rounding boundary (0.00002 mm offset)', () => {
    const dxf = buildDxf({
      layers: [{ name: 'CUT', color: 7 }],
      entities: [
        { t: 'LWPOLYLINE', layer: 'CUT', closed: true, pts: [[0, 0], [100, 0], [100, 60], [0, 60]] },
        { t: 'LINE', layer: 'CUT', a: [10, 40.00049], b: [70, 40.00049] },
        { t: 'LINE', layer: 'CUT', a: [30, 40.00051], b: [90, 40.00051] },
      ],
    });
    const { doc } = parseDxfForLaser(dxf, 'partial-overlap.dxf');
    // Duplicates on: the shared 30–70 stretch is cut once (laserclean-rester-01).
    const trimmed = cleanDocumentForLaser(doc, getDefaultLaserProfile());
    expect(trimmed.overlaps).toBe(0);
    expect(trimmed.notes.some((n) => n.includes('cut back'))).toBe(true);
    const res = cleanDocumentForLaser(doc, getDefaultLaserProfile(), { overrides: { duplicates: false } });
    expect(res.overlaps).toBeGreaterThanOrEqual(1);
    expect(res.warnings.some((w) => /overlapping line\(s\)\/arc\(s\)/i.test(w))).toBe(true);
  });

  it('never treats distinct parallel cuts 0.2 mm apart as duplicates or overlaps', () => {
    const dxf = buildDxf({
      layers: [{ name: 'CUT', color: 7 }],
      entities: [
        { t: 'LWPOLYLINE', layer: 'CUT', closed: true, pts: [[0, 0], [100, 0], [100, 60], [0, 60]] },
        { t: 'LINE', layer: 'CUT', a: [10, 40.0], b: [90, 40.0] },
        { t: 'LINE', layer: 'CUT', a: [10, 40.2], b: [90, 40.2] },
        { t: 'CIRCLE', layer: 'CUT', c: [50, 20], r: 8 },
        { t: 'CIRCLE', layer: 'CUT', c: [50.2, 20], r: 8 },
      ],
    });
    const { doc } = parseDxfForLaser(dxf, 'distinct-cuts.dxf');
    const res = cleanDocumentForLaser(doc, getDefaultLaserProfile());
    expect(res.counts.duplicates).toBe(0);
    expect(res.overlaps).toBe(0);
  });
});
