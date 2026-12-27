import ts from 'typescript';
import { beforeAll, describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps } from '@core/index';
import { appHistoryLine } from '../libs/core/appHistoryText';
import { commandChoiceLabel, commandPrompt } from '../libs/core/commandDisplay';
import { commandOutcomeText } from '../libs/core/commandOutcomeText';
import { catalogPrompt, promptWord, untranslatedPromptWords } from '../libs/core/commandPromptText';
import { PROMPT_WORDS } from '../libs/core/commandPromptRest';
import { COMMAND_CATALOG } from '../libs/core/commands';
import { loadAppLanguage, SUPPORTED_APP_LANGUAGES, trFmt, UI_TRANSLATIONS, type AppLanguage } from '../libs/core/i18n';
import { startCommand, type ActiveCommandState } from './commandRunner';

// oversaet-prompter-rest: a command prompt written in the engine must be shown in every UI language. This test
// reads the prompt texts straight from the source, so a new prompt without a translation fails here, also for a
// command no other test runs. Each `${…}` gets a sample value: a number where the expression looks like one, else a
// word, so a prompt whose catalog template expects a number where the engine writes a name fails too.

const TRANSLATED = SUPPORTED_APP_LANGUAGES.filter((l): l is Exclude<AppLanguage, 'en'> => l !== 'en');

/** Where command prompts are written: the engine, App.tsx's own command steps and the script runtime. */
const SOURCES = import.meta.glob<string>(['./**/*.ts', '!./**/*.test.ts', '../App.tsx', '../libs/scripting/lisp.ts'],
  { eager: true, query: '?raw', import: 'default' });
