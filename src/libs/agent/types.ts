import { BBox } from '@geom/index';
import { CadDocument, CameraState } from '@core/index';
import { draftingStandards, origins } from '@core/drawingReview';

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
  | 'cad_get_ui_context'
  | 'cad_list_files'
  | 'cad_laser_cleanup'
  | 'cad_auto_dimension'
  | 'cad_create_working_drawing'
  | 'cad_check_drawing'
  | 'cad_batch'
  | 'cad_close_drawing'
  | 'cad_app_window'
  | 'cad_commands' | 'cad_start_command' | 'cad_nest' | 'cad_split_parts' | 'cad_attach_window';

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
  writeTextFile?: (
    filePath: string,
    content: string,
    options?: AgentHostWriteOptions,
  ) => Promise<{ resolvedPath: string; bytesWritten: number }>;
  /** Write a binary file within the host workspace sandbox */
  writeBinaryFile?: (
    filePath: string,
    bytes: Uint8Array,
    options?: AgentHostWriteOptions,
  ) => Promise<{ resolvedPath: string; bytesWritten: number }>;
  /** List the CAD-readable files of a folder (hosts with file access) */
  listDirectory?: (dirPath: string, options: { recursive: boolean }) => Promise<AgentDirectoryListing>;
  /**
   * The full path the host uses for `path` (relative paths start at its folder limit, `.` and `..`
   * resolved), so two spellings of one folder compare equal. Rejects a path the host would refuse.
   */
  resolvePath?: (path: string) => Promise<string>;
  /**
   * Where `path` really leads, with folder links (junctions, symbolic links) resolved, also for a folder
   * that is not made yet: two differently named ways into one folder give the same text.
   */
  realPath?: (path: string) => Promise<string>;
  /** Show / hide the application window the agent works in (desktop app only) */
  appWindow?: (action: 'show' | 'hide' | 'status') => Promise<{ visible: boolean; available: boolean }>;
  /** Close the drawing the agent works in (desktop app: its tab). Resolves `closed: false` with a reason when refused. */
  closeDrawing?: (sessionId: string, options: { discardChanges: boolean }) => Promise<{ closed: boolean; reason?: string }>;
  /** Called once per finished file of a `cad_batch` run so a visible host can show progress */
  onBatchProgress?: (info: AgentBatchProgress) => void | Promise<void>;
  /** True once the AI app said it no longer waits for the running tool call (it timed out or was stopped) */
  isCancelled?: () => boolean;
  /** Optional headless SVG -> PNG rasterizer (e.g. local Chromium/Edge on Windows) */
  rasterizeSvgToPng?: (svg: string, width: number, height: number) => Promise<Uint8Array | null>;
  /** Optional custom directory containing `libredwg-web.wasm` in Node.js hosts */
  dwgWasmDir?: string;
  /** Optional hook called whenever a tool mutates the active document (for Live Co-pilot Bridge) */
  onDocumentMutated?: (sessionId: string, doc: CadDocument, summary: string) => void | Promise<void>;
  /** Request a confirmed interactive hand-off in a visible desktop window. */
  startCommand?: (name: string) => Promise<void>;
  guideCommand?: (name: string, mode: 'point' | 'prepare' | 'demo') => Promise<string>;
  draftingProfile?: import('./agentPreferences').DraftProfile;
  /** Optional provider of live UI context from a connected browser window or built-in AI panel */
  getUiContext?: () => AgentUiContext | null;
  /** Optional host guard that blocks mutating tools when UI editing modes (TRACE/BEDIT/Paper Space) are active */
  getMutationBlockReason?: (sessionId: string) => string | null;
  /** The host refuses every file write (a read-only connection): tools that only make files say so at once. */
  readOnly?: boolean;
}

export interface AgentHostWriteOptions {
  /**
   * Replace an existing file. Hosts that protect originals (the desktop app) refuse to replace a file
   * unless this is true; the sandboxed Node host keeps its own rules.
   */
  overwrite?: boolean;
}

export interface AgentDirectoryEntry {
  path: string;
  name: string;
  isDir: boolean;
  size: number;
  modifiedMs?: number;
}

