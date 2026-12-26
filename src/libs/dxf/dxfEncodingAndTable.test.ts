import { describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  makeBaseProps,
  type CadDocument,
  type DimensionEntity,
  type LayoutConfig,
  type TableEntity,
} from '@core/index';
import { applyLegibleDimScale } from '@core/dimLegibility';
import { computeDimensionGeometry } from '@core/entityOps';
import { computePaperSheetTransform } from '@core/paperSheet';
import { ARIAL_CAP_EM, HELVETICA_CAP_EM } from '@core/textMetrics';
import { resolveDimensionCollisions } from '@core/v4BlockAndDataOps';
import { exportDocumentToPdf } from '@export/pdfExporter';
import { deserializeProject, serializeProject } from '@export/projectIO';
import { renderPlotPreview } from '../renderer/canvasRenderer';
import { decodeDxfBytes, parseDxf, parseDxfBytesAsync, parseDxfBytesWithStats } from './parser';
import { writeDxf } from './writer';

async function readFixtureBytes(relPath: string): Promise<Uint8Array> {
  const fsMod = 'node:fs';
  const pathMod = 'node:path';
  const fs = (await import(/* @vite-ignore */ fsMod)) as { readFileSync: (p: string) => Uint8Array };
  const path = (await import(/* @vite-ignore */ pathMod)) as { resolve: (...parts: string[]) => string };
  const cwd = (globalThis as unknown as { process: { cwd: () => string } }).process.cwd();
  return new Uint8Array(fs.readFileSync(path.resolve(cwd, relPath)));
}

const PT_PER_MM = 72 / 25.4;

function pdfTextRuns(bytes: Uint8Array): Array<{ text: string; capMm: number; fontPt: number }> {
  const raw = new TextDecoder('latin1').decode(bytes);
  const streams = [...raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)].map((m) => m[1]);
  const out: Array<{ text: string; capMm: number; fontPt: number }> = [];
  for (const stream of streams) {
    if (!/\bTj\b/.test(stream)) continue;
    const toks = stream.match(/\((?:\\.|[^\\)])*\)|\/[^\s/[\]()<>]+|[^\s[\]()<>/]+/g) ?? [];
    let fontPt = 0;
    let prevTok = '';
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i];
      if (t === 'Tf' && i >= 1) {
        const pt = Number(toks[i - 1]);
        if (Number.isFinite(pt)) fontPt = pt;
      } else if (t === 'Tj' && prevTok.startsWith('(') && prevTok.endsWith(')')) {
        const text = prevTok
          .slice(1, -1)
          .replace(/\\([0-7]{3})/g, (_, oct: string) => String.fromCharCode(parseInt(oct, 8)))
          .replace(/\\([()\\])/g, '$1');
        out.push({ text, fontPt, capMm: (fontPt * HELVETICA_CAP_EM) / PT_PER_MM });
      }
      prevTok = t;
    }
  }
  return out;
}

function makeDxfWithHeader(ver: string, codepage: string, body: string): string {
  return [
    '0', 'SECTION', '2', 'HEADER',
    '9', '$ACADVER', '1', ver,
    '9', '$DWGCODEPAGE', '3', codepage,
    '0', 'ENDSEC',
    body,
    '0', 'EOF',
    '',
  ].join('\n');
}

function makeRawBytes(prefix: string, rawPayload: number[], suffix: string): Uint8Array {
  const pre = Array.from(prefix, (c) => c.charCodeAt(0));
  const suf = Array.from(suffix, (c) => c.charCodeAt(0));
  return new Uint8Array([...pre, ...rawPayload, ...suf]);
}

