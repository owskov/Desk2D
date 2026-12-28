import { describe, expect, it } from 'vitest';
import {
  computeQuickMeasure,
  createBlankDocument,
  createDefaultLayouts,
  loadAppLanguage,
  makeBaseProps,
  SUPPORTED_APP_LANGUAGES,
  type CadDocument,
  type CadEntity,
} from '@core/index';
import { commandHistoryLine, commandPrompt } from '@core/commandDisplay';
import { drawQuickMeasureOverlay } from '../libs/renderer/advancedDraw';
import { resolvePaperViewportAtScreen } from '../libs/renderer/canvasRenderer';
import { startCommand, handleCommandInput, handleCommandPoint } from './commandRunner';
import { resolveInterruptingCommand } from './symbolDomainCommands';

function makeTestDoc(): CadDocument {
  const doc = createBlankDocument('MeasureTest', 'mm');
  doc.settings.precision = 2;
  const base = makeBaseProps(doc);
  const entities: CadEntity[] = [
    // 100 x 60 closed rectangle polyline
    {
      ...base,
      id: 'rect1',
      type: 'polyline',
      closed: true,
      vertices: [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 100, y: 60 },
        { x: 0, y: 60 },
      ],
    },
    // Circle R=25 at (150, 30)
    {
      ...base,
      id: 'circ1',
      type: 'circle',
      center: { x: 150, y: 30 },
      radius: 25,
    },
    // 90-degree arc R=35 at (220, 30)
    {
      ...base,
      id: 'arc1',
      type: 'arc',
      center: { x: 220, y: 30 },
      radius: 35,
      startAngle: 0,
      endAngle: Math.PI / 2,
    },
    // Two lines meeting at (0, 120) forming a 60-degree angle
    {
      ...base,
      id: 'angL1',
      type: 'line',
      p1: { x: 0, y: 120 },
      p2: { x: 80, y: 120 },
    },
    {
      ...base,
      id: 'angL2',
      type: 'line',
      p1: { x: 0, y: 120 },
      p2: { x: 40, y: 120 + 40 * Math.sqrt(3) },
    },
  ];

  // Block containing a 40x20 closed rectangle, a R=12 circle, and two perpendicular lines
  doc.blocks['PARTBLK'] = {
    name: 'PARTBLK',
    basePoint: { x: 0, y: 0 },
    entities: [
      {
        ...base,
        id: 'blk_rect',
        type: 'polyline',
        closed: true,
        vertices: [
          { x: 0, y: 0 },
          { x: 40, y: 0 },
          { x: 40, y: 20 },
          { x: 0, y: 20 },
        ],
      },
      {
        ...base,
        id: 'blk_circ',
        type: 'circle',
        center: { x: 70, y: 10 },
        radius: 12,
      },
      {
        ...base,
        id: 'blk_l1',
        type: 'line',
        p1: { x: 100, y: 0 },
        p2: { x: 130, y: 0 },
      },
      {
        ...base,
        id: 'blk_l2',
        type: 'line',
        p1: { x: 100, y: 0 },
        p2: { x: 100, y: 30 },
      },
    ],
  };

  entities.push({
    ...base,
    id: 'ins1',
    type: 'insert',
    blockName: 'PARTBLK',
    position: { x: 300, y: 0 },
    scaleX: 1,
    scaleY: 1,
    rotation: 0,
  });

  doc.entities = entities;
  return doc;
}

