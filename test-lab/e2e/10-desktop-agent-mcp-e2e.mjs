/**
 * Suite 10 — Desktop AI agent (local MCP) end-to-end, against a real Desk2D desktop executable.
 *
 * Plays the part of an AI app (T3 Code, Claude Code, Antigravity, Cursor, …): starts
 * `desk2d --mcp` over stdio and does the jobs "Connect AI Agent" promises — draw a part, make a
 * folder laser-ready, dimension a folder — once with the window visible and once silently.
 *
 * Needs a desktop build with AI-agent support:
 *
 *   VITE_ENABLE_MCP=true npx @tauri-apps/cli@2.13.0 build --no-bundle
 *   node test-lab/e2e/10-desktop-agent-mcp-e2e.mjs --exe src-tauri/target/release/desk2d.exe
 *
 * (or set DESK2D_EXE). All files are written to a fresh temporary folder that is removed afterwards.
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function argValue(name) {
  const idx = process.argv.indexOf(name);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

const exeArg = argValue('--exe') ?? process.env.DESK2D_EXE;
const keepFiles = process.argv.includes('--keep');
const onlyMode = argValue('--mode'); // "visible" | "silent"

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

/** Minimal MCP stdio client (newline-delimited JSON-RPC), as every AI app implements it. */
class McpStdioClient {
  constructor(exe, args, env) {
    this.child = spawn(exe, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: false, env });
    this.pending = new Map();
    this.nextId = 1;
    this.buffer = '';
    this.stderr = '';
    this.exited = new Promise((resolve) => this.child.once('exit', (code) => resolve(code)));
    this.child.stdout.setEncoding('utf8');
    this.child.stdout.on('data', (chunk) => {
      this.buffer += chunk;
      let nl;
      while ((nl = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, nl).trim();
        this.buffer = this.buffer.slice(nl + 1);
        if (!line) continue;
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          throw new Error(`Desk2D wrote a non-JSON line to stdout: ${line.slice(0, 200)}`);
        }
        const waiter = this.pending.get(msg.id);
        if (waiter) {
          this.pending.delete(msg.id);
          waiter(msg);
        }
      }
    });
    this.child.stderr.setEncoding('utf8');
    this.child.stderr.on('data', (chunk) => {
      this.stderr += chunk;
    });
  }

  request(method, params, timeoutMs = 120_000) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`No answer to ${method} within ${timeoutMs} ms. stderr: ${this.stderr.slice(-400)}`));
      }, timeoutMs);
      this.pending.set(id, (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, ...(params !== undefined ? { params } : {}) })}\n`);
    });
  }

  notify(method, params) {
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, ...(params !== undefined ? { params } : {}) })}\n`);
  }

  /** Call a tool and return its parsed text payload ({ ok, summary, data, … }) plus the raw content. */
  async tool(name, args = {}, timeoutMs) {
    const resp = await this.request('tools/call', { name, arguments: args }, timeoutMs);
    assert(!resp.error, `${name}: JSON-RPC error ${JSON.stringify(resp.error)}`);
    const text = resp.result.content.find((c) => c.type === 'text')?.text ?? '{}';
    return { ...JSON.parse(text), isError: resp.result.isError === true, content: resp.result.content };
  }

  /** Stop the front AND the Desk2D window it started (a visible window otherwise stays open by design). */
  killTree() {
    if (process.platform === 'win32' && this.child.pid) {
      spawnSync('taskkill', ['/PID', String(this.child.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      this.child.kill();
    }
  }

  async close(timeoutMs = 20_000) {
    this.child.stdin.end();
    const code = await Promise.race([this.exited, new Promise((resolve) => setTimeout(() => resolve('timeout'), timeoutMs))]);
    if (code === 'timeout') this.killTree();
    return code;
  }
}

/**
 * The app's autosave index as last written to the profile's localStorage (LevelDB write-ahead log), or
 * null when it was never written. Read as raw text: good enough to see whether any slot is listed.
 */
function readAutosaveIndex(profileDir) {
  const dir = path.join(profileDir, 'EBWebView', 'Default', 'Local Storage', 'leveldb');
  if (!fs.existsSync(dir)) return null;
  const files = fs
    .readdirSync(dir)
    .filter((f) => /\.(log|ldb)$/.test(f))
    .sort((a, b) => fs.statSync(path.join(dir, a)).mtimeMs - fs.statSync(path.join(dir, b)).mtimeMs);
  let last = null;
  for (const file of files) {
    const raw = fs.readFileSync(path.join(dir, file)).toString('latin1').replace(/\0/g, '');
    const re = /free2dcad_autosave_index_v3[^\[]{0,8}(\[[^\]]*\])/g;
    let m;
    while ((m = re.exec(raw)) !== null) {
      try {
        last = JSON.parse(m[1]);
      } catch {
        // A record split by the log framing: keep the previous readable one.
      }
    }
  }
  return last;
}

const PLATE = [
  { type: 'rect', x: 0, y: 0, width: 200, height: 100, layer: 'PARTS' },
  { type: 'circle', center: { x: 20, y: 20 }, radius: 5, layer: 'PARTS' },
  { type: 'circle', center: { x: 180, y: 20 }, radius: 5, layer: 'PARTS' },
  { type: 'circle', center: { x: 20, y: 80 }, radius: 5, layer: 'PARTS' },
  { type: 'circle', center: { x: 180, y: 80 }, radius: 5, layer: 'PARTS' },
  { type: 'circle', center: { x: 100, y: 50 }, radius: 10, layer: 'PARTS' },
];
const CLUTTER = [
  { type: 'text', position: { x: 100, y: 120 }, text: 'PLATE A - 3 mm S235', height: 8, layer: 'TEXT' },
  { type: 'dimension', dimType: 'linear', p1: { x: 0, y: 0 }, p2: { x: 200, y: 0 }, textPos: { x: 100, y: -25 }, layer: 'DIMENSIONS' },
];

async function runMode(exe, mode, workDir) {
  const silent = mode === 'silent';
  const t0 = Date.now();
  const steps = [];
  const step = (name, detail) => {
    steps.push({ name, ms: Date.now() - t0, ...(detail ? { detail } : {}) });
    console.log(`  [${mode}] ✓ ${name}${detail ? ` — ${detail}` : ''}`);
  };
  const jobs = path.join(workDir, mode, 'jobs');
  fs.mkdirSync(jobs, { recursive: true });

  // An own, empty browser profile: the run never touches the settings or recovery copies of an installed Desk2D.
  const profileDir = path.join(workDir, mode, 'profile');
  const env = { ...process.env, WEBVIEW2_USER_DATA_FOLDER: profileDir, DESK2D_NO_TELEMETRY: '1' };
  const client = new McpStdioClient(exe, ['--mcp', ...(silent ? ['--silent'] : []), '--workspace', workDir], env);
  try {
    // 1. Handshake and tool list are answered by the small front — no window yet.
    const init = await client.request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'desk2d-test-lab', version: '1' },
    }, 15_000);
    assert(init.result?.serverInfo?.name === 'desk2d', `Unexpected initialize answer: ${JSON.stringify(init).slice(0, 300)}`);
    assert(/overwrite=true/.test(init.result.instructions ?? ''), 'This Desk2D build has no AI-agent support (build with VITE_ENABLE_MCP=true).');
    client.notify('notifications/initialized');
    const list = await client.request('tools/list', undefined, 15_000);
    const toolNames = list.result.tools.map((t) => t.name);
    for (const needed of ['cad_open', 'cad_save_or_export', 'cad_batch', 'cad_laser_cleanup', 'cad_auto_dimension', 'cad_list_files', 'cad_app_window']) {
      assert(toolNames.includes(needed), `tools/list misses ${needed}`);
    }
    step('handshake + tools/list without a window', `${toolNames.length} tools in ${Date.now() - t0} ms`);

    // 2. The first tool call starts the Desk2D window (hidden in silent mode).
    const win = await client.tool('cad_app_window', { action: 'status' }, 90_000);
    assert(win.ok && win.data.available === true, `cad_app_window status failed: ${JSON.stringify(win)}`);
    assert(win.data.visible === !silent, `Window visible=${win.data.visible}, expected ${!silent} in ${mode} mode`);
    const start = await client.tool('cad_inspect_summary');
    assert(start.ok && start.data.entityCount === 0, `An agent window must start on an empty drawing, got: ${start.summary}`);
    step('first tool call starts Desk2D on an empty drawing', `window ${win.data.visible ? 'visible' : 'hidden'}`);

    // 3. "Draw this part": the agent draws into a new drawing and looks at the result.
    const created = await client.tool('cad_new_drawing', { name: 'Plate', units: 'mm' });
    assert(created.ok, `cad_new_drawing: ${created.error}`);
    const drawn = await client.tool('cad_add_entities', { autoCreateLayers: true, entities: [...PLATE, ...CLUTTER] });
    assert(drawn.ok, `cad_add_entities: ${drawn.error}`);
    const ui = await client.tool('cad_get_ui_context');
    assert(ui.ok && ui.data.connected === true, `cad_get_ui_context: ${JSON.stringify(ui).slice(0, 300)}`);
    const preview = await client.tool('cad_render_preview', { width: 640, height: 400 });
    assert(preview.ok, `cad_render_preview: ${preview.error}`);
    const image = preview.content.find((c) => c.type === 'image');
    assert(image && image.data.length > 500, 'cad_render_preview returned no image');
    step('draws a part and gets a preview image', `${image.mimeType}, ${Math.round((image.data.length * 3) / 4 / 1024)} kB`);

    // 4. Save the workshop drawing three times: the "folder of files" a user points at.
    for (const name of ['plate-a', 'plate-b', 'plate-c']) {
      const saved = await client.tool('cad_save_or_export', { format: 'dxf', path: path.join(jobs, `${name}.dxf`) });
      assert(saved.ok, `cad_save_or_export ${name}: ${saved.error}`);
    }
    fs.writeFileSync(path.join(jobs, 'broken.dxf'), 'this is not a drawing');
    const originals = Object.fromEntries(['plate-a', 'plate-b', 'plate-c'].map((n) => [n, fs.readFileSync(path.join(jobs, `${n}.dxf`), 'utf8')]));
    const refused = await client.tool('cad_save_or_export', { format: 'dxf', path: path.join(jobs, 'plate-a.dxf') });
    assert(refused.isError && /already exists/.test(JSON.stringify(refused)), 'An existing file was replaced without overwrite=true');
    const outside = await client.tool('cad_save_or_export', { format: 'dxf', path: path.join(os.tmpdir(), 'desk2d-agent-outside-workspace.dxf') });
    assert(outside.isError, 'A file outside --workspace was written');
    step('saves drawings; existing files and paths outside the workspace are protected');

    // 5. "Make all files in this folder ready for laser cutting."
    const listed = await client.tool('cad_list_files', { dir: jobs });
    assert(listed.ok && listed.data.fileCount === 4, `cad_list_files: ${JSON.stringify(listed).slice(0, 300)}`);
    const laser = await client.tool('cad_batch', { dir: jobs, steps: [{ tool: 'cad_laser_cleanup' }], output: { suffix: '_laser' } }, 180_000);
    assert(laser.ok, `cad_batch laser: ${laser.error}`);
    assert(laser.data.succeeded === 3 && laser.data.failed === 1, `cad_batch laser result: ${JSON.stringify(laser.data).slice(0, 400)}`);
    const laserDir = path.join(jobs, 'desk2d-output');
    for (const name of ['plate-a', 'plate-b', 'plate-c']) {
      const out = fs.readFileSync(path.join(laserDir, `${name}_laser.dxf`), 'utf8');
      assert(/CUT/.test(out) && !/PLATE A/.test(out), `${name}_laser.dxf is not cutter-ready`);
      assert(fs.readFileSync(path.join(jobs, `${name}.dxf`), 'utf8') === originals[name], `${name}.dxf (original) was changed`);
    }
    assert(!fs.existsSync(path.join(laserDir, 'broken_laser.dxf')), 'A broken file produced an output');
    step('makes a folder laser-ready', laser.summary);

    // 6. "Add dimensions to all drawings."
    const dimDir = path.join(jobs, 'dimensioned');
    const dims = await client.tool(
      'cad_batch',
      { files: ['plate-a', 'plate-b'].map((n) => path.join(laserDir, `${n}_laser.dxf`)), steps: [{ tool: 'cad_auto_dimension' }], output: { dir: dimDir, format: 'f2d' } },
      180_000,
    );
    assert(dims.ok && dims.data.succeeded === 2, `cad_batch dimension: ${JSON.stringify(dims).slice(0, 400)}`);
    const project = JSON.parse(fs.readFileSync(path.join(dimDir, 'plate-a_laser.f2d'), 'utf8'));
    const entities = project.document?.entities ?? project.entities ?? [];
    const dimCount = entities.filter((e) => e.type === 'dimension').length;
    assert(dimCount >= 4, `Expected >=4 dimensions in the dimensioned drawing, got ${dimCount}`);
    step('dimensions a set of drawings', `${dimCount} dimensions per drawing`);

    // 7. Work on one file in the window: open, clean, dimension, export, close.
    const opened = await client.tool('cad_open', { path: path.join(jobs, 'plate-a.dxf') });
    assert(opened.ok, `cad_open: ${opened.error}`);
    const cleaned = await client.tool('cad_laser_cleanup', {});
    assert(cleaned.ok && cleaned.data.removedTotal === 2 && cleaned.data.openContours === 0, `cad_laser_cleanup: ${JSON.stringify(cleaned).slice(0, 300)}`);
    const dimensioned = await client.tool('cad_auto_dimension', {});
    assert(dimensioned.ok && dimensioned.data.added >= 4, `cad_auto_dimension: ${JSON.stringify(dimensioned).slice(0, 300)}`);
    const undone = await client.tool('cad_undo_redo', { action: 'undo' });
    assert(undone.ok, `cad_undo_redo: ${undone.error}`);
    const summary = await client.tool('cad_inspect_summary');
    assert(summary.ok, `cad_inspect_summary: ${summary.error}`);
    const pdf = await client.tool('cad_save_or_export', { format: 'pdf', path: path.join(jobs, 'plate-a.pdf') });
    assert(pdf.ok && fs.readFileSync(path.join(jobs, 'plate-a.pdf')).subarray(0, 5).toString() === '%PDF-', `PDF export failed: ${pdf.error}`);
    const closed = await client.tool('cad_close_drawing', { discardChanges: true });
    assert(closed.ok, `cad_close_drawing: ${closed.error}`);
    step('opens, cleans, dimensions, undoes, exports PDF and closes one drawing');

    // 8. Switch between watching and silent work at runtime.
    const flipped = await client.tool('cad_app_window', { action: silent ? 'show' : 'hide' });
    assert(flipped.ok && flipped.data.visible === silent, `cad_app_window flip: ${JSON.stringify(flipped)}`);
    const stillWorks = await client.tool('cad_new_drawing', { name: 'AfterFlip', units: 'mm' });
    assert(stillWorks.ok, `Tool call after show/hide failed: ${stillWorks.error}`);
    const hiddenAgain = await client.tool('cad_app_window', { action: 'hide' });
    assert(hiddenAgain.ok && hiddenAgain.data.visible === false, 'Could not hide the window');
    step('shows / hides the window while working');
  } catch (err) {
    client.killTree();
    throw err;
  }

  // 9. The AI app goes away: a hidden Desk2D must not stay behind.
  const code = await client.close();
  assert(code !== 'timeout', 'desk2d --mcp did not exit after the AI app disconnected');
  step('exits when the AI app disconnects', `exit code ${code}`);

  // 10. Everything the agent made was saved by the agent: no "Restore Autosave" copies may stay behind.
  assert(fs.existsSync(profileDir), 'The isolated browser profile was not used (WEBVIEW2_USER_DATA_FOLDER ignored).');
  const left = readAutosaveIndex(profileDir);
  assert(left === null || left.length === 0, `Crash-recovery copies left behind: ${JSON.stringify(left)}`);
  step('leaves no recovery copies behind', left === null ? 'no autosave index written' : 'autosave index is empty');
  return steps;
}

async function main() {
  assert(exeArg, 'Pass --exe <path to desk2d executable> or set DESK2D_EXE.');
  const exe = path.resolve(REPO_ROOT, exeArg);
  assert(fs.existsSync(exe), `Executable not found: ${exeArg}`);
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'desk2d-agent-e2e-'));
  console.log('\n=== Suite 10: Desktop AI agent (local MCP) end-to-end ===');
  const modes = onlyMode ? [onlyMode] : ['visible', 'silent'];
  try {
    for (const mode of modes) {
      await runMode(exe, mode, workDir);
    }
    console.log(`\nSuite 10 PASSED (${modes.join(' + ')}).`);
  } finally {
    if (keepFiles) {
      console.log('Files kept in the temporary work folder (--keep).');
    } else {
      // The browser engine lets go of its profile a moment after Desk2D exits; never let cleanup hide a test result.
      for (let attempt = 0; attempt < 20; attempt++) {
        try {
          fs.rmSync(workDir, { recursive: true, force: true });
          break;
        } catch {
          await new Promise((resolve) => setTimeout(resolve, 500));
        }
      }
    }
  }
}

main().catch((err) => {
  console.error(`\nSuite 10 FAILED: ${err.message}`);
  process.exit(1);
});
