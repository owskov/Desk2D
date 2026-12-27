import { describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  createId,
  getAllBuiltInSymbols,
  loadAppLanguage,
  makeBaseProps,
  resolveBlockAttributeTexts,
  type CadDocument,
  type InsertEntity,
  type PolylineEntity,
  type TextEntity,
} from '@core/index';
import { releasedWireConnections, wireConnectionsLostOnSave } from '@core/wireNetExchange';
import { connectBlockPinsWithWire, generateElectricalCrossRefReport, rerouteConnectedWires, resolveBlockPinWorldPosition } from '@niche/index';
import { inspectDxfExport, parseDxf, writeDxf } from '@dxf/index';
import { parseDwg } from '@dwg/reader';
import { serializeDrawingDwg } from './drawingDwg';
import { dwgLossQuestion, saveDetail } from './saveNotice';
import { createPlaceBlockCommandState, handleCommandInput, handleCommandPoint, startCommand } from '../../engine/commandRunner';

import { deserializeProject, serializeProject } from './projectIO';
import { exportDocumentToPdf } from './pdfExporter';
import { importPdfToCadDocument } from './pdfImporter';

/**
 * Wire and pipe connections (FR-044) through DXF and DWG (ledning-dwg-forbindelse-01). Before the fix a connected
 * wire stayed behind when its symbol moved after reopening a DXF or DWG, and the wire list was empty.
 */

function addInsert(doc: CadDocument, symbolId: string, x: number, y: number, rotation = 0): InsertEntity {
  const s = getAllBuiltInSymbols().find((sym) => sym.id === symbolId);
  if (!s) throw new Error(`missing symbol ${symbolId}`);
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
  };
  doc.entities.push(ins);
  return ins;
}

/** Power (fuse → lamp), control (push button → relay coil, contact → lamp) and a pipe (pump → valve) on one sheet. */
function schematic(): CadDocument {
  let doc = createBlankDocument('Skema', 'mm');
  const fuse = addInsert(doc, 'ELEC-FUSE', 0, 0);
  const lamp = addInsert(doc, 'ELEC-LAMP-PILOT', 120, 0);
  const button = addInsert(doc, 'ELEC-PUSHBUTTON', 0, -80);
  const coil = addInsert(doc, 'ELEC-RELAY-COIL', 120, -80, Math.PI / 2);
  const contact = addInsert(doc, 'ELEC-CONTACT-NO', 0, -140);
  const pump = addInsert(doc, 'PLUMB-PUMP', 0, -220);
  const valve = addInsert(doc, 'PLUMB-VALVE-GATE', 160, -220);
  const wire = (a: InsertEntity, pa: string, b: InsertEntity, pb: string, signalName?: string) => {
    doc = connectBlockPinsWithWire(doc, { insertId: a.id, pinId: pa }, { insertId: b.id, pinId: pb }, { signalName }).doc;
  };
  wire(fuse, '2', lamp, 'X1', 'L1');
  wire(button, '2', coil, 'A1', '24 V DC styrestrøm');
  wire(contact, '14', lamp, 'X2');
  wire(pump, 'out', valve, 'in', 'Tur fremløb – æøå');
  return doc;
}

const blockOf = (doc: CadDocument, id: string) => (doc.entities.find((e) => e.id === id) as InsertEntity | undefined)?.blockName;

/** The connections as the user sees them: number, symbol and pin at each end, signal. */
const connections = (doc: CadDocument) => (doc.wireNets ?? []).map((n) => [
  n.wireNumber, `${blockOf(doc, n.from.insertId!)}:${n.from.pinId}`, `${blockOf(doc, n.to.insertId)}:${n.to.pinId}`, n.signalName ?? '',
]);

const byDxf = async (doc: CadDocument) => parseDxf(writeDxf(doc), 'Skema.dxf');
const byDwg = async (doc: CadDocument) => {
  const saved = serializeDrawingDwg(doc);
  return (await parseDwg(saved.bytes, 'Skema.dwg')).doc;
};

const pinPoint = (doc: CadDocument, insertId: string, pinId: string) => resolveBlockPinWorldPosition(doc, { insertId, pinId })!.point;

