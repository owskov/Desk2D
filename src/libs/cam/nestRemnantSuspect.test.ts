/**
 * K2, punkt 4: in 2D Nesting a remnant sheet is not quietly nested as a part. Only a whole word with a clear meaning
 * (RESTPLADE, REMNANT, OFFCUT …) counts, in a text inside exactly that outline, or in the outline's own layer or block
 * name. Such a part starts unticked with the way to Nest on Remnant; nothing is guessed from the shape.
 */
import { describe, expect, it } from 'vitest';
import { createBlankDocument, createId, makeBaseProps, type CadDocument, type CadEntity } from '@core/index';
import { extractNestableParts } from './nestingEngine';
import { findNonPartSuspects, findRemnantSuspects, remnantWord } from './nestPrep';

const UI = { groupHoles: true, attachMarkings: true, autoChainOpenContours: true, resolveBlocks: true, excludeNonCuttingLayers: true } as const;

function drawing(units: 'mm' | 'in' = 'mm') {
  const doc = createBlankDocument('rest', units);
  const layer = (name: string) => {
    if (!doc.layers.some((l) => l.name === name)) doc.layers.push({ ...doc.layers[0], name });
    return name;
  };
  const rect = (x: number, y: number, w: number, h: number, l = 'CUT'): CadEntity => {
    const e: CadEntity = { ...makeBaseProps(doc), id: createId(), layer: layer(l), type: 'polyline', closed: true, vertices: [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }] };
    doc.entities.push(e);
    return e;
  };
  const lShape = (l = 'CUT'): CadEntity => {
    const e: CadEntity = {
      ...makeBaseProps(doc), id: createId(), layer: layer(l), type: 'polyline', closed: true,
      vertices: [{ x: 0, y: 0 }, { x: 470, y: 0, bulge: 0.4142 }, { x: 520, y: 50 }, { x: 520, y: 210 }, { x: 300, y: 210 }, { x: 300, y: 360 }, { x: 0, y: 360 }],
    };
    doc.entities.push(e);
    return e;
  };
  const text = (s: string, x: number, y: number, l = 'NOTE') => {
    doc.entities.push({ ...makeBaseProps(doc), id: createId(), layer: layer(l), type: 'text', text: s, position: { x, y }, height: 10, rotation: 0 } as CadEntity);
  };
  const suspects = () => {
    const parts = extractNestableParts(doc, doc.entities.map((e) => e.id), UI).parts;
    return { parts, found: findRemnantSuspects(doc, parts) };
  };
  return { doc, rect, lShape, text, suspects };
}

const partOf = (parts: ReturnType<ReturnType<typeof drawing>['suspects']>['parts'], id: string) => parts.find((p) => p.sourceEntityIds.includes(id))!;

describe('remnant words: whole words with a clear meaning, in all 13 languages', () => {
  const hits: Record<string, string[]> = {
    en: ['REMNANT 520x360', 'Offcut', 'OFF-CUT 3 mm', 'remnants'],
    da: ['RESTPLADE 520x360 (L-FORM)', 'Pladerest', 'RESTPLADER'],
    de: ['RESTBLECH 3 mm', 'Restplatte', 'Blechrest', 'Reststück'],
    fr: ['CHUTE DE TÔLE 520x360', 'chute de tole', 'Chutes de tôle'],
    es: ['RETAL 520x360', 'Retales de chapa'],
    it: ['AVANZO LAMIERA 520x360 (L-SHAPE)', 'Avanzi', 'Ritaglio di lamiera'],
    nl: ['RESTPLAAT 520x360 (L-VORM)', 'Plaatrest'],
    no: ['RESTPLATE 520x360', 'Platerest'],
    sv: ['RESTPLÅT 520x360', 'Plåtrest'],
    pl: ['RESZTKA BLACHY 520x360', 'resztki blachy'],
    pt: ['RETALHO 520x360', 'Retalhos de chapa', 'Sobra de chapa'],
    tr: ['ARTIK SAC 520x360', 'Sac artığı', 'artık sac', 'ARTIK PARÇA'],
    zh: ['余料 520x360', '边角料', '这是剩余板料'],
  };
  const misses: Record<string, string[]> = {
    en: ['REST', 'ARMREST', 'RESTAURANT', 'INTEREST', 'REMNANTSX', 'CUT'],
    da: ['RESTPOSTEN', 'REST', 'RESTERENDE', 'PLADE'],
    de: ['REST', 'RESTLICH', 'BLECH', 'RESTMENGE'],
    fr: ['CHUTE', 'RESTE', 'TÔLE', 'PARACHUTE DE TÔLE'],
    es: ['RESTO', 'RETALIACIÓN', 'CHAPA'],
    it: ['AVANZAMENTO', 'AVANZATO', 'LAMIERA', 'RESTO', 'RITAGLIO'],
    nl: ['RESTANT', 'REST', 'PLAAT'],
    no: ['RESTEN', 'REST', 'PLATE'],
    sv: ['RESTEN', 'RESTERANDE', 'PLÅT'],
    pl: ['RESZTA', 'RESZTKA', 'BLACHA'],
    pt: ['RETALHAR', 'RESTO', 'CHAPA', 'SOBRA'],
    tr: ['ARTIK', 'SAC', 'ARTIKEL', 'PARÇA'],
    zh: ['剩余', '材料', '板'],
  };
  for (const [lang, words] of Object.entries(hits)) {
    it(`${lang}: finds ${words.join(' / ')}`, () => {
      for (const w of words) expect(remnantWord(w), w).not.toBeNull();
    });
  }
  for (const [lang, words] of Object.entries(misses)) {
    it(`${lang}: not ${words.join(' / ')}`, () => {
      for (const w of words) expect(remnantWord(w), w).toBeNull();
    });
  }
});

