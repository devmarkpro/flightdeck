// Codex: rollout files under sessions/ and archived_sessions/, titled from
// session_index.jsonl.

import fs from "node:fs";
import path from "node:path";
import { addTokens, cached, clip, countSubagents, dayKey, emptyTokens, parseLine, promptText, readLines, toMs, walk } from "../sessions/util.mjs";

export const harness = {
  id: "codex",
  name: "Codex",
  short: "Codex",
  color: "#5b9cf6",
  tint: false,
  bin: "codex",
  resume: ["resume", "{id}"],
  fork: ["fork", "{id}"],
  apps: ["codex"],
  scan,
};

function codexText(content) {
  if (!Array.isArray(content)) return typeof content === "string" ? content : "";
  const t = content.find((b) => b?.type === "input_text" || b?.type === "text");
  return t?.text ?? "";
}

export function parseCodexRollout(file) {
  const r = {
    id: null, cwd: null, branch: null, version: null, model: null, effort: null,
    prompt: null, last_prompt: null, turns: 0, created: null, updated: null, source: null, parent: null,
  };
  let last = null;
  let prevTotal = 0;
  let legacyTurns = 0;
  let itemTurns = 0;
  const daily = {};
  for (const line of readLines(file)) {
    const o = parseLine(line);
    if (!o) continue;
    const ts = toMs(o.timestamp);
    if (ts) {
      if (!r.created || ts < r.created) r.created = ts;
      if (!r.updated || ts > r.updated) r.updated = ts;
    }
    const p = o.payload ?? {};
    if (o.type === "session_meta") {
      r.id = p.id ?? p.session_id ?? r.id;
      r.cwd = p.cwd ?? r.cwd;
      r.branch = p.git?.branch ?? r.branch;
      r.version = p.cli_version ?? r.version;
      r.source = typeof p.source === "string" ? p.source : p.thread_source ?? null;
      // A spawned agent's rollout names the thread that started it.
      const sub = p.source?.subagent ?? null;
      r.parent = p.parent_thread_id ?? p.forked_from_id ?? sub?.thread_spawn?.parent_thread_id ?? null;
      if (sub && !r.parent) r.parent = "subagent";
    } else if (o.type === "turn_context") {
      r.model = p.model ?? r.model;
      r.effort = p.effort ?? r.effort;
      if (!r.cwd) r.cwd = p.cwd ?? null;
    } else if (o.type === "event_msg" && (p.type === "user_message" || (p.type === "item_completed" && p.item?.type === "UserMessage"))) {
      // The event, not the response_item: the model's input also carries
      // AGENTS.md and environment blocks as user messages.
      // Versions differ in which of the two events they write, and a version
      // writing both must not count a prompt twice.
      const legacy = p.type === "user_message";
      const text = promptText(legacy ? p.message : codexText(p.item.content));
      if (!text) continue;
      if (legacy) legacyTurns += 1;
      else itemTurns += 1;
      r.turns = Math.max(legacyTurns, itemTurns);
      const clipped = clip(text);
      if (!r.prompt) r.prompt = clipped;
      r.last_prompt = clipped;
    } else if (o.type === "event_msg" && p.type === "token_count" && p.info?.total_token_usage) {
      last = p.info.total_token_usage;
      // Totals are cumulative: a day gets what grew during it.
      const total = Number(last.total_tokens) || 0;
      const day = ts ? dayKey(ts) : null;
      if (day && total > prevTotal) daily[day] = (daily[day] ?? 0) + (total - prevTotal);
      prevTotal = Math.max(prevTotal, total);
    }
  }
  if (last) {
    const cached = Number(last.cached_input_tokens) || 0;
    const written = Number(last.cache_write_input_tokens) || 0;
    r.tokens = addTokens(emptyTokens(), {
      input: Math.max(0, (Number(last.input_tokens) || 0) - cached - written),
      output: last.output_tokens,
      reasoning: last.reasoning_output_tokens,
      cache_read: cached,
      cache_write: written,
    });
  } else r.tokens = null;
  r.daily = daily;
  return r;
}

function scan({ home: HOME, env, cache, seen }) {
  const home = env.CODEX_HOME || path.join(HOME, ".codex");
  if (!fs.existsSync(home)) return { found: false, sessions: [] };
  const titles = new Map();
  try {
    for (const line of readLines(path.join(home, "session_index.jsonl"))) {
      const o = parseLine(line);
      if (o?.id && o.thread_name) titles.set(o.id, o.thread_name);
    }
  } catch {}
  const isRollout = (n) => n.startsWith("rollout-") && n.endsWith(".jsonl");
  const files = [
    ...walk(path.join(home, "sessions"), isRollout).map((f) => [f, false]),
    ...walk(path.join(home, "archived_sessions"), isRollout).map((f) => [f, true]),
  ];
  const sessions = [];
  for (const [file, archived] of files) {
    const d = cached(cache, seen, file, parseCodexRollout);
    if (!d) continue;
    const id = d.id || path.basename(file).match(/([0-9a-f]{8}-[0-9a-f-]{27})\.jsonl$/i)?.[1];
    if (!id) continue;
    if (!d.turns && !d.tokens && !d.oversized) continue;
    sessions.push({
      harness: "codex",
      id,
      title: titles.get(id) || d.prompt || null,
      prompt: d.prompt,
      last_prompt: d.last_prompt,
      cwd: d.cwd,
      branch: d.branch,
      model: d.model,
      effort: d.effort,
      version: d.version,
      created: d.created,
      updated: d.updated,
      turns: d.turns,
      tokens: d.tokens,
      cost: null,
      subagents: 0,
      parent: d.parent,
      archived,
      file,
      oversized: Boolean(d.oversized),
      daily: d.daily ?? {},
    });
  }
  // A spawned agent's spend is its parent's too, and it is not a session a
  // person would resume on its own.
  return { found: true, sessions: countSubagents(sessions) };
}