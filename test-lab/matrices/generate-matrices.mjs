#!/usr/bin/env node
/**
 * Auto-generates & validates `test-lab/matrices/command-matrix.json` and `mcp-matrix.json`
 * directly against `src/libs/core/commands.ts` and `src/libs/agent/toolExecutor.ts`.
 *
 * META-TEST INVARIANT:
 * If a new CAD command or MCP tool is added to Desk2D without being mapped in the Test Lab matrix,
 * `validateMatricesAgainstSource()` FAILS immediately so coverage can never silently drift!
 */
import { readRegistry, uniqueNames } from '../../scripts/release-catalog.mjs';
import ts from 'typescript';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SUITE07_UI_VERIFIED_COMMANDS } from '../e2e/07-ui-ux-experience-e2e.mjs';
import { SUITE08_VERIFIED_COMMANDS } from '../e2e/08-cad-workflows-e2e.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LAB_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(LAB_ROOT, '..');

const PAPER_SPACE_SUPPORTED = new Set([
  'ZOOM', 'PAN', 'REGEN', 'PLOT', 'PUBLISH', 'PAGESETUP', 'MVIEW', 'LAYOUT', 'SAVE', 'SAVEAS',
  'SAVEALL', 'EXPORTALLPDF', 'BATCHEXPORT', 'RENAMEDWG', 'DUPLICATETAB', 'CLOSE', 'CLOSEOTHERS', 'CLOSEALL',
  'OPEN', 'NEW', 'DXFOUT', 'DWGOUT', 'SVGOUT', 'PNGOUT', 'ETRANSMIT', 'HELP', 'FEEDBACK', 'OPTIONS', 'UNITS',
  'LAYER', 'UNDO', 'REDO', 'AUDIT', 'PURGE', 'AICHAT', 'AICONNECT',
]);

const DIALOG_COMMANDS = new Set([
  'LAYER', 'OPTIONS', 'HELP', 'FEEDBACK', 'PLOT', 'PUBLISH', 'DWGCOMPARE', 'COUNT', 'DATAEXTRACTION',
  'SAVEAS', 'EXPORTALLPDF', 'BATCHEXPORT', 'RENAMEDWG',
  'PARAMETERS', 'XREF', 'BLOCK', 'INSERT', 'STYLE', 'DIMSTYLE', 'PAGESETUP', 'MVIEW',
  'LAYOUT', 'UNITS', 'APPLOAD', 'SCRIPT', 'FIND', 'ALIASEDIT', 'TABLE', 'AICHAT', 'AICONNECT', 'DEFAULTAPPS',
  'PDFIMPORT', 'IMAGEATTACH', 'ETRANSMIT', 'DATALINK', 'TRACE', 'BEDIT', 'WBLOCK',
  'TOOLPALETTES', 'GEOMCONSTRAINT', 'DIMCONSTRAINT', 'NEST', 'UNFOLD', 'GCODEOUT', 'JSRUN', 'TOLERANCE',
  'MTEXT', 'VIEW', 'CAL', 'QSELECT', 'ARRAY',
]);

// Evidence-backed sets imported directly from Suite 07 (L2) and Suite 08 (L3) — zero hand-drifted allowlists!
const L2_UI_VERIFIED_COMMANDS = new Set(SUITE07_UI_VERIFIED_COMMANDS);
const L3_WORKFLOW_VERIFIED_COMMANDS = new Set(SUITE08_VERIFIED_COMMANDS);

const RIM_PICK_COMMANDS = new Set(['TRIM', 'EXTEND', 'OFFSET', 'DIMRADIUS', 'DIMDIAMETER', 'CENTERMARK']);

