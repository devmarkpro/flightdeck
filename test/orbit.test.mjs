// Orbit as a terminal panel: its rules, its drawing, and the terminal kit
// under it. Runs without a terminal or Rex.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { hereOf, shortLabel } from "../hosts/rex/adapter.mjs";
import { initialState, layoutHeights, render } from "../panels/orbit/main.mjs";
import * as M from "../panels/orbit/model.mjs";
import { compose, fit, hitAt, parseInput, Row, width } from "../panels/term.mjs";
import { pickTheme, themes } from "../panels/theme.mjs";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const NOW = Date.parse("2026-12-23T20:00:00Z");
const loc = (session, label, block, focused = false) => ({ session_id: session, session_label: label, window_id: "w", window_label: "Tab", block_id: block, focused });

const agents = [
  { id: "a1", harness: "claude", state: "blocked", message: "Run the tide tests?", cwd: "/work/trail", updated_at: NOW - 300_000, location: loc("s1", "trail", "b1"), activity: { waiting: "Bash: npm test" } },
  { id: "a2", harness: "codex", state: "working", cwd: "/work/trail", updated_at: NOW - 60_000, location: loc("s1", "trail", "b2", true), activity: { tool: "Edit: coast.ts", subagents: 2 } },
  { id: "a3", harness: "opencode", state: "done", message: "**Offline** map cache is in `place`", cwd: "/work/notes", updated_at: NOW - 3_600_000, location: loc("s2", "notes", "b3") },
  { id: "a4", harness: "claude", state: "error", cwd: "/work/notes", updated_at: NOW - 900_000, location: loc("s2", "notes", "b4") },
  { id: "a5", harness: null, app: "mystery", state: "unknown", location: loc("s2", "notes", "b5") },
];
const sessions = [
  { harness: "claude", id: "c1", title: "Route the high-tide detour", cwd: "/work/trail", updated: NOW - 120_000, tokens: { total: 1_200_000 } },
  { harness: "codex", id: "x1", title: "Cache tiles for offline use", cwd: "/work/trail/app", updated: NOW - 7_200_000 },
  { harness: "pi", id: "p1", title: "Field notes cleanup", cwd: "/work/notes", updated: NOW - 86_400_000 },
  { harness: "claude", id: "sub", title: "a subagent", cwd: "/work/trail", parent: "c1", updated: NOW },
  { harness: "claude", id: "old", title: "only in the backup", cwd: "/work/trail", backup_only: true, updated: NOW },
  { harness: "claude", id: "home", title: "in my home folder", cwd: os.homedir(), updated: NOW - 10 },
];
const here = { session_id: "s1", label: "trail", folders: ["/work/trail"] };

test("agents group like Herdr's Orbit: needs you first, longest wait first, errors included", () => {
  const { groups, order } = M.planAgents(agents);
  assert.deepEqual(groups.map((g) => g.key), ["blocked", "done", "working", "other"]);
  assert.deepEqual(groups[0].members.map((a) => a.id), ["a4", "a1"], "the error has waited longer");
  assert.equal(order.length, 5);
});

test("Here keeps this session's agents and every agent that needs you", () => {
  const { order, hidden } = M.planAgents(agents, { scope: "here", here });
  assert.deepEqual(order.map((a) => a.id).sort(), ["a1", "a2", "a4"]);
  assert.equal(hidden, 2);
  assert.equal(M.planAgents(agents, { scope: "here", here: null }).order.length, 5, "no context means All");
});

test("a card says what it waits on, what it's doing, or what it said, in plain words", () => {
  assert.deepEqual(M.agentLine(agents[0]), { tone: "blocked", text: "Bash: npm test" });
  assert.deepEqual(M.agentLine(agents[1]), { tone: "working", text: "Edit: coast.ts" });
  assert.deepEqual(M.agentLine(agents[2]), { tone: "done", text: "Offline map cache is in place" });
  assert.equal(M.agentLine(agents[3]).text, "Something went wrong");
  assert.equal(M.agentName(agents[4]), "mystery");
  assert.equal(M.plainText("see [the docs](http://x), _this_ and snake_case"), "see the docs, this and snake_case");
});

