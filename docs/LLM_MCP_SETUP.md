# Free2dCad AI, Voice & MCP Setup Guide

> **Looking for the easy way?** With the Desk2D desktop app an AI app connects in one step and needs no
> Node.js, port or token: see [Connect a local AI agent to Desk2D](AI_AGENT_CONNECT.md)
> (**File ▾ → Connect AI Agent…**, `desk2d --mcp`). This guide covers the Node MCP server, the Live
> Co-pilot Bridge and the headless CLI.

Free2dCad v3.0.0 supports **local-first AI drafting** in three ways — with **zero extra runtime dependencies** and full compatibility with Windows Remote Desktop (RDS) multi-user hosts:

1. **Built-in AI & Voice Assistant** directly inside Free2dCad (`AI & Voice` ribbon button, or command `AICHAT` / `AI` / `VOICE`).
2. **Model Context Protocol (MCP) Server** (`dist-agent/mcp-server.mjs`) for external LLM clients (Claude Desktop, Cursor, T3 Code, Codex, custom MCP hosts) — with optional **Live Co-pilot Bridge** into your open Free2dCad window.
3. **Headless 2D CAD CLI** (`dist-agent/free2dcad-cli.mjs`) for shell agents, batch scripts, and CI pipelines.

---

## 1. Build the Agent Binaries (MCP + CLI)

```powershell
npm run build:agent
```

This creates:
- `dist-agent/mcp-server.mjs` — Zero-dependency JSON-RPC 2.0 MCP server (`stdio` or loopback `--http-port`)
- `dist-agent/free2dcad-cli.mjs` — Standalone headless CLI

---

## 2. Built-in AI Chat & Voice Assistant (Browser / Desktop / RDS)

Open Free2dCad and click **AI & Voice** in the ribbon (or type `AI` / `VOICE` in the command bar):

- **Default Provider (100% Private / Local):** **Ollama** (`http://localhost:11434/v1`, e.g. `qwen2.5:14b`, `llama3.1:8b`, or `mistral-nemo`).
- **Other Presets:** **LM Studio** (`http://localhost:1234/v1`), **OpenAI** (`https://api.openai.com/v1`), or any OpenAI-compatible endpoint.
- **Security:** API keys are stored **only in `sessionStorage`** for the active browser tab and are **never** written into `.f2d` project files.
- **Voice Input (Speech-to-Text):**
  - Uses the browser's built-in **Web Speech API** (`da-DK`, `en-US`, `de-DE`, `sv-SE`, `nb-NO`) with live interim dictation.
  - On RDS hosts or browsers without Web Speech API, enable **Whisper Fallback** to record audio via `MediaRecorder` and transcribe via `<baseUrl>/audio/transcriptions` (works with local Whisper servers or OpenAI).
- **Voice Output (Text-to-Speech):**
  - Toggle **Read Replies Aloud** (or click the speaker icon on any assistant message) to hear natural spoken summaries via `window.speechSynthesis`.
- **Undo Safety:** Every AI assistant turn commits cleanly to the drawing's undo stack (`Ctrl+Z` or the **Undo AI Step** button).

---

## 3. MCP Server Configuration (Claude Desktop / Cursor / T3 Code / Codex)

Add Free2dCad to your MCP client configuration (replace paths to match your checkout and project folder):

```json
{
  "mcpServers": {
    "free2dcad": {
      "command": "node",
      "args": [
        "C:/Tools/Desk2D/dist-agent/mcp-server.mjs",
        "--workspace",
        "C:/Drawings"
      ]
    }
  }
}
```

### Security Options
- `--workspace <dir>`: Strictly sandboxes all file reads and writes inside `<dir>` (rejects `..` traversal, absolute escapes, live & dangling symlink escapes, Windows reserved device names, `.git` writes, and mismatched export extensions; enforces a 32 MiB file cap).
- `--read-only`: Allows reading drawings in `--workspace`, forbids writing to disk.
- `--no-fs`: Disables all disk I/O (inline content only, including inline binary `.dwg`).
- `--http-port <port>`: Serves authenticated MCP JSON-RPC over loopback HTTP (`http://127.0.0.1:<port>/mcp`) with strict `Host`/`Origin`/`Content-Type: application/json` validation and a required `Authorization: Bearer <token>` header (`--http-token <tok>` or auto-generated 256-bit token logged to `stderr`).

---

## 4. Live Co-pilot Bridge (Optional, OFF by Default)

To watch an external MCP agent draw live inside an open Free2dCad window (and share your current selection with `cad_get_ui_context`):

1. Start the MCP server with `--bridge-port 0` (ephemeral port, safe for multi-user Windows RDS):
   ```powershell
   node dist-agent/mcp-server.mjs --workspace C:\Drawings --bridge-port 0
   ```
2. Check `stderr` for the printed loopback URL and per-session random token:
   ```text
   [free2dcad-mcp] Live Co-pilot Bridge listening at http://127.0.0.1:54321 (token: ...)
   ```
3. In Free2dCad's **AI & Voice** panel, open **Live Bridge**, paste the URL + token, and click **Connect Bridge**.
   - On a fresh (`v0`) MCP server, the active tab is uploaded automatically and bound to session `default`.
   - If the MCP server already has active edits (`v > 0`) or concurrent edits occur, Free2dCad enters a safe **conflict** consent gate and preserves both sides until you explicitly click **Push to MCP** (overwrites the MCP session with your bound tab) or **Pull** (replaces your bound tab with the MCP drawing as a 1-step `Ctrl+Z` undoable update, discarding unsynced local edits).
   - Once synced, MCP edits stream live to the bound tab as 1-step `Ctrl+Z` undoable updates, and manual edits auto-sync back with optimistic `serverEpoch` / `serverVersion` locking.
   - Your active selection, layer, and viewport bounds sync back to `cad_get_ui_context` for session `default` (named sessions remain isolated headless drawings).
   - The bridge binds **strictly to `127.0.0.1`** and validates a timing-safe Bearer token plus local-only CORS origins.

---

## 5. Headless CLI Quick Reference

```powershell
# Inspect a drawing
node dist-agent/free2dcad-cli.mjs inspect plan.dwg --json

# Run a CAD script (.scr) or CAD LISP (.lsp) and export DXF
node dist-agent/free2dcad-cli.mjs run layout.scr --units mm --out result.dxf

# Convert DWG -> PDF or DXF -> SVG
node dist-agent/free2dcad-cli.mjs convert part.dwg part.pdf --monochrome

# Compare two revisions
node dist-agent/free2dcad-cli.mjs diff revA.f2d revB.f2d --json

# Render annotated SVG or PNG preview (uses local Edge/Chrome for PNG if installed)
node dist-agent/free2dcad-cli.mjs preview revB.f2d preview.svg --ids

# Audit and auto-fix a drawing
node dist-agent/free2dcad-cli.mjs audit broken.dxf --fix --overkill --out clean.f2d
```

## Filled SVG and PDF shapes in automation

When a script supplies drawing data to the SVG or PDF reader, or MCP opens it with `cad_open`, the result keeps
solid fills, holes and any strokes present in the file. A fill by itself does not create a cutting path.
These readers do not wait for a dialog or consult a user's last interactive choice. A script containing just
the interactive `SVGIMPORT` or `PDFIMPORT` command supplies no file data and does not import a file.
The dedicated cutting file loader defaults to outlines when called without a user interface.
For a laser job, check the number of closed contours before exporting.
