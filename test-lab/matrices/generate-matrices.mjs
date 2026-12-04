#!/usr/bin/env node
/**
 * Auto-generates & validates `test-lab/matrices/command-matrix.json` and `mcp-matrix.json`
 * directly against `src/libs/core/commands.ts` and `src/libs/agent/toolExecutor.ts`.
 *
 * META-TEST INVARIANT:
 * If a new CAD command or MCP tool is added to Desk2D without being mapped in the Test Lab matrix,
 * `validateMatrices()` FAILS immediately so coverage can never silently drift!
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LAB_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(LAB_ROOT, '..');

const PAPER_SPACE_SUPPORTED = new Set([
  'ZOOM', 'PAN', 'REGEN', 'PLOT', 'PUBLISH', 'PAGESETUP', 'MVIEW', 'LAYOUT', 'SAVE', 'SAVEAS',
  'OPEN', 'NEW', 'DXFOUT', 'DWGOUT', 'SVGOUT', 'PNGOUT', 'ETRANSMIT', 'HELP', 'FEEDBACK', 'OPTIONS', 'UNITS',
  'LAYER', 'UNDO', 'REDO', 'AUDIT', 'PURGE', 'AICHAT',
]);

const DIALOG_COMMANDS = new Set([
  'LAYER', 'OPTIONS', 'HELP', 'FEEDBACK', 'PLOT', 'PUBLISH', 'DWGCOMPARE', 'COUNT', 'DATAEXTRACTION',
  'PARAMETERS', 'XREF', 'BLOCK', 'INSERT', 'STYLE', 'DIMSTYLE', 'PAGESETUP', 'MVIEW',
  'LAYOUT', 'UNITS', 'APPLOAD', 'SCRIPT', 'FIND', 'ALIASES', 'TABLE', 'AICHAT', 'DEFAULTAPPS',
  'PDFIMPORT', 'IMAGEATTACH', 'ETRANSMIT', 'DATALINK', 'TRACE', 'BEDIT', 'WBLOCK',
]);

const RIM_PICK_COMMANDS = new Set(['TRIM', 'EXTEND', 'OFFSET', 'DIMRADIUS', 'DIMDIAMETER', 'CENTERMARK']);

const INTERACTIVE_CANVAS_COMMANDS = new Set([
  'LINE', 'PLINE', 'CIRCLE', 'ARC', 'RECTANG', 'POLYGON', 'ELLIPSE', 'SPLINE', 'MOVE', 'COPY',
  'ROTATE', 'SCALE', 'MIRROR', 'OFFSET', 'TRIM', 'EXTEND', 'FILLET', 'CHAMFER', 'STRETCH',
  'ERASE', 'DIMLINEAR', 'DIMALIGNED', 'DIMRADIUS', 'HATCH', 'TEXT', 'MTEXT',
]);

export function parseCatalogFromSource() {
  const src = fs.readFileSync(path.join(REPO_ROOT, 'src', 'libs', 'core', 'commands.ts'), 'utf8');
  const entries = [];
  const re = /\{\s*name:\s*'([A-Z0-9_-]+)'\s*,\s*aliases:\s*\[([^\]]*)\]\s*,\s*label:\s*'([^']*)'\s*,\s*category:\s*'([^']+)'/g;
  let m;
  while ((m = re.exec(src)) !== null) {
    const name = m[1];
    const aliases = [...m[2].matchAll(/'([^']+)'/g)].map((a) => a[1]);
    const label = m[3];
    const category = m[4];
    const v1Active = name !== 'AICHAT';
    const v2Active = true;
    const isDialog = DIALOG_COMMANDS.has(name);
    const isRim = RIM_PICK_COMMANDS.has(name);
    const isInteractive = INTERACTIVE_CANVAS_COMMANDS.has(name);

    const inputPaths = ['cli_coords'];
    if (isInteractive) inputPaths.push('raw_pick', 'osnap_pick');
    if (isRim) inputPaths.push('rim_pick');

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
    });
  }
  return entries;
}

export function parseMcpToolsFromSource() {
  const src = fs.readFileSync(path.join(REPO_ROOT, 'src', 'libs', 'agent', 'toolExecutor.ts'), 'utf8');
  const names = [...new Set([...src.matchAll(/case\s+'(cad_[a-z0-9_]+)':/g)].map((m) => m[1]))];
  return names.map((name) => ({
    name,
    transports: ['stdio', 'http'],
    testedInLiveBridge: ['cad_add_entities', 'cad_modify_entities', 'cad_get_ui_context', 'cad_undo_redo', 'cad_inspect_summary'].includes(name),
    requiresWorkspaceForDisk: ['cad_open', 'cad_save_or_export', 'cad_render_preview'].includes(name),
  }));
}

export function generateAndWriteMatrices() {
  const commands = parseCatalogFromSource();
  const mcpTools = parseMcpToolsFromSource();
  const byFamily = {};
  for (const c of commands) {
    byFamily[c.category] = (byFamily[c.category] || 0) + 1;
  }
  const cmdMatrix = {
    generatedAt: new Date().toISOString(),
    totals: {
      declared: commands.length,
      v1Active: commands.filter((c) => c.v1Active).length,
      v2Active: commands.filter((c) => c.v2Active).length,
      families: Object.keys(byFamily).length,
      byFamily,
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
  fs.writeFileSync(path.join(__dirname, 'command-matrix.json'), JSON.stringify(cmdMatrix, null, 2) + '\n', 'utf8');
  fs.writeFileSync(path.join(__dirname, 'mcp-matrix.json'), JSON.stringify(mcpMatrix, null, 2) + '\n', 'utf8');
  return { cmdMatrix, mcpMatrix };
}

export function validateMatricesAgainstSource() {
  const liveCmds = parseCatalogFromSource();
  const liveTools = parseMcpToolsFromSource();
  const cmdMatrix = JSON.parse(fs.readFileSync(path.join(__dirname, 'command-matrix.json'), 'utf8'));
  const mcpMatrix = JSON.parse(fs.readFileSync(path.join(__dirname, 'mcp-matrix.json'), 'utf8'));

  const mappedCmds = new Set(cmdMatrix.commands.map((c) => c.canonicalName));
  const missingCmds = liveCmds.filter((c) => !mappedCmds.has(c.canonicalName)).map((c) => c.canonicalName);

  const mappedTools = new Set(mcpMatrix.tools.map((t) => t.name));
  const missingTools = liveTools.filter((t) => !mappedTools.has(t.name)).map((t) => t.name);

  return {
    ok: missingCmds.length === 0 && missingTools.length === 0,
    v1Count: liveCmds.filter((c) => c.v1Active).length,
    v2Count: liveCmds.filter((c) => c.v2Active).length,
    mcpToolCount: liveTools.length,
    missingCmds,
    missingTools,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { cmdMatrix, mcpMatrix } = generateAndWriteMatrices();
  console.log(
    `[matrices] Generated command-matrix.json (${cmdMatrix.totals.v1Active} v1 / ${cmdMatrix.totals.v2Active} v2 across ${cmdMatrix.totals.families} families) and mcp-matrix.json (${mcpMatrix.totalTools} tools).`,
  );
}