test("recent sessions skip subagents and backups, and Here never claims the home folder", () => {
  const all = M.recentSessions(sessions, { home: os.homedir() });
  assert.deepEqual(all.map((s) => s.id), ["home", "c1", "x1", "p1"]);
  const inHere = M.recentSessions(sessions, { scope: "here", here, home: os.homedir() });
  assert.deepEqual(inHere.map((s) => s.id), ["c1", "x1"]);
  const homeHere = { ...here, folders: [os.homedir()] };
  assert.deepEqual(M.recentSessions(sessions, { scope: "here", here: homeHere, home: os.homedir() }).map((s) => s.id), ["home"]);
  assert.deepEqual(M.recentSessions(sessions, { query: "tide ROUTE" }).map((s) => s.id), ["c1"]);
  assert.ok(M.inFolder("C:\\Src\\App", "c:/src", { windows: true }));
  assert.ok(!M.inFolder("C:\\src\\app", "C:", { windows: true }));
});

test("a running session is found by its agent, and Next walks the waiting queue", () => {
  assert.equal(M.liveAgentFor({ harness: "claude", id: "c1" }, [{ ...agents[1], harness: "claude", session_id: "c1" }])?.id, "a2");
  assert.equal(M.liveAgentFor({ harness: "codex", id: "c1" }, [{ ...agents[1], harness: "claude", session_id: "c1" }]), null);
  assert.equal(M.nextWaiting(agents)?.id, "a4");
  assert.equal(M.nextWaiting(agents, "a4")?.id, "a1");
  assert.equal(M.nextWaiting(agents, "a1")?.id, "a4");
  assert.equal(M.nextWaiting([agents[2]])?.id, "a3", "with nobody waiting, finished work");
  assert.equal(M.nextWaiting([]), null);
  assert.equal(M.ageLabel(NOW - 30_000, NOW), "now");
  assert.equal(M.formatTokens(1_250_000), "1.3M");
});

test("text is measured in terminal columns and cut with an ellipsis", () => {
  assert.equal(width("abc"), 3);
  assert.equal(width("地図"), 4);
  assert.equal(width("🗺️ map"), 6);
  assert.equal(width("é"), 1);
  assert.equal(fit("Route the high-tide detour", 10), "Route the…");
  assert.equal(width(fit("地図地図地図", 5)), 5);
  assert.equal(fit("line one\nline two", 40), "line one line two");
});

test("keys, mouse and cut-off sequences are read from raw input", () => {
  const { events, rest } = parseInput("j\x1b[A\r\t\x1b[Z\x1b[<0;5;3M\x1b[<64;1;1M\x1b[<35;2;2M/\x1b[<0;9");
  assert.deepEqual(events.map((e) => e.name ?? e.type), ["j", "up", "enter", "tab", "backtab", "click", "wheel", "move", "/"]);
  assert.deepEqual(events[5], { type: "click", button: 0, x: 4, y: 2 });
  assert.equal(events[6].dir, -1);
  assert.equal(rest, "\x1b[<0;9", "waits for the rest of a mouse report");
  assert.deepEqual(parseInput("\x1b").events, [{ type: "key", name: "escape" }]);
  assert.deepEqual(parseInput("\x1b[I").events, [{ type: "key", name: "focusin" }]);
});

test("rows pin right-hand pieces, and clicks find the most specific target", () => {
  const row = new Row("#000000").add("Agents", {}, { act: "collapse" }).end(" All ", {}, { act: "scope", value: "all" });
  row.hit = { act: "row" };
  const { hits, out } = compose([row], 20, 1, "#000000");
  assert.ok(out.includes("Agents") && out.includes(" All "));
  assert.equal(hitAt(hits, 17, 0).value, "all");
  assert.equal(hitAt(hits, 2, 0).act, "collapse");
  assert.equal(hitAt(hits, 10, 0).act, "row");
  assert.equal(hitAt(hits, 2, 1), null);
});

const text = (rows, cols) => rows.map((r) => r.layout(cols).map((p) => p.text).join(""));

function state(overrides = {}) {
  const st = initialState({ theme: pickTheme({ appearance: "dark" }), prefs: { scope: { agents: "all", sessions: "all" }, collapsed: { agents: false, sessions: false } }, now: NOW });
  return Object.assign(st, { here, agents, sessions, sessionsAt: NOW }, overrides);
}

test("a frame shows the waiting count, both lists and a selected session's actions", () => {
  const st = state({ focus: "sessions", sel: { agents: null, sessions: "codex|x1" } });
  st.now = NOW;
  const lines = text(render(st, 48, 60).rows, 48);
  assert.equal(lines.length, 60);
  assert.match(lines[0], /Flightdeck {2}trail\s+2 waiting/);
  assert.ok(lines.some((l) => /NEEDS YOU {2}2/.test(l)));
  assert.ok(lines.some((l) => /Codex {2}app/.test(l)));
  assert.ok(lines.some((l) => /↵ Resume.*f Fork.*c Copy/.test(l)));
  assert.ok(lines.every((l) => width(l) === 48), "every row fills the width exactly");
  assert.ok(lines.at(-1).includes("? keys"));
});

