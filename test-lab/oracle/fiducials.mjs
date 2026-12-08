/**
 * Independent Pixel-Scanned Fiducial Coordinate Calibration Oracle.
 *
 * Breaks circularity with `window.__DESK2D_TEST__.worldToScreen()`:
 *   1. Decodes a raw Scene `<canvas>` PNG using Node's built-in `zlib.inflateSync` (0 external deps!).
 *   2. Finds high-contrast `#ff00ff` magenta cross-markers drawn on the locked, non-plotting `TEST_FIDUCIALS` layer
 *      using pixel-center `(x + 0.5, y + 0.5)` centroids.
 *   3. Converts backing-store pixels to CSS pixels using exact `dpr` (`window.devicePixelRatio`),
 *      matching `CadCanvas.tsx`'s `ctx.setTransform(dpr, 0, 0, dpr, 0, 0)` without integer-floor backing drift.
 *   4. Fits an independent 2D affine transform `H_fiducial` from known world coords -> CSS coords
 *      and cross-checks against the app's `worldToScreen()` within the configured CSS px tolerance (default `<= 0.50` CSS px).
 */
import zlib from 'node:zlib';

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/**
 * Minimal standards-compliant 8-bit RGBA/RGB PNG decoder (built-in `zlib`, 0 deps).
 */
export function decodePngRgba(pngBuf) {
  const buf = Buffer.isBuffer(pngBuf) ? pngBuf : Buffer.from(pngBuf);
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (buf.length < 24 || !buf.subarray(0, 8).equals(sig)) {
    throw new Error('Invalid PNG signature');
  }
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idatChunks = [];
  let offset = 8;

  while (offset + 8 <= buf.length) {
    const len = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    const data = buf.subarray(offset + 8, offset + 8 + len);
    offset += 12 + len;
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === 'IDAT') {
      idatChunks.push(data);
    } else if (type === 'IEND') {
      break;
    }
  }
  if (bitDepth !== 8 || (colorType !== 6 && colorType !== 2)) {
    throw new Error(`Unsupported PNG format (bitDepth=${bitDepth}, colorType=${colorType})`);
  }
  const bpp = colorType === 6 ? 4 : 3;
  const raw = zlib.inflateSync(Buffer.concat(idatChunks));
  const stride = width * bpp;
  const rgba = new Uint8Array(width * height * 4);
  const prevRow = new Uint8Array(stride);
  const curRow = new Uint8Array(stride);

  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    const filter = raw[rowStart];
    for (let x = 0; x < stride; x++) {
      const fByte = raw[rowStart + 1 + x];
      const a = x >= bpp ? curRow[x - bpp] : 0;
      const b = prevRow[x];
      const c = x >= bpp ? prevRow[x - bpp] : 0;
      let val = fByte;
      if (filter === 1) val = (fByte + a) & 0xff;
      else if (filter === 2) val = (fByte + b) & 0xff;
      else if (filter === 3) val = (fByte + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) val = (fByte + paethPredictor(a, b, c)) & 0xff;
      curRow[x] = val;
    }
    for (let px = 0; px < width; px++) {
      const si = px * bpp;
      const di = (y * width + px) * 4;
      rgba[di] = curRow[si];
      rgba[di + 1] = curRow[si + 1];
      rgba[di + 2] = curRow[si + 2];
      rgba[di + 3] = bpp === 4 ? curRow[si + 3] : 255;
    }
    prevRow.set(curRow);
  }
  return { width, height, rgba };
}

/**
 * Locate distinct magenta (`#ff00ff`) fiducial cross centroids within an optional pane rect (device px).
 */
