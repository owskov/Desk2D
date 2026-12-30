import { siteSymbols } from './siteSymbols';
import { tradeSymbols } from './tradeSymbols';
import { tUi, type AppLanguage } from './i18n';
import { surfaceScale } from './surfaceFinish';
import { Point2D, pt } from '@geom/index';
import type {
  BlockConnectionPin,
  BlockDefinition,
  CadDocument,
  CadUnit,
  CadEntity,
  InsertEntity,
  LinetypeName,
} from './types';
import { attributeDefaultValues, makeBaseProps } from './entityOps';
import { STANDARD_SYMBOL_LIBRARY, type SymbolLibraryItem } from './symbolLibrary';

export type ExpandedSymbolCategory =
  | 'Site'
  | 'Architectural'
  | 'Interior'
  | 'Plumbing'
  | 'Mechanical'
  | 'Electrical'
  | 'HVAC'
  | 'Annotation'
  | 'Custom';

export interface ExpandedSymbolItem {
  id: string;
  category: ExpandedSymbolCategory;
  name: string;
  tags: string[];
  description: string;
  block: BlockDefinition;
  /**
   * Real-world unit the symbol geometry is drawn in (architectural plan symbols in cm, schematic /
   * mechanical symbols in mm). `undefined` = drawing units (custom folder blocks are placed 1:1).
   */
  nativeUnit?: CadUnit;
}

const MM_PER_UNIT: Record<CadUnit, number> = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 };

/** Millimetres per one drawing unit. */
export function mmPerUnit(unit: CadUnit | undefined): number {
  return unit ? MM_PER_UNIT[unit] ?? 1 : 1;
}

/** Plan symbols that sit in the Electrical / Plumbing category but are drawn at real plan size in cm. */
const CM_PLAN_SYMBOL_IDS = new Set(['OUTLET-DUPLEX', 'SWITCH-SINGLE', 'LIGHT-CEILING', 'ELEC-SMOKE-ALARM']);
/** Schematic (P&ID) symbols in the Plumbing category, drawn in mm like electrical schematics. */
const MM_SCHEMATIC_SYMBOL_IDS = new Set(['PLUMB-VALVE-GATE', 'PLUMB-PUMP']);

/** Resolve the real-world unit a built-in symbol is drawn in. */
export function resolveSymbolNativeUnit(id: string, category: ExpandedSymbolCategory): CadUnit | undefined {
  if (CM_PLAN_SYMBOL_IDS.has(id)) return 'cm';
  if (id.startsWith('PIPE-') || MM_SCHEMATIC_SYMBOL_IDS.has(id)) return 'mm';
  switch (category) {
    case 'Site': return ['NORTH-ARROW', 'SITE-NORTH', 'SITE-BAR'].includes(id) ? 'mm' : 'm';
    case 'Architectural':
    case 'Interior':
    case 'Plumbing':
    case 'HVAC':
      return 'cm';
    case 'Mechanical':
    case 'Electrical':
    case 'Annotation':
      return 'mm';
    default:
      return undefined;
  }
}

/**
 * Scale factor that places a symbol drawn in `nativeUnit` at true real-world size in a drawing
 * whose units are `docUnit` (e.g. a 90 cm door in a mm drawing -> scale 10 -> 900 mm).
 */
export function symbolUnitScale(nativeUnit: CadUnit | undefined, docUnit: CadUnit | undefined): number {
  if (!nativeUnit) return 1;
  const f = mmPerUnit(nativeUnit) / mmPerUnit(docUnit);
  return Number.isFinite(f) && f > 0 ? Number(f.toPrecision(10)) : 1;
}

/**
 * The scale INSERT proposes for a block in a drawing with `docUnit` (indsaet-tommer-rest-01): the unit scale of a
 * block drawn in its own unit (a standard part or symbol in mm), else 1 as before.
 */
export function blockInsertScale(block: Pick<BlockDefinition, 'units'> | undefined, docUnit: CadUnit): number {
  return block?.units && block.units !== docUnit ? symbolUnitScale(block.units, docUnit) : 1;
}

/**
 * The one scale every copy of `blockName` in the drawing has (same X and Y), or undefined when there is no copy or
 * the copies differ. INSERT names it for a block that does not say its unit: a fact, not a guess from its size.
 */
export function sharedCopyScale(entities: readonly CadEntity[], blockName: string): number | undefined {
  let found: number | undefined;
  const same = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(Math.abs(a), Math.abs(b));
  for (const e of entities) {
    if (e.type !== 'insert' || e.blockName !== blockName) continue;
    const s = Math.abs(e.scaleX);
    if (!(s > 0) || !same(s, Math.abs(e.scaleY)) || (found !== undefined && !same(s, found))) return undefined;
    found ??= s;
  }
  return found;
}

const SIZE_IN_NAME_RE = /\s*\(((?:Ø)?\d+(?:[.,]\d+)?(?:\s*[×x/]\s*(?:Ø)?\d+(?:[.,]\d+)?)*)\)\s*/;

/** Split "Single Swing Door (90)" into a clean display name and its nominal size token ("90"). */
export function splitSymbolNameAndSize(name: string): { title: string; nominal: string | null } {
  const m = SIZE_IN_NAME_RE.exec(name);
  if (!m) return { title: name, nominal: null };
  const title = `${name.slice(0, m.index)} ${name.slice(m.index + m[0].length)}`.replace(/\s+/g, ' ').trim();
  return { title: title || name, nominal: m[1].replace(/\s*([×x/])\s*/g, (_, sep: string) => (sep === '/' ? '/' : ' × ')) };
}

function roundFor(unit: CadUnit, v: number): number {
  const digits = unit === 'm' || unit === 'ft' ? 3 : unit === 'in' || unit === 'cm' ? 1 : 0;
  return Number(v.toFixed(digits));
}

function scaleSizeToken(txt: string, factor: number, unit: CadUnit): string {
  return txt.replace(/\d+(?:[.,]\d+)?/g, (n) => String(roundFor(unit, Number(n.replace(',', '.')) * factor)));
}

/**
 * Human-readable real-world size of a symbol, e.g. `{ real: "90 cm", inDrawing: "900 mm" }` for a
 * 90 cm door in a mm drawing. `inDrawing` is null when the drawing already uses the symbol's unit.
 */
export function describeSymbolSize(
  item: Pick<ExpandedSymbolItem, 'name' | 'block' | 'nativeUnit'>,
  docUnit: CadUnit,
  sizeFactor = 1,
): { real: string; inDrawing: string | null } {
  const b = computeBlockLocalBounds(item.block);
  const native = item.nativeUnit ?? docUnit;
  const f = Number.isFinite(sizeFactor) && sizeFactor > 0 ? sizeFactor : 1;
  const nominal =
    splitSymbolNameAndSize(item.name).nominal ??
    `${roundFor(native, Number.isFinite(b.width) ? b.width : 0)} × ${roundFor(native, Number.isFinite(b.height) ? b.height : 0)}`;
  const real = `${scaleSizeToken(nominal, f, native)} ${native}`;
  const inDrawing =
    native === docUnit ? null : `${scaleSizeToken(nominal, f * symbolUnitScale(native, docUnit), docUnit)} ${docUnit}`;
  return { real, inDrawing };
}

function base(id: string, idx: number, linetype: LinetypeName = 'BYLAYER') {
  return {
    id: `v4sym_${id}_${idx}`,
    layer: '0',
    color: 'BYBLOCK' as const,
    linetype,
    lineweight: -1,
    ltscale: 1,
    visible: true,
  };
}

function rectEnt(id: string, idx: number, x: number, y: number, w: number, h: number): CadEntity {
  return {
    ...base(id, idx),
    type: 'polyline',
    closed: true,
    vertices: [
      { x, y },
      { x: x + w, y },
      { x: x + w, y: y + h },
      { x, y: y + h },
    ],
  };
}

function lineEnt(id: string, idx: number, x1: number, y1: number, x2: number, y2: number, lt: LinetypeName = 'BYLAYER'): CadEntity {
  return { ...base(id, idx, lt), type: 'line', p1: pt(x1, y1), p2: pt(x2, y2) };
}

