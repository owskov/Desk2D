import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppLanguage, getManualDownloadSectionUrl, getTauriInvoke, openAllowedUpdateUrl } from '@core/index';
import {
  AGENT_EXAMPLE_PROMPTS,
  buildAgentCliCommand,
  buildAgentCodexToml,
  buildAgentConnectPrompt,
  buildAgentMcpJson,
  isSafeLaunchPath,
} from '../libs/agent/agentConnect';

/** Status of a window that an AI app started (null in a normal Desk2D window). */
export interface AgentWindowStatus {
  state: 'connected' | 'working' | 'disconnected';
  lastAction: string;
  windowVisible: boolean;
  calls: number;
}

interface AgentHostInfo {
  supported: boolean;
  worker: boolean;
  exePath: string;
  isStorePackage: boolean;
}

export interface AgentConnectDialogProps {
  uiLang: AppLanguage;
  agentStatus: AgentWindowStatus | null;
  onClose: () => void;
}

const TEXT = {
  en: {
    title: 'Connect an AI agent',
    intro:
      'Let the AI app you already use — T3 Code, Claude Code, Antigravity, Cursor, Codex and others — work in Desk2D on this computer. It opens a Desk2D window when it starts working, so you can watch every step.',
    step1: '1. Copy this message and paste it into your AI app',
    step1Hint: 'Your AI app adds Desk2D by itself. You only do this once.',
    copy: 'Copy message',
    copied: 'Copied ✓',
    copyFailed: 'Could not copy — select the text and press Ctrl+C.',
    modeLegend: 'While the agent works',
    modeVisible: 'Show Desk2D so I can watch (recommended)',
    modeSilent: 'Silent — keep the Desk2D window hidden',
    modeHint: 'You can also just tell the agent "work silently" or "show Desk2D" at any time.',
    step2: '2. Then ask for what you need',
    step2Hint: 'Examples — click one to copy it, then change the folder:',
    filesNote:
      'Your original files are never replaced unless you ask for it: results are written to a new "desk2d-output" folder next to them.',
    manual: 'Set it up by hand instead',
    manualClaude: 'Claude Code (terminal)',
    manualCodex: 'Codex (terminal)',
    manualCodexToml: 'Codex app (add to config.toml in your .codex folder, then start a new chat)',
    manualJson: 'Cursor, Antigravity, Claude Desktop and others (MCP settings file)',
    advanced: 'Limit the agent to one folder (optional)',
    advancedHint: 'With a folder here, the agent can only read and write drawings inside it.',
    folderPlaceholder: 'C:\\Jobs',
    folderInvalid: 'This folder path contains characters that cannot be used here.',
    copySnippet: 'Copy',
    close: 'Close',
    loading: 'Looking for Desk2D on this computer…',
    needDesktopTitle: 'This needs the Desk2D desktop app',
    needDesktop:
      'An AI app starts Desk2D on your own computer, so the connection works with the installed desktop app — not with Desk2D in the browser. Install it (free), open Connect AI Agent there, and follow the two steps.',
    getDesktop: 'Get the desktop app →',
    storeTitle: 'Microsoft Store edition',
    store:
      'AI apps start Desk2D by its file path, and the Store edition moves to a new path with every update. Install the Windows installer edition from desk2d.com next to it and connect from there.',
    unsupportedTitle: 'This Desk2D build cannot be started by an AI app',
    unsupported: 'Install the current desktop version from desk2d.com and open Connect AI Agent again.',
    workerTitle: 'This window is connected to an AI agent',
    workerDisconnected: 'The AI app has disconnected',
    workerCalls: (n: number) => `${n} step${n === 1 ? '' : 's'} so far`,
    workerHint: 'Everything the agent does lands in the drawing as normal steps — Ctrl+Z undoes them one by one.',
  },
  da: {
    title: 'Forbind AI-agent',
    intro:
      'Lad den AI-app, du allerede bruger — T3 Code, Claude Code, Antigravity, Cursor, Codex m.fl. — arbejde i Desk2D på denne computer. Den åbner et Desk2D-vindue, når den går i gang, så du kan følge med i hvert trin.',
    step1: '1. Kopiér denne besked, og sæt den ind i din AI-app',
    step1Hint: 'Din AI-app tilføjer selv Desk2D. Det skal kun gøres én gang.',
    copy: 'Kopiér besked',
    copied: 'Kopieret ✓',
    copyFailed: 'Kunne ikke kopiere — markér teksten, og tryk Ctrl+C.',
    modeLegend: 'Mens agenten arbejder',
    modeVisible: 'Vis Desk2D, så jeg kan følge med (anbefalet)',
    modeSilent: 'Lydløs — hold Desk2D-vinduet skjult',
    modeHint: 'Du kan også bare sige "arbejd lydløst" eller "vis Desk2D" til agenten undervejs.',
    step2: '2. Bed derefter om det, du skal have lavet',
    step2Hint: 'Eksempler — klik på et for at kopiere det, og ret mappen:',
    filesNote:
      'Dine originale filer bliver aldrig erstattet, medmindre du beder om det: resultaterne skrives til en ny mappe "desk2d-output" ved siden af dem.',
    manual: 'Sæt det op manuelt i stedet',
    manualClaude: 'Claude Code (terminal)',
    manualCodex: 'Codex (terminal)',
    manualCodexToml: 'Codex-appen (indsæt i config.toml i din .codex-mappe, og start en ny chat)',
    manualJson: 'Cursor, Antigravity, Claude Desktop m.fl. (MCP-indstillingsfil)',
    advanced: 'Begræns agenten til én mappe (valgfrit)',
    advancedHint: 'Med en mappe her kan agenten kun læse og skrive tegninger i den.',
    folderPlaceholder: 'C:\\Jobs',
    folderInvalid: 'Mappestien indeholder tegn, der ikke kan bruges her.',
    copySnippet: 'Kopiér',
    close: 'Luk',
    loading: 'Finder Desk2D på denne computer…',
    needDesktopTitle: 'Det kræver Desk2D som desktop-app',
    needDesktop:
      'En AI-app starter Desk2D på din egen computer, så forbindelsen virker med den installerede desktop-app — ikke med Desk2D i browseren. Installér den (gratis), åbn Forbind AI-agent dér, og følg de to trin.',
    getDesktop: 'Hent desktop-appen →',
    storeTitle: 'Microsoft Store-udgaven',
    store:
      'AI-apps starter Desk2D via filstien, og Store-udgaven får en ny sti ved hver opdatering. Installér Windows-installer-udgaven fra desk2d.com ved siden af, og forbind derfra.',
    unsupportedTitle: 'Denne Desk2D-udgave kan ikke startes af en AI-app',
    unsupported: 'Installér den aktuelle desktop-version fra desk2d.com, og åbn Forbind AI-agent igen.',
    workerTitle: 'Dette vindue er forbundet til en AI-agent',
    workerDisconnected: 'AI-appen har afbrudt forbindelsen',
    workerCalls: (n: number) => `${n} trin indtil nu`,
    workerHint: 'Alt, agenten laver, lander i tegningen som almindelige trin — Ctrl+Z fortryder dem ét ad gangen.',
  },
} as const;

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through to the selection fallback
  }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

