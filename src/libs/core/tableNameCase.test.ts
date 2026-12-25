import { describe, expect, it } from 'vitest';
import { createBlankDocument, type CadDocument, type CadEntity, type DimStyle, type InsertEntity, type Layer, type TextStyle } from './types';
import { makeBaseProps } from './entityOps';
import { fitIncomingTableNames, renameNamedObject, resolveTableNameCase, tableNameKey } from './tableNames';
import { openReplacementsLine, emptyOpenReplacements } from './openReplacements';
import { renderHistoryText, HistoryText } from './historyMessage';

/**
 * lag-navne-store-smaa-01 (facit F1–F4, F6, F7, F10, F15). Names that differ only in letter case ("Wall" and "WALL")
 * are one name in Desk2D and in other CAD programs, which keep the first record and drop the second. Desk2D keeps
 * every property: the same record joins the first, a different one gets a free name of its own, and the user is told.
 */

const layer = (name: string, extra: Partial<Layer> = {}): Layer => ({
  name, color: '#e6edf3', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true, ...extra,
});
const line = (doc: CadDocument, id: string, layerName: string): CadEntity =>
  ({ ...makeBaseProps(doc), id, type: 'line', layer: layerName, p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } }) as unknown as CadEntity;
const insert = (doc: CadDocument, id: string, blockName: string, layerName = '0'): InsertEntity =>
  ({ ...makeBaseProps(doc), id, type: 'insert', layer: layerName, blockName, position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 }) as InsertEntity;
const style = (name: string, extra: Partial<TextStyle> = {}): TextStyle =>
  ({ name, fontFamily: 'sans', height: 0, widthFactor: 1, obliqueDeg: 0, bold: false, italic: false, ...extra });

function twins(a: Layer, b: Layer): CadDocument {
  const doc = createBlankDocument('Twins', 'mm');
  doc.layers = [layer('0'), a, b];
  doc.entities = [line(doc, 'a', a.name), line(doc, 'b', b.name)];
  return doc;
}

const layerOf = (doc: CadDocument, name: string) => doc.layers.find((l) => l.name === name);

