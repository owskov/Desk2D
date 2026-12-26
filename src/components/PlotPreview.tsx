import { useLayoutEffect, useRef } from 'react';
import { PreviewControls } from './StudioWindow';

type View = { x: number; y: number; zoom: number };
const fit: View = { x: 0, y: 0, zoom: 1 };

export function PlotPreview({ draw }: { draw: (ctx: CanvasRenderingContext2D, width: number, height: number) => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const reset = useRef<() => void>(() => {});
  const view = useRef(fit);
  useLayoutEffect(() => {
    const canvas = ref.current!;
    const frame = canvas.parentElement!;
    let painted = fit;
    let timer: number | undefined;
    let drag: { x: number; y: number; id: number } | undefined;

    function paint() {
      window.clearTimeout(timer);
      const w = frame.clientWidth, h = frame.clientHeight;
      if (!w || !h) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      canvas.style.transform = '';
      painted = view.current;
      const { zoom, x, y } = painted;
      ctx.setTransform(dpr * zoom, 0, 0, dpr * zoom, x * w * dpr, y * h * dpr);
      draw(ctx, w, h);
    }

    // Move the existing pixels during a gesture. Draw vectors at device resolution once it settles.
    function move(zoom: number, x: number, y: number) {
      const bound = (v: number) => Math.min(0, Math.max(1 - zoom, v));
      const next = view.current = { zoom, x: bound(x), y: bound(y) };
      const scale = zoom / painted.zoom;
      canvas.style.transform = 'translate(' + ((next.x - painted.x * scale) * 100) + '%, ' +
        ((next.y - painted.y * scale) * 100) + '%) scale(' + scale + ')';
      window.clearTimeout(timer);
      timer = window.setTimeout(paint, 100);
    }
    function wheel(e: WheelEvent) {
      if (!e.deltaY) return;
      e.preventDefault();
      const rect = frame.getBoundingClientRect();
      const v = view.current;
      const zoom = Math.max(1, Math.min(32, v.zoom * (e.deltaY < 0 ? 1.25 : 0.8)));
      const anchor = (p: number, offset: number) => p - (p - offset) * zoom / v.zoom;
      move(zoom, anchor((e.clientX - rect.left) / rect.width, v.x), anchor((e.clientY - rect.top) / rect.height, v.y));
    }
    function start(e: PointerEvent) {
      if (e.button !== 0 || !e.isPrimary) return;
      frame.setPointerCapture(e.pointerId);
      drag = { x: e.clientX, y: e.clientY, id: e.pointerId };
    }
    function pan(e: PointerEvent) {
      if (drag?.id !== e.pointerId) return;
      const v = view.current;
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
  }, [draw]);

  return <>
    <div className="plot-preview-actions">
      <PreviewControls fit={() => reset.current()} />
    </div>
    <div className="plot-preview-frame">
      <canvas ref={ref} className="plot-preview-canvas" data-testid="plot-live-preview" />
    </div>
  </>;
}
