import { SUPPORTED_APP_LANGUAGES, tUi } from '@core/i18n';
import { commandPrompt } from '@core/commandDisplay';
import { expect, it } from 'vitest';
import { createBlankDocument, searchSymbolLibrary } from '@core/index';
import { computeBlockLocalBounds, symbolUnitScale, type CadDocument, type CadUnit } from '@core/index';
import { barDimensions, parkingRow, siteAnnotation, updateSheetBars } from '@core/siteSymbols';
import { parseDxf, writeDxf } from '@dxf/index';
import { parseDwg } from '@dwg/reader';
import { serializeDrawingDwg } from '@export/drawingDwg';
import { serializeProject, deserializeProject } from '@export/projectIO';
import { computeCommandPreviewInSpace, handleCommandPointInSpace, startCommandInSpace } from './paperCommands';

it('finds site plan symbols in the unified palette', () => {
  expect(searchSymbolLibrary('', 'All').filter(s => s.category === 'Site')).toHaveLength(14);
});

it.each(['SCALEBAR', 'NORTHARROW'])('%s starts interactive placement', name => {
  const doc = createBlankDocument('Site', 'm');
  expect(startCommandInSpace(name, doc, new Set()).nextState?.name).toBe('PLACEBLOCK');
});

const units: Record<CadUnit, number> = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 };

for (const unit of Object.keys(units) as CadUnit[]) {
  it('converts real objects and paper annotations to ' + unit, () => {
    const doc = createBlankDocument('Site', unit);
    for (const [id, width, height] of [
      ['SITE-CAR', 1800, 4500], ['SITE-TREE', 5000, 5000], ['SITE-PINE', 3000, 3000],
      ['SITE-TRUCK', 2500, 10000], ['SITE-VAN', 2000, 5400], ['SITE-HEDGE', 3000, 800],
      ['SITE-SHRUB', 1200, 1200], ['SITE-BIKE', 640, 1900], ['SITE-ACCESS', 1200, 3000],
    ] as const) {
      const item = searchSymbolLibrary('', 'Site').find(s => s.id === id)!;
      const bounds = computeBlockLocalBounds(item.block, 0, symbolUnitScale(item.nativeUnit, unit));
      expect(bounds.width * units[unit], id).toBeCloseTo(width);
      expect(bounds.height * units[unit], id).toBeCloseTo(height);
    }
    for (const n of [200, 500]) {
      for (const id of ['NORTH-ARROW', 'SITE-NORTH', 'SITE-BAR']) {
        const { block, scale } = siteAnnotation(doc, id, 0, n);
        const box = computeBlockLocalBounds(block, 0, scale * units[unit] / n);
        if (id !== 'SITE-BAR') expect(box.height).toBeCloseTo(25);
        else {
          const dims = barDimensions(unit, n);
          const ft = unit === 'in' || unit === 'ft';
          expect(dims.labelUnit).toBe(ft ? 'ft' : 'm');
          expect(dims.half * 2 * n).toBeCloseTo(parseFloat(dims.labels[2]) * (ft ? 304.8 : 1000));
          expect(dims.half * 2).toBeGreaterThan(30);
          expect(dims.half * 2).toBeLessThan(75);
        }
      }
    }
  });
}

it('lays out adjacent parking bays without doubling shared edges', () => {
  for (const accessible of [true, false]) {
    const bounds = computeBlockLocalBounds(parkingRow(accessible, 4));
    expect(bounds.width).toBe(accessible ? 14 : 10);
    expect(bounds.height).toBe(5);
  }
});

it('matches translated keywords even within compound names', () => {
  for (const [word, id] of Object.entries({ skalastok: 'SITE-BAR', målestok: 'SITE-BAR', nord: 'NORTH-ARROW',
    træ: 'SITE-TREE', bil: 'SITE-CAR', parkering: 'SITE-ACCESSIBLE' })) {
    expect(searchSymbolLibrary(word, 'Site', undefined, undefined, 'da').map(s => s.id)).toContain(id);
  }
});

it('indexes each localized site keyword in every interface language', () => {
  for (const lang of SUPPORTED_APP_LANGUAGES) {
    for (const [family, id] of Object.entries({ scalebar: 'SITE-BAR', north: 'NORTH-ARROW',
      tree: 'SITE-PINE', car: 'SITE-CAR', parking: 'SITE-ACCESSIBLE' })) {
      const keywords = tUi('siteSearch::' + family, lang).split(' ');
      for (const word of keywords) {
        expect(searchSymbolLibrary(word, 'Site', undefined, undefined, lang).map(s => s.id), lang + ' ' + word).toContain(id);
      }
    }
  }
});

