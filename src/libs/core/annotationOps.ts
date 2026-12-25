import { add, dist, dot, EPS, midpoint, scale, sub } from '@geom/index';
import type { Point2D } from '@geom/index';
import { computeDimensionGeometry, getEntityGrips, makeBaseProps, newLinearDimensionAxis } from './entityOps';
import { createDefaultTextStyles } from './types';
import type { CadDocument, CadEntity, DimensionEntity, DimStyle, GdtSymbol, TextStyle, ToleranceEntity } from './types';
import {
  getLoadedEnglishSpellDictionary,
  popcount32,
  wordLetterMask,
  type EnglishSpellDictionary,
} from './spellDictionary';

export function createJoggedRadiusDim(
  doc: CadDocument,
  center: Point2D,
  rimPoint: Point2D,
  jogCenter: Point2D,
  textPos: Point2D,
): DimensionEntity {
  return {
    ...makeBaseProps(doc),
    type: 'dimension',
    dimType: 'jogged',
    p1: { ...center },
    p2: { ...rimPoint },
    jogPoint: { ...jogCenter },
    textPos: { ...textPos },
    styleName: doc.dimStyle.name,
  };
}

function dimensionNormal(dimension: DimensionEntity, doc: CadDocument): Point2D | undefined {
  if (dimension.dimType !== 'linear' && dimension.dimType !== 'aligned') return undefined;
  const { dimLineStart, dimLineEnd } = computeDimensionGeometry(dimension, doc);
  const direction = sub(dimLineEnd, dimLineStart);
  const length = Math.hypot(direction.x, direction.y);
  if (length <= EPS) return undefined;
  return { x: -direction.y / length, y: direction.x / length };
}

function moveDimensionAlong(dimension: DimensionEntity, delta: Point2D): DimensionEntity {
  // Moving an auto-oriented linear dimension can change the axis inferred from textPos.
  const linearDir = dimension.dimType === 'linear' && (!dimension.linearDir || dimension.linearDir === 'auto')
    ? Math.abs(delta.y) > Math.abs(delta.x) ? 'horizontal' : 'vertical'
    : dimension.linearDir;
  return {
    ...dimension,
    textPos: add(dimension.textPos, delta),
    ...(linearDir && { linearDir }),
    ...(dimension.breaks && { breaks: dimension.breaks.map((point) => add(point, delta)) }),
  };
}

function moveAngularDimension(dimension: DimensionEntity, radius: number, doc: CadDocument): DimensionEntity {
  const arc = computeDimensionGeometry(dimension, doc).arc;
  if (!arc || radius <= EPS || Math.abs(radius - arc.radius) <= EPS) return dimension;
  const radialPoint = (point: Point2D, distance: number) => {
    const direction = sub(point, dimension.p1);
    const length = Math.hypot(direction.x, direction.y);
    return length > EPS ? add(dimension.p1, scale(direction, distance / length)) : point;
  };
  const directionPoint = dist(dimension.textPos, dimension.p1) > EPS ? dimension.textPos : dimension.p2;
  return {
    ...dimension,
    textPos: radialPoint(directionPoint, radius),
    ...(dimension.breaks && {
      breaks: dimension.breaks.map((point) => radialPoint(point, Math.max(0, dist(point, dimension.p1) + radius - arc.radius))),
    }),
  };
}

export function spaceDimensionsEvenly(doc: CadDocument, dimIds: readonly string[], spacing: number): CadDocument {
  if (!Number.isFinite(spacing) || spacing < 0) return doc;
  const dimensionsById = new Map(doc.entities.filter((entity) => entity.type === 'dimension').map((dimension) => [dimension.id, dimension]));
  const dimensions = [...new Set(dimIds)].flatMap((id) => {
    const dimension = dimensionsById.get(id);
    return dimension ? [dimension] : [];
  });
  const base = dimensions[0];
  if (!base || dimensions.length < 2) return doc;
  const normal = dimensionNormal(base, doc);
  const baseArc = base.dimType === 'angular' ? computeDimensionGeometry(base, doc).arc : undefined;
  if (!normal && !baseArc) return doc;

  const position = (dimension: DimensionEntity): number | undefined => {
    if (normal) {
      const candidateNormal = dimensionNormal(dimension, doc);
      if (candidateNormal && Math.abs(normal.x * candidateNormal.y - normal.y * candidateNormal.x) <= 1e-6) {
        return dot(dimension.textPos, normal);
      }
    } else if (dimension.dimType === 'angular' && dist(base.p1, dimension.p1) <= 1e-6) {
      return computeDimensionGeometry(dimension, doc).arc?.radius;
    }
    return undefined;
  };
  const ordered = dimensions.flatMap((dimension) => {
    const offset = position(dimension);
    return offset === undefined ? [] : [{ dimension, offset }];
  }).sort((a, b) => a.offset - b.offset);
  const baseIndex = ordered.findIndex(({ dimension }) => dimension === base);
  const baseOffset = ordered[baseIndex].offset;
  const changed = new Map<string, DimensionEntity>();
  ordered.forEach(({ dimension, offset }, index) => {
    const target = baseOffset + (index - baseIndex) * spacing;
    const delta = target - offset;
    if (dimension === base || Math.abs(delta) <= EPS) return;
    const updated = normal ? moveDimensionAlong(dimension, scale(normal, delta)) : moveAngularDimension(dimension, target, doc);
    if (updated !== dimension) changed.set(dimension.id, updated);
  });
  return changed.size ? { ...doc, entities: doc.entities.map((entity) => changed.get(entity.id) ?? entity) } : doc;
}

