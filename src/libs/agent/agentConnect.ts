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
  /** Let the AI app call Desk2D tools without a confirmation before every call (where the app has such a setting). */
  autoApprove?: boolean;
}

export const AGENT_SERVER_NAME = 'desk2d';

/** Characters that would break a JSON string, a quoted command line or a one-line prompt. */
export function isSafeLaunchPath(path: string): boolean {
  return path.trim().length > 0 && !/["\r\n\t\0`$]/.test(path);
}

export function buildAgentLaunchArgs(options: Pick<AgentLaunchOptions, 'silent' | 'workspace'>): string[] {
  const args = ['--mcp'];
  if (options.silent) args.push('--silent');
  const workspace = options.workspace?.trim();
  if (workspace && isSafeLaunchPath(workspace)) args.push('--workspace', workspace);
  return args;
}

function quoteArg(arg: string): string {
  return /[\s]/.test(arg) ? `"${arg}"` : arg;
}

/** `"C:\Program Files\Desk2D\desk2d.exe" --mcp` */
export function buildAgentCommandLine(options: AgentLaunchOptions): string {
  return [`"${options.exePath}"`, ...buildAgentLaunchArgs(options).map(quoteArg)].join(' ');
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
  ].join('\n');
}

export type AgentCliClient = 'claude' | 'codex';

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
}

export type AgentClientState = 'not-installed' | 'missing' | 'connected' | 'needs-update' | 'other';

/** Tolerant reader for the shell's answer: anything malformed is dropped rather than shown. */
export function parseAgentClientStatuses(raw: unknown): AgentClientStatus[] {
  if (!Array.isArray(raw)) return [];
  const out: AgentClientStatus[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    if (typeof r.id !== 'string' || typeof r.name !== 'string') continue;
    out.push({
      id: r.id,
      name: r.name,
      installed: r.installed === true,
      command: typeof r.command === 'string' ? r.command : undefined,
      args: Array.isArray(r.args) ? r.args.filter((a): a is string => typeof a === 'string') : [],
      connected: r.connected === true,
      autoApprove: typeof r.autoApprove === 'boolean' ? r.autoApprove : undefined,
    });
  }
  return out;
}

/** What the dialog shows for one AI app, given the mode and folder currently chosen. */
export function agentClientState(status: AgentClientStatus, expectedArgs: readonly string[], expectedAutoApprove?: boolean): AgentClientState {
  if (!status.installed) return 'not-installed';
  if (!status.command) return 'missing';
  if (!status.connected) return 'other';
  const sameArgs = status.args.length === expectedArgs.length && status.args.every((a, i) => a === expectedArgs[i]);
  const sameApproval = status.autoApprove === undefined || expectedAutoApprove === undefined || status.autoApprove === expectedAutoApprove;
  return sameArgs && sameApproval ? 'connected' : 'needs-update';
}

/**
 * One-line registration for AI apps that have a CLI. Claude Code registers per folder by default, so
 * it gets `--scope user` (every folder). The `--` matters: without it `--mcp` is read as the CLI's own flag.
 */
export function buildAgentCliCommand(client: AgentCliClient, options: AgentLaunchOptions): string {
  const scope = client === 'claude' ? '--scope user ' : '';
  return `${client} mcp add ${scope}${AGENT_SERVER_NAME} -- ${buildAgentCommandLine(options)}`;
}

/**
 * The message the user pastes into their AI app. The agent registers the server itself with the
 * app's own mechanism, so the same text works in every MCP-capable app.
 */
export function buildAgentConnectPrompt(options: AgentLaunchOptions, lang: 'en' | 'da' = 'en'): string {
  const args = buildAgentLaunchArgs(options).map(quoteArg).join(' ');
  if (lang === 'da') {
    return [
      'Forbind Desk2D (2D CAD på denne computer) til denne AI-app som en lokal MCP-server.',
      '',
      `Tilføj en MCP-server med navnet "${AGENT_SERVER_NAME}", der startes over stdio:`,
      `  kommando: ${options.exePath}`,
      `  argumenter: ${args}`,
      '',
      'Brug denne apps egen måde at tilføje MCP-servere på (dens kommandolinje eller dens MCP-indstillingsfil). Tilføj den for alle mine mapper og projekter (brugerniveau), ikke kun den aktuelle mappe, og behold mine eksisterende servere.',
      'Færdige kommandoer, hvis appen har en af disse kommandolinjer:',
      `  Claude Code: ${buildAgentCliCommand('claude', options)}`,
      `  Codex: ${buildAgentCliCommand('codex', options)}`,
      'Kører din kommandolinje i en sandkasse, der ikke må ændre appens MCP-indstillinger, så bed mig godkende kommandoen, eller vis mig de præcise linjer, så jeg selv kan indsætte dem. Start ikke desk2d.exe fra din egen kommandolinje i stedet: fra en sandkasse kan Desk2D ikke åbne sit vindue.',
      '',
      options.silent
        ? 'Desk2D behøver ikke at køre i forvejen: serveren svarer med det samme på værktøjslisten og arbejder uden vindue (lydløs tilstand).'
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
    "Use this app's own way of adding MCP servers (its command line or its MCP settings file). Add it for all my folders and projects (user level), not only the current folder, and keep my existing servers.",
    'Ready-made commands, if this app has one of these command lines:',
    `  Claude Code: ${buildAgentCliCommand('claude', options)}`,
    `  Codex: ${buildAgentCliCommand('codex', options)}`,
    "If your shell runs in a sandbox that may not change this app's MCP settings, ask me to approve the command, or show me the exact lines so I can add them myself. Do not start desk2d.exe from your own shell instead: from a sandbox Desk2D cannot open its window.",
    '',
    options.silent
      ? 'Desk2D does not have to be running: the server answers the tool list at once and works without a window (silent mode).'
      : 'Desk2D does not have to be running: the server answers the tool list at once and opens a Desk2D window only when a tool is first used.',
    'Afterwards tell me whether I must start a new chat or restart the app before the tools can be used. If you cannot see the Desk2D tools (for example cad_open and cad_batch) in this chat, say so instead of assuming — they normally appear in the next new chat.',
  ].join('\n');
}

export interface AgentExamplePrompt {
  id: string;
  en: string;
  da: string;
}

/** What to ask once connected — the jobs the tools were built for. */
export const AGENT_EXAMPLE_PROMPTS: readonly AgentExamplePrompt[] = [
  {
    id: 'laser',
    en: 'In the folder C:\\Jobs\\Laser, make all drawings ready for laser cutting.',
    da: 'I mappen C:\\Jobs\\Laser skal du gøre alle tegninger klar til laserskæring.',
  },
  {
    id: 'dimension',
    en: 'Add dimensions to all drawings in C:\\Jobs\\Parts.',
    da: 'Lav målsætning på alle tegninger i C:\\Jobs\\Parts.',
  },
  {
    id: 'image',
    en: 'Draw the part in this photo in Desk2D. I add the dimensions myself afterwards.',
    da: 'Tegn emnet på dette billede i Desk2D. Jeg sætter selv mål på bagefter.',
  },
  {
    id: 'silent',
    en: 'Work silently: keep the Desk2D window hidden while you do it.',
    da: 'Arbejd lydløst: hold Desk2D-vinduet skjult imens.',
  },
];
