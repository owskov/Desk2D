import { dimToleranceMinus } from '@core/dimensionUnits';
import { leaderTextOrigin, TABLE_TITLE_ROW, TABLE_TITLE_SCALE, tableTextBaseline, TEXT_CHAR_WIDTH } from '@core/textMetrics';
import { arcLengthPrimitives } from '@export/arcLengthDimension';
import {
  angleBetweenPoints,
  arcSweepCCW,
  booleanLoops2D,
  clipArcToPolygons,
  clipCircleToPolygons,
  clipSegmentToPolygons,
  clipTextToPolygons,
  computeMLineOutlines,
  dist,
  generateHatchSegments,
  isArcFullyInsidePolygons,
  isDiskFullyInsidePolygons,
  isPathFullyInsidePolygons,
  matBlockTransform,
  Point2D,
  pointInsideAllPolygons,
  polarPoint,
  rotatePoint,
  sampleCircleWithClipIntersections,
  sampleEllipse,
  samplePolyline,
  triangulateLoops2D,
} from '@geom/index';
import {
  aciToHex,
  ALL_LINETYPES,
  arctextGlyphs,
  CadDocument,
  CadEntity,
  computeDimensionGeometry,
  joggedDimensionSegments,
  computeDimensionTextPos,
  dimensionLinePieces,
  getToleranceDisplayRows,
  computeDimensionTicks,
  dimensionInspectionLayout,
  wallSegments,
  DimensionEntity,
  effectiveLinearRotation,
  effectiveDimLineIncrement,
  effectiveTextHeight,
  hexToClosestAci,
  layerColorAci,
  LINETYPE_DASHES,
  exchangeLinetypePattern,
  exchangeLtscale,
  makeArrowTriangle,
  mtextLineBaselines,
  ordinateMeasurement,
  resolveDimStyle,
  resolveDynamicInsertEntities,
  sampleSplineEntity,
  tableCellInset,
  tableTextWidthFactor,
  testWidePolylineInsidePolygons,
  TextStyle,
  transformEntityByMatrix,
  leaderTextPlacement,
} from '@core/index';
import { evaluateFieldText, type FieldEvalContext } from '@scripting/index';

/**
 * Growable little-endian binary writer for AutoCAD DWG (AC1004 / R9-R12 compatible).
 * Produces genuine binary `.dwg` files readable by AutoCAD, GNU LibreDWG, LibreCAD, QCAD, DraftSight, and Free2dCad.
 */
class BinaryWriter {
  private buf: Uint8Array;
  private dv: DataView;
  public pos = 0;

  constructor(initialCapacity = 16384) {
    this.buf = new Uint8Array(initialCapacity);
    this.dv = new DataView(this.buf.buffer);
  }

  private ensure(extra: number): void {
    if (this.pos + extra <= this.buf.length) return;
    let nextCap = this.buf.length * 2;
    while (nextCap < this.pos + extra) nextCap *= 2;
    const next = new Uint8Array(nextCap);
    next.set(this.buf.subarray(0, this.pos));
    this.buf = next;
    this.dv = new DataView(this.buf.buffer);
  }

  u8(v: number): void {
    this.ensure(1);
    this.dv.setUint8(this.pos++, v & 0xff);
  }

  u16(v: number): void {
    this.ensure(2);
    this.dv.setUint16(this.pos, v & 0xffff, true);
    this.pos += 2;
  }

  i16(v: number): void {
    this.ensure(2);
    this.dv.setInt16(this.pos, v, true);
    this.pos += 2;
  }

  i32(v: number): void {
    this.ensure(4);
    this.dv.setInt32(this.pos, v, true);
    this.pos += 4;
  }

  u32(v: number): void {
    this.ensure(4);
    this.dv.setUint32(this.pos, v >>> 0, true);
    this.pos += 4;
  }

  f64(v: number): void {
    this.ensure(8);
    this.dv.setFloat64(this.pos, Number.isFinite(v) ? v : 0, true);
    this.pos += 8;
  }

  ascii(str: string): void {
    this.ensure(str.length);
    for (let i = 0; i < str.length; i++) {
      const code = str.charCodeAt(i);
      this.buf[this.pos++] = code >= 0x20 && code <= 0x7e ? code : 0x3f;
    }
  }

  fixedAscii(str: string, len: number): void {
    this.ensure(len);
    const n = Math.min(str.length, len - 1);
    for (let i = 0; i < n; i++) {
      const code = str.charCodeAt(i);
      this.buf[this.pos++] = code >= 0x20 && code <= 0x7e ? code : 0x5f;
    }
    for (let i = n; i < len; i++) {
      this.buf[this.pos++] = 0;
    }
  }

  zeros(count: number): void {
    this.ensure(count);
    this.buf.fill(0, this.pos, this.pos + count);
    this.pos += count;
  }

  patchU8(offset: number, v: number): void {
    this.dv.setUint8(offset, v & 0xff);
  }

  patchU16(offset: number, v: number): void {
    this.dv.setUint16(offset, v & 0xffff, true);
  }

  patchU32(offset: number, v: number): void {
    this.dv.setUint32(offset, v >>> 0, true);
  }

  patchF64(offset: number, v: number): void {
    this.dv.setFloat64(offset, Number.isFinite(v) ? v : 0, true);
  }

  patchFixedAscii(offset: number, str: string, len: number): void {
    const n = Math.min(str.length, len - 1);
    for (let i = 0; i < n; i++) {
      const code = str.charCodeAt(i);
      this.buf[offset + i] = code >= 0x20 && code <= 0x7e ? code : 0x5f;
    }
    for (let i = n; i < len; i++) {
      this.buf[offset + i] = 0;
    }
  }

  toUint8Array(): Uint8Array {
    return this.buf.slice(0, this.pos);
  }
}

