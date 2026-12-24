import { describe, expect, it } from 'vitest';
import { createFloorPlanSample } from '@core/index';
import { parseDwg } from '@dwg/index';
import { buildBatchFormatZip } from './batchFileOps';
import { serializeDrawingDwg } from './drawingDwg';
import { exportDwgExchange } from './dwgExchange';
import {
  firstHiddenDwg,
  hiddenDwgExportActions,
  hiddenDwgExportDetail,
  hiddenDwgExportEntries,
  hiddenDwgExportMessage,
  hiddenDwgExportTitle,
  hiddenDwgObjects,
  hiddenDwgOptions,
  hiddenDwgWarning,
  prepareVisibleOnlyDwgDoc,
  withAllDwgObjectsVisible,
} from './hiddenDwgSave';
import { deserializeProject, serializeProject } from './projectIO';
import { createETransmitPackageWithListing } from './zipPackager';

function desksHidden() {
  const doc = createFloorPlanSample();
  for (const e of doc.entities) if (e.type === 'insert' && e.blockName === 'WORKSTATION') e.visible = false;
  return doc;
}

/** Minimal PKZIP entry reader (Store method 0) matching zipPackager output. */
function readZipEntries(zip: Uint8Array): Map<string, Uint8Array> {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const dec = new TextDecoder();
  const out = new Map<string, Uint8Array>();
  let off = 0;
  while (off + 30 <= zip.length && view.getUint32(off, true) === 0x04034b50) {
    const compSize = view.getUint32(off + 18, true);
    const nameLen = view.getUint16(off + 26, true);
    const extraLen = view.getUint16(off + 28, true);
    const name = dec.decode(zip.subarray(off + 30, off + 30 + nameLen));
    const dataStart = off + 30 + nameLen + extraLen;
    out.set(name, zip.subarray(dataStart, dataStart + compSize));
    off = dataStart + compSize;
  }
  return out;
}

