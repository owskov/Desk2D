import { AiPaths } from './AiPaths';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppLanguage, getManualDownloadSectionUrl, getTauriInvoke, openAllowedUpdateUrl, trUi } from '@core/index';
import {
  AGENT_APPROVAL_CLIENTS,
  AGENT_CONNECTION_CHECK,
  agentExamples,
  AgentClientStatus,
  agentClientState,
  buildAgentLaunchArgs,
  buildAgentSetupTexts,
  isSafeLaunchPath,
  isValidAgentFolder,
  describeAgentClientChoices,
  launchChoicesFromClients,
  localizeAgentConnectError,
  parseAgentClientStatuses,
} from '../libs/agent/agentConnect';

/** Status of a window that an AI app started (null in a normal Desk2D window). */
export interface AgentWindowStatus {
  layoutWarning?: 'missing' | 'issues';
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
    step1: '1. Connect your AI app',
    step1Hint: 'Desk2D adds itself to the AI app. You only do this once.',
    clientConnect: 'Connect',
    clientUpdate: 'Update',
    clientUseThis: 'Use this Desk2D',
    clientRemove: 'Remove',
    clientBusy: 'Working…',
    clientState: {
      missing: 'Not connected',
      connected: 'Configured',
      unverified: 'Saved, but the AI app could not confirm it',
      'needs-update': 'Configured with different settings',
      other: 'Configured for another Desk2D installation',
    },
    clientDone: (name: string) => `Done. Start a new chat in ${name} and ask for what you need. If Desk2D is not there, restart ${name} once.`,
    clientDoneBy: {
      'claude-desktop': 'Done. Quit Claude Desktop completely (also its icon by the clock) and start it again. Desk2D is then in its list of tools.',
      cursor: 'Done. Restart Cursor. If Desk2D is not in its list of MCP servers afterwards, switch it on there.',
    } as Record<string, string>,
    clientUnverified: (name: string) =>
      `Desk2D is now in the settings of ${name}, but its own command line does not list Desk2D. Restart ${name}. If Desk2D is still missing, use the message below instead.`,
    clientRemoved: (name: string) => `Desk2D is removed from ${name}.`,
    clientNow: (choices: string) => `Now: ${choices}. Update changes it to what is chosen above.`,
    clientNowOther: (choices: string) => `Now: ${choices}. "Use this Desk2D" changes it to this installation and to what is chosen above.`,
    clientStateOff: 'Switched off in the AI app',
    clientOff: (name: string, button: string) => `Desk2D is switched off in the settings of ${name}, so ${name} does not start it. ${button} switches it on again.`,
    setupBlocked: 'Correct or clear the folder limit above first. Until then no setup text is shown here, because it would leave the limit out.',
    clientLoading: 'Checking AI app settings…',
    clientError: 'Could not read the AI app settings. Close this dialog and try again. Check your folder and read-only choices before copying any setup text.',
    clientNone: 'No AI app that Desk2D can connect by itself was found on this computer. Use the message below.',
    check: 'Copy connection test',
    checkHint: 'Paste the test into a new chat in your AI app. It starts Desk2D and asks whether its window is visible or hidden. It does not need a drawing.',
    otherTitle: 'Another AI app? Copy this message and paste it into it',
    otherHint: 'For T3 Code, VS Code, Windsurf and others: the AI app adds Desk2D by itself.',
    copy: 'Copy message',
    copied: 'Copied ✓',
    copyFailed: 'Could not copy — select the text and press Ctrl+C.',
    modeLegend: 'While the agent works',
    modeVisible: 'Show Desk2D so I can watch (recommended)',
    modeSilent: 'In the background — keep the Desk2D window hidden',
    modeHint: 'You can also just tell the agent "work in the background" or "show Desk2D" at any time.',
    autoApprove: 'Let the AI app use Desk2D without asking me before every step',
    autoApproveHint:
      'Applies to Claude Code, Codex and Antigravity, which otherwise ask before each Desk2D step. Other AI apps ask in their own window, where you can choose "Always allow". Either way Desk2D only replaces an existing file when the agent explicitly asks it to, which it is told to do only when you asked.',
    step2: '2. Then ask for what you need',
    step2Hint: 'Examples — click one to copy it, then change the folder. Name Desk2D in your request, so the AI app works in Desk2D and does not write its own script:',
    filesNote:
      'When the work is done in Desk2D, results are written to a new "desk2d-output" folder next to your files. An original is only replaced when the agent explicitly asks Desk2D to, which it is told to do only when you asked.',
    manual: 'Set it up by hand instead',
    manualClaude: 'Claude Code (terminal)',
    manualCodex: 'Codex (terminal)',
    manualAntigravity: 'Antigravity (terminal)',
    manualCodexToml: 'Codex app (add to config.toml in your .codex folder, then start a new chat)',
    manualJson: 'Cursor, Antigravity, Claude Desktop and others (MCP settings file)',
    advanced: 'Limit what the agent may do with files (optional)',
    advancedHint: 'Limits file access through Desk2D only. Your AI app may have other tools that can access files.',
    folderLabel: 'Folder the agent is limited to',
    readOnly: 'Read only: the agent may open and look at files, but not save or export any',
    folderPlaceholder: 'C:\\Jobs',
    folderInvalid: 'Enter a full folder path without quotes, backticks or dollar signs, or clear the field.',
    filesReadOnly: 'Read only is selected. Desk2D file exports and folder jobs require write access.',
    copySnippet: 'Copy',
    close: 'Close',
    loading: 'Looking for Desk2D on this computer…',
    needDesktopTitle: 'This needs the Desk2D desktop app',
    needDesktop:
      'An AI app starts Desk2D on your own computer, so the connection works with the installed desktop app — not with Desk2D in the browser. Install it (free), open Connect AI Agent there, and follow the two steps.',
    getDesktop: 'Get the desktop app →',
    storeTitle: 'Microsoft Store edition',
    store:
      'Use AI Chat on the top bar with your installed client. For a permanent connection from another app, use the desktop installer from desk2d.com. Store updates change the executable path.',
    unsupportedTitle: 'This Desk2D build cannot be started by an AI app',
    unsupported: 'Install the current desktop version from desk2d.com and open Connect AI Agent again.',
    workerTitle: 'This window is connected to an AI agent',
    workerDisconnected: 'The AI app has disconnected',
    workerCalls: (n: number) => `${n} step${n === 1 ? '' : 's'} so far`,
    workerHint: 'Ctrl+Z undoes edits in the drawing. Exports and files saved by folder jobs stay on disk.',
  },
  da: {
    title: 'Forbind AI-agent',
    intro:
      'Lad den AI-app, du allerede bruger — T3 Code, Claude Code, Antigravity, Cursor, Codex m.fl. — arbejde i Desk2D på denne computer. Den åbner et Desk2D-vindue, når den går i gang, så du kan følge med i hvert trin.',
    step1: '1. Forbind din AI-app',
    step1Hint: 'Desk2D tilføjer sig selv til AI-appen. Det skal kun gøres én gang.',
    clientConnect: 'Forbind',
    clientUpdate: 'Opdatér',
    clientUseThis: 'Brug denne Desk2D',
    clientRemove: 'Fjern',
    clientBusy: 'Arbejder…',
    clientState: {
      missing: 'Ikke forbundet',
      connected: 'Opsat',
      unverified: 'Gemt, men AI-appen kunne ikke bekræfte opsætningen',
      'needs-update': 'Opsat med andre indstillinger',
      other: 'Opsat til en anden Desk2D-installation',
    },
    clientDone: (name: string) => `Færdig. Start en ny chat i ${name}, og bed om det, du skal have lavet. Er Desk2D der ikke, så genstart ${name} én gang.`,
    clientDoneBy: {
      'claude-desktop': 'Færdig. Luk Claude Desktop helt (også ikonet ved uret), og start den igen. Så står Desk2D på dens liste over værktøjer.',
      cursor: 'Færdig. Genstart Cursor. Står Desk2D ikke på dens liste over MCP-servere bagefter, så slå den til dér.',
    } as Record<string, string>,
    clientUnverified: (name: string) =>
      `Desk2D står nu i indstillingerne for ${name}, men appens egen kommandolinje viser ikke Desk2D. Genstart ${name}. Mangler Desk2D stadig, så brug beskeden herunder i stedet.`,
    clientRemoved: (name: string) => `Desk2D er fjernet fra ${name}.`,
    clientNow: (choices: string) => `Nu: ${choices}. Opdatér ændrer det til det, der er valgt ovenfor.`,
    clientNowOther: (choices: string) => `Nu: ${choices}. "Brug denne Desk2D" skifter til denne installation og til det, der er valgt ovenfor.`,
    clientStateOff: 'Slået fra i AI-appen',
    clientOff: (name: string, button: string) => `Desk2D er slået fra i indstillingerne for ${name}, så ${name} starter den ikke. ${button} slår den til igen.`,
    setupBlocked: 'Ret eller ryd mappebegrænsningen ovenfor først. Indtil da vises ingen opsætningstekst her, fordi den ville udelade begrænsningen.',
    clientLoading: 'Tjekker AI-apps og deres indstillinger…',
    clientError: 'Kunne ikke læse indstillingerne i dine AI-apps. Luk dialogen, og prøv igen. Tjek mappe og kun læsning, før du kopierer opsætningen.',
    clientNone: 'Der blev ikke fundet en AI-app på denne computer, som Desk2D selv kan forbinde til. Brug beskeden herunder.',
    check: 'Kopiér forbindelsestest',
    checkHint: 'Indsæt testen i en ny chat i din AI-app. Den starter Desk2D og spørger, om vinduet er synligt eller skjult. Du behøver ingen tegning.',
    otherTitle: 'En anden AI-app? Kopiér denne besked, og sæt den ind i den',
    otherHint: 'Til T3 Code, VS Code, Windsurf m.fl.: AI-appen tilføjer selv Desk2D.',
    copy: 'Kopiér besked',
    copied: 'Kopieret ✓',
    copyFailed: 'Kunne ikke kopiere — markér teksten, og tryk Ctrl+C.',
    modeLegend: 'Mens agenten arbejder',
    modeVisible: 'Vis Desk2D, så jeg kan følge med (anbefalet)',
    modeSilent: 'I baggrunden — hold Desk2D-vinduet skjult',
    modeHint: 'Du kan også bare sige "arbejd i baggrunden" eller "vis Desk2D" til agenten undervejs.',
    autoApprove: 'Lad AI-appen bruge Desk2D uden at spørge mig før hvert trin',
    autoApproveHint:
      'Gælder Claude Code, Codex og Antigravity, som ellers spørger før hvert Desk2D-trin. Andre AI-apps spørger i deres eget vindue, hvor du kan vælge "Tillad altid". Uanset hvad erstatter Desk2D kun en eksisterende fil, når agenten udtrykkeligt beder om det, og det er den instrueret i kun at gøre, når du har bedt om det.',
    step2: '2. Bed derefter om det, du skal have lavet',
    step2Hint: 'Eksempler — klik på et for at kopiere det, og ret mappen. Nævn Desk2D i din besked, så AI-appen arbejder i Desk2D og ikke skriver sit eget script:',
    filesNote:
      'Når arbejdet laves i Desk2D, skrives resultaterne til en ny mappe "desk2d-output" ved siden af dine filer. En original erstattes kun, når agenten udtrykkeligt beder Desk2D om det, og det er den instrueret i kun at gøre, når du har bedt om det.',
    manual: 'Sæt det op manuelt i stedet',
    manualClaude: 'Claude Code (terminal)',
    manualCodex: 'Codex (terminal)',
    manualAntigravity: 'Antigravity (terminal)',
    manualCodexToml: 'Codex-appen (indsæt i config.toml i din .codex-mappe, og start en ny chat)',
    manualJson: 'Cursor, Antigravity, Claude Desktop m.fl. (MCP-indstillingsfil)',
    advanced: 'Begræns, hvad agenten må med filer (valgfrit)',
    advancedHint: 'Begrænsningen gælder kun filadgang via Desk2D. Din AI-app kan have andre værktøjer med adgang til filer.',
    folderLabel: 'Mappe, agenten er begrænset til',
    readOnly: 'Kun læsning: agenten må åbne og se på filer, men ikke gemme eller eksportere nogen',
    folderPlaceholder: 'C:\\Jobs',
    folderInvalid: 'Angiv den fulde sti til mappen uden tegnene ", ` eller $, eller ryd feltet.',
    filesReadOnly: 'Du har valgt kun læsning. Eksport og mappejob i Desk2D kræver skriveadgang.',
    copySnippet: 'Kopiér',
    close: 'Luk',
    loading: 'Finder Desk2D på denne computer…',
    needDesktopTitle: 'Det kræver Desk2D som desktop-app',
    needDesktop:
      'En AI-app starter Desk2D på din egen computer, så forbindelsen virker med den installerede desktop-app — ikke med Desk2D i browseren. Installér den (gratis), åbn Forbind AI-agent dér, og følg de to trin.',
    getDesktop: 'Hent desktop-appen →',
    storeTitle: 'Microsoft Store-udgaven',
    store:
      'Brug AI-chat i topbjælken med din installerede klient. En permanent forbindelse fra en anden app kræver installationsprogrammet fra desk2d.com, fordi Store ændrer filstien ved opdateringer.',
    unsupportedTitle: 'Denne Desk2D-udgave kan ikke startes af en AI-app',
    unsupported: 'Installér den aktuelle desktop-version fra desk2d.com, og åbn Forbind AI-agent igen.',
    workerTitle: 'Dette vindue er forbundet til en AI-agent',
    workerDisconnected: 'AI-appen har afbrudt forbindelsen',
    workerCalls: (n: number) => `${n} trin indtil nu`,
    workerHint: 'Ctrl+Z fortryder ændringer i tegningen. Eksporter og filer fra mappejob bliver liggende på disken.',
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
    const previous = document.activeElement;
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    try {
      area.select();
      return document.execCommand('copy');
    } finally {
      area.remove();
      // Selecting the fallback moves focus outside the modal. Keep Escape and Tab working.
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    }
  } catch {
    return false;
  }
}