function updateDimension(
  doc: CadDocument,
  dimId: string,
  update: (dimension: DimensionEntity) => DimensionEntity,
): CadDocument {
  const index = doc.entities.findIndex((entity) => entity.id === dimId && entity.type === 'dimension');
  const dimension = doc.entities[index];
  if (dimension?.type !== 'dimension') return doc;
  const updated = update(dimension);
  if (updated === dimension) return doc;
  const entities = doc.entities.slice();
  entities[index] = updated;
  return { ...doc, entities };
}

export function addDimensionBreak(doc: CadDocument, dimId: string, breakPoint: Point2D): CadDocument {
  return updateDimension(doc, dimId, (dimension) => {
    const breaks = dimension.breaks ?? [];
    if (breaks.some((point) => dist(point, breakPoint) <= EPS)) return dimension;
    return { ...dimension, breaks: [...breaks, { ...breakPoint }] };
  });
}

/**
 * The axes of the current UCS (maal-ucs-og-stabling-01): QDIM chains along its X or Y axis, as AutoCAD does.
 * Without a rotated UCS both conversions return the point unchanged, so the result is exactly as before.
 */
export function ucsAxes(doc: CadDocument): { turned: boolean; angle: number; toLocal: (p: Point2D) => Point2D; toWorld: (p: Point2D) => Point2D } {
  const raw = doc.ucs?.rotation ?? 0;
  const angle = Number.isFinite(raw) ? ((raw % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2) : 0;
  if (Math.min(angle, Math.PI * 2 - angle) <= 1e-12) return { turned: false, angle: 0, toLocal: (p) => p, toWorld: (p) => p };
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return {
    turned: true,
    angle,
    toLocal: (p) => ({ x: p.x * c + p.y * s, y: -p.x * s + p.y * c }),
    toWorld: (p) => ({ x: p.x * c - p.y * s, y: p.x * s + p.y * c }),
  };
}

export function createQuickDimensions(
  doc: CadDocument,
  entityIds: readonly string[],
  offsetDist: number,
  orientation: 'horizontal' | 'vertical',
): DimensionEntity[] {
  if (!Number.isFinite(offsetDist)) return [];
  const selected = new Set(entityIds);
  const axes = ucsAxes(doc);
  const measurementAxis = orientation === 'horizontal' ? 'x' : 'y';
  const offsetAxis = measurementAxis === 'x' ? 'y' : 'x';
  const side = offsetDist < 0 ? -1 : 1;
  // Positions are compared in the UCS; each dimension keeps the picked point in world coordinates.
  const points = doc.entities.filter((entity) => selected.has(entity.id))
    .flatMap((entity) => getEntityGrips(entity).filter((grip) => grip.kind === 'vertex' || grip.kind === 'center').map((grip) => grip.point))
    .map((world) => ({ ...axes.toLocal(world), world }))
    .sort((a, b) => a[measurementAxis] - b[measurementAxis] || side * (b[offsetAxis] - a[offsetAxis]));
  if (points.length < 2) return [];
  const unique = [points[0]];
  let edge = points[0][offsetAxis];
  for (const point of points.slice(1)) {
    if (side * point[offsetAxis] > side * edge) edge = point[offsetAxis];
    if (Math.abs(point[measurementAxis] - unique[unique.length - 1][measurementAxis]) > EPS) unique.push(point);
  }

  return unique.slice(1).map((p2, index) => {
    const p1 = unique[index];
    const textPos = axes.toWorld({ ...midpoint(p1, p2), [offsetAxis]: edge + offsetDist });
    return {
      ...makeBaseProps(doc),
      type: 'dimension',
      dimType: 'linear',
      linearDir: orientation,
      ...(axes.turned ? newLinearDimensionAxis(p1.world, p2.world, textPos, axes.angle, { axis: orientation === 'horizontal' ? 'H' : 'V' }) : {}),
      p1: { x: p1.world.x, y: p1.world.y },
      p2: { x: p2.world.x, y: p2.world.y },
      textPos,
      styleName: doc.dimStyle.name,
    };
  });
}

export function setDimensionInspection(doc: CadDocument, dimId: string, inspection: DimensionEntity['inspection']): CadDocument {
  return updateDimension(doc, dimId, (dimension) => ({ ...dimension, inspection: inspection && { ...inspection } }));
}

export const GDT_SYMBOL_CHAR: Record<GdtSymbol, string> = {
  position: '⌖',
  perpendicularity: '⊥',
  parallelism: '∥',
  concentricity: '◎',
  flatness: '⏥',
  straightness: '⏤',
  circularity: '○',
  cylindricity: '⌭',
  profileLine: '⌒',
  profileSurface: '⌓',
  angularity: '∠',
  runout: '↗',
  totalRunout: '⌰',
  symmetry: '⌯',
};

export function createToleranceEntity(
  doc: CadDocument,
  opts: Omit<ToleranceEntity, 'id' | 'type' | 'layer' | 'color' | 'linetype' | 'lineweight' | 'ltscale'>,
): ToleranceEntity {
  return { ...makeBaseProps(doc), ...opts, type: 'tolerance', position: { ...opts.position } };
}

function upsertStyle<T extends { name: string }>(styles: T[], style: T): { styles: T[]; saved: T } {
  const existing = styles.find((item) => item.name.toLowerCase() === style.name.toLowerCase());
  const saved = { ...style, name: existing?.name ?? style.name };
  return { styles: existing ? styles.map((item) => item === existing ? saved : item) : [...styles, saved], saved };
}

export function applyTextStyleToDoc(doc: CadDocument, style: TextStyle, setCurrent = false): CadDocument {
  const { styles, saved } = upsertStyle(doc.textStyles ?? createDefaultTextStyles(), style);
  return { ...doc, textStyles: styles, currentTextStyle: setCurrent ? saved.name : doc.currentTextStyle };
}

export function upsertDimStyle(doc: CadDocument, style: DimStyle, setCurrent = false): CadDocument {
  const { styles, saved } = upsertStyle(doc.dimStyles ?? [doc.dimStyle], style);
  const isCurrent = doc.dimStyle.name.toLowerCase() === saved.name.toLowerCase();
  return { ...doc, dimStyles: styles, dimStyle: setCurrent || isCurrent ? saved : doc.dimStyle };
}

/** A new current style applies to new dimensions. Keep legacy dimensions on their previous style. */
export function setCurrentDimStyle(doc: CadDocument, style: DimStyle): CadDocument {
  const previous = doc.dimStyle;
  const library = doc.dimStyles ?? [];
  const names = new Set(library.map((item) => item.name));
  const usesFallback = (entity: CadEntity) => entity.type === 'dimension' && !names.has(entity.styleName ?? '');
  const previousKey = previous.name.toLowerCase();
  const sameName = style.name.toLowerCase() === previousKey;
  const legacyEntities = doc.entities.some(usesFallback);
  const legacyLayouts = doc.layouts.filter((layout) => layout.paperEntities?.some(usesFallback));
  const legacyBlocks = Object.entries(doc.blocks).filter(([, block]) => block.entities.some(usesFallback));
  if ((!legacyEntities && !legacyLayouts.length && !legacyBlocks.length) || (sameName && sameDimStyleDefinition(previous, style))) {
    return upsertDimStyle(doc, style, true);
  }

  const savedPrevious = library.find((item) => item.name.toLowerCase() === previousKey);
  let preservedName = savedPrevious?.name ?? previous.name;
  let base = doc;
  if (sameName || (savedPrevious && !sameDimStyleDefinition(savedPrevious, previous))) {
    // A named style can have a different definition from the active fallback with the same name.
    // Keep the named style intact and give the fallback its own library entry before switching.
    const reserved = new Set([...library.map((item) => item.name.toLowerCase()), style.name.toLowerCase()]);
    preservedName = `${previous.name}-previous`;
    for (let suffix = 2; reserved.has(preservedName.toLowerCase()); suffix++) {
      preservedName = `${previous.name}-previous-${suffix}`;
    }
    base = upsertDimStyle(doc, { ...previous, name: preservedName });
  } else if (!savedPrevious) {
    base = upsertDimStyle(doc, previous);
  }
  const preserveFallback = (entities: CadEntity[]): CadEntity[] => entities.map((entity) =>
    entity.type === 'dimension' && usesFallback(entity)
      ? { ...entity, styleName: preservedName }
      : entity);
  const entities = legacyEntities ? preserveFallback(doc.entities) : doc.entities;
  const layouts = legacyLayouts.length ? doc.layouts.map((layout) =>
    layout.paperEntities && legacyLayouts.includes(layout)
      ? { ...layout, paperEntities: preserveFallback(layout.paperEntities) }
      : layout) : doc.layouts;
  const blocks = legacyBlocks.length ? { ...doc.blocks } : doc.blocks;
  for (const [key, block] of legacyBlocks) {
    blocks[key] = { ...block, entities: preserveFallback(block.entities) };
  }
  return upsertDimStyle({ ...base, entities, layouts, blocks }, style, true);
}

function sameDimStyleDefinition(first: DimStyle, second: DimStyle): boolean {
  const keys = new Set([...Object.keys(first), ...Object.keys(second)] as Array<keyof DimStyle>);
  return [...keys].every((key) => key === 'name' || first[key] === second[key]);
}

export function getAnnotativeScaleFactor(doc: CadDocument, entity: CadEntity): number {
  let annotative = entity.annotative;
  if (annotative === undefined && entity.type === 'dimension') {
    const name = entity.styleName?.toLowerCase();
    const style = name ? doc.dimStyles?.find((item) => item.name.toLowerCase() === name) : undefined;
    annotative = (style ?? doc.dimStyle).annotative;
  }
  const factor = doc.settings.annotativeScale ?? 1;
  return annotative && Number.isFinite(factor) && factor > 0 ? factor : 1;
}

export function alignMultileaders(doc: CadDocument, leaderIds: readonly string[], alignX: number): CadDocument {
  if (!Number.isFinite(alignX)) return doc;
  const ids = new Set(leaderIds);
  let changed = false;
  const entities = doc.entities.map((entity) => {
    if (entity.type !== 'leader' || !ids.has(entity.id) || entity.points.length < 2) return entity;
    const dx = alignX - entity.points[entity.points.length - 1].x;
    if (dx === 0) return entity;
    changed = true;
    const moveLanding = (points: Point2D[]) => points.map((point, index) => (
      index > 0 && index >= points.length - 2 ? { x: point.x + dx, y: point.y } : point
    ));
    return {
      ...entity,
      points: moveLanding(entity.points),
      ...(entity.extraLeaders && { extraLeaders: entity.extraLeaders.map(moveLanding) }),
    };
  });
  return changed ? { ...doc, entities } : doc;
}

export interface SpellIssue {
  entityId: string;
  word: string;
  context: string;
  suggestions: string[];
}

/**
 * Compact core English words + contractions kept inline as an offline fallback when
 * the lazy-loaded 60,388-word 12Dicts English dictionary (`public/dictionaries/en-12dicts-2of4brif.txt`)
 * has not yet been fetched, and for English contractions (which 2of4brif omits).
 */
const ENGLISH_CORE_WORDS = `
  a about above across add added after again against all allow allowed along already also always am amount an and another any are area
  around as at away back be because been before being below beside between beyond both bottom bring build building built but by
  can cannot carry case change check checked close closed common complete connect connected contact contains continue correct count cover
  current cut date day define detail did different do does done down draw drawing drawn due during each edge either end enough entire equal
  every example except existing external face far fast field file fill final finish first fixed flat floor follow following for form found
  four from front full further get give given good great ground group half has have having here high hold home horizontal how i if in include
  included inside install installed into is it its join joined keep kind know label large last later layout lead leader left length less level
  light like line list little local long look lower make mark match material may measure meets middle might more most move must name near
  need new next no none normal not note now number of off often on once one only open opening or order other our out outer outside over own
  part pass past path per plan place point position possible prefer press previous print project provide provided put read ready receive
  record refer reference relative remain remove removed repeat replace report required return review right rise round rule run same save
  say scale second see select selected send set several shall sheet short should show shown side since small so some standard start step
  still stop such sure system take test than that the their them then there these they thing this those three through time title to together
  too top total touch track true turn two under unit until up upon use used using value verify very view visible want was way we well were
  what when where which while white whole will with within without work working would write written year yes yet you your
  according approved approval available avoid brushed careful clean clear carefully construction drawings engineering history main
  manufacturer manufactures manufacturing powder specified specify specification specifications coordinate coordinates document electrical
  engineer general maintain maintenance mechanical minimum maximum nominal observe option original owner permission procedure schedule
  section service technical typical unless warning design studio meeting room archive lab laboratory double glazed single office kitchen
  bath bathroom bedroom living dining entry lobby hall hallway corridor closet storage utility garage porch veranda author units summary
  notes qty quantity item north south east west aluminum aluminium glass swing sliding flange circle
`;

const ENGLISH_CONTRACTIONS = `
  all's aren't can't couldn't didn't doesn't don't hadn't hasn't haven't he'd he'll he's here's how's i'd i'll i'm i've isn't it's
  let's mustn't shan't she'd she'll she's shouldn't that's there's they'd they'll they're they've wasn't we'd we'll we're we've
  weren't what's where's who's won't wouldn't you'd you'll you're you've
`;

const CAD_WORDS = `
  aci access acrylic adapter adjustable adjacent air align aligned alignment alloy anchor anchorage angle angular angularity annotation annotative
  anodize anodized anodizing aperture arc arch architectural architecture array assembly asphalt axis axes axonometric backing balcony band
  barcode barcodes base baseline basement batten bearing bearings beam bevel beveled bevelled bill bit blade blemish block bolt bolted bolting
  bolts bore bored boring boundary brace bracket brackets brass braze brazed brazing brake brick bronze bulkhead butt cabinet cable cad callout
  callouts cam canopy cantilever cantilevered cap carburize carburized carburizing casing cast casting catwalk ceiling cell cement center
  centerline centerlines centre centreline chamfer chamfered chamfering chamfers channel chase circuit circular circularity clamp clamped
  clamping clearcoat clearance clip clockwise cnc coarse coat coated coating collar column composite concrete concentric concentricity conduit
  connector constrained constraint contour control copper corner corners corrosion counterbore counterbored countersink countersunk
  counterclockwise coupling cross curvature cylinder cylindrical cylindricity damper datasheet datasheets datum datums deburr deburred
  deburring deck deflection degrease degreased degreasing depth diagonal diameter diametrical dimension dimensional dimensioning dimensions
  direction displacement distance door dovetail dowel draft drain drill drilled drilling duct drywall dwg dxf dynamic eccentric ejector ejectors
  elevation ellipse elliptical embed enclosure endpoint engrave engraved engraving equipment escape etch etched etching expansion extension
  extrusion facade fabrication fasten fastened fastener fasteners fastening felt fiber fibre fillet filleted filleting fillets finish finished
  flange flanged flanges flashing flatness flex floorplan flow fold folded folding footing foundation frame framing freeze friction frontgage
  fulcrum fuse galvanize galvanized galvanizing gap gasket gaskets gauge gdt gear geometry girder glazing granite grease grid grind grinding
  groove grout gusset gypsum handrail hanger hatch header heat heating hex hexagon hidden hinge hoist hole holes hollow housing hydraulic
  insulation insert intersection inverter invert iron isometric jamb joist joint junction keyway knurl knurled knurling laminate landing lasso
  latch latitude layer lean ledger lever lift limit lintel lining linear linetype lineweight lip load loadbearing locating locked locknut
  longitudinal loop louver lug machine machined machining manifold markup masonry mating matrix mdf measure mesh meter metre metric midpoint
  mill milled millimeter millimetre milling miter mitered mitre mitred model molding moulding mortise motor mount mounted mounting mullion
  neutral nitride nitrided nitriding notch notched nozzle npt nut nuts offset ordinate orientation osnap orthogonal ortho orthographic outlet
  overlap paint painted painting panel parallel parallelism parapet patio pattern pedestal perimeter perpendicular perpendicularity pier pile
  pin pitch pivot plasma plate plated plates plenum plinth plug plumbing plywood pneumatic pocket polar polymer polygon polyethylene polyline
  polish polished polishing position positional post pour powdercoat powdercoated precast precision pressure primer profile projection pulley
  pump quadrant radius railing ramp ream reamed reaming recess recessed rectangular reducer rebar relief reinforcement render resistor
  retaining retardant reveal revision rib ribbed ridge riser rivet riveted riveting rod roof roofing rotation roughness router routing rubber
  runout saddle safety sanitary sash schematic screw screws seal sealant seam setback section sectional segment seismic shaft shim siding
  sill sketch slab sleeve slip slot slotted snap socket soffit solder soldered soldering spacer spacers bushing bushings span spec spline
  spool sprocket square stainless stair staircase stairwell standard steel stock straight straightness strap stringer structure structural
  stud subassembly substrate surface symmetry tab table tack tangent tank tap tapped tapping taper tapered template tenon terminal termination
  terrace thaw thickness thread threaded throughhole threshold tile timber tolerance tolerances tongue torque torsion tracking transformer
  transverse tread trench trim truss tube tubing turn turned turning undercut undersize unsupported urethane valve vapor vapour vector vent
  ventilation vertical viewport vinyl wall walls washer washers waterproof weatherstrip web weld welded welding weldment weldments width
  window wire wiring wood xref zinc zincplated blackoxide passivate passivated passivating sandblast sandblasted sandblasting bend bending
  form formed forming stamp stamped stamping cut cutting laser thru free2dcad desk2d
  ansi asme astm bim bom bs cad cfm cl dim din dia elec eps ffl grp hvac id iec ip iso ksi lw max mech min mpa nema od pdf pe pem pex psi pvc
  rev rms roi rpm sch sds sld svg ucs ul un unf unc upd uv wcs wip wll mm cm km ft in lbs lb kg hz kw ac dc xy xyz typ npt fov rcp dwgs
`;

/** Common Danish drawing and workshop words (used for Danish workshop labels and compounds such as FLANGEPLADE). */
const DANISH_WORDS = `
  af alle allerede altid andet andre antal arbejde ark bag bagside bemærk bemærkning beskrivelse bestykning blad bolt bolte boring
  boringer brug bruges bund bøjning dato del dele denne der det detalje detaljer dimension dimensioner disse dybde efter eller emne en end er et
  fase fasen faset fra fri flange flanger forside før færdig gevind godkendt grat afgrat afgrates afgratet gælder hjørne hjørner
  hul huller højde i ikke ind inden indvendig kant kanter kontrol kontrolleret kontrolmål konstruktør kunde længde maks mat materiale
  med mellem min mod montage montering møtrik møtrikker navn note noter nr og om omkring op over overflade overflader pakning
  plade plader position positioner pos projekt pumpe radius rev revision rustfri set side sider sidst skal skala skive skiver skrue
  skruer snit som stk stykliste stykke stål svejs svejses svejsning svejsninger tegnet tegning tegninger tegningsnummer til tolerance
  tolerancer tryk tykkelse udvendig uden under vægt vinkel værksted ø
`;

export const CUSTOM_SPELL_DICT_STORAGE_KEY = 'desk2d_spell_custom_dict_v1';

interface SpellStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function defaultSpellStorage(): SpellStorageLike | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
  } catch {
    // Ignore restricted storage contexts
  }
  return null;
}

