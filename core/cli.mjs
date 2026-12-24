// `flightdeck`: the one interface every frontend uses. Each command prints
// JSON on stdout, described by a schema in core/schema/, so a frontend in any
// language (Rex's Lua, a Herdr mod, a panel) depends on the output and
// never on how it is produced.
//
//   flightdeck sessions [--read-archive] [--limit N] ...   session history (session-index)
//   flightdeck agents [--host ID] [--follow]               live agents (agents); --follow prints one per change
//   flightdeck focus AGENT_ID                              bring an agent's pane to the front
//   flightdeck open [--host ID] [--cwd DIR] [--label L] -- CMD...   run a command in a new tab
//   flightdeck resume HARNESS ID [--fork] [--file F] [--cwd DIR] [--host ID] [--print]
//   flightdeck harnesses                                   the harness catalog
//   flightdeck hosts                                       hosts on this machine and what they can do
//   flightdeck backup [status | configure DIR|off [--mode counts|summary]]
//   flightdeck panel orbit [--host ID]                     a live panel, for a terminal pane
//   flightdeck doctor                                      a readable check of this machine
//   flightdeck version

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { catalog, harnessById, sessionCommand } from "./harnesses/index.mjs";
import { hostOfAgent, loadHosts, repoRoot } from "./hosts.mjs";
import { readInstallRecord } from "./paths.mjs";

export const CLI_VERSION = 1;
const INDEXER = path.join(repoRoot, "core", "sessions", "indexer.mjs");

const print = (value, pretty) => process.stdout.write(`${JSON.stringify(value, null, pretty ? 2 : 0)}\n`);

function flags(argv, spec) {
  const out = { _: [], "--": [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") {
      out["--"] = argv.slice(i + 1);
      break;
    }
    if (!a.startsWith("--")) {
      out._.push(a);
      continue;
    }
    const name = a.slice(2);
    if (spec[name] === "bool") out[name] = true;
    else if (spec[name] === "string" && i + 1 < argv.length) out[name] = argv[++i];
    else if (spec[name] === "list" && i + 1 < argv.length) (out[name] ??= []).push(argv[++i]);
    else throw new Error(`Unknown option ${a}`);
  }
  return out;
}

async function hostsWith(capability, only = null) {
  const hosts = await loadHosts();
  const out = [];
  for (const h of hosts) {
    if (only && h.id !== only) continue;
    const can = Boolean(h.adapter.capabilities?.[capability]);
    const detected = h.adapter.detect({ env: process.env, home: os.homedir(), platform: process.platform });
    out.push({ host: h, can, detected });
  }
  if (only && !out.length) throw new Error(`Unknown host: ${only}`);
  return out;
}

async function hostFor(id) {
  const hosts = await loadHosts();
  const h = hosts.find((x) => x.id === id);
  if (!h) throw new Error(`Unknown host: ${id}. Known: ${hosts.map((x) => x.id).join(", ")}`);
  return h;
}

// The host to open new tabs in when none is named: the only one on this
// machine that can, so a person with one host never has to say which.
async function defaultOpenHost() {
  const usable = (await hostsWith("open")).filter((x) => x.can && x.detected.installed);
  if (usable.length === 1) return usable[0].host;
  if (!usable.length) throw new Error("No host on this machine can open a tab. Install Rex, or pass --print.");
  throw new Error(`Several hosts can open a tab (${usable.map((x) => x.host.id).join(", ")}). Pass --host.`);
}

async function agentsDoc(only) {
  const entries = await hostsWith("agents", only);
  const hosts = [];
  const agents = [];
  for (const { host, can, detected } of entries) {
    const info = { id: host.id, name: host.name, available: false, capabilities: host.adapter.capabilities ?? {} };
    if (!can) info.reason = "has no live agent feed outside its own window";
    else if (!detected.installed) info.reason = detected.reason;
    else {
      try {
        agents.push(...(await host.adapter.agents()));
        info.available = true;
      } catch (e) {
        info.error = String(e?.message ?? e).slice(0, 300);
      }
    }
    hosts.push(info);
  }
  return { v: 1, generated_at: Date.now(), hosts, agents };
}

