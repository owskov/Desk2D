import type { CadDocument } from '@core/index';
import { runAutoLisp } from './lisp';

/**
 * LISP "startup suite" (like AutoCAD's acaddoc.lsp / APPLOAD Startup Suite): files the user chose
 * to load into every drawing. Only the definitions are kept at startup — any drawing changes the
 * file makes are thrown away, so opening a drawing never edits it.
 */

export const LISP_STARTUP_STORAGE_KEY = 'desk2d_lisp_startup_suite_v1';
const MAX_FILES = 20;
const MAX_TOTAL_CHARS = 256 * 1024;

export interface StartupLispFile {
  name: string;
  code: string;
}

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function defaultStorage(): StorageLike | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
  } catch {
    /* blocked */
  }
  return null;
}

export function readStartupLisp(storage: StorageLike | null = defaultStorage()): StartupLispFile[] {
  try {
    const raw = storage?.getItem(LISP_STARTUP_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: StartupLispFile[] = [];
    let total = 0;
    for (const f of parsed) {
      if (!f || typeof f !== 'object') continue;
      const name = typeof (f as StartupLispFile).name === 'string' ? (f as StartupLispFile).name.slice(0, 120) : '';
      const code = typeof (f as StartupLispFile).code === 'string' ? (f as StartupLispFile).code : '';
      if (!name || !code || total + code.length > MAX_TOTAL_CHARS || out.length >= MAX_FILES) continue;
      total += code.length;
      out.push({ name, code });
    }
    return out;
  } catch {
    return [];
  }
}

export function writeStartupLisp(files: StartupLispFile[], storage: StorageLike | null = defaultStorage()): { ok: boolean; files: StartupLispFile[]; error?: string } {
  const total = files.reduce((s, f) => s + f.code.length, 0);
  if (files.length > MAX_FILES) return { ok: false, files, error: `At most ${MAX_FILES} startup files.` };
  if (total > MAX_TOTAL_CHARS) return { ok: false, files, error: `Startup files may hold at most ${MAX_TOTAL_CHARS / 1024} KB in total.` };
  // No storage (private window, blocked site data): say so instead of pretending the file was saved.
  if (!storage) return { ok: false, files, error: 'This browser does not allow saving startup files (site data is blocked or private browsing is on).' };
  try {
    storage.setItem(LISP_STARTUP_STORAGE_KEY, JSON.stringify(files));
    return { ok: true, files };
  } catch {
    return { ok: false, files, error: 'This browser does not allow saving startup files.' };
  }
}

/** Add or replace a file (matched by name) in the startup suite. */
export function upsertStartupLisp(name: string, code: string, storage: StorageLike | null = defaultStorage()) {
  const files = readStartupLisp(storage).filter((f) => f.name.toLowerCase() !== name.toLowerCase());
  files.push({ name, code });
  return writeStartupLisp(files, storage);
}

export function removeStartupLisp(name: string, storage: StorageLike | null = defaultStorage()) {
  return writeStartupLisp(readStartupLisp(storage).filter((f) => f.name.toLowerCase() !== name.toLowerCase()), storage);
}

/**
 * Load the startup suite into a fresh LISP environment for `doc` without changing the drawing.
 * Returns the environment and the c:* commands that became available.
 */
export function loadStartupLisp(
  doc: CadDocument,
  files: StartupLispFile[] = readStartupLisp(),
): { env: Map<string, unknown>; commands: Record<string, string>; errors: string[] } {
  let env = new Map<string, unknown>();
  const commands: Record<string, string> = {};
  const errors: string[] = [];
  if (files.length === 0) return { env, commands, errors };
  // Only the definitions are kept, so top-level code runs against an empty model (cheap on large drawings).
  // Model Space too, so a file saved on a layout never trips the Paper Space guard and loses its definitions.
  const scratch: CadDocument = { ...doc, entities: [], activeSpace: 'model' };
  for (const f of files) {
    const res = runAutoLisp(f.code, scratch, env);
    if (res.error) {
      errors.push(`${f.name}: ${res.error}`);
      continue;
    }
    env = res.env as Map<string, unknown>;
    for (const c of res.registeredCommands) commands[c.toUpperCase()] = c;
  }
  return { env, commands, errors };
}
