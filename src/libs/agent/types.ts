import { BBox } from '@geom/index';
import { CadDocument, CameraState } from '@core/index';

export type AgentToolName =
  | 'cad_new_drawing'
  | 'cad_open'
  | 'cad_save_or_export'
  | 'cad_undo_redo'
  | 'cad_run_script'
  | 'cad_run_lisp'
  | 'cad_add_entities'
  | 'cad_modify_entities'
  | 'cad_manage_layers_blocks'
  | 'cad_inspect_summary'
  | 'cad_query_entities'
  | 'cad_measure_and_check'
  | 'cad_render_preview'
  | 'cad_get_ui_context';

export interface AgentToolDefinition {
  name: AgentToolName;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface AgentToolImageContent {
  mimeType: 'image/svg+xml' | 'image/png';
  dataBase64: string;
  alt?: string;
}

export interface AgentToolResult {
  ok: boolean;
  summary: string;
  data?: Record<string, unknown>;
  /** Optional visual artifact returned by `cad_render_preview` */
  image?: AgentToolImageContent;
  /** True when the active session document mutated during this call */
  mutated?: boolean;
  /** Optional error message when `ok === false` */
  error?: string;
}

export interface AgentUiContext {
  connected: boolean;
  documentName?: string;
  currentLayer?: string;
  activeSpace?: string;
  selectedIds: string[];
  camera?: CameraState | null;
  visibleBBox?: BBox | null;
  units?: string;
  mutationBlockReason?: string | null;
  updatedAt?: string;
}

/**
 * Optional host I/O adapter supplied by Node.js hosts (MCP server / CLI).
 * Browser runtime omits filesystem methods so `src/libs/agent/` stays 100% browser-compatible.
 */
export interface AgentHostIO {
  /** Read a UTF-8 text file within the host workspace sandbox */
  readTextFile?: (filePath: string) => Promise<{ content: string; resolvedPath: string }>;
  /** Read a binary file within the host workspace sandbox */
  readBinaryFile?: (filePath: string) => Promise<{ bytes: Uint8Array; resolvedPath: string }>;
  /** Write a UTF-8 text file within the host workspace sandbox */
  writeTextFile?: (filePath: string, content: string) => Promise<{ resolvedPath: string; bytesWritten: number }>;
  /** Write a binary file within the host workspace sandbox */
  writeBinaryFile?: (filePath: string, bytes: Uint8Array) => Promise<{ resolvedPath: string; bytesWritten: number }>;
  /** Optional headless SVG -> PNG rasterizer (e.g. local Chromium/Edge on Windows) */
  rasterizeSvgToPng?: (svg: string, width: number, height: number) => Promise<Uint8Array | null>;
  /** Optional custom directory containing `libredwg-web.wasm` in Node.js hosts */
  dwgWasmDir?: string;
  /** Optional hook called whenever a tool mutates the active document (for Live Co-pilot Bridge) */
  onDocumentMutated?: (sessionId: string, doc: CadDocument, summary: string) => void | Promise<void>;
  /** Optional provider of live UI context from a connected browser window or built-in AI panel */
  getUiContext?: () => AgentUiContext | null;
  /** Optional host guard that blocks mutating tools when UI editing modes (TRACE/BEDIT/Paper Space) are active */
  getMutationBlockReason?: (sessionId: string) => string | null;
}

export const FORBIDDEN_OBJECT_KEYS = new Set<string>(['__proto__', 'constructor', 'prototype']);

export function isForbiddenObjectKey(key: string): boolean {
  return FORBIDDEN_OBJECT_KEYS.has(key) || key in Object.prototype;
}

const POINT_SCHEMA = {
  type: 'object',
  properties: {
    x: { type: 'number', description: 'X coordinate in drawing units' },
    y: { type: 'number', description: 'Y coordinate in drawing units' },
  },
  required: ['x', 'y'],
};

const BBOX_SCHEMA = {
  type: 'object',
  properties: {
    minX: { type: 'number' },
    minY: { type: 'number' },
    maxX: { type: 'number' },
    maxY: { type: 'number' },
  },
  required: ['minX', 'minY', 'maxX', 'maxY'],
};

export const AGENT_TOOLS: readonly AgentToolDefinition[] = [
  {
    name: 'cad_new_drawing',
    description:
      'Create a fresh 2D CAD drawing in the current (or named) session. Supports blank drawings in mm/cm/m/in/ft or built-in sample templates (floorplan, flange).',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'Optional session ID (defaults to "default").' },
        name: { type: 'string', description: 'Drawing name, e.g. "Bracket_RevA".' },
        units: {
          type: 'string',
          enum: ['mm', 'cm', 'm', 'in', 'ft'],
          description: 'Drawing units (default "mm"; built-in templates floorplan/flange are metric "mm" only).',
        },
        template: {
          type: 'string',
          enum: ['blank', 'floorplan', 'flange'],
          description: 'Starter template (default "blank").',
        },
      },
    },
  },
  {
    name: 'cad_open',
    description:
      'Open an existing 2D CAD drawing (.f2d, .dxf, .dwg, or .pdf) from a workspace file path (when host file access is enabled) or inline text/base64 content.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'Optional session ID (defaults to "default").' },
        path: { type: 'string', description: 'Workspace-relative or sandboxed path to .f2d/.dxf/.dwg/.pdf file.' },
        content: {
          type: 'string',
          description: 'Inline file content (UTF-8 JSON/DXF text, or base64 for binary .dwg/.pdf).',
        },
        encoding: { type: 'string', enum: ['utf8', 'base64'], description: 'Encoding for inline content.' },
        format: { type: 'string', enum: ['f2d', 'dxf', 'dwg', 'pdf'], description: 'Format override when opening inline content.' },
        name: { type: 'string', description: 'Optional display name when loading inline content.' },
      },
    },
  },
  {
    name: 'cad_save_or_export',
    description:
      'Save or export the current 2D CAD drawing to .f2d (lossless project JSON), .dxf, .dwg, .svg, or .pdf. Can write to a workspace path and/or return inline content.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        format: { type: 'string', enum: ['f2d', 'dxf', 'dwg', 'svg', 'pdf'], description: 'Output format.' },
        path: { type: 'string', description: 'Optional workspace output file path.' },
        returnInline: {
          type: 'boolean',
          description: 'If true (or when no path is given), returns text (f2d/dxf/svg) or base64 (dwg/pdf) inline.',
        },
        theme: { type: 'string', enum: ['light', 'dark'], description: 'SVG export theme (default "light").' },
        monochrome: { type: 'boolean', description: 'SVG/PDF monochrome output.' },
        layoutId: { type: 'string', description: 'Optional Paper Space layout ID for PDF export.' },
      },
      required: ['format'],
    },
  },
  {
    name: 'cad_undo_redo',
    description: 'Undo or redo 1 or more recent drawing changes in the current CAD session.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        action: { type: 'string', enum: ['undo', 'redo'] },
        steps: { type: 'integer', minimum: 1, maximum: 50, description: 'Number of steps (default 1).' },
      },
      required: ['action'],
    },
  },
  {
    name: 'cad_run_script',
    description:
      'Execute a 2D CAD .scr batch script (e.g. LINE, PLINE, RECTANG, CIRCLE, ARC, FILLET, OFFSET, TRIM, EXTEND, ARRAY, HATCH, DIMLINEAR, TEXT, LAYER) against the active drawing.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        script: { type: 'string', description: 'Multi-line .scr command script.' },
      },
      required: ['script'],
    },
  },
  {
    name: 'cad_run_lisp',
    description:
      'Execute sandboxed 2D CAD LISP (.lsp) code for parametric or procedural drafting (defun, setq, repeat, foreach, command, entmake, entget, ssget, polar, inters).',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        code: { type: 'string', description: 'CAD LISP S-expression code.' },
      },
      required: ['code'],
    },
  },
  {
    name: 'cad_add_entities',
    description:
      'Add one or more validated 2D CAD entities directly (line, rect, polyline, circle, arc, ellipse, spline, point, text, mtext, dimension, hatch, leader, insert). Angles are specified in degrees.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        autoCreateLayers: {
          type: 'boolean',
          description: 'If true, automatically create referenced layers that do not yet exist (default false).',
        },
        entities: {
          type: 'array',
          minItems: 1,
          maxItems: 500,
          items: {
            type: 'object',
            properties: {
              type: {
                type: 'string',
                enum: [
                  'line',
                  'rect',
                  'polyline',
                  'circle',
                  'arc',
                  'ellipse',
                  'spline',
                  'point',
                  'text',
                  'mtext',
                  'dimension',
                  'hatch',
                  'leader',
                  'insert',
                ],
              },
              layer: { type: 'string' },
              color: { type: 'string', description: 'Hex color (e.g. "#38bdf8") or "BYLAYER".' },
              linetype: { type: 'string' },
              lineweight: { type: 'number' },
              ltscale: { type: 'number' },
              transparency: { type: 'number', minimum: 0, maximum: 0.9 },
              p1: POINT_SCHEMA,
              p2: POINT_SCHEMA,
              p3: POINT_SCHEMA,
              x: { type: 'number' },
              y: { type: 'number' },
              width: { type: 'number' },
              height: { type: 'number' },
              vertices: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    x: { type: 'number' },
                    y: { type: 'number' },
                    bulge: { type: 'number' },
                  },
                  required: ['x', 'y'],
                },
              },
              closed: { type: 'boolean' },
              center: POINT_SCHEMA,
              radius: { type: 'number' },
              rx: { type: 'number' },
              ry: { type: 'number' },
              startAngleDeg: { type: 'number' },
              endAngleDeg: { type: 'number' },
              clockwise: { type: 'boolean' },
              rotationDeg: { type: 'number' },
              points: { type: 'array', items: POINT_SCHEMA },
              mode: { type: 'string', enum: ['fit', 'cv'] },
              degree: { type: 'integer', minimum: 1, maximum: 5 },
              position: POINT_SCHEMA,
              text: { type: 'string' },
              align: { type: 'string', enum: ['left', 'center', 'right'] },
              styleName: { type: 'string' },
              lineSpacing: { type: 'number' },
              dimType: {
                type: 'string',
                enum: ['linear', 'aligned', 'angular', 'radius', 'diameter', 'ordinate', 'arcLength', 'jogged'],
              },
              textPos: POINT_SCHEMA,
              linearDir: { type: 'string', enum: ['auto', 'horizontal', 'vertical'] },
              textOverride: { type: 'string' },
              loops: {
                type: 'array',
                items: { type: 'array', items: POINT_SCHEMA },
              },
              pattern: { type: 'string' },
              scale: { type: 'number' },
              angleDeg: { type: 'number' },
              solidOpacity: { type: 'number' },
              textHeight: { type: 'number' },
              arrowSize: { type: 'number' },
              blockName: { type: 'string' },
              scaleX: { type: 'number' },
              scaleY: { type: 'number' },
              attributes: { type: 'object', additionalProperties: { type: 'string' } },
            },
            required: ['type'],
          },
        },
      },
      required: ['entities'],
    },
  },
  {
    name: 'cad_modify_entities',
    description:
      'Modify existing 2D entities by ID: move, rotate (degrees), scale, mirror, explode, update properties (layer/color/linetype/lineweight/visible/text/height), or delete. Respects locked layers.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        ids: { type: 'array', items: { type: 'string' }, minItems: 1 },
        action: {
          type: 'string',
          enum: ['move', 'rotate', 'scale', 'mirror', 'set_properties', 'delete', 'explode'],
        },
        copy: { type: 'boolean', description: 'For move/rotate/scale/mirror: keep originals and add transformed copies.' },
        dx: { type: 'number' },
        dy: { type: 'number' },
        center: POINT_SCHEMA,
        angleDeg: { type: 'number' },
        factor: { type: 'number' },
        axisP1: POINT_SCHEMA,
        axisP2: POINT_SCHEMA,
        properties: {
          type: 'object',
          properties: {
            layer: { type: 'string' },
            color: { type: 'string' },
            linetype: { type: 'string' },
            lineweight: { type: 'number' },
            ltscale: { type: 'number' },
            visible: { type: 'boolean' },
            transparency: { type: 'number', minimum: 0, maximum: 0.9 },
            text: { type: 'string' },
            height: { type: 'number' },
          },
        },
      },
      required: ['ids', 'action'],
    },
  },
  {
    name: 'cad_manage_layers_blocks',
    description:
      'Manage drawing layers, reusable blocks, units, dimension style defaults, and purge unused layers/blocks.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        action: {
          type: 'string',
          enum: [
            'add_layer',
            'update_layer',
            'delete_layer',
            'set_current_layer',
            'create_block',
            'delete_block',
            'purge',
            'set_units',
            'update_dimstyle',
          ],
        },
        layerName: { type: 'string' },
        color: { type: 'string' },
        linetype: { type: 'string' },
        lineweight: { type: 'number' },
        visible: { type: 'boolean' },
        frozen: { type: 'boolean' },
        locked: { type: 'boolean' },
        printable: { type: 'boolean' },
        description: { type: 'string' },
        blockName: { type: 'string' },
        basePoint: POINT_SCHEMA,
        entityIds: { type: 'array', items: { type: 'string' }, description: 'Entity IDs to capture into a new block.' },
        removeOriginals: { type: 'boolean', description: 'When creating a block, replace originals with an INSERT.' },
        overwrite: { type: 'boolean', description: 'When creating a block, allow redefining an existing block name (default false).' },
        units: { type: 'string', enum: ['mm', 'cm', 'm', 'in', 'ft'] },
        dimStyle: {
          type: 'object',
          properties: {
            textHeight: { type: 'number' },
            arrowSize: { type: 'number' },
            extOffset: { type: 'number' },
            extExtend: { type: 'number' },
            precision: { type: 'integer', minimum: 0, maximum: 8 },
            unitSuffix: { type: 'string' },
            scale: { type: 'number' },
            tickStyle: { type: 'string', enum: ['arrow', 'archtick', 'dot'] },
          },
        },
      },
      required: ['action'],
    },
  },
  {
    name: 'cad_inspect_summary',
    description:
      'Return a compact, token-efficient summary of the current drawing: units, entity counts by type, layer list with counts and flags, block definitions, overall bounding box, layouts, and audit status.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
      },
    },
  },
  {
    name: 'cad_query_entities',
    description:
      'Query and paginate entities in the current drawing filtered by layer, type, IDs, bounding box, text substring, or block name. Returns compact geometry, bounding boxes, and metrics.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        layer: { type: 'string' },
        type: { type: 'string' },
        ids: { type: 'array', items: { type: 'string' } },
        bbox: BBOX_SCHEMA,
        textContains: { type: 'string' },
        blockName: { type: 'string' },
        includeHidden: { type: 'boolean', description: 'Default true.' },
        limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Default 50.' },
        offset: { type: 'integer', minimum: 0, description: 'Default 0.' },
      },
    },
  },
  {
    name: 'cad_measure_and_check',
    description:
      'Measure geometry or run QA checks: distance (between points or entities), area/perimeter, exact 2D intersections, drawing audit/repair, overkill duplicate cleanup, object count, or drawing compare.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        mode: {
          type: 'string',
          enum: ['distance', 'area', 'intersections', 'audit', 'overkill', 'count', 'compare', 'pre_export_audit', 'nl_batch', 'markup_assist'],
        },
        instruction: { type: 'string', description: 'For nl_batch mode: natural-language batch command (e.g. "move all circles on layer HOLES to layer CNC").' },
        notes: { type: 'array', items: { type: 'object' }, description: 'For markup_assist mode: array of { position: {x,y}, text, kind? } notes.' },
        p1: POINT_SCHEMA,
        p2: POINT_SCHEMA,
        entityId: { type: 'string' },
        entityId1: { type: 'string' },
        entityId2: { type: 'string' },
        points: { type: 'array', items: POINT_SCHEMA },
        fix: { type: 'boolean', description: 'For audit mode: repair detected issues.' },
        apply: { type: 'boolean', description: 'For overkill mode: apply cleanup to the drawing.' },
        tolerance: { type: 'number', description: 'Tolerance for overkill (default 1e-3) or compare (default 1e-6).' },
        otherSessionId: { type: 'string', description: 'For compare mode: another active session ID.' },
        otherPath: { type: 'string', description: 'For compare mode: workspace file path to compare against.' },
        otherContent: { type: 'string', description: 'For compare mode: inline .f2d or .dxf text to compare against.' },
        otherFormat: { type: 'string', enum: ['f2d', 'dxf'] },
      },
      required: ['mode'],
    },
  },
  {
    name: 'cad_render_preview',
    description:
      'Render a visual 2D preview (SVG or optional PNG) of the current drawing with optional coordinate grid, axis ticks, scale bar, custom crop bbox, and entity #ID badges for visual inspection.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        width: { type: 'integer', minimum: 160, maximum: 2400, description: 'Preview width in pixels (default 960).' },
        height: { type: 'integer', minimum: 160, maximum: 2400, description: 'Preview height in pixels (default 640).' },
        theme: { type: 'string', enum: ['dark', 'light'], description: 'Default "dark".' },
        monochrome: { type: 'boolean', description: 'Default false.' },
        showGrid: { type: 'boolean', description: 'Overlay adaptive coordinate grid (default true).' },
        showAxes: { type: 'boolean', description: 'Overlay X/Y axes and numeric coordinate ticks (default true).' },
        showScaleBar: { type: 'boolean', description: 'Overlay drawing-unit scale bar (default true).' },
        showEntityIds: { type: 'boolean', description: 'Overlay entity #id labels at entity anchors (default false).' },
        bbox: BBOX_SCHEMA,
        format: { type: 'string', enum: ['svg', 'png'], description: 'Default "svg". Falls back to SVG if PNG rasterizer is unavailable.' },
      },
    },
  },
  {
    name: 'cad_get_ui_context',
    description:
      'Get live context from the open Free2dCad user interface (selected entity IDs, active layer, camera/visible bounds, active space) for session "default" when running inside the app or connected via the Live Co-pilot Bridge. Named sessions always return headless session state.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
      },
    },
  },
];

