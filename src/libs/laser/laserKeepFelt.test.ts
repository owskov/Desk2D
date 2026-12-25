/**
 * laser-keep-felt-01: Laser Clean keeps what tells the operator not to cut (finde-ux-20261224-2012 K3).
 *
 * Facit: private FACIT.md of the task, on the synthetic bend part `makeBendPartDxf()` — outline + 5 holes on KONTUR,
 * bend line 1 on BEND (layer DASHED), bend line 2 on Buk (object DASHED), the notes »BEND UP 90 R2« (NOTES) and
 * »Buk 90 grader op« (Tekst), a dimension and a centre cross.
 *
 * - Kept bend lines keep their linetype on the bend layer, in the DXF (R12 and R2000) and in the drawing after Apply.
 * - Bend notes go with the bend line they belong to, on its bend layer (default), or are removed with a count shown.
 *   They are never on the cut layer.
 */
import { describe, expect, it } from 'vitest';
import { parseDxf } from '@dxf/index';
import { getLayer, resolveEntityLinetype, type CadDocument, type CadEntity } from '@core/index';
import {
  applyLaserCleanupToDocument,
  cleanDocumentForLaser,
  getDefaultLaserProfile,
  parseDxfForLaser,
  writeLaserDxf,
  type LaserCleanupOptions,
  type LaserCleanupProfile,
} from './laserCleanup';
import { laserCleanMessage } from './laserCleanText';
import { isBendNoteText } from './layerRoles';
import { makeBendPartDxf } from '../../../test-lab/fixtures/synthetic-laser-dxf.mjs';

function run(patch: Partial<LaserCleanupProfile> = {}, overrides?: Record<string, boolean>, options: LaserCleanupOptions = {}) {
  const { doc } = parseDxfForLaser(makeBendPartDxf(), 'bukkedel.dxf');
  const profile = { ...getDefaultLaserProfile(), ...patch };
  return { doc, res: cleanDocumentForLaser(doc, profile, { overrides, ...options }) };
}

const KEEP_BENDS = { bend: false };

function written(text: string) {
  const doc = parseDxf(text, 'out.dxf');
  const by = new Map<string, CadEntity[]>();
  for (const e of doc.entities) by.set(e.layer, [...(by.get(e.layer) ?? []), e]);
  return { doc, by };
}

const textsOf = (list: readonly CadEntity[] = []) => list.flatMap((e) => (e.type === 'text' || e.type === 'mtext' ? [e.text] : []));

/** The LAYER record of `name` in a DXF text: its linetype (group 6). */
function layerLinetype(text: string, name: string): string | undefined {
  const tables = text.split(/\r?\n/).map((l) => l.trim());
  for (let i = 0; i < tables.length - 1; i++) {
    if (tables[i] === '0' && tables[i + 1] === 'LAYER') {
      let j = i + 2;
      let n: string | undefined;
      let lt: string | undefined;
      while (j < tables.length - 1 && tables[j] !== '0') {
        if (tables[j] === '2') n = tables[j + 1];
        if (tables[j] === '6') lt = tables[j + 1];
        j += 2;
      }
      if (n === name) return lt;
    }
  }
  return undefined;
}

/** Number of dash/gap elements (group 73) of the LTYPE record `name`. */
function ltypeElements(text: string, name: string): number {
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  for (let i = 0; i < lines.length - 1; i++) {
    if (lines[i] === '0' && lines[i + 1] === 'LTYPE') {
      let j = i + 2;
      let n: string | undefined;
      let count = -1;
      while (j < lines.length - 1 && lines[j] !== '0') {
        if (lines[j] === '2') n = lines[j + 1];
        if (lines[j] === '73') count = Number(lines[j + 1]);
        j += 2;
      }
      if (n === name) return count;
    }
  }
  return -1;
}

