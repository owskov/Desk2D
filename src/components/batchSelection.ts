import type { CadDocument } from '@core/index';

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

export type BatchSource = ReturnType<typeof batchSource>;

// Keep the order shown in the dialog. Never substitute a drawing by name or document id.
export function batchSelectionIsCurrent(selection: readonly BatchSource[], tabs: readonly Tab[]) {
  const live = new Map(tabs.map(tab => [tab.tabId, batchSource(tab)]));
  return selection.length > 0 && live.size === tabs.length && selection.every(source => {
    const current = live.get(source.tabId);
    live.delete(source.tabId);
    return current?.doc === source.doc && current.sourceFileName === source.sourceFileName;
  });
}
