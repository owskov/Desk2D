#!/usr/bin/env node
/**
 * Desk2D i18n key extractor. Safe to run at any time: it only adds what is new in the code.
 *
 * Usage (from the repository root):
 *   node scripts/extract-i18n.mjs            add the strings that are new in src/ to the English catalogs
 *   node scripts/extract-i18n.mjs --check    report only, write nothing; exit 1 if a normal run would change a file
 *   node scripts/extract-i18n.mjs --prune    also delete the keys listed as "looks unused" (from every UI language)
 *
 * What a normal run does:
 *  - `src/locales/ui/en.json`: adds each key that the code uses but the file lacks. Existing keys are never changed,
 *    moved or deleted, also keys added by hand. A new line goes next to its alphabetical neighbours, and the file keeps
 *    its order, indentation and line endings, so the Git diff is just the new lines. A second run changes nothing.
 *  - `src/locales/ui/da.json`: adds the inline Danish of bilingual helpers (`trBi`, `t(lang, en, da)` …) when the file
 *    lacks the key. Existing Danish is never touched.
 *  - `src/locales/help/en.json`: mirrors the F1 Help articles, shortcuts and videos of `helpContent.ts` and
 *    `helpScripting.ts`. Entries no longer in the code stay until `--prune`.
 *  - Keys that no code seems to use are only listed in the terminal. Check the list before using `--prune`: keys that
 *    are built at run time (for example from data files) also show up there.
 *  - The other languages are never written. Afterwards `npm run check-i18n` lists the keys they still need.
 */

import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const ARGS = process.argv.slice(2);
const CHECK = ARGS.includes('--check');
const PRUNE = ARGS.includes('--prune');
const unknownArgs = ARGS.filter((a) => a !== '--check' && a !== '--prune');
if (unknownArgs.length) {
  console.error(`Unknown option: ${unknownArgs.join(' ')}\nUsage: node scripts/extract-i18n.mjs [--check] [--prune]`);
  process.exit(2);
}

const REPO_ROOT = process.cwd();
const SRC_DIR = path.join(REPO_ROOT, 'src');
const UI_DIR = path.join(SRC_DIR, 'locales', 'ui');
const UI_EN_PATH = path.join(UI_DIR, 'en.json');
const UI_DA_PATH = path.join(UI_DIR, 'da.json');
const HELP_EN_PATH = path.join(SRC_DIR, 'locales', 'help', 'en.json');
const DOTTED_KEY = /^[a-z][a-zA-Z0-9]*\.[a-zA-Z0-9.]+$/;
// Fixed locale so a new key lands in the same place on every machine.
const collator = new Intl.Collator('en');

// Files where local `t(da, en)` takes Danish FIRST and English SECOND
const REVERSED_BI_FILES = new Set([
  'LocalAgentPanel.tsx',
  'AgentLibrary.tsx',
  'AgentProfileEditor.tsx',
  'AgentProgress.tsx',
  'AgentDrawingPicker.tsx',
  'AgentMessage.tsx',
  'AgentGuide.tsx',
]);

// Files where local `t(en, da)` or `tr(en, da)` or `L(en, da)` or `tss(en, da)` takes English FIRST and Danish SECOND
const EN_DA_BI_FILES = new Map([
  ['CamStudioDialog.tsx', new Set(['tr'])],
  ['SheetsDialog.tsx', new Set(['t'])],
  ['PackageExportDialog.tsx', new Set(['t'])],
  ['ColorHexInput.tsx', new Set(['t'])],
  ['ToleranceBuilder.tsx', new Set(['tr'])],
  ['V3Dialogs.tsx', new Set(['tr'])],
  ['V5Dialogs.tsx', new Set(['tss'])],
  ['Wave1ToolPanels.tsx', new Set(['tr'])],
  ['Ribbon.tsx', new Set(['L'])],
]);

function getStr(node) {
  if (!node) return null;
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  return null;
}