describe('layers whose names differ only in letter case', () => {
  it('F1: different colors keep both layers; the second gets a free name and keeps its objects', () => {
    const res = resolveTableNameCase(twins(layer('Wall', { color: '#ff0000', colorAci: 1 }), layer('WALL', { color: '#00ff00', colorAci: 3 })));
    expect(res.doc.layers.map((l) => l.name)).toEqual(['0', 'Wall', 'WALL (2)']);
    expect(layerOf(res.doc, 'Wall')).toMatchObject({ color: '#ff0000', colorAci: 1 });
    expect(layerOf(res.doc, 'WALL (2)')).toMatchObject({ color: '#00ff00', colorAci: 3 });
    expect(res.doc.entities.map((e) => e.layer)).toEqual(['Wall', 'WALL (2)']);
    expect(res.changes).toEqual([{ kind: 'layer', from: 'WALL', to: 'WALL (2)', merged: false }]);
  });

  it('F2: the same properties join into the first spelling, and its objects follow', () => {
    const res = resolveTableNameCase(twins(layer('Door', { color: '#ff0000' }), layer('DOOR', { color: '#ff0000' })));
    expect(res.doc.layers.map((l) => l.name)).toEqual(['0', 'Door']);
    expect(res.doc.entities.map((e) => e.layer)).toEqual(['Door', 'Door']);
    expect(res.changes).toEqual([{ kind: 'layer', from: 'DOOR', to: 'Door', merged: true }]);
  });

  it.each<[string, Partial<Layer>]>([
    ['linetype', { linetype: 'DASHED' }],
    ['lineweight', { lineweight: 0.5 }],
    ['frozen', { frozen: true }],
    ['locked', { locked: true }],
    ['off', { visible: false }],
    ['no plot', { printable: false }],
    ['transparency', { transparency: 0.5 }],
    ['true color', { sourceTrueColor: '#123456' }],
  ])('F3: a different %s is never lost', (_what, extra) => {
    const res = resolveTableNameCase(twins(layer('Wall'), layer('WALL', extra)));
    expect(res.doc.layers.map((l) => l.name)).toEqual(['0', 'Wall', 'WALL (2)']);
    expect(layerOf(res.doc, 'WALL (2)')).toMatchObject(extra);
    expect(layerOf(res.doc, 'Wall')).toMatchObject(layer('Wall'));
  });

  it('F4: Nordic letters: dør/DØR join when the same and stay apart when not', () => {
    expect(resolveTableNameCase(twins(layer('dør'), layer('DØR'))).doc.layers.map((l) => l.name)).toEqual(['0', 'dør']);
    const apart = resolveTableNameCase(twins(layer('dør', { color: '#ff0000' }), layer('DØR', { color: '#00ff00' })));
    expect(apart.doc.layers.map((l) => l.name)).toEqual(['0', 'dør', 'DØR (2)']);
    expect(resolveTableNameCase(twins(layer('Æble'), layer('æble'))).changes[0]).toMatchObject({ merged: true, to: 'Æble' });
  });

  it('F4: ß and the Turkish i/ı/İ are never joined (other programs keep them apart, or AUDIT calls them duplicates)', () => {
    for (const [a, b] of [['Straße', 'STRASSE'], ['kılıf', 'KILIF'], ['İskele', 'iskele'], ['ISTOL', 'ıstol']]) {
      const res = resolveTableNameCase(twins(layer(a), layer(b)));
      expect(res.doc.layers.map((l) => l.name), `${a}/${b}`).toEqual(['0', a, `${b} (2)`]);
      expect(res.changes[0].merged).toBe(false);
    }
  });

  it('a free name skips names already taken in any letter case', () => {
    const doc = twins(layer('Wall', { color: '#ff0000' }), layer('WALL', { color: '#00ff00' }));
    doc.layers.push(layer('wall (2)'), layer('wALL', { color: '#0000ff' }));
    const res = resolveTableNameCase(doc);
    expect(res.doc.layers.map((l) => l.name)).toEqual(['0', 'Wall', 'WALL (3)', 'wall (2)', 'wALL (4)']);
    expect(new Set(res.doc.layers.map((l) => tableNameKey(l.name))).size).toBe(res.doc.layers.length);
  });

  it('every reference spelled like the second record follows it: blocks, attributes, viewports, states, current layer', () => {
    const doc = twins(layer('Wall', { color: '#ff0000' }), layer('WALL', { color: '#00ff00' }));
    doc.blocks.B = { name: 'B', basePoint: { x: 0, y: 0 }, entities: [line(doc, 'bl', 'WALL')],
      attDefs: [{ tag: 'T', prompt: 'T', defaultValue: '', position: { x: 0, y: 0 }, height: 2.5, layer: 'WALL' }] };
    doc.entities.push({ ...insert(doc, 'i', 'B', 'Wall'), attributeOverrides: { T: { layer: 'WALL' } } } as InsertEntity);
    doc.currentLayer = 'WALL';
    doc.layouts = doc.layouts.map((l, i) => (i === 0 ? { ...l, viewports: [{ id: 'v', frozenLayers: ['WALL', 'Wall'] } as never] } : l));
    doc.layerStates = [{ id: 's', name: 'S', createdAt: '', layers: [layer('Wall'), layer('WALL', { frozen: true })] }];
    const d = resolveTableNameCase(doc).doc;
    expect(d.blocks.B.entities[0].layer).toBe('WALL (2)');
    expect(d.blocks.B.attDefs?.[0].layer).toBe('WALL (2)');
    expect((d.entities[2] as InsertEntity).attributeOverrides?.T.layer).toBe('WALL (2)');
    expect(d.entities[2].layer).toBe('Wall');
    expect(d.currentLayer).toBe('WALL (2)');
    expect(d.layouts[0].viewports?.[0].frozenLayers).toEqual(['WALL (2)', 'Wall']);
    expect(d.layerStates?.[0].layers.map((l) => [l.name, l.frozen])).toEqual([['Wall', false], ['WALL (2)', true]]);
  });

  it('F15: a drawing without such names is returned as it is (same object, nothing to tell)', () => {
    const doc = twins(layer('Wall'), layer('Door'));
    doc.blocks.Pin = { name: 'Pin', basePoint: { x: 0, y: 0 }, entities: [] };
    const res = resolveTableNameCase(doc);
    expect(res.doc).toBe(doc);
    expect(res.changes).toEqual([]);
  });

  it('F15: checking 20 000 layers and blocks without twins takes well under the time of reading them', () => {
    const doc = createBlankDocument('Big', 'mm');
    doc.layers = Array.from({ length: 20000 }, (_, i) => layer(`Layer ${i}`));
    for (let i = 0; i < 20000; i++) doc.blocks[`Block ${i}`] = { name: `Block ${i}`, basePoint: { x: 0, y: 0 }, entities: [] };
    const t0 = performance.now();
    expect(resolveTableNameCase(doc).doc).toBe(doc);
    expect(performance.now() - t0).toBeLessThan(500);
  });
});

