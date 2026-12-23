// The shared backup folder: one JSON record per session under
// machines/<machine-id>/<harness>/, written only when something changed, and
// read back newest first within a time budget so a streaming sync folder
// never stalls a refresh.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { HARNESS_IDS } from "../harnesses/index.mjs";
import { sessionsCacheDir } from "../paths.mjs";
import { backupRecord } from "./backup.mjs";
import { machineId, machineTitle } from "./machine.mjs";
import { safeDirs, safeFiles } from "./util.mjs";

const cacheDir = () => sessionsCacheDir();
const stateFile = () => path.join(cacheDir(), "archive-state.json");
const readCacheFile = () => path.join(cacheDir(), "archive-read-cache.json");
export const relayDir = () => path.join(cacheDir(), "relay");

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
    m = JSON.parse(fs.readFileSync(stateFile(), "utf8"));
  } catch {}
  // A different archive folder means every record has to be written afresh.
  if (!m || m.dir !== dir || typeof m.entries !== "object" || m.entries === null) {
    return { dir, entries: {}, machines: {} };
  }
  return { dir, entries: m.entries, machines: m.machines && typeof m.machines === "object" ? m.machines : {} };
}

function takeArchiveLock() {
  const lock = path.join(cacheDir(), "archive.lock");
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

export function writeArchive(dir, machine, sessions, { complete = new Set(), relayedBy = null, mode = "counts", verify = false } = {}) {
  try {
    fs.mkdirSync(cacheDir(), { recursive: true, mode: 0o700 });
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
        if (typeof s?.id !== "string" || !s.id || !HARNESS_IDS.includes(s.harness)) continue;
        const key = `${machine.id}|${s.harness}|${s.id}`;
        present.add(key);
        const rec = backupRecord(s, mode);
        const hash = crypto.createHash("sha1").update(JSON.stringify(rec)).digest("hex");
        const entry = entries[key];
        const file = path.join(dir, "machines", machine.id, s.harness, sessionFileName(s.id));
        if (entry?.hash === hash && !entry.gone && (!verify || fs.existsSync(file))) continue;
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
        home: mode === "summary" ? machine.home ?? null : null,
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

      writeJsonAtomic(stateFile(), manifest, { mode: 0o600 });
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

function loadReadCache(noCache) {
  if (noCache) return { v: 1, files: {} };
  try {
    const c = JSON.parse(fs.readFileSync(readCacheFile(), "utf8"));
    if (c?.v === 1 && c.files && typeof c.files === "object") return c;
  } catch {}
  return { v: 1, files: {} };
}

function saveReadCache(cache, seen, noCache) {
  if (noCache) return;
  for (const k of Object.keys(cache.files)) if (!seen.has(k)) delete cache.files[k];
  try {
    writeJsonAtomic(readCacheFile(), cache, { mode: 0o600 });
  } catch {}
}

// Reading a record a synced folder has not downloaded yet waits on the
// network (about half a second on Google Drive), and parallel reads cut that
// about fourfold, with no gain past eight.
const ARCHIVE_READ_CONCURRENCY = 8;

export async function readArchive(dir, { deadline = Infinity, noCache = false, limit = 2000 } = {}) {
  const cache = loadReadCache(noCache);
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
    for (const h of HARNESS_IDS) {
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

  saveReadCache(cache, seen, noCache);
  sessions.sort((a, b) => (b.updated ?? 0) - (a.updated ?? 0));
  const cap = limit * 4;
  const truncated = sessions.length > cap;
  if (truncated) sessions.length = cap;
  return { dir, machines, sessions, bad, pending, truncated };
}

export function cleanOldRelays() {
  try {
    for (const name of safeFiles(relayDir())) {
      if (!name.endsWith(".json")) continue;
      const file = path.join(relayDir(), name);
      try {
        if (Date.now() - fs.statSync(file).mtimeMs > 3600000) fs.rmSync(file, { force: true });
      } catch {}
    }
  } catch {}
}

// Writes a connected machine's index, handed over by a desktop, into this
// machine's backup folder, when both ends agreed to relay.
export async function runRelay(file, { backup, dir, thisMachineId }) {
  if (path.dirname(path.resolve(file)) !== path.resolve(relayDir()) || !/^relay-[a-z0-9_-]+-\d+\.json$/i.test(path.basename(file))) {
    return { error: "not a relay file" };
  }
  let result;
  try {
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
    result = writeArchive(dir, machine, out?.sessions ?? [], { complete, relayedBy: thisMachineId, mode: backup.mode });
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
