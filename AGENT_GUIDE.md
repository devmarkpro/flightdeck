# Flightdeck: agent guide

Flightdeck works with two hosts.
For **Herdr desktop** (not the `herdr` terminal UI) it's a set of layouts and mods.
For **Rex** it's a command palette module.
Ask which one the user wants if both are installed and they didn't say.
Use this guide for a local install, or skip to [the relevant task](#only-when-asked) if it's already installed.
Resolve links from the repository root and read only the section needed for the task.

## Install locally

1. Check `node --version` and `git --version`, and `herdr-app --version` and `hc --version` for Herdr or `rex --version` for Rex.
   If needed, use the official [Herdr desktop](https://herdr.dev/download/) and [Node](https://nodejs.org/en/download) installers with the user's permission.
   Use a current Node LTS (22.5+ for SQLite) and start Herdr once.
   On Windows, check that the user can create symbolic links.
2. Check `HERDR_APP_HOME` (default `~/.config/herdr-app`) and any existing Flightdeck links.
   For Rex, check `REX_CONFIG` (default `~/.config/rex`) and whether `init.lua` exists.
   Reuse an existing checkout and run `node install.mjs --host <herdr|rex>` there to preview missing links.
   If a link points to another installation, ask before changing it.
   For a new install, run the following from a directory the user wants to keep:

   ```sh
   git clone https://github.com/devmarkpro/flightdeck.git
   cd flightdeck
   node install.mjs --host herdr   # or --host rex
   ```

3. Review the proposed links and [what the mods can access](hosts/herdr/RECIPE.md#watch-out).
   The installer links the host's files, the session indexer and the `flightdeck` command directly to the checkout.
   For Rex it creates `init.lua` only when there is none, and otherwise prints the line to add; add it yourself only with permission.
   There's no package install or build step.
   If a destination is in use, stop and show the conflict instead of overwriting it.
4. Once authorized, run `node install.mjs --host <herdr|rex> --apply` from the repo root.
   For Rex, run `rex config reload` and check `rex config check` reports no errors.
   Keep existing settings, keys, launch commands and hooks intact.
   Don't enable backups, install providers or inspect session history as part of setup.

## Verify and hand over

- Run `node install.mjs` again and check that no links remain to create.
  Run `flightdeck doctor` for a summary and `flightdeck backup status` to check backup state without indexing.
  Summarize paths with `~` and keep session content out of chat.
- In a running desktop, note the current layout with `herdr-app status`.
  If the user wants to switch, run `herdr-app do layout.switch --name flightdeck` or run **Switch to Flightdeck** from the command palette.
  Check `herdr-app status` again for `layout: flightdeck` and any errors.
  If the window isn't available, report the links as installed and activation as unverified.
  For a mod error, check its directory, for example `herdr-app check hosts/herdr/mods/agent-dock`.
- In Rex, open the command palette and search for `Flightdeck`, then run **Flightdeck: Orbit** to open the panel.
  Run `flightdeck agents --host rex` to see what Flightdeck sees.
  If going to an agent in another tab doesn't switch tabs, Rex's **Remote Control** (Settings > General) is off; tell the user rather than changing it.
- Show **Start here**, **Inbox** and **Spaces**.
  **Waiting** focuses a request without answering it; **Review** opens finished work.
  Use **Commands** and search for `Flightdeck` to find actions without guessing shortcuts.
  **Sessions** searches history, including connected machines, and can refresh configured backups.
  An empty inbox is normal until an agent reports its status.

## Only when asked

| Task | Read or do this |
|---|---|
| Name, logo, colors, font | Click the sidebar name, preview, then save. See [personalization](README.md#make-it-yours). |
| Layout, density, motion, scope | In Herdr, use **Flightdeck: Look** in the command palette. Check [available options](hosts/herdr/layouts/flightdeck.json) before changing settings. |
| Rex keys | Pass `keys` to `require("flightdeck").setup{}` in the user's `init.lua`, with permission. See [Rex](README.md#rex). |
| Resume, fork or add a harness | Check [harness support](README.md#harness-support). A backup alone can't resume a session. |
| SSH, WSL or sync | Follow [machine setup](README.md#find-sessions-from-another-machine). Preview `node install.mjs --index-only` on the agent host and add `--apply` once approved. Get separate consent for sharing plain-text prompt excerpts. |
| Memory or activity | Read [provider setup](README.md#connect-a-memory-service) or [activity hooks](README.md#activity). Keep credentials and adapters outside the checkout. |
| Change a mod | Consult [the layout recipe](hosts/herdr/RECIPE.md#built-from) and the installed app home's `AGENTS.md` and type definitions. Run [the checks](README.md#check-a-change) in isolation. |

To undo an install, return to the previous layout and remove only links you verified belong to this checkout, with permission.
Never reset Herdr or Rex, stop their servers or delete sessions to fix a layout.
For a new host or harness, read [the architecture](docs/ARCHITECTURE.md) first.
