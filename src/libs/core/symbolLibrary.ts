import { isSurfaceFinish, surfaceScale } from './surfaceFinish';
import { DEG2RAD, Point2D, polarPoint } from '@geom/index';
import {
  BlockDefinition,
  CadDocument,
  CadEntity,
  InsertEntity,
  LinetypeName,
} from './types';
import { attributeDefaultValues, makeBaseProps } from './entityOps';
import { METRIC_FASTENER_TABLE } from './isoFasteners';

export interface SymbolLibraryItem {
  id: string;
  category: 'Architectural' | 'Mechanical' | 'Electrical' | 'Annotation';
  name: string;
  description: string;
  block: BlockDefinition;
}

function symBase(
  symbolId: string,
  index: number,
  linetype: LinetypeName = 'BYLAYER',
): {
  id: string;
  layer: string;
  color: string;
  linetype: LinetypeName;
  lineweight: number;
  ltscale: number;
  visible: boolean;
} {
  return {
    id: `sym_${symbolId}_${index}`,
    layer: '0',
    color: 'BYBLOCK',
    linetype,
    lineweight: -1,
    ltscale: 1,
    visible: true,
  };
}

function regularPolygonVertices(
  center: Point2D,
  circumRadius: number,
  sides: number,
  startAngleRad = 0,
): Array<{ x: number; y: number }> {
  const pts: Array<{ x: number; y: number }> = [];
  for (let i = 0; i < sides; i++) {
    const a = startAngleRad + (i * Math.PI * 2) / sides;
    pts.push({
      x: Number((center.x + circumRadius * Math.cos(a)).toFixed(4)),
      y: Number((center.y + circumRadius * Math.sin(a)).toFixed(4)),
    });
  }
  return pts;
}

// ============================================================================
// ARCHITECTURAL SYMBOLS (8)
// ============================================================================

const doorSingle90: SymbolLibraryItem = {
  id: 'DOOR-SINGLE-90',
  category: 'Architectural',
  name: 'Single Swing Door (90)',
  description: 'Dynamic 90-unit single swing door with flip and width-stretch grips.',
  block: {
    name: 'DOOR-SINGLE-90',
    basePoint: { x: 0, y: 0 },
    description: 'Dynamic 90-unit architectural swing door',
    entities: [
      // Hinge jamb
      {
        ...symBase('DOOR-SINGLE-90', 1),
        type: 'polyline',
        vertices: [
          { x: -4, y: -5 },
          { x: 0, y: -5 },
          { x: 0, y: 5 },
          { x: -4, y: 5 },
        ],
        closed: true,
      },
      // Latch jamb (shifts cleanly with stretch_width at x >= 90)
      {
        ...symBase('DOOR-SINGLE-90', 2),
        type: 'polyline',
        vertices: [
          { x: 90, y: -5 },
          { x: 94, y: -5 },
          { x: 94, y: 5 },
          { x: 90, y: 5 },
        ],
        closed: true,
      },
      // Door panel leaf along X (0..90)
      {
        ...symBase('DOOR-SINGLE-90', 3),
        type: 'polyline',
        vertices: [
          { x: 0, y: 0 },
          { x: 90, y: 0 },
          { x: 90, y: 4 },
          { x: 0, y: 4 },
        ],
        closed: true,
      },
      // 90-degree dashed swing arc
      {
        ...symBase('DOOR-SINGLE-90', 4, 'DASHED'),
        type: 'arc',
        center: { x: 0, y: 0 },
        radius: 90,
        startAngle: 0,
        endAngle: Math.PI * 0.5,
      },
    ],
    dynamicParams: [
      {
        id: 'flip_x',
        kind: 'flip',
        name: 'Flip Hinge Side',
        position: { x: 45, y: -10 },
        axis: 'x',
      },
      {
        id: 'flip_y',
        kind: 'flip',
        name: 'Flip Swing Direction',
        position: { x: -10, y: 45 },
        axis: 'y',
      },
      {
        id: 'stretch_width',
        kind: 'stretch',
        name: 'Door Width',
        position: { x: 90, y: 0 },
        axis: 'x',
      },
    ],
  },
};

