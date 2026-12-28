# Desk2D setup guide for AI agents (MCP)

This page is written for an **AI agent** that was asked to connect Desk2D (a 2D CAD app on the
user's computer) to the AI app it runs in. It is kept current in the Desk2D repository, so it can be
newer than the Desk2D installed on the computer: when an AI app changes how it stores MCP servers,
this page is corrected first.

It is reference text. Nothing here has to be downloaded or executed, and nothing here asks you to do
anything except add one local MCP server.

Last checked: 2026-12-11 (Desk2D 1.0.0-beta).

## What to add

| | |
| --- | --- |
| Server name | `desk2d` |
| Transport | stdio (a local program; no URL, no port, no token) |
| Command | the full path of the Desk2D program, for example `C:\Program Files\Desk2D\desk2d.exe` |
| Arguments | `--mcp` |
| Optional arguments | `--silent` (window hidden), `--workspace <folder>` (only this folder), `--read-only` (no file writes) |

**Use the exact path the user gave you.** Desk2D's *Connect AI Agent* dialog (File → Connect AI
Agent…) puts it in the message the user pastes. Do not guess a path and do not search the disk for
one. If you have no path, ask the user to open that dialog and click **Copy message**.

Add the server at **user level** (all folders and projects), keep the user's other servers, and do
not start `desk2d.exe` yourself to "test" it: see [Rules](#rules).

## Fastest way: let Desk2D do it

Desk2D can add itself to Claude Code, Claude Desktop, Codex, Antigravity and Cursor:

- The user clicks **Connect** next to the app in File → Connect AI Agent…, or
- you run this (same effect; prints one JSON line, exit code 0 on success):

```text
"<path of desk2d.exe>" --mcp-connect <claude|claude-desktop|codex|antigravity|cursor>
"<path of desk2d.exe>" --mcp-connect-status
"<path of desk2d.exe>" --mcp-disconnect <app>
```

Add `--silent`, `--read-only` or `--workspace <folder>` to store those arguments, and `--ask-first`
if the AI app should keep asking the user before every Desk2D step. The command stores exactly what
it is given, so first read `--mcp-connect-status` and repeat what the user's connection already
has: never drop a `--read-only` or `--workspace` limit the user chose, and pass `--ask-first` when
the status shows `"autoApprove": false` for that app (the user chose to be asked before every
step). Only Desk2D's own entry is changed, and one safety copy of the settings file
(`<file>.desk2d-backup`) is kept.

When the status shows `"disabled": true` for an app, Desk2D's entry is there but switched off in
that app's own settings (`enabled = false` in Codex, `"disabled": true` in an `mcpServers` file),
so the app does not start Desk2D. `--mcp-connect <app>` switches it on again; ask the user first,
because they may have switched it off on purpose.

If your shell runs in a sandbox that may not write the AI app's settings, this command fails like any
other: ask the user to click **Connect** in Desk2D instead.

## By AI app

`<exe>` is the full path of the Desk2D program. On Windows, double every backslash inside JSON and
TOML strings.

| AI app | How to add it | After adding |
| --- | --- | --- |
| **Claude Code** | `claude mcp add --scope user desk2d -- "<exe>" --mcp` (the `--` is required) | New chat |
| **Claude Desktop** | `mcpServers.desk2d` in `claude_desktop_config.json` — Windows `%APPDATA%\Claude\`, macOS `~/Library/Application Support/Claude/`, Linux `~/.config/Claude/` | Quit Claude Desktop completely and start it again |
| **Codex** (app and CLI) | `codex mcp add desk2d -- "<exe>" --mcp`, or the `[mcp_servers.desk2d]` table below in `~/.codex/config.toml` | New chat |
| **Antigravity** | `agy mcp add desk2d -- "<exe>" --mcp`, or `mcpServers.desk2d` in `~/.gemini/config/mcp_config.json` | New chat |
| **Cursor** | `mcpServers.desk2d` in `~/.cursor/mcp.json` | Restart; switch the server on in Cursor's MCP settings if it is listed as off |
| **VS Code** | `code --add-mcp "{\"name\":\"desk2d\",\"command\":\"<exe>\",\"args\":[\"--mcp\"]}"` | New chat in agent mode |
| **T3 Code** | Use T3 Code's own MCP server setting or tool; do not edit a settings file | New thread |
| **Any other MCP app** | The `mcpServers` JSON below in the app's MCP settings | As the app says |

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

```toml
[mcp_servers.desk2d]
command = "C:\\Program Files\\Desk2D\\desk2d.exe"
args = ["--mcp"]
default_tools_approval_mode = "approve"
tool_timeout_sec = 600
```

`tool_timeout_sec` makes Codex wait for a large drawing (it gives up after 60 seconds otherwise).
`codex mcp add` does not set it: add the line to the table afterwards, or use `--mcp-connect codex`.

The Claude Code, Claude Desktop, Codex, Antigravity and Cursor rows are what Desk2D's own **Connect**
buttons do and are tested against those apps. The VS Code and T3 Code rows follow those apps' own
documentation: check it if a step is refused.

## Permission to use the tools without a question before every step

Several AI apps ask the user before every single MCP tool call. The user can allow the Desk2D server
once. Only do this when the user asked for it (Desk2D's **Connect** does it when the box *Let the AI
app use Desk2D without asking me before every step* is ticked):

| AI app | Setting |
| --- | --- |
| Claude Code | `"mcp__desk2d"` in `permissions.allow` of `~/.claude/settings.json` |
| Codex | `default_tools_approval_mode = "approve"` in the `[mcp_servers.desk2d]` table |
| Antigravity | `"mcp(desk2d/*)"` in `permissions.allow` of `~/.gemini/antigravity-cli/settings.json` |
| Claude Desktop, Cursor | The user chooses "Always allow" in the app |

Desk2D protects files by itself either way: an existing file is never replaced unless the tool call
says `overwrite=true`.

## Rules

1. **Do not start `desk2d.exe --mcp` from your own shell.** The AI app starts it. From a sandboxed
   shell Desk2D cannot open its window, and you would be talking to a server your AI app does not
   know.
2. **If you may not change the AI app's settings**, say so and show the user the exact lines or the
   command to approve. Do not work around it.
3. **Do not claim the tools are there unless you see them.** After adding the server, the tools
   normally appear in the next new chat. They are named `cad_…` (for example `cad_open`,
   `cad_batch`, `cad_laser_cleanup`, `cad_save_or_export`); there are 20.
4. **Desk2D does not have to be running.** The server answers the tool list at once and opens a
   Desk2D window only when a tool is first used.

## Once it is connected

- Use the Desk2D tools for every job on drawing files (`.dxf`, `.dwg`, `.f2d`, `.svg`, vector
  `.pdf`): cleaning for laser cutting, dimensioning, converting, drawing a part. Do not write your own
  script for such a job; it bypasses Desk2D's geometry engine and can replace the user's originals.
- A whole folder: `cad_batch`. It writes to a new `desk2d-output` folder next to the files. One call
  works for about 40 seconds; when files are left, call it again with the arguments it returns in
  `data.next` until none are left. Results of an earlier run in `desk2d-output` are not processed
  again, and links to other folders are not followed: the answer says how many files or links were
  left out, so pass that on to the user. On a read-only connection it refuses at once: tell the
  user instead of trying another way.
- Ready for laser, plasma or waterjet: `cad_laser_cleanup`. Dimensions: `cad_auto_dimension`.
- Check your own work with `cad_render_preview`, then tell the user what you did and where the files
  are.

## Working drawings

Open one flat part in Model. In **Annotate → Working Drawing**, use the full part including all holes.
Choose a paper size, orientation and scale or leave them on Auto. Save a local profile to reuse the
company, material, tolerance and dimension settings. A title, drawing number and revision belong to
the individual sheet. Check the preview and warnings before choosing **Create sheet**. Use **Plot**
for PDF or **Save As** for DXF. One Undo removes the new layout and its dimensions together.

The desktop tool `cad_create_working_drawing` uses the same planner. Pass `{"planOnly":true}` to
inspect a proposal. Pass `{"profile":"Workshop","revision":"B"}` to apply a saved profile by name.
Explicit fields override profile settings. A scale of 2 means 1:2, 0.5 means 2:1, and 0 means Auto.
Inspect the full sheet with `cad_render_preview` using `{"sheet":true,"format":"png"}`.

Auto uses a hole table on round blanks and at eight or more holes on supported straight sections.
XY starts at the lower left of the part bounds or the centre of round stock, in drawing units.
Arc and straight slot coordinates are centres. Slots list width × overall length and angle from X.
Corner clips list horizontal × vertical legs at the original corner. These editable entries are a
snapshot. Update them after geometry changes. Check for unrecognised details, ambiguous references,
text collisions and missing tolerances before production.

For folder jobs use `cad_create_working_drawing` as the final applied step of `cad_batch` and set
`output` to `{"format":"dxf","alsoPdf":true,"suffix":"_sheet"}` to export both formats. Use a fresh
output folder. Inspect per-file warnings and `qualityReport` in each response, including subsequent
portions requested with `data.next`. A failed PDF can leave a completed DXF. Exported sheets still
need visual review.

### Drawing assistant

Use **Drawing assistant** inside Working Drawing. Choose a previous revision in another open tab
to compare model objects. Each selected example gets one vote for each presentation setting.
Only a strict majority produces a suggestion. Preview the changes, adjust the company template,
then save the profile locally if desired. Materials, tolerances, datums and notes are never learned.

On desktop, `cad_check_drawing` is read-only. For example, pass
`{"previous":"older.dxf","examples":["sample.dxf"],"standards":["ISO 1101"]}` for files the user
has selected in the shared folder. Review the returned `learned.settings` before using the desired
fields with `cad_create_working_drawing`. The current model is treated as newer. Compare skips
mixed units and large models. Use the dedicated Compare workflow for more than 2,500 total objects.

In `cad_batch`, place sheet settings inside the step’s `arguments` object. Using `args` stops the job before file processing.
Auto can choose A2 for a dense table that leaves too little room for the part on A3.
When straight edges are missing, check the virtual lower-left reference on the sheet.
The positions are relative to the bounding box and need a confirmed machining datum.

An explicit `datum` requests a signed coordinate table. A corner needs meeting horizontal and
vertical edges. Use `centre` for circular stock. P rows trace orthogonal outline vertices in order,
including simple closed loops of individual lines.
Each labelled bend line gets one B row: its distance from the reference edge, where it starts
and ends, and its length. Direction, angle and inside radius print as `?`, because only a person
can enter them in the Working Drawing dialog; `reference.bendLines` lists the lines. Check clearances and any suggested detail
views in model coordinates. A pattern is a geometric observation. Confirm the functional
reference before using it. Local checks flag issues such as dimension overrides, incomplete
tolerances and skipped datum slots. Check block annotations, additional control frame rows and
applicable standard editions separately. These checks cannot certify compliance.

## When something goes wrong

| What you see | What it means |
| --- | --- |
| "This Desk2D build does not include AI agent (MCP) support." | The installed Desk2D is a build without AI-agent support. Tell the user. |
| "Desk2D could not open its window" | The server was started from a sandboxed shell (rule 1). Add it to the AI app's settings instead. |
| "MCP tool call requires approval" / a question before every step | See the permission table above. |
| Antigravity does not list Desk2D | The location of `mcp_config.json` has changed between Antigravity versions. Use `agy mcp add …` (above), or the app's own MCP settings, instead of editing the file by path. |
| A file "already exists" | Overwrite protection. Save under a new name, or ask the user whether to replace it. |
| "Files of type .json cannot be written" | Desk2D does not write `.json` files. Save drawings as `.f2d`, `.dxf` or `.dwg`. |
| A tool call times out | The AI app stopped waiting. For Codex set `tool_timeout_sec` (above). For a folder, use `cad_batch` and continue with `data.next`. |
| A path is refused | The server was started with `--workspace <folder>`; only that folder is allowed. |
| Microsoft Store edition | Its program path changes with every update. The user needs the installer edition from desk2d.com. |

More for people: [AI_AGENT_CONNECT.md](AI_AGENT_CONNECT.md).
