import { getActiveAnnotationScale } from './annotationOps';
import { type AppLanguage, trFmt, trUi } from './i18n';
import { createFloorPlanSample, createMechanicalFlangeSample } from './samples';
import {
  type CadDocument,
  type CadUnit,
  createBlankDocument,
  type DimStyle,
  type Layer,
  METRIC_DIM_STYLE_DEFAULTS,
} from './types';

export type BlankDrawingTemplateId = 'blank-mm' | 'blank-in' | 'floorplan-empty-mm' | 'workshop-part-mm';
export type SampleDrawingTemplateId = 'floorplan' | 'flange';
export type DrawingTemplateId = BlankDrawingTemplateId | SampleDrawingTemplateId;
export type DrawingTemplateGroup = 'blank' | 'sample';

export interface DrawingTemplateEntry {
  readonly id: DrawingTemplateId;
  readonly group: DrawingTemplateGroup;
  readonly label: string;
  /** Short one-line description stating unit, scale, and intended use (translated via trUi). */
  readonly description: string;
  readonly units: CadUnit;
  /** Default drawing/annotation scale denominator (1 for 1:1, 50 for 1:50). */
  readonly scale: number;
}

/**
 * Single canonical catalog of blank drawing templates and built-in sample drawings.
 * Every entry point (the + template arrow, File ▾ → New from Template, Welcome / Settings,
 * and the top-right Drawings… dropdown) reads this list so names, descriptions, and grouping
 * stay identical across all 13 UI languages.
 */
export const BLANK_DRAWING_TEMPLATES: readonly DrawingTemplateEntry[] = [
  {
    id: 'blank-mm',
    group: 'blank',
    label: 'Blank Metric (mm)',
    description: 'mm · 1:1 · Empty metric drawing',
    units: 'mm',
    scale: 1,
  },
  {
    id: 'blank-in',
    group: 'blank',
    label: 'Blank Imperial (in)',
    description: 'in · 1:1 · Empty inch drawing',
    units: 'in',
    scale: 1,
  },
  {
    id: 'floorplan-empty-mm',
    group: 'blank',
    label: 'Empty Floor Plan Sheet (mm, 1:50)',
    description: 'mm · 1:50 · Rooms, walls & doors on A3',
    units: 'mm',
    scale: 50,
  },
  {
    id: 'workshop-part-mm',
    group: 'blank',
    label: 'Parts & Workshop (mm, 1:1)',
    description: 'mm · 1:1 · Plates, brackets & workshop parts',
    units: 'mm',
    scale: 1,
  },
] as const;

export const SAMPLE_DRAWING_TEMPLATES: readonly DrawingTemplateEntry[] = [
  {
    id: 'floorplan',
    group: 'sample',
    label: 'Architectural Floor Plan (mm)',
    description: 'mm · 1:50 · Ready-made office floor plan',
    units: 'mm',
    scale: 50,
  },
  {
    id: 'flange',
    group: 'sample',
    label: 'Mechanical Mounting Flange (mm)',
    description: 'mm · 1:1 · Ready-made flange drawing',
    units: 'mm',
    scale: 1,
  },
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
  doc.settings.annotativeScale = 50;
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
    ...METRIC_DIM_STYLE_DEFAULTS.floorPlanPaper,
    precision: 0,
    unitSuffix: '',
    scale: 50,
    tickStyle: 'archtick',
    textColor: 'BYLAYER',
    lineColor: 'BYLAYER',
  };
  doc.dimStyle = { ...archDimStyle };
  doc.dimStyles = [
    { ...archDimStyle },
    ...(doc.dimStyles ?? [])
      .filter((style) => style.name !== 'ARCH-TICK')
      .map((style) => ({ ...style, scale: 50 })),
  ];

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

/**
 * Empty 1:1 workshop & parts template in real millimetres:
 * - 0 entities, layer 0 active, 10 mm grid / 5 mm snap, A3 & A4 sheets preset to 1:1.
 * - Dimension text and arrows come directly from `METRIC_DIM_STYLE_DEFAULTS.standard1to1`
 *   (via `createBlankDocument`), so changing the default metric dimension size updates this template too.
 */
export function createWorkshopPartMm(name = 'Drawing1'): CadDocument {
  const doc = createBlankDocument(name, 'mm');
  doc.settings.units = 'mm';
  doc.settings.annotativeScale = 1;
  doc.settings.gridSpacing = 10;
  doc.settings.snapSpacing = 5;
  doc.currentLayer = '0';
  doc.layouts[0].scale = 1;
  doc.layouts[0].templateScale = 1;
  if (doc.layouts[1]) {
    doc.layouts[1].scale = 1;
    doc.layouts[1].templateScale = 1;
  }
  // Frame a typical workshop plate (e.g. 180 × 100 mm drawn from 0,0) comfortably in view.
  doc.camera = { x: 90, y: 50, zoom: 2.2 };
  return doc;
}

/** Short post-selection summary stating the active scale and active layer of the chosen template. */
export function formatTemplateSetupNotice(
  templateLabel: string,
  doc: Pick<CadDocument, 'settings' | 'dimStyle' | 'currentLayer'>,
  lang: AppLanguage,
): string {
  return trFmt(
    '{template}: scale 1:{scale}, active layer {layer}.',
    {
      template: trUi(templateLabel, lang),
      scale: getActiveAnnotationScale(doc),
      layer: doc.currentLayer,
    },
    lang,
  );
}

export function createTemplateDocument(id: DrawingTemplateId, name = 'Drawing1'): CadDocument {
  switch (id) {
    case 'blank-mm':
      return createBlankDocument(name, 'mm');
    case 'blank-in':
      return createBlankDocument(name, 'in');
    case 'floorplan-empty-mm':
      return createEmptyFloorPlanSheetMm(name);
    case 'workshop-part-mm':
      return createWorkshopPartMm(name);
    case 'floorplan':
      return createFloorPlanSample();
    case 'flange':
      return createMechanicalFlangeSample();
  }
}