describe('DXF character encoding (pre-R2007 UTF-8 recovery without breaking legacy codepages)', () => {
  it('decodes m² cleanly in r2000-ac1015-apartment.dxf across all byte readers (no mÂ²)', async () => {
    const bytes = await readFixtureBytes('test-lab/corpus/public/dxf/r2000-ac1015-apartment.dxf');
    const syncDoc = parseDxfBytesWithStats(bytes, 'apartment.dxf').doc;
    const asyncDoc = (await parseDxfBytesAsync(bytes, 'apartment.dxf')).doc;
    const textDoc = parseDxf(decodeDxfBytes(bytes), 'apartment.dxf');

    for (const doc of [syncDoc, asyncDoc, textDoc]) {
      const mtexts = doc.entities
        .filter((e): e is Extract<typeof e, { type: 'mtext' }> => e.type === 'mtext')
        .map((e) => e.text);
      expect(mtexts.some((t) => t.includes('34.6 m²'))).toBe(true);
      expect(mtexts.some((t) => t.includes('16.4 m²'))).toBe(true);
      expect(mtexts.some((t) => t.includes('7.7 m²'))).toBe(true);
      expect(mtexts.some((t) => t.includes('Â²'))).toBe(false);

      const tbl = doc.entities.find((e): e is TableEntity => e.type === 'table')!;
      expect(tbl).toBeDefined();
      const flatCells = tbl.cells.flat();
      expect(flatCells).toContain('34.6 m²');
      expect(flatCells).toContain('58.7 m²');
      expect(flatCells.some((c) => c.includes('Â²'))).toBe(false);
    }
  });

  it('recovers unambiguous UTF-8 in pre-R2007 ANSI_1252 files across scripts, layers, blocks, attributes, and round-trips on save/reopen', async () => {
    const body = [
      '0', 'SECTION', '2', 'TABLES',
      '0', 'TABLE', '2', 'LAYER',
      '0', 'LAYER', '2', 'Væg_Äöüß_Łódź', '70', '0', '62', '7', '6', 'Continuous',
      '0', 'ENDTAB',
      '0', 'ENDSEC',
      '0', 'SECTION', '2', 'BLOCKS',
      '0', 'BLOCK', '8', '0', '2', 'Dør_Büro_Ø20', '70', '2', '10', '0', '20', '0',
      '0', 'LINE', '8', '0', '10', '0', '20', '0', '11', '100', '21', '0',
      '0', 'ATTDEF', '8', '0', '10', '0', '20', '0', '40', '5', '1', 'Standard_æøå', '2', 'MÆRKE', '3', 'Størrelse', '70', '0',
      '0', 'ENDBLK',
      '0', 'ENDSEC',
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'TEXT', '8', 'Væg_Äöüß_Łódź', '10', '0', '20', '0', '40', '5', '1', 'æøå ÆØÅ äöüß Łódź część İstanbul ölçü 90° Ø20 ±0.5 12 m²',
      '0', 'INSERT', '8', 'Væg_Äöüß_Łódź', '2', 'Dør_Büro_Ø20', '10', '10', '20', '20', '66', '1',
      '0', 'ATTRIB', '8', 'Væg_Äöüß_Łódź', '10', '10', '20', '20', '40', '5', '1', 'København Ø25 ±1° 18 m²', '2', 'MÆRKE',
      '0', 'SEQEND',
      '0', 'ENDSEC',
    ].join('\n');
    const utf8Bytes = new TextEncoder().encode(makeDxfWithHeader('AC1015', 'ANSI_1252', body));

    const parsed = parseDxfBytesWithStats(utf8Bytes, 'utf8_in_ac1015.dxf').doc;
    const parsedFromStr = parseDxf(decodeDxfBytes(utf8Bytes), 'utf8_in_ac1015.dxf');
    const parsedAsync = (await parseDxfBytesAsync(utf8Bytes, 'utf8_in_ac1015.dxf')).doc;

    for (const doc of [parsed, parsedFromStr, parsedAsync]) {
      expect(doc.layers.some((l) => l.name === 'Væg_Äöüß_Łódź')).toBe(true);
      expect(doc.blocks['Dør_Büro_Ø20']).toBeDefined();
      expect(doc.blocks['Dør_Büro_Ø20'].attDefs?.[0]?.tag).toBe('MÆRKE');
      expect(doc.blocks['Dør_Büro_Ø20'].attDefs?.[0]?.prompt).toBe('Størrelse');
      expect(doc.blocks['Dør_Büro_Ø20'].attDefs?.[0]?.defaultValue).toBe('Standard_æøå');
      const txt = doc.entities.find((e): e is Extract<typeof e, { type: 'text' }> => e.type === 'text')!;
      expect(txt.text).toBe('æøå ÆØÅ äöüß Łódź część İstanbul ölçü 90° Ø20 ±0.5 12 m²');
      expect(txt.layer).toBe('Væg_Äöüß_Łódź');
      const ins = doc.entities.find((e): e is Extract<typeof e, { type: 'insert' }> => e.type === 'insert')!;
      expect(ins.blockName).toBe('Dør_Büro_Ø20');
      expect(ins.attributes?.['MÆRKE']).toBe('København Ø25 ±1° 18 m²');
    }

    // Save as DXF and reopen -> every character in text, layer, block, and attribute survives round-trip!
    const savedBytes = new TextEncoder().encode(writeDxf(parsed));
    const reopened = parseDxfBytesWithStats(savedBytes, 'reopened.dxf').doc;
    expect(reopened.layers.some((l) => l.name === 'Væg_Äöüß_Łódź')).toBe(true);
    expect(reopened.blocks['Dør_Büro_Ø20']).toBeDefined();
    const rtTxt = reopened.entities.find((e): e is Extract<typeof e, { type: 'text' }> => e.type === 'text')!;
    expect(rtTxt.text).toBe('æøå ÆØÅ äöüß Łódź część İstanbul ölçü 90° Ø20 ±0.5 12 m²');
    const rtIns = reopened.entities.find((e): e is Extract<typeof e, { type: 'insert' }> => e.type === 'insert')!;
    expect(rtIns.blockName).toBe('Dør_Büro_Ø20');
    expect(rtIns.attributes?.['MÆRKE']).toBe('København Ø25 ±1° 18 m²');

    // Save as .f2d and reopen too
    const f2dDoc = deserializeProject(serializeProject(parsed));
    expect(f2dDoc.layers.some((l) => l.name === 'Væg_Äöüß_Łódź')).toBe(true);
    expect(f2dDoc.blocks['Dør_Büro_Ø20']).toBeDefined();
    expect((f2dDoc.entities.find((e) => e.type === 'text') as any).text).toBe(
      'æøå ÆØÅ äöüß Łódź część İstanbul ölçü 90° Ø20 ±0.5 12 m²',
    );
    expect((f2dDoc.entities.find((e) => e.type === 'insert') as any).attributes?.['MÆRKE']).toBe(
      'København Ø25 ±1° 18 m²',
    );
  });

  it('never breaks genuine pre-R2007 ANSI_1252, ANSI_1250 (Polish), ANSI_1254 (Turkish), ANSI_936 (GBK), or ambiguous CP1252 byte pairs', async () => {
    const entPrefix = (cp: string) =>
      `0\nSECTION\n2\nHEADER\n9\n$ACADVER\n1\nAC1015\n9\n$DWGCODEPAGE\n3\n${cp}\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n0\nTEXT\n8\n0\n10\n0\n20\n0\n40\n5\n1\n`;
    const entSuffix = '\n0\nENDSEC\n0\nEOF\n';

    // 1. Ambiguous valid-UTF-8 CP1252 pairs: "Ø°" (D8 B0) and "Ø²" (D8 B2) and isolated "Ã©" (C3 A9) MUST stay CP1252!
    const diamDeg = makeRawBytes(entPrefix('ANSI_1252'), [0xd8, 0xb0, 0x20, 0xd8, 0xb2], entSuffix);
    expect((parseDxfBytesWithStats(diamDeg).doc.entities[0] as any).text).toBe('Ø° Ø²');
    expect((parseDxf(decodeDxfBytes(diamDeg)).entities[0] as any).text).toBe('Ø° Ø²');

    const isolatedC3A9 = makeRawBytes(entPrefix('ANSI_1252'), [0xc3, 0xa9], entSuffix);
    expect((parseDxfBytesWithStats(isolatedC3A9).doc.entities[0] as any).text).toBe('Ã©');
    expect((parseDxf(decodeDxfBytes(isolatedC3A9)).entities[0] as any).text).toBe('Ã©');

    // 2. Genuine Windows-1252: "æøå äöß 90° Ø20 ±1 m²"
    const cp1252Bytes = makeRawBytes(
      entPrefix('ANSI_1252'),
      [0xe6, 0xf8, 0xe5, 0x20, 0xe4, 0xf6, 0xdf, 0x20, 0x39, 0x30, 0xb0, 0x20, 0xd8, 0x32, 0x30, 0x20, 0xb1, 0x31, 0x20, 0x6d, 0xb2],
      entSuffix,
    );
    expect((parseDxfBytesWithStats(cp1252Bytes).doc.entities[0] as any).text).toBe('æøå äöß 90° Ø20 ±1 m²');

    // 3. Genuine Windows-1250 (Polish): "Łódź ąćę" -> A3 F3 64 9F 20 B9 E6 EA
    const cp1250Bytes = makeRawBytes(entPrefix('ANSI_1250'), [0xa3, 0xf3, 0x64, 0x9f, 0x20, 0xb9, 0xe6, 0xea], entSuffix);
    expect((parseDxfBytesWithStats(cp1250Bytes).doc.entities[0] as any).text).toBe('Łódź ąćę');

    // 4. Genuine Windows-1254 (Turkish): "İstanbul ölçü ğş" -> DD 73 74 61 6E 62 75 6C 20 F6 6C E7 FC 20 F0 FE
    const cp1254Bytes = makeRawBytes(
      entPrefix('ANSI_1254'),
      [0xdd, 0x73, 0x74, 0x61, 0x6e, 0x62, 0x75, 0x6c, 0x20, 0xf6, 0x6c, 0xe7, 0xfc, 0x20, 0xf0, 0xfe],
      entSuffix,
    );
    expect((parseDxfBytesWithStats(cp1254Bytes).doc.entities[0] as any).text).toBe('İstanbul ölçü ğş');

    // 5. Genuine ANSI_936 (GBK Chinese), including 0xC4 0xA3 ("模") which happens to be valid 2-byte UTF-8!
    const gbkCollision = makeRawBytes(entPrefix('ANSI_936'), [0xc4, 0xa3], entSuffix);
    expect((parseDxfBytesWithStats(gbkCollision).doc.entities[0] as any).text).toBe('模');
    const gbkChinese = makeRawBytes(entPrefix('ANSI_936'), [0xd6, 0xd0, 0xce, 0xc4, 0xc4, 0xa3], entSuffix);
    const gbkDoc = parseDxfBytesWithStats(gbkChinese).doc;
    expect((gbkDoc.entities[0] as any).text).toBe('中文模');
    // Save & reopen GBK Chinese through DXF round-trip
    const gbkRoundTrip = parseDxfBytesWithStats(new TextEncoder().encode(writeDxf(gbkDoc))).doc;
    expect((gbkRoundTrip.entities[0] as any).text).toBe('中文模');

    // 6. \U+XXXX, %%c/%%d/%%p, and \M+5XXXX (GBK MIF escape) in TEXT
    const escapes = makeDxfWithHeader(
      'AC1015',
      'ANSI_1252',
      '0\nSECTION\n2\nENTITIES\n0\nTEXT\n8\n0\n10\n0\n20\n0\n40\n5\n1\n%%c20 90%%d %%p0.5 10 m\\U+00B2 \\M+5D6D0\\M+5CEC4\n0\nENDSEC',
    );
    const escDoc = parseDxfBytesWithStats(new TextEncoder().encode(escapes)).doc;
    expect((escDoc.entities[0] as any).text).toBe('Ø20 90° ±0.5 10 m² 中文');

    // 7. Public R12 sample keeps its raw CP1252 diameter Ø45,6
    const r12Bytes = await readFixtureBytes('test-lab/corpus/public/dxf/r12-ac1009-sample.dxf');
    const r12Decoded = decodeDxfBytes(r12Bytes);
    expect(r12Decoded).toContain('Ø45,6');
  });

  it('keeps declared legacy codepage on accidental valid-UTF-8 collisions and handles bidirectional matrix across ANSI_1250/1251/1252/1253/1254/1257/932/936', async () => {
    const entPrefix = (cp: string) =>
      `0\nSECTION\n2\nHEADER\n9\n$ACADVER\n1\nAC1015\n9\n$DWGCODEPAGE\n3\n${cp}\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n0\nTEXT\n8\n0\n10\n0\n20\n0\n40\n5\n1\n`;
    const entSuffix = '\n0\nENDSEC\n0\nEOF\n';

    const makeSingleByteEncoder = (enc: string): ((text: string) => number[]) => {
      const dec = new TextDecoder(enc);
      const map = new Map<string, number>();
      for (let b = 0x80; b <= 0xff; b++) {
        const ch = dec.decode(Uint8Array.of(b));
        if (!map.has(ch)) map.set(ch, b);
      }
      return (text: string) =>
        Array.from(text, (ch) => {
          const code = ch.charCodeAt(0);
          if (code < 0x80) return code;
          const mapped = map.get(ch);
          if (mapped === undefined) throw new Error(`Char "${ch}" not representable in ${enc}`);
          return mapped;
        });
    };

    const enc1250 = makeSingleByteEncoder('windows-1250');
    const enc1251 = makeSingleByteEncoder('windows-1251');
    const enc1252 = makeSingleByteEncoder('windows-1252');
    const enc1253 = makeSingleByteEncoder('windows-1253');
    const enc1254 = makeSingleByteEncoder('windows-1254');
    const enc1257 = makeSingleByteEncoder('windows-1257');
    const utf8 = (s: string) => Array.from(new TextEncoder().encode(s));

    const expectAllReaders = async (label: string, cp: string, rawPayload: number[], expectedText: string) => {
      const bytes = makeRawBytes(entPrefix(cp), rawPayload, entSuffix);
      const syncText = (parseDxfBytesWithStats(bytes, `${label}.dxf`).doc.entities[0] as { text: string }).text;
      const strText = (parseDxf(decodeDxfBytes(bytes), `${label}.dxf`).entities[0] as { text: string }).text;
      const asyncText = ((await parseDxfBytesAsync(bytes, `${label}.dxf`)).doc.entities[0] as { text: string }).text;
      expect(syncText, `${label} (sync)`).toBe(expectedText);
      expect(strText, `${label} (decodeDxfBytes)`).toBe(expectedText);
      expect(asyncText, `${label} (async)`).toBe(expectedText);
    };

    // Direction A: Genuine legacy codepage files (including accidental valid-UTF-8 byte traps) MUST stay in declared codepage!
    const legacyMatrix: Array<[string, string, number[], string]> = [
      // ANSI_1252 (exact regressions from finde-fejl + dashes, degrees, ², «», short & long)
      ['1252-BLA-HVID', 'ANSI_1252', enc1252('BLÅ–HVID'), 'BLÅ–HVID'],
      ['1252-MA2', 'ANSI_1252', enc1252('MÅ²'), 'MÅ²'],
      ['1252-AA-deg-repeat', 'ANSI_1252', enc1252('Å° Å°'), 'Å° Å°'],
      ['1252-all-traps-combo', 'ANSI_1252', enc1252('BLÅ–HVID MÅ² Å° Å° Ä–100 Ä² Å«10'), 'BLÅ–HVID MÅ² Å° Å° Ä–100 Ä² Å«10'],
      ['1252-traps-plus-C3A9', 'ANSI_1252', enc1252('BLÅ–HVID MÅ² Å° Ã© Ã©'), 'BLÅ–HVID MÅ² Å° Ã© Ã©'],
      ['1252-3byte-guillemets', 'ANSI_1252', enc1252('å«»'), 'å«»'],
      ['1252-long', 'ANSI_1252', enc1252('København æøå ÆØÅ Größe äöüß BLÅ–HVID 90° ±0.5 12 m² «A»'), 'København æøå ÆØÅ Größe äöüß BLÅ–HVID 90° ±0.5 12 m² «A»'],
      ['1252-undecidable-single-C2B2', 'ANSI_1252', [0xc2, 0xb2], 'Â²'],
      // ANSI_1250
      ['1250-As-caron', 'ANSI_1250', enc1250('Äš'), 'Äš'],
      ['1250-traps-combo', 'ANSI_1250', enc1250('Äš Ä–100 Ä° Ĺ–200 Č°'), 'Äš Ä–100 Ä° Ĺ–200 Č°'],
      ['1250-romanian-dash', 'ANSI_1250', enc1250('SCARĂ–1 SCARĂ–2'), 'SCARĂ–1 SCARĂ–2'],
      ['1250-3byte-guillemets', 'ANSI_1250', enc1250('á«»'), 'á«»'],
      ['1250-long', 'ANSI_1250', enc1250('Łódź ąćę ěščřž Äš – 90° «A»'), 'Łódź ąćę ěščřž Äš – 90° «A»'],
      // ANSI_1251
      ['1251-a-guillemets', 'ANSI_1251', enc1251('а«»'), 'а«»'],
      ['1251-v-dash-guil', 'ANSI_1251', enc1251('в–»'), 'в–»'],
      ['1251-traps-combo', 'ANSI_1251', enc1251('В° ВІ Р° Р– С«'), 'В° ВІ Р° Р– С«'],
      ['1251-4byte-trap', 'ANSI_1251', enc1251('р–«»'), 'р–«»'],
      ['1251-long', 'ANSI_1251', enc1251('Москва чертёж разрез – 90° «А»'), 'Москва чертёж разрез – 90° «А»'],
      // ANSI_1253
      ['1253-traps-combo', 'ANSI_1253', enc1253('Β° Β² Γ– Δ² Ξ–'), 'Β° Β² Γ– Δ² Ξ–'],
      ['1253-omicron-guil', 'ANSI_1253', enc1253('Ο° Ο² α«» β–»'), 'Ο° Ο² α«» β–»'],
      ['1253-long', 'ANSI_1253', enc1253('Αθήνα σχέδιο τομή – 90° 12 m² «Α»'), 'Αθήνα σχέδιο τομή – 90° 12 m² «Α»'],
      // ANSI_1254
      ['1254-traps-combo', 'ANSI_1254', enc1254('BLÅ–HVID MÅ² Ä° Ğ° Ğ–'), 'BLÅ–HVID MÅ² Ä° Ğ° Ğ–'],
      ['1254-3byte-guil', 'ANSI_1254', enc1254('ç«»'), 'ç«»'],
      ['1254-long', 'ANSI_1254', enc1254('İstanbul ölçü genişlik ğş – 90° 12 m² «A»'), 'İstanbul ölçü genişlik ğş – 90° 12 m² «A»'],
      // ANSI_1257
      ['1257-traps-combo', 'ANSI_1257', enc1257('Ā° Ā² Ć– Ä– Å² Š– Š°'), 'Ā° Ā² Ć– Ä– Å² Š– Š°'],
      ['1257-3byte-guil', 'ANSI_1257', enc1257('ą«» ā–»'), 'ą«» ā–»'],
      ['1257-long', 'ANSI_1257', enc1257('Rīga zīmējums garums – 90° 12 m² «A»'), 'Rīga zīmējums garums – 90° 12 m² «A»'],
      // ANSI_932 (Shift-JIS)
      ['932-short-sjis', 'ANSI_932', [0x95, 0xbd, 0x96, 0xca, 0x90, 0x7d], '平面図'],
      ['932-valid-utf8-collision', 'ANSI_932', [0xe0, 0xa1, 0xb1], '爍ｱ'],
      ['932-long-sjis-sym', 'ANSI_932', [0x95, 0xbd, 0x96, 0xca, 0x90, 0x7d, 0x20, 0x39, 0x30, 0x81, 0x8b, 0x20, 0x81, 0x5c, 0x20, 0x81, 0x75, 0x41, 0x81, 0x76], '平面図 90° ― 「A」'],
      // ANSI_936 (GBK)
      ['936-short-collision', 'ANSI_936', [0xc4, 0xa3], '模'],
      ['936-long-gbk-sym', 'ANSI_936', [0xd6, 0xd0, 0xce, 0xc4, 0xc4, 0xa3, 0x20, 0x39, 0x30, 0xa1, 0xe3, 0x20, 0xa1, 0xaa, 0x20, 0xa1, 0xb6, 0x41, 0xa1, 0xb7], '中文模 90° — 《A》'],
    ];

    for (const [label, cp, raw, expected] of legacyMatrix) {
      await expectAllReaders(label, cp, raw, expected);
    }

    // Direction B: Files written as UTF-8 under a legacy AC1015 + $DWGCODEPAGE header with clear whole-file evidence
    const utf8Matrix: Array<[string, string, string]> = [
      ['utf8-1252-short', 'ANSI_1252', 'København æøå'],
      ['utf8-1252-short-sym', 'ANSI_1252', 'BLÅ–HVID 90° 12 m² «A»'],
      ['utf8-1252-long', 'ANSI_1252', 'København æøå ÆØÅ Größe äöüß – 90° ±0.5 34.6 m² «A»'],
      ['utf8-1250-short', 'ANSI_1250', 'Łódź część'],
      ['utf8-1250-long', 'ANSI_1250', 'Łódź część żółć ěščřžýáíé – 90° 12 m² «A»'],
      ['utf8-1251-short', 'ANSI_1251', 'дом'],
      ['utf8-1251-short-sym', 'ANSI_1251', 'Ось – 90° 12 м² «А»'],
      ['utf8-1251-long', 'ANSI_1251', 'Москва чертёж разрез – 90° 12 м² «А»'],
      ['utf8-1253-short', 'ANSI_1253', 'τομή'],
      ['utf8-1253-long', 'ANSI_1253', 'Αθήνα σχέδιο τομή – 90° 12 m² «Α»'],
      ['utf8-1254-short', 'ANSI_1254', 'İstanbul ölçü'],
      ['utf8-1254-long', 'ANSI_1254', 'İstanbul ölçü genişlik ğşçöü – 90° 12 m² «A»'],
      ['utf8-1257-short-sym', 'ANSI_1257', 'Rīga – 90° 12 m² «A»'],
      ['utf8-1257-long', 'ANSI_1257', 'Rīga zīmējums āēīūķļņ šž – 90° 12 m² «A»'],
      ['utf8-932-sym', 'ANSI_932', '平面図 – 90° 12 m² «A»'],
      ['utf8-932-long', 'ANSI_932', '建築平面図 1階 居室面積 34.6 m² 角度 90° 仕様 – «標準»'],
      ['utf8-936-short-odd', 'ANSI_936', '平面图'],
      ['utf8-936-short-even-pua', 'ANSI_936', '中文图纸'],
      ['utf8-936-long', 'ANSI_936', '建筑平面图 客厅面积 34.6 m² 角度 90° 说明 – «标准»'],
    ];

    for (const [label, cp, text] of utf8Matrix) {
      await expectAllReaders(label, cp, utf8(text), text);
    }

    // Whole-file decision (never per-text): a genuine ANSI_1252 file with both an accidental UTF-8 collision
    // ("BLÅ–HVID") and another entity containing "Ã©" + "Væg" decides once for the whole file -> ANSI_1252.
    const multiEntityHeader =
      '0\nSECTION\n2\nHEADER\n9\n$ACADVER\n1\nAC1015\n9\n$DWGCODEPAGE\n3\nANSI_1252\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n';
    const textRec = (y: number, payload: number[]) => [
      ...Array.from(`0\nTEXT\n8\n0\n10\n0\n20\n${y}\n40\n5\n1\n`, (c) => c.charCodeAt(0)),
      ...payload,
      0x0a,
    ];
    const wholeFileBytes = new Uint8Array([
      ...Array.from(multiEntityHeader, (c) => c.charCodeAt(0)),
      ...textRec(0, enc1252('BLÅ–HVID')),
      ...textRec(20, enc1252('MÅ²')),
      ...textRec(40, enc1252('Væg 90°')),
      ...Array.from('0\nENDSEC\n0\nEOF\n', (c) => c.charCodeAt(0)),
    ]);
    const wholeDoc = parseDxfBytesWithStats(wholeFileBytes, 'whole_file_1252.dxf').doc;
    expect(wholeDoc.entities.map((e) => (e as { text: string }).text)).toEqual(['BLÅ–HVID', 'MÅ²', 'Væg 90°']);
  });
});