function circleEnt(id: string, idx: number, cx: number, cy: number, r: number): CadEntity {
  return { ...base(id, idx), type: 'circle', center: pt(cx, cy), radius: r };
}

function arcEnt(id: string, idx: number, cx: number, cy: number, r: number, a0: number, a1: number): CadEntity {
  return { ...base(id, idx), type: 'arc', center: pt(cx, cy), radius: r, startAngle: a0, endAngle: a1 };
}

function textEnt(id: string, idx: number, x: number, y: number, text: string, height = 5): CadEntity {
  return { ...base(id, idx), type: 'text', position: pt(x, y), text, height, rotation: 0, align: 'center' };
}

function makeSym(
  id: string,
  category: ExpandedSymbolCategory,
  name: string,
  tags: string[],
  description: string,
  entities: CadEntity[],
  extra?: Partial<BlockDefinition>,
): ExpandedSymbolItem {
  return {
    id,
    category,
    name,
    tags,
    description,
    block: {
      name: id,
      basePoint: pt(0, 0),
      description,
      entities,
      ...extra,
    },
  };
}

function pin(id: string, name: string, x: number, y: number, direction: BlockConnectionPin['direction']): BlockConnectionPin {
  return { id, name, position: pt(x, y), direction };
}

// Linked poles are one device (one insert and TAG), with an independent pair of pins per pole.
function powerDevice(kind: 'CONTACTOR' | 'BREAKER-3P' | 'THERMAL-RELAY' | 'RCD' | 'RCBO' | 'MAIN-SWITCH',
  name: string, tags: string[], description: string): ExpandedSymbolItem {
  const residual = kind === 'RCD' || kind === 'RCBO';
  const poles = residual ? [-6, 6] : kind === 'MAIN-SWITCH' ? [0] : [-12, 0, 12];
  const entities: CadEntity[] = [];
  const pins: BlockConnectionPin[] = [];
  const line = (x: number, y: number, u: number, v: number) =>
    entities.push(lineEnt(kind, entities.length, x, y, u, v));
  poles.forEach((x, i) => {
    const neutral = residual && i === 1;
    const a = neutral ? 'N1' : String(2 * i + 1);
    const b = neutral ? 'N2' : String(2 * i + 2);
    pins.push(pin(a, a, x, 20, 'up'), pin(b, b, x, -20, 'down'));
    if (kind === 'THERMAL-RELAY') {
      line(x, 20, x, 9);
      entities.push(rectEnt(kind, entities.length, x - 4, -9, 8, 18));
      line(x, 9, x, 4);
      line(x, 4, x - 2, 4);
      line(x - 2, 4, x - 2, 0);
      line(x - 2, 0, x + 2, 0);
      line(x + 2, 0, x + 2, -4);
      line(x + 2, -4, x, -4);
      line(x, -4, x, -9);
      line(x, -9, x, -20);
      return;
    }
    const y = residual ? 4 : 0;
    line(x, 20, x, kind === 'CONTACTOR' ? y + 4.5 : y + 7);
    line(x, -20, x, y - 7);
    line(x, y - 7, x - 6, y + 7);
    if (kind === 'CONTACTOR') {
      entities.push(arcEnt(kind, entities.length, x, y + 7, 2.5, Math.PI, 2 * Math.PI));
    } else if (kind === 'BREAKER-3P' || kind === 'RCBO') {
      line(x - 2, y + 9, x + 2, y + 5);
      line(x - 2, y + 5, x + 2, y + 9);
    } else {
      line(x - 2.5, y + 7, x + 2.5, y + 7);
    }
    // Short, explicit dashes keep the mechanical coupling visible at every drawing linetype scale.
    if (i) for (let dx = -15; dx < -3; dx += 4) line(x + dx, y, x + dx + 2, y);
  });
  if (residual) {
    // Summation current transformer and differential release. Only the RCBO has overcurrent protection.
    line(-8, -8, 8, -8);
    line(-8, -12, 8, -12);
    entities.push(arcEnt(kind, entities.length, -8, -10, 2, Math.PI / 2, 3 * Math.PI / 2));
    entities.push(arcEnt(kind, entities.length, 8, -10, 2, -Math.PI / 2, Math.PI / 2));
    line(10, -10, 17, -10);
    line(17, -10, 17, -5);
    entities.push(rectEnt(kind, entities.length, 12, -5, 10, 8));
    // Draw I-delta as strokes so the symbol also works with single-byte CAD fonts.
    line(14, -3, 14, 1);
    line(16, -3, 18, 1);
    line(18, 1, 20, -3);
    line(20, -3, 16, -3);
    line(17, 3, 17, 4);
    for (let x = 3; x < 17; x += 4) line(x, 4, x + 2, 4);
  }
  if (kind === 'MAIN-SWITCH') {
    line(-3, 0, -6, 0);
    line(-8, 0, -11, 0);
    line(-11, -4, -11, 4);
  }
  return makeSym('ELEC-' + kind, 'Electrical', name, ['iec', ...tags], description, entities, { connectionPins: pins });
}

function breakContact(button: boolean): ExpandedSymbolItem {
  const id = button ? 'PUSHBUTTON-NC' : 'CONTACT-NC';
  const span = button ? 16 : 18;
  const [a, b] = button ? ['11', '12'] : ['21', '22'];
  const entities = [
    lineEnt(id, 1, -span, 0, -6, 0),
    lineEnt(id, 2, -6, 0, 7.5, 4.5),
    lineEnt(id, 3, 6, 4, 6, 0),
    lineEnt(id, 4, 6, 0, span, 0),
  ];
  if (button) entities.push(
    lineEnt(id, 5, 0, 2, 0, 4), lineEnt(id, 6, 0, 6, 0, 8),
    lineEnt(id, 7, 0, 10, 0, 14), lineEnt(id, 8, -5, 14, 5, 14),
    lineEnt(id, 9, -5, 14, -5, 12), lineEnt(id, 10, 5, 14, 5, 12),
  );
  return makeSym('ELEC-' + id, 'Electrical', button ? 'Stop pushbutton (NC)' : 'Auxiliary contact (NC)',
    ['iec', 'nc', 'nf', 'normally closed', 'brydekontakt', 'fechado', ...(button ? ['stop', 'paragem', 'push button'] : ['relay', 'break contact'])],
    button ? 'Normally closed pushbutton, opens when pressed (11–12)' : 'Normally closed relay contact (21–22)',
    entities, { connectionPins: [pin(a, a, -span, 0, 'left'), pin(b, b, span, 0, 'right')] });
}

/** Height of the terminal numbers next to the pins (the designation is 3.5). */
const TERMINAL_TEXT_HEIGHT = 2.5;

/**
 * Terminal numbers shown on the drawing next to each pin, as editable fields TERMINAL1 and TERMINAL2 (13-14 can be
 * changed to 23-24). They sit just above the pin's lead, so they turn and mirror with the symbol and stay at their pin.
 */
const TERMINAL_LABELS: Readonly<Record<string, ReadonlyArray<{ pin: string; x: number }>>> = {
  'ELEC-CONTACT-NO': [{ pin: '13', x: -13 }, { pin: '14', x: 13 }],
  'ELEC-PUSHBUTTON': [{ pin: '1', x: -11 }, { pin: '2', x: 11 }],
  // el-numre-01 (K5): A1/A2 and X1/X2 are drawn at their pins, so they turn and mirror with the symbol
  'ELEC-RELAY-COIL': [{ pin: 'A1', x: -16 }, { pin: 'A2', x: 16 }],
  'ELEC-LAMP-PILOT': [{ pin: 'X1', x: -13.5 }, { pin: 'X2', x: 13.5 }],
};

function withTerminalLabels(item: ExpandedSymbolItem): ExpandedSymbolItem {
  const labels = TERMINAL_LABELS[item.id];
  if (!labels || !item.block.connectionPins) return item;
  const tagOf = new Map(labels.map((l, i) => [l.pin, `TERMINAL${i + 1}`]));
  return {
    ...item,
    block: {
      ...item.block,
      connectionPins: item.block.connectionPins.map((p) => (tagOf.has(p.id) ? { ...p, labelTag: tagOf.get(p.id) } : p)),
      attDefs: [
        ...(item.block.attDefs ?? []),
        ...labels.map((l, i) => ({
          tag: `TERMINAL${i + 1}`,
          prompt: `Terminal ${i + 1} (pin ${l.pin})`,
          defaultValue: l.pin,
          position: pt(l.x, 1),
          height: TERMINAL_TEXT_HEIGHT,
          align: 'center' as const,
        })),
      ],
    },
  };
}

