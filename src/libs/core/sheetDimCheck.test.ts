import { describe, expect, it } from 'vitest';
import {
  applyDimScalePatch,
  applyLegibleDimScale,
  applyPlotFix,
  checkDimLegibility,
  otherSheetDims,
  planDimFix,
  publishDimChecks,
  sheetDimUses,
} from './dimLegibility';
import { makeBaseProps } from './entityOps';
import { type CadDocument, type CadEntity, createBlankDocument, type LayoutConfig, type PaperViewport } from './types';
import { deserializeProject, serializeProject } from '@export/projectIO';
import { exportMultiLayoutPdf } from '@export/multiPagePdf';
import { importPdfToCadDocument } from '@export/pdfImporter';
import { parseDxf } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { parseDwg } from '@dwg/reader';
import { writeDwgR2000WithReport } from '@dwg/r2000Writer';
import { cpuNow } from '../../test-support/cpuTime';

type Dim = Extract<CadEntity, { type: 'dimension' }>;

/**
 * Two parts and two sheets, as a user sets them up: a 120 × 80 flange on an A4 sheet at 1:1 and a
 * 1500 × 1000 frame on an A3 sheet at 1:5. Both use the same dimension style (text 3.5, arrows 1.8),
 * so on paper the flange dimensions are 3.5 mm and the frame dimensions 0.7 mm.
 */
function twoSheets(units: 'mm' | 'in' = 'mm'): CadDocument {
  const doc = createBlankDocument('Project', units);
  const k = units === 'in' ? 1 / 25.4 : 1;
  const b = makeBaseProps(doc);
  const P = (x: number, y: number) => ({ x: x * k, y: y * k });
  const dim = (id: string, p1: [number, number], p2: [number, number], t: [number, number], extra: Partial<Dim> = {}) =>
    ({ ...b, id, layer: 'DIM', type: 'dimension', dimType: 'linear', p1: P(...p1), p2: P(...p2), textPos: P(...t), ...extra }) as CadEntity;
  doc.layers.push({ name: 'DIM', color: '#ffeb3b', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true });
  doc.dimStyle = { ...doc.dimStyle, textHeight: 3.5 * k, arrowSize: 1.8 * k, scale: 1 };
  doc.dimStyles = (doc.dimStyles ?? []).map((s) => (s.name === doc.dimStyle.name ? { ...doc.dimStyle } : s));
  doc.entities = [
    { ...b, id: 'fl', type: 'polyline', closed: true, vertices: [P(0, 0), P(120, 0), P(120, 80), P(0, 80)] } as CadEntity,
    dim('fl-w', [0, 0], [120, 0], [60, -12]),
    dim('fl-h', [120, 0], [120, 80], [134, 40]),
    { ...b, id: 'fr', type: 'polyline', closed: true, vertices: [P(600, 0), P(2100, 0), P(2100, 1000), P(600, 1000)] } as CadEntity,
    dim('fr-w', [600, 0], [2100, 0], [1350, -90]),
    dim('fr-h', [2100, 0], [2100, 1000], [2210, 500]),
  ];
  const vp = (id: string, x: number, y: number, w: number, h: number, cx: number, cy: number, scale: number): PaperViewport => ({
    id, x, y, width: w, height: h, camera: { ...P(cx, cy), zoom: 1 }, scale, locked: true, frozenLayers: [],
  });
  const sheet = (id: string, name: string, paperSize: 'A4' | 'A3', scale: number, v: PaperViewport): LayoutConfig => ({
    id, name, paperSize, orientation: 'landscape', scale, monochrome: false, showTitleBlock: false,
    title: name, author: '', drawingNumber: '', revision: '', viewports: [v],
  });
  doc.layouts = [
    sheet('s1', 'Sheet 1 Flange', 'A4', 1, vp('v1', 20, 35, 240, 155, 60, 40, 1)),
    sheet('s2', 'Sheet 2 Frame', 'A3', 5, vp('v2', 20, 42, 380, 240, 1350, 500, 5)),
  ];
  return doc;
}

