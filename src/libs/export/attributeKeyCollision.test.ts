import { describe, expect, it } from 'vitest';
import type { CadDocument, CadEntity, InsertEntity } from '@core/index';
import { applyInsertAttributeValues, attributeDefKeys, buildBom, getInsertAttributeRows, resolveInsertEntities } from '@core/index';
import { parseDxfBytesWithStats } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { parseDwg } from '@dwg/reader';
import { findTextMatches } from '../../components/Wave1ToolPanels';
import { serializeDrawingDwg } from './drawingDwg';
import { deserializeProject, serializeProject } from './projectIO';

/**
 * A real field name that looks like Desk2D's key for a repeated field (`POS (2)` next to three `POS`) must never share
 * that key: every field keeps its own value through open → save → open → save in DXF, DWG and .f2d. Synthetic files.
 */

const enc = new TextEncoder();
type Pair = [number, string | number];
const dxf = (...sections: Pair[][]) =>
  [...sections.flat(), [0, 'EOF'] as Pair].map(([c, v]) => `${c}\n${v}`).join('\n') + '\n';
const header: Pair[] = [[0, 'SECTION'], [2, 'HEADER'], [9, '$ACADVER'], [1, 'AC1027'], [9, '$INSUNITS'], [70, 4], [0, 'ENDSEC']];
const attdef = (tag: string, y: number): Pair[] => [
  [0, 'ATTDEF'], [8, '0'], [10, 0], [20, y], [30, 0], [40, 2.5], [1, '-'], [3, tag], [2, tag], [70, 0],
];
const attrib = (tag: string, text: string, y: number): Pair[] => [
  [0, 'ATTRIB'], [8, '0'], [10, 0], [20, y], [30, 0], [40, 2.5], [1, text], [2, tag], [70, 0],
];
type Field = [tag: string, value: string, y: number];
/** One block with the given ATTDEFs (none when `defs` is false) and one copy with the given ATTRIBs. */
function drawing(fields: Field[], defs = true): string {
  return dxf(
    header,
    [[0, 'SECTION'], [2, 'BLOCKS'],
      [0, 'BLOCK'], [8, '0'], [2, 'K'], [70, 2], [10, 0], [20, 0], [30, 0], [3, 'K'],
      [0, 'LINE'], [8, '0'], [10, 0], [20, 0], [30, 0], [11, 10], [21, 0], [31, 0],
      ...(defs ? fields.flatMap(([tag, , y]) => attdef(tag, y)) : []),
      [0, 'ENDBLK'], [8, '0'],
      [0, 'ENDSEC']],
    [[0, 'SECTION'], [2, 'ENTITIES'],
      [0, 'INSERT'], [8, '0'], [66, 1], [2, 'K'], [10, 0], [20, 0], [30, 0],
      ...fields.flatMap(([tag, value, y]) => attrib(tag, value, y)),
      [0, 'SEQEND'], [8, '0'],
      [0, 'ENDSEC']],
  );
}

const openDxf = (text: string) => parseDxfBytesWithStats(enc.encode(text), 'k.dxf').doc;
const viaDxf = (doc: CadDocument) => openDxf(writeDxf(doc));
const viaDwg = async (doc: CadDocument) => (await parseDwg(serializeDrawingDwg(doc).bytes, 'k.dwg')).doc;
const viaF2d = (doc: CadDocument) => deserializeProject(serializeProject(doc));
const copyOf = (doc: CadDocument) => doc.entities.find((e): e is InsertEntity => e.type === 'insert' && e.blockName === 'K')!;

/** What the drawing shows of the copy: [text, y] per drawn attribute, in draw order. */
function shown(doc: CadDocument): Array<[string, number]> {
  const ins = copyOf(doc);
  return resolveInsertEntities(ins, doc)
    .filter((t): t is Extract<CadEntity, { type: 'text' }> => t.type === 'text' && t.id.startsWith(`${ins.id}_att_`) && t.visible !== false)
    .map(t => [t.text, Number(t.position.y.toFixed(4))]);
}
/** The ATTRIBs a saved DXF holds: `TAG=value`, in file order. */
function attribs(text: string): string[] {
  const lines = text.split(/\r?\n/);
  const out: string[] = [];
  let cur: { tag?: string; value?: string } | null = null;
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = Number(lines[i].trim());
    const value = lines[i + 1];
    if (code === 0) {
      if (cur) out.push(`${cur.tag}=${cur.value}`);
      cur = value.trim() === 'ATTRIB' ? {} : null;
    } else if (cur && code === 2) cur.tag = value;
    else if (cur && code === 1) cur.value = value;
  }
  return out;
}
/** Every key on the copy that is not the tag itself (a repeated field) must differ from every real field name. */
function keysClearOfNames(doc: CadDocument) {
  const ins = copyOf(doc);
  const tags = ins.attributeTags ?? {};
  const names = new Set([...(doc.blocks.K.attDefs ?? []).map(d => d.tag), ...Object.keys(ins.attributes ?? {}).map(k => tags[k] ?? k)]);
  for (const k of Object.keys(ins.attributes ?? {})) if (Object.prototype.hasOwnProperty.call(tags, k)) expect(names.has(k), k).toBe(false);
  for (const { key, def } of attributeDefKeys(doc.blocks.K.attDefs)) if (key !== def.tag) expect(names.has(key), key).toBe(false);
}

