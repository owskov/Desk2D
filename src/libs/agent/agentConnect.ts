import { type AppLanguage, trFmt, trUi } from '../core/i18n';
import { trBi } from '@core/i18n';

/**
 * Texts and snippets for "Connect AI Agent": how a local AI app (T3 Code, Claude Code, Antigravity,
 * Cursor, Codex, …) starts Desk2D as an MCP server. Pure helpers — no engine imports.
 */

export interface AgentLaunchOptions {
  /** Full path of the Desk2D executable. */
  exePath: string;
  /** Start with the Desk2D window hidden. */
  silent?: boolean;
  /** Optional folder the agent is limited to. */
  workspace?: string;
  /** The agent may open and look at files, but not write any (`--read-only`). */
  readOnly?: boolean;
  /** Let the AI app call Desk2D tools without a confirmation before every call (where the app has such a setting). */
  autoApprove?: boolean;
}

export const AGENT_SERVER_NAME = 'desk2d';

/**
 * Step-by-step setup for every AI app, kept in the public repository so it can be corrected when an
 * AI app changes how it adds MCP servers — without a new Desk2D release. The connect message points
 * agents at it; it is plain text they can read, nothing they have to run.
 */
export const AGENT_SETUP_GUIDE_URL = 'https://raw.githubusercontent.com/owskov/Desk2D/main/docs/AI_AGENT_SETUP.md';

/** AI apps where "Connect" can also switch off the question before every Desk2D step. */
export const AGENT_APPROVAL_CLIENTS: readonly string[] = ['claude', 'codex', 'antigravity'];

