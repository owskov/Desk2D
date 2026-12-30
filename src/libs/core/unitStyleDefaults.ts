/**
 * Unit-matched defaults for dimension styles, text height, grid, snap, and suggested command
 * lengths when switching drawing units.
 *
 * Rules:
 * - An empty drawing automatically receives unit-appropriate dimension style, text height,
 *   grid/snap spacing, suggested lengths (OFFSET, FILLET, CHAMFER, MLINE, HATCH), camera zoom,
 *   and pristine metric/imperial sheet sizes.
 * - A drawing with geometry but no existing dimensions updates defaults for upcoming dimensions,
 *   text, and lengths without touching existing coordinates or camera.
 * - A drawing that already has dimensions NEVER alters its dimension style or existing dimensions
 *   without an explicit user choice (`needsStylePrompt = true`); `adaptDrawingSizesToUnit` applies
 *   the one-click choice as a single undoable update.
 *
 * Pure functions only (no DOM, no React).
 */
import { isMaterial } from '@geom/index';
import { materialUnitScale } from './hatchSize';
import { isPristineDefaultLayout } from './paperSheet';
import { relabelInchDimensions } from './dimensionUnits';
import { switchDocumentUnits } from './v4BlockAndDataOps';
import {
  type CadDocument,
  type CadEntity,
  type CadUnit,
  type DimStyle,
  type DrawingSettings,
  createDefaultDimStyle,
  createDefaultLayouts,
  createDefaultSettings,
  defaultCameraZoomForUnits,
} from './types';

/**
 * When the first object in a blank mm drawing is a wall, size upcoming dimensions
 * for the same A3 scale as the floor plan template. Keep fractional millimetres,
 * but omit padding on whole numbers. Never restyle an existing drawing.
 */
export function withFirstWallDimensions(doc: CadDocument): CadDocument {
  if (doc.activeSpace !== 'model' || doc.settings.units !== 'mm' || !isDrawingEmpty(doc)) return doc;
  const sheet = doc.layouts[0];
  if (!sheet || sheet.paperSize !== 'A3' || !isPristineDefaultLayout(sheet)) return doc;
  const standard = createDefaultDimStyle('mm');
  const unchanged = (style: DimStyle) =>
    Object.keys(style).length === Object.keys(standard).length &&
    (Object.keys(standard) as (keyof DimStyle)[]).every(key => style[key] === standard[key]);
  if (!unchanged(doc.dimStyle) || !doc.dimStyles?.some(unchanged)) return doc;

  const dimStyle = { ...standard, scale: 50, zeroSuppression: 8 };
  return {
    ...doc,
    dimStyle,
    dimStyles: doc.dimStyles.map(style => style.name === standard.name ? dimStyle : style),
    layouts: [{ ...sheet, scale: dimStyle.scale }, ...doc.layouts.slice(1)],
  };
}

const BUILTIN_UNIT_DIM_STYLE_NAMES = new Set(['ISO-25', 'ISO-CM', 'ISO-M', 'ANSI-IN', 'ANSI-FT']);

/** True when the drawing contains at least one dimension entity in model space or any layout sheet. */
export function hasExistingDimensions(doc: Pick<CadDocument, 'entities' | 'layouts' | 'blocks'>): boolean {
  const hasDim = (e: CadEntity): boolean => e.type === 'dimension' || (e.type === 'xref' && e.entities.some(hasDim));
  if (doc.entities.some(hasDim) || Object.values(doc.blocks).some(b => b.entities.some(hasDim))) return true;
  for (const lay of doc.layouts ?? []) {
    if (lay.paperEntities?.some((e) => e.type === 'dimension')) return true;
  }
  return false;
}

export function hasManualDimensionText(doc: CadDocument): boolean {
  const manual = (e: CadEntity): boolean => e.type === 'dimension'
    ? !!e.textOverride?.trim() && e.textOverride.trim() !== '<>'
    : e.type === 'xref' && e.entities.some(manual);
  return doc.entities.some(manual) || Object.values(doc.blocks).some(b => b.entities.some(manual)) ||
    doc.layouts.some(l => l.paperEntities?.some(manual));
}

/** True when the drawing has no entities in model space and no paper-space annotations on layouts. */
export function isDrawingEmpty(doc: Pick<CadDocument, 'entities' | 'layouts'>): boolean {
  if (doc.entities.length > 0) return false;
  for (const lay of doc.layouts ?? []) {
    if (lay.paperEntities && lay.paperEntities.length > 0) return false;
  }
  return true;
}

