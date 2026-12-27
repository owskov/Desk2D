import { loadAppLanguage, SUPPORTED_APP_LANGUAGES, tUi } from '@core/i18n';
import { serializeDrawingDwg } from './drawingDwg';
import { dwgLossQuestion, dwgLossQuestionFiles, saveDetail } from './saveNotice';
import { expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps } from '@core/index';
import { parseDxf } from '@dxf/parser';
import { inspectDxfExport, writeDxf } from '@dxf/writer';
import { parseDwg, getLibreDwg } from '@dwg/reader';
import { writeDwgR2000 } from '@dwg/r2000Writer';
import { serializeProject, deserializeProject } from './projectIO';

function sample(units: 'mm' | 'in') {
  const d = createBlankDocument('Exchange', units);
  d.settings.wipeoutFrame = false;
  const u = units === 'mm' ? 1 : 25.4;
  const point = (x: number, y: number) => ({ x: x / u, y: y / u });
  const loops = [0, 10, 20].map(t => [point(t, t), point(80-t, t), point(80-t, 60-t), point(t, 60-t)]);
  const b = makeBaseProps(d);
  d.customHatchPatterns = [{ name: 'FACADE', lines: [
    { angleDeg: 20, originX: 2, originY: 3, deltaX: 1, deltaY: 4, dashes: [2, -3] },
  ] }];
  d.entities = [
    { ...b, id: 'axis', type: 'line', p1: point(-40, 5), p2: point(-5, 5) },
    { ...b, id: 'mask', type: 'wipeout', showFrame: false,
      points: [point(-32, 3), point(-12, 3), point(-21, 7), point(-32, 7)] },
    { ...b, id: 'wall', type: 'mline', points: [point(90, 0), point(130, 0), point(130, 25)],
      width: 4/u, closed: false, caps: true, justification: 'zero' },
    { ...b, id: 'room', type: 'mline', points: [point(90, 40), point(130, 40), point(130, 70), point(90, 70)],
      width: 2/u, closed: true, caps: false, justification: 'top' },
    ...loops.map((vertices, i) => ({ ...b, id: 'ring'+i, type: 'polyline' as const, closed: true, vertices })),
    { ...b, id: 'pattern', type: 'hatch', pattern: 'ANSI37', loops, angle: 17, scale: 1.25,
      associativeIds: ['ring0', 'ring1', 'ring2'] },
    { ...b, id: 'custom', type: 'hatch', pattern: 'ANSI31', customPatternName: 'FACADE', angle: 10, scale: 0.5,
      loops: [[point(-40, 35), point(-10, 35), point(-10, 55), point(-40, 55)]] },
  ];
  return deserializeProject(serializeProject(d));
}

for (const units of ['mm', 'in'] as const) {
  for (const format of ['dxf', 'dwg']) {
    it(`keeps editable masks, walls and patterned islands twice in ${units} ${format}`, async () => {
      const original = sample(units);
      let doc = original;
      for (let generation = 1; generation <= 2; generation++) {
        const name = units + generation + '.' + format;
        const data = format === 'dxf' ? writeDxf(doc) : writeDwgR2000(doc);
        const dir = (globalThis as { process?: { env?: Record<string, string> } }).process?.env?.DESK2D_DWG_TEST_OUT;
        if (dir) {
          const mod = 'node:fs';
          const fs = await import(/* @vite-ignore */ mod);
          fs.writeFileSync(dir + '/' + name, data);
          if (typeof data !== 'string') {
            const lib = await getLibreDwg();
            const ptr = lib.dwg_read_data(data.slice().buffer, 0)!;
            try { fs.writeFileSync(dir + '/' + name + '.json', JSON.stringify(lib.convertEx(ptr).database.entities, null, 2)); }
            finally { lib.dwg_free(ptr); }
          }
        }
        doc = typeof data === 'string' ? parseDxf(data) : (await parseDwg(data, name)).doc;
        expect.soft(doc.settings.units).toBe(units);
        expect(doc.settings.wipeoutFrame).toBe(false);
        expect(doc.entities.map(e => e.type)).toEqual(original.entities.map(e => e.type));
        for (const kind of ['wipeout', 'mline', 'hatch'] as const) {
          const entities = doc.entities.filter(e => e.type === kind);
          const expected = original.entities.filter(e => e.type === kind);
          expect.soft(entities.length, kind).toBe(expected.length);
          expected.forEach((source, i) => {
            const actual = entities[i];
            if (!actual) return;
            if (source.type === 'hatch' && actual.type === 'hatch') {
              expect(actual.pattern).toBe(source.pattern);
              expect(actual.angle).toBeCloseTo(source.angle);
              expect(actual.scale).toBeCloseTo(source.scale);
              expect(actual.loops).toHaveLength(source.loops.length);
              expect(actual.customPatternName).toBe(source.customPatternName);
              if (source.customPatternName) {
                const line = doc.customHatchPatterns?.[0].lines[0]!;
                expect(line.angleDeg).toBeCloseTo(20);
                expect(line.deltaX).toBeCloseTo(1);
                expect(line.deltaY).toBeCloseTo(4);
                expect(line.dashes).toEqual([2, -3]);
              }
              for (const [j, loop] of source.loops.entries()) checkPoints(actual.loops[j], loop);
              if (source.associativeIds) expect.soft(actual.associativeIds).toEqual(doc.entities.filter(e => e.type === 'polyline').map(e => e.id));
            } else if ((source.type === 'mline' || source.type === 'wipeout') && (actual.type === 'mline' || actual.type === 'wipeout')) {
              checkPoints(actual.points, source.points);
              if (source.type === 'mline' && actual.type === 'mline') {
                expect(actual.width).toBeCloseTo(source.width, 7);
                expect([actual.closed, actual.caps, actual.justification]).toEqual([source.closed, source.caps, source.justification]);
              }
              if (source.type === 'wipeout' && actual.type === 'wipeout') expect.soft(actual.showFrame).toBe(false);
            }
          });
        }
      }
    }, 30000);
  }
}

