import { beforeAll, describe, expect, it } from 'vitest';
import { SUPPORTED_APP_LANGUAGES, loadAppLanguage, trUi } from '@core/i18n';
import { sheetMessage, sheetComparison } from './workingDrawingText';
import ts from 'typescript';
import source from './WorkingDrawingDialog.tsx?raw';
import sheet from '../libs/core/workingDrawing.ts?raw';
import profiles from '../libs/core/sheetProfiles.ts?raw';
import review from '../libs/core/drawingReview.ts?raw';
import features from '../libs/core/sheetFeatures.ts?raw';
import en from '../locales/ui/en.json';

// Also inspect strings outside JSX: labels in helper calls, state messages and option lists.
function untranslated(code: string) {
  const file = ts.createSourceFile('dialog.tsx', code, ts.ScriptTarget.Latest, true);
  const hits: string[] = [];
  function visit(n: ts.Node) {
    if (ts.isJsxText(n) && /[a-z]/i.test(n.text)) hits.push(n.text.trim());
    if (ts.isCallExpression(n) && ['tr', 'trFmt'].includes(n.expression.getText(file))) {
      const phrase = n.arguments[0];
      const context = n.arguments[n.expression.getText(file) === 'trFmt' ? 2 : 1];
      if (phrase && ts.isStringLiteral(phrase)) {
        const key = context && ts.isStringLiteral(context) ? context.text + '::' + phrase.text : phrase.text;
        if (!Object.hasOwn(en, key)) hits.push(key);
      } else {
        hits.push(n.getText(file));
      }
      return;
    }
    if (ts.isStringLiteralLike(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n)) {
      const text = n.text;
      const p = n.parent;
      if (ts.isPropertyAssignment(p) && p.name === n) return;
      if (ts.isImportDeclaration(p) || (ts.isJsxAttribute(p) && !['title','placeholder','aria-label','alt','label'].includes(p.name.getText(file)))) return;
      if (/^[A-Z]|[a-z] [a-z]/i.test(text.trim()) && (/^[A-Z]|\s/.test(text) ||
          ts.isJsxExpression(p) || ts.isJsxAttribute(p)) && text !== 'workingDrawing') hits.push(text);
    }
    ts.forEachChild(n, visit);
  }
  visit(file);
  return hits;
}

describe('Working drawing translations', () => {
  beforeAll(async () => {
    await Promise.all(SUPPORTED_APP_LANGUAGES.map(lang => loadAppLanguage(lang)));
  });

  it.each(SUPPORTED_APP_LANGUAGES)('localizes diagnostics and keeps user text in %s', lang => {
    const value = 'Plate XYZ-73';
    const warning = 'Material or tolerance not supplied. Verify before production.';
    const messages = [
      warning, 'Automatic hole table unavailable. ' + warning,
      'company must be one line of up to 64 characters.',
      'A circle crosses the outline or lies outside the material. Select the part and its holes without frames or extra geometry.',
      '4 holes on PCD 80 at 90°', '2 × 3 hole pattern. Pitch X 40, Y 20',
    ];
    const tooLong = 'Text is too long for this sheet. Shorten “' + value + '” or choose a larger paper size.';
    expect(sheetMessage(tooLong, lang)).toContain(value);
    expect(sheetMessage(messages[1], lang)).toContain(trUi(warning, lang));
    expect(sheetMessage(messages[2], lang)).toContain(trUi('Company', lang));
    expect(sheetMessage(messages[4], lang)).toContain('90°');
    expect(sheetMessage(messages[5], lang)).toContain('2 × 3');
    const diff = sheetComparison({ warning: 'Use Compare Drawings for larger revisions.' }, lang);
    expect(diff).toBe(trUi('Use Compare Drawings for larger revisions.', lang));
    if (lang !== 'en') {
      for (const message of [...messages, tooLong]) {
        expect(sheetMessage(message, lang)).not.toBe(sheetMessage(message, 'en'));
      }
    }
  });

  it('keeps visible literals and labels in the UI catalogs', () => {
    expect(untranslated(source)).toEqual([]);
    expect(untranslated(`const label = 'English label'; <p title="Title">English {tr("Novel untranslated label")}</p>`))
      .toEqual(['English label','Title','English','Novel untranslated label']);
  });

  it('covers the fixed diagnostics produced outside the dialog', () => {
    const messages = [sheet, profiles, review, features].flatMap(s =>
      [...s.matchAll(/(?:new Error\(|warnings\.(?:push|add)\(|warning:(?:diff.moveMatchingIncomplete\?)?|problem=|\|\|\s*)'([^']+\.)'/g)].map(m => m[1]));
    expect(messages.length).toBeGreaterThan(40);
    expect(messages.filter(m => !Object.hasOwn(en, m))).toEqual([]);
  });
});