describe('a remnant in standard 2D Nesting', () => {
  it('an L-shaped remnant with a remnant text inside is flagged, with the outline to nest on; the parts are not', () => {
    const d = drawing();
    const rest = d.lShape();
    d.text('RESTPLADE 520x360 (L-FORM)', 40, 300);
    const a = d.rect(700, 0, 160, 110);
    const b = d.rect(900, 0, 120, 80);
    const { parts, found } = d.suspects();
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ kind: 'remnant', certain: true, remnantText: 'RESTPLADE', partId: partOf(parts, rest.id).id, remnantEntityId: rest.id, outerIds: [] });
    expect(found.map((s) => s.partId)).not.toContain(partOf(parts, a.id).id);
    expect(found.map((s) => s.partId)).not.toContain(partOf(parts, b.id).id);
  });

  it('the outline on a remnant layer is flagged without a text', () => {
    const d = drawing();
    const rest = d.lShape('AVANZO');
    d.rect(700, 0, 160, 110);
    const { found } = d.suspects();
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ name: 'AVANZO', remnantEntityId: rest.id });
  });

  it('only the outline that holds the text: other parts on the text layer or the same layer stay ticked', () => {
    const d = drawing();
    const rest = d.rect(0, 0, 400, 300, 'PLATES');
    const other = d.rect(500, 0, 100, 100, 'PLATES');
    d.text('Offcut', 20, 20, 'PLATES');
    d.text('Bracket', 520, 20, 'PLATES');
    const { parts, found } = d.suspects();
    expect(found.map((s) => s.partId)).toEqual([partOf(parts, rest.id).id]);
    expect(found.map((s) => s.partId)).not.toContain(partOf(parts, other.id).id);
  });

  it('a remnant text outside every part, or one that is part of a longer word, flags nothing', () => {
    const d = drawing();
    d.lShape();
    d.rect(700, 0, 160, 110);
    d.text('REMNANT', 600, 400);
    d.text('ARMREST', 40, 300);
    d.text('RESTPOSTEN', 750, 50);
    expect(d.suspects().found).toEqual([]);
  });

  it('a text in a hole of the outline is not inside the outline', () => {
    const d = drawing();
    d.rect(0, 0, 400, 300);
    d.rect(100, 100, 100, 100);
    d.text('REMNANT', 120, 120);
    const { found } = d.suspects();
    // The inner square is a hole of the plate, not a part: neither is flagged.
    expect(found).toEqual([]);
  });

  it('several remnants in inches are each flagged', () => {
    const d = drawing('in');
    const r1 = d.rect(0, 0, 20, 14);
    const r2 = d.rect(30, 0, 18, 12, 'OFFCUTS');
    d.text('REMNANT 20x14', 1, 1);
    d.rect(60, 0, 4, 3);
    const { found } = d.suspects();
    expect(found.map((s) => s.remnantEntityId).sort()).toEqual([r1.id, r2.id].sort());
  });

  it('a title block is not reported twice', () => {
    const d = drawing();
    d.rect(0, 0, 200, 60, 'CARTOUCHE');
    d.text('REMNANT USE ALLOWED', 10, 10);
    d.text('DRAWN BY', 10, 30);
    const parts = extractNestableParts(d.doc, d.doc.entities.map((e) => e.id), UI).parts;
    const title = findNonPartSuspects(d.doc, parts);
    expect(title).toHaveLength(1);
    expect(findRemnantSuspects(d.doc, parts, new Set(title.map((s) => s.partId)))).toEqual([]);
  });
});
