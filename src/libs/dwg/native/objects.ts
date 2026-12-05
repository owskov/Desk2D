/**
 * Desk2D native DWG reader — object and entity decoding (R13–R2018).
 *
 * Every record of the objects section is decoded into a flat `DwgObject`: the common
 * entity/object preamble (handle, extended data, ownership, layer, colour …) plus the
 * type-specific fields that the 2D importer needs. Field order and names follow the Open Design
 * Specification for .dwg files and GNU LibreDWG (`src/dwg.spec`, `src/dwg2.spec`,
 * `src/common_entity_data.spec`, `src/decode.c`; GPL-3.0-or-later, Copyright (C) Free Software
 * Foundation, Inc.), of which this module is a derived work.
 */
import {
  BitReader,
  decodeCodepageBytes,
  DwgCodepageError,
  DwgOverflowError,
  R14,
  R2000,
  R2004,
  R2007,
  R2010,
  R2013,
  R2018,
  type DwgColor,
} from './bits';
import type { DwgClass } from './header';
import { parseObjectMap, SECTION_HANDLES, SECTION_OBJECTS, type DwgRawSections } from './sections';

export interface Pt2 {
  x: number;
  y: number;
}

export interface Pt3 {
  x: number;
  y: number;
  z: number;
}

/** One extended-data item; `code` is the DXF group code (1000–1071). */
export interface DwgEedItem {
  code: number;
  value: unknown;
}

export interface DwgEed {
  /** Handle of the registered application (APPID) owning this data. */
  appHandle: number;
  items: DwgEedItem[];
}

export interface DwgObject {
  handle: number;
  /** Raw object type number (fixed type below 500, class number otherwise). */
  type: number;
  /** Canonical type name: LibreDWG's fixed-type name, or the class DXF name in upper case. */
  name: string;
  isEntity: boolean;
  /** Position of this object in the object map (file order). */
  index: number;
  /** Owner handle (0 when implied by `entmode`). */
  owner: number;
  reactors: number[];
  xdic: number;
  eed: DwgEed[];
  /** Entities only: 0 = owner handle present, 1 = paper space, 2 = model space, 3 = owned. */
  entmode: number;
  layer: number;
  ltype: number;
  /** 0 = BYLAYER, 1 = BYBLOCK, 2 = CONTINUOUS, 3 = `ltype` handle. */
  ltypeFlags: number;
  color: DwgColor | null;
  ltypeScale: number;
  invisible: number;
  /** Raw lineweight byte (29 = BYLAYER); 0 before R2000. */
  linewt: number;
  prev: number;
  next: number;
  /** 1 when the entity has no prev/next links (the neighbours in file order are implied). */
  nolinks: number;
  /** Type-specific fields, named after LibreDWG's struct members. */
  f: Record<string, any>;
  /** False when the type-specific part could not be decoded completely. */
  ok: boolean;
}

const FIXED_TYPES: Record<number, [name: string, isEntity: boolean]> = {
  0x01: ['TEXT', true],
  0x02: ['ATTRIB', true],
  0x03: ['ATTDEF', true],
  0x04: ['BLOCK', true],
  0x05: ['ENDBLK', true],
  0x06: ['SEQEND', true],
  0x07: ['INSERT', true],
  0x08: ['MINSERT', true],
  0x0a: ['VERTEX_2D', true],
  0x0b: ['VERTEX_3D', true],
  0x0c: ['VERTEX_MESH', true],
  0x0d: ['VERTEX_PFACE', true],
  0x0e: ['VERTEX_PFACE_FACE', true],
  0x0f: ['POLYLINE_2D', true],
  0x10: ['POLYLINE_3D', true],
  0x11: ['ARC', true],
  0x12: ['CIRCLE', true],
  0x13: ['LINE', true],
  0x14: ['DIMENSION_ORDINATE', true],
  0x15: ['DIMENSION_LINEAR', true],
  0x16: ['DIMENSION_ALIGNED', true],
  0x17: ['DIMENSION_ANG3PT', true],
  0x18: ['DIMENSION_ANG2LN', true],
  0x19: ['DIMENSION_RADIUS', true],
  0x1a: ['DIMENSION_DIAMETER', true],
  0x1b: ['POINT', true],
  0x1c: ['3DFACE', true],
  0x1d: ['POLYLINE_PFACE', true],
  0x1e: ['POLYLINE_MESH', true],
  0x1f: ['SOLID', true],
  0x20: ['TRACE', true],
  0x21: ['SHAPE', true],
  0x22: ['VIEWPORT', true],
  0x23: ['ELLIPSE', true],
  0x24: ['SPLINE', true],
  0x25: ['REGION', true],
  0x26: ['3DSOLID', true],
  0x27: ['BODY', true],
  0x28: ['RAY', true],
  0x29: ['XLINE', true],
  0x2a: ['DICTIONARY', false],
  0x2b: ['OLEFRAME', true],
  0x2c: ['MTEXT', true],
  0x2d: ['LEADER', true],
  0x2e: ['TOLERANCE', true],
  0x2f: ['MLINE', true],
  0x30: ['BLOCK_CONTROL', false],
  0x31: ['BLOCK_HEADER', false],
  0x32: ['LAYER_CONTROL', false],
  0x33: ['LAYER', false],
  0x34: ['STYLE_CONTROL', false],
  0x35: ['STYLE', false],
  0x38: ['LTYPE_CONTROL', false],
  0x39: ['LTYPE', false],
  0x3c: ['VIEW_CONTROL', false],
  0x3d: ['VIEW', false],
  0x3e: ['UCS_CONTROL', false],
  0x3f: ['UCS', false],
  0x40: ['VPORT_CONTROL', false],
  0x41: ['VPORT', false],
  0x42: ['APPID_CONTROL', false],
  0x43: ['APPID', false],
  0x44: ['DIMSTYLE_CONTROL', false],
  0x45: ['DIMSTYLE', false],
  0x46: ['VX_CONTROL', false],
  0x47: ['VX_TABLE_RECORD', false],
  0x48: ['GROUP', false],
  0x49: ['MLINESTYLE', false],
  0x4a: ['OLE2FRAME', true],
  0x4b: ['DUMMY', false],
  0x4c: ['LONG_TRANSACTION', false],
  0x4d: ['LWPOLYLINE', true],
  0x4e: ['HATCH', true],
  0x4f: ['XRECORD', false],
  0x50: ['PLACEHOLDER', false],
  0x51: ['VBA_PROJECT', false],
  0x52: ['LAYOUT', false],
  0x1f2: ['ACAD_PROXY_ENTITY', true],
  0x1f3: ['ACAD_PROXY_OBJECT', false],
};

const CLASS_ENTITY = 0x1f2;
/** Hard cap for any single repeat count; real counts are bounded by the object's bit window. */
const MAX_REPEAT = 1_000_000;

/** Decoding context of one object: data, handle and string streams. */
class Ctx {
  dat: BitReader;
  hdl: BitReader;
  /** String stream (R2007+), or null when the object has none. */
  str: BitReader | null = null;
  ver: number;
  handle = 0;

  constructor(dat: BitReader) {
    this.dat = dat;
    this.hdl = dat;
    this.ver = dat.ver;
  }

  /** Text: from the string stream for R2007+, inline before. */
  T(): string {
    if (this.ver >= R2007) return this.str ? this.str.TU() : '';
    return this.dat.TV();
  }

  /** Handle reference from the handle stream, resolved to an absolute handle. */
  H(): number {
    const h = this.hdl.H();
    switch (h.code) {
      case 6:
        return this.handle + 1;
      case 8:
        return this.handle - 1;
      case 10:
        return this.handle + h.value;
      case 12:
        return this.handle - h.value;
      default:
        return h.value;
    }
  }

  CMC(): DwgColor {
    // From R2007 the colour names live in the string stream (absent names read as empty).
    if (this.ver >= R2007) return this.dat.CMC(this.str ?? { T: () => '' });
    return this.dat.CMC();
  }

  /** Guard a repeat count against the bits left in the data stream. */
  count(n: number, minBitsEach = 1): number {
    if (n < 0 || n > MAX_REPEAT || n * minBitsEach > this.dat.remaining) throw new DwgOverflowError('Invalid repeat count');
    return n;
  }

  vec<T>(n: number, read: () => T, minBitsEach = 2): T[] {
    this.count(n, minBitsEach);
    const out: T[] = [];
    for (let i = 0; i < n; i++) out.push(read());
    return out;
  }

  handles(n: number): number[] {
    if (n < 0 || n > MAX_REPEAT || n * 8 > this.hdl.remaining) throw new DwgOverflowError('Invalid handle count');
    const out: number[] = [];
    for (let i = 0; i < n; i++) out.push(this.H());
    return out;
  }
}

