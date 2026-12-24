import { hasLoweredObjects, loweredNote, paletteNote, standardPaletteNote } from './saveNotice';
import { inspectDxfExport } from '@dxf/writer';
import { aciToHex, createDefaultLayers, hexToClosestAci, type CadDocument, type Layer } from '@core/index';
import type { TauriInvokeFn } from '@core/appPreferences';
import { tUi, type AppLanguage } from '@core/i18n';
import { describeBlockMetaDropped, describeLayoutViewportReport, writeDwgR2000WithReport } from '@dwg/r2000Writer';
import { exportDocumentToDwgModern } from '@dwg/v4Writer';
import { hiddenDwgObjects, prepareVisibleOnlyDwgDoc } from './hiddenDwgSave';

function changesColor({ color }: { color?: string }) {
  if (!color || color === 'BYLAYER' || color === 'BYBLOCK') return false;
  const hex = color.trim().toLowerCase();
  return !['#e6edf3', '#ffffff', '#000000'].includes(hex) && aciToHex(hexToClosestAci(hex)).toLowerCase() !== hex;
}

/** The default drawing template's layers and colors. Such a layer, still empty and in its default color, is not the user's own. */
const STANDARD_LAYERS = new Map(createDefaultLayers().map(l => [l.name, l.color.toLowerCase()]));
const isStandard = (l: Layer) => STANDARD_LAYERS.get(l.name) === l.color.trim().toLowerCase();

/**
 * All ordinary DWG saves use the same encoder and loss checks, including batch saves.
 * `notices` are losses the user is told about. `info` lines only go in the command history and do not make the save lossy.
 */
export function serializeDrawingDwg(doc: CadDocument): { bytes: Uint8Array; notices: string[]; info: string[] } {
  const hiddenCount = hiddenDwgObjects(doc);
  const safeDoc = hiddenCount > 0 ? prepareVisibleOnlyDwgDoc(doc) : doc;
  const report = writeDwgR2000WithReport(safeDoc);
  const notices: string[] = [];
  if (hiddenCount > 0) {
    notices.push(`Omitted ${hiddenCount} hidden object${hiddenCount === 1 ? '' : 's'} (hidden-only block definitions removed)`);
  }
  if (report.skipped) notices.push('Objects omitted (' + Object.keys(report.skippedByType).join(', ') + ')');
  if (Object.keys(report.simplified).length) notices.push(loweredNote(report.simplified));
  for (const note of [describeLayoutViewportReport(report.layoutViewports), describeBlockMetaDropped(report.blockMetaDropped)]) {
    if (note) notices.push(note);
  }
  if (doc.constraints?.length || doc.parameters?.length) notices.push('Parametric data omitted');
  if (Object.keys(doc.customProperties ?? {}).length) notices.push('Custom properties omitted');
  if (doc.traces?.length || doc.layerStates?.length || Object.keys(doc.groups ?? {}).length) notices.push('Drawing metadata omitted');
  // Name the actual cause: the layers, and the objects with their own color (counted per color), with their colors before
  // and after, whose color has no exact DWG palette match. The user's own empty layers are named too. Empty standard layers that keep their default
  // color are only logged: the user never chose those colors and nothing in the drawing changes appearance.
  const lists = [doc.entities, ...doc.layouts.map(l => l.paperEntities), ...Object.values(doc.blocks).map(b => b.entities)];
  const used = new Set<string>();
  const objectColors = new Map<string, number>();
  for (const list of lists) {
    for (const e of list ?? []) {
      used.add(e.layer);
      if (changesColor(e)) {
        const from = e.color!.trim().toLowerCase();
        objectColors.set(from, (objectColors.get(from) ?? 0) + 1);
      }
    }
  }
  const objects = [...objectColors].map(([from, count]) => ({ count, from, to: hexToClosestAci(from) }));
  const change = (l: Layer) => {
    const from = l.color.trim().toLowerCase();
    return { name: l.name, from, to: hexToClosestAci(from) };
  };
  const changed = doc.layers.filter(changesColor);
  const layers = changed.filter(l => used.has(l.name)).map(change);
  const empty = changed.filter(l => !used.has(l.name) && !isStandard(l)).map(change);
  const standard = changed.filter(l => !used.has(l.name) && isStandard(l)).map(change);
  if (layers.length || objects.length || empty.length) notices.push(paletteNote(layers, objects, empty));
  return { bytes: report.bytes, notices, info: standard.length ? [standardPaletteNote(standard)] : [] };
}

/**
 * After a DWG save that wrote objects as loose geometry: the formats that keep them editable. Native .f2d always
 * does. DXF is offered only when this drawing exports to DXF without any simplification (DXF keeps linear, aligned,
 * radius, diameter and angular dimensions as DIMENSION objects; arc-length/jogged dimensions, leaders, tables and
 * similar become geometry there too). Empty when the DWG save lowered nothing.
 */
export function editableCopyFormats(doc: CadDocument, notices: readonly string[]): ('f2d' | 'dxf')[] {
  if (!hasLoweredObjects(notices)) return [];
  const dxf = inspectDxfExport(doc);
  return dxf.notes.length || dxf.arrayNotice ? ['f2d'] : ['f2d', 'dxf'];
}

/** Explicit copy only. Never hand off fallback R2000 bytes under a 2018 label. */
export async function dwg2018Copy(doc: CadDocument, invoke: TauriInvokeFn | null, lang: AppLanguage = 'en') {
  try {
    const result = await exportDocumentToDwgModern(doc, {
      version: 'AC1032',
      requireNativeVersion: true,
      nativeBackend: 'native-console',
      nativeEncoder: async dxf => {
        const data = await invoke?.('convert_dwg_2018', { dxf });
        return data instanceof ArrayBuffer ? new Uint8Array(data) : null;
      },
    });
    return result.bytes;
  } catch {
    const english = 'Cannot create and verify DWG 2018. Check the local CAD Core Console or select DWG R2000.';
    throw new Error(tUi('app.history::' + english, lang, english));
  }
}
