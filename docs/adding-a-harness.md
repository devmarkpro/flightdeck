# Adding a harness

A harness is a coding agent CLI, such as Claude Code or Codex.
Each one is a module in `core/harnesses/` that knows where its history lives and how to resume a session.

## The module

```js
// core/harnesses/example.mjs
export const harness = {
  id: "example",              // used in records, URLs and the backup; never change it
  name: "Example Agent",
  short: "Example",           // for narrow places such as a card header
  color: "#4fb3a9",           // its color everywhere in Flightdeck
  tint: false,                // true if its icon should take the theme color
  bin: "example",             // the command, or null if it can't be launched
  resume: ["--resume", "{id}"],
  fork: null,                 // null where it only forks in its own UI, or not at all
  apps: ["example"],          // names it reports in OSC 7501 or resume records
  scan,
};

async function scan({ home, env, cache, seen }) {
  return { found: true, sessions: [/* session records */] };
}
```

`{id}` is replaced with the session ID.
Use `{file|id}` for a harness that resumes from a transcript path, which uses the session's `file` when there is one.
Keep an action `null` rather than guessing a flag.

`scan` returns sessions matching `core/schema/session.schema.json`.
Use the helpers in `core/sessions/util.mjs` for reading JSONL (`readLines`, `parseLine`), SQLite (`openDb`), tokens (`addTokens`, `addDaily`) and the per-file `cache`, so an unchanged transcript isn't parsed twice.
Put a reader for the transcript's own format in the module, and test it with a fixture in `test/fixtures.mjs`.

## Register it

Add it to `HARNESSES` in `core/harnesses/index.mjs`, in the order it should appear.
The backup accepts records only from harnesses in that list.
Then run:

```sh
node tools/generate.mjs
node --test test/*.test.mjs
```

The generator writes the catalog into Herdr's mods and Rex's `flightdeck.lua`, so every host offers the new resume and fork commands.
In Herdr, check the session card's icon: the catalog points at Herdr's built-in `icons/<id>.svg`, which may not exist for a new harness.

Check the real arguments against the CLI version you use before relying on them.
A harness without a history reader can still show up through import cards (`~/.local/share/flightdeck/imports/`), as the README describes.
