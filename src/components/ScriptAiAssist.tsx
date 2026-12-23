import React, { useEffect, useId, useRef, useState } from 'react';
import type { CadDocument } from '@core/index';
import { trBi, type AppLanguage } from '@core/i18n';
import {
  AI_PROVIDER_PRESETS,
  hasStoredAiSettings,
  loadAiSettings,
  loadSessionApiKey,
  saveAiSettings,
  switchAiPreset,
  type AiAssistantSettings,
  type AiProviderPresetId,
} from '../libs/agent/aiChatClient';
import {
  buildScriptAssistContext,
  isLocalEndpoint,
  listLocalModels,
  requestScriptDraft,
  scanScriptRisks,
  type ScriptAssistErrorCode,
  type ScriptAssistRetry,
} from '../libs/agent/scriptAssist';
import type { ScriptAiMeta, ScriptBuffer, ScriptLang } from './ScriptConsolePanel';
import { useUiI18n } from './UiLanguageContext';
import './ScriptAiAssist.css';

/**
 * AISCRIPT (desktop Preview): describe a task in your own words, get ONE script draft from a local AI app
 * in the Script Console, then Run / Edit / Discard it. Nothing runs or changes the drawing without a click.
 * Loaded lazily, and compiled only into builds with AI support, so the browser edition never contains it.
 */
export interface ScriptAiAssistProps {
  lang: ScriptLang;
  buffer: ScriptBuffer;
  doc: CadDocument;
  selectedIds: ReadonlySet<string>;
  /** Increases each time AISCRIPT is started: expands the section and focuses the description. */
  openSignal: number;
  /** A macro is running: Run waits for it. */
  busy: boolean;
  /** Error of the last run of AI code in this language, for "Send error to AI". */
  lastError: { lang: ScriptLang; message: string; drawingChanged?: boolean } | null;
  onProposal: (lang: ScriptLang, code: string, meta: Omit<ScriptAiMeta, 'previous' | 'pending'>) => void;
  onRun: () => void;
  onEdit: () => void;
  onDiscard: () => void;
  onOpenHelp: (articleId: string) => void;
}

const LOCAL_PRESETS: AiProviderPresetId[] = ['ollama', 'lmstudio', 'custom'];
const DESCRIBE_LABEL: Record<ScriptLang, [string, string]> = {
  scr: ['Describe what the command script (.scr) should do', 'Beskriv, hvad kommandoscriptet (.scr) skal gøre'],
  lisp: ['Describe what the LISP program should do', 'Beskriv, hvad LISP-programmet skal gøre'],
  js: ['Describe what the JavaScript macro should do', 'Beskriv, hvad JavaScript-makroen skal gøre'],
};
const CODE_NAME: Record<ScriptLang, string> = { scr: '.scr', lisp: 'LISP', js: 'JavaScript' };
/** Problems with the AI's answer, not with the connection: the fix is a better description, not AI settings. */
const ANSWER_ERRORS = new Set<ScriptAssistErrorCode>(['empty', 'no-script', 'wrong-language']);
/** The description asks for file work, which AI scripts never do (host file actions are skipped). */
const FILE_WISH = /(?<!\p{L})(save|saveas|export|import|open|print|plot|publish|pdf|dxf|dwg|png|svg|file|gem|gemme|eksport\p{L}*|åbn|udskriv\p{L}*|fil|filen)(?!\p{L})/iu;
const PLACEHOLDER: Record<ScriptLang, [string, string]> = {
  scr: ['e.g. Draw a 200 × 100 rectangle at 0,0 with a Ø20 hole in each corner, 15 from the edges', 'fx Tegn et rektangel på 200 × 100 i 0,0 med et Ø20-hul i hvert hjørne, 15 fra kanterne'],
  lisp: ['e.g. Make a command HOLES that draws 8 holes Ø10 on a circle with radius 60 around a point I click', 'fx Lav en kommando HULLER, der tegner 8 huller Ø10 på en cirkel med radius 60'],
  js: ['e.g. Number the selected circles from left to right with text height 5', 'fx Nummerér de valgte cirkler fra venstre mod højre med teksthøjde 5'],
};

/** The description survives closing the console during this session. */
let rememberedRequest = '';

