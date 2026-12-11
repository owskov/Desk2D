import { describe, expect, it } from 'vitest';
import manifestRaw from '../../../src-tauri/mcp-manifest.json?raw';
import { buildDesktopMcpManifest, buildMcpManifest } from './mcpProtocol';
import { AGENT_TOOLS, DESKTOP_AGENT_TOOLS, DESKTOP_MCP_TOOLS } from './types';

describe('desktop MCP manifest (what `desk2d --mcp` answers before a window exists)', () => {
  it('matches the committed src-tauri/mcp-manifest.json — run `npm run build:mcp-manifest` after changing tools or prompts', () => {
    const committed = JSON.parse(manifestRaw);
    const live = JSON.parse(JSON.stringify(buildDesktopMcpManifest()));
    expect(committed).toEqual(live);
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
