// Short introduction pages in languages without a full site (/tr/, /zh/, …), all from this one template.
// The texts live in content/intro/<path>.json; the list of pages in content/intro/languages.json (see intro-languages.mjs).
// Text values are trusted, reviewed HTML fragments from the repository. {repo} is replaced by the source code link.
import { APP_ICON, BRAND_SVG, DL_ICON, esc, renderCookieUi, renderHead } from './render-pages.mjs';
import { INTRO_LANGUAGES } from './intro-languages.mjs';

const fill = (html, vars) => html.replace(/\{(\w+)\}/g, (all, key) => (Object.prototype.hasOwnProperty.call(vars, key) ? vars[key] : all));

function renderLangBar(current) {
  const chips = INTRO_LANGUAGES.map((l) => (l.path === current.path
    ? `<span class="${esc(l.chipClass)}" aria-current="page" lang="${esc(l.htmlLang)}">${esc(l.code)}</span>`
    : `<a class="${esc(l.chipClass)}" href="/${esc(l.path)}/" lang="${esc(l.htmlLang)}" hreflang="${esc(l.hreflang)}" aria-label="${esc(l.nativeName)}" data-track-event="lang_switch" data-track-label="${esc(l.track)}">${esc(l.code)}</a>`));
  return [
    '<a class="topbar__lang mono" href="/" lang="en" hreflang="en" aria-label="English" data-track-event="lang_switch" data-track-label="en">EN</a>',
    '<a class="topbar__lang mono" href="/da/" lang="da" hreflang="da" aria-label="Dansk" data-track-event="lang_switch" data-track-label="da">DA</a>',
    ...chips,
  ].join('\n      ');
}

// Footer list of every language the site has, with the current one marked (as on the EN/DA pages).
function renderFooterLangs(current) {
  const items = [
    { path: '', htmlLang: 'en', hreflang: 'en', nativeName: 'English', track: 'en' },
    { path: 'da', htmlLang: 'da', hreflang: 'da', nativeName: 'Dansk', track: 'da' },
    ...INTRO_LANGUAGES,
  ].map((l) => (l.path === current.path
    ? `<li><span class="tr-langs__current" aria-current="page" lang="${esc(l.htmlLang)}">${esc(l.nativeName)}</span></li>`
    : `<li><a href="/${l.path ? `${esc(l.path)}/` : ''}" lang="${esc(l.htmlLang)}" hreflang="${esc(l.hreflang)}" data-track-event="lang_switch" data-track-label="${esc(l.track)}">${esc(l.nativeName)}</a></li>`));
  return `<div class="tr-langs" id="languages" role="navigation" aria-labelledby="languages-heading">
      <h2 class="tr-langs__heading" id="languages-heading">${esc(current.footer.languages)}</h2>
      <ul>${items.join('')}</ul>
    </div>`;
}

function renderLessons(s, catalog) {
  const links = s.lessons.videos.map(([id, title, summary]) => {
    const v = catalog.find(item => item.id === id && item.status === 'live' && item.youtubeId);
    if (!v) return '';
    return `<div><a href="https://www.youtube.com/watch?v=${encodeURIComponent(v.youtubeId)}" target="_blank" rel="noopener" data-track-event="youtube_click" data-track-label="${esc(id)}">
      <img src="${esc(v.posterSm || v.poster)}" width="640" height="360" loading="lazy" alt="">
      <span class="mono">YouTube ↗ · ${esc(v.duration)}</span>
      ${esc(title)}
    </a><p>${esc(summary)}</p></div>`;
  }).join('');
  return links ? `<section class="tr-section" id="${esc(s.ids.videos)}">
    <h2>${s.lessons.heading}</h2>
    <p>${s.lessons.intro}</p>
    <div class="tr-grid tr-lessons">${links}</div>${s.lessons.after ? `\n    <p>${s.lessons.after}</p>` : ''}
  </section>` : '';
}

const renderParagraphs = (list) => list.map((p) => `<p>${p}</p>`).join('\n          ');

