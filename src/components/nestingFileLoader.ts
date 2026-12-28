import type { AppLanguage } from '@core/i18n';
import { drawingFailure, failureReason, unreadableDwg } from './DrawingOpenNotice';
import { cutOutlines, type FillMode } from '@export/cutOutlines';
import type { CadDocument, CadUnit } from '@core/index';
import { decodeDxfBytes, parseDxfWithStats, unsupportedDxfUnitsReason } from '@dxf/index';
import { parseDwg } from '@dwg/index';
import { historyLine, historyLineCount, historyPart, type HistoryValue } from '@core/historyMessage';
import { openReplacementsWarning, type OpenReplacements } from '@core/openReplacements';
import {
  deserializeProject,
  deserializeTemplate,
  importAiToCadDocument,
  importPdfToCadDocument,
  importSvgToCadDocument,
} from '@export/index';

// oversaet-rest-kommandoer-01 (UT final check): the read warnings stay English for reports and tests; the studios
// show them in the UI language through the history-line registry (writtenHistoryLine).
const DXF_UNITS_REASON =
  /^The (DXF|DWG) declares its units as (.+) \(\$INSUNITS (-?\d+)\), which Desk2D cannot convert — re-export it in mm, cm, m, inch or feet\. Nothing was changed\.$/;

/** The unsupported-units reason of the DXF/DWG readers as translatable text (the unit name is a part). */
export function declaredUnitsReasonText(reason: string): HistoryValue {
  const m = DXF_UNITS_REASON.exec(reason);
  if (!m) return reason;
  const unit = /^code -?\d+$/.test(m[2]) ? historyPart('code {code}', { code: m[3] }) : historyPart(m[2]);
  return historyPart('The {format} declares its units as {unit} ($INSUNITS {code}), which Desk2D cannot convert — re-export it in mm, cm, m, inch or feet. Nothing was changed.',
    { format: m[1], unit, code: m[3] });
}

/** The reader's units note (no or inferred units) as a line the studios can show in the UI language. */
export function importUnitsNoteLine(note: string): string {
  const inferred = /^Units not declared by \$INSUNITS — read as (\w+) from \$MEASUREMENT\/\$LUNITS; check the size before cutting\.$/.exec(note);
  if (inferred) return historyLine('Units not declared by $INSUNITS — read as {units} from $MEASUREMENT/$LUNITS; check the size before cutting.', { units: inferred[1] });
  const undeclared = /^The DXF does not declare units — read as (\w+); check the size before cutting\.$/.exec(note);
  if (undeclared) return historyLine('The DXF does not declare units — read as {units}; check the size before cutting.', { units: undeclared[1] });
  if (note === 'Units not declared by INSUNITS — read as inches from LUNITS; check the size before cutting.') {
    return historyLine('Units not declared by INSUNITS — read as inches from LUNITS; check the size before cutting.');
  }
  if (note === 'The DWG does not declare units — read as millimetres; check the size before cutting.') {
    return historyLine('The DWG does not declare units — read as millimetres; check the size before cutting.');
  }
  return note;
}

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
      unreadableDwg?: boolean;
    };

/**
 * Parse a single external CAD file (`.dxf`, `.dwg`, `.svg`, `.f2d`, `.dwt`, `.pdf`) into a
 * self-contained `CadDocument` for 2D Nesting Studio without mutating the active Desk2D drawing tabs.
 */
/** What reading replaced, as the same warning as on opening (dxf-besked-erstattet-01). */
function pushReplaced(warnings: string[], replaced: OpenReplacements | undefined): void {
  const line = openReplacementsWarning(replaced);
  if (line) warnings.push(line);
}

const unreadDwgObjects = (n: number) => historyLineCount(n,
  '1 DWG object could not be read (e.g. ACIS regions/solids, proxy objects) — check that no contour is missing',
  '{count} DWG objects could not be read (e.g. ACIS regions/solids, proxy objects) — check that no contour is missing');