export interface OpenAiToolSchema {
  type: 'function';
  function: {
    name: AgentToolName;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface ToOpenAiToolsOptions {
  filterNames?: readonly AgentToolName[];
  /** When true (built-in AI Chat), omit multi-session parameters (`sessionId`, `otherSessionId`) so the model always targets the active tab. */
  omitSessionId?: boolean;
}

export function toOpenAiTools(
  filterOrOptions?: readonly AgentToolName[] | ToOpenAiToolsOptions,
): OpenAiToolSchema[] {
  const opts: ToOpenAiToolsOptions = Array.isArray(filterOrOptions)
    ? { filterNames: filterOrOptions as readonly AgentToolName[] }
    : ((filterOrOptions as ToOpenAiToolsOptions | undefined) ?? {});
  const allowed = opts.filterNames ? new Set(opts.filterNames) : null;
  return AGENT_TOOLS.filter((t) => !allowed || allowed.has(t.name)).map((t) => {
    let parameters = t.inputSchema;
    if (opts.omitSessionId && parameters && typeof parameters === 'object' && 'properties' in parameters) {
      const rawProps = (parameters as { properties?: Record<string, unknown> }).properties;
      if (rawProps && ('sessionId' in rawProps || 'otherSessionId' in rawProps)) {
        const filteredProps: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(rawProps)) {
          if (k === 'sessionId' || k === 'otherSessionId') continue;
          filteredProps[k] = v;
        }
        parameters = { ...parameters, properties: filteredProps };
      }
    }
    return {
      type: 'function' as const,
      function: {
        name: t.name,
        description: t.description,
        parameters,
      },
    };
  });
}