export function loadCustomSpellDictionary(storage: SpellStorageLike | null = defaultSpellStorage()): string[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(CUSTOM_SPELL_DICT_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: string[] = [];
    const seen = new Set<string>();
    for (const item of parsed) {
      if (typeof item !== 'string') continue;
      const w = normalizeWord(item.trim());
      if (w.length >= 2 && !seen.has(w)) {
        seen.add(w);
        out.push(w);
      }
    }
    return out;
  } catch {
    return [];
  }
}

export function saveCustomSpellDictionary(words: readonly string[], storage: SpellStorageLike | null = defaultSpellStorage()): string[] {
  const seen = new Set<string>();
  const clean: string[] = [];
  for (const item of words) {
    const w = normalizeWord(item.trim());
    if (w.length >= 2 && !seen.has(w)) {
      seen.add(w);
      clean.push(w);
    }
  }
  if (storage) {
    try {
      storage.setItem(CUSTOM_SPELL_DICT_STORAGE_KEY, JSON.stringify(clean));
    } catch {
      // Ignore quota errors
    }
  }
  return clean;
}

export function addCustomSpellWord(word: string, storage: SpellStorageLike | null = defaultSpellStorage()): string[] {
  const current = loadCustomSpellDictionary(storage);
  return saveCustomSpellDictionary([...current, word], storage);
}

