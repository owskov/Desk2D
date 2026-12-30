import { exchangeLosses } from '@core/cadExchangeGeometry';
import { annotativeLossNote, exactPaletteNote, hasLoweredObjects, layerStatesNote, loweredNote, paletteNote, parametricLossNote, standardPaletteNote, wireLossNote, xrefBlocksNote, xrefLinksLostNote } from './saveNotice';
import { annotativeObjectCount, inspectDxfExport } from '@dxf/writer';
import { aciToHex, createDefaultLayers, hasMultilineAttributeValue, hexToClosestAci, type CadDocument, type CadEntity, type Layer } from '@core/index';
import type { TauriInvokeFn } from '@core/appPreferences';
import { tUi, type AppLanguage } from '@core/i18n';
import { describeTitleFieldIssue } from '@core/titleBlockFile';
import { describeBlockMetaDropped, describeLayoutViewportReport, writeDwgR2000WithReport } from '@dwg/r2000Writer';
import { exportDocumentToDwgModern } from '@dwg/v4Writer';
import { wireConnectionsLostOnSave } from '@core/wireNetExchange';
import { productionLossNote, arrayLossNote, arraysKeptNote, blockClipLossNote, complexLinetypeLossNote, dimensionLinkLossNote, imageLossNote, pdfUnderlayLossNote } from './saveNotice';
import { complexLinetypesInUse } from '@core/linetypePatterns';
import { unreadableClipBlocks } from '@core/blockClip';
import { pdfUnderlaysInDrawing } from '@core/pdfUnderlayExchange';
import { imagesInDrawing } from '@core/imageExchange';

function changesColor({ color }: { color?: string }) {
  if (!color || color === 'BYLAYER' || color === 'BYBLOCK') return false;
  const hex = color.trim().toLowerCase();
  return !['#e6edf3', '#ffffff', '#000000'].includes(hex) && aciToHex(hexToClosestAci(hex)).toLowerCase() !== hex;
}

/** The default drawing template's layers and colors. Such a layer, still empty and in its default color, is not the user's own. */
const STANDARD_LAYERS = new Map(createDefaultLayers().map(l => [l.name, l.color.toLowerCase()]));
const isStandard = (l: Layer) => STANDARD_LAYERS.get(l.name) === l.color.trim().toLowerCase();

/** A DWG ATTRIB holds one line: the writer puts the lines of a multi-line value on one line. */
function hasMultilineAttributes(doc: CadDocument): boolean {
  const any = (entities: readonly CadEntity[] | undefined) => (entities ?? []).some(e => e.type === 'insert' &&
    hasMultilineAttributeValue(e, Object.prototype.hasOwnProperty.call(doc.blocks, e.blockName) ? doc.blocks[e.blockName] : undefined));
  return any(doc.entities) || Object.values(doc.blocks).some(b => any(b.entities)) || (doc.layouts ?? []).some(l => any(l.paperEntities));
}

/**
 * All ordinary DWG saves use the same encoder and loss checks, including batch saves.
 * `notices` are losses the user is told about. `info` lines only go in the command history and do not make the save lossy.
 */
