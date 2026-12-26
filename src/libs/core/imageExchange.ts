import type { Point2D } from '@geom/index';
import { formatUi, tUi, type AppLanguage } from './i18n';
import type { BaseEntity, CadDocument, CadEntity, ImageEntity } from './types';

/**
 * billede-i-dxf-01: a raster picture (IMAGEATTACH) is a reference, never part of the drawing. A DXF holds it as a
 * real IMAGE that links to its picture file (the file itself is never inside a DXF), so no program sees a frame to
 * cut. Desk2D's R2000 DWG has no IMAGE object, so a DWG leaves the picture out and the save says so first. A DXF or
 * DWG from another program opens its IMAGE as a picture when the picture file is given, else as a placeholder.
 */

const MIME_EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/bmp': 'bmp' };

function base64Bytes(b64: string, max: number): Uint8Array | null {
  try {
    const clean = b64.replace(/\s+/g, '').slice(0, Math.ceil(max / 3) * 4);
    const bin = typeof atob === 'function' ? atob(clean) : '';
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

/** Pixel size of a PNG, JPEG, GIF or BMP data URL, read from its header. Null for anything else. */
export function rasterInfo(dataUrl: string | undefined): { mime: string; ext: string; w: number; h: number } | null {
  const m = /^data:(image\/(?:png|jpeg|gif|bmp));base64,/i.exec(dataUrl ?? '');
  if (!m) return null;
  const mime = m[1].toLowerCase();
  // A JPEG may hold its size after large metadata blocks: read up to 256 KB of the header.
  const b = base64Bytes(dataUrl!.slice(m[0].length), mime === 'image/jpeg' ? 262144 : 64);
  if (!b) return null;
  const u16 = (i: number) => (b[i] << 8) | b[i + 1];
  const u32 = (i: number) => ((b[i] << 24) >>> 0) + (b[i + 1] << 16) + (b[i + 2] << 8) + b[i + 3];
  const le16 = (i: number) => b[i] | (b[i + 1] << 8);
  const le32 = (i: number) => (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24));
  let w = 0;
  let h = 0;
  if (mime === 'image/png' && b.length >= 24 && b[0] === 0x89 && b[1] === 0x50) {
    w = u32(16);
    h = u32(20);
  } else if (mime === 'image/gif' && b.length >= 10 && b[0] === 0x47) {
    w = le16(6);
    h = le16(8);
  } else if (mime === 'image/bmp' && b.length >= 26 && b[0] === 0x42 && b[1] === 0x4d) {
    w = Math.abs(le32(18));
    h = Math.abs(le32(22));
  } else if (mime === 'image/jpeg' && b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) { i++; continue; }
      const marker = b[i + 1];
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        h = u16(i + 5);
        w = u16(i + 7);
        break;
      }
      i += 2 + u16(i + 2);
    }
  }
  if (!(w > 0 && h > 0 && w < 1e6 && h < 1e6)) return null;
  return { mime, ext: MIME_EXT[mime], w, h };
}

/** The picture's own name, never a folder: a name or path from anywhere becomes `scan.png`. */
export function imageFileName(name: string | undefined): string {
  const n = (name ?? '').split(/[\\/]/).pop()?.trim();
  return n || 'image';
}

/**
 * The path a file's IMAGE gave, as Desk2D keeps it: a path relative to the drawing (`images/scan.png`) is kept, an
 * absolute one (a folder on someone's pc) is reduced to the file name. Never `..`.
 */
