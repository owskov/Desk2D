/**
 * gns-sprog-rest-02: texts that were written straight into the code and so stayed in English (or only Danish)
 * in every UI language. They now go through the UI catalogs. Two kinds of checks:
 *  1. behaviour — the pre-export check, the first HATCH step and the Batch export notes in all 13 languages;
 *  2. a code guard — the same components may not show English text outside tr / trUi / trFmt / trBi again.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import ts from 'typescript';
import { createBlankDocument, makeBaseProps, type CadDocument, type CadEntity, type InsertEntity } from '@core/index';
import { runPreExportCheck, getPreExportCheck } from './compareDataQa';
import { SUPPORTED_APP_LANGUAGES, loadAppLanguage, trUi, type AppLanguage } from './i18n';
import { commandChoiceLabel, commandPrompt, danishHistoryLine } from './commandDisplay';
import enUi from '../../locales/ui/en.json';
import compareDataQaSource from './compareDataQa.ts?raw';
import commandDisplaySource from './commandDisplay.ts?raw';
import compareDialogsSource from '../../components/CompareDataDialogs.tsx?raw';
import dialogsSource from '../../components/Dialogs.tsx?raw';
import toolPanelsSource from '../../components/Wave1ToolPanels.tsx?raw';

const OTHER_LANGS = SUPPORTED_APP_LANGUAGES.filter((l): l is Exclude<AppLanguage, 'en'> => l !== 'en');

beforeAll(async () => {
  for (const lang of OTHER_LANGS) await loadAppLanguage(lang);
});

function line(doc: CadDocument, id: string, x1: number, y1: number, x2: number, y2: number, layer = '0'): CadEntity {
  return { ...makeBaseProps(doc), id, layer, type: 'line', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } };
}
function chair(doc: CadDocument, id: string, x: number, y: number): InsertEntity {
  return { ...makeBaseProps(doc), id, type: 'insert', blockName: 'STOL', position: { x, y }, scaleX: 1, scaleY: 1, rotation: 0 } as InsertEntity;
}

/** A drawing with a finding in most categories: zero length, loose ends, stacked copies, hidden objects, Z. */
function drawingWithFindings(): CadDocument {
  const d = createBlankDocument('qa', 'mm');
  d.blocks = { ...d.blocks, STOL: { name: 'STOL', basePoint: { x: 0, y: 0 }, entities: [] } } as CadDocument['blocks'];
  d.layers.push({ name: 'HJAELP', color: '#888888', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: false });
  d.entities.push(line(d, 'a', 0, 0, 100, 0), line(d, 'b', 100, 0, 100, 60)); // open outline: loose ends
  d.entities.push(line(d, 'zero', 10, 10, 10, 10));
  d.entities.push(chair(d, 'c1', 50, 50), chair(d, 'c2', 50, 50));
  d.entities.push(line(d, 'aux', 0, 20, 100, 20, 'HJAELP'));
  d.entities.push({ ...line(d, 'hid', 0, 30, 100, 30), visible: false });
  // An object that is not flat (Z ≠ 0), as an imported 3D file can have.
  d.entities.push({ ...makeBaseProps(d), id: 'z', layer: '0', type: 'line', p1: { x: 0, y: 40, z: 5 }, p2: { x: 100, y: 40 } } as unknown as CadEntity);
  return d;
}

// Fixed English parts of the new catalog texts, long enough not to occur in a translation by accident.
const englishParts = (texts: readonly string[]) => [...new Set(texts.flatMap((t) => t.split(/\{\w+\}/)).map((p) => p.trim()).filter((p) => p.length >= 12))];
const PREFLIGHT_TEXTS = [
  'No broken objects, missing layers or invalid numbers.',
  '{count} of them are on locked layers and are not deleted — unlock the layer first.',
  'Lines, arcs or polylines with no length. They are invisible but can confuse CNC/laser and other programs.',
  'The imported file had objects that were not flat (Z ≠ 0). Desk2D flattened them on import — check that they still sit where you expect.',
  'Objects with a height (Z) value. Other programs may show them out of place.',
  'Places where a line ends without meeting another (gap larger than 0.001 mm). This only matters for laser/CNC cutting and for hatching an area, where every outline must be closed. In diagrams and plans it is normal. Select & zoom shows where the ends are.',
  'Dimension texts that lie on top of each other and are hard to read.',
  '{list} — copies on top of each other inflate counts and parts lists.',
  'No blocks lie exactly on top of each other.',
  'These objects are omitted from PDF/print.',
  'No objects are excluded by visibility or layer settings.',
  'Hidden objects: {count}. Use Show All in Model to restore them without changing layers.',
  'Layers that are off, frozen or set not to print: {layers}.',
];

