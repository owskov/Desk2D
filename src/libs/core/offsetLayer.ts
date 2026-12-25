import type { PreferenceStorageLike } from './appPreferences';
import { getLayer } from './colors';
import type { AppLanguage } from './i18n';
import type { CadDocument, CadEntity } from './types';

/**
 * Single source of truth for which layer OFFSET places new copies on (offset-lag-01):
 * - Default is `'Source'` (the source object's layer) everywhere: Ribbon, Command Line, scripts, and LISP.
 * - Interactive user choices (`'Source'` or `'Current'`) persist in `localStorage` across sessions/restarts,
 *   using the same storage pattern as `commandComma` and `appPreferences`.
 * - Scripts and LISP that do not explicitly specify a layer always start on `'Source'` and never overwrite
 *   the user's saved interactive choice.
 * - Other entity properties (color, linetype, lineweight, ltscale) are cloned from the source entity by
 *   `offsetEntity`: BYLAYER / -1 values naturally inherit the destination layer (Source or Current), while
 *   explicit per-entity overrides stay intact.
 */
export type OffsetLayerMode = 'Source' | 'Current';

export const DEFAULT_OFFSET_LAYER_MODE: OffsetLayerMode = 'Source';
export const OFFSET_LAYER_STORAGE_KEY = 'desk2d_offset_layer_v1';

export const OFFSET_HIDDEN_LAYER_WARNING =
  'OFFSET: Layer "{layer}" is turned off or frozen — the new offset copy is not visible until you turn on or thaw that layer.';
export const OFFSET_LAYER_INVALID_INPUT =
  'OFFSET: Enter Source or Current for the offset layer.';

/** Localized clickable chip labels for OFFSET layer options across all 13 UI languages. */
export const OFFSET_LAYER_OPTION_LABELS: Readonly<Record<AppLanguage, Readonly<Record<OffsetLayerMode, string>>>> = {
  en: { Source: 'Source layer', Current: 'Current layer' },
  da: { Source: 'Kildelag', Current: 'Aktivt lag' },
  de: { Source: 'Quelllayer', Current: 'Aktueller Layer' },
  es: { Source: 'Capa de origen', Current: 'Capa actual' },
  fr: { Source: 'Calque source', Current: 'Calque courant' },
  it: { Source: 'Layer origine', Current: 'Layer corrente' },
  nl: { Source: 'Bronlaag', Current: 'Huidige laag' },
  pl: { Source: 'Warstwa źródłowa', Current: 'Bieżąca warstwa' },
  pt: { Source: 'Camada de origem', Current: 'Camada atual' },
  sv: { Source: 'Källager', Current: 'Aktuellt lager' },
  no: { Source: 'Kildelag', Current: 'Gjeldende lag' },
  tr: { Source: 'Kaynak katman', Current: 'Geçerli katman' },
  zh: { Source: '源图层', Current: '当前图层' },
};

const EXTRA_LAYER_MODE_WORDS: ReadonlyArray<readonly [string, OffsetLayerMode]> = [
  ['S', 'Source'],
  ['SOURCE', 'Source'],
  ['C', 'Current'],
  ['CURRENT', 'Current'],
  // Danish / Scandinavian & short forms used in prompts across locales
  ['AKTUELT LAG', 'Current'],
  ['AKTUELT', 'Current'],
  ['AKTIVT', 'Current'],
  ['KILDE', 'Source'],
  ['QUELL', 'Source'],
  ['ORIGINE', 'Source'],
  ['ORIGEN', 'Source'],
  ['ORIGEM', 'Source'],
  ['BRON', 'Source'],
  ['ZRODLOWA', 'Source'],
  ['BIEZACA', 'Current'],
  ['CORRENTE', 'Current'],
  ['COURANT', 'Current'],
  ['ACTUAL', 'Current'],
  ['ATUAL', 'Current'],
  ['HUIDIGE', 'Current'],
  ['GJELDENDE', 'Current'],
  ['AKTUELLT', 'Current'],
  ['KAYNAK', 'Source'],
  ['GECERLI', 'Current'],
  ['源', 'Source'],
  ['当前', 'Current'],
];

const LAYER_OPTION_KEYWORDS = new Set<string>([
  'L',
  'LAYER',
  'LAG',
  'CAPA',
  'CALQUE',
  'LAAG',
  'WARSTWA',
  'CAMADA',
  'LAGER',
  'KATMAN',
  '图层',
]);

function foldOffsetWord(word: string): string {
  return word
    .trim()
    .replace(/ł/g, 'l')
    .replace(/Ł/g, 'L')
    .replace(/ı/g, 'i')
    .replace(/İ/g, 'I')
    .toUpperCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/\s+/g, ' ');
}

const MODE_BY_WORD: ReadonlyMap<string, OffsetLayerMode> = (() => {
  const map = new Map<string, OffsetLayerMode>();
  for (const [word, mode] of EXTRA_LAYER_MODE_WORDS) {
    const folded = foldOffsetWord(word);
    if (folded) map.set(folded, mode);
    const compact = folded.replace(/\s+/g, '');
    if (compact) map.set(compact, mode);
  }
  for (const labels of Object.values(OFFSET_LAYER_OPTION_LABELS)) {
    for (const mode of ['Source', 'Current'] as const) {
      const folded = foldOffsetWord(labels[mode]);
      if (folded) map.set(folded, mode);
      const compact = folded.replace(/\s+/g, '');
      if (compact) map.set(compact, mode);
    }
  }
  return map;
})();

