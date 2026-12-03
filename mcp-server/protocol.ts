import {
  AGENT_TOOLS,
  AgentHostIO,
  AgentSessionManager,
  buildDocumentSummary,
  executeAgentTool,
  renderAnnotatedSvgPreview,
} from '../src/libs/agent/index';
import { serializeProject } from '../src/libs/export/projectIO';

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

const SUPPORTED_PROTOCOL_VERSIONS = new Set(['2024-11-05', '2025-03-26', '2025-06-18']);
const DEFAULT_PROTOCOL_VERSION = '2025-03-26';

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
  serverMeta?: { name?: string; version?: string },
) {
  const serverInfo = {
    name: serverMeta?.name ?? 'free2dcad-mcp',
    version: serverMeta?.version ?? '3.0.0',
  };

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
            capabilities: {
              tools: { listChanged: false },
              resources: { subscribe: false, listChanged: false },
              prompts: { listChanged: false },
            },
            instructions:
              'Free2dCad 2D CAD MCP Server. Start by inspecting the active drawing with cad_inspect_summary or creating one with cad_new_drawing. Use cad_add_entities, cad_run_script, or cad_run_lisp for drafting, then visually verify with cad_render_preview.',
          });
        }

        case 'ping':
          return okResp(id, {});

        case 'tools/list':
          return okResp(id, {
            tools: AGENT_TOOLS.map((t) => ({
              name: t.name,
              description: t.description,
              inputSchema: t.inputSchema,
            })),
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
          const result = await executeAgentTool(sessionMgr, toolName, params.arguments ?? {}, hostIO);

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
              name: `Full Free2dCad Project (${sid})`,
              description: 'Lossless Free2dCad .f2d JSON project snapshot.',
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
              description: 'Draft a structured 2D architectural floor plan in Free2dCad.',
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