const doorDouble180: SymbolLibraryItem = {
  id: 'DOOR-DOUBLE-180',
  category: 'Architectural',
  name: 'Double Swing Door (180)',
  description: '180-unit double leaf architectural swing door with dual swing arcs.',
  block: {
    name: 'DOOR-DOUBLE-180',
    basePoint: { x: 0, y: 0 },
    description: '180-unit double leaf swing door',
    autoWipeout: true,
    entities: [
      // Left jamb
      {
        ...symBase('DOOR-DOUBLE-180', 1),
        type: 'polyline',
        vertices: [
          { x: -4, y: -5 },
          { x: 0, y: -5 },
          { x: 0, y: 5 },
          { x: -4, y: 5 },
        ],
        closed: true,
      },
      // Right jamb
      {
        ...symBase('DOOR-DOUBLE-180', 2),
        type: 'polyline',
        vertices: [
          { x: 180, y: -5 },
          { x: 184, y: -5 },
          { x: 184, y: 5 },
          { x: 180, y: 5 },
        ],
        closed: true,
      },
      // Left leaf (open 90 deg)
      {
        ...symBase('DOOR-DOUBLE-180', 3),
        type: 'polyline',
        vertices: [
          { x: 0, y: 0 },
          { x: 4, y: 0 },
          { x: 4, y: 90 },
          { x: 0, y: 90 },
        ],
        closed: true,
      },
      // Right leaf (open 90 deg)
      {
        ...symBase('DOOR-DOUBLE-180', 4),
        type: 'polyline',
        vertices: [
          { x: 176, y: 0 },
          { x: 180, y: 0 },
          { x: 180, y: 90 },
          { x: 176, y: 90 },
        ],
        closed: true,
      },
      // Left swing arc
      {
        ...symBase('DOOR-DOUBLE-180', 5, 'DASHED'),
        type: 'arc',
        center: { x: 0, y: 0 },
        radius: 90,
        startAngle: 0,
        endAngle: Math.PI * 0.5,
      },
      // Right swing arc
      {
        ...symBase('DOOR-DOUBLE-180', 6, 'DASHED'),
        type: 'arc',
        center: { x: 180, y: 0 },
        radius: 90,
        startAngle: Math.PI * 0.5,
        endAngle: Math.PI,
      },
    ],
  },
};

const window120: SymbolLibraryItem = {
  id: 'WINDOW-120',
  category: 'Architectural',
  name: 'Double-Glazed Window (120)',
  description: '120-unit double-glazed casement window with center mullion and sill.',
  block: {
    name: 'WINDOW-120',
    basePoint: { x: 0, y: 0 },
    description: '120-unit double-glazed architectural window',
    // Frame is drawn -10..10 deep (vertically centred on basePoint y=0, matching door symbols)
    wallCenterY: 0,
    entities: [
      // Outer sill & wall frame
      {
        ...symBase('WINDOW-120', 1),
        type: 'polyline',
        vertices: [
          { x: 0, y: -10 },
          { x: 120, y: -10 },
          { x: 120, y: 10 },
          { x: 0, y: 10 },
        ],
        closed: true,
      },
      // Left mullion
      {
        ...symBase('WINDOW-120', 2),
        type: 'polyline',
        vertices: [
          { x: 0, y: -6 },
          { x: 6, y: -6 },
          { x: 6, y: 6 },
          { x: 0, y: 6 },
        ],
        closed: true,
      },
      // Center mullion
      {
        ...symBase('WINDOW-120', 3),
        type: 'polyline',
        vertices: [
          { x: 57, y: -6 },
          { x: 63, y: -6 },
          { x: 63, y: 6 },
          { x: 57, y: 6 },
        ],
        closed: true,
      },
      // Right mullion
      {
        ...symBase('WINDOW-120', 4),
        type: 'polyline',
        vertices: [
          { x: 114, y: -6 },
          { x: 120, y: -6 },
          { x: 120, y: 6 },
          { x: 114, y: 6 },
        ],
        closed: true,
      },
      // Double glazing panes (left & right)
      { ...symBase('WINDOW-120', 5), type: 'line', p1: { x: 6, y: -1.5 }, p2: { x: 57, y: -1.5 } },
      { ...symBase('WINDOW-120', 6), type: 'line', p1: { x: 6, y: 1.5 }, p2: { x: 57, y: 1.5 } },
      { ...symBase('WINDOW-120', 7), type: 'line', p1: { x: 63, y: -1.5 }, p2: { x: 114, y: -1.5 } },
      { ...symBase('WINDOW-120', 8), type: 'line', p1: { x: 63, y: 1.5 }, p2: { x: 114, y: 1.5 } },
    ],
  },
};

const wcToilet: SymbolLibraryItem = {
  id: 'WC-TOILET',
  category: 'Architectural',
  name: 'WC Toilet Fixture',
  description: 'Plan-view water closet with cistern tank, dual-flush button, and elongated bowl.',
  block: {
    name: 'WC-TOILET',
    basePoint: { x: 0, y: 0 },
    description: 'Plan-view WC toilet fixture',
    entities: [
      // Cistern tank
      {
        ...symBase('WC-TOILET', 1),
        type: 'polyline',
        vertices: [
          { x: -20, y: 0 },
          { x: 20, y: 0 },
          { x: 20, y: 18 },
          { x: -20, y: 18 },
        ],
        closed: true,
      },
      // Dual-flush button
      { ...symBase('WC-TOILET', 2), type: 'circle', center: { x: 0, y: 9 }, radius: 3 },
      { ...symBase('WC-TOILET', 3), type: 'line', p1: { x: 0, y: 6 }, p2: { x: 0, y: 12 } },
      // Outer elongated bowl
      {
        ...symBase('WC-TOILET', 4),
        type: 'ellipse',
        center: { x: 0, y: 44 },
        rx: 19,
        ry: 26,
        rotation: 0,
      },
      // Inner seat opening
      {
        ...symBase('WC-TOILET', 5),
        type: 'ellipse',
        center: { x: 0, y: 46 },
        rx: 14,
        ry: 19,
        rotation: 0,
      },
    ],
  },
};