function getStrArray(node) {
  if (!node || !ts.isArrayLiteralExpression(node)) return null;
  const out = [];
  for (const el of node.elements) {
    const s = getStr(el);
    if (s !== null) out.push(s);
  }
  return out;
}

function getProp(obj, name) {
  if (!obj || !ts.isObjectLiteralExpression(obj)) return null;
  for (const p of obj.properties) {
    if (ts.isPropertyAssignment(p)) {
      const k = ts.isIdentifier(p.name) ? p.name.text : getStr(p.name);
      if (k === name) return p.initializer;
    }
  }
  return null;
}

function collectFiles(dir) {
  const out = [];
  const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'locales') continue;
      out.push(...collectFiles(full));
    } else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name) && !entry.name.includes('.test.')) {
      out.push(full);
    }
  }
  return out;
}

/**
 * A flat `{ "key": "value", … }` catalog with one entry per line. Unchanged entries keep their exact text,
 * so writing the file back only touches the lines that were added or removed.
 */
function readFlatCatalog(filePath) {
  const text = fs.readFileSync(filePath, 'utf8');
  const bom = text.startsWith('\uFEFF') ? '\uFEFF' : '';
  const body = bom ? text.slice(1) : text;
  const eol = body.includes('\r\n') ? '\r\n' : '\n';
  const lines = body.split(/\r?\n/);
  const finalNewline = lines.at(-1) === '';
  if (finalNewline) lines.pop();
  const fail = (why) => {
    throw new Error(`${path.relative(REPO_ROOT, filePath)}: ${why}. Nothing was written; fix the file or add the key by hand.`);
  };
  if (lines[0] !== '{' || lines.at(-1) !== '}') fail('expected a flat JSON object starting with "{" and ending with "}"');
  const entries = [];
  for (let i = 1; i < lines.length - 1; i++) {
    const m = /^(\s*)("(?:[^"\\]|\\.)*"):\s*("(?:[^"\\]|\\.)*")(,?)\s*$/.exec(lines[i]);
    if (!m) fail(`line ${i + 1} is not a single "key": "value" entry`);
    entries.push({ key: JSON.parse(m[2]), line: lines[i].replace(/,\s*$/, '') });
  }
  const parsed = JSON.parse(body);
  if (new Set(entries.map((e) => e.key)).size !== Object.keys(parsed).length) {
    // Duplicate keys: JSON.parse keeps the last one. check-i18n reports them; never guess which one to keep.
    fail('it contains duplicate keys (see npm run check-i18n)');
  }
  const indent = /^\s*/.exec(entries[0]?.line ?? '  ')[0] || '  ';
  return { filePath, text, bom, eol, finalNewline, indent, entries, keys: new Set(entries.map((e) => e.key)) };
}

/**
 * Insert right after its alphabetical predecessor (the largest key that sorts before it), so a sorted run stays
 * sorted and two teams adding different keys touch different places in the file.
 */
function insertEntry(cat, key, value) {
  const line = `${cat.indent}${JSON.stringify(key)}: ${JSON.stringify(value)}`;
  let at = 0;
  let best = null;
  cat.entries.forEach((e, i) => {
    if (collator.compare(e.key, key) < 0 && (best === null || collator.compare(e.key, best) >= 0)) {
      best = e.key;
      at = i + 1;
    }
  });
  cat.entries.splice(at, 0, { key, line });
  cat.keys.add(key);
}

function removeEntries(cat, keys) {
  const before = cat.entries.length;
  cat.entries = cat.entries.filter((e) => !keys.has(e.key));
  for (const k of keys) cat.keys.delete(k);
  return before - cat.entries.length;
}

function renderFlatCatalog(cat) {
  const lines = ['{', ...cat.entries.map((e, i) => (i < cat.entries.length - 1 ? `${e.line},` : e.line)), '}'];
  return cat.bom + lines.join(cat.eol) + (cat.finalNewline ? cat.eol : '');
}

const enCat = readFlatCatalog(UI_EN_PATH);
const daCat = readFlatCatalog(UI_DA_PATH);

// Everything the code asks for: key -> { en, da?, file }. The first occurrence wins.
const extracted = new Map();
let currentFile = '';

