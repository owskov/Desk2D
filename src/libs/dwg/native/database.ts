/**
 * Desk2D native DWG reader — database assembly.
 *
 * Turns the flat list of decoded DWG objects into the drawing database that the Desk2D DWG
 * importer consumes: symbol tables with resolved names, block records with their owned entities,
 * layouts, and the model-space entity list. The property names of the produced records are the
 * importer's existing input contract (see `dwgDatabaseToCadDocument` in `../reader.ts`).
 */
import { R2000, R2004, R2007 } from './bits';
import type { DwgHeaderVars } from './header';
import type { DwgEed, DwgObject, Pt2, Pt3 } from './objects';
import { DwgFormatError } from './sections';

/** Raw geometry of a 2-line angular dimension, keyed by upper-case hex handle. */
export interface NativeAng2Ln {
  a1: Pt2;
  a2: Pt2;
  b1: Pt2;
  b2: Pt2;
  arcPt?: Pt2;
}

export interface NativeLayoutPlotSettings {
  paperWidth: number;
  paperHeight: number;
  plotPaperUnit?: number;
  plotRotation: number;
}

export interface NativeStyleExtra {
  textSize: number;
  fontFile: string;
}

export interface NativeDwgDatabase {
  header: Record<string, any>;
  tables: Record<string, { entries: any[] }>;
  objects: Record<string, any[]>;
  entities: any[];
}

export interface NativeDwgBuild {
  database: NativeDwgDatabase;
  ang2ln: Map<string, NativeAng2Ln>;
  splineWeights: Map<string, number[]>;
  layoutPlot: Map<string, NativeLayoutPlotSettings>;
  rawText: Map<string, string>;
  styleExtras: Map<string, NativeStyleExtra>;
  /** Entities that exist in the drawing but have no 2D representation in the database. */
  unknownEntityCount: number;
}

export interface NativeBuildOptions {
  /**
   * Reproduce known defects of the previous LibreDWG-WASM import path so both readers can be
   * compared record by record in differential tests. Never enabled for real imports.
   */
  legacyQuirks?: boolean;
}

/** Entity types that never become drawing content on their own. */
const STRUCTURAL = new Set([
  'BLOCK',
  'ENDBLK',
  'SEQEND',
  'VERTEX_2D',
  'VERTEX_3D',
  'VERTEX_MESH',
  'VERTEX_PFACE',
  'VERTEX_PFACE_FACE',
  'ATTRIB',
]);

/** Entities the importer is told about by type only; it reports them as not imported. */
const STUB_TYPES: Record<string, string> = {
  '3DSOLID': '3DSOLID',
  OLE2FRAME: 'OLE2FRAME',
  OLEFRAME: 'OLEFRAME',
  ACAD_PROXY_ENTITY: 'ACAD_PROXY_ENTITY',
  SECTIONOBJECT: 'SECTION',
  SHAPE: 'SHAPE',
  ARCALIGNEDTEXT: 'ARCALIGNEDTEXT',
};

/** Non-2D entities that are counted as not imported when they sit directly in model or paper space. */
const OMITTED_NON2D = new Set([
  'HELIX',
  'REGION',
  'BODY',
  'SURFACE',
  'PLANESURFACE',
  'EXTRUDEDSURFACE',
  'LOFTEDSURFACE',
  'REVOLVEDSURFACE',
  'SWEPTSURFACE',
  'NURBSURFACE',
  'MESH',
  'POLYLINE_MESH',
  'POLYLINE_PFACE',
]);

/**
 * Application classes GNU LibreDWG knows how to read (`src/classes.inc`, stable and unstable). An entity
 * of any other class is opaque to every DWG reader here and is reported as not imported.
 */
