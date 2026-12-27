import { progress as trackActivity } from '@core/progressMetrics';
import { AiPaths } from './AiPaths';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { BBox, isBBoxValid } from '@geom/index';
import { CadDocument, documentBBox } from '@core/index';
import {
  isMutantActive,
  registerTestHookProviders,
  TestBridgeState,
  TEST_HOOKS_ENABLED,
  waitBridgeDebounceGate,
} from '@core/testHooks';
import {
  AI_PROVIDER_PRESETS,
  switchAiPreset,
  aiRequestError,
  validateEndpointBaseUrl,
  AgentUiContext,
  AiAssistantSettings,
  AiChatMessage,
  AiProviderPresetId,
  AiToolTrace,
  AudioClipRecorderHandle,
  LiveBridgeClientHandle,
  LiveBridgeConflictError,
  LiveBridgeStatus,
  SpeechRecognizerController,
  VOICE_LANGUAGES,
  connectLiveBridge,
  createBrowserSpeechRecognizer,
  extractEndpointOrigin,
  getVoiceCapabilities,
  loadAiSettings,
  loadSessionApiKey,
  runAiAssistantTurn,
  saveAiSettings,
  saveSessionApiKey,
  speakText,
  startAudioClipRecorder,
  stopSpeaking,
  transcribeAudioViaWhisperEndpoint,
} from '@agent/index';
import { useUiI18n } from './UiLanguageContext';

const toolLabels: Record<string, string> = {
  cad_add_entities: 'Tilføj objekter',
  cad_modify_entities: 'Redigér objekter',
  cad_inspect_summary: 'Tegningsoversigt',
  cad_query_entities: 'Find objekter',
  cad_measure_and_check: 'Måling og kontrol',
  cad_get_ui_context: 'Aktiv tegning',
  cad_manage_layers_blocks: 'Lag og blokke',
  cad_run_script: 'Kør script',
  cad_run_lisp: 'Kør LISP',
  cad_render_preview: 'Forhåndsvisning',
};

function ToolTrace({ trace, da }: { trace: AiToolTrace; da: boolean }) {
  const summary = da ? trace.summary.replace(
    /^Added (\d+) 2D entit(?:y|ies)(?: \(auto-created (\d+) layer\(s\)\))?\. Total: (\d+)\.$/,
    (_, count, layers, total) => count + (count === '1' ? ' objekt tilføjet' : ' objekter tilføjet')
      + (layers ? ' · ' + layers + (layers === '1' ? ' nyt lag' : ' nye lag') : '') + ' · I alt ' + total,
  ) : trace.summary;
  return <div className={trace.ok ? 'ai-tool-pill ok' : 'ai-tool-pill fail'}>
    <strong title={trace.name}>{da ? toolLabels[trace.name] ?? 'CAD-værktøj' : trace.name}</strong>
    <span>{summary}</span>
  </div>;
}

function inspectionSummary(doc: CadDocument, da: boolean): string {
  const box = documentBBox(doc);
  const format = new Intl.NumberFormat(da ? 'da-DK' : 'en-US', { maximumFractionDigits: 6 });
  const size = doc.entities.length && isBBoxValid(box)
    ? format.format(box.maxX - box.minX) + ' × ' + format.format(box.maxY - box.minY) + ' ' + doc.settings.units
    : da ? 'ingen udstrækning' : 'no extents';
  return [
    da ? 'Lokal oversigt' : 'Local summary',
    doc.settings.units,
    doc.layers.length + (da ? ' lag' : ' layers'),
    doc.entities.length + (da ? ' objekter' : ' objects'),
    size,
  ].join(' · ');
}

export interface ApplyAgentDocumentRequest {
  tabId: string;
  baseRevision: number | null;
  nextDoc: CadDocument;
  baseDoc?: CadDocument;
  adoptRemoteLayer?: boolean;
  commitId?: string;
  logSummary: string;
  source: 'ai' | 'bridge';
}

export interface ApplyAgentDocumentResult {
  applied: boolean;
  committedRevision?: number;
  reason?: string;
}

export interface AgentTabSnapshot {
  doc: CadDocument;
  editRevision: number;
  selectedIds: ReadonlySet<string>;
  mutationBlockReason: string | null;
  activeCommitIds?: readonly string[];
}

interface AiAssistantPanelProps {
  hidden: boolean;
  activeTabId: string;
  activeTabRevision: number;
  tabCount?: number;
  activeCommitIds?: readonly string[];
  doc: CadDocument;
  selectedIds: ReadonlySet<string>;
  canUndo: boolean;
  mutationBlockReason: string | null;
  getTabSnapshot?: (tabId: string) => AgentTabSnapshot | null;
  onGetVisibleBBox?: (doc: CadDocument) => BBox | null;
  onApplyDocument: (req: ApplyAgentDocumentRequest) => ApplyAgentDocumentResult;
  onUndo: () => void;
  onCaptureCanvasSnapshot?: () => string | null;
  onLog?: (lines: string[]) => void;
  onTestBridgeState?: (patch: Partial<TestBridgeState>) => void;
  onOpenAgentConnect?: () => void;
  onClose: () => void;
}

