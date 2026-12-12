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
        // Lines between the front and its window ("desk2d/windowReady", "desk2d/windowStaysOpen") are private.
        if (typeof msg?.method === 'string' && msg.method.startsWith('desk2d/')) {
          throw new Error(`A private Desk2D line reached the AI app: ${line.slice(0, 200)}`);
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
    const centres = entities.filter(e => e.layer === 'CENTER' && e.type === 'line' && e.linetype === 'CENTER');
    assert(centres.length === 10, 'Batch lost the four centre crosses or the two axes through the middle hole');
    assert(dimCount >= 4, `Expected >=4 dimensions in the dimensioned drawing, got ${dimCount}`);
    step('dimensions a set of drawings', `${dimCount} dimensions per drawing`);

    // 7. Work on one file in the window: open, clean, dimension, export, close.
    const opened = await client.tool('cad_open', { path: path.join(jobs, 'plate-a.dxf') });
    assert(opened.ok, `cad_open: ${opened.error}`);
    const cleaned = await client.tool('cad_laser_cleanup', {});
    assert(cleaned.ok && cleaned.data.removedTotal === 2 && cleaned.data.openContours === 0, `cad_laser_cleanup: ${JSON.stringify(cleaned).slice(0, 300)}`);
    const plan = await client.tool('cad_auto_dimension', { planOnly: true, strategy: 'baseline' });
    assert(plan.ok && !plan.mutated && plan.data.proposedCenterLines === 10, 'Invalid centre line preview');
    const dimensioned = await client.tool('cad_auto_dimension', { strategy: 'baseline' });
    assert(dimensioned.ok && dimensioned.data.added >= 4, `cad_auto_dimension: ${JSON.stringify(dimensioned).slice(0, 300)}`);
    assert(dimensioned.data.added === plan.data.proposed && dimensioned.data.quality?.markedHoles === 5 &&
      dimensioned.data.quality?.symmetryAxes?.length === 2, 'Committed dimensions differ from the Smart Dimension plan');
    const repeated = await client.tool('cad_auto_dimension', { strategy: 'baseline' });
    assert(repeated.ok && !repeated.mutated && repeated.data.added === 0, 'Repeating Smart Dimension changed the drawing');
    const switched = await client.tool('cad_auto_dimension', { strategy: 'chain' });
    assert(switched.ok && !switched.mutated && switched.data.added === 0, 'Chain duplicated existing baseline dimensions');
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

/** Run `desk2d --mcp-connect…` and return its one JSON line. */
function connectCli(exe, args, env) {
  const run = spawnSync(exe, args, { env, encoding: 'utf8', timeout: 60000, windowsHide: true });
  const line = String(run.stdout || '').trim().split(/\r?\n/).filter(Boolean).pop() || '';
  let json = null;
  try {
    json = JSON.parse(line);
  } catch {
    // reported by the caller's assert
  }
  return { code: run.status, json, raw: line || String(run.stderr || '').slice(0, 300) };
}

/** Is the AI app's own command line installed? (Used to let the app itself read what Desk2D wrote.) */
function hasCli(name) {
  const probe = spawnSync(process.platform === 'win32' ? 'where' : 'which', [name], { encoding: 'utf8' });
  return probe.status === 0 && String(probe.stdout || '').trim().length > 0;
}

/**
 * One-click connect: Desk2D writes its own registration into the AI apps' settings. Runs against
 * scratch settings folders (CODEX_HOME / CLAUDE_CONFIG_DIR) so the real settings are never touched.
 */
async function runConnect(exe, workDir) {
  console.log('\n--- one-click connect ---');
  const step = (label, detail) => console.log(`  [connect] ✓ ${label}${detail ? ` — ${detail}` : ''}`);
  const root = path.join(workDir, 'connect');
  const codexHome = path.join(root, 'codex-home');
  const claudeDir = path.join(root, 'claude-config');
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(claudeDir, { recursive: true });
  const env = { ...process.env, CODEX_HOME: codexHome, CLAUDE_CONFIG_DIR: claudeDir, DESK2D_NO_TELEMETRY: '1' };

  // 1. Codex not installed for this "user": an explained failure, not a silent success.
  const missing = connectCli(exe, ['--mcp-connect', 'codex'], env);
  assert(missing.code === 1 && missing.json?.ok === false && /Codex/.test(missing.json.error), `Expected an explained failure, got: ${missing.raw}`);
  step('explains when the AI app is not installed', missing.json.error);

  // 2. Codex installed with settings of its own: only our table is added.
  fs.mkdirSync(codexHome, { recursive: true });
  const configPath = path.join(codexHome, 'config.toml');
  const seed = 'model = "test-model"\n\n[mcp_servers.other]\ncommand = \'C:\\Tools\\other.exe\'\nargs = []\n\n[features]\nkeep = true\n';
  fs.writeFileSync(configPath, seed);
  const before = connectCli(exe, ['--mcp-connect-status'], env);
  const codexBefore = before.json?.result?.find((c) => c.id === 'codex');
  assert(before.code === 0 && codexBefore?.installed === true && codexBefore.connected === false, `Unexpected status: ${before.raw}`);

  const added = connectCli(exe, ['--mcp-connect', 'codex', '--silent'], env);
  assert(added.code === 0 && added.json?.ok === true && added.json.result.connected === true, `Connect failed: ${added.raw}`);
  assert(JSON.stringify(added.json.result.args) === JSON.stringify(['--mcp', '--silent']), `Wrong args: ${added.raw}`);
  const written = fs.readFileSync(configPath, 'utf8');
  assert(written.startsWith(seed.trimEnd()), 'The existing Codex settings were changed.');
  assert((written.match(/\[mcp_servers\.desk2d\]/g) || []).length === 1, 'Expected exactly one desk2d table.');
  assert(fs.readFileSync(`${configPath}.desk2d-backup`, 'utf8') === seed, 'No safety copy of the settings as they were.');
  // By default Codex is told not to ask before every Desk2D tool call; --ask-first keeps the question.
  assert(added.json.result.autoApprove === true && /default_tools_approval_mode = "approve"/.test(written), 'Expected the no-question setting by default.');
  assert(/^tool_timeout_sec = 600$/m.test(written), 'Codex must be told to wait longer than 60 seconds for a Desk2D step.');
  step('adds Desk2D to Codex without touching other settings', 'config.toml + safety copy');

  if (hasCli('codex')) {
    // Codex itself reads what Desk2D wrote.
    const got = spawnSync('codex', ['mcp', 'get', 'desk2d'], { env, encoding: 'utf8', shell: true, timeout: 60000 });
    const text = `${got.stdout || ''}${got.stderr || ''}`;
    assert(got.status === 0 && text.includes(path.basename(exe)) && text.includes('--silent'), `Codex did not accept the entry: ${text.slice(0, 300)}`);
    step('Codex reads the entry', 'codex mcp get desk2d');
  } else {
    console.log('  [connect] - skipped "Codex reads the entry" (codex command not installed)');
  }

  // 3. Connecting again with other options replaces the entry; removing restores the file.
  const again = connectCli(exe, ['--mcp-connect', 'codex', '--ask-first'], env);
  assert(again.code === 0 && JSON.stringify(again.json.result.args) === JSON.stringify(['--mcp']), `Reconnect failed: ${again.raw}`);
  assert(again.json.result.autoApprove === false && !/default_tools_approval_mode/.test(fs.readFileSync(configPath, 'utf8')), '--ask-first must leave the question on.');
  assert((fs.readFileSync(configPath, 'utf8').match(/\[mcp_servers\.desk2d\]/g) || []).length === 1, 'Reconnect duplicated the table.');
  const removed = connectCli(exe, ['--mcp-disconnect', 'codex'], env);
  assert(removed.code === 0 && removed.json.result.connected === false, `Disconnect failed: ${removed.raw}`);
  assert(fs.readFileSync(configPath, 'utf8') === seed, 'Removing Desk2D did not restore the Codex settings exactly.');
  step('updates and removes the Codex entry cleanly', 'file is byte-identical to before');

  // 4. Claude Code: through its own command, in a scratch settings folder.
  if (hasCli('claude')) {
    const claudeAdded = connectCli(exe, ['--mcp-connect', 'claude'], env);
    assert(claudeAdded.code === 0 && claudeAdded.json?.result?.connected === true, `Claude Code connect failed: ${claudeAdded.raw}`);
    const got = spawnSync('claude', ['mcp', 'get', 'desk2d'], { env, encoding: 'utf8', shell: true, timeout: 60000 });
    const text = `${got.stdout || ''}${got.stderr || ''}`;
    assert(text.includes(path.basename(exe)) && /user/i.test(text), `Claude Code does not list the entry: ${text.slice(0, 300)}`);
    const claudeRemoved = connectCli(exe, ['--mcp-disconnect', 'claude'], env);
    assert(claudeRemoved.code === 0 && claudeRemoved.json.result.connected === false && !claudeRemoved.json.result.command, `Claude Code disconnect failed: ${claudeRemoved.raw}`);
    step('adds and removes Desk2D in Claude Code', 'claude mcp add/remove, user scope');
  } else {
    console.log('  [connect] - skipped Claude Code (claude command not installed)');
  }

  const unknown = connectCli(exe, ['--mcp-connect', 'nosuchapp'], env);
  assert(unknown.code === 1 && /Unknown AI app/.test(unknown.json?.error || ''), `Expected "Unknown AI app", got: ${unknown.raw}`);
  assert(unknown.json.code === 'unknown-app' && missing.json.code === 'not-installed', `Failures must carry a code: ${unknown.raw} / ${missing.raw}`);
  step('rejects an unknown AI app', 'failures carry a code for the dialog');

  // 5. AI apps that keep MCP servers in a JSON file, in a scratch home folder.
  const home = path.join(root, 'home');
  const appData = path.join(home, 'AppData', 'Roaming');
  fs.mkdirSync(appData, { recursive: true });
  const homeEnv = { ...env, USERPROFILE: home, HOME: home, APPDATA: appData };
  const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

  // Antigravity: the server file, its permission rule, and Antigravity's own command line as the judge.
  const agyConfig = path.join(home, '.gemini', 'config', 'mcp_config.json');
  const agyRules = path.join(home, '.gemini', 'antigravity-cli', 'settings.json');
  fs.mkdirSync(path.dirname(agyConfig), { recursive: true });
  fs.writeFileSync(agyConfig, '');
  const agy = connectCli(exe, ['--mcp-connect', 'antigravity'], homeEnv);
  assert(agy.code === 0 && agy.json?.result?.connected === true && agy.json.result.autoApprove === true, `Antigravity connect failed: ${agy.raw}`);
  assert(readJson(agyConfig).mcpServers.desk2d.command === exe, 'Antigravity settings do not start this Desk2D.');
  assert(readJson(agyRules).permissions.allow.includes('mcp(desk2d/*)'), 'The Antigravity permission rule is missing.');
  if (hasCli('agy')) {
    assert(agy.json.result.verified === true, `Antigravity's own command line should list Desk2D: ${agy.raw}`);
    const listed = spawnSync('agy', ['mcp', 'list'], { env: homeEnv, encoding: 'utf8', shell: true, timeout: 60000 });
    assert(/^desk2d\s+stdio\s+enabled/m.test(String(listed.stdout || '')), `agy mcp list does not show Desk2D: ${String(listed.stdout || listed.stderr).slice(0, 300)}`);
    step('adds Desk2D to Antigravity', 'agy mcp list shows it, permission rule set');
  } else {
    step('adds Desk2D to Antigravity', 'settings file + permission rule (agy command not installed)');
  }
  const agyAsk = connectCli(exe, ['--mcp-connect', 'antigravity', '--ask-first'], homeEnv);
  assert(agyAsk.code === 0 && agyAsk.json.result.autoApprove === false && !fs.readFileSync(agyRules, 'utf8').includes('desk2d'), '--ask-first must remove the Antigravity rule.');
  const agyGone = connectCli(exe, ['--mcp-disconnect', 'antigravity'], homeEnv);
  assert(agyGone.code === 0 && !agyGone.json.result.command && !('desk2d' in readJson(agyConfig).mcpServers), `Antigravity disconnect failed: ${agyGone.raw}`);

  // Cursor: another server is already there; its bytes must survive connect and remove.
  const cursorFile = path.join(home, '.cursor', 'mcp.json');
  const cursorSeed = '{\r\n\t"mcpServers": {\r\n\t\t"docs": { "url": "https://example.com/mcp", "headers": {"X-Key": "{a,b}"} }\r\n\t}\r\n}\r\n';
  fs.mkdirSync(path.dirname(cursorFile), { recursive: true });
  fs.writeFileSync(cursorFile, cursorSeed);
  const cursor = connectCli(exe, ['--mcp-connect', 'cursor', '--silent'], homeEnv);
  assert(cursor.code === 0 && cursor.json?.result?.connected === true && cursor.json.result.autoApprove === undefined, `Cursor connect failed: ${cursor.raw}`);
  const cursorNow = fs.readFileSync(cursorFile, 'utf8');
  assert(cursorNow.includes('"docs": { "url": "https://example.com/mcp", "headers": {"X-Key": "{a,b}"} },'), 'The other Cursor server was rewritten.');
  assert(JSON.stringify(readJson(cursorFile).mcpServers.desk2d.args) === JSON.stringify(['--mcp', '--silent']), 'Wrong Cursor entry.');
  assert(fs.readFileSync(`${cursorFile}.desk2d-backup`, 'utf8') === cursorSeed, 'No safety copy of the Cursor settings.');
  connectCli(exe, ['--mcp-disconnect', 'cursor'], homeEnv);
  assert(fs.readFileSync(cursorFile, 'utf8') === cursorSeed, 'Removing Desk2D did not restore the Cursor settings exactly.');
  step('adds and removes Desk2D in Cursor', 'file is byte-identical to before');

  // Claude Desktop: a settings file without any MCP servers yet; a file with comments is left alone.
  const desktopDir = process.platform === 'win32' ? path.join(appData, 'Claude')
    : process.platform === 'darwin' ? path.join(home, 'Library', 'Application Support', 'Claude')
    : path.join(home, '.config', 'Claude');
  const desktopFile = path.join(desktopDir, 'claude_desktop_config.json');
  fs.mkdirSync(desktopDir, { recursive: true });
  fs.writeFileSync(desktopFile, '{\n  "preferences": {\n    "sidebarMode": "chat"\n  }\n}');
  const desktop = connectCli(exe, ['--mcp-connect', 'claude-desktop'], homeEnv);
  assert(desktop.code === 0 && desktop.json?.result?.connected === true, `Claude Desktop connect failed: ${desktop.raw}`);
  assert(readJson(desktopFile).preferences.sidebarMode === 'chat' && readJson(desktopFile).mcpServers.desk2d.command === exe, 'Wrong Claude Desktop settings.');
  fs.writeFileSync(desktopFile, '// mine\n{ "mcpServers": {} }\n');
  const refused = connectCli(exe, ['--mcp-connect', 'claude-desktop'], homeEnv);
  assert(refused.code === 1 && refused.json.code === 'settings-unsupported' && fs.readFileSync(desktopFile, 'utf8') === '// mine\n{ "mcpServers": {} }\n', `A file Desk2D cannot edit safely must be left alone: ${refused.raw}`);
  step('adds Desk2D to Claude Desktop', 'and leaves a file it cannot edit safely alone');

  // Claude Code: the "do not ask before every step" rule sits next to its other settings.
  if (hasCli('claude')) {
    const rulesFile = path.join(claudeDir, 'settings.json');
    fs.writeFileSync(rulesFile, '{\n  "permissions": {\n    "allow": ["Bash(npm test)"]\n  }\n}\n');
    const trusted = connectCli(exe, ['--mcp-connect', 'claude'], env);
    assert(trusted.code === 0 && trusted.json.result.autoApprove === true, `Claude Code connect failed: ${trusted.raw}`);
    assert(fs.readFileSync(rulesFile, 'utf8') === '{\n  "permissions": {\n    "allow": ["Bash(npm test)", "mcp__desk2d"]\n  }\n}\n', 'The Claude Code rule was not added in place.');
    connectCli(exe, ['--mcp-disconnect', 'claude'], env);
    assert(fs.readFileSync(rulesFile, 'utf8') === '{\n  "permissions": {\n    "allow": ["Bash(npm test)"]\n  }\n}\n', 'The Claude Code rule was not removed cleanly.');
    step('sets and removes the Claude Code permission rule', 'settings.json is byte-identical to before');
  }
}

/** A visible window is the user's: it must stay open when the AI app goes away. A hidden one must not stay behind. */
async function runWindowStays(exe, workDir) {
  console.log('\n--- window after the AI app disconnects ---');
  const profileDir = path.join(workDir, 'profile-stays');
  const env = { ...process.env, WEBVIEW2_USER_DATA_FOLDER: profileDir, DESK2D_NO_TELEMETRY: '1' };
  const workersOf = (pid) => {
    if (process.platform !== 'win32') return [];
    const out = spawnSync('powershell', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process -Filter "ParentProcessId=${pid}" | ForEach-Object { $_.ProcessId }`], { encoding: 'utf8' });
    return String(out.stdout || '').split(/\s+/).filter(Boolean).map(Number);
  };
  const isRunning = (pid) => spawnSync('tasklist', ['/FI', `PID eq ${pid}`, '/NH'], { encoding: 'utf8' }).stdout.includes(String(pid));
  if (process.platform !== 'win32') {
    console.log('  [window] - skipped (process inspection is written for Windows)');
    return;
  }
  // An AI app that only starts (handshake, listings, and questions Desk2D does not know) must not open a window:
  // Codex asks "server/discover" before "initialize" in every session, also ones that never use Desk2D.
  {
    const client = new McpStdioClient(exe, ['--mcp'], env);
    try {
      const discover = await client.request('server/discover', { _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' } }, 15_000);
      assert(discover.error?.code === -32601, `"server/discover" must be answered "method not found", got: ${JSON.stringify(discover).slice(0, 300)}`);
      const init = await client.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'desk2d-test-lab', version: '1' } }, 15_000);
      assert(init.result?.serverInfo?.name === 'desk2d', `initialize after an unknown method failed: ${JSON.stringify(init).slice(0, 300)}`);
      client.notify('notifications/initialized');
      for (const method of ['tools/list', 'prompts/list', 'resources/list', 'resources/templates/list', 'ping']) {
        const answer = await client.request(method, undefined, 15_000);
        assert(answer.result && !answer.error, `${method} failed: ${JSON.stringify(answer).slice(0, 300)}`);
      }
      const unknown = await client.request('logging/setLevel', { level: 'info' }, 15_000);
      assert(unknown.error?.code === -32601, `An unknown method must be answered "method not found", got: ${JSON.stringify(unknown).slice(0, 300)}`);
      await new Promise((r) => setTimeout(r, 1500));
      const started = workersOf(client.child.pid);
      assert(started.length === 0, `Starting an AI app opened a Desk2D window (${started.length} process) before any tool was called.`);
      console.log('  [window] ✓ an AI app that only starts (unknown "server/discover", handshake, listings) opens no Desk2D window');
    } finally {
      client.killTree();
    }
  }
  for (const silent of [false, true]) {
    const client = new McpStdioClient(exe, silent ? ['--mcp', '--silent'] : ['--mcp'], env);
    let workers = [];
    try {
      await client.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'desk2d-test-lab', version: '1' } }, 15_000);
      client.notify('notifications/initialized');
      const made = await client.tool('cad_new_drawing', { name: 'Stays', units: 'mm' }, 90_000);
      assert(made.ok, `cad_new_drawing: ${made.error}`);
      workers = workersOf(client.child.pid);
      assert(workers.length === 1, `Expected one Desk2D window process, found ${workers.length}`);
    } catch (err) {
      client.killTree();
      throw err;
    }
    const code = await client.close(20_000);
    assert(code !== 'timeout', 'desk2d --mcp did not exit after the AI app disconnected');
    await new Promise((resolve) => setTimeout(resolve, 3000));
    const alive = isRunning(workers[0]);
    if (alive) spawnSync('taskkill', ['/PID', String(workers[0]), '/T', '/F'], { stdio: 'ignore' });
    assert(alive === !silent, silent ? 'A hidden Desk2D window stayed behind after the AI app disconnected.' : 'The visible Desk2D window was closed when the AI app disconnected.');
    console.log(`  [window] ✓ ${silent ? 'a hidden window exits' : 'a visible window stays open'} when the AI app disconnects`);
  }

  // The AI app goes away in the middle of a hidden folder job: the file being written is finished,
  // nothing more is started, and the window then closes by itself.
  const jobDir = path.join(workDir, 'finish-job');
  fs.mkdirSync(jobDir, { recursive: true });
  const TOTAL = 400;
  const client = new McpStdioClient(exe, ['--mcp', '--silent'], env);
  let worker = 0;
  try {
    await client.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'desk2d-test-lab', version: '1' } }, 15_000);
    client.notify('notifications/initialized');
    assert((await client.tool('cad_new_drawing', { name: 'Seed', units: 'mm' }, 90_000)).ok, 'cad_new_drawing failed');
    const drawn = await client.tool('cad_add_entities', {
      autoCreateLayers: true,
      entities: [
        { type: 'rect', x: 0, y: 0, width: 120, height: 80, layer: 'PARTS' },
        { type: 'circle', center: { x: 60, y: 40 }, radius: 12, layer: 'PARTS' },
      ],
    });
    assert(drawn.ok, `cad_add_entities: ${drawn.error}`);
    const seedPath = path.join(jobDir, 'p000.dxf');
    const seeded = await client.tool('cad_save_or_export', { format: 'dxf', path: seedPath });
    assert(seeded.ok, `cad_save_or_export: ${seeded.error}`);
    for (let i = 1; i < TOTAL; i++) fs.copyFileSync(seedPath, path.join(jobDir, `p${String(i).padStart(3, '0')}.dxf`));
    [worker] = workersOf(client.child.pid);
    assert(worker, 'No Desk2D window process found.');
    // Start the folder job without waiting for its answer, and leave as soon as the first result is on disk.
    client.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 9001, method: 'tools/call', params: { name: 'cad_batch', arguments: { dir: jobDir, steps: [{ tool: 'cad_laser_cleanup' }] } } })}\n`);
    const outDir = path.join(jobDir, 'desk2d-output');
    const started = Date.now();
    while (!(fs.existsSync(outDir) && fs.readdirSync(outDir).length > 0)) {
      assert(Date.now() - started < 60_000, 'The folder job wrote nothing within 60 s.');
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
    client.child.stdin.end();
    const gone = Date.now();
    while (isRunning(worker)) {
      assert(Date.now() - gone < 45_000, 'The hidden Desk2D window did not close after the AI app disconnected during a job.');
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    const written = fs.readdirSync(outDir);
    assert(written.length >= 1 && written.length < TOTAL, `Expected the job to stop early, found ${written.length} of ${TOTAL} results.`);
    for (const name of written) {
      const text = fs.readFileSync(path.join(outDir, name), 'utf8');
      assert(/SECTION/.test(text) && /\bEOF\s*$/.test(text), `${name} was left half written.`);
    }
    assert(fs.readdirSync(jobDir).filter((n) => n.endsWith('.dxf')).length === TOTAL, 'An original went missing.');
    console.log(`  [window] ✓ a hidden window finishes the file it is writing, starts no more, then exits — ${written.length} of ${TOTAL} results, all complete, closed after ${Math.round((Date.now() - gone) / 100) / 10} s`);
  } catch (err) {
    client.killTree();
    if (worker && isRunning(worker)) spawnSync('taskkill', ['/PID', String(worker), '/T', '/F'], { stdio: 'ignore' });
    throw err;
  }

  // The Desk2D window is closed (or crashes) during the very first request of a connection: the AI app is told
  // that the window was closed and to call again — not that Desk2D runs in a sandbox — and the next call works.
  const early = new McpStdioClient(exe, ['--mcp', '--silent'], env);
  try {
    await early.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'desk2d-test-lab', version: '1' } }, 15_000);
    early.notify('notifications/initialized');
    const earlyOut = path.join(jobDir, 'closed-early');
    const first = early.request('tools/call', { name: 'cad_batch', arguments: { dir: jobDir, steps: [{ tool: 'cad_laser_cleanup' }], output: { dir: earlyOut } } }, 120_000);
    const started = Date.now();
    while (!(fs.existsSync(earlyOut) && fs.readdirSync(earlyOut).length > 0)) {
      assert(Date.now() - started < 60_000, 'The folder job wrote nothing within 60 s.');
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
    const [earlyWorker] = workersOf(early.child.pid);
    assert(earlyWorker, 'No Desk2D window process found.');
    spawnSync('taskkill', ['/PID', String(earlyWorker), '/T', '/F'], { stdio: 'ignore' });
    const answer = await first;
    const said = answer.error?.message ?? JSON.stringify(answer).slice(0, 300);
    assert(answer.error && /window was closed/.test(said) && /Call the tool again/.test(said), `A window closed during the first request was reported as: ${said}`);
    assert(!/sandbox/.test(said), `A window closed during the first request was taken for a failed start: ${said}`);
    const after = await early.tool('cad_list_files', { dir: jobDir }, 90_000);
    assert(after.ok && after.data.fileCount === TOTAL, `The call after a closed window did not work: ${JSON.stringify(after).slice(0, 300)}`);
    assert((await early.close(20_000)) !== 'timeout', 'desk2d --mcp did not exit after the AI app disconnected');
    console.log('  [window] ✓ a window closed during the first request is reported as closed, and the next call opens a new one');
  } catch (err) {
    early.killTree();
    throw err;
  }
}

/** The limits a connection can have, against the real app: a second run of a folder job, and "read only". */
async function runLimits(exe, workDir) {
  const base = path.join(workDir, 'limits');
  const jobs = path.join(base, 'jobs');
  fs.mkdirSync(path.join(jobs, 'sub'), { recursive: true });
  const open = async (name, extraArgs) => {
    const env = { ...process.env, WEBVIEW2_USER_DATA_FOLDER: path.join(base, `profile-${name}`), DESK2D_NO_TELEMETRY: '1' };
    const client = new McpStdioClient(exe, ['--mcp', '--silent', ...extraArgs, '--workspace', workDir], env);
    await client.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'desk2d-test-lab', version: '1' } }, 15_000);
    client.notify('notifications/initialized');
    return client;
  };
  const steps = [{ tool: 'cad_laser_cleanup' }];
  const outDir = path.join(jobs, 'desk2d-output');

  const writer = await open('writer', []);
  try {
    assert((await writer.tool('cad_new_drawing', { name: 'Seed', units: 'mm' }, 90_000)).ok, 'cad_new_drawing failed');
    const drawn = await writer.tool('cad_add_entities', { autoCreateLayers: true, entities: [{ type: 'rect', x: 0, y: 0, width: 120, height: 80, layer: 'PARTS' }] });
    assert(drawn.ok, `cad_add_entities: ${drawn.error}`);
    const seed = path.join(jobs, 'p1.dxf');
    assert((await writer.tool('cad_save_or_export', { format: 'dxf', path: seed })).ok, 'cad_save_or_export failed');
    fs.copyFileSync(seed, path.join(jobs, 'sub', 'p2.dxf'));
    const first = await writer.tool('cad_batch', { dir: jobs, recursive: true, steps }, 180_000);
    assert(first.ok && first.data.succeeded === 2, `cad_batch (first run): ${JSON.stringify(first).slice(0, 400)}`);
    // The same request again: the two drawings are processed, not the two results of the first run.
    const again = await writer.tool('cad_batch', { dir: jobs, recursive: true, steps, output: { overwrite: true } }, 180_000);
    assert(again.ok && again.data.total === 2 && again.data.succeeded === 2, `cad_batch (second run): ${JSON.stringify(again).slice(0, 400)}`);
    assert(again.data.skippedEarlierResults === 2 && /earlier run/.test(again.summary), `The second run does not say what it left out: ${again.summary}`);
    assert(fs.readdirSync(outDir).filter((n) => !n.startsWith('.')).sort().join() === 'p1.dxf,p2.dxf', `Unexpected results: ${fs.readdirSync(outDir).join()}`);
    assert(fs.readdirSync(outDir).every((n) => !n.endsWith('.tmp')), 'A temporary file was left in the output folder.');
    console.log('  [limits] ✓ a folder job run twice works on the drawings, not on its own earlier results');
    // An output folder of the agent's own, written with a "." in the path: still one and the same folder.
    const dotted = `${jobs}${path.sep}.${path.sep}Laser`;
    const custom = await writer.tool('cad_batch', { dir: jobs, recursive: true, steps, output: { dir: dotted } }, 180_000);
    assert(custom.ok && custom.data.total === 2 && custom.data.outputDir === path.join(jobs, 'Laser'), `cad_batch (own folder): ${JSON.stringify(custom).slice(0, 400)}`);
    const customAgain = await writer.tool('cad_batch', { dir: jobs, recursive: true, steps, output: { dir: dotted, overwrite: true } }, 180_000);
    assert(customAgain.ok && customAgain.data.total === 2 && customAgain.data.skippedEarlierResults === 4, `cad_batch (own folder, again): ${JSON.stringify(customAgain).slice(0, 400)}`);
    assert(fs.readdirSync(path.join(jobs, 'Laser')).sort().join() === 'p1.dxf,p2.dxf', `Unexpected results: ${fs.readdirSync(path.join(jobs, 'Laser')).join()}`);
    console.log('  [limits] ✓ the output folder is recognised however its path is written');
    // An output folder named through a folder link (a junction on Windows) that leads below the listed folder.
    const aliasJobs = path.join(base, 'alias', 'jobs');
    const aliasTarget = path.join(aliasJobs, 'Out');
    const aliasLink = path.join(base, 'alias', 'LaserResults');
    fs.mkdirSync(aliasTarget, { recursive: true });
    fs.copyFileSync(seed, path.join(aliasJobs, 'p1.dxf'));
    let linked = true;
    try {
      fs.symlinkSync(aliasTarget, aliasLink, process.platform === 'win32' ? 'junction' : 'dir');
    } catch {
      linked = false;
    }
    if (!linked) {
      console.log('  [limits] – SKIPPED the folder-link check: cannot create a folder link here');
    } else {
      try {
        const viaLink = await writer.tool('cad_batch', { dir: aliasJobs, recursive: true, steps, output: { dir: aliasLink } }, 180_000);
        assert(viaLink.ok && viaLink.data.total === 1 && fs.existsSync(path.join(aliasTarget, 'p1.dxf')), `cad_batch (through a link): ${JSON.stringify(viaLink).slice(0, 400)}`);
        const viaLinkAgain = await writer.tool('cad_batch', { dir: aliasJobs, recursive: true, steps, output: { dir: aliasLink, overwrite: true } }, 180_000);
        assert(
          viaLinkAgain.ok && viaLinkAgain.data.total === 1 && viaLinkAgain.data.skippedEarlierResults === 1,
          `cad_batch (through a link, again) worked on its own results: ${JSON.stringify(viaLinkAgain).slice(0, 400)}`,
        );
        assert(fs.readdirSync(aliasTarget).filter((n) => !n.startsWith('.')).join() === 'p1.dxf', `Unexpected results: ${fs.readdirSync(aliasTarget).join()}`);
        console.log('  [limits] ✓ an output folder named through a folder link is still this job\'s output folder');
      } finally {
        // The link itself, never what it leads to.
        try {
          fs.rmdirSync(aliasLink);
        } catch {
          try {
            fs.unlinkSync(aliasLink);
          } catch {
            /* the work folder is removed below */
          }
        }
      }
    }
  } finally {
    await writer.close();
  }

  const before = fs.readdirSync(outDir).map((n) => `${n}:${fs.statSync(path.join(outDir, n)).mtimeMs}`).join();
  const reader = await open('reader', ['--read-only']);
  try {
    const listed = await reader.tool('cad_list_files', { dir: jobs, recursive: true }, 90_000);
    assert(listed.ok && listed.data.fileCount === 6, `cad_list_files (read-only): ${JSON.stringify(listed).slice(0, 300)}`);
    const t0 = Date.now();
    const refused = await reader.tool('cad_batch', { dir: jobs, recursive: true, steps, output: { overwrite: true } }, 60_000);
    assert(refused.ok === false && /read-only/.test(refused.summary) && /Nothing was done/.test(refused.summary), `cad_batch (read-only): ${JSON.stringify(refused).slice(0, 300)}`);
    assert(refused.data === undefined, 'A read-only folder job must not process any file.');
    const saved = await reader.tool('cad_save_or_export', { format: 'dxf', path: path.join(jobs, 'new.dxf') });
    assert(saved.ok === false && !fs.existsSync(path.join(jobs, 'new.dxf')), 'A read-only connection wrote a file.');
    const after = fs.readdirSync(outDir).map((n) => `${n}:${fs.statSync(path.join(outDir, n)).mtimeMs}`).join();
    assert(after === before, 'A read-only connection changed the output folder.');
    console.log(`  [limits] ✓ a read-only connection lists files and refuses a folder job at once — ${Date.now() - t0} ms, nothing written`);
  } finally {
    await reader.close();
  }
}

async function main() {
  assert(exeArg, 'Pass --exe <path to desk2d executable> or set DESK2D_EXE.');
  const exe = path.resolve(REPO_ROOT, exeArg);
  assert(fs.existsSync(exe), `Executable not found: ${exeArg}`);
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'desk2d-agent-e2e-'));
  console.log('\n=== Suite 10: Desktop AI agent (local MCP) end-to-end ===');
  const modes = onlyMode ? [onlyMode] : ['visible', 'silent'];
  try {
    if (!onlyMode) await runConnect(exe, workDir);
    if (!onlyMode) await runWindowStays(exe, workDir);
    if (!onlyMode) await runLimits(exe, workDir);
    for (const mode of modes) {
      await runMode(exe, mode, workDir);
    }
    console.log(`\nSuite 10 PASSED (${onlyMode ? '' : 'connect + window + limits + '}${modes.join(' + ')}).`);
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
