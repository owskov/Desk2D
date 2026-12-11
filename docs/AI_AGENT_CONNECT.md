# Connect a local AI agent to Desk2D (MCP)

Let an AI app on your own computer — T3 Code, Claude Code, Antigravity, Cursor, Codex, Claude Desktop
or any other app that speaks the Model Context Protocol (MCP) — work in Desk2D for you:

- *"Use Desk2D to make all drawings in the folder C:\Jobs\Laser ready for laser cutting."*
- *"Use Desk2D to add dimensions to all drawings in C:\Jobs\Parts."*
- *"Draw the part in this photo in Desk2D. I add the dimensions myself afterwards."*

The AI app starts Desk2D itself. You can watch every step in the Desk2D window, or let it work
in the background with the window hidden.

Name Desk2D in your request. An AI app that is only told *"clean these files"* may write its own
script instead, and such a script can replace your original files; Desk2D never does that unless you
ask for it.

> **Status:** experimental. AI-agent support is compiled into builds made with `VITE_ENABLE_MCP=true`
> (or `VITE_ENABLE_AI=true`). The clean v1 release build does not contain it; there `desk2d --mcp`
> answers with a clear "this build does not include AI agent support" message.

## 1. Connect (once)

1. Open the Desk2D desktop app and choose **File ▾ → Connect AI Agent…** (also **AI Agent** on the
   **Tools** tab; command `AICONNECT`, alias `MCP`).
2. **Claude Code, Claude Desktop, Codex, Antigravity or Cursor:** click **Connect** next to the app
   (only the AI apps found on your computer are listed). Desk2D adds itself to that app's MCP
   settings; **Remove** takes it out again. See the table below for what is changed.
3. **Another AI app** (T3 Code, VS Code, Windsurf, …): click **Copy message** and paste the message
   into the AI app. It tells the agent to register an MCP server named `desk2d` that starts
   `desk2d.exe --mcp`, using the app's own mechanism, and points it at
   [AI_AGENT_SETUP.md](AI_AGENT_SETUP.md) — the step-by-step guide for each AI app, which is kept
   current in this repository so an agent can read the newest instructions itself.
4. Start a new chat in the AI app (restart the app once if Desk2D does not show up; Claude Desktop
   must be quit completely and started again).

| AI app | What **Connect** changes | "Do not ask before every step" |
| --- | --- | --- |
| Claude Code | Runs its own `claude mcp add --scope user desk2d -- …` | Rule `mcp__desk2d` in `permissions.allow` of the user `settings.json` |
| Claude Desktop | `mcpServers.desk2d` in `claude_desktop_config.json` | Not available: choose "Always allow" in Claude Desktop |
| Codex | One `[mcp_servers.desk2d]` table in `config.toml` | `default_tools_approval_mode = "approve"` in that table |
| Antigravity | `mcpServers.desk2d` in `.gemini/config/mcp_config.json` | Rule `mcp(desk2d/*)` in `permissions.allow` of `.gemini/antigravity-cli/settings.json` |
| Cursor | `mcpServers.desk2d` in `.cursor/mcp.json` | Not available: approve in Cursor |

Settings files are changed as text: only Desk2D's own entry is added, replaced or removed, every other
byte of the file stays, and one safety copy (`<file>.desk2d-backup`) is kept. One exception: an invisible
byte-order mark at the very start of a JSON settings file is removed when Desk2D adds itself, because
several AI apps cannot read their own file while it is there. A file Desk2D cannot edit
safely (for example one with comments in it) is left alone and you are told to add Desk2D by hand.
For Codex and Antigravity, Desk2D then asks the app's own command line whether it lists Desk2D, and
says so if it does not.

**Let the AI app use Desk2D without asking me before every step** is ticked by default. Claude Code,
Codex and Antigravity otherwise ask for permission before each single Desk2D step (in Codex,
"Always allow" does not last). With the box ticked, **Connect** also sets the permission shown in
the table; it covers the Desk2D server only. Untick it and press **Update** to get the questions
back. Desk2D's own file protection is the same either way: nothing is replaced unless you ask for it.

The buttons exist because not every agent can do this itself: some AI apps run the agent's shell in a
sandbox that may not change the app's MCP settings.