const HANDLED_CLASSES = new Set(
  (
    '3DLINE ACAD_EVALUATION_GRAPH ACAD_PROXY_OBJECT ACAD_TABLE ACDBASSOC2DCONSTRAINTGROUP ' +
    'ACDBASSOC3POINTANGULARDIMACTIONBODY ACDBASSOCACTION ACDBASSOCACTIONPARAM ACDBASSOCALIGNEDDIMACTIONBODY ' +
    'ACDBASSOCARRAYACTIONBODY ACDBASSOCARRAYMODIFYPARAMETERS ACDBASSOCARRAYPATHPARAMETERS ' +
    'ACDBASSOCARRAYPOLARPARAMETERS ACDBASSOCARRAYRECTANGULARPARAMETERS ACDBASSOCASMBODYACTIONPARAM ' +
    'ACDBASSOCBLENDSURFACEACTIONBODY ACDBASSOCCOMPOUNDACTIONPARAM ACDBASSOCDEPENDENCY ACDBASSOCEDGEACTIONPARAM ' +
    'ACDBASSOCEXTENDSURFACEACTIONBODY ACDBASSOCEXTRUDEDSURFACEACTIONBODY ACDBASSOCFACEACTIONPARAM ' +
    'ACDBASSOCFILLETSURFACEACTIONBODY ACDBASSOCGEOMDEPENDENCY ACDBASSOCLOFTEDSURFACEACTIONBODY ACDBASSOCNETWORK ' +
    'ACDBASSOCNETWORKSURFACEACTIONBODY ACDBASSOCOBJECTACTIONPARAM ACDBASSOCOFFSETSURFACEACTIONBODY ' +
    'ACDBASSOCOSNAPPOINTREFACTIONPARAM ACDBASSOCPATCHSURFACEACTIONBODY ACDBASSOCPATHACTIONPARAM ' +
    'ACDBASSOCPERSSUBENTMANAGER ACDBASSOCPLANESURFACEACTIONBODY ACDBASSOCPOINTREFACTIONPARAM ' +
    'ACDBASSOCREVOLVEDSURFACEACTIONBODY ACDBASSOCSWEPTSURFACEACTIONBODY ACDBASSOCTRIMSURFACEACTIONBODY ' +
    'ACDBASSOCVALUEDEPENDENCY ACDBASSOCVARIABLE ACDBASSOCVERTEXACTIONPARAM ACDBDETAILVIEWSTYLE ' +
    'ACDBDICTIONARYWDFLT ACDBPERSSUBENTMANAGER ACDBPLACEHOLDER ACDBPOINTCLOUD ACDBPOINTCLOUDCOLORMAP ' +
    'ACDBPOINTCLOUDDEF ACDBPOINTCLOUDDEFEX ACDBPOINTCLOUDDEF_REACTOR ACDBPOINTCLOUDDEF_REACTOR_EX ' +
    'ACDBPOINTCLOUDEX ACDBSECTIONVIEWSTYLE ACDB_ALDIMOBJECTCONTEXTDATA_CLASS ACDB_BLKREFOBJECTCONTEXTDATA_CLASS ' +
    'ACDB_BLOCKREPRESENTATION_DATA ACDB_DYNAMICBLOCKPROXYNODE ACDB_DYNAMICBLOCKPURGEPREVENTER_VERSION ' +
    'ACDB_FCFOBJECTCONTEXTDATA_CLASS ACDB_LEADEROBJECTCONTEXTDATA_CLASS ACDB_MLEADEROBJECTCONTEXTDATA_CLASS ' +
    'ACDB_MTEXTATTRIBUTEOBJECTCONTEXTDATA_CLASS ACDB_MTEXTOBJECTCONTEXTDATA_CLASS ' +
    'ACDB_TEXTOBJECTCONTEXTDATA_CLASS ACIDBLOCKREFERENCE ACSH_BOOLEAN_CLASS ACSH_BOX_CLASS ACSH_BREP_CLASS ' +
    'ACSH_CHAMFER_CLASS ACSH_CONE_CLASS ACSH_CYLINDER_CLASS ACSH_EXTRUSION_CLASS ACSH_FILLET_CLASS ' +
    'ACSH_HISTORY_CLASS ACSH_LOFT_CLASS ACSH_PYRAMID_CLASS ACSH_REVOLVE_CLASS ACSH_SPHERE_CLASS ACSH_SWEEP_CLASS ' +
    'ACSH_TORUS_CLASS ACSH_WEDGE_CLASS ARCALIGNEDTEXT ARC_DIMENSION ASSOCDIMDEPENDENCYBODY ' +
    'BLOCKALIGNEDCONSTRAINTPARAMETER BLOCKALIGNMENTGRIP BLOCKALIGNMENTPARAMETER BLOCKANGULARCONSTRAINTPARAMETER ' +
    'BLOCKARRAYACTION BLOCKBASEPOINTPARAMETER BLOCKDIAMETRICCONSTRAINTPARAMETER BLOCKFLIPACTION BLOCKFLIPGRIP ' +
    'BLOCKFLIPPARAMETER BLOCKGRIPLOCATIONCOMPONENT BLOCKHORIZONTALCONSTRAINTPARAMETER ' +
    'BLOCKLINEARCONSTRAINTPARAMETER BLOCKLINEARGRIP BLOCKLINEARPARAMETER BLOCKLOOKUPACTION BLOCKLOOKUPGRIP ' +
    'BLOCKLOOKUPPARAMETER BLOCKMOVEACTION BLOCKPARAMDEPENDENCYBODY BLOCKPOINTPARAMETER BLOCKPOLARGRIP ' +
    'BLOCKPOLARPARAMETER BLOCKPOLARSTRETCHACTION BLOCKRADIALCONSTRAINTPARAMETER BLOCKROTATEACTION ' +
    'BLOCKROTATIONGRIP BLOCKROTATIONPARAMETER BLOCKSCALEACTION BLOCKSTRETCHACTION BLOCKUSERPARAMETER ' +
    'BLOCKVERTICALCONSTRAINTPARAMETER BLOCKVISIBILITYGRIP BLOCKVISIBILITYPARAMETER BLOCKXYGRIP BLOCKXYPARAMETER ' +
    'BREAKDATA BREAKPOINTREF CAMERA CELLSTYLEMAP DATALINK DATATABLE DBCOLOR DGNDEFINITION DGNREFERENCE ' +
    'DGNUNDERLAY DICTIONARYVAR DIMASSOC DWFDEFINITION DWFREFERENCE DWFUNDERLAY ENDREP EXTRUDEDSURFACE FIELD ' +
    'FIELDLIST GEODATA GRADIENT_BACKGROUND GROUND_PLANE_BACKGROUND GROUP HATCH HELIX IDBUFFER IMAGE IMAGEDEF ' +
    'IMAGEDEF_REACTOR IMAGE_BACKGROUND INDEX JUMP LARGE_RADIAL_DIMENSION LAYER_FILTER LAYER_INDEX LAYOUT ' +
    'LAYOUTPRINTCONFIG LIGHT LIGHTLIST LOFTEDSURFACE LWPOLYLINE MATERIAL MENTALRAYRENDERSETTINGS MESH ' +
    'MLEADERSTYLE MULTILEADER NURBSURFACE OBJECT_PTR OLE2FRAME PARTIAL_VIEWING_INDEX PDFDEFINITION PDFREFERENCE ' +
    'PDFUNDERLAY PLANESURFACE PLOTSETTINGS POINTCLOUD POINTCLOUDCOLORMAP POINTCLOUDDEF POINTCLOUDDEFEX ' +
    'POINTCLOUDDEF_REACTOR POINTCLOUDDEF_REACTOR_EX POINTCLOUDEX RAPIDRTRENDERENVIRONMENT RAPIDRTRENDERSETTINGS ' +
    'RASTERVARIABLES RENDERENTRY RENDERENVIRONMENT RENDERGLOBAL RENDERSETTINGS REPEAT REVOLVEDSURFACE SCALE ' +
    'SECTIONOBJECT SECTION_MANAGER SECTION_SETTINGS SKYLIGHT_BACKGROUND SOLID_BACKGROUND SORTENTSTABLE ' +
    'SPATIAL_FILTER SPATIAL_INDEX SUN SWEPTSURFACE TABLEGEOMETRY TABLESTYLE VBA_PROJECT VISUALSTYLE WIPEOUT ' +
    'WIPEOUTVARIABLES XRECORD'
  ).split(' '),
);

/** Entity types the pre-R2004 block chain steps over. */
const CHAIN_SKIPPED = new Set([
  'ATTDEF',
  'ATTRIB',
  'VERTEX_2D',
  'VERTEX_3D',
  'VERTEX_MESH',
  'VERTEX_PFACE',
  'VERTEX_PFACE_FACE',
]);

const DIMENSION_SUBCLASS: Record<string, string> = {
  DIMENSION_ORDINATE: 'AcDbOrdinateDimension',
  DIMENSION_LINEAR: 'AcDbRotatedDimension',
  DIMENSION_ALIGNED: 'AcDbAlignedDimension',
  DIMENSION_ANG3PT: 'AcDb3PointAngularDimension',
  DIMENSION_ANG2LN: 'AcDb2LineAngularDimension',
  DIMENSION_RADIUS: 'AcDbRadialDimension',
  DIMENSION_DIAMETER: 'AcDbDiametricDimension',
};

const DIMSTYLE_VARS = [
  'DIMPOST',
  'DIMAPOST',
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
  'DIMALTRND',
  'DIMTOL',
  'DIMLIM',
  'DIMTIH',
  'DIMTOH',
  'DIMSE1',
  'DIMSE2',
  'DIMTAD',
  'DIMZIN',
  'DIMAZIN',
  'DIMALT',
  'DIMALTD',
  'DIMTOFL',
  'DIMSAH',
  'DIMTIX',
  'DIMSOXD',
  'DIMADEC',
  'DIMUNIT',
  'DIMDEC',
  'DIMTDEC',
  'DIMALTU',
  'DIMALTTD',
  'DIMAUNIT',
  'DIMFRAC',
  'DIMLUNIT',
  'DIMTMOVE',
  'DIMJUST',
  'DIMSD1',
  'DIMSD2',
  'DIMTOLJ',
  'DIMTZIN',
  'DIMALTZ',
  'DIMALTTZ',
  'DIMFIT',
  'DIMUPT',
  'DIMATFIT',
] as const;

