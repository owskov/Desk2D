import { sheetHasOwnTitleArea } from './paperSheet';
import type { CadDocument, CadEntity, LayoutConfig } from './types';

/**
 * papirrum-skriv: drawing and editing directly on a layout sheet.
 *
 * The objects of a sheet (`layout.paperEntities`) are kept in paper millimetres with the origin in the lower-left corner
 * of the sheet. The command engine works on `doc.entities` in the drawing's own units. `paperSpaceView` therefore gives
 * the engine a drawing in which the sheet's objects ARE the entities, in millimetres, with a world UCS and no model
 * rules (constraints, groups, traces). `mergePaperSpaceView` writes what a command changed back to that sheet only: the
 * Model Space objects, rules, settings, camera and UCS always come from the real drawing, so nothing a command does on a
 * sheet can change the model.
 */

/** Default height of new text on a sheet: 3.5 mm on the paper (ISO 3098), whatever the scale of the views. */
export const PAPER_TEXT_HEIGHT_MM = 3.5;

/** The sheet the user works on, or null in Model Space. */
export function activePaperLayout(doc: CadDocument): LayoutConfig | null {
  if (doc.activeSpace === 'model') return null;
  return doc.layouts?.find((l) => l.id === doc.activeSpace) ?? null;
}

const NO_ENTITIES: CadEntity[] = [];
const viewCache = new WeakMap<CadDocument, CadDocument>();
const viewLayout = new WeakMap<CadDocument, string>();

/**
 * The drawing as a command on the active sheet sees it: the sheet's objects as `entities` (paper millimetres), Model
 * Space as the active space so every command and pick works unchanged, no model rules and the paper defaults
 * (units mm, text 3.5 mm, no grid snap in drawing units). Null in Model Space. The same drawing gives the same view.
 */
export function paperSpaceView(doc: CadDocument): CadDocument | null {
  const layout = activePaperLayout(doc);
  if (!layout) return null;
  const cached = viewCache.get(doc);
  if (cached) return cached;
  const view: CadDocument = {
    ...doc,
    entities: layout.paperEntities ?? NO_ENTITIES,
    activeSpace: 'model',
    constraints: [],
    parameters: [],
    groups: undefined,
    traces: undefined,
    activeTraceId: null,
    wireNets: undefined,
    tiledVports: 'single',
    ucs: { origin: { x: 0, y: 0 }, rotation: 0 },
    ucsPrevious: undefined,
    settings: {
      ...doc.settings,
      units: 'mm',
      textHeight: PAPER_TEXT_HEIGHT_MM,
      annotativeScale: 1,
      snapEnabled: false,
      gridVisible: false,
      isometricSnap: false,
    },
  };
  viewCache.set(doc, view);
  viewLayout.set(view, layout.id);
  return view;
}

/** True when `view` is a sheet view made by `paperSpaceView` (its layout id), else null. */
export function paperViewLayoutId(view: CadDocument): string | null {
  return viewLayout.get(view) ?? null;
}

/**
 * `real` with the sheet `layoutId` holding the objects of `edited` (a changed sheet view). Model Space objects, rules,
 * settings, camera, UCS and the active space are kept from `real`; block definitions, layers and styles a command
 * added are taken over (a block inserted on the sheet brings its definition). A missing sheet leaves `real` unchanged.
 */
export function mergePaperSpaceView(real: CadDocument, layoutId: string, edited: CadDocument): CadDocument {
  if (!real.layouts?.some((l) => l.id === layoutId)) return real;
  const sheet = real.layouts.find((l) => l.id === layoutId)!;
  if (edited.entities === (sheet.paperEntities ?? NO_ENTITIES) && edited.blocks === real.blocks && edited.layers === real.layers &&
    edited.textStyles === real.textStyles && edited.currentLayer === real.currentLayer) {
    return real;
  }
  return {
    ...edited,
    // Model Space and everything that belongs to it stays exactly as it was.
    entities: real.entities,
    constraints: real.constraints,
    parameters: real.parameters,
    groups: real.groups,
    traces: real.traces,
    activeTraceId: real.activeTraceId,
    wireNets: real.wireNets,
    tiledVports: real.tiledVports,
    ucs: real.ucs,
    ucsPrevious: real.ucsPrevious,
    settings: real.settings,
    camera: real.camera,
    namedViews: real.namedViews,
    activeSpace: real.activeSpace,
    layouts: real.layouts.map((l) => (l.id === layoutId ? sheetAfterEdit(real, l, edited) : l)),
  };
}

/**
 * The sheet with the edited objects. A note or cloud written into the strip of Desk2D's title block is the user's own
 * object, not a title block of the sheet's own: the sheet then keeps Desk2D's title block (`keepTitleBlock`), on
 * screen, in PDF and in the saved file, also after opening it again.
 */
function sheetAfterEdit(real: CadDocument, sheet: LayoutConfig, edited: CadDocument): LayoutConfig {
  const next: LayoutConfig = { ...sheet, paperEntities: edited.entities };
  if (!sheet.showTitleBlock || sheet.keepTitleBlock || edited.entities === sheet.paperEntities) return next;
  if (sheetHasOwnTitleArea(real, sheet)) return next;
  return sheetHasOwnTitleArea({ ...real, blocks: edited.blocks, layers: edited.layers }, next) ? { ...next, keepTitleBlock: true } : next;
}

/**
 * A command's change made on a sheet view, applied to the real drawing: the change runs on the sheet view of whatever
 * drawing it is given (so a queued change still sees the latest sheet), and only that sheet is written back.
 */
export function paperPatch(layoutId: string, patch: (doc: CadDocument) => CadDocument): (doc: CadDocument) => CadDocument {
  return (real) => {
    const onSheet = real.activeSpace === layoutId ? real : { ...real, activeSpace: layoutId };
    const view = paperSpaceView(onSheet);
    if (!view) return real;
    const edited = patch(view);
    if (edited === view) return real;
    return mergePaperSpaceView(real, layoutId, edited);
  };
}
