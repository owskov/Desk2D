/**
 * Strictly local, zero-telemetry diagnostic ring-buffer, crash report builder,
 * and opt-in bug-report / feature-request metadata helpers.
 *
 * Privacy guarantee:
 * - Zero background network calls, zero cookies, zero drawing content or entity payloads in diagnostics.
 * - Extracts only allowlisted primitive error fields (never serializes arbitrary thrown objects).
 * - Scrubs local user directory paths, Windows drive paths, UNC paths, drawing filenames, and query/Bearer tokens.
 * - Reports are exported or submitted ONLY when the user explicitly clicks Download, Copy, or Send.
 */

import { trFmt, trUi, type AppLanguage } from './i18n';
import { CadDocument } from './types';
import { DefaultDrawingFormat } from './appPreferences';
import { downloadBlob } from './fileDownload';
import type { ClientIdentityDiagnostics } from './clientIdentity';

export type DiagnosticEventKind = 'error' | 'unhandledrejection' | 'react-boundary' | 'info';

export interface DiagnosticEvent {
  timestamp: string;
  kind: DiagnosticEventKind;
  message: string;
  detail?: string;
}

export interface LocalDiagnosticReport {
  schema: 'Desk2D-LocalDiagnostics-v1';
  timestamp: string;
  runtime: {
    userAgent: string;
    language: string;
    platform: string;
    online: boolean;
    viewport: { width: number; height: number; dpr: number } | null;
    isTauri: boolean;
  };
  /** One-line client ID (version, build, channel, Preview, Service Worker state) — see `clientIdentity.ts`. */
  client?: string;
  error: {
    name: string;
    message: string;
    code?: string;
    stack?: string;
    componentStack?: string;
  } | null;
  recentEvents: DiagnosticEvent[];
}

export const MAX_DIAGNOSTIC_EVENTS = 40;
const MAX_FIELD_CHARS = 4000;

const eventRing: DiagnosticEvent[] = [];
let clientLineProvider: (() => string) | null = null;
let globalHandlersInstalled = false;

/** Lets the app supply the one-line client ID for local crash reports without an import cycle. */
export function setDiagnosticClientLineProvider(provider: (() => string) | null): void {
  clientLineProvider = provider;
}

function readClientLine(): string | undefined {
  if (!clientLineProvider) return undefined;
  try {
    const line = truncateInline(String(clientLineProvider() ?? ''), 240);
    return line || undefined;
  } catch {
    return undefined;
  }
}
let uninstallGlobalHandlers: (() => void) | null = null;

/**
 * Scrub personal filesystem paths (Windows single/double-escaped/forward, Unix, UNC, drive paths)
 * and sensitive query/Bearer tokens from diagnostic text.
 */
