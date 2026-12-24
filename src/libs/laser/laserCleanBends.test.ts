/**
 * Bend lines the user keeps are never cut (finde-ux-20261224-1600 K1).
 *
 * With »Bend lines« cleared under Remove, or with the bend layer under »Keep layers«, the bend lines used to land on
 * the cut layer and were cut through. They now stay on their own layer, outside the cut contours, the counts and the
 * written cut layer. Lines that cannot be told apart (a closed shape or an arc on a bend layer) need the user's choice.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { loadAppLanguage } from '../core/i18n';
import { commandHistoryLine } from '../core/commandDisplay';
import { laserCleanApplySummary, parseLaserCleanApplySummary } from './laserCleanSummary';
import { laserCleanMessage } from './laserCleanText';
import { parseDxf } from '@dxf/index';
import type { CadEntity } from '@core/index';
import {
  applyLaserCleanupToDocument,
  cleanDocumentForLaser,
  getDefaultLaserProfile,
  parseDxfForLaser,
  writeLaserDxf,
  type LaserCleanupOptions,
  type LaserCleanupProfile,
} from './laserCleanup';
import { buildDxf } from '../../../test-lab/fixtures/synthetic-laser-dxf.mjs';

/** A 200 × 100 plate drawn as 4 loose lines on KONTUR, with two bend lines on BEND running edge to edge. */
function plate(bendLayer = 'BEND', extra: object[] = []): string {
  return buildDxf({
    layers: [{ name: 'KONTUR', color: 7 }, { name: bendLayer, color: 3 }],
    ltypes: ['DASHED'],
    entities: [
      { t: 'LINE', layer: 'KONTUR', a: [0, 0], b: [200, 0] },
      { t: 'LINE', layer: 'KONTUR', a: [200, 0], b: [200, 100] },
      { t: 'LINE', layer: 'KONTUR', a: [200, 100], b: [0, 100] },
      { t: 'LINE', layer: 'KONTUR', a: [0, 100], b: [0, 0] },
      { t: 'CIRCLE', layer: 'KONTUR', c: [30, 50], r: 5 },
      { t: 'LINE', layer: bendLayer, a: [70, 0], b: [70, 100] },
      { t: 'LINE', layer: bendLayer, a: [140, 0], b: [140, 100] },
      ...extra,
    ],
  });
}

function run(dxf: string, patch: Partial<LaserCleanupProfile> = {}, overrides?: Record<string, boolean>, options: LaserCleanupOptions = {}) {
  const { doc } = parseDxfForLaser(dxf, 'plate.dxf');
  const profile = { ...getDefaultLaserProfile(), ...patch };
  return { doc, profile, res: cleanDocumentForLaser(doc, profile, { overrides, ...options }) };
}

const isBendLine = (e: CadEntity) => e.type === 'line' && Math.abs(e.p1.x - e.p2.x) < 1e-9 && (Math.abs(e.p1.x - 70) < 1e-9 || Math.abs(e.p1.x - 140) < 1e-9);

/** Entities of the written file by layer. */
function writtenLayers(text: string): Map<string, CadEntity[]> {
  const doc = parseDxf(text, 'out.dxf');
  const by = new Map<string, CadEntity[]>();
  for (const e of doc.entities) by.set(e.layer, [...(by.get(e.layer) ?? []), e]);
  return by;
}