describe('blocks, text styles and dimension styles follow the same rule (F6, F7)', () => {
  it('blocks Pin/PIN with different content: both kept, inserts follow, RENAME works afterwards', () => {
    const doc = createBlankDocument('B', 'mm');
    doc.blocks.Pin = { name: 'Pin', basePoint: { x: 0, y: 0 }, entities: [line(doc, 'p1', '0')] };
    doc.blocks.PIN = { name: 'PIN', basePoint: { x: 5, y: 5 }, entities: [line(doc, 'p2', '0'), line(doc, 'p3', '0')] };
    doc.blocks.Holder = { name: 'Holder', basePoint: { x: 0, y: 0 }, entities: [insert(doc, 'n', 'PIN')] };
    doc.entities = [insert(doc, 'a', 'Pin'), insert(doc, 'b', 'PIN'), { ...makeBaseProps(doc), id: 'm', type: 'leader', points: [], text: '', textHeight: 1, blockName: 'PIN' } as unknown as CadEntity];
    const res = resolveTableNameCase(doc);
    expect(Object.keys(res.doc.blocks).sort()).toEqual(['Holder', 'PIN (2)', 'Pin']);
    expect(res.doc.blocks['PIN (2)']).toMatchObject({ name: 'PIN (2)', basePoint: { x: 5, y: 5 } });
    expect(res.doc.blocks['PIN (2)'].entities).toHaveLength(2);
    expect(res.doc.entities.map((e) => (e as InsertEntity).blockName)).toEqual(['Pin', 'PIN (2)', 'PIN (2)']);
    expect((res.doc.blocks.Holder.entities[0] as InsertEntity).blockName).toBe('PIN (2)');
    expect(res.changes).toEqual([{ kind: 'block', from: 'PIN', to: 'PIN (2)', merged: false }]);
    const renamed = renameNamedObject(res.doc, 'block', 'Pin', 'Pin A');
    expect(renamed.ok).toBe(true);
  });

  it('identical blocks (apart from object ids) join', () => {
    const doc = createBlankDocument('B', 'mm');
    doc.blocks.Pin = { name: 'Pin', basePoint: { x: 0, y: 0 }, entities: [line(doc, 'p1', '0')] };
    doc.blocks.PIN = { name: 'PIN', basePoint: { x: 0, y: 0 }, entities: [line(doc, 'p2', '0')] };
    doc.entities = [insert(doc, 'a', 'Pin'), insert(doc, 'b', 'PIN')];
    const res = resolveTableNameCase(doc);
    expect(Object.keys(res.doc.blocks)).toEqual(['Pin']);
    expect(res.doc.entities.map((e) => (e as InsertEntity).blockName)).toEqual(['Pin', 'Pin']);
    expect(res.changes[0]).toMatchObject({ kind: 'block', merged: true });
  });

  it('text styles Notat/NOTAT: different fonts kept apart, texts and fields follow', () => {
    const doc = createBlankDocument('S', 'mm');
    doc.textStyles = [style('Standard'), style('Notat', { height: 2.5 }), style('NOTAT', { fontFamily: 'serif', widthFactor: 0.8 })];
    doc.entities = [
      { ...makeBaseProps(doc), id: 't1', type: 'text', position: { x: 0, y: 0 }, text: 'a', height: 2.5, rotation: 0, styleName: 'Notat' } as CadEntity,
      { ...makeBaseProps(doc), id: 't2', type: 'text', position: { x: 0, y: 0 }, text: 'b', height: 2.5, rotation: 0, styleName: 'NOTAT' } as CadEntity,
    ];
    doc.currentTextStyle = 'NOTAT';
    const res = resolveTableNameCase(doc);
    expect((res.doc.textStyles ?? []).map((s) => s.name)).toEqual(['Standard', 'Notat', 'NOTAT (2)']);
    expect(res.doc.textStyles?.[2]).toMatchObject({ fontFamily: 'serif', widthFactor: 0.8 });
    expect(res.doc.entities.map((e) => (e as { styleName?: string }).styleName)).toEqual(['Notat', 'NOTAT (2)']);
    expect(res.doc.currentTextStyle).toBe('NOTAT (2)');
    expect(resolveTableNameCase({ ...doc, textStyles: [style('Notat'), style('NOTAT')] }).doc.textStyles?.map((s) => s.name)).toEqual(['Notat']);
  });

  it('dimension styles Mål/MÅL: different sizes kept apart, dimensions and the active style follow', () => {
    const doc = createBlankDocument('D', 'mm');
    const base: DimStyle = { ...doc.dimStyle };
    doc.dimStyles = [{ ...base, name: 'Mål', textHeight: 2.5 }, { ...base, name: 'MÅL', textHeight: 5 }];
    doc.dimStyle = doc.dimStyles[1];
    doc.entities = [{ ...makeBaseProps(doc), id: 'd', type: 'dimension', styleName: 'MÅL' } as unknown as CadEntity];
    const res = resolveTableNameCase(doc);
    expect((res.doc.dimStyles ?? []).map((s) => [s.name, s.textHeight])).toEqual([['Mål', 2.5], ['MÅL (2)', 5]]);
    expect(res.doc.dimStyle.name).toBe('MÅL (2)');
    expect((res.doc.entities[0] as { styleName?: string }).styleName).toBe('MÅL (2)');
  });
});

