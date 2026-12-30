import type { CadDocument } from '@core/index';
import type { SvgExportOptions } from './svgExporter';

/** Ordinary exports are viewing copies. Only nesting or an explicit machine export
 * requests the separate cutFile rendering. Never interpret stored UI preferences here. */
export function svgExportOptions(doc: CadDocument, cutOverride?: boolean): SvgExportOptions {
  const cutFile = cutOverride ?? doc.entities.some((e) => e.nestCopy?.role === 'part');
  return { theme: 'light', background: !cutFile, constructionLines: !cutFile, cutFile };
}