const V4_EXTRA_SYMBOLS: ExpandedSymbolItem[] = [
  ...tradeSymbols,
  // --- INTERIOR & FURNITURE (9; SOFA-3SEAT and DESK-CHAIR are canonical in STANDARD_SYMBOL_LIBRARY) ---
  makeSym('FURN-ARMCHAIR', 'Interior', 'Armchair (85×85)', ['chair', 'living'], 'Lounge armchair plan', [
    rectEnt('ARM', 1, 0, 0, 85, 85),
    rectEnt('ARM', 2, 14, 16, 57, 58),
  ], { autoWipeout: true }),
  makeSym('FURN-BED-QUEEN', 'Interior', 'Queen Bed (160×200)', ['bed', 'bedroom'], 'Queen bed with two pillows', [
    rectEnt('BEDQ', 1, 0, 0, 160, 200),
    rectEnt('BEDQ', 2, 14, 145, 58, 40),
    rectEnt('BEDQ', 3, 88, 145, 58, 40),
    lineEnt('BEDQ', 4, 0, 125, 160, 125),
  ], { autoWipeout: true }),
  makeSym('FURN-BED-SINGLE', 'Interior', 'Single Bed (90×200)', ['bed', 'bedroom'], 'Single bed with pillow', [
    rectEnt('BEDS', 1, 0, 0, 90, 200),
    rectEnt('BEDS', 2, 16, 150, 58, 36),
    lineEnt('BEDS', 3, 0, 130, 90, 130),
  ], { autoWipeout: true }),
  makeSym('FURN-TABLE-DINING6', 'Interior', 'Dining Table 6-Seat (180×90)', ['table', 'dining'], '6-person dining table with chairs', [
    rectEnt('DIN6', 1, 0, 0, 180, 90),
    rectEnt('DIN6', 2, 20, -22, 36, 18),
    rectEnt('DIN6', 3, 72, -22, 36, 18),
    rectEnt('DIN6', 4, 124, -22, 36, 18),
    rectEnt('DIN6', 5, 20, 94, 36, 18),
    rectEnt('DIN6', 6, 72, 94, 36, 18),
    rectEnt('DIN6', 7, 124, 94, 36, 18),
  ]),
  makeSym('FURN-TABLE-ROUND4', 'Interior', 'Round Cafe Table (Ø110)', ['table', 'round', 'cafe'], 'Round table with 4 chairs', [
    circleEnt('RND4', 1, 0, 0, 55),
    circleEnt('RND4', 2, 0, 74, 16),
    circleEnt('RND4', 3, 0, -74, 16),
    circleEnt('RND4', 4, 74, 0, 16),
    circleEnt('RND4', 5, -74, 0, 16),
  ]),
  makeSym('FURN-WARDROBE', 'Interior', 'Wardrobe Cabinet (150×60)', ['closet', 'cabinet', 'storage'], 'Wardrobe with rod & doors', [
    rectEnt('WARD', 1, 0, 0, 150, 60),
    lineEnt('WARD', 2, 0, 30, 150, 30, 'DASHED'),
    lineEnt('WARD', 3, 75, 0, 75, 60),
  ]),
  makeSym('FURN-KITCHEN-STOVE', 'Interior', '4-Burner Stove (60×60)', ['kitchen', 'stove', 'cooktop'], '4-burner kitchen range', [
    rectEnt('STOV', 1, 0, 0, 60, 60),
    circleEnt('STOV', 2, 18, 18, 9),
    circleEnt('STOV', 3, 42, 18, 7),
    circleEnt('STOV', 4, 18, 42, 7),
    circleEnt('STOV', 5, 42, 42, 10),
  ]),
  makeSym('FURN-KITCHEN-FRIDGE', 'Interior', 'Refrigerator (60×65)', ['kitchen', 'fridge', 'appliance'], 'Standard fridge footprint', [
    rectEnt('FRID', 1, 0, 0, 60, 65),
    lineEnt('FRID', 2, 0, 58, 60, 58),
    textEnt('FRID', 3, 30, 26, 'REF', 8),
  ]),
  makeSym('FURN-KITCHEN-SINK2', 'Plumbing', 'Double Kitchen Sink (80×50)', ['kitchen', 'sink', 'plumbing'], 'Double basin sink with drains', [
    rectEnt('KSK2', 1, 0, 0, 80, 50),
    rectEnt('KSK2', 2, 5, 6, 33, 36),
    rectEnt('KSK2', 3, 42, 6, 33, 36),
    circleEnt('KSK2', 4, 21.5, 24, 3),
    circleEnt('KSK2', 5, 58.5, 24, 3),
  ]),
  makeSym('FURN-PLANT', 'Interior', 'Indoor Plant (Ø40)', ['plant', 'decor', 'landscape'], 'Potted plant plan symbol', [
    circleEnt('PLNT', 1, 0, 0, 20),
    circleEnt('PLNT', 2, 0, 0, 12),
    lineEnt('PLNT', 3, -18, 0, 18, 0),
    lineEnt('PLNT', 4, 0, -18, 0, 18),
  ]),

  // --- PLUMBING & BATH (4; WC-TOILET and SINK-BASIN are canonical in STANDARD_SYMBOL_LIBRARY) ---
  makeSym('PLUMB-SHOWER-90', 'Plumbing', 'Shower Tray (90×90)', ['shower', 'bath'], '90×90 corner shower enclosure', [
    rectEnt('SHWR', 1, 0, 0, 90, 90),
    lineEnt('SHWR', 2, 0, 0, 90, 90),
    lineEnt('SHWR', 3, 90, 0, 0, 90),
    circleEnt('SHWR', 4, 45, 45, 5),
  ]),
  makeSym('PLUMB-BATHTUB', 'Plumbing', 'Bathtub (170×75)', ['bath', 'tub'], 'Standard recessed bathtub', [
    rectEnt('TUB', 1, 0, 0, 170, 75),
    rectEnt('TUB', 2, 8, 8, 154, 59),
    circleEnt('TUB', 3, 24, 37.5, 4),
  ]),
  makeSym('PLUMB-VALVE-GATE', 'Plumbing', 'Gate Valve (ISO)', ['valve', 'pipe', 'p&id'], 'ISO gate valve schematic symbol', [
    lineEnt('VLVG', 1, -12, -8, 12, 8),
    lineEnt('VLVG', 2, -12, 8, 12, -8),
    lineEnt('VLVG', 3, -12, -8, -12, 8),
    lineEnt('VLVG', 4, 12, -8, 12, 8),
  ], { connectionPins: [pin('in', 'IN', -12, 0, 'left'), pin('out', 'OUT', 12, 0, 'right')] }),
  makeSym('PLUMB-PUMP', 'Plumbing', 'Centrifugal Pump (ISO)', ['pump', 'pipe', 'p&id'], 'Centrifugal pump schematic symbol', [
    circleEnt('PUMP', 1, 0, 0, 14),
    lineEnt('PUMP', 2, -10, -10, 14, 0),
    lineEnt('PUMP', 3, -10, 10, 14, 0),
    lineEnt('PUMP', 4, -10, -10, -10, 10),
  ], { connectionPins: [pin('in', 'SUCTION', -14, 0, 'left'), pin('out', 'DISCHARGE', 14, 0, 'right')] }),

  // --- ARCHITECTURAL EXTRA (4; DOOR-DOUBLE-180 is canonical in STANDARD_SYMBOL_LIBRARY) ---
  makeSym('ARCH-DOOR-SLIDING', 'Architectural', 'Sliding Door (180)', ['door', 'sliding', 'patio'], 'Double sliding glass door', [
    rectEnt('SLDR', 1, 0, -5, 180, 10),
    lineEnt('SLDR', 2, 0, 2, 95, 2),
    lineEnt('SLDR', 3, 85, -2, 180, -2),
  ], { autoWipeout: true }),
  makeSym('ARCH-STAIR-RUN', 'Architectural', 'Straight Stair Run (10 Treads)', ['stair', 'stairs', 'circulation'], '10-tread straight stair with direction arrow', [
    rectEnt('STR', 1, 0, 0, 280, 110),
    ...Array.from({ length: 9 }, (_, i) => lineEnt('STR', i + 2, (i + 1) * 28, 0, (i + 1) * 28, 110)),
    lineEnt('STR', 12, 14, 55, 266, 55),
    lineEnt('STR', 13, 250, 42, 266, 55),
    lineEnt('STR', 14, 250, 68, 266, 55),
  ]),
  makeSym('ARCH-COLUMN-SQ', 'Architectural', 'Structural Column (30×30)', ['column', 'structure'], 'Square structural column with X', [
    rectEnt('COLS', 1, -15, -15, 30, 30),
    lineEnt('COLS', 2, -15, -15, 15, 15),
    lineEnt('COLS', 3, -15, 15, 15, -15),
  ]),
  makeSym('ARCH-ELEV-SHAFT', 'Architectural', 'Elevator Shaft (180×180)', ['elevator', 'lift', 'core'], 'Elevator shaft with cross lines', [
    rectEnt('ELEV', 1, 0, 0, 180, 180),
    lineEnt('ELEV', 2, 0, 0, 180, 180, 'DASHED'),
    lineEnt('ELEV', 3, 0, 180, 180, 0, 'DASHED'),
  ]),

  // --- MECHANICAL & STEEL PROFILES (5; ISO M3–M24 fasteners & gears live parametrically in standardParts.ts / STDPART, WELD-FILLET is canonical in STANDARD_SYMBOL_LIBRARY) ---
  makeSym('MECH-BEARING-608', 'Mechanical', 'Ball Bearing 608 (Ø22/Ø8)', ['bearing', 'mechanical'], '608 deep groove ball bearing section', [
    circleEnt('BRG', 1, 0, 0, 11),
    circleEnt('BRG', 2, 0, 0, 4),
    circleEnt('BRG', 3, 0, 0, 7.5),
    lineEnt('BRG', 4, -14, 0, 14, 0, 'CENTER'),
    lineEnt('BRG', 5, 0, -14, 0, 14, 'CENTER'),
  ]),
  makeSym('MECH-IBEAM-IPE100', 'Mechanical', 'Steel I-Beam IPE100', ['steel', 'ibeam', 'ipe', 'structural'], 'IPE100 H/I-beam cross section', [
    {
      ...base('IPE', 1),
      type: 'polyline',
      closed: true,
      vertices: [
        { x: -27.5, y: -50 }, { x: 27.5, y: -50 }, { x: 27.5, y: -44.3 },
        { x: 2.05, y: -44.3 }, { x: 2.05, y: 44.3 }, { x: 27.5, y: 44.3 },
        { x: 27.5, y: 50 }, { x: -27.5, y: 50 }, { x: -27.5, y: 44.3 },
        { x: -2.05, y: 44.3 }, { x: -2.05, y: -44.3 }, { x: -27.5, y: -44.3 },
      ],
    },
  ]),
  makeSym('MECH-CHANNEL-UPE', 'Mechanical', 'Steel C-Channel (100×50)', ['steel', 'channel', 'structural'], 'U/C-channel profile cross section', [
    {
      ...base('UPE', 1),
      type: 'polyline',
      closed: true,
      vertices: [
        { x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 7 }, { x: 6, y: 7 },
        { x: 6, y: 93 }, { x: 50, y: 93 }, { x: 50, y: 100 }, { x: 0, y: 100 },
      ],
    },
  ]),
  makeSym('MECH-ANGLE-L50', 'Mechanical', 'Steel Angle L50×50×5', ['steel', 'angle', 'structural'], 'Equal-leg L-angle section', [
    {
      ...base('L50', 1),
      type: 'polyline',
      closed: true,
      vertices: [
        { x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 5 }, { x: 5, y: 5 },
        { x: 5, y: 50 }, { x: 0, y: 50 },
      ],
    },
  ]),
  makeSym('MECH-RHS-60x40', 'Mechanical', 'Hollow Section RHS 60×40×3', ['steel', 'tube', 'rhs'], 'Rectangular hollow tube section', [
    rectEnt('RHS', 1, -30, -20, 60, 40),
    rectEnt('RHS', 2, -27, -17, 54, 34),
  ]),

  // --- ELECTRICAL IEC/IEEE WITH SMART CONNECTION PINS (GROUND-EARTH with PE pin is canonical in STANDARD_SYMBOL_LIBRARY) ---
  makeSym('ELEC-RESISTOR-IEC', 'Electrical', 'Resistor (IEC)', ['resistor', 'iec', 'schematic'], 'IEC rectangular resistor with 2 pins', [
    rectEnt('RES', 1, -12, -4, 24, 8),
    lineEnt('RES', 2, -20, 0, -12, 0),
    lineEnt('RES', 3, 12, 0, 20, 0),
  ], { connectionPins: [pin('1', '1', -20, 0, 'left'), pin('2', '2', 20, 0, 'right')] }),
  makeSym('ELEC-CAPACITOR', 'Electrical', 'Capacitor (IEC)', ['capacitor', 'iec', 'schematic'], 'Non-polarized capacitor with 2 pins', [
    lineEnt('CAP', 1, -16, 0, -3, 0),
    lineEnt('CAP', 2, -3, -9, -3, 9),
    lineEnt('CAP', 3, 3, -9, 3, 9),
    lineEnt('CAP', 4, 3, 0, 16, 0),
  ], { connectionPins: [pin('1', '1', -16, 0, 'left'), pin('2', '2', 16, 0, 'right')] }),
  makeSym('ELEC-RELAY-COIL', 'Electrical', 'Relay Coil (IEC)', ['relay', 'coil', 'plc', 'control'], 'IEC relay coil A1/A2 with pins', [
    rectEnt('COIL', 1, -12, -8, 24, 16),
    lineEnt('COIL', 2, -20, 0, -12, 0),
    lineEnt('COIL', 3, 12, 0, 20, 0),
    // No fixed "K1" here: the TAG attribute (withDesignatorTag) shows the real designator K1, K2 …
  ], { connectionPins: [pin('A1', 'A1', -20, 0, 'left'), pin('A2', 'A2', 20, 0, 'right')] }),
  makeSym('ELEC-CONTACT-NO', 'Electrical', 'Normally Open Contact (NO)', ['contact', 'switch', 'ladder'], 'NO relay contact with 2 pins', [
    lineEnt('CNO', 1, -18, 0, -6, 0),
    lineEnt('CNO', 2, -6, 0, 6, 8),
    lineEnt('CNO', 3, 6, 0, 18, 0),
  ], { connectionPins: [pin('13', '13', -18, 0, 'left'), pin('14', '14', 18, 0, 'right')] }),
  makeSym('ELEC-BREAKER-MCB', 'Electrical', 'Circuit Breaker (MCB)', ['breaker', 'mcb', 'panel'], 'Miniature circuit breaker IEC', [
    lineEnt('MCB', 1, 0, 20, 0, 8),
    lineEnt('MCB', 2, -3, 11, 3, 5),
    lineEnt('MCB', 3, 3, 11, -3, 5),
    lineEnt('MCB', 4, 0, -8, -8, 8),
    lineEnt('MCB', 5, 0, -8, 0, -20),
  ], { connectionPins: [pin('line', '1', 0, 20, 'up'), pin('load', '2', 0, -20, 'down')] }),
  makeSym('ELEC-MOTOR-3PH', 'Electrical', '3-Phase AC Motor', ['motor', '3ph', 'drive'], '3-phase motor IEC symbol with terminal pin', [
    circleEnt('MOT3', 1, 0, 0, 15),
    textEnt('MOT3', 2, 0, -3, '3~M', 6),
    lineEnt('MOT3', 3, 0, 15, 0, 24),
  ], { connectionPins: [pin('U1', 'U1', 0, 24, 'up')] }),
  makeSym('ELEC-TERMINAL', 'Electrical', 'Terminal Block Pin', ['terminal', 'panel', 'wire'], 'Single terminal block connector', [
    circleEnt('TRM', 1, 0, 0, 4),
    lineEnt('TRM', 2, -12, 0, -4, 0),
    lineEnt('TRM', 3, 4, 0, 12, 0),
  ], { connectionPins: [pin('L', 'L', -12, 0, 'left'), pin('R', 'R', 12, 0, 'right')] }),
  makeSym('ELEC-FUSE', 'Electrical', 'Fuse (IEC)', ['fuse', 'protection'], 'IEC fuse link with 2 pins', [
    rectEnt('FUSE', 1, -10, -4, 20, 8),
    lineEnt('FUSE', 2, -18, 0, 18, 0),
  ], { connectionPins: [pin('1', '1', -18, 0, 'left'), pin('2', '2', 18, 0, 'right')] }),
  makeSym('ELEC-PLC-MODULE', 'Electrical', 'PLC I/O Module (4-Ch)', ['plc', 'automation', 'io'], '4-channel PLC I/O block with pins', [
    rectEnt('PLC', 1, 0, 0, 48, 88),
    textEnt('PLC', 2, 24, 74, 'PLC', 7),
    lineEnt('PLC', 3, -8, 12, 0, 12),
    lineEnt('PLC', 4, -8, 28, 0, 28),
    lineEnt('PLC', 5, -8, 44, 0, 44),
    lineEnt('PLC', 6, -8, 60, 0, 60),
    lineEnt('PLC', 7, 48, 12, 56, 12),
    lineEnt('PLC', 8, 48, 28, 56, 28),
    lineEnt('PLC', 9, 48, 44, 56, 44),
    lineEnt('PLC', 10, 48, 60, 56, 60),
  ], {
    connectionPins: [
      pin('I0', 'I0', -8, 12, 'left'),
      pin('I1', 'I1', -8, 28, 'left'),
      pin('I2', 'I2', -8, 44, 'left'),
      pin('I3', 'I3', -8, 60, 'left'),
      pin('Q0', 'Q0', 56, 12, 'right'),
      pin('Q1', 'Q1', 56, 28, 'right'),
      pin('Q2', 'Q2', 56, 44, 'right'),
      pin('Q3', 'Q3', 56, 60, 'right'),
    ],
  }),
  breakContact(true),
  breakContact(false),
  powerDevice('RCD', 'Residual current device (RCD)', ['rcd', 'rccb', 'hpfi', 'hfi'], 'Two-pole residual current protection without overcurrent protection'),
  powerDevice('RCBO', 'Combined breaker (RCBO)', ['rcbo', 'rcd', 'mcb'], 'Residual current and overcurrent protection in one device'),
  powerDevice('MAIN-SWITCH', 'Main switch', ['isolator', 'disconnect'], 'Manually operated switch-disconnector'),
  powerDevice('CONTACTOR', 'Contactor', ['3p', 'power contact'], 'Three linked normally open power contacts'),
  powerDevice('THERMAL-RELAY', 'Thermal overload relay', ['overload', 'motor protection'], 'Thermal overload protection for three phases'),
  powerDevice('BREAKER-3P', '3-pole circuit breaker', ['3p', 'three-pole', 'mcb'], 'Three mechanically linked breaker poles'),
  makeSym('ELEC-SMOKE-ALARM', 'Electrical', 'Smoke alarm', ['smoke', 'detector', 'fire', 'iec'], 'Smoke detector for installation plans', [
    circleEnt('SMOKE', 1, 0, 0, 7),
    lineEnt('SMOKE', 2, -4, 0, 0, 3), lineEnt('SMOKE', 3, 0, 3, 4, 0),
    lineEnt('SMOKE', 4, -4, -3, 0, 0), lineEnt('SMOKE', 5, 0, 0, 4, -3),
    lineEnt('SMOKE', 6, -10, 0, -7, 0), lineEnt('SMOKE', 7, 7, 0, 10, 0),
  ], { connectionPins: [pin('1', '1', -10, 0, 'left'), pin('2', '2', 10, 0, 'right')] }),
  makeSym('ELEC-PUSHBUTTON', 'Electrical', 'Pushbutton Switch', ['button', 'switch', 'control'], 'Momentary pushbutton with 2 pins', [
    lineEnt('PB', 1, -16, 0, -6, 0),
    lineEnt('PB', 2, 6, 0, 16, 0),
    lineEnt('PB', 3, -6, 6, 6, 6),
    lineEnt('PB', 4, 0, 6, 0, 14),
  ], { connectionPins: [pin('1', '1', -16, 0, 'left'), pin('2', '2', 16, 0, 'right')] }),
  makeSym('ELEC-LAMP-PILOT', 'Electrical', 'Indicator / Pilot Lamp', ['lamp', 'led', 'indicator'], 'IEC pilot light with 2 pins', [
    circleEnt('LMP', 1, 0, 0, 9),
    lineEnt('LMP', 2, -6.36, -6.36, 6.36, 6.36),
    lineEnt('LMP', 3, -6.36, 6.36, 6.36, -6.36),
    lineEnt('LMP', 4, -18, 0, -9, 0),
    lineEnt('LMP', 5, 9, 0, 18, 0),
  ], { connectionPins: [pin('X1', 'X1', -18, 0, 'left'), pin('X2', 'X2', 18, 0, 'right')] }),

  // --- HVAC & ANNOTATION (5) ---
  makeSym('HVAC-DIFFUSER-SQ', 'HVAC', 'Ceiling Supply Diffuser (60×60)', ['hvac', 'diffuser', 'ventilation'], '4-way square supply diffuser', [
    rectEnt('DIFF', 1, -30, -30, 60, 60),
    lineEnt('DIFF', 2, -30, -30, 30, 30),
    lineEnt('DIFF', 3, -30, 30, 30, -30),
  ]),
  makeSym('HVAC-RETURN-GRILLE', 'HVAC', 'Return Air Grille (60×60)', ['hvac', 'return', 'ventilation'], 'Return air ceiling grille', [
    rectEnt('RETG', 1, -30, -30, 60, 60),
    lineEnt('RETG', 2, -30, -30, 30, 30),
  ]),
  makeSym('HVAC-THERMOSTAT', 'HVAC', 'Wall Thermostat', ['hvac', 'thermostat', 'sensor'], 'Room temperature thermostat symbol', [
    circleEnt('THRM', 1, 0, 0, 8),
    textEnt('THRM', 2, 0, -2.5, 'T', 6),
  ]),
  makeSym('ANNO-ROOM-TAG', 'Annotation', 'Room Area Tag Frame', ['room', 'tag', 'area', 'arch'], 'Architectural room name & area tag', [
    rectEnt('RTAG', 1, -30, -14, 60, 28),
    lineEnt('RTAG', 2, -30, 0, 30, 0),
  ], {
    autoWipeout: true,
    attDefs: [
      { tag: 'ROOM', prompt: 'Room Name', defaultValue: 'ROOM 101', position: pt(0, 4), height: 6, align: 'center' },
      { tag: 'AREA', prompt: 'Area', defaultValue: '0.00 m²', position: pt(0, -9), height: 5, align: 'center' },
    ],
  }),
  makeSym('ANNO-DETAIL-CALLOUT', 'Annotation', 'Detail Section Callout', ['detail', 'section', 'callout'], 'Circular detail reference bubble', [
    circleEnt('DET', 1, 0, 0, 12),
    lineEnt('DET', 2, -12, 0, 12, 0),
  ], {
    autoWipeout: true,
    attDefs: [
      { tag: 'DETAIL', prompt: 'Detail No', defaultValue: '1', position: pt(0, 3), height: 5, align: 'center' },
      { tag: 'SHEET', prompt: 'Sheet No', defaultValue: 'A101', position: pt(0, -7), height: 4.5, align: 'center' },
    ],
  }),
];

