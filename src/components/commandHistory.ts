export type LogEntry = { readonly id: number; readonly raw: string };
export type LogOrigin = 'user' | 'passive';
export interface HistoryState {
  readonly entries: LogEntry[];
  readonly follow: number;
}

// Each dispatch trims the previous history, never the incoming batch.
export function appendHistory(previous: LogEntry[], batch: LogEntry[], opening = false): LogEntry[] {
  if (!batch.length) return previous;
  const kept = opening ? previous.filter(entry => !entry.raw.startsWith('Loaded sample "')) : previous;
  return kept.slice(-500).concat(batch);
}

// User-driven writes return the history pane to the newest line; passive/background
// lines leave a manual scroll position untouched.
export function commitHistory(
  state: HistoryState,
  batch: LogEntry[],
  options: { opening?: boolean; origin?: LogOrigin } = {},
): HistoryState {
  if (!batch.length) return state;
  const entries = appendHistory(state.entries, batch, options.opening ?? false);
  const follow = options.origin === 'passive' ? state.follow : state.follow + 1;
  return { entries, follow };
}

export function requestFollow(state: HistoryState): HistoryState {
  return { entries: state.entries, follow: state.follow + 1 };
}

export function clearHistory(state: HistoryState): HistoryState {
  return { entries: [], follow: state.follow + 1 };
}

// null follows the bottom. A partially visible first row has a negative offset.
export type ReadingPosition = { id: number; top: number } | null;

export function readPosition(
  ids: readonly number[], scrollTop: number, maxScroll: number,
  bounds: (index: number) => { top: number; bottom: number },
): ReadingPosition {
  if (maxScroll - scrollTop <= 2) return null;
  let lo = 0, hi = ids.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (bounds(mid).bottom <= 0) lo = mid + 1;
    else hi = mid;
  }
  return lo < ids.length ? { id: ids[lo], top: bounds(lo).top } : null;
}

export function resolvePosition(
  anchor: ReadingPosition, before: readonly number[], after: readonly number[],
) {
  if (!anchor || !after.length) return { kind: 'bottom' } as const;
  const index = after.indexOf(anchor.id);
  if (index >= 0) return { kind: 'retained', index, top: anchor.top } as const;

  // The compact window, sample filter or retention limit removed this occurrence.
  const survivors = new Set(after);
  const old = before.indexOf(anchor.id);
  for (let i = old + 1; i < before.length; i++) {
    if (survivors.has(before[i])) return { kind: 'lost', index: after.indexOf(before[i]), top: 0 } as const;
  }
  for (let i = old - 1; i >= 0; i--) {
    if (survivors.has(before[i])) return { kind: 'lost', index: after.indexOf(before[i]), top: 0 } as const;
  }
  // Filtering can bring older rows back into the compact window. Both panes
  // end at the newest occurrence, and IDs increase across batches.
  const previousLastId = before[before.length - 1];
  const firstNew = after.findIndex(id => id > previousLastId);
  return { kind: 'lost', index: firstNew < 0 ? 0 : firstNew, top: 0 } as const;
}

// Use the measured position after layout, including any native scroll anchoring.
export function correctedScroll(scroll: number, row: { top: number; height: number }, offset: number) {
  // A row that lost entire wrapped lines may no longer reach the viewport.
  return scroll + row.top - (offset + row.height > 0 ? offset : 0);
}
