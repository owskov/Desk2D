import { describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, NON_PART_LAYER_RE, type CadDocument, type TableEntity } from '@core/index';
import { writtenHistoryLine } from '@core/historyMessage';
import { commandPrompt } from '@core/commandDisplay';
import { SUPPORTED_APP_LANGUAGES, loadAppLanguage, trUi } from '@core/i18n';
import { deserializeProject, serializeProject } from '@export/projectIO';
import { parseDxf, writeDxf } from '@dxf/index';
import { laserFileDocument } from '@dxf/laserFile';
import { analyzeSplitParts, createDefaultSplitProfile, resolveSplitPartsForExport } from '@export/partSplitter';
import { cleanDocumentForLaser, getDefaultLaserProfile, writeLaserDxf } from '../laser/laserCleanup';
import { handleCommandInput, handleCommandPoint, startCommand } from '../../engine/commandRunner';
import { cutListTableToExcelCsv, cutListToExcelCsv, cutListToTableEntity, generateWoodworkingCutList } from './nicheOps';

function outline(doc: CadDocument, points: number[][]) {
  const panel = { ...makeBaseProps(doc), type: 'polyline' as const, closed: true, vertices: points.map(([x, y]) => ({ x, y })) };
  doc.entities.push(panel);
  return panel;
}
function sheet() {
  const doc = createBlankDocument('Workshop', 'mm');
  const label = (x: number, y: number, text: string) => doc.entities.push({
    ...makeBaseProps(doc), type: 'text', position: { x, y }, text, height: 8, rotation: 0, align: 'left',
  });
  const hole = (x: number, y: number, radius: number) => doc.entities.push({
    ...makeBaseProps(doc), type: 'circle', center: { x, y }, radius,
  });
  outline(doc, [[0,0],[320,0],[320,180],[0,180]]);
  for (const x of [25,295]) for (const y of [25,155]) hole(x,y,5);
  label(90,82,'A_BASE');
  outline(doc, [[380,0],[630,0],[630,120],[380,120]]);
  for (const x of [420,590]) hole(x,60,7);
  label(455,54,'B_RAIL');
  outline(doc, [[0,240],[400,240],[400,330],[0,330]]);
  for (const x of [40,200,360]) hole(x,285,4);
  label(130,278,'C_BAR');
  outline(doc, [[460,200],[640,200],[640,380],[460,380]]);
  outline(doc, [[510,250],[590,250],[590,330],[510,330]]);
  label(485,212,'D_FRAME');
  outline(doc, [[700,0],[920,0],[920,70],[800,140],[700,140]]);
  hole(750,70,10);
  label(780,30,'E_BRACE');
  return doc;
}

