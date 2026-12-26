/**
 * Laser Clean "Apply to Drawing": what is left afterwards (open contours, overlaps) is counted in the
 * command-line line, shown in all 13 languages, and its objects can be selected in the drawing.
 * Also: switching profile (Standard → Conservative) re-runs the analysis on heuristic geometry.
 */
import { describe, expect, it } from 'vitest';
import type { CadDocument } from '@core/index';
import { SUPPORTED_APP_LANGUAGES } from '../core/i18n';
import { commandHistoryLine } from '../core/commandDisplay';
import {
  BUILTIN_LASER_PROFILES,
  applyLaserCleanupToDocument,
  cleanDocumentForLaser,
  cloneLaserProfile,
  laserCleanupConfigKey,
  parseDxfForLaser,
  planLaserCleanupApply,
  type LaserCleanupProfile,
  type LaserCleanupResult,
} from './laserCleanup';
import { LASER_CLEAN_SUMMARY_KEYS, laserCleanApplySummary, parseLaserCleanApplySummary, type LaserCleanApplyParts } from './laserCleanSummary';
import { buildDxf, makeSheetMetalDrawing } from '../../../test-lab/fixtures/synthetic-laser-dxf.mjs';
import daUi from '../../locales/ui/da.json';
import deUi from '../../locales/ui/de.json';
import enUi from '../../locales/ui/en.json';
import esUi from '../../locales/ui/es.json';
import frUi from '../../locales/ui/fr.json';
import itUi from '../../locales/ui/it.json';
import nlUi from '../../locales/ui/nl.json';
import noUi from '../../locales/ui/no.json';
import plUi from '../../locales/ui/pl.json';
import ptUi from '../../locales/ui/pt.json';
import svUi from '../../locales/ui/sv.json';
import trUi from '../../locales/ui/tr.json';
import zhUi from '../../locales/ui/zh.json';

const CATALOGS: Record<string, Record<string, string>> = { da: daUi, de: deUi, en: enUi, es: esUi, fr: frUi, it: itUi, nl: nlUi, no: noUi, pl: plUi, pt: ptUi, sv: svUi, tr: trUi, zh: zhUi };

const profileById = (id: string): LaserCleanupProfile => {
  const p = BUILTIN_LASER_PROFILES.find((x) => x.id === id);
  if (!p) throw new Error(`no built-in profile ${id}`);
  return cloneLaserProfile(p); // the studio's selectProfile() clones too
};
const parse = (dxf: string): CadDocument => parseDxfForLaser(dxf, 'synthetic.dxf').doc;

/** What the studio shows and Apply reports for one result. */
function signature(r: LaserCleanupResult) {
  return {
    counts: r.counts,
    removedTotal: r.removedTotal,
    kept: r.kept.length,
    closed: r.closedContours,
    open: r.openContours,
    overlaps: r.overlaps,
    openLeft: r.leftovers.open.length,
    overlapLeft: r.leftovers.overlapping.length,
    warnings: r.warnings,
    notes: r.notes,
  };
}

const parts = (o: Partial<LaserCleanApplyParts> = {}): LaserCleanApplyParts => ({
  removed: 3,
  joined: 0,
  bridged: 0,
  unitsCorrected: false,
  open: 0,
  overlaps: 0,
  selected: false,
  ...o,
});

describe('Laser Clean Apply summary line', () => {
  it('counts what is left and says it is selected', () => {
    expect(laserCleanApplySummary(parts({ removed: 1, joined: 4, open: 2, overlaps: 1, selected: true }))).toBe(
      'LASERCLEAN: Removed 1 object. Joined 4 segment(s) into contours. ⚠ Left in the drawing: 2 open contour(s), 1 overlapping line(s)/arc(s). They are selected so you can find them — Esc clears the selection. Undo with Ctrl+Z.',
    );
    expect(laserCleanApplySummary(parts({ removed: 7, bridged: 2, unitsCorrected: true }))).toBe(
      'LASERCLEAN: Removed 7 objects. Closed 2 gap(s) with bridge line(s). Corrected the source unit declaration to mm. No open contours or overlapping lines are left. Undo with Ctrl+Z.',
    );
  });

  it('reads every variant of the English line back into the same parts', () => {
    for (const removed of [0, 1, 12])
      for (const [joined, bridged] of [[0, 0], [5, 0], [0, 3]])
        for (const unitsCorrected of [false, true])
          for (const [open, overlaps] of [[0, 0], [2, 0], [0, 4], [1, 1]])
            for (const selected of open + overlaps > 0 ? [false, true] : [false]) {
              const p = parts({ removed, joined, bridged, unitsCorrected, open, overlaps, selected });
              expect(parseLaserCleanApplySummary(laserCleanApplySummary(p))).toEqual(p);
            }
    expect(parseLaserCleanApplySummary('LASERCLEAN: Saved profile "x".')).toBeNull();
  });

  it('has every sentence in all 13 UI languages with the same placeholders', () => {
    const en = CATALOGS.en;
    expect(SUPPORTED_APP_LANGUAGES.length).toBe(13);
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      const dict = CATALOGS[lang];
      expect(dict, lang).toBeTruthy();
      for (const key of LASER_CLEAN_SUMMARY_KEYS) {
        const value = dict[key];
        expect(value, `${lang}: ${key}`).toBeTruthy();
        expect((value.match(/\{\w+\}/g) ?? []).sort(), `${lang}: ${key}`).toEqual((en[key].match(/\{\w+\}/g) ?? []).sort());
        if (lang !== 'en') expect(value, `${lang} still English: ${key}`).not.toBe(en[key]);
      }
    }
  });

  it('shows the stored English line in Danish in the command history', () => {
    const line = laserCleanApplySummary(parts({ removed: 5, joined: 4, open: 2, overlaps: 1, selected: true }));
    expect(commandHistoryLine(line, 'da')).toBe(
      'LASERCLEAN: Fjernede 5 objekter. Samlede 4 segmenter til konturer. ⚠ Tilbage i tegningen: 2 åbne konturer, 1 overlappende linje/bue. De er markeret, så du kan finde dem — Esc fjerner markeringen. Fortryd med Ctrl+Z.',
    );
    expect(commandHistoryLine(line, 'en')).toBe(line);
  });
});

