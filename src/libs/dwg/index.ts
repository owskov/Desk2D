export { parseDwg, evaluateDwgReadStatus, convertDwgToDxf, detectDwgVersion } from './reader';
export { writeDwg, summarizeDwgExportSimplifications } from './writer';
export { exportDocumentToDwgModern, type DwgExportVersion, type ModernDwgExportOptions, type ModernDwgExportResult } from './v4Writer';
export { writeDwgR2000, DESK2D_DWG_APPID, type WriteDwgR2000Options } from './r2000Writer';
