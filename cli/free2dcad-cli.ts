#!/usr/bin/env node
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AgentSessionManager,
  executeAgentTool,
  base64ToBytes,
} from '../src/libs/agent/index';
import { createWorkspaceHostIO, MAX_WORKSPACE_FILE_BYTES } from '../mcp-server/workspaceFs';

function printUsage(): void {
  process.stdout.write(
    [
      'Free2dCad Headless 2D CAD CLI (v3.0.0 — Open Source GPL-3.0-or-later)',
      '',
      'Usage: node dist-agent/free2dcad-cli.mjs <command> [args] [options]',
      '',
      'Commands:',
      '  inspect <file> [--json]',
      '      Print a compact summary of a .f2d, .dxf, .dwg, or .pdf drawing.',
      '',
      '  run <script.scr | code.lsp> [--in <file>] [--out <file>] [--format f2d|dxf|dwg|svg|pdf] [--units mm|cm|m|in|ft] [--json]',
      '      Run a CAD script (.scr) or CAD LISP (.lsp) file headlessly and optionally save output.',
      '',
      '  convert <inFile> <outFile> [--format f2d|dxf|dwg|svg|pdf] [--theme light|dark] [--monochrome] [--json]',
      '      Convert between .f2d, .dxf, .dwg, .pdf (input) and .f2d, .dxf, .dwg, .svg, .pdf (output).',
      '',
      '  diff <fileA> <fileB> [--tol 1e-6] [--json]',
      '      Compare two 2D CAD drawings and report removed, added, and unchanged entities.',
      '',
      '  preview <inFile> <out.svg|out.png> [--width 960] [--height 640] [--theme dark|light] [--ids] [--no-grid] [--no-axes] [--json]',
      '      Render an annotated 2D preview image (SVG or PNG via local Edge/Chrome).',
      '',
      '  audit <inFile> [--fix] [--overkill] [--out <file>] [--json]',
      '      Audit a drawing (and optionally repair/overkill and save to --out).',
      '',
      'Options:',
      '  --workspace <dir>  Restrict file paths to a workspace root (default: unrestricted CLI paths)',
      '  --json             Machine-readable JSON output',
      '  -v, --version      Print version',
      '  -h, --help         Show this help',
      '',
    ].join('\n'),
  );
}

interface ParsedCli {
  command: string;
  positionals: string[];
  flags: Record<string, string | boolean>;
}

const BOOLEAN_FLAGS = new Set([
  'json',
  'monochrome',
  'ids',
  'no-grid',
  'no-axes',
  'fix',
  'overkill',
  'help',
  'h',
  'version',
  'v',
]);

const VALUE_FLAGS = new Set([
  'workspace',
  'in',
  'out',
  'format',
  'units',
  'tol',
  'width',
  'height',
  'theme',
]);

const COMMAND_SPECS: Record<string, { minPos: number; maxPos: number; allowedFlags: ReadonlySet<string> }> = {
  inspect: { minPos: 1, maxPos: 1, allowedFlags: new Set(['workspace', 'json']) },
  run: { minPos: 1, maxPos: 1, allowedFlags: new Set(['workspace', 'json', 'in', 'out', 'format', 'units']) },
  convert: { minPos: 2, maxPos: 2, allowedFlags: new Set(['workspace', 'json', 'format', 'theme', 'monochrome']) },
  diff: { minPos: 2, maxPos: 2, allowedFlags: new Set(['workspace', 'json', 'tol']) },
  preview: {
    minPos: 2,
    maxPos: 2,
    allowedFlags: new Set(['workspace', 'json', 'width', 'height', 'theme', 'ids', 'no-grid', 'no-axes']),
  },
  audit: { minPos: 1, maxPos: 1, allowedFlags: new Set(['workspace', 'json', 'fix', 'overkill', 'out']) },
};

