/**
 * core-laserrens-01: LASERCLEAN as a laser workshop meets it — 1, 10 and 100 synthetic customer drawings in DXF and
 * DWG, in mm and inches, with a title block, dimensions, bend lines, notes in Danish, German and Spanish, doubled
 * lines and small gaps. Measured in the saved file, not on screen: every cut is there once, nothing that is not a cut
 * became one, bend lines stay bend lines, the units stay, and a hole on a layer with an unknown name is reported.
 */
import { describe, expect, it } from 'vitest';
import type { CadDocument, CadEntity } from '@core/index';
import { parseExternalCadFileForNesting } from '../../components/nestingFileLoader';
import { writeDwgR2000 } from '../dwg';
import {
  cleanDocumentForLaser,
  getDefaultLaserProfile,
  parseDxfForLaser,
  writeLaserDxf,
  type LaserCleanupProfile,
  type LaserCleanupResult,
} from './laserCleanup';
import { makeWorkshopCorpus, workshopBytes, UNKNOWN_LAYER } from '../../../test-lab/fixtures/workshop-laser-corpus.mjs';

type Drawing = ReturnType<typeof makeWorkshopCorpus>[number];

function cutLength(entities: readonly CadEntity[]): number {
  let sum = 0;
  for (const e of entities) {
    if (e.type === 'line') sum += Math.hypot(e.p2.x - e.p1.x, e.p2.y - e.p1.y);
    else if (e.type === 'circle') sum += 2 * Math.PI * e.radius;
    else if (e.type === 'arc') {
      let sw = (e.clockwise ? e.startAngle - e.endAngle : e.endAngle - e.startAngle) % (2 * Math.PI);
      if (sw <= 1e-12) sw += 2 * Math.PI;
      sum += e.radius * sw;
    } else if (e.type === 'polyline') {
      const v = e.vertices;
      const n = e.closed ? v.length : v.length - 1;
      for (let i = 0; i < n; i++) {
        const p = v[i];
        const q = v[(i + 1) % v.length];
        const chord = Math.hypot(q.x - p.x, q.y - p.y);
        const th = 4 * Math.atan(p.bulge ?? 0);
        sum += th ? (chord / (2 * Math.sin(Math.abs(th) / 2))) * Math.abs(th) : chord;
      }
    }
  }
  return sum;
}

function bbox(entities: readonly CadEntity[]) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const add = (x: number, y: number) => {
    minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
  };
  for (const e of entities) {
    if (e.type === 'line') { add(e.p1.x, e.p1.y); add(e.p2.x, e.p2.y); }
    else if (e.type === 'circle') { add(e.center.x - e.radius, e.center.y - e.radius); add(e.center.x + e.radius, e.center.y + e.radius); }
    else if (e.type === 'polyline') for (const v of e.vertices) add(v.x, v.y);
  }
  return { minX, minY, maxX, maxY };
}

async function readAsCustomerFile(d: Drawing, kind: 'dxf' | 'dwg'): Promise<CadDocument> {
  const bytes = workshopBytes(d);
  if (kind === 'dxf') {
    const res = await parseExternalCadFileForNesting(new File([bytes], d.name), 'mm', { keepUnsupportedUnitDeclaration: true });
    if (!res.ok) throw new Error(`${d.name}: ${res.error}`);
    return res.doc;
  }
  // The same drawing as a DWG, written by Desk2D from the DXF (the customer's CAD program is not at hand).
  const dxfDoc = (await parseExternalCadFileForNesting(new File([bytes], d.name), 'mm', { keepUnsupportedUnitDeclaration: true }));
  if (!dxfDoc.ok) throw new Error(dxfDoc.error);
  const dwg = writeDwgR2000(dxfDoc.doc);
  const name = d.name.replace(/\.dxf$/, '.dwg');
  const res = await parseExternalCadFileForNesting(new File([new Uint8Array(dwg)], name), 'mm', { keepUnsupportedUnitDeclaration: true });
  if (!res.ok) throw new Error(`${name}: ${res.error}`);
  expect(res.warnings.filter(w => w.includes('SOLID'))).toEqual([]);
  return res.doc;
}

interface Measured {
  res: LaserCleanupResult;
  saved: CadDocument;
  savedText: string;
}

function cleanAndSave(doc: CadDocument, d: Drawing, profile: LaserCleanupProfile = getDefaultLaserProfile()): Measured {
  const res = cleanDocumentForLaser(doc, profile);
  const { text } = writeLaserDxf(res, profile.output, d.name.replace(/\.\w+$/, '_laser'));
  return { res, saved: parseDxfForLaser(text, 'saved.dxf').doc, savedText: text };
}

