#!/usr/bin/env node
// Lists every coding-agent session stored on this machine, for the Herdr
// agent-sessions pane: Claude Code, Codex, Antigravity CLI, OpenCode, Pi and oh-my-pi.
//
// The pane runs this on each machine it can reach (this computer, WSL, ssh
// hosts) and merges the answers, because each harness keeps its history only
// on the machine it ran on. It prints one JSON document on stdout, keeps its
// parse caches locally, and mirrors session metadata to a shared backup
// folder only when enabled.
//
// Reads only what a session list needs: ids, titles, folders, models, token
// counts and the opening of the first prompt. Never tool output, file
// contents or credentials (OpenCode's database holds account tokens in other
// tables; only session tables are queried).

import { backupSettings, backupRecord, configure } from "./backup.mjs";
import { scanImports } from "./adapters/imports.mjs";
import { scanPi } from "./adapters/pi.mjs";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const VERSION = 1;
const CACHE_VERSION = 2;
// A transcript bigger than this is listed without its tokens rather than read:
// one runaway log must not stall the whole pane.
const MAX_PARSE_BYTES = 256 * 1024 * 1024;
const PROMPT_CHARS = 240;
const DAILY_DAYS = 30;
const HARNESS_NAMES = ["claude", "codex", "antigravity", "opencode", "pi", "omp", "imported"];

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : fallback;
};
const LIMIT = Math.max(1, Number(opt("--limit", 2000)) || 2000);
// A synced folder such as Google Drive can take seconds per hundred files on a
// first read, and Herdr gives a refresh 60 s in total. Past this many ms after
// start, uncached backup records are left for the next run, so every refresh
// saves progress instead of timing out and starting over.
const DEFAULT_READ_BUDGET_MS = 30_000;
const READ_BUDGET_MS = (() => {
  const n = Number(opt("--read-budget", DEFAULT_READ_BUDGET_MS));
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_READ_BUDGET_MS;
})();
// Herdr hands a mod at most 8 MiB of a program's output and cuts the rest. Cut
// JSON parses as nothing, so the pane would list no session at all.
const DEFAULT_MAX_BYTES = 6 * 1024 * 1024;
const MAX_BYTES = Math.max(1, Number(opt("--max-bytes", DEFAULT_MAX_BYTES)) || DEFAULT_MAX_BYTES);
const PRETTY = args.includes("--pretty");
const NO_CACHE = args.includes("--no-cache");

const HOME = os.homedir();
const CACHE_DIR = path.join(process.env.XDG_CACHE_HOME || path.join(HOME, ".cache"), "herdr-sessions");
const CACHE_FILE = path.join(CACHE_DIR, "index-cache.json");
const ARCHIVE_STATE_FILE = path.join(CACHE_DIR, "archive-state.json");
const ARCHIVE_READ_CACHE_FILE = path.join(CACHE_DIR, "archive-read-cache.json");
const RELAY_DIR = path.join(CACHE_DIR, "relay");
const READ_ARCHIVE = args.includes("--read-archive");

// WSL_DISTRO_NAME is only set in shells wsl.exe starts, not always in the
// environment Herdr's core hands a command; the release name is close enough
// to tell distros apart.
function osReleaseName() {
  try {
    return fs.readFileSync("/etc/os-release", "utf8").match(/^NAME="?([^"\n]+)"?/m)?.[1] ?? null;
  } catch {
    return null;
  }
}

export function machineId(info) {
  const raw = [info.os, info.hostname, info.os === "wsl" ? info.wsl_distro : null].filter(Boolean).join("-");
  return raw.toLowerCase().replace(/[^a-z0-9.-]+/g, "-").replace(/^-+|-+$/g, "") || "unknown";
}

export function machineTitle(info) {
  const os = { windows: "Windows", wsl: "WSL", macos: "macOS", linux: "Linux" }[info.os] ?? info.os;
  return [os, info.os === "wsl" ? info.wsl_distro : null, info.hostname].filter(Boolean).join(" · ");
}

