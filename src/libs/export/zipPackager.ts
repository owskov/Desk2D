import { imageLinkFile } from '@core/imageExchange';
import { CadDocument, CadEntity, ImageEntity } from '@core/index';
import { pdfUnderlayFileName } from '@core/pdfUnderlayExchange';
import { describeLayoutViewportReport } from '@dwg/r2000Writer';
import { writeDxf } from '@dxf/writer';
import { describeDwgVersion, exportDwgExchange, type DwgExchangeResult } from './dwgExchange';
import { serializeCtbFile, serializeStbFile } from './plotStyleIO';
import { serializeProject } from './projectIO';

/**
 * ETRANSMIT: pure TypeScript PKZIP (Store, method 0) archive builder — ZERO external dependencies!
 */

// ---------- CRC-32 (IEEE 802.3, reflected polynomial 0xEDB88320) ----------

const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[i] = c >>> 0;
}

export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) crc = CRC_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

// ---------- ZIP ----------

const UTF8_FLAG = 0x0800;

/** Relative forward-slash path without traversal segments or characters Windows rejects */
function safeZipPath(name: string): string {
  const parts = name
    .split(/[\\/]+/)
    .map((p) => p.replace(/[<>:"|?*\x00-\x1f]/g, '_').trim())
    .filter((p) => p !== '' && p !== '.' && p !== '..');
  return parts.join('/') || 'file';
}

/** Case-insensitive de-duplication: "a.png" -> "a_2.png" */
function uniqueName(name: string, used: Set<string>): string {
  const dot = name.lastIndexOf('.');
  const stem = dot > name.lastIndexOf('/') + 1 ? name.slice(0, dot) : name;
  const ext = name.slice(stem.length);
  let candidate = name;
  for (let i = 2; used.has(candidate.toLowerCase()); i++) candidate = `${stem}_${i}${ext}`;
  used.add(candidate.toLowerCase());
  return candidate;
}

/**
 * Byte length of the archive {@link createZipArchive} makes from files with these names and sizes in bytes, local
 * and central headers, the stored names and the end record included, so a caller can refuse it before building it.
 */
export function zipArchiveSize(files: ReadonlyArray<{ name: string; size: number }>): number {
  const encoder = new TextEncoder();
  const used = new Set<string>();
  let total = 22;
  for (const file of files) total += 30 + 46 + 2 * encoder.encode(uniqueName(safeZipPath(file.name), used)).length + file.size;
  return total;
}

function header(size: number): { bytes: Uint8Array; view: DataView } {
  const bytes = new Uint8Array(size);
  return { bytes, view: new DataView(bytes.buffer) };
}

export function createZipArchive(files: Array<{ name: string; data: Uint8Array | string }>): Uint8Array {
  if (files.length > 0xffff) throw new Error('ZIP: too many files (ZIP64 is not supported).');

  const encoder = new TextEncoder();
  const now = new Date();
  const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const dosDate = (Math.max(0, now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();

  const used = new Set<string>();
  const local: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;

  for (const file of files) {
    const name = encoder.encode(uniqueName(safeZipPath(file.name), used));
    const data = typeof file.data === 'string' ? encoder.encode(file.data) : file.data;
    const crc = crc32(data);

    const lh = header(30);
    lh.view.setUint32(0, 0x04034b50, true);
    lh.view.setUint16(4, 20, true); // version needed
    lh.view.setUint16(6, UTF8_FLAG, true);
    lh.view.setUint16(8, 0, true); // method: store
    lh.view.setUint16(10, dosTime, true);
    lh.view.setUint16(12, dosDate, true);
    lh.view.setUint32(14, crc, true);
    lh.view.setUint32(18, data.length, true);
    lh.view.setUint32(22, data.length, true);
    lh.view.setUint16(26, name.length, true);
    local.push(lh.bytes, name, data);

    const cd = header(46);
    cd.view.setUint32(0, 0x02014b50, true);
    cd.view.setUint16(4, 20, true); // version made by
    cd.view.setUint16(6, 20, true); // version needed
    cd.view.setUint16(8, UTF8_FLAG, true);
    cd.view.setUint16(10, 0, true);
    cd.view.setUint16(12, dosTime, true);
    cd.view.setUint16(14, dosDate, true);
    cd.view.setUint32(16, crc, true);
    cd.view.setUint32(20, data.length, true);
    cd.view.setUint32(24, data.length, true);
    cd.view.setUint16(28, name.length, true);
    cd.view.setUint32(42, offset, true); // local header offset
    central.push(cd.bytes, name);

    offset += 30 + name.length + data.length;
    if (offset > 0xffffffff) throw new Error('ZIP: archive exceeds 4 GB (ZIP64 is not supported).');
  }

  const centralSize = central.reduce((acc, c) => acc + c.length, 0);
  const eocd = header(22);
  eocd.view.setUint32(0, 0x06054b50, true);
  eocd.view.setUint16(8, files.length, true); // entries on this disk
  eocd.view.setUint16(10, files.length, true); // total entries
  eocd.view.setUint32(12, centralSize, true);
  eocd.view.setUint32(16, offset, true);

  const chunks = [...local, ...central, eocd.bytes];
  const out = new Uint8Array(offset + centralSize + 22);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.length;
  }
  return out;
}

// ---------- ETRANSMIT ----------

const MIME_EXTENSIONS: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/bmp': 'bmp',
  'image/tiff': 'tif',
  'image/svg+xml': 'svg',
};

/** Returns null for anything that is not a decodable embedded data URL */
function decodeDataUrl(url: string): { mime: string; data: Uint8Array } | null {
  const match = /^data:([^;,]*)((?:;[^;,]*)*),/i.exec(url);
  if (!match) return null;
  const payload = url.slice(match[0].length);
  const mime = match[1].toLowerCase() || 'text/plain';
  try {
    if (/;base64/i.test(match[2])) {
      return { mime, data: Uint8Array.from(atob(payload), (c) => c.charCodeAt(0)) };
    }
    return { mime, data: new TextEncoder().encode(decodeURIComponent(payload)) };
  } catch {
    return null;
  }
}

/** Every entity in the drawing, including block, paper space and xref content */
function allEntities(doc: CadDocument): CadEntity[] {
  const out: CadEntity[] = [];
  const visit = (list: CadEntity[]) => {
    for (const e of list) {
      out.push(e);
      if (e.type === 'xref') visit(e.entities);
    }
  };
  visit(doc.entities);
  for (const block of Object.values(doc.blocks)) visit(block.entities);
  for (const layout of doc.layouts) visit(layout.paperEntities ?? []);
  return out;
}

function buildManifest(
  doc: CadDocument,
  entities: CadEntity[],
  images: string[],
  imageNote: string | undefined,
  packaged: string[],
  dwgName: string,
  dwg: Pick<DwgExchangeResult, 'dwgVersion' | 'report'>,
): string {
  const typeCounts = new Map<string, number>();
  for (const e of doc.entities) typeCounts.set(e.type, (typeCounts.get(e.type) ?? 0) + 1);

  const section = (title: string, rows: string[], note?: string) => [
    '',
    `${title} (${rows.length})`,
    ...(rows.length > 0 ? rows.map((r) => `  ${r}`) : ['  (none)']),
    ...(note ? [`  ${note}`] : []),
  ];

  const xrefRows = entities.flatMap((e) => (e.type === 'xref' ? [`${e.name} <- ${e.fileName}${e.loaded ? '' : ' (unloaded)'}`] : []));
  const xrefNote = xrefRows.length > 0
    ? 'Embedded as blocks in the DWG and DXF (and kept in the .f2d); source XREF files are not packaged separately.'
    : undefined;

  const viewportNote = describeLayoutViewportReport(dwg.report.layoutViewports);
  return [
    'Desk2D eTransmit Manifest',
    '============================',
    `Drawing:   ${doc.name}`,
    `Version:   ${doc.version}`,
    `Units:     ${doc.settings.units}`,
    `Created:   ${doc.createdAt}`,
    `Modified:  ${doc.modifiedAt}`,
    `Packaged:  ${new Date().toISOString()}`,
    `Model space entities: ${doc.entities.length}`,
    `${dwgName}: ${describeDwgVersion(dwg.dwgVersion)}`,
    ...(dwg.report.layoutViewports.kept ? [`${dwgName} contains ${dwg.report.layoutViewports.kept} native paper-space viewports.`] : []),
    ...(viewportNote ? [viewportNote] : []),
    ...section('Package files', packaged),
    ...section('Entity types', [...typeCounts].map(([type, count]) => `${type}: ${count}`)),
    ...section(
      'Layers',
      doc.layers.map(
        (l) =>
          `${l.name}  color=${l.color} linetype=${l.linetype} lineweight=${l.lineweight}` +
          `${l.visible ? '' : ' off'}${l.frozen ? ' frozen' : ''}${l.locked ? ' locked' : ''}${l.printable ? '' : ' no-plot'}`,
      ),
    ),
    ...section('Blocks', Object.values(doc.blocks).map((b) => `${b.name}: ${b.entities.length} entities`)),
    ...section('Layouts', doc.layouts.map((l) => `${l.name} (${l.paperSize} ${l.orientation})`)),
    ...section('External references', xrefRows, xrefNote),
    ...section('Images', images, imageNote),
    // underlag-i-dxf-01: DWG and DXF leave PDF underlays out; only the .f2d has them. File names only, never a folder.
    ...section(
      'PDF underlays (only in the .f2d, not in DWG or DXF)',
      entities.flatMap((e) => (e.type === 'pdfunderlay' ? [`${pdfUnderlayFileName(e.fileName)} (page ${e.pageNumber})`] : [])),
    ),
    '',
    'Note: DWG and DXF are exchange copies; the .f2d file is the complete Desk2D drawing.',
    '',
  ].join('\r\n');
}

export interface ETransmitOptions {
  /** Add the drawing's pen tables as standalone `.ctb` / `.stb` files (default: true when present). */
  includePlotStyles?: boolean;
  /** Extra ready-made files (e.g. a published sheet PDF) to place in the ZIP root. */
  extraFiles?: ReadonlyArray<{ name: string; data: Uint8Array | string }>;
}

export function createETransmitPackage(doc: CadDocument, options: ETransmitOptions = {}): Uint8Array {
  return createETransmitPackageWithListing(doc, options).zip;
}

/** Same as `createETransmitPackage`, plus the packaged file list for a visible result summary. */
export function createETransmitPackageWithListing(
  doc: CadDocument,
  options: ETransmitOptions = {},
): {
  zip: Uint8Array;
  files: Array<{ name: string; bytes: number }>;
  dwgName: string;
  dwgVersion: DwgExchangeResult['dwgVersion'];
  dwgReport: DwgExchangeResult['report'];
} {
  const pkgDoc = doc;
  const base = (pkgDoc.name || 'Drawing').replace(/\.(dwg|dxf|f2d)$/i, '').replace(/[\\/<>:"|?*\x00-\x1f]/g, '_').trim() || 'Drawing';
  const dwgName = `${base}.dwg`;
  const dwg = exportDwgExchange(pkgDoc, { includeDxf: false });

  const used = new Set<string>([dwgName, `${base}.dxf`, `${base}.f2d`].map((n) => n.toLowerCase()));

  // Pictures go in images/, and the DXF's IMAGEs link to them there (billede-i-dxf-01): unzipped, the DXF finds them.
  const entities = allEntities(pkgDoc);
  const seen = new Map<string, string>(); // dataUrl -> packaged path
  const imageRows: string[] = [];
  const imageFiles: Array<{ name: string; data: Uint8Array }> = [];
  for (const image of entities.filter((e): e is ImageEntity => e.type === 'image')) {
    const existing = seen.get(image.dataUrl);
    if (existing !== undefined) continue;

    const decoded = decodeDataUrl(image.dataUrl);
    if (!decoded) {
      imageRows.push(`${image.name}: NOT PACKAGED (no embedded image data)`);
      continue;
    }
    const ext = MIME_EXTENSIONS[decoded.mime] ?? 'bin';
    const stem = safeZipPath((image.name || 'image').replace(/[\\/]/g, '_')).replace(/\.(png|jpe?g|gif|webp|bmp|tiff?|svg|bin)$/i, '');
    const path = uniqueName(`images/${stem}.${ext}`, used);
    seen.set(image.dataUrl, path);
    imageFiles.push({ name: path, data: decoded.data });
    imageRows.push(`${image.name} -> ${path} (${decoded.data.length} bytes)`);
  }
  const imageNote = imageRows.length === 0
    ? undefined
    : imageFiles.length === 0
      ? 'No image files were packaged. The DWG has no images.'
      : imageFiles.length === imageRows.length
        ? 'The DXF links each image to its file in images/ (unpack the ZIP first; in Desk2D, open the .f2d or drop the image from images/ onto the DXF). The DWG has no images.'
        : 'The DXF links packaged images to their files in images/ (unpack the ZIP first; in Desk2D, open the .f2d or drop the image from images/ onto the DXF). The DWG has no images.';
  const imageFile = (e: ImageEntity) => seen.get(e.dataUrl) ?? imageLinkFile(e);

  const files: Array<{ name: string; data: Uint8Array | string }> = [
    { name: dwgName, data: dwg.dwgBytes },
    { name: `${base}.dxf`, data: writeDxf(pkgDoc, { xrefsAsBlocks: true, imageFile }) },
    { name: `${base}.f2d`, data: serializeProject(pkgDoc) },
  ];
  const includePlotStyles = options.includePlotStyles ?? true;
  if (includePlotStyles && (pkgDoc.ctbTable?.length ?? 0) > 0) {
    files.push({ name: uniqueName(`plotstyles/${base}.ctb`, used), data: serializeCtbFile(pkgDoc.ctbTable ?? []) });
  }
  if (includePlotStyles && (pkgDoc.stbTable?.length ?? 0) > 0) {
    files.push({ name: uniqueName(`plotstyles/${base}.stb`, used), data: serializeStbFile(pkgDoc.stbTable ?? []) });
  }
  for (const extra of options.extraFiles ?? []) {
    files.push({ name: uniqueName(safeZipPath(extra.name), used), data: extra.data });
  }

  files.push(...imageFiles);

  const manifestName = `${base}_manifest.txt`;
  const packaged = [...files.map((f) => f.name), manifestName];
  files.push({ name: manifestName, data: buildManifest(pkgDoc, entities, imageRows, imageNote, packaged, dwgName, dwg) });

  const enc = new TextEncoder();
  return {
    zip: createZipArchive(files),
    files: files.map((f) => ({ name: f.name, bytes: typeof f.data === 'string' ? enc.encode(f.data).length : f.data.length })),
    dwgName,
    dwgVersion: dwg.dwgVersion,
    dwgReport: dwg.report,
  };
}