function parseCli(argv: string[]): ParsedCli {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (token.startsWith('--')) {
      const eq = token.indexOf('=');
      if (eq > 0) {
        const key = token.slice(2, eq);
        const val = token.slice(eq + 1);
        if (BOOLEAN_FLAGS.has(key)) {
          throw new Error(`Boolean option "--${key}" does not accept a value.`);
        }
        if (!VALUE_FLAGS.has(key)) {
          throw new Error(`Unknown option "--${key}". Run with --help for usage.`);
        }
        if (!val) throw new Error(`Option "--${key}" requires a non-empty value.`);
        flags[key] = val;
      } else {
        const key = token.slice(2);
        if (BOOLEAN_FLAGS.has(key)) {
          flags[key] = true;
        } else if (VALUE_FLAGS.has(key)) {
          const next = argv[i + 1];
          if (next === undefined || next === '' || next.startsWith('--')) {
            throw new Error(`Option "--${key}" requires a value.`);
          }
          flags[key] = next;
          i++;
        } else {
          throw new Error(`Unknown option "--${key}". Run with --help for usage.`);
        }
      }
    } else if (token === '-h' || token === '-v') {
      flags[token.slice(1)] = true;
    } else if (token.startsWith('-') && token.length > 1 && !/^-\d/.test(token)) {
      throw new Error(`Unknown option "${token}". Run with --help for usage.`);
    } else {
      positionals.push(token);
    }
  }

  return {
    command: positionals[0] || '',
    positionals: positionals.slice(1),
    flags,
  };
}

function validateCommandArgs(command: string, positionals: string[], flags: Record<string, string | boolean>): void {
  const spec = COMMAND_SPECS[command];
  if (!spec) {
    throw new Error(`Unknown command "${command}". Run with --help for usage.`);
  }
  if (positionals.length < spec.minPos || positionals.length > spec.maxPos) {
    throw new Error(
      `Command "${command}" expects ${spec.minPos === spec.maxPos ? spec.minPos : `${spec.minPos}..${spec.maxPos}`} positional argument(s), got ${positionals.length}.`,
    );
  }
  for (const key of Object.keys(flags)) {
    if (!spec.allowedFlags.has(key)) {
      throw new Error(`Option "--${key}" is not valid for command "${command}".`);
    }
  }
}

function parseStrictFiniteNumber(raw: string, flagName: string, opts?: { min?: number; max?: number; integer?: boolean }): number {
  const trimmed = raw.trim();
  const re = opts?.integer ? /^\d+$/ : /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;
  if (!re.test(trimmed)) {
    throw new Error(`Invalid ${opts?.integer ? 'integer' : 'decimal numeric'} value for --${flagName}: "${raw}"`);
  }
  const n = Number(trimmed);
  if (!Number.isFinite(n)) throw new Error(`Value for --${flagName} must be finite.`);
  if (opts?.min !== undefined && n < opts.min) {
    throw new Error(`Value for --${flagName} must be >= ${opts.min} (got ${n}).`);
  }
  if (opts?.max !== undefined && n > opts.max) {
    throw new Error(`Value for --${flagName} must be <= ${opts.max} (got ${n}).`);
  }
  return n;
}

function inferExportFormat(filePath: string, explicit?: string): 'f2d' | 'dxf' | 'dwg' | 'svg' | 'pdf' {
  const candidate = (explicit || path.extname(filePath).replace(/^\./, '')).toLowerCase();
  if (candidate === 'json') return 'f2d';
  if (candidate === 'f2d' || candidate === 'dxf' || candidate === 'dwg' || candidate === 'svg' || candidate === 'pdf') {
    return candidate;
  }
  throw new Error(`Unsupported output format "${candidate}". Use f2d, dxf, dwg, svg, or pdf.`);
}