describe('pre-export check (PREEXPORTAUDIT) in every UI language', () => {
  it('every new text has a catalog key', () => {
    for (const text of PREFLIGHT_TEXTS) expect(enUi, text).toHaveProperty([text]);
  });

  it('English is unchanged and is still the default', () => {
    const doc = drawingWithFindings();
    expect(runPreExportCheck(doc, 'en')).toEqual(runPreExportCheck(doc));
    const zero = runPreExportCheck(doc).find((c) => c.key === 'zeroLength')!;
    expect(zero.title).toBe('Zero-length objects');
    expect(zero.explanation).toBe('Lines, arcs or polylines with no length. They are invisible but can confuse CNC/laser and other programs.');
    expect(zero.fixLabel).toBe('Delete them');
  });

  for (const lang of OTHER_LANGS) {
    it(`${lang}: same findings, no English titles, explanations or fix buttons`, () => {
      for (const doc of [drawingWithFindings(), createBlankDocument('empty', 'mm')]) {
        const en = runPreExportCheck(doc);
        const shown = runPreExportCheck(doc, lang);
        expect(shown.map((c) => [c.key, c.count, c.entityIds, c.points, c.fix, c.informational]))
          .toEqual(en.map((c) => [c.key, c.count, c.entityIds, c.points, c.fix, c.informational]));
        shown.forEach((c, i) => {
          expect(c.title, `${c.key} title`).not.toBe(en[i].title);
          if (c.fixLabel) expect(c.fixLabel, `${c.key} fix`).not.toBe(en[i].fixLabel);
          // Drawing errors quote the AUDIT findings, which name objects in English; every other text is translated.
          if (c.key !== 'database' || c.count === 0) {
            for (const part of englishParts(PREFLIGHT_TEXTS)) expect(c.explanation, `${c.key}: "${part}"`).not.toContain(part);
          }
        });
      }
    });
  }

  it('the cache keeps one result per language', () => {
    const doc = drawingWithFindings();
    expect(getPreExportCheck(doc, 'da')).toBe(getPreExportCheck(doc, 'da'));
    expect(getPreExportCheck(doc, 'da')).not.toBe(getPreExportCheck(doc));
    expect(getPreExportCheck(doc)[0].title).toBe('Drawing errors');
  });
});

describe('first HATCH step in every UI language', () => {
  const prompt = 'HATCH Pick internal point (Pattern=ANSI31, Island=normal, GapTol=0) or [Settings/Normal/Outer/Ignore/Pattern]:';
  const options = [
    { label: 'Settings', keyword: 'S' },
    { label: 'Island: Normal', keyword: 'NORMAL' },
    { label: 'Island: Outer', keyword: 'OUTER' },
    { label: 'Island: Ignore', keyword: 'IGNORE' },
  ];
  it('English is unchanged', () => {
    expect(commandPrompt({ name: 'HATCH', prompt, options }, 'en')).toBe(prompt);
  });
  for (const lang of OTHER_LANGS) {
    it(`${lang}: prompt and Island chips are translated and keep the keys to type`, () => {
      const shown = commandPrompt({ name: 'HATCH', prompt, options }, lang);
      expect(shown.startsWith('HATCH ')).toBe(true);
      expect(shown).not.toContain('Pick internal point');
      expect(shown).not.toContain(' or [');
      expect(shown).not.toContain('Settings/');
      expect(shown).toContain('ANSI31');
      for (const key of ['(S)', '(NORMAL)', '(OUTER)', '(IGNORE)']) expect(shown).toContain(key);
      // The option list shows the chip words (as in every prompt); Pattern has no chip and stays the word to type.
      for (const opt of options.slice(1)) {
        const chip = commandChoiceLabel(opt, 'HATCH', lang);
        expect(chip).not.toBe(opt.label);
        expect(shown).toContain(`${chip} (${opt.keyword})`);
      }
    });
  }
});

describe('Batch export notes in the Danish history line', () => {
  it('use the same words as the catalog, e.g. henvisningslinjer for leaders', () => {
    const notes = ['leaders exported as polyline + solid arrowhead + text', 'tables exported as grid lines + text', 'MLINEs exported as parallel lines'];
    const shown = danishHistoryLine(`Batch export notice: Plan.dxf: ${notes.join('; ')}.`);
    expect(shown).toBe(`Batch-eksport, bemærk: Plan.dxf: ${notes.map((n) => trUi(n, 'da', 'app.history')).join('; ')}.`);
    expect(shown).toContain('henvisningslinjer gemt som polylinje');
    expect(shown).not.toMatch(/\bledere\b/);
  });
});

// -------------------------------------------------------------------------------------------------
// Code guard: English shown to the user must go through the translation helpers in these places.
// -------------------------------------------------------------------------------------------------

