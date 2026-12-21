import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { type CadDocument, createBlankDocument, isEntityVisible } from '@core/index';
import { deserializeProject, serializeProject } from '@export/projectIO';
import { handleCommandInput, handleCommandPoint, startCommand } from '../engine/commandRunner';
import { isPreExportIssue, runPreExportCheck } from '@core/compareDataQa';
import { VisibilityStatus } from './VisibilityStatus';

function drawing(): CadDocument {
  const doc = createBlankDocument();
  doc.entities = Array.from({ length: 11 }, (_, i) => ({
    id: String(i), type: 'line', p1: { x: 0, y: i }, p2: { x: 100, y: i },
    layer: doc.layers[i % 3].name, color: 'BYLAYER', linetype: 'BYLAYER', ltscale: 1, lineweight: -1,
  }));
  return doc;
}

function run(doc: CadDocument, command: string, ...ids: string[]) {
  const result = startCommand(command, doc, new Set(ids));
  expect(result.pushUndo).toBe(true);
  return result.docPatch!(doc);
}

function status(doc: CadDocument) {
  return renderToStaticMarkup(createElement(VisibilityStatus, {
    entities: doc.entities, layers: doc.layers, activeSpace: doc.activeSpace,
    lang: 'da', onRunCommand: () => {},
  }));
}

describe('drawing visibility status', () => {
  it('flags explicit hides once in the export summary and keeps layer-only exclusions informational', () => {
    const doc = drawing();
    const issues = (d: CadDocument) => runPreExportCheck(d).filter(isPreExportIssue).map(c => c.key);
    const hidden = run(doc, 'HIDEOBJECTS', '0', '3');
    expect(issues(hidden)).toContain('hidden');
    hidden.layers[0].visible = false;
    hidden.layers[1].frozen = true;
    expect(issues(hidden).filter(key => key === 'hidden')).toHaveLength(1);
    const restored = run(hidden, 'UNISOLATEOBJECTS');
    expect(runPreExportCheck(restored).find(c => c.key === 'hidden')!.count).toBeGreaterThan(0);
    expect(issues(restored)).not.toContain('hidden');
  });

  it.each(['ISOLATEOBJECTS', 'HIDEOBJECTS'])('picks on the canvas before applying %s', command => {
    const doc = drawing();
    const start = startCommand(command, doc, new Set());
    expect(start.nextState?.mode).toBe('SELECT');
    expect(start.docPatch).toBeUndefined();
    const empty = handleCommandInput(start.nextState!, '', doc, null, 0.1);
    expect(empty.docPatch).toBeUndefined();
    const pick = handleCommandPoint(start.nextState!, { x: 50, y: 0 }, doc, 0.1);
    expect(pick.nextState?.entityIds).toEqual(['0']);
    expect(pick.docPatch).toBeUndefined();
    const finish = handleCommandInput(pick.nextState!, 'DONE', doc, null, 0.1);
    expect(finish.nextState).toBeNull();
    expect(finish.pushUndo).toBe(true);
    expect(finish.docPatch!(doc)).toEqual(run(doc, command, '0'));
  });

  it('explains only affected layers and counts overlapping visibility reasons once', () => {
    const doc = drawing();
    doc.layers.push({ ...doc.layers[0], name: 'DEFPOINTS', printable: false });
    const check = (d: CadDocument) => runPreExportCheck(d).find(c => c.key === 'hidden')!;
    expect(check(doc).count).toBe(0);
    const hidden = run(doc, 'HIDEOBJECTS', '0');
    expect(check(hidden).explanation).not.toContain('DEFPOINTS');
    expect(check(hidden).explanation).toContain('Show All');
    hidden.layers[0].visible = false;
    hidden.layers[1].frozen = true;
    const mixed = check(hidden);
    expect(mixed.count).toBe(8);
    expect(mixed.entityIds.filter(id => id === '0')).toHaveLength(1);
    expect(mixed.explanation).toContain('Show All');
    expect(mixed.explanation).toContain(`"${doc.layers[0].name}"`);
    expect(mixed.explanation).toContain(`"${doc.layers[1].name}"`);
    expect(mixed.explanation).not.toContain('DEFPOINTS');
  });

  it.each([['ISOLATEOBJECTS', 10], ['HIDEOBJECTS', 1]] as const)(
    'reflects %s after reopening and clears after Show All', (command, count) => {
      const saved = serializeProject(run(drawing(), command, '0'));
      const reopened = deserializeProject(saved);
      expect(reopened.entities).toHaveLength(11);
      expect(status(reopened)).toContain(`Skjulte objekter ${count}<`);
      expect(status(reopened)).toContain('>Vis alle</button>');
      const restored = run(reopened, 'UNISOLATEOBJECTS');
      expect(status(deserializeProject(serializeProject(restored)))).toBe('');
    },
  );

  it('counts explicit flags once, independently of off, frozen and non-printing layers', () => {
    const doc = drawing();
    doc.layers[1].visible = false;
    doc.layers[2].frozen = true;
    doc.currentLayer = doc.layers[3].name;
    expect(status(doc)).not.toContain('Vis alle');
    const mixed = run(run(doc, 'HIDEOBJECTS', '0', '1'), 'HIDEOBJECTS', '1', '2');
    expect(status(mixed)).toContain('Skjulte objekter 3<');
    const restored = run(mixed, 'UNISOLATEOBJECTS');
    expect(restored.currentLayer).toBe(doc.currentLayer);
    expect(restored.layers).toBe(doc.layers);
    expect(restored.entities.filter(e => isEntityVisible(e, restored))).toHaveLength(4);
    expect(status(restored)).toContain('Slukkede lag 1<');
    expect(status(restored)).toContain('Frosne lag 1<');
    expect(status(restored)).not.toMatch(/Skjulte objekter|Vis alle/);
  });

  it('keeps both layer flags when a layer is off and frozen at the same time', () => {
    const doc = drawing();
    doc.layers[1].visible = false;
    doc.layers[1].frozen = true;
    const restored = run(run(doc, 'HIDEOBJECTS', '1'), 'UNISOLATEOBJECTS');
    expect(status(restored)).toContain('Slukkede lag 1<');
    expect(status(restored)).toContain('Frosne lag 1<');
    expect(isEntityVisible(restored.entities[1], restored)).toBe(false);
  });

  it('follows replaced document snapshots and respects the paper space command guard', () => {
    const original = drawing();
    const isolated = run(original, 'ISOLATEOBJECTS', '0');
    const allHidden = run(isolated, 'HIDEOBJECTS', '0');
    const shown = run(allHidden, 'UNISOLATEOBJECTS');
    expect([original, isolated, allHidden, shown, allHidden, shown, isolated, original]
      .map(doc => Number(status(doc).match(/Skjulte objekter (\d+)/)?.[1] ?? 0)))
      .toEqual([0, 10, 11, 0, 11, 0, 10, 0]);
    const layout = status({ ...isolated, activeSpace: 'layout' });
    expect(layout).toContain('Skjulte objekter 10<');
    expect(layout).toContain('→ Vis alle');
    expect(layout).not.toContain('<button');
  });
});