export function sanitizeDiagnosticText(raw: string, maxChars = MAX_FIELD_CHARS): string {
  if (!raw) return '';
  let text = String(raw);
  // Pre-cap gigantic crash payloads well above maxChars so regex scrubbing never stalls the UI thread
  const preCap = Math.max(maxChars * 4, 16_000);
  if (text.length > preCap) {
    text = text.slice(0, preCap);
  }
  // Path segment helpers:
  // - Allow spaces & balanced `(...)` in usernames and intermediate directories when followed by a path separator
  // - Allow spaces & balanced `(...)` in final CAD filenames ending with a drawing extension
  // - Exclude `,;()[]{}` from generic non-CAD terminal segments so suffixes like `(status ok/warn)` remain intact
  // Windows user profiles (allows spaces, balanced `(...)`, and company-name commas in usernames, subdirs, and CAD filenames)
  text = text.replace(
    /[A-Za-z]:(?:\\\\|\\|\/)Users(?:\\\\|\\|\/)(?:(?:[^\r\n\t"'`<>|\\/:,;()[\]{}]|\([^()\r\n\t/\\]{1,80}\)|,(?![ \t]+(?:[A-Za-z]:|\\\\|\/|file:))){0,120}(?:[^\s"'`<>|\\/:;()[\]{}]|\([^()\r\n\t/\\]{1,80}\))(?=(?:\\\\|\\|\/))|[^\\/\s"'`<>|,;()[\]{}]+)(?:(?:\\\\|\\|\/)(?:(?:[^\r\n\t"'`<>|\\/:,;()[\]{}]|\([^()\r\n\t/\\]{1,80}\)|,(?![ \t]+(?:[A-Za-z]:|\\\\|\/|file:))){0,120}(?:[^\s"'`<>|\\/:;()[\]{}]|\([^()\r\n\t/\\]{1,80}\))(?=(?:\\\\|\\|\/))|(?:[^\r\n\t"'`<>|\\/:,;()[\]{}]|\([^()\r\n\t/\\]{1,80}\)|,(?![ \t]+(?:[A-Za-z]:|\\\\|\/|file:))){1,160}\.(?:dwg|dxf|f2d|dwt|dws|bak|pdf|svg)\b|[^\s"'`<>|\\/:,;()[\]{}]+))*/gi,
    '<USER_DIR>',
  );
  // Unix / macOS user home directories
  text = text.replace(
    /(^|[\s("'`:=,/])\/(?:Users|home)\/(?:(?:[^\r\n\t"'`<>|/:,;()[\]{}]|\([^()\r\n\t/\\]{1,80}\)|,(?![ \t]+(?:[A-Za-z]:|\\\\|\/|file:))){0,120}(?:[^\s"'`<>|/:;()[\]{}]|\([^()\r\n\t/\\]{1,80}\))(?=\/)|[^\\/\s"'`<>|,;()[\]{}]+)(?:\/(?:(?:[^\r\n\t"'`<>|/:,;()[\]{}]|\([^()\r\n\t/\\]{1,80}\)|,(?![ \t]+(?:[A-Za-z]:|\\\\|\/|file:))){0,120}(?:[^\s"'`<>|/:;()[\]{}]|\([^()\r\n\t/\\]{1,80}\))(?=\/)|(?:[^\r\n\t"'`<>|/:,;()[\]{}]|\([^()\r\n\t/\\]{1,80}\)|,(?![ \t]+(?:[A-Za-z]:|\\\\|\/|file:))){1,160}\.(?:dwg|dxf|f2d|dwt|dws|bak|pdf|svg)\b|[^\s"'`<>|/:,;()[\]{}]+))*/g,
    '$1<USER_DIR>',
  );
  // Remaining Windows drive-letter local paths (must run BEFORE UNC so JSON-escaped `E:\\Dir\\...` is never split as UNC)
  text = text.replace(
    /(^|[\s("'`:=,/])([A-Za-z]:(?:\\\\|\\|\/)(?:(?:[^\r\n\t"'`<>|\\/:,;()[\]{}]|\([^()\r\n\t/\\]{1,80}\)|,(?![ \t]+(?:[A-Za-z]:|\\\\|\/|file:))){0,120}(?:[^\s"'`<>|\\/:;()[\]{}]|\([^()\r\n\t/\\]{1,80}\))(?=(?:\\\\|\\|\/))|(?:[^\r\n\t"'`<>|\\/:,;()[\]{}]|\([^()\r\n\t/\\]{1,80}\)|,(?![ \t]+(?:[A-Za-z]:|\\\\|\/|file:))){1,160}\.(?:dwg|dxf|f2d|dwt|dws|bak|pdf|svg)\b|[^\s"'`<>|\\/:,;()[\]{}]+)(?:(?:\\\\|\\|\/)(?:(?:[^\r\n\t"'`<>|\\/:,;()[\]{}]|\([^()\r\n\t/\\]{1,80}\)|,(?![ \t]+(?:[A-Za-z]:|\\\\|\/|file:))){0,120}(?:[^\s"'`<>|\\/:;()[\]{}]|\([^()\r\n\t/\\]{1,80}\))(?=(?:\\\\|\\|\/))|(?:[^\r\n\t"'`<>|\\/:,;()[\]{}]|\([^()\r\n\t/\\]{1,80}\)|,(?![ \t]+(?:[A-Za-z]:|\\\\|\/|file:))){1,160}\.(?:dwg|dxf|f2d|dwt|dws|bak|pdf|svg)\b|[^\s"'`<>|\\/:,;()[\]{}]+))*)/g,
    '$1<LOCAL_PATH>',
  );
  // Windows UNC shares (\\server\share\... or JSON-escaped \\\\server\\share\\..., allowing spaced/parenthesized/comma share names)
  text = text.replace(
    /(^|[\s("'`:=,/])(?:\\\\){1,2}[^\\/\s"'`<>|,;()[\]{}]+(?:\\\\|\\)(?:(?:[^\r\n\t"'`<>|\\/:,;()[\]{}]|\([^()\r\n\t/\\]{1,80}\)|,(?![ \t]+(?:[A-Za-z]:|\\\\|\/|file:))){0,120}(?:[^\s"'`<>|\\/:;()[\]{}]|\([^()\r\n\t/\\]{1,80}\))(?=(?:\\\\|\\))|[^\\/\s"'`<>|,;()[\]{}]+)(?:(?:\\\\|\\)(?:(?:[^\r\n\t"'`<>|\\/:,;()[\]{}]|\([^()\r\n\t/\\]{1,80}\)|,(?![ \t]+(?:[A-Za-z]:|\\\\|\/|file:))){0,120}(?:[^\s"'`<>|\\/:;()[\]{}]|\([^()\r\n\t/\\]{1,80}\))(?=(?:\\\\|\\))|(?:[^\r\n\t"'`<>|\\/:,;()[\]{}]|\([^()\r\n\t/\\]{1,80}\)|,(?![ \t]+(?:[A-Za-z]:|\\\\|\/|file:))){1,160}\.(?:dwg|dxf|f2d|dwt|dws|bak|pdf|svg)\b|[^\s"'`<>|\\/:,;()[\]{}]+))*/g,
    '$1<UNC_SHARE>',
  );
  // Non-home Unix filesystem mount paths (e.g. /mnt/Client (2026)/Example Design, Inc/Floor Plan (Rev 2).dwg)
  text = text.replace(
    /(^|[\s("'`:=,])\/(?:mnt|media|Volumes|srv|opt|tmp|var|data|projects|private|run)\/(?:(?:[^\r\n\t"'`<>|/:,;()[\]{}]|\([^()\r\n\t/\\]{1,80}\)|,(?![ \t]+(?:[A-Za-z]:|\\\\|\/|file:))){0,120}(?:[^\s"'`<>|/:;()[\]{}]|\([^()\r\n\t/\\]{1,80}\))(?=\/)|(?:[^\r\n\t"'`<>|/:,;()[\]{}]|\([^()\r\n\t/\\]{1,80}\)|,(?![ \t]+(?:[A-Za-z]:|\\\\|\/|file:))){1,160}\.(?:dwg|dxf|f2d|dwt|dws|bak|pdf|svg)\b|[^\s"'`<>|/:,;()[\]{}]+)(?:\/(?:(?:[^\r\n\t"'`<>|/:,;()[\]{}]|\([^()\r\n\t/\\]{1,80}\)|,(?![ \t]+(?:[A-Za-z]:|\\\\|\/|file:))){0,120}(?:[^\s"'`<>|/:;()[\]{}]|\([^()\r\n\t/\\]{1,80}\))(?=\/)|(?:[^\r\n\t"'`<>|/:,;()[\]{}]|\([^()\r\n\t/\\]{1,80}\)|,(?![ \t]+(?:[A-Za-z]:|\\\\|\/|file:))){1,160}\.(?:dwg|dxf|f2d|dwt|dws|bak|pdf|svg)\b|[^\s"'`<>|/:,;()[\]{}]+))*/g,
    '$1<LOCAL_PATH>',
  );
  // Scrub quoted drawing/document filenames (including names containing spaces or parentheses)
  text = text.replace(
    /(["'`])([^"'`\r\n]{1,240}\.(?:dwg|dxf|f2d|dwt|dws|bak|pdf|svg))\1/gi,
    '$1<DRAWING_FILE>$1',
  );
  // Scrub standalone unquoted drawing/document filenames (multi-word, interior prepositions/punctuation including
  // company-name commas like `Example Design, Inc. Floor Plan.dwg`, and multiple parenthesized tags; bounded token
  // lengths and disjoint leading delimiters keep runtime strictly linear on adversarial input)
  text = text.replace(
    /(^|[\s("'`:=,/\\[{])(?:(?:(?!(?:failed|error|corrupt|unable|crash|crashed|broken|open|opening|read|reading|load|loading|save|saving|import|importing|export|exporting|parse|parsing|in|at|on|to|of|for|from|with|when|while|the|a|an|file|path|check)\b)[^\s/\\"'`<>|:;,=()[\]{}]{1,128}(?:,[^\s/\\"'`<>|:;,=()[\]{}]{0,64})?|\([^()\r\n\t/\\]{1,80}\))(?:[ \t]+(?:[^\s/\\"'`<>|:;,=()[\]{}]{1,128}(?:,[^\s/\\"'`<>|:;,=()[\]{}]{0,64})?|\([^()\r\n\t/\\]{1,80}\))){0,8}(?:\([^()\r\n\t/\\]{1,80}\))?)\.(?:dwg|dxf|f2d|dwt|dws|bak|pdf|svg)\b/gi,
    '$1<DRAWING_FILE>',
  );
  // Strip query-string secrets/tokens (e.g. ?token=..., &openToken=...)
  text = text.replace(/([?&](?:token|openToken|api_?key|secret|auth)=)[^&\s"'`<>]+/gi, '$1<REDACTED>');
  // Strip Authorization / Bearer tokens if ever embedded in error messages
  text = text.replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1<REDACTED>');
  if (text.length > maxChars) {
    text = `${text.slice(0, Math.max(0, maxChars - 1))}…`;
  }
  return text;
}

export function recordDiagnosticEvent(
  kind: DiagnosticEventKind,
  message: string,
  detail?: string,
): DiagnosticEvent {
  const entry: DiagnosticEvent = {
    timestamp: new Date().toISOString(),
    kind,
    message: sanitizeDiagnosticText(message, 1000),
    ...(detail ? { detail: sanitizeDiagnosticText(detail, 2000) } : {}),
  };
  eventRing.push(entry);
  if (eventRing.length > MAX_DIAGNOSTIC_EVENTS) {
    eventRing.splice(0, eventRing.length - MAX_DIAGNOSTIC_EVENTS);
  }
  if (kind === 'error' || kind === 'unhandledrejection' || kind === 'react-boundary') {
    const mappedSource: DiagnosticErrorSource =
      kind === 'unhandledrejection' ? 'promise' : kind === 'error' ? 'window' : 'app';
    recordDiagnosticError(mappedSource, entry.message, entry.detail);
  }
  return entry;
}

export function getDiagnosticEvents(): readonly DiagnosticEvent[] {
  return eventRing.slice();
}

export function clearDiagnosticEvents(): void {
  eventRing.length = 0;
}

/**
 * Extract ONLY allowlisted primitive error metadata. Never JSON-serializes arbitrary objects
 * so a thrown drawing/document object can never leak into a diagnostic export.
 */
function normalizeUnknownError(err: unknown): {
  name: string;
  message: string;
  code?: string;
  stack?: string;
} {
  if (err instanceof Error) {
    const rawCode = (err as { code?: unknown }).code;
    const code =
      typeof rawCode === 'string' || typeof rawCode === 'number'
        ? sanitizeDiagnosticText(String(rawCode), 64)
        : undefined;
    return {
      name: sanitizeDiagnosticText(err.name || 'Error', 120),
      message: sanitizeDiagnosticText(err.message || err.name || 'Error', 1500),
      ...(code ? { code } : {}),
      ...(err.stack ? { stack: sanitizeDiagnosticText(err.stack, MAX_FIELD_CHARS) } : {}),
    };
  }
  if (typeof err === 'string') {
    const msg = sanitizeDiagnosticText(err, 1500);
    return { name: 'Error', message: msg || 'Empty error string thrown' };
  }
  if (typeof err === 'number' || typeof err === 'boolean') {
    return { name: 'Error', message: `Primitive error thrown (${String(err)})` };
  }
  if (err && typeof err === 'object') {
    const rec = err as Record<string, unknown>;
    const name =
      typeof rec.name === 'string' && rec.name.trim()
        ? sanitizeDiagnosticText(rec.name, 120)
        : 'Error';
    const message =
      typeof rec.message === 'string' && rec.message.trim()
        ? sanitizeDiagnosticText(rec.message, 1500)
        : 'Non-Error object thrown';
    const code =
      typeof rec.code === 'string' || typeof rec.code === 'number'
        ? sanitizeDiagnosticText(String(rec.code), 64)
        : undefined;
    const stack =
      typeof rec.stack === 'string' && rec.stack.trim()
        ? sanitizeDiagnosticText(rec.stack, MAX_FIELD_CHARS)
        : undefined;
    return {
      name,
      message,
      ...(code ? { code } : {}),
      ...(stack ? { stack } : {}),
    };
  }
  return { name: 'Error', message: 'Unknown error thrown' };
}

/**
 * Install idempotent global browser error/rejection handlers into the local in-memory ring-buffer.
 * Returns a teardown function.
 */
export function installGlobalDiagnosticHandlers(): () => void {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
    return () => {};
  }
  if (globalHandlersInstalled && uninstallGlobalHandlers) {
    return uninstallGlobalHandlers;
  }

  const onError = (ev: ErrorEvent): void => {
    const info =
      ev.error !== undefined && ev.error !== null
        ? normalizeUnknownError(ev.error)
        : { name: 'Error', message: sanitizeDiagnosticText(ev.message || 'Uncaught window error', 1500) };
    const detail =
      info.stack ??
      (ev.filename ? `${ev.filename}:${ev.lineno}:${ev.colno}` : undefined);
    recordDiagnosticEvent('error', info.message, detail);
  };

  const onUnhandledRejection = (ev: PromiseRejectionEvent): void => {
    const info = normalizeUnknownError(ev.reason);
    recordDiagnosticEvent('unhandledrejection', `${info.name}: ${info.message}`, info.stack);
  };

  window.addEventListener('error', onError);
  window.addEventListener('unhandledrejection', onUnhandledRejection);
  globalHandlersInstalled = true;
  uninstallGlobalHandlers = () => {
    window.removeEventListener('error', onError);
    window.removeEventListener('unhandledrejection', onUnhandledRejection);
    globalHandlersInstalled = false;
    uninstallGlobalHandlers = null;
  };
  return uninstallGlobalHandlers;
}

export function buildLocalDiagnosticReport(
  err?: unknown,
  componentStack?: string,
): LocalDiagnosticReport {
  const hasWindow = typeof window !== 'undefined';
  const hasNav = typeof navigator !== 'undefined';
  const errorInfo = err !== undefined && err !== null ? normalizeUnknownError(err) : null;
  const sanitizedCompStack = componentStack
    ? sanitizeDiagnosticText(componentStack, MAX_FIELD_CHARS)
    : undefined;
  const clientLine = readClientLine();

  return {
    schema: 'Desk2D-LocalDiagnostics-v1',
    timestamp: new Date().toISOString(),
    runtime: {
      userAgent: hasNav ? sanitizeDiagnosticText(navigator.userAgent || '', 400) : 'non-browser',
      language: hasNav ? String(navigator.language || '') : '',
      platform: hasNav ? String(navigator.platform || '') : '',
      online: hasNav && typeof navigator.onLine === 'boolean' ? navigator.onLine : false,
      viewport: hasWindow
        ? {
            width: Number(window.innerWidth) || 0,
            height: Number(window.innerHeight) || 0,
            dpr: Number(window.devicePixelRatio) || 1,
          }
        : null,
      isTauri: hasWindow && '__TAURI_INTERNALS__' in window,
    },
    ...(clientLine ? { client: clientLine } : {}),
    error: errorInfo
      ? {
          ...errorInfo,
          ...(sanitizedCompStack ? { componentStack: sanitizedCompStack } : {}),
        }
      : null,
    recentEvents: eventRing.slice(-MAX_DIAGNOSTIC_EVENTS),
  };
}

export function downloadLocalDiagnosticReport(
  err?: unknown,
  componentStack?: string,
): boolean {
  if (typeof document === 'undefined' || typeof URL === 'undefined' || typeof Blob === 'undefined') {
    return false;
  }
  try {
    const report = buildLocalDiagnosticReport(err, componentStack);
    const json = JSON.stringify(report, null, 2);
    const stamp = report.timestamp.replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    downloadBlob(blob, `Desk2D-diagnostics-${stamp}.json`);
    return true;
  } catch {
    return false;
  }
}

export async function copyLocalDiagnosticReport(
  err?: unknown,
  componentStack?: string,
): Promise<boolean> {
  const report = buildLocalDiagnosticReport(err, componentStack);
  const text = JSON.stringify(report, null, 2);
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to legacy textarea copy (e.g. non-HTTPS intranet hosts)
    }
  }
  if (typeof document !== 'undefined' && typeof document.execCommand === 'function') {
    let ta: HTMLTextAreaElement | null = null;
    try {
      ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      return document.execCommand('copy');
    } catch {
      return false;
    } finally {
      if (ta && ta.parentNode) ta.parentNode.removeChild(ta);
    }
  }
  return false;
}

// ==================== IN-APP BUG REPORT & FEATURE REQUEST DIAGNOSTICS ====================

export type FeedbackKind = 'bug' | 'feature';

export type BugCategory =
  | 'dwg-dxf-import'
  | 'export-pdf'
  | 'drawing-editing'
  | 'snap-selection'
  | 'performance'
  | 'ui-crash'
  | 'other';

export type FeatureCategory =
  | 'cad-command'
  | 'file-format'
  | 'cnc-laser-cam'
  | 'parametric-blocks'
  | 'ui-shortcuts'
  | 'other';

export type FeedbackCategory = BugCategory | FeatureCategory;

export interface FeedbackCategoryOption {
  id: FeedbackCategory;
  label: string;
}

export const BUG_CATEGORIES: FeedbackCategoryOption[] = [
  { id: 'dwg-dxf-import', label: 'DWG / DXF Import' },
  { id: 'export-pdf', label: 'Export / PDF / Save' },
  { id: 'drawing-editing', label: 'Drawing / Editing' },
  { id: 'snap-selection', label: 'Snap / Selection' },
  { id: 'performance', label: 'Performance / Freeze' },
  { id: 'ui-crash', label: 'UI / Crash' },
  { id: 'other', label: 'Other' },
];

export const FEATURE_CATEGORIES: FeedbackCategoryOption[] = [
  { id: 'cad-command', label: 'CAD Command / Tool' },
  { id: 'file-format', label: 'File Format (DWG/DXF/PDF)' },
  { id: 'cnc-laser-cam', label: 'CNC / Laser / CAM' },
  { id: 'parametric-blocks', label: 'Parametric / Blocks' },
  { id: 'ui-shortcuts', label: 'UI / Shortcuts' },
  { id: 'other', label: 'Other' },
];

export type DiagnosticErrorSource = 'window' | 'promise' | 'import' | 'export' | 'command' | 'app';

export interface DiagnosticErrorEntry {
  ts: string;
  source: DiagnosticErrorSource;
  message: string;
  detail?: string;
}

export interface DiagnosticCommandEntry {
  ts: string;
  command: string;
  outcome?: string;
}

export interface CapturedSourceFile {
  name: string;
  size: number;
  mimeType: string;
  capturedAt: string;
  /** Raw bytes kept in memory only when size <= MAX_CAPTURED_SOURCE_BYTES */
  bytes: Uint8Array | null;
  truncatedReason?: string;
  /** Why `bytes` is null, for localized UI wording ('too-large' at capture, 'memory-budget' when released later). */
  unavailableReason?: 'too-large' | 'memory-budget';
  /** 'split-from': this tab is a part split out of the opened file (not the same drawing). */
  relation?: 'split-from';
}

export interface DiagnosticSnapshot {
  schemaVersion: 1;
  capturedAt: string;
  app: {
    name: 'Desk2D';
    version: string;
    buildProfile: 'v1-clean' | 'desktop-agent' | 'v2-ai';
    runtime: 'tauri' | 'desktop-loopback' | 'web' | 'unknown';
    /** One-line client ID and its fields (no personal data) — see `clientIdentity.ts`. */
    client?: ClientIdentityDiagnostics;
  };
  environment: {
    userAgent: string;
    platform: string;
    language: string;
    screen: string;
    viewport: string;
    dpr: number;
    theme: 'dark' | 'light';
    hardwareConcurrency: number | null;
    deviceMemoryGb: number | null;
  };
  document: {
    units: string;
    activeSpace: 'model' | 'paper';
    layoutCount: number;
    layerCount: number;
    blockCount: number;
    entityCount: number;
    entityCountsByType: Record<string, number>;
    selectedCount: number;
    constraintCount: number;
    parameterCount: number;
    xrefCount: number;
    imageCount: number;
    undoDepth: number;
    redoDepth: number;
    defaultSaveFormat: DefaultDrawingFormat;
    activeCommand: string | null;
    sourceFile?: {
      ext: string;
      sizeBytes: number;
    };
  };
  recentCommands: DiagnosticCommandEntry[];
  recentErrors: DiagnosticErrorEntry[];
  /** Which tool dialog the report was opened from (UI metadata only — never drawing content). */
  uiContext?: FeedbackToolContext;
}

/**
 * Privacy-safe context for a report opened from a tool's own Feedback button (e.g. Split Parts).
 * Only a stable tool id and its visible UI name — never file names, drawing text or geometry.
 */
export interface FeedbackToolContext {
  toolId: string;
  toolLabel: string;
}

const MAX_TOOL_ID_CHARS = 48;
const MAX_TOOL_LABEL_CHARS = 60;

/** Normalise a tool context to a short, safe id + label; returns null when nothing usable remains. */
export function sanitizeFeedbackToolContext(ctx: Partial<FeedbackToolContext> | null | undefined): FeedbackToolContext | null {
  if (!ctx) return null;
  const toolId = String(ctx.toolId ?? '')
    .replace(/[^A-Za-z0-9:_-]/g, '')
    .slice(0, MAX_TOOL_ID_CHARS);
  // Strip control/format characters and markdown-significant brackets, then collapse whitespace.
  const toolLabel = truncateInline(
    String(ctx.toolLabel ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e`<>[\]]/g, ' '),
    MAX_TOOL_LABEL_CHARS,
  );
  if (!toolId || !toolLabel) return null;
  return { toolId, toolLabel };
}

/** Report title for a tool-context report: "<Tool>: <derived title>" (bounded like other titles). */
export function formatContextualFeedbackTitle(context: FeedbackToolContext | null | undefined, baseTitle: string): string {
  const safe = sanitizeFeedbackToolContext(context);
  const base = truncateInline(baseTitle, 90);
  if (!safe) return base;
  return truncateInline(`${safe.toolLabel}: ${base}`, 90);
}

export interface FeedbackReportMeta {
  kind: FeedbackKind;
  category: FeedbackCategory;
  title: string;
  description: string;
  contactEmail?: string;
  source: 'in-app' | 'website';
  includeDiagnostics: boolean;
  attachedFiles: Array<{ name: string; size: number; kind: 'current-drawing' | 'original-file' | 'screenshot' | 'extra' | 'bundle' }>;
  createdAt: string;
  /** Set when the report was opened from a tool's Feedback button. */
  context?: FeedbackToolContext;
}

export interface FeedbackSubmitResult {
  ok: boolean;
  id?: string;
  delivered?: string[];
  partial?: boolean;
  warning?: string;
  error?: string;
  fallbackRequired?: boolean;
  status?: number;
}

export const MAX_CAPTURED_SOURCE_BYTES = 12 * 1024 * 1024; // 12 MiB in-memory cap
export const MAX_FEEDBACK_UPLOAD_BYTES = 14 * 1024 * 1024; // 14 MiB total payload cap (Cloudflare Free Tier friendly)
const MAX_ERROR_BUFFER = 25;
const MAX_COMMAND_BUFFER = 25;

let errorBuffer: DiagnosticErrorEntry[] = [];
let commandBuffer: DiagnosticCommandEntry[] = [];

function truncateInline(raw: string, maxLen: number): string {
  const cleaned = String(raw ?? '').replace(/\s+/g, ' ').trim();
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 1)}…` : cleaned;
}

/**
 * Scrub local OS paths, UNC shares, drawing filenames, and secrets from diagnostic text
 * using the hardened 7-rule PII scrubber in `sanitizeDiagnosticText`.
 */
export function redactLocalPaths(raw: string): string {
  return sanitizeDiagnosticText(String(raw ?? ''), MAX_FIELD_CHARS);
}

export type DiagnosticErrorListener = (entry: DiagnosticErrorEntry) => void;

const errorListeners = new Set<DiagnosticErrorListener>();

/**
 * Subscribe to newly recorded diagnostic errors (in-memory only — nothing is sent anywhere).
 * Used by the UI to *offer* a user-confirmed error report. Returns an unsubscribe function.
 */
export function subscribeDiagnosticErrors(listener: DiagnosticErrorListener): () => void {
  errorListeners.add(listener);
  return () => {
    errorListeners.delete(listener);
  };
}

export function recordDiagnosticError(source: DiagnosticErrorSource, message: string, detail?: string, options?: { handled: boolean }): void {
  const entry: DiagnosticErrorEntry = {
    ts: new Date().toISOString(),
    source,
    message: truncateInline(redactLocalPaths(message), 240),
    ...(detail ? { detail: truncateInline(redactLocalPaths(detail), 300) } : {}),
  };
  errorBuffer.push(entry);
  if (errorBuffer.length > MAX_ERROR_BUFFER) {
    errorBuffer = errorBuffer.slice(errorBuffer.length - MAX_ERROR_BUFFER);
  }
  // A handled error already has recovery instructions and a link to Feedback.
  if (options?.handled) return;
  for (const listener of Array.from(errorListeners)) {
    try {
      listener(entry);
    } catch {
      // A faulty listener must never break error recording (or recurse into it).
    }
  }
}

/** Error sources worth offering a report for (unexpected failures, not user input mistakes). */
const REPORTABLE_ERROR_SOURCES: ReadonlySet<DiagnosticErrorSource> = new Set([
  'window',
  'promise',
  'app',
  'import',
  'export',
]);

/** Well-known harmless browser noise that must never trigger a report prompt. */
const BENIGN_ERROR_PATTERNS: readonly RegExp[] = [
  /ResizeObserver loop (?:limit exceeded|completed with undelivered notifications)/i,
  /^Script error\.?$/i,
  /AbortError/i,
  /The (?:user|operation) (?:aborted|was aborted)/i,
];

export function isReportableDiagnosticError(entry: Pick<DiagnosticErrorEntry, 'source' | 'message'>): boolean {
  if (!REPORTABLE_ERROR_SOURCES.has(entry.source)) return false;
  const msg = String(entry.message ?? '').trim();
  if (!msg) return false;
  return !BENIGN_ERROR_PATTERNS.some((re) => re.test(msg));
}

export const ERROR_REPORT_PROMPT_COOLDOWN_MS = 10 * 60 * 1000;

export interface ErrorReportPromptGate {
  /** Returns true when the UI may offer a report for this error now (and records the offer). */
  offer(entry: Pick<DiagnosticErrorEntry, 'source' | 'message'>, nowMs?: number): boolean;
  /** User chose "Don't ask again" — suppress offers for the rest of this session. */
  suppressForSession(): void;
  isSuppressed(): boolean;
}

/**
 * Pure, session-scoped throttle for the "Send error report?" offer:
 * - only reportable errors, never benign noise,
 * - at most one offer per cooldown window (no prompt storms from error loops),
 * - fully suppressible for the session. Nothing is persisted.
 */
export function createErrorReportPromptGate(cooldownMs = ERROR_REPORT_PROMPT_COOLDOWN_MS): ErrorReportPromptGate {
  let lastOfferAt = Number.NEGATIVE_INFINITY;
  let suppressed = false;
  return {
    offer(entry, nowMs = Date.now()) {
      if (suppressed || !isReportableDiagnosticError(entry)) return false;
      if (nowMs - lastOfferAt < cooldownMs) return false;
      lastOfferAt = nowMs;
      return true;
    },
    suppressForSession() {
      suppressed = true;
    },
    isSuppressed() {
      return suppressed;
    },
  };
}

/** Prefilled, editable description for a report started from the error prompt. */
export function buildErrorReportDescription(
  entry: Pick<DiagnosticErrorEntry, 'source' | 'message'>,
  lang: AppLanguage = 'en',
): string {
  const detail = truncateInline(redactLocalPaths(entry.message), 200);
  if (lang === 'da') {
    const where = entry.source === 'import' ? 'ved åbning eller import'
      : entry.source === 'export' ? 'ved gemning eller eksport' : 'i programmet';
    return `Der opstod en fejl ${where}: ${detail.replace(/^Error opening /, 'Kunne ikke åbne ')}\n\nDet gjorde jeg: `;
  }
  // Other UI languages (#252): the same English sentences, translated through the locale catalogs.
  const what = entry.source === 'import'
    ? trFmt('An error occurred while opening/importing a file: {v0}', { v0: detail }, lang)
    : entry.source === 'export'
      ? trFmt('An error occurred while saving/exporting: {v0}', { v0: detail }, lang)
      : trFmt('An error occurred unexpectedly: {v0}', { v0: detail }, lang);
  return what + '\n\n' + trUi('What I was doing:', lang) + ' ';
}

export function recordDiagnosticCommand(command: string, outcome?: string): void {
  const cmd = truncateInline(command.toUpperCase(), 48);
  if (!cmd) return;
  const entry: DiagnosticCommandEntry = {
    ts: new Date().toISOString(),
    command: cmd,
    ...(outcome ? { outcome: truncateInline(redactLocalPaths(outcome), 120) } : {}),
  };
  commandBuffer.push(entry);
  if (commandBuffer.length > MAX_COMMAND_BUFFER) {
    commandBuffer = commandBuffer.slice(commandBuffer.length - MAX_COMMAND_BUFFER);
  }
}

export function getDiagnosticErrors(): DiagnosticErrorEntry[] {
  return [...errorBuffer];
}

export function getDiagnosticCommands(): DiagnosticCommandEntry[] {
  return [...commandBuffer];
}

export function resetDiagnosticsForTests(): void {
  errorBuffer = [];
  commandBuffer = [];
  errorListeners.clear();
  clearDiagnosticEvents();
}

export function installGlobalDiagnosticHooks(): void {
  installGlobalDiagnosticHandlers();
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function sanitizeAttachmentFilename(raw: string, fallback = 'attachment.bin'): string {
  const base = String(raw || '').split(/[\\/]/).pop() || fallback;
  const safe = base.replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^\.+/, '').slice(0, 96);
  return safe || fallback;
}

export function deriveReportTitle(kind: FeedbackKind, category: FeedbackCategory, description: string, customTitle?: string): string {
  const trimmedCustom = String(customTitle ?? '').trim();
  if (trimmedCustom) return truncateInline(trimmedCustom, 90);
  const firstLine = String(description ?? '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.length > 0);
  if (firstLine) {
    const firstSentence = firstLine.split(/(?<=[.!?])\s+/)[0] || firstLine;
    return truncateInline(firstSentence, 84);
  }
  const catList = kind === 'bug' ? BUG_CATEGORIES : FEATURE_CATEGORIES;
  const catLabel = catList.find((c) => c.id === category)?.label ?? category;
  return kind === 'bug' ? `${catLabel} bug report` : `${catLabel} feature request`;
}

export function detectRuntimeMode(): DiagnosticSnapshot['app']['runtime'] {
  if (typeof window === 'undefined') return 'unknown';
  const w = window as unknown as { __TAURI_INTERNALS__?: unknown };
  const host = window.location?.hostname || '';
  const protocol = window.location?.protocol || '';
  if (w.__TAURI_INTERNALS__ || protocol === 'tauri:' || host === 'tauri.localhost') return 'tauri';
  if (host === '127.0.0.1' || host === 'localhost') return 'desktop-loopback';
  return 'web';
}

export function collectDiagnosticSnapshot(opts: {
  doc: CadDocument;
  selectedCount: number;
  undoDepth: number;
  redoDepth: number;
  theme: 'dark' | 'light';
  defaultSaveFormat: DefaultDrawingFormat;
  activeCommand: string | null;
  sourceFile?: CapturedSourceFile | null;
  uiContext?: FeedbackToolContext | null;
  client?: ClientIdentityDiagnostics | null;
}): DiagnosticSnapshot {
  const { doc, selectedCount, undoDepth, redoDepth, theme, defaultSaveFormat, activeCommand, sourceFile } = opts;
  const uiContext = sanitizeFeedbackToolContext(opts.uiContext);
  const entityCountsByType: Record<string, number> = {};
  let xrefCount = 0;
  let imageCount = 0;
  for (const e of doc.entities) {
    entityCountsByType[e.type] = (entityCountsByType[e.type] || 0) + 1;
    if (e.type === 'xref') xrefCount++;
    if (e.type === 'image') imageCount++;
  }

  const version = typeof __FREE2DCAD_APP_VERSION__ !== 'undefined' ? __FREE2DCAD_APP_VERSION__ : '1.0.0';
  const enableAi = typeof __FREE2DCAD_ENABLE_AI__ !== 'undefined' ? __FREE2DCAD_ENABLE_AI__ : false;
  const nav = typeof navigator !== 'undefined' ? navigator : null;
  const win = typeof window !== 'undefined' ? window : null;
  const scr = typeof screen !== 'undefined' ? screen : null;
  const navMem = nav as (Navigator & { deviceMemory?: number }) | null;

  const sourceExt = sourceFile?.name?.includes('.')
    ? `.${sourceFile.name.split('.').pop()?.toLowerCase()}`
    : undefined;

  return {
    schemaVersion: 1,
    capturedAt: new Date().toISOString(),
    app: {
      name: 'Desk2D',
      version,
      buildProfile: enableAi ? 'v2-ai' : typeof __DESK2D_ENABLE_MCP__ !== 'undefined' && __DESK2D_ENABLE_MCP__ ? 'desktop-agent' : 'v1-clean',
      runtime: detectRuntimeMode(),
      ...(opts.client ? { client: opts.client } : {}),
    },
    environment: {
      userAgent: nav?.userAgent ? truncateInline(sanitizeDiagnosticText(nav.userAgent, 400), 220) : 'unknown',
      platform: nav?.platform || 'unknown',
      language: nav?.language || 'unknown',
      screen: scr ? `${scr.width}x${scr.height}` : 'unknown',
      viewport: win ? `${win.innerWidth}x${win.innerHeight}` : 'unknown',
      dpr: win?.devicePixelRatio ?? 1,
      theme,
      hardwareConcurrency: typeof nav?.hardwareConcurrency === 'number' ? nav.hardwareConcurrency : null,
      deviceMemoryGb: typeof navMem?.deviceMemory === 'number' ? navMem.deviceMemory : null,
    },
    document: {
      units: doc.settings.units,
      activeSpace: doc.activeSpace === 'model' ? 'model' : 'paper',
      layoutCount: doc.layouts.length,
      layerCount: doc.layers.length,
      blockCount: Object.keys(doc.blocks).length,
      entityCount: doc.entities.length,
      entityCountsByType,
      selectedCount,
      constraintCount: doc.constraints?.length ?? 0,
      parameterCount: Object.keys(doc.parameters ?? {}).length,
      xrefCount,
      imageCount,
      undoDepth,
      redoDepth,
      defaultSaveFormat,
      activeCommand,
      ...(sourceFile && sourceExt ? { sourceFile: { ext: sourceExt, sizeBytes: sourceFile.size } } : {}),
    },
    recentCommands: getDiagnosticCommands(),
    recentErrors: getDiagnosticErrors(),
    ...(uiContext ? { uiContext } : {}),
  };
}

export function formatFeedbackSummaryMarkdown(
  meta: FeedbackReportMeta,
  diagnostics: DiagnosticSnapshot | null,
): string {
  const lines: string[] = [];
  const kindLabel = meta.kind === 'bug' ? 'Bug Report' : 'Feature Request';
  lines.push(`# [${kindLabel}] ${meta.title}`);
  lines.push('');
  lines.push(`- **Type:** ${meta.kind}`);
  lines.push(`- **Category:** ${meta.category}`);
  lines.push(`- **Source:** ${meta.source}`);
  const ctx = sanitizeFeedbackToolContext(meta.context);
  if (ctx) lines.push(`- **Opened from:** ${ctx.toolLabel} (\`${ctx.toolId}\`)`);
  lines.push(`- **Submitted:** ${meta.createdAt}`);
  if (meta.contactEmail) lines.push(`- **Contact:** ${meta.contactEmail}`);
  lines.push('');
  lines.push('## Description');
  lines.push(meta.description.trim() || '(No description provided)');
  lines.push('');

  if (meta.attachedFiles.length > 0) {
    lines.push('## Attached Files');
    for (const f of meta.attachedFiles) {
      lines.push(`- \`${f.name}\` (${formatBytes(f.size)}, ${f.kind})`);
    }
    lines.push('');
  }

  if (diagnostics) {
    lines.push('## Technical Diagnostics (Privacy-Safe Metadata)');
    lines.push(`- **Desk2D:** v${diagnostics.app.version} (${diagnostics.app.buildProfile}, ${diagnostics.app.runtime})`);
    if (diagnostics.app.client?.line) lines.push(`- **Client:** \`${truncateInline(diagnostics.app.client.line.replace(/`/g, "'"), 240)}\``);
    lines.push(`- **Environment:** ${diagnostics.environment.platform} · ${diagnostics.environment.viewport} @ ${diagnostics.environment.dpr}x · ${diagnostics.environment.theme} theme`);
    lines.push(`- **User-Agent:** ${diagnostics.environment.userAgent}`);
    lines.push(
      `- **Drawing:** ${diagnostics.document.entityCount} entities, ${diagnostics.document.layerCount} layers, ${diagnostics.document.blockCount} blocks, ${diagnostics.document.layoutCount} layouts (${diagnostics.document.units}, ${diagnostics.document.activeSpace} space)`,
    );
    if (diagnostics.document.sourceFile) {
      lines.push(
        `- **Opened Source Format:** ${diagnostics.document.sourceFile.ext} (${formatBytes(diagnostics.document.sourceFile.sizeBytes)})`,
      );
    }
    if (diagnostics.recentCommands.length > 0) {
      const cmds = diagnostics.recentCommands.slice(-10).map((c) => c.command).join(' → ');
      lines.push(`- **Recent Commands:** ${cmds}`);
    }
    if (diagnostics.recentErrors.length > 0) {
      lines.push('');
      lines.push('### Recent Errors / Warnings');
      for (const err of diagnostics.recentErrors.slice(-10)) {
        lines.push(`- \`${err.ts}\` [${err.source}] ${err.message}${err.detail ? ` (${err.detail})` : ''}`);
      }
    }
    lines.push('');
  }
  return lines.join('\n');
}

/**
 * Report metadata for the full-screen crash fallback ("Send Error Report"). Only used after an explicit
 * user click; pairs with `buildLocalDiagnosticReport` (already scrubbed, contains no drawing data).
 */
export function buildCrashReportMeta(report: LocalDiagnosticReport, nowIso = new Date().toISOString()): FeedbackReportMeta {
  const errName = report.error?.name || 'Error';
  const errMsg = truncateInline(report.error?.message || 'Unexpected application error', 600);
  const description = [
    'Crash report sent by the user from the Desk2D crash screen.',
    '',
    `Error: ${errName}: ${errMsg}`,
    `Runtime: ${report.runtime.isTauri ? 'desktop (Tauri)' : 'browser'} · ${truncateInline(report.runtime.platform, 40)} · ${truncateInline(report.runtime.language, 20)}`,
    ...(report.client ? [`Client: ${truncateInline(report.client, 240)}`] : []),
  ].join('\n');
  return {
    kind: 'bug',
    category: 'ui-crash',
    title: truncateInline(`Crash: ${errName}: ${errMsg}`, 84),
    description,
    source: 'in-app',
    includeDiagnostics: true,
    attachedFiles: [],
    createdAt: nowIso,
  };
}

export const DEFAULT_DESKTOP_FEEDBACK_ENDPOINT = 'https://desk2d.com/api/feedback';

function isPackagedTauriOrigin(): boolean {
  if (typeof window === 'undefined') return false;
  const protocol = window.location?.protocol || '';
  const host = window.location?.hostname || '';
  return protocol === 'tauri:' || host === 'tauri.localhost';
}

export function resolveFeedbackEndpoint(): string {
  const configured =
    typeof import.meta !== 'undefined' &&
    typeof (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env?.VITE_FEEDBACK_ENDPOINT === 'string'
      ? (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env?.VITE_FEEDBACK_ENDPOINT?.trim()
      : '';
  if (configured) return configured;
  if (isPackagedTauriOrigin()) return DEFAULT_DESKTOP_FEEDBACK_ENDPOINT;
  return '/api/feedback';
}

export async function submitFeedbackMultipart(opts: {
  endpoint?: string;
  meta: FeedbackReportMeta;
  /** Full snapshot from the feedback dialog, or the doc-free local crash report from the crash screen. */
  diagnostics: DiagnosticSnapshot | LocalDiagnosticReport | null;
  bundleZip?: { name: string; bytes: Uint8Array } | null;
  timeoutMs?: number;
  /** 'omit' sends no cookies at all (result feedback must carry no cookie or id). Default: browser default. */
  credentials?: RequestCredentials;
}): Promise<FeedbackSubmitResult> {
  const endpoint = opts.endpoint || resolveFeedbackEndpoint();
  const form = new FormData();
  form.append('kind', opts.meta.kind);
  form.append('category', opts.meta.category);
  form.append('title', opts.meta.title);
  form.append('description', opts.meta.description);
  form.append('source', opts.meta.source);
  form.append('website', ''); // honeypot must remain empty
  if (opts.meta.contactEmail) form.append('contactEmail', opts.meta.contactEmail);
  if (opts.diagnostics) form.append('diagnostics', JSON.stringify(opts.diagnostics));
  if (opts.bundleZip) {
    const ab = opts.bundleZip.bytes.buffer.slice(
      opts.bundleZip.bytes.byteOffset,
      opts.bundleZip.bytes.byteOffset + opts.bundleZip.bytes.byteLength,
    ) as ArrayBuffer;
    form.append('bundle', new Blob([ab], { type: 'application/zip' }), opts.bundleZip.name);
  }

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), opts.timeoutMs ?? 20000) : null;
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      body: form,
      signal: controller?.signal,
      ...(opts.credentials ? { credentials: opts.credentials } : {}),
    });
    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    let payload: Record<string, unknown> | null = null;
    if (contentType.includes('application/json')) {
      try {
        const parsed = await res.json();
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          payload = parsed as Record<string, unknown>;
        }
      } catch {
        payload = null;
      }
    }
    if (!res.ok || !payload || payload.ok !== true) {
      const isUnavailableStatus =
        res.status === 404 || res.status === 405 || res.status === 502 || res.status === 503 || res.status === 504;
      const errMsg =
        (payload && typeof payload.error === 'string' && payload.error) ||
        (!payload && (res.ok || isUnavailableStatus)
          ? 'Online submission endpoint is unavailable in this environment.'
          : res.ok
            ? 'Unexpected response from the feedback server.'
            : isUnavailableStatus
              ? 'Online submission endpoint is unavailable in this environment.'
              : `Submission failed (HTTP ${res.status}).`);
      return {
        ok: false,
        status: res.status,
        error: errMsg,
        fallbackRequired:
          Boolean(payload?.fallback) || !payload || res.ok || isUnavailableStatus || res.status === 500,
      };
    }
    return {
      ok: true,
      id: typeof payload.id === 'string' ? payload.id : undefined,
      delivered: Array.isArray(payload.delivered) ? payload.delivered.map(String) : undefined,
      partial: payload.partial === true,
      warning: typeof payload.warning === 'string' ? payload.warning : undefined,
      fallbackRequired: payload.fallback === true,
      status: res.status,
    };
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      ok: false,
      error: isAbort ? 'Request timed out. You can download the diagnostic ZIP instead.' : 'Could not reach the feedback server (offline or local desktop mode).',
      fallbackRequired: true,
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
