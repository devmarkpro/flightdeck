// Claude Code: one JSONL transcript per session under each project folder,
// with subagent transcripts beside it.

import fs from "node:fs";
import path from "node:path";
import { addDaily, addTokens, cached, clip, dayKey, emptyTokens, parseLine, promptText, readLines, safeDirs, safeFiles, toMs } from "../sessions/util.mjs";

export const harness = {
  id: "claude",
  name: "Claude Code",
  short: "Claude",
  color: "#d97757",
  tint: false,
  bin: "claude",
  resume: ["--resume", "{id}"],
  fork: ["--resume", "{id}", "--fork-session"],
  // The `app` a program reports through the Program Status Protocol.
  apps: ["claude-code", "claude"],
  scan,
};

function claudeText(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    if (content.some((b) => b?.type === "tool_result")) return "";
    const t = content.find((b) => b?.type === "text");
    return t?.text ?? "";
  }
  return "";
}

export function parseClaudeTranscript(file) {
  const r = {
    id: null, cwd: null, branch: null, version: null, model: null, entrypoint: null,
    title: null, ai_title: null, summary: null, prompt: null, last_prompt: null,
    turns: 0, created: null, updated: null, permission_mode: null,
  };
  // One API response is written once per content block, each line carrying the
  // same usage: count each message id once.
  const usage = new Map();
  for (const line of readLines(file)) {
    const o = parseLine(line);
    if (!o) continue;
    if (!r.id && o.sessionId) r.id = o.sessionId;
    const ts = toMs(o.timestamp);
    if (ts) {
      if (!r.created || ts < r.created) r.created = ts;
      if (!r.updated || ts > r.updated) r.updated = ts;
    }
    if (o.cwd && !r.cwd) r.cwd = o.cwd;
    if (o.gitBranch) r.branch = o.gitBranch;
    if (o.version) r.version = o.version;
    if (o.entrypoint) r.entrypoint = o.entrypoint;
    switch (o.type) {
      case "custom-title":
        r.title = o.customTitle ?? o.title ?? r.title;
        break;
      case "ai-title":
        r.ai_title = o.aiTitle ?? r.ai_title;
        break;
      case "summary":
        r.summary = o.summary ?? r.summary;
        break;
      case "permission-mode":
        r.permission_mode = o.permissionMode ?? r.permission_mode;
        break;
      case "last-prompt":
        if (o.lastPrompt) r.last_prompt = clip(o.lastPrompt);
        break;
      case "user": {
        if (o.isMeta || o.isSidechain || o.toolUseResult) break;
        const text = promptText(claudeText(o.message?.content));
        if (!text) break;
        r.turns += 1;
        const clipped = clip(text);
      if (!r.prompt) r.prompt = clipped;
      r.last_prompt = clipped;
        break;
      }
      case "assistant": {
        const m = o.message;
        if (!m?.usage) break;
        if (m.model && m.model !== "<synthetic>") r.model = m.model;
        usage.set(m.id ?? o.requestId ?? o.uuid ?? usage.size, { u: m.usage, ts });
        break;
      }
    }
  }
  const tokens = emptyTokens();
  const daily = {};
  for (const { u, ts } of usage.values()) {
    const t = {
      input: u.input_tokens,
      output: u.output_tokens,
      reasoning: u.output_tokens_details?.thinking_tokens,
      cache_read: u.cache_read_input_tokens,
      cache_write: u.cache_creation_input_tokens,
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

function scan({ home, env, cache, seen }) {
  const root = path.join(env.CLAUDE_CONFIG_DIR || path.join(home, ".claude"), "projects");
  if (!fs.existsSync(root)) return { found: false, sessions: [] };
  const sessions = [];
  for (const proj of safeDirs(root)) {
    const projDir = path.join(root, proj);
    for (const name of safeFiles(projDir)) {
      if (!name.endsWith(".jsonl")) continue;
      const file = path.join(projDir, name);
      const d = cached(cache, seen, file, parseClaudeTranscript);
      if (!d) continue;
      const id = d.id || name.slice(0, -6);
      // Subagents keep their own transcripts beside the session; their tokens
      // are the session's spend too.
      const subDir = path.join(projDir, name.slice(0, -6), "subagents");
      let subagents = 0;
      let tokens = d.tokens ? { ...d.tokens } : null;
      const daily = { ...(d.daily ?? {}) };
      for (const sub of safeFiles(subDir)) {
        if (!sub.endsWith(".jsonl")) continue;
        const sd = cached(cache, seen, path.join(subDir, sub), parseClaudeTranscript);
        subagents += 1;
        if (sd?.tokens) tokens = addTokens(tokens ?? emptyTokens(), sd.tokens);
        addDaily(daily, sd?.daily);
      }
      if (!d.turns && !d.tokens && !subagents && !d.oversized) continue; // opened and left before a prompt
      sessions.push({
        harness: "claude",
        id,
        title: d.title || d.ai_title || d.summary || d.prompt || null,
        prompt: d.prompt,
        last_prompt: d.last_prompt,
        cwd: d.cwd,
        branch: d.branch && d.branch !== "HEAD" ? d.branch : null,
        model: d.model,
        version: d.version,
        mode: d.permission_mode,
        created: d.created,
        updated: d.updated ?? d.updated_at,
        turns: d.turns,
        requests: d.requests,
        tokens,
        cost: null,
        subagents,
        parent: null,
        file,
        oversized: Boolean(d.oversized),
        daily,
      });
    }
  }
  return { found: true, sessions };
}