function hex(handle: number): string {
  return handle > 0 ? handle.toString(16).toUpperCase() : '0';
}

/** Expand AutoCAD `\U+XXXX` escapes, as stored in pre-R2007 drawings for non-codepage characters. */
function expandUnicodeEscapes(text: string): string {
  if (text.indexOf('\\U+') < 0) return text;
  return text.replace(/\\U\+([0-9A-Fa-f]{4})/g, (_m, h: string) => String.fromCharCode(parseInt(h, 16)));
}

/**
 * The previous reader decoded some 8-bit strings as UTF-16. Reproduces that for differential tests.
 */
function legacyMisdecode(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i += 2) {
    const lo = text.charCodeAt(i) & 0xff;
    const hi = i + 1 < text.length ? text.charCodeAt(i + 1) & 0xff : 0;
    out += String.fromCharCode(lo | (hi << 8));
  }
  return out;
}

function xy(p: Pt2 | Pt3 | undefined): Pt2 {
  return { x: p?.x ?? 0, y: p?.y ?? 0 };
}

function xyz(p: Pt3 | Pt2 | undefined, z?: number): Pt3 {
  return { x: p?.x ?? 0, y: p?.y ?? 0, z: z ?? (p as Pt3 | undefined)?.z ?? 0 };
}

export function buildNativeDatabase(
  objects: readonly DwgObject[],
  headerVars: DwgHeaderVars,
  version: number,
  options: NativeBuildOptions = {},
): NativeDwgBuild {
  const quirks = options.legacyQuirks === true;
  const byHandle = new Map<number, DwgObject>();
  for (const o of objects) {
    if (!byHandle.has(o.handle)) byHandle.set(o.handle, o);
  }
  const nameOf = (handle: number, type: string): string => {
    const o = handle ? byHandle.get(handle) : undefined;
    if (!o || o.name !== type) return '';
    return typeof o.f.name === 'string' ? expandUnicodeEscapes(o.f.name) : '';
  };

  const ang2ln = new Map<string, NativeAng2Ln>();
  const splineWeights = new Map<string, number[]>();
  const layoutPlot = new Map<string, NativeLayoutPlotSettings>();
  const rawText = new Map<string, string>();
  const styleExtras = new Map<string, NativeStyleExtra>();

  const convertXdata = (eed: readonly DwgEed[]): any[] => {
    const out: any[] = [];
    for (const group of eed) {
      if (group.items.length === 0) continue;
      let appName = nameOf(group.appHandle, 'APPID');
      // The previous reader mis-decoded 8-bit application names, so no consumer ever matched them.
      if (quirks && version < R2007) appName = legacyMisdecode(appName);
      out.push({
        appName,
        value: group.items.filter((it) => it.code !== 1004).map((it) => ({ code: it.code, value: it.value })),
      });
    }
    return out;
  };

  /** Name of the block a BLOCK_HEADER describes (the BLOCK entity carries the authoritative name). */
  const blockName = (headerHandle: number): string => {
    const hdr = headerHandle ? byHandle.get(headerHandle) : undefined;
    if (!hdr || hdr.name !== 'BLOCK_HEADER') return '';
    const blk = hdr.f.block_entity ? byHandle.get(hdr.f.block_entity) : undefined;
    const fromEntity = blk && blk.name === 'BLOCK' && typeof blk.f.name === 'string' ? blk.f.name : '';
    return expandUnicodeEscapes(fromEntity || (typeof hdr.f.name === 'string' ? hdr.f.name : ''));
  };

  // ── Block ownership ────────────────────────────────────────────────────────
  const blockHeaders = objects.filter((o) => o.name === 'BLOCK_HEADER');
  const mspaceHandle = Number(headerVars.BLOCK_RECORD_MSPACE?.value ?? 0);
  const pspaceHandle = Number(headerVars.BLOCK_RECORD_PSPACE?.value ?? 0);
  let modelSpace = blockHeaders.find((b) => b.handle === mspaceHandle);
  let paperSpace = blockHeaders.find((b) => b.handle === pspaceHandle);
  for (const b of blockHeaders) {
    const upper = blockName(b.handle).toUpperCase();
    if (!modelSpace && upper === '*MODEL_SPACE') modelSpace = b;
    if (!paperSpace && upper === '*PAPER_SPACE') paperSpace = b;
  }

  /** The entity after `cur`: its explicit link when it has one, otherwise the next entity in the file. */
  const nextEntity = (cur: DwgObject): DwgObject | undefined => {
    if (!cur.isEntity) return undefined;
    if (version < R2004 && !cur.nolinks && cur.next) {
      const linked = byHandle.get(cur.next);
      return linked && linked !== cur && linked.isEntity ? linked : undefined;
    }
    let next = objects[cur.index + 1];
    while (next && !next.isEntity) next = objects[next.index + 1];
    return next;
  };

  /** Follow a pre-R2004 first/last chain of sub-entities (attributes, vertices). */
  const walkChain = (first: number, last: number): DwgObject[] => {
    const out: DwgObject[] = [];
    let cur = first ? byHandle.get(first) : undefined;
    const guard = objects.length + 1;
    for (let i = 0; cur && i < guard; i++) {
      if (cur.isEntity) out.push(cur);
      if (cur.handle === last) break;
      cur = nextEntity(cur);
    }
    return out;
  };

  /**
   * Entities a block lists as its own, in drawing order. R2004+ blocks carry an explicit list.
   * Earlier releases link first → last through the entities; the walk follows GNU LibreDWG's
   * `get_next_owned_entity` (`src/dwg.c`), which steps over attribute definitions and
   * sub-entities and leaves them to the ownership pass below.
   */
  const blockChain = (hdr: DwgObject): DwgObject[] => {
    const out: DwgObject[] = [];
    if (version >= R2004) {
      for (const h of (hdr.f.entities ?? []) as number[]) {
        const e = byHandle.get(h);
        if (e && e.isEntity) out.push(e);
      }
      return out;
    }
    const first = hdr.f.first_entity ? byHandle.get(hdr.f.first_entity) : undefined;
    if (!first) return out;
    const last = hdr.f.last_entity ? byHandle.get(hdr.f.last_entity) : undefined;
    out.push(first);
    let cur = first;
    // Explicit links come from the file: a chain longer than the drawing can only be a cycle.
    let budget = objects.length;
    for (;;) {
      if (!hdr.f.last_entity || cur === last) break;
      let obj = nextEntity(cur);
      while (obj && CHAIN_SKIPPED.has(obj.name)) {
        if (budget-- <= 0) throw new DwgFormatError('DWG entity chain of a block never ends');
        if (obj === last) break;
        obj = nextEntity(obj);
        if (
          obj &&
          (obj.name === 'ATTRIB' || !CHAIN_SKIPPED.has(obj.name) || obj.name === 'ATTDEF') &&
          obj.entmode === 0 &&
          obj.owner &&
          obj.owner !== hdr.handle
        ) {
          obj = undefined;
        }
        if (obj && obj === last) break;
      }
      if (!obj) break;
      if (budget-- <= 0) throw new DwgFormatError('DWG entity chain of a block never ends');
      out.push(obj);
      cur = obj;
    }
    return out;
  };

  const ownedBy = new Map<number, DwgObject[]>();
  const claimed = new Set<DwgObject>();
  for (const hdr of blockHeaders) {
    const chain = blockChain(hdr);
    ownedBy.set(hdr.handle, chain);
    for (const e of chain) {
      if (claimed.has(e)) break;
      claimed.add(e);
    }
  }
  // Sub-entities reachable from their parent are owned by that parent, not by a block.
  const subEntities = (parent: DwgObject, firstKey: string, lastKey: string, listKey: string): DwgObject[] => {
    let list: DwgObject[];
    if (Array.isArray(parent.f[listKey])) {
      list = [];
      for (const h of parent.f[listKey] as number[]) {
        const e = byHandle.get(h);
        if (e) list.push(e);
      }
    } else {
      list = parent.f[firstKey] ? walkChain(parent.f[firstKey], parent.f[lastKey]) : [];
    }
    return list;
  };
  // Entities no block chain reaches still belong to the block their owner handle or space names;
  // they are drawn after the chained entities. Entities with no resolvable owner go to model space.
  const spaceHeader = (handle: number): DwgObject | undefined => {
    const o = handle ? byHandle.get(handle) : undefined;
    return o && o.name === 'BLOCK_HEADER' ? o : undefined;
  };
  const ownerless: DwgObject[] = [];
  const adopted = new Map<number, DwgObject[]>();
  for (const e of objects) {
    if (!e.isEntity || claimed.has(e)) continue;
    let target = e.entmode === 0 ? spaceHeader(e.owner) : undefined;
    if (!target && e.entmode === 2) target = spaceHeader(mspaceHandle);
    if (!target && e.entmode === 1) target = spaceHeader(pspaceHandle);
    if (target) {
      const list = adopted.get(target.handle);
      if (list) list.push(e);
      else adopted.set(target.handle, [e]);
    } else if (!(e.entmode === 0 && e.owner && !byHandle.has(e.owner))) {
      ownerless.push(e);
    }
  }
  for (const hdr of blockHeaders) {
    const list = ownedBy.get(hdr.handle) ?? [];
    const extra = adopted.get(hdr.handle) ?? [];
    const more = blockName(hdr.handle).toUpperCase() === '*MODEL_SPACE' ? [...extra, ...ownerless] : extra;
    if (more.length === 0) continue;
    const seen = new Set(list.map((e) => e.handle));
    for (const e of more) {
      if (seen.has(e.handle)) continue;
      seen.add(e.handle);
      list.push(e);
    }
    ownedBy.set(hdr.handle, list);
  }

  // ── Entity conversion ──────────────────────────────────────────────────────
  const common = (o: DwgObject, ownerBlock: number): Record<string, any> => {
    const color = o.color;
    const rgb = color ? color.rgb >>> 0 : 0;
    const isTrueColor = color !== null && (color.method === 0xc2 || rgb >>> 24 === 0xc2);
    let lineType = '';
    if (o.ltypeFlags === 3 && o.ltype) lineType = nameOf(o.ltype, 'LTYPE');
    else if (!quirks && o.ltypeFlags === 1) lineType = 'ByBlock';
    else if (!quirks && o.ltypeFlags === 2) lineType = 'Continuous';
    const owner = o.entmode === 0 && o.owner ? o.owner : ownerBlock;
    return {
      handle: hex(o.handle),
      ownerBlockRecordSoftId: hex(owner),
      layer: nameOf(o.layer, 'LAYER') || '0',
      ...(isTrueColor ? { color: rgb & 0xffffff } : {}),
      colorIndex: color ? color.index : 256,
      lineType,
      lineweight: o.linewt,
      lineTypeScale: o.ltypeScale,
      isVisible: !o.invisible,
      xdata: convertXdata(o.eed),
    };
  };

  const textBase = (o: DwgObject, text: string | undefined): Record<string, any> => {
    const f = o.f;
    return {
      ...(text !== undefined ? { text: expandUnicodeEscapes(text) } : {}),
      thickness: f.thickness ?? 0,
      startPoint: xy(f.ins_pt),
      endPoint: xy(f.alignment_pt),
      textHeight: f.height ?? 0,
      rotation: f.rotation ?? 0,
      xScale: f.width_factor ?? 1,
      obliqueAngle: f.oblique_angle ?? 0,
      styleName: nameOf(f.style, 'STYLE'),
      generationFlag: f.generation ?? 0,
      halign: f.horiz_alignment ?? 0,
      valign: f.vert_alignment ?? 0,
      elevation: f.elevation ?? 0,
      extrusionDirection: f.extrusion ?? { x: 0, y: 0, z: 1 },
    };
  };

  const convertAttrib = (o: DwgObject, ownerBlock: number): Record<string, any> => {
    if (typeof o.f.text_value === 'string') rawText.set(hex(o.handle), o.f.text_value);
    return {
      type: 'ATTRIB',
      ...common(o, ownerBlock),
      text: textBase(o, o.f.text_value ?? ''),
      tag: expandUnicodeEscapes(o.f.tag ?? ''),
      flags: o.f.flags ?? 0,
      fieldLength: o.f.field_length ?? 0,
      lockPositionFlag: Boolean(o.f.lock_position_flag),
      alignmentPoint: xyz(o.f.alignment_pt, 0),
    };
  };

  const polylineVertices = (o: DwgObject): DwgObject[] =>
    subEntities(o, 'first_vertex', 'last_vertex', 'vertex').filter((v) => v.name.startsWith('VERTEX') && v.ok);

  const convertEntity = (o: DwgObject, ownerBlock: number): Record<string, any> | null => {
    const f = o.f;
    if (STRUCTURAL.has(o.name)) return null;
    const stub = STUB_TYPES[o.name];
    if (stub) return { type: stub, ...common(o, ownerBlock) };
    if (!o.ok) return null;
    switch (o.name) {
      case 'LINE':
        return {
          type: 'LINE',
          ...common(o, ownerBlock),
          startPoint: f.start,
          endPoint: f.end,
          extrusionDirection: f.extrusion,
        };
      case 'CIRCLE':
        return { type: 'CIRCLE', ...common(o, ownerBlock), center: f.center, radius: f.radius, extrusionDirection: f.extrusion };
      case 'ARC':
        return {
          type: 'ARC',
          ...common(o, ownerBlock),
          center: f.center,
          radius: f.radius,
          startAngle: f.start_angle,
          endAngle: f.end_angle,
          extrusionDirection: f.extrusion,
        };
      case 'ELLIPSE':
        return {
          type: 'ELLIPSE',
          ...common(o, ownerBlock),
          center: f.center,
          majorAxisEndPoint: f.sm_axis,
          extrusionDirection: f.extrusion,
          axisRatio: f.axis_ratio,
          startAngle: f.start_angle,
          endAngle: f.end_angle,
        };
      case 'POINT':
        return {
          type: 'POINT',
          ...common(o, ownerBlock),
          position: { x: f.x, y: f.y, z: f.z },
          extrusionDirection: f.extrusion,
          angle: f.x_ang,
        };
      case 'RAY':
      case 'XLINE':
        return { type: o.name, ...common(o, ownerBlock), firstPoint: f.point, unitDirection: f.vector };
      case 'TEXT':
        if (typeof f.text_value === 'string') rawText.set(hex(o.handle), f.text_value);
        return { type: 'TEXT', ...common(o, ownerBlock), ...textBase(o, f.text_value ?? '') };
      case 'ATTDEF':
        if (typeof f.default_value === 'string') rawText.set(hex(o.handle), f.default_value);
        return {
          type: 'ATTDEF',
          ...common(o, ownerBlock),
          text: textBase(o, undefined),
          prompt: expandUnicodeEscapes(f.prompt ?? ''),
          tag: expandUnicodeEscapes(f.tag ?? ''),
          flags: f.flags ?? 0,
          fieldLength: f.field_length ?? 0,
          lockPositionFlag: Boolean(f.lock_position_flag),
          alignmentPoint: xy(f.alignment_pt),
        };
      case 'MTEXT':
        return {
          type: 'MTEXT',
          ...common(o, ownerBlock),
          insertionPoint: f.ins_pt,
          textHeight: f.text_height,
          rectHeight: f.rect_height ?? 0,
          rectWidth: f.rect_width,
          extentsHeight: f.extents_height,
          extentsWidth: f.extents_width,
          attachmentPoint: f.attachment,
          drawingDirection: f.flow_dir,
          text: expandUnicodeEscapes(f.text ?? ''),
          styleName: nameOf(f.style, 'STYLE'),
          extrusionDirection: f.extrusion,
          direction: f.x_axis_dir,
          rotation: 0,
          lineSpacingStyle: f.linespace_style ?? 0,
          lineSpacing: f.linespace_factor ?? 0,
        };
      case 'INSERT':
      case 'MINSERT': {
        const attribs: Record<string, any>[] = [];
        if (f.has_attribs) {
          for (const a of subEntities(o, 'first_attrib', 'last_attrib', 'attribs')) {
            if (a.name === 'ATTRIB' && a.ok) attribs.push(convertAttrib(a, o.handle));
          }
        }
        return {
          type: 'INSERT',
          ...common(o, ownerBlock),
          name: blockName(f.block_header),
          insertionPoint: f.ins_pt,
          xScale: f.scale.x,
          yScale: f.scale.y,
          zScale: f.scale.z,
          rotation: f.rotation,
          columnCount: o.name === 'MINSERT' ? f.num_cols : 1,
          rowCount: o.name === 'MINSERT' ? f.num_rows : 1,
          columnSpacing: o.name === 'MINSERT' ? f.col_spacing : 0,
          rowSpacing: o.name === 'MINSERT' ? f.row_spacing : 0,
          extrusionDirection: f.extrusion,
          attribs,
        };
      }
      case 'SOLID':
      case 'TRACE':
        return {
          type: o.name,
          ...common(o, ownerBlock),
          corner1: f.corner1,
          corner2: f.corner2,
          corner3: f.corner3,
          corner4: f.corner4,
          extrusionDirection: f.extrusion,
        };
      case '3DFACE':
        return {
          type: '3DFACE',
          ...common(o, ownerBlock),
          corner1: f.corner1,
          corner2: f.corner2,
          corner3: f.corner3,
          corner4: f.corner4,
          flag: f.invis_flags,
        };
      case 'LWPOLYLINE': {
        const points = f.points as Pt2[];
        const widths = f.widths as Array<{ start: number; end: number }>;
        const bulges = f.bulges as number[];
        return {
          type: 'LWPOLYLINE',
          ...common(o, ownerBlock),
          numberOfVertices: points.length,
          flag: f.flag,
          constantWidth: f.const_width,
          elevation: f.elevation,
          thickness: f.thickness,
          extrusionDirection: f.extrusion,
          vertices: points.map((p, i) => ({
            id: i,
            x: p.x,
            y: p.y,
            bulge: bulges[i] ?? 0,
            ...(widths[i] ? { startWidth: widths[i].start, endWidth: widths[i].end } : {}),
          })),
        };
      }
      case 'POLYLINE_2D':
        return {
          type: 'POLYLINE2D',
          ...common(o, ownerBlock),
          flag: f.flag,
          smoothType: f.curve_type,
          startWidth: f.start_width,
          endWidth: f.end_width,
          elevation: f.elevation,
          extrusionDirection: f.extrusion,
          vertices: polylineVertices(o).map((v) => ({
            x: v.f.point.x,
            y: v.f.point.y,
            z: v.f.point.z,
            startWidth: v.f.start_width ?? 0,
            endWidth: v.f.end_width ?? 0,
            bulge: v.f.bulge ?? 0,
            flag: v.f.flag,
          })),
        };
      case 'POLYLINE_3D':
        return {
          type: 'POLYLINE3D',
          ...common(o, ownerBlock),
          flag: f.flag,
          smoothType: f.curve_type,
          startWidth: 0,
          endWidth: 0,
          extrusionDirection: { x: 0, y: 0, z: 0 },
          vertices: polylineVertices(o).map((v) => ({ x: v.f.point.x, y: v.f.point.y, z: v.f.point.z, flag: v.f.flag })),
        };
      case 'SPLINE': {
        const ctrl = f.ctrl_pts as Array<{ x: number; y: number; z: number; w: number }>;
        if (ctrl.length >= 2) {
          const weights = ctrl.map((p) => (Number.isFinite(p.w) && p.w > 1e-12 ? p.w : 1));
          if (weights.some((w) => Math.abs(w - 1) > 1e-9)) splineWeights.set(hex(o.handle), weights);
        }
        return {
          type: 'SPLINE',
          ...common(o, ownerBlock),
          flag: f.splineflags,
          degree: f.degree,
          knots: f.knots,
          ...(f.weighted ? { weights: ctrl.map((p) => p.w) } : {}),
          controlPoints: ctrl.map((p) => ({ x: p.x, y: p.y, z: p.z })),
          fitPoints: f.fit_pts,
          startTangent: f.beg_tan_vec ?? { x: 0, y: 0, z: 0 },
          endTangent: f.end_tan_vec ?? { x: 0, y: 0, z: 0 },
        };
      }
      case 'HATCH':
        return {
          type: 'HATCH',
          ...common(o, ownerBlock),
          extrusionDirection: f.extrusion,
          patternName: expandUnicodeEscapes(f.name ?? ''),
          solidFill: f.is_solid_fill,
          associativity: f.is_associative,
          boundaryPaths: (f.paths as any[])
            .filter((p) => p.num_segs_or_paths > 0)
            .map((p) => {
              if (p.flag & 2) {
                return {
                  boundaryPathTypeFlag: p.flag,
                  hasBulge: p.bulges_present,
                  isClosed: p.closed,
                  numberOfVertices: p.polyline_paths.length,
                  vertices: p.polyline_paths.map((v: any) => ({
                    x: v.point.x,
                    y: v.point.y,
                    ...(p.bulges_present ? { bulge: v.bulge } : {}),
                  })),
                };
              }
              const edges = (p.segs as any[]).map((s) => {
                switch (s.curve_type) {
                  case 1:
                    return { type: 1, start: s.first_endpoint, end: s.second_endpoint };
                  case 2:
                    return {
                      type: 2,
                      center: s.center,
                      radius: s.radius,
                      startAngle: s.start_angle,
                      endAngle: s.end_angle,
                      isCCW: s.is_ccw,
                    };
                  case 3:
                    return {
                      type: 3,
                      center: s.center,
                      end: s.endpoint,
                      lengthOfMinorAxis: s.minor_major_ratio,
                      startAngle: s.start_angle,
                      endAngle: s.end_angle,
                      isCCW: s.is_ccw,
                    };
                  default:
                    return {
                      type: 4,
                      degree: s.degree,
                      isRational: s.is_rational,
                      isPeriodic: s.is_periodic,
                      knots: s.knots,
                      controlPoints: (s.control_points as any[]).map((cp) => ({
                        x: cp.point.x,
                        y: cp.point.y,
                        ...(s.is_rational ? { w: cp.weight } : {}),
                      })),
                      fitDatum: s.fitpts,
                    };
                }
              });
              return { boundaryPathTypeFlag: p.flag, numberOfEdges: edges.length, edges };
            }),
          hatchStyle: f.style,
          patternType: f.pattern_type,
          patternAngle: f.angle ?? 0,
          patternScale: f.scale_spacing ?? 0,
          definitionLines: (f.deflines as any[]).map((d) => ({
            angle: d.angle,
            base: d.pt0,
            offset: d.offset,
            numberOfDashLengths: d.dashes.length,
            dashLengths: d.dashes,
          })),
          seedPoints: f.seeds,
        };
      case 'DIMENSION_ORDINATE':
      case 'DIMENSION_LINEAR':
      case 'DIMENSION_ALIGNED':
      case 'DIMENSION_ANG3PT':
      case 'DIMENSION_ANG2LN':
      case 'DIMENSION_RADIUS':
      case 'DIMENSION_DIAMETER': {
        const out: Record<string, any> = {
          subclassMarker: DIMENSION_SUBCLASS[o.name],
          ...common(o, ownerBlock),
          type: 'DIMENSION',
          ...(blockName(f.block) ? { name: blockName(f.block) } : {}),
          definitionPoint: f.def_pt,
          textPoint: xy(f.text_midpt),
          dimensionType:
            quirks && o.name === 'DIMENSION_ORDINATE'
              ? // The previous reader set bit 7 instead of the X-type bit 6.
                f.flag2 & 1
                ? (f.flag & 0xbf) | (f.flag1 & 0x40) | 0x80
                : f.flag & 0xbf
              : f.flag,
          textLineSpacingStyle: f.lspace_style ?? 0,
          textLineSpacingFactor: f.lspace_factor ?? 1,
          measurement: f.act_measurement ?? 0,
          text: expandUnicodeEscapes(f.user_text ?? ''),
          textRotation: f.text_rotation,
          ocsRotation: f.horiz_dir,
          extrusionDirection: f.extrusion,
          styleName: nameOf(f.dimstyle, 'DIMSTYLE'),
        };
        switch (o.name) {
          case 'DIMENSION_LINEAR':
          case 'DIMENSION_ALIGNED':
            out.insertionPoint = xy(f.clone_ins_pt);
            out.subDefinitionPoint1 = f.xline1_pt;
            out.subDefinitionPoint2 = f.xline2_pt;
            out.rotationAngle = o.name === 'DIMENSION_LINEAR' ? f.dim_rotation : 0;
            out.obliqueAngle = f.oblique_angle;
            break;
          case 'DIMENSION_ANG3PT':
            out.subDefinitionPoint1 = f.xline1_pt;
            out.subDefinitionPoint2 = f.xline2_pt;
            out.centerPoint = f.center_pt;
            out.arcPoint = { x: 0, y: 0, z: 0 };
            break;
          case 'DIMENSION_ANG2LN':
            out.definitionPoint = xyz(f.xline2end_pt, 0);
            out.subDefinitionPoint1 = f.xline1start_pt;
            out.subDefinitionPoint2 = f.xline2start_pt;
            out.centerPoint = f.def_pt;
            out.arcPoint = xyz(f.xline2end_pt, 0);
            ang2ln.set(hex(o.handle), {
              a1: xy(f.xline1start_pt),
              a2: xy(f.xline1end_pt),
              b1: xy(f.xline2start_pt),
              b2: xy(f.def_pt),
              arcPt: xy(f.xline2end_pt),
            });
            break;
          case 'DIMENSION_RADIUS':
          case 'DIMENSION_DIAMETER':
            out.centerPoint = f.first_arc_pt;
            out.leaderLength = f.leader_len;
            break;
          default:
            out.subDefinitionPoint1 = f.feature_location_pt;
            out.subDefinitionPoint2 = f.leader_endpt;
            break;
        }
        return out;
      }
      case 'LEADER':
        return {
          type: 'LEADER',
          ...common(o, ownerBlock),
          styleName: nameOf(f.dimstyle, 'DIMSTYLE'),
          isArrowheadEnabled: Boolean(f.arrowhead_on),
          isSpline: f.path_type > 0,
          leaderCreationFlag: f.annot_type,
          isHooklineSameDirection: f.hookline_dir > 0,
          textHeight: f.box_height ?? 0,
          textWidth: f.box_width ?? 0,
          numberOfVertices: f.points.length,
          vertices: f.points,
          normal: f.extrusion,
          horizontalDirection: f.x_direction,
        };
      case 'MULTILEADER': {
        const ctx = f.ctx;
        return {
          type: 'MULTILEADER',
          ...common(o, ownerBlock),
          arrowheadSize: f.arrow_size || ctx.arrow_size,
          textHeight: ctx.text_height,
          contentBasePosition: ctx.content_base,
          textContent:
            quirks && version < R2007
              ? legacyMisdecode(ctx.txt?.default_text ?? '')
              : expandUnicodeEscapes(ctx.txt?.default_text ?? ''),
          hasMText: Boolean(ctx.has_content_txt),
          hasBlock: Boolean(ctx.has_content_blk),
          leaderSections: (ctx.leaders as any[]).map((node) => ({
            ...(node.has_lastleaderlinepoint ? { lastLeaderLinePoint: node.lastleaderlinepoint } : {}),
            lastLeaderLinePointSet: Boolean(node.has_lastleaderlinepoint),
            ...(node.has_dogleg ? { doglegVector: node.dogleg_vector } : {}),
            doglegVectorSet: Boolean(node.has_dogleg),
            doglegLength: node.dogleg_length,
            leaderBranchIndex: node.branch_index,
            leaderLines: (node.lines as any[]).map((line) => ({ vertices: line.points, leaderLineIndex: line.line_index })),
          })),
        };
      }
      case 'TOLERANCE':
        return {
          type: 'TOLERANCE',
          ...common(o, ownerBlock),
          styleName: nameOf(f.dimstyle, 'DIMSTYLE'),
          insertionPoint: f.ins_pt,
          text: expandUnicodeEscapes(f.text_value ?? ''),
          extrusionDirection: f.extrusion,
          xAxisDirection: f.x_direction,
        };
      case 'MLINE':
        return {
          type: 'MLINE',
          ...common(o, ownerBlock),
          scale: f.scale,
          flags: f.flags,
          justification: f.justification,
          startPoint: f.base_point,
          extrusionDirection: f.extrusion,
          numberOfLines: f.num_lines,
          numberOfVertices: f.verts.length,
          vertices: (f.verts as any[]).map((v) => ({
            vertex: v.vertex,
            vertexDirection: v.vertex_direction,
            miterDirection: v.miter_direction,
          })),
        };
      case 'WIPEOUT':
      case 'IMAGE':
        return {
          type: o.name,
          ...common(o, ownerBlock),
          version: f.class_version,
          position: f.pt0,
          uPixel: f.uvec,
          vPixel: f.vvec,
          imageSize: f.image_size,
          flags: f.display_props,
          clipping: f.clipping,
          brightness: f.brightness,
          contrast: f.contrast,
          fade: f.fade,
          clippingBoundaryType: f.clip_boundary_type,
          countBoundaryPoints: f.clip_verts.length,
          clippingBoundaryPath: f.clip_verts,
          clipMode: f.clip_mode ?? 0,
        };
      case 'ACAD_TABLE':
        return {
          type: 'ACAD_TABLE',
          ...common(o, ownerBlock),
          startPoint: f.ins_pt,
          rowCount: f.num_rows,
          columnCount: f.num_cols,
          rowHeightArr: f.row_heights,
          columnWidthArr: f.col_widths,
          blockRecordHandle: hex(f.block_header),
          cells: [],
        };
      case 'VIEWPORT':
        return {
          type: 'VIEWPORT',
          ...common(o, ownerBlock),
          viewportCenter: f.center,
          width: f.width,
          height: f.height,
          status: o.entmode === 0 ? 0 : 1,
          viewportId: 0,
          displayCenter: xy(f.VIEWCTR),
          targetPoint: f.view_target ?? { x: 0, y: 0, z: 0 },
          viewHeight: f.VIEWSIZE ?? 0,
          ...(Array.isArray(f.frozen_layers) && f.frozen_layers.length > 0
            ? { frozenLayerIds: (f.frozen_layers as number[]).filter((h) => h > 0).map(hex) }
            : {}),
          statusBitFlags: f.status_flag ?? 0,
        };
      case 'ARC_DIMENSION':
        // The previous reader dropped arc-length dimensions without a trace.
        if (quirks) return null;
        return {
          type: 'ARC_DIMENSION',
          ...common(o, ownerBlock),
          centerPoint: f.center_pt,
          xline1Point: f.xline1_pt,
          xline2Point: f.xline2_pt,
          definitionPoint: f.def_pt,
          textPoint: xy(f.text_midpt),
          text: expandUnicodeEscapes(f.user_text ?? ''),
          styleName: nameOf(f.dimstyle, 'DIMSTYLE'),
        };
      default:
        return null;
    }
  };

  /** An Inventor block reference (a subclass of INSERT), reduced to the plain INSERT the importer draws. */
  const convertInventorReference = (o: DwgObject): Record<string, any> | null => {
    const f = o.f;
    const name = blockName(f.block_header);
    if (!name) return null;
    const color = o.color;
    const isTrueColor = color !== null && color.rgb > 0 && color.method === 0xc2;
    return {
      type: 'INSERT',
      name,
      layer: nameOf(o.layer, 'LAYER').trim() || '0',
      colorIndex: color ? color.index : 256,
      ...(isTrueColor ? { color: color.rgb & 0xffffff } : {}),
      insertionPoint: xyz(f.ins_pt),
      xScale: f.scale?.x || 1,
      yScale: f.scale?.y || 1,
      zScale: f.scale?.z || 1,
      rotation: f.rotation || 0,
      extrusionDirection: {
        x: f.extrusion?.x || 0,
        y: f.extrusion?.y || 0,
        z: Number.isFinite(f.extrusion?.z) ? f.extrusion.z : 1,
      },
    };
  };

  // ── Symbol tables ──────────────────────────────────────────────────────────
  const tables: Record<string, { entries: any[] }> = {
    APPID: { entries: [] },
    BLOCK_RECORD: { entries: [] },
    DIMSTYLE: { entries: [] },
    LAYER: { entries: [] },
    LTYPE: { entries: [] },
    STYLE: { entries: [] },
  };
  const entities: any[] = [];
  const viewports: any[] = [];
  let unknownEntityCount = 0;
  for (const o of objects) {
    // Entities of an application-defined class nothing here can interpret.
    if (o.isEntity && o.type >= 500 && !HANDLED_CLASSES.has(o.name)) unknownEntityCount++;
  }

  for (const o of objects) {
    if (!o.ok) continue;
    const f = o.f;
    switch (o.name) {
      case 'LAYER': {
        // R2004+ layers store an ACI colour as method 0xc3 with the index in the low byte.
        const color = f.color;
        let colorIndex = 256;
        let trueColor = 0xffffff;
        if (color.method === 0xc3) colorIndex = color.rgb & 0xff;
        else if (color.method === 0xc2) trueColor = color.rgb & 0xffffff;
        else if (color.index >= 1 && color.index <= 255) colorIndex = color.index;
        tables.LAYER.entries.push({
          handle: hex(o.handle),
          ownerHandle: hex(o.owner),
          name: expandUnicodeEscapes(f.name),
          standardFlag: f.flag,
          colorIndex,
          color: trueColor,
          lineType: nameOf(f.ltype, 'LTYPE') || 'Continuous',
          frozen: Boolean(f.frozen),
          off: Boolean(f.off),
          frozenInNew: Boolean(f.frozen_in_new),
          locked: Boolean(f.locked),
          plotFlag: version < R2000 ? 1 : f.plotflag,
          lineweight: f.linewt,
        });
        break;
      }
      case 'LTYPE':
        tables.LTYPE.entries.push({
          handle: hex(o.handle),
          ownerHandle: hex(o.owner),
          name: expandUnicodeEscapes(f.name),
          standardFlag: f.flag,
        });
        break;
      case 'APPID':
        tables.APPID.entries.push({ handle: hex(o.handle), name: expandUnicodeEscapes(f.name), standardFlag: f.flag });
        break;
      case 'STYLE': {
        const name = expandUnicodeEscapes(f.name);
        const extra: NativeStyleExtra = {
          textSize: Number(f.text_size) || 0,
          fontFile: String(f.font_file ?? '').trim(),
        };
        styleExtras.set(`H:${hex(o.handle)}`, extra);
        if (name.trim()) styleExtras.set(`N:${name.trim().toUpperCase()}`, extra);
        // The previous reader never exposed a style's extended data (TrueType family and flags).
        const xdata = quirks ? [] : convertXdata(o.eed);
        tables.STYLE.entries.push({
          handle: hex(o.handle),
          ownerHandle: hex(o.owner),
          name,
          standardFlag: f.flag,
          fixedTextHeight: 0,
          widthFactor: f.width_factor,
          obliqueAngle: f.oblique_angle,
          textGenerationFlag: f.generation,
          lastHeight: f.last_height,
          font: f.font_file,
          bigFont: f.bigfont_file,
          ...(xdata.length > 0 ? { xdata } : {}),
        });
        break;
      }
      case 'DIMSTYLE': {
        const entry: Record<string, any> = {
          handle: hex(o.handle),
          ownerHandle: hex(o.owner),
          name: expandUnicodeEscapes(f.name),
        };
        for (const key of DIMSTYLE_VARS) {
          if (f[key] !== undefined) entry[key] = f[key];
        }
        // R2000+ name the arrowhead blocks by handle; the previous reader only saw R13/R14 names.
        const arrow = (key: string): string =>
          version >= R2000 && !quirks ? blockName(f[key]) : String(f[`${key}_T`] ?? '');
        entry.DIMBLK = arrow('DIMBLK');
        entry.DIMBLK1 = arrow('DIMBLK1');
        entry.DIMBLK2 = arrow('DIMBLK2');
        tables.DIMSTYLE.entries.push(entry);
        break;
      }
      default:
        break;
    }
  }

  for (const b of blockHeaders) {
    if (!b.ok) continue;
    const name = blockName(b.handle);
    const upper = name.toUpperCase();
    const isSpace = upper === '*MODEL_SPACE' || upper.startsWith('*PAPER_SPACE');
    const converted: any[] = [];
    // The importer's established draw order puts Inventor block references last.
    const inventorRefs: any[] = [];
    for (const e of ownedBy.get(b.handle) ?? []) {
      if (e.name === 'ACIDBLOCKREFERENCE') {
        const ref = e.ok ? convertInventorReference(e) : null;
        if (ref) inventorRefs.push(ref);
        continue;
      }
      const ce = convertEntity(e, b.handle);
      if (!ce) {
        if (isSpace && OMITTED_NON2D.has(e.name)) unknownEntityCount++;
        continue;
      }
      converted.push(ce);
      if (ce.type === 'VIEWPORT') viewports.push(ce);
    }
    for (const ref of inventorRefs) converted.push(ref);
    if (isSpace) {
      for (const ce of converted) {
        if (ce.handle === undefined) continue;
        entities.push(ce);
        if (Array.isArray(ce.attribs)) for (const a of ce.attribs) entities.push(a);
      }
    }
    tables.BLOCK_RECORD.entries.push({
      handle: hex(b.handle),
      ownerHandle: hex(b.owner),
      name,
      flags: b.f.flag,
      description: expandUnicodeEscapes(b.f.description ?? ''),
      basePoint: b.f.base_pt,
      layout: b.f.layout ? hex(b.f.layout) : '',
      insertionUnits: b.f.insert_units ?? 0,
      explodability: b.f.explodable ?? 0,
      scalability: b.f.block_scaling ?? 0,
      entities: converted,
    });
  }
  // Viewport ids number the viewports of all layouts in handle order.
  viewports
    .slice()
    .sort((a, b) => parseInt(a.handle, 16) - parseInt(b.handle, 16))
    .forEach((vp, i) => {
      vp.viewportId = i + 1;
    });

  // ── Layouts ────────────────────────────────────────────────────────────────
  const layouts: any[] = [];
  for (const o of objects) {
    if (o.name !== 'LAYOUT' || !o.ok) continue;
    const f = o.f;
    const ps = f.plotsettings;
    layoutPlot.set(hex(o.handle), {
      paperWidth: Number(ps.paper_width) || 0,
      paperHeight: Number(ps.paper_height) || 0,
      plotPaperUnit: Number(ps.plot_paper_unit),
      plotRotation: Number(ps.plot_rotation_mode) || 0,
    });
    layouts.push({
      handle: hex(o.handle),
      ownerHandle: hex(o.owner),
      layoutName: expandUnicodeEscapes(f.layout_name ?? ''),
      controlFlag: f.layout_flags,
      tabOrder: f.tab_order,
      minLimit: f.LIMMIN,
      maxLimit: f.LIMMAX,
      insertionPoint: f.INSBASE,
      minExtent: f.EXTMIN,
      maxExtent: f.EXTMAX,
      paperSpaceTableId: f.block_header ? hex(f.block_header) : '',
      viewportId: f.active_viewport ? hex(f.active_viewport) : '',
    });
  }

  // ── Header ─────────────────────────────────────────────────────────────────
  const header: Record<string, any> = {};
  for (const [key, value] of Object.entries(headerVars)) {
    if (value && typeof value === 'object' && 'code' in value && 'size' in value && 'value' in value) continue;
    if (value && typeof value === 'object' && 'days' in value && 'ms' in value) header[key] = value.value;
    else header[key] = typeof value === 'string' ? expandUnicodeEscapes(value) : value;
  }
  const hv = (key: string): number => Number(headerVars[key]?.value ?? 0);
  header.DIMSTYLE = nameOf(hv('DIMSTYLE'), 'DIMSTYLE');
  header.CLAYER = nameOf(hv('CLAYER'), 'LAYER');
  header.TEXTSTYLE = nameOf(hv('TEXTSTYLE'), 'STYLE');
  header.CELTYPE = nameOf(hv('CELTYPE'), 'LTYPE');
  header.DIMTXSTY = nameOf(hv('DIMTXSTY'), 'STYLE');
  if (version >= R2000 && !quirks) {
    header.DIMBLK = blockName(hv('DIMBLK'));
    header.DIMBLK1 = blockName(hv('DIMBLK1'));
    header.DIMBLK2 = blockName(hv('DIMBLK2'));
  } else {
    header.DIMBLK = String(headerVars.DIMBLK_T ?? '');
    header.DIMBLK1 = String(headerVars.DIMBLK1_T ?? '');
    header.DIMBLK2 = String(headerVars.DIMBLK2_T ?? '');
  }
  // Variables introduced after R14 read as zero in older drawings.
  header.INSUNITS ??= 0;
  header.DIMLUNIT ??= 0;
  if (quirks) {
    // The previous reader did not expose the integer user variables.
    delete header.USERI4;
    delete header.USERI5;
  }

  return {
    database: { header, tables, objects: { LAYOUT: layouts }, entities },
    ang2ln,
    splineWeights,
    layoutPlot,
    rawText,
    styleExtras,
    unknownEntityCount,
  };
}
