import { describe, expect, it } from 'vitest';
import { decodeDrawingText, looksLikeBinaryDwg, looksLikeDxf, utf16ToUtf8 } from './drawingSniff';
import { createFloorPlanSample } from './samples';
import { deserializeProject, serializeProject } from '../export/projectIO';
import { deserializeTemplate, serializeTemplate } from '../export/templateIO';
import { parseDxfBytesAsync } from '@dxf/parser';

// node:fs without Node typings in the app's tsconfig (as in v5GapFeatures.test.ts).
const fsName = 'node:fs';
const { readFileSync } = (await import(/* @vite-ignore */ fsName)) as { readFileSync: (p: string) => Uint8Array };

// gns-importfejl-01: an opened file is read by what it holds, not only by its name.
const ascii = (s: string) => new TextEncoder().encode(s);
const DXF = ['  0', 'SECTION', '  2', 'ENTITIES', '  0', 'LINE', '  8', '0', ' 10', '0', ' 20', '0', ' 11', '100', ' 21', '0',
  '  0', 'CIRCLE', '  8', '0', ' 10', '50', ' 20', '40', ' 40', '20', '  0', 'ENDSEC', '  0', 'EOF', ''].join('\r\n');
const utf16 = (text: string, order: 'le' | 'be', bom = true) => {
  const out = new Uint8Array((text.length + (bom ? 1 : 0)) * 2);
  const units = [...(bom ? [0xfeff] : []), ...Array.from(text, c => c.charCodeAt(0))];
  units.forEach((u, i) => {
    out[i * 2 + (order === 'le' ? 0 : 1)] = u & 0xff;
    out[i * 2 + (order === 'le' ? 1 : 0)] = u >> 8;
  });
  return out;
};

describe('looksLikeDxf (finde-fejl K1: a DXF saved with a .dwg name)', () => {
  it.each([
    ['ASCII DXF', ascii(DXF)],
    ['ASCII DXF with UTF-8 BOM', new Uint8Array([0xef, 0xbb, 0xbf, ...ascii(DXF)])],
    ['DXF that starts with a 999 comment', ascii('999\ncreated by hand\n  0\nSECTION\n')],
    ['DXF cut off after its first group', ascii('  0\r\nS')],
    ['binary DXF', ascii('AutoCAD Binary DXF\r\n\x1a\0')],
  ])('%s is a DXF', (_, bytes) => expect(looksLikeDxf(bytes)).toBe(true));

  it.each([
    ['binary DWG', ascii('AC1015\0\0\0\0\0\0')],
    ['plain text', ascii('bracket 120 x 60')],
    ['a Desk2D drawing', ascii('{"schemaVersion":4,"document":{}}')],
    ['an empty file', new Uint8Array()],
    ['a PDF', ascii('%PDF-1.7\n')],
  ])('%s is not a DXF', (_, bytes) => expect(looksLikeDxf(bytes)).toBe(false));

  it('tells a real DWG from a DXF', () => {
    const dwg = readFileSync('test-lab/corpus/public/dwg/r2000-ac1015-example.dwg');
    expect(looksLikeBinaryDwg(dwg)).toBe(true);
    expect(looksLikeDxf(dwg)).toBe(false);
    expect(looksLikeBinaryDwg(ascii(DXF))).toBe(false);
  });
});

describe('decodeDrawingText: a Desk2D drawing saved as UTF-16 still opens', () => {
  const doc = createFloorPlanSample();
  const json = serializeProject(doc);
  const count = deserializeProject(json).entities.length;

  it.each([
    ['UTF-16 LE with BOM', utf16(json, 'le')],
    ['UTF-16 BE with BOM', utf16(json, 'be')],
    ['UTF-16 LE without BOM', utf16(json, 'le', false)],
    ['UTF-16 BE without BOM', utf16(json, 'be', false)],
    ['UTF-8 with BOM', new Uint8Array([0xef, 0xbb, 0xbf, ...ascii(json)])],
    ['UTF-8', ascii(json)],
  ])('%s', (_, bytes) => {
    expect(count).toBeGreaterThan(10);
    expect(deserializeProject(decodeDrawingText(bytes)).entities.length).toBe(count);
  });

  it('keeps non-ASCII text (æøå, 中文) in a UTF-16 drawing', () => {
    const named = serializeProject({ ...doc, layers: [...doc.layers, { ...doc.layers[0], name: 'Væg æøå 墙' }] });
    expect(deserializeProject(decodeDrawingText(utf16(named, 'le'))).layers.some(l => l.name === 'Væg æøå 墙')).toBe(true);
  });

  it('reads a UTF-16 JSON template (.dwt / .f2dt)', () => {
    const template = serializeTemplate(doc, 'Sheet');
    expect(() => deserializeTemplate(new TextDecoder().decode(utf16(template, 'le')), 'Sheet')).toThrow();
    expect(deserializeTemplate(decodeDrawingText(utf16(template, 'le')), 'Sheet').layers.length).toBe(doc.layers.length);
  });

  it('fails without it: UTF-16 is not valid JSON for the plain decoder', () => {
    expect(() => deserializeProject(new TextDecoder().decode(utf16(json, 'le')))).toThrow(SyntaxError);
  });
});

describe('utf16ToUtf8: a DXF saved as UTF-16 opens like the UTF-8 file', () => {
  it.each(['le', 'be'] as const)('UTF-16 %s', async order => {
    const bytes = utf16(DXF.replace('LINE\r\n  8\r\n0', 'LINE\r\n  8\r\nVæg'), order);
    const converted = utf16ToUtf8(bytes);
    expect(converted).not.toBeNull();
    const res = await parseDxfBytesAsync(converted!, 'utf16.dxf', {});
    expect(res.doc.entities.length).toBe(2);
    expect(res.doc.entities.some(e => e.layer === 'Væg')).toBe(true);
    await expect(parseDxfBytesAsync(bytes, 'utf16.dxf', {})).rejects.toThrow();
  });

  it('leaves other files alone', () => {
    expect(utf16ToUtf8(ascii(DXF))).toBeNull();
    expect(utf16ToUtf8(new Uint8Array())).toBeNull();
  });
});
