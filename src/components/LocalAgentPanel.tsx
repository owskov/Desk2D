import React, { useEffect, useRef, useState } from 'react';
import { buildPrompt, startLocalSession, type Bridge, type Provider } from '../libs/agent/localSession';
import type { DesktopInvoke } from '../libs/agent/desktopMcpHost';
import { currentProfile, levels, PREFERENCE_KEY, readPreferences, suggestAccess, type Access, type AgentPreferences, type DraftProfile } from '../libs/agent/agentPreferences';
import { AgentProfileEditor } from './AgentProfileEditor';
import { AgentLibrary, referenceText } from './AgentLibrary';
import { AgentMessage } from './AgentMessage';
import { extractClipboardImageFiles } from '../libs/core/feedbackClipboard';
import type { LayoutWarning } from '../libs/agent/layoutReview';
import './LocalAgentPanel.css';

interface Props {
  lang: string;
  tabCount: number;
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

function groupActivity(messages: Message[]) {
  const groups: (Message | string[])[] = [];
  for (const message of messages) {
    const last = groups[groups.length - 1];
    if (message.role !== 'action') groups.push(message);
    else if (Array.isArray(last)) last.push(message.text);
    else groups.push([message.text]);
  }
  return groups;
}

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
  const [prefs, setPrefs] = useState(readPreferences);
  const { provider, access } = prefs;
  const profile = currentProfile(prefs);
  const [editing, setEditing] = useState<'new' | 'edit'>();
  const [guide, setGuide] = useState(false);
  const [command, setCommand] = useState('');
  const [request, setRequest] = useState<Access>();
  const [library, setLibrary] = useState(false);
  const [url, setUrl] = useState('');
  const [reference, setReference] = useState('');
  const [settings, setSettings] = useState(false);
  const [turnAccess, setTurnAccess] = useState<Access>();
  const [chatAccess, setChatAccess] = useState<Access>();
  const [pending, setPending] = useState<Access>();
  const [retry, setRetry] = useState('');
  const actual = guide && (chatAccess ?? access) === 'full' ? 'drawing' : chatAccess ?? access;
  const accessNames = { drawing: t('Kun Desk2D','Desk2D Only'), web: 'Desk2D + Web', full: 'Full Agent' };
  const fullWarning = t('Full Agent kan bruge scripts, filer og integrationer efter klientens egne tilladelser, også uden for delte mapper. Brug kun betroede klienter og værktøjer.',
    'Full Agent can use scripts, files and integrations under client permissions, including outside shared folders. Use only trusted clients and tools.');
  const webWarning = t('Søgninger kan dele oplysninger med eksterne tjenester. Undlad private oplysninger.', 'Searches can share information with external services. Omit private details.');
  const persist = (patch: Partial<AgentPreferences>) => {
    const next = { ...prefs, ...patch };
    setPrefs(next);
    try { localStorage.setItem(PREFERENCE_KEY, JSON.stringify(next)); }
    catch { setError(t('Kun gemt i dette vindue.', 'Saved in this window only.')); }
  };
  const saveProfile = (value: DraftProfile | null | undefined, copy?: boolean) => {
    if (value !== undefined) {
      const keep = prefs.profiles.filter(item => editing === 'new' || copy || item !== profile);
      persist({ profiles: value ? [...keep, value] : keep, active: value?.name ?? '' });
    }
    setEditing(undefined);
  };
  const [client, setClient] = useState<Client>();
  const [refresh, setRefresh] = useState(0);
  const [manualModel, setManualModel] = useState(false);
  const { model, effort } = prefs.models[provider] ?? { model: '', effort: '' };
  const models = client?.models ?? [];
  const configure = (next: { model?: string; effort?: string }) =>
    persist({ models: { ...prefs.models, [provider]: { model, effort, ...next } } });
  const [image, setImage] = useState<string>();
  const [loading, setLoading] = useState(false);
  const [question, setQuestion] = useState('');
  const [folder, setFolder] = useState<string | null>(null);
  const [writable, setWritable] = useState(false);
  const [nativeFolder, setNativeFolder] = useState(false);
  const [error, setError] = useState('');
  const [messages, setMessages] = useState<Message[]>([]);
  const [busy, setBusy] = useState(false);
  const [permission, setPermission] = useState('');
  const [code, setCode] = useState('');
  const [status, setStatus] = useState('');
  const [steps, setSteps] = useState(0);
  const [missingSource, warnSource] = useState(false);
  const [edit, setEdit] = useState('');
  const [reviews, setReviews] = useState(new Map<string, { revision: number; warning: LayoutWarning }>());
  const session = useRef<ReturnType<typeof startLocalSession> | null>(null);
  const log = useRef<HTMLDivElement>(null);
  const tab = p.bridge.getActiveTab();
  const review = tab && reviews.get(tab.tabId);
  const warning = review && review.revision === tab?.editRevision ? review.warning : undefined;
  const context = useRef(tab?.tabId);
  // Unsent material stays in memory with its drawing. Never restore folder grants or chat access.
  const drafts = useRef(new Map<string, { question: string; image?: string; reference: string }>());
  const sameDrawing = () => p.bridge.getActiveTab()?.tabId === tab?.tabId;
  const locked = busy || loading;
  const attachImage = async (file: File) => {
    if (locked) return;
    setLoading(true);
    setError('');
    setRequest(undefined);
    try {
      const png = await scaleImage(file);
      if (sameDrawing()) setImage(png);
    } catch {
      if (sameDrawing()) setError(t('Billedet kunne ikke læses. Brug PNG, JPG eller WebP på højst 20 MB.',
        'Could not read the image. Use PNG, JPG or WebP up to 20 MB.'));
    } finally { setLoading(false); }
  };
  const pasteImage = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const files = extractClipboardImageFiles(e.clipboardData);
    if (!files.length) return;
    e.preventDefault();
    e.stopPropagation();
    if (loading) {
      setError(t('Vent på vedhæftningen, og indsæt igen.', 'Wait for the attachment, then paste again.'));
    } else if (files.length > 1) {
      setError(t('Indsæt ét billede ad gangen.', 'Paste one image at a time.'));
    } else {
      void attachImage(files[0]);
    }
  };
  const reset = () => {
    setSettings(false);
    warnSource(false); setNativeFolder(false); setLibrary(false); setUrl(''); setReference(''); setChatAccess(undefined); setPending(undefined); setRequest(undefined); setRetry('');
    setImage(undefined); setMessages([]); setQuestion(''); setStatus(''); setError(''); setEdit('');
  };
  React.useLayoutEffect(() => {
    for (const id of drafts.current.keys()) {
      if (!p.bridge.getTab(id)) drafts.current.delete(id);
    }
    if (busy || context.current === tab?.tabId) return;
    const previous = context.current;
    if (previous && (question || image || reference) && p.bridge.getTab(previous)) {
      drafts.current.set(previous, { question, image, reference });
    }
    setEditing(undefined);
    context.current = tab?.tabId;
    setFolder(null); setWritable(false); reset();
    const draft = tab && drafts.current.get(tab.tabId);
    if (tab && draft) {
      drafts.current.delete(tab.tabId);
      setQuestion(draft.question); setImage(draft.image); setReference(draft.reference);
    }
  }, [busy, tab?.tabId, p.tabCount]);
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
  // Finishing a turn restores the composer and shrinks the log after the last text event.
  useEffect(() => {
    if (log.current) log.current.scrollTop = !messages.length && !code ? 0 : log.current.scrollHeight;
  }, [messages, code, error, busy, p.hidden]);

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
  const submit = (share: boolean, granted?: Access, remember?: 'chat' | 'always') => {
    if (locked || session.current || !tab || (!share && (!question.trim() || !client?.installed))) return;
    const level = granted ?? actual;
    if (pending || (guide && level === 'full')) return;
    if (!share && !granted) {
      const wanted = suggestAccess(question, actual);
      if (wanted && !(guide && wanted === 'full')) { setRequest(wanted); return; }
    }
    let usedWeb = false;
    let answer = '';
    warnSource(false);
    setTurnAccess(share ? undefined : level);
    setRequest(undefined); setPending(undefined); setRetry('');
    if (remember === 'chat') setChatAccess(level);
    if (remember === 'always') { setChatAccess(undefined); persist({ access: level }); }
    setError(''); setSteps(0); setBusy(true); setStatus(t('Forbinder…', 'Connecting…'));
    setSettings(false);
    if (!share) {
      if (granted && !remember && level !== actual) add('action', accessNames[level] + ' · ' + t('kun dette svar', 'this turn only'));
      add('user', (image ? '▧ ' : '') + question.trim());
      setImage(undefined); setReference(''); setQuestion('');
    }
    setNativeFolder(false);
    const history = messages.filter(m => m.role !== 'action').map(m => m.role + ': ' + m.text);
    session.current = startLocalSession({
      invoke: p.invoke, version: p.version, folder, writable,
      bridge: {
        ...p.bridge,
        onLayoutReview(id, revision, warning) {
          setReviews(previous => {
            const next = new Map(previous);
            if (warning) next.set(id, { revision, warning });
            else next.delete(id);
            return next;
          });
        },
      },
      profile,
      turn: share ? null : { provider, access: level, guide, nativeFolder: level === 'full' && nativeFolder && !!folder && writable, model: model.trim(), effort, image: image ?? null,
        prompt: buildPrompt(question.trim(), history, folder, writable, level, profile, guide, reference,
          !tab.mutationBlockReason && tab.doc.activeSpace === 'model' && !tab.doc.entities.length && !tab.selectedIds.size
            ? tab.doc.settings.units : undefined) },
      event(kind, data) {
        switch (kind) {
          case 'opened': context.current = data; setEdit(''); break;
          case 'edit': setEdit(data); break;
          case 'text': answer += data; add('agent', data); break;
          case 'action':
            if (/^(Codex|Claude|Antigravity) · Web/.test(data)) usedWeb = true;
            setStatus(data);
            if (/^cad_\w+…$/.test(data)) setSteps(n => n + 1);
            else add('action', data);
            break;
          case 'permission': setPermission(data); break;
          case 'code': setCode(data); setStatus(t('Venter på agent · 5 min.', 'Waiting for agent · 5 min')); break;
          case 'paired': setCode(''); setStatus(t('Tegning forbundet', 'Drawing connected')); break;
          case 'end':
            session.current = null;
            setTurnAccess(undefined);
            warnSource(usedWeb && !data && !/https?:\/\//i.test(answer));
            if (!data && !share) setRetry(question.trim());
            setBusy(false); setPermission(''); setCode(''); setError(data); setStatus('');
            break;
        }
      },
    });
  };
  const handleReference = async (file: File) => {
    const text = await referenceText(file);
    if (!sameDrawing()) return;
    setReference(file.name + '\n' + text.slice(0,12000) + (text.length > 12000 ? '\n[…]' : ''));
  };
  const download = async (target: string) => {
    if (actual === 'drawing' || locked || pending || request) return;
    setLoading(true); setError('');
    try {
      const raw = await p.invoke('local_reference', { url: target }) as ArrayBuffer;
      const bytes = new Uint8Array(raw);
      if (!bytes.length) return;
      if (bytes[0] === 37) {
        const name = new URL(target).hostname + '.pdf';
        await handleReference(new File([bytes], name, { type: 'application/pdf' }));
      } else {
        const type = bytes[0] === 137 ? 'image/png' : bytes[0] === 255 ? 'image/jpeg' : 'image/webp';
        const png = await scaleImage(new File([bytes], 'reference', { type }));
        if (sameDrawing()) setImage(png);
      }
      if (!sameDrawing()) return;
      setUrl(''); setSettings(false);
    } catch (e) { setError(String(e)); }
    finally { setLoading(false); }
  };
  const showCommand = async (mode: 'demo' | 'prepare' | 'point') => {
    const { resolveCommandName, COMMAND_CATALOG } = await import('../libs/core/commands');
    const name = resolveCommandName(command.trim().toUpperCase() || 'CIRCLE');
    if (!name || !COMMAND_CATALOG.some(c => c.name === name) || !p.bridge.guideCommand)
      throw new Error(t('Skriv et kommandonavn, fx CIRCLE.', 'Enter a command, e.g. CIRCLE.'));
    setError('');
    await p.bridge.guideCommand(name, mode, () => !session.current && p.bridge.getActiveTab()?.tabId === tab?.tabId);
  };
  const chooseFolder = async () => {
    const path = await p.invoke('local_folder') as string | null;
    if (path && sameDrawing()) { setFolder(path); setWritable(false); setNativeFolder(false); }
  };
  const startLogin = async () => {
    await p.invoke('local_login', { provider });
    setStatus(t('Fuldfør login i klienten og tryk Opdatér.', 'Sign in with the client, then click Refresh.'));
  };
  const permit = (allow: boolean) => { setPermission(''); void session.current?.permit(allow); };
  if (p.hidden) return null;
  const last = messages[messages.length-1];
  const suggested = retry && !locked && !question && last?.role === 'agent'
    ? last.text.includes('[REQUEST_FULL]') && !guide ? 'full' : last.text.includes('[REQUEST_WEB]') ? 'web' : undefined
    : undefined;
  const selectLevel = (next: Access) => {
    setNativeFolder(false);
    setRequest(undefined); setPending(undefined);
    if (next === 'drawing') { setChatAccess(undefined); persist({ access: next }); }
    else setPending(next);
  };
  if (library) return <aside className="cad-dock-panel right-dock ai-dock local-chat" aria-label="AI Chat" data-testid="local-chat"
    onKeyDown={e => e.stopPropagation()}>
    <AgentLibrary t={t} close={text => { if (text) { setReference(text); setSettings(false); } setLibrary(false); }}/>
  </aside>;
  if (editing) return <aside className="cad-dock-panel right-dock ai-dock local-chat" aria-label="AI Chat" data-testid="local-chat"
    onKeyDown={e => e.stopPropagation()}>
    <AgentProfileEditor t={t} initial={editing === 'edit' ? profile : undefined} existing={prefs.profiles} done={saveProfile}/>
  </aside>;
  const instruction = t('Kald cad_attach_window som første Desk2D-værktøj med code ', 'First call cad_attach_window with code ') + code + t('. Kald derefter cad_get_ui_context.', '. Then call cad_get_ui_context.');
  return (
    <aside className="cad-dock-panel right-dock ai-dock local-chat local-conversation" aria-label="AI Chat" data-testid="local-chat"
      onKeyDown={e => { if (e.key === 'Escape' && !busy) p.onClose(); e.stopPropagation(); }}>
      <header className="local-row">
        <strong>✦ AI Chat</strong>
        <button data-testid="local-guide" aria-pressed={guide} disabled={locked} onClick={() => { setNativeFolder(false); setGuide(!guide); setRequest(undefined); setPending(undefined); setError(''); }}>{t('Vis mig','Guide me')}</button>
        <button disabled={locked} onClick={reset}>{t('Ny chat', 'New chat')}</button>
        <button onClick={p.onClose} title={t('Luk og stop', 'Close and stop')} aria-label={t('Luk og stop', 'Close and stop')}>×</button>
      </header>
      <div className="local-row">
        <div className="local-context" title={tab?.fileName}>{tab?.fileName} · {tab?.selectedIds.size ?? 0} {t('markeret', 'selected')}</div>
        <small data-testid="local-install">{!client ? '…' : !client.installed ?
          t('Installér klienten', 'Install client') + ' · ' + (provider === 'antigravity' ? 'agy' : provider) :
          client.loggedIn === true ? t('Logget ind', 'Signed in') : client.loggedIn === false ? t('Kontrollér login', 'Check sign-in') : t('Login tjekkes ved brug', 'Sign-in checked on use')}</small>
      </div>
      <div className="local-row local-client-row">
        <select aria-label={t('AI-klient', 'AI client')} data-testid="local-client" disabled={locked} value={provider}
          onChange={e => { if (provider === e.target.value) return; reset(); setManualModel(false); setClient(undefined); persist({ provider: e.target.value as Provider }); setFolder(null); setWritable(false); }}>
          {Object.entries(clients).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
        <select data-testid="local-model" aria-label="Model" title={model || t('Klientens standardmodel', 'Client default model')}
          value={manualModel ? '__manual__' : model} disabled={locked}
          onChange={e => {
            const value = e.target.value;
            setManualModel(value === '__manual__');
            if (value !== '__manual__') configure({ model: value });
          }}>
          <option value="">{t('Standardmodel', 'Default model')}</option>
          {model && !models.includes(model) && <option value={model}>{model}</option>}
          {models.map(m => <option key={m} value={m}>{m}</option>)}
          <option value="__manual__">{t('Angiv model-ID…', 'Enter model ID…')}</option>
        </select>
      </div>
      {manualModel && <input data-testid="local-model-id" aria-label="Model ID" autoFocus placeholder={t('Skriv model-ID', 'Type model ID')}
        maxLength={100} disabled={locked} value={model} onChange={e => configure({ model: e.target.value })}/>}
      <div className="local-row">
        <select data-testid="local-access" aria-label={t('Adgang','Access')} className={'access-' + (turnAccess ?? actual)} value={turnAccess ?? pending ?? actual} disabled={locked}
          onChange={e => selectLevel(e.target.value as Access)}>
          {levels.map(x => <option key={x} value={x} disabled={guide && x === 'full'}>{accessNames[x]}</option>)}
        </select>
        <button data-testid="local-settings" aria-expanded={settings} disabled={locked} onClick={() => setSettings(!settings)}>{settings ? t('Tilbage','Back') : t('Indstillinger','Settings')}</button>
      </div>
      <div className="local-options">
      {pending ? <div className="agent-notice" data-testid="local-access-confirm">
        <strong>{accessNames[pending]}</strong><p>{pending === 'full' ? fullWarning : webWarning}</p>
        <button onClick={() => { setChatAccess(pending); setPending(undefined); }}>{t('Denne chat','This chat')}</button>
        <button data-testid="local-access-save" onClick={() => { persist({ access: pending }); setChatAccess(undefined); setPending(undefined); }}>{t('Gem som standard','Save default')}</button>
        <button onClick={() => setPending(undefined)}>{t('Annullér','Cancel')}</button>
      </div> : chatAccess && <small>{t('Kun denne chat','This chat only')} · <button disabled={locked} onClick={() => { setNativeFolder(false); setChatAccess(undefined); }}>{accessNames[access]} ↩</button></small>}
      {guide && (chatAccess ?? access) === 'full' && <small>{t('Full Agent er sat på pause i hjælpen.', 'Full Agent is paused in guide mode.')}</small>}
      {(turnAccess ?? actual) === 'full' && !pending && <small className="agent-notice">{fullWarning}</small>}
      {provider === 'antigravity' && actual !== 'full' && <small>{t('Antigravity styrer også selv sine værktøjer. Adgangsniveauet er ikke en netværksspærring.', 'Antigravity also controls its own tools. This level is not a network block.')}</small>}
      {settings && <div className="agent-notice">
        <div className="local-row">
          <button disabled={locked} onClick={() => { setError(''); setStatus(''); setRefresh(n => n + 1); }}>{t('Opdatér', 'Refresh')}</button>
          {client?.installed && <button disabled={locked} onClick={() => void startLogin().catch(e => setError(String(e)))}>Login ↗</button>}
          {provider !== 'antigravity' && <select disabled={locked} value={effort} aria-label={t('Indsats', 'Effort')} onChange={e => configure({ effort: e.target.value })}>
            <option value="">{t('Indsats', 'Effort')}</option>
            {['low', 'medium', 'high', 'xhigh'].map(v => <option key={v}>{v}</option>)}
          </select>}
        </div>
        <button data-testid="local-library" disabled={locked} onClick={() => setLibrary(true)}>{t('Referencebibliotek','Reference library')}</button>
        <button disabled={locked} onClick={() => selectLevel('drawing')}>{t('Nulstil adgang','Reset access')}</button>
        <p>{t('Standard for nye chats','Default for new chats')} · {accessNames[access]}</p>
        <p>{webWarning}</p>
        <p>{t('Eksterne AI-apps, som du forbinder til tegningen, bruger deres egne adgangsindstillinger.', 'External AI apps paired to the drawing retain their own access settings.')}</p>
        {actual !== 'drawing' && <div className="local-row">
          <input type="url" disabled={locked} aria-label="URL" value={url} placeholder="https://… PDF / PNG / JPG" onChange={e => setUrl(e.target.value)}/>
          <button disabled={locked || !url.trim()} onClick={() => void download(url.trim())}>{t('Hent','Fetch')}</button>
        </div>}
      </div>}
      <div className="local-row">
        <select disabled={locked} aria-label={t('Tegneprofil','Drafting profile')} data-testid="local-profile" value={prefs.active} onChange={e => persist({ active: e.target.value })}>
          <option value="">{t('Ingen tegneprofil','No drafting profile')}</option>
          {prefs.profiles.map(item => <option key={item.name}>{item.name}</option>)}
        </select>
        {profile && <button disabled={locked} onClick={() => setEditing('edit')}>{t('Ret','Edit')}</button>}
        <button disabled={locked || prefs.profiles.length >= 40} data-testid="local-new-profile" onClick={() => setEditing('new')}>+ {t('Profil','Profile')}</button>
      </div>
      {profile && <small>{[...profile.standards, profile.layer, profile.units !== 'drawing' && profile.units].filter(Boolean).join(' · ')}</small>}
      {guide && <section className="agent-notice">
        <strong>{t('Hjælp uden redigering','Guidance without edits')}</strong>
        <p>{t('Spørg i chatten, eller prøv en kommando her.','Ask in chat or try a command here.')}</p>
        <div className="local-row"><input data-testid="local-guide-name" aria-label={t('Kommando','Command')} disabled={locked}
          placeholder="CIRCLE" value={command} onChange={e => setCommand(e.target.value)} />
          {(['point','prepare','demo'] as const).map((mode,i) => <button key={mode} disabled={locked} data-testid={'local-guide-'+mode}
            onClick={() => void showCommand(mode).catch(e => setError(String(e)))}>{[t('Peg','Point'),'CLI','Demo'][i]}</button>)}
        </div>
      </section>}
      <div className="local-row">
        <button disabled={locked} onClick={() => void chooseFolder().catch(e => setError(String(e)))}>{t('Vælg mappe', 'Pick folder')}</button>
        <button disabled={locked || guide || !!pending || !!request} onClick={() => submit(true)} data-testid="local-share">{t('Del tegning med agent', 'Share with agent')}</button>
      </div>
      {folder && <div className="local-scope">{folder}
        <button disabled={locked} onClick={() => { setFolder(null); setWritable(false); setNativeFolder(false); }} aria-label={t('Fjern mappe', 'Remove folder')}>×</button>
        <label><input disabled={locked} type="checkbox" checked={writable} onChange={e => { setWritable(e.target.checked); setNativeFolder(false); }} />
          {t('Tillad nye filer i mappen', 'Allow new files in folder')}</label>
        {writable && actual === 'full' && <label><input disabled={locked} type="checkbox" checked={nativeFolder} onChange={e => setNativeFolder(e.target.checked)}/>
          {t('Giv også klientens egne værktøjer adgang til mappen. De kan ændre og slette filer.', 'Also allow client tools in this folder. They may change or delete files.')}</label>}
      </div>}
      </div>
      <div className="local-log" ref={log} role="log">
        {!messages.length && !busy && <>
          <p>{t('Klienten kører på din computer. Din AI-udbyder kan modtage beskeder, billeder og tegningsdata. Brug din egen konto.', 'The client runs on your computer. Your AI provider can receive messages, images and drawing data. Use your own account.')}</p>
          {(guide ? [t('Vis mig, hvordan jeg tegner en cirkel','Show me how to draw a circle'), t('Peg på knappen til målsætning','Point to the dimension button')] :
            [t('Kontrollér tegningen før laserskæring', 'Check this drawing for laser cutting'),
            t('Målsæt de markerede emner', 'Dimension the selected parts'),
            t('Tegn efter billedet. Jeg tilføjer mål bagefter.', 'Trace the image. I will add dimensions later.')]).map(q =>
              <button key={q} onClick={() => setQuestion(q)}>{q}</button>)}
        </>}
        {groupActivity(messages).map((m, i) => Array.isArray(m) ? <details className="local-activity" key={i}>
          <summary>{t('Aktivitet', 'Activity')} ({m.length})</summary>
          {m.map((text, index) => <div data-role="action" key={index}>{text}</div>)}
        </details> : <div data-role={m.role} key={i}>{m.role === 'agent' ? <AgentMessage text={m.text.replace(/\[REQUEST_(WEB|FULL)\]/g, '')}
          attach={actual === 'drawing' || locked || pending || request ? undefined : url => void download(url)}
          open={url => void p.invoke('local_open_source', { url }).catch(e => setError(String(e)))}/> : m.text}</div>)}
        {missingSource && !locked && <button onClick={() => setQuestion(t('Vis de direkte kildelinks til dit sidste svar, med udgave og dato.', 'Show the direct source links for the last answer, with edition and date.'))}>
          {t('Ingen kildelinks i svaret. Bed om kilder →','No source links in reply. Ask for sources →')}</button>}
        {code && <>
          <p>{t('Indsæt i din tilsluttede AI-app. Engangskoden giver adgang til at ændre tegningen.', 'Paste into your connected AI app. The one-time code allows drawing edits.')}</p>
          <textarea data-testid="local-code" readOnly value={instruction} rows={5} onFocus={e => e.target.select()} />
          <button onClick={() => void navigator.clipboard.writeText(instruction).then(() => setStatus(t('Kopieret', 'Copied'))).catch(() => setError('Ctrl+C'))}>{t('Kopiér', 'Copy')}</button>
        </>}
      </div>
      {suggested && !pending && !request && <button onClick={() => { setQuestion(retry); setRequest(suggested); }}>
        {t('Prøv igen med ','Retry with ')}{accessNames[suggested]}…</button>}
      {request && !locked && <section className="agent-notice" data-testid="local-escalate">
        <strong>{t('Brug ','Use ')}{accessNames[request]}?</strong>
        <p>{request === 'full' ? fullWarning : webWarning}</p>
        <button data-testid="local-once" onClick={() => submit(false,request)}>{t('Kun én gang','Allow once')}</button>
        <button onClick={() => submit(false,request,'chat')}>{t('Denne chat','This chat')}</button>
        <button onClick={() => submit(false,request,'always')}>{t('Gem og send','Save & send')}</button>
        <button onClick={() => submit(false,actual)}>{t('Fortsæt med ','Continue with ')}{accessNames[actual]}</button>
        <button onClick={() => setRequest(undefined)}>{t('Annullér','Cancel')}</button>
      </section>}
      {permission && <div role="alert">{t('Tillad én gang?', 'Allow once?')} {permission}
        <button onClick={() => permit(false)}>{t('Afvis', 'Deny')}</button>
        <button onClick={() => permit(true)}>{t('Tillad', 'Allow')}</button></div>}
      {error && <div role="alert">{error}</div>}
      {warning && !busy && <div className="agent-notice" role="alert" data-testid="local-layout-warning">
        {warning === 'issues'
          ? t('Agenten fandt problemer med layoutet. Kontrollér tekst og mål.', 'The agent reported layout issues. Check text and dimensions.')
          : t('Visuel kontrol mangler. Tekst og mål kan overlappe.', 'Visual review missing. Text and dimensions may overlap.')}
        <button disabled={locked || !!question.trim() || !!pending || !!request} onClick={() => setQuestion(t(
          'Kontrollér layoutet visuelt for overlap mellem tekst, mål og konturer. Vis mig problemerne uden at ændre tegningen.',
          'Visually inspect the layout for overlaps between text, dimensions and outlines. Report issues without changing the drawing.'
        ))}>{t('Forbered kontrol', 'Prepare review')}</button>
      </div>}
      {status && <small role="status">{steps > 0 && busy ? steps + ' · ' : ''}{status}</small>}
      {image && <button className="local-attachment" disabled={locked} onClick={() => setImage(undefined)}><img height="44" src={'data:image/png;base64,' + image} alt="" /> {t('Fjern billede', 'Remove image')} ×</button>}
      {reference && <details className="agent-notice" open><summary>{t('Tekst sendes én gang','Text shared once')} · {reference.length} {t('tegn','characters')}</summary>
        <small>{t('Kontrollér uddraget før afsendelse. PDF-tabeller og symboler kan mangle.', 'Review before sending. PDF tables and symbols may be missing.')}</small>
        <textarea value={reference} rows={5} maxLength={12500} onChange={e => setReference(e.target.value)}/>
        <button onClick={() => setReference('')}>{t('Fjern','Remove')}</button></details>}
      {!busy && <textarea data-testid="local-message" rows={image || warning ? 2 : 3} maxLength={14000} value={question} onChange={e => { setRequest(undefined); setQuestion(e.target.value); }}
        onPaste={pasteImage}
        placeholder={t('Skriv en besked, eller indsæt et skærmklip (Ctrl+V)', 'Type a message or paste a screenshot (Ctrl+V)')}
        onKeyDown={e => { if (!pending && !request && e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(false); } }} />}
      <div className="local-row">
        <label className="local-image">{t('Billede', 'Image')} +
          <input type="file" accept="image/png,image/jpeg,image/webp" disabled={locked} onChange={e => {
            const file = e.target.files?.[0]; e.target.value = '';
            if (file) void attachImage(file);
          }} />
        </label>
        <label className="local-image" title="PDF, TXT, MD, CSV">PDF +
          <input type="file" data-testid="local-reference" accept=".pdf,.txt,.md,.csv" disabled={locked} onChange={e => {
            const file = e.target.files?.[0]; e.target.value = ''; if (!file) return;
            setReference(''); setLoading(true); setError('');
            void handleReference(file).catch(e => setError(String(e))).finally(() => setLoading(false));
          }}/>
        </label>
        <button disabled={locked || guide || edit !== tab?.tabId + '/' + tab?.editRevision} onClick={() => { p.onUndo(); setEdit(''); }}>{t('Fortryd', 'Undo')}</button>
        {busy ? <button className="local-primary" data-testid="local-stop" onClick={() => void session.current?.stop()}>Stop</button> :
          <button className="local-primary" data-testid="local-send" disabled={locked || !!pending || !!request || !client?.installed || !question.trim()} onClick={() => submit(false)}>{t('Send', 'Send')} ↵</button>}
      </div>
      <footer className="local-row">
        <button onClick={p.onConnect}>{t('Forbind ekstern AI', 'Connect external AI')} ↗</button>
        {p.onLegacy && <button disabled={locked} onClick={p.onLegacy}>API / Voice</button>}
      </footer>
    </aside>
  );
}
