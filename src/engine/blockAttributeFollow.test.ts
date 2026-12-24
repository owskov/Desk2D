/**
 * #176 · blok-attribut-flyt: attribute text from a DXF/DWG insert follows the block.
 *
 * Synthetic drawing (public, made here): block TB with a 10-unit line and ATTDEF R1 at (5, 0), height 2.5.
 * One INSERT at (50, 50), rotation 90°, scale 2, with an ATTRIB R1 of its own at (40, 50), 90°, height 5,
 * width factor 0.8 and centre alignment — the case from finde-fejl-20261224-0917 F1.
 */
import { describe, expect, it } from 'vitest';
import {
  CadDocument,
  CadEntity,
  createPolarArray,
  createRectangularArray,
  explodeEntity,
  followInsertPlacement,
  InsertEntity,
  mirrorEntity,
  resolveBlockAttributeTexts,
  resolveInsertEntities,
  rotateEntity,
  scaleEntity,
  TextEntity,
  transformAttributeOverrides,
  transformEntityByMatrix,
  translateEntity,
  applyEntityGripMove,
  alignEntities2Point,
  stretchEntity,
  switchDocumentUnits,
} from '@core/index';
import { deserializeProject, serializeProject } from '@export/index';
import { parseDxf, writeDxf } from '@dxf/index';
import { parseDwg, writeDwgR2000 } from '@dwg/index';
import { handleCommandInput, handleCommandPoint, startCommand } from './commandRunner';

const DEG = Math.PI / 180;

/** Optional: `DESK2D_ATTRIB_FIXTURE_OUT=<dir>` keeps the synthetic DWG for a check in the built app. */
async function keepFixture(name: string, bytes: Uint8Array): Promise<void> {
  const dir = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.DESK2D_ATTRIB_FIXTURE_OUT;
  if (!dir) return;
  const fsModName = 'node:fs';
  const fs = (await import(/* @vite-ignore */ fsModName)) as {
    mkdirSync: (p: string, o: { recursive: boolean }) => void;
    writeFileSync: (p: string, d: Uint8Array) => void;
  };
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(`${dir.replace(/[\\/]+$/, '')}/${name}`, bytes);
}

export const ATTRIB_DXF = [
  0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1015', 9, '$INSUNITS', 70, 4, 0, 'ENDSEC',
  0, 'SECTION', 2, 'BLOCKS',
  0, 'BLOCK', 8, '0', 2, 'TB', 70, 2, 10, 0, 20, 0, 30, 0, 3, 'TB',
  0, 'LINE', 8, '0', 10, 0, 20, 0, 30, 0, 11, 10, 21, 0, 31, 0,
  0, 'ATTDEF', 8, '0', 10, 5, 20, 0, 30, 0, 40, 2.5, 1, 'X', 3, 'Room', 2, 'R1', 70, 0,
  0, 'ENDBLK', 8, '0',
  0, 'ENDSEC',
  0, 'SECTION', 2, 'ENTITIES',
  0, 'INSERT', 8, '0', 66, 1, 2, 'TB', 10, 50, 20, 50, 30, 0, 41, 2, 42, 2, 50, 90,
  0, 'ATTRIB', 8, '0', 10, 40, 20, 50, 30, 0, 40, 5, 1, '101', 2, 'R1', 70, 0, 50, 90, 41, 0.8, 72, 1, 11, 40, 21, 50, 31, 0,
  0, 'SEQEND', 8, '0',
  0, 'ENDSEC',
  0, 'EOF',
].join('\n') + '\n';

function loadDoc(): CadDocument {
  return parseDxf(ATTRIB_DXF, 'attrib-follow.dxf');
}
const insertOf = (doc: CadDocument, id?: string): InsertEntity =>
  doc.entities.find((e): e is InsertEntity => e.type === 'insert' && (!id || e.id === id))!;
const attText = (doc: CadDocument, ins: InsertEntity): TextEntity => resolveBlockAttributeTexts(ins, doc.blocks[ins.blockName])[0];
const deg = (r: number) => (((r / DEG) % 360) + 360) % 360;

