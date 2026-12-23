import { beforeAll, describe, expect, it } from 'vitest';
import * as ts from 'typescript';
import enUi from '../../locales/ui/en.json';
import { SUPPORTED_APP_LANGUAGES, UI_TRANSLATIONS, loadAppLanguage } from './i18n';
import debt from './trBiCatalogDebt.json';

// trBi(en, da, lang) looks `en` up in the UI catalogs and otherwise falls back to the inline Danish text for
// Danish and to English for the 11 other UI languages. A phrase that is not in the catalogs, or a template
// string with `${…}` that can never match a key, is therefore shown in English in those languages.
// This check finds every such text in src/ — direct trBi() calls and local wrappers such as
// `const tr = (en, dk) => trBi(en, dk, uiLang)` — so new ones cannot be added. Put the phrase in all 13
// catalogs (src/locales/ui/*.json); for a text with a value, use trFmt() with `{v0}` placeholders.
// trBiCatalogDebt.json lists the texts that may stay untranslated for now. Each file on it is a named exception
// with a reason and a translation card (director's decision, integration beta.37: the Preview features Academy
// Mode and AI script help). Remove an entry when it is translated; add one only as such an approved exception.

const SOURCES = import.meta.glob(['/src/**/*.ts', '/src/**/*.tsx', '!/src/**/*.test.ts', '!/src/**/*.d.ts'], {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

interface UntranslatedTrBi {
  file: string;
  line: number;
  /** The English phrase, or the template source when it has `${…}`. */
  text: string;
  template: boolean;
}

const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

/** Parameter positions (en, da) of a function whose whole body is `trBi(en, da, …)`. */
function wrapperArgs(fn: ts.SignatureDeclarationBase & { body?: ts.Node }, sf: ts.SourceFile): [number, number] | null {
  let call: ts.Expression | undefined;
  if (fn.body && ts.isCallExpression(fn.body)) call = fn.body;
  else if (fn.body && ts.isBlock(fn.body) && fn.body.statements.length === 1) {
    const only = fn.body.statements[0];
    if (ts.isReturnStatement(only)) call = only.expression;
  }
  if (!call || !ts.isCallExpression(call) || !ts.isIdentifier(call.expression) || call.expression.text !== 'trBi') return null;
  const params = fn.parameters.map(p => p.name.getText(sf));
  const [en, da] = call.arguments.map(a => a.getText(sf));
  const enAt = params.indexOf(en ?? '');
  const daAt = params.indexOf(da ?? '');
  return enAt >= 0 && daAt >= 0 ? [enAt, daAt] : null;
}

/** Every trBi text in `source` whose English phrase has no key in all UI catalogs. */
function untranslated(file: string, source: string, catalogs: ReadonlyArray<Record<string, string>>): UntranslatedTrBi[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const callers = new Map<string, number>([['trBi', 0]]);
  const findWrappers = (n: ts.Node): void => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer &&
        (ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer))) {
      const at = wrapperArgs(n.initializer, sf);
      if (at) callers.set(n.name.text, at[0]);
    } else if (ts.isFunctionDeclaration(n) && n.name) {
      const at = wrapperArgs(n, sf);
      if (at) callers.set(n.name.text, at[0]);
    }
    ts.forEachChild(n, findWrappers);
  };
  findWrappers(sf);

  const out: UntranslatedTrBi[] = [];
  const check = (arg: ts.Expression, line: number): void => {
    if (ts.isParenthesizedExpression(arg)) return check(arg.expression, line);
    if (ts.isConditionalExpression(arg)) { check(arg.whenTrue, line); check(arg.whenFalse, line); return; }
    if (ts.isTemplateExpression(arg)) { out.push({ file, line, text: arg.getText(sf), template: true }); return; }
    if (!ts.isStringLiteral(arg) && !ts.isNoSubstitutionTemplateLiteral(arg)) return; // a wrapper's own parameter
    if (catalogs.some(c => !has(c, arg.text))) out.push({ file, line, text: arg.text, template: false });
  };
  const visit = (n: ts.Node): void => {
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && callers.has(n.expression.text)) {
      const arg = n.arguments[callers.get(n.expression.text)!];
      if (arg) check(arg, sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

const KNOWN = debt.entries as Record<string, string[]>;
const EXCEPTIONS = debt.exceptions as Record<string, { card: string; reason: string }>;
const known = (t: UntranslatedTrBi) => KNOWN[t.file]?.includes(t.text) ?? false;
const fileOf = (globKey: string) => globKey.replace(/^\//, '');

beforeAll(async () => {
  await Promise.all(SUPPORTED_APP_LANGUAGES.filter(l => l !== 'en').map(l => loadAppLanguage(l)));
});

describe('trBi texts have a key in every UI catalog', () => {
  it('scans the source files that call trBi', () => {
    const files = Object.keys(SOURCES).map(fileOf);
    expect(files).toContain('src/App.tsx');
    expect(files).toContain('src/libs/export/hiddenDwgSave.ts');
    expect(files.some(f => f.endsWith('.test.ts'))).toBe(false);
  });

  it('finds direct calls, local wrappers and template strings', () => {
    const catalogs = [enUi as Record<string, string>, ...SUPPORTED_APP_LANGUAGES.filter(l => l !== 'en').map(l => UI_TRANSLATIONS[l])];
    const sample = [
      "const a = trBi('Save All stopped', 'Gem alle stoppet', lang);",
      "const b = trBi('No such phrase in any catalog', 'Ingen', lang);",
      "const tr = (en: string, dk: string) => trBi(en, dk, lang);",
      "const c = tr('Another missing phrase', 'Mangler');",
      "const t = (da: string, en: string) => trBi(en, da, lang);",
      "const d = t('Dansk først', 'Missing with Danish first');",
      'const e = trBi(`Has ${n} parts`, `Har ${n} dele`, lang);',
      "const f = trBi(ok ? 'Save All stopped' : 'Missing in a branch', 'x', lang);",
    ].join('\n');
    const found = untranslated('sample.ts', sample, catalogs).map(t => t.text);
    expect(found).toEqual([
      'No such phrase in any catalog',
      'Another missing phrase',
      'Missing with Danish first',
      '`Has ${n} parts`',
      'Missing in a branch',
    ]);
  });

  it('has no new trBi text without a catalog key', () => {
    const catalogs = [enUi as Record<string, string>, ...SUPPORTED_APP_LANGUAGES.filter(l => l !== 'en').map(l => UI_TRANSLATIONS[l])];
    const fresh: UntranslatedTrBi[] = [];
    for (const [key, source] of Object.entries(SOURCES)) {
      if (!source.includes('trBi')) continue;
      fresh.push(...untranslated(fileOf(key), source, catalogs).filter(t => !known(t)));
    }
    const report = fresh.map(t => `${t.file}:${t.line} ${t.template ? 'template string (use trFmt with {v0})' : 'missing in a UI catalog'}: ${t.text}`);
    expect(report, 'Add these phrases to all 13 src/locales/ui/*.json catalogs').toEqual([]);
  });

  it('names a reason and a translation card for every file on the debt list', () => {
    expect(Object.keys(EXCEPTIONS).sort()).toEqual(Object.keys(KNOWN).sort());
    for (const [file, { card, reason }] of Object.entries(EXCEPTIONS)) {
      expect(card, file).toMatch(/^[a-z0-9-]+$/);
      expect(reason.trim().length, file).toBeGreaterThan(20);
    }
  });

  it('keeps the debt list to files that still exist', () => {
    const files = new Set(Object.keys(SOURCES).map(fileOf));
    for (const file of Object.keys(KNOWN)) expect(files.has(file), file).toBe(true);
  });

  it('keeps only texts that are still missing on the debt list', () => {
    const catalogs = [enUi as Record<string, string>, ...SUPPORTED_APP_LANGUAGES.filter(l => l !== 'en').map(l => UI_TRANSLATIONS[l])];
    const fixed: string[] = [];
    for (const [key, source] of Object.entries(SOURCES)) {
      const file = fileOf(key);
      if (!KNOWN[file]) continue;
      const missing = new Set(untranslated(file, source, catalogs).map(t => t.text));
      fixed.push(...KNOWN[file].filter(text => !missing.has(text)).map(text => `${file}: ${text}`));
    }
    expect(fixed, 'Remove these translated texts from trBiCatalogDebt.json').toEqual([]);
  });
});
