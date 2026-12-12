import type { CadDocument, CadEntity } from '@core/index';
import type { AgentActivity } from './desktopMcpHost';
import type { PlaybackMode } from './agentPreferences';

export interface ActivityState {
  start: number;
  last: number;
  end?: number;
  phase: string;
  calls: number;
  added: number;
  edits: number;
  toolStart?: number;
  tool?: string;
  failedTool?: string;
  toolMs: number;
  batch?: { done: number; total: number; failed: number; start: number };
  review?: 'missing' | 'issues' | 'clear' | 'sent';
}

type Signal = AgentActivity | { kind: 'phase'; name: string } | { kind: 'edit'; added: number }
  | { kind: 'review'; value: 'missing' | 'issues' | 'clear' }
  | { kind: 'end'; outcome: 'done' | 'error' | 'stopped' };

export function beginActivity(now: number): ActivityState {
  return { start: now, last: now, phase: 'connecting', calls: 0, added: 0, edits: 0, toolMs: 0 };
}

export function advance(previous: ActivityState, event: Signal, now: number): ActivityState {
  if (previous.end !== undefined) return previous;
  const state = { ...previous, last: now };
  const finishTool = () => {
    if (state.toolStart !== undefined) state.toolMs += now - state.toolStart;
    state.toolStart = undefined;
  };
  switch (event.kind) {
    case 'phase': state.phase = event.name; break;
    case 'tool':
      finishTool();
      state.calls = event.calls;
      state.tool = event.name;
      state.toolStart = now;
      state.phase = event.name;
      if (event.name === 'cad_batch') state.batch = undefined;
      break;
    case 'result':
      finishTool();
      if (!event.ok) state.failedTool = state.tool;
      else if (state.failedTool === state.tool) state.failedTool = undefined;
      state.phase = !event.ok ? 'retry' : state.phase === 'inspecting' ? 'inspecting' : 'thinking';
      break;
    case 'batch':
      state.batch = { done: event.done, total: event.total,
        start: state.batch?.start ?? state.toolStart ?? now,
        failed: (state.batch?.failed ?? 0) + (event.ok ? 0 : 1) };
      state.phase = 'cad_batch';
      break;
    case 'image': state.phase = 'inspecting'; state.review = 'sent'; break;
    case 'review': state.review = event.value; break;
    case 'edit':
      state.added += event.added;
      state.edits++;
      state.review = undefined;
      break;
    case 'end':
      finishTool();
      state.phase = event.outcome === 'done' && (state.failedTool || state.batch?.failed ||
        state.review === 'issues' || state.review === 'missing') ? 'check' : event.outcome;
      state.end = now;
      break;
  }
  return state;
}

export function formatClock(ms: number) {
  const secs = Math.floor(Math.max(0, ms) / 1000);
  return [Math.floor(secs / 60), secs % 60].map(n => String(n).padStart(2, '0')).join(':');
}

export function stage(entity: CadEntity) {
  switch (entity.type) {
    case 'text': case 'mtext': return 3;
    case 'dimension': case 'leader': return 2;
    case 'circle': case 'hatch': case 'point': return 1;
    default: return 0;
  }
}

export function additions(before: CadDocument, after: CadDocument) {
  const existing = new Set(before.entities.map(e => e.id));
  return after.entities.filter(e => !existing.has(e.id));
}

export function revealDuration(mode: PlaybackMode, count: number, doc: CadDocument, reducedMotion: boolean) {
  if (mode === 'instant' || mode === 'silent' || reducedMotion || count < 2 ||
      doc.activeSpace !== 'model' || (doc.tiledVports && doc.tiledVports !== 'single') ||
      doc.entities.length > 2000 || count > 500) return 0;
  const live = Math.min(2300, 360 + Math.sqrt(count) * 125);
  return mode === 'demo' ? live * 2.5 : live;
}