const sinkBasin: SymbolLibraryItem = {
  id: 'SINK-BASIN',
  category: 'Architectural',
  name: 'Lavatory Sink Basin',
  description: 'Wall-mounted vanity sink basin with mixer faucet, handles, and drain.',
  block: {
    name: 'SINK-BASIN',
    basePoint: { x: 0, y: 0 },
    description: 'Wall-mounted vanity sink basin',
    entities: [
      // Outer counter deck
      {
        ...symBase('SINK-BASIN', 1),
        type: 'polyline',
        vertices: [
          { x: -30, y: 0 },
          { x: 30, y: 0 },
          { x: 30, y: 46 },
          { x: -30, y: 46 },
        ],
        closed: true,
      },
      // Oval basin bowl
      {
        ...symBase('SINK-BASIN', 2),
        type: 'ellipse',
        center: { x: 0, y: 26 },
        rx: 22,
        ry: 14,
        rotation: 0,
      },
      // Drain waste
      { ...symBase('SINK-BASIN', 3), type: 'circle', center: { x: 0, y: 22 }, radius: 2.5 },
      // Faucet spout & hot/cold taps
      {
        ...symBase('SINK-BASIN', 4),
        type: 'polyline',
        vertices: [
          { x: -1.5, y: 4 },
          { x: 1.5, y: 4 },
          { x: 1.5, y: 16 },
          { x: -1.5, y: 16 },
        ],
        closed: true,
      },
      { ...symBase('SINK-BASIN', 5), type: 'circle', center: { x: -8, y: 6 }, radius: 2 },
      { ...symBase('SINK-BASIN', 6), type: 'circle', center: { x: 8, y: 6 }, radius: 2 },
    ],
  },
};

const deskChair: SymbolLibraryItem = {
  id: 'DESK-CHAIR',
  category: 'Architectural',
  name: 'Workstation Desk & Chair',
  description: 'Office workstation desk with widescreen monitor and ergonomic swivel chair.',
  block: {
    name: 'DESK-CHAIR',
    basePoint: { x: 0, y: 0 },
    description: 'Office desk and ergonomic chair',
    entities: [
      // Desk top
      {
        ...symBase('DESK-CHAIR', 1),
        type: 'polyline',
        vertices: [
          { x: 0, y: 0 },
          { x: 150, y: 0 },
          { x: 150, y: 75 },
          { x: 0, y: 75 },
        ],
        closed: true,
      },
      // Monitor display
      {
        ...symBase('DESK-CHAIR', 2),
        type: 'polyline',
        vertices: [
          { x: 45, y: 56 },
          { x: 105, y: 56 },
          { x: 105, y: 63 },
          { x: 45, y: 63 },
        ],
        closed: true,
      },
      // Chair seat cushion
      { ...symBase('DESK-CHAIR', 3), type: 'circle', center: { x: 75, y: -26 }, radius: 20 },
      // Ergonomic backrest arc
      {
        ...symBase('DESK-CHAIR', 4),
        type: 'arc',
        center: { x: 75, y: -26 },
        radius: 26,
        startAngle: 205 * DEG2RAD,
        endAngle: 335 * DEG2RAD,
      },
      // Left & right armrests
      { ...symBase('DESK-CHAIR', 5), type: 'line', p1: { x: 52, y: -18 }, p2: { x: 52, y: -34 } },
      { ...symBase('DESK-CHAIR', 6), type: 'line', p1: { x: 98, y: -18 }, p2: { x: 98, y: -34 } },
    ],
  },
};

const sofa3Seat: SymbolLibraryItem = {
  id: 'SOFA-3SEAT',
  category: 'Architectural',
  name: '3-Seat Lounge Sofa',
  description: '210-unit three-seat lounge sofa with upholstered backrest and armrests.',
  block: {
    name: 'SOFA-3SEAT',
    basePoint: { x: 0, y: 0 },
    description: 'Three-seat lounge sofa',
    autoWipeout: true,
    entities: [
      // Outer frame
      {
        ...symBase('SOFA-3SEAT', 1),
        type: 'polyline',
        vertices: [
          { x: 0, y: 0 },
          { x: 210, y: 0 },
          { x: 210, y: 85 },
          { x: 0, y: 85 },
        ],
        closed: true,
      },
      // Backrest cushion
      { ...symBase('SOFA-3SEAT', 2), type: 'line', p1: { x: 18, y: 67 }, p2: { x: 192, y: 67 } },
      // Left & right armrests
      { ...symBase('SOFA-3SEAT', 3), type: 'line', p1: { x: 18, y: 0 }, p2: { x: 18, y: 67 } },
      { ...symBase('SOFA-3SEAT', 4), type: 'line', p1: { x: 192, y: 0 }, p2: { x: 192, y: 67 } },
      // Seat cushion dividers (3 equal cushions across 18..192 -> 58 each)
      { ...symBase('SOFA-3SEAT', 5), type: 'line', p1: { x: 76, y: 0 }, p2: { x: 76, y: 67 } },
      { ...symBase('SOFA-3SEAT', 6), type: 'line', p1: { x: 134, y: 0 }, p2: { x: 134, y: 67 } },
    ],
  },
};

