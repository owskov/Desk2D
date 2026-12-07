/**
 * Sheets, Publish & Packaging (preview group `sheets_publish_packaging`) — mouse-first command flows.
 *
 * - MVIEW: drag-free two-click viewport placement directly on the paper sheet (ghost + paper OSNAP),
 *   continuous until Esc/Enter, instead of typing X/Y/W/H millimetres in a dialog (AGENTS.md §7.2).
 * - VPLAYER: works from Paper Space AND Model Space (no dead end, §7.1) and accepts a bare layer
 *   name to hide/show it in the chosen viewport.
 * - PLACEENTS: generic one-shot canvas placement with live ghost preview (used by the Sheet Set
 *   Index Table so it is never dropped blindly at the view centre behind an open modal).
 * - LAYOUT / PAGESETUP / PUBLISH open their own focused section of the Sheets dialog.
 * - ETRANSMIT / TEMPLATE / SAVEGIT / DWGOUTMODERN open the Package & Export dialog (visible options
 *   and a visible result instead of silent downloads, §7.3).
 */
import type { Point2D } from '@geom/index';
import type { CadDocument, CadEntity, LayoutConfig } from '@core/index';
import { setViewportLayerOverride, translateEntity, createId } from '@core/index';
import {
  autoTileViewportRects,
  createViewportFromRect,
  normalizePaperRect,
  snapPaperPoint,
} from '@core/paperSheet';
import type { ActiveCommandState, CommandActionResult } from './commandRunner';

/** Commands from this group that are safe (and meaningful) while a Paper Space sheet is active. */
export const SHEET_PAPER_SPACE_SAFE_COMMANDS: readonly string[] = [
  'VPLAYER', 'MVIEW', 'PAGESETUP', 'PUBLISH', 'LAYOUT', 'SHEETSET', 'PLOTSTYLE', 'LAYERSTATE',
  'ETRANSMIT', 'TEMPLATE', 'SAVEGIT', 'DWGOUTMODERN',
];

export type PackageExportMode = 'etransmit' | 'template' | 'git' | 'dwg';

const MVIEW_SCALE_CHIPS: Array<{ label: string; keyword: string }> = [
  { label: 'Fit', keyword: 'FIT' },
  { label: '1:20', keyword: '20' },
  { label: '1:50', keyword: '50' },
  { label: '1:100', keyword: '100' },
];

function scaleLabel(scale: number): string {
  return scale > 0 ? `1:${scale}` : 'Fit';
}

function mviewPrompt(layout: LayoutConfig, step: number, scale: number, placed: number): string {
  const head = `MVIEW (sheet "${layout.name}", scale ${scaleLabel(scale)}${placed > 0 ? `, ${placed} placed` : ''})`;
  return step === 0
    ? `${head}: Click the FIRST corner of the new viewport on the sheet [Fit/1:20/1:50/1:100/Auto-arrange/Sheets dialog/Done]:`
    : `${head}: Click the OPPOSITE corner (Esc to cancel this viewport):`;
}

function mviewOptions(): ActiveCommandState['options'] {
  return [
    ...MVIEW_SCALE_CHIPS,
    { label: 'Auto-arrange', keyword: 'ARRANGE' },
    { label: 'Sheets dialog…', keyword: 'DIALOG' },
    { label: 'Done', keyword: 'DONE' },
  ];
}

const MVIEW_RETURN_PREFIX = 'return:';

function makeMviewState(layout: LayoutConfig, scale = 0, placed = 0, returnSpace?: string): ActiveCommandState {
  return {
    ...(returnSpace ? { pendingText: `${MVIEW_RETURN_PREFIX}${returnSpace}` } : {}),
    name: 'MVIEW',
    step: 0,
    prompt: mviewPrompt(layout, 0, scale, placed),
    options: mviewOptions(),
    points: [],
    entityIds: [layout.id],
    numbers: [scale, placed],
    basePoint: null,
  };
}

