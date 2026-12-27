import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { type CadDocument, createBlankDocument, isolateLayerDoc, layerDeleteToZero, layerMerge, renameNamedObject } from '@core/index';
import { parseDxf, writeDxf } from '@dxf/index';
import { deserializeProject, serializeProject } from '@export/projectIO';
import { VisibilityStatus } from '../components/VisibilityStatus';
import { writtenHistoryLine } from '@core/historyMessage';
import { startCommand } from './commandRunner';

function multiLayerDoc(): CadDocument {
  const doc = createBlankDocument();
  doc.layers = [
    { name: '0', color: '#ffffff', visible: true, frozen: false, locked: false, printable: true, linetype: 'CONTINUOUS', lineweight: 0.25 },
    { name: 'EL', color: '#ff9500', visible: true, frozen: false, locked: false, printable: true, linetype: 'CONTINUOUS', lineweight: 0.25 },
    { name: 'VVS', color: '#3b82f6', visible: true, frozen: false, locked: false, printable: true, linetype: 'CONTINUOUS', lineweight: 0.25 },
    { name: 'SKJULT', color: '#888888', visible: false, frozen: false, locked: false, printable: true, linetype: 'CONTINUOUS', lineweight: 0.25 },
    { name: 'LAAST', color: '#22c55e', visible: true, frozen: false, locked: true, printable: true, linetype: 'CONTINUOUS', lineweight: 0.25 },
    { name: 'FROSSET', color: '#06b6d4', visible: true, frozen: true, locked: false, printable: true, linetype: 'CONTINUOUS', lineweight: 0.25 },
  ];
  doc.currentLayer = '0';
  doc.entities = [
    { id: 'e0', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 }, layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', ltscale: 1, lineweight: -1 },
    { id: 'eEl', type: 'line', p1: { x: 0, y: 20 }, p2: { x: 100, y: 20 }, layer: 'EL', color: 'BYLAYER', linetype: 'BYLAYER', ltscale: 1, lineweight: -1 },
    { id: 'eVvs', type: 'line', p1: { x: 0, y: 40 }, p2: { x: 100, y: 40 }, layer: 'VVS', color: 'BYLAYER', linetype: 'BYLAYER', ltscale: 1, lineweight: -1 },
  ];
  return doc;
}

function runCmd(doc: CadDocument, cmd: string, ids: string[] = []): CadDocument {
  const res = startCommand(cmd, doc, new Set(ids));
  expect(res.docPatch).toBeDefined();
  return res.docPatch!(doc);
}

function renderStatus(doc: CadDocument, lang: 'da' | 'en' = 'da'): string {
  return renderToStaticMarkup(createElement(VisibilityStatus, {
    entities: doc.entities,
    layers: doc.layers,
    activeSpace: doc.activeSpace,
    currentLayer: doc.currentLayer,
    layerIsolation: doc.layerIsolation,
    onShowAllLayers: () => {},
    activeTraceId: doc.activeTraceId,
    lang,
    onRunCommand: () => {},
  }));
}

