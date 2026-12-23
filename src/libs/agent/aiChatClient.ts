import { CadDocument } from '@core/index';
import { AgentHostIO, AgentUiContext, toOpenAiTools } from './types';
import { AgentSessionManager } from './sessionManager';
import { executeAgentTool } from './toolExecutor';
import { buildDocumentSummary } from './inspect';

export type AiProviderPresetId = 'ollama' | 'lmstudio' | 'openai' | 'custom';

export interface AiProviderPreset {
  id: AiProviderPresetId;
  label: string;
  baseUrl: string;
  defaultModel: string;
  requiresKey: boolean;
  localFirst: boolean;
}

export const AI_PROVIDER_PRESETS: readonly AiProviderPreset[] = [
  {
    id: 'ollama',
    label: 'Ollama (Local / Private)',
    baseUrl: 'http://localhost:11434/v1',
    defaultModel: 'qwen2.5:14b',
    requiresKey: false,
    localFirst: true,
  },
  {
    id: 'lmstudio',
    label: 'LM Studio (Local)',
    baseUrl: 'http://localhost:1234/v1',
    defaultModel: 'local-model',
    requiresKey: false,
    localFirst: true,
  },
  {
    id: 'openai',
    label: 'OpenAI API',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4.1-mini',
    requiresKey: true,
    localFirst: false,
  },
  {
    id: 'custom',
    label: 'Custom OpenAI-Compatible',
    baseUrl: 'http://localhost:8080/v1',
    defaultModel: 'default',
    requiresKey: false,
    localFirst: false,
  },
];

export interface AiAssistantSettings {
  preset: AiProviderPresetId;
  endpoints?: Partial<Record<AiProviderPresetId, { baseUrl: string; model: string }>>;
  baseUrl: string;
  model: string;
  voiceLang: string;
  followUiLanguage?: boolean;
  autoSpeak: boolean;
  useWhisperFallback: boolean;
  whisperModel: string;
  includeSelection: boolean;
  attachVisionSnapshot: boolean;
}

export interface AiToolTrace {
  id: string;
  name: string;
  ok: boolean;
  mutated: boolean;
  summary: string;
}

export interface AiChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: string;
  viaVoice?: boolean;
  toolTraces?: AiToolTrace[];
  mutatedDoc?: boolean;
  /** Optional commit token tracked on the originating tab's document so Ctrl+Z / Redo dynamically syncs history! */
  commitId?: string;
  commitTabId?: string;
  warning?: string;
  error?: boolean;
}

const SETTINGS_STORAGE_KEY = 'free2dcad_ai_settings_v1';
const API_KEYS_BY_ORIGIN_SESSION_KEY = 'free2dcad_ai_api_keys_by_origin_v1';

export function getDefaultAiSettings(): AiAssistantSettings {
  const defaultPreset = AI_PROVIDER_PRESETS[0];
  return {
    preset: defaultPreset.id,
    baseUrl: defaultPreset.baseUrl,
    model: defaultPreset.defaultModel,
    voiceLang: 'da-DK',
    followUiLanguage: true,
    autoSpeak: false,
    useWhisperFallback: false,
    whisperModel: 'whisper-1',
    includeSelection: true,
    attachVisionSnapshot: false,
  };
}

export function switchAiPreset(settings: AiAssistantSettings, id: AiProviderPresetId): AiAssistantSettings {
  const preset = AI_PROVIDER_PRESETS.find(p => p.id === id);
  if (!preset || settings.preset === id) return settings;
  // Retain provider configuration only. Credentials stay in session storage by origin.
  const endpoints = { ...settings.endpoints, [settings.preset]: { baseUrl: settings.baseUrl, model: settings.model } };
  const saved = endpoints[id];
  return { ...settings, endpoints, preset: id, baseUrl: saved?.baseUrl ?? preset.baseUrl, model: saved?.model ?? preset.defaultModel };
}