/** Start interactive MVIEW placement on `layoutId` (switches to that sheet when needed). */
export function createMviewPlacementResult(doc: CadDocument, layoutId?: string): CommandActionResult {
  const layout =
    doc.layouts.find((l) => l.id === layoutId) ??
    doc.layouts.find((l) => l.id === doc.activeSpace) ??
    doc.layouts[0];
  if (!layout) {
    return {
      nextState: null,
      openDialog: 'layouts',
      dialogTab: 'sheets',
      logs: ['MVIEW: This drawing has no sheets yet — opened Sheets & Viewports so you can add one first.'],
    };
  }
  const switching = doc.activeSpace !== layout.id;
  return {
    nextState: makeMviewState(layout, 0, 0, switching ? doc.activeSpace : undefined),
    ...(switching ? { docPatch: (d: CadDocument) => ({ ...d, activeSpace: layout.id }) } : {}),
    logs: [
      `MVIEW: ${switching ? `Switched to sheet "${layout.name}". ` : ''}Click two corners on the sheet to place a viewport (snaps to margins, title block & other viewports). Esc/Enter when done.`,
    ],
  };
}

function findLayoutsWithViewports(doc: CadDocument): LayoutConfig[] {
  return doc.layouts.filter((l) => (l.viewports?.length ?? 0) > 0);
}

function vplayerLayerPrompt(layout: LayoutConfig, vpIndex: number): string {
  return `VPLAYER (sheet "${layout.name}", viewport ${vpIndex + 1}): Type a layer name to hide/show it in this viewport only, or LAYER,#color (e.g. FURNITURE or WALLS,#ef4444) [Panel/Reset]:`;
}

function vplayerLayerOptions(doc: CadDocument, layout: LayoutConfig, vpId: string): ActiveCommandState['options'] {
  const vp = layout.viewports?.find((v) => v.id === vpId);
  const frozen = new Set((vp?.frozenLayers ?? []).map((n) => n.toLowerCase()));
  const hidden = new Set(
    Object.entries(vp?.layerOverrides ?? {})
      .filter(([, o]) => o && o.visible === false)
      .map(([n]) => n.toLowerCase()),
  );
  const layerChips = doc.layers
    .filter((l) => l.name !== 'DEFPOINTS')
    .slice(0, 6)
    .map((l) => {
      const isHidden = hidden.has(l.name.toLowerCase()) || frozen.has(l.name.toLowerCase());
      return { label: `${isHidden ? 'Show' : 'Hide'} ${l.name}`, keyword: l.name };
    });
  return [...layerChips, { label: 'VP layer panel…', keyword: 'PANEL' }, { label: 'Done', keyword: 'DONE' }];
}

function startVplayer(doc: CadDocument): CommandActionResult {
  const active = doc.layouts.find((l) => l.id === doc.activeSpace);
  let layout = active && (active.viewports?.length ?? 0) > 0 ? active : undefined;
  let switchLog = '';
  let docPatch: CommandActionResult['docPatch'];
  if (!layout) {
    const candidates = findLayoutsWithViewports(doc);
    if (candidates.length === 0) {
      // No dead end (§7.1): offer to place a viewport first, right on the sheet.
      const target = active ?? doc.layouts[0];
      if (!target) {
        return {
          nextState: null,
          openDialog: 'layouts',
          dialogTab: 'sheets',
          logs: ['VPLAYER: No sheets yet — opened Sheets & Viewports. Add a sheet and a viewport, then run VPLAYER again.'],
        };
      }
      const start = createMviewPlacementResult(doc, target.id);
      return {
        ...start,
        logs: [
          `VPLAYER: Sheet "${target.name}" has no viewport yet. Place one now (two clicks on the sheet), then run VPLAYER again to hide/show layers in it.`,
          ...(start.logs ?? []),
        ],
      };
    }
    layout = candidates[0];
    switchLog = `Switched to sheet "${layout.name}" (the first sheet with viewports). `;
    const targetId = layout.id;
    docPatch = (d) => ({ ...d, activeSpace: targetId });
  }
  const viewports = layout.viewports ?? [];
  if (viewports.length > 1) {
    return {
      nextState: {
        name: 'VPLAYER',
        step: 0,
        prompt: `VPLAYER (sheet "${layout.name}"): Which viewport? [${viewports.map((_, i) => i + 1).join('/')}]:`,
        options: viewports.map((v, idx) => ({ label: `Viewport ${idx + 1}${v.scale > 0 ? ` (1:${v.scale})` : ' (Fit)'}`, keyword: String(idx + 1) })),
        points: [],
        entityIds: [layout.id],
      },
      ...(docPatch ? { docPatch } : {}),
      expectText: true,
      logs: [`VPLAYER: ${switchLog}Pick the viewport whose layers you want to change.`],
    };
  }
  return {
    nextState: {
      name: 'VPLAYER',
      step: 1,
      prompt: vplayerLayerPrompt(layout, 0),
      options: vplayerLayerOptions(doc, layout, viewports[0].id),
      points: [],
      entityIds: [layout.id, viewports[0].id],
    },
    ...(docPatch ? { docPatch } : {}),
    expectText: true,
    logs: switchLog ? [`VPLAYER: ${switchLog}`] : undefined,
  };
}

