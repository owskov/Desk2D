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

> **Desktop builds after beta.19** include local chat in the installed app, including the Microsoft Store edition.
> Choose **Settings → Show Preview / Experimental Features → Save Settings**, then **AI**.
> Enabling Preview makes the controls available. Chat uses a client you install and sign in to separately.
> The browser and browser-based portable ZIP do not have a native client. In beta.19, use the Windows x64 setup EXE.

## Chat inside Desk2D

Open **✦ AI** on the top bar or type `AICHAT` in a normal desktop window. Choose **Codex**,
**Claude Code** or **Antigravity**. Install the provider's CLI (`codex`, `claude` or `agy`) first.
Use **Settings → Login** to start its official sign-in, finish there and click **Refresh**. The client handles
authentication and any usage limits or charges. Desk2D has no separate account and needs no API
key for this workflow. The AI provider can receive prompts, attached images and drawing or file
data returned by tools. A locally installed client can still use an online model.

1. Choose the drawing and select any parts of interest. Next to the AI client, select **Default model**
   to use the CLI default, choose a listed model, or use **Enter model ID…** for another model your
   account supports. Effort is in **Settings**. Antigravity uses the effort built into the model ID.
2. Ask for a change. For example, “Measure the selected parts and list open contours.” Use **Image +**
   or take a screen snip (Win+Shift+S), click the message field and paste (Ctrl+V). Check the thumbnail
   before sending. A new image replaces the previous one. Use **Remove image** to discard it.
   PNG, JPEG and WebP up to 20 MB are supported. Check scale and dimensions before fabrication.
3. For folder jobs, paste a full local folder path into the message. Put it on a separate line
   or in quotes if it contains spaces. When Desk2D suggests a folder, check the exact path and
   choose **Share & send · allow new files** for copies or **Share & send · read only** to inspect.
   The grant expires after this request. **Back** returns to the draft without sending.
   For repeated jobs use **Pick folder** and enable **Allow new files in folder** to export.
   **Full Agent** alone does not select a folder. The Desk2D tools refuse overwrites.
   The client's own tools have separate permissions. **Share with external AI** pairs a separate client.
4. Expand **Activity** to inspect tool calls, approve any interactive hand-off, or use **Stop**. Closing the panel stops
   sharing. Editing the drawing yourself or changing the selection or tab interrupts subsequent
   drawing calls. Start a fresh request to continue. **Undo** reverts the latest drawing edit.
   Ctrl+Z can undo earlier steps. Neither removes exported files.

Chat history is kept in the panel for the current drawing and client. A short text history is
included with the next request. Reattach images as needed. **New chat** clears the panel.
For the external workflow below, the installed AI app manages its own chat history.

After edits to text, dimensions or layout, Desk2D asks the agent to inspect a full drawing PNG
and report any overlaps. The selected provider can receive that image. Desk2D shows a warning
if the report is missing or the agent reports issues. **Prepare review** drafts a follow-up
question for you to send. A cropped preview alone or a preview from before the last edit cannot
confirm a review. This tracks the agent's report for the open drawing, not individual batch files.
Review the result yourself before fabrication. An agent can overlook collisions.

### Access in the side panel

- **Desk2D Only** is the initial level. The assistant uses drawing tools. Sign-in and model inference can still use the network.
- **Desk2D + Web** enables the provider's search tools. Leave identifying details out of searches. Check sources, revision dates and applicable editions. A source link opens in the browser after confirmation.
- **Full Agent** uses the client's own tools and integrations, which can include scripts and configured MCP servers. The client can act outside Desk2D's shared folder. Review its settings before choosing this level. Codex uses a temporary workspace with workspace-write, Claude Code handles permission requests in the panel, and Antigravity uses ACP with its terminal sandbox. Existing client permissions still apply. The extra folder checkbox grants native tools access for one request and can permit overwrites or deletions.

Change the level for the current chat or save a default. When prompted, **Allow once** applies to one message. **New chat** ends temporary access. Automatic suggestions depend on the wording and the model. Select the level manually if needed. These are client tool settings, not system-wide network isolation. Antigravity controls its own built-ins. An external AI app paired to the drawing uses its own settings.

### Drafting profiles and references

Select **+ Profile** to save named profiles locally. Choose standards and specify editions, tolerance classes or customer requirements. The active profile is included in chat and in the desktop MCP response to `cad_get_ui_context`. Avoid private notes. Choose **No drafting profile** to stop sharing it.

When arguments are omitted, `cad_auto_dimension` uses the selected dimension types, layer, text height in drawing units and precision, including in `cad_batch`. Height and precision affect the drawing's dimension style. Preferred units apply to new blank drawings and do not rescale existing geometry. The standard designations are guidance for the model. Desk2D does not certify compliance or automatically supply the text of standards.

