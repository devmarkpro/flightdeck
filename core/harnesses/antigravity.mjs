// Antigravity CLI: conversation summaries in SQLite, with token counts from
// the transcript logs when they exist.

import fs from "node:fs";
import path from "node:path";
import { addTokens, cached, clip, countSubagents, dayKey, emptyTokens, openDb, parseLine, promptText, readLines, toMs } from "../sessions/util.mjs";

export const harness = {
  id: "antigravity",
  name: "Antigravity",
  short: "Antigravity",
  color: "#a78bfa",
  tint: false,
  bin: "agy",
  resume: ["--conversation", "{id}"],
  // Antigravity forks only inside its own UI (/fork).
  fork: null,
  apps: ["antigravity", "agy"],
  scan,
};

function fileUriToPath(uri) {
  const s = String(uri ?? "");
  if (!s.startsWith("file://")) return s || null;
  let p = decodeURIComponent(s.slice(7));
  if (/^\/[A-Za-z]:\//.test(p)) p = p.slice(1);
  return p;
}

function antigravityText(content) {
  const s = String(content ?? "");
  const m = s.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/);
  return m ? m[1] : s;
}

function splitAntigravityModel(raw) {
  const s = String(raw ?? "").trim();
  if (!s) return { model: null, effort: null };
  const m = s.match(/^(.+?)-(minimal|low|medium|high|xhigh|max)$/);
  return m ? { model: m[1], effort: m[2] } : { model: s, effort: null };
}

export function parseAntigravityTranscript(file) {
  const r = {
    model: null, effort: null, prompt: null, last_prompt: null,
    turns: 0, created: null, updated: null,
  };
  // Key by step_index so a rewritten step record is counted once.
  const usage = new Map();
  for (const line of readLines(file)) {
    const o = parseLine(line);
    if (!o) continue;
    const ts = toMs(o.created_at ?? o.timestamp);
    if (ts) {
      if (!r.created || ts < r.created) r.created = ts;
      if (!r.updated || ts > r.updated) r.updated = ts;
    }
    switch (o.type) {
      case "USER_INPUT": {
        if (o.source && o.source !== "USER_EXPLICIT") break;
        const text = promptText(antigravityText(o.content));
        if (!text) break;
        r.turns += 1;
        const clipped = clip(text);
        if (!r.prompt) r.prompt = clipped;
        r.last_prompt = clipped;
        break;
      }
      case "PLANNER_RESPONSE": {
        if (o.model) {
          const m = splitAntigravityModel(o.model);
          if (m.model) {
            r.model = m.model;
            r.effort = m.effort;
          }
        }
        if (
          o.input_tokens != null ||
          o.output_tokens != null ||
          o.cache_read_tokens != null ||
          o.cache_creation_tokens != null ||
          o.cache_write_tokens != null
        ) {
          usage.set(o.step_index ?? usage.size, { o, ts });
        }
        break;
      }
    }
  }
  const tokens = emptyTokens();
  const daily = {};
  for (const { o, ts } of usage.values()) {
    const t = {
      input: o.input_tokens,
      output: o.output_tokens,
      reasoning: o.thinking_tokens ?? o.reasoning_tokens,
      cache_read: o.cache_read_tokens,
      cache_write: o.cache_creation_tokens ?? o.cache_write_tokens,
    };
    addTokens(tokens, t);
    const day = ts ? dayKey(ts) : null;
    if (day) daily[day] = (daily[day] ?? 0) + ((t.input || 0) + (t.output || 0) + (t.cache_read || 0) + (t.cache_write || 0));
  }
  r.tokens = usage.size ? tokens : null;
  r.daily = daily;
  r.requests = usage.size;
  return r;
}

async function scan({ home: HOME, cache, seen }) {
  const root = path.join(HOME, ".gemini", "antigravity-cli");
  const file = path.join(root, "conversation_summaries.db");
  if (!fs.existsSync(file)) return { found: fs.existsSync(root), sessions: [] };
  const db = await openDb(file);
  try {
    const rows = db.prepare(`select conversation_id, title, preview, step_count, last_modified_time,
      workspace_uris, status, agent_name, parent_conversation_id, killed, last_user_input_time
      from conversation_summaries`).all();
    const sessions = [];
    for (const r of rows) {
      let cwd = null;
      try {
        cwd = fileUriToPath(JSON.parse(r.workspace_uris || "[]")[0]);
      } catch {}
      const convFile = path.join(root, "conversations", `${r.conversation_id}.db`);
      const transcriptFile = path.join(root, "brain", r.conversation_id, ".system_generated", "logs", "transcript.jsonl");
      const d = cached(cache, seen, transcriptFile, parseAntigravityTranscript);
      const parsed = Boolean(d && !d.oversized && !d.error);
      let created = d?.created ?? null;
      if (!created) {
        try {
          const st = fs.statSync(convFile);
          created = st.birthtimeMs || st.ctimeMs;
        } catch {}
      }
      const updated = Math.max(toMs(r.last_modified_time) ?? 0, d?.updated ?? 0) || null;
      const title = r.title || null;
      const prompt = d?.prompt || (r.preview && r.preview !== title ? clip(r.preview) : null);
      sessions.push({
        harness: "antigravity",
        id: r.conversation_id,
        title: title || prompt || clip(r.preview) || null,
        prompt,
        last_prompt: d?.last_prompt ?? null,
        cwd,
        branch: null,
        model: d?.model ?? null,
        effort: d?.effort ?? null,
        agent: r.agent_name || null,
        version: null,
        created,
        updated,
        last_input: toMs(r.last_user_input_time),
        turns: parsed && d.turns > 0 ? d.turns : null,
        steps: Number(r.step_count) || 0,
        requests: parsed && d.requests > 0 ? d.requests : null,
        tokens: d?.tokens ?? null,
        cost: null,
        status: String(r.status || "").replace(/^CASCADE_RUN_STATUS_/, "").toLowerCase() || null,
        killed: Boolean(r.killed),
        subagents: 0,
        parent: r.parent_conversation_id || null,
        file: d ? transcriptFile : fs.existsSync(convFile) ? convFile : file,
        oversized: Boolean(d?.oversized),
        daily: d?.daily ?? {},
      });
    }
    return { found: true, sessions: countSubagents(sessions) };
  } finally {
    db.close();
  }
}