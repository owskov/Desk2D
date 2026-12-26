/**
 * kasse-skaereliste-nest-01: a box from the Box Maker keeps its plate names, thickness, sizes and grain all the
 * way through the cut list and nesting. A 6 mm box with lid, inside 240 × 160 × 100 mm, kerf 0.15 mm.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { loadAppLanguage } from '@core/i18n';
import { createBlankDocument, mirrorEntity, rotateEntity, type CadDocument, type PolylineEntity } from '@core/index';
import { cutListCsvFileName, cutListTableToExcelCsv, cutListToExcelCsv, cutListToTableEntity, excelCsvFormatFor, generateWoodworkingCutList, otherExcelCsvFormat } from '@niche/nicheOps';
import { parseCsvToTableData } from '@scripting/fieldsAndFormulas';
import { parseDelimitedTable } from '@export/dataLinkOps';
import { buildNestOverviewPdf } from '@cam/nestOverviewPdf';
import { buildNestSheetOverviewFromDoc, buildNestSheetOverview, formatFinishedAndCutSize } from '@cam/nestSheetOverview';
import { parseSpreadsheetPaste } from '@cam/nestingBatch';
import { detectNestMaterialGroups } from '@cam/nestMaterials';
import { commandFileHistoryLine, writtenHistoryLine } from '@core/historyMessage';
import { catalogPrompt, promptTemplate } from '@core/commandPromptText';
import { handleCommandInput, handleCommandPoint, startCommand } from '../../engine/commandRunner';
import { buildSheetLocalExportDocument, extractNestableParts, grainRotationsDeg, nestParts2D } from '@cam/nestingEngine';
import { exportDocumentToGcode, planKerfToolpaths } from '@cam/camOps';
import { parseDxf } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { buildFingerBox, defaultFingerBoxParams, fingerBoxEntities } from './fingerBox';

const NAMES = { bottom: 'Bund', top: 'Låg', front: 'Forside', back: 'Bagside', left: 'Venstre side', right: 'Højre side' } as const;

function boxDoc(units: 'mm' | 'in' = 'mm', fixedGrain = true): CadDocument {
  const doc = createBlankDocument('kasse', units);
  const p = units === 'mm'
    ? { ...defaultFingerBoxParams('mm'), width: 240, depth: 160, height: 100, thickness: 6, kerf: 0.15, fingerWidth: 12, fixedGrain }
    : { ...defaultFingerBoxParams('in'), width: 9, depth: 6, height: 4, thickness: 0.25, kerf: 0.006, fingerWidth: 0.5, fixedGrain };
  const result = buildFingerBox(p, units);
  expect(result.ok).toBe(true);
  doc.entities.push(...fingerBoxEntities(result, doc, { x: 0, y: 0 }, { names: NAMES }));
  return doc;
}

describe('FINGERBOX → CUTLIST → NEST (kasse-skaereliste-nest-01)', () => {
  it('names every plate as the dialog does, in the cut list and in nesting', () => {
    const doc = boxDoc();
    const list = generateWoodworkingCutList(doc);
    expect(list.rows.map((r) => r.partName).sort()).toEqual(Object.values(NAMES).sort());
    const parts = extractNestableParts(doc, doc.entities.map((e) => e.id)).parts;
    expect(parts.map((p) => p.partName).sort()).toEqual(Object.values(NAMES).sort());
  });

  it('keeps the box thickness and leaves an unknown material open (never a silent Plywood 18)', () => {
    const doc = boxDoc();
    const list = generateWoodworkingCutList(doc);
    expect(list.rows.every((r) => r.thicknessMm === 6)).toBe(true);
    expect(list.rows.every((r) => r.material === '')).toBe(true);
    expect(list.thicknessMm).toBe(6);
    expect(list.material).toBe('');
  });

  it('lists the finished size and the cut size (kerf added once) separately', () => {
    const doc = boxDoc();
    const bottom = generateWoodworkingCutList(doc).rows.find((r) => r.partName === 'Bund')!;
    // Outside 252 × 172: the finished plate, and the path the beam follows (kerf / 2 on every side).
    expect([bottom.finishedLength, bottom.finishedWidth]).toEqual([252, 172]);
    expect([bottom.length, bottom.width]).toEqual([252.15, 172.15]);
    expect(bottom.kerfMm).toBe(0.15);
  });

  it.each([true, false])('uses the cut list axes after a 30° turn (fixed grain: %s)', (fixed) => {
    const doc = boxDoc('mm', fixed);
    doc.entities = doc.entities.map(e => rotateEntity(e, { x: 0, y: 0 }, Math.PI / 6));
    const list = generateWoodworkingCutList(doc);
    const result = nestParts2D(doc, doc.entities.map(e => e.id), {
      sheetWidth: 1200, sheetHeight: 800, spacing: 5, sheetGrain: 'x', allowedRotationsDeg: [0, 90],
    });
    const overview = buildNestSheetOverview(result, { units: 'mm', lang: 'en' });
    expect(result.placedCount).toBe(6);
    if (fixed) {
      const pdf = new TextDecoder('latin1').decode(buildNestOverviewPdf(result, { units: 'mm', lang: 'en', docName: 'box' }));
      expect(pdf).toContain('252.15');
      expect(pdf).not.toContain('298.44');
      const reopened = buildNestSheetOverviewFromDoc(result.doc).rows.flatMap(r => r.parts);
      expect(reopened.find(p => p.label === 'Bund')?.width).toBeCloseTo(252.15, 2);
    }
    for (const row of list.rows) {
      const part = result.extractedParts.find(p => p.partName === row.partName)!;
      expect(part.cutSize?.width).toBeCloseTo(row.length, 2);
      expect(part.cutSize?.height).toBeCloseTo(row.width, 2);
      const item = overview.rows.flatMap(r => r.parts).find(p => p.partId === part.id)!;
      expect(item.width).toBeCloseTo(row.length, 2);
      expect(item.height).toBeCloseTo(row.width, 2);
      if (fixed && row.partName === 'Bund') {
        expect(formatFinishedAndCutSize(item.width, item.height, 0.15, 'mm', 'en'))
          .toBe('finished 252 × 172 · cut size 252.15 × 172.15 mm');
      }
    }
  });

  it('never turns a plate with fixed grain 90° in nesting, and says why when it cannot fit', () => {
    const doc = boxDoc();
    const ids = doc.entities.map((e) => e.id);
    // Default rotation (90° steps) on a sheet where turning the long plates would pack tighter.
    const res = nestParts2D(doc, ids, { sheetWidth: 600, sheetHeight: 400, spacing: 5, sheetMargin: 5, allowedRotationsDeg: [0, 90, 180, 270] });
    expect(res.placedCount).toBe(6);
    expect(res.placements.every((pl) => pl.rotationDeg % 180 === 0)).toBe(true);
    // A sheet too narrow for the 252 mm plates lying along the grain: not rotated, reported with the reason.
    const narrow = nestParts2D(doc, ids, { sheetWidth: 200, sheetHeight: 600, spacing: 5, sheetMargin: 5, allowedRotationsDeg: [0, 90, 180, 270] });
    expect(narrow.placements.every((pl) => pl.rotationDeg % 180 === 0)).toBe(true);
    expect(narrow.unplacedIds.length).toBeGreaterThan(0);
    expect(Object.values(narrow.unplacedReasons).join(' ')).toMatch(/grain/i);
  });

  it('lays a fixed grain parallel to the sheet grain: 0° parts 0/180, 90° parts 90/270, on the same sheet', () => {
    const doc = boxDoc();
    // A copy of the bottom plate turned 90° in the drawing: its grain turns with it.
    const bottom = doc.entities.find((e) => e.cutListMeta?.partName === 'Bund') as PolylineEntity;
    const turned = { ...rotateEntity(bottom, { x: 0, y: 0 }, Math.PI / 2), id: 'turned', cutListMeta: { ...rotateEntity(bottom, { x: 0, y: 0 }, Math.PI / 2).cutListMeta, partName: 'Bund drejet' } };
    expect(turned.cutListMeta?.grainAngleDeg).toBe(90);
    doc.entities.push(turned);
    const ids = doc.entities.map((e) => e.id);
    for (const sheetGrain of ['x', 'y'] as const) {
      const res = nestParts2D(doc, ids, { sheetWidth: 900, sheetHeight: 900, spacing: 5, sheetMargin: 5, allowedRotationsDeg: [0, 90, 180, 270], sheetGrain });
      expect(res.placedCount).toBe(7);
      expect(res.grainLockedPartIds).toHaveLength(7);
      for (const pl of res.placements) {
        const own = pl.partLabel === 'Bund drejet' ? 90 : 0;
        // The grain on the sheet = own grain + turn; parallel to the sheet grain (folded to 0–180°).
        expect(((own + pl.rotationDeg) % 180 + 180) % 180).toBe(sheetGrain === 'x' ? 0 : 90);
      }
      // The packed copies carry the grain they now have on the sheet.
      const copies = res.addedEntities.filter((e) => e.nestCopy?.role === 'part' && e.cutListMeta);
      expect(copies.length).toBe(7);
      expect(copies.every((e) => e.cutListMeta!.grainAngleDeg === (sheetGrain === 'x' ? 0 : 90))).toBe(true);
    }
    expect(grainRotationsDeg(30, 'x')).toEqual([330, 150]);
    expect(grainRotationsDeg(0, 'y')).toEqual([90, 270]);
  });

  it('mirrors the grain with the part', () => {
    const doc = boxDoc();
    const plate = doc.entities[0] as PolylineEntity;
    const tilted = { ...plate, cutListMeta: { ...plate.cutListMeta, grainAngleDeg: 30 } };
    expect(mirrorEntity(tilted, { x: 0, y: 0 }, { x: 0, y: 10 }).cutListMeta?.grainAngleDeg).toBe(150);
    expect(rotateEntity(tilted, { x: 5, y: 5 }, Math.PI).cutListMeta?.grainAngleDeg).toBe(30);
  });

  it('the user\'s own rotation on a row wins over the grain', () => {
    const doc = boxDoc();
    const ids = doc.entities.map((e) => e.id);
    const parts = extractNestableParts(doc, ids).parts;
    const res = nestParts2D(doc, ids, { sheetWidth: 200, sheetHeight: 600, spacing: 5, sheetMargin: 5, partRotationsDeg: Object.fromEntries(parts.map((p) => [p.id, [90]])) });
    expect(res.placedCount).toBe(6);
    expect(res.grainLockedPartIds).toBeUndefined();
  });

  it('a box without fixed grain nests freely as before', () => {
    const doc = boxDoc('mm', false);
    expect(doc.entities.every((e) => e.cutListMeta?.grainAngleDeg === undefined)).toBe(true);
    const res = nestParts2D(doc, doc.entities.map((e) => e.id), { sheetWidth: 200, sheetHeight: 600, spacing: 5, sheetMargin: 5, allowedRotationsDeg: [0, 90, 180, 270] });
    expect(res.placedCount).toBe(6);
    expect(res.grainLockedPartIds).toBeUndefined();
  });

  it('keeps names, thickness, finished and cut sizes in inches', () => {
    const doc = boxDoc('in');
    const list = generateWoodworkingCutList(doc);
    const bottom = list.rows.find((r) => r.partName === 'Bund')!;
    // Outside 9.5 × 6.5 in; the cut path adds the 0.006 in kerf once.
    expect(bottom.thicknessMm).toBe(6.35);
    expect([bottom.finishedLength, bottom.finishedWidth]).toEqual([241.3, 165.1]);
    expect([bottom.length, bottom.width]).toEqual([241.45, 165.25]);
    expect(bottom.kerfMm).toBe(0.152);
  });
});

describe('the kerf is added once: NC file and DXF re-measured (kasse-skaereliste-nest-01)', () => {
  const xyExtents = (gcode: string) => {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    let x = 0, y = 0;
    for (const line of gcode.split(/\r?\n/)) {
      if (!/^G0?1\b/.test(line)) continue;
      const mx = /X(-?\d+(?:\.\d+)?)/.exec(line), my = /Y(-?\d+(?:\.\d+)?)/.exec(line);
      if (mx) x = Number(mx[1]);
      if (my) y = Number(my[1]);
      if (!mx && !my) continue;
      minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
    }
    return { w: Number((maxX - minX).toFixed(4)), h: Number((maxY - minY).toFixed(4)) };
  };

  for (const units of ['mm', 'in'] as const) {
    it(`NC: the cutter follows the box's cut path, never offset again (${units})`, () => {
      const doc = boxDoc(units);
      const bottom = doc.entities.find((e) => e.cutListMeta?.partName === 'Bund')!;
      // KERFCOMP / CAM Studio step 3 leave Box Maker plates alone: they already are the cut path.
      const plan = planKerfToolpaths(doc, [bottom.id], units === 'mm' ? 0.15 : 0.006);
      expect(plan.alreadyKerfIds).toEqual([bottom.id]);
      expect(plan.result.createdEntities).toHaveLength(0);
      const out = exportDocumentToGcode(doc, [bottom.id], { cutDepth: units === 'mm' ? 6 : 0.25, holdingTabs: 0, leadInLength: 0, units });
      expect(out.error).toBeUndefined();
      expect(out.gcode).toContain(units === 'mm' ? 'G21' : 'G20');
      const ext = xyExtents(out.gcode);
      // Beam centre on the cut path: finished size + kerf (252 + 0.15 mm; 9.5 + 0.006 in), the kerf once.
      if (units === 'mm') expect([ext.w, ext.h]).toEqual([252.15, 172.15]);
      else expect([ext.w, ext.h]).toEqual([9.506, 6.506]);
    });

    it(`DXF: a nested sheet saved and opened again keeps the cut path, finished size and names (${units})`, () => {
      const doc = boxDoc(units);
      const sheet = units === 'mm' ? { w: 900, h: 600, gap: 5 } : { w: 36, h: 24, gap: 0.2 };
      const res = nestParts2D(doc, doc.entities.map((e) => e.id), { sheetWidth: sheet.w, sheetHeight: sheet.h, spacing: sheet.gap, sheetMargin: sheet.gap });
      expect(res.placedCount).toBe(6);
      const sheetDoc = buildSheetLocalExportDocument(doc, res, 0)!.exportDoc;
      const back = parseDxf(writeDxf(sheetDoc), 'kasse_nested_sheet_1.dxf');
      const plates = back.entities.filter((e): e is PolylineEntity => e.type === 'polyline' && e.closed && e.vertices.length > 4);
      expect(plates).toHaveLength(6);
      const sizes = plates.map((p) => {
        const xs = p.vertices.map((v) => v.x), ys = p.vertices.map((v) => v.y);
        const w = Math.max(...xs) - Math.min(...xs), h = Math.max(...ys) - Math.min(...ys);
        return [Number(Math.max(w, h).toFixed(4)), Number(Math.min(w, h).toFixed(4))];
      });
      if (units === 'mm') expect(sizes).toContainEqual([252.15, 172.15]);
      else expect(sizes).toContainEqual([9.506, 6.506]);
      // The cut list of the reopened sheet: same finished and cut size when the file keeps the cut-list data.
      const list = generateWoodworkingCutList(back);
      const named = list.rows.filter((r) => r.kerfMm !== undefined);
      if (named.length > 0) {
        const b = list.rows.find((r) => r.partName === 'Bund')!;
        expect([b.finishedLength, b.finishedWidth]).toEqual(units === 'mm' ? [252, 172] : [241.3, 165.1]);
      }
    });
  }

  beforeAll(async () => {
    await loadAppLanguage('da');
    await loadAppLanguage('de');
  });

  it('writes the cut list CSV for Excel in Danish and German: BOM, semicolons, decimal commas, finished and cut columns', () => {
    const doc = boxDoc();
    const report = generateWoodworkingCutList(doc);
    const da = cutListToExcelCsv(report, doc, 'da');
    expect(da.charCodeAt(0)).toBe(0xfeff);
    const daLines = da.slice(1).split('\r\n');
    expect(daLines[0]).toContain('Skæreliste');
    expect(daLines[0]).toContain('skæremål = færdigmål + snitbredde 0,15 mm');
    expect(daLines[1]).toBe('Emne;Materiale;Tyk. (mm);Færdig længde (mm);Færdig bredde (mm);Skæremål længde (mm);Skæremål bredde (mm);Åreretning;Antal;Huller;m²');
    expect(daLines.find((l) => l.startsWith('Bund;'))).toMatch(/^Bund;;6;252;172;252,15;172,15;0°;1;0;/);
    const de = cutListToExcelCsv(report, doc, 'de').slice(1).split('\r\n');
    expect(de[1].split(';')[0]).toBe('Teil');
    expect(de.find((l) => l.startsWith('Bund;'))).toContain(';252,15;172,15;');
    const en = cutListToExcelCsv(report, doc, 'en').slice(1).split('\r\n');
    expect(en.find((l) => l.startsWith('Bund,'))).toContain(',252.15,172.15,');
    expect(cutListCsvFileName(doc, 'da')).toBe('kasse Skæreliste.csv');
    // Without fixed grain the grain column says "—".
    const free = cutListToExcelCsv(generateWoodworkingCutList(boxDoc('mm', false)), doc, 'da');
    expect(free.split('\r\n').find((l) => l.startsWith('Bund;'))).toContain(';—;');
  });

  it('shows the new nesting, prompt and history texts in Danish', () => {
    expect(formatFinishedAndCutSize(252.15, 172.15, 0.15, 'mm', 'da')).toBe('færdig 252 × 172 · skæremål 252,15 × 172,15 mm');
    const doc = boxDoc();
    const s0 = startCommand('CUTLIST', doc, new Set());
    expect((s0.logs ?? []).join(' ')).toContain('Every panel has its own thickness');
    // The box's own 6 mm is the default (no material): the prompt is still shown in Danish.
    expect(s0.nextState!.prompt).toContain('<6>');
    expect(catalogPrompt(s0.nextState!.prompt, 'da')).toBe('CUTLIST: 6 plader. Materiale og tykkelse (mm) <6>, fx "Birk 9":');
    const line = (s0.logs ?? []).find((l) => l.startsWith('CUTLIST: Every panel'))!;
    expect(writtenHistoryLine(line, 'da')).toBe('CUTLIST: Hver plade har sin egen tykkelse (6 mm), og den beholdes. Materialet står åbent, medmindre du skriver et.');
    expect(commandFileHistoryLine('KERFCOMP: 1 outline already includes the kerf (Box Maker) and is not offset again: CNC / CAM Studio cuts it as drawn. For another cutter width, make the box again with that kerf.', 'da'))
      .toContain('Æskegeneratoren');
    const place = 'CUTLIST (6 mm): Click where to place the table (top-left corner) [Save CSV/Cancel]:';
    expect(promptTemplate(place)?.key).toBe('prompt.cutlist.clickWherePlace');
    expect(catalogPrompt(place, 'da')).not.toBeNull();
  });

  it('saves the cut list for Excel by the app language or the PC language, says which, and the other format is one click away (B1)', () => {
    // A Danish PC with the app in English gets ';' and decimal commas; an English PC gets ',' and points.
    expect(excelCsvFormatFor('en', ['da-DK'])).toBe('semicolon');
    expect(excelCsvFormatFor('en', ['en-US', 'en'])).toBe('comma');
    expect(excelCsvFormatFor('da', ['en-US'])).toBe('semicolon');
    expect(excelCsvFormatFor('en', ['en-GB', 'de-DE'])).toBe('semicolon');
    expect(excelCsvFormatFor('zh', [])).toBe('comma');
    const doc = boxDoc();
    const report = generateWoodworkingCutList(doc);
    const cellsOf = (csv: string, sep: string) => csv.slice(1).split('\r\n').filter(Boolean).slice(2).flatMap((l) => l.split(sep));
    const semi = cutListToExcelCsv(report, doc, 'en', 'semicolon');
    expect(semi.charCodeAt(0)).toBe(0xfeff);
    expect(semi.split('\r\n')[1]).toBe('Part;Material;Thk (mm);Finished length (mm);Finished width (mm);Cut length (mm);Cut width (mm);Grain;Qty;Holes;m²');
    expect(semi).toContain('Bund;;6;252;172;252,15;172,15;0°;1;0;');
    // No number with a point that a Danish or German Excel could read as a date (12.5 → 12 May): 12,5 stays a number.
    expect(cellsOf(semi, ';').filter((c) => /^\d+\.\d+$/.test(c))).toEqual([]);
    const comma = cutListToExcelCsv(report, doc, 'da', 'comma');
    expect(comma.split('\r\n')[1].split(',')).toHaveLength(11);
    expect(cellsOf(comma, ',').filter((c) => /^\d+,\d+$/.test(c))).toEqual([]);
    expect(comma).toContain('Bund,,6,252,172,252.15,172.15,0°,1,0,');
    // A placed table (Properties › Export Table CSV) in both formats.
    const table = { ...cutListToTableEntity(report, doc, { x: 0, y: 0 }, 'en'), cutList: { language: 'en' as const } };
    expect(cutListTableToExcelCsv(table, 'semicolon')).toContain('Bund;;6;252;172;252,15;172,15;0°;1;0;');
    expect(cutListTableToExcelCsv(table, 'comma')).toContain('Bund,,6,252,172,252.15,172.15,0°,1,0,');
    // Desk2D reads both back (table CSV import and Data Link): 11 columns, the BOM gone.
    for (const csv of [semi, comma]) {
      const t = parseCsvToTableData(csv);
      expect(t.cols).toBe(11);
      expect(['Part', 'Emne']).toContain(t.cells[1][0]);
      expect(t.cells[0][0].startsWith('\uFEFF')).toBe(false);
      const linked = parseDelimitedTable(csv);
      expect(linked.rows[1]).toHaveLength(11);
    }
    // On the command line: Save CSV writes the format for this PC and says which; the second chip writes the other.
    const s0 = startCommand('CUTLIST', doc, new Set());
    const s1 = handleCommandInput(s0.nextState!, '', doc, null, 2);
    const first = handleCommandInput(s1.nextState!, 'CSV', doc, null, 2);
    const auto = excelCsvFormatFor('en');
    expect(first.downloadFile!.text.split('\r\n')[1].includes(auto === 'semicolon' ? ';' : ',')).toBe(true);
    expect((first.logs ?? []).join(' ')).toContain(auto === 'semicolon' ? 'with semicolons and decimal commas' : 'with commas and decimal points');
    const chip = first.nextState!.options.find((o) => o.keyword === 'CSVOTHER')!;
    expect(chip.label).toBe(auto === 'semicolon' ? 'Save CSV with , and .' : 'Save CSV with ; and ,');
    const second = handleCommandInput(first.nextState!, 'CSVOTHER', doc, null, 2);
    const other = otherExcelCsvFormat(auto);
    expect(second.downloadFile!.text.split('\r\n')[1].includes(other === 'semicolon' ? ';' : ',')).toBe(true);
    expect((second.logs ?? []).join(' ')).toContain(other === 'semicolon' ? 'with semicolons and decimal commas' : 'with commas and decimal points');
    const line = (first.logs ?? [])[0];
    expect(writtenHistoryLine(line, 'da')).toMatch(/^CUTLIST: Skærelisten er gemt som .+ med /);
  });

  it('reads the part and quantity columns of the cut list CSV back into the nesting part list (Danish and English)', () => {
    const doc = boxDoc();
    const report = generateWoodworkingCutList(doc);
    for (const lang of ['da', 'en'] as const) {
      const lines = cutListToExcelCsv(report, doc, lang).slice(1).split('\r\n').slice(1).filter(Boolean);
      const sep = lang === 'da' ? ';' : ',';
      const cols = lines.map((l) => l.split(sep));
      const qtyCol = cols[0].length - 3;
      // What Excel puts on the clipboard when the user copies the part and quantity columns.
      const pasted = cols.map((c) => `${c[0]}\t${c[qtyCol]}`).join('\r\n');
      const parsed = parseSpreadsheetPaste(pasted, 'qty');
      expect(parsed.headerSkipped).toBe(true);
      expect(parsed.invalidLines).toEqual([]);
      expect(parsed.rows.map((r) => [r.rowLabel, r.qty])).toEqual(report.rows.map((r) => [r.partName, r.quantity]));
    }
  });

  it('lists each plate once after nesting: copies of plates still in the drawing are not counted again (User Test r1 B3)', () => {
    const doc = boxDoc();
    const originals = doc.entities.slice();
    const copies = originals.map((e, i) => ({
      ...(e as PolylineEntity),
      id: `copy-${i}`,
      vertices: (e as PolylineEntity).vertices.map((v) => ({ x: v.x + 2000, y: v.y })),
      nestedOutput: true,
      nestCopy: { run: 'r1', role: 'part' as const, sourceIds: [e.id], place: i, sheet: 0 },
    }));
    doc.entities.push(...copies);
    const list = generateWoodworkingCutList(doc);
    expect(list.rows).toHaveLength(6);
    expect(list.totalParts).toBe(6);
    // Without the originals the packed copies are the plates.
    doc.entities = doc.entities.filter((e) => e.nestCopy);
    expect(generateWoodworkingCutList(doc).rows).toHaveLength(6);
  });

  it('nests a 6 mm birch box and a 3 mm MDF box on separate sheets from the whole drawing (User Test r1 B4)', () => {
    const doc = boxDoc();
    const mdf = buildFingerBox({ ...defaultFingerBoxParams('mm'), width: 100, depth: 60, height: 40, thickness: 3, kerf: 0.15, fingerWidth: 8 }, 'mm');
    doc.entities.push(...fingerBoxEntities(mdf, doc, { x: 0, y: -600 }));
    const parts = extractNestableParts(doc, doc.entities.map((e) => e.id)).parts;
    const found = detectNestMaterialGroups(parts, 'mm');
    expect(found.hasMultipleMaterials).toBe(true);
    expect(found.groups.map((g) => [g.name, g.partIds.length])).toEqual([['6 mm', 6], ['3 mm', 6]]);
    // One thickness only: grouped by layer as before (nothing new to ask).
    const res = nestParts2D(doc, doc.entities.map((e) => e.id), {
      sheetWidth: 900, sheetHeight: 900, spacing: 5, sheetMargin: 5, allowedRotationsDeg: [0, 90, 180, 270],
      materialGroups: found.groups.map((g) => ({ name: g.name, partIds: g.partIds })),
    });
    const ov = buildNestSheetOverview(res, { units: 'mm', lang: 'en' });
    expect(ov.rows.map((r) => [r.material, r.thicknessLabel])).toEqual([['6 mm', '6 mm'], ['3 mm', '3 mm']]);
    // The material chips filter the part list by the group key: every part of a chip is found again (User Test r2 bug 4).
    for (const g of found.groups) {
      expect(g.partIds.filter((id) => found.materialByPartId.get(id)?.toLowerCase() === g.key)).toHaveLength(g.partIds.length);
    }
    const one = boxDoc();
    expect(detectNestMaterialGroups(extractNestableParts(one, one.entities.map((e) => e.id)).parts, 'mm').hasMultipleMaterials).toBe(false);
  });

  it('a cut list of a 6 mm and a 3 mm box names both thicknesses, and "Birke 6" goes to the 6 mm plates only (User Test r2 bug 6)', () => {
    const doc = boxDoc();
    const mdf = buildFingerBox({ ...defaultFingerBoxParams('mm'), width: 100, depth: 60, height: 40, thickness: 3, kerf: 0.15, fingerWidth: 8 }, 'mm');
    doc.entities.push(...fingerBoxEntities(mdf, doc, { x: 0, y: -600 }));
    const s0 = startCommand('CUTLIST', doc, new Set());
    const logs = (s0.logs ?? []).join(' ');
    expect(logs).toContain('The panels have their own thicknesses (3 / 6 mm)');
    expect(logs).not.toContain('Every panel has its own thickness');
    const mixed = (s0.logs ?? []).find((l) => l.startsWith('CUTLIST: The panels have'))!;
    expect(writtenHistoryLine(mixed, 'da')).toBe('CUTLIST: Pladerne har deres egne tykkelser (3 / 6 mm), og de beholdes. Et materiale, du skriver, gælder pladerne med den tykkelse, du skriver, fx "Birk 6".');
    const plain = generateWoodworkingCutList(doc);
    expect(plain.thicknessesMm).toEqual([3, 6]);
    expect(cutListToExcelCsv(plain, doc, 'en')).toContain('Cut list — 3 / 6 mm · 12 parts');
    const birch = generateWoodworkingCutList(doc, undefined, { material: 'Birke', thickness: 6 });
    expect(birch.rows.map((r) => [r.thicknessMm, r.material])).toEqual([...Array(6).fill([6, 'Birke']), ...Array(6).fill([3, ''])]);
    expect(birch.otherThicknessCount).toBe(6);
    expect(cutListToExcelCsv(birch, doc, 'en').split('\r\n')[0]).toContain('Cut list — 3 / 6 mm');
    // Typed on the command line: the table is placed and the history says which plates kept the material open.
    const s1 = handleCommandInput(s0.nextState!, 'Birke 6', doc, null, 2);
    const s2 = handleCommandPoint(s1.nextState!, { x: 1500, y: 0 }, doc, 2);
    const note = (s2.logs ?? []).find((l) => l.includes('of another thickness'))!;
    expect(note).toBe('CUTLIST: Birke goes to the panels of 6 mm. 6 panels of another thickness keep the material open.');
    expect(writtenHistoryLine(note, 'da')).toBe('CUTLIST: Birke gælder pladerne på 6 mm. 6 plader med en anden tykkelse beholder materialet åbent.');
    // One box: the typed material goes to every plate, as before.
    const one = boxDoc();
    const oneBirch = generateWoodworkingCutList(one, undefined, { material: 'Birke', thickness: 6 });
    expect(oneBirch.rows.every((r) => r.material === 'Birke')).toBe(true);
    expect(oneBirch.otherThicknessCount).toBe(0);
    expect(cutListToExcelCsv(oneBirch, one, 'en')).toContain('Cut list — Birke 6 mm');
  });

  it('an inch box: the cut list shows the same cut size as nesting and the DXF (9.506, not 9.5059; User Test r3)', () => {
    const doc = boxDoc('in');
    const report = generateWoodworkingCutList(doc, undefined, { material: 'Birch', thickness: 0.25 });
    const en = cutListToExcelCsv(report, doc, 'en', 'comma');
    const bottom = en.split('\r\n').find((l) => l.startsWith(`${NAMES.bottom},`))!;
    expect(bottom).toContain(',9.5,6.5,9.506,6.506,');
    expect(en).toContain('kerf 0.006 in');
    expect(cutListToExcelCsv(report, doc, 'da', 'semicolon')).toContain(';9,5;6,5;9,506;6,506;');
    // The table placed in the drawing has the same numbers, and the part names in its first column.
    const table = cutListToTableEntity(report, doc, { x: 0, y: 0 }, 'en');
    expect(table.cells[0][0]).toBe('Part');
    expect(table.cells.find((r) => r[0] === NAMES.bottom)!.slice(3, 7)).toEqual(['9.5', '6.5', '9.506', '6.506']);
    // Scripts and MCP keep their own file.
    expect(report.csv.split('\r\n')[1]).toContain(',241.45,165.25,');
  });
});

