import { createContext, useContext, useLayoutEffect, useRef, useState } from 'react';
import type { CadDocument } from '@core/index';
import { undoCommandStep, type CommandStepUndoEntry } from '../engine/commandRunner';

type Restore = () => void;
type DraftStep = { changes: Restore[]; top?: CadDocument; applied?: boolean };

/**
 * One mounted command panel. Only its draft values live here, never in the saved drawing.
 * A panel which applies edits in place (e.g. CAM) can undo those edits, up to its opening
 * boundary. Compare snapshots, not stack lengths: the document stack can be capped.
 */
export class PanelUndo {
  private readonly earlier: WeakSet<CadDocument>;
  private steps: CommandStepUndoEntry<DraftStep>[] = [];
  private batch?: DraftStep;
  private top?: CadDocument;

  constructor(readonly name: string, stack: CadDocument[]) {
    this.earlier = new WeakSet(stack);
    this.top = stack[stack.length - 1];
  }

  sync(stack: CadDocument[]) {
    const next = stack[stack.length - 1];
    // React runs child layout effects first. A Plot fix changes its form and the drawing
    // in the same commit, so one Undo must restore both together.
    if (this.batch && next !== this.top && this.canUndoDocument(stack)) {
      this.batch.applied = true;
      this.batch.top = next;
    }
    this.top = next;
  }

  record(change: Restore) {
    // All fields updated by one interaction (e.g. X, Y, and their displayed strings) form one step.
    if (!this.batch) {
      const step = { changes: [], top: this.top };
      this.batch = step;
      this.steps.push({ prevState: step, undoLog: `${this.name}: Undid last step.` });
      if (this.steps.length > 100) this.steps.shift();
      queueMicrotask(() => { if (this.batch === step) this.batch = undefined; });
    }
    this.batch.changes.push(change);
  }

  canUndoDocument(stack: CadDocument[]) {
    const top = stack[stack.length - 1];
    return !!top && !this.earlier.has(top);
  }

  /** null delegates just the newest in-panel document edit to the drawing's undo stack. */
  undo(stack: CadDocument[], selected: Set<string>) {
    const last = this.steps[this.steps.length - 1];
    if (this.canUndoDocument(stack) && last?.prevState.top !== stack[stack.length - 1]) return null;
    this.batch = undefined;
    if (!last && ((selected.size && this.name === 'ARRAY') || this.name === 'ARRAYEDIT')) {
      this.steps.push({
        prevState: { changes: [] },
        prevSelection: [],
        undoLog: `${this.name}: Last selection step undone.`,
      });
    }
    const result = undoCommandStep(this.name, this.steps);
    this.steps = result.remaining;
    result.previous?.changes.forEach(restore => restore());
    return result.previous?.applied && this.canUndoDocument(stack) ? null : result;
  }
}

export const PanelUndoContext = createContext<PanelUndo | null>(null);

/** Like useState, for draft options only. Never record previews, messages or pointer motion. */
export function usePanelState<T>(initial: T | (() => T)) {
  const panel = useContext(PanelUndoContext);
  const [value, setValue] = useState(initial);
  const previous = useRef(value);
  useLayoutEffect(() => {
    const before = previous.current;
    previous.current = value;
    if (!panel || Object.is(before, value)) return;
    panel.record(() => {
      previous.current = before;
      setValue(() => before);
    });
  }, [value, panel]);
  return [value, setValue] as const;
}
