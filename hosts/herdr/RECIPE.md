# Flightdeck

Keep the terminal in the center and put the next decision in the top left.
One sidebar switches between live tasks, projects and recent sessions.

![Flightdeck with simulated work in a native Herdr window](../../docs/images/preview.png)

## What you see

The sidebar starts at 292 px and shares a 46 px top row with the tabs.
Below it, a paper plane, a name and a count sit next to the most urgent action.
The inbox groups tasks by status and shows the project on the second line of a compact row.
An outlined card with a `!` marks a wait, a ring (a square with motion off) marks work in progress and a check marks an unseen completion.
Idle rows fold when there is other work unless you've chosen otherwise.
The terminal uses 10 px vertical and 14 px horizontal padding.
A 34 px strip below the terminal holds commands, Git, telemetry, memory and docs as space allows, and always ends with Look and the view menu.
Blue Hour uses a dark blue background, mint selection accents and apricot for requests that need attention.

## How it behaves

Click the name to personalize it or **Start here** for the guide.
Selecting a task focuses the original terminal, including tasks on connected machines.
Hover or focus a row to reveal pin and detail controls.
Keep rows in place under the pointer so a state change doesn't move a click to a different task.
The waiting action cycles through requests before offering completed work for review.
The narrow rail keeps status, view switching and history available.
Use the command palette for Flightdeck actions and the usual Herdr shortcuts for next and previous agent.

## Built from

`layouts/flightdeck.json` puts a sidebar column and a work column in a resizable row.
The sidebar uses the shipped `sheet-side` top, spaces and footer views, with `agent-dock` providing navigation, the inbox, tools and dialogs.
The `flight-views` stack switches between `inbox`, `spaces` and `sessions` via `layout.select`.
The `sessions` option hides that tab or shows the `flight-sessions` panel beside the terminals instead.
`agents()`, `terminals()` and `focused()` supply state and `agent.focus` changes the target.
The work column uses `sheet-tabs`, `sheet-pane`, Files and Changes, with `dev-pulse` below it.
`agent-sessions` opens in a dialog, pane or tab and `md-preview` handles Markdown links.
`agent-board` is for the alternate Board layout.
The logo variants are local SVGs or text, colored by theme role unless overridden.

## Watch out

These mods can run programs and read files on local and connected machines.
Sessions invokes the separate Node indexer, which reads local session histories, maintains caches and writes only configured backups.
Dev Pulse reads sidecars, calls Git and harness tools, can query GitHub through `gh`, checks memory status and optionally reads local ActivityWatch data.
Other layouts have different defaults.
Keep providers, per-machine paths, launch preferences and private data out of the shared package.
Use virtual rows for session lists and native motion for indicators.
Don't parse logs on a render or poll for animation.

## Done when

Switch from Flightdeck to Orbit and back without losing the terminal.
Check the waiting action with tasks in two spaces, then fold and expand the sidebar.
Check the guide, logo preview, reset, settings and search in a real window.
A missing provider or indexer must not stop the inbox.
An archived-only result must never launch a resume command locally.
