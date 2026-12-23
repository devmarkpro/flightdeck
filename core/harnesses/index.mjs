// The harness registry: every coding agent Flightdeck knows, in display order.
//
// Each harness module owns both halves of what a frontend needs: how to read
// its history (scan) and how to launch it again (resume and fork argv
// templates). To add a harness, write one module and list it here; the
// indexer, the CLI, every host and the generated frontend catalogs pick it up.
//
// Templates are argv lists. "{id}" is the session id and "{file|id}" is the
// session file when the indexer found one, else the id. null means the harness
// cannot do it from its command line, and frontends must not offer it.

import { harness as antigravity } from "./antigravity.mjs";
import { harness as claude } from "./claude.mjs";
import { harness as codex } from "./codex.mjs";
import { harness as imported } from "./imports.mjs";
import { harness as opencode } from "./opencode.mjs";
import { omp, pi } from "./pi.mjs";

export const HARNESSES = [claude, codex, antigravity, opencode, pi, omp, imported];
export const HARNESS_IDS = HARNESSES.map((h) => h.id);
const byId = new Map(HARNESSES.map((h) => [h.id, h]));

export const harnessById = (id) => byId.get(id) ?? null;

// The parts of a descriptor that are data, for JSON output and generators.
export function describe(h) {
  const { scan, ...data } = h;
  return data;
}

export const catalog = () => HARNESSES.map(describe);

function fill(template, session) {
  const value = (token) => {
    if (token === "{id}") return session.id;
    if (token === "{file|id}") return session.file || session.id;
    return token;
  };
  return template.map(value);
}

// The arguments that resume or fork a session, after the harness's binary.
// A backup-only row has no transcript on this machine to resume from.
export function sessionArgs(session, kind = "resume") {
  if (!session || session.backup_only) return null;
  const h = byId.get(session.harness);
  const template = h ? (kind === "fork" ? h.fork : h.resume) : null;
  if (!template || typeof session.id !== "string" || !session.id) return null;
  return fill(template, session);
}

// The full command line, binary first, or null.
export function sessionCommand(session, kind = "resume") {
  const args = sessionArgs(session, kind);
  const bin = byId.get(session?.harness)?.bin;
  return args && bin ? [bin, ...args] : null;
}

// Which harness reported a program status `app`, such as "claude-code".
export function harnessForApp(app) {
  if (!app) return null;
  const name = String(app).toLowerCase();
  return HARNESSES.find((h) => h.apps.includes(name))?.id ?? null;
}

// Reads a running agent's harness and session id back from the command a host
// recorded to resume it, such as ["claude", "--resume", "<uuid>"]. Only the
// resume template is matched, so an unrelated command never yields an id.
export function parseResumeCommand(argv) {
  if (!Array.isArray(argv) || argv.length < 2) return null;
  const bin = String(argv[0]).split(/[\\/]/).pop();
  for (const h of HARNESSES) {
    if (!h.bin || !h.resume || h.bin !== bin) continue;
    const rest = argv.slice(1);
    const slot = h.resume.findIndex((t) => t.startsWith("{"));
    const fixed = h.resume.filter((t) => !t.startsWith("{"));
    // The fixed words must appear in order; the slot is the word after the
    // fixed word that precedes it in the template.
    const before = h.resume[slot - 1];
    const at = before === undefined ? 0 : rest.indexOf(before) + 1;
    if (before !== undefined && at === 0) continue;
    if (!fixed.every((word) => rest.includes(word))) continue;
    const id = rest[at];
    if (typeof id === "string" && id && !id.startsWith("-")) return { harness: h.id, id };
  }
  return null;
}
