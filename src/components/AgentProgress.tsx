import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { isBBoxValid } from '@geom/index';
import { entityBBox, isEntityVisible, type CadDocument, type CadEntity } from '@core/index';
import { renderCadScene, worldToScreen } from '@renderer/index';
import { formatClock, stage, type ActivityState } from '../libs/agent/agentProgress';
import { useUiI18n } from './UiLanguageContext';

export interface Reveal {
  tabId: string;
  revision: number;
  doc: CadDocument;
  added: CadEntity[];
  duration: number;
}
type Translate = (da: string, en: string) => string;

function label(phase: string, t: Translate) {
  switch (phase) {
    case 'connecting': return t('Forbinder…', 'Connecting…');
    case 'pairing': return t('Venter på agent', 'Waiting for agent');
    case 'paired': return t('Tegning delt', 'Drawing shared');
    case 'permit': return t('Kræver din tilladelse', 'Permission needed');
    case 'retry': return t('Handling afvist', 'Action failed');
    case 'cad_batch': return t('Behandler filer', 'Processing files');
    case 'cad_add_entities': return t('Tegner…', 'Drawing…');
    case 'cad_auto_dimension': return t('Målsætter…', 'Dimensioning…');
    case 'cad_create_working_drawing': return t('Opretter arbejdstegning…', 'Creating working drawing…');
    case 'cad_check_drawing': return t('Kontrollerer tegning…', 'Checking drawing…');
    case 'cad_render_preview': return t('Henter billede…', 'Rendering preview…');
    case 'inspecting': return t('Billede sendt til kontrol', 'Preview sent for review');
    case 'cad_inspect_summary': case 'cad_get_ui_context': case 'cad_query_entities':
      return t('Undersøger tegningen…', 'Inspecting drawing…');
    case 'cad_run_script': return t('Udfører kommandoer…', 'Running commands…');
    case 'cad_save_or_export': return t('Gemmer…', 'Saving…');
    case 'web': return t('Søger på nettet…', 'Searching the web…');
    case 'reply': return t('Svarer…', 'Replying…');
    case 'stopping': return t('Stopper…', 'Stopping…');
    case 'stopped': return t('Stoppet', 'Stopped');
    case 'error': return t('Fejl', 'Error');
    case 'check': return t('Tjek resultatet', 'Check result');
    case 'done': return t('Færdig', 'Done');
    default: return t('AI arbejder…', 'AI working…');
  }
}