function buildUnitDimStyleList(units: CadUnit, existingStyles?: readonly DimStyle[]): { dimStyle: DimStyle; dimStyles: DimStyle[] } {
  const defDim = createDefaultDimStyle(units);
  const archTextH = Number((defDim.textHeight * 1.2).toFixed(4));
  const archArrow = Number((defDim.arrowSize * 0.85).toFixed(4));
  const tolUpper = units === 'in' ? 0.005 : units === 'm' ? 0.001 : units === 'cm' ? 0.005 : 0.05;
  const archStyle: DimStyle = { ...defDim, name: 'ARCH-TICK', tickStyle: 'archtick', textHeight: archTextH, arrowSize: archArrow };
  const mechStyle: DimStyle = { ...defDim, name: 'MECH-TOL', tickStyle: 'arrow', precision: 3, toleranceMode: 'symmetrical', toleranceUpper: tolUpper };

  const customStyles = (existingStyles ?? []).filter((s) => {
    const upper = s.name.toUpperCase();
    return !BUILTIN_UNIT_DIM_STYLE_NAMES.has(upper) && upper !== 'ARCH-TICK' && upper !== 'MECH-TOL';
  });

  return {
    dimStyle: defDim,
    dimStyles: [defDim, archStyle, mechStyle, ...customStyles],
  };
}

function unitSizedSettingsPatch(units: CadUnit, includeGridAndPrecision: boolean): Partial<DrawingSettings> {
  const defs = createDefaultSettings(units);
  return {
    units,
    textHeight: defs.textHeight,
    offsetDist: defs.offsetDist,
    filletRadius: defs.filletRadius,
    chamferDist1: defs.chamferDist1,
    chamferDist2: defs.chamferDist2,
    hatchScale: defs.hatchScale,
    pdsize: defs.pdsize,
    donutInner: defs.donutInner,
    donutOuter: defs.donutOuter,
    mlineWidth: defs.mlineWidth,
    ...(includeGridAndPrecision
      ? {
          precision: defs.precision,
          gridSpacing: defs.gridSpacing,
          snapSpacing: defs.snapSpacing,
        }
      : {}),
  };
}

function stripImportUnitProvenance(settings: DrawingSettings): DrawingSettings {
  const { unsupportedSourceUnits: _u, unsupportedSourceUnitsCode: _c, importUnitsNote: _n, ...rest } = settings;
  return rest;
}

function stripPatchProvenance(patch: Partial<DrawingSettings>): Partial<DrawingSettings> {
  const { unsupportedSourceUnits: _u, unsupportedSourceUnitsCode: _c, importUnitsNote: _n, ...clean } = patch;
  return clean;
}

/**
 * Adapt a drawing's dimension style, text height, grid/snap spacing, and suggested command lengths
 * to `targetUnits` (defaulting to `doc.settings.units`) without scaling geometry.
 */
export function adaptDrawingSizesToUnit(
  doc: CadDocument,
  targetUnits?: CadUnit,
  options?: { includeGrid?: boolean; adaptCameraIfEmpty?: boolean },
): CadDocument {
  const units = targetUnits ?? doc.settings.units;
  const includeGrid = options?.includeGrid ?? true;
  const empty = isDrawingEmpty(doc);
  const { dimStyle, dimStyles } = buildUnitDimStyleList(units, doc.dimStyles);
  const baseSettings = stripImportUnitProvenance(doc.settings);
  const nextSettings: DrawingSettings = {
    ...baseSettings,
    ...unitSizedSettingsPatch(units, includeGrid),
    ...(isMaterial(baseSettings.hatchPattern) ? { hatchScale: materialUnitScale(units) } : {}),
  };

  let nextLayouts = doc.layouts;
  if (empty && doc.layouts.length > 0 && doc.layouts.every((l) => isPristineDefaultLayout(l))) {
    const prevImperial = doc.settings.units === 'in' || doc.settings.units === 'ft';
    const nextImperial = units === 'in' || units === 'ft';
    if (prevImperial !== nextImperial) {
      nextLayouts = createDefaultLayouts(units);
    }
  }

  return {
    ...doc,
    settings: nextSettings,
    dimStyle,
    dimStyles,
    layouts: nextLayouts,
    ...(empty && (options?.adaptCameraIfEmpty ?? true)
      ? { camera: { x: 0, y: 0, zoom: defaultCameraZoomForUnits(units) } }
      : {}),
  };
}

export interface UnitChangeOptions {
  adaptSizes?: boolean;
  convertDrawing?: boolean;
  /** Values explicitly entered in target units, even if numerically equal to the old values. */
  convertedGrid?: Partial<Pick<DrawingSettings, 'gridSpacing' | 'snapSpacing'>>;
}

export interface UnitChangeResult {
  doc: CadDocument;
  /** True when units changed on a drawing that already has dimensions and sizes were left untouched. */
  needsStylePrompt: boolean;
  /** True when dimension style, text height, and suggested lengths were automatically adapted. */
  adapted: boolean;
}

/** Match from a notice after the unit label has already changed. Never reassign the
 * drawing's unit from a stale notice, or replace a customized style with the preset. */
