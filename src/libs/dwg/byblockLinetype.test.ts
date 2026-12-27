import { describe, expect, it } from 'vitest';
import { createBlankDocument, type CadDocument, type CadEntity, type InsertEntity, type XrefEntity } from '@core/index';
import { parseDxf } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { parseDwg, writeDwgR2000 } from './index';
import { dwgLinetypeFromFlags } from './reader';

// dwg-byblock-linjetype-01: an object inside a block with linetype ByBlock takes the linetype of the block copy
// (a dashed door swing). A DWG from R2000 on stores ByLayer, ByBlock and Continuous as a two-bit flag with no
// linetype handle, so a reader that only follows the handle opened such an object as ByLayer, drawn solid.

const base = { layer: '0', color: '#0000ff', lineweight: 0.25, ltscale: 1 };
const line = (id: string, linetype: string, y = 0): CadEntity =>
  ({ ...base, id, linetype, type: 'line', p1: { x: 0, y }, p2: { x: 100, y } }) as CadEntity;
const arc = (id: string, linetype: string): CadEntity =>
  ({ ...base, id, linetype, type: 'arc', center: { x: 0, y: 0 }, radius: 90, startAngle: 0, endAngle: Math.PI / 2 }) as CadEntity;
const polyline = (id: string, linetype: string): CadEntity =>
  ({ ...base, id, linetype, type: 'polyline', closed: false, vertices: [{ x: 0, y: 0 }, { x: 50, y: 20 }, { x: 100, y: 0 }] }) as CadEntity;
const text = (id: string, linetype: string): CadEntity =>
  ({ ...base, id, linetype, type: 'text', position: { x: 0, y: -20 }, text: 'Dør', height: 5, rotation: 0 }) as CadEntity;
const insert = (id: string, blockName: string, linetype: string, extra: Partial<InsertEntity> = {}): CadEntity =>
  ({ ...base, linetype, id, type: 'insert', blockName, position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, ...extra }) as CadEntity;

function doc(): CadDocument {
  const d = createBlankDocument('byblock', 'mm');
  d.entities = [];
  d.layers.push({ ...d.layers[0], name: 'STIPLET', linetype: 'DASHED' });
  return d;
}

const dwgAgain = async (d: CadDocument) => (await parseDwg(writeDwgR2000(d), 'again.dwg')).doc;
const dxfAgain = (d: CadDocument) => parseDxf(writeDxf(d), 'again.dxf');
const blockLinetypes = (d: CadDocument, name: string) => d.blocks[name]?.entities.map((e) => e.linetype);