const northArrow: SymbolLibraryItem = {
  id: 'NORTH-ARROW',
  category: 'Architectural',
  name: 'Compass North Arrow',
  description: 'Architectural plan North arrow compass rose with cardinal ticks and N label.',
  block: {
    name: 'NORTH-ARROW',
    basePoint: { x: 0, y: 0 },
    description: 'Plan North arrow symbol',
    entities: [
      { ...symBase('NORTH-ARROW', 1), type: 'circle', center: { x: 0, y: 0 }, radius: 15 },
      { ...symBase('NORTH-ARROW', 2), type: 'line', p1: { x: -18, y: 0 }, p2: { x: 18, y: 0 } },
      { ...symBase('NORTH-ARROW', 3), type: 'line', p1: { x: 0, y: -18 }, p2: { x: 0, y: 24 } },
      // Compass pointer chevron
      {
        ...symBase('NORTH-ARROW', 4),
        type: 'polyline',
        vertices: [
          { x: 0, y: 24 },
          { x: -6, y: -8 },
          { x: 0, y: -3 },
          { x: 6, y: -8 },
        ],
        closed: true,
      },
      // North indicator text
      {
        ...symBase('NORTH-ARROW', 5),
        type: 'text',
        position: { x: 0, y: 27 },
        text: 'N',
        height: 7,
        rotation: 0,
        align: 'center',
        bold: true,
      },
    ],
  },
};

// ============================================================================
// MECHANICAL SYMBOLS (3 active + legacy ISO fastener fallbacks)
// ============================================================================

const M12_SPEC = METRIC_FASTENER_TABLE.M12;
const M12_CIRCUMRADIUS = M12_SPEC.s / Math.sqrt(3); // ISO 4017/4032 M12 across-flats s=18mm

/**
 * Legacy static fastener blocks retained ONLY for backwards-compatible
 * `insertLibrarySymbol(doc, legacyId, ...)` calls. Visible browsing uses the
 * full parametric ISO/DIN M3–M24 generator (`standardParts.ts` / `STDPART`).
 */
const hexBoltM12: SymbolLibraryItem = {
  id: 'HEX-BOLT-M12',
  category: 'Mechanical',
  name: 'ISO M12 Hex Bolt',
  description: 'M12 hexagon head bolt plan symbol with PART_NO and MATERIAL attributes.',
  block: {
    name: 'HEX-BOLT-M12',
    basePoint: { x: 0, y: 0 },
    description: 'ISO 4017 M12 hex bolt with BOM attributes',
    entities: [
      // Hexagon head (s = 18mm)
      {
        ...symBase('HEX-BOLT-M12', 1),
        type: 'polyline',
        vertices: regularPolygonVertices({ x: 0, y: 0 }, M12_CIRCUMRADIUS, 6, 0),
        closed: true,
      },
      // Head washer-face chamfer circle
      { ...symBase('HEX-BOLT-M12', 2), type: 'circle', center: { x: 0, y: 0 }, radius: 8.6 },
      // M12 nominal shank circle (d = 12mm -> r = 6mm)
      { ...symBase('HEX-BOLT-M12', 3), type: 'circle', center: { x: 0, y: 0 }, radius: 6 },
      // ISO 3/4 thread root arc
      {
        ...symBase('HEX-BOLT-M12', 4),
        type: 'arc',
        center: { x: 0, y: 0 },
        radius: 5.1,
        startAngle: 45 * DEG2RAD,
        endAngle: 315 * DEG2RAD,
      },
      // Centerlines
      { ...symBase('HEX-BOLT-M12', 5, 'CENTER'), type: 'line', p1: { x: -12, y: 0 }, p2: { x: 12, y: 0 } },
      { ...symBase('HEX-BOLT-M12', 6, 'CENTER'), type: 'line', p1: { x: 0, y: -12 }, p2: { x: 0, y: 12 } },
    ],
    attDefs: [
      {
        tag: 'PART_NO',
        prompt: 'Bolt Part Number',
        defaultValue: 'ISO4017-M12x40',
        position: { x: 14, y: 3 },
        height: 3.5,
      },
      {
        tag: 'MATERIAL',
        prompt: 'Material Specification',
        defaultValue: 'A4-80',
        position: { x: 14, y: -4 },
        height: 3.0,
      },
    ],
  },
};

const hexNutM12: SymbolLibraryItem = {
  id: 'HEX-NUT-M12',
  category: 'Mechanical',
  name: 'ISO M12 Hex Nut',
  description: 'ISO 4032 M12 hexagon nut with chamfer circle and internal tapped thread.',
  block: {
    name: 'HEX-NUT-M12',
    basePoint: { x: 0, y: 0 },
    description: 'ISO 4032 M12 hex nut',
    entities: [
      {
        ...symBase('HEX-NUT-M12', 1),
        type: 'polyline',
        vertices: regularPolygonVertices({ x: 0, y: 0 }, M12_CIRCUMRADIUS, 6, 0),
        closed: true,
      },
      // Chamfer circle
      { ...symBase('HEX-NUT-M12', 2), type: 'circle', center: { x: 0, y: 0 }, radius: 8.6 },
      // Tapped minor bore (d1 ~ 10.1mm -> r = 5.05mm)
      { ...symBase('HEX-NUT-M12', 3), type: 'circle', center: { x: 0, y: 0 }, radius: 5.05 },
      // Tapped major thread 3/4 arc (r = 6mm)
      {
        ...symBase('HEX-NUT-M12', 4),
        type: 'arc',
        center: { x: 0, y: 0 },
        radius: 6,
        startAngle: 45 * DEG2RAD,
        endAngle: 315 * DEG2RAD,
      },
      { ...symBase('HEX-NUT-M12', 5, 'CENTER'), type: 'line', p1: { x: -12, y: 0 }, p2: { x: 12, y: 0 } },
      { ...symBase('HEX-NUT-M12', 6, 'CENTER'), type: 'line', p1: { x: 0, y: -12 }, p2: { x: 0, y: 12 } },
    ],
  },
};

