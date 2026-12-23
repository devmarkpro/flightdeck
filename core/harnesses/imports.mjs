import fs from "node:fs";
import path from "node:path";
import { importDirs } from "../paths.mjs";
import { backupRecord } from "../sessions/backup.mjs";

// A harness without a reader can export a portable card. It has no command,
// so no host can resume it.
export const harness = {
  id: "imported",
  name: "Imported",
  short: "Imported",
  color: "#84b6bf",
  tint: true,
  bin: null,
  resume: null,
  fork: null,
  apps: [],
  scan: () => scanImportDirs(importDirs()),
};

// Reads every import folder; a card in the newer folder wins over one with the
// same id in the older.
export function scanImportDirs(dirs) {
  const out = { found: false, sessions: [], invalid: 0 };
  const ids = new Set();
  for (const dir of dirs) {
    const r = scanImports(dir);
    if (!r.found) continue;
    out.found = true;
    out.invalid += r.invalid;
    for (const s of r.sessions) {
      if (ids.has(s.id)) continue;
      ids.add(s.id);
      out.sessions.push(s);
    }
  }
  return out;
}

// Treat a card as data, never as a launcher, path to open, or instructions
// for the desktop.
export function scanImports(dir) {
  if (!fs.existsSync(dir)) return { found: false, sessions: [], invalid: 0 };
  const sessions = [];
  let invalid = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    const file = path.join(dir, entry.name);
    try {
      if (fs.statSync(file).size > 65536) throw new Error();
      const raw = JSON.parse(fs.readFileSync(file, "utf8"));
      if (raw.v !== 1 || typeof raw.agent !== "string" || !raw.agent.trim() || !Number.isFinite(raw.updated) ||
          typeof raw.id !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,149}$/.test(raw.id)) throw new Error();
      sessions.push(backupRecord({ ...raw, harness: "imported" }, "summary"));
    } catch {
      invalid++;
    }
  }
  return { found: true, sessions, invalid };
}
