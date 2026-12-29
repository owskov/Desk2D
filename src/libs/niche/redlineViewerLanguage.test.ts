/**
 * sammenlign-panel-01: Share for Review saves the offline review page in the app language, in all 13 languages,
 * and the comments saved from it can still be imported (IMPORTREDLINES).
 */
import { describe, expect, it } from 'vitest';
import { commandHistoryLine } from '@core/commandDisplay';
import { APP_LANGUAGES, loadAppLanguage } from '@core/i18n';
import { createBlankDocument, createId, makeBaseProps, type CadDocument } from '@core/index';
import { exportShareableRedlineHtml, importRedlinesToTrace } from './redlineViewer';

function drawing(): CadDocument {
  const doc = createBlankDocument('flange-rev2', 'mm');
  doc.entities.push({ ...makeBaseProps(doc), id: createId(), type: 'line', p1: { x: 0, y: 0 }, p2: { x: 220, y: 0 } });
  return doc;
}
/** The page's settings object (texts, language) as the inline script reads it. */
const configOf = (html: string) => JSON.parse(/var CFG=(\{.*?\});\n/.exec(html)![1].replace(/\\u003c/g, '<')) as {
  texts: Record<string, Record<string, string>>; lang: string | null;
};

describe('Share for Review page in the app language (sammenlign-panel-01)', () => {
  it('has every text in all 13 app languages, each its own translation', () => {
    const { texts } = configOf(exportShareableRedlineHtml(drawing(), 'flange-rev2'));
    const keys = Object.keys(texts.en).sort();
    for (const { code } of APP_LANGUAGES) {
      expect(Object.keys(texts[code] ?? {}).sort(), code).toEqual(keys);
      for (const k of keys) expect(texts[code][k], `${code}.${k}`).toBeTruthy();
      if (code !== 'en') expect(texts[code].save, code).not.toBe(texts.en.save);
    }
  });

  it('speaks the app language: html lang, title and the language the page uses', () => {
    for (const { code } of APP_LANGUAGES) {
      const html = exportShareableRedlineHtml(drawing(), 'flange-rev2', code);
      const { texts, lang } = configOf(html);
      expect(lang, code).toBe(code);
      expect(html, code).toContain(`<html lang="${code}">`);
      expect(html, code).toContain(`<title>flange-rev2 — ${texts[code].title}</title>`);
    }
    // Without a language the page still follows the reviewer's browser, as before.
    expect(configOf(exportShareableRedlineHtml(drawing(), 'flange-rev2')).lang).toBeNull();
  });

  it('comments saved from a Swedish page import into the drawing as before', () => {
    const doc = drawing();
    const html = exportShareableRedlineHtml(doc, doc.name, 'sv');
    expect(html).toContain('Desk2D-Redlines');
    const saved = JSON.stringify({
      format: 'Desk2D-Redlines', version: 1, coordSpace: 'cad-world-v1', drawingId: doc.id, drawingName: doc.name,
      author: 'Granskare', createdAt: '2026-12-26T10:00:00Z',
      notes: [{ x: 110, y: -25, text: 'Är 220 rätt?' }], strokes: [{ points: [{ x: 200, y: 0 }, { x: 220, y: 10 }] }],
    });
    const res = importRedlinesToTrace(doc, saved);
    expect(res.error).toBeUndefined();
    expect(res.importedCount).toBe(2);
  });
});

describe('Sharing the same drawing with a second reviewer', () => {
  it.each(['mm', 'in'] as const)('exports only explicitly chosen comments (%s)', (units) => {
    const source = createBlankDocument('part', units);
    source.id = 'shared-part';
    source.entities.push(...drawing().entities);
    const reply = JSON.stringify({
      format: 'Desk2D-Redlines', version: 1, coordSpace: 'cad-world-v1', drawingId: source.id,
      author: 'PrivateReviewerA', notes: [{ x: 1, y: 1, text: 'PrivateNoteA' }, { x: 8, y: 1, text: 'PublicNote' }],
      strokes: [{ points: [{ x: 87654, y: 0 }, { x: 98765, y: 1 }] }],
    });
    const { doc, trace } = importRedlinesToTrace(source, reply, 'PrivateLayerA');
    expect(trace?.entities).toHaveLength(3);
    doc.customProperties = { review: 'PrivatePropertyA' };
    doc.activeTraceId = trace!.id;
    const before = JSON.stringify(doc);
    const clean = exportShareableRedlineHtml(doc, doc.name, 'da');
    expect(clean).toBe(exportShareableRedlineHtml(source, source.name, 'da'));
    expect(clean).not.toMatch(/PrivateNoteA|PrivatePropertyA|PrivateReviewerA|PrivateLayerA|PublicNote|<metadata|87654|98765/);
    const chosen = exportShareableRedlineHtml(doc, doc.name, 'da', new Set([trace!.entities[2]]));
    expect(chosen).toContain('PublicNote');
    expect(chosen).not.toMatch(/PrivateNoteA|PrivatePropertyA|PrivateReviewerA|PrivateLayerA|<metadata|87654|98765/);
    expect(JSON.stringify(doc)).toBe(before);
    trace!.visible = false;
    expect(exportShareableRedlineHtml(doc)).not.toContain('PublicNote');
    const all = exportShareableRedlineHtml(doc, doc.name, 'da', new Set(trace!.entities));
    expect(all).toContain('PrivateNoteA');
    expect(all).toContain('PublicNote');
    expect(all).toContain('d="M 87654 0 L 98765 -1"');
    expect(all).not.toMatch(/PrivateLayerA|PrivateReviewerA|PrivatePropertyA|<metadata/);
  });
});