function decodeEedItems(bytes: Uint8Array, ver: number, codepage: number): DwgEedItem[] {
  const items: DwgEedItem[] = [];
  const dat = new BitReader(bytes, ver, 0, bytes.length * 8, codepage);
  try {
    while (dat.remaining >= 8) {
      const code = dat.RC();
      switch (code) {
        case 0: {
          let value: string;
          if (ver >= R2007) {
            const len = dat.RS();
            let s = '';
            for (let i = 0; i < len; i++) s += String.fromCharCode(dat.RS());
            value = s;
          } else {
            const len = dat.RC();
            dat.RS(); // codepage (big-endian), the drawing codepage is used instead
            const raw = dat.bytes(len);
            let n = raw.indexOf(0);
            if (n < 0) n = raw.length;
            value = decodeCodepageBytes(raw.subarray(0, n), codepage);
          }
          const nul = value.indexOf('\0');
          items.push({ code: 1000, value: nul >= 0 ? value.slice(0, nul) : value });
          break;
        }
        case 2:
          items.push({ code: 1002, value: dat.RC() ? '}' : '{' });
          break;
        case 3:
        case 5: {
          // 8-byte handle, stored as a big-endian 64-bit value.
          const raw = dat.bytes(8);
          let hex = '';
          for (let i = 0; i < 8; i++) hex += raw[i].toString(16).padStart(2, '0');
          items.push({ code: 1000 + code, value: hex.replace(/^0+(?=.)/, '').toUpperCase() });
          break;
        }
        case 4: {
          const len = dat.RC();
          items.push({ code: 1004, value: dat.bytes(len) });
          break;
        }
        case 10:
        case 11:
        case 12:
        case 13:
        case 14:
        case 15:
          items.push({ code: 1000 + code, value: dat.pt3RD() });
          break;
        case 40:
        case 41:
        case 42:
          items.push({ code: 1000 + code, value: dat.RD() });
          break;
        case 70:
          items.push({ code: 1070, value: dat.RSd() });
          break;
        case 71:
          items.push({ code: 1071, value: dat.RL() });
          break;
        default:
          return items; // unknown item: the remaining bytes cannot be framed
      }
    }
  } catch (err) {
    // Truncated extended data: keep the items decoded so far. Undecodable text fails the object.
    if (err instanceof DwgCodepageError) throw err;
  }
  return items;
}

function decodeEed(c: Ctx, codepage: number): DwgEed[] {
  const dat = c.dat;
  const eed: DwgEed[] = [];
  for (;;) {
    const size = dat.BS();
    if (size === 0) break;
    const app = dat.H();
    const bytes = dat.bytes(size);
    eed.push({ appHandle: app.value, items: decodeEedItems(bytes, c.ver, codepage) });
    if (eed.length > 4096) throw new DwgOverflowError('Too many extended data groups');
  }
  return eed;
}

/** Locate the R2007+ string stream of an object; `bitsize` is relative to `start`. */
function objectStringStream(dat: BitReader, start: number, bitsize: number): BitReader | null {
  let pos = start + bitsize - 1;
  if (pos < start || pos >= dat.end) return null;
  const probe = dat.fork(pos, dat.end);
  if (!probe.B()) return null;
  pos -= 16;
  if (pos < start) return null;
  let size = dat.fork(pos, dat.end).RS();
  if (size & 0x8000) {
    pos -= 16;
    if (pos < start) return null;
    size = (size & 0x7fff) | (dat.fork(pos, dat.end).RS() << 15);
  }
  const begin = pos - size;
  if (begin < start) return null;
  return dat.fork(begin, pos);
}

function readEnc(c: Ctx): DwgColor {
  const dat = c.dat;
  const raw = dat.BS();
  const flag = (raw >>> 8) & 0xff;
  const color: DwgColor = { index: raw & 0x1ff, rgb: 0, flag, method: 0 };
  // A colour-book reference (0x40) replaces the inline RGB value; its handle is in the handle stream.
  if (flag & 0x80 && !(flag & 0x40)) {
    color.rgb = dat.BL();
    color.method = color.rgb >>> 24;
  }
  if (flag & 0x20) color.alphaRaw = dat.BL();
  if ((flag & 0x41) === 0x41) color.name = c.T();
  if ((flag & 0x42) === 0x42) color.bookName = c.T();
  return color;
}

function insertScale(dat: BitReader, ver: number): Pt3 {
  if (ver < R2000) return dat.pt3BD();
  const flag = dat.BB();
  if (flag === 3) return { x: 1, y: 1, z: 1 };
  if (flag === 1) {
    const y = dat.DD(1);
    return { x: 1, y, z: dat.DD(1) };
  }
  const x = dat.RD();
  if (flag === 2) return { x, y: x, z: x };
  const y = dat.DD(x);
  return { x, y, z: dat.DD(x) };
}

function tableScale(dat: BitReader, ver: number): Pt3 {
  if (ver < R2000) return dat.pt3BD();
  const flag = dat.BB();
  if (flag === 3) return { x: 1, y: 1, z: 1 };
  if (flag === 2) {
    const x = dat.RD();
    return { x, y: x, z: x };
  }
  const y = dat.DD(1);
  return { x: 1, y, z: dat.DD(1) };
}

function decodeText(c: Ctx, f: Record<string, any>, textField: string): void {
  const dat = c.dat;
  if (c.ver < R2000) {
    f.elevation = dat.BD();
    f.ins_pt = dat.pt2RD();
    f.alignment_pt = dat.pt2RD();
    f.extrusion = dat.pt3BD();
    f.thickness = dat.BD();
    f.oblique_angle = dat.BD();
    f.rotation = dat.BD();
    f.height = dat.BD();
    f.width_factor = dat.BD();
    f[textField] = c.T();
    f.generation = dat.BS();
    f.horiz_alignment = dat.BS();
    f.vert_alignment = dat.BS();
    return;
  }
  const df = dat.RC();
  f.dataflags = df;
  f.elevation = df & 1 ? 0 : dat.RD();
  f.ins_pt = dat.pt2RD();
  f.alignment_pt = df & 2 ? { x: 0, y: 0 } : dat.pt2DD(f.ins_pt.x, f.ins_pt.y);
  f.extrusion = dat.BE();
  f.thickness = dat.BT();
  f.oblique_angle = df & 4 ? 0 : dat.RD();
  f.rotation = df & 8 ? 0 : dat.RD();
  f.height = dat.RD();
  f.width_factor = df & 0x10 ? 1 : dat.RD();
  f[textField] = c.T();
  f.generation = df & 0x20 ? 0 : dat.BS();
  f.horiz_alignment = df & 0x40 ? 0 : dat.BS();
  f.vert_alignment = df & 0x80 ? 0 : dat.BS();
}

/** R2018+ multi-line attribute: an MTEXT stored as an embedded object. */
function decodeEmbeddedMText(c: Ctx, f: Record<string, any>): void {
  const dat = c.dat;
  const entmode = dat.BB();
  const numReactors = dat.BL();
  const xdicMissing = dat.B();
  dat.B(); // has_ds_data
  const raw = dat.BS();
  const cflag = (raw >>> 8) & 0xff;
  if (cflag & 0x80) dat.BL();
  if (cflag & 0x20) dat.BL();
  if ((cflag & 0x41) === 0x41) c.T();
  if ((cflag & 0x42) === 0x42) c.T();
  dat.BD(); // ltype_scale
  const ltypeFlags = dat.BB();
  const materialFlags = dat.BB();
  const plotstyleFlags = dat.BB();
  const shadowFlags = dat.RC();
  const vs1 = dat.B();
  const vs2 = dat.B();
  const vs3 = dat.B();
  dat.BS(); // invisible
  dat.RC(); // linewt
  if (entmode === 0) c.H();
  c.handles(numReactors);
  if (!xdicMissing) c.H();
  if (cflag & 0x40) c.H();
  c.H(); // layer
  if (ltypeFlags === 3) c.H();
  if (materialFlags === 3) c.H();
  if (shadowFlags === 3) c.H();
  if (plotstyleFlags === 3) c.H();
  if (vs1) c.H();
  if (vs2) c.H();
  if (vs3) c.H();
  const m: Record<string, any> = {};
  m.ins_pt = dat.pt3BD();
  m.extrusion = dat.pt3BD();
  m.x_axis_dir = dat.pt3BD();
  m.rect_width = dat.BD();
  m.rect_height = dat.BD();
  m.text_height = dat.BD();
  m.attachment = dat.BS();
  m.flow_dir = dat.BS();
  m.extents_height = dat.BD();
  m.extents_width = dat.BD();
  m.text = c.T();
  m.style = c.H();
  m.linespace_style = dat.BS();
  m.linespace_factor = dat.BD();
  dat.B();
  const bg = dat.BL();
  if (bg & 17) {
    dat.BD();
    c.CMC();
    dat.BL();
  }
  if (dat.B()) {
    dat.BS(); // class_version
    dat.B(); // default_flag
    c.H(); // appid
    dat.BL(); // ignore_attachment
    dat.pt3BD();
    dat.pt3BD();
    dat.BD();
    dat.BD();
    dat.BD();
    dat.BD();
    let columnType = dat.BS();
    if (columnType > 2) columnType = 0;
    if (columnType) {
      const n = dat.BL();
      dat.BD();
      dat.BD();
      const autoHeight = dat.B();
      dat.B();
      if (!autoHeight && columnType === 2) c.vec(n, () => dat.BD());
    }
  }
  const annotSize = dat.BS();
  if (annotSize > 0) dat.bytes(annotSize);
  f.mtext = m;
}