/** Characters that would break a JSON string, a quoted command line or a one-line prompt. */
export function isSafeLaunchPath(path: string): boolean {
  return path.trim().length > 0 && !/["\r\n\t\0`$]/.test(path);
}

/** Match the desktop shell's absolute path requirement before offering any setup text. */
export function isValidAgentFolder(folder: string, exePath: string): boolean {
  const path = folder.trim();
  if (!path) return true;
  if (!isSafeLaunchPath(path)) return false;
  if (exePath.startsWith('/') && !exePath.startsWith('//')) return path.startsWith('/');
  return /^[a-z]:[\\/]/i.test(path) || /^[\\/]{2}[^\\/]+[\\/][^\\/]+/.test(path);
}

/**
 * The folder limit as it is stored: without the separators at its end (a root such as `C:\` or `/`
 * keeps its one). The desktop shell stores it the same way, so `C:\Jobs\` and `C:\Jobs` are one value
 * and a connection does not look changed because of how the folder was typed or passed on by a shell.
 */
export function normalizeLaunchFolder(path: string): string {
  return withoutTrailingSeparators(path.trim());
}

/** Only the separators at the end are cut; everything else stays as it was written. */
function withoutTrailingSeparators(folder: string): string {
  const cut = folder.replace(/[\\/]+$/, '');
  if (cut.length === folder.length) return folder;
  return cut === '' || /^[A-Za-z]:$/.test(cut) ? folder.slice(0, cut.length + 1) : cut;
}

export function buildAgentLaunchArgs(options: Pick<AgentLaunchOptions, 'silent' | 'workspace' | 'readOnly'>): string[] {
  const args = ['--mcp'];
  if (options.silent) args.push('--silent');
  if (options.readOnly) args.push('--read-only');
  const workspace = normalizeLaunchFolder(options.workspace ?? '');
  if (workspace && isSafeLaunchPath(workspace)) args.push('--workspace', workspace);
  return args;
}

/**
 * One argument as it is typed on a command line. Anything but plain letters, digits and path
 * punctuation goes in double quotes: a folder such as `C:\Jobs\R&D`, `A;B` or `(old)` would otherwise be
 * cut up by PowerShell, cmd or a Unix shell. The characters that are special inside double quotes
 * (`"`, `$`, the backtick) never get here: `isSafeLaunchPath` refuses them. Backslashes at the end are
 * doubled, because a program started on Windows reads `\"` as a quote character, not as the end of the argument.
 * What no quoting can switch off: cmd replaces `%NAME%` inside quotes when such a variable exists; PowerShell
 * drops the quotes again when it hands a folder without blanks to a `.cmd` script, so `&` then splits the line
 * there; an interactive bash or zsh reads `!` as its history sign. docs/AI_AGENT_CONNECT.md says what to do then
 * (the Connect button and the settings-file lines are not affected).
 */
export function quoteLaunchArg(arg: string): string {
  if (/^[\p{L}\p{N}_.:\\/+-]+$/u.test(arg)) return arg;
  return `"${arg.replace(/\\+$/, (tail) => tail + tail)}"`;
}

/** `"C:\Program Files\Desk2D\desk2d.exe" --mcp` */
export function buildAgentCommandLine(options: AgentLaunchOptions): string {
  return [`"${options.exePath}"`, ...buildAgentLaunchArgs(options).map(quoteLaunchArg)].join(' ');
}

/** `mcpServers` JSON used by Cursor, Antigravity, Claude Desktop, Windsurf and most other MCP apps. */
export function buildAgentMcpJson(options: AgentLaunchOptions): string {
  return JSON.stringify(
    { mcpServers: { [AGENT_SERVER_NAME]: { command: options.exePath, args: buildAgentLaunchArgs(options) } } },
    null,
    2,
  );
}

/**
 * `[mcp_servers.desk2d]` block for Codex's `config.toml`. The Codex app runs its agent's shell in a
 * sandbox that may not edit this file, so the user sometimes has to paste it in by hand.
 */
export function buildAgentCodexToml(options: AgentLaunchOptions): string {
  return [
    `[mcp_servers.${AGENT_SERVER_NAME}]`,
    `command = ${JSON.stringify(options.exePath)}`,
    `args = ${JSON.stringify(buildAgentLaunchArgs(options))}`,
    // Without this Codex asks before every single Desk2D tool call.
    ...(options.autoApprove ? ['default_tools_approval_mode = "approve"'] : []),
    // Codex otherwise gives up on a tool call after 60 seconds; a large drawing can take longer.
    `tool_timeout_sec = ${AGENT_CODEX_TOOL_TIMEOUT_SECS}`,
  ].join('\n');
}

/** The time Codex is told to wait for one Desk2D tool call (the same value the Connect button writes). */
export const AGENT_CODEX_TOOL_TIMEOUT_SECS = 600;

/**
 * The choices the existing connections were made with, so the dialog opens showing what is in use
 * instead of its defaults (which would offer "Update" and quietly change the user's earlier choice).
 *
 * Every AI app that has a Desk2D entry counts, also one that points at another Desk2D installation
 * (a moved or newly installed Desk2D): "Use this Desk2D" must not drop the limits that entry has.
 * A limit never goes away quietly, so with several apps the strictest choice decides: read-only when
 * any of them is, the first folder limit found, and asking first when any of them asks.
 */
export function launchChoicesFromClients(
  clients: readonly AgentClientStatus[],
): { silent: boolean; workspace: string; readOnly: boolean; autoApprove: boolean | undefined } | null {
  // Connections to this Desk2D first: their window mode and folder are the ones in daily use.
  const entries = [...clients.filter((c) => c.connected), ...clients.filter((c) => !c.connected && c.installed && Boolean(c.command))];
  if (entries.length === 0) return null;
  const folderOf = (c: AgentClientStatus): string => {
    const at = c.args.indexOf('--workspace');
    return at >= 0 ? c.args[at + 1] ?? '' : '';
  };
  const approvals = entries.map((c) => c.autoApprove).filter((a): a is boolean => typeof a === 'boolean');
  return {
    silent: entries[0].args.includes('--silent'),
    workspace: entries.map(folderOf).find((folder) => folder !== '') ?? '',
    readOnly: entries.some((c) => c.args.includes('--read-only')),
    autoApprove: approvals.length === 0 ? undefined : !approvals.includes(false),
  };
}

export type AgentCliClient = 'claude' | 'codex' | 'antigravity';

/** One AI app Desk2D can add itself to with one click (reported by the desktop shell). */
export interface AgentClientStatus {
  id: string;
  name: string;
  installed: boolean;
  /** Launch command registered under the name "desk2d", if any. */
  command?: string;
  args: string[];
  /** The registered command is this Desk2D. */
  connected: boolean;
  /** The AI app is set to use Desk2D without asking before every step. Undefined: the app has no such setting. */
  autoApprove?: boolean;
  /** Right after "Connect": the AI app's own command line lists Desk2D (true) or does not (false). */
  verified?: boolean;
  /** The entry is switched off in the AI app's own settings: the app does not start Desk2D until "Connect" switches it on. */
  disabled?: boolean;
}

export type AgentClientState = 'not-installed' | 'missing' | 'connected' | 'unverified' | 'needs-update' | 'other';

/** Tolerant reader for the shell's answer: anything malformed is dropped rather than shown. */
export function parseAgentClientStatuses(raw: unknown): AgentClientStatus[] {
  if (!Array.isArray(raw)) return [];
  const out: AgentClientStatus[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    if (typeof r.id !== 'string' || typeof r.name !== 'string') continue;
    const args = Array.isArray(r.args) ? r.args.filter((a): a is string => typeof a === 'string') : [];
    // An entry written by hand or by an older Desk2D may end its folder limit with a separator: the same folder.
    // Nothing else is tidied: Desk2D takes the stored text as it is, so a blank in front of it is a difference
    // that the row must show (and "Update" then repairs).
    const folderAt = args.indexOf('--workspace') + 1;
    if (folderAt > 0 && folderAt < args.length) args[folderAt] = withoutTrailingSeparators(args[folderAt]);
    out.push({
      id: r.id,
      name: r.name,
      installed: r.installed === true,
      command: typeof r.command === 'string' ? r.command : undefined,
      args,
      connected: r.connected === true,
      autoApprove: typeof r.autoApprove === 'boolean' ? r.autoApprove : undefined,
      verified: typeof r.verified === 'boolean' ? r.verified : undefined,
      disabled: r.disabled === true ? true : undefined,
    });
  }
  return out;
}

/** What the dialog shows for one AI app, given the mode and folder currently chosen. */
export function agentClientState(status: AgentClientStatus, expectedArgs: readonly string[], expectedAutoApprove?: boolean): AgentClientState {
  if (!status.installed) return 'not-installed';
  if (!status.command) return 'missing';
  if (!status.connected) return 'other';
  // Switched off in the AI app: it is not in use, whatever it was set up with. "Update" switches it on.
  if (status.disabled) return 'needs-update';
  const sameArgs = status.args.length === expectedArgs.length && status.args.every((a, i) => a === expectedArgs[i]);
  const sameApproval = status.autoApprove === undefined || expectedAutoApprove === undefined || status.autoApprove === expectedAutoApprove;
  if (!sameArgs || !sameApproval) return 'needs-update';
  return status.verified === false ? 'unverified' : 'connected';
}

/**
 * One-line registration for AI apps that have a CLI. Claude Code registers per folder by default, so
 * it gets `--scope user` (every folder). The `--` matters: without it `--mcp` is read as the CLI's own flag.
 */
export function buildAgentCliCommand(client: AgentCliClient, options: AgentLaunchOptions): string {
  const scope = client === 'claude' ? '--scope user ' : '';
  const program = client === 'antigravity' ? 'agy' : client;
  return `${program} mcp add ${scope}${AGENT_SERVER_NAME} -- ${buildAgentCommandLine(options)}`;
}

/**
 * What an existing connection was made with, in the user's words ("hidden window · folder C:\Jobs ·
 * read only"), so a row that offers "Update" says what would change.
 */
export function describeAgentClientChoices(client: AgentClientStatus, lang: AppLanguage): string {
  const da = lang === 'da';
  const at = client.args.indexOf('--workspace');
  const folder = at >= 0 ? client.args[at + 1] ?? '' : '';
  const parts = [client.args.includes('--silent') ? (trBi("hidden window", "skjult vindue", lang)) : trBi("visible window", "synligt vindue", lang)];
  if (folder) parts.push(trFmt("only the folder {v0}", { v0: folder }, lang));
  if (client.args.includes('--read-only')) parts.push(trBi("read only", "kun læsning", lang));
  if (client.autoApprove === true) parts.push(trBi("without asking before every step", "uden at spørge før hvert trin", lang));
  if (client.autoApprove === false) parts.push(trBi("asks before every step", "spørger før hvert trin", lang));
  return parts.join(' · ');
}

const DA_SYSTEM_ERRORS: Readonly<Record<string, string>> = {
  '2': 'filen blev ikke fundet',
  '3': 'stien blev ikke fundet',
  '5': 'adgang nægtet',
  '13': 'adgang nægtet',
  '28': 'disken er fuld',
  '32': 'filen bruges af et andet program',
  '112': 'disken er fuld',
};

/** One Danish sentence per failure code of the desktop shell (`src-tauri/src/mcp_connect.rs`). */
const DA_CONNECT_ERRORS: Readonly<Record<string, (app: string, message: string, detail: string) => string>> = {
  'folder-limit': () => 'Mappebegrænsningen skal være en fuld mappesti uden anførselstegn eller specialtegn.',
  'settings-unsupported': (app) =>
    `Indstillingsfilen for ${app} har en form, Desk2D ikke kan ændre sikkert. Tilføj Desk2D manuelt (se "Sæt det op manuelt i stedet").`,
  'settings-write': (app, _m, detail) => `Indstillingsfilen for ${app} kunne ikke skrives${detail}.`,
  'settings-locked': (app, _m, detail) => `Indstillingsfilen for ${app} kunne ikke erstattes${detail}. Er den skrivebeskyttet eller åben i et andet program?`,
  'settings-read': (app, _m, detail) => `Indstillingsfilen for ${app} kunne ikke læses${detail}.`,
  'settings-busy': (app) => `Et andet Desk2D-vindue er ved at ændre indstillingsfilen for ${app}. Prøv igen om et øjeblik.`,
  'settings-changed': (app) =>
    `Et andet program ændrede indstillingsfilen for ${app}, mens Desk2D arbejdede med den. Intet blev skrevet. Prøv igen.`,
  'no-home': () => 'Din brugermappe blev ikke fundet.',
  'not-installed': (app) => `${app} ser ikke ud til at være installeret for denne bruger.`,
  'cli-start': (app, _m, detail) => `Kommandoen til ${app} kunne ikke startes${detail}.`,
  'cli-timeout': (app) => `Kommandoen til ${app} blev ikke færdig i tide.`,
  'cli-wait': (app, _m, detail) => `Kunne ikke vente på kommandoen til ${app}${detail}.`,
  'cli-failed': (app, message) => `${app} afviste kommandoen: ${message}`,
  'unknown-app': () => 'Ukendt AI-app.',
  'exe-path': () => 'Desk2D ligger i en mappe, hvis navn ikke kan bruges i en AI-apps indstillinger.',
  'not-kept': (app) => `${app} beholdt ikke Desk2D-posten. Tilføj den manuelt (se "Sæt det op manuelt i stedet").`,
  'approval-not-set': (app, _m, detail) =>
    `Desk2D er forbundet, men indstillingen, der får ${app} til ikke at spørge før hvert trin, kunne ikke ændres${detail}.`,
  'approval-not-removed': (app, _m, detail) =>
    `Desk2D er fjernet fra ${app}, men indstillingen, der lod den arbejde uden at spørge, står der stadig og kunne ikke fjernes${detail}. Fjern den selv i indstillingsfilen for ${app}.`,
  'claude-entry-custom': () =>
    'Desk2D-posten i Claude Code har dine egne indstillinger, som Desk2D ikke kan føre med over. Tryk Fjern først (så er de væk), eller ret posten med Claude Codes egne "claude mcp"-kommandoer.',
  'claude-restore-failed': () =>
    'Claude Code afviste den nye Desk2D-post, og den tidligere post kunne ikke lægges tilbage, så Desk2D er ikke forbundet til Claude Code nu. Tryk Forbind igen, eller tilføj den manuelt (se "Sæt det op manuelt i stedet").',
  'no-mcp': () => 'Denne Desk2D-udgave har ikke AI-agent-understøttelse (MCP).',
  'store-edition': () => 'Microsoft Store-udgaven kan ikke startes af en AI-app. Brug installer-udgaven fra desk2d.com.',
  internal: (_app, message) => `Noget gik galt i Desk2D: ${message}`,
};

/** The failure codes that have a Danish text (kept in step with the desktop shell by a test). */
export const AGENT_CONNECT_ERROR_CODES: readonly string[] = Object.keys(DA_CONNECT_ERRORS);

/**
 * A failure from the desktop shell (`[code] English message`) as a sentence in the user's language.
 * The code never reaches the user; an unknown code falls back to the English message.
 */
export function localizeAgentConnectError(raw: string, lang: AppLanguage, appName: string): string {
  const match = /^\[([a-z-]+)\] ([\s\S]*)$/.exec(raw);
  const code = match ? match[1] : '';
  const message = (match ? match[2] : raw).trim();
  if (lang !== 'da') return message;
  const text = DA_CONNECT_ERRORS[code];
  if (!text) return message;
  const os = /\(os error (\d+)\)/.exec(message);
  const detail = os ? ` (${DA_SYSTEM_ERRORS[os[1]] ?? `systemfejl ${os[1]}`})` : '';
  return text(appName, message, detail);
}

/**
 * The message the user pastes into their AI app. The agent registers the server itself with the
 * app's own mechanism, so the same text works in every MCP-capable app.
 */
export function buildAgentConnectPrompt(options: AgentLaunchOptions, lang: AppLanguage = 'en'): string {
  const args = buildAgentLaunchArgs(options).map(quoteLaunchArg).join(' ');
  if (lang === 'da') {
    return [
      'Forbind Desk2D (2D CAD på denne computer) til denne AI-app som en lokal MCP-server.',
      '',
      `Tilføj en MCP-server med navnet "${AGENT_SERVER_NAME}", der startes over stdio:`,
      `  kommando: ${options.exePath}`,
      `  argumenter: ${args}`,
      '',
      'I T3 Code skal du bruge det indbyggede værktøj til MCP-servere uden at redigere en indstillingsfil. Bed mig bagefter starte en ny tråd. I andre apps skal du bruge appens egen MCP-opsætning. Tilføj Desk2D på brugerniveau, og behold mine eksisterende servere.',
      'Færdige kommandoer, hvis appen har en af disse kommandolinjer:',
      `  Claude Code: ${buildAgentCliCommand('claude', options)}`,
      `  Codex: ${buildAgentCliCommand('codex', options)}`,
      `  Antigravity: ${buildAgentCliCommand('antigravity', options)}`,
      `Passer det ikke til denne app, så læs den aktuelle trin for trin-vejledning for hver AI-app (Claude, Codex, Antigravity, Cursor m.fl.): ${AGENT_SETUP_GUIDE_URL}`,
      'Kører din kommandolinje i en sandkasse, der ikke må ændre appens MCP-indstillinger, så bed mig godkende kommandoen, eller vis mig de præcise linjer, så jeg selv kan indsætte dem. Start ikke desk2d.exe fra din egen kommandolinje i stedet: fra en sandkasse kan Desk2D ikke åbne sit vindue.',
      '',
      options.silent
        ? 'Desk2D behøver ikke at køre i forvejen: serveren svarer med det samme på værktøjslisten og arbejder uden vindue (i baggrunden).'
        : 'Desk2D behøver ikke at køre i forvejen: serveren svarer med det samme på værktøjslisten og åbner først et Desk2D-vindue, når et værktøj bruges første gang.',
      'Fortæl mig bagefter, om jeg skal starte en ny chat eller genstarte appen, før værktøjerne kan bruges. Kan du ikke se Desk2D-værktøjerne (fx cad_open og cad_batch) i denne chat, så sig det i stedet for at antage det — de kommer normalt først i en ny chat.',
    ].join('\n');
  }
  return [
    'Connect Desk2D (2D CAD on this computer) to this AI app as a local MCP server.',
    '',
    `Add an MCP server named "${AGENT_SERVER_NAME}" that is started over stdio:`,
    `  command: ${options.exePath}`,
    `  args: ${args}`,
    '',
    "In T3 Code use the built-in MCP server tool, without editing a settings file. Tell me to start a new thread afterwards. In other apps use the app's own MCP setup. Add Desk2D at user level for all folders and projects, and keep my existing servers.",
    'Ready-made commands, if this app has one of these command lines:',
    `  Claude Code: ${buildAgentCliCommand('claude', options)}`,
    `  Codex: ${buildAgentCliCommand('codex', options)}`,
    `  Antigravity: ${buildAgentCliCommand('antigravity', options)}`,
    `If that does not fit this app, read the current step-by-step guide for each AI app (Claude, Codex, Antigravity, Cursor and others): ${AGENT_SETUP_GUIDE_URL}`,
    "If your shell runs in a sandbox that may not change this app's MCP settings, ask me to approve the command, or show me the exact lines so I can add them myself. Do not start desk2d.exe from your own shell instead: from a sandbox Desk2D cannot open its window.",
    '',
    options.silent
      ? 'Desk2D does not have to be running: the server answers the tool list at once and works without a window (silent mode).'
      : 'Desk2D does not have to be running: the server answers the tool list at once and opens a Desk2D window only when a tool is first used.',
    'Afterwards tell me whether I must start a new chat or restart the app before the tools can be used. If you cannot see the Desk2D tools (for example cad_open and cad_batch) in this chat, say so instead of assuming — they normally appear in the next new chat.',
  ].join('\n');
}

export type AgentSnippetKey = 'claude' | 'codex' | 'antigravity' | 'codex-toml' | 'json';

/** Every setup text the dialog offers to copy: the message for another AI app and the lines for doing it by hand. */
export interface AgentSetupTexts {
  prompt: string;
  snippets: Record<AgentSnippetKey, string>;
}

/**
 * The setup texts for the choices made in the dialog, or `null` while the folder limit typed there
 * cannot be used. A text without the limit would look complete and quietly give the agent every
 * folder, so nothing is offered to copy until the folder is corrected or cleared.
 */
export function buildAgentSetupTexts(options: AgentLaunchOptions, lang: AppLanguage = 'en'): AgentSetupTexts | null {
  const folder = options.workspace?.trim() ?? '';
  if (!isValidAgentFolder(folder, options.exePath)) return null;
  const launch = { ...options, workspace: folder };
  return {
    prompt: buildAgentConnectPrompt(launch, lang),
    snippets: {
      claude: buildAgentCliCommand('claude', launch),
      codex: buildAgentCliCommand('codex', launch),
      antigravity: buildAgentCliCommand('antigravity', launch),
      'codex-toml': buildAgentCodexToml(launch),
      json: buildAgentMcpJson(launch),
    },
  };
}

export interface AgentExamplePrompt {
  id: string;
  en: string;
  da: string;
}

export const AGENT_CONNECTION_CHECK = {
  en: 'Call only the Desk2D MCP tool cad_app_window with action "status". Tell me whether the window is visible or hidden. If the tool is missing or fails, report that. Do not open or change any files.',
  da: 'Kald kun Desk2D-værktøjet cad_app_window via MCP med action "status". Fortæl mig, om vinduet er synligt eller skjult. Sig til, hvis værktøjet mangler eller fejler. Åbn eller ændr ingen filer.',
};

/**
 * What to ask once connected — the jobs the tools were built for. Each one names Desk2D: an AI app
 * that is only told "clean these files" may write its own script and replace the originals instead.
 */
export const AGENT_EXAMPLE_PROMPTS: readonly AgentExamplePrompt[] = [
  {
    id: 'laser',
    en: 'Use Desk2D to make all drawings in the folder C:\\Jobs\\Laser ready for laser cutting.',
    da: 'Brug Desk2D til at gøre alle tegninger i mappen C:\\Jobs\\Laser klar til laserskæring.',
  },
  {
    id: 'dimension',
    en: 'Use Desk2D to add dimensions to all drawings in C:\\Jobs\\Parts.',
    da: 'Brug Desk2D til at sætte mål på alle tegninger i C:\\Jobs\\Parts.',
  },
  {
    id: 'image',
    en: 'Draw the part in this photo in Desk2D. I add the dimensions myself afterwards.',
    da: 'Tegn emnet på dette billede i Desk2D. Jeg sætter selv mål på bagefter.',
  },
  {
    id: 'silent',
    en: 'Work in the background: keep the Desk2D window hidden while you do it.',
    da: 'Arbejd i baggrunden: hold Desk2D-vinduet skjult imens.',
  },
];

/** Batch jobs always write files. Offer inspection instead on a read-only connection. */
export function agentExamples(readOnly: boolean, workspace: string, lang: AppLanguage) {
  const folder = normalizeLaunchFolder(workspace);
  const sampleEn = 'the folder I specify';
  const sampleTr = trUi(sampleEn, lang, 'agentConnect');
  const sample = sampleTr !== sampleEn ? sampleTr : (lang === 'da' ? 'den mappe, jeg angiver' : sampleEn);
  const destination = folder ? `"${folder}"` : sample;
  const examples = AGENT_EXAMPLE_PROMPTS
    .filter(({ id }) => !readOnly || (id !== 'laser' && id !== 'dimension'))
    .map((ex) => {
      const tr = lang === 'en' ? ex.en : trUi(ex.en, lang, 'agentConnect');
      const raw = tr !== ex.en ? tr : (lang === 'da' ? ex.da : ex.en);
      return {
        id: ex.id,
        text: folder ? raw.replace(/C:\\Jobs\\(?:Laser|Parts)/, () => destination) : raw,
      };
    });
  if (readOnly) {
    const listEn = 'Use Desk2D to list the drawings in {destination}. Do not save or export any files.';
    const listTr = lang === 'en' ? listEn : trUi(listEn, lang, 'agentConnect');
    const listTpl = listTr !== listEn ? listTr : (lang === 'da' ? 'Brug Desk2D til at vise tegningerne i {destination}. Gem eller eksportér ingen filer.' : listEn);
    examples.unshift({
      id: 'list',
      text: listTpl.replace('{destination}', destination),
    });
  }
  return examples;
}