export function tryStartSheetCommand(
  name: string,
  doc: CadDocument,
  _selectedIds: ReadonlySet<string>,
): CommandActionResult | null {
  switch (name) {
    case 'LAYOUT':
      return { nextState: null, openDialog: 'layouts', dialogTab: 'sheets', logs: ['LAYOUT: Opened Sheets & Viewports.'] };
    case 'PAGESETUP': {
      const layout = doc.layouts.find((l) => l.id === doc.activeSpace) ?? doc.layouts[0];
      return {
        nextState: null,
        openDialog: 'layouts',
        dialogTab: 'page',
        logs: [`PAGESETUP: Opened Page Setup${layout ? ` for sheet "${layout.name}"` : ''} (paper size, orientation, plot scale & title block).`],
      };
    }
    case 'PUBLISH':
      return { nextState: null, openDialog: 'layouts', dialogTab: 'publish', logs: ['PUBLISH: Opened Publish to PDF — choose sheets and file name.'] };
    case 'MVIEW':
      return createMviewPlacementResult(doc);
    case 'VPLAYER':
      return startVplayer(doc);
    case 'ETRANSMIT':
      return { nextState: null, openDialog: 'package', dialogTab: 'etransmit', logs: ['ETRANSMIT: Opened Package & Export (eTransmit ZIP).'] };
    case 'TEMPLATE':
      return { nextState: null, openDialog: 'package', dialogTab: 'template', logs: ['TEMPLATE: Opened Package & Export (drawing template).'] };
    case 'SAVEGIT':
      return { nextState: null, openDialog: 'package', dialogTab: 'git', logs: ['SAVEGIT: Opened Package & Export (stable .f2d for version control).'] };
    case 'DWGOUTMODERN':
      return { nextState: null, openDialog: 'package', dialogTab: 'dwg', logs: ['DWGOUTMODERN: Opened Package & Export (DWG + DXF exchange).'] };
    default:
      return null;
  }
}

/** Create a one-shot canvas placement for ready-made entities (anchored at `anchor`). */
export function createPlaceEntitiesState(
  label: string,
  entities: CadEntity[],
  anchor: Point2D,
  logTemplate: string,
): ActiveCommandState {
  return {
    name: 'PLACEENTS',
    step: 0,
    mode: 'PLACE',
    prompt: `${label}: Click where to place it (top-left corner, OSNAP active) [Done]:`,
    options: [{ label: 'Cancel', keyword: 'DONE' }],
    points: [],
    pendingText: logTemplate,
    pendingEntities: entities,
    numbers: [anchor.x, anchor.y],
  };
}

