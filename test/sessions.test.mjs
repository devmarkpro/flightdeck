// node --test sessions.test.mjs
// Runs the sessions indexer against a temp HOME holding one session of each
// harness, in the shapes each one writes today.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { makeHome, sqlite } from "./fixtures.mjs";

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "core", "sessions", "indexer.mjs");

function index(home, extra = []) {
  const r = spawnSync(process.execPath, [SCRIPT, ...extra], {
    encoding: "utf8",
    env: {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      HOME: home,
      USERPROFILE: home,
      XDG_CACHE_HOME: path.join(home, ".cache"),
      XDG_DATA_HOME: "",
      CLAUDE_CONFIG_DIR: "",
      CODEX_HOME: "",
      HERDR_SESSIONS_ARCHIVE: "off",
    },
  });
  assert.equal(r.status, 0, r.stderr);
  return { out: JSON.parse(r.stdout), raw: r.stdout };
}

const byId = (out, id) => out.sessions.find((s) => s.id === id);

test("lists Claude Code sessions with deduplicated tokens and subagent spend", () => {
  const { home, work } = makeHome();
  const { out } = index(home);
  const c = byId(out, "c1");
  assert.equal(c.harness, "claude");
  assert.equal(c.title, "Fix login", "a title the person set wins over the generated one");
  assert.equal(c.prompt, "fix the login bug");
  assert.equal(c.turns, 2, "own prompt and a prompt from another agent; not commands, meta or tool results");
  assert.equal(c.cwd, work);
  assert.equal(c.branch, "main");
  assert.equal(c.model, "claude-example");
  assert.equal(c.subagents, 1);
  // m1 counted once (1130) plus the subagent (3).
  assert.equal(c.tokens.total, 1133);
  assert.equal(c.tokens.reasoning, 5);
  assert.equal(byId(out, "empty"), undefined);
});

test("lists Codex rollouts with their title and cumulative tokens split into fresh and cached", () => {
  const { home } = makeHome();
  const { out } = index(home);
  const x = byId(out, "x1");
  assert.equal(x.title, "Quota metrics");
  assert.equal(x.turns, 1, "a prompt written as both events counts once; AGENTS.md is not a prompt");
  assert.equal(x.model, "example-model");
  assert.equal(x.branch, "dev");
  assert.deepEqual(
    { input: x.tokens.input, cache_read: x.tokens.cache_read, output: x.tokens.output, total: x.tokens.total },
    { input: 200, cache_read: 700, output: 100, total: 1000 },
  );
  const today = Object.values(out.daily).reduce((a, r) => a + (r.codex ?? 0), 0);
  assert.equal(today, 1000, "daily growth adds up to the final total");
});

test("lists OpenCode and Antigravity sessions from their databases without touching other tables", { skip: !sqlite && "node:sqlite unavailable" }, () => {
  const { home, work } = makeHome();
  const { out, raw } = index(home);
  const o = byId(out, "o1");
  assert.equal(o.harness, "opencode");
  assert.equal(o.model, "go/flash (high)");
  assert.equal(o.cost, 0.42);
  assert.equal(o.turns, 1);
  assert.equal(o.subagents, 1);
  assert.deepEqual(o.changes, { files: 3, additions: 7, deletions: 2 });
  assert.equal(o.tokens.total, 100 + 15 + 1000);
  assert.equal(byId(out, "o2").parent, "o1");

  const g = byId(out, "g1");
  assert.equal(g.harness, "antigravity");
  assert.equal(g.title, "Ayu theme");
  assert.equal(g.prompt, "make an ayu theme");
  assert.equal(g.last_prompt, "from t4: darken the border");
  assert.equal(g.model, "gemini-example");
  assert.equal(g.effort, "high");
  assert.equal(g.turns, 2);
  assert.equal(g.steps, 42);
  assert.equal(g.requests, 2);
  assert.deepEqual(
    { input: g.tokens.input, cache_read: g.tokens.cache_read, output: g.tokens.output, total: g.tokens.total },
    { input: 1400, cache_read: 1200, output: 400, total: 3000 },
  );
  assert.match(g.file, /transcript\.jsonl$/);
  const agyToday = Object.values(out.daily).reduce((a, r) => a + (r.antigravity ?? 0), 0);
  assert.equal(agyToday, 3000, "antigravity daily tokens match summed steps");
  assert.equal(g.status, "idle");
  assert.equal(path.resolve(g.cwd), path.resolve(work));
  assert.equal(g.subagents, 1);

  const g2 = byId(out, "g2");
  assert.equal(g2.cwd_missing, true);
  assert.equal(g2.tokens, null, "conversation without transcript.jsonl falls back cleanly");
  assert.equal(g2.turns, null);

  assert.ok(!raw.includes("SECRET-ACCESS-TOKEN"), "account tables are never read");
  assert.ok(!raw.includes("SECRET-TOOL-OUTPUT"), "tool output is never read");
});

test("reuses parsed transcripts until they change, and reports per-harness failures without failing", () => {
  const { home } = makeHome();
  const first = index(home).out;
  const cache = JSON.parse(fs.readFileSync(path.join(home, ".cache", "flightdeck", "sessions", "index-cache.json"), "utf8"));
  const file = Object.keys(cache.files).find((f) => f.endsWith("c1.jsonl"));
  // A cached result is trusted while size and mtime hold; poison it to prove it is used.
  cache.files[file].data.ai_title = "from cache";
  cache.files[file].data.title = null;
  fs.writeFileSync(path.join(home, ".cache", "flightdeck", "sessions", "index-cache.json"), JSON.stringify(cache));
  assert.equal(byId(index(home).out, "c1").title, "from cache");
  fs.appendFileSync(path.join(path.dirname(file), "c1.jsonl"), `${JSON.stringify({ type: "custom-title", customTitle: "Renamed" })}\n`);
  assert.equal(byId(index(home).out, "c1").title, "Renamed");

  fs.writeFileSync(path.join(home, ".gemini", "antigravity-cli", "conversation_summaries.db"), "not a database");
  const broken = index(home).out;
  assert.ok(broken.harnesses.antigravity.error, "the broken source says why");
  assert.ok(byId(broken, "c1"), "and the others still list");
  assert.equal(first.machine.os, process.platform === "win32" ? "windows" : first.machine.os);
});

test("caps the list at --limit, newest first", () => {
  const { home } = makeHome();
  const { out } = index(home, ["--limit", "1"]);
  assert.equal(out.sessions.length, 1);
  assert.equal(out.truncated, true);
});