export function findFiducialCentroidsInPng(pngBuf, {
  paneClipDev = null, // { x, y, w, h } in device pixels
  clusterRadiusPx = 30,
} = {}) {
  const { width, height, rgba } = decodePngRgba(pngBuf);
  const x0 = paneClipDev ? Math.max(0, Math.floor(paneClipDev.x)) : 0;
  const y0 = paneClipDev ? Math.max(0, Math.floor(paneClipDev.y)) : 0;
  const x1 = paneClipDev ? Math.min(width, Math.ceil(paneClipDev.x + paneClipDev.w)) : width;
  const y1 = paneClipDev ? Math.min(height, Math.ceil(paneClipDev.y + paneClipDev.h)) : height;

  const hits = [];
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * width + x) * 4;
      const r = rgba[i];
      const g = rgba[i + 1];
      const b = rgba[i + 2];
      const a = rgba[i + 3];
      // Pure magenta fiducial pixels (#ff00ff at 100% alpha OR 52% locked-layer alpha over dark canvas),
      // including low-coverage anti-aliased fringe pixels so 1px strokes straddling integer pixel rows at
      // DPR=1 do not suffer one-sided truncation bias (>0.5px centroid shift). Core peak check below guards
      // against faint noise clusters.
      const isCore = a > 120 && r >= 95 && b >= 95 && g <= 65 && r - g >= 55 && b - g >= 55 && Math.abs(r - b) <= 45;
      const isFringe = a > 120 && g <= 65 && r - g >= 16 && b - g >= 16 && Math.abs(r - b) <= 45;
      if (isCore || isFringe) {
        hits.push({ x: x + 0.5, y: y + 0.5, weight: (r + b - 2 * g) / 510, core: isCore });
      }
    }
  }

  // Greedy connected clustering into fiducial cross centroids
  const clusters = [];
  for (const pt of hits) {
    let assigned = null;
    for (const c of clusters) {
      if (Math.hypot(pt.x - c.cx, pt.y - c.cy) <= clusterRadiusPx) {
        assigned = c;
        break;
      }
    }
    if (assigned) {
      assigned.sumX += pt.x * pt.weight;
      assigned.sumY += pt.y * pt.weight;
      assigned.sumW += pt.weight;
      assigned.count += 1;
      if (pt.core) assigned.coreCount += 1;
      assigned.cx = assigned.sumX / assigned.sumW;
      assigned.cy = assigned.sumY / assigned.sumW;
    } else {
      clusters.push({
        sumX: pt.x * pt.weight,
        sumY: pt.y * pt.weight,
        sumW: pt.weight,
        count: 1,
        coreCount: pt.core ? 1 : 0,
        cx: pt.x,
        cy: pt.y,
      });
    }
  }

  return {
    width,
    height,
    centroidsDev: clusters
      .filter((c) => c.coreCount >= 6)
      .map((c) => ({ x: c.cx, y: c.cy, pixels: c.count })),
  };
}

/**
 * Fit an independent 2D similarity/affine transform `world -> CSS px` from >= 3 matched pairs:
 *   sx = a * wx + b * wy + tx
 *   sy = c * wx + d * wy + ty
 */
export function fitAffineWorldToCss(pairs) {
  if (pairs.length < 3) {
    throw new Error(`Need at least 3 fiducial pairs to fit affine transform (got ${pairs.length})`);
  }
  // Solve 3x3 normal equations M * [a, b, tx]^T = rhsX and M * [c, d, ty]^T = rhsY
  let sXX = 0, sXY = 0, sX = 0, sYY = 0, sY = 0, n = pairs.length;
  let rX1 = 0, rX2 = 0, rX3 = 0;
  let rY1 = 0, rY2 = 0, rY3 = 0;
  for (const { world: w, css: s } of pairs) {
    sXX += w.x * w.x;
    sXY += w.x * w.y;
    sX += w.x;
    sYY += w.y * w.y;
    sY += w.y;
    rX1 += w.x * s.x; rX2 += w.y * s.x; rX3 += s.x;
    rY1 += w.x * s.y; rY2 += w.y * s.y; rY3 += s.y;
  }

  const solve3 = (A, b) => {
    const M = A.map((row, i) => [...row, b[i]]);
    for (let col = 0; col < 3; col++) {
      let piv = col;
      for (let r = col + 1; r < 3; r++) {
        if (Math.abs(M[r][col]) > Math.abs(M[piv][col])) piv = r;
      }
      [M[col], M[piv]] = [M[piv], M[col]];
      const div = M[col][col];
      if (Math.abs(div) < 1e-12) throw new Error('Singular fiducial matrix (collinear fiducials)');
      for (let j = col; j < 4; j++) M[col][j] /= div;
      for (let r = 0; r < 3; r++) {
        if (r === col) continue;
        const f = M[r][col];
        for (let j = col; j < 4; j++) M[r][j] -= f * M[col][j];
      }
    }
    return [M[0][3], M[1][3], M[2][3]];
  };

  const A = [
    [sXX, sXY, sX],
    [sXY, sYY, sY],
    [sX, sY, n],
  ];
  const [a, b, tx] = solve3(A, [rX1, rX2, rX3]);
  const [c, d, ty] = solve3(A, [rY1, rY2, rY3]);

  return {
    worldToCss(wx, wy) {
      return { x: a * wx + b * wy + tx, y: c * wx + d * wy + ty };
    },
    matrix: { a, b, tx, c, d, ty },
  };
}