function placedEntities(state: ActiveCommandState, at: Point2D): CadEntity[] {
  const ax = state.numbers?.[0] ?? 0;
  const ay = state.numbers?.[1] ?? 0;
  return (state.pendingEntities ?? []).map((e) => translateEntity(e, at.x - ax, at.y - ay));
}

export function tryHandleSheetCommandPoint(
  state: ActiveCommandState,
  pt: Point2D,
  doc: CadDocument,
): CommandActionResult | null {
  if (state.name === 'PLACEENTS') {
    if (doc.activeSpace !== 'model') {
      return { nextState: null, logs: ['Switch to Model Space before placing this object.'] };
    }
    const ents = placedEntities(state, pt).map((e) => ({ ...e, id: createId() }));
    if (ents.length === 0) return { nextState: null };
    const ids = new Set(ents.map((e) => e.id));
    const tmpl = state.pendingText ?? 'Placed object at (%x, %y).';
    return {
      nextState: null,
      docPatch: (d) => ({ ...d, entities: [...d.entities, ...ents] }),
      pushUndo: true,
      selection: ids,
      logs: [tmpl.replace('%x', pt.x.toFixed(1)).replace('%y', pt.y.toFixed(1))],
    };
  }
  if (state.name === 'MVIEW') {
    const layoutId = state.entityIds?.[0] ?? doc.activeSpace;
    const layout = doc.layouts.find((l) => l.id === layoutId);
    if (!layout) return { nextState: null, logs: ['MVIEW: The sheet no longer exists.'] };
    if (doc.activeSpace !== layout.id) {
      return { nextState: state, logs: [`MVIEW: Switch back to sheet "${layout.name}" to place viewports (or press Esc).`] };
    }
    const snapped = snapPaperPoint(pt, layout).point;
    const scale = state.numbers?.[0] ?? 0;
    const placed = state.numbers?.[1] ?? 0;
    if (state.step === 0) {
      return {
        nextState: { ...state, step: 1, points: [snapped], basePoint: snapped, prompt: mviewPrompt(layout, 1, scale, placed) },
      };
    }
    const first = state.points[0] ?? snapped;
    const rect = normalizePaperRect(first, snapped, layout);
    if (!rect) {
      return {
        nextState: { ...state, step: 0, points: [], basePoint: null, prompt: mviewPrompt(layout, 0, scale, placed) },
        logs: ['MVIEW: That rectangle is smaller than 5 mm — click the first corner again.'],
      };
    }
    const vp = createViewportFromRect(rect, doc, scale);
    const nextPlaced = placed + 1;
    const vpNumber = (layout.viewports?.length ?? 0) + 1;
    return {
      nextState: {
        ...state,
        step: 0,
        points: [],
        basePoint: null,
        numbers: [scale, nextPlaced],
        prompt: mviewPrompt(layout, 0, scale, nextPlaced),
      },
      docPatch: (d) => ({
        ...d,
        layouts: d.layouts.map((l) => (l.id === layout.id ? { ...l, viewports: [...(l.viewports ?? []), vp] } : l)),
      }),
      pushUndo: true,
      logs: [
        `MVIEW: Added viewport ${vpNumber} on "${layout.name}" (${rect.width}×${rect.height} mm at ${rect.x}, ${rect.y} · ${scaleLabel(scale)}). Click the next corner, or Esc/Enter to finish.`,
      ],
    };
  }
  return null;
}

function parseXY(raw: string): Point2D | null {
  const m = raw.trim().match(/^(-?\d+(?:\.\d+)?)\s*[,;]\s*(-?\d+(?:\.\d+)?)$/);
  if (!m) return null;
  return { x: Number(m[1]), y: Number(m[2]) };
}

