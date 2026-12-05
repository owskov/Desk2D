// Zero-dependency HTML page renderer for desk2d.com (EN at /, DA at /da/).
// Generates Home, Feature Catalog (/features/), Changelog (/changelog/) in both languages.

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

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
    const authorObj = { '@type': 'Person', name: config.author.name };
    if (config.author?.profileUrl) authorObj.url = config.author.profileUrl;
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
      : slug === 'feedback'
        ? t.meta.feedbackTitle
        : t.meta.changelogTitle,
    vars,
  );
  const pageDesc = interpolate(
    slug === 'features'
      ? t.meta.featuresDesc
      : slug === 'feedback'
        ? t.meta.feedbackDesc
        : t.meta.changelogDesc,
    vars,
  );
  const crumbName = slug === 'features' ? t.nav.features : slug === 'feedback' ? t.nav.feedback : t.nav.changelog;
  const pageType = slug === 'feedback' ? 'ContactPage' : 'CollectionPage';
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

const BRAND_SVG = `<svg class="brand__mark" viewBox="0 0 48 48" aria-hidden="true" focusable="false"><path fill="currentColor" fill-rule="evenodd" d="M10 7h17l11 11v12L27 41H10V7zm6.5 6.5v21h8.8l6.2-6.2v-8.6l-6.2-6.2H16.5Z"/><path class="brand__accent" d="M24 19l5 5-5 5-5-5 5-5Z"/><path class="brand__accent" d="M8 44h32v2H8v-2Zm0-2h2v4H8v-4Zm30 0h2v4h-2v-4Z"/></svg>`;
const FOOTER_MARK = `<svg class="footer__mark" viewBox="0 0 48 48" aria-hidden="true" focusable="false"><path fill="currentColor" fill-rule="evenodd" d="M10 7h17l11 11v12L27 41H10V7zm6.5 6.5v21h8.8l6.2-6.2v-8.6l-6.2-6.2H16.5Z"/><path class="brand__accent" d="M24 19l5 5-5 5-5-5 5-5Z"/><path class="brand__accent" d="M8 44h32v2H8v-2Zm0-2h2v4H8v-4Zm30 0h2v4h-2v-4Z"/></svg>`;
const DL_ICON = `<svg class="i" viewBox="0 0 20 20" aria-hidden="true"><path d="M10 3v9m0 0-3.5-3.5M10 12l3.5-3.5M4 15.5h12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const APP_ICON = `<svg class="i" viewBox="0 0 20 20" aria-hidden="true"><rect x="2.5" y="3.5" width="15" height="11" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M8.5 6.8v4.4L12.3 9z" fill="currentColor"/><path d="M6.5 17h7" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>`;
const MENU_ICON = `<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3 5.5h14M3 10h14M3 14.5h14" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>`;

// Canonical English CAD aliases + exact CAD command names (uniform across EN & DA per STRATEGY.md §3.2)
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
  const p = lang === 'da' ? '/da' : '';
  return slug ? `${p}/${slug}/` : `${p || ''}/`;
}

