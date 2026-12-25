import { describe, expect, it } from 'vitest';
import {
  burstBlockInsert,
  createBlankDocument,
  explodeEntity,
  makeBaseProps,
  type BlockDefinition,
  type CadDocument,
  type CadEntity,
  type InsertEntity,
} from '@core/index';
import { commandHistoryLine } from '@core/commandDisplay';
import { SUPPORTED_APP_LANGUAGES, loadAppLanguage } from '@core/i18n';
import { parseDxf } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { runAutoLisp } from '@scripting/index';
import { handleCommandInput, startCommand } from './commandRunner';

/**
 * explode-et-niveau-01: EXPLODE breaks a block up one level. A nested block stays a block (an INSERT with the combined
 * position, scale and rotation); only a nested block that no INSERT can show (skewed by different X and Y scales
 * with rotation) is broken up further. Whatever EXPLODE does, the drawing looks exactly as before: every number of
 * the fully resolved geometry before and after is compared, at most 1e-6 apart. Synthetic drawings made here.
 */

const DEG = Math.PI / 180;
const TOL = 1e-6;

function blankDoc(): CadDocument {
  const doc = createBlankDocument('explode-one-level', 'mm');
  doc.layers.push(
    { name: 'A', color: '#ff0000', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true },
    { name: 'B', color: '#00ff00', linetype: 'DASHED', lineweight: 0.35, visible: true, frozen: false, locked: false, printable: true },
  );
  return doc;
}

function base(doc: CadDocument, id: string, layer = '0'): Omit<CadEntity, 'type'> {
  return { ...makeBaseProps(doc), id, layer, color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1 } as Omit<CadEntity, 'type'>;
}

function insert(doc: CadDocument, id: string, blockName: string, x: number, y: number, sx = 1, sy = 1, rotDeg = 0, extra: Partial<InsertEntity> = {}): InsertEntity {
  return { ...base(doc, id), type: 'insert', blockName, position: { x, y }, scaleX: sx, scaleY: sy, rotation: rotDeg * DEG, ...extra } as InsertEntity;
}

/** Inner block I: a line, an arc, a text, a ByBlock circle, and an attribute field POS. Base point (1,2). */
function addInner(doc: CadDocument, name = 'I'): BlockDefinition {
  const block: BlockDefinition = {
    name,
    basePoint: { x: 1, y: 2 },
    entities: [
      { ...base(doc, `${name}_l`), type: 'line', p1: { x: 1, y: 2 }, p2: { x: 6, y: 2 } } as CadEntity,
      { ...base(doc, `${name}_a`), type: 'arc', center: { x: 3, y: 4 }, radius: 1.5, startAngle: 0, endAngle: Math.PI / 2 } as CadEntity,
      { ...base(doc, `${name}_t`), type: 'text', position: { x: 2, y: 5 }, text: 'IN', height: 1, rotation: 10 * DEG, align: 'left' } as CadEntity,
      { ...base(doc, `${name}_c`), type: 'circle', center: { x: 4, y: 3 }, radius: 0.5, color: 'BYBLOCK', linetype: 'BYBLOCK' as never } as CadEntity,
    ],
    attDefs: [{ tag: 'POS', prompt: 'Pos?', defaultValue: '0', position: { x: 0, y: -1 }, height: 0.8 }],
  };
  doc.blocks[name] = block;
  return block;
}

/** Outer block Y: a rectangle, a circle on layer B, a ByBlock line, the inner block (on layer 0, ByBlock colour), field NR. */
function addOuter(doc: CadDocument, inner: Partial<InsertEntity> & { sx?: number; sy?: number; rot?: number } = {}, name = 'Y', innerName = 'I'): BlockDefinition {
  const { sx = 1, sy = 1, rot = 0, ...rest } = inner;
  const block: BlockDefinition = {
    name,
    basePoint: { x: 0, y: 0 },
    entities: [
      { ...base(doc, `${name}_r`), type: 'polyline', closed: true, vertices: [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 10 }, { x: 0, y: 10 }] } as CadEntity,
      { ...base(doc, `${name}_c`, 'B'), type: 'circle', center: { x: 15, y: 5 }, radius: 2 } as CadEntity,
      { ...base(doc, `${name}_bl`), type: 'line', p1: { x: 0, y: 12 }, p2: { x: 20, y: 12 }, color: 'BYBLOCK', linetype: 'BYBLOCK' as never } as CadEntity,
      { ...insert(doc, `${name}_in`, innerName, 5, 3, sx, sy, rot, { attributes: { POS: '7' }, color: 'BYBLOCK', linetype: 'BYBLOCK' as never }), ...rest },
    ],
    attDefs: [{ tag: 'NR', prompt: 'Nr?', defaultValue: '1', position: { x: 2, y: -2 }, height: 1 }],
  };
  doc.blocks[name] = block;
  return block;
}

