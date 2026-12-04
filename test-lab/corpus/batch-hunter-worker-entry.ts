import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parentPort } from 'node:worker_threads';
import { getLibreDwg, parseDwg } from '@dwg/reader';
import { decodeDxfBytes, parseDxfWithStats } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { deserializeProject, importSvgToCadDocument, importPdfToCadDocument } from '@export/index';
import { entityBBox, type CadDocument, type CadEntity } from '@core/index';

function findNonFiniteInEntity(e: CadEntity, scopePrefix = ''): string | null {
  const seen = new WeakSet<object>();
  const stack: Array<{ v: unknown; k: string }> = [{ v: e, k: scopePrefix ? `${scopePrefix}.${e.type}` : e.type }];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    const v = cur.v;
    if (typeof v === 'number') {
      if (!Number.isFinite(v)) return `${cur.k}=${String(v)}`;
    } else if (Array.isArray(v)) {
      if (seen.has(v)) continue;
      seen.add(v);
      for (let i = 0; i < v.length; i++) {
        stack.push({ v: v[i], k: `${cur.k}[${i}]` });
      }
    } else if (v && typeof v === 'object') {
      if (seen.has(v)) continue;
      seen.add(v);
      for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
        if (k === 'id' || k === 'text' || k === 'rawText' || k === 'dataUrl') continue;
        stack.push({ v: val, k: `${cur.k}.${k}` });
      }
    }
  }
  return null;
}

function scanDocForNonFinite(doc: CadDocument): string | null {
  for (const e of doc.entities ?? []) {
    const hit = findNonFiniteInEntity(e, 'model');
    if (hit) return hit;
  }
  for (const l of doc.layouts ?? []) {
    for (const pe of l.paperEntities ?? []) {
      const hit = findNonFiniteInEntity(pe, `layout:${l.name}`);
      if (hit) return hit;
    }
  }
  for (const [bName, blk] of Object.entries(doc.blocks ?? {})) {
    for (const be of blk?.entities ?? []) {
      const hit = findNonFiniteInEntity(be, `block:${bName}`);
      if (hit) return hit;
    }
  }
  return null;
}

function isAsciiDxfEntitiesSectionEmpty(dxfText: string): boolean {
  const m = /(?:^|\r?\n)\s*0\r?\nSECTION\r?\n\s*2\r?\nENTITIES\r?\n([\s\S]*?)0\r?\nENDSEC/i.exec(dxfText);
  if (!m) return false;
  const body = m[1].trim();
  if (body.length === 0) return true;
  // Check if ENTITIES section contains only Paper Space VIEWPORT records (standard empty AutoCAD template)
  const lines = body.split(/\r?\n/);
  const types: string[] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    if (lines[i].trim() === '0') {
      types.push(lines[i + 1].trim().toUpperCase());
    }
  }
  return types.length > 0 && types.every((t) => t === 'VIEWPORT');
}

async function isBinaryDwgSpaceEmpty(bytes: Uint8Array): Promise<boolean> {
  try {
    const libredwg = await getLibreDwg();
    const { Dwg_File_Type } = await import('@mlightcad/libredwg-web');
    const arrayBuffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    const dwgPtr = libredwg.dwg_read_data(arrayBuffer, Dwg_File_Type.DWG) ?? 0;
    if (!dwgPtr) return false;
    try {
      const ld = libredwg as any;
      const numObjs = Number(ld.dwg_get_num_objects?.(dwgPtr) ?? 0);
      let sawSpace = false;
      for (let i = 0; i < numObjs; i++) {
        const obj = ld.dwg_get_object?.(dwgPtr, i);
        if (!obj) continue;
        const objName = String(ld.dwg_object_get_dxfname?.(obj) ?? ld.dwg_object_get_name?.(obj) ?? '').toUpperCase();
        if (objName !== 'BLOCK_HEADER') continue;
        const bhTio = ld.dwg_object_to_object_tio?.(obj);
        if (!bhTio) continue;
        const spaceName = String(ld.dwg_dynapi_entity_data?.(bhTio, 'name') ?? '').trim().toUpperCase();
        if (spaceName !== '*MODEL_SPACE' && !spaceName.startsWith('*PAPER_SPACE')) continue;
        sawSpace = true;
        let cur = ld.get_first_owned_entity?.(obj);
        while (cur) {
          const entType = String(ld.dwg_object_get_dxfname?.(cur) ?? ld.dwg_object_get_name?.(cur) ?? '').toUpperCase();
          // Default Paper Space VIEWPORT records in empty .dwt templates are layout frames, not drawing geometry
          if (entType !== 'VIEWPORT') return false;
          cur = ld.get_next_owned_entity?.(obj, cur);
        }
      }
      return sawSpace;
    } finally {
      try {
        libredwg.dwg_free(dwgPtr);
      } catch {
        // ignore free error
      }
    }
  } catch {
    return false;
  }
}