Prefer to do it by hand? The dialog's **Set it up by hand instead** section has the same thing as a
one-line command and as JSON:

```text
claude mcp add --scope user desk2d -- "C:\Program Files\Desk2D\desk2d.exe" --mcp
codex mcp add desk2d -- "C:\Program Files\Desk2D\desk2d.exe" --mcp
agy mcp add desk2d -- "C:\Program Files\Desk2D\desk2d.exe" --mcp
```

```json
{
  "mcpServers": {
    "desk2d": {
      "command": "C:\\Program Files\\Desk2D\\desk2d.exe",
      "args": ["--mcp"]
    }
  }
}
```

Nothing else is needed: no Node.js, no server to keep running, no port and no token.

## 2. Ask

Type what you want done in the AI app. The first time the agent uses a Desk2D tool, a Desk2D window
opens and shows what the agent does: opened files appear as tabs, edits land in the drawing as
normal undo steps, and a bar above the command line tells what the agent is doing.

You can keep working in the window. The agent always continues from what the window shows, and it
is told when an edit cannot be applied (for example while the Block Editor is open).

### In the background (silent mode)

- Choose **In the background** in the dialog before you connect (adds `--silent`): the window stays
  hidden.
- Or just tell the agent *"work in the background"* / *"show me what you are doing"* — it can hide
  and show the window while it works (`cad_app_window`).

A hidden Desk2D closes by itself when the AI app disconnects. A visible one stays open as a normal
Desk2D window, so nothing you see is lost — unless the AI app closes every program it started when
its chat ends (Codex's one-shot `codex exec` does), so save what you want to keep.

## What the agent can do

| Tool | Use |
| --- | --- |
| `cad_list_files` | List the drawings in a folder. |
| `cad_open`, `cad_new_drawing`, `cad_close_drawing` | Open `.dxf` / `.dwg` / `.f2d` / `.pdf` / `.svg`, start a new drawing, close a tab. |
| `cad_batch` | Run the same steps on every file in a folder and save the results to an output folder. |
| `cad_laser_cleanup` | The `LASERCLEAN` engine: remove title block, texts, dimensions, bend and centre lines, duplicates …, join the cut contours, write a cutter-ready DXF. |
| `cad_auto_dimension` | Overall size, one diameter per hole size (`4x ⌀10`) and hole-position chains, with text fitted to the part. |
| `cad_add_entities`, `cad_modify_entities`, `cad_manage_layers_blocks` | Draw and edit. |
| `cad_run_script`, `cad_run_lisp` | Run Desk2D commands and CAD LISP. |
| `cad_inspect_summary`, `cad_query_entities`, `cad_measure_and_check`, `cad_get_ui_context` | Read the drawing, measure, audit, see what you have selected. |
| `cad_render_preview` | A PNG picture of the drawing so the agent can check its own work. |
| `cad_save_or_export` | Save as `.dxf`, `.dwg`, `.f2d`, `.svg` or `.pdf`. |
| `cad_undo_redo` | Undo / redo the agent's steps. |
| `cad_app_window` | Show or hide the Desk2D window. |

## Your files are safe by default

- **Originals are never replaced** unless the agent passes `overwrite=true`, which it is told to do
  only when you ask for it. Folder jobs write to a `desk2d-output` sub-folder by default.
- The agent reads and writes only drawing-related file types (drawings, PDFs, images, text exports)
  and never program files.
- **Limit the agent to one folder:** fill in *Limit the agent to one folder* in the dialog (adds
  `--workspace <folder>`). Paths outside it are refused.
- **Look, don't touch:** add `--read-only` to the arguments and nothing can be written to disk.
- Everything runs on your computer. Desk2D sends nothing anywhere; what the AI app shares with its
  AI model is decided by that app.

## Command-line reference

```text
desk2d --mcp [--silent] [--read-only] [--workspace <folder>]
```

| Flag | Meaning |
| --- | --- |
| `--mcp` | Act as an MCP server on stdin/stdout. The Desk2D window starts on the first tool call. |
| `--silent` | Start with the window hidden. |
| `--read-only` | Refuse every file write. |
| `--workspace <folder>` | Refuse every path outside this folder (also resolves relative paths). |

The **Connect** buttons are also available without a window, for scripts and installers. Each prints
one JSON line and exits with 0 on success:

```text
desk2d --mcp-connect <app> [--silent] [--workspace <folder>] [--ask-first]
desk2d --mcp-disconnect <app>
desk2d --mcp-connect-status
```

`<app>` is `claude`, `claude-desktop`, `codex`, `antigravity` or `cursor`. `--ask-first` leaves the
AI app's question before every Desk2D step in place. A failure prints
`{"ok":false,"code":"…","error":"…"}`.

## Troubleshooting

- **"This Desk2D build does not include AI agent (MCP) support."** — install a Desk2D build with
  AI-agent support.
- **Microsoft Store edition** — its program path changes with every update, so AI apps cannot start
  it reliably. Use the installer edition from desk2d.com for AI agents.
- **The agent says a file already exists** — that is the overwrite protection. Ask it to save under a
  new name, or tell it explicitly to replace the file.
- **The AI app asks for permission before every Desk2D step** — open Connect AI Agent, keep
  *Let the AI app use Desk2D without asking me before every step* ticked and press **Update** next to
  the app (Claude Code, Codex, Antigravity), then start a new chat. In Claude Desktop and Cursor,
  choose "Always allow" in the app itself. Every Desk2D tool also tells the AI app whether it only
  reads, edits the open drawing (undoable) or can replace files, so apps that decide by themselves ask
  less.
- **The AI app wrote its own script instead of using Desk2D** (and changed your files in place) —
  repeat the request and name Desk2D: *"Use Desk2D to …"*. The examples in the dialog all do.
- **"Desk2D is now in the settings of …, but its own command line does not list Desk2D"** — the AI
  app has probably changed where it keeps its MCP settings. Restart the app; if Desk2D is still
  missing, use **Copy message** instead (the agent then reads the current steps from
  [AI_AGENT_SETUP.md](AI_AGENT_SETUP.md)).
- **The agent cannot see a folder** — check the folder limit (`--workspace`) in the AI app's MCP settings.
- **"Desk2D could not open its window" / the agent says the window closes at once** — the agent started
  `desk2d.exe` from its own shell instead of letting the AI app start it. Some AI apps (for example the
  Codex app on Windows) run the agent's shell in a sandbox as another Windows user: from there Desk2D
  cannot open a window, and the agent may not be allowed to change the app's MCP settings either.
  Add Desk2D to the app's MCP settings yourself (or approve the agent's command when it asks), then
  start a new chat. For Codex, add this to `config.toml` in your `.codex` folder — the dialog's
  **Set it up by hand instead** section has it with your own path:

  ```toml
  [mcp_servers.desk2d]
  command = "C:\\Program Files\\Desk2D\\desk2d.exe"
  args = ["--mcp"]
  default_tools_approval_mode = "approve"
  ```

  (Leave the last line out if Codex should ask before every Desk2D step.)

