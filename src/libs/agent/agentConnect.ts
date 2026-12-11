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

export type AgentCliClient = 'claude' | 'codex';

/** One-line registration for AI apps that have a CLI. */
export function buildAgentCliCommand(client: AgentCliClient, options: AgentLaunchOptions): string {
  return `${client} mcp add ${AGENT_SERVER_NAME} -- ${buildAgentCommandLine(options)}`;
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
      'Brug denne apps egen måde at tilføje MCP-servere på (dens kommandolinje eller dens MCP-indstillingsfil), og behold mine eksisterende servere.',
      'Fortæl mig bagefter, om jeg skal genstarte appen eller starte en ny chat, og bekræft at Desk2D-værktøjerne (fx cad_open og cad_batch) er tilgængelige.',
    ].join('\n');
  }
  return [
    'Connect Desk2D (2D CAD on this computer) to this AI app as a local MCP server.',
    '',
    `Add an MCP server named "${AGENT_SERVER_NAME}" that is started over stdio:`,
    `  command: ${options.exePath}`,
    `  args: ${args}`,
    '',
    "Use this app's own way of adding MCP servers (its command line or its MCP settings file) and keep my existing servers.",
    'Afterwards tell me whether I must restart the app or start a new chat, and confirm that the Desk2D tools (for example cad_open and cad_batch) are available.',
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