const commands = {
  async sessions(argv) {
    const r = spawnSync(process.execPath, [INDEXER, ...argv], { stdio: "inherit" });
    process.exitCode = r.status ?? 1;
  },

  async agents(argv) {
    const o = flags(argv, { host: "string", follow: "bool", pretty: "bool", interval: "string" });
    if (!o.follow) return print(await agentsDoc(o.host ?? null), o.pretty);
    // One document per line whenever any host's agents change.
    const entries = (await hostsWith("agents", o.host ?? null)).filter((x) => x.can && x.detected.installed && x.host.adapter.watch);
    if (!entries.length) throw new Error("No host on this machine reports live agents.");
    const current = new Map();
    const hosts = entries.map(({ host }) => ({ id: host.id, name: host.name, available: true, capabilities: host.adapter.capabilities }));
    const emit = () => print({ v: 1, generated_at: Date.now(), hosts, agents: [...current.values()].flat() });
    const stops = entries.map(({ host }) =>
      host.adapter.watch(
        (agents) => {
          current.set(host.id, agents);
          emit();
        },
        {
          interval: Number(o.interval) || 10000,
          onError: (e) => process.stderr.write(`${host.id}: ${e.message}\n`),
        },
      ),
    );
    const stop = () => {
      for (const s of stops) s();
      process.exit(0);
    };
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
    // A frontend that keeps a pipe to our stdin stops us by closing it. Any
    // other stdin (a terminal, /dev/null from stdio "ignore") says nothing
    // about the frontend, so only a signal stops us then.
    let piped = false;
    try {
      const st = fs.fstatSync(0);
      piped = st.isFIFO() || st.isSocket();
    } catch {
      piped = false;
    }
    if (piped) {
      process.stdin.on("end", stop);
      process.stdin.resume();
    }
  },

  async focus(argv) {
    const o = flags(argv, { pretty: "bool" });
    const id = o._[0];
    const hostId = hostOfAgent(id);
    if (!hostId) throw new Error("Usage: flightdeck focus <agent id>, such as rex:block:<uuid>");
    const host = await hostFor(hostId);
    if (!host.adapter.capabilities?.focus) throw new Error(`${host.name} can't focus a pane from outside its window.`);
    print(await host.adapter.focus(id), o.pretty);
  },

  async open(argv) {
    const o = flags(argv, { host: "string", cwd: "string", label: "string", pretty: "bool" });
    if (!o["--"].length) throw new Error("Usage: flightdeck open [--host ID] [--cwd DIR] -- COMMAND...");
    const host = o.host ? await hostFor(o.host) : await defaultOpenHost();
    if (!host.adapter.capabilities?.open) throw new Error(`${host.name} can't open a tab from outside its window.`);
    print(await host.adapter.open({ cwd: o.cwd ?? null, argv: o["--"], label: o.label ?? null }), o.pretty);
  },

  async resume(argv) {
    const o = flags(argv, { fork: "bool", file: "string", cwd: "string", host: "string", print: "bool", pretty: "bool", title: "string" });
    const [harness, id] = o._;
    if (!harness || !id) throw new Error("Usage: flightdeck resume HARNESS SESSION_ID [--fork] [--cwd DIR] [--host ID] [--print]");
    if (!harnessById(harness)) throw new Error(`Unknown harness: ${harness}`);
    const kind = o.fork ? "fork" : "resume";
    const argvOut = sessionCommand({ harness, id, file: o.file ?? null }, kind);
    if (!argvOut) throw new Error(`${harnessById(harness).name} can't ${kind} from its command line.`);
    if (o.print) return print({ argv: argvOut, cwd: o.cwd ?? null }, o.pretty);
    const host = o.host ? await hostFor(o.host) : await defaultOpenHost();
    const cwd = o.cwd && fs.existsSync(o.cwd) ? o.cwd : os.homedir();
    print(await host.adapter.open({ cwd, argv: argvOut, label: o.title ?? null }), o.pretty);
  },

  async harnesses(argv) {
    const o = flags(argv, { pretty: "bool" });
    print({ v: 1, harnesses: catalog() }, o.pretty);
  },

  async hosts(argv) {
    const o = flags(argv, { pretty: "bool" });
    const out = [];
    for (const h of await loadHosts()) {
      const d = h.adapter.detect({ env: process.env, home: os.homedir(), platform: process.platform });
      out.push({ id: h.id, name: h.name, description: h.description ?? null, installed: d.installed, reason: d.reason, capabilities: h.adapter.capabilities ?? {}, surfaces: h.surfaces ?? [] });
    }
    print({ v: 1, hosts: out }, o.pretty);
  },

  async backup(argv) {
    const [sub = "status", ...rest] = argv;
    const o = flags(rest, { mode: "string" });
    const args = sub === "status" ? ["--status"] : sub === "configure" ? ["--configure", o._[0] ?? "", "--mode", o.mode ?? "counts"] : null;
    if (!args) throw new Error("Usage: flightdeck backup [status | configure DIR|off [--mode counts|summary]]");
    const r = spawnSync(process.execPath, [INDEXER, ...args], { stdio: "inherit" });
    process.exitCode = r.status ?? 1;
  },

  async doctor() {
    const lines = [];
    const ok = (good, text) => lines.push(`${good ? "ok  " : "warn"}  ${text}`);
    const [major, minor] = process.versions.node.split(".").map(Number);
    ok(major > 22 || (major === 22 && minor >= 5), `node ${process.versions.node} (22.5 or later reads SQLite histories)`);
    const rec = readInstallRecord();
    ok(Boolean(rec), rec ? `installed from ${rec.root} with ${rec.node}` : "not installed: run node install.mjs --apply");
    if (rec?.node) ok(fs.existsSync(rec.node), `the recorded node ${fs.existsSync(rec.node) ? "exists" : "is gone; run install.mjs again"}`);
    for (const h of await loadHosts()) {
      const d = h.adapter.detect({ env: process.env, home: os.homedir(), platform: process.platform });
      ok(true, `${h.name}: ${d.installed ? "found" : "not found"} (${d.reason})`);
    }
    const status = spawnSync(process.execPath, [INDEXER, "--status"], { encoding: "utf8" });
    try {
      const b = JSON.parse(status.stdout);
      ok(b.state !== "error", `backup: ${b.state}${b.dir ? ` to ${b.dir} (${b.mode})` : ""}${b.error ? `: ${b.error}` : ""}`);
    } catch {
      ok(false, "backup: could not read its status");
    }
    process.stdout.write(`${lines.join("\n")}\n`);
  },

  // Panels draw in the terminal instead of printing JSON.
  async panel(argv) {
    const o = flags(argv, { host: "string" });
    const name = o._[0] ?? "orbit";
    if (name !== "orbit") throw new Error(`Unknown panel: ${name}. Panels: orbit`);
    const { runOrbit } = await import("../panels/orbit/main.mjs");
    await runOrbit({ hostId: o.host ?? null });
  },

  async version() {
    const pkg = { cli: CLI_VERSION, node: process.versions.node, root: repoRoot };
    print(pkg);
  },
};

export async function main(argv = process.argv.slice(2)) {
  const [name, ...rest] = argv;
  const run = commands[name];
  if (!run) {
    process.stderr.write(`Usage: flightdeck <${Object.keys(commands).join("|")}> ...\n`);
    process.exitCode = name ? 2 : 0;
    return;
  }
  try {
    await run(rest);
  } catch (e) {
    process.stderr.write(`${e?.message ?? e}\n`);
    process.exitCode = 1;
  }
}