describe('bend notes are recognised by their words', () => {
  it.each(['BEND UP 90 R2', 'Buk 90 grader op', 'BUK 90° NED', 'Fold down 45', 'Biegen 90° nach oben', 'bukning 135 op'])('%s is a bend note', (t) => {
    expect(isBendNoteText(t)).toBe(true);
  });
  it.each(['POS 12', 'BRACKET B-400 t=2 mm', 'Scale 1:1', 'UP', 'Bend relief', 'M8'])('%s is not', (t) => {
    expect(isBendNoteText(t)).toBe(false);
  });
});

describe('V1 · standard profile: bend lines and notes are removed', () => {
  it('cuts the outline and 5 holes only, and removes 2 bend lines and 2 texts', () => {
    const { res } = run();
    expect(res.kept).toHaveLength(6);
    expect(res.closedContours).toBe(6);
    expect(res.openContours).toBe(0);
    expect(res.bendLines).toHaveLength(0);
    expect(res.bendNotes).toHaveLength(0);
    expect(res.counts.bend).toBe(2);
    expect(res.counts.text).toBe(2);
    const { by } = written(writeLaserDxf(res, getDefaultLaserProfile().output).text);
    expect([...by.keys()]).toEqual(['CUT']);
  });
});

describe('V2 · bend lines kept: their linetype and their notes stay on the bend layer', () => {
  for (const format of ['R12', 'R2000'] as const) {
    it(`${format}: BEND and Buk are DASHED layers with a real DASHED pattern, never CONTINUOUS`, () => {
      const { res } = run({}, KEEP_BENDS);
      const out = { ...getDefaultLaserProfile().output, format };
      const { text } = writeLaserDxf(res, out);
      expect(layerLinetype(text, 'BEND')).toBe('DASHED');
      expect(layerLinetype(text, 'Buk')).toBe('DASHED');
      expect(layerLinetype(text, 'CUT')).toBe('CONTINUOUS');
      expect(ltypeElements(text, 'DASHED')).toBeGreaterThan(0);
      // Read back, the bend lines draw dashed in Desk2D (as on screen) and the cut stays solid.
      const { doc, by } = written(text);
      for (const layer of ['BEND', 'Buk']) {
        const lines = (by.get(layer) ?? []).filter((e) => e.type === 'line');
        expect(lines).toHaveLength(1);
        expect(resolveEntityLinetype(lines[0], doc)).toBe('DASHED');
      }
      for (const e of by.get('CUT') ?? []) expect(resolveEntityLinetype(e, doc)).toBe('CONTINUOUS');
    });

    it(`${format}: the notes are written on their bend layer, not on CUT`, () => {
      const { res } = run({}, KEEP_BENDS);
      const { by } = written(writeLaserDxf(res, { ...getDefaultLaserProfile().output, format }).text);
      expect(textsOf(by.get('BEND'))).toEqual(['BEND UP 90 R2']);
      expect(textsOf(by.get('Buk'))).toEqual(['Buk 90 grader op']);
      expect(textsOf(by.get('CUT'))).toEqual([]);
      expect(by.get('CUT')).toHaveLength(6);
    });
  }

  it('says how many notes are kept and where, and still cuts the same 6 objects', () => {
    const { res } = run({}, KEEP_BENDS);
    expect(res.kept).toHaveLength(6);
    expect(res.bendNotes.map((n) => n.layer).sort()).toEqual(['BEND', 'Buk']);
    expect(res.bendNotesRemoved).toBe(0);
    expect(res.counts.text).toBe(0);
    expect(res.notes).toContain('2 bend note(s) kept on the bend layer (BEND, Buk) — not cut.');
    expect(laserCleanMessage('2 bend note(s) kept on the bend layer (BEND, Buk) — not cut.', 'da')).not.toMatch(/bend note/);
  });

  it('Apply keeps the bend layers dashed and moves the notes onto them (one change, Undo restores)', () => {
    const { doc, res } = run({}, KEEP_BENDS);
    const after = applyLaserCleanupToDocument(doc, res);
    const lt = (d: CadDocument, e: CadEntity) => resolveEntityLinetype(e, d);
    for (const layer of ['BEND', 'Buk']) {
      expect(getLayer(after, layer)?.linetype).toBe('DASHED');
      const lines = after.entities.filter((e) => e.layer === layer && e.type === 'line');
      expect(lines).toHaveLength(1);
      expect(lt(after, lines[0])).toBe('DASHED');
    }
    expect(textsOf(after.entities.filter((e) => e.layer === 'BEND'))).toEqual(['BEND UP 90 R2']);
    expect(textsOf(after.entities.filter((e) => e.layer === 'Buk'))).toEqual(['Buk 90 grader op']);
    expect(after.entities.some((e) => e.type === 'dimension')).toBe(false);
    expect(after.entities.some((e) => e.layer === 'CENTER')).toBe(false);
  });

  it('a bend line moved to a new bend layer keeps its dash there (dashed line on 0 → BEND)', () => {
    const { doc } = parseDxfForLaser(makeBendPartDxf(), 'bukkedel.dxf');
    // The BEND line drawn on layer 0 with its own DASHED linetype, recognised as an edge-to-edge dashed bend line.
    const moved: CadDocument = {
      ...doc,
      layers: doc.layers.filter((l) => l.name !== 'BEND'),
      entities: doc.entities.map((e) => (e.layer === 'BEND' ? { ...e, layer: '0', linetype: 'DASHED' as const } : e)),
    };
    const res = cleanDocumentForLaser(moved, getDefaultLaserProfile(), { overrides: KEEP_BENDS });
    const after = applyLaserCleanupToDocument(moved, res);
    expect(getLayer(after, 'BEND')?.linetype).toBe('DASHED');
    const { text } = writeLaserDxf(res, getDefaultLaserProfile().output);
    expect(layerLinetype(text, 'BEND')).toBe('DASHED');
  });
});

