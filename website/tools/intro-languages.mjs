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
  'description', 'bodyClass', 'skip', 'sectionsNav', 'langNav', 'ids', 'nav', 'hero', 'phone', 'guide', 'lessons', 'faqHeading', 'faq', 'footer',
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

// Every language of the site, in menu order: the two full sites first, then the introduction pages.
// The top-bar language menu and the footer language list on every page are built from this one list.
export const SITE_LANGUAGES = Object.freeze([
  Object.freeze({ path: '', full: true, htmlLang: 'en', hreflang: 'en', code: 'EN', nativeName: 'English', track: 'en' }),
  Object.freeze({ path: 'da', full: true, htmlLang: 'da', hreflang: 'da', code: 'DA', nativeName: 'Dansk', track: 'da' }),
  ...INTRO_LANGUAGES.map((l) => Object.freeze({
    path: l.path, full: false, htmlLang: l.htmlLang, hreflang: l.hreflang, code: l.code, nativeName: l.nativeName, track: l.track,
  })),
]);

// Where each language link points from a page. English and Danish have every page, so they keep the subpage
// (slug); an introduction page exists only as a home page, so a subpage such as /cookies/ links to its home page.
export function languageLinks(currentPath, slug = '') {
  return SITE_LANGUAGES.map((l) => {
    const base = l.path ? `/${l.path}/` : '/';
    return { ...l, href: l.full && slug ? `${base}${slug}/` : base, current: l.path === currentPath };
  });
}