export interface AgentDirectoryListing {
  path: string;
  entries: AgentDirectoryEntry[];
  truncated: boolean;
  /** Folders or entries below `path` that could not be read (no access, …): the listing misses what is in them. */
  unreadable?: string[];
  /** Links (symbolic links, junctions) below `path` that were not followed: what they lead to is not listed. */
  skippedLinks?: number;
}

export interface AgentBatchProgress {
  index: number;
  total: number;
  file: string;
  ok: boolean;
  summary: string;
  /** The processed drawing (after all steps) — absent when the file failed to open. */
  doc?: CadDocument;
}

export const FORBIDDEN_OBJECT_KEYS = new Set<string>(['__proto__', 'constructor', 'prototype']);

export function isForbiddenObjectKey(key: string): boolean {
  return FORBIDDEN_OBJECT_KEYS.has(key) || key in Object.prototype;
}

const POINT_SCHEMA = {
  anyOf: [
    { type: 'object', properties: { x: { type: 'number' }, y: { type: 'number' } }, required: ['x', 'y'] },
    { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 },
  ],
  description: 'Point in drawing units, {x,y} or [x,y].',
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
      'Open an existing 2D CAD drawing (.f2d, .dxf, .dwg, .svg, or .pdf) from a file path (when host file access is enabled) or inline text/base64 content.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'Optional session ID (defaults to "default").' },
        path: { type: 'string', description: 'Path to a .f2d/.dxf/.dwg/.svg/.pdf file: a full path in the desktop app, a workspace-relative path in the sandboxed server.' },
        content: {
          type: 'string',
          description: 'Inline file content (UTF-8 JSON/DXF text, or base64 for binary .dwg/.pdf).',
        },
        encoding: { type: 'string', enum: ['utf8', 'base64'], description: 'Encoding for inline content.' },
        format: { type: 'string', enum: ['f2d', 'dxf', 'dwg', 'svg', 'pdf'], description: 'Format override when opening inline content.' },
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
        overwrite: {
          type: 'boolean',
          description:
            'Replace an existing file at "path". Default false: the desktop app then refuses to touch an existing file, so originals stay safe. Pass true only when the user asked to replace the file.',
        },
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
        useSelection: { type: 'boolean', description: 'Use the current window selection as PICKFIRST. Fails when empty.' },
        preview: { type: 'boolean', description: 'Test on a copy, do not commit.' },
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
      'Draw a batch of editable CAD entities. For illustrations use type paths for many strokes per layer, plus circle, rect, text etc. Angles in degrees.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        autoCreateLayers: {
          type: 'boolean',
          description: 'If true, automatically create referenced layers that do not yet exist (default false).',
        },
        preview: { type: 'boolean', description: 'In a paired Desk2D window, return a full PNG with this edit for visual inspection.' },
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
                  'paths',
                  'truss',
                  'facades',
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
              lineweight: { type: 'number', description: 'mm, or -1 BYLAYER, -2 BYBLOCK, -3 DEFAULT.' },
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
              paths: {
                type: 'array', minItems: 1, maxItems: 500,
                items: { type: 'array', items: { type: 'number' }, minItems: 4, maxItems: 2000 },
                description: 'For type paths, one flat [x1,y1,x2,y2,...] per stroke. Two points make a line. Repeat first point to close a polygon. All strokes share layer and color.',
              },
              levels: { type: 'array', minItems: 2, maxItems: 40, items: { type: 'array', minItems: 2, maxItems: 2, items: { type: 'number' } },
                description: 'For truss: rising [y,halfWidth] pairs around x (default 0). Adds cross-bracing and horizontal members.' },
              arch: { type: 'boolean', description: 'For truss: leave a curved opening between the two bottom supports.' },
              buildings: { type: 'array', minItems: 1, maxItems: 40, items: { type: 'array', minItems: 3, maxItems: 3, items: { type: 'number' } },
                description: 'For facades: [left,width,height] rows above baseline y (default 0). Includes fitted windows.' },
              heights: { type: 'array', minItems: 1, maxItems: 40, items: { type: 'number', exclusiveMinimum: 0 },
                description: 'For facades: instead of buildings, give x, width and heights. Draws a row to the right from x, with automatic spacing and windows.' },
              mirrorX: { type: 'number', description: 'For paths, truss or facades, also draw the reflected strokes across the vertical line x=mirrorX.' },
              repeat: {
                type: 'object', required: ['count'],
                description: 'For paths, repeat the group by dx,dy before mirroring. Count includes the original. Limit 500 total entities.',
                properties: { count: { type: 'integer', minimum: 1, maximum: 500 }, dx: { type: 'number' }, dy: { type: 'number' } },
              },
              dimType: {
                type: 'string',
                enum: ['linear', 'aligned', 'angular', 'radius', 'diameter', 'ordinate', 'arcLength', 'jogged', 'horizontal', 'vertical'],
                description: 'Always supply p1 and p2 as {x,y} or [x,y]. For width/height use horizontal/vertical or linear with linearDir. For diameter/radius use p1 at the center and p2 on the rim.',
              },
              textPos: POINT_SCHEMA,
              linearDir: { type: 'string', enum: ['auto', 'horizontal', 'vertical'] },
              ordinateAxis: { type: 'string', enum: ['x', 'y'] },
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
            lineweight: { type: 'number', description: 'mm, or -1 BYLAYER, -2 BYBLOCK, -3 DEFAULT.' },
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
      'Measure geometry or run QA checks: distance (between points or entities), area/perimeter, exact 2D intersections, drawing audit/repair, overkill duplicate cleanup, object count, drawing compare, or prepare_export for a combined pre-export cleanup preview.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        mode: {
          type: 'string',
          enum: ['distance', 'area', 'intersections', 'audit', 'overkill', 'count', 'compare', 'pre_export_audit', 'prepare_export', 'nl_batch', 'markup_assist'],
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
        apply: { type: 'boolean', description: 'For overkill or prepare_export, apply cleanup in one undo step. Preview prepare_export first without apply, then review remaining findings before exporting.' },
        join: { type: 'boolean', description: 'prepare_export only. Join matching same-layer line segments within 0.001 mm (default false).' },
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
        sheet: { type: 'boolean', description: 'Preview the working sheet, including paper annotations (desktop PNG only).' },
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
      'Get live context from the open Desk2D user interface (selected entity IDs, active layer, camera/visible bounds, active space) for session "default" when running inside the app or connected via the Live Co-pilot Bridge. Named sessions always return headless session state.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
      },
    },
  },
];

