#!/usr/bin/env node
/**
 * Deterministic AST extractor for Desk2D i18n catalogs.
 *
 * Scans `src/` with the TypeScript compiler API and writes:
 *  - `src/locales/ui/en.json`   (all keyed UI strings + all extracted phrases & catalog entries)
 *  - `src/locales/help/en.json` (all F1 Help categories, quick topics, articles, scripting guides, shortcuts, videos)
 * Also harvests existing inline Danish pairs (`trBi`, bilingual helpers, `parametricText.ts`, `featureRegistry.ts`,
 * `AgentConnectDialog.tsx`, `agentConnect.ts`) into `src/locales/ui/da.json` without overwriting manual overrides.
 */

import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const REPO_ROOT = process.cwd();
const SRC_DIR = path.join(REPO_ROOT, 'src');
const UI_EN_PATH = path.join(SRC_DIR, 'locales', 'ui', 'en.json');
const UI_DA_PATH = path.join(SRC_DIR, 'locales', 'ui', 'da.json');
const HELP_EN_PATH = path.join(SRC_DIR, 'locales', 'help', 'en.json');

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
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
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

const existingEn = JSON.parse(fs.readFileSync(UI_EN_PATH, 'utf8'));
const daDict = JSON.parse(fs.readFileSync(UI_DA_PATH, 'utf8'));

// Preserve all original keyed entries (`foo.bar` style) from en.json
const enDict = {};
for (const [k, v] of Object.entries(existingEn)) {
  if (/^[a-z][a-zA-Z0-9]*\.[a-zA-Z0-9.]+$/.test(k)) {
    enDict[k] = v;
  }
}

function addUi(key, enVal, daVal) {
  if (!key || !enVal) return;
  if (!Object.prototype.hasOwnProperty.call(enDict, key)) {
    enDict[key] = enVal;
  }
  if (daVal && !Object.prototype.hasOwnProperty.call(daDict, key)) {
    daDict[key] = daVal;
  }
}

function addPhrase(enText, ctx, daText) {
  if (!enText || !enText.trim()) return;
  const key = ctx ? `${ctx}::${enText}` : enText;
  addUi(key, enText, daText);
}

const files = collectFiles(SRC_DIR);

for (const filePath of files) {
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

// Sort keys deterministically
const sortedEn = Object.fromEntries(Object.entries(enDict).sort(([a], [b]) => a.localeCompare(b)));
const sortedDa = Object.fromEntries(Object.entries(daDict).sort(([a], [b]) => a.localeCompare(b)));
const helpEn = extractHelpBundle();

fs.writeFileSync(UI_EN_PATH, JSON.stringify(sortedEn, null, 2) + '\n', 'utf8');
fs.writeFileSync(UI_DA_PATH, JSON.stringify(sortedDa, null, 2) + '\n', 'utf8');
fs.writeFileSync(HELP_EN_PATH, JSON.stringify(helpEn, null, 2) + '\n', 'utf8');

const daMissing = Object.keys(sortedEn).filter((k) => !Object.prototype.hasOwnProperty.call(sortedDa, k));
console.log(`Extracted UI master (en.json): ${Object.keys(sortedEn).length} keys`);
console.log(`Preserved Danish (da.json):    ${Object.keys(sortedDa).length} keys (${daMissing.length} still need Danish translation)`);
console.log(
  `Extracted F1 Help (help/en.json): ${Object.keys(helpEn.articles).length} articles, ` +
  `${Object.keys(helpEn.shortcuts).length} shortcuts, ${Object.keys(helpEn.videos).length} videos, ` +
  `${Object.keys(helpEn.categoryLabels).length} categories, ${Object.keys(helpEn.quickTopics).length} quick topics`,
);
