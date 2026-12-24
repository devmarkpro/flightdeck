#!/usr/bin/env node
// Lists every coding-agent session stored on this machine, for any Flightdeck
// frontend: the Herdr Sessions pane and Rex's command palette.
//
// A frontend runs this on each machine it can reach (this computer, WSL, ssh
// hosts) and merges the answers, because each harness keeps its history only
// on the machine it ran on. It prints one JSON document on stdout (see
// core/schema/session-index.schema.json), keeps its parse caches locally, and
// mirrors session metadata to a shared backup folder only when enabled.
//
// Reads only what a session list needs: ids, titles, folders, models, token
// counts and the opening of the first prompt. Never tool output, file
// contents or credentials (OpenCode's database holds account tokens in other
// tables; only session tables are queried).

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { HARNESSES } from "../harnesses/index.mjs";
import { sessionsCacheDir } from "../paths.mjs";
import { readArchive, relayDir, runRelay, writeArchive } from "./archive.mjs";
import { backupSettings, configure } from "./backup.mjs";
import { machineInfo } from "./machine.mjs";
import { dayKey } from "./util.mjs";

export { machineId, machineTitle } from "./machine.mjs";

const VERSION = 1;
const CACHE_VERSION = 2;
const DAILY_DAYS = 30;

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
const READ_ARCHIVE = args.includes("--read-archive");
// For a list that must appear at once, such as a sidebar: local sessions are
// printed without waiting on the backup folder, which a separate process
// writes afterwards. Ignored with --read-archive, which needs the folder.
const BACKUP_LATER = args.includes("--backup-later") && !READ_ARCHIVE;

const HOME = os.homedir();
const cacheFile = () => path.join(sessionsCacheDir(), "index-cache.json");

const backup = backupSettings({ check: !BACKUP_LATER });
export function archiveDir() {
  return backup.dir ?? null;
}
const thisMachine = () => machineInfo({ device: backup.device, home: HOME });

// ---------------------------------------------------------------- cache

function loadCache() {
  if (NO_CACHE) return { v: CACHE_VERSION, files: {} };
  try {
    const c = JSON.parse(fs.readFileSync(cacheFile(), "utf8"));
    if (c?.v === CACHE_VERSION && c.files && typeof c.files === "object") return c;
  } catch {}
  return { v: CACHE_VERSION, files: {} };
}

function saveCache(cache, seen) {
  if (NO_CACHE) return;
  for (const k of Object.keys(cache.files)) if (!seen.has(k)) delete cache.files[k];
  try {
    const file = cacheFile();
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(cache), { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch {
    // A cache that cannot be written only makes the next run slower.
  }
}

// Starts `--archive-only` on its own, so the caller's output never waits on
// the backup folder. The archive lock keeps two writers from overlapping.
function backupLater() {
  try {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "--archive-only"], {
      detached: true,
      stdio: "ignore",
      env: process.env,
      windowsHide: true,
    });
    child.on("error", () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- main

export async function collect() {
  const started = Date.now();
  const cache = loadCache();
  const seen = new Set();
  const harnesses = {};
  let sessions = [];
  const context = { home: HOME, env: process.env, cache, seen };
  for (const h of HARNESSES) {
    const t0 = Date.now();
    try {
      const r = await h.scan(context);
      harnesses[h.id] = { found: r.found, sessions: r.sessions.length, ms: Date.now() - t0 };
      if (r.invalid) harnesses[h.id].error = `${r.invalid} unreadable session cards`;
      sessions.push(...r.sessions);
    } catch (e) {
      harnesses[h.id] = { found: true, sessions: 0, error: String(e?.message ?? e).slice(0, 300), ms: Date.now() - t0 };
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
  const machine = thisMachine();
  const dir = archiveDir();
  let archive = null;
  if (dir && BACKUP_LATER) {
    archive = { dir, relay_dir: relayDir(), write: { later: backupLater() }, read: null };
  } else if (dir) {
    try {
      fs.mkdirSync(relayDir(), { recursive: true, mode: 0o700 });
    } catch {}
    const complete = new Set(Object.entries(harnesses).filter(([, h]) => !h?.error).map(([name]) => name));
    // The backup keeps every session, not just the newest LIMIT the pane shows.
    const write = writeArchive(dir, machine, sessions, { complete, mode: backup.mode, verify: READ_ARCHIVE });
    archive = { dir, relay_dir: relayDir(), write, read: null };
    if (READ_ARCHIVE) {
      try {
        archive.read = await readArchive(dir, { deadline: started + READ_BUDGET_MS, noCache: NO_CACHE, limit: LIMIT });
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
    const result = await runRelay(relayFile, { backup, dir: archiveDir(), thisMachineId: thisMachine().id });
    process.stdout.write(`${JSON.stringify({ relay: result }, null, PRETTY ? 2 : 0)}\n`);
    return;
  }
  const out = await collect();
  process.stdout.write(`${JSON.stringify(out, null, PRETTY ? 2 : 0)}\n`);
}

if (isMain) await main();