export function linkedImagePath(raw: string | undefined): string {
  const p = (raw ?? '').trim().replace(/\\/g, '/').replace(/^(\.\/)+/, '');
  if (!p) return '';
  if (/^[a-z]:|^\/|^[a-z][a-z0-9+.-]*:\/\//i.test(p) || p.split('/').includes('..')) return imageFileName(p);
  return p;
}

/**
 * The file a DXF links this picture to: the link it was read with, else the picture's own name with the extension
 * of its data (`scan.png`).
 */
export function imageLinkFile(e: Pick<ImageEntity, 'dataUrl' | 'name' | 'file' | 'pixels'>): string | null {
  // A picture read from a file keeps the link it had (as relative path or name), so saving again changes nothing.
  if (e.file) return linkedImagePath(e.file) || null;
  const info = rasterInfo(e.dataUrl);
  if (!info) return null;
  const stem = imageFileName(e.name).replace(/[<>:"|?*\x00-\x1f]/g, '_').replace(/\.[a-z0-9]{1,5}$/i, '') || 'image';
  return `${stem}.${info.ext}`;
}

/** Pixel size the DXF needs: from the data, or kept from the file the picture was read from. */
export function imagePixels(e: Pick<ImageEntity, 'dataUrl' | 'pixels'>): { w: number; h: number } | null {
  const info = rasterInfo(e.dataUrl);
  if (info) return { w: info.w, h: info.h };
  return e.pixels && e.pixels.w > 0 && e.pixels.h > 0 ? e.pixels : null;
}

/** True when a DXF can hold this picture as an IMAGE that links to its file. */
export const dxfKeepsImage = (e: ImageEntity) => imageLinkFile(e) !== null && imagePixels(e) !== null;

function scanImages(doc: Pick<CadDocument, 'entities' | 'blocks' | 'layouts'>, visit: (e: ImageEntity) => void) {
  const scan = (list: readonly CadEntity[] | undefined, depth: number) => {
    if (!list || depth > 16) return;
    for (const e of list) {
      if (e.type === 'image') visit(e);
      else if (e.type === 'xref') scan(e.entities, depth + 1);
    }
  };
  scan(doc.entities, 0);
  for (const block of Object.values(doc.blocks ?? {})) scan(block.entities, 0);
  for (const layout of doc.layouts ?? []) scan(layout.paperEntities, 0);
}

/**
 * Every picture a DXF or DWG of this drawing would hold: in model space, on the sheets, in blocks and XREFs, on any
 * layer. `linked` are those a DXF keeps as IMAGE (each file name once), `lost` those it cannot (no picture data).
 */
export function imagesInDrawing(doc: Pick<CadDocument, 'entities' | 'blocks' | 'layouts'>) {
  const all = new Set<string>();
  const linked = new Set<string>();
  const lost = new Set<string>();
  let count = 0;
  let lostCount = 0;
  scanImages(doc, (e) => {
    count++;
    const file = imageLinkFile(e);
    const name = file ?? imageFileName(e.name);
    all.add(name);
    if (dxfKeepsImage(e)) linked.add(name);
    else {
      lostCount++;
      lost.add(name);
    }
  });
  return { count, names: [...all], linked: [...linked], linkedCount: count - lostCount, lost: [...lost], lostCount };
}

/** The drawing without pictures at any depth, for the extents of a DWG (which leaves them out). Same object when none. */
export function withoutImages<T extends Pick<CadDocument, 'entities' | 'blocks' | 'layouts'>>(doc: T): T {
  if (!imagesInDrawing(doc).count) return doc;
  const strip = (list: readonly CadEntity[], depth: number): CadEntity[] => list.filter((e) => e.type !== 'image')
    .map((e) => (e.type === 'xref' && depth < 16 ? { ...e, entities: strip(e.entities, depth + 1) } : e));
  return {
    ...doc,
    entities: strip(doc.entities, 0),
    blocks: Object.fromEntries(Object.entries(doc.blocks ?? {}).map(([name, b]) => [name, { ...b, entities: strip(b.entities, 0) }])),
    layouts: (doc.layouts ?? []).map((l) => (l.paperEntities ? { ...l, paperEntities: strip(l.paperEntities, 0) } : l)),
  };
}

/** One IMAGE as a DXF/DWG stores it: insertion corner, one pixel's u/v vectors, pixel size and clip in pixels. */
export interface FileImageRecord {
  position: Point2D;
  u: Point2D;
  v: Point2D;
  pixels: { w: number; h: number };
  /** Clip boundary in pixel coordinates (origin at the top-left pixel's centre, y down), when clipping is on. */
  clip?: Point2D[];
  file: string;
}

/** World point of a pixel coordinate (the file's clip convention: y counts down from the top edge). */
const pixelToWorld = (r: Pick<FileImageRecord, 'position' | 'u' | 'v' | 'pixels'>, p: Point2D): Point2D => ({
  x: r.position.x + (p.x + 0.5) * r.u.x + (r.pixels.h - (p.y + 0.5)) * r.v.x,
  y: r.position.y + (p.x + 0.5) * r.u.y + (r.pixels.h - (p.y + 0.5)) * r.v.y,
});

/**
 * A file's IMAGE as a Desk2D picture without data: a placeholder until its picture file is given (`fillLinkedImages`).
 * Returns the fields of `ImageEntity` (the caller adds the common ones).
 */
export function imageFromFileRecord(r: FileImageRecord): Omit<ImageEntity, keyof BaseEntity | 'type'> | null {
  const uLen = Math.hypot(r.u.x, r.u.y);
  const vLen = Math.hypot(r.v.x, r.v.y);
  const width = uLen * r.pixels.w;
  const height = vLen * r.pixels.h;
  if (!(width > 0 && height > 0 && Number.isFinite(width + height + r.position.x + r.position.y))) return null;
  // ImageEntity stores (position, width, height, rotation), which preserves any rotation and non-square pixel
  // scaling for right-handed orthogonal frames (v = 90° CCW from u), but cannot represent mirrored (cross <= 0)
  // or skewed (dot != 0) IMAGE vectors without flipping or shifting the image on save. Return null so DXF/DWG
  // skip those cleanly with the unsupported-entity notice (same safe behavior as beta.38).
  const ux = r.u.x / uLen;
  const uy = r.u.y / uLen;
  const vx = r.v.x / vLen;
  const vy = r.v.y / vLen;
  const dot = ux * vx + uy * vy;
  const cross = ux * vy - uy * vx;
  if (!Number.isFinite(dot + cross) || Math.abs(dot) > 1e-4 || cross <= 0) return null;
  let clipPolygon: Point2D[] | undefined;
  if (r.clip && r.clip.length >= 2) {
    let pts = r.clip;
    if (pts.length === 2) {
      const [a, b] = pts;
      pts = [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }];
    } else if (pts.length > 3 && Math.abs(pts[0].x - pts[pts.length - 1].x) < 1e-9 && Math.abs(pts[0].y - pts[pts.length - 1].y) < 1e-9) {
      pts = pts.slice(0, -1);
    }
    const world = pts.map((p) => pixelToWorld(r, p));
    // A clip that is the whole picture is no clip.
    const whole = pts.length === 4 && pts.every((p) => (Math.abs(p.x + 0.5) < 1e-6 || Math.abs(p.x - r.pixels.w + 0.5) < 1e-6) &&
      (Math.abs(p.y + 0.5) < 1e-6 || Math.abs(p.y - r.pixels.h + 0.5) < 1e-6));
    if (world.length >= 3 && !whole && world.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))) clipPolygon = world;
  }
  const file = linkedImagePath(r.file);
  return {
    position: { ...r.position },
    width,
    height,
    rotation: Math.atan2(r.u.y, r.u.x),
    opacity: 1,
    dataUrl: '',
    name: imageFileName(file),
    ...(file ? { file } : {}),
    pixels: { w: r.pixels.w, h: r.pixels.h },
    ...(clipPolygon ? { clipPolygon } : {}),
  };
}

