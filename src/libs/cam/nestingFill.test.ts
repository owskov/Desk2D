import { describe, expect, it } from 'vitest';
import { createBlankDocument, createId, makeBaseProps, type CadDocument, type CadEntity } from '@core/index';
import { distPointToSegment, pointInPolygon, type Point2D } from '@geom/index';
import { parseDxfWithStats, writeDxf } from '@dxf/index';
import {
  buildSheetLocalExportDocument,
  NEST_FILL_BASE_BUDGET_MS,
  NEST_FILL_DEFAULT_LIMIT,
  NEST_FILL_MAX_LIMIT,
  NEST_MAX_PART_QTY,
  nestParts2D,
  nestTimeBudgetMs,
  nestWorkerTimeoutMs,
  type NestOptions,
  type NestQuality,
  type NestResult,
} from './nestingEngine';
import { parseTypedQty } from './nestingBatch';

// Fill Sheet must fill a large sheet with small parts instead of stopping at a fixed copy count.
const IS_CI = Boolean((globalThis as { process?: { env?: { CI?: string } } }).process?.env?.CI);
const SLOW_TEST_MS = IS_CI ? 120_000 : 60_000;

function poly(doc: CadDocument, pts: Point2D[]): CadEntity {
  return { ...makeBaseProps(doc), id: createId(), layer: '0', type: 'polyline', closed: true, vertices: pts } as CadEntity;
}
function circle(doc: CadDocument, r: number): CadEntity {
  return { ...makeBaseProps(doc), id: createId(), layer: '0', type: 'circle', center: { x: 0, y: 0 }, radius: r } as CadEntity;
}
function rect(doc: CadDocument, w: number, h: number): CadEntity {
  return poly(doc, [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }]);
}

/** The Nesting Studio's Fill Sheet settings for a quality level (first round). */
function studioFill(quality: NestQuality, sheetWidth: number, sheetHeight: number): NestOptions {
  return {
    sheetWidth,
    sheetHeight,
    spacing: 5,
    sheetMargin: 5,
    quality,
    fillSheet: true,
    timeBudgetMs: nestTimeBudgetMs(quality),
    fillTimeBudgetMs: NEST_FILL_BASE_BUDGET_MS * (IS_CI ? 4 : 1),
    maxFillCopies: NEST_FILL_DEFAULT_LIMIT,
    clock: workClock(),
  };
}

/**
 * A clock that moves 1 ms per 1000 budget checks of the engine, so the budgets count work instead of wall time and
 * the same input gives the same result on a busy PC (under load it placed 1233 instead of 1257 triangles). Measured
 * on an idle PC, 1 ms of real time is 170-1200 checks, so every sheet here still fits its studio budgets.
 */
function workClock(msPerCheck = 1 / 1000): () => number {
  let checks = 0;
  return () => checks++ * msPerCheck;
}

function nestOne(shape: (doc: CadDocument) => CadEntity, options: NestOptions): { doc: CadDocument; res: NestResult } {
  const doc = createBlankDocument('Fill', 'mm');
  const part = shape(doc);
  doc.entities.push(part);
  return { doc, res: nestParts2D(doc, [part.id], options) };
}

function minRingDistance(a: readonly Point2D[], b: readonly Point2D[]): number {
  let best = Infinity;
  for (let i = 0; i < a.length; i++) {
    const a1 = a[i];
    const a2 = a[(i + 1) % a.length];
    for (let j = 0; j < b.length; j++) {
      const b1 = b[j];
      const b2 = b[(j + 1) % b.length];
      best = Math.min(
        best,
        distPointToSegment(a1, b1, b2),
        distPointToSegment(a2, b1, b2),
        distPointToSegment(b1, a1, a2),
        distPointToSegment(b2, a1, a2),
      );
    }
  }
  return best;
}

/**
 * Answer key for one filled sheet: every part inside the margin, no two parts overlapping and every
 * pair at least `spacing` apart. Pairs are swept by bounding box so thousands of parts stay quick.
 */
