import { beforeAll, describe, expect, it } from 'vitest';
import {
  bindXrefIntoDocument,
  createBlankDocument,
  loadAppLanguage,
  makeBaseProps,
  SUPPORTED_APP_LANGUAGES,
  type CadDocument,
  type CadEntity,
  type Layer,
  type XrefEntity,
} from '@core/index';
import { commandHistoryLine } from '@core/commandDisplay';
import { handleCommandInput, startCommand, type CommandActionResult } from './commandRunner';

/**
 * lag-navne-store-smaa-01 (facit F8, F9, F11, F12). The commands that create, rename or merge layers treat "DØR" and
 * "dør" as one name, as opening does: -LAYER New no longer says "Created" for a layer it did not create, and XBIND
 * puts the objects of an external reference on the drawing's own spelling instead of adding a second one.
 */

beforeAll(async () => {
  await Promise.all(SUPPORTED_APP_LANGUAGES.filter((l) => l !== 'en').map((l) => loadAppLanguage(l)));
});

const layer = (name: string, extra: Partial<Layer> = {}): Layer => ({
  name, color: '#e6edf3', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true, ...extra,
});
const line = (doc: CadDocument, id: string, layerName: string, y = 0): CadEntity =>
  ({ ...makeBaseProps(doc), id, type: 'line', layer: layerName, p1: { x: 0, y }, p2: { x: 100, y } }) as unknown as CadEntity;

function drawing(): CadDocument {
  const doc = createBlankDocument('Navne', 'mm');
  doc.layers = [layer('0'), layer('dør', { color: '#ff0000' }), layer('kılıf'), layer('Væg')];
  doc.entities = [line(doc, 'd1', 'dør', 0), line(doc, 'v1', 'Væg', 10)];
  doc.currentLayer = '0';
  return doc;
}

/** Runs a command with typed answers like a user, applying each drawing change. */
function run(name: string, doc: CadDocument, answers: string[]): { doc: CadDocument; logs: string[]; last: CommandActionResult } {
  let res = startCommand(name, doc, new Set());
  const logs = [...(res.logs ?? [])];
  for (const a of answers) {
    expect(res.nextState, `waiting for "${a}"`).not.toBeNull();
    res = handleCommandInput(res.nextState!, a, doc, null, 1);
    logs.push(...(res.logs ?? []));
    if (res.docPatch) doc = res.docPatch(doc);
  }
  return { doc, logs, last: res };
}

describe('-LAYER New and Make (F8)', () => {
  it('"DØR" after "dør" creates nothing and says the layer exists, in every language', () => {
    const before = drawing();
    const { doc, logs, last } = run('-LAYER', before, ['N', 'DØR']);
    expect(doc.layers.map((l) => l.name)).toEqual(['0', 'dør', 'kılıf', 'Væg']);
    expect(logs.some((l) => /Created/.test(l))).toBe(false);
    expect(logs).toContain('-LAYER: Layer "dør" already exists. No layer created.');
    expect(last.pushUndo).toBe(false);
    for (const lang of SUPPORTED_APP_LANGUAGES.filter((l) => l !== 'en')) {
      const shown = commandHistoryLine('-LAYER: Layer "dør" already exists. No layer created.', lang);
      expect(shown, lang).not.toContain('already exists');
      expect(shown, lang).toContain('"dør"');
    }
  });

  it('a list creates only the new names and names the existing ones', () => {
    const { doc, logs } = run('-LAYER', drawing(), ['N', 'Tag,DØR,VÆG,KILIF,Tag']);
    expect(doc.layers.map((l) => l.name)).toEqual(['0', 'dør', 'kılıf', 'Væg', 'Tag']);
    expect(logs).toEqual(expect.arrayContaining([
      '-LAYER: Created layer(s) Tag.',
      '-LAYER: Layer "dør" already exists. No layer created.',
      '-LAYER: Layer "Væg" already exists. No layer created.',
      '-LAYER: Layer "kılıf" already exists. No layer created.',
    ]));
  });

  it('Make with "VÆG" makes the existing "Væg" current instead of adding a twin', () => {
    const { doc } = run('-LAYER', drawing(), ['M', 'VÆG']);
    expect(doc.layers.map((l) => l.name)).toEqual(['0', 'dør', 'kılıf', 'Væg']);
    expect(doc.currentLayer).toBe('Væg');
  });
});

