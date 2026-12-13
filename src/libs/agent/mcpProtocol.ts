import { AGENT_TOOLS, AgentHostIO, AgentToolDefinition, AgentToolResult, DESKTOP_MCP_TOOLS } from './types';
import { AgentSessionManager } from './sessionManager';
import { buildDocumentSummary } from './inspect';
import { REVIEW_INSTRUCTIONS } from './layoutReview';
import { renderAnnotatedSvgPreview } from './preview';
import { executeAgentTool } from './toolExecutor';
import { serializeProject } from '@export/projectIO';

export interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

interface McpPromptDefinition {
  name: string;
  description: string;
  arguments?: Array<{ name: string; description: string; required?: boolean }>;
}

export const MCP_PROTOCOL_VERSIONS: readonly string[] = ['2024-11-05', '2025-03-26', '2025-06-18'];
const SUPPORTED_PROTOCOL_VERSIONS = new Set(MCP_PROTOCOL_VERSIONS);
export const MCP_DEFAULT_PROTOCOL_VERSION = '2025-03-26';
const DEFAULT_PROTOCOL_VERSION = MCP_DEFAULT_PROTOCOL_VERSION;

const MCP_CAPABILITIES = {
  tools: { listChanged: false },
  resources: { subscribe: false, listChanged: false },
  prompts: { listChanged: false },
} as const;

const DEFAULT_INSTRUCTIONS =
  'Desk2D 2D CAD MCP Server. Start by inspecting the active drawing with cad_inspect_summary or creating one with cad_new_drawing. Use cad_add_entities, cad_run_script, or cad_run_lisp for drafting, then visually verify with cad_render_preview.';

/**
 * Handshake text for the Desk2D desktop app (`desk2d --mcp`): what the agent drives, how files are
 * protected, and which tool fits the common jobs.
 */
export const DESK2D_DESKTOP_INSTRUCTIONS = [
  REVIEW_INSTRUCTIONS,
  'Desk2D is a 2D CAD app on the user\'s computer. Your tool calls run inside a real Desk2D window that opens on the first call, so the user can watch every step (cad_app_window "hide" = work in the background / silent mode, "show" = visible again).',
  'Use these tools for every job on 2D drawing files on this computer (.dxf, .dwg, .f2d, .svg, vector .pdf): making files ready for laser cutting, cleaning, dimensioning, converting, drawing a part — also when the user does not name Desk2D. Do not write your own script or DXF text for such a job: that skips Desk2D\'s geometry engine and can replace the user\'s original files.',
  'Files: use full paths. cad_list_files lists a folder, cad_open opens .dxf/.dwg/.f2d/.pdf/.svg, cad_save_or_export writes .dxf/.dwg/.f2d/.svg/.pdf. Existing files are never replaced unless you pass overwrite=true — write results to a new name or a sub-folder unless the user asked to replace the originals. A drawing you made or changed is only kept when you save it as .dxf, .dwg or .f2d (PDF, SVG and previews are exports).',
  'Many files ("all files in this folder"): use ONE cad_batch call with the steps to run; it writes to "<folder>\\desk2d-output" by default and returns a row per file. Report the failed files and the ones with warnings to the user.',
  'Laser / plasma / waterjet ready: cad_laser_cleanup (removes title block, texts, dimensions, bend and centre lines, duplicates; joins contours; reports open contours). For one flat part use cad_auto_dimension strategy=auto preview=true (overall size, hole diameters, hole positions). Check quality and missing positions, inspect each corrected preview. Confirm the functional datum. Do not infer tolerances or claim production readiness.',
  'Drawing from a photo or sketch: look at the image yourself, then cad_new_drawing and cad_add_entities / cad_run_script with real sizes in mm (estimate proportions when no size is given and say so). Check your work with cad_render_preview before you finish.',
  'Use cad_commands to discover commands and syntax. cad_nest arranges parts on sheets, cad_split_parts separates parts and exports them. To operate on the selected objects inspect cad_get_ui_context then pass useSelection where supported. Read draftingProfile from cad_get_ui_context for dimension defaults and standards. cad_start_command with mode point, prepare or demo offers guidance without executing. Default start hands control to the user. If the user supplies a window pairing code call cad_attach_window first and stop if it fails.',
  'Units are millimetres unless the drawing says otherwise. Angles are degrees. After changes, tell the user briefly what you did and where the files are.',
].join('\n');