it('saves a pending note once at its original position, and respects Cancel', async () => {
  const vm = 'node:vm';
  const { runInNewContext } = await import(/* @vite-ignore */ vm);
  const page = exportShareableRedlineHtml(drawing(), 'part', 'da');
  const script = page.split('<script>')[1].split('</script>')[0];
  const files: Blob[] = [];
  const element = () => ({
    style: {}, value: '', setAttribute() {}, focus() {}, querySelector: () => null,
    getContext: () => ({ clearRect() {}, fillText() {} }),
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 500, height: 500 }),
    onclick() {}, onpointerdown(_ev: unknown) {},
  });
  const els: Record<string, ReturnType<typeof element>> = {};
  const get = (id: string) => els[id] ??= element();
  runInNewContext(script, {
    document: { documentElement: {}, getElementById: get, createElement: () => ({ click() {} }) },
    window: { getSelection: () => null }, Blob,
    URL: { createObjectURL: (file: Blob) => files.push(file) },
  });
  const place = () => get('stage').onpointerdown({ clientX: 45, clientY: 28, preventDefault() {} });
  get('btnNote').onclick();
  place();
  get('noteText').value = 'Omit';
  get('noteCancel').onclick();
  place();
  get('noteText').value = 'Check this edge';
  get('btnExport').onclick();
  get('btnExport').onclick();
  expect(files).toHaveLength(2);
  for (const file of files) {
    expect(JSON.parse(await file.text()).notes).toEqual([{ x: 45, y: -28, text: 'Check this edge' }]);
  }
});

it('gives gender-neutral handoff instructions with the actual save label', async () => {
  const line = 'SHAREVIEWER: Send the file to your client. They open it in any browser, draw or add notes, click "Save my comments" and send the .json file back — then use Import Markups (IMPORTREDLINES).';
  const { texts } = configOf(exportShareableRedlineHtml(drawing()));
  for (const { code } of APP_LANGUAGES) {
    await loadAppLanguage(code);
    const shown = commandHistoryLine(line, code);
    expect(shown, code).not.toMatch(/Er öffnet|Il l.ouvre|Ele o abre/);
    expect(shown, code).toContain(texts[code].save);
    expect(shown, code).toContain('IMPORTREDLINES');
  }
});

it.each(['mm', 'in'] as const)('uses the app decimal mark unless the style or dimension sets one (%s, with sheet)', units => {
  const doc = createBlankDocument('part', units);
  expect(doc.layouts.length).toBeGreaterThan(0);
  doc.activeSpace = doc.layouts[0].id;
  doc.dimStyle = { ...doc.dimStyle, precision: 2, unitFormat: 2 };
  doc.dimStyles = [{ ...doc.dimStyle, name: 'part' }];
  const dim = {
    ...makeBaseProps(doc), type: 'dimension' as const, id: 'd1', dimType: 'linear' as const,
    p1: { x: 0, y: 0 }, p2: { x: 12.5, y: 0 }, textPos: { x: 6, y: 5 },
  };
  doc.entities = [dim];
  const svg = (lang: string) => exportShareableRedlineHtml(doc, doc.name, lang).split('</svg>')[0];
  expect(svg('da')).toContain('>12,50<');
  expect(svg('en')).toContain('>12.50<');
  doc.entities = [{ ...dim, styleName: 'part' }];
  expect(svg('de')).toContain('>12,50<');
  doc.dimStyles[0].decimalSeparator = '.';
  expect(svg('da')).toContain('>12.50<');
  doc.dimStyles[0].decimalSeparator = ',';
  expect(svg('en')).toContain('>12,50<');
  doc.entities = [{ ...dim, styleName: 'part', styleOverrides: { decimalSeparator: '.' } }];
  expect(svg('da')).toContain('>12.50<');
  expect(doc.dimStyle.decimalSeparator).toBeUndefined();
});
