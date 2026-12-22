// Registry of the short introduction pages (/tr/, /zh/, …). A new language needs exactly two things:
//   1. a translation file content/intro/<path>.json (copy an existing one and translate every value), and
//   2. one entry with that <path> in content/intro/languages.json.
// The build, the language links on every page, hreflang alternates, the sitemap and the tests all read this list.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const INTRO_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'content', 'intro');

// Every translation file must provide these keys. Nested sections are checked by the template and test:audit.
const REQUIRED = ['htmlLang', 'hreflang', 'code', 'nativeName', 'chipClass', 'track', 'ogLocale', 'ogImageAlt', 'title',
  'description', 'bodyClass', 'skip', 'sectionsNav', 'langNav', 'ids', 'nav', 'hero', 'guide', 'lessons', 'faqHeading', 'faq', 'footer',
  'cookieBanner'];

function loadIntroLanguages() {
  const order = JSON.parse(fs.readFileSync(path.join(INTRO_DIR, 'languages.json'), 'utf8'));
  if (!Array.isArray(order) || !order.length) throw new Error('content/intro/languages.json must list at least one page');
  const seen = new Set();
  return order.map((p) => {
    if (typeof p !== 'string' || !/^[a-z]{2}(-[a-z]{2,4})?$/.test(p) || seen.has(p)) {
      throw new Error(`content/intro/languages.json: invalid or duplicate path "${p}" (use lower case like "de" or "pt-br")`);
    }
    seen.add(p);
    const file = path.join(INTRO_DIR, `${p}.json`);
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    const missing = REQUIRED.filter((k) => data[k] === undefined || data[k] === '');
    if (missing.length) throw new Error(`content/intro/${p}.json is missing: ${missing.join(', ')}`);
    if (!data.footer.languages) throw new Error(`content/intro/${p}.json is missing: footer.languages`);
    if (!/^[a-z0-9-]+$/.test(data.track)) throw new Error(`content/intro/${p}.json: "track" must be lower case letters, digits or "-"`);
    return Object.freeze({ path: p, ...data });
  });
}

export const INTRO_LANGUAGES = Object.freeze(loadIntroLanguages());