describe('DWG keeps ByBlock, ByLayer, Continuous and a named linetype apart', () => {
  it('the two-bit flag of R2000 and later', () => {
    expect(dwgLinetypeFromFlags(0, '')).toBe('ByLayer');
    expect(dwgLinetypeFromFlags(1, '')).toBe('ByBlock');
    expect(dwgLinetypeFromFlags(2, '')).toBe('Continuous');
    expect(dwgLinetypeFromFlags(3, 'HIDDEN')).toBe('HIDDEN');
    // R13/R14 and a reader without the flag: the name from the handle, as before.
    expect(dwgLinetypeFromFlags(undefined, 'ByBlock')).toBe('ByBlock');
    expect(dwgLinetypeFromFlags(undefined, '')).toBe('');
    // A name found through a handle wins over a flag that disagrees with it.
    expect(dwgLinetypeFromFlags(1, 'DASHED')).toBe('DASHED');
  });

  it('a ByBlock object in a block copy with DASHED stays ByBlock (line, arc, polyline, text)', async () => {
    const d = doc();
    d.blocks.K = { name: 'K', basePoint: { x: 0, y: 0 }, entities: [line('l', 'BYBLOCK'), arc('a', 'BYBLOCK'), polyline('p', 'BYBLOCK'), text('t', 'BYBLOCK')] };
    d.entities = [insert('k', 'K', 'DASHED')];
    expect(blockLinetypes(await dwgAgain(d), 'K')).toEqual(['BYBLOCK', 'BYBLOCK', 'BYBLOCK', 'BYBLOCK']);
    expect(blockLinetypes(dxfAgain(d), 'K')).toEqual(['BYBLOCK', 'BYBLOCK', 'BYBLOCK', 'BYBLOCK']);
    expect((await dwgAgain(d)).entities.find((e) => e.type === 'insert')?.linetype).toBe('DASHED');
  });

  it('ByLayer, ByBlock, Continuous and a named pattern side by side, on a dashed layer', async () => {
    const d = doc();
    const own = [line('bl', 'BYLAYER', 0), line('bb', 'BYBLOCK', 10), line('co', 'CONTINUOUS', 20), line('hi', 'HIDDEN', 30)].map(
      (e) => ({ ...e, layer: 'STIPLET' }) as CadEntity,
    );
    d.blocks.M = { name: 'M', basePoint: { x: 0, y: 0 }, entities: own };
    d.entities = [insert('m', 'M', 'DASHDOT'), ...own.map((e) => ({ ...e, id: `top-${e.id}` }) as CadEntity)];
    const want = ['BYLAYER', 'BYBLOCK', 'CONTINUOUS', 'HIDDEN'];
    const again = await dwgAgain(d);
    expect(blockLinetypes(again, 'M')).toEqual(want);
    expect(again.entities.filter((e) => e.type === 'line').map((e) => e.linetype)).toEqual(want);
  });

  it('block in block and a mirrored copy keep ByBlock through three DWG saves', async () => {
    let d = doc();
    d.blocks.INNER = { name: 'INNER', basePoint: { x: 0, y: 0 }, entities: [arc('a', 'BYBLOCK')] };
    d.blocks.OUTER = { name: 'OUTER', basePoint: { x: 0, y: 0 }, entities: [insert('in', 'INNER', 'BYBLOCK'), line('l', 'BYBLOCK')] };
    d.entities = [insert('o', 'OUTER', 'DASHED'), insert('mir', 'OUTER', 'HIDDEN', { scaleX: -1 })];
    for (let i = 0; i < 3; i++) {
      d = await dwgAgain(d);
      expect(blockLinetypes(d, 'INNER'), `save ${i + 1}`).toEqual(['BYBLOCK']);
      expect(blockLinetypes(d, 'OUTER'), `save ${i + 1}`).toEqual(['BYBLOCK', 'BYBLOCK']);
      expect(d.entities.filter((e) => e.type === 'insert').map((e) => e.linetype), `save ${i + 1}`).toEqual(['DASHED', 'HIDDEN']);
    }
  });

  it('a ByBlock object in an XREF stays ByBlock', async () => {
    const d = doc();
    const ref: XrefEntity = {
      ...base, linetype: 'DASHED', id: 'x', type: 'xref', name: 'Link', fileName: 'Link.dwg', position: { x: 0, y: 0 },
      scaleX: 1, scaleY: 1, rotation: 0, opacity: 1, loaded: true, entities: [arc('xa', 'BYBLOCK'), line('xl', 'CONTINUOUS')],
    } as XrefEntity;
    d.entities = [ref];
    const back = (await dwgAgain(d)).entities[0] as XrefEntity;
    expect(back.type).toBe('xref');
    expect(back.linetype).toBe('DASHED');
    expect(back.entities.map((e) => e.linetype)).toEqual(['BYBLOCK', 'CONTINUOUS']);
  });

  it('color ByBlock in a block stays ByBlock', async () => {
    const d = doc();
    d.blocks.C = { name: 'C', basePoint: { x: 0, y: 0 }, entities: [{ ...line('c', 'BYBLOCK'), color: 'BYBLOCK' } as CadEntity] };
    d.entities = [{ ...insert('c', 'C', 'DASHED'), color: '#ff0000' } as CadEntity];
    const e = (await dwgAgain(d)).blocks.C.entities[0];
    expect(e.color).toBe('BYBLOCK');
    expect(e.linetype).toBe('BYBLOCK');
  });
});