const surfaceTags = [
  'iso 1302 21920 ra rz roughness texture', 'ruhed overflade overfladeruhed', 'rauheit rauigkeit oberfläche',
  'rugosidad superficie', 'rugosité surface', 'rugosità superficie', 'ruwheid oppervlak', 'ruhet overflate',
  'chropowatość powierzchnia', 'rugosidade superfície', 'ytjämnhet ytfinhet ytråhet', 'pürüzlülük yüzey', '粗糙度 表面粗糙度 表面',
];

const BASE_SYMBOL_META_OVERRIDES: Partial<
  Record<string, { category?: ExpandedSymbolCategory; extraTags?: string[] }>
> = {
  'DOOR-DOUBLE-180': { extraTags: ['door', 'double', 'swing', 'entrance', '180'] },
  'WC-TOILET': { category: 'Plumbing', extraTags: ['wc', 'toilet', 'bath', 'plumbing', 'plan', 'architectural'] },
  'SINK-BASIN': { category: 'Plumbing', extraTags: ['sink', 'basin', 'lavatory', 'vanity', 'bath', 'plumbing'] },
  'DESK-CHAIR': { category: 'Interior', extraTags: ['desk', 'chair', 'office', 'workstation', 'furniture', 'interior'] },
  'SOFA-3SEAT': { category: 'Interior', extraTags: ['sofa', 'couch', 'living', 'lounge', 'furniture', 'interior'] },
  'SURFACE-FINISH': { extraTags: surfaceTags },
  'SURFACE-FINISH-ANY': { extraTags: surfaceTags },
  'SURFACE-FINISH-KEEP': { extraTags: surfaceTags },
  'WELD-FILLET': { extraTags: [
    'weld', 'fillet', 'iso', 'aws', 'callout', 'welding', '2553', 'svejsning kantsøm', 'schweißen schweissen schweißnaht kehlnaht',
    'soldadura', 'soudure soudage', 'saldatura', 'lassen lasnaad', 'sveising kilsveis', 'spawanie spoina',
    'solda soldagem', 'svetsning kälsvets', 'kaynak', '焊接 角焊缝',
  ] },
  'GROUND-EARTH': { extraTags: ['ground', 'earth', 'pe', 'protective', 'iec', 'ieee', 'schematic'] },
};

