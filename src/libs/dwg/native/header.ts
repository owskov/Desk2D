/**
 * Desk2D native DWG reader — header variables and class table (R13–R2018).
 *
 * Field order and version conditionals follow GNU LibreDWG (`src/header_variables.spec`,
 * `src/decode.c`; GPL-3.0-or-later, Copyright (C) Free Software Foundation, Inc.), of which this
 * module is a derived work, and the Open Design Specification for .dwg files.
 */
import { BitReader, DwgHandle, R13, R14, R2000, R2004, R2007, R2010, R2013, R2018 } from './bits';
import { DwgFormatError, DwgRawSections, SECTION_CLASSES, SECTION_HEADER } from './sections';

export const SENTINEL_HEADER_BEGIN = [
  0xcf, 0x7b, 0x1f, 0x23, 0xfd, 0xde, 0x38, 0xa9, 0x5f, 0x7c, 0x68, 0xb8, 0x4e, 0x6d, 0x33, 0x5f,
];
export const SENTINEL_CLASS_BEGIN = [
  0x8d, 0xa1, 0xc4, 0xb8, 0xc4, 0xa9, 0xf8, 0xc5, 0xc0, 0xdc, 0xf4, 0x5f, 0xe7, 0xcf, 0xb6, 0x8a,
];

/** Decoded header variables: scalars, points, colours, and `DwgHandle`s for object references. */
export type DwgHeaderVars = Record<string, any>;

export interface DwgClass {
  number: number;
  proxyFlag: number;
  appName: string;
  cppName: string;
  dxfName: string;
  wasProxy: boolean;
  /** 0x1F2 for entity classes, 0x1F3 for object classes. */
  itemClassId: number;
  numInstances: number;
}

function startsWith(buf: Uint8Array, sentinel: readonly number[]): boolean {
  if (buf.length < sentinel.length) return false;
  for (let i = 0; i < sentinel.length; i++) if (buf[i] !== sentinel[i]) return false;
  return true;
}

/** R2010+ (maintenance > 3) and R2018 sections carry an extra high-order size long. */
function hasSizeHi(ver: number, maint: number): boolean {
  return ver >= R2010 && (maint > 3 || ver >= R2018);
}

/**
 * Position a string-stream reader for a section whose data area holds `bitsize` bits starting at
 * `dataBit`. Returns null when the section declares no strings.
 */
function sectionStringStream(buf: Uint8Array, ver: number, codepage: number, dataBit: number, bitsize: number): BitReader | null {
  let start = dataBit + bitsize - 1;
  const str = new BitReader(buf, ver, start, buf.length * 8, codepage);
  try {
    if (!str.B()) return null;
    start -= 16;
    str.pos = start;
    let dataSize = str.RS();
    if (dataSize & 0x8000) {
      start -= 16;
      dataSize &= 0x7fff;
      str.pos = start;
      dataSize |= str.RS() << 15;
    }
    start -= dataSize;
    if (start < 0) return null;
    str.pos = start;
    return str;
  } catch {
    return null;
  }
}

