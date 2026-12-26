import { describe, expect, it } from 'vitest';
import {
  AGENT_TOOLS,
  DESKTOP_AGENT_TOOLS,
  DESKTOP_MCP_TOOLS,
  AgentSessionManager,
  executeAgentTool,
  extractEndpointOrigin,
  getDefaultAiSettings,
  runAiAssistantTurn,
  sanitizeTextForSpeech,
  toOpenAiTools,
  transcribeAudioViaWhisperEndpoint,
  validateEndpointBaseUrl,
  validateLoopbackBridgeUrl,
} from './index';
import { deserializeProject, exportDocumentToSvg, serializeProject } from '@export/index';
import { createBlankDocument } from '@core/index';
import { runCadLisp, runCadScript } from '@scripting/index';
import { createMcpDispatcher } from '../../../mcp-server/protocol';

describe('Free2dCad Agent-API (14 Tools & Hardened Invariants)', () => {
  it('exposes all 14 tool schemas cleanly for both MCP and OpenAI formats', () => {
    expect(AGENT_TOOLS).toHaveLength(14);
    // The desktop agent window adds its own tools; the built-in AI chat and Node server keep the 14.
    expect(DESKTOP_MCP_TOOLS).toHaveLength(14 + DESKTOP_AGENT_TOOLS.length);
    expect(new Set(DESKTOP_MCP_TOOLS.map((t) => t.name)).size).toBe(DESKTOP_MCP_TOOLS.length);
    const openAi = toOpenAiTools();
    expect(openAi).toHaveLength(14);
    const names = new Set(AGENT_TOOLS.map((t) => t.name));
    expect(names.has('cad_new_drawing')).toBe(true);
    expect(names.has('cad_render_preview')).toBe(true);
    expect(names.has('cad_get_ui_context')).toBe(true);
  });

  it('creates drawings, enforces template units, locked layers, deep block/layer refs, cycles, and undo/redo', async () => {
    const mgr = new AgentSessionManager();

    // Named metric templates reject incompatible explicit units
    const badTplUnits = await executeAgentTool(mgr, 'cad_new_drawing', {
      template: 'flange',
      units: 'in',
    });
    expect(badTplUnits.ok).toBe(false);

    const badTpl = await executeAgentTool(mgr, 'cad_new_drawing', { template: 'invalid_tpl' });
    expect(badTpl.ok).toBe(false);

    const created = await executeAgentTool(mgr, 'cad_new_drawing', {
      name: 'Bracket_Test',
      units: 'mm',
      template: 'blank',
    });
    expect(created.ok).toBe(true);
    expect(created.mutated).toBe(true);

    const addLayer = await executeAgentTool(mgr, 'cad_manage_layers_blocks', {
      action: 'add_layer',
      layerName: 'PARTS',
      color: '#38bdf8',
      linetype: 'CONTINUOUS',
    });
    expect(addLayer.ok).toBe(true);

    // Reject prototype pollution layer / block names
    const badLayer = await executeAgentTool(mgr, 'cad_manage_layers_blocks', {
      action: 'add_layer',
      layerName: '__proto__',
    });
    expect(badLayer.ok).toBe(false);

    // Case-insensitive autoCreateLayers reuses existing PARTS instead of creating duplicate 'parts'
    const ciAdd = await executeAgentTool(mgr, 'cad_add_entities', {
      autoCreateLayers: true,
      entities: [{ type: 'line', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 }, layer: 'parts' }],
    });
    expect(ciAdd.ok).toBe(true);
    expect(mgr.getDocument().layers.filter((l) => l.name.toLowerCase() === 'parts')).toHaveLength(1);
    await executeAgentTool(mgr, 'cad_undo_redo', { action: 'undo', steps: 1 });

    // Atomic rollback if any entity in batch is invalid (or degenerate)
    const badBatch = await executeAgentTool(mgr, 'cad_add_entities', {
      entities: [
        { type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 }, layer: 'PARTS' },
        { type: 'circle', center: { x: 50, y: 50 }, radius: -5, layer: 'PARTS' },
      ],
    });
    expect(badBatch.ok).toBe(false);
    expect(mgr.getDocument().entities).toHaveLength(0);

    const degenPoly = await executeAgentTool(mgr, 'cad_add_entities', {
      entities: [{ type: 'polyline', vertices: [{ x: 5, y: 5 }, { x: 5, y: 5 }], closed: false }],
    });
    expect(degenPoly.ok).toBe(false);

    // Valid batch with multiple 2D entity types
    const added = await executeAgentTool(mgr, 'cad_add_entities', {
      entities: [
        { type: 'rect', x: 0, y: 0, width: 200, height: 100, layer: 'PARTS' },
        { type: 'circle', center: { x: 50, y: 50 }, radius: 15, layer: 'PARTS' },
        { type: 'line', p1: { x: 0, y: 50 }, p2: { x: 200, y: 50 }, layer: 'CENTER' },
        { type: 'arc', center: { x: 150, y: 50 }, radius: 20, startAngleDeg: 0, endAngleDeg: 180, layer: 'PARTS' },
        { type: 'text', position: { x: 100, y: 115 }, text: 'PLATE A', height: 10, align: 'center', layer: 'TEXT' },
        {
          type: 'dimension',
          dimType: 'linear',
          p1: { x: 0, y: 0 },
          p2: { x: 200, y: 0 },
          textPos: { x: 100, y: -25 },
          linearDir: 'horizontal',
          layer: 'DIMENSIONS',
        },
      ],
    });
    expect(added.ok).toBe(true);
    const addedIds = (added.data?.addedIds as string[]) ?? [];
    expect(addedIds).toHaveLength(6);

    // No-op explode on a line returns mutated: false
    const noopExplode = await executeAgentTool(mgr, 'cad_modify_entities', {
      ids: [addedIds[2]],
      action: 'explode',
    });
    expect(noopExplode.ok).toBe(true);
    expect(noopExplode.mutated).toBe(false);

    // Unknown set_properties key is rejected
    const badProp = await executeAgentTool(mgr, 'cad_modify_entities', {
      ids: [addedIds[2]],
      action: 'set_properties',
      properties: { bogusKey: 123 },
    });
    expect(badProp.ok).toBe(false);

    // Move copy of circle
    const copied = await executeAgentTool(mgr, 'cad_modify_entities', {
      ids: [addedIds[1]],
      action: 'move',
      dx: 100,
      dy: 0,
      copy: true,
    });
    expect(copied.ok).toBe(true);
    expect((copied.data?.createdIds as string[]).length).toBe(1);
    expect(mgr.getDocument().entities).toHaveLength(7);

    // Lock PARTS layer: blocks add, delete, create_block(removeOriginals=true), AND LISP entdel!
    await executeAgentTool(mgr, 'cad_manage_layers_blocks', {
      action: 'update_layer',
      layerName: 'PARTS',
      locked: true,
    });
    const blockedAdd = await executeAgentTool(mgr, 'cad_add_entities', {
      entities: [{ type: 'point', position: { x: 1, y: 1 }, layer: 'PARTS' }],
    });
    expect(blockedAdd.ok).toBe(false);
    expect(blockedAdd.error).toMatch(/locked/i);

    const blockedDel = await executeAgentTool(mgr, 'cad_modify_entities', {
      ids: [addedIds[0]],
      action: 'delete',
    });
    expect(blockedDel.ok).toBe(false);

    const blockedBlkRemove = await executeAgentTool(mgr, 'cad_manage_layers_blocks', {
      action: 'create_block',
      blockName: 'LOCKED_BLK',
      entityIds: [addedIds[0]],
      removeOriginals: true,
    });
    expect(blockedBlkRemove.ok).toBe(false);
    expect(blockedBlkRemove.error).toMatch(/locked/i);

    const lispDelLocked = runCadLisp(`(entdel "${addedIds[0]}")`, mgr.getDocument());
    expect(lispDelLocked.doc.entities.some((e) => e.id === addedIds[0])).toBe(true);

    // Unlock PARTS, create nested blocks CHILD -> PARENT, test deep reference protection & transitive cycle detection!
    await executeAgentTool(mgr, 'cad_manage_layers_blocks', {
      action: 'update_layer',
      layerName: 'PARTS',
      locked: false,
    });
    await executeAgentTool(mgr, 'cad_manage_layers_blocks', {
      action: 'add_layer',
      layerName: 'STAMP',
    });
    const stampRect = await executeAgentTool(mgr, 'cad_add_entities', {
      entities: [{ type: 'rect', x: 0, y: 0, width: 10, height: 10, layer: 'STAMP' }],
    });
    const stampId = (stampRect.data?.addedIds as string[])[0];

    const mkChild = await executeAgentTool(mgr, 'cad_manage_layers_blocks', {
      action: 'create_block',
      blockName: 'CHILD',
      basePoint: { x: 0, y: 0 },
      entityIds: [stampId],
      removeOriginals: true,
    });
    expect(mkChild.ok).toBe(true);
    const childInsertId = String(mkChild.data?.insertId);

    // Layer STAMP is still referenced inside block CHILD -> delete_layer MUST refuse!
    const delStampLayer = await executeAgentTool(mgr, 'cad_manage_layers_blocks', {
      action: 'delete_layer',
      layerName: 'STAMP',
    });
    expect(delStampLayer.ok).toBe(false);

    const mkParent = await executeAgentTool(mgr, 'cad_manage_layers_blocks', {
      action: 'create_block',
      blockName: 'PARENT',
      basePoint: { x: 0, y: 0 },
      entityIds: [childInsertId],
      removeOriginals: true,
    });
    expect(mkParent.ok).toBe(true);
    const parentInsertId = String(mkParent.data?.insertId);

    // Block CHILD is referenced inside PARENT -> delete_block MUST refuse!
    const delChildBlk = await executeAgentTool(mgr, 'cad_manage_layers_blocks', {
      action: 'delete_block',
      blockName: 'CHILD',
    });
    expect(delChildBlk.ok).toBe(false);

    // Redefining CHILD without overwrite=true fails; redefining with overwrite=true referencing PARENT creates cycle -> MUST refuse!
    const redefNoFlag = await executeAgentTool(mgr, 'cad_manage_layers_blocks', {
      action: 'create_block',
      blockName: 'CHILD',
      entityIds: [parentInsertId],
    });
    expect(redefNoFlag.ok).toBe(false);

    const cyclicRedef = await executeAgentTool(mgr, 'cad_manage_layers_blocks', {
      action: 'create_block',
      blockName: 'CHILD',
      entityIds: [parentInsertId],
      overwrite: true,
    });
    expect(cyclicRedef.ok).toBe(false);
    expect(cyclicRedef.error).toMatch(/circular/i);

    // Undo and redo
    const beforeUndoLen = mgr.getDocument().entities.length;
    const undoRes = await executeAgentTool(mgr, 'cad_undo_redo', { action: 'undo', steps: 1 });
    expect(undoRes.ok).toBe(true);
    const redoRes = await executeAgentTool(mgr, 'cad_undo_redo', { action: 'redo', steps: 1 });
    expect(redoRes.ok).toBe(true);
    expect(mgr.getDocument().entities.length).toBe(beforeUndoLen);
  });

  it('enforces maxSessions LRU eviction on all creation paths and rejects unknown read-only sessions', async () => {
    const mgr = new AgentSessionManager(undefined, { maxSessions: 4 });
    for (let i = 1; i <= 10; i++) {
      const res = await executeAgentTool(mgr, 'cad_new_drawing', { sessionId: `s${i}`, name: `D${i}` });
      expect(res.ok).toBe(true);
    }
    expect(mgr.listSessionIds().length).toBeLessThanOrEqual(4);

    // Read-only inspect on a non-existent session MUST fail cleanly instead of creating/evicting!
    const beforeIds = [...mgr.listSessionIds()];
    const miss = await executeAgentTool(mgr, 'cad_inspect_summary', { sessionId: 'does_not_exist' });
    expect(miss.ok).toBe(false);
    expect(mgr.listSessionIds()).toEqual(beforeIds);
  });

  it('reports the CAM dialog to unattended scripts and MCP without waiting or exporting', async () => {
    const mgr = new AgentSessionManager();
    await executeAgentTool(mgr, 'cad_new_drawing', { name: 'Plate' });
    for (const command of ['GCODEOUT', 'GCODE', 'CAM']) {
      const result = runCadScript(command, mgr.getDocument());
      expect(result.error).toMatch(/dialog/i);
      const reply = await executeAgentTool(mgr, 'cad_run_script', { script: command });
      expect(reply).toMatchObject({ ok: false, mutated: false, error: result.error });
    }
    const save = await executeAgentTool(mgr, 'cad_save_or_export', { format: 'nc' });
    expect(save.ok).toBe(false);
  });

  it('runs .scr scripts, CAD LISP with persistent env, spatial query, measurements, and QA checks', async () => {
    const mgr = new AgentSessionManager();
    await executeAgentTool(mgr, 'cad_new_drawing', { name: 'ScriptTest', units: 'mm' });

    const scr = await executeAgentTool(mgr, 'cad_run_script', {
      script: 'LINE 0,0 100,0 \nLINE 50,-50 50,50 \n',
    });
    expect(scr.ok).toBe(true);
    expect(mgr.getDocument().entities).toHaveLength(2);

    const ids = mgr.getDocument().entities.map((e) => e.id);
    const inter = await executeAgentTool(mgr, 'cad_measure_and_check', {
      mode: 'intersections',
      entityId1: ids[0],
      entityId2: ids[1],
    });
    expect(inter.ok).toBe(true);
    expect(inter.data?.count).toBe(1);
    expect((inter.data?.intersections as Array<{ x: number; y: number }>)[0]).toEqual({ x: 50, y: 0 });

    const l1 = await executeAgentTool(mgr, 'cad_run_lisp', { code: '(setq r 25)' });
    expect(l1.ok).toBe(true);
    const l2 = await executeAgentTool(mgr, 'cad_run_lisp', {
      code: '(command "CIRCLE" (list 50 0) r)',
    });
    expect(l2.ok).toBe(true);
    expect(mgr.getDocument().entities).toHaveLength(3);

    const q = await executeAgentTool(mgr, 'cad_query_entities', {
      type: 'circle',
      bbox: { minX: 20, minY: -30, maxX: 80, maxY: 30 },
    });
    expect(q.ok).toBe(true);
    expect(q.data?.totalMatched).toBe(1);

    const circleId = (q.data?.entities as Array<{ id: string }>)[0].id;
    const areaRes = await executeAgentTool(mgr, 'cad_measure_and_check', {
      mode: 'area',
      entityId: circleId,
    });
    expect(areaRes.ok).toBe(true);
    expect(Number(areaRes.data?.area)).toBeCloseTo(Math.PI * 25 * 25, 1);

    const auditRes = await executeAgentTool(mgr, 'cad_measure_and_check', { mode: 'audit', fix: false });
    expect(auditRes.ok).toBe(true);
    expect(auditRes.data?.errorsFound).toBe(0);

    const countRes = await executeAgentTool(mgr, 'cad_measure_and_check', { mode: 'count' });
    expect(countRes.ok).toBe(true);
    expect(countRes.data?.totalObjects).toBe(3);

    await executeAgentTool(mgr, 'cad_new_drawing', { sessionId: 'other', name: 'Other', units: 'mm' });
    const cmp = await executeAgentTool(mgr, 'cad_measure_and_check', {
      mode: 'compare',
      otherSessionId: 'other',
    });
    expect(cmp.ok).toBe(true);
    expect(cmp.data?.removedCount).toBe(3);
  });

  it('produces well-formed XML on `--` names, enforces SVG color/image XSS hygiene, and round-trips all 5 formats', async () => {
    const mgr = new AgentSessionManager();
    await executeAgentTool(mgr, 'cad_new_drawing', { name: 'Plate -- <A&B>', units: 'mm' });
    await executeAgentTool(mgr, 'cad_add_entities', {
      entities: [
        { type: 'rect', x: 0, y: 0, width: 120, height: 80 },
        { type: 'circle', center: { x: 60, y: 40 }, radius: 15 },
      ],
    });

    // Well-formed SVG: drawing name is in escaped <title>, NEVER raw inside <!-- ... -->
    const prev = await executeAgentTool(mgr, 'cad_render_preview', {
      width: 800,
      height: 500,
      theme: 'dark',
      showGrid: true,
      showAxes: true,
      showScaleBar: true,
      showEntityIds: true,
    });
    expect(prev.ok).toBe(true);
    const svg = String(prev.data?.svg ?? '');
    expect(svg).toContain('<title>Free2dCad Preview — Plate -- &lt;A&amp;B&gt; (mm)</title>');
    expect(svg).not.toMatch(/<!--[^>]*--[^>]*-->/);

    // Out-of-bounds crop reports 0 visible entities
    const outside = await executeAgentTool(mgr, 'cad_render_preview', {
      bbox: { minX: 5000, minY: 5000, maxX: 5100, maxY: 5100 },
    });
    expect(outside.ok).toBe(true);
    expect(outside.data?.visibleEntityCount).toBe(0);

    // NaN width rejected cleanly
    const nanPrev = await executeAgentTool(mgr, 'cad_render_preview', { width: Number.NaN });
    expect(nanPrev.ok).toBe(false);

    // Reject malicious .f2d color XSS & image SSRF URLs at deserialization AND neutralize in SVG exporter!
    const evilDoc = createBlankDocument('Evil', 'mm');
    evilDoc.entities.push({
      id: 'evil_1',
      type: 'line',
      layer: '0',
      color: 'red"/><script>alert(1)</script><g stroke="',
      linetype: 'BYLAYER',
      lineweight: -1,
      ltscale: 1,
      p1: { x: 0, y: 0 },
      p2: { x: 10, y: 0 },
    });
    expect(() => deserializeProject(serializeProject(evilDoc))).toThrow();
    const directSvg = exportDocumentToSvg(evilDoc, { theme: 'dark' });
    expect(directSvg).not.toContain('<script>');

    const ssrfDoc = createBlankDocument('Ssrf', 'mm');
    ssrfDoc.entities.push({
      id: 'img_ssrf',
      type: 'image',
      layer: '0',
      color: 'BYLAYER',
      linetype: 'BYLAYER',
      lineweight: -1,
      ltscale: 1,
      position: { x: 0, y: 0 },
      width: 50,
      height: 50,
      rotation: 0,
      opacity: 1,
      dataUrl: 'http://127.0.0.1:9999/ssrf',
      name: 'evil.png',
    });
    expect(() => deserializeProject(serializeProject(ssrfDoc))).toThrow();
    const ssrfSvg = exportDocumentToSvg(ssrfDoc, { theme: 'dark' });
    expect(ssrfSvg).not.toContain('http://127.0.0.1:9999');

    // Full 5-format round-trip
    for (const format of ['f2d', 'dxf', 'dwg', 'svg', 'pdf'] as const) {
      const exp = await executeAgentTool(mgr, 'cad_save_or_export', { format, returnInline: true });
      expect(exp.ok).toBe(true);
      expect(Number(exp.data?.bytes)).toBeGreaterThan(50);

      if (format === 'f2d' || format === 'dxf' || format === 'dwg' || format === 'pdf') {
        const reopened = await executeAgentTool(mgr, 'cad_open', {
          sessionId: `reopen_${format}`,
          content: exp.data?.content,
          encoding: exp.data?.encoding,
          format,
        });
        expect(reopened.ok).toBe(true);
        expect(mgr.getDocument(`reopen_${format}`).entities.length).toBeGreaterThan(0);
      }
    }
  });

  it('dispatches MCP JSON-RPC 2.0 single, batch, notification, protocolVersion, tools, resources, and prompts accurately', async () => {
    const mgr = new AgentSessionManager();
    const dispatch = createMcpDispatcher(mgr);

    // Unsupported protocolVersion falls back to default 2025-03-26 instead of echoing garbage
    const init = (await dispatch({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '9999-bogus' },
    })) as { result?: { protocolVersion: string; serverInfo: { name: string } } };
    expect(init.result?.serverInfo.name).toBe('free2dcad-mcp');
    expect(init.result?.protocolVersion).toBe('2025-03-26');

    // Notifications & id-less tools/call MUST return null and NOT execute side effects
    expect(await dispatch({ jsonrpc: '2.0', method: 'notifications/initialized' })).toBeNull();
    expect(
      await dispatch({
        jsonrpc: '2.0',
        method: 'tools/call',
        params: { name: 'cad_new_drawing', arguments: { template: 'flange' } },
      }),
    ).toBeNull();
    expect(mgr.getDocument().entities).toHaveLength(0);

    // JSON-RPC batch array
    const batch = (await dispatch([
      { jsonrpc: '2.0', id: 'b1', method: 'ping' },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 'b2', method: 'tools/list' },
    ])) as Array<{ id: string }>;
    expect(Array.isArray(batch)).toBe(true);
    expect(batch).toHaveLength(2);
    expect(batch[0].id).toBe('b1');
    expect(batch[1].id).toBe('b2');

    const callTool = (await dispatch({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'cad_new_drawing', arguments: { template: 'flange' } },
    })) as { result?: { isError: boolean } };
    expect(callTool.result?.isError).toBe(false);

    const readSvg = (await dispatch({
      jsonrpc: '2.0',
      id: 5,
      method: 'resources/read',
      params: { uri: 'free2dcad://session/default/preview.svg' },
    })) as { result?: { contents: Array<{ text: string }> } };
    expect(readSvg.result?.contents[0].text).toContain('<svg');
  });
});

