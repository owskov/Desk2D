import { useSyncExternalStore } from 'react';
import { readMyBlocks, subscribeMyBlocks, type MyBlockEntry } from '@export/myBlocks';

const NONE: MyBlockEntry[] = [];
// Read storage once per change, not on every render.
let snapshot: MyBlockEntry[] | null = null;
subscribeMyBlocks(() => {
  snapshot = null;
});
const subscribe = (onChange: () => void) =>
  subscribeMyBlocks(() => {
    snapshot = null;
    onChange();
  });
const getSnapshot = () => (snapshot ??= readMyBlocks());

/** My Blocks as stored on this computer; re-renders when they change here or in another tab. */
export function useMyBlocks(): MyBlockEntry[] {
  return useSyncExternalStore(subscribe, getSnapshot, () => NONE);
}

/** The current My Blocks outside React (same snapshot the hook shows). */
export function currentMyBlocks(): MyBlockEntry[] {
  return getSnapshot();
}
