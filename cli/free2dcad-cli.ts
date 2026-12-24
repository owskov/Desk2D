#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import {
  AgentSessionManager,
  executeAgentTool,
  base64ToBytes,
} from '../src/libs/agent/index';
import { exportDocumentToPdf, exportTiledPdf } from '../src/libs/export/index';
import { exportDocumentToDwgModern, type DwgExportVersion } from '../src/libs/dwg/index';
import { createDefaultLayouts, type CadDocument } from '../src/libs/core/index';
import { inspectNestExport, NEST_EXPORT_AGENT_WARNING } from '../src/libs/cam/nestExport';

/** bank-f-054: the CLI never asks; a file of a nested drawing with its originals says that a laser cuts twice. */
const nestWarnings = (doc: CadDocument): string[] => (inspectNestExport(doc).doubled ? [NEST_EXPORT_AGENT_WARNING.replace(/^Warning:\s*/, '')] : []);
import { createWorkspaceHostIO, getLastPngRasterFailure, MAX_WORKSPACE_FILE_BYTES, resolveSandboxedPath } from '../mcp-server/workspaceFs';

const execFileAsync = promisify(execFile);

/**
 * GAP-12: Optional native GNU LibreDWG `dxf2dwg` bridge for true binary R2010/R2018 DWG export in Node/CLI.
 * Uses `execFile` (zero shell invocation, zero command injection) inside an isolated temp directory.
 */
async function tryNativeDxf2DwgEncode(
  dxfText: string,
  targetVersion: DwgExportVersion,
): Promise<Uint8Array | null> {
  const versionFlag = targetVersion === 'AC1032' ? 'r2018' : targetVersion === 'AC1024' ? 'r2010' : 'r2000';
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'desk2d-dxf2dwg-'));
  try {
    const inPath = path.join(tmpDir, 'input.dxf');
    const outPath = path.join(tmpDir, 'output.dwg');
    await fsp.writeFile(inPath, dxfText, 'utf8');
    await execFileAsync('dxf2dwg', [`--as=${versionFlag}`, '-y', '-o', outPath, inPath], {
      timeout: 30000,
      windowsHide: true,
    });
    const st = await fsp.stat(outPath);
    if (!st.isFile() || st.size < 64 || st.size > MAX_WORKSPACE_FILE_BYTES) {
      return null;
    }
    const outBytes = await fsp.readFile(outPath);
    const hdr = outBytes.subarray(0, 6).toString('ascii');
    if (hdr !== 'AC1032' && hdr !== 'AC1024' && hdr !== 'AC1015' && hdr !== 'AC1004') {
      return null;
    }
    return new Uint8Array(outBytes);
  } catch {
    return null;
  } finally {
    await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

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
      '  convert <inFile> <outFile> [--format f2d|dxf|dwg|svg|pdf] [--theme light|dark] [--monochrome] [--pdf-layers] [--pdf-a] [--tiled] [--dwg-version AC1004|AC1024|AC1032] [--json]',
      '      Convert between .f2d, .dxf, .dwg, .pdf (input) and .f2d, .dxf, .dwg, .svg, .pdf (output).',
      '',
      '  dwg2pdf <inFile> [out.pdf] [--monochrome] [--pdf-layers] [--pdf-a] [--tiled] [--json]',
      '  dwg2svg <inFile> [out.svg] [--theme light|dark] [--json]',
      '  dwg2dxf <inFile> [out.dxf] [--json]',
      '      Direct headless conversion shortcuts (QCAD-compatible ergonomics).',
      '',
      '  batch <inputDir> --out-dir <dir> --format pdf|svg|dxf|dwg|f2d [--recursive] [--monochrome] [--pdf-layers] [--pdf-a] [--tiled] [--json]',
      '      Batch-convert all .dwg/.dxf/.f2d drawings in a directory headlessly.',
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
  'pdf-layers',
  'pdf-a',
  'tiled',
  'recursive',
  'overwrite',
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
  'out-dir',
  'format',
  'dwg-version',
  'units',
  'tol',
  'width',
  'height',
  'theme',
]);

