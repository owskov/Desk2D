import { describe, expect, it } from 'vitest';
import type { CadDocument, CadEntity, InsertEntity, TextEntity } from '@core/index';
import {
  applyInsertAttributeValues,
  attributeDefaultValues,
  attributeDefKeys,
  attributeKey,
  buildBom,
  cloneEntity,
  cloneEntitySetWithRemap,
  createDefaultLayouts,
  createLiveWorksheet,
  dataExtractionToCsv,
  enterBlockEditorSession,
  explodeEntity,
  extractDrawingData,
  getInsertAttributeRows,
  makeBaseProps,
  planAttributeSync,
  removeAttributeDefFromBlock,
  resolveBlockAttributeTexts,
  resolveInsertEntities,
  saveBlockEditorSession,
  syncBlockAttributes,
  syncInsertAttributes,
  translateEntity,
} from '@core/index';
import { affectsLayout } from '@agent/layoutReview';
import { parseDxfBytesWithStats } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { parseDwg } from '@dwg/reader';
import { findTextMatches, replaceAllTextMatches, replaceSingleTextMatch } from '../../components/Wave1ToolPanels';
import { serializeDrawingDwg } from './drawingDwg';
import { collectPdfCjkTexts, summarizePdfExportSimplifications } from './multiPagePdf';
import { deserializeProject, serializeProject } from './projectIO';

/**
 * Block attributes all the way through open, show, edit, save and reopen (facit in the task report):
 * two ATTRIBs with the same tag on one copy, an attribute without a field in the block, a copy without ATTRIBs and a
 * constant field. DXF and DWG, two saves in a row, and .f2d.
 */

const enc = new TextEncoder();
/** Keys of the second PART and the second POS on one copy. */
const PART2 = attributeKey('PART', 2);
const POS2 = attributeKey('POS', 2);
type Pair = [number, string | number];
const dxf = (...sections: Pair[][]) =>
  [...sections.flat(), [0, 'EOF'] as Pair].map(([c, v]) => `${c}\n${v}`).join('\n') + '\n';
const header: Pair[] = [[0, 'SECTION'], [2, 'HEADER'], [9, '$ACADVER'], [1, 'AC1027'], [9, '$INSUNITS'], [70, 4], [0, 'ENDSEC']];
const attdef = (tag: string, value: string, x: number, y: number, flags = 0): Pair[] => [
  [0, 'ATTDEF'], [8, '0'], [10, x], [20, y], [30, 0], [40, 2.5], [1, value], [3, tag], [2, tag], [70, flags],
];
const block = (name: string, ...body: Pair[][]): Pair[] => [
  [0, 'BLOCK'], [8, '0'], [2, name], [70, 2], [10, 0], [20, 0], [30, 0], [3, name],
  [0, 'LINE'], [8, '0'], [10, 0], [20, 0], [30, 0], [11, 10], [21, 0], [31, 0],
  ...body.flat(),
  [0, 'ENDBLK'], [8, '0'],
];
const attrib = (tag: string, text: string, x: number, y: number): Pair[] => [
  [0, 'ATTRIB'], [8, '0'], [10, x], [20, y], [30, 0], [40, 2.5], [1, text], [2, tag], [70, 0],
];
const insert = (name: string, x: number, y: number, attribs: Pair[][], ins: Pair[] = []): Pair[] => [
  [0, 'INSERT'], [8, '0'], ...(attribs.length ? [[66, 1] as Pair] : []), [2, name], [10, x], [20, y], [30, 0], ...ins,
  ...attribs.flat(), ...(attribs.length ? [[0, 'SEQEND'], [8, '0']] as Pair[] : []),
];

function drawing(): string {
  return dxf(
    header,
    [[0, 'SECTION'], [2, 'BLOCKS'],
      // One field PART, a constant field and a second field TYPE.
      ...block('PART', attdef('PART', '?', 0, 2), attdef('MAKER', 'Desk2D A/S', 0, -2, 2), attdef('TYPE', 'std', 0, -5)),
      // Two fields with the same tag.
      ...block('TWIN', attdef('POS', '-', 0, 2), attdef('POS', '-', 0, -2)),
      // A block in a block: its copy has the same tag twice.
      ...block('OUTER', insert('PART', 5, 5, [attrib('PART', 'inner-1', 5, 7), attrib('PART', 'inner-2', 5, 3)])),
      [0, 'ENDSEC']],
    [[0, 'SECTION'], [2, 'ENTITIES'],
      // F1: the same tag twice, and an attribute without a field.
      ...insert('PART', 100, 50, [attrib('PART', 'A', 100, 52), attrib('PART', 'B', 100, 49), attrib('NOTE', 'Kontrol 24-12', 100, 44)]),
      // F3: mirrored and rotated copies.
      ...insert('PART', 200, 50, [attrib('PART', 'M1', 196, 52), attrib('PART', 'M2', 196, 49)], [[41, -1], [42, 1], [43, 1]]),
      ...insert('PART', 300, 50, [attrib('PART', 'R1', 300, 52), attrib('PART', 'R2', 300, 49)], [[50, 30]]),
      // F2: two fields with the same tag.
      ...insert('TWIN', 400, 50, [attrib('POS', 'left', 400, 52), attrib('POS', 'right', 400, 48)]),
      // F5: an opened copy without ATTRIBs.
      ...insert('PART', 500, 50, []),
      ...insert('OUTER', 600, 50, []),
      [0, 'ENDSEC']],
  );
}

const openDxf = (text: string) => parseDxfBytesWithStats(enc.encode(text), 'attr.dxf').doc;
const viaDxf = (doc: CadDocument) => openDxf(writeDxf(doc));
const viaDwg = async (doc: CadDocument) => (await parseDwg(serializeDrawingDwg(doc).bytes, 'attr.dwg')).doc;
const viaF2d = (doc: CadDocument) => deserializeProject(serializeProject(doc));

const inserts = (ents: readonly CadEntity[], name?: string) =>
  ents.filter((e): e is InsertEntity => e.type === 'insert' && (!name || e.blockName === name));
/** What the drawing shows of each copy's attributes: [tag-or-key, text, x, y] per visible text, model and blocks. */
function shown(doc: CadDocument) {
  const out: Record<string, Array<[string, string, number, number]>> = {};
  const list = (owner: string, ents: readonly CadEntity[]) => {
    const seen: Record<string, number> = {};
    inserts(ents).forEach(e => {
    const i = (seen[e.blockName] = (seen[e.blockName] ?? -1) + 1);
    out[`${owner}:${e.blockName}#${i}`] = resolveInsertEntities(e, doc)
      .filter(t => t.type === 'text' && t.id.startsWith(`${e.id}_att_`) && t.visible !== false)
      .map(t => t.type === 'text' ? [t.id.slice(e.id.length + 5), t.text, Number(t.position.x.toFixed(4)), Number(t.position.y.toFixed(4))] as [string, string, number, number] : ['', '', 0, 0]);
    });
  };
  list('model', doc.entities);
  for (const [name, b] of Object.entries(doc.blocks)) list(name, b.entities);
  return out;
}
const attribCount = (text: string) => (text.match(/\n0\nATTRIB\n/g) ?? []).length;