/**
 * FR-028: Full unified deduplicated searchable symbol library.
 * Parametric ISO/DIN M3–M24 fasteners, holes, and involute spur gears are provided
 * separately from `standardParts.ts` (`STDPART`) so Symbol Library never presents an
 * incomplete static fastener subset.
 */
export function getAllBuiltInSymbols(): ExpandedSymbolItem[] {
  const baseConverted: ExpandedSymbolItem[] = STANDARD_SYMBOL_LIBRARY.map((s: SymbolLibraryItem) => {
    const ov = BASE_SYMBOL_META_OVERRIDES[s.id];
    const category = ov?.category ?? (s.category as ExpandedSymbolCategory);
    const rawTags = [
      category.toLowerCase(),
      s.category.toLowerCase(),
      ...s.name.toLowerCase().split(/\W+/).filter(Boolean),
      ...(ov?.extraTags ?? []),
    ];
    return {
      id: s.id,
      category,
      name: s.name,
      tags: Array.from(new Set(rawTags)),
      description: s.description,
      block: s.block,
      nativeUnit: resolveSymbolNativeUnit(s.id, category),
    };
  });
  return [
    ...baseConverted,
    ...siteSymbols,
    ...V4_EXTRA_SYMBOLS.map((it) => withTerminalLabels(withDesignatorTag({ ...it, nativeUnit: resolveSymbolNativeUnit(it.id, it.category) }))),
  ];
}

