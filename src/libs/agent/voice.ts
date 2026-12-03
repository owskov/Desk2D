export interface VoiceLanguageOption {
  code: string;
  label: string;
}

export const VOICE_LANGUAGES: readonly VoiceLanguageOption[] = [
  { code: 'da-DK', label: 'Dansk (da-DK)' },
  { code: 'en-US', label: 'English (en-US)' },
  { code: 'en-GB', label: 'English (en-GB)' },
  { code: 'de-DE', label: 'Deutsch (de-DE)' },
  { code: 'sv-SE', label: 'Svenska (sv-SE)' },
  { code: 'nb-NO', label: 'Norsk (nb-NO)' },
];

export interface VoiceCapabilities {
  webSpeechRecognition: boolean;
  speechSynthesis: boolean;
  mediaRecorder: boolean;
}

interface SpeechRecognitionAlternativeLike {
  transcript: string;
  confidence: number;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: SpeechRecognitionResultLike;
  };
}

interface SpeechRecognitionErrorEventLike {
  error: string;
  message?: string;
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export function getVoiceCapabilities(): VoiceCapabilities {
  const hasWindow = typeof window !== 'undefined';
  return {
    webSpeechRecognition: getSpeechRecognitionCtor() !== null,
    speechSynthesis:
      hasWindow &&
      typeof window.speechSynthesis !== 'undefined' &&
      typeof SpeechSynthesisUtterance !== 'undefined',
    mediaRecorder:
      hasWindow &&
      typeof MediaRecorder !== 'undefined' &&
      typeof navigator !== 'undefined' &&
      typeof navigator.mediaDevices?.getUserMedia === 'function',
  };
}

/**
 * Strip markdown syntax, code fences, JSON blobs, and URLs so TTS output sounds natural.
 */
export function sanitizeTextForSpeech(raw: string): string {
  if (!raw) return '';
  let text = raw
    // Replace fenced code blocks with a brief spoken cue
    .replace(/```[\s\S]*?```/g, ' code snippet ')
    // Strip inline code backticks while keeping content
    .replace(/`([^`]+)`/g, '$1')
    // Convert markdown links [label](url) -> label
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    // Strip bare URLs
    .replace(/https?:\/\/\S+/g, '')
    // Strip markdown headings, blockquotes, and list markers
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s{0,3}>\s?/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    // Strip paired markdown emphasis WITHOUT touching math (`x * 2`) or identifier underscores (`3_4`, `A_WALL`)!
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/(^|[\s([{"'])__([^_\s][^_]*?)__(?=$|[\s)\]}"'.,!?;:])/g, '$1$2')
    .replace(/(^|[\s([{"'])\*([^*\s][^*]*?)\*(?=$|[\s)\]}"'.,!?;:])/g, '$1$2')
    .replace(/(^|[\s([{"'])_([^_\s][^_]*?)_(?=$|[\s)\]}"'.,!?;:])/g, '$1$2')
    .replace(/~~([^~]+)~~/g, '$1')
    // Clean table pipes
    .replace(/\|/g, ', ')
    // Collapse whitespace
    .replace(/\s+/g, ' ')
    .trim();

  // Cap overly long spoken responses so TTS stays responsive
  if (text.length > 900) {
    const cut = text.slice(0, 900);
    const lastPeriod = Math.max(cut.lastIndexOf('.'), cut.lastIndexOf('!'), cut.lastIndexOf('?'));
    text = lastPeriod > 200 ? cut.slice(0, lastPeriod + 1) : `${cut.trim()}...`;
  }
  return text;
}

export interface SpeechRecognizerController {
  start: () => void;
  stop: () => void;
  abort: () => void;
}

export function createBrowserSpeechRecognizer(options: {
  lang: string;
  onStart?: () => void;
  onInterim?: (text: string) => void;
  onFinal?: (text: string) => void;
  onError?: (message: string) => void;
  onEnd?: () => void;
}): SpeechRecognizerController | null {
  const Ctor = getSpeechRecognitionCtor();
  if (!Ctor) return null;

  const rec = new Ctor();
  rec.lang = options.lang || 'da-DK';
  rec.continuous = false;
  rec.interimResults = true;
  rec.maxAlternatives = 1;

  rec.onstart = () => options.onStart?.();
  rec.onend = () => options.onEnd?.();
  rec.onerror = (ev) => {
    const code = ev?.error || 'unknown';
    const friendly =
      code === 'not-allowed' || code === 'service-not-allowed'
        ? 'Microphone permission denied. Allow microphone access in browser settings or enable Whisper fallback.'
        : code === 'no-speech'
          ? 'No speech detected. Try speaking closer to the microphone.'
          : code === 'audio-capture'
            ? 'No microphone detected on this device.'
            : code === 'network'
              ? 'Browser speech service unavailable offline. Enable Whisper fallback in AI Settings.'
              : `Voice recognition error: ${code}`;
    options.onError?.(friendly);
  };
  rec.onresult = (ev) => {
    let interim = '';
    let finalText = '';
    for (let i = ev.resultIndex; i < ev.results.length; i++) {
      const res = ev.results[i];
      const part = res[0]?.transcript ?? '';
      if (res.isFinal) finalText += part;
      else interim += part;
    }
    if (interim.trim()) options.onInterim?.(interim.trim());
    if (finalText.trim()) options.onFinal?.(finalText.trim());
  };

  return {
    start: () => rec.start(),
    stop: () => rec.stop(),
    abort: () => rec.abort(),
  };
}

export interface AudioClipRecorderHandle {
  stop: () => Promise<{ blob: Blob; mimeType: string }>;
  cancel: () => void;
}

/**
 * Record an audio clip via MediaRecorder for Whisper-compatible transcription fallback.
 * Always releases microphone MediaStream tracks cleanly on stop or cancel.
 */
export async function startAudioClipRecorder(): Promise<AudioClipRecorderHandle> {
  if (!getVoiceCapabilities().mediaRecorder) {
    throw new Error('Audio recording (MediaRecorder / getUserMedia) is not available in this browser.');
  }
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const releaseTracks = () => {
    for (const track of stream.getTracks()) {
      try {
        track.stop();
      } catch {
        // ignore
      }
    }
  };

  let preferredMime: string | undefined;
  let recorder: MediaRecorder;
  const chunks: Blob[] = [];
  try {
    preferredMime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'].find((m) => {
      try {
        return MediaRecorder.isTypeSupported(m);
      } catch {
        return false;
      }
    });
    recorder = preferredMime ? new MediaRecorder(stream, { mimeType: preferredMime }) : new MediaRecorder(stream);
    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) chunks.push(ev.data);
    };
    recorder.start();
  } catch (err) {
    releaseTracks();
    throw err;
  }

  return {
    stop: () =>
      new Promise<{ blob: Blob; mimeType: string }>((resolve, reject) => {
        if (recorder.state === 'inactive') {
          releaseTracks();
          const mimeType = recorder.mimeType || preferredMime || 'audio/webm';
          resolve({ blob: new Blob(chunks, { type: mimeType }), mimeType });
          return;
        }
        recorder.onerror = () => {
          releaseTracks();
          reject(new Error('Audio recording failed.'));
        };
        recorder.onstop = () => {
          releaseTracks();
          const mimeType = recorder.mimeType || preferredMime || 'audio/webm';
          resolve({ blob: new Blob(chunks, { type: mimeType }), mimeType });
        };
        recorder.stop();
      }),
    cancel: () => {
      try {
        if (recorder.state !== 'inactive') recorder.stop();
      } catch {
        // ignore
      }
      releaseTracks();
    },
  };
}

export async function transcribeAudioViaWhisperEndpoint(options: {
  blob: Blob;
  baseUrl: string;
  apiKey?: string;
  model?: string;
  lang?: string;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}): Promise<string> {
  const cleanBase = options.baseUrl.trim().replace(/\/+$/, '');
  let parsed: URL;
  try {
    parsed = new URL(cleanBase);
  } catch {
    throw new Error('Invalid AI endpoint URL for transcription.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http:// and https:// endpoints are allowed.');
  }

  const ext = options.blob.type.includes('mp4')
    ? 'm4a'
    : options.blob.type.includes('ogg')
      ? 'ogg'
      : 'webm';
  const form = new FormData();
  form.append('file', options.blob, `voice.${ext}`);
  form.append('model', options.model?.trim() || 'whisper-1');
  if (options.lang) {
    form.append('language', options.lang.split('-')[0]);
  }

  const headers: Record<string, string> = {};
  if (options.apiKey?.trim()) {
    headers.Authorization = `Bearer ${options.apiKey.trim()}`;
  }

  const fetcher = options.fetchImpl ?? fetch;
  const resp = await fetcher(`${cleanBase}/audio/transcriptions`, {
    method: 'POST',
    headers,
    body: form,
    signal: options.signal,
  });

  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    throw new Error(`Whisper transcription HTTP ${resp.status}: ${errText.slice(0, 200) || resp.statusText}`);
  }
  const data = (await resp.json()) as { text?: string };
  return typeof data.text === 'string' ? data.text.trim() : '';
}

export function stopSpeaking(): void {
  if (typeof window !== 'undefined' && typeof window.speechSynthesis !== 'undefined') {
    try {
      window.speechSynthesis.cancel();
    } catch {
      // ignore
    }
  }
}

export function speakText(
  rawText: string,
  options?: {
    lang?: string;
    rate?: number;
    onStart?: () => void;
    onEnd?: () => void;
    onError?: (err: string) => void;
  },
): boolean {
  if (!getVoiceCapabilities().speechSynthesis) return false;
  const cleaned = sanitizeTextForSpeech(rawText);
  if (!cleaned) return false;

  stopSpeaking();

  const utter = new SpeechSynthesisUtterance(cleaned);
  const lang = options?.lang || 'da-DK';
  utter.lang = lang;
  utter.rate = options?.rate ?? 1.02;

  try {
    const voices = window.speechSynthesis.getVoices();
    const exact = voices.find((v) => v.lang.toLowerCase() === lang.toLowerCase());
    const prefix = voices.find((v) => v.lang.toLowerCase().startsWith(lang.split('-')[0].toLowerCase()));
    if (exact) utter.voice = exact;
    else if (prefix) utter.voice = prefix;
  } catch {
    // ignore voice list errors
  }

  utter.onstart = () => options?.onStart?.();
  utter.onend = () => options?.onEnd?.();
  utter.onerror = (ev) => options?.onError?.(ev.error || 'Speech synthesis error');

  window.speechSynthesis.speak(utter);
  return true;
}
