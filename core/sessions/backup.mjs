import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { configFile as resolveConfigFile, envValue, expandHome } from "../paths.mjs";

const resolve = expandHome;
const configFile = resolveConfigFile();
const off = (value) => ["", "0", "off"].includes(value);
// FLIGHTDECK_ARCHIVE, or HERDR_SESSIONS_ARCHIVE on machines set up before it.
const archiveEnv = () => envValue("FLIGHTDECK_ARCHIVE", "HERDR_SESSIONS_ARCHIVE");

function localConfig() {
  if (!path.isAbsolute(configFile)) throw new Error("Use an absolute FLIGHTDECK_CONFIG path");
  try {
    const value = JSON.parse(fs.readFileSync(configFile, "utf8"));
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
    return value;
  } catch (error) {
    if (error.code === "ENOENT") return {};
    throw new Error("Cannot read session settings. Check the local JSON file.");
  }
}

function folder(value, check) {
  const dir = resolve(value);
  if (!path.isAbsolute(dir)) throw new Error("Choose an absolute backup folder or a path starting with ~/");
  if (check && !fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) throw new Error("Backup folder unavailable. Check the path or mount.");
  return dir;
}

// A cached path or mounted drive is not permission to share history.
//
// check: false leaves the folder alone. A synced folder can block the first
// stat for as long as macOS waits on a permission prompt or the sync client
// wakes up, so a run that only lists local sessions must not touch it.
export function backupSettings({ check = true } = {}) {
  try {
    const env = archiveEnv().value;
    if (env !== undefined && off(env)) return { state: "off", allowRelay: false };
    const cfg = localConfig();
    const device = cfg.device;
    if (device !== undefined && (typeof device !== "string" || !/^[a-z0-9][a-z0-9-]{0,47}$/.test(device))) {
      throw new Error("Use a short lowercase device name with letters, digits and hyphens");
    }
    const value = env ?? cfg.archive;
    if (value == null) return { state: "off", allowRelay: cfg.allowRelay === true };
    if (typeof value !== "string") throw new Error("Expected a folder in archive");
    if (off(value)) return { state: "off", allowRelay: false };
    // Consent for text is tied to the selected folder. Overriding it with
    // a different location must not carry the previous choice across.
    const mode = env !== undefined && env !== cfg.archive ? "counts" : cfg.mode ?? "counts";
    if (!["counts", "summary"].includes(mode)) throw new Error("Backup mode must be counts or summary");
    return { state: "enabled", dir: folder(value, check), mode, device, relay: cfg.relay === true };
  } catch (error) {
    return { state: "error", error: error.message, allowRelay: false };
  }
}

export const settingsFile = () => configFile;

export function configure(value, mode = "counts") {
  if (!value || !["counts", "summary"].includes(mode)) throw new Error("Usage: --configure <folder|off> [--mode counts|summary]");
  const override = archiveEnv();
  if (override.value !== undefined) throw new Error(`Unset ${override.name} before configuring a folder`);
  const cfg = localConfig();
  cfg.archive = off(value) ? "off" : folder(value);
  cfg.mode = mode;
  fs.mkdirSync(path.dirname(configFile), { recursive: true, mode: 0o700 });
  if (fs.lstatSync(configFile, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error("Edit the linked configuration directly");
  const tmp = `${configFile}.${randomUUID()}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(cfg, null, 2)}\n`, { flag: "wx", mode: 0o600 });
  fs.renameSync(tmp, configFile);
  return backupSettings();
}

// Never persist an adapter's arbitrary extra fields. Even a title can be
// derived from a prompt, so the compact format excludes it too.
const numeric = ["created", "updated", "turns", "requests", "subagents", "cost", "steps"];
const summary = ["title", "prompt", "last_prompt", "cwd", "branch", "model", "effort", "version", "mode", "agent", "status", "parent"];
export function backupRecord(session, mode) {
  const rec = { harness: session.harness, id: session.id };
  for (const key of numeric) if (Number.isFinite(session[key])) rec[key] = session[key];
  if (session.tokens) {
    rec.tokens = {};
    for (const key of ["input", "output", "reasoning", "cache_read", "cache_write", "total"]) {
      if (Number.isFinite(session.tokens[key])) rec.tokens[key] = session.tokens[key];
    }
  }
  if (mode === "summary") {
    for (const key of summary) if (typeof session[key] === "string") rec[key] = session[key].slice(0, 4096);
    for (const key of ["archived", "killed", "cwd_missing", "oversized"]) if (session[key] === true) rec[key] = true;
    if (session.changes) {
      rec.changes = {};
      for (const key of ["files", "additions", "deletions"]) if (Number.isFinite(session.changes[key])) rec.changes[key] = session.changes[key];
    }
  }
  return rec;
}