function createCliHostIO(workspace?: string) {
  if (workspace) {
    const resolvedRoot = path.resolve(workspace);
    let st: fs.Stats;
    try {
      st = fs.statSync(resolvedRoot);
    } catch {
      throw new Error(`Workspace directory "${resolvedRoot}" does not exist.`);
    }
    if (!st.isDirectory()) {
      throw new Error(`Workspace path "${resolvedRoot}" is not a directory.`);
    }
    return createWorkspaceHostIO({ workspaceRoot: resolvedRoot, allowWrite: true, allowPngRaster: true });
  }
  const defaultIO = createWorkspaceHostIO({ workspaceRoot: process.cwd(), allowWrite: true, allowPngRaster: true });
  return {
    dwgWasmDir: defaultIO.dwgWasmDir,
    rasterizeSvgToPng: defaultIO.rasterizeSvgToPng,
    async readTextFile(filePath: string) {
      const resolvedPath = path.resolve(filePath);
      const stat = await fsp.stat(resolvedPath);
      if (!stat.isFile()) throw new Error(`"${filePath}" is not a file.`);
      if (stat.size > MAX_WORKSPACE_FILE_BYTES) throw new Error(`File "${filePath}" exceeds 32 MiB limit.`);
      const content = await fsp.readFile(resolvedPath, 'utf8');
      return { content, resolvedPath };
    },
    async readBinaryFile(filePath: string) {
      const resolvedPath = path.resolve(filePath);
      const stat = await fsp.stat(resolvedPath);
      if (!stat.isFile()) throw new Error(`"${filePath}" is not a file.`);
      if (stat.size > MAX_WORKSPACE_FILE_BYTES) throw new Error(`File "${filePath}" exceeds 32 MiB limit.`);
      const buf = await fsp.readFile(resolvedPath);
      return { bytes: new Uint8Array(buf), resolvedPath };
    },
    async writeTextFile(filePath: string, content: string) {
      const bytesWritten = Buffer.byteLength(content, 'utf8');
      if (bytesWritten > MAX_WORKSPACE_FILE_BYTES) throw new Error('Output exceeds 32 MiB write limit.');
      const resolvedPath = path.resolve(filePath);
      await fsp.mkdir(path.dirname(resolvedPath), { recursive: true });
      await fsp.writeFile(resolvedPath, content, 'utf8');
      return { resolvedPath, bytesWritten };
    },
    async writeBinaryFile(filePath: string, bytes: Uint8Array) {
      if (bytes.length > MAX_WORKSPACE_FILE_BYTES) throw new Error('Output exceeds 32 MiB write limit.');
      const resolvedPath = path.resolve(filePath);
      await fsp.mkdir(path.dirname(resolvedPath), { recursive: true });
      await fsp.writeFile(resolvedPath, bytes);
      return { resolvedPath, bytesWritten: bytes.length };
    },
  };
}

export class CliParseError extends Error {
  readonly errorKind = 'parse_error';
  constructor(message: string) {
    super(message);
    this.name = 'CliParseError';
  }
}

function extractWarnings(data: unknown): string[] {
  if (!data || typeof data !== 'object') return [];
  const rec = data as { warnings?: unknown; openWarnings?: unknown };
  const raw = Array.isArray(rec.warnings) ? rec.warnings : Array.isArray(rec.openWarnings) ? rec.openWarnings : [];
  return raw.map((w) => String(w)).filter(Boolean);
}