function makeMsgId(): string {
  return `msg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

const STARTER_PROMPTS = [
  { label: 'Inspect drawing', readOnly: 'inspect', prompt: 'Inspect the active drawing and summarize units, layers, entity counts, and extents.' },
  { label: '500x300 plate + dims', prompt: 'Draw a 500x300 mm mounting plate centered at (0,0) with four Ø20 bolt holes 40 mm from each corner and add outer dimensions on layer DIMENSIONS.' },
  { label: 'Audit & check', readOnly: true, prompt: 'Run an audit and overkill check (read-only first) and report any issues found.' },
  { label: 'Explain selection', readOnly: true, prompt: 'Inspect my currently selected entities and report their type, layer, dimensions, and coordinates.' },
];

export const AiAssistantPanel: React.FC<AiAssistantPanelProps> = ({
  hidden,
  activeTabId,
  activeTabRevision,
  tabCount,
  activeCommitIds,
  doc,
  selectedIds,
  canUndo,
  mutationBlockReason,
  getTabSnapshot,
  onGetVisibleBBox,
  onApplyDocument,
  onUndo,
  onCaptureCanvasSnapshot,
  onLog,
  onTestBridgeState,
  onOpenAgentConnect,
  onClose,
}) => {
  const { tr, trFmt, lang } = useUiI18n();
  const da = lang === 'da';
  const autoVoice = VOICE_LANGUAGES.find(v => v.code.startsWith((lang === 'no' ? 'nb' : lang) + '-'))?.code ?? 'en-US';
  const [settings, setSettings] = useState<AiAssistantSettings>(() => loadAiSettings(autoVoice));
  useEffect(() => {
    setSettings(prev => prev.followUiLanguage && prev.voiceLang !== autoVoice ? { ...prev, voiceLang: autoVoice } : prev);
  }, [autoVoice]);
  const endpointOrigin = useMemo(() => extractEndpointOrigin(settings.baseUrl) ?? '', [settings.baseUrl]);
  const [apiKey, setApiKey] = useState<string>(() => loadSessionApiKey(settings.baseUrl));
  const [handsFreeVoice, setHandsFreeVoice] = useState(false);

  const [showExamples, setShowExamples] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showBridge, setShowBridge] = useState(false);
  const probe = useRef<AbortController | null>(null);
  const [probeResult, setProbeResult] = useState('');
  const [checking, setChecking] = useState(false);
  useEffect(() => {
    setProbeResult('');
    setChecking(false);
    return () => { probe.current?.abort(); probe.current = null; };
  }, [settings.baseUrl, settings.preset, settings.model, apiKey, showSettings, hidden, lang]);

  const [messages, setMessages] = useState<AiChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [liveTraces, setLiveTraces] = useState<AiToolTrace[]>([]);
  const [lastAiCommit, setLastAiCommit] = useState<{ tabId: string; revision: number; msgId: string } | null>(null);

  // Voice state
  const voiceCaps = useMemo(() => getVoiceCapabilities(), []);
  const [voiceModeState, setVoiceModeState] = useState<'idle' | 'listening' | 'recording' | 'transcribing'>('idle');
  const [interimTranscript, setInterimTranscript] = useState('');
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [speakingMsgId, setSpeakingMsgId] = useState<string | null>(null);

  // Live Co-pilot Bridge state (OFF by default, strictly bound to the connecting tab!)
  const [bridgeUrl, setBridgeUrl] = useState('http://127.0.0.1:54321');
  const [bridgeToken, setBridgeToken] = useState('');
  const bridgeCodeRef = useRef<HTMLInputElement>(null);
  const [missingCode, setMissingCode] = useState(false);
  const [bridgeStatus, setBridgeStatus] = useState<LiveBridgeStatus>('disconnected');
  const [bridgeDetail, setBridgeDetail] = useState('');
  const [bridgeBoundTabId, setBridgeBoundTabId] = useState<string | null>(null);
  const [bridgeBoundTabName, setBridgeBoundTabName] = useState<string>('');
  const [bridgeHasConflict, setBridgeHasConflictRaw] = useState<boolean>(false);
  const setBridgeHasConflict = useCallback((val: boolean) => {
    if (val && typeof __FREE2DCAD_MUTANT_HARNESS__ !== 'undefined' && __FREE2DCAD_MUTANT_HARNESS__ && isMutantActive('M11_BRIDGE_CONFLICT_DROP')) {
      bridgeConflictRef.current = false;
      return;
    }
    setBridgeHasConflictRaw(val);
  }, []);
  const testSseConnectCountRef = useRef<number>(0);
  const testLastSseDocUpdateVersionRef = useRef<number | null>(null);
  const testLastSseDocUpdateCountRef = useRef<number>(0);
  const [hasBridgeHandle, setHasBridgeHandle] = useState<boolean>(false);
  const [bridgeManualOp, setBridgeManualOp] = useState<'push' | 'pull' | null>(null);

  const mountedRef = useRef(true);
  const hiddenRef = useRef(hidden);
  hiddenRef.current = hidden;
  const busyRef = useRef(false);
  const handsFreeVoiceRef = useRef(handsFreeVoice);
  handsFreeVoiceRef.current = handsFreeVoice;
  const micPendingRef = useRef(false);
  const micRequestIdRef = useRef(0);
  const recordingOriginTabIdRef = useRef<string | null>(null);
  const recordingVisionSnapshotRef = useRef<string | null>(null);
  const transcribeSessionIdRef = useRef(0);
  const transcribeAbortRef = useRef<AbortController | null>(null);
  const speechSessionIdRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const recognizerRef = useRef<SpeechRecognizerController | null>(null);
  const stoppingRecognizerRef = useRef<SpeechRecognizerController | null>(null);
  const recorderRef = useRef<AudioClipRecorderHandle | null>(null);
  const bridgeHandleRef = useRef<LiveBridgeClientHandle | null>(null);
  const bridgeConnectingRef = useRef<boolean>(false);
  const bridgeBoundTabIdRef = useRef<string | null>(null);
  const bridgeBoundTabNameRef = useRef<string>('');
  const bridgeServerEpochRef = useRef<string | null>(null);
  const bridgeServerVersionRef = useRef<number | null>(null);
  const bridgeSyncedUiRevRef = useRef<number | null>(null);
  const bridgeInFlightSyncRevRef = useRef<number | null>(null);
  const bridgeSyncInFlightRef = useRef<boolean>(false);
  const bridgeSyncPendingRef = useRef<boolean>(false);
  const bridgeAnchoredToServerRef = useRef<boolean>(false);
  const bridgeManualOpInFlightRef = useRef<boolean>(false);
  const bridgeManualOpRef = useRef<'push' | 'pull' | null>(null);
  const bridgeConnIdRef = useRef<number>(0);
  const bridgeOpSeqRef = useRef<number>(0);
  const sseVersionDuringManualOpRef = useRef<{ epoch: string | null; version: number } | null>(null);
  const sseVersionDuringAutoSyncRef = useRef<number | null>(null);
  const bridgeClientSessionIdRef = useRef<string>('');
  const bridgeClientUsedRef = useRef<boolean>(false);
  const retiredBridgeClientIdsRef = useRef<string[]>([]);
  const uiContextSeqRef = useRef<number>(0);
  const uiSyncSeqRef = useRef<number>(0);
  const bridgeConnectAbortRef = useRef<AbortController | null>(null);
  const bridgeSyncAbortRef = useRef<AbortController | null>(null);
  const bridgeManualAbortRef = useRef<AbortController | null>(null);
  const bridgeContextAbortRef = useRef<AbortController | null>(null);
  const bridgeContextDirtyRef = useRef<boolean>(false);
  const bridgeContextGenRef = useRef<number>(0);
  const bridgeContextAckGenRef = useRef<number>(0);
  const prevMutationBlockRef = useRef<string | null>(mutationBlockReason);
  const lastBridgeAppliedRef = useRef<{ tabId: string; revision: number; doc: CadDocument } | null>(null);
  const bridgeConflictRef = useRef<boolean>(false);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const activeCommitIdSet = useMemo(() => new Set(activeCommitIds ?? []), [activeCommitIds]);
  const activeCommitIdSetRef = useRef<ReadonlySet<string>>(activeCommitIdSet);
  activeCommitIdSetRef.current = activeCommitIdSet;

  // Always keep fresh refs so async AI turns, Voice callbacks & Live Bridge NEVER use stale closures!
  bridgeBoundTabNameRef.current = bridgeBoundTabName;
  const activeTabIdRef = useRef(activeTabId);
  activeTabIdRef.current = activeTabId;
  const activeTabRevRef = useRef(activeTabRevision);
  activeTabRevRef.current = activeTabRevision;
  const docRef = useRef(doc);
  docRef.current = doc;
  const selectedIdsRef = useRef(selectedIds);
  selectedIdsRef.current = selectedIds;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const apiKeyRef = useRef(apiKey);
  apiKeyRef.current = apiKey;
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const mutationBlockRef = useRef(mutationBlockReason);
  mutationBlockRef.current = mutationBlockReason;
  const getTabSnapshotRef = useRef(getTabSnapshot);
  getTabSnapshotRef.current = getTabSnapshot;
  const onGetVisibleBBoxRef = useRef(onGetVisibleBBox);
  onGetVisibleBBoxRef.current = onGetVisibleBBox;
  const onApplyDocumentRef = useRef(onApplyDocument);
  onApplyDocumentRef.current = onApplyDocument;
  const onCaptureSnapshotRef = useRef(onCaptureCanvasSnapshot);
  onCaptureSnapshotRef.current = onCaptureCanvasSnapshot;

  const buildUiContext = useCallback((targetTabId?: string): AgentUiContext => {
    const snap = targetTabId ? getTabSnapshotRef.current?.(targetTabId) ?? null : null;
    const cur = snap ? snap.doc : docRef.current;
    const sel = snap ? snap.selectedIds : selectedIdsRef.current;
    const blockReason = snap ? snap.mutationBlockReason : mutationBlockRef.current;
    return {
      connected: true,
      documentName: cur.name,
      currentLayer: cur.currentLayer,
      activeSpace: cur.activeSpace,
      selectedIds: Array.from(sel),
      camera: cur.camera,
      visibleBBox: onGetVisibleBBoxRef.current?.(cur) ?? null,
      units: cur.settings.units,
      mutationBlockReason: blockReason ?? null,
      updatedAt: new Date().toISOString(),
    };
  }, []);

  useEffect(() => {
    saveAiSettings(settings);
  }, [settings]);

  // Reload origin-scoped API key whenever endpoint origin changes so keys NEVER leak across providers!
  const prevOriginRef = useRef(endpointOrigin);
  useEffect(() => {
    if (prevOriginRef.current !== endpointOrigin) {
      prevOriginRef.current = endpointOrigin;
      const scoped = loadSessionApiKey(settings.baseUrl);
      setApiKey(scoped);
      apiKeyRef.current = scoped;
    }
  }, [endpointOrigin, settings.baseUrl]);

  const handleApiKeyChange = (val: string) => {
    setApiKey(val);
    if (val.trim()) setVoiceError(null);
    apiKeyRef.current = val;
    saveSessionApiKey(settingsRef.current.baseUrl, val);
  };

  useEffect(() => {
    if (!hidden && messages.length) {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [messages, liveTraces, hidden]);

  // Immediately sync read-only mode changes (Paper Space / TRACE / BEDIT) on the bound tab to MCP!
  useEffect(() => {
    const prevBlock = prevMutationBlockRef.current;
    prevMutationBlockRef.current = mutationBlockReason;
    const handle = bridgeHandleRef.current;
    const boundId = bridgeBoundTabIdRef.current;
    if (!handle || bridgeStatus !== 'connected' || !boundId || activeTabId !== boundId) return;
    const newlyEnteredProtectedMode = mutationBlockReason !== null && mutationBlockReason !== prevBlock;
    // Defer non-emergency immediate context posts while Connect/auto-sync/Push/Pull is in flight so they don't race its contextSeq without a serverVersion!
    if ((bridgeManualOpInFlightRef.current || bridgeSyncInFlightRef.current) && !newlyEnteredProtectedMode) {
      bridgeContextDirtyRef.current = true;
      return;
    }
    const exitedProtectedMode = prevBlock !== null && mutationBlockReason === null;
    if (exitedProtectedMode) {
      if (
        !bridgeManualOpInFlightRef.current &&
        !bridgeSyncInFlightRef.current &&
        bridgeAnchoredToServerRef.current &&
        !bridgeConflictRef.current
      ) {
        // Exiting TRACE / BEDIT / Paper Space: atomically clear block AND mirror any layer chosen while blocked!
        bridgeContextDirtyRef.current = false;
        flushBoundUiContextRef.current();
        return;
      }
      bridgeContextDirtyRef.current = true;
    } else if (
      mutationBlockReason &&
      (bridgeContextGenRef.current > bridgeContextAckGenRef.current || bridgeContextAbortRef.current !== null)
    ) {
      // Entering a protected mode aborted an in-flight/pending layer update — preserve dirty flag for exit!
      bridgeContextDirtyRef.current = true;
    }
    const seq = ++uiContextSeqRef.current;
    const includeVersion =
      bridgeAnchoredToServerRef.current &&
      !bridgeConflictRef.current &&
      bridgeServerVersionRef.current !== null;
    const ctxAc = new AbortController();
    bridgeContextAbortRef.current?.abort();
    bridgeContextAbortRef.current = ctxAc;
    void handle
      .sendUiContext(
        {
          ...buildUiContext(boundId),
          clientSessionId: bridgeClientSessionIdRef.current,
          contextSeq: seq,
          expectedServerEpoch: bridgeServerEpochRef.current,
          ...(includeVersion ? { expectedServerVersion: bridgeServerVersionRef.current } : {}),
        },
        ctxAc.signal,
      )
      .catch(() => {
        // ignore transient sync error / abort
      })
      .finally(() => {
        if (bridgeContextAbortRef.current === ctxAc) {
          bridgeContextAbortRef.current = null;
        }
      });
  }, [bridgeStatus, activeTabId, bridgeBoundTabId, mutationBlockReason, buildUiContext]);

  // Single-point UI context sender (layer, selection, camera, mode): works for active AND background bound tabs,
  // auto-retries once on version race, and defers cleanly while sync/Push/Pull is active!
  const flushBoundUiContext = useCallback(() => {
    const handle = bridgeHandleRef.current;
    const boundId = bridgeBoundTabIdRef.current;
    if (!handle || !boundId) return;
    if (bridgeManualOpInFlightRef.current || bridgeSyncInFlightRef.current) {
      bridgeContextDirtyRef.current = true;
      return;
    }
    const snap = getTabSnapshotRef.current?.(boundId);
    if (!snap) return;
    const syncedLayer = snap.doc.currentLayer;
    const snapBlockReason = snap.mutationBlockReason;
    const allowLayerSync =
      bridgeAnchoredToServerRef.current && !bridgeConflictRef.current && !snapBlockReason;
    if (!allowLayerSync && !bridgeConflictRef.current && (!bridgeAnchoredToServerRef.current || Boolean(snapBlockReason))) {
      bridgeContextDirtyRef.current = true;
    }
    const expectedEpoch = bridgeServerEpochRef.current;
    const expectedVersion = bridgeServerVersionRef.current;
    const sendExpectedVersion =
      bridgeAnchoredToServerRef.current && !bridgeConflictRef.current && expectedVersion !== null;
    const myOpSeq = bridgeOpSeqRef.current;
    const capturedContextGen = bridgeContextGenRef.current;
    const seq = ++uiContextSeqRef.current;
    const ctxAc = new AbortController();
    bridgeContextAbortRef.current?.abort();
    bridgeContextAbortRef.current = ctxAc;
    void handle
      .sendUiContext(
        {
          ...buildUiContext(boundId),
          clientSessionId: bridgeClientSessionIdRef.current,
          contextSeq: seq,
          expectedServerEpoch: expectedEpoch,
          ...(sendExpectedVersion ? { expectedServerVersion: expectedVersion } : {}),
          ...(allowLayerSync ? { syncCurrentLayer: true } : {}),
        },
        ctxAc.signal,
      )
      .then((ctxRes) => {
        if (
          !mountedRef.current ||
          bridgeHandleRef.current !== handle ||
          bridgeOpSeqRef.current !== myOpSeq
        ) {
          return;
        }
        if (!allowLayerSync || ctxRes.layerSynced) {
          if (capturedContextGen > bridgeContextAckGenRef.current) {
            bridgeContextAckGenRef.current = capturedContextGen;
          }
        }
        if (allowLayerSync && ctxRes.layerSynced) {
          if (
            lastBridgeAppliedRef.current &&
            lastBridgeAppliedRef.current.tabId === boundId &&
            lastBridgeAppliedRef.current.doc.currentLayer !== syncedLayer
          ) {
            lastBridgeAppliedRef.current = {
              ...lastBridgeAppliedRef.current,
              doc: { ...lastBridgeAppliedRef.current.doc, currentLayer: syncedLayer },
            };
          }
        } else if (allowLayerSync && !ctxRes.layerSynced && !bridgeConflictRef.current) {
          if (bridgeManualOpInFlightRef.current || bridgeSyncInFlightRef.current) {
            bridgeContextDirtyRef.current = true;
          } else if (
            bridgeServerVersionRef.current !== null &&
            expectedVersion !== null &&
            bridgeServerVersionRef.current !== expectedVersion
          ) {
            // Own sync or SSE bumped serverVersion while this /ui-context was in flight: retry once with latest version!
            flushBoundUiContextRef.current();
          }
        }
      })
      .catch(() => {
        if (!ctxAc.signal.aborted && mountedRef.current && bridgeHandleRef.current === handle) {
          bridgeContextDirtyRef.current = true;
        }
      })
      .finally(() => {
        if (bridgeContextAbortRef.current === ctxAc) {
          bridgeContextAbortRef.current = null;
        }
      });
  }, [buildUiContext]);

  const flushBoundUiContextRef = useRef(flushBoundUiContext);
  flushBoundUiContextRef.current = flushBoundUiContext;

  // Auto-sync live selection / layer / camera / active space context strictly for the bound tab
  useEffect(() => {
    const handle = bridgeHandleRef.current;
    const boundId = bridgeBoundTabIdRef.current;
    if (!handle || bridgeStatus !== 'connected' || !boundId || activeTabId !== boundId) return;
    const scheduledOpSeq = bridgeOpSeqRef.current;
    const scheduledInConflict = bridgeConflictRef.current;
    bridgeContextGenRef.current++;
    let timerFired = false;
    const timer = window.setTimeout(() => {
      timerFired = true;
      if (bridgeBoundTabIdRef.current !== boundId || bridgeHandleRef.current !== handle) return;
      // Ignore stale pre-Pull/pre-Push/pre-Connect timers AND pre-conflict timers if a conflict started while debouncing!
      if (bridgeOpSeqRef.current !== scheduledOpSeq) return;
      if (!scheduledInConflict && bridgeConflictRef.current) return;
      if (bridgeManualOpInFlightRef.current || bridgeSyncInFlightRef.current) {
        bridgeContextDirtyRef.current = true;
        return;
      }
      flushBoundUiContextRef.current();
    }, 150);
    return () => {
      window.clearTimeout(timer);
      // If the user switched to another tab before the 150 ms debounce fired, flush bound tab context immediately!
      if (
        !timerFired &&
        mountedRef.current &&
        bridgeHandleRef.current === handle &&
        bridgeBoundTabIdRef.current === boundId &&
        bridgeOpSeqRef.current === scheduledOpSeq &&
        !(!scheduledInConflict && bridgeConflictRef.current) &&
        activeTabIdRef.current !== boundId
      ) {
        flushBoundUiContextRef.current();
      }
    };
  }, [
    bridgeStatus,
    activeTabId,
    bridgeBoundTabId,
    mutationBlockReason,
    doc.name,
    doc.currentLayer,
    doc.activeSpace,
    doc.settings.units,
    doc.camera.x,
    doc.camera.y,
    doc.camera.zoom,
    selectedIds,
    buildUiContext,
  ]);

  // Single-flight serialized auto-sync runner: rapid manual edits coalesce cleanly and NEVER self-conflict with 409!
  const flushBoundAutoSync = useCallback(async () => {
    const handle = bridgeHandleRef.current;
    const boundId = bridgeBoundTabIdRef.current;
    if (!handle || !boundId || bridgeConflictRef.current || bridgeManualOpInFlightRef.current) return;

    if (bridgeSyncInFlightRef.current) {
      bridgeSyncPendingRef.current = true;
      return;
    }

    const snap = getTabSnapshotRef.current?.(boundId);
    if (!snap || snap.mutationBlockReason) return;

    const lastApplied = lastBridgeAppliedRef.current;
    if (
      !(typeof __FREE2DCAD_MUTANT_HARNESS__ !== 'undefined' && __FREE2DCAD_MUTANT_HARNESS__ && isMutantActive('M12_BRIDGE_ECHO_LOOP')) &&
      lastApplied &&
      lastApplied.tabId === boundId &&
      lastApplied.revision === snap.editRevision
    ) {
      return;
    }

    const revToSync = snap.editRevision;
    const docToSync = snap.doc;
    const expectedEpoch = bridgeServerEpochRef.current;
    const expectedVersion = bridgeServerVersionRef.current;
    const myOpSeq = bridgeOpSeqRef.current;
    const syncSeq = ++uiSyncSeqRef.current;
    const contextSeq = ++uiContextSeqRef.current;
    const syncAc = new AbortController();

    const capturedContextGen = bridgeContextGenRef.current;
    const hadPendingContext =
      capturedContextGen > bridgeContextAckGenRef.current ||
      bridgeContextAbortRef.current !== null ||
      bridgeContextDirtyRef.current;
    bridgeContextAbortRef.current?.abort();
    bridgeContextAbortRef.current = null;
    bridgeContextDirtyRef.current = false;
    bridgeSyncInFlightRef.current = true;
    bridgeSyncPendingRef.current = false;
    sseVersionDuringAutoSyncRef.current = null;
    bridgeInFlightSyncRevRef.current = revToSync;
    bridgeSyncAbortRef.current = syncAc;
    let syncSucceeded = false;

    try {
      const syncRes = await handle.syncDocumentToBridge(docToSync, buildUiContext(boundId), {
        uiRevision: revToSync,
        clientSessionId: bridgeClientSessionIdRef.current,
        syncSeq,
        contextSeq,
        expectedServerEpoch: expectedEpoch,
        expectedServerVersion: expectedVersion,
        force: false,
        signal: syncAc.signal,
      });
      if (bridgeOpSeqRef.current === myOpSeq && bridgeInFlightSyncRevRef.current === revToSync) {
        bridgeInFlightSyncRevRef.current = null;
      }
      if (
        !mountedRef.current ||
        bridgeHandleRef.current !== handle ||
        bridgeBoundTabIdRef.current !== boundId ||
        bridgeOpSeqRef.current !== myOpSeq
      ) {
        return;
      }
      if (bridgeConflictRef.current) return;
      const sseSeenVer = sseVersionDuringAutoSyncRef.current;
      sseVersionDuringAutoSyncRef.current = null;
      if (
        sseSeenVer !== null &&
        syncRes.serverVersion !== null &&
        sseSeenVer > syncRes.serverVersion &&
        (bridgeServerVersionRef.current === null || sseSeenVer > bridgeServerVersionRef.current)
      ) {
        bridgeServerVersionRef.current = sseSeenVer;
        bridgeAnchoredToServerRef.current = false;
        bridgeConflictRef.current = true;
        setBridgeHasConflict(true);
        setBridgeDetail('MCP received a newer edit while sync was in flight — click Push to MCP or Pull to resolve.');
        return;
      }
      syncSucceeded = true;
      bridgeAnchoredToServerRef.current = true;
      if (capturedContextGen > bridgeContextAckGenRef.current) {
        bridgeContextAckGenRef.current = capturedContextGen;
      }
      if (syncRes.serverEpoch) bridgeServerEpochRef.current = syncRes.serverEpoch;
      // Never downgrade serverVersion / lastBridgeApplied if a newer SSE update already arrived!
      const alreadyAdvanced =
        bridgeServerVersionRef.current !== null &&
        syncRes.serverVersion !== null &&
        syncRes.serverVersion < bridgeServerVersionRef.current;
      if (!alreadyAdvanced) {
        if (syncRes.serverVersion !== null) bridgeServerVersionRef.current = syncRes.serverVersion;
        bridgeSyncedUiRevRef.current = revToSync;
        lastBridgeAppliedRef.current = { tabId: boundId, revision: revToSync, doc: docToSync };
        bridgeBoundTabNameRef.current = docToSync.name;
        setBridgeBoundTabName(docToSync.name);
        setBridgeDetail(`Synced "${docToSync.name}" to MCP server.`);
      }
    } catch (err) {
      if (bridgeOpSeqRef.current === myOpSeq && bridgeInFlightSyncRevRef.current === revToSync) {
        bridgeInFlightSyncRevRef.current = null;
      }
      if (
        !mountedRef.current ||
        bridgeHandleRef.current !== handle ||
        bridgeBoundTabIdRef.current !== boundId ||
        bridgeOpSeqRef.current !== myOpSeq
      ) {
        return;
      }
      const sseSeenVer = sseVersionDuringAutoSyncRef.current;
      sseVersionDuringAutoSyncRef.current = null;
      bridgeSyncPendingRef.current = false;
      if (err instanceof LiveBridgeConflictError) {
        if (err.serverEpoch && err.serverEpoch !== bridgeServerEpochRef.current) {
          bridgeServerEpochRef.current = err.serverEpoch;
          bridgeAnchoredToServerRef.current = false;
        }
        if (err.serverVersion !== null) {
          bridgeServerVersionRef.current = err.serverVersion;
        }
        if (!(typeof __FREE2DCAD_MUTANT_HARNESS__ !== 'undefined' && __FREE2DCAD_MUTANT_HARNESS__ && isMutantActive('M11_BRIDGE_CONFLICT_DROP'))) {
          bridgeConflictRef.current = true;
          setBridgeHasConflict(true);
          setBridgeDetail(`Conflict: ${err.message} Click Push to MCP or Pull to resolve.`);
        }
      } else if (sseSeenVer !== null && (expectedVersion === null || sseSeenVer > expectedVersion)) {
        bridgeServerVersionRef.current = Math.max(bridgeServerVersionRef.current ?? 0, sseSeenVer);
        bridgeAnchoredToServerRef.current = false;
        bridgeConflictRef.current = true;
        setBridgeHasConflict(true);
        setBridgeDetail(
          `Sync error: ${err instanceof Error ? err.message : String(err)} (MCP also changed — click Push to MCP or Pull to resolve.)`,
        );
      } else {
        const cleanErrMsg = (err instanceof Error ? err.message : String(err)).replace(/\.+$/, '');
        setBridgeDetail(`Sync error: ${cleanErrMsg} — click Push to MCP to retry.`);
      }
    } finally {
      if (bridgeSyncAbortRef.current === syncAc) {
        bridgeSyncAbortRef.current = null;
      }
      if (bridgeOpSeqRef.current === myOpSeq) {
        bridgeSyncInFlightRef.current = false;
        sseVersionDuringAutoSyncRef.current = null;
        if (
          mountedRef.current &&
          bridgeHandleRef.current === handle &&
          bridgeBoundTabIdRef.current === boundId &&
          !bridgeConflictRef.current &&
          !bridgeManualOpInFlightRef.current
        ) {
          const latestSnap = getTabSnapshotRef.current?.(boundId);
          const curApplied = lastBridgeAppliedRef.current;
          const stillDirty =
            Boolean(latestSnap && !latestSnap.mutationBlockReason) &&
            (!curApplied || curApplied.tabId !== boundId || curApplied.revision !== latestSnap!.editRevision);
          const layerDrifted = Boolean(
            latestSnap &&
              !latestSnap.mutationBlockReason &&
              curApplied &&
              curApplied.tabId === boundId &&
              curApplied.doc.currentLayer !== latestSnap.doc.currentLayer,
          );
          if (syncSucceeded && (bridgeSyncPendingRef.current || stillDirty)) {
            bridgeSyncPendingRef.current = false;
            void flushBoundAutoSync();
          } else {
            bridgeSyncPendingRef.current = false;
            if (
              bridgeContextDirtyRef.current ||
              layerDrifted ||
              (!syncSucceeded && hadPendingContext) ||
              bridgeContextGenRef.current > bridgeContextAckGenRef.current
            ) {
              bridgeContextDirtyRef.current = false;
              flushBoundUiContextRef.current();
            }
          }
        } else {
          bridgeSyncPendingRef.current = false;
          if (
            mountedRef.current &&
            bridgeHandleRef.current === handle &&
            bridgeBoundTabIdRef.current === boundId &&
            !bridgeManualOpInFlightRef.current &&
            !syncSucceeded &&
            (bridgeContextDirtyRef.current ||
              hadPendingContext ||
              bridgeContextGenRef.current > bridgeContextAckGenRef.current)
          ) {
            bridgeContextDirtyRef.current = false;
            flushBoundUiContextRef.current();
          }
        }
      }
    }
  }, [buildUiContext]);

  const flushBoundAutoSyncRef = useRef(flushBoundAutoSync);
  flushBoundAutoSyncRef.current = flushBoundAutoSync;

  // Auto-sync local UI drawing edits back to Live Bridge ONLY for the bound tab and ONLY when no conflict is pending!
  useEffect(() => {
    const handle = bridgeHandleRef.current;
    const boundId = bridgeBoundTabIdRef.current;
    if (!handle || bridgeStatus !== 'connected' || !boundId || activeTabId !== boundId) return;
    if (mutationBlockReason || bridgeConflictRef.current || bridgeManualOpInFlightRef.current) return;
    const lastApplied = lastBridgeAppliedRef.current;
    if (
      !(typeof __FREE2DCAD_MUTANT_HARNESS__ !== 'undefined' && __FREE2DCAD_MUTANT_HARNESS__ && isMutantActive('M12_BRIDGE_ECHO_LOOP')) &&
      lastApplied &&
      lastApplied.tabId === boundId &&
      lastApplied.revision === activeTabRevision
    ) {
      return;
    }
    const scheduledOpSeq = bridgeOpSeqRef.current;
    let timerFired = false;
    const timer = window.setTimeout(() => {
      timerFired = true;
      const runFlush = () => {
        if (
          bridgeHandleRef.current !== handle ||
          bridgeBoundTabIdRef.current !== boundId ||
          bridgeOpSeqRef.current !== scheduledOpSeq
        ) {
          return;
        }
        void flushBoundAutoSyncRef.current();
      };
      if (TEST_HOOKS_ENABLED) {
        void waitBridgeDebounceGate().then(runFlush);
      } else {
        runFlush();
      }
    }, 50);
    return () => {
      window.clearTimeout(timer);
      // If the user switches to another tab before the 50 ms debounce fires, flush the bound tab's edit immediately!
      if (
        !timerFired &&
        mountedRef.current &&
        bridgeHandleRef.current === handle &&
        bridgeBoundTabIdRef.current === boundId &&
        bridgeOpSeqRef.current === scheduledOpSeq &&
        activeTabIdRef.current !== boundId &&
        !bridgeConflictRef.current &&
        !bridgeManualOpInFlightRef.current
      ) {
        void flushBoundAutoSyncRef.current();
      }
    };
  }, [bridgeStatus, activeTabId, activeTabRevision, mutationBlockReason]);

  // Stop active voice / audio capture & abort pending Whisper transcription cleanly when panel is hidden
  useEffect(() => {
    if (hidden) {
      speechSessionIdRef.current++;
      micRequestIdRef.current++;
      transcribeSessionIdRef.current++;
      transcribeAbortRef.current?.abort();
      transcribeAbortRef.current = null;
      recognizerRef.current?.abort();
      recognizerRef.current = null;
      stoppingRecognizerRef.current?.abort();
      stoppingRecognizerRef.current = null;
      recorderRef.current?.cancel();
      recorderRef.current = null;
      setVoiceModeState('idle');
      setInterimTranscript('');
    }
  }, [hidden]);

  // Clean up all active resources on full unmount
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      speechSessionIdRef.current++;
      micRequestIdRef.current++;
      transcribeSessionIdRef.current++;
      transcribeAbortRef.current?.abort();
      transcribeAbortRef.current = null;
      abortRef.current?.abort();
      recognizerRef.current?.abort();
      recognizerRef.current = null;
      stoppingRecognizerRef.current?.abort();
      stoppingRecognizerRef.current = null;
      recorderRef.current?.cancel();
      recorderRef.current = null;
      bridgeConnIdRef.current++;
      bridgeOpSeqRef.current++;
      bridgeConnectAbortRef.current?.abort();
      bridgeConnectAbortRef.current = null;
      bridgeSyncAbortRef.current?.abort();
      bridgeSyncAbortRef.current = null;
      bridgeManualAbortRef.current?.abort();
      bridgeManualAbortRef.current = null;
      bridgeContextAbortRef.current?.abort();
      bridgeContextAbortRef.current = null;
      if (bridgeClientSessionIdRef.current) {
        bridgeHandleRef.current?.retireClient(bridgeClientSessionIdRef.current);
      }
      bridgeHandleRef.current?.disconnect();
      bridgeHandleRef.current = null;
      bridgeBoundTabIdRef.current = null;
      stopSpeaking();
    };
  }, []);

  const handleDisconnectBridgeRef = useRef<(reason?: string) => void>(() => {});

  // Retire our bridge client ID on browser tab close / page unload so another connected client is never left blocked!
  // On back/forward-cache restore (`pageshow` with `persisted`), disconnect any stale bridge handle cleanly so UI never appears silently connected.
  useEffect(() => {
    const handlePageHide = (ev: PageTransitionEvent) => {
      if (ev.persisted) return;
      if (bridgeClientSessionIdRef.current && bridgeClientUsedRef.current) {
        bridgeHandleRef.current?.retireClient(bridgeClientSessionIdRef.current);
      }
    };
    const handlePageShow = (ev: PageTransitionEvent) => {
      if (ev.persisted && (bridgeHandleRef.current || bridgeConnectingRef.current)) {
        handleDisconnectBridgeRef.current('Page restored from browser cache — click Connect to resume.');
      }
    };
    window.addEventListener('pagehide', handlePageHide);
    window.addEventListener('pageshow', handlePageShow);
    return () => {
      window.removeEventListener('pagehide', handlePageHide);
      window.removeEventListener('pageshow', handlePageShow);
    };
  }, []);

  const updateSettings = useCallback((patch: Partial<AiAssistantSettings>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
  }, []);

  const handlePresetChange = (presetId: AiProviderPresetId) => {
    const next = switchAiPreset(settings, presetId);
    setSettings(next);
    const nextKey = loadSessionApiKey(next.baseUrl);
    setApiKey(nextKey);
    apiKeyRef.current = nextKey;
    prevOriginRef.current = extractEndpointOrigin(next.baseUrl) ?? '';
    setVoiceError(null);
  };

  // Only an explicit click may contact the models endpoint. Never send the
  // drawing or infer that chat/tool use works from this lightweight check.
  const testConnection = async () => {
    if (probe.current) return;
    if (!endpointOrigin || endpointOrigin !== prevOriginRef.current) {
      setProbeResult(tr('Check the address and access in AI settings.', 'aiStart'));
      return;
    }
    if (settings.preset === 'openai' && !apiKey.trim()) {
      setProbeResult(tr('Enter your OpenAI API key.', 'aiStart'));
      return;
    }
    const controller = new AbortController();
    probe.current = controller;
    setChecking(true);
    setProbeResult(tr('Testing…'));
    const timer = setTimeout(() => controller.abort(), 10000);
    try {
      const response = await fetch(validateEndpointBaseUrl(settings.baseUrl) + '/models', {
        headers: apiKey.trim() ? { Authorization: 'Bearer ' + apiKey.trim() } : {},
        signal: controller.signal, credentials: 'omit', redirect: 'error', cache: 'no-store',
      });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      const body = await response.json().catch(() => null);
      if (probe.current !== controller) return;
      if (!Array.isArray(body?.data)) {
        setProbeResult(tr('Check the address and access in AI settings.', 'aiStart'));
      } else {
        const listed = body.data.some((item: { id?: string }) => item?.id === settings.model.trim());
        setProbeResult(listed
          ? tr('Connected. Model listed.', 'aiStart')
          : tr('Connected. Model not listed. Choose another model in AI settings.', 'aiStart'));
      }
    } catch (e) {
      if (probe.current !== controller) return;
      const message = e instanceof Error ? e.message : '';
      setProbeResult(aiRequestError(controller.signal.aborted ? 'Failed to fetch' : message, settings.preset, lang));
    } finally {
      clearTimeout(timer);
      if (probe.current === controller) {
        probe.current = null;
        setChecking(false);
      }
    }
  };

  const handleSpeakMessage = useCallback(
    (msgId: string, text: string) => {
      if (speakingMsgId === msgId) {
        stopSpeaking();
        setSpeakingMsgId(null);
        return;
      }
      const started = speakText(text, {
        lang: settingsRef.current.voiceLang,
        onStart: () => {
          if (mountedRef.current) setSpeakingMsgId(msgId);
        },
        onEnd: () => {
          if (mountedRef.current) setSpeakingMsgId((cur) => (cur === msgId ? null : cur));
        },
        onError: () => {
          if (mountedRef.current) setSpeakingMsgId((cur) => (cur === msgId ? null : cur));
        },
      });
      if (!started) {
        setVoiceError('Speech synthesis is not available in this browser.');
      }
    },
    [speakingMsgId],
  );

  const sendPrompt = useCallback(
    async (
      rawPrompt: string,
      viaVoice = false,
      explicitOriginTabId?: string,
      capturedVisionSnapshot?: string | null,
      clearComposer = !viaVoice,
      readOnly: boolean | 'inspect' = false,
    ) => {
      const prompt = rawPrompt.trim();
      if (!prompt) return;
      // Synchronous busyRef check prevents concurrent AI turns from stale voice callbacks!
      if (busyRef.current) {
        if (viaVoice) {
          setInput((prev) => (prev.trim() ? `${prev.trim()} ${prompt}` : prompt));
          setVoiceError('AI is busy — dictated prompt placed in the input box.');
        }
        return;
      }

      // Bind this AI turn strictly to the originating tab ID and edit revision!
      const originTabId = explicitOriginTabId ?? activeTabIdRef.current;
      const originSnap = explicitOriginTabId
        ? getTabSnapshotRef.current?.(originTabId) ?? null
        : getTabSnapshotRef.current?.(originTabId) ?? {
            doc: docRef.current,
            editRevision: activeTabRevRef.current,
            selectedIds: selectedIdsRef.current,
            mutationBlockReason: mutationBlockRef.current,
            activeCommitIds: Array.from(activeCommitIdSetRef.current),
          };
      if (!originSnap) {
        setVoiceError('Original drawing tab was closed before voice command could run.');
        return;
      }

      const curSettings = settingsRef.current;
      const curOriginKey = loadSessionApiKey(curSettings.baseUrl) ||
        (prevOriginRef.current === extractEndpointOrigin(curSettings.baseUrl) ? apiKeyRef.current : '');
      if (curSettings.preset === 'openai' && !curOriginKey.trim()) {
        if (!clearComposer) setInput(prompt);
        setShowBridge(false);
        setShowSettings(true);
        setVoiceError(tr('Enter your OpenAI API key.', 'aiStart'));
        return;
      }
      setShowSettings(false);
      setShowBridge(false);
      setProbeResult('');
      busyRef.current = true;
      stopSpeaking();
      setSpeakingMsgId(null);
      setVoiceError(null);
      // Preserve any typed draft in the composer when hands-free voice or starter chips submit!
      if (clearComposer) setInput('');
      setBusy(true);
      setLiveTraces([]);

      const originBaseRevision = originSnap.editRevision;
      const originDoc = originSnap.doc;
      const originBlockReason = originSnap.mutationBlockReason || (readOnly
        ? (da ? 'Denne forespørgsel er skrivebeskyttet.' : 'This request is read-only.')
        : null);
      const originActiveCommits = new Set(originSnap.activeCommitIds ?? activeCommitIdSetRef.current);
      trackActivity('chat');
      const userMsg: AiChatMessage = {
        id: makeMsgId(),
        role: 'user',
        content: prompt,
        timestamp: new Date().toISOString(),
        viaVoice,
      };
      const priorHistory = messagesRef.current;
      setMessages((prev) => [...prev, userMsg]);

      const ac = new AbortController();
      abortRef.current = ac;

      try {
        // NEVER capture the wrong tab's canvas when a voice turn is pinned to a non-active tab!
        const snapshot = curSettings.attachVisionSnapshot
          ? originTabId === activeTabIdRef.current
            ? onCaptureSnapshotRef.current?.() ?? null
            : capturedVisionSnapshot ?? null
          : null;

        const result = await runAiAssistantTurn({
          doc: originDoc,
          history: priorHistory,
          activeCommitIds: originActiveCommits,
          userPrompt: prompt,
          settings: curSettings,
          apiKey: curOriginKey,
          uiContext: buildUiContext(originTabId),
          mutationBlockReason: originBlockReason,
          canvasSnapshotDataUrl: snapshot,
          signal: ac.signal,
          onToolEvent: (trace) => {
            if (mountedRef.current) setLiveTraces((prev) => [...prev, trace]);
          },
        });

        let appliedMutation = false;
        let warningMsg: string | undefined;
        let committedId: string | undefined;
        const assistantId = makeMsgId();

        if (result.mutated && !originBlockReason) {
          const toolNames = Array.from(
            new Set(result.toolTraces.filter((t) => t.mutated).map((t) => t.name)),
          ).join(', ');
          const commitToken = `ai_${assistantId}`;
          const commitRes = onApplyDocumentRef.current({
            tabId: originTabId,
            baseRevision: originBaseRevision,
            nextDoc: result.nextDoc,
            baseDoc: originDoc,
            commitId: commitToken,
            logSummary: `AI Assistant updated drawing (${toolNames || 'CAD tools'}).`,
            source: 'ai',
          });
          if (commitRes.applied && commitRes.committedRevision !== undefined) {
            appliedMutation = true;
            committedId = commitToken;
            setLastAiCommit({ tabId: originTabId, revision: commitRes.committedRevision, msgId: assistantId });
          } else {
            appliedMutation = false;
            warningMsg =
              commitRes.reason ||
              'Changes were NOT applied because the drawing changed while AI was running.';
          }
        } else if (originBlockReason && (result.mutated || result.toolTraces.some((t) => !t.ok))) {
          // Even if the model replies optimistically after an editing-mode guard blocked its tool, show a prominent warning!
          warningMsg = (da ? 'Ingen ændringer blev udført. ' : 'No changes were applied: ') + originBlockReason;
        }

        const blockedWrite = readOnly && !originSnap.mutationBlockReason &&
          result.toolTraces.some(trace => !trace.ok && trace.summary === originBlockReason);
        if (blockedWrite) {
          warningMsg = da
            ? 'Modellen forsøgte at ændre tegningen. Forespørgslen er skrivebeskyttet, så intet blev ændret.'
            : 'The model tried to edit the drawing. This request is read-only, so nothing changed.';
        }
        // A provider can claim success even though its write was blocked during inspection.
        const reply = readOnly === 'inspect' && warningMsg ? inspectionSummary(originDoc, da) : result.reply;
        const assistantMsg: AiChatMessage = {
          id: assistantId,
          role: 'assistant',
          content: reply,
          timestamp: new Date().toISOString(),
          toolTraces: blockedWrite
            ? result.toolTraces.filter(trace => trace.ok || trace.summary !== originBlockReason)
            : result.toolTraces,
          mutatedDoc: appliedMutation,
          ...(committedId ? { commitId: committedId, commitTabId: originTabId } : {}),
          ...(warningMsg ? { warning: warningMsg } : {}),
        };
        if (mountedRef.current) {
          setMessages((prev) => [...prev, assistantMsg]);
        }

        if (curSettings.autoSpeak && voiceCaps.speechSynthesis && mountedRef.current) {
          speakText(warningMsg ? `${warningMsg}. ${reply}` : reply, {
            lang: curSettings.voiceLang,
            onStart: () => {
              if (mountedRef.current) setSpeakingMsgId(assistantId);
            },
            onEnd: () => {
              if (mountedRef.current) setSpeakingMsgId((cur) => (cur === assistantId ? null : cur));
            },
            onError: () => {
              if (mountedRef.current) setSpeakingMsgId((cur) => (cur === assistantId ? null : cur));
            },
          });
        }
      } catch (err) {
        const isAbort = err instanceof DOMException && err.name === 'AbortError';
        const rawErr = err instanceof Error ? err.message : String(err);
        const friendlyErr = isAbort ? (da ? 'Anmodning annulleret.' : 'Request cancelled.')
          : aiRequestError(rawErr, curSettings.preset, lang);

        if (mountedRef.current) {
          setMessages((prev) => [
            ...prev,
            {
              id: makeMsgId(),
              role: 'assistant',
              content: friendlyErr,
              timestamp: new Date().toISOString(),
              error: true,
            },
          ]);
        }
      } finally {
        abortRef.current = null;
        busyRef.current = false;
        if (mountedRef.current) {
          setBusy(false);
          setLiveTraces([]);
          setVoiceError((prev) => (prev?.startsWith('AI is busy') ? null : prev));
        }
      }
    },
    [buildUiContext, voiceCaps.speechSynthesis, da, lang, tr],
  );

  const handleStopGeneration = () => {
    abortRef.current?.abort();
  };

  const handleToggleVoiceInput = async () => {
    if (micPendingRef.current) return;
    setVoiceError(null);
    stopSpeaking();
    setSpeakingMsgId(null);

    // Stop active browser speech recognizer cleanly WITHOUT invalidating its final transcript!
    if (voiceModeState === 'listening') {
      const curRec = recognizerRef.current;
      recognizerRef.current = null;
      stoppingRecognizerRef.current = curRec;
      curRec?.stop();
      setVoiceModeState('idle');
      setInterimTranscript('');
      return;
    }

    // Prevent spawning a second orphaned recognizer if user double-clicks before `onstart` fires
    if (recognizerRef.current) {
      return;
    }

    // Stop active Whisper audio recorder and transcribe (session-bound, abortable on panel hide, origin-tab-pinned at START!)
    if (voiceModeState === 'recording') {
      const rec = recorderRef.current;
      recorderRef.current = null;
      if (!rec) {
        setVoiceModeState('idle');
        return;
      }
      const originTabId = recordingOriginTabIdRef.current ?? activeTabIdRef.current;
      // Refresh Vision snapshot ONLY if the originating tab is currently visible; otherwise reuse snapshot captured at start!
      const originVisionSnap = settingsRef.current.attachVisionSnapshot
        ? activeTabIdRef.current === originTabId
          ? onCaptureSnapshotRef.current?.() ?? recordingVisionSnapshotRef.current
          : recordingVisionSnapshotRef.current
        : null;
      recordingOriginTabIdRef.current = null;
      recordingVisionSnapshotRef.current = null;

      const myTranscribeId = ++transcribeSessionIdRef.current;
      transcribeAbortRef.current?.abort();
      const transcribeAc = new AbortController();
      transcribeAbortRef.current = transcribeAc;
      setVoiceModeState('transcribing');
      try {
        const { blob } = await rec.stop();
        if (!mountedRef.current || hiddenRef.current || transcribeSessionIdRef.current !== myTranscribeId) {
          return;
        }
        const curSettings = settingsRef.current;
        const transcript = await transcribeAudioViaWhisperEndpoint({
          blob,
          baseUrl: curSettings.baseUrl,
          apiKey: loadSessionApiKey(curSettings.baseUrl) ||
            (prevOriginRef.current === extractEndpointOrigin(curSettings.baseUrl) ? apiKeyRef.current : ''),
          model: curSettings.whisperModel,
          lang: curSettings.voiceLang,
          signal: transcribeAc.signal,
        });
        if (!mountedRef.current || hiddenRef.current || transcribeSessionIdRef.current !== myTranscribeId) {
          return;
        }
        if (!transcript) {
          setVoiceError('No speech recognized in audio clip.');
        } else if (handsFreeVoiceRef.current) {
          // Pin hands-free submission & Vision snapshot strictly to the originating tab!
          void sendPrompt(transcript, true, originTabId, originVisionSnap);
        } else {
          setInput((prev) => (prev.trim() ? `${prev.trim()} ${transcript}` : transcript));
          if (busyRef.current) {
            setVoiceError('AI is busy — dictated prompt placed in the input box.');
          }
        }
      } catch (err) {
        const isAbort = err instanceof DOMException && err.name === 'AbortError';
        if (!isAbort && mountedRef.current && !hiddenRef.current && transcribeSessionIdRef.current === myTranscribeId) {
          setVoiceError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (transcribeAbortRef.current === transcribeAc) {
          transcribeAbortRef.current = null;
        }
        // Only transition to idle if this transcription is still the latest voice session (never clobber a newly started recording!)
        if (mountedRef.current && transcribeSessionIdRef.current === myTranscribeId) {
          setVoiceModeState('idle');
        }
      }
      return;
    }

    if (voiceModeState === 'transcribing') return;

    const useWhisper = settings.useWhisperFallback || !voiceCaps.webSpeechRecognition;
    if (!useWhisper && voiceCaps.webSpeechRecognition) {
      // Abort any previous recognizer still draining onstop before starting a fresh session
      stoppingRecognizerRef.current?.abort();
      stoppingRecognizerRef.current = null;
      const speechOriginTabId = activeTabIdRef.current;
      const speechOriginSnap = settingsRef.current.attachVisionSnapshot
        ? onCaptureSnapshotRef.current?.() ?? null
        : null;
      const mySessionId = ++speechSessionIdRef.current;
      const rec = createBrowserSpeechRecognizer({
        lang: settings.voiceLang,
        onStart: () => {
          if (!mountedRef.current || hiddenRef.current || speechSessionIdRef.current !== mySessionId) return;
          setVoiceModeState('listening');
          setInterimTranscript('');
        },
        onInterim: (text) => {
          if (!mountedRef.current || hiddenRef.current || speechSessionIdRef.current !== mySessionId) return;
          setInterimTranscript(text);
        },
        onFinal: (text) => {
          if (!mountedRef.current || hiddenRef.current || speechSessionIdRef.current !== mySessionId) return;
          setInterimTranscript('');
          if (handsFreeVoiceRef.current) {
            void sendPrompt(text, true, speechOriginTabId, speechOriginSnap);
          } else {
            setInput((prev) => (prev.trim() ? `${prev.trim()} ${text}` : text));
            if (busyRef.current) {
              setVoiceError('AI is busy — dictated prompt placed in the input box.');
            }
          }
        },
        onError: (msg) => {
          if (stoppingRecognizerRef.current === rec) stoppingRecognizerRef.current = null;
          if (!mountedRef.current || speechSessionIdRef.current !== mySessionId) return;
          if (recognizerRef.current === rec) recognizerRef.current = null;
          setVoiceError(msg);
          setVoiceModeState('idle');
          setInterimTranscript('');
        },
        onEnd: () => {
          if (stoppingRecognizerRef.current === rec) stoppingRecognizerRef.current = null;
          // Stale onEnd from a previously stopped recognizer NEVER resets a newly started session!
          if (!mountedRef.current || speechSessionIdRef.current !== mySessionId) return;
          if (recognizerRef.current === rec) recognizerRef.current = null;
          setVoiceModeState('idle');
          setInterimTranscript('');
        },
      });
      if (rec) {
        recognizerRef.current = rec;
        try {
          rec.start();
        } catch (err) {
          if (speechSessionIdRef.current === mySessionId) {
            recognizerRef.current = null;
            setVoiceModeState('idle');
            setVoiceError(err instanceof Error ? err.message : 'Unable to start voice recognition.');
          }
        }
        return;
      }
    }

    // Whisper MediaRecorder fallback with strict origin-tab capture at START + double-click + hide/reopen + unmount leak protection!
    if (voiceCaps.mediaRecorder) {
      const startTabId = activeTabIdRef.current;
      const startVisionSnap = settingsRef.current.attachVisionSnapshot
        ? onCaptureSnapshotRef.current?.() ?? null
        : null;
      const myMicReqId = ++micRequestIdRef.current;
      micPendingRef.current = true;
      try {
        const handle = await startAudioClipRecorder();
        if (!mountedRef.current || hiddenRef.current || micRequestIdRef.current !== myMicReqId) {
          handle.cancel();
          return;
        }
        recordingOriginTabIdRef.current = startTabId;
        recordingVisionSnapshotRef.current = startVisionSnap;
        recorderRef.current = handle;
        setVoiceModeState('recording');
      } catch (err) {
        if (mountedRef.current && !hiddenRef.current && micRequestIdRef.current === myMicReqId) {
          setVoiceError(err instanceof Error ? err.message : 'Unable to access microphone.');
          setVoiceModeState('idle');
        }
      } finally {
        micPendingRef.current = false;
      }
      return;
    }

    setVoiceError(
      'Voice input is unavailable in this browser/session. Use Edge/Chrome with microphone permission, or type directly.',
    );
  };

  // Live Co-pilot Bridge actions (strictly bound to connecting tab, serverEpoch/serverVersion optimistic locking, session "default")
  const handleConnectBridge = async () => {
    if (bridgeConnectingRef.current) return;
    if (!bridgeToken.trim()) {
      setMissingCode(true);
      bridgeCodeRef.current?.focus();
      return;
    }
    bridgeConnectingRef.current = true;
    const prevClientId = bridgeClientSessionIdRef.current;
    const prevClientWasUsed = bridgeClientUsedRef.current;
    if (bridgeHandleRef.current) {
      if (prevClientId && prevClientWasUsed) {
        bridgeHandleRef.current.retireClient(prevClientId);
      }
      bridgeHandleRef.current.disconnect();
      bridgeHandleRef.current = null;
      setHasBridgeHandle(false);
    }
    const boundTabId = activeTabIdRef.current;
    const initSnap = getTabSnapshotRef.current?.(boundTabId);
    const boundDoc = initSnap?.doc ?? docRef.current;
    const boundRev = initSnap?.editRevision ?? activeTabRevRef.current;

    const myConnId = ++bridgeConnIdRef.current;
    const myConnectOpSeq = ++bridgeOpSeqRef.current;
    bridgeConnectAbortRef.current?.abort();
    bridgeConnectAbortRef.current = null;
    bridgeSyncAbortRef.current?.abort();
    bridgeSyncAbortRef.current = null;
    bridgeManualAbortRef.current?.abort();
    bridgeManualAbortRef.current = null;
    bridgeContextAbortRef.current?.abort();
    bridgeContextAbortRef.current = null;
    if (prevClientId && prevClientWasUsed) {
      retiredBridgeClientIdsRef.current = [
        ...retiredBridgeClientIdsRef.current.filter((id) => id !== prevClientId),
        prevClientId,
      ].slice(-16);
    }
    bridgeClientSessionIdRef.current = `ui_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    bridgeClientUsedRef.current = false;
    uiContextSeqRef.current = 0;
    uiSyncSeqRef.current = 0;
    bridgeBoundTabIdRef.current = boundTabId;
    bridgeBoundTabNameRef.current = boundDoc.name;
    bridgeServerEpochRef.current = null;
    bridgeServerVersionRef.current = null;
    bridgeSyncedUiRevRef.current = null;
    bridgeInFlightSyncRevRef.current = null;
    bridgeSyncInFlightRef.current = false;
    bridgeSyncPendingRef.current = false;
    bridgeAnchoredToServerRef.current = false;
    bridgeManualOpInFlightRef.current = false;
    bridgeManualOpRef.current = null;
    sseVersionDuringManualOpRef.current = null;
    sseVersionDuringAutoSyncRef.current = null;
    bridgeContextDirtyRef.current = false;
    bridgeContextAckGenRef.current = bridgeContextGenRef.current;
    bridgeConflictRef.current = false;
    lastBridgeAppliedRef.current = { tabId: boundTabId, revision: boundRev, doc: boundDoc };
    setBridgeBoundTabId(boundTabId);
    setBridgeBoundTabName(boundDoc.name);
    setBridgeHasConflict(false);
    setBridgeManualOp(null);

    const connectAc = new AbortController();
    bridgeConnectAbortRef.current = connectAc;
    let createdHandle: LiveBridgeClientHandle | null = null;
    try {
      const handle = await connectLiveBridge({
        url: bridgeUrl,
        token: bridgeToken,
        sessionId: 'default',
        clientSessionId: bridgeClientSessionIdRef.current,
        retiredClientIds: retiredBridgeClientIdsRef.current,
        signal: connectAc.signal,
        onSseStateChange: (sseConnected) => {
          if (TEST_HOOKS_ENABLED) {
            onTestBridgeState?.({
              sseConnected,
              serverEpoch: bridgeServerEpochRef.current,
              serverVersion: bridgeServerVersionRef.current,
              syncSeq: uiSyncSeqRef.current,
            });
          }
        },
        onConnected: (meta) => {
          if (!mountedRef.current || bridgeHandleRef.current !== handle) return;
          if (TEST_HOOKS_ENABLED) {
            testSseConnectCountRef.current += 1;
            onTestBridgeState?.({
              sseConnected: true,
              sseConnectCount: testSseConnectCountRef.current,
              serverEpoch: meta.serverEpoch ?? bridgeServerEpochRef.current,
              serverVersion: meta.serverVersion ?? bridgeServerVersionRef.current,
              syncSeq: uiSyncSeqRef.current,
            });
          }
          if (!meta.isReconnect) return;

          const curBoundId = bridgeBoundTabIdRef.current;
          const curSnap = curBoundId ? getTabSnapshotRef.current?.(curBoundId) ?? null : null;

          // Case 1: Bridge server restarted with a NEW epoch
          if (meta.serverEpoch && bridgeServerEpochRef.current && meta.serverEpoch !== bridgeServerEpochRef.current) {
            // Invalidate & abort ALL in-flight auto-syncs, context updates, and manual Push/Pull ops from the previous epoch!
            bridgeOpSeqRef.current++;
            bridgeConnectingRef.current = false;
            bridgeSyncAbortRef.current?.abort();
            bridgeSyncAbortRef.current = null;
            bridgeManualAbortRef.current?.abort();
            bridgeManualAbortRef.current = null;
            bridgeContextAbortRef.current?.abort();
            bridgeContextAbortRef.current = null;
            bridgeContextDirtyRef.current = false;
            bridgeContextAckGenRef.current = bridgeContextGenRef.current;
            bridgeManualOpInFlightRef.current = false;
            bridgeManualOpRef.current = null;
            setBridgeManualOp(null);
            sseVersionDuringManualOpRef.current = null;
            sseVersionDuringAutoSyncRef.current = null;
            bridgeInFlightSyncRevRef.current = null;
            bridgeSyncInFlightRef.current = false;
            bridgeSyncPendingRef.current = false;

            if (curSnap && meta.serverVersion === 0 && !bridgeConflictRef.current && !curSnap.mutationBlockReason) {
              // Optimistically re-sync bound tab with expectedServerVersion=0 (NEVER force:true!) via single-flight runner!
              bridgeServerEpochRef.current = meta.serverEpoch;
              bridgeServerVersionRef.current = 0;
              bridgeAnchoredToServerRef.current = false;
              bridgeSyncedUiRevRef.current = null;
              lastBridgeAppliedRef.current = null;
              setBridgeDetail(`Re-syncing "${curSnap.doc.name}" after bridge server restart...`);
              void flushBoundAutoSyncRef.current();
            } else {
              // Adopt the restarted server's epoch/version so a subsequent user Push/Pull targets the new epoch cleanly!
              bridgeServerEpochRef.current = meta.serverEpoch;
              if (meta.serverVersion !== null) bridgeServerVersionRef.current = meta.serverVersion;
              bridgeConflictRef.current = true;
              bridgeAnchoredToServerRef.current = false;
              setBridgeHasConflict(true);
              setBridgeDetail('Bridge server restarted — click Push to MCP or Pull to resync.');
              // Re-arm bound tab's Paper Space / TRACE / BEDIT block on the restarted server (or clear if bound tab was closed)!
              if (curBoundId && !curSnap) {
                const clearSeq = ++uiContextSeqRef.current;
                void handle
                  .sendUiContext({
                    connected: true,
                    documentName: '',
                    activeSpace: 'model',
                    units: '',
                    camera: null,
                    visibleBBox: null,
                    selectedIds: [],
                    mutationBlockReason: null,
                    clientSessionId: bridgeClientSessionIdRef.current,
                    contextSeq: clearSeq,
                    expectedServerEpoch: meta.serverEpoch,
                  })
                  .catch(() => {
                    // ignore transient restart context error
                  });
              } else if (curBoundId && curSnap?.mutationBlockReason) {
                const blockSeq = ++uiContextSeqRef.current;
                void handle
                  .sendUiContext({
                    ...buildUiContext(curBoundId),
                    clientSessionId: bridgeClientSessionIdRef.current,
                    contextSeq: blockSeq,
                    expectedServerEpoch: meta.serverEpoch,
                  })
                  .catch(() => {
                    // ignore transient restart context error
                  });
              } else if (curBoundId && curSnap) {
                bridgeContextDirtyRef.current = false;
                flushBoundUiContextRef.current();
              }
            }
            return;
          }

          // Case 2: Same-epoch SSE reconnect — re-arm bound tab's Paper Space / TRACE / BEDIT block (or clear if bound tab was closed)!
          if (curBoundId && !curSnap) {
            const clearSeq = ++uiContextSeqRef.current;
            const includeReconnectCloseVer =
              bridgeAnchoredToServerRef.current &&
              !bridgeConflictRef.current &&
              bridgeServerVersionRef.current !== null;
            void handle
              .sendUiContext({
                connected: true,
                documentName: '',
                activeSpace: 'model',
                units: '',
                camera: null,
                visibleBBox: null,
                selectedIds: [],
                mutationBlockReason: null,
                clientSessionId: bridgeClientSessionIdRef.current,
                contextSeq: clearSeq,
                expectedServerEpoch: bridgeServerEpochRef.current,
                ...(includeReconnectCloseVer ? { expectedServerVersion: bridgeServerVersionRef.current } : {}),
              })
              .catch(() => {
                // ignore transient reconnect context error
              });
          } else if (curBoundId && curSnap?.mutationBlockReason) {
            const blockSeq = ++uiContextSeqRef.current;
            const includeReconnectVer =
              bridgeAnchoredToServerRef.current &&
              !bridgeConflictRef.current &&
              bridgeServerVersionRef.current !== null;
            void handle
              .sendUiContext({
                ...buildUiContext(curBoundId),
                clientSessionId: bridgeClientSessionIdRef.current,
                contextSeq: blockSeq,
                expectedServerEpoch: bridgeServerEpochRef.current,
                ...(includeReconnectVer ? { expectedServerVersion: bridgeServerVersionRef.current } : {}),
              })
              .catch(() => {
                // ignore transient reconnect context error
              });
          }

          // Check if MCP mutated while SSE was disconnected!
          if (bridgeManualOpInFlightRef.current) {
            // Only record if server epoch changed OR serverVersion strictly advanced beyond what we already knew!
            const epochChanged = Boolean(
              meta.serverEpoch && bridgeServerEpochRef.current && meta.serverEpoch !== bridgeServerEpochRef.current,
            );
            const versionAdvanced = Boolean(
              meta.serverVersion !== null &&
                (bridgeServerVersionRef.current === null || meta.serverVersion > bridgeServerVersionRef.current),
            );
            if ((epochChanged || versionAdvanced) && meta.serverVersion !== null) {
              const prev = sseVersionDuringManualOpRef.current;
              if (!prev || prev.epoch !== meta.serverEpoch || meta.serverVersion > prev.version) {
                sseVersionDuringManualOpRef.current = { epoch: meta.serverEpoch, version: meta.serverVersion };
              }
            }
            return;
          }
          if (bridgeConflictRef.current) {
            if (meta.serverVersion !== null) {
              bridgeServerVersionRef.current = Math.max(bridgeServerVersionRef.current ?? 0, meta.serverVersion);
            }
            setBridgeDetail((prev) =>
              prev.includes('interrupted') || prev.includes('retrying')
                ? 'Conflict unresolved — click Push to MCP or Pull to resolve.'
                : prev,
            );
            // Still refresh non-layer UI context (selection, camera, mode) for the bound tab even if it is in the background!
            if (curBoundId && curSnap && !curSnap.mutationBlockReason) {
              bridgeContextDirtyRef.current = false;
              flushBoundUiContextRef.current();
            }
            return;
          }
          // If an auto-sync or initial/post-restart sync is currently in flight, defer to its 200/409 response BEFORE unanchored/version conflict checks!
          if (bridgeSyncInFlightRef.current) {
            if (meta.serverVersion !== null) {
              sseVersionDuringAutoSyncRef.current = Math.max(
                sseVersionDuringAutoSyncRef.current ?? -1,
                meta.serverVersion,
              );
            }
            return;
          }
          if (!bridgeAnchoredToServerRef.current) {
            if (meta.serverVersion !== null) {
              bridgeServerVersionRef.current = Math.max(bridgeServerVersionRef.current ?? 0, meta.serverVersion);
            }
            bridgeConflictRef.current = true;
            setBridgeHasConflict(true);
            setBridgeDetail('MCP session not yet synced — click Push to MCP or Pull to resync.');
            if (curBoundId && curSnap && !curSnap.mutationBlockReason) {
              bridgeContextDirtyRef.current = false;
              flushBoundUiContextRef.current();
            }
            return;
          }
          if (
            meta.serverVersion !== null &&
            bridgeServerVersionRef.current !== null &&
            meta.serverVersion !== bridgeServerVersionRef.current
          ) {
            const lastKnown = lastBridgeAppliedRef.current;
            const noLocalEditsDuringDrop =
              Boolean(curSnap && !curSnap.mutationBlockReason && !bridgeConflictRef.current) &&
              Boolean(lastKnown && lastKnown.tabId === curBoundId && lastKnown.revision === curSnap!.editRevision);
            if (noLocalEditsDuringDrop && curBoundId) {
              const myReconnectOpSeq = bridgeOpSeqRef.current;
              const targetVersion = meta.serverVersion;
              void handle
                .pullDocumentFromBridge()
                .then((pulled) => {
                  if (
                    !mountedRef.current ||
                    bridgeHandleRef.current !== handle ||
                    bridgeBoundTabIdRef.current !== curBoundId ||
                    bridgeOpSeqRef.current !== myReconnectOpSeq ||
                    bridgeConflictRef.current
                  ) {
                    return;
                  }
                  // Ignore stale or cross-epoch background pull if SSE already delivered a newer update or server restarted!
                  if (
                    pulled.serverEpoch &&
                    bridgeServerEpochRef.current &&
                    pulled.serverEpoch !== bridgeServerEpochRef.current
                  ) {
                    return;
                  }
                  if (
                    pulled.serverVersion !== null &&
                    bridgeServerVersionRef.current !== null &&
                    pulled.serverVersion <= bridgeServerVersionRef.current
                  ) {
                    return;
                  }
                  const applyRes = onApplyDocumentRef.current({
                    tabId: curBoundId,
                    baseRevision: lastKnown!.revision,
                    nextDoc: pulled.doc,
                    baseDoc: lastKnown!.doc,
                    logSummary: '[MCP Live Bridge] Synced missed MCP updates after reconnect.',
                    source: 'bridge',
                  });
                  if (applyRes.applied && applyRes.committedRevision !== undefined) {
                    bridgeAnchoredToServerRef.current = true;
                    if (pulled.serverEpoch) bridgeServerEpochRef.current = pulled.serverEpoch;
                    if (pulled.serverVersion !== null) bridgeServerVersionRef.current = pulled.serverVersion;
                    bridgeSyncedUiRevRef.current = pulled.basedOnUiRevision;
                    lastBridgeAppliedRef.current = {
                      tabId: curBoundId,
                      revision: applyRes.committedRevision,
                      doc: pulled.doc,
                    };
                    bridgeBoundTabNameRef.current = pulled.doc.name;
                    setBridgeBoundTabName(pulled.doc.name);
                    setBridgeDetail('Synced missed MCP updates after reconnect.');
                    // Always refresh bound tab selection/viewport context after a reconnect pull (outage changes happen while disconnected/backgrounded)!
                    bridgeContextDirtyRef.current = false;
                    flushBoundUiContextRef.current();
                  } else {
                    if (pulled.serverVersion !== null) {
                      bridgeServerVersionRef.current = Math.max(bridgeServerVersionRef.current ?? 0, pulled.serverVersion);
                    }
                    bridgeConflictRef.current = true;
                    setBridgeHasConflict(true);
                    const cleanApplyReason = (applyRes.reason || 'conflict').replace(/\.+$/, '');
                    setBridgeDetail(
                      `MCP changed during reconnect (${cleanApplyReason}) — click Push to MCP or Pull.`,
                    );
                    const latestSnap = getTabSnapshotRef.current?.(curBoundId);
                    if (latestSnap && !latestSnap.mutationBlockReason) {
                      bridgeContextDirtyRef.current = false;
                      flushBoundUiContextRef.current();
                    }
                  }
                })
                .catch(() => {
                  if (!mountedRef.current || bridgeOpSeqRef.current !== myReconnectOpSeq) return;
                  // If a newer SSE doc_update ALREADY recovered sync while this background GET failed, do NOT raise a false conflict!
                  if (
                    bridgeServerVersionRef.current !== null &&
                    targetVersion !== null &&
                    bridgeServerVersionRef.current >= targetVersion
                  ) {
                    return;
                  }
                  if (targetVersion !== null) {
                    bridgeServerVersionRef.current = Math.max(bridgeServerVersionRef.current ?? 0, targetVersion);
                  }
                  bridgeConflictRef.current = true;
                  setBridgeHasConflict(true);
                  setBridgeDetail('MCP changed while disconnected — click Push to MCP or Pull to resync.');
                  const latestSnap = getTabSnapshotRef.current?.(curBoundId);
                  if (latestSnap && !latestSnap.mutationBlockReason) {
                    bridgeContextDirtyRef.current = false;
                    flushBoundUiContextRef.current();
                  }
                });
            } else {
              bridgeServerVersionRef.current = Math.max(bridgeServerVersionRef.current ?? 0, meta.serverVersion);
              bridgeConflictRef.current = true;
              setBridgeHasConflict(true);
              setBridgeDetail('MCP changed while disconnected — click Push to MCP or Pull to resolve.');
              if (curBoundId && curSnap && !curSnap.mutationBlockReason) {
                bridgeContextDirtyRef.current = false;
                flushBoundUiContextRef.current();
              }
            }
          } else if (curBoundId && curSnap && !curSnap.mutationBlockReason) {
            // Same-epoch, same-version reconnect: flush any geometry, layer, selection, or mode change made on the bound tab during the outage (even if it is now a background tab)!
            const lastApplied = lastBridgeAppliedRef.current;
            const hasUnsyncedLocalEdits =
              !lastApplied || lastApplied.tabId !== curBoundId || lastApplied.revision !== curSnap.editRevision;
            if (hasUnsyncedLocalEdits) {
              void flushBoundAutoSyncRef.current();
            } else {
              bridgeContextDirtyRef.current = false;
              flushBoundUiContextRef.current();
            }
          }
        },
        onDocUpdate: (nextDoc, summary, _sessionId, meta) => {
          if (TEST_HOOKS_ENABLED) {
            testLastSseDocUpdateCountRef.current += 1;
            if (meta.serverVersion !== null) {
              testLastSseDocUpdateVersionRef.current = meta.serverVersion;
            }
          }
          const targetTabId = bridgeBoundTabIdRef.current;
          if (!targetTabId) return;

          // 0. If a manual Push or Pull is in flight (including when resolving a conflict!), ALWAYS record the highest seen SSE version FIRST!
          if (bridgeManualOpInFlightRef.current) {
            if (meta.serverVersion !== null) {
              const prev = sseVersionDuringManualOpRef.current;
              if (!prev || prev.epoch !== meta.serverEpoch || meta.serverVersion > prev.version) {
                sseVersionDuringManualOpRef.current = { epoch: meta.serverEpoch, version: meta.serverVersion };
              }
            }
            return;
          }

          // 1. NEVER apply incoming SSE updates or clear conflict while a Push/Pull conflict is unresolved!
          // Still track the latest same-epoch serverVersion so an explicit user Push targets the current version cleanly!
          if (bridgeConflictRef.current) {
            if (
              meta.serverEpoch &&
              meta.serverEpoch === bridgeServerEpochRef.current &&
              meta.serverVersion !== null
            ) {
              bridgeServerVersionRef.current = Math.max(bridgeServerVersionRef.current ?? 0, meta.serverVersion);
            }
            return;
          }

          // 2. Reject updates from an unknown or mismatched server epoch (prevents restarted server clobbering local!)
          if (!bridgeServerEpochRef.current || !meta.serverEpoch || meta.serverEpoch !== bridgeServerEpochRef.current) {
            if (meta.serverEpoch) bridgeServerEpochRef.current = meta.serverEpoch;
            if (meta.serverVersion !== null) bridgeServerVersionRef.current = meta.serverVersion;
            bridgeAnchoredToServerRef.current = false;
            bridgeConflictRef.current = true;
            setBridgeHasConflict(true);
            setBridgeDetail(
              'Skipped MCP update from restarted server (local drawing preserved). Click Push to MCP or Pull to resync.',
            );
            return;
          }

          // 3. NEVER apply SSE updates before the bound tab has anchored to this server epoch (connect or restart in flight)!
          if (!bridgeAnchoredToServerRef.current) {
            if (meta.serverVersion !== null) {
              bridgeServerVersionRef.current = Math.max(bridgeServerVersionRef.current ?? 0, meta.serverVersion);
            }
            bridgeConflictRef.current = true;
            setBridgeHasConflict(true);
            setBridgeDetail(
              'MCP modified the session before local sync completed (local drawing preserved). Click Push to MCP or Pull to resolve.',
            );
            return;
          }

          // 4. Ignore duplicate/out-of-order SSE updates whose serverVersion is not strictly newer
          if (
            bridgeServerVersionRef.current !== null &&
            meta.serverVersion !== null &&
            meta.serverVersion <= bridgeServerVersionRef.current
          ) {
            return;
          }

          // 5. Once we have synced a UI revision, a null basedOnUiRevision means the server lost UI sync state!
          if (bridgeSyncedUiRevRef.current !== null && meta.basedOnUiRevision === null) {
            if (meta.serverVersion !== null) {
              bridgeServerVersionRef.current = Math.max(bridgeServerVersionRef.current ?? 0, meta.serverVersion);
            }
            bridgeConflictRef.current = true;
            setBridgeHasConflict(true);
            setBridgeDetail(
              'Skipped unanchored MCP update (local drawing preserved). Click Push to MCP or Pull to resync.',
            );
            return;
          }

          // 6. Reject stale SSE updates whose basedOnUiRevision lags what we already synced (allowing in-flight rev!)
          const matchesInFlight =
            bridgeInFlightSyncRevRef.current !== null && meta.basedOnUiRevision === bridgeInFlightSyncRevRef.current;
          if (
            bridgeSyncedUiRevRef.current !== null &&
            meta.basedOnUiRevision !== null &&
            meta.basedOnUiRevision !== bridgeSyncedUiRevRef.current &&
            !matchesInFlight
          ) {
            if (meta.serverVersion !== null) {
              bridgeServerVersionRef.current = Math.max(bridgeServerVersionRef.current ?? 0, meta.serverVersion);
            }
            bridgeConflictRef.current = true;
            setBridgeHasConflict(true);
            setBridgeDetail(
              'Skipped stale MCP update (local manual edits preserved). Click Push to MCP or Pull to resolve.',
            );
            return;
          }

          // 7. NEVER pass baseRevision: null from an automatic SSE update!
          const lastKnown = lastBridgeAppliedRef.current;
          const expectedBaseRev = matchesInFlight
            ? meta.basedOnUiRevision
            : lastKnown && lastKnown.tabId === targetTabId
              ? lastKnown.revision
              : null;
          if (expectedBaseRev === null) {
            if (meta.serverVersion !== null) {
              bridgeServerVersionRef.current = Math.max(bridgeServerVersionRef.current ?? 0, meta.serverVersion);
            }
            bridgeConflictRef.current = true;
            setBridgeHasConflict(true);
            setBridgeDetail(
              'Skipped unanchored MCP update (local drawing preserved). Click Push to MCP or Pull to resolve.',
            );
            return;
          }

          const res = onApplyDocumentRef.current({
            tabId: targetTabId,
            baseRevision: expectedBaseRev,
            nextDoc,
            baseDoc: lastKnown && lastKnown.tabId === targetTabId ? lastKnown.doc : undefined,
            logSummary: `[MCP Live Bridge] ${summary}`,
            source: 'bridge',
          });
          if (res.applied && res.committedRevision !== undefined) {
            bridgeConflictRef.current = false;
            setBridgeHasConflict(false);
            if (meta.serverEpoch) bridgeServerEpochRef.current = meta.serverEpoch;
            if (meta.serverVersion !== null) bridgeServerVersionRef.current = meta.serverVersion;
            if (meta.basedOnUiRevision !== null) bridgeSyncedUiRevRef.current = meta.basedOnUiRevision;
            lastBridgeAppliedRef.current = {
              tabId: targetTabId,
              revision: res.committedRevision,
              doc: nextDoc,
            };
            bridgeBoundTabNameRef.current = nextDoc.name;
            setBridgeBoundTabName(nextDoc.name);
            setBridgeDetail(`Synced: ${summary}`);
            // When the bound tab is currently in the background, flush its pruned selection/units/viewport immediately!
            if (activeTabIdRef.current !== targetTabId) {
              bridgeContextDirtyRef.current = false;
              flushBoundUiContextRef.current();
            }
          } else {
            if (meta.serverVersion !== null) {
              bridgeServerVersionRef.current = Math.max(bridgeServerVersionRef.current ?? 0, meta.serverVersion);
            }
            bridgeConflictRef.current = true;
            setBridgeHasConflict(true);
            setBridgeDetail(`Skipped MCP update: ${res.reason || 'Concurrent edit detected.'}`);
          }
        },
        onStatusChange: (status, detail) => {
          if (!mountedRef.current || bridgeConnIdRef.current !== myConnId) return;
          setBridgeStatus(status);
          // Never let a periodic EventSource retry error overwrite specific conflict instructions!
          if (status === 'error' && bridgeConflictRef.current && detail?.includes('interrupted')) {
            return;
          }
          // Preserve conflict/synced/in-flight details instead of letting generic SSE "Connected to ..." clobber them,
          // while ALWAYS clearing stale "Bridge connection interrupted (retrying)..." once SSE cleanly reconnects!
          if (status === 'connected') {
            if (bridgeConflictRef.current) {
              setBridgeDetail((prev) =>
                prev.includes('interrupted') || prev.includes('retrying')
                  ? 'Conflict unresolved — click Push to MCP or Pull to resolve.'
                  : prev,
              );
              return;
            }
            if (bridgeManualOpInFlightRef.current) {
              const pulling = bridgeManualOpRef.current === 'pull';
              setBridgeDetail((prev) =>
                prev.includes('interrupted') || prev.includes('retrying')
                  ? pulling
                    ? 'Pulling drawing from MCP server...'
                    : 'Pushing drawing to MCP server...'
                  : prev,
              );
              return;
            }
            if (bridgeSyncInFlightRef.current) {
              setBridgeDetail((prev) =>
                prev.includes('interrupted') || prev.includes('retrying')
                  ? 'Syncing drawing to MCP server...'
                  : prev,
              );
              return;
            }
            if (bridgeAnchoredToServerRef.current) {
              const boundName = bridgeBoundTabNameRef.current || 'drawing';
              setBridgeDetail((prev) =>
                prev.includes('interrupted') || prev.includes('retrying')
                  ? `Synced "${boundName}" to MCP server.`
                  : prev,
              );
              return;
            }
          }
          if (detail) setBridgeDetail(detail);
        },
      });
      createdHandle = handle;
      if (!mountedRef.current || bridgeOpSeqRef.current !== myConnectOpSeq) {
        handle.disconnect();
        return;
      }
      bridgeClientUsedRef.current = true;
      bridgeHandleRef.current = handle;
      setHasBridgeHandle(true);
      bridgeServerEpochRef.current = handle.initialServerEpoch;
      bridgeServerVersionRef.current = handle.initialServerVersion;

      // If MCP session ALREADY has acknowledged edits (serverVersion > 0), NEVER overwrite them silently on Connect!
      if (handle.initialServerVersion !== null && handle.initialServerVersion > 0) {
        bridgeConflictRef.current = true;
        bridgeAnchoredToServerRef.current = false;
        setBridgeHasConflict(true);
        setBridgeDetail(
          'Connected, but MCP session already has active edits. Click Push to MCP to upload your tab or Pull to load MCP.',
        );
        onLog?.([
          `Live Co-pilot Bridge connected to ${bridgeUrl} (MCP has active v${handle.initialServerVersion} — use Push or Pull).`,
        ]);
        return;
      }

      // Brand-new blank MCP server (v0): upload bound tab optimistically (expectedServerVersion=0, force=false)!
      const latestSnap = getTabSnapshotRef.current?.(boundTabId);
      const pushDoc = latestSnap?.doc ?? boundDoc;
      const pushRev = latestSnap?.editRevision ?? boundRev;
      const initSyncSeq = ++uiSyncSeqRef.current;
      const initContextSeq = ++uiContextSeqRef.current;
      const initContextGen = bridgeContextGenRef.current;
      const initSyncAc = new AbortController();
      bridgeSyncInFlightRef.current = true;
      sseVersionDuringAutoSyncRef.current = null;
      bridgeInFlightSyncRevRef.current = pushRev;
      bridgeSyncAbortRef.current = initSyncAc;
      let initialSyncSucceeded = false;
      try {
        const syncRes = await handle.syncDocumentToBridge(pushDoc, buildUiContext(boundTabId), {
          uiRevision: pushRev,
          clientSessionId: bridgeClientSessionIdRef.current,
          syncSeq: initSyncSeq,
          contextSeq: initContextSeq,
          expectedServerEpoch: handle.initialServerEpoch,
          expectedServerVersion: 0,
          force: false,
          signal: initSyncAc.signal,
        });
        if (bridgeOpSeqRef.current === myConnectOpSeq && bridgeInFlightSyncRevRef.current === pushRev) {
          bridgeInFlightSyncRevRef.current = null;
        }
        if (
          mountedRef.current &&
          bridgeHandleRef.current === handle &&
          bridgeBoundTabIdRef.current === boundTabId &&
          bridgeOpSeqRef.current === myConnectOpSeq &&
          !bridgeConflictRef.current
        ) {
          const sseSeenVer = sseVersionDuringAutoSyncRef.current;
          sseVersionDuringAutoSyncRef.current = null;
          if (
            sseSeenVer !== null &&
            syncRes.serverVersion !== null &&
            sseSeenVer > syncRes.serverVersion &&
            (bridgeServerVersionRef.current === null || sseSeenVer > bridgeServerVersionRef.current)
          ) {
            bridgeServerVersionRef.current = sseSeenVer;
            bridgeAnchoredToServerRef.current = false;
            bridgeConflictRef.current = true;
            setBridgeHasConflict(true);
            setBridgeDetail('MCP received a newer edit while connecting — click Push to MCP or Pull to resolve.');
            return;
          }
          initialSyncSucceeded = true;
          bridgeAnchoredToServerRef.current = true;
          if (initContextGen > bridgeContextAckGenRef.current) {
            bridgeContextAckGenRef.current = initContextGen;
          }
          if (syncRes.serverEpoch) bridgeServerEpochRef.current = syncRes.serverEpoch;
          const alreadyAdvanced =
            bridgeServerVersionRef.current !== null &&
            syncRes.serverVersion !== null &&
            syncRes.serverVersion < bridgeServerVersionRef.current;
          if (!alreadyAdvanced) {
            if (syncRes.serverVersion !== null) bridgeServerVersionRef.current = syncRes.serverVersion;
            bridgeSyncedUiRevRef.current = pushRev;
            lastBridgeAppliedRef.current = { tabId: boundTabId, revision: pushRev, doc: pushDoc };
            bridgeBoundTabNameRef.current = pushDoc.name;
            setBridgeBoundTabName(pushDoc.name);
            setBridgeDetail(`Synced "${pushDoc.name}" to MCP server.`);
          }
        }
        onLog?.([`Live Co-pilot Bridge connected to ${bridgeUrl} (bound to "${pushDoc.name}", session "default").`]);
      } catch (syncErr) {
        if (bridgeOpSeqRef.current === myConnectOpSeq && bridgeInFlightSyncRevRef.current === pushRev) {
          bridgeInFlightSyncRevRef.current = null;
        }
        // Ignore stale 409 / errors if Push, Pull, Restart, or Disconnect already superseded this initial connect!
        if (!mountedRef.current || bridgeHandleRef.current !== handle || bridgeOpSeqRef.current !== myConnectOpSeq) {
          return;
        }
        if (syncErr instanceof LiveBridgeConflictError) {
          // Concurrent MCP edit landed during Connect: adopt latest epoch/version and keep bridge connected in conflict state!
          if (syncErr.serverEpoch) bridgeServerEpochRef.current = syncErr.serverEpoch;
          if (syncErr.serverVersion !== null) bridgeServerVersionRef.current = syncErr.serverVersion;
          bridgeConflictRef.current = true;
          bridgeAnchoredToServerRef.current = false;
          setBridgeHasConflict(true);
          setBridgeDetail(`Conflict during connect: ${syncErr.message} Click Push to MCP or Pull.`);
          return;
        }
        throw syncErr;
      } finally {
        if (bridgeSyncAbortRef.current === initSyncAc) {
          bridgeSyncAbortRef.current = null;
        }
        if (bridgeOpSeqRef.current === myConnectOpSeq) {
          bridgeSyncInFlightRef.current = false;
          sseVersionDuringAutoSyncRef.current = null;
          if (
            initialSyncSucceeded &&
            mountedRef.current &&
            bridgeHandleRef.current === handle &&
            bridgeBoundTabIdRef.current === boundTabId &&
            !bridgeConflictRef.current
          ) {
            const postSnap = getTabSnapshotRef.current?.(boundTabId);
            const curApplied = lastBridgeAppliedRef.current;
            const stillDirty =
              Boolean(postSnap && !postSnap.mutationBlockReason) &&
              (!curApplied || curApplied.tabId !== boundTabId || curApplied.revision !== postSnap!.editRevision);
            const layerDrifted = Boolean(
              postSnap &&
                !postSnap.mutationBlockReason &&
                curApplied &&
                curApplied.tabId === boundTabId &&
                curApplied.doc.currentLayer !== postSnap.doc.currentLayer,
            );
            if (bridgeSyncPendingRef.current || stillDirty) {
              bridgeSyncPendingRef.current = false;
              void flushBoundAutoSyncRef.current();
            } else if (
              bridgeContextDirtyRef.current ||
              layerDrifted ||
              bridgeContextGenRef.current > bridgeContextAckGenRef.current
            ) {
              bridgeContextDirtyRef.current = false;
              flushBoundUiContextRef.current();
            }
          } else {
            bridgeSyncPendingRef.current = false;
            if (
              mountedRef.current &&
              bridgeHandleRef.current === handle &&
              bridgeBoundTabIdRef.current === boundTabId &&
              bridgeConflictRef.current &&
              (bridgeContextDirtyRef.current || bridgeContextGenRef.current > bridgeContextAckGenRef.current)
            ) {
              bridgeContextDirtyRef.current = false;
              flushBoundUiContextRef.current();
            }
          }
        }
      }
    } catch (err) {
      if (bridgeOpSeqRef.current !== myConnectOpSeq) {
        if (createdHandle && bridgeHandleRef.current !== createdHandle) {
          createdHandle.disconnect();
        }
        return;
      }
      // Tear down EventSource cleanly if handshake OR initial sync failed (e.g. HTTP 413)!
      if (createdHandle) {
        createdHandle.disconnect();
        if (bridgeHandleRef.current === createdHandle) {
          bridgeHandleRef.current = null;
        }
      }
      bridgeBoundTabIdRef.current = null;
      bridgeBoundTabNameRef.current = '';
      bridgeServerEpochRef.current = null;
      bridgeServerVersionRef.current = null;
      bridgeSyncedUiRevRef.current = null;
      bridgeInFlightSyncRevRef.current = null;
      bridgeSyncInFlightRef.current = false;
      bridgeSyncPendingRef.current = false;
      bridgeAnchoredToServerRef.current = false;
      bridgeManualOpInFlightRef.current = false;
      bridgeManualOpRef.current = null;
      bridgeContextDirtyRef.current = false;
      bridgeContextAckGenRef.current = bridgeContextGenRef.current;
      sseVersionDuringManualOpRef.current = null;
      sseVersionDuringAutoSyncRef.current = null;
      lastBridgeAppliedRef.current = null;
      if (mountedRef.current) {
        setHasBridgeHandle(false);
        setBridgeBoundTabId(null);
        setBridgeBoundTabName('');
        setBridgeHasConflict(false);
        setBridgeManualOp(null);
        setBridgeStatus('error');
        setBridgeDetail(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (bridgeConnectAbortRef.current === connectAc) {
        bridgeConnectAbortRef.current = null;
      }
      if (bridgeOpSeqRef.current === myConnectOpSeq) {
        bridgeConnectingRef.current = false;
      }
    }
  };

  const handleDisconnectBridge = (reason = 'Disconnected') => {
    bridgeConnIdRef.current++;
    bridgeOpSeqRef.current++;
    bridgeConnectingRef.current = false;
    bridgeConnectAbortRef.current?.abort();
    bridgeConnectAbortRef.current = null;
    bridgeSyncAbortRef.current?.abort();
    bridgeSyncAbortRef.current = null;
    bridgeManualAbortRef.current?.abort();
    bridgeManualAbortRef.current = null;
    bridgeContextAbortRef.current?.abort();
    bridgeContextAbortRef.current = null;
    bridgeContextDirtyRef.current = false;
    bridgeContextAckGenRef.current = bridgeContextGenRef.current;
    const oldId = bridgeClientSessionIdRef.current;
    const oldWasUsed = bridgeClientUsedRef.current;
    bridgeClientSessionIdRef.current = '';
    bridgeClientUsedRef.current = false;
    if (oldId && oldWasUsed) {
      retiredBridgeClientIdsRef.current = [
        ...retiredBridgeClientIdsRef.current.filter((id) => id !== oldId),
        oldId,
      ].slice(-16);
      bridgeHandleRef.current?.retireClient(oldId);
    }
    bridgeHandleRef.current?.disconnect();
    bridgeHandleRef.current = null;
    bridgeBoundTabIdRef.current = null;
    bridgeBoundTabNameRef.current = '';
    bridgeServerEpochRef.current = null;
    bridgeServerVersionRef.current = null;
    bridgeSyncedUiRevRef.current = null;
    bridgeInFlightSyncRevRef.current = null;
    bridgeSyncInFlightRef.current = false;
    bridgeSyncPendingRef.current = false;
    bridgeAnchoredToServerRef.current = false;
    bridgeManualOpInFlightRef.current = false;
    bridgeManualOpRef.current = null;
    sseVersionDuringManualOpRef.current = null;
    sseVersionDuringAutoSyncRef.current = null;
    uiContextSeqRef.current = 0;
    uiSyncSeqRef.current = 0;
    lastBridgeAppliedRef.current = null;
    bridgeConflictRef.current = false;
    setHasBridgeHandle(false);
    setBridgeBoundTabId(null);
    setBridgeBoundTabName('');
    setBridgeHasConflict(false);
    setBridgeManualOp(null);
    setBridgeStatus('disconnected');
    setBridgeDetail(reason);
  };
  handleDisconnectBridgeRef.current = handleDisconnectBridge;

  const handlePushToBridge = async (rebindToActive = false) => {
    const handle = bridgeHandleRef.current;
    if (!handle || bridgeManualOpInFlightRef.current) return;
    const targetTabId = rebindToActive ? activeTabIdRef.current : bridgeBoundTabIdRef.current;
    if (!targetTabId) {
      setBridgeHasConflict(true);
      setBridgeDetail('No bound drawing tab. Click "Bind This Tab" or Disconnect.');
      return;
    }
    const snap = getTabSnapshotRef.current?.(targetTabId) ?? null;
    if (!snap) {
      // NEVER fall back to uploading an unrelated active tab when the bound tab was closed!
      bridgeConflictRef.current = true;
      setBridgeHasConflict(true);
      setBridgeDetail('Bound drawing tab was closed. Click "Bind This Tab" to sync the active tab, or Disconnect.');
      return;
    }
    if (snap.mutationBlockReason && /block editor|bedit/i.test(snap.mutationBlockReason)) {
      setBridgeDetail(`Push skipped: ${snap.mutationBlockReason}`);
      return;
    }
    const pushDoc = snap.doc;
    const pushRev = snap.editRevision;
    const preOpEpoch = bridgeServerEpochRef.current;
    const preOpVersion = bridgeServerVersionRef.current;
    const myOpSeq = ++bridgeOpSeqRef.current;
    const pushSyncSeq = ++uiSyncSeqRef.current;
    const pushContextSeq = ++uiContextSeqRef.current;
    const manualAc = new AbortController();
    const capturedContextGen = bridgeContextGenRef.current;
    const hadPendingContext =
      capturedContextGen > bridgeContextAckGenRef.current ||
      bridgeContextAbortRef.current !== null ||
      bridgeContextDirtyRef.current;
    // Superseding any in-flight auto-sync/connect/context sync MUST abort it AND release all connect/sync locks!
    bridgeConnectingRef.current = false;
    bridgeSyncAbortRef.current?.abort();
    bridgeSyncAbortRef.current = null;
    bridgeManualAbortRef.current?.abort();
    bridgeManualAbortRef.current = manualAc;
    bridgeContextAbortRef.current?.abort();
    bridgeContextAbortRef.current = null;
    bridgeContextDirtyRef.current = false;
    bridgeSyncInFlightRef.current = false;
    bridgeSyncPendingRef.current = false;
    sseVersionDuringAutoSyncRef.current = null;
    bridgeManualOpInFlightRef.current = true;
    bridgeManualOpRef.current = 'push';
    setBridgeManualOp('push');
    setBridgeDetail('Pushing drawing to MCP server...');
    sseVersionDuringManualOpRef.current = null;
    bridgeInFlightSyncRevRef.current = pushRev;
    let pushSucceededCleanly = false;
    try {
      const syncRes = await handle.syncDocumentToBridge(pushDoc, buildUiContext(targetTabId), {
        uiRevision: pushRev,
        clientSessionId: bridgeClientSessionIdRef.current,
        syncSeq: pushSyncSeq,
        contextSeq: pushContextSeq,
        expectedServerEpoch: preOpEpoch,
        expectedServerVersion: preOpVersion,
        force: true,
        signal: manualAc.signal,
      });
      if (!mountedRef.current || bridgeHandleRef.current !== handle || bridgeOpSeqRef.current !== myOpSeq) return;
      bridgeBoundTabIdRef.current = targetTabId;
      bridgeBoundTabNameRef.current = pushDoc.name;
      if (syncRes.serverEpoch) bridgeServerEpochRef.current = syncRes.serverEpoch;
      const sseDuring = sseVersionDuringManualOpRef.current as { epoch: string | null; version: number } | null;
      const sseNewerThanPush = Boolean(
        sseDuring &&
          syncRes.serverEpoch &&
          (sseDuring.epoch !== syncRes.serverEpoch ||
            (syncRes.serverVersion !== null && sseDuring.version > syncRes.serverVersion)),
      );
      if (sseNewerThanPush) {
        if (sseDuring!.epoch === syncRes.serverEpoch) {
          bridgeServerVersionRef.current = sseDuring!.version;
        }
        bridgeAnchoredToServerRef.current = false;
        bridgeConflictRef.current = true;
        setBridgeBoundTabId(targetTabId);
        setBridgeBoundTabName(pushDoc.name);
        setBridgeHasConflict(true);
        setBridgeDetail('MCP received a newer edit while Push was in flight — click Push to MCP or Pull to resolve.');
        return;
      }
      if (syncRes.serverVersion !== null) bridgeServerVersionRef.current = syncRes.serverVersion;
      bridgeSyncedUiRevRef.current = pushRev;
      bridgeAnchoredToServerRef.current = true;
      if (capturedContextGen > bridgeContextAckGenRef.current) {
        bridgeContextAckGenRef.current = capturedContextGen;
      }
      lastBridgeAppliedRef.current = { tabId: targetTabId, revision: pushRev, doc: pushDoc };
      bridgeConflictRef.current = false;
      pushSucceededCleanly = true;
      setBridgeBoundTabId(targetTabId);
      setBridgeBoundTabName(pushDoc.name);
      setBridgeHasConflict(false);
      setBridgeDetail(`Synced "${pushDoc.name}" to MCP server.`);
    } catch (err) {
      if (mountedRef.current && bridgeOpSeqRef.current === myOpSeq) {
        const sseDuring = sseVersionDuringManualOpRef.current as { epoch: string | null; version: number } | null;
        const msg = err instanceof Error ? err.message : String(err);
        if (err instanceof LiveBridgeConflictError) {
          const epochChanged = Boolean(err.serverEpoch && preOpEpoch && err.serverEpoch !== preOpEpoch);
          if (err.serverEpoch) {
            bridgeServerEpochRef.current = err.serverEpoch;
          }
          if (err.serverVersion !== null) {
            bridgeServerVersionRef.current = err.serverVersion;
          }
          bridgeAnchoredToServerRef.current = false;
          bridgeConflictRef.current = true;
          setBridgeHasConflict(true);
          setBridgeDetail(
            epochChanged
              ? 'Bridge server restarted — click Push to MCP to overwrite or Pull to load MCP drawing.'
              : `${msg.replace(/\.+$/, '')} — click Push to MCP or Pull to resolve.`,
          );
          return;
        }
        const mcpActuallyChanged = Boolean(
          sseDuring &&
            ((sseDuring.epoch && preOpEpoch && sseDuring.epoch !== preOpEpoch) ||
              preOpVersion === null ||
              sseDuring.version > preOpVersion),
        );
        if (mcpActuallyChanged) {
          if (sseDuring!.epoch && sseDuring!.epoch === bridgeServerEpochRef.current) {
            bridgeServerVersionRef.current = Math.max(bridgeServerVersionRef.current ?? 0, sseDuring!.version);
          }
          bridgeAnchoredToServerRef.current = false;
          bridgeConflictRef.current = true;
          setBridgeHasConflict(true);
          setBridgeDetail(`${msg} (MCP also updated while Push was in flight — click Push to MCP or Pull to resolve.)`);
        } else {
          setBridgeDetail(`${msg.replace(/\.+$/, '')} — click Push to MCP to retry.`);
        }
      }
    } finally {
      if (bridgeManualAbortRef.current === manualAc) {
        bridgeManualAbortRef.current = null;
      }
      if (bridgeOpSeqRef.current === myOpSeq && bridgeInFlightSyncRevRef.current === pushRev) {
        bridgeInFlightSyncRevRef.current = null;
      }
      if (bridgeOpSeqRef.current === myOpSeq) {
        bridgeManualOpInFlightRef.current = false;
        bridgeManualOpRef.current = null;
        if (mountedRef.current) setBridgeManualOp(null);
        sseVersionDuringManualOpRef.current = null;
        if (
          mountedRef.current &&
          bridgeHandleRef.current === handle &&
          bridgeBoundTabIdRef.current === targetTabId &&
          !bridgeConflictRef.current
        ) {
          const postSnap = getTabSnapshotRef.current?.(targetTabId);
          const curApplied = lastBridgeAppliedRef.current;
          const stillDirty =
            Boolean(postSnap && !postSnap.mutationBlockReason) &&
            (!curApplied || curApplied.tabId !== targetTabId || curApplied.revision !== postSnap!.editRevision);
          const editedDuringOp = Boolean(postSnap && !postSnap.mutationBlockReason && postSnap.editRevision !== pushRev);
          const layerDrifted = Boolean(
            postSnap &&
              !postSnap.mutationBlockReason &&
              curApplied &&
              curApplied.tabId === targetTabId &&
              curApplied.doc.currentLayer !== postSnap.doc.currentLayer,
          );
          if (pushSucceededCleanly ? stillDirty : editedDuringOp) {
            void flushBoundAutoSyncRef.current();
          } else if (
            bridgeContextDirtyRef.current ||
            layerDrifted ||
            (!pushSucceededCleanly && hadPendingContext) ||
            bridgeContextGenRef.current > bridgeContextAckGenRef.current
          ) {
            bridgeContextDirtyRef.current = false;
            flushBoundUiContextRef.current();
          }
        } else if (
          mountedRef.current &&
          bridgeHandleRef.current === handle &&
          bridgeBoundTabIdRef.current === targetTabId &&
          !pushSucceededCleanly &&
          (bridgeContextDirtyRef.current ||
            hadPendingContext ||
            bridgeContextGenRef.current > bridgeContextAckGenRef.current)
        ) {
          bridgeContextDirtyRef.current = false;
          flushBoundUiContextRef.current();
        }
      }
    }
  };

  const handlePullFromBridge = async () => {
    const handle = bridgeHandleRef.current;
    if (!handle || bridgeManualOpInFlightRef.current) return;
    const targetTabId = bridgeBoundTabIdRef.current;
    const startSnap = targetTabId ? getTabSnapshotRef.current?.(targetTabId) ?? null : null;
    if (!targetTabId || !startSnap) {
      bridgeConflictRef.current = true;
      setBridgeHasConflict(true);
      setBridgeDetail('Bound drawing tab was closed. Click "Bind This Tab" to sync the active tab, or Disconnect.');
      return;
    }
    if (startSnap.mutationBlockReason) {
      setBridgeDetail(`Pull skipped: ${startSnap.mutationBlockReason}`);
      return;
    }
    const pullStartRev = startSnap.editRevision;
    const preOpEpoch = bridgeServerEpochRef.current;
    const preOpVersion = bridgeServerVersionRef.current;
    const myOpSeq = ++bridgeOpSeqRef.current;
    const fenceSyncSeq = ++uiSyncSeqRef.current;
    const fenceContextSeq = ++uiContextSeqRef.current;
    const manualAc = new AbortController();
    const capturedContextGen = bridgeContextGenRef.current;
    const hadPendingContext =
      capturedContextGen > bridgeContextAckGenRef.current ||
      bridgeContextAbortRef.current !== null ||
      bridgeContextDirtyRef.current;
    // Abort any unsent/in-flight auto-sync/context sync AND send server-side fenceSyncSeq, fenceContextSeq & retiredClientIds!
    bridgeConnectingRef.current = false;
    bridgeSyncAbortRef.current?.abort();
    bridgeSyncAbortRef.current = null;
    bridgeManualAbortRef.current?.abort();
    bridgeManualAbortRef.current = manualAc;
    bridgeContextAbortRef.current?.abort();
    bridgeContextAbortRef.current = null;
    bridgeContextDirtyRef.current = false;
    bridgeSyncInFlightRef.current = false;
    bridgeSyncPendingRef.current = false;
    sseVersionDuringAutoSyncRef.current = null;
    bridgeInFlightSyncRevRef.current = null;
    bridgeManualOpInFlightRef.current = true;
    bridgeManualOpRef.current = 'pull';
    setBridgeManualOp('pull');
    setBridgeDetail('Pulling drawing from MCP server...');
    sseVersionDuringManualOpRef.current = null;
    let pullSucceededCleanly = false;
    try {
      const pulled = await handle.pullDocumentFromBridge({
        clientSessionId: bridgeClientSessionIdRef.current,
        fenceSyncSeq,
        fenceContextSeq,
        retiredClientIds: retiredBridgeClientIdsRef.current,
        signal: manualAc.signal,
      });
      if (!mountedRef.current || bridgeHandleRef.current !== handle || bridgeOpSeqRef.current !== myOpSeq) return;
      // NEVER silently replace the user's local drawing with a blank restarted MCP server before SSE reconnects!
      if (preOpEpoch && pulled.serverEpoch && pulled.serverEpoch !== preOpEpoch) {
        bridgeServerEpochRef.current = pulled.serverEpoch;
        if (pulled.serverVersion !== null) bridgeServerVersionRef.current = pulled.serverVersion;
        bridgeAnchoredToServerRef.current = false;
        bridgeConflictRef.current = true;
        setBridgeHasConflict(true);
        setBridgeDetail(
          'Bridge server restarted — click Pull again to load the restarted MCP drawing or Push to MCP to upload your tab.',
        );
        return;
      }
      // Pass pullStartRev (NEVER null!) so edits drawn by the user WHILE Pull was in flight are NEVER silently replaced,
      // and pass adoptRemoteLayer: true + baseDoc: undefined so explicit Pull adopts MCP's active layer & settings faithfully!
      const res = onApplyDocumentRef.current({
        tabId: targetTabId,
        baseRevision: pullStartRev,
        nextDoc: pulled.doc,
        baseDoc: undefined,
        adoptRemoteLayer: true,
        logSummary: '[MCP Live Bridge] Pulled drawing from MCP server.',
        source: 'bridge',
      });
      if (res.applied && res.committedRevision !== undefined) {
        if (pulled.serverEpoch) bridgeServerEpochRef.current = pulled.serverEpoch;
        if (pulled.serverVersion !== null) bridgeServerVersionRef.current = pulled.serverVersion;
        bridgeSyncedUiRevRef.current = pulled.basedOnUiRevision;
        bridgeInFlightSyncRevRef.current = null;
        lastBridgeAppliedRef.current = {
          tabId: targetTabId,
          revision: res.committedRevision,
          doc: pulled.doc,
        };
        bridgeBoundTabNameRef.current = pulled.doc.name;
        setBridgeBoundTabName(pulled.doc.name);
        const sseDuring = sseVersionDuringManualOpRef.current as { epoch: string | null; version: number } | null;
        const sseNewerThanPull = Boolean(
          sseDuring &&
            pulled.serverEpoch &&
            (sseDuring.epoch !== pulled.serverEpoch ||
              (pulled.serverVersion !== null && sseDuring.version > pulled.serverVersion)),
        );
        if (sseNewerThanPull) {
          if (sseDuring!.epoch === pulled.serverEpoch) {
            bridgeServerVersionRef.current = sseDuring!.version;
          }
          bridgeAnchoredToServerRef.current = false;
          bridgeConflictRef.current = true;
          setBridgeHasConflict(true);
          setBridgeDetail('MCP received a newer edit while Pull was in flight — click Pull again or Push to MCP.');
        } else {
          bridgeAnchoredToServerRef.current = true;
          bridgeConflictRef.current = false;
          pullSucceededCleanly = true;
          setBridgeHasConflict(false);
          setBridgeDetail('Pulled drawing from MCP server.');
        }
      } else {
        if (pulled.serverEpoch === bridgeServerEpochRef.current && pulled.serverVersion !== null) {
          bridgeServerVersionRef.current = Math.max(bridgeServerVersionRef.current ?? 0, pulled.serverVersion);
        }
        bridgeConflictRef.current = true;
        setBridgeHasConflict(true);
        const alreadyHasActionHint = Boolean(
          res.reason && /push to mcp|pull|switch to model|exit trace|close block|close bedit/i.test(res.reason),
        );
        const cleanReason = res.reason ? res.reason.replace(/\.+$/, '') : '';
        setBridgeDetail(
          res.reason
            ? alreadyHasActionHint
              ? `Pull skipped: ${res.reason}`
              : `Pull skipped (${cleanReason}) — click Pull again or Push to MCP.`
            : 'Local drawing changed while Pull was in flight — click Pull again or Push to MCP.',
        );
      }
    } catch (err) {
      if (mountedRef.current && bridgeOpSeqRef.current === myOpSeq) {
        const sseDuring = sseVersionDuringManualOpRef.current as { epoch: string | null; version: number } | null;
        const msg = err instanceof Error ? err.message : String(err);
        const mcpActuallyChanged = Boolean(
          sseDuring &&
            ((sseDuring.epoch && preOpEpoch && sseDuring.epoch !== preOpEpoch) ||
              preOpVersion === null ||
              sseDuring.version > preOpVersion),
        );
        if (mcpActuallyChanged) {
          if (sseDuring!.epoch && sseDuring!.epoch === bridgeServerEpochRef.current) {
            bridgeServerVersionRef.current = Math.max(bridgeServerVersionRef.current ?? 0, sseDuring!.version);
          }
          bridgeAnchoredToServerRef.current = false;
          bridgeConflictRef.current = true;
          setBridgeHasConflict(true);
          setBridgeDetail(`${msg} (MCP also updated while Pull was in flight — click Pull again or Push to MCP.)`);
        } else {
          setBridgeDetail(`${msg.replace(/\.+$/, '')} — click Pull or Push to MCP to retry.`);
        }
      }
    } finally {
      if (bridgeManualAbortRef.current === manualAc) {
        bridgeManualAbortRef.current = null;
      }
      if (bridgeOpSeqRef.current === myOpSeq) {
        bridgeManualOpInFlightRef.current = false;
        bridgeManualOpRef.current = null;
        if (mountedRef.current) setBridgeManualOp(null);
        sseVersionDuringManualOpRef.current = null;
        if (
          mountedRef.current &&
          bridgeHandleRef.current === handle &&
          bridgeBoundTabIdRef.current === targetTabId &&
          !bridgeConflictRef.current
        ) {
          const postSnap = getTabSnapshotRef.current?.(targetTabId);
          const curApplied = lastBridgeAppliedRef.current;
          const stillDirty =
            Boolean(postSnap && !postSnap.mutationBlockReason) &&
            (!curApplied || curApplied.tabId !== targetTabId || curApplied.revision !== postSnap!.editRevision);
          const editedDuringOp = Boolean(
            postSnap && !postSnap.mutationBlockReason && postSnap.editRevision !== pullStartRev,
          );
          if (pullSucceededCleanly) {
            bridgeContextDirtyRef.current = false;
            if (capturedContextGen > bridgeContextAckGenRef.current) {
              bridgeContextAckGenRef.current = capturedContextGen;
            }
            if (stillDirty) {
              void flushBoundAutoSyncRef.current();
            } else {
              // Refresh UI context (pruned selection, units, viewport) after explicit Pull too!
              flushBoundUiContextRef.current();
            }
          } else {
            const layerDrifted = Boolean(
              postSnap &&
                !postSnap.mutationBlockReason &&
                curApplied &&
                curApplied.tabId === targetTabId &&
                curApplied.doc.currentLayer !== postSnap.doc.currentLayer,
            );
            if (editedDuringOp) {
              void flushBoundAutoSyncRef.current();
            } else if (
              bridgeContextDirtyRef.current ||
              layerDrifted ||
              hadPendingContext ||
              bridgeContextGenRef.current > bridgeContextAckGenRef.current
            ) {
              bridgeContextDirtyRef.current = false;
              flushBoundUiContextRef.current();
            }
          }
        } else if (
          mountedRef.current &&
          bridgeHandleRef.current === handle &&
          bridgeBoundTabIdRef.current === targetTabId &&
          !pullSucceededCleanly &&
          (bridgeContextDirtyRef.current ||
            hadPendingContext ||
            bridgeContextGenRef.current > bridgeContextAckGenRef.current)
        ) {
          bridgeContextDirtyRef.current = false;
          flushBoundUiContextRef.current();
        }
      }
    }
  };

  const boundTabExists = useMemo(() => {
    if (!bridgeBoundTabId) return false;
    return Boolean(getTabSnapshot?.(bridgeBoundTabId));
    // Re-evaluate whenever active tab or tab count changes
  }, [bridgeBoundTabId, activeTabId, tabCount, getTabSnapshot]);

  // If the bound drawing tab is closed while connected (e.g. while in Paper Space / TRACE / BEDIT),
  // immediately clear this client's mutationBlockReason & selection on MCP!
  useEffect(() => {
    const handle = bridgeHandleRef.current;
    if (!handle || bridgeStatus !== 'connected' || !bridgeBoundTabId || boundTabExists) return;
    const seq = ++uiContextSeqRef.current;
    const includeCloseVer =
      bridgeAnchoredToServerRef.current &&
      !bridgeConflictRef.current &&
      bridgeServerVersionRef.current !== null;
    void handle
      .sendUiContext({
        connected: true,
        documentName: '',
        activeSpace: 'model',
        units: '',
        camera: null,
        visibleBBox: null,
        selectedIds: [],
        mutationBlockReason: null,
        clientSessionId: bridgeClientSessionIdRef.current,
        contextSeq: seq,
        expectedServerEpoch: bridgeServerEpochRef.current,
        ...(includeCloseVer ? { expectedServerVersion: bridgeServerVersionRef.current } : {}),
      })
      .catch(() => {
        // ignore transient error
      });
  }, [bridgeStatus, bridgeBoundTabId, boundTabExists]);

  const capability = (available: boolean) => available ? (da ? 'Klar' : 'Ready') : (da ? 'Ikke tilgængelig' : 'N/A');
  const presetLabel = (p: typeof AI_PROVIDER_PRESETS[number]) => da
    ? ({ custom: 'Egen OpenAI-kompatibel', ollama: 'Ollama (lokal / privat)', lmstudio: 'LM Studio (lokal)', openai: p.label })[p.id]
    : p.label;
  const activePreset = AI_PROVIDER_PRESETS.find((p) => p.id === settings.preset) ?? AI_PROVIDER_PRESETS[0];
  // Strictly bind Undo AI Step to the EXACT AI commit revision on the active tab (outside BEDIT/TRACE/Paper Space!) so it NEVER undoes manual user work!
  const canUndoLastAiCommit =
    canUndo &&
    mutationBlockReason === null &&
    lastAiCommit !== null &&
    lastAiCommit.tabId === activeTabId &&
    lastAiCommit.revision === activeTabRevision;

  // Post-commit Live Bridge state push for test harness (tree-shaken in production; AiAssistantPanelStub ignores in v1)
  useLayoutEffect(() => {
    if (!TEST_HOOKS_ENABLED || !onTestBridgeState) return;
    registerTestHookProviders({
      getBridgeLiveRefs: () => ({
        serverEpoch: bridgeServerEpochRef.current,
        serverVersion: bridgeServerVersionRef.current,
        syncSeq: uiSyncSeqRef.current,
        sseConnectCount: testSseConnectCountRef.current,
        lastSseDocUpdateVersion: testLastSseDocUpdateVersionRef.current,
        lastSseDocUpdateCount: testLastSseDocUpdateCountRef.current,
      }),
    });
    onTestBridgeState({
      connected: hasBridgeHandle && bridgeStatus === 'connected',
      status: bridgeHasConflict ? 'conflict' : bridgeStatus,
      serverEpoch: bridgeServerEpochRef.current,
      serverVersion: bridgeServerVersionRef.current,
      syncSeq: uiSyncSeqRef.current,
      conflict: bridgeHasConflict,
      boundTabId: bridgeBoundTabId,
      manualOp: bridgeManualOp,
      lastError: bridgeStatus === 'error' ? bridgeDetail : null,
      ...(hasBridgeHandle ? {} : { sseConnected: false }),
    });
  }, [
    onTestBridgeState,
    hasBridgeHandle,
    bridgeStatus,
    bridgeHasConflict,
    bridgeBoundTabId,
    bridgeManualOp,
    bridgeDetail,
  ]);

  const examples = (
    <div className="ai-starter-list">
      {STARTER_PROMPTS.map((s) => (
        <button
          key={s.label}
          type="button"
          className="ai-starter-chip"
          disabled={busy || voiceModeState === 'transcribing'}
          onClick={() => {
            if (!busy && voiceModeState !== 'transcribing') {
              setShowExamples(false);
              void sendPrompt(tr(s.prompt, 'aiStart'), false, undefined, undefined, false, s.readOnly === 'inspect' ? 'inspect' : !!s.readOnly);
            }
          }}
        >
          {tr(s.label, 'aiStart')}
        </button>
      ))}
    </div>
  );
  return (
    <aside
      data-testid="ai-panel"
      className="cad-dock-panel right-dock ai-dock"
      aria-label={tr("AI & Voice Drafting Assistant")}
      onKeyDown={e => {
        if (e.key === 'Escape' && showExamples) {
          e.stopPropagation(); setShowExamples(false);
        } else if (e.key === 'Escape' && (showSettings || showBridge)) {
          e.stopPropagation(); setShowSettings(false); setShowBridge(false);
        }
      }}
      style={hidden ? { display: 'none' } : undefined}
    >
      <div className="dock-header ai-dock-header">
        <div className="ai-title-wrap">
          <span className="ai-badge">AI</span>
          <span>{tr("AI Chat")}</span>
          <span className="ai-provider-chip" title={`${presetLabel(activePreset)} · ${settings.model}`}>
            {settings.preset === 'ollama' ? (da ? 'Lokal' : 'Local') : da && settings.preset === 'custom' ? 'Egen' : settings.preset.toUpperCase()}
          </span>
        </div>
        <div className="ai-header-actions">
          <button
            type="button"
            className={`ai-icon-btn ${settings.autoSpeak ? 'active' : ''}`}
            onClick={() => {
              const next = !settings.autoSpeak;
              if (!next) {
                stopSpeaking();
                setSpeakingMsgId(null);
              }
              updateSettings({ autoSpeak: next });
            }}
            title={settings.autoSpeak ? (da ? 'Oplæsning er slået til (klik for at slå fra)' : 'Voice Replies ON (Click to mute)') : (da ? 'Læs AI-svar op' : 'Read AI replies aloud (TTS)')}
            aria-label={tr("Toggle read replies aloud")}
          >
            <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M3 9h4l5-4v14l-5-4H3z" />
              <path d={settings.autoSpeak ? 'M16 8q4 4 0 8M19 5q6 7 0 14' : 'M16 9l6 6m0-6-6 6'} />
            </svg>
          </button>
          <button
            type="button"
            data-testid="ai-bridge-toggle"
            className={`ai-icon-btn ${showBridge || bridgeStatus === 'connected' ? 'active' : ''}`}
            onClick={() => {
              setShowBridge((v) => !v);
              setShowSettings(false);
            }}
            title={tr('AI connections', 'aiStart')}
            aria-label={tr('AI connections', 'aiStart')}
            aria-expanded={showBridge}
          >
            ⇄
          </button>
          <button
            type="button"
            data-testid="ai-settings-toggle"
            className={`ai-icon-btn ${showSettings ? 'active' : ''}`}
            onClick={() => {
              setShowSettings((v) => !v);
              setShowBridge(false);
            }}
            title={tr("AI Provider & Voice Settings")}
            aria-label={tr("Toggle AI Settings")}
          >
            ⚙
          </button>
          <button type="button" className="dock-close" onClick={onClose} title={tr("Hide AI Assistant")} aria-label={tr("Close AI Assistant")}>
            ×
          </button>
        </div>
      </div>

      {/* Mode notice banner when editing is currently protected (TRACE / BEDIT / Paper Space) */}
      {mutationBlockReason && (
        <div className="ai-mode-banner" role="status">
          {tr("Read-only mode:")} {mutationBlockReason}
        </div>
      )}

      <div className="ai-scroll" key={showSettings ? 'settings' : showBridge ? 'bridge' : 'chat'}>
      {/* Collapsible Provider & Voice Settings */}
      {showSettings && (
        <div className="ai-drawer" role="region" aria-label={tr("AI Provider and Voice Settings")}>
          <div className="ai-field">
            <label htmlFor="ai-preset-select">{tr("Provider Preset")}</label>
            <select
              id="ai-preset-select"
              value={settings.preset}
              onChange={(e) => handlePresetChange(e.target.value as AiProviderPresetId)}
            >
              {AI_PROVIDER_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {presetLabel(p)}
                </option>
              ))}
            </select>
          </div>
          <div className="ai-field">
            <label htmlFor="ai-base-url">{tr("OpenAI-Compatible Base URL")}</label>
            <input
              id="ai-base-url"
              type="text"
              value={settings.baseUrl}
              onChange={(e) => updateSettings({ baseUrl: e.target.value })}
              placeholder="http://localhost:11434/v1"
            />
          </div>
          <div className="ai-field">
            <label htmlFor="ai-model-input">{tr("Model")}</label>
            <input
              id="ai-model-input"
              type="text"
              value={settings.model}
              onChange={(e) => updateSettings({ model: e.target.value })}
              placeholder={activePreset.defaultModel}
            />
          </div>
          <div className="ai-field">
            <label htmlFor="ai-api-key">
              {tr('API key for this session', 'aiStart')}{endpointOrigin && ` (${endpointOrigin})`}
            </label>
            <input
              id="ai-api-key"
              type="password"
              value={apiKey}
              onChange={(e) => handleApiKeyChange(e.target.value)}
              placeholder={activePreset.requiresKey ? 'sk-...' : ''}
              autoComplete="off"
            />
          </div>
          <div className="ai-probe">
            <button type="button" className="mini-btn" disabled={checking || busy}
              onClick={() => void testConnection()}>{tr('Test connection')}</button>
            <span role="status">{probeResult || tr('Only the model list is requested. No drawing is sent.', 'aiStart')}</span>
          </div>
          <div className="ai-field-row">
            <div className="ai-field">
              <label htmlFor="ai-voice-lang">{tr("Voice Language")}</label>
              <select
                id="ai-voice-lang"
                value={settings.followUiLanguage ? '' : settings.voiceLang}
                onChange={(e) => updateSettings({ voiceLang: e.target.value || autoVoice, followUiLanguage: !e.target.value })}
              >
                <option value="">Auto ({autoVoice})</option>
                {VOICE_LANGUAGES.map((v) => (
                  <option key={v.code} value={v.code}>
                    {v.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="ai-field">
              <label htmlFor="ai-whisper-model">{tr("Whisper Model")}</label>
              <input
                id="ai-whisper-model"
                type="text"
                value={settings.whisperModel}
                onChange={(e) => updateSettings({ whisperModel: e.target.value })}
                placeholder="whisper-1"
              />
            </div>
          </div>
          <label className="ai-checkbox">
            <input
              type="checkbox"
              checked={settings.useWhisperFallback}
              onChange={(e) => updateSettings({ useWhisperFallback: e.target.checked })}
            />
            <span>{tr("Use Whisper audio-upload fallback (for RDS / offline speech)")}</span>
          </label>
          <div className="ai-cap-row">
            <span>{tr("STT:")} {voiceCaps.webSpeechRecognition ? 'Web Speech' : (da ? 'Reserve' : 'Fallback')}</span>
            <span>{tr("TTS:")} {capability(voiceCaps.speechSynthesis)}</span>
            <span>{tr("Mic Rec:")} {capability(voiceCaps.mediaRecorder)}</span>
          </div>
        </div>
      )}

      {/* Collapsible Live Co-pilot Bridge Drawer */}
      {showBridge && (
        <div className="ai-drawer" role="region" aria-label={tr('AI connections', 'aiStart')}>
          {onOpenAgentConnect && (
            <>
              <div className="ai-drawer-note">
                {tr('Connect AI Agent lets another AI app work in Desk2D via MCP.', 'aiStart')}{' '}
                {tr('This needs the Desk2D desktop app', 'agentConnect')}
              </div>
              <button type="button" className="mini-btn accent" data-testid="ai-agent-guide" onClick={onOpenAgentConnect}>
                {tr('Connect AI Agent…')}
              </button>
            </>
          )}
          <div className="ai-drawer-note">
            {tr('For a direct connection, use the address and code from your local Desk2D server.', 'aiStart')}
          </div>
          <div className="ai-field">
            <label htmlFor="bridge-url-input">{tr('Address')}</label>
            <input
              id="bridge-url-input"
              data-testid="bridge-url-input"
              type="text"
              value={bridgeUrl}
              onChange={(e) => setBridgeUrl(e.target.value)}
              placeholder="http://127.0.0.1:54321"
            />
          </div>
          <div className="ai-field">
            <label htmlFor="bridge-token-input">{tr('Connection code', 'aiStart')}</label>
            <input
              id="bridge-token-input"
              data-testid="bridge-token-input"
              type="password"
              ref={bridgeCodeRef}
              value={bridgeToken}
              aria-invalid={missingCode}
              aria-describedby={missingCode ? 'bridge-code-error' : undefined}
              onChange={(e) => {
                setBridgeToken(e.target.value);
                setMissingCode(false);
              }}
              placeholder={tr('Connection code', 'aiStart')}
              autoComplete="off"
            />
          </div>
          {missingCode && (
            <div id="bridge-code-error" role="alert" className="ai-bridge-status status-error">
              <strong>{tr('Enter the connection code.', 'aiStart')}</strong>
            </div>
          )}
          <div className="ai-bridge-actions">
            {hasBridgeHandle ? (
              <>
                <button
                  type="button"
                  data-testid="bridge-push-btn"
                  className="mini-btn"
                  disabled={bridgeManualOp !== null}
                  onClick={() => void handlePushToBridge(false)}
                >
                  {bridgeManualOp === 'push' ? 'Pushing…' : 'Push to MCP'}
                </button>
                <button
                  type="button"
                  data-testid="bridge-pull-btn"
                  className="mini-btn"
                  disabled={bridgeManualOp !== null}
                  onClick={() => void handlePullFromBridge()}
                >
                  {bridgeManualOp === 'pull' ? 'Pulling…' : 'Pull'}
                </button>
                {bridgeBoundTabId && bridgeBoundTabId !== activeTabId && (
                  <button
                    type="button"
                    data-testid="bridge-bind-tab-btn"
                    className="mini-btn"
                    disabled={bridgeManualOp !== null}
                    onClick={() => void handlePushToBridge(true)}
                    title={tr("Rebind Live Bridge to the currently open tab")}
                  >
                    {bridgeManualOp === 'push' ? 'Binding…' : 'Bind This Tab'}
                  </button>
                )}
                <button type="button" data-testid="bridge-disconnect-btn" className="mini-btn ai-danger-btn" onClick={() => handleDisconnectBridge()}>
                  {tr("Disconnect")}
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  data-testid="bridge-connect-btn"
                  className="mini-btn ai-primary-btn"
                  disabled={bridgeStatus === 'connecting'}
                  onClick={handleConnectBridge}
                >
                  {bridgeStatus === 'connecting' ? tr('Connecting…') : tr('Connect external AI')}
                </button>
                {bridgeStatus === 'connecting' && (
                  <button type="button" className="mini-btn ai-danger-btn" onClick={() => handleDisconnectBridge()}>
                    {tr("Cancel")}
                  </button>
                )}
              </>
            )}
          </div>
          {hasBridgeHandle && bridgeBoundTabName && (
            <div className="ai-drawer-note">
              {tr("Bound tab:")} <strong>{bridgeBoundTabName}</strong>
              {!boundTabExists
                ? ' (closed — click "Bind This Tab" or Disconnect)'
                : bridgeBoundTabId !== activeTabId
                  ? ' (viewing another tab — auto-sync paused for other tabs)'
                  : ''}
            </div>
          )}
          <div data-testid="bridge-status" className={`ai-bridge-status status-${bridgeHasConflict ? 'error' : bridgeStatus}`}>
            {!hasBridgeHandle && bridgeStatus === 'error'
              ? <strong role="alert">{tr('Could not connect. Check the local server, address and code.', 'aiStart')}</strong>
              : bridgeStatus === 'disconnected' && !bridgeDetail
                ? tr('Not connected', 'agentConnect')
                : <>{tr("Status:")} <strong>{bridgeHasConflict ? 'conflict' : bridgeStatus}</strong> — {bridgeDetail}</>}
          </div>
        </div>
      )}

      {/* Message Feed */}
      <div className="ai-messages">
        {messages.length > 0 && (
          messages.map((m) => (
            <div key={m.id} className={`ai-msg ai-msg-${m.role} ${m.error ? 'ai-msg-error' : ''}`}>
              <div className="ai-msg-meta">
                <span>
                  {m.role === 'user' ? (m.viaVoice ? (da ? 'Du (stemme)' : 'You (Voice)') : da ? 'Du' : 'You') : 'Desk2D AI'}
                </span>
                {m.role === 'assistant' && !m.error && voiceCaps.speechSynthesis && (
                  <button
                    type="button"
                    className="ai-speak-btn"
                    onClick={() => handleSpeakMessage(m.id, m.content)}
                    title={speakingMsgId === m.id ? (da ? 'Stop oplæsning' : 'Stop speaking') : (da ? 'Læs op' : 'Read aloud')}
                    aria-label={speakingMsgId === m.id ? (da ? 'Stop oplæsning' : 'Stop speaking') : (da ? 'Læs svaret op' : 'Read reply aloud')}
                  >
                    {speakingMsgId === m.id ? 'Stop' : da ? 'Læs op' : 'Speak'}
                  </button>
                )}
              </div>
              {(() => {
                const targetCommits =
                  m.commitTabId && m.commitTabId !== activeTabId
                    ? getTabSnapshot?.(m.commitTabId)?.activeCommitIds
                    : undefined;
                const isUndone = Boolean(
                  m.commitId &&
                    (targetCommits ? !targetCommits.includes(m.commitId) : !activeCommitIdSet.has(m.commitId)),
                );
                const bannerText = m.warning || (isUndone ? (da ? 'Fortrudt af dig.' : 'Undone by user.') : '');
                return bannerText ? <div className="ai-msg-warning">⚠ {bannerText}</div> : null;
              })()}
              {m.toolTraces && m.toolTraces.length > 0 && (
                <div className="ai-tool-traces">
                  {m.toolTraces.map((t) => (
                    <ToolTrace key={t.id} trace={t} da={da} />
                  ))}
                </div>
              )}
              {!!m.toolTraces?.length && /\{\s*"ok"\s*:\s*(true|false),\s*"summary"\s*:/.test(m.content)
                ? <details className="ai-msg-body"><summary>{da ? 'Vis udbyderens fulde svar' : 'View full provider reply'}</summary>{m.content}</details>
                : <div className="ai-msg-body">{m.content}</div>}
            </div>
          ))
        )}

        {!showSettings && !showBridge && !busy && (!messages.length || messages[messages.length - 1].error) && (
          <div className="ai-empty-state">
            {!messages.length && <AiPaths lang={lang} />}
            <div className="ai-empty-title">{tr('Check connection', 'aiStart')}</div>
            {activePreset.localFirst && (
              <ol className="ai-empty-desc" style={{ margin: 0, paddingInlineStart: '1.5em', overflowWrap: 'anywhere' }}>
                <li>{trFmt('Install and open {app} from {site}.', settings.preset === 'ollama'
                  ? { app: 'Ollama', site: 'ollama.com' }
                  : { app: 'LM Studio', site: 'lmstudio.ai' }, 'aiStart')}</li>
                <li>{settings.preset === 'ollama'
                  ? trFmt('Download the model {model} in Ollama.', { model: settings.model.trim() || activePreset.defaultModel }, 'aiStart')
                  : tr('Load a model and start the local server in LM Studio.', 'aiStart')}</li>
                <li>{tr('Test connection')}</li>
              </ol>
            )}
            <div className="ai-starter-list">
              <button type="button" className="mini-btn accent" data-testid="ai-retry" disabled={checking}
                onClick={() => void testConnection()}>{tr('Try again')}</button>
              <button type="button" className="mini-btn" data-testid="ai-open-settings" onClick={() => setShowSettings(true)}>
                {tr('AI settings')}
              </button>
            </div>
            <small role="status" className="ai-provider-note">
              {probeResult || tr('Only the model list is requested. No drawing is sent.', 'aiStart')}
            </small>
            <small className="ai-provider-note">
              {tr('Your provider may receive messages, drawing data and selected images.', 'aiStart')}
            </small>
            {!messages.length && examples}
          </div>
        )}
        {busy && (
          <div className="ai-msg ai-msg-assistant ai-msg-working">
            <div className="ai-msg-meta">
              <span>{tr("Desk2D AI · Working…")}</span>
            </div>
            {liveTraces.length > 0 && (
              <div className="ai-tool-traces">
                {liveTraces.map((t) => (
                  <ToolTrace key={t.id} trace={t} da={da} />
                ))}
              </div>
            )}
          </div>
        )}
        <div ref={messagesEndRef} />
      </div>

      </div>
      {/* Undo & Utility Strip */}
      {(messages.length > 0 || voiceError || interimTranscript) && (
        <div className="ai-status-strip">
          {interimTranscript && (
            <div className="ai-interim">{tr("🎤 Listening: “")}{interimTranscript}”</div>
          )}
          {voiceError && <div className="ai-voice-error">{voiceError}</div>}
          {messages.length > 0 && showExamples && !busy && examples}
          {messages.length > 0 && (
            <div className="ai-quick-actions">
              <button type="button" className="mini-btn" disabled={busy} aria-expanded={showExamples}
                onClick={() => setShowExamples(v => !v)}>{da ? 'Eksempler' : 'Examples'}</button>
              {canUndoLastAiCommit && (
                <button
                  type="button"
                  className="mini-btn"
                  onClick={() => {
                    onUndo();
                  }}
                  title={tr("Undo last AI drawing change (Ctrl+Z)")}
                >
                  {tr("↶ Undo AI Step")}
                </button>
              )}
              <button
                type="button"
                className="mini-btn"
                disabled={busy}
                onClick={() => {
                  stopSpeaking();
                  setSpeakingMsgId(null);
                  setLastAiCommit(null);
                  setShowExamples(false);
                  setMessages([]);
                }}
              >
                {tr("Clear Chat")}
              </button>
            </div>
          )}
        </div>
      )}

      {/* Composer & Voice Controls */}
      <div className="ai-composer">
        <div className="ai-context-toggles">
          <label className="ai-checkbox-inline" title={tr("Include currently selected entity IDs in AI context")}>
            <input
              type="checkbox"
              checked={settings.includeSelection}
              onChange={(e) => updateSettings({ includeSelection: e.target.checked })}
            />
            <span>{tr("Sel (")}{selectedIds.size})</span>
          </label>
          <label className="ai-checkbox-inline" title={tr("Attach a PNG canvas screenshot for vision-capable models")}>
            <input
              type="checkbox"
              checked={settings.attachVisionSnapshot}
              onChange={(e) => updateSettings({ attachVisionSnapshot: e.target.checked })}
            />
            <span>{da ? 'Billede' : tr("Vision")}</span>
          </label>
          <label className="ai-checkbox-inline" title={tr("Automatically send dictated voice commands without pressing Send")}>
            <input
              type="checkbox"
              checked={handsFreeVoice}
              onChange={(e) => setHandsFreeVoice(e.target.checked)}
            />
            <span>{tr("Hands-free")}</span>
          </label>
        </div>

        <div className="ai-input-row">
          <textarea
            ref={textareaRef}
            data-testid="ai-prompt-input"
            className={`ai-textarea ${busy ? 'ai-textarea-busy' : ''}`}
            rows={2}
            value={input}
            readOnly={busy || voiceModeState === 'transcribing'}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                if (!busy && voiceModeState !== 'transcribing') {
                  void sendPrompt(input, false);
                }
              }
            }}
            placeholder={
              busy
                ? (da ? 'AI arbejder… tryk på Stop for at afbryde' : 'AI is working… press Stop to cancel')
                : voiceModeState === 'listening'
                  ? (da ? 'Lytter… sig din tegneinstruktion' : 'Listening… speak your 2D CAD instruction')
                  : voiceModeState === 'recording'
                    ? (da ? 'Optager… klik på mikrofonen for at få teksten' : 'Recording audio clip… click mic to transcribe')
                    : tr('Ask AI to draft, dimension, inspect, or speak with mic…', 'aiStart')
            }
            aria-label={tr("AI prompt input")}
          />
          <div className="ai-composer-btns">
            <button
              type="button"
              className={`ai-mic-btn ${voiceModeState !== 'idle' ? 'recording' : ''}`}
              onClick={() => void handleToggleVoiceInput()}
              disabled={(busy && voiceModeState === 'idle') || voiceModeState === 'transcribing'}
              title={
                voiceModeState === 'listening'
                  ? (da ? 'Stop diktering' : 'Stop voice listening')
                  : voiceModeState === 'recording'
                    ? (da ? 'Stop optagelsen og vis teksten' : 'Stop recording & transcribe')
                    : voiceModeState === 'transcribing'
                      ? (da ? 'Omsætter tale til tekst…' : 'Transcribing audio...')
                      : `${da ? 'Stemmeinput' : 'Voice Input'} (${settings.voiceLang})`
              }
              aria-label={tr("Toggle voice input")}
            >
              {voiceModeState === 'transcribing' ? '…' : (
                <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                  {voiceModeState === 'idle' ? <>
                    <rect x="9" y="2" width="6" height="12" rx="3" />
                    <path d="M5 10v1a7 7 0 0 0 14 0v-1M12 18v4M9 22h6" />
                  </> : <rect x="5" y="5" width="14" height="14" fill="currentColor" />}
                </svg>
              )}
            </button>
            {busy ? (
              <button type="button" className="ai-send-btn stop" onClick={handleStopGeneration} title={tr("Stop generation")}>
                {tr("Stop")}
              </button>
            ) : (
              <button
                type="button"
                data-testid="ai-send-btn"
                className="ai-send-btn"
                disabled={!input.trim() || voiceModeState === 'transcribing'}
                onClick={() => void sendPrompt(input, false)}
                title={tr("Send prompt (Enter)")}
              >
                {tr("Send")}
              </button>
            )}
          </div>
        </div>
      </div>
    </aside>
  );
};