/** The file's record of a Desk2D picture: u/v per pixel and the clip in pixel coordinates. */
export function imageToFileRecord(e: ImageEntity, worldClip: Point2D[] | undefined, file: string): FileImageRecord | null {
  const pixels = imagePixels(e);
  if (!pixels || !(e.width > 0 && e.height > 0)) return null;
  const c = Math.cos(e.rotation || 0);
  const s = Math.sin(e.rotation || 0);
  const uLen = e.width / pixels.w;
  const vLen = e.height / pixels.h;
  const u = { x: uLen * c, y: uLen * s };
  const v = { x: -vLen * s, y: vLen * c };
  let clip: Point2D[] | undefined;
  if (worldClip && worldClip.length >= 3) {
    clip = worldClip.map((p) => {
      const dx = p.x - e.position.x;
      const dy = p.y - e.position.y;
      const a = (dx * c + dy * s) / uLen; // along u, in pixels from the left edge
      const b = (-dx * s + dy * c) / vLen; // along v, in pixels from the bottom edge
      return { x: a - 0.5, y: pixels.h - b - 0.5 };
    });
  }
  return { position: { ...e.position }, u, v, pixels, ...(clip ? { clip } : {}), file };
}

/** Normalized path segments (forward slashes, NFC, lowercase, no drive/leading `/` or `.`). */
function normalizedPathSegments(raw: string | undefined): string[] {
  const cleaned = (raw ?? '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^[a-z]:/i, '')
    .replace(/^\/+/, '')
    .normalize('NFC')
    .toLowerCase();
  return cleaned
    .split('/')
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && s !== '.');
}