function decodeVars(dat: BitReader, hdl: BitReader, str: BitReader | null, ver: number): DwgHeaderVars {
  const h: DwgHeaderVars = {};
  const B = (n: string) => (h[n] = dat.B());
  const BS = (n: string) => (h[n] = dat.BS());
  const BSd = (n: string) => (h[n] = dat.BSd());
  const BL = (n: string) => (h[n] = dat.BL());
  const BD = (n: string) => (h[n] = dat.BD());
  const RC = (n: string) => (h[n] = dat.RC());
  const TV = (n: string) => (h[n] = dat.TV());
  const H = (n: string) => (h[n] = hdl.H());
  const P3 = (n: string) => (h[n] = dat.pt3BD());
  const P2R = (n: string) => (h[n] = dat.pt2RD());
  const CMC = (n: string) => (h[n] = dat.CMC(str ?? dat));
  const TIME = (n: string) => {
    const days = dat.BL();
    const ms = dat.BL();
    h[n] = { days, ms, value: days + ms / 86400000 };
  };
  const pre2000 = ver <= R14;
  const since2000 = ver >= R2000;
  const since2004 = ver >= R2004;
  const since2007 = ver >= R2007;

  if (ver >= R2013) h.REQUIREDVERSIONS = dat.BLL();
  BD('unit1_ratio');
  BD('unit2_ratio');
  BD('unit3_ratio');
  BD('unit4_ratio');
  if (ver <= R2004) {
    TV('unit1_name');
    TV('unit2_name');
    TV('unit3_name');
    TV('unit4_name');
  }
  BL('unknown_8');
  BL('unknown_9');
  if (pre2000) BS('unknown_10');
  if (ver <= R2000) H('VX_TABLE_RECORD');
  B('DIMASO');
  B('DIMSHO');
  if (pre2000) B('DIMSAV');
  B('PLINEGEN');
  B('ORTHOMODE');
  B('REGENMODE');
  B('FILLMODE');
  B('QTEXTMODE');
  B('PSLTSCALE');
  B('LIMCHECK');
  if (pre2000) B('BLIPMODE');
  if (since2004) B('unknown_11');
  B('USRTIMER');
  B('SKPOLY');
  B('ANGDIR');
  B('SPLFRAME');
  if (pre2000) {
    B('ATTREQ');
    B('ATTDIA');
  }
  B('MIRRTEXT');
  B('WORLDVIEW');
  if (pre2000) B('WIREFRAME');
  B('TILEMODE');
  B('PLIMCHECK');
  B('VISRETAIN');
  if (pre2000) B('DELOBJ');
  B('DISPSILH');
  B('PELLIPSE');
  BS('PROXYGRAPHICS');
  if (pre2000) BS('DRAGMODE');
  BSd('TREEDEPTH');
  BS('LUNITS');
  BS('LUPREC');
  BS('AUNITS');
  BS('AUPREC');
  if (pre2000) BS('OSMODE');
  BS('ATTMODE');
  if (pre2000) BS('COORDS');
  BS('PDMODE');
  if (pre2000) BS('PICKSTYLE');
  if (since2004) {
    BL('unknown_12');
    BL('unknown_13');
    BL('unknown_14');
  }
  BSd('USERI1');
  BSd('USERI2');
  BSd('USERI3');
  BSd('USERI4');
  BSd('USERI5');
  BS('SPLINESEGS');
  BS('SURFU');
  BS('SURFV');
  BS('SURFTYPE');
  BS('SURFTAB1');
  BS('SURFTAB2');
  BS('SPLINETYPE');
  BS('SHADEDGE');
  BS('SHADEDIF');
  BS('UNITMODE');
  BS('MAXACTVP');
  BS('ISOLINES');
  BS('CMLJUST');
  BS('TEXTQLTY');
  BD('LTSCALE');
  BD('TEXTSIZE');
  BD('TRACEWID');
  BD('SKETCHINC');
  BD('FILLETRAD');
  BD('THICKNESS');
  BD('ANGBASE');
  BD('PDSIZE');
  BD('PLINEWID');
  BD('USERR1');
  BD('USERR2');
  BD('USERR3');
  BD('USERR4');
  BD('USERR5');
  BD('CHAMFERA');
  BD('CHAMFERB');
  BD('CHAMFERC');
  BD('CHAMFERD');
  BD('FACETRES');
  BD('CMLSCALE');
  BD('CELTSCALE');
  if (!since2007) TV('MENU');
  TIME('TDUCREATE');
  TIME('TDUUPDATE');
  if (since2004) {
    BL('unknown_15');
    BL('unknown_16');
    BL('unknown_17');
  }
  TIME('TDINDWG');
  TIME('TDUSRTIMER');
  CMC('CECOLOR');
  h.HANDSEED = dat.H();
  H('CLAYER');
  H('TEXTSTYLE');
  H('CELTYPE');
  if (since2007) H('CMATERIAL');
  H('DIMSTYLE');
  H('CMLSTYLE');
  if (since2000) BD('PSVPSCALE');
  P3('PINSBASE');
  P3('PEXTMIN');
  P3('PEXTMAX');
  P2R('PLIMMIN');
  P2R('PLIMMAX');
  BD('PELEVATION');
  P3('PUCSORG');
  P3('PUCSXDIR');
  P3('PUCSYDIR');
  H('PUCSNAME');
  if (since2000) {
    H('PUCSORTHOREF');
    BS('PUCSORTHOVIEW');
    H('PUCSBASE');
    P3('PUCSORGTOP');
    P3('PUCSORGBOTTOM');
    P3('PUCSORGLEFT');
    P3('PUCSORGRIGHT');
    P3('PUCSORGFRONT');
    P3('PUCSORGBACK');
  }
  P3('INSBASE');
  P3('EXTMIN');
  P3('EXTMAX');
  P2R('LIMMIN');
  P2R('LIMMAX');
  BD('ELEVATION');
  P3('UCSORG');
  P3('UCSXDIR');
  P3('UCSYDIR');
  H('UCSNAME');
  if (since2000) {
    H('UCSORTHOREF');
    BS('UCSORTHOVIEW');
    H('UCSBASE');
    P3('UCSORGTOP');
    P3('UCSORGBOTTOM');
    P3('UCSORGLEFT');
    P3('UCSORGRIGHT');
    P3('UCSORGFRONT');
    P3('UCSORGBACK');
    if (!since2007) {
      TV('DIMPOST');
      TV('DIMAPOST');
    }
  }
  if (pre2000) {
    B('DIMTOL');
    B('DIMLIM');
    B('DIMTIH');
    B('DIMTOH');
    B('DIMSE1');
    B('DIMSE2');
    B('DIMALT');
    B('DIMTOFL');
    B('DIMSAH');
    B('DIMTIX');
    B('DIMSOXD');
    RC('DIMALTD');
    RC('DIMZIN');
    B('DIMSD1');
    B('DIMSD2');
    RC('DIMTOLJ');
    RC('DIMJUST');
    RC('DIMFIT');
    B('DIMUPT');
    RC('DIMTZIN');
    RC('DIMALTZ');
    RC('DIMALTTZ');
    RC('DIMTAD');
    BS('DIMUNIT');
    BS('DIMAUNIT');
    BS('DIMDEC');
    BS('DIMTDEC');
    BS('DIMALTU');
    BS('DIMALTTD');
    H('DIMTXSTY');
  }
  BD('DIMSCALE');
  BD('DIMASZ');
  BD('DIMEXO');
  BD('DIMDLI');
  BD('DIMEXE');
  BD('DIMRND');
  BD('DIMDLE');
  BD('DIMTP');
  BD('DIMTM');
  if (since2007) {
    BD('DIMFXL');
    BD('DIMJOGANG');
    BS('DIMTFILL');
    CMC('DIMTFILLCLR');
  }
  if (since2000) {
    B('DIMTOL');
    B('DIMLIM');
    B('DIMTIH');
    B('DIMTOH');
    B('DIMSE1');
    B('DIMSE2');
    BS('DIMTAD');
    BS('DIMZIN');
    BS('DIMAZIN');
  }
  if (since2007) BS('DIMARCSYM');
  BD('DIMTXT');
  BD('DIMCEN');
  BD('DIMTSZ');
  BD('DIMALTF');
  BD('DIMLFAC');
  BD('DIMTVP');
  BD('DIMTFAC');
  BD('DIMGAP');
  if (pre2000) {
    TV('DIMPOST');
    TV('DIMAPOST');
    TV('DIMBLK_T');
    TV('DIMBLK1_T');
    TV('DIMBLK2_T');
  }
  if (since2000) {
    BD('DIMALTRND');
    B('DIMALT');
    BS('DIMALTD');
    B('DIMTOFL');
    B('DIMSAH');
    B('DIMTIX');
    B('DIMSOXD');
  }
  CMC('DIMCLRD');
  CMC('DIMCLRE');
  CMC('DIMCLRT');
  if (since2000) {
    BS('DIMADEC');
    BS('DIMDEC');
    BS('DIMTDEC');
    BS('DIMALTU');
    BS('DIMALTTD');
    BS('DIMAUNIT');
    BS('DIMFRAC');
    BS('DIMLUNIT');
    BS('DIMDSEP');
    BS('DIMTMOVE');
    BS('DIMJUST');
    B('DIMSD1');
    B('DIMSD2');
    BS('DIMTOLJ');
    BS('DIMTZIN');
    BS('DIMALTZ');
    BS('DIMALTTZ');
    B('DIMUPT');
    BS('DIMATFIT');
  }
  if (since2007) B('DIMFXLON');
  if (ver >= R2010) {
    B('DIMTXTDIRECTION');
    BD('DIMALTMZF');
    BD('DIMMZF');
  }
  if (since2000) {
    H('DIMTXSTY');
    H('DIMLDRBLK');
    H('DIMBLK');
    H('DIMBLK1');
    H('DIMBLK2');
  }
  if (since2007) {
    H('DIMLTYPE');
    H('DIMLTEX1');
    H('DIMLTEX2');
  }
  if (since2000) {
    BSd('DIMLWD');
    BSd('DIMLWE');
  }
  H('BLOCK_CONTROL_OBJECT');
  H('LAYER_CONTROL_OBJECT');
  H('STYLE_CONTROL_OBJECT');
  H('LTYPE_CONTROL_OBJECT');
  H('VIEW_CONTROL_OBJECT');
  H('UCS_CONTROL_OBJECT');
  H('VPORT_CONTROL_OBJECT');
  H('APPID_CONTROL_OBJECT');
  H('DIMSTYLE_CONTROL_OBJECT');
  if (ver <= R2000) H('VX_CONTROL_OBJECT');
  H('DICTIONARY_ACAD_GROUP');
  H('DICTIONARY_ACAD_MLINESTYLE');
  H('DICTIONARY_NAMED_OBJECT');
  if (since2000) {
    BS('TSTACKALIGN');
    BS('TSTACKSIZE');
    if (!since2007) {
      TV('HYPERLINKBASE');
      TV('STYLESHEET');
    }
    H('DICTIONARY_LAYOUT');
    H('DICTIONARY_PLOTSETTINGS');
    H('DICTIONARY_PLOTSTYLENAME');
  }
  if (since2004) {
    H('DICTIONARY_MATERIAL');
    H('DICTIONARY_COLOR');
  }
  if (since2007) H('DICTIONARY_VISUALSTYLE');
  if (ver >= R2013) H('unknown_20');
  if (since2000) {
    BL('FLAGS');
    BS('INSUNITS');
    BS('CEPSNTYPE');
    if (h.CEPSNTYPE === 3) H('CPSNID');
    if (!since2007) {
      TV('FINGERPRINTGUID');
      TV('VERSIONGUID');
    }
  }
  if (since2004) {
    RC('SORTENTS');
    RC('INDEXCTL');
    RC('HIDETEXT');
    RC('XCLIPFRAME');
    RC('DIMASSOC');
    RC('HALOGAP');
    BS('OBSCOLOR');
    BS('INTERSECTIONCOLOR');
    RC('OBSLTYPE');
    RC('INTERSECTIONDISPLAY');
    if (!since2007) TV('PROJECTNAME');
  }
  H('BLOCK_RECORD_PSPACE');
  H('BLOCK_RECORD_MSPACE');
  H('LTYPE_BYLAYER');
  H('LTYPE_BYBLOCK');
  H('LTYPE_CONTINUOUS');
  if (since2007 && str) {
    // The remaining R2007+ scalars are not consumed by Desk2D; only the string stream matters.
    const T = (n: string) => (h[n] = str.TU());
    try {
      T('unit1_name');
      T('unit2_name');
      T('unit3_name');
      T('unit4_name');
      T('MENU');
      T('DIMPOST');
      T('DIMAPOST');
      if (ver >= R2010) {
        T('DIMALTMZS');
        T('DIMMZS');
      }
      T('HYPERLINKBASE');
      T('STYLESHEET');
      T('FINGERPRINTGUID');
      T('VERSIONGUID');
      T('PROJECTNAME');
    } catch {
      // Truncated string stream: keep what was read.
    }
  }
  return h;
}