function addUi(key, enVal, daVal) {
  if (!key || !enVal) return;
  const hit = extracted.get(key);
  if (!hit) extracted.set(key, { en: enVal, da: daVal || undefined, file: currentFile });
  else if (daVal && !hit.da) hit.da = daVal;
}

function addPhrase(enText, ctx, daText) {
  if (!enText || !enText.trim()) return;
  const key = ctx ? `${ctx}::${enText}` : enText;
  addUi(key, enText, daText);
}

// Every string, template part and JSX text in src/: a catalog key found nowhere here looks unused.
const literals = new Set();
// Static prefixes such as `ribbon.${id}` or "menu." + id keep dotted keys below them in use.
const keyPrefixes = new Set();
const KEY_PREFIX = /^[a-z][a-zA-Z0-9.]*\.$/;
function collectLiteral(node) {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    literals.add(node.text);
    if (KEY_PREFIX.test(node.text)) keyPrefixes.add(node.text);
  } else if (ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
    literals.add(node.text);
    if (ts.isTemplateHead(node) && KEY_PREFIX.test(node.text)) keyPrefixes.add(node.text);
  } else if (ts.isJsxText(node)) {
    const raw = node.text;
    literals.add(raw);
    literals.add(raw.trim());
    literals.add(raw.replace(/\s+/g, ' ').trim());
  }
}

const files = collectFiles(SRC_DIR);