describe('the message (F1, F2)', () => {
  it('opening says which names were kept apart and which were joined, in the UI language', () => {
    const r = emptyOpenReplacements();
    r.names = [
      { kind: 'layer', from: 'WALL', to: 'WALL (2)', merged: false },
      { kind: 'block', from: 'PIN', to: 'PIN (2)', merged: false },
      { kind: 'layer', from: 'DOOR', to: 'Door', merged: true },
    ];
    expect(openReplacementsLine('plan.dxf', r)).toBe(
      'Replaced when reading "plan.dxf": names that differ only in letter case, kept apart with their own properties: '
      + 'layer WALL → WALL (2); block PIN → PIN (2); names that differ only in letter case and have the same properties, joined: '
      + 'layer DOOR → Door. Save writes them this way.');
  });

  it('every new history text has a Danish translation', async () => {
    const { loadAppLanguage } = await import('./i18n');
    await loadAppLanguage('da');
    const part = new HistoryText('names that differ only in letter case, kept apart with their own properties: {list}', {
      list: new HistoryText('{kind} {from} → {to}', { kind: new HistoryText('layer'), from: 'WALL', to: 'WALL (2)' }),
    });
    expect(renderHistoryText(part, 'da')).not.toMatch(/names that differ|layer /);
  });
});

describe('Paste from another drawing (F10)', () => {
  const host = (): CadDocument => {
    const doc = createBlankDocument('Host', 'mm');
    doc.layers = [layer('0'), layer('Wall', { color: '#ff0000' })];
    doc.blocks.Pin = { name: 'Pin', basePoint: { x: 0, y: 0 }, entities: [line(doc, 'h', '0')] };
    return doc;
  };
  const incoming = (l: Layer, blockLen = 1) => {
    const doc = createBlankDocument('Src', 'mm');
    return {
      entities: [line(doc, 'x', l.name), insert(doc, 'y', 'PIN', l.name)],
      layers: [l],
      blocks: { PIN: { name: 'PIN', basePoint: { x: 0, y: 0 }, entities: Array.from({ length: blockLen }, (_, i) => line(doc, `s${i}`, '0')) } },
      textStyles: [],
      dimStyles: [],
    };
  };

  it('a different layer in another letter case comes in under a free name, the drawing is unchanged', () => {
    const h = host();
    const res = fitIncomingTableNames(h, incoming(layer('WALL', { color: '#00ff00' }), 2));
    expect(res.incoming.layers.map((l) => [l.name, l.color])).toEqual([['WALL (2)', '#00ff00']]);
    expect(res.incoming.entities.map((e) => e.layer)).toEqual(['WALL (2)', 'WALL (2)']);
    expect(Object.keys(res.incoming.blocks)).toEqual(['PIN (2)']);
    expect((res.incoming.entities[1] as InsertEntity).blockName).toBe('PIN (2)');
    expect(res.changes.map((c) => `${c.kind}:${c.from}>${c.to}:${c.merged}`)).toEqual(['layer:WALL>WALL (2):false', 'block:PIN>PIN (2):false']);
    expect(h.layers.map((l) => l.name)).toEqual(['0', 'Wall']);
  });

  it('the same layer and block in another letter case land on the drawing\'s own', () => {
    const res = fitIncomingTableNames(host(), incoming(layer('WALL', { color: '#ff0000' })));
    expect(res.incoming.layers).toEqual([]);
    expect(res.incoming.entities.map((e) => e.layer)).toEqual(['Wall', 'Wall']);
    expect(res.incoming.blocks).toEqual({});
    expect((res.incoming.entities[1] as InsertEntity).blockName).toBe('Pin');
    expect(res.changes.every((c) => c.merged)).toBe(true);
  });

  it('names spelled as in the drawing are left to Paste as before, and nothing changes without twins', () => {
    const src = incoming(layer('Wall', { color: '#00ff00' }));
    src.blocks = { Pin: { ...src.blocks.PIN, name: 'Pin' } } as never;
    src.entities = [src.entities[0]];
    const res = fitIncomingTableNames(host(), src);
    expect(res.incoming).toBe(src);
    expect(res.changes).toEqual([]);
  });
});
