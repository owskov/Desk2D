import { describe, expect, it } from 'vitest';
import { commandChoiceLabel, commandPrompt } from '../core/commandDisplay';
import { loadAppLanguage } from '../core/i18n';
import {
  type CadDocument,
  createBlankDocument,
  createId,
  entityBBox,
  getAllBuiltInSymbols,
  type InsertEntity,
  makeBaseProps,
  resolveInsertEntities,
  type TextEntity,
} from '@core/index';
import { bboxIntersects } from '@geom/index';
import {
  autoNumberWireNets,
  connectBlockPinsWithWire,
  duplicateWireNumbers,
  findDuplicateDesignators,
  fixComponentDesignators,
  generateElectricalCrossRefReport,
  rerouteConnectedWires,
  isUserWireNumber,
  nextWireNumber,
  resolveBlockPinWorldPosition,
  setWireNumber,
} from '@niche/index';
import { parseDxf } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { createPlaceBlockCommandState, handleCommandInput, handleCommandPoint, startCommand } from '../../engine/commandRunner';
import { deserializeProject, serializeProject } from '@export/projectIO';

const sym = (id: string) => {
  const s = getAllBuiltInSymbols().find((x) => x.id === id);
  if (!s) throw new Error(`missing symbol ${id}`);
  return s;
};

function addInsert(doc: CadDocument, blockId: string, x: number, y: number, rotation = 0, tag?: string): InsertEntity {
  const s = sym(blockId);
  doc.blocks[s.block.name] = s.block;
  const ins: InsertEntity = {
    ...makeBaseProps(doc),
    id: createId(),
    type: 'insert',
    blockName: s.block.name,
    position: { x, y },
    scaleX: 1,
    scaleY: 1,
    rotation,
    ...(tag ? { attributes: { TAG: tag } } : {}),
  };
  doc.entities.push(ins);
  return ins;
}

const labelOf = (doc: CadDocument, i: number) =>
  doc.entities.find((e) => e.id === doc.wireNets![i].labelEntityId) as TextEntity;

/** Stamp with the same PLACEBLOCK path the symbol library uses. */
function stamp(doc: CadDocument, id: string, x: number, y: number): CadDocument {
  const block = sym(id).block;
  const st = createPlaceBlockCommandState(block.name, 1, 1, 0, doc.blocks[block.name] ? undefined : block);
  return handleCommandPoint(st, { x, y }, doc, 2).docPatch!(doc);
}