export function tryHandleSheetCommandInput(
  state: ActiveCommandState,
  rawInput: string,
  doc: CadDocument,
): CommandActionResult | null {
  const trimmed = rawInput.trim();
  const upper = trimmed.toUpperCase();

  if (state.name === 'PLACEENTS') {
    if (!trimmed || upper === 'DONE' || upper === 'CANCEL') return { nextState: null, logs: ['Placement cancelled.'] };
    const xy = parseXY(trimmed);
    if (xy) return tryHandleSheetCommandPoint(state, xy, doc);
    return { nextState: state, logs: ['Click on the canvas (or type x,y) to place it, or press Esc.'] };
  }

  if (state.name === 'MVIEW') {
    const layoutId = state.entityIds?.[0] ?? doc.activeSpace;
    const layout = doc.layouts.find((l) => l.id === layoutId);
    if (!layout) return { nextState: null };
    const placed = state.numbers?.[1] ?? 0;
    if (!trimmed || upper === 'DONE') {
      const back = sheetCommandCancelResult(state);
      if (back) return { nextState: null, docPatch: back.docPatch, logs: [back.log] };
      return { nextState: null, logs: [`MVIEW: Done (${placed} viewport${placed === 1 ? '' : 's'} placed on "${layout.name}").`] };
    }
    if (upper === 'DIALOG') {
      return { nextState: null, openDialog: 'layouts', dialogTab: 'sheets', logs: ['MVIEW: Opened Sheets & Viewports.'] };
    }
    if (upper === 'ARRANGE') {
      const count = layout.viewports?.length ?? 0;
      if (count === 0) return { nextState: state, logs: ['MVIEW: No viewports to arrange yet — click two corners on the sheet first.'] };
      const rects = autoTileViewportRects(layout, count);
      return {
        nextState: state,
        docPatch: (d) => ({
          ...d,
          layouts: d.layouts.map((l) =>
            l.id === layout.id
              ? { ...l, viewports: (l.viewports ?? []).map((v, i) => ({ ...v, ...rects[i] })) }
              : l,
          ),
        }),
        pushUndo: true,
        logs: [`MVIEW: Arranged ${count} viewport(s) to fill the whole drawing area of "${layout.name}".`],
      };
    }
    const scaleRaw = upper === 'FIT' ? 0 : Number(upper.replace(/^1\s*:\s*/, ''));
    if (upper === 'FIT' || (Number.isFinite(scaleRaw) && scaleRaw > 0 && !trimmed.includes(','))) {
      const scale = upper === 'FIT' ? 0 : scaleRaw;
      return {
        nextState: { ...state, numbers: [scale, placed], prompt: mviewPrompt(layout, state.step, scale, placed) },
        logs: [`MVIEW: New viewports will use scale ${scaleLabel(scale)}.`],
      };
    }
    const xy = parseXY(trimmed);
    if (xy) return tryHandleSheetCommandPoint(state, xy, doc);
    return { nextState: state, logs: ['MVIEW: Click on the sheet, type x,y in sheet mm, a scale (FIT / 50 / 1:100), ARRANGE or DONE.'] };
  }

  if (state.name === 'VPLAYER') {
    const layoutId = state.entityIds?.[0];
    const layout = doc.layouts.find((l) => l.id === layoutId);
    if (!layout) return { nextState: null };
    const viewports = layout.viewports ?? [];
    if (upper === 'DONE' || (!trimmed && state.step === 1)) return { nextState: null, logs: ['VPLAYER: Done.'] };
    if (upper === 'PANEL') {
      return { nextState: null, openDialog: 'layouts', dialogTab: 'sheets', logs: ['VPLAYER: Opened the viewport layer panel (VP Freeze) in Sheets & Viewports.'] };
    }
    if (state.step === 0) {
      const idx = Math.floor(Number(trimmed)) - 1;
      if (!Number.isInteger(idx) || idx < 0 || idx >= viewports.length) {
        return { nextState: state, logs: [`VPLAYER: Enter a viewport number from 1 to ${viewports.length}.`] };
      }
      return {
        nextState: {
          ...state,
          step: 1,
          entityIds: [layout.id, viewports[idx].id],
          prompt: vplayerLayerPrompt(layout, idx),
          options: vplayerLayerOptions(doc, layout, viewports[idx].id),
        },
        expectText: true,
      };
    }
    const vpId = state.entityIds?.[1];
    const vpIndex = viewports.findIndex((v) => v.id === vpId);
    const vp = viewports[vpIndex];
    if (!vpId || !vp) return { nextState: null, logs: ['VPLAYER: The viewport no longer exists.'] };
    const [layerRawIn, colorRaw, visRaw] = trimmed.split(',').map((s) => s.trim());
    const layer = doc.layers.find((l) => l.name.toLowerCase() === (layerRawIn ?? '').toLowerCase());
    if (!layer) {
      return {
        nextState: state,
        logs: [`VPLAYER: No layer named "${layerRawIn ?? ''}". Layers: ${doc.layers.map((l) => l.name).join(', ')}.`],
      };
    }
    const layerName = layer.name;
    const currentOverride = vp.layerOverrides?.[layerName];
    const isHiddenNow = currentOverride?.visible === false;
    const visUp = (visRaw ?? '').toUpperCase();
    let override: Parameters<typeof setViewportLayerOverride>[4];
    let what: string;
    if (visUp === 'RESET') {
      override = null;
      what = `reset "${layerName}" to the normal layer look`;
    } else if (!colorRaw && !visUp) {
      // Bare layer name toggles visibility in this viewport only (the most common task).
      override = { ...(currentOverride ?? {}), visible: isHiddenNow ? true : false };
      what = `${isHiddenNow ? 'showed' : 'hid'} "${layerName}"`;
    } else {
      override = {
        ...(currentOverride ?? {}),
        ...(colorRaw ? { color: colorRaw } : {}),
        ...(visUp === 'HIDE' || visUp === 'OFF' ? { visible: false } : {}),
        ...(visUp === 'SHOW' || visUp === 'ON' ? { visible: true } : {}),
      };
      what = `changed "${layerName}"${colorRaw ? ` to ${colorRaw}` : ''}${visUp ? ` (${visUp.toLowerCase()})` : ''}`;
    }
    const nextDoc = setViewportLayerOverride(doc, layout.id, vpId, layerName, override);
    const nextLayout = nextDoc.layouts.find((l) => l.id === layout.id) ?? layout;
    return {
      nextState: {
        ...state,
        options: vplayerLayerOptions(nextDoc, nextLayout, vpId),
      },
      docPatch: (d) => setViewportLayerOverride(d, layout.id, vpId, layerName, override),
      pushUndo: true,
      expectText: true,
      logs: [`VPLAYER: Viewport ${vpIndex + 1} on "${layout.name}": ${what}. Other viewports are unchanged. Type another layer or press Enter when done.`],
    };
  }
  return null;
}