// Only this temporary presentation layer is partial. Export, selection, undo and the
// agent's PNG always see the fully committed drawing in the underlying CAD scene.
function Playback({ reveal, theme, skip, onFrame }: {
  reveal: Reveal; theme: 'dark' | 'light'; skip(): void; onFrame(count: number, stage: number): void;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const canvas = ref.current!;
    const viewport = canvas.parentElement!;
    const ctx = canvas.getContext('2d');
    const { doc, added, duration } = reveal;
    const w = viewport.clientWidth, h = viewport.clientHeight;
    if (!ctx || !w || !h) { skip(); return; }
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.floor(w * ratio);
    canvas.height = Math.floor(h * ratio);
    const ordered = [...added].sort((a, b) => stage(a) - stage(b));
    const ranks = new Map(ordered.map((e, i) => [e.id, i]));
    const begin = performance.now();
    let raf = 0, last = -Infinity, shown = 0;
    const paint = (now: number) => {
      if (now - begin >= duration || w !== viewport.clientWidth || h !== viewport.clientHeight) { skip(); return; }
      raf = requestAnimationFrame(paint);
      if (now - last < 64) return;
      const count = Math.min(ordered.length, 1 + Math.floor((now - begin) * ordered.length / duration));
      if (count <= shown) return;
      last = now;
      // Preserve draw order, including existing fills. Avoid replaying heavyweight scenes.
      const entities = doc.entities.filter(e => (ranks.get(e.id) ?? -1) < count);
      const current = ordered[count - 1];
      try {
        ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
        renderCadScene(ctx, w, h, { ...doc, entities }, {
          selectedIds: new Set(ordered.slice(shown, count).map(e => e.id)),
          hoveredId: null, hoveredGrip: null, activeGrip: null, previewEntities: [], rubberBands: [],
          selectionBox: null, snap: null, cursorScreen: null, cursorWorld: null, basePoint: null,
          activeCommand: null, theme, showCrosshair: false,
        });
        if (isEntityVisible(current, doc)) {
          const box = entityBBox(current, doc);
          if (isBBoxValid(box)) {
            const point = current.type === 'line' ? current.p2 :
              { x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 };
            const { x, y } = worldToScreen(point, doc.camera, w, h);
            ctx.save();
            ctx.fillStyle = theme === 'dark' ? '#74d7ff' : '#006ca5';
            ctx.beginPath(); ctx.arc(x, y, 4, 0, 2 * Math.PI); ctx.fill();
            ctx.globalAlpha = .23;
            ctx.beginPath(); ctx.arc(x, y, 11, 0, 2 * Math.PI); ctx.fill();
            ctx.restore();
          }
        }
        shown = count;
        onFrame(count, stage(current));
        if (performance.now() - now > 80) skip();
      } catch { skip(); }
    };
    const interrupt = (event: Event) => {
      if (event.target instanceof Element && event.target.closest('.agent-live-pill')) return;
      skip();
    };
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    motion.addEventListener('change', skip);
    viewport.addEventListener('pointerdown', interrupt, true);
    viewport.addEventListener('wheel', interrupt, true);
    window.addEventListener('keydown', interrupt, true);
    paint(begin);
    return () => {
      cancelAnimationFrame(raf);
      motion.removeEventListener('change', skip);
      viewport.removeEventListener('pointerdown', interrupt, true);
      viewport.removeEventListener('wheel', interrupt, true);
      window.removeEventListener('keydown', interrupt, true);
    };
  }, [reveal, theme, skip, onFrame]);
  return <canvas ref={ref} className="agent-reveal" data-testid="local-playback" aria-hidden="true"/>;
}