export function serializeDrawingDwg(doc: CadDocument): { bytes: Uint8Array; notices: string[]; info: string[] } {
  // Hidden objects are written hidden (DXF 60), so nothing is left out.
  const report = writeDwgR2000WithReport(doc);
  const notices: string[] = exchangeLosses(doc);
  // PDF underlays are left out, never written as loose lines (underlag-i-dxf-01): named first, with the way to get lines.
  const underlays = pdfUnderlaysInDrawing(doc);
  if (underlays.count) notices.push(pdfUnderlayLossNote(underlays.names, underlays.count));
  // Pictures are left out, never written as a frame (billede-i-dxf-01): named, with DXF and eTransmit to keep them.
  const images = imagesInDrawing(doc);
  if (images.count) notices.push(imageLossNote(images.names, images.count));
  // Clips the opened file had but whose data could not be read (blok-beskaering-01): named, so the save asks first.
  const lostClips = unreadableClipBlocks(doc);
  if (lostClips.length) notices.push(blockClipLossNote(lostClips));
  if (report.skipped) notices.push('Objects omitted (' + Object.keys(report.skippedByType).join(', ') + ')');
  if (Object.keys(report.simplified).length) notices.push(loweredNote(report.simplified));
  for (const note of [describeLayoutViewportReport(report.layoutViewports), describeBlockMetaDropped(report.blockMetaDropped)]) {
    if (note) notices.push(note);
  }
  if (hasMultilineAttributes(doc)) notices.push('Multi-line attribute values saved on one line');
  // Title-block fields other programs will not show as the user sees them, named per sheet and field.
  for (const issue of report.titleFields) notices.push(describeTitleFieldIssue(issue));
  // XREFs are blocks on FILE$0$LAYER layers: Desk2D opens them again as XREFs, other programs show blocks.
  if (report.xrefs) notices.push(xrefBlocksNote(report.xrefs));
  // External references read from a DXF become empty blocks in DWG: the link to the file is lost (gns-lag-blokke-01).
  const xrefLinks = Object.values(doc.blocks).filter(b => b.xref?.path && !b.name.startsWith('*'))
    .map(b => b.xref!.path.split(/[\\/]/).pop() || b.xref!.path);
  if (xrefLinks.length) notices.push(xrefLinksLostNote(xrefLinks));
  // Linetypes with text or shapes the drawing keeps from a DXF (linjetyper-bevares-01): DWG writes them as before.
  const complexLinetypes = complexLinetypesInUse(doc);
  if (complexLinetypes.length) notices.push(complexLinetypeLossNote(complexLinetypes));
  // Constraints and variables are named with their count (dwg-xref-tab-01): the DWG has only the solved geometry.
  if (doc.constraints?.length || doc.parameters?.length) notices.push(parametricLossNote(doc.constraints?.length ?? 0, doc.parameters?.length ?? 0));
  if (Object.keys(doc.customProperties ?? {}).length) notices.push('Custom properties omitted');
  // Groups are real DWG groups. Saved layer states are not written to DWG: they are named, so the user knows which.
  if (doc.traces?.length) notices.push('Drawing metadata omitted');
  const states = (doc.layerStates ?? []).map(s => s.name);
  if (states.length) notices.push(layerStatesNote(states));
  // Wire and pipe connections are kept as XDATA; one whose wire no longer ends on its pins, or whose symbol becomes
  // loose geometry, cannot come back when the file is opened again.
  const lostWires = wireConnectionsLostOnSave(doc, ins => Boolean(ins.clipPolygon && ins.clipPolygon.length >= 3) ||
    !Object.prototype.hasOwnProperty.call(doc.blocks, ins.blockName) || report.blockMetaDropped.includes(ins.blockName));
  if (lostWires) notices.push(wireLossNote(lostWires));
  const annotative = annotativeObjectCount(doc);
  if (annotative) notices.push(annotativeLossNote(annotative));
  // Associative dimensions the file cannot link to their geometry become fixed dimensions (maal-kobling-dxf-dwg-01).
  if (report.dimensionLinksLost) notices.push(dimensionLinkLossNote(report.dimensionLinksLost));
  // Associative arrays (dwg-moenster-advarsel-01): the file keeps them as Desk2D data on their objects. Only those it
  // cannot keep are a loss; the kept ones are said in the command history (other programs show the objects one by one).
  if (report.productionLost) notices.push(productionLossNote);
  if (report.arrays.lost) notices.push(arrayLossNote(report.arrays.lost));
  // Name the actual cause: the layers, and the objects with their own color (counted per color), with their colors before
  // and after, whose color has no exact DWG palette match. The user's own empty layers are named too. Empty standard layers that keep their default
  // color are only logged: the user never chose those colors and nothing in the drawing changes appearance.
  // Colors chosen in Desk2D are kept exactly for Desk2D (DESK2D_COLOR XDATA) and are only logged: other programs show
  // the nearest palette color. Only a true color that came from the opened file itself is a loss, for the other
  // programs that read the file.
  const lists = [doc.entities, ...doc.layouts.map(l => l.paperEntities), ...Object.values(doc.blocks).map(b => b.entities)];
  const used = new Set<string>();
  const objectColors = new Map<string, number>();
  const keptColors = new Map<string, number>();
  for (const list of lists) {
    for (const e of list ?? []) {
      used.add(e.layer);
      if (changesColor(e)) {
        const from = e.color!.trim().toLowerCase();
        // A fixed index other than the nearest one (set by a tool) cannot carry the exact color: that changes too.
        const fixed = e.colorAci !== undefined && e.colorAci !== hexToClosestAci(from);
        const into = e.colorTrueColor || fixed ? objectColors : keptColors;
        into.set(from, (into.get(from) ?? 0) + 1);
      }
    }
  }
  const perColor = (m: Map<string, number>) => [...m].map(([from, count]) => ({ count, from, to: hexToClosestAci(from) }));
  const objects = perColor(objectColors);
  const change = (l: Layer) => {
    const from = l.color.trim().toLowerCase();
    return { name: l.name, from, to: hexToClosestAci(from) };
  };
  const fromFile = (l: Layer) => l.sourceTrueColor?.trim().toLowerCase() === l.color.trim().toLowerCase();
  const changed = doc.layers.filter(changesColor);
  const layers = changed.filter(l => used.has(l.name) && fromFile(l)).map(change);
  const empty = changed.filter(l => !used.has(l.name) && !isStandard(l) && fromFile(l)).map(change);
  const standard = changed.filter(l => !used.has(l.name) && isStandard(l)).map(change);
  const keptLayers = changed.filter(l => !fromFile(l) && (used.has(l.name) || !isStandard(l))).map(change);
  if (layers.length || objects.length || empty.length) notices.push(paletteNote(layers, objects, empty));
  const info: string[] = [];
  if (report.arrays.kept) info.push(arraysKeptNote(report.arrays.kept));
  if (keptLayers.length || keptColors.size) info.push(exactPaletteNote(keptLayers, perColor(keptColors)));
  if (standard.length) info.push(standardPaletteNote(standard));
  return { bytes: report.bytes, notices, info };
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
