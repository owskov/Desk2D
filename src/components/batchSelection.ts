import type { CadDocument } from '@core/index';
import type { BatchTabSource } from '@export/batchFileOps';

type Tab = {
  tabId: string;
  doc: CadDocument;
  sourceFileName?: string;
  beditSession?: { savedDoc: CadDocument } | null;
};

export function batchSource(tab: Tab) {
  return {
    tabId: tab.tabId,
    doc: tab.beditSession?.savedDoc ?? tab.doc,
    sourceFileName: tab.sourceFileName,
  };
}

/** A selected drawing; Export All as PDF also gets its PDF dialog choices (`BatchTabSource`). */
export type BatchSource = ReturnType<typeof batchSource> & Pick<BatchTabSource, 'plotChoices' | 'modelTitleBlock'>;

// Match the one-based drawing numbers in Batch without changing file names or selection keys.
export function drawingTabLabels(tabs: readonly { displayFileName: string }[]): string[] {
  const counts = new Map<string, number>();
  const keys = tabs.map(tab => tab.displayFileName.toLowerCase());
  for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);
  return tabs.map(({ displayFileName }, i) =>
    counts.get(keys[i]) === 1 ? displayFileName : `${i + 1}. ${displayFileName}`);
}

// Keep the order shown in the dialog. Never substitute a drawing by name or document id.
export function batchSelectionIsCurrent(selection: readonly BatchSource[], tabs: readonly Tab[]) {
  const live = new Map(tabs.map(tab => [tab.tabId, batchSource(tab)]));
  return selection.length > 0 && live.size === tabs.length && selection.every(source => {
    const current = live.get(source.tabId);
    live.delete(source.tabId);
    return current?.doc === source.doc && current.sourceFileName === source.sourceFileName;
  });
}
