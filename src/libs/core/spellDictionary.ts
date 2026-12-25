import { SPELL_DICT_MANIFEST } from './spellDictManifest';

export interface LengthBucket {
  readonly words: readonly string[];
  readonly masks: Uint32Array;
}

export interface EnglishSpellDictionary {
  readonly words: ReadonlySet<string>;
  readonly byLength: ReadonlyMap<number, LengthBucket>;
  readonly wordCount: number;
  readonly sha256: string;
}

export type SpellDictionaryLoadState = 'idle' | 'loading' | 'ready' | 'error';

/** 26-bit ASCII letter presence bitmask (a=bit 0 .. z=bit 25) for fast edit-distance prefiltering. */
export function wordLetterMask(word: string): number {
  let mask = 0;
  for (let i = 0; i < word.length; i++) {
    const code = word.charCodeAt(i) - 97;
    if (code >= 0 && code < 26) mask |= 1 << code;
  }
  return mask >>> 0;
}

/** Count set bits in a 32-bit unsigned integer (SWAR popcount). */
export function popcount32(x: number): number {
  let v = x - ((x >>> 1) & 0x55555555);
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

/** Decode Desk2D's base36 front-coded lowercase word list. */
export function decodeFrontCodedWordList(text: string): string[] {
  const words: string[] = [];
  let prev = '';
  const len = text.length;
  let lineStart = 0;
  for (let i = 0; i <= len; i++) {
    if (i < len && text.charCodeAt(i) !== 10) continue;
    let lineEnd = i;
    if (lineEnd > lineStart && text.charCodeAt(lineEnd - 1) === 13) lineEnd--;
    if (lineEnd > lineStart) {
      const ch = text.charCodeAt(lineStart);
      const prefix = ch >= 48 && ch <= 57 ? ch - 48 : ch >= 97 && ch <= 122 ? ch - 87 : 0;
      const word = prev.slice(0, prefix) + text.slice(lineStart + 1, lineEnd);
      words.push(word);
      prev = word;
    }
    lineStart = i + 1;
  }
  return words;
}

export function buildEnglishSpellDictionary(text: string, sha256: string = SPELL_DICT_MANIFEST.sha256): EnglishSpellDictionary {
  const list = decodeFrontCodedWordList(text);
  const words = new Set<string>(list);
  const grouped = new Map<number, string[]>();
  for (const w of words) {
    let arr = grouped.get(w.length);
    if (!arr) {
      arr = [];
      grouped.set(w.length, arr);
    }
    arr.push(w);
  }
  const byLength = new Map<number, LengthBucket>();
  for (const [len, arr] of grouped) {
    const masks = new Uint32Array(arr.length);
    for (let i = 0; i < arr.length; i++) masks[i] = wordLetterMask(arr[i]);
    byLength.set(len, { words: arr, masks });
  }
  return { words, byLength, wordCount: words.size, sha256 };
}

let loadedDict: EnglishSpellDictionary | null = null;
let loadingPromise: Promise<EnglishSpellDictionary | null> | null = null;
let loadState: SpellDictionaryLoadState = 'idle';
let testOverrideDisabled = false;

export function getSpellDictionaryLoadState(): SpellDictionaryLoadState {
  if (loadedDict) return 'ready';
  return loadState;
}

/** For tests: inject a decoded dictionary text, or pass `null` to reset. Pass `disableNodeAutoLoad: true` to test unloaded browser state. */
export function setEnglishSpellDictionaryForTest(
  text: string | null,
  opts?: { disableNodeAutoLoad?: boolean },
): void {
  loadedDict = text ? buildEnglishSpellDictionary(text, 'test') : null;
  loadingPromise = null;
  loadState = loadedDict ? 'ready' : 'idle';
  testOverrideDisabled = Boolean(opts?.disableNodeAutoLoad);
}

async function sha256Hex(bytes: Uint8Array): Promise<string | null> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return null;
  const digest = new Uint8Array(await subtle.digest('SHA-256', bytes as unknown as ArrayBuffer));
  return Array.from(digest, (v) => v.toString(16).padStart(2, '0')).join('');
}