export async function runCli(argv: string[]): Promise<number> {
  const { command, positionals, flags } = parseCli(argv);
  const asJson = flags.json === true;

  if (flags.version === true || flags.v === true) {
    process.stdout.write('Free2dCad CLI v3.0.0\n');
    return 0;
  }
  if (!command || flags.help === true || flags.h === true || command === 'help') {
    printUsage();
    return 0;
  }

  validateCommandArgs(command, positionals, flags);

  const workspace = typeof flags.workspace === 'string' ? flags.workspace : undefined;
  const hostIO = createCliHostIO(workspace);
  const sessionMgr = new AgentSessionManager();

  const emit = (payload: Record<string, unknown>, textLine: string, openWarnings: string[] = []) => {
    if (asJson) {
      const merged =
        openWarnings.length > 0 && !('openWarnings' in payload)
          ? { ...payload, openWarnings }
          : payload;
      process.stdout.write(`${JSON.stringify(merged, null, 2)}\n`);
    } else {
      for (const w of openWarnings) {
        process.stderr.write(`Warning: ${w}\n`);
      }
      process.stdout.write(`${textLine}\n`);
    }
  };

  const openOrThrowParseError = async (filePath: string) => {
    const openRes = await executeAgentTool(sessionMgr, 'cad_open', { path: filePath }, hostIO);
    if (!openRes.ok) {
      throw new CliParseError(openRes.error || openRes.summary);
    }
    return extractWarnings(openRes.data);
  };

  switch (command) {
    case 'inspect': {
      const file = positionals[0];
      const openWarnings = await openOrThrowParseError(file);
      const sumRes = await executeAgentTool(sessionMgr, 'cad_inspect_summary', {}, hostIO);
      if (!sumRes.ok) throw new Error(sumRes.error || sumRes.summary);
      emit(sumRes.data ?? {}, sumRes.summary, openWarnings);
      return 0;
    }

    case 'run': {
      const scriptFile = positionals[0];
      if (typeof flags.in === 'string' && typeof flags.units === 'string') {
        throw new Error('Cannot combine --in <file> with --units <unit> (units come from the input drawing).');
      }
      if (typeof flags.format === 'string' && typeof flags.out !== 'string') {
        throw new Error('Option "--format" requires "--out <file>".');
      }
      if (typeof flags.units === 'string' && !['mm', 'cm', 'm', 'in', 'ft'].includes(flags.units.toLowerCase())) {
        throw new Error(`Invalid --units "${flags.units}". Expected mm, cm, m, in, or ft.`);
      }
      if (typeof flags.out === 'string') {
        inferExportFormat(flags.out, typeof flags.format === 'string' ? flags.format : undefined);
      }

      const loadedScript = await hostIO.readTextFile!(scriptFile);

      let openWarnings: string[] = [];
      if (typeof flags.in === 'string') {
        openWarnings = await openOrThrowParseError(flags.in);
      } else if (typeof flags.units === 'string') {
        const newRes = await executeAgentTool(sessionMgr, 'cad_new_drawing', { units: flags.units }, hostIO);
        if (!newRes.ok) throw new Error(newRes.error || newRes.summary);
      }

      const isLisp = loadedScript.resolvedPath.toLowerCase().endsWith('.lsp');
      const runRes = isLisp
        ? await executeAgentTool(sessionMgr, 'cad_run_lisp', { code: loadedScript.content }, hostIO)
        : await executeAgentTool(sessionMgr, 'cad_run_script', { script: loadedScript.content }, hostIO);
      if (!runRes.ok) throw new Error(runRes.error || runRes.summary);

      let saveSummary: string | undefined;
      if (typeof flags.out === 'string') {
        const format = inferExportFormat(flags.out, typeof flags.format === 'string' ? flags.format : undefined);
        const saveRes = await executeAgentTool(
          sessionMgr,
          'cad_save_or_export',
          { format, path: flags.out, returnInline: false },
          hostIO,
        );
        if (!saveRes.ok) throw new Error(saveRes.error || saveRes.summary);
        saveSummary = saveRes.summary;
      }

      emit(
        { ok: true, summary: runRes.summary, ...(saveSummary ? { saved: saveSummary } : {}), data: runRes.data },
        saveSummary ? `${runRes.summary}\n${saveSummary}` : runRes.summary,
        openWarnings,
      );
      return 0;
    }

    case 'convert': {
      const inFile = positionals[0];
      const outFile = positionals[1];
      if (typeof flags.theme === 'string' && flags.theme !== 'light' && flags.theme !== 'dark') {
        throw new Error(`Invalid --theme "${flags.theme}". Expected "light" or "dark".`);
      }
      const format = inferExportFormat(outFile, typeof flags.format === 'string' ? flags.format : undefined);
      const openWarnings = await openOrThrowParseError(inFile);
      const saveRes = await executeAgentTool(
        sessionMgr,
        'cad_save_or_export',
        {
          format,
          path: outFile,
          returnInline: false,
          theme: flags.theme === 'dark' ? 'dark' : 'light',
          monochrome: flags.monochrome === true,
        },
        hostIO,
      );
      if (!saveRes.ok) throw new Error(saveRes.error || saveRes.summary);
      emit({ ok: true, summary: saveRes.summary, data: saveRes.data }, saveRes.summary, openWarnings);
      return 0;
    }

    case 'diff': {
      const fileA = positionals[0];
      const fileB = positionals[1];
      const tol = typeof flags.tol === 'string' ? parseStrictFiniteNumber(flags.tol, 'tol', { min: 0 }) : 1e-6;
      const warningsA = await openOrThrowParseError(fileA);
      const cmpRes = await executeAgentTool(
        sessionMgr,
        'cad_measure_and_check',
        { mode: 'compare', otherPath: fileB, tolerance: tol },
        hostIO,
      );
      if (!cmpRes.ok) throw new Error(cmpRes.error || cmpRes.summary);
      const warningsB = extractWarnings(cmpRes.data);
      const labelA = path.basename(fileA);
      const labelB = path.basename(fileB);
      const taggedA = warningsA.map((w) => `[${labelA}] ${w}`);
      const taggedB = warningsB.map((w) => `[${labelB}] ${w}`);
      const allWarnings = [...taggedA, ...taggedB];
      const cmpData = { ...(cmpRes.data ?? {}) };
      if (allWarnings.length > 0) {
        cmpData.openWarnings = allWarnings;
        cmpData.openWarningsByFile = {
          ...(taggedA.length > 0 ? { [labelA]: warningsA } : {}),
          ...(taggedB.length > 0 ? { [labelB]: warningsB } : {}),
        };
      }
      emit(cmpData, cmpRes.summary, allWarnings);
      return 0;
    }

    case 'preview': {
      const inFile = positionals[0];
      const outFile = positionals[1];
      const width =
        typeof flags.width === 'string'
          ? parseStrictFiniteNumber(flags.width, 'width', { min: 160, max: 2400, integer: true })
          : 960;
      const height =
        typeof flags.height === 'string'
          ? parseStrictFiniteNumber(flags.height, 'height', { min: 160, max: 2400, integer: true })
          : 640;
      if (typeof flags.theme === 'string' && flags.theme !== 'light' && flags.theme !== 'dark') {
        throw new Error(`Invalid --theme "${flags.theme}". Expected "light" or "dark".`);
      }
      const lowerOut = outFile.toLowerCase();
      if (!lowerOut.endsWith('.svg') && !lowerOut.endsWith('.png')) {
        throw new Error(`Preview output path "${outFile}" must end with .svg or .png.`);
      }

      const openWarnings = await openOrThrowParseError(inFile);
      const wantPng = lowerOut.endsWith('.png');
      const prevRes = await executeAgentTool(
        sessionMgr,
        'cad_render_preview',
        {
          width,
          height,
          theme: flags.theme === 'light' ? 'light' : 'dark',
          showGrid: flags['no-grid'] !== true,
          showAxes: flags['no-axes'] !== true,
          showEntityIds: flags.ids === true,
          format: wantPng ? 'png' : 'svg',
        },
        hostIO,
      );
      if (!prevRes.ok) throw new Error(prevRes.error || prevRes.summary);

      let writtenPath: string;
      if (wantPng) {
        if (prevRes.image?.mimeType !== 'image/png') {
          throw new Error(
            'PNG rasterization unavailable on this host (no working headless Edge/Chrome detected). Use a .svg output path instead.',
          );
        }
        const written = await hostIO.writeBinaryFile!(outFile, base64ToBytes(prevRes.image.dataBase64));
        writtenPath = written.resolvedPath;
      } else {
        const svgText = typeof prevRes.data?.svg === 'string' ? prevRes.data.svg : '';
        const written = await hostIO.writeTextFile!(outFile, svgText);
        writtenPath = written.resolvedPath;
      }
      emit(
        { ok: true, summary: prevRes.summary, path: writtenPath, format: prevRes.data?.format },
        `${prevRes.summary} -> ${writtenPath}`,
        openWarnings,
      );
      return 0;
    }

    case 'audit': {
      const inFile = positionals[0];
      const openWarnings = await openOrThrowParseError(inFile);

      const auditRes = await executeAgentTool(
        sessionMgr,
        'cad_measure_and_check',
        { mode: 'audit', fix: flags.fix === true },
        hostIO,
      );
      if (!auditRes.ok) throw new Error(auditRes.error || auditRes.summary);

      let overkillRes;
      if (flags.overkill === true) {
        overkillRes = await executeAgentTool(
          sessionMgr,
          'cad_measure_and_check',
          { mode: 'overkill', apply: true },
          hostIO,
        );
        if (!overkillRes.ok) throw new Error(overkillRes.error || overkillRes.summary);
      }

      let saveSummary: string | undefined;
      if (typeof flags.out === 'string') {
        const format = inferExportFormat(flags.out);
        const saveRes = await executeAgentTool(
          sessionMgr,
          'cad_save_or_export',
          { format, path: flags.out, returnInline: false },
          hostIO,
        );
        if (!saveRes.ok) throw new Error(saveRes.error || saveRes.summary);
        saveSummary = saveRes.summary;
      }

      emit(
        {
          ok: true,
          audit: auditRes.data,
          ...(overkillRes ? { overkill: overkillRes.data } : {}),
          ...(saveSummary ? { saved: saveSummary } : {}),
        },
        [auditRes.summary, overkillRes?.summary, saveSummary].filter(Boolean).join('\n'),
        openWarnings,
      );
      return 0;
    }

    default:
      throw new Error(`Unknown command "${command}". Run with --help for usage.`);
  }
}

const isCliMain =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isCliMain) {
  runCli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      const msg = err instanceof Error ? err.message : String(err);
      const errorKind = err instanceof CliParseError ? err.errorKind : 'runtime_error';
      const wantsJson = process.argv.some((a) => a === '--json' || a.startsWith('--json='));
      if (wantsJson) {
        process.stderr.write(`${JSON.stringify({ ok: false, errorKind, error: msg })}\n`);
      } else {
        process.stderr.write(`Error: ${msg}\n`);
      }
      process.exitCode = 1;
    });
}
