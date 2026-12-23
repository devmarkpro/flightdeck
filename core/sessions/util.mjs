// Helpers every harness reader shares: time and token arithmetic, tolerant
// file walking, and a parse cache keyed by size and mtime.

import fs from "node:fs";
import path from "node:path";

// A transcript bigger than this is listed without its tokens rather than read:
// one runaway log must not stall the whole list.
export const MAX_PARSE_BYTES = 256 * 1024 * 1024;
export const PROMPT_CHARS = 240;

// Local calendar day, since "today" in the chart should match the clock on
// the machine the person is looking at, not UTC.
export function dayKey(ms) {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return null;
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function toMs(v) {
  if (v == null || v === "") return null;
  if (typeof v === "number") return v < 1e12 ? v * 1000 : v;
  const n = Date.parse(String(v).replace(" ", "T").replace(/(\.\d{3})\d+/, "$1"));
  return Number.isNaN(n) ? null : n;
}

export function clip(text) {
  const s = String(text ?? "").replace(/\s+/g, " ").trim();
  return s.length > PROMPT_CHARS ? `${s.slice(0, PROMPT_CHARS - 1)}…` : s;
}

export function emptyTokens() {
  return { input: 0, output: 0, reasoning: 0, cache_read: 0, cache_write: 0, total: 0 };
}

export function addTokens(into, t) {
  for (const k of ["input", "output", "reasoning", "cache_read", "cache_write"]) into[k] += Number(t[k]) || 0;
  into.total = into.input + into.output + into.cache_read + into.cache_write;
  return into;
}

export function addDaily(into, from) {
  for (const [day, n] of Object.entries(from ?? {})) into[day] = (into[day] ?? 0) + n;
  return into;
}

export function walk(dir, accept, out = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, accept, out);
    else if (e.isFile() && accept(e.name, p)) out.push(p);
  }
  return out;
}

export function readLines(file) {
  return fs.readFileSync(file, "utf8").split("\n");
}

export function parseLine(line) {
  if (!line || line.charCodeAt(0) !== 123) return null;
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}
export function safeDirs(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return [];
  }
}

export function safeFiles(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name);
  } catch {
    return [];
  }
}
// Parses a file only when its size or mtime moved since the last run: a live
// transcript is re-read, the hundreds of finished ones are not.
export function cached(cache, seen, file, parse) {
  let st;
  try {
    st = fs.statSync(file);
  } catch {
    return null;
  }
  seen.add(file);
  const hit = cache.files[file];
  if (hit && hit.size === st.size && hit.mtime === st.mtimeMs) return hit.data;
  let data;
  if (st.size > MAX_PARSE_BYTES) data = { oversized: true, updated: st.mtimeMs };
  else {
    try {
      data = parse(file, st);
    } catch (e) {
      data = { error: String(e?.message ?? e), updated: st.mtimeMs };
    }
  }
  cache.files[file] = { size: st.size, mtime: st.mtimeMs, data };
  return data;
}

// Harness-injected turns (command echoes, caveats, reminders, AGENTS.md) are
// wrapped in tags or headed; a prompt is not. A message another Herdr agent
// sent through hc arrives as <hc from="t12">: that is a real prompt, shown
// with its sender.
export function promptText(text) {
  const s = String(text ?? "").trimStart();
  if (!s || s.startsWith("[Request interrupted") || s.startsWith("# AGENTS.md")) return null;
  const hc = s.match(/^<hc from="([^"]+)">([\s\S]*?)(?:<\/hc>\s*)?$/);
  if (hc) return `from ${hc[1]}: ${hc[2]}`;
  return s.startsWith("<") ? null : s;
}

let sqlite;
export async function openDb(file) {
  if (sqlite === undefined) {
    try {
      sqlite = await import("node:sqlite");
    } catch {
      sqlite = null;
    }
  }
  if (!sqlite) throw new Error(`node ${process.versions.node} has no node:sqlite (needs 22.5 or later)`);
  return new sqlite.DatabaseSync(file, { readOnly: true });
}

export function tableNames(db) {
  return new Set(db.prepare("select name from sqlite_master where type in ('table','view')").all().map((r) => r.name));
}

// Counts each session's spawned children on its parent, so a parent shows the
// spend it caused and a child is not mistaken for work someone would resume.
export function countSubagents(sessions) {
  const byId = new Map(sessions.map((s) => [s.id, s]));
  for (const s of sessions) {
    const p = s.parent && byId.get(s.parent);
    if (p) p.subagents += 1;
  }
  return sessions;
}
