import { beforeAll, describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  makeBaseProps,
  resolveDimStyle,
  type CadDocument,
  type CircleEntity,
  type DimensionEntity,
  type LineEntity,
  type PolylineEntity,
} from '@core/index';
import { commandHistoryLine, commandPrompt } from '@core/commandDisplay';
import { commandOutcomeText } from '@core/commandOutcomeText';
import { SUPPORTED_APP_LANGUAGES, loadAppLanguage, type AppLanguage } from '@core/i18n';
import * as entityOps from '@core/entityOps';
import { handleCommandInput, startCommand } from './commandRunner';
import { smartDimInput, startSmartDim } from './smartDim';

function addLine(doc: CadDocument, x1: number, y1: number, x2: number, y2: number): LineEntity {
  const e: LineEntity = { ...makeBaseProps(doc), type: 'line', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } };
  doc.entities.push(e);
  return e;
}

function addCircle(doc: CadDocument, x: number, y: number, r: number): CircleEntity {
  const e: CircleEntity = { ...makeBaseProps(doc), type: 'circle', center: { x, y }, radius: r };
  doc.entities.push(e);
  return e;
}

function addClosedRect(doc: CadDocument, x: number, y: number, w: number, h: number): PolylineEntity {
  const e: PolylineEntity = {
    ...makeBaseProps(doc),
    type: 'polyline',
    closed: true,
    vertices: [
      { x, y },
      { x: x + w, y },
      { x: x + w, y: y + h },
      { x, y: y + h },
    ],
  };
  doc.entities.push(e);
  return e;
}