describe('V3 · »Remove notes«: the notes go, and the studio says how many', () => {
  it('removes both notes, keeps both bend lines, and counts the notes', () => {
    const { res } = run({}, KEEP_BENDS, { bendNotes: 'remove' });
    expect(res.bendNotes).toHaveLength(0);
    expect(res.bendNotesRemoved).toBe(2);
    expect(res.bendLines).toHaveLength(2);
    expect(res.notes).toContain('2 bend note(s) removed — they are not in the file.');
    const { by } = written(writeLaserDxf(res, getDefaultLaserProfile().output).text);
    expect(textsOf([...by.values()].flat())).toEqual([]);
    expect(by.get('BEND')).toHaveLength(1);
    expect(by.get('Buk')).toHaveLength(1);
  });
});

describe('V4 · Keep layers BEND: a note goes with its own bend line', () => {
  it('keeps the BEND line and its note; the Buk line and its note are removed', () => {
    const { res } = run({ keepLayers: 'BEND' });
    expect(res.bendLines.map((b) => b.layer)).toEqual(['BEND']);
    expect(res.bendNotes.map((n) => [n.layer, (n.entity as { text: string }).text])).toEqual([['BEND', 'BEND UP 90 R2']]);
    const { by } = written(writeLaserDxf(res, getDefaultLaserProfile().output).text);
    expect(textsOf(by.get('BEND'))).toEqual(['BEND UP 90 R2']);
    expect(by.has('Buk')).toBe(false);
  });
});

describe('V5 · texts kept (»Texts & attributes« off): a bend note still never lands on CUT', () => {
  for (const format of ['R12', 'R2000'] as const) {
    it(`${format}`, () => {
      const { res } = run({ keepLayers: 'BEND, Buk' }, { text: false });
      const { by } = written(writeLaserDxf(res, { ...getDefaultLaserProfile().output, format }).text);
      expect(textsOf(by.get('CUT'))).toEqual([]);
      expect(textsOf(by.get('BEND'))).toEqual(['BEND UP 90 R2']);
      expect(textsOf(by.get('Buk'))).toEqual(['Buk 90 grader op']);
    });
  }
});