for (const filePath of files) {
  currentFile = filePath;
  const src = fs.readFileSync(filePath, 'utf8');
  const baseName = path.basename(filePath);
  const sf = ts.createSourceFile(
    filePath,
    src,
    ts.ScriptTarget.Latest,
    true,
    filePath.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const enDaNames = EN_DA_BI_FILES.get(baseName);
  const isReversedBi = REVERSED_BI_FILES.has(baseName);

  function visit(node) {
    collectLiteral(node);
    if (ts.isCallExpression(node)) {
      const callee = ts.isIdentifier(node.expression)
        ? node.expression.text
        : ts.isPropertyAccessExpression(node.expression)
          ? node.expression.name.text
          : '';
      const args = node.arguments;

      // 1. tr('English', ctx?) or __tr('English', ctx?)
      if ((callee === 'tr' || callee === '__tr') && !enDaNames?.has(callee)) {
        const s0 = getStr(args[0]);
        const s1 = getStr(args[1]);
        if (s0 !== null) {
          addPhrase(s0, s1 && args.length === 2 ? s1 : undefined);
        }
      }

      // 2. trUi('English', lang, ctx?)
      if (callee === 'trUi') {
        const s0 = getStr(args[0]);
        const s2 = getStr(args[2]);
        if (s0 !== null) addPhrase(s0, s2 || undefined);
      }

      // 3. trFmt('Template {x}', vars, lang, ctx?)
      if (callee === 'trFmt') {
        const s0 = getStr(args[0]);
        const s3 = getStr(args[3]);
        if (s0 !== null) addPhrase(s0, s3 || undefined);
      }

      // 4. trBi('English', 'Dansk', lang)
      if (callee === 'trBi') {
        const sEn = getStr(args[0]);
        const sDa = getStr(args[1]);
        if (sEn !== null) addPhrase(sEn, undefined, sDa || undefined);
      }

      // 5. ParametricPanels: t(lang, 'en', 'da')
      if (baseName === 'ParametricPanels.tsx' && callee === 't' && args.length === 3) {
        const sEn = getStr(args[1]);
        const sDa = getStr(args[2]);
        if (sEn !== null) addPhrase(sEn, undefined, sDa || undefined);
      }

      // 6. Local (en, da) helpers
      if (enDaNames?.has(callee) && args.length === 2) {
        const sEn = getStr(args[0]);
        const sDa = getStr(args[1]);
        if (sEn !== null) addPhrase(sEn, undefined, sDa || undefined);
      }

      // 7. LocalAgentPanel & friends: t(da, en)
      if (isReversedBi && callee === 't' && args.length === 2) {
        const sDa = getStr(args[0]);
        const sEn = getStr(args[1]);
        if (sEn !== null) addPhrase(sEn, undefined, sDa || undefined);
      }
    }

    // 8. Ribbon.tsx: <ToolBtn label="..." desc="..." title="..." /> and <RibbonHintButton hintLabel="..." title="..." />
    if (baseName === 'Ribbon.tsx' && (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node))) {
      const tag = node.tagName.getText(sf);
      if (tag === 'ToolBtn' || tag === 'RibbonHintButton') {
        for (const attr of node.attributes.properties) {
          if (ts.isJsxAttribute(attr) && attr.initializer && ts.isStringLiteral(attr.initializer)) {
            const name = attr.name.getText(sf);
            if (['label', 'desc', 'title', 'hintLabel'].includes(name)) {
              addPhrase(attr.initializer.text);
            }
          }
        }
      }
    }

    ts.forEachChild(node, visit);
  }
  visit(sf);

  // 9. Specialized data-driven catalogs
  if (baseName === 'commands.ts') {
    ts.forEachChild(sf, function walkCmds(node) {
      if (ts.isVariableDeclaration(node) && node.name.getText(sf) === 'COMMAND_CATALOG' && node.initializer && ts.isArrayLiteralExpression(node.initializer)) {
        for (const el of node.initializer.elements) {
          if (ts.isObjectLiteralExpression(el)) {
            const label = getStr(getProp(el, 'label'));
            const desc = getStr(getProp(el, 'description'));
            if (label) addPhrase(label, 'cmdLabel');
            if (desc) addPhrase(desc, 'cmdDesc');
          }
        }
      }
      ts.forEachChild(node, walkCmds);
    });
  }

  if (baseName === 'featureRegistry.ts') {
    ts.forEachChild(sf, function walkFeat(node) {
      if (ts.isVariableDeclaration(node) && node.name.getText(sf) === 'RIBBON_TAB_DISPLAY_INFO' && node.initializer && ts.isObjectLiteralExpression(node.initializer)) {
        for (const p of node.initializer.properties) {
          if (ts.isPropertyAssignment(p) && ts.isObjectLiteralExpression(p.initializer)) {
            const lEn = getStr(getProp(p.initializer, 'labelEn'));
            const lDa = getStr(getProp(p.initializer, 'labelDa'));
            const sEn = getStr(getProp(p.initializer, 'summaryEn'));
            const sDa = getStr(getProp(p.initializer, 'summaryDa'));
            if (lEn) addPhrase(lEn, 'ribbonTab', lDa || undefined);
            if (sEn) addPhrase(sEn, 'ribbonTabSummary', sDa || undefined);
          }
        }
      }
      if (ts.isVariableDeclaration(node) && node.name.getText(sf) === 'FEATURE_REGISTRY' && node.initializer && ts.isArrayLiteralExpression(node.initializer)) {
        for (const el of node.initializer.elements) {
          if (ts.isObjectLiteralExpression(el)) {
            const label = getStr(getProp(el, 'label'));
            const summary = getStr(getProp(el, 'summary'));
            if (label) addPhrase(label, 'featureGroup');
            if (summary) addPhrase(summary, 'featureGroupSummary');
          }
        }
      }
      ts.forEachChild(node, walkFeat);
    });
  }

  if (baseName === 'powerEditCatalog.ts') {
    ts.forEachChild(sf, function walkPe(node) {
      if (ts.isVariableDeclaration(node) && node.name.getText(sf) === 'POWER_EDIT_RIBBON_GROUPS' && node.initializer && ts.isArrayLiteralExpression(node.initializer)) {
        for (const g of node.initializer.elements) {
          if (ts.isObjectLiteralExpression(g)) {
            const title = getStr(getProp(g, 'title'));
            if (title) addPhrase(title, 'powerEditGroup');
            const cols = getProp(g, 'columns');
            if (cols && ts.isArrayLiteralExpression(cols)) {
              for (const col of cols.elements) {
                if (ts.isArrayLiteralExpression(col)) {
                  for (const tool of col.elements) {
                    if (ts.isObjectLiteralExpression(tool)) {
                      const label = getStr(getProp(tool, 'label'));
                      const when = getStr(getProp(tool, 'when'));
                      if (label) addPhrase(label, 'powerEditLabel');
                      if (when) addPhrase(when, 'powerEditWhen');
                    }
                  }
                }
              }
            }
          }
        }
      }
      ts.forEachChild(node, walkPe);
    });
  }

  if (baseName === 'parametricText.ts') {
    const extractEnDaObj = (varName, ctx) => {
      ts.forEachChild(sf, function walk(node) {
        if (ts.isVariableDeclaration(node) && node.name.getText(sf) === varName && node.initializer && ts.isObjectLiteralExpression(node.initializer)) {
          const enObj = getProp(node.initializer, 'en');
          const daObj = getProp(node.initializer, 'da');
          if (enObj && ts.isObjectLiteralExpression(enObj)) {
            for (const p of enObj.properties) {
              if (ts.isPropertyAssignment(p)) {
                const k = ts.isIdentifier(p.name) ? p.name.text : getStr(p.name);
                const vEn = getStr(p.initializer);
                const vDa = k && daObj ? getStr(getProp(daObj, k)) : null;
                if (vEn) addPhrase(vEn, ctx, vDa || undefined);
              }
            }
          }
        }
        ts.forEachChild(node, walk);
      });
    };
    extractEnDaObj('CONSTRAINT_KIND_NAMES', 'constraintKind');
    extractEnDaObj('CONSTRAINT_KIND_HELP', 'constraintHelp');
    extractEnDaObj('MESSAGES', 'param');
    // Also entity nouns & desc tokens from parametricText.ts
    for (const [en, da] of [
      ['line', 'linje'], ['circle', 'cirkel'], ['arc', 'bue'], ['polyline', 'polylinje'],
      ['point', 'punkt'], ['ellipse', 'ellipse'], ['spline', 'spline'], ['text', 'tekst'],
      ['block', 'blok'], ['hatch', 'skravering'], ['dimension', 'målsætning'],
    ]) addPhrase(en, 'entityNoun', da);
    for (const [en, da] of [
      ['(deleted object)', '(slettet objekt)'], ['Line', 'Linje'], ['Circle', 'Cirkel'],
      ['Arc', 'Bue'], ['Polyline', 'Polylinje'], ['pts', 'pkt.'], ['Point', 'Punkt'],
      ['Ellipse', 'Ellipse'], ['Spline', 'Spline'], [' (one point only)', ' (kun ét punkt)'],
    ]) addPhrase(en, 'entityDesc', da);
  }

  if (baseName === 'AgentConnectDialog.tsx') {
    ts.forEachChild(sf, function walk(node) {
      if (ts.isVariableDeclaration(node) && node.name.getText(sf) === 'TEXT' && node.initializer) {
        const init = ts.isAsExpression(node.initializer) ? node.initializer.expression : node.initializer;
        if (ts.isObjectLiteralExpression(init)) {
          const enObj = getProp(init, 'en');
          const daObj = getProp(init, 'da');
          if (enObj && ts.isObjectLiteralExpression(enObj)) {
            for (const p of enObj.properties) {
              if (ts.isPropertyAssignment(p)) {
                const k = ts.isIdentifier(p.name) ? p.name.text : getStr(p.name);
                const vEn = getStr(p.initializer);
                const daProp = k && daObj ? getProp(daObj, k) : null;
                if (vEn) {
                  addPhrase(vEn, 'agentConnect', getStr(daProp) || undefined);
                } else if (ts.isObjectLiteralExpression(p.initializer)) {
                  for (const sp of p.initializer.properties) {
                    if (ts.isPropertyAssignment(sp)) {
                      const sk = ts.isIdentifier(sp.name) ? sp.name.text : getStr(sp.name);
                      const svEn = getStr(sp.initializer);
                      const svDa = sk && daProp && ts.isObjectLiteralExpression(daProp) ? getStr(getProp(daProp, sk)) : null;
                      if (svEn) addPhrase(svEn, 'agentConnect', svDa || undefined);
                    }
                  }
                }
              }
            }
          }
        }
      }
      ts.forEachChild(node, walk);
    });
  }

  if (baseName === 'agentConnect.ts') {
    ts.forEachChild(sf, function walk(node) {
      if (ts.isVariableDeclaration(node) && node.name.getText(sf) === 'AGENT_CONNECTION_CHECK' && node.initializer && ts.isObjectLiteralExpression(node.initializer)) {
        const vEn = getStr(getProp(node.initializer, 'en'));
        const vDa = getStr(getProp(node.initializer, 'da'));
        if (vEn) addPhrase(vEn, 'agentConnect', vDa || undefined);
      }
      if (ts.isVariableDeclaration(node) && node.name.getText(sf) === 'AGENT_EXAMPLE_PROMPTS' && node.initializer && ts.isArrayLiteralExpression(node.initializer)) {
        for (const el of node.initializer.elements) {
          if (ts.isObjectLiteralExpression(el)) {
            const vEn = getStr(getProp(el, 'en'));
            const vDa = getStr(getProp(el, 'da'));
            if (vEn) addPhrase(vEn, 'agentConnect', vDa || undefined);
          }
        }
      }
      ts.forEachChild(node, walk);
    });
    addPhrase('the folder I specify', 'agentConnect', 'den mappe, jeg angiver');
    addPhrase(
      'Use Desk2D to list the drawings in {destination}. Do not save or export any files.',
      'agentConnect',
      'Brug Desk2D til at vise tegningerne i {destination}. Gem eller eksportér ingen filer.',
    );
  }
}

