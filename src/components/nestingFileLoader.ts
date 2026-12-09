import type { CadDocument, CadUnit } from '@core/index';
import { decodeDxfBytes, parseDxfWithStats, unsupportedDxfUnitsReason } from '@dxf/index';
import { parseDwg } from '@dwg/index';
import {
  deserializeProject,
  deserializeTemplate,
  importAiToCadDocument,
  importPdfToCadDocument,
  importSvgToCadDocument,
} from '@export/index';

export const NESTING_FILE_ACCEPT = '.dxf,.dwg,.svg,.f2d,.dwt,.pdf,.ai';
export const NESTING_SUPPORTED_EXT_LABEL = '.DXF · .DWG · .SVG · .F2D · .DWT · .PDF · .AI';

const SUPPORTED_EXT_RE = /\.(dxf|dwg|svg|f2d|dwt|pdf|ai)$/i;

export function isSupportedNestingFileName(fileName: string): boolean {
  return SUPPORTED_EXT_RE.test(fileName.trim());
}

function looksLikeBinaryDwg(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 6 &&
    bytes[0] === 0x41 &&
    bytes[1] === 0x43 &&
    bytes[2] === 0x31 &&
    bytes[3] === 0x30 &&
    bytes[4] >= 0x30 &&
    bytes[4] <= 0x39 &&
    bytes[5] >= 0x30 &&
    bytes[5] <= 0x39
  );
}

/**
 * Detect whether an ASCII DXF explicitly declares linear units by inspecting the parsed DXF
 * header group pairs (immune to `ENDSEC` inside 999 comments or unusual formatting).
 */
export function dxfDeclaresExplicitUnits(dxfText: string): boolean {
  try {
    return parseDxfWithStats(dxfText, 'probe.dxf').hasExplicitUnits;
  } catch {
    return false;
  }
}

export type ParsedNestFileResult =
  | {
      ok: true;
      fileName: string;
      doc: CadDocument;
      originalUnits: CadUnit;
      unitAssumed?: boolean;
      warnings: string[];
    }
  | {
      ok: false;
      fileName: string;
      error: string;
    };

/**
 * Parse a single external CAD file (`.dxf`, `.dwg`, `.svg`, `.f2d`, `.dwt`, `.pdf`) into a
 * self-contained `CadDocument` for 2D Nesting Studio without mutating the active Desk2D drawing tabs.
 */