describe('Cut list for a labelled sheet', () => {
  it('uses the split export order and names, deducts only direct holes and rounds once', () => {
    const doc = sheet();
    const profile = createDefaultSplitProfile();
    const parts = resolveSplitPartsForExport(doc, analyzeSplitParts(doc, profile), profile);
    const list = generateWoodworkingCutList(doc);
    expect.soft(list.rows.map(r => r.partName)).toEqual(parts.map(p => p.partName));
    expect.soft(list.rows.map(r => [r.partName, r.holeCount, r.areaM2])).toEqual([
      ['C_BAR',3,0.0358], ['D_FRAME',1,0.026], ['A_BASE',4,0.0573], ['B_RAIL',2,0.0297], ['E_BRACE',1,0.0263],
    ]);
    // Outer polygons minus the square window and the ten circular holes, in mm².
    expect(list.totalAreaM2).toBe(Number(((176200 - 346 * Math.PI) / 1e6).toFixed(4)));
    expect(generateWoodworkingCutList(doc, [doc.entities[0].id]).rows[0].partName).toBe('A_BASE');
  });

  it('deducts a corner notch without counting a hole and groups only identical stock', () => {
    const doc = createBlankDocument('Brackets', 'cm');
    for (const x of [0,30,60]) {
      const panel = outline(doc, [[x,0],[x+18,0],[x+18,10],[x+10,10],[x+10,18],[x,18]]);
      Object.assign(panel, { cutListMeta: { partName: 'Bracket', material: x === 60 ? 'Ash' : 'Oak', quantity: 2 } });
    }
    const list = generateWoodworkingCutList(doc);
    expect(list.rows.map(r => [r.material, r.quantity, r.areaM2, r.holeCount])).toEqual([['Oak',4,0.104,0],['Ash',2,0.052,0]]);
    expect(list.totalParts).toBe(6);
  });

  it('keeps handed parts separate and counts holes for every copy', () => {
    const doc = createBlankDocument('Sides', 'mm');
    for (const x of [0, 300, 600]) {
      const side = outline(doc, [[x,0],[x+200,0],[x+200,120],[x,120]]);
      Object.assign(side, { cutListMeta: { partName: 'Side' } });
      doc.entities.push({ ...makeBaseProps(doc), type: 'circle', center: { x: x + (x === 600 ? 180 : 20), y: 30 }, radius: 5 });
    }
    const report = generateWoodworkingCutList(doc);
    expect(report.rows.map(r => [r.quantity, r.holeCount])).toEqual([[2,1],[1,1]]);
    expect(report.holeCount).toBe(3);
    const profile = createDefaultSplitProfile();
    expect(analyzeSplitParts(doc, profile).parts.map(p => p.parsed.partName)).toEqual(['Side','Side','Side']);
  });

  it('localizes material prompts, table and semicolon CSV in every app language', async () => {
    const doc = sheet();
    const start = startCommand('CUTLIST', doc, new Set()).nextState!;
    const place = handleCommandInput(start, 'Birch 12', doc, null, 2).nextState!;
    const report = generateWoodworkingCutList(doc, undefined, { material: 'MDF' });
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      await loadAppLanguage(lang);
      const material = trUi('Plywood', lang, 'cutListTable');
      const prompt = commandPrompt({ ...start, prompt: start.prompt.replace('Plywood', material) }, lang);
      expect(prompt).toContain(material);
      if (lang !== 'en') {
        expect(prompt, lang).not.toContain('Material and thickness');
        expect(commandPrompt(place, lang), lang).not.toContain('Click where to place');
      }
      const table = cutListToTableEntity(report, doc, { x: 0, y: 0 }, lang);
      const csv = cutListToExcelCsv(report, doc, lang, 'semicolon-local');
      expect(csv.charCodeAt(0)).toBe(0xfeff);
      expect(csv.slice(1).split('\r\n')).toEqual([table.title, ...table.cells.map(row => row.join(';')), '']);
      expect(table.title).toContain(trUi('Net area', lang, 'cutListTable'));
      expect(table.cells.at(-1)?.at(-1)).toBe(['en','zh'].includes(lang) ? '0.0263' : '0,0263');
    }
  });

  it('uses the requested decimal mark in the saved title without rewriting names or material codes', () => {
    const doc = sheet();
    const report = generateWoodworkingCutList(doc, undefined, { material: 'MDF 1,2', thickness: 18.5 });
    const table = cutListToTableEntity(report, doc, { x: 0, y: 0 }, 'da');
    table.cells[1][0] = '10,55';
    const csv = cutListTableToExcelCsv(table, 'comma');
    expect(csv.split('\r\n')[0]).toContain('MDF 1,2 18.5 mm · 5 emner · Nettoareal 0.1751 m²');
    expect(csv).toContain('"10,55","MDF 1,2",18.5');
  });

  it('shows a single selected panel and its decimal area in the command language', async () => {
    const doc = sheet();
    const start = startCommand('CUTLIST', doc, new Set([doc.entities[0].id]));
    const place = handleCommandInput(start.nextState!, 'Oak 12', doc, null, 2).nextState!;
    const placed = handleCommandPoint(place, { x: 0, y: -50 }, doc, 2);
    for (const lang of ['da', 'pt'] as const) {
      await loadAppLanguage(lang);
      expect.soft(writtenHistoryLine(start.logs![0], lang)).not.toMatch(/pladerne|painéis/);
      expect.soft(commandPrompt(start.nextState!, lang)).not.toMatch(/pladerne|painéis|holes/);
      const log = writtenHistoryLine(placed.logs![0], lang);
      expect.soft(log).toContain('0,0573 m²');
      if (lang === 'pt') expect.soft(log).toContain('Lista de corte ');
    }
    expect(trUi('Open in Tabs', 'pt', 'splitParts')).toBe('Abrir em abas');
  });

  it('keeps table lines out of cutting files even after DXF turns the grid into ordinary lines', () => {
    const doc = sheet();
    const start = startCommand('CUTLIST', doc, new Set());
    const place = handleCommandInput(start.nextState!, 'Oak 12', doc, null, 2);
    const after = handleCommandPoint(place.nextState!, { x: 0, y: -50 }, doc, 2).docPatch!(doc);
    const table = after.entities.at(-1) as TableEntity;
    expect(NON_PART_LAYER_RE.test(table.layer)).toBe(true);
    expect(after.currentLayer).toBe(doc.currentLayer);
    expect(after.layers.some(l => l.name === table.layer && l.printable)).toBe(true);
    const saved = deserializeProject(serializeProject(after));
    expect(saved.entities.at(-1)).toMatchObject({ layer: table.layer, cells: table.cells, cutList: table.cutList });
    const reopened = parseDxf(writeDxf(after));
    expect(reopened.entities.some(e => e.layer === table.layer && e.type === 'line')).toBe(true);
    for (const drawing of [after, reopened]) {
      expect(laserFileDocument(drawing, true).entities.some(e => e.layer === table.layer)).toBe(false);
      const profile = getDefaultLaserProfile();
      const cut = parseDxf(writeLaserDxf(cleanDocumentForLaser(drawing, profile), profile.output, 'cuts').text);
      expect(cut.entities).toHaveLength(16);
      expect(generateWoodworkingCutList(drawing).rows.map(r => r.partName)).toEqual(['C_BAR','D_FRAME','A_BASE','B_RAIL','E_BRACE']);
    }
  });
});