describe('Laser Clean keeps bend lines off the cut layer', () => {
  for (const [name, patch, overrides] of [
    ['»Bend lines« cleared under Remove', {}, { bend: false }],
    ['»Keep layers: BEND«', { keepLayers: 'BEND' }, undefined],
  ] as const) {
    it(`${name}: the bend lines are bend lines, not cut objects or open contours`, () => {
      const { res } = run(plate(), patch, overrides);
      expect(res.kept.some(isBendLine)).toBe(false);
      expect(res.bendLines.map((b) => b.layer)).toEqual(['BEND', 'BEND']);
      expect(res.bendLines.every((b) => isBendLine(b.entity))).toBe(true);
      // The outline and the hole: 2 closed contours, nothing open, nothing joined with a bend line.
      expect(res.kept).toHaveLength(2);
      expect(res.closedContours).toBe(2);
      expect(res.openContours).toBe(0);
      expect(res.warnings.some((w) => w.includes('open contour'))).toBe(false);
      expect(res.counts.bend).toBe(0);
      expect(res.preview.after.find((p) => p.cat === 'bend')?.d).toBeTruthy();
      expect(res.uncertainBends).toHaveLength(0);
    });

    for (const format of ['R12', 'R2000'] as const) {
      it(`${name}: the ${format} file has the bend lines on BEND and only the cut on CUT`, () => {
        const { res, profile } = run(plate(), patch, overrides);
        const { text } = writeLaserDxf(res, { ...profile.output, format });
        const layers = writtenLayers(text);
        expect([...layers.keys()].sort()).toEqual(['BEND', 'CUT']);
        expect(layers.get('BEND')?.every(isBendLine)).toBe(true);
        expect(layers.get('BEND')).toHaveLength(2);
        expect(layers.get('CUT')?.some(isBendLine)).toBe(false);
        expect(layers.get('CUT')).toHaveLength(2);
        // A layer table record of its own, so the cutting program can switch the layer off.
        expect(text).toMatch(/\n\s*0\r?\nLAYER\r?(?:(?!\n\s*0\r?\n)[\s\S])*?(?:^|\n) *2\r?\nBEND\r?\n/m);
      });
    }
  }

  it('the bend rule on still removes the bend lines (default unchanged)', () => {
    const { res, profile } = run(plate());
    expect(res.counts.bend).toBe(2);
    expect(res.bendLines).toHaveLength(0);
    expect([...writtenLayers(writeLaserDxf(res, profile.output).text).keys()]).toEqual(['CUT']);
  });

  it('a kept bend layer keeps its own name (BUKKELINJER)', () => {
    const { res, profile } = run(plate('BUKKELINJER'), {}, { bend: false });
    expect(res.bendLines.map((b) => b.layer)).toEqual(['BUKKELINJER', 'BUKKELINJER']);
    expect([...writtenLayers(writeLaserDxf(res, profile.output).text).keys()].sort()).toEqual(['BUKKELINJER', 'CUT']);
  });

  it('a dashed edge-to-edge line on layer 0 goes to BEND when the bend rule is off', () => {
    const dxf = buildDxf({
      ltypes: ['DASHED'],
      entities: [
        { t: 'LWPOLYLINE', layer: '0', closed: true, pts: [[0, 0], [100, 0], [100, 50], [0, 50]] },
        { t: 'LINE', layer: '0', ltype: 'DASHED', a: [50, 0], b: [50, 50] },
      ],
    });
    const { res, profile } = run(dxf, {}, { bend: false });
    expect(res.kept).toHaveLength(1);
    expect(res.bendLines.map((b) => b.layer)).toEqual(['BEND']);
    expect(writtenLayers(writeLaserDxf(res, profile.output).text).get('BEND')).toHaveLength(1);
  });

  it('never writes the bend lines on the cut layer, even when the cut layer is called BEND', () => {
    const { res, profile } = run(plate(), {}, { bend: false });
    const layers = writtenLayers(writeLaserDxf(res, { ...profile.output, layerName: 'BEND', format: 'R2000' }).text);
    expect(layers.get('BEND')?.some(isBendLine)).toBe(false);
    expect([...layers.keys()].sort()).toEqual(['BEND', 'BEND_LINES']);
  });

  it('gives the bend layer a colour other than the cut colour', () => {
    const { res, profile } = run(plate(), {}, { bend: false });
    const text = writeLaserDxf(res, { ...profile.output, colorAci: 3 }).text;
    expect(text).toMatch(/\n\s*2\r?\nBEND\r?\n\s*70\r?\n0\r?\n\s*62\r?\n1\r?\n/);
  });

  it('Apply to Drawing keeps the bend lines on their own layer and never joins them into the outline', () => {
    const dxf = buildDxf({
      layers: [{ name: 'KONTUR', color: 7 }],
      ltypes: ['DASHED'],
      entities: [
        { t: 'LINE', layer: 'KONTUR', a: [0, 0], b: [100, 0] },
        { t: 'LINE', layer: 'KONTUR', a: [100, 0], b: [100, 50] },
        { t: 'LINE', layer: 'KONTUR', a: [100, 50], b: [0, 50] },
        { t: 'LINE', layer: 'KONTUR', a: [0, 50], b: [0, 0] },
        { t: 'LINE', layer: '0', ltype: 'DASHED', a: [50, 0], b: [50, 50] },
      ],
    });
    const { doc, res } = run(dxf, {}, { bend: false });
    const out = applyLaserCleanupToDocument(doc, res);
    const bend = out.entities.filter((e) => e.type === 'line' && e.p1.x === 50 && e.p2.x === 50);
    expect(bend).toHaveLength(1);
    expect(bend[0].layer).toBe('BEND');
    expect(out.layers.some((l) => l.name === 'BEND')).toBe(true);
    // The outline is one closed polyline without the bend line.
    const poly = out.entities.filter((e) => e.type === 'polyline');
    expect(poly).toHaveLength(1);
    expect(poly[0].type === 'polyline' && poly[0].closed && poly[0].vertices.length).toBe(4);
  });

  describe('a line that cannot be told apart as bend or cut', () => {
    const withCircle = () => plate('BEND', [{ t: 'CIRCLE', layer: 'BEND', c: [170, 50], r: 8 }]);

    it('is reported and kept out of the cut until the user chooses', () => {
      const { res, profile } = run(withCircle(), {}, { bend: false });
      expect(res.uncertainBends).toHaveLength(1);
      expect(res.uncertainBends[0].type).toBe('circle');
      expect(res.uncertainChoice).toBeNull();
      expect(res.kept.some((e) => e.type === 'circle' && e.radius === 8)).toBe(false);
      expect(res.warnings.some((w) => w.startsWith('1 object(s) on a bend layer'))).toBe(true);
      const layers = writtenLayers(writeLaserDxf(res, profile.output).text);
      expect(layers.get('CUT')?.some((e) => e.type === 'circle' && e.radius === 8)).toBe(false);
    });

    it('»Cut them« puts it in the cut, »Bend lines« keeps it on BEND', () => {
      const cut = run(withCircle(), {}, { bend: false }, { uncertainBends: 'cut' }).res;
      expect(cut.uncertainChoice).toBe('cut');
      expect(cut.kept.some((e) => e.type === 'circle' && e.radius === 8)).toBe(true);
      expect(cut.bendLines).toHaveLength(2);
      const bend = run(withCircle(), {}, { bend: false }, { uncertainBends: 'bend' }).res;
      expect(bend.uncertainChoice).toBe('bend');
      expect(bend.kept.some((e) => e.type === 'circle' && e.radius === 8)).toBe(false);
      expect(bend.bendLines).toHaveLength(3);
      expect(bend.warnings.some((w) => w.includes('on a bend layer'))).toBe(false);
    });

    it('does not ask when the bend rule removes the bend layer anyway', () => {
      expect(run(withCircle()).res.uncertainBends).toHaveLength(0);
    });

    it('counts only the decided bend lines while the question is open', () => {
      const { res } = run(withCircle(), {}, { bend: false });
      expect(res.notes).toContain('2 bend line(s) kept on their own layer (BEND) — not cut.');
      const bend = run(withCircle(), {}, { bend: false }, { uncertainBends: 'bend' }).res;
      expect(bend.notes).toContain('3 bend line(s) kept on their own layer (BEND) — not cut.');
    });

    describe('on a dashed bend layer (User Test R1 F1)', () => {
      /** BUKKELINJER drawn with a dashed linetype by layer, red like the cut, with a half-circle arc on it. */
      const dashed = () => {
        const dxf = buildDxf({
          layers: [{ name: 'SKAER', color: 1 }, { name: 'BUKKELINJER', color: 1, ltype: 'DASHED' }],
          ltypes: ['DASHED'],
          entities: [
            { t: 'LINE', layer: 'SKAER', a: [0, 0], b: [250, 0] },
            { t: 'LINE', layer: 'SKAER', a: [250, 0], b: [250, 120] },
            { t: 'LINE', layer: 'SKAER', a: [250, 120], b: [0, 120] },
            { t: 'LINE', layer: 'SKAER', a: [0, 120], b: [0, 0] },
            { t: 'CIRCLE', layer: 'SKAER', c: [40, 60], r: 6 },
            { t: 'LINE', layer: 'BUKKELINJER', a: [90, 0], b: [90, 120] },
            { t: 'LINE', layer: 'BUKKELINJER', a: [180, 10], b: [180, 110] },
            { t: 'ARC', layer: 'BUKKELINJER', c: [220, 60], r: 10, s: 0, e: 180 },
          ],
        });
        return dxf;
      };

      it('asks about the arc instead of removing it as a hidden line', () => {
        const { res } = run(dashed(), {}, { bend: false });
        expect(res.counts.construction).toBe(0);
        expect(res.uncertainBends.map((e) => e.type)).toEqual(['arc']);
        expect(res.warnings.some((w) => w.startsWith('1 object(s) on a bend layer'))).toBe(true);
      });

      it('keeps a dashed bend line that stops short of the outline as a bend line', () => {
        const { res } = run(dashed(), {}, { bend: false }, { uncertainBends: 'bend' });
        expect(res.bendLines.map((b) => [b.entity.type, b.layer])).toEqual([['line', 'BUKKELINJER'], ['line', 'BUKKELINJER'], ['arc', 'BUKKELINJER']]);
        expect(res.kept.some((e) => e.type === 'arc')).toBe(false);
      });

      it('is the same as keeping the layer by name', () => {
        const byName = run(dashed(), { keepLayers: 'BUKKELINJER' }).res;
        const byRule = run(dashed(), {}, { bend: false }).res;
        expect(byName.uncertainBends.map((e) => e.type)).toEqual(byRule.uncertainBends.map((e) => e.type));
        expect(byName.bendLines.length).toBe(byRule.bendLines.length);
      });

      it('still removes the whole layer with the bend rule on', () => {
        const { res } = run(dashed());
        expect(res.bendLines).toHaveLength(0);
        expect(res.uncertainBends).toHaveLength(0);
        expect(res.kept.some((e) => e.layer === 'BUKKELINJER')).toBe(false);
      });
    });
  });
});

