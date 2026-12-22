import { paletteNote } from './saveNotice';
import { aciToHex, hexToClosestAci, type CadDocument } from '@core/index';
import type { TauriInvokeFn } from '@core/appPreferences';
import { describeBlockMetaDropped, describeLayoutViewportReport, writeDwgR2000WithReport } from '@dwg/r2000Writer';
import { exportDocumentToDwgModern } from '@dwg/v4Writer';
import { hiddenDwgObjects, prepareVisibleOnlyDwgDoc } from './hiddenDwgSave';

function changesColor({ color }: { color?: string }) {
  if (!color || color === 'BYLAYER' || color === 'BYBLOCK') return false;
  const hex = color.trim().toLowerCase();
  return !['#e6edf3', '#ffffff', '#000000'].includes(hex) && aciToHex(hexToClosestAci(hex)).toLowerCase() !== hex;
}

/** All ordinary DWG saves use the same encoder and loss checks, including batch saves. */
export function serializeDrawingDwg(doc: CadDocument) {
  const hiddenCount = hiddenDwgObjects(doc);
  const safeDoc = hiddenCount > 0 ? prepareVisibleOnlyDwgDoc(doc) : doc;
  const report = writeDwgR2000WithReport(safeDoc);
  const notices: string[] = [];
  if (hiddenCount > 0) {
    notices.push(`Omitted ${hiddenCount} hidden object${hiddenCount === 1 ? '' : 's'} (hidden-only block definitions removed)`);
  }
  if (report.skipped) notices.push('Objects omitted (' + Object.keys(report.skippedByType).join(', ') + ')');
  const lowered = Object.keys(report.simplified);
  if (lowered.length) notices.push('Converted to plain geometry (' + lowered.join(', ') + ')');
  for (const note of [describeLayoutViewportReport(report.layoutViewports), describeBlockMetaDropped(report.blockMetaDropped)]) {
    if (note) notices.push(note);
  }
  if (doc.constraints?.length || doc.parameters?.length) notices.push('Parametric data omitted');
  if (Object.keys(doc.customProperties ?? {}).length) notices.push('Custom properties omitted');
  if (doc.traces?.length || doc.layerStates?.length || Object.keys(doc.groups ?? {}).length) notices.push('Drawing metadata omitted');
  // Name the actual cause: the layers (with their colors before and after) and the number of objects whose color has
  // no exact DWG palette match. Layers without objects are reported apart, because nothing visible changes there.
  const lists = [doc.entities, ...doc.layouts.map(l => l.paperEntities), ...Object.values(doc.blocks).map(b => b.entities)];
  const used = new Set<string>();
  let objects = 0;
  for (const list of lists) {
    for (const e of list ?? []) {
      used.add(e.layer);
      if (changesColor(e)) objects++;
    }
  }
  const changed = doc.layers.filter(changesColor);
  const layers = changed.filter(l => used.has(l.name))
    .map(l => ({ name: l.name, from: l.color.trim().toLowerCase(), to: hexToClosestAci(l.color.trim().toLowerCase()) }));
  const unused = changed.filter(l => !used.has(l.name)).map(l => l.name);
  if (layers.length || objects || unused.length) notices.push(paletteNote(layers, objects, unused));
  return { bytes: report.bytes, notices };
}

/** Explicit copy only. Never hand off fallback R2000 bytes under a 2018 label. */
export async function dwg2018Copy(doc: CadDocument, invoke: TauriInvokeFn | null, da = false) {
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
    throw new Error(da
      ? 'Kan ikke oprette og kontrollere DWG 2018. Kontrollér den lokale CAD-konsol, eller vælg DWG R2000.'
      : 'Cannot create and verify DWG 2018. Check the local CAD Core Console or select DWG R2000.');
  }
}