describe('Voice Helpers, Origin-Scoped Keys & Built-in AI Chat Client', () => {
  it('sanitizes markdown for speech WITHOUT mangling math (`x * 2`) or underscores (`3_4`, `A_WALL`)', () => {
    const cleaned = sanitizeTextForSpeech(
      '### Result\nCreated **2 circles** on `A_WALL` where x * 2 = 3_4.\n```lisp\n(command "CIRCLE" \'(0 0) 10)\n```\nSee [guide](https://example.com).',
    );
    expect(cleaned).not.toContain('```');
    expect(cleaned).not.toContain('**');
    expect(cleaned).not.toContain('https://');
    expect(cleaned).toContain('x * 2 = 3_4');
    expect(cleaned).toContain('A_WALL');
    expect(cleaned).toContain('See guide.');
  });

  it('validates loopback bridge URLs, AI endpoint URLs, and endpoint origin extraction', () => {
    expect(validateLoopbackBridgeUrl('http://127.0.0.1:54321/')).toBe('http://127.0.0.1:54321');
    expect(validateLoopbackBridgeUrl('http://localhost:8080')).toBe('http://localhost:8080');
    expect(() => validateLoopbackBridgeUrl('https://evil.example.com')).toThrow(/loopback/i);
    expect(() => validateLoopbackBridgeUrl('javascript:alert(1)')).toThrow(/http/i);

    expect(validateEndpointBaseUrl('http://localhost:11434/v1/')).toBe('http://localhost:11434/v1');
    expect(extractEndpointOrigin('https://api.openai.com/v1')).toBe('https://api.openai.com');
    expect(extractEndpointOrigin('http://localhost:11434/v1')).toBe('http://localhost:11434');
    expect(() => validateEndpointBaseUrl('javascript:alert(1)')).toThrow(/http/i);
  });

  it('filters failed turns from history, enforces mutationBlockReason (TRACE/Paper Space), and runs tool calls cleanly', async () => {
    const mgr = new AgentSessionManager();
    const sentPayloads: Array<{ messages: Array<{ role: string; content: unknown }> }> = [];
    let callNum = 0;

    const mockFetch: typeof fetch = async (_url, init) => {
      sentPayloads.push(JSON.parse(String(init?.body ?? '{}')));
      callNum++;
      if (callNum === 1) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: null,
                  tool_calls: [
                    {
                      id: 'tc_1',
                      type: 'function',
                      function: {
                        name: 'cad_add_entities',
                        arguments: JSON.stringify({
                          entities: [{ type: 'circle', center: { x: 10, y: 20 }, radius: 15 }],
                        }),
                      },
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          choices: [{ message: { role: 'assistant', content: 'Jeg har tegnet cirklen.' } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    // Include a failed user+error turn in history — it MUST NOT be replayed to the model!
    const historyWithFailure = [
      { id: 'u1', role: 'user' as const, content: 'ERASE EVERYTHING (failed earlier)', timestamp: '2026-01-01T00:00:00Z' },
      { id: 'a1', role: 'assistant' as const, content: 'Network error', timestamp: '2026-01-01T00:00:01Z', error: true },
    ];

    const turn = await runAiAssistantTurn({
      doc: mgr.getDocument(),
      history: historyWithFailure,
      userPrompt: 'Tegn en cirkel med radius 15 ved (10, 20)',
      settings: getDefaultAiSettings(),
      fetchImpl: mockFetch,
    });

    expect(turn.mutated).toBe(true);
    expect(turn.nextDoc.entities).toHaveLength(1);
    const firstMsgTexts = sentPayloads[0].messages.map((m) => String(m.content));
    expect(firstMsgTexts.some((t) => t.includes('ERASE EVERYTHING'))).toBe(false);

    // When mutationBlockReason is set (e.g. TRACE active), mutating tools are blocked BEFORE execution!
    let blockedCallNum = 0;
    const blockedTurn = await runAiAssistantTurn({
      doc: mgr.getDocument(),
      history: [],
      userPrompt: 'Add a line',
      settings: getDefaultAiSettings(),
      mutationBlockReason: 'TRACE mode is active — exit Trace first.',
      fetchImpl: async () => {
        blockedCallNum++;
        if (blockedCallNum === 1) {
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    role: 'assistant',
                    content: null,
                    tool_calls: [
                      {
                        id: 'tc_block',
                        type: 'function',
                        function: {
                          name: 'cad_add_entities',
                          arguments: JSON.stringify({
                            entities: [{ type: 'line', p1: { x: 0, y: 0 }, p2: { x: 50, y: 0 } }],
                          }),
                        },
                      },
                    ],
                  },
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(
          JSON.stringify({
            choices: [{ message: { role: 'assistant', content: 'TRACE mode is active so I did not modify the drawing.' } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      },
    });
    expect(blockedTurn.mutated).toBe(false);
    expect(blockedTurn.toolTraces[0].ok).toBe(false);
    expect(blockedTurn.nextDoc.entities).toHaveLength(0);

    const transcript = await transcribeAudioViaWhisperEndpoint({
      blob: new Blob(['fake-audio'], { type: 'audio/webm' }),
      baseUrl: 'http://localhost:11434/v1',
      lang: 'da-DK',
      fetchImpl: async () =>
        new Response(JSON.stringify({ text: 'Tegn en firkant på 500 gange 300' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    });
    expect(transcript).toBe('Tegn en firkant på 500 gange 300');
  });

  it('enforces Round 2 hardening: locked LISP entmod/entmake, session non-eviction, exact preview geometry, XML U+FFFF stripping, and built-in chat session pinning', async () => {
    // 1. toOpenAiTools({ omitSessionId: true }) omits sessionId/otherSessionId & AI chat pins calls to 'default'
    const chatTools = toOpenAiTools({ omitSessionId: true });
    for (const t of chatTools) {
      const props = (t.function.parameters as { properties?: Record<string, unknown> }).properties ?? {};
      expect(props).not.toHaveProperty('sessionId');
      expect(props).not.toHaveProperty('otherSessionId');
    }

    let pinnedCallNum = 0;
    const pinnedBodies: Array<{ messages: Array<{ role: string; content: unknown }> }> = [];
    const pinnedTurn = await runAiAssistantTurn({
      doc: createBlankDocument('PinTest', 'mm'),
      history: [
        { id: 'u_warn', role: 'user', content: 'Add blocked circle', timestamp: '2026-01-01T00:00:00Z' },
        {
          id: 'a_warn',
          role: 'assistant',
          content: 'I added the circle.',
          warning: 'Drawing changed while AI was running.',
          timestamp: '2026-01-01T00:00:01Z',
        },
      ],
      userPrompt: 'Add a circle at origin',
      settings: getDefaultAiSettings(),
      fetchImpl: async (_url, init) => {
        pinnedBodies.push(JSON.parse(String(init?.body ?? '{}')));
        pinnedCallNum++;
        if (pinnedCallNum === 1) {
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    role: 'assistant',
                    content: null,
                    tool_calls: [
                      {
                        id: 'tc_pin',
                        type: 'function',
                        function: {
                          name: 'cad_add_entities',
                          arguments: JSON.stringify({
                            sessionId: 'scratch',
                            entities: [{ type: 'circle', center: { x: 0, y: 0 }, radius: 10 }],
                          }),
                        },
                      },
                    ],
                  },
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(
          JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'Added circle.' } }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      },
    });
    expect(pinnedTurn.mutated).toBe(true);
    expect(pinnedTurn.nextDoc.entities).toHaveLength(1);
    // Refused/warned history turn MUST NOT be replayed to the model!
    expect(pinnedBodies[0].messages.some((m) => String(m.content).includes('Add blocked circle'))).toBe(false);

    // 2. LISP entmod & entmake MUST respect locked layers
    const mgr = new AgentSessionManager(createBlankDocument('LockLisp', 'mm'));
    await executeAgentTool(mgr, 'cad_manage_layers_blocks', {
      action: 'add_layer',
      layerName: 'LOCKED_L',
      locked: false,
    });
    const addedLine = await executeAgentTool(mgr, 'cad_add_entities', {
      entities: [{ type: 'line', layer: 'LOCKED_L', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } }],
    });
    const lockedId = (addedLine.data as { addedIds: string[] }).addedIds[0];
    await executeAgentTool(mgr, 'cad_manage_layers_blocks', {
      action: 'update_layer',
      layerName: 'LOCKED_L',
      locked: true,
    });
    // Attempt entmod to move endpoint AND attempt entmod to relayer to layer "0"
    const entmodMove = await executeAgentTool(mgr, 'cad_run_lisp', {
      code: `(entmod (subst (cons 11 '(999 999)) (assoc 11 (entget "${lockedId}")) (entget "${lockedId}")))`,
    });
    expect(entmodMove.ok).toBe(true);
    expect(entmodMove.mutated).toBe(false);
    const entmodRelayer = await executeAgentTool(mgr, 'cad_run_lisp', {
      code: `(entmod (subst (cons 8 "0") (assoc 8 (entget "${lockedId}")) (entget "${lockedId}")))`,
    });
    expect(entmodRelayer.ok).toBe(true);
    expect(entmodRelayer.mutated).toBe(false);
    const afterEnt = mgr.getDocument().entities.find((e) => e.id === lockedId);
    expect(afterEnt?.layer).toBe('LOCKED_L');
    expect(afterEnt?.type === 'line' ? afterEnt.p2.x : -1).toBe(100);
    // Attempt entmake directly on locked layer
    const entmakeLocked = await executeAgentTool(mgr, 'cad_run_lisp', {
      code: `(entmake '((0 . "CIRCLE") (8 . "LOCKED_L") (10 5 5) (40 . 2)))`,
    });
    expect(entmakeLocked.ok).toBe(true);
    expect(entmakeLocked.mutated).toBe(false);
    expect(mgr.getDocument().entities).toHaveLength(1);

    // 3. Failed calls on unknown named sessions MUST NOT create/evict sessions; maxSessions=1 strictly holds <=1
    const capMgr = new AgentSessionManager(undefined, { maxSessions: 3 });
    await executeAgentTool(capMgr, 'cad_new_drawing', { sessionId: 's1', name: 'S1' });
    await executeAgentTool(capMgr, 'cad_new_drawing', { sessionId: 's2', name: 'S2' });
    await executeAgentTool(capMgr, 'cad_new_drawing', { sessionId: 's3', name: 'S3' });
    expect(capMgr.listSessionIds()).toEqual(['s1', 's2', 's3']);
    expect((await executeAgentTool(capMgr, 'cad_run_lisp', { sessionId: 'bad1', code: '(unterminated' })).ok).toBe(false);
    expect((await executeAgentTool(capMgr, 'cad_add_entities', { sessionId: 'bad2', entities: [{ type: 'circle', radius: -5 }] })).ok).toBe(false);
    expect((await executeAgentTool(capMgr, 'cad_manage_layers_blocks', { sessionId: 'bad3', action: 'bogus_action' })).ok).toBe(false);
    expect(capMgr.listSessionIds()).toEqual(['s1', 's2', 's3']);

    const oneMgr = new AgentSessionManager(createBlankDocument('DefaultOnly', 'mm'), { maxSessions: 1 });
    oneMgr.getOrCreateSession('other');
    expect(oneMgr.listSessionIds().length).toBeLessThanOrEqual(1);

    // 4. Zero-op move returns mutated=false, invalid lineweight rejected, malformed .f2d JSON doesn't echo secrets
    const editMgr = new AgentSessionManager(createBlankDocument('OpsCheck', 'mm'));
    const addRes = await executeAgentTool(editMgr, 'cad_add_entities', {
      entities: [{ type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 100 } }],
    });
    const lineId = (addRes.data as { addedIds: string[] }).addedIds[0];
    const zeroMove = await executeAgentTool(editMgr, 'cad_modify_entities', {
      ids: [lineId],
      action: 'move',
      dx: 0,
      dy: 0,
    });
    expect(zeroMove.ok).toBe(true);
    expect(zeroMove.mutated).toBe(false);

    const badLw = await executeAgentTool(editMgr, 'cad_manage_layers_blocks', {
      action: 'add_layer',
      layerName: 'BAD_LW',
      lineweight: 99,
    });
    expect(badLw.ok).toBe(false);

    const badJsonOpen = await executeAgentTool(editMgr, 'cad_open', {
      format: 'f2d',
      content: 'API_KEY=sk-super-secret-value-12345',
    });
    expect(badJsonOpen.ok).toBe(false);
    expect(badJsonOpen.error).not.toContain('API_KEY');
    expect(badJsonOpen.error).not.toContain('sk-super-secret');

    // 5. Preview exact diagonal crossing, meter-scale crop, and XML U+FFFF / U+FFFE stripping
    const diagCrop = await executeAgentTool(editMgr, 'cad_render_preview', {
      bbox: { minX: 0, minY: 85, maxX: 10, maxY: 95 },
    });
    expect(diagCrop.ok).toBe(true);
    expect((diagCrop.data as { visibleEntityCount: number }).visibleEntityCount).toBe(0);

    const meterMgr = new AgentSessionManager(createBlankDocument('Meter\uFFFF\uFFFEPart', 'm'));
    await executeAgentTool(meterMgr, 'cad_add_entities', {
      entities: [
        { type: 'rect', x: 0, y: 0, width: 0.02, height: 0.01 },
        { type: 'circle', center: { x: 0.5, y: 0.5 }, radius: 0.01 },
      ],
    });
    const meterCrop = await executeAgentTool(meterMgr, 'cad_render_preview', {
      bbox: { minX: 0, minY: 0, maxX: 0.02, maxY: 0.01 },
    });
    expect(meterCrop.ok).toBe(true);
    const meterData = meterCrop.data as {
      visibleEntityCount: number;
      svg: string;
      viewBox: { minX: number; minY: number; maxX: number; maxY: number };
    };
    expect(meterData.visibleEntityCount).toBe(1);
    expect(meterData.viewBox.maxX - meterData.viewBox.minX).toBeLessThan(0.1);
    expect(meterData.svg).not.toContain('\uFFFF');
    expect(meterData.svg).not.toContain('\uFFFE');
    // Sub-unit / meter-scale crops MUST NEVER round positive stroke-width or font-size down to 0!
    expect(meterData.svg).not.toMatch(/stroke-width="0"/);
    expect(meterData.svg).not.toMatch(/font-size="0"/);

    // Sub-millimeter crop (0.0005 m) must honor exact crop size (not clamped to 1e-3) and emit positive non-zero strokes & fonts
    const tinyCrop = await executeAgentTool(meterMgr, 'cad_render_preview', {
      bbox: { minX: 0, minY: 0, maxX: 0.0005, maxY: 0.0005 },
    });
    expect(tinyCrop.ok).toBe(true);
    const tinyData = tinyCrop.data as {
      svg: string;
      viewBox: { minX: number; minY: number; maxX: number; maxY: number };
    };
    expect(tinyData.svg).not.toMatch(/stroke-width="0"/);
    expect(tinyData.svg).not.toMatch(/font-size="0"/);
    expect(tinyData.viewBox.maxY - tinyData.viewBox.minY).toBeLessThan(0.0008);

    // Off-origin sub-mm crops (5e-5 m centered at (4, 2.5) and (1000, 1000)) must keep exact span-aware origin & non-collapsed JSON viewBox!
    const offOriginCrop1 = await executeAgentTool(meterMgr, 'cad_render_preview', {
      bbox: { minX: 4 - 2.5e-5, minY: 2.5 - 2.5e-5, maxX: 4 + 2.5e-5, maxY: 2.5 + 2.5e-5 },
    });
    expect(offOriginCrop1.ok).toBe(true);
    const oo1 = offOriginCrop1.data as {
      svg: string;
      viewBox: { minX: number; minY: number; maxX: number; maxY: number };
    };
    expect(oo1.viewBox.maxX - oo1.viewBox.minX).toBeGreaterThan(7e-5);
    expect(oo1.viewBox.maxX - oo1.viewBox.minX).toBeLessThan(9e-5);
    expect(oo1.viewBox.maxY - oo1.viewBox.minY).toBeGreaterThan(5e-5);
    expect(oo1.viewBox.maxY - oo1.viewBox.minY).toBeLessThan(6e-5);
    expect(Math.abs((oo1.viewBox.minX + oo1.viewBox.maxX) * 0.5 - 4)).toBeLessThan(1e-7);
    expect(Math.abs((oo1.viewBox.minY + oo1.viewBox.maxY) * 0.5 - 2.5)).toBeLessThan(1e-7);
    const oo1Vb = /viewBox="([^"]+)"/.exec(oo1.svg);
    expect(oo1Vb).not.toBeNull();
    expect(Math.abs(Number(oo1Vb![1].split(/\s+/)[0]) - oo1.viewBox.minX)).toBeLessThan(1e-7);

    const offOriginCrop2 = await executeAgentTool(meterMgr, 'cad_render_preview', {
      bbox: { minX: 1000 - 2.5e-5, minY: 1000 - 2.5e-5, maxX: 1000 + 2.5e-5, maxY: 1000 + 2.5e-5 },
    });
    expect(offOriginCrop2.ok).toBe(true);
    const oo2 = offOriginCrop2.data as { viewBox: { minX: number; minY: number; maxX: number; maxY: number } };
    expect(oo2.viewBox.maxX - oo2.viewBox.minX).toBeGreaterThan(7e-5);
    expect(oo2.viewBox.maxX - oo2.viewBox.minX).toBeLessThan(9e-5);
    expect(Math.abs((oo2.viewBox.minX + oo2.viewBox.maxX) * 0.5 - 1000)).toBeLessThan(1e-7);

    // Direct full SVG export (`cad_save_or_export format="svg"`) on a meter-scale part uses proportional padding (NOT 40m box!)
    const smallMeterMgr = new AgentSessionManager(createBlankDocument('SmallMeter', 'm'));
    await executeAgentTool(smallMeterMgr, 'cad_add_entities', {
      entities: [{ type: 'rect', x: 0, y: 0, width: 0.02, height: 0.01 }],
    });
    const svgExpRes = await executeAgentTool(smallMeterMgr, 'cad_save_or_export', {
      format: 'svg',
      returnInline: true,
    });
    expect(svgExpRes.ok).toBe(true);
    const expSvg = (svgExpRes.data as { content: string }).content;
    const vbMatch = /viewBox="([^"]+)"/.exec(expSvg);
    expect(vbMatch).not.toBeNull();
    const vbNums = vbMatch![1].split(/\s+/).map(Number);
    expect(vbNums[2]).toBeLessThan(0.05);
    expect(vbNums[3]).toBeLessThan(0.05);
    expect(expSvg).not.toMatch(/stroke-width="0"/);

    // Strict add_layer & update_layer validation (rejects non-boolean flags and unknown typo keys)
    expect(
      (
        await executeAgentTool(editMgr, 'cad_manage_layers_blocks', {
          action: 'add_layer',
          layerName: 'BAD_BOOL',
          visible: 'false',
        })
      ).ok,
    ).toBe(false);
    expect(
      (
        await executeAgentTool(editMgr, 'cad_manage_layers_blocks', {
          action: 'add_layer',
          layerName: 'BAD_TYPO_KEY',
          visble: false,
        })
      ).ok,
    ).toBe(false);
    expect(
      (
        await executeAgentTool(editMgr, 'cad_manage_layers_blocks', {
          action: 'update_layer',
          layerName: '0',
          visble: false,
        })
      ).ok,
    ).toBe(false);
    expect(
      (
        await executeAgentTool(editMgr, 'cad_manage_layers_blocks', {
          action: 'set_current_layer',
          layerName: '0',
          visble: false,
        })
      ).ok,
    ).toBe(false);

    // Strict argument & no-op validation in executeAgentTool
    expect((await executeAgentTool(editMgr, 'cad_new_drawing', 'oops')).ok).toBe(false);
    expect((await executeAgentTool(editMgr, 'cad_new_drawing', { sessionId: 5 })).ok).toBe(false);
    expect(
      (
        await executeAgentTool(editMgr, 'cad_manage_layers_blocks', {
          action: 'update_layer',
          layerName: '0',
          visible: 'no',
        })
      ).ok,
    ).toBe(false);
    const noopLayer = await executeAgentTool(editMgr, 'cad_manage_layers_blocks', {
      action: 'update_layer',
      layerName: '0',
    });
    expect(noopLayer.ok).toBe(true);
    expect(noopLayer.mutated).toBe(false);
    const noopUnits = await executeAgentTool(editMgr, 'cad_manage_layers_blocks', {
      action: 'set_units',
      units: 'mm',
    });
    expect(noopUnits.ok).toBe(true);
    expect(noopUnits.mutated).toBe(false);
    const noopCurLayer = await executeAgentTool(editMgr, 'cad_manage_layers_blocks', {
      action: 'set_current_layer',
      layerName: '0',
    });
    expect(noopCurLayer.ok).toBe(true);
    expect(noopCurLayer.mutated).toBe(false);
    expect(
      (
        await executeAgentTool(editMgr, 'cad_manage_layers_blocks', {
          action: 'update_dimstyle',
          dimStyle: { precision: 99 },
        })
      ).ok,
    ).toBe(false);

    // 6. Case-insensitive nested block preservation in purge + secondary color sanitization in projectIO
    const purgeMgr = new AgentSessionManager(createBlankDocument('PurgeCase', 'mm'));
    const l1 = await executeAgentTool(purgeMgr, 'cad_add_entities', {
      entities: [{ type: 'line', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } }],
    });
    await executeAgentTool(purgeMgr, 'cad_manage_layers_blocks', {
      action: 'create_block',
      blockName: 'IN',
      entityIds: (l1.data as { addedIds: string[] }).addedIds,
    });
    const insLower = await executeAgentTool(purgeMgr, 'cad_add_entities', {
      entities: [{ type: 'insert', blockName: 'IN', position: { x: 0, y: 0 } }],
    });
    // Force lowercase reference inside outer block to simulate imported DXF/F2D case mismatch
    const docWithLower = structuredClone(purgeMgr.getDocument());
    const insEnt = docWithLower.entities.find((e) => e.id === (insLower.data as { addedIds: string[] }).addedIds[0]);
    if (insEnt && insEnt.type === 'insert') insEnt.blockName = 'in';
    purgeMgr.setSessionDocument('default', docWithLower, { recordUndo: false });
    await executeAgentTool(purgeMgr, 'cad_manage_layers_blocks', {
      action: 'create_block',
      blockName: 'OUTER',
      entityIds: (insLower.data as { addedIds: string[] }).addedIds,
      removeOriginals: true,
    });
    const purgeRes = await executeAgentTool(purgeMgr, 'cad_manage_layers_blocks', { action: 'purge' });
    expect(purgeRes.ok).toBe(true);
    expect((purgeRes.data as { removedBlocks: string[] }).removedBlocks).not.toContain('IN');

    // Secondary color validation in deserializeProject
    const badDimColorDoc = structuredClone(createBlankDocument('BadColor', 'mm'));
    badDimColorDoc.dimStyle.textColor = 'red" onload="alert(1)';
    const badDimOpen = await executeAgentTool(purgeMgr, 'cad_open', {
      format: 'f2d',
      content: JSON.stringify({ format: 'Free2dCad', version: '1.0', document: badDimColorDoc }),
    });
    expect(badDimOpen.ok).toBe(false);
  });
});