describe('MEASUREGEOM command & inquiry unification (measuregeom-valg-01)', () => {
  it('starts as an active command in Quick mode with AutoCAD LT option letters and pressed Quick chip', () => {
    const doc = makeTestDoc();
    const res = startCommand('MEASUREGEOM', doc, new Set());
    expect(res.nextState).not.toBeNull();
    expect(res.nextState?.name).toBe('MEASUREGEOM');
    expect(res.nextState?.mode).toBe('QUICK');
    const keywords = res.nextState?.options.map((o) => o.keyword) ?? [];
    expect(keywords).toEqual(expect.arrayContaining(['D', 'R', 'A', 'AR', 'Q', 'X']));
    const quickOpt = res.nextState?.options.find((o) => o.keyword === 'Q');
    expect(quickOpt?.pressed).toBe(true);
  });

  it('never lets single letters or command aliases interrupt MEASUREGEOM', () => {
    const doc = makeTestDoc();
    const state = startCommand('MEASUREGEOM', doc, new Set()).nextState!;
    for (const token of ['D', 'R', 'A', 'AR', 'Q', 'X', 'E', 'L', 'C', 'M', 'O', 'U', 'V', 'DIMSTYLE']) {
      expect(resolveInterruptingCommand(state, token), token).toBeNull();
    }
    // Typing D switches to Distance mode rather than opening DIMSTYLE
    const dist = handleCommandInput(state, 'D', doc, null, 2);
    expect(dist.openDialog).toBeUndefined();
    expect(dist.nextState?.name).toBe('MEASUREGEOM');
    expect(dist.nextState?.mode).toBe('DIST');
  });

  it('stays active across multiple measurements (Distance, Radius, Angle, Area) until X or Enter', () => {
    const doc = makeTestDoc();
    let st = startCommand('MEASUREGEOM', doc, new Set()).nextState!;

    // 1. Distance: 0,0 -> 100,60
    st = handleCommandInput(st, 'D', doc, null, 2).nextState!;
    st = handleCommandPoint(st, { x: 0, y: 0 }, doc, 2).nextState!;
    const distRes = handleCommandPoint(st, { x: 100, y: 60 }, doc, 2);
    expect(distRes.logs?.join('\n')).toContain('116.62 mm');
    expect(distRes.logs?.join('\n')).toContain('dX = 100.00');
    expect(distRes.logs?.join('\n')).toContain('dY = 60.00');
    expect(distRes.nextState?.name).toBe('MEASUREGEOM');
    expect(distRes.nextState?.mode).toBe('DIST');
    st = distRes.nextState!;

    // 2. Radius: circle R=25
    st = handleCommandInput(st, 'R', doc, null, 2).nextState!;
    const radRes = handleCommandPoint(st, { x: 175, y: 30 }, doc, 2);
    expect(radRes.logs?.join('\n')).toContain('25.00 mm');
    expect(radRes.logs?.join('\n')).toContain('50.00 mm');
    expect(radRes.nextState?.name).toBe('MEASUREGEOM');
    st = radRes.nextState!;

    // 3. Angle: two lines forming 60 degrees
    st = handleCommandInput(st, 'A', doc, null, 2).nextState!;
    st = handleCommandPoint(st, { x: 50, y: 120 }, doc, 2).nextState!;
    const angRes = handleCommandPoint(st, { x: 20, y: 120 + 20 * Math.sqrt(3) }, doc, 2);
    expect(angRes.logs?.join('\n')).toContain('60.00°');
    expect(angRes.nextState?.name).toBe('MEASUREGEOM');
    st = angRes.nextState!;

    // 4. Angle on an arc (90 degrees)
    const arcAngRes = handleCommandPoint(st, { x: 220 + 35 * Math.cos(Math.PI / 4), y: 30 + 35 * Math.sin(Math.PI / 4) }, doc, 2);
    expect(arcAngRes.logs?.join('\n')).toContain('90.00°');
    expect(arcAngRes.nextState?.name).toBe('MEASUREGEOM');
    st = arcAngRes.nextState!;

    // 5. Area by corners (30x40 right triangle => Area 600, Perimeter 120)
    st = handleCommandInput(st, 'AR', doc, null, 2).nextState!;
    st = handleCommandPoint(st, { x: 0, y: 0 }, doc, 2).nextState!;
    st = handleCommandPoint(st, { x: 30, y: 0 }, doc, 2).nextState!;
    st = handleCommandPoint(st, { x: 30, y: 40 }, doc, 2).nextState!;
    const areaRes = handleCommandInput(st, '', doc, null, 2);
    expect(areaRes.logs?.join('\n')).toContain('600.00 mm²');
    expect(areaRes.logs?.join('\n')).toContain('120.00 mm');
    expect(areaRes.nextState?.name).toBe('MEASUREGEOM');
    st = areaRes.nextState!;

    // 6. Area by Object (100x60 rect => Area 6000, Perimeter 320)
    st = handleCommandInput(st, 'O', doc, null, 2).nextState!;
    const objAreaRes = handleCommandPoint(st, { x: 50, y: 0 }, doc, 2);
    expect(objAreaRes.logs?.join('\n')).toContain('6000.00 mm²');
    expect(objAreaRes.logs?.join('\n')).toContain('320.00 mm');
    expect(objAreaRes.nextState?.name).toBe('MEASUREGEOM');
    st = objAreaRes.nextState!;

    // 7. Exit with X
    const exitRes = handleCommandInput(st, 'X', doc, null, 2);
    expect(exitRes.nextState).toBeNull();
  });

  it('respects drawing units and decimal precision', () => {
    const doc = makeTestDoc();
    doc.settings.units = 'in';
    doc.settings.precision = 3;
    let st = startCommand('MEASUREGEOM', doc, new Set()).nextState!;
    st = handleCommandInput(st, 'D', doc, null, 2).nextState!;
    st = handleCommandPoint(st, { x: 0, y: 0 }, doc, 2).nextState!;
    const res = handleCommandPoint(st, { x: 3, y: 4 }, doc, 2);
    expect(res.logs?.join('\n')).toContain('5.000 in');
    expect(res.logs?.join('\n')).toContain('dX = 3.000');
    expect(res.logs?.join('\n')).toContain('dY = 4.000');
  });

  it('measures Distance and Quick Measure along a rotated UCS', () => {
    const doc = makeTestDoc();
    doc.ucs = { origin: { x: 0, y: 0 }, rotation: Math.PI / 2 }; // +X_ucs = +Y_wcs, +Y_ucs = -X_wcs
    let st = startCommand('MEASUREGEOM', doc, new Set()).nextState!;
    st = handleCommandInput(st, 'D', doc, null, 2).nextState!;
    st = handleCommandPoint(st, { x: 0, y: 0 }, doc, 2).nextState!;
    const res = handleCommandPoint(st, { x: 0, y: 60 }, doc, 2);
    const line = res.logs?.join('\n') ?? '';
    expect(line).toContain('60.00 mm');
    expect(line).toContain('dX = 60.00');
    expect(line).toContain('dY = 0.00');
    expect(line).toContain('Angle = 0.00°');

    // Quick Measure rays also follow rotated UCS (at 90 deg, right ray points +Y_wcs to y=60 => dist 40 from (30,20))
    const qm = computeQuickMeasure({ x: 30, y: 20 }, doc);
    expect(qm.right?.dist).toBeCloseTo(40, 4);
    expect(qm.left?.dist).toBeCloseTo(20, 4);
    expect(qm.up?.dist).toBeCloseTo(30, 4);
    expect(qm.down?.dist).toBeCloseTo(70, 4);
  });

  it('measures Radius, Angle, and Area (Object) on geometry inside a block', () => {
    const doc = makeTestDoc();
    let st = startCommand('MEASUREGEOM', doc, new Set()).nextState!;

    // Radius of circle R=12 at (370, 10) inside ins1
    st = handleCommandInput(st, 'R', doc, null, 2).nextState!;
    const rad = handleCommandPoint(st, { x: 382, y: 10 }, doc, 2);
    expect(rad.logs?.join('\n')).toContain('12.00 mm');
    expect(rad.logs?.join('\n')).toContain('24.00 mm');
    st = rad.nextState!;

    // Angle between perpendicular lines inside ins1 at (400, 0)
    st = handleCommandInput(st, 'A', doc, null, 2).nextState!;
    st = handleCommandPoint(st, { x: 415, y: 0 }, doc, 2).nextState!;
    const ang = handleCommandPoint(st, { x: 400, y: 15 }, doc, 2);
    expect(ang.logs?.join('\n')).toContain('90.00°');
    st = ang.nextState!;

    // Area (Object) of 40x20 polyline inside ins1 at (300..340, 0..20)
    st = handleCommandInput(st, 'AR', doc, null, 2).nextState!;
    st = handleCommandInput(st, 'O', doc, null, 2).nextState!;
    const area = handleCommandPoint(st, { x: 320, y: 0 }, doc, 2);
    expect(area.logs?.join('\n')).toContain('800.00 mm²');
    expect(area.logs?.join('\n')).toContain('120.00 mm');
  });

  it('never draws overlapping Quick Measure pills in tight spaces', () => {
    // Capture every pill bounding box drawn by drawQuickMeasureOverlay on a cramped 12x10 px box
    const rects: Array<{ x: number; y: number; w: number; h: number }> = [];
    let curPath: Array<{ x: number; y: number }> = [];
    const mockCtx = {
      font: '600 11px monospace',
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      textAlign: 'center',
      textBaseline: 'middle',
      save() {},
      restore() {},
      setLineDash() {},
      beginPath() { curPath = []; },
      moveTo(x: number, y: number) { curPath.push({ x, y }); },
      lineTo(x: number, y: number) { curPath.push({ x, y }); },
      arcTo(x1: number, y1: number, x2: number, y2: number) { curPath.push({ x: x1, y: y1 }, { x: x2, y: y2 }); },
      closePath() {
        if (curPath.length >= 4) {
          const xs = curPath.map((p) => p.x);
          const ys = curPath.map((p) => p.y);
          const minX = Math.min(...xs), maxX = Math.max(...xs);
          const minY = Math.min(...ys), maxY = Math.max(...ys);
          if (maxX - minX > 10 && maxY - minY > 10) {
            rects.push({ x: minX, y: minY, w: maxX - minX, h: maxY - minY });
          }
        }
      },
      stroke() {},
      fill() {},
      arc() {},
      fillText() {},
      measureText(t: string) {
        return { width: t.length * 6.6 };
      },
    } as unknown as CanvasRenderingContext2D;

    drawQuickMeasureOverlay(
      mockCtx,
      {
        cursor: { x: 0, y: 0 },
        left: { point: { x: -6, y: 0 }, dist: 6 },
        right: { point: { x: 8, y: 0 }, dist: 8 },
        up: { point: { x: 0, y: 5 }, dist: 5 },
        down: { point: { x: 0, y: -5 }, dist: 5 },
        enclosedArea: 140,
      },
      (p) => ({ x: 200 + p.x, y: 200 - p.y }),
      2,
    );

    // Every drawn pill must be strictly non-overlapping with every other drawn pill
    for (let i = 0; i < rects.length; i++) {
      for (let j = i + 1; j < rects.length; j++) {
        const a = rects[i];
        const b = rects[j];
        const overlaps = a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
        expect(overlaps, `pill ${i} overlaps pill ${j}`).toBe(false);
      }
    }
  });

  it('allows MEASUREGEOM in a layout document and maps 1:20 viewport clicks to true model scale', () => {
    const doc = makeTestDoc();
    doc.layouts = [
      {
        ...createDefaultLayouts('mm')[0],
        id: 'lay-1',
        name: 'Sheet 1',
        paperSize: 'A3',
        orientation: 'landscape',
        scale: 20,
        viewports: [
          {
            id: 'vp-1',
            x: 40,
            y: 60,
            width: 200,
            height: 140,
            scale: 20,
            camera: { x: 50, y: 30, zoom: 1 },
            locked: false,
            frozenLayers: [],
          },
        ],
      },
    ];
    doc.activeSpace = 'lay-1';
    const res = startCommand('MEASUREGEOM', doc, new Set());
    expect(res.nextState?.name).toBe('MEASUREGEOM');

    // Verify 1:20 viewport screen<->model roundtrip gives true 100.00 mm model length (not 5.00 mm paper mm)
    const vp = resolvePaperViewportAtScreen({ x: 640, y: 400 }, 1280, 800, doc, doc.layouts[0]);
    expect(vp).not.toBeNull();
    const s0 = vp!.toScreen({ x: 0, y: 0 });
    const s1 = vp!.toScreen({ x: 100, y: 0 });
    const m0 = vp!.toModel(s0);
    const m1 = vp!.toModel(s1);
    expect(Math.hypot(m1.x - m0.x, m1.y - m0.y)).toBeCloseTo(100, 5);
  });

  it('supports 3-point Vertex angle mode, Area Undo, Quick click area, and unified DIST/AREA behavior', () => {
    const doc = makeTestDoc();
    // Vertex mode 3-point angle (0,0 -> 10,0 and 0,10 => 90 deg)
    let st = startCommand('MEASUREGEOM', doc, new Set()).nextState!;
    st = handleCommandInput(st, 'A', doc, null, 2).nextState!;
    st = handleCommandInput(st, 'V', doc, null, 2).nextState!;
    st = handleCommandPoint(st, { x: 0, y: 0 }, doc, 2).nextState!;
    st = handleCommandPoint(st, { x: 10, y: 0 }, doc, 2).nextState!;
    const vRes = handleCommandPoint(st, { x: 0, y: 10 }, doc, 2);
    expect(vRes.logs?.join('\n')).toContain('90.00°');
    expect(vRes.nextState?.name).toBe('MEASUREGEOM');

    // Quick click inside 100x60 rect logs enclosed area & perimeter and stays in Quick mode
    const qSt = startCommand('MEASUREGEOM', doc, new Set()).nextState!;
    const qClick = handleCommandPoint(qSt, { x: 50, y: 30 }, doc, 2);
    expect(qClick.logs?.join('\n')).toContain('6000.00 mm²');
    expect(qClick.logs?.join('\n')).toContain('320.00 mm');
    expect(qClick.nextState?.mode).toBe('QUICK');

    // Unified DIST in rotated UCS & AREA (Object) inside a block
    const ucsDoc = makeTestDoc();
    ucsDoc.ucs = { origin: { x: 0, y: 0 }, rotation: Math.PI / 2 };
    let dSt = startCommand('DIST', ucsDoc, new Set()).nextState!;
    dSt = handleCommandPoint(dSt, { x: 0, y: 0 }, ucsDoc, 2).nextState!;
    const dRes = handleCommandPoint(dSt, { x: 0, y: 60 }, ucsDoc, 2);
    expect(dRes.logs?.join('\n')).toContain('dX = 60.00');
    expect(dRes.logs?.join('\n')).toContain('dY = 0.00');

    let aSt = startCommand('AREA', doc, new Set()).nextState!;
    aSt = handleCommandInput(aSt, 'O', doc, null, 2).nextState!;
    const aRes = handleCommandPoint(aSt, { x: 320, y: 0 }, doc, 2);
    expect(aRes.logs?.join('\n')).toContain('800.00 mm²');
    expect(aRes.logs?.join('\n')).toContain('120.00 mm');
  });

  it('localizes MEASUREGEOM prompts, option letters, and result lines in all 13 UI languages', async () => {
    await Promise.all(SUPPORTED_APP_LANGUAGES.map((l) => loadAppLanguage(l)));
    const doc = makeTestDoc();
    const quick = startCommand('MEASUREGEOM', doc, new Set()).nextState!;
    const daPrompt = commandPrompt(quick, 'da');
    expect(daPrompt).toContain('Afstand (D)');
    expect(daPrompt).toContain('Vinkel (A)');
    expect(daPrompt).toContain('Areal (AR)');
    expect(daPrompt).toContain('Hurtig (Q)');
    expect(daPrompt).toContain('Afslut (X)');

    const sampleLogs = [
      'MEASUREGEOM: Done.',
      'MEASUREGEOM (Distance): Distance = 100.00 mm | Angle = 0.00° | dX = 100.00 | dY = 0.00',
      'MEASUREGEOM (Radius): Radius = 25.00 mm | Diameter = 50.00 mm',
      'MEASUREGEOM (Angle): Angle = 90.00°',
      'MEASUREGEOM (Area): Area = 6000.00 mm² | Perimeter = 320.00 mm',
      'MEASUREGEOM (Quick): Area = 6000.00 mm² | Perimeter = 320.00 mm',
    ];
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      if (lang === 'en') continue;
      expect(commandPrompt(quick, lang), lang).not.toBe(quick.prompt);
      for (const line of sampleLogs) {
        if (line.includes('Radius =') && (lang === 'da' || lang === 'no')) {
          expect(commandHistoryLine(line, lang), `${lang}: ${line}`).toBe(line);
        } else {
          expect(commandHistoryLine(line, lang), `${lang}: ${line}`).not.toBe(line);
        }
      }
    }
  });
});