function machineInfo() {
  let kind = process.platform === "win32" ? "windows" : process.platform === "darwin" ? "macos" : "linux";
  if (kind === "linux") {
    try {
      if (/microsoft/i.test(fs.readFileSync("/proc/version", "utf8"))) kind = "wsl";
    } catch {}
  }
  const info = {
    os: kind,
    hostname: os.hostname(),
    wsl_distro: kind === "wsl" ? process.env.WSL_DISTRO_NAME || osReleaseName() : null,
    home: HOME,
    node: process.versions.node,
  };
  if (backup.device) info.hostname = backup.device;
  info.id = machineId(info);
  info.label = machineTitle(info);
  return info;
}

const backup = backupSettings();
export function archiveDir() {
  return backup.dir ?? null;
}

// Local calendar day, since "today" in the chart should match the clock on
// the machine the person is looking at, not UTC.
function dayKey(ms) {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return null;
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function toMs(v) {
  if (v == null || v === "") return null;
  if (typeof v === "number") return v < 1e12 ? v * 1000 : v;
  const n = Date.parse(String(v).replace(" ", "T").replace(/(\.\d{3})\d+/, "$1"));
  return Number.isNaN(n) ? null : n;
}

function clip(text) {
  const s = String(text ?? "").replace(/\s+/g, " ").trim();
  return s.length > PROMPT_CHARS ? `${s.slice(0, PROMPT_CHARS - 1)}…` : s;
}

function emptyTokens() {
  return { input: 0, output: 0, reasoning: 0, cache_read: 0, cache_write: 0, total: 0 };
}

function addTokens(into, t) {
  for (const k of ["input", "output", "reasoning", "cache_read", "cache_write"]) into[k] += Number(t[k]) || 0;
  into.total = into.input + into.output + into.cache_read + into.cache_write;
  return into;
}

function addDaily(into, from) {
  for (const [day, n] of Object.entries(from ?? {})) into[day] = (into[day] ?? 0) + n;
  return into;
}

function walk(dir, accept, out = []) {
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

function readLines(file) {
  return fs.readFileSync(file, "utf8").split("\n");
}

function parseLine(line) {
  if (!line || line.charCodeAt(0) !== 123) return null;
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- cache

function loadCache() {
  if (NO_CACHE) return { v: CACHE_VERSION, files: {} };
  try {
    const c = JSON.parse(fs.readFileSync(CACHE_FILE, "utf8"));
    if (c?.v === CACHE_VERSION && c.files && typeof c.files === "object") return c;
  } catch {}
  return { v: CACHE_VERSION, files: {} };
}

function saveCache(cache, seen) {
  if (NO_CACHE) return;
  for (const k of Object.keys(cache.files)) if (!seen.has(k)) delete cache.files[k];
  try {
    fs.mkdirSync(CACHE_DIR, { recursive: true, mode: 0o700 });
    const tmp = `${CACHE_FILE}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(cache), { mode: 0o600 });
    fs.renameSync(tmp, CACHE_FILE);
  } catch {
    // A cache that cannot be written only makes the next run slower.
  }
}

// Parses a file only when its size or mtime moved since the last run: a live
// transcript is re-read, the hundreds of finished ones are not.
function cached(cache, seen, file, parse) {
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

// ---------------------------------------------------------------- Claude Code

function claudeText(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    if (content.some((b) => b?.type === "tool_result")) return "";
    const t = content.find((b) => b?.type === "text");
    return t?.text ?? "";
  }
  return "";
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

function scanClaude(cache, seen) {
  const root = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(HOME, ".claude"), "projects");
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

function safeDirs(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return [];
  }
}

function safeFiles(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name);
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------- Codex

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

function scanCodex(cache, seen) {
  const home = process.env.CODEX_HOME || path.join(HOME, ".codex");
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
  const byId = new Map(sessions.map((s) => [s.id, s]));
  for (const s of sessions) {
    const p = s.parent && byId.get(s.parent);
    if (p) p.subagents += 1;
  }
  return { found: true, sessions };
}

// ---------------------------------------------------------------- SQLite sources

let sqlite;
async function openDb(file) {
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

function tableNames(db) {
  return new Set(db.prepare("select name from sqlite_master where type in ('table','view')").all().map((r) => r.name));
}

// ---------------------------------------------------------------- OpenCode

function opencodeDbPath() {
  const candidates = [
    path.join(process.env.XDG_DATA_HOME || path.join(HOME, ".local", "share"), "opencode", "opencode.db"),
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

async function scanOpenCode() {
  const file = opencodeDbPath();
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
    const byId = new Map(sessions.map((s) => [s.id, s]));
    for (const s of sessions) {
      const p = s.parent && byId.get(s.parent);
      if (p) p.subagents += 1;
    }
    return { found: true, sessions };
  } finally {
    db.close();
  }
}

// ---------------------------------------------------------------- Antigravity CLI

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

async function scanAntigravity(cache, seen) {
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
    const byId = new Map(sessions.map((s) => [s.id, s]));
    for (const s of sessions) {
      const p = s.parent && byId.get(s.parent);
      if (p) p.subagents += 1;
    }
    return { found: true, sessions };
  } finally {
    db.close();
  }
}

// ---------------------------------------------------------------- archive

function sessionFileName(id) {
  return `${String(id).replace(/[^A-Za-z0-9._-]/g, "_")}.json`;
}

function writeJsonAtomic(file, value, { mode } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value), { mode: mode ?? 0o600, flag: "wx" });
  fs.renameSync(tmp, file);
}

function readManifest(dir) {
  let m = null;
  try {
    m = JSON.parse(fs.readFileSync(ARCHIVE_STATE_FILE, "utf8"));
  } catch {}
  // A different archive folder means every record has to be written afresh.
  if (!m || m.dir !== dir || typeof m.entries !== "object" || m.entries === null) {
    return { dir, entries: {}, machines: {} };
  }
  return { dir, entries: m.entries, machines: m.machines && typeof m.machines === "object" ? m.machines : {} };
}

function takeArchiveLock() {
  const lock = path.join(CACHE_DIR, "archive.lock");
  try {
    fs.mkdirSync(lock);
    return lock;
  } catch {
    try {
      if (Date.now() - fs.statSync(lock).mtimeMs < 120000) return null;
      fs.rmSync(lock, { recursive: true, force: true });
    } catch {
      return null;
    }
    try {
      fs.mkdirSync(lock);
      return lock;
    } catch {
      return null;
    }
  }
}

export function writeArchive(dir, machine, sessions, { complete = new Set(), relayedBy = null } = {}) {
  try {
    fs.mkdirSync(CACHE_DIR, { recursive: true, mode: 0o700 });
    if (typeof machine.id !== "string" || !/^[a-z0-9][a-z0-9._-]{0,199}$/i.test(machine.id)) throw new Error("Invalid machine id");
    const lock = takeArchiveLock();
    if (!lock) return { skipped: "busy" };
    try {
      const manifest = readManifest(dir);
      const entries = manifest.entries;
      const machines = manifest.machines;
      const now = Date.now();
      const present = new Set();
      let wrote = 0;
      let gone = 0;

      for (const s of sessions ?? []) {
        if (typeof s?.id !== "string" || !s.id || !HARNESS_NAMES.includes(s.harness)) continue;
        const key = `${machine.id}|${s.harness}|${s.id}`;
        present.add(key);
        const rec = backupRecord(s, backup.mode);
        const hash = crypto.createHash("sha1").update(JSON.stringify(rec)).digest("hex");
        const entry = entries[key];
        const file = path.join(dir, "machines", machine.id, s.harness, sessionFileName(s.id));
        if (entry?.hash === hash && !entry.gone && (!READ_ARCHIVE || fs.existsSync(file))) continue;
        let first = entry?.first ?? null;
        if (!entry) {
          // Keep first-seen times even when the local manifest was lost.
          try {
            const old = JSON.parse(fs.readFileSync(file, "utf8"));
            if (old?.backup_first_at) first = old.backup_first_at;
          } catch {}
        }
        const out = { v: 1, machine_id: machine.id, backup_first_at: first ?? now, backup_at: now, gone_at: null, ...rec };
        writeJsonAtomic(file, out);
        entries[key] = { hash, first: first ?? now, gone: false };
        wrote += 1;
      }

      if (complete instanceof Set) {
        const prefix = `${machine.id}|`;
        for (const [key, entry] of Object.entries(entries)) {
          if (!key.startsWith(prefix) || entry.gone || present.has(key)) continue;
          const rest = key.slice(prefix.length);
          const sep = rest.indexOf("|");
          const harness = sep >= 0 ? rest.slice(0, sep) : rest;
          const id = sep >= 0 ? rest.slice(sep + 1) : "";
          if (!complete.has(harness)) continue;
          const file = path.join(dir, "machines", machine.id, harness, sessionFileName(id));
          try {
            const rec = JSON.parse(fs.readFileSync(file, "utf8"));
            if (!rec.gone_at) {
              rec.gone_at = now;
              writeJsonAtomic(file, rec);
            }
            entry.gone = true;
            gone += 1;
          } catch {}
        }
      }

      const info = {
        v: 1,
        id: machine.id,
        label: machine.label ?? machineTitle(machine),
        os: machine.os ?? null,
        hostname: machine.hostname ?? null,
        wsl_distro: machine.wsl_distro ?? null,
        home: backup.mode === "summary" ? machine.home ?? null : null,
        last_seen: now,
        relayed_by: relayedBy,
      };
      const sig = JSON.stringify({ ...info, last_seen: 0 });
      const prev = machines[machine.id];
      const stale = !prev || prev.sig !== sig || !(now - (prev.last_seen ?? 0) < 10 * 60000);
      if (stale) {
        writeJsonAtomic(path.join(dir, "machines", machine.id, "machine.json"), info);
      }
      machines[machine.id] = { last_seen: stale ? now : (prev?.last_seen ?? now), sig };

      writeJsonAtomic(ARCHIVE_STATE_FILE, manifest, { mode: 0o600 });
      return { wrote, gone, skipped: null };
    } finally {
      try {
        fs.rmSync(lock, { recursive: true, force: true });
      } catch {}
    }
  } catch (e) {
    return { error: String(e?.message ?? e).slice(0, 200) };
  }
}

function loadReadCache() {
  if (NO_CACHE) return { v: 1, files: {} };
  try {
    const c = JSON.parse(fs.readFileSync(ARCHIVE_READ_CACHE_FILE, "utf8"));
    if (c?.v === 1 && c.files && typeof c.files === "object") return c;
  } catch {}
  return { v: 1, files: {} };
}

function saveReadCache(cache, seen) {
  if (NO_CACHE) return;
  for (const k of Object.keys(cache.files)) if (!seen.has(k)) delete cache.files[k];
  try {
    writeJsonAtomic(ARCHIVE_READ_CACHE_FILE, cache, { mode: 0o600 });
  } catch {}
}

// Reading a record a synced folder has not downloaded yet waits on the
// network (about half a second on Google Drive), and parallel reads cut that
// about fourfold, with no gain past eight.
const ARCHIVE_READ_CONCURRENCY = 8;

export async function readArchive(dir, { deadline = Infinity } = {}) {
  const cache = loadReadCache();
  const seen = new Set();
  const machines = [];
  const sessions = [];
  let bad = 0;
  let pending = 0;

  // Stat first: it is cheap even for files not downloaded yet, and it tells
  // which records the cache already holds.
  const items = [];
  const stat = (file, mid, harness) => {
    let st;
    try {
      st = fs.statSync(file);
    } catch {
      return;
    }
    if (!st.isFile() || st.size > 128 * 1024) {
      bad++;
      return;
    }
    seen.add(file);
    const hit = cache.files[file];
    const fresh = hit && hit.size === st.size && hit.mtimeMs === st.mtimeMs;
    items.push({ file, mid, harness, st, rec: fresh ? hit.rec : undefined });
  };
  for (const mid of safeDirs(path.join(dir, "machines"))) {
    const mdir = path.join(dir, "machines", mid);
    stat(path.join(mdir, "machine.json"), mid, null);
    for (const h of HARNESS_NAMES) {
      for (const name of safeFiles(path.join(mdir, h))) {
        if (name.endsWith(".json")) stat(path.join(mdir, h, name), mid, h);
      }
    }
  }

  // Newest first, so a partial read still shows recent history.
  const queue = items.filter((it) => it.rec === undefined).sort((a, b) => b.st.mtimeMs - a.st.mtimeMs);
  let next = 0;
  const worker = async () => {
    while (next < queue.length && Date.now() <= deadline) {
      const it = queue[next++];
      let rec = null;
      try {
        const parsed = JSON.parse(await fs.promises.readFile(it.file, "utf8"));
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) rec = parsed;
      } catch {}
      it.rec = rec;
      if (rec) cache.files[it.file] = { size: it.st.size, mtimeMs: it.st.mtimeMs, rec };
      else delete cache.files[it.file];
    }
  };
  await Promise.all(Array.from({ length: ARCHIVE_READ_CONCURRENCY }, worker));

  for (const it of items) {
    // Past the deadline: left for the next run, with any stale entry kept.
    if (it.rec === undefined) {
      pending += 1;
      continue;
    }
    const rec = it.rec;
    if (!rec) {
      bad += 1;
      continue;
    }
    if (it.harness === null) {
      if (rec.id === it.mid) machines.push(rec);
    } else if (rec.v === 1 && rec.machine_id === it.mid && rec.harness === it.harness && typeof rec.id === "string" && rec.id) {
      sessions.push({ ...backupRecord(rec, "summary"), v: 1, machine_id: it.mid,
        backup_first_at: rec.backup_first_at, backup_at: rec.backup_at, gone_at: rec.gone_at });
    } else bad++;
  }

  saveReadCache(cache, seen);
  sessions.sort((a, b) => (b.updated ?? 0) - (a.updated ?? 0));
  const cap = LIMIT * 4;
  const truncated = sessions.length > cap;
  if (truncated) sessions.length = cap;
  return { dir, machines, sessions, bad, pending, truncated };
}

function cleanOldRelays() {
  try {
    for (const name of safeFiles(RELAY_DIR)) {
      if (!name.endsWith(".json")) continue;
      const file = path.join(RELAY_DIR, name);
      try {
        if (Date.now() - fs.statSync(file).mtimeMs > 3600000) fs.rmSync(file, { force: true });
      } catch {}
    }
  } catch {}
}

async function runRelay(file) {
  if (path.dirname(path.resolve(file)) !== path.resolve(RELAY_DIR) || !/^relay-[a-z0-9_-]+-\d+\.json$/i.test(path.basename(file))) {
    return { error: "not a relay file" };
  }
  let result;
  try {
    const dir = archiveDir();
    if (!dir) {
      result = { error: "no-archive" };
      return result;
    }
    const out = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!backup.relay || out?.backup?.allowRelay !== true || out.archive) return { error: "relay disabled" };
    const machine = { ...(out?.machine ?? {}) };
    if (!machine.id) machine.id = machineId(machine);
    if (!machine.label) machine.label = machineTitle(machine);
    let complete = new Set();
    if (!out?.truncated) {
      complete = new Set(Object.entries(out?.harnesses ?? {}).filter(([, v]) => !v?.error).map(([n]) => n));
    }
    result = writeArchive(dir, machine, out?.sessions ?? [], { complete, relayedBy: machineInfo().id });
  } catch (e) {
    result = { error: String(e?.message ?? e).slice(0, 200) };
  } finally {
    try {
      fs.rmSync(file, { force: true });
    } catch {}
    cleanOldRelays();
  }
  return result;
}

// ---------------------------------------------------------------- main

export async function collect() {
  const started = Date.now();
  const cache = loadCache();
  const seen = new Set();
  const harnesses = {};
  let sessions = [];
  const piContext = { home: HOME, cache, seen, walk, cached, readLines, parseLine, clip, toMs, dayKey, emptyTokens, addTokens };
  const sources = {
    imported: () => scanImports(path.join(HOME, ".local", "share", "herdr-sessions", "imports")),
    pi: () => scanPi("pi", piContext),
    omp: () => scanPi("omp", piContext),
    claude: async () => scanClaude(cache, seen),
    codex: async () => scanCodex(cache, seen),
    opencode: scanOpenCode,
    antigravity: () => scanAntigravity(cache, seen),
  };
  for (const [name, scan] of Object.entries(sources)) {
    const t0 = Date.now();
    try {
      const r = await scan();
      harnesses[name] = { found: r.found, sessions: r.sessions.length, ms: Date.now() - t0 };
      if (r.invalid) harnesses[name].error = `${r.invalid} unreadable session cards`;
      sessions.push(...r.sessions);
    } catch (e) {
      harnesses[name] = { found: true, sessions: 0, error: String(e?.message ?? e).slice(0, 300), ms: Date.now() - t0 };
    }
  }
  saveCache(cache, seen);

  sessions.sort((a, b) => (b.updated ?? 0) - (a.updated ?? 0));
  // Resuming into a deleted folder fails; the pane offers home instead.
  const exists = new Map();
  for (const s of sessions) {
    if (!s.cwd) continue;
    if (!exists.has(s.cwd)) exists.set(s.cwd, fs.existsSync(s.cwd));
    if (!exists.get(s.cwd)) s.cwd_missing = true;
  }
  const machine = machineInfo();
  const dir = archiveDir();
  let archive = null;
  if (dir) {
    try {
      fs.mkdirSync(RELAY_DIR, { recursive: true, mode: 0o700 });
    } catch {}
    const complete = new Set(Object.entries(harnesses).filter(([, h]) => !h?.error).map(([name]) => name));
    // The backup keeps every session, not just the newest LIMIT the pane shows.
    const write = writeArchive(dir, machine, sessions, { complete });
    archive = { dir, relay_dir: RELAY_DIR, write, read: null };
    if (READ_ARCHIVE) {
      try {
        archive.read = await readArchive(dir, { deadline: started + READ_BUDGET_MS });
      } catch (e) {
        archive.read = { dir, machines: [], sessions: [], bad: 0, pending: 0, truncated: false, error: String(e?.message ?? e).slice(0, 200) };
      }
    }
  }
  const truncated = sessions.length > LIMIT;
  if (truncated) sessions = sessions.slice(0, LIMIT);

  // Per-session daily maps are folded into one chart per harness, so the
  // pane gets thirty numbers per harness rather than one map per session.
  const cutoff = dayKey(Date.now() - (DAILY_DAYS - 1) * 86400000);
  const daily = {};
  for (const s of sessions) {
    for (const [day, n] of Object.entries(s.daily ?? {})) {
      if (day < cutoff) continue;
      const row = (daily[day] ??= {});
      row[s.harness] = (row[s.harness] ?? 0) + n;
    }
    delete s.daily;
  }

  return fitOutput({
    v: VERSION,
    generated_at: Date.now(),
    took_ms: Date.now() - started,
    machine,
    // The pane hands this path, as WSL mounts it, to WSL machines that have
    // no clone of their own.
    script: (() => {
      try {
        return fs.realpathSync(new URL(import.meta.url));
      } catch {
        return null;
      }
    })(),
    archive,
    backup,
    harnesses,
    truncated,
    daily,
    sessions,
  });
}

// The fields the agent-sessions pane copies from a backup record onto the live
// session it matches, when the live session lacks them.
const BACKUP_FILL_FIELDS = ["title", "prompt", "last_prompt", "model", "effort", "branch", "cwd"];

const jsonBytes = (value) => Buffer.byteLength(JSON.stringify(value));

// How many leading items of a newest-first list fit in `room` bytes of JSON.
function fittingCount(list, room) {
  let used = 0;
  for (let i = 0; i < list.length; i++) {
    used += jsonBytes(list[i]) + 1;
    if (used > room) return i;
  }
  return list.length;
}

// This machine's backup records repeat sessions the output already carries in
// full, and from such a record the pane reads only its backup times and any
// field the live session lacks. A stub keeps exactly that, which leaves room
// for what the pane cannot get anywhere else: other machines' sessions, and
// this machine's deleted or older ones.
function slimOwnBackup(records, machineId, live) {
  const byKey = new Map(live.map((s) => [`${s.harness}|${s.id}`, s]));
  return records.map((r) => {
    const s = r.machine_id === machineId ? byKey.get(`${r.harness}|${r.id}`) : undefined;
    if (!s) return r;
    const stub = {
      v: r.v,
      machine_id: r.machine_id,
      harness: r.harness,
      id: r.id,
      backup_first_at: r.backup_first_at,
      backup_at: r.backup_at,
    };
    for (const f of BACKUP_FILL_FIELDS) if (s[f] == null && r[f] != null) stub[f] = r[f];
    return stub;
  });
}

// Keeps the output within MAX_BYTES: this machine's sessions first, since the
// pane shows them by default, then backup records, newest first. A list that
// loses entries is marked truncated, so the pane does not take a session left
// out for a deleted one.
function fitOutput(out) {
  const read = out.archive?.read ?? null;
  const backup = read?.sessions ?? [];
  if (read) read.sessions = [];
  const local = out.sessions;
  out.sessions = [];
  const keepLocal = fittingCount(local, MAX_BYTES - jsonBytes(out));
  out.sessions = keepLocal < local.length ? local.slice(0, keepLocal) : local;
  if (keepLocal < local.length) out.truncated = true;
  if (read) {
    const slim = slimOwnBackup(backup, out.machine?.id, out.sessions);
    const keepBackup = fittingCount(slim, MAX_BYTES - jsonBytes(out));
    read.sessions = keepBackup < slim.length ? slim.slice(0, keepBackup) : slim;
    if (keepBackup < slim.length) read.truncated = true;
  }
  return out;
}

const isMain = (() => {
  try {
    return fs.realpathSync(process.argv[1] ?? "") === fs.realpathSync(new URL(import.meta.url));
  } catch {
    return false;
  }
})();

// A launcher that cannot create a symlink can import main instead.
export async function main() {
  if (args.includes("--configure") || args.includes("--status")) {
    try {
      const state = args.includes("--configure") ? configure(opt("--configure", null), opt("--mode", "counts")) : backup;
      console.log(JSON.stringify(state));
      if (state.error) process.exitCode = 1;
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
    return;
  }
  if (args.includes("--where")) {
    process.stdout.write(`${archiveDir() ?? ""}\n`);
    return;
  }
  if (args.includes("--archive-only")) {
    // The hook runs on every turn: save nothing and scan nothing when there is
    // no backup folder to save into.
    if (!archiveDir()) return;
    await collect();
    return;
  }
  const relayFile = opt("--relay", null);
  if (relayFile) {
    const result = await runRelay(relayFile);
    process.stdout.write(`${JSON.stringify({ relay: result }, null, PRETTY ? 2 : 0)}\n`);
    return;
  }
  const out = await collect();
  process.stdout.write(`${JSON.stringify(out, null, PRETTY ? 2 : 0)}\n`);
}

if (isMain) await main();