export const AgentConnectDialog: React.FC<AgentConnectDialogProps> = ({ uiLang, agentStatus, onClose }) => {
  const lang: AppLanguage = uiLang;
  const t = useMemo(() => {
    if (lang === 'en') return TEXT.en;
    const daRec = TEXT.da as unknown as Record<string, unknown>;
    const translateVal = (enVal: string, daVal: unknown): string => {
      const tr = trUi(enVal, lang, 'agentConnect');
      return tr !== enVal ? tr : (lang === 'da' && typeof daVal === 'string' ? daVal : enVal);
    };
    // Keep dynamic labels callable when translating the static strings below.
    const out: Record<string, unknown> = { ...(lang === 'da' ? TEXT.da : TEXT.en) };
    for (const [k, v] of Object.entries(TEXT.en)) {
      if (typeof v === 'string') {
        out[k] = translateVal(v, daRec[k]);
      } else if (v && typeof v === 'object') {
        const subOut: Record<string, string> = {};
        const daSub = (daRec[k] ?? {}) as Record<string, string>;
        for (const [sk, sv] of Object.entries(v as Record<string, string>)) {
          subOut[sk] = translateVal(sv, daSub[sk]);
        }
        out[k] = subOut;
      }
    }
    return out as unknown as typeof TEXT.en;
  }, [lang]);
  const connectionCheckText =
    lang === 'en'
      ? AGENT_CONNECTION_CHECK.en
      : (() => {
          const tr = trUi(AGENT_CONNECTION_CHECK.en, lang, 'agentConnect');
          return tr !== AGENT_CONNECTION_CHECK.en ? tr : (lang === 'da' ? AGENT_CONNECTION_CHECK.da : AGENT_CONNECTION_CHECK.en);
        })();
  const [info, setInfo] = useState<AgentHostInfo | null | 'web'>(null);
  const [silent, setSilent] = useState(false);
  const [autoApprove, setAutoApprove] = useState(true);
  const [workspace, setWorkspace] = useState('');
  const [readOnly, setReadOnly] = useState(false);
  const [folderOpen, setFolderOpen] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [copyError, setCopyError] = useState<string | null>(null);
  const [clients, setClients] = useState<AgentClientStatus[] | null>(null);
  const [statusFailed, setStatusFailed] = useState(false);
  const [busyClient, setBusyClient] = useState<string | null>(null);
  const [clientNote, setClientNote] = useState<{ id: string; ok: boolean; text: string } | null>(null);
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
    setCopyError(ok ? null : key);
    setCopiedKey(ok ? key : null);
  }, []);
  useEffect(() => {
    if (!copiedKey) return;
    const timer = window.setTimeout(() => setCopiedKey(null), 2500);
    return () => window.clearTimeout(timer);
  }, [copiedKey]);

  const desktop = info !== null && info !== 'web' ? info : null;
  const workspaceTrimmed = workspace.trim();
  const workspaceValid = isValidAgentFolder(workspaceTrimmed, desktop?.exePath ?? '');
  const launch = useMemo(
    () => ({ exePath: desktop?.exePath ?? '', silent, workspace: workspaceValid ? workspaceTrimmed : '', readOnly, autoApprove }),
    [desktop?.exePath, silent, workspaceTrimmed, workspaceValid, readOnly, autoApprove],
  );
  const ready = Boolean(desktop && desktop.supported && !desktop.isStorePackage && isSafeLaunchPath(desktop.exePath));
  // Null while the folder limit typed above cannot be used: no setup text then, so none can be copied without the limit.
  const setup = useMemo(
    () => (ready ? buildAgentSetupTexts({ ...launch, workspace: workspaceTrimmed }, lang) : null),
    [ready, launch, workspaceTrimmed, lang],
  );
  const expectedArgs = useMemo(() => buildAgentLaunchArgs(launch), [launch]);

  // The AI apps Desk2D can add itself to (Codex, Claude Code) and whether it is already there.
  useEffect(() => {
    if (!ready) return;
    const invoke = getTauriInvoke();
    if (!invoke) return;
    let cancelled = false;
    invoke('mcp_connect_status')
      .then((raw) => {
        if (cancelled) return;
        if (!Array.isArray(raw)) throw new Error('Invalid client status');
        const list = parseAgentClientStatuses(raw);
        if (list.length !== raw.length) throw new Error('Incomplete client status');
        setClients(list);
        // Open showing the choices an existing connection was made with, not the defaults.
        const inUse = launchChoicesFromClients(list);
        if (inUse) {
          setSilent(inUse.silent);
          setWorkspace(inUse.workspace);
          setReadOnly(inUse.readOnly);
          setFolderOpen(inUse.workspace !== '' || inUse.readOnly);
          if (inUse.autoApprove !== undefined) setAutoApprove(inUse.autoApprove);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setStatusFailed(true);
          setClients([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [ready]);

  const changeClient = useCallback(
    async (client: AgentClientStatus, action: 'connect' | 'remove') => {
      const invoke = getTauriInvoke();
      if (!invoke || busyClient) return;
      setBusyClient(client.id);
      setClientNote(null);
      try {
        const raw =
          action === 'connect'
            ? await invoke('mcp_connect_client', {
                client: client.id,
                silent: launch.silent === true,
                workspace: launch.workspace || null,
                autoApprove,
                readOnly: launch.readOnly === true,
              })
            : await invoke('mcp_disconnect_client', { client: client.id });
        const [next] = parseAgentClientStatuses([raw]);
        if (!next || next.id !== client.id || (action === 'remove' ? next.command || next.connected : !next.connected || next.disabled)) {
          throw new Error(t.clientError);
        }
        setClients((list) => (list ?? []).map((c) => (c.id === next.id ? next : c)));
        if (action === 'remove') {
          setClientNote({ id: client.id, ok: true, text: t.clientRemoved(client.name) });
        } else if (next.verified === false) {
          // Written, but the AI app's own command line does not see it: say so instead of "Done".
          setClientNote({ id: client.id, ok: false, text: t.clientUnverified(client.name) });
        } else {
          setClientNote({ id: client.id, ok: true, text: t.clientDoneBy[client.id] ?? t.clientDone(client.name) });
        }
      } catch (err) {
        const raw = typeof err === 'string' ? err : err instanceof Error ? err.message : String(err);
        setClientNote({ id: client.id, ok: false, text: localizeAgentConnectError(raw, lang, client.name) });
        // A step may have gone through before the failure: show what is really registered now.
        try {
          setClients(parseAgentClientStatuses(await invoke('mcp_connect_status')));
        } catch {
          // keep the rows as they were
        }
      } finally {
        setBusyClient(null);
      }
    },
    [busyClient, launch.silent, launch.workspace, launch.readOnly, autoApprove, t, lang],
  );
  const installedClients = (clients ?? []).filter((c) => c.installed);
  // The "do not ask" choice only means something for AI apps where Desk2D can set it.
  const approvalApplies = installedClients.some((c) => AGENT_APPROVAL_CLIENTS.includes(c.id));
  // The clicked button is disabled or replaced while Desk2D works; keep focus in the dialog so Esc and Tab still work.
  useEffect(() => {
    if (busyClient !== null) return;
    const card = cardRef.current;
    if (card && !card.contains(document.activeElement)) card.focus();
  }, [busyClient, clients]);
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

          <AiPaths lang={lang} />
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
                {desktop.isStorePackage ? (lang === 'da' ? 'Hent installationsprogrammet →' : 'Get the standalone installer →') : t.getDesktop}
              </button>
            </div>
          )}

          {ready && clients === null && <p role="status">{t.clientLoading}</p>}
          {ready && clients !== null && (
            <>
              <section className="agent-connect-step">
                <h4>{t.step1}</h4>
                <p className="agent-connect-hint">{t.step1Hint}</p>

                {statusFailed && <p className="agent-connect-error" role="alert">{t.clientError}</p>}
                <fieldset className="agent-connect-mode" disabled={busyClient !== null}>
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

                {approvalApplies && (
                  <label className="agent-connect-check">
                    <input type="checkbox" disabled={busyClient !== null} checked={autoApprove} onChange={(e) => setAutoApprove(e.target.checked)} data-testid="agent-connect-auto-approve" />
                    <span>
                      {t.autoApprove}
                      <span className="agent-connect-hint">{t.autoApproveHint}</span>
                    </span>
                  </label>
                )}

                <details className="agent-connect-details" open={folderOpen} onToggle={(e) => setFolderOpen(e.currentTarget.open)}>
                  <summary>{t.advanced}</summary>
                  <p className="agent-connect-hint">{t.advancedHint}</p>
                  <input
                    type="text"
                    value={workspace}
                    disabled={busyClient !== null}
                    placeholder={t.folderPlaceholder}
                    spellCheck={false}
                    aria-label={t.folderLabel}
                    aria-invalid={!workspaceValid}
                    data-testid="agent-connect-workspace"
                    onChange={(e) => setWorkspace(e.target.value)}
                  />
                  {!workspaceValid && <p className="agent-connect-error" role="alert">{t.folderInvalid}</p>}
                  <label className="agent-connect-check">
                    <input type="checkbox" disabled={busyClient !== null} checked={readOnly} data-testid="agent-connect-readonly" onChange={(e) => setReadOnly(e.target.checked)} />
                    <span>{t.readOnly}</span>
                  </label>
                </details>

                {!statusFailed && installedClients.length === 0 && (
                  <p className="agent-connect-hint" data-testid="agent-connect-clients-none">
                    {t.clientNone}
                  </p>
                )}
                {installedClients.length > 0 && (
                  <ul className="agent-connect-clients" data-testid="agent-connect-clients">
                    {installedClients.map((client) => {
                      const state = agentClientState(client, expectedArgs, autoApprove);
                      if (state === 'not-installed') return null;
                      // Switched off in the AI app's own settings: say so, and say which button switches it on.
                      const off = client.disabled === true && (state === 'needs-update' || state === 'other');
                      const differs = state === 'other' || agentClientState({ ...client, disabled: false }, expectedArgs, autoApprove) === 'needs-update';
                      const busy = busyClient === client.id;
                      const note = clientNote && clientNote.id === client.id ? clientNote : null;
                      return (
                        <li key={client.id} className={`agent-connect-client agent-connect-client-${state}`} data-testid={`agent-connect-client-${client.id}`}>
                          <div className="agent-connect-client-row">
                            <span className="agent-connect-client-name">{client.name}</span>
                            <span className="agent-connect-client-state" data-testid={`agent-connect-client-${client.id}-state`}>
                              {busy ? t.clientBusy : off && state === 'needs-update' ? t.clientStateOff : t.clientState[state]}
                            </span>
                            <span className="agent-connect-client-buttons">
                              {state !== 'connected' && (
                                <button
                                  type="button"
                                  className="btn-primary"
                                  disabled={busyClient !== null || !workspaceValid}
                                  onClick={() => void changeClient(client, 'connect')}
                                  data-testid={`agent-connect-client-${client.id}-connect`}
                                >
                                  {state === 'missing' ? t.clientConnect : state === 'other' ? t.clientUseThis : t.clientUpdate}
                                </button>
                              )}
                              {state !== 'missing' && (
                                <button
                                  type="button"
                                  className="btn-secondary"
                                  disabled={busyClient !== null}
                                  onClick={() => void changeClient(client, 'remove')}
                                  data-testid={`agent-connect-client-${client.id}-remove`}
                                >
                                  {t.clientRemove}
                                </button>
                              )}
                            </span>
                          </div>
                          {(state === 'needs-update' || state === 'other') && !busy && (
                            <p className="agent-connect-hint" data-testid={`agent-connect-client-${client.id}-now`}>
                              {off && `${t.clientOff(client.name, state === 'other' ? `"${t.clientUseThis}"` : t.clientUpdate)} `}
                              {differs && (state === 'other' ? t.clientNowOther : t.clientNow)(describeAgentClientChoices(client, lang))}
                            </p>
                          )}
                          {note && (
                            <p
                              className={note.ok ? 'agent-connect-client-note' : 'agent-connect-error'}
                              role={note.ok ? 'status' : 'alert'}
                              data-testid={`agent-connect-client-${client.id}-note`}
                            >
                              {note.text}
                            </p>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}

                <p className="agent-connect-hint">{t.checkHint}</p>
                <div className="agent-connect-actions">
                  <button type="button" className="btn-secondary" data-testid="agent-connect-check"
                    onClick={() => void copy('check', connectionCheckText)}>
                    {copiedKey === 'check' ? t.copied : t.check}
                  </button>
                </div>
                {copyError === 'check' && (
                  <>
                    <p role="alert" className="agent-connect-error">{t.copyFailed}</p>
                    <textarea readOnly aria-label={t.check} className="agent-connect-prompt" value={connectionCheckText} onFocus={(e) => e.currentTarget.select()} />
                  </>
                )}
                <h5 className="agent-connect-subtitle">{t.otherTitle}</h5>
                <p className="agent-connect-hint">{t.otherHint}</p>
                {setup ? (
                  <textarea
                    className="agent-connect-prompt"
                    readOnly
                    rows={6}
                    value={setup.prompt}
                    aria-label={t.otherTitle}
                    data-testid="agent-connect-prompt"
                    onFocus={(e) => e.currentTarget.select()}
                  />
                ) : (
                  <p className="agent-connect-error" data-testid="agent-connect-setup-blocked">
                    {t.setupBlocked}
                  </p>
                )}
                <div className="agent-connect-actions">
                  <button
                    type="button"
                    className={installedClients.length > 0 ? 'btn-secondary' : 'btn-primary'}
                    disabled={!setup}
                    onClick={() => setup && void copy('prompt', setup.prompt)}
                    data-testid="agent-connect-copy"
                  >
                    {copiedKey === 'prompt' ? t.copied : t.copy}
                  </button>
                  <span className="agent-connect-live" role="status" aria-live="polite">
                    {copyError && copyError !== 'check' ? t.copyFailed : copiedKey === 'prompt' ? t.copied : ''}
                  </span>
                </div>
              </section>

              <section className="agent-connect-step">
                <h4>{t.step2}</h4>
                <p className="agent-connect-hint">{t.step2Hint}</p>
                <ul className="agent-connect-examples">
                  {agentExamples(readOnly, workspaceValid ? workspaceTrimmed : '', lang).map((ex) => (
                    <li key={ex.id}>
                      <button
                        type="button"
                        className="agent-connect-example"
                        onClick={() => void copy(`ex-${ex.id}`, ex.text)}
                        data-testid={`agent-connect-example-${ex.id}`}
                        title={t.copySnippet}
                      >
                        <span>{ex.text}</span>
                        <span className="agent-connect-example-copy">{copiedKey === `ex-${ex.id}` ? t.copied : t.copySnippet}</span>
                      </button>
                    </li>
                  ))}
                </ul>
                <p className="agent-connect-hint">{readOnly ? t.filesReadOnly : t.filesNote}</p>
              </section>

              <details className="agent-connect-details" data-testid="agent-connect-manual">
                <summary>{t.manual}</summary>
                {!setup && (
                  <p className="agent-connect-error" data-testid="agent-connect-manual-blocked">
                    {t.setupBlocked}
                  </p>
                )}
                {setup &&
                  (
                    [
                      ['claude', t.manualClaude],
                      ['codex', t.manualCodex],
                      ['antigravity', t.manualAntigravity],
                      ['codex-toml', t.manualCodexToml],
                      ['json', t.manualJson],
                    ] as const
                  ).map(([key, label]) => (
                    <div className="agent-connect-snippet" key={key}>
                      <div className="agent-connect-snippet-head">
                        <span>{label}</span>
                        <button
                          type="button"
                          className="btn-secondary"
                          onClick={() => void copy(`snip-${key}`, setup.snippets[key])}
                          data-testid={`agent-connect-copy-${key}`}
                        >
                          {copiedKey === `snip-${key}` ? t.copied : t.copySnippet}
                        </button>
                      </div>
                      <pre data-testid={`agent-connect-snippet-${key}`}>{setup.snippets[key]}</pre>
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