// Extract master English F1 Help bundle from helpContent.ts + helpScripting.ts
function extractHelpBundle() {
  const helpOut = {
    categoryLabels: {},
    quickTopics: {},
    articles: {},
    shortcuts: {},
    videos: {},
  };
  for (const rel of ['src/libs/core/helpContent.ts', 'src/libs/core/helpScripting.ts']) {
    const full = path.join(REPO_ROOT, rel);
    const src = fs.readFileSync(full, 'utf8');
    const sf = ts.createSourceFile(full, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);

    function walk(node) {
      if (ts.isVariableDeclaration(node) && node.initializer) {
        const name = node.name.getText(sf);
        if (name === 'HELP_CATEGORY_LABELS' && ts.isObjectLiteralExpression(node.initializer)) {
          for (const p of node.initializer.properties) {
            if (ts.isPropertyAssignment(p)) {
              const k = ts.isIdentifier(p.name) ? p.name.text : getStr(p.name);
              const v = getStr(p.initializer);
              if (k && v) helpOut.categoryLabels[k] = v;
            }
          }
        }
        if (name === 'HELP_QUICK_TOPICS' && ts.isArrayLiteralExpression(node.initializer)) {
          for (const el of node.initializer.elements) {
            const s = getStr(el);
            if (s) helpOut.quickTopics[s] = s;
          }
        }
        if ((name === 'HELP_ARTICLES' || name === 'SCRIPTING_HELP_ARTICLES') && ts.isArrayLiteralExpression(node.initializer)) {
          for (const el of node.initializer.elements) {
            if (!ts.isObjectLiteralExpression(el)) continue;
            const id = getStr(getProp(el, 'id'));
            if (!id) continue;
            const entry = {};
            const categoryLabel = getStr(getProp(el, 'categoryLabel'));
            const title = getStr(getProp(el, 'title'));
            const summary = getStr(getProp(el, 'summary'));
            const coreTitle = getStr(getProp(el, 'coreTitle'));
            const coreSummary = getStr(getProp(el, 'coreSummary'));
            const keywords = getStrArray(getProp(el, 'keywords'));
            const steps = getStrArray(getProp(el, 'steps'));
            const tips = getStrArray(getProp(el, 'tips'));
            if (categoryLabel) entry.categoryLabel = categoryLabel;
            if (title) entry.title = title;
            if (summary) entry.summary = summary;
            if (coreTitle) entry.coreTitle = coreTitle;
            if (coreSummary) entry.coreSummary = coreSummary;
            if (keywords) entry.keywords = keywords;
            if (steps) entry.steps = steps;
            if (tips) entry.tips = tips;
            helpOut.articles[id] = entry;
          }
        }
        if (name === 'HELP_SHORTCUTS' && ts.isArrayLiteralExpression(node.initializer)) {
          for (const el of node.initializer.elements) {
            if (!ts.isObjectLiteralExpression(el)) continue;
            const keys = getStr(getProp(el, 'keys'));
            if (!keys) continue;
            helpOut.shortcuts[keys] = {
              action: getStr(getProp(el, 'action')) ?? '',
              context: getStr(getProp(el, 'context')) ?? '',
              keywords: getStrArray(getProp(el, 'keywords')) ?? [],
            };
          }
        }
        if (name === 'HELP_VIDEO_TUTORIALS' && ts.isArrayLiteralExpression(node.initializer)) {
          for (const rawEl of node.initializer.elements) {
            const el = ts.isCallExpression(rawEl) ? rawEl.arguments[0] : rawEl;
            if (!el || !ts.isObjectLiteralExpression(el)) continue;
            const slug = getStr(getProp(el, 'slug'));
            if (!slug) continue;
            const cat = getStr(getProp(el, 'category'));
            helpOut.videos[slug] = {
              categoryLabel: getStr(getProp(el, 'categoryLabel')) ?? (cat ? helpOut.categoryLabels[cat] ?? '' : ''),
              title: getStr(getProp(el, 'title')) ?? '',
              summary: getStr(getProp(el, 'summary')) ?? '',
              langNote: getStr(getProp(el, 'langNote')) ?? '',
              keywords: getStrArray(getProp(el, 'keywords')) ?? [],
            };
          }
        }
      }
      ts.forEachChild(node, walk);
    }
    walk(sf);
  }
  return helpOut;
}

