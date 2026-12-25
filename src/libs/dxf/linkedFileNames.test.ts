import { describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, type CadDocument, type CadEntity, type ImageEntity } from '@core/index';
import { decodeDxfBytes, parseDxf } from './parser';
import { writeDxf } from './writer';

/**
 * K1 of finde-fejl-20261225-0543: a picture named "Grundplan æøå.png" was linked as "Grundplan Ã¦Ã¸Ã¥.png" after
 * saving as DXF. The file is AC1015 with ANSI_1252, but the IMAGEDEF path went out raw (UTF-8 bytes), while layer and
 * text names are written as \U+XXXX. Saving and opening must give the same name back, and an XREF path too.
 */

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACgAAAAUCAIAAABwJOjsAAAAL0lEQVR42mO4syWKbCRHAWIYtXjU4lGLRy0m32KbKLKRHAVo1OJRi0ctHrWYbAQAu1EXHQF3KLYAAAAASUVORK5CYII=';
const NAMES = ['Grundplan æøå.png', 'Plan 图 ÆØÅ.png'];

/** What a save gives on disk (the text as UTF-8 bytes) and what opening that file reads. */
const saveAndOpen = (doc: CadDocument) => {
  const text = writeDxf(doc);
  return { text, back: parseDxf(decodeDxfBytes(new TextEncoder().encode(text)), 'back.dxf') };
};

function withPictures(): CadDocument {
  const doc = createBlankDocument('Names');
  NAMES.forEach((name, i) => doc.entities.push({ ...makeBaseProps(doc), id: `img${i}`, type: 'image', layer: '0', name,
    position: { x: i * 200, y: 0 }, width: 100, height: 50, rotation: 0, opacity: 1, dataUrl: PNG } as CadEntity));
  return doc;
}

describe('file names with æøå and 图 in DXF links (K1 of 0543)', () => {
  it('a picture keeps its file name after saving as DXF and opening it again', () => {
    const { text, back } = saveAndOpen(withPictures());
    const files = back.entities.filter((e): e is ImageEntity => e.type === 'image').map((e) => e.file);
    expect(files).toEqual(NAMES);
    // The file stays 7-bit, as its ANSI_1252 code page needs: the names are written as \U+XXXX like layer names.
    expect([...text].every((ch) => ch.charCodeAt(0) < 0x80)).toBe(true);
    expect(text).toContain('Grundplan \\U+00E6\\U+00F8\\U+00E5.png');
    // The key in ACAD_IMAGE_DICT uses the same encoding.
    expect(text).toMatch(/\n\s*3\r?\nGrundplan \\U\+00E6\\U\+00F8\\U\+00E5\r?\n/);
  });

  it('an XREF path keeps its name too', () => {
    const doc = createBlankDocument('Xref');
    doc.blocks = { ...doc.blocks, 'Plan æøå': { name: 'Plan æøå', basePoint: { x: 0, y: 0 }, entities: [], xref: { path: 'Tegninger/Plan æøå 图.dwg' } } };
    doc.entities.push({ ...makeBaseProps(doc), id: 'ins', type: 'insert', layer: '0', blockName: 'Plan æøå', position: { x: 0, y: 0 },
      scaleX: 1, scaleY: 1, rotation: 0 } as CadEntity);
    const { text, back } = saveAndOpen(doc);
    expect(back.blocks['Plan æøå']?.xref?.path).toBe('Tegninger/Plan æøå 图.dwg');
    expect([...text].every((ch) => ch.charCodeAt(0) < 0x80)).toBe(true);
  });

  it('plain names are written as before', () => {
    const doc = createBlankDocument('Plain');
    doc.entities.push({ ...makeBaseProps(doc), id: 'img', type: 'image', layer: '0', name: 'scan.png',
      position: { x: 0, y: 0 }, width: 100, height: 50, rotation: 0, opacity: 1, dataUrl: PNG } as CadEntity);
    const { text, back } = saveAndOpen(doc);
    expect(text).toMatch(/\n\s*1\r?\nscan\.png\r?\n/);
    expect(text).toMatch(/\n\s*3\r?\nscan\r?\n/);
    expect((back.entities.find((e) => e.type === 'image') as ImageEntity).file).toBe('scan.png');
  });
});
