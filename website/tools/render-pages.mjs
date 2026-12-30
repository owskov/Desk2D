// Zero-dependency HTML page renderer for desk2d.com (EN at /, DA at /da/).
// Scandinavian editorial architecture (NDS v2.0): responsive sticky/rope topbar,
// 12-column editorial hero, sticky side-index bands, bento captures, multi-column footer.
import { INTRO_LANGUAGES, languageLinks } from './intro-languages.mjs';

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// Every "Open in browser" button links to demo.startUrl (/start/), a counted redirect to the app (F-073), and
// falls back to the app's own address when no start link is configured. Change the address only here.
export const startHref = (config) => (config.demo?.url ? config.demo.startUrl || config.demo.url : '');
const getPath = (obj, key) => key.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);

export function interpolate(str, vars) {
  return String(str ?? '').replace(/\{\{([\w.]+)\}\}/g, (_, k) => {
    const v = getPath(vars, k);
    if (v === undefined || v === null) {
      throw new Error(`Missing interpolation variable "{{${k}}}" in template string`);
    }
    return String(v);
  });
}

export function buildFaqList({ t, config, vars }) {
  const hasDl = Boolean(config.downloads?.primary?.url);
  const hasDemo = Boolean(config.demo?.url);
  const isLive = hasDl || hasDemo;
  const hasContactPath = Boolean(
    String(config.links?.issues || '').trim() ||
    String(config.author?.contactEmail || '').trim() ||
    String(config.author?.profileUrl || '').trim(),
  );
  const platformA = (hasDemo && hasDl)
    ? t.s8.platformFaqBoth
    : (hasDemo ? t.s8.platformFaqDemo : (hasDl ? t.s8.platformFaqDl : t.s8.platformFaqPre));
  const raw = [
    t.s8.items[0],
    { q: t.s8.platformFaqQ, a: platformA },
    ...t.s8.items.slice(1),
    { q: t.s8.busFaqQ, a: isLive ? t.s8.busFaqLive : t.s8.busFaqPre },
    { q: t.s8.contactFaqQ, a: hasContactPath ? t.s8.contactFaqLive : t.s8.contactFaqPre },
  ];
  return raw.map((it) => ({ q: interpolate(it.q, vars), a: interpolate(it.a, vars) }));
}

export function makeJsonLd({ lang, slug, t, config, vars, featuresData }) {
  const hasDl = Boolean(config.downloads?.primary?.url);
  const hasDemo = Boolean(config.demo?.url);
  const isLive = hasDl || hasDemo;
  const homeUrl = `${config.siteUrl}${lang === 'da' ? '/da/' : '/'}`;
  const pageCanonical = `${config.siteUrl}${lang === 'da' ? '/da' : ''}${slug ? `/${slug}/` : '/'}`;
  if (slug === '') {
    const authorObj = { '@type': 'Organization', name: 'Desk2D', url: config.siteUrl };
    const osLabel = (hasDemo && hasDl)
      ? 'Windows 10, Windows 11, macOS, Linux (Chromium Web Browser)'
      : (hasDemo
          ? 'Windows, macOS, Linux (Chromium Web Browser)'
          : (hasDl
              ? 'Windows 10 (x64), Windows 11 (x64)'
              : 'Windows 10, Windows 11, macOS, Linux (Chromium Web Browser)'));
    const appObj = {
      '@type': 'SoftwareApplication',
      '@id': `${homeUrl}#software`,
      name: 'Desk2D',
      inLanguage: lang,
      description: interpolate(t.meta.homeDesc, vars),
      applicationCategory: 'DesignApplication',
      operatingSystem: osLabel,
      softwareVersion: config.release.version,
      license: 'https://www.gnu.org/licenses/gpl-3.0.html',
      author: authorObj,
      offers: { '@type': 'Offer', price: '0', priceCurrency: lang === 'da' ? 'DKK' : 'USD' },
      url: homeUrl,
      releaseNotes: `${config.siteUrl}${lang === 'da' ? '/da/changelog/' : '/changelog/'}`,
      featureList: featuresData.items.map((item) => item[lang].title),
    };
    if (isLive && config.release.publishedDate) appObj.datePublished = config.release.publishedDate;
    if (hasDl) appObj.downloadUrl = config.downloads.primary.url.startsWith('/') ? `${config.siteUrl}${config.downloads.primary.url}` : config.downloads.primary.url;
    if (hasDemo) appObj.installUrl = `${config.siteUrl}${config.demo.url}`;
    if (config.links?.repository) appObj.sameAs = [config.links.repository];

    const faqItems = buildFaqList({ t, config, vars });
    const faqObj = {
      '@type': 'FAQPage',
      '@id': `${homeUrl}#faq`,
      inLanguage: lang,
      mainEntity: faqItems.map((it) => ({
        '@type': 'Question',
        name: it.q,
        acceptedAnswer: { '@type': 'Answer', text: it.a },
      })),
    };
    const graph = { '@context': 'https://schema.org', '@graph': [appObj, faqObj] };
    return `<script type="application/ld+json">${JSON.stringify(graph).replace(/</g, '\\u003c')}</script>`;
  }

  const pageName = interpolate(
    slug === 'features'
      ? t.meta.featuresTitle
      : slug === 'videos'
        ? t.meta.videosTitle
        : slug === 'trades'
          ? t.meta.tradesTitle
          : slug === 'feedback'
            ? t.meta.feedbackTitle
            : slug === 'cookies'
              ? t.meta.cookiesTitle
              : t.meta.changelogTitle,
    vars,
  );
  const pageDesc = interpolate(
    slug === 'features'
      ? t.meta.featuresDesc
      : slug === 'videos'
        ? t.meta.videosDesc
        : slug === 'trades'
          ? t.meta.tradesDesc
          : slug === 'feedback'
            ? t.meta.feedbackDesc
            : slug === 'cookies'
              ? t.meta.cookiesDesc
              : t.meta.changelogDesc,
    vars,
  );
  const crumbName = slug === 'features'
    ? t.nav.features
    : slug === 'videos'
      ? t.nav.videos
      : slug === 'trades'
        ? t.nav.trades
        : slug === 'feedback'
          ? t.nav.feedback
          : slug === 'cookies'
            ? t.nav.cookies
            : t.nav.changelog;
  const pageType = slug === 'feedback' ? 'ContactPage' : (slug === 'cookies' ? 'WebPage' : 'CollectionPage');
  const graph = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': pageType,
        '@id': `${pageCanonical}#page`,
        url: pageCanonical,
        name: pageName,
        description: pageDesc,
        inLanguage: lang,
      },
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'Desk2D', item: homeUrl },
          { '@type': 'ListItem', position: 2, name: crumbName, item: pageCanonical },
        ],
      },
    ],
  };
  return `<script type="application/ld+json">${JSON.stringify(graph).replace(/</g, '\\u003c')}</script>`;
}