// ---------------------------------------------------------------------------------------------------------------
// Merge into the catalogs without losing anything that is already there.

const rel = (p) => path.relative(REPO_ROOT, p).split(path.sep).join('/');
const isUsed = (key) => {
  if (extracted.has(key)) return true;
  const sep = key.indexOf('::');
  const phrase = sep > 0 ? key.slice(sep + 2) : key;
  if (literals.has(key) || literals.has(phrase)) return true;
  if (DOTTED_KEY.test(key)) for (const p of keyPrefixes) if (key.startsWith(p)) return true;
  return false;
};

// 1. UI: add the keys that are new in the code.
const newEn = [...extracted.keys()].filter((k) => !enCat.keys.has(k)).sort(collator.compare);
for (const k of newEn) insertEntry(enCat, k, extracted.get(k).en);
const newDa = [...extracted.keys()].filter((k) => extracted.get(k).da && !daCat.keys.has(k)).sort(collator.compare);
for (const k of newDa) insertEntry(daCat, k, extracted.get(k).da);

// 2. UI: keys nothing seems to use. Listed always; deleted only with --prune, from every UI language.
const unusedUi = enCat.entries.map((e) => e.key).filter((k) => !isUsed(k));
const otherCats = [];
if (PRUNE && unusedUi.length) {
  const drop = new Set(unusedUi);
  removeEntries(enCat, drop);
  removeEntries(daCat, drop);
  for (const name of fs.readdirSync(UI_DIR).sort()) {
    if (!name.endsWith('.json') || name === 'en.json' || name === 'da.json') continue;
    const cat = readFlatCatalog(path.join(UI_DIR, name));
    if (removeEntries(cat, drop)) otherCats.push(cat);
  }
}