export function removeCustomSpellWord(word: string, storage: SpellStorageLike | null = defaultSpellStorage()): string[] {
  const target = normalizeWord(word.trim());
  const current = loadCustomSpellDictionary(storage);
  return saveCustomSpellDictionary(current.filter((w) => w !== target), storage);
}

const ENGLISH_CORE_SET = new Set(ENGLISH_CORE_WORDS.trim().split(/\s+/));
const CONTRACTION_SET = new Set(ENGLISH_CONTRACTIONS.trim().split(/\s+/));
const CAD_WORD_SET = new Set(CAD_WORDS.trim().split(/\s+/));
const DANISH_WORD_SET = new Set(DANISH_WORDS.trim().split(/\s+/));

/** Built-in English + CAD words (used when the lazy 60k dictionary is unavailable, and for ranking priority). */
const BUILTIN_ENGLISH_AND_CAD = new Set<string>([...ENGLISH_CORE_SET, ...CONTRACTION_SET, ...CAD_WORD_SET]);
const CAD_AND_CORE_INDEX: ReadonlyArray<{ word: string; mask: number }> = [...BUILTIN_ENGLISH_AND_CAD].map((word) => ({
  word,
  mask: wordLetterMask(word),
}));

function normalizeWord(word: string): string {
  return word.toLowerCase().replace(/’/g, "'");
}

