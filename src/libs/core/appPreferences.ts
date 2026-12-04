export type DefaultDrawingFormat = 'dwg' | 'dxf' | 'f2d';
export type CadAssociationExt = '.dwg' | '.dxf' | '.f2d' | '.dwt';

export const DEFAULT_DRAWING_FORMAT_STORAGE_KEY = 'free2dcad_default_drawing_format_v1';
export const DEFAULT_DRAWING_FORMAT_FALLBACK: DefaultDrawingFormat = 'dwg';
export const DEFAULT_APP_PROMPT_SUPPRESSED_KEY = 'free2dcad_suppress_default_app_prompt_v1';
export const SHOW_PREVIEW_FEATURES_STORAGE_KEY = 'desk2d_show_preview_features_v1';

export const CAD_FILE_ASSOCIATION_DEFAULTS: ReadonlyArray<{
  ext: CadAssociationExt;
  label: string;
  description: string;
}> = [
  { ext: '.dwg', label: 'DWG Drawing', description: 'Binary 2D CAD Drawing (.dwg)' },
  { ext: '.dxf', label: 'DXF Drawing', description: 'ASCII DXF 2D Drawing (.dxf)' },
  { ext: '.f2d', label: 'Free2dCad Project', description: 'Free2dCad Native Project (.f2d)' },
  { ext: '.dwt', label: 'CAD Template', description: '2D CAD Drawing Template (.dwt)' },
];

export interface FileAssociationItem {
  ext: CadAssociationExt;
  progId: string;
  label: string;
  description: string;
  registered: boolean;
  isDefault: boolean;
  currentHandler: string;
  userChoiceLocked: boolean;
}

export interface FileAssociationStatusResponse {
  supported: boolean;
  platform?: string;
  launcherPath?: string;
  reason?: string;
  items: FileAssociationItem[];
  lockedExtensions?: string[];
  openedWindowsSettings?: boolean;
}

export interface PreferenceStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function getDefaultStorage(): PreferenceStorageLike | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Ignore restricted storage environments (e.g. sandboxed iframes or Node tests)
  }
  return null;
}

export function normalizeDefaultDrawingFormat(value: unknown): DefaultDrawingFormat {
  if (typeof value === 'string') {
    const clean = value.trim().toLowerCase().replace(/^\./, '');
    if (clean === 'dwg' || clean === 'dxf' || clean === 'f2d') {
      return clean;
    }
  }
  return DEFAULT_DRAWING_FORMAT_FALLBACK;
}

export function readDefaultDrawingFormat(storage?: PreferenceStorageLike | null): DefaultDrawingFormat {
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (!store) return DEFAULT_DRAWING_FORMAT_FALLBACK;
  try {
    return normalizeDefaultDrawingFormat(store.getItem(DEFAULT_DRAWING_FORMAT_STORAGE_KEY));
  } catch {
    return DEFAULT_DRAWING_FORMAT_FALLBACK;
  }
}

export function writeDefaultDrawingFormat(
  format: DefaultDrawingFormat,
  storage?: PreferenceStorageLike | null,
): DefaultDrawingFormat {
  const normalized = normalizeDefaultDrawingFormat(format);
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (store) {
    try {
      store.setItem(DEFAULT_DRAWING_FORMAT_STORAGE_KEY, normalized);
    } catch {
      // Ignore quota / privacy mode errors
    }
  }
  return normalized;
}

/** Resolve the save format for a drawing tab from its filename extension, falling back to `fallbackFormat`. */
export function resolveDrawingFileFormat(
  sourceFileName: string | undefined | null,
  fallbackFormat: DefaultDrawingFormat = DEFAULT_DRAWING_FORMAT_FALLBACK,
): DefaultDrawingFormat {
  if (typeof sourceFileName === 'string') {
    const lower = sourceFileName.trim().toLowerCase();
    if (lower.endsWith('.dwg')) return 'dwg';
    if (lower.endsWith('.dxf')) return 'dxf';
    if (lower.endsWith('.f2d') || lower.endsWith('.json')) return 'f2d';
  }
  return normalizeDefaultDrawingFormat(fallbackFormat);
}

/** Build a clean filename for a drawing document in the requested format (without duplicating extensions). */
export function formatDrawingFileName(docName: string, format: DefaultDrawingFormat): string {
  const ext = normalizeDefaultDrawingFormat(format);
  const trimmed = (docName || 'Drawing1').trim() || 'Drawing1';
  const base = trimmed.replace(/\.(dwg|dxf|f2d|dwt|json)$/i, '') || 'Drawing1';
  return `${base}.${ext}`;
}

