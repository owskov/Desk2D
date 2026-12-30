import { COMMAND_CATALOG, resolveCommandName, searchCommands } from '../core/commands';
import { documentBBox, type CadDocument } from '@core/index';
import { startCommand } from '../../engine/commandRunner';
import { nestParts2D } from '../cam/nestingEngine';
import { laserCamOutputBlocker } from '../cam/kerfCutFile';
import { isKerfToolpath } from '../cam/kerfSources';
import { analyzeSplitParts, buildSplitPartsExportBatch, createDefaultSplitProfile, resolveSplitPartsForExport } from '../export/partSplitter';
import type { AgentHostIO, AgentToolResult } from './types';

const routes: Record<string, string> = {
  NEST: 'cad_nest', SPLITPARTS: 'cad_split_parts', LASERCLEAN: 'cad_laser_cleanup',
  OPEN: 'cad_open', SAVE: 'cad_save_or_export', SAVEAS: 'cad_save_or_export',
  NEW: 'cad_new_drawing', UNDO: 'cad_undo_redo', REDO: 'cad_undo_redo',
};
const examples: Record<string, string> = {
  LINE: 'LINE 0,0 100,0', CIRCLE: 'CIRCLE 50,50 10', RECTANG: 'RECTANG 0,0 100,60',
  PLINE: 'PLINE 0,0 50,0 50,50 C', ARC: 'ARC 0,0 10,10 20,0', MOVE: 'MOVE 0,0 10,0 (useSelection=true)',
  TEXT: 'TEXT 0,0 3 0 "Plate"', OFFSET: 'OFFSET 5', ZOOM: 'ZOOM E',
};

function length(value: unknown, key: string, allowZero = false) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value > 1e8 || (allowZero ? value < 0 : value <= 0))
    throw new Error('Invalid ' + key + ' in drawing units.');
  return value;
}

