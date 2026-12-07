import type { CadDocument } from '@core/index';
import { writeDwgR2000WithReport, type DwgR2000WriteReport } from '@dwg/r2000Writer';
import { writeDxf, type DxfExportVersion } from '@dxf/writer';
import { readDwgVersionMagic } from './templateIO';

/**
 * DWG + DXF exchange export (DWGOUTMODERN, preview group `sheets_publish_packaging`).
 *
 * Uses the R2000 binary writer shared with WBLOCK and reads the version from the file header.
 */

const DWG_RELEASE_NAMES: Record<string, string> = {
  AC1004: 'AutoCAD R9 (1987)',
  AC1006: 'AutoCAD R10',
  AC1009: 'AutoCAD R11/R12',
  AC1012: 'AutoCAD R13',
  AC1014: 'AutoCAD R14',
  AC1015: 'AutoCAD 2000',
  AC1018: 'AutoCAD 2004',
  AC1021: 'AutoCAD 2007',
  AC1024: 'AutoCAD 2010',
  AC1027: 'AutoCAD 2013',
  AC1032: 'AutoCAD 2018',
};

export function describeDwgVersion(magic: string | null): string {
  if (!magic) return 'unknown DWG version';
  return `${magic} — ${DWG_RELEASE_NAMES[magic] ?? 'AutoCAD'}`;
}

export interface DwgExchangeResult {
  dwgBytes: Uint8Array;
  /** DWG version read back from the written file header (e.g. "AC1004"). */
  dwgVersion: string | null;
  dxfText?: string;
  dxfVersion?: DxfExportVersion;
  report: Omit<DwgR2000WriteReport, 'bytes'>;
}

export function exportDwgExchange(
  doc: CadDocument,
  options: { includeDxf?: boolean; dxfVersion?: DxfExportVersion } = {},
): DwgExchangeResult {
  const { bytes: dwgBytes, ...report } = writeDwgR2000WithReport(doc);
  const dwgVersion = readDwgVersionMagic(dwgBytes);
  const includeDxf = options.includeDxf ?? true;
  const dxfVersion: DxfExportVersion = options.dxfVersion ?? 'AC1015';
  return {
    dwgBytes,
    dwgVersion,
    ...(includeDxf ? { dxfText: writeDxf(doc, { version: dxfVersion }), dxfVersion } : {}),
    report,
  };
}
