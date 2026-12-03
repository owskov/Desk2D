import { CadDocument, createBlankDocument } from '@core/index';
import type { LispEnv } from '@scripting/index';

export interface HistoryEntry {
  doc: CadDocument;
  lastSavedPath?: string;
}

export interface AgentSession {
  id: string;
  doc: CadDocument;
  lispEnv: Map<string, unknown>;
  undoStack: HistoryEntry[];
  redoStack: HistoryEntry[];
  lastSavedPath?: string;
  updatedAt: string;
}

const DEFAULT_MAX_HISTORY = 50;
const DEFAULT_MAX_SESSIONS = 16;

function cloneDocSnapshot(doc: CadDocument): CadDocument {
  return structuredClone(doc);
}

/**
 * In-memory multi-session manager shared by the MCP server, headless CLI, and built-in AI Chat.
 * Enforces strict LRU eviction capped at `maxSessions` across ALL session creation paths,
 * and pushes deep undo snapshots (doc + lastSavedPath) on every mutation.
 */
export class AgentSessionManager {
  private readonly sessions = new Map<string, AgentSession>();
  private readonly maxHistory: number;
  private readonly maxSessions: number;

  constructor(initialDoc?: CadDocument, options?: { maxHistory?: number; maxSessions?: number }) {
    this.maxHistory = Math.max(5, Math.min(200, options?.maxHistory ?? DEFAULT_MAX_HISTORY));
    this.maxSessions = Math.max(1, Math.min(64, options?.maxSessions ?? DEFAULT_MAX_SESSIONS));
    if (initialDoc) {
      this.setSessionDocument('default', initialDoc, { recordUndo: false });
    }
  }

  private normalizeSessionId(sessionId?: string): string {
    const trimmed = typeof sessionId === 'string' ? sessionId.trim() : '';
    if (!trimmed) return 'default';
    return trimmed.slice(0, 64).trim() || 'default';
  }

  private touchSession(session: AgentSession): void {
    // Refresh insertion order for true LRU eviction
    this.sessions.delete(session.id);
    this.sessions.set(session.id, session);
  }

  private evictIfAtCapacity(): void {
    while (this.sessions.size >= this.maxSessions) {
      let evicted = false;
      for (const existingKey of this.sessions.keys()) {
        if (existingKey !== 'default') {
          this.sessions.delete(existingKey);
          evicted = true;
          break;
        }
      }
      if (!evicted) {
        // maxSessions === 1 and only 'default' exists: evict oldest entry so capacity cap is strictly honored
        const oldestKey = this.sessions.keys().next().value;
        if (oldestKey !== undefined) {
          this.sessions.delete(oldestKey);
        } else {
          break;
        }
      }
    }
  }

  /**
   * Look up a session without creating a blank named session (prevents read-only queries
   * with unknown sessionIds from evicting active drawings). Always auto-creates `'default'`.
   */
  getExistingSession(sessionId?: string): AgentSession | null {
    const id = this.normalizeSessionId(sessionId);
    const existing = this.sessions.get(id);
    if (existing) {
      this.touchSession(existing);
      return existing;
    }
    if (id === 'default') {
      return this.getOrCreateSession('default');
    }
    return null;
  }

  getOrCreateSession(sessionId?: string): AgentSession {
    const id = this.normalizeSessionId(sessionId);
    let session = this.sessions.get(id);
    if (session) {
      this.touchSession(session);
      return session;
    }
    this.evictIfAtCapacity();
    session = {
      id,
      doc: createBlankDocument('Drawing1', 'mm'),
      lispEnv: new Map<string, unknown>(),
      undoStack: [],
      redoStack: [],
      updatedAt: new Date().toISOString(),
    };
    this.sessions.set(id, session);
    return session;
  }

  hasSession(sessionId: string): boolean {
    return this.sessions.has(this.normalizeSessionId(sessionId));
  }

  listSessionIds(): string[] {
    return Array.from(this.sessions.keys());
  }