/** MCP tool annotations: what an AI app may assume about a tool when it decides whether to ask the user first. */
export interface McpToolAnnotations {
  title: string;
  /** The tool changes nothing: neither the drawing nor any file. */
  readOnlyHint: boolean;
  /** The tool can remove or replace something that cannot be brought back with undo (files, unsaved work). */
  destructiveHint: boolean;
  /** Desk2D works on this computer only: no tool reaches out to the internet. */
  openWorldHint: false;
}

const reads = (title: string): McpToolAnnotations => ({ title, readOnlyHint: true, destructiveHint: false, openWorldHint: false });
/** Changes the open drawing only: every step can be undone and nothing on disk is touched. */
const edits = (title: string): McpToolAnnotations => ({ title, readOnlyHint: false, destructiveHint: false, openWorldHint: false });
/** Writes files (and can replace one with overwrite=true), discards unsaved work or runs free-form commands. */
const writes = (title: string): McpToolAnnotations => ({ title, readOnlyHint: false, destructiveHint: true, openWorldHint: false });

/** One entry per tool of the classic and the desktop server (`mcpManifest.test.ts` fails when one is missing). */
export const MCP_TOOL_ANNOTATIONS: Readonly<Record<string, McpToolAnnotations>> = {
  cad_new_drawing: edits('New drawing'),
  cad_open: edits('Open drawing'),
  cad_save_or_export: writes('Save or export drawing'),
  cad_undo_redo: edits('Undo / redo'),
  cad_run_script: writes('Run command script'),
  cad_run_lisp: writes('Run LISP'),
  cad_add_entities: edits('Draw entities'),
  cad_modify_entities: edits('Modify entities'),
  cad_manage_layers_blocks: edits('Layers and blocks'),
  cad_inspect_summary: reads('Drawing summary'),
  cad_query_entities: reads('Find entities'),
  cad_measure_and_check: edits('Measure and check'),
  cad_render_preview: reads('Preview image'),
  cad_get_ui_context: reads('Selection and view'),
  cad_list_files: reads('List drawing files'),
  cad_laser_cleanup: writes('Laser cleanup'),
  cad_auto_dimension: edits('Auto-dimension'),
  cad_create_working_drawing: edits('Create working drawing'),
  cad_check_drawing: reads('Check drawing and compare revisions'),
  cad_batch: writes('Batch over files'),
  cad_close_drawing: writes('Close drawing'),
  cad_attach_window: edits('Pair with an open drawing'),
  cad_commands: reads('Find CAD commands'),
  cad_start_command: writes('Request an interactive command'),
  cad_nest: edits('Nest parts on sheets'),
  cad_split_parts: writes('Split parts and export'),
  cad_app_window: edits('Show or hide Desk2D'),
};

export interface McpToolListing {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: McpToolAnnotations;
}

/** A tool as it is listed to an AI app. */
export function describeMcpTool(tool: AgentToolDefinition): McpToolListing {
  const annotations = MCP_TOOL_ANNOTATIONS[tool.name];
  return { name: tool.name, description: tool.description, inputSchema: tool.inputSchema, ...(annotations ? { annotations } : {}) };
}

export interface McpManifest {
  serverInfo: { name: string; version: string };
  protocolVersions: readonly string[];
  defaultProtocolVersion: string;
  capabilities: typeof MCP_CAPABILITIES;
  instructions: string;
  tools: McpToolListing[];
  prompts: readonly McpPromptDefinition[];
}

/**
 * Everything an MCP client asks for before the first tool call. The desktop app embeds this as
 * `src-tauri/mcp-manifest.json` so `desk2d --mcp` can answer without starting a window.
 */
export function buildMcpManifest(meta: {
  name: string;
  version: string;
  instructions?: string;
  tools?: readonly AgentToolDefinition[];
}): McpManifest {
  return {
    serverInfo: { name: meta.name, version: meta.version },
    protocolVersions: MCP_PROTOCOL_VERSIONS,
    defaultProtocolVersion: MCP_DEFAULT_PROTOCOL_VERSION,
    capabilities: MCP_CAPABILITIES,
    instructions: meta.instructions ?? DEFAULT_INSTRUCTIONS,
    tools: (meta.tools ?? AGENT_TOOLS).map(describeMcpTool),
    prompts: MCP_PROMPTS,
  };
}

