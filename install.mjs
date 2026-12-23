#!/usr/bin/env node
// Links Flightdeck into the hosts on this machine. Previews by default.
//
//   node install.mjs                    preview for every host found here
//   node install.mjs --host rex         preview for one host (repeatable, or "all")
//   node install.mjs --index-only       only the session indexer, for an agent host
//   node install.mjs ... --apply        make the changes
//
// See core/install.mjs for what counts as ours and what is never touched.

import path from "node:path";
import { fileURLToPath } from "node:url";
import { apply, describeAction, diff, plan, writeInstallRecord } from "./core/install.mjs";

const root = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const USAGE = "Usage: node install.mjs [--host <id>|all]... [--index-only] [--apply]";

function parseArgs() {
  const out = { apply: false, indexOnly: false, hosts: null };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--apply") out.apply = true;
    else if (a === "--index-only") out.indexOnly = true;
    else if (a === "--host" && args[i + 1]) (out.hosts ??= []).push(...args[++i].split(",").filter(Boolean));
    else throw new Error(USAGE);
  }
  return out;
}

async function main() {
  const opts = parseArgs();
  const p = await plan(root, { hosts: opts.hosts, indexOnly: opts.indexOnly });
  for (const h of p.chosen) console.log(`Host ${h.id}: ${h.reason}`);
  for (const h of p.skipped) console.log(`Skipping ${h.id}: ${h.reason}. Add --host ${h.id} to include it.`);
  const actions = diff(p);
  for (const a of actions) console.log(describeAction(a));
  const notes = p.parts.flatMap((part) => part.notes);
  for (const note of notes) console.log(note);
  if (!opts.apply) {
    console.log(actions.length ? "Preview only. Add --apply to make these changes." : "Preview only. Nothing to change.");
    return;
  }
  apply(actions);
  const record = writeInstallRecord(p);
  const count = (kind) => actions.filter((a) => a.kind === kind).length;
  console.log(`Created ${count("link")} links.`);
  if (count("relink")) console.log(`Updated ${count("relink")} links that pointed to an older layout of this checkout.`);
  if (count("unlink")) console.log(`Removed ${count("unlink")} stale links into this checkout.`);
  if (count("write")) console.log(`Wrote ${count("write")} new files.`);
  console.log(`Install record: ${record}`);
  for (const part of p.parts) if (part.next) console.log(part.next);
}

try {
  await main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
