#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(fileURLToPath(import.meta.url));
const app = process.env.HERDR_APP_HOME || path.join(os.homedir(), ".config", "herdr-app");
const args = process.argv.slice(2);
const index = path.join(os.homedir(), ".local", "share", "herdr-sessions", "sessions.mjs");
const links = [[path.join(root, "sessions.mjs"), index]];
if (!args.includes("--index-only")) {
  for (const kind of ["themes", "mods", "layouts"]) {
    const dir = path.join(root, "desktop", kind);
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue;
      if (kind === "mods" ? !entry.isDirectory() : !entry.name.endsWith(".json")) continue;
      links.push([path.join(dir, entry.name), path.join(app, kind, entry.name)]);
    }
  }
}

function install() {
  if (args.some((arg) => !["--apply", "--index-only"].includes(arg))) {
    throw new Error("Usage: node install.mjs [--index-only] [--apply]");
  }
  const pending = [];
  for (const [source, dest] of links) {
    const stat = fs.lstatSync(dest, { throwIfNoEntry: false });
    if (stat?.isSymbolicLink() && fs.existsSync(dest) && fs.realpathSync(dest) === fs.realpathSync(source)) continue;
    if (stat) throw new Error(`Already in use: ${dest}. Resolve this conflict first. No links created.`);
    console.log(`${dest} -> ${source}`);
    pending.push([source, dest]);
  }
  if (!args.includes("--apply")) return console.log("Preview only. Add --apply to create the missing links.");
  for (const [source, dest] of pending) {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.symlinkSync(source, dest, fs.statSync(source).isDirectory() ? "dir" : "file");
  }
  console.log(`Created ${pending.length} links.`);
  if (!args.includes("--index-only")) console.log("In Herdr, choose Flightdeck in Settings > Look, then select Start here.");
}

try {
  install();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
