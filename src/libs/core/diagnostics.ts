/**
 * Strictly local, zero-telemetry diagnostic ring-buffer and crash report builder.
 *
 * Privacy guarantee:
 * - Zero network calls, zero cookies, zero drawing content or entity payloads.
 * - Extracts only allowlisted primitive error fields (never serializes arbitrary thrown objects).
 * - Scrubs local user directory paths, Windows drive paths, UNC paths, and query/Bearer tokens.
 * - Reports are exported ONLY when the user explicitly clicks Download or Copy.
 */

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
let globalHandlersInstalled = false;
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
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Desk2D-diagnostics-${stamp}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // ignore revoke failure
      }
    }, 60_000);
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