function auditSheet(res: NestResult, sheetW: number, sheetH: number, spacing: number, margin: number) {
  const pl = res.placements.filter((p) => p.sheetIndex === 0);
  const boxes = pl.map((p) => {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const v of p.previewOuter) {
      minX = Math.min(minX, v.x);
      minY = Math.min(minY, v.y);
      maxX = Math.max(maxX, v.x);
      maxY = Math.max(maxY, v.y);
    }
    return { p, minX, minY, maxX, maxY };
  });
  let outside = 0;
  for (const b of boxes) {
    if (b.minX < margin - 1e-3 || b.minY < margin - 1e-3 || b.maxX > sheetW - margin + 1e-3 || b.maxY > sheetH - margin + 1e-3) {
      outside++;
    }
  }
  boxes.sort((a, b) => a.minX - b.minX);
  let overlaps = 0;
  let tooClose = 0;
  let closest = Infinity;
  for (let i = 0; i < boxes.length; i++) {
    const a = boxes[i];
    for (let j = i + 1; j < boxes.length && boxes[j].minX <= a.maxX + spacing; j++) {
      const b = boxes[j];
      if (b.minY > a.maxY + spacing || a.minY > b.maxY + spacing) continue;
      if (pointInPolygon(a.p.previewOuter[0], b.p.previewOuter) || pointInPolygon(b.p.previewOuter[0], a.p.previewOuter)) {
        overlaps++;
        continue;
      }
      const d = minRingDistance(a.p.previewOuter, b.p.previewOuter);
      closest = Math.min(closest, d);
      if (d < spacing - 1e-2) tooClose++;
    }
  }
  return { parts: pl.length, outside, overlaps, tooClose, closest };
}

