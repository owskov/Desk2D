// Repeated block fields (two ATTDEFs with the same tag) in the places that walk a copy's attributes themselves:
// Laser Clean, placing a block, Split Parts' field data and the agent's entity summary. Synthetic drawings only.
import { describe, expect, it } from 'vitest';
import { parseDxf } from '@dxf/index';
import {
  attributeKey,
  burstBlockInsert,
  createBlankDocument,
  explodeEntity,
  makeBaseProps,
  type BlockAttributeDef,
  type CadDocument,
  type CadEntity,
  type InsertEntity,
} from '@core/index';
import { cleanDocumentForLaser, getDefaultLaserProfile, writeLaserDxf } from '../laser/laserCleanup';
import { analyzeSplitParts, createDefaultSplitProfile } from '@export/partSplitter';
import { summarizeEntityCompact } from '@agent/inspect';
import { createPlaceBlockCommandState, handleCommandInput } from '../../engine/commandRunner';
import { buildDxf } from '../../../test-lab/fixtures/synthetic-laser-dxf.mjs';

const field = (tag: string, y: number, defaultValue = ''): BlockAttributeDef => ({ tag, prompt: tag, defaultValue, position: { x: 0, y }, height: 2.5 });

/** Block K: a frame and three POS fields at y 0, 5 and 10. */
function drawing(attributes: Record<string, string>, extra?: Partial<InsertEntity>, defs = [field('POS', 0), field('POS', 5), field('POS', 10)]) {
  const doc = createBlankDocument('Felter', 'mm');
  const base = makeBaseProps(doc);
  doc.blocks.K = {
    name: 'K',
    basePoint: { x: 0, y: 0 },
    attDefs: defs,
    entities: [{ ...base, id: 'frame', layer: 'CUT', type: 'polyline', closed: true, vertices: [{ x: -10, y: -10, bulge: 0 }, { x: 60, y: -10, bulge: 0 }, { x: 60, y: 40, bulge: 0 }, { x: -10, y: 40, bulge: 0 }] } as CadEntity],
  };
  doc.entities.push({ ...base, id: 'k1', type: 'insert', blockName: 'K', position: { x: 100, y: 100 }, scaleX: 1, scaleY: 1, rotation: 0, attributes, ...extra } as InsertEntity);
  return doc;
}

const abc = { POS: 'a', [attributeKey('POS', 2)]: 'b', [attributeKey('POS', 3)]: 'c' };
const shown = (ents: CadEntity[]) => ents.flatMap(e => (e.type === 'text' ? [`${e.text}@${e.position.y}`] : [])).sort();

function laserTexts(doc: CadDocument) {
  const profile = getDefaultLaserProfile();
  const counted = cleanDocumentForLaser(doc, profile).counts.text;
  profile.rules.text = false;
  const res = cleanDocumentForLaser(doc, profile);
  return { counted, written: shown(parseDxf(writeLaserDxf(res, profile.output).text, 'out.dxf').entities) };
}

