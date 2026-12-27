import { beforeAll, describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  loadAppLanguage,
  SUPPORTED_APP_LANGUAGES,
  type CadDocument,
  type Layer,
} from '@core/index';
import { commandHistoryLine } from '@core/commandDisplay';
import { AgentSessionManager, executeAgentTool } from '@agent/index';
import { runAutoLisp } from '@scripting/index';
import { handleCommandInput, startCommand, type CommandActionResult } from './commandRunner';

/**
 * nyt-lag-aktuelt-01 (UX finde-ux-20261224-1447 K4). Creating a layer keeps the current layer, as in other 2D CAD:
 * -LAYER New, scripts, LISP and the AI add a layer without drawing on it. Only Make, which asks for a layer to draw
 * on, makes it current, and its history line says both. A frozen layer that becomes current is thawed on every path.
 */

beforeAll(async () => {
  await Promise.all(SUPPORTED_APP_LANGUAGES.filter((l) => l !== 'en').map((l) => loadAppLanguage(l)));
});

const layer = (name: string, extra: Partial<Layer> = {}): Layer => ({
  name, color: '#e6edf3', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true, ...extra,
});

function drawing(): CadDocument {
  const doc = createBlankDocument('Laser', 'mm');
  doc.layers = [layer('0'), layer('SCHNITT'), layer('GRAVUR', { frozen: true })];
  doc.currentLayer = 'SCHNITT';
  return doc;
}

function run(name: string, doc: CadDocument, answers: string[]): { doc: CadDocument; logs: string[]; last: CommandActionResult } {
  let res = startCommand(name, doc, new Set());
  const logs = [...(res.logs ?? [])];
  for (const a of answers) {
    expect(res.nextState, `waiting for "${a}"`).not.toBeNull();
    res = handleCommandInput(res.nextState!, a, doc, null, 1);
    logs.push(...(res.logs ?? []));
    if (res.docPatch) doc = res.docPatch(doc);
  }
  return { doc, logs, last: res };
}

describe('-LAYER New, Make and Set', () => {
  it('New adds the layer and keeps the current layer', () => {
    const { doc, logs } = run('-LAYER', drawing(), ['N', 'KONTUR']);
    expect(doc.layers.map((l) => l.name)).toContain('KONTUR');
    expect(doc.currentLayer).toBe('SCHNITT');
    expect(logs).toContain('-LAYER: Created layer(s) KONTUR.');
  });

  it('Make creates the layer, makes it current and says both, in every language', () => {
    const { doc, logs, last } = run('-LAYER', drawing(), ['M', 'KONTUR']);
    expect(doc.currentLayer).toBe('KONTUR');
    expect(last.pushUndo).toBe(true);
    const line = '-LAYER: Created layer "KONTUR" and made it current.';
    expect(logs).toContain(line);
    for (const lang of SUPPORTED_APP_LANGUAGES.filter((l) => l !== 'en')) {
      const shown = commandHistoryLine(line, lang);
      expect(shown, lang).not.toContain('made it current');
      expect(shown, lang).toContain('"KONTUR"');
    }
  });

  it('Make on an existing layer only makes it current and thaws it', () => {
    const { doc, logs } = run('-LAYER', drawing(), ['M', 'gravur']);
    expect(doc.layers).toHaveLength(3);
    expect(doc.currentLayer).toBe('GRAVUR');
    expect(doc.layers.find((l) => l.name === 'GRAVUR')?.frozen).toBe(false);
    expect(logs).toContain('-LAYER: Active layer set to "GRAVUR".');
  });

  it('Set makes an existing layer current and creates nothing', () => {
    const { doc } = run('-LAYER', drawing(), ['S', '0']);
    expect(doc.currentLayer).toBe('0');
    expect(doc.layers).toHaveLength(3);
  });
});

describe('Scripts, LISP and the AI', () => {
  it('a script -LAYER New keeps the current layer', () => {
    const r = runAutoLisp('(command "-LAYER" "N" "KONTUR" "")', drawing());
    expect(r.error).toBeUndefined();
    expect(r.doc.layers.map((l) => l.name)).toContain('KONTUR');
    expect(r.doc.currentLayer).toBe('SCHNITT');
  });

  it('LISP entmake of a LAYER record keeps the current layer', () => {
    const r = runAutoLisp('(entmake (list (cons 0 "LAYER") (cons 2 "KONTUR") (cons 70 0) (cons 62 1) (cons 6 "CONTINUOUS")))', drawing());
    expect(r.error).toBeUndefined();
    expect(r.doc.layers.map((l) => l.name)).toContain('KONTUR');
    expect(r.doc.currentLayer).toBe('SCHNITT');
  });

  it('LISP (setvar "CLAYER") thaws a frozen layer like -LAYER Set', () => {
    const r = runAutoLisp('(setvar "CLAYER" "GRAVUR")', drawing());
    expect(r.error).toBeUndefined();
    expect(r.doc.currentLayer).toBe('GRAVUR');
    expect(r.doc.layers.find((l) => l.name === 'GRAVUR')?.frozen).toBe(false);
  });

  it('the AI adds a layer without making it current and says which layer stays current', async () => {
    const mgr = new AgentSessionManager();
    await executeAgentTool(mgr, 'cad_new_drawing', { name: 'Laser', units: 'mm', template: 'blank' });
    const before = mgr.getDocument().currentLayer;
    const res = await executeAgentTool(mgr, 'cad_manage_layers_blocks', { action: 'add_layer', layerName: 'KONTUR' });
    expect(res.ok).toBe(true);
    expect(mgr.getDocument().currentLayer).toBe(before);
    expect(res.summary).toContain(`Current layer stays "${before}"`);
  });

  it('the AI thaws a frozen layer it makes current', async () => {
    const mgr = new AgentSessionManager();
    await executeAgentTool(mgr, 'cad_new_drawing', { name: 'Laser', units: 'mm', template: 'blank' });
    await executeAgentTool(mgr, 'cad_manage_layers_blocks', { action: 'add_layer', layerName: 'GRAVUR', frozen: true });
    const res = await executeAgentTool(mgr, 'cad_manage_layers_blocks', { action: 'set_current_layer', layerName: 'GRAVUR' });
    expect(res.ok).toBe(true);
    expect(mgr.getDocument().currentLayer).toBe('GRAVUR');
    expect(mgr.getDocument().layers.find((l) => l.name === 'GRAVUR')?.frozen).toBe(false);
  });
});

describe('Layer Manager history lines', () => {
  it('deleting the current layer says that 0 is current now, in every language', () => {
    const line = 'Deleted layer "GRAVUR" (all entities moved to layer 0). Current layer is now 0.';
    for (const lang of SUPPORTED_APP_LANGUAGES.filter((l) => l !== 'en')) {
      const shown = commandHistoryLine(line, lang);
      expect(shown, lang).not.toContain('Current layer is now');
      expect(shown, lang).toContain('"GRAVUR"');
    }
  });
});