function renderHead({ t, lang, slug, title, description, config, preloadHero, jsonLdTag }) {
  const canonical = `${config.siteUrl}${pageUrl(lang, slug)}`;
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
  <link rel="alternate" hreflang="en" href="${esc(enUrl)}">
  <link rel="alternate" hreflang="da" href="${esc(daUrl)}">
  <link rel="alternate" hreflang="x-default" href="${esc(enUrl)}">
  <meta name="theme-color" media="(prefers-color-scheme: light)" content="#f8f5f1">
  <meta name="theme-color" media="(prefers-color-scheme: dark)" content="#0c0f13">
  <meta name="color-scheme" content="light dark">
  <meta name="referrer" content="no-referrer">
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="Desk2D">
  <meta property="og:locale" content="${esc(t.locale)}">
  <meta property="og:locale:alternate" content="${esc(t.otherLocale)}">
  <meta property="og:title" content="${esc(title)}">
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

function renderHeader({ t, lang, slug, config }) {
  const home = pageUrl(lang, '');
  const featuresHref = pageUrl(lang, 'features');
  const changelogHref = pageUrl(lang, 'changelog');
  const feedbackHref = pageUrl(lang, 'feedback');
  const otherHref = pageUrl(t.otherLang, slug);
  const isHome = slug === '';
  const anc = (id) => (isHome ? `#${id}` : `${home}#${id}`);
  const hasDl = Boolean(config.downloads?.primary?.url);
  const hasDemo = Boolean(config.demo?.url);

  // Header priority matches Hero: browser edition leads when live (zero-install frictionless path)
  let ctaHtml = '';
  let mobileCtaLink = '';
  if (hasDemo && hasDl) {
    ctaHtml = `<a class="btn btn--sm btn--ghost nav__try" href="${esc(anc('download'))}">${esc(t.nav.download)}</a>
      <a class="btn btn--sm btn--primary nav__cta" href="${esc(config.demo.url)}">${esc(t.nav.tryOnline)}</a>`;
    mobileCtaLink = `<a href="${esc(config.demo.url)}">${esc(t.nav.tryOnline)}</a><a href="${esc(anc('download'))}">${esc(t.nav.download)}</a>`;
  } else if (hasDemo) {
    ctaHtml = `<a class="btn btn--sm btn--primary nav__cta" href="${esc(config.demo.url)}">${esc(t.nav.tryOnline)}</a>`;
    mobileCtaLink = `<a href="${esc(config.demo.url)}">${esc(t.nav.tryOnline)}</a>`;
  } else if (hasDl) {
    ctaHtml = `<a class="btn btn--sm btn--primary nav__cta" href="${esc(anc('download'))}">${esc(t.nav.download)}</a>`;
    mobileCtaLink = `<a href="${esc(anc('download'))}">${esc(t.nav.download)}</a>`;
  } else {
    ctaHtml = `<a class="btn btn--sm btn--ghost nav__cta" href="${esc(anc('download'))}">${esc(t.nav.preReleaseCta)}</a>`;
    mobileCtaLink = `<a href="${esc(anc('download'))}">${esc(t.nav.preReleaseCta)}</a>`;
  }

  return `  <a class="skip" href="#main">${esc(t.skip)}</a>
  <header class="nav" id="top">
    <div class="wrap nav__inner">
      <a class="brand" href="${esc(home)}" aria-label="${esc(t.nav.homeAria)}">
        ${BRAND_SVG}
        <span class="brand__name">Desk2D</span>
        <span class="brand__ver mono">v${esc(config.release.version)}</span>
      </a>
      <nav class="nav__links" aria-label="${esc(t.nav.primaryAria)}">
        <a href="${esc(anc('familiar'))}">${esc(t.nav.workflow)}</a>
        <a href="${esc(anc('trades'))}">${esc(t.nav.trades)}</a>
        <a href="${esc(featuresHref)}"${slug === 'features' ? ' aria-current="page"' : ''}>${esc(t.nav.features)}</a>
        <a href="${esc(changelogHref)}"${slug === 'changelog' ? ' aria-current="page"' : ''}>${esc(t.nav.changelog)}</a>
        <a href="${esc(anc('compare'))}">${esc(t.nav.compare)}</a>
        <a href="${esc(anc('faq'))}">${esc(t.nav.faq)}</a>
        <a href="${esc(feedbackHref)}"${slug === 'feedback' ? ' aria-current="page"' : ''}>${esc(t.nav.feedback)}</a>
      </nav>
      <a class="lang-switch mono" href="${esc(otherHref)}" hreflang="${esc(t.otherLang)}" lang="${esc(t.otherLang)}">${esc(t.nav.langText)}</a>
      <details class="nav__menu">
        <summary class="nav__menu-btn" aria-label="${esc(t.nav.sectionsAria)}">${MENU_ICON}</summary>
        <nav class="nav__menu-panel" aria-label="${esc(t.nav.sectionsAria)}">
          ${mobileCtaLink}
          <a href="${esc(anc('familiar'))}">${esc(t.nav.workflow)}</a>
          <a href="${esc(anc('trades'))}">${esc(t.nav.trades)}</a>
          <a href="${esc(featuresHref)}">${esc(t.nav.features)}</a>
          <a href="${esc(changelogHref)}">${esc(t.nav.changelog)}</a>
          <a href="${esc(anc('compare'))}">${esc(t.nav.compare)}</a>
          <a href="${esc(anc('faq'))}">${esc(t.nav.faq)}</a>
          <a href="${esc(feedbackHref)}">${esc(t.nav.feedback)}</a>
          <a href="${esc(otherHref)}" hreflang="${esc(t.otherLang)}" lang="${esc(t.otherLang)}">${esc(t.otherLabel)}</a>
        </nav>
      </details>
      ${ctaHtml}
    </div>
  </header>`;
}

function renderFooter({ t, lang, slug, config, vars, sheetLabel, includeLightbox, extraScripts = '' }) {
  const home = pageUrl(lang, '');
  const featuresHref = pageUrl(lang, 'features');
  const changelogHref = pageUrl(lang, 'changelog');
  const feedbackHref = pageUrl(lang, 'feedback');
  const otherHref = pageUrl(t.otherLang, slug);
  const authorLoc = lang === 'da' ? config.author.locationDa : config.author.locationEn;
  const hasDl = Boolean(config.downloads?.primary?.url);
  const hasDemo = Boolean(config.demo?.url);
  let footerStartLinks = '';
  if (hasDemo && hasDl) {
    footerStartLinks = `<a href="${esc(config.demo.url)}">${esc(t.nav.tryOnline)}</a>\n        <a href="${esc(home)}#download">${esc(t.nav.download)}</a>`;
  } else if (hasDemo) {
    footerStartLinks = `<a href="${esc(config.demo.url)}">${esc(t.nav.tryOnline)}</a>`;
  } else if (hasDl) {
    footerStartLinks = `<a href="${esc(home)}#download">${esc(t.nav.download)}</a>`;
  } else {
    footerStartLinks = `<a href="${esc(home)}#download">${esc(t.nav.preReleaseCta)}</a>`;
  }

  const footerSourceLinks = [];
  if (hasDemo && config.demo?.sourceUrl) {
    footerSourceLinks.push(`<a href="${esc(config.demo.sourceUrl)}"${config.demo.sourceUrl.startsWith('http') ? ' rel="noopener"' : ''}>${esc(t.footer.browserSourceCode)}</a>`);
  }
  if (hasDl && config.downloads?.primary?.sourceUrl) {
    footerSourceLinks.push(`<a href="${esc(config.downloads.primary.sourceUrl)}"${config.downloads.primary.sourceUrl.startsWith('http') ? ' rel="noopener"' : ''}>${esc(t.footer.winSourceCode)}</a>`);
  }
  if (config.links?.repository) {
    footerSourceLinks.push(`<a href="${esc(config.links.repository)}" rel="noopener">${esc(t.footer.sourceCode)}</a>`);
  }
  const repoLink = footerSourceLinks.join('\n        ');
  const issueLink = config.links?.issues
    ? `<a href="${esc(config.links.issues)}" rel="noopener">${esc(t.footer.reportIssue)}</a>`
    : '';
  const contactLink = config.author?.contactEmail
    ? `<a href="mailto:${esc(config.author.contactEmail)}">${esc(interpolate(t.footer.contact, vars))}</a>`
    : (config.author?.profileUrl ? `<a href="${esc(config.author.profileUrl)}" rel="noopener">${esc(interpolate(t.footer.contact, vars))}</a>` : '');

  const lightboxHtml = includeLightbox
    ? `\n  <dialog class="lightbox" aria-label="${esc(t.lightbox.aria)}">
    <div class="lightbox__bar"><button class="lightbox__zoom mono" type="button" aria-pressed="false">${esc(t.lightbox.zoom)}</button><form method="dialog"><button class="lightbox__close" aria-label="${esc(t.lightbox.close)}">✕</button></form></div>
    <p id="lightbox-hint" class="sr-only">${esc(t.lightbox.viewHint)}</p>
    <div class="lightbox__view" tabindex="0" role="region" aria-label="${esc(t.lightbox.viewAria)}" aria-describedby="lightbox-hint"></div>
    <p class="lightbox__cap mono"></p>
  </dialog>`
    : '';

  return `  <footer class="footer">
    <div class="wrap">
      <div class="footer__brand">
        <a class="footer__home" href="${esc(home)}" aria-label="${esc(t.nav.homeAria)}">
          ${FOOTER_MARK}
          <span class="footer__word">Desk<span class="footer__word-accent">2D</span></span>
        </a>
        <p class="footer__tagline">${esc(t.footer.tagline)}</p>
      </div>
      <div class="tb" role="group" aria-label="${esc(t.a11y.titleBlock)}">
        <div class="tb__cell tb__cell--title"><span class="tb__k mono">${esc(t.footer.project)}</span><span class="tb__v tb__v--big">Desk2D</span><span class="tb__v">${esc(t.footer.tagline)}</span></div>
        <div class="tb__cell"><span class="tb__k mono">${esc(t.footer.author)}</span><span class="tb__v">${esc(config.author.name)} · ${esc(authorLoc)}</span></div>
        <div class="tb__cell"><span class="tb__k mono">${esc(t.footer.version)}</span><span class="tb__v mono">${esc(config.release.version)}</span></div>
        <div class="tb__cell"><span class="tb__k mono">${esc(t.footer.released)}</span><span class="tb__v mono">${esc(config.release.date)}</span></div>
        <div class="tb__cell tb__cell--lic"><span class="tb__k mono">${esc(t.footer.licence)}</span><span class="tb__v mono">${esc(config.release.license)}</span></div>
        <div class="tb__cell"><span class="tb__k mono">${esc(t.footer.cookies)}</span><span class="tb__v mono">0</span></div>
        <div class="tb__cell"><span class="tb__k mono">${esc(t.footer.price)}</span><span class="tb__v mono">${esc(t.footer.priceVal)}</span></div>
        <div class="tb__cell"><span class="tb__k mono">${esc(t.footer.sheet)}</span><span class="tb__v mono">${esc(sheetLabel)}</span></div>
      </div>
      <nav class="footer__links" aria-label="${esc(t.a11y.footerNav)}">
        ${footerStartLinks}
        <a href="${esc(featuresHref)}">${esc(t.nav.features)}</a>
        <a href="${esc(changelogHref)}">${esc(t.nav.changelog)}</a>
        <a href="${esc(home)}#compare">${esc(t.nav.compare)}</a>
        <a href="${esc(home)}#faq">${esc(t.nav.faq)}</a>
        <a href="${esc(feedbackHref)}">${esc(t.footer.reportIssue)}</a>
        <a href="${esc(otherHref)}" hreflang="${esc(t.otherLang)}" lang="${esc(t.otherLang)}">${esc(t.otherLabel)}</a>
        ${repoLink}
        ${issueLink}
        ${contactLink}
        <a href="#top">${esc(t.footer.backTop)}</a>
      </nav>
      <p class="legal">${esc(interpolate(t.footer.legal, vars))}</p>
    </div>
  </footer>${lightboxHtml}
  <script src="/assets/main.js" defer></script>${extraScripts}
</body>
</html>`;
}

// Valid HTML5 figure model: <figcaption> is strictly last child of <figure>; <details> sits immediately after </figure>
function renderVideoFigure({ src, poster, posterSm, w, h, label, aria, figCap, transcript, steps, stepsLabel, tracks, t, extraClass = '', topDim = '' }) {
  const posterSmAttr = posterSm ? ` data-poster-sm="${esc(posterSm)}"` : '';
  const dimHtml = topDim ? `<div class="frame__dim frame__dim--top mono" aria-hidden="true"><span>${esc(topDim)}</span></div>` : '';
  const tracksHtml = Array.isArray(tracks) && tracks.length
    ? tracks.map((tr) => `\n              <track kind="captions" src="${esc(tr.src)}" srclang="${esc(tr.srclang)}" label="${esc(tr.label)}"${tr.isDefault ? ' default' : ''}>`).join('')
    : '';
  const descBody = Array.isArray(steps) && steps.length
    ? `<ol class="vid-steps">${steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>`
    : `<p>${esc(transcript)}</p>`;
  const descSummary = stepsLabel || t.a11y.videoTranscriptLabel;
  return `<div class="video-block ${extraClass}">
        <figure class="frame frame--video">
          ${dimHtml}
          <div class="frame__media">
            <video class="autoplay" muted loop playsinline controls preload="none" width="${w}" height="${h}" data-poster="${esc(poster)}"${posterSmAttr} data-label="${esc(label)}" aria-label="${esc(aria)}">
              <source src="${esc(src)}" type="video/mp4">${tracksHtml}
            </video>
          </div>
          <figcaption class="frame__cap mono"><button class="vidctl" type="button" data-play="${esc(t.a11y.play)}" data-pause="${esc(t.a11y.pause)}" hidden><span aria-hidden="true"></span></button><span>${esc(figCap)}</span></figcaption>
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
    actions = `<a class="btn btn--primary" href="${esc(config.demo.url)}">${APP_ICON} ${I(t.hero.ctaTry)}</a>
      <a class="btn btn--ghost" href="${esc(home)}#download">${DL_ICON} ${I(t.hero.ctaDownload)}</a>`;
  } else if (hasDemo) {
    actions = `<a class="btn btn--primary" href="${esc(config.demo.url)}">${APP_ICON} ${I(t.hero.ctaTry)}</a>`;
  } else if (hasDl) {
    actions = `<a class="btn btn--primary" href="${esc(home)}#download">${DL_ICON} ${I(t.hero.ctaDownload)}</a>`;
  } else {
    actions = `<a class="btn btn--ghost" href="${esc(home)}#download">${esc(t.nav.preReleaseCta)}</a>
      <a class="btn btn--ghost" href="${esc(home)}">${esc(t.featuresPage.backHome)}</a>`;
  }

  return `
        <div class="callout-bar subpage-cta">
          <div>
            <h2>${I(isLive ? t.featuresPage.ctaTitleLive : t.featuresPage.ctaTitlePre)}</h2>
            <p>${I(isLive ? t.featuresPage.ctaBodyLive : t.featuresPage.ctaBodyPre)}</p>
          </div>
          <div class="subpage-cta__actions">${actions}</div>
        </div>`;
}

export function renderHomePage({ t, lang, config, vars, featuresData, videosData, compareData, jsonLdTag }) {
  const I = (s) => esc(interpolate(s, vars));
  const hasDl = Boolean(config.downloads?.primary?.url);
  const hasDemo = Boolean(config.demo?.url);
  const isLive = hasDl || hasDemo;
  const featuresHref = pageUrl(lang, 'features');
  const changelogHref = pageUrl(lang, 'changelog');

  // Persona-guaranteed featured selection: 1 newest featured item per target group (lt, maker, occasional, studio)
  const featuredCandidates = featuresData.items
    .map((item, idx) => ({ item, idx }))
    .filter(({ item }) => item.featured)
    .sort((a, b) => cmpSemverDesc(a.item.since, b.item.since) || (a.idx - b.idx));
  const featured = PERSONA_ORDER
    .map((p) => featuredCandidates.find(({ item }) => item.persona === p)?.item)
    .filter(Boolean);

  let heroActions = '';
  if (hasDemo && hasDl) {
    heroActions = `
          <a class="btn btn--primary btn--lg" href="${esc(config.demo.url)}">${APP_ICON} ${I(t.hero.ctaTry)}</a>
          <a class="btn btn--ghost btn--lg" href="#download">${DL_ICON} ${I(t.hero.ctaDownload)}</a>`;
  } else if (hasDemo) {
    heroActions = `
          <a class="btn btn--primary btn--lg" href="${esc(config.demo.url)}">${APP_ICON} ${I(t.hero.ctaTry)}</a>
          <a class="btn btn--ghost btn--lg" href="${esc(featuresHref)}">${I(t.hero.ctaFeatures)}</a>`;
  } else if (hasDl) {
    heroActions = `
          <a class="btn btn--primary btn--lg" href="#download">${DL_ICON} ${I(t.hero.ctaDownload)}</a>
          <a class="btn btn--ghost btn--lg" href="${esc(featuresHref)}">${I(t.hero.ctaFeatures)}</a>`;
  } else {
    heroActions = `
          <a class="btn btn--primary btn--lg" href="#familiar">${I(t.hero.ctaSeeWork)}</a>
          <a class="btn btn--ghost btn--lg" href="${esc(featuresHref)}">${I(t.hero.ctaFeatures)}</a>`;
  }

  const fkeys = lang === 'da' ? FKEYS_DA : FKEYS_EN;
  const globalPreviewSet = new Set(vars?._previewCommands || []);
  const hasAnyPreview = (vars?.stats?.previewCommands ?? globalPreviewSet.size) > 0;
  const renderMaturityPill = (maturity) => (
    maturity === 'preview'
      ? `<span class="pill pill--exp">${esc(t.featuresPage.statusPreview)}</span>`
      : (maturity === 'mixed'
          ? `<span class="pill pill--exp">${esc(t.featuresPage.statusMixed)}</span>`
          : '')
  );
  const previewNoticeHtml = hasAnyPreview && t.s2.previewNotice
    ? `<p class="preview-notice mono"><span class="pill pill--exp">${esc(t.featuresPage.statusPreview)}</span> <span>${I(t.s2.previewNotice)}</span></p>`
    : '';

  const tradeTabs = t.s2.tabs.map((tab, idx) => {
    const tabExp = tab._maturity && tab._maturity !== 'core'
      ? ` <span class="tab-exp mono">${esc(t.s2.tabExpShort)}</span>`
      : '';
    return `<button class="ind__tab" type="button" role="tab" id="ind-tab-${esc(tab.id)}" aria-controls="ind-${esc(tab.id)}" aria-selected="${idx === 0 ? 'true' : 'false'}"><span class="ind__code mono" aria-hidden="true">${esc(tab.code)}</span>${esc(tab.label)}${tabExp}</button>`;
  }).join('\n            ');

  const tradePanels = t.s2.tabs.map((tab) => {
    const tabPrevSet = new Set(tab._previewCommands || []);
    const tabBadge = renderMaturityPill(tab._maturity);
    return `
          <div class="ind__panel" role="tabpanel" id="ind-${esc(tab.id)}" aria-labelledby="ind-tab-${esc(tab.id)}" tabindex="0">
            <figure class="frame ind__fig">
              <div class="frame__media">
                <button class="ind__zoom" type="button" aria-label="${esc(t.a11y.openLargerPrefix)} ${esc(tab.imgAlt)}" data-full="${esc(tab.imgFull)}" data-caption="${esc(tab.zoomCap)}">
                  <img src="${esc(tab.imgThumb)}" srcset="${esc(tab.imgThumb)} 960w, ${esc(tab.imgFull)} ${tab.imgW}w" sizes="(min-width: 1180px) 680px, (min-width: 1080px) 58vw, 100vw" width="${tab.imgW}" height="${tab.imgH}" loading="lazy" decoding="async" alt="${esc(tab.imgAlt)}">
                </button>
              </div>
              <figcaption class="frame__cap mono">${esc(tab.figCap)}</figcaption>
            </figure>
            <div class="ind__body">
              <div class="ind__kicker-row mono"><p class="ind__kicker">${esc(tab.kicker)}</p>${tabBadge}</div>
              <h3>${esc(tab.title)}</h3>
              <p>${esc(tab.body)}</p>
              <h4 class="mini mono">${esc(t.s2.typicalLabel)}</h4>
              <ul class="ind__list">${tab.typical.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
              <h4 class="mini mono">${esc(t.s2.cmdsLabel)}</h4>
              <ul class="ind__cmds mono" aria-label="${esc(t.a11y.commands)}">${tab.cmds.map((c) => `<li${tabPrevSet.has(c) ? ' class="is-preview-cmd"' : ''}>${esc(c)}</li>`).join('')}</ul>
            </div>
          </div>`;
  }).join('');

  const featuredCards = featured.map((item) => {
    const loc = item[lang];
    const previewSet = new Set(item._previewCommands || []);
    const maturityBadge = item._maturity === 'preview'
      ? `<span class="pill pill--exp">${esc(t.featuresPage.statusPreview)}</span>`
      : (item._maturity === 'mixed'
          ? `<span class="pill pill--exp">${esc(t.featuresPage.statusMixed)}</span>`
          : '');
    return `
          <article class="card card--feature">
            <div class="card__top mono"><span class="pill">${esc(loc.audience)}</span>${maturityBadge}<span class="ver-tag">v${esc(item.since)}</span></div>
            <h3><a class="card__link" href="${esc(featuresHref)}#feat-${esc(item.id)}">${esc(loc.title)}</a></h3>
            <p>${esc(loc.summary)}</p>
            <ul class="ind__cmds mono" aria-label="${esc(t.a11y.commands)}">${item.commands.map((c) => `<li${previewSet.has(c) ? ' class="is-preview-cmd"' : ''}>${esc(c)}</li>`).join('')}</ul>
          </article>`;
  }).join('');

  const wishesHtml = t.s3.wishes.map((w) => {
    const wishPrevSet = new Set(w._previewCommands || []);
    const wishBadge = renderMaturityPill(w._maturity);
    const media = w.kind === 'video'
      ? renderVideoFigure({
          src: w.src, poster: w.poster, posterSm: w.posterSm, w: w.w, h: w.h,
          label: w.label, aria: w.aria, figCap: w.figCap, transcript: w.videoTranscript,
          t, extraClass: 'wish__fig',
        })
      : `<figure class="frame wish__fig">
              <div class="frame__media">
                <button class="ind__zoom" type="button" aria-label="${esc(t.a11y.openLargerPrefix)} ${esc(w.imgAlt)}" data-full="${esc(w.imgFull)}" data-caption="${esc(w.zoomCap)}">
                  <picture><source media="(max-width: 560px)" srcset="${esc(w.imgPhone)}" sizes="100vw"><img src="${esc(w.imgSrc)}" srcset="${esc(w.imgSrcset)}" sizes="(min-width: 1080px) 560px, 100vw" width="${w.imgW}" height="${w.imgH}" loading="lazy" decoding="async" alt="${esc(w.imgAlt)}"></picture>
                </button>
              </div>
              <figcaption class="frame__cap mono">${esc(w.figCap)}</figcaption>
            </figure>`;
    return `
          <article class="wish">
            ${media}
            <div class="wish__body">
              <div class="wish__meta-row mono">${wishBadge}</div>
              <p class="wish__ask"><span class="mono">${esc(t.s3.requestLabel)}</span> ${esc(w.ask)}</p>
              <h3>${esc(w.title)}</h3>
              <p>${I(w.body)}</p>
              <ul class="ind__cmds mono" aria-label="${esc(t.a11y.commands)}">${w.cmds.map((c) => `<li${wishPrevSet.has(c) ? ' class="is-preview-cmd"' : ''}>${esc(c)}</li>`).join('')}</ul>
            </div>
          </article>`;
  }).join('');

  const issueBanner = config.links?.issues
    ? `<p class="ind__note"><a href="${esc(config.links.issues)}" rel="noopener">${esc(t.s3.requestCta)}</a></p>`
    : `<p class="ind__note">${esc(t.s3.requestCtaFallback)} <a href="${esc(changelogHref)}">${esc(t.s3.changelogLink)}</a></p>`;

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
      extraClass: 'wish__fig',
    });
    return `
          <article class="wish wish--video" id="video-${esc(v.slug)}" data-vcat="${esc(v.category)}">
            <div class="wish__top mono">
              <span class="wish__top-pills"><span class="pill">${esc(loc.categoryLabel)}</span>${vidBadge}</span>
              <span class="wish__dur">${esc(String(v.durationSec))}${esc(t.s3.videosDurationSuffix)}</span>
            </div>
            ${videoMedia}
            <div class="wish__body">
              <h3>${esc(loc.title)}</h3>
              <p>${esc(loc.summary)}</p>
              <ul class="ind__cmds mono" aria-label="${esc(t.a11y.commands)}">${v.commands.map((c) => `<li${vidPrevSet.has(c) ? ' class="is-preview-cmd"' : ''}>${esc(c)}</li>`).join('')}</ul>
            </div>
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
  const occasionalHref = hasDemo ? config.demo.url : '#download';
  const occasionalCta = hasDemo ? t.s2.occasionalCtaDemo : (hasDl ? t.s2.occasionalCtaDl : t.s2.occasionalCtaPre);

  // Section 06 conditional direct project links (shown whenever any link is populated)
  const soloLinks = [];
  if (config.links?.repository) soloLinks.push(`<a href="${esc(config.links.repository)}" rel="noopener">${esc(t.s6.linksRepo)}</a>`);
  if (config.links?.issues) soloLinks.push(`<a href="${esc(config.links.issues)}" rel="noopener">${esc(t.s6.linksIssues)}</a>`);
  if (config.author?.contactEmail) soloLinks.push(`<a href="mailto:${esc(config.author.contactEmail)}">${I(t.s6.linksContact)}</a>`);
  if (config.author?.profileUrl) soloLinks.push(`<a href="${esc(config.author.profileUrl)}" rel="noopener">${I(t.s6.linksProfile)}</a>`);
  const soloLinksHtml = soloLinks.length
    ? `<nav class="solo-links mono" aria-label="${esc(t.s6.linksHeading)}">${soloLinks.join(' <span aria-hidden="true">·</span> ')}</nav>`
    : '';

  // Section 07 4-state heading & body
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
  const shaLine = hasSha
    ? `<p class="dl__sum mono"><a href="${esc(config.downloads.primary.sha256Url)}">${esc(t.a11y.sha256)}</a></p>`
    : '';

  let downloadBodyHtml = '';
  if (!isLive) {
    downloadBodyHtml = `
        <div class="dl">
          <div class="dl__card">
            <p class="mono dl__ver">Desk2D v${esc(config.release.version)} · ${esc(t.changelogPage.releasedLabelPre)}</p>
            <h3>${I(t.s7.preCardTitle)}</h3>
            <ul class="ticks ticks--tight">
              ${t.s7.preItems.map((it) => `<li>${esc(it)}</li>`).join('\n              ')}
            </ul>
            <p class="dl__note">${esc(t.s7.autosaveNote)}</p>
          </div>
        </div>`;
  } else {
    const browserBlock = hasDemo
      ? `<div class="dl__try dl__try--stack">
            <div>
              <h3>${esc(t.s7.browserTitle)}</h3>
              <p class="dl__meta mono">${esc(lang === 'da' ? config.release.browserPlatformDa : config.release.browserPlatform)}</p>
              <p>${esc(t.s7.browserBody)}</p>
            </div>
            <div><a class="btn btn--primary btn--lg" href="${esc(config.demo.url)}">${APP_ICON} ${esc(t.s7.browserBtn)}</a></div>
          </div>`
      : '';
    const winBlock = hasDl
      ? `<div class="dl__card">
            <div class="dl__head">
              <div>
                <p class="mono dl__ver">Desk2D ${esc(config.release.version)} · ${esc(config.release.date)}${sizeBadge}</p>
                <h3>${I(t.s7.winTitle)}</h3>
                <p class="dl__meta mono">${esc(lang === 'da' ? config.release.platformDa : config.release.platform)} · ${esc(config.release.license)}</p>
              </div>
              <a class="btn btn--primary btn--lg" href="${esc(config.downloads.primary.url)}" download>${DL_ICON} ${I(t.s7.winBtn)}</a>
            </div>
            ${shaLine}
            <ol class="steps">
              ${t.s7.winSteps.map((st, idx) => `<li><span class="mono">0${idx + 1}</span><div>${esc(st)}</div></li>`).join('\n              ')}
            </ol>
            <p class="dl__note">${esc(hasSha ? t.s7.smartScreenNoteWithSha : t.s7.smartScreenNoteNoSha)}</p>
          </div>`
      : '';

    // Channel-specific GPL source & requirements block rendered in ALL live modes (browser-only, ZIP-only, or both)
    const moreCells = [];
    if (hasDemo) {
      const demoSrcLink = config.demo.sourceUrl
        ? `<a href="${esc(config.demo.sourceUrl)}"${config.demo.sourceUrl.startsWith('http') ? ' rel="noopener"' : ''}>${esc(t.s7.sourceLink)}</a>. `
        : '';
      moreCells.push(`<div><h4 class="mini mono">${esc(t.s7.browserSourceLabel)}</h4><p>${demoSrcLink}${esc(demoSourceNote)}</p></div>`);
    } else {
      moreCells.push(`<div><h4 class="mini mono">${esc(t.s7.browserTitle)}</h4><p>${esc(t.s7.pendingDemoNote)}</p></div>`);
    }
    if (hasDl) {
      const winSrcLink = config.downloads.primary.sourceUrl
        ? `<a href="${esc(config.downloads.primary.sourceUrl)}"${config.downloads.primary.sourceUrl.startsWith('http') ? ' rel="noopener"' : ''}>${esc(t.s7.sourceLink)}</a>. `
        : '';
      moreCells.push(`<div><h4 class="mini mono">${esc(t.s7.winSourceLabel)}</h4><p>${winSrcLink}${esc(winSourceNote)}</p></div>`);
      const inst = config.downloads.installer;
      const instHtml = inst?.url
        ? `<a href="${esc(inst.url)}" download>${esc(t.s7.installerLink)}</a> · <a href="${esc(inst.sha256Url)}">${esc(t.a11y.sha256)}</a> · <a href="${esc(inst.sourceUrl)}"${inst.sourceUrl.startsWith('http') ? ' rel="noopener"' : ''}>${esc(t.s7.sourceLink)}</a>`
        : esc(installerNote);
      moreCells.push(`<div><h4 class="mini mono">${I(t.s7.installerLabel)}</h4><p>${instHtml}</p></div>`);
    } else {
      moreCells.push(`<div><h4 class="mini mono">${I(t.s7.winTitle)}</h4><p>${esc(t.s7.pendingWinNote)}</p></div>`);
    }
    if (config.links?.repository) {
      moreCells.push(`<div><h4 class="mini mono">${esc(t.s7.repoLabel)}</h4><p><a href="${esc(config.links.repository)}" rel="noopener">${esc(t.s7.repoLink)}</a></p></div>`);
    }
    const reqBody = (hasDemo && hasDl) ? t.s7.reqBodyBoth : (hasDemo ? t.s7.reqBodyDemo : t.s7.reqBodyDl);
    moreCells.push(`<div><h4 class="mini mono">${esc(t.s7.reqLabel)}</h4><p>${esc(reqBody)}</p></div>`);

    downloadBodyHtml = `<div class="dl">${browserBlock}${winBlock}<div class="dl__card dl__more--standalone"><div class="dl__more">${moreCells.join('')}</div><p class="dl__note">${esc(t.s7.autosaveNote)}</p></div></div>`;
  }

  const allFaqItems = buildFaqList({ t, config, vars });

  // Channel-accurate hero lede, meta, spec strip, and Section 06 bus-factor card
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
    <!-- HERO -->
    <section class="hero">
      <div class="wrap hero__grid">
        <div class="hero__copy">
          <p class="eyebrow mono"><span class="dot" aria-hidden="true"></span> <span>${I(isLive ? t.hero.eyebrowLive : t.hero.eyebrowPre)}</span></p>
          <h1 class="hero__title">${I(t.hero.titleLead)}<br><span class="hero__accent">${I(t.hero.titleAccent)}</span></h1>
          <p class="hero__lede">${I(heroLede)}</p>
          <div class="hero__actions">${heroActions}</div>
          <ul class="hero__meta mono" aria-label="${esc(t.a11y.releaseFacts)}">
            ${heroMeta.map((m) => `<li>${I(m)}</li>`).join('')}
          </ul>
        </div>
        <div class="hero__rail" aria-hidden="true">
          <span class="hero__rail-mark">${BRAND_SVG}</span>
          <span class="hero__rail-line"></span>
          <span class="hero__rail-text mono">Desk2D · 2D CAD</span>
        </div>
      </div>

      <div class="wrap wrap--wide">
        <figure class="frame frame--hero">
          <div class="frame__dim frame__dim--top mono" aria-hidden="true"><span>${I(t.hero.frameDim)}</span></div>
          <div class="frame__media">
            <picture>
              <source media="(max-width: 560px)" srcset="/media/arch-plan-canvas-800.webp 800w, /media/arch-plan-canvas-1360.webp 1360w" sizes="100vw" width="1360" height="960">
              <img src="/media/arch-plan-1600.webp" srcset="/media/arch-plan-960.webp 960w, /media/arch-plan-1600.webp 1600w, /media/arch-plan-2400.webp 2400w" sizes="(min-width: 1340px) 1290px, 100vw" width="2400" height="1350" alt="${I(t.hero.frameAlt)}" fetchpriority="high" decoding="async">
            </picture>
            <span class="callout callout--ribbon mono" aria-hidden="true">${esc(t.hero.callouts.ribbon)}</span>
            <span class="callout callout--layers mono" aria-hidden="true">${esc(t.hero.callouts.layers)}</span>
            <span class="callout callout--props mono" aria-hidden="true">${esc(t.hero.callouts.props)}</span>
            <span class="callout callout--cmd mono" aria-hidden="true">${esc(t.hero.callouts.cmd)}</span>
          </div>
          <figcaption class="frame__cap mono">${I(t.hero.frameCap)}</figcaption>
        </figure>
      </div>
    </section>

    <!-- SPEC STRIP -->
    <section class="specs" aria-label="${esc(t.a11y.keyFacts)}">
      <div class="wrap specs__grid">
        ${specItems.map((s) => `<div class="spec"><span class="spec__val">${I(s.val)}</span><span class="spec__key mono">${I(s.key)}</span></div>`).join('\n        ')}
      </div>
    </section>

    <!-- 01 FAMILIAR -->
    <section class="section" id="familiar" aria-labelledby="familiar-title">
      <div class="wrap">
        <header class="section__head">
          <p class="sheet mono"><span>${esc(t.s1.num)}</span> ${esc(t.s1.tag)}</p>
          <h2 id="familiar-title">${I(t.s1.title)}</h2>
          <p class="section__lede">${I(t.s1.lede)}</p>
        </header>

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
          extraClass: 'frame--cmd',
        })}

        <div class="keys">
          <div class="keys__aliases">
            <h3 class="mini mono">${esc(t.s1.aliasesTitle)}</h3>
            <ul class="keycaps" aria-label="${esc(t.a11y.aliases)}">
              ${KEYCAPS.map(([k, lbl]) => {
                const isExp = globalPreviewSet.has(lbl);
                return `<li${isExp ? ' class="is-preview-cmd"' : ''}><kbd>${esc(k)}</kbd><span>${esc(lbl)}${isExp ? ` <em class="keycap-exp mono">${esc(t.s2.tabExpShort)}</em>` : ''}</span></li>`;
              }).join('')}
            </ul>
          </div>
          <div class="keys__fkeys">
            <h3 class="mini mono">${esc(t.s1.fkeysTitle)}</h3>
            <ul class="fkeys" aria-label="${esc(t.a11y.fkeys)}">
              ${fkeys.map(([k, lbl]) => `<li><kbd>${esc(k)}</kbd><span>${esc(lbl)}</span></li>`).join('')}
            </ul>
            <p class="note">${I(t.s1.fkeysNote)}</p>
          </div>
        </div>

        <div class="cards cards--3">
          ${t.s1.cards.map((c) => {
            const cBadge = renderMaturityPill(c._maturity);
            return `<article class="card">${cBadge ? `<div class="card__top mono">${cBadge}</div>` : ''}<h3>${I(c.title)}</h3><p>${I(c.body)}</p></article>`;
          }).join('\n          ')}
        </div>
      </div>
    </section>

    <!-- 02 TRADES -->
    <section class="section section--alt" id="trades" aria-labelledby="trades-title">
      <div class="wrap">
        <header class="section__head">
          <p class="sheet mono"><span>${esc(t.s2.num)}</span> ${esc(t.s2.tag)}</p>
          <h2 id="trades-title">${I(t.s2.title)}</h2>
          <p class="section__lede">${I(t.s2.lede)}</p>
        </header>
        ${previewNoticeHtml}

        <div class="ind">
          <div class="ind__tabs" role="tablist" aria-label="${esc(t.s2.tabsAria)}">
            ${tradeTabs}
          </div>
          ${tradePanels}
        </div>

        <div class="callout-grid">
          <div class="callout-bar">
            <div>
              <div class="wood-head"><h3>${esc(t.s2.woodTitle)}</h3>${renderMaturityPill(t.s2._woodMaturity)}</div>
              <p>${esc(woodBody)}</p>
              <ul class="ind__cmds mono" aria-label="${esc(t.a11y.commands)}">${t.s2.woodCmds.map((c) => `<li${(t.s2._woodPreviewCommands || []).includes(c) ? ' class="is-preview-cmd"' : ''}>${esc(c)}</li>`).join('')}</ul>
            </div>
            <div class="callout-bar__actions">
              <a class="btn btn--ghost" href="#video-v4-joinery-dogbone-cutlist">${esc(t.s2.woodVideoLink)}</a>
              <a class="btn btn--ghost" href="${esc(featuresHref)}#feat-joinery-cutlist">${esc(t.s2.woodLink)}</a>
            </div>
          </div>
          <div class="callout-bar">
            <div>
              <h3>${esc(t.s2.occasionalTitle)}</h3>
              <p>${esc(occasionalBody)}</p>
            </div>
            <a class="btn btn--ghost" href="${esc(occasionalHref)}">${esc(occasionalCta)}</a>
          </div>
        </div>
      </div>
    </section>

    <!-- 03 HIGHLIGHTS + REAL CAPTURES -->
    <section class="section" id="wishes" aria-labelledby="wishes-title">
      <div class="wrap">
        <header class="section__head">
          <p class="sheet mono"><span>${esc(t.s3.num)}</span> ${esc(t.s3.tag)}</p>
          <h2 id="wishes-title">${I(t.s3.title)}</h2>
          <p class="section__lede">${I(t.s3.lede)}</p>
        </header>
        ${previewNoticeHtml}

        <div class="latest-band">
          <div class="latest-band__head">
            <h3 class="mini mono">${esc(t.s3.latestHeading)}</h3>
            <div class="latest-band__links mono">
              <a href="${esc(featuresHref)}">${esc(t.s3.allFeaturesLink)}</a>
              <a href="${esc(changelogHref)}">${esc(t.s3.changelogLink)}</a>
            </div>
          </div>
          <div class="cards cards--2">
            ${featuredCards}
          </div>
        </div>

        <div class="wishes-band">
          <div class="wishes-band__head">
            <h3 class="mini mono">${esc(t.s3.capturesHeading)}</h3>
          </div>
          <div class="wishes">
            ${wishesHtml}
          </div>
        </div>

        <div class="videos-band" id="forum-videos">
          <div class="videos-band__head">
            <h3 class="mini mono">${esc(t.s3.videosHeading)}</h3>
            <p class="videos-band__lede">${esc(t.s3.videosLede)}</p>
          </div>
          <div class="videos-filter" data-video-filter>
            <div class="filter-chips" role="group" aria-label="${esc(t.s3.videosFilterAria)}">
              ${videoFilterChips}
            </div>
            <p class="filter-status mono" role="status" aria-live="polite" data-video-status data-msg-many="${esc(t.s3.videosStatusMany)}"></p>
          </div>
          <div class="wishes" data-video-grid>
            ${forumVideosHtml}
          </div>
        </div>
        ${issueBanner}
      </div>
    </section>

    <!-- 04 FORMATS & SPEED -->
    <section class="section section--alt" id="formats" aria-labelledby="formats-title">
      <div class="wrap">
        <header class="section__head">
          <p class="sheet mono"><span>${esc(t.s4.num)}</span> ${esc(t.s4.tag)}</p>
          <h2 id="formats-title">${I(t.s4.title)}</h2>
          <p class="section__lede">${I(t.s4.lede)}</p>
        </header>

        <div class="formats">
          <div>
            <dl class="fmt">
              ${t.s4.formats.map((f) => `<div><dt class="mono">${esc(f.dt)}</dt><dd>${esc(f.dd)}</dd></div>`).join('\n              ')}
            </dl>
            <div class="honesty-box">
              <h3 class="mini mono">${esc(t.s4.honestyTitle)}</h3>
              <p>${esc(t.s4.honestyBody)}</p>
            </div>
          </div>

          <figure class="frame frame--paper">
            <div class="frame__media frame__media--paper">
              <img src="/media/pdf-export-1600.webp" srcset="/media/pdf-export-960.webp 960w, /media/pdf-export-1600.webp 1600w" sizes="(min-width: 1000px) 560px, 100vw" width="1600" height="1131" loading="lazy" decoding="async" alt="${esc(t.s4.pdfAlt)}">
            </div>
            <figcaption class="frame__cap mono"><span>${esc(t.s4.pdfCap)} · <a href="/media/bearing-housing-bh62-desk2d-export.pdf" download="bearing-housing-bh62-desk2d-export.pdf">${esc(t.s4.pdfDownload)}</a></span></figcaption>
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
            extraClass: 'frame--wide',
            topDim: t.s4.speedVideoDim,
          })}
          <p class="footnote">${esc(t.s4.speedFoot)}</p>
        </div>
      </div>
    </section>

    <!-- 05 COMPARE -->
    <section class="section" id="compare" aria-labelledby="compare-title">
      <div class="wrap">
        <header class="section__head">
          <p class="sheet mono"><span>${esc(t.s5.num)}</span> ${esc(t.s5.tag)}</p>
          <h2 id="compare-title">${I(t.s5.title)}</h2>
          <p class="section__lede">${I(t.s5.lede)}</p>
        </header>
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
            <button class="btn btn--sm btn--ghost" type="button" data-cmp-expand>${esc(t.s5.expandAll)}</button>
            <button class="btn btn--sm btn--ghost" type="button" data-cmp-collapse>${esc(t.s5.collapseAll)}</button>
            <button class="btn btn--sm btn--ghost" type="button" data-cmp-reset hidden>${esc(t.s5.resetSearch)}</button>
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
    </section>

    <!-- 06 SOLO DEV + PRIVACY -->
    <section class="section section--privacy" id="privacy" aria-labelledby="solo-title">
      <div class="wrap">
        <header class="section__head">
          <p class="sheet mono"><span>${esc(t.s6.num)}</span> ${esc(t.s6.tag)}</p>
          <h2 id="solo-title">${I(t.s6.title)}</h2>
          <p class="solo-about">${I(t.s6.aboutOle)}</p>
          <p class="section__lede">${I(t.s6.lede)}</p>
        </header>

        <div class="cards cards--3">
          ${s6Cards.map((c) => `<article class="card"><h3>${esc(c.title)}</h3><ul class="ticks ticks--tight">${c.items.map((it) => `<li>${esc(it)}</li>`).join('')}</ul></article>`).join('\n          ')}
        </div>
        ${soloLinksHtml}

        <div class="privacy privacy--compact">
          <div class="privacy__stamp" aria-hidden="true">
            <svg viewBox="0 0 120 120"><circle cx="60" cy="60" r="56" fill="none" stroke="currentColor" stroke-width="1"/><circle cx="60" cy="60" r="44" fill="none" stroke="currentColor" stroke-width="1" stroke-dasharray="3 4"/><text x="60" y="56" text-anchor="middle" class="stamp__big">0</text><text x="60" y="76" text-anchor="middle" class="stamp__small">COOKIES</text></svg>
          </div>
          <div>
            <h3>${esc(t.s6.privacyHeading)}</h3>
            <p class="section__lede">${esc(t.s6.privacySub)}</p>
            <div class="privacy__cols">
              <div>
                <h4 class="mini mono">${esc(t.s6.privacySiteTitle)}</h4>
                <ul class="ticks ticks--tight">${t.s6.privacySite.map((li) => `<li>${esc(li)}</li>`).join('')}</ul>
              </div>
              <div>
                <h4 class="mini mono">${esc(t.s6.privacyAppTitle)}</h4>
                <ul class="ticks ticks--tight">${t.s6.privacyApp.map((li) => `<li>${esc(li)}</li>`).join('')}</ul>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>

    <!-- 07 GET DESK2D -->
    <section class="section" id="download" aria-labelledby="download-title">
      <div class="wrap">
        <header class="section__head">
          <p class="sheet mono"><span>${esc(t.s7.num)}</span> ${esc(t.s7.tag)}</p>
          <h2 id="download-title">${I(s7Title)}</h2>
          <p class="section__lede">${I(s7Lede)}</p>
        </header>
        ${downloadBodyHtml}
      </div>
    </section>

    <!-- 08 FAQ -->
    <section class="section section--alt" id="faq" aria-labelledby="faq-title">
      <div class="wrap faq">
        <header class="section__head section__head--left">
          <p class="sheet mono"><span>${esc(t.s8.num)}</span> ${esc(t.s8.tag)}</p>
          <h2 id="faq-title">${I(t.s8.title)}</h2>
        </header>
        <div class="faq__list">
          ${allFaqItems.map((it) => `<details><summary>${esc(it.q)}</summary><p>${esc(it.a)}</p></details>`).join('\n          ')}
        </div>
      </div>
    </section>
  </main>