/**
 * Tools that exist only where an AI app drives the Desk2D desktop app itself (`desk2d --mcp`):
 * whole-folder work on the user's disk, production clean-up, and control of the app window.
 * The built-in AI chat and the Node MCP server keep the classic {@link AGENT_TOOLS}.
 */
const scopeFields = {
  ids: { type: 'array', items: { type: 'string' }, minItems: 1, description: 'Explicit source entity IDs. Default: whole model.' },
  useSelection: { type: 'boolean', description: 'Only the current selection. Never falls back to all.' },
};

export const DESKTOP_AGENT_TOOLS: readonly AgentToolDefinition[] = [
  {
    name: 'cad_commands',
    description: 'Find built-in CAD commands by name, alias, keyword or category. Returns syntax hints, routes and examples. Use cad_run_script for coordinates, cad_start_command for an interactive hand-off.',
    inputSchema: { type: 'object', properties: { query: { type: 'string' }, offset: { type: 'integer', minimum: 0 } } },
  },
  {
    name: 'cad_start_command',
    description: 'For help, use point to highlight a ribbon button, prepare to fill the command bar without executing, or demo for a guided demonstration. Default start requires user confirmation and manual completion.',
    inputSchema: { type: 'object', properties: { name: { type: 'string' }, mode: { type: 'string', enum: ['start', 'point', 'prepare', 'demo'] } }, required: ['name'] },
  },
  {
    name: 'cad_nest',
    description: 'Pack closed parts with holes onto sheets in drawing units. Preview by default. Set apply=true to add the layout beside the originals in one undo step. Check skipped and unplaced parts.',
    inputSchema: { type: 'object', properties: {
      ...scopeFields, sheetWidth: { type: 'number', exclusiveMinimum: 0 }, sheetHeight: { type: 'number', exclusiveMinimum: 0 },
      spacing: { type: 'number', minimum: 0 }, margin: { type: 'number', minimum: 0 },
      allowRotation: { type: 'boolean' }, apply: { type: 'boolean' },
    }, required: ['sheetWidth', 'sheetHeight'] },
  },
  {
    name: 'cad_split_parts',
    description: 'Detect individual parts, names, materials and quantities. Without outputDir only list parts. With outputDir write separate DXF drawings and optional CSV, never overwrite. Verify failed and skipped entries.',
    inputSchema: { type: 'object', properties: { ...scopeFields, outputDir: { type: 'string' }, bom: { type: 'boolean' } } },
  },
  {
    name: 'cad_attach_window',
    description: 'Connect this MCP session to an existing Desk2D drawing using the one-time pairing code from its AI panel. Only on explicit user request. A failed attachment must never redirect edits to another window.',
    inputSchema: { type: 'object', properties: { code: { type: 'string' } }, required: ['code'] },
  },
  {
    name: 'cad_list_files',
    description:
      'List the drawings in a folder on the user\'s computer (.dxf, .dwg, .f2d, .dwt, .pdf, .svg, .ai and reference images). Use it first when the user points at a folder of drawings ("clean all files in C:\\Jobs\\Laser"), then cad_batch for the work.',
    inputSchema: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: 'Full folder path, e.g. "C:\\Jobs\\Laser".' },
        recursive: { type: 'boolean', description: 'Include sub-folders (default false).' },
        extensions: {
          type: 'array',
          items: { type: 'string' },
          description: 'Only these extensions, e.g. ["dxf","dwg"]. Default: all CAD drawing formats.',
        },
      },
      required: ['dir'],
    },
  },
  {
    name: 'cad_laser_cleanup',
    description:
      'Use this whenever a drawing must be made ready for laser / plasma / waterjet cutting (also when the user does not name Desk2D), instead of editing the file yourself. Same engine as the LASERCLEAN command: removes title block and frame, texts, dimensions, bend lines, centre lines, thread and countersink symbols, hatches, construction lines, duplicates and zero-length debris, then joins the cut contours. Reports what was removed and whether open contours remain. With exportPath it also writes a cutter-ready DXF (one cut layer, one colour).',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        profile: {
          type: 'string',
          enum: ['standard', 'names-only'],
          description:
            '"standard" (default): all rules incl. geometry heuristics. "names-only": conservative — only layer/block names, object types and linetypes decide.',
        },
        rules: {
          type: 'object',
          description:
            'Switch single rules on/off: titleblock, text, dimension, bend, countersink, thread, centerline, hatch, construction, duplicates, tiny. Example: {"bend": false} keeps bend lines.',
          additionalProperties: { type: 'boolean' },
        },
        removeLayers: { type: 'string', description: 'Extra layer-name patterns to remove (comma separated, * wildcard).' },
        keepLayers: { type: 'string', description: 'Layers that hold cut geometry and must never be removed (comma separated, * wildcard).' },
        joinToleranceMm: { type: 'number', minimum: 0, maximum: 10, description: 'Largest endpoint gap (mm) closed when joining contours (default 0.001).' },
        apply: { type: 'boolean', description: 'Update the drawing with the cleaned result (default true). false = report only.' },
        exportPath: { type: 'string', description: 'Optional full path of the cutter-ready .dxf to write.' },
        dxfFormat: { type: 'string', enum: ['R12', 'R2000'], description: 'DXF version for exportPath (default from profile: R12 for "standard").' },
        cutLayer: { type: 'string', description: 'Layer name in the exported DXF (default "CUT").' },
        overwrite: { type: 'boolean', description: 'Replace an existing file at exportPath (default false).' },
      },
    },
  },
  {
    name: 'cad_auto_dimension',
    description:
      'Smart Dimension for one flat part in model space. Adds editable overall and round-hole dimensions. Inspect quality, warnings and the final preview. Other features, references and tolerances require review.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        layer: { type: 'string', description: 'Layer for the dimensions (default "DIMENSIONS", created when missing).' },
        strategy: { type: 'string', enum: ['auto', 'baseline', 'chain'], description: 'Hole positions from lower-left extents (baseline) or previous centre (chain). Auto chooses by spacing and count.' },
        planOnly: { type: 'boolean', description: 'Report the proposed additions and layout checks without changing the drawing.' },
        centerMarks: { type: 'boolean', description: 'Mark every dimensioned round hole on the CENTER layer, including grouped holes.' },
        symmetryAxes: { type: 'boolean', description: 'Draw verified horizontal and vertical part symmetry axes on CENTER.' },
        preview: { type: 'boolean', description: 'Request a full PNG after applying to a paired desktop window.' },
        overall: { type: 'boolean', description: 'Overall width and height (default true).' },
        holes: { type: 'boolean', description: 'Hole diameters (default true).' },
        holePositions: { type: 'boolean', description: 'Dimension chains through hole centres (default true).' },
        replaceExisting: { type: 'boolean', description: 'Remove the dimensions already in the drawing first (default false).' },
        precision: { type: 'integer', minimum: 0, maximum: 8, description: 'Decimal places in the drawing dimension style. Omit for existing style or active profile.' },
        textHeight: { type: 'number', exclusiveMinimum: 0, description: 'Dimension text height in drawing units (default: fitted to the part).' },
      },
    },
  },
  {
    name: 'cad_check_drawing',
    description: 'Read-only drafting checks. Optionally compare the model against a previous revision or suggest presentation settings from 1–10 selected local examples. Use only requested files inside the shared workspace. Review suggestions before use. No certification or automatic profile changes.',
    inputSchema:{type:'object',properties:{
      sessionId:{type:'string'}, standards:{type:'array',items:{type:'string',enum:draftingStandards}},
      previous:{type:'string',description:'Previous revision path (DXF, DWG or F2D).'},
      examples:{type:'array',minItems:1,maxItems:10,items:{type:'string'},description:'Example paths (DXF, DWG or F2D).'},
    }},
  },
  {
    name: 'cad_create_working_drawing',
    description: 'Create a scaled paper layout for one flat part in Model, including editable dimensions, frame, title, hole and detail tables. Inspect the sheet PNG and review warnings before exporting DXF or PDF. Use an explicitly requested local sheet profile. Never invent material or tolerance.',
    inputSchema: { type:'object', properties:{
      sessionId:{type:'string'}, profile:{type:'string',description:'Exact name saved under Annotate > Working Drawing.'},
      paper:{type:'string',enum:['auto','A4','A3','A2','A1','A0']},
      orientation:{type:'string',enum:['auto','portrait','landscape']},
      scale:{type:'number',description:'0 for Auto, or denominator N of 1:N.'},
      holeTable:{type:'string',enum:['auto','always','never']},
      strategy:{type:'string',enum:['auto','baseline','chain']},
      paperTextMm:{type:'number',enum:[2.5,3.5,5]}, precision:{type:'integer',minimum:0,maximum:8},
      company:{type:'string'},title:{type:'string'},revision:{type:'string'},drawingNumber:{type:'string'},
      datum:{type:'string',enum:origins,description:'Explicit table origin forces a hole table. Signed X/Y in drawing axes. Use centre for round stock.'},
      standards:{type:'array',items:{type:'string',enum:draftingStandards}},
      language:{type:'string',enum:['en','da']},borderMm:{type:'number',enum:[0.25,0.35,0.5]},
      layer:{type:'string'},tick:{type:'string',enum:['drawing','arrow','dot','archtick']},note:{type:'string',maxLength:64},
      material:{type:'string'}, tolerance:{type:'string'},
      planOnly:{type:'boolean',description:'Report the proposed sheet without editing or exporting.'},
      preview:{type:'boolean',description:'Request a sheet PNG after applying to a paired desktop window (default true).'},
    }},
  },
  {
    name: 'cad_batch',
    description:
      'Run the same steps on many drawing files in one call: open each file, run the steps, save the result to an output folder. This is the tool for "clean / prepare / dimension / convert all files in this folder" (also when the user does not name Desk2D) — do not write your own script for it. Originals are never changed unless output.overwrite is true and the output path equals the source. Returns one result row per file. One call works for about 40 seconds (AI apps stop waiting for a tool after a while): when files are left, the result says so and data.next holds the exact arguments for the next cad_batch call — call it again until nothing is left.',
    inputSchema: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: 'Folder with the source drawings (alternative to "files").' },
        recursive: { type: 'boolean', description: 'With "dir": include sub-folders (default false).' },
        extensions: { type: 'array', items: { type: 'string' }, description: 'With "dir": only these extensions (default ["dxf","dwg","f2d"]).' },
        files: { type: 'array', items: { type: 'string' }, maxItems: 500, description: 'Explicit full file paths (alternative to "dir").' },
        steps: {
          type: 'array',
          minItems: 1,
          maxItems: 12,
          description:
            'Tools to run on every file, in order. Allowed: cad_laser_cleanup, cad_auto_dimension, cad_create_working_drawing (last step), cad_measure_and_check (audit fix / overkill apply), cad_run_script, cad_run_lisp, cad_manage_layers_blocks, cad_modify_entities, cad_add_entities.',
          items: {
            type: 'object',
            properties: {
              tool: { type: 'string' },
              arguments: { type: 'object' },
            },
            required: ['tool'],
          },
        },
        output: {
          type: 'object',
          properties: {
            dir: { type: 'string', description: 'Output folder (default: "<source folder>\\desk2d-output").' },
            alsoPdf: { type: 'boolean', description: 'Export matching PDFs with working drawing DXFs in the same folder.' },
            format: { type: 'string', enum: ['dxf', 'dwg', 'f2d', 'svg', 'pdf'], description: 'Output format (default "dxf"). After a cad_laser_cleanup step, "dxf" is the cutter-ready DXF (one cut layer).' },
            suffix: { type: 'string', description: 'Text added to each file name, e.g. "_laser" (default none).' },
            overwrite: { type: 'boolean', description: 'Replace existing output files (default false).' },
            takenNames: {
              type: 'array',
              items: { type: 'string' },
              description: 'Comes with data.next: output names the earlier part of the same job already used. Pass it on unchanged; do not write it yourself.',
            },
            leftOut: {
              type: 'object',
              properties: { earlierResults: { type: 'integer', minimum: 0 }, links: { type: 'integer', minimum: 0 } },
              description: 'Comes with data.next: what the first part of the same job left out (results of an earlier run, links not followed), so every answer repeats it. Pass it on unchanged; do not write it yourself.',
            },
          },
        },
        stopOnError: { type: 'boolean', description: 'Stop at the first file that fails (default false: continue and report).' },
        maxSeconds: { type: 'number', minimum: 5, maximum: 3600, description: 'How long one call may work before it returns with the files that are left in data.next (default 40). Only raise it when your AI app waits longer for a tool call.' },
      },
      required: ['steps'],
    },
  },
  {
    name: 'cad_close_drawing',
    description:
      'Close the drawing you are working in (in the Desk2D window: its tab) when you are done with it, e.g. between files. Unsaved changes are kept unless discardChanges is true.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        discardChanges: { type: 'boolean', description: 'Close even when the drawing has changes that were not saved or exported (default false).' },
      },
    },
  },
  {
    name: 'cad_app_window',
    description:
      'Show or hide the Desk2D window while you work. "show" lets the user watch every step live; "hide" is silent mode (work continues in the background). "status" reports the current mode.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['show', 'hide', 'status'] },
      },
      required: ['action'],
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

/** Every tool of the desktop agent window: the classic set plus {@link DESKTOP_AGENT_TOOLS}. */
export const DESKTOP_MCP_TOOLS: readonly AgentToolDefinition[] = [
  ...AGENT_TOOLS.map(tool => tool.name !== 'cad_inspect_summary' ? tool : {
    ...tool,
    inputSchema: {
      ...tool.inputSchema,
      properties: {
        ...(tool.inputSchema.properties as Record<string, unknown>),
        visualReview: {
          type: 'string', enum: ['clear', 'issues'],
          description: 'Only after visually inspecting a full PNG of the latest window drawing. Report whether text, dimensions and layout are legible or have unresolved issues.',
        },
      },
    },
  }),
  ...DESKTOP_AGENT_TOOLS,
];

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
