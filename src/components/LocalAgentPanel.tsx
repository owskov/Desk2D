import React, { useEffect, useRef, useState } from 'react';
import { buildPrompt, startLocalSession, type Bridge, type Provider } from '../libs/agent/localSession';
import type { DesktopInvoke } from '../libs/agent/desktopMcpHost';
import './LocalAgentPanel.css';

interface Props {
  lang: string;
  version: string;
  bridge: Bridge;
  invoke: DesktopInvoke;
  hidden: boolean;
  onClose(): void;
  onConnect(): void;
  onUndo(): void;
  onLegacy?: () => void;
}

const clients = { codex: 'Codex', claude: 'Claude Code', antigravity: 'Antigravity' };
interface Client { installed: boolean; loggedIn?: boolean; models?: string[] }
interface Message { role: 'user' | 'agent' | 'action'; text: string }

async function scaleImage(file: File) {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 20000000)
    throw new Error('PNG / JPG / WebP · max 20 MB');
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement('canvas');
  const scale = Math.min(1, 1100 / Math.max(bitmap.width, bitmap.height));
  canvas.width = Math.max(1, Math.round(scale * bitmap.width));
  canvas.height = Math.max(1, Math.round(scale * bitmap.height));
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas.toDataURL('image/png').split(',')[1];
}

