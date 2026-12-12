import { describe, expect, it } from 'vitest';
import manifestRaw from '../../../src-tauri/mcp-manifest.json?raw';
import { buildDesktopMcpManifest, buildMcpManifest, MCP_TOOL_ANNOTATIONS } from './mcpProtocol';
import { AGENT_TOOLS, DESKTOP_AGENT_TOOLS, DESKTOP_MCP_TOOLS } from './types';

describe('desktop MCP manifest (what `desk2d --mcp` answers before a window exists)', () => {
  it('matches the committed src-tauri/mcp-manifest.json — run `npm run build:mcp-manifest` after changing tools or prompts', () => {
    const committed = JSON.parse(manifestRaw);
    const live = JSON.parse(JSON.stringify(buildDesktopMcpManifest()));
    expect(committed).toEqual(live);
  });

  it('tells the AI app which tools only read, which edit the drawing and which can replace files', () => {
    const manifest = buildDesktopMcpManifest();
    // Every tool is annotated, and nothing is annotated that does not exist.
    expect(Object.keys(MCP_TOOL_ANNOTATIONS).sort()).toEqual(DESKTOP_MCP_TOOLS.map((t) => t.name).sort());
    const byName = new Map(manifest.tools.map((t) => [t.name, t]));
    for (const tool of manifest.tools) {
      expect(tool.annotations?.title.length, tool.name).toBeGreaterThan(3);
      expect(tool.annotations?.openWorldHint, tool.name).toBe(false);
      expect(tool.annotations?.readOnlyHint && tool.annotations?.destructiveHint, tool.name).toBe(false);
    }
    for (const name of ['cad_commands', 'cad_inspect_summary', 'cad_query_entities', 'cad_render_preview', 'cad_get_ui_context', 'cad_list_files']) {
      expect(byName.get(name)?.annotations?.readOnlyHint, name).toBe(true);
    }
    // Anything that takes overwrite / discardChanges, or runs free-form commands, must not be advertised as harmless.
    for (const tool of DESKTOP_MCP_TOOLS) {
      const props = Object.keys((tool.inputSchema as { properties?: Record<string, unknown> }).properties ?? {});
      // `overwrite` next to a file path replaces a file; on its own it redefines a block inside the drawing (undoable).
      const writesFiles = props.some((key) => ['path', 'exportPath', 'output'].includes(key));
      const risky = (props.includes('overwrite') && writesFiles) || props.includes('discardChanges') || props.includes('script') || (props.includes('code') && tool.name !== 'cad_attach_window'); // pairing code, not executable code
      if (risky) expect(byName.get(tool.name)?.annotations?.destructiveHint, tool.name).toBe(true);
      if (byName.get(tool.name)?.annotations?.readOnlyHint) {
        expect(props.some((key) => ['path', 'exportPath', 'apply', 'fix', 'output'].includes(key)), `${tool.name} is marked read-only`).toBe(false);
      }
    }
  });

  it('lists the classic tools plus the desktop-only tools, each with an object schema', () => {
    const manifest = buildDesktopMcpManifest();
    expect(manifest.serverInfo.name).toBe('desk2d');
    expect(manifest.tools.map((t) => t.name)).toEqual(DESKTOP_MCP_TOOLS.map((t) => t.name));
    for (const name of ['cad_list_files', 'cad_laser_cleanup', 'cad_auto_dimension', 'cad_batch', 'cad_close_drawing', 'cad_app_window']) {
      expect(DESKTOP_AGENT_TOOLS.some((t) => t.name === name), name).toBe(true);
      expect(AGENT_TOOLS.some((t) => t.name === name), `${name} must stay out of the classic set`).toBe(false);
    }
    for (const tool of manifest.tools) {
      expect(tool.inputSchema.type, tool.name).toBe('object');
      expect(tool.description.length, tool.name).toBeGreaterThan(20);
    }
    expect(manifest.prompts.map((p) => p.name)).toEqual(
      expect.arrayContaining(['laser-ready-folder', 'dimension-folder', 'draw-from-image']),
    );
    expect(manifest.instructions).toMatch(/overwrite=true/);
  });

  it('keeps the Node server manifest on the classic tools', () => {
    const classic = buildMcpManifest({ name: 'free2dcad-mcp', version: '3.0.0' });
    expect(classic.tools).toHaveLength(AGENT_TOOLS.length);
  });

  it('holds no machine paths or private data', () => {
    expect(manifestRaw).not.toMatch(/Users[\\/]{1,2}[a-z0-9]+[\\/]/i);
    expect(manifestRaw).not.toMatch(/@gmail|Dropbox/i);
  });
});
