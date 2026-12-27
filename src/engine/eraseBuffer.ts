import { cloneEntity, type CadDocument, type CadEntity, type HatchEntity } from '@core/index';
import { collectLinetypeKeys, withPastedLinetypes } from '@core/linetypePatterns';
import type { LinetypeDefinition } from '@core/types';
import { entityTableReferences } from '@core/modifyOps';
import { addPastedTables } from '@core/pasteTables';
import { fitIncomingTableNames, freeCaseName, sameBlockContent, tableNameKey, type IncomingTables } from '@core/tableNames';
import { solveConstraintsSafe } from '@parametric/index';
import type { CommandActionResult } from './commandRunner';

interface ErasedBoundary {
  index: number;
  loop: HatchEntity['loops'][number];
  sources: CadEntity[];
}

/** Session-local only. Retain the referenced records, never the whole drawing or its undo history. */
export interface EraseBuffer extends IncomingTables {
  boundaries: Map<string, ErasedBoundary[]>;
  constraints: NonNullable<CadDocument['constraints']>;
  blockOrder: string[];
  patterns: Record<string, number[]>;
  /** Their spelling, description and text or shapes (linjetyper-bevares-01); missing in buffers from before. */
  definitions?: Record<string, LinetypeDefinition>;
}

function join<T extends { id: string }>(earlier: readonly T[], later: T[]): T[] {
  const ids = new Set(later.map((x) => x.id));
  return [...earlier.filter((x) => !ids.has(x.id)), ...later];
}

export function nextEraseBuffer(
  doc: CadDocument, buffer: EraseBuffer | null,
  res: Pick<CommandActionResult, 'erasedEntities' | 'erasedConstraints' | 'appendErased'>,
): EraseBuffer | null {
  if (!res.erasedEntities?.length) return buffer;
  const previous = res.appendErased && buffer;
  const entities = previous ? join(previous.entities, res.erasedEntities) : res.erasedEntities;
  const constraints = res.erasedConstraints ?? [];
  // Capture the complete chain on the first pick, before sync detaches it. A later
  // pick in this ERASE can remove another member after the link has disappeared.
  const boundaries = new Map(previous ? previous.boundaries : undefined);
  const erased = new Set(res.erasedEntities.map((e) => e.id));
  let byId: Map<string, CadEntity> | undefined;
  for (const e of doc.entities) {
    if (e.type !== 'hatch' && e.type !== 'gradient') continue;
    e.associativeLoopGroups?.forEach((group, index) => {
      const loop = (e.associativeBoundary?.loops ?? e.loops)[index];
      if (!loop || !group?.some((id) => erased.has(id))) return;
      byId ??= new Map(doc.entities.map((source) => [source.id, source]));
      const sources = group.map((id) => byId!.get(id));
      if (sources.every((s): s is CadEntity => !!s)) {
        boundaries.set(e.id, [...(boundaries.get(e.id) ?? []), { index, loop, sources }]);
      }
    });
  }
  const refs = entityTableReferences(doc);
  for (const e of entities) refs.visitEntity(e);
  const blocks = Object.fromEntries(refs.blocks.map((b) => [b.name, b]));
  const layers = doc.layers.filter((l) => refs.usedLayers.has(tableNameKey(l.name)));
  const patterns = doc.settings.linetypePatterns;
  const defs = doc.settings.linetypeDefinitions;
  const keys = patterns || defs ? new Set(collectLinetypeKeys(entities, layers, blocks)) : undefined;
  if (keys) for (const l of layers) keys.add(l.linetypeName ?? l.linetype);
  return {
    entities, blocks, layers, boundaries,
    constraints: previous ? join(previous.constraints, constraints) : constraints,
    blockOrder: refs.blocks.map((b) => b.name),
    textStyles: (doc.textStyles ?? []).filter((s) => refs.textStyles.has(tableNameKey(s.name))),
    dimStyles: (doc.dimStyles ?? []).filter((s) => refs.dimStyles.has(tableNameKey(s.name))),
    patterns: Object.fromEntries(Object.entries(patterns ?? {}).filter(([key]) => keys?.has(key))),
    definitions: Object.fromEntries(Object.entries(defs ?? {}).filter(([key]) => keys?.has(key))),
  };
}