interface Props {
  state: ActivityState;
  reveal?: Reveal;
  viewport?: HTMLElement | null;
  theme: 'dark' | 'light';
  hidden: boolean;
  silent: boolean;
  t: Translate;
  open(): void;
  skip(): void;
  stop?(): void;
  permission?: string;
  permit?(allow: boolean): void;
}
export function AgentProgress({ state, reveal, viewport, theme, hidden, silent, t, open, skip, stop, permission, permit }: Props) {
  const { tr } = useUiI18n();
  const [now, tick] = useState(() => performance.now());
  const [frame, setFrame] = useState({ shown: 0, stage: 0 });
  const onFrame = React.useCallback((shown: number, stage: number) => setFrame({ shown, stage }), []);
  const running = state.end === undefined;
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => tick(performance.now()), 500);
    return () => clearInterval(timer);
  }, [running]);
  const elapsed = Math.max(0, (state.end ?? now) - state.start);
  const idle = Math.floor((now - state.last) / 1000);
  const waiting = ['permit', 'pairing', 'paired'].includes(state.phase);
  const stale = running && idle >= 30 && !waiting && !reveal;
  const attention = ['permit', 'error', 'retry', 'check'].includes(state.phase) || stale;
  const batch = state.batch;
  const batchActive = running && state.phase === 'cad_batch' && batch;
  const estimate = batchActive && batch.done >= 3 && batch.done < batch.total
    ? Math.round((state.last - batch.start) / batch.done * (batch.total - batch.done) / 1000) : 0;
  const clock = running ? formatClock(elapsed) : (elapsed / 1000).toFixed(1) + ' s';
  const stageName = [t('Konturer', 'Outlines'), t('Detaljer', 'Details'), t('Mål', 'Dimensions'), t('Tekst', 'Text')][frame.stage];
  const phase = label(state.phase, t);
  const fileLabel = batchActive ? batch.done + '/' + batch.total + t(' filer', ' files') : '';
  const headline = reveal && !attention ? stageName + ' · ' + frame.shown + '/' + reveal.added.length :
    stale ? t('Intet nyt signal i ', 'No update for ') + idle + ' s' : phase;
  const tone = attention ? 'attention' : state.phase === 'done' ? 'finished' : state.phase === 'inspecting' ? 'review' : '';
  const count = batch ? batch.done + '/' + batch.total + t(' filer', ' files') +
    (batch.failed ? ' · ' + batch.failed + t(' fejl', ' failed') : '') :
    state.added ? '+' + state.added + (state.added === 1 ? t(' objekt', ' object') : t(' objekter', ' objects')) : '';
  const [finishedNotice, setFinishedNotice] = useState(false);
  useEffect(() => {
    if (running || !hidden || !stop || silent) { setFinishedNotice(false); return; }
    setFinishedNotice(true);
    const timer = window.setTimeout(() => setFinishedNotice(false), 5000);
    return () => window.clearTimeout(timer);
  }, [running, hidden, state.end, silent, !!stop]);
  return <>
    {!hidden && <div className={'agent-live-card ' + tone} data-testid="local-progress">
      <div className="agent-live-title">
        <b role="status">{headline}</b><span>{count}</span><time data-testid="local-clock">{clock}</time>
      </div>
      {running && !waiting && (batchActive
        ? <progress aria-label={phase} value={batch.done} max={batch.total}/>
        : <div className="agent-live-track" aria-hidden="true"/>)}
      <small className="agent-live-meta">
        {state.calls} {state.calls === 1 ? t('kald', 'call') : t('kald', 'calls')} · {state.toolMs < 1000 ? Math.round(state.toolMs) + ' ms' : (state.toolMs / 1000).toFixed(1) + ' s'} {t('i CAD', 'in CAD')}
        {state.failedTool && t(' · Kald fejlede', ' · Failed call')}
        {estimate > 0 && ' · ~' + estimate + t(' s tilbage', ' s left')}
        {state.review === 'clear' && t(' · Billedkontrol ✓', ' · Visual check ✓')}
        {state.review === 'issues' && t(' · Tjek layout', ' · Check layout')}
        {state.review === 'missing' && t(' · Kontrol mangler', ' · Review pending')}
        {state.review === 'sent' && !running && t(' · Ingen bekræftelse', ' · Unconfirmed')}
      </small>
    </div>}
    {viewport && (reveal || finishedNotice || (running && (!silent || hidden))) && createPortal(<>
      {reveal && <Playback reveal={reveal} theme={theme} skip={skip} onFrame={onFrame}/>}
      <div className={'agent-live-pill ' + tone + (silent ? ' compact' : '')} data-testid="local-live"
        onPointerDown={e => e.stopPropagation()} onMouseDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()}
        onKeyDown={e => e.stopPropagation()} onWheel={e => e.stopPropagation()}>
        <button type="button" className="agent-live-open" data-testid="local-reopen" onClick={open}
          title={stop ? t('Vis AI-chat', 'Show AI chat') : t('Vis forbindelsen', 'Show connection')}>
          <span aria-hidden="true">✦</span> <b>{fileLabel || headline}</b> <time>{clock}</time>
        </button>
        {running && hidden && permission && permit && <div className="agent-live-permission" role="alert">
          <span>{t('Tillad én gang?', 'Allow once?')} {permission}</span>
          <button onClick={() => permit(false)}>{t('Afvis', 'Deny')}</button>
          <button onClick={() => permit(true)}>{t('Tillad', 'Allow')}</button>
        </div>}
        {reveal && <button data-testid="local-skip" onClick={skip}>{t('Vis straks', 'Show now')}</button>}
        {running && stop && <button data-testid="local-canvas-stop" onClick={stop}>{tr("■ Stop")}</button>}
      </div>
    </>, viewport)}
  </>;
}
