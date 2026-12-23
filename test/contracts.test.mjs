// The contracts every frontend depends on: schemas, the harness registry, the
// generated catalogs and themes, host adapters, and the neutral paths.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { catalog, HARNESSES, harnessForApp, parseResumeCommand, sessionArgs, sessionCommand } from "../core/harnesses/index.mjs";
import { loadHosts } from "../core/hosts.mjs";
import { validate } from "../core/schema/validate.mjs";
import { chooseSession, normalizeSnapshot, pwdPath } from "../hosts/rex/adapter.mjs";
import { stale, themes } from "../tools/generate.mjs";
import { makeHome } from "./fixtures.mjs";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), "flightdeck-contract-"));
const posix = process.platform !== "win32";
const node = (args, env) => spawnSync(process.execPath, args, { env: { PATH: process.env.PATH, ...env }, encoding: "utf8" });

test("the indexer's output matches its schema, sessions and all", () => {
  const { home } = makeHome();
  const r = node([path.join(root, "core/sessions/indexer.mjs")], { HOME: home, USERPROFILE: home });
  const out = JSON.parse(r.stdout);
  assert.ok(out.sessions.length >= 4);
  assert.deepEqual(validate(out, "session-index.schema.json"), []);
});

test("the harness registry is complete, unique, and its catalog matches the schema", () => {
  const ids = HARNESSES.map((h) => h.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const h of HARNESSES) assert.equal(typeof h.scan, "function", h.id);
  assert.deepEqual(validate({ v: 1, harnesses: catalog() }, "harness-catalog.schema.json"), []);
  const r = node([path.join(root, "bin/flightdeck"), "harnesses"], { HOME: temp() });
  assert.deepEqual(JSON.parse(r.stdout).harnesses, catalog());
});

test("resume and fork come from one template per harness", () => {
  assert.deepEqual(sessionCommand({ harness: "claude", id: "u1" }, "fork"), ["claude", "--resume", "u1", "--fork-session"]);
  assert.deepEqual(sessionArgs({ harness: "pi", id: "p1", file: "/a b.jsonl" }), ["--session", "/a b.jsonl"]);
  assert.deepEqual(sessionArgs({ harness: "pi", id: "p1" }), ["--session", "p1"]);
  assert.equal(sessionArgs({ harness: "opencode", id: "o" }, "fork"), null);
  assert.equal(sessionArgs({ harness: "claude", id: "u1", backup_only: true }), null);
  assert.equal(sessionCommand({ harness: "imported", id: "x" }), null);
  assert.equal(sessionArgs({ harness: "nope", id: "x" }), null);
});

test("a host's resume record names the harness session, and nothing else does", () => {
  assert.deepEqual(parseResumeCommand(["claude", "--resume", "10ba6f71-d784"]), { harness: "claude", id: "10ba6f71-d784" });
  assert.deepEqual(parseResumeCommand(["/opt/bin/claude", "--model", "x", "--resume", "abc"]), { harness: "claude", id: "abc" });
  assert.deepEqual(parseResumeCommand(["codex", "resume", "r-1"]), { harness: "codex", id: "r-1" });
  assert.deepEqual(parseResumeCommand(["opencode", "--session", "ses_1"]), { harness: "opencode", id: "ses_1" });
  assert.equal(parseResumeCommand(["claude", "--continue"]), null);
  assert.equal(parseResumeCommand(["claude", "--resume", "--fork-session"]), null);
  assert.equal(parseResumeCommand(["vim", "--resume", "x"]), null);
  assert.equal(parseResumeCommand(null), null);
  assert.equal(harnessForApp("claude-code"), "claude");
  assert.equal(harnessForApp("ANTIGRAVITY"), "antigravity");
  assert.equal(harnessForApp("cargo"), null);
});

test("generated catalogs and themes match their sources", () => {
  assert.deepEqual(stale(), [], "run node tools/generate.mjs");
});

