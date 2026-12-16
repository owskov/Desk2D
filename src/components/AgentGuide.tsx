import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { COMMAND_CATALOG, localizeCommandMeta } from '../libs/core/commands';
import { RIBBON_COMMAND_LOCATIONS } from '../libs/core/commandHints';
import { createBlankDocument, normalizeAppLanguage, trBi } from '@core/index';
import { runCadScript } from '../libs/scripting/scriptRunner';
import { renderAnnotatedSvgPreview } from '../libs/agent/preview';
import './AgentGuide.css';

// Only bundled examples run, always in a new in-memory document with no host or file access.
const samples: Record<string, string[]> = {
  LINE: ['LINE 0,0 100,0', 'LINE 100,0 100,60'],
  RECTANG: ['RECTANG 0,0 100,60', 'RECTANG 10,10 90,50'],
  CIRCLE: ['CIRCLE 50,30 20', 'CIRCLE 50,30 10'],
  ARC: ['ARC 0,0 50,50 100,0', 'ARC 0,0 50,-50 100,0'],
  PLINE: ['PLINE 0,0 100,0 100,60 0,60 C', 'PLINE 10,10 50,50 90,10 C'],
  POLYGON: ['POLYGON 6 50,50 I 40', 'POLYGON 6 50,50 I 20'],
  TRIM: ['LINE 10,30 100,30', 'LINE 65,10 65,65', 'TRIM 85,30'],
  DIMLINEAR: ['RECTANG 10,10 100,50', 'DIMLINEAR 10,50 100,50 55,75'],
  OFFSET: ['LINE 10,20 100,20', 'OFFSET 20 50,20 50,40'],
  MOVE: ['RECTANG 0,0 30,30', 'MOVE 0,0 50,0'],
  COPY: ['CIRCLE 20,20 10', 'COPY 0,0 60,0'],
  ROTATE: ['RECTANG 0,0 60,20', 'ROTATE 0,0 45'],
  SCALE: ['RECTANG 0,0 60,20', 'SCALE 0,0 1.5'],
};
export function sampleFrames(name: string) {
  const commands = samples[name];
  if (!commands) return [];
  let doc = createBlankDocument('Demo', 'mm');
  return commands.map((script, i) => {
    const selection = i && ['MOVE','COPY','ROTATE','SCALE'].includes(name) ? doc.entities.map(e => e.id) : [];
    const result = runCadScript(script, doc, undefined, undefined, selection);
    if (result.error || !result.doc.entities.length) throw new Error('Demo unavailable: ' + name);
    doc = result.doc;
    const illustrated = { ...doc, entities: doc.entities.map(e => ({ ...e, lineweight: 1.1 })) };
    const { svg } = renderAnnotatedSvgPreview(illustrated, { width: 480, height: 250, monochrome: true, showAxes: true,
      bbox: { minX: -10, minY: name === 'ARC' ? -56 : -10, maxX: 120, maxY: name === 'ARC' ? 56 : 96 } });
    return { script, count: doc.entities.length, image: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg) };
  });
}
let dismiss: (() => void) | undefined;
let generation = 0;
let changeDrawing: (() => void) | undefined;

export function onGuideDrawingChanged() {
  changeDrawing?.();
}
export function dismissCommandGuide() {
  generation++;
  dismiss?.();
}
const visible = (el: HTMLElement) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
const button = (cmd: string) => Array.from(document.querySelectorAll<HTMLElement>('[data-ribbon-cmd]'))
  .find(el => el.dataset.ribbonCmd === cmd && visible(el));