describe('Laser Clean leftovers after Apply to Drawing', () => {
  it('finds the open contour and both overlapping lines, and their ids exist after Apply', () => {
    const doc = parse(
      buildDxf({
        layers: [{ name: 'KONTUR' }, { name: 'TEKST' }],
        entities: [
          // Closed plate (four loose lines → joined).
          { t: 'LINE', layer: 'KONTUR', a: [0, 0], b: [100, 0] },
          { t: 'LINE', layer: 'KONTUR', a: [100, 0], b: [100, 50] },
          { t: 'LINE', layer: 'KONTUR', a: [100, 50], b: [0, 50] },
          { t: 'LINE', layer: 'KONTUR', a: [0, 50], b: [0, 0] },
          // Open U-shaped cut: three lines, 20 mm gap at the top.
          { t: 'LINE', layer: 'KONTUR', a: [20, 10], b: [20, 30] },
          { t: 'LINE', layer: 'KONTUR', a: [20, 10], b: [40, 10] },
          { t: 'LINE', layer: 'KONTUR', a: [40, 10], b: [40, 30] },
          // Two collinear, partly overlapping lines inside the plate (cut twice).
          { t: 'LINE', layer: 'KONTUR', a: [60, 25], b: [80, 25] },
          { t: 'LINE', layer: 'KONTUR', a: [70, 25], b: [90, 25] },
          { t: 'TEXT', layer: 'TEKST', p: [5, 40], h: 3, text: 'POS 1' },
        ],
      }),
    );
    // Duplicates off, so the overlap is left (with it on, the two lines are cut once).
    const keepOverlaps = { overrides: { duplicates: false } };
    const r = cleanDocumentForLaser(doc, profileById('standard'), keepOverlaps);
    expect(r.openContours).toBeGreaterThanOrEqual(1);
    expect(r.overlaps).toBe(1);
    expect(r.leftovers.overlapping).toHaveLength(2);
    const plan = planLaserCleanupApply(r);
    const applied = applyLaserCleanupToDocument(doc, r, plan.childIds);
    const byId = new Map(applied.entities.map((e) => [e.id, e]));
    for (const id of [...plan.openIds, ...plan.overlapIds]) expect(byId.has(id), id).toBe(true);
    // The open U is one joined open polyline from (20,30) to (40,30).
    const u = plan.openIds.map((id) => byId.get(id)!).find((e) => e.type === 'polyline');
    expect(u && u.type === 'polyline' && !u.closed && u.vertices.length).toBe(4);
    const lines = plan.overlapIds.map((id) => byId.get(id)!);
    expect(lines.every((e) => e.type === 'line' && e.p1.y === 25)).toBe(true);
    // Every leftover object really is in the drawing that Apply produced: re-analysing it finds the same.
    const again = cleanDocumentForLaser(applied, profileById('standard'), keepOverlaps);
    expect([again.openContours, again.overlaps]).toEqual([r.openContours, r.overlaps]);
    // Duplicates on: nothing is cut twice, and the U is still the one open contour.
    const once = cleanDocumentForLaser(doc, profileById('standard'));
    expect(once.overlaps).toBe(0);
    expect(once.openContours).toBe(2);
  });

  it('selects exploded block children by the id Apply gives them', () => {
    const doc = parse(
      buildDxf({
        layers: [{ name: 'KONTUR' }, { name: 'TEKST' }],
        blocks: [
          {
            name: 'PART',
            entities: [
              { t: 'ARC', layer: 'KONTUR', c: [0, 0], r: 10, s: 0, e: 180 }, // open half circle
              { t: 'TEXT', layer: 'TEKST', p: [0, -5], h: 2, text: 'A' }, // removed → reference is exploded
            ],
          },
        ],
        entities: [{ t: 'INSERT', name: 'PART', layer: '0', p: [50, 50] }],
      }),
    );
    const r = cleanDocumentForLaser(doc, profileById('standard'));
    expect(Object.keys(r.partialInserts)).toHaveLength(1);
    expect(r.openContours).toBe(1);
    const plan = planLaserCleanupApply(r);
    expect(plan.openIds).toHaveLength(1);
    const applied = applyLaserCleanupToDocument(doc, r, plan.childIds);
    const arc = applied.entities.find((e) => e.id === plan.openIds[0]);
    expect(arc?.type).toBe('arc');
    expect(applied.entities.some((e) => e.type === 'insert')).toBe(false);
  });

  it('reports nothing left on a clean part', () => {
    const doc = parse(makeSheetMetalDrawing({ frame: 'block' }).dxf);
    const r = cleanDocumentForLaser(doc, profileById('standard'));
    expect([r.openContours, r.overlaps]).toEqual([0, 0]);
    const plan = planLaserCleanupApply(r);
    expect([...plan.openIds, ...plan.overlapIds]).toEqual([]);
    expect(laserCleanApplySummary(parts({ removed: r.removedTotal, open: r.openContours, overlaps: r.overlaps }))).toContain('No open contours or overlapping lines are left.');
  });
});