// WCAG relative luminance contrast.
function contrast(a, b) {
  const lum = (hex) => {
    const [r, g, bl] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

test("every theme is valid, and its text and status colors are readable on its surfaces", () => {
  const all = themes();
  assert.ok(all.some((t) => t.appearance === "dark") && all.some((t) => t.appearance === "light"));
  for (const t of all) {
    assert.deepEqual(validate(t, "theme.schema.json"), [], t.id);
    for (const surface of ["background", "surface", "chrome"]) {
      for (const role of ["foreground", "muted", "accent", "working", "blocked", "done"]) {
        assert.ok(contrast(t.ui[role], t.ui[surface]) >= 4.5, `${t.id}: ${role} on ${surface} is ${contrast(t.ui[role], t.ui[surface]).toFixed(2)}`);
      }
      assert.ok(contrast(t.ui.dim, t.ui[surface]) >= 3, `${t.id}: dim on ${surface}`);
    }
    assert.ok(contrast(t.ui.accent_foreground, t.ui.accent) >= 4.5, `${t.id}: text on accent`);
    assert.ok(contrast(t.terminal.foreground, t.terminal.background) >= 7, `${t.id}: terminal text`);
  }
});

test("every host has a valid manifest and an adapter that keeps the interface", async () => {
  const hosts = await loadHosts(root);
  assert.deepEqual(hosts.map((h) => h.id), ["herdr", "rex"]);
  for (const h of hosts) {
    const { manifest, adapter } = h;
    assert.deepEqual(validate(manifest, "host.schema.json"), [], h.id);
    for (const fn of ["detect", "installPlan"]) assert.equal(typeof adapter[fn], "function", `${h.id}.${fn}`);
    for (const [cap, on] of Object.entries(adapter.capabilities)) {
      const fn = cap === "agents" ? "agents" : cap;
      if (on) assert.equal(typeof adapter[fn], "function", `${h.id} claims ${cap}`);
    }
  }
});

// A snapshot as snapshot.lua returns it, including Lua's habit of encoding an
// empty list as {}.
function snapshotFixture() {
  const b = (n) => `block:00000000-0000-4000-8000-00000000000${n}`;
  return {
    v: 1,
    sessions: [
      {
        session_id: "session:s1",
        label: "trail-guide",
        active_window_id: "window:w1",
        windows: [
          { window_id: "window:w1", label: "Map", focused_block_id: b(1) },
          { window_id: "window:w2", label: "Tests", focused_block_id: b(2) },
        ],
        blocks: [
          {
            block_id: b(1), window_id: "window:w1", label: "shell",
            status: { records: [{ state: "working", app: "claude-code", effective_app: "claude-code", msg: "Drawing the coast", updated_at: "2026-12-23T20:00:00Z" }] },
            resume: { records: [{ chosen: true, command: ["claude", "--resume", "c-123"], cwd: "/work/trail" }] },
            pwd: { pwd: "file://host/work/trail%20guide" },
            title: { title: "claude" },
          },
          {
            block_id: b(2), window_id: "window:w2", label: "shell",
            status: { records: [{ state: "blocked", kind: "permission", app: "codex", msg: "Run the tests?", updated_at: "2026-12-23T19:00:00Z" }, { id: "helper", state: "working" }] },
            resume: { records: {} },
            pwd: { pwd: "file://host/work/trail" },
            title: {},
          },
          // A plain shell: a terminal, not an agent.
          { block_id: b(3), window_id: "window:w2", label: "shell", status: { records: {} }, resume: { records: {} }, pwd: { pwd: "file://host/work" }, title: {} },
        ],
      },
      { session_id: "session:s2", label: "notes", windows: {}, blocks: {} },
    ],
  };
}

test("Rex panes become agents in the shared shape, and plain shells don't", () => {
  const dir = temp();
  fs.writeFileSync(
    path.join(dir, "rex-00000000-0000-4000-8000-000000000001.activity.json"),
    JSON.stringify({ v: 1, ts: 1797000000, tools: { t1: { name: "Bash", label: "Run tests", since: 1797000000 } }, subagents: { a: {} }, blocker: null, compactions: 2 }),
  );
  const agents = normalizeSnapshot(snapshotFixture(), { activity: dir });
  assert.equal(agents.length, 2);
  for (const a of agents) assert.deepEqual(validate(a, "agent.schema.json"), [], a.id);
  const [claude, codex] = agents;
  assert.equal(claude.harness, "claude");
  assert.equal(claude.session_id, "c-123");
  assert.equal(claude.cwd, "/work/trail guide");
  assert.equal(claude.location.focused, true);
  assert.deepEqual(claude.activity, { tool: "Run tests", waiting: null, subagents: 1, compactions: 2, updated_at: 1797000000000 });
  assert.equal(codex.state, "blocked");
  assert.equal(codex.kind, "permission");
  assert.equal(codex.helpers, 1);
  assert.equal(codex.session_id, null);
  assert.equal(codex.location.window_label, "Tests");
  assert.equal(codex.location.focused, false);
});

test("a new agent tab goes where that folder already is, else a session named after it", () => {
  const snap = snapshotFixture();
  assert.deepEqual(chooseSession(snap, "/work/trail"), { session_id: "session:s1" });
  assert.deepEqual(chooseSession(snap, "/elsewhere/notes"), { session_id: "session:s2" });
  assert.deepEqual(chooseSession(snap, "/elsewhere/new-thing"), { create: "new-thing" });
  assert.equal(pwdPath("file://h/C:/Users/me"), "C:/Users/me");
});

test("flightdeck agents reads Rex end to end through the rex CLI", { skip: !posix }, () => {
  const dir = temp();
  const fake = path.join(dir, "rex");
  fs.writeFileSync(path.join(dir, "snapshot.json"), JSON.stringify(snapshotFixture()));
  fs.writeFileSync(fake, `#!/bin/sh\n[ "$1" = do ] && exec cat "${path.join(dir, "snapshot.json")}"\nexit 3\n`, { mode: 0o755 });
  const r = node([path.join(root, "bin/flightdeck"), "agents", "--host", "rex"], { HOME: dir, FLIGHTDECK_REX: fake, XDG_CACHE_HOME: dir });
  assert.equal(r.status, 0, r.stderr);
  const doc = JSON.parse(r.stdout);
  assert.deepEqual(validate(doc, "agents.schema.json"), []);
  assert.equal(doc.agents.length, 2);
  assert.deepEqual(doc.hosts.map((h) => [h.id, h.available]), [["rex", true]]);
  // And a host that isn't there is reported, not fatal.
  const gone = node([path.join(root, "bin/flightdeck"), "agents"], { HOME: dir, PATH: path.dirname(process.execPath) });
  assert.equal(gone.status, 0, gone.stderr);
  assert.ok(JSON.parse(gone.stdout).hosts.every((h) => !h.available));
});

test("settings and caches use flightdeck names, and older herdr-sessions ones keep working", () => {
  const { home } = makeHome();
  const archive = temp();
  const indexer = path.join(root, "core/sessions/indexer.mjs");
  const run = (args, env = {}) => JSON.parse(node([indexer, ...args], { HOME: home, USERPROFILE: home, ...env }).stdout);

  // A machine set up before the rename: settings and the archive manifest in
  // the herdr-sessions folders.
  const legacy = path.join(home, ".config", "herdr-sessions", "config.json");
  fs.mkdirSync(path.dirname(legacy), { recursive: true });
  fs.writeFileSync(legacy, JSON.stringify({ archive, mode: "counts" }));
  assert.equal(run(["--status"]).dir, archive);
  const first = run([]);
  assert.ok(first.archive.write.wrote > 0);
  // The cache moved to its new home with the manifest, so nothing is rewritten.
  assert.ok(fs.existsSync(path.join(home, ".cache", "flightdeck", "sessions", "archive-state.json")));
  assert.ok(!fs.existsSync(path.join(home, ".cache", "herdr-sessions")));
  const legacyCache = path.join(home, ".cache", "herdr-sessions");
  fs.renameSync(path.join(home, ".cache", "flightdeck", "sessions"), legacyCache);
  fs.rmSync(path.join(home, ".cache", "flightdeck"), { recursive: true });
  assert.equal(run([]).archive.write.wrote, 0, "an older cache is moved, not dropped");

  // Either variable name points the backup elsewhere; the new one wins.
  const other = temp();
  assert.equal(run(["--status"], { HERDR_SESSIONS_ARCHIVE: other }).dir, other);
  assert.equal(run(["--status"], { FLIGHTDECK_ARCHIVE: archive, HERDR_SESSIONS_ARCHIVE: other }).dir, archive);

  // A fresh machine only ever gets the new name.
  const fresh = temp();
  fs.mkdirSync(path.join(fresh, "sync"));
  node([indexer, "--configure", path.join(fresh, "sync")], { HOME: fresh, USERPROFILE: fresh });
  assert.ok(fs.existsSync(path.join(fresh, ".config", "flightdeck", "config.json")));
  assert.ok(!fs.existsSync(path.join(fresh, ".config", "herdr-sessions")));
});

test("import cards are read from the new folder and the old one", () => {
  const home = temp();
  const card = (id) => JSON.stringify({ v: 1, agent: "Other", id, updated: Date.now(), title: id });
  for (const [dir, id] of [["flightdeck", "new-card"], ["herdr-sessions", "old-card"]]) {
    fs.mkdirSync(path.join(home, ".local/share", dir, "imports"), { recursive: true });
    fs.writeFileSync(path.join(home, ".local/share", dir, "imports", `${id}.json`), card(id));
  }
  const out = JSON.parse(node([path.join(root, "core/sessions/indexer.mjs")], { HOME: home, USERPROFILE: home }).stdout);
  assert.deepEqual(out.sessions.map((s) => s.id).sort(), ["new-card", "old-card"]);
  for (const s of out.sessions) assert.deepEqual(validate({ v: 1, agent: "Other", ...s, updated: s.updated }, "import-card.schema.json").filter((e) => !e.includes("harness")), []);
});

test("the hook's activity record matches its schema", () => {
  const xdg = temp();
  const hook = path.join(root, "core/activity/agent-activity.mjs");
  spawnSync(process.execPath, [hook, "--agent", "claude"], {
    input: JSON.stringify({ session_id: "s1", hook_event_name: "PreToolUse", tool_name: "Read", tool_use_id: "t1", tool_input: { file_path: "/a/b.md" } }),
    env: { PATH: process.env.PATH, HOME: xdg, XDG_CACHE_HOME: xdg, HC_TERMINAL_ID: "t9", FLIGHTDECK_ARCHIVE: "off" },
  });
  const rec = JSON.parse(fs.readFileSync(path.join(xdg, "herdr-telemetry", "t9.activity.json"), "utf8"));
  assert.deepEqual(validate(rec, "activity.schema.json"), []);
});

test("the old entry points still run, for hooks and links made before core/", () => {
  const home = temp();
  const r = node([path.join(root, "sessions.mjs"), "--status"], { HOME: home, USERPROFILE: home });
  assert.equal(JSON.parse(r.stdout).state, "off");
  const hook = spawnSync(process.execPath, [path.join(root, "agent-activity.mjs"), "--agent", "antigravity"], {
    input: "{}",
    env: { PATH: process.env.PATH, HOME: home, HC_TERMINAL_ID: "", REX_BLOCK: "" },
    encoding: "utf8",
  });
  assert.equal(hook.stdout.trim(), "{}");
});
