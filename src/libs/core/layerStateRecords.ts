import { aciToHex, dxfTrueColorToHex, hexToDxfTrueColor, layerColorAci } from './colors';
import { createId } from './entityOps';
import type { CadDocument, Layer, LayerState, LinetypeName } from './types';

// grupper-lagtilstande-gem-01: layer states in DXF, in the layout other CAD programs use. The LAYER table has an
// extension dictionary with ACAD_LAYERSTATES, a dictionary of one XRECORD per layer state:
//   280 1 · 91 mask · 301 description · 290 0 · 302 current layer
//   per layer: 330 layer handle · 90 flags · 62 color index · 370 lineweight · 331 linetype handle · 1 plot style
//              · 440 transparency · [92 true color]
// Flags: 1 off, 2 frozen, 4 locked, 8 plotted. Mask: which properties a restore sets (2047 = all).

export const LAYER_STATE_MASK_ALL = 2047;
const ON = 1, FROZEN = 2, LOCKED = 4, PLOT = 8;
const LEGAL_LW = [0, 5, 9, 13, 15, 18, 20, 25, 30, 35, 40, 50, 53, 60, 70, 80, 90, 100, 106, 120, 140, 158, 200, 211];

/** One layer of a layer state record, with the values the file holds. */
export interface LayerStateLayerRecord {
  handle: string;
  flags: number;
  aci: number;
  /** 0xRRGGBB when the layer has a color outside the index colors. */
  trueColor?: number;
  /** DXF 370: hundredths of a millimeter, -3 for Default. */
  lineweight: number;
  linetypeHandle: string;
  plotStyle: string;
  /** DXF 440: 0, or 0x02000000 | alpha. */
  transparency: number;
}

export interface LayerStateRecord {
  description: string;
  mask: number;
  currentLayer: string;
  layers: LayerStateLayerRecord[];
}

export type XrecordPair = readonly [number, string | number];

/** The XRECORD data (the pairs after `100 AcDbXrecord`). */
export function layerStateXrecordPairs(rec: LayerStateRecord): XrecordPair[] {
  const out: XrecordPair[] = [[280, 1], [91, rec.mask], [301, rec.description], [290, 0], [302, rec.currentLayer]];
  for (const l of rec.layers) {
    out.push([330, l.handle], [90, l.flags], [62, l.aci], [370, l.lineweight], [331, l.linetypeHandle], [1, l.plotStyle],
      [440, l.transparency]);
    if (l.trueColor !== undefined) out.push([92, (0xc2000000 | l.trueColor) | 0]);
  }
  return out;
}

/** Read the XRECORD data of a layer state. Null when it is not one. */
export function parseLayerStateXrecord(pairs: ReadonlyArray<{ code: number; value: string | number }>): LayerStateRecord | null {
  const rec: LayerStateRecord = { description: '', mask: LAYER_STATE_MASK_ALL, currentLayer: '', layers: [] };
  let cur: LayerStateLayerRecord | null = null;
  let sawMask = false;
  const int = (v: string | number) => (typeof v === 'number' ? Math.trunc(v) : parseInt(String(v).trim(), 10) || 0);
  for (const { code, value } of pairs) {
    if (code === 330) {
      cur = { handle: String(value).trim().toUpperCase(), flags: PLOT, aci: 7, lineweight: -3, linetypeHandle: '', plotStyle: '', transparency: 0 };
      rec.layers.push(cur);
    } else if (!cur) {
      if (code === 91) { rec.mask = int(value); sawMask = true; }
      else if (code === 301) rec.description = String(value);
      else if (code === 302) rec.currentLayer = String(value);
    } else if (code === 90) cur.flags = int(value);
    else if (code === 62) cur.aci = Math.abs(int(value)) || 7;
    else if (code === 370) cur.lineweight = int(value);
    else if (code === 331) cur.linetypeHandle = String(value).trim().toUpperCase();
    else if (code === 1) cur.plotStyle = String(value);
    else if (code === 440) cur.transparency = int(value);
    else if (code === 92) {
      const v = int(value) >>> 0;
      if ((v >>> 24) === 0xc2) cur.trueColor = v & 0xffffff;
    }
  }
  return sawMask && rec.layers.length ? rec : null;
}

function lineweight370(l: Layer): number {
  if (l.lineweightDefault && Math.abs(l.lineweight - 0.25) < 1e-9) return -3;
  const h = Math.max(0, (l.lineweight >= 0 ? l.lineweight : 0.25) * 100);
  return LEGAL_LW.reduce((best, v) => (Math.abs(v - h) < Math.abs(best - h) ? v : best), LEGAL_LW[0]);
}

