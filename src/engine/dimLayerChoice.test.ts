import { describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, type CadDocument, type CadEntity, type Layer } from '@core/index';
import { autoDimensionDocument } from '@core/partDimensions';
import { moveToLayer, newDimensionIdsOnLayer, pickDimLayer, shouldShowDimLayerOutcome } from '@core/annotationLayer';
import { parseDxf } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { parseDwg } from '@dwg/reader';
import { writeDwgR2000WithReport } from '@dwg/r2000Writer';
import { deserializeProject, serializeProject } from '@export/index';
import { runCadScript } from '@scripting/index';
import { AgentSessionManager, executeAgentTool } from '../libs/agent';
import {
  handleCommandInput, handleCommandPoint, startCommand, type ActiveCommandState, type CommandActionResult,
} from './commandRunner';

/**
 * maal-paa-valgt-lag-01 (K6): a new dimension goes on the layer the user chose for it. Facit: one layer per print
 * scale (MAAL2 with the existing dimensions, MAAL10 new and current). Before, every new dimension went on MAAL2.
 */
const layer = (name: string, extra: Partial<Layer> = {}): Layer =>
  ({ name, color: '#ffffff', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true, ...extra });

function drawing(current: string, opts: { dimsOn10?: number; extraLayers?: Layer[] } = {}): CadDocument {
  const doc = createBlankDocument('Facit', 'mm');
  doc.layers.push(layer('GEO'), layer('MAAL2'), layer('MAAL10'), ...(opts.extraLayers ?? []));
  const b = (l: string) => ({ ...makeBaseProps(doc), layer: l });
  doc.entities.push(
    { ...b('GEO'), id: 'l1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } } as CadEntity,
    { ...b('GEO'), id: 'l2', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 0, y: 100 } } as CadEntity,
    { ...b('GEO'), id: 'c', type: 'circle', center: { x: 200, y: 50 }, radius: 10 } as CadEntity,
  );
  for (let i = 0; i < 3; i++) {
    doc.entities.push({ ...b('MAAL2'), id: `d2${i}`, type: 'dimension', dimType: 'linear', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 }, textPos: { x: 50, y: 20 + i * 10 } } as CadEntity);
  }
  for (let i = 0; i < (opts.dimsOn10 ?? 0); i++) {
    doc.entities.push({ ...b('MAAL10'), id: `d10${i}`, type: 'dimension', dimType: 'linear', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 }, textPos: { x: 50, y: -20 - i * 10 } } as CadEntity);
  }
  doc.currentLayer = current;
  return doc;
}

function run(doc: CadDocument, name: string, steps: Array<{ p?: { x: number; y: number }; t?: string }>) {
  let r: CommandActionResult = startCommand(name, doc, new Set());
  let state: ActiveCommandState | null | undefined = r.nextState;
  const logs: string[] = [...(r.logs ?? [])];
  let d = doc;
  let last: CommandActionResult = r;
  for (const s of steps) {
    if (!state) break;
    r = s.p ? handleCommandPoint(state, s.p, d, 2) : handleCommandInput(state, s.t ?? '', d, null, 2);
    logs.push(...(r.logs ?? []));
    if (r.docPatch) { d = r.docPatch(d); last = r; }
    state = r.nextState;
  }
  const added = d.entities.filter((e) => !doc.entities.some((o) => o.id === e.id));
  return { layers: added.map((e) => e.layer), logs, outcome: last.outcome, doc: d };
}

const COMMANDS: Array<[string, Array<{ p?: { x: number; y: number }; t?: string }>]> = [
  ['DIMLINEAR', [{ p: { x: 0, y: 0 } }, { p: { x: 100, y: 0 } }, { p: { x: 50, y: -30 } }]],
  ['DIMRADIUS', [{ p: { x: 210, y: 50 } }, { p: { x: 230, y: 70 } }]],
  ['DIMANGULAR', [{ p: { x: 0, y: 0 } }, { p: { x: 50, y: 0 } }, { p: { x: 0, y: 50 } }, { p: { x: 30, y: 30 } }]],
  ['LEADER', [{ p: { x: 100, y: 100 } }, { p: { x: 130, y: 130 } }, { t: '' }, { t: 'NOTE' }]],
];

const autoLayers = (doc: CadDocument) =>
  [...new Set(autoDimensionDocument(doc, {}).doc.entities.filter((e) => e.type === 'dimension' && !doc.entities.some((o) => o.id === e.id)).map((e) => e.layer))];