describe('Fill Sheet fills the whole sheet', () => {
  it(
    'puts far more than 500 copies of a 50 × 30 part on a 1250 × 2500 sheet, with spacing and margin held',
    () => {
      const { res } = nestOne((d) => rect(d, 50, 30), studioFill('balanced', 1250, 2500));
      // A 22 × 71 grid alone holds 1562; the old fixed limit stopped at 501.
      expect(res.placedCount).toBeGreaterThanOrEqual(1562);
      expect(res.fillStopReason).toBe('sheet-full');
      expect(res.fillCapped).toBe(false);
      expect(res.sheetsUsed).toBe(1);
      expect(res.fillAdded).toBe(res.placedCount - 1);
      const audit = auditSheet(res, 1250, 2500, 5, 5);
      expect(audit).toMatchObject({ parts: res.placedCount, outside: 0, overlaps: 0, tooClose: 0 });
    },
    SLOW_TEST_MS,
  );

  it(
    'Fast quality no longer stops on the short strategy budget before the sheet is full',
    () => {
      const { res } = nestOne((d) => rect(d, 50, 30), studioFill('fast', 1250, 2500));
      expect(res.fillStopReason).toBe('sheet-full');
      expect(res.placedCount).toBeGreaterThanOrEqual(1562);
    },
    SLOW_TEST_MS,
  );

  it.each([
    ['circle ø40', (d: CadDocument) => circle(d, 20), 1400],
    ['L-bracket 60 × 60 × 20', (d: CadDocument) => poly(d, [
      { x: 0, y: 0 }, { x: 60, y: 0 }, { x: 60, y: 20 }, { x: 20, y: 20 }, { x: 20, y: 60 }, { x: 0, y: 60 },
    ]), 800],
    ['triangle 50', (d: CadDocument) => poly(d, [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 0, y: 50 }]), 1150],
  ])(
    'fills a 1250 × 2500 sheet with a %s past the old 500 limit and keeps every part clear of the others',
    (_name, shape, atLeast) => {
      const { res } = nestOne(shape, studioFill('balanced', 1250, 2500));
      expect(res.fillStopReason).toBe('sheet-full');
      expect(res.placedCount).toBeGreaterThanOrEqual(atLeast);
      const audit = auditSheet(res, 1250, 2500, 5, 5);
      expect(audit).toMatchObject({ parts: res.placedCount, outside: 0, overlaps: 0, tooClose: 0 });
    },
    SLOW_TEST_MS,
  );

  it(
    'exports exactly the parts it shows to the sheet DXF',
    () => {
      const { doc, res } = nestOne((d) => rect(d, 50, 30), studioFill('balanced', 1250, 2500));
      const built = buildSheetLocalExportDocument(doc, res, 0, { includeFrames: false, includeLabels: false });
      expect(built).not.toBeNull();
      expect(built!.partEntityIds.length).toBe(res.placedCount);
      const back = parseDxfWithStats(writeDxf(built!.exportDoc), 'fill.dxf').doc;
      expect(back.entities.filter((e) => e.type === 'polyline' && e.closed).length).toBe(res.placedCount);
    },
    SLOW_TEST_MS,
  );

  it(
    'fills a 2500 × 1250 sheet with at least as many 50 × 30 tags as a fixed order puts on sheet 1',
    () => {
      const { res } = nestOne((d) => rect(d, 50, 30), studioFill('balanced', 2500, 1250));
      // A 45 × 35 grid holds 1575; the first fill pass mixed rotations and stopped at 1507.
      expect(res.placedCount).toBeGreaterThanOrEqual(1575);
      expect(res.fillStopReason).toBe('sheet-full');
      const audit = auditSheet(res, 2500, 1250, 5, 5);
      expect(audit).toMatchObject({ parts: res.placedCount, outside: 0, overlaps: 0, tooClose: 0 });

      const doc = createBlankDocument('Order', 'mm');
      const part = rect(doc, 50, 30);
      doc.entities.push(part);
      const order = nestParts2D(doc, [part.id], {
        ...studioFill('balanced', 2500, 1250),
        fillSheet: false,
        quantities: { [part.id]: 2000 },
      });
      expect(res.placedCount).toBeGreaterThanOrEqual(order.sheets[0].placedCount);
    },
    SLOW_TEST_MS,
  );

  it.each([
    ['50 × 30 tags', (d: CadDocument) => rect(d, 50, 30), 1607],
    ['L-bracket 60 × 60 × 20', (d: CadDocument) => poly(d, [
      { x: 0, y: 0 }, { x: 60, y: 0 }, { x: 60, y: 20 }, { x: 20, y: 20 }, { x: 20, y: 60 }, { x: 0, y: 60 },
    ]), 890],
    ['triangle 50', (d: CadDocument) => poly(d, [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 0, y: 50 }]), 1250],
  ])(
    'puts the same number of %s on a sheet entered as 2500 × 1250 or as 1250 × 2500',
    (_name, shape, atLeast) => {
      const wide = nestOne(shape, studioFill('fast', 2500, 1250)).res;
      const tall = nestOne(shape, studioFill('fast', 1250, 2500)).res;
      // The same plate typed the other way round used to give 1575 instead of 1607 tags.
      expect(wide.placedCount).toBe(tall.placedCount);
      expect(wide.placedCount).toBeGreaterThanOrEqual(atLeast);
      expect(auditSheet(wide, 2500, 1250, 5, 5)).toMatchObject({ parts: wide.placedCount, outside: 0, overlaps: 0, tooClose: 0 });
      expect(auditSheet(tall, 1250, 2500, 5, 5)).toMatchObject({ parts: tall.placedCount, outside: 0, overlaps: 0, tooClose: 0 });
    },
    SLOW_TEST_MS,
  );

  it('packs 10 × 10 squares in full rows instead of leaving gaps', () => {
    const { res } = nestOne((d) => rect(d, 10, 10), studioFill('balanced', 600, 400));
    // 39 × 26 squares at 15 mm pitch fit inside the 5 mm margin.
    expect(res.placedCount).toBeGreaterThanOrEqual(39 * 26);
    expect(res.fillStopReason).toBe('sheet-full');
    expect(auditSheet(res, 600, 400, 5, 5)).toMatchObject({ outside: 0, overlaps: 0, tooClose: 0 });
  });

  it.each([
    ['circle ø40', (d: CadDocument) => circle(d, 20)],
    ['L-bracket 60 × 60 × 20', (d: CadDocument) => poly(d, [
      { x: 0, y: 0 }, { x: 60, y: 0 }, { x: 60, y: 20 }, { x: 20, y: 20 }, { x: 20, y: 60 }, { x: 0, y: 60 },
    ])],
    ['triangle 50', (d: CadDocument) => poly(d, [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 0, y: 50 }])],
  ])(
    'a higher quality never puts fewer %s parts on the sheet',
    (_name, shape) => {
      const count = (q: NestQuality) => nestOne(shape, studioFill(q, 1250, 1250)).res.placedCount;
      const fast = count('fast');
      const balanced = count('balanced');
      const high = count('high');
      expect(balanced).toBeGreaterThanOrEqual(fast);
      expect(high).toBeGreaterThanOrEqual(balanced);
    },
    SLOW_TEST_MS,
  );
});