/**
 * Calibrate a live Desk2D Scene `<canvas>` against known world fiducials and cross-check
 * against `window.__DESK2D_TEST__.worldToScreen()` (using `canvas.width / clientWidth`!).
 */
export async function calibrateCanvasFiducials(page, knownFiducialsWorld, { paneIdx = 0, maxErrorCssPx = 0.5 } = {}) {
  // Wait for any ResizeObserver layout transition (e.g. CommandBar option chips closing after ZOOM E)
  // to finish syncing the Scene canvas backing store before reading PNG pixels.
  await page.waitForFunction(
    () => {
      const canvas = document.querySelector('[data-testid="cad-scene-canvas"]');
      if (!canvas) return false;
      const rect = canvas.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      return (
        rect.width > 0 &&
        rect.height > 0 &&
        Math.abs(canvas.width - Math.floor(Math.floor(rect.width) * dpr)) <= 2 &&
        Math.abs(canvas.height - Math.floor(Math.floor(rect.height) * dpr)) <= 2
      );
    },
    null,
    { timeout: 5000 },
  );

  const { dataUrl, canvasWidth, canvasHeight, clientWidth, clientHeight, dpr, paneRect, appMapped } = await page.evaluate(
    ({ fiducials, pIdx }) => {
      const canvas = document.querySelector('[data-testid="cad-scene-canvas"]');
      if (!canvas) throw new Error('cad-scene-canvas not found');
      const rect = canvas.getBoundingClientRect();
      const panes = window.__DESK2D_TEST__?.getPaneRects?.() ?? [{ index: 0, x: 0, y: 0, w: rect.width, h: rect.height }];
      const pRect = panes.find((p) => p.index === pIdx) ?? panes[0];
      const mapped = fiducials.map((f) => ({
        world: f,
        appCss: window.__DESK2D_TEST__?.worldToScreen?.(f.x, f.y, pIdx) ?? null,
      }));
      return {
        dataUrl: canvas.toDataURL('image/png'),
        canvasWidth: canvas.width,
        canvasHeight: canvas.height,
        clientWidth: rect.width,
        clientHeight: rect.height,
        dpr: window.devicePixelRatio || 1,
        paneRect: pRect,
        appMapped: mapped,
      };
    },
    { fiducials: knownFiducialsWorld, pIdx: paneIdx },
  );

  const scaleX = canvasWidth / clientWidth;
  const scaleY = canvasHeight / clientHeight;
  const pngBuf = Buffer.from(dataUrl.replace(/^data:image\/png;base64,/, ''), 'base64');

  const { centroidsDev } = findFiducialCentroidsInPng(pngBuf, {
    paneClipDev: {
      x: paneRect.x * dpr,
      y: paneRect.y * dpr,
      w: paneRect.w * dpr,
      h: paneRect.h * dpr,
    },
    clusterRadiusPx: Math.max(18, Math.round(24 * dpr)),
  });

  // `toDataURL()` returns backing-store pixels painted under `ctx.setTransform(dpr, 0, 0, dpr, 0, 0)`
  const centroidsCss = centroidsDev.map((c) => ({ x: c.x / dpr, y: c.y / dpr, pixels: c.pixels }));

  // Match each expected fiducial against the nearest unmatched magenta centroid within 40 CSS px.
  const matched = [];
  const used = new Set();
  for (const item of appMapped) {
    let bestIdx = -1;
    let bestDist = Infinity;
    for (let i = 0; i < centroidsCss.length; i++) {
      if (used.has(i)) continue;
      // Match strictly by nearest detected magenta cluster within 40 CSS px search window so large bugs surface!
      const d = item.appCss ? Math.hypot(centroidsCss[i].x - item.appCss.x, centroidsCss[i].y - item.appCss.y) : Infinity;
      if (d <= 40 && d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    if (bestIdx >= 0) {
      used.add(bestIdx);
      matched.push({
        world: item.world,
        css: centroidsCss[bestIdx],
        appCss: item.appCss,
        errorCssPx: bestDist,
      });
    }
  }

  if (matched.length < knownFiducialsWorld.length) {
    return {
      ok: false,
      reason: `Detected ${centroidsCss.length} magenta fiducial clusters, matched ${matched.length}/${knownFiducialsWorld.length}`,
      scaleX,
      scaleY,
      matched,
    };
  }

  const transform = fitAffineWorldToCss(matched);
  const maxErr = Math.max(...matched.map((m) => m.errorCssPx));
  return {
    ok: maxErr <= maxErrorCssPx,
    maxErrorCssPx: maxErr,
    scaleX,
    scaleY,
    paneRect,
    matched,
    transform,
  };
}