function decodeAttribTail(c: Ctx, f: Record<string, any>, isAttdef: boolean): void {
  const dat = c.dat;
  if (c.ver >= R2010) f.is_locked_in_block = dat.RC();
  f.style = c.H();
  if (c.ver >= R2018) {
    f.mtext_type = dat.RC();
    if (f.mtext_type > 1) decodeEmbeddedMText(c, f);
  }
  f.tag = c.T();
  f.field_length = dat.BS();
  f.flags = dat.RC();
  if (c.ver >= R2007) f.lock_position_flag = dat.B();
  if (isAttdef) {
    if (c.ver >= R2010) f.keep_duplicate_records = dat.RC();
    f.prompt = c.T();
  }
}

function decodeInsert(c: Ctx, f: Record<string, any>, minsert: boolean): void {
  const dat = c.dat;
  f.ins_pt = dat.pt3BD();
  f.scale = insertScale(dat, c.ver);
  f.rotation = dat.BD();
  f.extrusion = dat.pt3BD();
  f.has_attribs = dat.B();
  let numOwned = 0;
  if (c.ver >= R2004 && f.has_attribs) numOwned = dat.BL();
  if (minsert) {
    f.num_cols = dat.BS();
    f.num_rows = dat.BS();
    f.col_spacing = dat.BD();
    f.row_spacing = dat.BD();
  }
  f.block_header = c.H();
  if (f.has_attribs) {
    if (c.ver < R2004) {
      f.first_attrib = c.H();
      f.last_attrib = c.H();
    } else {
      f.attribs = c.handles(numOwned);
    }
    f.seqend = c.H();
  }
}

function decodeDimensionCommon(c: Ctx, f: Record<string, any>, name: string): void {
  const dat = c.dat;
  if (c.ver >= R2010) f.class_version = dat.RC();
  f.extrusion = dat.pt3BD();
  f.text_midpt = dat.pt2RD();
  f.elevation = dat.BD();
  const flag1 = dat.RC();
  let flag = flag1 & 0xe0;
  flag = flag1 & 1 ? flag & 0x7f : flag | 0x80;
  flag = flag1 & 2 ? flag | 0x20 : flag & 0xdf;
  if (name === 'DIMENSION_ALIGNED') flag |= 1;
  else if (name === 'DIMENSION_ANG2LN') flag |= 2;
  else if (name === 'DIMENSION_DIAMETER') flag |= 3;
  else if (name === 'DIMENSION_RADIUS') flag |= 4;
  else if (name === 'DIMENSION_ANG3PT') flag |= 5;
  else if (name === 'DIMENSION_ORDINATE') flag |= 6;
  f.flag1 = flag1;
  f.flag = flag;
  f.user_text = c.T();
  f.text_rotation = dat.BD();
  f.horiz_dir = dat.BD();
  f.ins_scale = dat.pt3BD();
  f.ins_rotation = dat.BD();
  if (c.ver >= R2000) {
    f.attachment = dat.BS();
    f.lspace_style = dat.BS();
    f.lspace_factor = dat.BD();
    f.act_measurement = dat.BD();
  }
  if (c.ver >= R2007) {
    dat.B();
    f.flip_arrow1 = dat.B();
    f.flip_arrow2 = dat.B();
  }
  f.clone_ins_pt = dat.pt2RD();
}

function decodeDimension(c: Ctx, f: Record<string, any>, name: string): void {
  const dat = c.dat;
  decodeDimensionCommon(c, f, name);
  switch (name) {
    case 'DIMENSION_ORDINATE': {
      f.def_pt = dat.pt3BD();
      f.feature_location_pt = dat.pt3BD();
      f.leader_endpt = dat.pt3BD();
      const flag2 = dat.RC();
      f.flag2 = flag2;
      f.flag = flag2 & 1 ? f.flag | 0x40 : f.flag & 0xbf;
      break;
    }
    case 'DIMENSION_LINEAR':
      f.xline1_pt = dat.pt3BD();
      f.xline2_pt = dat.pt3BD();
      f.def_pt = dat.pt3BD();
      f.oblique_angle = dat.BD();
      f.dim_rotation = dat.BD();
      break;
    case 'DIMENSION_ALIGNED':
      f.xline1_pt = dat.pt3BD();
      f.xline2_pt = dat.pt3BD();
      f.def_pt = dat.pt3BD();
      f.oblique_angle = dat.BD();
      break;
    case 'DIMENSION_ANG3PT':
      f.def_pt = dat.pt3BD();
      f.xline1_pt = dat.pt3BD();
      f.xline2_pt = dat.pt3BD();
      f.center_pt = dat.pt3BD();
      break;
    case 'DIMENSION_ANG2LN':
      f.xline2end_pt = dat.pt2RD();
      f.xline1start_pt = dat.pt3BD();
      f.xline1end_pt = dat.pt3BD();
      f.xline2start_pt = dat.pt3BD();
      f.def_pt = dat.pt3BD();
      break;
    case 'DIMENSION_RADIUS':
      f.def_pt = dat.pt3BD();
      f.first_arc_pt = dat.pt3BD();
      f.leader_len = dat.BD();
      break;
    case 'DIMENSION_DIAMETER':
      f.first_arc_pt = dat.pt3BD();
      f.def_pt = dat.pt3BD();
      f.leader_len = dat.BD();
      break;
    case 'ARC_DIMENSION':
      f.def_pt = dat.pt3BD();
      f.xline1_pt = dat.pt3BD();
      f.xline2_pt = dat.pt3BD();
      f.center_pt = dat.pt3BD();
      break;
    default:
      break;
  }
  // Handles live in their own stream, so they are readable even where trailing fields are skipped.
  f.dimstyle = c.H();
  f.block = c.H();
}

function decodeViewport(c: Ctx, f: Record<string, any>): void {
  const dat = c.dat;
  f.center = dat.pt3BD();
  f.width = dat.BD();
  f.height = dat.BD();
  if (c.ver < R2000) {
    f.vport_entity_header = c.H();
    return;
  }
  f.view_target = dat.pt3BD();
  f.VIEWDIR = dat.pt3BD();
  f.VIEWTWIST = dat.BD();
  f.VIEWSIZE = dat.BD();
  f.LENSLENGTH = dat.BD();
  f.FRONTZ = dat.BD();
  f.BACKZ = dat.BD();
  f.SNAPANG = dat.BD();
  f.VIEWCTR = dat.pt2RD();
  f.SNAPBASE = dat.pt2RD();
  f.SNAPUNIT = dat.pt2RD();
  f.GRIDUNIT = dat.pt2RD();
  f.circle_zoom = dat.BS();
  if (c.ver >= R2007) f.grid_major = dat.BS();
  const numFrozen = dat.BL();
  f.status_flag = dat.BL();
  f.style_sheet = c.T();
  f.render_mode = dat.RC();
  f.ucs_at_origin = dat.B();
  f.UCSVP = dat.B();
  f.ucsorg = dat.pt3BD();
  f.ucsxdir = dat.pt3BD();
  f.ucsydir = dat.pt3BD();
  f.ucs_elevation = dat.BD();
  f.UCSORTHOVIEW = dat.BS();
  if (c.ver >= R2004) f.shadeplot_mode = dat.BS();
  if (c.ver >= R2007) {
    dat.B();
    dat.RC();
    dat.BD();
    dat.BD();
    c.CMC();
  }
  f.frozen_layers = c.handles(numFrozen);
  f.clip_boundary = c.H();
  if (c.ver < R2004) f.vport_entity_header = c.H();
}