describe('Fill Sheet copy limit', () => {
  it('derives the limit from free area, so a sheet that tiles perfectly ends as full, not as capped', () => {
    // 10 × 10 squares, no spacing or margin, on 100 × 100: at most 100 fit by area.
    const { res } = nestOne((d) => rect(d, 10, 10), {
      sheetWidth: 100, sheetHeight: 100, spacing: 0, sheetMargin: 0, fillSheet: true, timeBudgetMs: 3000,
    });
    expect(res.placedCount).toBeLessThanOrEqual(100);
    expect(res.placedCount).toBeGreaterThan(50);
    expect(res.fillStopReason).toBe('sheet-full');
    expect(res.fillCapped).toBe(false);
  });

  it('an explicit limit stops the fill and says so', () => {
    const { res } = nestOne((d) => rect(d, 50, 30), { ...studioFill('balanced', 1250, 2500), maxFillCopies: 10 });
    expect(res.fillAdded).toBe(10);
    expect(res.placedCount).toBe(11);
    expect(res.fillStopReason).toBe('max-copies');
    expect(res.fillCapped).toBe(true);
    expect(res.fillLimit).toBe(10);
  });

  it('defaults to a limit far above the old 500 and never above the hard ceiling', () => {
    const { res } = nestOne((d) => rect(d, 100, 80), { sheetWidth: 500, sheetHeight: 400, spacing: 5, fillSheet: true });
    expect(res.fillLimit).toBe(NEST_FILL_DEFAULT_LIMIT);
    const huge = nestOne((d) => rect(d, 100, 80), {
      sheetWidth: 500, sheetHeight: 400, spacing: 5, fillSheet: true, maxFillCopies: 1e9,
    }).res;
    expect(huge.fillLimit).toBe(100000);
  });
});