/** One saved layer of a Desk2D layer state as a record. */
export function layerToStateRecord(l: Layer, handle: string, linetypeHandle: string): LayerStateLayerRecord {
  const aci = layerColorAci(l);
  const exact = aciToHex(aci).toLowerCase() === l.color.trim().toLowerCase() && l.sourceTrueColor?.toLowerCase() !== l.color.trim().toLowerCase();
  const t = l.transparency ?? 0;
  return {
    handle,
    // DEFPOINTS never plots (the LAYER table says so too).
    flags: (l.visible ? 0 : ON) | (l.frozen ? FROZEN : 0) | (l.locked ? LOCKED : 0) | (l.printable && l.name.toUpperCase() !== 'DEFPOINTS' ? PLOT : 0),
    aci,
    ...(exact ? {} : { trueColor: hexToDxfTrueColor(l.color) }),
    lineweight: lineweight370(l),
    linetypeHandle,
    plotStyle: l.plotStyleName || 'Color_' + aci,
    transparency: t > 0 ? (0x02000000 | Math.round(255 * (1 - Math.min(0.9, t)))) : 0,
  };
}

/**
 * The record of a Desk2D layer state. `layerHandle` and `linetypeHandle` give the written handles; a saved layer
 * the drawing no longer has is left out (the file can only refer to layers it holds). Null when nothing is left.
 */
export function layerStateToRecord(doc: CadDocument, state: LayerState, layerHandle: (name: string) => string | undefined,
  linetypeHandle: (linetype: string) => string): LayerStateRecord | null {
  const layers: LayerStateLayerRecord[] = [];
  for (const l of state.layers) {
    const h = layerHandle(l.name);
    if (h) layers.push(layerToStateRecord(l, h, linetypeHandle(l.linetype)));
  }
  if (!layers.length) return null;
  return { description: state.description ?? '', mask: state.mask ?? LAYER_STATE_MASK_ALL, currentLayer: doc.currentLayer || '0', layers };
}

/**
 * A Desk2D layer state from a record. `layer(handle)` is the drawing layer the handle belongs to; `linetype(handle)`
 * the Desk2D linetype of a linetype handle. Layers the drawing lacks are left out. Null when no layer is left.
 */
export function layerStateFromRecord(name: string, rec: LayerStateRecord, layer: (handle: string) => Layer | undefined,
  linetype: (handle: string) => Exclude<LinetypeName, 'BYLAYER'> | undefined): LayerState | null {
  const layers: Layer[] = [];
  for (const r of rec.layers) {
    const base = layer(r.handle);
    if (!base) continue;
    const { colorAci: _a, sourceTrueColor: _s, lineweightDefault: _d, plotStyleName: _p, transparency: _t, ...rest } = base;
    const hex = r.trueColor !== undefined ? dxfTrueColorToHex(r.trueColor) : aciToHex(r.aci);
    const alpha = r.transparency & 0x02000000 ? r.transparency & 0xff : 255;
    const t = Math.round((1 - alpha / 255) * 100) / 100;
    layers.push({
      ...rest,
      color: hex,
      ...(r.aci >= 1 && r.aci <= 255 ? { colorAci: r.aci } : {}),
      ...(r.trueColor !== undefined ? { sourceTrueColor: hex } : {}),
      linetype: linetype(r.linetypeHandle) ?? base.linetype,
      lineweight: r.lineweight >= 0 ? r.lineweight / 100 : 0.25,
      ...(r.lineweight === -3 ? { lineweightDefault: true as const } : {}),
      visible: (r.flags & ON) === 0,
      frozen: (r.flags & FROZEN) !== 0,
      locked: (r.flags & LOCKED) !== 0,
      printable: (r.flags & PLOT) !== 0,
      ...(t > 0 ? { transparency: Math.min(0.9, t) } : {}),
      ...(r.plotStyle && !/^Color_\d+$/i.test(r.plotStyle) ? { plotStyleName: r.plotStyle } : {}),
    });
  }
  if (!layers.length) return null;
  return {
    id: createId('layerstate'), name, layers, createdAt: new Date().toISOString(),
    ...(rec.description ? { description: rec.description } : {}),
    ...(rec.mask !== LAYER_STATE_MASK_ALL ? { mask: rec.mask } : {}),
  };
}
