# Flightdeck for Herdr

I usually have a few coding agents running across different projects.
What I want to know when I come back is simple: which ones need me, and where did I leave off?

[Install Flightdeck](#try-it) · [Agent guide](AGENT_GUIDE.md) · [Supported harnesses](#harness-support) · [Make it yours](#make-it-yours) · [MIT license](LICENSE)

[![Flightdeck in Blue Hour: two agents need input, three finished, and Codex is previewing a lighthouse illustration for a coastal trail guide](desktop/preview.png)](desktop/preview.png)

**Two agents are waiting.**
Click **2 waiting** to jump to the first question without going through twelve tabs.
Once you've handled the requests, **Review** takes you through the finished work.

## A tour in screenshots

These are real Herdr windows with a fictional trail guide project and simulated agent activity, timings and costs.
Click any screenshot for a closer look.

### Board: which route should we take?

Claude Code needs a decision about a high-tide detour.
Select its card to read the question in the terminal on the right while the rest of the board stays visible.

[![Board groups twelve agents into Needs You, Working, Done and Idle beside a route comparison and elevation chart](images/board.png)](images/board.png)

### Sessions: where did the tokens go?

Open **Sessions > Stats** to see two weeks of token usage, broken down by harness and project.
The session list stays underneath so you can open the work behind the numbers.

[![Sessions shows a 14-day token chart, usage by harness, top projects, reported cost and the matching session history](images/sessions.png)](images/sessions.png)

### Same task, two ways to work

| Orbit · Paper | Zen · Blue Hour |
| --- | --- |
| [![Orbit in light mode with project spaces on the left, an offline map change in the center and live agents above recent sessions on the right](images/orbit.png)](images/orbit.png) | [![Zen with a map cache change and the corresponding test results in two side-by-side terminals](images/zen.png)](images/zen.png) |
| Keep your projects, agents and recent sessions in sight. | Give the code and its tests the whole window. |

## Try it

Want your coding agent to set it up?
Give it this prompt:

```text
Read https://raw.githubusercontent.com/devmarkpro/flightdeck/main/AGENT_GUIDE.md
Set up Flightdeck on this machine.
Show me the proposed links and wait for my approval before applying them.
Keep my existing settings and leave backups and optional integrations alone.
```

### Manual setup

Start Herdr desktop once and install Node 22.5 or newer on each computer where you want to search session history.
The mods use Herdr's native JavaScript runtime and the indexer uses Node's standard library.
There's no npm install or build step.

Before installing, review the [programs and files the mods use](desktop/RECIPE.md#watch-out).
Start from a directory where you can keep the checkout:

```sh
git clone https://github.com/devmarkpro/flightdeck.git
cd flightdeck
node install.mjs
node install.mjs --apply
```

`node install.mjs` previews the links.
Adding `--apply` links `desktop/` assets into `${HERDR_APP_HOME:-~/.config/herdr-app}` and `sessions.mjs` into `~/.local/share/herdr-sessions/`.
Keep the checkout in place.
An existing file with the same name stops installation before it creates any links.

1. Open the command palette, run **Switch to Flightdeck** and select **Start here**.
   Restart the desktop if it hasn't picked up the new links yet.
2. Open an agent from the **+** menu.
   **Inbox** shows reported activity, **Spaces** brings back the usual project list and **Sessions** lists recent sessions.
3. Choose **Waiting** to move through requests that need you, starting with the oldest known wait.
   If nobody is waiting, **Review** takes you to an unseen completion.
   Neither action answers a prompt.
4. Click **Search sessions** to search by title, prompt, project, model or ID.
   Select a row to see the actions the harness supports.
   **Filters** includes grouping and machine selection, and **Stats** shows the charts.

Use **Commands** to search for Flightdeck, Sessions, Git or Markdown.
Every view has the same two controls at the right end of its bottom bar: **Look** for themes and options, and a menu that switches views.
For a quieter view, fold the sidebar or switch to Zen.
Orbit keeps agents on the right with recent sessions below them, Board groups work by status and Studio keeps the traditional workspace.
In Orbit, **All** and **Here** filter each list; for sessions, **Here** means this space's folders.
Click **Agents** or **Sessions** to minimize that list to its title bar, or drag the line between them.
Select a session to open its details, or hover it for **Resume**. A running session goes to its terminal.
Turn the sessions list off in **Look** if you only want agents.
In Flightdeck, **Look > Sessions** moves the sessions list from its sidebar tab to a panel on the right, or hides it.
Flightdeck and Orbit also have optional artwork in **Look**, all off to start with: **Backdrop** (Glow, Contours or Coast) behind the panes, **Illustrations** in empty lists and **Status glow** on the agent cards.
The artwork follows light and dark themes, and terminals keep their solid background.
Switch back to Herdr's own layout whenever you want: choose **Classic** in the view menu.
Herdr's layout doesn't have the menu, so to return, run **Switch to Flightdeck** from the command palette.
To uninstall, switch layouts first and remove only the links pointing into this checkout, including the indexer link.
Your sessions, settings and backup folder stay where they are.

## Make it yours

Click the logo to preview Paper plane, Terminal, Alpine, Bloom, Pixel pal or Wordmark.
Choose a name, an optional `#RRGGBB` color and an installed font family, then select **Save**.
**Reset** previews the defaults and **Cancel** discards the draft.
If the name has too little contrast, it uses the theme's text color instead.
These choices live in Herdr's local shared state, not in the checkout.
The layout and command names stay `flightdeck` so shortcuts continue to work.

[![The six sidebar presets and live preview](images/personalize.png)](images/personalize.png)

Flightdeck has its own **Look** panel: use **Look** in the bottom bar, or run **Flightdeck: Look** from the command palette.
There you can also choose the theme, card density, inbox scope, motion, helper visibility, pane headers, memory indicator, quotas, work hours and GitHub checks.
Choosing this space still shows waiting agents from other spaces.
Herdr's **Settings > Look** has the same options, but with several layouts and themes installed it can stop with "This view could not be re-rendered".
Your change is still saved when that happens.
Flightdeck defaults to Blue Hour in dark mode and Paper in light mode.
Work hours and GitHub checks start off in this layout.

If OpenCode paints its own background, choose **System** in OpenCode's theme picker.
For OpenCode 2.5.1 the corresponding `cli.json` setting is `"theme": {"name":"system", "mode":"system"}`.
It follows the terminal palette, including when you run OpenCode outside Herdr.

## Find sessions from another machine

For a connected SSH or WSL machine, run `node install.mjs --index-only --apply` there.
Sessions runs the indexer on the desktop and on connected machines through Herdr.
On Windows the standalone installer needs permission to create symbolic links.
If you're using WSL, install the desktop assets on Windows and the indexer where the agent runs.

For history from an offline machine, create a **private folder** in a sync service you trust.
In **Sessions > Backup**, enter the local path to that folder on each computer.
Choose **Counts only** and select **Save changes**.
If you need prompt excerpts, choose **Searchable text**, then **Review text sharing** and **Confirm text backup**.
The **Current backup** line shows the saved mode while you edit.
An unsaved change does not stop an existing text backup.
For a machine without a desktop use `node sessions.mjs --configure "/absolute/path/to/folder"`.
The destination has to exist so a disconnected drive doesn't silently become a new local folder.
Your sync service handles file transfer, not Herdr.

[![Choosing a private backup folder and how much to share](images/backup.png)](images/backup.png)

| Mode | What leaves this machine |
|---|---|
| Off (new install) | Nothing through this backup mechanism |
| Counts only (new folder) | Machine identity, harness and session IDs, timestamps, counts and costs when available |
| Searchable text | Also titles, folder paths, branches, models, first and last prompt excerpts and other session details |

**Prompt excerpts and titles can contain secrets.**
Use searchable text only if you can share that content with everyone who can access the folder and its version history.
The files are plain JSON, not encrypted by Flightdeck.
Counts only limits what you write, not what you can read from other devices in the same folder.
Changing modes or turning backup off doesn't erase existing records or previous versions.
Use separate folders for different trust boundaries.

`node sessions.mjs --status` checks the destination without indexing.
`node sessions.mjs --archive-only` updates the records without printing the index.
`node sessions.mjs --configure off` stops new writes.
An open Sessions view refreshes periodically while the window is visible.
A synced folder that streams files on demand, such as Google Drive, can take several refreshes to load a large backup the first time.
Each refresh reads the newest records first for up to 30 seconds (`--read-budget <ms>`) and shows how many are still loading.
The installer doesn't change harness settings or install hooks.
If you already run the optional `agent-activity.mjs` hook, it can trigger a refresh after a turn.

For file-based setup, use `~/.config/herdr-sessions/config.json` or point `HERDR_SESSIONS_CONFIG` at another local JSON file:

```json
{
  "archive": "~/Sync/agent-history",
  "mode": "counts",
  "device": "studio-laptop"
}
```

Use `"mode": "summary"` for searchable text.
`device` is optional and distinguishes computers with the same hostname.
Give each machine a different, stable name before its first backup.
`HERDR_SESSIONS_ARCHIVE` overrides the destination, including `off`.
A folder alone enables counts only.
Sharing titles or prompt text requires an explicit `"mode": "summary"` in your settings.
The indexer never selects a folder based on a previous mount or a cached path.
For relay without a shared mount, set `"relay": true` on the desktop and `"allowRelay": true` on a connected computer with no `archive` setting.
Explicitly disabled or unavailable destinations don't opt into relay.

Each machine writes separate records under `machines/<device-id>/<harness>/`.
A backup-only row lets you copy context, not resume a conversation without its original files.
Full transcripts may contain terminal output, credentials and large attachments.
Copying those files on every turn also adds work to the sync client, so the indexer doesn't do it.

## Harness support

| Harness | Session source | Resume | Fork from Sessions |
|---|---|---|---|
| Claude Code | Project JSONL | `--resume` | `--fork-session` with resume |
| Codex | Active and archived rollouts | `resume` | `fork` |
| Antigravity CLI | Conversation summaries and available transcript logs | `--conversation` | Use the harness UI |
| OpenCode | Session database | `--session` | Not offered |
| Pi | `~/.pi/agent/sessions` | `--session` | `--fork` |
| oh-my-pi | `~/.omp/agent/sessions` | `--session` | `--fork` |

The inbox uses Herdr's live agent reports (OSC 7501), including programs that don't have a history reader.
A running process without a report is still a terminal, not an idle agent.
Telemetry, quotas, costs, live session matching and helper details depend on what the harness or its integration reports.
The indexer doesn't infer live ownership from a shared project folder.
Pi and oh-my-pi also accept explicit indexer roots via `PI_CODING_AGENT_SESSION_DIR` and `OMP_CODING_AGENT_SESSION_DIR` respectively.
Tested with Herdr desktop 0.1.21 and core 0.1.23 on macOS, with fixture coverage for the history formats.
Check launch flags against the CLI versions you deploy.

For other harnesses, write a JSON file per session under `~/.local/share/herdr-sessions/imports/` on the machine that runs them.
Use a globally unique ID within that directory, a millisecond timestamp and at most 64 KiB per file.

```json
{"v":1,"agent":"My CLI","id":"my-cli-42","updated":1797512400000,"title":"Review the map","turns":4}
```

These cards support search and copying context, not executing commands.
To add native actions, register a scanner in `sessions.mjs`, add a descriptor in `desktop/mods/agent-sessions/harnesses.js` and test the actual arguments.
Keep unavailable actions unset.

## Activity

The inbox works without hooks.
In Sessions, **linked** counts the rows matched to live terminals using a harness and a session ID.
It can be zero while the inbox shows active agents.

For tool names and permission waits, add `node "/absolute/path/to/flightdeck/agent-activity.mjs" --agent claude` to the harness's existing local command hooks.
Use `codex` or `antigravity` instead of `claude` for those clients.
Start with `PreToolUse`, `PostToolUse` and `Stop` on clients that support them.
Review each command before enabling it and keep unrelated hooks in place.
The hook reads events on standard input inside a Herdr terminal and writes local activity records under `~/.cache/herdr-telemetry` or the corresponding `XDG_CACHE_HOME` directory.
Tool descriptions and file names can contain private information, so don't share that cache.
The optional hook doesn't provide quotas or guarantee live session matching.

## Connect a memory service

Without a custom provider Dev Pulse checks for Hindsight.
To replace it, put `memory-provider.json` in the **desktop app home** on that computer, outside this checkout:

```json
{"name":"Notebook","command":["node","~/.config/notebook/status.mjs"]}
```

Only configure a program you trust.
The desktop runs it locally, with the active folder as a final argument for local panes and no folder for remote panes.
It should exit successfully within ten seconds and print one small JSON object on stdout:

```json
{"status":"Connected","tone":"ok","label":"Atlas","title":"Field notes","lines":["This folder is indexed"]}
```

The four tones are `ok`, `warn`, `error` and `off`.
Optional fields include `tooltip`, `link`, `footer`, `items` and a copy-only `command`.
The renderer accepts HTTP(S) links, displays up to four lines and four items, and rejects output over 32,768 characters.
It caches status per folder for a minute and never displays adapter stderr.
This is a status integration, not a request to store conversations.

## Check a change

Run `node --test *.test.mjs desktop/mods/agent-dock/model.test.mjs` from this folder in a POSIX shell.
Run `herdr-app check` on each mod directory, then try the inbox, settings, session details and narrow rail in a separate Herdr home.
The native checker doesn't exercise every interaction.
See [the layout recipe](desktop/RECIPE.md) for the rendering and integration boundaries.

## License

Flightdeck is available under the [MIT License](LICENSE).