function summarizeDoc(doc: CadDocument, doRoundTrip: boolean) {
  const modelCount = doc.entities.length;
  const paperCount = (doc.layouts ?? []).reduce((acc, l) => acc + (l.paperEntities?.length ?? 0), 0);
  const blockCount = Object.keys(doc.blocks ?? {}).length;
  const layerCount = (doc.layers ?? []).length;
  const layoutCount = (doc.layouts ?? []).length;

  let nanHit: string | null = scanDocForNonFinite(doc);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const entityTypes: Record<string, number> = {};

  for (let i = 0; i < doc.entities.length; i++) {
    const e = doc.entities[i];
    entityTypes[e.type] = (entityTypes[e.type] || 0) + 1;
    if (i < 5000) {
      const bb = entityBBox(e, doc);
      if (bb) {
        if (Number.isFinite(bb.minX) && bb.minX < minX) minX = bb.minX;
        if (Number.isFinite(bb.minY) && bb.minY < minY) minY = bb.minY;
        if (Number.isFinite(bb.maxX) && bb.maxX > maxX) maxX = bb.maxX;
        if (Number.isFinite(bb.maxY) && bb.maxY > maxY) maxY = bb.maxY;
      }
    }
  }

  let dxfOutError: string | null = null;
  let dxfOutBytes = 0;
  let roundTripAttempted = false;
  let roundTripReparsedOk = false;
  let roundTripCountPreserved = false;
  let roundTripReparsedEntities: number | null = null;
  let roundTripEntityDelta: number | null = null;
  const totalEntities = modelCount + paperCount;
  if (doRoundTrip && totalEntities > 0 && totalEntities <= 12000) {
    roundTripAttempted = true;
    try {
      const out = writeDxf(doc);
      dxfOutBytes = out.length;
      if (out.includes('NaN') || out.includes('Infinity')) {
        dxfOutError = 'writeDxf emitted NaN/Infinity';
      } else {
        const reparsed = parseDxfWithStats(out, 'roundtrip.dxf').doc;
        const reparsedNan = scanDocForNonFinite(reparsed);
        const reparsedTotal =
          reparsed.entities.length +
          (reparsed.layouts ?? []).reduce((acc, l) => acc + (l.paperEntities?.length ?? 0), 0);
        roundTripReparsedEntities = reparsedTotal;
        roundTripEntityDelta = reparsedTotal - totalEntities;
        if (reparsedNan) {
          dxfOutError = `Round-trip reparsed DXF has non-finite coordinate: ${reparsedNan}`;
        } else if (reparsedTotal === 0) {
          dxfOutError = `Round-trip reparsed DXF lost all ${totalEntities} entities`;
        } else {
          roundTripReparsedOk = true;
          roundTripCountPreserved = reparsedTotal === totalEntities;
        }
      }
    } catch (err: unknown) {
      dxfOutError = (err instanceof Error ? err.message : String(err)).slice(0, 220);
    }
  }

  const maxAbsCoord =
    Number.isFinite(minX) && Number.isFinite(maxX)
      ? Math.max(Math.abs(minX), Math.abs(minY), Math.abs(maxX), Math.abs(maxY))
      : 0;

  return {
    modelCount,
    paperCount,
    totalEntities,
    layerCount,
    blockCount,
    layoutCount,
    entityTypes,
    maxAbsCoord,
    bbox: Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null,
    nanHit,
    dxfOutBytes,
    dxfOutError,
    roundTripAttempted,
    roundTripReparsedOk,
    roundTripCountPreserved,
    roundTripReparsedEntities,
    roundTripEntityDelta,
  };
}

function isBinaryDwgHeader(bytes: Uint8Array): boolean {
  if (bytes.length < 6) return false;
  const sig = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5]);
  return /^(AC10\d\d|MC0\.0)$/.test(sig);
}