describe('ACAD_TABLE text height and PDF / sheet / block parity', () => {
  it('imports ROOM SCHEDULE text height (160 mm) from r2000-ac1015-apartment.dxf and exports legible 3.2 mm text at 1:50 in PDF', async () => {
    const bytes = await readFixtureBytes('test-lab/corpus/public/dxf/r2000-ac1015-apartment.dxf');
    const doc = parseDxfBytesWithStats(bytes, 'apartment.dxf').doc;
    const tbl = doc.entities.find((e): e is TableEntity => e.type === 'table')!;
    expect(tbl).toBeDefined();
    expect(tbl.textHeight).toBeCloseTo(160, 1);

    const layout: LayoutConfig = {
      ...doc.layouts[0],
      id: 'model-1-50',
      paperSize: 'A3',
      orientation: 'landscape',
      scale: 50,
      showTitleBlock: false,
      viewports: [],
      paperEntities: [],
    };
    const pdfBytes = exportDocumentToPdf(doc, layout);
    const runs = pdfTextRuns(pdfBytes);
    const sched = runs.find((r) => r.text.includes('ROOM SCHEDULE'));
    const totalArea = runs.find((r) => r.text.includes('58.7 m²'));
    const tableAreas = runs.filter((r) => r.text === '34.6 m²');
    expect(sched).toBeDefined();
    expect(totalArea).toBeDefined();
    expect(tableAreas.length).toBeGreaterThanOrEqual(1);
    // 160 mm model text at 1:50 = 3.2 mm cap height on paper (NOT 0.16 mm / 0.22 mm!)
    expect(sched!.capMm).toBeCloseTo(3.2, 1);
    expect(totalArea!.capMm).toBeCloseTo(3.2, 1);
    expect(tableAreas.some((r) => Math.abs(r.capMm - 3.2) < 0.15)).toBe(true);
    // Zero mÂ² mojibake anywhere in PDF text runs
    expect(runs.some((r) => r.text.includes('Â²'))).toBe(false);

    // Canvas Live Page Preview renders ROOM SCHEDULE at the exact same 3.2 mm cap height as PDF
    // and never artificially inflates tiny table text to 5-6px!
    const drawn: Array<{ text: string; font: string }> = [];
    const mockCtx: Record<string, unknown> = {
      font: '10px sans-serif',
      fillStyle: '#000',
      strokeStyle: '#000',
      lineWidth: 1,
      globalAlpha: 1,
      textAlign: 'left',
      textBaseline: 'alphabetic',
      save() {},
      restore() {},
      beginPath() {},
      closePath() {},
      moveTo() {},
      lineTo() {},
      arc() {},
      rect() {},
      clip() {},
      stroke() {},
      fill() {},
      fillRect() {},
      strokeRect() {},
      clearRect() {},
      translate() {},
      rotate() {},
      scale() {},
      setLineDash() {},
      measureText(s: string) { return { width: s.length * 6 }; },
      fillText(s: string) { drawn.push({ text: s, font: String(mockCtx.font) }); },
    };
    const W = 840;
    const H = 594;
    const { pxPerMm } = computePaperSheetTransform(W, H, layout);
    renderPlotPreview(mockCtx as unknown as CanvasRenderingContext2D, W, H, doc, layout);
    const canvasSched = drawn.find((d) => d.text === 'ROOM SCHEDULE');
    expect(canvasSched).toBeDefined();
    const canvasPx = Number(/(\d+(?:\.\d+)?)px/.exec(canvasSched!.font)?.[1]);
    // renderPlotPreview uses its own small viewport padding, so cap height in mm matches 3.2 mm within ~0.15 mm
    expect(Math.abs((canvasPx * ARIAL_CAP_EM) / pxPerMm - 3.2)).toBeLessThan(0.15);

    // Verify a genuinely tiny table (textHeight = 4 -> 0.08 mm at 1:50 -> 0.15 px) is NOT inflated to 5-6px on canvas
    const tinyDoc: CadDocument = {
      ...doc,
      entities: doc.entities.map((e) => (e.type === 'table' ? { ...e, textHeight: 4 } : e)),
    };
    drawn.length = 0;
    renderPlotPreview(mockCtx as unknown as CanvasRenderingContext2D, W, H, tinyDoc, layout);
    expect(drawn.some((d) => d.text === 'ROOM SCHEDULE')).toBe(false);
  });

  it('resolves ACAD_TABLE textHeight from TABLESTYLE (342), from *T block fallback, on paper sheets, and inside scaled blocks', () => {
    const dxf = [
      '0', 'SECTION', '2', 'HEADER', '9', '$ACADVER', '1', 'AC1015', '9', '$INSUNITS', '70', '4', '0', 'ENDSEC',
      '0', 'SECTION', '2', 'BLOCKS',
      // *T2 anonymous table block with MTEXT height 120 (no TABLESTYLE referenced)
      '0', 'BLOCK', '8', '0', '2', '*T2', '70', '1', '10', '0', '20', '0',
      '0', 'MTEXT', '8', '0', '10', '0', '20', '0', '40', '120', '1', 'Cell A',
      '0', 'ENDBLK',
      // Regular block containing an ACAD_TABLE referencing TABLESTYLE 2001 (height 50)
      '0', 'BLOCK', '8', '0', '2', 'SCHED_BLK', '70', '0', '10', '0', '20', '0',
      '0', 'ACAD_TABLE', '5', '3001', '100', 'AcDbEntity', '8', '0', '100', 'AcDbBlockReference', '10', '0', '20', '0',
      '100', 'AcDbTable', '342', '2001', '91', '1', '92', '1', '141', '150', '142', '600', '171', '1', '1', 'BLK_CELL',
      '0', 'ENDBLK',
      // Paper Space sheet containing an ACAD_TABLE referencing TABLESTYLE 2002 (height 3.5 mm)
      '0', 'BLOCK', '8', '0', '2', '*Paper_Space', '70', '0', '10', '0', '20', '0',
      '0', 'ACAD_TABLE', '5', '3002', '100', 'AcDbEntity', '8', '0', '100', 'AcDbBlockReference', '10', '20', '20', '100',
      '100', 'AcDbTable', '342', '2002', '91', '1', '92', '1', '141', '10', '142', '60', '171', '1', '1', 'SHEET_CELL',
      '0', 'ENDBLK',
      '0', 'ENDSEC',
      '0', 'SECTION', '2', 'ENTITIES',
      // Model table using *T2 block fallback (no 342 TABLESTYLE)
      '0', 'ACAD_TABLE', '5', '3003', '100', 'AcDbEntity', '8', '0', '100', 'AcDbBlockReference', '2', '*T2', '10', '0', '20', '0',
      '100', 'AcDbTable', '91', '1', '92', '1', '141', '300', '142', '1000', '171', '1', '1', 'FROM_BLK',
      // Insert of SCHED_BLK at 2x scale -> effective text height = 100 mm -> 2.0 mm at 1:50
      '0', 'INSERT', '8', '0', '2', 'SCHED_BLK', '10', '1500', '20', '0', '41', '2', '42', '2',
      '0', 'ENDSEC',
      '0', 'SECTION', '2', 'OBJECTS',
      '0', 'TABLESTYLE', '5', '2001', '100', 'AcDbTableStyle', '7', 'Standard', '140', '50.0', '7', 'Standard', '140', '50.0', '7', 'Standard', '140', '70.0',
      '0', 'TABLESTYLE', '5', '2002', '100', 'AcDbTableStyle', '7', 'Standard', '140', '3.5',
      '0', 'ENDSEC',
      '0', 'EOF',
    ].join('\n');
    const doc = parseDxf(dxf, 'tables.dxf');
    const modelTbl = doc.entities.find((e): e is TableEntity => e.type === 'table')!;
    expect(modelTbl.textHeight).toBeCloseTo(120, 1);
    const blkTbl = doc.blocks['SCHED_BLK'].entities.find((e): e is TableEntity => e.type === 'table')!;
    expect(blkTbl.textHeight).toBeCloseTo(50, 1);
    const sheetTbl = doc.layouts[0].paperEntities!.find((e): e is TableEntity => e.type === 'table')!;
    expect(sheetTbl.textHeight).toBeCloseTo(3.5, 2);

    // PDF of Model Space at 1:50: FROM_BLK = 120/50 = 2.4 mm; BLK_CELL = (50*2)/50 = 2.0 mm
    const modelPdf = exportDocumentToPdf(doc, {
      ...doc.layouts[0],
      paperSize: 'A3',
      orientation: 'landscape',
      scale: 50,
      showTitleBlock: false,
      viewports: [],
      paperEntities: [],
    });
    const modelRuns = pdfTextRuns(modelPdf);
    expect(modelRuns.find((r) => r.text === 'FROM_BLK')?.capMm).toBeCloseTo(2.4, 1);
    expect(modelRuns.find((r) => r.text === 'BLK_CELL')?.capMm).toBeCloseTo(2.0, 1);

    // PDF of Paper Space sheet: SHEET_CELL = 3.5 mm (1:1 paper units)
    const sheetPdf = exportDocumentToPdf(doc, {
      ...doc.layouts[0],
      paperSize: 'A3',
      orientation: 'landscape',
      scale: 1,
      showTitleBlock: false,
    });
    const sheetRuns = pdfTextRuns(sheetPdf);
    expect(sheetRuns.find((r) => r.text === 'SHEET_CELL')?.capMm).toBeCloseTo(3.5, 1);
  });
});