describe('Laser Clean profile switch re-runs the analysis (heuristic findings)', () => {
  // Frame, countersink ring, ¾ thread arc and the centre-mark cross on layer 0 are only found by the
  // geometry rules (◆). Conservative must keep them; switching back must give the Standard result again.
  const dxf = makeSheetMetalDrawing({ frame: 'geometry' }).dxf;

  it('Standard → Conservative → Standard on the same parsed drawing (the studio caches the parse)', () => {
    const doc = parse(dxf);
    const snapshot = JSON.stringify(doc);
    const standard = profileById('standard');
    const conservative = profileById('names-only');
    expect(conservative.useGeometry).toBe(false);

    const std1 = cleanDocumentForLaser(doc, standard);
    const cons = cleanDocumentForLaser(doc, conservative);
    const std2 = cleanDocumentForLaser(doc, profileById('standard'));

    // Standard found the heuristic objects.
    expect(std1.counts.thread).toBe(1);
    expect(std1.counts.countersink).toBe(1);
    expect(std1.counts.centerline).toBeGreaterThanOrEqual(2);
    expect(std1.counts.titleblock).toBeGreaterThan(0);
    expect(std1.notes.some((n) => n.startsWith('Recognised by geometry'))).toBe(true);
    expect([std1.openContours, std1.overlaps]).toEqual([0, 0]);

    // Conservative keeps them: no geometry guesses, the thread arc and the cross lines stay as open cuts.
    expect(cons.counts.thread).toBe(0);
    expect(cons.counts.countersink).toBe(0);
    // Only the line on the CENTER layer (a name rule) is still removed; the cross on layer 0 stays.
    expect(cons.counts.centerline).toBe(std1.counts.centerline - 2);
    expect(cons.kept.length).toBeGreaterThan(std1.kept.length);
    expect(cons.openContours).toBeGreaterThan(0);
    expect(cons.leftovers.open.length).toBeGreaterThan(0);
    expect(cons.notes).toContain('Geometry rules are off in this profile — only layer/block names, types and linetypes were used.');
    expect(cons.notes.some((n) => n.startsWith('Recognised by geometry'))).toBe(false);

    // A switch gives exactly what a fresh run of that profile gives — nothing carried over.
    expect(signature(cons)).toEqual(signature(cleanDocumentForLaser(parse(dxf), profileById('names-only'))));
    expect(signature(std2)).toEqual(signature(std1));
    // The cached drawing is never changed by a run.
    expect(JSON.stringify(doc)).toBe(snapshot);

    // Apply after the switch reports the Conservative leftovers.
    const plan = planLaserCleanupApply(cons);
    const line = laserCleanApplySummary(parts({ removed: cons.removedTotal, open: cons.openContours, overlaps: cons.overlaps, selected: plan.openIds.length > 0 }));
    expect(line).toContain(`⚠ Left in the drawing: ${cons.openContours} open contour(s), ${cons.overlaps} overlapping line(s)/arc(s).`);
  });

  it('a profile switch changes the studio config key (it re-processes); a rename does not', () => {
    const std = laserCleanupConfigKey(profileById('standard'));
    expect(laserCleanupConfigKey(profileById('names-only'))).not.toBe(std);
    expect(laserCleanupConfigKey({ ...profileById('standard'), id: 'custom-1', name: 'My shop', builtIn: false })).toBe(std);
    expect(laserCleanupConfigKey(profileById('standard'), new Set(['tekst']))).not.toBe(std);
    const out = profileById('standard');
    expect(laserCleanupConfigKey({ ...out, output: { ...out.output, layerName: 'CUT2', colorAci: 1 } })).toBe(std);
  });
});
