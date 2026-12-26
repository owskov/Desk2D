import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';

/** The drawing just opened from DWG Compare's "Open drawing to compare →": its tab, and a count per open. */
export interface CompareOpened { tabId: string; n: number }

/**
 * "Open drawing to compare →" in DWG Compare (sammenlign-panel-01). The dialog stays open while the file picker is
 * shown. The opened drawing gets its own tab as usual; the drawing Compare was started on is made active again
 * before the next paint, and the opened tab is handed to the dialog as the drawing to compare with. A cancelled
 * picker (or closing Compare) forgets it all, so nothing happens.
 */
export function useCompareOpen(opts: {
  dialog: string | null;
  activeTabId: string;
  tabIds: readonly string[];
  /** The classic file input: its `cancel` event says the picker was closed without a file. */
  fileInputRef: RefObject<HTMLInputElement | null>;
  setActiveTabIdx: (index: number) => void;
  /** The app's Open… dialog; calls `onCancel` when the user closes it without choosing a file. */
  openFiles: (onCancel: () => void) => void;
}): { startCompareOpen: () => void; compareOpened: CompareOpened | null } {
  const { dialog, activeTabId, tabIds, fileInputRef, setActiveTabIdx, openFiles } = opts;
  const openRef = useRef(openFiles);
  openRef.current = openFiles;
  const pending = useRef<{ returnTabId: string } | null>(null);
  const activeRef = useRef(activeTabId);
  activeRef.current = activeTabId;
  const count = useRef(0);
  const [compareOpened, setCompareOpened] = useState<CompareOpened | null>(null);

  const startCompareOpen = useCallback(() => {
    const request = { returnTabId: activeRef.current };
    pending.current = request;
    openRef.current(() => { if (pending.current === request) pending.current = null; });
  }, []);

  useEffect(() => {
    const input = fileInputRef.current;
    if (!input) return;
    const forget = () => { pending.current = null; };
    input.addEventListener('cancel', forget);
    return () => input.removeEventListener('cancel', forget);
  }, [fileInputRef]);

  useEffect(() => {
    if (dialog === 'compare') return;
    pending.current = null;
    setCompareOpened(null);
  }, [dialog]);

  useLayoutEffect(() => {
    const p = pending.current;
    if (!p || dialog !== 'compare' || activeTabId === p.returnTabId) return;
    pending.current = null;
    const back = tabIds.indexOf(p.returnTabId);
    if (back < 0) return;
    setCompareOpened({ tabId: activeTabId, n: ++count.current });
    setActiveTabIdx(back);
  }, [dialog, activeTabId, tabIds, setActiveTabIdx]);

  return { startCompareOpen, compareOpened };
}