function checkPoints(points: { x: number; y: number }[], expected: typeof points) {
  expect(points).toHaveLength(expected.length);
  expected.forEach(({ x, y }, i) => {
    expect(points[i].x).toBeCloseTo(x, 6);
    expect(points[i].y).toBeCloseTo(y, 6);
  });
}

it('warns only about actual losses, including batch saves in every UI language', async () => {
  const d = sample('mm');
  expect(dwgLossQuestion(serializeDrawingDwg(d).notices, 'en')).toBeNull();
  expect(inspectDxfExport(d).notes).toEqual([]);
  const mask = d.entities.find(e => e.type === 'wipeout')!;
  d.entities.push({ ...mask, id: 'framed', showFrame: true });
  const wall = d.entities.find(e => e.type === 'mline')!;
  wall.openings = [{ id: 'gap', insertId: 'door', segmentIndex: 0, offsetAlong: 15, width: 5 }];
  d.entities = d.entities.filter(e => e.id !== 'ring1');
  d.customHatchPatterns = [];
  const { notices } = serializeDrawingDwg(d);
  for (const lang of SUPPORTED_APP_LANGUAGES) {
    await loadAppLanguage(lang);
    const single = dwgLossQuestion(notices, lang)!;
    const batch = dwgLossQuestionFiles(['A', 'B'].map(fileName => ({ fileName, notices })), lang)!;
    const dxf = inspectDxfExport(d, lang);
    for (const key of ['cadExchange.wall', 'cadExchange.frame', 'cadExchange.boundary', 'cadExchange.pattern']) {
      const shown = tUi(key, lang);
      expect(shown).not.toBe(key);
      if (lang !== 'en') expect(shown).not.toBe(tUi(key, 'en'));
      expect(single.message).toContain(shown);
      expect(batch.message).toContain(shown);
      expect(dxf.arrayNotice).toContain(shown);
      expect(saveDetail(key, lang)).toContain(shown);
    }
  }
});

it('keeps the outline linked when the pattern precedes it and a wall is bottom justified', async () => {
  const d = sample('mm');
  const fill = d.entities.find(e => e.type === 'hatch')!;
  const wall = d.entities.find(e => e.type === 'mline')!;
  wall.justification = 'bottom';
  d.entities = [fill, wall, ...d.entities.filter(e => e.type === 'polyline')];
  for (const back of [parseDxf(writeDxf(d)), (await parseDwg(writeDwgR2000(d))).doc]) {
    expect(back.entities[0]).toMatchObject({ type: 'hatch', associativeIds: back.entities.slice(2).map(e => e.id) });
    expect(back.entities[1]).toMatchObject({ type: 'mline', justification: 'bottom', width: 4 });
  }
});
