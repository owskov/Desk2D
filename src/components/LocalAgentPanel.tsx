import { progress as trackActivity } from '@core/progressMetrics';
import { useFieldHistory } from './useFieldHistory';
import React, { useEffect, useRef, useState } from 'react';
import { buildPrompt, imageOnlyMessage, startLocalSession, type Bridge, type Provider } from '../libs/agent/localSession';
import type { DesktopInvoke } from '../libs/agent/desktopMcpHost';
import { currentProfile, levels, PREFERENCE_KEY, readPreferences, suggestAccess, type Access, type AgentPreferences, type DraftProfile } from '../libs/agent/agentPreferences';
import { suggestedFolder } from '../libs/agent/folderSuggestion';
import { AgentProfileEditor } from './AgentProfileEditor';
import { AgentLibrary, referenceText } from './AgentLibrary';
import { AgentDrawingPicker, type ChatDrawing } from './AgentDrawingPicker';
import { AgentMessage } from './AgentMessage';
import { extractClipboardImageFiles } from '../libs/core/feedbackClipboard';
import type { LayoutWarning } from '../libs/agent/layoutReview';
import { AgentProgress, type Reveal } from './AgentProgress';
import { additions, advance, beginActivity, revealDuration, type ActivityState } from '../libs/agent/agentProgress';
import { normalizeAppLanguage, trBi } from '@core/i18n';
import { suggestGuideCommands } from '@core/aliasOps';
import './LocalAgentPanel.css';
import { useUiI18n } from './UiLanguageContext';

interface Props {
  lang: string;
  drawings: ChatDrawing[];
  version: string;
  bridge: Bridge;
  workerDisplay: React.MutableRefObject<Pick<Bridge, 'applyDocument' | 'onActivity'> | null>;
  invoke: DesktopInvoke;
  hidden: boolean;
  onOpen(): void;
  canvas: React.RefObject<HTMLCanvasElement | null>;
  theme: 'dark' | 'light';
  onClose(): void;
  onConnect(): void;
  onUndo(): void;
  onCancelCommand?: () => void;
  onLegacy?: () => void;
}

const clients = { codex: 'Codex', claude: 'Claude Code', antigravity: 'Antigravity' };
const setupLinks = {
  codex: 'https://developers.openai.com/codex/cli/',
  claude: 'https://code.claude.com/docs/en/setup',
  antigravity: 'https://antigravity.google/docs/cli',
};
interface Client { installed: boolean; loggedIn?: boolean; models?: string[] }
interface ChatImage { png: string; name: string; width: number; height: number }
interface Message { role: 'user' | 'agent' | 'action'; text: string; attachment?: ChatImage; drawing?: string }
interface Conversation {
  messages: Message[];
  progress?: ActivityState;
  missingSource: boolean;
  retry: string;
  error: string;
}
interface Draft { question: string; image?: ChatImage; reference: string; edit: string }
interface ClientWorkspace {
  conversations: Map<ConversationKey, Conversation>;
  drafts: Map<string, Draft>;
  members?: Set<string>;
  origin?: string;
}
const shared = Symbol('shared conversation');
type ConversationKey = string | typeof shared;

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

async function scaleImage(file: File): Promise<ChatImage> {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 20000000)
    throw new Error('PNG / JPG / WebP · max 20 MB');
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement('canvas');
  const scale = Math.min(1, 1100 / Math.max(bitmap.width, bitmap.height));
  canvas.width = Math.max(1, Math.round(scale * bitmap.width));
  canvas.height = Math.max(1, Math.round(scale * bitmap.height));
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return {
    png: canvas.toDataURL('image/png').split(',')[1],
    name: file.name,
    width: canvas.width,
    height: canvas.height,
  };
}

function ImageAttachment({ image, locked, remove, t }: {
  image: ChatImage;
  locked: boolean;
  remove: () => void;
  t: (da: string, en: string) => string;
}) {
  const preview = useRef<HTMLDialogElement>(null);
  const [zoom, setZoom] = useState(false);
  const src = 'data:image/png;base64,' + image.png;
  const size = image.width + ' × ' + image.height + ' px';
  const name = image.name || t('Indsat billede', 'Pasted image');
  const label = t('Vis billede', 'View image');
  return <>
    <div className="local-attachment">
      <button className="local-thumbnail" type="button" aria-haspopup="dialog"
        title={label + ' · ' + name} onClick={() => preview.current?.showModal()}>
        <img height="44" src={src} alt="" />
        <span><bdi>{name}</bdi><small>{label} · {size}</small></span>
      </button>
      <button type="button" disabled={locked} onClick={remove} data-testid="local-remove-image">
        {t('Fjern billede', 'Remove image')} ×
      </button>
    </div>
    <dialog className="local-image-preview" ref={preview} aria-label={name}
      onKeyDown={e => e.stopPropagation()} onClose={() => setZoom(false)}>
      <div className="local-row">
        <strong><bdi>{name}</bdi></strong>
        <span>{size}</span>
        <button type="button" onClick={() => setZoom(!zoom)}>{zoom ? t('Tilpas', 'Fit') : '100 %'}</button>
        <button type="button" className="local-primary" onClick={() => preview.current?.close()}>
          {t('Tilbage til chat', 'Back to chat')}
        </button>
      </div>
      <div className="local-preview-scroll" tabIndex={0}>
        <img className={zoom ? 'actual-size' : ''} src={src} alt={name} />
      </div>
    </dialog>
  </>;
}

