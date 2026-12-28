import { describe, expect, it } from 'vitest';
import {
  type BlockDefinition,
  type CadDocument,
  type CadEntity,
  createBlankDocument,
  getAllBuiltInSymbols,
  getDesignatorPrefix,
  type InsertEntity,
  resolveInsertEntities,
} from '@core/index';
import { writeDxf } from '@dxf/writer';
import { parseDxf } from '@dxf/parser';
import { exportDocumentToPdf, exportDocumentToSvg } from '@export/index';
import { deserializeProject, serializeProject } from '@export/projectIO';
import { createPlaceBlockCommandState, handleCommandPoint } from '../../engine/commandRunner';

const sym = (id: string) => {
  const s = getAllBuiltInSymbols().find((x) => x.id === id);
  if (!s) throw new Error(`missing symbol ${id}`);
  return s;
};

/** Stamp `count` copies of a library symbol with the same PLACEBLOCK path the symbol library uses. */
function stamp(doc: CadDocument, block: BlockDefinition, count: number, y = 0): CadDocument {
  let d = doc;
  let st = createPlaceBlockCommandState(block.name, 1, 1, 0, d.blocks[block.name] ? undefined : block);
  for (let i = 0; i < count; i++) {
    const r = handleCommandPoint(st, { x: 60 * i, y }, d, 2);
    d = r.docPatch!(d);
    st = r.nextState!;
  }
  return d;
}

const texts = (es: CadEntity[]) =>
  es.flatMap((e) => (e.type === 'text' || e.type === 'mtext' ? [(e as { text: string }).text] : []));

const count = (hay: string, needle: string) => hay.split(needle).length - 1;

describe('symbol designator text (symbol-k1-tekst-01)', () => {
  it('ELEC-RELAY-COIL has no fixed "K1" text; only the TAG attribute carries the designator', () => {
    const coil = sym('ELEC-RELAY-COIL');
    expect(texts(coil.block.entities)).toEqual([]);
    // el-numre-01: plus the terminal numbers A1/A2 at the pins
    expect(coil.block.attDefs?.map((a) => [a.tag, a.defaultValue])).toEqual([['TAG', 'K?'], ['TERMINAL1', 'A1'], ['TERMINAL2', 'A2']]);
    // the coil body and both pins are unchanged
    expect(coil.block.entities.map((e) => e.type)).toEqual(['polyline', 'line', 'line']);
    expect(coil.block.connectionPins?.map((p) => p.id)).toEqual(['A1', 'A2']);
  });

  it('no built-in symbol with a reference-designator prefix draws a fixed designator as static text', () => {
    const offenders: string[] = [];
    for (const s of getAllBuiltInSymbols()) {
      const prefix = getDesignatorPrefix(s.block);
      if (!prefix) continue;
      const re = new RegExp(`^\\s*[A-Z]{1,3}\\d+\\s*$`);
      for (const t of texts(s.block.entities)) if (re.test(t)) offenders.push(`${s.id}: "${t}"`);
    }
    expect(offenders).toEqual([]);
  });

  it('three coils placed from the library show K1, K2, K3 once each on canvas, SVG, PDF and DXF', () => {
    const coil = sym('ELEC-RELAY-COIL');
    const contact = sym('ELEC-CONTACT-NO');
    let doc = createBlankDocument('Relays', 'mm');
    doc = stamp(doc, coil.block, 3);
    doc = stamp(doc, contact.block, 2, -60);
    const inserts = doc.entities.filter((e): e is InsertEntity => e.type === 'insert');
    // el-numre-01: a relay contact belongs to the coil placed last, so both contacts are K3, not K4 and K5
    expect(inserts.map((i) => i.attributes?.TAG)).toEqual(['K1', 'K2', 'K3', 'K3', 'K3']);

    // canvas: what each coil insert resolves to (geometry + attribute texts)
    for (const [i, ins] of inserts.slice(0, 3).entries()) {
      expect(texts(resolveInsertEntities(ins, doc))).toEqual([`K${i + 1}`, 'A1', 'A2']);
    }

    const svg = exportDocumentToSvg(doc, { theme: 'light', background: true });
    for (const k of ['K1', 'K2']) expect(count(svg, `>${k}<`)).toBe(1);
    expect(count(svg, '>K3<')).toBe(3);

    const pdf = new TextDecoder('latin1').decode(exportDocumentToPdf(doc, doc.layouts[0]));
    for (const k of ['K1', 'K2']) expect(count(pdf, `(${k}) Tj`)).toBe(1);
    expect(count(pdf, '(K3) Tj')).toBe(3);

    const dxf = writeDxf(doc);
    const lines = dxf.split(/\r?\n/).map((l) => l.trim());
    for (const k of ['K1', 'K2']) expect(lines.filter((l) => l === k)).toHaveLength(1);
    expect(lines.filter((l) => l === 'K3')).toHaveLength(3);
    // and the DXF reads back with the same designators, still without a fixed "K1" in the block
    const back = parseDxf(dxf);
    const coilBlock = Object.values(back.blocks).find((b) => b.name.startsWith('ELEC-RELAY-COIL'));
    expect(coilBlock && texts(coilBlock.entities)).toEqual([]);
  });

  it('an existing drawing with the old coil definition is kept unchanged on F2D save and reopen (#176)', () => {
    const coil = sym('ELEC-RELAY-COIL');
    const oldDef: BlockDefinition = {
      ...coil.block,
      entities: [
        ...coil.block.entities,
        { ...coil.block.entities[0], id: 'old-k1', type: 'text', position: { x: 0, y: -2.5 }, text: 'K1', height: 5, rotation: 0, align: 'center' } as CadEntity,
      ],
    };
    let doc = createBlankDocument('Old', 'mm');
    doc.blocks[oldDef.name] = oldDef;
    doc = stamp(doc, oldDef, 2);
    const reopened = deserializeProject(serializeProject(doc));
    expect(texts(reopened.blocks[oldDef.name].entities)).toEqual(['K1']);
    expect(reopened.entities.filter((e) => e.type === 'insert').map((e) => (e as InsertEntity).attributes?.TAG)).toEqual(['K1', 'K2']);
    // same for DXF: the drawing's own block keeps its old text; nothing is redefined from the library on open
    const fromDxf = parseDxf(writeDxf(doc));
    expect(texts(fromDxf.blocks[oldDef.name].entities)).toEqual(['K1']);
  });
});