/** The file name from src/, e.g. "engine/commandRunner.ts". */
const fileName = (key: string) => key.replace(/^\.\//, 'engine/').replace(/^\.\.\//, '');

const NUMERIC = /\.length\b|toFixed|Math\.|\bcount\b|Count\b|Index\b|\bn\b|\bi\b|\bm\b|sides|Sides|\+ 1|num|deg|Deg|angle|Angle|radius|Radius|\bdist|Dist|width|Width|height|Height|scale|Scale|percent|factor|turns|placed|step|total|Total|\bd[12]\b|\br[12]?\b|\bsx\b|\bsy\b|rot|size|gap|hatchGapTolerance|spacing|offset|Inner|Outer|Ø|len|Len|\bk\b|areas|sum|value|measured|true|default|cur|before|after|qty|copies|rows|cols/;

/** The initializer text of the local `const` or `let` an identifier names, if any. */
function declaredAs(id: ts.Identifier): string | undefined {
  for (let scope: ts.Node | undefined = id.parent; scope; scope = scope.parent) {
    if (!ts.isBlock(scope) && !ts.isSourceFile(scope)) continue;
    for (const st of scope.statements) {
      if (!ts.isVariableStatement(st)) continue;
      for (const d of st.declarationList.declarations) {
        if (ts.isIdentifier(d.name) && d.name.text === id.text && st.pos < id.pos) return d.initializer?.getText() ?? '';
      }
    }
  }
  return undefined;
}

/** A sample text for one `${…}`: the command name at the start, a number for numeric expressions, else a word. */
function sample(expr: ts.Expression, atStart: boolean): string {
  const text = expr.getText();
  if (atStart && /(^|\.)(name|cmd|command|cmdName|label|head)$/.test(text)) return 'CMD';
  if (ts.isCallExpression(expr) && !/toFixed|Math\.|Number\(|String\(|round|fmt\(/.test(text)) return 'Abc';
  const init = ts.isIdentifier(expr) ? declaredAs(expr) : undefined;
  return NUMERIC.test(text) || (init !== undefined && NUMERIC.test(init)) ? '2' : 'Abc';
}

const FAN_OUT = 48;
/** Calls that already write the text in the UI language, or that a display function of their own translates. */
const LOCALIZED = /^(trBi|paramMsg|tr|trUi|trFmt|__tr|roomTagSentence|roomTagLine|historyLine|historyPart)$/;
const product = (a: string[], b: string[]) => a.flatMap((x) => b.map((y) => x + y)).slice(0, FAN_OUT);

/** Every text an expression can produce, or [] when it is built elsewhere (paramMsg, a call, a variable). */
function texts(node: ts.Expression): string[] {
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node)) return texts(node.expression);
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return [node.text];
  if (ts.isConditionalExpression(node)) return [...texts(node.whenTrue), ...texts(node.whenFalse)];
  if (ts.isBinaryExpression(node)) {
    const op = node.operatorToken.kind;
    if (op === ts.SyntaxKind.QuestionQuestionToken || op === ts.SyntaxKind.BarBarToken) return [...texts(node.left), ...texts(node.right)];
    if (op === ts.SyntaxKind.PlusToken) {
      const left = texts(node.left);
      const right = texts(node.right);
      if (!left.length && !right.length) return [];
      return product(left.length ? left : [sample(node.left, false)], right.length ? right : [sample(node.right, false)]);
    }
    return [];
  }
  if (ts.isIdentifier(node)) {
    const value = constValue(node);
    return value ? texts(value) : [];
  }
  if (ts.isElementAccessExpression(node) && ts.isArrayLiteralExpression(node.expression)) {
    return node.expression.elements.flatMap((e) => texts(e as ts.Expression));
  }
  if (ts.isTemplateExpression(node)) {
    let acc = [node.head.text];
    node.templateSpans.forEach((span, i) => {
      const expr = span.expression;
      const inner = ts.isConditionalExpression(expr) || ts.isParenthesizedExpression(expr) || ts.isIdentifier(expr)
        || ts.isElementAccessExpression(expr)
        || (ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) ? texts(expr) : [];
      const values = inner.length ? inner : [sample(expr, i === 0 && node.head.text === '')];
      acc = product(acc, values.map((v) => v + span.literal.text));
    });
    return acc;
  }
  return [];
}

/** The expression calls a function that writes the text in the UI language (see LOCALIZED). */
function localized(node: ts.Node): boolean {
  if (ts.isCallExpression(node) && LOCALIZED.test(node.expression.getText())) return true;
  return ts.forEachChild(node, (child) => localized(child) || undefined) ?? false;
}

/** The initializer of a local `const` with this name in an enclosing block, when it is a fixed text. */
function constValue(id: ts.Identifier): ts.Expression | undefined {
  for (let scope: ts.Node | undefined = id.parent; scope; scope = scope.parent) {
    if (!ts.isBlock(scope) && !ts.isSourceFile(scope)) continue;
    for (const st of scope.statements) {
      if (!ts.isVariableStatement(st) || !(st.declarationList.flags & ts.NodeFlags.Const)) continue;
      for (const d of st.declarationList.declarations) {
        if (ts.isIdentifier(d.name) && d.name.text === id.text && d.initializer && st.pos < id.pos) {
          const init = d.initializer;
          const fixed = ts.isStringLiteral(init) || ts.isNoSubstitutionTemplateLiteral(init) || ts.isConditionalExpression(init)
            || ts.isTemplateExpression(init) || (ts.isElementAccessExpression(init) && ts.isArrayLiteralExpression(init.expression));
          return fixed && texts(init).length ? init : undefined;
        }
      }
    }
  }
  return undefined;
}

export interface PromptSite {
  readonly file: string;
  readonly line: number;
  readonly text: string;
  /** The site also writes a Danish prompt (promptDa). */
  readonly danish: boolean;
}

const OWN_DISPLAY = /^(commandPrompt|builtInPrompt|catalogPrompt|polylinePrompt|linePrompt|pickStepPrompt|smartDimPrompt)$/;

/** Every command prompt written in the source. */
export function promptSites(): PromptSite[] {
  const sites: PromptSite[] = [];
  for (const [key, code] of Object.entries(SOURCES)) {
    if (!code.includes('prompt') && !code.includes('Prompt')) continue;
    const file = fileName(key);
    const sf = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const add = (node: ts.Expression, danish: boolean) => {
      if (localized(node)) return;
      const line = sf.getLineAndCharacterOfPosition(node.getStart()).line + 1;
      for (const text of texts(node)) sites.push({ file, line, text, danish });
    };
    const visit = (node: ts.Node): void => {
      if (ts.isPropertyAssignment(node) && node.name.getText() === 'prompt') {
        const danish = ts.isObjectLiteralExpression(node.parent) && node.parent.properties.some((p) => p.name?.getText() === 'promptDa');
        add(node.initializer, danish);
      } else if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken
        && ts.isPropertyAccessExpression(node.left) && node.left.name.text === 'prompt') {
        add(node.right, false);
      } else if ((ts.isFunctionDeclaration(node) || ts.isVariableDeclaration(node)) && node.name && /prompt/i.test(node.name.getText())
        && !OWN_DISPLAY.test(node.name.getText())) {
        const init = ts.isVariableDeclaration(node) ? node.initializer : undefined;
        const fn = ts.isFunctionDeclaration(node) ? node : init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) ? init : undefined;
        if (!fn && init) {
          if (ts.isObjectLiteralExpression(init)) {
            for (const p of init.properties) if (ts.isPropertyAssignment(p)) add(p.initializer, false);
          } else if (ts.isArrayLiteralExpression(init)) {
            for (const e of init.elements) add(e as ts.Expression, false);
          } else add(init, false);
        } else if (fn?.body) {
          if (!ts.isBlock(fn.body)) add(fn.body, false);
          else {
            const returns = (n: ts.Node): void => {
              if (ts.isReturnStatement(n) && n.expression) add(n.expression, false);
              if (!ts.isFunctionLike(n)) ts.forEachChild(n, returns);
            };
            ts.forEachChild(fn.body, returns);
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return sites;
}

const HEAD = /^-?([A-Z][A-Z0-9_-]*)(?=[: (·]|$)/;

/** A scanned text that is a command prompt (it starts with a command name), not a value, a label or an AI prompt. */
// The engine writes some prompts in Danish itself when the UI language is Danish; other languages get the English one.
const DANISH = /[æøå]|\b(Klik|Fjern|og|eller)\b/;
// LINE and PLINE build their prompt from the option buttons (linePrompt, polylinePrompt), so they need the buttons.
const OWN_BUTTON_PROMPTS = /^(LINE|PLINE) /;
// Texts the scanner builds that the engine never writes: `${angle ? ', Use line ' + angle : ''}` with the '' of angle.
const NEVER_WRITTEN = new Set(['ROTATE 1/2 · Pick two reference points, Use line  or type degrees + Enter']);
const isPrompt = (text: string) => HEAD.test(text) && /[a-z]/.test(text) && !DANISH.test(text) && !OWN_BUTTON_PROMPTS.test(text)
  && !text.startsWith('CMD ') && !/^\d/.test(text) && !NEVER_WRITTEN.has(text);

beforeAll(async () => {
  await Promise.all(TRANSLATED.map((l) => loadAppLanguage(l)));
});

// A word the scanner made up for a `${…}` (see sample); the engine puts a real one there, checked by 'has every prompt word'.
const SAMPLE_WORD = /^(Abc|2|CMD)([ ,+·]+(Abc|2|CMD))*$/;

/** The languages in which a prompt is still shown in English, also partly: a word in English inside it counts. */
export function englishIn(site: PromptSite): AppLanguage[] {
  const name = HEAD.exec(site.text)?.[0] ?? '';
  return TRANSLATED.filter((lang) => {
    if (lang === 'da' && site.danish) return false;
    const shown = commandPrompt({ prompt: site.text, name, options: [] }, lang);
    return shown === site.text || (shown === catalogPrompt(site.text, lang)
      && untranslatedPromptWords(site.text, lang).some((word) => !SAMPLE_WORD.test(word)));
  });
}

// A sample value the engine never writes, and the texts it writes there instead (the entity type, the grip kind).
const REAL_VALUES: Record<string, readonly string[]> = {
  'DIMJOGGED: Click a point on the selected Abc\'s rim:': ['circle', 'arc'].map((t) => `DIMJOGGED: Click a point on the selected ${t}'s rim:`),
  'DYNBLOCKEDITOR: Click the block to place the Abc grip "Abc":': ['flip', 'rotate', 'visibility']
    .map((kind) => `DYNBLOCKEDITOR: Click the block to place the ${kind} grip "Grip1":`),
};

describe('every command prompt in the source has a translation in every UI language', () => {
  const sites = promptSites().filter((s) => isPrompt(s.text))
    .flatMap((s) => (REAL_VALUES[s.text] ?? [s.text]).map((text) => ({ ...s, text })));

  it('finds the prompts of the engine', () => {
    expect(sites.length).toBeGreaterThan(400);
    expect(sites.some((s) => s.text === 'ID Specify point to inspect:')).toBe(true);
  });

  it.each(['5:1', '1:50', '2.5:1'])('keeps the complete scale %s in the fixed paper height prompt', (scale) => {
    const prompt = `CANNOSCALE: Fixed paper height: 7. Text following ${scale}: 3. Choose a scale or set paper height for text and dimensions.`;
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      const shown = commandPrompt({ name: 'CANNOSCALE', prompt, options: [] }, lang);
      if (lang !== 'en') expect(shown, lang).not.toContain('Fixed paper height');
      expect(shown, lang).toContain(scale);
      expect(shown, lang).toContain('7');
      expect(shown, lang).toContain('3');
    }
  });

  it('shows no prompt in English in another language', async () => {
    const report = sites.map((s) => ({ ...s, english: englishIn(s) }));
    // PROMPT_COVERAGE_REPORT=<file> writes every site with its languages, as evidence for a review.
    const out = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env.PROMPT_COVERAGE_REPORT;
    if (out) {
      const fsModule = 'node:fs'; // node-only module, kept out of the browser type set
      const { writeFileSync } = (await import(/* @vite-ignore */ fsModule)) as { writeFileSync: (p: string, data: string) => void };
      writeFileSync(out, JSON.stringify(report, null, 1));
    }
    const missing = report.filter((s) => s.english.length).map((s) => `${s.file}:${s.line} ${s.text} [${s.english.join(',')}]`);
    expect([...new Set(missing)]).toEqual([]);
  });
});

/** The first step of every command in the catalog, with something selected so modify commands show their options. */
function firstSteps(): ActiveCommandState[] {
  const doc = createBlankDocument();
  doc.entities = [
    { ...makeBaseProps(doc), type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } },
    { ...makeBaseProps(doc), type: 'circle', center: { x: 200, y: 0 }, radius: 20 },
  ] as typeof doc.entities;
  const states: ActiveCommandState[] = [];
  for (const { name } of COMMAND_CATALOG) {
    for (const selected of [new Set<string>(), new Set(doc.entities.map((e) => e.id))]) {
      try {
        const state = startCommand(name, doc, selected).nextState;
        if (state?.options?.length && /\[[^\]]+\]/.test(state.prompt)) states.push(state);
      } catch { /* a command that needs the app around it */ }
    }
  }
  return states;
}

describe('a translated prompt uses the button words and keeps what the user types', () => {
  const states = firstSteps();

  it('reaches option prompts of many commands', () => {
    expect(new Set(states.map((s) => s.name)).size).toBeGreaterThan(20);
  });

  it.each(TRANSLATED)('%s: every [option] shows its button word, and every (key) is a key the command accepts', (lang) => {
    const wrong: string[] = [];
    for (const state of states) {
      const shown = commandPrompt(state, lang);
      for (const list of state.prompt.match(/\[[^\][]*\]/g) ?? []) {
        for (const item of list.slice(1, -1).split('/')) {
          const opt = state.options.find((o) => o.label.toUpperCase() === item.toUpperCase() || o.keyword.toUpperCase() === item.toUpperCase());
          if (!opt) continue;
          const button = commandChoiceLabel(opt, state.name, lang);
          if (button !== opt.label && !shown.toLowerCase().includes(button.toLowerCase())) wrong.push(`${state.prompt} => ${shown} (button "${button}")`);
        }
      }
      const keys = new Set(state.options.map((o) => o.keyword.toUpperCase()));
      for (const [, key] of shown.matchAll(/\(([A-Z0-9]{1,8})\)(?=[/\]])/g)) if (!keys.has(key)) wrong.push(`${shown}: (${key}) is no key`);
    }
    expect(wrong).toEqual([]);
  });
});

describe('the words inserted into prompts, toasts and history tails', () => {
  it.each(TRANSLATED)('%s: has every prompt word', (lang) => {
    const english = PROMPT_WORDS.map(([, word]) => word.replace(/\{v\d\}/g, '2').replace(/\{t\d\}/g, 'A1'))
      .filter((word) => promptWord(word, lang) === word);
    expect(english).toEqual([]);
  });

  it.each(TRANSLATED)('%s: shows the STYLE and DIMSTYLE toasts and the XATTACH tail in the UI language', (lang) => {
    for (const [cmd, summary] of [
      ['STYLE', 'Applied text style "Standard" to 1 text object'], ['STYLE', 'Applied text style "Standard" to 3 text objects'],
      ['DIMSTYLE', 'Applied dim style "ISO-25" to 1 dimension'], ['DIMSTYLE', 'Applied dim style "ISO-25" to 3 dimensions'],
    ]) {
      const shown = commandOutcomeText(cmd, summary, lang);
      expect(shown, `${lang} ${summary}`).not.toMatch(/Applied/);
      expect(shown).toMatch(/"(Standard|ISO-25)"/);
    }
    const tail = 'XATTACH: Click to place "plan", or press Enter for 0,0. Scale 1, rotation 0°.';
    const line = appHistoryLine(`XATTACH: Loaded "plan.dxf" (3 objects). ${tail}`, lang);
    expect(line).not.toContain('Click to place');
    expect(line).toContain(commandPrompt({ prompt: tail, name: 'XATTACH', options: [] }, lang));
  });

  it.each(TRANSLATED)('%s: has one Find toast for one replacement and one for more', (lang) => {
    const one = trFmt('Replaced 1 occurrence of "{v1}" with "{v2}"', { v1: 'a', v2: 'b' }, lang);
    const many = trFmt('Replaced {v0} occurrences of "{v1}" with "{v2}"', { v0: 4, v1: 'a', v2: 'b' }, lang);
    expect(one).not.toMatch(/Replaced/);
    expect(many).toContain('4');
    expect(Object.keys(UI_TRANSLATIONS[lang] ?? {}).filter((key) => key.includes('occurrence(s) of'))).toEqual([]);
  });
});