${renderFooter({ t, lang, slug: '', config, vars, sheetLabel: '1 / 3', includeLightbox: true })}`;
}

export function renderFeaturesPage({ t, lang, config, vars, featuresData, jsonLdTag }) {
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

  const cards = sortedItems.map((item) => {
    const loc = item[lang];
    const cat = catMap.get(item.category);
    const catText = cat ? `${cat[lang].short} ${cat[lang].label}` : '';
    const searchBlob = `${loc.title} ${loc.summary} ${loc.audience} ${catText} v${item.since} ${item.commands.join(' ')}`.toLowerCase();
    const partialBadge = item.status === 'partial'
      ? `<span class="pill pill--warn">${esc(t.featuresPage.statusPartial)}</span>`
      : '';
    const previewSet = new Set(item._previewCommands || []);
    const maturityBadge = (item.status === 'preview' || item._maturity === 'preview')
      ? `<span class="pill pill--exp">${esc(t.featuresPage.statusPreview)}</span>`
      : (item._maturity === 'mixed'
          ? `<span class="pill pill--exp">${esc(t.featuresPage.statusMixed)}</span>`
          : '');
    const videoLink = item.videoSlug
      ? `<p class="card__video mono"><a href="${esc(home)}#video-${esc(item.videoSlug)}">${esc(t.featuresPage.watchVideo)}</a></p>`
      : '';
    return `
        <article class="card card--feature" id="feat-${esc(item.id)}" data-cat="${esc(item.category)}" data-search="${esc(searchBlob)}">
          <div class="card__top mono"><span class="pill">${esc(loc.audience)}</span>${partialBadge}${maturityBadge}<span class="ver-tag">${esc(t.featuresPage.sincePrefix)}${esc(item.since)}</span></div>
          <h2>${esc(loc.title)}</h2>
          <p>${esc(loc.summary)}</p>
          <ul class="ind__cmds mono" aria-label="${esc(t.a11y.commands)}">${item.commands.map((c) => `<li${previewSet.has(c) ? ' class="is-preview-cmd"' : ''}>${esc(c)}</li>`).join('')}</ul>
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
    <section class="section subhero">
      <div class="wrap">
        <p class="subnav mono"><a href="${esc(home)}">${esc(t.featuresPage.backHome)}</a> · <a href="${esc(home)}#forum-videos">${esc(t.featuresPage.jumpVideos)}</a> · <a href="${esc(changelogHref)}">${esc(t.featuresPage.viewChangelog)}</a></p>
        <header class="section__head section__head--left">
          <p class="sheet mono"><span>${esc(vars.stats.commands)}</span> ${esc(t.featuresPage.tag)}</p>
          <h1>${esc(t.featuresPage.title)}</h1>
          <p class="section__lede">${I(t.featuresPage.lede)}</p>
        </header>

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
          <button class="btn btn--sm btn--ghost filter-reset" type="button" data-feature-reset hidden>${esc(t.a11y.resetFilter)}</button>
        </div>

        <div class="cards cards--2 feature-grid" data-feature-grid>
          ${cards}
        </div>
        ${renderSubpageCta({ t, lang, config, vars })}
      </div>
    </section>
  </main>