describe('a new dimension goes on the layer the user chose (maal-paa-valgt-lag-01)', () => {
  it('K6: with a new, empty MAAL10 current, every dimension command and SMARTDIM use MAAL10, not MAAL2', () => {
    const doc = drawing('MAAL10');
    for (const [cmd, steps] of COMMANDS) {
      const r = run(doc, cmd, steps);
      expect(r.layers, cmd).toEqual(['MAAL10']);
      expect(r.logs.some((l) => l.includes('Placed on layer')), cmd).toBe(false);
      expect(r.outcome?.dimLayerMove, cmd).toBeUndefined();
    }
    expect(autoLayers(doc)).toEqual(['MAAL10']);
  });

  it('a current layer that already holds dimensions keeps them, even when another layer holds more', () => {
    const doc = drawing('MAAL10', { dimsOn10: 1 });
    expect(run(doc, 'DIMLINEAR', COMMANDS[0][1]).layers).toEqual(['MAAL10']);
  });

  it('a current layer named for dimensions is used even with geometry on it', () => {
    const doc = drawing('MÅL-HJÆLP', { extraLayers: [layer('MÅL-HJÆLP')] });
    doc.entities.push({ ...makeBaseProps(doc), layer: 'MÅL-HJÆLP', id: 'h', type: 'line', p1: { x: 0, y: -5 }, p2: { x: 0, y: -50 } } as CadEntity);
    expect(run(doc, 'DIMLINEAR', COMMANDS[0][1]).layers).toEqual(['MÅL-HJÆLP']);
  });

  it('on layer 0 or a drawing layer with geometry the help still puts the dimension on MAAL2, says so and offers the move', () => {
    for (const current of ['0', 'GEO']) {
      const doc = drawing(current);
      const r = run(doc, 'DIMLINEAR', COMMANDS[0][1]);
      expect(r.layers).toEqual(['MAAL2']);
      expect(r.logs).toContain(`DIMLINEAR: Placed on layer "MAAL2", where this drawing keeps its dimensions (current layer: "${current}").`);
      expect(r.outcome).toMatchObject({ cmd: 'DIMLINEAR', tone: 'info', dimLayerMove: { layer: 'MAAL2' } });
      expect(r.outcome?.summary).toBe(r.logs.find((l) => l.includes('Placed on layer')));
      // One click: exactly the new dimension moves to the current layer.
      const ids = newDimensionIdsOnLayer(doc, r.doc, 'MAAL2');
      expect(ids).toHaveLength(1);
      const moved = moveToLayer(r.doc, new Set(ids), current)!;
      expect(moved.moved).toBe(1);
      expect(moved.doc.entities.find((e) => e.id === ids[0])?.layer).toBe(current);
      expect(moved.doc.entities.filter((e) => e.layer === 'MAAL2')).toHaveLength(3);
    }
    // A new drawing still starts with its DIMENSIONS layer.
    const fresh = createBlankDocument('New', 'mm');
    fresh.entities.push({ ...makeBaseProps(fresh), type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } } as CadEntity);
    expect(run(fresh, 'DIMLINEAR', COMMANDS[0][1]).layers).toEqual(['DIMENSIONS']);
  });

  it('an empty CENTER or DEFPOINTS layer is not taken as the dimension layer', () => {
    for (const current of ['CENTER', 'DEFPOINTS']) expect(run(drawing(current), 'DIMLINEAR', COMMANDS[0][1]).layers).toEqual(['MAAL2']);
  });

  it('Dimension Styles: Current layer and a named layer win; an unusable choice falls back and says why', () => {
    const cur = drawing('GEO');
    cur.settings.dimLayer = '.';
    expect(run(cur, 'DIMRADIUS', COMMANDS[1][1]).layers).toEqual(['GEO']);

    const named = drawing('GEO');
    named.settings.dimLayer = 'maal10';
    const r = run(named, 'DIMANGULAR', COMMANDS[2][1]);
    expect(r.layers).toEqual(['MAAL10']);
    expect(r.logs).toContain('DIMANGULAR: Placed on layer "MAAL10", chosen for new dimensions in Dim Styles (current layer: "GEO").');
    expect(r.outcome?.dimLayerMove).toEqual({ layer: 'MAAL10' });
    expect(autoLayers(named)).toEqual(['MAAL10']);

    const frozen = drawing('MAAL10', { extraLayers: [layer('FROSSET', { frozen: true })] });
    frozen.settings.dimLayer = 'FROSSET';
    const f = run(frozen, 'DIMLINEAR', COMMANDS[0][1]);
    expect(f.layers).toEqual(['MAAL10']);
    expect(f.logs).toContain('DIMLINEAR: The layer "FROSSET" chosen for new dimensions is missing, hidden, frozen or locked. Placed on layer "MAAL10" (current layer: "MAAL10").');
    expect(f.outcome).toMatchObject({ tone: 'warn' });
    expect(f.outcome?.dimLayerMove).toBeUndefined();
    expect(pickDimLayer({ ...frozen, settings: { ...frozen.settings, dimLayer: 'GONE' } })).toMatchObject({ layer: 'MAAL10', unusableChoice: 'GONE' });
  });

  it('the choice is saved in the drawing and read and written as DIMLAYER in DXF and DWG; Automatic writes none', async () => {
    for (const value of ['MAAL10', '.']) {
      const doc = drawing('GEO');
      doc.settings.dimLayer = value;
      const dxf = writeDxf(doc);
      expect(dxf).toMatch(/\n\s*3\r?\nAcDbVariableDictionary\r?\n/);
      expect(dxf).toMatch(new RegExp(`\\n\\s*0\\r?\\nDICTIONARYVAR\\r?\\n[\\s\\S]*?\\n\\s*1\\r?\\n${value.replace('.', '\\.')}\\r?\\n`));
      expect(parseDxf(dxf, 'back').settings.dimLayer).toBe(value);
      const dwg = writeDwgR2000WithReport(doc);
      expect((await parseDwg(dwg.bytes, 'back.dwg')).doc.settings.dimLayer).toBe(value);
      expect(deserializeProject(serializeProject(doc)).settings.dimLayer).toBe(value);
    }
    const auto = drawing('GEO');
    expect(writeDxf(auto)).not.toContain('DICTIONARYVAR');
    expect(parseDxf(writeDxf(auto), 'auto').settings.dimLayer).toBeUndefined();
    expect((await parseDwg(writeDwgR2000WithReport(auto).bytes, 'auto.dwg')).doc.settings.dimLayer).toBeUndefined();
  });

  it('a DXF with a picture and DIMLAYER keeps both in the root dictionary, with unique handles', () => {
    const doc = drawing('GEO');
    doc.settings.dimLayer = 'MAAL10';
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACgAAAAUCAIAAABwJOjsAAAAL0lEQVR42mO4syWKbCRHAWIYtXjU4lGLRy0m32KbKLKRHAVo1OJRi0ctHrWYbAQAu1EXHQF3KLYAAAAASUVORK5CYII=';
    doc.entities.push({ ...makeBaseProps(doc), id: 'img', type: 'image', layer: 'GEO', name: 'scan.png', position: { x: 300, y: 0 },
      width: 100, height: 50, rotation: 0, opacity: 1, dataUrl: png } as CadEntity);
    const dxf = writeDxf(doc);
    const lines = dxf.split(/\r?\n/).map((s) => s.trim());
    const pairs: [string, string][] = [];
    for (let i = 0; i + 1 < lines.length; i += 2) pairs.push([lines[i], lines[i + 1]]);
    const objects = pairs.findIndex(([c, v]) => c === '2' && v === 'OBJECTS');
    const rootEnd = pairs.findIndex(([c], i) => i > objects + 1 && c === '0');
    const rootKeys = pairs.slice(objects + 2, rootEnd).filter(([c]) => c === '3').map(([, v]) => v);
    expect(rootKeys).toEqual(expect.arrayContaining(['ACAD_GROUP', 'ACAD_LAYOUT', 'AcDbVariableDictionary', 'ACAD_IMAGE_DICT']));
    const handles = pairs.filter(([c, v]) => c === '5' && v !== '').map(([, v]) => v); // DIMSTYLE has an empty 5 (DIMBLK)
    expect(new Set(handles).size).toBe(handles.length);
    expect(dxf).toMatch(/\n\s*0\r?\nIMAGEDEF\r?\n/);
    const back = parseDxf(dxf, 'both.dxf');
    expect(back.settings.dimLayer).toBe('MAAL10');
    expect(back.entities.filter((e) => e.type === 'image').map((e) => (e as { file?: string }).file)).toEqual(['scan.png']);
  });

  it('a DWG keeps its current layer, so the rule sees the layer the drawing was left on', async () => {
    const back = (await parseDwg(writeDwgR2000WithReport(drawing('MAAL10')).bytes, 'k6.dwg')).doc;
    expect(back.currentLayer).toBe('MAAL10');
    expect(run(back, 'DIMLINEAR', COMMANDS[0][1]).layers).toEqual(['MAAL10']);
  });

  it('existing dimensions are not changed by opening, choosing or saving', () => {
    const doc = drawing('MAAL10', { dimsOn10: 1 });
    doc.settings.dimLayer = 'MAAL10';
    const back = parseDxf(writeDxf(doc), 'same');
    const layersOf = (d: CadDocument) => d.entities.filter((e) => e.type === 'dimension').map((e) => e.layer).sort();
    expect(layersOf(back)).toEqual(layersOf(doc));
  });

  it('scripts and the AI follow the same rule, and the answer names the layer', async () => {
    const script = runCadScript('DIMLINEAR 0,0 100,0 50,-30', drawing('MAAL10'));
    expect(script.error).toBeFalsy();
    expect(script.doc.entities.filter((e) => e.type === 'dimension' && e.layer === 'MAAL10')).toHaveLength(1);

    const geo = runCadScript('DIMLINEAR 0,0 100,0 50,-30', drawing('GEO'));
    expect(geo.logs).toContain('DIMLINEAR: Placed on layer "MAAL2", where this drawing keeps its dimensions (current layer: "GEO").');

    const mgr = new AgentSessionManager();
    mgr.setSessionDocument(undefined, drawing('MAAL10'));
    const added = await executeAgentTool(mgr, 'cad_add_entities', {
      entities: [{ type: 'dimension', dimType: 'linear', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 }, textPos: { x: 50, y: -30 } }],
    });
    expect(added.ok).toBe(true);
    expect(added.summary).toContain('Dimensions on layer "MAAL10" (current layer: "MAAL10").');
    expect(mgr.getDocument().entities.filter((e) => e.type === 'dimension' && e.layer === 'MAAL10')).toHaveLength(1);

    mgr.setSessionDocument(undefined, drawing('GEO'));
    const onGeo = await executeAgentTool(mgr, 'cad_add_entities', {
      entities: [{ type: 'dimension', dimType: 'linear', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 }, textPos: { x: 50, y: -30 } }],
    });
    expect(onGeo.summary).toContain('Dimensions on layer "MAAL2" (current layer: "GEO").');
  });
});