function outerInsert(doc: CadDocument, sx = 1, sy = 1, rotDeg = 0, extra: Partial<InsertEntity> = {}): InsertEntity {
  return insert(doc, 'outer', 'Y', 50, 40, sx, sy, rotDeg, { layer: 'A', color: '#3366ff', linetype: 'DASHED', attributes: { NR: '42' }, ...extra });
}

/** Run EXPLODE on the given objects the way the user does (objects selected first). */
function explode(doc: CadDocument, ids: string[]) {
  const res = startCommand('EXPLODE', doc, new Set(ids));
  expect(res.docPatch).toBeTypeOf('function');
  return { res, next: res.docPatch!(doc) };
}

/** The drawn geometry: blocks fully resolved (as today's full explosion), all other objects as they are. */
function drawn(doc: CadDocument, entities: readonly CadEntity[]): CadEntity[] {
  return entities.flatMap((e) => (e.type === 'insert' ? drawn(doc, explodeEntity(e, doc) ?? []) : [e]));
}

const ANGLE_KEY = /angle|rotation/i;
const IGNORED = new Set(['id', 'dxfHandle']);
function sameGeometry(a: unknown, b: unknown, path: string, out: string[]): void {
  if (out.length > 5) return;
  if (typeof a === 'number' && typeof b === 'number') {
    let d = Math.abs(a - b);
    if (ANGLE_KEY.test(path)) d = Math.min(d, Math.abs(d - 2 * Math.PI));
    if (!(d <= TOL)) out.push(`${path}: ${a} vs ${b}`);
    return;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) { out.push(`${path}: length ${a.length} vs ${b.length}`); return; }
    a.forEach((x, i) => sameGeometry(x, b[i], `${path}[${i}]`, out));
    return;
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const k of keys) {
      if (IGNORED.has(k)) continue;
      const va = (a as Record<string, unknown>)[k];
      const vb = (b as Record<string, unknown>)[k];
      if (va === undefined && vb === undefined) continue;
      sameGeometry(va, vb, `${path}.${k}`, out);
    }
    return;
  }
  if (a !== b) out.push(`${path}: ${JSON.stringify(a)} vs ${JSON.stringify(b)}`);
}

function expectSameDrawing(doc: CadDocument, before: readonly CadEntity[], after: readonly CadEntity[]) {
  const errors: string[] = [];
  sameGeometry(drawn(doc, before), drawn(doc, after), 'drawn', errors);
  expect(errors).toEqual([]);
}

/** As `drawn`, in a fixed order: EXPLODE adds its objects at the end of the drawing (as before), so after several steps the order differs. */
function drawnUnordered(doc: CadDocument, entities: readonly CadEntity[]): CadEntity[] {
  const key = (e: CadEntity) => JSON.stringify(e, (k, v) => (k === 'id' ? undefined : typeof v === 'number' ? Math.round(v * 1e4) / 1e4 : v));
  return drawn(doc, entities).map((e) => [key(e), e] as const).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).map(([, e]) => e);
}

const inserts = (es: readonly CadEntity[]) => es.filter((e): e is InsertEntity => e.type === 'insert');
const added = (doc: CadDocument, next: CadDocument) => next.entities.filter((e) => !doc.entities.some((o) => o.id === e.id));