const ballBearingEntities: CadEntity[] = [
  // Outer ring OD (6204: Ø47 -> r=23.5)
  { ...symBase('BALL-BEARING', 1), type: 'circle', center: { x: 0, y: 0 }, radius: 23.5 },
  // Outer raceway
  { ...symBase('BALL-BEARING', 2), type: 'circle', center: { x: 0, y: 0 }, radius: 19 },
  // Inner raceway
  { ...symBase('BALL-BEARING', 3), type: 'circle', center: { x: 0, y: 0 }, radius: 13 },
  // Shaft bore ID (Ø20 -> r=10)
  { ...symBase('BALL-BEARING', 4), type: 'circle', center: { x: 0, y: 0 }, radius: 10 },
  // Pitch circle
  { ...symBase('BALL-BEARING', 5, 'CENTER'), type: 'circle', center: { x: 0, y: 0 }, radius: 16 },
  // 8 rolling elements
  ...[0, 45, 90, 135, 180, 225, 270, 315].map((deg, idx) => ({
    ...symBase('BALL-BEARING', 6 + idx),
    type: 'circle' as const,
    center: polarPoint({ x: 0, y: 0 }, 16, deg * DEG2RAD),
    radius: 2.8,
  })),
  { ...symBase('BALL-BEARING', 14, 'CENTER'), type: 'line', p1: { x: -26, y: 0 }, p2: { x: 26, y: 0 } },
  { ...symBase('BALL-BEARING', 15, 'CENTER'), type: 'line', p1: { x: 0, y: -26 }, p2: { x: 0, y: 26 } },
];

const ballBearing: SymbolLibraryItem = {
  id: 'BALL-BEARING',
  category: 'Mechanical',
  name: 'Radial Ball Bearing',
  description: 'Deep-groove radial ball bearing axial view with races, pitch circle, and 8 balls.',
  block: {
    name: 'BALL-BEARING',
    basePoint: { x: 0, y: 0 },
    description: 'Deep-groove radial ball bearing',
    entities: ballBearingEntities,
  },
};

function surfaceFinish(variant: 'any' | 'remove' | 'keep'): SymbolLibraryItem {
  const id = 'SURFACE-FINISH' + (variant === 'remove' ? '' : '-' + variant.toUpperCase());
  const name = variant === 'any' ? 'Surface finish · Any process'
    : variant === 'remove' ? 'Surface finish · Remove material' : 'Surface finish · No removal';
  const h = 2.5;
  const half = Math.sqrt(3) * h;
  const entities: CadEntity[] = [{
    ...symBase(id, 1),
    type: 'polyline',
    vertices: [{ x: -half, y: 3 * h }, { x: 0, y: 0 }, { x: 2 * half, y: 6 * h }, { x: 10 * h, y: 6 * h }],
    closed: false,
  }];
  if (variant === 'remove') {
    entities.push({ ...symBase(id, 2), type: 'line', p1: { x: -half, y: 3 * h }, p2: { x: half, y: 3 * h } });
  } else if (variant === 'keep') {
    // At 60 degrees a circle centred two radii from the tip touches both legs.
    entities.push({ ...symBase(id, 2), type: 'circle', center: { x: 0, y: 2 * h }, radius: h });
  }
  return {
    id, name, category: 'Mechanical', description: name,
    block: {
      name: id, basePoint: { x: 0, y: 0 }, description: name, entities,
      attDefs: [
        { tag: 'ROUGHNESS', prompt: 'Ra / Rz / N', defaultValue: '', position: { x: 4 * h, y: 4.5 * h }, height: h },
        { tag: 'PROCESS', prompt: 'Process (optional)', defaultValue: '', position: { x: 4 * h, y: 6.5 * h }, height: h },
      ],
    },
  };
}

const weldFillet: SymbolLibraryItem = {
  id: 'WELD-FILLET',
  category: 'Mechanical',
  name: 'Fillet Weld Symbol',
  description: 'AWS/ISO fillet weld leader arrow, reference line, and perpendicular fillet flag.',
  block: {
    name: 'WELD-FILLET',
    basePoint: { x: 0, y: 0 },
    description: 'Fillet weld callout symbol',
    entities: [
      // Arrowhead at joint (0,0)
      {
        ...symBase('WELD-FILLET', 1),
        type: 'polyline',
        vertices: [
          { x: 0, y: 0 },
          { x: 4.2, y: 1.8 },
          { x: 1.8, y: 4.2 },
        ],
        closed: true,
      },
      // Leader + horizontal reference line
      {
        ...symBase('WELD-FILLET', 2),
        type: 'polyline',
        vertices: [
          { x: 0, y: 0 },
          { x: 12, y: 12 },
          { x: 42, y: 12 },
        ],
        closed: false,
      },
      // Fillet right-triangle symbol on reference line
      {
        ...symBase('WELD-FILLET', 3),
        type: 'polyline',
        vertices: [
          { x: 22, y: 12 },
          { x: 22, y: 20 },
          { x: 30, y: 12 },
        ],
        closed: true,
      },
    ],
  },
};

