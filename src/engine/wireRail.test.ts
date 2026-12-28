import { loadAppLanguage } from '@core/i18n';
import { commandHistoryLine } from '@core/commandDisplay';
import { duplicateWireNumbers, setWireNumber, autoNumberWireNets, buildOrthogonalRoute, connectBlockPinsWithWire, selectedWireConnection, wireReportToTableEntity } from '@niche/index';
import { bboxIntersects } from '@geom/index';
import { prepareSelectionCopy } from './copySelection';
import { computeSymbolDomainPreview } from './symbolDomainCommands';
import { parseWireNetXdata, wireNetXdataStrings } from '@core/wireNetExchange';
import { parseDwg, writeDwgR2000 } from '@dwg/index';
import { parseDxf } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { serializeProject, deserializeProject } from '@export/projectIO';
import { railMarks, isRail } from '@core/wireRails';
import { releasedWireConnections, wireConnectionsLostOnSave } from '@core/wireNetExchange';
import { describe, expect, it } from 'vitest';
import { entityBBox, createBlankDocument, getAllBuiltInSymbols, makeBaseProps, type CadDocument, type InsertEntity, type LineEntity } from '@core/index';
import { generateElectricalCrossRefReport, rerouteConnectedWires, resolveBlockPinWorldPosition } from '@niche/index';
import { handleCommandInput, handleCommandPoint, startCommand } from './commandRunner';

function fixture() {
  const doc = createBlankDocument('Control', 'mm');
  const { block } = getAllBuiltInSymbols().find(x => x.id === 'ELEC-RELAY-COIL')!;
  doc.blocks[block.name] = block;
  const coil = (x: number, y: number, TAG: string): InsertEntity => ({
    ...makeBaseProps(doc), type: 'insert', blockName: block.name, attributes: { TAG },
    position: { x, y }, scaleX: 1, scaleY: 1, rotation: 0,
  });
  const k1 = coil(80, 50, 'K1'), k2 = coil(80, 105, 'K2');
  const line: LineEntity = { ...makeBaseProps(doc), type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } };
  doc.entities.push(k1, k2, line);
  const pin = (insertId: string, pinId = 'A1') => resolveBlockPinWorldPosition(doc, { insertId, pinId })!.point;
  return { doc, k1, k2, line, pin };
}

function connect(doc: CadDocument, a: LineEntity['p1'], b: LineEntity['p1']) {
  const state = startCommand('WIRECONNECT', doc, new Set()).nextState!;
  const first = handleCommandPoint(state, a, doc, 1);
  return handleCommandPoint(first.nextState!, b, doc, 1);
}