const CASES: Array<{ name: string; fields: Field[]; defs?: boolean }> = [
  { name: 'A: three POS and a real "POS (2)"', fields: [['POS', 'a', 10], ['POS', 'b', 20], ['POS', 'c', 30], ['POS (2)', 'd', 40]] },
  { name: 'B: "POS (2)" before POS', fields: [['POS (2)', 'd', 10], ['POS', 'a', 20], ['POS', 'b', 30]] },
  { name: 'C: only "POS (2)"', fields: [['POS (2)', 'z', 10]] },
  { name: 'D: "POS (2)" twice', fields: [['POS (2)', 'x', 10], ['POS (2)', 'y', 20]] },
  { name: 'E: no ATTDEF in the block', fields: [['POS', 'a', 10], ['POS', 'b', 20], ['POS (2)', 'c', 30]], defs: false },
];

describe('a real field name that looks like the key of a repeated field', () => {
  for (const c of CASES) {
    describe(c.name, () => {
      const file = drawing(c.fields, c.defs !== false);
      const expectAttribs = c.fields.map(([tag, value]) => `${tag}=${value}`);
      const expectShown = c.fields.map(([, value, y]) => [value, y] as [string, number]);
      const opened = openDxf(file);

      it('opens with every value once, at its own place', () => {
        expect(attribs(file)).toEqual(expectAttribs);
        expect(shown(opened)).toEqual(expectShown);
        keysClearOfNames(opened);
        // The readers and attributeDefKeys give the same key to the same field.
        if (c.defs !== false) expect(Object.keys(copyOf(opened).attributes ?? {})).toEqual(attributeDefKeys(opened.blocks.K.attDefs).map(k => k.key));
      });

      it('DXF: open → save → open → save keeps count, names, values and place', () => {
        const s1 = writeDxf(opened);
        expect(attribs(s1)).toEqual(expectAttribs);
        const once = openDxf(s1);
        expect(shown(once)).toEqual(expectShown);
        keysClearOfNames(once);
        const s2 = writeDxf(once);
        expect(attribs(s2)).toEqual(expectAttribs);
        expect(shown(openDxf(s2))).toEqual(expectShown);
      });

      it('DWG: open → save → open → save keeps count, names (also with a space), values and place', async () => {
        const once = await viaDwg(opened);
        expect(shown(once)).toEqual(expectShown);
        expect(attribs(writeDxf(once))).toEqual(expectAttribs);
        keysClearOfNames(once);
        const twice = await viaDwg(once);
        expect(shown(twice)).toEqual(expectShown);
        expect(attribs(writeDxf(twice))).toEqual(expectAttribs);
        if (c.defs !== false) expect((twice.blocks.K.attDefs ?? []).map(d => d.tag)).toEqual(c.fields.map(([tag]) => tag));
      }, 60000);

      it('.f2d: open → save → open → save keeps count, names, values and place', () => {
        const once = viaF2d(opened);
        expect(shown(once)).toEqual(expectShown);
        expect(copyOf(once)).toEqual(copyOf(opened));
        const twice = viaF2d(once);
        expect(copyOf(twice)).toEqual(copyOf(opened));
        expect(attribs(writeDxf(twice))).toEqual(expectAttribs);
      });
    });
  }

  it('G: Properties/ATTEDIT, FIND and the parts list show each field once with its real name', () => {
    const doc = openDxf(drawing(CASES[0].fields));
    const ins = copyOf(doc);
    const rows = getInsertAttributeRows(ins, doc);
    expect(rows.map(r => [r.name, r.value])).toEqual([['POS', 'a'], ['POS', 'b'], ['POS', 'c'], ['POS (2)', 'd']]);
    // Editing the fourth field changes d only.
    const edited = applyInsertAttributeValues(ins, doc.blocks.K, { [rows[3].tag]: 'e' });
    const editedDoc = { ...doc, entities: doc.entities.map(e => (e.id === ins.id ? edited : e)) };
    expect(shown(editedDoc).map(r => r[0])).toEqual(['a', 'b', 'c', 'e']);
    expect(attribs(writeDxf(editedDoc))).toEqual(['POS=a', 'POS=b', 'POS=c', 'POS (2)=e']);
    expect(findTextMatches(doc, 'b', true)).toHaveLength(1);
    expect(findTextMatches(doc, 'd', true)).toHaveLength(1);
    const bom = buildBom(doc);
    const cols = bom.columns.filter(col => col.kind === 'attribute');
    expect(cols.map(col => col.label)).toEqual(['POS', 'POS', 'POS', 'POS (2)']);
    expect(cols.map(col => bom.rows[0].values[col.key])).toEqual(['a', 'b', 'c', 'd']);
  });
});

