// OpenCode: one SQLite database. Only the session tables are queried; the
// same file holds account tokens in other tables.

import fs from "node:fs";
import path from "node:path";
import { addTokens, countSubagents, dayKey, emptyTokens, openDb, tableNames, toMs } from "../sessions/util.mjs";

export const harness = {
  id: "opencode",
  name: "OpenCode",
  short: "OpenCode",
  color: "#3fbf8f",
  tint: true,
  bin: "opencode",
  resume: ["--session", "{id}"],
  // OpenCode has no fork from the command line; offering one would fake it.
  fork: null,
  apps: ["opencode"],
  scan,
};

function opencodeDbPath(HOME, env) {
  const candidates = [
    path.join(env.XDG_DATA_HOME || path.join(HOME, ".local", "share"), "opencode", "opencode.db"),
    path.join(HOME, "Library", "Application Support", "opencode", "opencode.db"),
  ];
  return candidates.find((p) => fs.existsSync(p)) ?? null;
}

function opencodeModel(raw) {
  if (!raw) return null;
  try {
    const m = JSON.parse(raw);
    if (m && typeof m === "object") return [m.providerID, m.id].filter(Boolean).join("/") + (m.variant ? ` (${m.variant})` : "");
  } catch {}
  return String(raw);
}

async function scan({ home, env }) {
  const file = opencodeDbPath(home, env);
  if (!file) return { found: false, sessions: [] };
  const db = await openDb(file);
  try {
    const tables = tableNames(db);
    const sessions = [];
    if (tables.has("session_v2")) {
      const turns = new Map();
      if (tables.has("session_message")) {
        for (const r of db.prepare("select session_id, count(*) n from session_message where type = 'user' group by session_id").all()) {
          turns.set(r.session_id, Number(r.n));
        }
      }
      const rows = db.prepare(`select id, parent_id, fork_session_id, directory, title, version, model, agent, cost,
        tokens_input, tokens_output, tokens_reasoning, tokens_cache_read, tokens_cache_write,
        summary_additions, summary_deletions, summary_files,
        time_created, time_updated, time_archived from session_v2`).all();
      for (const r of rows) {
        const tokens = addTokens(emptyTokens(), {
          input: r.tokens_input,
          output: Number(r.tokens_output || 0) + Number(r.tokens_reasoning || 0),
          reasoning: r.tokens_reasoning,
          cache_read: r.tokens_cache_read,
          cache_write: r.tokens_cache_write,
        });
        const updated = toMs(r.time_updated);
        const day = updated ? dayKey(updated) : null;
        sessions.push({
          harness: "opencode",
          id: r.id,
          title: r.title || null,
          prompt: null,
          cwd: r.directory,
          branch: null,
          model: opencodeModel(r.model),
          agent: r.agent || null,
          version: r.version,
          created: toMs(r.time_created),
          updated,
          turns: turns.get(r.id) ?? null,
          tokens: tokens.total ? tokens : null,
          cost: Number(r.cost) || 0,
          changes: r.summary_files != null
            ? { files: r.summary_files, additions: r.summary_additions ?? 0, deletions: r.summary_deletions ?? 0 }
            : null,
          subagents: 0,
          parent: r.parent_id || null,
          forked_from: r.fork_session_id || null,
          archived: Boolean(r.time_archived),
          file,
          // OpenCode keeps one running total per session, so its day is the day
          // it was last active.
          daily: day && tokens.total ? { [day]: tokens.total } : {},
        });
      }
    } else if (tables.has("session")) {
      for (const r of db.prepare("select id, parent_id, directory, title, version, time_created, time_updated from session").all()) {
        sessions.push({
          harness: "opencode", id: r.id, title: r.title || null, cwd: r.directory, version: r.version,
          created: toMs(r.time_created), updated: toMs(r.time_updated), turns: null, tokens: null,
          cost: null, subagents: 0, parent: r.parent_id || null, file, daily: {},
        });
      }
    }
    return { found: true, sessions: countSubagents(sessions) };
  } finally {
    db.close();
  }
}