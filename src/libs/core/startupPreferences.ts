import { createBlankDocument, type CadDocument, type CadUnit } from './types';
import { createEmptyFloorPlanSheetMm, createWorkshopPartMm, type DrawingTemplateId } from './drawingTemplates';
import { createFloorPlanSample, createMechanicalFlangeSample } from './samples';
import {
  APP_LANGUAGE_STORAGE_KEY,
  detectBrowserAppLanguage,
  readAppLanguage,
  writeAppLanguage,
  type AppLanguage,
} from './i18n';

export type StartupDrawingOption =
  | 'sample'
  | 'blank'
  | 'blank-mm'
  | 'blank-in'
  | 'floorplan-empty-mm'
  | 'workshop-part-mm'
  | 'flange';

export interface StartupPreferences {
  drawing: StartupDrawingOption;
  units: CadUnit;
  theme: 'dark' | 'light';
  language: AppLanguage;
  // Older versions also set configured on Skip and on unrelated theme changes.
  configured: boolean;
  welcomeConfirmed: boolean;
  hideWelcome: boolean;
}

const key = 'desk2d_startup_v1';
export const startupUnits: CadUnit[] = ['mm', 'in', 'cm', 'm', 'ft'];

export function normalizeStartupDrawing(raw: unknown): StartupDrawingOption {
  if (
    raw === 'blank' ||
    raw === 'blank-mm' ||
    raw === 'blank-in' ||
    raw === 'floorplan-empty-mm' ||
    raw === 'workshop-part-mm' ||
    raw === 'flange'
  ) {
    return raw;
  }
  return 'sample';
}

/** The start drawing of a user who never saved one: a blank sheet in the start units. */
export function newUserStartDrawing(units: CadUnit): StartupDrawingOption {
  return units === 'mm' ? 'blank-mm' : units === 'in' ? 'blank-in' : 'blank';
}

/**
 * The built-in template the start-drawing choice opens. Every template menu (+ ▾ and File → New from Template)
 * marks this one, so the user sees the same selected template in each. null: a blank drawing in other units.
 */
export function startupTemplateId(drawing: StartupDrawingOption, units: CadUnit): DrawingTemplateId | null {
  if (drawing === 'sample') return 'floorplan';
  if (drawing === 'blank') return units === 'mm' ? 'blank-mm' : units === 'in' ? 'blank-in' : null;
  return drawing;
}

export function isStartupSampleDrawing(drawing: StartupDrawingOption): boolean {
  return drawing === 'sample' || drawing === 'flange';
}

export function isStartupBlankDrawing(drawing: StartupDrawingOption): boolean {
  return !isStartupSampleDrawing(drawing);
}

export function createStartupDocument(
  drawing: StartupDrawingOption,
  units: CadUnit,
  untitledName: string,
): { doc: CadDocument; example: boolean } {
  switch (drawing) {
    case 'blank':
      return { doc: createBlankDocument(untitledName, units), example: false };
    case 'blank-mm':
      return { doc: createBlankDocument(untitledName, 'mm'), example: false };
    case 'blank-in':
      return { doc: createBlankDocument(untitledName, 'in'), example: false };
    case 'floorplan-empty-mm':
      return { doc: createEmptyFloorPlanSheetMm(untitledName), example: false };
    case 'workshop-part-mm':
      return { doc: createWorkshopPartMm(untitledName), example: false };
    case 'flange':
      return { doc: createMechanicalFlangeSample(), example: true };
    case 'sample':
    default:
      return { doc: createFloorPlanSample(), example: true };
  }
}

export function readStartupPreferences(): StartupPreferences {
  let prefs: Partial<StartupPreferences> = {};
  let language = readAppLanguage();
  try {
    prefs = JSON.parse(localStorage.getItem(key) ?? '{}') ?? {};
    if (!localStorage.getItem(APP_LANGUAGE_STORAGE_KEY)) {
      language = detectBrowserAppLanguage();
    }
  } catch { /* Settings are optional on restricted devices. */ }
  const units = startupUnits.find(u => u === prefs.units) ?? 'mm';
  return {
    // nybegynder-emne-02: a new user starts on a blank sheet (the sample floor plan is one click away in Quick setup).
    // A start drawing that was ever saved, the sample included, stays as it was.
    drawing: prefs.drawing === undefined ? newUserStartDrawing(units) : normalizeStartupDrawing(prefs.drawing),
    units,
    theme: prefs.theme === 'light' ? 'light' : 'dark',
    language,
    configured: prefs.configured === true,
    welcomeConfirmed: prefs.welcomeConfirmed === true,
    hideWelcome: prefs.hideWelcome === true,
  };
}

export function saveStartupPreferences({ language, ...prefs }: StartupPreferences) {
  writeAppLanguage(language);
  try { localStorage.setItem(key, JSON.stringify(prefs)); } catch { /* Keep the in-session choice. */ }
}
