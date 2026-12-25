import { createFloorPlanSample, createMechanicalFlangeSample } from './samples';
import {
  type CadDocument,
  type CadUnit,
  createBlankDocument,
  type DimStyle,
  type Layer,
} from './types';

export type BlankDrawingTemplateId = 'blank-mm' | 'blank-in' | 'floorplan-empty-mm';
export type SampleDrawingTemplateId = 'floorplan' | 'flange';
export type DrawingTemplateId = BlankDrawingTemplateId | SampleDrawingTemplateId;
export type DrawingTemplateGroup = 'blank' | 'sample';

export interface DrawingTemplateEntry {
  readonly id: DrawingTemplateId;
  readonly group: DrawingTemplateGroup;
  readonly label: string;
  readonly units: CadUnit;
}

/**
 * Single canonical catalog of blank drawing templates and built-in sample drawings.
 * Every entry point (the + template arrow, File ▾ → New from Template, Welcome / Settings,
 * and the top-right Drawings… dropdown) reads this list so names and grouping stay identical
 * across all 13 UI languages.
 */
export const BLANK_DRAWING_TEMPLATES: readonly DrawingTemplateEntry[] = [
  { id: 'blank-mm', group: 'blank', label: 'Blank Metric (mm)', units: 'mm' },
  { id: 'blank-in', group: 'blank', label: 'Blank Imperial (in)', units: 'in' },
  { id: 'floorplan-empty-mm', group: 'blank', label: 'Empty Floor Plan Sheet (mm, 1:50)', units: 'mm' },
] as const;

export const SAMPLE_DRAWING_TEMPLATES: readonly DrawingTemplateEntry[] = [
  { id: 'floorplan', group: 'sample', label: 'Architectural Floor Plan (mm)', units: 'mm' },
  { id: 'flange', group: 'sample', label: 'Mechanical Mounting Flange (mm)', units: 'mm' },
] as const;

export const DRAWING_TEMPLATES: readonly DrawingTemplateEntry[] = [
  ...BLANK_DRAWING_TEMPLATES,
  ...SAMPLE_DRAWING_TEMPLATES,
];

const TEMPLATE_BY_ID = new Map<DrawingTemplateId, DrawingTemplateEntry>(
  DRAWING_TEMPLATES.map((entry) => [entry.id, entry]),
);

export function isDrawingTemplateId(value: unknown): value is DrawingTemplateId {
  return typeof value === 'string' && TEMPLATE_BY_ID.has(value as DrawingTemplateId);
}

export function getDrawingTemplate(id: DrawingTemplateId): DrawingTemplateEntry {
  return TEMPLATE_BY_ID.get(id)!;
}

export function isSampleTemplateId(id: DrawingTemplateId): id is SampleDrawingTemplateId {
  return id === 'floorplan' || id === 'flange';
}

/**
 * Empty architectural 1:50 floor plan sheet in real millimetres:
 * - 0 entities so users start drawing immediately without erasing a furnished office.
 * - Architectural layers (A-WALL active, A-DOOR, A-GLAZ, A-FURN) matching the floor plan sample.
 * - 150 mm default wall width (MLINE), 180 mm text height (3.6 mm on paper at 1:50),
 *   500 mm grid / 250 mm snap, and 40× hatch scale.
 * - Active ARCH-TICK dimension style with overall scale 50 (3.2 mm text, 2.0 mm ticks on paper)
 *   and A3 / A4 sheets preset to 1:50 so PDF exports pass ISO 3098-1 legibility with zero warnings.
 */
export function createEmptyFloorPlanSheetMm(name = 'Drawing1'): CadDocument {
  const doc = createBlankDocument(name, 'mm');
  doc.settings.units = 'mm';
  doc.settings.mlineWidth = 150;
  doc.settings.textHeight = 180;
  doc.settings.hatchScale = 40;
  doc.settings.gridSpacing = 500;
  doc.settings.snapSpacing = 250;

  const archLayers: Layer[] = [
    { name: 'A-WALL', color: '#f8fafc', linetype: 'CONTINUOUS', lineweight: 0.5, visible: true, frozen: false, locked: false, printable: true, description: 'Structural & Partition Walls' },
    { name: 'A-DOOR', color: '#fbbf24', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true, description: 'Doors & Swing Arcs' },
    { name: 'A-GLAZ', color: '#38bdf8', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true, description: 'Windows & Glazing' },
    { name: 'A-FURN', color: '#a78bfa', linetype: 'CONTINUOUS', lineweight: 0.18, visible: true, frozen: false, locked: false, printable: true, description: 'Furniture & Fixtures' },
  ];
  doc.layers = [...doc.layers, ...archLayers];
  doc.currentLayer = 'A-WALL';

  const archDimStyle: DimStyle = {
    name: 'ARCH-TICK',
    textHeight: 3.2,
    arrowSize: 2.0,
    extOffset: 1.2,
    extExtend: 1.6,
    precision: 0,
    unitSuffix: '',
    scale: 50,
    tickStyle: 'archtick',
    textColor: 'BYLAYER',
    lineColor: 'BYLAYER',
  };
  doc.dimStyle = { ...archDimStyle };
  doc.dimStyles = (doc.dimStyles ?? []).map((style) =>
    style.name === 'ARCH-TICK' ? { ...archDimStyle } : style,
  );
  if (!doc.dimStyles.some((style) => style.name === 'ARCH-TICK')) {
    doc.dimStyles.push({ ...archDimStyle });
  }

  doc.layouts[0].paperSize = 'A3';
  doc.layouts[0].orientation = 'landscape';
  doc.layouts[0].scale = 50;
  if (doc.layouts[1]) {
    doc.layouts[1].scale = 50;
  }

  // Frame roughly a 12 × 8 m architectural work area so the first room drawn from 0,0 is right in view.
  doc.camera = { x: 4000, y: 2500, zoom: 0.065 };
  return doc;
}

export function createTemplateDocument(id: DrawingTemplateId, name = 'Drawing1'): CadDocument {
  switch (id) {
    case 'blank-mm':
      return createBlankDocument(name, 'mm');
    case 'blank-in':
      return createBlankDocument(name, 'in');
    case 'floorplan-empty-mm':
      return createEmptyFloorPlanSheetMm(name);
    case 'floorplan':
      return createFloorPlanSample();
    case 'flange':
      return createMechanicalFlangeSample();
  }
}