describe('Fill Sheet time budget', () => {
  it(
    'a fill that runs out of time stops early, reports why and how many it placed',
    () => {
      // Both budgets at their 200 ms floor: the fill may never run past the main nest's deadline either.
      const { res } = nestOne((d) => rect(d, 5, 5), {
        ...studioFill('fast', 3000, 1500),
        timeBudgetMs: 200,
        maxFillCopies: NEST_FILL_MAX_LIMIT,
        fillTimeBudgetMs: 200,
        // 1 ms per check: the 200 ms budgets end after 200 checks each, long before the sheet is full.
        clock: workClock(1),
      });
      expect(res.fillStopReason).toBe('time-budget');
      expect(res.fillCapped).toBe(true);
      expect(res.fillTimeBudgetMs).toBe(200);
      expect(res.fillAdded).toBeGreaterThan(0);
      expect(res.placedCount).toBe((res.fillAdded ?? 0) + 1);
      // Far from full: 5 × 5 parts at 5 mm spacing fit 299 × 149 = 44551 times.
      expect(res.placedCount).toBeLessThan(40000);
    },
    SLOW_TEST_MS,
  );

  it(
    'Fill Sheet gets its own fresh deadline even after the main nesting phase exhausts timeBudgetMs (M22)',
    () => {
      // Two distinct L-shapes with multiple copies in balanced quality so the strategy phase exercises the clock
      // and reaches the main deadlineMs before Fill Sheet begins. Fill Sheet must still receive its own
      // fillTimeBudgetMs window from fillStartMs rather than stopping immediately on the expired strategy deadline.
      const doc = createBlankDocument('FillOwnDeadline', 'mm');
      const p1 = poly(doc, [
        { x: 0, y: 0 }, { x: 60, y: 0 }, { x: 60, y: 20 }, { x: 20, y: 20 }, { x: 20, y: 60 }, { x: 0, y: 60 },
      ]);
      const p2 = rect(doc, 40, 30);
      doc.entities.push(p1, p2);

      // Advance 5 ms per clock check so the main phase (timeBudgetMs = 200) hits its deadline after 40 checks,
      // while fillTimeBudgetMs = 2000 still grants 400 checks to the fill phase.
      let checks = 0;
      const clock = () => checks++ * 5;
      const res = nestParts2D(doc, [p1.id, p2.id], {
        sheetWidth: 1000,
        sheetHeight: 600,
        spacing: 5,
        sheetMargin: 5,
        quality: 'balanced',
        quantities: { [p1.id]: 4, [p2.id]: 4 },
        fillSheet: true,
        timeBudgetMs: 200,
        fillTimeBudgetMs: 2000,
        maxFillCopies: 500,
        clock,
      });

      // The main phase hit its 200 ms deadline (`timedOut: true` and clock past 200 ms),
      // yet Fill Sheet got its own deadline and added many copies on top of the initial 8.
      expect(res.timedOut).toBe(true);
      expect(res.fillAdded).toBeGreaterThanOrEqual(20);
      expect(res.placedCount).toBe(8 + (res.fillAdded ?? 0));
      expect(auditSheet(res, 1000, 600, 5, 5)).toMatchObject({ outside: 0, overlaps: 0, tooClose: 0 });
    },
    SLOW_TEST_MS,
  );

  it('the worker timeout leaves room for both budgets', () => {
    const options = studioFill('high', 1000, 1000);
    expect(nestWorkerTimeoutMs(options)).toBeGreaterThan((options.timeBudgetMs ?? 0) + (options.fillTimeBudgetMs ?? 0));
    expect(nestWorkerTimeoutMs({ timeBudgetMs: 3000 })).toBe(18000);
    expect(nestTimeBudgetMs('fast')).toBe(1500);
    expect(nestTimeBudgetMs('balanced')).toBe(3000);
    expect(nestTimeBudgetMs('high')).toBe(5000);
  });
});

describe('Parts sheet quantity field', () => {
  it('keeps every typed digit instead of cutting 1500 to 150', () => {
    expect(parseTypedQty('1500')).toEqual({ kind: 'value', value: 1500, typed: '1500', capped: false });
    expect(parseTypedQty('25')).toEqual({ kind: 'value', value: 25, typed: '25', capped: false });
    expect(parseTypedQty('')).toEqual({ kind: 'empty' });
    expect(parseTypedQty('0')).toEqual({ kind: 'value', value: 0, typed: '0', capped: false });
    expect(parseTypedQty('007')).toEqual({ kind: 'value', value: 7, typed: '7', capped: false });
  });

  it('lowers a number above the limit and flags it so the field can say so', () => {
    expect(parseTypedQty(String(NEST_MAX_PART_QTY))).toMatchObject({ value: NEST_MAX_PART_QTY, capped: false });
    expect(parseTypedQty('25000')).toEqual({ kind: 'value', value: NEST_MAX_PART_QTY, typed: '25000', capped: true });
  });

  it('the engine nests the quantity the field accepts', () => {
    const { res } = nestOne((d) => rect(d, 20, 10), {
      sheetWidth: 1000, sheetHeight: 1000, spacing: 2, quantities: {}, timeBudgetMs: 3000,
    });
    expect(res.placedCount).toBe(1);
    const doc = createBlankDocument('Qty', 'mm');
    const part = rect(doc, 20, 10);
    doc.entities.push(part);
    const many = nestParts2D(doc, [part.id], {
      sheetWidth: 1000, sheetHeight: 1000, spacing: 2, quality: 'fast', quantities: { [part.id]: 600 }, timeBudgetMs: 3000,
    });
    // The old engine clamped every quantity to 500.
    expect(many.placedCount).toBe(600);
  }, SLOW_TEST_MS);
});