function expectText(t: TextEntity, x: number, y: number, rotDeg: number, height: number, align: TextEntity['align'] = 'center') {
  expect(t.position.x).toBeCloseTo(x, 6);
  expect(t.position.y).toBeCloseTo(y, 6);
  expect(Math.min(deg(t.rotation), 360 - deg(t.rotation)) < 1e-6 ? 0 : deg(t.rotation)).toBeCloseTo(rotDeg % 360, 6);
  expect(t.height).toBeCloseTo(height, 6);
  expect(t.align).toBe(align);
  expect(t.widthFactor).toBeCloseTo(0.8, 9);
}

/** Apply a command step by step: points are clicks, strings are typed input. Returns the final document. */
function run(doc: CadDocument, name: string, ids: string[], steps: Array<{ x: number; y: number } | string>): CadDocument {
  let res = startCommand(name, doc, new Set(ids));
  let d = res.docPatch ? res.docPatch(doc) : doc;
  for (const step of steps) {
    const st = res.nextState;
    if (!st) throw new Error(`${name}: command ended before step ${JSON.stringify(step)}`);
    res = typeof step === 'string' ? handleCommandInput(st, step, d, null, 1) : handleCommandPoint(st, step, d, 1);
    if (res.docPatch) d = res.docPatch(d);
  }
  return d;
}

