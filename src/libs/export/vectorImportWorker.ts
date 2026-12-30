import { dispatchWorkerOrFallback } from '@core/workerPool';
import { type PdfImportOptions, importPdfToCadDocument, type PdfImportResult } from './pdfImporter';
import { importSvgToCadDocument, svgLanguageMatches, type SvgImportOptions, type SvgImportResult } from './svgImporter';

// Keep small imports immediate. Even a small compressed PDF can expand to a
// full drawing, so use the worker for compressed content too.
export async function readVectorPdf(data: ArrayBuffer, name: string, options?: PdfImportOptions): Promise<PdfImportResult> {
  const read = () => importPdfToCadDocument(data, name, options);
  if (data.byteLength < 64_000 && !new TextDecoder().decode(data).includes('FlateDecode')) return read();
  return (await dispatchWorkerOrFallback<PdfImportResult>({ kind: 'pdfImport', data, name, options }, read, 120_000)).result;
}

export async function readVectorSvg(text: string, name: string, options: SvgImportOptions): Promise<SvgImportResult> {
  const read = () => importSvgToCadDocument(text, name, options);
  if (text.length < 64_000 && !text.includes('<use')) return read();
  const languageMatches = options.languageMatches ?? svgLanguageMatches(text);
  if (languageMatches) options = { ...options, languageMatches };
  return (await dispatchWorkerOrFallback<SvgImportResult>({ kind: 'svgImport', text, name, options }, read, 120_000)).result;
}