export default function LocalAgentPanel(p: Props) {
  const t = (da: string, en: string) => p.lang === 'da' ? da : en;
  const [provider, setProvider] = useState<Provider>('codex');
  const [client, setClient] = useState<Client>();
  const [refresh, setRefresh] = useState(0);
  const [model, setModel] = useState('');
  const [effort, setEffort] = useState('');
  const [image, setImage] = useState<string>();
  const [loading, setLoading] = useState(false);
  const [question, setQuestion] = useState('');
  const [folder, setFolder] = useState<string | null>(null);
  const [writable, setWritable] = useState(false);
  const [error, setError] = useState('');
  const [messages, setMessages] = useState<Message[]>([]);
  const [busy, setBusy] = useState(false);
  const [permission, setPermission] = useState('');
  const [code, setCode] = useState('');
  const [status, setStatus] = useState('');
  const [steps, setSteps] = useState(0);
  const [edit, setEdit] = useState('');
  const session = useRef<ReturnType<typeof startLocalSession> | null>(null);
  const log = useRef<HTMLDivElement>(null);
  const tab = p.bridge.getActiveTab();
  const context = useRef(tab?.tabId);
  const locked = busy || loading;
  const reset = () => {
    setImage(undefined); setMessages([]); setQuestion(''); setStatus(''); setError(''); setEdit('');
  };
  useEffect(() => {
    if (busy || context.current === tab?.tabId) return;
    context.current = tab?.tabId;
    setFolder(null); setWritable(false); reset();
  }, [busy, tab?.tabId]);
  useEffect(() => {
    const stop = () => { void session.current?.stop(); };
    window.addEventListener('pagehide', stop);
    return () => { window.removeEventListener('pagehide', stop); stop(); };
  }, []);
  useEffect(() => {
    if (p.hidden) { void session.current?.stop(); return; }
    let live = true;
    setClient(undefined);
    void p.invoke('local_clients', { provider }).then(data => {
      if (live) setClient(data as Client);
    }).catch(e => { if (live) setError(String(e)); });
    return () => { live = false; };
  }, [p.hidden, provider, refresh]);
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [messages, code, error, p.hidden]);

  const add = (role: Message['role'], text: string) => {
    setMessages(list => {
      const last = list[list.length - 1];
      if (last?.role === role && role === 'agent') {
        return [...list.slice(0, -1), { role, text: last.text + (provider === 'antigravity' ? '' : '\n\n') + text }];
      }
      if (last?.role === 'action' && last.text === text) return list;
      return [...list.slice(-99), { role, text }];
    });
  };
  const submit = (share: boolean) => {
    if (locked || session.current || !tab || (!share && (!question.trim() || !client?.installed))) return;
    setError(''); setSteps(0); setBusy(true); setStatus(t('Forbinder…', 'Connecting…'));
    if (!share) {
      add('user', (image ? '▧ ' : '') + question.trim());
      setImage(undefined); setQuestion('');
    }
    const history = messages.filter(m => m.role !== 'action').map(m => m.role + ': ' + m.text);
    session.current = startLocalSession({
      invoke: p.invoke, version: p.version, bridge: p.bridge, folder, writable,
      turn: share ? null : { provider, model: model.trim(), effort, image: image ?? null,
        prompt: buildPrompt(question.trim(), history, folder, writable) },
      event(kind, data) {
        switch (kind) {
          case 'opened': context.current = data; setEdit(''); break;
          case 'edit': setEdit(data); break;
          case 'text': add('agent', data); break;
          case 'action':
            setStatus(data);
            if (/^cad_\w+…$/.test(data)) setSteps(n => n + 1);
            else add('action', data);
            break;
          case 'permission': setPermission(data); break;
          case 'code': setCode(data); setStatus(t('Venter på agent · 5 min.', 'Waiting for agent · 5 min')); break;
          case 'paired': setCode(''); setStatus(t('Tegning forbundet', 'Drawing connected')); break;
          case 'end':
            session.current = null;
            setBusy(false); setPermission(''); setCode(''); setError(data); setStatus('');
            break;
        }
      },
    });
  };
  const chooseFolder = async () => {
    const path = await p.invoke('local_folder') as string | null;
    if (path) { setFolder(path); setWritable(false); }
  };
  const startLogin = async () => {
    await p.invoke('local_login', { provider });
    setStatus(t('Fuldfør login i klienten og tryk Opdatér.', 'Sign in with the client, then click Refresh.'));
  };
  const permit = (allow: boolean) => { setPermission(''); void session.current?.permit(allow); };
  if (p.hidden) return null;
  const instruction = t('Kald cad_attach_window som første Desk2D-værktøj med code ', 'First call cad_attach_window with code ') + code + t('. Kald derefter cad_get_ui_context.', '. Then call cad_get_ui_context.');
  return (
    <aside className="cad-dock-panel right-dock ai-dock local-chat" aria-label="AI Chat" data-testid="local-chat"
      onKeyDown={e => { if (e.key === 'Escape' && !busy) p.onClose(); e.stopPropagation(); }}>
      <header className="local-row">
        <strong>✦ AI Chat</strong>
        <button disabled={locked} onClick={reset}>{t('Ny chat', 'New chat')}</button>
        <button onClick={p.onClose} title={t('Luk og stop', 'Close and stop')} aria-label={t('Luk og stop', 'Close and stop')}>×</button>
      </header>
      <div className="local-context">{tab?.fileName} · {tab?.selectedIds.size ?? 0} {t('markeret', 'selected')}</div>
      <div className="local-row">
        <select aria-label={t('AI-klient', 'AI client')} data-testid="local-client" disabled={locked} value={provider}
          onChange={e => { if (provider === e.target.value) return; reset(); setClient(undefined); setProvider(e.target.value as Provider); setFolder(null); setWritable(false); setModel(''); setEffort(''); }}>
          {Object.entries(clients).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
        <button disabled={locked} onClick={() => { setError(''); setStatus(''); setRefresh(n => n + 1); }}>{t('Opdatér', 'Refresh')}</button>
        {client?.installed && <button disabled={locked} onClick={() => void startLogin().catch(e => setError(String(e)))}>Login ↗</button>}
      </div>
      <small data-testid="local-install">{!client ? '…' : !client.installed ?
        t('Installér klienten og log ind først', 'Install and sign in first') + ' · ' + (provider === 'antigravity' ? 'agy' : provider) :
        client.loggedIn === true ? t('Logget ind', 'Signed in') : client.loggedIn === false ? t('Kontrollér login', 'Check sign-in') : t('Installeret · login kontrolleres ved brug', 'Installed · sign-in checked on use')}</small>
      <div className="local-row">
        <input aria-label="Model" placeholder={t('Standardmodel', 'Default model')} list="local-models" disabled={locked}
          maxLength={100} value={model} onChange={e => setModel(e.target.value)} />
        <datalist id="local-models">{client?.models?.map(m => <option key={m} value={m}/>)}</datalist>
        {provider !== 'antigravity' && <select disabled={locked} value={effort} aria-label={t('Indsats', 'Effort')} onChange={e => setEffort(e.target.value)}>
          <option value="">{t('Indsats', 'Effort')}</option>
          {['low', 'medium', 'high', 'xhigh'].map(v => <option key={v}>{v}</option>)}
        </select>}
      </div>
      <div className="local-row">
        <button disabled={locked} onClick={() => void chooseFolder().catch(e => setError(String(e)))}>{t('Vælg mappe', 'Pick folder')}</button>
        <button disabled={locked} onClick={() => submit(true)} data-testid="local-share">{t('Del tegning med agent', 'Share with agent')}</button>
      </div>
      {folder && <div className="local-scope">{folder}
        <button disabled={locked} onClick={() => { setFolder(null); setWritable(false); }} aria-label={t('Fjern mappe', 'Remove folder')}>×</button>
        <label><input disabled={locked} type="checkbox" checked={writable} onChange={e => setWritable(e.target.checked)} />
          {t('Tillad nye filer i mappen', 'Allow new files in folder')}</label>
      </div>}
      <div className="local-log" ref={log} role="log">
        {!messages.length && !busy && <>
          <p>{t('Klienten kører på din computer. Din AI-udbyder kan modtage beskeder, billeder og tegningsdata. Brug din egen konto.', 'The client runs on your computer. Your AI provider can receive messages, images and drawing data. Use your own account.')}</p>
          {[t('Kontrollér tegningen før laserskæring', 'Check this drawing for laser cutting'),
            t('Målsæt de markerede emner', 'Dimension the selected parts'),
            t('Tegn efter billedet. Jeg tilføjer mål bagefter.', 'Trace the image. I will add dimensions later.')].map(q =>
              <button key={q} onClick={() => setQuestion(q)}>{q}</button>)}
        </>}
        {messages.map((m, i) => <div data-role={m.role} key={i}>{m.text}</div>)}
        {code && <>
          <p>{t('Indsæt i din tilsluttede AI-app. Engangskoden giver adgang til at ændre tegningen.', 'Paste into your connected AI app. The one-time code allows drawing edits.')}</p>
          <textarea data-testid="local-code" readOnly value={instruction} rows={5} onFocus={e => e.target.select()} />
          <button onClick={() => void navigator.clipboard.writeText(instruction).then(() => setStatus(t('Kopieret', 'Copied'))).catch(() => setError('Ctrl+C'))}>{t('Kopiér', 'Copy')}</button>
        </>}
      </div>
      {permission && <div role="alert">{t('Tillad én gang?', 'Allow once?')} {permission}
        <button onClick={() => permit(false)}>{t('Afvis', 'Deny')}</button>
        <button onClick={() => permit(true)}>{t('Tillad', 'Allow')}</button></div>}
      {error && <div role="alert">{error}</div>}
      {status && <small role="status">{steps > 0 && busy ? steps + ' · ' : ''}{status}</small>}
      {image && <button disabled={locked} onClick={() => setImage(undefined)}><img height="44" src={'data:image/png;base64,' + image} alt="" /> {t('Fjern billede', 'Remove image')} ×</button>}
      {!busy && <textarea data-testid="local-message" rows={3} maxLength={14000} value={question} onChange={e => setQuestion(e.target.value)}
        placeholder={t('Hvad skal jeg gøre på tegningen?', 'What should I do in this drawing?')}
        onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(false); } }} />}
      <div className="local-row">
        <label className="local-image">{t('Billede', 'Image')} +
          <input type="file" accept="image/png,image/jpeg,image/webp" disabled={locked} onChange={e => {
            const file = e.target.files?.[0]; e.target.value = '';
            if (!file) return;
            setLoading(true); setError('');
            void scaleImage(file).then(setImage).catch(e => setError(String(e))).finally(() => setLoading(false));
          }} />
        </label>
        <button disabled={locked || edit !== tab?.tabId + '/' + tab?.editRevision} onClick={() => { p.onUndo(); setEdit(''); }}>{t('Fortryd', 'Undo')}</button>
        {busy ? <button className="local-primary" data-testid="local-stop" onClick={() => void session.current?.stop()}>Stop</button> :
          <button className="local-primary" data-testid="local-send" disabled={locked || !client?.installed || !question.trim()} onClick={() => submit(false)}>{t('Send', 'Send')} ↵</button>}
      </div>
      <footer className="local-row">
        <button onClick={p.onConnect}>{t('Forbind ekstern AI', 'Connect external AI')} ↗</button>
        {p.onLegacy && <button disabled={locked} onClick={p.onLegacy}>API / Voice</button>}
      </footer>
    </aside>
  );
}