const sheetOf = (doc: CadDocument, id: string) => doc.layouts.find((l) => l.id === id)!;
const ids = (uses: { dim: { id: string } }[]) => [...new Set(uses.map((u) => u.dim.id))].sort();
const plan = (doc: CadDocument, id: string, name = sheetOf(doc, id).name) =>
  planDimFix(doc, sheetDimUses(doc, sheetOf(doc, id)), checkDimLegibility(doc, sheetOf(doc, id)), otherSheetDims(doc, doc.layouts, id), name);
const textOn = (doc: CadDocument, id: string) => sheetDimUses(doc, sheetOf(doc, id)).map((u) => Number(u.textMm.toFixed(2)));

describe('dimension check per sheet (Publish and Plot)', () => {
  it('checks notes and dimensions at the visible viewport scale without changing the other sheet', () => {
    const doc = twoSheets();
    const frame = sheetOf(doc, 's2');
    frame.scale = 1; // The frame viewport explicitly prints at 1:5.
    const note = { ...makeBaseProps(doc), type: 'text' as const, text: 'FRAME', height: 3.5, standardHeight: 3.5, rotation: 0, align: 'left' as const };
    doc.entities.push(
      { ...note, id: 'flange-note', position: { x: 20, y: 30 } },
      { ...note, id: 'frame-note', position: { x: 900, y: 400 } },
    );
    const check = checkDimLegibility(doc, frame);
    expect(check).toMatchObject({ scale: 5, textMm: 0.7, notes: { scale: 5, small: 1, automatic: 1 } });
    expect([...check!.notes!.ids]).toEqual(['frame-note']);
    const proposal = plan(doc, 's2');
    expect(proposal?.kind).toBe('sheetOnly');
    if (proposal?.kind !== 'sheetOnly') throw new Error('Expected a sheet-only fix');
    const fixed = deserializeProject(serializeProject(applyPlotFix(doc, proposal.patch)));
    expect(publishDimChecks(fixed, fixed.layouts)).toEqual([]);
    const remaining = checkDimLegibility(fixed, sheetOf(fixed, 's2'));
    expect(remaining).toMatchObject({ checked: 0, notes: { small: 1 } });
    expect(checkDimLegibility(fixed, sheetOf(fixed, 's1'))).toBeNull();
    const adjusted = applyPlotFix(fixed, { styles: [], entities: new Map() }, remaining!.notes);
    expect(adjusted.entities.slice(-2)).toMatchObject([{ height: 3.5 }, { height: 17.5 }]);
    expect(textOn(adjusted, 's1')).toEqual([3.5, 3.5]);
    expect(checkDimLegibility(adjusted, sheetOf(adjusted, 's2'))).toBeNull();
  });

  it('respects fixed paper heights in selected sheets and only adjusts the remaining dimension', () => {
    const doc = twoSheets();
    doc.entities = doc.entities.map((e) => e.type === 'dimension' && e.id === 'fr-w' ? { ...e, paperHeightMm: 3.5 } : e);
    expect(publishDimChecks(doc, [sheetOf(doc, 's1')])).toEqual([]);
    expect(textOn(doc, 's2')).toEqual([3.5, 0.7]);
    const proposal = plan(doc, 's2');
    expect(proposal).toMatchObject({ kind: 'sheetOnly', count: 1 });
    if (proposal?.kind !== 'sheetOnly') return;
    expect([...proposal.patch.entities.keys()]).toEqual(['fr-h']);
    const fixed = deserializeProject(serializeProject(applyDimScalePatch(doc, proposal.patch)));
    expect(textOn(fixed, 's2')).toEqual([3.5, 3.5]);
    expect(publishDimChecks(fixed, fixed.layouts)).toEqual([]);
  });

  it('reproduces the finding: the old one-click fix for 1:5 turns sheet 1 text into 17.5 mm', () => {
    const doc = twoSheets();
    expect(checkDimLegibility(doc, sheetOf(doc, 's2'))).toMatchObject({ status: 'tooSmall', scale: 5, fixKind: 'scale', fixFactor: 5 });
    const old = applyLegibleDimScale(doc, 5);
    expect(textOn(old, 's2')).toEqual([3.5, 3.5]);
    expect(textOn(old, 's1')).toEqual([17.5, 17.5]);
  });

  it('counts only the dimensions a viewport shows, at that viewport\'s scale', () => {
    const doc = twoSheets();
    const s1 = sheetDimUses(doc, sheetOf(doc, 's1'));
    const s2 = sheetDimUses(doc, sheetOf(doc, 's2'));
    expect(ids(s1)).toEqual(['fl-h', 'fl-w']);
    expect(ids(s2)).toEqual(['fr-h', 'fr-w']);
    expect(s1.every((u) => u.scale === 1) && s2.every((u) => u.scale === 5)).toBe(true);
    expect(checkDimLegibility(doc, sheetOf(doc, 's1'))).toBeNull();
  });

  it('Publish names each sheet with illegible dimensions, its scale and the text height on paper', () => {
    const doc = twoSheets();
    const checks = publishDimChecks(doc, doc.layouts);
    expect(checks.map((c) => c.name)).toEqual(['Sheet 2 Frame']);
    expect(checks[0]).toMatchObject({ paperSize: 'A3', result: { status: 'tooSmall', scale: 5 } });
    expect(checks[0].result.textMm).toBeCloseTo(0.7, 9);
  });

  it('Plot offers a fix for this sheet only when no shared scale exists, and says why', () => {
    const doc = twoSheets();
    const p = plan(doc, 's2')!;
    expect(p.kind).toBe('sheetOnly');
    if (p.kind !== 'sheetOnly') return;
    expect(p.count).toBe(2);
    expect(p.factorMin).toBe(5);
    expect(p.factorMax).toBe(5);
    expect(p.shared.count).toBe(0);
    expect(p.conflict).toMatchObject({ name: 'Sheet 1 Flange', scale: 1, ok: false });
    expect(p.conflict!.afterMm).toBeCloseTo(17.5, 9);
    const fixed = applyDimScalePatch(doc, p.patch);
    // One document change: sheet 2 prints legibly, sheet 1 and the style stay as they were.
    expect(textOn(fixed, 's2')).toEqual([3.5, 3.5]);
    expect(textOn(fixed, 's1')).toEqual([3.5, 3.5]);
    expect(fixed.dimStyle).toBe(doc.dimStyle);
    expect((fixed.entities.find((e) => e.id === 'fr-w') as Dim).dimScale).toBe(5);
    expect((fixed.entities.find((e) => e.id === 'fl-w') as Dim).dimScale).toBeUndefined();
    expect(doc.entities.find((e) => e.id === 'fr-w')).not.toHaveProperty('dimScale');
    expect(checkDimLegibility(fixed, sheetOf(fixed, 's2'))).toBeNull();
    // A new dimension drawn afterwards follows the style, so the check warns about it again.
    const b = makeBaseProps(fixed);
    const later = { ...fixed, entities: [...fixed.entities, { ...b, id: 'new', layer: 'DIM', type: 'dimension', dimType: 'linear', p1: { x: 600, y: 1000 }, p2: { x: 2100, y: 1000 }, textPos: { x: 1350, y: 1060 } } as CadEntity] };
    expect(checkDimLegibility(later, sheetOf(later, 's2'))).toMatchObject({ status: 'tooSmall', tooSmall: 1 });
  });

  it('does not call a sheet spoiled that was already hard to read and only gets better', () => {
    const doc = twoSheets();
    // Tiny arrows: sheet 1 (1:1) needs only bigger arrows. Sheet 2 (1:5) already prints 0.7 mm text, which the
    // arrow fix leaves alone, and its arrows grow too: that is not a reason to refuse the fix on sheet 1.
    doc.dimStyle = { ...doc.dimStyle, arrowSize: 0.2 };
    const p = plan(doc, 's1')!;
    expect(p.kind).toBe('style');
    if (p.kind !== 'style') return;
    expect(p.effects).toHaveLength(1);
    expect(p.effects[0]).toMatchObject({ name: 'Sheet 2 Frame', scale: 5, what: 'arrows', ok: true });
    expect(p.effects[0].afterMm).toBeGreaterThan(p.effects[0].beforeMm);
    const fixed = applyDimScalePatch(doc, p.patch);
    expect(fixed.dimStyle.textHeight).toBe(3.5);
    expect(fixed.dimStyle.arrowSize).toBeGreaterThanOrEqual(1.8);
    expect(textOn(fixed, 's2')).toEqual([0.7, 0.7]);
  });

  it('keeps the usual style fix when the other sheets stay legible, and names them', () => {
    const doc = twoSheets();
    // Sheet 1 at 1:2 instead of 1:1: the style fix (5) would give 8.75 mm there, a shared 3 suits both.
    doc.layouts[0] = { ...doc.layouts[0], scale: 2, viewports: [{ ...doc.layouts[0].viewports![0], scale: 2 }] };
    const p = plan(doc, 's2')!;
    expect(p.kind).toBe('common');
    if (p.kind !== 'common') return;
    expect(p.factor).toBe(3);
    expect(p.effects).toHaveLength(1);
    expect(p.effects[0]).toMatchObject({ name: 'Sheet 1 Flange', scale: 2, ok: true });
    expect(p.effects[0].afterMm).toBeCloseTo(5.25, 9);
    const fixed = applyDimScalePatch(doc, p.patch);
    expect(fixed.dimStyle.scale).toBe(3);
    expect(checkDimLegibility(fixed, sheetOf(fixed, 's1'))).toBeNull();
    expect(checkDimLegibility(fixed, sheetOf(fixed, 's2'))).toBeNull();

    // Sheet 1 at 1:4: the style fix already suits both, so Plot offers it and names sheet 1 (3.5 → 4.4 mm).
    doc.layouts[0] = { ...doc.layouts[0], scale: 4, viewports: [{ ...doc.layouts[0].viewports![0], scale: 4 }] };
    const q = plan(doc, 's2')!;
    expect(q).toMatchObject({ kind: 'style', factor: 5 });
    if (q.kind !== 'style') return;
    expect(q.effects[0]).toMatchObject({ name: 'Sheet 1 Flange', scale: 4, ok: true });
    expect(q.effects[0].beforeMm).toBeCloseTo(0.875, 9);
    expect(q.effects[0].afterMm).toBeCloseTo(4.375, 9);
  });

  it('offers no button when every illegible dimension also prints on another sheet', () => {
    const doc = twoSheets();
    // A 1:1 detail sheet shows the frame's corner: both frame dimensions reach into it.
    doc.layouts.push({
      ...doc.layouts[0], id: 's3', name: 'Detail', viewports: [{ ...doc.layouts[0].viewports![0], id: 'v3', camera: { x: 2100, y: 0, zoom: 1 } }],
    });
    const p = plan(doc, 's2')!;
    expect(p.kind).toBe('blocked');
    if (p.kind !== 'blocked') return;
    expect(p.shared).toEqual({ count: 2, sheets: ['Detail'] });
    expect(p.conflict).toMatchObject({ ok: false });

    // Frozen in the detail viewport, the dimensions no longer print there: the sheet-only fix is back.
    doc.layouts[2] = { ...doc.layouts[2], viewports: [{ ...doc.layouts[2].viewports![0], frozenLayers: ['DIM'] }] };
    expect(plan(doc, 's2')).toMatchObject({ kind: 'sheetOnly', count: 2 });
  });

  it('changes only the dimensions this sheet prints alone, and names the rest', () => {
    const doc = twoSheets();
    doc.layouts.push({
      ...doc.layouts[0], id: 's3', name: 'Detail', viewports: [{ ...doc.layouts[0].viewports![0], id: 'v3', camera: { x: 2210, y: 500, zoom: 1 } }],
    });
    const p = plan(doc, 's2')!;
    expect(p.kind).toBe('sheetOnly');
    if (p.kind !== 'sheetOnly') return;
    expect(p.count).toBe(1);
    expect([...p.patch.entities.keys()]).toEqual(['fr-w']);
    expect(p.shared).toEqual({ count: 1, sheets: ['Detail'] });
  });

  it('leaves dimensions on locked layers alone and counts them', () => {
    const doc = twoSheets();
    doc.layers.push({ ...doc.layers.find((l) => l.name === 'DIM')!, name: 'DIM-LOCKED', locked: true });
    doc.entities = doc.entities.map((e) => (e.id === 'fr-h' ? { ...e, layer: 'DIM-LOCKED' } : e));
    const p = plan(doc, 's2')!;
    expect(p).toMatchObject({ kind: 'sheetOnly', count: 1, locked: 1 });
    doc.entities = doc.entities.map((e) => (e.id === 'fr-w' ? { ...e, layer: 'DIM-LOCKED' } : e));
    expect(plan(doc, 's2')).toMatchObject({ kind: 'blocked', locked: 2 });
  });

  it('counts each viewport of a sheet at its own scale and a viewport without dimensions not at all', () => {
    const doc = twoSheets();
    // One A3 sheet: the frame at 1:5 and the flange at 1:1, plus an empty 1:10 viewport far away.
    const s2 = doc.layouts[1];
    doc.layouts = [{
      ...s2,
      viewports: [
        { ...s2.viewports![0], width: 330, camera: { x: 1400, y: 500, zoom: 1 } },
        { ...doc.layouts[0].viewports![0], id: 'v-fl', x: 352, y: 42, width: 65, height: 110, camera: { x: 120, y: 40, zoom: 1 } },
        { ...doc.layouts[0].viewports![0], id: 'v-empty', x: 352, y: 160, width: 60, height: 60, camera: { x: 9000, y: 9000, zoom: 1 }, scale: 10 },
      ],
    }];
    const uses = sheetDimUses(doc, doc.layouts[0]);
    expect(uses.map((u) => `${u.dim.id}@${u.scale}`).sort()).toEqual(['fl-h@1', 'fl-w@1', 'fr-h@5', 'fr-w@5']);
    // The style fix would print the flange at 17.5 mm on the same sheet: the frame alone gets its own scale.
    const p = plan(doc, s2.id)!;
    expect(p).toMatchObject({ kind: 'sheetOnly', count: 2 });
    expect(p.kind === 'sheetOnly' && p.conflict).toMatchObject({ name: s2.name, scale: 1, ok: false });
  });

  it('counts dimensions drawn on the sheet itself at 1:1', () => {
    const doc = twoSheets();
    const b = makeBaseProps(doc);
    doc.layouts[1] = {
      ...doc.layouts[1],
      paperEntities: [{ ...b, id: 'paper-d', layer: 'DIM', type: 'dimension', dimType: 'linear', p1: { x: 20, y: 30 }, p2: { x: 120, y: 30 }, textPos: { x: 70, y: 25 } } as CadEntity],
    };
    const uses = sheetDimUses(doc, doc.layouts[1]);
    const paper = uses.find((u) => u.paper)!;
    expect(paper.textMm).toBeCloseTo(3.5, 9);
    // A shared style fix (5) would print it at 17.5 mm on this very sheet: the frame alone is changed.
    const p = plan(doc, 's2')!;
    expect(p).toMatchObject({ kind: 'sheetOnly', count: 2 });
    const fixed = applyDimScalePatch(doc, (p as Extract<typeof p, { kind: 'sheetOnly' }>).patch);
    expect(sheetDimUses(fixed, fixed.layouts[1]).map((u) => Number(u.textMm.toFixed(2))).sort()).toEqual([3.5, 3.5, 3.5]);
  });

  it('uses a dimension\'s own scale and a style\'s own scale, and overwrites only illegible ones', () => {
    const doc = twoSheets();
    doc.dimStyles = [...(doc.dimStyles ?? []), { ...doc.dimStyle, name: 'FRAME-5', scale: 5 }];
    doc.entities = doc.entities.map((e) =>
      e.id === 'fr-w' ? ({ ...e, styleName: 'FRAME-5' } as CadEntity) : e.id === 'fr-h' ? ({ ...e, dimScale: 2 } as CadEntity) : e,
    );
    expect(textOn(doc, 's2').sort()).toEqual([1.4, 3.5]);
    const p = plan(doc, 's2')!;
    expect(p.kind).not.toBe('blocked');
    const fixed = applyDimScalePatch(doc, (p as { patch: Parameters<typeof applyDimScalePatch>[1] }).patch);
    expect((fixed.entities.find((e) => e.id === 'fr-h') as Dim).dimScale).toBe(5);
    expect(fixed.entities.find((e) => e.id === 'fr-w')).toBe(doc.entities.find((e) => e.id === 'fr-w'));
    expect(fixed.dimStyles!.find((s) => s.name === 'FRAME-5')!.scale).toBe(5);
    expect(checkDimLegibility(fixed, sheetOf(fixed, 's2'))).toBeNull();
    expect(checkDimLegibility(fixed, sheetOf(fixed, 's1'))).toBeNull();
  });

  it('works the same in an inch drawing (text 0.1378 in prints 3.5 mm at 1:1 and 0.7 mm at 1:5)', () => {
    const doc = twoSheets('in');
    const checks = publishDimChecks(doc, doc.layouts);
    expect(checks.map((c) => c.name)).toEqual(['Sheet 2 Frame']);
    expect(checks[0].result.textMm).toBeCloseTo(0.7, 6);
    const p = plan(doc, 's2')!;
    expect(p).toMatchObject({ kind: 'sheetOnly', count: 2 });
    expect(p.kind === 'sheetOnly' && p.conflict!.afterMm).toBeCloseTo(17.5, 6);
    const fixed = applyDimScalePatch(doc, (p as Extract<typeof p, { kind: 'sheetOnly' }>).patch);
    expect(textOn(fixed, 's2')).toEqual([3.5, 3.5]);
    expect(textOn(fixed, 's1')).toEqual([3.5, 3.5]);
  });
});

