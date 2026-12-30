import { describe, expect, it } from 'vitest';
import { commandChoiceLabel, commandHistoryLine, commandPrompt } from '../core/commandDisplay';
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
import { bboxIntersects, distPointToSegment } from '@geom/index';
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
import { parseDwg } from '@dwg/reader';
import { serializeDrawingDwg } from '@export/drawingDwg';
import { exportDocumentToPdf } from '@export/index';
import { applyInsertAttributeValues, createTemplateDocument, getInsertAttributeRows, mirrorEntity, rotateEntity } from '@core/index';
import { writeDxf } from '@dxf/writer';
import { createPlaceBlockCommandState, handleCommandInput, handleCommandPoint, startCommand } from '../../engine/commandRunner';
import { deserializeProject, serializeProject } from '@export/projectIO';
import { prepareSelectionCopy } from '../../engine/copySelection';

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

  it('K5: a relay contact may carry its coil designation K1 without a duplicate warning or a rename to K2', () => {
    let doc = createBlankDocument('Styrestrøm', 'mm');
    doc = stamp(doc, 'ELEC-RELAY-COIL', 0, 0);
    doc = stamp(doc, 'ELEC-CONTACT-NO', 0, -60);
    const tags = doc.entities.filter((e): e is InsertEntity => e.type === 'insert').map((e) => e.attributes?.TAG);
    expect(tags).toEqual(['K1', 'K1']);
    expect(findDuplicateDesignators(doc)).toEqual([]);
    expect(fixComponentDesignators(doc).changed).toBe(0);
  });

  it('K5: the auxiliary contact terminals 13-14 can be changed to 23-24 and the wire list shows them', () => {
    let doc = createBlankDocument('Styrestrøm', 'mm');
    doc = stamp(doc, 'ELEC-CONTACT-NO', 0, 0);
    doc = stamp(doc, 'ELEC-LAMP-PILOT', 100, 0);
    const [k, h] = doc.entities.filter((e): e is InsertEntity => e.type === 'insert');
    const keys = Object.keys(k.attributes ?? {});
    expect(keys.filter((key) => key !== 'TAG').length).toBe(2);
    doc = { ...doc, entities: doc.entities.map((e) => (e.id === k.id ? { ...k, attributes: { ...k.attributes, TERMINAL1: '23', TERMINAL2: '24' } } : e)) };
    doc = connectBlockPinsWithWire(doc, { insertId: k.id, pinId: '14' }, { insertId: h.id, pinId: 'X1' }).doc;
    expect(generateElectricalCrossRefReport(doc).wires[0].fromPin).toBe('24');
  });

  it('K5: after a 90° turn A1 and A2 are shown on the drawing at the pins the wire list names', () => {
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

  it('fund 3: WIRECONNECT ignores the layer the user made current for wires', () => {
    let doc = createBlankDocument('Styrestrøm', 'mm');
    doc.layers = [...doc.layers, { ...doc.layers[0], name: 'WIRES', color: '#ff0000', description: undefined }];
    doc.currentLayer = 'WIRES';
    const a = addInsert(doc, 'ELEC-FUSE', 0, 0);
    const b = addInsert(doc, 'ELEC-LAMP-PILOT', 100, 0);
    doc = connectBlockPinsWithWire(doc, { insertId: a.id, pinId: '2' }, { insertId: b.id, pinId: 'X1' }).doc;
    expect(doc.entities.find((e) => e.id === doc.wireNets![0].entityId)?.layer).toBe('WIRES');
  });

  it('fund 3: wire numbers are about 3× the symbol text and sit on the symbols', () => {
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

  it('wires that meet at a terminal may share a number without a warning (User Test R1: one potential, one number)', () => {
    let doc = createBlankDocument('Styrestrøm', 'mm');
    const s1 = addInsert(doc, 'ELEC-PUSHBUTTON', 0, 0, 0, 'S1');
    const s2 = addInsert(doc, 'ELEC-PUSHBUTTON', 60, 0, 0, 'S2');
    const k = addInsert(doc, 'ELEC-CONTACT-NO', 60, -40, 0, 'K1');
    const h = addInsert(doc, 'ELEC-LAMP-PILOT', 160, -40, 0, 'H1');
    doc = connectBlockPinsWithWire(doc, { insertId: s1.id, pinId: '2' }, { insertId: s2.id, pinId: '1' }).doc;
    doc = connectBlockPinsWithWire(doc, { insertId: s1.id, pinId: '2' }, { insertId: k.id, pinId: '13' }).doc;
    doc = connectBlockPinsWithWire(doc, { insertId: k.id, pinId: '13' }, { insertId: h.id, pinId: 'X2' }).doc;
    doc = connectBlockPinsWithWire(doc, { insertId: k.id, pinId: '14' }, { insertId: h.id, pinId: 'X1' }).doc;
    const [a, b, c, d] = doc.wireNets!;
    doc = setWireNumber(doc, a.id, '2')!;
    doc = setWireNumber(doc, b.id, '2')!; // shares S1:2 with a
    doc = setWireNumber(doc, c.id, '2')!; // shares K1:13 with b, so the same potential as a
    expect(duplicateWireNumbers(doc)).toEqual([]);
    doc = setWireNumber(doc, d.id, '2')!; // K1:14 → H1:X1 is another potential
    expect(duplicateWireNumbers(doc)).toEqual(['2']);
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

  it('after typing 1 and 2 on a drawing of W001 … W007, Renumber gives the others 3 … 7 (found while filming)', () => {
    let doc = createBlankDocument('Styrestrøm', 'mm');
    const ins = ['ELEC-PUSHBUTTON', 'ELEC-PUSHBUTTON', 'ELEC-RELAY-COIL', 'ELEC-CONTACT-NO', 'ELEC-CONTACT-NO', 'ELEC-LAMP-PILOT', 'ELEC-FUSE', 'ELEC-FUSE']
      .map((id, i) => addInsert(doc, id, i * 60, 0));
    for (let i = 0; i < 7; i++) doc = connectBlockPinsWithWire(doc, { insertId: ins[i].id, pinId: doc.blocks[ins[i].blockName].connectionPins![1].id }, { insertId: ins[i + 1].id, pinId: doc.blocks[ins[i + 1].blockName].connectionPins![0].id }).doc;
    doc = setWireNumber(doc, doc.wireNets![0].id, '1')!;
    doc = setWireNumber(doc, doc.wireNets![1].id, '2')!;
    const res = autoNumberWireNets(doc);
    expect(res.doc.wireNets!.map((n) => n.wireNumber)).toEqual(['1', '2', '3', '4', '5', '6', '7']);
    expect([res.first, res.last, res.kept]).toEqual(['3', '7', 2]);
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

const byDwg = async (doc: CadDocument) => (await parseDwg(serializeDrawingDwg(doc).bytes, 'Skema.dwg')).doc;
const inserts = (doc: CadDocument) => doc.entities.filter((e): e is InsertEntity => e.type === 'insert');
const shownTexts = (doc: CadDocument, ins: InsertEntity) =>
  resolveInsertEntities(ins, doc).filter((e): e is TextEntity => e.type === 'text').map((t) => t.text);

describe('3) terminal numbers of a contact and the relay designation', () => {
  /** K1 coil, K1 holding contact 13-14 changed to 23-24, lamp H1 on 24. */
  function relay() {
    let doc = createBlankDocument('Styrestrøm', 'mm');
    doc = stamp(doc, 'ELEC-RELAY-COIL', 0, 0);
    doc = stamp(doc, 'ELEC-CONTACT-NO', 0, -60);
    doc = stamp(doc, 'ELEC-LAMP-PILOT', 100, -60);
    const [, k, h] = inserts(doc);
    const blk = doc.blocks[k.blockName];
    // the user path: Properties › Block Attributes shows the two terminal fields with 13 and 14
    const rows = getInsertAttributeRows(k, doc);
    expect(rows.map((r) => [r.name, r.value])).toEqual([['TAG', 'K1'], ['TERMINAL1', '13'], ['TERMINAL2', '14']]);
    const changed = applyInsertAttributeValues(k, blk, { TAG: 'K1', TERMINAL1: '23', TERMINAL2: '24' });
    doc = { ...doc, entities: doc.entities.map((e) => (e.id === k.id ? changed : e)) };
    doc = connectBlockPinsWithWire(doc, { insertId: k.id, pinId: '14' }, { insertId: h.id, pinId: 'X1' }).doc;
    return { doc, k: changed, h };
  }

  it('23-24 is shown on the drawing at the contact and named so in the wire list, CSV and PDF', () => {
    const { doc, k } = relay();
    expect(shownTexts(doc, k)).toEqual(['K1', '23', '24']);
    const rep = generateElectricalCrossRefReport(doc);
    expect(rep.wires[0]).toMatchObject({ fromComponent: 'K1', fromPin: '24', toComponent: 'H1', toPin: 'X1' });
    expect(rep.csv.split('\r\n')[1]).toMatch(/^W001,K1,24,H1,X1,/);
    const pdf = new TextDecoder('latin1').decode(exportDocumentToPdf(doc, doc.layouts[0]));
    for (const t of ['(23) Tj', '(24) Tj', '(W001) Tj']) expect(pdf).toContain(t);
    expect(pdf).not.toContain('(13) Tj');
  });

  it('23-24 and the wire on 24 survive .f2d, DXF and DWG', async () => {
    const { doc } = relay();
    const rows = (d: CadDocument) => generateElectricalCrossRefReport(d).wires.map((w) => [w.wireNumber, w.fromComponent, w.fromPin, w.toComponent, w.toPin]);
    for (const back of [deserializeProject(serializeProject(doc)), parseDxf(writeDxf(doc)), await byDwg(doc)]) {
      expect(rows(back)).toEqual([['W001', 'K1', '24', 'H1', 'X1']]);
      const contact = inserts(back).find((i) => i.blockName.startsWith('ELEC-CONTACT-NO'))!;
      expect(shownTexts(back, contact)).toEqual(['K1', '23', '24']);
    }
  });

  it('a contact placed after a coil gets the coil\'s K1; two coils named K1 are still a duplicate; Fix keeps the contact', () => {
    let doc = createBlankDocument('Styrestrøm', 'mm');
    doc = stamp(doc, 'ELEC-CONTACT-NO', 0, 60); // no coil yet: next free K
    doc = stamp(doc, 'ELEC-RELAY-COIL', 0, 0);
    doc = stamp(doc, 'ELEC-CONTACT-NO', 0, -60);
    expect(inserts(doc).map((i) => i.attributes?.TAG)).toEqual(['K1', 'K2', 'K2']);
    // the user gives the coil K1 as well: the contacts may share it, a second coil may not
    const [c0, coil] = inserts(doc);
    doc = { ...doc, entities: doc.entities.map((e) => (e.id === coil.id ? { ...coil, attributes: { ...coil.attributes, TAG: 'K1' } } : e)) };
    expect(findDuplicateDesignators(doc)).toEqual([]);
    doc = stamp(doc, 'ELEC-RELAY-COIL', 100, 0);
    const third = inserts(doc).at(-1)!;
    doc = { ...doc, entities: doc.entities.map((e) => (e.id === third.id ? { ...third, attributes: { ...third.attributes, TAG: 'K1' } } : e)) };
    expect(findDuplicateDesignators(doc)).toEqual(['K1']);
    const fixed = fixComponentDesignators(doc).doc;
    expect(inserts(fixed).map((i) => i.attributes?.TAG)).toEqual(['K1', 'K1', 'K2', 'K2']);
    expect(inserts(fixed)[0].id).toBe(c0.id);
  });

  it('old drawings keep their contact as it was: no new fields, the pin id in the wire list', () => {
    let doc = createBlankDocument('Gammel', 'mm');
    const old = { ...sym('ELEC-CONTACT-NO').block, attDefs: [{ tag: 'TAG', prompt: 'Designation', defaultValue: 'K?', position: { x: 0, y: 10.5 }, height: 3.5 }], connectionPins: sym('ELEC-CONTACT-NO').block.connectionPins!.map(({ labelTag: _t, ...p }) => p) };
    doc.blocks[old.name] = old;
    const k = { ...makeBaseProps(doc), id: createId(), type: 'insert' as const, blockName: old.name, position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, attributes: { TAG: 'K1' } };
    const h = addInsert(doc, 'ELEC-LAMP-PILOT', 100, 0);
    doc.entities.push(k);
    doc = connectBlockPinsWithWire(doc, { insertId: k.id, pinId: '14' }, { insertId: h.id, pinId: 'X1' }).doc;
    expect(shownTexts(doc, k)).toEqual(['K1']);
    expect(generateElectricalCrossRefReport(doc).wires[0].fromPin).toBe('14');
  });
});

describe('4) A1 and A2 follow the coil\'s terminals when it is turned or mirrored', () => {
  /** K1 coil with a wire from S1:2 to A1 and from A2 to H1:X1, then turned/mirrored with the ROTATE/MIRROR maths. */
  function turned(change: (ins: InsertEntity) => InsertEntity) {
    let doc = createBlankDocument('Styrestrøm', 'mm');
    doc = stamp(doc, 'ELEC-PUSHBUTTON', -80, 0);
    doc = stamp(doc, 'ELEC-RELAY-COIL', 0, 0);
    doc = stamp(doc, 'ELEC-LAMP-PILOT', 80, 0);
    const [s, k, h] = inserts(doc);
    doc = connectBlockPinsWithWire(doc, { insertId: s.id, pinId: '2' }, { insertId: k.id, pinId: 'A1' }).doc;
    doc = connectBlockPinsWithWire(doc, { insertId: k.id, pinId: 'A2' }, { insertId: h.id, pinId: 'X1' }).doc;
    const moved = change(k);
    doc = rerouteConnectedWires({ ...doc, entities: doc.entities.map((e) => (e.id === k.id ? moved : e)) }, new Set([k.id])).doc;
    return { doc, coil: moved };
  }
  const cases: Array<[string, (i: InsertEntity) => InsertEntity]> = [
    ['as placed', (i) => i],
    ['turned 90°', (i) => rotateEntity(i, i.position, Math.PI / 2)],
    ['turned 180°', (i) => rotateEntity(i, i.position, Math.PI)],
    ['turned 270°', (i) => rotateEntity(i, i.position, (3 * Math.PI) / 2)],
    ['mirrored about a vertical line', (i) => mirrorEntity(i, i.position, { x: i.position.x, y: i.position.y + 10 })],
    ['mirrored about a horizontal line', (i) => mirrorEntity(i, i.position, { x: i.position.x + 10, y: i.position.y })],
    ['turned 90° and mirrored', (i) => mirrorEntity(rotateEntity(i, i.position, Math.PI / 2), i.position, { x: i.position.x, y: i.position.y + 10 })],
  ];
  for (const [name, change] of cases) {
    it(`${name}: the text A1/A2 sits at the pin of that name, and the wire list names the same pin`, () => {
      const { doc, coil } = turned(change);
      const texts = resolveInsertEntities(coil, doc).filter((e): e is TextEntity => e.type === 'text');
      const at: Record<string, { x: number; y: number }> = {};
      for (const pin of ['A1', 'A2']) {
        const p = resolveBlockPinWorldPosition(doc, { insertId: coil.id, pinId: pin })!.point;
        at[pin] = p;
        const t = texts.find((x) => x.text === pin)!;
        expect(t, pin).toBeDefined();
        const other = resolveBlockPinWorldPosition(doc, { insertId: coil.id, pinId: pin === 'A1' ? 'A2' : 'A1' })!.point;
        // nearer its own pin than the other one, and close to it
        expect(Math.hypot(t.position.x - p.x, t.position.y - p.y)).toBeLessThan(Math.hypot(t.position.x - other.x, t.position.y - other.y));
        expect(Math.hypot(t.position.x - p.x, t.position.y - p.y)).toBeLessThan(8);
      }
      const rows = generateElectricalCrossRefReport(doc).wires.map((w) => [w.fromComponent, w.fromPin, w.toComponent, w.toPin]);
      expect(rows).toEqual([['S1', '2', 'K1', 'A1'], ['K1', 'A2', 'H1', 'X1']]);
      // each wire still ends at the pin it names
      for (const [i, pin] of [[0, 'A1'], [1, 'A2']] as const) {
        const net = doc.wireNets![i];
        const wire = doc.entities.find((e) => e.id === net.entityId)!;
        const pts = wire.type === 'polyline' ? wire.vertices : wire.type === 'line' ? [wire.p1, wire.p2] : [];
        expect(pts.some((v) => Math.hypot(v.x - at[pin].x, v.y - at[pin].y) < 1e-6), `${pin} wire end`).toBe(true);
      }
    });
  }

  it('the lamp shows X1/X2 at its pins, and an old coil without the fields still names A1/A2 in the wire list', () => {
    let doc = createBlankDocument('Styrestrøm', 'mm');
    doc = stamp(doc, 'ELEC-LAMP-PILOT', 0, 0);
    expect(shownTexts(doc, inserts(doc)[0])).toEqual(['H1', 'X1', 'X2']);
    const old = { ...sym('ELEC-RELAY-COIL').block, attDefs: [{ tag: 'TAG', prompt: 'Designation', defaultValue: 'K?', position: { x: 0, y: 10.5 }, height: 3.5 }], connectionPins: sym('ELEC-RELAY-COIL').block.connectionPins!.map(({ labelTag: _t, ...p }) => p) };
    doc.blocks[old.name] = old;
    const k = { ...makeBaseProps(doc), id: createId(), type: 'insert' as const, blockName: old.name, position: { x: 0, y: 60 }, scaleX: 1, scaleY: 1, rotation: Math.PI / 2, attributes: { TAG: 'K1' } };
    doc.entities.push(k);
    doc = connectBlockPinsWithWire(doc, { insertId: k.id, pinId: 'A2' }, { insertId: inserts(doc)[0].id, pinId: 'X1' }).doc;
    expect(shownTexts(doc, k)).toEqual(['K1']);
    expect(generateElectricalCrossRefReport(doc).wires[0]).toMatchObject({ fromComponent: 'K1', fromPin: 'A2' });
  });
});

describe('5) WIRECONNECT uses the layer the user chose for wires, else E-WIRE with a message', () => {
  const layerOf = (doc: CadDocument, i: number) => {
    const net = doc.wireNets![i];
    return [doc.entities.find((e) => e.id === net.entityId)?.layer, doc.entities.find((e) => e.id === net.labelEntityId)?.layer];
  };
  function withLayer(base: CadDocument, name: string, patch: Partial<CadDocument['layers'][number]> = {}) {
    const doc = { ...base, layers: [...base.layers, { ...base.layers[0], name, color: '#ff0000', description: undefined, ...patch }], currentLayer: name };
    return doc;
  }
  function wire(doc: CadDocument) {
    const a = addInsert(doc, 'ELEC-FUSE', 0, 0);
    const b = addInsert(doc, 'ELEC-LAMP-PILOT', 100, 0);
    return connectBlockPinsWithWire(doc, { insertId: a.id, pinId: '2' }, { insertId: b.id, pinId: 'X1' }).doc;
  }
  const startLogs = (doc: CadDocument) => startCommand('WIRECONNECT', doc, new Set()).logs?.map(String) ?? [];

  it('a layer the user made current gets the wire and its number; WIRECONNECT says so the first time', () => {
    let doc = withLayer(createBlankDocument('Styrestrøm', 'mm'), 'WIRES');
    expect(startLogs(doc)).toEqual(['WIRECONNECT: Wires go on the current layer WIRES.']);
    doc = wire(doc);
    expect(layerOf(doc, 0)).toEqual(['WIRES', 'WIRES']);
    expect(doc.layers.some((l) => l.name === 'E-WIRE')).toBe(false);
    expect(startLogs(doc)).toEqual([]);
  });

  it.each(['mm', 'in'] as const)('keeps the chosen layer, edited terminals and wire number through project and DXF exchange (%s)', (unit) => {
    const scale = unit === 'in' ? 1 / 25.4 : 1;
    let doc = withLayer(createBlankDocument('Control', unit), 'WIRES');
    const contact = addInsert(doc, 'ELEC-CONTACT-NO', 0, 0, 0, 'K1');
    const coil = addInsert(doc, 'ELEC-RELAY-COIL', 100 * scale, 0, 0, 'K1');
    for (const ins of [contact, coil]) ins.scaleX = ins.scaleY = scale;
    contact.attributes = { TAG: 'K1', TERMINAL1: '23', TERMINAL2: '24' };
    doc = connectBlockPinsWithWire(doc, { insertId: contact.id, pinId: '14' }, { insertId: coil.id, pinId: 'A1' }).doc;
    doc = setWireNumber(doc, doc.wireNets![0].id, '7')!;
    for (const back of [deserializeProject(serializeProject(doc)), parseDxf(writeDxf(doc))]) {
      expect(back.settings.units).toBe(unit);
      expect(layerOf(back, 0)).toEqual(['WIRES', 'WIRES']);
      expect(labelOf(back, 0).height).toBeCloseTo(3.5 * scale, 8);
      expect(labelOf(back, 0).text).toBe('7');
      expect(generateElectricalCrossRefReport(back).wires[0]).toMatchObject({ wireNumber: '7', fromPin: '24', toPin: 'A1' });
      expect(autoNumberWireNets(back).kept).toBe(1);
    }
  });

  it('layer 0, TEXT or a template\'s own current layer (A-WALL) is not a choice for wires: E-WIRE, with a hint once', () => {
    for (const base of [createBlankDocument('Styrestrøm', 'mm'), { ...createBlankDocument('S', 'mm'), currentLayer: 'TEXT' }, createTemplateDocument('floorplan-empty-mm'), createTemplateDocument('workshop-part-mm')]) {
      expect(startLogs(base)).toEqual(['WIRECONNECT: Wires go on layer E-WIRE. To use a layer of your own, make it current first (Layers).']);
      const doc = wire(base);
      expect(layerOf(doc, 0)).toEqual(['E-WIRE', 'E-WIRE']);
      expect(startLogs(doc)).toEqual([]);
    }
  });

  it('a current layer that is off, frozen or locked is not used, and the message says why', () => {
    const cases: Array<[Partial<CadDocument['layers'][number]>, string]> = [
      [{ visible: false }, 'WIRECONNECT: Layer WIRES is off or frozen, so wires go on layer E-WIRE.'],
      [{ frozen: true }, 'WIRECONNECT: Layer WIRES is off or frozen, so wires go on layer E-WIRE.'],
      [{ locked: true }, 'WIRECONNECT: Layer WIRES is locked, so wires go on layer E-WIRE.'],
    ];
    for (const [patch, msg] of cases) {
      const doc = withLayer(createBlankDocument('Styrestrøm', 'mm'), 'WIRES', patch);
      expect(startLogs(doc)).toEqual([msg]);
      expect(layerOf(wire(doc), 0)).toEqual(['E-WIRE', 'E-WIRE']);
    }
  });

  it('E-WIRE made current is used without a message, and old wires stay where they are', () => {
    let doc = wire(createBlankDocument('Styrestrøm', 'mm'));
    doc = withLayer(doc, 'WIRES');
    doc = wire(doc);
    expect([layerOf(doc, 0), layerOf(doc, 1)]).toEqual([['E-WIRE', 'E-WIRE'], ['WIRES', 'WIRES']]);
    doc = { ...doc, currentLayer: 'E-WIRE' };
    expect(startLogs(doc)).toEqual([]);
  });

  it('the message is shown in Danish', async () => {
    await loadAppLanguage('da');
    const doc = withLayer(createBlankDocument('Styrestrøm', 'mm'), 'LEDNINGER', { locked: true });
    const line = startCommand('WIRECONNECT', doc, new Set()).logs![0];
    expect(commandHistoryLine(line, 'da')).toBe('WIRECONNECT: Laget LEDNINGER er låst, så ledningerne lægges på laget E-WIRE.');
  });
});

describe('6) wire numbers follow the symbol text height and sit clear of symbols and other numbers', () => {
  /** The control circuit of the order: stop S0, start S1, coil K1 with holding contact 13-14, lamp H1 over K1 23-24. */
  function controlCircuit() {
    let doc = createBlankDocument('Styrestrøm', 'mm');
    doc = stamp(doc, 'ELEC-PUSHBUTTON', 0, 0); // S1 (stop)
    doc = stamp(doc, 'ELEC-PUSHBUTTON', 60, 0); // S2 (start)
    doc = stamp(doc, 'ELEC-RELAY-COIL', 140, 0); // K1
    doc = stamp(doc, 'ELEC-CONTACT-NO', 60, -40); // K1 holding contact 13-14
    doc = stamp(doc, 'ELEC-CONTACT-NO', 60, -80); // K1 23-24
    doc = stamp(doc, 'ELEC-LAMP-PILOT', 140, -80); // H1
    const [stop, start, coil, hold, aux, lamp] = inserts(doc);
    const auxBlk = doc.blocks[aux.blockName];
    const aux2 = applyInsertAttributeValues(aux, auxBlk, { TAG: 'K1', TERMINAL1: '23', TERMINAL2: '24' });
    doc = { ...doc, entities: doc.entities.map((e) => (e.id === aux.id ? aux2 : e)) };
    const w = (a: InsertEntity, pa: string, b: InsertEntity, pb: string) => {
      doc = connectBlockPinsWithWire(doc, { insertId: a.id, pinId: pa }, { insertId: b.id, pinId: pb }).doc;
    };
    w(stop, '2', start, '1');
    w(start, '2', coil, 'A1');
    w(stop, '2', hold, '13');
    w(hold, '14', coil, 'A1');
    w(stop, '1', aux, '13');
    w(aux, '14', lamp, 'X1');
    w(coil, 'A2', lamp, 'X2');
    return { doc, coil };
  }
  const labels = (doc: CadDocument) => doc.wireNets!.map((n) => doc.entities.find((e) => e.id === n.labelEntityId) as TextEntity);

  it('keeps the numbers on the outside of two adjacent parallel branches', () => {
    let doc = createBlankDocument('Branches', 'mm');
    const fuse = addInsert(doc, 'ELEC-FUSE', 0, 0);
    const button = addInsert(doc, 'ELEC-PUSHBUTTON', 100, 0);
    const lamp = addInsert(doc, 'ELEC-LAMP-PILOT', 100, -80);
    for (const [a, pa, b, pb] of [[fuse, '2', button, '1'], [button, '1', lamp, 'X1'], [fuse, '2', lamp, 'X2']] as const) {
      doc = connectBlockPinsWithWire(doc, { insertId: a.id, pinId: pa }, { insertId: b.id, pinId: pb }).doc;
    }
    // The X2 branch now goes round the lamp, 4 mm beside the X1 branch. Neither number may sit in the
    // gap between the two parallel runs, and each is nearer its own wire than the other.
    const runs = doc.wireNets!.slice(1).map((net, i) => {
      const wire = doc.entities.find(e => e.id === net.entityId);
      if (wire?.type !== 'polyline') throw new Error('Missing branch');
      const vertical = wire.vertices.reduce<{ x: number; y0: number; y1: number; len: number } | null>((best, a, j, points) => {
        const b = points[j + 1];
        const len = b && a.x === b.x ? Math.abs(a.y - b.y) : 0;
        return len > (best?.len ?? 0) ? { x: a.x, y0: Math.min(a.y, b.y), y1: Math.max(a.y, b.y), len } : best;
      }, null)!;
      expect(vertical.len).toBeGreaterThanOrEqual(60);
      return { vertical, pts: wire.vertices, box: entityBBox(labelOf(doc, i + 1), doc) };
    }).sort((a, b) => a.vertical.x - b.vertical.x);
    const gap = { minX: runs[0].vertical.x, maxX: runs[1].vertical.x, minY: Math.max(runs[0].vertical.y0, runs[1].vertical.y0), maxY: Math.min(runs[0].vertical.y1, runs[1].vertical.y1) };
    const toWire = (p: { x: number; y: number }, pts: readonly { x: number; y: number }[]) => Math.min(...pts.slice(1).map((b, i) => distPointToSegment(p, pts[i], b)));
    expect(gap.maxX - gap.minX).toBeCloseTo(4);
    expect(gap.maxY - gap.minY).toBeGreaterThan(60);
    runs.forEach((run, i) => {
      expect(bboxIntersects(run.box, gap)).toBe(false);
      const centre = { x: (run.box.minX + run.box.maxX) / 2, y: (run.box.minY + run.box.maxY) / 2 };
      expect(toWire(centre, run.pts)).toBeLessThan(toWire(centre, runs[1 - i].pts));
    });
  });

  it('a new number is as tall as the symbol\'s designation (3.5), twice that on a symbol scaled ×2', () => {
    const { doc } = controlCircuit();
    expect(labels(doc).map((l) => l.height)).toEqual(Array(7).fill(3.5));
    let big = createBlankDocument('Stor', 'mm');
    const a = addInsert(big, 'ELEC-PUSHBUTTON', 0, 0);
    const b = addInsert(big, 'ELEC-RELAY-COIL', 200, 0);
    big.entities = big.entities.map((e) => (e.type === 'insert' ? { ...e, scaleX: 2, scaleY: 2 } : e));
    big = connectBlockPinsWithWire(big, { insertId: a.id, pinId: '2' }, { insertId: b.id, pinId: 'A1' }).doc;
    expect(labelOf(big, 0).height).toBeCloseTo(7, 9);
  });

  it('in the control circuit no number overlaps a symbol or another number', () => {
    const { doc } = controlCircuit();
    const boxes = labels(doc).map((l) => entityBBox(l, doc));
    const symbols = inserts(doc).map((i) => entityBBox(i, doc));
    for (const [i, box] of boxes.entries()) {
      for (const sb of symbols) expect(bboxIntersects(box, sb), `${labels(doc)[i].text} on a symbol`).toBe(false);
      for (const [j, other] of boxes.entries()) if (j !== i) expect(bboxIntersects(box, other), `${labels(doc)[i].text} on ${labels(doc)[j].text}`).toBe(false);
    }
  });

  it('moving K1 places only the numbers of its own wires again', () => {
    const { doc, coil } = controlCircuit();
    const before = new Map(labels(doc).map((l) => [l.id, l.position]));
    const moved = { ...doc, entities: doc.entities.map((e) => (e.id === coil.id ? { ...coil, position: { x: 160, y: 0 } } : e)) };
    const after = rerouteConnectedWires(moved, new Set([coil.id])).doc;
    const own = new Set(after.wireNets!.filter((n) => n.from.insertId === coil.id || n.to.insertId === coil.id).map((n) => n.labelEntityId));
    for (const l of labels(after)) if (!own.has(l.id)) expect(l.position, l.text).toEqual(before.get(l.id));
  });

  it('an old drawing keeps its big numbers where they are on open and on every later edit', () => {
    const { doc } = controlCircuit();
    // an older drawing: 10 high numbers at the places the old layout gave them
    const old = { ...doc, entities: doc.entities.map((e) => (e.type === 'text' && doc.wireNets!.some((n) => n.labelEntityId === e.id) ? { ...e, height: 10, position: { x: e.position.x + 3, y: e.position.y + 1 } } : e)) };
    const reopened = deserializeProject(serializeProject(old));
    // the app checks the wires after each change without saying which symbols moved
    const checked = rerouteConnectedWires(reopened).doc;
    expect(labels(checked).map((l) => [l.text, l.height, l.position])).toEqual(labels(old).map((l) => [l.text, l.height, l.position]));
  });
});

describe('requirements: copy, mirror, MOVE, save and open carry the numbers; every output shows the same', () => {
  /** The control circuit with the wire numbers 1 to 7 typed in the wire list and K1 23-24 to the lamp. */
  function numbered() {
    let doc = createBlankDocument('Styrestrøm', 'mm');
    doc = stamp(doc, 'ELEC-PUSHBUTTON', 0, 0);
    doc = stamp(doc, 'ELEC-PUSHBUTTON', 60, 0);
    doc = stamp(doc, 'ELEC-RELAY-COIL', 140, 0);
    doc = stamp(doc, 'ELEC-CONTACT-NO', 60, -40);
    doc = stamp(doc, 'ELEC-CONTACT-NO', 60, -80);
    doc = stamp(doc, 'ELEC-LAMP-PILOT', 140, -80);
    const [stop, start, coil, hold, aux, lamp] = inserts(doc);
    const aux2 = applyInsertAttributeValues(aux, doc.blocks[aux.blockName], { TAG: 'K1', TERMINAL1: '23', TERMINAL2: '24' });
    doc = { ...doc, entities: doc.entities.map((e) => (e.id === aux.id ? aux2 : e)) };
    const pairs: Array<[InsertEntity, string, InsertEntity, string]> = [
      [stop, '2', start, '1'], [start, '2', coil, 'A1'], [stop, '2', hold, '13'], [hold, '14', coil, 'A1'],
      [stop, '1', aux, '13'], [aux, '14', lamp, 'X1'], [coil, 'A2', lamp, 'X2'],
    ];
    for (const [a, pa, b, pb] of pairs) doc = connectBlockPinsWithWire(doc, { insertId: a.id, pinId: pa }, { insertId: b.id, pinId: pb }).doc;
    for (const [i, net] of doc.wireNets!.entries()) doc = setWireNumber(doc, net.id, String(i + 1))!;
    return { doc, coil };
  }
  const listed = (doc: CadDocument) => generateElectricalCrossRefReport(doc).wires.map((w) => `${w.wireNumber} ${w.fromComponent}:${w.fromPin}-${w.toComponent}:${w.toPin}`);
  const shown = (doc: CadDocument) => doc.wireNets!.map((n) => (doc.entities.find((e) => e.id === n.labelEntityId) as TextEntity | undefined)?.text);
  const EXPECTED = ['1 S1:2-S2:1', '2 S2:2-K1:A1', '3 S1:2-K1:13', '4 K1:14-K1:A1', '5 S1:1-K1:23', '6 K1:24-H1:X1', '7 K1:A2-H1:X2'];

  it('the wire list, CSV, the drawing and the PDF show 1 to 7', () => {
    const { doc } = numbered();
    expect(listed(doc)).toEqual(EXPECTED);
    expect(shown(doc)).toEqual(['1', '2', '3', '4', '5', '6', '7']);
    const csv = generateElectricalCrossRefReport(doc).csv.split('\r\n').slice(1).map((r) => r.split(',').slice(0, 5).join(','));
    expect(csv).toEqual(['1,S1,2,S2,1', '2,S2,2,K1,A1', '3,S1,2,K1,13', '4,K1,14,K1,A1', '5,S1,1,K1,23', '6,K1,24,H1,X1', '7,K1,A2,H1,X2']);
    const pdf = new TextDecoder('latin1').decode(exportDocumentToPdf(doc, doc.layouts[0]));
    for (const n of ['1', '2', '3', '4', '5', '6', '7', '23', '24', 'A1', 'A2']) expect(pdf, n).toContain(`(${n}) Tj`);
  });

  it('.f2d, DXF and DWG open with the same numbers, and the numbers stay the user\'s own', async () => {
    const { doc } = numbered();
    for (const back of [deserializeProject(serializeProject(doc)), parseDxf(writeDxf(doc)), await byDwg(doc)]) {
      expect(listed(back)).toEqual(EXPECTED);
      expect(shown(back)).toEqual(['1', '2', '3', '4', '5', '6', '7']);
      expect(back.wireNets!.every((n) => n.numberSetByUser)).toBe(true);
      // Renumber after opening still keeps them
      expect(autoNumberWireNets(back).kept).toBe(7);
    }
  });

  it('MOVE of K1 keeps the numbers; a copy and a mirrored copy of the whole circuit carry them along', () => {
    const { doc, coil } = numbered();
    const moved = rerouteConnectedWires({ ...doc, entities: doc.entities.map((e) => (e.id === coil.id ? { ...coil, position: { x: 150, y: 10 } } : e)) }, new Set([coil.id])).doc;
    expect(listed(moved)).toEqual(EXPECTED);
    expect(shown(moved)).toEqual(['1', '2', '3', '4', '5', '6', '7']);
    const all = doc.entities;
    for (const op of [
      { action: 'move' as const, ids: new Set(all.map((e) => e.id)), dx: 0, dy: -200 },
      { action: 'mirror' as const, p1: { x: 250, y: 0 }, p2: { x: 250, y: 10 } },
    ]) {
      const copied = prepareSelectionCopy(doc, all, op).apply(doc);
      expect(copied.wireNets).toHaveLength(14);
      const copyNets = copied.wireNets!.slice(7);
      expect(copyNets.map((n) => n.wireNumber)).toEqual(['1', '2', '3', '4', '5', '6', '7']);
      expect(copyNets.map((n) => (copied.entities.find((e) => e.id === n.labelEntityId) as TextEntity).text)).toEqual(['1', '2', '3', '4', '5', '6', '7']);
      // the copy's contact still names 23 and 24, and the wire list warns about the same numbers twice
      // COPY assigns fresh component tags to the set; MIRROR keeps the original tags.
      const copyRows = op.action === 'mirror' ? EXPECTED : ['1 S3:2-S4:1', '2 S4:2-K2:A1', '3 S3:2-K2:13', '4 K2:14-K2:A1', '5 S3:1-K2:23', '6 K2:24-H2:X1', '7 K2:A2-H2:X2'];
      expect([...listed(copied)].sort()).toEqual([...EXPECTED, ...copyRows].sort());
      expect(duplicateWireNumbers(copied)).toHaveLength(7);
    }
  });
});