export function aiRequestError(message: string, preset: AiProviderPresetId, da: boolean) {
  if (/HTTP (401|403)\b/.test(message)) return da
    ? 'Adgang afvist. Kontrollér API-nøglen og adgangen til modellen i Indstillinger.'
    : 'Access denied. Check the API key and model access in Settings.';
  if (!/Failed to fetch|NetworkError|ECONNREFUSED|Load failed/i.test(message)) return message;
  if (preset === 'ollama' || preset === 'lmstudio') return da
    ? 'Kontrollér, at den lokale server kører, og at adressen er korrekt.'
    : 'Check that the local server is running and the endpoint is correct.';
  const provider = preset === 'openai' ? 'OpenAI' : da ? 'Udbyderen' : 'Provider';
  return provider + (da
    ? ' kunne ikke kontaktes. Kontrollér API-nøgle, adresse og netværk. Browseren kan have blokeret svaret (CORS).'
    : ' could not be reached. Check the API key, endpoint and network. The browser may have blocked the response (CORS).');
}

export function loadAiSettings(defaultVoiceLang?: string): AiAssistantSettings {
  const def = getDefaultAiSettings();
  if (defaultVoiceLang) def.voiceLang = defaultVoiceLang;
  if (typeof window === 'undefined') return def;
  try {
    const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return def;
    const parsed = JSON.parse(raw) as Partial<AiAssistantSettings>;
    const validPreset = AI_PROVIDER_PRESETS.some((p) => p.id === parsed.preset) ? parsed.preset! : def.preset;
    const endpoints: NonNullable<AiAssistantSettings['endpoints']> = {};
    for (const { id } of AI_PROVIDER_PRESETS) {
      const item = parsed.endpoints?.[id];
      if (item && typeof item.baseUrl === 'string' && typeof item.model === 'string') {
        endpoints[id] = { baseUrl: item.baseUrl, model: item.model };
      }
    }
    // Keep an existing language choice from older versions until the user selects Auto.
    const savedVoice = typeof parsed.voiceLang === 'string' ? parsed.voiceLang.trim() : '';
    const followUiLanguage = parsed.followUiLanguage === true || !savedVoice;
    const selected = AI_PROVIDER_PRESETS.find(p => p.id === validPreset)!;
    return {
      ...(Object.keys(endpoints).length ? { endpoints } : {}),
      preset: validPreset,
      baseUrl: typeof parsed.baseUrl === 'string' && parsed.baseUrl.trim() ? parsed.baseUrl.trim() : selected.baseUrl,
      model: typeof parsed.model === 'string' && parsed.model.trim() ? parsed.model.trim() : selected.defaultModel,
      voiceLang: followUiLanguage ? def.voiceLang : savedVoice,
      followUiLanguage,
      autoSpeak: parsed.autoSpeak === true,
      useWhisperFallback: parsed.useWhisperFallback === true,
      whisperModel:
        typeof parsed.whisperModel === 'string' && parsed.whisperModel.trim()
          ? parsed.whisperModel.trim()
          : def.whisperModel,
      includeSelection: parsed.includeSelection !== false,
      attachVisionSnapshot: parsed.attachVisionSnapshot === true,
    };
  } catch {
    return def;
  }
}

/** True once the user has saved AI provider settings in AI Chat or the Script Console on this computer. */
export function hasStoredAiSettings(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return Boolean(window.localStorage.getItem(SETTINGS_STORAGE_KEY));
  } catch {
    return false;
  }
}

export function saveAiSettings(settings: AiAssistantSettings): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // ignore storage quota errors
  }
}

export function extractEndpointOrigin(baseUrl: string): string | null {
  try {
    const u = new URL(baseUrl.trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u.origin.toLowerCase();
  } catch {
    return null;
  }
}

function readOriginKeyMap(): Record<string, string> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.sessionStorage.getItem(API_KEYS_BY_ORIGIN_SESSION_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'string' && v.trim()) out[k] = v.trim();
    }
    return out;
  } catch {
    return {};
  }
}

/**
 * Load the session-scoped API key bound strictly to `baseUrl`'s origin so switching
 * providers/endpoints NEVER leaks one provider's credentials to another endpoint!
 */
export function loadSessionApiKey(baseUrl?: string): string {
  if (typeof window === 'undefined' || !baseUrl) return '';
  const origin = extractEndpointOrigin(baseUrl);
  if (!origin) return '';
  const map = readOriginKeyMap();
  return Object.prototype.hasOwnProperty.call(map, origin) ? map[origin] : '';
}