describe('result bar for a dimension on another layer', () => {
  it('refreshes a visible layer notice for the next dimension but does not reopen a dismissed one', () => {
    const shown = new Set<string>();
    const note = { cmd: 'DIMDIAMETER', summary: 'x', tone: 'info' as const, dimLayerMove: { layer: 'DIMENSIONS' } };
    expect(shouldShowDimLayerOutcome(shown, '0', note)).toBe(true);
    const radius = { ...note, cmd: 'DIMRADIUS' };
    expect(shouldShowDimLayerOutcome(shown, '0', radius, true)).toBe(true);
    expect(shouldShowDimLayerOutcome(shown, '0', radius, false)).toBe(false);
  });

  it('shows once per current → dimension layer pair and always for a warning', () => {
    const shown = new Set<string>();
    const note = (layerName: string) => ({ cmd: 'DIMLINEAR', summary: 'x', tone: 'info' as const, dimLayerMove: { layer: layerName } });
    expect(shouldShowDimLayerOutcome(shown, '0', note('DIMENSIONS'))).toBe(true);
    expect(shouldShowDimLayerOutcome(shown, '0', note('DIMENSIONS'))).toBe(false);
    expect(shouldShowDimLayerOutcome(shown, '0', note('dimensions'))).toBe(false);
    expect(shouldShowDimLayerOutcome(shown, 'GEO', note('DIMENSIONS'))).toBe(true);
    expect(shouldShowDimLayerOutcome(shown, 'GEO', note('MAAL2'))).toBe(true);
    const warn = { cmd: 'DIMLINEAR', summary: 'x', tone: 'warn' as const, dimLayerMove: { layer: 'MAAL2' } };
    expect(shouldShowDimLayerOutcome(shown, 'GEO', warn)).toBe(true);
    expect(shouldShowDimLayerOutcome(shown, 'GEO', warn)).toBe(true);
  });
});
