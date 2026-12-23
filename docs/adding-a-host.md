# Adding a host

A host is a terminal app or multiplexer that Flightdeck runs in.
Each one is a folder under `hosts/`, found at run time, so adding one doesn't change `core/`.

## The folder

```text
hosts/<id>/
  host.json      what it is
  adapter.mjs    how to find it, install into it and read its agents
  ...            whatever the host loads: config files, plugins, themes
```

`host.json` follows `core/schema/host.schema.json`:

```json
{
  "$schema": "../../core/schema/host.schema.json",
  "id": "example",
  "name": "Example Terminal",
  "description": "One line on what Flightdeck adds to it.",
  "adapter": "adapter.mjs",
  "order": 30,
  "platforms": ["darwin", "linux"],
  "surfaces": ["command-palette"]
}
```

The `id` has to match the folder name and the adapter's `id`.
`order` decides where it appears in lists.

## The adapter

`adapter.mjs` default-exports an object.
Only `detect` and `installPlan` are required, and `capabilities` says which of the rest exist.

```js
export default {
  id: "example",
  name: "Example Terminal",
  capabilities: { agents: true, watch: false, focus: true, open: false },

  // Is it installed on this machine? Never start the host to find out.
  detect({ env, home, platform }) {
    return { installed: true, reason: "example found on PATH" };
  },

  // What to link into the host's config. The installer previews it, checks
  // for conflicts, and applies it with --apply.
  installPlan({ root, env, home, platform }) {
    return {
      home: "/path/to/the/host/config",
      links: [{ source: `${root}/hosts/example/flightdeck.conf`, dest: "/path/to/the/host/config/flightdeck.conf" }],
      files: [],   // { dest, content } written only when dest doesn't exist
      notes: [],   // things the person has to do themselves
      next: "One line on how to start using it.",
    };
  },

  // Live agents, each matching core/schema/agent.schema.json.
  async agents() { return []; },

  // Calls onChange whenever agents may have changed; returns a stop function.
  watch(onChange, { onError }) { return () => {}; },

  // Brings an agent's pane to the front. id is one of agents()'s ids.
  async focus(id) { return { focused: true }; },

  // Runs argv in a new tab in cwd.
  async open({ cwd, argv, label }) { return {}; },
};
```

Build agents from what the host itself reports.
Most modern terminals pass on OSC 7501 program status, which gives the state, and many record how to resume a program, which gives the harness and its session ID.
`parseResumeCommand` in `core/harnesses/index.mjs` turns a resume command into `{ harness, id }`, and `harnessForApp` maps an app name to a harness.
If the host exposes neither, say so with `capabilities.agents: false` rather than guessing from process names.

## Installing

`node install.mjs` lists every host whose `detect` says it's installed, and `--host <id>` picks one directly.
A link the plan names is created only where nothing exists yet, or where an older link already points into this checkout.
Anything else stops the install before it changes anything.

## Themes and the harness catalog

If the host needs its own theme format or a copy of the harness catalog, add a renderer to `tools/generate.mjs` and commit what it writes.
Add the host's id to `targets` in the theme files under `design/tokens/themes/` and to the `enum` in `core/schema/theme.schema.json`.

## Tests

`test/contracts.test.mjs` already checks that every host's `host.json` is valid and that it implements each capability it claims.
Add a test for the adapter with a recorded snapshot of the host's output, like the Rex tests do, so it runs without the host installed.
Add an install test that runs `install.mjs --host <id>` against a temporary home.