/** Normalized relative path key of an image link in a drawing (`left/scan.png` ≠ `right/scan.png`, `LEFT\\SCAN.PNG` === `left/scan.png`). */
export const pictureLinkKey = (file: string | undefined): string => normalizedPathSegments(linkedImagePath(file)).join('/');

/**
 * The key a picture file is matched by (billednavn-dxf-01): its name only, never a folder, without case, and with
 * æ, ø, å or 图 written the same way whichever system gave the name (a Mac gives `å` as `a` + ring).
 */
export const pictureFileKey = (name: string | undefined): string => imageFileName(name).normalize('NFC').toLowerCase();

export type LinkedImageMatch =
  | { kind: 'none' }
  | { kind: 'ambiguous' }
  | { kind: 'basename'; key: string }
  | { kind: 'path'; linkKey: string };

/** True when `chosenSegs` ends with every segment of `linkSegs` (both >= 2 segments, i.e. at least one folder). */
function pathSuffixMatches(chosenSegs: readonly string[], linkSegs: readonly string[]): boolean {
  if (linkSegs.length < 2 || chosenSegs.length < linkSegs.length) return false;
  for (let i = 1; i <= linkSegs.length; i++) {
    if (chosenSegs[chosenSegs.length - i] !== linkSegs[linkSegs.length - i]) return false;
  }
  return true;
}

/**
 * Decide which image link(s) in `doc` a chosen picture `fileName` (bare name or path) may fill.
 * - One distinct link path for that filename in `doc` (even if used multiple times): matches by basename (`kind: 'basename'`).
 * - Multiple distinct link paths sharing the same filename (e.g. `left/scan.png` and `right/scan.png`):
 *   - Bare filename or non-disambiguating path → `{ kind: 'ambiguous' }` (never guess!).
 *   - Visible folder path with a unique longest suffix match (length >= 2) → `{ kind: 'path', linkKey }`.
 */
export function matchLinkedImageTarget(
  doc: Pick<CadDocument, 'entities' | 'blocks' | 'layouts'>,
  fileName: string,
): LinkedImageMatch {
  const baseKey = pictureFileKey(fileName);
  const paths = new Set<string>();
  scanImages(doc, (e) => {
    if (e.file && pictureFileKey(e.file) === baseKey) paths.add(pictureLinkKey(e.file));
  });
  if (paths.size === 0) return { kind: 'none' };
  if (paths.size === 1) return { kind: 'basename', key: baseKey };

  const chosenSegs = normalizedPathSegments(fileName);
  if (chosenSegs.length < 2) return { kind: 'ambiguous' };

  let bestLen = 0;
  let bestMatches: string[] = [];
  for (const linkKey of paths) {
    const linkSegs = linkKey.split('/').filter(Boolean);
    if (!pathSuffixMatches(chosenSegs, linkSegs)) continue;
    if (linkSegs.length > bestLen) {
      bestLen = linkSegs.length;
      bestMatches = [linkKey];
    } else if (linkSegs.length === bestLen) {
      bestMatches.push(linkKey);
    }
  }
  if (bestLen >= 2 && bestMatches.length === 1) return { kind: 'path', linkKey: bestMatches[0] };
  return { kind: 'ambiguous' };
}

/**
 * Resolve one or more chosen batch picture files sharing `baseKey` against the link paths in `doc`.
 * - Single candidate + single link path: matches by basename (as before).
 * - Multiple candidates (e.g. `pack/left/scan.png` and `pack/right/scan.png`), OR multiple distinct link paths in `doc`:
 *   visible folder paths must uniquely match each link path by suffix; any tie or unmatched link stays ambiguous (never guessed!).
 */
export function matchBatchPicturesForDoc(
  doc: Pick<CadDocument, 'entities' | 'blocks' | 'layouts'>,
  baseKey: string,
  candidates: readonly string[],
): { matched: Array<{ candidate: string; linkKey: string }>; ambiguous: boolean } {
  const linkPaths = new Set<string>();
  scanImages(doc, (e) => {
    if (e.file && pictureFileKey(e.file) === baseKey) linkPaths.add(pictureLinkKey(e.file));
  });
  if (linkPaths.size === 0 || candidates.length === 0) return { matched: [], ambiguous: false };

  if (candidates.length === 1 && linkPaths.size === 1) {
    return { matched: [{ candidate: candidates[0], linkKey: [...linkPaths][0] }], ambiguous: false };
  }

  const parsedCandidates = candidates.map((c) => ({ raw: c, segs: normalizedPathSegments(c) }));
  const matched: Array<{ candidate: string; linkKey: string }> = [];
  let ambiguous = false;
  for (const linkKey of linkPaths) {
    const linkSegs = linkKey.split('/').filter(Boolean);
    if (linkSegs.length < 2) {
      ambiguous = true;
      continue;
    }
    const hits = parsedCandidates.filter((c) => pathSuffixMatches(c.segs, linkSegs));
    if (hits.length === 1) {
      matched.push({ candidate: hits[0].raw, linkKey });
    } else {
      ambiguous = true;
    }
  }
  return { matched, ambiguous };
}