export async function parseExternalCadFileForNesting(
  file: File,
  targetUnits: CadUnit,
  { keepUnsupportedUnitDeclaration = false, lang = 'en', askFill }: {
    keepUnsupportedUnitDeclaration?: boolean;
    lang?: AppLanguage;
    askFill?: (doc: CadDocument, name: string) => Promise<FillMode | null>;
  } = {},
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

    if (lower.endsWith('.svg') || lower.endsWith('.pdf')) {
      const res = lower.endsWith('.svg')
        ? importSvgToCadDocument(await file.text(), fileName.replace(/\.svg$/i, ''), { targetUnits })
        : await importPdfToCadDocument(await file.arrayBuffer(), fileName);
      if ('warnings' in res) warnings.push(...res.warnings);
      const mode = askFill ? await askFill(res.doc, fileName) : 'outlines';
      if (!mode) return { ok: false, fileName, error: 'Import cancelled.' };
      const doc = cutOutlines(res.doc, mode);
      return { ok: true, fileName, doc, originalUnits: doc.settings.units, warnings };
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
        warnings.push(historyLine('DWG recovered with warning/error {code}', { code: res.recoveredWithError }));
      }
      // Objects the DWG reader could not convert (ACIS regions/solids, proxies…) — a part may be incomplete.
      if (res.unknownEntityCount > 0) warnings.push(unreadDwgObjects(res.unknownEntityCount));
      pushReplaced(warnings, res.replaced);
      if (res.doc.settings.importUnitsNote && !res.doc.settings.unsupportedSourceUnits) warnings.push(importUnitsNoteLine(res.doc.settings.importUnitsNote));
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
          warnings.push(historyLine('Binary DWG inside .dxf recovered with error {code}', { code: res.recoveredWithError }));
        }
        // Objects the DWG reader could not convert (ACIS regions/solids, proxies…) — a part may be incomplete.
        if (res.unknownEntityCount > 0) warnings.push(unreadDwgObjects(res.unknownEntityCount));
        pushReplaced(warnings, res.replaced);
        if (res.doc.settings.importUnitsNote && !res.doc.settings.unsupportedSourceUnits) warnings.push(importUnitsNoteLine(res.doc.settings.importUnitsNote));
        return { ok: true, fileName, doc: res.doc, originalUnits: res.doc.settings.units, warnings };
      }
      const text = decodeDxfBytes(bytes);
      // Declared units Desk2D cannot represent are refused, never silently relabelled.
      const badUnits = unsupportedDxfUnitsReason(text);
      if (badUnits && !keepUnsupportedUnitDeclaration) return { ok: false, fileName, error: badUnits };
      const res = parseDxfWithStats(text, fileName);
      if (res.doc.settings.unsupportedSourceUnits && !keepUnsupportedUnitDeclaration) return { ok: false, fileName, error: res.doc.settings.unsupportedSourceUnits };
      if (res.unitsInferred && !res.doc.settings.unsupportedSourceUnits) {
        warnings.push(historyLine('units not declared by $INSUNITS — read as {units} from $MEASUREMENT/$LUNITS; check the size before cutting', { units: res.doc.settings.units }));
      }
      if (res.skippedCount > 0) {
        warnings.push(historyLineCount(res.skippedCount, '1 unsupported DXF entity skipped', '{count} unsupported DXF entities skipped'));
      }
      pushReplaced(warnings, res.replaced);
      const explicitUnits = res.hasExplicitUnits;
      const originalUnits: CadUnit = explicitUnits ? res.doc.settings.units : targetUnits;
      const outDoc: CadDocument =
        explicitUnits || res.doc.settings.unsupportedSourceUnits || res.doc.settings.units === targetUnits
          ? res.doc
          : { ...res.doc, settings: { ...res.doc.settings, units: targetUnits, importUnitsNote: historyLine('The DXF does not declare units — read as {units}; check the size before cutting.', { units: targetUnits }) } };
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
    const failure = drawingFailure(fileName, err, file.size);
    if (unreadableDwg(failure)) return { ok: false, fileName, error: failureReason(failure, lang), unreadableDwg: true };
    return {
      ok: false,
      fileName,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
