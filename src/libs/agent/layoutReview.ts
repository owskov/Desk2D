import { insertAttributeSlots, type CadDocument, type EntityType } from '@core/index';

export const REVIEW_INSTRUCTIONS =
  'After editing text, dimensions or layout, before saving or finishing, inspect the full PNG returned by the edit. If missing, call cad_render_preview with format="png", width=1800, height=1200, showGrid=false, showAxes=false, showScaleBar=false and no bbox. Check titles, part labels, dimension values, arrows and lines against each other and part outlines. Zoom dense areas with extra bbox previews. Correct overlaps in your work without changing part geometry or measurements, then render again. After inspecting the final image call cad_inspect_summary with visualReview="clear" or "issues". Report any remaining issues. If you cannot see the image, say so and omit visualReview. Counts alone are insufficient.';

export type LayoutWarning = 'missing' | 'issues';
const annotations = new Set<EntityType>(['text', 'mtext', 'arctext', 'dimension', 'leader', 'tolerance', 'table']);

function hasLabels(doc: CadDocument) {
  return doc.entities.some(e => {
    if (annotations.has(e.type)) return true;
    if (e.type !== 'insert') return false;
    const blk = Object.prototype.hasOwnProperty.call(doc.blocks, e.blockName) ? doc.blocks[e.blockName] : undefined;
    const hasShownAttrs = blk ? insertAttributeSlots(e, blk).some(s => s.shown) : Object.keys(e.attributes ?? {}).length > 0;
    return hasShownAttrs || Boolean(blk?.entities.some(b => annotations.has(b.type)));
  });
}

// Even moving geometry under an unchanged label can make the label unreadable.
export function affectsLayout(before: CadDocument, after: CadDocument, tool: string) {
  return tool === 'cad_nest' || hasLabels(after) || hasLabels(before) ||
    before.activeSpace !== after.activeSpace || JSON.stringify(before.layouts) !== JSON.stringify(after.layouts);
}
