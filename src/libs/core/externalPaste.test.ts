import { describe, expect, it } from 'vitest';
import {
  classifyClipboardText,
  externalPasteDoneMessage,
  externalPasteFailedMessage,
  externalPasteMessage,
  isOwnCopyOnClipboard,
  ownCopyClipboardText,
  payloadFromDocument,
  readPasteEventData,
} from './externalPaste';
import { SUPPORTED_APP_LANGUAGES, loadAppLanguage } from './i18n';
import { commandHistoryLine } from './commandDisplay';
import { parseDxfBytesWithStats } from '../dxf/parser';
import { importSvgToCadDocument } from '../export/svgImporter';

const DXF = [
  '0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', '1', '0', 'ENDSEC',
  '0', 'SECTION', '2', 'TABLES',
  '0', 'TABLE', '2', 'LAYER', '70', '2',
  '0', 'LAYER', '2', 'WALLS', '70', '0', '62', '1', '6', 'CONTINUOUS',
  '0', 'LAYER', '2', 'UNUSED', '70', '0', '62', '3', '6', 'CONTINUOUS',
  '0', 'ENDTAB', '0', 'ENDSEC',
  '0', 'SECTION', '2', 'ENTITIES',
  '0', 'LINE', '8', 'WALLS', '10', '0', '20', '0', '30', '0', '11', '100', '21', '0', '31', '0',
  '0', 'CIRCLE', '8', 'WALLS', '10', '50', '20', '50', '30', '0', '40', '25',
  '0', 'ENDSEC', '0', 'EOF', '',
].join('\r\n');

const SVG = '<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect x="10" y="10" width="50" height="20"/></svg>\n';

const dataTransfer = (data: Record<string, string>, files = 0) => ({
  types: Object.keys(data),
  files: { length: files },
  getData: (format: string) => data[format] ?? '',
});