describe('EXPLODE one level at a time (explode-et-niveau-01)', () => {
  const CASES: Array<{ name: string; outer: [number, number, number]; inner: { sx?: number; sy?: number; rot?: number }; keeps: boolean }> = [
    { name: 'scale 1', outer: [1, 1, 0], inner: {}, keeps: true },
    { name: 'uniform scale 2', outer: [2, 2, 0], inner: { sx: 1.5, sy: 1.5 }, keeps: true },
    { name: 'different X and Y scales (2,1), inner not turned', outer: [2, 1, 0], inner: { sx: 1, sy: 3 }, keeps: true },
    { name: 'different scales, inner turned 90°', outer: [2, 1, 0], inner: { rot: 90 }, keeps: true },
    { name: 'mirrored (-1,1)', outer: [-1, 1, 0], inner: {}, keeps: true },
    { name: 'mirrored inner (1,-1) in a turned outer', outer: [1, 1, 30], inner: { sx: 1, sy: -1, rot: 20 }, keeps: true },
    { name: 'turned 30° holding a block turned 45°', outer: [1, 1, 30], inner: { rot: 45 }, keeps: true },
    { name: 'combined (-2,2) 30° holding (1,-1) 20°', outer: [-2, 2, 30], inner: { sx: 1, sy: -1, rot: 20 }, keeps: true },
    { name: 'skewed: (2,1) holding a block turned 30°', outer: [2, 1, 0], inner: { rot: 30 }, keeps: false },
    { name: 'skewed: (1,3) turned 10° holding (2,1) turned 25°', outer: [1, 3, 10], inner: { sx: 2, sy: 1, rot: 25 }, keeps: false },
  ];

  for (const c of CASES) {
    it(`${c.name}: ${c.keeps ? 'the nested block stays a block' : 'only the skewed nested block is broken up'} and the drawing looks the same`, () => {
      const doc = blankDoc();
      addInner(doc);
      addOuter(doc, c.inner);
      const outer = outerInsert(doc, ...c.outer);
      doc.entities = [outer];
      const { next } = explode(doc, ['outer']);
      const out = added(doc, next);
      expect(next.entities.some((e) => e.id === 'outer')).toBe(false);
      const nested = inserts(out);
      if (c.keeps) {
        expect(nested.map((n) => n.blockName)).toEqual(['I']);
        expect(nested[0].attributes).toEqual({ POS: '7' });
      } else {
        expect(nested).toEqual([]);
      }
      expectSameDrawing(doc, [outer], out);
      // Saved and opened again as DXF, the kept block still draws the same.
      if (c.keeps) {
        const reopened = parseDxf(writeDxf(next), 'one-level.dxf');
        expect(inserts(reopened.entities).map((n) => n.blockName)).toEqual(['I']);
      }
    });
  }

  it('skewed and plain nested blocks side by side: only the skewed one is broken up, and the message says so', () => {
    const doc = blankDoc();
    addInner(doc);
    addOuter(doc, { rot: 30 });
    doc.blocks.Y.entities.push(insert(doc, 'Y_plain', 'I', 12, 6, 1, 1, 90));
    const outer = outerInsert(doc, 2, 1, 0);
    doc.entities = [outer];
    const { res, next } = explode(doc, ['outer']);
    const out = added(doc, next);
    expect(inserts(out)).toHaveLength(1);
    expect(inserts(out)[0].rotation).toBeCloseTo(90 * DEG, 9);
    expect(res.logs?.slice(1)).toEqual([
      'EXPLODE: 1 nested block stays a block. Run EXPLODE on it to break it up further.',
      'EXPLODE: 1 nested block was broken up completely: with different X and Y scales and a rotation it cannot stay a block.',
    ]);
    expectSameDrawing(doc, [outer], out);
  });

  it('array items, grouped objects and an attached drawing inside the block are kept as today', () => {
    const doc = blankDoc();
    addInner(doc);
    const block = addOuter(doc);
    block.entities.push(
      { ...base(doc, 'arr1'), type: 'line', p1: { x: 0, y: 20 }, p2: { x: 4, y: 20 }, arrayMeta: { arrayId: 'A1', kind: 'rect', rows: 1, cols: 2, colSpacing: 6 } } as CadEntity,
      { ...base(doc, 'grp1'), type: 'circle', center: { x: 30, y: 5 }, radius: 1, groupId: 'G1' } as CadEntity,
      {
        ...base(doc, 'xr1'), type: 'xref', name: 'PLAN', fileName: 'plan.f2d', position: { x: 25, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0,
        entities: [{ ...base(doc, 'xr_l'), type: 'line', p1: { x: 0, y: 0 }, p2: { x: 3, y: 3 } } as CadEntity],
      } as CadEntity,
    );
    const outer = outerInsert(doc, -1, 2, 35);
    doc.entities = [outer];
    const out = added(doc, explode(doc, ['outer']).next);
    expect(out.find((e) => e.type === 'line' && e.arrayMeta)?.arrayMeta?.arrayId).toBe('A1');
    expect(out.find((e) => e.groupId === 'G1')).toBeDefined();
    expect(out.find((e) => e.type === 'xref')).toBeDefined();
    expectSameDrawing(doc, [outer], out);
  });

  it('composes position, scale and rotation as the outer block shows the nested one', () => {
    const doc = blankDoc();
    addInner(doc);
    addOuter(doc, { sx: 1, sy: 1, rot: 45 });
    const outer = outerInsert(doc, 2, 2, 30);
    doc.entities = [outer];
    const kept = inserts(added(doc, explode(doc, ['outer']).next))[0];
    // (5,3) in Y, scaled 2 and turned 30° about Y's base point, then moved to (50,40).
    expect(kept.position.x).toBeCloseTo(50 + 2 * (5 * Math.cos(30 * DEG) - 3 * Math.sin(30 * DEG)), 9);
    expect(kept.position.y).toBeCloseTo(40 + 2 * (5 * Math.sin(30 * DEG) + 3 * Math.cos(30 * DEG)), 9);
    expect(kept.scaleX).toBeCloseTo(2, 9);
    expect(kept.scaleY).toBeCloseTo(2, 9);
    expect(kept.rotation).toBeCloseTo(75 * DEG, 9);
  });

  it('a mirrored outer block gives a mirrored nested block with the same sign convention', () => {
    const doc = blankDoc();
    addInner(doc);
    addOuter(doc);
    const outer = outerInsert(doc, -1, 1, 0);
    doc.entities = [outer];
    const kept = inserts(added(doc, explode(doc, ['outer']).next))[0];
    expect(kept.scaleX).toBeCloseTo(-1, 9);
    expect(kept.scaleY).toBeCloseTo(1, 9);
    expect(kept.rotation).toBeCloseTo(0, 9);
  });

  it('three levels: each EXPLODE opens exactly one level, and the drawing never changes', () => {
    const doc = blankDoc();
    addInner(doc, 'C');
    addOuter(doc, { sx: 1, sy: 2, rot: 0 }, 'B2', 'C');
    doc.blocks.A3 = {
      name: 'A3',
      basePoint: { x: 2, y: 1 },
      entities: [
        { ...base(doc, 'a3_l'), type: 'line', p1: { x: 0, y: 0 }, p2: { x: 30, y: 0 } } as CadEntity,
        insert(doc, 'a3_b', 'B2', 4, 4, 1.5, 1.5, 15),
      ],
    };
    const top = insert(doc, 'top', 'A3', 10, 10, -1, 1, 60, { layer: 'A' });
    doc.entities = [top];
    const original = drawnUnordered(doc, [top]);

    const step1 = explode(doc, ['top']).next;
    const b = inserts(step1.entities);
    expect(b.map((e) => e.blockName)).toEqual(['B2']);
    const errors: string[] = [];
    sameGeometry(original, drawnUnordered(step1, step1.entities), 'step1', errors);

    const step2 = explode(step1, [b[0].id]).next;
    const c = inserts(step2.entities);
    expect(c.map((e) => e.blockName)).toEqual(['C']);
    sameGeometry(original, drawnUnordered(step2, step2.entities), 'step2', errors);

    const step3 = explode(step2, [c[0].id]).next;
    expect(inserts(step3.entities)).toEqual([]);
    sameGeometry(original, drawnUnordered(step3, step3.entities), 'step3', errors);
    expect(errors).toEqual([]);
  });

  it('layer 0 and ByBlock: loose objects and the nested block take the outer block’s layer, colour and linetype as today', () => {
    const doc = blankDoc();
    addInner(doc);
    addOuter(doc);
    const outer = outerInsert(doc);
    doc.entities = [outer];
    const out = added(doc, explode(doc, ['outer']).next);
    const kept = inserts(out)[0];
    expect(kept.layer).toBe('A');
    expect(kept.color).toBe('#3366ff');
    expect(kept.linetype).toBe('DASHED');
    const rect = out.find((e) => e.type === 'polyline')!;
    expect(rect.layer).toBe('A');
    expect(rect.color).toBe('BYLAYER');
    const onB = out.find((e) => e.type === 'circle')!;
    expect(onB.layer).toBe('B');
    const byBlockLine = out.find((e) => e.type === 'line')!;
    expect(byBlockLine.color).toBe('#3366ff');
    expect(byBlockLine.linetype).toBe('DASHED');
    // The nested block's own ByBlock circle shows the outer colour, exactly as before EXPLODE.
    const innerCircle = drawn(doc, [kept]).find((e) => e.type === 'circle')!;
    expect(innerCircle.color).toBe('#3366ff');
    expect(innerCircle.layer).toBe('A');
    expectSameDrawing(doc, [outer], out);
  });

  it('attributes: the outer value becomes text as today, the nested block keeps its own value and placed ATTRIB', () => {
    const doc = blankDoc();
    addInner(doc);
    addOuter(doc, {
      rot: 90,
      attributeOverrides: { POS: { position: { x: 6, y: 1 }, rotation: 20 * DEG, height: 0.6, align: 'right' } },
    });
    const outer = outerInsert(doc, -1.5, 1.5, 40);
    doc.entities = [outer];
    const out = added(doc, explode(doc, ['outer']).next);
    expect(out.filter((e) => e.type === 'text').map((e) => (e.type === 'text' ? e.text : ''))).toEqual(['42']);
    const kept = inserts(out)[0];
    expect(kept.attributes).toEqual({ POS: '7' });
    expect(drawn(doc, [kept]).some((e) => e.type === 'text' && e.text === '7')).toBe(true);
    expectSameDrawing(doc, [outer], out);
  });

  it('says what happened: objects made and nested blocks kept, in every language', async () => {
    const doc = blankDoc();
    addInner(doc);
    addOuter(doc);
    doc.blocks.Y.entities.push(insert(doc, 'Y_in2', 'I', 12, 6));
    const outer = outerInsert(doc);
    doc.entities = [outer];
    const { res } = explode(doc, ['outer']);
    expect(res.logs).toEqual([
      'EXPLODE: Exploded 1 object(s) into 6 entities.',
      'EXPLODE: 2 nested blocks stay blocks. Run EXPLODE on them to break them up further.',
    ]);
    const skewDoc = blankDoc();
    addInner(skewDoc);
    addOuter(skewDoc, { rot: 30 });
    skewDoc.entities = [outerInsert(skewDoc, 2, 1, 0)];
    const skew = explode(skewDoc, ['outer']).res;
    expect(skew.logs).toEqual([
      expect.stringMatching(/^EXPLODE: Exploded 1 object\(s\) into \d+ entities\.$/),
      'EXPLODE: 1 nested block was broken up completely: with different X and Y scales and a rotation it cannot stay a block.',
    ]);
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      if (lang === 'en') continue;
      await loadAppLanguage(lang);
      for (const line of [...res.logs!, ...skew.logs!]) {
        const shown = commandHistoryLine(line, lang);
        expect(shown, `${lang}: ${line}`).not.toBe(line);
      }
    }
  });

  it('dynamic outer and nested blocks keep their look; the nested one keeps its dynamic values', () => {
    const doc = blankDoc();
    const inner = addInner(doc);
    inner.dynamicParams = [{ id: 'vis', kind: 'visibility', name: 'Vis', position: { x: 0, y: 0 }, states: { Full: [0, 1, 2, 3], Line: [0] } }];
    const outerBlock = addOuter(doc, { dynamicValues: { visibilityState: 'Line', flipX: true } });
    outerBlock.dynamicParams = [{ id: 'flip', kind: 'flip', name: 'Flip', position: { x: 10, y: 0 }, axis: 'x' }];
    const outer = outerInsert(doc, 1, 1, 15, { dynamicValues: { flipX: true, extraRotation: 10 * DEG } });
    doc.entities = [outer];
    const out = added(doc, explode(doc, ['outer']).next);
    const kept = inserts(out)[0];
    expect(kept.dynamicValues?.visibilityState).toBe('Line');
    expectSameDrawing(doc, [outer], out);
  });

  it('a clipped outer block and a clipped nested block lose no geometry and show nothing new', () => {
    const doc = blankDoc();
    addInner(doc);
    addOuter(doc, { clipPolygon: [{ x: 4, y: 1 }, { x: 8, y: 1 }, { x: 8, y: 6 }, { x: 4, y: 6 }] });
    const outer = outerInsert(doc, 1, 1, 20, { clipPolygon: [{ x: 40, y: 30 }, { x: 64, y: 30 }, { x: 64, y: 60 }, { x: 40, y: 60 }] });
    doc.entities = [outer];
    const out = added(doc, explode(doc, ['outer']).next);
    expectSameDrawing(doc, [outer], out);

    const unclipped = blankDoc();
    addInner(unclipped);
    addOuter(unclipped, { clipPolygon: [{ x: 4, y: 1 }, { x: 8, y: 1 }, { x: 8, y: 6 }, { x: 4, y: 6 }] });
    const plain = outerInsert(unclipped, 2, 2, 20);
    unclipped.entities = [plain];
    const kept = inserts(added(unclipped, explode(unclipped, ['outer']).next));
    expect(kept).toHaveLength(1);
    expect(kept[0].clipPolygon).toHaveLength(4);
    expectSameDrawing(unclipped, [plain], added(unclipped, explode(unclipped, ['outer']).next));
  });

  it('several selected blocks explode one level in one step, and one Ctrl+Z (one undo step) brings all back', () => {
    const doc = blankDoc();
    addInner(doc);
    addOuter(doc);
    const a = outerInsert(doc);
    const b = { ...outerInsert(doc, 1, 1, 90), id: 'outer2', position: { x: 200, y: 0 } };
    const line = { ...base(doc, 'loose'), type: 'line', p1: { x: 0, y: 0 }, p2: { x: 1, y: 1 } } as CadEntity;
    doc.entities = [a, b, line];
    const { res, next } = explode(doc, ['outer', 'outer2']);
    expect(res.pushUndo).toBe(true);
    expect(inserts(next.entities).map((e) => e.blockName)).toEqual(['I', 'I']);
    expect(next.entities.some((e) => e.id === 'loose')).toBe(true);
    // Each copy: rectangle, circle, ByBlock line, the nested INSERT and the text of NR.
    expect(res.logs?.[0]).toBe('EXPLODE: Exploded 2 object(s) into 10 entities.');
  });

  it('picking a block at the EXPLODE prompt also opens one level', () => {
    const doc = blankDoc();
    addInner(doc);
    addOuter(doc);
    const outer = outerInsert(doc);
    doc.entities = [outer];
    const st = startCommand('EXPLODE', doc, new Set()).nextState!;
    const picked = handleCommandInput(st, 'ALL', doc, null, 0);
    const next = picked.docPatch ? picked.docPatch(doc) : doc;
    expect(inserts(next.entities).map((e) => e.blockName)).toEqual(['I']);
  });

  it('LISP (command "EXPLODE" …) follows the command: one level', () => {
    const doc = blankDoc();
    addInner(doc);
    addOuter(doc);
    doc.entities = [outerInsert(doc)];
    const res = runAutoLisp('(command "EXPLODE" (entlast) "")', doc);
    expect(inserts(res.doc.entities).map((e) => e.blockName)).toEqual(['I']);
  });

  it('full break-up stays unchanged for the callers that need loose geometry (explodeEntity, BURST)', () => {
    const doc = blankDoc();
    addInner(doc);
    addOuter(doc);
    const outer = outerInsert(doc);
    doc.entities = [outer];
    expect(inserts(explodeEntity(outer, doc) ?? [])).toEqual([]);
    expect(inserts(burstBlockInsert(outer, doc))).toEqual([]);
  });
});