describe('Laser Clean draws each block field once', () => {
  it('L1: a copy made in Desk2D with three POS fields gives a, b and c once each', () => {
    const doc = drawing(abc);
    expect(shown(explodeEntity(doc.entities[0], doc) ?? [])).toEqual(['a@100', 'b@105', 'c@110']);
    expect(laserTexts(doc)).toEqual({ counted: 3, written: ['a@100', 'b@105', 'c@110'] });
  });

  it('L2: an opened DXF copy with three POS ATTRIBs gives a, b and c once each', () => {
    const dxf = buildDxf({
      blocks: [{ name: 'K', entities: [], attdefs: [{ tag: 'POS', p: [0, 0], def: '' }, { tag: 'POS', p: [0, 5], def: '' }, { tag: 'POS', p: [0, 10], def: '' }] }],
      entities: [{ t: 'INSERT', name: 'K', p: [100, 100], attribs: [{ tag: 'POS', p: [100, 100], value: 'a' }, { tag: 'POS', p: [100, 105], value: 'b' }, { tag: 'POS', p: [100, 110], value: 'c' }] }],
    });
    const doc = parseDxf(dxf, 'k.dxf');
    expect(laserTexts(doc)).toEqual({ counted: 3, written: ['a@100', 'b@105', 'c@110'] });
  });

  it('L3: an opened copy keeps an ATTRIB without its ATTDEF once, where it stands', () => {
    const doc = drawing({ POS: 'a', GAMMEL: 'g' }, { exactAttributes: true, attributeOverrides: { GAMMEL: { position: { x: 100, y: 130 }, height: 2.5 } } });
    expect(shown(explodeEntity(doc.entities[0], doc) ?? [])).toEqual(['a@100', 'g@130']);
    expect(laserTexts(doc)).toEqual({ counted: 2, written: ['a@100', 'g@130'] });
  });

  it('L4: a value left over from a removed field is not drawn, so Laser Clean does not write it either', () => {
    const doc = drawing({ ...abc, FJERNET: 'r' });
    expect(shown(explodeEntity(doc.entities[0], doc) ?? [])).toEqual(['a@100', 'b@105', 'c@110']);
    expect(laserTexts(doc)).toEqual({ counted: 3, written: ['a@100', 'b@105', 'c@110'] });
  });

  it('EXPLODE and BURST give each field once', () => {
    const doc = drawing(abc);
    expect(shown(burstBlockInsert(doc.entities[0] as InsertEntity, doc))).toEqual(['a@100', 'b@105', 'c@110']);
  });
});

describe('Placing a block with repeated fields', () => {
  it('each copy starts with the default of its own field', () => {
    const doc = drawing({}, undefined, [field('POS', 0, '1'), field('POS', 5, '2')]);
    doc.entities = [];
    const state = createPlaceBlockCommandState('K', 1, 1, 0, doc.blocks.K);
    const r = handleCommandInput(state, '0,0', doc, { x: 0, y: 0 }, 1);
    const next = r.docPatch!(doc);
    const ins = next.entities[next.entities.length - 1] as InsertEntity;
    expect(ins.attributes).toEqual({ POS: '1', [attributeKey('POS', 2)]: '2' });
    expect(shown(explodeEntity(ins, next) ?? [])).toEqual(['1@0', '2@5']);
  });
});

describe('Split Parts field data', () => {
  it('keeps the default of a repeated field that the copy has no value for', () => {
    const doc = drawing({ POS: 'a' }, undefined, [field('POS', 0), field('POS', 5, '2')]);
    const profile = createDefaultSplitProfile();
    profile.detectionMode = 'by-block';
    profile.resolveBlocks = false;
    const texts = analyzeSplitParts(doc, profile).texts.filter(t => t.kind === 'attrib');
    expect(texts.map(t => t.rawText)).toEqual(['POS: a\nPOS: 2']);
  });
});

describe('Agent entity summary', () => {
  it('names each field and tells repeated fields apart, never the raw key', () => {
    const doc = drawing({ POS: 'a', [attributeKey('POS', 2)]: 'b', 'PART NO': 'x' }, undefined, [field('POS', 0), field('POS', 5), field('PART NO', 10, 'standard'), field('TOM', 15, 'std')]);
    const summary = summarizeEntityCompact(doc.entities[0], doc);
    expect(summary.geometry.attributes).toEqual([
      { name: 'POS', value: 'a' },
      { name: 'POS', n: 2, value: 'b' },
      { name: 'PART NO', value: 'x' },
      { name: 'TOM', value: 'std' },
    ]);
    expect(JSON.stringify(summary)).not.toContain('\\u0001');
  });

  it('a copy without fields has no attributes entry', () => {
    const doc = drawing({}, undefined, []);
    expect(summarizeEntityCompact(doc.entities[0], doc).geometry).not.toHaveProperty('attributes');
  });
});