function decodeSpline(c: Ctx, f: Record<string, any>): void {
  const dat = c.dat;
  let scenario = dat.BL();
  let splineflags = 0;
  if (c.ver >= R2013) {
    splineflags = dat.BL();
    const knotparam = dat.BL();
    if (splineflags & 1) scenario = 2;
    if (knotparam === 15) scenario = 1;
    f.knotparam = knotparam;
  } else if (scenario === 1) {
    splineflags = 8;
  } else if (scenario === 2) {
    splineflags = 9;
  }
  f.scenario = scenario;
  f.splineflags = splineflags;
  f.degree = dat.BL();
  f.knots = [];
  f.ctrl_pts = [];
  f.fit_pts = [];
  if (scenario & 1) {
    f.rational = dat.B();
    f.closed_b = dat.B();
    f.periodic = dat.B();
    f.knot_tol = dat.BD();
    f.ctrl_tol = dat.BD();
    const numKnots = dat.BL();
    const numCtrl = dat.BL();
    f.weighted = dat.B();
    f.flag = 8 + f.closed_b + (f.periodic << 1) + (f.rational << 2) + (f.weighted << 4);
    f.knots = c.vec(numKnots, () => dat.BD());
    f.ctrl_pts = c.vec(
      numCtrl,
      () => {
        const p = dat.pt3BD();
        return { x: p.x, y: p.y, z: p.z, w: f.weighted ? dat.BD() : 0 };
      },
      6,
    );
  } else {
    f.flag = 8 + 32 + ((splineflags & ~5) << 7);
    f.knot_tol = 0.0000001;
    f.ctrl_tol = 0.0000001;
    f.fit_tol = dat.BD();
    f.beg_tan_vec = dat.pt3BD();
    f.end_tan_vec = dat.pt3BD();
    const numFit = dat.BL();
    f.fit_pts = c.vec(numFit, () => dat.pt3BD(), 6);
  }
}

function decodeMText(c: Ctx, f: Record<string, any>): void {
  const dat = c.dat;
  f.ins_pt = dat.pt3BD();
  f.extrusion = dat.pt3BD();
  f.x_axis_dir = dat.pt3BD();
  f.rect_width = dat.BD();
  if (c.ver >= R2007) f.rect_height = dat.BD();
  f.text_height = dat.BD();
  f.attachment = dat.BS();
  f.flow_dir = dat.BS();
  f.extents_height = dat.BD();
  f.extents_width = dat.BD();
  f.text = c.T();
  f.style = c.H();
  if (c.ver >= R2000) {
    f.linespace_style = dat.BS();
    f.linespace_factor = dat.BD();
    dat.B();
  }
  if (c.ver >= R2004) {
    f.bg_fill_flag = dat.BL();
    if (f.bg_fill_flag & (c.ver >= R2018 ? 17 : 1)) {
      f.bg_fill_scale = dat.BD();
      f.bg_fill_color = c.CMC();
      f.bg_fill_trans = dat.BL();
    }
  }
}

function decodeLeader(c: Ctx, f: Record<string, any>): void {
  const dat = c.dat;
  dat.B();
  f.annot_type = dat.BS();
  f.path_type = dat.BS();
  const n = dat.BL();
  f.points = c.vec(n, () => dat.pt3BD(), 6);
  f.origin = dat.pt3BD();
  f.extrusion = dat.pt3BD();
  f.x_direction = dat.pt3BD();
  f.inspt_offset = dat.pt3BD();
  if (c.ver >= R14) f.endptproj = dat.pt3BD();
  if (c.ver < R2000) f.dimgap = dat.BD();
  if (c.ver <= R2007) {
    f.box_height = dat.BD();
    f.box_width = dat.BD();
  }
  f.hookline_dir = dat.B();
  f.arrowhead_on = dat.B();
  f.arrowhead_type = dat.BS();
  if (c.ver < R2000) {
    f.dimasz = dat.BD();
    dat.B();
    dat.B();
    dat.BS();
    f.byblock_color = dat.BS();
    dat.B();
    dat.B();
  } else {
    dat.B();
    dat.B();
  }
  f.associated_annotation = c.H();
  f.dimstyle = c.H();
}

function decodeMLine(c: Ctx, f: Record<string, any>): void {
  const dat = c.dat;
  f.scale = dat.BD();
  f.justification = dat.RC();
  f.base_point = dat.pt3BD();
  f.extrusion = dat.pt3BD();
  f.flags = dat.BS();
  const numLines = dat.RC();
  const numVerts = dat.BS();
  f.num_lines = numLines;
  f.verts = c.vec(
    numVerts,
    () => {
      const v: Record<string, any> = {
        vertex: dat.pt3BD(),
        vertex_direction: dat.pt3BD(),
        miter_direction: dat.pt3BD(),
        lines: [] as unknown[],
      };
      for (let i = 0; i < numLines; i++) {
        const segparms = c.vec(dat.BS(), () => dat.BD());
        const areafillparms = c.vec(dat.BS(), () => dat.BD());
        v.lines.push({ segparms, areafillparms });
      }
      return v;
    },
    18,
  );
  f.mlinestyle = c.H();
}

function decodeHatch(c: Ctx, f: Record<string, any>): void {
  const dat = c.dat;
  if (c.ver >= R2004) {
    f.is_gradient_fill = dat.BL();
    dat.BL(); // reserved
    f.gradient_angle = dat.BD();
    f.gradient_shift = dat.BD();
    f.single_color_gradient = dat.BL();
    f.gradient_tint = dat.BD();
    const numColors = dat.BL();
    f.colors = c.vec(numColors, () => ({ shift_value: dat.BD(), color: c.CMC() }), 4);
    f.gradient_name = c.T();
  }
  f.elevation = dat.BD();
  f.extrusion = dat.pt3BD();
  f.name = c.T();
  f.is_solid_fill = dat.B();
  f.is_associative = dat.B();
  const numPaths = dat.BL();
  let hasDerived = false;
  f.paths = c.vec(
    numPaths,
    () => {
      const path: Record<string, any> = { flag: dat.BL() };
      if (!(path.flag & 2)) {
        const numSegs = dat.BL();
        path.num_segs_or_paths = numSegs;
        path.segs = c.vec(
          numSegs,
          () => {
            const seg: Record<string, any> = { curve_type: dat.RC() };
            switch (seg.curve_type) {
              case 1:
                seg.first_endpoint = dat.pt2RD();
                seg.second_endpoint = dat.pt2RD();
                break;
              case 2:
                seg.center = dat.pt2RD();
                seg.radius = dat.BD();
                seg.start_angle = dat.BD();
                seg.end_angle = dat.BD();
                seg.is_ccw = dat.B();
                break;
              case 3:
                seg.center = dat.pt2RD();
                seg.endpoint = dat.pt2RD();
                seg.minor_major_ratio = dat.BD();
                seg.start_angle = dat.BD();
                seg.end_angle = dat.BD();
                seg.is_ccw = dat.B();
                break;
              case 4: {
                seg.degree = dat.BL();
                seg.is_rational = dat.B();
                seg.is_periodic = dat.B();
                const numKnots = dat.BL();
                const numCtrl = dat.BL();
                seg.knots = c.vec(numKnots, () => dat.BD());
                seg.control_points = c.vec(
                  numCtrl,
                  () => {
                    const point = dat.pt2RD();
                    return { point, weight: seg.is_rational ? dat.BD() : 0 };
                  },
                  128,
                );
                seg.fitpts = [];
                if (c.ver >= R2010) {
                  const numFit = dat.BL();
                  if (numFit) {
                    seg.fitpts = c.vec(numFit, () => dat.pt2RD(), 128);
                    seg.start_tangent = dat.pt2RD();
                    seg.end_tangent = dat.pt2RD();
                  }
                }
                break;
              }
              default:
                throw new DwgOverflowError('Invalid HATCH boundary edge type');
            }
            return seg;
          },
          8,
        );
      } else {
        path.bulges_present = dat.B();
        path.closed = dat.B();
        const numPts = dat.BL();
        path.num_segs_or_paths = numPts;
        path.polyline_paths = c.vec(
          numPts,
          () => {
            const point = dat.pt2RD();
            return { point, bulge: path.bulges_present ? dat.BD() : 0 };
          },
          128,
        );
      }
      const numBoundaryHandles = dat.BL();
      if (path.flag & 4) hasDerived = true;
      path.boundary_handles = c.handles(numBoundaryHandles);
      return path;
    },
    4,
  );
  f.style = dat.BS();
  f.pattern_type = dat.BS();
  f.deflines = [];
  if (!f.is_solid_fill) {
    f.angle = dat.BD();
    f.scale_spacing = dat.BD();
    f.double_flag = dat.B();
    const numDef = dat.BS();
    f.deflines = c.vec(
      numDef,
      () => {
        const angle = dat.BD();
        const pt0 = dat.pt2BD();
        const offset = dat.pt2BD();
        const dashes = c.vec(dat.BS(), () => dat.BD());
        return { angle, pt0, offset, dashes };
      },
      12,
    );
  }
  if (hasDerived) f.pixel_size = dat.BD();
  const numSeeds = dat.BL();
  f.seeds = c.vec(Math.min(numSeeds, Math.floor(dat.remaining / 128)), () => dat.pt2RD(), 128);
}

