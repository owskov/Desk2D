import {
  CadDocument,
  CadEntity,
  createId,
  makeBaseProps,
  PointEntity,
  PolylineEntity,
  TextEntity,
} from '@core/index';

export type AsciiPointImportMode = 'points' | 'polyline' | 'closed-polyline' | 'points-and-labels';
export type AsciiPointFormat = 'auto' | 'xy' | 'xyz' | 'id-xy' | 'id-xyz' | 'id-xy-label' | 'pnezd' | 'penzd';
export const MAX_ASCII_POINTS = 1_000_000;
// Each labelled point creates both a POINT and a TEXT entity.
export const MAX_LABELLED_POINTS = 750_000;
export const MAX_ASCII_INPUT_CHARS = 20 * 1024 * 1024;

export interface ParsedAsciiPoint {
  index: number;
  id?: string;
  x: number;
  y: number;
  z?: number;
  label?: string;
}

export interface AsciiPointsParseOptions {
  /** 'auto', 'whitespace' or one character such as ',', ';', '\t', '|' or '/'. */
  delimiter?: 'auto' | ',' | ';' | '\t' | '|' | 'whitespace' | (string & {});
  format?: AsciiPointFormat;
  /** Multiply parsed X/Y coordinates by this scale factor (default 1). */
  scale?: number;
  /** Skip the first non-empty non-comment row as a header even if numeric (default 'auto'). */
  skipHeader?: boolean | 'auto';
}

export interface AsciiPointsParseResult {
  points: ParsedAsciiPoint[];
  skippedLines: number;
  detectedDelimiter: string;
  detectedFormat: Exclude<AsciiPointFormat, 'auto'>;
  warnings: string[];
  limit?: 'rows' | 'chars';
}

export interface AsciiPointsImportOptions extends AsciiPointsParseOptions {
  mode?: AsciiPointImportMode;
  layer?: string;
  labelHeight?: number;
  includeZInLabel?: boolean;
}

function parseNum(raw: string | undefined): number | null {
  if (!raw) return null;
  const cleaned = raw.trim().replace(/^["']|["']$/g, '');
  if (!cleaned) return null;
  // Support European decimal comma only when delimiter is NOT comma (handled by caller)
  if (!/^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/.test(cleaned)) return null;
  const v = Number(cleaned);
  return Number.isFinite(v) ? v : null;
}

function countUnquotedDelimiter(line: string, delim: string): number {
  let count = 0;
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') i++;
      else inQuotes = !inQuotes;
    } else if (!inQuotes && ch === delim) {
      count++;
    }
  }
  return count;
}

function looksLikeWhitespaceDecimalComma(sample: string[]): boolean {
  let sawSpaceDecComma = false;
  for (const line of sample) {
    if (!line.includes(',')) continue;
    const byComma = splitRow(line, ',');
    const commaBroken =
      byComma.some((tok) => /^[+-]?\d+\s+[+-]?\d+/.test(tok)) ||
      byComma.filter((tok) => parseNum(tok) !== null).length < 2;
    if (commaBroken) {
      const byWs = splitRow(line, 'whitespace').map((tok) => normalizeToken(tok, true));
      if (byWs.filter((tok) => parseNum(tok) !== null).length >= 2) {
        sawSpaceDecComma = true;
      }
    }
  }
  return sawSpaceDecComma;
}