const COMMAND_SPECS: Record<string, { minPos: number; maxPos: number; allowedFlags: ReadonlySet<string> }> = {
  inspect: { minPos: 1, maxPos: 1, allowedFlags: new Set(['workspace', 'json']) },
  run: { minPos: 1, maxPos: 1, allowedFlags: new Set(['workspace', 'json', 'in', 'out', 'format', 'units']) },
  convert: {
    minPos: 2,
    maxPos: 2,
    allowedFlags: new Set(['workspace', 'json', 'format', 'theme', 'monochrome', 'pdf-layers', 'pdf-a', 'tiled', 'dwg-version']),
  },
  dwg2pdf: {
    minPos: 1,
    maxPos: 2,
    allowedFlags: new Set(['workspace', 'json', 'monochrome', 'pdf-layers', 'pdf-a', 'tiled']),
  },
  dwg2svg: {
    minPos: 1,
    maxPos: 2,
    allowedFlags: new Set(['workspace', 'json', 'theme']),
  },
  dwg2dxf: {
    minPos: 1,
    maxPos: 2,
    allowedFlags: new Set(['workspace', 'json']),
  },
  batch: {
    minPos: 1,
    maxPos: 1,
    allowedFlags: new Set(['workspace', 'json', 'out-dir', 'format', 'recursive', 'overwrite', 'theme', 'monochrome', 'pdf-layers', 'pdf-a', 'tiled']),
  },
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

function createCliHostIO(workspace?: string, exclusiveWrite = false) {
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
    return createWorkspaceHostIO({ workspaceRoot: resolvedRoot, allowWrite: true, allowPngRaster: true, exclusiveWrite });
  }
  const defaultIO = createWorkspaceHostIO({ workspaceRoot: process.cwd(), allowWrite: true, allowPngRaster: true, exclusiveWrite });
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
      await fsp.writeFile(resolvedPath, content, { encoding: 'utf8', flag: exclusiveWrite ? 'wx' : 'w' });
      return { resolvedPath, bytesWritten };
    },
    async writeBinaryFile(filePath: string, bytes: Uint8Array) {
      if (bytes.length > MAX_WORKSPACE_FILE_BYTES) throw new Error('Output exceeds 32 MiB write limit.');
      const resolvedPath = path.resolve(filePath);
      await fsp.mkdir(path.dirname(resolvedPath), { recursive: true });
      await fsp.writeFile(resolvedPath, bytes, { flag: exclusiveWrite ? 'wx' : 'w' });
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

    case 'convert':
    case 'dwg2pdf':
    case 'dwg2svg':
    case 'dwg2dxf': {
      const inFile = positionals[0];
      const shortcutExt = command === 'dwg2pdf' ? 'pdf' : command === 'dwg2svg' ? 'svg' : command === 'dwg2dxf' ? 'dxf' : undefined;
      const outFile =
        positionals[1] ??
        `${inFile.replace(/\.[^.]+$/, '')}.${shortcutExt ?? 'pdf'}`;
      if (typeof flags.theme === 'string' && flags.theme !== 'light' && flags.theme !== 'dark') {
        throw new Error(`Invalid --theme "${flags.theme}". Expected "light" or "dark".`);
      }
      const format = inferExportFormat(outFile, shortcutExt ?? (typeof flags.format === 'string' ? flags.format : undefined));
      const openWarnings = await openOrThrowParseError(inFile);

      // GAP-02 / GAP-05: Direct PDF export when --pdf-layers, --pdf-a, or --tiled is requested
      if (format === 'pdf' && (flags['pdf-layers'] === true || flags['pdf-a'] === true || flags.tiled === true)) {
        const doc = sessionMgr.getOrCreateSession('default').doc;
        const baseLayout = doc.layouts[0] ?? createDefaultLayouts()[0];
        const pdfBytes = flags.tiled === true
          ? exportTiledPdf(doc, {
              paperSize: baseLayout.paperSize,
              orientation: baseLayout.orientation,
              scale: baseLayout.scale > 0 ? baseLayout.scale : 1,
              monochrome: flags.monochrome === true,
              includeLayers: flags['pdf-layers'] === true,
              pdfA: flags['pdf-a'] === true,
            })
          : exportDocumentToPdf(
              doc,
              {
                ...baseLayout,
                monochrome: flags.monochrome === true || baseLayout.monochrome,
                includeLayers: flags['pdf-layers'] === true,
                pdfA: flags['pdf-a'] === true,
              },
              { includeLayers: flags['pdf-layers'] === true, pdfA: flags['pdf-a'] === true },
            );
        const written = await hostIO.writeBinaryFile!(outFile, pdfBytes);
        const summary = `Exported PDF (${written.bytesWritten} bytes${flags.tiled ? ', tiled 1:1' : ''}${flags['pdf-layers'] ? ', OCG layers' : ''}${flags['pdf-a'] ? ', archival XMP+sRGB' : ''}) -> ${written.resolvedPath}`;
        emit({ ok: true, summary, path: written.resolvedPath, bytesWritten: written.bytesWritten }, summary, [...openWarnings, ...nestWarnings(doc)]);
        return 0;
      }

      // GAP-12: Optional --dwg-version with native GNU LibreDWG `dxf2dwg` bridge fallback
      if (format === 'dwg' && typeof flags['dwg-version'] === 'string') {
        const ver = flags['dwg-version'].toUpperCase() as DwgExportVersion;
        if (ver !== 'AC1004' && ver !== 'AC1024' && ver !== 'AC1032') {
          throw new Error(`Invalid --dwg-version "${flags['dwg-version']}". Expected AC1004, AC1024, or AC1032.`);
        }
        const doc = sessionMgr.getOrCreateSession('default').doc;
        const dwgRes = await exportDocumentToDwgModern(doc, {
          version: ver,
          includeCompanionDxf: false,
          nativeEncoder: tryNativeDxf2DwgEncode,
        });
        const written = await hostIO.writeBinaryFile!(outFile, dwgRes.bytes);
        const summary = `Exported ${dwgRes.actualVersion} DWG via ${dwgRes.encoderBackend} (${written.bytesWritten} bytes) -> ${written.resolvedPath}`;
        emit(
          { ok: true, summary, path: written.resolvedPath, actualVersion: dwgRes.actualVersion, encoderBackend: dwgRes.encoderBackend, warnings: [...dwgRes.warnings, ...nestWarnings(doc)] },
          summary,
          [...openWarnings, ...dwgRes.warnings, ...nestWarnings(doc)],
        );
        return 0;
      }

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

    case 'batch': {
      const workspaceRootReal =
        typeof flags.workspace === 'string' ? fs.realpathSync(path.resolve(flags.workspace)) : null;
      const canonicalizePath = (candidatePath: string, allowMissingLeaf = false): string => {
        const resolved = workspaceRootReal
          ? path.resolve(workspaceRootReal, candidatePath)
          : path.resolve(candidatePath);
        if (allowMissingLeaf) {
          let cur = resolved;
          while (!fs.existsSync(cur)) {
            const parent = path.dirname(cur);
            if (parent === cur) break;
            cur = parent;
          }
          const realAncestor = fs.realpathSync(cur);
          const relFromAncestor = path.relative(cur, resolved);
          return path.resolve(realAncestor, relFromAncestor);
        }
        return fs.realpathSync(resolved);
      };
      const getFileIdentityKey = (candidatePath: string): string | null => {
        try {
          const st = fs.statSync(candidatePath, { bigint: true });
          return st.ino !== 0n ? `${st.dev}:${st.ino}` : null;
        } catch {
          return null;
        }
      };
      const assertWithinWorkspace = (candidatePath: string, allowMissingLeaf = false): string => {
        const checkTarget = canonicalizePath(candidatePath, allowMissingLeaf);
        if (!workspaceRootReal) return checkTarget;
        const relCheck = path.relative(workspaceRootReal, checkTarget);
        if (relCheck.startsWith('..') || path.isAbsolute(relCheck)) {
          throw new Error(`Path "${candidatePath}" escapes --workspace "${workspaceRootReal}".`);
        }
        return checkTarget;
      };

      const inDir = assertWithinWorkspace(positionals[0], false);
      const outDirArg = typeof flags['out-dir'] === 'string' ? flags['out-dir'] : null;
      if (!outDirArg) throw new Error('Command "batch" requires --out-dir <dir>.');
      // Reject --out-dir itself (and any existing segment inside workspace or relative outDirArg) if it is a symlink/junction BEFORE realpath dereferencing!
      const rawOutDir = workspaceRootReal ? path.resolve(workspaceRootReal, outDirArg) : path.resolve(outDirArg);
      try {
        if (fs.lstatSync(rawOutDir).isSymbolicLink()) {
          throw new Error(`Batch refuses to use symlink/junction as --out-dir "${rawOutDir}".`);
        }
      } catch (err) {
        if (err instanceof Error && /refuses to use symlink/i.test(err.message)) throw err;
      }
      const outDirAnchor = workspaceRootReal ?? (path.isAbsolute(outDirArg) ? path.dirname(rawOutDir) : process.cwd());
      const outDirRel = path.relative(outDirAnchor, rawOutDir);
      if (!outDirRel.startsWith('..') && !path.isAbsolute(outDirRel)) {
        let curSeg = outDirAnchor;
        for (const seg of outDirRel.split(path.sep).filter(Boolean)) {
          curSeg = path.join(curSeg, seg);
          let st: fs.Stats | null = null;
          try {
            st = fs.lstatSync(curSeg);
          } catch {
            break;
          }
          if (st.isSymbolicLink()) {
            throw new Error(`Batch refuses to use symlink/junction in --out-dir path "${curSeg}".`);
          }
        }
      }
      const outDir = assertWithinWorkspace(outDirArg, true);
      const format = inferExportFormat(`file.${typeof flags.format === 'string' ? flags.format : 'pdf'}`, typeof flags.format === 'string' ? flags.format : 'pdf');
      const recursive = flags.recursive === true;
      const allowOverwrite = flags.overwrite === true;
      const CAD_EXTS = new Set(['.dwg', '.dxf', '.f2d', '.pdf']);
      const collected: string[] = [];
      const visitedDirs = new Set<string>();
      const walk = async (dir: string) => {
        const realDir = assertWithinWorkspace(dir, false);
        if (visitedDirs.has(realDir)) return;
        visitedDirs.add(realDir);
        const entries = await fsp.readdir(realDir, { withFileTypes: true });
        for (const ent of entries) {
          const full = path.join(realDir, ent.name);
          if (ent.isSymbolicLink()) continue;
          if (ent.isDirectory() && recursive) {
            await walk(full);
          } else if (ent.isFile() && CAD_EXTS.has(path.extname(ent.name).toLowerCase())) {
            collected.push(assertWithinWorkspace(full, false));
          }
        }
      };
      await walk(inDir);
      collected.sort();

      // Preflight canonical output targets + file identities (dev:ino) to prevent stem collisions or source overwrites via symlinks, junctions, or hardlinks!
      const caseInsensitiveFs = process.platform === 'win32' || process.platform === 'darwin';
      const normKey = (p: string) => (caseInsensitiveFs ? p.toLowerCase() : p);
      const sourceSet = new Set(collected.map((p) => normKey(p)));
      const sourceIdSet = new Set<string>();
      for (const p of collected) {
        const idKey = getFileIdentityKey(p);
        if (idKey) sourceIdSet.add(idKey);
      }
      const assertNoSymlinkSegments = (baseDir: string, targetPath: string): void => {
        const rel = path.relative(baseDir, targetPath);
        if (rel.startsWith('..') || path.isAbsolute(rel)) {
          throw new Error(`Batch destination "${targetPath}" escapes --out-dir "${baseDir}".`);
        }
        let cur = baseDir;
        const segments = rel ? rel.split(path.sep).filter(Boolean) : [];
        for (const seg of segments) {
          cur = path.join(cur, seg);
          let st: fs.Stats | null = null;
          try {
            st = fs.lstatSync(cur);
          } catch {
            break;
          }
          if (st.isSymbolicLink()) {
            throw new Error(`Batch refuses to write through symlink/junction destination "${cur}".`);
          }
        }
      };

      const targetSeen = new Map<string, string>();
      const targetIdSeen = new Map<string, string>();
      const plan: Array<{ input: string; output: string }> = [];
      for (const filePath of collected) {
        const rel = path.relative(inDir, filePath);
        const rawOutPath = path.join(outDir, rel.replace(/\.[^.]+$/, `.${format}`));
        // Check EVERY segment from outDir -> rawOutPath with lstat BEFORE any realpath dereferencing!
        assertNoSymlinkSegments(outDir, rawOutPath);
        const canonicalOut = workspaceRootReal
          ? resolveSandboxedPath(workspaceRootReal, rawOutPath, { forWrite: true })
          : assertWithinWorkspace(rawOutPath, true);
        const key = normKey(canonicalOut);
        const outId = fs.existsSync(rawOutPath) ? getFileIdentityKey(rawOutPath) : null;
        if (targetSeen.has(key) || (outId && targetIdSeen.has(outId))) {
          throw new Error(
            `Batch output collision: "${filePath}" and "${targetSeen.get(key) ?? targetIdSeen.get(outId!)}" both map to "${rawOutPath}".`,
          );
        }
        if (sourceSet.has(key) || (outId && sourceIdSet.has(outId))) {
          throw new Error(
            `Batch refuses to overwrite input source "${rawOutPath}" (matches an input file by path, symlink, junction, or hardlink). Choose a separate --out-dir.`,
          );
        }
        if (!allowOverwrite && fs.existsSync(rawOutPath)) {
          throw new Error(
            `Batch destination already exists: "${rawOutPath}". Pass --overwrite to replace existing files.`,
          );
        }
        targetSeen.set(key, filePath);
        if (outId) targetIdSeen.set(outId, filePath);
        // Keep the non-dereferenced rawOutPath so write-time lstat checks always see the actual destination entry!
        plan.push({ input: filePath, output: rawOutPath });
      }

      // Use the EXACT shared HostIO (with .git/ADS/device-name/32 MiB/hardlink guards + atomic O_EXCL `wx` when !allowOverwrite!)
      // Wrap batch writes so even with --overwrite:
      //  1) every segment from pinned outDir -> rawTarget is verified with lstat (zero symlinks/junctions)
      //  2) output targets & parent dir identity (dev:ino) are re-validated right before write AND right before atomic rename()
      //  3) writes go to a fresh exclusive sibling temp file (`wx`) and atomically `rename()` into place, never truncating an existing inode!
      const baseBatchHostIO = allowOverwrite ? hostIO : createCliHostIO(workspace, true);
      const writtenPathSet = new Set<string>();
      const writtenIdSet = new Set<string>();
      let pinnedOutDirId: string | null = null;
      const assertSafeBatchTarget = (rawCandidate: string): string => {
        if (pinnedOutDirId !== null) {
          const curOutDirId = getFileIdentityKey(outDir);
          if (curOutDirId !== pinnedOutDirId) {
            throw new Error(`Batch --out-dir "${outDir}" changed identity during execution.`);
          }
        }
        assertNoSymlinkSegments(outDir, rawCandidate);
        const canonical = workspaceRootReal
          ? resolveSandboxedPath(workspaceRootReal, rawCandidate, { forWrite: true })
          : assertWithinWorkspace(rawCandidate, true);
        let lstat: fs.Stats | null = null;
        try {
          lstat = fs.lstatSync(rawCandidate);
        } catch {
          lstat = null;
        }
        if (lstat?.isSymbolicLink()) {
          throw new Error(`Batch refuses to overwrite symlink destination "${rawCandidate}".`);
        }
        if (lstat?.isDirectory()) {
          throw new Error(`Batch destination "${rawCandidate}" is a directory.`);
        }
        const liveKey = normKey(canonical);
        const liveId = lstat ? getFileIdentityKey(rawCandidate) : null;
        if (sourceSet.has(liveKey) || (liveId && sourceIdSet.has(liveId))) {
          throw new Error(
            `Batch refuses to overwrite input source "${rawCandidate}" (matches an input file by path, symlink, junction, or hardlink).`,
          );
        }
        if (writtenPathSet.has(liveKey) || (liveId && writtenIdSet.has(liveId))) {
          throw new Error(`Batch output collision detected at write time for "${rawCandidate}".`);
        }
        return rawCandidate;
      };
      const atomicWriteBatchFile = async (
        targetPath: string,
        payload: string | Uint8Array,
      ): Promise<{ resolvedPath: string; bytesWritten: number }> => {
        const bytesWritten = typeof payload === 'string' ? Buffer.byteLength(payload, 'utf8') : payload.length;
        if (bytesWritten > MAX_WORKSPACE_FILE_BYTES) throw new Error('Output exceeds 32 MiB write limit.');
        const safeTarget = assertSafeBatchTarget(targetPath);
        if (!allowOverwrite) {
          const res =
            typeof payload === 'string'
              ? await baseBatchHostIO.writeTextFile!(safeTarget, payload)
              : await baseBatchHostIO.writeBinaryFile!(safeTarget, payload);
          writtenPathSet.add(normKey(canonicalizePath(res.resolvedPath, true)));
          const wid = getFileIdentityKey(res.resolvedPath);
          if (wid) writtenIdSet.add(wid);
          return res;
        }
        const parentDir = path.dirname(safeTarget);
        await fsp.mkdir(parentDir, { recursive: true });
        assertSafeBatchTarget(safeTarget);
        const pinnedParentId = getFileIdentityKey(parentDir);
        const tmpPath = path.join(
          parentDir,
          `.desk2d-batch-${process.pid}-${crypto.randomBytes(6).toString('hex')}.tmp`,
        );
        try {
          if (typeof payload === 'string') {
            await fsp.writeFile(tmpPath, payload, { encoding: 'utf8', flag: 'wx' });
          } else {
            await fsp.writeFile(tmpPath, payload, { flag: 'wx' });
          }
          // Re-verify target, ancestor dir identity, and absence of symlinks right before atomic rename!
          assertSafeBatchTarget(safeTarget);
          if (pinnedParentId !== null && getFileIdentityKey(parentDir) !== pinnedParentId) {
            throw new Error(`Batch destination parent directory "${parentDir}" changed before rename.`);
          }
          await fsp.rename(tmpPath, safeTarget);
        } catch (err) {
          await fsp.unlink(tmpPath).catch(() => {});
          throw err;
        }
        const resolvedPath = canonicalizePath(safeTarget, true);
        writtenPathSet.add(normKey(resolvedPath));
        const wid = getFileIdentityKey(safeTarget);
        if (wid) writtenIdSet.add(wid);
        return { resolvedPath, bytesWritten };
      };
      const batchHostIO = {
        ...baseBatchHostIO,
        writeTextFile: (p: string, content: string) => atomicWriteBatchFile(p, content),
        writeBinaryFile: (p: string, bytes: Uint8Array) => atomicWriteBatchFile(p, bytes),
      };

      if (plan.length > 0) {
        await fsp.mkdir(outDir, { recursive: true });
        pinnedOutDirId = getFileIdentityKey(outDir);
      }
      const results: Array<{ input: string; output: string; ok: boolean; error?: string }> = [];
      for (const { input: filePath, output: outPath } of plan) {
        await fsp.mkdir(path.dirname(outPath), { recursive: true });
        assertSafeBatchTarget(outPath);
        const subMgr = new AgentSessionManager();
        try {
          const openRes = await executeAgentTool(subMgr, 'cad_open', { path: filePath }, hostIO);
          if (!openRes.ok) throw new Error(openRes.error || openRes.summary);
          if (format === 'pdf' && (flags['pdf-layers'] === true || flags['pdf-a'] === true || flags.tiled === true)) {
            const d = subMgr.getOrCreateSession('default').doc;
            const lay = d.layouts[0] ?? createDefaultLayouts()[0];
            const bytes = flags.tiled === true
              ? exportTiledPdf(d, { paperSize: lay.paperSize, orientation: lay.orientation, monochrome: flags.monochrome === true, includeLayers: flags['pdf-layers'] === true, pdfA: flags['pdf-a'] === true })
              : exportDocumentToPdf(d, { ...lay, monochrome: flags.monochrome === true || lay.monochrome, includeLayers: flags['pdf-layers'] === true, pdfA: flags['pdf-a'] === true });
            await batchHostIO.writeBinaryFile!(outPath, bytes);
          } else {
            const saveRes = await executeAgentTool(
              subMgr,
              'cad_save_or_export',
              { format, path: outPath, returnInline: false, theme: flags.theme === 'dark' ? 'dark' : 'light', monochrome: flags.monochrome === true },
              batchHostIO,
            );
            if (!saveRes.ok) throw new Error(saveRes.error || saveRes.summary);
          }
          results.push({ input: filePath, output: outPath, ok: true });
        } catch (err) {
          results.push({ input: filePath, output: outPath, ok: false, error: err instanceof Error ? err.message : String(err) });
        }
      }
      const passed = results.filter((r) => r.ok).length;
      const failed = results.length - passed;
      emit(
        { ok: failed === 0, total: results.length, passed, failed, format, outDir, results },
        `Batch converted ${passed}/${results.length} file(s) to .${format} in ${outDir}${failed > 0 ? ` (${failed} failed)` : ''}.`,
      );
      return failed === 0 ? 0 : 1;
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
            `PNG rasterization unavailable on this host (${getLastPngRasterFailure() ?? 'no working headless Edge/Chrome detected'}). Use a .svg output path instead.`,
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