function decodeImage(c: Ctx, f: Record<string, any>): void {
  const dat = c.dat;
  f.class_version = dat.BL();
  f.pt0 = dat.pt3BD();
  f.uvec = dat.pt3BD();
  f.vvec = dat.pt3BD();
  f.image_size = dat.pt2RD();
  f.imagedef = c.H();
  f.display_props = dat.BS();
  f.clipping = dat.B();
  f.brightness = dat.RC();
  f.contrast = dat.RC();
  f.fade = dat.RC();
  f.imagedefreactor = c.H();
  if (c.ver >= R2010) f.clip_mode = dat.B();
  f.clip_boundary_type = dat.BS();
  const n = f.clip_boundary_type === 1 ? 2 : dat.BL();
  f.clip_verts = c.vec(n, () => dat.pt2RD(), 128);
}

function decodeLwPolyline(c: Ctx, f: Record<string, any>): void {
  const dat = c.dat;
  const flag = dat.BS();
  f.flag = flag;
  f.const_width = flag & 4 ? dat.BD() : 0;
  f.elevation = flag & 8 ? dat.BD() : 0;
  f.thickness = flag & 2 ? dat.BD() : 0;
  f.extrusion = flag & 1 ? dat.pt3BD() : { x: 0, y: 0, z: 0 };
  const numPoints = dat.BL();
  const numBulges = flag & 16 ? dat.BL() : 0;
  const numVertexIds = c.ver >= R2010 && flag & 1024 ? dat.BL() : 0;
  const numWidths = flag & 32 ? dat.BL() : 0;
  c.count(numPoints, 4);
  const points: Pt2[] = [];
  if (c.ver < R2000) {
    for (let i = 0; i < numPoints; i++) points.push(dat.pt2RD());
  } else {
    for (let i = 0; i < numPoints; i++) {
      points.push(i === 0 ? dat.pt2RD() : dat.pt2DD(points[i - 1].x, points[i - 1].y));
    }
  }
  f.points = points;
  f.bulges = c.vec(numBulges, () => dat.BD());
  f.vertexids = c.vec(numVertexIds, () => dat.BL());
  f.widths = c.vec(numWidths, () => ({ start: dat.BD(), end: dat.BD() }), 4);
}

function decodeMultileader(c: Ctx, f: Record<string, any>): void {
  const dat = c.dat;
  if (c.ver >= R2010) f.class_version = dat.BS();
  const ctx: Record<string, any> = {};
  const numLeaders = dat.BL();
  ctx.leaders = c.vec(
    numLeaders,
    () => {
      const node: Record<string, any> = {};
      node.has_lastleaderlinepoint = dat.B();
      node.has_dogleg = dat.B();
      if (node.has_lastleaderlinepoint) node.lastleaderlinepoint = dat.pt3BD();
      if (node.has_dogleg) node.dogleg_vector = dat.pt3BD();
      const numBreaks = dat.BL();
      c.vec(numBreaks, () => [dat.pt3BD(), dat.pt3BD()], 12);
      node.branch_index = dat.BL();
      node.dogleg_length = dat.BD();
      const numLines = dat.BL();
      node.lines = c.vec(
        numLines,
        () => {
          const line: Record<string, any> = {};
          const numPoints = dat.BL();
          line.points = c.vec(numPoints, () => dat.pt3BD(), 6);
          const lineBreaks = dat.BL();
          c.vec(lineBreaks, () => [dat.pt3BD(), dat.pt3BD()], 12);
          line.line_index = dat.BL();
          if (c.ver >= R2010) {
            line.type = dat.BS();
            line.color = c.CMC();
            line.ltype = c.H();
            line.linewt = dat.BLd();
            line.arrow_size = dat.BD();
            line.arrow_handle = c.H();
            line.flags = dat.BL();
          }
          return line;
        },
        6,
      );
      if (c.ver >= R2010) node.attach_dir = dat.BS();
      return node;
    },
    8,
  );
  ctx.scale_factor = dat.BD();
  ctx.content_base = dat.pt3BD();
  ctx.text_height = dat.BD();
  ctx.arrow_size = dat.BD();
  ctx.landing_gap = dat.BD();
  ctx.text_left = dat.BS();
  ctx.text_right = dat.BS();
  ctx.text_angletype = dat.BS();
  ctx.text_alignment = dat.BS();
  ctx.has_content_txt = dat.B();
  if (ctx.has_content_txt) {
    const txt: Record<string, any> = {};
    txt.default_text = c.T();
    txt.normal = dat.pt3BD();
    txt.style = c.H();
    txt.location = dat.pt3BD();
    txt.direction = dat.pt3BD();
    txt.rotation = dat.BD();
    txt.width = dat.BD();
    txt.height = dat.BD();
    txt.line_spacing_factor = dat.BD();
    txt.line_spacing_style = dat.BS();
    txt.color = c.CMC();
    txt.alignment = dat.BS();
    txt.flow = dat.BS();
    txt.bg_color = c.CMC();
    txt.bg_scale = dat.BD();
    txt.bg_transparency = dat.BL();
    txt.is_bg_fill = dat.B();
    txt.is_bg_mask_fill = dat.B();
    txt.col_type = dat.BS();
    txt.is_height_auto = dat.B();
    txt.col_width = dat.BD();
    txt.col_gutter = dat.BD();
    txt.is_col_flow_reversed = dat.B();
    const numSizes = dat.BL();
    txt.col_sizes = c.vec(numSizes, () => dat.BD());
    txt.word_break = dat.B();
    dat.B();
    ctx.txt = txt;
  } else {
    ctx.has_content_blk = dat.B();
    if (ctx.has_content_blk) {
      const blk: Record<string, any> = {};
      blk.block_table = c.H();
      blk.normal = dat.pt3BD();
      blk.location = dat.pt3BD();
      blk.scale = dat.pt3BD();
      blk.rotation = dat.BD();
      blk.color = c.CMC();
      blk.transform = c.vec(16, () => dat.BD());
      ctx.blk = blk;
    }
  }
  ctx.base = dat.pt3BD();
  ctx.base_dir = dat.pt3BD();
  ctx.base_vert = dat.pt3BD();
  ctx.is_normal_reversed = dat.B();
  if (c.ver >= R2010) {
    ctx.text_top = dat.BS();
    ctx.text_bottom = dat.BS();
  }
  f.ctx = ctx;
  f.mleaderstyle = c.H();
  f.flags = dat.BL();
  f.type = dat.BS();
  f.line_color = c.CMC();
  f.line_ltype = c.H();
  f.line_linewt = dat.BLd();
  f.has_landing = dat.B();
  f.has_dogleg = dat.B();
  f.landing_dist = dat.BD();
  f.arrow_handle = c.H();
  f.arrow_size = dat.BD();
  f.style_content = dat.BS();
  f.text_style = c.H();
  f.text_left = dat.BS();
  f.text_right = dat.BS();
  f.text_angletype = dat.BS();
  f.text_alignment = dat.BS();
  f.text_color = c.CMC();
  f.has_text_frame = dat.B();
  f.block_style = c.H();
  f.block_color = c.CMC();
  f.block_scale = dat.pt3BD();
  f.block_rotation = dat.BD();
  f.style_attachment = dat.BS();
  f.is_annotative = dat.B();
}

function decodeTable(c: Ctx, f: Record<string, any>): void {
  const dat = c.dat;
  f.ins_pt = dat.pt3BD();
  f.scale = tableScale(dat, c.ver);
  f.rotation = dat.BD();
  f.extrusion = dat.pt3BD();
  f.has_attribs = dat.B();
  let numOwned = 0;
  if (c.ver >= R2004 && f.has_attribs) numOwned = dat.BL();
  f.block_header = c.H();
  if (f.has_attribs) {
    if (c.ver < R2004) {
      c.H();
      c.H();
    } else {
      c.handles(numOwned);
    }
    c.H(); // seqend
  }
  f.num_rows = 0;
  f.num_cols = 0;
  f.row_heights = [];
  f.col_widths = [];
  if (c.ver >= R2010) return; // TABLECONTENT layout: geometry comes from the anonymous *T block
  f.tablestyle = c.H();
  f.flag_for_table_value = dat.BS();
  f.horiz_direction = dat.pt3BD();
  f.num_cols = dat.BL();
  f.num_rows = dat.BL();
  f.col_widths = c.vec(f.num_cols, () => dat.BD());
  f.row_heights = c.vec(f.num_rows, () => dat.BD());
}

