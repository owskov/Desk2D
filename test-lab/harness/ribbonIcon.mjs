/**
 * Reads the icon of a visible Ribbon button as the user sees it: its rendered size, its SVG markup and the number
 * of pixels in a given colour when the same SVG is drawn at that size and device pixel ratio.
 * Used by Suite 08 groups that check a tool has its own recognisable icon (not one borrowed from another tool).
 */
export async function inspectRibbonIcon(page, cmd, { colour = '#ea580c', tolerance = 60 } = {}) {
  const btn = page.locator(`.cad-ribbon-strip .cad-tool-btn[data-ribbon-cmd="${cmd}"]`).first();
  await btn.waitFor({ state: 'visible', timeout: 5000 });
  return btn.evaluate(async (b, { colour, tolerance }) => {
    const svg = b.querySelector('svg');
    if (!svg) return { missing: true };
    const box = svg.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const clone = svg.cloneNode(true);
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    clone.setAttribute('color', getComputedStyle(b).color);
    const url = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(clone));
    const img = new Image();
    await new Promise((resolve, reject) => { img.onload = resolve; img.onerror = reject; img.src = url; });
    const w = Math.round(box.width * dpr), h = Math.round(box.height * dpr);
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const g = canvas.getContext('2d');
    g.drawImage(img, 0, 0, w, h);
    const { data } = g.getImageData(0, 0, w, h);
    const want = [1, 3, 5].map((i) => parseInt(colour.slice(i, i + 2), 16));
    let hits = 0, ink = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] < 128) continue;
      ink++;
      if (Math.abs(data[i] - want[0]) + Math.abs(data[i + 1] - want[1]) + Math.abs(data[i + 2] - want[2]) <= tolerance) hits++;
    }
    return { w: box.width, h: box.height, dpr, html: svg.innerHTML, colourPixels: hits, inkPixels: ink };
  }, { colour, tolerance });
}

/** Signatures of icons a laser tool must not borrow: Text (T glyph), Trim (cutting cross) and the unknown-icon square. */
export const BORROWED_ICON_SIGNATURES = {
  TEXT: 'points="5,7 5,5 19,5 19,7"',
  TRIM: 'x1="12" y1="3" x2="12" y2="21"',
  fallback: '<rect x="5" y="5" width="14" height="14" rx="2"',
};