// 3. Help: mirror the code, keeping entries the code no longer has (until --prune).
const existingHelp = JSON.parse(fs.readFileSync(HELP_EN_PATH, 'utf8').replace(/^\uFEFF/, ''));
const sourceHelp = extractHelpBundle();
const helpNew = [];
const helpUnused = [];
const helpUpdated = [];
const mergedHelp = {};
for (const section of [...new Set([...Object.keys(sourceHelp), ...Object.keys(existingHelp)])]) {
  const src = sourceHelp[section] ?? {};
  const old = existingHelp[section] ?? {};
  const out = {};
  // Source order first; an entry only the file has stays right after the entry it followed.
  const order = Object.keys(src);
  let prev = -1;
  for (const k of Object.keys(old)) {
    const at = order.indexOf(k);
    if (at >= 0) { prev = at; continue; }
    helpUnused.push(`${section}.${k}`);
    if (PRUNE) continue;
    order.splice(prev + 1, 0, k);
    prev += 1;
  }
  for (const k of order) {
    if (!Object.prototype.hasOwnProperty.call(old, k)) helpNew.push(`${section}.${k}`);
    else if (Object.prototype.hasOwnProperty.call(src, k) && JSON.stringify(src[k]) !== JSON.stringify(old[k])) helpUpdated.push(`${section}.${k}`);
    out[k] = Object.prototype.hasOwnProperty.call(src, k) ? src[k] : old[k];
  }
  mergedHelp[section] = out;
}
const helpText = fs.readFileSync(HELP_EN_PATH, 'utf8');
const helpEol = helpText.includes('\r\n') ? '\r\n' : '\n';
const helpChanged = JSON.stringify(mergedHelp) !== JSON.stringify(existingHelp);
const helpOut = helpChanged ? JSON.stringify(mergedHelp, null, 2).replace(/\n/g, helpEol) + helpEol : helpText;