Use **Settings → Reference library** to import searchable local text copies of PDF, TXT, MD or CSV files, individually or from a folder. The copies are snapshots. Remove and reimport a copy after a revision. Only attach text you are allowed to share. Review the excerpt before sending. PDF extraction can miss images, symbols or table structure. For a scan, attach a screenshot. The **PDF +** shortcut uses the first 12,000 characters for one request. In Web or Full mode, paste a direct public HTTPS image or PDF link into Settings to fetch an attachment after confirmation. No downloads occur just because a link appears in chat.

### Guided help

Choose **Guide me** to ask the model for help without changing the open drawing. The drawing host refuses editing and file tools in this mode. Full Agent is paused. You can also enter a command name without signing in. **Point** reveals the ribbon button when available. **CLI** fills an empty command bar without submitting the command. **Demo** shows a separate example for common commands, with F1 steps or a command description for other commands. Press Escape to dismiss.

External clients can request the same assistance using `cad_start_command` with `mode` set to `point`, `prepare` or `demo`. Omitting the mode keeps the confirmed, interactive hand-off.

## Share an existing drawing with an external client

After connecting the AI app below, open **✦ AI → Share with external AI** in the drawing window.
Paste the message into a trusted local client. The first call should be `cad_attach_window`
with the one-time code, followed by `cad_get_ui_context`. The code allows drawing edits and
expires after five minutes if unused. The temporary listener is on loopback only and accepts
one connection. **Stop** ends it. After a disconnect, share again before using that MCP session.
The shared window stays visible. Use a separate `--silent` session for unattended jobs.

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
5. To test the connection, choose **Copy connection test** in Desk2D and paste it into that new chat.
   The agent should call `cad_app_window` with `action: "status"` and report whether the window is
   visible or hidden. This starts the agent window without opening a drawing. **Configured** means
   the settings match. Only a successful tool call demonstrates that this chat can use Desk2D.

Enter a full folder path to limit file access through Desk2D. Other tools in the AI app may have
their own access. When **Read only** is selected, the examples offer a file listing in place of
folder jobs, which always write their results to disk.

| AI app | What **Connect** changes | "Do not ask before every step" |
| --- | --- | --- |
| Claude Code | Runs its own `claude mcp add --scope user desk2d -- …` | Rule `mcp__desk2d` in `permissions.allow` of the user `settings.json` |
| Claude Desktop | `mcpServers.desk2d` in `claude_desktop_config.json` | Not available: choose "Always allow" in Claude Desktop |
| Codex | One `[mcp_servers.desk2d]` table in `config.toml` (with `tool_timeout_sec = 600`, so Codex waits for a large drawing instead of giving up after its usual 60 seconds) | `default_tools_approval_mode = "approve"` in that table |
| Antigravity | `mcpServers.desk2d` in `.gemini/config/mcp_config.json` | Rule `mcp(desk2d/*)` in `permissions.allow` of `.gemini/antigravity-cli/settings.json` |
| Cursor | `mcpServers.desk2d` in `.cursor/mcp.json` | Not available: approve in Cursor |

Settings files are changed as text: only Desk2D's own entry is added, changed or removed, and the rest
of the file stays as it is. What you added to Desk2D's own entry (for example an `env` block or your own
time limit) stays too; in Claude Code, which is changed through its own `claude mcp` command, that goes
for environment variables, and an entry with anything else of your own is left alone with a message.
A settings file that is a link to a file elsewhere (a dotfiles folder) is edited where it really lives,
so the link stays. Each change is checked before it is written: the new text must read back as
exactly the settings that were intended, otherwise nothing is written, the file is left alone and you
are told to add Desk2D by hand (this is what happens to a file with comments in JSON, or a form Desk2D
does not know). `<file>.desk2d-backup` is a copy of the file as it was just before Desk2D's latest
change. If another program saves the file while Desk2D is working on it, Desk2D writes nothing and
asks you to try again. Two things outside Desk2D's own entry do change: an invisible byte-order mark at the
very start of a JSON settings file is removed when Desk2D adds itself, because several AI apps cannot
read their own file while it is there; and when Desk2D is removed from Codex's file, comment lines
inside or directly after Desk2D's own table and blank lines at the end of the file go with it.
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

This independent stdio workflow needs no Node.js, persistent server, listening port or pairing code.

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

