/**
 * Single source of truth for ISO/DIN metric fastener dimensions (M3–M24).
 * Standards:
 * - ISO 4017 (hex head bolts, M10 across flats s = 16 mm)
 * - ISO 4032 (hex nuts)
 * - ISO 7089 (plain washers)
 * - ISO 4762 (socket head cap screws)
 * - ISO 273 (medium clearance & counterbore holes)
 */

export type MetricSize = 'M3' | 'M4' | 'M5' | 'M6' | 'M8' | 'M10' | 'M12' | 'M16' | 'M20' | 'M24';

export const METRIC_SIZES: readonly MetricSize[] = [
  'M3',
  'M4',
  'M5',
  'M6',
  'M8',
  'M10',
  'M12',
  'M16',
  'M20',
  'M24',
] as const;

export interface MetricFastenerSpec {
  size: MetricSize;
  d: number;               // Nominal thread diameter (mm)
  pitch: number;           // Coarse pitch (mm)
  s: number;               // Hex width across flats (ISO 4017/4032)
  k: number;               // Hex bolt head height (ISO 4017)
  m: number;               // Hex nut height (ISO 4032)
  shcsDk: number;          // Socket head cap screw head dia (ISO 4762)
  shcsK: number;           // Socket head height (ISO 4762)
  shcsS: number;           // Internal hex socket across flats
  washerD1: number;        // Washer inner dia (ISO 7089)
  washerD2: number;        // Washer outer dia (ISO 7089)
  washerH: number;         // Washer thickness (ISO 7089)
  clearanceMedium: number; // ISO 273 medium clearance hole dia
  cboreDia: number;        // Counterbore dia for ISO 4762 SHCS
  cboreDepth: number;      // Counterbore depth
}

export const METRIC_FASTENER_TABLE: Record<MetricSize, MetricFastenerSpec> = {
  M3:  { size: 'M3',  d: 3,  pitch: 0.5,  s: 5.5, k: 2.0,  m: 2.4,  shcsDk: 5.5,  shcsK: 3,  shcsS: 2.5, washerD1: 3.2,  washerD2: 7,  washerH: 0.5, clearanceMedium: 3.4,  cboreDia: 6.5,  cboreDepth: 3.4 },
  M4:  { size: 'M4',  d: 4,  pitch: 0.7,  s: 7.0, k: 2.8,  m: 3.2,  shcsDk: 7.0,  shcsK: 4,  shcsS: 3.0, washerD1: 4.3,  washerD2: 9,  washerH: 0.8, clearanceMedium: 4.5,  cboreDia: 8.0,  cboreDepth: 4.4 },
  M5:  { size: 'M5',  d: 5,  pitch: 0.8,  s: 8.0, k: 3.5,  m: 4.7,  shcsDk: 8.5,  shcsK: 5,  shcsS: 4.0, washerD1: 5.3,  washerD2: 10, washerH: 1.0, clearanceMedium: 5.5,  cboreDia: 10.0, cboreDepth: 5.4 },
  M6:  { size: 'M6',  d: 6,  pitch: 1.0,  s: 10,  k: 4.0,  m: 5.2,  shcsDk: 10.0, shcsK: 6,  shcsS: 5.0, washerD1: 6.4,  washerD2: 12, washerH: 1.6, clearanceMedium: 6.6,  cboreDia: 11.0, cboreDepth: 6.4 },
  M8:  { size: 'M8',  d: 8,  pitch: 1.25, s: 13,  k: 5.3,  m: 6.8,  shcsDk: 13.0, shcsK: 8,  shcsS: 6.0, washerD1: 8.4,  washerD2: 16, washerH: 1.6, clearanceMedium: 9.0,  cboreDia: 15.0, cboreDepth: 8.6 },
  M10: { size: 'M10', d: 10, pitch: 1.5,  s: 16,  k: 6.4,  m: 8.4,  shcsDk: 16.0, shcsK: 10, shcsS: 8.0, washerD1: 10.5, washerD2: 20, washerH: 2.0, clearanceMedium: 11.0, cboreDia: 18.0, cboreDepth: 10.6 },
  M12: { size: 'M12', d: 12, pitch: 1.75, s: 18,  k: 7.5,  m: 10.8, shcsDk: 18.0, shcsK: 12, shcsS: 10,  washerD1: 13.0, washerD2: 24, washerH: 2.5, clearanceMedium: 13.5, cboreDia: 20.0, cboreDepth: 12.6 },
  M16: { size: 'M16', d: 16, pitch: 2.0,  s: 24,  k: 10.0, m: 14.8, shcsDk: 24.0, shcsK: 16, shcsS: 14,  washerD1: 17.0, washerD2: 30, washerH: 3.0, clearanceMedium: 17.5, cboreDia: 26.0, cboreDepth: 16.6 },
  M20: { size: 'M20', d: 20, pitch: 2.5,  s: 30,  k: 12.5, m: 18.0, shcsDk: 30.0, shcsK: 20, shcsS: 17,  washerD1: 21.0, washerD2: 37, washerH: 3.0, clearanceMedium: 22.0, cboreDia: 33.0, cboreDepth: 20.6 },
  M24: { size: 'M24', d: 24, pitch: 3.0,  s: 36,  k: 15.0, m: 21.5, shcsDk: 36.0, shcsK: 24, shcsS: 19,  washerD1: 25.0, washerD2: 44, washerH: 4.0, clearanceMedium: 26.0, cboreDia: 40.0, cboreDepth: 24.6 },
};