describe.each([
  ['DXF', byDxf],
  ['DWG', byDwg],
] as const)('wire connections in %s', (_format, reopen) => {
  it('keeps every power, control and pipe connection and the wire list through two saves and opens', async () => {
    const doc = schematic();
    const expected = connections(doc);
    expect(expected).toHaveLength(4);
    const once = await reopen(doc);
    expect(connections(once)).toEqual(expected);
    const twice = await reopen(once);
    expect(connections(twice)).toEqual(expected);
    expect(releasedWireConnections(twice)).toBe(0);
    // The wire list shows the same rows as in the original drawing.
    const rows = (d: CadDocument) => generateElectricalCrossRefReport(d).wires.map((w) => [w.wireNumber, w.fromPin, w.toPin, w.signal]);
    expect(rows(twice)).toEqual(rows(doc));
    // Every wire number on the drawing is linked to its wire again.
    for (const net of twice.wireNets!) {
      const label = twice.entities.find((e) => e.id === net.labelEntityId) as TextEntity | undefined;
      expect(label?.text).toBe(net.wireNumber);
    }
  });

  it('lets a wire follow its symbol after reopening, so no gap opens in the pipe', async () => {
    const back = await reopen(await reopen(schematic()));
    const pipe = back.wireNets!.find((n) => n.signalName?.startsWith('Tur'))!;
    const pump = back.entities.find((e) => e.id === pipe.from.insertId) as InsertEntity;
    const moved: CadDocument = {
      ...back,
      entities: back.entities.map((e) => (e.id === pump.id ? { ...pump, position: { x: pump.position.x - 40, y: pump.position.y + 25 } } : e)),
    };
    const after = rerouteConnectedWires(moved, new Set([pump.id])).doc;
    const wire = after.entities.find((e) => e.id === pipe.entityId) as PolylineEntity;
    const start = pinPoint(after, pipe.from.insertId!, pipe.from.pinId!);
    const end = pinPoint(after, pipe.to.insertId, pipe.to.pinId);
    expect(wire.vertices[0].x).toBeCloseTo(start.x, 6);
    expect(wire.vertices[0].y).toBeCloseTo(start.y, 6);
    expect(wire.vertices.at(-1)!.x).toBeCloseTo(end.x, 6);
    expect(wire.vertices.at(-1)!.y).toBeCloseTo(end.y, 6);
  });

  it('releases a connection whose symbol was moved without its wire, and keeps the wire exactly where it was', async () => {
    const doc = schematic();
    const pipe = doc.wireNets!.find((n) => n.signalName?.startsWith('Tur'))!;
    // What another program does: the pump moves, the wire stays (the file still carries the connection data).
    const stale: CadDocument = {
      ...doc,
      entities: doc.entities.map((e) => (e.id === pipe.from.insertId && e.type === 'insert' ? { ...e, position: { x: e.position.x, y: e.position.y + 30 } } : e)),
    };
    const wireBefore = (stale.entities.find((e) => e.id === pipe.entityId) as PolylineEntity).vertices;
    const back = await reopen(stale);
    expect(releasedWireConnections(back)).toBe(1);
    expect(connections(back)).toEqual(connections(doc).filter(([n]) => n !== pipe.wireNumber));
    // The released pipe is still drawn exactly as in the file, and moving the pump never drags it anywhere.
    const line = back.entities.find((e) => e.type === 'polyline' && e.vertices.length === wireBefore.length &&
      e.vertices.every((v, i) => Math.abs(v.x - wireBefore[i].x) < 1e-6 && Math.abs(v.y - wireBefore[i].y) < 1e-6)) as PolylineEntity;
    expect(line).toBeDefined();
    const pump = back.entities.find((e) => e.type === 'insert' && e.blockName === 'PLUMB-PUMP') as InsertEntity;
    const moved = { ...back, entities: back.entities.map((e) => (e.id === pump.id ? { ...pump, position: { x: 500, y: 500 } } : e)) };
    const after = rerouteConnectedWires(moved, new Set([pump.id])).doc;
    expect((after.entities.find((e) => e.id === line.id) as PolylineEntity).vertices).toEqual(line.vertices);
  });

  it('restores one connection when the wire was copied, and keeps a reversed wire connected', async () => {
    const doc = schematic();
    const net = doc.wireNets![0];
    const wire = doc.entities.find((e) => e.id === net.entityId) as PolylineEntity;
    // An exact copy on top (COPY with zero offset) and the original reversed, as other programs may leave them.
    const copy: PolylineEntity = { ...wire, id: createId() };
    const reversed: PolylineEntity = { ...wire, vertices: [...wire.vertices].reverse() };
    const edited: CadDocument = {
      ...doc,
      entities: [...doc.entities.map((e) => (e.id === wire.id ? reversed : e)), copy],
      // Both lines carry the same connection data in the file.
      wireNets: [...doc.wireNets!, { ...net, entityId: copy.id, labelEntityId: undefined }],
    };
    const back = await reopen(edited);
    expect(connections(back)).toEqual(connections(doc));
    expect(releasedWireConnections(back)).toBe(1);
  });
});

