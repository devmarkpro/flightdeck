#!/usr/bin/env node
// Agent hook: publishes live, non-secret session activity for Flightdeck to
// one file per terminal pane:
//
//   Herdr: ${XDG_CACHE_HOME:-~/.cache}/herdr-telemetry/<HC_TERMINAL_ID>.activity.json
//   Rex:   ${XDG_CACHE_HOME:-~/.cache}/flightdeck/activity/rex-<block uuid>.activity.json
//
// (core/schema/activity.schema.json). Outside a pane of a known host it does
// nothing.
//
//   node agent-activity.mjs --agent claude|codex|antigravity
//
// A status line or plugin sidecar (<id>.json) refreshes between turns, so it
// can not say what an agent is doing *now*: which tool runs, whether a
// permission prompt is waiting, how many subagents are out. Hooks fire at
// those moments. Each harness names its events and fields differently; the
// adapters below turn them into one shape, so every mod reads one schema.
//
// Claude Code and Codex run it with "async": true, so hooks may finish out of
// order or at the same time. Every write therefore happens under a mkdir lock
// (atomic on every platform), and a tool's end is remembered so a late start
// can not resurrect it. Antigravity has no async hooks; it waits for this
// script, which takes well under 100 ms.
//
// Only metadata is written: tool names, file basenames and the human-written
// Bash `description`, never commands, prompts, file contents or replies.
//
// When a turn or session ends, it also asks the sessions indexer to refresh
// the machine's configured backup, even if the Sessions pane is never opened.

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { activityDir, herdrTelemetryDir, sessionsCacheDir } from "../paths.mjs";

const argAgent = (() => {
  const i = process.argv.indexOf("--agent");
  return i > 0 ? process.argv[i + 1] : "claude";
})();
const AGENT = ["claude", "codex", "antigravity"].includes(argAgent) ? argAgent : "claude";

// Antigravity reads a JSON decision from every hook's stdout; `{}` changes
// nothing. Printed first, so even an early exit below answers it.
if (AGENT === "antigravity") process.stdout.write("{}\n");

// The pane this hook runs in. Herdr names it HC_TERMINAL_ID; Rex names it
// REX_BLOCK ("block:<uuid>"), which becomes "rex-<uuid>" so it is a safe file
// name and cannot collide with a Herdr id.
function pane() {
  const herdr = process.env.HC_TERMINAL_ID ?? "";
  if (herdr) return /^[A-Za-z0-9._-]+$/.test(herdr) ? { id: herdr, dir: herdrTelemetryDir() } : null;
  const rex = String(process.env.REX_BLOCK ?? "").match(/^block:([0-9a-f-]{36})$/i);
  return rex ? { id: `rex-${rex[1].toLowerCase()}`, dir: activityDir() } : null;
}
const where = pane();
if (!where) process.exit(0);
const tid = where.id;

const started = Date.now();
const MAX_FINISHED = 64;
const STALE_MS = 6 * 60 * 60 * 1000;
const RETRYABLE = new Set(["EEXIST", "EPERM", "EACCES", "EBUSY"]);

function readStdin() {
  try {
    return JSON.parse(fs.readFileSync(0, "utf8") || "{}");
  } catch {
    return {};
  }
}

function clip(s, n = 72) {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}

function base(p) {
  const s = String(p ?? "");
  return s ? s.split(/[\\/]/).filter(Boolean).pop() ?? s : "";
}

// "replace_file_content" -> "Replace file content"
function humanize(name) {
  const s = String(name ?? "").replace(/[_-]+/g, " ").trim();
  return s ? s[0].toUpperCase() + s.slice(1) : "Tool";
}

const PATH_KEYS = /^(file_?path|absolute_?path|target_?file|notebook_?path|path|file)$/i;

function pathArg(input) {
  if (!input || typeof input !== "object") return "";
  for (const [k, v] of Object.entries(input)) {
    if (PATH_KEYS.test(k) && typeof v === "string" && v) return base(v);
  }
  return "";
}