describe('LAYISO / LAYUNISO active layer restoration and status bar restore button', () => {
  it('restores the previously active layer after LAYISO + LAYUNISO, also in saved .f2d and .dxf files', () => {
    const start = multiLayerDoc();
    const iso = runCmd(start, 'LAYISO', ['eEl']);
    expect(iso.currentLayer).toBe('EL');
    expect(iso.layers.find((l) => l.name === 'EL')?.visible).toBe(true);
    expect(iso.layers.find((l) => l.name === '0')?.visible).toBe(false);

    const uniso = runCmd(iso, 'LAYUNISO');
    expect(uniso.currentLayer).toBe('0');
    // Previously off layer stays off; others return to on
    expect(uniso.layers.find((l) => l.name === '0')?.visible).toBe(true);
    expect(uniso.layers.find((l) => l.name === 'VVS')?.visible).toBe(true);
    expect(uniso.layers.find((l) => l.name === 'SKJULT')?.visible).toBe(false);
    // Locked and frozen layers preserve their state
    expect(uniso.layers.find((l) => l.name === 'LAAST')?.locked).toBe(true);
    expect(uniso.layers.find((l) => l.name === 'FROSSET')?.frozen).toBe(true);

    // Saved .f2d roundtrip preserves restored active layer
    const f2d = deserializeProject(serializeProject(uniso));
    expect(f2d.currentLayer).toBe('0');
    expect(f2d.layers.find((l) => l.name === 'SKJULT')?.visible).toBe(false);

    // Saved DXF writes $CLAYER = 0
    const dxf = writeDxf(uniso);
    const parsed = parseDxf(dxf, 'test.dxf');
    expect(parsed.currentLayer).toBe('0');
  });

  it('keeps the user-chosen active layer when the user switched layers during isolation', () => {
    const start = multiLayerDoc();
    const iso = runCmd(start, 'LAYISO', ['eEl']);
    expect(iso.currentLayer).toBe('EL');
    const userSwitched: CadDocument = { ...iso, currentLayer: 'VVS' };

    const uniso = runCmd(userSwitched, 'LAYUNISO');
    expect(uniso.currentLayer).toBe('VVS');
    expect(uniso.layers.find((l) => l.name === '0')?.visible).toBe(true);
    expect(uniso.layers.find((l) => l.name === 'SKJULT')?.visible).toBe(false);
  });

  it('handles two consecutive isolations and still restores original layers and original active layer', () => {
    const start = multiLayerDoc();
    const iso1 = runCmd(start, 'LAYISO', ['eEl']);
    expect(iso1.currentLayer).toBe('EL');
    // Second isolation directly onto VVS
    const iso2 = runCmd(iso1, 'LAYISO', ['eVvs']);
    expect(iso2.currentLayer).toBe('VVS');
    expect(iso2.layers.find((l) => l.name === 'EL')?.visible).toBe(false);
    expect(iso2.layers.find((l) => l.name === 'VVS')?.visible).toBe(true);

    const uniso = runCmd(iso2, 'LAYUNISO');
    expect(uniso.currentLayer).toBe('0');
    expect(uniso.layers.find((l) => l.name === '0')?.visible).toBe(true);
    expect(uniso.layers.find((l) => l.name === 'EL')?.visible).toBe(true);
    expect(uniso.layers.find((l) => l.name === 'VVS')?.visible).toBe(true);
    expect(uniso.layers.find((l) => l.name === 'SKJULT')?.visible).toBe(false);
  });

  it('restores a non-zero current layer across save, rename and merge', () => {
    const start = { ...multiLayerDoc(), currentLayer: 'VVS' };
    const iso = deserializeProject(serializeProject(runCmd(start, 'LAYISO', ['eEl'])));
    const restored = runCmd(iso, 'LAYUNISO');
    expect(parseDxf(writeDxf(restored), 'plan.dxf').currentLayer).toBe('VVS');
    const renamed = renameNamedObject(iso, 'layer', 'VVS', 'Water');
    if (!renamed.ok) throw new Error(renamed.reason);
    expect(runCmd(renamed.doc, 'LAYUNISO').currentLayer).toBe('Water');
    expect(runCmd(layerMerge(iso, 'VVS', 'EL'), 'LAYUNISO').currentLayer).toBe('EL');
  });

  it('reports the deleted layer and chooses a visible, thawed, unlocked fallback after reopening', () => {
    const start = { ...multiLayerDoc(), currentLayer: 'VVS' };
    const deleted = layerDeleteToZero(isolateLayerDoc(start, 'FROSSET'), 'VVS');
    const reopened = deserializeProject(serializeProject(deleted));
    const action = startCommand('LAYUNISO', reopened, new Set());
    expect(action.pushUndo).toBe(true);
    const restored = action.docPatch!(reopened);
    expect(restored.currentLayer).toBe('0');
    expect(restored.layers.find(l => l.name === '0')).toMatchObject({ visible: true, frozen: false, locked: false });
    expect(restored.layers.find(l => l.name === 'FROSSET')?.frozen).toBe(true);
    expect(action.logs?.join(' ')).toContain('VVS');
    expect(writtenHistoryLine(action.logs!.at(-1)!, 'da')).toMatch(/VVS.*slettet.*0/);
  });

  it('does not silently select a replacement with the same name or an unavailable layer 0', () => {
    const start = multiLayerDoc();
    start.currentLayer = 'VVS';
    start.layers[0].locked = true;
    const deleted = layerDeleteToZero(isolateLayerDoc(start, 'EL'), 'VVS');
    const replacement = { ...start.layers[2], visible: false };
    const restored = runCmd({ ...deleted, layers: [...deleted.layers, replacement] }, 'LAYUNISO');
    expect(restored.currentLayer).toBe('EL');
    expect(restored.layers.at(-1)).toEqual(replacement);
  });

  it('offers Show All for frozen layers alone and Restore even if isolation turned no layers off', () => {
    const doc = multiLayerDoc();
    doc.layers = doc.layers.map(l => ({ ...l, visible: true }));
    expect(renderStatus(doc)).toContain('>Vis alle</button>');
    const iso = isolateLayerDoc(doc, 'EL');
    const allOn = { ...iso, layers: doc.layers };
    expect(renderStatus(allOn)).toContain('Gendan lag');
    expect(renderStatus({ ...allOn, activeSpace: 'layout' })).not.toContain('<button');
  });

  it('offers Show All outside isolation and Restore during isolation, following undo and Paper Space', () => {
    const start = multiLayerDoc();
    const mixed = renderStatus(runCmd(start, 'HIDEOBJECTS', ['eEl']));
    expect(mixed.match(/>Vis alle<\/button>/g)).toHaveLength(1);
    expect(mixed).toContain('>Tænd &amp; optø alle lag</button>');
    const htmlBefore = renderStatus(start, 'da');
    expect(htmlBefore).toContain('Slukkede lag 1');
    expect(htmlBefore).toContain('>Vis alle</button>');

    // After LAYISO: shows "Slukkede lag 5" WITH restore button
    const iso = runCmd(start, 'LAYISO', ['eEl']);
    const htmlIso = renderStatus(iso, 'da');
    expect(htmlIso).toContain('Slukkede lag 5');
    expect(htmlIso).toContain('<button');
    expect(htmlIso).toContain('Gendan lag');

    // Paper Space guard: no button, shows Model -> Gendan lag
    const htmlLayout = renderStatus({ ...iso, activeSpace: 'layout' }, 'da');
    expect(htmlLayout).toContain('Slukkede lag 5');
    expect(htmlLayout).toContain('→ Gendan lag');
    expect(htmlLayout).not.toContain('<button');

    // After LAYUNISO: SKJULT is still off ("Slukkede lag 1"), restore button is GONE
    const uniso = runCmd(iso, 'LAYUNISO');
    const htmlAfter = renderStatus(uniso, 'da');
    expect(htmlAfter).toContain('Slukkede lag 1');
    expect(htmlAfter).toContain('>Vis alle</button>');
    expect(htmlAfter).not.toContain('Gendan lag');

    // Simulating Undo of LAYUNISO (back to iso snapshot): button returns and LAYUNISO still works!
    expect(renderStatus(iso, 'da')).toContain('Gendan lag');
    expect(runCmd(iso, 'LAYUNISO').currentLayer).toBe('0');
  });

  it('handles isolating a frozen layer and restores its frozen flag on LAYUNISO', () => {
    const start = multiLayerDoc();
    // Isolating a frozen layer from active layer 0 thaws it while isolated, then re-freezes it and restores layer 0 on LAYUNISO
    const isoFrozen = isolateLayerDoc(start, 'FROSSET');
    expect(isoFrozen.currentLayer).toBe('FROSSET');
    expect(isoFrozen.layers.find((l) => l.name === 'FROSSET')?.frozen).toBe(false);
    expect(isoFrozen.layers.find((l) => l.name === 'FROSSET')?.visible).toBe(true);
    const unisoFrozen = runCmd(isoFrozen, 'LAYUNISO');
    expect(unisoFrozen.currentLayer).toBe('0');
    expect(unisoFrozen.layers.find((l) => l.name === 'FROSSET')?.frozen).toBe(true);
    expect(unisoFrozen.layers.find((l) => l.name === 'LAAST')?.locked).toBe(true);
    expect(unisoFrozen.layers.find((l) => l.name === 'SKJULT')?.visible).toBe(false);
  });

  it('allows isolating a locked layer by picking a selected object on it and preserves its locked flag', () => {
    const start = multiLayerDoc();
    start.entities.push({
      id: 'eLocked', type: 'line', p1: { x: 0, y: 60 }, p2: { x: 100, y: 60 }, layer: 'LAAST',
      color: 'BYLAYER', linetype: 'BYLAYER', ltscale: 1, lineweight: -1,
    });
    const iso = runCmd(start, 'LAYISO', ['eLocked']);
    expect(iso.currentLayer).toBe('LAAST');
    expect(iso.layers.find((l) => l.name === 'LAAST')?.locked).toBe(true);
    const uniso = runCmd(iso, 'LAYUNISO');
    expect(uniso.currentLayer).toBe('0');
    expect(uniso.layers.find((l) => l.name === 'LAAST')?.locked).toBe(true);
  });
});