function isDanishOrCadCompound(word: string): boolean {
  // Danish (and German-style) workshop compounds: FLANGEPLADE = FLANGE + PLADE, optionally joined by -s- or -e-.
  // Only Danish + CAD stems participate so missing English spaces ("WITHTHE") are never accepted.
  if (word.length < 7) return false;
  for (let i = 3; i <= word.length - 4; i++) {
    const head = word.slice(0, i);
    const tail = word.slice(i);
    const tailKnown = DANISH_WORD_SET.has(tail) || CAD_WORD_SET.has(tail);
    if (!tailKnown) continue;
    const headDirect = DANISH_WORD_SET.has(head) || CAD_WORD_SET.has(head);
    const headJoined =
      /[se]$/.test(head) &&
      (DANISH_WORD_SET.has(head.slice(0, -1)) || CAD_WORD_SET.has(head.slice(0, -1)));
    if (headDirect || headJoined) return true;
  }
  return false;
}

function isKnownWord(
  word: string,
  englishDict: EnglishSpellDictionary | null,
  customSet: ReadonlySet<string>,
): boolean {
  if (englishDict?.words.has(word)) return true;
  if (BUILTIN_ENGLISH_AND_CAD.has(word)) return true;
  if (customSet.has(word)) return true;
  if (DANISH_WORD_SET.has(word)) return true;
  // Possessive 's (e.g. "manufacturer's", "owner's")
  if (word.length > 3 && word.endsWith("'s")) {
    const stem = word.slice(0, -2);
    if (englishDict?.words.has(stem) || BUILTIN_ENGLISH_AND_CAD.has(stem) || customSet.has(stem)) {
      return true;
    }
  }
  if (isDanishOrCadCompound(word)) return true;
  return false;
}