/** IEC 81346 reference-designator letters for the schematic electrical symbols (F1, S1, H1 …). */
const ELEC_DESIGNATOR_PREFIX: Readonly<Record<string, string>> = {
  'ELEC-RESISTOR-IEC': 'R',
  'ELEC-CAPACITOR': 'C',
  'ELEC-RELAY-COIL': 'K',
  'ELEC-CONTACT-NO': 'K',
  'ELEC-BREAKER-MCB': 'Q',
  'ELEC-MOTOR-3PH': 'M',
  'ELEC-TERMINAL': 'X',
  'ELEC-FUSE': 'F',
  'ELEC-PLC-MODULE': 'A',
  'ELEC-PUSHBUTTON': 'S',
  'ELEC-PUSHBUTTON-NC': 'S',
  'ELEC-CONTACT-NC': 'K',
  'ELEC-CONTACTOR': 'K',
  'ELEC-THERMAL-RELAY': 'F',
  'ELEC-RCD': 'Q',
  'ELEC-RCBO': 'Q',
  'ELEC-MAIN-SWITCH': 'Q',
  'ELEC-BREAKER-3P': 'Q',
  'ELEC-SMOKE-ALARM': 'B',
  'ELEC-LAMP-PILOT': 'H',
};

// Keep the working angle within the schematic palette. Plan symbols start in their native orientation.
export function schematicRotation(previous: string | null | undefined, next: string, angle: number, fallback = 0): number {
  const schematic = (name: string) => name.startsWith('ELEC-') && !name.startsWith('ELEC-SMOKE-ALARM');
  return previous && schematic(previous) && schematic(next) ? angle : fallback;
}

export function isAuxiliaryContact(name: string): boolean {
  return /^ELEC-CONTACT-(NO|NC)(?:_\d+)?$/.test(name);
}

export function relayReferences(doc: Pick<CadDocument, 'entities'>): string[] {
  const tags = new Set<string>();
  for (const e of doc.entities) {
    if (e.type !== 'insert' || !/^ELEC-(RELAY-COIL|CONTACTOR)(?:_\d+)?$/.test(e.blockName)) continue;
    const tag = e.attributes?.TAG?.trim();
    if (tag && !tag.endsWith('?')) tags.add(tag);
  }
  return [...tags];
}

/** Reference-designator letter for a block (from the block itself or the built-in table), or null. */
export function getDesignatorPrefix(block: Pick<BlockDefinition, 'name' | 'designatorPrefix'> | undefined): string | null {
  if (!block) return null;
  if (block.designatorPrefix) return block.designatorPrefix;
  const baseName = block.name.replace(/_\d+$/, '');
  return ELEC_DESIGNATOR_PREFIX[baseName] ?? null;
}

/** A relay's coil or one of its contacts (they share the coil's designation, K1), or null. */
export function relayRole(block: Pick<BlockDefinition, 'name'> | undefined): 'coil' | 'contact' | null {
  const baseName = block?.name.replace(/_\d+$/, '');
  return baseName === 'ELEC-RELAY-COIL' ? 'coil' : baseName === 'ELEC-CONTACT-NO' ? 'contact' : null;
}

/**
 * Default to the last coil for a normally open contact. An explicit reference (including
 * the empty string for "Next free number") takes precedence over that default.
 */
export function contactReference(doc: Pick<CadDocument, 'entities' | 'blocks'>, name: string, choice?: string): string | undefined {
  if (!isAuxiliaryContact(name)) return undefined;
  if (choice !== undefined) return choice && relayReferences(doc).includes(choice) ? choice : undefined;
  if (relayRole({ name }) !== 'contact') return undefined;
  for (let i = doc.entities.length - 1; i >= 0; i--) {
    const e = doc.entities[i];
    if (e.type !== 'insert' || relayRole(doc.blocks[e.blockName]) !== 'coil') continue;
    const tag = e.attributes?.TAG?.trim();
    if (tag && !tag.endsWith('?')) return tag;
  }
  return undefined;
}

