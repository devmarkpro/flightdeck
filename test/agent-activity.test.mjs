// node --test agent-activity.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "core", "activity", "agent-activity.mjs");

function setup(agent = "claude") {
  const xdg = fs.mkdtempSync(path.join(os.tmpdir(), "herdr-activity-"));
  const env = { PATH: process.env.PATH, HOME: xdg, USERPROFILE: xdg, XDG_CACHE_HOME: xdg, HC_TERMINAL_ID: "t1", HERDR_SESSIONS_ARCHIVE: "off" };
  const file = path.join(xdg, "herdr-telemetry", "t1.activity.json");
  const args = [script, "--agent", agent];
  const fire = (ev) =>
    spawnSync(process.execPath, args, { input: JSON.stringify(agent === "antigravity" ? ev : { session_id: "s1", ...ev }), env });
  const fireAsync = (ev) =>
    new Promise((resolve) => {
      const p = spawn(process.execPath, args, { env });
      p.on("exit", resolve);
      p.stdin.end(JSON.stringify({ session_id: "s1", ...ev }));
    });
  const read = () => JSON.parse(fs.readFileSync(file, "utf8"));
  return { xdg, env, file, fire, fireAsync, read };
}

test("does nothing outside Herdr", () => {
  const { xdg, file } = setup();
  spawnSync(process.execPath, [script], {
    input: '{"hook_event_name":"UserPromptSubmit"}',
    env: { ...process.env, XDG_CACHE_HOME: xdg, HC_TERMINAL_ID: "", REX_BLOCK: "" },
  });
  assert.equal(fs.existsSync(file), false);
});

test("tracks the running tool and a permission prompt, without command text", () => {
  const { fire, read } = setup();
  fire({ hook_event_name: "SessionStart", source: "startup", permission_mode: "default" });
  fire({
    hook_event_name: "PreToolUse",
    tool_use_id: "u1",
    tool_name: "Bash",
    tool_input: { command: "NOTE=fixture-only curl https://example.invalid", description: "Call the API" },
  });
  fire({ hook_event_name: "PermissionRequest", tool_use_id: "u1", tool_name: "Bash", tool_input: { description: "Call the API" } });
  const s = read();
  assert.equal(s.tools.u1.label, "Bash: Call the API");
  assert.equal(s.blocker.label, "Approve Bash: Call the API");
  assert.doesNotMatch(JSON.stringify(s), /fixture-only|curl/);
  fire({ hook_event_name: "PostToolUse", tool_use_id: "u1", tool_name: "Bash" });
  assert.deepEqual(read().tools, {});
  assert.equal(read().blocker, null);
});

test("a tool whose end arrives before its start is not left running", () => {
  const { fire, read } = setup();
  fire({ hook_event_name: "PostToolUse", tool_use_id: "u9", tool_name: "Read" });
  fire({ hook_event_name: "PreToolUse", tool_use_id: "u9", tool_name: "Read", tool_input: { file_path: "/a/b.md" } });
  assert.deepEqual(read().tools, {});
});

test("concurrent subagent starts are all counted", async () => {
  const { fire, fireAsync, read } = setup();
  fire({ hook_event_name: "SessionStart", source: "startup" });
  await Promise.all(
    Array.from({ length: 8 }, (_, i) => fireAsync({ hook_event_name: "SubagentStart", agent_id: `a${i}`, agent_type: "Explore" })),
  );
  assert.equal(Object.keys(read().subagents).length, 8);
  fire({ hook_event_name: "SubagentStop", agent_id: "a0" });
  assert.equal(Object.keys(read().subagents).length, 7);
});

test("compaction keeps subagents and counts once; a new session resets", () => {
  const { fire, read } = setup();
  fire({ hook_event_name: "SessionStart", source: "startup" });
  fire({ hook_event_name: "SubagentStart", agent_id: "a1", agent_type: "Plan" });
  fire({ hook_event_name: "PostCompact" });
  fire({ hook_event_name: "SessionStart", source: "compact" });
  assert.equal(read().compactions, 1);
  assert.equal(Object.keys(read().subagents).length, 1);
  fire({ hook_event_name: "UserPromptSubmit", session_id: "s2" });
  assert.equal(read().session_id, "s2");
  assert.deepEqual(read().subagents, {});
});

test("Stop clears the main agent's tools and blocker; SessionEnd removes the file", () => {
  const { fire, read, file } = setup();
  fire({ hook_event_name: "UserPromptSubmit" });
  fire({ hook_event_name: "PreToolUse", tool_use_id: "u1", tool_name: "Grep" });
  fire({ hook_event_name: "PreToolUse", tool_use_id: "u2", tool_name: "Read", agent_id: "a1", tool_input: { file_path: "x" } });
  fire({ hook_event_name: "Stop" });
  assert.deepEqual(Object.keys(read().tools), ["u2"]);
  assert.equal(read().turn_started_at, null);
  fire({ hook_event_name: "SessionEnd" });
  assert.equal(fs.existsSync(file), false);
});