${renderFooter({ t, lang, slug: 'features', config, vars, sheetLabel: '2 / 3', includeLightbox: false })}`;
}

export function renderChangelogPage({ t, lang, config, vars, releasesData, jsonLdTag }) {
  const I = (s) => esc(interpolate(s, vars));
  const home = pageUrl(lang, '');
  const featuresHref = pageUrl(lang, 'features');
  const isLive = Boolean(config.demo?.url || config.downloads?.primary?.url);

  const jumpNav = releasesData.releases.length >= 3
    ? `<nav class="rel-jump mono" aria-label="${esc(t.a11y.jumpToVersion)}">${releasesData.releases.map((r) => `<a href="#v${esc(r.version)}">v${esc(r.version)}</a>`).join(' · ')}</nav>`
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
        ? `<a class="rel__link mono" href="${esc(featuresHref)}#feat-${esc(h.featureId)}">${esc(t.changelogPage.viewFeatureLink)}</a>`
        : '';
      return `
          <li class="rel__item">
            <div class="rel__item-head">
              <span class="pill mono">${esc(lang === 'da' ? h.tagDa : h.tagEn)}</span>
              <ul class="ind__cmds mono" aria-label="${esc(t.a11y.commands)}">${h.commands.map((c) => `<li>${esc(c)}</li>`).join('')}</ul>
              ${featLink}
            </div>
            <p>${I(lang === 'da' ? h.da : h.en)}</p>
          </li>`;
    }).join('');
    return `
      <article class="rel" id="v${esc(rel.version)}">
        <div class="rel__meta mono"><span class="rel__ver">v${esc(rel.version)}</span><span>${esc(statusLabel)} · ${esc(rel.date)}</span></div>
        <h2>${esc(headline)}</h2>
        <p class="rel__summary">${esc(summary)}</p>
        <ul class="rel__list">${items}</ul>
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
    <section class="section subhero">
      <div class="wrap">
        <p class="subnav mono"><a href="${esc(home)}">${esc(t.changelogPage.backHome)}</a> · <a href="${esc(featuresHref)}">${esc(t.changelogPage.viewFeatures)}</a></p>
        <header class="section__head section__head--left">
          <p class="sheet mono"><span>LOG</span> ${esc(t.changelogPage.tag)}</p>
          <h1>${esc(t.changelogPage.title)}</h1>
          <p class="section__lede">${esc(t.changelogPage.lede)}</p>
        </header>
        ${jumpNav}
        <div class="rel-stack">
          ${releasesHtml}
        </div>
        ${renderSubpageCta({ t, lang, config, vars })}
      </div>
    </section>
  </main>