  getDocument(sessionId?: string): CadDocument {
    return this.getOrCreateSession(sessionId).doc;
  }

  setSessionDocument(
    sessionId: string | undefined,
    nextDoc: CadDocument,
    options?: {
      recordUndo?: boolean;
      resetHistory?: boolean;
      resetLispEnv?: boolean;
      lispEnv?: LispEnv;
      lastSavedPath?: string;
    },
  ): AgentSession {
    const id = this.normalizeSessionId(sessionId);
    const existing = this.sessions.get(id);
    const now = new Date().toISOString();
    const stampedDoc: CadDocument = { ...nextDoc, modifiedAt: now };

    if (!existing) {
      this.evictIfAtCapacity();
      const created: AgentSession = {
        id,
        doc: cloneDocSnapshot(stampedDoc),
        lispEnv: options?.lispEnv instanceof Map ? new Map(options.lispEnv) : new Map(),
        undoStack: [],
        redoStack: [],
        lastSavedPath: options?.lastSavedPath,
        updatedAt: now,
      };
      this.sessions.set(id, created);
      return created;
    }

    if (options?.resetHistory) {
      existing.undoStack = [];
      existing.redoStack = [];
    } else if (options?.recordUndo !== false) {
      existing.undoStack.push({
        doc: cloneDocSnapshot(existing.doc),
        lastSavedPath: existing.lastSavedPath,
      });
      if (existing.undoStack.length > this.maxHistory) {
        existing.undoStack.shift();
      }
      existing.redoStack = [];
    }

    if (options?.resetLispEnv) {
      existing.lispEnv = new Map();
    } else if (options?.lispEnv instanceof Map) {
      existing.lispEnv = new Map(options.lispEnv);
    }

    if (options?.lastSavedPath !== undefined) {
      existing.lastSavedPath = options.lastSavedPath;
    }

    existing.doc = cloneDocSnapshot(stampedDoc);
    existing.updatedAt = now;
    this.touchSession(existing);
    return existing;
  }

  undo(sessionId?: string, steps = 1): { applied: number; doc: CadDocument; undoRemaining: number; redoRemaining: number } {
    const session = this.getOrCreateSession(sessionId);
    const count = Math.max(1, Math.min(this.maxHistory, Math.floor(steps)));
    let applied = 0;
    for (let i = 0; i < count; i++) {
      const prev = session.undoStack.pop();
      if (!prev) break;
      session.redoStack.push({
        doc: cloneDocSnapshot(session.doc),
        lastSavedPath: session.lastSavedPath,
      });
      if (session.redoStack.length > this.maxHistory) {
        session.redoStack.shift();
      }
      session.doc = prev.doc;
      session.lastSavedPath = prev.lastSavedPath;
      applied++;
    }
    if (applied > 0) {
      session.updatedAt = new Date().toISOString();
    }
    return {
      applied,
      doc: session.doc,
      undoRemaining: session.undoStack.length,
      redoRemaining: session.redoStack.length,
    };
  }

  redo(sessionId?: string, steps = 1): { applied: number; doc: CadDocument; undoRemaining: number; redoRemaining: number } {
    const session = this.getOrCreateSession(sessionId);
    const count = Math.max(1, Math.min(this.maxHistory, Math.floor(steps)));
    let applied = 0;
    for (let i = 0; i < count; i++) {
      const next = session.redoStack.pop();
      if (!next) break;
      session.undoStack.push({
        doc: cloneDocSnapshot(session.doc),
        lastSavedPath: session.lastSavedPath,
      });
      if (session.undoStack.length > this.maxHistory) {
        session.undoStack.shift();
      }
      session.doc = next.doc;
      session.lastSavedPath = next.lastSavedPath;
      applied++;
    }
    if (applied > 0) {
      session.updatedAt = new Date().toISOString();
    }
    return {
      applied,
      doc: session.doc,
      undoRemaining: session.undoStack.length,
      redoRemaining: session.redoStack.length,
    };
  }
}