const INTERACTIVE_CANVAS_COMMANDS = new Set([
  'LINE', 'PLINE', 'CIRCLE', 'ARC', 'RECTANG', 'POLYGON', 'ELLIPSE', 'SPLINE', 'MOVE', 'COPY',
  'ROTATE', 'SCALE', 'MIRROR', 'OFFSET', 'TRIM', 'EXTEND', 'FILLET', 'CHAMFER', 'STRETCH',
  'ERASE', 'DIMLINEAR', 'DIMALIGNED', 'DIMRADIUS', 'HATCH', 'TEXT', 'MTEXT',
]);

const [clean, full] = await Promise.all([readRegistry(false, false), readRegistry(true, true, true)]);
const cleanNames = uniqueNames(clean.commands, 'clean commands');
const fullNames = uniqueNames(full.commands, 'full commands');
for (const name of cleanNames) if (!fullNames.has(name)) throw new Error('Missing in full catalog: ' + name);

export function parseCatalogFromSource() {
  const entries = [];
  for (const { name, aliases, label, category } of full.commands) {
    const v1Active = cleanNames.has(name);
    const v2Active = true;
    const isDialog = DIALOG_COMMANDS.has(name);
    const isRim = RIM_PICK_COMMANDS.has(name);
    const isInteractive = INTERACTIVE_CANVAS_COMMANDS.has(name);

    const inputPaths = ['cli_coords'];
    if (isInteractive) inputPaths.push('raw_pick', 'osnap_pick');
    if (isRim) inputPaths.push('rim_pick');

    // Strictly hierarchical evidence-backed maturity:
    // L0: Excluded from the clean build
    // L1: CLI resolution verified in Suite 02 (2.7 full catalog sweep)
    // L2: UI/ARIA/WCAG/viewport verified in Suite 07 (`SUITE07_UI_VERIFIED_COMMANDS`)
    // L3: End-to-end real-user workflow verified in Suite 08 (`SUITE08_VERIFIED_COMMANDS`) AND satisfies L1+L2!
    const l1Engine = v1Active;
    const l2UiChrome = l1Engine && L2_UI_VERIFIED_COMMANDS.has(name);
    const l3Workflow = l2UiChrome && L3_WORKFLOW_VERIFIED_COMMANDS.has(name);
    const maturityLevel = !l1Engine ? 'L0' : l3Workflow ? 'L3' : l2UiChrome ? 'L2' : 'L1';

    entries.push({
      canonicalName: name,
      aliases,
      label,
      category,
      v1Active,
      v2Active,
      entryPoints: isDialog ? ['cli', 'dialog'] : isInteractive ? ['cli', 'ribbon', 'canvas'] : ['cli'],
      spacePolicy: {
        model: 'supported',
        paper: PAPER_SPACE_SUPPORTED.has(name) ? (name === 'ZOOM' ? 'supported_pick' : 'dialog_or_action') : 'pan_no_op',
      },
      inputPaths,
      oracleFamily: category,
      maturity: {
        level: maturityLevel,
        l1Engine,
        l2UiChrome,
        l3Workflow,
      },
    });
  }
  return entries;
}

export function parseMcpToolsFromSource() {
  const src = fs.readFileSync(path.join(REPO_ROOT, 'src', 'libs', 'agent', 'toolExecutor.ts'), 'utf8');
  // Match actual cases, not examples in comments or a particular quote/spacing style.
  const cases = new Set();
  function visit(node) {
    if (ts.isCaseClause(node) && ts.isStringLiteral(node.expression) && node.expression.text.startsWith('cad_')) {
      cases.add(node.expression.text);
    }
    ts.forEachChild(node, visit);
  }
  visit(ts.createSourceFile('toolExecutor.ts', src, ts.ScriptTarget.Latest));
  cases.add('cad_attach_window'); // Native window pairing, outside the JS switch.
  const desktopOnly = uniqueNames(full.desktop, 'desktop tools');
  const declared = uniqueNames(full.tools, 'MCP tools');
  for (const name of declared) if (!cases.has(name)) throw new Error('Missing executor for ' + name);
  for (const name of cases) if (!declared.has(name)) throw new Error('Undeclared executor: ' + name);
  return [...cases].map((name) => ({
    name,
    transports: desktopOnly.has(name) ? ['desktop'] : ['stdio', 'http'],
    testedInLiveBridge: ['cad_add_entities', 'cad_modify_entities', 'cad_get_ui_context', 'cad_undo_redo', 'cad_inspect_summary'].includes(name),
    requiresWorkspaceForDisk: ['cad_open', 'cad_save_or_export', 'cad_render_preview'].includes(name),
  }));
}