describe('.f2d files saved before this change', () => {
  const block = (tags: string[]) => ({
    name: 'K', basePoint: { x: 0, y: 0 }, entities: [],
    attDefs: tags.map((tag, i) => ({ tag, prompt: tag, defaultValue: '-', position: { x: 0, y: 10 * (i + 1) }, height: 2.5, rotation: 0 })),
  });
  const f2d = (tags: string[], ins: Partial<InsertEntity>) => {
    const doc = openDxf(drawing([]));
    const copy: InsertEntity = { id: 'k1', type: 'insert', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true,
      blockName: 'K', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, ...ins } as InsertEntity;
    return serializeProject({ ...doc, blocks: { ...doc.blocks, K: block(tags) as CadDocument['blocks'][string] }, entities: [copy] });
  };

  it('saved by udvikling with the keys `TAG (n)`: the A file as udvikling saved it', () => {
    const doc = deserializeProject(f2d(['POS', 'POS', 'POS', 'POS (2)'], {
      exactAttributes: true,
      attributes: { POS: 'a', 'POS (2)': 'b', 'POS (3)': 'c', 'POS (2) (2)': 'd' },
      attributeTags: { 'POS (2)': 'POS', 'POS (3)': 'POS', 'POS (2) (2)': 'POS (2)' },
    }));
    expect(shown(doc)).toEqual([['a', 10], ['b', 20], ['c', 30], ['d', 40]]);
    expect(attribs(writeDxf(doc))).toEqual(['POS=a', 'POS=b', 'POS=c', 'POS (2)=d']);
    keysClearOfNames(doc);
    expect(copyOf(viaF2d(doc))).toEqual(copyOf(doc));
  });

  it('saved by udvikling: an opened copy with two POS, and a copy made in Desk2D', () => {
    const opened = deserializeProject(f2d(['POS', 'POS'], { exactAttributes: true, attributes: { POS: 'left', 'POS (2)': 'right' }, attributeTags: { 'POS (2)': 'POS' } }));
    expect(shown(opened)).toEqual([['left', 10], ['right', 20]]);
    expect(attribs(writeDxf(opened))).toEqual(['POS=left', 'POS=right']);
    const made = deserializeProject(f2d(['POS', 'POS'], { attributes: { POS: 'x', 'POS (2)': 'y' } }));
    expect(shown(made)).toEqual([['x', 10], ['y', 20]]);
    expect(attribs(writeDxf(made))).toEqual(['POS=x', 'POS=y']);
    expect(getInsertAttributeRows(copyOf(made), made).map(r => [r.name, r.value, r.missing])).toEqual([['POS', 'x', false], ['POS', 'y', false]]);
  });

  it('beta.37 and older (keys are the tags): read as before, also a real field "POS (2)"', () => {
    const plain = deserializeProject(f2d(['POS', 'TYPE'], { attributes: { POS: 'x' } }));
    expect(shown(plain)).toEqual([['x', 10], ['-', 20]]);
    expect(copyOf(plain).attributes).toEqual({ POS: 'x' });
    const real = deserializeProject(f2d(['POS', 'POS (2)'], { attributes: { POS: 'p', 'POS (2)': 'z' } }));
    expect(shown(real)).toEqual([['p', 10], ['z', 20]]);
    expect(attribs(writeDxf(real))).toEqual(['POS=p', 'POS (2)=z']);
    const none = deserializeProject(f2d(['POS'], {}));
    expect(shown(none)).toEqual([['-', 10]]);
  });
});
