import { SUPPORTED_APP_LANGUAGES, tUi, UI_TRANSLATIONS, type AppLanguage } from './i18n';

/** Catalog key for the base name of a new, unsaved drawing ("Drawing" → Drawing1, Drawing2 …). */
export const UNTITLED_DRAWING_BASE_KEY = 'newDrawing.baseName';

/** Fallback untitled base names used synchronously before a lazy UI locale chunk finishes loading. */
const UNTITLED_BASE_BY_LANG: Record<AppLanguage, string> = {
  en: 'Drawing',
  da: 'Tegning',
  de: 'Zeichnung',
  es: 'Dibujo',
  fr: 'Dessin',
  it: 'Disegno',
  nl: 'Tekening',
  no: 'Tegning',
  pl: 'Rysunek',
  pt: 'Desenho',
  sv: 'Ritning',
  tr: 'Çizim',
  zh: '图纸',
};

/** The base name in the user's language, e.g. "Tegning" in Danish. */
export function untitledDrawingBase(lang: AppLanguage): string {
  const fromCatalog = UI_TRANSLATIONS[lang]?.[UNTITLED_DRAWING_BASE_KEY]?.trim();
  if (fromCatalog) return fromCatalog;
  return UNTITLED_BASE_BY_LANG[lang] || tUi(UNTITLED_DRAWING_BASE_KEY, lang, 'Drawing').trim() || 'Drawing';
}

/** First free "<base><n>" name in the user's language; names already used by open tabs are skipped. */
export function nextUntitledDrawingName(usedNames: readonly string[], lang: AppLanguage): string {
  const base = untitledDrawingBase(lang);
  const used = new Set(usedNames.map((name) => name.toLowerCase()));
  let n = 1;
  while (used.has(`${base}${n}`.toLowerCase())) n++;
  return `${base}${n}`;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * True for a name Desk2D gave a new drawing in any UI language (Drawing1, Tegning2 …), optionally with one of
 * the drawing extensions. Only languages whose catalog is loaded are known; English is always included.
 */
export function isUntitledDrawingName(name: string, extensions: readonly string[] = []): boolean {
  const bases = new Set<string>(['drawing']);
  for (const lang of SUPPORTED_APP_LANGUAGES) {
    const value = UI_TRANSLATIONS[lang]?.[UNTITLED_DRAWING_BASE_KEY];
    if (value && value.trim()) bases.add(value.trim().toLowerCase());
  }
  const ext = extensions.length ? `(?:\\.(?:${extensions.map(escapeRegExp).join('|')}))` : '';
  const re = new RegExp(`^(?:${[...bases].map(escapeRegExp).join('|')})\\d+${ext}$`, 'i');
  return re.test(name.trim());
}

/** The name an AI agent's drawing gets when the agent leaves it unnamed (see `createBlankDocument`). */
export const AGENT_DEFAULT_DRAWING_NAME = 'Drawing1';

/**
 * Name for a tab an AI agent opens. An unnamed new drawing gets the same name as "+ New" would give it
 * (Tegning1, Zeichnung2 …). A drawing the agent named, or a file it opened, keeps its own name: null.
 */
export function agentDrawingTabName(
  docName: string,
  fileName: string | undefined,
  usedNames: readonly string[],
  lang: AppLanguage,
): string | null {
  if (fileName || docName !== AGENT_DEFAULT_DRAWING_NAME) return null;
  return nextUntitledDrawingName(usedNames, lang);
}