test("a small panel scrolls to the selection, and folded lists give their room away", () => {
  const st = state({ focus: "sessions", sel: { agents: null, sessions: "pi|p1" } });
  const lines = text(render(st, 40, 18).rows, 40);
  assert.equal(lines.length, 18);
  assert.ok(lines.some((l) => l.includes("Field notes cleanup")), "the selected card is in view");
  st.collapsed.agents = true;
  const folded = text(render(st, 40, 18).rows, 40);
  assert.ok(folded.some((l) => l.includes("▸ Agents")));
  assert.ok(!folded.some((l) => l.includes("NEEDS YOU")));
  assert.deepEqual(layoutHeights(20, 30, { agentsCollapsed: false, sessionsCollapsed: false }), { agents: 10, sessions: 7 });
  assert.deepEqual(layoutHeights(20, 4, { agentsCollapsed: false, sessionsCollapsed: false }), { agents: 4, sessions: 13 });
  assert.deepEqual(layoutHeights(20, 30, { agentsCollapsed: false, sessionsCollapsed: true }), { agents: 17, sessions: 0 });
});

test("empty lists say why, and the help screen lists the keys", () => {
  const empty = text(render(state({ agents: [], sessions: [], sessionsAt: null, indexing: true }), 60, 20).rows, 60);
  assert.ok(empty.some((l) => l.includes("No agents running")));
  assert.ok(empty.some((l) => l.includes("Reading sessions…")));
  const scoped = text(render(state({ scope: { agents: "here", sessions: "here" }, agents: [agents[2]] }), 60, 20).rows, 60);
  assert.ok(scoped.some((l) => l.includes("None in this session. 1 elsewhere")));
  const help = text(render(state({ help: true }), 60, 20).rows, 60);
  assert.ok(help.some((l) => /Fork the session/.test(l)));
});

test("every theme has the roles a panel draws with", () => {
  for (const t of themes()) {
    for (const role of ["chrome", "surface", "hover", "selected", "foreground", "muted", "dim", "accent", "accent_foreground", "blocked", "working", "done", "idle", "unknown", "border"]) {
      assert.match(t.ui[role], /^#[0-9a-f]{6}$/i, `${t.id}.${role}`);
    }
  }
  assert.equal(pickTheme({ choice: "low-tide" }).id, "low-tide");
  assert.equal(pickTheme({ appearance: "light" }).appearance, "light");
});

test("a pane's Here is its Rex session and the folders its panes are in", () => {
  const snap = {
    sessions: [
      { session_id: "s1", label: "trail", blocks: [{ block_id: "b1", pwd: { pwd: "file://h/work/trail" } }, { block_id: "b2", pwd: { pwd: "file://h/work/trail" } }, { block_id: "b9", pwd: {} }] },
      { session_id: "s2", label: "notes", blocks: {} },
    ],
  };
  assert.deepEqual(hereOf(snap, "b2"), { session_id: "s1", label: "trail", folders: ["/work/trail"] });
  assert.equal(hereOf(snap, "nope"), null);
  assert.equal(shortLabel("x".repeat(200)).length, 61);
  assert.equal(shortLabel("  Route\nthe   detour "), "Route the detour");
});

test("agents --follow keeps running when stdin is /dev/null", { skip: process.platform === "win32" }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "flightdeck-follow-"));
  const fake = path.join(dir, "rex");
  fs.writeFileSync(path.join(dir, "snap.json"), JSON.stringify({ v: 1, sessions: [] }));
  // `rex do` prints a snapshot; `rex events` stays quiet, like an idle server.
  fs.writeFileSync(fake, `#!/bin/sh\n[ "$1" = do ] && exec cat "${dir}/snap.json"\nexec sleep 30\n`, { mode: 0o755 });
  const child = spawn(process.execPath, [path.join(root, "bin/flightdeck"), "agents", "--host", "rex", "--follow"], {
    env: { PATH: process.env.PATH, HOME: dir, FLIGHTDECK_REX: fake, XDG_CACHE_HOME: dir },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  await new Promise((r) => setTimeout(r, 1500));
  const alive = child.exitCode === null;
  child.kill("SIGTERM");
  await new Promise((r) => child.on("exit", r));
  assert.ok(out.split("\n").filter(Boolean).length >= 1, "printed the first document");
  assert.ok(alive, "still following after the first document");
});