export async function showCommandGuide(name: string, mode: 'point' | 'prepare' | 'demo',
  current: () => boolean, cli: HTMLInputElement | null, busy: () => boolean, lang: string) {
  dismissCommandGuide();
  const ticket = generation;
  const locale = normalizeAppLanguage(lang);
  const meta = COMMAND_CATALOG.find(c => c.name === name);
  if (!meta || !current()) throw new Error('Command unavailable or drawing changed.');
  const cmd = localizeCommandMeta(meta, locale);
  if (ticket !== generation || !current()) return '';
  const t = (a: string, b: string) => trBi(b, a, normalizeAppLanguage(lang));
  // The guide owns only the unedited value it inserted. Release it before
  // command submission, and never discard a replacement typed by the user.
  let ownsInput = false;
  const writeInput = (input: HTMLInputElement, value: string) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const cancelPrepared = () => {
    if (!ownsInput) return;
    ownsInput = false;
    if (cli?.isConnected && cli.value === name) writeInput(cli, '');
  };
  const prepare = () => {
    if (!cli || !cli.isConnected || !visible(cli) || busy() || cli.value.trim()) throw new Error(t('Afslut først den aktive kommando og ryd kommandolinjen.', 'Finish the active command and clear the command bar first.'));
    writeInput(cli, name);
    ownsInput = true;
    cli.focus();
    cli.select();
  };
  let target: HTMLElement | null = null;
  if (mode === 'prepare') { prepare(); target = cli; }
  else {
    target = button(name) ?? null;
    if (!target) {
      const tabs = Array.from(document.querySelectorAll<HTMLElement>('[data-ribbon-tab]'));
      const tab = RIBBON_COMMAND_LOCATIONS[name]?.map(r => tabs.find(el => el.dataset.ribbonTab === r.location && visible(el))).find(Boolean);
      if (tab && !tab.classList.contains('active')) {
        tab.click();
        await new Promise(resolve => setTimeout(resolve, 120));
        if (ticket !== generation || !current()) return '';
        target = button(name) ?? null;
      }
    }
  }
  target?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  const frames = mode === 'demo' ? sampleFrames(name) : [];
  const steps = frames.length ? frames.map((f, index) => {
    if (name === 'TRIM') return [
      t('Tegn en vandret linje fra 10,30 til 100,30.', 'Draw a horizontal line from 10,30 to 100,30.'),
      t('Tegn en lodret linje fra 65,10 til 65,65, så linjerne krydser hinanden.', 'Draw a vertical line from 65,10 to 65,65 so the lines cross.'),
      t('Start TRIM. Klik på den vandrette linje til højre for krydset. Stykket fjernes frem til krydset. Tryk Esc.',
        'Start TRIM. Click the horizontal line to the right of the intersection. That part is removed up to the crossing. Press Esc.'),
    ][index];
    if (name === 'DIMLINEAR') return index === 0
      ? t('Tegn et rektangel fra 10,10 til 100,50. Vi målsætter den øverste kant.', 'Draw a rectangle from 10,10 to 100,50. We will dimension the top edge.')
      : t('Start DIMLINEAR. Klik på de to øverste hjørner, og klik over rektanglet for at placere det vandrette mål på 90 mm.',
        'Start DIMLINEAR. Click both top corners, then click above the rectangle to place the 90 mm horizontal dimension.');
    if (name !== 'OFFSET') return f.script;
    return index === 0
      ? t('Tegn en vandret linje fra 10,20 til 100,20.', 'Draw a horizontal line from 10,20 to 100,20.')
      : t('Start OFFSET, skriv 20, vælg linjen og klik over den. Kopien ligger 20 mm over originalen.',
          'Start OFFSET, enter 20, select the line and click above it. The copy is 20 mm above the original.');
  }) : [cmd.description];
  const noDemo = mode === 'demo' && !frames.length;
  const wrapper = document.createElement('div');
  wrapper.className = 'agent-guide-layer';
  document.body.appendChild(wrapper);
  const root = createRoot(wrapper);
  const close = () => {
    if (dismiss === close) { dismiss = undefined; changeDrawing = undefined; }
    root.unmount();
    cancelPrepared();
    wrapper.remove();
  };
  dismiss = close;
  const readyText = t('Klar i kommandolinjen. Tryk Enter for at starte eller Esc for at annullere.', 'Ready in the command bar. Press Enter to start or Esc to cancel.');
  const description = noDemo
    ? t('Der er endnu ikke et tegnet eksempel. Brug knappen nedenfor til at gøre kommandoen klar.', 'No illustrated example yet. Use the button below to prepare the command.')
    : mode === 'prepare' ? t('Kommandolinjen er redigeret.', 'Command bar edited.')
    : target ? t('Knappen er fremhævet.', 'Button highlighted.') : t('Ingen synlig knap. Brug kommandolinjen.', 'No visible button. Use the command bar.');
  function Guide() {
    const [i, step] = useState(0);
    const [error, fail] = useState('');
    const [ready, setReady] = useState(mode === 'prepare');
    const [compact, setCompact] = useState(false);
    const [side, setSide] = useState<'left' | 'right'>();
    const [rect, move] = useState(target?.getBoundingClientRect());
    const [bannerBottom, setBannerBottom] = useState(0);
    const [rightEdge, setRightEdge] = useState(() => document.querySelector('.cad-canvas')?.getBoundingClientRect().right || window.innerWidth);
    useEffect(() => {
      const banners = document.querySelector('.canvas-banner-stack');
      const update = () => {
        const area = banners?.getBoundingClientRect();
        setBannerBottom(area?.height && !banners?.classList.contains('split-vports') ? area.bottom + 8 : 0);
        move(target && visible(target) ? target.getBoundingClientRect() : undefined);
        setRightEdge(document.querySelector('.cad-canvas')?.getBoundingClientRect().right || window.innerWidth);
      };
      const reset = () => { setReady(false); fail(''); update(); };
      changeDrawing = frames.length ? () => { cancelPrepared(); reset(); } : close;
      const key = (e: KeyboardEvent) => {
        if (e.key !== 'Escape' || !visible(wrapper)) return;
        if (busy()) return;
        // A manually edited command belongs to the command bar. Let it see Esc.
        if (ownsInput || !cli?.value) {
          e.preventDefault();
          e.stopPropagation();
        }
        // Cancel only the prepared command. The illustrated lesson stays on
        // the current step until a second Escape or the explicit close button.
        if (ownsInput && frames.length) {
          cancelPrepared();
          reset();
          return;
        }
        close();
      };
      const submit = () => {
        if (!ownsInput) return;
        ownsInput = false;
        if (frames.length) { reset(); setCompact(true); } else close();
      };
      const clearWarning = () => fail('');
      const edited = () => {
        if (!ownsInput) return;
        ownsInput = false;
        reset();
      };
      const started = () => {
        if (target === cli) return;
        cancelPrepared();
        if (frames.length) { reset(); setCompact(true); } else close();
      };
      const observer = new ResizeObserver(update);
      if (banners) observer.observe(banners);
      document.addEventListener('keydown', key, true);
      window.addEventListener('resize', update);
      window.addEventListener('scroll', update, true);
      target?.addEventListener('click', started);
      cli?.addEventListener('desk2d:cli-submit', submit);
      cli?.addEventListener('desk2d:cli-idle', clearWarning);
      cli?.addEventListener('input', edited);
      return () => {
        observer.disconnect();
        document.removeEventListener('keydown', key, true);
        window.removeEventListener('resize', update);
        window.removeEventListener('scroll', update, true);
        target?.removeEventListener('click', started);
        cli?.removeEventListener('desk2d:cli-submit', submit);
        cli?.removeEventListener('desk2d:cli-idle', clearWarning);
        cli?.removeEventListener('input', edited);
      };
    }, []);
    const maxLeft = Math.max(44, rightEdge - Math.min(440, Math.max(340, window.innerWidth / 4)) - 12);
    const nearButton = mode === 'point' && rect?.width;
    const left = side ? (side === 'right' ? maxLeft : 44) : nearButton ? Math.max(44, Math.min(rect.left - 100, maxLeft)) : 44;
    const top = Math.max(bannerBottom, nearButton ? Math.max(150, Math.min(rect.bottom + 18, window.innerHeight - 260)) : Math.max(160, window.innerHeight * 0.23));
    const moveLeft = left > (maxLeft + 44) / 2;
    const moveLabel = moveLeft ? t('Flyt vejledningen til venstre', 'Move guide left') : t('Flyt vejledningen til højre', 'Move guide right');
    return <>
      {rect && rect.width > 0 && <div className="agent-pointer" style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height }}/>}
      <section role="region" aria-label={t("Desk2D-vejledning","Desk2D Guide")} data-testid="agent-guide" className="agent-guide"
        style={{ left, top, maxHeight: Math.max(90, window.innerHeight - top - 116) }}>
        <header><strong>{cmd!.label} · {mode === 'demo' && !noDemo ? 'Demo' : name}</strong>
          <button title={moveLabel} aria-label={moveLabel} onClick={() => setSide(moveLeft ? 'left' : 'right')}>{moveLeft ? '←' : '→'}</button>
          <button aria-label={t('Luk','Close')} onClick={close}>×</button></header>
        {compact ? <button onClick={() => setCompact(false)}>{t('Vis trin', 'Show steps')} {i + 1}/{steps.length}</button> : <>
        <p role="status">{ready ? readyText : description}</p>
        {frames[i] && <><img src={frames[i].image} alt={frames[i].script}/><small>{t('Eksempel på separat tegning','Example on a separate drawing')}</small></>}
        {mode !== 'prepare' && <p>{steps[i]}</p>}
        {error && <p role="alert">{error}</p>}
        <footer>
          {mode !== 'prepare' && <button disabled={ready} onClick={() => {
            try { prepare(); fail(''); setReady(true); }
            catch (e) { fail(e instanceof Error ? e.message : String(e)); }
          }}>{locale === 'de' ? name + ' vorbereiten' : t('Klargør', 'Prepare') + ' ' + name}</button>}
          {steps.length > 1 && <><button aria-label={t('Forrige trin','Previous step')} disabled={i === 0} onClick={() => step(i-1)}>←</button>
            <span>{i+1}/{steps.length}</span><button aria-label={i+1 === steps.length ? t('Afslut demo', 'Finish demo') : undefined} onClick={() => i+1 === steps.length ? close() : step(i+1)}>{i+1 === steps.length ? '✓' : t('Næste','Next') + ' →'}</button></>}
        </footer>
        </>}
      </section>
    </>;
  }
  root.render(<Guide/>);
  return [name, mode === 'prepare' ? readyText : description, t('Tegningen er uændret.', 'No edits made.')].join(' ');
}
