import { describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  createFloorPlanSample,
  createMechanicalFlangeSample,
  makeBaseProps,
  resolveCommandName,
} from '@core/index';
import { inspectDxfExport, parseDxfBytesWithStats } from '@dxf/index';
import { serializeDrawingBlobForFormat } from './batchFileOps';
import { startCommand } from '../../engine/commandRunner';
import {
  buildBatchFormatZip,
  buildBatchPdfExport,
  buildSaveAllArtifacts,
  buildSaveAllZip,
  cloneDocumentForDuplicateTab,
  deduplicateBatchFileNames,
  readZipArchiveEntries,
  sanitizeDrawingBaseName,
  serializeDrawingForFormat,
  writeArtifactsToDirectory,
  type BatchPdfConfig,
  type BrowserDirectoryHandle,
} from './index';

const DEFAULT_BATCH_PDF_CONFIG: BatchPdfConfig = {
  paperSize: 'A3',
  orientation: 'landscape',
  monochrome: false,
  includeTitleBlock: true,
  includeLayers: true,
  pdfA: false,
  useDocLayoutSettings: false,
  includeAllLayouts: false,
};

describe('Batch File Operations & File Menu Commands', () => {
  it.each(['polar', 'rect', 'path'] as const)('reports static %s arrays once and keeps F2D editable', async kind => {
    const doc = createBlankDocument('Plate', 'mm');
    const arrayMeta = { kind, arrayId: 'bolt-pattern', count: 2, sourceIds: ['a'] };
    doc.entities = ['a', 'b'].map((id, i) => ({
      ...makeBaseProps(doc), type: 'circle', id, center: { x: 10 * i, y: 0 }, radius: 2, arrayMeta,
    }));
    const { arrayNotice, notes } = inspectDxfExport(doc);
    expect(arrayNotice).toMatch(/separate objects.*\.f2d/);
    expect(notes).toHaveLength(1);
    expect(notes[0] + '.').toBe(arrayNotice);
    expect(inspectDxfExport(doc, 'da').arrayNotice).toMatch(/separate objekter.*\.f2d/);
    const dxf = await serializeDrawingBlobForFormat(doc, 'dxf');
    expect(dxf.notices).toEqual(notes);
    const reopened = parseDxfBytesWithStats(new Uint8Array(await dxf.blob.arrayBuffer()), 'Plate').doc;
    expect(reopened.entities.map(e => e.type === 'circle' && [e.center.x, e.radius])).toEqual([[0, 2], [10, 2]]);
    expect(inspectDxfExport(reopened).notes).toEqual([]);
    const tabs = [{ doc, sourceFileName: 'Plate.dxf', dirty: true }];
    expect(buildSaveAllArtifacts(tabs, 'f2d')[0].notices).toEqual(notes);
    expect(buildBatchFormatZip(tabs, 'dxf').notices).toEqual(['Plate.dxf: ' + notes[0]]);
    expect(buildBatchFormatZip(tabs, 'dxf', undefined, 'da').notices[0]).toContain('separate objekter');
    expect(buildSaveAllArtifacts(tabs, 'f2d', { lang: 'da' })[0].arrayNotice).toBe(inspectDxfExport(doc, 'da').arrayNotice);
    expect(buildBatchFormatZip(tabs, 'f2d').notices).toEqual([]);
    const native = await serializeDrawingBlobForFormat(doc, 'f2d');
    expect(native.notices).toEqual([]);
    expect(JSON.parse(await native.blob.text()).document.entities[1].arrayMeta).toEqual(arrayMeta);
    const members = doc.entities;
    doc.entities = [];
    doc.layouts[0].paperEntities = members;
    expect(inspectDxfExport(doc).notes).toEqual(notes);
    doc.layouts[0].paperEntities = [];
    doc.blocks.Plate = { name: 'Plate', basePoint: { x: 0, y: 0 }, entities: members };
    expect(inspectDxfExport(doc).notes).toEqual(notes);
  });

  it('sanitizes and deduplicates batch filenames case-insensitively', () => {
    expect(sanitizeDrawingBaseName('  Floor:Plan/A*.dwg  ')).toBe('Floor_Plan_A_');
    expect(sanitizeDrawingBaseName('   ', 'Fallback')).toBe('Fallback');

    const names = deduplicateBatchFileNames([
      { baseName: 'Drawing1.dwg', ext: 'dwg' },
      { baseName: 'drawing1', ext: '.dwg' },
      { baseName: 'Drawing1', ext: 'dwg' },
      { baseName: 'Detail', ext: 'dxf' },
    ]);
    expect(names).toEqual(['Drawing1.dwg', 'drawing1_2.dwg', 'Drawing1_3.dwg', 'Detail.dxf']);
  });

  it('serializes Save As drawings cleanly across DWG, DXF, F2D, SVG, and DWT', () => {
    const doc = createMechanicalFlangeSample();
    const dwg = serializeDrawingForFormat(doc, 'dwg', 'Flange_Rev2');
    expect(dwg.fileName).toBe('Flange_Rev2.dwg');
    expect(dwg.bytes.length).toBeGreaterThan(100);

    const dxf = serializeDrawingForFormat(doc, 'dxf', 'Flange_Rev2');
    expect(dxf.fileName).toBe('Flange_Rev2.dxf');
    expect(new TextDecoder().decode(dxf.bytes)).toContain('EOF');

    const f2d = serializeDrawingForFormat(doc, 'f2d', 'Flange_Rev2');
    expect(f2d.fileName).toBe('Flange_Rev2.f2d');
    expect(JSON.parse(new TextDecoder().decode(f2d.bytes)).document.name).toBe('Flange_Rev2');

    const svg = serializeDrawingForFormat(doc, 'svg', 'Flange_Rev2');
    expect(svg.fileName).toBe('Flange_Rev2.svg');
    expect(new TextDecoder().decode(svg.bytes)).toContain('<svg');

    const dwt = serializeDrawingForFormat(doc, 'dwt', 'Flange_Template');
    expect(dwt.fileName).toBe('Flange_Template.dwt');
    // .dwt is a real binary DWG template (AC10xx magic), not JSON with a .dwt extension
    expect(new TextDecoder().decode(dwt.bytes.slice(0, 4))).toBe('AC10');
    expect(dwt.mimeType).toBe('application/octet-stream');
  });

  it('builds Save All artifacts & ZIP with format preservation, dirty filtering, and unique names', () => {
    const d1 = createFloorPlanSample();
    const d2 = { ...createMechanicalFlangeSample(), name: d1.name }; // intentional duplicate name
    const d3 = createBlankDocument('CleanSheet', 'mm');

    const allArtifacts = buildSaveAllArtifacts(
      [
        { doc: d1, sourceFileName: `${d1.name}.dwg`, dirty: true },
        { doc: d2, sourceFileName: `${d2.name}.dwg`, dirty: true },
        { doc: d3, sourceFileName: 'CleanSheet.dxf', dirty: false },
      ],
      'dwg',
    );
    expect(allArtifacts.map((a) => a.fileName)).toEqual([
      `${d1.name}.dwg`,
      `${d1.name}_2.dwg`,
      'CleanSheet.dxf',
    ]);

    const onlyDirty = buildSaveAllArtifacts(
      [
        { doc: d1, sourceFileName: `${d1.name}.dwg`, dirty: true },
        { doc: d3, sourceFileName: 'CleanSheet.dxf', dirty: false },
      ],
      'dwg',
      { onlyDirty: true },
    );
    expect(onlyDirty).toHaveLength(1);
    expect(onlyDirty[0].tabIndex).toBe(0);

    const zip = buildSaveAllZip(allArtifacts);
    expect(zip.fileName).toBe('Desk2D_All_Drawings.zip');
    expect(zip.count).toBe(3);
    const entries = readZipArchiveEntries(zip.bytes);
    expect(Array.from(entries.keys())).toEqual(allArtifacts.map((a) => a.fileName));
  });

  it('exports all open drawings to a merged multi-page PDF and to separate PDFs in a ZIP', () => {
    const d1 = createFloorPlanSample();
    const d2 = createMechanicalFlangeSample();
    const tabs = [
      { tabId: 't1', doc: d1, sourceFileName: 'FloorPlan.dwg', dirty: false },
      { tabId: 't2', doc: d2, sourceFileName: 'Flange.dxf', dirty: true },
    ];

    const merged = buildBatchPdfExport(tabs, 'merged', {
      ...DEFAULT_BATCH_PDF_CONFIG,
      archiveBaseName: 'Project_Set',
    });
    expect(merged.fileName).toBe('Project_Set.pdf');
    expect(merged.mimeType).toBe('application/pdf');
    expect(merged.count).toBe(2);
    const pdfText = new TextDecoder('latin1').decode(merged.bytes);
    expect(pdfText.startsWith('%PDF-')).toBe(true);
    expect(pdfText).toContain('/Count 2');

    const zipped = buildBatchPdfExport(tabs, 'zip', {
      ...DEFAULT_BATCH_PDF_CONFIG,
      archiveBaseName: 'Project_PDFs',
    });
    expect(zipped.fileName).toBe('Project_PDFs.zip');
    expect(zipped.mimeType).toBe('application/zip');
    expect(zipped.count).toBe(2);
    const entries = readZipArchiveEntries(zipped.bytes);
    expect(entries.size).toBe(2);
    for (const [name, data] of entries.entries()) {
      expect(name.endsWith('.pdf')).toBe(true);
      expect(new TextDecoder('latin1').decode(data).startsWith('%PDF-')).toBe(true);
    }
  });

  it('batch exports multiple tabs as DXF/SVG/DWG/F2D ZIP archives', () => {
    const tabs = [
      { doc: createFloorPlanSample() },
      { doc: createMechanicalFlangeSample() },
    ];
    for (const fmt of ['dwg', 'dxf', 'f2d', 'svg'] as const) {
      const res = buildBatchFormatZip(tabs, fmt);
      expect(res.fileName).toBe(`Desk2D_All_${fmt.toUpperCase()}.zip`);
      expect(res.count).toBe(2);
      const entries = readZipArchiveEntries(res.bytes);
      expect(entries.size).toBe(2);
      expect(Array.from(entries.keys()).every((name) => name.endsWith(`.${fmt}`))).toBe(true);
    }
  });

  it('duplicates a drawing independently with collision-free copy names', () => {
    const doc = createFloorPlanSample();
    const copy1 = cloneDocumentForDuplicateTab(doc, [doc.name]);
    expect(copy1.name).toBe(`${doc.name} (Copy)`);
    expect(copy1.entities.length).toBe(doc.entities.length);
    expect(copy1.entities).not.toBe(doc.entities);

    const copy2 = cloneDocumentForDuplicateTab(copy1, [doc.name, copy1.name]);
    expect(copy2.name).toBe(`${doc.name} (Copy 2)`);
    const da = cloneDocumentForDuplicateTab(copy2, [`${doc.name} (KOPI)`], 'Kopi');
    expect(da.name).toBe(`${doc.name} (Kopi 2)`);
    expect(cloneDocumentForDuplicateTab(da, []).name).toBe(copy1.name);
  });

  it('writes Save All artifacts cleanly through File System Access directory handles', async () => {
    const written = new Map<string, number>();
    const mockDir: BrowserDirectoryHandle = {
      name: 'Exports',
      async getFileHandle(name, options) {
        if (!options?.create) throw new DOMException('Missing', 'NotFoundError');
        return {
          async createWritable() {
            return {
              async write(data) {
                const size = data instanceof Blob ? data.size : typeof data === 'string' ? data.length : data.byteLength;
                written.set(name, size);
              },
              async close() {},
            };
          },
        };
      },
    };
    const artifacts = buildSaveAllArtifacts(
      [
        { doc: createBlankDocument('PartA', 'mm'), sourceFileName: 'PartA.dxf', dirty: true },
        { doc: createBlankDocument('PartB', 'mm'), sourceFileName: 'PartB.f2d', dirty: true },
      ],
      'dwg',
    );
    const count = await writeArtifactsToDirectory(mockDir, artifacts);
    expect(count).toBe(2);
    const occupied: BrowserDirectoryHandle = { getFileHandle: name => mockDir.getFileHandle(name, { create: true }) };
    await expect(writeArtifactsToDirectory(occupied, artifacts)).rejects.toThrow('already exists');
    expect(Array.from(written.keys())).toEqual(['PartA.dxf', 'PartB.f2d']);
    expect((written.get('PartA.dxf') ?? 0)).toBeGreaterThan(0);
    expect((written.get('PartB.f2d') ?? 0)).toBeGreaterThan(0);
  });

  it('resolves and dispatches all new File Action CLI commands', () => {
    const doc = createBlankDocument('Test', 'mm');
    expect(resolveCommandName('SA')).toBe('SAVEAS');
    expect(resolveCommandName('QSAVEALL')).toBe('SAVEALL');
    expect(resolveCommandName('PDFALL')).toBe('EXPORTALLPDF');
    expect(resolveCommandName('EXPORTALL')).toBe('BATCHEXPORT');
    expect(resolveCommandName('RENAMETAB')).toBe('RENAMEDWG');
    expect(resolveCommandName('SAVECOPY')).toBe('DUPLICATETAB');
    expect(resolveCommandName('CLOSETAB')).toBe('CLOSE');
    expect(resolveCommandName('CLOSEOTHER')).toBe('CLOSEOTHERS');
    expect(resolveCommandName('CLOSEALLTABS')).toBe('CLOSEALL');

    expect(startCommand('SAVEAS', doc, new Set()).openDialog).toBe('saveAs');
    expect(startCommand('RENAMEDWG', doc, new Set()).openDialog).toBe('renameDrawing');
    expect(startCommand('SAVEALL', doc, new Set()).exportAction).toBe('saveAll');
    expect(startCommand('EXPORTALLPDF', doc, new Set()).exportAction).toBe('batchExportPdf');
    expect(startCommand('BATCHEXPORT', doc, new Set()).exportAction).toBe('batchExportCad');
    expect(startCommand('DUPLICATETAB', doc, new Set()).exportAction).toBe('duplicateTab');
    expect(startCommand('CLOSE', doc, new Set()).exportAction).toBe('closeTab');
    expect(startCommand('CLOSEOTHERS', doc, new Set()).exportAction).toBe('closeOtherTabs');
    expect(startCommand('CLOSEALL', doc, new Set()).exportAction).toBe('closeAllTabs');
  });
});