describe('block attributes through open, show, edit, save and reopen', () => {
  const opened = openDxf(drawing());
  const before = shown(opened);

  it('F1/F2: the same tag twice on one copy keeps both values, in file order', () => {
    const [a] = inserts(opened.entities, 'PART');
    expect(a.attributes).toEqual({ PART: 'A', [PART2]: 'B', NOTE: 'Kontrol 24-12' });
    expect(a.attributeTags).toEqual({ [PART2]: 'PART' });
    expect(before['model:PART#0'].map(r => r[1])).toEqual(['A', 'Desk2D A/S', 'B', 'Kontrol 24-12']);
    const [twin] = inserts(opened.entities, 'TWIN');
    expect(before['model:TWIN#0']).toEqual([['POS', 'left', 400, 52], [POS2, 'right', 400, 48]]);
    expect(twin.attributeTags).toEqual({ [POS2]: 'POS' });
    expect(before['OUTER:PART#0'].map(r => r[1])).toEqual(['inner-1', 'Desk2D A/S', 'inner-2']);
  });

  it('F4/F7: an attribute without a field is shown; a constant field is shown on every copy', () => {
    expect(before['model:PART#0'].find(r => r[0] === 'NOTE')).toEqual(['NOTE', 'Kontrol 24-12', 100, 44]);
    expect(opened.blocks.PART.attDefs?.find(d => d.tag === 'MAKER')?.constant).toBe(true);
    for (const k of ['model:PART#0', 'model:PART#1', 'model:PART#2', 'model:PART#3']) {
      expect(before[k].filter(r => r[1] === 'Desk2D A/S')).toHaveLength(1);
    }
  });

  it('F5: an opened copy without ATTRIBs shows only the constant field', () => {
    expect(before['model:PART#3'].map(r => r[1])).toEqual(['Desk2D A/S']);
  });

  it('DXF: open → save → open → save keeps every value and writes no empty attribute', () => {
    const s1 = writeDxf(opened);
    // 3 + 2 + 2 + 2 ATTRIBs in model space, 2 on the copy inside OUTER; none for the copy without ATTRIBs or MAKER.
    expect(attribCount(s1)).toBe(11);
    expect(s1).toMatch(/\n2\nMAKER\n70\n2\n/);
    const once = openDxf(s1);
    expect(shown(once)).toEqual(before);
    const s2 = writeDxf(once);
    expect(attribCount(s2)).toBe(11);
    expect(shown(openDxf(s2))).toEqual(before);
    // The written tag is the file's tag, not the key.
    expect(s1).not.toMatch(/PART \(2\)/);
  });

  it('DWG: open → save → open → save keeps every value, and DXF → DWG → DXF too', async () => {
    const once = await viaDwg(opened);
    expect(shown(once)).toEqual(before);
    expect(once.blocks.PART.attDefs?.find(d => d.tag === 'MAKER')?.constant).toBe(true);
    const twice = await viaDwg(once);
    expect(shown(twice)).toEqual(before);
    expect(attribCount(writeDxf(twice))).toBe(11);
    expect(shown(viaDxf(await viaDwg(viaDxf(opened))))).toEqual(before);
  });

  it('.f2d: save and open keeps the keys, tags and exact flag, also after a second save', () => {
    const f = viaF2d(opened);
    expect(shown(f)).toEqual(before);
    expect(inserts(f.entities)).toEqual(inserts(opened.entities));
    expect(viaF2d(f).blocks).toEqual(f.blocks);
    expect(inserts(viaF2d(f).entities)).toEqual(inserts(f.entities));
    expect(attribCount(writeDxf(f))).toBe(11);
  });

  it('F6: a copy made in Desk2D keeps its default values when saved', () => {
    const made: InsertEntity = { id: 'made', type: 'insert', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true,
      blockName: 'PART', position: { x: 700, y: 50 }, scaleX: 1, scaleY: 1, rotation: 0, attributes: { PART: '?', TYPE: 'std' } } as InsertEntity;
    const doc = { ...opened, entities: [...opened.entities, made] };
    expect(attribCount(writeDxf(doc))).toBe(13);
    // An older Desk2D copy without stored values (old .f2d) still shows and saves its defaults.
    const old = { ...made, id: 'old', attributes: undefined };
    const oldDoc = { ...opened, entities: [old] };
    expect(shown(oldDoc)['model:PART#0'].map(r => r[1])).toEqual(['?', 'Desk2D A/S', 'std']);
    // 2 for the old copy + the 2 of the copy inside OUTER.
    expect(attribCount(writeDxf(oldDoc))).toBe(4);
  });

  it('F9: Properties/ATTEDIT rows, edits, Find/Replace, parts list and copy-paste use the values the drawing shows', () => {
    const [a] = inserts(opened.entities, 'PART');
    const rows = getInsertAttributeRows(a, opened);
    expect(rows.map(r => [r.tag, r.value, !!r.extra, !!r.constant])).toEqual([
      ['PART', 'A', false, false], ['MAKER', 'Desk2D A/S', false, true], ['TYPE', '', false, false], [PART2, 'B', true, false], ['NOTE', 'Kontrol 24-12', true, false],
    ]);
    // Edit the second PART and the extra NOTE: nothing else changes and no empty field is added.
    const edited = applyInsertAttributeValues(a, opened.blocks.PART, { [PART2]: 'B2', NOTE: 'OK', MAKER: 'x' });
    expect(edited.attributes).toEqual({ PART: 'A', [PART2]: 'B2', NOTE: 'OK' });
    expect(a.attributes?.[PART2]).toBe('B'); // the original (undo state) is untouched
    const editedDoc = { ...opened, entities: opened.entities.map(e => (e.id === a.id ? edited : e)) };
    const reopened = viaDxf(editedDoc);
    expect(shown(reopened)['model:PART#0'].map(r => r[1])).toEqual(['A', 'Desk2D A/S', 'B2', 'OK']);
    // The copy without ATTRIBs stays without values after an edit elsewhere.
    const [, , , empty] = inserts(opened.entities, 'PART');
    expect(applyInsertAttributeValues(empty, opened.blocks.PART, {}).attributes).toEqual({});
    // Properties still offers its block fields (empty, shown as nothing), so a value can be typed; only that is saved.
    expect(getInsertAttributeRows(empty, opened).map(r => [r.tag, r.value, r.missing])).toEqual([
      ['PART', '', true], ['MAKER', 'Desk2D A/S', false], ['TYPE', '', true],
    ]);
    const typed = applyInsertAttributeValues(empty, opened.blocks.PART, { PART: '7' });
    expect(typed.attributes).toEqual({ PART: '7' });
    const typedDoc = { ...opened, entities: [typed] };
    expect(shown(typedDoc)['model:PART#0'].map(r => r[1])).toEqual(['7', 'Desk2D A/S']);
    expect(attribCount(writeDxf(typedDoc))).toBe(1 + 2); // + the copy inside OUTER

    // Find finds the shown values (also the second PART and NOTE), not the constant one.
    const found = findTextMatches(opened, 'B', true).filter(m => m.entityId === a.id);
    expect(found.map(m => m.attrTag)).toEqual([PART2]);
    expect(findTextMatches(opened, 'Desk2D A/S', true)).toHaveLength(0);
    const one = replaceSingleTextMatch(opened, found[0], 'Z').doc;
    expect(inserts(one.entities, 'PART')[0].attributes?.[PART2]).toBe('Z');
    const all = replaceAllTextMatches(opened, 'Kontrol', 'Check', true).doc;
    expect(shown(all)['model:PART#0'].map(r => r[1])).toEqual(['A', 'Desk2D A/S', 'B', 'Check 24-12']);

    // Parts list: the values on the drawing, also the constant one, and nothing for a field the copy does not show.
    const bom = buildBom(opened, { blockNames: new Set(['PART']) });
    const rowOf = (id: string) => bom.rows.find(r => r.entityIds.includes(id))!.values;
    expect(rowOf(a.id)).toMatchObject({ 'attr:PART': 'A', [`attr:${PART2}`]: 'B', 'attr:NOTE': 'Kontrol 24-12', 'attr:MAKER': 'Desk2D A/S', 'attr:TYPE': '' });
    expect(rowOf(empty.id)).toMatchObject({ 'attr:PART': '', 'attr:MAKER': 'Desk2D A/S', 'attr:TYPE': '' });

    // Copy and paste keeps both values and saves them the same way.
    const pasted = cloneEntitySetWithRemap([a], e => translateEntity(cloneEntity(e, false), 1000, 0))[0] as InsertEntity;
    expect(pasted.id).not.toBe(a.id);
    const pDoc = { ...opened, entities: [pasted] };
    expect(shown(pDoc)['model:PART#0'].map(r => r[1])).toEqual(['A', 'Desk2D A/S', 'B', 'Kontrol 24-12']);
    expect(attribCount(writeDxf(pDoc))).toBe(3 + 2); // + the copy inside OUTER
  });

  it('ATTSYNC keeps an imported EXTRA value sharing a constant tag without creating a second ATTRIB', () => {
    const doc = openDxf(dxf(header,
      [[0, 'SECTION'], [2, 'BLOCKS'],
        ...block('SYM', attdef('EXTRA', 'fixed', 0, 10, 2), attdef('ID', 'new', 0, 20)), [0, 'ENDSEC']],
      [[0, 'SECTION'], [2, 'ENTITIES'],
        ...insert('SYM', 10, 0, [attrib('EXTRA', 'keep', 10, 30)]), ...insert('SYM', 50, 0, []), [0, 'ENDSEC']],
    ));
    const [original] = inserts(doc.entities);
    expect(original.attributes).toEqual({ EXTRA: 'keep' });
    expect(syncInsertAttributes(original, doc.blocks.SYM, ['EXTRA']).attributes).toEqual({ ID: 'new' });
    const synced = syncBlockAttributes(doc, 'SYM');
    for (const result of [synced, viaDxf(synced)]) {
      const [a, b] = inserts(result.entities);
      expect(a.attributes).toEqual({ ID: 'new', EXTRA: 'keep' });
      expect(b.attributes).toEqual({ ID: 'new' });
      expect(shown(result)['model:SYM#0'].map(r => r.slice(1))).toEqual([
        ['fixed', 10, 10], ['new', 10, 20], ['keep', 10, 30],
      ]);
      expect(shown(result)['model:SYM#1'].map(r => r[1])).toEqual(['fixed', 'new']);
      const bom = buildBom(result, { blockNames: new Set(['SYM']) });
      expect(bom.rows.map(r => [r.values['attr:EXTRA'], r.values.qty]).sort()).toEqual([['fixed', 1], ['keep', 1]]);
      expect(attribCount(writeDxf(result))).toBe(3);
      expect(planAttributeSync(result, ['SYM'])).toEqual([]);
    }
  });

  it('ATTSYNC gives a copy every field except the constant one and keeps the second key', () => {
    const [twin] = inserts(opened.entities, 'TWIN');
    expect(syncInsertAttributes(twin, opened.blocks.TWIN).attributes).toEqual({ POS: 'left', [POS2]: 'right' });
    const [a] = inserts(opened.entities, 'PART');
    const synced = syncInsertAttributes(a, opened.blocks.PART);
    // An opened copy's own values without a field are shown, so ATTSYNC keeps them (user test R1 B1).
    expect(synced.attributes).toEqual({ PART: 'A', TYPE: 'std', [PART2]: 'B', NOTE: 'Kontrol 24-12' });
    expect(synced.attributeTags).toEqual({ [PART2]: 'PART' });
    // Removing a field in Desk2D removes its values too, also the second one with that tag.
    const noPart = { ...opened.blocks.PART, attDefs: opened.blocks.PART.attDefs!.filter(d => d.tag !== 'PART') };
    expect(syncInsertAttributes(a, noPart, ['PART']).attributes).toEqual({ TYPE: 'std', NOTE: 'Kontrol 24-12' });
    // A copy made in Desk2D still loses values the block no longer defines.
    const made = { ...a, exactAttributes: undefined };
    expect(syncInsertAttributes(made, opened.blocks.PART).attributes).toEqual({ PART: 'A', TYPE: 'std' });
  });

  it('B1: the sync button does not count or remove an opened copy\'s own values', () => {
    const plan = planAttributeSync(opened, ['PART']);
    expect(plan.flatMap(p => p.obsoleteTags)).toEqual([]);
    const synced = syncBlockAttributes(opened, 'PART');
    const [a] = inserts(synced.entities, 'PART');
    expect(shown(synced)['model:PART#0'].map(r => r[1])).toEqual(['A', 'Desk2D A/S', 'std', 'B', 'Kontrol 24-12']);
    expect(a.attributes?.NOTE).toBe('Kontrol 24-12');
    expect(attribCount(writeDxf(synced))).toBe(attribCount(writeDxf(opened)) + 2 /* TYPE on the empty and the first copy */ + 2 /* mirrored, rotated */ + 1 /* empty PART gets PART */ + 1 /* TYPE on nested PART inside OUTER */);
  });

  it('S3: a save writes an opened copy\'s ATTRIBs in the order of the file', () => {
    const text = dxf(header,
      [[0, 'SECTION'], [2, 'BLOCKS'], ...block('PART', attdef('PART', '?', 0, 2), attdef('MAKER', 'Desk2D A/S', 0, -2, 2), attdef('TYPE', 'std', 0, -5)), [0, 'ENDSEC']],
      [[0, 'SECTION'], [2, 'ENTITIES'], ...insert('PART', 0, 0, [attrib('PART', 'P1', 0, 2), attrib('PART', 'P2', 0, 0), attrib('TYPE', 'T', 0, -5)]), [0, 'ENDSEC']]);
    const tags = (out: string) => [...out.matchAll(/\n0\nATTRIB\n[\s\S]*?\n {0,2}1\n([^\n]*)\n/g)].map(m => m[1]);
    expect(tags(writeDxf(openDxf(text)))).toEqual(['P1', 'P2', 'T']);
  });

  it('B2: verify, preset and lock-position flags of a field survive DXF, DWG and .f2d', async () => {
    const text = dxf(header,
      [[0, 'SECTION'], [2, 'BLOCKS'], ...block('FLAGS', attdef('V', '1', 0, 0, 4), attdef('P', '2', 0, -3, 8), attdef('L', '3', 0, -6, 16 | 1)), [0, 'ENDSEC']],
      [[0, 'SECTION'], [2, 'ENTITIES'], ...insert('FLAGS', 0, 0, []), [0, 'ENDSEC']]);
    const doc = openDxf(text);
    const flags = (d: CadDocument) => (d.blocks.FLAGS.attDefs ?? []).map(a => [a.tag, !!a.invisible, a.otherFlags ?? 0]);
    expect(flags(doc)).toEqual([['V', false, 4], ['P', false, 8], ['L', true, 16]]);
    expect(flags(viaDxf(doc))).toEqual(flags(doc));
    expect(flags(viaDxf(viaDxf(doc)))).toEqual(flags(doc));
    expect(flags(await viaDwg(doc))).toEqual(flags(doc));
    expect(flags(viaF2d(doc))).toEqual(flags(doc));
  });

  it('F10: explode gives the shown texts; a block marked suppressAttributes (Split Parts) gives none', () => {
    const [a] = inserts(opened.entities, 'PART');
    const texts = (explodeEntity(a, opened) ?? []).filter(e => e.type === 'text').map(e => (e.type === 'text' ? e.text : ''));
    expect(texts).toEqual(['A', 'Desk2D A/S', 'B', 'Kontrol 24-12']);
    const stripped = { ...opened, blocks: { ...opened.blocks, PART: { ...opened.blocks.PART, attDefs: [], suppressAttributes: true } } };
    expect((explodeEntity(a, stripped) ?? []).filter(e => e.type === 'text')).toHaveLength(0);
    expect((explodeEntity(a, viaF2d(stripped)) ?? []).filter(e => e.type === 'text')).toHaveLength(0);
  });

  it('BEDIT + BSAVE with 2 and 3 repeated tags moves/scales/rotates the right override (incl. unique mix, nested blocks, DXF/DWG)', async () => {
    const NOTE2 = attributeKey('NOTE', 2);
    const NOTE3 = attributeKey('NOTE', 3);
    // Block SYM with unique ID + three NOTE fields; OUTER holds a nested copy of SYM.
    const text = dxf(
      header,
      [
        [0, 'SECTION'], [2, 'BLOCKS'],
        ...block(
          'SYM',
          attdef('ID', 'S1', 0, 5),
          attdef('NOTE', 'N1', 0, 10),
          attdef('NOTE', 'N2', 0, 20),
          attdef('NOTE', 'N3', 0, 30),
        ),
        ...block(
          'OUTER',
          insert('SYM', 50, 0, [
            attrib('ID', 'NestedID', 50, 5),
            attrib('NOTE', 'Nested1', 50, 10),
            attrib('NOTE', 'Nested2', 50, 20),
            attrib('NOTE', 'Nested3', 50, 30),
          ]),
        ),
        [0, 'ENDSEC'],
      ],
      [
        [0, 'SECTION'], [2, 'ENTITIES'],
        ...insert('SYM', 100, 0, [
          attrib('ID', 'TopID', 100, 5),
          attrib('NOTE', 'First', 100, 10),
          attrib('NOTE', 'Second', 100, 20),
          attrib('NOTE', 'Third', 100, 30),
        ]),
        ...insert('OUTER', 0, 0, []),
        [0, 'ENDSEC'],
      ],
    );
    const doc = openDxf(text);
    const sess = enterBlockEditorSession(doc, 'SYM')!;
    expect(sess).not.toBeNull();
    const fieldTexts = sess.editingEntities.filter((e): e is TextEntity => e.type === 'text' && sess.fields.has(e.id));
    expect(fieldTexts.map(t => t.text)).toEqual(['ID', 'NOTE', 'NOTE', 'NOTE']);

    // Edit: move 2nd NOTE +10 in Y and scale height x2; move 3rd NOTE +5 in X and rotate +pi/4; leave ID and 1st NOTE untouched.
    const edited = sess.editingEntities.map(e => {
      if (e.id === fieldTexts[2].id && e.type === 'text') {
        return { ...e, position: { x: e.position.x, y: e.position.y + 10 }, height: e.height * 2 };
      }
      if (e.id === fieldTexts[3].id && e.type === 'text') {
        return { ...e, position: { x: e.position.x + 5, y: e.position.y }, rotation: e.rotation + Math.PI / 4 };
      }
      return e;
    });
    const saved = saveBlockEditorSession(doc, 'SYM', edited, sess.basePoint, doc.layers, doc.blocks, sess.fields);

    const checkCopy = (d: CadDocument, ins: InsertEntity, baseX: number, label: string) => {
      const ov = ins.attributeOverrides!;
      expect(ov.ID.position!.y, `${label} ID y`).toBeCloseTo(5, 5);
      expect(ov.NOTE.position!.y, `${label} NOTE#1 y`).toBeCloseTo(10, 5);
      expect(ov.NOTE.height, `${label} NOTE#1 h`).toBeCloseTo(2.5, 5);
      expect(ov[NOTE2].position!.y, `${label} NOTE#2 y`).toBeCloseTo(30, 5);
      expect(ov[NOTE2].height, `${label} NOTE#2 h`).toBeCloseTo(5, 5);
      expect(ov[NOTE3].position!.x, `${label} NOTE#3 x`).toBeCloseTo(baseX + 5, 5);
      expect(ov[NOTE3].position!.y, `${label} NOTE#3 y`).toBeCloseTo(30, 5);
      // Verify the rotated 3rd NOTE renders at pi/4 while the 1st and 2nd stay at 0.
      const texts = new Map(resolveBlockAttributeTexts(ins, d.blocks.SYM).map(t => [t.text, t]));
      const vals = ins.attributes!;
      expect(texts.get(vals.NOTE)!.rotation, `${label} NOTE#1 rot`).toBeCloseTo(0, 5);
      expect(texts.get(vals[NOTE2])!.rotation, `${label} NOTE#2 rot`).toBeCloseTo(0, 5);
      expect(texts.get(vals[NOTE3])!.rotation, `${label} NOTE#3 rot`).toBeCloseTo(Math.PI / 4, 5);
    };

    // Also verify rotation update when NOTE#3 has an explicit non-zero stored override rotation (e.g. 0.2 rad).
    const withRot: CadDocument = {
      ...doc,
      entities: doc.entities.map(e =>
        e.type === 'insert' && e.blockName === 'SYM' && e.attributeOverrides
          ? { ...e, attributeOverrides: { ...e.attributeOverrides, [NOTE3]: { ...e.attributeOverrides[NOTE3], rotation: 0.2 } } }
          : e,
      ),
    };
    const savedRot = saveBlockEditorSession(withRot, 'SYM', edited, sess.basePoint, withRot.layers, withRot.blocks, sess.fields);
    expect(inserts(savedRot.entities, 'SYM')[0].attributeOverrides![NOTE3].rotation).toBeCloseTo(0.2 + Math.PI / 4, 5);
    expect(inserts(savedRot.entities, 'SYM')[0].attributeOverrides!.NOTE.rotation ?? 0).toBeCloseTo(0, 5);

    checkCopy(saved, inserts(saved.entities, 'SYM')[0], 100, 'model');
    checkCopy(saved, inserts(saved.blocks.OUTER.entities, 'SYM')[0], 50, 'nested');

    // DXF and DWG round-trip preserve the moved 2nd and 3rd overrides without touching the 1st.
    for (const [fmt, rt] of [['DXF', viaDxf(saved)], ['DWG', await viaDwg(saved)]] as const) {
      checkCopy(rt, inserts(rt.entities, 'SYM')[0], 100, fmt);
      checkCopy(rt, inserts(rt.blocks.OUTER.entities, 'SYM')[0], 50, `${fmt}-nested`);
    }
  });

  it('BEDIT + BSAVE: deleting the 1st duplicate field and moving the 2nd leaves only the 2nd with its own text, place, layer and color', async () => {
    const NOTE2 = attributeKey('NOTE', 2);
    const NOTE3 = attributeKey('NOTE', 3);
    const styledAttdef = (tag: string, value: string, x: number, y: number, layer: string, aci: number): Pair[] => [
      [0, 'ATTDEF'], [8, layer], [62, aci], [10, x], [20, y], [30, 0], [40, 2.5], [1, value], [3, tag], [2, tag], [70, 0],
    ];
    const styledAttrib = (tag: string, text: string, x: number, y: number, layer: string, aci: number): Pair[] => [
      [0, 'ATTRIB'], [8, layer], [62, aci], [10, x], [20, y], [30, 0], [40, 2.5], [1, text], [2, tag], [70, 0],
    ];
    const text = dxf(
      header,
      [
        [0, 'SECTION'], [2, 'BLOCKS'],
        ...block(
          'DUP3',
          styledAttdef('NOTE', 'N1', 0, 10, 'L1', 1),
          styledAttdef('NOTE', 'N2', 0, 20, 'L2', 3),
          styledAttdef('NOTE', 'N3', 0, 30, 'L3', 5),
        ),
        [0, 'ENDSEC'],
      ],
      [
        [0, 'SECTION'], [2, 'ENTITIES'],
        ...insert('DUP3', 100, 0, [
          styledAttrib('NOTE', 'First', 100, 10, 'L1', 1),
          styledAttrib('NOTE', 'Second', 100, 20, 'L2', 3),
          styledAttrib('NOTE', 'Third', 100, 30, 'L3', 5),
        ]),
        [0, 'ENDSEC'],
      ],
    );
    const addLayers = (d: CadDocument, names: string[]): CadDocument => ({
      ...d,
      layers: [
        ...d.layers,
        ...names.map(name => ({
          name,
          color: '#e6edf3',
          linetype: 'CONTINUOUS' as const,
          lineweight: 0.25,
          visible: true,
          frozen: false,
          locked: false,
          printable: true,
        })),
      ],
    });
    const openedDoc = addLayers(openDxf(text), ['L1', 'L2', 'L3']);
    // Add a second copy created in Desk2D (no exactAttributes, no attributeOverrides) alongside the opened DXF copy.
    const desk2dCopy: InsertEntity = {
      ...cloneEntity(inserts(openedDoc.entities, 'DUP3')[0], true),
      id: 'desk2d-dup3',
      position: { x: 200, y: 0 },
      attributes: { NOTE: 'Desk1', [NOTE2]: 'Desk2', [NOTE3]: 'Desk3' },
      attributeTags: undefined,
      attributeOverrides: undefined,
      exactAttributes: undefined,
    };
    const doc: CadDocument = { ...openedDoc, entities: [...openedDoc.entities, desk2dCopy] };

    const sess = enterBlockEditorSession(doc, 'DUP3')!;
    const fieldTexts = sess.editingEntities.filter((e): e is TextEntity => e.type === 'text' && sess.fields.has(e.id));
    expect(fieldTexts).toHaveLength(3);

    // Delete the 1st NOTE and move the 2nd NOTE +10 in Y.
    const edited = sess.editingEntities
      .filter(e => e.id !== fieldTexts[0].id)
      .map(e => (e.id === fieldTexts[1].id && e.type === 'text' ? { ...e, position: { x: e.position.x, y: e.position.y + 10 } } : e));
    const saved = saveBlockEditorSession(doc, 'DUP3', edited, sess.basePoint, doc.layers, doc.blocks, sess.fields);

    const summary = (d: CadDocument, ins: InsertEntity) =>
      resolveBlockAttributeTexts(ins, d.blocks.DUP3).map(t => ({
        text: t.text,
        x: Math.round(t.position.x * 100) / 100,
        y: Math.round(t.position.y * 100) / 100,
        layer: t.layer,
        color: t.color.toLowerCase(),
      }));

    for (const [fmt, d] of [['saved', saved], ['f2d', viaF2d(saved)], ['DXF', viaDxf(saved)], ['DWG', await viaDwg(saved)]] as const) {
      const copies = inserts(d.entities, 'DUP3').sort((a, b) => a.position.x - b.position.x);
      expect(copies, fmt).toHaveLength(2);
      // Opened DXF copy at x=100: only Second (moved to y=30, L2, green) and Third (y=30, L3, blue) — NOT First!
      expect(summary(d, copies[0]), `${fmt} opened copy`).toEqual([
        { text: 'Second', x: 100, y: 30, layer: 'L2', color: '#34c759' },
        { text: 'Third', x: 100, y: 30, layer: 'L3', color: '#3b82f6' },
      ]);
      // Copy made in Desk2D at x=200: only Desk2 (moved to y=30, L2, green) and Desk3 (y=30, L3, blue) — NOT Desk1!
      expect(summary(d, copies[1]), `${fmt} desk2d copy`).toEqual([
        { text: 'Desk2', x: 200, y: 30, layer: 'L2', color: '#34c759' },
        { text: 'Desk3', x: 200, y: 30, layer: 'L3', color: '#3b82f6' },
      ]);
    }
  });

  it('removing 1st, middle, or last repeated field keeps remaining fields with own text, place, layer and color across .f2d, DXF and DWG', async () => {
    const NOTE2 = attributeKey('NOTE', 2);
    const NOTE3 = attributeKey('NOTE', 3);
    const styledAttdef = (tag: string, value: string, x: number, y: number, layer: string, aci: number): Pair[] => [
      [0, 'ATTDEF'], [8, layer], [62, aci], [10, x], [20, y], [30, 0], [40, 2.5], [1, value], [3, tag], [2, tag], [70, 0],
    ];
    const styledAttrib = (tag: string, text: string, x: number, y: number, layer: string, aci: number): Pair[] => [
      [0, 'ATTRIB'], [8, layer], [62, aci], [10, x], [20, y], [30, 0], [40, 2.5], [1, text], [2, tag], [70, 0],
    ];
    const summary = (d: CadDocument, blkName: string, ins: InsertEntity) =>
      resolveBlockAttributeTexts(ins, d.blocks[blkName]).map(t => ({
        text: t.text,
        x: Math.round(t.position.x * 100) / 100,
        y: Math.round(t.position.y * 100) / 100,
        layer: t.layer,
        color: t.color.toLowerCase(),
      }));

    // Build a document with 2-duplicate block (TWO) and 3-duplicate block (THREE), each having an opened DXF copy and a Desk2D copy.
    const baseDxf = dxf(
      header,
      [
        [0, 'SECTION'], [2, 'BLOCKS'],
        ...block(
          'TWO',
          styledAttdef('NOTE', 'D1', 0, 10, 'L1', 1),
          styledAttdef('NOTE', 'D2', 0, 20, 'L2', 3),
        ),
        ...block(
          'THREE',
          styledAttdef('ID', 'I0', 0, 5, 'LID', 4),
          styledAttdef('NOTE', 'D1', 0, 10, 'L1', 1),
          styledAttdef('NOTE', 'D2', 0, 20, 'L2', 3),
          styledAttdef('NOTE', 'D3', 0, 30, 'L3', 5),
        ),
        [0, 'ENDSEC'],
      ],
      [
        [0, 'SECTION'], [2, 'ENTITIES'],
        ...insert('TWO', 100, 0, [
          styledAttrib('NOTE', 'TwoA', 102, 11, 'L1', 1),
          styledAttrib('NOTE', 'TwoB', 104, 22, 'L2', 3),
        ]),
        ...insert('THREE', 300, 0, [
          styledAttrib('ID', 'IdVal', 301, 5, 'LID', 4),
          styledAttrib('NOTE', 'TriA', 302, 11, 'L1', 1),
          styledAttrib('NOTE', 'TriB', 304, 22, 'L2', 3),
          styledAttrib('NOTE', 'TriC', 306, 33, 'L3', 5),
        ]),
        [0, 'ENDSEC'],
      ],
    );
    const addLayers = (d: CadDocument, names: string[]): CadDocument => ({
      ...d,
      layers: [
        ...d.layers,
        ...names.map(name => ({
          name,
          color: '#e6edf3',
          linetype: 'CONTINUOUS' as const,
          lineweight: 0.25,
          visible: true,
          frozen: false,
          locked: false,
          printable: true,
        })),
      ],
    });
    const openedFromDxf = addLayers(openDxf(baseDxf), ['LID', 'L1', 'L2', 'L3']);
    const openedFromDwg = await viaDwg(openedFromDxf);
    const withDeskCopies = (src: CadDocument): CadDocument => {
      const deskTwo: InsertEntity = {
        ...cloneEntity(inserts(src.entities, 'TWO')[0], true),
        id: 'desk-two',
        position: { x: 200, y: 0 },
        attributes: { NOTE: 'DeskTwoA', [NOTE2]: 'DeskTwoB' },
        attributeTags: undefined,
        attributeOverrides: undefined,
        exactAttributes: undefined,
      };
      const deskThree: InsertEntity = {
        ...cloneEntity(inserts(src.entities, 'THREE')[0], true),
        id: 'desk-three',
        position: { x: 400, y: 0 },
        attributes: { ID: 'DeskId', NOTE: 'DeskTriA', [NOTE2]: 'DeskTriB', [NOTE3]: 'DeskTriC' },
        attributeTags: undefined,
        attributeOverrides: undefined,
        exactAttributes: undefined,
      };
      return { ...src, entities: [...src.entities, deskTwo, deskThree] };
    };

    const cases = [
      {
        label: 'TWO remove 1st',
        blk: 'TWO',
        removeKey: 'NOTE',
        wantOpened: [{ text: 'TwoB', x: 104, y: 22, layer: 'L2', color: '#34c759' }],
        wantDesk: [{ text: 'DeskTwoB', x: 200, y: 20, layer: 'L2', color: '#34c759' }],
      },
      {
        label: 'TWO remove 2nd',
        blk: 'TWO',
        removeKey: NOTE2,
        wantOpened: [{ text: 'TwoA', x: 102, y: 11, layer: 'L1', color: '#ff3b30' }],
        wantDesk: [{ text: 'DeskTwoA', x: 200, y: 10, layer: 'L1', color: '#ff3b30' }],
      },
      {
        label: 'THREE remove 1st',
        blk: 'THREE',
        removeKey: 'NOTE',
        wantOpened: [
          { text: 'IdVal', x: 301, y: 5, layer: 'LID', color: '#32d2f2' },
          { text: 'TriB', x: 304, y: 22, layer: 'L2', color: '#34c759' },
          { text: 'TriC', x: 306, y: 33, layer: 'L3', color: '#3b82f6' },
        ],
        wantDesk: [
          { text: 'DeskId', x: 400, y: 5, layer: 'LID', color: '#32d2f2' },
          { text: 'DeskTriB', x: 400, y: 20, layer: 'L2', color: '#34c759' },
          { text: 'DeskTriC', x: 400, y: 30, layer: 'L3', color: '#3b82f6' },
        ],
      },
      {
        label: 'THREE remove middle',
        blk: 'THREE',
        removeKey: NOTE2,
        wantOpened: [
          { text: 'IdVal', x: 301, y: 5, layer: 'LID', color: '#32d2f2' },
          { text: 'TriA', x: 302, y: 11, layer: 'L1', color: '#ff3b30' },
          { text: 'TriC', x: 306, y: 33, layer: 'L3', color: '#3b82f6' },
        ],
        wantDesk: [
          { text: 'DeskId', x: 400, y: 5, layer: 'LID', color: '#32d2f2' },
          { text: 'DeskTriA', x: 400, y: 10, layer: 'L1', color: '#ff3b30' },
          { text: 'DeskTriC', x: 400, y: 30, layer: 'L3', color: '#3b82f6' },
        ],
      },
      {
        label: 'THREE remove last',
        blk: 'THREE',
        removeKey: NOTE3,
        wantOpened: [
          { text: 'IdVal', x: 301, y: 5, layer: 'LID', color: '#32d2f2' },
          { text: 'TriA', x: 302, y: 11, layer: 'L1', color: '#ff3b30' },
          { text: 'TriB', x: 304, y: 22, layer: 'L2', color: '#34c759' },
        ],
        wantDesk: [
          { text: 'DeskId', x: 400, y: 5, layer: 'LID', color: '#32d2f2' },
          { text: 'DeskTriA', x: 400, y: 10, layer: 'L1', color: '#ff3b30' },
          { text: 'DeskTriB', x: 400, y: 20, layer: 'L2', color: '#34c759' },
        ],
      },
    ];

    for (const [srcLabel, baseDoc] of [['fromDXF', withDeskCopies(openedFromDxf)], ['fromDWG', withDeskCopies(openedFromDwg)]] as const) {
      for (const c of cases) {
        const updated = syncBlockAttributes(removeAttributeDefFromBlock(baseDoc, c.blk, c.removeKey), c.blk, [c.removeKey]);
        for (const [fmt, d] of [['direct', updated], ['f2d', viaF2d(updated)], ['DXF', viaDxf(updated)], ['DWG', await viaDwg(updated)]] as const) {
          const copies = inserts(d.entities, c.blk).sort((a, b) => a.position.x - b.position.x);
          expect(copies, `${srcLabel} ${c.label} ${fmt}`).toHaveLength(2);
          expect(summary(d, c.blk, copies[0]), `${srcLabel} ${c.label} ${fmt} opened`).toEqual(c.wantOpened);
          expect(summary(d, c.blk, copies[1]), `${srcLabel} ${c.label} ${fmt} desk2d`).toEqual(c.wantDesk);
        }
      }
    }
  }, 60000);

  it('deleting the last block field (BEDIT or BATTMAN) keeps extra attributes like SERIAL=B on loose and nested copies across .f2d, DXF and DWG', async () => {
    // SYM has only ATTDEF ID; both loose and nested (inside OUT) copies have ID=A and an extra ATTRIB SERIAL=B.
    const text = dxf(
      header,
      [
        [0, 'SECTION'], [2, 'BLOCKS'],
        ...block('SYM', attdef('ID', '000', 0, 10)),
        ...block('OUT', insert('SYM', 10, 0, [attrib('ID', 'A', 10, 10), attrib('SERIAL', 'B', 10, 20)])),
        [0, 'ENDSEC'],
      ],
      [
        [0, 'SECTION'], [2, 'ENTITIES'],
        ...insert('SYM', 10, 0, [attrib('ID', 'A', 10, 10), attrib('SERIAL', 'B', 10, 20)]),
        ...insert('OUT', 100, 0, []),
        [0, 'ENDSEC'],
      ],
    );
    const orig = openDxf(text);

    for (const tool of ['edit', 'panel'] as const) {
      let updated: CadDocument;
      if (tool === 'edit') {
        const s = enterBlockEditorSession(orig, 'SYM')!;
        const ents = s.editingEntities.filter(e => !s.fields.has(e.id));
        updated = saveBlockEditorSession(orig, 'SYM', ents, s.basePoint, orig.layers, orig.blocks, s.fields);
      } else {
        updated = syncBlockAttributes(removeAttributeDefFromBlock(orig, 'SYM', 'ID'), 'SYM', ['ID']);
      }

      for (const [fmt, d] of [['direct', updated], ['f2d', viaF2d(updated)], ['DXF', viaDxf(updated)], ['DWG', await viaDwg(updated)]] as const) {
        const loose = inserts(d.entities, 'SYM')[0];
        const nested = inserts(d.blocks.OUT.entities, 'SYM')[0];
        // Both loose and nested copies keep SERIAL=B (and dropped ID) in stored attributes, on canvas, and in Properties.
        expect(loose.attributes, `${tool} ${fmt} loose attrs`).toEqual({ SERIAL: 'B' });
        expect(nested.attributes, `${tool} ${fmt} nested attrs`).toEqual({ SERIAL: 'B' });
        expect(resolveBlockAttributeTexts(loose, d.blocks.SYM).map(t => t.text), `${tool} ${fmt} loose drawn`).toEqual(['B']);
        expect(resolveBlockAttributeTexts(nested, d.blocks.SYM).map(t => t.text), `${tool} ${fmt} nested drawn`).toEqual(['B']);
        expect(getInsertAttributeRows(loose, d).map(r => [r.name, r.value]), `${tool} ${fmt} loose props`).toEqual([['SERIAL', 'B']]);
        expect(getInsertAttributeRows(nested, d).map(r => [r.name, r.value]), `${tool} ${fmt} nested props`).toEqual([['SERIAL', 'B']]);
      }
    }
  }, 60000);

  it('removing one field (BATTMAN or BEDIT) never adds another missing field to loose or nested opened copies across .f2d, DXF and DWG', async () => {
    // SYM has ATTDEF ID and ATTDEF NAME (default "def"); both loose and nested copies only have ATTRIB ID=A (never had NAME).
    const text = dxf(
      header,
      [
        [0, 'SECTION'], [2, 'BLOCKS'],
        ...block('SYM', attdef('ID', '000', 0, 10), attdef('NAME', 'def', 0, 20)),
        ...block('OUT', insert('SYM', 10, 0, [attrib('ID', 'A', 10, 10)])),
        [0, 'ENDSEC'],
      ],
      [
        [0, 'SECTION'], [2, 'ENTITIES'],
        ...insert('SYM', 10, 0, [attrib('ID', 'A', 10, 10)]),
        ...insert('OUT', 100, 0, []),
        [0, 'ENDSEC'],
      ],
    );
    const orig = openDxf(text);

    for (const tool of ['panel', 'edit'] as const) {
      let updated: CadDocument;
      if (tool === 'panel') {
        updated = syncBlockAttributes(removeAttributeDefFromBlock(orig, 'SYM', 'ID'), 'SYM', ['ID']);
      } else {
        const s = enterBlockEditorSession(orig, 'SYM')!;
        const ents = s.editingEntities.filter(e => !(s.fields.has(e.id) && e.type === 'text' && e.text === 'ID'));
        updated = saveBlockEditorSession(orig, 'SYM', ents, s.basePoint, orig.layers, orig.blocks, s.fields);
      }

      for (const [fmt, d] of [['direct', updated], ['f2d', viaF2d(updated)], ['DXF', viaDxf(updated)], ['DWG', await viaDwg(updated)]] as const) {
        const loose = inserts(d.entities, 'SYM')[0];
        const nested = inserts(d.blocks.OUT.entities, 'SYM')[0];
        expect(loose.attributes ?? {}, `${tool} ${fmt} loose attrs`).toEqual({});
        expect(nested.attributes ?? {}, `${tool} ${fmt} nested attrs`).toEqual({});
        expect(resolveBlockAttributeTexts(loose, d.blocks.SYM), `${tool} ${fmt} loose drawn`).toHaveLength(0);
        expect(resolveBlockAttributeTexts(nested, d.blocks.SYM), `${tool} ${fmt} nested drawn`).toHaveLength(0);
      }
    }
  }, 60000);

  it('constant ATTDEF before non-constant ATTDEF of same tag keeps the copy value ID=user123 on canvas, .f2d, DXF and DWG', async () => {
    // Reproduces single2320.dxf: SYM has constant ID="fixed" at y=10 followed by normal ID="def" at y=20;
    // both loose and nested copies have one ATTRIB ID="user123" at y=20.
    const text = dxf(
      header,
      [
        [0, 'SECTION'], [2, 'BLOCKS'],
        ...block('SYM', attdef('ID', 'fixed', 0, 10, 2), attdef('ID', 'def', 0, 20, 0)),
        ...block('OUT', insert('SYM', 10, 0, [attrib('ID', 'user123', 10, 20)])),
        [0, 'ENDSEC'],
      ],
      [
        [0, 'SECTION'], [2, 'ENTITIES'],
        ...insert('SYM', 10, 0, [attrib('ID', 'user123', 10, 20)]),
        ...insert('OUT', 100, 0, []),
        [0, 'ENDSEC'],
      ],
    );
    const orig = openDxf(text);

    // 1) Unaltered open → save → reopen across .f2d, DXF and DWG: both "fixed" (y=10) and "user123" (y=20) survive!
    for (const [fmt, d] of [['opened', orig], ['f2d', viaF2d(orig)], ['DXF', viaDxf(orig)], ['DWG', await viaDwg(orig)]] as const) {
      const loose = inserts(d.entities, 'SYM')[0];
      const nested = inserts(d.blocks.OUT.entities, 'SYM')[0];
      expect(loose.attributes, `${fmt} loose attrs`).toEqual({ ID: 'user123' });
      expect(nested.attributes, `${fmt} nested attrs`).toEqual({ ID: 'user123' });
      expect(resolveBlockAttributeTexts(loose, d.blocks.SYM).map(t => [t.text, Math.round(t.position.y)]), `${fmt} loose shown`).toEqual([
        ['fixed', 10],
        ['user123', 20],
      ]);
      expect(resolveBlockAttributeTexts(nested, d.blocks.SYM).map(t => [t.text, Math.round(t.position.y)]), `${fmt} nested shown`).toEqual([
        ['fixed', 10],
        ['user123', 20],
      ]);
    }

    // 2) Removing the constant ID field in BEDIT keeps user123 intact on loose and nested copies across .f2d, DXF and DWG.
    const s = enterBlockEditorSession(orig, 'SYM')!;
    const fieldTexts = s.editingEntities.filter((e): e is TextEntity => e.type === 'text' && s.fields.has(e.id));
    const constText = fieldTexts.find(t => s.fields.get(t.id)?.constant)!;
    const withoutConst = saveBlockEditorSession(
      orig,
      'SYM',
      s.editingEntities.filter(e => e.id !== constText.id),
      s.basePoint,
      orig.layers,
      orig.blocks,
      s.fields,
    );
    for (const [fmt, d] of [['direct', withoutConst], ['f2d', viaF2d(withoutConst)], ['DXF', viaDxf(withoutConst)], ['DWG', await viaDwg(withoutConst)]] as const) {
      expect(inserts(d.entities, 'SYM')[0].attributes, `bedit-del-const ${fmt} loose`).toEqual({ ID: 'user123' });
      expect(inserts(d.blocks.OUT.entities, 'SYM')[0].attributes, `bedit-del-const ${fmt} nested`).toEqual({ ID: 'user123' });
    }
  }, 60000);

  it('seeded random attribute invariant: every file value survives .f2d, DXF and DWG unaltered, and removing 1 field drops only that field', async () => {
    let seed = 20261226;
    const rand = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 0x100000000;
    };
    const pick = <T,>(arr: readonly T[]): T => arr[Math.floor(rand() * arr.length)];
    const TAGS = ['ID', 'NOTE', 'REV', 'EXTRA'];
    const storedPairs = (ins: InsertEntity): Array<[string, string]> =>
      Object.entries(ins.attributes ?? {}).map(([k, v]) => [
        ins.attributeTags && Object.prototype.hasOwnProperty.call(ins.attributeTags, k) ? ins.attributeTags[k] : k.replace(/\u0001c?\d+$/, ''),
        v,
      ]);

    for (let trial = 0; trial < 18; trial++) {
      // Build 0..5 ATTDEFs mixing constant, duplicate tags, and empty attDefs.
      const defCount = trial === 0 ? 0 : trial === 1 ? 1 : 1 + Math.floor(rand() * 5);
      const defSpecs: Array<{ tag: string; constant: boolean; defVal: string; y: number }> = [];
      for (let i = 0; i < defCount; i++) {
        defSpecs.push({
          tag: pick(['ID', 'NOTE', 'REV']),
          constant: rand() < 0.35,
          defVal: `def${i}`,
          y: 10 + i * 10,
        });
      }
      // Build stored ATTRIBs: subset of non-constant defs (some missing!) + 0..2 extra ATTRIBs (including same tag as constant or EXTRA).
      const attribSpecs: Array<{ tag: string; val: string; y: number; slotDefIndex: number }> = [];
      const nonConstByTag = new Map<string, number[]>();
      defSpecs.forEach((ds, idx) => {
        if (!ds.constant) {
          const list = nonConstByTag.get(ds.tag) ?? [];
          list.push(idx);
          nonConstByTag.set(ds.tag, list);
        }
      });
      // For each tag with non-constant defs, include a prefix of length 0..k (matching DXF/DWG ordinal pairing!).
      let ay = 10;
      for (const [tag, indices] of nonConstByTag) {
        const keep = Math.floor(rand() * (indices.length + 1));
        for (let j = 0; j < keep; j++) {
          attribSpecs.push({ tag, val: `v_${trial}_${tag}_${j}`, y: ay, slotDefIndex: indices[j] });
          ay += 8;
        }
      }
      // Add 0..2 extra ATTRIBs (without a non-constant ATTDEF slot, possibly sharing tag with a constant ATTDEF).
      const extraCount = trial === 0 ? 2 : Math.floor(rand() * 3);
      for (let e = 0; e < extraCount; e++) {
        const tag = pick(TAGS);
        // Only add extra for a tag if all non-constant defs of that tag already got a value (so ordinal pairing matches file order).
        const nc = nonConstByTag.get(tag) ?? [];
        const already = attribSpecs.filter(a => a.tag === tag).length;
        if (already < nc.length) continue;
        attribSpecs.push({ tag, val: `ex_${trial}_${e}`, y: ay, slotDefIndex: -1 });
        ay += 8;
      }

      const dxfText = dxf(
        header,
        [
          [0, 'SECTION'], [2, 'BLOCKS'],
          ...block('SYM', ...defSpecs.map(ds => attdef(ds.tag, ds.defVal, 0, ds.y, ds.constant ? 2 : 0))),
          ...block('OUT', insert('SYM', 10, 0, attribSpecs.map(a => attrib(a.tag, a.val, 10, a.y)))),
          [0, 'ENDSEC'],
        ],
        [
          [0, 'SECTION'], [2, 'ENTITIES'],
          ...insert('SYM', 10, 0, attribSpecs.map(a => attrib(a.tag, a.val, 10, a.y))),
          ...insert('OUT', 100, 0, []),
          [0, 'ENDSEC'],
        ],
      );
      const orig = openDxf(dxfText);
      const wantAll = attribSpecs.map(a => [a.tag, a.val] as [string, string]);

      // A) Unaltered: every stored value survives .f2d, DXF and DWG on both loose and nested copies!
      for (const [fmt, d] of [['orig', orig], ['f2d', viaF2d(orig)], ['DXF', viaDxf(orig)], ['DWG', await viaDwg(orig)]] as const) {
        expect(storedPairs(inserts(d.entities, 'SYM')[0]), `trial ${trial} unaltered ${fmt} loose`).toEqual(wantAll);
        expect(storedPairs(inserts(d.blocks.OUT.entities, 'SYM')[0]), `trial ${trial} unaltered ${fmt} nested`).toEqual(wantAll);
      }

      // B) Remove 1 field (when at least 1 def exists): via both BATTMAN and BEDIT, only that field's value (if non-constant) may disappear!
      if (defSpecs.length > 0) {
        const rmIdx = Math.floor(rand() * defSpecs.length);
        const wantAfter = attribSpecs
          .filter(a => a.slotDefIndex !== rmIdx)
          .map(a => [a.tag, a.val] as [string, string]);

        // BEDIT removal
        const sess = enterBlockEditorSession(orig, 'SYM')!;
        const fieldTexts = sess.editingEntities.filter((e): e is TextEntity => e.type === 'text' && sess.fields.has(e.id));
        const beditDoc = saveBlockEditorSession(
          orig,
          'SYM',
          sess.editingEntities.filter(e => e.id !== fieldTexts[rmIdx].id),
          sess.basePoint,
          orig.layers,
          orig.blocks,
          sess.fields,
        );
        // BATTMAN removal
        const defKey = attributeDefKeys(orig.blocks.SYM.attDefs)[rmIdx].key;
        const panelDoc = removeAttributeDefFromBlock(orig, 'SYM', defKey);

        for (const [tool, docOut] of [['bedit', beditDoc], ['panel', panelDoc]] as const) {
          for (const [fmt, d] of [['direct', docOut], ['f2d', viaF2d(docOut)], ['DXF', viaDxf(docOut)], ['DWG', await viaDwg(docOut)]] as const) {
            expect(storedPairs(inserts(d.entities, 'SYM')[0]), `trial ${trial} ${tool} ${fmt} loose`).toEqual(wantAfter);
            expect(storedPairs(inserts(d.blocks.OUT.entities, 'SYM')[0]), `trial ${trial} ${tool} ${fmt} nested`).toEqual(wantAfter);
          }
        }
      }
    }
  }, 60000);

  it('constant fields on newly placed copies appear in DATAEXTRACTION, live worksheets, PDF CJK check and layout review without writing ATTRIBs to DXF/DWG', async () => {
    const text = dxf(
      header,
      [
        [0, 'SECTION'], [2, 'BLOCKS'],
        ...block(
          'CONST_PART',
          attdef('PARTNO', '123', 0, 10, 2),
          attdef('TAG', 'P-CONST', 0, 20, 2),
          attdef('CJKNOTE', '中文', 0, 30, 2),
        ),
        [0, 'ENDSEC'],
      ],
      [[0, 'SECTION'], [2, 'ENTITIES'], [0, 'ENDSEC']],
    );
    const doc = openDxf(text);
    const placed: InsertEntity = {
      ...makeBaseProps(doc),
      id: 'new-const-copy',
      type: 'insert',
      blockName: 'CONST_PART',
      position: { x: 50, y: 50 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      attributes: attributeDefaultValues(doc.blocks.CONST_PART.attDefs),
    };
    const withCopy: CadDocument = { ...doc, entities: [placed] };

    // 1) DATAEXTRACTION & CSV include constant fields (matching beta.38's {"PARTNO":"123",...})
    const rows = extractDrawingData(withCopy, ['insert']);
    expect(JSON.parse(rows[0].attributes)).toEqual({ PARTNO: '123', TAG: 'P-CONST', CJKNOTE: '中文' });
    expect(dataExtractionToCsv(rows)).toContain('PARTNO');
    expect(dataExtractionToCsv(rows)).toContain('123');

    // 2) Live Worksheet reads constant fields for both named columns and Label
    const ws = createLiveWorksheet(withCopy, { x: 0, y: 0 }, { columns: ['Block', 'Label', 'PARTNO'] });
    expect(ws.cells[1]).toEqual(['CONST_PART', 'P-CONST', '123']);

    // 3) PDF text collectors (CJK + unsupported scripts) see constant attribute text
    expect(collectPdfCjkTexts([withCopy])).toContain('中文');
    const withArabic = {
      ...withCopy,
      blocks: {
        ...withCopy.blocks,
        CONST_PART: {
          ...withCopy.blocks.CONST_PART,
          attDefs: [
            ...(withCopy.blocks.CONST_PART.attDefs ?? []),
            { tag: 'ETH', prompt: 'ETH', defaultValue: 'ሀለሐ', position: { x: 0, y: 40 }, height: 2.5, constant: true },
          ],
        },
      },
    };
    expect(summarizePdfExportSimplifications(withArabic).length).toBeGreaterThan(0);

    // 4) MCP layout review sees that a block with constant fields has labels
    expect(affectsLayout(doc, withCopy, 'cad_move')).toBe(true);

    // 5) DXF and DWG NEVER write an ATTRIB for a constant field
    const savedDxf = writeDxf(withCopy);
    expect(attribCount(savedDxf)).toBe(0);
    const reopenedDwg = await viaDwg(withCopy);
    expect(inserts(reopenedDwg.entities, 'CONST_PART')[0].attributes).toBeUndefined();
    expect(resolveBlockAttributeTexts(inserts(reopenedDwg.entities, 'CONST_PART')[0], reopenedDwg.blocks.CONST_PART).map(t => t.text)).toEqual(['123', 'P-CONST', '中文']);
  }, 30000);

  it('legacy beta.38 Split Parts .f2d files (attDefs: [] without suppressAttributes) open without new text on loose or nested copies and export no extra DXF attributes', () => {
    // Reproduces an exact beta.38 Split Parts .f2d: stripBlockText set attDefs: [] (no suppressAttributes)
    // and deleted attributes on both top-level and nested inserts.
    const doc = openDxf(dxf(
      header,
      [
        [0, 'SECTION'], [2, 'BLOCKS'],
        ...block('INNER_PART', attdef('ID', 'I1', 0, 10)),
        ...block('OUTER_PART', insert('INNER_PART', 10, 0, [attrib('ID', 'I1', 10, 10)])),
        [0, 'ENDSEC'],
      ],
      [
        [0, 'SECTION'], [2, 'ENTITIES'],
        ...insert('OUTER_PART', 0, 0, []),
        ...insert('INNER_PART', 50, 0, []),
        [0, 'ENDSEC'],
      ],
    ));
    // Simulate exact beta.38 Split Parts stripBlockText output (attDefs: [], no suppressAttributes, attributes deleted on inserts).
    const beta38SplitDoc: CadDocument = {
      ...doc,
      blocks: {
        INNER_PART: { ...doc.blocks.INNER_PART, attDefs: [] },
        OUTER_PART: {
          ...doc.blocks.OUTER_PART,
          attDefs: [],
          entities: doc.blocks.OUTER_PART.entities.map(e => {
            if (e.type !== 'insert') return e;
            const c = { ...e };
            delete c.attributes;
            return c;
          }),
        },
      },
      entities: doc.entities.map(e => {
        if (e.type !== 'insert') return e;
        const c = { ...e };
        delete c.attributes;
        return c;
      }),
    };
    const rawF2d = serializeProject(beta38SplitDoc);
    expect(rawF2d).not.toContain('suppressAttributes');

    const reopened = deserializeProject(rawF2d);
    for (const ins of inserts(reopened.entities)) {
      const texts = resolveInsertEntities(ins, reopened).filter(e => e.type === 'text');
      expect(texts, `reopened ${ins.blockName} texts`).toHaveLength(0);
    }
    const nestedInner = inserts(reopened.blocks.OUTER_PART.entities, 'INNER_PART')[0];
    expect(resolveBlockAttributeTexts(nestedInner, reopened.blocks.INNER_PART)).toHaveLength(0);

    const exportedDxf = writeDxf(reopened);
    expect(attribCount(exportedDxf)).toBe(0);
    expect(exportedDxf).not.toMatch(/\n0\nATTDEF\n/);
    const afterDxf = openDxf(exportedDxf);
    for (const ins of inserts(afterDxf.entities)) {
      expect(resolveInsertEntities(ins, afterDxf).filter(e => e.type === 'text')).toHaveLength(0);
    }
  });

  it('legacy beta.38 .f2d with repeated non-constant tags backfills the shared value onto field #2+ (loose, nested, paper) without touching new .f2d files', async () => {
    const ID2 = attributeKey('ID', 2);
    const doc = openDxf(dxf(
      header,
      [
        [0, 'SECTION'], [2, 'BLOCKS'],
        ...block('SYM', attdef('ID', 'DEFAULT', 0, 10), attdef('ID', 'DEFAULT', 0, 20)),
        ...block('OUT', insert('SYM', 10, 0, [attrib('ID', 'AX77', 10, 10), attrib('ID', 'AX77', 10, 20)])),
        [0, 'ENDSEC'],
      ],
      [
        [0, 'SECTION'], [2, 'ENTITIES'],
        ...insert('SYM', 10, 0, [attrib('ID', 'AX77', 10, 10), attrib('ID', 'AX77', 10, 20)]),
        ...insert('OUT', 100, 0, []),
        [0, 'ENDSEC'],
      ],
    ));
    // Simulate a beta.38 .f2d: no exactAttributes, no attributeTags, only { ID: 'AX77' } stored on loose, nested and paper copies.
    const stripToBeta38 = (ins: InsertEntity): InsertEntity => {
      const c = cloneEntity(ins, false);
      delete c.exactAttributes;
      delete c.attributeTags;
      c.attributes = { ID: 'AX77' };
      c.attributeOverrides = { ID: { position: { x: 10, y: 20 }, height: 2.5, layer: '0' } };
      return c;
    };
    const legacyDoc: CadDocument = {
      ...doc,
      entities: doc.entities.map(e => (e.type === 'insert' && e.blockName === 'SYM' ? stripToBeta38(e) : e)),
      blocks: {
        ...doc.blocks,
        OUT: {
          ...doc.blocks.OUT,
          entities: doc.blocks.OUT.entities.map(e => (e.type === 'insert' && e.blockName === 'SYM' ? stripToBeta38(e) : e)),
        },
      },
      layouts: (doc.layouts.length > 0 ? doc.layouts : createDefaultLayouts('mm')).map((l, idx) =>
        idx === 0 ? { ...l, paperEntities: [stripToBeta38({ ...inserts(doc.entities, 'SYM')[0], id: 'paper-sym' })] } : l,
      ),
    };
    // Remove attributeKeyFormat to match an actual beta.38 .f2d file on disk.
    const parsedLegacy = JSON.parse(serializeProject(legacyDoc));
    delete parsedLegacy.attributeKeyFormat;
    const beta38Json = JSON.stringify(parsedLegacy);

    const openedLegacy = deserializeProject(beta38Json, 'legacy.f2d');
    for (const [fmt, d] of [['opened', openedLegacy], ['f2d', viaF2d(openedLegacy)], ['DXF', viaDxf(openedLegacy)], ['DWG', await viaDwg(openedLegacy)]] as const) {
      const loose = inserts(d.entities, 'SYM')[0];
      const nested = inserts(d.blocks.OUT.entities, 'SYM')[0];
      expect(resolveBlockAttributeTexts(loose, d.blocks.SYM).map(t => t.text), `${fmt} loose`).toEqual(['AX77', 'AX77']);
      expect(resolveBlockAttributeTexts(nested, d.blocks.SYM).map(t => t.text), `${fmt} nested`).toEqual(['AX77', 'AX77']);
    }
    const paperSym = inserts(openedLegacy.layouts[0].paperEntities ?? [], 'SYM')[0];
    expect(resolveBlockAttributeTexts(paperSym, openedLegacy.blocks.SYM).map(t => t.text)).toEqual(['AX77', 'AX77']);

    // A NEW beta.39 .f2d where field #2 is deliberately empty ('') or deliberately missing must NOT be overwritten with AX77!
    const deliberateEmpty = {
      ...legacyDoc,
      entities: legacyDoc.entities.map(e =>
        e.type === 'insert' && e.blockName === 'SYM' ? { ...e, attributes: { ID: 'AX77', [ID2]: '' } } : e,
      ),
    };
    const reopenedEmpty = deserializeProject(serializeProject(deliberateEmpty), 'new-empty.f2d');
    expect(inserts(reopenedEmpty.entities, 'SYM')[0].attributes).toEqual({ ID: 'AX77', [ID2]: '' });

    const deliberateMissing = {
      ...legacyDoc,
      entities: legacyDoc.entities.map(e =>
        e.type === 'insert' && e.blockName === 'SYM' ? { ...e, exactAttributes: true, attributes: { ID: 'AX77' } } : e,
      ),
    };
    const reopenedMissing = deserializeProject(serializeProject(deliberateMissing), 'new-missing.f2d');
    expect(inserts(reopenedMissing.entities, 'SYM')[0].attributes).toEqual({ ID: 'AX77' });

    const newUnsyncedDesk = deserializeProject(serializeProject(legacyDoc), 'new-desk.f2d');
    expect(inserts(newUnsyncedDesk.entities, 'SYM')[0].attributes).toEqual({ ID: 'AX77' });
  }, 30000);
});

