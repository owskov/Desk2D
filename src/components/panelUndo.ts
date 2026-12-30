import { createContext, useCallback, useContext, useLayoutEffect, useRef, useState } from 'react';
import type { CadDocument } from '@core/index';
import { undoCommandStep, type CommandStepUndoEntry } from '../engine/commandRunner';

type Restore = () => void;
type DraftStep = { changes: Restore[]; replay: Restore[]; top?: CadDocument; applied?: boolean; selection?: Set<string> };
type Entry = CommandStepUndoEntry<DraftStep>;

/**
 * One mounted command panel. Only its draft values live here, never in the saved drawing.
 * A panel which applies edits in place (e.g. CAM) can undo those edits, up to its opening
 * boundary. Compare snapshots, not stack lengths: the document stack can be capped.
 */
export class PanelUndo {
  private readonly earlier: WeakSet<CadDocument>;
  private readonly earlierRedo: WeakSet<CadDocument>;
  private steps: Entry[] = [];
  private future: { entry: Entry; next?: CadDocument }[] = [];
  private readonly paired = new WeakMap<CadDocument, Entry>();
  private pendingPair?: Entry;
  private next?: CadDocument;
  private requestedRedo?: CadDocument;
  private batch?: DraftStep;
  private top?: CadDocument;

  constructor(
    readonly name: string, stack: CadDocument[], redo: CadDocument[] = [],
    private readonly owner?: string | symbol, private readonly refresh?: () => void,
  ) {
    this.earlier = new WeakSet(stack);
    this.earlierRedo = new WeakSet(redo);
    this.top = stack[stack.length - 1];
    this.next = redo[redo.length - 1];
  }

  forOwner(owner: string | symbol) {
    return this.owner === owner ? this : null;
  }

  sync(stack: CadDocument[], redo: CadDocument[] = []) {
    const next = stack[stack.length - 1];
    const redoTop = redo[redo.length - 1];
    // A combined edit travels with the exact drawing snapshot. Replay its fields only
    // after the drawing has actually been redone (a trace can refuse the operation).
    if (this.pendingPair && redoTop && redoTop !== this.next) this.paired.set(redoTop, this.pendingPair);
    this.pendingPair = undefined;
    if (this.next && this.requestedRedo === this.next && redoTop !== this.next && next !== this.top) {
      const pair = this.paired.get(this.next);
      if (pair) this.replay(pair, next);
    } else if (next !== this.top && !redo.length) {
      this.clearFuture();
    }
    this.next = redoTop;
    this.requestedRedo = undefined;
    // React runs child layout effects first. A Plot fix changes its form and the drawing
    // in the same commit, so one Undo must restore both together.
    if (this.batch && next !== this.top && this.canUndoDocument(stack)) {
      this.batch.applied = true;
      this.batch.top = next;
    }
    this.top = next;
  }

  private clearFuture() {
    if (!this.future.length) return;
    this.future = [];
    this.refresh?.();
  }

  /** Draft steps recorded so far: a button that undoes "the last step" can check that nothing came after it. */
  get recordedSteps() {
    return this.recorded;
  }
  private recorded = 0;

  record(change: Restore, replay?: Restore) {
    // All fields updated by one interaction (e.g. X, Y, and their displayed strings) form one step.
    if (!this.batch) {
      this.recorded += 1;
      this.clearFuture();
      const step = { changes: [], replay: [], top: this.top };
      this.batch = step;
      this.steps.push({ prevState: step, undoLog: `${this.name}: Undid last step.` });
      if (this.steps.length > 100) this.steps.shift();
      queueMicrotask(() => { if (this.batch === step) this.batch = undefined; });
    }
    this.batch.changes.push(change);
    if (replay) this.batch.replay.push(replay);
  }

  canUndoDocument(stack: CadDocument[]) {
    const top = stack[stack.length - 1];
    return !!top && !this.earlier.has(top);
  }

  canRedoDocument(stack: CadDocument[]) {
    const top = stack[stack.length - 1];
    return !!top && !this.earlierRedo.has(top);
  }

  canRedoDraft(stack: CadDocument[]) {
    const last = this.future[this.future.length - 1];
    return !!last && last.next === stack[stack.length - 1];
  }

  private replay(entry: Entry, top?: CadDocument) {
    entry.prevState.top = top;
    this.steps.push(entry);
    entry.prevState.replay.forEach(apply => apply());
  }

  /** A draft waits for any drawing edits undone after it. False delegates to the guarded document redo. */
  redoDraft(stack: CadDocument[], select?: (ids: Set<string>) => void) {
    if (!this.canRedoDraft(stack)) {
      this.requestedRedo = this.canRedoDocument(stack) ? stack[stack.length - 1] : undefined;
      return false;
    }
    const { entry } = this.future.pop()!;
    if (entry.prevState.selection) select?.(entry.prevState.selection);
    else this.replay(entry, this.top);
    return true;
  }

  /** null delegates just the newest in-panel document edit to the drawing's undo stack. */
  undo(stack: CadDocument[], selected: Set<string>) {
    let last = this.steps[this.steps.length - 1];
    if (this.canUndoDocument(stack) && last?.prevState.top !== stack[stack.length - 1]) return null;
    this.batch = undefined;
    if (!last && ((selected.size && this.name === 'ARRAY') || this.name === 'ARRAYEDIT')) {
      last = {
        prevState: { changes: [], replay: [], selection: this.name === 'ARRAY' ? selected : undefined },
        prevSelection: [],
        undoLog: `${this.name}: Last selection step undone.`,
      };
      this.steps.push(last);
    }
    const result = undoCommandStep(this.name, this.steps);
    // Consume an empty studio Undo at the opening boundary. A null result would undo the drawing.
    if (!last && this.name === 'AITOLASER') result.logs = [];
    this.steps = result.remaining;
    if (last?.prevState.applied) this.pendingPair = last;
    else if (last?.prevState.replay.length || last?.prevState.selection) this.future.push({ entry: last, next: this.next });
    result.previous?.changes.forEach(restore => restore());
    return result.previous?.applied && this.canUndoDocument(stack) ? null : result;
  }
}

export const PanelUndoContext = createContext<PanelUndo | null>(null);

/**
 * Like useState, for draft options only. Never record previews, messages or pointer motion. The third value sets the
 * field without an undo step of the panel: for a field that follows a change made outside the panel (mtext-lagfarve-01).
 */
export function usePanelState<T>(initial: T | (() => T)) {
  const panel = useContext(PanelUndoContext);
  const [value, setValue] = useState(initial);
  const previous = useRef(value);
  useLayoutEffect(() => {
    const before = previous.current;
    previous.current = value;
    if (!panel || Object.is(before, value)) return;
    const restore = (v: T) => {
      previous.current = v;
      setValue(() => v);
    };
    panel.record(() => restore(before), () => restore(value));
  }, [value, panel]);
  const follow = useCallback((v: T) => {
    previous.current = v;
    setValue(() => v);
  }, []);
  return [value, setValue, follow] as const;
}
