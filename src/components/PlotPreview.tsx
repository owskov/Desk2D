import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { computePaperSheetTransform } from '@core/paperSheet';
import { PreviewControls } from './StudioWindow';

type View = { x: number; y: number; zoom: number };
const fit: View = { x: 0, y: 0, zoom: 1 };

type Paper = Parameters<typeof computePaperSheetTransform>[2];
type Poster = { width: number; height: number };

function paperFrame(w: number, h: number, paper: Paper, poster?: Poster) {
  if (!poster) return computePaperSheetTransform(w, h, paper);
  // Same 22 px inset as the combined tiled poster in renderPlotPreview.
  const pxPerMm = Math.min((w - 44) / poster.width, (h - 44) / poster.height);
  return { pxPerMm, sx: (w - poster.width * pxPerMm) / 2, sy: (h - poster.height * pxPerMm) / 2 };
}

type Frame = { sx: number; sy: number; pxPerMm: number };

// Share pointer capture, wheel anchoring and resize behaviour across canvas and SVG previews.
function usePreviewNavigation(
  bounds: ((w: number, h: number) => Frame) | null,
  render: (w: number, h: number, view: View) => void,
  transient?: (next: View, painted: View) => void,
) {
  const frameRef = useRef<HTMLDivElement>(null);
  const reset = useRef<() => void>(() => {});
  const view = useRef(fit);
  const focus = useRef({ x: 0.5, y: 0.5 });
  const previous = useRef<{ w: number; h: number } | null>(null);
  useLayoutEffect(() => {
    if (!bounds) return;
    const frameBounds = bounds;
    const frame = frameRef.current!;
    let painted = fit;
    let timer: number | undefined;
    let drag: { x: number; y: number; id: number } | undefined;

    function paint() {
      window.clearTimeout(timer);
      const w = frame.clientWidth, h = frame.clientHeight;
      if (!w || !h) return;
      // Zoom is relative to the fitted page. Preserve the paper point under the last
      // pointer, even when the side margins or the aspect ratio change in full screen.
      const old = previous.current;
      if (old && view.current.zoom > 1 && (old.w !== w || old.h !== h)) {
        const a = frameBounds(old.w, old.h);
        const b = frameBounds(w, h);
        const { x, y, zoom } = view.current;
        const p = focus.current;
        const mmX = ((p.x - x) * old.w / zoom - a.sx) / a.pxPerMm;
        const mmY = ((p.y - y) * old.h / zoom - a.sy) / a.pxPerMm;
        view.current = {
          zoom,
          x: p.x - (b.sx + mmX * b.pxPerMm) * zoom / w,
          y: p.y - (b.sy + mmY * b.pxPerMm) * zoom / h,
        };
      }
      previous.current = { w, h };
      painted = view.current;
      render(w, h, painted);
    }

    // Move the existing pixels during a gesture. Draw vectors at device resolution once it settles.
    function move(zoom: number, x: number, y: number) {
      const bound = (v: number) => Math.min(0, Math.max(1 - zoom, v));
      const next = view.current = { zoom, x: bound(x), y: bound(y) };
      if (!transient) return paint();
      transient(next, painted);
      window.clearTimeout(timer);
      timer = window.setTimeout(paint, 100);
    }
    function wheel(e: WheelEvent) {
      e.preventDefault();
      e.stopPropagation();
      if (!e.deltaY) return;
      const rect = frame.getBoundingClientRect();
      const v = view.current;
      const zoom = Math.max(1, Math.min(32, v.zoom * (e.deltaY < 0 ? 1.25 : 0.8)));
      const anchor = (p: number, offset: number) => p - (p - offset) * zoom / v.zoom;
      const p = focus.current = { x: (e.clientX - rect.left) / rect.width, y: (e.clientY - rect.top) / rect.height };
      move(zoom, anchor(p.x, v.x), anchor(p.y, v.y));
    }
    function start(e: PointerEvent) {
      if (e.button !== 0 || !e.isPrimary) return;
      frame.setPointerCapture(e.pointerId);
      drag = { x: e.clientX, y: e.clientY, id: e.pointerId };
    }
    function pan(e: PointerEvent) {
      if (drag?.id !== e.pointerId) return;
      const v = view.current;
      const rect = frame.getBoundingClientRect();
      focus.current = { x: (e.clientX - rect.left) / rect.width, y: (e.clientY - rect.top) / rect.height };
      move(v.zoom, v.x + (e.clientX - drag.x) / frame.clientWidth, v.y + (e.clientY - drag.y) / frame.clientHeight);
      drag.x = e.clientX;
      drag.y = e.clientY;
    }
    const stop = () => { drag = undefined; };
    reset.current = () => { view.current = fit; paint(); };
    const observer = new ResizeObserver(paint);
    observer.observe(frame);
    frame.addEventListener('wheel', wheel, { passive: false });
    frame.addEventListener('pointerdown', start);
    frame.addEventListener('pointermove', pan);
    frame.addEventListener('lostpointercapture', stop);
    return () => {
      observer.disconnect();
      window.clearTimeout(timer);
      frame.removeEventListener('wheel', wheel);
      frame.removeEventListener('pointerdown', start);
      frame.removeEventListener('pointermove', pan);
      frame.removeEventListener('lostpointercapture', stop);
    };
  }, [bounds, render, transient]);
  return { frameRef, reset: () => reset.current() };
}

