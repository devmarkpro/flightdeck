// Plans and applies the links that make a host read Flightdeck straight from
// this checkout, so `git pull` is the whole update.
//
// The rules, in order of importance:
//   1. Never overwrite anything that isn't ours. "Ours" is a symbolic link
//      whose target lies inside this checkout. Anything else in the way stops
//      the whole install before a single link is made.
//   2. Our own links follow the checkout: a link whose target moved (an older
//      layout of this repo) is re-pointed, and one whose source is gone is
//      removed, but only inside the folders this install manages.
//   3. Files are only ever created, never edited (Rex's init.lua is created
//      when missing and otherwise left to the person).

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadHosts } from "./hosts.mjs";
import { installRecordFile } from "./paths.mjs";

export const VERSION = 2;

const isInside = (child, parent) => {
  const rel = path.relative(parent, child);
  return rel === "" || (!!rel && !rel.startsWith("..") && !path.isAbsolute(rel));
};

// Where an existing symlink points, as an absolute path, even when the target
// no longer exists.
function linkTarget(dest) {
  try {
    const raw = fs.readlinkSync(dest);
    return path.resolve(path.dirname(dest), raw);
  } catch {
    return null;
  }
}

function realOrSelf(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

// Links every entry of a folder in the checkout into a folder of the host:
// directories when `dirs`, otherwise files ending in `ext`.
export function linkEntries(sourceDir, destDir, { dirs = false, ext = null } = {}) {
  const links = [];
  for (const entry of fs.readdirSync(sourceDir, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    if (dirs ? !entry.isDirectory() : !entry.isFile() || (ext && !entry.name.endsWith(ext))) continue;
    links.push({ source: path.join(sourceDir, entry.name), dest: path.join(destDir, entry.name) });
  }
  return links;
}

// What every install has: the indexer where frontends look for it, and the
// flightdeck command where a shell finds it.
export function corePlan(root, { platform = process.platform, home = os.homedir(), indexOnly = false } = {}) {
  const links = [
    // Herdr's Sessions pane and older hooks run the indexer from this path.
    { source: path.join(root, "core", "sessions", "indexer.mjs"), dest: path.join(home, ".local", "share", "herdr-sessions", "sessions.mjs") },
  ];
  if (!indexOnly && platform !== "win32") {
    links.push({ source: path.join(root, "bin", "flightdeck"), dest: path.join(home, ".local", "bin", "flightdeck") });
  }
  return { id: "core", name: "Flightdeck core", links, files: [], notes: [], manage: [] };
}

export async function plan(root, { hosts: wanted = null, indexOnly = false, env = process.env, platform = process.platform, home = os.homedir() } = {}) {
  const all = await loadHosts(root);
  const parts = [corePlan(root, { platform, home, indexOnly })];
  const chosen = [];
  const skipped = [];
  if (!indexOnly) {
    for (const host of all) {
      const detected = host.adapter.detect({ env, platform, home });
      const asked = wanted?.includes(host.id) || wanted?.includes("all");
      if (wanted ? asked : detected.installed) {
        const p = host.adapter.installPlan({ root, dir: host.dir, env, platform, home });
        parts.push({ id: host.id, name: host.name, links: p.links ?? [], files: p.files ?? [], notes: p.notes ?? [], manage: p.manage ?? [], next: p.next, home: p.home });
        chosen.push({ id: host.id, reason: asked ? "requested" : detected.reason });
      } else skipped.push({ id: host.id, reason: detected.reason });
    }
    for (const id of wanted ?? []) {
      if (id !== "all" && !all.some((h) => h.id === id)) throw new Error(`Unknown host: ${id}. Known: ${all.map((h) => h.id).join(", ")}`);
    }
  }
  return { root, parts, chosen, skipped };
}

// Compares the plan with the disk. Returns the actions, or throws listing every
// conflict so nothing is half-installed.
export function diff(p) {
  const root = realOrSelf(p.root);
  const ours = (target) => target && (isInside(target, root) || isInside(target, path.resolve(p.root)));
  const actions = [];
  const conflicts = [];
  const desired = new Set();
  for (const part of p.parts) {
    for (const { source, dest } of part.links) {
      desired.add(path.resolve(dest));
      const stat = fs.lstatSync(dest, { throwIfNoEntry: false });
      if (!stat) {
        actions.push({ kind: "link", part: part.id, source, dest });
        continue;
      }
      const target = stat.isSymbolicLink() ? linkTarget(dest) : null;
      if (target && realOrSelf(target) === realOrSelf(source) && fs.existsSync(dest)) continue;
      if (ours(target)) actions.push({ kind: "relink", part: part.id, source, dest, was: target });
      else conflicts.push(dest);
    }
    for (const file of part.files) {
      if (!fs.existsSync(file.dest)) actions.push({ kind: "write", part: part.id, dest: file.dest, content: file.content });
    }
  }
  // Our links left behind in managed folders, such as one into desktop/ from
  // before hosts/ existed, or to a mod that was removed.
  const dirs = new Set(p.parts.flatMap((part) => [...part.links.map((l) => path.dirname(l.dest)), ...part.manage]));
  for (const dir of dirs) {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const dest = path.join(dir, entry.name);
      if (!entry.isSymbolicLink() || desired.has(path.resolve(dest))) continue;
      const target = linkTarget(dest);
      if (ours(target) && !fs.existsSync(target)) actions.push({ kind: "unlink", dest, was: target });
    }
  }
  if (conflicts.length) {
    const err = new Error(`Already in use: ${conflicts.join(", ")}. Resolve this conflict first. No links created.`);
    err.conflicts = conflicts;
    throw err;
  }
  return actions;
}

export function apply(actions) {
  for (const a of actions) {
    if (a.kind === "unlink" || a.kind === "relink") fs.rmSync(a.dest, { force: true });
    if (a.kind === "link" || a.kind === "relink") {
      fs.mkdirSync(path.dirname(a.dest), { recursive: true });
      fs.symlinkSync(a.source, a.dest, fs.statSync(a.source).isDirectory() ? "dir" : "file");
    }
    if (a.kind === "write") {
      fs.mkdirSync(path.dirname(a.dest), { recursive: true });
      fs.writeFileSync(a.dest, a.content, { flag: "wx", mode: 0o644 });
    }
  }
}

// Lets programs started without a shell, such as Flightdeck's Lua inside Rex's
// server, find this checkout and a node that runs it.
export function writeInstallRecord(p, { node = process.execPath } = {}) {
  const file = installRecordFile();
  const root = realOrSelf(p.root);
  // Installing one host later keeps the others the same checkout serves.
  let earlier = [];
  try {
    const old = JSON.parse(fs.readFileSync(file, "utf8"));
    if (old.root === root && Array.isArray(old.hosts)) earlier = old.hosts;
  } catch {
    earlier = [];
  }
  const rec = {
    v: 1,
    installer: VERSION,
    root,
    node,
    hosts: [...new Set([...earlier, ...p.chosen.map((h) => h.id)])],
    installed_at: new Date().toISOString(),
  };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(rec, null, 2)}\n`, { mode: 0o644 });
  fs.renameSync(tmp, file);
  return file;
}

const tilde = (p) => {
  const home = os.homedir();
  return p.startsWith(home + path.sep) ? `~${p.slice(home.length)}` : p;
};

export function describeAction(a) {
  if (a.kind === "link") return `+ ${tilde(a.dest)} -> ${tilde(a.source)}`;
  if (a.kind === "relink") return `~ ${tilde(a.dest)} -> ${tilde(a.source)} (was ${tilde(a.was)})`;
  if (a.kind === "unlink") return `- ${tilde(a.dest)} (stale link to ${tilde(a.was)})`;
  return `+ ${tilde(a.dest)} (new file)`;
}