function decodeTableFlags(c: Ctx, f: Record<string, any>): void {
  const dat = c.dat;
  f.name = c.T();
  let isXrefRef = 1;
  let isXrefDep = 0;
  if (c.ver <= R2004) {
    isXrefRef = dat.B();
    f.is_xref_resolved = dat.BS();
    isXrefDep = dat.B();
  } else {
    f.is_xref_resolved = dat.BS();
    if (f.is_xref_resolved === 256) isXrefDep = 1;
  }
  f.xref = c.H();
  f.flag = (isXrefDep << 4) | (isXrefRef << 6);
}

function decodeBlockHeader(c: Ctx, f: Record<string, any>): void {
  const dat = c.dat;
  decodeTableFlags(c, f);
  f.anonymous = dat.B();
  f.hasattrs = dat.B();
  f.blkisxref = dat.B();
  f.xrefoverlaid = dat.B();
  if (c.ver >= R2000) f.xref_loaded = dat.B();
  f.flag |= f.anonymous | (f.hasattrs << 1) | (f.blkisxref << 2) | (f.xrefoverlaid << 3);
  const hasEntities = !f.blkisxref && !f.xrefoverlaid;
  let numOwned = 0;
  if (c.ver >= R2004 && hasEntities) numOwned = dat.BL();
  f.base_pt = dat.pt3BD();
  f.xref_pname = c.T();
  let numInserts = 0;
  if (c.ver >= R2000) {
    while (dat.RC()) numInserts++;
    f.description = c.T();
    const previewSize = dat.BL();
    dat.bytes(previewSize);
  }
  if (c.ver >= R2007) {
    f.insert_units = dat.BS();
    f.explodable = dat.B();
    f.block_scaling = dat.RC();
  }
  f.block_entity = c.H();
  if (c.ver < R2004) {
    if (hasEntities) {
      f.first_entity = c.H();
      f.last_entity = c.H();
    }
  } else {
    f.entities = c.handles(numOwned);
  }
  f.endblk_entity = c.H();
  if (c.ver >= R2000) {
    c.handles(numInserts);
    f.layout = c.H();
  }
}

function decodeLayer(c: Ctx, f: Record<string, any>): void {
  const dat = c.dat;
  decodeTableFlags(c, f);
  if (c.ver < R2000) {
    f.frozen = dat.B();
    f.off = dat.B();
    f.frozen_in_new = dat.B();
    f.locked = dat.B();
    f.plotflag = 1;
    f.linewt = 0;
  } else {
    const flag0 = dat.BS();
    f.frozen = flag0 & 1 ? 1 : 0;
    f.off = flag0 & 2 ? 1 : 0;
    f.frozen_in_new = flag0 & 4 ? 1 : 0;
    f.locked = flag0 & 8 ? 1 : 0;
    f.plotflag = flag0 & 16 ? 1 : 0;
    f.linewt = (flag0 & 0x03e0) >> 5;
  }
  f.color = c.CMC();
  if (c.ver >= R2000) f.plotstyle = c.H();
  if (c.ver >= R2007) f.material = c.H();
  f.ltype = c.H();
}

function decodeStyle(c: Ctx, f: Record<string, any>): void {
  const dat = c.dat;
  decodeTableFlags(c, f);
  f.is_shape = dat.B();
  f.is_vertical = dat.B();
  f.flag |= (f.is_vertical ? 4 : 0) | (f.is_shape ? 1 : 0);
  f.text_size = dat.BD();
  f.width_factor = dat.BD();
  f.oblique_angle = dat.BD();
  f.generation = dat.RC();
  f.last_height = dat.BD();
  f.font_file = c.T();
  f.bigfont_file = c.T();
}

function decodeDimStyle(c: Ctx, f: Record<string, any>): void {
  const dat = c.dat;
  decodeTableFlags(c, f);
  const bd = (...names: string[]): void => {
    for (const n of names) f[n] = dat.BD();
  };
  const b = (...names: string[]): void => {
    for (const n of names) f[n] = dat.B();
  };
  const bs = (...names: string[]): void => {
    for (const n of names) f[n] = dat.BS();
  };
  const rc = (...names: string[]): void => {
    for (const n of names) f[n] = dat.RC();
  };
  if (c.ver < R2000) {
    b('DIMTOL', 'DIMLIM', 'DIMTIH', 'DIMTOH', 'DIMSE1', 'DIMSE2', 'DIMALT', 'DIMTOFL', 'DIMSAH', 'DIMTIX', 'DIMSOXD');
    rc('DIMALTD', 'DIMZIN');
    b('DIMSD1', 'DIMSD2');
    rc('DIMTOLJ', 'DIMJUST', 'DIMFIT');
    b('DIMUPT');
    rc('DIMTZIN', 'DIMALTZ', 'DIMALTTZ', 'DIMTAD');
    bs('DIMUNIT', 'DIMAUNIT', 'DIMDEC', 'DIMTDEC', 'DIMALTU', 'DIMALTTD');
    bd(
      'DIMSCALE',
      'DIMASZ',
      'DIMEXO',
      'DIMDLI',
      'DIMEXE',
      'DIMRND',
      'DIMDLE',
      'DIMTP',
      'DIMTM',
      'DIMTXT',
      'DIMCEN',
      'DIMTSZ',
      'DIMALTF',
      'DIMLFAC',
      'DIMTVP',
      'DIMTFAC',
      'DIMGAP',
    );
    f.DIMPOST = c.T();
    f.DIMAPOST = c.T();
    f.DIMBLK_T = c.T();
    f.DIMBLK1_T = c.T();
    f.DIMBLK2_T = c.T();
    f.DIMCLRD = c.CMC();
    f.DIMCLRE = c.CMC();
    f.DIMCLRT = c.CMC();
  } else {
    f.DIMPOST = c.T();
    f.DIMAPOST = c.T();
    bd('DIMSCALE', 'DIMASZ', 'DIMEXO', 'DIMDLI', 'DIMEXE', 'DIMRND', 'DIMDLE', 'DIMTP', 'DIMTM');
    if (c.ver >= R2007) {
      bd('DIMFXL', 'DIMJOGANG');
      bs('DIMTFILL');
      f.DIMTFILLCLR = c.CMC();
    }
    b('DIMTOL', 'DIMLIM', 'DIMTIH', 'DIMTOH', 'DIMSE1', 'DIMSE2');
    bs('DIMTAD', 'DIMZIN', 'DIMAZIN');
    if (c.ver >= R2007) bs('DIMARCSYM');
    bd('DIMTXT', 'DIMCEN', 'DIMTSZ', 'DIMALTF', 'DIMLFAC', 'DIMTVP', 'DIMTFAC', 'DIMGAP', 'DIMALTRND');
    b('DIMALT');
    bs('DIMALTD');
    b('DIMTOFL', 'DIMSAH', 'DIMTIX', 'DIMSOXD');
    f.DIMCLRD = c.CMC();
    f.DIMCLRE = c.CMC();
    f.DIMCLRT = c.CMC();
    bs('DIMADEC', 'DIMDEC', 'DIMTDEC', 'DIMALTU', 'DIMALTTD', 'DIMAUNIT', 'DIMFRAC', 'DIMLUNIT', 'DIMDSEP', 'DIMTMOVE', 'DIMJUST');
    b('DIMSD1', 'DIMSD2');
    bs('DIMTOLJ', 'DIMTZIN', 'DIMALTZ', 'DIMALTTZ');
    b('DIMUPT');
    bs('DIMATFIT');
    if (c.ver >= R2007) b('DIMFXLON');
    if (c.ver >= R2010) {
      b('DIMTXTDIRECTION');
      f.DIMALTMZF = dat.BD();
      f.DIMALTMZS = c.T();
      f.DIMMZF = dat.BD();
      f.DIMMZS = c.T();
    }
    f.DIMLWD = dat.BSd();
    f.DIMLWE = dat.BSd();
  }
  dat.B(); // flag0
  f.DIMTXSTY = c.H();
  if (c.ver >= R2000) {
    f.DIMLDRBLK = c.H();
    f.DIMBLK = c.H();
    f.DIMBLK1 = c.H();
    f.DIMBLK2 = c.H();
  }
}