describe('Electrical rails', () => {
  it('displays the rail and connection in the history language with the rail first', async () => {
    await loadAppLanguage('fr');
    const { doc, line, k1, pin } = fixture();
    const make = startCommand('MAKERAIL', doc, new Set([line.id]));
    const named = handleCommandInput(make.nextState!, '+24V', doc, null, 1);
    expect(commandHistoryLine(named.logs![0], 'da')).toBe('Skinne +24V');
    const wired = connect(named.docPatch!(doc), pin(k1.id), { x: 20, y: 0 });
    expect(commandHistoryLine(wired.logs![0], 'da')).toBe(
      'WIRECONNECT: W001 +24V → K1:A1. Klik på et ben eller en skinne. Afslut med Enter eller Esc.');
    expect(commandHistoryLine(wired.logs![0], 'fr')).toContain('Cliquez sur une borne ou une barre. Enter ou Esc');
  });

  it('does not silently pick the last of two equally near pins or rails', () => {
    const { doc, line, k2 } = fixture();
    line.rail = { key: 'r1', name: 'L1' };
    k2.position = { x: 80, y: 52 };
    const between = connect(doc, { x: 20, y: 0 }, { x: 60, y: 51 });
    expect(between.docPatch).toBeUndefined();
    expect(between.nextState?.step).toBe(1);
    expect(between.logs?.[0]).toMatch(/two pins/i);
    doc.entities.push({ ...line, id: 'rail2', rail: { key: 'r2', name: 'N' },
      p1: { x: 20, y: -10 }, p2: { x: 20, y: 10 } });
    const first = handleCommandPoint(startCommand('WIRECONNECT', doc, new Set()).nextState!, { x: 20, y: 0 }, doc, 1);
    expect(first.nextState?.step).toBe(0);
    expect(first.logs?.[0]).toMatch(/two rails/i);
  });

  it('labels individual branches after a shared run, including after renumbering', () => {
    const { doc, line, k1, k2, pin } = fixture();
    line.p1 = { x: 0, y: 75 };
    line.p2 = { x: 0, y: -75 };
    line.rail = { key: 'r', name: 'L1' };
    k1.position = { x: 85, y: 35 };
    k2.position = { x: 85, y: -35 };
    const tap = { x: 0, y: 0 };
    const a = connect(doc, tap, pin(k1.id)).docPatch!(doc);
    const b = connect(a, pin(k2.id), tap).docPatch!(a);
    for (const wired of [b, autoNumberWireNets(b).doc]) {
      const labels = wired.entities.filter(e => e.type === 'text');
      expect(labels[0].position.y).toBeGreaterThan(10);
      expect(labels[1].position.y).toBeLessThan(-10);
      expect(railMarks(wired).filter(e => e.type === 'hatch')).toHaveLength(1);
    }
  });

  it('treats different taps of one rail as one potential but keeps different rails distinct', () => {
    const { doc, line, k1, k2 } = fixture();
    line.rail = { key: 'r1', name: 'L1' };
    doc.entities.push({ ...line, id: 'rail2', rail: { key: 'r2', name: 'N' },
      p1: { x: 0, y: 150 }, p2: { x: 100, y: 150 } });
    const first = connectBlockPinsWithWire(doc, { kind: 'rail', railKey: 'r1', t: 0.1 },
      { insertId: k1.id, pinId: 'A1' }, { wireNumber: '7' }).doc;
    const second = connectBlockPinsWithWire(first, { kind: 'rail', railKey: 'r1', t: 0.3 },
      { insertId: k2.id, pinId: 'A1' }, { wireNumber: '7' }).doc;
    expect(second.wireNets).toHaveLength(2);
    expect(duplicateWireNumbers(second)).toEqual([]);
    const third = connectBlockPinsWithWire(second, { kind: 'rail', railKey: 'r2', t: 0.9 },
      { insertId: k2.id, pinId: 'A2' });
    expect(third.wireNet?.wireNumber).toBe('8');
    expect(duplicateWireNumbers(setWireNumber(third.doc, third.wireNet!.id, '7')!)).toEqual(['7']);
  });

  it('keeps an edited contact terminal and a user-set automatic-looking number on a rail', async () => {
    const { doc, line, k1, pin } = fixture();
    const { block } = getAllBuiltInSymbols().find(x => x.id === 'ELEC-CONTACT-NO')!;
    doc.blocks[block.name] = block;
    k1.blockName = block.name;
    k1.attributes = { TAG: 'K1', TERMINAL1: '23', TERMINAL2: '24' };
    line.rail = { key: 'r', name: 'L1' };
    const tap = { x: 20, y: 0 };
    const terminal = pin(k1.id, '13');
    for (const result of [connect(doc, tap, terminal), connect(doc, terminal, tap)]) {
      expect(commandHistoryLine(result.logs![0], 'en')).toContain('L1 → K1:23');
    }
    const wired = connect(doc, terminal, tap).docPatch!(doc);
    const edited = setWireNumber(wired, wired.wireNets![0].id, 'W009')!;
    for (const back of [edited, deserializeProject(serializeProject(edited)), parseDxf(writeDxf(edited)),
      (await parseDwg(writeDwgR2000(edited), 'Contact.dwg')).doc]) {
      const net = back.wireNets![0];
      expect(net.to.pinId).toBe('13');
      expect(selectedWireConnection(back, new Set([net.entityId]))).toMatchObject({ from: 'L1', to: 'K1:23' });
      const report = generateElectricalCrossRefReport(back, 'en');
      expect(report.csv).toContain('W009,L1,,K1,23,Rail,');
      expect(wireReportToTableEntity(report, back, tap).cells[1].slice(0, 5)).toEqual(['W009', 'L1', '', 'K1', '23']);
      expect(autoNumberWireNets(back).kept).toBe(1);
      expect(autoNumberWireNets(back, undefined, 1, undefined, { all: true }).doc.wireNets![0].wireNumber).toBe('W001');
    }
  });

  it('uses the drawing language for the placed list, CSV headings and component names', () => {
    const { doc, line, k1, pin } = fixture();
    line.rail = { key: 'r', name: '+24V' };
    const wired = connect(doc, pin(k1.id), { x: 25, y: 0 }).docPatch!(doc);
    const report = generateElectricalCrossRefReport(wired, 'da');
    const table = wireReportToTableEntity(report, wired, line.p1, 'da');
    expect(table.title).toBe('Ledningsliste (1)');
    expect(table.cells[0]).toEqual(['Ledning', 'Fra', 'Klemme', 'Til', 'Klemme', 'Signal']);
    expect(report.csv).toContain('Ledning,Fra,Fra-ben,Til,Til-ben,Fra-symbol,Til-symbol,Signal');
    expect(report.csv).toContain("W001,'+24V,,K1,A1,Skinne,Relæspole (IEC),");
  });

  it('projects a pin-first tap and follows the fraction when moved and lengthened', () => {
    const { doc, line, k1, pin } = fixture();
    line.rail = { key: 'r1', name: 'L1' };
    const action = connect(doc, pin(k1.id), { x: 25, y: 0.4 });
    expect(action.pushUndo).toBe(true);
    let next = action.docPatch!(doc);
    expect(next.wireNets?.[0].from).toEqual({ kind: 'rail', railKey: 'r1', t: 0.25 });
    expect(generateElectricalCrossRefReport(next).wires[0]).toMatchObject({
      wireNumber: 'W001', fromComponent: 'L1', fromPin: '', toComponent: 'K1', toPin: 'A1',
    });
    for (const length of [100, 200]) {
      next = rerouteConnectedWires({ ...next, entities: next.entities.map(e => e.id === line.id
        ? { ...line, p1: { x: 10, y: 20 }, p2: { x: 10 + length, y: 20 } } : e) }).doc;
      const path = next.entities.find(e => e.type === 'polyline');
      expect(path?.vertices[0]).toEqual({ x: 10 + length / 4, y: 20 });
    }
  });

  it('names the selected line without touching the source', () => {
    const { doc, line } = fixture();
    const st = startCommand('MAKERAIL', doc, new Set([line.id])).nextState!;
    expect(st?.name).toBe('MAKERAIL');
    const next = handleCommandInput(st, 'L1', doc, null, 1).docPatch!(doc);
    expect(line.rail).toBeUndefined();
    expect(next.entities.find(e => e.id === line.id)).toMatchObject({ rail: { name: 'L1' } });
  });
});