/** A DXF as text pairs, so a test can change it the way another program would. */
function dxfPairs(text: string) {
  const lines = text.split(/\r?\n/);
  const pairs: { code: number; value: string }[] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) pairs.push({ code: Number(lines[i].trim()), value: lines[i + 1] });
  return pairs;
}
const dxfText = (pairs: readonly { code: number; value: string }[]) => pairs.map((p) => `${p.code}\n${p.value}`).join('\n') + '\n';

/** The records (from `0 <type>` to the next `0`) for which `pick` is true, edited in place by `edit`. */
function editRecords(pairs: { code: number; value: string }[], pick: (rec: { code: number; value: string }[]) => boolean,
  edit: (rec: { code: number; value: string }[]) => void) {
  let n = 0;
  for (let i = 0; i < pairs.length; i++) {
    if (pairs[i].code !== 0) continue;
    let j = i + 1;
    while (j < pairs.length && pairs[j].code !== 0) j++;
    const rec = pairs.slice(i, j);
    if (pick(rec)) {
      edit(rec);
      n++;
    }
  }
  return n;
}
const shiftXY = (rec: { code: number; value: string }[], codeX: number, dx: number, dy: number) => {
  for (const p of rec) {
    if (p.code === codeX) p.value = String(Number(p.value) + dx);
    else if (p.code === codeX + 10) p.value = String(Number(p.value) + dy);
  }
};

describe('wire connections in a DXF changed by another program', () => {
  it('releases a wire that was redrawn, and keeps a run moved together with both its symbols', async () => {
    const doc = schematic();
    const [power, , , pipe] = doc.wireNets!;
    const pairs = dxfPairs(writeDxf(doc));
    const carries = (rec: { code: number; value: string }[], id: string) => rec.some((p) => p.code === 1000 && p.value.includes(id));
    // The power wire gets a detour: its second vertex moves by 20 mm (the ends stay on the pins).
    expect(editRecords(pairs, (rec) => rec[0].value === 'LWPOLYLINE' && carries(rec, `"id":"${power.id}"`), (rec) => {
      const ys = rec.filter((p) => p.code === 20);
      ys[1].value = String(Number(ys[1].value) + 20);
    })).toBe(1);
    // The whole pipe run (pump, valve, pipe and its number) is moved as one selection.
    const [dx, dy] = [300, 40];
    expect(editRecords(pairs, (rec) => rec[0].value === 'INSERT' && rec.some((p) => p.code === 2 && /^PLUMB-/.test(p.value)),
      (rec) => shiftXY(rec, 10, dx, dy))).toBe(2);
    expect(editRecords(pairs, (rec) => rec[0].value === 'LWPOLYLINE' && carries(rec, `"id":"${pipe.id}"`), (rec) => shiftXY(rec, 10, dx, dy))).toBe(1);
    expect(editRecords(pairs, (rec) => rec[0].value === 'TEXT' && carries(rec, pipe.id), (rec) => shiftXY(rec, 10, dx, dy))).toBe(1);
    const back = parseDxf(dxfText(pairs), 'Skema.dxf');
    expect(releasedWireConnections(back)).toBe(1);
    expect(connections(back)).toEqual(connections(doc).filter(([n]) => n !== power.wireNumber));
    // The detour is kept exactly as drawn in the other program.
    const detour = back.entities.find((e) => e.type === 'polyline' && !back.wireNets!.some((n) => n.entityId === e.id) &&
      e.layer === 'E-WIRE') as PolylineEntity;
    const original = doc.entities.find((e) => e.id === power.entityId) as PolylineEntity;
    expect(detour.vertices[1].y).toBeCloseTo(original.vertices[1].y + 20, 6);
  });

  it('releases a connection whose symbol was moved in the file', async () => {
    const doc = schematic();
    const pairs = dxfPairs(writeDxf(doc));
    expect(editRecords(pairs, (rec) => rec[0].value === 'INSERT' && rec.some((p) => p.code === 2 && p.value === 'PLUMB-PUMP'),
      (rec) => shiftXY(rec, 10, 0, 25))).toBe(1);
    const back = parseDxf(dxfText(pairs), 'Skema.dxf');
    expect(releasedWireConnections(back)).toBe(1);
    expect(back.wireNets!.map((n) => n.signalName ?? '')).not.toContain('Tur fremløb – æøå');
  });
});