export function PlotPreview({ draw, paper, poster, label }: {
  draw: (ctx: CanvasRenderingContext2D, width: number, height: number) => void;
  paper: Paper;
  label?: string;
  poster?: Poster;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const { frameRef, reset } = usePreviewNavigation(
    (w, h) => paperFrame(w, h, paper, poster),
    (w, h, { x, y, zoom }) => {
      const canvas = ref.current!;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      canvas.style.transform = '';
      ctx.setTransform(dpr * zoom, 0, 0, dpr * zoom, x * w * dpr, y * h * dpr);
      draw(ctx, w, h);
    },
    (next, painted) => {
      const canvas = ref.current!;
      const { zoom } = next;
      const scale = zoom / painted.zoom;
      canvas.style.transform = 'translate(' + ((next.x - painted.x * scale) * 100) + '%, ' +
        ((next.y - painted.y * scale) * 100) + '%) scale(' + scale + ')';
    },
  );

  return <>
    <div className="plot-preview-actions">
      <PreviewControls fit={reset} />
    </div>
    <div ref={frameRef} className="plot-preview-frame">
      <canvas ref={ref} aria-label={label} className="plot-preview-canvas" data-testid="plot-live-preview" />
    </div>
  </>;
}

export function PlatePreview({ width, height, label, children }: {
  width: number; height: number; label: string; children: ReactNode;
}) {
  const svg = useRef<SVGSVGElement>(null);
  const pad = Math.max(width, height) * 0.04;
  const bounds = (w: number, h: number) => {
    const pxPerMm = Math.min(w / (width + 2 * pad), h / (height + 2 * pad));
    return { pxPerMm, sx: (w - width * pxPerMm) / 2, sy: (h - height * pxPerMm) / 2 };
  };
  const { frameRef, reset } = usePreviewNavigation(width > 0 ? bounds : null, (w, h, { x, y, zoom }) => {
    if (!svg.current) return;
    const { sx, sy, pxPerMm } = bounds(w, h);
    const vw = w / pxPerMm / zoom, vh = h / pxPerMm / zoom;
    svg.current.setAttribute('viewBox', [-sx / pxPerMm - x * vw, -sy / pxPerMm - y * vh, vw, vh].join(' '));
  });
  return <>
    {width > 0 && <div className="plot-preview-actions"><PreviewControls fit={reset} /></div>}
    <div ref={frameRef} className="fbox-preview" role="img" aria-label={label}>
      {width > 0 ? <svg ref={svg}>{children}</svg> : children}
    </div>
  </>;
}
