import { describe, expect, it } from 'vitest';
import { createBlankDocument } from '@core/index';
import { runCadLisp, runCadScript } from '@scripting/index';
import { AgentSessionManager, executeAgentTool } from './index';

/** Krav 1 (blok-navn-store-bogstaver-01): names keep their spelling from the command line, scripts, LISP and AI tools. */
describe('names keep the letters they were typed with, from every entry point (F6)', () => {
  it('command line / script: -LAYER New and Make', () => {
    const res = runCadScript('-LAYER\nN\nWalls\n\n-LAYER\nM\nSäkring\n\n', createBlankDocument('S', 'mm'));
    const names = res.doc.layers.map((l) => l.name);
    expect(names).toContain('Walls');
    expect(names).toContain('Säkring');
    expect(names).not.toContain('WALLS');
    expect(res.doc.currentLayer).toBe('Säkring');
  });

  it('LISP entmake LAYER', () => {
    const res = runCadLisp('(entmake (list (cons 0 "LAYER") (cons 2 "Dør og vindue") (cons 70 0) (cons 62 1)))', createBlankDocument('L', 'mm'));
    expect(res.doc.layers.map((l) => l.name)).toContain('Dør og vindue');
  });

  it('AI tools: add_layer and create_block keep the spelling and reuse a name in another letter case', async () => {
    const mgr = new AgentSessionManager();
    expect((await executeAgentTool(mgr, 'cad_new_drawing', { name: 'A', units: 'mm', template: 'blank' })).ok).toBe(true);
    expect((await executeAgentTool(mgr, 'cad_manage_layers_blocks', { action: 'add_layer', layerName: 'Walls' })).ok).toBe(true);
    const added = await executeAgentTool(mgr, 'cad_add_entities', {
      entities: [{ type: 'line', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 }, layer: 'walls' }],
    });
    expect(added.ok).toBe(true);
    const id = mgr.getDocument().entities.at(-1)!.id;
    const made = await executeAgentTool(mgr, 'cad_manage_layers_blocks', { action: 'create_block', blockName: 'Manometr', entityIds: [id] });
    expect(made.ok).toBe(true);
    const doc = mgr.getDocument();
    expect(doc.layers.map((l) => l.name)).toContain('Walls');
    expect(doc.layers.filter((l) => l.name.toLowerCase() === 'walls')).toHaveLength(1);
    expect(Object.keys(doc.blocks)).toContain('Manometr');
    const again = await executeAgentTool(mgr, 'cad_manage_layers_blocks', { action: 'create_block', blockName: 'MANOMETR', entityIds: [id] });
    expect(again.ok).toBe(false);
    expect(again.error).toMatch(/"Manometr" already exists/);
  });
});