test("Codex: an unattributed permission prompt clears when a tool ends; patches show file names only", () => {
  const { fire, read } = setup("codex");
  fire({ hook_event_name: "UserPromptSubmit", turn_id: "x" });
  fire({
    hook_event_name: "PreToolUse",
    tool_use_id: "c1",
    tool_name: "apply_patch",
    tool_input: { input: "*** Begin Patch\n*** Update File: src/app/main.rs\n+let key = \"not-for-telemetry\";\n*** End Patch" },
  });
  assert.equal(read().tools.c1.label, "Patch main.rs");
  assert.doesNotMatch(JSON.stringify(read()), /not-for-telemetry/);
  fire({ hook_event_name: "PermissionRequest", tool_name: "shell", tool_input: { command: ["rm", "-rf", "x"] } });
  assert.equal(read().blocker.label, "Approve Shell command");
  assert.equal(read().agent, "codex");
  fire({ hook_event_name: "PostToolUse", tool_use_id: "c1", tool_name: "apply_patch" });
  assert.equal(read().blocker, null);
});

test("Antigravity: answers every hook with {} and maps its own event names", () => {
  const { fire, read, file } = setup("antigravity");
  const common = { conversationId: "conv-1", cwd: "/w" };
  const out = fire({ ...common, hookEventName: "PreInvocation", invocationNum: 1 });
  assert.equal(out.stdout.toString().trim(), "{}");
  assert.ok(read().turn_started_at);
  fire({ ...common, hookEventName: "PreToolUse", toolCall: { id: "g1", name: "view_file", args: { AbsolutePath: "C:\\w\\notes.md" } } });
  assert.equal(read().tools.g1.label, "View file notes.md");
  assert.equal(read().session_id, "conv-1");
  fire({ ...common, hookEventName: "PostToolUse", toolCall: { id: "g1", name: "view_file" }, result: "..." });
  assert.deepEqual(read().tools, {});
  fire({ ...common, hookEventName: "Stop", error: "quota exceeded" });
  assert.equal(read().last_error.label, "quota exceeded");
  assert.equal(read().turn_started_at, null);
  // Outside Herdr it still answers, and writes nothing.
  fs.rmSync(file);
  const bare = spawnSync(process.execPath, [script, "--agent", "antigravity"], {
    input: JSON.stringify({ hookEventName: "Stop" }),
    env: { ...process.env, HC_TERMINAL_ID: "", REX_BLOCK: "" },
  });
  assert.equal(bare.stdout.toString().trim(), "{}");
  assert.equal(fs.existsSync(file), false);
});

test("Stop triggers a throttled backup and SessionEnd forces one", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "flightdeck-backup-hook-"));
  const home = path.join(root, "home");
  const cache = path.join(root, "cache");
  const archive = path.join(root, "archive");
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(archive);
  const env = { PATH: process.env.PATH, HOME: home, USERPROFILE: home, XDG_CACHE_HOME: cache, HC_TERMINAL_ID: "t1", FLIGHTDECK_ARCHIVE: archive };
  const fire = (ev) =>
    spawnSync(process.execPath, [script, "--agent", "claude"], {
      input: JSON.stringify({ session_id: "s1", ...ev }),
      env,
    });
  // The hook stamps each backup it starts; the indexer of this checkout then
  // writes this machine's record into the folder.
  const stamp = path.join(cache, "flightdeck", "sessions", "hook-backup.stamp");
  const stamped = () => (fs.existsSync(stamp) ? fs.readFileSync(stamp, "utf8") : null);
  const waitFor = async (check) => {
    const end = Date.now() + 5000;
    while (Date.now() < end) {
      if (check()) return true;
      await new Promise((r) => setTimeout(r, 25));
    }
    return false;
  };

  fire({ hook_event_name: "Stop" });
  const first = stamped();
  assert.ok(first, "a finished turn starts a backup");
  assert.ok(await waitFor(() => fs.existsSync(path.join(archive, "machines"))), "the indexer wrote to the folder");
  fire({ hook_event_name: "Stop" });
  assert.equal(stamped(), first, "a second Stop inside 60 s is throttled");
  await new Promise((r) => setTimeout(r, 5));
  fire({ hook_event_name: "SessionEnd" });
  assert.notEqual(stamped(), first, "SessionEnd runs even inside the throttle window");
});

test("in a Rex pane, activity is keyed by the block and kept out of Herdr's folder", () => {
  const xdg = fs.mkdtempSync(path.join(os.tmpdir(), "flightdeck-rex-activity-"));
  const block = "block:01a2a3f3-83c6-7ce0-a942-d29fadd07c58";
  const env = { PATH: process.env.PATH, HOME: xdg, USERPROFILE: xdg, XDG_CACHE_HOME: xdg, REX_BLOCK: block, FLIGHTDECK_ARCHIVE: "off" };
  const fire = (ev, extra = {}) =>
    spawnSync(process.execPath, [script, "--agent", "claude"], { input: JSON.stringify({ session_id: "s1", ...ev }), env: { ...env, ...extra } });
  fire({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "rm -rf secret", description: "Clean build" } });
  const file = path.join(xdg, "flightdeck", "activity", "rex-01a2a3f3-83c6-7ce0-a942-d29fadd07c58.activity.json");
  const rec = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(rec.v, 1);
  assert.ok(!JSON.stringify(rec).includes("rm -rf"), "never the command text");
  assert.ok(!fs.existsSync(path.join(xdg, "herdr-telemetry")));
  for (const bad of ["block:../../etc", "window:01a2a3f3-83c6-7ce0-a942-d29fadd07c58"]) {
    const other = fs.mkdtempSync(path.join(os.tmpdir(), "flightdeck-rex-bad-"));
    fire({ hook_event_name: "PreToolUse", tool_name: "Bash" }, { REX_BLOCK: bad, XDG_CACHE_HOME: other });
    assert.ok(!fs.existsSync(path.join(other, "flightdeck", "activity")), `ignores ${bad}`);
  }
});
