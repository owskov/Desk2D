import { progress as trackActivity } from '../core/progressMetrics';
import { BBox } from '@geom/index';
import { CadDocument } from '@core/index';
import { noteFileWrite } from '@core/savedDrawing';
import { summarizeDxfExportSimplifications } from '@dxf/index';
import { summarizeDwgExportSimplifications } from '@dwg/index';
import { currentProfile, guideAllows, guidanceTools, type DraftProfile } from './agentPreferences';
import { AgentSessionManager } from './sessionManager';
import { affectsLayout, REVIEW_INSTRUCTIONS, type LayoutWarning } from './layoutReview';
import { base64ToBytes, bytesToBase64 } from './toolExecutor';
import {
  AgentBatchProgress,
  AgentDirectoryListing,
  AgentHostIO,
  AgentHostWriteOptions,
  AgentUiContext,
  DESKTOP_MCP_TOOLS,
} from './types';
import { createMcpDispatcher, DESK2D_DESKTOP_INSTRUCTIONS, JsonRpcResponse } from './mcpProtocol';

/**
 * Runs the MCP tool engine INSIDE the Desk2D desktop window (`desk2d --mcp-worker`).
 *
 * The AI app talks to the tiny `desk2d --mcp` front; the front pipes each JSON-RPC line to this window.
 * Tools act on the drawing the user sees: edits land in the open tab as normal undo steps, opened
 * files appear as tabs, and the window can be hidden for silent work.
 */

export type DesktopInvoke = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;

export interface AgentTabView {
  tabId: string;
  doc: CadDocument;
  editRevision: number;
  selectedIds: ReadonlySet<string>;
  /** Why the drawing cannot be edited right now (block editor, paper space, …) or null. */
  mutationBlockReason: string | null;
  dirty: boolean;
  fileName: string;
  isActive: boolean;
}

export interface AgentApplyResult {
  applied: boolean;
  committedRevision?: number;
  reason?: string;
}

export interface DesktopMcpStatus {
  layoutWarning?: LayoutWarning;
  state: 'connected' | 'working' | 'disconnected';
  /** Short text of the last finished step. */
  lastAction: string;
  windowVisible: boolean;
  calls: number;
}

export type AgentActivity =
  | { kind: 'tool'; name: string; calls: number }
  | { kind: 'result'; ok: boolean }
  | { kind: 'image' }
  | { kind: 'batch'; done: number; total: number; ok: boolean };

export interface DesktopMcpHostDeps {
  onActivity?(activity: AgentActivity): void;
  onLayoutReview?(tabId: string, revision: number, warning?: LayoutWarning): void;
  profile?: DraftProfile | null;
  guide?: boolean;
  guideCommand?(name: string, mode: 'point' | 'prepare' | 'demo', stillCurrent: () => boolean): Promise<string>;
  invoke: DesktopInvoke;
  appVersion: string;
  /** Start state of the window (false for `--silent`). */
  windowVisible: boolean;
  /** The connection was made with `--read-only`: the shell refuses every file write. */
  readOnly?: boolean;
  /** A shared normal window is pinned to the user's drawing and selection. */
  paired?: boolean;
  startCommand?(name: string, stillCurrent: () => boolean): Promise<void>;
  getActiveTab(): AgentTabView | null;
  getTab(tabId: string): AgentTabView | null;
  activateTab(tabId: string): void;
  /** Commit an agent edit to a tab as ONE undo step and bring the result into view. */
  applyDocument(req: {
    tabId: string;
    baseRevision: number;
    nextDoc: CadDocument;
    baseDoc: CadDocument;
    logSummary: string;
    undoTurn?: object;
    followIds?: ReadonlySet<string>;
  }): AgentApplyResult;
  /** Show a document in a new tab (an untouched empty start tab is reused). No file name = a new, unsaved drawing. */
  openTab(doc: CadDocument, fileName: string | undefined): { tabId: string; editRevision: number };
  /** Close a tab without asking. False when it no longer exists. */
  closeTab(tabId: string): boolean;
  /** The agent saved the tab's drawing to disk as a drawing file (.dxf / .dwg / .f2d): it is no longer unsaved work. */
  markTabSaved(tabId: string, fileName: string): void;
  /**
   * Show the file a batch run just finished and return the tab it is shown in. `reuseTabId` is the
   * earlier preview tab when the user has not touched it; otherwise a new tab is opened, so a preview
   * the user started working in is never replaced. `activate` is false when the user is working in
   * another tab: the preview is then shown in the background and the user stays where they are.
   */
  showBatchPreview(doc: CadDocument, fileName: string, reuseTabId: string | null, activate: boolean): string;
  getVisibleBBox(doc: CadDocument): BBox | null;
  log(lines: string[]): void;
  onStatus(status: DesktopMcpStatus): void;
}

