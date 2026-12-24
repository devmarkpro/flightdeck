// Where Flightdeck keeps its settings, caches and imports on this machine.
//
// Flightdeck started as a Herdr layout, so machines set up before it served
// other hosts keep their settings under herdr-* names. Every lookup prefers
// the neutral flightdeck name and falls back to the older one, so nobody has
// to move a file for an update to keep working, and a new machine never
// creates a herdr-* path.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const env = process.env;

export const home = () => os.homedir();

export function expandHome(file) {
  if (typeof file !== "string") return file;
  return file === "~" ? home() : file.startsWith("~/") ? path.join(home(), file.slice(2)) : file;
}

// The first variable that is set, by its new name and then its old one.
export function envValue(name, legacy) {
  if (env[name] !== undefined) return { name, value: env[name] };
  if (legacy && env[legacy] !== undefined) return { name: legacy, value: env[legacy] };
  return { name, value: undefined };
}

const configHome = () => env.XDG_CONFIG_HOME || path.join(home(), ".config");
const cacheHome = () => env.XDG_CACHE_HOME || path.join(home(), ".cache");
const dataHome = () => path.join(home(), ".local", "share");
const stateHome = () => env.XDG_STATE_HOME || path.join(home(), ".local", "state");

// Small preferences a panel keeps between runs, such as Orbit's scopes.
export function stateFile(name) {
  return path.join(stateHome(), "flightdeck", name);
}

// The settings file: an explicit path wins, then whichever file exists, then
// the neutral name for a machine that has neither yet.
export function configFile() {
  const explicit = envValue("FLIGHTDECK_CONFIG", "HERDR_SESSIONS_CONFIG").value;
  if (explicit !== undefined) return expandHome(explicit);
  const fresh = path.join(configHome(), "flightdeck", "config.json");
  const legacy = path.join(home(), ".config", "herdr-sessions", "config.json");
  if (fs.existsSync(fresh) || !fs.existsSync(legacy)) return fresh;
  return legacy;
}

// The indexer's caches. The archive manifest in here records which backup
// records were written already; losing it would rewrite every record to the
// synced folder, so an older cache is moved across once instead of dropped.
let cacheDirMemo = null;
export function sessionsCacheDir() {
  if (cacheDirMemo) return cacheDirMemo;
  const fresh = path.join(cacheHome(), "flightdeck", "sessions");
  const legacy = path.join(cacheHome(), "herdr-sessions");
  if (!fs.existsSync(fresh) && fs.existsSync(legacy)) {
    try {
      fs.mkdirSync(path.dirname(fresh), { recursive: true, mode: 0o700 });
      fs.renameSync(legacy, fresh);
    } catch {
      // Another process holds it, or another volume: keep using it in place.
      return (cacheDirMemo = legacy);
    }
  }
  return (cacheDirMemo = fresh);
}

// Portable session cards from harnesses without a reader. Both folders are
// read, so a card written by an older tool is still found.
export function importDirs() {
  return [path.join(dataHome(), "flightdeck", "imports"), path.join(dataHome(), "herdr-sessions", "imports")];
}

// Live activity the agent hook writes for hosts other than Herdr. Herdr's own
// sidecars stay in herdr-telemetry, which other tools already write to.
export function activityDir() {
  return path.join(cacheHome(), "flightdeck", "activity");
}

export function herdrTelemetryDir() {
  return path.join(cacheHome(), "herdr-telemetry");
}

// Written by install.mjs so that programs started without a shell, such as
// Flightdeck's Lua inside Rex's server, can find this checkout and its node.
export function installRecordFile() {
  return path.join(dataHome(), "flightdeck", "install.json");
}

export function readInstallRecord() {
  try {
    const rec = JSON.parse(fs.readFileSync(installRecordFile(), "utf8"));
    return rec && typeof rec === "object" ? rec : null;
  } catch {
    return null;
  }
}