function ladder() {
  const { doc, line, k1, k2, pin } = fixture();
  line.rail = { key: 'r1', name: '+24V' };
  const tap = { x: 25, y: 0 };
  const first = connect(doc, tap, pin(k1.id)).docPatch!(doc);
  return connect(first, pin(k2.id), tap).docPatch!(first);
}

describe('Rail exchange', () => {
  for (const format of ['F2D', 'DXF', 'DWG']) {
    it(format + ' reopens twice with a single contact then follows the moved line', async () => {
      let doc = ladder();
      for (let i = 0; i < 2; i++) {
        expect(wireConnectionsLostOnSave(doc)).toBe(0);
        const count = doc.entities.length;
        doc = format === 'F2D' ? deserializeProject(serializeProject(doc)) :
          format === 'DXF' ? parseDxf(writeDxf(doc)) : (await parseDwg(writeDwgR2000(doc), 'Ladder.dwg')).doc;
        expect(doc.entities.filter(isRail)).toHaveLength(1);
        expect(releasedWireConnections(doc)).toBe(0);
        expect(doc.wireNets).toHaveLength(2);
        expect(railMarks(doc).map(e => e.type)).toEqual(['text', 'hatch']);
        expect(doc.entities.map(e => e.type)).toHaveLength(count);
        expect(generateElectricalCrossRefReport(doc).csv).toContain("W001,'+24V,,K1,A1");
      }
      const moved = rerouteConnectedWires({ ...doc, entities: doc.entities.map(e => isRail(e)
        ? { ...e, p1: { x: 10, y: 20 }, p2: { x: 210, y: 20 } } : e) });
      expect(moved.reroutedCount).toBe(2);
      for (const e of moved.doc.entities) if (e.type === 'polyline') expect(e.vertices[0]).toEqual({ x: 60, y: 20 });
    }, 30000);
  }
});