describe('external paste (system clipboard when Desk2D’s own clipboard is empty)', () => {
  it('recognises plain DXF and SVG source text and nothing else', () => {
    expect(classifyClipboardText(DXF)).toBe('dxf');
    expect(classifyClipboardText(DXF.replace(/\r\n/g, '\n'))).toBe('dxf');
    expect(classifyClipboardText(SVG)).toBe('svg');
    expect(classifyClipboardText('<svg viewBox="0 0 10 10"><circle r="4"/></svg>')).toBe('svg');
    expect(classifyClipboardText('LINE 0,0 100,0')).toBeNull();
    expect(classifyClipboardText('0\nSECTION\nhello')).toBeNull();
    expect(classifyClipboardText('<html><svg></svg></html>')).toBeNull();
    expect(classifyClipboardText('<svg><rect/>')).toBeNull();
    expect(classifyClipboardText('')).toBeNull();
    expect(classifyClipboardText('0\nSECTION\n2\nENTITIES\n' + 'x'.repeat(10_000_001))).toBeNull();
  });

  it('tells foreign content, an empty clipboard and importable text apart', () => {
    expect(readPasteEventData(dataTransfer({ 'text/plain': DXF }))).toEqual({ kind: 'dxf', text: DXF });
    expect(readPasteEventData(dataTransfer({ 'text/plain': SVG, 'text/html': '<b>x</b>' }))).toEqual({ kind: 'svg', text: SVG });
    // A CAD program's own objects, an image or ordinary text cannot be pasted as geometry.
    expect(readPasteEventData(dataTransfer({ 'text/plain': 'Lorem ipsum' })).kind).toBe('foreign');
    expect(readPasteEventData(dataTransfer({ 'image/png': '' }, 1)).kind).toBe('foreign');
    expect(readPasteEventData(dataTransfer({ 'Files': '' }, 1)).kind).toBe('foreign');
    expect(readPasteEventData(dataTransfer({})).kind).toBe('empty');
    expect(readPasteEventData(null).kind).toBe('unknown');
    expect(readPasteEventData({ types: ['text/plain'], getData: () => { throw new Error('blocked'); } }).kind).toBe('foreign');
  });

  it('turns pasted DXF text into paste data with only the layers it uses', () => {
    const source = parseDxfBytesWithStats(new TextEncoder().encode(DXF), 'Clipboard').doc;
    const payload = payloadFromDocument(source);
    expect(payload.entities.map((e) => e.type).sort()).toEqual(['circle', 'line']);
    expect(payload.layers.map((l) => l.name)).toEqual(['WALLS']);
    expect(Object.keys(payload.blocks)).toEqual([]);
  });

  it('keeps the blocks an insert needs, nested blocks included, and drops the rest', () => {
    const source = parseDxfBytesWithStats(new TextEncoder().encode(DXF), 'Clipboard').doc;
    const line = source.entities.find((e) => e.type === 'line')!;
    const doc = {
      ...source,
      blocks: {
        OUTER: { name: 'OUTER', basePoint: { x: 0, y: 0 }, entities: [{ id: 'i2', type: 'insert', layer: 'INNER_LAYER', blockName: 'INNER', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 }] },
        INNER: { name: 'INNER', basePoint: { x: 0, y: 0 }, entities: [{ ...line, id: 'l2' }] },
        SPARE: { name: 'SPARE', basePoint: { x: 0, y: 0 }, entities: [] },
      },
      entities: [{ id: 'i1', type: 'insert', layer: 'WALLS', blockName: 'OUTER', position: { x: 5, y: 5 }, scaleX: 1, scaleY: 1, rotation: 0 }],
    } as unknown as typeof source;
    const payload = payloadFromDocument(doc);
    expect(Object.keys(payload.blocks).sort()).toEqual(['INNER', 'OUTER']);
  });

  it('turns pasted SVG text into paste data', () => {
    const source = importSvgToCadDocument(SVG, 'Clipboard', { targetUnits: 'mm' }).doc;
    expect(payloadFromDocument(source).entities.length).toBeGreaterThan(0);
  });

  it('shows every message in all UI languages, also in the command history', async () => {
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      await loadAppLanguage(lang);
      const texts = [
        externalPasteMessage('foreign', lang),
        externalPasteMessage('empty', lang),
        externalPasteMessage('unknown', lang),
        externalPasteFailedMessage('dxf', lang),
        externalPasteFailedMessage('svg', lang),
      ];
      for (const text of texts) {
        expect(text).toMatch(/DXF|SVG|dxf|svg/);
        if (lang !== 'en') {
          const en = [
            externalPasteMessage('foreign', 'en'),
            externalPasteMessage('empty', 'en'),
            externalPasteMessage('unknown', 'en'),
            externalPasteFailedMessage('dxf', 'en'),
            externalPasteFailedMessage('svg', 'en'),
          ];
          expect(en).not.toContain(text);
          expect(texts.map((t, i) => commandHistoryLine(en[i], lang) === t)).toEqual(texts.map(() => true));
        }
      }
      const one = externalPasteDoneMessage('dxf', 1, lang);
      const many = externalPasteDoneMessage('svg', 12, lang, true);
      expect(one).toContain('DXF');
      expect(one).toContain('1');
      expect(many).toContain('SVG');
      expect(many).toContain('12');
      expect(many).not.toMatch(/\{(count|format)\}/);
      expect(many.length).toBeGreaterThan(externalPasteDoneMessage('svg', 12, lang).length);
    }
    expect(externalPasteMessage('foreign', 'da')).toBe(
      'Desk2D kan ikke indsætte det, der er kopieret i et andet program. Gem det som DXF dér, og åbn filen her.',
    );
  });
  it('recognises its own copy on the system clipboard, and anything newer as another program’s', () => {
    const own = ownCopyClipboardText(3, 'en');
    expect(own).toBe('Desk2D objects (3). Paste them in Desk2D with Ctrl+V.');
    expect(isOwnCopyOnClipboard(dataTransfer({ 'text/plain': own }), own)).toBe(true);
    // Windows may hand the text back with other line endings or spaces around it.
    expect(isOwnCopyOnClipboard(dataTransfer({ 'text/plain': `  ${own}\r\n` }), own)).toBe(true);
    expect(isOwnCopyOnClipboard(dataTransfer({ 'text/plain': ownCopyClipboardText(4, 'en') }), own)).toBe(false);
    expect(isOwnCopyOnClipboard(dataTransfer({ 'text/plain': 'Object copied in another CAD program' }), own)).toBe(false);
    expect(isOwnCopyOnClipboard(dataTransfer({ 'text/plain': DXF }), own)).toBe(false);
    expect(isOwnCopyOnClipboard(dataTransfer({ 'image/png': 'x' }), own)).toBe(false);
    expect(isOwnCopyOnClipboard(null, own)).toBe(false);
  });

  it('writes its own copy text and the paste history line in every UI language', async () => {
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      await loadAppLanguage(lang);
      const own = ownCopyClipboardText(7, lang);
      expect(own).toContain('Desk2D');
      expect(own).toContain('7');
      expect(own).toContain('V');
      expect(own).not.toContain('{count}');
      const pasted = commandHistoryLine('Pasted 7 object(s).', lang);
      const traced = commandHistoryLine('Pasted 7 object(s) into active Trace.', lang);
      expect(pasted).toContain('7');
      expect(traced).toContain('7');
      if (lang !== 'en') {
        expect(own).not.toBe(ownCopyClipboardText(7, 'en'));
        expect(pasted).not.toBe('Pasted 7 object(s).');
        expect(traced).not.toBe('Pasted 7 object(s) into active Trace.');
      }
    }
    expect(commandHistoryLine('Pasted 3 object(s).', 'da')).toBe('Indsatte 3 objekt(er).');
    expect(commandHistoryLine('Pasted 3 object(s).', 'de')).toBe('3 Objekt(e) eingefügt.');
  });
});