/** What the saved file holds, measured the way a CAM program would read it. */
function checkSavedFile(d: Drawing, m: Measured, closesGap: boolean, keepBends = false) {
  const e = d.expect;
  const tol = e.units === 'in' ? 1e-4 : 2e-3;
  const onLayer = (name: string) => m.saved.entities.filter((x) => x.layer.toUpperCase() === name);
  const cut = onLayer('CUT');
  const bend = m.saved.entities.filter((x) => x.layer.toUpperCase() !== 'CUT' && x.type === 'line');
  // Units are kept: an inch drawing is still an inch drawing.
  expect(m.saved.settings.units, d.name).toBe(e.units);
  // Every cut is there once (doubled top edge and the line on the bottom edge are cut once).
  // (An outline gap wider than the tolerance stays open: the part is that much shorter, never bridged silently.)
  const openGap = !closesGap && e.gapKind === 'small' ? e.gap : 0;
  expect(cutLength(cut), `${d.name} cut length`).toBeCloseTo(e.cutLength - openGap, e.units === 'in' ? 4 : 3);
  // Nothing outside the part: no frame, title block, dimension or text became a cut.
  const bb = bbox(cut);
  expect(bb.minX, d.name).toBeGreaterThan(-tol);
  expect(bb.minY, d.name).toBeGreaterThan(-tol);
  expect(bb.maxX, d.name).toBeLessThan(e.W + tol);
  expect(bb.maxY, d.name).toBeLessThan(e.H + tol);
  expect(cut.every((x) => ['line', 'circle', 'arc', 'polyline'].includes(x.type)), `${d.name} cut types ${cut.map((x) => x.type)}`).toBe(true);
  expect(m.savedText, d.name).not.toMatch(/DIMENSION|\nINSERT\n|\nHATCH\n/);
  // The bend line is never a cut: removed by default, or on its own layer when the user keeps bend lines.
  expect(cut.some((x) => x.type === 'line' && Math.abs(x.p1.y - e.bendY) < tol && Math.abs(x.p2.y - e.bendY) < tol), `${d.name} bend as cut`).toBe(false);
  expect(bend.length, `${d.name} bend lines`).toBe(keepBends ? e.bends : 0);
  if (keepBends) expect(bend[0]).toMatchObject({ p1: { y: expect.closeTo(e.bendY, 6) }, p2: { y: expect.closeTo(e.bendY, 6) } });
  // Contours: closed except the outline whose gap is wider than the tolerance.
  const openExpected = closesGap || e.gapKind !== 'small' ? 0 : 1;
  expect(m.res.openContours, `${d.name} open`).toBe(openExpected);
  expect(m.res.closedContours, `${d.name} closed`).toBe(e.closedContours - openExpected);
  expect(m.res.overlaps, d.name).toBe(0);
  // A hole on a layer whose name says nothing is cut, and the layer is reported as not recognised.
  const unknownRow = m.res.layerPlan.find((l) => l.name === UNKNOWN_LAYER);
  if (e.unknown) expect(unknownRow, d.name).toMatchObject({ cut: 1, byName: false });
  else expect(unknownRow).toBeUndefined();
  // …and the file itself says so, so it is marked to check and can be found among 100 (search finds the warning).
  const unknownWarning = m.res.warnings.filter((w) => /unknown name/.test(w));
  if (e.unknown) expect(unknownWarning, d.name).toEqual([expect.stringContaining(UNKNOWN_LAYER)]);
  else expect(unknownWarning, d.name).toEqual([]);
  // The named cut layer is recognised by name in every language.
  expect(m.res.layerPlan.find((l) => l.name === e.cutLayer), `${d.name} ${e.cutLayer}`).toMatchObject({ byName: true });
}

describe('LASERCLEAN workshop: 1, 10 and 100 customer drawings', () => {
  for (const kind of ['dxf', 'dwg'] as const) {
    it(`${kind.toUpperCase()}: the saved files hold every cut once and nothing else (100 files, mm and inches, da/de/es)`, async () => {
      const corpus = makeWorkshopCorpus(100);
      for (const d of corpus) {
        const doc = await readAsCustomerFile(d, kind);
        checkSavedFile(d, cleanAndSave(doc, d), false);
      }
    }, 120_000);
  }

  it('kept bend lines go on their own layer in the saved file, never on the cut layer (10 files)', async () => {
    for (const d of makeWorkshopCorpus(10)) {
      const doc = await readAsCustomerFile(d, 'dxf');
      const profile = { ...getDefaultLaserProfile(), rules: { ...getDefaultLaserProfile().rules, bend: false } };
      checkSavedFile(d, cleanAndSave(doc, d, profile), false, true);
    }
  });

  it('a 0.05 mm gap stays open with the default tolerance and closes at 0.1 mm without moving the part', async () => {
    const corpus = makeWorkshopCorpus(10).filter((d) => d.expect.gapKind === 'small');
    expect(corpus.length).toBeGreaterThan(2);
    for (const d of corpus) {
      const doc = await readAsCustomerFile(d, 'dxf');
      checkSavedFile(d, cleanAndSave(doc, d, { ...getDefaultLaserProfile(), joinToleranceMm: 0.1 }), true);
    }
  });

  it('an unknown layer is a warning until the user chooses its role; then it is not asked again', async () => {
    const d = makeWorkshopCorpus(10).find((x) => x.expect.unknown)!;
    const doc = await readAsCustomerFile(d, 'dxf');
    const asked = cleanDocumentForLaser(doc, getDefaultLaserProfile());
    expect(asked.warnings.filter((w) => w.includes(UNKNOWN_LAYER))).toHaveLength(1);
    for (const role of ['cut', 'engrave'] as const) {
      const chosen = cleanDocumentForLaser(doc, getDefaultLaserProfile(), { layerChoices: new Map([[UNKNOWN_LAYER.toLowerCase(), role]]) });
      expect(chosen.warnings.filter((w) => /unknown name/.test(w)), role).toEqual([]);
    }
  });

  it('notes in Danish, German and Spanish keep their letters when read', async () => {
    for (const d of makeWorkshopCorpus(12)) {
      const doc = await readAsCustomerFile(d, 'dxf');
      const texts = doc.entities.flatMap((x) => (x.type === 'text' || x.type === 'mtext' ? [x.text] : []));
      for (const t of d.expect.texts) expect(texts.some((x) => x.includes(t)), `${d.name}: ${t} in ${texts}`).toBe(true);
    }
  });
});