export interface DesktopMcpHostHandle {
  stop(): void;
  /** Feed one message directly (tests and in-browser checks); resolves with the JSON-RPC answer. */
  dispatchForTest(msg: unknown): Promise<unknown>;
}

interface BoundTab {
  tabId: string;
  /** Tab revision the engine's copy was last synced with (-1 = never). */
  syncedRevision: number;
  /** Tab revision at the last successful export / save by the agent (-1 = never). */
  exportedRevision: number;
}

interface CallContext {
  tool: string;
  baseDoc: CadDocument | null;
  applied: boolean;
  /** Path cad_save_or_export wrote the drawing in the window to. */
  wrotePath: string | null;
  /** The request this call answers, for "the AI app no longer waits for it". */
  requestKey: string | null;
}

const DRAWING_FILE_RE = /\.(dxf|dwg|f2d)$/i;

const OPENING_TOOLS = new Set(['cad_open', 'cad_new_drawing']);

function toError(err: unknown): Error {
  if (err instanceof Error) return err;
  return new Error(typeof err === 'string' ? err : 'Desk2D could not complete the file operation.');
}

function baseName(filePath: string): string {
  const idx = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'));
  return idx >= 0 ? filePath.slice(idx + 1) : filePath;
}

function isDefaultSession(args: unknown): boolean {
  if (!args || typeof args !== 'object') return true;
  const sid = (args as { sessionId?: unknown }).sessionId;
  return typeof sid !== 'string' || !sid.trim() || sid.trim() === 'default';
}

/** Rasterize an SVG with the window's own canvas so agents (which cannot view SVG) get a PNG. */
async function rasterizeSvgInWindow(svg: string, width: number, height: number): Promise<Uint8Array | null> {
  if (typeof document === 'undefined' || typeof Image === 'undefined') return null;
  try {
    const url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    const img = new Image();
    img.decoding = 'async';
    const loaded = new Promise<boolean>((resolve) => {
      img.onload = () => resolve(true);
      img.onerror = () => resolve(false);
    });
    img.src = url;
    const timedOut = new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 8000));
    if (!(await Promise.race([loaded, timedOut]))) return null;
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width));
    canvas.height = Math.max(1, Math.round(height));
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/png');
    const comma = dataUrl.indexOf(',');
    return comma > 0 ? base64ToBytes(dataUrl.slice(comma + 1)) : null;
  } catch {
    return null;
  }
}

/** Tools that never read or change the drawing in the window. */
const OFF_WINDOW_TOOLS = new Set(['cad_batch', 'cad_list_files', 'cad_app_window']);

const CLIENT_GONE_MESSAGE = 'The AI app disconnected. This window keeps working as a normal Desk2D window.';

