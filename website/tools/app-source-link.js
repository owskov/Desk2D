// desk2d.com: GPL directions to the corresponding source inside the published online app.
// Copied by build.mjs to <demo.url>desk2d-source-link.js and loaded with `defer` by the app's index.html.
// It adds one link at the end of the app's document-tab strip, so it takes its own space in that
// flex row (next to the "+" button) instead of floating over tabs or controls. The app itself is unchanged.
(() => {
  'use strict';
  const LINK_ID = 'd2d-source-link';
  const link = document.createElement('a');
  link.id = LINK_ID;
  link.href = 'source/';
  link.rel = 'license';
  link.textContent = 'Source code · GPL-3.0';
  link.title = 'Complete corresponding source of this app (GNU GPL v3.0 or later)';
  link.setAttribute('style', [
    'flex:none', 'align-self:center', 'margin:0 6px 0 8px', 'white-space:nowrap',
    'font:500 11px/1.2 system-ui,sans-serif', 'color:#b9c7d6', 'text-decoration:none',
    'background:rgba(10,14,20,0.85)', 'border:1px solid rgba(148,180,214,0.3)', 'border-radius:999px', 'padding:3px 9px',
  ].join(';'));

  const place = () => {
    const strip = document.querySelector('.cad-doc-tabs');
    if (strip && link.parentElement !== strip) strip.appendChild(link);
    return strip;
  };
  // Wait for the app to render its tab strip, then keep the link there if React re-renders the strip.
  const ready = new MutationObserver(() => {
    const strip = place();
    if (!strip) return;
    ready.disconnect();
    new MutationObserver(place).observe(strip, { childList: true });
  });
  if (!place()) ready.observe(document.body, { childList: true, subtree: true });
  else new MutationObserver(place).observe(document.querySelector('.cad-doc-tabs'), { childList: true });
  // The strip element itself can be replaced (e.g. on remount): re-check now and then.
  setInterval(place, 3000);
})();
