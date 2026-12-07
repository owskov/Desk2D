export { exportDocumentToSvg, type SvgExportOptions } from './svgExporter';
export { exportDocumentToPdf } from './pdfExporter';
export { serializeProject, deserializeProject } from './projectIO';
export { importPdfToCadDocument, parsePdfPagesForUnderlay } from './pdfImporter';
export {
  exportMultiLayoutPdf,
  exportMultiDocumentPdf,
  exportTiledPdf,
  computeTiledPdfGrid,
  resolveCtbStyle,
  resolveStbStyle,
  summarizePdfExportSimplifications,
  type PdfExportOptions,
  type TiledPdfOptions,
  type TiledPdfGrid,
} from './multiPagePdf';
export { createZipArchive, createETransmitPackage, createETransmitPackageWithListing, crc32, type ETransmitOptions } from './zipPackager';
export {
  serializeTemplate,
  deserializeTemplate,
  serializeTemplateDwt,
  buildTemplateDocument,
  instantiateTemplateDocument,
  readDwgVersionMagic,
  DESK2D_TEMPLATE_EXTENSION,
} from './templateIO';
export { importSvgToCadDocument, type SvgImportOptions, type SvgImportResult } from './svgImporter';
export {
  calibrateEntitiesBy2Points,
  simplifyImportedMicroSegments,
  vectorizeRasterMaskToDocument,
  rgbaToBinaryMask,
  decodeRasterDataUrlToRgbaSync,
  traceImageUnderlayEntity,
  serializeProjectCanonical,
  filterCompareResult,
  compareResultToCsv,
  resolvePlotColorSafe,
  type CompareFilterKind,
  type ImageTraceOptions,
} from './v4Export';
export {
  buildFeedbackZipBundle,
  dataUrlToPngBytes,
  type FeedbackBundleExtraFile,
  type BuildFeedbackBundleOptions,
  type BuiltFeedbackBundle,
} from './feedbackBundle';
export {
  parseAsciiPoints,
  importAsciiPointsToDocument,
  type AsciiPointImportMode,
  type AsciiPointFormat,
  type ParsedAsciiPoint,
  type AsciiPointsParseOptions,
  type AsciiPointsParseResult,
  type AsciiPointsImportOptions,
} from './asciiPoints';
export {
  parseAutoCadPlotStyleFile,
  serializeCtbFile,
  serializeStbFile,
  type ParsedPlotStyleFile,
} from './plotStyleIO';
export {
  readZipArchiveEntries,
  parseXlsxWorkbook,
  parseDelimitedTable,
  applyDataLinkToDocument,
  type ParsedDataLinkResult,
} from './dataLinkOps';
export {
  createSheetSetProject,
  addDocumentToSheetSet,
  refreshSheetSetDocument,
  attachOpenDrawing,
  openDrawingMatch,
  isOpenDrawingDetached,
  isSheetSetModified,
  autoNumberSheetSet,
  reorderSheetSetEntry,
  removeSheetSetEntry,
  generateSheetSetTocTable,
  publishSheetSetToPdf,
  serializeSheetSet,
  parseSheetSet,
  type SheetSetEntry,
  type SheetSetProject,
} from './sheetSetOps';
export {
  sanitizeDrawingBaseName,
  deduplicateBatchFileNames,
  serializeDrawingForFormat,
  buildSaveAllArtifacts,
  buildSaveAllZip,
  buildBatchPdfExport,
  buildBatchFormatZip,
  cloneDocumentForDuplicateTab,
  supportsSaveToDirectoryPicker,
  writeArtifactsToDirectory,
  type SaveAsFormat,
  type BatchExportFormat,
  type BatchTabSource,
  type SerializedDrawingFile,
  type SaveAllArtifact,
  type BatchPdfConfig,
  type BatchExportResult,
  type BrowserDirectoryHandle,
} from './batchFileOps';