${renderFooter({ t, lang, slug: 'changelog', config, vars, sheetLabel: '3 / 4', includeLightbox: false })}`;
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
    <section class="section subhero">
      <div class="wrap">
        <p class="subnav mono"><a href="${esc(home)}">${esc(fp.backHome)}</a> · <a href="${esc(featuresHref)}">${esc(fp.viewFeatures)}</a></p>
        <header class="section__head section__head--left">
          <p class="sheet mono"><span>FB</span> ${esc(fp.tag)}</p>
          <h1>${esc(fp.title)}</h1>
          <p class="section__lede">${esc(fp.lede)}</p>
        </header>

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
            <button type="button" id="fb-another" class="btn btn--ghost">${esc(fp.successAnother)}</button>
          </div>

          <div id="fb-fallback" class="fb-fallback" hidden>
            <h3>${esc(fp.fallbackTitle)}</h3>
            <p id="fb-fallback-msg"></p>
            <p>${esc(fp.fallbackHint)}</p>
            <div class="fb-actions">
              <button type="button" id="fb-fallback-download" class="btn btn--primary">${esc(fp.downloadFallbackBtn)}</button>
              <button type="button" id="fb-fallback-copy" class="btn btn--ghost">${esc(fp.copySummaryBtn)}</button>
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
              <button type="button" id="fb-download-zip" class="btn btn--ghost">${esc(fp.downloadZipBtn)}</button>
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
  sheetLabel: '4 / 4',
  includeLightbox: false,
  extraScripts: '\n  <script src="/assets/feedback.js" defer></script>',
})}`;
}
