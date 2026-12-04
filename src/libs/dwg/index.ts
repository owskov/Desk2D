export { parseDwg, evaluateDwgReadStatus, convertDwgToDxf, convertLibreDwgPtrToCadDocument, dwgDatabaseToCadDocument, detectDwgVersion, getLibreDwg } from './reader';
export { writeDwg, summarizeDwgExportSimplifications } from './writer';
export { exportDocumentToDwgModern, type DwgExportVersion, type ModernDwgExportOptions, type ModernDwgExportResult } from './v4Writer';