export async function runWorkshopTool(name: string, args: Record<string, unknown>, doc: CadDocument,
  host: AgentHostIO | undefined, join: (folder: string, file: string) => string,
): Promise<{ reply: AgentToolResult; doc?: CadDocument }> {
  if (name === 'cad_commands') {
    const query = String(args.query ?? '').trim();
    const matches = !query ? COMMAND_CATALOG : Array.from(new Map([
      ...searchCommands(query, COMMAND_CATALOG.length),
      ...COMMAND_CATALOG.filter(c => c.category === query.toLowerCase()),
    ].map(c => [c.name, c])).values());
    const offset = Number(args.offset ?? 0);
    if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('Invalid offset.');
    const commands = matches.slice(offset, offset + 25).map(c => {
      const first = query && matches[0] === c ? startCommand(c.name, structuredClone(doc), new Set()) : null;
      return { ...c, tool: routes[c.name], example: examples[c.name], prompt: first?.nextState?.prompt ?? first?.logs?.[0] };
    });
    return { reply: { ok: true, summary: matches.length + ' matching commands. Test coordinate input with cad_run_script preview=true. For dialogs request cad_start_command.',
      data: { commands, total: matches.length, nextOffset: offset + commands.length < matches.length ? offset + commands.length : null } } };
  }
  if (name === 'cad_start_command') {
    const cmd = typeof args.name === 'string' && resolveCommandName(args.name);
    if (!cmd || !COMMAND_CATALOG.some(c => c.name === cmd)) throw new Error('Unknown command. Search cad_commands first.');
    if (args.mode !== undefined && args.mode !== 'start') {
      if (args.mode !== 'point' && args.mode !== 'prepare' && args.mode !== 'demo') throw new Error('Unknown guidance mode.');
      if (!host?.guideCommand) throw new Error('Guidance needs a visible Desk2D window.');
      const summary = await host.guideCommand(cmd, args.mode);
      return { reply: { ok: true, mutated: false, summary, data: { command: cmd, mode: args.mode, completed: false } } };
    }
    if (!host?.startCommand) throw new Error('This needs a visible Desk2D window.');
    await host.startCommand(cmd);
    return { reply: { ok: true, summary: cmd + ' handed to the user. Wait for the user to finish.', data: { handoff: true, completed: false } } };
  }
  if (doc.activeSpace !== 'model') throw new Error('Switch to Model Space.');
  if (args.ids !== undefined && args.useSelection) throw new Error('Choose ids or useSelection.');
  const ids = args.useSelection ? host?.getUiContext?.()?.selectedIds : args.ids ?? doc.entities.map(e => e.id);
  const known = new Set(doc.entities.map(e => e.id));
  if (!Array.isArray(ids) || !ids.length || ids.some(id => !known.has(id)) || new Set(ids).size !== ids.length)
    throw new Error('Select parts or provide distinct existing entity IDs.');
  if (name === 'cad_nest') {
    const sheetWidth = length(args.sheetWidth, 'sheetWidth'), sheetHeight = length(args.sheetHeight, 'sheetHeight');
    const bb = documentBBox(doc);
    const result = nestParts2D(doc, ids, {
      sheetWidth, sheetHeight, origin: { x: bb.maxX + Math.max(10, sheetWidth / 10), y: bb.minY },
      spacing: args.spacing === undefined ? undefined : length(args.spacing, 'spacing', true),
      sheetMargin: args.margin === undefined ? undefined : length(args.margin, 'margin', true),
      allowedRotationsDeg: args.allowRotation === false ? [0] : undefined, excludeNonCuttingLayers: true, groupHoles: true,
    });
    if (!result.placedCount) throw new Error('No parts fit. Check closed contours, sheet size and cutting layers.');
    const apply = args.apply === true;
    const { placedCount, sheetsUsed, utilizationPct, unplacedIds, unplacedReasons, skippedEntities, timedOut, leftOut, doubtfulLayers } = result;
    // Layers whose name says neither cut nor engrave are cut here (no one to ask); name them so the user can check.
    const doubtful = doubtfulLayers.filter((d) => d.closed > 0).map((d) => d.layer);
    return { doc: apply ? result.doc : undefined, reply: { ok: true, mutated: apply,
      summary: (apply ? 'Added beside original: ' : 'Preview only: ') + placedCount + ' placed on ' + sheetsUsed + ' sheets, ' + unplacedIds.length + ' unplaced, ' + skippedEntities.length + ' skipped.'
        + (doc.entities.some(isKerfToolpath) ? ' Run KERFCOMP on the packed parts before GCODEOUT.' : '')
        + (doubtful.length ? ' Closed shapes on layer ' + doubtful.join(', ') + ' are cut as holes; if they are engraving, choose Keep as marking in 2D Nesting.' : '')
        + (result.grainLockedPartIds?.length ? ' ' + result.grainLockedPartIds.length + ' parts have a fixed grain and lie with it along the sheet width (turned 180° at most).' : ''),
      data: { placedCount, sheetsUsed, utilizationPct, unplacedIds, unplacedReasons, skippedEntities, timedOut, leftOut, doubtfulLayers,
        ...(result.grainLockedPartIds?.length ? { grainLockedParts: result.grainLockedPartIds.length } : {}) } } };
  }
  if (args.outputDir !== undefined) {
    const error = laserCamOutputBlocker(doc, 'en');
    if (error) return { reply: { ok: false, mutated: false, summary: error, error } };
  }
  const profile = createDefaultSplitProfile();
  profile.exportFormat = 'dxf';
  profile.includeBomCsv = args.bom === true;
  const analysis = analyzeSplitParts(doc, profile, { entityIds: ids });
  const parts = resolveSplitPartsForExport(doc, analysis, profile).map(({ fileName, partName, quantity, material, thickness, enabled }) =>
    ({ fileName, partName, quantity, material, thickness, enabled }));
  if (!parts.length) throw new Error('No parts found. Select closed outlines or review the drawing in Split Parts.');
  const data = { parts, unassignedTexts: analysis.unassignedTextIds.length, skipped: parts.filter(p => !p.enabled).length };
  if (args.outputDir === undefined) return { reply: { ok: true, summary: parts.length + ' parts detected. No files written.', data } };
  if (typeof args.outputDir !== 'string' || !args.outputDir.trim() || !host?.writeBinaryFile || host.readOnly)
    throw new Error('Choose a writable output folder.');
  const batch = buildSplitPartsExportBatch(doc, analysis, profile, undefined, { skipZip: true });
  if (!batch.artifacts.length) throw new Error('No exportable parts. Review outline and material warnings in Split Parts.');
  const files = batch.artifacts.map(a => ({ name: a.serialized.fileName, bytes: a.serialized.bytes }));
  if (batch.bomCsv) files.push({ name: batch.bomCsv.fileName, bytes: new TextEncoder().encode(batch.bomCsv.content) });
  const written: string[] = [], failed: string[] = [];
  for (const file of files) {
    if (host.isCancelled?.()) break;
    try {
      if (/[\\/:]/.test(file.name)) throw new Error('Invalid part filename');
      written.push((await host.writeBinaryFile(join(args.outputDir.trim(), file.name), file.bytes, { overwrite: false })).resolvedPath);
    } catch (e) { failed.push(file.name + ': ' + String(e)); }
  }
  const ok = written.length === files.length;
  return { reply: { ok, summary: written.length + '/' + files.length + ' files written.', data: { ...data, written, failed, remaining: files.length - written.length - failed.length },
    error: ok ? undefined : 'Export incomplete. Check failed and remaining files before retrying.' } };
}
