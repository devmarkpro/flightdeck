// Rex: live agents from the Program Status Protocol (OSC 7501) that Claude
// Code, Antigravity and others already report, plus focus and open through
// the rex CLI. Installs the command palette module into Rex's config folder.
//
// Everything here goes through the documented rex CLI and `rex do` scripts,
// never the server socket's wire format, so a Rex update that keeps its CLI
// keeps this working.

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { harnessForApp, parseResumeCommand } from "../../core/harnesses/index.mjs";
import { activityDir, expandHome } from "../../core/paths.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const script = (name) => path.join(here, "lua", name);

// ---------------------------------------------------------------- finding rex

// A program started from the Dock has no shell PATH, so the CLI is also
// looked for where Rex for Mac keeps it.
export function rexCandidates({ env = process.env, home = os.homedir(), platform = process.platform } = {}) {
  const out = [];
  if (env.FLIGHTDECK_REX) out.push(expandHome(env.FLIGHTDECK_REX));
  for (const dir of String(env.PATH ?? "").split(path.delimiter)) {
    if (dir) out.push(path.join(dir, platform === "win32" ? "rex.exe" : "rex"));
  }
  if (platform === "darwin") {
    out.push(path.join(home, "Library", "Application Support", "com.superlogical.rex", "RexServer", "Versions", "Current", "Rex Server.app", "Contents", "MacOS", "rex"));
  }
  return out;
}

let rexMemo = null;
export function rexBinary(opts) {
  if (rexMemo && !opts) return rexMemo;
  const found = rexCandidates(opts).find((p) => {
    try {
      return fs.statSync(p).isFile();
    } catch {
      return false;
    }
  });
  if (!opts) rexMemo = found ?? null;
  return found ?? null;
}

