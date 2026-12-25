import type { AppLanguage } from '@core/i18n';
import { trUi } from '@core/i18n';
import { entityTypeName } from '@parametric/index';

/** Object types with a noun in entityTypeName (entityNoun:: keys). */
const NOUN_TYPES = new Set(['line', 'circle', 'arc', 'polyline', 'point', 'ellipse', 'spline', 'text', 'insert', 'hatch', 'dimension']);

/** Other object types, translated under the entityType:: context. */
const OTHER_TYPES: Record<string, string> = {
  mtext: 'Multiline Text', mline: 'Multiline', wipeout: 'Wipeout', table: 'Table', image: 'Image',
  pdfunderlay: 'PDF Underlay', gradient: 'Gradient', region: 'Region', tolerance: 'Tolerance', arctext: 'Arc Text',
  leader: 'Leader', xref: 'Xref', xline: 'Construction Line', ray: 'Ray', donut: 'Donut',
};

/**
 * An object type as a user reads it in lists and headers ("Kreis", "Block", "Mehrzeiliger Text") instead of the DXF
 * name ("CIRCLE", "INSERT", "MTEXT"). Unknown types keep their DXF name.
 */
export function entityTypeLabel(type: string, lang: AppLanguage): string {
  const other = OTHER_TYPES[type];
  if (other) return trUi(other, lang, 'entityType');
  if (!NOUN_TYPES.has(type)) return type.toUpperCase();
  const n = entityTypeName(type, lang);
  return n.charAt(0).toLocaleUpperCase(lang) + n.slice(1);
}