function editDistance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 2) return Infinity;
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  let beforePrevious: number[] = [];
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + Number(a[i - 1] !== b[j - 1]));
      // Swapped neighbours ("egdes" → "edges") count as one edit (Damerau).
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        current[j] = Math.min(current[j], (beforePrevious[j - 2] ?? Infinity) + 1);
      }
      best = Math.min(best, current[j]);
    }
    if (best > 2) return Infinity;
    beforePrevious = previous;
    previous = current;
  }
  return previous[b.length];
}

const ASCII_ALPHABET = 'abcdefghijklmnopqrstuvwxyz';

/** Fast O(L * 26) Damerau-Levenshtein distance-1 candidate lookup against loaded English + CAD + custom sets. */
function findEdit1Candidates(
  word: string,
  englishDict: EnglishSpellDictionary | null,
  customSet: ReadonlySet<string>,
): Set<string> {
  const hits = new Set<string>();
  const hasWord = (c: string) =>
    Boolean(englishDict?.words.has(c)) || BUILTIN_ENGLISH_AND_CAD.has(c) || customSet.has(c);

  const len = word.length;
  // Deletes
  for (let i = 0; i < len; i++) {
    const c = word.slice(0, i) + word.slice(i + 1);
    if (c.length >= 2 && hasWord(c)) hits.add(c);
  }
  // Adjacent transpositions
  for (let i = 0; i < len - 1; i++) {
    if (word[i] === word[i + 1]) continue;
    const c = word.slice(0, i) + word[i + 1] + word[i] + word.slice(i + 2);
    if (hasWord(c)) hits.add(c);
  }
  // Single-character replacements
  for (let i = 0; i < len; i++) {
    const pre = word.slice(0, i);
    const suf = word.slice(i + 1);
    for (let k = 0; k < 26; k++) {
      const ch = ASCII_ALPHABET[k];
      if (ch === word[i]) continue;
      const c = pre + ch + suf;
      if (hasWord(c)) hits.add(c);
    }
  }
  // Single-character insertions
  for (let i = 0; i <= len; i++) {
    const pre = word.slice(0, i);
    const suf = word.slice(i);
    for (let k = 0; k < 26; k++) {
      const c = pre + ASCII_ALPHABET[k] + suf;
      if (hasWord(c)) hits.add(c);
    }
  }
  return hits;
}