/** Decode the header-variables section of any R13–R2018 drawing. */
export function decodeHeaderSection(raw: DwgRawSections): DwgHeaderVars {
  const buf = raw.sections.get(SECTION_HEADER);
  if (!buf || !startsWith(buf, SENTINEL_HEADER_BEGIN)) {
    throw new DwgFormatError('DWG header-variables section not found');
  }
  const ver = raw.version;
  const vars: DwgHeaderVars = {};
  try {
    const dat = new BitReader(buf, ver, 16 * 8, buf.length * 8, raw.codepage);
    dat.RL(); // section data size
    let hdl = dat;
    let str: BitReader | null = null;
    if (ver >= R2007) {
      if (hasSizeHi(ver, raw.maintVersion)) dat.RL();
      // The bit size counts from its own field: handles follow the data, strings end right before them.
      const dataBit = dat.pos;
      const bitsize = dat.RL();
      hdl = dat.fork(dataBit + bitsize);
      str = sectionStringStream(buf, ver, raw.codepage, dataBit, bitsize);
    }
    Object.assign(vars, decodeVars(dat, hdl, str, ver));
  } catch (err) {
    throw new DwgFormatError(`DWG header variables are truncated or corrupt (${(err as Error).message})`);
  }
  return vars;
}

/** Decode the class table of any R13–R2018 drawing. */
export function decodeClassesSection(raw: DwgRawSections): DwgClass[] {
  const buf = raw.sections.get(SECTION_CLASSES);
  const classes: DwgClass[] = [];
  if (!buf || buf.length < 30) return classes;
  const ver = raw.version;
  let start = 0;
  if (startsWith(buf, SENTINEL_CLASS_BEGIN)) start = 16;
  const dat = new BitReader(buf, ver, start * 8, buf.length * 8, raw.codepage);
  try {
    const size = dat.RL();
    if (ver < R2004) {
      const end = Math.min(buf.length, dat.bytePos + size);
      while (dat.bytePos < end - 1) {
        const number = dat.BS();
        const proxyFlag = dat.BS();
        const appName = dat.TV();
        const cppName = dat.TV();
        const dxfName = dat.TV();
        const wasProxy = dat.B() === 1;
        const itemClassId = dat.BS();
        classes.push({ number, proxyFlag, appName, cppName, dxfName, wasProxy, itemClassId, numInstances: 0 });
        if (classes.length > 65535) break;
      }
      return classes;
    }
    if (hasSizeHi(ver, raw.maintVersion)) dat.RL();
    // The class data bit size counts from its own field, unlike the header-variables section.
    const dataBit = dat.pos;
    let bitsize = 0;
    if (ver >= R2007) bitsize = dat.RL();
    const maxNum = dat.BS();
    dat.RC();
    dat.RC();
    dat.B();
    const count = maxNum - 499;
    if (maxNum < 500 || count > 100 + size) return classes;
    const str = ver >= R2007 ? sectionStringStream(buf, ver, raw.codepage, dataBit, bitsize) : null;
    for (let i = 0; i < count; i++) {
      const number = dat.BS();
      const proxyFlag = dat.BS();
      let appName = '';
      let cppName = '';
      let dxfName = '';
      if (ver >= R2007) {
        if (str) {
          appName = str.TU();
          cppName = str.TU();
          dxfName = str.TU();
        }
      } else {
        appName = dat.TV();
        cppName = dat.TV();
        dxfName = dat.TV();
      }
      const wasProxy = dat.B() === 1;
      const itemClassId = dat.BS();
      const numInstances = dat.BL();
      dat.BL(); // dwg_version
      dat.BL(); // maint_version
      dat.BL(); // unknown_1
      dat.BL(); // unknown_2
      classes.push({ number, proxyFlag, appName, cppName, dxfName, wasProxy, itemClassId, numInstances });
    }
  } catch {
    // Truncated class table: keep the classes decoded so far.
  }
  return classes;
}