describe('el-numre-01: reproduction on udvikling', () => {
  it('K5: Renumber puts numbers the user typed on the drawing back to W001 without asking', () => {
    let doc = createBlankDocument('Styrestrøm', 'mm');
    const s1 = addInsert(doc, 'ELEC-PUSHBUTTON', 0, 0);
    const k1 = addInsert(doc, 'ELEC-RELAY-COIL', 100, 0);
    const h1 = addInsert(doc, 'ELEC-LAMP-PILOT', 100, -60);
    doc = connectBlockPinsWithWire(doc, { insertId: s1.id, pinId: '2' }, { insertId: k1.id, pinId: 'A1' }).doc;
    doc = connectBlockPinsWithWire(doc, { insertId: k1.id, pinId: 'A2' }, { insertId: h1.id, pinId: 'X1' }).doc;
    // the user writes 1 and 2 on the drawing: the wire list follows
    doc = { ...doc, entities: doc.entities.map((e) => (e.id === labelOf(doc, 0).id ? { ...e, text: '1' } : e.id === labelOf(doc, 1).id ? { ...e, text: '2' } : e)) };
    doc = rerouteConnectedWires(doc).doc;
    expect(doc.wireNets!.map((n) => n.wireNumber)).toEqual(['1', '2']);
    // Renumber keeps them
    const renumbered = autoNumberWireNets(doc).doc;
    expect(renumbered.wireNets!.map((n) => n.wireNumber)).toEqual(['1', '2']);
  });

  it.skip('K5: a relay contact may carry its coil designation K1 without a duplicate warning or a rename to K2', () => {
    let doc = createBlankDocument('Styrestrøm', 'mm');
    doc = stamp(doc, 'ELEC-RELAY-COIL', 0, 0);
    doc = stamp(doc, 'ELEC-CONTACT-NO', 0, -60);
    const tags = doc.entities.filter((e): e is InsertEntity => e.type === 'insert').map((e) => e.attributes?.TAG);
    expect(tags).toEqual(['K1', 'K1']);
    expect(findDuplicateDesignators(doc)).toEqual([]);
    expect(fixComponentDesignators(doc).changed).toBe(0);
  });

  it.skip('K5: the auxiliary contact terminals 13-14 can be changed to 23-24 and the wire list shows them', () => {
    let doc = createBlankDocument('Styrestrøm', 'mm');
    doc = stamp(doc, 'ELEC-CONTACT-NO', 0, 0);
    doc = stamp(doc, 'ELEC-LAMP-PILOT', 100, 0);
    const [k, h] = doc.entities.filter((e): e is InsertEntity => e.type === 'insert');
    const keys = Object.keys(k.attributes ?? {});
    expect(keys.filter((key) => key !== 'TAG').length).toBe(2);
    doc = { ...doc, entities: doc.entities.map((e) => (e.id === k.id ? { ...k, attributes: { ...k.attributes, PIN_13: '23', PIN_14: '24' } } : e)) };
    doc = connectBlockPinsWithWire(doc, { insertId: k.id, pinId: '14' }, { insertId: h.id, pinId: 'X1' }).doc;
    expect(generateElectricalCrossRefReport(doc).wires[0].fromPin).toBe('24');
  });

  it.skip('K5: after a 90° turn A1 and A2 are shown on the drawing at the pins the wire list names', () => {
    let doc = createBlankDocument('Styrestrøm', 'mm');
    doc = stamp(doc, 'ELEC-RELAY-COIL', 0, 0);
    const coil = doc.entities.find((e): e is InsertEntity => e.type === 'insert')!;
    const turned = { ...coil, rotation: Math.PI / 2 };
    doc = { ...doc, entities: [turned] };
    const texts = resolveInsertEntities(turned, doc).filter((e): e is TextEntity => e.type === 'text');
    for (const pin of ['A1', 'A2']) {
      const p = resolveBlockPinWorldPosition(doc, { insertId: coil.id, pinId: pin })!.point;
      const t = texts.find((x) => x.text === pin);
      expect(t, pin).toBeDefined();
      expect(Math.hypot(t!.position.x - p.x, t!.position.y - p.y)).toBeLessThan(8);
    }
  });

  it.skip('fund 3: WIRECONNECT ignores the layer the user made current for wires', () => {
    let doc = createBlankDocument('Styrestrøm', 'mm');
    doc.layers = [...doc.layers, { ...doc.layers[0], name: 'WIRES', color: '#ff0000', description: undefined }];
    doc.currentLayer = 'WIRES';
    const a = addInsert(doc, 'ELEC-FUSE', 0, 0);
    const b = addInsert(doc, 'ELEC-LAMP-PILOT', 100, 0);
    doc = connectBlockPinsWithWire(doc, { insertId: a.id, pinId: '2' }, { insertId: b.id, pinId: 'X1' }).doc;
    expect(doc.entities.find((e) => e.id === doc.wireNets![0].entityId)?.layer).toBe('WIRES');
  });

  it.skip('fund 3: wire numbers are about 3× the symbol text and sit on the symbols', () => {
    let doc = createBlankDocument('Styrestrøm', 'mm');
    const a = addInsert(doc, 'ELEC-PUSHBUTTON', 0, 0, 0, 'S1');
    const b = addInsert(doc, 'ELEC-RELAY-COIL', 50, 0, 0, 'K1');
    doc = connectBlockPinsWithWire(doc, { insertId: a.id, pinId: '2' }, { insertId: b.id, pinId: 'A1' }).doc;
    const label = labelOf(doc, 0);
    expect(label.height).toBeLessThanOrEqual(3.5 + 1e-9);
    const box = entityBBox(label, doc);
    for (const ins of [a, b]) expect(bboxIntersects(box, entityBBox(ins, doc)), ins.blockName).toBe(false);
  });
});

/** Three wires S1:2 → K1:A1, K1:A2 → H1:X1, S1:1 → H1:X2. */
function circuit() {
  let doc = createBlankDocument('Styrestrøm', 'mm');
  const s1 = addInsert(doc, 'ELEC-PUSHBUTTON', 0, 0, 0, 'S1');
  const k1 = addInsert(doc, 'ELEC-RELAY-COIL', 100, 0, 0, 'K1');
  const h1 = addInsert(doc, 'ELEC-LAMP-PILOT', 100, -60, 0, 'H1');
  doc = connectBlockPinsWithWire(doc, { insertId: s1.id, pinId: '2' }, { insertId: k1.id, pinId: 'A1' }).doc;
  doc = connectBlockPinsWithWire(doc, { insertId: k1.id, pinId: 'A2' }, { insertId: h1.id, pinId: 'X1' }).doc;
  doc = connectBlockPinsWithWire(doc, { insertId: s1.id, pinId: '1' }, { insertId: h1.id, pinId: 'X2' }).doc;
  return { doc, s1, k1, h1 };
}