function tryReadNodeDictionarySync(): string | null {
  if (testOverrideDisabled || typeof window !== 'undefined') return null;
  const proc = (globalThis as {
    process?: {
      cwd?: () => string;
      env?: Record<string, string | undefined>;
      getBuiltinModule?: (id: string) => unknown;
    };
  }).process;
  if (!proc || typeof proc.getBuiltinModule !== 'function') return null;
  try {
    const fsMod = proc.getBuiltinModule('node:fs') as {
      existsSync: (p: string) => boolean;
      readFileSync: (p: string, enc: 'utf8') => string;
    } | undefined;
    const pathMod = proc.getBuiltinModule('node:path') as {
      resolve: (...parts: string[]) => string;
    } | undefined;
    if (!fsMod || !pathMod) return null;
    const cwd = proc.cwd?.() ?? '.';
    const candidates = [
      proc.env?.DESK2D_SPELL_DICT,
      pathMod.resolve(cwd, 'public', SPELL_DICT_MANIFEST.file),
      pathMod.resolve(cwd, 'dist', SPELL_DICT_MANIFEST.file),
    ].filter((p): p is string => Boolean(p));
    for (const p of candidates) {
      if (fsMod.existsSync(p)) {
        return fsMod.readFileSync(p, 'utf8');
      }
    }
  } catch {
    // Ignore restricted environments
  }
  return null;
}

/** Synchronous access to the loaded English dictionary (auto-loads from disk in Node/Vitest only). */
export function getLoadedEnglishSpellDictionary(): EnglishSpellDictionary | null {
  if (loadedDict) return loadedDict;
  const nodeText = tryReadNodeDictionarySync();
  if (nodeText) {
    loadedDict = buildEnglishSpellDictionary(nodeText, SPELL_DICT_MANIFEST.sha256);
    loadState = 'ready';
    return loadedDict;
  }
  return null;
}

async function fetchDictionaryText(): Promise<string> {
  if (typeof window !== 'undefined' && typeof fetch === 'function') {
    // Same-origin fetch only (CSP connect-src 'self'). Bundled into dist/ for offline Tauri desktop
    // and cached on first use by public/sw.js for offline PWA.
    const url = new URL(`${SPELL_DICT_MANIFEST.file}?v=${SPELL_DICT_MANIFEST.sha256.slice(0, 12)}`, document.baseURI).href;
    for (const cache of ['default', 'reload'] as const) {
      const res = await fetch(url, { cache });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const bytes = new Uint8Array(await res.arrayBuffer());
      const hash = await sha256Hex(bytes);
      if (hash === null || hash === SPELL_DICT_MANIFEST.sha256) {
        return new TextDecoder('utf-8').decode(bytes);
      }
    }
    throw new Error('spell dictionary checksum mismatch');
  }

  // Node fallback (CLI, MCP, tests)
  const fsSpec = 'node:fs/promises';
  const pathSpec = 'node:path';
  const urlSpec = 'node:url';
  const fsMod = (await import(/* @vite-ignore */ fsSpec)) as { readFile: (p: string) => Promise<Uint8Array> };
  const pathMod = (await import(/* @vite-ignore */ pathSpec)) as {
    dirname: (p: string) => string;
    resolve: (...parts: string[]) => string;
  };
  const { fileURLToPath } = (await import(/* @vite-ignore */ urlSpec)) as { fileURLToPath: (u: string) => string };
  const here = pathMod.dirname(fileURLToPath(import.meta.url));
  const env = (globalThis as { process?: { env?: Record<string, string | undefined>; cwd?: () => string } }).process;
  const cwd = env?.cwd?.() ?? '.';
  const candidates = [
    env?.env?.DESK2D_SPELL_DICT,
    pathMod.resolve(here, '../../../public', SPELL_DICT_MANIFEST.file),
    pathMod.resolve(here, '../dist', SPELL_DICT_MANIFEST.file),
    pathMod.resolve(here, SPELL_DICT_MANIFEST.file),
    pathMod.resolve(cwd, 'public', SPELL_DICT_MANIFEST.file),
    pathMod.resolve(cwd, 'dist', SPELL_DICT_MANIFEST.file),
  ].filter((p): p is string => Boolean(p));
  for (const p of candidates) {
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await fsMod.readFile(p));
    } catch {
      continue;
    }
    const hash = await sha256Hex(bytes);
    if (hash === null || hash === SPELL_DICT_MANIFEST.sha256) {
      return new TextDecoder('utf-8').decode(bytes);
    }
  }
  throw new Error('spell dictionary file not found');
}

/**
 * Lazily load the bundled English spell-check dictionary on first SPELL open.
 * Never runs during app startup; resolves `null` if unavailable (e.g. offline web before first fetch).
 */
export function loadEnglishSpellDictionary(): Promise<EnglishSpellDictionary | null> {
  if (loadedDict) {
    loadState = 'ready';
    return Promise.resolve(loadedDict);
  }
  if (!loadingPromise) {
    loadState = 'loading';
    loadingPromise = fetchDictionaryText()
      .then((text) => {
        loadedDict = buildEnglishSpellDictionary(text, SPELL_DICT_MANIFEST.sha256);
        loadState = 'ready';
        return loadedDict;
      })
      .catch(() => {
        loadState = 'error';
        return null;
      })
      .finally(() => {
        loadingPromise = null;
      });
  }
  return loadingPromise;
}

export { SPELL_DICT_MANIFEST };
