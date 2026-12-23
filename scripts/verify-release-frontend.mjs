// Inspect production JS without executing the bundle or shipping a test hook.
// Follow the entry point, so a stale, unreferenced chunk cannot satisfy a check.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { readRegistry, checkProfile } from './release-catalog.mjs';

function walk(file, visit) {
  function descend(node) {
    visit(node);
    ts.forEachChild(node, descend);
  }
  descend(file);
}

function ribbonIds(registry) {
  const ids = new Set(registry.powerEdit.map(tool => tool.cmd));
  const root = fileURLToPath(new URL('../src/components/', import.meta.url));
  for (const file of fs.readdirSync(root, { recursive: true })) {
    if (!file.endsWith('.tsx') || /\.(test|spec)\.tsx$/.test(file)) continue;
    const source = fs.readFileSync(path.join(root, file), 'utf8');
    if (!source.includes('cmd')) continue;
    walk(ts.createSourceFile(file, source, ts.ScriptTarget.Latest), node => {
      if (!ts.isJsxAttribute(node) || node.name.text !== 'cmd') return;
      const value = node.initializer;
      const literal = value && ts.isJsxExpression(value) ? value.expression : value;
      if (literal && ts.isStringLiteralLike(literal)) ids.add(literal.text);
    });
  }
  assert(ids.size > registry.powerEdit.length, 'No static Ribbon controls found');
  return ids;
}

export function inspectBundle(dir) {
  const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
  const pending = new Set([...html.matchAll(/<script\b[^>]*\bsrc=["']([^"']+\.js)["']/gi)].map(m => path.resolve(dir, m[1])));
  assert(pending.size, 'No application entry point in ' + dir);
  const commands = new Map(), groups = new Map(), ribbon = new Set();
  const literal = n => n && ts.isStringLiteralLike(n) ? n.text : undefined;
  function strings(node) {
    assert(node && ts.isArrayLiteralExpression(node), 'Expected a static registry array');
    return node.elements.flatMap(e => {
      if (ts.isSpreadElement(e)) return strings(e.expression);
      assert(literal(e) !== undefined, 'Nonliteral registry item');
      return e.text;
    });
  }
  function record(map, key, value) {
    assert(!map.has(key), 'Duplicate registry entry ' + key);
    map.set(key, value);
  }
  for (const file of pending) {
    assert(file.startsWith(path.resolve(dir) + path.sep), 'Unexpected chunk outside build directory');
    const ast = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest);
    assert.equal(ast.parseDiagnostics.length, 0, 'Invalid JS in ' + file);
    walk(ast, node => {
      const specifier = ts.isImportDeclaration(node) || ts.isExportDeclaration(node) ? node.moduleSpecifier
        : ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword ? node.arguments[0] : null;
      const ref = literal(specifier);
      if (ref?.startsWith('.') && ref.endsWith('.js')) pending.add(path.resolve(path.dirname(file), ref));
      if (!ts.isObjectLiteralExpression(node)) return;
      const obj = Object.create(null);
      for (const prop of node.properties) if (ts.isPropertyAssignment(prop)) obj[prop.name.text] = prop.initializer;
      if (literal(obj.cmd)) ribbon.add(obj.cmd.text);
      if (literal(obj.name) && obj.aliases && obj.category && obj.label) {
        record(commands, obj.name.text, { aliases: strings(obj.aliases), category: literal(obj.category), label: literal(obj.label) });
      }
      if (literal(obj.id) && obj.primaryCommands && obj.commands) {
        record(groups, obj.id.text, { tier: literal(obj.tier), commands: strings(obj.commands),
          primaryCommands: strings(obj.primaryCommands), ribbonTabs: strings(obj.ribbonTabs) });
      }
    });
  }
  return { commands, groups, ribbon };
}

export function compareRegistry(actual, expected, buttons) {
  function compare(map, entries, key, fields) {
    for (const row of entries) {
      const name = row[key];
      assert(map.has(name), 'Missing ' + name);
      for (const field of fields) assert.deepEqual(map.get(name)[field], row[field], name + ': changed ' + field);
    }
    const names = new Set(entries.map(row => row[key]));
    for (const name of map.keys()) assert(names.has(name), 'Unexpected ' + name);
  }
  compare(actual.commands, expected.commands, 'name', ['aliases', 'category', 'label']);
  compare(actual.groups, expected.groups, 'id', ['tier', 'commands', 'primaryCommands', 'ribbonTabs']);
  for (const id of buttons) assert(actual.ribbon.has(id), 'Missing Ribbon control ' + id);
}

export async function verifyFrontend(profile, dir) {
  assert(['clean', 'agent', 'ai'].includes(profile), 'Choose clean, agent or ai');
  const expected = await readRegistry(profile === 'ai', profile !== 'clean');
  const all = profile === 'ai' ? expected : await readRegistry(true, true);
  const names = checkProfile(profile, expected, all);
  const buttons = ribbonIds(expected);
  if (profile === 'clean') {
    // Include lazy translations as well as modules reachable by static imports.
    const assets = path.join(dir, 'assets');
    for (const file of fs.readdirSync(assets).filter(name => name.endsWith('.js'))) {
      const content = fs.readFileSync(path.join(assets, file), 'utf8');
      assert(!/AI & Voice Drafting Assistant|AICHAT|AICONNECT|AISCRIPT|Connect AI Agent|Write a script with AI|mcp_next_request|sync-from-ui/.test(content), 'Unexpected AI panel text in ' + file);
    }
  }
  const actual = inspectBundle(dir);
  // A dialog-only button need not have a CLI entry. Exclude only gated commands.
  for (const { name } of all.commands) if (!names.has(name)) {
    buttons.delete(name);
    assert(!actual.ribbon.has(name), 'Unexpected Ribbon control ' + name);
  }
  compareRegistry(actual, expected, buttons);
  console.log('[release]', profile, dir, names.size, 'commands,', expected.groups.length, 'groups,', buttons.size, 'Ribbon controls verified');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await verifyFrontend(process.argv[2], process.argv[3] || 'dist');
}