describe('wire connections that a DXF or DWG save cannot keep', () => {
  const staleSchematic = () => {
    const doc = schematic();
    const pipe = doc.wireNets!.find((n) => n.signalName?.startsWith('Tur'))!;
    return {
      ...doc,
      entities: doc.entities.map((e) => (e.id === pipe.from.insertId && e.type === 'insert' ? { ...e, position: { x: 0, y: 0 } } : e)),
    } as CadDocument;
  };

  it('ask before a DWG save, with the count and .f2d as the safe choice', async () => {
    await loadAppLanguage('de');
    expect(serializeDrawingDwg(schematic()).notices.filter((n) => /wire/i.test(n))).toEqual([]);
    const { notices } = serializeDrawingDwg(staleSchematic());
    expect(notices).toContain('Wire connections not kept (1)');
    const q = dwgLossQuestion(notices, 'da')!;
    expect(q.message).toContain('1 ledningsforbindelse kan ikke gemmes i DWG-filen');
    expect(q.alsoF2d).toContain('.f2d');
    expect(saveDetail('Wire connections not kept (2)', 'de')).toBe('2 Leitungsverbindungen nicht gespeichert (die Leitungen bleiben als Linien erhalten)');
  });

  it('stop a plain DXF save and name the count, as an array does', () => {
    expect(inspectDxfExport(schematic(), 'en').arrayNotice).toBeUndefined();
    const { arrayNotice, notes } = inspectDxfExport(staleSchematic(), 'da');
    expect(arrayNotice).toBe('DXF kan ikke gemme 1 ledningsforbindelse. Når filen åbnes igen, følger ledningen ikke længere sit symbol. Gem som .f2d for at beholde den.');
    expect(notes).toHaveLength(1);
  });

  it('are predicted exactly: a flipped symbol keeps its wire in DWG, and DXF says before the save that it cannot', async () => {
    let doc = schematic();
    const pipe = doc.wireNets!.find((n) => n.signalName?.startsWith('Tur'))!;
    doc = {
      ...doc,
      entities: doc.entities.map((e) => (e.id === pipe.to.insertId && e.type === 'insert' ? { ...e, dynamicValues: { flipX: true } } : e)),
    };
    doc = rerouteConnectedWires(doc, new Set([pipe.to.insertId])).doc;
    expect(serializeDrawingDwg(doc).notices.filter((n) => /wire/i.test(n))).toEqual([]);
    expect(connections(await byDwg(doc))).toEqual(connections(doc));
    // DXF writes a flipped copy as loose geometry, so the valve and its pins are gone after reopening.
    expect(inspectDxfExport(doc, 'en').arrayNotice).toContain('DXF cannot keep 1 wire connection.');
    const back = await byDxf(doc);
    expect(connections(back)).toHaveLength(3);
    expect(releasedWireConnections(back)).toBe(1);
  });

  it('are counted before the save, and none are when every wire ends on its pins', () => {
    const doc = schematic();
    expect(wireConnectionsLostOnSave(doc)).toBe(0);
    const pipe = doc.wireNets!.find((n) => n.signalName?.startsWith('Tur'))!;
    const stale: CadDocument = {
      ...doc,
      entities: doc.entities.map((e) => (e.id === pipe.from.insertId && e.type === 'insert' ? { ...e, position: { x: 0, y: 0 } } : e)),
    };
    expect(wireConnectionsLostOnSave(stale)).toBe(1);
  });
});