function findSuggestions(
  normalized: string,
  englishDict: EnglishSpellDictionary | null,
  customSet: ReadonlySet<string>,
): string[] {
  const scored: Array<{ candidate: string; distance: number }> = [];
  const seen = new Set<string>();

  // 1. Exact Damerau distance-1 candidates (blazing fast)
  const d1 = findEdit1Candidates(normalized, englishDict, customSet);
  for (const candidate of d1) {
    seen.add(candidate);
    scored.push({ candidate, distance: 1 });
  }

  // 2. Distance-2 candidates when word length > 3 (via length-bucketed 26-bit mask prefilter)
  if (normalized.length > 3 && scored.length < 6) {
    const mask = wordLetterMask(normalized);
    const minLen = Math.max(2, normalized.length - 2);
    const maxLen = normalized.length + 2;

    if (englishDict) {
      for (let len = minLen; len <= maxLen; len++) {
        const bucket = englishDict.byLength.get(len);
        if (!bucket) continue;
        const { words, masks } = bucket;
        for (let i = 0; i < words.length; i++) {
          if (popcount32(mask ^ masks[i]) > 4) continue;
          const candidate = words[i];
          if (seen.has(candidate)) continue;
          const distance = editDistance(normalized, candidate);
          if (distance <= 2) {
            seen.add(candidate);
            scored.push({ candidate, distance });
          }
        }
      }
    }

    for (let i = 0; i < CAD_AND_CORE_INDEX.length; i++) {
      const item = CAD_AND_CORE_INDEX[i];
      if (item.word.length < minLen || item.word.length > maxLen) continue;
      if (popcount32(mask ^ item.mask) > 4) continue;
      if (seen.has(item.word)) continue;
      const distance = editDistance(normalized, item.word);
      if (distance <= 2) {
        seen.add(item.word);
        scored.push({ candidate: item.word, distance });
      }
    }

    for (const candidate of customSet) {
      if (candidate.length < minLen || candidate.length > maxLen || seen.has(candidate)) continue;
      const distance = editDistance(normalized, candidate);
      if (distance <= 2) {
        seen.add(candidate);
        scored.push({ candidate, distance });
      }
    }
  }

  return scored
    .sort((a, b) =>
      a.distance - b.distance ||
      Number(b.candidate[0] === normalized[0]) - Number(a.candidate[0] === normalized[0]) ||
      Number(!BUILTIN_ENGLISH_AND_CAD.has(a.candidate)) - Number(!BUILTIN_ENGLISH_AND_CAD.has(b.candidate)) ||
      a.candidate.localeCompare(b.candidate),
    )
    .slice(0, 6)
    .map(({ candidate }) => candidate);
}