describe('smartdim-join-02: SMARTDIM & JOIN behavior and guidance', () => {
  describe('1. SMARTDIM without selection never warns before the user picks', () => {
    it('guides a single window pick on separate closed parts, including after All or a multi-part preselection', async () => {
      const doc = createBlankDocument('Plates', 'mm');
      for (const x of [0, 155, 310]) {
        addClosedRect(doc, x, 0, 100, 70);
        addCircle(doc, x + 23, 35, 8);
        if (x === 310) addClosedRect(doc, x + 54, 29, 30, 12);
        else addCircle(doc, x + 77, 35, 8);
      }
      const all = new Set(doc.entities.map(e => e.id));
      const pick = startCommand('SMARTDIM', doc, new Set()).nextState!;
      expect(pick.mode).toBe('SELECT');
      expect(pick.options.map(o => o.keyword)).toEqual(['W', 'DONE']);
      expect(pick.prompt).toMatch(/one part.*holes.*preview/i);
      for (const lang of SUPPORTED_APP_LANGUAGES) {
        await loadAppLanguage(lang);
        if (lang !== 'en') expect(commandPrompt(pick, lang), lang).not.toBe(pick.prompt);
      }
      const input = (state: typeof pick, text: string) => handleCommandInput(state, text, doc, null, 0.1);
      const multiple = input(input(input(pick, 'W').nextState!, '-10,-10').nextState!, '420,80').nextState!;
      expect(multiple.entityIds).toHaveLength(9);
      for (const reset of [
        startCommand('SMARTDIM', doc, new Set([...all].slice(0, 6))),
        startCommand('SMARTDIM', doc, all),
        input(multiple, 'DONE'),
      ]) {
        expect(reset.selection?.size).toBe(0);
        const state = reset.nextState!;
        expect(state.entityIds).toEqual([]);
        expect(state.options).toEqual(pick.options);
        expect(state.prompt).toMatch(/multiple parts.*cleared.*one part/i);
        expect(reset.logs).toHaveLength(1);
        for (const lang of SUPPORTED_APP_LANGUAGES) {
          const reason = commandHistoryLine(reset.logs![0], lang);
          if (lang !== 'en') expect(reason, lang).not.toBe(reset.logs![0]);
          expect(commandPrompt(state, lang), lang).toContain(reason);
        }
      }
      const hole = startSmartDim(doc, new Set([doc.entities[1].id])).nextState!;
      expect(hole.prompt).toMatch(/only holes/i);
      expect(hole.options).toEqual(pick.options);
      for (const state of [input(pick, 'ALL').nextState!, input(pick, 'DONE').nextState!]) {
        expect(state.prompt).toBe(pick.prompt);
        expect(state.entityIds).toEqual([]);
        expect(state.options).toEqual(pick.options);
      }
      const first = input(input(pick, 'W').nextState!, '140,-10').nextState!;
      const box = input(first, '265,80').nextState!;
      expect(box.entityIds).toEqual([...all].slice(3, 6));
      const preview = input(box, 'DONE').nextState!;
      expect(preview.prompt).toMatch(/^Preview · 3 selected/);
      expect(preview.pendingEntities?.length).toBeGreaterThan(2);
      expect(input(preview, 'PICK').nextState!.options).toEqual(pick.options);
      const apply = input(preview, 'APPLY');
      expect(apply.pushUndo).toBe(true);
      expect(apply.docPatch!(doc).entities).toHaveLength(9 + preview.pendingEntities!.length);
    });

    it('retains the gap warning when a second profile has loose ends', () => {
      const doc = createBlankDocument('Gap', 'mm');
      addClosedRect(doc, 0, 0, 100, 70);
      const open = addClosedRect(doc, 155, 0, 100, 70);
      open.closed = false;
      open.vertices.push({ x: 155, y: 0.4 });
      const pick = startSmartDim(doc, new Set(doc.entities.map(e => e.id))).nextState!;
      expect(pick.prompt).toMatch(/gaps/i);
      expect(pick.entityIds).toHaveLength(2);
    });

    it('starts in clean pick mode without hole/contour warnings on multi-part or messy drawings', () => {
      // Multi-part drawing with nested/overlapping circles and separate outlines (like K1 DA/DE/SV)
      const doc = createBlankDocument('MultiPart', 'mm');
      addClosedRect(doc, 0, 0, 120, 80);
      addCircle(doc, 30, 40, 10);
      addCircle(doc, 35, 40, 10); // overlapping holes
      addClosedRect(doc, 200, 0, 60, 40);

      const res = startSmartDim(doc, new Set());
      expect(res.nextState?.name).toBe('SMARTDIM');
      expect(res.nextState?.mode).toBe('SELECT');
      // Must explain briefly what to pick and what happens next, with NO warning before picking
      expect(res.nextState?.prompt).toMatch(/outline/i);
      expect(res.nextState?.prompt).toMatch(/preview/i);
      expect(res.nextState?.prompt).not.toMatch(/overlapping|nested|cannot verify|separate outlines|gaps/i);
      expect(res.logs ?? []).toEqual([]);
    });

    it('starts in clean pick mode without warnings when drawing has a closed part plus an inner/open contour', () => {
      const doc = createBlankDocument('WithCutout', 'mm');
      addClosedRect(doc, 0, 0, 160, 80);
      addClosedRect(doc, 50, 20, 40, 30); // inner cutout
      addLine(doc, 180, 0, 220, 0); // loose line

      const res = startSmartDim(doc, new Set());
      expect(res.nextState?.name).toBe('SMARTDIM');
      expect(res.nextState?.mode).toBe('SELECT');
      expect(res.nextState?.prompt).toMatch(/preview/i);
      expect(res.nextState?.prompt).not.toMatch(/internal|disconnected|open|cannot verify|gaps/i);
      expect(res.logs ?? []).toEqual([]);
    });

    it('shows targeted warning with remedy only AFTER the user selects problematic geometry', () => {
      const doc = createBlankDocument('BadSelection', 'mm');
      addClosedRect(doc, 0, 0, 120, 80);
      const c1 = addCircle(doc, 30, 40, 10);
      const c2 = addCircle(doc, 35, 40, 10);

      const res = startSmartDim(doc, new Set([doc.entities[0].id, c1.id, c2.id]));
      expect(res.nextState?.name).toBe('SMARTDIM');
      expect(res.nextState?.mode).toBe('SELECT');
      expect(res.nextState?.prompt).toMatch(/overlapping|nested/i);
      expect(res.nextState?.prompt).toMatch(/select/i);
    });

    it('handles selection with no measurable geometry (only text) without a dead end', () => {
      const doc = createBlankDocument('TextOnly', 'mm');
      addClosedRect(doc, 0, 0, 100, 60);
      const txt = {
        ...makeBaseProps(doc),
        type: 'text' as const,
        position: { x: 10, y: 10 },
        text: 'LABEL',
        height: 3.5,
        rotation: 0,
        align: 'left' as const,
      };
      doc.entities.push(txt);

      const res = startSmartDim(doc, new Set([txt.id]));
      expect(res.nextState?.name).toBe('SMARTDIM');
      expect(res.nextState?.mode).toBe('SELECT');
      expect(res.nextState?.entityIds).toEqual([]);
      expect(res.nextState?.prompt).toMatch(/outline/i);
    });
  });

  describe('2. SMARTDIM text follows dim style & scale, is zoom-independent, adds no unwanted centerlines, and never auto-zooms', () => {
    it('keeps active dimStyle textHeight and scale regardless of part size or camera zoom', () => {
      const makeDoc = (zoom: number) => {
        const doc = createBlankDocument('Cutout', 'mm');
        doc.layers = doc.layers.filter((l) => l.name !== 'CENTER');
        doc.dimStyle = { ...doc.dimStyle, name: 'ShopStyle', textHeight: 2.5, arrowSize: 2.5, scale: 2 };
        doc.dimStyles = [doc.dimStyle];
        doc.camera = { ...doc.camera, zoom };
        // Small 50 x 30 mm cutout where old fitTextHeight would shrink to 1.4 mm mini-text!
        addClosedRect(doc, 0, 0, 50, 30);
        addCircle(doc, 25, 15, 5);
        return doc;
      };

      const docZoomOut = makeDoc(0.25);
      const docZoomIn = makeDoc(8.94);

      const pOut = startSmartDim(docZoomOut, new Set(docZoomOut.entities.map((e) => e.id)));
      const pIn = startSmartDim(docZoomIn, new Set(docZoomIn.entities.map((e) => e.id)));

      // Never auto-zooms in preview or on apply
      expect(pOut.zoomAction).toBeUndefined();
      expect(pIn.zoomAction).toBeUndefined();

      const aOut = smartDimInput(pOut.nextState!, 'APPLY', docZoomOut);
      const aIn = smartDimInput(pIn.nextState!, 'APPLY', docZoomIn);
      expect(aOut.zoomAction).toBeUndefined();
      expect(aIn.zoomAction).toBeUndefined();

      const resOut = aOut.docPatch!(docZoomOut);
      const resIn = aIn.docPatch!(docZoomIn);

      // Must NOT modify doc.dimStyle or invent a SmartDim-* style
      expect(resOut.dimStyle).toEqual(docZoomOut.dimStyle);
      expect((resOut.dimStyles ?? []).some((s) => /^SmartDim-/i.test(s.name))).toBe(false);

      // Must NOT add unwanted centerlines or create a CENTER layer
      expect(resOut.entities.filter((e) => e.layer === 'CENTER')).toHaveLength(0);
      expect(resOut.layers.some((l) => l.name === 'CENTER')).toBe(false);

      const dimsOut = resOut.entities.filter((e): e is DimensionEntity => e.type === 'dimension');
      const dimsIn = resIn.entities.filter((e): e is DimensionEntity => e.type === 'dimension');
      expect(dimsOut.length).toBeGreaterThanOrEqual(3);
      expect(dimsIn.length).toBe(dimsOut.length);

      // Every dimension follows ShopStyle (textHeight 2.5, scale 2 -> 5.0 drawing units) regardless of zoom
      for (let i = 0; i < dimsOut.length; i++) {
        const sOut = resolveDimStyle(dimsOut[i], resOut);
        const sIn = resolveDimStyle(dimsIn[i], resIn);
        expect(dimsOut[i].styleName).toBe('ShopStyle');
        expect(sOut.textHeight).toBe(2.5);
        expect(sOut.scale).toBe(2);
        expect(sIn.textHeight).toBe(sOut.textHeight);
        expect(sIn.scale).toBe(sOut.scale);
        expect(dimsIn[i].textPos.x).toBeCloseTo(dimsOut[i].textPos.x, 6);
        expect(dimsIn[i].textPos.y).toBeCloseTo(dimsOut[i].textPos.y, 6);
      }
    });
  });

  describe('3. JOIN reports only real gaps, separates non-joinable objects, offers 1-click close, and reports closed/open status', () => {
    it('reports closed polyline and lists circles separately without ever saying "gap"', () => {
      const doc = createBlankDocument('PlateWithHoles', 'mm');
      const l1 = addLine(doc, 0, 0, 100, 0);
      const l2 = addLine(doc, 100, 0, 100, 60);
      const l3 = addLine(doc, 100, 60, 0, 60);
      const l4 = addLine(doc, 0, 60, 0, 0);
      const c1 = addCircle(doc, 25, 30, 5);
      const c2 = addCircle(doc, 75, 30, 5);

      const res = startCommand('JOIN', doc, new Set([l1.id, l2.id, l3.id, l4.id, c1.id, c2.id]));
      expect(res.nextState).toBeNull();
      expect(res.docPatch).toBeTruthy();
      expect(res.outcome?.summary).toMatch(/1 closed polyline/i);
      expect(res.outcome?.summary).toMatch(/2 circles cannot be joined/i);
      expect(res.outcome?.summary).not.toMatch(/gap/i);
      expect(res.outcome?.gapPoints).toBeUndefined();
      expect(res.outcome?.joinGapRepair).toBeUndefined();
    });

    it('detects a real 0.4 mm self-gap in a joined open contour, marks the gap, separates circles, and offers 1-click close', () => {
      const doc = createBlankDocument('Deckel2', 'mm');
      const l1 = addLine(doc, 0, 0, 100, 0);
      const l2 = addLine(doc, 100, 0, 100, 60);
      const l3 = addLine(doc, 100, 60, 0, 60);
      const l4 = addLine(doc, 0, 60, 0, 0.4); // 0.4 mm gap at corner (0,0)
      const c1 = addCircle(doc, 50, 30, 6);

      const res = startCommand('JOIN', doc, new Set([l1.id, l2.id, l3.id, l4.id, c1.id]));
      expect(res.nextState).toBeNull();
      expect(res.docPatch).toBeTruthy();
      expect(res.outcome?.summary).toMatch(/1 open polyline/i);
      expect(res.outcome?.summary).toMatch(/0\.4 mm/i);
      expect(res.outcome?.summary).toMatch(/1 circle cannot be joined/i);
      expect(res.outcome?.gapPoints).toHaveLength(2);
      const repair = res.outcome?.joinGapRepair;
      expect(repair).toBeDefined();
      expect(repair?.kind).toBe('closePolyline');
      expect(repair?.measuredGap).toBeCloseTo(0.4, 6);
      expect(repair?.suggestedTol).toBe(0.5);
      expect(repair?.polylineId).toBeTruthy();

      const afterJoin = res.docPatch!(doc);
      const poly = afterJoin.entities.find((e): e is PolylineEntity => e.id === repair!.polylineId);
      expect(poly?.closed).toBe(false);

      const closeFn = (entityOps as unknown as {
        closePolylineGap?: (p: PolylineEntity, tol: number) => PolylineEntity | null;
      }).closePolylineGap;
      expect(closeFn).toBeTypeOf('function');
      const closed = closeFn!(poly!, repair!.suggestedTol!);
      expect(closed?.closed).toBe(true);
      expect(closed?.vertices).toHaveLength(4);
    });

    it('measures real gap and offers 1-click join when some open lines join and another has a 0.4 mm gap alongside a circle', () => {
      const doc = createBlankDocument('PartialWithGap', 'mm');
      const l1 = addLine(doc, 0, 0, 50, 0);
      const l2 = addLine(doc, 50, 0, 50, 40);
      const l3 = addLine(doc, 50.4, 40, 0, 40); // 0.4 mm gap to l2
      const c1 = addCircle(doc, 20, 20, 4);

      const res = startCommand('JOIN', doc, new Set([l1.id, l2.id, l3.id, c1.id]));
      expect(res.docPatch).toBeTruthy();
      expect(res.outcome?.summary).toMatch(/1 open polyline/i);
      expect(res.outcome?.summary).toMatch(/1 not joined.*0\.4 mm/i);
      expect(res.outcome?.summary).toMatch(/1 circle cannot be joined/i);
      expect(res.outcome?.gapPoints).toHaveLength(2);
      expect(res.outcome?.joinGapRepair?.kind).toBe('join');
      expect(res.outcome?.joinGapRepair?.measuredGap).toBeCloseTo(0.4, 6);
      expect(res.outcome?.joinGapRepair?.suggestedTol).toBe(0.5);
      // Circle must NOT be included in joinGapRepair.entityIds
      expect(res.outcome?.joinGapRepair?.entityIds).not.toContain(c1.id);
    });

    it('handles only non-joinable objects (circles or closed polylines) without saying "gap" and without a dead end', () => {
      const doc = createBlankDocument('CirclesOnly', 'mm');
      const c1 = addCircle(doc, 20, 20, 5);
      const c2 = addCircle(doc, 50, 20, 5);

      const res = startCommand('JOIN', doc, new Set([c1.id, c2.id]));
      expect(res.nextState).toBeNull();
      expect(res.outcome?.zero).toBe(true);
      expect(res.outcome?.summary).toMatch(/circles cannot be joined/i);
      expect(res.outcome?.summary).not.toMatch(/gap|touching endpoints/i);
      expect(res.outcome?.gapPoints).toBeUndefined();
      expect(res.outcome?.joinGapRepair?.kind).toBe('pickMore');
    });

    it('handles a single open nearly-closed polyline (alone or with circles) by showing its gap and offering 1-click close', () => {
      const doc = createBlankDocument('SingleOpenPoly', 'mm');
      const poly: PolylineEntity = {
        ...makeBaseProps(doc),
        type: 'polyline',
        closed: false,
        vertices: [
          { x: 0, y: 0 },
          { x: 80, y: 0 },
          { x: 80, y: 50 },
          { x: 0, y: 50 },
          { x: 0, y: 0.35 },
        ],
      };
      doc.entities.push(poly);
      const c1 = addCircle(doc, 40, 25, 5);

      // Selected alone
      const alone = startCommand('JOIN', doc, new Set([poly.id]));
      expect(alone.outcome?.summary).toMatch(/0\.35 mm/i);
      expect(alone.outcome?.gapPoints).toHaveLength(2);
      expect(alone.outcome?.joinGapRepair?.kind).toBe('closePolyline');

      // Selected together with a circle
      const mixed = startCommand('JOIN', doc, new Set([poly.id, c1.id]));
      expect(mixed.outcome?.summary).toMatch(/0\.35 mm/i);
      expect(mixed.outcome?.summary).toMatch(/1 circle cannot be joined/i);
      expect(mixed.outcome?.gapPoints).toHaveLength(2);
      expect(mixed.outcome?.joinGapRepair?.kind).toBe('closePolyline');
    });

    it('reports closed vs open status cleanly when joining multiple contours', () => {
      const doc = createBlankDocument('MixedContours', 'mm');
      // Closed rectangle
      const r1 = addLine(doc, 0, 0, 40, 0);
      const r2 = addLine(doc, 40, 0, 40, 30);
      const r3 = addLine(doc, 40, 30, 0, 30);
      const r4 = addLine(doc, 0, 30, 0, 0);
      // Open L-shape (far apart, no self-gap)
      const o1 = addLine(doc, 100, 0, 140, 0);
      const o2 = addLine(doc, 140, 0, 140, 30);

      const res = startCommand('JOIN', doc, new Set([r1.id, r2.id, r3.id, r4.id, o1.id, o2.id]));
      expect(res.outcome?.summary).toBe('Merged 6 objects into 2 polylines (1 closed, 1 open).');
      expect(res.outcome?.gapPoints).toBeUndefined();
    });

    it('verb-first JOIN with 0 selected enters SELECT mode and completes cleanly on Enter', () => {
      const doc = createBlankDocument('VerbFirstJoin', 'mm');
      const l1 = addLine(doc, 0, 0, 40, 0);
      const l2 = addLine(doc, 40, 0, 40, 30);
      const l3 = addLine(doc, 40, 30, 0, 30);
      const l4 = addLine(doc, 0, 30, 0, 0);

      const start = startCommand('JOIN', doc, new Set());
      expect(start.nextState?.name).toBe('JOIN');
      expect(start.nextState?.mode).toBe('SELECT');

      const withAll = handleCommandInput(start.nextState!, 'ALL', doc, null, 0.1);
      const done = handleCommandInput(withAll.nextState!, '', doc, null, 0.1);
      expect(done.outcome?.summary).toBe('Merged 4 objects into 1 closed polyline.');
      expect(done.docPatch).toBeTruthy();
    });
  });

  describe('4. All new SMARTDIM and JOIN messages translate cleanly in all 13 UI languages', () => {
    const otherLangs = SUPPORTED_APP_LANGUAGES.filter((l): l is Exclude<AppLanguage, 'en'> => l !== 'en');

    beforeAll(async () => {
      await Promise.all(otherLangs.map((l) => loadAppLanguage(l)));
    });

    it('translates SMARTDIM pick prompt and all JOIN outcome/history messages across every non-English language', () => {
      const doc = createBlankDocument('I18nTest', 'mm');
      addClosedRect(doc, 0, 0, 100, 60);
      addClosedRect(doc, 200, 0, 60, 40);
      const pick = startSmartDim(doc, new Set()).nextState!;

      const joinSamples = [
        'JOIN: Merged 4 objects into 1 closed polyline (2 circles cannot be joined).',
        'JOIN: Merged 4 objects into 1 open polyline (0.4 mm gap prevents closing; 1 circle cannot be joined).',
        'JOIN: Merged 6 objects into 2 polylines (1 closed, 1 open).',
        'JOIN: Merged 2 objects into 1 open polyline (1 not joined (0.4 mm gap); 1 circle cannot be joined).',
        'JOIN: Circles cannot be joined — select open lines, arcs, or open polylines.',
        'JOIN: Selected objects cannot be joined — select open lines, arcs, or open polylines.',
        'JOIN: Open contour has a 0.35 mm gap (1 circle cannot be joined).',
        'JOIN: Closed 1 polyline (0.4 mm gap).',
        'JOIN: Joined 2 objects into 1 closed polyline using 0.5 mm gap tolerance.',
        'JOIN: No touching endpoints found (nearest gap: 0.3 mm; 1 circle cannot be joined).',
      ];

      for (const lang of otherLangs) {
        expect(commandPrompt(pick, lang), `${lang} pick prompt`).not.toBe(pick.prompt);
        for (const line of joinSamples) {
          const translated = commandHistoryLine(line, lang);
          expect(translated, `${lang}: ${line}`).not.toBe(line);
          const summary = line.replace(/^JOIN: /, '');
          expect(commandOutcomeText('JOIN', summary, lang), `${lang} outcome: ${summary}`).not.toBe(summary);
        }
      }
    });
  });

  describe('5. smartdim-join-03: JOIN self-gap threshold, U-shape/L-shape/arc continuation, and mm/in parity', () => {
    it.each([
      { units: 'mm' as const, leg: 100, base: 40, arcR: 25, arcGapY: 12 },
      { units: 'in' as const, leg: 4, base: 1.6, arcR: 1, arcGapY: 0.5 },
    ])('continues selecting on U-shape, L-shape, and large-gap arc polyline in $units (never treats intentional opening as an error)', ({ units, leg, base, arcR, arcGapY }) => {
      // 1) U-shape (100 x 40 x 100 -> perimeter 240, opening 40 = 16.7% <= 25%, > 5 mm cap)
      const uDoc = createBlankDocument(`UShape-${units}`, units);
      const uPoly: PolylineEntity = {
        ...makeBaseProps(uDoc),
        type: 'polyline',
        closed: false,
        vertices: [
          { x: 0, y: leg },
          { x: 0, y: 0 },
          { x: base, y: 0 },
          { x: base, y: leg },
        ],
      };
      uDoc.entities.push(uPoly);
      const closingLine = addLine(uDoc, base, leg, 0, leg);

      // Noun-first: 1 U-shape selected + JOIN -> stays in SELECT with U-shape kept, no error banner
      const uStart = startCommand('JOIN', uDoc, new Set([uPoly.id]));
      expect(uStart.outcome).toBeUndefined();
      expect(uStart.nextState?.name).toBe('JOIN');
      expect(uStart.nextState?.mode).toBe('SELECT');
      expect(uStart.nextState?.entityIds).toEqual([uPoly.id]);

      // Picking the closing line next closes the contour cleanly
      const uDone = handleCommandInput(
        { ...uStart.nextState!, entityIds: [uPoly.id, closingLine.id] },
        '',
        uDoc,
        null,
        0.1,
      );
      expect(uDone.outcome?.summary).toBe('Merged 2 objects into 1 closed polyline.');
      expect(uDone.docPatch).toBeTruthy();

      // Verb-first: inside JOIN SELECT with only U-shape picked + Enter -> stays in SELECT with U-shape kept, then closes when line is added
      const verbStart = startCommand('JOIN', uDoc, new Set());
      const verbOnlyU = handleCommandInput({ ...verbStart.nextState!, entityIds: [uPoly.id] }, '', uDoc, null, 0.1);
      expect(verbOnlyU.outcome).toBeUndefined();
      expect(verbOnlyU.nextState?.name).toBe('JOIN');
      expect(verbOnlyU.nextState?.mode).toBe('SELECT');
      expect(verbOnlyU.nextState?.entityIds).toEqual([uPoly.id]);
      expect(verbOnlyU.logs?.join(' ')).not.toMatch(/Open contour has a/i);
      const verbThenClose = handleCommandInput(
        { ...verbOnlyU.nextState!, entityIds: [uPoly.id, closingLine.id] },
        '',
        uDoc,
        null,
        0.1,
      );
      expect(verbThenClose.outcome?.summary).toBe('Merged 2 objects into 1 closed polyline.');

      // Joining 3 loose lines that form a 100 x 40 x 100 U-shape -> simply says "1 open polyline.", NO "gap prevents closing"
      const uLooseDoc = createBlankDocument(`ULoose-${units}`, units);
      const s1 = addLine(uLooseDoc, 0, leg, 0, 0);
      const s2 = addLine(uLooseDoc, 0, 0, base, 0);
      const s3 = addLine(uLooseDoc, base, 0, base, leg);
      const uMerged = startCommand('JOIN', uLooseDoc, new Set([s1.id, s2.id, s3.id]));
      expect(uMerged.outcome?.summary).toBe('Merged 3 objects into 1 open polyline.');
      expect(uMerged.outcome?.gapPoints).toBeUndefined();
      expect(uMerged.outcome?.joinGapRepair).toBeUndefined();

      // 2) L-shape selected alone -> continues in SELECT with L-shape kept
      const lDoc = createBlankDocument(`LShape-${units}`, units);
      const lPoly: PolylineEntity = {
        ...makeBaseProps(lDoc),
        type: 'polyline',
        closed: false,
        vertices: [
          { x: 0, y: 0 },
          { x: leg, y: 0 },
          { x: leg, y: base },
        ],
      };
      lDoc.entities.push(lPoly);
      const lStart = startCommand('JOIN', lDoc, new Set([lPoly.id]));
      expect(lStart.outcome).toBeUndefined();
      expect(lStart.nextState?.name).toBe('JOIN');
      expect(lStart.nextState?.mode).toBe('SELECT');
      expect(lStart.nextState?.entityIds).toEqual([lPoly.id]);

      // 3) Arc polyline with large opening (> 5 mm) -> continues in SELECT
      const aDoc = createBlankDocument(`ArcOpen-${units}`, units);
      const aPoly: PolylineEntity = {
        ...makeBaseProps(aDoc),
        type: 'polyline',
        closed: false,
        vertices: [
          { x: 0, y: 0, bulge: 0.6 },
          { x: arcR * 2, y: 0, bulge: 0.6 },
          { x: 0, y: arcGapY },
        ],
      };
      aDoc.entities.push(aPoly);
      const aStart = startCommand('JOIN', aDoc, new Set([aPoly.id]));
      expect(aStart.outcome).toBeUndefined();
      expect(aStart.nextState?.name).toBe('JOIN');
      expect(aStart.nextState?.mode).toBe('SELECT');
      expect(aStart.nextState?.entityIds).toEqual([aPoly.id]);
    });

    it.each([
      { units: 'mm' as const, leg: 100, base: 40 },
      { units: 'in' as const, leg: 4, base: 1.6 },
    ])('keeps the 1 joinable object selected when circles are also selected in $units so the user can pick more without starting over', ({ units, leg, base }) => {
      const doc = createBlankDocument(`MixedOneOpen-${units}`, units);
      const uPoly: PolylineEntity = {
        ...makeBaseProps(doc),
        type: 'polyline',
        closed: false,
        vertices: [
          { x: 0, y: leg },
          { x: 0, y: 0 },
          { x: base, y: 0 },
          { x: base, y: leg },
        ],
      };
      doc.entities.push(uPoly);
      const c1 = addCircle(doc, base * 0.5, leg * 0.3, base * 0.15);
      const c2 = addCircle(doc, base * 0.5, leg * 0.7, base * 0.15);
      const topLine = addLine(doc, base, leg, 0, leg);

      const res = startCommand('JOIN', doc, new Set([uPoly.id, c1.id, c2.id]));
      expect(res.nextState?.name).toBe('JOIN');
      expect(res.nextState?.mode).toBe('SELECT');
      // The 1 open object stays selected; circles are dropped and explained
      expect(res.nextState?.entityIds).toEqual([uPoly.id]);
      expect(res.selection).toEqual(new Set([uPoly.id]));
      expect(res.logs?.join(' ')).toMatch(/2 circles cannot be joined/i);

      // User picks the closing line right away -> joins cleanly into 1 closed polyline
      const finish = handleCommandInput(
        { ...res.nextState!, entityIds: [...(res.nextState!.entityIds ?? []), topLine.id] },
        '',
        doc,
        null,
        0.1,
      );
      expect(finish.outcome?.summary).toBe('Merged 2 objects into 1 closed polyline.');
    });

    it.each([
      { units: 'mm' as const, w: 100, h: 60, smallGap: 0.4, expectedTol: 0.5 },
      { units: 'in' as const, w: 4, h: 2.4, smallGap: 0.02, expectedTol: 0.02 },
    ])('still offers 1-click close for a small near-closed contour gap in $units while preserving the polyline id to select more objects instead', ({ units, w, h, smallGap, expectedTol }) => {
      const doc = createBlankDocument(`NearClosed-${units}`, units);
      const poly: PolylineEntity = {
        ...makeBaseProps(doc),
        type: 'polyline',
        closed: false,
        vertices: [
          { x: 0, y: 0 },
          { x: w, y: 0 },
          { x: w, y: h },
          { x: 0, y: h },
          { x: 0, y: smallGap },
        ],
      };
      doc.entities.push(poly);
      const c1 = addCircle(doc, w * 0.5, h * 0.5, h * 0.1);

      const alone = startCommand('JOIN', doc, new Set([poly.id]));
      expect(alone.nextState).toBeNull();
      expect(alone.outcome?.gapPoints).toHaveLength(2);
      expect(alone.outcome?.joinGapRepair?.kind).toBe('closePolyline');
      expect(alone.outcome?.joinGapRepair?.suggestedTol).toBe(expectedTol);
      expect(alone.outcome?.joinGapRepair?.polylineId).toBe(poly.id);
      expect(alone.outcome?.joinGapRepair?.entityIds).toEqual([poly.id]);

      const withCircle = startCommand('JOIN', doc, new Set([poly.id, c1.id]));
      expect(withCircle.nextState).toBeNull();
      expect(withCircle.outcome?.summary).toMatch(/1 circle cannot be joined/i);
      expect(withCircle.outcome?.gapPoints).toHaveLength(2);
      expect(withCircle.outcome?.joinGapRepair?.kind).toBe('closePolyline');
      expect(withCircle.outcome?.joinGapRepair?.suggestedTol).toBe(expectedTol);
      expect(withCircle.outcome?.joinGapRepair?.entityIds).toEqual([poly.id]);
    });
  });
});