function encodeBase64Utf8(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function sanitizeDwgText(s: string): string {
  return s
    .replace(/⌒/g, 'ARC ')
    .replace(/\\(?=[uUmM]\+[0-9A-Fa-f]{4})/g, '\\U+005C')
    .replace(/%(?=%)/g, '\\U+0025')
    .replace(/\^([IJM])/g, '\\U+005E$1')
    .replace(/[^\x20-\x7e]/g, (ch) => {
      const code = ch.charCodeAt(0);
      return code >= 0x80 && code <= 0xffff
        ? `\\U+${code.toString(16).toUpperCase().padStart(4, '0')}`
        : ' ';
    });
}

function truncateDwgEncodedText(raw: string, maxBytes = 250): string {
  let acc = '';
  for (let i = 0; i < raw.length; i++) {
    const next = acc + raw[i];
    if (sanitizeDwgText(next).length > maxBytes) break;
    acc = next;
  }
  return sanitizeDwgText(acc);
}

/**
 * Serialize a `CadDocument` into a genuine binary AutoCAD `.dwg` file (`AC1004` format).
 */
export function writeDwg(doc: CadDocument): Uint8Array {
  const w = new BinaryWriter(32768);

  // Reserve 0x0460 bytes for AC1004 file header & header variables
  const HEADER_SIZE = 0x0460;
  w.ascii('AC1004');
  w.zeros(HEADER_SIZE - 6);

  // Build layer name -> 0-based table index map (always ensure layer '0' is at index 0)
  const orderedLayers = [
    ...doc.layers.filter((l) => l.name === '0'),
    ...doc.layers.filter((l) => l.name !== '0'),
  ];
  if (orderedLayers.length === 0) {
    orderedLayers.push({
      name: '0',
      color: '#e6edf3',
      linetype: 'CONTINUOUS',
      lineweight: 0.25,
      visible: true,
      frozen: false,
      locked: false,
      printable: true,
    });
  }
  const layerIndexOf = (name: string): number => {
    const idx = orderedLayers.findIndex((l) => l.name.toLowerCase() === (name || '0').toLowerCase());
    return idx >= 0 ? idx : 0;
  };
  // Deduplicate AC1004 31-character layer names so long names sharing a prefix never silently merge!
  const usedDwgLayerNames = new Set<string>();
  const dwgLayerNames: string[] = orderedLayers.map((layer) => {
    const clean = (layer.name || '0').replace(/[^\x20-\x7e]/g, '_');
    let candidate = clean.slice(0, 31) || '0';
    let suffix = 2;
    while (usedDwgLayerNames.has(candidate.toUpperCase())) {
      const tag = `_${suffix++}`;
      candidate = `${clean.slice(0, Math.max(1, 31 - tag.length))}${tag}`;
    }
    usedDwgLayerNames.add(candidate.toUpperCase());
    return candidate;
  });

  // Build LTYPE table (ensure CONTINUOUS is always at index 0; include BYBLOCK for block-inherited linetypes)
  const ltypeSet = new Set<string>(['CONTINUOUS', ...ALL_LINETYPES, 'BYBLOCK']);
  for (const l of orderedLayers) {
    if (l.linetype) ltypeSet.add(l.linetype.toUpperCase());
  }
  const orderedLtypes = Array.from(ltypeSet);
  const ltypeIndexOf = (name: string | undefined): number => {
    if (!name || name === 'BYLAYER') return 0;
    const upper = name.toUpperCase();
    const idx = orderedLtypes.indexOf(upper);
    return idx >= 0 ? idx : 0;
  };

  // Build AC1004 STYLE table (index 0 = STANDARD, followed by custom document TextStyles with collision-free 31-char names)
  const stdFound = (doc.textStyles ?? []).find((ts) => ts.name?.trim().toLowerCase() === 'standard');
  const orderedStyles: Array<{ dwgName: string; style: TextStyle }> = [
    {
      dwgName: 'STANDARD',
      style: stdFound ?? { name: 'Standard', fontFamily: 'sans', height: 0, widthFactor: 1, obliqueDeg: 0, bold: false, italic: false },
    },
  ];
  const styleIndexByLower = new Map<string, number>([['standard', 0]]);
  const usedDwgStyleNames = new Set<string>(['STANDARD']);
  for (const ts of doc.textStyles ?? []) {
    const key = ts.name?.trim().toLowerCase();
    if (!key || styleIndexByLower.has(key)) continue;
    const clean = (ts.name || 'STYLE').trim().replace(/[^\x20-\x7e]|[<>/"`:;?*|=,]/g, '_');
    let candidate = clean.slice(0, 31) || 'STYLE';
    let suffix = 2;
    while (usedDwgStyleNames.has(candidate.toUpperCase())) {
      const tag = `_${suffix++}`;
      candidate = `${clean.slice(0, Math.max(1, 31 - tag.length))}${tag}`;
    }
    usedDwgStyleNames.add(candidate.toUpperCase());
    const idx = orderedStyles.length;
    if (idx <= 255) {
      orderedStyles.push({ dwgName: candidate, style: ts });
      styleIndexByLower.set(key, idx);
    }
  }
  const styleIndexOf = (name: string | undefined): number => {
    if (!name || !name.trim()) return 0;
    return styleIndexByLower.get(name.trim().toLowerCase()) ?? 0;
  };
  const dwgFontFileForStyle = (ts: TextStyle): string => {
    const b = Boolean(ts.bold);
    const it = Boolean(ts.italic);
    if (ts.fontFamily === 'mono') return b && it ? 'consolaz.ttf' : b ? 'consolab.ttf' : it ? 'consolai.ttf' : 'consola.ttf';
    if (ts.fontFamily === 'serif') return b && it ? 'timesbi.ttf' : b ? 'timesbd.ttf' : it ? 'timesi.ttf' : 'times.ttf';
    return b && it ? 'arialbi.ttf' : b ? 'arialbd.ttf' : it ? 'ariali.ttf' : 'arial.ttf';
  };

  const entStart = w.pos;

  const activeClips: Array<readonly Point2D[]> = [];
  let curColorAci: number | null = null;
  let curLtypeIdx: number | null = null;

  // AC1004 common entity header: type(u8), flag(u8: 0x01=color u8, 0x02=ltype u8), size(u16), layer(u16), opts(u16), [color], [ltype]
  const writeEntHeader = (type: number, layerIdx: number, opts: number, includeStyle = true): number => {
    const start = w.pos;
    const colorAci = includeStyle ? curColorAci : null;
    const ltypeIdx = includeStyle ? curLtypeIdx : null;
    const flag = (colorAci !== null ? 0x01 : 0) | (ltypeIdx !== null ? 0x02 : 0);
    w.u8(type);
    w.u8(flag);
    w.u16(0); // size placeholder
    w.u16(layerIdx);
    w.u16(opts);
    if (colorAci !== null) w.u8(colorAci);
    if (ltypeIdx !== null) w.u8(ltypeIdx);
    return start;
  };

  // Low-level AC1004 entity writers (automatically respect active XCLIP / clipPolygon boundaries and entity style!)
  const writeRawLine = (layerIdx: number, p1: Point2D, p2: Point2D) => {
    const start = writeEntHeader(1, layerIdx, 0); // LINE
    w.f64(p1.x);
    w.f64(p1.y);
    w.f64(p2.x);
    w.f64(p2.y);
    w.patchU16(start + 2, w.pos - start);
  };

  const writeLine = (layerIdx: number, p1: Point2D, p2: Point2D) => {
    if (activeClips.length === 0) {
      writeRawLine(layerIdx, p1, p2);
      return;
    }
    for (const seg of clipSegmentToPolygons(p1, p2, activeClips)) {
      writeRawLine(layerIdx, seg.p1, seg.p2);
    }
  };

  const writePoint = (layerIdx: number, p: Point2D) => {
    if (activeClips.length > 0 && !pointInsideAllPolygons(p, activeClips)) return;
    const start = writeEntHeader(2, layerIdx, 0); // POINT
    w.f64(p.x);
    w.f64(p.y);
    w.patchU16(start + 2, w.pos - start);
  };

  const emitRawArc = (layerIdx: number, center: Point2D, radius: number, startAngle: number, endAngle: number) => {
    const start = writeEntHeader(8, layerIdx, 0); // ARC
    w.f64(center.x);
    w.f64(center.y);
    w.f64(radius);
    w.f64(startAngle);
    w.f64(endAngle);
    w.patchU16(start + 2, w.pos - start);
  };

  const writeCircle = (layerIdx: number, center: Point2D, radius: number) => {
    if (radius <= 1e-6) return;
    if (activeClips.length > 0 && !isDiskFullyInsidePolygons(center, radius, activeClips)) {
      const clipped = clipCircleToPolygons(center, radius, activeClips);
      if (!clipped.full) {
        for (const a of clipped.arcs) {
          emitRawArc(layerIdx, center, radius, a.startAngle, a.endAngle);
        }
        return;
      }
    }
    const start = writeEntHeader(3, layerIdx, 0); // CIRCLE
    w.f64(center.x);
    w.f64(center.y);
    w.f64(radius);
    w.patchU16(start + 2, w.pos - start);
  };

  const writeArc = (layerIdx: number, center: Point2D, radius: number, startAngle: number, endAngle: number) => {
    if (radius <= 1e-6) return;
    const arcObj = { center, radius, startAngle, endAngle, clockwise: false };
    if (activeClips.length > 0 && !isArcFullyInsidePolygons(arcObj, activeClips)) {
      for (const a of clipArcToPolygons(arcObj, activeClips)) {
        emitRawArc(layerIdx, center, radius, a.startAngle, a.endAngle);
      }
      return;
    }
    emitRawArc(layerIdx, center, radius, startAngle, endAngle);
  };

  const writeText = (
    layerIdx: number,
    pos: Point2D,
    height: number,
    text: string,
    rotation = 0,
    align: 'left' | 'center' | 'right' = 'left',
    widthFactor = 1,
    obliqueDeg = 0,
    styleIdx = 0,
  ) => {
    let rawText = text;
    let drawPos = pos;
    let drawAlign = align;
    if (!rawText) return;
    const effWf = Number.isFinite(widthFactor) && widthFactor > 0 ? widthFactor : 1;
    // Clip RAW decoded text BEFORE escaping so XCLIP never splits `\U+XXXX` escapes or over-measures escaped lengths!
    if (activeClips.length > 0) {
      const clipped = clipTextToPolygons(pos, rawText, height, rotation, activeClips, align, effWf, obliqueDeg);
      if (!clipped) return;
      rawText = clipped.text;
      drawPos = clipped.pos;
      if (clipped.trimmed) drawAlign = 'left';
    }
    // AC1004 single TEXT records are capped at 250 bytes by AutoCAD/LibreDWG; split along raw character boundaries
    // so `\U+XXXX` escapes are NEVER cut across records, and measure advance by decoded character count!
    const MAX_CHUNK = 250;
    const rawChunks: Array<{ encoded: string; rawLen: number }> = [];
    let curRaw = '';
    // Iterate by full Unicode code point (`for...of`) so surrogate pairs like `😀` are NEVER split across chunks!
    for (const ch of rawText) {
      const nextRaw = curRaw + ch;
      if (curRaw.length > 0 && sanitizeDwgText(nextRaw).length > MAX_CHUNK) {
        rawChunks.push({ encoded: sanitizeDwgText(curRaw), rawLen: curRaw.length });
        curRaw = ch;
      } else {
        curRaw = nextRaw;
      }
    }
    if (curRaw.length > 0) {
      rawChunks.push({ encoded: sanitizeDwgText(curRaw), rawLen: curRaw.length });
    }
    if (rawChunks.length === 0) return;
    const cosR = Math.cos(rotation);
    const sinR = Math.sin(rotation);
    const effH = Math.max(1e-4, height);
    // Match the shown advance (TEXT_CHAR_WIDTH * height * widthFactor, as entityBBox) so chunked runs align without gaps.
    let advance = 0;
    if (rawChunks.length > 1 && drawAlign !== 'left') {
      const totalWidth = rawText.length * effH * TEXT_CHAR_WIDTH * effWf;
      advance = drawAlign === 'center' ? -totalWidth * 0.5 : -totalWidth;
    }
    const hasWf = Math.abs(effWf - 1) > 1e-4 || styleIdx > 0;
    const hasObl = (Number.isFinite(obliqueDeg) && Math.abs(obliqueDeg) > 1e-4) || styleIdx > 0;
    const hasStyle = styleIdx > 0 && styleIdx <= 255;
    for (let ci = 0; ci < rawChunks.length; ci++) {
      const { encoded: chunk, rawLen } = rawChunks[ci];
      if (!chunk) continue;
      const chunkAlign = rawChunks.length > 1 ? 'left' : drawAlign;
      const chunkPos =
        advance === 0
          ? drawPos
          : { x: drawPos.x + advance * cosR, y: drawPos.y + advance * sinR };
      const hasRot = Math.abs(rotation) > 1e-5;
      const hAlign = chunkAlign === 'center' ? 1 : chunkAlign === 'right' ? 2 : 0;
      // AC1004 TEXT opts: 0x01=rotation(f64), 0x02=width_factor(f64), 0x04=oblique_angle(f64 rad), 0x08=style_idx(u8), 0x20=hAlign(u8), 0x40=align_pt(2RD)
      const opts =
        (hasRot ? 0x01 : 0x00) |
        (hasWf ? 0x02 : 0x00) |
        (hasObl ? 0x04 : 0x00) |
        (hasStyle ? 0x08 : 0x00) |
        (hAlign !== 0 ? 0x20 | 0x40 : 0x00);
      const start = writeEntHeader(7, layerIdx, opts); // TEXT
      w.f64(chunkPos.x);
      w.f64(chunkPos.y);
      w.f64(effH);
      w.u16(chunk.length);
      w.ascii(chunk);
      if (hasRot) w.f64(rotation);
      if (hasWf) w.f64(effWf);
      if (hasObl) w.f64((obliqueDeg * Math.PI) / 180);
      if (hasStyle) w.u8(styleIdx);
      if (hAlign !== 0) {
        w.u8(hAlign);
        w.f64(chunkPos.x);
        w.f64(chunkPos.y);
      }
      w.patchU16(start + 2, w.pos - start);
      advance += rawLen * effH * TEXT_CHAR_WIDTH * effWf;
    }
  };

  const writeRawPolyline = (
    layerIdx: number,
    verts: readonly { x: number; y: number; bulge?: number; startWidth?: number; endWidth?: number }[],
    closed: boolean,
    width?: number,
  ) => {
    if (verts.length < 2) return;
    // Tapered segments (PLINE Width) keep their own start and end width on each VERTEX.
    const vertexWidths = verts.some((v) => v.startWidth !== undefined || v.endWidth !== undefined);
    const hasWidth = vertexWidths || (typeof width === 'number' && width > 1e-6);
    // AC1004 POLYLINE opts: 0x01=flag(u8), 0x02=start_width(f64), 0x04=end_width(f64)
    const plStart = writeEntHeader(19, layerIdx, (closed ? 0x01 : 0x00) | (hasWidth ? 0x06 : 0x00), true);
    if (closed) w.u8(1);
    if (hasWidth) {
      w.f64(vertexWidths ? (verts[0].startWidth ?? width ?? 0) : width!);
      w.f64(vertexWidths ? (verts[0].endWidth ?? width ?? 0) : width!);
    }
    w.patchU16(plStart + 2, w.pos - plStart);

    for (const v of verts) {
      const hasBulge = !!v.bulge && Math.abs(v.bulge) > 1e-7;
      // AC1004 VERTEX opts: 0x01=start_width(f64), 0x02=end_width(f64), 0x04=bulge(f64)
      const vStart = writeEntHeader(20, layerIdx, (hasWidth ? 0x03 : 0x00) | (hasBulge ? 0x04 : 0x00), false);
      w.f64(v.x);
      w.f64(v.y);
      if (hasWidth) {
        w.f64(v.startWidth ?? width ?? 0);
        w.f64(v.endWidth ?? width ?? 0);
      }
      if (hasBulge) w.f64(v.bulge!);
      w.patchU16(vStart + 2, w.pos - vStart);
    }

    // SEQEND
    const seStart = writeEntHeader(17, layerIdx, 0, false);
    w.i32(plStart - entStart);
    w.patchU16(seStart + 2, w.pos - seStart);
  };

  const writePolyline = (
    layerIdx: number,
    verts: readonly { x: number; y: number; bulge?: number; startWidth?: number; endWidth?: number }[],
    closed: boolean,
    width?: number,
  ) => {
    if (verts.length < 2) return;
    if (activeClips.length > 0) {
      const pts = samplePolyline(verts, closed);
      const hasWidth = typeof width === 'number' && width > 1e-6;
      if (hasWidth) {
        const check = testWidePolylineInsidePolygons(pts, width!, closed, activeClips);
        if (check.inside) {
          writeRawPolyline(layerIdx, verts, closed, width);
          return;
        }
        if (check.ribbon.length > 0) writeFilledLoops(layerIdx, check.ribbon);
        return;
      }
      if (isPathFullyInsidePolygons(pts, closed, activeClips, 0)) {
        writeRawPolyline(layerIdx, verts, closed, width);
        return;
      }
      const count = closed ? pts.length : pts.length - 1;
      for (let i = 0; i < count; i++) {
        writeLine(layerIdx, pts[i], pts[(i + 1) % pts.length]);
      }
      return;
    }
    writeRawPolyline(layerIdx, verts, closed, width);
  };

  const writeRawSolid = (layerIdx: number, c1: Point2D, c2: Point2D, c3: Point2D, c4: Point2D) => {
    const start = writeEntHeader(11, layerIdx, 0); // SOLID
    w.f64(c1.x); w.f64(c1.y);
    w.f64(c2.x); w.f64(c2.y);
    w.f64(c3.x); w.f64(c3.y);
    w.f64(c4.x); w.f64(c4.y);
    w.patchU16(start + 2, w.pos - start);
  };

  const isConvexQuad = (q: readonly Point2D[]): boolean => {
    if (q.length !== 4) return false;
    let sign = 0;
    for (let i = 0; i < 4; i++) {
      const a = q[i];
      const b = q[(i + 1) % 4];
      const c = q[(i + 2) % 4];
      const cross = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
      if (Math.abs(cross) < 1e-10) return false;
      const s = cross > 0 ? 1 : -1;
      if (sign === 0) sign = s;
      else if (sign !== s) return false;
    }
    return true;
  };

  /**
   * Emit an arbitrary even-odd filled multi-loop region (supporting >4 vertices, concave shapes,
   * islands, holes, and active XCLIP boundaries) as exact AC1004 `SOLID` fills!
   */
  const writeFilledLoops = (layerIdx: number, rawLoops: readonly Point2D[][]) => {
    let loops: Point2D[][] = rawLoops.map((l) => l.map((p) => ({ x: p.x, y: p.y })));
    for (const clip of activeClips) {
      if (loops.length === 0) break;
      loops = booleanLoops2D(loops, [clip.map((p) => ({ x: p.x, y: p.y }))], 'intersect');
    }
    if (loops.length === 0) return;

    if (loops.length === 1 && loops[0].length === 3) {
      const l = loops[0];
      writeRawSolid(layerIdx, l[0], l[1], l[2], l[2]);
      return;
    }
    if (loops.length === 1 && isConvexQuad(loops[0])) {
      const l = loops[0];
      writeRawSolid(layerIdx, l[0], l[1], l[3], l[2]);
      return;
    }
    // Triangulate >4-vertex polygons, concave polygons, and multi-loop regions with holes!
    const tris = triangulateLoops2D(loops);
    for (const [a, b, c] of tris) {
      writeRawSolid(layerIdx, a, b, c, c);
    }
  };

  const anonDimBlocks: Array<{
    name: string;
    dim: DimensionEntity;
    layerIdx: number;
    colorAci: number | null;
    ltypeIdx: number | null;
  }> = [];

  // Precomputed AC1004 header-simulated doc (AC1004 preserves precision via $LUPREC at 0x166,
  // and 15-char $DIMPOST/$DIMAPOST suffix slots). Used to detect when a native DIMENSION needs its exact
  // resolved label written into the DWG text field so tolerances, limits, precision, suffix, and alt units
  // NEVER silently mutate on save/reopen, while keeping normal dimensions LIVE & associative (no frozen textOverride)!
  const ac1004HeaderStyle = {
    ...doc.dimStyle,
    precision: Math.max(0, Math.min(8, Math.round(doc.dimStyle.precision))),
    tickStyle: doc.dimStyle.tickStyle === 'archtick' ? ('archtick' as const) : ('arrow' as const),
    unitSuffix: doc.dimStyle.unitSuffix ? doc.dimStyle.unitSuffix.slice(0, 12) : '',
    altSuffix: doc.dimStyle.altSuffix ? doc.dimStyle.altSuffix.slice(0, 12) : '',
    linearFactor: 1,
    roundOff: 0,
    unitFormat: 2,
    zeroSuppression: 0,
  };
  let inPaperBlock = false;
  let currentFieldSpace: FieldEvalContext['space'] = 'model';
  const ac1004HeaderSimDoc: CadDocument = {
    ...doc,
    dimStyle: ac1004HeaderStyle,
    dimStyles: [ac1004HeaderStyle],
  };

  const emitExplodedDimension = (
    layerIdx: number,
    e: DimensionEntity,
    g: ReturnType<typeof computeDimensionGeometry>,
  ) => {
    const ds = resolveDimStyle(e, doc);
    const sc = e.dimScale ?? ds.scale ?? 1;
    const th = ds.textHeight * sc;
    const dimArc = e.dimType === 'arcLength' && g.arc ? arcLengthPrimitives(e, g, doc, 'AC1004') : undefined;
    // DIMINSPECT: the frame, its label and its rate, as on screen (maal-hjaelpebue-02 r2 N1).
    const writeInspection = () => {
      const insp = dimensionInspectionLayout(e, g, th);
      for (const stroke of insp?.strokes ?? []) for (let i = 1; i < stroke.length; i++) writeLine(layerIdx, stroke[i - 1], stroke[i]);
      for (const t of insp?.texts ?? []) writeText(layerIdx, t.pos, insp!.fontHeight, t.text, insp!.angle, 'center');
    };
    if (dimArc) {
      for (const arc of dimArc.arcs) writeArc(layerIdx, arc.center, arc.radius, arc.startAngle, arc.endAngle);
    } else if (g.jogPath && g.jogPath.length >= 2) {
      for (const [a, z] of joggedDimensionSegments(e, g, doc)) writeLine(layerIdx, a, z);
    } else if (g.arc) {
      writeArc(layerIdx, g.arc.center, g.arc.radius, g.arc.startAngle, g.arc.endAngle);
      for (const [a, b] of g.extraLines ?? []) writeLine(layerIdx, a, b);
    } else {
      for (const [a, b] of dimensionLinePieces(g)) writeLine(layerIdx, a, b);
    }
    for (const tk of computeDimensionTicks(e, g, doc)) {
      if (tk.kind === 'archtick') {
        writeLine(layerIdx, tk.p1, tk.p2);
        if (tk.ext) writeLine(layerIdx, tk.ext[0], tk.ext[1]);
      } else {
        writeFilledLoops(layerIdx, [tk.kind === 'dot' ? tk.loop : tk.triangle]);
      }
    }
    if (dimArc) {
      for (const [a, b] of dimArc.lines) writeLine(layerIdx, a, b);
      for (const { position, text } of dimArc.labels) writeText(layerIdx, position, th, text, g.textAngle, 'center');
      writeInspection();
      return;
    }
    if (g.ext1Start && g.ext1End) writeLine(layerIdx, g.ext1Start, g.ext1End);
    if (g.ext2Start && g.ext2End) writeLine(layerIdx, g.ext2Start, g.ext2End);
    for (const arc of g.arcExtensions ?? []) writeArc(layerIdx, arc.center, arc.radius, arc.startAngle, arc.endAngle);
    writeText(layerIdx, computeDimensionTextPos(g, th), th, g.label, g.textAngle, 'center');
    writeInspection();
  };

  /**
   * Emit a native editable AC1004 `DIMENSION` entity (type 23) with its own anonymous `*Dk` geometry block.
   * Falls back cleanly to exploded primitives when per-entity `dimScale`, `dot` ticks, or named style sizes
   * differ from AC1004 header capabilities, and preserves exact formatted labels (tolerances, limits, precision,
   * suffix, alternate units) whenever they differ from default AC1004 header formatting.
   */
  const writeNativeDimension = (
    layerIdx: number,
    e: DimensionEntity,
    g: ReturnType<typeof computeDimensionGeometry>,
  ): boolean => {
    const ds = resolveDimStyle(e, doc);
    const hasDimScaleOverride = e.dimScale !== undefined && Math.abs(e.dimScale - doc.dimStyle.scale) > 1e-6;
    const hasTickMismatch = ds.tickStyle === 'dot' || ds.tickStyle !== doc.dimStyle.tickStyle;
    const hasNamedSizeDiff =
      Math.abs(ds.textHeight - doc.dimStyle.textHeight) > 1e-6 ||
      Math.abs(ds.arrowSize - doc.dimStyle.arrowSize) > 1e-6 ||
      Math.abs(ds.extOffset - doc.dimStyle.extOffset) > 1e-6 ||
      Math.abs(ds.extExtend - doc.dimStyle.extExtend) > 1e-6 ||
      Math.abs(ds.scale - doc.dimStyle.scale) > 1e-6;
    if (hasDimScaleOverride || hasTickMismatch || hasNamedSizeDiff) {
      return false;
    }

    let flag1 = 0;
    let defPt: Point2D = g.dimLineEnd;
    let textMid: Point2D = g.textPoint;
    let p13: Point2D | null = null;
    let p14: Point2D | null = null;
    let p15: Point2D | null = null;
    let rotRad: number | null = null;

    if (e.dimType === 'diameter') {
      flag1 = 3;
      defPt = g.dimLineStart;
      textMid = g.textPoint;
      p15 = g.dimLineEnd;
    } else if (e.dimType === 'radius') {
      flag1 = 4;
      defPt = e.p1;
      textMid = g.textPoint;
      p15 = g.dimLineEnd;
    } else if (e.dimType === 'angular' && e.p3) {
      flag1 = 5;
      const midA = g.arc ? g.arc.startAngle + arcSweepCCW(g.arc.startAngle, g.arc.endAngle) * 0.5 : 0;
      defPt = g.arc ? polarPoint(e.p1, g.arc.radius, midA) : e.textPos;
      textMid = g.textPoint;
      p13 = e.p2;
      p14 = e.p3;
      p15 = e.p1;
    } else if (e.dimType === 'ordinate') {
      const { isY } = ordinateMeasurement(e);
      flag1 = 6 | (isY ? 0 : 64);
      defPt = e.ordinateOrigin ?? { x: 0, y: 0 };
      textMid = e.textPos;
      p13 = e.p1;
      p14 = e.textPos;
    } else if (e.dimType === 'aligned') {
      flag1 = 1;
      defPt = g.dimLineEnd;
      textMid = g.textPoint;
      p13 = e.p1;
      p14 = e.p2;
    } else if (e.dimType === 'linear') {
      flag1 = 0;
      defPt = g.dimLineEnd;
      textMid = g.textPoint;
      p13 = e.p1;
      p14 = e.p2;
      rotRad = effectiveLinearRotation(e);
    } else {
      return false;
    }

    // Preserve exact formatted label when reopening under AC1004 header defaults would otherwise alter it
    const simWithOverride = computeDimensionGeometry(
      { ...e, styleName: undefined, ...(e.dimType === 'ordinate' ? { ordinatePlain: true } : {}), textOverride: e.textOverride },
      ac1004HeaderSimDoc,
    ).label;
    let rawTxt = '';
    if (e.textOverride) {
      rawTxt = simWithOverride === g.label ? e.textOverride : g.label;
    } else if (simWithOverride !== g.label) {
      rawTxt = g.label;
    }
    const txt = rawTxt ? truncateDwgEncodedText(rawTxt, 250) : '';

    const blkIdx = anonDimBlocks.length;
    anonDimBlocks.push({
      name: `*D${blkIdx}`,
      dim: e,
      layerIdx,
      colorAci: curColorAci,
      ltypeIdx: curLtypeIdx,
    });

    const opts =
      0x02 |
      (txt.length > 0 ? 0x04 : 0) |
      (p13 ? 0x08 : 0) |
      (p14 ? 0x10 : 0) |
      (p15 ? 0x20 : 0) |
      (rotRad !== null ? 0x100 : 0);

    const start = writeEntHeader(23, layerIdx, opts, true); // DIMENSION
    w.u16(blkIdx); // anonymous *Dk block table index
    w.f64(defPt.x);
    w.f64(defPt.y);
    w.f64(textMid.x);
    w.f64(textMid.y);
    w.u8(flag1);
    if (txt.length > 0) {
      w.u16(txt.length);
      w.ascii(txt);
    }
    if (p13) {
      w.f64(p13.x);
      w.f64(p13.y);
    }
    if (p14) {
      w.f64(p14.x);
      w.f64(p14.y);
    }
    if (p15) {
      w.f64(p15.x);
      w.f64(p15.y);
    }
    if (rotRad !== null) {
      w.f64(rotRad);
    }
    w.patchU16(start + 2, w.pos - start);
    return true;
  };

  const emitEntity = (e: CadEntity, depth = 0) => {
    if (e.visible === false || depth > 8) return;
    const li = layerIndexOf(e.layer);
    const prevColor = curColorAci;
    const prevLtype = curLtypeIdx;
    curColorAci = e.color === 'BYLAYER' ? null : e.color === 'BYBLOCK' ? 0 : hexToClosestAci(e.color);
    curLtypeIdx = e.linetype === 'BYLAYER' ? null : ltypeIndexOf(e.linetype);
    try {
    switch (e.type) {
      case 'line':
        writeLine(li, e.p1, e.p2);
        break;
      case 'point':
        writePoint(li, e.position);
        break;
      case 'circle':
        writeCircle(li, e.center, e.radius);
        break;
      case 'arc':
        writeArc(
          li,
          e.center,
          e.radius,
          e.clockwise ? e.endAngle : e.startAngle,
          e.clockwise ? e.startAngle : e.endAngle,
        );
        break;
      case 'polyline':
        writePolyline(li, e.vertices, e.closed, e.width);
        break;
      case 'ellipse':
        writePolyline(li, sampleEllipse(e, activeClips.length > 0 ? 96 : 48), e.startAngle === undefined);
        break;
      case 'spline':
        writePolyline(li, sampleSplineEntity(e, activeClips.length > 0 ? 28 : 24), e.closed);
        break;
      case 'xline':
        writeLine(
          li,
          { x: e.origin.x - e.dir.x * 5000, y: e.origin.y - e.dir.y * 5000 },
          { x: e.origin.x + e.dir.x * 5000, y: e.origin.y + e.dir.y * 5000 },
        );
        break;
      case 'ray':
        writeLine(li, e.origin, { x: e.origin.x + e.dir.x * 5000, y: e.origin.y + e.dir.y * 5000 });
        break;
      case 'text': {
        const tStyle = e.styleName
          ? doc.textStyles?.find((s) => s.name.toLowerCase() === e.styleName!.toLowerCase())
          : undefined;
        writeText(
          li,
          e.position,
          effectiveTextHeight(doc, e, inPaperBlock),
          evaluateFieldText(e.fieldExpr || e.text, doc, e, { space: currentFieldSpace }),
          e.rotation,
          e.align,
          e.widthFactor ?? tStyle?.widthFactor ?? 1,
          e.obliqueDeg ?? tStyle?.obliqueDeg ?? 0,
          styleIndexOf(e.styleName),
        );
        break;
      }
      case 'mtext': {
        const resolved = evaluateFieldText(e.fieldExpr || e.text, doc, e, { space: currentFieldSpace });
        const effH = effectiveTextHeight(doc, e, inPaperBlock);
        const mStyle = e.styleName
          ? doc.textStyles?.find((s) => s.name.toLowerCase() === e.styleName!.toLowerCase())
          : undefined;
        const mStyleIdx = styleIndexOf(e.styleName);
        const mWf = mStyle?.widthFactor ?? 1;
        const mObl = mStyle?.obliqueDeg ?? 0;
        for (const line of mtextLineBaselines(e, resolved, effH)) {
          writeText(li, line.pos, effH, line.text, e.rotation, 'left', mWf, mObl, mStyleIdx);
        }
        break;
      }
      case 'hatch': {
        if (e.pattern === 'SOLID') {
          writeFilledLoops(li, e.loops);
        } else {
          const segs = generateHatchSegments(e.loops, e.pattern, e.angle, e.scale, 180);
          for (const s of segs) writeLine(li, s.p1, s.p2);
        }
        break;
      }
      case 'dimension': {
        const g = computeDimensionGeometry(e, doc);
        if (activeClips.length === 0 && !inPaperBlock && writeNativeDimension(li, e, g)) {
          break;
        }
        emitExplodedDimension(li, e, g);
        break;
      }
      case 'leader': {
        const arrSz = e.arrowSize ?? doc.dimStyle.arrowSize;
        for (const branch of [e.points, ...(e.extraLeaders ?? [])]) {
          for (let i = 0; i < branch.length - 1; i++) {
            writeLine(li, branch[i], branch[i + 1]);
          }
          if (branch.length >= 2 && arrSz > 1e-4 && dist(branch[0], branch[1]) > 1e-4) {
            writeFilledLoops(li, [makeArrowTriangle(branch[0], angleBetweenPoints(branch[0], branch[1]), arrSz)]);
          }
        }
        if (e.text && e.points.length > 0) {
          const leaderText = leaderTextPlacement(e);
          if (leaderText) writeText(li, leaderText.position, e.textHeight, evaluateFieldText(e.text, doc, e, { space: currentFieldSpace }), leaderText.rotation, leaderText.align);

        }
        break;
      }
      case 'donut': {
        const emitUnclippedDonut = () => {
          const midR = (e.innerRadius + e.outerRadius) * 0.5;
          const thick = Math.max(1e-4, e.outerRadius - e.innerRadius);
          if (midR > 1e-5) {
            writeRawPolyline(
              li,
              [
                { x: e.center.x + midR, y: e.center.y, bulge: 1 },
                { x: e.center.x - midR, y: e.center.y, bulge: 1 },
              ],
              true,
              thick,
            );
          } else {
            const pts: Point2D[] = [];
            for (let i = 0; i < 48; i++) {
              const a = (i / 48) * Math.PI * 2;
              pts.push({ x: e.center.x + e.outerRadius * Math.cos(a), y: e.center.y + e.outerRadius * Math.sin(a) });
            }
            writeFilledLoops(li, [pts]);
          }
        };
        if (activeClips.length > 0 && !isDiskFullyInsidePolygons(e.center, e.outerRadius, activeClips)) {
          const outerLoop = sampleCircleWithClipIntersections(e.center, e.outerRadius, activeClips, 64, false);
          const donutLoops: Point2D[][] = [outerLoop];
          if (e.innerRadius > 1e-4) {
            donutLoops.push(sampleCircleWithClipIntersections(e.center, e.innerRadius, activeClips, 64, true));
          }
          writeFilledLoops(li, donutLoops);
        } else {
          emitUnclippedDonut();
        }
        break;
      }
      case 'mline': {
        const { left, right } = computeMLineOutlines(e.points, e.width, e.justification, e.closed);
        if (e.joints?.length || e.openings?.length) {
          for (const [p1, p2] of wallSegments(e, doc)) writeLine(li, p1, p2);
        } else {
          writePolyline(li, left, e.closed);
          writePolyline(li, right, e.closed);
        }
        if (!e.joints?.length && !e.openings?.length && !e.closed && e.caps && left.length >= 2 && right.length >= 2) {
          writeLine(li, left[0], right[0]);
          writeLine(li, left[left.length - 1], right[right.length - 1]);
        }
        break;
      }
      case 'wipeout': {
        if (e.points.length < 3) break;
        if (activeClips.length > 0) {
          let loops: Point2D[][] = [e.points.map((p) => ({ x: p.x, y: p.y }))];
          for (const clip of activeClips) {
            if (loops.length === 0) break;
            loops = booleanLoops2D(loops, [clip.map((p) => ({ x: p.x, y: p.y }))], 'intersect');
          }
          for (const loop of loops) {
            if (loop.length >= 3) writeRawPolyline(li, loop, true);
          }
        } else {
          writeRawPolyline(li, e.points, true);
        }
        break;
      }
      case 'table': {
        const totalW = e.colWidths.reduce((a, b) => a + b, 0);
        const titleH = e.title ? e.textHeight * TABLE_TITLE_ROW : 0;
        const totalH = titleH + e.rowHeights.reduce((a, b) => a + b, 0);
        let cy = e.position.y;
        writeLine(li, { x: e.position.x, y: cy }, { x: e.position.x + totalW, y: cy });
        if (e.title) {
          const titleText = evaluateFieldText(e.title, doc, e, { space: currentFieldSpace });
          const titleCap = e.textHeight * TABLE_TITLE_SCALE;
          const titleWf = tableTextWidthFactor(titleText, titleCap, totalW, true);
          writeText(li, { x: e.position.x + totalW * 0.5, y: tableTextBaseline(cy, titleH, titleCap) }, titleCap, titleText, 0, 'center', titleWf);
          cy -= titleH;
          writeLine(li, { x: e.position.x, y: cy }, { x: e.position.x + totalW, y: cy });
        }
        for (let r = 0; r < e.rows; r++) {
          const rh = e.rowHeights[r] ?? e.textHeight * 2;
          let cx = e.position.x;
          for (let c = 0; c < e.cols; c++) {
            const cw = e.colWidths[c] ?? 60;
            const val = e.cells[r]?.[c] ?? '';
            if (val) {
              const cellText = evaluateFieldText(val, doc, e, { space: currentFieldSpace });
              const cellWf = tableTextWidthFactor(cellText, e.textHeight, cw, r === 0);
              writeText(li, { x: cx + tableCellInset(e.textHeight, cw), y: tableTextBaseline(cy, rh, e.textHeight) }, e.textHeight, cellText, 0, 'left', cellWf);
            }
            cx += cw;
          }
          cy -= rh;
          writeLine(li, { x: e.position.x, y: cy }, { x: e.position.x + totalW, y: cy });
        }
        let vx = e.position.x;
        for (let c = 0; c <= e.cols; c++) {
          const startY = c === 0 || c === e.cols ? e.position.y : e.position.y - titleH;
          writeLine(li, { x: vx, y: startY }, { x: vx, y: e.position.y - totalH });
          if (c < e.cols) vx += e.colWidths[c] ?? 60;
        }
        break;
      }
      case 'insert': {
        const children = resolveDynamicInsertEntities(e, doc, { applyLayerVisibility: false });
        const hasClip = Boolean(e.clipPolygon && e.clipPolygon.length >= 3);
        if (hasClip) activeClips.push(e.clipPolygon!);
        try {
          for (const ch of children) {
            if (ch.visible === false) continue;
            emitEntity(ch, depth + 1);
          }
        } finally {
          if (hasClip) activeClips.pop();
        }
        break;
      }
      case 'image':
        // billede-i-dxf-01: a picture is never a frame among the user's own lines. This DWG has no IMAGE: left out.
        break;
      case 'gradient':
      case 'region': {
        let loops = e.loops;
        const hadClips = activeClips.length > 0;
        if (hadClips) {
          loops = e.loops.map((l) => l.map((p) => ({ x: p.x, y: p.y })));
          for (const clip of activeClips) {
            if (loops.length === 0) break;
            loops = booleanLoops2D(loops, [clip.map((p) => ({ x: p.x, y: p.y }))], 'intersect');
          }
        }
        const savedClips = hadClips ? activeClips.splice(0, activeClips.length) : [];
        try {
          for (const loop of loops) {
            if (loop.length >= 3) writePolyline(li, loop, true);
          }
        } finally {
          if (savedClips.length > 0) activeClips.push(...savedClips);
        }
        break;
      }
      case 'tolerance': {
        const displayRows = getToleranceDisplayRows(e);
        const rot = e.rotation ?? 0;
        const sinR = Math.sin(rot);
        const cosR = Math.cos(rot);
        const toAc1004GdtCell = (cell: string): string =>
          cell
            .replace(/⌖/g, 'position')
            .replace(/⊥/g, 'perpendicularity')
            .replace(/∥/g, 'parallelism')
            .replace(/◎/g, 'concentricity')
            .replace(/⏥/g, 'flatness')
            .replace(/⎯/g, 'straightness')
            .replace(/○/g, 'circularity')
            .replace(/⌭/g, 'cylindricity')
            .replace(/⌒/g, 'profileLine')
            .replace(/⌓/g, 'profileSurface')
            .replace(/∠/g, 'angularity')
            .replace(/↗/g, 'runout')
            .replace(/⌰/g, 'totalRunout')
            .replace(/⌯/g, 'symmetry')
            .replace(/⌀/g, 'Ø')
            .replace(/Ⓜ/g, '(M)')
            .replace(/Ⓛ/g, '(L)')
            .replace(/Ⓢ/g, '(S)')
            .replace(/Ⓟ/g, '(P)');
        displayRows.forEach((rowCells, rIdx) => {
          const offset = rIdx * e.height * 2;
          writeText(
            li,
            { x: e.position.x + offset * sinR, y: e.position.y - offset * cosR },
            e.height,
            `[${rowCells.map(toAc1004GdtCell).join('|')}]`,
            rot,
          );
        });
        break;
      }
      case 'arctext': {
        for (const glyph of arctextGlyphs(e, evaluateFieldText(e.text, doc, e, { space: currentFieldSpace }))) {
          writeText(li, glyph.pos, e.height, glyph.char, glyph.rotation, 'center');
        }
        break;
      }
      case 'xref': {
        if (e.loaded) {
          const m = matBlockTransform(e.position, e.rotation, e.scaleX, e.scaleY, { x: 0, y: 0 });
          const hasClip = Boolean(e.clipPolygon && e.clipPolygon.length >= 3);
          if (hasClip) activeClips.push(e.clipPolygon!);
          try {
            for (const ch of e.entities) emitEntity(transformEntityByMatrix(ch, m), depth + 1);
          } finally {
            if (hasClip) activeClips.pop();
          }
        }
        break;
      }
      case 'pdfunderlay':
        // underlag-i-dxf-01: a PDF underlay is a reference, never loose lines in the file.
        break;
    }
    } finally {
      curColorAci = prevColor;
      curLtypeIdx = prevLtype;
    }
  };

  for (const entity of doc.entities) {
    // Preserve entities on off/frozen layers so recipients can turn on / thaw layers in AutoCAD!
    if (entity.visible === false) continue;
    emitEntity(entity);
  }

  const entEnd = w.pos;

  // Collect per-layout Paper Space blocks (`*P{idx}`) and custom layout sheet metadata (`*F2D_LYT`)
  const paperBlocks: Array<{ name: string; entities: readonly CadEntity[]; layout: CadDocument['layouts'][number] }> = [];
  for (let li = 0; li < (doc.layouts?.length ?? 0); li++) {
    const pEnts = doc.layouts[li]?.paperEntities ?? [];
    if (pEnts.length > 0) {
      paperBlocks.push({ name: `*P${li}`, entities: pEnts, layout: doc.layouts[li] });
    }
  }
  const layoutMetaPayload =
    doc.layouts && doc.layouts.length > 0
      ? `FREE2DCAD_LAYOUTS_B64:${encodeBase64Utf8(
          JSON.stringify({
            primaryLayoutIdx: 0,
            layouts: doc.layouts.map(({ paperEntities: _pe, ...rest }) => rest),
          }),
        )}`
      : null;

  // BLOCK Table (38 bytes per entry: flag(1) + name(32) + blkEntRelOffset(4) + pad(1))
  // Keep anonymous `*D` dim blocks first (indices 0..anonDimBlocks.length-1) so DIMENSION u16 indices stay exact!
  const blkTblAddr = w.pos;
  const blkOffsetPatches: number[] = [];
  for (const ad of anonDimBlocks) {
    w.u8(1); // anonymous block flag
    w.fixedAscii(ad.name, 32);
    blkOffsetPatches.push(w.pos);
    w.u32(0x40000000); // patched once block-entities section is written
    w.u8(0); // pad to 38 bytes
  }
  const paperBlkOffsetPatches: number[] = [];
  for (const pb of paperBlocks) {
    w.u8(1);
    w.fixedAscii(pb.name, 32);
    paperBlkOffsetPatches.push(w.pos);
    w.u32(0x40000000);
    w.u8(0);
  }
  let layoutMetaOffsetPatch: number | null = null;
  if (layoutMetaPayload) {
    w.u8(1);
    w.fixedAscii('*F2D_LYT', 32);
    layoutMetaOffsetPatch = w.pos;
    w.u32(0x40000000);
    w.u8(0);
  }
  const totalBlkCount = anonDimBlocks.length + paperBlocks.length + (layoutMetaPayload ? 1 : 0);

  // LAYER Table (38 bytes per entry: flag(1) + name(32) + color(int16) + ltype(uint16) + pad(1))
  const layerAddr = w.pos;
  for (let i = 0; i < orderedLayers.length; i++) {
    const layer = orderedLayers[i];
    const flags = (layer.frozen ? 1 : 0) | (layer.locked ? 4 : 0);
    const aci = layerColorAci(layer);
    w.u8(flags);
    w.fixedAscii(dwgLayerNames[i], 32);
    w.i16(layer.visible ? aci : -aci);
    w.u16(ltypeIndexOf(layer.linetype));
    w.u8(0); // padding to 38 bytes
  }

  // STYLE Table (194 bytes per entry: flag(1) + name(32) + height(8) + widthFactor(8) + obliqueRad(8) + gen(1) + lastHeight(8) + font(64) + bigfont(64))
  const STYLE_REC_SIZE = 194;
  const styleAddr = w.pos;
  for (const entry of orderedStyles) {
    const ts = entry.style;
    const h = ts.height > 0 ? ts.height : 0;
    const wf = ts.widthFactor > 0 ? ts.widthFactor : 1;
    const oblRad = ((ts.obliqueDeg ?? 0) * Math.PI) / 180;
    w.u8(0); // flag
    w.fixedAscii(entry.dwgName, 32);
    w.f64(h);
    w.f64(wf);
    w.f64(oblRad);
    w.u8(0); // generation
    w.f64(h > 0 ? h : 2.5);
    w.fixedAscii(dwgFontFileForStyle(ts), 64);
    w.fixedAscii('', 64);
  }

  // LTYPE Table (187 bytes per entry: flag(1) + name(32) + desc(48) + align(1) + numDashes(1) + totalLen(8) + 12*dash(96))
  const LTYPE_REC_SIZE = 187;
  const ltypeAddr = w.pos;
  for (const ltName of orderedLtypes) {
    // linjetype-skala-03: the drawing's own lengths (signed) for each built-in linetype; at most 12 elements here.
    const known = ltName !== 'CONTINUOUS' && ltName !== 'BYBLOCK' && Object.prototype.hasOwnProperty.call(LINETYPE_DASHES, ltName);
    const clippedDashes = known ? exchangeLinetypePattern(doc.settings, ltName).slice(0, 12) : [];
    const totalLen = clippedDashes.reduce((acc, v) => acc + Math.abs(v), 0);
    w.u8(0); // flag
    w.fixedAscii(ltName, 32);
    w.fixedAscii(ltName === 'CONTINUOUS' ? 'Solid line' : ltName, 48);
    w.u8(65); // 'A' alignment
    w.u8(clippedDashes.length);
    w.f64(totalLen);
    for (let i = 0; i < 12; i++) {
      if (i < clippedDashes.length) {
        w.f64(clippedDashes[i]);
      } else {
        w.f64(0);
      }
    }
  }

  // Block-Entities section (BLOCK(12) + primitives + ENDBLK(13)) for `*D`, `*P`, and `*F2D_LYT` anonymous blocks
  const blkEntStart = w.pos;
  for (let bi = 0; bi < anonDimBlocks.length; bi++) {
    const ad = anonDimBlocks[bi];
    w.patchU32(blkOffsetPatches[bi], ((w.pos - blkEntStart) | 0x40000000) >>> 0);
    const bStart = writeEntHeader(12, ad.layerIdx, 0, false); // BLOCK
    w.f64(0);
    w.f64(0);
    w.patchU16(bStart + 2, w.pos - bStart);
    const savedColor: number | null = curColorAci;
    const savedLtype: number | null = curLtypeIdx;
    curColorAci = ad.colorAci;
    curLtypeIdx = ad.ltypeIdx;
    try {
      emitExplodedDimension(ad.layerIdx, ad.dim, computeDimensionGeometry(ad.dim, doc, true));
    } finally {
      curColorAci = savedColor;
      curLtypeIdx = savedLtype;
    }
    const ebStart = writeEntHeader(13, ad.layerIdx, 0, false); // ENDBLK
    w.patchU16(ebStart + 2, w.pos - ebStart);
  }
  for (let pi = 0; pi < paperBlocks.length; pi++) {
    const pb = paperBlocks[pi];
    w.patchU32(paperBlkOffsetPatches[pi], ((w.pos - blkEntStart) | 0x40000000) >>> 0);
    const bStart = writeEntHeader(12, 0, 0, false); // BLOCK
    w.f64(0);
    w.f64(0);
    w.patchU16(bStart + 2, w.pos - bStart);
    inPaperBlock = true;
    currentFieldSpace = pb.layout;
    try {
      for (const pe of pb.entities) {
        if (pe.visible === false) continue;
        emitEntity(pe);
      }
    } finally {
      inPaperBlock = false;
      currentFieldSpace = 'model';
    }
    const ebStart = writeEntHeader(13, 0, 0, false); // ENDBLK
    w.patchU16(ebStart + 2, w.pos - ebStart);
  }
  if (layoutMetaPayload && layoutMetaOffsetPatch !== null) {
    w.patchU32(layoutMetaOffsetPatch, ((w.pos - blkEntStart) | 0x40000000) >>> 0);
    const bStart = writeEntHeader(12, 0, 0, false); // BLOCK
    w.f64(0);
    w.f64(0);
    w.patchU16(bStart + 2, w.pos - bStart);
    const CHUNK = 220;
    for (let off = 0, ci = 0; off < layoutMetaPayload.length; off += CHUNK, ci++) {
      const part = layoutMetaPayload.slice(off, off + CHUNK);
      const tStart = writeEntHeader(7, 0, 0, false); // pure ASCII TEXT chunk
      w.f64(0);
      w.f64(-ci * 2);
      w.f64(1);
      w.u16(part.length);
      w.ascii(part);
      w.patchU16(tStart + 2, w.pos - tStart);
    }
    const ebStart = writeEntHeader(13, 0, 0, false); // ENDBLK
    w.patchU16(ebStart + 2, w.pos - ebStart);
  }
  const blkEntEnd = w.pos;

  // Patch AC1004 header variables ($LTSCALE, $TEXTSIZE, $FILLETRAD, $LUNITS/$LUPREC, $USERI4/$USERI5 units, & full $DIM* style)
  const hasTol = doc.dimStyle.toleranceMode === 'symmetrical' || doc.dimStyle.toleranceMode === 'deviation';
  const hasLim = doc.dimStyle.toleranceMode === 'limits';
  const dimPrec = Math.max(0, Math.min(8, Math.round(doc.dimStyle.precision)));
  // A drawing imported with units Desk2D cannot represent keeps its original code (never relabelled).
  const unitCode =
    doc.settings.unsupportedSourceUnitsCode ??
    (doc.settings.units === 'in'
      ? 1
      : doc.settings.units === 'ft'
        ? 2
        : doc.settings.units === 'cm'
          ? 5
          : doc.settings.units === 'm'
            ? 6
            : 4);
  w.patchF64(0x132, exchangeLtscale(doc)); // $LTSCALE: the pattern Desk2D shows (linetypeScale.ts)
  w.patchF64(0x13a, doc.settings.textHeight > 0 ? doc.settings.textHeight : 12); // $TEXTSIZE
  w.patchU16(0x164, 2); // $LUNITS = Decimal
  w.patchU16(0x166, dimPrec); // $LUPREC = dimension decimal places (prevents frozen textOverride on reopen!)
  w.patchF64(0x182, doc.settings.filletRadius >= 0 ? doc.settings.filletRadius : 0); // $FILLETRAD
  w.patchF64(0x1a3, doc.dimStyle.scale > 0 ? doc.dimStyle.scale : 1);
  w.patchF64(0x1ab, doc.dimStyle.arrowSize > 0 ? doc.dimStyle.arrowSize : 6);
  w.patchF64(0x1b3, doc.dimStyle.extOffset >= 0 ? doc.dimStyle.extOffset : 3);
  // $DIMDLI (between DIMEXO and DIMEXE): the value read from the file, or the spacing Desk2D stacks with
  w.patchF64(0x1bb, doc.dimStyle.lineIncrement !== undefined && doc.dimStyle.lineIncrement >= 0 ? doc.dimStyle.lineIncrement : effectiveDimLineIncrement(doc.dimStyle));
  w.patchF64(0x1c3, doc.dimStyle.extExtend >= 0 ? doc.dimStyle.extExtend : 4);
  w.patchF64(0x1cb, doc.dimStyle.toleranceUpper ?? 0);
  w.patchF64(0x1d3, dimToleranceMinus(doc.dimStyle));
  w.patchF64(0x1db, doc.dimStyle.textHeight > 0 ? doc.dimStyle.textHeight : 10);
  w.patchF64(0x1eb, doc.dimStyle.tickStyle === 'archtick' ? doc.dimStyle.arrowSize * 0.5 : 0);
  w.patchU8(0x1f3, hasTol ? 1 : 0); // $DIMTOL
  w.patchU8(0x1f4, hasLim ? 1 : 0); // $DIMLIM
  w.patchU16(0x375, 0x4632); // $USERI4 = 'F2' magic identifying persisted $INSUNITS in $USERI5
  w.patchU16(0x377, unitCode); // $USERI5 = $INSUNITS unit code (1=in, 2=ft, 4=mm, 5=cm, 6=m)
  w.patchU8(0x3a1, doc.dimStyle.altUnits ? 1 : 0); // $DIMALT
  w.patchU16(0x3a2, dimPrec); // $DIMALTD
  if (doc.dimStyle.dimPost !== undefined) {
    w.patchFixedAscii(0x3a5, doc.dimStyle.dimPost, 16); // $DIMPOST
  } else if (doc.dimStyle.unitSuffix) {
    w.patchFixedAscii(0x3a5, `<> ${doc.dimStyle.unitSuffix}`, 16); // $DIMPOST
  }
  if (doc.dimStyle.altPost !== undefined) {
    w.patchFixedAscii(0x3b5, doc.dimStyle.altPost, 16); // $DIMAPOST
  } else if (doc.dimStyle.altSuffix) {
    w.patchFixedAscii(0x3b5, ` ${doc.dimStyle.altSuffix}`, 16); // $DIMAPOST
  }
  w.patchF64(0x3c5, doc.dimStyle.altScale ?? (1 / 25.4)); // $DIMALTF

  // Patch header section pointers
  w.patchU32(0x14, entStart);
  w.patchU32(0x18, entEnd);
  if (totalBlkCount > 0) {
    w.patchU32(0x1c, blkEntStart);
    w.patchU32(0x20, ((blkEntEnd - blkEntStart) | 0x40000000) >>> 0);
    w.patchU32(0x24, blkEntEnd);
    w.patchU32(0x28, 0x40000000);
    // BLOCK table descriptor at 0x2c (recordSize=38, count, flags=0, address)
    w.patchU16(0x2c, 38);
    w.patchU16(0x2e, totalBlkCount);
    w.patchU16(0x30, 0);
    w.patchU32(0x32, blkTblAddr);
  } else {
    w.patchU32(0x1c, blkEntEnd);
    w.patchU32(0x20, 0x40000000);
    w.patchU32(0x24, blkEntEnd);
    w.patchU32(0x28, 0x40000000);
  }

  // LAYER table descriptor at 0x36 (recordSize=38, count, flags=0, address)
  w.patchU16(0x36, 38);
  w.patchU16(0x38, orderedLayers.length);
  w.patchU16(0x3a, 0);
  w.patchU32(0x3c, layerAddr);

  // STYLE table descriptor at 0x40 (recordSize=194, count, flags=0, address)
  w.patchU16(0x40, STYLE_REC_SIZE);
  w.patchU16(0x42, orderedStyles.length);
  w.patchU16(0x44, 0);
  w.patchU32(0x46, styleAddr);

  // LTYPE table descriptor at 0x4a (recordSize=187, count, flags=0, address)
  w.patchU16(0x4a, LTYPE_REC_SIZE);
  w.patchU16(0x4c, orderedLtypes.length);
  w.patchU16(0x4e, 0);
  w.patchU32(0x50, ltypeAddr);

  // Small zero trailer for safety
  w.zeros(16);
  return w.toUint8Array();
}

/**
 * Summarize any v3 features/entities that will be simplified or flattened when exporting to binary AC1004 DWG
 * (so the UI can present an honest, explicit notice and recommend AC1015 DXF for lossless round-trip).
 */
export function summarizeDwgExportSimplifications(doc: CadDocument): string[] {
  const notes: string[] = [];
  const all = [...doc.entities, ...(doc.layouts ?? []).flatMap((l) => l.paperEntities ?? [])];
  if (all.some((e) => e.type === 'mline' && e.openings?.length)) notes.push('MLINE wall openings kept as fixed geometry');
  if (all.some((e) => e.type === 'insert') || Object.keys(doc.blocks).length > 0) {
    notes.push('blocks/inserts exploded to primitives');
  }
  if (all.some((e) => e.type === 'spline' || e.type === 'ellipse')) {
    notes.push('splines/ellipses tessellated to polylines');
  }
  if (all.some((e) => e.type === 'mtext')) {
    notes.push('MTEXT split into single-line TEXT');
  }
  if (all.some((e) => e.type === 'hatch' && e.pattern !== 'SOLID')) {
    notes.push('pattern hatches exported as lines');
  }
  if (all.some((e) => e.type === 'xline' || e.type === 'ray')) {
    notes.push('XLINE/RAY converted to finite lines');
  }
  if (all.some((e) => e.type === 'image')) {
    notes.push('raster IMAGEs left out (the DWG has no images; DXF keeps them)');
  }
  if (all.some((e) => e.type === 'tolerance')) {
    notes.push('GD&T TOLERANCE frames flattened to TEXT');
  }
  if (doc.layers.some((l) => /[^\x20-\x7e]/.test(l.name) || !l.printable)) {
    notes.push('non-ASCII layer names sanitized & no-plot flags omitted');
  }
  if ((doc.dimStyles?.length ?? 0) > 1) {
    notes.push('extra dimstyles flattened to active style');
  }
  if ((doc.layouts ?? []).some((l) => (l.viewports?.length ?? 0) > 0)) {
    notes.push('Paper Space MVIEW viewports omitted as native DWG VIEWPORT records (AC1004 predates Paper Space viewports; preserved for Free2dCad reopen only)');
  }
  if (doc.customProperties && Object.keys(doc.customProperties).length > 0) {
    notes.push('document custom properties omitted in legacy binary .dwg (use .dxf or .f2d to preserve custom property fields)');
  }
  const isExactAciColor = (color: string | undefined): boolean => {
    if (!color || color === 'BYLAYER' || color === 'BYBLOCK') return true;
    const norm = color.trim().toLowerCase();
    // Neutral adaptive white/black defaults map losslessly to ACI 7
    if (norm === '#e6edf3' || norm === '#ffffff' || norm === '#000000') return true;
    const aci = hexToClosestAci(norm);
    return aciToHex(aci).toLowerCase() === norm;
  };
  const allWithBlocks = [
    ...all,
    ...Object.values(doc.blocks ?? {}).flatMap((b) => b.entities ?? []),
  ];
  const hasNonAciTrueColor =
    allWithBlocks.some((e) => !isExactAciColor(e.color)) ||
    doc.layers.some((l) => !isExactAciColor(l.color));
  const hasNonDefaultLineweight =
    allWithBlocks.some((e) => typeof e.lineweight === 'number' && e.lineweight >= 0 && Math.abs(e.lineweight - 0.25) > 1e-6) ||
    doc.layers.some((l) => typeof l.lineweight === 'number' && Math.abs(l.lineweight - 0.25) > 1e-6);
  if (hasNonAciTrueColor || hasNonDefaultLineweight) {
    notes.push('TrueColor snapped to ACI & lineweights reset to default');
  }
  return notes;
}
