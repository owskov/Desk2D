import { DEG2RAD, Point2D, polarPoint } from '@geom/index';
import {
  BlockDefinition,
  CadDocument,
  CadEntity,
  createBlankDocument,
  Layer,
} from './types';
import { createId } from './entityOps';

/**
 * Architectural 2D Floor Plan Sample Drawing (Metric mm / cm scaled in readable mm-like units)
 * Demonstrates: Walls (polylines), Doors (blocks with swing arcs), Windows, Furniture Blocks,
 * Hatches (ANSI31, AR-BRICK, CROSS), Multi-Layer Color/Linetype organization, Text & Dimensions!
 */
export function createFloorPlanSample(): CadDocument {
  const doc = createBlankDocument('Studio_FloorPlan', 'mm');
  doc.settings.units = 'mm';
  doc.settings.gridSpacing = 50;
  doc.settings.snapSpacing = 25;
  doc.settings.textHeight = 18;
  doc.dimStyle.textHeight = 16;
  doc.dimStyle.arrowSize = 10;
  doc.dimStyle.extOffset = 6;
  doc.dimStyle.extExtend = 8;
  doc.dimStyle.precision = 0;

  const layers: Layer[] = [
    ...doc.layers,
    { name: 'A-WALL', color: '#f8fafc', linetype: 'CONTINUOUS', lineweight: 0.5, visible: true, frozen: false, locked: false, printable: true, description: 'Structural & Partition Walls' },
    { name: 'A-DOOR', color: '#fbbf24', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true, description: 'Doors & Swing Arcs' },
    { name: 'A-GLAZ', color: '#38bdf8', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true, description: 'Windows & Glazing' },
    { name: 'A-FURN', color: '#a78bfa', linetype: 'CONTINUOUS', lineweight: 0.18, visible: true, frozen: false, locked: false, printable: true, description: 'Furniture & Fixtures' },
  ];
  doc.layers = layers;
  doc.currentLayer = 'A-WALL';

  const base = (layer: string, color: string = 'BYLAYER', linetype: 'BYLAYER' | 'DASHED' | 'CENTER' = 'BYLAYER') => ({
    id: createId(),
    layer,
    color,
    linetype,
    lineweight: -1,
    ltscale: 1,
  });

  // Reusable Blocks: Door 900, Office Desk + Chair, Round Table
  const doorBlock: BlockDefinition = {
    name: 'DOOR-90',
    basePoint: { x: 0, y: 0 },
    description: '90-unit Architectural Swing Door',
    entities: [
      { ...base('A-DOOR'), type: 'polyline', vertices: [{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 90 }, { x: 0, y: 90 }], closed: true },
      { ...base('A-DOOR', 'BYLAYER', 'DASHED'), type: 'arc', center: { x: 0, y: 0 }, radius: 90, startAngle: 0, endAngle: Math.PI * 0.5 },
    ],
  };

  const deskBlock: BlockDefinition = {
    name: 'WORKSTATION',
    basePoint: { x: 0, y: 0 },
    description: 'Drafting Desk & Swivel Chair',
    entities: [
      { ...base('A-FURN'), type: 'polyline', vertices: [{ x: 0, y: 0 }, { x: 160, y: 0 }, { x: 160, y: 75 }, { x: 0, y: 75 }], closed: true },
      // Monitor
      { ...base('A-FURN'), type: 'polyline', vertices: [{ x: 45, y: 55 }, { x: 115, y: 55 }, { x: 115, y: 63 }, { x: 45, y: 63 }], closed: true },
      // Chair
      { ...base('A-FURN'), type: 'circle', center: { x: 80, y: -28 }, radius: 22 },
      { ...base('A-FURN'), type: 'arc', center: { x: 80, y: -28 }, radius: 28, startAngle: 205 * DEG2RAD, endAngle: 335 * DEG2RAD },
    ],
  };

  const tableBlock: BlockDefinition = {
    name: 'CONF-TABLE',
    basePoint: { x: 0, y: 0 },
    description: 'Round Meeting Table with 4 Chairs',
    entities: [
      { ...base('A-FURN'), type: 'circle', center: { x: 0, y: 0 }, radius: 55 },
      { ...base('A-FURN'), type: 'circle', center: { x: 0, y: 0 }, radius: 14 },
      ...[0, 90, 180, 270].map((deg) => ({
        ...base('A-FURN'),
        type: 'circle' as const,
        center: polarPoint({ x: 0, y: 0 }, 76, deg * DEG2RAD),
        radius: 17,
      })),
    ],
  };

  doc.blocks = {
    'DOOR-90': doorBlock,
    WORKSTATION: deskBlock,
    'CONF-TABLE': tableBlock,
  };

  const entities: CadEntity[] = [];

  // Outer building perimeter: 900 x 600 with wall thickness 25
  const outer: Point2D[] = [
    { x: 0, y: 0 },
    { x: 900, y: 0 },
    { x: 900, y: 600 },
    { x: 0, y: 600 },
  ];
  const inner: Point2D[] = [
    { x: 25, y: 25 },
    { x: 875, y: 25 },
    { x: 875, y: 575 },
    { x: 25, y: 575 },
  ];

  // Wall Hatch (outer minus inner!)
  entities.push({
    ...base('HATCH'),
    type: 'hatch',
    loops: [outer, inner],
    pattern: 'ANSI31',
    scale: 4,
    angle: 0,
  });

  entities.push({
    ...base('A-WALL'),
    type: 'polyline',
    vertices: outer,
    closed: true,
  });
  entities.push({
    ...base('A-WALL'),
    type: 'polyline',
    vertices: inner,
    closed: true,
  });

  // Interior partition wall dividing Studio (left) and Meeting Room + Entry (right) at X=520..536
  const partWall1: Point2D[] = [
    { x: 520, y: 25 },
    { x: 536, y: 25 },
    { x: 536, y: 230 },
    { x: 520, y: 230 },
  ];
  const partWall2: Point2D[] = [
    { x: 520, y: 320 },
    { x: 536, y: 320 },
    { x: 536, y: 575 },
    { x: 520, y: 575 },
  ];
  entities.push(
    { ...base('HATCH'), type: 'hatch', loops: [partWall1], pattern: 'ANSI31', scale: 3, angle: 0 },
    { ...base('A-WALL'), type: 'polyline', vertices: partWall1, closed: true },
    { ...base('HATCH'), type: 'hatch', loops: [partWall2], pattern: 'ANSI31', scale: 3, angle: 0 },
    { ...base('A-WALL'), type: 'polyline', vertices: partWall2, closed: true },
  );

  // Utility / Bath tile hatch in bottom-right corner
  const tileRoom: Point2D[] = [
    { x: 536, y: 25 },
    { x: 875, y: 25 },
    { x: 875, y: 210 },
    { x: 536, y: 210 },
  ];
  const horizPart: Point2D[] = [
    { x: 536, y: 210 },
    { x: 750, y: 210 },
    { x: 750, y: 226 },
    { x: 536, y: 226 },
  ];
  entities.push(
    { ...base('HATCH', '#475569'), type: 'hatch', loops: [tileRoom], pattern: 'NET', scale: 9, angle: 0 },
    { ...base('HATCH'), type: 'hatch', loops: [horizPart], pattern: 'ANSI31', scale: 3, angle: 0 },
    { ...base('A-WALL'), type: 'polyline', vertices: horizPart, closed: true },
  );

  // Windows on top & left walls
  const addWindow = (x1: number, y1: number, x2: number, y2: number) => {
    entities.push({
      ...base('A-GLAZ'),
      type: 'polyline',
      vertices: [
        { x: x1, y: y1 },
        { x: x2, y: y1 },
        { x: x2, y: y2 },
        { x: x1, y: y2 },
      ],
      closed: true,
    });
    entities.push({
      ...base('A-GLAZ'),
      type: 'line',
      p1: { x: x1, y: (y1 + y2) * 0.5 },
      p2: { x: x2, y: (y1 + y2) * 0.5 },
    });
  };
  addWindow(110, 575, 340, 600);
  addWindow(610, 575, 810, 600);
  addWindow(120, 0, 320, 25);

  // Doors (Block Inserts)
  entities.push(
    { ...base('A-DOOR'), type: 'insert', blockName: 'DOOR-90', position: { x: 520, y: 230 }, scaleX: 1, scaleY: 1, rotation: Math.PI * 0.5 },
    { ...base('A-DOOR'), type: 'insert', blockName: 'DOOR-90', position: { x: 750, y: 210 }, scaleX: 1, scaleY: 1, rotation: 0 },
    { ...base('A-DOOR'), type: 'insert', blockName: 'DOOR-90', position: { x: 370, y: 25 }, scaleX: 1, scaleY: 1, rotation: 0 },
  );

  // Furniture Inserts
  entities.push(
    { ...base('A-FURN'), type: 'insert', blockName: 'WORKSTATION', position: { x: 90, y: 470 }, scaleX: 1, scaleY: 1, rotation: 0 },
    { ...base('A-FURN'), type: 'insert', blockName: 'WORKSTATION', position: { x: 290, y: 470 }, scaleX: 1, scaleY: 1, rotation: 0 },
    { ...base('A-FURN'), type: 'insert', blockName: 'CONF-TABLE', position: { x: 705, y: 405 }, scaleX: 1, scaleY: 1, rotation: 0 },
  );

  // Room Labels
  entities.push(
    { ...base('TEXT'), type: 'text', position: { x: 265, y: 270 }, text: 'DESIGN STUDIO', height: 22, rotation: 0, align: 'center' },
    { ...base('TEXT'), type: 'text', position: { x: 265, y: 242 }, text: '27.4 m²', height: 14, rotation: 0, align: 'center' },
    { ...base('TEXT'), type: 'text', position: { x: 705, y: 515 }, text: 'MEETING ROOM', height: 18, rotation: 0, align: 'center' },
    { ...base('TEXT'), type: 'text', position: { x: 705, y: 115 }, text: 'ARCHIVE / LAB', height: 16, rotation: 0, align: 'center' },
  );

  // Linear Dimensions
  entities.push(
    { ...base('DIMENSIONS'), type: 'dimension', dimType: 'linear', p1: { x: 0, y: 600 }, p2: { x: 900, y: 600 }, textPos: { x: 450, y: 665 }, linearDir: 'horizontal' },
    { ...base('DIMENSIONS'), type: 'dimension', dimType: 'linear', p1: { x: 0, y: 0 }, p2: { x: 520, y: 0 }, textPos: { x: 260, y: -60 }, linearDir: 'horizontal' },
    { ...base('DIMENSIONS'), type: 'dimension', dimType: 'linear', p1: { x: 520, y: 0 }, p2: { x: 900, y: 0 }, textPos: { x: 710, y: -60 }, linearDir: 'horizontal' },
    { ...base('DIMENSIONS'), type: 'dimension', dimType: 'linear', p1: { x: 900, y: 0 }, p2: { x: 900, y: 600 }, textPos: { x: 965, y: 300 }, linearDir: 'vertical' },
    { ...base('DIMENSIONS'), type: 'dimension', dimType: 'linear', p1: { x: 0, y: 0 }, p2: { x: 0, y: 600 }, textPos: { x: -65, y: 300 }, linearDir: 'vertical' },
  );

  // Callout Leader
  entities.push({
    ...base('DIMENSIONS'),
    type: 'leader',
    points: [{ x: 220, y: 587 }, { x: 255, y: 645 }, { x: 340, y: 645 }],
    text: 'DOUBLE-GLAZED WINDOW 2300mm',
    textHeight: 12,
  });

  doc.entities = entities;
  doc.camera = { x: 450, y: 310, zoom: 0.54 };
  doc.layouts[0].title = 'STUDIO FLOOR PLAN';
  doc.layouts[0].drawingNumber = 'A-101';
  return doc;
}

