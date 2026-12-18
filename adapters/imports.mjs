import fs from "node:fs";
import path from "node:path";
import { backupRecord } from "../backup.mjs";

// A harness without a reader can export a portable card. Treat it as data,
// never as a launcher, path to open, or instructions for the desktop.
export function scanImports(dir) {
  if (!fs.existsSync(dir)) return { found: false, sessions: [] };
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