function decodeLayout(c: Ctx, f: Record<string, any>): void {
  const dat = c.dat;
  const ps: Record<string, any> = {};
  ps.printer_cfg_file = c.T();
  ps.paper_size = c.T();
  ps.plot_flags = dat.BS();
  ps.left_margin = dat.BD();
  ps.bottom_margin = dat.BD();
  ps.right_margin = dat.BD();
  ps.top_margin = dat.BD();
  ps.paper_width = dat.BD();
  ps.paper_height = dat.BD();
  ps.canonical_media_name = c.T();
  ps.plot_origin = dat.pt2BD();
  ps.plot_paper_unit = dat.BS();
  ps.plot_rotation_mode = dat.BS();
  ps.plot_type = dat.BS();
  ps.plot_window_ll = dat.pt2BD();
  ps.plot_window_ur = dat.pt2BD();
  if (c.ver < R2004) ps.plotview_name = c.T();
  else ps.plotview = c.H();
  ps.paper_units = dat.BD();
  ps.drawing_units = dat.BD();
  ps.stylesheet = c.T();
  ps.std_scale_type = dat.BS();
  ps.std_scale_factor = dat.BD();
  ps.paper_image_origin = dat.pt2BD();
  if (c.ver >= R2004) {
    dat.BS();
    dat.BS();
    dat.BS();
  }
  if (c.ver >= R2007) c.H(); // shadeplot
  f.plotsettings = ps;
  f.layout_name = c.T();
  f.tab_order = dat.BS();
  f.layout_flags = dat.BS();
  f.INSBASE = dat.pt3BD();
  f.LIMMIN = dat.pt2RD();
  f.LIMMAX = dat.pt2RD();
  f.UCSORG = dat.pt3BD();
  f.UCSXDIR = dat.pt3BD();
  f.UCSYDIR = dat.pt3BD();
  f.ucs_elevation = dat.BD();
  f.UCSORTHOVIEW = dat.BS();
  f.EXTMIN = dat.pt3BD();
  f.EXTMAX = dat.pt3BD();
  let numViewports = 0;
  if (c.ver >= R2004) numViewports = dat.BL();
  f.block_header = c.H();
  f.active_viewport = c.H();
  f.base_ucs = c.H();
  f.named_ucs = c.H();
  if (c.ver >= R2004) f.viewports = c.handles(numViewports);
}

/** Decode the type-specific part of an entity. Returns false for types that are not decoded. */
function decodeEntityBody(c: Ctx, name: string, f: Record<string, any>): boolean {
  const dat = c.dat;
  switch (name) {
    case 'TEXT':
      decodeText(c, f, 'text_value');
      f.style = c.H();
      return true;
    case 'ATTRIB':
      decodeText(c, f, 'text_value');
      decodeAttribTail(c, f, false);
      return true;
    case 'ATTDEF':
      decodeText(c, f, 'default_value');
      decodeAttribTail(c, f, true);
      return true;
    case 'BLOCK':
      f.name = c.T();
      return true;
    case 'ENDBLK':
    case 'SEQEND':
      return true;
    case 'INSERT':
    case 'ACIDBLOCKREFERENCE':
      decodeInsert(c, f, false);
      return true;
    case 'MINSERT':
      decodeInsert(c, f, true);
      return true;
    case 'VERTEX_2D': {
      f.flag = dat.RC();
      f.point = dat.pt3BD();
      const sw = dat.BD();
      if (sw < 0) {
        f.start_width = -sw;
        f.end_width = -sw;
      } else {
        f.start_width = sw;
        f.end_width = dat.BD();
      }
      f.bulge = dat.BD();
      if (c.ver >= R2010) f.id = dat.BL();
      f.tangent_dir = dat.BD();
      return true;
    }
    case 'VERTEX_3D':
    case 'VERTEX_MESH':
    case 'VERTEX_PFACE':
      f.flag = dat.RC();
      f.point = dat.pt3BD();
      return true;
    case 'POLYLINE_2D': {
      f.flag = dat.BS();
      f.curve_type = dat.BS();
      f.start_width = dat.BD();
      f.end_width = dat.BD();
      f.thickness = dat.BT();
      f.elevation = dat.BD();
      f.extrusion = dat.BE();
      const numOwned = c.ver >= R2004 ? dat.BL() : 0;
      if (c.ver < R2004) {
        f.first_vertex = c.H();
        f.last_vertex = c.H();
      } else {
        f.vertex = c.handles(numOwned);
      }
      f.seqend = c.H();
      return true;
    }
    case 'POLYLINE_3D': {
      f.curve_type = dat.RC();
      f.flag = dat.RC();
      const numOwned = c.ver >= R2004 ? dat.BL() : 0;
      if (c.ver < R2004) {
        f.first_vertex = c.H();
        f.last_vertex = c.H();
      } else {
        f.vertex = c.handles(numOwned);
      }
      f.seqend = c.H();
      return true;
    }
    case 'ARC':
      f.center = dat.pt3BD();
      f.radius = dat.BD();
      f.thickness = dat.BT();
      f.extrusion = dat.BE();
      f.start_angle = dat.BD();
      f.end_angle = dat.BD();
      return true;
    case 'CIRCLE':
      f.center = dat.pt3BD();
      f.radius = dat.BD();
      f.thickness = dat.BT();
      f.extrusion = dat.BE();
      return true;
    case 'LINE':
      if (c.ver < R2000) {
        f.start = dat.pt3BD();
        f.end = dat.pt3BD();
      } else {
        const zIsZero = dat.B();
        const sx = dat.RD();
        const ex = dat.DD(sx);
        const sy = dat.RD();
        const ey = dat.DD(sy);
        let sz = 0;
        let ez = 0;
        if (!zIsZero) {
          sz = dat.RD();
          ez = dat.DD(sz);
        }
        f.start = { x: sx, y: sy, z: sz };
        f.end = { x: ex, y: ey, z: ez };
      }
      f.thickness = dat.BT();
      f.extrusion = dat.BE();
      return true;
    case 'DIMENSION_ORDINATE':
    case 'DIMENSION_LINEAR':
    case 'DIMENSION_ALIGNED':
    case 'DIMENSION_ANG3PT':
    case 'DIMENSION_ANG2LN':
    case 'DIMENSION_RADIUS':
    case 'DIMENSION_DIAMETER':
      decodeDimension(c, f, name);
      return true;
    case 'POINT':
      f.x = dat.BD();
      f.y = dat.BD();
      f.z = dat.BD();
      f.thickness = dat.BT();
      f.extrusion = dat.BE();
      f.x_ang = dat.BD();
      return true;
    case '3DFACE':
      if (c.ver < R2000) {
        f.corner1 = dat.pt3BD();
        f.corner2 = dat.pt3BD();
        f.corner3 = dat.pt3BD();
        f.corner4 = dat.pt3BD();
        f.invis_flags = dat.BS();
      } else {
        const hasNoFlags = dat.B();
        const zIsZero = dat.B();
        const x = dat.RD();
        const y = dat.RD();
        const z = zIsZero ? 0 : dat.RD();
        f.corner1 = { x, y, z };
        const dd3 = (p: Pt3): Pt3 => {
          const nx = dat.DD(p.x);
          const ny = dat.DD(p.y);
          return { x: nx, y: ny, z: dat.DD(p.z) };
        };
        f.corner2 = dd3(f.corner1);
        f.corner3 = dd3(f.corner2);
        f.corner4 = dd3(f.corner3);
        f.invis_flags = hasNoFlags ? 0 : dat.BS();
      }
      return true;
    case 'SOLID':
    case 'TRACE':
      f.thickness = dat.BT();
      f.elevation = dat.BD();
      f.corner1 = dat.pt2RD();
      f.corner2 = dat.pt2RD();
      f.corner3 = dat.pt2RD();
      f.corner4 = dat.pt2RD();
      f.extrusion = dat.BE();
      return true;
    case 'VIEWPORT':
      decodeViewport(c, f);
      return true;
    case 'ELLIPSE':
      f.center = dat.pt3BD();
      f.sm_axis = dat.pt3BD();
      f.extrusion = dat.pt3BD();
      f.axis_ratio = dat.BD();
      f.start_angle = dat.BD();
      f.end_angle = dat.BD();
      return true;
    case 'SPLINE':
      decodeSpline(c, f);
      return true;
    case 'RAY':
    case 'XLINE':
      f.point = dat.pt3BD();
      f.vector = dat.pt3BD();
      return true;
    case 'MTEXT':
      decodeMText(c, f);
      return true;
    case 'LEADER':
      decodeLeader(c, f);
      return true;
    case 'TOLERANCE':
      if (c.ver < R2000) {
        dat.BS();
        f.height = dat.BD();
        f.dimgap = dat.BD();
      }
      f.ins_pt = dat.pt3BD();
      f.x_direction = dat.pt3BD();
      f.extrusion = dat.pt3BD();
      f.text_value = c.T();
      f.dimstyle = c.H();
      return true;
    case 'MLINE':
      decodeMLine(c, f);
      return true;
    case 'LWPOLYLINE':
      decodeLwPolyline(c, f);
      return true;
    case 'HATCH':
      decodeHatch(c, f);
      return true;
    case 'IMAGE':
    case 'WIPEOUT':
      decodeImage(c, f);
      return true;
    case 'MULTILEADER':
      decodeMultileader(c, f);
      return true;
    case 'ACAD_TABLE':
      decodeTable(c, f);
      return true;
    case 'ARC_DIMENSION':
      decodeDimension(c, f, name);
      return true;
    default:
      return false;
  }
}