const TRANSLATORS = new Set(['tr', 'trUi', 'trFmt', 'trBi', 'tUi']);
const TEXT_ATTRIBUTES = new Set(['title', 'placeholder', 'aria-label', 'alt', 'label']);
// A word with lower-case letters; names written in capitals only (ISO, DXF, HATCH) stay as they are.
const WORDS = /[a-z]{2,}/;
const TWO_WORDS = /[A-Za-z]{2,}[^A-Za-z{}]+[A-Za-z]{2,}/;

function findDeclaration(sf: ts.SourceFile, name: string): ts.Node {
  let found: ts.Node | undefined;
  const visit = (node: ts.Node) => {
    if (found) return;
    if ((ts.isFunctionDeclaration(node) || ts.isVariableDeclaration(node)) && node.name?.getText(sf) === name) found = node;
    else ts.forEachChild(node, visit);
  };
  visit(sf);
  if (!found) throw new Error(`${name} not found in ${sf.fileName}`);
  return found;
}

const literalText = (node: ts.Node): string | null =>
  ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) ? node.text
    : ts.isTemplateExpression(node) ? [node.head.text, ...node.templateSpans.map((s) => s.literal.text)].join(' ') : null;

function insideTranslator(node: ts.Node): boolean {
  for (let p = node.parent; p; p = p.parent) {
    if (ts.isCallExpression(p)) {
      const callee = ts.isIdentifier(p.expression) ? p.expression.text : ts.isPropertyAccessExpression(p.expression) ? p.expression.name.text : '';
      return TRANSLATORS.has(callee);
    }
    if (ts.isBlock(p) || ts.isSourceFile(p)) return false;
  }
  return false;
}

/** Literal in a JSX text position: a child, a text attribute, or a branch of ?: / && / || / + leading to one. */
function jsxTextPosition(node: ts.Node): boolean {
  let p: ts.Node = node;
  while (p.parent && (ts.isParenthesizedExpression(p.parent) || ts.isConditionalExpression(p.parent)
    || (ts.isBinaryExpression(p.parent) && [ts.SyntaxKind.PlusToken, ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(p.parent.operatorToken.kind)))) {
    if (ts.isConditionalExpression(p.parent) && p.parent.condition === p) return false;
    p = p.parent;
  }
  const holder = p.parent;
  if (holder && ts.isJsxExpression(holder)) {
    const owner = holder.parent;
    return ts.isJsxAttribute(owner) ? TEXT_ATTRIBUTES.has(owner.name.getText()) : true;
  }
  return Boolean(holder && ts.isJsxAttribute(holder) && TEXT_ATTRIBUTES.has(holder.name.getText()));
}

function untranslatedJsx(file: string, source: string, component: string): string[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const hits: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isJsxText(node) && WORDS.test(node.text)) hits.push(node.text.trim());
    const text = literalText(node);
    if (text !== null && WORDS.test(text) && jsxTextPosition(node) && !insideTranslator(node)) hits.push(text);
    ts.forEachChild(node, visit);
  };
  visit(findDeclaration(sf, component));
  return hits;
}

function untranslatedCore(file: string, source: string, fn: string, properties: ReadonlySet<string>): string[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const hits: string[] = [];
  const visit = (node: ts.Node, inText: boolean) => {
    const text = literalText(node);
    if (inText && text !== null && TWO_WORDS.test(text) && !insideTranslator(node)) hits.push(text);
    const childInText = inText
      || (ts.isPropertyAssignment(node) && properties.has(node.name.getText(sf)))
      || (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'push')
      || ts.isReturnStatement(node);
    ts.forEachChild(node, (child) => visit(child, childInText));
  };
  visit(findDeclaration(sf, fn), false);
  return hits;
}

describe('code guard: no English UI text outside the translation helpers', () => {
  it('pre-export check: titles, explanations, fix buttons and reasons', () => {
    expect(untranslatedCore('compareDataQa.ts', compareDataQaSource, 'runPreExportCheck', new Set(['title', 'explanation', 'fixLabel']))).toEqual([]);
  });
  it('pre-export dialog (PreflightDialog)', () => {
    expect(untranslatedJsx('CompareDataDialogs.tsx', compareDialogsSource, 'PreflightDialog')).toEqual([]);
  });
  it('HATCH settings dialog (HatchModal)', () => {
    expect(untranslatedJsx('Dialogs.tsx', dialogsSource, 'HatchModal')).toEqual([]);
  });
  it('text and dimension styles panel (StylesPanel), incl. the unit suffix placeholder', () => {
    expect(untranslatedJsx('Wave1ToolPanels.tsx', toolPanelsSource, 'StylesPanel')).toEqual([]);
  });
  it('the Danish history line takes the DXF export notes from the catalog', () => {
    expect(commandDisplaySource).not.toMatch(/'leaders exported as polyline \+ solid arrowhead \+ text', '/);
  });
});