export function tryComputeSheetPreview(
  state: ActiveCommandState,
  cursor: Point2D,
): { entities: CadEntity[]; rubberBands: { p1: Point2D; p2: Point2D; color?: string; dashed?: boolean }[] } | null {
  if (state.name === 'PLACEENTS') {
    return { entities: placedEntities(state, cursor), rubberBands: [] };
  }
  return null;
}

/**
 * Esc/Enter on an MVIEW that switched to a sheet but placed nothing: go back to where the user was
 * (usually Model Space), so a cancelled click on "+ Viewport" leaves no trace.
 */
export function sheetCommandCancelResult(state: ActiveCommandState): { docPatch: (d: CadDocument) => CadDocument; log: string } | null {
  if (state.name !== 'MVIEW' || (state.numbers?.[1] ?? 0) > 0) return null;
  const marker = state.pendingText ?? '';
  if (!marker.startsWith(MVIEW_RETURN_PREFIX)) return null;
  const space = marker.slice(MVIEW_RETURN_PREFIX.length);
  return {
    docPatch: (d) => ({ ...d, activeSpace: space === 'model' || d.layouts.some((l) => l.id === space) ? space : 'model' }),
    log: `MVIEW cancelled — no viewport placed, back to ${space === 'model' ? 'Model Space' : 'the previous sheet'}.`,
  };
}