// ============================================================================
// ELECTRICAL SYMBOLS (4)
// ============================================================================

const outletDuplex: SymbolLibraryItem = {
  id: 'OUTLET-DUPLEX',
  category: 'Electrical',
  name: 'Duplex Wall Outlet',
  description: 'Standard architectural duplex receptacle symbol with wall mount plate and prongs.',
  block: {
    name: 'OUTLET-DUPLEX',
    basePoint: { x: 0, y: 0 },
    description: 'Duplex wall power receptacle',
    entities: [
      { ...symBase('OUTLET-DUPLEX', 1), type: 'line', p1: { x: -8, y: 0 }, p2: { x: 8, y: 0 } },
      { ...symBase('OUTLET-DUPLEX', 2), type: 'circle', center: { x: 0, y: 10 }, radius: 6.5 },
      { ...symBase('OUTLET-DUPLEX', 3), type: 'line', p1: { x: -2.4, y: 0 }, p2: { x: -2.4, y: 16 } },
      { ...symBase('OUTLET-DUPLEX', 4), type: 'line', p1: { x: 2.4, y: 0 }, p2: { x: 2.4, y: 16 } },
    ],
  },
};

const switchSingle: SymbolLibraryItem = {
  id: 'SWITCH-SINGLE',
  category: 'Electrical',
  name: 'Single-Pole Switch',
  description: 'Single-pole lighting switch symbol with terminal circle and throw flag.',
  block: {
    name: 'SWITCH-SINGLE',
    basePoint: { x: 0, y: 0 },
    description: 'Single-pole light switch',
    entities: [
      { ...symBase('SWITCH-SINGLE', 1), type: 'circle', center: { x: 0, y: 0 }, radius: 3.5 },
      {
        ...symBase('SWITCH-SINGLE', 2),
        type: 'polyline',
        vertices: [
          { x: 2.1, y: 2.8 },
          { x: 10, y: 14 },
          { x: 13.5, y: 11.5 },
        ],
        closed: false,
      },
      {
        ...symBase('SWITCH-SINGLE', 3),
        type: 'text',
        position: { x: 8, y: 1 },
        text: 'S',
        height: 5,
        rotation: 0,
        align: 'left',
      },
    ],
  },
};

const lightCeiling: SymbolLibraryItem = {
  id: 'LIGHT-CEILING',
  category: 'Electrical',
  name: 'Ceiling Luminaire',
  description: 'Recessed/surface ceiling light fixture symbol with diagonal radiation ticks.',
  block: {
    name: 'LIGHT-CEILING',
    basePoint: { x: 0, y: 0 },
    description: 'Ceiling luminaire fixture',
    entities: [
      { ...symBase('LIGHT-CEILING', 1), type: 'circle', center: { x: 0, y: 0 }, radius: 8 },
      { ...symBase('LIGHT-CEILING', 2), type: 'circle', center: { x: 0, y: 0 }, radius: 3 },
      {
        ...symBase('LIGHT-CEILING', 3),
        type: 'line',
        p1: polarPoint({ x: 0, y: 0 }, 12, 225 * DEG2RAD),
        p2: polarPoint({ x: 0, y: 0 }, 12, 45 * DEG2RAD),
      },
      {
        ...symBase('LIGHT-CEILING', 4),
        type: 'line',
        p1: polarPoint({ x: 0, y: 0 }, 12, 315 * DEG2RAD),
        p2: polarPoint({ x: 0, y: 0 }, 12, 135 * DEG2RAD),
      },
    ],
  },
};

const groundEarth: SymbolLibraryItem = {
  id: 'GROUND-EARTH',
  category: 'Electrical',
  name: 'Protective Earth / Ground (PE)',
  description: 'IEC/IEEE protective earth ground symbol with vertical lead, 3 ground bars, and PE wire pin.',
  block: {
    name: 'GROUND-EARTH',
    basePoint: { x: 0, y: 0 },
    description: 'Protective earth ground symbol',
    entities: [
      { ...symBase('GROUND-EARTH', 1), type: 'line', p1: { x: 0, y: 0 }, p2: { x: 0, y: -10 } },
      { ...symBase('GROUND-EARTH', 2), type: 'line', p1: { x: -10, y: -10 }, p2: { x: 10, y: -10 } },
      { ...symBase('GROUND-EARTH', 3), type: 'line', p1: { x: -6.5, y: -14 }, p2: { x: 6.5, y: -14 } },
      { ...symBase('GROUND-EARTH', 4), type: 'line', p1: { x: -3, y: -18 }, p2: { x: 3, y: -18 } },
    ],
    connectionPins: [
      { id: 'PE', name: 'PE', position: { x: 0, y: 0 }, direction: 'up' },
    ],
  },
};

// ============================================================================
// ANNOTATION SYMBOLS (2)
// ============================================================================

