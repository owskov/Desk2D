/**
 * The English UI catalog (`src/locales/ui/en.json`) mostly repeats its own keys: `"Save": "Save"`, or
 * `"log::Done": "Done"` for a key with a context. Such an entry gives the same text as having no entry, so the
 * production build leaves it out of the main bundle (`trimEnglishUiCatalog` in `vite.config.ts`), and `tUi` falls
 * back to `identityUiText` for a key it does not find. Vitest keeps the whole file, so catalog tests still see every key.
 */

/** The text a key stands for when the English catalog has no entry: the part after the first `ctx::`, or the key. */
export function identityUiText(key: string): string {
  const sep = key.indexOf('::');
  return sep > 0 ? key.slice(sep + 2) : key;
}

/** True when an English entry only repeats its key, so leaving it out changes no text. */
export function isIdentityUiEntry(key: string, value: unknown): boolean {
  return typeof value === 'string' && value === identityUiText(key);
}

/** The English catalog without the entries that only repeat their key. */
export function trimIdentityUiEntries(dict: Readonly<Record<string, string>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(dict)) {
    if (!isIdentityUiEntry(key, value)) out[key] = value;
  }
  return out;
}