function presetLabel(id: AiProviderPresetId, da: boolean): string {
  if (id === 'ollama') return 'Ollama';
  if (id === 'lmstudio') return 'LM Studio';
  return da ? 'Anden lokal server' : 'Other local server';
}

/** Set when the user saves a provider here: AI Chat may store its defaults without the user choosing them. */
const SETUP_KEY = 'desk2d_script_ai_setup_v1';
function setupSaved(): boolean {
  try {
    return window.localStorage.getItem(SETUP_KEY) === '1';
  } catch {
    return false;
  }
}
function markSetupSaved(): void {
  try {
    window.localStorage.setItem(SETUP_KEY, '1');
  } catch {
    // Private window: setup is asked again next time.
  }
}

function isReady(s: AiAssistantSettings): boolean {
  return setupSaved() && hasStoredAiSettings() && LOCAL_PRESETS.includes(s.preset) && isLocalEndpoint(s.baseUrl) && Boolean(s.model.trim());
}

export const ScriptAiAssist: React.FC<ScriptAiAssistProps> = (props) => {
  const { lang: uiLang } = useUiI18n();
  const ui = uiLang as AppLanguage;
  const da = ui === 'da';
  const t = (en: string, dk: string) => trBi(en, dk, ui);
  const { lang, buffer } = props;
  const [expanded, setExpanded] = useState(props.openSignal > 0);
  const [settings, setSettings] = useState<AiAssistantSettings>(() => {
    const s = loadAiSettings();
    return LOCAL_PRESETS.includes(s.preset) ? s : switchAiPreset(s, 'ollama');
  });
  const [ready, setReady] = useState(() => isReady(loadAiSettings()));
  const [setupOpen, setSetupOpen] = useState(false);
  const [request, setRequestState] = useState(rememberedRequest);
  const setRequest = (v: string) => {
    rememberedRequest = v;
    setRequestState(v);
  };
  const [busyAi, setBusyAi] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<{ code: ScriptAssistErrorCode; message: string; request?: string } | null>(null);
  const [models, setModels] = useState<string[]>([]);
  const [probe, setProbe] = useState<{ ok: boolean; text: string } | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const jobRef = useRef(0);
  const requestRef = useRef<HTMLTextAreaElement>(null);
  const setupRef = useRef<HTMLSelectElement>(null);
  const proposalRef = useRef<HTMLDivElement>(null);
  const errorRef = useRef<HTMLDivElement>(null);
  const fixRef = useRef<HTMLButtonElement>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      jobRef.current++;
      abortRef.current?.abort();
    };
  }, []);

  // AISCRIPT: open the section and put the cursor where the user starts.
  useEffect(() => {
    if (props.openSignal <= 0) return;
    setExpanded(true);
    requestAnimationFrame(() => (isReady(settings) && !setupOpen ? requestRef.current : setupRef.current)?.focus({ preventScroll: true }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.openSignal]);

  const cancel = () => {
    jobRef.current++;
    abortRef.current?.abort();
    abortRef.current = null;
    setBusyAi(false);
    setNote(t('Stopped. Nothing was changed.', 'Stoppet. Intet blev ændret.'));
    requestRef.current?.focus({ preventScroll: true });
  };
  const cancelRef = useRef(cancel);
  cancelRef.current = cancel;

  // Esc stops the AI wherever focus is in the app, but leaves other open dialogs alone.
  useEffect(() => {
    if (!busyAi) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const target = e.target instanceof Element ? e.target : null;
      const dlg = target?.closest('[role="dialog"], .modal-card');
      if (dlg && !dlg.closest('[data-testid="script-console"]')) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      cancelRef.current();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [busyAi]);

  const describeError = (code: ScriptAssistErrorCode, message: string): string => {
    const where = settings.baseUrl;
    switch (code) {
      case 'unreachable':
        return settings.preset === 'lmstudio'
          ? t(`LM Studio did not answer at ${where}. Open LM Studio, load a model and start the local server (Developer → Start Server), then try again.`,
            `LM Studio svarede ikke på ${where}. Åbn LM Studio, indlæs en model og start den lokale server (Developer → Start Server), og prøv igen.`)
          : settings.preset === 'ollama'
            ? t(`Ollama did not answer at ${where}. Start the Ollama app (or run "ollama serve"), then try again.`,
              `Ollama svarede ikke på ${where}. Start Ollama-appen (eller kør "ollama serve"), og prøv igen.`)
            : t(`No AI server answered at ${where}. Start it, or correct the address in AI settings.`,
              `Ingen AI-server svarede på ${where}. Start den, eller ret adressen under AI-indstillinger.`);
      case 'model-missing':
        return settings.preset === 'ollama'
          ? t(`The model "${settings.model}" is not installed. Run "ollama pull ${settings.model}" or choose another model in AI settings.`,
            `Modellen "${settings.model}" er ikke installeret. Kør "ollama pull ${settings.model}", eller vælg en anden model under AI-indstillinger.`)
          : t(`The model "${settings.model}" was not found. Choose another model in AI settings.`, `Modellen "${settings.model}" blev ikke fundet. Vælg en anden model under AI-indstillinger.`);
      case 'denied':
        return t('The AI server refused the request (access denied). Check its settings.', 'AI-serveren afviste forespørgslen (adgang nægtet). Kontrollér dens indstillinger.');
      case 'not-local':
        return t('AI script help only uses an AI app on this PC (address starting with http://localhost or http://127.0.0.1), so your drawing stays here.',
          'AI-hjælp til scripts bruger kun en AI-app på denne pc (adresse, der begynder med http://localhost eller http://127.0.0.1), så din tegning bliver her.');
      case 'no-model':
        return t('Choose a model in AI settings.', 'Vælg en model under AI-indstillinger.');
      case 'empty':
        return t('The AI answered without a script. Describe the task a little more precisely and try again.', 'AI\'en svarede uden et script. Beskriv opgaven lidt mere præcist, og prøv igen.');
      case 'no-script':
        return t(`The AI did not write a script. It answered: "${message}" Add the missing details to your description, then click Write script.`,
          `AI'en skrev ikke et script. Den svarede: "${message}" Tilføj det, der mangler, i din beskrivelse, og klik så på Skriv script.`);
      case 'wrong-language':
        return t(`The AI wrote ${message || 'another language'} code, which Desk2D cannot run. Try again, or add "in ${CODE_NAME[lang]}" to your description.`,
          `AI'en skrev kode i ${message || 'et andet sprog'}, som Desk2D ikke kan køre. Prøv igen, eller skriv "i ${CODE_NAME[lang]}" i din beskrivelse.`);
      case 'not-ai':
        return t(`Something answered at ${settings.baseUrl}, but it is not an AI server (it sent a web page or other data). Check the address in AI settings.`,
          `Noget svarede på ${settings.baseUrl}, men det er ikke en AI-server (den sendte en webside eller andre data). Kontrollér adressen under AI-indstillinger.`);
      default:
        return t(`The AI could not write the script: ${message}`, `AI'en kunne ikke skrive scriptet: ${message}`);
    }
  };

  const generate = (retry?: ScriptAssistRetry) => {
    setNote(null);
    setError(null);
    if (!ready) {
      setExpanded(true);
      setSetupOpen(true);
      setNote(t('Connect a local AI app first (below), then click Write script again.', 'Forbind først en lokal AI-app (herunder), og klik så på Skriv script igen.'));
      requestAnimationFrame(() => setupRef.current?.focus({ preventScroll: true }));
      return;
    }
    const text = (retry ? buffer.ai?.request ?? request : request).trim();
    if (!text) {
      setNote(t('Describe in your own words what the script should do.', 'Beskriv med dine egne ord, hvad scriptet skal gøre.'));
      requestRef.current?.focus({ preventScroll: true });
      return;
    }
    const target = lang;
    const job = ++jobRef.current;
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setBusyAi(true);
    void requestScriptDraft({
      settings,
      apiKey: loadSessionApiKey(settings.baseUrl),
      lang: target,
      request: text,
      context: buildScriptAssistContext(props.doc, props.selectedIds),
      retry: retry ?? null,
      signal: ctrl.signal,
    })
      .then((draft) => {
        if (!mounted.current || job !== jobRef.current) return;
        // An answer in another console language goes to that tab, so Run uses the right interpreter.
        props.onProposal(draft.lang, draft.code, {
          request: text,
          explanation: draft.explanation,
          risks: scanScriptRisks(draft.code, draft.lang),
          ...(draft.otherLanguage ? { otherLanguage: draft.otherLanguage } : {}),
          ...(draft.movedFrom ? { movedFrom: draft.movedFrom } : {}),
          fixedError: Boolean(retry),
        });
      })
      .catch((err: { code?: ScriptAssistErrorCode; message?: string }) => {
        if (!mounted.current || job !== jobRef.current) return;
        if (err.code === 'cancelled') return;
        setError({ code: err.code ?? 'other', message: err.message ?? String(err), request: text });
      })
      .finally(() => {
        if (mounted.current && job === jobRef.current) {
          setBusyAi(false);
          abortRef.current = null;
        }
      });
  };

  const saveSetup = () => {
    const next = { ...settings, baseUrl: settings.baseUrl.trim(), model: settings.model.trim() };
    if (!isLocalEndpoint(next.baseUrl)) {
      setProbe({ ok: false, text: describeError('not-local', '') });
      return;
    }
    if (!next.model) {
      setProbe({ ok: false, text: describeError('no-model', '') });
      return;
    }
    saveAiSettings(next);
    markSetupSaved();
    setSettings(next);
    setReady(isReady(next));
    setSetupOpen(false);
    setProbe(null);
    setNote(t('AI settings saved. Describe the script and click Write script.', 'AI-indstillinger gemt. Beskriv scriptet, og klik på Skriv script.'));
    requestAnimationFrame(() => requestRef.current?.focus({ preventScroll: true }));
  };

  const testConnection = () => {
    setProbe({ ok: true, text: t('Testing…', 'Tester…') });
    void listLocalModels({ settings, apiKey: loadSessionApiKey(settings.baseUrl) })
      .then((ids) => {
        if (!mounted.current) return;
        setModels(ids);
        let has = ids.includes(settings.model.trim());
        if (!has && ids.length === 1) {
          setSettings((s) => ({ ...s, model: ids[0] }));
          has = true;
          setProbe({ ok: true, text: t(`Connected. Model "${ids[0]}" selected. Click Save.`, `Forbundet. Modellen "${ids[0]}" er valgt. Klik på Gem.`) });
          return;
        }
        setProbe({
          ok: true,
          text: !ids.length
            ? t('Connected, but no models are installed yet.', 'Forbundet, men der er endnu ingen modeller installeret.')
            : has
              ? t(`Connected. "${settings.model}" is installed.`, `Forbundet. "${settings.model}" er installeret.`)
              : t(`Connected. Pick one of the ${ids.length} installed models in the Model field.`, `Forbundet. Vælg en af de ${ids.length} installerede modeller i feltet Model.`),
        });
      })
      .catch((err: { code?: ScriptAssistErrorCode; message?: string }) => {
        if (!mounted.current) return;
        const code = err.code ?? 'other';
        setProbe({
          ok: false,
          text: code === 'other'
            ? t(`Could not test the connection: ${err.message ?? ''} Correct the address above (for example http://127.0.0.1:1234/v1 for LM Studio or http://localhost:11434/v1 for Ollama), then click Test connection again.`,
              `Forbindelsen kunne ikke testes: ${err.message ?? ''} Ret adressen ovenfor (fx http://127.0.0.1:1234/v1 til LM Studio eller http://localhost:11434/v1 til Ollama), og klik så på Test forbindelse igen.`)
            : describeError(code, err.message ?? ''),
        });
      });
  };

  const riskText = (r: { id: string; detail: string }): string => {
    switch (r.id) {
      case 'files':
        return t(`${r.detail} works with files: it is skipped when this AI script runs.`, `${r.detail} arbejder med filer: det springes over, når dette AI-script kører.`);
      case 'undo':
        return t(`${r.detail} changes the undo history: it is ignored, so one Ctrl+Z still undoes the whole run.`, `${r.detail} ændrer fortrydelseshistorikken: det ignoreres, så ét Ctrl+Z stadig fortryder hele kørslen.`);
      case 'erase-all':
        return t(`${r.detail} erases every object in the drawing.`, `${r.detail} sletter alle objekter i tegningen.`);
      case 'deletes':
        return t('It deletes objects.', 'Det sletter objekter.');
      case 'network':
        return t(`It tries to use the network (${r.detail}). The JavaScript sandbox blocks that.`, `Det forsøger at bruge netværket (${r.detail}). JavaScript-sandkassen blokerer det.`);
      default:
        return r.detail;
    }
  };

  const ai = buffer.ai;
  const showFix = Boolean(ai && props.lastError && props.lastError.lang === lang && !ai.pending && !busyAi);
  // A new suggestion: bring the card (and the code right below it) into view.
  const pendingKey = ai?.pending ? `${lang}:${buffer.code.length}:${ai.explanation}` : '';
  useEffect(() => {
    if (pendingKey) requestAnimationFrame(() => proposalRef.current?.scrollIntoView({ block: 'start', behavior: 'auto' }));
  }, [pendingKey]);
  // A failed AI run: the next useful key is Enter on "Send error to AI" (Ctrl+Z then undoes the drawing, not the text).
  const failed = showFix ? props.lastError : null;
  useEffect(() => {
    if (failed) requestAnimationFrame(() => fixRef.current?.focus({ preventScroll: false }));
  }, [failed]);
  // An answer without a script: keep its buttons in view (small screens).
  useEffect(() => {
    if (error) requestAnimationFrame(() => errorRef.current?.scrollIntoView({ block: 'nearest', behavior: 'auto' }));
  }, [error]);
  const chip = `${presetLabel(settings.preset, da)} · ${settings.model}`;
  const modelListId = `script-ai-models-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;

  return (
    <section className="script-ai" data-testid="script-ai" aria-label={t('AI script help', 'AI-hjælp til scripts')}>
      {!expanded ? (
        <button type="button" className="mini-btn script-ai-open" data-testid="script-ai-open" onClick={() => {
          setExpanded(true);
          requestAnimationFrame(() => (ready ? requestRef.current : setupRef.current)?.focus({ preventScroll: true }));
        }}>
          {t('✨ Write with AI…', '✨ Skriv med AI…')}
        </button>
      ) : (
        <div className="script-ai-box">
          <div className="script-ai-head">
            <strong>{t('Write a script with AI', 'Skriv et script med AI')}</strong>
            <span className="script-ai-actions">
              <button type="button" className="mini-btn" data-testid="script-ai-settings" aria-expanded={setupOpen || !ready}
                onClick={() => setSetupOpen((v) => !v)}>
                {t('AI settings', 'AI-indstillinger')}
              </button>
              <button type="button" className="mini-btn" aria-label={t('Help for AI script help', 'Hjælp til AI-hjælp til scripts')} onClick={() => props.onOpenHelp('scripts-ai')}>?</button>
              <button type="button" className="mini-btn" aria-label={t('Hide AI script help', 'Skjul AI-hjælp til scripts')} disabled={busyAi} onClick={() => setExpanded(false)}>×</button>
            </span>
          </div>
          {(setupOpen || !ready) && (
            <div className="script-ai-setup" data-testid="script-ai-setup">
              {!ready && (
                <p className="script-ai-guide">
                  {t('AI script help uses an AI app on this PC, so your drawing stays here. 1. Install Ollama (ollama.com) or LM Studio (lmstudio.ai). 2. Download a model, e.g. run "ollama pull qwen2.5-coder:7b". 3. Choose it here, click Test connection and then Save.',
                    'AI-hjælp til scripts bruger en AI-app på denne pc, så din tegning bliver her. 1. Installér Ollama (ollama.com) eller LM Studio (lmstudio.ai). 2. Hent en model, fx ved at køre "ollama pull qwen2.5-coder:7b". 3. Vælg den her, klik på Test forbindelse og derefter Gem.')}
                </p>
              )}
              <label className="script-ai-field">
                <span>{t('AI app', 'AI-app')}</span>
                <select ref={setupRef} data-testid="script-ai-preset" value={settings.preset} onChange={(e) => {
                  setSettings((s) => switchAiPreset(s, e.target.value as AiProviderPresetId));
                  setModels([]);
                  setProbe(null);
                }}>
                  {AI_PROVIDER_PRESETS.filter((p) => LOCAL_PRESETS.includes(p.id)).map((p) => (
                    <option key={p.id} value={p.id}>{presetLabel(p.id, da)}</option>
                  ))}
                </select>
              </label>
              <label className="script-ai-field">
                <span>{t('Address', 'Adresse')}</span>
                <input data-testid="script-ai-url" value={settings.baseUrl} spellCheck={false}
                  onChange={(e) => setSettings((s) => ({ ...s, baseUrl: e.target.value }))} />
              </label>
              <label className="script-ai-field">
                <span>{t('Model', 'Model')}</span>
                <input data-testid="script-ai-model" value={settings.model} spellCheck={false} list={modelListId}
                  onChange={(e) => setSettings((s) => ({ ...s, model: e.target.value }))} />
                <datalist id={modelListId}>{models.map((m) => <option key={m} value={m} />)}</datalist>
              </label>
              <div className="mini-row script-ai-buttons">
                <button type="button" className="mini-btn" data-testid="script-ai-test" onClick={testConnection}>{t('Test connection', 'Test forbindelse')}</button>
                <button type="button" className="btn-primary" data-testid="script-ai-save" onClick={saveSetup}>{t('Save', 'Gem')}</button>
              </div>
              {probe && <div role="status" className={`prop-hint ${probe.ok ? '' : 'script-ai-bad'}`} data-testid="script-ai-probe">{probe.text}</div>}
            </div>
          )}
          {ready && !setupOpen && (
            <>
              <label className="script-ai-label" htmlFor="script-ai-request">
                {DESCRIBE_LABEL[lang][da ? 1 : 0]}
                <span className="prop-hint script-ai-chip" title={settings.baseUrl}>{chip}</span>
              </label>
              <textarea
                id="script-ai-request"
                ref={requestRef}
                data-testid="script-ai-request"
                rows={3}
                value={request}
                placeholder={PLACEHOLDER[lang][da ? 1 : 0]}
                onChange={(e) => setRequest(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    if (!busyAi) generate();
                  }
                }}
              />
              <div className="mini-row script-ai-buttons">
                <button type="button" className="btn-primary" data-testid="script-ai-generate" disabled={busyAi} onClick={() => generate()}>
                  {busyAi ? t('Writing…', 'Skriver…') : t('Write script', 'Skriv script')}
                </button>
                {busyAi && (
                  <button type="button" className="btn-secondary" data-testid="script-ai-cancel" onClick={cancel}>
                    {t('Stop (Esc)', 'Stop (Esc)')}
                  </button>
                )}
              </div>
              <p className="prop-hint script-ai-privacy">
                {t('Sent to the AI app: your description, units, layer names and object counts. Text in the drawing is not sent.',
                  'Sendes til AI-appen: din beskrivelse, enheder, lagnavne og antal objekter. Tekst i tegningen sendes ikke.')}
              </p>
            </>
          )}
          {busyAi && <div role="status" className="prop-hint" data-testid="script-ai-status">{t('The AI is writing the script… Esc stops it.', 'AI\'en skriver scriptet … Esc stopper den.')}</div>}
          {note && !busyAi && <div role="status" className="prop-hint" data-testid="script-ai-note">{note}</div>}
          {error && !busyAi && (
            <div ref={errorRef} role="alert" className="script-ai-error" data-testid="script-ai-error">
              <span>{describeError(error.code, error.message)}</span>
              {error.code === 'no-script' && FILE_WISH.test(error.request ?? '') && (
                <span data-testid="script-ai-filehint">{t('Scripts written with AI help never save, export, open or print files. Use the File menu or the Output tab for that.',
                  'Scripts skrevet med AI-hjælp gemmer, eksporterer, åbner eller udskriver aldrig filer. Brug menuen Filer eller fanen Eksport til det.')}</span>
              )}
              {ai?.pending && (
                <span data-testid="script-ai-stale">{t('Your previous suggestion is unchanged in the editor below.', 'Dit forrige forslag står uændret i editoren herunder.')}</span>
              )}
              <span className="mini-row script-ai-buttons">
                {ANSWER_ERRORS.has(error.code) && (
                  <button type="button" className="mini-btn accent" data-testid="script-ai-change" onClick={() => {
                    setError(null);
                    const ta = requestRef.current;
                    ta?.focus({ preventScroll: true });
                    ta?.setSelectionRange(ta.value.length, ta.value.length);
                  }}>{t('Change description', 'Ret beskrivelsen')}</button>
                )}
                <button type="button" className="mini-btn" onClick={() => generate()}>{t('Try again', 'Prøv igen')}</button>
                {!ANSWER_ERRORS.has(error.code) && (
                  <button type="button" className="mini-btn" onClick={() => setSetupOpen(true)}>{t('AI settings', 'AI-indstillinger')}</button>
                )}
              </span>
            </div>
          )}
        </div>
      )}
      {ai?.pending && (
        <div ref={proposalRef} className="script-ai-proposal" data-testid="script-ai-proposal" role="region" aria-label={t('AI suggestion', 'AI-forslag')}>
          <strong>{error && !busyAi
            ? ai.edited
              ? t('Your edited code (unchanged) in the editor below', 'Din rettede kode (uændret) i editoren herunder')
              : t('Previous AI suggestion (unchanged) in the editor below', 'Forrige AI-forslag (uændret) i editoren herunder')
            : ai.edited
              ? t('AI suggestion, changed by you, in the editor below', 'AI-forslag, rettet af dig, i editoren herunder')
              : ai.fixedError ? t('Corrected AI suggestion in the editor below', 'Rettet AI-forslag i editoren herunder') : t('AI suggestion in the editor below', 'AI-forslag i editoren herunder')}</strong>
          {ai.explanation && (
            <p className="script-ai-explain" data-testid="script-ai-explanation">
              {ai.edited && <em>{t("The AI's explanation of its original code: ", 'AI\'ens forklaring af dens oprindelige kode: ')}</em>}
              {ai.explanation}
            </p>
          )}
          {ai.edited && (
            <p className="prop-hint" data-testid="script-ai-edited">{t('Run uses your changed code. Discard brings back what you had before the AI suggestion.', 'Kør bruger din rettede kode. Kassér henter det tilbage, du havde før AI-forslaget.')}</p>
          )}
          {ai.movedFrom && (
            <p className="script-ai-warn" data-testid="script-ai-moved">{t(`The AI wrote ${CODE_NAME[lang]} instead of ${CODE_NAME[ai.movedFrom]}, so the suggestion is in the ${CODE_NAME[lang]} tab.`, `AI'en skrev ${CODE_NAME[lang]} i stedet for ${CODE_NAME[ai.movedFrom]}, så forslaget står under fanen ${CODE_NAME[lang]}.`)}</p>
          )}
          {ai.otherLanguage && (
            <p className="script-ai-warn">{t(`The AI labelled the code as "${ai.otherLanguage}". Check that it is ${CODE_NAME[lang]} code.`, `AI'en mærkede koden som "${ai.otherLanguage}". Kontrollér, at det er ${CODE_NAME[lang]}-kode.`)}</p>
          )}
          {ai.risks.length > 0 && (
            <ul className="script-ai-risks" data-testid="script-ai-risks">
              {ai.risks.map((r) => <li key={r.id + r.detail}>{riskText(r)}</li>)}
            </ul>
          )}
          <p className="prop-hint">{t('Nothing runs until you click Run. One Ctrl+Z undoes the whole run.', 'Intet kører, før du klikker på Kør. Ét Ctrl+Z fortryder hele kørslen.')}</p>
          <div className="mini-row script-ai-buttons">
            <button type="button" className="btn-primary" data-testid="script-ai-run" disabled={props.busy} onClick={props.onRun}>{t('Run', 'Kør')}</button>
            <button type="button" className="mini-btn" data-testid="script-ai-edit" onClick={props.onEdit}>{t('Edit', 'Ret')}</button>
            <button type="button" className="mini-btn" data-testid="script-ai-discard" onClick={props.onDiscard}>{t('Discard', 'Kassér')}</button>
          </div>
        </div>
      )}
      {showFix && (
        <div className="script-ai-fix" role="alert" data-testid="script-ai-fixbox">
          <span>{t('The AI script stopped with an error (see the result below).', 'AI-scriptet stoppede med en fejl (se resultatet herunder).')}{' '}
            {props.lastError?.drawingChanged
              ? t('Commands before the error were applied: one Undo (Ctrl+Z) removes them.', 'Kommandoerne før fejlen blev udført: én Fortryd (Ctrl+Z) fjerner dem.')
              : t('The drawing was not changed.', 'Tegningen blev ikke ændret.')}</span>
          <button ref={fixRef} type="button" className="mini-btn accent" data-testid="script-ai-fix" disabled={busyAi}
            onClick={() => {
              setExpanded(true);
              generate({ code: buffer.code, error: props.lastError!.message });
            }}>
            {t('Send error to AI', 'Send fejlen til AI')}
          </button>
        </div>
      )}
    </section>
  );
};

export default ScriptAiAssist;