describe('RENAME and LAYMRG with Nordic letters (F9)', () => {
  it('RENAME refuses a name taken in another letter case and allows a letter-case-only change', () => {
    const taken = run('RENAME', drawing(), ['LA', 'Væg', 'DØR']);
    expect(taken.logs.at(-1)).toBe('RENAME: The name "DØR" is already used by "dør". Type another name.');
    const ok = run('RENAME', drawing(), ['LA', 'VÆG', 'VÆG']);
    expect(ok.doc.layers.map((l) => l.name)).toContain('VÆG');
    expect(ok.doc.entities.find((e) => e.id === 'v1')?.layer).toBe('VÆG');
  });

  it('LAYMRG finds "dør" when "DØR" is typed and merges it into "Væg"', () => {
    const doc = drawing();
    const start = startCommand('LAYMRG', doc, new Set());
    const src = handleCommandInput(start.nextState!, 'DØR', doc, null, 1);
    expect(src.nextState?.prompt).toContain('Merging away "dør"');
    const more = handleCommandInput(src.nextState!, '', doc, null, 1);
    const target = handleCommandInput(more.nextState!, 'VÆG', doc, null, 1);
    expect(target.nextState?.prompt).toContain('Layer "dør" disappears and "Væg" stays');
    const done = handleCommandInput(target.nextState!, '', doc, null, 1);
    const after = done.docPatch!(doc);
    expect(after.layers.map((l) => l.name)).toEqual(['0', 'kılıf', 'Væg']);
    expect(after.entities.find((e) => e.id === 'd1')?.layer).toBe('Væg');
  });
});

describe('XBIND (F11)', () => {
  const withXref = (): CadDocument => {
    const doc = createBlankDocument('Host', 'mm');
    doc.layers = [layer('0'), layer('Wall', { color: '#ff0000' })];
    doc.blocks.plan = { name: 'plan', basePoint: { x: 0, y: 0 }, entities: [] };
    const xr = {
      ...makeBaseProps(doc), id: 'x', type: 'xref', name: 'PLAN', fileName: 'plan.dxf', position: { x: 0, y: 0 },
      scaleX: 1, scaleY: 1, rotation: 0, loaded: true, entities: [line(doc, 'c1', 'WALL'), line(doc, 'c2', 'Dør')],
    } as unknown as XrefEntity;
    doc.entities = [xr];
    return doc;
  };

  it('Insert puts the objects on the drawing\'s own spelling and never adds a second', () => {
    const out = bindXrefIntoDocument(withXref(), 'x', 'insert');
    expect(out.layers.map((l) => l.name)).toEqual(['0', 'Wall', 'Dør']);
    expect(out.layers.find((l) => l.name === 'Wall')?.color).toBe('#ff0000');
    const block = Object.values(out.blocks).find((b) => b.entities.some((e) => e.id === 'c1' || e.layer === 'Wall'));
    expect(block?.entities.map((e) => e.layer)).toEqual(['Wall', 'Dør']);
  });

  it('the block name of the bound reference is never a second spelling of a block the drawing has', () => {
    const out = bindXrefIntoDocument(withXref(), 'x', 'bind');
    expect(Object.keys(out.blocks).sort()).toEqual(['PLAN_1', 'plan']);
  });

  it.each(['bind', 'insert'] as const)('%s three times adds no layer and no block after the first (lag-navne-store-smaa-02)', (mode) => {
    const xrefLike = (doc: CadDocument, id: string, wall: string) => ({
      ...makeBaseProps(doc), id, type: 'xref', name: 'PLAN', fileName: 'plan.dxf', position: { x: 0, y: 0 },
      scaleX: 1, scaleY: 1, rotation: 0, loaded: true, entities: [line(doc, `${id}c1`, wall), line(doc, `${id}c2`, 'Dør')],
    }) as unknown as XrefEntity;
    let doc = withXref();
    doc = { ...doc, entities: [...doc.entities, xrefLike(doc, 'x2', 'wall'), xrefLike(doc, 'x3', 'Wall')] };
    const sizes: number[][] = [];
    for (const id of ['x', 'x2', 'x3']) {
      doc = bindXrefIntoDocument(doc, id, mode);
      sizes.push([doc.layers.length, Object.keys(doc.blocks).length]);
    }
    expect(sizes[1]).toEqual(sizes[0]);
    expect(sizes[2]).toEqual(sizes[0]);
    const inserts = doc.entities.filter((e) => e.type === 'insert').map((e) => (e as { blockName: string }).blockName);
    expect(inserts).toEqual(['PLAN_1', 'PLAN_1', 'PLAN_1']);
    expect(doc.layers.find((l) => l.name === 'Wall')?.color).toBe('#ff0000');
  });
});