describe('DWG save preflight', () => {
  it('distinguishes hidden references from off and frozen layers without changing the source', () => {
    const doc = desksHidden();
    doc.layers.find(l => l.name === 'DIMENSIONS')!.visible = false;
    doc.layers.find(l => l.name === 'A-FURN')!.frozen = true;
    const before = structuredClone(doc);
    expect(hiddenDwgObjects(doc)).toBe(2);
    expect(doc).toEqual(before);
    const restored = deserializeProject(serializeProject(doc));
    expect(hiddenDwgObjects(restored)).toBe(2);
    for (const e of restored.entities) e.visible = true;
    expect(hiddenDwgObjects(restored)).toBe(0);
    expect(restored.layers.find(l => l.name === 'DIMENSIONS')!.visible).toBe(false);
    expect(restored.layers.find(l => l.name === 'A-FURN')!.frozen).toBe(true);
  });

  it('checks the actual Save All selection including same-name tabs and default formats', () => {
    const doc = desksHidden();
    const sourceFileName = 'Plan.DWG';
    const tabs = [
      { doc: createFloorPlanSample(), sourceFileName, dirty: true },
      { doc, sourceFileName, dirty: false },
      { doc, sourceFileName: 'Plan.f2d', dirty: true },
      { doc, sourceFileName: 'Plan.dxf', dirty: true },
      { doc, dirty: true },
    ];
    expect(firstHiddenDwg(tabs, 'f2d')).toEqual({ index: 1, count: 2 });
    expect(firstHiddenDwg(tabs, 'dwg', true)).toEqual({ index: 4, count: 2 });
    expect(firstHiddenDwg(tabs, 'dxf', true)).toBeNull();
  });

  it('explains both omission and remaining block data before any copy', () => {
    expect(hiddenDwgWarning('A', 1, 'en')).toContain('1 hidden object.');
    expect(hiddenDwgWarning('A', 2, 'da')).toContain('2 skjulte objekter');
    expect(hiddenDwgWarning('A', 2, 'da')).toContain('blokdefinitioner');
    expect(hiddenDwgOptions('da')).toContain('Vis alle i Model');
    expect(hiddenDwgOptions('en')).toContain('.f2d');
  });

  it('withAllDwgObjectsVisible restores hidden objects while keeping off and frozen layers untouched', () => {
    const doc = desksHidden();
    doc.layers.find(l => l.name === 'DIMENSIONS')!.visible = false;
    doc.layers.find(l => l.name === 'A-FURN')!.frozen = true;
    const shown = withAllDwgObjectsVisible(doc);
    expect(hiddenDwgObjects(shown)).toBe(0);
    expect(hiddenDwgObjects(doc)).toBe(2);
    expect(shown.layers.find(l => l.name === 'DIMENSIONS')!.visible).toBe(false);
    expect(shown.layers.find(l => l.name === 'A-FURN')!.frozen).toBe(true);
    expect(withAllDwgObjectsVisible(shown)).toBe(shown);
  });

  it('prepareVisibleOnlyDwgDoc strips block definitions referenced only by hidden objects and keeps shared blocks', () => {
    const doc = desksHidden();
    const visibleOnly = prepareVisibleOnlyDwgDoc(doc);
    expect(hiddenDwgObjects(visibleOnly)).toBe(0);
    expect(visibleOnly.entities.some(e => e.type === 'insert' && e.blockName === 'WORKSTATION')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(visibleOnly.blocks, 'WORKSTATION')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(visibleOnly.blocks, 'DOOR-900')).toBe(true);

    // If only 1 of 2 WORKSTATION inserts is hidden, WORKSTATION definition must be kept for the visible one
    const oneHidden = createFloorPlanSample();
    const firstDesk = oneHidden.entities.find(e => e.type === 'insert' && e.blockName === 'WORKSTATION')!;
    firstDesk.visible = false;
    const partial = prepareVisibleOnlyDwgDoc(oneHidden);
    expect(partial.entities.filter(e => e.type === 'insert' && e.blockName === 'WORKSTATION')).toHaveLength(1);
    expect(Object.prototype.hasOwnProperty.call(partial.blocks, 'WORKSTATION')).toBe(true);
  });

  it('serializeDrawingDwg and exportDwgExchange never leave hidden-only block definitions in DWG bytes', async () => {
    const doc = desksHidden();
    const { bytes: visBytes, notices } = serializeDrawingDwg(doc);
    expect(notices.some(n => /Omitted 2 hidden objects/i.test(n))).toBe(true);
    const parsedVis = (await parseDwg(visBytes, 'vis.dwg')).doc;
    expect(Object.prototype.hasOwnProperty.call(parsedVis.blocks, 'WORKSTATION')).toBe(false);
    expect(parsedVis.entities.some(e => e.type === 'insert' && e.blockName === 'WORKSTATION')).toBe(false);

    const exVis = exportDwgExchange(doc, { includeDxf: true });
    const parsedEx = (await parseDwg(exVis.dwgBytes, 'ex.dwg')).doc;
    expect(Object.prototype.hasOwnProperty.call(parsedEx.blocks, 'WORKSTATION')).toBe(false);
    expect(exVis.dxfText).not.toContain('WORKSTATION');

    const { bytes: fullBytes } = serializeDrawingDwg(withAllDwgObjectsVisible(doc));
    const parsedFull = (await parseDwg(fullBytes, 'full.dwg')).doc;
    expect(Object.prototype.hasOwnProperty.call(parsedFull.blocks, 'WORKSTATION')).toBe(true);
    expect(parsedFull.entities.filter(e => e.type === 'insert' && e.blockName === 'WORKSTATION')).toHaveLength(2);
  });

  it('createETransmitPackageWithListing honors show-all and visible-only modes without leaking hidden blocks in DWG', async () => {
    const doc = desksHidden();
    const pkgVis = createETransmitPackageWithListing(doc, { hiddenDwgMode: 'visible-only' });
    expect(pkgVis.hiddenOmittedFromDwg).toBe(2);
    const visEntries = readZipEntries(pkgVis.zip);
    const visDwg = (await parseDwg(visEntries.get(pkgVis.dwgName)!, pkgVis.dwgName)).doc;
    expect(Object.prototype.hasOwnProperty.call(visDwg.blocks, 'WORKSTATION')).toBe(false);
    const manifestVis = new TextDecoder().decode(visEntries.get(`${doc.name}_manifest.txt`)!);
    expect(manifestVis).toContain('omits 2 hidden object(s)');
    // Complete .f2d keeps hidden objects
    const f2dVis = deserializeProject(new TextDecoder().decode(visEntries.get(`${doc.name}.f2d`)!));
    expect(hiddenDwgObjects(f2dVis)).toBe(2);

    const pkgAll = createETransmitPackageWithListing(doc, { hiddenDwgMode: 'show-all' });
    expect(pkgAll.hiddenOmittedFromDwg).toBe(0);
    const allEntries = readZipEntries(pkgAll.zip);
    const allDwg = (await parseDwg(allEntries.get(pkgAll.dwgName)!, pkgAll.dwgName)).doc;
    expect(Object.prototype.hasOwnProperty.call(allDwg.blocks, 'WORKSTATION')).toBe(true);
    expect(allDwg.entities.filter(e => e.type === 'insert' && e.blockName === 'WORKSTATION')).toHaveLength(2);
  });

  it('buildBatchFormatZip for DWG honors show-all and visible-only modes across multiple drawings', async () => {
    const hiddenDoc = desksHidden();
    const cleanDoc = createFloorPlanSample();
    const tabs = [
      { doc: hiddenDoc, sourceFileName: 'Studio_FloorPlan.dwg', dirty: true },
      { doc: cleanDoc, sourceFileName: 'Studio_FloorPlan.dwg', dirty: false },
    ];
    expect(hiddenDwgExportEntries(tabs.map((t, i) => ({ name: `${i + 1}. ${t.sourceFileName}`, doc: t.doc })))).toEqual([
      { name: '1. Studio_FloorPlan.dwg', count: 2 },
    ]);

    const visZip = buildBatchFormatZip(tabs, 'dwg', 'Batch_Vis', 'en', { hiddenDwgMode: 'visible-only' });
    const visFiles = readZipEntries(visZip.bytes);
    const parsedVis1 = (await parseDwg(visFiles.get('Studio_FloorPlan.dwg')!, 'Studio_FloorPlan.dwg')).doc;
    const parsedVis2 = (await parseDwg(visFiles.get('Studio_FloorPlan_2.dwg')!, 'Studio_FloorPlan_2.dwg')).doc;
    expect(Object.prototype.hasOwnProperty.call(parsedVis1.blocks, 'WORKSTATION')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(parsedVis2.blocks, 'WORKSTATION')).toBe(true);

    const allZip = buildBatchFormatZip(tabs, 'dwg', 'Batch_All', 'en', { hiddenDwgMode: 'show-all' });
    const allFiles = readZipEntries(allZip.bytes);
    const parsedAll1 = (await parseDwg(allFiles.get('Studio_FloorPlan.dwg')!, 'Studio_FloorPlan.dwg')).doc;
    expect(Object.prototype.hasOwnProperty.call(parsedAll1.blocks, 'WORKSTATION')).toBe(true);
    expect(parsedAll1.entities.filter(e => e.type === 'insert' && e.blockName === 'WORKSTATION')).toHaveLength(2);
  });

  it('provides clear EN and DA pre-export dialog copy and action labels', () => {
    expect(hiddenDwgExportTitle('en')).toContain('DWG');
    expect(hiddenDwgExportTitle('da')).toContain('DWG');
    expect(hiddenDwgExportMessage([{ name: 'Plan.dwg', count: 2 }], 'da')).toContain('2 skjulte objekter');
    expect(hiddenDwgExportMessage([{ name: 'A.dwg', count: 1 }, { name: 'B.dwg', count: 3 }], 'en')).toContain('2 selected drawings');
    expect(hiddenDwgExportDetail('da', 'dwg')).toContain('Vis alle og eksportér');
    expect(hiddenDwgExportDetail('da', 'etransmit')).toContain('Fortsæt med kun synlige');
    expect(hiddenDwgExportActions('en')).toEqual({
      back: 'Back',
      visibleOnly: 'Continue with visible only',
      showAll: 'Show All & Export',
    });
    expect(hiddenDwgExportActions('da')).toEqual({
      back: 'Tilbage',
      visibleOnly: 'Fortsæt med kun synlige',
      showAll: 'Vis alle og eksportér',
    });
  });
});