export function saveSessionApiKey(baseUrl: string, apiKey: string): void {
  if (typeof window === 'undefined') return;
  const origin = extractEndpointOrigin(baseUrl);
  if (!origin) return;
  try {
    const map = readOriginKeyMap();
    if (apiKey.trim()) {
      map[origin] = apiKey.trim();
    } else {
      delete map[origin];
    }
    if (Object.keys(map).length === 0) {
      window.sessionStorage.removeItem(API_KEYS_BY_ORIGIN_SESSION_KEY);
    } else {
      window.sessionStorage.setItem(API_KEYS_BY_ORIGIN_SESSION_KEY, JSON.stringify(map));
    }
  } catch {
    // ignore
  }
}

export function validateEndpointBaseUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '');
  if (!trimmed) throw new Error('AI endpoint Base URL is required.');
  let u: URL;
  try {
    u = new URL(trimmed);
  } catch {
    throw new Error(`Invalid AI endpoint URL "${trimmed}".`);
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new Error('AI endpoint URL must use http:// or https://.');
  }
  return trimmed;
}

interface OpenAiMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content:
    | string
    | null
    | Array<
        | { type: 'text'; text: string }
        | { type: 'image_url'; image_url: { url: string } }
      >;
  tool_calls?: Array<{
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
  }>;
  tool_call_id?: string;
}

interface OpenAiChatResponse {
  choices?: Array<{
    message?: {
      role?: string;
      content?: string | null;
      tool_calls?: Array<{
        id?: string;
        type?: string;
        function?: { name?: string; arguments?: string };
      }>;
    };
  }>;
  error?: { message?: string };
}

export type ChatCompletionMessage = OpenAiMessage;
export type ChatCompletionReply = NonNullable<NonNullable<OpenAiChatResponse['choices']>[number]['message']>;

/**
 * One POST to an OpenAI-compatible `/chat/completions` endpoint. Shared by AI Chat and the Script
 * Console's AI script help so both use the same provider settings, key handling and error texts.
 */
export async function requestChatCompletion(opts: {
  baseUrl: string;
  model: string;
  messages: readonly ChatCompletionMessage[];
  tools?: unknown[];
  temperature?: number;
  apiKey?: string;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}): Promise<ChatCompletionReply> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (opts.apiKey?.trim()) headers.Authorization = `Bearer ${opts.apiKey.trim()}`;
  const fetcher = opts.fetchImpl ?? fetch;
  const resp = await fetcher(`${opts.baseUrl}/chat/completions`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: opts.model,
      messages: opts.messages,
      ...(opts.tools ? { tools: opts.tools, tool_choice: 'auto' } : {}),
      temperature: opts.temperature ?? 0.2,
    }),
    signal: opts.signal,
  });

  if (!resp.ok) {
    const errBody = await resp.text().catch(() => '');
    let errDetail = errBody.slice(0, 300);
    try {
      const parsedErr = JSON.parse(errBody) as { error?: { message?: string } };
      if (parsedErr.error?.message) errDetail = parsedErr.error.message;
    } catch {
      // use raw snippet
    }
    throw new Error(`AI endpoint HTTP ${resp.status}: ${errDetail || resp.statusText}`);
  }

  const payload = (await resp.json()) as OpenAiChatResponse;
  if (payload.error?.message) {
    throw new Error(payload.error.message);
  }
  const msg = payload.choices?.[0]?.message;
  if (!msg) {
    throw new Error('AI endpoint returned an empty response (no choices).');
  }
  return msg;
}

export interface RunAiTurnOptions {
  doc: CadDocument;
  history: readonly AiChatMessage[];
  /** Commit IDs currently active on the live document (undone turns omitted; redone turns restored). */
  activeCommitIds?: ReadonlySet<string>;
  userPrompt: string;
  settings: AiAssistantSettings;
  apiKey?: string;
  uiContext?: AgentUiContext | null;
  mutationBlockReason?: string | null;
  canvasSnapshotDataUrl?: string | null;
  maxToolRounds?: number;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  onToolEvent?: (trace: AiToolTrace) => void;
}

export interface RunAiTurnResult {
  reply: string;
  nextDoc: CadDocument;
  mutated: boolean;
  toolTraces: AiToolTrace[];
}

