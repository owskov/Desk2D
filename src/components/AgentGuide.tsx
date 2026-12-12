import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { COMMAND_CATALOG } from '../libs/core/commands';
import { RIBBON_COMMAND_LOCATIONS } from '../libs/core/commandHints';
import { getVisibleHelpArticles, getVisibleHelpVideos } from '../libs/core/helpContent';
import { createBlankDocument } from '@core/index';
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
const visible = (el: HTMLElement) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
const button = (cmd: string) => Array.from(document.querySelectorAll<HTMLElement>('[data-ribbon-cmd]'))
  .find(el => el.dataset.ribbonCmd === cmd && visible(el));

export async function showCommandGuide(name: string, mode: 'point' | 'prepare' | 'demo',
  current: () => boolean, cli: HTMLInputElement | null, busy: () => boolean, lang: string, preview: boolean) {
  const cmd = COMMAND_CATALOG.find(c => c.name === name);
  if (!cmd || !current()) throw new Error('Command unavailable or drawing changed.');
  const da = lang === 'da';
  const t = (a: string,b: string) => da ? a : b;
  const prepare = () => {
    if (!cli || !cli.isConnected || !visible(cli) || busy() || cli.value.trim()) throw new Error(t('Afslut først den aktive kommando og ryd kommandolinjen.', 'Finish the active command and clear the command bar first.'));
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(cli, name);
    cli.dispatchEvent(new Event('input', { bubbles: true }));
    cli.focus();
    cli.select();
  };
  dismiss?.();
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
        if (!current()) throw new Error('Drawing changed.');
        target = button(name) ?? null;
      }
    }
  }
  target?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  const article = getVisibleHelpArticles(preview).find(a => a.relatedCommands?.includes(name));
  const video = getVisibleHelpVideos(preview).find(v => v.relatedCommands.includes(name));
  const frames = mode === 'demo' ? sampleFrames(name) : [];
  const steps = frames.length ? frames.map(f => f.script) : mode === 'demo' && article ? article.steps : [cmd.description];
  const wrapper = document.createElement('div');
  document.body.appendChild(wrapper);
  const root = createRoot(wrapper);
  const close = () => { if (dismiss === close) dismiss = undefined; root.unmount(); wrapper.remove(); };
  dismiss = close;
  const description = mode === 'prepare' ? t('Klar i kommandolinjen. Enter starter. Esc annullerer.', 'Ready in the command bar. Enter starts, Esc cancels.')
    : target ? t('Knappen er fremhævet.', 'Button highlighted.') : t('Ingen synlig knap. Brug kommandolinjen.', 'No visible button. Use the command bar.');
  function Guide() {
    const [i, step] = useState(0);
    const [error, fail] = useState('');
    const [rect, move] = useState(target?.getBoundingClientRect());
    useEffect(() => {
      const update = () => move(target?.getBoundingClientRect());
      const key = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
      document.addEventListener('keydown', key, true);
      window.addEventListener('resize', update);
      window.addEventListener('scroll', update, true);
      target?.addEventListener('click', close);
      const submit = (e: KeyboardEvent) => { if (mode === 'prepare' && e.key === 'Enter') close(); };
      cli?.addEventListener('keydown', submit);
      return () => {
        document.removeEventListener('keydown', key, true);
        window.removeEventListener('resize', update);
        window.removeEventListener('scroll', update, true);
        target?.removeEventListener('click', close);
        cli?.removeEventListener('keydown', submit);
      };
    }, []);
    return <>
      {rect && rect.width > 0 && <div className="agent-pointer" style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height }}/>}
      <section role="region" aria-label="Desk2D Guide" data-testid="agent-guide" className="agent-guide">
        <header><strong>{cmd!.label} · {mode === 'demo' ? 'Demo' : name}</strong><button aria-label={t('Luk','Close')} onClick={close}>×</button></header>
        <p>{description}</p>
        {frames[i] && <><img src={frames[i].image} alt={frames[i].script}/><small>{t('Eksempel på separat tegning','Example on a separate drawing')}</small></>}
        {mode !== 'prepare' && <p>{steps[i]}</p>}
        {error && <p role="alert">{error}</p>}
        <footer>
          {mode !== 'prepare' && <button onClick={() => { try { prepare(); close(); } catch (e) { fail(String(e)); } }}>⌨ {name}</button>}
          {steps.length > 1 && <><button disabled={i === 0} onClick={() => step(i-1)}>←</button>
            <span>{i+1}/{steps.length}</span><button onClick={() => i+1 === steps.length ? close() : step(i+1)}>{i+1 === steps.length ? '✓' : t('Næste','Next') + ' →'}</button></>}
        </footer>
      </section>
    </>;
  }
  root.render(<Guide/>);
  return [name, description, mode === 'demo' ? steps.join(' · ') : '', video?.url, 'No edits made.'].filter(Boolean).join(' ');
}