export const AgentConnectDialog: React.FC<AgentConnectDialogProps> = ({ uiLang, agentStatus, onClose }) => {
  const lang: 'en' | 'da' = uiLang === 'da' ? 'da' : 'en';
  const t = TEXT[lang];
  const [info, setInfo] = useState<AgentHostInfo | null | 'web'>(null);
  const [silent, setSilent] = useState(false);
  const [workspace, setWorkspace] = useState('');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [copyError, setCopyError] = useState(false);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const invoke = getTauriInvoke();
    if (!invoke) {
      setInfo('web');
      return;
    }
    let cancelled = false;
    invoke('mcp_host_info')
      .then((raw) => {
        if (cancelled) return;
        const r = raw as Partial<AgentHostInfo> | null;
        setInfo({
          supported: r?.supported === true,
          worker: r?.worker === true,
          exePath: typeof r?.exePath === 'string' ? r.exePath : '',
          isStorePackage: r?.isStorePackage === true,
        });
      })
      .catch(() => {
        // An older desktop shell without the agent commands.
        if (!cancelled) setInfo({ supported: false, worker: false, exePath: '', isStorePackage: false });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Modal behaviour: focus moves in, Tab stays inside, Esc closes, focus returns to the opener.
  useEffect(() => {
    restoreFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    cardRef.current?.focus();
    return () => {
      restoreFocusRef.current?.focus?.();
    };
  }, []);
  const onKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key !== 'Tab') return;
      const card = cardRef.current;
      if (!card) return;
      const focusable = Array.from(
        card.querySelectorAll<HTMLElement>('button, [href], input, textarea, summary, [tabindex]:not([tabindex="-1"])'),
      ).filter((el) => !el.hasAttribute('disabled') && el.offsetParent !== null);
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (e.shiftKey && (active === first || active === card)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    },
    [onClose],
  );

  const copy = useCallback(async (key: string, text: string) => {
    const ok = await copyText(text);
    setCopyError(!ok);
    setCopiedKey(ok ? key : null);
  }, []);
  useEffect(() => {
    if (!copiedKey) return;
    const timer = window.setTimeout(() => setCopiedKey(null), 2500);
    return () => window.clearTimeout(timer);
  }, [copiedKey]);

  const desktop = info !== null && info !== 'web' ? info : null;
  const workspaceTrimmed = workspace.trim();
  const workspaceValid = workspaceTrimmed === '' || isSafeLaunchPath(workspaceTrimmed);
  const launch = useMemo(
    () => ({ exePath: desktop?.exePath ?? '', silent, workspace: workspaceValid ? workspaceTrimmed : '' }),
    [desktop?.exePath, silent, workspaceTrimmed, workspaceValid],
  );
  const ready = Boolean(desktop && desktop.supported && !desktop.isStorePackage && isSafeLaunchPath(desktop.exePath));
  const prompt = ready ? buildAgentConnectPrompt(launch, lang) : '';
  const openDownload = () => void openAllowedUpdateUrl(getManualDownloadSectionUrl(lang));

  return (
    <div className="modal-backdrop" onMouseDown={onClose} data-testid="agent-connect-backdrop">
      <div
        ref={cardRef}
        className="modal-card modal-agent-connect"
        role="dialog"
        aria-modal="true"
        aria-labelledby="agent-connect-title"
        tabIndex={-1}
        data-testid="agent-connect-dialog"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={onKeyDown}
      >
        <div className="modal-header">
          <h3 id="agent-connect-title">{t.title}</h3>
          <button type="button" onClick={onClose} aria-label={t.close} title={`${t.close} (Esc)`}>
            ✕
          </button>
        </div>

        <div className="modal-body agent-connect-body">
          {agentStatus && (
            <div className={`agent-connect-status agent-connect-status-${agentStatus.state}`} role="status" data-testid="agent-connect-status">
              <strong>{agentStatus.state === 'disconnected' ? t.workerDisconnected : t.workerTitle}</strong>
              <span>
                {agentStatus.lastAction} · {t.workerCalls(agentStatus.calls)}
              </span>
              <span className="agent-connect-hint">{t.workerHint}</span>
            </div>
          )}

          <p className="agent-connect-intro">{t.intro}</p>

          {info === null && <p className="agent-connect-hint">{t.loading}</p>}

          {info === 'web' && (
            <div className="agent-connect-notice" data-testid="agent-connect-web">
              <strong>{t.needDesktopTitle}</strong>
              <p>{t.needDesktop}</p>
              <button type="button" className="btn-primary" onClick={openDownload} data-testid="agent-connect-download">
                {t.getDesktop}
              </button>
            </div>
          )}

          {desktop && !ready && (
            <div className="agent-connect-notice" data-testid="agent-connect-unavailable">
              <strong>{desktop.isStorePackage ? t.storeTitle : t.unsupportedTitle}</strong>
              <p>{desktop.isStorePackage ? t.store : t.unsupported}</p>
              <button type="button" className="btn-primary" onClick={openDownload} data-testid="agent-connect-download">
                {t.getDesktop}
              </button>
            </div>
          )}

          {ready && (
            <>
              <section className="agent-connect-step">
                <h4>{t.step1}</h4>
                <p className="agent-connect-hint">{t.step1Hint}</p>
                <textarea
                  className="agent-connect-prompt"
                  readOnly
                  rows={8}
                  value={prompt}
                  aria-label={t.step1}
                  data-testid="agent-connect-prompt"
                  onFocus={(e) => e.currentTarget.select()}
                />
                <div className="agent-connect-actions">
                  <button
                    type="button"
                    className="btn-primary"
                    onClick={() => void copy('prompt', prompt)}
                    data-testid="agent-connect-copy"
                  >
                    {copiedKey === 'prompt' ? t.copied : t.copy}
                  </button>
                  <span className="agent-connect-live" role="status" aria-live="polite">
                    {copyError ? t.copyFailed : copiedKey ? t.copied : ''}
                  </span>
                </div>

                <fieldset className="agent-connect-mode">
                  <legend>{t.modeLegend}</legend>
                  <label>
                    <input type="radio" name="agent-connect-mode" checked={!silent} onChange={() => setSilent(false)} data-testid="agent-connect-visible" />
                    {t.modeVisible}
                  </label>
                  <label>
                    <input type="radio" name="agent-connect-mode" checked={silent} onChange={() => setSilent(true)} data-testid="agent-connect-silent" />
                    {t.modeSilent}
                  </label>
                  <p className="agent-connect-hint">{t.modeHint}</p>
                </fieldset>
              </section>

              <section className="agent-connect-step">
                <h4>{t.step2}</h4>
                <p className="agent-connect-hint">{t.step2Hint}</p>
                <ul className="agent-connect-examples">
                  {AGENT_EXAMPLE_PROMPTS.map((ex) => (
                    <li key={ex.id}>
                      <button
                        type="button"
                        className="agent-connect-example"
                        onClick={() => void copy(`ex-${ex.id}`, ex[lang])}
                        data-testid={`agent-connect-example-${ex.id}`}
                        title={t.copySnippet}
                      >
                        <span>{ex[lang]}</span>
                        <span className="agent-connect-example-copy">{copiedKey === `ex-${ex.id}` ? t.copied : t.copySnippet}</span>
                      </button>
                    </li>
                  ))}
                </ul>
                <p className="agent-connect-hint">{t.filesNote}</p>
              </section>

              <details className="agent-connect-details">
                <summary>{t.advanced}</summary>
                <p className="agent-connect-hint">{t.advancedHint}</p>
                <input
                  type="text"
                  value={workspace}
                  placeholder={t.folderPlaceholder}
                  spellCheck={false}
                  aria-label={t.advanced}
                  aria-invalid={!workspaceValid}
                  data-testid="agent-connect-workspace"
                  onChange={(e) => setWorkspace(e.target.value)}
                />
                {!workspaceValid && <p className="agent-connect-error" role="alert">{t.folderInvalid}</p>}
              </details>

              <details className="agent-connect-details" data-testid="agent-connect-manual">
                <summary>{t.manual}</summary>
                {(
                  [
                    ['claude', t.manualClaude, buildAgentCliCommand('claude', launch)],
                    ['codex', t.manualCodex, buildAgentCliCommand('codex', launch)],
                    ['codex-toml', t.manualCodexToml, buildAgentCodexToml(launch)],
                    ['json', t.manualJson, buildAgentMcpJson(launch)],
                  ] as const
                ).map(([key, label, snippet]) => (
                  <div className="agent-connect-snippet" key={key}>
                    <div className="agent-connect-snippet-head">
                      <span>{label}</span>
                      <button type="button" className="btn-secondary" onClick={() => void copy(`snip-${key}`, snippet)} data-testid={`agent-connect-copy-${key}`}>
                        {copiedKey === `snip-${key}` ? t.copied : t.copySnippet}
                      </button>
                    </div>
                    <pre data-testid={`agent-connect-snippet-${key}`}>{snippet}</pre>
                  </div>
                ))}
              </details>
            </>
          )}
        </div>

        <div className="modal-footer">
          <button type="button" className="btn-secondary" onClick={onClose} data-testid="agent-connect-close">
            {t.close}
          </button>
        </div>
      </div>
    </div>
  );
};