describe('#176 imported attribute text follows its block', () => {
  it('reads the F1 drawing as expected', () => {
    const doc = loadDoc();
    const ins = insertOf(doc);
    expect(ins.position).toEqual({ x: 50, y: 50 });
    expect(ins.attributeOverrides?.R1?.position).toEqual({ x: 40, y: 50 });
    expectText(attText(doc, ins), 40, 50, 90, 5);
  });

  it('MOVE, ROTATE and COPY (commands): F1 facit', () => {
    let doc = loadDoc();
    const id = insertOf(doc).id;
    doc = run(doc, 'MOVE', [id], [{ x: 0, y: 0 }, { x: 10, y: 0 }]);
    expect(insertOf(doc, id).position).toEqual({ x: 60, y: 50 });
    expectText(attText(doc, insertOf(doc, id)), 50, 50, 90, 5);

    doc = run(doc, 'ROTATE', [id], [{ x: 60, y: 50 }, '-90']);
    expect(deg(insertOf(doc, id).rotation)).toBeCloseTo(0, 6);
    expectText(attText(doc, insertOf(doc, id)), 60, 60, 0, 5);

    doc = run(doc, 'COPY', [id], [{ x: 0, y: 0 }, { x: 0, y: -100 }]);
    const copy = doc.entities.find((e): e is InsertEntity => e.type === 'insert' && e.id !== id)!;
    expectText(attText(doc, copy), 60, -40, 0, 5);
    expectText(attText(doc, insertOf(doc, id)), 60, 60, 0, 5);
  });

  it('SCALE (command) scales place and text height', () => {
    let doc = loadDoc();
    const id = insertOf(doc).id;
    doc = run(doc, 'SCALE', [id], [{ x: 50, y: 50 }, '2']);
    expectText(attText(doc, insertOf(doc, id)), 30, 50, 90, 10);
  });

  it('MIRROR (command) keeps the text readable, like plain TEXT', () => {
    let doc = loadDoc();
    const id = insertOf(doc).id;
    // Vertical axis x = 100: (40,50) → (160,50); 90° mirrored is 90° (still readable).
    doc = run(doc, 'MIRROR', [id], [{ x: 100, y: 0 }, { x: 100, y: 100 }, 'Y']);
    expectText(attText(doc, insertOf(doc)), 160, 50, 90, 5);

    // Horizontal axis y = 0 turns 90° into 270° = upside down → turned 180° to 90°, centre stays centre.
    let doc2 = loadDoc();
    doc2 = run(doc2, 'MIRROR', [insertOf(doc2).id], [{ x: 0, y: 0 }, { x: 100, y: 0 }, 'Y']);
    expectText(attText(doc2, insertOf(doc2)), 40, -50, 90, 5);

    // The same rule as a TEXT with the same place, angle and alignment.
    const text = { ...attText(loadDoc(), insertOf(loadDoc())), id: 'plain' } as TextEntity;
    const mirroredText = mirrorEntity(text, { x: 0, y: 0 }, { x: 100, y: 0 });
    const t2 = attText(doc2, insertOf(doc2));
    expect(t2.position.x).toBeCloseTo(mirroredText.position.x, 9);
    expect(t2.position.y).toBeCloseTo(mirroredText.position.y, 9);
    expect(t2.rotation).toBeCloseTo(mirroredText.rotation, 9);
    expect(t2.align).toBe(mirroredText.align);
  });

  it('every transform gives the same text as transforming a plain TEXT (left aligned, 30°)', () => {
    const base = loadDoc();
    const ins0 = insertOf(base);
    const ins: InsertEntity = {
      ...ins0,
      attributeOverrides: { R1: { position: { x: 40, y: 50 }, rotation: 30 * DEG, height: 5, widthFactor: 0.8 } },
    };
    const plain = { ...attText(base, ins), id: 'plain' } as TextEntity;
    const c = { x: 7, y: -3 };
    const ops: Array<[string, (e: CadEntity) => CadEntity]> = [
      ['translate', (e) => translateEntity(e, 12.5, -4)],
      ['rotate', (e) => rotateEntity(e, c, 123 * DEG)],
      ['scale', (e) => scaleEntity(e, c, 0.4)],
      ['mirror vertical', (e) => mirrorEntity(e, { x: 3, y: 0 }, { x: 3, y: 9 })],
      ['mirror slanted', (e) => mirrorEntity(e, { x: 0, y: 0 }, { x: 1, y: 2 })],
      ['matrix', (e) => transformEntityByMatrix(e, { a: 0, b: -1.5, c: 1.5, d: 0, e: 4, f: 9 })],
    ];
    for (const [label, op] of ops) {
      const t = attText(base, op(ins) as InsertEntity);
      const p = op(plain) as TextEntity;
      expect([label, t.position.x], label).toEqual([label, expect.closeTo(p.position.x, 9)]);
      expect([label, t.position.y]).toEqual([label, expect.closeTo(p.position.y, 9)]);
      expect([label, Math.cos(t.rotation), Math.sin(t.rotation)]).toEqual([
        label, expect.closeTo(Math.cos(p.rotation), 9), expect.closeTo(Math.sin(p.rotation), 9),
      ]);
      expect([label, t.height]).toEqual([label, expect.closeTo(p.height, 9)]);
      expect([label, t.align]).toEqual([label, p.align]);
      expect([label, t.widthFactor]).toEqual([label, 0.8]);
    }
  });

  it('ARRAY (rectangular and polar), ALIGN and STRETCH', () => {
    const doc = loadDoc();
    const ins = insertOf(doc);
    const rect = createRectangularArray([ins], 1, 3, 0, 25) as InsertEntity[];
    expect(rect.map((r) => attText(doc, r).position.x)).toEqual([expect.closeTo(65, 9), expect.closeTo(90, 9)]);
    expect(rect.every((r) => Math.abs(attText(doc, r).position.y - 50) < 1e-9)).toBe(true);

    const polar = createPolarArray([ins], { x: 50, y: 50 }, 4, 360, true, doc) as InsertEntity[];
    const firstPolar = attText(doc, polar[0]);
    // 90° around the insert point: (40,50) → (50,40), text turned to 180°.
    expect(firstPolar.position.x).toBeCloseTo(50, 9);
    expect(firstPolar.position.y).toBeCloseTo(40, 9);
    expect(deg(firstPolar.rotation)).toBeCloseTo(180, 6);

    const [aligned] = alignEntities2Point([ins], { x: 50, y: 50 }, { x: 0, y: 0 }, { x: 50, y: 60 }, { x: 20, y: 0 }, true) as InsertEntity[];
    // Source vector (0,10) → (20,0): turned −90° and scaled 2 about (0,0) after moving (50,50) → (0,0).
    const ta = attText(doc, aligned);
    expect(ta.position.x).toBeCloseTo(0, 9);
    expect(ta.position.y).toBeCloseTo(20, 9);
    expect(deg(ta.rotation)).toBeCloseTo(0, 6);
    expect(ta.height).toBeCloseTo(10, 9);

    const stretched = stretchEntity(ins, { minX: 45, minY: 45, maxX: 55, maxY: 55 }, { x: 5, y: 7 });
    expectText(attText(doc, stretched), 45, 57, 90, 5);
  });

  it('grip, Properties (X, Y, angle, scale) and paste offsets', () => {
    const doc = loadDoc();
    const ins = insertOf(doc);
    const gripped = applyEntityGripMove(ins, 'pos', { x: 80, y: 20 }) as InsertEntity;
    expect(gripped.position).toEqual({ x: 80, y: 20 });
    expectText(attText(doc, gripped), 70, 20, 90, 5);

    const props = (patch: Partial<InsertEntity>) => followInsertPlacement(ins, { ...ins, ...patch });
    expectText(attText(doc, props({ position: { x: 70, y: 50 } })), 60, 50, 90, 5);
    expectText(attText(doc, props({ position: { x: 50, y: 80 } })), 40, 80, 90, 5);
    // Rotation 90° → 180° about the insert point: (40,50) → (50,40), 90° → 180°.
    expectText(attText(doc, props({ rotation: Math.PI })), 50, 40, 180, 5);
    // Scale 2 → 4 about the insert point: offset (−10,0) doubles, height 5 → 10.
    expectText(attText(doc, props({ scaleX: 4, scaleY: 4 })), 30, 50, 90, 10);
    // Scale X then Scale Y as two Properties edits: 2 → 4 in both ends at the uniform result, height 5 → 10.
    const stepX = followInsertPlacement(ins, { ...ins, scaleX: 4 });
    const stepXY = followInsertPlacement(stepX, { ...stepX, scaleY: 4 });
    expectText(attText(doc, stepXY), 30, 50, 90, 10);
    // An unchanged placement returns the same object (no new undo step).
    const same = { ...ins };
    expect(followInsertPlacement(ins, same)).toBe(same);

    // Paste with the app's 10-unit offset uses translateEntity.
    expectText(attText(doc, translateEntity(ins, 10, 10)), 50, 60, 90, 5);
  });

  it('EXPLODE after MOVE puts the attribute text at the moved place', () => {
    const doc = loadDoc();
    const moved = translateEntity(insertOf(doc), 10, 0);
    const parts = explodeEntity(moved, doc)!;
    const txt = parts.find((p): p is TextEntity => p.type === 'text')!;
    expect(txt.text).toBe('101');
    expect(txt.position.x).toBeCloseTo(50, 9);
    expect(txt.position.y).toBeCloseTo(50, 9);
  });

  it('block in block: the inner attribute follows the outer block, also when the inner block is copied out', () => {
    const doc = loadDoc();
    const inner = insertOf(doc);
    doc.blocks.OUTER = { name: 'OUTER', basePoint: { x: 0, y: 0 }, entities: [{ ...inner, id: 'nested' }] };
    const outer: InsertEntity = { ...inner, id: 'outer', blockName: 'OUTER', position: { x: 0, y: 0 }, rotation: 0, scaleX: 1, scaleY: 1, attributes: undefined, attributeOverrides: undefined };
    doc.entities = [outer];
    const textAt = (o: InsertEntity) => resolveInsertEntities(o, doc).find((e): e is TextEntity => e.type === 'text' && e.text === '101')!;
    expect(textAt(outer).position).toEqual({ x: 40, y: 50 });
    const movedOuter = translateEntity(rotateEntity(outer, { x: 0, y: 0 }, 90 * DEG), 100, 0);
    const t = textAt(movedOuter);
    expect(t.position.x).toBeCloseTo(50, 9);
    expect(t.position.y).toBeCloseTo(40, 9);
    expect(deg(t.rotation)).toBeCloseTo(180, 6);
    // NCOPY / BIND path: the nested insert taken out by the outer matrix lands at the same place.
    const m = { a: 0, b: 1, c: -1, d: 0, e: 100, f: 0 };
    const taken = transformEntityByMatrix({ ...inner, id: 'nested' }, m) as InsertEntity;
    const tt = attText(doc, taken);
    expect(tt.position.x).toBeCloseTo(50, 9);
    expect(tt.position.y).toBeCloseTo(40, 9);
    expect(deg(tt.rotation)).toBeCloseTo(180, 6);
  });

  it('a group (block + line) moves together: a click on a grouped object selects every member', () => {
    let doc = loadDoc();
    const ins = insertOf(doc);
    const line = { id: 'gl', type: 'line', layer: '0', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 }, groupId: 'g1' } as CadEntity;
    doc = { ...doc, groups: { g1: { name: 'G1' } }, entities: [{ ...ins, groupId: 'g1' }, line] };
    const members = doc.entities.filter((e) => e.groupId === 'g1').map((e) => e.id);
    doc = run(doc, 'MOVE', members, [{ x: 0, y: 0 }, { x: -5, y: 5 }]);
    expectText(attText(doc, insertOf(doc, ins.id)), 35, 55, 90, 5);
    expect((doc.entities.find((e) => e.id === 'gl') as Extract<CadEntity, { type: 'line' }>).p1).toEqual({ x: -5, y: 5 });
  });

  it('MOVE with a rotated UCS uses world displacement', () => {
    let doc = loadDoc();
    doc = { ...doc, ucs: { origin: { x: 10, y: 10 }, rotation: 30 * DEG } };
    const id = insertOf(doc).id;
    doc = run(doc, 'MOVE', [id], [{ x: 0, y: 0 }, { x: 10, y: 0 }]);
    expect(insertOf(doc, id).position.x - 50).toBeCloseTo(attText(doc, insertOf(doc, id)).position.x - 40, 9);
    expect(insertOf(doc, id).position.y - 50).toBeCloseTo(attText(doc, insertOf(doc, id)).position.y - 50, 9);
  });

  it('WBLOCK base point (whole drawing shifted) moves the text with the drawing', () => {
    const doc = loadDoc();
    const shifted = doc.entities.map((e) => translateEntity(e, -50, -50));
    expectText(attText(doc, shifted.find((e): e is InsertEntity => e.type === 'insert')!), -10, 0, 90, 5);
  });

  it('unit switch of the whole drawing still scales attributes exactly as before', () => {
    const doc = loadDoc();
    const ins = insertOf(doc);
    const scaled = transformAttributeOverrides(ins.attributeOverrides!, { a: 25.4, b: 0, c: 0, d: 25.4, e: 0, f: 0 });
    expect(scaled.R1.position).toEqual({ x: 40 * 25.4, y: 50 * 25.4 });
    expect(scaled.R1.height).toBe(5 * 25.4);
    expect(scaled.R1.rotation).toBe(ins.attributeOverrides!.R1.rotation);
    const out = switchDocumentUnits({ ...doc, settings: { ...doc.settings, units: 'mm' } }, 'in', true).doc;
    const oi = out.entities.find((e): e is InsertEntity => e.type === 'insert')!;
    expect(oi.attributeOverrides?.R1?.height).toBeCloseTo(5 / 25.4, 9);
    expect(oi.attributeOverrides?.R1?.position?.x).toBeCloseTo(40 / 25.4, 9);
  });

  it('keeps an attribute whose tag is __proto__ (JSON can hold one)', () => {
    const overrides = JSON.parse('{"__proto__":{"position":{"x":1,"y":2}},"R1":{"position":{"x":3,"y":4}}}');
    const out = transformAttributeOverrides(overrides, { a: 1, b: 0, c: 0, d: 1, e: 10, f: 0 });
    expect(Object.keys(out).sort()).toEqual(['R1', '__proto__']);
    expect(Object.getOwnPropertyDescriptor(out, '__proto__')?.value.position).toEqual({ x: 11, y: 2 });
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype);
  });

  it('Desk2D blocks without attribute overrides behave as before', () => {
    const doc = loadDoc();
    const ins: InsertEntity = { ...insertOf(doc), attributeOverrides: undefined };
    const ops: Array<(e: InsertEntity) => InsertEntity> = [
      (e) => translateEntity(e, 3, 4),
      (e) => rotateEntity(e, { x: 1, y: 2 }, 0.7),
      (e) => scaleEntity(e, { x: 1, y: 2 }, 3),
      (e) => mirrorEntity(e, { x: 0, y: 0 }, { x: 1, y: 1 }),
      (e) => transformEntityByMatrix(e, { a: 2, b: 0, c: 0, d: 2, e: 1, f: 1 }) as InsertEntity,
      (e) => applyEntityGripMove(e, 'pos', { x: 9, y: 9 }) as InsertEntity,
      (e) => followInsertPlacement(e, { ...e, rotation: 1 }),
    ];
    for (const op of ops) {
      const out = op(ins);
      expect(out.attributeOverrides).toBeUndefined();
      // ATTDEF text sits at the ATTDEF place under the new insert transform.
      const t = attText(doc, out);
      expect(Number.isFinite(t.position.x) && Number.isFinite(t.position.y)).toBe(true);
    }
    // ATTDEF (5,0) under insert (53,54), 90°, scale 2 → (53, 64).
    const moved = attText(doc, translateEntity(ins, 3, 4));
    expect(moved.position.x).toBeCloseTo(53, 9);
    expect(moved.position.y).toBeCloseTo(64, 9);
  });

  it('undo and redo: the document before the command is untouched', () => {
    const doc = loadDoc();
    const before = JSON.stringify(doc.entities);
    const after = run(doc, 'MOVE', [insertOf(doc).id], [{ x: 0, y: 0 }, { x: 10, y: 0 }]);
    expect(JSON.stringify(doc.entities)).toBe(before);
    expectText(attText(after, insertOf(after)), 50, 50, 90, 5);
  });
});