export async function parseExternalCadFileForNesting(
  file: File,
  targetUnits: CadUnit,
  { keepUnsupportedUnitDeclaration = false } = {},
): Promise<ParsedNestFileResult> {
  const fileName = file.name || 'part.dxf';
  const lower = fileName.toLowerCase();

  if (!isSupportedNestingFileName(lower)) {
    return {
      ok: false,
      fileName,
      error: `Unsupported file format. Supported: ${NESTING_SUPPORTED_EXT_LABEL}.`,
    };
  }

  try {
    const warnings: string[] = [];

    if (lower.endsWith('.svg')) {
      const svgText = await file.text();
      const res = importSvgToCadDocument(svgText, fileName.replace(/\.svg$/i, ''), { targetUnits });
      if (res.warnings.length > 0) warnings.push(...res.warnings);
      return { ok: true, fileName, doc: res.doc, originalUnits: res.doc.settings.units, warnings };
    }

    if (lower.endsWith('.pdf')) {
      const buf = await file.arrayBuffer();
      const res = await importPdfToCadDocument(buf, fileName);
      return { ok: true, fileName, doc: res.doc, originalUnits: res.doc.settings.units, warnings };
    }

    if (lower.endsWith('.ai')) {
      const buf = await file.arrayBuffer();
      const res = await importAiToCadDocument(buf, fileName);
      if (res.warnings.length > 0) warnings.push(...res.warnings);
      return { ok: true, fileName, doc: res.doc, originalUnits: res.doc.settings.units, warnings };
    }

    if (lower.endsWith('.dwg')) {
      const buf = await file.arrayBuffer();
      const res = await parseDwg(buf, fileName);
      // Declared units Desk2D cannot represent are refused, never silently relabelled.
      if (res.doc.settings.unsupportedSourceUnits && !keepUnsupportedUnitDeclaration) return { ok: false, fileName, error: res.doc.settings.unsupportedSourceUnits };
      if (res.recoveredWithError) {
        warnings.push(`DWG recovered with warning/error ${res.recoveredWithError}`);
      }
      // Objects the DWG reader could not convert (ACIS regions/solids, proxies…) — a part may be incomplete.
      if (res.unknownEntityCount > 0) warnings.push(`${res.unknownEntityCount} DWG object(s) could not be read (e.g. ACIS regions/solids, proxy objects) — check that no contour is missing`);
      if (res.doc.settings.importUnitsNote && !res.doc.settings.unsupportedSourceUnits) warnings.push(res.doc.settings.importUnitsNote);
      return { ok: true, fileName, doc: res.doc, originalUnits: res.doc.settings.units, warnings };
    }

    if (lower.endsWith('.dxf')) {
      const buf = await file.arrayBuffer();
      const bytes = new Uint8Array(buf);
      if (looksLikeBinaryDwg(bytes)) {
        const res = await parseDwg(buf, fileName);
        // Declared units Desk2D cannot represent are refused, never silently relabelled.
        if (res.doc.settings.unsupportedSourceUnits && !keepUnsupportedUnitDeclaration) return { ok: false, fileName, error: res.doc.settings.unsupportedSourceUnits };
        if (res.recoveredWithError) {
          warnings.push(`Binary DWG inside .dxf recovered with error ${res.recoveredWithError}`);
        }
        // Objects the DWG reader could not convert (ACIS regions/solids, proxies…) — a part may be incomplete.
        if (res.unknownEntityCount > 0) warnings.push(`${res.unknownEntityCount} DWG object(s) could not be read (e.g. ACIS regions/solids, proxy objects) — check that no contour is missing`);
        if (res.doc.settings.importUnitsNote && !res.doc.settings.unsupportedSourceUnits) warnings.push(res.doc.settings.importUnitsNote);
        return { ok: true, fileName, doc: res.doc, originalUnits: res.doc.settings.units, warnings };
      }
      const text = decodeDxfBytes(bytes);
      // Declared units Desk2D cannot represent are refused, never silently relabelled.
      const badUnits = unsupportedDxfUnitsReason(text);
      if (badUnits && !keepUnsupportedUnitDeclaration) return { ok: false, fileName, error: badUnits };
      const res = parseDxfWithStats(text, fileName);
      if (res.doc.settings.unsupportedSourceUnits && !keepUnsupportedUnitDeclaration) return { ok: false, fileName, error: res.doc.settings.unsupportedSourceUnits };
      if (res.unitsInferred && !res.doc.settings.unsupportedSourceUnits) warnings.push(`units not declared by $INSUNITS — read as ${res.doc.settings.units} from $MEASUREMENT/$LUNITS; check the size before cutting`);
      if (res.skippedCount > 0) {
        warnings.push(`${res.skippedCount} unsupported DXF entity(s) skipped`);
      }
      const explicitUnits = res.hasExplicitUnits;
      const originalUnits: CadUnit = explicitUnits ? res.doc.settings.units : targetUnits;
      const outDoc: CadDocument =
        explicitUnits || res.doc.settings.unsupportedSourceUnits || res.doc.settings.units === targetUnits
          ? res.doc
          : { ...res.doc, settings: { ...res.doc.settings, units: targetUnits, importUnitsNote: `The DXF does not declare units — read as ${targetUnits}; check the size before cutting.` } };
      return {
        ok: true,
        fileName,
        doc: outDoc,
        originalUnits,
        unitAssumed: !explicitUnits && !res.doc.settings.unsupportedSourceUnits,
        warnings,
      };
    }

    if (lower.endsWith('.dwt')) {
      const buf = await file.arrayBuffer();
      const bytes = new Uint8Array(buf);
      if (looksLikeBinaryDwg(bytes)) {
        const res = await parseDwg(buf, fileName);
        // Declared units Desk2D cannot represent are refused, never silently relabelled.
        if (res.doc.settings.unsupportedSourceUnits) return { ok: false, fileName, error: res.doc.settings.unsupportedSourceUnits };
        return { ok: true, fileName, doc: res.doc, originalUnits: res.doc.settings.units, warnings };
      }
      const text = new TextDecoder().decode(bytes);
      const doc = deserializeTemplate(text, fileName.replace(/\.dwt$/i, ''));
      return { ok: true, fileName, doc, originalUnits: doc.settings.units, warnings };
    }

    // .f2d
    const text = await file.text();
    const doc = deserializeProject(text, fileName.replace(/\.f2d$/i, ''));
    return { ok: true, fileName, doc, originalUnits: doc.settings.units, warnings };
  } catch (err) {
    return {
      ok: false,
      fileName,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