## For developers

- `desk2d --mcp` is a small Rust front (`src-tauri/src/mcp.rs`). It answers the handshake, `tools/list`
  and `prompts/list` from the embedded `src-tauri/mcp-manifest.json`, starts the window as
  `desk2d --mcp-worker` on the first real call and pipes JSON-RPC lines to it.
- The window runs the tool engine itself (`src/libs/agent/desktopMcpHost.ts`) against the open tab and
  reaches the disk only through the guarded commands in `src-tauri/src/mcp_worker.rs`.
- The **Connect** buttons are `src-tauri/src/mcp_connect.rs`. When an AI app changes how it stores MCP
  servers, update that file and [AI_AGENT_SETUP.md](AI_AGENT_SETUP.md) together; the setup guide
  reaches agents at once, the buttons with the next Desk2D release.
- After changing agent tools or prompts run `npm run build:mcp-manifest`
  (`src/libs/agent/mcpManifest.test.ts` fails when the manifest is stale).
- End-to-end test against a real build:

  ```bash
  VITE_ENABLE_MCP=true npx @tauri-apps/cli@2.13.0 build --no-bundle
  npm run test:lab:desktop-agent -- --exe src-tauri/target/release/desk2d.exe
  ```

- The Node MCP server (`npm run build:agent`, see [LLM_MCP_SETUP.md](LLM_MCP_SETUP.md)) stays
  available for headless servers and CI; it keeps the classic 14 tools.