function buildCadSystemPrompt(
  doc: CadDocument,
  uiContext?: AgentUiContext | null,
  includeSelection = true,
  mutationBlockReason?: string | null,
): string {
  const sum = buildDocumentSummary(doc);
  const layerNames = sum.layers.map((l) => `${l.name}${l.locked ? '(locked)' : ''}`).join(', ');
  const selPart =
    includeSelection && uiContext && uiContext.selectedIds.length > 0
      ? `Currently selected entity IDs in UI (${uiContext.selectedIds.length}): ${uiContext.selectedIds.slice(0, 25).join(', ')}.`
      : 'No entities currently selected.';
  const modeNote = mutationBlockReason
    ? `IMPORTANT: Drawing mutations are currently blocked (${mutationBlockReason}). Only read-only inspection/measurement tools are allowed.`
    : '';

  return [
    'You are the built-in Desk2D 2D CAD Drafting Assistant.',
    'You work strictly in 2D Cartesian coordinates (X right, Y up; angles in degrees CCW).',
    'Reply concisely in the same language the user writes or speaks in (e.g. Danish or English).',
    'Always use the provided CAD tools (`cad_add_entities`, `cad_modify_entities`, `cad_manage_layers_blocks`, `cad_run_script`, `cad_run_lisp`, `cad_inspect_summary`, `cad_query_entities`, `cad_measure_and_check`, `cad_render_preview`, `cad_get_ui_context`) to inspect or edit the drawing rather than only describing steps.',
    'After drafting geometry, verify dimensions/placement and summarize clearly what you created or changed.',
    `Active drawing: "${sum.name}", units=${sum.units}, entities=${sum.entityCount}, currentLayer="${sum.currentLayer}", activeSpace="${sum.activeSpace}", layers=[${layerNames}], bbox=${sum.bbox ? JSON.stringify(sum.bbox) : 'empty'}.`,
    selPart,
    modeNote,
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * Filter chat history so failed, refused, or currently-undone turns are NEVER replayed to the model.
 * Redone turns whose `commitId` is present in `activeCommitIds` are automatically re-included!
 */
function buildCleanHistoryPairs(
  history: readonly AiChatMessage[],
  activeCommitIds?: ReadonlySet<string>,
): Array<{ role: 'user' | 'assistant'; content: string }> {
  const clean: Array<{ role: 'user' | 'assistant'; content: string }> = [];
  for (let i = 0; i < history.length; i++) {
    const cur = history[i];
    if (cur.role !== 'user' || !cur.content.trim()) continue;
    const next = history[i + 1];
    const isUndone = Boolean(next?.commitId && activeCommitIds && !activeCommitIds.has(next.commitId));
    if (next && next.role === 'assistant' && !next.error && !next.warning && !isUndone && next.content.trim()) {
      clean.push({ role: 'user', content: cur.content.slice(0, 2000) });
      clean.push({ role: 'assistant', content: next.content.slice(0, 2000) });
      i++;
    }
  }
  return clean.slice(-10);
}

function docFingerprint(doc: CadDocument): string {
  // Compare doc content ignoring `modifiedAt` timestamp
  const { modifiedAt: _ignored, ...rest } = doc;
  return JSON.stringify(rest);
}

/**
 * Execute one complete agentic AI assistant turn against an OpenAI-compatible `/chat/completions` API.
 * Runs all tool calls against an isolated `AgentSessionManager` seeded with `doc` so the host UI
 * can apply the resulting `nextDoc` as ONE atomic `Ctrl+Z` undo step (after revision validation!).
 */
export async function runAiAssistantTurn(options: RunAiTurnOptions): Promise<RunAiTurnResult> {
  const baseUrl = validateEndpointBaseUrl(options.settings.baseUrl);
  const model = options.settings.model.trim();
  if (!model) throw new Error('Model name is required in AI Settings.');

  const sessionMgr = new AgentSessionManager(options.doc);
  const initialFingerprint = docFingerprint(sessionMgr.getDocument('default'));
  const hostIO: AgentHostIO = {
    getUiContext: () => options.uiContext ?? null,
    getMutationBlockReason: () => options.mutationBlockReason ?? null,
  };

  const tools = toOpenAiTools({ omitSessionId: true });
  const messages: OpenAiMessage[] = [
    {
      role: 'system',
      content: buildCadSystemPrompt(
        options.doc,
        options.uiContext,
        options.settings.includeSelection,
        options.mutationBlockReason,
      ),
    },
  ];

  for (const h of buildCleanHistoryPairs(options.history, options.activeCommitIds)) {
    messages.push({ role: h.role, content: h.content });
  }

  if (
    options.settings.attachVisionSnapshot &&
    options.canvasSnapshotDataUrl &&
    options.canvasSnapshotDataUrl.startsWith('data:image/')
  ) {
    messages.push({
      role: 'user',
      content: [
        { type: 'text', text: options.userPrompt },
        { type: 'image_url', image_url: { url: options.canvasSnapshotDataUrl } },
      ],
    });
  } else {
    messages.push({ role: 'user', content: options.userPrompt });
  }

  const maxRounds = Math.max(1, Math.min(12, options.maxToolRounds ?? 8));
  const toolTraces: AiToolTrace[] = [];

  for (let round = 0; round < maxRounds; round++) {
    const msg = await requestChatCompletion({
      baseUrl,
      model,
      messages,
      tools,
      apiKey: options.apiKey,
      signal: options.signal,
      fetchImpl: options.fetchImpl,
    });

    const rawCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
    if (rawCalls.length === 0) {
      const finalDoc = sessionMgr.getDocument('default');
      const actuallyMutated = docFingerprint(finalDoc) !== initialFingerprint;
      const reply =
        (msg.content ?? '').trim() ||
        (toolTraces.length > 0 ? toolTraces.map((t) => t.summary).join('\n') : 'Done.');
      return {
        reply,
        nextDoc: finalDoc,
        mutated: actuallyMutated,
        toolTraces,
      };
    }

    const normalizedCalls = rawCalls.map((c, idx) => ({
      id: c.id || `call_${round}_${idx}`,
      type: 'function' as const,
      function: {
        name: c.function?.name || '',
        arguments: c.function?.arguments || '{}',
      },
    }));

    messages.push({
      role: 'assistant',
      content: msg.content ?? null,
      tool_calls: normalizedCalls,
    });

    for (const call of normalizedCalls) {
      let parsedArgs: unknown = {};
      let parseErr: string | null = null;
      try {
        parsedArgs = call.function.arguments ? JSON.parse(call.function.arguments) : {};
      } catch (err) {
        parseErr = `Invalid JSON tool arguments: ${err instanceof Error ? err.message : String(err)}`;
      }

      // Built-in AI Chat always targets the active tab ('default' session), even if the model hallucinates a sessionId.
      if (!parseErr && parsedArgs && typeof parsedArgs === 'object' && !Array.isArray(parsedArgs)) {
        const sanitized = { ...(parsedArgs as Record<string, unknown>) };
        sanitized.sessionId = 'default';
        delete sanitized.otherSessionId;
        parsedArgs = sanitized;
      }

      const res = parseErr
        ? { ok: false, mutated: false, summary: parseErr, error: parseErr }
        : await executeAgentTool(sessionMgr, call.function.name, parsedArgs, hostIO);

      const trace: AiToolTrace = {
        id: call.id,
        name: call.function.name,
        ok: res.ok,
        mutated: res.mutated === true,
        summary: res.summary,
      };
      toolTraces.push(trace);
      options.onToolEvent?.(trace);

      const compactResult: Record<string, unknown> = {
        ok: res.ok,
        summary: res.summary,
        ...(res.error ? { error: res.error } : {}),
      };
      if (res.data) {
        const dCopy = { ...res.data };
        if (typeof dCopy.svg === 'string' && dCopy.svg.length > 6000) {
          dCopy.svgTruncatedLength = dCopy.svg.length;
          delete dCopy.svg;
        }
        compactResult.data = dCopy;
      }

      messages.push({
        role: 'tool',
        tool_call_id: call.id,
        content: JSON.stringify(compactResult),
      });
    }
  }

  const finalDoc = sessionMgr.getDocument('default');
  return {
    reply:
      toolTraces.length > 0
        ? `Completed ${toolTraces.length} CAD tool step(s):\n${toolTraces.map((t) => `- ${t.name}: ${t.summary}`).join('\n')}`
        : 'Stopped after reaching maximum tool-call rounds.',
    nextDoc: finalDoc,
    mutated: docFingerprint(finalDoc) !== initialFingerprint,
    toolTraces,
  };
}