/** A typed delimiter must not be part of a number or a quote (billede-placering-01). */
export function isUsableAsciiDelimiter(d: string): boolean {
  return d === 'whitespace' || (d.length === 1 && !/[0-9.+\-eE"'\r\n]/.test(d));
}

function detectDelimiter(sampleLines: string[]): string {
  const sample = sampleLines.slice(0, 12);
  const candidates = ['\t', ';', '|', ','];
  let bestDelim: string | null = null;
  let bestScore = -1;
  const skipCommaForWsDecimal =
    !sample.some((l) => /[;\t|]/.test(l)) && looksLikeWhitespaceDecimalComma(sample);

  for (const delim of candidates) {
    if (delim === ',' && skipCommaForWsDecimal) continue;
    const counts = sample.map((l) => countUnquotedDelimiter(l, delim)).filter((c) => c > 0);
    if (counts.length === 0) continue;
    // Check consistency: if semicolon or tab splits every row consistently, prefer it over decimal commas
    const modeCount = counts[0];
    const consistentRows = counts.filter((c) => c === modeCount).length;
    // Penalize comma if tokens look like European decimals separated by semicolons/tabs
    const decCommaPenalty =
      delim === ',' && sample.some((l) => /[;\t|]/.test(l) && /\d,\d/.test(l)) ? 0.1 : 1;
    const score = (consistentRows * 10 + counts.reduce((a, b) => a + b, 0)) * decCommaPenalty;
    if (score > bestScore) {
      bestScore = score;
      bestDelim = delim;
    }
  }
  return bestDelim ?? 'whitespace';
}

function splitRow(line: string, delim: string): string[] {
  if (delim === 'whitespace') {
    return line.trim().split(/\s+/).filter(Boolean);
  }
  const cols: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (!inQuotes && ch === delim) {
      cols.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  cols.push(cur.trim());
  return cols;
}

function normalizeToken(raw: string, allowDecimalComma: boolean): string {
  const s = raw.trim().replace(/^["']|["']$/g, '');
  if (allowDecimalComma && /^[+-]?\d+,\d+(?:[eE][+-]?\d+)?$/.test(s)) return s.replace(',', '.');
  return s;
}

// Iterate over significant rows without retaining every line and every field.
// Physical line numbers include comments and empty lines for diagnostics.
function* coordinateRows(text: string) {
  const end = /\r\n?|\n/g;
  let start = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  let lineNumber = 0;
  while (start < text.length) {
    const next = end.exec(text);
    const raw = text.slice(start, next?.index);
    const trimmed = raw.trim();
    lineNumber++;
    if (trimmed && !trimmed.startsWith('#') && !trimmed.startsWith('//')) yield { raw, lineNumber };
    if (!next) break;
    start = end.lastIndex;
  }
}

function pointFileLimit(limit: 'rows' | 'chars'): AsciiPointsParseResult {
  const reason = limit === 'rows'
    ? `The file exceeds ${MAX_ASCII_POINTS} data rows.`
    : `The file exceeds ${MAX_ASCII_INPUT_CHARS} characters.`;
  return {
    points: [], skippedLines: 0, detectedDelimiter: ',', detectedFormat: 'xy', limit,
    warnings: [`${reason} Split it into smaller files and try again.`],
  };
}

/**
 * GAP-04: Parse ASCII / CSV survey & coordinate files (`X,Y`, `X,Y,Z`, `ID,X,Y`, `ID,X,Y,Z,Label`).
 * Zero dependencies, supports comma/semicolon/tab/whitespace delimiters, comments (`#`, `//`), and headers.
 */
export function parseAsciiPoints(
  text: string,
  options: AsciiPointsParseOptions = {},
): AsciiPointsParseResult {
  const warnings: string[] = [];
  if (text.length > MAX_ASCII_INPUT_CHARS) return pointFileLimit('chars');
  const sample: string[] = [];
  let rowCount = 0;
  let firstNonIndented: string | undefined;
  for (const { raw } of coordinateRows(text)) {
    // At most one extra row can be a header. Verify it below before collecting points.
    if (++rowCount > MAX_ASCII_POINTS + 1) return pointFileLimit('rows');
    if (sample.length < 12) sample.push(raw);
    if (firstNonIndented === undefined && /^\S/.test(raw)) firstNonIndented = raw;
  }
  if (!rowCount) {
    return { points: [], skippedLines: 0, detectedDelimiter: ',', detectedFormat: 'xy', warnings: ['Input contains no coordinate rows.'] };
  }

  const chosen = options.delimiter && options.delimiter !== 'auto' ? options.delimiter : null;
  if (chosen && !isUsableAsciiDelimiter(chosen)) {
    warnings.push(`"${chosen}" cannot be used as a delimiter because it is part of a number; the delimiter was found automatically.`);
  }
  const delim = chosen && isUsableAsciiDelimiter(chosen) ? chosen : detectDelimiter(sample);
  const allowDecComma = delim !== ',';
  const scale = options.scale && Number.isFinite(options.scale) && options.scale > 0 ? options.scale : 1;

  const expectedCols = delim === 'whitespace' && firstNonIndented ? splitRow(firstNonIndented, delim).length : 0;
  const tokenize = (raw: string) => {
    const cols = splitRow(raw, delim).map((tok) => normalizeToken(tok, allowDecComma));
    // Preserve a missing first coordinate in indented, space-delimited rows.
    if (cols.length < expectedCols && raw.startsWith(' ')) cols.unshift('');
    return cols;
  };

  // Detect header row automatically only when first row has non-empty text labels and zero numeric tokens
  // (so a data row with one missing coordinate like ",20" or "\t20" is never silently swallowed as a header).
  let startIdx = 0;
  let headerHint: Exclude<AsciiPointFormat, 'auto'> | null = null;
  let headerColMap: { x: number; y: number; z?: number; id?: number; label?: number; headerLen: number } | null = null;
  if (options.skipHeader !== false) {
    const first = tokenize(sample[0]);
    const numsInFirst = first.filter((c) => parseNum(c) !== null).length;
    const looksLikeHeader = numsInFirst === 0 && first.some((c) => c.length > 0);
    if (options.skipHeader === true || looksLikeHeader) {
      startIdx = 1;
      const cleaned = first.map((c) => c.toLowerCase().trim().replace(/[^a-z0-9_]+/g, ''));
      const isIdCol = (s: string) =>
        s === 'p' || s === 'id' || s === 'pt' || s === 'ptid' || s === 'point' || s === 'pointid' ||
        s === 'pointno' || s === 'pointnum' || s === 'pointnumber' || s === 'ptno' || s === 'ptnum' ||
        s === 'name' || s === 'nr' || s === 'no' || s === 'num' || s === 'number' || s === 'station';
      const isNorthCol = (s: string) =>
        s === 'y' || s === 'n' || s === 'north' || s === 'northing' || s === 'northings' ||
        s === 'lat' || s === 'latitude' || s === 'coordy' || s === 'ycoord';
      const isEastCol = (s: string) =>
        s === 'x' || s === 'e' || s === 'east' || s === 'easting' || s === 'eastings' ||
        s === 'lon' || s === 'longitude' || s === 'coordx' || s === 'xcoord';
      const isZCol = (s: string) =>
        s === 'z' || s === 'el' || s === 'elev' || s === 'elevation' || s === 'height' ||
        s === 'alt' || s === 'altitude' || s === 'level' || s === 'coordz' || s === 'zcoord';
      const isLabelCol = (s: string) =>
        s === 'd' || s === 'desc' || s === 'description' || s === 'label' || s === 'code' ||
        s === 'note' || s === 'notes' || s === 'remark' || s === 'remarks' || s === 'comment' || s === 'tag';

      let xIdx = -1;
      let yIdx = -1;
      let zIdx = -1;
      let idIdx = -1;
      let labelIdx = -1;
      for (let c = 0; c < cleaned.length; c++) {
        const tok = cleaned[c];
        if (xIdx < 0 && isEastCol(tok)) xIdx = c;
        else if (yIdx < 0 && isNorthCol(tok)) yIdx = c;
        else if (zIdx < 0 && isZCol(tok)) zIdx = c;
        else if (idIdx < 0 && isIdCol(tok)) idIdx = c;
        else if (labelIdx < 0 && isLabelCol(tok)) labelIdx = c;
      }

      if (labelIdx < 0 && xIdx >= 0 && yIdx >= 0) {
        for (let c = 0; c < cleaned.length; c++) {
          if (c !== xIdx && c !== yIdx && c !== zIdx && c !== idIdx) {
            labelIdx = c;
            break;
          }
        }
      }

      if (xIdx >= 0 && yIdx >= 0 && xIdx !== yIdx) {
        headerColMap = {
          x: xIdx,
          y: yIdx,
          ...(zIdx >= 0 ? { z: zIdx } : {}),
          ...(idIdx >= 0 ? { id: idIdx } : {}),
          ...(labelIdx >= 0 ? { label: labelIdx } : {}),
          headerLen: cleaned.length,
        };
        if (idIdx === 0 && yIdx === 1 && xIdx === 2) {
          headerHint = 'pnezd';
        } else if (idIdx === 0 && xIdx === 1 && yIdx === 2) {
          if (cleaned[xIdx].startsWith('east') || cleaned[xIdx] === 'e') headerHint = 'penzd';
          else if (zIdx >= 0) headerHint = 'id-xyz';
          else if (labelIdx >= 0) headerHint = 'id-xy-label';
          else headerHint = 'id-xy';
        } else if (zIdx >= 0) {
          headerHint = 'xyz';
        } else {
          headerHint = 'xy';
        }
      }
    }
  }

  // Determine format from option, header hint, or first data row
  const explicitFormat = options.format && options.format !== 'auto' ? options.format : null;
  let detectedFormat: Exclude<AsciiPointFormat, 'auto'> = explicitFormat ?? headerHint ?? 'xy';
  const activeHeaderMap = explicitFormat ? null : headerColMap;
  if (rowCount - startIdx > MAX_ASCII_POINTS) return pointFileLimit('rows');
  if (!explicitFormat && !headerHint && startIdx < rowCount) {
    // Check the entire file for ambiguous survey columns before placing any points.
    let sampleRow: string[] | undefined;
    let index = 0;
    for (const { raw, lineNumber } of coordinateRows(text)) {
      if (index++ < startIdx) continue;
      const row = tokenize(raw);
      if (sampleRow && row.length < 4) continue;
      const n0 = parseNum(row[0]);
      const n1 = parseNum(row[1]);
      const n2 = parseNum(row[2]);
      if (row.length >= 4 && n1 !== null && n2 !== null) {
        warnings.push(
          `Ambiguous headerless 4+ column survey row on line ${lineNumber} (cannot distinguish PNEZD Northing/Easting from PENZD / ID,X,Y,Z without a header). Select an explicit format (PNEZD, PENZD, or ID,X,Y,Z).`,
        );
        return {
          points: [],
          skippedLines: rowCount,
          detectedDelimiter: delim,
          detectedFormat: 'pnezd',
          warnings,
        };
      }
      if (!sampleRow && n1 !== null && (n0 !== null || n2 !== null)) sampleRow = row;
    }
    sampleRow ??= tokenize(sample[startIdx]);
    const n0 = parseNum(sampleRow[0]);
    const n1 = parseNum(sampleRow[1]);
    const n2 = parseNum(sampleRow[2]);
    if (n0 === null && n1 !== null && n2 !== null) {
      detectedFormat = 'id-xy';
    } else if (n0 !== null && n1 !== null && n2 !== null && sampleRow.length >= 3) {
      detectedFormat = 'xyz';
    } else {
      detectedFormat = 'xy';
    }
  }

  const points: ParsedAsciiPoint[] = [];
  let skippedLines = startIdx;
  const MAX_LINE_WARNINGS = 20;
  let missingCoordWarnings = 0;
  let overflowWarnings = 0;

  let index = 0;
  for (const { raw, lineNumber } of coordinateRows(text)) {
    if (index++ < startIdx) continue;
    const cols = tokenize(raw);

    let id: string | undefined;
    let x: number | null = null;
    let y: number | null = null;
    let z: number | undefined;
    let label: string | undefined;

    if (activeHeaderMap) {
      if (activeHeaderMap.id !== undefined) id = cols[activeHeaderMap.id] || undefined;
      x = parseNum(cols[activeHeaderMap.x]);
      y = parseNum(cols[activeHeaderMap.y]);
      if (activeHeaderMap.z !== undefined) {
        const zn = parseNum(cols[activeHeaderMap.z]);
        if (zn !== null) z = zn;
      }
      if (activeHeaderMap.label !== undefined && cols[activeHeaderMap.label]) {
        const joined =
          activeHeaderMap.label === activeHeaderMap.headerLen - 1
            ? cols.slice(activeHeaderMap.label).join(' ').trim()
            : cols[activeHeaderMap.label].trim();
        if (joined) label = joined;
      }
    } else if (detectedFormat === 'pnezd') {
      // Survey PNEZD: Point#, Northing (Y), Easting (X), Elevation (Z), Description
      id = cols[0] || undefined;
      y = parseNum(cols[1]); // Northing -> CAD Y
      x = parseNum(cols[2]); // Easting  -> CAD X
      const zn = parseNum(cols[3]);
      if (zn !== null) z = zn;
      const joined = cols.slice(4).join(' ').trim();
      if (joined) label = joined;
    } else if (detectedFormat === 'penzd' || detectedFormat === 'id-xy' || detectedFormat === 'id-xyz' || detectedFormat === 'id-xy-label') {
      id = cols[0] || undefined;
      x = parseNum(cols[1]);
      y = parseNum(cols[2]);
      if (detectedFormat === 'id-xyz' || detectedFormat === 'penzd') {
        const zn = parseNum(cols[3]);
        if (zn !== null) z = zn;
        const joined = cols.slice(4).join(' ').trim();
        if (joined) label = joined;
      } else {
        const joined = cols.slice(3).join(' ').trim();
        if (joined) label = joined;
      }
    } else {
      x = parseNum(cols[0]);
      y = parseNum(cols[1]);
      if (cols.length >= 3) {
        const zn = parseNum(cols[2]);
        if (zn !== null && detectedFormat === 'xyz') {
          z = zn;
          const joined = cols.slice(3).join(' ').trim();
          if (joined) label = joined;
        } else {
          const joined = cols.slice(2).join(' ').trim();
          if (joined) label = joined;
        }
      }
    }

    if (x === null || y === null) {
      skippedLines++;
      const missing =
        x === null && y === null ? 'X and Y coordinates' : x === null ? 'X coordinate' : 'Y coordinate';
      if (missingCoordWarnings < MAX_LINE_WARNINGS) {
        warnings.push(`Line ${lineNumber}: missing or invalid ${missing} (skipped).`);
      }
      missingCoordWarnings++;
      continue;
    }

    const sx = x * scale;
    const sy = y * scale;
    if (!Number.isFinite(sx) || !Number.isFinite(sy)) {
      skippedLines++;
      if (overflowWarnings++ < MAX_LINE_WARNINGS) warnings.push(`Skipped non-finite scaled coordinate on line ${lineNumber}.`);
      continue;
    }

    points.push({
      index: points.length + 1,
      id,
      x: sx,
      y: sy,
      ...(z !== undefined ? { z } : {}),
      ...(label ? { label } : {}),
    });
  }

  if (missingCoordWarnings > MAX_LINE_WARNINGS) {
    warnings.push(
      `... and ${missingCoordWarnings - MAX_LINE_WARNINGS} more line(s) with missing or invalid X/Y coordinates.`,
    );
  }

  if (overflowWarnings > MAX_LINE_WARNINGS) {
    warnings.push(`... and ${overflowWarnings - MAX_LINE_WARNINGS} more line(s) with non-finite scaled coordinates.`);
  }
  if (points.length === 0) {
    warnings.push('No valid numeric X,Y coordinate rows were parsed.');
  }
  return {
    points,
    skippedLines,
    detectedDelimiter: delim,
    detectedFormat,
    warnings,
  };
}

/**
 * GAP-04: Import parsed ASCII/CSV points into a `CadDocument` as `POINT`, connected `PLINE`,
 * or `POINT` + `TEXT` labels (preserving Z as an annotation note while keeping pure 2D Z=0 geometry!).
 */
export function importAsciiPointsToDocument(
  doc: CadDocument,
  textOrPoints: string | readonly ParsedAsciiPoint[],
  options: AsciiPointsImportOptions = {},
): {
  doc: CadDocument;
  createdIds: string[];
  pointCount: number;
  warnings: string[];
} {
  const parsed =
    typeof textOrPoints === 'string'
      ? parseAsciiPoints(textOrPoints, options)
      : { points: textOrPoints, warnings: [] as string[] };

  if (parsed.points.length === 0) {
    return { doc, createdIds: [], pointCount: 0, warnings: parsed.warnings };
  }

  const mode: AsciiPointImportMode = options.mode ?? 'points';
  if (parsed.points.length > MAX_ASCII_POINTS) {
    return { doc, createdIds: [], pointCount: 0, warnings: pointFileLimit('rows').warnings };
  }
  if (mode === 'points-and-labels' && parsed.points.length > MAX_LABELLED_POINTS) {
    return {
      doc, createdIds: [], pointCount: 0,
      warnings: [`More than ${MAX_LABELLED_POINTS} points with labels. Choose points without labels or split the file.`],
    };
  }
  const targetLayer = options.layer?.trim() || 'SURVEY_POINTS';
  const existingLayer = doc.layers.find((l) => l.name.toLowerCase() === targetLayer.toLowerCase());
  const layerName = existingLayer ? existingLayer.name : targetLayer;
  const nextLayers = existingLayer
    ? doc.layers
    : [
        ...doc.layers,
        {
          name: targetLayer,
          color: '#22c55e',
          linetype: 'CONTINUOUS' as const,
          lineweight: 0.25,
          visible: true,
          frozen: false,
          locked: false,
          printable: true,
        },
      ];

  const base = makeBaseProps(doc);
  const created: CadEntity[] = [];
  const createdIds: string[] = [];

  if (mode === 'polyline' || mode === 'closed-polyline') {
    if (parsed.points.length >= 2) {
      const id = createId();
      createdIds.push(id);
      const pl: PolylineEntity = {
        ...base,
        id,
        layer: layerName,
        type: 'polyline',
        closed: mode === 'closed-polyline' && parsed.points.length >= 3,
        vertices: parsed.points.map((p) => ({ x: p.x, y: p.y })),
      };
      created.push(pl);
    } else {
      const id = createId();
      createdIds.push(id);
      const ptEnt: PointEntity = {
        ...base,
        id,
        layer: layerName,
        type: 'point',
        position: { x: parsed.points[0].x, y: parsed.points[0].y },
      };
      created.push(ptEnt);
    }
  } else {
    const textHeight = Math.max(0.1, options.labelHeight ?? doc.settings.textHeight ?? 2.5);
    const includeZ = options.includeZInLabel ?? true;
    for (const p of parsed.points) {
      const pid = createId();
      createdIds.push(pid);
      const ptEnt: PointEntity = {
        ...base,
        id: pid,
        layer: layerName,
        type: 'point',
        position: { x: p.x, y: p.y },
      };
      created.push(ptEnt);

      if (mode === 'points-and-labels') {
        const parts: string[] = [];
        parts.push(p.id ? p.id : `P${p.index}`);
        if (p.label) parts.push(p.label);
        if (includeZ && p.z !== undefined) parts.push(`Z=${Number(p.z.toFixed(3))}`);
        const tid = createId();
        createdIds.push(tid);
        const txtEnt: TextEntity = {
          ...base,
          id: tid,
          layer: layerName,
          type: 'text',
          position: { x: p.x + textHeight * 0.4, y: p.y + textHeight * 0.4 },
          text: parts.join(' '),
          height: textHeight,
          rotation: 0,
          align: 'left',
        };
        created.push(txtEnt);
      }
    }
  }

  return {
    doc: { ...doc, layers: nextLayers, entities: [...doc.entities, ...created] },
    createdIds,
    pointCount: parsed.points.length,
    warnings: parsed.warnings,
  };
}