function rex(args, { timeout = 10000, input } = {}) {
  const bin = rexBinary();
  if (!bin) throw new Error("rex not found. Install Rex, or set FLIGHTDECK_REX to the rex command.");
  const r = spawnSync(bin, args, { encoding: "utf8", timeout, input, windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error((r.stderr || r.stdout || `rex exited with ${r.status}`).trim().split("\n").pop());
  return r.stdout;
}

const rexJson = (args, opts) => JSON.parse(rex(args, opts) || "null");

// ---------------------------------------------------------------- normalizing

// Lua encodes an empty list as an empty object.
const list = (x) => (Array.isArray(x) ? x : []);

const STATES = new Set(["idle", "working", "done", "blocked", "error"]);

export function pwdPath(pwd) {
  const raw = typeof pwd === "string" ? pwd : pwd?.pwd;
  if (typeof raw !== "string" || !raw) return null;
  if (!raw.startsWith("file://")) return raw;
  try {
    const p = decodeURIComponent(new URL(raw).pathname);
    return /^\/[A-Za-z]:\//.test(p) ? p.slice(1) : p;
  } catch {
    return null;
  }
}

const toMs = (iso) => {
  const n = Date.parse(iso ?? "");
  return Number.isNaN(n) ? null : n;
};

const paneKey = (blockId) => {
  const m = String(blockId ?? "").match(/^block:([0-9a-f-]{36})$/i);
  return m ? `rex-${m[1].toLowerCase()}` : null;
};

// What the agent hook recorded for this pane, if it runs there. Only the
// fields a card shows; the file is local and already metadata only.
function readActivity(blockId, dir) {
  const key = paneKey(blockId);
  if (!key) return null;
  try {
    const a = JSON.parse(fs.readFileSync(path.join(dir, `${key}.activity.json`), "utf8"));
    if (a?.v !== 1) return null;
    // Tools still in the map are running; the newest is what a card shows.
    const running = Object.values(a.tools ?? {}).sort((x, y) => (y.since ?? 0) - (x.since ?? 0))[0];
    return {
      tool: running?.label ?? null,
      waiting: a.blocker?.label ?? null,
      subagents: Object.keys(a.subagents ?? {}).length,
      compactions: Number.isFinite(a.compactions) ? a.compactions : 0,
      updated_at: Number.isFinite(a.ts) ? a.ts * 1000 : null,
    };
  } catch {
    return null;
  }
}

// Turns one snapshot from snapshot.lua into Flightdeck agent records
// (core/schema/agent.schema.json). A pane is an agent only when a program in
// it reports a status or a resumable harness session: a shell running
// something without a report is still just a terminal.
export function normalizeSnapshot(snap, { activity = activityDir(), server = "local" } = {}) {
  const agents = [];
  for (const s of list(snap?.sessions)) {
    const windows = new Map(list(s.windows).map((w) => [w.window_id, w]));
    for (const b of list(s.blocks)) {
      const records = list(b.status?.records);
      const root = records.find((r) => !r.id) ?? records[0] ?? null;
      const resumeRec = list(b.resume?.records).find((r) => r.chosen) ?? list(b.resume?.records)[0] ?? null;
      const resumed = parseResumeCommand(resumeRec?.command);
      const app = root?.effective_app ?? root?.app ?? null;
      const harness = harnessForApp(app) ?? resumed?.harness ?? null;
      if (!root && !resumed) continue;
      const w = windows.get(b.window_id);
      const state = root && STATES.has(root.state) ? root.state : "unknown";
      agents.push({
        v: 1,
        id: `rex:${b.block_id}`,
        host: "rex",
        server,
        harness,
        app,
        session_id: resumed && (!harness || resumed.harness === harness) ? resumed.id : null,
        state,
        kind: state === "blocked" ? root?.kind ?? null : null,
        progress: Number.isInteger(root?.progress) ? root.progress : null,
        message: typeof root?.msg === "string" ? root.msg : null,
        title: (typeof root?.title === "string" && root.title) || b.title?.title || null,
        cwd: pwdPath(b.pwd) ?? resumeRec?.cwd ?? null,
        updated_at: toMs(root?.updated_at) ?? toMs(resumeRec?.reported_at),
        helpers: Math.max(0, records.filter((r) => r.id && r.state !== "done").length),
        location: {
          session_id: s.session_id,
          session_label: s.label ?? null,
          window_id: b.window_id ?? null,
          window_label: w?.label ?? null,
          block_id: b.block_id,
          block_label: b.label ?? null,
          focused: s.active_window_id === b.window_id && w?.focused_block_id === b.block_id,
        },
        activity: readActivity(b.block_id, activity),
      });
    }
  }
  return agents;
}

// The Rex session a pane belongs to and the folders its panes are in: what
// a panel's "Here" means. Null when the pane isn't open.
export function hereOf(snap, blockId) {
  for (const s of list(snap?.sessions)) {
    const blocks = list(s.blocks);
    if (!blocks.some((b) => b.block_id === blockId)) continue;
    const folders = [...new Set(blocks.map((b) => pwdPath(b.pwd)).filter(Boolean))];
    return { session_id: s.session_id, label: s.label ?? null, folders };
  }
  return null;
}

// Rex caps labels at 128 characters, and an untitled session's title is its
// first prompt.
export function shortLabel(text, max = 60) {
  const chars = [...String(text ?? "").replace(/\s+/g, " ").trim()];
  return chars.length > max ? `${chars.slice(0, max).join("")}…` : chars.join("");
}

// ---------------------------------------------------------------- operations

export function snapshot() {
  return rexJson(["do", script("snapshot.lua")], { timeout: 15000 });
}

function parseId(id) {
  const m = String(id ?? "").match(/^rex:(block:[0-9a-f-]{36})$/i);
  if (!m) throw new Error(`Not a Rex agent id: ${id}`);
  return m[1];
}

function findBlock(blockId) {
  for (const s of list(snapshot()?.sessions)) {
    if (list(s.blocks).some((b) => b.block_id === blockId)) return s.session_id;
  }
  throw new Error("That pane is no longer open in Rex.");
}

// The session a new agent tab should open in: one already working in that
// folder, else one named after it, else a new session named after it. Rex
// sessions play the part Herdr's spaces did.
export function chooseSession(snap, cwd) {
  const sessions = list(snap?.sessions);
  const norm = (p) => (p ? path.resolve(p) : null);
  const want = norm(cwd);
  if (want) {
    const byFolder = sessions.find((s) => list(s.blocks).some((b) => norm(pwdPath(b.pwd)) === want));
    if (byFolder) return { session_id: byFolder.session_id };
    const name = path.basename(want);
    const byName = sessions.find((s) => s.label === name);
    if (byName) return { session_id: byName.session_id };
    return { create: name };
  }
  return sessions[0] ? { session_id: sessions[0].session_id } : { create: "Flightdeck" };
}

function bringAppForward() {
  if (process.platform !== "darwin") return;
  spawnSync("open", ["-b", "com.superlogical.rex"], { timeout: 5000 });
}

export default {
  id: "rex",
  name: "Rex",
  capabilities: { agents: true, watch: true, focus: true, open: true },

  detect({ env = process.env, home, platform } = {}) {
    const bin = rexBinary({ env, home, platform });
    return bin ? { installed: true, reason: `rex found at ${bin}` } : { installed: false, reason: "rex not found" };
  },

  installPlan({ root, env = process.env, home, platform = process.platform }) {
    const configDir = env.REX_CONFIG
      ? path.dirname(expandHome(env.REX_CONFIG))
      : platform === "win32"
        ? path.join(env.APPDATA || path.join(home, "AppData", "Roaming"), "rex")
        : path.join(env.XDG_CONFIG_HOME || path.join(home, ".config"), "rex");
    const initFile = env.REX_CONFIG ? expandHome(env.REX_CONFIG) : path.join(configDir, "init.lua");
    const snippet = 'require("flightdeck").setup{}';
    const notes = [];
    const files = [];
    if (!fs.existsSync(initFile)) {
      files.push({
        dest: initFile,
        content: `-- Rex configuration. Flightdeck adds its command palette actions here.\n-- See https://www.superlogical.com/rex/docs/customize/config\n${snippet}\n`,
      });
    } else if (!/require\(\s*["']flightdeck["']\s*\)/.test(fs.readFileSync(initFile, "utf8"))) {
      notes.push(`Add this line to ${initFile} to load Flightdeck's actions:\n  ${snippet}`);
    }
    notes.push("Rex themes: import hosts/rex/themes/*.ghostty in Rex Settings > Themes > Import Theme.");
    return {
      home: configDir,
      links: [{ source: path.join(root, "hosts", "rex", "lua", "flightdeck.lua"), dest: path.join(configDir, "flightdeck.lua") }],
      files,
      notes,
      next: "Run `rex config reload`, then search the command palette for Flightdeck.",
    };
  },

  async agents() {
    return normalizeSnapshot(snapshot());
  },

  // Calls onChange with a fresh agent list whenever Rex reports an event, at
  // most every `debounce` ms, and every `interval` ms regardless, since not
  // every status change is guaranteed to arrive as an event. With `self` (a
  // pane's REX_BLOCK), it also passes where that pane is, from the same read.
  watch(onChange, { debounce = 150, interval = 10000, onError = () => {}, self = null } = {}) {
    let timer = null;
    let last = "";
    let stopped = false;
    const refresh = () => {
      timer = null;
      if (stopped) return;
      try {
        const snap = snapshot();
        const agents = normalizeSnapshot(snap);
        const here = self ? hereOf(snap, self) : null;
        const key = JSON.stringify([agents, here]);
        if (key !== last) {
          last = key;
          onChange(agents, { here });
        }
      } catch (e) {
        onError(e);
      }
    };
    const soon = () => {
      if (!timer) timer = setTimeout(refresh, debounce);
    };
    const bin = rexBinary();
    if (!bin) throw new Error("rex not found");
    const events = spawn(bin, ["events", "--json"], { stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
    events.stdout.on("data", soon);
    events.on("exit", () => {
      if (!stopped) onError(new Error("rex events stopped"));
    });
    const poll = setInterval(soon, interval);
    refresh();
    return () => {
      stopped = true;
      clearInterval(poll);
      if (timer) clearTimeout(timer);
      events.kill();
    };
  },

  async focus(id) {
    const blockId = parseId(id);
    const sessionId = findBlock(blockId);
    const result = rexJson(["do", script("focus.lua"), "--args", JSON.stringify({ session_id: sessionId, block_id: blockId })]);
    bringAppForward();
    if (!result?.shown && result?.clients) {
      result.hint = "Rex focused the pane but didn't switch the app to it. Turn on Remote Control in Rex for Mac's settings so Flightdeck can show the session.";
    }
    return result;
  },

  // Opens argv in a new tab, in the session chooseSession picks.
  async open({ cwd = null, argv, label = null }) {
    if (!Array.isArray(argv) || !argv.length) throw new Error("open needs a command");
    let target = chooseSession(snapshot(), cwd);
    if (target.create) {
      const created = rexJson(["new", target.create, ...(cwd ? ["-c", cwd] : []), "--interactive", "--json", "--", ...argv]);
      const blockId = created?.initial_windows?.[0]?.block_ids?.[0] ?? null;
      const result = { session_id: created?.session_id ?? null, block_id: blockId, created_session: true };
      if (blockId) Object.assign(result, await this.focus(`rex:${blockId}`).catch((e) => ({ error: e.message })));
      return result;
    }
    // --interactive: harnesses installed through nvm and the like are only on
    // PATH once the shell has read its interactive config.
    const args = ["run", "-s", target.session_id, ...(cwd ? ["-c", cwd] : []), ...(label ? ["--label", shortLabel(label)] : []), "--interactive", "--json", "--", ...argv];
    const ran = rexJson(args);
    const blockId = ran?.block_ids?.[0] ?? null;
    const result = { session_id: target.session_id, block_id: blockId, created_session: false };
    if (blockId) Object.assign(result, await this.focus(`rex:${blockId}`).catch((e) => ({ error: e.message })));
    return result;
  },
};