describe('#176 sibling check: ARCTEXT offset from the arc scales with the text', () => {
  it('SCALE and a scaling matrix scale offsetFromArc like radius and height', () => {
    const at = {
      id: 'at', type: 'arctext', layer: '0', center: { x: 0, y: 0 }, radius: 10, startAngle: 0, endAngle: Math.PI,
      text: 'ABC', height: 2, side: 'convex', offsetFromArc: 3,
    } as unknown as Extract<CadEntity, { type: 'arctext' }>;
    const s = scaleEntity(at, { x: 0, y: 0 }, 2) as typeof at;
    expect([s.radius, s.height, s.offsetFromArc]).toEqual([20, 4, 6]);
    const m = transformEntityByMatrix(at, { a: 2, b: 0, c: 0, d: 2, e: 0, f: 0 }) as typeof at;
    expect([m.radius, m.height, m.offsetFromArc]).toEqual([20, 4, 6]);
  });
});

describe('#176 saved and reopened after MOVE + ROTATE', () => {
  const edited = () => {
    let doc = loadDoc();
    const id = insertOf(doc).id;
    doc = run(doc, 'MOVE', [id], [{ x: 0, y: 0 }, { x: 10, y: 0 }]);
    return run(doc, 'ROTATE', [id], [{ x: 60, y: 50 }, '-90']);
  };

  it('.f2d', () => {
    const doc = deserializeProject(serializeProject(edited()), 'r.f2d');
    expectText(attText(doc, insertOf(doc)), 60, 60, 0, 5);
  });

  it('DXF', () => {
    const doc = parseDxf(writeDxf(edited()), 'r.dxf');
    expectText(attText(doc, insertOf(doc)), 60, 60, 0, 5);
  });

  it('DWG', async () => {
    const res = await parseDwg(writeDwgR2000(edited()), 'r.dwg');
    const ins = res.doc.entities.find((e): e is InsertEntity => e.type === 'insert')!;
    expectText(attText(res.doc, ins), 60, 60, 0, 5);
  });

  it('DWG opened, moved, saved as DXF and reopened', async () => {
    const bytes = writeDwgR2000(loadDoc());
    await keepFixture('rumnummer-attrib.dwg', bytes);
    const res = await parseDwg(bytes, 's.dwg');
    let doc = res.doc;
    const id = insertOf(doc).id;
    expectText(attText(doc, insertOf(doc, id)), 40, 50, 90, 5);
    doc = run(doc, 'MOVE', [id], [{ x: 0, y: 0 }, { x: 0, y: 30 }]);
    const back = parseDxf(writeDxf(doc), 's.dxf');
    expectText(attText(back, insertOf(back)), 40, 80, 90, 5);
  });
});