export function matchUnitNotice(doc: CadDocument, from: CadUnit, to: CadUnit): CadDocument {
  if (doc.settings.units !== to) return doc;
  // Undo the display-only adjustment before applying the full size conversion once.
  const original = { ...relabelInchDimensions(doc, from), settings: { ...doc.settings, units: from } };
  const matched = applyUnitChange(original, { units: to }, { adaptSizes: true }).doc;
  const preset = createDefaultDimStyle(from);
  const defaults = createDefaultDimStyle(to);
  if (Object.keys(doc.dimStyle).length !== Object.keys(preset).length ||
      (Object.keys(preset) as (keyof DimStyle)[]).some(k => doc.dimStyle[k] !== preset[k]) ||
      matched.dimStyles?.some(s => s.name === defaults.name)) return matched;
  // Keep the new-dimension preset that the one-click action has always offered.
  return { ...matched, dimStyle: defaults, dimStyles: [...(matched.dimStyles ?? [matched.dimStyle]), defaults] };
}

/**
 * Apply a settings update that may change `settings.units`.
 * - Empty drawing: adapts dimension style, text height, grid/snap, command defaults, and camera automatically,
 *   while honoring any explicit gridSpacing/snapSpacing/precision edit passed in `patch`.
 * - Drawing with geometry but 0 dimensions: adapts upcoming dimension style, text height, and command defaults
 *   without touching geometry, camera, or unedited grid.
 * - Explicit conversion rescales the complete drawing. Match only converts sizes, leaving coordinates alone.
 * - Drawing with existing dimensions: keeps drafting sizes untouched unless either choice is selected,
 *   and sets `needsStylePrompt = true` so the UI offers a one-click adaptation banner.
 */
export function applyUnitChange(
  doc: CadDocument,
  patch: Partial<DrawingSettings>,
  options?: UnitChangeOptions,
): UnitChangeResult {
  if (patch.units === undefined || patch.units === doc.settings.units) {
    return {
      doc: { ...doc, settings: { ...doc.settings, ...patch } },
      needsStylePrompt: false,
      adapted: false,
    };
  }

  const nextUnits = patch.units;
  const cleanBase = stripImportUnitProvenance(doc.settings);
  const cleanPatch = stripPatchProvenance(patch);
  const empty = isDrawingEmpty(doc);
  const hasDims = hasExistingDimensions(doc);

  if (!empty && (options?.convertDrawing || (options?.adaptSizes && hasDims))) {
    const convert = !!options.convertDrawing;
    const moved = switchDocumentUnits(doc, nextUnits, convert).doc;
    // Settings sends the entire form. Only actual edits may replace converted lengths.
    const edits = Object.fromEntries(Object.entries(cleanPatch).filter(([key, value]) =>
      key !== 'units' && value !== cleanBase[key as keyof DrawingSettings]));
    const settings = { ...stripImportUnitProvenance(moved.settings),
      ...(!convert ? unitSizedSettingsPatch(nextUnits, true) : {}), ...edits, ...(convert ? options.convertedGrid : {}) };
    return { doc: { ...moved, settings }, needsStylePrompt: false, adapted: true };
  }

  // Preserve explicit user edits to grid/snap/precision made in the same Settings commit.
  const userEditedGrid = cleanPatch.gridSpacing !== undefined && cleanPatch.gridSpacing !== doc.settings.gridSpacing;
  const userEditedSnap = cleanPatch.snapSpacing !== undefined && cleanPatch.snapSpacing !== doc.settings.snapSpacing;
  const userEditedPrec = cleanPatch.precision !== undefined && cleanPatch.precision !== doc.settings.precision;

  if (options?.adaptSizes || empty || !hasDims) {
    const includeGrid = Boolean(options?.adaptSizes || empty);
    const adaptedDoc = adaptDrawingSizesToUnit(
      { ...relabelInchDimensions(doc, nextUnits), settings: { ...cleanBase, ...cleanPatch } },
      nextUnits,
      { includeGrid, adaptCameraIfEmpty: empty },
    );
    const mergedSettings: DrawingSettings = {
      ...adaptedDoc.settings,
      ...(userEditedGrid ? { gridSpacing: cleanPatch.gridSpacing! } : {}),
      ...(userEditedSnap ? { snapSpacing: cleanPatch.snapSpacing! } : {}),
      ...(userEditedPrec ? { precision: cleanPatch.precision! } : {}),
    };
    return {
      doc: { ...adaptedDoc, settings: mergedSettings },
      needsStylePrompt: false,
      adapted: true,
    };
  }

  // Leave coordinates and drafting sizes alone until the user chooses Match.
  return {
    doc: { ...relabelInchDimensions(doc, nextUnits), settings: { ...cleanBase, ...cleanPatch } },
    needsStylePrompt: true,
    adapted: false,
  };
}