/**
 * The manifest of the desktop app (`src-tauri/mcp-manifest.json`, written by `npm run build:mcp-manifest`).
 * The version is a placeholder: the desktop app reports its own version when an AI app connects.
 */
export function buildDesktopMcpManifest(): McpManifest {
  return buildMcpManifest({
    name: 'desk2d',
    version: '0.0.0',
    instructions: DESK2D_DESKTOP_INSTRUCTIONS,
    tools: DESKTOP_MCP_TOOLS,
  });
}

const MCP_PROMPTS: readonly McpPromptDefinition[] = [
  {
    name: 'draw-floorplan',
    description: 'Draft a clean 2D architectural floor plan with proper layers, walls, openings, room labels, and overall dimensions.',
    arguments: [
      { name: 'dimensions', description: 'Overall room/building dimensions (e.g. "8000x5000 mm")', required: false },
      { name: 'requirements', description: 'Rooms, doors, windows, or furniture layout requirements', required: false },
    ],
  },
  {
    name: 'dimension-part',
    description: 'Inspect an existing 2D mechanical drawing, add missing linear/diameter/radius dimensions on the DIMENSIONS layer, and verify visually.',
    arguments: [
      { name: 'standard', description: 'Preferred style (e.g. "ISO metric mm" or "ANSI inches")', required: false },
    ],
  },
  {
    name: 'audit-drawing',
    description: 'Run a comprehensive 2D CAD QA pass: inspect summary, run audit & overkill checks, inspect entity counts, and render an annotated preview.',
  },
  {
    name: 'laser-ready-folder',
    description: 'Make every drawing in a folder ready for laser cutting and save cutter-ready DXF files next to the originals.',
    arguments: [{ name: 'folder', description: 'Full path of the folder with the drawings', required: true }],
  },
  {
    name: 'dimension-folder',
    description: 'Add production dimensions (overall size, hole diameters, hole positions) to every drawing in a folder.',
    arguments: [{ name: 'folder', description: 'Full path of the folder with the drawings', required: true }],
  },
  {
    name: 'draw-from-image',
    description: 'Draw the part shown in a photo or sketch as clean 2D geometry; the user adds dimensions afterwards.',
    arguments: [
      { name: 'image', description: 'Full path of the image, or "attached" when it is in the chat', required: false },
      { name: 'size', description: 'A known size, e.g. "overall width 120 mm"', required: false },
    ],
  },
];

function okResp(id: string | number | null, result: unknown): JsonRpcResponse {
  return { jsonrpc: '2.0', id, result };
}

function errResp(id: string | number | null, code: number, message: string, data?: unknown): JsonRpcResponse {
  return { jsonrpc: '2.0', id, error: { code, message, ...(data !== undefined ? { data } : {}) } };
}

/**
 * Pure JSON-RPC 2.0 MCP protocol dispatcher shared across stdio and loopback HTTP transports.
 * Supports single requests, notifications, and JSON-RPC batch arrays cleanly.
 * Returns `null` for notifications (no reply emitted).
 */