describe('Rail edits', () => {
  it('draws with two snapped points, previews, validates names and excludes invalid lines', () => {
    const { doc, line } = fixture();
    const st = startCommand('MAKERAIL', doc, new Set()).nextState!;
    const draw = handleCommandInput(st, 'DRAW', doc, null, 1).nextState!;
    const p = handleCommandPoint(draw, line.p1, doc, 1).nextState!;
    expect(handleCommandPoint(p, line.p1, doc, 1).nextState).toBe(p);
    expect(computeSymbolDomainPreview(p, { x: 2, y: 120 }, doc)?.rubberBands[0].p2).toEqual({ x: 0, y: 120 });
    const name = handleCommandPoint(p, { x: 2, y: 120 }, doc, 1).nextState!;
    for (const value of ['L', 'N', 'PE', 'L1', 'L2', 'L3', '+24V', '0V', 'Aux 1']) {
      const after = handleCommandInput(name, value, doc, null, 1).docPatch!(doc);
      expect(after.entities.filter(isRail)[0].rail.name).toBe(value);
      const again = startCommand('MAKERAIL', after, new Set([line.id])).nextState!;
      expect(handleCommandInput(again, value.toLowerCase(), after, null, 1).docPatch).toBeUndefined();
    }
    for (const bad of [{ wallJamb: 'a' }, { p2: line.p1 }, { p2: { x: 100, y: 5 } }, { visible: false }]) {
      const invalid = { ...doc, entities: [{ ...line, ...bad }] };
      expect(startCommand('MAKERAIL', invalid, new Set([line.id])).nextState?.mode).toBe('PICK');
    }
    const locked = { ...doc, layers: doc.layers.map(l => ({ ...l, locked: true })) };
    expect(startCommand('MAKERAIL', locked, new Set([line.id])).nextState?.mode).toBe('PICK');
  });

  it('keeps a shared dot until the final branch goes and removes numbers with their wires', () => {
    let doc = ladder();
    const [one, two] = doc.wireNets!;
    const rail = doc.entities.find(isRail)!;
    expect(connectBlockPinsWithWire(doc, one.to, { kind: 'rail', railKey: rail.rail.key, t: 0.9 }).existingWire).toBe(one);
    expect(connectBlockPinsWithWire(doc, one.from, two.from).wireNet).toBeNull();
    expect(selectedWireConnection(doc, new Set([one.entityId]))?.from).toBe('+24V');
    const erased = rerouteConnectedWires({ ...doc, entities: doc.entities.filter(e => !isRail(e)) });
    expect(erased.removedWithComponentCount).toBe(2);
    expect(erased.doc.entities.map(e => e.type)).toEqual(['insert', 'insert']);
    const first = rerouteConnectedWires({ ...doc, entities: doc.entities.filter(e => e.id !== one.to.insertId) });
    expect(first.removedWithComponentCount).toBe(1);
    expect(railMarks(first.doc)).toHaveLength(2);
    doc = rerouteConnectedWires({ ...first.doc, entities: first.doc.entities.filter(e => e.id !== two.entityId) }).doc;
    expect(railMarks(doc).map(e => e.type)).toEqual(['text']);
    expect(doc.entities.some(e => e.id === two.labelEntityId)).toBe(false);
  });

  it('updates rows on rename and renumber and copies only complete references to a fresh key', () => {
    const doc = ladder();
    const rail = doc.entities.find(isRail)!;
    const rename = startCommand('MAKERAIL', doc, new Set([rail.id])).nextState!;
    const next = autoNumberWireNets(handleCommandInput(rename, 'L3', doc, null, 1).docPatch!(doc)).doc;
    const report = generateElectricalCrossRefReport(next);
    expect(wireReportToTableEntity(report, next, rail.p1).cells[1]).toEqual(['W001', 'L3', '', 'K1', 'A1', '']);
    const copy = (sources: CadDocument['entities']) => prepareSelectionCopy(doc, sources,
      { action: 'move', ids: new Set(sources.map(e => e.id)), dx: 240, dy: 0 });
    const complete = copy(doc.entities);
    const copied = complete.copies.find(isRail)!;
    expect(copied.rail.key).not.toBe(rail.rail.key);
    expect(copied.rail.name).not.toBe(rail.rail.name);
    expect(complete.copiedWireNets).toHaveLength(2);
    expect(complete.copiedWireNets[0].from).toMatchObject({ railKey: copied.rail.key, t: 0.25 });
    expect(copy(doc.entities.filter(e => !isRail(e))).copiedWireNets).toHaveLength(0);
  });

  it('routes around an intervening body, avoids a mirrored target and rejects a blocked tap', () => {
    const route = buildOrthogonalRoute({ x: 0, y: 0 }, { x: 100, y: 0 }, 'right', 'left', 'mm',
      [{ minX: 40, maxX: 60, minY: -10, maxY: 10 }]);
    expect(route.some(p => Math.abs(p.y) > 10)).toBe(true);
    const { doc, line, k1, k2, pin } = fixture();
    line.p2 = { x: 0, y: 200 };
    line.rail = { key: 'r', name: 'L1' };
    k1.scaleX = -1;
    k2.position = { x: 35, y: 50 };
    const tap = { x: 0.4, y: 50 };
    const before = startCommand('WIRECONNECT', doc, new Set([line.id, k1.id])).nextState!;
    const first = handleCommandPoint(before, tap, doc, 1).nextState!;
    const preview = computeSymbolDomainPreview(first, pin(k1.id), doc, 10)!;
    const next = handleCommandPoint(first, pin(k1.id), doc, 1).docPatch!(doc);
    const path = next.entities.find(e => e.type === 'polyline')!.vertices;
    expect(next.wireNets![0].from).toMatchObject({ t: 0.25 });
    expect(path.slice(1)).toEqual(preview.rubberBands.map(seg => seg.p2));
    expect(path[0].y).toBe(path[1].y);
    expect(path.at(-2)!.x).toBeGreaterThan(path.at(-1)!.x);
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1], b = path[i];
      expect(a.x === b.x || a.y === b.y).toBe(true);
      expect(Math.min(a.x, b.x) < 55 && Math.max(a.x, b.x) > 15 && Math.min(a.y, b.y) < 58 && Math.max(a.y, b.y) > 42).toBe(false);
    }
    const blocked = { ...doc, entities: doc.entities.map(e => e.id === k2.id ? { ...k2, position: { x: 0, y: 50 } } : e) };
    expect(connect(blocked, tap, pin(k1.id)).docPatch).toBeUndefined();
    expect(connect(doc, pin(k1.id), { x: 1.1, y: 10 }).docPatch).toBeUndefined();
  });

  it.each([35, 35.04])('keeps the wire and number clear of the fuse and tag at y=%s', y => {
    const { doc, line, k1, k2, pin } = fixture();
    line.p2 = { x: 0, y: 120 };
    line.rail = { key: 'r', name: 'L1' };
    k1.position = { x: 85, y: 35 };
    const fuse = getAllBuiltInSymbols().find(x => x.id === 'ELEC-FUSE')!.block;
    doc.blocks[fuse.name] = fuse;
    Object.assign(k2, { blockName: fuse.name, position: { x: 34, y: 35 }, scaleX: 0.8, scaleY: 0.8 });
    const wired = connect(doc, pin(k1.id), { x: 0, y }).docPatch!(doc);
    const path = wired.entities.find(e => e.type === 'polyline')!.vertices;
    const fuseBox = entityBBox(k2, wired);
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1], b = path[i];
      expect(Math.min(a.x, b.x) < fuseBox.maxX && Math.max(a.x, b.x) > fuseBox.minX &&
        Math.min(a.y, b.y) < fuseBox.maxY && Math.max(a.y, b.y) > fuseBox.minY).toBe(false);
    }
    const number = wired.entities.find(e => e.id === wired.wireNets![0].labelEntityId)!;
    expect(bboxIntersects(entityBBox(number, wired), entityBBox(k2, wired))).toBe(false);
  });

  it('preserves inch geometry and never treats an ordinary crossing as contact', () => {
    const { doc, line, k1, pin } = fixture();
    doc.settings.units = 'in';
    line.rail = { key: 'r', name: 'N' };
    doc.entities.push({ ...makeBaseProps(doc), type: 'line', p1: { x: 25, y: -3 }, p2: { x: 25, y: 7 } });
    expect(railMarks(doc)).toHaveLength(1);
    expect(generateElectricalCrossRefReport(doc).wires).toEqual([]);
    const next = connect(doc, pin(k1.id), { x: 25, y: 0.4 }).docPatch!(doc);
    expect(next.wireNets?.[0].from).toMatchObject({ t: 0.25 });
    expect(railMarks(next)[0]).toMatchObject({ height: 3.5 / 25.4 });
  });

  it('rejects invalid project references, releases ambiguous or moved DXF contacts without losing geometry', () => {
    const doc = ladder();
    const rail = doc.entities.find(isRail)!;
    for (const patch of [{ t: 1.5 }, { t: -1 }, { railKey: 'gone' }, { kind: 'unknown' }]) {
      const raw = JSON.parse(serializeProject(doc));
      Object.assign(raw.document.wireNets[0].from, patch);
      expect(() => deserializeProject(JSON.stringify(raw))).toThrow();
    }
    const net = doc.wireNets![0];
    const path = doc.entities.find(e => e.type === 'polyline')!;
    expect(parseWireNetXdata(wireNetXdataStrings(net, path.vertices))?.rail).toEqual(net.from);
    const moved = { ...doc, entities: doc.entities.map(e => e.id === rail.id
      ? { ...rail, p1: { x: 10, y: 0 }, p2: { x: 110, y: 0 } } : e) };
    const duplicate = { ...doc, entities: [...doc.entities, { ...rail, id: 'another' }] };
    for (const changed of [moved, duplicate]) {
      expect(wireConnectionsLostOnSave(changed)).toBe(2);
      const imported = parseDxf(writeDxf(changed));
      expect(releasedWireConnections(imported)).toBe(2);
      expect(imported.wireNets ?? []).toHaveLength(0);
      expect(imported.entities.filter(e => e.type === 'polyline')).toHaveLength(2);
      expect(imported.entities.filter(e => e.type === 'text' && /^W/.test(e.text))).toHaveLength(2);
    }
  });
});