describe('Save All asks once for every DWG tab that loses something (dwg-moenster-advarsel-01)', () => {
  const tab = (name: string, lossy: boolean) => {
    const doc = createBlankDocument(name, 'mm');
    doc.entities = [{ ...makeBaseProps(doc), id: name + '-c', type: 'circle', center: { x: 0, y: 0 }, radius: 5 }];
    if (lossy) doc.layerStates = [{ name: 'Tryk', layers: {} } as never];
    return { doc, sourceFileName: name + '.dwg', dirty: true };
  };

  it('names only the changed DWG files that lose something, before anything is written', async () => {
    const { saveAllDwgLossFiles } = await import('./batchFileOps');
    const { dwgLossQuestionFiles } = await import('./saveNotice');
    const tabs = [tab('Plan', true), tab('Snit', false), tab('Facade', true), { ...tab('Detalje', true), dirty: false }];
    const artifacts = buildSaveAllArtifacts(tabs, 'dwg');
    expect(artifacts.map((a) => [a.fileName, a.notices.length > 0])).toEqual([
      ['Plan.dwg', true], ['Snit.dwg', false], ['Facade.dwg', true], ['Detalje.dwg', true]]);
    // The unchanged drawing (Detalje) and one already answered (Facade) are not asked about again.
    const asked = new Set([2]);
    const files = saveAllDwgLossFiles(artifacts, (i) => tabs[i].dirty && !asked.has(i));
    expect(files.map((f) => f.fileName)).toEqual(['Plan.dwg']);
    const all = saveAllDwgLossFiles(artifacts, (i) => tabs[i].dirty);
    expect(dwgLossQuestionFiles(all, 'en')?.message).toBe(
      'Not everything is kept in the DWG files: Plan.dwg (layer state "Tryk"); Facade.dwg (layer state "Tryk").');
    // A drawing without loss alone asks nothing.
    expect(saveAllDwgLossFiles(buildSaveAllArtifacts([tab('Snit', false)], 'dwg'), () => true)).toEqual([]);
  });

  it('"Also add .f2d files" puts a .f2d of each named drawing in the same save, with unique names', async () => {
    const { withSaveAllF2dCopies } = await import('./batchFileOps');
    const tabs = [tab('Plan', true), tab('Snit', false), { ...tab('Plan', true), sourceFileName: 'Plan.dwg' }];
    const artifacts = buildSaveAllArtifacts(tabs, 'dwg');
    const written = withSaveAllF2dCopies(artifacts, tabs, new Set([0, 2]));
    expect(written.map((a) => a.fileName)).toEqual(['Plan.dwg', 'Snit.dwg', 'Plan_2.dwg', 'Plan.f2d', 'Plan_2.f2d']);
    const zip = readZipArchiveEntries(buildSaveAllZip(written).bytes);
    expect([...zip.keys()]).toEqual(['Plan.dwg', 'Snit.dwg', 'Plan_2.dwg', 'Plan.f2d', 'Plan_2.f2d']);
    const f2d = JSON.parse(new TextDecoder().decode(zip.get('Plan.f2d')));
    expect(f2d.document.layerStates?.[0]?.name).toBe('Tryk');
  });
});