/** Next free reference designator for `prefix` in the drawing (H1, H2 … — one higher than any existing `TAG`). */
export function nextFreeDesignator(doc: Pick<CadDocument, 'entities'>, prefix: string): string {
  const safePrefix = prefix.replace(/[^A-Za-z0-9_-]/g, '');
  const re = new RegExp(`^${safePrefix}(\\d+)$`, 'i');
  let max = 0;
  for (const e of doc.entities) {
    if (e.type !== 'insert') continue;
    const m = re.exec(e.attributes?.TAG?.trim() ?? '');
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `${prefix}${max + 1}`;
}

function withDesignatorTag(item: ExpandedSymbolItem): ExpandedSymbolItem {
  const prefix = ELEC_DESIGNATOR_PREFIX[item.id];
  if (!prefix || item.block.attDefs?.some((a) => a.tag === 'TAG')) return item;
  const b = computeBlockLocalBounds(item.block);
  const bx = item.block.basePoint?.x ?? 0;
  const by = item.block.basePoint?.y ?? 0;
  const tall = b.height > b.width * 1.5;
  const position = tall ? pt(bx + b.maxX + 2, by) : pt(bx + (b.minX + b.maxX) / 2, by + b.maxY + 2.5);
  return {
    ...item,
    block: {
      ...item.block,
      designatorPrefix: prefix,
      attDefs: [
        ...(item.block.attDefs ?? []),
        { tag: 'TAG', prompt: 'Designation', defaultValue: `${prefix}?`, position, height: 3.5, align: tall ? 'left' : 'center' },
      ],
    },
  };
}

export function searchSymbolLibrary(
  query: string,
  category?: ExpandedSymbolCategory | 'All',
  customFolders?: Array<{ id: string; name: string; blocks: Record<string, BlockDefinition> }>,
  /** My Blocks kept on this computer (shown in every drawing), already as library items. */
  extraItems?: readonly ExpandedSymbolItem[],
  language: AppLanguage = 'en',
): ExpandedSymbolItem[] {
  const q = query.trim().toLowerCase();
  const tokens = q ? q.split(/\s+/).filter(Boolean) : [];
  const all = getAllBuiltInSymbols();
  if (extraItems) all.push(...extraItems);
  if (customFolders) {
    for (const folder of customFolders) {
      for (const [name, blk] of Object.entries(folder.blocks)) {
        all.push({
          id: `${folder.id}:${name}`,
          category: 'Custom',
          name: `${folder.name} / ${name}`,
          tags: [folder.name.toLowerCase(), name.toLowerCase(), 'custom'],
          description: blk.description ?? `Custom block from ${folder.name}`,
          block: blk,
        });
      }
    }
  }
  // A token matches at the START of a word (so "door" finds doors, not "indoor plant"). Hits in the
  // name / id / tags rank above hits only in the description ("wardrobe with … doors").
  const wordStarts = (text: string, tok: string): boolean => {
    let i = text.indexOf(tok);
    while (i >= 0) {
      if (i === 0 || !/[a-z0-9æøå]/.test(text[i - 1])) return true;
      i = text.indexOf(tok, i + 1);
    }
    return false;
  };
  const scored: Array<{ item: ExpandedSymbolItem; score: number; order: number }> = [];
  all.forEach((item, order) => {
    if (category && category !== 'All' && item.category !== category) return;
    if (tokens.length === 0) {
      scored.push({ item, score: 0, order });
      return;
    }
    const family = item.id === 'PLUMB-PUMP' ? 'PIPE' : item.id.split('-')[0];
    const terms = [item.name, item.id, ...item.tags];
    let detail = '';
    if (item.category !== 'Custom') {
      if (item.category === 'Site') {
        terms.push(tUi('symbol::' + item.name, language), tUi('tekstfejl::Site plan', language),
          ...item.tags.map(tag => tUi('siteSearch::' + tag, language, '')));
      } else if (family === 'ELEC') {
        terms.push(tUi('symbol::' + item.name, language, ''), tUi('symbolKeywords::' + item.id, language, ''));
        detail = tUi('symbolDescription::' + item.id, language, '');
      } else if (family === 'PIPE' || family === 'WELD') {
        terms.push(tUi('symbol::' + item.name, language), tUi('symbolSearch::' + family, language),
          tUi('symbolSearch::' + item.id, language, ''));
      }
    }
    const primary = terms.join(' ').toLowerCase();
    const secondary = `${item.category} ${item.description} ${detail}`.toLowerCase();
    let score = 0;
    for (const tok of tokens) {
      if (wordStarts(primary, tok)) score += 2;
      else if (wordStarts(secondary, tok)) score += 1;
      else return;
    }
    scored.push({ item, score, order });
  });
  scored.sort((a, b) => b.score - a.score || a.order - b.order);
  return scored.map((s) => s.item);
}

export interface BlockLocalBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
}

/**
 * Compute accurate local bounding box of a block definition relative to its `basePoint`,
 * optionally rotated CCW by `rotationRad` and scaled uniformly by `scale`.
 */
export function computeBlockLocalBounds(
  block: BlockDefinition,
  rotationRad = 0,
  scale = 1,
): BlockLocalBounds {
  const bx = block.basePoint?.x ?? 0;
  const by = block.basePoint?.y ?? 0;
  const cos = Math.cos(rotationRad);
  const sin = Math.sin(rotationRad);
  const s = Number.isFinite(scale) && scale > 0 ? scale : 1;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  const expand = (lx: number, ly: number) => {
    const dx = (lx - bx) * s;
    const dy = (ly - by) * s;
    const rx = dx * cos - dy * sin;
    const ry = dx * sin + dy * cos;
    if (rx < minX) minX = rx;
    if (ry < minY) minY = ry;
    if (rx > maxX) maxX = rx;
    if (ry > maxY) maxY = ry;
  };

  for (const e of block.entities) {
    if (e.type === 'line') {
      expand(e.p1.x, e.p1.y);
      expand(e.p2.x, e.p2.y);
    } else if (e.type === 'circle') {
      expand(e.center.x - e.radius, e.center.y);
      expand(e.center.x + e.radius, e.center.y);
      expand(e.center.x, e.center.y - e.radius);
      expand(e.center.x, e.center.y + e.radius);
    } else if (e.type === 'arc') {
      let sweep = e.endAngle - e.startAngle;
      while (sweep < 0) sweep += Math.PI * 2;
      if (sweep === 0) sweep = Math.PI * 2;
      const steps = Math.max(8, Math.ceil((sweep / (Math.PI * 2)) * 24));
      for (let i = 0; i <= steps; i++) {
        const a = e.startAngle + (sweep * i) / steps;
        expand(e.center.x + e.radius * Math.cos(a), e.center.y + e.radius * Math.sin(a));
      }
    } else if (e.type === 'ellipse') {
      const a0 = e.startAngle ?? 0;
      const a1 = e.endAngle ?? Math.PI * 2;
      let sweep = a1 - a0;
      if (sweep <= 0) sweep += Math.PI * 2;
      const erCos = Math.cos(e.rotation || 0);
      const erSin = Math.sin(e.rotation || 0);
      const steps = 24;
      for (let i = 0; i <= steps; i++) {
        const t = a0 + (sweep * i) / steps;
        const ex = e.rx * Math.cos(t);
        const ey = e.ry * Math.sin(t);
        expand(e.center.x + ex * erCos - ey * erSin, e.center.y + ex * erSin + ey * erCos);
      }
    } else if (e.type === 'polyline') {
      for (const v of e.vertices) expand(v.x, v.y);
    } else if (e.type === 'spline') {
      for (const p of e.points) expand(p.x, p.y);
    } else if (e.type === 'text' || e.type === 'mtext') {
      const halfW = Math.max(e.height * 0.6, (e.text?.length ?? 1) * e.height * 0.39);
      expand(e.position.x - halfW, e.position.y - e.height * 0.4);
      expand(e.position.x + halfW, e.position.y + e.height * 1.1);
    } else if (e.type === 'point') {
      expand(e.position.x, e.position.y);
    }
  }

  if (block.attDefs) {
    for (const att of block.attDefs) {
      if (att.invisible) continue;
      const halfW = Math.max(att.height * 0.6, (att.defaultValue.length || att.tag.length) * att.height * 0.39);
      expand(att.position.x - halfW, att.position.y - att.height * 0.4);
      expand(att.position.x + halfW, att.position.y + att.height * 1.1);
    }
  }

  if (!Number.isFinite(minX)) {
    const half = 10 * s;
    return { minX: -half, minY: -half, maxX: half, maxY: half, width: half * 2, height: half * 2 };
  }

  return {
    minX,
    minY,
    maxX,
    maxY,
    width: Math.max(1e-3, maxX - minX),
    height: Math.max(1e-3, maxY - minY),
  };
}