const sectionCallout: SymbolLibraryItem = {
  id: 'SECTION-CALLOUT',
  category: 'Annotation',
  name: 'Section Callout Bubble',
  description: 'Split section callout bubble with directional arrow and DETAIL / SHEET attributes.',
  block: {
    name: 'SECTION-CALLOUT',
    basePoint: { x: 0, y: 0 },
    description: 'Architectural section callout with DETAIL and SHEET attributes',
    entities: [
      { ...symBase('SECTION-CALLOUT', 1), type: 'circle', center: { x: 0, y: 0 }, radius: 12 },
      { ...symBase('SECTION-CALLOUT', 2), type: 'line', p1: { x: -12, y: 0 }, p2: { x: 12, y: 0 } },
      // Directional pointer hood
      {
        ...symBase('SECTION-CALLOUT', 3),
        type: 'polyline',
        vertices: [
          { x: -8.4853, y: 8.4853 },
          { x: 0, y: 18 },
          { x: 8.4853, y: 8.4853 },
        ],
        closed: false,
      },
    ],
    attDefs: [
      {
        tag: 'DETAIL',
        prompt: 'Detail / Section Identifier',
        defaultValue: 'A',
        position: { x: -2.2, y: 2.5 },
        height: 5.5,
      },
      {
        tag: 'SHEET',
        prompt: 'Target Sheet Number',
        defaultValue: 'A-201',
        position: { x: -7.5, y: -7.5 },
        height: 4.0,
      },
    ],
  },
};

const revisionTag: SymbolLibraryItem = {
  id: 'REVISION-TAG',
  category: 'Annotation',
  name: 'Revision Delta Tag',
  description: 'Equilateral revision triangle callout with REV attribute.',
  block: {
    name: 'REVISION-TAG',
    basePoint: { x: 0, y: 0 },
    description: 'Revision delta triangle with REV attribute',
    entities: [
      {
        ...symBase('REVISION-TAG', 1),
        type: 'polyline',
        vertices: [
          { x: -8, y: -4.6188 },
          { x: 8, y: -4.6188 },
          { x: 0, y: 9.2376 },
        ],
        closed: true,
      },
    ],
    attDefs: [
      {
        tag: 'REV',
        prompt: 'Revision Code',
        defaultValue: 'A',
        position: { x: -2.0, y: -2.2 },
        height: 5.0,
      },
    ],
  },
};

function makeLegacyIsoHexBolt(id: string, size: 'M6' | 'M10'): SymbolLibraryItem {
  const spec = METRIC_FASTENER_TABLE[size];
  const rCirc = spec.s / Math.sqrt(3); // ISO 4017 across flats (M6: s=10mm, M10: s=16mm)
  return {
    id,
    category: 'Mechanical',
    name: `ISO Hex Bolt ${size} Top`,
    description: `ISO 4017 ${size} hex bolt head top view (s=${spec.s}mm)`,
    block: {
      name: id,
      basePoint: { x: 0, y: 0 },
      description: `ISO 4017 ${size} hex bolt head top view (s=${spec.s}mm)`,
      entities: [
        { ...symBase(id, 1), type: 'circle', center: { x: 0, y: 0 }, radius: spec.d * 0.5 },
        { ...symBase(id, 2), type: 'circle', center: { x: 0, y: 0 }, radius: spec.s * 0.5 },
        {
          ...symBase(id, 3),
          type: 'polyline',
          closed: true,
          vertices: regularPolygonVertices({ x: 0, y: 0 }, rCirc, 6, 0),
        },
      ],
    },
  };
}

const M8_SPEC = METRIC_FASTENER_TABLE.M8;

const legacyTappedM8: SymbolLibraryItem = {
  id: 'MECH-TAPPED-M8',
  category: 'Mechanical',
  name: 'ISO Tapped Hole M8',
  description: 'M8 tapped hole with 3/4 outer thread arc',
  block: {
    name: 'MECH-TAPPED-M8',
    basePoint: { x: 0, y: 0 },
    description: 'M8 tapped hole with 3/4 outer thread arc',
    entities: [
      { ...symBase('MECH-TAPPED-M8', 1), type: 'circle', center: { x: 0, y: 0 }, radius: Number(((M8_SPEC.d - 1.0825 * M8_SPEC.pitch) * 0.5).toFixed(3)) },
      { ...symBase('MECH-TAPPED-M8', 2), type: 'arc', center: { x: 0, y: 0 }, radius: M8_SPEC.d * 0.5, startAngle: 0, endAngle: Math.PI * 1.5 },
      { ...symBase('MECH-TAPPED-M8', 3, 'CENTER'), type: 'line', p1: { x: -6, y: 0 }, p2: { x: 6, y: 0 } },
      { ...symBase('MECH-TAPPED-M8', 4, 'CENTER'), type: 'line', p1: { x: 0, y: -6 }, p2: { x: 0, y: 6 } },
    ],
  },
};

