// The host registry. A host is a folder under hosts/ with a host.json and an
// adapter module; nothing in core names a host, so adding one is adding a
// folder (see docs/adding-a-host.md).
//
// An adapter exports a default object with:
//   id, name
//   capabilities   { agents, watch, focus, open }: what it can do from outside
//   detect(ctx)    { installed, reason }
//   installPlan(ctx)  { links, files, notes, next, home, manage }
// and, for each capability it claims:
//   agents()            Promise<Agent[]>        (core/schema/agent.schema.json)
//   watch(onChange, o)  () => void              calls onChange(Agent[]) on change
//   focus(agentId)      Promise<result>          bring that pane to the front
//   open({ cwd, argv, label })  Promise<result>  run a command in a new tab

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export async function loadHosts(root = repoRoot) {
  const dir = path.join(root, "hosts");
  const hosts = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const manifestFile = path.join(dir, entry.name, "host.json");
    if (!fs.existsSync(manifestFile)) continue;
    const manifest = JSON.parse(fs.readFileSync(manifestFile, "utf8"));
    if (manifest.id !== entry.name) throw new Error(`hosts/${entry.name}/host.json must have "id": "${entry.name}"`);
    const mod = await import(pathToFileURL(path.join(dir, entry.name, manifest.adapter ?? "adapter.mjs")).href);
    if (mod.default?.id !== manifest.id) throw new Error(`hosts/${entry.name}: the adapter's id must be "${manifest.id}"`);
    hosts.push({ ...manifest, manifest, dir: path.join(dir, entry.name), adapter: mod.default });
  }
  return hosts.sort((a, b) => (a.order ?? 50) - (b.order ?? 50) || a.id.localeCompare(b.id));
}

// Which host an agent id belongs to: ids are "<host>:<host's own id>".
export function hostOfAgent(id) {
  const m = String(id ?? "").match(/^([a-z][a-z0-9-]*):/);
  return m ? m[1] : null;
}