describe('attribute dialog texts (user test R1 B3)', () => {
  const keys = ['Sync 1 copy of "{v0}"', 'Sync {v0} copies of "{v1}"', '{v0} of 1 copy to update', '{v0} of {v1} copies to update',
    'Sync {v0}', 'Sync 1 copy', 'Sync all {v0} copies', 'attr-field::A field', '{v0} (1 field)', '{v0} ({v1} fields)', 'a copy of {v0}',
    'the block', 'with snaps', 'live preview; snaps work in Model Space only'];
  const langs = ['da', 'de', 'en', 'es', 'fr', 'it', 'nl', 'no', 'pl', 'pt', 'sv', 'tr', 'zh'];
  it('every new text is in all 13 language files', async () => {
    const fsModName = 'node:fs';
    const fs = (await import(/* @vite-ignore */ fsModName)) as { readFileSync: (p: string, enc: string) => string };
    const dicts = Object.fromEntries(langs.map(l => [l, JSON.parse(fs.readFileSync(`src/locales/ui/${l}.json`, 'utf8')) as Record<string, string>]));
    for (const l of langs) for (const key of keys) expect(Object.prototype.hasOwnProperty.call(dicts[l], key), `${l}: ${key}`).toBe(true);
    expect(dicts.da['Sync {v0} copies of "{v1}"']).toBe('Synk. {v0} kopier af "{v1}"');
    expect(dicts.da['attr-field::A field']).toBe('Et felt');
    expect(dicts.en['Sync 1 copy of "{v0}"']).toBe('Sync 1 copy of "{v0}"');
  });
});