export default function LocalAgentPanel(p: Props) {
  const { tr } = useUiI18n();
  const t = (da: string, en: string) => trBi(en, da, normalizeAppLanguage(p.lang));
  const [prefs, setPrefs] = useState(readPreferences);
  const { provider, access } = prefs;
  const profile = currentProfile(prefs);
  const [editing, setEditing] = useState<'new' | 'edit'>();
  const [guide, setGuide] = useState(false);
  const [guideError, setGuideError] = useState('');
  const [guideOptions, setGuideOptions] = useState<{ name: string; label: string; mode: 'demo' | 'prepare' | 'point' }[]>([]);
  const guideInput = useRef<HTMLInputElement>(null);
  const guideVersion = useRef(0);
  const clearGuide = () => {
    guideVersion.current++;
    setGuideError('');
    setGuideOptions([]);
    void import('./AgentGuide').then(m => m.dismissCommandGuide());
  };
  const [command, setCommand] = useState('');
  const [request, setRequest] = useState<Access>();
  const [library, setLibrary] = useState(false);
  const [url, setUrl] = useState('');
  const [reference, setReference] = useState('');
  const [reviewing, setReviewing] = useState(false);
  const excerptSummary = useRef<HTMLElement>(null);
  const finishReview = () => {
    setReviewing(false);
    excerptSummary.current?.focus();
  };
  const [settings, setSettings] = useState(false);
  const [turnAccess, setTurnAccess] = useState<Access>();
  const [chatAccess, setChatAccess] = useState<Access>();
  const [pending, setPending] = useState<Access>();
  const [retry, setRetry] = useState('');
  const actual = guide && (chatAccess ?? access) === 'full' ? 'drawing' : chatAccess ?? access;
  const accessNames = { drawing: t('Kun Desk2D','Desk2D Only'), web: 'Desk2D + Web', full: t('Fuld agentadgang', 'Full Agent') };
  const fullWarning = t('Fuld agentadgang tillader scripts, filer og integrationer efter klientens egne tilladelser, også uden for delte mapper. Brug kun betroede klienter og værktøjer.',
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
  const [sharing, setSharing] = useState(false);
  const [checking, setChecking] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const checkClient = () => {
    setError(''); setStatus(''); setChecking(true); setRefresh(n => n + 1);
  };
  const [manualModel, setManualModel] = useState(false);
  const { model, effort } = prefs.models[provider] ?? { model: '', effort: '' };
  const models = client?.models ?? [];
  const configure = (next: { model?: string; effort?: string }) =>
    persist({ models: { ...prefs.models, [provider]: { model, effort, ...next } } });
  const [image, setImage] = useState<ChatImage>();
  const [loading, setLoading] = useState(false);
  const [question, setQuestion] = useState('');
  const questionHistory = useFieldHistory(question, value => {
    setRequest(undefined); setQuestion(value); setStatus('');
  });
  const commandHistory = useFieldHistory(command, value => {
    clearGuide(); setCommand(value);
  });
  const [folderRequest, setFolderRequest] = useState<{
    path: string; level: Access; remember?: 'chat' | 'always';
  }>();
  const [folder, setFolder] = useState<string | null>(null);
  const [writable, setWritable] = useState(false);
  const [nativeFolder, setNativeFolder] = useState(false);
  const [error, setError] = useState('');
  const [messages, setMessages] = useState<Message[]>([]);
  const [busy, setBusy] = useState(false);
  const [permission, setPermission] = useState('');
  const [code, setCode] = useState('');
  // Render transient notices in the current language, even after a live switch.
  const [notice, setStatus] = useState<'' | [string, string]>('');
  const status = notice && t(...notice);
  const playback = prefs.playback ?? 'live';
  const [progress, setProgress] = useState<ActivityState>();
  const [reveal, setReveal] = useState<Reveal>();
  const skip = React.useCallback(() => setReveal(undefined), []);
  const stopping = useRef(false);
  const signal = (event: Parameters<typeof advance>[1]) => {
    const now = performance.now();
    setProgress(prev => prev && advance(prev, event, now));
  };
  const [missingSource, warnSource] = useState(false);
  const [edit, setEdit] = useState('');
  const [reviews, setReviews] = useState(new Map<string, { revision: number; warning: LayoutWarning }>());
  const session = useRef<ReturnType<typeof startLocalSession> | null>(null);
  const log = useRef<HTMLDivElement>(null);
  const tab = p.bridge.getActiveTab();
  const review = tab && reviews.get(tab.tabId);
  const warning = review && review.revision === tab?.editRevision ? review.warning : undefined;
  const context = useRef(tab?.tabId);
  // One shared conversation plus each tab’s own history. Keep grants and drafts out of shared state.
  const [members, setMembers] = useState<Set<string>>();
  const paused = members?.size === 0;
  const isShared = paused || (!!tab && members?.has(tab.tabId));
  const key = isShared ? shared : tab?.tabId;
  const displayed = useRef<ConversationKey | undefined>(key);
  // A change of client must never send another provider's history or attachments.
  const inactiveClients = useRef(new Map<Provider, ClientWorkspace>());
  const conversations = useRef(new Map<ConversationKey, Conversation>());
  const origin = useRef<string | undefined>(undefined);
  const snapshot = () => ({ messages, progress, missingSource, retry, error });
  const applyMembers = (ids?: Set<string>) => {
    if (!tab || busy || loading) return;
    if (ids && !members) conversations.current.set(shared, snapshot());
    if (!ids && members) {
      // Keep the latest shared conversation on the originating tab, where possible.
      const owner = origin.current;
      if (owner && p.bridge.getTab(owner) && (paused || members.has(owner))) {
        const chat = displayed.current === shared ? snapshot() : conversations.current.get(shared);
        if (chat) conversations.current.set(owner, chat);
      }
    }
    if (!members) origin.current = tab.tabId;
    setMembers(ids);
  };
  // Unsent material stays in memory with its drawing. Never restore folder grants or chat access.
  const drafts = useRef(new Map<string, Draft>());
  const sameDrawing = () => p.bridge.getActiveTab()?.tabId === tab?.tabId;
  const locked = busy || loading;
  const attachImage = async (file: File) => {
    if (locked) return;
    setLoading(true);
    setError('');
    setRequest(undefined);
    try {
      const attachment = await scaleImage(file);
      if (sameDrawing()) setImage(attachment);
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
    questionHistory.reset();
    commandHistory.reset(command);
    // A worker can open a tab and submit geometry before React paints that tab.
    // The revision guard below invalidates only a reveal from a different drawing.
    setFolderRequest(undefined);
    setProgress(undefined);
    setSettings(false);
    warnSource(false); setNativeFolder(false); setLibrary(false); setUrl(''); setReviewing(false); setReference(''); setChatAccess(undefined); setPending(undefined); setRequest(undefined); setRetry('');
    setImage(undefined); setMessages([]); setQuestion(''); setStatus(''); setError(''); setEdit(''); setGuideError('');
  };
  const switchClient = (next: Provider) => {
    if (next === provider || locked) return;
    if (key) conversations.current.set(key, snapshot());
    if (tab) drafts.current.set(tab.tabId, { question, image, reference, edit });
    inactiveClients.current.set(provider, {
      conversations: conversations.current, drafts: drafts.current, members, origin: origin.current,
    });
    const target = inactiveClients.current.get(next);
    inactiveClients.current.delete(next);
    conversations.current = target?.conversations ?? new Map();
    drafts.current = target?.drafts ?? new Map();
    origin.current = target?.origin;
    setMembers(target?.members);
    // The layout effect restores the new client's drawing before the next paint.
    displayed.current = undefined;
    context.current = undefined;
    reset();
    setManualModel(false); setClient(undefined); setChecking(false);
    setFolder(null); setWritable(false);
    persist({ provider: next });
  };
  React.useLayoutEffect(() => {
    if (busy) return; // Finish the in-flight response in the conversation that sent it.
    const exists = (id: string) => !!p.bridge.getTab(id);
    for (const saved of inactiveClients.current.values()) {
      if (saved.members?.size) {
        for (const id of saved.members) if (!exists(id)) saved.members.delete(id);
        if (!saved.members.size) saved.members = undefined;
      }
      for (const id of saved.drafts.keys()) if (!exists(id)) saved.drafts.delete(id);
      for (const id of saved.conversations.keys()) {
        if (id === shared ? !saved.members : !exists(id)) saved.conversations.delete(id);
      }
    }
    for (const id of drafts.current.keys()) if (!exists(id)) drafts.current.delete(id);
    for (const id of conversations.current.keys()) {
      if (id === shared ? !members : !exists(id)) conversations.current.delete(id);
    }
    if (members?.size && [...members].some(id => !exists(id))) {
      const remaining = new Set([...members].filter(exists));
      setMembers(remaining.size ? remaining : undefined);
    }
    const previous = context.current;
    const previousKey = displayed.current;
    if (previous === tab?.tabId && previousKey === key) return;
    if (previous && exists(previous)) {
      drafts.current.set(previous, { question, image, reference, edit });
    }
    if (previousKey && (previousKey === shared ? members : exists(previousKey))) {
      conversations.current.set(previousKey, snapshot());
    }
    setEditing(undefined);
    context.current = tab?.tabId;
    displayed.current = key;
    setFolder(null); setWritable(false); reset();
    const draft = tab && drafts.current.get(tab.tabId);
    if (tab && draft) {
      drafts.current.delete(tab.tabId);
      setQuestion(draft.question); setImage(draft.image); setReference(draft.reference); setEdit(draft.edit);
    }
    const chat = key && conversations.current.get(key);
    if (key && chat) {
      conversations.current.delete(key);
      setMessages(chat.messages); setProgress(chat.progress); warnSource(chat.missingSource);
      setRetry(chat.retry); setError(chat.error);
    }
  }, [busy, tab?.tabId, key, members, p.drawings.length, provider]);
  useEffect(() => {
    const stop = () => { void session.current?.stop(); };
    window.addEventListener('pagehide', stop);
    return () => { window.removeEventListener('pagehide', stop); stop(); };
  }, []);
  useEffect(() => {
    if (p.hidden) return;
    let live = true;
    if (!checking) setClient(undefined);
    void p.invoke('local_clients', { provider }).then(data => {
      if (!live) return;
      const result = data as Client;
      setClient(result);
      if (checking) setStatus(result.installed ? ['Klienten blev fundet.', 'Client found.'] :
        ['Klienten blev ikke fundet. Genstart Desk2D efter installation.', 'Client still missing. Restart Desk2D after installation.']);
    }).catch(() => {
      if (live) { setClient({ installed: false }); setError(t('Klienten kunne ikke kontrolleres.', 'Could not check the client.')); }
    }).finally(() => { if (live) setChecking(false); });
    return () => { live = false; };
  }, [p.hidden, provider, refresh]);
  // The composer stays outside the single scrolling surface. Bring each new
  // decision into view without scrolling the entire workspace.
  React.useLayoutEffect(() => {
    const pane = log.current;
    if (!pane) return;
    if (!busy && (pending || settings || guideError)) pane.scrollTop = 0;
    else if (messages.length || code || error || request || permission || image || reference || busy)
      pane.scrollTop = pane.scrollHeight;
    else pane.scrollTop = 0;
  }, [messages, code, error, busy, p.hidden, pending, settings, guideError, request, permission, image, !!reference, editing, library]);
  useEffect(() => {
    if (!guideError || guideOptions.length) return;
    const clearWarning = () => setGuideError('');
    document.addEventListener('desk2d:cli-idle', clearWarning);
    return () => document.removeEventListener('desk2d:cli-idle', clearWarning);
  }, [guideError, guideOptions.length]);
  // Suggestions and validation messages are generated in the language of the original query.
  useEffect(() => {
    setGuideError('');
    setGuideOptions([]);
  }, [p.lang]);
  useEffect(() => {
    if (!guide || p.hidden) return;
    return () => {
      guideVersion.current++;
      void import('./AgentGuide').then(m => m.dismissCommandGuide());
    };
  }, [guide, p.hidden, p.lang]);
  useEffect(() => {
    if (!guide || p.hidden) return;
    // The sample drawing has no link to either tab. Keep it visible when the
    // user opens a blank drawing to practice, but retire command preparation.
    guideVersion.current++;
    void import('./AgentGuide').then(m => m.onGuideDrawingChanged());
  }, [tab?.tabId]);

  const add = (role: Message['role'], text: string, attachment?: ChatImage) => {
    setMessages(list => {
      const last = list[list.length - 1];
      if (last?.role === role && role === 'agent') {
        return [...list.slice(0, -1), { role, text: last.text + (provider === 'antigravity' ? '' : '\n\n') + text }];
      }
      if (last?.role === 'action' && last.text === text) return list;
      // Keep only the most recent image in memory, never in the prompt history.
      const recent = list.slice(-99);
      return [...(attachment ? recent.map(m => m.attachment ? { ...m, attachment: undefined } : m) : recent), { role, text, attachment, drawing: role === 'user' ? tab?.fileName : undefined }];
    });
  };
  // A standalone MCP client owns the prompt and cancellation. Its visible worker
  // can report individual tool runs, but cannot infer where a user turn starts or ends.
  const [worker, setWorker] = useState<ActivityState>();
  const applyWithDisplay = (req: Parameters<Bridge['applyDocument']>[0], external: boolean) => {
    const added = additions(req.baseDoc, req.nextDoc);
    const result = p.bridge.applyDocument({
      ...req, followIds: prefs.follow && playback !== 'silent' ? new Set(added.map(e => e.id)) : undefined,
    });
    if (result.applied) {
      if (!external) signal({ kind: 'edit', added: added.length });
      const current = p.bridge.getActiveTab();
      const duration = revealDuration(playback, added.length, req.nextDoc,
        window.matchMedia('(prefers-reduced-motion: reduce)').matches);
      setReveal(duration && (external || !stopping.current) && current?.tabId === req.tabId &&
        result.committedRevision === current.editRevision
        ? { tabId: req.tabId, revision: current.editRevision, doc: current.doc, added, duration } : undefined);
    }
    return result;
  };
  React.useLayoutEffect(() => {
    const ref = p.workerDisplay;
    ref.current = {
      applyDocument: req => busy ? p.bridge.applyDocument(req) : applyWithDisplay(req, true),
      onActivity(event) {
        if (busy || playback === 'silent') return;
        const now = performance.now();
        setWorker(prev => {
          if (event.kind === 'tool') return advance(beginActivity(now), event, now);
          if (!prev) return prev;
          return advance(prev, event.kind === 'result'
            ? { kind: 'end', outcome: event.ok ? 'done' : 'error' } : event, now);
        });
      },
    };
    return () => { ref.current = null; };
  });
  const canSend = !paused && !checking && !!client?.installed && !!(question.trim() || image);
  // A path typed in the message can authorize a single MCP turn only after confirmation.
  const submit = (share: boolean, granted?: Access, remember?: 'chat' | 'always',
    once?: { path: string; writable: boolean } | null) => {
    if (paused || !sameDrawing() || locked || session.current || !tab || (!share && !canSend)) return;
    const level = granted ?? actual;
    if (pending || (guide && level === 'full')) return;
    if (!share && !granted) {
      const wanted = suggestAccess(question, actual);
      if (wanted && !(guide && wanted === 'full')) { setRequest(wanted); return; }
    }
    if (!guide && !share && once === undefined) {
      const path = suggestedFolder(question);
      if (path && path !== folder) {
        setRequest(undefined);
        setError('');
        setFolderRequest({ path, level, remember });
        return;
      }
    }
    const turnFolder = once === undefined ? folder : once?.path ?? null;
    const turnWritable = once === undefined ? writable : !!once?.writable;
    setFolderRequest(undefined);
    let usedWeb = false;
    let answer = '';
    warnSource(false);
    setTurnAccess(share ? undefined : level);
    setRequest(undefined); setPending(undefined); setRetry('');
    if (remember === 'chat') setChatAccess(level);
    if (remember === 'always') { setChatAccess(undefined); persist({ access: level }); }
    stopping.current = false;
    setWorker(undefined);
    skip(); setProgress(beginActivity(performance.now()));
    setError(''); setBusy(true); setSharing(share); setStatus('');
    setSettings(false);
    if (!share) {
      if (granted && !remember && level !== actual) add('action', accessNames[level] + ' · ' + t('kun dette svar', 'this turn only'));
      trackActivity('chat');
      add('user', (image ? '▧ ' : '') + (question.trim() || t('Billede', 'Image')), image);
      questionHistory.reset();
      setImage(undefined); setReference(''); setQuestion('');
    }
    setNativeFolder(false);
    const history = messages.filter(m => m.role !== 'action').map(m => m.role + ': ' + m.text);
    session.current = startLocalSession({
      invoke: p.invoke, version: p.version, folder: turnFolder, writable: turnWritable,
      onSetupFailure() {
        // No prompt was delivered. Restore the complete draft for correction.
        if (share) return;
        setMessages(messages); setQuestion(question); setImage(image); setReference(reference);
      },
      bridge: {
        ...p.bridge,
        onActivity: signal,
        applyDocument: (req) => applyWithDisplay(req, false),
        onLayoutReview(id, revision, warning) {
          signal({ kind: 'review', value: warning ?? 'clear' });
          setReviews(previous => {
            const next = new Map(previous);
            if (warning) next.set(id, { revision, warning });
            else next.delete(id);
            return next;
          });
        },
      },
      profile,
      turn: share ? null : { provider, access: level, guide, nativeFolder: once === undefined && level === 'full' && nativeFolder && !!folder && writable, model: model.trim(), effort, image: image?.png ?? null,
        prompt: buildPrompt(question.trim() || imageOnlyMessage(p.lang), history, turnFolder, turnWritable, level, profile, guide, reference,
          !tab.mutationBlockReason && tab.doc.activeSpace === 'model' && !tab.doc.entities.length && !tab.selectedIds.size
            ? tab.doc.settings.units : undefined, playback) },
      event(kind, data) {
        switch (kind) {
          case 'opened':
            // A new document created by this turn receives its result as well.
            if (isShared) setMembers(ids => new Set(ids).add(data));
            else {
              if (context.current) conversations.current.set(context.current, snapshot());
              displayed.current = data;
            }
            context.current = data; setEdit(''); break;
          case 'edit': setEdit(data); break;
          case 'text': signal({ kind: 'phase', name: 'reply' }); answer += data; add('agent', data); break;
          case 'action':
            if (/^(Codex|Claude|Antigravity) · Web/.test(data)) {
              usedWeb = true; signal({ kind: 'phase', name: 'web' });
            }
            if (!/^cad_\w+…$/.test(data)) add('action', data);
            break;
          case 'permission': signal({ kind: 'phase', name: 'permit' }); setPermission(data); break;
          case 'code': signal({ kind: 'phase', name: 'pairing' }); setCode(data); break;
          case 'paired': signal({ kind: 'phase', name: share ? 'paired' : 'thinking' }); setCode(''); setStatus(''); break;
          case 'end':
            signal({ kind: 'end', outcome: data ? 'error' : stopping.current ? 'stopped' : 'done' });
            if (data || stopping.current) skip();
            session.current = null;
            setTurnAccess(undefined);
            warnSource(usedWeb && !data && !/https?:\/\//i.test(answer));
            if (!data && !share && !stopping.current) setRetry(question.trim());
            setBusy(false); setSharing(false); setPermission(''); setCode(''); setError(data); setStatus('');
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
        const attachment = await scaleImage(new File([bytes], new URL(target).hostname, { type }));
        if (sameDrawing()) setImage(attachment);
      }
      if (!sameDrawing()) return;
      setUrl(''); setSettings(false);
    } catch (e) { setError(String(e)); }
    finally { setLoading(false); }
  };
  const showCommand = async (mode: 'demo' | 'prepare' | 'point', query = command) => {
    const version = ++guideVersion.current;
    const [{ resolveGuideCommand, COMMAND_CATALOG, localizeCommandMeta }, { dismissCommandGuide }] = await Promise.all([
      import('../libs/core/commands'), import('./AgentGuide'),
    ]);
    const current = () => version === guideVersion.current && !session.current && sameDrawing();
    if (!current()) return;
    dismissCommandGuide();
    setGuideError('');
    setGuideOptions([]);
    const input = query.trim().toUpperCase();
    const locale = normalizeAppLanguage(p.lang);
    const name = resolveGuideCommand(input, locale);
    if (!name || !p.bridge.guideCommand) {
      const matches = input ? suggestGuideCommands(input, locale) : [];
      const choices = matches.length ? matches : ['DIMLINEAR', 'CIRCLE', 'TRIM'];
      setGuideError(matches.length ? t('Mente du en af disse?', 'Did you mean one of these?')
        : t('Prøv et værktøjsnavn, fx vandret mål, eller vælg et eksempel.', 'Try a tool name such as horizontal dimension, or choose an example.'));
      setGuideOptions(choices.map(n => {
        const meta = COMMAND_CATALOG.find(c => c.name === n);
        return { name: n, mode, label: meta ? localizeCommandMeta(meta, locale).label : n };
      }));
      return;
    }
    try { await p.bridge.guideCommand(name, mode, current); }
    catch (e) { if (current()) setGuideError(e instanceof Error ? e.message : String(e)); }
  };
  const chooseFolder = async () => {
    const path = await p.invoke('local_folder') as string | null;
    if (path && sameDrawing()) { setFolder(path); setWritable(false); setNativeFolder(false); }
  };
  const startLogin = async () => {
    await p.invoke('local_login', { provider });
    setStatus(['Fuldfør login i klienten og tryk Opdatér.', 'Sign in with the client, then click Refresh.']);
  };
  const permit = (allow: boolean) => { signal({ kind: 'phase', name: 'thinking' }); setPermission(''); void session.current?.permit(allow); };
  const stop = () => {
    stopping.current = true;
    skip(); signal({ kind: 'phase', name: 'stopping' });
    void session.current?.stop();
  };
  useEffect(() => {
    if (!sharing || p.hidden) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation(); event.preventDefault(); stop();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [sharing, p.hidden]);
  // Keep the overlay aligned with the canvas during playback.
  const camera = tab?.doc.camera;
  const aligned = React.useMemo(() => reveal && camera && camera !== reveal.doc.camera
    ? { ...reveal, doc: { ...reveal.doc, camera } } : reveal, [reveal, camera]);
  const validReveal = aligned && tab?.tabId === aligned.tabId && tab.editRevision === aligned.revision &&
    tab.doc.entities === aligned.doc.entities && !tab.mutationBlockReason ? aligned : undefined;
  React.useLayoutEffect(() => { if (reveal && !validReveal) skip(); }, [reveal, validReveal, skip]);
  const activity = worker && (worker.end === undefined || validReveal)
    ? <AgentProgress state={worker} reveal={validReveal} t={t} hidden silent={false} theme={p.theme}
        viewport={p.canvas.current?.parentElement} open={p.onConnect} skip={skip}/>
    : progress && <AgentProgress state={progress} reveal={validReveal} t={t}
    hidden={p.hidden} silent={playback === 'silent'} theme={p.theme} viewport={p.canvas.current?.parentElement}
    open={p.onOpen} skip={skip} stop={stop} permission={permission} permit={permit}/>;
  if (p.hidden) return activity ?? null;
  const runningTab = busy && context.current && context.current !== tab?.tabId ? p.bridge.getTab(context.current) : null;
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
  if (folderRequest) {
    const { path, level, remember } = folderRequest;
    const cancel = () => { setFolderRequest(undefined); setError(''); };
    const pick = async () => {
      setLoading(true);
      try {
        const picked = await p.invoke('local_folder') as string | null;
        if (picked && sameDrawing()) setFolderRequest(prev => prev && { ...prev, path: picked });
      } catch (e) { if (sameDrawing()) setError(String(e)); }
      finally { setLoading(false); }
    };
    return <aside className="cad-dock-panel right-dock ai-dock local-chat" aria-label={tr("AI Chat")} data-testid="local-chat"
      onKeyDown={e => { if (e.key === 'Escape') cancel(); e.stopPropagation(); }}>
      <header className="local-row"><strong>{tr("✦ AI Chat")}</strong><small>{accessNames[level]}</small>
        <button autoFocus onClick={cancel} disabled={loading}>{t('Tilbage', 'Back')}</button>
      </header>
      <section data-testid="local-folder-request" className="local-folder-request">
        <strong>{t('Del mappe til denne opgave?', 'Share folder for this task?')}</strong>
        <span>{t('Desk2D skal have adgang til mappen for at behandle tegningerne.', 'Desk2D needs access to the folder to process its drawings.')}</span>
        <div className="agent-notice" data-testid="local-folder-path"><bdi>{path}</bdi></div>
        <button onClick={() => void pick()} disabled={loading}>{t('Vælg en anden mappe…', 'Choose another folder…')}</button>
        <small>{t('Desk2D kan læse tegninger og gemme nye filer i mappen og dens undermapper. Originaler kan ikke overskrives via Desk2D.',
          'Desk2D can read drawings and save new files in this folder and its subfolders. Desk2D cannot overwrite originals.')}</small>
        <button className="local-primary" data-testid="local-folder-copies" disabled={loading}
          onClick={() => submit(false, level, remember, { path, writable: true })}>
          {t('Del og send · tillad nye filer', 'Share & send · allow new files')}
        </button>
        <button data-testid="local-folder-read" disabled={loading}
          onClick={() => submit(false, level, remember, { path, writable: false })}>
          {t('Del og send · kun læsning', 'Share & send · read only')}
        </button>
        <button data-testid="local-folder-skip" disabled={loading}
          onClick={() => submit(false, level, remember, null)}>{t('Send uden mappedeling', 'Send without folder access')}</button>
        {level === 'full' && <small>{t('Agentens egne værktøjer følger stadig klientens tilladelser.', 'Full Agent’s own tools still follow client permissions.')}</small>}
        {error && <div role="alert">{error}</div>}
      </section>
    </aside>;
  }
  if (library) return <aside className="cad-dock-panel right-dock ai-dock local-chat" aria-label={tr("AI Chat")} data-testid="local-chat"
    onKeyDown={e => e.stopPropagation()}>
    <AgentLibrary t={t} close={text => { if (text) { setReference(text); setSettings(false); } setLibrary(false); }}/>
  </aside>;
  if (editing) return <aside className="cad-dock-panel right-dock ai-dock local-chat" aria-label={tr("AI Chat")} data-testid="local-chat"
    onKeyDown={e => e.stopPropagation()}>
    <AgentProfileEditor t={t} initial={editing === 'edit' ? profile : undefined} existing={prefs.profiles} done={saveProfile}/>
  </aside>;
  const toggleGuide = () => {
    setNativeFolder(false);
    setGuide(!guide); setGuideError(''); setGuideOptions([]); setSettings(false);
    setRequest(undefined); setPending(undefined); setError('');
    if (log.current) log.current.scrollTop = 0;
  };
  const instruction = t('Kald cad_attach_window som første Desk2D-værktøj med code ', 'First call cad_attach_window with code ') + code + t('. Kald derefter cad_get_ui_context.', '. Then call cad_get_ui_context.');
  return (
    <aside className="cad-dock-panel right-dock ai-dock local-chat local-conversation" aria-label={tr("AI Chat")} data-testid="local-chat"
      onKeyDown={e => {
        // Let the app handle drawing undo/redo when a button has focus. Editable
        // controls keep their native text history, including the guide search.
        if ((e.ctrlKey || e.metaKey) && !e.altKey && /^[zy]$/i.test(e.key) &&
          !(e.target as HTMLElement).closest('input, textarea, [contenteditable]')) return;
        e.stopPropagation();
        if (e.key !== 'Escape') return;
        if (reviewing) finishReview();
        else if (pending) setPending(undefined);
        else if (request) setRequest(undefined);
        else if (settings) setSettings(false);
        else if (guide && p.onCancelCommand) { p.onCancelCommand(); setGuideError(''); }
        else if (guide) setGuide(false);
        else p.onClose();
      }}>
      <header className="local-row">
        <strong>{tr("✦ AI Chat")}</strong>
        <button data-testid="local-guide" aria-pressed={guide} disabled={locked} onClick={toggleGuide}>{t('Vis mig','Guide me')}</button>
        <button disabled={locked} onClick={reset}>{t('Ny chat', 'New chat')}</button>
        <button onClick={p.onClose} title={t('Skjul chat', 'Hide chat')} aria-label={t('Skjul chat', 'Hide chat')}>×</button>
      </header>
      <div className="local-row">
        <div className="local-context" title={tab?.fileName}>{tab?.fileName} · {tab?.selectedIds.size ?? 0} {t('markeret', 'selected')}</div>
        <small data-testid="local-install">{!client ? '…' : !client.installed ?
          t('Klient mangler', 'Client missing') :
          client.loggedIn === true ? t('Logget ind', 'Signed in') : client.loggedIn === false ? t('Kontrollér login', 'Check sign-in') : t('Login tjekkes ved brug', 'Sign-in checked on use')}</small>
      </div>
      <AgentDrawingPicker key={tab?.tabId} drawings={p.drawings} active={tab?.tabId}
        members={members} locked={locked || !!pending || !!request} apply={applyMembers} t={t}/>
      {runningTab && <button className="agent-notice" onClick={() => p.bridge.activateTab(runningTab.tabId)}>
        {t('Opgaven gælder stadig ', 'Task still targets ')}{runningTab.fileName} · {t('Gå tilbage', 'Go back')}
      </button>}
      <div className="local-row local-client-row">
        <select aria-label={t('AI-klient', 'AI client')} data-testid="local-client" disabled={locked} value={provider}
          onChange={e => switchClient(e.target.value as Provider)}>
          {Object.entries(clients).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
        <select data-testid="local-model" aria-label={tr("Model")} title={model || t('Klientens standardmodel', 'Client default model')}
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
      {manualModel && <input data-testid="local-model-id" aria-label={tr("Model ID")} autoFocus placeholder={t('Skriv model-ID', 'Type model ID')}
        maxLength={100} disabled={locked} value={model} onChange={e => configure({ model: e.target.value })}/>}
      <div className="local-row">
        <select data-testid="local-access" aria-label={t('Adgang','Access')} className={'access-' + (turnAccess ?? actual)} value={turnAccess ?? pending ?? actual} disabled={locked}
          onChange={e => selectLevel(e.target.value as Access)}>
          {levels.map(x => <option key={x} value={x} disabled={guide && x === 'full'}>{accessNames[x]}</option>)}
        </select>
        <button data-testid="local-settings" aria-expanded={settings} disabled={locked} onClick={() => setSettings(!settings)}>{settings ? t('Tilbage','Back') : t('Indstillinger','Settings')}</button>
      </div>
      <div className="local-scroll" ref={log}>
      <div className="local-options" hidden={sharing}>
      {pending ? <div className="agent-notice" data-testid="local-access-confirm">
        <strong>{accessNames[pending]}</strong><p>{pending === 'full' ? fullWarning : webWarning}</p>
        <button onClick={() => { setChatAccess(pending); setPending(undefined); }}>{t('Denne chat','This chat')}</button>
        <button data-testid="local-access-save" onClick={() => { persist({ access: pending }); setChatAccess(undefined); setPending(undefined); }}>{t('Gem som standard','Save default')}</button>
        <button onClick={() => setPending(undefined)}>{t('Annullér','Cancel')}</button>
      </div> : chatAccess && <small>{accessNames[chatAccess]} · {t('kun denne chat','this chat only')} <button disabled={locked} onClick={() => { setNativeFolder(false); setChatAccess(undefined); }}>{t('Tilbage til ', 'Revert to ')}{accessNames[access]} ↩</button></small>}
      {guide && !settings && !pending && <section className="agent-notice">
        <strong>{tr('Local guide · no search sent to AI')}</strong>
        <p>{t('Skriv opgave eller værktøj. Enter viser demo.', 'Type a task or tool. Enter shows a demo.')}</p>
        <input ref={guideInput} lang={p.lang} style={{width: '100%'}} data-testid="local-guide-name" aria-label={t('Kommando','Command')} disabled={locked}
          placeholder={t('Fx vis mig vandret mål', 'E.g. show me horizontal dimension')} value={command}
          onKeyDown={e => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing && !paused && !locked) {
              e.preventDefault();
              void showCommand('demo');
            }
          }}
          {...commandHistory.handlers} />
        <div className="local-guide-actions">
          {(['point','prepare','demo'] as const).map((mode,i) => <button key={mode} disabled={paused || locked} data-testid={'local-guide-'+mode}
            title={[t('Fremhæv knappen','Highlight the button'), t('Gør klar i kommandolinjen','Prepare in the command bar'), t('Vis et eksempel','Show an example')][i]}
            onClick={() => void showCommand(mode)}>{[tr('Point', 'guide'),t('Klargør','Prepare'),'Demo'][i]}</button>)}
        </div>
        {guideError && <div role="alert">{guideError}
          {guideOptions.map(option =>
            <button key={option.name} disabled={paused || locked} onClick={() => {
              // The clicked suggestion disappears. Return focus to the edited
              // text before it unmounts so the next undo belongs to that field.
              guideInput.current?.focus();
              commandHistory.edit(option.name);
              void showCommand(option.mode, option.name);
            }}>{option.label} · {option.name}</button>)}
        </div>}
        <small>{t('Slå Vis mig fra for at dele tegningen.', 'Turn off Guide me to share the drawing.')}</small>
      </section>}
      {client && !client.installed && !busy && !pending && !settings && <section className="agent-notice local-install-help">
        <strong>{t('Installér og log ind på', 'Install and sign in to')} {clients[provider]} CLI
          {' '}({provider === 'antigravity' ? 'agy' : provider})</strong>
        <div className="local-row">
          <button onClick={() => void p.invoke('local_open_source', { url: setupLinks[provider] }).catch(() => setError(setupLinks[provider]))}>
            {t('Installationsguide ↗', 'Installation guide ↗')}</button>
          <button disabled={checking} onClick={checkClient}>{t('Tjek igen', 'Check again')}</button>
        </div>
      </section>}
      {guide && (chatAccess ?? access) === 'full' && <small>{t('Fuld agentadgang er sat på pause i hjælpen.', 'Full Agent is paused in guide mode.')}</small>}
      {(turnAccess ?? actual) === 'full' && !pending && <small className="agent-notice">{fullWarning}</small>}
      {provider === 'antigravity' && actual !== 'full' && <small>{t('Antigravity styrer også selv sine værktøjer. Adgangsniveauet er ikke en netværksspærring.', 'Antigravity also controls its own tools. This level is not a network block.')}</small>}
      {settings && <div className="agent-notice local-settings">
        <label className="local-row">
          {t('Tegnevisning', 'Drawing display')}
          <select data-testid="local-playback-mode" disabled={locked} value={playback}
            onChange={e => { skip(); persist({ playback: e.target.value as AgentPreferences['playback'] }); }}>
            <option value="live">{t('Løbende', 'Live')}</option>
            <option value="instant">{t('Straks', 'Instant')}</option>
            <option value="demo">{t('Demonstration', 'Demonstration')}</option>
            <option value="silent">{t('Stille', 'Silent')}</option>
          </select>
        </label>
        <small>{playback === 'demo'
          ? t('Agenten forklarer etaperne. Kan tage længere tid.', 'The agent explains each stage. This can take longer.')
          : playback === 'live' ? t('Vis nye objekter i grupper. Klik på tegningen for at springe frem.', 'Reveal new objects in groups. Click the drawing to skip.')
          : playback === 'silent' ? t('Ingen animation. Skjult chat har en lille stopknap.', 'No animation. Hidden chat keeps a compact stop control.')
          : t('Vis alle ændringer med det samme.', 'Show all changes immediately.')}</small>
        <label><input type="checkbox" data-testid="local-follow" checked={!!prefs.follow}
          disabled={locked || playback === 'silent'} onChange={e => persist({ follow: e.target.checked })}/>
          {t('Følg agenten · zoom til nye objekter', 'Follow agent · zoom to new objects')}</label>
        <div className="local-row">
          <button disabled={locked} onClick={checkClient}>{t('Opdatér', 'Refresh')}</button>
          {client?.installed && <button disabled={locked} onClick={() => void startLogin().catch(e => setError(String(e)))}>{tr("Login ↗")}</button>}
          {provider !== 'antigravity' && <select disabled={locked} value={effort} aria-label={t('Indsats', 'Effort')} onChange={e => configure({ effort: e.target.value })}>
            <option value="">{t('Indsats', 'Effort')}</option>
            {['low', 'medium', 'high', 'xhigh'].map((v,i) => <option key={v} value={v}>{p.lang === 'da' ? ['Lav','Mellem','Høj','Ekstra høj'][i] : v}</option>)}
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
        <button disabled={locked} onClick={() => void chooseFolder().catch(e => setError(String(e)))}>{t('Vælg mappe', 'Pick folder')}</button>
      </div>
      {profile && <small>{[...profile.standards, profile.layer, profile.units !== 'drawing' && profile.units].filter(Boolean).join(' · ')}</small>}
      {folder && <div className="local-scope">{folder}
        <button disabled={locked} onClick={() => { setFolder(null); setWritable(false); setNativeFolder(false); }} aria-label={t('Fjern mappe', 'Remove folder')}>×</button>
        <label><input disabled={locked} type="checkbox" checked={writable} onChange={e => { setWritable(e.target.checked); setNativeFolder(false); }} />
          {t('Tillad nye filer i mappen', 'Allow new files in folder')}</label>
        {writable && actual === 'full' && <label><input disabled={locked} type="checkbox" checked={nativeFolder} onChange={e => setNativeFolder(e.target.checked)}/>
          {t('Giv også klientens egne værktøjer adgang til mappen. De kan ændre og slette filer.', 'Also allow client tools in this folder. They may change or delete files.')}</label>}
      </div>}
      </div>
      <div className="local-log" role="log">
        {!messages.length && !busy && <>
          <p className="local-disclosure">{t('Din AI-udbyder kan modtage beskeder, billeder og tegningsdata via din konto.', 'Your AI provider may receive messages, images and drawing data through your account.')}</p>
          {!reference && !image && <div className="local-prompts">
          {(guide ? [t('Vis mig, hvordan jeg tegner en cirkel','Show me how to draw a circle'), t('Peg på knappen til målsætning','Point to the dimension button')] :
            [t('Kontrollér tegningen før laserskæring', 'Check this drawing for laser cutting'),
            t('Målsæt de markerede emner', 'Dimension the selected parts'),
            t('Tegn efter billedet. Jeg tilføjer mål bagefter.', 'Trace the image. I will add dimensions later.')]).map(q =>
              <button key={q} onClick={() => {
                questionHistory.edit(q);
                setStatus(!guide && !tab?.selectedIds.size && q === t('Målsæt de markerede emner', 'Dimension the selected parts')
                  ? ['Markér emner på tegningen før afsendelse.', 'Select parts in the drawing before sending.'] : '');
              }}>{q}</button>)}
          </div>}
        </>}
        {!sharing && groupActivity(messages).map((m, i) => Array.isArray(m) ? <details className="local-activity" key={i}>
          <summary>{t('Aktivitet', 'Activity')} ({m.length})</summary>
          {m.map((text, index) => <div data-role="action" key={index}>{text}</div>)}
        </details> : <div data-role={m.role} key={i}>{m.role === 'agent' ? <AgentMessage text={m.text.replace(/\[REQUEST_(WEB|FULL)\]/g, '')}
          attach={actual === 'drawing' || locked || pending || request ? undefined : url => void download(url)}
          open={url => void p.invoke('local_open_source', { url }).catch(e => setError(String(e)))}/> : <>
            {m.drawing && isShared && <small className="local-message-drawing">{m.drawing}</small>}
            {m.text}
            {m.attachment && <button className="local-sent-image" data-testid="local-reuse-image" disabled={locked || !!image}
              onClick={() => { setImage(m.attachment); setRequest(undefined); }}>
              <img src={'data:image/png;base64,' + m.attachment.png} alt={t('Sendt billede', 'Sent image')}/>
              {t('Brug igen', 'Use again')}
            </button>}
          </>}</div>)}
        {missingSource && !locked && <button onClick={() => questionHistory.edit(t('Vis de direkte kildelinks til dit sidste svar, med udgave og dato.', 'Show the direct source links for the last answer, with edition and date.'))}>
          {t('Ingen kildelinks i svaret. Bed om kilder →','No source links in reply. Ask for sources →')}</button>}
        {code && <>
          <p>{t('Indsæt i din tilsluttede AI-app. Engangskoden giver adgang til at ændre tegningen.', 'Paste into your connected AI app. The one-time code allows drawing edits.')}</p>
          <textarea data-testid="local-code" autoFocus readOnly value={instruction} rows={4} onFocus={e => e.target.select()} />
          <button onClick={() => void navigator.clipboard.writeText(instruction)
            .then(() => setStatus(['Kopieret', 'Copied'])).catch(() => setError('Ctrl+C'))}>
            {status || t('Kopiér', 'Copy')}
          </button>
        </>}
      </div>
      {suggested && !pending && !request && <button onClick={() => { questionHistory.edit(retry); setRequest(suggested); }}>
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
      {error && <div role="alert">{error}
        {client?.installed && !busy && /login|sign.in|quota/i.test(error) &&
          <button onClick={() => void startLogin().catch(e => setError(String(e)))}>{tr("Login ↗")}</button>}
      </div>}
      {warning && !busy && <div className="agent-notice" role="alert" data-testid="local-layout-warning">
        {warning === 'issues'
          ? t('Agenten fandt problemer med layoutet. Kontrollér tekst og mål.', 'The agent reported layout issues. Check text and dimensions.')
          : t('Visuel kontrol mangler. Tekst og mål kan overlappe.', 'Visual review missing. Text and dimensions may overlap.')}
        <button disabled={locked || !!question.trim() || !!pending || !!request} onClick={() => questionHistory.edit(t(
          'Kontrollér layoutet visuelt for overlap mellem tekst, mål og konturer. Vis mig problemerne uden at ændre tegningen.',
          'Visually inspect the layout for overlaps between text, dimensions and outlines. Report issues without changing the drawing.'
        ))}>{t('Forbered kontrol', 'Prepare review')}</button>
      </div>}
      {activity}
      {!sharing && image && <ImageAttachment key={tab?.tabId} image={image} locked={locked} t={t} remove={() => setImage(undefined)} />}
      {!sharing && (reference || reviewing) && <details className="agent-notice local-excerpt" open={reviewing}>
        <summary ref={excerptSummary} onClick={e => {
          e.preventDefault();
          if (reviewing) finishReview();
          else setReviewing(true);
        }}>
          {t('Se tekstuddrag · sendes én gang','Review excerpt · sent once')} · {reference.length} {t('tegn','characters')}
          {reference.includes('\n') && <small className="local-reference-title">{reference.slice(0, reference.indexOf('\n'))}</small>}
        </summary>
        <div className="local-review">
          <small>{t('Kontrollér uddraget før afsendelse. PDF-tabeller og symboler kan mangle.', 'Review before sending. PDF tables and symbols may be missing.')}</small>
          <textarea aria-label={t('Tekstuddrag', 'Text excerpt')} value={reference} rows={5} maxLength={12500} onChange={e => setReference(e.target.value)}/>
          <div className="local-row">
            <button className="local-primary" onClick={finishReview}>{t('Tilbage til chat','Back to chat')}</button>
            <button onClick={() => { setReference(''); setReviewing(false); }}>{t('Fjern','Remove')}</button>
          </div>
        </div>
      </details>}
      </div>
      {pending && <small role="status">{t('Bekræft eller annullér adgang ovenfor.', 'Confirm or cancel access above.')}</small>}
      {!code && (checking || status) && <small role="status">{checking ? t('Kontrollerer…', 'Checking…') : status}</small>}
      {!busy && <textarea lang={p.lang} data-testid="local-message" rows={image || warning || status ? 2 : 3} maxLength={14000} value={question} {...questionHistory.handlers}
        onPaste={pasteImage}
        placeholder={paused ? t('Vælg en tegning for at fortsætte', 'Select a drawing to continue') : image && reference
            ? t('Enter sender billedet og tekstuddraget', 'Press Enter to send the image and text excerpt')
            : image ? t('Tilføj evt. tekst, eller tryk Enter for at sende billedet', 'Add a caption or press Enter to send the image')
            : t('Skriv en besked, eller indsæt et skærmklip (Ctrl+V)', 'Type a message or paste a screenshot (Ctrl+V)')}
        onKeyDown={e => {
          if (pending || request || e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
          e.preventDefault();
          if (client && !client.installed) {
            setSettings(false);
            if (log.current) log.current.scrollTop = 0;
            setStatus(['Installér eller skift klient for at sende.', 'Install or switch clients to send.']);
          } else submit(false);
        }} />}
      <div className="local-row local-compose-actions">
        <label className="local-image">{t('Billede', 'Image')} +
          <input type="file" accept="image/png,image/jpeg,image/webp" disabled={locked} onChange={e => {
            const file = e.target.files?.[0]; e.target.value = '';
            if (file) void attachImage(file);
          }} />
        </label>
        <label className="local-image" title="PDF, TXT, MD, CSV">{tr("PDF +")}
          <input type="file" data-testid="local-reference" accept=".pdf,.txt,.md,.csv" disabled={locked} onChange={e => {
            const file = e.target.files?.[0]; e.target.value = ''; if (!file) return;
            setReference(''); setLoading(true); setError('');
            void handleReference(file).catch(e => setError(String(e))).finally(() => setLoading(false));
          }}/>
        </label>
        <button disabled={paused || locked || guide || edit !== tab?.tabId + '/' + tab?.editRevision} title={t('Fortryd seneste AI-opgave i tegningen', 'Undo last AI task in this drawing')} onClick={() => { skip(); p.onUndo(); setEdit(''); setProgress(undefined); add('action', t('Fortrudt af dig.', 'Undone by you.')); setStatus(['AI-ændring fortrudt.', 'AI edit undone.']); }}>{t('Fortryd', 'Undo')}</button>
        {busy ? <button className="local-primary" data-testid="local-stop" onClick={stop}>{tr("Stop")}</button> :
          <button className="local-primary" data-testid="local-send" disabled={locked || !!pending || !!request || !canSend} onClick={() => submit(false)}>{t('Send', 'Send')} ↵</button>}
      </div>
      <footer className="local-row">
        <button disabled={paused || locked || guide || !!pending || !!request} onClick={() => submit(true)} data-testid="local-share" title={guide ? t('Slå Vis mig fra for at dele tegningen.', 'Turn off Guide me to share the drawing.') : t('Opret en engangskode til en tilsluttet AI-app for denne tegning.', 'Create a one-time code for a connected AI app to access this drawing.')}>{t('Del med ekstern AI', 'Share with external AI')}</button>
        <button onClick={p.onConnect} title={t('Konfigurér forbindelsen mellem Desk2D og en AI-app.', 'Set up the connection between Desk2D and an AI app.')}>{t('Forbind ekstern AI', 'Connect external AI')} ↗</button>
        {p.onLegacy && <button disabled={locked} onClick={p.onLegacy}>API / Voice</button>}
      </footer>
    </aside>
  );
}