function plan() {
  const doc = createBlankDocument('Site', 'm');
  doc.layouts = [{ ...doc.layouts[0], showTitleBlock: false, viewports: [{
    id: 'vp_south', x: 10, y: 30, width: 250, height: 150, camera: { x: 0, y: 0, zoom: 1 },
    viewTwistAngle: Math.PI / 6, scale: 200, locked: true, frozenLayers: [],
  }] }];
  doc.activeSpace = doc.layouts[0].id;
  return doc;
}

it('shows the linked scale without exposing the encoded viewport name or offering Flip', () => {
  const state = startCommandInSpace('SCALEBAR', plan(), new Set()).nextState!;
  expect(commandPrompt(state, 'da')).toContain('Skalastok 1:200');
  expect(commandPrompt(state, 'da')).not.toContain('D2D-SCALE-');
  expect(state.options?.map(o => o.keyword)).not.toContain('F');
});

it('aims a north arrow from the first click and commits the preview on the second', () => {
  const doc = plan();
  const state = startCommandInSpace('NORTHARROW', doc, new Set()).nextState!;
  const point = { x: 150, y: 40 }, east = { x: 180, y: 40 };
  const pick = handleCommandPointInSpace({ ...state, mode: 'NORTH_BASE' }, point, doc, .1);
  expect(pick.docPatch).toBeUndefined();
  expect(commandPrompt(pick.nextState!, 'en')).toBe('Click the base, then the north direction.');
  const diagonal = handleCommandPointInSpace(pick.nextState!, { x: 151, y: 41.00000000000001 }, doc, .1);
  expect(diagonal.nextState?.numbers?.[2]).toBeCloseTo(-45, 10);
  const free = handleCommandPointInSpace(pick.nextState!, { x: 151, y: 43 }, doc, .1);
  expect(free.nextState!.prompt).toContain('rot -18.4°');
  expect(free.logs?.join(' ')).toContain('rot -18.4°');
  const copy = free.docPatch!(doc).layouts[0].paperEntities![0];
  expect(copy.type === 'insert' && copy.rotation).toBeCloseTo(-Math.atan2(1, 3), 12);
  expect(commandPrompt(diagonal.nextState!, 'en')).toContain('rot -45°');
  const ghost = computeCommandPreviewInSpace(pick.nextState!, east, doc);
  const expected = { position: point, rotation: -Math.PI / 2, scaleX: 1 };
  expect(ghost.entities[0]).toMatchObject(expected);
  const done = handleCommandPointInSpace(pick.nextState!, east, doc, .1).docPatch!(doc);
  expect(done.layouts[0].paperEntities![0]).toMatchObject(expected);
  expect(done.entities).toHaveLength(0);
});

const formats = {
  F2D: (doc: CadDocument) => deserializeProject(serializeProject(doc)),
  DXF: (doc: CadDocument) => parseDxf(writeDxf(doc), 'Site.dxf'),
  DWG: async (doc: CadDocument) => (await parseDwg(serializeDrawingDwg(doc).bytes, 'Site.dwg')).doc,
};

for (const [fmt, reopen] of Object.entries(formats)) {
  it('retains the link to the rotated viewport after reopening ' + fmt, async () => {
    const doc = plan();
    const st = startCommandInSpace('SCALEBAR', doc, new Set()).nextState!;
    const placed = handleCommandPointInSpace(st, { x: 20, y: 15 }, doc, .1).docPatch!(doc);
    const opened = await reopen(placed);
    const layout = opened.layouts.find(l => l.paperEntities?.length)!;
    const vp = layout.viewports![0];
    expect(vp.viewTwistAngle).toBeCloseTo(Math.PI / 6);
    const labels = (d: CadDocument) => {
      const ins = d.layouts.find(l => l.paperEntities?.length)!.paperEntities![0];
      if (ins.type !== 'insert') throw Error('Missing scale bar');
      return d.blocks[ins.blockName].entities.filter(e => e.type === 'text').map(t => t.text);
    };
    expect(labels(opened)).toEqual(['0', '5', '10 m']);
    const other = { ...vp, id: 'other', scale: 100 };
    const update = (viewports: typeof vp[]) => updateSheetBars(opened, { ...opened, layouts: [{ ...layout, viewports }] });
    expect(labels(update([other, { ...vp, scale: 500 }]))).toEqual(['0', '10', '20 m']);
    expect(labels(update([other]))).toEqual(['!', '1 : ?']);
    expect(labels(update([{ ...vp, scale: 0 }]))).toEqual(['!', '1 : ?']);
  });
}