describe('kept bend lines in the UI language', () => {
  beforeAll(() => Promise.all((['de', 'fr'] as const).map((l) => loadAppLanguage(l))));

  it('says the kept bend lines and the open question in Danish and German', () => {
    const { res } = run(plate('BEND', [{ t: 'CIRCLE', layer: 'BEND', c: [170, 50], r: 8 }]), {}, { bend: false });
    const question = res.warnings.find((w) => w.includes('on a bend layer'))!;
    expect(laserCleanMessage(question, 'da')).toBe('1 objekt på et bukkelag er ikke en lige linje — det kan være en bukkelinje eller en skærelinje. Vælg, hvad det er, før du gemmer eller anvender.');
    expect(laserCleanMessage(question, 'de')).toContain('Wählen Sie');
    const note = res.notes.find((n) => n.includes('bend line'))!;
    expect(note).toBe('2 bend line(s) kept on their own layer (BEND) — not cut.');
    expect(laserCleanMessage(note, 'da')).toBe('2 bukkelinjer beholdt på deres eget lag (BEND) — skæres ikke.');
    expect(laserCleanMessage(note, 'fr')).toBe('2 lignes de pliage conservées sur leur propre calque (BEND) — non découpées.');
  });

  it('names the kept bend lines in the Apply line, and reads it back', () => {
    const line = laserCleanApplySummary({ removed: 2, joined: 4, bridged: 0, unitsCorrected: false, open: 0, overlaps: 0, selected: false, bends: 2 });
    expect(line).toBe('LASERCLEAN: Removed 2 objects. Joined 4 segment(s) into contours. Kept 2 bend line(s) on their own layer — not cut. No open contours or overlapping lines are left. Undo with Ctrl+Z.');
    expect(parseLaserCleanApplySummary(line)).toMatchObject({ removed: 2, joined: 4, bends: 2, open: 0 });
    expect(commandHistoryLine(line, 'da')).toContain('Beholdt 2 bukkelinjer på deres eget lag — skæres ikke.');
    expect(commandHistoryLine(laserCleanApplySummary({ removed: 1, joined: 0, bridged: 0, unitsCorrected: false, open: 1, overlaps: 0, selected: true, bends: 1 }), 'de'))
      .toContain('1 Biegelinie auf ihrem eigenen Layer behalten — wird nicht geschnitten.');
    // Without bend lines the line is unchanged.
    expect(laserCleanApplySummary({ removed: 1, joined: 0, bridged: 0, unitsCorrected: false, open: 0, overlaps: 0, selected: false })).not.toContain('bend');
  });
});
