// Shared session fixtures for the indexer tests: one session of each harness,
// in the shapes each one writes today.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const sqlite = await import("node:sqlite").catch(() => null);

export function jsonl(file, rows) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${rows.map((r) => JSON.stringify(r)).join("\n")}\n`);
}

export function makeHome() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "herdr-sessions-"));
  const home = path.join(root, "home");
  const work = path.join(root, "work");
  fs.mkdirSync(work, { recursive: true });
  const now = Date.now();
  const iso = (agoMin) => new Date(now - agoMin * 60000).toISOString();

  // Claude Code: one transcript, the same API response repeated per content
  // block, a subagent transcript beside it, and harness-injected turns.
  const proj = path.join(home, ".claude", "projects", "-work");
  const usage = { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 1000, cache_creation_input_tokens: 100, output_tokens_details: { thinking_tokens: 5 } };
  jsonl(path.join(proj, "c1.jsonl"), [
    { type: "user", sessionId: "c1", cwd: work, gitBranch: "main", version: "2.1.0", timestamp: iso(30), message: { role: "user", content: "fix the login bug" } },
    { type: "user", sessionId: "c1", cwd: work, timestamp: iso(29), message: { role: "user", content: "<command-name>/clear</command-name>" } },
    { type: "user", sessionId: "c1", cwd: work, timestamp: iso(29), isMeta: true, message: { role: "user", content: "caveat" } },
    { type: "assistant", sessionId: "c1", timestamp: iso(28), message: { id: "m1", model: "claude-example", usage, content: [{ type: "thinking" }] } },
    { type: "assistant", sessionId: "c1", timestamp: iso(28), message: { id: "m1", model: "claude-example", usage, content: [{ type: "text" }] } },
    { type: "user", sessionId: "c1", timestamp: iso(27), toolUseResult: {}, message: { role: "user", content: [{ type: "tool_result", content: "SECRET-TOOL-OUTPUT" }] } },
    { type: "user", sessionId: "c1", timestamp: iso(26), message: { role: "user", content: '<hc from="t12">review my plan</hc>' } },
    { type: "ai-title", sessionId: "c1", aiTitle: "Login bug" },
    { type: "custom-title", sessionId: "c1", customTitle: "Fix login" },
  ]);
  jsonl(path.join(proj, "c1", "subagents", "agent-a.jsonl"), [
    { type: "assistant", sessionId: "c1", isSidechain: true, timestamp: iso(27), message: { id: "s1", model: "claude-haiku-5-5", usage: { input_tokens: 1, output_tokens: 2, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } },
  ]);
  // Opened and left before any prompt: not a session worth listing.
  jsonl(path.join(proj, "empty.jsonl"), [{ type: "permission-mode", sessionId: "empty", permissionMode: "default" }]);

  // Codex: rollout with cumulative token counts and both prompt events.
  const codexHome = path.join(home, ".codex");
  jsonl(path.join(codexHome, "session_index.jsonl"), [{ id: "x1", thread_name: "Quota metrics" }]);
  jsonl(path.join(codexHome, "sessions", "2026", "12", "18", "rollout-2026-12-18T00-00-00-x1.jsonl"), [
    { timestamp: iso(20), type: "session_meta", payload: { id: "x1", cwd: work, cli_version: "0.178.0", git: { branch: "dev" } } },
    { timestamp: iso(20), type: "turn_context", payload: { model: "example-model", effort: "high", cwd: work } },
    { timestamp: iso(20), type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "# AGENTS.md instructions" }] } },
    { timestamp: iso(19), type: "event_msg", payload: { type: "user_message", message: "count the quota" } },
    { timestamp: iso(19), type: "event_msg", payload: { type: "item_completed", item: { type: "UserMessage", content: [{ type: "text", text: "count the quota" }] } } },
    { timestamp: iso(18), type: "event_msg", payload: { type: "token_count", info: { total_token_usage: { input_tokens: 500, cached_input_tokens: 400, output_tokens: 50, reasoning_output_tokens: 10, total_tokens: 550 } } } },
    { timestamp: iso(17), type: "event_msg", payload: { type: "token_count", info: { total_token_usage: { input_tokens: 900, cached_input_tokens: 700, output_tokens: 100, reasoning_output_tokens: 20, total_tokens: 1000 } } } },
  ]);

  if (sqlite) {
    // OpenCode 2.x: session_v2 holds running totals; account tables hold
    // tokens that must never be read.
    const ocDir = path.join(home, ".local", "share", "opencode");
    fs.mkdirSync(ocDir, { recursive: true });
    const oc = new sqlite.DatabaseSync(path.join(ocDir, "opencode.db"));
    oc.exec(`create table account (id text, access_token text);
      insert into account values ('a', 'SECRET-ACCESS-TOKEN');
      create table session_v2 (id text, project_id text, parent_id text, fork_session_id text, directory text, title text,
        version text, model text, agent text, cost real, tokens_input int, tokens_output int, tokens_reasoning int,
        tokens_cache_read int, tokens_cache_write int, summary_additions int, summary_deletions int, summary_files int,
        time_created int, time_updated int, time_archived int);
      create table session_message (id text, session_id text, type text, seq int, time_created int, time_updated int, data text);`);
    const ins = oc.prepare("insert into session_v2 values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)");
    ins.run("o1", "p", null, null, work, "Repo overview", "2.6.3", JSON.stringify({ id: "flash", providerID: "go", variant: "high" }), "build", 0.42, 100, 10, 5, 1000, 0, 7, 2, 3, now - 600000, now - 300000, null);
    ins.run("o2", "p", "o1", null, work, "child", "2.6.3", null, "explore", 0, 1, 1, 0, 0, 0, null, null, null, now - 500000, now - 400000, null);
    oc.prepare("insert into session_message values ('m1','o1','user',1,0,0,'{}')").run();
    oc.close();

    // Antigravity CLI: the summaries database, file URIs for folders, and
    // per-conversation JSONL transcripts under brain/<id>/.
    const agy = path.join(home, ".gemini", "antigravity-cli");
    fs.mkdirSync(path.join(agy, "conversations"), { recursive: true });
    fs.writeFileSync(path.join(agy, "conversations", "g1.db"), "");
    jsonl(path.join(agy, "brain", "g1", ".system_generated", "logs", "transcript.jsonl"), [
      { step_index: 0, source: "USER_EXPLICIT", type: "USER_INPUT", status: "DONE", created_at: iso(15), content: "<USER_REQUEST>\nmake an ayu theme\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nlocal\n</ADDITIONAL_METADATA>" },
      { step_index: 1, source: "SYSTEM_SDK", type: "SYSTEM_MESSAGE", status: "DONE", created_at: iso(15), content: "system hook" },
      { step_index: 2, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", created_at: iso(14), model: "gemini-example-high", input_tokens: 1000, cache_read_tokens: 0, output_tokens: 200 },
      { step_index: 2, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", created_at: iso(14), model: "gemini-example-high", input_tokens: 1000, cache_read_tokens: 0, output_tokens: 250 },
      { step_index: 3, source: "MODEL", type: "GENERIC", status: "DONE", created_at: iso(14), content: "SECRET-TOOL-OUTPUT" },
      { step_index: 4, source: "USER_EXPLICIT", type: "USER_INPUT", status: "DONE", created_at: iso(12), content: '<USER_REQUEST>\n<hc from="t4">darken the border</hc>\n</USER_REQUEST>' },
      { step_index: 5, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", created_at: iso(11), model: "gemini-example-high", input_tokens: 400, cache_read_tokens: 1200, output_tokens: 150 },
    ]);
    const ag = new sqlite.DatabaseSync(path.join(agy, "conversation_summaries.db"));
    ag.exec(`create table conversation_summaries (conversation_id text, title text, preview text, step_count int,
      last_modified_time datetime, workspace_uris text, status text, agent_name text, parent_conversation_id text,
      killed numeric, last_user_input_time datetime)`);
    const uri = `file://${work.startsWith("/") ? "" : "/"}${work.replace(/\\/g, "/")}`;
    const agIns = ag.prepare("insert into conversation_summaries values (?,?,?,?,?,?,?,?,?,?,?)");
    agIns.run("g1", "Ayu theme", "make an ayu theme", 42, iso(11), JSON.stringify([uri]), "CASCADE_RUN_STATUS_IDLE", "", "", 0, iso(12));
    agIns.run("g2", "", "sub task", 3, iso(10), JSON.stringify(["file:///gone/away"]), "CASCADE_RUN_STATUS_IDLE", "", "g1", 0, iso(10));
    ag.close();
  }
  return { root, home, work };
}