function cmpSemverDesc(a, b) {
  const pa = String(a || '0.0.0').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '0.0.0').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pb[i] || 0) - (pa[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

const BRAND_SVG = `<svg class="brand-lockup__mark" viewBox="0 0 48 48" aria-hidden="true" focusable="false"><path fill="currentColor" fill-rule="evenodd" d="M10 7h17l11 11v12L27 41H10V7zm6.5 6.5v21h8.8l6.2-6.2v-8.6l-6.2-6.2H16.5Z"/><path class="brand-lockup__accent" d="M24 19l5 5-5 5-5-5 5-5Z"/><path class="brand-lockup__accent" d="M8 44h32v2H8v-2Zm0-2h2v4H8v-4Zm30 0h2v4h-2v-4Z"/></svg>`;
const FOOTER_MARK = `<svg class="site-footer__mark" viewBox="0 0 48 48" aria-hidden="true" focusable="false"><path fill="currentColor" fill-rule="evenodd" d="M10 7h17l11 11v12L27 41H10V7zm6.5 6.5v21h8.8l6.2-6.2v-8.6l-6.2-6.2H16.5Z"/><path class="brand-lockup__accent" d="M24 19l5 5-5 5-5-5 5-5Z"/><path class="brand-lockup__accent" d="M8 44h32v2H8v-2Zm0-2h2v4H8v-4Zm30 0h2v4h-2v-4Z"/></svg>`;
const DL_ICON = `<svg class="btn__icon" viewBox="0 0 20 20" aria-hidden="true"><path d="M10 3v9m0 0-3.5-3.5M10 12l3.5-3.5M4 15.5h12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const STORE_ICON = `<svg class="btn__icon" viewBox="0 0 20 20" aria-hidden="true"><rect x="3" y="3" width="6" height="6" rx="0.8" fill="currentColor"/><rect x="11" y="3" width="6" height="6" rx="0.8" fill="currentColor"/><rect x="3" y="11" width="6" height="6" rx="0.8" fill="currentColor"/><rect x="11" y="11" width="6" height="6" rx="0.8" fill="currentColor"/></svg>`;
const PLATFORM_DL_ICON = `<svg class="platform-link__icon" viewBox="0 0 20 20" aria-hidden="true"><path d="M10 3v9m0 0-3.5-3.5M10 12l3.5-3.5M4 15.5h12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const APP_ICON = `<svg class="btn__icon" viewBox="0 0 20 20" aria-hidden="true"><rect x="2.5" y="3.5" width="15" height="11" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M8.5 6.8v4.4L12.3 9z" fill="currentColor"/><path d="M6.5 17h7" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>`;
const SHARE_ICON = `<svg class="btn__icon" viewBox="0 0 20 20" aria-hidden="true"><path d="M10 12.5V3m0 0L6.5 6.5M10 3l3.5 3.5M5.5 9.5h-1v7h11v-7h-1" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

// Phone visitors: Desk2D is drawn on a computer. The box gives them a way on: send or copy this page's
// address to themselves, watch a short film, see the downloads. CSS shows it only on phone-sized screens;
// main.js wires the buttons (the phone's own share sheet when there is one, copy always). No form, no
// e-mail, no outside service and no tracking. `p` holds reviewed text from the repository (may contain HTML).
function renderPhonePath(p, { url, filmHref, downloadHref, downloadHreflang = '' }) {
  const shown = url.replace(/^https?:\/\//, '');
  return `<section class="phone-path" aria-labelledby="phone-path-title" data-phone-path>
              <h2 class="phone-path__title" id="phone-path-title">${p.heading}</h2>
              <p class="phone-path__body">${p.body}</p>
              <div class="phone-path__actions">
                <button class="btn btn--primary" type="button" data-phone-share hidden>${SHARE_ICON} ${esc(p.share)}</button>
                <button class="btn btn--primary" type="button" data-phone-copy data-msg-copied="${esc(p.copied)}" data-msg-failed="${esc(p.copyFailed)}">${esc(p.copy)}</button>
              </div>
              <p class="phone-path__url">${esc(p.linkLabel)} <a class="mono" href="${esc(url)}" data-phone-link>${esc(shown)}</a></p>
              <p class="phone-path__status" role="status" data-phone-status></p>
              <ul class="phone-path__links">
                <li><a href="${esc(filmHref)}">${p.film}</a></li>
                <li><a href="${esc(downloadHref)}"${downloadHreflang ? ` hreflang="${esc(downloadHreflang)}"` : ''}>${p.downloads}</a></li>
              </ul>
            </section>`;
}
const MENU_ICON = `<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3 5.5h14M3 10h14M3 14.5h14" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>`;
const GLOBE_ICON = `<svg viewBox="0 0 20 20" aria-hidden="true" focusable="false"><circle cx="10" cy="10" r="7.25" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M2.75 10h14.5M10 2.75c2 2 3 4.4 3 7.25s-1 5.25-3 7.25c-2-2-3-4.4-3-7.25s1-5.25 3-7.25z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>`;

const CHECK_ICON = `<svg class="lang-menu__check" viewBox="0 0 20 20" aria-hidden="true" focusable="false"><path d="M4.5 10.5l3.5 3.5 7.5-8" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

// Top-bar language menu (globe) on every page. <details>/<summary> like the section menu: it opens and closes
// without JavaScript; main.js only adds Escape, outside click and closing when focus leaves. The links come from
// languageLinks(), the same list as the footer, and the current language is marked with aria-current="page".
// summaryClass/visible: the EN/DA pages show only the globe next to their EN/DA link; the introduction pages
// show the globe with the current language code, because the menu is their only language control in the top bar.
function renderLanguageMenu({ currentPath, slug = '', selfHref = '', label, summaryClass = 'topbar__lang topbar__lang--more', visible = '' }) {
  const links = languageLinks(currentPath, slug).map((l) => (l.current
    ? `<a href="${esc(selfHref || l.href)}" lang="${esc(l.htmlLang)}" hreflang="${esc(l.hreflang)}" aria-current="page">${esc(l.nativeName)}${CHECK_ICON}</a>`
    : `<a href="${esc(l.href)}" lang="${esc(l.htmlLang)}" hreflang="${esc(l.hreflang)}" data-track-event="lang_switch" data-track-label="${esc(l.track)}">${esc(l.nativeName)}</a>`));
  const name = visible
    ? `${GLOBE_ICON}<span class="sr-only">${esc(label)}: </span><span class="lang-menu__code">${esc(visible)}</span>`
    : GLOBE_ICON;
  return `<details class="lang-menu">
        <summary class="${esc(summaryClass)} lang-menu__btn"${visible ? '' : ` aria-label="${esc(label)}"`}>${name}</summary>
        <nav class="lang-menu__panel" aria-label="${esc(label)}">
          ${links.join('\n          ')}
        </nav>
      </details>`;
}

// Footer language list: the same links as the menu; the current language is named, not linked.
function renderFooterLanguageItems(currentPath, slug = '') {
  return languageLinks(currentPath, slug).map((l) => (l.current
    ? `<li><span class="site-footer__current" aria-current="page" lang="${esc(l.htmlLang)}">${esc(l.nativeName)}</span></li>`
    : `<li><a href="${esc(l.href)}" hreflang="${esc(l.hreflang)}" lang="${esc(l.htmlLang)}" data-track-event="lang_switch" data-track-label="${esc(l.track)}">${esc(l.nativeName)}</a></li>`));
}

const KEYCAPS = [
  ['L', 'LINE'], ['PL', 'PLINE'], ['C', 'CIRCLE'], ['A', 'ARC'],
  ['REC', 'RECTANG'], ['TR', 'TRIM'], ['EX', 'EXTEND'], ['O', 'OFFSET'],
  ['F', 'FILLET'], ['M', 'MOVE'], ['CO', 'COPY'], ['RO', 'ROTATE'],
  ['SC', 'SCALE'], ['MI', 'MIRROR'], ['H', 'HATCH'], ['DLI', 'DIMLINEAR'],
  ['B', 'BLOCK'], ['I', 'INSERT'], ['LA', 'LAYER'], ['Z', 'ZOOM'],
  ['XREF', 'XREF'], ['PDFIN', 'PDFIMPORT'], ['PLOT', 'PLOT'], ['PUBLISH', 'PUBLISH'],
];

const FKEYS_EN = [
  ['F1', 'Help Center'], ['F3', 'OSNAP'], ['F7', 'Grid'],
  ['F8', 'Ortho'], ['F10', 'Polar'], ['F12', 'Dynamic HUD'],
];
const FKEYS_DA = [
  ['F1', 'Hjælpecenter'], ['F3', 'OSNAP'], ['F7', 'Gitter'],
  ['F8', 'Ortho'], ['F10', 'Polar'], ['F12', 'Dynamisk HUD'],
];

const PERSONA_ORDER = ['lt', 'maker', 'occasional', 'studio'];

function pageUrl(lang, slug) {
  const p = lang === 'en' ? '' : '/' + (lang === 'zh-Hans' ? 'zh' : lang);
  return slug ? `${p}/${slug}/` : `${p || ''}/`;
}

function renderHead({ t, lang, slug, title, description, config, preloadHero, jsonLdTag, canonicalPath, englishOnly = false }) {
  const canonical = `${config.siteUrl}${canonicalPath || pageUrl(lang, slug)}`;
  const enUrl = `${config.siteUrl}${pageUrl('en', slug)}`;
  const daUrl = `${config.siteUrl}${pageUrl('da', slug)}`;
  const heroPreload = preloadHero
    ? `\n  <link rel="preload" as="image" type="image/webp" media="(min-width: 561px)" imagesrcset="/media/arch-plan-960.webp 960w, /media/arch-plan-1600.webp 1600w, /media/arch-plan-2400.webp 2400w" imagesizes="(min-width: 1340px) 1290px, 100vw" fetchpriority="high">`
    : '';
  return `<!doctype html>
<html lang="${esc(lang)}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${esc(title)}</title>
  <meta name="description" content="${esc(description)}">
  <link rel="canonical" href="${esc(canonical)}">
  <link rel="alternate" hreflang="en" href="${esc(enUrl)}">${englishOnly ? '' : `
  <link rel="alternate" hreflang="da" href="${esc(daUrl)}">`}${!slug ? INTRO_LANGUAGES.map((l) => `\n  <link rel="alternate" hreflang="${esc(l.hreflang)}" href="${esc(config.siteUrl)}/${esc(l.path)}/">`).join('') : ''}
  <link rel="alternate" hreflang="x-default" href="${esc(enUrl)}">
  <meta name="theme-color" media="(prefers-color-scheme: light)" content="#f8f5f1">
  <meta name="theme-color" media="(prefers-color-scheme: dark)" content="#0c0f13">
  <meta name="color-scheme" content="light dark">
  <meta name="referrer" content="${slug === 'feedback' ? 'no-referrer' : 'strict-origin-when-cross-origin'}">
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="Desk2D">
  <meta property="og:locale" content="${esc(t.locale)}">
${englishOnly ? '' : `  <meta property="og:locale:alternate" content="${esc(t.otherLocale)}">\n`}  <meta property="og:title" content="${esc(title)}">
  <meta property="og:description" content="${esc(description)}">
  <meta property="og:url" content="${esc(canonical)}">
  <meta property="og:image" content="${esc(config.siteUrl)}${esc(t.ogImage)}">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="630">
  <meta property="og:image:alt" content="${esc(t.ogImageAlt)}">
  <meta name="twitter:card" content="summary_large_image">
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <link rel="preload" href="/fonts/Geist-Variable.woff2" as="font" type="font/woff2" crossorigin>${heroPreload}
  <link rel="stylesheet" href="/assets/styles.css">
  ${jsonLdTag}
</head>`;
}

function renderHeader({ t, lang, slug, config, otherSlug = slug }) {
  const home = pageUrl(lang, '');
  const videosHref = pageUrl(lang, 'videos');
  const tradesHref = pageUrl(lang, 'trades');
  const featuresHref = pageUrl(lang, 'features');
  const changelogHref = pageUrl(lang, 'changelog');
  const feedbackHref = pageUrl(lang, 'feedback');
  const otherHref = pageUrl(t.otherLang, otherSlug);
  const isHome = slug === '';
  const anc = (id) => (isHome ? `#${id}` : `${home}#${id}`);
  const hasDl = Boolean(config.downloads?.primary?.url);
  const hasDemo = Boolean(config.demo?.url);

  let ctaHtml = '';
  let mobileCtaLink = '';
  if (hasDemo && hasDl) {
    ctaHtml = `<a class="btn btn--sm btn--quiet topbar__download" href="${esc(anc('download'))}">${DL_ICON} ${esc(t.nav.download)}</a>
      <a class="btn btn--sm btn--primary topbar__launch" href="${esc(startHref(config))}" data-track-event="cta_launch_app" data-track-label="topbar">${esc(t.nav.tryOnline)}</a>`;
    mobileCtaLink = `<a href="${esc(startHref(config))}" data-track-event="cta_launch_app" data-track-label="mobile-menu">${esc(t.nav.tryOnline)}</a>`;
  } else if (hasDemo) {
    ctaHtml = `<a class="btn btn--sm btn--primary topbar__launch" href="${esc(startHref(config))}" data-track-event="cta_launch_app" data-track-label="topbar">${esc(t.nav.tryOnline)}</a>`;
    mobileCtaLink = `<a href="${esc(startHref(config))}" data-track-event="cta_launch_app" data-track-label="mobile-menu">${esc(t.nav.tryOnline)}</a>`;
  } else if (hasDl) {
    ctaHtml = `<a class="btn btn--sm btn--primary topbar__launch" href="${esc(anc('download'))}">${DL_ICON} ${esc(t.nav.download)}</a>`;
  } else {
    ctaHtml = `<a class="btn btn--sm btn--quiet topbar__launch" href="${esc(anc('download'))}">${esc(t.nav.preReleaseCta)}</a>`;
  }

  return `  <a class="skip-link" href="#main">${esc(t.skip)}</a>
  <header class="topbar" id="top">
    <svg class="topbar__rope" aria-hidden="true" focusable="false"><line class="topbar__rail-line" x1="0" y1="0" x2="0" y2="0"/><path class="topbar__rope-path" d=""/><circle class="topbar__rail-dot" cx="0" cy="0" r="4"/></svg>
    <div class="container topbar__inner">
      <a class="brand-lockup" href="${esc(home)}" aria-label="${esc(t.nav.homeAria)}">
        ${BRAND_SVG}
        <span class="brand-lockup__name">Desk2D</span>
        <span class="brand-lockup__ver mono">v${esc(config.release.version)}</span>
      </a>
      <nav class="topbar__nav" aria-label="${esc(t.nav.primaryAria)}">
        <a href="${esc(anc('familiar'))}">${esc(t.nav.workflow)}</a>
        <a href="${esc(slug === 'videos' ? videosHref : anc('videos'))}"${slug === 'videos' ? ' aria-current="page"' : ''}>${esc(t.nav.videos)}</a>
        <a href="${esc(slug === 'trades' ? tradesHref : anc('trades'))}"${slug === 'trades' ? ' aria-current="page"' : ''}>${esc(t.nav.trades)}</a>
        <a href="${esc(slug === 'features' ? featuresHref : anc('wishes'))}"${slug === 'features' ? ' aria-current="page"' : ''}>${esc(t.nav.features)}</a>
        <a href="${esc(anc('compare'))}">${esc(t.nav.compare)}</a>
        <a href="${esc(slug === 'changelog' ? changelogHref : anc('changelog'))}"${slug === 'changelog' ? ' aria-current="page"' : ''}>${esc(t.nav.changelog)}</a>
        <a href="${esc(anc('download'))}">${esc(t.nav.getStarted)}</a>
        <a href="${esc(anc('faq'))}">${esc(t.nav.faq)}</a>
        <a href="${esc(slug === 'feedback' ? feedbackHref : anc('feedback'))}"${slug === 'feedback' ? ' aria-current="page"' : ''}>${esc(t.nav.feedback)}</a>
      </nav>
      <div class="topbar__actions">
        <a class="topbar__lang mono" href="${esc(otherHref)}" hreflang="${esc(t.otherLang)}" lang="${esc(t.otherLang)}" data-track-event="lang_switch" data-track-label="${esc(t.otherLang)}" aria-label="${esc(t.nav.langText)}"><span class="lang-name">${esc(t.nav.langText)}</span><span class="lang-code">${esc(t.otherLang.toUpperCase())}</span></a>
        ${renderLanguageMenu({ currentPath: lang === 'en' ? '' : lang, slug: otherSlug, selfHref: pageUrl(lang, slug), label: t.footer.languages })}
        ${ctaHtml}
      </div>
      <details class="topbar__menu">
        <summary class="topbar__menu-btn" aria-label="${esc(t.nav.sectionsAria)}">${MENU_ICON}</summary>
        <nav class="topbar__menu-panel" aria-label="${esc(t.nav.sectionsAria)}">
          ${mobileCtaLink}
          <a href="${esc(anc('familiar'))}">${esc(t.nav.workflow)}</a>
          <a href="${esc(slug === 'videos' ? videosHref : anc('videos'))}"${slug === 'videos' ? ' aria-current="page"' : ''}>${esc(t.nav.videos)}</a>
          <a href="${esc(slug === 'trades' ? tradesHref : anc('trades'))}"${slug === 'trades' ? ' aria-current="page"' : ''}>${esc(t.nav.trades)}</a>
          <a href="${esc(slug === 'features' ? featuresHref : anc('wishes'))}"${slug === 'features' ? ' aria-current="page"' : ''}>${esc(t.nav.features)}</a>
          <a href="${esc(anc('compare'))}">${esc(t.nav.compare)}</a>
          <a href="${esc(slug === 'changelog' ? changelogHref : anc('changelog'))}"${slug === 'changelog' ? ' aria-current="page"' : ''}>${esc(t.nav.changelog)}</a>
          <a href="${esc(anc('download'))}">${esc(t.nav.getStarted)}</a>
          <a href="${esc(anc('faq'))}">${esc(t.nav.faq)}</a>
          <a href="${esc(slug === 'feedback' ? feedbackHref : anc('feedback'))}"${slug === 'feedback' ? ' aria-current="page"' : ''}>${esc(t.nav.feedback)}</a>
        </nav>
      </details>
    </div>
  </header>`;
}

function renderFooter({ t, lang, slug, config, vars, includeLightbox, extraScripts = '', otherSlug = slug }) {
  const home = pageUrl(lang, '');
  const videosHref = pageUrl(lang, 'videos');
  const tradesHref = pageUrl(lang, 'trades');
  const featuresHref = pageUrl(lang, 'features');
  const changelogHref = pageUrl(lang, 'changelog');
  const feedbackHref = pageUrl(lang, 'feedback');
  const cookiesHref = pageUrl(lang, 'cookies');
  const hasDl = Boolean(config.downloads?.primary?.url);
  const hasDemo = Boolean(config.demo?.url);
  let startLinks = '';
  if (hasDemo && hasDl) {
    startLinks = `<li><a href="${esc(startHref(config))}" data-track-event="cta_launch_app" data-track-label="footer">${esc(t.nav.tryOnline)}</a></li>
        <li><a href="${esc(home)}#download">${esc(t.nav.download)}</a></li>`;
  } else if (hasDemo) {
    startLinks = `<li><a href="${esc(startHref(config))}" data-track-event="cta_launch_app" data-track-label="footer">${esc(t.nav.tryOnline)}</a></li>`;
  } else if (hasDl) {
    startLinks = `<li><a href="${esc(home)}#download">${esc(t.nav.download)}</a></li>`;
  } else {
    startLinks = `<li><a href="${esc(home)}#download">${esc(t.nav.preReleaseCta)}</a></li>`;
  }

  const sourceLinks = [];
  sourceLinks.push(`<li><a href="${esc(cookiesHref)}">${esc(t.footer.cookiePolicy)}</a></li>`);
  sourceLinks.push(`<li><button type="button" class="site-footer__btn" data-cookie-settings-open>${esc(t.footer.cookieSettings)}</button></li>`);
  if (hasDemo && config.demo?.sourceUrl) {
    sourceLinks.push(`<li><a href="${esc(config.demo.sourceUrl)}"${config.demo.sourceUrl.startsWith('http') ? ' rel="noopener"' : ''}>${esc(t.footer.browserSourceCode)}</a></li>`);
  }
  if (hasDl && config.downloads?.primary?.sourceUrl) {
    const winSrcHref = config.downloads?.primary?.redirectPath
      ? '/dl/source'
      : config.downloads.primary.sourceUrl;
    sourceLinks.push(`<li><a href="${esc(winSrcHref)}"${winSrcHref.startsWith('http') ? ' rel="noopener"' : ''}>${esc(t.footer.winSourceCode)}</a></li>`);
  }
  if (config.links?.repository) {
    sourceLinks.push(`<li><a href="${esc(config.links.repository)}" rel="noopener">${esc(t.footer.sourceCode)}</a></li>`);
  }
  const issueLink = config.links?.issues
    ? `<li><a href="${esc(config.links.issues)}" rel="noopener">${esc(t.footer.reportIssue)}</a></li>`
    : '';

  const lightboxHtml = includeLightbox
    ? `\n  <dialog class="lightbox" aria-label="${esc(t.lightbox.aria)}">
    <div class="lightbox__bar"><button class="lightbox__zoom mono" type="button" aria-pressed="false">${esc(t.lightbox.zoom)}</button><form method="dialog"><button class="lightbox__close" aria-label="${esc(t.lightbox.close)}">✕</button></form></div>
    <p id="lightbox-hint" class="sr-only">${esc(t.lightbox.viewHint)}</p>
    <div class="lightbox__view" tabindex="0" role="region" aria-label="${esc(t.lightbox.viewAria)}" aria-describedby="lightbox-hint"></div>
    <p class="lightbox__cap mono"></p>
  </dialog>`
    : '';

  const cookieUiHtml = renderCookieUi(t, config, cookiesHref);

  return `  <footer class="site-footer">
    <div class="container">
      <div class="site-footer__grid">
        <div class="site-footer__brand">
          <a class="site-footer__home" href="${esc(home)}" aria-label="${esc(t.nav.homeAria)}">
            ${FOOTER_MARK}
            <span class="site-footer__word">Desk<span class="site-footer__word-accent">2D</span></span>
          </a>
          <p class="site-footer__tagline">${esc(t.footer.tagline)}</p>
          <p class="site-footer__meta mono">v${esc(config.release.version)} · ${esc(config.release.date)}</p>
        </div>
        <nav class="site-footer__col" aria-label="${esc(t.a11y.footerNav)}">
          <h2 class="site-footer__heading mono">${esc(t.nav.features)}</h2>
          <ul class="site-footer__list">
            ${startLinks}
            <li><a href="${esc(home)}#familiar">${esc(t.nav.workflow)}</a></li>
            <li><a href="${esc(videosHref)}">${esc(t.footer.videos)}</a></li>
            <li><a href="${esc(tradesHref)}">${esc(t.nav.trades)}</a></li>
            <li><a href="${esc(home)}#compare">${esc(t.nav.compare)}</a></li>
          </ul>
        </nav>
        <nav class="site-footer__col" aria-label="${esc(t.changelogPage.tag)}">
          <h2 class="site-footer__heading mono">${esc(t.changelogPage.tag)}</h2>
          <ul class="site-footer__list">
            <li><a href="${esc(featuresHref)}">${esc(t.nav.features)}</a></li>
            <li><a href="${esc(changelogHref)}">${esc(t.nav.changelog)}</a></li>
            <li><a href="${esc(home)}#faq">${esc(t.nav.faq)}</a></li>
            <li><a href="${esc(feedbackHref)}">${esc(t.nav.feedback)}</a></li>
          </ul>
        </nav>
        <nav class="site-footer__col" aria-label="${esc(t.footer.licence)}">
          <h2 class="site-footer__heading mono">${esc(t.footer.licence)}</h2>
          <ul class="site-footer__list">
            ${sourceLinks.join('\n            ')}
            ${issueLink}
          </ul>
        </nav>
        <nav class="site-footer__col" id="languages" aria-label="${esc(t.footer.languages)}">
          <h2 class="site-footer__heading mono">${esc(t.footer.languages)}</h2>
          <ul class="site-footer__list">
            ${renderFooterLanguageItems(lang === 'en' ? '' : lang, otherSlug).join('\n            ')}
            <li><a href="#top">${esc(t.footer.backTop)}</a></li>
          </ul>
        </nav>
      </div>
      <p class="site-footer__legal">${esc(interpolate(t.footer.legal, vars))}</p>
    </div>
  </footer>${lightboxHtml}${cookieUiHtml}
  <script src="/assets/main.js" defer></script>
  <script src="/assets/analytics.js" defer></script>${extraScripts}
</body>
</html>`;
}

function renderVideoFigure({ src, poster, posterSm, w, h, label, aria, figCap, transcript, steps, stepsLabel, tracks, t, extraClass = '', topDim = '' }) {
  const posterSmAttr = posterSm ? ` data-poster-sm="${esc(posterSm)}"` : '';
  const dimHtml = topDim ? `<p class="media-frame__dim mono" aria-hidden="true">${esc(topDim)}</p>` : '';
  const tracksHtml = Array.isArray(tracks) && tracks.length
    ? tracks.map((tr) => `\n              <track kind="captions" src="${esc(tr.src)}" srclang="${esc(tr.srclang)}" label="${esc(tr.label)}"${tr.isDefault ? ' default' : ''}>`).join('')
    : '';
  const descBody = Array.isArray(steps) && steps.length
    ? `<ol class="vid-steps">${steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>`
    : `<p>${esc(transcript)}</p>`;
  const descSummary = stepsLabel || t.a11y.videoTranscriptLabel;
  return `<div class="video-block ${extraClass}">
        <figure class="media-frame">
          ${dimHtml}
          <div class="media-frame__body">
            <video class="autoplay" muted loop playsinline controls preload="none" width="${w}" height="${h}" data-poster="${esc(poster)}"${posterSmAttr} data-label="${esc(label)}" aria-label="${esc(aria)}">
              <source src="${esc(src)}" type="video/mp4">${tracksHtml}
            </video>
          </div>
          <figcaption class="media-frame__caption mono"><button class="vidctl" type="button" data-play="${esc(t.a11y.play)}" data-pause="${esc(t.a11y.pause)}" hidden><span aria-hidden="true"></span></button><span>${esc(figCap)}</span></figcaption>
        </figure>
        <details class="vid-desc"><summary class="mono">${esc(descSummary)}</summary>${descBody}</details>
      </div>`;
}

function renderSubpageCta({ t, lang, config, vars }) {
  const I = (s) => esc(interpolate(s, vars));
  const home = pageUrl(lang, '');
  const hasDl = Boolean(config.downloads?.primary?.url);
  const hasDemo = Boolean(config.demo?.url);
  const isLive = hasDl || hasDemo;

  let actions = '';
  if (hasDemo && hasDl) {
    actions = `<a class="btn btn--primary" href="${esc(startHref(config))}">${APP_ICON} ${I(t.hero.ctaTry)}</a>
      <a class="btn btn--quiet" href="${esc(home)}#download">${DL_ICON} ${I(t.hero.ctaDownload)}</a>`;
  } else if (hasDemo) {
    actions = `<a class="btn btn--primary" href="${esc(startHref(config))}">${APP_ICON} ${I(t.hero.ctaTry)}</a>`;
  } else if (hasDl) {
    actions = `<a class="btn btn--primary" href="${esc(home)}#download">${DL_ICON} ${I(t.hero.ctaDownload)}</a>`;
  } else {
    actions = `<a class="btn btn--quiet" href="${esc(home)}#download">${esc(t.nav.preReleaseCta)}</a>
      <a class="btn btn--quiet" href="${esc(home)}">${esc(t.featuresPage.backHome)}</a>`;
  }

  return `
        <aside class="page-cta">
          <div>
            <h2>${I(isLive ? t.featuresPage.ctaTitleLive : t.featuresPage.ctaTitlePre)}</h2>
            <p>${I(isLive ? t.featuresPage.ctaBodyLive : t.featuresPage.ctaBodyPre)}</p>
          </div>
          <div class="page-cta__actions">${actions}</div>
        </aside>`;
}

function renderContinueBand({ href, title, cta, t }) {
  const cb = t.continueBand;
  return `
        <a class="continue-band" href="${esc(href)}" data-continue-home aria-labelledby="continue-band-cta continue-band-title">
          <div class="continue-band__copy">
            <p class="continue-band__kicker mono">${esc(cb.kicker)}</p>
            <p class="continue-band__title" id="continue-band-title">${esc(title)}</p>
            <p class="continue-band__hint mono" id="continue-band-hint" aria-hidden="true">${esc(cb.scrollHint)}</p>
          </div>
          <span class="btn btn--primary continue-band__btn" id="continue-band-cta" aria-hidden="true">${esc(cta)}</span>
          <span class="continue-band__progress" aria-hidden="true"><span></span></span>
        </a>`;
}

// Optional "read more" link under a trade tab's text (e.g. the English /nesting/ page under CNC, laser & sheet metal).
function renderTabLink(link) {
  return link ? `\n              <p class="tab-more"><a href="${esc(link.href)}">${esc(link.label)}</a></p>` : '';
}

function bandIndex(num, tag, titleId, title, lede, extra = '') {
  return `<div class="band__index">
          <p class="band__kicker mono"><span class="band__num">${esc(num)}</span> ${esc(tag)}</p>
          <h2 id="${esc(titleId)}">${title}</h2>
          ${lede ? `<p class="band__lede">${lede}</p>` : ''}
          ${extra}
        </div>`;
}

const YT_PLAY_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8.5 6.2v11.6L18.2 12 8.5 6.2Z" fill="currentColor"/></svg>';
const YT_CLOCK_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12 7.5V12l3.2 2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';

function renderYtCard(v, { lang, t, isFeatured = false, compact = false, headingTag = 'h3', filterable = false, catLabel = '' }) {
  const loc = v[lang];
  const isLiveVid = v.status === 'live' && Boolean(v.youtubeId);
  const ytHref = isLiveVid ? `https://www.youtube.com/watch?v=${encodeURIComponent(v.youtubeId)}` : '';
  const cmds = Array.isArray(v.commands) ? v.commands : [];
  const cmdsHtml = cmds.length
    ? `<ul class="cmd-tags mono" aria-label="${esc(t.a11y.commands)}">${cmds.map((c) => `<li>${esc(c)}</li>`).join('')}</ul>`
    : '';
  const posterSizes = isFeatured
    ? '(min-width: 900px) 520px, 100vw'
    : (compact ? '(min-width: 1081px) 380px, (min-width: 901px) 46vw, 100vw' : '(min-width: 900px) 360px, 100vw');
  const posterSrcset = v.posterSm && v.posterSm !== v.poster
    ? ` srcset="${esc(v.posterSm)} 640w, ${esc(v.poster)} ${v.posterW}w" sizes="${posterSizes}"`
    : '';
  const filterAttrs = filterable
    ? ` data-cat="${esc(v.category || '')}" data-search="${esc(`${loc.title} ${loc.summary} ${loc.kicker} ${catLabel} ${cmds.join(' ')}`.toLowerCase())}"`
    : '';
  const thumbInner = `
            <div class="yt-thumb">
              <img src="${esc(v.poster)}"${posterSrcset} width="${v.posterW}" height="${v.posterH}" loading="lazy" decoding="async" alt="${esc(loc.title)}">
              <span class="yt-thumb__scrim" aria-hidden="true"></span>
              <span class="yt-thumb__badge ${isLiveVid ? 'yt-thumb__badge--play' : 'yt-thumb__badge--soon'}" aria-hidden="true">${isLiveVid ? YT_PLAY_SVG : YT_CLOCK_SVG}</span>
              <span class="yt-thumb__dur mono">${esc(v.duration)}</span>
            </div>`;
  const bodyInner = `
            <div class="yt-card__body">
              <div class="yt-card__meta mono">
                <span class="tag">${esc(loc.kicker)}</span>
                <span class="yt-card__lang">${esc(isLiveVid ? loc.langBadge : t.yt.comingSoonBadge)}</span>
              </div>
              <${headingTag}>${esc(loc.title)}</${headingTag}>
              <p>${esc(loc.summary)}</p>
              ${cmdsHtml}
              <p class="yt-card__cta mono">${isLiveVid ? esc(t.yt.watchCta) : esc(t.yt.comingSoonNote)}</p>
            </div>`;
  const cls = `yt-card${isFeatured ? ' yt-card--featured' : ''}${compact && !isFeatured ? ' yt-card--compact' : ''}${isLiveVid ? '' : ' yt-card--upcoming'}`;
  if (isLiveVid) {
    return `
          <a class="${cls}" href="${esc(ytHref)}" target="_blank" rel="noopener" aria-label="${esc(t.yt.ariaWatchPrefix)} ${esc(loc.title)}" data-track-event="youtube_click" data-track-label="${esc(v.id)}"${filterAttrs}>
            ${thumbInner}
            ${bodyInner}
          </a>`;
  }
  return `
          <article class="${cls}" aria-label="${esc(loc.title)}"${filterAttrs}>
            ${thumbInner}
            ${bodyInner}
          </article>`;
}

export function renderHomePage({ t, lang, config, vars, featuresData, releasesData = { releases: [] }, videosData, youtubeData = { channel: { url: '' }, videos: [] }, compareData, jsonLdTag, tabLinks = {} }) {
  const I = (s) => esc(interpolate(s, vars));
  const hasDl = Boolean(config.downloads?.primary?.url);
  const hasDemo = Boolean(config.demo?.url);
  const isLive = hasDl || hasDemo;
  const storeCfg = config.downloads?.microsoftStore || {};
  const storeEnabled = hasDl && storeCfg.enabled === true && Boolean(storeCfg.url);
  const storeHref = storeCfg.redirectPath || storeCfg.url || '';
  // Open the installed Store without requiring Microsoft's web installer.
  // Keep the HTTPS listing available for browsers without the Windows handler.
  const storeAppHref = storeEnabled && /^[A-Z0-9]{12}$/.test(storeCfg.storeId || '')
    ? `ms-windows-store://pdp/?ProductId=${storeCfg.storeId}` : '';
  const primaryHref = config.downloads?.primary?.redirectPath || config.downloads?.primary?.url || '';
  const isGhReleaseDl = hasDl && /^https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/releases\/download\/v[^/\s]+\//.test(String(config.downloads?.primary?.url || '').trim());
  const videosHref = pageUrl(lang, 'videos');
  const tradesHref = pageUrl(lang, 'trades');
  const featuresHref = pageUrl(lang, 'features');
  const changelogHref = pageUrl(lang, 'changelog');
  const feedbackHref = pageUrl(lang, 'feedback');
  const cookiesHref = pageUrl(lang, 'cookies');

  const featuredCandidates = featuresData.items
    .map((item, idx) => ({ item, idx }))
    .filter(({ item }) => item.featured)
    .sort((a, b) => cmpSemverDesc(a.item.since, b.item.since) || (a.idx - b.idx));
  const featured = PERSONA_ORDER
    .map((p) => featuredCandidates.find(({ item }) => item.persona === p)?.item)
    .filter(Boolean);

  let heroActions = '';
  if (hasDemo && hasDl) {
    let secondaryHeroCta = `<a class="btn btn--quiet btn--lg" href="#download">${DL_ICON} ${I(t.hero.ctaDownload)}</a>`;
    if (isGhReleaseDl) {
      const defHref = storeEnabled ? '#download' : '#download';
      const defLabel = storeEnabled ? I(t.hero.ctaWinDownload) : I(t.hero.ctaWinExe);
      const defTrack = storeEnabled ? 'hero-win-download' : 'hero-download';
      // All hero OS variants route to the #download section (never a direct binary download), same as the topbar Download button.
      const winHrefAttr = '#download';
      const winLabelAttr = storeEnabled ? I(t.hero.ctaWinDownload) : I(t.hero.ctaWinExe);
      const winTrackAttr = storeEnabled ? 'hero-win-download' : 'hero-win-setup';
      const winModeAttr = ' data-win-icon="dl"';
      const iconHtml = `<span class="btn__icon-wrap" data-os-icon="dl">${DL_ICON}</span>`;
      secondaryHeroCta = `<a class="btn btn--quiet btn--lg" href="${esc(defHref)}" data-os-hero-cta data-track-event="cta_download" data-track-label="${esc(defTrack)}" data-win-href="${esc(winHrefAttr)}" data-win-label="${winLabelAttr}" data-win-track="${esc(winTrackAttr)}"${winModeAttr} data-mac-href="#download" data-mac-label="${I(t.hero.ctaMacDmg)}" data-mac-track="hero-macos-dmg" data-mac-icon="dl" data-linux-href="#download" data-linux-label="${I(t.hero.ctaLinuxAppImage)}" data-linux-track="hero-linux-appimage" data-linux-icon="dl" data-fallback-href="#download" data-fallback-label="${I(t.hero.ctaDesktopFallback)}" data-fallback-track="hero-download" data-fallback-icon="dl">${iconHtml} <span data-os-cta-label>${defLabel}</span></a>`;
    }
    heroActions = `
          <a class="btn btn--primary btn--lg" href="${esc(startHref(config))}" data-track-event="cta_launch_app" data-track-label="hero">${APP_ICON} ${I(t.hero.ctaTry)}</a>
          ${secondaryHeroCta}`;
  } else if (hasDemo) {
    heroActions = `
          <a class="btn btn--primary btn--lg" href="${esc(startHref(config))}" data-track-event="cta_launch_app" data-track-label="hero">${APP_ICON} ${I(t.hero.ctaTry)}</a>
          <a class="btn btn--quiet btn--lg" href="${esc(featuresHref)}">${I(t.hero.ctaFeatures)}</a>`;
  } else if (hasDl) {
    heroActions = `
          <a class="btn btn--primary btn--lg" href="#download">${DL_ICON} ${I(t.hero.ctaDownload)}</a>
          <a class="btn btn--quiet btn--lg" href="${esc(featuresHref)}">${I(t.hero.ctaFeatures)}</a>`;
  } else {
    heroActions = `
          <a class="btn btn--primary btn--lg" href="#familiar">${I(t.hero.ctaSeeWork)}</a>
          <a class="btn btn--quiet btn--lg" href="${esc(featuresHref)}">${I(t.hero.ctaFeatures)}</a>`;
  }

  const fkeys = lang === 'da' ? FKEYS_DA : FKEYS_EN;
  const globalPreviewSet = new Set(vars?._previewCommands || []);
  const hasAnyPreview = (vars?.stats?.previewCommands ?? globalPreviewSet.size) > 0;
  const renderMaturityPill = (maturity) => (
    maturity === 'preview'
      ? `<span class="tag tag--preview">${esc(t.featuresPage.statusPreview)}</span>`
      : (maturity === 'mixed'
          ? `<span class="tag tag--preview">${esc(t.featuresPage.statusMixed)}</span>`
          : '')
  );
  const previewNoticeHtml = hasAnyPreview && t.s2.previewNotice
    ? `<p class="preview-note mono"><span class="tag tag--preview">${esc(t.featuresPage.statusPreview)}</span> <span>${I(t.s2.previewNotice)}</span></p>`
    : '';

  const tradeTabs = t.s2.tabs.map((tab, idx) => {
    const tabExp = tab._maturity && tab._maturity !== 'core'
      ? ` <span class="studio-tab__flag mono">${esc(t.s2.tabExpShort)}</span>`
      : '';
    return `<button class="studio-tab" type="button" role="tab" id="ind-tab-${esc(tab.id)}" aria-controls="ind-${esc(tab.id)}" aria-selected="${idx === 0 ? 'true' : 'false'}"><span class="studio-tab__code mono" aria-hidden="true">${esc(tab.code)}</span>${esc(tab.label)}${tabExp}</button>`;
  }).join('\n            ');

  const tradePanels = t.s2.tabs.map((tab) => {
    const tabPrevSet = new Set(tab._previewCommands || []);
    const tabBadge = renderMaturityPill(tab._maturity);
    return `
          <div class="studio-panel" role="tabpanel" id="ind-${esc(tab.id)}" aria-labelledby="ind-tab-${esc(tab.id)}" tabindex="0">
            <figure class="media-frame studio-panel__figure">
              <div class="media-frame__body">
                <button class="studio-zoom" type="button" aria-label="${esc(t.a11y.openLargerPrefix)} ${esc(tab.imgAlt)}" data-full="${esc(tab.imgFull)}" data-caption="${esc(tab.zoomCap)}">
                  <img src="${esc(tab.imgThumb)}" srcset="${esc(tab.imgThumb)} 960w, ${esc(tab.imgFull)} ${tab.imgW}w" sizes="(min-width: 1180px) 680px, (min-width: 1080px) 58vw, 100vw" width="${tab.imgW}" height="${tab.imgH}" loading="lazy" decoding="async" alt="${esc(tab.imgAlt)}">
                </button>
              </div>
              <figcaption class="media-frame__caption mono">${esc(tab.figCap)}</figcaption>
            </figure>
            <div class="studio-panel__body">
              <div class="studio-panel__kicker-row mono"><p class="studio-panel__kicker">${esc(tab.kicker)}</p>${tabBadge}</div>
              <h3>${esc(tab.title)}</h3>
              <p>${esc(tab.body)}</p>${renderTabLink(tabLinks[tab.id])}
              <h4 class="label mono">${esc(t.s2.typicalLabel)}</h4>
              <ul class="dash-list">${tab.typical.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
              <h4 class="label mono">${esc(t.s2.cmdsLabel)}</h4>
              <ul class="cmd-tags mono" aria-label="${esc(t.a11y.commands)}">${tab.cmds.map((c) => `<li${tabPrevSet.has(c) ? ' class="is-preview-cmd"' : ''}>${esc(c)}</li>`).join('')}</ul>
            </div>
          </div>`;
  }).join('');

  const featuredCards = featured.map((item) => {
    const loc = item[lang];
    const previewSet = new Set(item._previewCommands || []);
    const maturityBadge = item._maturity === 'preview'
      ? `<span class="tag tag--preview">${esc(t.featuresPage.statusPreview)}</span>`
      : (item._maturity === 'mixed'
          ? `<span class="tag tag--preview">${esc(t.featuresPage.statusMixed)}</span>`
          : '');
    return `
          <article class="feature-card">
            <div class="feature-card__top mono"><span class="tag">${esc(loc.audience)}</span>${maturityBadge}<span class="feature-card__ver">v${esc(item.since)}</span></div>
            <h3><a class="feature-card__link" href="${esc(featuresHref)}#feat-${esc(item.id)}">${esc(loc.title)}</a></h3>
            <p>${esc(loc.summary)}</p>
            <ul class="cmd-tags mono" aria-label="${esc(t.a11y.commands)}">${item.commands.map((c) => `<li${previewSet.has(c) ? ' class="is-preview-cmd"' : ''}>${esc(c)}</li>`).join('')}</ul>
          </article>`;
  }).join('');

  const CMP_ICONS = {
    no: '<svg class="cmp-ico" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><circle cx="6" cy="6" r="5.2" fill="none" stroke="currentColor" stroke-width="1.4"/><line x1="3.4" y1="6" x2="8.6" y2="6" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
    man: '<svg class="cmp-ico" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><circle cx="6" cy="6" r="5.2" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M3.2 6.3c.8-1.1 1.7-1.1 2.8 0s2 1.1 2.8 0" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>',
    part: '<svg class="cmp-ico" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><circle cx="6" cy="6" r="5.2" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M6 1.2a4.8 4.8 0 0 1 0 9.6z" fill="currentColor"/></svg>',
    exp: '<svg class="cmp-ico" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><circle cx="6" cy="6" r="5.2" fill="none" stroke="currentColor" stroke-width="1.4" stroke-dasharray="2.2 1.4"/><circle cx="6" cy="6" r="1.8" fill="currentColor"/></svg>',
    auto: '<svg class="cmp-ico" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><circle cx="6" cy="6" r="5.2" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M3.4 6.2 5.2 8l3.5-3.8" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  };
  const renderCmpBadge = (level, label) => {
    const icon = CMP_ICONS[level];
    if (!icon) throw new Error(`Unknown compare rating level "${level}"`);
    return `<span class="cmp-badge cmp-badge--${esc(level)} mono">${icon}${esc(label)}</span>`;
  };
  const cmpColClasses = ['cmp__desk', '', 'cmp__div-left', 'cmp__div-paid cmp__paid', 'cmp__paid'];
  const compareLegend = compareData.legend
    .map((item) => `<span class="cmp-legend__item">${renderCmpBadge(item.level, item[lang].label)} <span>${esc(item[lang].desc)}</span></span>`)
    .join('\n          ');
  const compareGroupHeads = compareData.groups
    .map((g) => {
      const cls = ['cmp__grp', `cmp__grp--${g.id}`, g.id === 'hybrid' ? 'cmp__div-left' : '', g.id === 'paid' ? 'cmp__div-paid' : ''].filter(Boolean).join(' ');
      return `<th colspan="${g.span}" scope="colgroup" class="${cls} mono">${esc(g[lang])}</th>`;
    })
    .join('');
  const compareProductHeads = compareData.products
    .map((p, idx) => {
      const cls = cmpColClasses[idx] ? ` class="${cmpColClasses[idx]}"` : '';
      return `<th scope="col"${cls}>${esc(p.name)}<span class="cmp__sub mono">${esc(p.sub)}</span></th>`;
    })
    .join('');
  const totalCompareRows = compareData.sections.reduce((n, s) => n + s.rows.length, 0);
  const statusAllMsg = t.s5.statusAll.replace('{{sections}}', String(compareData.sections.length));
  const compareSections = compareData.sections
    .map((sec) => {
      const secHeading = sec[lang];
      const isOpen = Boolean(sec.defaultOpen);
      const rowsHtml = sec.rows
        .map((row) => {
          const r = row[lang];
          const capText = interpolate(r.cap, vars);
          const searchParts = [secHeading, capText, ...r.cells.flatMap(([, badge, detail]) => [badge, interpolate(detail, vars)])];
          const searchBlob = searchParts.join(' ').toLowerCase();
          const tds = r.cells
            .map(([level, badgeLabel, detail], idx) => {
              const cls = cmpColClasses[idx] ? ` class="${cmpColClasses[idx]}"` : '';
              return `<td${cls}><div class="cmp-cell">${renderCmpBadge(level, badgeLabel)}<span class="cmp-detail">${I(detail)}</span></div></td>`;
            })
            .join('');
          return `<tr class="cmp__row" data-cmp-row data-search="${esc(searchBlob)}"><th scope="row">${esc(capText)}</th>${tds}</tr>`;
        })
        .join('\n              ');
      return `<tbody data-cmp-section="${esc(sec.id)}" data-default-open="${isOpen ? 'true' : 'false'}">
              <tr class="cmp__sec"><th colspan="6" scope="rowgroup"><button type="button" class="cmp__toggle mono" aria-expanded="${isOpen ? 'true' : 'false'}" data-cmp-toggle><span class="cmp__chev" aria-hidden="true">▾</span><span class="cmp__sec-title">${esc(secHeading)}</span><span class="cmp__sec-count" data-cmp-sec-count>${sec.rows.length} ${esc(t.s5.rowsSuffix)}</span></button></th></tr>
              ${rowsHtml}
            </tbody>`;
    })
    .join('\n            ');

  const woodBody = (config.media?.woodCaptureReady || isLive) ? t.s2.woodBodyLive : t.s2.woodBodyPre;
  const occasionalBody = hasDemo ? t.s2.occasionalBodyDemo : t.s2.occasionalBodyNoDemo;
  const occasionalHref = hasDemo ? startHref(config) : '#download';
  const occasionalCta = hasDemo ? t.s2.occasionalCtaDemo : (hasDl ? t.s2.occasionalCtaDl : t.s2.occasionalCtaPre);

  const soloLinks = [];
  if (config.links?.repository) soloLinks.push(`<a href="${esc(config.links.repository)}" rel="noopener">${esc(t.s6.linksRepo)}</a>`);
  if (config.links?.issues) soloLinks.push(`<a href="${esc(config.links.issues)}" rel="noopener">${esc(t.s6.linksIssues)}</a>`);
  const soloLinksHtml = soloLinks.length
    ? `<nav class="solo-links mono" aria-label="${esc(t.s6.linksHeading)}">${soloLinks.join(' <span aria-hidden="true">·</span> ')}</nav>`
    : '';

  // Curated YouTube video guides showcase on homepage (1 featured + 2 highlights = 3 videos; full searchable catalog at /videos/)
  const ytVideos = youtubeData?.videos || [];
  const ytFeatured = ytVideos.find((v) => v.featured) || ytVideos[0] || null;
  const ytHomePicks = ytVideos.filter((v) => v !== ytFeatured && v.homePick);
  const ytGridItems = (ytHomePicks.length ? ytHomePicks : ytVideos.filter((v) => v !== ytFeatured)).slice(0, 2);

  const ytAllVideosCta = String(t.yt.allVideosCta || '').replace('{{count}}', String(ytVideos.length));
  const ytChannelActions = [
    `<a class="btn btn--primary" href="${esc(videosHref)}">${esc(ytAllVideosCta)}</a>`,
    youtubeData?.channel?.url
      ? `<a class="btn btn--quiet" href="${esc(youtubeData.channel.url)}" target="_blank" rel="noopener" data-track-event="youtube_click" data-track-label="channel">${esc(t.yt.channelCta)}</a>`
      : '',
  ].filter(Boolean).join('\n            ');
  const ytChannelBarHtml = `<div class="yt-channel-bar">
          <p class="yt-channel-bar__note">${esc(t.yt.channelNote)}</p>
          <div class="yt-channel-bar__actions">
            ${ytChannelActions}
          </div>
        </div>`;

  const ytSectionHtml = ytVideos.length
    ? `
    <section class="band band--subtle" id="videos" aria-labelledby="videos-title">
      <div class="container band__layout">
        ${bandIndex(t.yt.num, t.yt.tag, 'videos-title', I(t.yt.title), I(t.yt.lede))}
        <div class="band__content">
          <div class="yt-showcase">
            ${ytFeatured ? renderYtCard(ytFeatured, { lang, t, isFeatured: true, headingTag: 'h3' }) : ''}
            ${ytGridItems.length ? `<div class="yt-grid">${ytGridItems.map((v) => renderYtCard(v, { lang, t, isFeatured: false, headingTag: 'h3' })).join('')}</div>` : ''}
            ${ytChannelBarHtml}
          </div>
        </div>
      </div>
    </section>`
    : '';

  let s7Title = t.s7.titlePre;
  let s7Lede = t.s7.ledePre;
  if (hasDemo && hasDl) { s7Title = t.s7.titleLiveBoth; s7Lede = t.s7.ledeLiveBoth; }
  else if (hasDemo) { s7Title = t.s7.titleLiveDemo; s7Lede = t.s7.ledeLiveDemo; }
  else if (hasDl) { s7Title = t.s7.titleLiveDl; s7Lede = t.s7.ledeLiveDl; }

  const installerNote = lang === 'da' ? config.downloads.installer.noteDa : config.downloads.installer.note;
  const winSourceNote = lang === 'da' ? config.downloads.primary.sourceNoteDa : config.downloads.primary.sourceNote;
  const demoSourceNote = lang === 'da' ? config.demo.sourceNoteDa : config.demo.sourceNote;
  const sizeBadge = config.downloads?.primary?.size ? ` · ${esc(config.downloads.primary.size)}` : '';
  const hasSha = Boolean(config.downloads?.primary?.sha256Url);
  const shaHref = config.downloads?.primary?.redirectPath
    ? `${config.downloads.primary.redirectPath}-sha256`
    : (config.downloads?.primary?.sha256Url || '');

  let downloadBodyHtml = '';
  if (!isLive) {
    downloadBodyHtml = `
        <div class="download-grid">
          <div class="download-card">
            <p class="mono download-card__ver">Desk2D v${esc(config.release.version)} · ${esc(t.changelogPage.releasedLabelPre)}</p>
            <h3>${I(t.s7.preCardTitle)}</h3>
            <ul class="tick-list tick-list--tight">
              ${t.s7.preItems.map((it) => `<li>${esc(it)}</li>`).join('\n              ')}
            </ul>
            <p class="download-card__note">${esc(t.s7.autosaveNote)}</p>
          </div>
        </div>`;
  } else if (hasDemo && !hasDl) {
    const demoSrcLink = config.demo.sourceUrl
      ? `<a href="${esc(config.demo.sourceUrl)}"${config.demo.sourceUrl.startsWith('http') ? ' rel="noopener"' : ''}>${esc(t.s7.sourceLink)}</a>. `
      : '';
    const demoOnlyCells = [
      `<div><h4 class="label mono">${esc(t.s7.browserSourceLabel)}</h4><p>${demoSrcLink}${esc(demoSourceNote)}</p></div>`,
      `<div><h4 class="label mono">${I(t.s7.winTitle)}</h4><p>${esc(t.s7.pendingWinNote)}</p></div>`,
      `<div><h4 class="label mono">${esc(t.s7.reqLabel)}</h4><p>${esc(t.s7.reqBodyDemo)}</p></div>`,
    ];
    if (config.links?.repository) {
      demoOnlyCells.splice(2, 0, `<div><h4 class="label mono">${esc(t.s7.repoLabel)}</h4><p><a href="${esc(config.links.repository)}" rel="noopener">${esc(t.s7.repoLink)}</a></p></div>`);
    }
    downloadBodyHtml = `
        <div class="download-grid">
          <div class="download-banner">
            <div>
              <h3>${esc(t.s7.browserTitle)}</h3>
              <p class="download-card__meta mono">${esc(lang === 'da' ? config.release.browserPlatformDa : config.release.browserPlatform)}</p>
              <p>${esc(t.s7.browserBody)}</p>
            </div>
            <div><a class="btn btn--primary btn--lg" href="${esc(startHref(config))}" data-track-event="cta_launch_app" data-track-label="download-section">${APP_ICON} ${esc(t.s7.browserBtn)}</a></div>
          </div>
          <div class="download-card download-card--spec">
            <div class="spec-grid">${demoOnlyCells.join('')}</div>
            <p class="download-card__note">${esc(t.s7.autosaveNote)}</p>
          </div>
        </div>`;
  } else {
    const inst = config.downloads?.installer;
    const hasInstallerDl = Boolean(inst?.url);
    const portableHref = inst?.redirectPath || inst?.url || '/dl/win-portable';

    // 3-layer progressive disclosure:
    // Layer 1: Single OS-adapted Recommended card
    const installerLink = `<a href="${esc(primaryHref)}" download data-track-event="cta_download" data-track-label="win-setup-alt" class="btn btn--primary btn--lg install-exe">${DL_ICON} ${esc(t.s7.recWinStoreAltLink)}</a>`;
    const downloadNotice = `<p class="install-notice" data-edge="${esc(t.s7.installEdge)}" data-chrome="${esc(t.s7.installChrome)}">${esc(t.s7.installNotice)}</p>`;
    const safetyHelp = `<details class="install-safety">
              <summary>${esc(t.s7.installHelp)}</summary>
              <p>${esc(t.s7.installWarning)} ${hasSha ? `<a href="${esc(shaHref)}">${esc(t.a11y.sha256)}</a>` : ''}</p>
            </details>`;
    const winStoreFallbackHtml = `<details class="install-help" data-store-fallback data-install-options>
              <summary>${esc(t.s7.recWinStoreAltPrefix)}</summary>
              <div class="download-rec__fallback">
                <div class="download-rec__fallback-head">
                  <p class="download-rec__fallback-title" data-install-title aria-live="polite" data-question="${esc(t.s7.recWinStoreFallbackTitle)}">${esc(t.s7.installRemote)}</p>
                  <button type="button" class="download-rec__fallback-close" data-store-fallback-close aria-label="${esc(t.s7.recWinStoreFallbackCloseAria)}">&times;</button>
                </div>
                <p class="download-rec__fallback-body">${esc(t.s7.recWinStoreFallbackBody)}</p>
                ${downloadNotice}
                <div class="download-rec__fallback-actions">
                  ${installerLink}
                  ${hasDemo ? `<a href="${esc(startHref(config))}" data-track-event="cta_launch_app" data-track-label="win-store-fallback-browser">${esc(t.s7.recWinStoreFallbackBrowserBtn)}</a>` : ''}
                </div>
                ${safetyHelp}
                <a href="${esc(feedbackHref)}">${esc(t.s7.recWinStoreReport)}</a>
              </div>
            </details>`;

    const winRecPanel = storeEnabled
      ? `<div class="download-rec__panel" data-os-panel="windows">
            <div class="download-rec__copy">
              <div class="download-rec__meta-row mono">
                <span class="tag tag--accent">${esc(t.s7.recBadgeWin)}</span>
                <span class="download-rec__ver">v${esc(config.release.version)} · ${esc(config.release.date)}</span>
              </div>
              <h3>${esc(t.s7.recWinStoreTitle)}</h3>
              <p class="download-rec__trust">${esc(t.s7.recWinStoreTrust)}</p>
            </div>
            <div class="download-rec__action">
              <a class="btn btn--primary btn--lg" href="${esc(storeAppHref || storeHref)}"${storeAppHref ? '' : ' target="_blank" rel="noopener"'} data-store-cta data-track-event="cta_download" data-track-label="win-store">${STORE_ICON} ${esc(t.s7.recWinStoreBtn)}</a>
              ${hasDemo ? `<a href="${esc(startHref(config))}" data-track-event="cta_launch_app" data-track-label="win-store-alt-browser">${esc(t.s7.recWinStoreAltBrowser)}</a>` : ''}
            </div>
            ${winStoreFallbackHtml}
          </div>`
      : `<div class="download-rec__panel" data-os-panel="windows">
            <div class="download-rec__copy">
              <div class="download-rec__meta-row mono">
                <span class="tag tag--accent">${esc(t.s7.recBadgeWin)}</span>
                <span class="download-rec__ver">v${esc(config.release.version)} · ${esc(config.release.date)}${sizeBadge}</span>
              </div>
              <h3>${I(t.s7.recWinExeTitle)}</h3>
              <p class="download-rec__trust">${I(t.s7.recWinExeTrust)}</p>
              <p class="download-rec__hint">${esc(hasSha ? t.s7.recWinExeSmartScreenSha : t.s7.recWinExeSmartScreenNoSha)}${hasSha ? ` · <a href="${esc(shaHref)}">${esc(t.a11y.sha256)}</a>` : ''}</p>
            </div>
            <div class="download-rec__action">
              ${downloadNotice}
              <a class="btn btn--primary btn--lg" href="${esc(primaryHref)}" download data-track-event="cta_download" data-track-label="win-setup">${DL_ICON} ${I(t.s7.recWinExeBtn)}</a>
              ${hasDemo ? `<p class="download-rec__alt">${esc(t.s7.recWinExeAltPrefix)} <a href="${esc(startHref(config))}" data-track-event="cta_launch_app" data-track-label="download-rec-alt">${esc(t.s7.recWinExeAltLink)}</a></p>` : ''}
            </div>
          </div>`;

    const macRecPanel = isGhReleaseDl
      ? `<div class="download-rec__panel" data-os-panel="macos" hidden>
            <div class="download-rec__copy">
              <div class="download-rec__meta-row mono">
                <span class="tag tag--accent">${esc(t.s7.recBadgeMac)}</span>
                <span class="download-rec__ver">v${esc(config.release.version)} · ${esc(config.release.date)}</span>
              </div>
              <h3>${esc(t.s7.recMacTitle)}</h3>
              <p class="download-rec__trust">${esc(t.s7.recMacTrust)}</p>
            </div>
            <div class="download-rec__action">
              <a class="btn btn--primary btn--lg" href="/dl/macos-dmg" download data-track-event="cta_download" data-track-label="macos-dmg-rec">${DL_ICON} ${esc(t.s7.recMacBtn)}</a>
              ${hasDemo ? `<p class="download-rec__alt">${esc(t.s7.recAltBrowserPrefix)} <a href="${esc(startHref(config))}" data-track-event="cta_launch_app" data-track-label="download-rec-mac-alt">${esc(t.s7.recAltBrowserLink)}</a></p>` : ''}
            </div>
          </div>`
      : '';

    const linuxRecPanel = isGhReleaseDl
      ? `<div class="download-rec__panel" data-os-panel="linux" hidden>
            <div class="download-rec__copy">
              <div class="download-rec__meta-row mono">
                <span class="tag tag--accent">${esc(t.s7.recBadgeLinux)}</span>
                <span class="download-rec__ver">v${esc(config.release.version)} · ${esc(config.release.date)}</span>
              </div>
              <h3>${esc(t.s7.recLinuxTitle)}</h3>
              <p class="download-rec__trust">${esc(t.s7.recLinuxTrust)}</p>
            </div>
            <div class="download-rec__action">
              <a class="btn btn--primary btn--lg" href="/dl/linux-appimage" download data-track-event="cta_download" data-track-label="linux-appimage-rec">${DL_ICON} ${esc(t.s7.recLinuxBtn)}</a>
              <p class="download-rec__alt">${esc(t.s7.recLinuxAltPrefix)} <a href="/dl/linux-deb" download data-track-event="cta_download" data-track-label="linux-deb-alt">${esc(t.s7.recLinuxAltLink)}</a></p>
            </div>
          </div>`
      : '';

    const recCardHtml = `<section class="download-rec" data-os-rec aria-label="${esc(t.s7.recRegionAria)}">
            ${winRecPanel}
            ${macRecPanel}
            ${linuxRecPanel}
            ${hasDemo ? `<div class="download-rec__panel" data-os-panel="browser" hidden>
              <div class="download-rec__copy"><h3>${esc(t.s7.installBrowser)}</h3><p class="download-rec__trust">${esc(t.s7.installBrowserHint)}</p></div>
              <a class="btn btn--primary btn--lg" href="${esc(startHref(config))}" data-track-event="cta_launch_app" data-track-label="download-guide">${APP_ICON} ${esc(t.s7.guideBrowserPick)}</a>
            </div>` : ''}
          </section>`;

    // Layer 2: Short 3-point rule of thumb ("Which one should I choose?")
    const guideItems = [];
    if (hasDemo) {
      guideItems.push(`<li>
              <span class="download-guide__num mono">01</span>
              <div class="download-guide__item">
                <p class="download-guide__when">${esc(t.s7.guideBrowserWhen)}</p>
                <p class="download-guide__pick"><a href="${esc(startHref(config))}" data-track-event="cta_launch_app" data-track-label="download-guide">${esc(t.s7.guideBrowserPick)}</a></p>
                <p class="download-guide__note">${esc(t.s7.guideBrowserNote)}</p>
              </div>
            </li>`);
    }
    guideItems.push(`<li>
              <span class="download-guide__num mono">0${guideItems.length + 1}</span>
              <div class="download-guide__item">
                <p class="download-guide__when">${esc(t.s7.guideDesktopWhen)}</p>
                <p class="download-guide__pick">${esc(storeEnabled ? t.s7.guideDesktopPickStore : t.s7.guideDesktopPickExe)}</p>
                <p class="download-guide__note">${esc(storeEnabled ? t.s7.guideDesktopNoteStore : t.s7.guideDesktopNoteExe)}</p>
              </div>
            </li>`);
    guideItems.push(`<li>
              <span class="download-guide__num mono">0${guideItems.length + 1}</span>
              <div class="download-guide__item">
                <p class="download-guide__when">${esc(t.s7.guideOtherWhen)}</p>
                <p class="download-guide__pick"><a href="#other-downloads" data-open-other-downloads>${esc(t.s7.guideOtherPick)}</a></p>
                <p class="download-guide__note">${esc(t.s7.guideOtherNote)}</p>
              </div>
            </li>`);

    const guideCardHtml = `<details class="download-guide">
            <summary>${esc(t.s7.guideTitle)}</summary>
            <ol class="download-guide__list download-guide__list--${guideItems.length}">
              ${guideItems.join('\n              ')}
            </ol>
            <div class="install-guide">
              <strong>${esc(t.s7.installRemote)}</strong>
              <p>${esc(t.s7.installPersonal)}</p>
              ${downloadNotice}
              <div>${installerLink}</div>
              ${safetyHelp}
              ${storeEnabled ? `<p><a href="${esc(storeHref)}" target="_blank" rel="noopener" data-track-event="cta_download" data-track-label="win-store">${esc(t.s7.recWinStoreWeb)}</a> ${storeAppHref ? `· ${esc(config.downloads.microsoftStore.storeId)}` : ''}</p>` : ''}
              ${isGhReleaseDl ? `<p><a href="/dl/win-msi" download data-track-event="cta_download" data-track-label="win-msi">${esc(t.s7.installAdmin)}</a> · ${esc(t.s7.recWinStoreIT)}</p>` : ''}
            </div>
          </details>`;

    // Layer 3: Collapsible <details> with all desktop formats, checksums & GPL-3.0 source
    const instShaHref = inst?.redirectPath ? `${inst.redirectPath}-sha256` : (inst?.sha256Url || '');
    const instSrcHref = inst?.redirectPath ? '/dl/source' : (inst?.sourceUrl || '');
    const winSrcHref = config.downloads?.primary?.redirectPath ? '/dl/source' : (config.downloads?.primary?.sourceUrl || '');

    const platformGridHtml = isGhReleaseDl
      ? `<div class="platform-grid">
              <div class="platform-col">
                <h4 class="label mono">${esc(t.s7.platformWinLabel)}</h4>
                <p class="platform-col__note">${esc(t.s7.platformWinAllNote)}</p>
                ${downloadNotice}
                <div class="platform-links">
                  <a class="platform-link" href="${esc(primaryHref)}" download data-track-event="cta_download" data-track-label="win-setup-more">${PLATFORM_DL_ICON}<span class="platform-link__name">${esc(t.s7.platformWinExe)}</span><span class="platform-link__ext mono">.exe</span></a>
                  <a class="platform-link" href="/dl/win-msi" download data-track-event="cta_download" data-track-label="win-msi">${PLATFORM_DL_ICON}<span class="platform-link__name">${esc(t.s7.platformWinMsi)}</span><span class="platform-link__ext mono">.msi</span></a>${hasInstallerDl ? `\n                  <a class="platform-link" href="${esc(portableHref)}" download data-track-event="cta_download" data-track-label="win-portable">${PLATFORM_DL_ICON}<span class="platform-link__name">${esc(t.s7.platformWinPortable)}</span><span class="platform-link__ext mono">.zip</span></a>` : ''}
                </div>
              </div>
              <div class="platform-col">
                <h4 class="label mono">${esc(t.s7.platformMacLabel)}</h4>
                <p class="platform-col__note">${esc(t.s7.platformMacNote)}</p>
                <div class="platform-links">
                  <a class="platform-link" href="/dl/macos-dmg" download data-track-event="cta_download" data-track-label="macos-dmg">${PLATFORM_DL_ICON}<span class="platform-link__name">${esc(t.s7.platformMacDmg)}</span><span class="platform-link__ext mono">.dmg</span></a>
                </div>
              </div>
              <div class="platform-col">
                <h4 class="label mono">${esc(t.s7.platformLinuxLabel)}</h4>
                <p class="platform-col__note">${esc(t.s7.platformLinuxNote)}</p>
                <div class="platform-links">
                  <a class="platform-link" href="/dl/linux-appimage" download data-track-event="cta_download" data-track-label="linux-appimage">${PLATFORM_DL_ICON}<span class="platform-link__name">${esc(t.s7.platformLinuxAppImage)}</span><span class="platform-link__ext mono">.AppImage</span></a>
                  <a class="platform-link" href="/dl/linux-deb" download data-track-event="cta_download" data-track-label="linux-deb">${PLATFORM_DL_ICON}<span class="platform-link__name">${esc(t.s7.platformLinuxDeb)}</span><span class="platform-link__ext mono">.deb</span></a>
                </div>
              </div>
            </div>
            <p class="download-card__note">${esc(t.s7.otherPlatformsNote)}</p>`
      : '';

    const moreCells = [];
    const checksumLinks = [];
    if (isGhReleaseDl) checksumLinks.push(`<a href="/dl/sha256sums">${esc(t.s7.allChecksumsLink)}</a>`);
    if (hasSha) checksumLinks.push(`<a href="${esc(shaHref)}">${esc(t.s7.winShaLabel)}</a>`);
    if (hasInstallerDl && instShaHref) checksumLinks.push(`<a href="${esc(instShaHref)}">${esc(t.s7.portableShaLabel)}</a>`);
    if (checksumLinks.length) {
      moreCells.push(`<div><h4 class="label mono">${esc(t.s7.checksumsLabel)}</h4><p>${checksumLinks.join(' · ')}</p></div>`);
    }

    if (!isGhReleaseDl) {
      const instHtml = hasInstallerDl
        ? `<a href="${esc(portableHref)}" download data-track-event="cta_download" data-track-label="win-portable">${esc(t.s7.installerLink)}</a>${instShaHref ? ` · <a href="${esc(instShaHref)}">${esc(t.a11y.sha256)}</a>` : ''}${instSrcHref ? ` · <a href="${esc(instSrcHref)}"${instSrcHref.startsWith('http') ? ' rel="noopener"' : ''}>${esc(t.s7.sourceLink)}</a>` : ''}`
        : esc(installerNote);
      moreCells.push(`<div><h4 class="label mono">${I(t.s7.installerLabel)}</h4><p>${instHtml}</p></div>`);
    }

    if (hasDemo) {
      const demoSrcLink = config.demo.sourceUrl
        ? `<a href="${esc(config.demo.sourceUrl)}"${config.demo.sourceUrl.startsWith('http') ? ' rel="noopener"' : ''}>${esc(t.s7.sourceLink)}</a>. `
        : '';
      moreCells.push(`<div><h4 class="label mono">${esc(t.s7.browserSourceLabel)}</h4><p>${demoSrcLink}${esc(demoSourceNote)}</p></div>`);
    }
    if (winSrcHref) {
      const winSrcLink = `<a href="${esc(winSrcHref)}"${winSrcHref.startsWith('http') ? ' rel="noopener"' : ''}>${esc(t.s7.sourceLink)}</a>. `;
      moreCells.push(`<div><h4 class="label mono">${esc(t.s7.winSourceLabel)}</h4><p>${winSrcLink}${esc(winSourceNote)}</p></div>`);
    }
    if (config.links?.repository) {
      const repoClean = String(config.links.repository).replace(/\/+$/, '');
      moreCells.push(`<div><h4 class="label mono">${esc(t.s7.repoLabel)}</h4><p><a href="${esc(config.links.repository)}" rel="noopener">${esc(t.s7.repoLink)}</a></p></div>`);
      if (t.s7.releasesArchiveLabel && t.s7.releasesArchiveLink) {
        moreCells.push(`<div><h4 class="label mono">${esc(t.s7.releasesArchiveLabel)}</h4><p><a href="${esc(`${repoClean}/releases`)}" target="_blank" rel="noopener">${esc(t.s7.releasesArchiveLink)}</a></p></div>`);
      }
    }

    const sysreqHtml = Array.isArray(t.s7.sysreqItems) && t.s7.sysreqItems.length
      ? `<section class="download-sysreq" id="requirements" aria-labelledby="sysreq-title">
            <div class="download-sysreq__head">
              <h3 id="sysreq-title" class="download-sysreq__title mono">${esc(t.s7.sysreqTitle)}</h3>
              <p class="download-sysreq__sub mono">${esc(t.s7.sysreqSub)}</p>
            </div>
            <dl class="sysreq-grid">
              ${t.s7.sysreqItems.map((item) => `<div class="sysreq-item">
                <dt class="label mono">${esc(item.label)}</dt>
                <dd>
                  <p class="sysreq-item__val">${esc(item.value)}</p>
                  <p class="sysreq-item__note">${esc(item.note)}</p>
                </dd>
              </div>`).join('\n              ')}
            </dl>
          </section>`
      : '';

    const detailsHtml = `<details class="download-more" id="other-downloads">
            <summary class="download-more__summary">
              <span class="download-more__head">
                <span class="download-more__title">${esc(t.s7.otherPlatformsTitle)}</span>
                <span class="download-more__sub mono">${I(t.s7.otherPlatformsMeta)}</span>
              </span>
            </summary>
            <div class="download-more__body">
              ${platformGridHtml}
              <div class="download-more__meta">
                <div class="spec-grid">${moreCells.join('')}</div>
                <p class="download-card__note">${esc(t.s7.autosaveNote)}</p>
              </div>
            </div>
          </details>`;

    downloadBodyHtml = `<div class="download-grid">${recCardHtml}${guideCardHtml}${detailsHtml}${sysreqHtml}</div>`;
  }

  const allFaqItems = buildFaqList({ t, config, vars });

  const heroLede = (hasDemo && hasDl) ? t.hero.ledeBoth : (hasDemo ? t.hero.ledeDemo : (hasDl ? t.hero.ledeDl : t.hero.ledePre));
  const heroMeta = (hasDemo && hasDl) ? t.hero.metaBoth : (hasDemo ? t.hero.metaDemo : (hasDl ? t.hero.metaDl : t.hero.metaPre));
  const specPlatformVal = (hasDemo && hasDl) ? t.specs.platformValBoth : (hasDemo ? t.specs.platformValDemo : (hasDl ? t.specs.platformValDl : t.specs.platformValPre));
  const specPlatformKey = (hasDemo && hasDl) ? t.specs.platformKeyBoth : (hasDemo ? t.specs.platformKeyDemo : (hasDl ? t.specs.platformKeyDl : t.specs.platformKeyPre));
  const specItems = [
    {
      val: hasAnyPreview ? '{{stats.coreCommands}}' : '{{stats.commands}}',
      key: hasAnyPreview ? t.specs.commandsKeyPreview : t.specs.commandsKey,
    },
    { val: t.specs.dwgVal, key: t.specs.dwgKey },
    { val: specPlatformVal, key: specPlatformKey },
    { val: t.specs.licenseVal, key: t.specs.licenseKey },
  ];
  const busCopyLine = !isLive ? t.s6.busCopyPre : ((hasDemo && !hasDl) ? t.s6.busCopyDemoOnly : t.s6.busCopyDesktop);
  const s6Cards = [
    ...t.s6.cards,
    {
      title: t.s6.busCardTitle,
      items: [
        isLive ? t.s6.busSourceLive : t.s6.busSourcePre,
        t.s6.busFiles,
        busCopyLine,
      ],
    },
  ];

  const latestRel = releasesData?.releases?.[0] || null;
  const relCount = releasesData?.releases?.length || 0;
  let homeChangelogHtml = '';
  if (latestRel) {
    const relStatus = latestRel.status || (isLive ? 'released' : 'pre-release');
    const isPreRel = relStatus !== 'released';
    const relStatusLabel = isPreRel ? t.changelogPage.releasedLabelPre : t.changelogPage.releasedLabelLive;
    const relHeadline = isPreRel
      ? (lang === 'da' ? (latestRel.headlinePreDa || latestRel.headlineDa) : (latestRel.headlinePreEn || latestRel.headlineEn))
      : (lang === 'da' ? latestRel.headlineDa : latestRel.headlineEn);
    const relSummary = lang === 'da' ? latestRel.summaryDa : latestRel.summaryEn;
    const relItems = (latestRel.highlights || []).slice(0, 3).map((h) => `
          <li class="release-item">
            <div class="release-item__head">
              <span class="tag mono">${esc(lang === 'da' ? h.tagDa : h.tagEn)}</span>
              <ul class="cmd-tags mono" aria-label="${esc(t.a11y.commands)}">${(h.commands || []).map((c) => `<li>${esc(c)}</li>`).join('')}</ul>
            </div>
            <p>${I(lang === 'da' ? h.da : h.en)}</p>
          </li>`).join('');
    const changelogCta = String(t.homeChangelog.cta || '').replace('{{count}}', String(relCount));
    homeChangelogHtml = `
    <section class="band band--subtle" id="changelog" aria-labelledby="changelog-title">
      <div class="container band__layout">
        ${bandIndex(t.homeChangelog.num, t.homeChangelog.tag, 'changelog-title', I(t.homeChangelog.title), I(t.homeChangelog.lede))}
        <div class="band__content">
          <article class="release-entry">
            <div class="release-entry__meta mono"><span class="release-entry__ver">v${esc(latestRel.version)}</span><span>${esc(relStatusLabel)} · ${esc(latestRel.date)}</span></div>
            <h3>${esc(relHeadline)}</h3>
            <p class="release-entry__summary">${esc(relSummary)}</p>
            <ul class="release-entry__list">${relItems}</ul>
          </article>
          <div class="section-more-bar">
            <a class="btn btn--primary" href="${esc(changelogHref)}">${esc(changelogCta)}</a>
          </div>
        </div>
      </div>
    </section>`;
  } else {
    homeChangelogHtml = `
    <section class="band band--subtle" id="changelog" aria-labelledby="changelog-title">
      <div class="container band__layout">
        ${bandIndex(t.homeChangelog.num, t.homeChangelog.tag, 'changelog-title', I(t.homeChangelog.title), I(t.homeChangelog.lede))}
        <div class="band__content">
          <div class="section-more-bar">
            <a class="btn btn--primary" href="${esc(changelogHref)}">${esc(t.s3.changelogLink)}</a>
          </div>
        </div>
      </div>
    </section>`;
  }

  const homeFeedbackActions = [
    `<a class="btn btn--primary" href="${esc(feedbackHref)}">${esc(t.homeFeedback.cta)}</a>`,
    config.links?.issues
      ? `<a class="btn btn--quiet" href="${esc(config.links.issues)}" rel="noopener">${esc(t.homeFeedback.issuesCta)}</a>`
      : '',
  ].filter(Boolean).join('\n            ');
  const homeFeedbackHtml = `
    <section class="band band--canvas" id="feedback" aria-labelledby="feedback-title">
      <div class="container band__layout">
        ${bandIndex(t.homeFeedback.num, t.homeFeedback.tag, 'feedback-title', I(t.homeFeedback.title), I(t.homeFeedback.lede))}
        <div class="band__content">
          <div class="home-feedback-card">
            <div class="home-feedback-card__copy">
              <h3>${esc(t.homeFeedback.cardTitle)}</h3>
              <p>${esc(t.homeFeedback.cardBody)}</p>
            </div>
            <div class="home-feedback-card__actions">
              ${homeFeedbackActions}
            </div>
          </div>
        </div>
      </div>
    </section>`;

  return `${renderHead({
    t,
    lang,
    slug: '',
    title: interpolate(t.meta.homeTitle, vars),
    description: interpolate(t.meta.homeDesc, vars),
    config,
    preloadHero: true,
    jsonLdTag,
  })}
<body>
${renderHeader({ t, lang, slug: '', config })}
  <main id="main">
    <section class="hero-editorial" aria-labelledby="hero-title">
      <div class="container">
        <div class="hero-editorial__grid">
          <div class="hero-copy">
            <p class="hero-copy__eyebrow mono"><span class="hero-copy__dot" aria-hidden="true"></span> <span>${I(isLive ? t.hero.eyebrowLive : t.hero.eyebrowPre)}</span></p>
            <h1 id="hero-title" class="hero-copy__title">${I(t.hero.titleLead)}<br><span class="hero-copy__accent">${I(t.hero.titleAccent)}</span></h1>
            <p class="hero-copy__lede">${I(heroLede)}</p>
            ${renderPhonePath(t.phone, { url: `${config.siteUrl}${pageUrl(lang, '')}`, filmHref: ytVideos.length ? '#videos' : videosHref, downloadHref: '#download' })}
            <div class="hero-copy__actions">${heroActions}</div>
            <ul class="hero-copy__facts mono" aria-label="${esc(t.a11y.releaseFacts)}">
              ${heroMeta.map((m) => `<li>${I(m)}</li>`).join('')}
            </ul>
          </div>
          <aside class="hero-aside" aria-label="${esc(t.a11y.keyFacts)}">
            <dl class="hero-aside__list">
              ${specItems.map((s) => `<div class="hero-aside__row"><dd class="hero-aside__val">${I(s.val)}</dd><dt class="hero-aside__key mono">${I(s.key)}</dt></div>`).join('\n              ')}
            </dl>
            <ul class="hero-trust mono" aria-label="${esc(t.a11y.keyFacts)}">
              ${(t.hero.trustPills || []).map((pill) => `<li>${esc(pill)}</li>`).join('')}
            </ul>
          </aside>
        </div>
        <figure class="hero-showcase">
          <p class="hero-showcase__dim mono" aria-hidden="true">${I(t.hero.frameDim)}</p>
          <div class="hero-showcase__frame">
            <picture>
              <source media="(max-width: 560px)" srcset="/media/arch-plan-canvas-800.webp 800w, /media/arch-plan-canvas-1360.webp 1360w" sizes="100vw" width="1360" height="960">
              <img src="/media/arch-plan-1600.webp" srcset="/media/arch-plan-960.webp 960w, /media/arch-plan-1600.webp 1600w, /media/arch-plan-2400.webp 2400w" sizes="(min-width: 1340px) 1290px, 100vw" width="2400" height="1350" alt="${I(t.hero.frameAlt)}" fetchpriority="high" decoding="async">
            </picture>
          </div>
          <figcaption class="hero-showcase__bar mono"><span>${I(t.hero.frameCap)}</span><span>${I(t.hero.frameDim)}</span></figcaption>
        </figure>
      </div>
    </section>

    <section class="band band--canvas" id="familiar" aria-labelledby="familiar-title">
      <div class="container band__layout">
        ${bandIndex(t.s1.num, t.s1.tag, 'familiar-title', I(t.s1.title), I(t.s1.lede))}
        <div class="band__content">
        ${renderVideoFigure({
          src: '/media/command-osnap.mp4',
          poster: '/media/command-osnap-poster.webp',
          w: 1680,
          h: 928,
          label: t.s1.videoLabel,
          aria: t.s1.videoAria,
          figCap: t.s1.videoCap,
          transcript: t.s1.videoTranscript,
          t,
          extraClass: 'manual-video',
        })}
        <div class="manual-grid">
          <div class="manual-col">
            <h3 class="label mono">${esc(t.s1.aliasesTitle)}</h3>
            <ul class="key-grid" aria-label="${esc(t.a11y.aliases)}">
              ${KEYCAPS.map(([k, lbl]) => {
                const isExp = globalPreviewSet.has(lbl);
                return `<li${isExp ? ' class="is-preview-cmd"' : ''}><kbd>${esc(k)}</kbd><span>${esc(lbl)}${isExp ? ` <em class="key-grid__flag mono">${esc(t.s2.tabExpShort)}</em>` : ''}</span></li>`;
              }).join('')}
            </ul>
          </div>
          <div class="manual-col">
            <h3 class="label mono">${esc(t.s1.fkeysTitle)}</h3>
            <ul class="fkey-list" aria-label="${esc(t.a11y.fkeys)}">
              ${fkeys.map(([k, lbl]) => `<li><kbd>${esc(k)}</kbd><span>${esc(lbl)}</span></li>`).join('')}
            </ul>
            <p class="band-note">${I(t.s1.fkeysNote)}</p>
          </div>
        </div>
        <div class="editorial-cards editorial-cards--3">
          ${t.s1.cards.map((c) => {
            const cBadge = renderMaturityPill(c._maturity);
            return `<article class="editorial-card">${cBadge ? `<div class="editorial-card__top mono">${cBadge}</div>` : ''}<h3>${I(c.title)}</h3><p>${I(c.body)}</p></article>`;
          }).join('\n          ')}
        </div>
        </div>
      </div>
    </section>
    ${ytSectionHtml}

    <section class="band band--canvas" id="trades" aria-labelledby="trades-title">
      <div class="container band__layout">
        ${bandIndex(t.s2.num, t.s2.tag, 'trades-title', I(t.s2.title), I(t.s2.lede), previewNoticeHtml)}
        <div class="band__content">
        <div class="studio">
          <div class="studio-tabs" role="tablist" aria-label="${esc(t.s2.tabsAria)}">
            ${tradeTabs}
          </div>
          ${tradePanels}
        </div>
        <div class="split-panels">
          <article class="split-panel">
            <div>
              <div class="split-panel__head"><h3>${esc(t.s2.woodTitle)}</h3>${renderMaturityPill(t.s2._woodMaturity)}</div>
              <p>${esc(woodBody)}</p>
              <ul class="cmd-tags mono" aria-label="${esc(t.a11y.commands)}">${t.s2.woodCmds.map((c) => `<li${(t.s2._woodPreviewCommands || []).includes(c) ? ' class="is-preview-cmd"' : ''}>${esc(c)}</li>`).join('')}</ul>
            </div>
            <div class="split-panel__actions">
              <a class="btn btn--primary" href="${esc(tradesHref)}">${esc(t.s2.woodLink)}</a>
            </div>
          </article>
          <article class="split-panel">
            <div>
              <h3>${esc(t.s2.occasionalTitle)}</h3>
              <p>${esc(occasionalBody)}</p>
            </div>
            <div class="split-panel__actions">
              ${hasDemo
                ? `<a class="btn btn--primary" href="${esc(occasionalHref)}" data-track-event="cta_launch_app" data-track-label="trades">${APP_ICON} ${esc(occasionalCta)}</a>`
                : `<a class="btn btn--quiet" href="${esc(occasionalHref)}">${esc(occasionalCta)}</a>`}
            </div>
          </article>
        </div>
        </div>
      </div>
    </section>

    <section class="band band--subtle" id="wishes" aria-labelledby="wishes-title">
      <div class="container band__layout">
        ${bandIndex(t.s3.num, t.s3.tag, 'wishes-title', I(t.s3.title), I(t.s3.lede), previewNoticeHtml)}
        <div class="band__content">
        <div class="showcase-block">
          <div class="showcase-block__head">
            <h3 class="label mono">${esc(t.s3.latestHeading)}</h3>
          </div>
          <div class="editorial-cards editorial-cards--2">
            ${featuredCards}
          </div>
          <div class="section-more-bar">
            <a class="btn btn--primary" href="${esc(featuresHref)}">${esc(t.s3.allFeaturesLink)}</a>
          </div>
        </div>
        </div>
      </div>
    </section>

    <section class="band band--canvas" id="formats" aria-labelledby="formats-title">
      <div class="container band__layout">
        ${bandIndex(t.s4.num, t.s4.tag, 'formats-title', I(t.s4.title), I(t.s4.lede))}
        <div class="band__content">
        <div class="formats-grid">
          <div>
            <dl class="spec-table">
              ${t.s4.formats.map((f) => `<div><dt class="mono">${esc(f.dt)}</dt><dd>${esc(f.dd)}</dd></div>`).join('\n              ')}
            </dl>
            <div class="honesty-note">
              <h3 class="label mono">${esc(t.s4.honestyTitle)}</h3>
              <p>${esc(t.s4.honestyBody)}</p>
            </div>
          </div>
          <figure class="media-frame media-frame--paper">
            <div class="media-frame__body media-frame__body--paper">
              <img src="/media/pdf-export-1600.webp" srcset="/media/pdf-export-960.webp 960w, /media/pdf-export-1600.webp 1600w" sizes="(min-width: 1000px) 560px, 100vw" width="1600" height="1131" loading="lazy" decoding="async" alt="${esc(t.s4.pdfAlt)}">
            </div>
            <figcaption class="media-frame__caption mono"><span>${esc(t.s4.pdfCap)} · <a href="/media/bearing-housing-bh62-desk2d-export.pdf" download="bearing-housing-bh62-desk2d-export.pdf">${esc(t.s4.pdfDownload)}</a></span></figcaption>
          </figure>
        </div>
        <div class="speed-block" id="performance">
          <div class="speed-block__head">
            <h3>${esc(t.s4.speedTitle)}</h3>
            <p>${esc(t.s4.speedLede)}</p>
          </div>
          ${renderVideoFigure({
            src: '/media/stress-zoom-pan.mp4',
            poster: '/media/stress-zoom-pan-poster.webp',
            w: 1566,
            h: 968,
            label: t.s4.speedVideoLabel,
            aria: t.s4.speedVideoAria,
            figCap: t.s4.speedVideoCap,
            transcript: t.s4.speedVideoTranscript,
            t,
            extraClass: 'speed-video',
            topDim: t.s4.speedVideoDim,
          })}
          <p class="footnote">${esc(t.s4.speedFoot)}</p>
        </div>
        </div>
      </div>
    </section>

    <section class="band band--subtle" id="compare" aria-labelledby="compare-title">
      <div class="container band__layout">
        ${bandIndex(t.s5.num, t.s5.tag, 'compare-title', I(t.s5.title), I(t.s5.lede))}
        <div class="band__content">
        <div class="cmp-legend" role="group" aria-label="${esc(t.s5.legendTitle)}">
          <span class="cmp-legend__title mono">${esc(t.s5.legendTitle)}</span>
          ${compareLegend}
        </div>
        <div class="cmp-controls" data-cmp-controls>
          <div class="filter-search cmp-search">
            <label for="compare-search-input">${esc(t.s5.searchLabel)}</label>
            <input id="compare-search-input" type="search" placeholder="${esc(t.s5.searchPlaceholder)}" aria-describedby="compare-search-help" data-cmp-search>
            <span id="compare-search-help" class="filter-help">${esc(t.s5.searchHelp)}</span>
          </div>
          <div class="cmp-controls__actions">
            <button class="btn btn--sm btn--quiet" type="button" data-cmp-expand>${esc(t.s5.expandAll)}</button>
            <button class="btn btn--sm btn--quiet" type="button" data-cmp-collapse>${esc(t.s5.collapseAll)}</button>
            <button class="btn btn--sm btn--quiet" type="button" data-cmp-reset hidden>${esc(t.s5.resetSearch)}</button>
          </div>
        </div>
        <p class="filter-status cmp-status mono" role="status" aria-live="polite" data-cmp-status data-total="${totalCompareRows}" data-msg-all="${esc(statusAllMsg)}" data-msg-match="${esc(t.s5.statusMatch)}" data-msg-zero="${esc(t.s5.statusZero)}" data-rows-suffix="${esc(t.s5.rowsSuffix)}"></p>
        <p class="cmp-hint mono" id="compare-scroll-hint">${esc(t.a11y.compareScrollHint)}</p>
        <div class="cmp-wrap" tabindex="0" role="region" aria-label="${esc(t.a11y.compareRegion)}" aria-describedby="compare-scroll-hint">
          <table class="cmp-table" data-cmp-table>
            <caption class="sr-only">${esc(t.a11y.compareCaption)}</caption>
            <thead>
              <tr class="cmp__grp-row">
                <th rowspan="2" scope="col" class="cmp__cap-head">${esc(t.s5.capHeading)}</th>
                ${compareGroupHeads}
              </tr>
              <tr class="cmp__prod-row">
                ${compareProductHeads}
              </tr>
            </thead>
            ${compareSections}
          </table>
        </div>
        <p class="footnote cmp-sources">${esc(t.s5.sourcesLabel)} ${t.s5.sources.map((s) => `<a href="${esc(s.url)}" rel="noopener">${esc(s.label)}</a>`).join(' · ')}</p>
        </div>
      </div>
    </section>

    <section class="band band--canvas" id="privacy" aria-labelledby="solo-title">
      <div class="container band__layout">
        ${bandIndex(t.s6.num, t.s6.tag, 'solo-title', I(t.s6.title), I(t.s6.lede))}
        <div class="band__content">
        <div class="editorial-cards editorial-cards--3">
          ${s6Cards.map((c) => `<article class="editorial-card"><h3>${esc(c.title)}</h3><ul class="tick-list tick-list--tight">${c.items.map((it) => `<li>${esc(it)}</li>`).join('')}</ul></article>`).join('\n          ')}
        </div>
        ${soloLinksHtml}
        <div class="privacy-panel">
          <div class="privacy-panel__stamp" aria-hidden="true">
            <svg viewBox="0 0 120 120"><circle cx="60" cy="60" r="56" fill="none" stroke="currentColor" stroke-width="1"/><circle cx="60" cy="60" r="44" fill="none" stroke="currentColor" stroke-width="1" stroke-dasharray="3 4"/><text x="60" y="56" text-anchor="middle" class="stamp__big">100%</text><text x="60" y="76" text-anchor="middle" class="stamp__small">LOCAL</text></svg>
          </div>
          <div>
            <h3>${esc(t.s6.privacyHeading)}</h3>
            <p class="privacy-panel__sub">${esc(t.s6.privacySub)}</p>
            <div class="privacy-panel__cols">
              <div>
                <h4 class="label mono">${esc(t.s6.privacySiteTitle)}</h4>
                <ul class="tick-list tick-list--tight">${t.s6.privacySite.map((li) => `<li>${esc(li)}</li>`).join('')}${t.s6.privacySiteCount ? `<li data-site-count>${esc(t.s6.privacySiteCount)}</li>` : ''}</ul>
              </div>
              <div>
                <h4 class="label mono">${esc(t.s6.privacyAppTitle)}</h4>
                <ul class="tick-list tick-list--tight">${t.s6.privacyApp.map((li) => `<li>${esc(li)}</li>`).join('')}</ul>
              </div>
            </div>
            <div class="privacy-panel__actions">
              <a class="btn btn--sm btn--quiet" href="${esc(cookiesHref)}">${esc(t.s6.privacyPolicyLink)}</a>
              <button type="button" class="btn btn--sm btn--quiet" data-cookie-settings-open>${esc(t.s6.privacySettingsBtn)}</button>
            </div>
          </div>
        </div>
        </div>
      </div>
    </section>
    ${homeChangelogHtml}

    <section class="band band--canvas" id="download" aria-labelledby="download-title">
      <div class="container band__layout">
        ${bandIndex(t.s7.num, t.s7.tag, 'download-title', I(s7Title), I(s7Lede))}
        <div class="band__content">
        ${downloadBodyHtml}
        </div>
      </div>
    </section>

    <section class="band band--subtle" id="faq" aria-labelledby="faq-title">
      <div class="container band__layout band__layout--faq">
        ${bandIndex(t.s8.num, t.s8.tag, 'faq-title', I(t.s8.title), '')}
        <div class="band__content">
        <div class="faq-list">
          ${allFaqItems.map((it) => `<details><summary>${esc(it.q)}</summary><p>${esc(it.a)}</p></details>`).join('\n          ')}
        </div>
        </div>
      </div>
    </section>
    ${homeFeedbackHtml}
  </main>
${renderFooter({ t, lang, slug: '', config, vars, includeLightbox: true })}`;
}

export function renderVideosPage({ t, lang, config, vars, youtubeData = { channel: { url: '' }, categories: [], videos: [] }, jsonLdTag }) {
  const I = (s) => esc(interpolate(s, vars));
  const home = pageUrl(lang, '');
  const featuresHref = pageUrl(lang, 'features');
  const changelogHref = pageUrl(lang, 'changelog');
  const vp = t.videosPage;
  const ytVideos = youtubeData?.videos || [];
  const ytCategories = youtubeData?.categories || [];
  const catMap = new Map(ytCategories.map((c) => [c.id, c]));
  const catCounts = new Map();
  for (const v of ytVideos) {
    if (v.category) catCounts.set(v.category, (catCounts.get(v.category) || 0) + 1);
  }
  const ytFeatured = ytVideos.find((v) => v.featured) || null;
  const ytRest = ytVideos.filter((v) => v !== ytFeatured);

  const catButtons = [
    `<button class="filter-chip is-active" type="button" data-cat="all" aria-pressed="true">${esc(vp.allCategories)} (${ytVideos.length})</button>`,
    ...ytCategories.map((c) => `<button class="filter-chip" type="button" data-cat="${esc(c.id)}" aria-pressed="false">${esc(c[lang].label)} (${catCounts.get(c.id) || 0})</button>`),
  ].join('\n          ');

  const cardsHtml = [
    ...(ytFeatured
      ? [renderYtCard(ytFeatured, {
          lang,
          t,
          isFeatured: true,
          compact: false,
          headingTag: 'h2',
          filterable: true,
          catLabel: catMap.get(ytFeatured.category)?.[lang]?.label || '',
        })]
      : []),
    ...ytRest.map((v) => renderYtCard(v, {
      lang,
      t,
      isFeatured: false,
      compact: true,
      headingTag: 'h2',
      filterable: true,
      catLabel: catMap.get(v.category)?.[lang]?.label || '',
    })),
  ].join('');

  const ytChannelBarHtml = youtubeData?.channel?.url
    ? `<div class="yt-channel-bar yt-channel-bar--subpage">
          <p class="yt-channel-bar__note">${esc(t.yt.channelNote)}</p>
          <a class="btn btn--quiet" href="${esc(youtubeData.channel.url)}" target="_blank" rel="noopener" data-track-event="youtube_click" data-track-label="channel">${esc(t.yt.channelCta)}</a>
        </div>`
    : '';

  return `${renderHead({
    t,
    lang,
    slug: 'videos',
    title: interpolate(t.meta.videosTitle, vars),
    description: interpolate(t.meta.videosDesc, vars),
    config,
    preloadHero: false,
    jsonLdTag,
  })}
<body>
${renderHeader({ t, lang, slug: 'videos', config })}
  <main id="main">
    <section class="page-hero">
      <div class="container">
        <p class="crumbs mono"><a href="${esc(home)}">${esc(vp.backHome)}</a> · <a href="${esc(featuresHref)}">${esc(vp.viewFeatures)}</a> · <a href="${esc(changelogHref)}">${esc(vp.viewChangelog)}</a></p>
        <div class="page-hero__grid">
          <div>
            <p class="band__kicker mono"><span class="band__num">${esc(t.yt.num)}</span> ${esc(vp.tag)}</p>
            <h1>${esc(vp.title)}</h1>
          </div>
          <p class="page-hero__lede">${I(vp.lede)}</p>
        </div>
        <div class="filter-bar" data-yt-filter>
          <div class="filter-chips" role="group" aria-label="${esc(vp.filterAria)}">
            ${catButtons}
          </div>
          <div class="filter-search">
            <label for="yt-search-input">${esc(vp.searchVisibleLabel)}</label>
            <input id="yt-search-input" type="search" placeholder="${esc(vp.searchPlaceholder)}" aria-describedby="yt-search-help" data-yt-search>
            <span id="yt-search-help" class="filter-help">${esc(vp.searchHelp)}</span>
          </div>
        </div>
        <div class="filter-status-row">
          <p class="filter-status mono" role="status" aria-live="polite" data-yt-status data-msg-zero="${esc(vp.resultsZero)}" data-msg-one="${esc(vp.resultsOne)}" data-msg-many="${esc(vp.resultsMany)}"></p>
          <button class="btn btn--sm btn--quiet filter-reset" type="button" data-yt-reset hidden>${esc(t.a11y.resetFilter)}</button>
        </div>
        <div class="yt-grid yt-grid--catalog" data-yt-grid>
          ${cardsHtml}
        </div>
        ${ytChannelBarHtml}
        ${renderSubpageCta({ t, lang, config, vars })}
        ${renderContinueBand({ href: `${home}#trades`, title: `${t.s2.num} ${t.nav.trades}`, cta: t.continueBand.videosCta, t })}
      </div>
    </section>
  </main>
${renderFooter({ t, lang, slug: 'videos', config, vars, includeLightbox: false })}`;
}

export function renderTradesPage({ t, lang, config, vars, jsonLdTag, tabLinks = {} }) {
  const I = (s) => esc(interpolate(s, vars));
  const home = pageUrl(lang, '');
  const videosHref = pageUrl(lang, 'videos');
  const featuresHref = pageUrl(lang, 'features');
  const hasDl = Boolean(config.downloads?.primary?.url);
  const hasDemo = Boolean(config.demo?.url);
  const isLive = hasDl || hasDemo;
  const globalPreviewSet = new Set(vars?._previewCommands || []);
  const hasAnyPreview = (vars?.stats?.previewCommands ?? globalPreviewSet.size) > 0;
  const renderMaturityPill = (maturity) => (
    maturity === 'preview'
      ? `<span class="tag tag--preview">${esc(t.featuresPage.statusPreview)}</span>`
      : (maturity === 'mixed'
          ? `<span class="tag tag--preview">${esc(t.featuresPage.statusMixed)}</span>`
          : '')
  );
  const previewNoticeHtml = hasAnyPreview && t.s2.previewNotice
    ? `<p class="preview-note mono"><span class="tag tag--preview">${esc(t.featuresPage.statusPreview)}</span> <span>${I(t.s2.previewNotice)}</span></p>`
    : '';
  const jumpNav = `<nav class="release-jump mono" aria-label="${esc(t.s2.tabsAria)}">${t.s2.tabs.map((tab) => `<a href="#trade-${esc(tab.id)}">${esc(tab.label)}</a>`).join(' · ')} · <a href="#trade-wood">${esc(t.s2.woodTitle)}</a></nav>`;

  const tradeCardsHtml = t.s2.tabs.map((tab) => {
    const tabPrevSet = new Set(tab._previewCommands || []);
    const tabBadge = renderMaturityPill(tab._maturity);
    return `
          <article class="studio-panel trade-showcase" id="trade-${esc(tab.id)}">
            <figure class="media-frame studio-panel__figure">
              <div class="media-frame__body">
                <button class="studio-zoom" type="button" aria-label="${esc(t.a11y.openLargerPrefix)} ${esc(tab.imgAlt)}" data-full="${esc(tab.imgFull)}" data-caption="${esc(tab.zoomCap)}">
                  <img src="${esc(tab.imgThumb)}" srcset="${esc(tab.imgThumb)} 960w, ${esc(tab.imgFull)} ${tab.imgW}w" sizes="(min-width: 1180px) 680px, (min-width: 1080px) 58vw, 100vw" width="${tab.imgW}" height="${tab.imgH}" loading="lazy" decoding="async" alt="${esc(tab.imgAlt)}">
                </button>
              </div>
              <figcaption class="media-frame__caption mono">${esc(tab.figCap)}</figcaption>
            </figure>
            <div class="studio-panel__body">
              <div class="studio-panel__kicker-row mono"><p class="studio-panel__kicker">${esc(tab.kicker)}</p>${tabBadge}</div>
              <h2>${esc(tab.title)}</h2>
              <p>${esc(tab.body)}</p>${renderTabLink(tabLinks[tab.id])}
              <h3 class="label mono">${esc(t.s2.typicalLabel)}</h3>
              <ul class="dash-list">${tab.typical.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
              <h3 class="label mono">${esc(t.s2.cmdsLabel)}</h3>
              <ul class="cmd-tags mono" aria-label="${esc(t.a11y.commands)}">${tab.cmds.map((c) => `<li${tabPrevSet.has(c) ? ' class="is-preview-cmd"' : ''}>${esc(c)}</li>`).join('')}</ul>
            </div>
          </article>`;
  }).join('');

  const woodBody = (config.media?.woodCaptureReady || isLive) ? t.s2.woodBodyLive : t.s2.woodBodyPre;
  const occasionalBody = hasDemo ? t.s2.occasionalBodyDemo : t.s2.occasionalBodyNoDemo;
  const occasionalHref = hasDemo ? startHref(config) : `${home}#download`;
  const occasionalCta = hasDemo ? t.s2.occasionalCtaDemo : (hasDl ? t.s2.occasionalCtaDl : t.s2.occasionalCtaPre);

  return `${renderHead({
    t,
    lang,
    slug: 'trades',
    title: interpolate(t.meta.tradesTitle, vars),
    description: interpolate(t.meta.tradesDesc, vars),
    config,
    preloadHero: false,
    jsonLdTag,
  })}
<body>
${renderHeader({ t, lang, slug: 'trades', config })}
  <main id="main">
    <section class="page-hero">
      <div class="container">
        <p class="crumbs mono"><a href="${esc(home)}">${esc(t.tradesPage.backHome)}</a> · <a href="${esc(videosHref)}">${esc(t.tradesPage.viewVideos)}</a> · <a href="${esc(featuresHref)}">${esc(t.tradesPage.viewFeatures)}</a></p>
        <div class="page-hero__grid">
          <div>
            <p class="band__kicker mono"><span class="band__num">${esc(t.s2.num)}</span> ${esc(t.tradesPage.tag)}</p>
            <h1>${esc(t.tradesPage.title)}</h1>
          </div>
          <p class="page-hero__lede">${I(t.tradesPage.lede)}</p>
        </div>
        ${previewNoticeHtml}
        ${jumpNav}
        <div class="trades-stack">
          ${tradeCardsHtml}
        </div>
        <div class="split-panels" id="trade-wood">
          <article class="split-panel">
            <div>
              <div class="split-panel__head"><h2>${esc(t.s2.woodTitle)}</h2>${renderMaturityPill(t.s2._woodMaturity)}</div>
              <p>${esc(woodBody)}</p>
              <ul class="cmd-tags mono" aria-label="${esc(t.a11y.commands)}">${t.s2.woodCmds.map((c) => `<li${(t.s2._woodPreviewCommands || []).includes(c) ? ' class="is-preview-cmd"' : ''}>${esc(c)}</li>`).join('')}</ul>
            </div>
            <div class="split-panel__actions">
              <a class="btn btn--quiet" href="${esc(featuresHref)}">${esc(t.tradesPage.viewFeatures)}</a>
            </div>
          </article>
          <article class="split-panel">
            <div>
              <h2>${esc(t.s2.occasionalTitle)}</h2>
              <p>${esc(occasionalBody)}</p>
            </div>
            <div class="split-panel__actions">
              ${hasDemo
                ? `<a class="btn btn--primary" href="${esc(occasionalHref)}" data-track-event="cta_launch_app" data-track-label="trades-page">${APP_ICON} ${esc(occasionalCta)}</a>`
                : `<a class="btn btn--quiet" href="${esc(occasionalHref)}">${esc(occasionalCta)}</a>`}
            </div>
          </article>
        </div>
        ${renderSubpageCta({ t, lang, config, vars })}
        ${renderContinueBand({ href: `${home}#wishes`, title: `${t.s3.num} ${t.nav.features}`, cta: t.continueBand.tradesCta, t })}
      </div>
    </section>
  </main>
${renderFooter({ t, lang, slug: 'trades', config, vars, includeLightbox: true })}`;
}

export function renderFeaturesPage({ t, lang, config, vars, featuresData, videosData = { categories: [], videos: [] }, jsonLdTag }) {
  const I = (s) => esc(interpolate(s, vars));
  const home = pageUrl(lang, '');
  const changelogHref = pageUrl(lang, 'changelog');
  const catMap = new Map(featuresData.categories.map((c) => [c.id, c]));
  const catCounts = new Map();
  for (const item of featuresData.items) catCounts.set(item.category, (catCounts.get(item.category) || 0) + 1);

  const sortedItems = featuresData.items
    .map((item, idx) => ({ item, idx }))
    .sort((a, b) => cmpSemverDesc(a.item.since, b.item.since) || (a.idx - b.idx))
    .map(({ item }) => item);

  const catButtons = [
    `<button class="filter-chip is-active" type="button" data-cat="all" aria-pressed="true">${esc(t.featuresPage.allCategories)} (${sortedItems.length})</button>`,
    ...featuresData.categories.map((c) => `<button class="filter-chip" type="button" data-cat="${esc(c.id)}" aria-pressed="false">${esc(c[lang].short)} (${catCounts.get(c.id) || 0})</button>`),
  ].join('\n          ');

  const renderMaturityPill = (maturity) => (
    maturity === 'preview'
      ? `<span class="tag tag--preview">${esc(t.featuresPage.statusPreview)}</span>`
      : (maturity === 'mixed'
          ? `<span class="tag tag--preview">${esc(t.featuresPage.statusMixed)}</span>`
          : '')
  );

  const videoList = videosData?.videos || [];
  const videoCats = videosData?.categories || [];
  const videoCatCounts = new Map();
  for (const v of videoList) videoCatCounts.set(v.category, (videoCatCounts.get(v.category) || 0) + 1);
  const videoFilterChips = [
    `<button class="filter-chip is-active" type="button" data-vcat="all" aria-pressed="true">${esc(t.s3.videosAll)} (${videoList.length})</button>`,
    ...videoCats.map((c) => `<button class="filter-chip" type="button" data-vcat="${esc(c.id)}" aria-pressed="false">${esc(c[lang].label)} (${videoCatCounts.get(c.id) || 0})</button>`),
  ].join('\n            ');
  const forumVideosHtml = videoList.map((v) => {
    const loc = v[lang];
    const vidPrevSet = new Set(v._previewCommands || []);
    const vidBadge = renderMaturityPill(v._maturity);
    const tracks = lang === 'da'
      ? [
          { src: v.vttDa, srclang: 'da', label: 'Dansk', isDefault: true },
          { src: v.vttEn, srclang: 'en', label: 'English', isDefault: false },
        ]
      : [
          { src: v.vttEn, srclang: 'en', label: 'English', isDefault: true },
          { src: v.vttDa, srclang: 'da', label: 'Dansk', isDefault: false },
        ];
    const videoMedia = renderVideoFigure({
      src: v.mp4,
      poster: v.poster,
      posterSm: v.posterSm,
      w: v.w,
      h: v.h,
      label: loc.title,
      aria: loc.aria,
      figCap: loc.figCap,
      steps: loc.steps,
      stepsLabel: t.s3.videosStepsLabel,
      tracks,
      t,
      extraClass: 'showcase-card__media',
    });
    return `
          <article class="showcase-card showcase-card--video" id="video-${esc(v.slug)}" data-vcat="${esc(v.category)}">
            <div class="showcase-card__top mono">
              <span class="showcase-card__pills"><span class="tag">${esc(loc.categoryLabel)}</span>${vidBadge}</span>
              <span class="showcase-card__dur">${esc(String(v.durationSec))}${esc(t.s3.videosDurationSuffix)}</span>
            </div>
            ${videoMedia}
            <div class="showcase-card__body">
              <h3>${esc(loc.title)}</h3>
              <p>${esc(loc.summary)}</p>
              <ul class="cmd-tags mono" aria-label="${esc(t.a11y.commands)}">${v.commands.map((c) => `<li${vidPrevSet.has(c) ? ' class="is-preview-cmd"' : ''}>${esc(c)}</li>`).join('')}</ul>
            </div>
          </article>`;
  }).join('');

  const forumVideosSection = videoList.length
    ? `
        <div class="showcase-block" id="forum-videos">
          <div class="showcase-block__head">
            <h2 class="label mono">${esc(String(t.s3.videosHeading || '').replace('{{count}}', String(videoList.length)))}</h2>
            <p class="showcase-block__lede">${esc(t.s3.videosLede)}</p>
          </div>
          <div class="videos-filter" data-video-filter>
            <div class="filter-chips" role="group" aria-label="${esc(t.s3.videosFilterAria)}">
              ${videoFilterChips}
            </div>
            <p class="filter-status mono" role="status" aria-live="polite" data-video-status data-msg-many="${esc(t.s3.videosStatusMany)}"></p>
          </div>
          <div class="bento-grid" data-video-grid>
            ${forumVideosHtml}
          </div>
        </div>`
    : '';

  const cards = sortedItems.map((item) => {
    const loc = item[lang];
    const cat = catMap.get(item.category);
    const catText = cat ? `${cat[lang].short} ${cat[lang].label}` : '';
    const searchBlob = `${loc.title} ${loc.summary} ${loc.audience} ${catText} v${item.since} ${item.commands.join(' ')}`.toLowerCase();
    const partialBadge = item.status === 'partial'
      ? `<span class="tag tag--warn">${esc(t.featuresPage.statusPartial)}</span>`
      : '';
    const previewSet = new Set(item._previewCommands || []);
    const maturityBadge = (item.status === 'preview' || item._maturity === 'preview')
      ? `<span class="tag tag--preview">${esc(t.featuresPage.statusPreview)}</span>`
      : (item._maturity === 'mixed'
          ? `<span class="tag tag--preview">${esc(t.featuresPage.statusMixed)}</span>`
          : '');
    const videoLink = item.videoSlug
      ? `<p class="feature-card__video mono"><a href="#video-${esc(item.videoSlug)}">${esc(t.featuresPage.watchVideo)}</a></p>`
      : '';
    return `
        <article class="feature-card" id="feat-${esc(item.id)}" data-cat="${esc(item.category)}" data-search="${esc(searchBlob)}">
          <div class="feature-card__top mono"><span class="tag">${esc(loc.audience)}</span>${partialBadge}${maturityBadge}<span class="feature-card__ver">${esc(t.featuresPage.sincePrefix)}${esc(item.since)}</span></div>
          <h2>${esc(loc.title)}</h2>
          <p>${esc(loc.summary)}</p>
          <ul class="cmd-tags mono" aria-label="${esc(t.a11y.commands)}">${item.commands.map((c) => `<li${previewSet.has(c) ? ' class="is-preview-cmd"' : ''}>${esc(c)}</li>`).join('')}</ul>
          ${videoLink}
        </article>`;
  }).join('');

  return `${renderHead({
    t,
    lang,
    slug: 'features',
    title: interpolate(t.meta.featuresTitle, vars),
    description: interpolate(t.meta.featuresDesc, vars),
    config,
    preloadHero: false,
    jsonLdTag,
  })}
<body>
${renderHeader({ t, lang, slug: 'features', config })}
  <main id="main">
    <section class="page-hero">
      <div class="container">
        <p class="crumbs mono"><a href="${esc(home)}">${esc(t.featuresPage.backHome)}</a>${videoList.length ? ` · <a href="#forum-videos">${esc(t.featuresPage.jumpVideos)}</a>` : ''} · <a href="${esc(changelogHref)}">${esc(t.featuresPage.viewChangelog)}</a></p>
        <div class="page-hero__grid">
          <div>
            <p class="band__kicker mono"><span class="band__num">${esc(vars.stats.commands)}</span> ${esc(t.featuresPage.tag)}</p>
            <h1>${esc(t.featuresPage.title)}</h1>
          </div>
          <p class="page-hero__lede">${I(t.featuresPage.lede)}</p>
        </div>
        <div class="filter-bar" data-feature-filter>
          <div class="filter-chips" role="group" aria-label="${esc(t.featuresPage.tag)}">
            ${catButtons}
          </div>
          <div class="filter-search">
            <label for="feature-search-input">${esc(t.featuresPage.searchVisibleLabel)}</label>
            <input id="feature-search-input" type="search" placeholder="${esc(t.featuresPage.searchPlaceholder)}" aria-describedby="feature-search-help" data-feature-search>
            <span id="feature-search-help" class="filter-help">${esc(t.featuresPage.searchHelp)}</span>
          </div>
        </div>
        <div class="filter-status-row">
          <p class="filter-status mono" role="status" aria-live="polite" data-feature-status data-msg-zero="${esc(t.a11y.resultsZero)}" data-msg-one="${esc(t.a11y.resultsOne)}" data-msg-many="${esc(t.a11y.resultsMany)}"></p>
          <button class="btn btn--sm btn--quiet filter-reset" type="button" data-feature-reset hidden>${esc(t.a11y.resetFilter)}</button>
        </div>
        <div class="editorial-cards editorial-cards--2 feature-grid" data-feature-grid>
          ${cards}
        </div>
        ${forumVideosSection}
        ${renderSubpageCta({ t, lang, config, vars })}
        ${renderContinueBand({ href: `${home}#compare`, title: `${t.s5.num} ${t.nav.compare}`, cta: t.continueBand.featuresCta, t })}
      </div>
    </section>
  </main>
${renderFooter({ t, lang, slug: 'features', config, vars, includeLightbox: false })}`;
}

export function renderChangelogPage({ t, lang, config, vars, releasesData, jsonLdTag }) {
  const I = (s) => esc(interpolate(s, vars));
  const home = pageUrl(lang, '');
  const featuresHref = pageUrl(lang, 'features');
  const isLive = Boolean(config.demo?.url || config.downloads?.primary?.url);

  const jumpNav = releasesData.releases.length >= 3
    ? `<nav class="release-jump mono" aria-label="${esc(t.a11y.jumpToVersion)}">${releasesData.releases.map((r) => `<a href="#v${esc(r.version)}">v${esc(r.version)}</a>`).join(' · ')}</nav>`
    : '';

  const releasesHtml = releasesData.releases.map((rel) => {
    const relStatus = rel.status || (isLive ? 'released' : 'pre-release');
    const isPre = relStatus !== 'released';
    const statusLabel = isPre ? t.changelogPage.releasedLabelPre : t.changelogPage.releasedLabelLive;
    const headline = isPre
      ? (lang === 'da' ? (rel.headlinePreDa || rel.headlineDa) : (rel.headlinePreEn || rel.headlineEn))
      : (lang === 'da' ? rel.headlineDa : rel.headlineEn);
    const summary = lang === 'da' ? rel.summaryDa : rel.summaryEn;
    const items = rel.highlights.map((h) => {
      const featLink = h.featureId
        ? `<a class="release-item__link mono" href="${esc(featuresHref)}#feat-${esc(h.featureId)}">${esc(t.changelogPage.viewFeatureLink)}</a>`
        : '';
      return `
          <li class="release-item">
            <div class="release-item__head">
              <span class="tag mono">${esc(lang === 'da' ? h.tagDa : h.tagEn)}</span>
              <ul class="cmd-tags mono" aria-label="${esc(t.a11y.commands)}">${h.commands.map((c) => `<li>${esc(c)}</li>`).join('')}</ul>
              ${featLink}
            </div>
            <p>${I(lang === 'da' ? h.da : h.en)}</p>
          </li>`;
    }).join('');
    return `
      <article class="release-entry" id="v${esc(rel.version)}">
        <div class="release-entry__meta mono"><span class="release-entry__ver">v${esc(rel.version)}</span><span>${esc(statusLabel)} · ${esc(rel.date)}</span></div>
        <h2>${esc(headline)}</h2>
        <p class="release-entry__summary">${esc(summary)}</p>
        <ul class="release-entry__list">${items}</ul>
      </article>`;
  }).join('\n');

  return `${renderHead({
    t,
    lang,
    slug: 'changelog',
    title: interpolate(t.meta.changelogTitle, vars),
    description: interpolate(t.meta.changelogDesc, vars),
    config,
    preloadHero: false,
    jsonLdTag,
  })}
<body>
${renderHeader({ t, lang, slug: 'changelog', config })}
  <main id="main">
    <section class="page-hero">
      <div class="container">
        <p class="crumbs mono"><a href="${esc(home)}">${esc(t.changelogPage.backHome)}</a> · <a href="${esc(featuresHref)}">${esc(t.changelogPage.viewFeatures)}</a></p>
        <div class="page-hero__grid">
          <div>
            <p class="band__kicker mono"><span class="band__num">LOG</span> ${esc(t.changelogPage.tag)}</p>
            <h1>${esc(t.changelogPage.title)}</h1>
          </div>
          <p class="page-hero__lede">${esc(t.changelogPage.lede)}</p>
        </div>
        ${jumpNav}
        <div class="release-stack">
          ${releasesHtml}
        </div>
        ${renderSubpageCta({ t, lang, config, vars })}
        ${renderContinueBand({ href: `${home}#download`, title: `${t.s7.num} ${t.nav.getStarted}`, cta: t.continueBand.changelogCta, t })}
      </div>
    </section>
  </main>
${renderFooter({ t, lang, slug: 'changelog', config, vars, includeLightbox: false })}`;
}

export function renderFeedbackPage({ t, lang, config, vars, jsonLdTag }) {
  const home = pageUrl(lang, '');
  const featuresHref = pageUrl(lang, 'features');
  const fp = t.feedbackPage;
  const bugChipsHtml = fp.bugCategories
    .map((c, idx) => `<button type="button" class="fb-chip${idx === 0 ? ' is-active' : ''}" data-fb-cat="${esc(c.id)}" aria-pressed="${idx === 0 ? 'true' : 'false'}">${esc(c.label)}</button>`)
    .join('');
  const featChipsHtml = fp.featureCategories
    .map((c, idx) => `<button type="button" class="fb-chip${idx === 0 ? ' is-active' : ''}" data-fb-cat="${esc(c.id)}" aria-pressed="${idx === 0 ? 'true' : 'false'}">${esc(c.label)}</button>`)
    .join('');

  return `${renderHead({
    t,
    lang,
    slug: 'feedback',
    title: interpolate(t.meta.feedbackTitle, vars),
    description: interpolate(t.meta.feedbackDesc, vars),
    config,
    preloadHero: false,
    jsonLdTag,
  })}
<body>
${renderHeader({ t, lang, slug: 'feedback', config })}
  <main id="main">
    <section class="page-hero">
      <div class="container">
        <p class="crumbs mono"><a href="${esc(home)}">${esc(fp.backHome)}</a> · <a href="${esc(featuresHref)}">${esc(fp.viewFeatures)}</a></p>
        <div class="page-hero__grid">
          <div>
            <p class="band__kicker mono"><span class="band__num">FB</span> ${esc(fp.tag)}</p>
            <h1>${esc(fp.title)}</h1>
          </div>
          <p class="page-hero__lede">${esc(fp.lede)}</p>
        </div>

        <div class="fb-tip">
          <p>${esc(fp.inAppTip)}</p>
        </div>

        <div
          id="feedback-app"
          class="fb-card"
          data-version="${esc(config.release.version)}"
          data-desc-label-bug="${esc(fp.descLabelBug)}"
          data-desc-label-feature="${esc(fp.descLabelFeature)}"
          data-desc-placeholder-bug="${esc(fp.descPlaceholderBug)}"
          data-desc-placeholder-feature="${esc(fp.descPlaceholderFeature)}"
          data-submit-bug="${esc(fp.submitBug)}"
          data-submit-feature="${esc(fp.submitFeature)}"
          data-submitting="${esc(fp.submitting)}"
          data-remove-aria="${esc(fp.removeFileAria)}"
          data-copied-summary-btn="${esc(fp.copiedSummaryBtn)}"
          data-err-empty="${esc(fp.errEmpty)}"
          data-err-too-many="${esc(fp.errTooMany)}"
          data-err-too-large="${esc(fp.errTooLarge)}"
          data-err-bad-type="${esc(fp.errBadType)}"
          data-err-network="${esc(fp.errNetwork)}"
        >
          <div id="fb-success" class="fb-success" hidden>
            <h2>${esc(fp.successTitle)}</h2>
            <p class="mono">${esc(fp.successRefPrefix)} <strong id="fb-success-ref"></strong></p>
            <button type="button" id="fb-another" class="btn btn--quiet">${esc(fp.successAnother)}</button>
          </div>

          <div id="fb-fallback" class="fb-fallback" hidden>
            <h3>${esc(fp.fallbackTitle)}</h3>
            <p id="fb-fallback-msg"></p>
            <p>${esc(fp.fallbackHint)}</p>
            <div class="fb-actions">
              <button type="button" id="fb-fallback-download" class="btn btn--primary">${esc(fp.downloadFallbackBtn)}</button>
              <button type="button" id="fb-fallback-copy" class="btn btn--quiet">${esc(fp.copySummaryBtn)}</button>
            </div>
          </div>

          <div id="fb-error" class="fb-error" role="alert" hidden></div>

          <form id="fb-form" class="fb-form" novalidate>
            <div class="fb-field">
              <span class="fb-label mono">${esc(fp.modeLabel)}</span>
              <div class="fb-modes" role="tablist" aria-label="${esc(fp.modeLabel)}">
                <button type="button" role="tab" aria-selected="true" class="fb-mode is-active" data-fb-mode="bug">${esc(fp.modeBug)}</button>
                <button type="button" role="tab" aria-selected="false" class="fb-mode" data-fb-mode="feature">${esc(fp.modeFeature)}</button>
              </div>
            </div>

            <div class="fb-field">
              <span class="fb-label mono">${esc(fp.areaLabel)}</span>
              <div id="fb-chips-bug" class="fb-chips">${bugChipsHtml}</div>
              <div id="fb-chips-feature" class="fb-chips" hidden>${featChipsHtml}</div>
            </div>

            <div class="fb-field">
              <label id="fb-desc-label" class="fb-label mono" for="fb-desc">${esc(fp.descLabelBug)}</label>
              <textarea id="fb-desc" name="description" class="fb-textarea" rows="4" required placeholder="${esc(fp.descPlaceholderBug)}"></textarea>
            </div>

            <div class="fb-field">
              <div class="fb-attach-head">
                <span class="fb-label mono">${esc(fp.filesLabel)}</span>
                <span id="fb-size-badge" class="fb-size mono">0 B</span>
              </div>
              <div id="fb-drop" class="fb-drop" role="button" tabindex="0" aria-label="${esc(fp.dropTitle)}">
                <strong class="fb-drop__title">${esc(fp.dropTitle)}</strong>
                <span class="fb-drop__hint">${esc(fp.dropHint)}</span>
              </div>
              <input id="fb-file-input" type="file" multiple hidden accept=".dwg,.dxf,.f2d,.dwt,.svg,.pdf,.zip,.png,.jpg,.jpeg,.webp,.txt,.json,.log">
              <ul id="fb-file-list" class="fb-file-list" hidden></ul>
            </div>

            <div class="fb-diag-box">
              <label class="fb-check">
                <input id="fb-diag-check" type="checkbox" checked>
                <span>${esc(fp.diagCheckLabel)}</span>
              </label>
              <details class="fb-inspect">
                <summary class="mono">${esc(fp.diagInspect)}</summary>
                <pre id="fb-diag-pre" class="mono"></pre>
              </details>
            </div>

            <div class="fb-field">
              <label class="fb-label mono" for="fb-email">${esc(fp.emailLabel)}</label>
              <input id="fb-email" name="contactEmail" type="email" class="fb-input" autocomplete="email" placeholder="${esc(fp.emailPlaceholder)}">
            </div>

            <div class="sr-only" aria-hidden="true">
              <label for="fb-hp">Website</label>
              <input id="fb-hp" name="website" type="text" tabindex="-1" autocomplete="off">
            </div>

            <p class="fb-privacy">${esc(fp.privacyNote)}</p>

            <div class="fb-actions fb-actions--bar">
              <button type="submit" id="fb-submit" class="btn btn--primary">${esc(fp.submitBug)}</button>
              <button type="button" id="fb-download-zip" class="btn btn--quiet">${esc(fp.downloadZipBtn)}</button>
            </div>
          </form>
        </div>
      </div>
    </section>
  </main>
${renderFooter({
  t,
  lang,
  slug: 'feedback',
  config,
  vars,
  includeLightbox: false,
  extraScripts: '\n  <script src="/assets/feedback.js" defer></script>',
})}`;
}

export function renderCookiesPage({ t, lang, config, vars, jsonLdTag }) {
  const home = pageUrl(lang, '');
  const feedbackHref = pageUrl(lang, 'feedback');
  const cp = t.cookiesPage;
  const rowsHtml = cp.cookiesList
    .map((c) => `<tr>
                <td class="mono">${esc(c.name)}</td>
                <td class="mono">${esc(c.provider)}</td>
                <td><span class="tag mono">${esc(c.category)}</span></td>
                <td class="mono">${esc(c.duration)}</td>
                <td>${esc(c.purpose)}</td>
              </tr>`)
    .join('\n              ');

  return `${renderHead({
    t,
    lang,
    slug: 'cookies',
    title: interpolate(t.meta.cookiesTitle, vars),
    description: interpolate(t.meta.cookiesDesc, vars),
    config,
    preloadHero: false,
    jsonLdTag,
  })}
<body>
${renderHeader({ t, lang, slug: 'cookies', config })}
  <main id="main">
    <section class="page-hero">
      <div class="container">
        <p class="crumbs mono"><a href="${esc(home)}">${esc(cp.backHome)}</a> · <a href="${esc(feedbackHref)}">${esc(t.nav.feedback)}</a></p>
        <div class="page-hero__grid">
          <div>
            <p class="band__kicker mono"><span class="band__num">PRIV</span> ${esc(cp.tag)}</p>
            <h1>${esc(cp.title)}</h1>
            <p class="cookies-updated mono">${esc(cp.updatedLabel)}</p>
          </div>
          <p class="page-hero__lede">${esc(cp.lede)}</p>
        </div>

        <div class="cookies-status-box">
          <div>
            <h2 class="label mono">${esc(cp.statusHeading)}</h2>
            <p class="cookies-status-box__val" data-cookie-status data-msg-pending="${esc(cp.statusPending)}" data-msg-accepted="${esc(cp.statusAccepted)}" data-msg-declined="${esc(cp.statusDeclined)}">${esc(cp.statusPending)}</p>
          </div>
          <button type="button" class="btn btn--primary" data-cookie-settings-open>${esc(cp.changeSettingsBtn)}</button>
        </div>

        <div class="cookies-sections">
          <article class="editorial-card">
            <h2>${esc(cp.summaryHeading)}</h2>
            <ul class="tick-list tick-list--tight">
              ${cp.summaryItems.map((it) => `<li>${esc(it)}</li>`).join('\n              ')}
            </ul>
          </article>

          ${cp.siteCountItems ? `<article class="editorial-card" data-site-count>
            <h2>${esc(cp.siteCountHeading)}</h2>
            <ul class="tick-list tick-list--tight">
              ${cp.siteCountItems.map((it) => `<li>${esc(it)}</li>`).join('\n              ')}
            </ul>
          </article>

` : ''}          <article class="editorial-card">
            <h2>${esc(cp.neverHeading)}</h2>
            <ul class="tick-list tick-list--tight">
              ${cp.neverItems.map((it) => `<li>${esc(it)}</li>`).join('\n              ')}
            </ul>
          </article>
        </div>

        <div class="cookies-table-block">
          <h2>${esc(cp.tableHeading)}</h2>
          <div class="cmp-wrap" tabindex="0" role="region" aria-label="${esc(cp.tableHeading)}">
            <table class="cookies-table">
              <thead>
                <tr>
                  ${cp.tableCols.map((col) => `<th scope="col" class="mono">${esc(col)}</th>`).join('')}
                </tr>
              </thead>
              <tbody>
              ${rowsHtml}
              </tbody>
            </table>
          </div>
        </div>

        <div class="cookies-sections">
          <article class="editorial-card">
            <h2>${esc(cp.youtubeHeading)}</h2>
            <p>${esc(cp.youtubeBody)}</p>
          </article>

          <article class="editorial-card">
            <h2>${esc(cp.rightsHeading)}</h2>
            <p>${esc(cp.rightsBody)}</p>
          </article>
        </div>
      </div>
    </section>
  </main>
${renderFooter({ t, lang, slug: 'cookies', config, vars, includeLightbox: false })}`;
}


export function renderCookieUi(t, config, cookiesHref) {
  const cb = t.cookieBanner;
  const trackEndpoint = config.analytics?.endpoint || '/api/track';
  const cfTokenAttr = config.analytics?.cloudflareBeaconToken
    ? ` data-cf-token="${esc(config.analytics.cloudflareBeaconToken)}"`
    : '';
  return `
  <aside class="cookie-banner" role="region" aria-label="${esc(cb.ariaLabel)}" data-cookie-banner data-track-endpoint="${esc(trackEndpoint)}"${cfTokenAttr} hidden>
    <div class="container cookie-banner__inner">
      <div class="cookie-banner__copy">
        <p class="cookie-banner__title">${esc(cb.title)}</p>
        <p class="cookie-banner__text">${esc(cb.body)} <a href="${esc(cookiesHref)}">${esc(cb.policyLink)}</a></p>
      </div>
      <div class="cookie-banner__actions">
        <button type="button" class="btn btn--sm btn--quiet" data-consent-decline>${esc(cb.necessaryBtn)}</button>
        <button type="button" class="btn btn--sm btn--primary" data-consent-accept>${esc(cb.acceptBtn)}</button>
      </div>
    </div>
  </aside>
  <dialog class="cookie-dialog" aria-labelledby="cookie-dialog-title">
    <div class="cookie-dialog__head">
      <h2 id="cookie-dialog-title">${esc(cb.settingsTitle)}</h2>
      <form method="dialog"><button class="cookie-dialog__close" aria-label="${esc(cb.closeAria)}">✕</button></form>
    </div>
    <p class="cookie-dialog__desc">${esc(cb.settingsDesc)}</p>
    <div class="cookie-dialog__list">
      <div class="cookie-dialog__item">
        <div>
          <h3>${esc(cb.necessaryTitle)}</h3>
          <p>${esc(cb.necessaryDesc)}</p>
        </div>
        <span class="tag mono">${esc(cb.necessaryBadge)}</span>
      </div>
      <div class="cookie-dialog__item">
        <div>
          <h3><label for="cookie-analytics-toggle">${esc(cb.analyticsTitle)}</label></h3>
          <p>${esc(cb.analyticsDesc)}</p>
        </div>
        <label class="cookie-toggle">
          <input id="cookie-analytics-toggle" type="checkbox">
          <span class="cookie-toggle__track" aria-hidden="true"></span>
        </label>
      </div>
    </div>
    <div class="cookie-dialog__foot">
      <a class="mono cookie-dialog__policy" href="${esc(cookiesHref)}">${esc(cb.policyLink)}</a>
      <button type="button" class="btn btn--sm btn--primary" data-cookie-settings-save>${esc(cb.saveBtn)}</button>
    </div>
  </dialog>`;
}

// English-only landing page about 2D Nesting (NEST, Core) at /nesting/. Text comes from content/nesting.json.
// There is no Danish version yet: hreflang lists only en + x-default, and the language switch goes to /da/.
export function renderNestingPage({ t, config, vars, youtubeData = { videos: [] }, page, jsonLdTag }) {
  const lang = 'en';
  const slug = page.slug;
  const home = pageUrl(lang, '');
  const tradesHref = pageUrl(lang, 'trades');
  const videosHref = pageUrl(lang, 'videos');
  const demoUrl = startHref(config);
  const videos = page.videoIds
    .map((id) => (youtubeData.videos || []).find((v) => v.id === id && v.status === 'live' && v.youtubeId))
    .filter(Boolean);
  const firstVideo = videos[0];
  const firstVideoHref = firstVideo ? `https://www.youtube.com/watch?v=${encodeURIComponent(firstVideo.youtubeId)}` : '';
  const openApp = (label, cls) => (demoUrl
    ? `<a class="btn ${cls}" href="${esc(demoUrl)}" target="_blank" rel="noopener" data-track-event="cta_launch_app" data-track-label="${esc(label)}">${APP_ICON} ${esc(page.ctaOpen)}<span class="sr-only"> ${esc(page.ctaOpenNewTab)}</span></a>`
    : `<a class="btn ${cls}" href="${esc(home)}#download">${DL_ICON} ${esc(t.hero.ctaDownload)}</a>`);
  const watchVideo = firstVideo
    ? `<a class="btn btn--quiet" href="${esc(firstVideoHref)}" target="_blank" rel="noopener" data-track-event="youtube_click" data-track-label="${esc(firstVideo.id)}">${esc(page.ctaVideo)} (${esc(firstVideo.duration)})<span class="sr-only"> ${esc(page.ctaVideoNewTab)}</span></a>`
    : '';
  const cta = (label) => `
        <aside class="page-cta">
          <div>
            <h2>${esc(page.ctaTitle)}</h2>
            <p>${esc(page.ctaBody)}</p>
          </div>
          <div class="page-cta__actions">${openApp(label, 'btn--primary')}
            ${watchVideo}</div>
        </aside>`;

  return `${renderHead({
    t,
    lang,
    slug,
    title: page.title,
    description: page.description,
    config,
    preloadHero: false,
    jsonLdTag,
    englishOnly: true,
  })}
<body>
${renderHeader({ t, lang, slug, config, otherSlug: '' })}
  <main id="main">
    <section class="page-hero">
      <div class="container">
        <p class="crumbs mono"><a href="${esc(home)}">${esc(t.tradesPage.backHome)}</a> · <a href="${esc(tradesHref)}#trade-cnc">${esc(t.nav.trades)}</a> · <a href="${esc(videosHref)}">${esc(t.nav.videos)}</a></p>
        <div class="page-hero__grid">
          <div>
            <p class="band__kicker mono">${esc(page.kicker)}</p>
            <h1>${esc(page.h1)}</h1>
          </div>
          <p class="page-hero__lede">${esc(page.lede)}</p>
        </div>
        ${cta('nesting-hero')}
        <div class="split-panels nest-page__panels">
          <article class="split-panel" aria-labelledby="nest-what">
            <div>
              <h2 id="nest-what">${esc(page.whatTitle)}</h2>
              <p>${esc(page.whatIntro)}</p>
              <ul class="nest-page__list">${page.whatItems.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
            </div>
          </article>
          <article class="split-panel" aria-labelledby="nest-out">
            <div>
              <h2 id="nest-out">${esc(page.outTitle)}</h2>
              <p>${esc(page.outBody)}</p>
              <ul class="nest-page__list">${page.outItems.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
              <ul class="cmd-tags mono" aria-label="${esc(t.a11y.commands)}"><li>NEST</li><li>DXF</li></ul>
            </div>
          </article>
        </div>
        <section class="nest-page__section" id="steps" aria-labelledby="nest-steps">
          <h2 id="nest-steps">${esc(page.stepsTitle)}</h2>
          <p class="nest-page__intro">${esc(page.stepsIntro)}</p>
          <ol class="step-list">${page.steps.map((x, i) => `<li><span class="mono" aria-hidden="true">${String(i + 1).padStart(2, '0')}</span><p class="nest-page__step">${esc(x)}</p></li>`).join('')}</ol>
        </section>
        ${videos.length ? `<section class="nest-page__section" id="video" aria-labelledby="nest-video">
          <h2 id="nest-video">${esc(page.videoTitle)}</h2>
          <p class="nest-page__intro">${esc(page.videoIntro)}</p>
          <div class="yt-grid">${videos.map((v) => renderYtCard(v, { lang, t, headingTag: 'h3' })).join('')}
          </div>
        </section>` : ''}
        <section class="nest-page__section" id="faq" aria-labelledby="nest-faq">
          <h2 id="nest-faq">${esc(page.faqTitle)}</h2>
          <div class="faq-list">
          ${page.faq.map((it) => `<details><summary>${esc(it.q)}</summary><p>${esc(it.a)}</p></details>`).join('\n          ')}
          </div>
        </section>
        ${cta('nesting-bottom')}
      </div>
    </section>
  </main>
${renderFooter({ t, lang, slug, config, vars, includeLightbox: false, otherSlug: '' })}`;
}

export { esc, BRAND_SVG, APP_ICON, DL_ICON, renderHead, renderLanguageMenu, renderPhonePath };
