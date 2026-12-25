import { expect, it } from 'vitest';
import { createBlankDocument, createPdfUnderlayEntity, makeBaseProps, type CadDocument, type SaveOrigin } from '@core/index';
import { verifyDrawingSave } from '@export/verifyDrawingSave';
import { parseDxfBytesWithStats } from './parser';
import { preserveComplexDxf, rememberComplexDxf } from './preserveComplexDxf';
import { summarizeDxfExportSimplifications, writeDxf } from './writer';

// Synthetic third-party records. A file generated entirely by our writer already has
// these annotations exploded and would never exercise the original-file save path.
const annotations = [
  '0','LEADER','5','A100','330','10','100','AcDbEntity','8','0','100','AcDbLeader',
  '10','1','20','2','10','3','20','4',
  '0','ACAD_TABLE','5','A101','330','10','100','AcDbEntity','8','0','100','AcDbBlockReference',
  '10','5','20','6','100','AcDbTable','91','1','92','1','1','A1','999','opaque data','',
].join('\n');

function open(eol = '\n', extra = '') {
  const d = createBlankDocument();
  d.entities = [{...makeBaseProps(d), type:'line', id:'l', dxfHandle:'ABCD', p1:{x:1,y:2}, p2:{x:3,y:4}}];
  const raw = writeDxf(d, {version:'AC1024'})
    .replace('2\nENTITIES\n', '2\nENTITIES\n' + annotations + extra)
    .replace(/\n/g, eol);
  const bytes = new TextEncoder().encode(raw);
  const origin: SaveOrigin = {id:'a', destination:{key:'a',name:'test.dxf'}, dxfVersion:'AC1024'};
  const {doc, skippedCount} = parseDxfBytesWithStats(bytes,'test');
  expect(skippedCount).toBe(0);
  expect(doc.entities.map(e => e.type)).toEqual(['leader','table','line']);
  expect(summarizeDxfExportSimplifications(doc)).toHaveLength(2);
  rememberComplexDxf(origin, bytes.buffer, doc);
  return {raw, origin, doc};
}

function addCircle(doc: CadDocument): CadDocument {
  return {...doc, entities:[...doc.entities, {...makeBaseProps(doc), type:'circle', id:'c', center:{x:4,y:3}, radius:2}]};
}

it.each(['\n','\r\n'])('retains the original table and leader across edits, repeat saves and Undo (%j)', async eol => {
  const {raw, origin, doc} = open(eol);
  const edited = addCircle(doc);
  const line = edited.entities[2];
  if (line.type !== 'line') throw Error();
  edited.entities[2] = {...line, p2:{x:17,y:22}};
  for (const snapshot of [edited, edited, {...doc, entities:doc.entities.slice(0,2)}, doc]) {
    const blob = await preserveComplexDxf(origin, snapshot);
    expect(blob).toBeDefined();
    expect(await verifyDrawingSave(snapshot, blob!, 'test.dxf')).toBe(true);
    const text = await blob!.text();
    expect(text).toContain(annotations.replace(/\n/g,eol));
    if (snapshot === doc) expect(text).toBe(raw);
    if (snapshot === edited) {
      expect(text.split(eol+'CIRCLE'+eol)).toHaveLength(2);
      expect(text).toContain(['CIRCLE','5','ABCE','330','10'].join(eol));
      expect(text).toContain(['$HANDSEED','5','ABCF'].join(eol));
    }
  }
});

it('refuses to write a changed table, layer definitions, unsupported new entities or a retargeted file', async () => {
  const {origin,doc} = open();
  const edited = structuredClone(doc);
  const table = edited.entities[1];
  if (table.type !== 'table') throw Error();
  table.cells[0][0] = 'Changed';
  expect(await preserveComplexDxf(origin, edited)).toBeUndefined();
  expect(await preserveComplexDxf(origin, {...doc,layers:[]})).toBeUndefined();
  expect(await preserveComplexDxf(origin, {...doc,entities:[...doc.entities,{...table,id:'second'}]})).toBeUndefined();
  expect(await preserveComplexDxf({...origin},doc)).toBeUndefined();
  origin.destination!.key = 'another';
  expect(await preserveComplexDxf(origin,doc)).toBeUndefined();
});

it('does not erase a referenced object or touch the source when edits cannot be verified', async () => {
  const {origin,doc,raw} = open('\n','340\nABCD\n');
  expect(await preserveComplexDxf(origin, {...doc,entities:doc.entities.slice(0,2)})).toBeUndefined();
  expect(await (await preserveComplexDxf(origin,doc))!.text()).toBe(raw);
  origin.protectExisting = true;
  expect(await preserveComplexDxf(origin,doc)).toBeUndefined();
});

it('never splices a new PDF underlay into the original DXF: the normal save names it first (underlag-i-dxf-01)', async () => {
  const {origin, doc} = open();
  const page = [{...makeBaseProps(doc), type:'line' as const, id:'p', p1:{x:0,y:0}, p2:{x:10,y:0}}];
  const withUnderlay = createPdfUnderlayEntity(doc, {fileName:'plan.pdf', pages:[page], width:10, height:10}).doc;
  expect(await preserveComplexDxf(origin, withUnderlay)).toBeUndefined();
  expect(await preserveComplexDxf(origin, addCircle(doc))).toBeDefined();
});
