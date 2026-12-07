import type { CadDocument } from '@core/index';
import { summarizeDwgExportSimplifications, writeDwg } from '@dwg/writer';
import { writeDxf, type DxfExportVersion } from '@dxf/writer';
import { readDwgVersionMagic } from './templateIO';

/**
 * DWG + DXF exchange export (DWGOUTMODERN, preview group `sheets_publish_packaging`).
 *
 * Uses the ONE shared binary DWG writer (`writeDwg`, also used by DWGOUT, WBLOCK, eTransmit and
 * `.dwt` templates) and reports the DWG version it ACTUALLY wrote, read back from the file header —
 * never the version that was merely requested. When the shared writer is upgraded (tracked on the
 * `fix/blocks-xref-preview-ux` branch) this export picks the new version up automatically.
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

/** True when the DWG version is AutoCAD 2000 (AC1015) or newer. */
export function isModernDwgVersion(magic: string | null): boolean {
  if (!magic) return false;
  const n = Number(magic.slice(2));
  return Number.isFinite(n) && n >= 1015;
}

export interface DwgExchangeResult {
  dwgBytes: Uint8Array;
  /** DWG version read back from the written file header (e.g. "AC1004"). */
  dwgVersion: string | null;
  dxfText?: string;
  dxfVersion?: DxfExportVersion;
  /** Plain-language notes about what the DWG simplifies (empty when nothing is lost). */
  notices: string[];
}

export function exportDwgExchange(
  doc: CadDocument,
  options: { includeDxf?: boolean; dxfVersion?: DxfExportVersion } = {},
): DwgExchangeResult {
  const dwgBytes = writeDwg(doc);
  const dwgVersion = readDwgVersionMagic(dwgBytes);
  const includeDxf = options.includeDxf ?? true;
  const dxfVersion: DxfExportVersion = options.dxfVersion ?? 'AC1015';
  return {
    dwgBytes,
    dwgVersion,
    ...(includeDxf ? { dxfText: writeDxf(doc, { version: dxfVersion }), dxfVersion } : {}),
    notices: summarizeDwgExportSimplifications(doc),
  };
}