/**
 * Mechanical Precision Flange Drawing (Metric mm)
 * Demonstrates: Concentric circles, bolt circle array, keyway, centerlines, fillets,
 * radius/diameter/linear dimensions, tolerances!
 */
export function createMechanicalFlangeSample(): CadDocument {
  const doc = createBlankDocument('Mounting_Flange_DN80', 'mm');
  doc.settings.units = 'mm';
  doc.settings.gridSpacing = 10;
  doc.settings.snapSpacing = 5;
  doc.dimStyle.textHeight = 6;
  doc.dimStyle.arrowSize = 4;
  doc.dimStyle.extOffset = 2;
  doc.dimStyle.extExtend = 3;
  doc.dimStyle.precision = 1;

  const base = (layer: string, color = 'BYLAYER', linetype: 'BYLAYER' | 'CENTER' | 'HIDDEN' = 'BYLAYER') => ({
    id: createId(),
    layer,
    color,
    linetype,
    lineweight: -1,
    ltscale: 1,
  });

  const entities: CadEntity[] = [];

  // Centerlines
  entities.push(
    { ...base('CENTER'), type: 'line', p1: { x: -120, y: 0 }, p2: { x: 120, y: 0 } },
    { ...base('CENTER'), type: 'line', p1: { x: 0, y: -120 }, p2: { x: 0, y: 120 } },
    // Pitch Circle Diameter (PCD = 150 -> R = 75)
    { ...base('CENTER'), type: 'circle', center: { x: 0, y: 0 }, radius: 75 },
  );

  // Outer Flange R=98, Raised Face R=56, Center Bore R=34
  entities.push(
    { ...base('0'), type: 'circle', center: { x: 0, y: 0 }, radius: 98 },
    { ...base('0'), type: 'circle', center: { x: 0, y: 0 }, radius: 56 },
    { ...base('0'), type: 'circle', center: { x: 0, y: 0 }, radius: 34 },
    { ...base('HIDDEN'), type: 'circle', center: { x: 0, y: 0 }, radius: 44 },
  );

  // Keyway notch at top of center bore
  entities.push({
    ...base('0'),
    type: 'polyline',
    vertices: [
      { x: -6, y: 33.4 },
      { x: -6, y: 40 },
      { x: 6, y: 40 },
      { x: 6, y: 33.4 },
    ],
    closed: false,
  });

  // 8 Bolt Holes on PCD R=75 (Ø14 -> R=7) + mini centerlines
  for (let i = 0; i < 8; i++) {
    const a = (i * 45 + 22.5) * DEG2RAD;
    const c = polarPoint({ x: 0, y: 0 }, 75, a);
    entities.push({ ...base('0'), type: 'circle', center: c, radius: 7 });
    entities.push({
      ...base('CENTER'),
      type: 'line',
      p1: polarPoint(c, -11, a),
      p2: polarPoint(c, 11, a),
    });
  }

  // Side Section View at X = 230..275
  const secOuter: Point2D[] = [
    { x: 225, y: -98 },
    { x: 247, y: -98 },
    { x: 247, y: -56 },
    { x: 262, y: -56 },
    { x: 262, y: -34 },
    { x: 225, y: -34 },
  ];
  const secTop: Point2D[] = secOuter.map((p) => ({ x: p.x, y: -p.y })).reverse();
  entities.push(
    { ...base('HATCH'), type: 'hatch', loops: [secOuter], pattern: 'ANSI31', scale: 1.5, angle: 0 },
    { ...base('HATCH'), type: 'hatch', loops: [secTop], pattern: 'ANSI31', scale: 1.5, angle: 0 },
    { ...base('0'), type: 'polyline', vertices: secOuter, closed: true },
    { ...base('0'), type: 'polyline', vertices: secTop, closed: true },
    { ...base('0'), type: 'line', p1: { x: 225, y: -34 }, p2: { x: 225, y: 34 } },
    { ...base('0'), type: 'line', p1: { x: 262, y: -34 }, p2: { x: 262, y: 34 } },
    { ...base('CENTER'), type: 'line', p1: { x: 210, y: 0 }, p2: { x: 278, y: 0 } },
    // Hidden bolt holes in section view
    { ...base('HIDDEN'), type: 'line', p1: { x: 225, y: 68 }, p2: { x: 247, y: 68 } },
    { ...base('HIDDEN'), type: 'line', p1: { x: 225, y: 82 }, p2: { x: 247, y: 82 } },
    { ...base('HIDDEN'), type: 'line', p1: { x: 225, y: -68 }, p2: { x: 247, y: -68 } },
    { ...base('HIDDEN'), type: 'line', p1: { x: 225, y: -82 }, p2: { x: 247, y: -82 } },
  );

  // Engineering Dimensions
  entities.push(
    { ...base('DIMENSIONS'), type: 'dimension', dimType: 'diameter', p1: { x: 0, y: 0 }, p2: { x: 98, y: 0 }, textPos: { x: -115, y: 92 } },
    { ...base('DIMENSIONS'), type: 'dimension', dimType: 'diameter', p1: { x: 0, y: 0 }, p2: { x: 34, y: 0 }, textPos: { x: -85, y: -92 } },
    { ...base('DIMENSIONS'), type: 'dimension', dimType: 'radius', p1: { x: 0, y: 0 }, p2: { x: 75, y: 0 }, textPos: { x: 105, y: 78 }, textOverride: 'PCD Ø150.0' },
    { ...base('DIMENSIONS'), type: 'dimension', dimType: 'linear', p1: { x: 225, y: 98 }, p2: { x: 247, y: 98 }, textPos: { x: 236, y: 118 }, linearDir: 'horizontal' },
    { ...base('DIMENSIONS'), type: 'dimension', dimType: 'linear', p1: { x: 225, y: -98 }, p2: { x: 262, y: -98 }, textPos: { x: 243, y: -120 }, linearDir: 'horizontal' },
    { ...base('DIMENSIONS'), type: 'dimension', dimType: 'linear', p1: { x: 262, y: -98 }, p2: { x: 262, y: 98 }, textPos: { x: 295, y: 0 }, linearDir: 'vertical' },
    {
      ...base('DIMENSIONS'),
      type: 'leader',
      points: [polarPoint({ x: 0, y: 0 }, 75, 22.5 * DEG2RAD), { x: 112, y: 38 }, { x: 158, y: 38 }],
      text: '8x Ø14 THRU',
      textHeight: 6,
    },
    { ...base('TEXT'), type: 'text', position: { x: 0, y: -140 }, text: 'FRONT VIEW', height: 8, rotation: 0, align: 'center' },
    { ...base('TEXT'), type: 'text', position: { x: 244, y: -140 }, text: 'SECTION A-A', height: 8, rotation: 0, align: 'center' },
  );

  doc.entities = entities;
  doc.camera = { x: 95, y: 0, zoom: 2.3 };
  doc.layouts[0].title = 'MOUNTING FLANGE DN80 — STEEL S355';
  doc.layouts[0].drawingNumber = 'M-204';
  return doc;
}