async function evalOne(filePath: string, doRoundTrip: boolean) {
  const t0 = Date.now();
  const ext = path.extname(filePath).toLowerCase();
  const baseName = path.basename(filePath);
  const stat = fs.statSync(filePath);
  if (stat.size === 0) {
    return {
      ok: false,
      category: 'empty_0b',
      error: 'Empty 0-byte file',
      sha256: crypto.createHash('sha256').update(Buffer.alloc(0)).digest('hex'),
      sizeBytes: 0,
      ms: Date.now() - t0,
    };
  }
  const buf = fs.readFileSync(filePath);
  const fileSha256 = crypto.createHash('sha256').update(buf).digest('hex');
  const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  const isDwgMagic = isBinaryDwgHeader(bytes);
  const dwgMagic = isDwgMagic ? String.fromCharCode(...bytes.subarray(0, 6)) : null;

  try {
    let doc: CadDocument;
    let skippedCount = 0;
    let recoveredWithError: number | null = null;
    let decodedDxfText: string | null = null;
    let detectedFormat = ext.replace('.', '');
    let detectedVersion = dwgMagic || 'UNKNOWN';

    if (ext === '.dwg' || ((ext === '.dwt' || ext === '.dxf') && isDwgMagic)) {
      const parsed = await parseDwg(bytes, baseName);
      doc = parsed.doc;
      skippedCount = parsed.unknownEntityCount;
      recoveredWithError = parsed.recoveredWithError ?? null;
      detectedVersion = parsed.version;
      if (ext === '.dxf' && isDwgMagic) detectedFormat = 'dwg_misnamed_dxf';
      else if (ext === '.dwt' && isDwgMagic) detectedFormat = 'dwg_dwt';
    } else if (ext === '.dxf') {
      const isBin =
        bytes.length >= 22 &&
        String.fromCharCode(...bytes.subarray(0, 18)) === 'AutoCAD Binary DXF';
      const text = decodeDxfBytes(bytes);
      decodedDxfText = text;
      const verMatch = /\$ACADVER\s+\d+\s+(AC\d{4})/i.exec(text.slice(0, 16384));
      detectedVersion = isBin ? 'BINARY_DXF' : verMatch ? verMatch[1].toUpperCase() : text.includes('HEADER') ? 'HEADER_NO_ACADVER' : 'NO_HEADER_SECTION';
      const res = parseDxfWithStats(text, baseName);
      doc = res.doc;
      skippedCount = res.skippedCount;
    } else if (ext === '.dwt' || ext === '.f2d') {
      const text = new TextDecoder('utf-8').decode(bytes);
      doc = deserializeProject(text);
      detectedVersion = 'F2D_JSON';
    } else if (ext === '.svg') {
      const text = new TextDecoder('utf-8').decode(bytes);
      doc = importSvgToCadDocument(text, baseName).doc;
      detectedVersion = 'SVG_1_1';
    } else if (ext === '.pdf') {
      const res = await importPdfToCadDocument(bytes, baseName);
      doc = res.doc;
      detectedVersion = 'PDF';
    } else {
      return {
        ok: false,
        category: 'unsupported_ext',
        error: `Unsupported extension ${ext}`,
        sha256: fileSha256,
        sizeBytes: stat.size,
        ms: Date.now() - t0,
      };
    }

    const summary = summarizeDoc(doc, doRoundTrip);
    let category: string | null = null;
    let error: string | null = null;
    let verifiedEmptySource = false;
    let ok = true;

    if (summary.nanHit) {
      ok = false;
      category = 'nan_geometry';
      error = `Non-finite coordinate: ${summary.nanHit}`;
    } else if (summary.dxfOutError) {
      ok = false;
      category = 'dxf_export_error';
      error = summary.dxfOutError;
    } else if (summary.totalEntities === 0 && skippedCount === 0) {
      ok = false;
      category = 'silent_zero_entities';
      if (decodedDxfText !== null) {
        verifiedEmptySource = isAsciiDxfEntitiesSectionEmpty(decodedDxfText);
      } else if (isDwgMagic) {
        verifiedEmptySource = await isBinaryDwgSpaceEmpty(bytes);
      }
      error = `0 model & 0 paper entities (layers=${summary.layerCount}, blocks=${summary.blockCount}, skipped=0, verifiedEmptySource=${verifiedEmptySource})`;
    }

    return {
      ok,
      category,
      error,
      sha256: fileSha256,
      detectedFormat,
      detectedVersion,
      skippedCount,
      recoveredWithError,
      verifiedEmptySource,
      sizeBytes: stat.size,
      ms: Date.now() - t0,
      ...summary,
    };
  } catch (err: unknown) {
    const msg = (err instanceof Error ? err.message : String(err)).split('\n')[0].slice(0, 260);
    let category = 'parse_error';
    if (/LibreDWG error 64/i.test(msg)) category = 'libredwg_err64';
    else if (/LibreDWG error/i.test(msg)) category = 'libredwg_err_other';
    else if (/unrecognized DWG signature/i.test(msg)) category = 'invalid_dwg_sig';
    else if (/truncated or corrupt/i.test(msg)) category = 'corrupt_or_truncated';
    else if (/Binary DXF/i.test(msg)) category = 'binary_dxf_error';
    else if (/Invalid Free2dCad/i.test(msg)) category = 'invalid_f2d_json';
    else if (/DXF/i.test(msg)) category = 'dxf_parse_error';
    return {
      ok: false,
      category,
      error: msg,
      sha256: fileSha256,
      detectedFormat: ext.replace('.', ''),
      detectedVersion: dwgMagic || 'UNKNOWN',
      sizeBytes: stat.size,
      ms: Date.now() - t0,
    };
  }
}

parentPort?.on('message', async (msg: { id: number; filePath: string; doRoundTrip: boolean }) => {
  const res = await evalOne(msg.filePath, msg.doRoundTrip);
  parentPort?.postMessage({ id: msg.id, filePath: msg.filePath, result: res });
});