// 4. Write (or, with --check, only compare).
const writes = [
  ...[enCat, daCat, ...otherCats].map((cat) => ({ filePath: cat.filePath, before: cat.text, after: renderFlatCatalog(cat) })),
  { filePath: HELP_EN_PATH, before: helpText, after: helpOut },
].filter((w) => w.before !== w.after);
if (!CHECK) for (const w of writes) fs.writeFileSync(w.filePath, w.after, 'utf8');

// 5. Report.
const verb = CHECK ? 'would add' : 'added';
const show = (k) => JSON.stringify(k.length > 110 ? `${k.slice(0, 107)}...` : k);
console.log(`${CHECK ? 'Check only, nothing written. ' : ''}UI en.json: ${enCat.entries.length} keys, ${newEn.length} new from the code ${verb}`);
for (const k of newEn) console.log(`  + ${show(k)}  (${rel(extracted.get(k).file)})`);
console.log(`UI da.json: ${newDa.length} inline Danish ${verb}`);
for (const k of newDa) console.log(`  + ${show(k)}`);
console.log(`F1 Help en.json: ${helpNew.length} new from the code ${verb}, ${helpUpdated.length} changed in the code ${CHECK ? 'would be updated' : 'updated'}`);
for (const k of helpNew) console.log(`  + ${k}`);
for (const k of helpUpdated) console.log(`  ~ ${k}`);
if (unusedUi.length || helpUnused.length) {
  console.log(
    PRUNE
      ? `${CHECK ? 'Would delete' : 'Deleted'} with --prune: ${unusedUi.length} UI keys (every UI language) and ${helpUnused.length} Help entries (en.json only):`
      : `Looks unused, kept (${unusedUi.length} UI keys, ${helpUnused.length} Help entries). Delete with --prune after checking:`,
  );
  for (const k of unusedUi) console.log(`  ? ${show(k)}`);
  for (const k of helpUnused) console.log(`  ? help ${k}`);
}
if (newEn.length || helpNew.length) {
  console.log('Next: add the new keys to the other languages; npm run check-i18n lists what is still missing.');
}
if (writes.length) {
  console.log(`${CHECK ? 'Would change' : 'Changed'}: ${writes.map((w) => rel(w.filePath)).join(', ')}`);
} else {
  console.log('No changes: the catalogs already match the code.');
}
if (CHECK && writes.length) process.exitCode = 1;