// Codex's apply_patch carries whole patches; only the file names are kept.
function patchFiles(input) {
  const text = typeof input === "string" ? input : (input?.input ?? input?.patch ?? "");
  const files = [...String(text).matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)].map((m) => base(m[1]));
  if (files.length === 0) return "";
  return files.length > 1 ? `${files[0]} +${files.length - 1}` : files[0];
}

// A short label a person can read at a glance, without leaking command text.
function toolLabel(name, input) {
  const i = input && typeof input === "object" ? input : {};
  const n = String(name ?? "");
  if (n.startsWith("mcp__")) {
    const [, server, tool] = n.split("__");
    return `MCP ${server}: ${tool ?? ""}`.trim();
  }
  switch (n) {
    case "Bash":
    case "PowerShell":
      return i.description ? `${n}: ${clip(i.description, 60)}` : n;
    case "shell":
    case "exec_command":
    case "local_shell":
    case "unified_exec":
    case "run_command":
      return "Shell command";
    case "apply_patch": {
      const f = patchFiles(input);
      return f ? `Patch ${f}` : "Apply patch";
    }
    case "Agent":
    case "Task":
    case "spawn_agent":
      return `Agent: ${clip(i.description || i.subagent_type || i.agent_type || "subagent", 50)}`;
    case "WebFetch":
      try {
        return `WebFetch ${new URL(i.url).host}`;
      } catch {
        return n;
      }
    case "Skill":
      return i.skill ? `Skill: ${clip(i.skill, 40)}` : n;
    default: {
      const label = /^[A-Z]/.test(n) ? n : humanize(n);
      const file = pathArg(i);
      return file ? `${label} ${file}` : label || "tool";
    }
  }
}

// Each harness's payload, as one event shape. Unknown events become null.
function normalize(raw) {
  if (AGENT === "antigravity") {
    const call = raw.toolCall ?? {};
    const map = {
      SessionStart: "SessionStart",
      PreInvocation: "TurnActivity",
      PreToolUse: "PreToolUse",
      PostToolUse: raw.error ? "PostToolUseFailure" : "PostToolUse",
      Stop: raw.error ? "StopFailure" : "Stop",
    };
    const name = map[raw.hookEventName ?? raw.hook_event_name];
    if (!name) return null;
    return {
      name,
      session_id: raw.rootConversationId ?? raw.conversationId ?? null,
      tool_use_id: call.id ?? null,
      tool_name: call.name ?? null,
      tool_input: call.args ?? null,
      error: raw.error ?? raw.terminationReason ?? null,
    };
  }
  // Claude Code and Codex share the hooks.json shape and field names.
  return {
    name: raw.hook_event_name ?? null,
    session_id: raw.session_id ?? null,
    permission_mode: raw.permission_mode ?? null,
    source: raw.source ?? null,
    tool_use_id: raw.tool_use_id ?? null,
    tool_name: raw.tool_name ?? null,
    tool_input: raw.tool_input ?? null,
    agent_id: raw.agent_id ?? null,
    agent_type: raw.agent_type ?? null,
    notification_type: raw.notification_type ?? null,
    server: raw.mcp_server_name ?? raw.server_name ?? null,
    error: raw.error ?? raw.error_type ?? raw.reason ?? null,
  };
}

function emptyState() {
  return {
    v: 1,
    agent: AGENT,
    terminal: tid,
    ts: Math.floor(started / 1000),
    session_id: null,
    session_source: null,
    session_started_at: null,
    permission_mode: null,
    turn_started_at: null,
    blocker: null,
    tools: {},
    finished: [],
    subagents: {},
    compactions: 0,
    last_error: null,
  };
}

