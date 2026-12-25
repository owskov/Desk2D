import { beforeAll, describe, expect, it } from 'vitest';
import { arcEndpoints, arcLength, decomposePolyline, dist } from '@geom/index';
import {
  createBlankDocument,
  makeBaseProps,
  withTypedCommaMode,
  type ArcEntity,
  type CadDocument,
  type CadEntity,
  type LineEntity,
  type PolylineEntity,
} from '@core/index';
import { commandChoiceLabel, commandHistoryLine, commandPrompt } from '../libs/core/commandDisplay';
import { loadAppLanguage, SUPPORTED_APP_LANGUAGES, type AppLanguage } from '../libs/core/i18n';
import { runAutoLisp } from '../libs/scripting/lisp';
import { runCadScript } from '../libs/scripting/scriptRunner';
import { handleCommandInput, handleCommandPoint, startCommand } from './commandRunner';
import { commandStepCommaRole } from './commandStepComma';

function polylineTotalLength(pl: PolylineEntity): number {
  let total = 0;
  for (const prim of decomposePolyline(pl.vertices, pl.closed)) {
    total += prim.kind === 'line' ? dist(prim.p1, prim.p2) : arcLength(prim.arc);
  }
  return total;
}

const NON_EN = SUPPORTED_APP_LANGUAGES.filter((l): l is Exclude<AppLanguage, 'en'> => l !== 'en');

beforeAll(async () => {
  await Promise.all(NON_EN.map((l) => loadAppLanguage(l)));
});

function makeDoc(entities: CadEntity[] = []): CadDocument {
  const doc = createBlankDocument();
  doc.entities = entities;
  return doc;
}

function lineEnt(doc: CadDocument, id: string, x1: number, y1: number, x2: number, y2: number): LineEntity {
  return { ...makeBaseProps(doc), id, type: 'line', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } };
}

function arcEnt(doc: CadDocument, id: string, cx: number, cy: number, r: number, a1: number, a2: number, clockwise = false): ArcEntity {
  return { ...makeBaseProps(doc), id, type: 'arc', center: { x: cx, y: cy }, radius: r, startAngle: a1, endAngle: a2, clockwise };
}

function polyEnt(doc: CadDocument, id: string, vertices: Array<{ x: number; y: number; bulge?: number }>, closed = false): PolylineEntity {
  return { ...makeBaseProps(doc), id, type: 'polyline', vertices, closed };
}

