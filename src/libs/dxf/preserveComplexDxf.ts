import type { CadDocument, CadEntity, SaveOrigin } from '@core/index';
import { summarizeDxfExportSimplifications, writeSimpleDxfRecord, type DxfExportVersion } from './writer';

// Keep one immutable baseline only for verified desktop DXFs which a full export would simplify.
// Every save is relative to that baseline (including Undo). Native code separately checks the
// last on-disk revision. Neither Save As nor history copies inherit this association.
type Baseline = { bytes: Uint8Array; doc: CadDocument; key: string; version: DxfExportVersion };
const originals = new WeakMap<SaveOrigin, Baseline>();

export function rememberComplexDxf(origin: SaveOrigin | undefined, buf: ArrayBuffer, doc: CadDocument) {
  const key = origin?.destination?.key;
  if (!key || !origin?.dxfVersion || origin.protectExisting || !summarizeDxfExportSimplifications(doc).length) return;
  originals.set(origin, { bytes: new Uint8Array(buf), doc, key, version: origin.dxfVersion });
}

export function hasComplexDxf(origin: SaveOrigin): boolean {
  return originals.has(origin);
}

function equal(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  const left = a as Record<string, unknown>, right = b as Record<string, unknown>;
  return Object.keys(left).length === Object.keys(right).length &&
    Object.keys(left).every(k => Object.hasOwn(right, k) && equal(left[k], right[k]));
}

function content({entities, camera, modifiedAt, activeSpace, currentLayer, currentTextStyle, ...rest}: CadDocument) {
  return rest;
}

type Edit = { before: CadEntity; after?: CadEntity };
type Patch = { start: number; end: number; text: string };
const primitives = ['LINE', 'CIRCLE', 'ARC', 'LWPOLYLINE'];

function changeRecord(raw: string, edit: Edit): string | undefined {
  const {before, after} = edit;
  const rows = raw.split('\n');
  const kind = rows[1].trim();
  if (kind !== (before.type === 'polyline' ? 'LWPOLYLINE' : before.type.toUpperCase())) return;
  const fields = new Map<number, number[]>();
  for (let i = 0; i + 1 < rows.length; i += 2) {
    const code = Number(rows[i]);
    // Reject reactors, extension dictionaries, custom data, attributes and non-default OCS.
    if (code === 102 || code >= 1000 || (code === 66 && Number(rows[i+1]) !== 0) ||
        ((code === 210 || code === 220) && Number(rows[i+1]) !== 0) ||
        (code === 230 && Number(rows[i+1]) !== 1)) return;
    if (!fields.has(code)) fields.set(code, []);
    fields.get(code)!.push(i + 1);
  }
  if (!after) return primitives.includes(kind) || kind === 'TEXT' || kind === 'MTEXT' ? '' : undefined;
  const set = (code: number, values: number[]) => {
    const indices = fields.get(code);
    if (!indices || indices.length !== values.length || !values.every(Number.isFinite)) return false;
    indices.forEach((i,j) => {
      if (Number(rows[i]) !== values[j]) rows[i] = String(values[j]) + (rows[i].endsWith('\r') ? '\r' : '');
    });
    return true;
  };
  if (before.type === 'line' && after.type === 'line') {
    if (!equal({...before, p1: after.p1, p2: after.p2}, after) ||
        !set(10,[after.p1.x]) || !set(20,[after.p1.y]) || !set(11,[after.p2.x]) || !set(21,[after.p2.y])) return;
  } else if ((before.type === 'circle' || before.type === 'arc') && after.type === before.type) {
    if (!equal({...before, center: after.center, radius: after.radius}, after) || !(after.radius > 0) ||
        !set(10,[after.center.x]) || !set(20,[after.center.y]) || !set(40,[after.radius])) return;
  } else if (before.type === 'polyline' && after.type === 'polyline') {
    if (!equal({...before, vertices: after.vertices}, after) || before.vertices.length !== after.vertices.length ||
        !before.vertices.every((v,i) => v.bulge === after.vertices[i].bulge) ||
        !set(10,after.vertices.map(v => v.x)) || !set(20,after.vertices.map(v => v.y))) return;
  } else if (before.type === 'insert' && after.type === 'insert') {
    if (!equal({...before, position: after.position}, after) ||
        !set(10,[after.position.x]) || !set(20,[after.position.y])) return;
  } else if ((before.type === 'text' || before.type === 'mtext') && after.type === before.type) {
    const indices = fields.get(1);
    if (!equal({...before, text: after.text}, after) || fields.has(3) || indices?.length !== 1 ||
        rows[indices[0]].trim() !== before.text || /[\\{}%\x00-\x1f]/.test(after.text) ||
        !after.text.trim() || new TextEncoder().encode(after.text).length > 250) return;
    rows[indices[0]] = after.text + (rows[indices[0]].endsWith('\r') ? '\r' : '');
  } else return;
  return rows.join('\n');
}