describe('public sample files', () => {
  const read = async (p: string) => {
    const fsModName = 'node:fs';
    const fs = (await import(/* @vite-ignore */ fsModName)) as { readFileSync: (p: string) => Uint8Array };
    return new Uint8Array(fs.readFileSync(p));
  };

  it('r12 sample: a copy without ATTRIBs gets no empty attributes, CONSTANT_ATT is constant, the extra value shows', async () => {
    const bytes = await read('test-lab/corpus/public/dxf/r12-ac1009-sample.dxf');
    const doc = parseDxfBytesWithStats(bytes, 'r12-ac1009-sample.dxf').doc;
    expect(doc.blocks.MY_BLOCK_V2.attDefs?.find(d => d.tag === 'CONSTANT_ATT')?.constant).toBe(true);
    const counts = (d: CadDocument) => Object.values(shown(d)).reduce((n, r) => n + r.length, 0);
    expect(counts(doc)).toBe(6);
    expect(Object.values(shown(doc)).flat().map(r => r[1])).toContain('my multi line text for the attrrib');
    const s1 = writeDxf(doc);
    expect(attribCount(s1)).toBe(4);
    expect(attribCount(writeDxf(openDxf(s1)))).toBe(4);
    expect(shown(openDxf(s1))).toEqual(shown(doc));
  }, 60000);

  it('r2018 DWG sample: 4 attribute values saved, not 9', async () => {
    const doc = (await parseDwg(await read('test-lab/corpus/public/dwg/r2018-ac1032-sample.dwg'), 'r2018-ac1032-sample.dwg')).doc;
    expect(attribCount(writeDxf(doc))).toBe(4);
    const again = await viaDwg(doc);
    expect(attribCount(writeDxf(again))).toBe(4);
    expect(shown(again)).toEqual(shown(doc));
  }, 60000);

  it('a pre-R13 DWG keeps showing the block default (LibreDWG gives those copies no ATTRIBs)', async () => {
    const doc = (await parseDwg(await read('test-lab/corpus/public/dwg/r09-ac1004-entities.dwg'), 'r09.dwg')).doc;
    expect(Object.values(shown(doc)).flat().map(r => r[1])).toEqual(['3']);
  }, 60000);
});