describe('LENGTHEN keywords, validation, safe state and geometry (lengthen-noegle-01)', () => {
  it('reproduces K7: D and -10 shorten a 100mm line to 90mm instead of lengthening by +25', () => {
    const doc = makeDoc();
    doc.entities = [lineEnt(doc, 'l1', 0, 0, 100, 0)];

    // Flow A: LENGTHEN -> D -> -10 -> click near right end
    let st = startCommand('LENGTHEN', doc, new Set()).nextState!;
    const afterD = handleCommandInput(st, 'D', doc, null, 2);
    expect(afterD.nextState?.mode).toBe('WAIT_DELTA');
    expect(afterD.logs ?? []).toEqual([]);

    const afterVal = handleCommandInput(afterD.nextState!, '-10', doc, null, 2);
    expect(afterVal.nextState?.mode).toBe('delta');
    expect(afterVal.nextState?.numbers).toEqual([-10]);
    expect(afterVal.nextState?.prompt).toContain('-10');

    const clicked = handleCommandPoint(afterVal.nextState!, { x: 95, y: 0 }, doc, 5);
    expect(clicked.pushUndo).toBe(true);
    const updated = clicked.docPatch!(doc).entities[0] as LineEntity;
    expect(updated.p1).toEqual({ x: 0, y: 0 });
    expect(updated.p2.x).toBeCloseTo(90, 6);
    expect(updated.p2.y).toBeCloseTo(0, 6);

    // Flow B: LENGTHEN -> direct -10 (without D) -> click near right end
    const direct = handleCommandInput(st, '-10', doc, null, 2);
    expect(direct.nextState?.mode).toBe('delta');
    expect(direct.nextState?.numbers).toEqual([-10]);
    expect(direct.nextState?.prompt).toContain('-10');
    const clickedDirect = handleCommandPoint(direct.nextState!, { x: 95, y: 0 }, doc, 5);
    const updatedDirect = clickedDirect.docPatch!(doc).entities[0] as LineEntity;
    expect(updatedDirect.p2.x).toBeCloseTo(90, 6);
  });

  it('accepts every shown keyword (initial and full word) in English and in all 13 UI languages, plus option chip clicks', () => {
    const doc = makeDoc();
    const start = startCommand('LENGTHEN', doc, new Set()).nextState!;
    expect(start.options.map((o) => o.label)).toEqual(['Delta', 'Percent', 'Total']);

    // English keywords (case-insensitive, initial, DE legacy, full word)
    const enCases: Array<[string, string]> = [
      ['D', 'WAIT_DELTA'],
      ['d', 'WAIT_DELTA'],
      ['DE', 'WAIT_DELTA'],
      ['de', 'WAIT_DELTA'],
      ['Delta', 'WAIT_DELTA'],
      ['DELTA', 'WAIT_DELTA'],
      ['P', 'WAIT_PERCENT'],
      ['p', 'WAIT_PERCENT'],
      ['Percent', 'WAIT_PERCENT'],
      ['PERCENT', 'WAIT_PERCENT'],
      ['T', 'WAIT_TOTAL'],
      ['t', 'WAIT_TOTAL'],
      ['Total', 'WAIT_TOTAL'],
      ['TOTAL', 'WAIT_TOTAL'],
    ];
    for (const [kw, expectedMode] of enCases) {
      const res = handleCommandInput(start, kw, doc, null, 2);
      expect(res.nextState?.mode, `EN keyword "${kw}"`).toBe(expectedMode);
    }

    // All 13 languages: shown chip labels and their first letters work, and chip clicks work
    const expectedModes = ['WAIT_DELTA', 'WAIT_PERCENT', 'WAIT_TOTAL'] as const;
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      const shownPrompt = commandPrompt(start, lang);
      start.options.forEach((opt, idx) => {
        const label = commandChoiceLabel(opt, 'LENGTHEN', lang);
        expect(label.length, `${lang} option ${opt.label}`).toBeGreaterThan(0);
        // The prompt shows the localized option word when translated
        if (label !== opt.label) {
          expect(shownPrompt.toLowerCase(), `${lang} prompt`).toContain(label.toLowerCase());
        }
        // Clicking the option chip (sends opt.keyword)
        const clickedChip = handleCommandInput(start, opt.keyword, doc, null, 2);
        expect(clickedChip.nextState?.mode, `${lang} click chip ${opt.keyword}`).toBe(expectedModes[idx]);

        // Full displayed word (original case and lowercase)
        expect(handleCommandInput(start, label, doc, null, 2).nextState?.mode, `${lang} full "${label}"`).toBe(expectedModes[idx]);
        expect(handleCommandInput(start, label.toLowerCase(), doc, null, 2).nextState?.mode, `${lang} lower "${label}"`).toBe(expectedModes[idx]);

        // First character of the displayed word (original case and lowercase)
        const initial = Array.from(label)[0];
        expect(handleCommandInput(start, initial, doc, null, 2).nextState?.mode, `${lang} initial "${initial}" from "${label}"`).toBe(expectedModes[idx]);
        expect(handleCommandInput(start, initial.toLowerCase(), doc, null, 2).nextState?.mode, `${lang} lower initial "${initial}"`).toBe(expectedModes[idx]);
      });
    }
  });

  it('rejects meaningless values for Delta (0), Percent (<=0), Total (<=0) and garbage, and never applies an old value on the next click', () => {
    const doc = makeDoc();
    doc.entities = [lineEnt(doc, 'l1', 0, 0, 100, 0)];
    const start = startCommand('LENGTHEN', doc, new Set()).nextState!;

    // 1. Rejected garbage right after start (+25) must block next click from applying +25
    const badGarbage = handleCommandInput(start, 'abc', doc, null, 2);
    expect(badGarbage.logs?.length).toBeGreaterThan(0);
    expect(badGarbage.nextState?.mode).toBe('WAIT_DELTA');
    expect(badGarbage.nextState?.prompt).not.toContain('25');
    const clickAfterGarbage = handleCommandPoint(badGarbage.nextState!, { x: 95, y: 0 }, doc, 5);
    expect(clickAfterGarbage.docPatch).toBeUndefined();
    expect(clickAfterGarbage.pushUndo).toBeFalsy();
    expect(clickAfterGarbage.logs?.length).toBeGreaterThan(0);

    // 2. Delta = 0 rejected and blocks next click
    const waitD = handleCommandInput(start, 'D', doc, null, 2).nextState!;
    const badZeroD = handleCommandInput(waitD, '0', doc, null, 2);
    expect(badZeroD.nextState?.mode).toBe('WAIT_DELTA');
    expect(badZeroD.logs?.[0]).toMatch(/0|zero/i);
    const clickAfterZeroD = handleCommandPoint(badZeroD.nextState!, { x: 95, y: 0 }, doc, 5);
    expect(clickAfterZeroD.docPatch).toBeUndefined();

    // 3. Clicking canvas while in WAIT_DELTA (before typing any number) must NOT apply old +25
    const clickInWaitD = handleCommandPoint(waitD, { x: 95, y: 0 }, doc, 5);
    expect(clickInWaitD.docPatch).toBeUndefined();
    expect(clickInWaitD.pushUndo).toBeFalsy();

    // 4. Percent <= 0 rejected with clear reason, and blocks next click even after a prior valid Percent
    const waitP = handleCommandInput(start, 'P', doc, null, 2).nextState!;
    for (const bad of ['0', '-10', '-50', 'xyz']) {
      const rej = handleCommandInput(waitP, bad, doc, null, 2);
      expect(rej.nextState?.mode, `Percent "${bad}"`).toBe('WAIT_PERCENT');
      expect(rej.logs?.[0], `Percent "${bad}" log`).toMatch(/greater than 0|percentage/i);
      const clickRej = handleCommandPoint(rej.nextState!, { x: 95, y: 0 }, doc, 5);
      expect(clickRej.docPatch).toBeUndefined();
    }
    // Set valid Percent=175, then reject -20 directly -> prompt must drop 175 and click must do nothing
    const readyP = handleCommandInput(waitP, '175', doc, null, 2).nextState!;
    expect(readyP.prompt).toContain('175');
    const rejAfterReadyP = handleCommandInput(readyP, '-20', doc, null, 2);
    expect(rejAfterReadyP.nextState?.mode).toBe('WAIT_PERCENT');
    expect(rejAfterReadyP.nextState?.prompt).not.toContain('175');
    const clickAfterStaleP = handleCommandPoint(rejAfterReadyP.nextState!, { x: 95, y: 0 }, doc, 5);
    expect(clickAfterStaleP.docPatch).toBeUndefined();

    // 5. Total <= 0 rejected with clear reason and blocks next click
    const waitT = handleCommandInput(start, 'T', doc, null, 2).nextState!;
    for (const bad of ['0', '-10', 'foo']) {
      const rej = handleCommandInput(waitT, bad, doc, null, 2);
      expect(rej.nextState?.mode, `Total "${bad}"`).toBe('WAIT_TOTAL');
      expect(rej.logs?.[0], `Total "${bad}" log`).toMatch(/greater than 0|total/i);
      const clickRej = handleCommandPoint(rej.nextState!, { x: 95, y: 0 }, doc, 5);
      expect(clickRej.docPatch).toBeUndefined();
    }
    const readyT = handleCommandInput(waitT, '80', doc, null, 2).nextState!;
    expect(readyT.prompt).toContain('80');
    const rejAfterReadyT = handleCommandInput(readyT, '-5', doc, null, 2);
    expect(rejAfterReadyT.nextState?.mode).toBe('WAIT_TOTAL');
    expect(rejAfterReadyT.nextState?.prompt).not.toContain('80');
    expect(handleCommandPoint(rejAfterReadyT.nextState!, { x: 95, y: 0 }, doc, 5).docPatch).toBeUndefined();
  });

  it('follows decimal comma vs separator setting for Delta, Percent, and Total (both in WAIT_* and direct entry)', () => {
    const doc = makeDoc();
    doc.entities = [lineEnt(doc, 'l1', 0, 5, 100, 5)]; // passes right through (12, 5)
    const start = startCommand('LENGTHEN', doc, new Set()).nextState!;

    expect(commandStepCommaRole(start)).toBe('point');

    // Direct entry in decimal mode: -12,5 -> delta -12.5
    const decDirect = withTypedCommaMode('decimal', () => handleCommandInput(start, '-12,5', doc, null, 2));
    expect(decDirect.result.nextState?.mode).toBe('delta');
    expect(decDirect.result.nextState?.numbers?.[0]).toBeCloseTo(-12.5, 9);
    expect(decDirect.result.nextState?.prompt).toContain('-12.5');

    // Ready state accepts typed coordinates to pick objects (separator 12,5 and decimal 12;5)
    const sepPick = withTypedCommaMode('separator', () => handleCommandInput(start, '12,5', doc, null, 2));
    expect(sepPick.result.docPatch).toBeDefined();
    const decSemiPick = withTypedCommaMode('decimal', () => handleCommandInput(start, '12;5', doc, null, 2));
    expect(decSemiPick.result.docPatch).toBeDefined();

    // WAIT_DELTA stays number-only: 12,5 in separator mode must NOT click the line at (12, 5)
    const waitD = handleCommandInput(start, 'D', doc, null, 2).nextState!;
    expect(commandStepCommaRole(waitD)).toBe('number-only');
    const sepWaitD = withTypedCommaMode('separator', () => handleCommandInput(waitD, '12,5', doc, null, 2));
    expect(sepWaitD.result.docPatch).toBeUndefined();
    expect(sepWaitD.result.nextState?.mode).toBe('WAIT_DELTA');
    expect(handleCommandPoint(sepWaitD.result.nextState!, { x: 95, y: 5 }, doc, 5).docPatch).toBeUndefined();
    expect(withTypedCommaMode('decimal', () => handleCommandInput(waitD, '-10,5', doc, null, 2)).result.nextState?.numbers?.[0]).toBeCloseTo(-10.5, 9);
    expect(withTypedCommaMode('separator', () => handleCommandInput(waitD, '-10.5', doc, null, 2)).result.nextState?.numbers?.[0]).toBeCloseTo(-10.5, 9);

    // WAIT_PERCENT with decimal comma 125,5 and negative -12,5 rejected
    const waitP = handleCommandInput(start, 'P', doc, null, 2).nextState!;
    expect(withTypedCommaMode('decimal', () => handleCommandInput(waitP, '125,5', doc, null, 2)).result.nextState?.numbers?.[0]).toBeCloseTo(125.5, 9);
    const negDecP = withTypedCommaMode('decimal', () => handleCommandInput(waitP, '-12,5', doc, null, 2)).result;
    expect(negDecP.nextState?.mode).toBe('WAIT_PERCENT');
    expect(negDecP.logs?.[0]).toMatch(/greater than 0/i);

    // WAIT_TOTAL with decimal comma 85,5
    const waitT = handleCommandInput(start, 'T', doc, null, 2).nextState!;
    expect(withTypedCommaMode('decimal', () => handleCommandInput(waitT, '85,5', doc, null, 2)).result.nextState?.numbers?.[0]).toBeCloseTo(85.5, 9);
  });

  it('gives exact target length on clicked end for lines, arcs (CCW/CW) and open polylines, explains unmodifiable objects, and pushes one Undo per click', () => {
    const doc = makeDoc();
    const ln = lineEnt(doc, 'ln', 0, 0, 100, 0);
    const arcCcw = arcEnt(doc, 'arc1', 0, 50, 20, 0, Math.PI / 2, false); // len = 10*pi
    const arcCw = arcEnt(doc, 'arc2', 100, 50, 20, Math.PI / 2, 0, true); // len = 10*pi
    const pl = polyEnt(doc, 'pl', [{ x: 0, y: 100 }, { x: 50, y: 100 }, { x: 50, y: 140 }], false); // len = 90
    const circle: CadEntity = { ...makeBaseProps(doc), id: 'circ', type: 'circle', center: { x: 200, y: 0 }, radius: 15 };
    const textEnt: CadEntity = { ...makeBaseProps(doc), id: 'txt', type: 'text', position: { x: 200, y: 50 }, text: 'Hi', height: 5, rotation: 0, align: 'left' };
    doc.entities = [ln, arcCcw, arcCw, pl, circle, textEnt];

    const start = startCommand('LENGTHEN', doc, new Set()).nextState!;

    // Line: click near start with Delta -10 -> p1=(10,0), p2=(100,0), len=90
    const stDNeg10 = handleCommandInput(handleCommandInput(start, 'D', doc, null, 2).nextState!, '-10', doc, null, 2).nextState!;
    const rLnStart = handleCommandPoint(stDNeg10, { x: 5, y: 0 }, doc, 5);
    expect(rLnStart.pushUndo).toBe(true);
    const lnAfter = rLnStart.docPatch!(doc).entities.find((e) => e.id === 'ln') as LineEntity;
    expect(lnAfter.p1.x).toBeCloseTo(10, 6);
    expect(lnAfter.p2.x).toBeCloseTo(100, 6);

    // Arc CCW: click near start (20, 50) with Delta -5 -> end (0, 70) fixed, new arc length = 10*pi - 5
    const origCcwLen = arcLength(arcCcw);
    const { start: ccwStart, end: ccwEnd } = arcEndpoints(arcCcw);
    const stDNeg5 = handleCommandInput(stDNeg10, '-5', doc, null, 2).nextState!;
    const rArc1 = handleCommandPoint(stDNeg5, ccwStart, doc, 5);
    expect(rArc1.pushUndo).toBe(true);
    const arc1After = rArc1.docPatch!(doc).entities.find((e) => e.id === 'arc1') as ArcEntity;
    expect(arcLength(arc1After)).toBeCloseTo(origCcwLen - 5, 5);
    expect(dist(arcEndpoints(arc1After).end, ccwEnd)).toBeLessThan(1e-5);

    // Arc CW: click near end (120, 50) with Total 20 -> start (100, 70) fixed, new arc length = 20
    const { start: cwStart, end: cwEnd } = arcEndpoints(arcCw);
    const stTot20 = handleCommandInput(handleCommandInput(start, 'T', doc, null, 2).nextState!, '20', doc, null, 2).nextState!;
    const rArc2 = handleCommandPoint(stTot20, cwEnd, doc, 5);
    expect(rArc2.pushUndo).toBe(true);
    const arc2After = rArc2.docPatch!(doc).entities.find((e) => e.id === 'arc2') as ArcEntity;
    expect(arcLength(arc2After)).toBeCloseTo(20, 5);
    expect(dist(arcEndpoints(arc2After).start, cwStart)).toBeLessThan(1e-5);

    // Open polyline: click near start (5, 100) with Delta -15 -> total length 75, end (50, 140) fixed
    const stDNeg15 = handleCommandInput(handleCommandInput(start, 'D', doc, null, 2).nextState!, '-15', doc, null, 2).nextState!;
    const rPlStart = handleCommandPoint(stDNeg15, { x: 5, y: 100 }, doc, 5);
    expect(rPlStart.pushUndo).toBe(true);
    const plAfter = rPlStart.docPatch!(doc).entities.find((e) => e.id === 'pl') as PolylineEntity;
    expect(polylineTotalLength(plAfter)).toBeCloseTo(75, 5);
    expect(dist(plAfter.vertices[0], { x: 15, y: 100 })).toBeLessThan(1e-5);
    expect(dist(plAfter.vertices[plAfter.vertices.length - 1], { x: 50, y: 140 })).toBeLessThan(1e-5);

    // Percent 50 near end of polyline -> total length 45, start (0, 100) fixed
    const stP50 = handleCommandInput(handleCommandInput(start, 'P', doc, null, 2).nextState!, '50', doc, null, 2).nextState!;
    const rPlEnd = handleCommandPoint(stP50, { x: 50, y: 135 }, doc, 5);
    expect(rPlEnd.pushUndo).toBe(true);
    const plAfterP = rPlEnd.docPatch!(doc).entities.find((e) => e.id === 'pl') as PolylineEntity;
    expect(polylineTotalLength(plAfterP)).toBeCloseTo(45, 5);
    expect(dist(plAfterP.vertices[0], { x: 0, y: 100 })).toBeLessThan(1e-5);

    // Unmodifiable: circle (closed) & text (unsupported) explain why without pushing Undo
    const rCirc = handleCommandPoint(stDNeg10, { x: 215, y: 0 }, doc, 5);
    expect(rCirc.docPatch).toBeUndefined();
    expect(rCirc.pushUndo).toBeFalsy();
    expect(rCirc.logs?.[0]).toContain('Closed');

    const rTxt = handleCommandPoint(stDNeg10, { x: 202, y: 52 }, doc, 5);
    expect(rTxt.docPatch).toBeUndefined();
    expect(rTxt.pushUndo).toBeFalsy();
    expect(rTxt.logs?.[0]).toContain('open line, arc, polyline, or spline');
  });

  it('keeps Scripts and LISP with LENGTHEN working (both legacy DE and D/P/T)', () => {
    const baseDoc = makeDoc();
    baseDoc.entities = [lineEnt(baseDoc, 'l1', 0, 0, 100, 0)];

    // Script with legacy DE
    const scrDe = runCadScript('LENGTHEN\nDE\n-10\n95,0\n\n', baseDoc);
    expect((scrDe.doc.entities[0] as LineEntity).p2.x).toBeCloseTo(90, 5);

    // Script with D
    const scrD = runCadScript('LENGTHEN\nD\n-10\n95,0\n\n', baseDoc);
    expect((scrD.doc.entities[0] as LineEntity).p2.x).toBeCloseTo(90, 5);

    // Script with P and T
    const scrP = runCadScript('LENGTHEN\nP\n50\n95,0\n\n', baseDoc);
    expect((scrP.doc.entities[0] as LineEntity).p2.x).toBeCloseTo(50, 5);
    const scrT = runCadScript('LENGTHEN\nT\n130\n95,0\n\n', baseDoc);
    expect((scrT.doc.entities[0] as LineEntity).p2.x).toBeCloseTo(130, 5);

    // LISP with legacy DE and D
    const lispDe = runAutoLisp('(command "LENGTHEN" "DE" "20" "95,0" "")', baseDoc);
    expect(lispDe.error).toBeUndefined();
    expect((lispDe.doc.entities[0] as LineEntity).p2.x).toBeCloseTo(120, 5);

    const lispD = runAutoLisp('(command "LENGTHEN" "D" "-10" "95,0" "")', baseDoc);
    expect(lispD.error).toBeUndefined();
    expect((lispD.doc.entities[0] as LineEntity).p2.x).toBeCloseTo(90, 5);
  });

  it('translates every new LENGTHEN validation message across all 13 UI languages', () => {
    const messages = [
      'LENGTHEN: Delta length cannot be 0 — enter a positive number to lengthen or a negative number to shorten.',
      'LENGTHEN: Percentage must be greater than 0 (for example 150 to lengthen or 50 to shorten).',
      'LENGTHEN: Total length must be greater than 0.',
      'LENGTHEN: Enter a delta length (positive to lengthen, negative to shorten), or choose Delta, Percent, or Total.',
      'LENGTHEN: Enter a percentage greater than 0 (for example 150 or 50), or choose Delta, Percent, or Total.',
      'LENGTHEN: Enter a total length greater than 0, or choose Delta, Percent, or Total.',
      'LENGTHEN: Enter a delta length first (positive or negative), then click an object.',
      'LENGTHEN: Enter a percentage greater than 0 first, then click an object.',
      'LENGTHEN: Enter a total length greater than 0 first, then click an object.',
    ];
    for (const msg of messages) {
      expect(commandHistoryLine(msg, 'en')).toBe(msg);
      for (const lang of NON_EN) {
        expect(commandHistoryLine(msg, lang), `${lang}: ${msg}`).not.toBe(msg);
      }
    }
  });
});
