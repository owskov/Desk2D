import type { CadDocument, CadEntity, CadUnit, DimStyle, DimStyleOverrides } from './types';

type Styles = Pick<CadDocument, 'dimStyle' | 'dimStyles'> & Partial<Pick<CadDocument, 'settings'>>;

/** Preserve exact table references first. Inch and foot drawings may also
 * reference the same CAD style using a different capitalization. */
export function referencedDimStyle(doc: Styles, name?: string): DimStyle | undefined {
  if (!name) return undefined;
  const styles = doc.dimStyles;
  if (styles) {
    for (let i = 0; i < styles.length; i++) if (styles[i].name === name) return styles[i];
  }
  if (doc.settings?.units !== 'in' && doc.settings?.units !== 'ft') return undefined;
  const key = name.trim().toLowerCase();
  return styles?.find(s => s.name.toLowerCase() === key) ??
    (doc.dimStyle.name.toLowerCase() === key ? doc.dimStyle : undefined);
}

/**
 * Metric drawings use exact table names. Keep the style already used by an
 * inch/foot drawing before changing that lookup rule. This includes references
 * in unscaled spaces. Do not invent a name for an unnamed or missing style.
 */
export function preserveMetricStyleReferences(doc: CadDocument, to: CadUnit): CadDocument {
  const from = doc.settings.units;
  if ((from !== 'in' && from !== 'ft') || to === 'in' || to === 'ft') return doc;
  function bind(items: CadEntity[]): CadEntity[] {
    let result = items;
    for (let i = 0; i < items.length; i++) {
      const e = items[i];
      let next = e;
      if (e.type === 'dimension' && e.styleName) {
        const name = referencedDimStyle(doc, e.styleName)?.name;
        if (name && name !== e.styleName) next = { ...e, styleName: name };
      } else if (e.type === 'xref') {
        const entities = bind(e.entities);
        if (entities !== e.entities) next = { ...e, entities };
      }
      if (next === e) continue;
      if (result === items) result = items.slice();
      result[i] = next;
    }
    return result;
  }

  const entities = bind(doc.entities);
  let blocks = doc.blocks;
  for (const [key, block] of Object.entries(doc.blocks)) {
    const children = bind(block.entities);
    if (children === block.entities) continue;
    if (blocks === doc.blocks) blocks = { ...blocks };
    blocks[key] = { ...block, entities: children };
  }
  const layouts = doc.layouts.map(layout => {
    const paperEntities = layout.paperEntities && bind(layout.paperEntities);
    return paperEntities === layout.paperEntities ? layout : { ...layout, paperEntities };
  });
  return { ...doc, entities, blocks, layouts };
}

/** A lone DIMTP or DIMTM override can turn a symmetric tolerance into a
 * deviation. An unused lower bound on the style itself cannot. */
export function mergeDimStyle<T extends Partial<DimStyle>>(base: T, own: DimStyleOverrides): T & DimStyleOverrides {
  const style = { ...base, ...own };
  if ((style.toleranceMode === 'symmetrical' || (style.toleranceMode === 'deviation' && own.toleranceMode === undefined)) &&
      (own.toleranceUpper !== undefined || own.toleranceLower !== undefined || own.toleranceMode !== undefined) &&
      style.toleranceUpper !== undefined && style.toleranceLower !== undefined) {
    if (own.toleranceMode === 'symmetrical' && own.toleranceUpper !== undefined && own.toleranceLower !== undefined) {
      style.toleranceLower = style.toleranceUpper;
    } else {
      style.toleranceMode = Math.abs(style.toleranceUpper - style.toleranceLower) < 1e-9 ? 'symmetrical' : 'deviation';
    }
  }
  return style;
}
