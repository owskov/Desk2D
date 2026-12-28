import type { IsoLinkDef } from './types';

// A cleanup can remove a duplicate and then join its survivor, all before
// syncIsoLinks sees the drawing. Retain the old source IDs for this edit only.
// The map never enters a project file or changes the previous Undo snapshot.
const previousSources = new WeakMap<IsoLinkDef, Map<string, string[]>>();

export function priorIsoSources(link: IsoLinkDef, id: string): readonly string[] {
  return previousSources.get(link)?.get(id) ?? [id];
}

export function followIsoDuplicates(links: IsoLinkDef[], duplicates: ReadonlyMap<string, string>): IsoLinkDef[] {
  return links.map(link => {
    if (!link.sourceIds.some(id => duplicates.has(id))) return link;
    const previous = new Map<string, string[]>();
    for (const id of link.sourceIds) {
      let survivor = id;
      // Exact and near-duplicate passes can both replace the same source.
      while (duplicates.has(survivor)) survivor = duplicates.get(survivor)!;
      const group = previous.get(survivor);
      if (group) group.push(id);
      else previous.set(survivor, [id]);
    }
    const result = { ...link, sourceIds: [...previous.keys()] };
    previousSources.set(result, previous);
    return result;
  });
}
