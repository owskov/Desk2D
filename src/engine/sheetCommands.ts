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
import { bboxUnion, emptyBBox, isBBoxValid } from '@geom/index';
import type { AppLanguage, CadDocument, CadEntity, LayoutConfig, PaperViewport } from '@core/index';
import { translateEntity, createId, entityBBox } from '@core/index';
import {
  arrangeViewports,
  createViewportFromRect,
  isLayerHiddenInViewport,
  normalizePaperRect,
  viewportOverlap,
  paperSheetSizeMm,
  setLayerHiddenInViewport,
} from '@core/paperSheet';
import type { ActiveCommandState, CommandActionResult } from './commandRunner';
import { trBi } from '@core/i18n';

/** Commands from this group that are safe (and meaningful) while a Paper Space sheet is active. */
export const SHEET_PAPER_SPACE_SAFE_COMMANDS: readonly string[] = [
  'VPLAYER', 'MVIEW', 'PAGESETUP', 'PUBLISH', 'LAYOUT', 'SHEETSET', 'PLOTSTYLE', 'LAYERSTATE',
  'ETRANSMIT', 'TEMPLATE', 'SAVEGIT', 'DWGOUTMODERN',
];

export type PackageExportMode = 'etransmit' | 'template' | 'git' | 'dwg';

const MVIEW_SCALE_CHIPS: ActiveCommandState['options'] = [
  { label: 'Fit', labelDa: 'Tilpas', keyword: 'FIT' },
  { label: '1:20', keyword: '20' },
  { label: '1:50', keyword: '50' },
  { label: '1:100', keyword: '100' },
];

function scaleLabel(scale: number): string {
  return scale > 0 ? `1:${scale}` : 'Fit';
}

function mviewPrompt(step: number, scale: number, placed: number): Pick<ActiveCommandState, 'prompt' | 'promptDa'> {
  const head = `MVIEW (${scaleLabel(scale)}${placed > 0 ? `, ${placed} placed` : ''})`;
  const headDa = `MVIEW (${scale > 0 ? scaleLabel(scale) : 'Tilpas'}${placed > 0 ? `, ${placed} placeret` : ''})`;
  return {
    prompt: `${head}: ${step === 0 ? 'Click the first corner' : 'Click the opposite corner (Esc to finish)'}:`,
    promptDa: `${headDa}: ${step === 0 ? 'Klik på det første hjørne' : 'Klik på det modsatte hjørne (Esc afslutter)'}:`,
  };
}

function mviewOptions(): ActiveCommandState['options'] {
  return [
    ...MVIEW_SCALE_CHIPS,
    { label: 'Auto-arrange', labelDa: 'Arrangér automatisk', keyword: 'ARRANGE' },
    { label: 'Open Sheets…', labelDa: 'Åbn ark…', keyword: 'DIALOG' },
    { label: 'Done', labelDa: 'Afslut', keyword: 'DONE' },
  ];
}

const MVIEW_RETURN_PREFIX = 'return:';