export function startDesktopMcpHost(deps: DesktopMcpHostDeps): DesktopMcpHostHandle {
  const sessionMgr = new AgentSessionManager();
  let bound: BoundTab | null = null;
  let call: CallContext | null = null;
  let stopped = false;
  let windowVisible = deps.windowVisible;
  let calls = 0;
  let lastAction = 'Waiting for the AI agent…';
  const warnings = new Map<string, LayoutWarning>();
  let preview: { tabId: string; revision: number } | undefined;
  const sheetEdits = new Map<string, number>();
  const recordReview = (tabId: string, revision: number, warning?: LayoutWarning) => {
    if (warning) warnings.set(tabId, warning);
    else warnings.delete(tabId);
    deps.onLayoutReview?.(tabId, revision, warning);
  };
  /** Requests the AI app no longer waits for (it timed out, or the user stopped it). */
  const cancelled = new Set<string>();
  /** Requests that are waiting or running: only those can be cancelled, so `cancelled` cannot grow. */
  const live = new Set<string>();
  const requestKeyOf = (id: unknown): string => JSON.stringify(id ?? null);
  const requestKeysIn = (msg: unknown): string[] =>
    (Array.isArray(msg) ? msg : [msg])
      .map((item) => (item && typeof item === 'object' ? (item as { id?: unknown }).id : undefined))
      .filter((id) => id !== undefined)
      .map(requestKeyOf);
  /** The AI app is gone: nothing it asked for is started any more, and a folder job stops after its current file. */
  let clientGone = false;
  /** The tab the last batch preview was shown in. */
  let previewTabId: string | null = null;

  const capture = () => {
    const tab = deps.paired ? deps.getActiveTab() : null;
    return tab && { id: tab.tabId, revision: tab.editRevision, ids: new Set(tab.selectedIds), blocked: tab.mutationBlockReason };
  };
  let pin = capture();
  const matches = () => {
    if (!deps.paired) return true;
    const tab = deps.getActiveTab();
    return !!tab && !!pin && pin.id === tab.tabId && pin.revision === tab.editRevision &&
      pin.blocked === tab.mutationBlockReason && pin.ids.size === tab.selectedIds.size &&
      Array.from(pin.ids).every(id => tab.selectedIds.has(id));
  };
  const changed = 'The shared drawing or selection changed. Stop and start a new request on the intended drawing.';
  const current = () => !clientGone && !stopped && matches() && !(call?.requestKey && cancelled.has(call.requestKey));

  const publish = (state: DesktopMcpStatus['state']) => {
    if (clientGone) lastAction = CLIENT_GONE_MESSAGE;
    const layoutWarning = bound ? warnings.get(bound.tabId) : undefined;
    deps.onStatus({ state: clientGone ? 'disconnected' : state, lastAction, windowVisible, calls, layoutWarning });
  };

  const boundTab = (): AgentTabView | null => (bound ? deps.getTab(bound.tabId) : null);

  const invokeFile = async <T>(cmd: string, args: Record<string, unknown>): Promise<T> => {
    try {
      return (await deps.invoke(cmd, args)) as T;
    } catch (err) {
      throw toError(err);
    }
  };

  const noteExport = (writtenPath: string) => {
    // Only cad_save_or_export on the drawing in the window writes that drawing itself (baseDoc is set for
    // calls on it). A laser clean-up export is other geometry, and other sessions or batch files are other drawings.
    if (call?.baseDoc && call.tool === 'cad_save_or_export') call.wrotePath = writtenPath;
  };

  /** True when a file of this type holds everything that is in the drawing (same rule as File → Save). */
  const savesWholeDrawing = (doc: CadDocument, filePath: string): boolean => {
    const lower = filePath.toLowerCase();
    if (lower.endsWith('.f2d')) return true;
    if (lower.endsWith('.dxf')) return summarizeDxfExportSimplifications(doc).length === 0;
    if (lower.endsWith('.dwg')) return summarizeDwgExportSimplifications(doc).length === 0;
    // A PDF, SVG or picture is an export; only a drawing file holds the drawing itself.
    return false;
  };

  /** After cad_save_or_export wrote the window's drawing to disk: count it as "saved" when nothing was left out. */
  const settleExport = () => {
    if (!bound || !call?.wrotePath) return;
    const tab = boundTab();
    if (!tab || tab.editRevision !== bound.syncedRevision || !DRAWING_FILE_RE.test(call.wrotePath)) return;
    // A DXF or DWG that cannot hold everything keeps the tab "unsaved", so its recovery copy stays.
    if (!savesWholeDrawing(tab.doc, call.wrotePath)) return;
    bound.exportedRevision = bound.syncedRevision;
    deps.markTabSaved(tab.tabId, baseName(call.wrotePath));
  };

  const writeBytes = async (filePath: string, bytes: Uint8Array, options?: AgentHostWriteOptions) => {
    if (deps.paired && !current()) throw new Error(changed);
    if (deps.paired && options?.overwrite) throw new Error('Choose a new file name. Shared drawings cannot overwrite files.');
    const res = await invokeFile<{ path: string; bytesWritten: number }>('mcp_write_file', {
      path: filePath,
      base64: bytesToBase64(bytes),
      overwrite: options?.overwrite === true,
    });
    noteFileWrite(filePath, res.path);
    noteExport(res.path);
    return { resolvedPath: res.path, bytesWritten: res.bytesWritten };
  };

  const hostIO: AgentHostIO = {
    get draftingProfile() { return deps.profile === undefined ? currentProfile() : deps.profile ?? undefined; },
    async guideCommand(name, mode) {
      if (!windowVisible || !deps.guideCommand || !current()) throw new Error('A visible and current Desk2D window is required.');
      return deps.guideCommand(name, mode, current);
    },
    async readBinaryFile(filePath) {
      const res = await invokeFile<{ path: string; base64: string }>('mcp_read_file', { path: filePath });
      return { bytes: base64ToBytes(res.base64), resolvedPath: res.path };
    },
    async readTextFile(filePath) {
      const res = await invokeFile<{ path: string; base64: string }>('mcp_read_file', { path: filePath });
      const text = new TextDecoder('utf-8').decode(base64ToBytes(res.base64));
      return { content: text.charCodeAt(0) === 0xfeff ? text.slice(1) : text, resolvedPath: res.path };
    },
    writeTextFile: (filePath, content, options) => writeBytes(filePath, new TextEncoder().encode(content), options),
    writeBinaryFile: (filePath, bytes, options) => writeBytes(filePath, bytes, options),
    listDirectory: (dirPath, options) =>
      invokeFile<AgentDirectoryListing>('mcp_list_dir', { path: dirPath, recursive: options.recursive }),
    resolvePath: (path) => invokeFile<string>('mcp_resolve_path', { path }),
    realPath: (path) => invokeFile<string>('mcp_real_path', { path }),
    readOnly: deps.readOnly === true,
    rasterizeSvgToPng: rasterizeSvgInWindow,

    async startCommand(name) {
      if (!windowVisible || !deps.startCommand || !current()) throw new Error('A visible and current Desk2D window is required.');
      await deps.startCommand(name, current);
    },

    async appWindow(action) {
      if (deps.paired) {
        if (action === 'hide') throw new Error('Use --silent in a separate window. Shared windows stay visible.');
        return { visible: true, available: true };
      }
      // A failed read is neither silent mode nor proof that the previous state still applies.
      try {
        const visible = action === 'status'
          ? await deps.invoke('mcp_is_window_visible')
          : await deps.invoke('mcp_set_window_visible', { visible: action === 'show' });
        if (typeof visible !== 'boolean') throw new Error('Desk2D could not confirm the window state.');
        windowVisible = visible;
      } catch (err) {
        throw toError(err);
      }
      if (action !== 'status') publish('working');
      return { visible: windowVisible, available: true };
    },

    async closeDrawing(sessionId, options) {
      if (sessionId !== 'default') return { closed: true };
      if (deps.paired) return { closed: false, reason: 'Close shared drawings manually.' };
      const tab = boundTab();
      if (!tab || !bound) {
        bound = null;
        return { closed: true };
      }
      const exported = bound.exportedRevision === tab.editRevision;
      if (tab.dirty && !exported && !options.discardChanges) {
        return {
          closed: false,
          reason: `"${tab.fileName}" has changes that are not saved. Save it first with cad_save_or_export as .dxf, .dwg or .f2d, or pass discardChanges=true when the user does not need them.`,
        };
      }
      deps.closeTab(tab.tabId);
      bound = null;
      return { closed: true };
    },

    async onBatchProgress(info: AgentBatchProgress) {
      deps.onActivity?.({ kind: 'batch', done: info.index + 1, total: info.total, ok: info.ok });
      lastAction = `Batch ${info.index + 1}/${info.total}: ${baseName(info.file)} — ${info.ok ? 'done' : 'failed'}`;
      deps.log([`AI agent ▸ ${lastAction}${info.ok ? '' : ` (${info.summary})`}`]);
      publish('working');
      if (!deps.paired && windowVisible && info.doc) {
        // The same tab shows file after file, unless the user started working in it.
        const shown = previewTabId ? deps.getTab(previewTabId) : null;
        const untouched = shown !== null && !shown.dirty && shown.editRevision === 0 && !shown.mutationBlockReason;
        const reuse = untouched ? previewTabId : null;
        // Bring it into view only when the user is watching the previews or has nothing of their own open.
        const active = deps.getActiveTab();
        const watching =
          active === null ||
          active.tabId === reuse ||
          (!active.dirty && active.editRevision === 0 && !active.mutationBlockReason && active.doc.entities.length === 0);
        previewTabId = deps.showBatchPreview(structuredClone(info.doc), baseName(info.file), reuse, watching);
        // Let the window paint this file before the next one starts (never waits when nothing is painted).
        if (typeof document !== 'undefined' && document.visibilityState === 'visible' && typeof requestAnimationFrame === 'function') {
          await Promise.race([
            new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
            new Promise<void>((resolve) => setTimeout(resolve, 200)),
          ]);
        }
      }
    },

    isCancelled: () => !current(),

    onDocumentMutated(sessionId, doc, summary) {
      if (sessionId !== 'default' || !call) return;
      if (!current()) throw new Error(changed);
      const snapshot = structuredClone(doc);
      if (OPENING_TOOLS.has(call.tool)) {
        const session = sessionMgr.getExistingSession('default');
        const sourcePath = session?.lastSavedPath;
        const opened = deps.openTab(snapshot, sourcePath ? baseName(sourcePath) : undefined);
        // The window may name an unnamed drawing in the user's language (Tegning1). The agent's copy takes that
        // name, so its next edit or save does not turn the tab back into "Drawing1".
        const shownName = deps.getTab(opened.tabId)?.doc.name;
        if (session && shownName && shownName !== session.doc.name) session.doc = { ...session.doc, name: shownName };
        if (session) {
          // A new drawing starts its own history: undo must never bring the previous tab's drawing into this one.
          session.undoStack = [];
          session.redoStack = [];
        }
        bound = { tabId: opened.tabId, syncedRevision: opened.editRevision, exportedRevision: opened.editRevision };
        pin = capture();
        call.applied = true;
        deps.log([`AI agent ▸ ${summary}`]);
        return;
      }
      if (!bound || !call.baseDoc) {
        throw new Error('No drawing is open in Desk2D. Call cad_new_drawing or cad_open first.');
      }
      const res = deps.applyDocument({
        tabId: bound.tabId,
        baseRevision: bound.syncedRevision,
        nextDoc: snapshot,
        baseDoc: call.baseDoc,
        logSummary: `AI agent ▸ ${summary}`,
      });
      if (!res.applied || res.committedRevision === undefined) {
        // The window did not take the edit: drop the engine's copy so the next call starts from the window again.
        bound.syncedRevision = -1;
        throw new Error(res.reason ?? 'Desk2D could not apply the change to the open drawing.');
      }
      bound.syncedRevision = res.committedRevision;
      preview = undefined;
      if (call.tool === 'cad_create_working_drawing') sheetEdits.set(bound.tabId, res.committedRevision);
      else sheetEdits.delete(bound.tabId);
      if (affectsLayout(call.baseDoc, snapshot, call.tool)) recordReview(bound.tabId, res.committedRevision, 'missing');
      pin = capture();
      call.applied = true;
    },

    getUiContext(): AgentUiContext | null {
      const tab = boundTab() ?? deps.getActiveTab();
      if (!tab) return { connected: true, selectedIds: [] };
      return {
        connected: true,
        documentName: tab.fileName,
        currentLayer: tab.doc.currentLayer,
        activeSpace: tab.doc.activeSpace,
        selectedIds: Array.from(tab.selectedIds),
        camera: tab.doc.camera ?? null,
        visibleBBox: deps.getVisibleBBox(tab.doc),
        units: tab.doc.settings.units,
        mutationBlockReason: tab.mutationBlockReason,
        updatedAt: new Date().toISOString(),
      };
    },

    getMutationBlockReason(sessionId) {
      if (sessionId !== 'default' || !call || OPENING_TOOLS.has(call.tool)) return null;
      return boundTab()?.mutationBlockReason ?? null;
    },
  };

  const dispatch = createMcpDispatcher(sessionMgr, hostIO, {
    name: 'desk2d',
    version: deps.appVersion,
    instructions: DESK2D_DESKTOP_INSTRUCTIONS,
    tools: deps.guide ? DESKTOP_MCP_TOOLS.filter(t => guidanceTools.has(t.name)) : DESKTOP_MCP_TOOLS,
  });

  /**
   * Make the engine's "default" drawing equal to the tab the agent works in (the user may have edited it).
   * `tool` null: a resource is being read, which never moves the user to another tab.
   */
  const syncFromWindow = (tool: string | null): CadDocument | null => {
    let tab = boundTab();
    if (!tab) {
      tab = deps.getActiveTab();
      bound = tab ? { tabId: tab.tabId, syncedRevision: -1, exportedRevision: -1 } : null;
    }
    if (!tab || !bound) return null;
    // Bring the agent's drawing into view for a call that works on it; a folder job, a file listing or
    // a window question does not, so the user is not pulled away from the tab they are in.
    if (tool !== null && !tab.isActive && !OPENING_TOOLS.has(tool) && !OFF_WINDOW_TOOLS.has(tool)) deps.activateTab(tab.tabId);
    if (bound.syncedRevision !== tab.editRevision) {
      const firstSync = bound.syncedRevision < 0;
      sessionMgr.setSessionDocument('default', tab.doc, {
        recordUndo: !firstSync,
        resetHistory: firstSync,
        resetLispEnv: firstSync,
      });
      bound.syncedRevision = tab.editRevision;
    }
    return tab.doc;
  };

  const summaryOf = (resp: JsonRpcResponse | null): { text: string; ok: boolean } | null => {
    const content = (resp?.result as { content?: Array<{ type?: string; text?: string }>; isError?: boolean } | undefined)?.content;
    const first = Array.isArray(content) ? content.find((c) => c.type === 'text' && typeof c.text === 'string') : undefined;
    if (!first?.text) return null;
    try {
      const parsed = JSON.parse(first.text) as { summary?: unknown; ok?: unknown };
      return typeof parsed.summary === 'string' ? { text: parsed.summary, ok: parsed.ok !== false } : null;
    } catch {
      return null;
    }
  };

  const handleSingle = async (msg: unknown): Promise<JsonRpcResponse | null> => {
    // Asked for by an AI app that has since disconnected (also the rest of a batch of calls): never started.
    if (clientGone) return null;
    const req = msg as { method?: unknown; params?: { name?: unknown; arguments?: unknown } } | null;
    const isToolCall = Boolean(req) && typeof req === 'object' && req!.method === 'tools/call';
    if ((isToolCall || req?.method === 'resources/read' || req?.method === 'resources/list') && !matches()) {
      const id = (req as { id?: JsonRpcResponse['id'] }).id;
      if (id === undefined) return null;
      lastAction = changed;
      publish('connected');
      return { jsonrpc: '2.0', id, error: { code: -32000, message: changed } };
    }
    if(isToolCall) trackActivity('mcp');
    if (!isToolCall) {
      // A resource shows the drawing as it is in the window now, also after the user edited it by hand.
      if (req && typeof req === 'object' && (req.method === 'resources/read' || req.method === 'resources/list')) syncFromWindow(null);
      return (await dispatch(msg)) as JsonRpcResponse | null;
    }
    const tool = typeof req!.params?.name === 'string' ? req!.params.name : '';
    if (tool === 'cad_render_preview' && req!.params?.arguments === undefined) req!.params!.arguments = {};
    const args = req!.params?.arguments;
    if (deps.guide && !guideAllows(tool, args)) {
      const id = (req as { id?: JsonRpcResponse['id'] }).id;
      if (id === undefined) return null;
      return { jsonrpc: '2.0', id, error: { code: -32602, message: 'Guide mode. No edits. Use cad_start_command with mode point, prepare or demo.' } };
    }
    if (deps.paired && !isDefaultSession(args)) {
      const id = (req as { id?: JsonRpcResponse['id'] }).id;
      if (id === undefined) return null;
      return { jsonrpc: '2.0', id, error: { code: -32602, message: 'For the shared drawing omit sessionId or use default.' } };
    }
    const rawId = (req as { id?: unknown }).id;
    const requestKey = rawId === undefined ? null : requestKeyOf(rawId);
    if (requestKey && cancelled.delete(requestKey)) {
      // Given up while it waited behind another call: do not start work nobody waits for.
      // A cancelled request gets no answer (MCP: the receiver should not send one).
      deps.log([`AI agent ▸ Skipped ${tool}: the AI app stopped waiting for it.`]);
      return null;
    }
    calls++;
    deps.onActivity?.({ kind: 'tool', name: tool, calls });
    lastAction = `${tool}…`;
    publish('working');
    call = { tool, baseDoc: null, applied: false, wrotePath: null, requestKey };
    let ok = false;
    try {
      if (isDefaultSession(args)) {
        call.baseDoc = syncFromWindow(tool);
      }
      const review = tool === 'cad_inspect_summary' ? (args as { visualReview?: unknown } | null)?.visualReview : undefined;
      if (review !== undefined && (!call.baseDoc || !bound || !preview ||
          preview.tabId !== bound.tabId || preview.revision !== bound.syncedRevision ||
          (review !== 'clear' && review !== 'issues'))) {
        return { jsonrpc: '2.0', id: rawId as JsonRpcResponse['id'], error: { code: -32602,
          message: 'Visual review requires a full PNG of the current revision. ' + REVIEW_INSTRUCTIONS } };
      }
      // Agents cannot look at SVG: give them a PNG unless they asked for SVG.
      if (tool === 'cad_render_preview' && args && typeof args === 'object' && (args as { format?: unknown }).format === undefined) {
        (args as { format?: string }).format = 'png';
      }
      // Only a full sheet image can verify its title and table. Allow model-only
      // detail previews without clearing the outstanding sheet review.
      const needsSheet = !!call.baseDoc && !!bound && sheetEdits.get(bound.tabId) === bound.syncedRevision;
      const renderArgs = args as { format?: string; sheet?: boolean; bbox?: unknown };
      if (tool === 'cad_render_preview' && needsSheet && renderArgs?.format === 'png' && !renderArgs.bbox) {
        renderArgs.sheet ??= true;
      }
      const resp = (await dispatch(msg)) as JsonRpcResponse | null;
      const summary = summaryOf(resp);
      if (summary?.ok && current() && call.baseDoc && bound && boundTab()?.editRevision === bound.syncedRevision) {
        const content = (resp!.result as { content: { type: string; mimeType?: string; text?: string; data?: string }[] }).content;
        // Include the actual committed revision in the edit response. A preview is
        // not an approval: only the subsequent visualReview can clear a warning.
        const batch = tool === 'cad_add_entities' ? args as { preview?: boolean; entities?: { type?: string }[] } : undefined;
        const illustration = batch?.entities?.some(e => e.type === 'paths' || e.type === 'truss' || e.type === 'facades');
        if (deps.paired && call.applied && illustration && !warnings.has(bound.tabId)) {
          recordReview(bound.tabId, bound.syncedRevision, 'missing');
        }
        const partPreview = tool === 'cad_auto_dimension' && (args as { preview?: boolean })?.preview === true;
        const sheetPreview = tool === 'cad_create_working_drawing' && (args as { preview?: boolean })?.preview !== false;
        if (deps.paired && call.applied && (batch?.preview === true || partPreview || sheetPreview)) {
          const revision = bound.syncedRevision;
          try {
            const rendered = await dispatch({ jsonrpc: '2.0', id: rawId, method: 'tools/call', params: {
              name: 'cad_render_preview', arguments: { format: 'png', width: 1800, height: 1200,
                ...(sheetPreview ? {sheet:true} : {}), showGrid: false, showAxes: false, showScaleBar: false },
            } }) as JsonRpcResponse | null;
            const png = (rendered?.result as { content?: typeof content } | undefined)?.content?.find(
              item => item.type === 'image' && item.mimeType === 'image/png' && item.data);
            if (png && current() && boundTab()?.editRevision === revision) {
              content.push(png);
              preview = { tabId: bound.tabId, revision };
            }
          } catch {
            // The edit succeeded. Never signal that the caller should repeat it.
          }
          if (!content.some(c => c.type === 'image')) {
            content.push({ type: 'text', text: 'Edit applied. No inline preview available. Do not redraw. Use cad_render_preview.' });
          }
        }
        if (tool === 'cad_render_preview' && !renderArgs.bbox && (!needsSheet || renderArgs.sheet === true) &&
            content.some(item => item.type === 'image' && item.mimeType === 'image/png' && item.data)) {
          preview = { tabId: bound.tabId, revision: bound.syncedRevision };
        }
        if (preview?.tabId === bound.tabId && preview.revision === bound.syncedRevision &&
            content.some(item => item.type === 'image' && item.mimeType === 'image/png' && item.data)) {
          deps.onActivity?.({ kind: 'image' });
        }
        if (review !== undefined) recordReview(bound.tabId, bound.syncedRevision, review === 'issues' ? 'issues' : undefined);
        if (call.applied && !OPENING_TOOLS.has(tool) && warnings.has(bound.tabId)) {
          content.push({ type: 'text', text: content.some(c => c.type === 'image')
            ? 'Inspect this full PNG now. Confirm with cad_inspect_summary visualReview="clear" or "issues".'
            : REVIEW_INSTRUCTIONS });
        }
      }
      if (summary?.ok) settleExport();
      if (summary) {
        lastAction = summary.text.length > 160 ? `${summary.text.slice(0, 159)}…` : summary.text;
        if (!call.applied) deps.log([`AI agent ▸ ${summary.ok ? '' : 'Problem: '}${summary.text}`]);
      }
      ok = summary?.ok ?? (!!resp?.result && !resp.error);
      // The AI app gave up on this call while it ran: what was done stays done, but nobody reads an answer.
      return requestKey && cancelled.has(requestKey) ? null : resp;
    } finally {
      if (requestKey) cancelled.delete(requestKey);
      call = null;
      deps.onActivity?.({ kind: 'result', ok });
      publish('connected');
    }
  };

  const handle = async (msg: unknown): Promise<unknown> => {
    // Asked for by an AI app that has since disconnected: never started.
    if (clientGone) return null;
    if (Array.isArray(msg)) {
      if (msg.length === 0 || msg.length > 64) return dispatch(msg);
      const out: JsonRpcResponse[] = [];
      for (const item of msg) {
        const res = await handleSingle(item);
        if (res !== null) out.push(res);
      }
      return out.length > 0 ? out : null;
    }
    return handleSingle(msg);
  };

  // One message at a time: tools change the same drawing.
  let queue: Promise<unknown> = Promise.resolve();
  const enqueue = (msg: unknown): Promise<unknown> => {
    // "I no longer wait for request N" is not queued: it must reach the call that is running or waiting.
    const note = msg as { method?: unknown; id?: unknown; params?: { requestId?: unknown } } | null;
    if (note && typeof note === 'object' && !Array.isArray(note) && note.method === 'notifications/cancelled' && note.id === undefined) {
      const key = note.params?.requestId !== undefined ? requestKeyOf(note.params.requestId) : null;
      if (key !== null && live.has(key)) cancelled.add(key);
      return Promise.resolve(null);
    }
    const keys = requestKeysIn(msg);
    for (const key of keys) live.add(key);
    const next = queue
      .then(() => handle(msg))
      .finally(() => {
        for (const key of keys) {
          live.delete(key);
          cancelled.delete(key);
        }
      });
    queue = next.catch(() => undefined);
    return next;
  };

  const send = async (answer: unknown) => {
    if (answer === null || answer === undefined || clientGone) return;
    try {
      await deps.invoke('mcp_send', { line: JSON.stringify(answer) });
    } catch {
      // The AI app stopped listening; the next read reports the disconnect.
    }
  };
  const failure = (err: unknown) => ({
    jsonrpc: '2.0',
    id: null,
    error: { code: err instanceof SyntaxError ? -32700 : -32603, message: err instanceof Error ? err.message : String(err) },
  });

  /** Answers leave in the order their lines arrived. */
  let outbox: Promise<unknown> = Promise.resolve();

  const pump = async () => {
    publish('connected');
    while (!stopped) {
      let line: unknown;
      try {
        line = await deps.invoke('mcp_next_request');
      } catch {
        break;
      }
      if (typeof line !== 'string' || !line.trim()) continue;
      // Not awaited: the next line is read while this one runs, so a "no longer waiting" notice reaches a
      // long job. The calls themselves still run one at a time, and every line is answered in the order it came.
      let answer: Promise<unknown>;
      try {
        answer = enqueue(JSON.parse(line)).catch(failure);
      } catch (err) {
        answer = Promise.resolve(failure(err));
      }
      outbox = outbox.then(() => answer).then(send);
    }
    if (!stopped) {
      clientGone = true;
      deps.log([`AI agent ▸ ${CLIENT_GONE_MESSAGE}`]);
      publish('disconnected');
      // A hidden window closes itself now, but only once the call it was working on is done
      // (so a file is never left half written).
      void queue.then(() => deps.invoke('mcp_finished')).catch(() => undefined);
    }
  };
  void pump();

  return {
    stop() {
      stopped = true;
      clientGone = true;
    },
    dispatchForTest: enqueue,
  };
}