describe('Space them out (resolveDimensionCollisions) with angular dimensions', () => {
  it('never expands the 94° angular dimensions in r12-ac1009-sample.dxf across neighboring dimensions', async () => {
    const bytes = await readFixtureBytes('test-lab/corpus/public/dxf/r12-ac1009-sample.dxf');
    const r12 = parseDxfBytesWithStats(bytes, 'r12.dxf').doc;
    const scaled = applyLegibleDimScale(r12, 5);
    const beforeAngular = scaled.entities
      .filter((e): e is DimensionEntity => e.type === 'dimension' && e.dimType === 'angular')
      .map((d) => ({ id: d.id, r: computeDimensionGeometry(d, scaled).arc!.radius }));

    const res = resolveDimensionCollisions(scaled);
    const afterAngular = res.doc.entities
      .filter((e): e is DimensionEntity => e.type === 'dimension' && e.dimType === 'angular')
      .map((d) => ({ id: d.id, r: computeDimensionGeometry(d, res.doc).arc!.radius }));

    // Before the fix, the second 94° exploded from radius 33.9 to 200.3 right across R11.40, Ø45.60 and ordinates!
    for (let i = 0; i < beforeAngular.length; i++) {
      expect(afterAngular[i].r).toBeLessThan(beforeAngular[i].r * 2.5);
    }
  });

  it('still spaces two overlapping concentric angular dimensions cleanly when open space exists', () => {
    const doc = createBlankDocument('ConcentricAngular', 'mm');
    const b = makeBaseProps(doc);
    doc.entities = [
      {
        ...b,
        id: 'angA',
        type: 'dimension',
        dimType: 'angular',
        p1: { x: 0, y: 0 },
        p2: { x: 60, y: 0 },
        p3: { x: 0, y: 60 },
        textPos: { x: 30, y: 30 },
      },
      {
        ...b,
        id: 'angB',
        type: 'dimension',
        dimType: 'angular',
        p1: { x: 0, y: 0 },
        p2: { x: 60, y: 0 },
        p3: { x: 0, y: 60 },
        textPos: { x: 31, y: 31 },
      },
    ];
    const res = resolveDimensionCollisions(doc);
    expect(res.adjustedCount).toBe(1);
    expect(res.unresolvedCount).toBe(0);
    const moved = res.doc.entities.find((e) => e.id === 'angB') as DimensionEntity;
    expect(computeDimensionGeometry(moved, res.doc).arc!.radius).toBeGreaterThan(
      computeDimensionGeometry(doc.entities[0] as DimensionEntity, doc).arc!.radius,
    );
  });

  it('spaces two overlapping concentric 45° and 30° angular dimensions in a standard mm drawing (textHeight 10)', () => {
    const doc = createBlankDocument('ConcentricAngularMM', 'mm');
    doc.dimStyle = { ...doc.dimStyle, textHeight: 10 };
    const b = makeBaseProps(doc);
    const rad30 = (30 * Math.PI) / 180;
    const rad45 = (45 * Math.PI) / 180;
    doc.entities = [
      {
        ...b,
        id: 'ang45',
        type: 'dimension',
        dimType: 'angular',
        p1: { x: 0, y: 0 },
        p2: { x: 80, y: 0 },
        p3: { x: 80 * Math.cos(rad45), y: 80 * Math.sin(rad45) },
        textPos: { x: 30, y: 12 },
      },
      {
        ...b,
        id: 'ang30',
        type: 'dimension',
        dimType: 'angular',
        p1: { x: 0, y: 0 },
        p2: { x: 80, y: 0 },
        p3: { x: 80 * Math.cos(rad30), y: 80 * Math.sin(rad30) },
        textPos: { x: 30, y: 12 },
      },
    ];

    const res = resolveDimensionCollisions(doc);
    expect(res.adjustedCount).toBe(1);
    expect(res.unresolvedCount).toBe(0);
    const ang30After = res.doc.entities.find((e) => e.id === 'ang30') as DimensionEntity;
    const ang45After = res.doc.entities.find((e) => e.id === 'ang45') as DimensionEntity;
    expect(computeDimensionGeometry(ang45After, res.doc).arc!.radius).toBeGreaterThan(
      computeDimensionGeometry(ang30After, res.doc).arc!.radius + 20,
    );
    expect(resolveDimensionCollisions(res.doc).adjustedCount).toBe(0);
  });
});
