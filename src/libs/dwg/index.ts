export { parseDwg, evaluateDwgReadStatus, convertDwgToDxf, detectDwgVersion, dwgRawElevation, type DwgSourceLosses } from './reader';
export { writeDwg, summarizeDwgExportSimplifications } from './writer';
export { exportDocumentToDwgModern, type DwgExportVersion, type ModernDwgExportOptions, type ModernDwgExportResult } from './v4Writer';
export { writeDwgR2000, writeDwgR2000WithReport, describeLayoutViewportReport, describeBlockMetaDropped, DESK2D_DWG_APPID, type WriteDwgR2000Options, type DwgR2000WriteReport } from './r2000Writer';