function buildMatrices() {
  const commands = parseCatalogFromSource();
  const mcpTools = parseMcpToolsFromSource();
  const byFamily = {};
  const byMaturity = { L0: 0, L1: 0, L2: 0, L3: 0 };
  for (const c of commands) {
    byFamily[c.category] = (byFamily[c.category] || 0) + 1;
    byMaturity[c.maturity.level] = (byMaturity[c.maturity.level] || 0) + 1;
  }
  // The standalone website uses only Node built-ins. Share the real clean edition
  // and its graduation rules without parsing TypeScript again in the site builder.
  const sourceHashes = {};
  for (const name of ['commands.ts', 'featureRegistry.ts']) {
    const source = fs.readFileSync(path.join(REPO_ROOT, 'src/libs/core', name), 'utf8');
    sourceHashes[name] = createHash('sha256').update(source.replaceAll('\r\n', '\n')).digest('hex');
  }
  const cleanGroups = clean.groups.map(group => ({
    id: group.id,
    graduated: clean.isFeatureGraduated(group),
    previewCommands: clean.isFeatureGraduated(group) ? [] : group.commands.filter(cmd => cleanNames.has(cmd)),
  }));
  const cmdMatrix = {
    sourceHashes,
    cleanGroups,
    generatedAt: new Date().toISOString(),
    totals: {
      declared: commands.length,
      v1Active: commands.filter((c) => c.v1Active).length,
      v2Active: commands.filter((c) => c.v2Active).length,
      families: Object.keys(byFamily).length,
      byFamily,
      byMaturity,
    },
    commands,
  };
  const mcpMatrix = {
    generatedAt: new Date().toISOString(),
    totalTools: mcpTools.length,
    protocolMethods: [
      'initialize', 'ping', 'tools/list', 'tools/call',
      'resources/list', 'resources/read', 'prompts/list', 'prompts/get',
    ],
    tools: mcpTools,
  };
  return { cmdMatrix, mcpMatrix };
}

// Repeated preparation of an unchanged release must not dirty its source tree.
function matches(snapshot, current) {
  return isDeepStrictEqual({ ...snapshot, generatedAt: current.generatedAt }, current);
}

export function generateAndWriteMatrices() {
  const result = buildMatrices();
  for (const [file, matrix] of [['command-matrix.json', result.cmdMatrix], ['mcp-matrix.json', result.mcpMatrix]]) {
    const dest = path.join(__dirname, file);
    if (!fs.existsSync(dest) || !matches(JSON.parse(fs.readFileSync(dest, 'utf8')), matrix)) {
      fs.writeFileSync(dest, JSON.stringify(matrix, null, 2) + '\n', 'utf8');
    }
  }
  return result;
}