describe('1) a wire number is changed in the wire list', () => {
  it('the label on the drawing shows the new number at once and the wire list, CSV and saved file agree', () => {
    const { doc } = circuit();
    const net = doc.wireNets![1];
    const next = setWireNumber(doc, net.id, ' 5 ')!;
    expect(next.wireNets![1]).toMatchObject({ wireNumber: '5', numberSetByUser: true });
    expect(labelOf(next, 1).text).toBe('5');
    expect(labelOf(next, 1).position).toEqual(labelOf(doc, 1).position);
    // nothing else moves or changes
    expect(next.entities.filter((e) => e.id !== net.labelEntityId)).toEqual(doc.entities.filter((e) => e.id !== net.labelEntityId));
    const rep = generateElectricalCrossRefReport(next);
    expect(rep.wires.map((w) => w.wireNumber)).toEqual(['5', 'W001', 'W003']);
    expect(rep.csv).toContain('\r\n5,K1,A2,H1,X1');
    const reopened = deserializeProject(serializeProject(next));
    expect(reopened.wireNets![1]).toMatchObject({ wireNumber: '5', numberSetByUser: true });
    // the next edit pass keeps it (the label and the wire list say the same)
    expect(rerouteConnectedWires(reopened).doc.wireNets![1].wireNumber).toBe('5');
  });

  it('the same number on two wires is a warning, not a refusal', () => {
    const { doc } = circuit();
    const next = setWireNumber(doc, doc.wireNets![2].id, 'W001')!;
    expect(next.wireNets!.map((n) => n.wireNumber)).toEqual(['W001', 'W002', 'W001']);
    expect(duplicateWireNumbers(next)).toEqual(['W001']);
    expect(duplicateWireNumbers(doc)).toEqual([]);
  });

  it('an empty number or a line break is refused; an unknown wire changes nothing', () => {
    const { doc } = circuit();
    expect(setWireNumber(doc, doc.wireNets![0].id, '  ')).toBeNull();
    expect(setWireNumber(doc, doc.wireNets![0].id, '1\n2')).toBeNull();
    expect(setWireNumber(doc, 'nope', '7')).toBeNull();
  });

  it('a number typed on the drawing itself counts as the user\'s own', () => {
    const { doc } = circuit();
    const edited = { ...doc, entities: doc.entities.map((e) => (e.id === labelOf(doc, 0).id ? { ...e, text: '3' } : e)) };
    expect(rerouteConnectedWires(edited).doc.wireNets![0]).toMatchObject({ wireNumber: '3', numberSetByUser: true });
  });
});