// Scan group-code/value pairs without decoding the drawing to one giant string. Unchanged
// sections, object handles, table definitions and annotation data are copied byte for byte.
async function spliceRecords(base: Baseline, edits: Map<string, Edit>, added: CadEntity[]): Promise<Blob | undefined> {
  const {bytes, doc, version} = base;
  const patches: Patch[] = [];
  const decoder = new TextDecoder();
  let section = '', record = '', start = 0, handle = '', owner = '', model = '';
  let seed: Patch | undefined, expectSeed = false, max = '', insert = -1;
  let eof = false, nextYield = 8 << 20;
  const handleOf = (s: string) => s.replace(/^0+(?=[0-9A-F])/i, '').toUpperCase();
  const valid = (s: string) => /^[1-9A-F][0-9A-F]{0,15}$/.test(s);
  const seen = new Set<string>();
  for (let offset = 0; offset < bytes.length;) {
    if (offset >= nextYield) {
      nextYield = offset + (8 << 20);
      await new Promise(resolve => setTimeout(resolve, 0));
    }
    const pos = offset;
    const line = bytes.indexOf(10, pos);
    if (line < 0 || line - pos > 12) return;
    let code = 0, digits = false;
    for (let i = pos; i < line; i++) {
      const c = bytes[i];
      if (c >= 48 && c <= 57) { code = code * 10 + c - 48; digits = true; }
      else if (c !== 32 && c !== 13 && c !== 9) return;
    }
    if (!digits || eof) return;
    const end = bytes.indexOf(10, line + 1);
    offset = end < 0 ? bytes.length : end + 1;
    const valueEnd = offset - (end < 0 ? 0 : bytes[end-1] === 13 ? 2 : 1);
    const value = () => decoder.decode(bytes.subarray(line+1, valueEnd)).trim();
    if (code === 0) {
      const edit = edits.get(handle);
      if (edit) {
        if (section !== 'ENTITIES' || !model || owner !== model || seen.has(handle)) return;
        const text = changeRecord(new TextDecoder('utf-8', {fatal:true}).decode(bytes.subarray(start, pos)), edit);
        if (text === undefined) return;
        patches.push({start, end:pos, text});
        seen.add(handle);
      }
      record = value();
      start = pos;
      handle = owner = '';
      if (record === 'ENDSEC') {
        if (section === 'ENTITIES') {
          if (insert !== -1) return;
          insert = pos;
        }
        section = '';
      }
      if (record === 'EOF') eof = true;
    } else if (code === 2 && record === 'SECTION' && !section) {
      section = value();
    } else if (code === 2 && section === 'TABLES' && record === 'BLOCK_RECORD' && value().toUpperCase() === '*MODEL_SPACE') {
      if (model || !valid(handle)) return;
      model = handle;
    } else if (code === 9 && section === 'HEADER') {
      expectSeed = value() === '$HANDSEED';
    } else if (record === 'DIMSTYLE' ? code === 105 : code === 5) {
      const h = handleOf(value());
      if (section === 'HEADER') {
        if (expectSeed) {
          if (seed || !valid(h)) return;
          seed = {start: line+1, end:valueEnd, text:h};
          expectSeed = false;
        }
      } else {
        // SORTENTSTABLE uses further code 5 pairs as sort keys, not object IDs.
        if (!valid(h) || (handle && record !== 'SORTENTSTABLE')) return;
        if (!handle) handle = h;
        if (added.length && (h.length > max.length || h.length === max.length && h > max)) max = h;
      }
    } else if (code === 330 || (edits.size && ((code >= 320 && code <= 369) ||
        (code >= 390 && code <= 399) || code === 1005 || code === 480 || code === 481))) {
      const ref = handleOf(value());
      if (edits.has(ref)) return;
      if (code === 330) owner = ref;
    }
  }
  if (!eof || insert < 0 || !model || seen.size !== edits.size) return;
  if (added.length) {
    if (!seed) return;
    let next = BigInt('0x'+seed.text);
    const last = BigInt('0x'+max);
    if (next <= last) next = last + 1n;
    if (next + BigInt(added.length) >= 0xFFFFFFFFFFFFFFFFn) return;
    const records: string[] = [];
    for (const e of added) {
      const text = writeSimpleDxfRecord(doc, e, version, model, (next++).toString(16).toUpperCase());
      if (!text) return;
      records.push(text);
    }
    patches.push({...seed, text:next.toString(16).toUpperCase()});
    const text = records.join('');
    patches.push({start:insert, end:insert, text:bytes[bytes.indexOf(10)-1] === 13 ? text.replace(/\n/g, '\r\n') : text});
  }
  const parts: BlobPart[] = [];
  let from = 0;
  for (const patch of patches.sort((a,b) => a.start-b.start)) {
    parts.push(bytes.subarray(from,patch.start) as BlobPart, patch.text);
    from = patch.end;
  }
  parts.push(bytes.subarray(from) as BlobPart);
  return new Blob(parts, {type:'application/dxf'});
}