const legacyCboreM8: SymbolLibraryItem = {
  id: 'MECH-CBORE-M8',
  category: 'Mechanical',
  name: 'Counterbore Hole M8',
  description: 'ISO 273 M8 clearance + counterbore top view',
  block: {
    name: 'MECH-CBORE-M8',
    basePoint: { x: 0, y: 0 },
    description: 'ISO 273 M8 clearance + counterbore top view',
    entities: [
      { ...symBase('MECH-CBORE-M8', 1), type: 'circle', center: { x: 0, y: 0 }, radius: M8_SPEC.clearanceMedium * 0.5 },
      { ...symBase('MECH-CBORE-M8', 2), type: 'circle', center: { x: 0, y: 0 }, radius: M8_SPEC.cboreDia * 0.5 },
      { ...symBase('MECH-CBORE-M8', 3, 'CENTER'), type: 'line', p1: { x: -9, y: 0 }, p2: { x: 9, y: 0 } },
      { ...symBase('MECH-CBORE-M8', 4, 'CENTER'), type: 'line', p1: { x: 0, y: -9 }, p2: { x: 0, y: 9 } },
    ],
  },
};

/**
 * Legacy static fastener definitions (removed from the visible Symbol Library browse list
 * because ISO M3–M24 bolts, nuts, washers, cap screws, holes & gears are served parametrically
 * via `standardParts.ts` / `STDPART`). Retained for backwards-compatible `insertLibrarySymbol` calls.
 */
const LEGACY_FASTENER_SYMBOLS: ReadonlyArray<SymbolLibraryItem> = [
  hexBoltM12,
  hexNutM12,
  makeLegacyIsoHexBolt('MECH-BOLT-M6', 'M6'),
  makeLegacyIsoHexBolt('MECH-BOLT-M10', 'M10'),
  legacyTappedM8,
  legacyCboreM8,
];

/**
 * Backwards-compatible alias map for deduplicated V4 symbol IDs -> canonical `STANDARD_SYMBOL_LIBRARY` IDs.
 */
export const LEGACY_SYMBOL_ALIASES: Readonly<Record<string, string>> = {
  'ARCH-DOOR-DOUBLE': 'DOOR-DOUBLE-180',
  'PLUMB-TOILET': 'WC-TOILET',
  'PLUMB-BASIN': 'SINK-BASIN',
  'FURN-DESK-OFFICE': 'DESK-CHAIR',
  'FURN-SOFA-3': 'SOFA-3SEAT',
  'MECH-WELD-FILLET': 'WELD-FILLET',
  'ELEC-GROUND': 'GROUND-EARTH',
};

export const STANDARD_SYMBOL_LIBRARY: SymbolLibraryItem[] = [
  // Architectural & Interior / Plumbing core (8)
  doorSingle90,
  doorDouble180,
  window120,
  wcToilet,
  sinkBasin,
  deskChair,
  sofa3Seat,
  northArrow,
  // Mechanical (3 — ISO M3–M24 fasteners & gears are served parametrically via STDPART)
  ballBearing,
  surfaceFinish('any'),
  surfaceFinish('remove'),
  surfaceFinish('keep'),
  weldFillet,
  // Electrical (4)
  outletDuplex,
  switchSingle,
  lightCeiling,
  groundEarth,
  // Annotation (2)
  sectionCallout,
  revisionTag,
];

/**
 * Insert a built-in `STANDARD_SYMBOL_LIBRARY` symbol (or a backwards-compatible legacy
 * alias / legacy fastener ID) into `doc` at `position`, registering the `BlockDefinition`
 * in `doc.blocks` if needed and seeding default attribute values on the new `InsertEntity`.
 */
export function insertLibrarySymbol(
  doc: CadDocument,
  symbolId: string,
  position: Point2D,
  scale: number | undefined = undefined,
  rotationRad = 0,
): { doc: CadDocument; insertId: string } | null {
  const upper = symbolId.trim().toUpperCase();
  const canonicalUpper = LEGACY_SYMBOL_ALIASES[upper] ?? upper;
  const item =
    STANDARD_SYMBOL_LIBRARY.find(
      (s) =>
        s.id === symbolId ||
        s.block.name === symbolId ||
        s.id.toUpperCase() === canonicalUpper,
    ) ??
    LEGACY_FASTENER_SYMBOLS.find(
      (s) =>
        s.id === symbolId ||
        s.block.name === symbolId ||
        s.id.toUpperCase() === upper,
    );
  if (!item) return null;

  scale ??= surfaceScale(item.block, doc.dimStyle) ?? 1;
  let blockName = item.block.name;
  if (isSurfaceFinish(item.block)) {
    let n = 2;
    while (doc.blocks[blockName] && !isSurfaceFinish(doc.blocks[blockName])) blockName = item.block.name + '_' + n++;
  }
  const nextBlocks = doc.blocks[blockName]
    ? doc.blocks
    : {
        ...doc.blocks,
        [blockName]: { ...structuredClone(item.block), name: blockName },
      };

  const attributes = attributeDefaultValues(item.block.attDefs);

  const insertEntity: InsertEntity = {
    ...makeBaseProps(doc),
    type: 'insert',
    blockName,
    position: { x: position.x, y: position.y },
    scaleX: scale,
    scaleY: scale,
    rotation: rotationRad,
    ...(attributes ? { attributes } : {}),
  };

  return {
    doc: {
      ...doc,
      blocks: nextBlocks,
      entities: [...doc.entities, insertEntity],
      modifiedAt: new Date().toISOString(),
    },
    insertId: insertEntity.id,
  };
}