export function validateMatricesAgainstSource() {
  const fresh = buildMatrices();
  const liveCmds = fresh.cmdMatrix.commands;
  const liveTools = fresh.mcpMatrix.tools;
  const cmdMatrix = JSON.parse(fs.readFileSync(path.join(__dirname, 'command-matrix.json'), 'utf8'));
  const mcpMatrix = JSON.parse(fs.readFileSync(path.join(__dirname, 'mcp-matrix.json'), 'utf8'));

  const mappedCmds = new Set(cmdMatrix.commands.map((c) => c.canonicalName));
  const missingCmds = liveCmds.filter((c) => !mappedCmds.has(c.canonicalName)).map((c) => c.canonicalName);

  const mappedTools = new Map(mcpMatrix.tools.map((t) => [t.name, t.transports]));
  const missingTools = liveTools.filter((t) => mappedTools.get(t.name)?.join(',') !== t.transports.join(',')).map((t) => t.name);

  // Enforce strict L0/L1 -> L2 -> L3 hierarchy & exact sync across ALL 4 maturity fields with Suite 07/08 evidence sets!
  const maturityErrors = [];
  if (!matches(cmdMatrix, fresh.cmdMatrix)) maturityErrors.push('Stale command matrix, run npm run release:sync');
  if (!matches(mcpMatrix, fresh.mcpMatrix)) maturityErrors.push('Stale MCP matrix, run npm run release:sync');
  const liveByName = new Map(liveCmds.map((c) => [c.canonicalName, c]));
  for (const c of cmdMatrix.commands) {
    if (!c.maturity) {
      maturityErrors.push(`${c.canonicalName}: missing maturity metadata`);
      continue;
    }
    const live = liveByName.get(c.canonicalName);
    const expectedL1 = live ? live.v1Active : Boolean(c.v1Active);
    const expectedL2 = expectedL1 && L2_UI_VERIFIED_COMMANDS.has(c.canonicalName);
    const expectedL3 = expectedL2 && L3_WORKFLOW_VERIFIED_COMMANDS.has(c.canonicalName);
    const expectedLevel = !expectedL1 ? 'L0' : expectedL3 ? 'L3' : expectedL2 ? 'L2' : 'L1';

    if (c.maturity.l1Engine !== expectedL1) {
      maturityErrors.push(`${c.canonicalName}: stale l1Engine (matrix=${c.maturity.l1Engine}, expected=${expectedL1})`);
    }
    if (c.maturity.l2UiChrome !== expectedL2) {
      maturityErrors.push(`${c.canonicalName}: stale l2UiChrome (matrix=${c.maturity.l2UiChrome}, expected=${expectedL2})`);
    }
    if (c.maturity.l3Workflow !== expectedL3) {
      maturityErrors.push(`${c.canonicalName}: stale l3Workflow (matrix=${c.maturity.l3Workflow}, expected=${expectedL3})`);
    }
    if (c.maturity.level !== expectedLevel) {
      maturityErrors.push(`${c.canonicalName}: stale maturity level (matrix=${c.maturity.level}, expected=${expectedLevel})`);
    }
    if (c.maturity.l3Workflow && (!c.maturity.l2UiChrome || !c.maturity.l1Engine)) {
      maturityErrors.push(`${c.canonicalName}: L3 awarded without L1+L2`);
    }
  }
  for (const cmd of L3_WORKFLOW_VERIFIED_COMMANDS) {
    if (!L2_UI_VERIFIED_COMMANDS.has(cmd)) {
      maturityErrors.push(`${cmd}: declared in SUITE08_VERIFIED_COMMANDS without Suite 07 L2 coverage`);
    }
  }

  return {
    ok: missingCmds.length === 0 && missingTools.length === 0 && maturityErrors.length === 0,
    v1Count: liveCmds.filter((c) => c.v1Active).length,
    v2Count: liveCmds.filter((c) => c.v2Active).length,
    mcpToolCount: liveTools.length,
    missingCmds,
    missingTools,
    maturityErrors,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--check')) {
    const status = validateMatricesAgainstSource();
    if (!status.ok) throw new Error(JSON.stringify(status));
    console.log('[matrices] Verified', status.v2Count, 'commands and', status.mcpToolCount, 'tools');
    process.exit(0);
  }
  const { cmdMatrix, mcpMatrix } = generateAndWriteMatrices();
  console.log(
    `[matrices] Generated command-matrix.json (${cmdMatrix.totals.v1Active} v1 / ${cmdMatrix.totals.v2Active} v2 across ${cmdMatrix.totals.families} families) and mcp-matrix.json (${mcpMatrix.totalTools} tools).`,
  );
}