describe('after a connection was released (User Test R1)', () => {
  it('Renumber never gives a second wire the number a released wire still shows', async () => {
    const doc = schematic();
    const first = doc.wireNets![0];
    // Another program moved the lamp: W001 (fuse → lamp) is released, its line and "W001" text stay on the drawing.
    const stale: CadDocument = {
      ...doc,
      entities: doc.entities.map((e) => (e.id === first.to.insertId && e.type === 'insert' ? { ...e, position: { x: e.position.x, y: e.position.y + 30 } } : e)),
    };
    const back = await parseDxf(writeDxf(stale), 'Skema.dxf');
    expect(releasedWireConnections(back)).toBeGreaterThan(0);
    const run = startCommand('AUTOWIRENUM', back, new Set());
    const after = run.docPatch!(back);
    const shown = after.entities.filter((e): e is TextEntity => e.type === 'text' && /^W\d{3}$/.test(e.text)).map((e) => e.text);
    expect(new Set(shown).size).toBe(shown.length);
    expect(run.logs!.join('\n')).toMatch(/Skipped W001/);
  });

  it('Mirror with "erase source" keeps the wire on the mirrored valve instead of deleting it', () => {
    const doc = schematic();
    const pipe = doc.wireNets!.find((n) => n.signalName?.startsWith('Tur'))!;
    const valve = doc.entities.find((e) => e.id === pipe.to.insertId) as InsertEntity;
    let state = startCommand('MIRROR', doc, new Set([valve.id])).nextState!;
    state = handleCommandPoint(state, { x: valve.position.x, y: valve.position.y - 50 }, doc, 2).nextState!;
    state = handleCommandPoint(state, { x: valve.position.x, y: valve.position.y + 50 }, doc, 2).nextState!;
    const res = handleCommandInput(state, 'Y', doc, null, 2);
    const after = res.docPatch!(doc);
    expect(after.wireNets).toHaveLength(4);
    expect(generateElectricalCrossRefReport(after).wires).toHaveLength(4);
    const kept = after.wireNets!.find((n) => n.id === pipe.id)!;
    const wire = after.entities.find((e) => e.id === kept.entityId) as PolylineEntity;
    const end = pinPoint(after, kept.to.insertId, kept.to.pinId);
    expect(wire.vertices.at(-1)!.x).toBeCloseTo(end.x, 6);
    expect(wire.vertices.at(-1)!.y).toBeCloseTo(end.y, 6);
  });
});

describe('User Test R2', () => {
  it('a wire number edited on the drawing is the wire list name at once, as after reopening', async () => {
    const doc = schematic();
    const pipe = doc.wireNets!.find((n) => n.signalName?.startsWith('Tur'))!;
    const edited: CadDocument = {
      ...doc,
      entities: doc.entities.map((e) => (e.id === pipe.labelEntityId && e.type === 'text' ? { ...e, text: 'Tur fremløb æøå' } : e)),
    };
    const now = rerouteConnectedWires(edited).doc;
    const names = (d: CadDocument) => generateElectricalCrossRefReport(d).wires.map((w) => w.wireNumber).sort();
    expect(names(now)).toContain('Tur fremløb æøå');
    for (const reopen of [byDxf, byDwg]) expect(names(await reopen(now))).toEqual(names(now));
  });

  it('says before saving that the Annotative setting of a symbol is not kept in DWG and DXF', async () => {
    await loadAppLanguage('da');
    const doc = schematic();
    const lamp = doc.entities.find((e) => e.type === 'insert' && e.blockName === 'ELEC-LAMP-PILOT')!;
    lamp.annotative = true;
    const { notices } = serializeDrawingDwg(doc);
    expect(notices).toContain('Annotative setting not kept (1)');
    expect(dwgLossQuestion(notices, 'da')!.message).toContain('Indstillingen Annotativ for 1 objekt gemmes ikke i DWG-filen');
    expect(saveDetail('Annotative setting not kept (1)', 'da')).toBe('Indstillingen Annotativ er ikke gemt for 1 objekt (størrelsen er uændret)');
    expect(inspectDxfExport(doc, 'da').arrayNotice).toContain('DXF kan ikke gemme indstillingen Annotativ for 1 objekt');
    expect(inspectDxfExport(schematic(), 'da').arrayNotice).toBeUndefined();
  });
});