describe('the sheet-only fix is kept and printed', () => {
  const fixedDoc = () => {
    const doc = twoSheets();
    const p = plan(doc, 's2')!;
    return applyDimScalePatch(doc, (p as Extract<typeof p, { kind: 'sheetOnly' }>).patch);
  };
  const scales = (doc: CadDocument) =>
    // In drawing order (DXF and DWG give the objects new ids).
    doc.entities.filter((e): e is Dim => e.type === 'dimension').map((e) => e.dimScale ?? null);

  it('survives F2D, DXF and DWG', async () => {
    const doc = fixedDoc();
    const want = [null, null, 5, 5]; // fl-w, fl-h, fr-w, fr-h
    expect(scales(doc)).toEqual(want);
    expect(scales(deserializeProject(serializeProject(doc)))).toEqual(want);
    expect(scales(parseDxf(writeDxf(doc), 'p.dxf'))).toEqual(want);
    const dwg = (await parseDwg(writeDwgR2000WithReport(doc).bytes, 'p.dwg')).doc;
    expect(scales(dwg)).toEqual(want);
  });

  it('prints the measured text heights in the saved PDF: 3.5 mm on both sheets', async () => {
    const doc = fixedDoc();
    const heights = async (id: string) => {
      const pdf = exportMultiLayoutPdf(doc, [id], { includeLayers: false });
      const { doc: back } = await importPdfToCadDocument(pdf, `${id}.pdf`);
      return back.entities
        .filter((e): e is Extract<CadEntity, { type: 'text' }> => e.type === 'text' && /^\d+(\.\d+)?$/.test(e.text.trim()))
        .map((e) => `${e.text.trim()}:${e.height.toFixed(1)}`)
        .sort();
    };
    expect(await heights('s1')).toEqual(['120.00:3.5', '80.00:3.5']);
    expect(await heights('s2')).toEqual(['1000.00:3.5', '1500.00:3.5']);
  });

  it('checks a large drawing with many sheets in a small part of the time the PDF of those sheets takes', () => {
    // 1 000 parts with 2 dimensions each (7 000 entities) on 12 A3 sheets with two viewports each.
    const doc = createBlankDocument('Large', 'mm');
    const b = makeBaseProps(doc);
    const ents: CadEntity[] = [];
    for (let i = 0; i < 40; i++) for (let j = 0; j < 25; j++) {
      const x = i * 200, y = j * 150;
      const line = (k: string, p1: { x: number; y: number }, p2: { x: number; y: number }) => ents.push({ ...b, id: `l${i}_${j}_${k}`, type: 'line', p1, p2 } as CadEntity);
      line('a', { x, y }, { x: x + 100, y });
      line('b', { x: x + 100, y }, { x: x + 100, y: y + 60 });
      line('c', { x: x + 100, y: y + 60 }, { x, y: y + 60 });
      line('d', { x, y: y + 60 }, { x, y });
      line('e', { x: x + 20, y: y + 20 }, { x: x + 80, y: y + 40 });
      ents.push({ ...b, id: `d${i}_${j}_w`, type: 'dimension', dimType: 'linear', linearDir: 'horizontal', p1: { x, y }, p2: { x: x + 100, y }, textPos: { x: x + 50, y: y - 12 } } as CadEntity);
      ents.push({ ...b, id: `d${i}_${j}_h`, type: 'dimension', dimType: 'linear', linearDir: 'vertical', p1: { x: x + 100, y }, p2: { x: x + 100, y: y + 60 }, textPos: { x: x + 115, y: y + 30 } } as CadEntity);
    }
    doc.entities = ents;
    doc.layouts = Array.from({ length: 12 }, (_, k): LayoutConfig => ({
      id: `s${k}`, name: `Sheet ${k}`, paperSize: 'A3', orientation: 'landscape', scale: 5, monochrome: false, showTitleBlock: true,
      title: '', author: '', drawingNumber: '', revision: '',
      viewports: [
        { id: `v${k}a`, x: 20, y: 40, width: 250, height: 220, camera: { x: 600 * k, y: 300 * (k % 6), zoom: 1 }, scale: k % 2 ? 5 : 10, locked: true, frozenLayers: [] },
        { id: `v${k}b`, x: 280, y: 40, width: 120, height: 120, camera: { x: 600 * k + 50, y: 300 * (k % 6) + 30, zoom: 1 }, scale: 1, locked: true, frozenLayers: [] },
      ],
    }));
    const ids = doc.layouts.map((l) => l.id);
    // CPU time of this thread (a busy PC does not count), summed over three runs because the clock moves in steps
    // of about 16 ms on Windows. Each check gets a fresh copy of the drawing so nothing is answered from memory.
    const best = (f: () => unknown) => { const t0 = cpuNow(); f(); f(); f(); return cpuNow() - t0; };
    const checks = publishDimChecks({ ...doc }, doc.layouts);
    expect(checks).toHaveLength(12);
    expect(checks.every((c) => c.result.checked > 0)).toBe(true);
    const check = best(() => publishDimChecks({ ...doc }, doc.layouts));
    const pdf = best(() => exportMultiLayoutPdf(doc, ids));
    console.log(`[speed] dimension check of 12 sheets: ${check.toFixed(0)} ms, PDF of the same sheets: ${pdf.toFixed(0)} ms (3 runs each, CPU time)`);
    expect(check / pdf).toBeLessThan(0.5);
  }, 120_000);
});
