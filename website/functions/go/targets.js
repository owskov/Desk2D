// Campaign short links: desk2d.com/go/<slug> -> same-site landing page.
// One slug per channel/video so Cloudflare's cookie-free per-path request counts show
// which channel brings visitors. Destinations are same-origin paths only (no open redirect).
// Add a slug here, then share https://desk2d.com/go/<slug>.
export const CAMPAIGN_TARGETS = Object.freeze({
  // YouTube (English descriptions -> /, Danish descriptions -> /da/)
  'yt': '/',
  'yt-da': '/da/',
  'yt-tour': '/',
  'yt-tour-da': '/da/',
  'yt-measure': '/',
  'yt-measure-da': '/da/',
  'yt-layers': '/',
  'yt-layers-da': '/da/',
  'yt-pdf': '/',
  'yt-pdf-da': '/da/',
  'yt-shorts': '/',
  'yt-shorts-da': '/da/',
  'yt-draw': '/',
  'yt-draw-da': '/da/',
  'yt-offset': '/',
  'yt-offset-da': '/da/',
  'yt-dims': '/',
  'yt-dims-da': '/da/',
  'yt-hatch': '/',
  'yt-hatch-da': '/da/',
  'yt-text': '/',
  'yt-text-da': '/da/',
  'yt-blocks': '/',
  'yt-blocks-da': '/da/',
  'yt-copy': '/',
  'yt-copy-da': '/da/',
  'yt-pdfimport': '/',
  'yt-pdfimport-da': '/da/',
  // Facebook groups (Danish)
  'fb': '/da/',
  'fb-laser': '/da/',
  'fb-tl': '/da/',
  // Other channels
  'linkedin': '/',
  'github': '/',
});