describe('2) Renumber keeps the numbers the user set', () => {
  /** Wires 1 and 2 typed by the user, the third still W003. */
  const mixed = () => {
    const { doc, s1, k1, h1 } = circuit();
    let d = setWireNumber(doc, doc.wireNets![0].id, '1')!;
    d = setWireNumber(d, d.wireNets![1].id, '2')!;
    return { doc: d, s1, k1, h1 };
  };

  it('keeps the user\'s numbers and their labels in place, numbers the rest in the same style and says how many', () => {
    const { doc } = mixed();
    const res = autoNumberWireNets(doc);
    expect(res).toMatchObject({ count: 1, kept: 2, first: '3', last: '3' });
    expect(res.doc.wireNets!.map((n) => n.wireNumber)).toEqual(['1', '2', '3']);
    for (const i of [0, 1]) expect(labelOf(res.doc, i)).toEqual(labelOf(doc, i));
    expect(labelOf(res.doc, 2).text).toBe('3');
    expect(res.doc.wireNets![2].numberSetByUser).toBe(false);
  });

  it('All renumbers every wire again', () => {
    const { doc } = mixed();
    const res = autoNumberWireNets(doc, undefined, 1, undefined, { all: true });
    expect(res).toMatchObject({ count: 3, kept: 0 });
    expect(res.doc.wireNets!.map((n) => n.wireNumber)).toEqual(['1', '2', '3']);
    expect(res.doc.wireNets!.every((n) => n.numberSetByUser === false)).toBe(true);
    // a drawing that has only W numbers stays W001 …
    const plain = circuit().doc;
    expect(autoNumberWireNets(plain, undefined, 1, undefined, { all: true }).doc.wireNets!.map((n) => n.wireNumber)).toEqual(['W001', 'W002', 'W003']);
  });

  it('a kept number is never given to another wire', () => {
    const { doc } = circuit();
    const d = setWireNumber(doc, doc.wireNets![2].id, 'W001')!;
    const res = autoNumberWireNets(d);
    expect(res.doc.wireNets!.map((n) => n.wireNumber)).toEqual(['W002', 'W003', 'W001']);
  });

  it('AUTOWIRENUM asks first when there are own numbers; Enter keeps them, ALL renumbers all, each in one Undo step', () => {
    const { doc } = mixed();
    const start = startCommand('AUTOWIRENUM', doc, new Set());
    expect(start.docPatch).toBeUndefined();
    expect(start.nextState?.prompt).toBe('AUTOWIRENUM: Wire numbers you set yourself: 2 (kept). Enter = renumber the others (1), or choose [Keep/All]:');
    expect(start.nextState?.options.map((o) => o.keyword)).toEqual(['KEEP', 'ALL']);
    const keep = handleCommandInput(start.nextState!, '', doc, null, 2);
    expect(keep.pushUndo).toBe(true);
    expect(keep.nextState).toBeNull();
    expect(keep.docPatch!(doc).wireNets!.map((n) => n.wireNumber)).toEqual(['1', '2', '3']);
    expect(keep.logs?.join(' ')).toContain('Kept 2 wire numbers you set yourself');
    const all = handleCommandInput(start.nextState!, 'ALL', doc, null, 2);
    expect(all.docPatch!(doc).wireNets!.every((n) => n.numberSetByUser === false)).toBe(true);
    // without own numbers it renumbers at once, as before
    const plain = circuit().doc;
    const direct = startCommand('AUTOWIRENUM', plain, new Set());
    expect(direct.nextState).toBeNull();
    expect(direct.pushUndo).toBe(true);
  });

  it('the question is shown in the user\'s language (Danish) with translated choices', async () => {
    await loadAppLanguage('da');
    const { doc } = mixed();
    const st = startCommand('AUTOWIRENUM', doc, new Set()).nextState!;
    expect(commandPrompt(st, 'da')).toBe('AUTOWIRENUM: Ledningsnumre, du selv har sat: 2 (bevares). Enter = omnummerér de andre (1), eller vælg [Bevar mine numre (Enter)/Omnummerér alle ledninger (ALL)]:');
    expect(st.options.map((o) => commandChoiceLabel(o, 'AUTOWIRENUM', 'da'))).toEqual(['Bevar mine numre (Enter)', 'Omnummerér alle ledninger']);
  });

  it('a new wire continues the user\'s style: 4 after 1 … 3', () => {
    let { doc, s1, k1 } = mixed();
    doc = setWireNumber(doc, doc.wireNets![2].id, '3')!;
    expect(nextWireNumber(doc)).toBe('4');
    doc = connectBlockPinsWithWire(doc, { insertId: s1.id, pinId: '1' }, { insertId: k1.id, pinId: 'A1' }).doc;
    expect(doc.wireNets!.at(-1)).toMatchObject({ wireNumber: '4', numberSetByUser: false });
    expect(nextWireNumber(circuit().doc)).toBe('W004');
  });

  it('older drawings: only W001, W002 … count as automatic; the flag survives .f2d and DXF', () => {
    expect(isUserWireNumber({ wireNumber: 'W004' })).toBe(false);
    expect(isUserWireNumber({ wireNumber: '4' })).toBe(true);
    expect(isUserWireNumber({ wireNumber: '4', numberSetByUser: false })).toBe(false);
    expect(isUserWireNumber({ wireNumber: 'W004', numberSetByUser: true })).toBe(true);
    const { doc } = mixed();
    const back = parseDxf(writeDxf(doc));
    expect(back.wireNets!.map((n) => [n.wireNumber, n.numberSetByUser])).toEqual([['1', true], ['2', true], ['W003', false]]);
    expect(autoNumberWireNets(back).kept).toBe(2);
  });
});