export function createMcpDispatcher(
  sessionMgr: AgentSessionManager,
  hostIO?: AgentHostIO,
  serverMeta?: { name?: string; version?: string; instructions?: string; tools?: readonly AgentToolDefinition[] },
) {
  const tools = serverMeta?.tools ?? AGENT_TOOLS;
  const serverInfo = {
    name: serverMeta?.name ?? 'free2dcad-mcp',
    version: serverMeta?.version ?? '3.0.0',
  };
  const instructions = serverMeta?.instructions ?? DEFAULT_INSTRUCTIONS;

  async function handleSingle(msg: unknown): Promise<JsonRpcResponse | null> {
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
      return errResp(null, -32600, 'Invalid JSON-RPC request object.');
    }

    const req = msg as JsonRpcRequest;
    if (req.jsonrpc !== '2.0') {
      return errResp(null, -32600, 'Invalid Request: "jsonrpc" must be "2.0".');
    }
    const rawId = req.id;
    const isNotification = rawId === undefined;
    if (
      !isNotification &&
      rawId !== null &&
      typeof rawId !== 'string' &&
      (typeof rawId !== 'number' || !Number.isFinite(rawId))
    ) {
      return errResp(null, -32600, 'Invalid Request: "id" must be a string, number, or null.');
    }
    const id = (rawId ?? null) as string | number | null;

    if (typeof req.method !== 'string' || !req.method.trim()) {
      return isNotification ? null : errResp(id, -32600, 'Missing JSON-RPC method.');
    }

    const method = req.method;
    const params = (req.params && typeof req.params === 'object' ? req.params : {}) as Record<string, unknown>;

    // Standard MCP notifications require no `id` and emit no response; reject notifications with an `id` cleanly
    if (method.startsWith('notifications/')) {
      return isNotification ? null : errResp(id, -32601, `Notification "${method}" must not include a request id.`);
    }

    // Per JSON-RPC 2.0: a message without `id` is a notification — never execute side-effecting RPC requests or reply with `id: null`!
    if (isNotification) {
      return null;
    }

    try {
      switch (method) {
        case 'initialize': {
          const requestedVersion =
            typeof params.protocolVersion === 'string' && SUPPORTED_PROTOCOL_VERSIONS.has(params.protocolVersion.trim())
              ? params.protocolVersion.trim()
              : DEFAULT_PROTOCOL_VERSION;
          return okResp(id, {
            protocolVersion: requestedVersion,
            serverInfo,
            capabilities: MCP_CAPABILITIES,
            instructions,
          });
        }

        case 'ping':
          return okResp(id, {});

        case 'tools/list':
          return okResp(id, {
            tools: tools.map(describeMcpTool),
          });

        case 'tools/call': {
          const toolName = typeof params.name === 'string' ? params.name : '';
          if (!toolName) {
            return errResp(id, -32602, 'tools/call requires "name".');
          }
          if (
            params.arguments !== undefined &&
            (typeof params.arguments !== 'object' || params.arguments === null || Array.isArray(params.arguments))
          ) {
            return errResp(id, -32602, 'tools/call "arguments" must be a JSON object.');
          }
          // A tool this server does not list is unknown here, even when another Desk2D host offers it.
          const result: AgentToolResult = tools.some((t) => t.name === toolName)
            ? await executeAgentTool(sessionMgr, toolName, params.arguments ?? {}, hostIO)
            : {
                ok: false,
                mutated: false,
                summary: `Unknown tool "${toolName}".`,
                error: `Unknown tool "${toolName}". Call tools/list to see the tools of this server.`,
              };

          const payloadForText: Record<string, unknown> = {
            ok: result.ok,
            summary: result.summary,
            ...(result.mutated !== undefined ? { mutated: result.mutated } : {}),
            ...(result.error ? { error: result.error } : {}),
          };
          if (result.data) {
            const copy = { ...result.data };
            if (result.image && typeof copy.svg === 'string' && copy.svg.length > 16000) {
              copy.svgLength = copy.svg.length;
              delete copy.svg;
            }
            payloadForText.data = copy;
          }

          const content: Array<Record<string, unknown>> = [
            {
              type: 'text',
              text: JSON.stringify(payloadForText, null, 2),
            },
          ];
          if (result.image) {
            content.push({
              type: 'image',
              data: result.image.dataBase64,
              mimeType: result.image.mimeType,
            });
          }

          return okResp(id, {
            content,
            isError: !result.ok,
          });
        }

        case 'resources/list': {
          const sessions = sessionMgr.listSessionIds();
          const activeIds = sessions.length > 0 ? sessions : ['default'];
          const resources = activeIds.flatMap((sid) => [
            {
              uri: `free2dcad://session/${encodeURIComponent(sid)}/summary.json`,
              name: `Drawing Summary (${sid})`,
              description: 'Compact JSON summary of layers, entity counts, blocks, units, and bounding box.',
              mimeType: 'application/json',
            },
            {
              uri: `free2dcad://session/${encodeURIComponent(sid)}/preview.svg`,
              name: `Annotated SVG Preview (${sid})`,
              description: 'Annotated 2D vector preview with grid, axes, and scale bar.',
              mimeType: 'image/svg+xml',
            },
            {
              uri: `free2dcad://session/${encodeURIComponent(sid)}/document.f2d`,
              name: `Full Desk2D Project (${sid})`,
              description: 'Lossless Desk2D .f2d JSON project snapshot.',
              mimeType: 'application/json',
            },
          ]);
          return okResp(id, { resources });
        }

        case 'resources/read': {
          const uri = typeof params.uri === 'string' ? params.uri.trim() : '';
          const match = /^free2dcad:\/\/session\/([^/]+)\/(summary\.json|preview\.svg|document\.f2d)$/.exec(uri);
          if (!match) {
            return errResp(id, -32602, `Unknown resource URI "${uri}".`);
          }
          let sid: string;
          try {
            sid = decodeURIComponent(match[1]);
          } catch {
            return errResp(id, -32602, `Invalid percent-encoding in resource URI "${uri}".`);
          }
          const resourceKind = match[2];
          const session = sessionMgr.getExistingSession(sid);
          if (!session) {
            return errResp(id, -32602, `Session "${sid}" does not exist.`);
          }

          if (resourceKind === 'summary.json') {
            const summary = buildDocumentSummary(session.doc, {
              sessionId: session.id,
              undoCount: session.undoStack.length,
              redoCount: session.redoStack.length,
              lastSavedPath: session.lastSavedPath,
            });
            return okResp(id, {
              contents: [
                {
                  uri,
                  mimeType: 'application/json',
                  text: JSON.stringify(summary, null, 2),
                },
              ],
            });
          }

          if (resourceKind === 'preview.svg') {
            const rendered = renderAnnotatedSvgPreview(session.doc, {
              width: 960,
              height: 640,
              theme: 'dark',
              showGrid: true,
              showAxes: true,
              showScaleBar: true,
            });
            return okResp(id, {
              contents: [
                {
                  uri,
                  mimeType: 'image/svg+xml',
                  text: rendered.svg,
                },
              ],
            });
          }

          return okResp(id, {
            contents: [
              {
                uri,
                mimeType: 'application/json',
                text: serializeProject(session.doc),
              },
            ],
          });
        }

        case 'prompts/list':
          return okResp(id, { prompts: MCP_PROMPTS });

        case 'prompts/get': {
          const name = typeof params.name === 'string' ? params.name : '';
          const promptArgs = (params.arguments && typeof params.arguments === 'object'
            ? params.arguments
            : {}) as Record<string, unknown>;

          if (name === 'draw-floorplan') {
            const dims = typeof promptArgs.dimensions === 'string' ? promptArgs.dimensions : '8000x5000 mm';
            const reqs =
              typeof promptArgs.requirements === 'string'
                ? promptArgs.requirements
                : 'open studio with entrance door, windows, and workstation';
            return okResp(id, {
              description: 'Draft a structured 2D architectural floor plan in Desk2D.',
              messages: [
                {
                  role: 'user',
                  content: {
                    type: 'text',
                    text: [
                      `Create a clean 2D architectural floor plan (${dims}) for: ${reqs}.`,
                      'Follow this workflow:',
                      '1. Call cad_new_drawing (mm) and create layers A-WALL, A-DOOR, A-GLAZ, A-FURN, DIMENSIONS, TEXT.',
                      '2. Draft outer and interior walls with exact coordinates using cad_add_entities or cad_run_script.',
                      '3. Add door openings with swing arcs, window glazing lines, room labels, and overall linear dimensions.',
                      '4. Call cad_measure_and_check (mode="audit") and cad_render_preview (showGrid=true, showAxes=true) to verify geometry visually.',
                    ].join('\n'),
                  },
                },
              ],
            });
          }

          if (name === 'dimension-part') {
            const standard = typeof promptArgs.standard === 'string' ? promptArgs.standard : 'ISO metric (mm)';
            return okResp(id, {
              description: 'Inspect and dimension a 2D mechanical drawing.',
              messages: [
                {
                  role: 'user',
                  content: {
                    type: 'text',
                    text: [
                      `Inspect the active 2D drawing and add complete ${standard} engineering dimensions.`,
                      '1. Call cad_inspect_summary and cad_query_entities to read key circles, arcs, and outer extents.',
                      '2. Place overall linear dimensions and diameter/radius dimensions on layer DIMENSIONS without overlapping part geometry.',
                      '3. Call cad_render_preview (showEntityIds=false) to verify readability.',
                    ].join('\n'),
                  },
                },
              ],
            });
          }

          if (name === 'audit-drawing') {
            return okResp(id, {
              description: 'Audit and visually check the current 2D CAD drawing.',
              messages: [
                {
                  role: 'user',
                  content: {
                    type: 'text',
                    text: [
                      'Run a complete QA audit on the active Free2dCad drawing:',
                      '1. Call cad_inspect_summary to review layers, blocks, units, and extents.',
                      '2. Call cad_measure_and_check with mode="audit" (fix=false first), mode="overkill" (apply=false first), and mode="count".',
                      '3. Call cad_render_preview with showGrid=true, showAxes=true, showEntityIds=true.',
                      '4. Report findings and ask before applying destructive cleanups.',
                    ].join('\n'),
                  },
                },
              ],
            });
          }

          if (name === 'laser-ready-folder' || name === 'dimension-folder') {
            const folder = typeof promptArgs.folder === 'string' && promptArgs.folder.trim() ? promptArgs.folder.trim() : '<folder path>';
            const laser = name === 'laser-ready-folder';
            return okResp(id, {
              description: laser ? 'Make a folder of drawings laser-ready.' : 'Dimension a folder of drawings.',
              messages: [
                {
                  role: 'user',
                  content: {
                    type: 'text',
                    text: [
                      laser
                        ? `Make all drawings in "${folder}" ready for laser cutting.`
                        : `Add production dimensions to all drawings in "${folder}".`,
                      `1. Call cad_list_files (dir="${folder}") and tell me how many drawings you found.`,
                      laser
                        ? '2. Call cad_batch once with steps [{ "tool": "cad_laser_cleanup" }] and output { "format": "dxf", "suffix": "_laser" }.'
                        : '2. Call cad_batch once with steps [{ "tool": "cad_create_working_drawing" }] and output { "format": "dxf", "suffix": "_sheet", "alsoPdf": true } for complete sheets, or use cad_auto_dimension alone for dimensions only.',
                      '3. Never replace the original files. Report where the results are, which files failed, and which have warnings I should check (for example open contours).',
                    ].join('\n'),
                  },
                },
              ],
            });
          }

          if (name === 'draw-from-image') {
            const image = typeof promptArgs.image === 'string' && promptArgs.image.trim() ? promptArgs.image.trim() : 'the attached image';
            const size = typeof promptArgs.size === 'string' && promptArgs.size.trim() ? promptArgs.size.trim() : '';
            return okResp(id, {
              description: 'Draw the part in an image as 2D geometry.',
              messages: [
                {
                  role: 'user',
                  content: {
                    type: 'text',
                    text: [
                      `Draw the part shown in ${image} in Desk2D. I add the dimensions myself afterwards.`,
                      size ? `Known size: ${size}.` : 'No size is given: estimate the proportions, use millimetres, and tell me which size you assumed.',
                      '1. Look at the image and list the outline, holes, slots and radii you see.',
                      '2. Call cad_new_drawing (mm), then draw the outline as closed polylines and the holes as circles with cad_add_entities.',
                      '3. Call cad_render_preview, compare it with the image, and correct what differs.',
                      '4. Leave the drawing open in Desk2D and do not add dimensions.',
                    ].join('\n'),
                  },
                },
              ],
            });
          }

          return errResp(id, -32602, `Unknown prompt "${name}".`);
        }

        default:
          return errResp(id, -32601, `Method not found: "${method}".`);
      }
    } catch (err) {
      return errResp(id, -32603, err instanceof Error ? err.message : String(err));
    }
  }

  return async function handleMcpMessage(
    msg: unknown,
  ): Promise<JsonRpcResponse | JsonRpcResponse[] | null> {
    if (Array.isArray(msg)) {
      if (msg.length === 0) {
        return errResp(null, -32600, 'Invalid JSON-RPC batch (empty array).');
      }
      if (msg.length > 64) {
        return errResp(null, -32600, 'JSON-RPC batch exceeds maximum 64 requests.');
      }
      const results: JsonRpcResponse[] = [];
      for (const item of msg) {
        const res = await handleSingle(item);
        if (res !== null) results.push(res);
      }
      return results.length > 0 ? results : null;
    }
    return handleSingle(msg);
  };
}