function apply(state, ev) {
  const name = ev.name;
  const nowSec = Math.floor(started / 1000);
  state.ts = nowSec;
  state.agent = AGENT;
  if (ev.session_id) {
    // A different session in the same terminal (/clear, a new run) owns none
    // of the previous one's tools, subagents or blockers.
    if (state.session_id && state.session_id !== ev.session_id && name !== "SessionStart") {
      Object.assign(state, emptyState(), { session_id: ev.session_id });
    }
    state.session_id = ev.session_id;
  }
  if (ev.permission_mode) state.permission_mode = ev.permission_mode;

  const toolId = ev.tool_use_id ?? null;
  const endTool = () => {
    if (toolId) {
      delete state.tools[toolId];
      state.finished = [...state.finished.filter((x) => x !== toolId), toolId].slice(-MAX_FINISHED);
    }
    // Codex's PermissionRequest carries no tool id, so any tool ending clears
    // an unattributed prompt: it can only have been answered.
    const b = state.blocker;
    if (b?.kind === "permission" && (!toolId || !b.tool_use_id || b.tool_use_id === toolId)) {
      state.blocker = null;
    }
  };

  switch (name) {
    case "SessionStart":
      if (ev.source === "compact") {
        // Same session continuing: background subagents and its start time
        // survive compaction, and PostCompact already counted it.
        state.session_source = "compact";
        state.blocker = null;
        break;
      }
      Object.assign(state, emptyState(), {
        session_id: ev.session_id ?? null,
        session_source: ev.source ?? null,
        session_started_at: nowSec,
        permission_mode: ev.permission_mode ?? null,
      });
      break;
    case "UserPromptSubmit":
      state.turn_started_at = nowSec;
      state.blocker = null;
      state.last_error = null;
      break;
    case "TurnActivity":
      // Antigravity has no prompt hook; its first model call starts the turn.
      if (!state.turn_started_at) {
        state.turn_started_at = nowSec;
        state.last_error = null;
      }
      break;
    case "PreToolUse":
      if (toolId && !state.finished.includes(toolId)) {
        state.tools[toolId] = {
          name: ev.tool_name ?? "tool",
          label: toolLabel(ev.tool_name, ev.tool_input),
          since: nowSec,
          agent_id: ev.agent_id ?? null,
        };
      }
      break;
    case "PermissionRequest":
      state.blocker = {
        kind: "permission",
        label: `Approve ${toolLabel(ev.tool_name, ev.tool_input)}`,
        tool_use_id: toolId,
        since: nowSec,
      };
      break;
    case "Elicitation":
      state.blocker = {
        kind: "elicitation",
        label: `MCP ${clip(ev.server ?? "server", 30)} asks for input`,
        tool_use_id: null,
        since: nowSec,
      };
      break;
    case "ElicitationResult":
      if (state.blocker?.kind === "elicitation") state.blocker = null;
      break;
    case "Notification":
      // permission_prompt duplicates PermissionRequest; a question from
      // AskUserQuestion or an agent needing input has no other hook.
      if (ev.notification_type === "agent_needs_input" && !state.blocker) {
        state.blocker = { kind: "input", label: "Waiting for your answer", tool_use_id: null, since: nowSec };
      }
      break;
    case "PostToolUse":
    case "PostToolUseFailure":
    case "PermissionDenied":
      endTool();
      break;
    case "SubagentStart":
      if (ev.agent_id) {
        state.subagents[ev.agent_id] = { type: ev.agent_type ?? "agent", since: nowSec };
      }
      break;
    case "SubagentStop":
      if (ev.agent_id) delete state.subagents[ev.agent_id];
      break;
    case "PostCompact":
      state.compactions += 1;
      break;
    case "Stop":
    case "Interrupt":
      // The turn is over: nothing of the main agent is running or waiting.
      // Background subagents outlive a turn, so they stay until SubagentStop.
      for (const [id, tool] of Object.entries(state.tools)) {
        if (!tool.agent_id) delete state.tools[id];
      }
      state.blocker = null;
      state.turn_started_at = null;
      break;
    case "StopFailure": {
      const err = ev.error ?? "error";
      state.last_error = { label: clip(typeof err === "string" ? err : JSON.stringify(err), 80), at: nowSec };
      for (const [id, tool] of Object.entries(state.tools)) {
        if (!tool.agent_id) delete state.tools[id];
      }
      state.blocker = null;
      state.turn_started_at = null;
      break;
    }
    default:
      break;
  }

  // Anything left behind by a crashed session must not read as live forever.
  const cutoff = nowSec - STALE_MS / 1000;
  for (const [id, x] of Object.entries(state.tools)) if (x.since < cutoff) delete state.tools[id];
  for (const [id, x] of Object.entries(state.subagents)) if (x.since < cutoff) delete state.subagents[id];
  return state;
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// Replacing a file a reader has open (Herdr reading the sidecar) fails on
// Windows until the reader closes it, which takes milliseconds.
function renameRetrying(from, to) {
  for (let i = 0; ; i++) {
    try {
      return fs.renameSync(from, to);
    } catch (e) {
      if (i >= 50 || !RETRYABLE.has(e?.code)) {
        fs.rmSync(from, { force: true });
        throw e;
      }
      sleep(10);
    }
  }
}

function withLock(dir, fn) {
  const lock = path.join(dir, `.${tid}.activity.lock`);
  for (let i = 0; i < 200; i++) {
    try {
      fs.mkdirSync(lock);
      try {
        return fn();
      } finally {
        fs.rmSync(lock, { recursive: true, force: true });
      }
    } catch (e) {
      // Windows reports a lock directory still being deleted as EPERM or
      // EACCES rather than EEXIST; both mean "held, try again".
      if (!RETRYABLE.has(e?.code)) throw e;
      // A lock older than a few seconds belongs to a killed hook.
      try {
        if (Date.now() - fs.statSync(lock).mtimeMs > 5000) fs.rmSync(lock, { recursive: true, force: true });
      } catch {}
      sleep(10);
    }
  }
  return undefined;
}

// The indexer of this same checkout, so a hook never runs another version's.
// A copy of this hook outside a checkout falls back to the installed link.
function indexerScript() {
  const sibling = fileURLToPath(new URL("../sessions/indexer.mjs", import.meta.url));
  if (fs.existsSync(sibling)) return sibling;
  return path.join(os.homedir(), ".local", "share", "herdr-sessions", "sessions.mjs");
}

function backupSoon(force) {
  try {
    const script = indexerScript();
    if (!fs.existsSync(script)) return;
    const stamp = path.join(sessionsCacheDir(), "hook-backup.stamp");
    if (!force) {
      try {
        if (Date.now() - fs.statSync(stamp).mtimeMs < 60000) return;
      } catch {}
    }
    fs.mkdirSync(path.dirname(stamp), { recursive: true });
    fs.writeFileSync(stamp, String(Date.now()));
    spawn(process.execPath, [script, "--archive-only"], { detached: true, stdio: "ignore", windowsHide: true }).unref();
  } catch {
    // The hook must never disturb the session.
  }
}

const raw = readStdin();
const ev = normalize(raw);
if (!ev?.name) process.exit(0);
const dir = where.dir;
const file = path.join(dir, `${tid}.activity.json`);

try {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  withLock(dir, () => {
    if (ev.name === "SessionEnd") {
      fs.rmSync(file, { force: true });
      return;
    }
    let state = emptyState();
    try {
      const prev = JSON.parse(fs.readFileSync(file, "utf8"));
      if (prev?.v === 1) state = { ...state, ...prev };
    } catch {}
    const next = apply(state, ev);
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next), { mode: 0o600 });
    renameRetrying(tmp, file);
  });
} catch {
  // Telemetry must never disturb the session.
}
// A turn or session that ended is the moment its metadata is final enough to
// keep, and the Sessions pane may never be opened. Detached so the hook returns
// at once; throttled because Stop fires after every turn.
if (["Stop", "StopFailure", "SessionEnd"].includes(ev.name)) backupSoon(ev.name === "SessionEnd");
process.exit(0);
