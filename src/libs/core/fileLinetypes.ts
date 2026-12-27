import { isComplexLinetype, isKeptComplexLinetype, linetypeBaseIn, writesOwnLinetype } from './linetypePatterns';
import type { OpenReplacements } from './openReplacements';
import type { CadDocument, CadEntity, Layer } from './types';

// linjetyper-bevares-01: after a DXF or DWG is read, the file's own linetypes are kept where the drawing can keep them.
// The readers keep the file's name beside the built-in (`linetypeName`) also when the name says nothing (FENCE).
// Here a simple one gets the built-in its pattern looks like, so it is drawn with its pattern and saved under its name;
// a name the file has no definition for is dropped as before. What is kept is no longer counted as replaced.

type Styled = { linetype: string; linetypeName?: string };

function settle(o: Styled, doc: CadDocument): void {
  const name = o.linetypeName;
  if (name === undefined || o.linetype !== 'CONTINUOUS') return;
  const s = doc.settings;
  if (isComplexLinetype(s, name)) {
    // Text or shapes: drawn as before (its name says which built-in, else a full line); kept only when the file's
    // definition is (DXF), else saved as the built-in, as before.
    if (!isKeptComplexLinetype(s, name)) delete o.linetypeName;
    return;
  }
  if (!writesOwnLinetype(s, name)) {
    delete o.linetypeName;
    return;
  }
  o.linetype = linetypeBaseIn(s, name);
}

function settleList(list: readonly CadEntity[] | undefined, doc: CadDocument, seen: Set<object>): void {
  if (!list) return;
  for (const e of list) {
    if (seen.has(e)) continue;
    seen.add(e);
    settle(e as Styled, doc);
    if (e.type === 'xref') {
      for (const l of e.layers ?? []) settle(l as Styled, doc);
      settleList(e.entities, doc, seen);
    }
  }
}

/** Settle the file linetypes of a drawing just read (mutates the fresh objects), and drop what is kept from `replaced`. */
export function settleFileLinetypes(doc: CadDocument, replaced?: OpenReplacements): void {
  const s = doc.settings;
  if (s.linetypeUnits !== 'drawing') return;
  const seen = new Set<object>();
  for (const l of doc.layers as Layer[]) settle(l as Styled, doc);
  settleList(doc.entities, doc, seen);
  for (const b of Object.values(doc.blocks ?? {})) settleList(b.entities, doc, seen);
  for (const layout of doc.layouts ?? []) settleList(layout.paperEntities, doc, seen);
  if (!replaced) return;
  for (const [key, entry] of Object.entries(replaced.linetypes)) {
    if (!writesOwnLinetype(s, key)) continue;
    // Kept with its text or shapes for a DXF save, but drawn without them: said apart, not as replaced.
    if (isKeptComplexLinetype(s, key)) (replaced.drawnPlain ??= []).push(entry.name || key);
    delete replaced.linetypes[key];
  }
}
