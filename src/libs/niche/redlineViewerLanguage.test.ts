/**
 * sammenlign-panel-01: Share for Review saves the offline review page in the app language, in all 13 languages,
 * and the comments saved from it can still be imported (IMPORTREDLINES).
 */
import { describe, expect, it } from 'vitest';
import { APP_LANGUAGES } from '@core/i18n';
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
