import { DEG2RAD, Point2D, polarPoint } from '@geom/index';
import {
  BlockDefinition,
  CadDocument,
  CadEntity,
  createBlankDocument,
  Layer,
  METRIC_DIM_STYLE_DEFAULTS,
} from './types';
import { createId } from './entityOps';

/**
 * Architectural 2D Floor Plan Sample Drawing (metric, real millimetres: a 9 × 6 m office, 1:50 on A3)
 * Demonstrates: Walls (polylines), Doors (blocks with swing arcs), Windows, Furniture Blocks,
 * Hatches (ANSI31, NET), Multi-Layer Color/Linetype organization, Text & Dimensions!
 */
export function createFloorPlanSample(): CadDocument {
  const doc = createBlankDocument('Studio_FloorPlan', 'mm');
  doc.settings.units = 'mm';
  doc.settings.gridSpacing = 500;
  doc.settings.snapSpacing = 250;
  // Sized for the 1:50 sheet: 3.6 mm text, 3.2 mm × 50 = 160 mm dimension text and 40 × hatch spacing on paper.
  doc.settings.annotativeScale = 50;
  doc.settings.textHeight = 180;
  doc.settings.hatchScale = 40;
  for (const ds of doc.dimStyles ?? [doc.dimStyle]) {
    ds.textHeight = METRIC_DIM_STYLE_DEFAULTS.floorPlanPaper.textHeight;
    ds.arrowSize = METRIC_DIM_STYLE_DEFAULTS.floorPlanPaper.arrowSize;
    ds.extOffset = METRIC_DIM_STYLE_DEFAULTS.floorPlanPaper.extOffset;
    ds.extExtend = METRIC_DIM_STYLE_DEFAULTS.floorPlanPaper.extExtend;
    ds.scale = 50;
  }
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
    name: 'DOOR-900',
    basePoint: { x: 0, y: 0 },
    description: '900 mm Architectural Swing Door',
    entities: [
      { ...base('A-DOOR'), type: 'polyline', vertices: [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 900 }, { x: 0, y: 900 }], closed: true },
      { ...base('A-DOOR', 'BYLAYER', 'DASHED'), type: 'arc', center: { x: 0, y: 0 }, radius: 900, startAngle: 0, endAngle: Math.PI * 0.5 },
    ],
  };

  const deskBlock: BlockDefinition = {
    name: 'WORKSTATION',
    basePoint: { x: 0, y: 0 },
    description: 'Drafting Desk 1600 × 750 & Swivel Chair',
    entities: [
      { ...base('A-FURN'), type: 'polyline', vertices: [{ x: 0, y: 0 }, { x: 1600, y: 0 }, { x: 1600, y: 750 }, { x: 0, y: 750 }], closed: true },
      // Monitor
      { ...base('A-FURN'), type: 'polyline', vertices: [{ x: 450, y: 550 }, { x: 1150, y: 550 }, { x: 1150, y: 630 }, { x: 450, y: 630 }], closed: true },
      // Chair
      { ...base('A-FURN'), type: 'circle', center: { x: 800, y: -280 }, radius: 220 },
      { ...base('A-FURN'), type: 'arc', center: { x: 800, y: -280 }, radius: 280, startAngle: 205 * DEG2RAD, endAngle: 335 * DEG2RAD },
    ],
  };

  const tableBlock: BlockDefinition = {
    name: 'CONF-TABLE',
    basePoint: { x: 0, y: 0 },
    description: 'Round Meeting Table Ø1100 with 4 Chairs',
    entities: [
      { ...base('A-FURN'), type: 'circle', center: { x: 0, y: 0 }, radius: 550 },
      { ...base('A-FURN'), type: 'circle', center: { x: 0, y: 0 }, radius: 140 },
      ...[0, 90, 180, 270].map((deg) => ({
        ...base('A-FURN'),
        type: 'circle' as const,
        center: polarPoint({ x: 0, y: 0 }, 760, deg * DEG2RAD),
        radius: 170,
      })),
    ],
  };

  doc.blocks = {
    'DOOR-900': doorBlock,
    WORKSTATION: deskBlock,
    'CONF-TABLE': tableBlock,
  };

  const entities: CadEntity[] = [];

  // Outer building perimeter: 9000 x 6000 mm with 250 mm walls, one outline around the walls with the
  // 900 mm entrance opening in the bottom wall at X=3700..4600
  const outerWall: Point2D[] = [
    { x: 4600, y: 0 },
    { x: 9000, y: 0 },
    { x: 9000, y: 6000 },
    { x: 0, y: 6000 },
    { x: 0, y: 0 },
    { x: 3700, y: 0 },
    { x: 3700, y: 250 },
    { x: 250, y: 250 },
    { x: 250, y: 5750 },
    { x: 8750, y: 5750 },
    { x: 8750, y: 250 },
    { x: 4600, y: 250 },
  ];

  // Wall Hatch
  entities.push({
    ...base('HATCH'),
    type: 'hatch',
    loops: [outerWall],
    pattern: 'ANSI31',
    scale: 40,
    angle: 0,
  });

  entities.push({
    ...base('A-WALL'),
    type: 'polyline',
    vertices: outerWall,
    closed: true,
  });

  // 160 mm partition dividing Studio (left) and Meeting Room + Archive (right) at X=5200..5360, 900 mm door opening at Y=2300..3200
  const partWall1: Point2D[] = [
    { x: 5200, y: 250 },
    { x: 5360, y: 250 },
    { x: 5360, y: 2300 },
    { x: 5200, y: 2300 },
  ];
  const partWall2: Point2D[] = [
    { x: 5200, y: 3200 },
    { x: 5360, y: 3200 },
    { x: 5360, y: 5750 },
    { x: 5200, y: 5750 },
  ];
  entities.push(
    { ...base('HATCH'), type: 'hatch', loops: [partWall1], pattern: 'ANSI31', scale: 30, angle: 0 },
    { ...base('A-WALL'), type: 'polyline', vertices: partWall1, closed: true },
    { ...base('HATCH'), type: 'hatch', loops: [partWall2], pattern: 'ANSI31', scale: 30, angle: 0 },
    { ...base('A-WALL'), type: 'polyline', vertices: partWall2, closed: true },
  );

  // Archive / lab tile hatch in bottom-right corner
  const tileRoom: Point2D[] = [
    { x: 5360, y: 250 },
    { x: 8750, y: 250 },
    { x: 8750, y: 2100 },
    { x: 5360, y: 2100 },
  ];
  // 160 mm partition between Archive and Meeting Room, 900 mm door opening at X=7850..8750
  const horizPart: Point2D[] = [
    { x: 5360, y: 2100 },
    { x: 7850, y: 2100 },
    { x: 7850, y: 2260 },
    { x: 5360, y: 2260 },
  ];
  entities.push(
    { ...base('HATCH', '#475569'), type: 'hatch', loops: [tileRoom], pattern: 'NET', scale: 90, angle: 0 },
    { ...base('HATCH'), type: 'hatch', loops: [horizPart], pattern: 'ANSI31', scale: 30, angle: 0 },
    { ...base('A-WALL'), type: 'polyline', vertices: horizPart, closed: true },
  );

  // Windows on top & bottom walls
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
  addWindow(1100, 5750, 3400, 6000);
  addWindow(6100, 5750, 8100, 6000);
  addWindow(1200, 0, 3200, 250);

  // Doors (Block Inserts)
  entities.push(
    { ...base('A-DOOR'), type: 'insert', blockName: 'DOOR-900', position: { x: 5200, y: 2300 }, scaleX: 1, scaleY: 1, rotation: Math.PI * 0.5 },
    { ...base('A-DOOR'), type: 'insert', blockName: 'DOOR-900', position: { x: 7850, y: 2100 }, scaleX: 1, scaleY: 1, rotation: 0 },
    { ...base('A-DOOR'), type: 'insert', blockName: 'DOOR-900', position: { x: 3700, y: 250 }, scaleX: 1, scaleY: 1, rotation: 0 },
  );

  // Furniture Inserts
  entities.push(
    { ...base('A-FURN'), type: 'insert', blockName: 'WORKSTATION', position: { x: 900, y: 4700 }, scaleX: 1, scaleY: 1, rotation: 0 },
    { ...base('A-FURN'), type: 'insert', blockName: 'WORKSTATION', position: { x: 2900, y: 4700 }, scaleX: 1, scaleY: 1, rotation: 0 },
    { ...base('A-FURN'), type: 'insert', blockName: 'CONF-TABLE', position: { x: 7050, y: 4050 }, scaleX: 1, scaleY: 1, rotation: 0 },
  );

  // Room Labels (the studio is 4950 × 5500 mm inside the walls = 27.2 m²)
  entities.push(
    { ...base('TEXT'), type: 'text', position: { x: 2650, y: 2700 }, text: 'DESIGN STUDIO', height: 220, rotation: 0, align: 'center' },
    { ...base('TEXT'), type: 'text', position: { x: 2650, y: 2420 }, text: '27.2 m²', height: 140, rotation: 0, align: 'center' },
    { ...base('TEXT'), type: 'text', position: { x: 7050, y: 5150 }, text: 'MEETING ROOM', height: 180, rotation: 0, align: 'center' },
    { ...base('TEXT'), type: 'text', position: { x: 7050, y: 1150 }, text: 'ARCHIVE / LAB', height: 160, rotation: 0, align: 'center' },
  );

  // Linear Dimensions
  entities.push(
    { ...base('DIMENSIONS'), type: 'dimension', dimType: 'linear', p1: { x: 0, y: 6000 }, p2: { x: 9000, y: 6000 }, textPos: { x: 4500, y: 6650 }, linearDir: 'horizontal' },
    { ...base('DIMENSIONS'), type: 'dimension', dimType: 'linear', p1: { x: 0, y: 0 }, p2: { x: 5200, y: 0 }, textPos: { x: 2600, y: -600 }, linearDir: 'horizontal' },
    { ...base('DIMENSIONS'), type: 'dimension', dimType: 'linear', p1: { x: 5200, y: 0 }, p2: { x: 9000, y: 0 }, textPos: { x: 7100, y: -600 }, linearDir: 'horizontal' },
    { ...base('DIMENSIONS'), type: 'dimension', dimType: 'linear', p1: { x: 9000, y: 0 }, p2: { x: 9000, y: 6000 }, textPos: { x: 9650, y: 3000 }, linearDir: 'vertical' },
    { ...base('DIMENSIONS'), type: 'dimension', dimType: 'linear', p1: { x: 0, y: 0 }, p2: { x: 0, y: 6000 }, textPos: { x: -650, y: 3000 }, linearDir: 'vertical' },
  );

  // Callout Leader
  entities.push({
    ...base('DIMENSIONS'),
    type: 'leader',
    points: [{ x: 2200, y: 5870 }, { x: 2550, y: 6450 }, { x: 3400, y: 6450 }],
    text: 'DOUBLE-GLAZED WINDOW 2300mm',
    textHeight: 120,
  });

  doc.entities = entities;
  doc.camera = { x: 4500, y: 3100, zoom: 0.054 };
  doc.layouts[0].title = 'STUDIO FLOOR PLAN';
  doc.layouts[0].drawingNumber = 'A-101';
  // A real architectural scale: with its dimensions the plan is 212 × 151 mm at 1:50, so it fits both A3 and A4.
  doc.layouts[0].scale = 50;
  doc.layouts[1].scale = 50;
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
