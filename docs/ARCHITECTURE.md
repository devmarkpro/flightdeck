# Architecture

Flightdeck answers two questions about coding agents: which ones need me, and where did I leave off.
It started as a set of Herdr layouts and now runs in more than one terminal app, so this page describes the parts that every host shares and where a host plugs in.

## Layout

```text
core/                 shared by every host, Node standard library only
  sessions/           the indexer, backup archive and relay
  harnesses/          one module per harness: history scanner and resume/fork commands
  activity/           the optional hook that records what an agent is doing right now
  schema/             JSON Schemas for everything the CLI prints, and a small validator
  cli.mjs             the `flightdeck` command
  hosts.mjs           finds hosts/*/host.json and loads each adapter
  install.mjs         plans and applies links for core and each host
  paths.mjs           config, cache and data locations, with the older herdr-sessions names
hosts/
  herdr/              layouts, mods and themes that run inside Herdr's window
  rex/                Lua for Rex's command palette, Ghostty themes, and the adapter
panels/               terminal panels such as Orbit, drawn by Flightdeck in a pane of their own
design/tokens/        themes as data (terminal palette plus UI roles)
tools/generate.mjs    renders the harness catalog and themes into each host's format
bin/flightdeck        the command, linked into ~/.local/bin by the installer
test/                 node --test suites
```

## How the parts fit

```mermaid
flowchart LR
  subgraph core
    H[harnesses] --> I[indexer]
    I --> A[archive]
    CLI[flightdeck CLI]
  end
  I --> CLI
  R[hosts/rex/adapter.mjs] --> CLI
  T[design/tokens] --> G[tools/generate.mjs]
  H --> G
  G --> HM[Herdr mods and themes]
  G --> RL[Rex Lua and themes]
  CLI --> RL
  I --> HM
```

The `flightdeck` command is the seam.
Every command prints JSON described by a schema in `core/schema/`, so a frontend depends on the output and never on how it's produced.
Rex's Lua calls it, and so can anything else, in any language.
Herdr's mods are the exception because they run inside Herdr's own JavaScript runtime and already have Herdr's live agent reports, so they import the generated catalog and run the indexer directly.

| Command | Prints | Schema |
|---|---|---|
| `flightdeck sessions` | Session history from every harness, plus the backup with `--read-archive` | `session-index` |
| `flightdeck agents [--follow]` | Live agents from every host that can report them | `agents` |
| `flightdeck harnesses` | Names, colors and resume/fork templates | `harness-catalog` |
| `flightdeck hosts` | Each host, whether it's installed, and what it can do | `host` |
| `flightdeck focus`, `open`, `resume` | The result of acting on a host | |
| `flightdeck backup`, `doctor`, `version` | Backup state, a health check, versions | |

## Decisions

**One registry for harnesses.**
Each harness is a module in `core/harnesses/` that owns both its history scanner and the arguments that resume or fork a session (`{id}`, or `{file|id}` for harnesses that resume by file).
Before this, the same commands lived in three places and drifted.
`tools/generate.mjs` renders the registry into Herdr's `harnesses.js` and the block inside Rex's `flightdeck.lua`, and `node --test` fails if either is out of date.

**One agent model.**
A host adapter turns its own view of running programs into the `agent` schema: a state from OSC 7501 (`blocked`, `working`, `done`, `idle`, `error`), the harness and its session ID from the host's resume records, a location (session, window, pane) and the hook's activity.
Rex reports all of this natively, so its adapter needs no hook to show an agent, and uses the hook only for the running tool and subagents.

**Hosts are folders.**
A host is `hosts/<id>/host.json` plus `adapter.mjs`, found at run time.
The installer, the CLI and the tests discover hosts, so adding one doesn't touch `core/`.
See [adding a host](adding-a-host.md).

**Themes are data.**
`design/tokens/themes/*.json` holds each theme's terminal palette and its UI roles (surface, accent, working, blocked, done and the rest).
The generator writes a Herdr theme and a Ghostty palette for Rex from each, and a test checks that every text and status role keeps at least 4.5:1 contrast on its surfaces.

**Nothing is copied into place.**
The installer links files from this checkout, so `git pull` updates every host.
It only replaces links that already point into this checkout, removes ones whose target is gone, and stops on anything else.
It never edits a file it didn't create: for Rex it writes `init.lua` only when there isn't one.
It records the checkout and the Node that ran it in `~/.local/share/flightdeck/install.json`, because Rex runs Flightdeck's Lua inside its server, without the user's shell or `PATH`.

**Older installs keep working.**
Settings, caches and import folders moved from `herdr-sessions` to `flightdeck` names.
`core/paths.mjs` reads the old ones when the new ones don't exist, moves the session cache once, and accepts the old environment variables.
`sessions.mjs` and `agent-activity.mjs` at the root are one-line shims for hooks and links made before `core/` existed.

## Limits

Rex doesn't let other programs draw native UI inside its window.
Its block plugins can only provide terminal or byte data, so anything Flightdeck draws inside Rex is a terminal program in a pane, placed with Rex's layout API (`session.new_split`, `session.new_window`, `session.new_layer`).
That's what `panels/` is: `flightdeck panel orbit` draws with Node's standard library, reads agents through the host adapter and sessions through the indexer, and the Rex palette action splits the tab to start it.
Panels take their colors from `design/tokens/` and set the pane's own default colors to match, so they look the same whatever theme the terminals use.

A Rex script can only call methods on the session it runs in until it calls `session.attach_all`, so every script that looks across sessions starts with it.

Going to an agent in another Rex tab is a client action, which Rex allows only with **Remote Control** on.
Without it the pane is focused in its session, but the app keeps showing the tab you were on.

Herdr's live agent reports aren't readable from outside its window, so `flightdeck agents` lists Herdr as unavailable rather than guessing.