export function readSuppressDefaultAppPrompt(storage?: PreferenceStorageLike | null): boolean {
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (!store) return false;
  try {
    const raw = store.getItem(DEFAULT_APP_PROMPT_SUPPRESSED_KEY);
    return raw === '1' || raw === 'true';
  } catch {
    return false;
  }
}

export function writeSuppressDefaultAppPrompt(
  suppressed: boolean,
  storage?: PreferenceStorageLike | null,
): boolean {
  const next = Boolean(suppressed);
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (store) {
    try {
      store.setItem(DEFAULT_APP_PROMPT_SUPPRESSED_KEY, next ? '1' : '0');
    } catch {
      // Ignore storage quota / privacy mode errors
    }
  }
  return next;
}

/**
 * Read whether opt-in Preview / Experimental CAD features are enabled in the UI.
 * Defaults strictly to `false` so new users see only the verified Core 2D Drafting workflow.
 */
export function readShowPreviewFeatures(storage?: PreferenceStorageLike | null): boolean {
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (!store) return false;
  try {
    const raw = store.getItem(SHOW_PREVIEW_FEATURES_STORAGE_KEY);
    return raw === '1' || raw === 'true';
  } catch {
    return false;
  }
}

export function writeShowPreviewFeatures(
  enabled: boolean,
  storage?: PreferenceStorageLike | null,
): boolean {
  const next = Boolean(enabled);
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (store) {
    try {
      store.setItem(SHOW_PREVIEW_FEATURES_STORAGE_KEY, next ? '1' : '0');
    } catch {
      // Ignore storage quota / privacy mode errors
    }
  }
  return next;
}

/**
 * Decide whether the startup Default App prompt should be displayed.
 * Keeps prompting on every startup until EITHER:
 * 1) The user explicitly ticked "Don't ask again" (`suppressed === true`), OR
 * 2) Free2dCad is already the active default app for every supported CAD extension.
 * Only prompts when the desktop OS association bridge is available (`status.supported === true`).
 */
export function shouldPromptForDefaultApps(
  status: FileAssociationStatusResponse | null | undefined,
  suppressed: boolean,
): boolean {
  if (suppressed) return false;
  if (!status || !status.supported || !Array.isArray(status.items) || status.items.length === 0) {
    return false;
  }
  return status.items.some((item) => !item.isDefault);
}

/** Normalize raw JSON returned from `/__file-associations` into a strictly typed response object. */
export function normalizeFileAssociationStatus(raw: unknown): FileAssociationStatusResponse {
  if (!raw || typeof raw !== 'object') {
    return { supported: false, items: [] };
  }
  const obj = raw as Record<string, unknown>;
  const supported = Boolean(obj.supported);
  const allowedExts = new Set<string>(CAD_FILE_ASSOCIATION_DEFAULTS.map((d) => d.ext));
  const items: FileAssociationItem[] = [];
  if (Array.isArray(obj.items)) {
    for (const entry of obj.items) {
      if (!entry || typeof entry !== 'object') continue;
      const rec = entry as Record<string, unknown>;
      const extRaw = typeof rec.ext === 'string' ? rec.ext.trim().toLowerCase() : '';
      if (!allowedExts.has(extRaw)) continue;
      const meta = CAD_FILE_ASSOCIATION_DEFAULTS.find((d) => d.ext === extRaw)!;
      items.push({
        ext: meta.ext,
        progId: typeof rec.progId === 'string' ? rec.progId : `Free2dCad.${meta.ext.slice(1)}`,
        label: typeof rec.label === 'string' && rec.label ? rec.label : meta.label,
        description: typeof rec.description === 'string' && rec.description ? rec.description : meta.description,
        registered: Boolean(rec.registered),
        isDefault: Boolean(rec.isDefault),
        currentHandler: typeof rec.currentHandler === 'string' ? rec.currentHandler : '',
        userChoiceLocked: Boolean(rec.userChoiceLocked),
      });
    }
  }
  return {
    supported,
    ...(typeof obj.platform === 'string' ? { platform: obj.platform } : {}),
    ...(typeof obj.launcherPath === 'string' ? { launcherPath: obj.launcherPath } : {}),
    ...(typeof obj.reason === 'string' ? { reason: obj.reason } : {}),
    items,
    ...(Array.isArray(obj.lockedExtensions)
      ? { lockedExtensions: obj.lockedExtensions.filter((v): v is string => typeof v === 'string') }
      : {}),
    ...(typeof obj.openedWindowsSettings === 'boolean'
      ? { openedWindowsSettings: obj.openedWindowsSettings }
      : {}),
  };
}