const panelSymbols = ['PUSHBUTTON-NC', 'CONTACT-NC', 'RCD', 'RCBO', 'MAIN-SWITCH', 'CONTACTOR',
  'THERMAL-RELAY', 'BREAKER-3P', 'SMOKE-ALARM', 'RELAY-COIL'];
const panelTags = ['S1', 'K1', 'Q1', 'Q2', 'Q3', 'K2', 'F1', 'Q4', 'B1', 'K1'];

function controlPanel() {
  let doc = createBlankDocument('Panel', 'mm');
  const components = panelSymbols.map((id, i) => {
    if (i === 0) {
      const block = getAllBuiltInSymbols().find(s => s.id === 'ELEC-' + id)!.block;
      const state = createPlaceBlockCommandState(block.name, 1, 1, 180, block);
      doc = handleCommandPoint({ ...state, fromSymbolLibrary: true }, { x: 0, y: 0 }, doc, 2).docPatch!(doc);
      return doc.entities[0] as InsertEntity;
    }
    const insert = addInsert(doc, 'ELEC-' + id, (i % 5) * 70, -Math.floor(i / 5) * 90, i === 3 ? Math.PI / 2 : 0);
    insert.attributes = { TAG: panelTags[i] };
    return insert;
  });
  const ref = (i: number, pinId: string) => ({ insertId: components[i].id, pinId });
  doc = connectBlockPinsWithWire(doc, ref(0, '12'), ref(1, '21')).doc;
  return doc;
}

describe('electrical panel exchange', () => {
  it.each([
    ['F2D', async (doc: CadDocument) => deserializeProject(serializeProject(doc))],
    ['DXF', byDxf],
    ['DWG', byDwg],
  ] as const)('retains the device geometry, references, rotation, pins and wire through %s', async (_, reopen) => {
    const original = controlPanel();
    const back = await reopen(await reopen(original));
    expect(connections(back)).toEqual(connections(original));
    expect(back.entities.find(e => e.id === back.wireNets![0].labelEntityId)).toMatchObject({ text: 'W001', height: 2.5 });
    for (const [i, id] of panelSymbols.entries()) {
      const name = 'ELEC-' + id;
      const ins = back.entities.find((e): e is InsertEntity => e.type === 'insert' && e.blockName === name)!;
      expect(ins.attributes?.TAG).toBe(panelTags[i]);
      expect(ins.rotation ?? 0).toBeCloseTo(i === 0 ? Math.PI : i === 3 ? Math.PI / 2 : 0);
      if (i === 0) {
        const [tag] = resolveBlockAttributeTexts(ins, back.blocks[name]);
        expect(tag.rotation).toBeCloseTo(0);
        expect(tag.position.y).toBeCloseTo(-original.blocks[name].attDefs![0].position.y - tag.height);
      }
      expect(back.blocks[name].connectionPins).toEqual(original.blocks[name].connectionPins);
      expect(back.blocks[name].entities).toHaveLength(original.blocks[name].entities.length);
      for (const pin of original.blocks[name].connectionPins!) {
        const a = pinPoint(original, original.entities[i].id, pin.id);
        const b = pinPoint(back, ins.id, pin.id);
        expect(b.x).toBeCloseTo(a.x);
        expect(b.y).toBeCloseTo(a.y);
      }
    }
  });

  it('prints every device reference and wire number and reads back the PDF vectors', async () => {
    const doc = controlPanel();
    const bytes = exportDocumentToPdf(doc, doc.layouts[0]);
    const pdf = new TextDecoder('latin1').decode(bytes);
    for (const tag of new Set([...panelTags, 'W001'])) {
      expect(pdf.split('(' + tag + ') Tj').length - 1).toBe(tag === 'K1' ? 2 : 1);
    }
    const back = (await importPdfToCadDocument(bytes)).doc;
    const lines = Object.values(doc.blocks).flatMap(b => b.entities.filter(e => e.type === 'line'));
    expect(back.entities.filter(e => e.type === 'line').length).toBeGreaterThanOrEqual(lines.length);
  });
});