function applyWordCase(suggestion: string, original: string): string {
  if (original === original.toUpperCase()) return suggestion.toUpperCase();
  if (original[0] === original[0].toUpperCase() && original.slice(1) === original.slice(1).toLowerCase()) {
    return suggestion[0].toUpperCase() + suggestion.slice(1);
  }
  return suggestion;
}

function textForSpelling(entity: CadEntity): string[] {
  switch (entity.type) {
    case 'text':
    case 'mtext':
    case 'arctext':
    case 'leader':
      return [entity.text];
    case 'dimension':
      return [entity.textOverride ?? '', entity.inspection?.label ?? ''];
    case 'insert':
      return Object.values(entity.attributes ?? {});
    default:
      return [];
  }
}

export function spellCheckDocument(
  doc: CadDocument,
  customWords: readonly string[] = [],
  englishDict: EnglishSpellDictionary | null = getLoadedEnglishSpellDictionary(),
): SpellIssue[] {
  const customSet = new Set<string>();
  for (const input of customWords) {
    const word = normalizeWord(input.trim());
    if (word) customSet.add(word);
  }
  const issues: SpellIssue[] = [];
  const suggestions = new Map<string, string[]>();
  for (const entity of doc.entities) {
    // Field text (file name, date …) is generated, not typed: never flag it.
    if ((entity.type === 'text' || entity.type === 'mtext') && entity.fieldExpr) continue;
    for (const text of textForSpelling(entity)) {
      const unformatted = text.replace(/%<[\s\S]*?>%|\\[ACcFfHhQqTtWw][^;]*;|%%[cdop]|\\[LlOoKk~{}]/gi, ' ');
      for (const context of unformatted.split(/\r?\n|\\P/)) {
        const tokens = context.matchAll(/(?<![\p{L}\p{N}_])[\p{L}]+(?:['’][\p{L}]+)*(?![\p{L}\p{N}_])/gu);
        for (const [word] of tokens) {
          const normalized = normalizeWord(word);
          // Single letters (P in "P-1", A/B datums) and position marks are labels, not words.
          if (normalized.length < 2) continue;
          if (isKnownWord(normalized, englishDict, customSet)) continue;
          let matches = suggestions.get(normalized);
          if (!matches) {
            matches = findSuggestions(normalized, englishDict, customSet);
            suggestions.set(normalized, matches);
          }
          issues.push({ entityId: entity.id, word, context, suggestions: matches.map((candidate) => applyWordCase(candidate, word)) });
        }
      }
    }
  }
  return issues;
}
