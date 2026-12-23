// Pi and oh-my-pi: the same JSONL session format in two homes.

import fs from "node:fs";
import path from "node:path";
import { addTokens, cached, clip, dayKey, emptyTokens, parseLine, readLines, toMs, walk } from "../sessions/util.mjs";

// Both clients can open a session file directly, even when its original
// project folder is gone, so they resume by file when one is known.
export const pi = {
  id: "pi",
  name: "Pi",
  short: "Pi",
  color: "#ca94fc",
  tint: true,
  bin: "pi",
  resume: ["--session", "{file|id}"],
  fork: ["--fork", "{file|id}"],
  apps: ["pi"],
  scan: (ctx) => scanPi("pi", ctx),
};

export const omp = {
  id: "omp",
  name: "Oh My Pi",
  short: "Oh My Pi",
  color: "#e5af63",
  tint: false,
  bin: "omp",
  resume: ["--session", "{file|id}"],
  fork: ["--fork", "{file|id}"],
  apps: ["omp"],
  scan: (ctx) => scanPi("omp", ctx),
};

// A fork can be a second branch in the same file. Count recorded spend once
// per assistant entry, not once per path through that tree.
export function scanPi(harness, { home, env, cache, seen }) {
  const agent = harness === "pi"
    ? env.PI_CODING_AGENT_DIR || path.join(home, ".pi", "agent")
    : env.OMP_CODING_AGENT_DIR || path.join(home, ".omp", "agent");
  const override = harness === "pi" ? env.PI_CODING_AGENT_SESSION_DIR : env.OMP_CODING_AGENT_SESSION_DIR;
  const root = override || path.join(agent, "sessions");
  if (!fs.existsSync(root)) return { found: false, sessions: [] };

  function parse(file, stat) {
    const session = { turns: 0, requests: 0, tokens: null, cost: null, daily: {} };
    for (const line of readLines(file)) {
      const entry = parseLine(line.trimStart());
      if (!entry) continue;
      if (entry.type === "title" || entry.type === "session_info") {
        const title = entry.name ?? entry.title;
        if (title) session.title = clip(title);
      } else if (entry.type === "session") {
        session.id = entry.id;
        session.cwd = entry.cwd;
        session.created = toMs(entry.timestamp);
      } else if (entry.type === "model_change") {
        session.model = entry.modelId;
      } else if (entry.type === "thinking_level_change") {
        session.effort = entry.thinkingLevel;
      } else if (entry.type === "message" && entry.message) {
        const m = entry.message;
        if (m.role === "user") {
          const text = Array.isArray(m.content)
            ? m.content.filter((part) => part?.type === "text").map((part) => part.text).join(" ")
            : typeof m.content === "string" ? m.content : "";
          session.turns++;
          if (text) {
            session.prompt ??= clip(text);
            session.last_prompt = clip(text);
          }
        } else if (m.role === "assistant") {
          session.requests++;
          session.model = m.model || session.model;
          if (!m.usage) continue;
          const usage = m.usage;
          const delta = addTokens(emptyTokens(), {
            input: usage.input, output: usage.output, cache_read: usage.cacheRead, cache_write: usage.cacheWrite,
          });
          session.tokens = addTokens(session.tokens ?? emptyTokens(), delta);
          if (Number.isFinite(usage.cost?.total)) session.cost = (session.cost ?? 0) + usage.cost.total;
          const day = dayKey(toMs(entry.timestamp ?? m.timestamp) ?? stat.mtimeMs);
          if (day) session.daily[day] = (session.daily[day] ?? 0) + delta.total;
        }
      }
    }
    if (typeof session.id !== "string" || !session.id || !session.turns) return null;
    session.title ??= session.prompt;
    session.updated = stat.mtimeMs;
    return session;
  }

  const sessions = [];
  for (const file of walk(root, (name) => name.endsWith(".jsonl"))) {
    const data = cached(cache, seen, file, parse);
    if (data?.id) sessions.push({ ...data, harness, file });
  }
  return { found: true, sessions };
}