/** Pictures still waiting for their file (`scan.png`), each name once. */
export function missingImageFiles(doc: Pick<CadDocument, 'entities' | 'blocks' | 'layouts'>): string[] {
  const names = new Map<string, string>();
  scanImages(doc, (e) => {
    if (!e.dataUrl && e.file) names.set(pictureFileKey(e.file), imageFileName(e.file));
  });
  return [...names.values()];
}

/** The picture files the drawing's images link to, shown or not: each name once, as `pictureFileKey`. */
export function linkedImageNames(doc: Pick<CadDocument, 'entities' | 'blocks' | 'layouts'>): Set<string> {
  const names = new Set<string>();
  scanImages(doc, (e) => {
    if (e.file) names.add(pictureFileKey(e.file));
  });
  return names;
}

/** A raster picture file Desk2D places or links (PNG, JPEG, WebP, GIF, BMP), by its name. */
export const isPictureFileName = (name: string): boolean => /\.(png|jpe?g|webp|gif|bmp)$/i.test(name);

/** The type of a picture file by its name, for a file the desktop app gives as bytes only (`''` if not a picture). */
export function pictureMimeType(name: string): string {
  const ext = /\.([a-z]+)$/i.exec(name)?.[1].toLowerCase() ?? '';
  return isPictureFileName(name) ? `image/${ext === 'jpg' ? 'jpeg' : ext}` : '';
}

/** Drawings and picture files chosen together (billednavn-dxf-01), as Open, a drop and the desktop app give them. */
export interface OpenTogetherPlan<T> {
  /** Drawings first, in the order chosen, then the picture files: a drawing takes its pictures before they open. */
  ordered: T[];
  /** True when at least one drawing was chosen alongside any picture files (billede-til-kollega D2). */
  hasDrawings: boolean;
  /** One picture file per `pictureFileKey`, for the drawings that link to it. */
  pictures: Map<string, T>;
  /** Path-qualified picture files (when a folder path is visible), keyed by normalized path. */
  picturesByPath: Map<string, T>;
  /** Names chosen twice as different files (from two folders): never guessed, so neither is linked. */
  ambiguous: Set<string>;
}

/**
 * Plan opening files chosen together. `same` says whether two files of one name are the same file (one picture
 * dropped twice); two different files of one name are `ambiguous`.
 */
export function planOpenTogether<T>(items: readonly T[], nameOf: (item: T) => string, same: (a: T, b: T) => boolean = () => false): OpenTogetherPlan<T> {
  const pictures = new Map<string, T>();
  const picturesByPath = new Map<string, T>();
  const ambiguousPaths = new Set<string>();
  const ambiguous = new Set<string>();
  const drawings: T[] = [];
  const pictureItems: T[] = [];
  for (const item of items) {
    const name = nameOf(item);
    if (!isPictureFileName(name)) {
      drawings.push(item);
      continue;
    }
    pictureItems.push(item);
    const key = pictureFileKey(name);
    const seen = pictures.get(key);
    if (seen === undefined) pictures.set(key, item);
    else if (seen !== item && !same(seen, item)) ambiguous.add(key);

    const segs = normalizedPathSegments(name);
    if (segs.length >= 2) {
      const pathKey = segs.join('/');
      const seenPath = picturesByPath.get(pathKey);
      if (seenPath === undefined) picturesByPath.set(pathKey, item);
      else if (seenPath !== item && !same(seenPath, item)) ambiguousPaths.add(pathKey);
    }
  }
  for (const key of ambiguous) pictures.delete(key);
  for (const pathKey of ambiguousPaths) picturesByPath.delete(pathKey);
  return { ordered: [...drawings, ...pictureItems], hasDrawings: drawings.length > 0, pictures, picturesByPath, ambiguous };
}