function makeMviewState(layout: LayoutConfig, scale = 0, placed = 0, returnSpace?: string): ActiveCommandState {
  return {
    ...(returnSpace ? { pendingText: `${MVIEW_RETURN_PREFIX}${returnSpace}` } : {}),
    name: 'MVIEW',
    step: 0,
    ...mviewPrompt(0, scale, placed),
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

function vplayerLayerPrompt(vpIndex: number): Pick<ActiveCommandState, 'prompt' | 'promptDa'> {
  return {
    prompt: `VPLAYER · Viewport ${vpIndex + 1}: Choose a layer to show or hide:`,
    promptDa: `VPLAYER · Viewport ${vpIndex + 1}: Vælg et lag, der skal vises eller skjules:`,
  };
}

const VPLAYER_MAX_CHIPS = 8;

function vplayerLayerOptions(doc: CadDocument, layout: LayoutConfig, vpId: string): ActiveCommandState['options'] {
  const vp = layout.viewports?.find((v) => v.id === vpId);
  const used = new Set(doc.entities.map((entity) => entity.layer.toUpperCase()));
  const layers = doc.layers
    .filter((layer) => layer.name.toUpperCase() !== 'DEFPOINTS')
    .sort((a, b) => Number(used.has(b.name.toUpperCase())) - Number(used.has(a.name.toUpperCase())));
  const layerChips = layers.slice(0, VPLAYER_MAX_CHIPS).map((l) => {
    const isHidden = vp ? isLayerHiddenInViewport(vp, l.name) : false;
    // Explicit action, so a layer named DONE or PANEL is hidden/shown instead of running that option.
    return {
      label: `${isHidden ? 'Show' : 'Hide'} ${l.name}`,
      labelDa: `${isHidden ? 'Vis' : 'Skjul'} ${l.name}`,
      keyword: `${l.name},${isHidden ? 'SHOW' : 'HIDE'}`,
    };
  });
  return [
    ...layerChips,
    { label: 'All layers in Sheets…', labelDa: 'Alle lag i Ark…', keyword: 'PANEL' },
    { label: 'Done', labelDa: 'Afslut', keyword: 'DONE' },
  ];
}

function vplayerLayerState(doc: CadDocument, layout: LayoutConfig, idx: number, base: ActiveCommandState): ActiveCommandState {
  const vp = (layout.viewports ?? [])[idx];
  return {
    ...base,
    name: 'VPLAYER',
    step: 1,
    entityIds: [layout.id, vp.id],
    ...vplayerLayerPrompt(idx),
    options: vplayerLayerOptions(doc, layout, vp.id),
  };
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
        prompt: 'VPLAYER: Click a viewport or enter its number:',
        promptDa: 'VPLAYER: Klik på en viewport, eller indtast nummeret:',
        options: viewports.map((v, idx) => ({
          label: `Viewport ${idx + 1} (${scaleLabel(v.scale)})`,
          labelDa: `Viewport ${idx + 1} (${v.scale > 0 ? scaleLabel(v.scale) : 'Tilpas'})`,
          keyword: String(idx + 1),
        })),
        points: [],
        entityIds: [layout.id],
      },
      ...(docPatch ? { docPatch } : {}),
      expectText: true,
      logs: [`VPLAYER: ${switchLog}Click the viewport whose layers you want to change.`],
    };
  }
  return {
    nextState: {
      name: 'VPLAYER',
      step: 1,
      ...vplayerLayerPrompt(0),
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
  uiLang: AppLanguage = 'en',
): ActiveCommandState {
  return {
    name: 'PLACEENTS',
    step: 0,
    mode: 'PLACE',
    prompt: `${label}: ${trBi("Click to place the top-left corner (OSNAP)", "Klik, hvor det øverste venstre hjørne skal stå (OSNAP)", uiLang)}:`,
    options: [{ label: 'Cancel', labelDa: 'Annullér', keyword: 'CANCEL' }],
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
    const bounds = ents.reduce((box, entity) => bboxUnion(box, entityBBox(entity, doc)), emptyBBox());
    const tmpl = state.pendingText ?? 'Placed object at (%x, %y).';
    return {
      nextState: null,
      docPatch: (d) => ({ ...d, entities: [...d.entities, ...ents] }),
      pushUndo: true,
      selection: ids,
      ...(isBBoxValid(bounds) ? {
        zoomAction: {
          window: [{ x: bounds.minX, y: bounds.minY }, { x: bounds.maxX, y: bounds.maxY }],
          restoreViewOnUndo: true,
        },
      } : {}),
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
    // The canvas sends the already-snapped point it showed in the ghost; typed x,y is taken exactly.
    const snapped = clampToSheet(pt, layout);
    const scale = state.numbers?.[0] ?? 0;
    const placed = state.numbers?.[1] ?? 0;
    if (state.step === 0) {
      return {
        nextState: { ...state, step: 1, points: [snapped], basePoint: snapped, ...mviewPrompt(1, scale, placed) },
      };
    }
    const first = state.points[0] ?? snapped;
    const rect = normalizePaperRect(first, snapped, layout);
    if (!rect) {
      return {
        nextState: { ...state, step: 0, points: [], basePoint: null, ...mviewPrompt(0, scale, placed) },
        logs: ['MVIEW: That rectangle is smaller than 5 mm — click the first corner again.'],
      };
    }
    const vp = createViewportFromRect(rect, doc, scale);
    // (viewport frame = exactly the rectangle shown by the ghost)
    const nextPlaced = placed + 1;
    const vpNumber = (layout.viewports?.length ?? 0) + 1;
    const overlap = viewportOverlap(layout, rect);
    return {
      nextState: {
        ...state,
        step: 0,
        points: [],
        basePoint: null,
        numbers: [scale, nextPlaced, state.numbers?.[2] ?? 0],
        ...mviewPrompt(0, scale, nextPlaced),
      },
      docPatch: (d) => ({
        ...d,
        layouts: d.layouts.map((l) => (l.id === layout.id ? { ...l, viewports: [...(l.viewports ?? []), vp] } : l)),
      }),
      pushUndo: true,
      logs: [
        `MVIEW: Added viewport ${vpNumber} on "${layout.name}" (${rect.width}×${rect.height} mm at ${rect.x}, ${rect.y} · ${scaleLabel(scale)}). Click the next corner, or Esc/Enter to finish.`,
        ...(overlap ? [overlap === 'title'
          ? 'MVIEW: Frame overlaps the title block. Undo or edit its position in Sheets.'
          : 'MVIEW: Frames overlap. Undo or edit their positions in Sheets.'] : []),
      ],
    };
  }
  if (state.name === 'VPLAYER' && state.step === 0) {
    const layout = doc.layouts.find((l) => l.id === state.entityIds?.[0]);
    if (!layout) return { nextState: null };
    const vps = layout.viewports ?? [];
    let idx = -1;
    for (let i = vps.length - 1; i >= 0; i--) {
      const v = vps[i];
      if (pt.x >= v.x && pt.x <= v.x + v.width && pt.y >= v.y && pt.y <= v.y + v.height) {
        idx = i;
        break;
      }
    }
    if (idx < 0) return { nextState: state, logs: ['VPLAYER: That click is not inside a viewport — click inside one of the viewport frames.'] };
    return { nextState: vplayerLayerState(doc, layout, idx, state), expectText: true, logs: [`VPLAYER: Viewport ${idx + 1} selected.`] };
  }
  return null;
}

function clampToSheet(pt: Point2D, layout: LayoutConfig): Point2D {
  const { pw, ph } = paperSheetSizeMm(layout);
  return { x: Math.min(pw, Math.max(0, pt.x)), y: Math.min(ph, Math.max(0, pt.y)) };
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
      const arrangedNote = (state.numbers?.[2] ?? 0) > 0 ? ', viewports arranged' : '';
      return { nextState: null, logs: [`MVIEW: Done (${placed} viewport${placed === 1 ? '' : 's'} placed${arrangedNote} on "${layout.name}").`] };
    }
    if (upper === 'DIALOG') {
      return { nextState: null, openDialog: 'layouts', dialogTab: 'sheets', logs: ['MVIEW: Opened Sheets & Viewports.'] };
    }
    if (upper === 'ARRANGE') {
      const all = layout.viewports ?? [];
      const free = all.filter((v) => !v.locked);
      const lockedCount = all.length - free.length;
      if (all.length === 0) return { nextState: state, logs: ['MVIEW: No viewports to arrange yet — click two corners on the sheet first.'] };
      if (free.length === 0) return { nextState: state, logs: ['MVIEW: All viewports are locked — unlock one in Sheets › Viewports to arrange it.'] };
      const arranged = arrangeViewports(layout);
      if (!arranged) {
        return {
          nextState: state,
          logs: [`MVIEW: No room to arrange around the ${lockedCount} locked viewport(s) — unlock them in Sheets › Viewports or move them first.`],
        };
      }
      return {
        // Arranging counts as a result: Esc/Enter now keeps the sheet visible (§7.3)
        nextState: { ...state, numbers: [state.numbers?.[0] ?? 0, placed, 1], pendingText: undefined },
        docPatch: (d) => ({ ...d, layouts: d.layouts.map((l) => (l.id === layout.id ? { ...l, viewports: arranged } : l)) }),
        pushUndo: true,
        logs: [
          `MVIEW: Arranged ${free.length} viewport(s) to fill the drawing area of "${layout.name}"${lockedCount > 0 ? ` (${lockedCount} locked viewport(s) left in place)` : ''}.`,
        ],
      };
    }
    const scaleRaw = upper === 'FIT' ? 0 : Number(upper.replace(/^1\s*:\s*/, ''));
    if (upper === 'FIT' || (Number.isFinite(scaleRaw) && scaleRaw > 0 && !trimmed.includes(','))) {
      const scale = upper === 'FIT' ? 0 : scaleRaw;
      return {
        nextState: { ...state, numbers: [scale, placed, state.numbers?.[2] ?? 0], ...mviewPrompt(state.step, scale, placed) },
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
    if (upper === 'PANEL' && state.step === 1) {
      return { nextState: null, openDialog: 'layouts', dialogTab: `vp-layers:${state.entityIds?.[1]}`, logs: ['VPLAYER: Opened the selected viewport’s layers in Sheets & Viewports.'] };
    }
    if (state.step === 0) {
      const idx = Math.floor(Number(trimmed)) - 1;
      if (!Number.isInteger(idx) || idx < 0 || idx >= viewports.length) {
        return { nextState: state, logs: [`VPLAYER: Enter a viewport number from 1 to ${viewports.length}.`] };
      }
      return { nextState: vplayerLayerState(doc, layout, idx, state), expectText: true };
    }
    const vpId = state.entityIds?.[1];
    const vpIndex = viewports.findIndex((v) => v.id === vpId);
    const vp = viewports[vpIndex];
    if (!vpId || !vp) return { nextState: null, logs: ['VPLAYER: The viewport no longer exists.'] };
    const parts = trimmed.split(',').map((s) => s.trim());
    const layerRawIn = parts[0];
    let colorRaw = parts[1] ?? '';
    let visRaw = parts[2] ?? '';
    // "LAYER,hide" / "LAYER,show" / "LAYER,reset" (one comma) mean visibility, not a colour.
    if (!visRaw && /^(HIDE|OFF|SHOW|ON|RESET|FREEZE|THAW)$/i.test(colorRaw)) {
      visRaw = colorRaw;
      colorRaw = '';
    }
    if (visRaw && !/^(HIDE|OFF|SHOW|ON|RESET|FREEZE|THAW)$/i.test(visRaw)) {
      return { nextState: state, logs: [`VPLAYER: "${visRaw}" is not an option — use HIDE, SHOW or RESET (e.g. WALLS,,hide or WALLS,#ef4444,show).`] };
    }
    if (/^FREEZE$/i.test(visRaw)) visRaw = 'HIDE';
    if (/^THAW$/i.test(visRaw)) visRaw = 'SHOW';
    if (colorRaw && !/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(colorRaw)) {
      return { nextState: state, logs: [`VPLAYER: "${colorRaw}" is not a colour — use a hex colour like #ef4444 (e.g. WALLS,#ef4444), or HIDE / SHOW / RESET.`] };
    }
    const layer = doc.layers.find((l) => l.name.toLowerCase() === (layerRawIn ?? '').toLowerCase());
    if (!layer) {
      return {
        nextState: state,
        logs: [`VPLAYER: No layer named "${layerRawIn ?? ''}". Layers: ${doc.layers.map((l) => l.name).join(', ')}.`],
      };
    }
    const layerName = layer.name;
    const isHiddenNow = isLayerHiddenInViewport(vp, layerName);
    const visUp = (visRaw ?? '').toUpperCase();
    let hidden: boolean | null = null; // null = keep
    let colorPatch: string | null | undefined; // undefined = keep, null = clear
    let what: string;
    if (visUp === 'RESET') {
      hidden = false;
      colorPatch = null;
      what = `reset "${layerName}" to the normal layer look`;
    } else if (!colorRaw && !visUp) {
      // Bare layer name toggles visibility in this viewport only (the most common task).
      hidden = !isHiddenNow;
      what = `${isHiddenNow ? 'showed' : 'hid'} "${layerName}"`;
    } else {
      if (visUp === 'HIDE' || visUp === 'OFF') hidden = true;
      if (visUp === 'SHOW' || visUp === 'ON') hidden = false;
      if (colorRaw) colorPatch = colorRaw;
      what = `changed "${layerName}"${colorRaw ? ` to ${colorRaw}` : ''}${visUp ? ` (${visUp.toLowerCase()})` : ''}`;
    }
    const applyTo = (v: PaperViewport): PaperViewport => {
      let out = hidden === null ? v : setLayerHiddenInViewport(v, layerName, hidden);
      if (colorPatch !== undefined) {
        const ovs: NonNullable<PaperViewport['layerOverrides']> = Object.assign(Object.create(null), out.layerOverrides ?? {});
        const { color: _old, ...rest } = ovs[layerName] ?? {};
        if (colorPatch === null) {
          if (Object.keys(rest).length === 0) delete ovs[layerName];
          else ovs[layerName] = rest;
        } else ovs[layerName] = { ...rest, color: colorPatch };
        out = { ...out, layerOverrides: ovs };
      }
      return out;
    };
    const patch = (d: CadDocument): CadDocument => ({
      ...d,
      layouts: d.layouts.map((l) => (l.id === layout.id ? { ...l, viewports: (l.viewports ?? []).map((v) => (v.id === vpId ? applyTo(v) : v)) } : l)),
    });
    const nextDoc = patch(doc);
    const nextLayout = nextDoc.layouts.find((l) => l.id === layout.id) ?? layout;
    return {
      nextState: {
        ...state,
        options: vplayerLayerOptions(nextDoc, nextLayout, vpId),
      },
      docPatch: patch,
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