describe('SVG for a cutter: nothing that is cut is dashed (krav 4)', () => {
  const dashedOn = (svg: string) => [...svg.matchAll(/<g[^>]*id="([^"]*)"[^>]*>|stroke-dasharray/g)];
  /** Layer groups of the SVG that hold a dashed stroke. */
  const dashedLayers = (svg: string) => {
    const out = new Set<string>();
    let layer = '';
    for (const m of dashedOn(svg)) {
      if (m[1] !== undefined) layer = m[1];
      else out.add(layer);
    }
    return out;
  };

  it('a cutting file (after NEST / Save as SVG for a cutter) has no dashes on cut paths; BEND and Buk may keep theirs', async () => {
    const { exportDocumentToSvg } = await import('@export/index');
    const { doc } = parseDxfForLaser(makeBendPartDxf(), 'bukkedel.dxf');
    // The outline drawn dashed by mistake: still a cut.
    const part = { ...doc, entities: doc.entities.map((e) => (e.layer === 'KONTUR' && e.type === 'polyline' ? { ...e, linetype: 'DASHED' as const } : e)) };
    const cut = exportDocumentToSvg(part, { theme: 'light', background: false, constructionLines: false, cutFile: true });
    const layers = dashedLayers(cut);
    expect([...layers].some((l) => /KONTUR|CENTER/.test(l))).toBe(false);
    expect([...layers].some((l) => /BEND|Buk/.test(l))).toBe(true);
    // CAM-style call (construction lines left out) is a cutting file too.
    expect([...dashedLayers(exportDocumentToSvg(part, { theme: 'light', background: false, constructionLines: false }))].some((l) => /KONTUR/.test(l))).toBe(false);
    // An ordinary SVG export keeps every linetype.
    expect([...dashedLayers(exportDocumentToSvg(part, { theme: 'light' }))].some((l) => /KONTUR/.test(l))).toBe(true);
  });

  it('Laser Studio SVG: the CUT group is never dashed', async () => {
    const { getAiLaserPreset, prepareAiForLaser, writeAiLaserOutput } = await import('./aiToLaser');
    const { doc } = parseDxfForLaser(makeBendPartDxf(), 'bukkedel.dxf');
    const res = prepareAiForLaser(doc, { ...getAiLaserPreset('auto'), outputFormat: 'svg' });
    const svg = new TextDecoder().decode(writeAiLaserOutput(res, 'bukkedel', 'svg').bytes);
    const cutGroup = /<g id="CUT"[^>]*>([\s\S]*?)<\/g>/.exec(svg)?.[0] ?? '';
    expect(cutGroup).toContain('<path');
    expect(cutGroup).not.toContain('stroke-dasharray');
  });
});

describe('tekst-hoejde-versal-02: an MTEXT bend note in an R12 file stays where it is shown', () => {
  it('R12 writes it as one TEXT on the first line’s baseline (one text height below the MTEXT’s top corner)', () => {
    const { doc } = parseDxfForLaser(makeBendPartDxf(), 'bukkedel.dxf');
    const i = doc.entities.findIndex((e) => e.type === 'text' && e.text === 'BEND UP 90 R2');
    expect(i).toBeGreaterThanOrEqual(0);
    const t = doc.entities[i] as Extract<CadEntity, { type: 'text' }>;
    // The same note as MTEXT: its top corner one height above the TEXT's baseline, so it shows in the same place.
    doc.entities[i] = { ...t, type: 'mtext', position: { x: t.position.x, y: t.position.y + t.height }, width: 80, lineSpacing: 1.35 } as unknown as CadEntity;
    const res = cleanDocumentForLaser(doc, getDefaultLaserProfile(), { overrides: KEEP_BENDS });
    const { by } = written(writeLaserDxf(res, { ...getDefaultLaserProfile().output, format: 'R12' }).text);
    const note = (by.get('BEND') ?? []).find((e) => e.type === 'text');
    expect(note && note.type === 'text' && note.text).toBe('BEND UP 90 R2');
    const p = (note as Extract<CadEntity, { type: 'text' }>).position;
    expect(p.x).toBeCloseTo(t.position.x, 6);
    expect(p.y).toBeCloseTo(t.position.y, 6);
  });
});