/**
 * Picture file names chosen alongside one or more drawings that did not match any image frame in those drawings
 * (billede-til-kollega D2). Never placed on another open tab.
 */
export function unmatchedBatchPictures<T>(
  plan: OpenTogetherPlan<T>,
  used: ReadonlySet<string>,
  nameOf: (item: T) => string,
): string[] {
  if (!plan.hasDrawings) return [];
  const seen = new Set<string>();
  const unmatched: string[] = [];
  for (const item of plan.ordered) {
    const name = nameOf(item);
    if (!isPictureFileName(name)) continue;
    const key = pictureFileKey(name);
    if (used.has(key) || seen.has(key)) continue;
    seen.add(key);
    unmatched.push(imageFileName(name));
  }
  return unmatched;
}

/**
 * Show a picture file in every placeholder that links to it, at any depth.
 * When the drawing links the same filename on multiple distinct paths (e.g. `left/scan.png` and `right/scan.png`),
 * a bare filename fills nothing and returns `ambiguous: true`, whereas a path-qualified name fills only its matching link.
 */
export function fillLinkedImages<T extends Pick<CadDocument, 'entities' | 'blocks' | 'layouts'>>(
  doc: T,
  fileName: string,
  dataUrl: string,
  targetLinkKey?: string,
): { doc: T; filled: number; ambiguous: boolean } {
  const match: LinkedImageMatch = targetLinkKey
    ? { kind: 'path', linkKey: targetLinkKey }
    : matchLinkedImageTarget(doc, fileName);
  if (match.kind === 'none') return { doc, filled: 0, ambiguous: false };
  if (match.kind === 'ambiguous') return { doc, filled: 0, ambiguous: true };
  const matchesEntity = (eFile: string) =>
    match.kind === 'path' ? pictureLinkKey(eFile) === match.linkKey : pictureFileKey(eFile) === match.key;

  let filled = 0;
  const fill = (list: readonly CadEntity[], depth: number): CadEntity[] => {
    let changed = false;
    const out = list.map((e) => {
      if (e.type === 'image' && !e.dataUrl && e.file && matchesEntity(e.file)) {
        filled++;
        changed = true;
        return { ...e, dataUrl };
      }
      if (e.type === 'xref' && depth < 16) {
        const entities = fill(e.entities, depth + 1);
        if (entities !== e.entities) {
          changed = true;
          return { ...e, entities };
        }
      }
      return e;
    });
    return changed ? out : (list as CadEntity[]);
  };
  const entities = fill(doc.entities, 0);
  const blocks = Object.fromEntries(Object.entries(doc.blocks ?? {}).map(([name, b]) => {
    const list = fill(b.entities, 0);
    return [name, list === b.entities ? b : { ...b, entities: list }];
  }));
  const layouts = (doc.layouts ?? []).map((l) => {
    if (!l.paperEntities) return l;
    const list = fill(l.paperEntities, 0);
    return list === l.paperEntities ? l : { ...l, paperEntities: list };
  });
  if (!filled) return { doc, filled: 0, ambiguous: false };
  return { doc: { ...doc, entities, blocks, layouts }, filled, ambiguous: false };
}

/** Marks a picture read from a file whose IMAGEDEF (by handle) is not read yet. Never saved. */
export const PENDING_IMAGE_DEF = '\u0000imagedef:';

/**
 * After a file's objects are read: each picture gets the file its IMAGEDEF names (a relative path, or only the name).
 * Changes the freshly read drawing in place. A picture whose IMAGEDEF is missing keeps no file.
 */
export function resolveImageFiles(doc: Pick<CadDocument, 'entities' | 'blocks' | 'layouts'>, defs: ReadonlyMap<string, { file: string; w?: number; h?: number }>): void {
  scanImages(doc, (e) => {
    if (!e.file?.startsWith(PENDING_IMAGE_DEF)) return;
    const def = defs.get(e.file.slice(PENDING_IMAGE_DEF.length));
    const file = linkedImagePath(def?.file);
    if (file) {
      e.file = file;
      e.name = imageFileName(file);
    } else {
      delete e.file;
    }
  });
}

/** The label a placeholder shows on the canvas: which picture file is missing (its name only). */
export function imagePlaceholderLabel(e: Pick<ImageEntity, 'file' | 'name'>, lang: AppLanguage): string {
  return formatUi(tUi('imageLink.placeholder', lang), { file: imageFileName(e.file || e.name) });
}
