import { expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps } from '@core/index';
import { parseDwg } from '@dwg/reader';
import { dwg2018Copy, serializeDrawingDwg } from './drawingDwg';
import { serializeDrawingBlobForFormat, serializeDrawingForFormat } from './batchFileOps';

function drawing() {
  const doc = createBlankDocument();
  doc.entities = [{ ...makeBaseProps(doc), type: 'line', id: 'one', p1: { x: 0, y: 0 }, p2: { x: 25, y: 15 } }];
  return doc;
}

it('writes the same R2000 geometry for normal save, batch and Save As', async () => {
  const doc = drawing();
  const file = serializeDrawingDwg(doc);
  expect(new TextDecoder().decode(file.bytes.subarray(0, 6))).toBe('AC1015');
  expect(serializeDrawingForFormat(doc, 'dwg').bytes).toEqual(file.bytes);
  const blob = await serializeDrawingBlobForFormat(doc, 'dwg');
  expect(new Uint8Array(await blob.blob.arrayBuffer())).toEqual(file.bytes);
  expect((await parseDwg(file.bytes, 'check.dwg')).doc.entities[0]).toMatchObject({ type: 'line', p2: { x: 25, y: 15 } });
  doc.customProperties = { material: 'steel' };
  expect(serializeDrawingDwg(doc).notices).toContain('Custom properties omitted');
});

it('refuses to pass a fallback or wrong version off as a DWG 2018 copy', async () => {
  const doc = drawing();
  await expect(dwg2018Copy(doc, null)).rejects.toThrow('DWG 2018');
  await expect(dwg2018Copy(doc, async () => serializeDrawingDwg(doc).bytes.buffer)).rejects.toThrow('DWG 2018');
});
