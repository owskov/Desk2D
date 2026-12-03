export {
  AGENT_TOOLS,
  FORBIDDEN_OBJECT_KEYS,
  isForbiddenObjectKey,
  toOpenAiTools,
  type AgentHostIO,
  type AgentToolDefinition,
  type AgentToolImageContent,
  type AgentToolName,
  type AgentToolResult,
  type AgentUiContext,
  type OpenAiToolSchema,
} from './types';
export { AgentSessionManager, type AgentSession } from './sessionManager';
export {
  buildDocumentSummary,
  measureArea,
  measureDistance,
  measureIntersections,
  queryDocumentEntities,
  runAuditCheck,
  runCompareCheck,
  runCountCheck,
  runOverkillCheck,
  summarizeEntityCompact,
  type CompactEntitySummary,
  type QueryEntitiesParams,
} from './inspect';
export {
  renderAnnotatedSvgPreview,
  type RenderPreviewOptions,
  type RenderPreviewResult,
} from './preview';
export {
  base64ToBytes,
  bytesToBase64,
  executeAgentTool,
} from './toolExecutor';
export {
  VOICE_LANGUAGES,
  createBrowserSpeechRecognizer,
  getVoiceCapabilities,
  sanitizeTextForSpeech,
  speakText,
  startAudioClipRecorder,
  stopSpeaking,
  transcribeAudioViaWhisperEndpoint,
  type AudioClipRecorderHandle,
  type SpeechRecognizerController,
  type VoiceCapabilities,
  type VoiceLanguageOption,
} from './voice';
export {
  AI_PROVIDER_PRESETS,
  extractEndpointOrigin,
  getDefaultAiSettings,
  loadAiSettings,
  loadSessionApiKey,
  runAiAssistantTurn,
  saveAiSettings,
  saveSessionApiKey,
  validateEndpointBaseUrl,
  type AiAssistantSettings,
  type AiChatMessage,
  type AiProviderPreset,
  type AiProviderPresetId,
  type AiToolTrace,
  type RunAiTurnOptions,
  type RunAiTurnResult,
} from './aiChatClient';
export {
  LiveBridgeConflictError,
  connectLiveBridge,
  validateLoopbackBridgeUrl,
  type LiveBridgeClientHandle,
  type LiveBridgeConfig,
  type LiveBridgeDocUpdateMeta,
  type LiveBridgeStatus,
  type LiveBridgeSyncOptions,
  type LiveBridgeSyncResult,
} from './liveBridgeClient';
export {
  buildMarkupAssistTrace,
  executeNaturalSelectionCommand,
  runPreExportDrawingAudit,
  type NaturalBatchResult,
  type PreExportAuditFinding,
  type PreExportAuditReport,
} from './v4AiAssist';