function decodeObjectBody(c: Ctx, name: string, f: Record<string, any>): boolean {
  switch (name) {
    case 'BLOCK_HEADER':
      decodeBlockHeader(c, f);
      return true;
    case 'LAYER':
      decodeLayer(c, f);
      return true;
    case 'STYLE':
      decodeStyle(c, f);
      return true;
    case 'LTYPE':
    case 'APPID':
      decodeTableFlags(c, f);
      return true;
    case 'DIMSTYLE':
      decodeDimStyle(c, f);
      return true;
    case 'LAYOUT':
      decodeLayout(c, f);
      return true;
    default:
      return false;
  }
}

function decodeRecord(
  buf: Uint8Array,
  offset: number,
  index: number,
  ver: number,
  codepage: number,
  classByNumber: ReadonlyMap<number, DwgClass>,
): DwgObject | null {
  const dat = new BitReader(buf, ver, offset * 8, buf.length * 8, codepage);
  const size = dat.MS();
  let handleStreamBits = 0;
  if (ver >= R2010) handleStreamBits = dat.UMC();
  const start = dat.pos;
  const endBit = start + size * 8;
  if (size <= 0 || endBit > buf.length * 8) return null;
  dat.end = endBit;
  const type = ver >= R2010 ? dat.BOT() : dat.BS();

  let name: string;
  let isEntity: boolean;
  const fixed = FIXED_TYPES[type];
  if (fixed) {
    [name, isEntity] = fixed;
  } else {
    const cls = classByNumber.get(type);
    if (!cls) return null;
    name = cls.dxfName.toUpperCase();
    isEntity = cls.itemClassId === CLASS_ENTITY;
  }

  const c = new Ctx(dat);
  let bitsize = -1;
  if (ver >= R2000 && ver <= R2007) {
    bitsize = dat.RL();
  } else if (ver >= R2010) {
    bitsize = size * 8 - handleStreamBits;
    if (bitsize < 0) return null;
  }
  const setStreams = (): void => {
    if (bitsize < 0 || start + bitsize > endBit) throw new DwgOverflowError('Invalid object bit size');
    c.hdl = dat.fork(start + bitsize, endBit);
    if (ver >= R2007) c.str = objectStringStream(dat, start, bitsize);
    // The data stream ends where the handle stream begins.
    dat.end = start + bitsize;
  };
  if (bitsize >= 0) setStreams();

  const own = dat.H();
  c.handle = own.value;
  const obj: DwgObject = {
    handle: own.value,
    type,
    name,
    isEntity,
    index,
    owner: 0,
    reactors: [],
    xdic: 0,
    eed: [],
    entmode: 0,
    layer: 0,
    ltype: 0,
    ltypeFlags: 0,
    color: null,
    ltypeScale: 1,
    invisible: 0,
    linewt: 0,
    prev: 0,
    next: 0,
    nolinks: 1,
    f: {},
    ok: false,
  };
  if (!own.value) return null;
  obj.eed = decodeEed(c, codepage);

  if (isEntity) {
    if (dat.B()) {
      const previewSize = ver >= R2010 ? dat.BLL() : dat.RL();
      dat.bytes(previewSize);
    }
    if (ver < R2000) {
      bitsize = dat.RL();
      setStreams();
    }
    obj.entmode = dat.BB();
    const numReactors = dat.BL();
    let isByLayerLt = 0;
    if (ver < R2000) {
      isByLayerLt = dat.B();
      obj.ltypeFlags = isByLayerLt ? 0 : 3;
    }
    let xdicMissing = 0;
    if (ver >= R2004) xdicMissing = dat.B();
    if (ver <= R2000) obj.nolinks = dat.B();
    if (ver >= R2013) dat.B(); // has_ds_data
    if (ver >= R2004) {
      obj.color = readEnc(c);
    } else {
      const idx = dat.BS();
      obj.color = { index: idx > 32767 ? idx - 65536 : idx, rgb: 0, flag: 0, method: 0 };
    }
    obj.ltypeScale = dat.BD();
    let plotstyleFlags = 0;
    let materialFlags = 0;
    let shadowFlags = 0;
    let vs1 = 0;
    let vs2 = 0;
    let vs3 = 0;
    if (ver >= R2000) {
      obj.ltypeFlags = dat.BB();
      if (ver < R2007) plotstyleFlags = dat.BB();
    }
    if (ver >= R2007) {
      materialFlags = dat.BB();
      plotstyleFlags = dat.BB();
      shadowFlags = dat.RC();
    }
    if (ver >= R2010) {
      vs1 = dat.B();
      vs2 = dat.B();
      vs3 = dat.B();
    }
    obj.invisible = dat.BS();
    if (ver >= R2000) obj.linewt = dat.RC();

    // Common entity handles.
    if (obj.entmode === 0) obj.owner = c.H();
    obj.reactors = c.handles(numReactors);
    if (!xdicMissing) obj.xdic = c.H();
    if (ver < R2000) {
      obj.layer = c.H();
      if (!isByLayerLt) obj.ltype = c.H();
    }
    if (ver <= R2000 && !obj.nolinks) {
      obj.prev = c.H();
      obj.next = c.H();
    }
    if (ver >= R2004 && obj.color && obj.color.flag & 0x40) obj.color.handle = c.hdl.H();
    if (ver >= R2000) {
      obj.layer = c.H();
      if (obj.ltypeFlags === 3) obj.ltype = c.H();
    }
    if (ver >= R2007) {
      if (materialFlags === 3) c.H();
      if (shadowFlags === 3) c.H();
    }
    if (ver >= R2000 && plotstyleFlags === 3) c.H();
    if (ver >= R2010) {
      if (vs1) c.H();
      if (vs2) c.H();
      if (vs3) c.H();
    }
    try {
      obj.ok = decodeEntityBody(c, name, obj.f);
    } catch (err) {
      if (!(err instanceof DwgOverflowError)) throw err;
      obj.ok = false;
      obj.f.__truncated = true;
    }
    return obj;
  }

  if (ver < R2000) {
    bitsize = dat.RL();
    setStreams();
  }
  const numReactors = dat.BL();
  let xdicMissing = 0;
  if (ver >= R2004) xdicMissing = dat.B();
  if (ver >= R2013) dat.B(); // has_ds_data
  const body = (): boolean => decodeObjectBody(c, name, obj.f);
  try {
    obj.owner = c.H();
    obj.reactors = c.handles(numReactors);
    if (!xdicMissing) obj.xdic = c.H();
    obj.ok = body();
  } catch (err) {
    if (!(err instanceof DwgOverflowError)) throw err;
    obj.ok = false;
    obj.f.__truncated = true;
  }
  return obj;
}

export interface DecodedObjects {
  objects: DwgObject[];
  /** Number of object-map entries whose record could not be framed or decoded. */
  failed: number;
}

/** Decode every object referenced by the object map, in file order. */
export function decodeObjects(raw: DwgRawSections, classes: readonly DwgClass[]): DecodedObjects {
  const buf = raw.sections.get(SECTION_OBJECTS);
  const handles = raw.sections.get(SECTION_HANDLES);
  if (!buf || !handles) return { objects: [], failed: 0 };
  const classByNumber = new Map<number, DwgClass>();
  for (const cls of classes) classByNumber.set(cls.number, cls);
  const objects: DwgObject[] = [];
  let failed = 0;
  const map = parseObjectMap(handles);
  for (const entry of map) {
    if (entry.offset <= 0 || entry.offset >= buf.length) {
      failed++;
      continue;
    }
    try {
      const obj = decodeRecord(buf, entry.offset, objects.length, raw.version, raw.codepage, classByNumber);
      // The map and the record must agree on the handle, or the offset points at something else.
      if (obj && obj.handle === entry.handle) objects.push(obj);
      else failed++;
    } catch (err) {
      if (!(err instanceof DwgOverflowError)) throw err;
      failed++;
    }
  }
  return { objects, failed };
}