/** Resolve English or localized Source/Current keywords typed at the OFFSET command line. */
export function offsetLayerKeyword(input: string): OffsetLayerMode | null {
  const folded = foldOffsetWord(input);
  if (!folded) return null;
  return MODE_BY_WORD.get(folded) ?? MODE_BY_WORD.get(folded.replace(/\s+/g, '')) ?? null;
}

/** True when typed input selects the OFFSET Layer sub-option (L / Layer / localized equivalent). */
export function isOffsetLayerOptionKeyword(input: string): boolean {
  const folded = foldOffsetWord(input);
  return Boolean(folded && LAYER_OPTION_KEYWORDS.has(folded));
}

// Per-storage fallback when setItem throws (quota / private mode) plus browser-sandbox fallback.
const failedWriteOverrides = new WeakMap<PreferenceStorageLike, OffsetLayerMode>();
let browserSandboxOverride: OffsetLayerMode | null = null;

function getDefaultStorage(): PreferenceStorageLike | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    // Restricted storage (sandboxed iframe, privacy mode)
  }
  return null;
}

export function normalizeOffsetLayerMode(value: unknown): OffsetLayerMode {
  if (typeof value === 'string' && value.trim().toLowerCase() === 'current') {
    return 'Current';
  }
  return DEFAULT_OFFSET_LAYER_MODE;
}

/** Read the user's persisted OFFSET layer mode (defaults to `'Source'`). */
export function readOffsetLayerMode(storage?: PreferenceStorageLike | null): OffsetLayerMode {
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (!store) {
    return typeof window !== 'undefined' && browserSandboxOverride
      ? browserSandboxOverride
      : DEFAULT_OFFSET_LAYER_MODE;
  }
  if (failedWriteOverrides.has(store)) {
    return failedWriteOverrides.get(store)!;
  }
  try {
    const raw = store.getItem(OFFSET_LAYER_STORAGE_KEY);
    return raw === null ? DEFAULT_OFFSET_LAYER_MODE : normalizeOffsetLayerMode(raw);
  } catch {
    return failedWriteOverrides.get(store) ?? DEFAULT_OFFSET_LAYER_MODE;
  }
}

/** Persist the user's OFFSET layer mode choice (`'Source'` or `'Current'`). */
export function writeOffsetLayerMode(
  mode: OffsetLayerMode,
  storage?: PreferenceStorageLike | null,
): OffsetLayerMode {
  const normalized = normalizeOffsetLayerMode(mode);
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (!store) {
    if (typeof window !== 'undefined') browserSandboxOverride = normalized;
    return normalized;
  }
  try {
    store.setItem(OFFSET_LAYER_STORAGE_KEY, normalized);
    failedWriteOverrides.delete(store);
  } catch {
    failedWriteOverrides.set(store, normalized);
  }
  return normalized;
}

/** Test-only reset for sandboxed browser memory fallback. */
export function _resetOffsetLayerPreferenceMemoryForTest(): void {
  browserSandboxOverride = null;
}

/** Resolve initial OFFSET layer mode at command start: scripts always default to Source; interactive reads saved preference. */
export function resolveInitialOffsetLayer(
  source: 'interactive' | 'script',
  storage?: PreferenceStorageLike | null,
): OffsetLayerMode {
  return source === 'script' ? DEFAULT_OFFSET_LAYER_MODE : readOffsetLayerMode(storage);
}

/** Resolve active OFFSET layer mode from command state (always defaults to `'Source'`). */
export function resolveOffsetLayerMode(mode: OffsetLayerMode | undefined | null): OffsetLayerMode {
  return mode === 'Current' ? 'Current' : DEFAULT_OFFSET_LAYER_MODE;
}

/** Resolve the destination layer name for an offset copy. */
export function resolveOffsetTargetLayerName(
  sourceEntity: Pick<CadEntity, 'layer'>,
  mode: OffsetLayerMode | undefined | null,
  doc: Pick<CadDocument, 'currentLayer'>,
): string {
  return resolveOffsetLayerMode(mode) === 'Source' ? sourceEntity.layer : doc.currentLayer;
}

/** Place an offset entity onto the resolved destination layer while keeping source/BYLAYER properties consistent. */
export function applyOffsetLayer<T extends CadEntity>(
  entity: T,
  mode: OffsetLayerMode | undefined | null,
  doc: Pick<CadDocument, 'currentLayer'>,
): T {
  return resolveOffsetLayerMode(mode) === 'Source' ? entity : { ...entity, layer: doc.currentLayer };
}

/** Return the table spelling of `layerName` when that layer is turned off or frozen, else null. */
export function hiddenOffsetLayerName(doc: CadDocument, layerName: string): string | null {
  const layer = getLayer(doc, layerName);
  if (!layer) return null;
  return layer.visible === false || layer.frozen ? layer.name : null;
}