A hidden Desk2D closes by itself when the AI app disconnects (after the step it was working on, so a
file is never left half written). A visible one stays open as a normal
Desk2D window, so nothing you see is lost — unless the AI app closes every program it started when
its chat ends (Codex's one-shot `codex exec` does), so save what you want to keep. Each chat that uses
Desk2D gets its own window: close the ones you are done with.

A whole folder is done in portions: one `cad_batch` call works for about 40 seconds and then tells
the agent which files are left, because AI apps stop waiting for a tool after a while (Codex after
60 seconds unless told otherwise). When the AI app stops waiting or you stop it, Desk2D stops the job
after the file it is working on. The same happens when the AI app goes away in the middle of a job:
what it asked for but Desk2D had not started yet is not started.

While a folder job runs in a visible window, one tab shows the file that was just finished. If you
start working in that tab, it is yours: the next file is shown in a new tab. And when you are working
in another tab, the previews stay in the background: Desk2D does not switch tabs under you.

## What the agent can do

| Tool | Use |
| --- | --- |
| `cad_attach_window` | Pair with an explicitly shared desktop drawing. |
| `cad_commands` | Search the command catalog by name, alias or category. Follow nextOffset to page through results. |
| `cad_start_command` | Ask the user to start a command or dialog. A hand-off still requires manual completion. |
| `cad_nest` | Preview sheet layouts and optionally apply them beside the originals in one undo step. |
| `cad_split_parts` | Inspect parts or write individual DXFs and an optional CSV to a new destination. |
| `cad_list_files` | List the drawings in a folder. |
| `cad_open`, `cad_new_drawing`, `cad_close_drawing` | Open `.dxf` / `.dwg` / `.f2d` / `.pdf` / `.svg`, start a new drawing, close a tab. |
| `cad_batch` | Run the same steps on every file in a folder and save the results to an output folder. |
| `cad_laser_cleanup` | The `LASERCLEAN` engine: remove title block, texts, dimensions, bend and centre lines, duplicates …, join the cut contours, write a cutter-ready DXF. |
| `cad_auto_dimension` | Overall size, one diameter per hole size (`4x ⌀10`) and hole-position chains, with text fitted to the part. Holes inside blocks count too. Dimensions already in the drawing are kept; a hole callout whose count no longer fits is reported, not silently kept (also one that belongs to a block; the count is read as `4x`, `(4x)`, `4-⌀10`, `4 HOLES`, `4 PLACES` or `4 OFF`, and a text it cannot read for sure, such as `M8x1.25`, `⌀10 TYP` or `<> DP 5`, is left alone). |
| `cad_add_entities`, `cad_modify_entities`, `cad_manage_layers_blocks` | Draw and edit. |
| `cad_run_script`, `cad_run_lisp` | Run Desk2D commands and CAD LISP. Scripts support preview and the current selection. |
| `cad_inspect_summary`, `cad_query_entities`, `cad_measure_and_check`, `cad_get_ui_context` | Read the drawing, measure, audit, see what you have selected. |
| `cad_render_preview` | A PNG picture of the drawing so the agent can check its own work. |
| `cad_save_or_export` | Save as `.dxf`, `.dwg`, `.f2d`, `.svg` or `.pdf`. |
| `cad_undo_redo` | Undo / redo the agent's steps. |
| `cad_app_window` | Show or hide the Desk2D window. |

## Your files are safe by default

- **An existing file is only replaced when the agent passes `overwrite=true`**, which it is told to
  do only when you ask for it. That is the agent's decision, not a question Desk2D asks you: if you let
  the AI app work without asking before every step, limit it to a folder (below) when the folder next
  door matters. Without `overwrite=true` a new file gets its name in one step that fails if the name
  is taken, so a file saved a moment earlier by you or by another agent is never replaced. On NTFS
  and most other disks the file is also complete when it appears (it is written under a private
  name, `.desk2d-new-….tmp`, first; on a FAT/exFAT stick or a network share without hard links it is
  written in place). If Desk2D is stopped in the middle of a write, such a private file can be left
  in the folder; Desk2D removes old ones the next time it writes there. Folder jobs write to a
  `desk2d-output` sub-folder by default; run again on the same folder, a job works on the drawings,
  not on the results of the earlier run, and its answer says how many files it left out as results.
- A folder job is all or nothing about *finding* the files: when part of the folder could not be
  listed (too many files for one listing, or a sub-folder Desk2D may not read), nothing is done and
  the agent is told why. Links to other folders (shortcuts of the file system, junctions) are never
  followed, because they can lead outside the folder limit; the answer says how many were left out.
- The agent reads and writes only drawing-related file types (drawings, PDFs, images, text exports).
  It cannot write program files or `.json` files (other programs, AI apps included, keep their
  settings in those).
- A drawing in the window only counts as saved when the agent saved all of it (`.f2d`, or a
  `.dxf`/`.dwg` that can hold everything in it). After a laser clean-up export or a simplified save
  the tab stays "unsaved" and keeps its recovery copy.
- **Limit the agent to one folder:** fill in the folder under *Limit what the agent may do with files*
  in the dialog (adds `--workspace <folder>`). Paths outside it are refused.
- **Look, don't touch:** tick *Read only* in the same place (adds `--read-only`) and nothing can be
  written to disk (a folder job says so at once instead of working through the files first). The
  dialog opens with the limits your AI apps already have, also when their entry points at another
  Desk2D installation, so **Update** and **Use this Desk2D** keep them; a row that differs from what
  is chosen shows what it has now. While the folder typed as limit cannot be used (it contains a
  character such as `$` or a quote), the dialog shows no message or lines to copy: they would leave
  the limit out.
- Everything runs on your computer, and the agent connection itself sends nothing anywhere. The
  Desk2D window is the normal app, so its anonymous daily usage counter (no IDs, no drawing content;
  Settings switches it off) works as it always does. What the AI app shares with its AI model is
  decided by that app.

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
desk2d --mcp-connect <app> [--silent] [--read-only] [--workspace <folder>] [--ask-first]
desk2d --mcp-disconnect <app>
desk2d --mcp-connect-status
```

`<app>` is `claude`, `claude-desktop`, `codex`, `antigravity` or `cursor`. `--ask-first` leaves the
AI app's question before every Desk2D step in place. The command stores exactly the choices it is
given: run without `--read-only` or `--workspace` it removes such a limit from an existing
connection, and run without `--ask-first` it switches the question before every step off
(`--mcp-connect-status` shows `"autoApprove": false` for an app that asks, and `"disabled": true`
for an entry that is switched off in the AI app's own settings; connecting switches it on). A failure prints
`{"ok":false,"code":"…","error":"…"}`.

On Windows, Desk2D is a window program: typed into a console, these commands print nothing there
and the console does not wait for them. Pipe the output to see the line and get the exit code, for
example `desk2d --mcp-connect-status | more` (PowerShell: `| Out-String`). Programs and AI agents
that capture the output get it as usual.

## Troubleshooting

- **"This Desk2D build does not include AI agent (MCP) support."** — install a Desk2D build with
  AI-agent support.
- **Microsoft Store edition** — in-app chat pairs with the current executable for the session.
  Store updates change its path. To register a permanent connection from another AI app, use the
  installer edition from desk2d.com.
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
- **Antigravity does not show Desk2D after Connect** — Connect writes the file the current
  Antigravity reads (`.gemini/config/mcp_config.json` in your user folder). Where that file lives has
  changed between Antigravity versions: if yours keeps it elsewhere, open Antigravity's own MCP
  settings, choose to edit the raw configuration and paste the JSON from *Other AI apps* in the dialog.
- **"Desk2D is now in the settings of …, but its own command line does not list Desk2D"** — the AI
  app has probably changed where it keeps its MCP settings. Restart the app; if Desk2D is still
  missing, use **Copy message** instead (the agent then reads the current steps from
  [AI_AGENT_SETUP.md](AI_AGENT_SETUP.md)).
- **The agent cannot see a folder** — check the folder limit (`--workspace`) in the AI app's MCP settings.
- **A copied command line fails on a folder with `&`, `%` or `!` in its name** — the lines under *Set it up
  by hand* put such a folder in quotes, which is enough when the AI app's command is a program. Three
  cases no quoting can cover: PowerShell hands a folder without blanks on to a `.cmd` script without the
  quotes (so `&` splits the line there), cmd replaces `%NAME%` when such a variable exists, and an
  interactive bash or zsh reads `!` as its history sign. Use the **Connect** button or the settings-file
  lines (JSON / `config.toml`) instead; they take the folder as it is.
- **The row says "Switched off in the AI app"** — Desk2D is in the AI app's settings, but switched off
  there, so the app does not start it. **Update** switches it on again.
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
  tool_timeout_sec = 600
  ```

  (Leave the `default_tools_approval_mode` line out if Codex should ask before every Desk2D step.)
- **Codex says a Desk2D tool timed out** — Codex waits 60 seconds for a tool unless the Desk2D table
  in `config.toml` has `tool_timeout_sec` (Connect writes 600). Press **Update** next to Codex in the
  dialog, or add the line by hand.

## For developers

- Run `npm run test:lab:local-chat -- --exe <path>` on Windows with an MCP build. The default
  checks use a synthetic drawing and temporary WebView2 profile. Add
  `--providers codex,claude,antigravity` to send real test prompts using installed clients.
  Add `--image` to check a synthetic sketch and verify the radius read from its label.
  Add `--layout-model <id>` to test a real Codex repair of overlapping labels with a listed model.
  The test checks the final positions, preserved geometry and dimensions, and the visual review.
  This can consume quota. Login stays with the client. The panel uses a temporary per-turn MCP
  configuration, separate from the registration managed by Connect AI Agent.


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