export function renderIntroPage(s, { config, youtubeData }) {
  const demo = config.demo?.url;
  const setup = config.downloads?.primary;
  const store = config.downloads?.microsoftStore;
  const repo = esc(config.links?.repository || "https://github.com/owskov/Desk2D");
  const lessons = renderLessons(s, youtubeData.videos);
  const h = s.hero;
  const g = s.guide;
  const f = s.footer;
  const head = renderHead({
    t: { locale: s.ogLocale, otherLocale: 'en_US', ogImage: '/media/og-card.png', ogImageAlt: s.ogImageAlt },
    lang: s.htmlLang, slug: '', canonicalPath: `/${s.path}/`, title: s.title, description: s.description, config, jsonLdTag: '',
  });
  const steps = g.steps.map((step, i) => `<li><span class="tr-label mono">${String(i + 1).padStart(2, '0')}</span><h3>${step.heading}</h3>
          ${renderParagraphs(step.paragraphs)}</li>`).join('\n        ');
  const checks = g.checks.map((c) => `<div><h3>${c.heading}</h3>
          ${renderParagraphs(c.paragraphs)}</div>`).join('\n        ');
  const faq = s.faq.map((q) => `<details><summary>${q.question}</summary>${fill(q.answer, { repo })}</details>`).join('\n      ');
  return `${head}
<body class="${esc(s.bodyClass)}" id="top">
  <a class="skip-link" href="#main">${s.skip}</a>
  <header class="container tr-bar">
    <a class="brand-lockup" href="/${esc(s.path)}/">${BRAND_SVG}<span class="brand-lockup__name">Desk2D</span></a>
    <nav aria-label="${esc(s.sectionsNav)}">
      <a href="#${esc(s.ids.start)}">${s.nav.start}</a>
      ${lessons ? `<a href="#${esc(s.ids.videos)}">${s.nav.videos}</a>` : ''}
      <a href="#${esc(s.ids.faq)}">${s.nav.faq}</a>
    </nav>
    <nav aria-label="${esc(s.langNav)}">
      ${renderLangBar(s)}
    </nav>
  </header>
  <main class="container" id="main">
    <section class="tr-hero">
      <div>
        <p class="tr-label mono">${h.label}</p>
        <h1>${h.heading}</h1>
        <p class="tr-intro">${h.intro}</p>
        <p class="tr-note">${h.note}</p>
        ${demo ? `<p class="tr-device">${h.device}</p>` : ''}
        <div class="tr-actions">
          ${demo ? `<a class="btn btn--primary btn--lg" href="${esc(demo)}" target="_blank" rel="noopener" data-track-event="cta_launch_app" data-track-label="${esc(s.track)}-browser">${APP_ICON} ${h.openBrowser}<span class="sr-only">${h.openBrowserNewTab}</span></a>` : ''}
          ${setup?.url ? `<a class="btn btn--quiet btn--lg" href="${esc(setup.redirectPath || setup.url)}" data-track-event="cta_download" data-track-label="${esc(s.track)}-windows">${DL_ICON} ${h.download}</a>` : ''}
        </div>
        ${setup?.url ? `<p class="tr-meta">${esc(config.release.platform)} · ${esc(setup.size)} · v${esc(config.release.version)}<br>
          ${h.directDownload}${store?.enabled && store.url ? h.store : ''}
          <a href="/#download" hreflang="en">${h.otherDownloads}</a></p>` : ''}
      </div>
      <figure>
        <img src="/media/arch-plan-960.webp" srcset="/media/arch-plan-960.webp 960w, /media/arch-plan-1600.webp 1600w" width="960" height="540" sizes="(max-width: 900px) 100vw, 55vw" fetchpriority="high" alt="${esc(h.imageAlt)}">
        <figcaption class="mono">${h.caption}</figcaption>
      </figure>
    </section>
    <section id="${esc(s.ids.start)}" class="tr-section">
      <h2>${g.heading}</h2>
      <p>${g.intro}</p>
      <ol class="tr-grid">
        ${steps}
      </ol>
      <div class="tr-grid tr-checks">
        ${checks}
      </div>
      ${demo ? `<a class="btn btn--primary tr-start" href="${esc(demo)}" target="_blank" rel="noopener" data-track-event="cta_launch_app" data-track-label="${esc(s.track)}-browser">${g.start} <span class="sr-only">${g.startNewTab}</span></a>` : ''}
    </section>
    ${lessons}
    <section id="${esc(s.ids.faq)}" class="tr-section">
      <h2>${s.faqHeading}</h2>
      ${faq}
    </section>
  </main>
  <footer class="container tr-bar"><a href="#top">${f.top}</a>
    <a href="/feedback/" hreflang="en">${f.feedback}</a>
    <a href="${repo}" hreflang="en">${f.source}</a>
    <div class="tr-preferences">
      <span role="status" data-cookie-status data-msg-pending="${esc(f.pending)}" data-msg-accepted="${esc(f.accepted)}" data-msg-declined="${esc(f.declined)}"></span>
      <button class="btn btn--quiet" type="button" data-cookie-settings-open>${f.settings}</button>
    </div>
    ${renderFooterLangs(s)}
  </footer>
  ${renderCookieUi({ cookieBanner: s.cookieBanner }, config, '/cookies/')}
  <script src="/assets/main.js" defer></script>
  <script src="/assets/analytics.js" defer></script>
</body>
</html>`;
}

export { INTRO_LANGUAGES };