export async function preserveComplexDxf(origin: SaveOrigin, doc: CadDocument): Promise<Blob | undefined> {
  const base = originals.get(origin);
  if (!base || base.key !== origin.destination?.key || origin.protectExisting || origin.copy ||
      !equal(content(base.doc), content(doc))) return;
  const edits = new Map<string, Edit>();
  const current = new Map(doc.entities.map(e => [e.id,e]));
  if (current.size !== doc.entities.length) return;
  let i = 0;
  for (const before of base.doc.entities) {
    const after = current.get(before.id);
    if (after && after !== doc.entities[i++]) return; // Changed draw order.
    if (equal(before, after)) continue;
    if (!before.dxfHandle || edits.has(before.dxfHandle)) return;
    if (base.version === 'AC1015' && (after?.type === 'text' || after?.type === 'mtext') && /[^\x20-\x7e]/.test(after.text)) return;
    edits.set(before.dxfHandle, {before, after});
  }
  const added = doc.entities.slice(i);
  if (added.some(e => !doc.layers.some(l => l.name === e.layer))) return;
  // A PDF underlay is left out of a DXF (underlag-i-dxf-01): the normal save names it first, never a silent splice.
  if (added.some(e => e.type === 'pdfunderlay')) return;
  // A new picture needs its IMAGEDEF and classes (billede-i-dxf-01): the normal writer links it, never a frame.
  if (added.some(e => e.type === 'image')) return;
  if (!edits.size && !added.length) return new Blob([base.bytes as BlobPart], {type:'application/dxf'});
  try {
    return await spliceRecords(base, edits, added);
  } catch {
    return; // Unsupported encoding or record. Never substitute a lossy overwrite.
  }
}