/**
 * Whether two definitions of the same part have the same size (indsaet-tommer-rest-01). A definition that came in by
 * paste from a drawing with other units carries the same name, description and objects at another size: reusing it
 * for a new insert would make the part that many times too large or too small.
 */
export function sameBlockSize(a: BlockDefinition, b: BlockDefinition): boolean {
  const pa = computeBlockLocalBounds(a);
  const pb = computeBlockLocalBounds(b);
  const tol = 1e-5 * Math.max(pa.width, pa.height, pb.width, pb.height);
  return Math.abs(pa.width - pb.width) <= tol && Math.abs(pa.height - pb.height) <= tol &&
    Math.abs(pa.minX - pb.minX) <= tol && Math.abs(pa.minY - pb.minY) <= tol;
}

export type SymbolBatchLayout = 'row' | 'grid' | 'stack';

export interface BatchSymbolInsertRequest {
  symbol: ExpandedSymbolItem;
  quantity?: number;
}

export interface BatchSymbolInsertOptions {
  position: Point2D;
  scale?: number;
  rotationRad?: number;
  layout?: SymbolBatchLayout;
  /** Optional explicit spacing gap between symbols in drawing units. Omit or <= 0 for automatic spacing. */
  gap?: number;
  /** Columns per row when `layout === 'grid'`. Defaults to auto (up to 4). */
  gridColumns?: number;
}

export interface BatchSymbolInsertResult {
  doc: CadDocument;
  insertIds: string[];
  placedCount: number;
  nextAnchor: Point2D;
  blockNames: string[];
}

/**
 * Insert one or more symbols (including multiples of the same symbol) in a single atomic
 * document update with automatic non-overlapping row/grid layout derived from each block's
 * scaled & rotated bounding box.
 */
export function insertExpandedSymbolsBatch(
  doc: CadDocument,
  requests: ReadonlyArray<BatchSymbolInsertRequest>,
  options: BatchSymbolInsertOptions,
): BatchSymbolInsertResult {
  const scale = Number.isFinite(options.scale) && (options.scale as number) > 0 ? (options.scale as number) : 1;
  const rotationRad = Number.isFinite(options.rotationRad) ? (options.rotationRad as number) : 0;
  const layout: SymbolBatchLayout = options.layout ?? 'row';
  const startPos: Point2D = { x: options.position.x, y: options.position.y };

  const expanded: ExpandedSymbolItem[] = [];
  for (const req of requests) {
    const qty = Math.max(1, Math.min(50, Math.round(req.quantity ?? 1)));
    for (let i = 0; i < qty; i++) {
      expanded.push(req.symbol);
    }
  }

  if (expanded.length === 0) {
    return { doc, insertIds: [], placedCount: 0, nextAnchor: startPos, blockNames: [] };
  }

  const scales = expanded.map(sym => options.scale === undefined ? surfaceScale(sym.block, doc.dimStyle) ?? scale : scale);
  const boundsList = expanded.map((sym, i) => computeBlockLocalBounds(sym.block, rotationRad, scales[i]));
  const avgSpan =
    boundsList.reduce((acc, b) => acc + Math.max(b.width, b.height), 0) / boundsList.length;
  const effectiveGap =
    typeof options.gap === 'number' && Number.isFinite(options.gap) && options.gap > 0
      ? options.gap
      : Math.max(15 * scale, avgSpan * 0.25);

  const placements: Point2D[] = new Array(expanded.length);
  let nextAnchor: Point2D = { x: startPos.x, y: startPos.y };

  if (layout === 'stack') {
    for (let i = 0; i < expanded.length; i++) {
      placements[i] = { x: startPos.x, y: startPos.y };
    }
    const lastBounds = boundsList[boundsList.length - 1];
    nextAnchor = {
      x: Number((startPos.x + lastBounds.width + effectiveGap).toFixed(2)),
      y: startPos.y,
    };
  } else if (layout === 'row') {
    let cursorRight = startPos.x;
    for (let i = 0; i < expanded.length; i++) {
      const b = boundsList[i];
      if (i === 0) {
        placements[i] = { x: startPos.x, y: startPos.y };
        cursorRight = startPos.x + b.maxX + effectiveGap;
      } else {
        const px = cursorRight - b.minX;
        placements[i] = { x: Number(px.toFixed(4)), y: startPos.y };
        cursorRight = px + b.maxX + effectiveGap;
      }
    }
    nextAnchor = { x: Number(cursorRight.toFixed(2)), y: startPos.y };
  } else {
    const cols =
      typeof options.gridColumns === 'number' && options.gridColumns >= 1
        ? Math.round(options.gridColumns)
        : Math.max(1, Math.min(4, Math.ceil(Math.sqrt(expanded.length))));
    const numRows = Math.ceil(expanded.length / cols);
    let currentRowY = startPos.y;
    let lastRowBottom = startPos.y;
    let firstRowRight = startPos.x;

    for (let r = 0; r < numRows; r++) {
      const rowStart = r * cols;
      const rowEnd = Math.min(expanded.length, rowStart + cols);
      let rowMaxTop = -Infinity;
      let rowMinBottom = Infinity;
      for (let i = rowStart; i < rowEnd; i++) {
        if (boundsList[i].maxY > rowMaxTop) rowMaxTop = boundsList[i].maxY;
        if (boundsList[i].minY < rowMinBottom) rowMinBottom = boundsList[i].minY;
      }
      if (r > 0) {
        currentRowY = lastRowBottom - effectiveGap - rowMaxTop;
      }

      let cursorRight = startPos.x;
      for (let i = rowStart; i < rowEnd; i++) {
        const b = boundsList[i];
        if (i === rowStart) {
          placements[i] = { x: startPos.x, y: Number(currentRowY.toFixed(4)) };
          cursorRight = startPos.x + b.maxX + effectiveGap;
        } else {
          const px = cursorRight - b.minX;
          placements[i] = { x: Number(px.toFixed(4)), y: Number(currentRowY.toFixed(4)) };
          cursorRight = px + b.maxX + effectiveGap;
        }
      }
      if (r === 0) firstRowRight = cursorRight;
      lastRowBottom = currentRowY + rowMinBottom;
    }

    nextAnchor = {
      x: numRows === 1 ? Number(firstRowRight.toFixed(2)) : startPos.x,
      y: numRows === 1 ? startPos.y : Number((lastRowBottom - effectiveGap).toFixed(2)),
    };
  }

  let nextBlocks = doc.blocks;
  const resolvedKeyBySymbolId = new Map<string, string>();
  const addedInserts: InsertEntity[] = [];
  const blockNames: string[] = [];

  for (let i = 0; i < expanded.length; i++) {
    const sym = expanded[i];
    let blockKey = resolvedKeyBySymbolId.get(sym.id);
    if (!blockKey) {
      blockKey = sym.block.name;
      const existing = nextBlocks[blockKey];
      if (existing && (existing.description !== sym.block.description || !sameBlockSize(existing, sym.block))) {
        let n = 2;
        while (nextBlocks[`${blockKey}_${n}`]) n++;
        blockKey = `${blockKey}_${n}`;
      }
      if (!nextBlocks[blockKey]) {
        const cloned = structuredClone(sym.block);
        cloned.name = blockKey;
        nextBlocks = { ...nextBlocks, [blockKey]: cloned };
      }
      resolvedKeyBySymbolId.set(sym.id, blockKey);
    }

    const def = nextBlocks[blockKey];
    const attributes = attributeDefaultValues(def.attDefs);

    const insertEntity: InsertEntity = {
      ...makeBaseProps(doc),
      type: 'insert',
      blockName: blockKey,
      position: placements[i],
      scaleX: scales[i],
      scaleY: scales[i],
      rotation: rotationRad,
      ...(attributes ? { attributes } : {}),
    };
    addedInserts.push(insertEntity);
    blockNames.push(blockKey);
  }

  return {
    doc: {
      ...doc,
      blocks: nextBlocks,
      entities: [...doc.entities, ...addedInserts],
      modifiedAt: new Date().toISOString(),
    },
    insertIds: addedInserts.map((e) => e.id),
    placedCount: addedInserts.length,
    nextAnchor,
    blockNames,
  };
}