/** Resolve children first: changing a child's name can make its parent a different block too. */
function fitErasedBlocks(doc: CadDocument, buffer: EraseBuffer): IncomingTables {
  if (!buffer.blockOrder.length) return buffer;
  const host = new Map(Object.keys(doc.blocks).map((name) => [tableNameKey(name), name]));
  const taken = new Set([...host.keys(), ...buffer.blockOrder.map(tableNameKey)]);
  const names = new Map<string, string>();
  const remap = (e: CadEntity): CadEntity => {
    if (e.type === 'xref') return { ...e, entities: e.entities.map(remap) };
    if ((e.type !== 'insert' && e.type !== 'leader') || !e.blockName) return e;
    const blockName = names.get(tableNameKey(e.blockName));
    return blockName && blockName !== e.blockName ? { ...e, blockName } : e;
  };
  const missing = new Map<string, CadDocument['blocks'][string]>();
  for (const name of buffer.blockOrder) {
    const key = tableNameKey(name);
    const def = buffer.blocks[name];
    const current = host.get(key);
    const entities = def.entities.map(remap);
    const restored = entities.some((e, i) => e !== def.entities[i]) ? { ...def, entities } : def;
    if (current && (doc.blocks[current] === restored || sameBlockContent(doc.blocks[current], restored))) {
      names.set(key, current);
      continue;
    }
    const to = current ? freeCaseName(name, taken) : name;
    names.set(key, to);
    missing.set(to, { ...restored, name: to });
  }
  return { ...buffer, blocks: Object.fromEntries(missing), entities: buffer.entities.map(remap) };
}

/** Restore objects and missing definitions together, preserving IDs so dimensions and hatches reconnect. */
export function restoreErased(doc: CadDocument, buffer: EraseBuffer): { doc: CadDocument; log: string } {
  const { incoming } = fitIncomingTableNames(doc, fitErasedBlocks(doc, buffer));
  const tables = addPastedTables(doc, incoming);
  const existingIds = new Set(doc.entities.map((e) => e.id));
  const restore = incoming.entities.map((e) => cloneEntity(e, existingIds.has(e.id)));
  const definitions = buffer.definitions && Object.keys(buffer.definitions).length ? buffer.definitions : undefined;
  const settings = Object.keys(buffer.patterns).length || definitions
    ? withPastedLinetypes(doc.settings, { ...(Object.keys(buffer.patterns).length ? { patterns: buffer.patterns } : {}), definitions })
    : doc.settings;
  let running: CadDocument = { ...doc, ...tables, settings, entities: [...doc.entities, ...restore] };
  const allIds = new Set(running.entities.map((e) => e.id));
  if (buffer.boundaries.size) {
    const restoredIds = new Set(restore.map((e) => e.id));
    const current = new Map(doc.entities.map((e) => [e.id, e]));
    const erased = new Set(buffer.entities.map((e) => e.id));
    running.entities = running.entities.map((e) => {
      const links = buffer.boundaries.get(e.id);
      if (!links || (e.type !== 'hatch' && e.type !== 'gradient')) return e;
      const loops = e.associativeBoundary?.loops ?? e.loops;
      const groups = e.associativeLoopGroups?.slice() ?? loops.map(() => null);
      for (const { index, loop, sources } of links) {
        // Never snap an edited fill back or bind it to a replacement with a reused ID.
        if (groups[index] || e.associativeIds?.[index] || loops[index] !== loop) continue;
        if (sources.every((s) => erased.has(s.id) ? restoredIds.has(s.id) : current.get(s.id) === s)) {
          groups[index] = sources.map((s) => s.id);
        }
      }
      return groups.some(Boolean) ? { ...e, associativeLoopGroups: groups } : e;
    });
  }
  const existingConIds = new Set((doc.constraints ?? []).map((c) => c.id));
  let restoredCons = 0;
  for (const c of buffer.constraints) {
    if (existingConIds.has(c.id) || !c.entityIds.every((id) => allIds.has(id))) continue;
    const trial: CadDocument = { ...running, constraints: [...(running.constraints ?? []), c] };
    if (!solveConstraintsSafe(trial, { scopeEntityIds: new Set(c.entityIds) }).rolledBack) {
      running = trial;
      restoredCons++;
    }
  }
  return {
    doc: running,
    log: `OOPS: Restored ${restore.length} erased object(s)${restoredCons > 0 ? ` and ${restoredCons} constraint(s)` : ''}.`,
  };
}
