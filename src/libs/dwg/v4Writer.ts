import type { CadDocument } from '@core/index';
import { writeDwg } from './writer';
import { writeDxf } from '@dxf/index';

/**
 * FR-030: DWG Export Orchestrator.
 * Note: `@mlightcad/libredwg-web` is read-only for binary DWG in browser/WASM builds.
 * Rather than probing non-existent WASM methods, this module transparently emits our
 * zero-dependency pure-TS binary `.dwg` (`AC1004`, readable by AutoCAD/BricsCAD/QCAD/LibreCAD)
 * paired with a companion ASCII `.dxf` (`AC1015` / AutoCAD 2000 DXF, supporting splines, hatches,
 * layouts, and blocks; complex v4-only metadata such as section-style fills and live worksheets are simplified).
 */

export type DwgExportVersion = 'AC1004' | 'AC1024' | 'AC1032';

export interface ModernDwgExportOptions {
  version?: DwgExportVersion;
  includeCompanionDxf?: boolean;
}

export interface ModernDwgExportResult {
  bytes: Uint8Array;
  requestedVersion: DwgExportVersion;
  actualVersion: 'AC1004';
  companionDxfVersion?: 'AC1015';
  usedWasmEncoder: false;
  companionDxf?: string;
  warnings: string[];
}

export async function exportDocumentToDwgModern(
  doc: CadDocument,
  options: ModernDwgExportOptions = {},
): Promise<ModernDwgExportResult> {
  const requestedVersion: DwgExportVersion = options.version ?? 'AC1032';
  const warnings: string[] = [];
  if (requestedVersion !== 'AC1004') {
    warnings.push(
      `Binary ${requestedVersion} DWG encoding requires a native write-enabled DWG library; exported universal AC1004 binary .dwg${options.includeCompanionDxf ? ' + AC1015 (AutoCAD 2000) companion .dxf (note: v4-only metadata such as section fills/worksheets is simplified in DXF)' : ''}.`,
    );
  }
  const bytes = writeDwg(doc);
  return {
    bytes,
    requestedVersion,
    actualVersion: 'AC1004',
    companionDxfVersion: options.includeCompanionDxf ? 'AC1015' : undefined,
    usedWasmEncoder: false,
    companionDxf: options.includeCompanionDxf ? writeDxf(doc) : undefined,
    warnings,
  };
}
