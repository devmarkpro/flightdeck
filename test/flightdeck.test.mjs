import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { jsonl, makeHome } from "./fixtures.mjs";
import { backupView } from "../hosts/herdr/mods/agent-sessions/backup-state.js";
import { identity, readableInk, STYLES } from "../hosts/herdr/mods/agent-dock/identity.js";
import { optionRows, parseSettings, themeGroups, withAppearance, withOption } from "../hosts/herdr/mods/agent-dock/look-model.js";
import { HARNESS, sessionArgs } from "../hosts/herdr/mods/agent-sessions/harnesses.js";
import { inFolder, recentSessions, spaceFolders } from "../hosts/herdr/mods/agent-sessions/recent.js";
import { providerConfig, providerResult } from "../hosts/herdr/mods/dev-pulse/provider.js";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const INDEXER = "core/sessions/indexer.mjs";
const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), "flightdeck-"));
function run(home, args, { env = {}, script = INDEXER, fail = false } = {}) {
  const result = spawnSync(process.execPath, [path.join(root, script), ...args], {
    env: { HOME: home, USERPROFILE: home, PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...env },
    encoding: "utf8",
  });
  assert.equal(result.status, fail ? 1 : 0, result.stderr);
  return script === INDEXER && result.stdout ? JSON.parse(result.stdout) : result.stdout + result.stderr;
}

test("standalone preview, conflict preflight, repeat install and index-only installation", () => {
  const home = temp();
  const app = path.join(home, "custom home");
  const install = (...args) => run(home, args, { script: "install.mjs", env: { HERDR_APP_HOME: app } });
  assert.match(install(), /Preview only/);
  assert.ok(!fs.existsSync(app));
  fs.mkdirSync(path.join(app, "layouts"), { recursive: true });
  const conflict = path.join(app, "layouts", "zen.json");
  fs.writeFileSync(conflict, "mine");
  assert.match(run(home, ["--apply"], { script: "install.mjs", env: { HERDR_APP_HOME: app }, fail: true }), /Already in use/);
  assert.equal(fs.readFileSync(conflict, "utf8"), "mine");
  assert.ok(!fs.existsSync(path.join(home, ".local")));
  fs.renameSync(conflict, `${conflict}.bak`);
  install("--apply", "--index-only");
  assert.ok(!fs.existsSync(path.join(app, "mods")));
  install("--apply");
  assert.equal(fs.realpathSync(path.join(app, "layouts", "flightdeck.json")), fs.realpathSync(path.join(root, "hosts/herdr/layouts/flightdeck.json")));
  for (const file of ["programs.json", "memory-provider.json", "settings.json", "keys.json"]) assert.ok(!fs.existsSync(path.join(app, file)));
  assert.match(install("--apply"), /Created 0 links/);
});

test("name, font and preset fallbacks tolerate old settings and invisible text", () => {
  assert.deepEqual(identity({ style: "missing", color: "blue" }), { style: "flight", name: "Flightdeck", font: "", color: "" });
  assert.equal(new Set(STYLES.map((s) => s.key)).size, 6);
  for (const style of STYLES) {
    if (!style.textOnly) assert.ok(fs.existsSync(path.join(root, `hosts/herdr/mods/agent-dock/${style.key}.svg`)));
    assert.equal(identity({ style: style.key }).style, style.key);
  }
  assert.equal(identity({ name: "  Field\nNotes  ", color: "#ffCc99" }).name, "Field Notes");
  assert.equal([...identity({ name: "☀".repeat(40) }).name].length, 32);
  assert.equal(readableInk("#111111", "#111820"), false);
  assert.equal(readableInk("#83e7cd", "#0b1119"), true);
});

test("memory adapter keeps argv boundaries, limits untrusted output and rejects failed processes", () => {
  assert.equal(providerConfig(null, String), null);
  assert.ok(providerConfig({ command: "bad" }, String).error);
  assert.deepEqual(providerConfig({ command: ["node", "my adapter.js"] }, String).command, ["node", "my adapter.js"]);
  const stdout = JSON.stringify({ label: "project", lines: "bad", items: [{ url: "file:///tmp/foo" }], footer: { url: "https://example.org" } });
  const data = providerResult({ code: 0, stdout });
  assert.deepEqual(data.lines, []);
  assert.equal(data.items[0].url, null);
  assert.equal(data.footer.url, "https://example.org");
  assert.throws(() => providerResult({ code: 1, stdout }));
  assert.throws(() => providerResult({ code: 0, stdout: " ".repeat(32769) + "{}" }));
  assert.throws(() => providerResult({ code: 0, stdout: "[]" }));
});

test("each built-in declares capabilities; no launch from an archive or portable card", () => {
  const expected = {
    claude: ["--resume", "one"], codex: ["resume", "one"], antigravity: ["--conversation", "one"],
    opencode: ["--session", "one"], pi: ["--session", "/my session"], omp: ["--session", "/my session"],
  };
  for (const [harness, argv] of Object.entries(expected)) {
    const s = { harness, id: "one", file: "/my session" };
    assert.deepEqual(sessionArgs(s, "resume"), argv);
    assert.equal(Boolean(sessionArgs(s, "fork")), ["claude", "codex", "pi", "omp"].includes(harness));
    assert.equal(sessionArgs({ ...s, backup_only: true }, "resume"), null);
  }
  assert.equal(sessionArgs({ harness: "imported" }, "resume"), null);
  assert.equal(sessionArgs({ harness: "unknown" }, "fork"), null);
  assert.deepEqual(Object.keys(run(temp(), []).harnesses).sort(), Object.keys(HARNESS).sort());
});

test("Pi and omp use distinct histories, understand title slots, and never surface tool or assistant content", () => {
  const home = temp();
  for (const harness of ["pi", "omp"]) {
    const file = path.join(home, `.${harness}`, "agent/sessions/example", "sample.jsonl");
    jsonl(file, [
      ...(harness === "omp" ? [{ type: "title", title: "Omp work" }] : []),
      { type: "session", version: 3, id: "same", cwd: home, timestamp: "2026-11-01T12:00:00Z" },
      { type: "message", message: { role: "user", content: [{ type: "text", text: "Which branch?" }] } },
      { type: "message", message: { role: "toolResult", content: "NEVER-EXPORT" } },
      { type: "message", message: { role: "assistant", model: "test", content: "NEVER-EXPORT", usage: {
        input: 10, output: 2, cacheRead: 20, cacheWrite: 1, cost: { total: 0.13 },
      } } },
      ...(harness === "pi" ? [{ type: "session_info", name: "Pi work" }] : []),
    ]);
    fs.appendFileSync(file, '{"partial":');
  }
  const out = run(home, []);
  assert.equal(out.sessions.length, 2);
  for (const s of out.sessions) {
    assert.equal(s.title, s.harness === "pi" ? "Pi work" : "Omp work");
    assert.equal(s.tokens.total, 33);
    assert.equal(s.cost, 0.13);
    assert.equal(s.turns, 1);
    assert.equal(s.prompt, "Which branch?");
  }
  assert.ok(!JSON.stringify(out).includes("NEVER-EXPORT"));
});

test("a third-party session card is searchable data, not a launcher", () => {
  const home = temp();
  const dir = path.join(home, ".local/share/herdr-sessions/imports");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "bad.json"), "{");
  fs.writeFileSync(path.join(dir, "card.json"), JSON.stringify({ v: 1, agent: "Other", harness: "pi", id: "demo", title: "Hello", updated: Date.now(), command: "ignored" }));
  const out = run(home, []);
  assert.match(out.harnesses.imported.error, /1 unreadable/);
  assert.equal(out.sessions[0].harness, "imported");
  assert.equal(out.sessions[0].title, "Hello");
  assert.equal(out.sessions[0].command, undefined);
});

test("one settings file per machine, one shared folder, counts by default, searchable text only by choice", () => {
  const { home, work } = makeHome();
  const archive = path.join(temp(), "sync folder");
  fs.mkdirSync(archive);
  const env = { HERDR_SESSIONS_CONFIG: path.join(home, "private", "backup.json") };
  assert.equal(run(home, ["--status"], { env }).state, "off");
  assert.equal(run(home, ["--configure", archive], { env }).mode, "counts");
  assert.equal(fs.readdirSync(archive).length, 0, "configuring does not scan");
  const first = run(home, ["--read-archive"], { env });
  const host = path.join(archive, "machines", first.machine.id);
  const file = path.join(host, "claude", "c1.json");
  const counts = JSON.parse(fs.readFileSync(file));
  for (const key of ["title", "prompt", "last_prompt", "file", "cwd", "branch", "model"]) assert.ok(!(key in counts));
  assert.ok(counts.tokens.total > 0);
  assert.equal(JSON.parse(fs.readFileSync(path.join(host, "machine.json"))).home, null);
  assert.equal(run(home, [], { env }).archive.write.wrote, 0);
  fs.unlinkSync(file);
  assert.equal(run(home, ["--read-archive"], { env }).archive.write.wrote, 1);
  run(home, ["--configure", archive, "--mode", "summary"], { env });
  run(home, ["--archive-only"], { env });
  const summary = JSON.parse(fs.readFileSync(file));
  assert.equal(summary.cwd, work);
  assert.equal(summary.title, "Fix login");
  assert.equal(summary.file, undefined);
  assert.ok(!JSON.stringify(summary).includes("SECRET-TOOL-OUTPUT"));
  run(home, ["--configure", "off"], { env });
  assert.equal(run(home, [], { env }).archive, null);
  assert.ok(fs.existsSync(file));
});

test("unavailable or malformed backup settings do not silently redirect data", () => {
  const home = temp();
  const file = path.join(home, "backup.json");
  const env = { HERDR_SESSIONS_CONFIG: file };
  fs.writeFileSync(file, "{");
  assert.equal(run(home, [], { env }).backup.state, "error");
  run(home, ["--configure", home], { env, fail: true });
  assert.equal(fs.readFileSync(file, "utf8"), "{");
  fs.writeFileSync(file, JSON.stringify({ archive: path.join(home, "missing") }));
  assert.equal(run(home, [], { env }).backup.state, "error");
  assert.equal(run(home, [], { env: { ...env, HERDR_SESSIONS_ARCHIVE: "off" } }).backup.state, "off");
});

test("two devices sharing a folder keep identical session IDs distinct and can read each other's cards", () => {
  const archive = temp();
  function device(name) {
    const { home } = makeHome();
    const file = path.join(home, "settings.json");
    fs.writeFileSync(file, JSON.stringify({ archive, mode: "summary", device: name }));
    return () => run(home, ["--read-archive"], { env: { HERDR_SESSIONS_CONFIG: file } });
  }
  const laptop = device("laptop");
  const desktop = device("desktop");
  const one = laptop();
  const two = desktop();
  assert.notEqual(one.machine.id, two.machine.id);
  for (const { archive: { read }, machine } of [two, laptop()]) {
    assert.equal(read.machines.length, 2);
    const records = read.sessions.filter((s) => s.id === "c1");
    assert.equal(records.length, 2);
    assert.equal(records.find((s) => s.machine_id !== machine.id).title, "Fix login");
    assert.equal(records.find((s) => s.machine_id === machine.id).title, undefined);
  }
});

test("a folder alone cannot opt into text sharing and cached mounts never enable backup", () => {
  const { home } = makeHome();
  const archive = path.join(home, "My Drive", "herdr-sessions");
  const other = temp();
  const cache = path.join(home, ".cache", "herdr-sessions");
  fs.mkdirSync(archive, { recursive: true });
  fs.mkdirSync(cache, { recursive: true });
  fs.writeFileSync(path.join(cache, "archive-state.json"), JSON.stringify({ dir: archive }));
  assert.equal(run(home, ["--status"]).state, "off");
  const env = { HERDR_SESSIONS_ARCHIVE: other };
  assert.equal(run(home, ["--status"], { env }).mode, "counts");
  const settings = path.join(home, ".config/herdr-sessions/config.json");
  fs.mkdirSync(path.dirname(settings), { recursive: true });
  fs.writeFileSync(settings, JSON.stringify({ archive }));
  assert.equal(run(home, ["--status"]).mode, "counts");
  run(home, ["--configure", archive, "--mode", "summary"]);
  const out = run(home, [], { env });
  assert.equal(out.backup.mode, "counts");
  const record = JSON.parse(fs.readFileSync(path.join(other, "machines", out.machine.id, "claude", "c1.json")));
  assert.equal(record.title, undefined);
  assert.equal(record.prompt, undefined);
});

test("relay needs both machines' consent and only consumes its own temporary files", () => {
  const home = temp();
  const archive = temp();
  const dir = path.join(home, ".cache/flightdeck/sessions/relay");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "relay-studio-123.json");
  const settings = path.join(home, "settings.json");
  const env = { HERDR_SESSIONS_CONFIG: settings };
  for (const relay of [false, true]) {
    fs.writeFileSync(settings, JSON.stringify({ archive, relay }));
    fs.writeFileSync(file, JSON.stringify({ backup: { allowRelay: !relay } }));
    assert.equal(run(home, ["--relay", file], { env }).relay.error, "relay disabled");
    assert.ok(!fs.existsSync(file));
  }
  assert.ok(run(home, ["--relay", settings], { env }).relay.error);
  assert.ok(fs.existsSync(settings));
  assert.deepEqual(fs.readdirSync(archive), []);
});

test("Here matches a space's folders and what is under them, but a home folder or drive only itself", () => {
  const unix = { home: "/home/me" };
  assert.ok(inFolder("/home/me/dev/atlas/web", "/home/me/dev/atlas/", unix));
  assert.ok(!inFolder("/home/me/dev/atlas-old", "/home/me/dev/atlas", unix));
  assert.ok(!inFolder("/home/me/dev", "/home/me/dev/atlas", unix));
  assert.ok(inFolder("/home/me", "/home/me", unix));
  for (const broad of ["/home/me", "/home", "/"]) assert.ok(!inFolder("/home/me/dev/atlas", broad, unix));
  assert.ok(!inFolder(null, "/home/me", unix));
  const windows = { home: "C:\\Users\\me", windows: true };
  assert.ok(inFolder("c:/users/ME/dev/Atlas/web", "C:\\Users\\me\\dev\\atlas", windows));
  assert.ok(!inFolder("C:\\Users\\me\\dev", "c:\\users\\ME", windows));
  assert.ok(!inFolder("D:\\atlas", "D:\\", windows));

  const space = { folder: "", tabs: [{ id: "a" }] };
  const panes = [{ tab: "a", cwd: "/work" }, { tab: "a", cwd: null }, { tab: "b", cwd: "/other" }];
  assert.deepEqual(spaceFolders(space, panes, "/home/me"), ["/home/me", "/work"]);
  assert.deepEqual(spaceFolders({ ...space, folder: "/work" }, panes, "/home/me"), ["/work"]);
});

test("the dock lists sessions newest first, without subagents or archive-only results", () => {
  const all = [
    { id: "old", updated: 1 }, { id: "new", updated: 3 }, { id: "undated" },
    { id: "child", updated: 4, parent: "new" }, { id: "archived", updated: 5, backup_only: true },
  ];
  assert.deepEqual(recentSessions(all).map((s) => s.id), ["new", "old", "undated"]);
  assert.deepEqual(recentSessions(all, (s) => s.id === "old").map((s) => s.id), ["old"]);
  assert.equal(all[0].id, "old", "the shared list keeps its order");
});

test("draft mode never masquerades as the saved backup and searchable text requires confirmation", () => {
  const state = { state: "enabled", mode: "summary", dir: "/studio" };
  const draft = backupView(state, "/studio", "counts", false);
  assert.equal(draft.active, "Searchable text");
  assert.equal(draft.dirty, true);
  assert.equal(draft.needsConsent, false);
  assert.equal(backupView(state, "/studio", "summary", false).dirty, false);
  const changed = backupView(state, "/other", "summary", false);
  assert.equal(changed.needsConsent, true);
  assert.equal(changed.label, "Review text sharing");
  assert.equal(backupView(null, "/other", "summary", true).label, "Confirm text backup");
  assert.equal(backupView(null, "/other", "summary", true).active, "Off");
});

const readLayout = (name) => JSON.parse(fs.readFileSync(path.join(root, `hosts/herdr/layouts/${name}.json`), "utf8"));
const nodesOf = (node) => [node, ...(node.children ?? []).flatMap(nodesOf)];

test("extra visuals start off, and every backdrop has its artwork and real nodes to paint", () => {
  for (const name of ["orbit", "flightdeck"]) {
    const layout = readLayout(name);
    const { options } = layout;
    assert.equal(options.illustrations.default, false);
    assert.equal(options.status_glow.default, false);
    const { backdrop } = options;
    assert.equal(backdrop.default, "off");
    assert.equal(backdrop.set.off, undefined);
    // Later options win, so the backdrop has to come after the gaps to clear their solid fill.
    const order = Object.keys(options);
    assert.ok(order.indexOf("backdrop") > order.indexOf("pane_gaps"));
    const ids = new Set(nodesOf(layout).map((n) => n.id));
    for (const { value } of backdrop.choices.filter((c) => c.value !== "off")) {
      const paint = backdrop.set[value].root.background;
      assert.ok(paint.gradient || fs.existsSync(path.join(root, "hosts/herdr", paint.image)), value);
      for (const id of Object.keys(backdrop.set[value])) assert.ok(ids.has(id), `${name} ${value} ${id}`);
    }
  }
});

test("every view keeps Look and the view menu in a bar at the bottom", () => {
  for (const file of fs.readdirSync(path.join(root, "hosts/herdr/layouts"))) {
    const layout = readLayout(path.basename(file, ".json"));
    const nodes = nodesOf(layout);
    assert.equal(new Set(nodes.map((n) => n.id)).size, nodes.length, `${file} ids`);
    const column = nodes.find((n) => n.children?.some((c) => c.id === "pulse"));
    assert.equal(column.type, "column", file);
    const bar = column.children.at(-1);
    assert.equal(bar.id, "pulse", file);
    assert.equal(bar.content.mod, "dev-pulse", file);
    assert.ok(!bar.content.props?.header && !bar.hidden, file);
  }
});

test("Flightdeck shows sessions as a tab, a right panel or not at all", () => {
  const layout = readLayout("flightdeck");
  const { sessions } = layout.options;
  assert.deepEqual([sessions.default, ...sessions.choices.map((c) => c.value)], ["tab", "tab", "panel", "hide"]);
  const by = new Map(nodesOf(layout).map((n) => [n.id, n]));
  assert.ok(by.get("flight-views").children.some((c) => c.id === "sessions" && c.content.props.place === "tab"));
  assert.equal(by.get("flight-sessions").hidden, true);
  assert.equal(by.get("sessions-list").content.props.place, "panel");
  assert.deepEqual(sessions.set, { panel: { "flight-sessions": { hidden: false } } });
});

test("Look offers every option of every layout, with its saved or default value", () => {
  const dir = path.join(root, "hosts/herdr/layouts");
  for (const file of fs.readdirSync(dir)) {
    const { options } = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8"));
    const rows = optionRows(options, {});
    assert.deepEqual(rows.map((r) => r.key), Object.keys(options), file);
    for (const r of rows) assert.ok(r.choices.some((c) => c.value === r.value), `${file} ${r.key}`);
  }
  const declared = { glow: { kind: "switch", label: "Glow", default: false }, odd: { kind: "slider" } };
  assert.deepEqual(optionRows(declared, { glow: true }).map((r) => [r.key, r.value]), [["glow", true]]);
  assert.deepEqual(optionRows(undefined, undefined), []);
});

test("Look changes one setting and keeps the rest, and never overwrites a broken file", () => {
  const person = { zoom: 1.2, appearance: "dark", layouts: { orbit: { helpers: "show" }, zen: { hindsight: "hide" } } };
  const before = structuredClone(person);
  assert.deepEqual(withOption(person, "orbit", "status_glow", true), {
    ...before, layouts: { orbit: { helpers: "show", status_glow: true }, zen: { hindsight: "hide" } },
  });
  assert.deepEqual(withOption({}, "orbit", "backdrop", "coast"), { layouts: { orbit: { backdrop: "coast" } } });
  assert.equal(withAppearance(person, "light").appearance, "light");
  assert.equal("appearance" in withAppearance(person, "system"), false);
  assert.deepEqual(person, before);
  assert.deepEqual(parseSettings(null), {});
  for (const raw of ["{", "[]", "null", "7"]) assert.throws(() => parseSettings(raw), /has errors/);
  assert.throws(() => withOption({ layouts: [] }, "orbit", "helpers", "show"), /has errors/);
  assert.throws(() => withOption({ layouts: { orbit: "x" } }, "orbit", "helpers", "show"), /has errors/);
});

test("Look splits themes by lightness and leaves out one that belongs to another layout", () => {
  const themes = [{ name: "ink", light: false }, { name: "paper", light: true }, { name: "win98", light: true }];
  const names = (g) => [g.dark, g.light].map((l) => l.map((x) => x.name));
  assert.deepEqual(names(themeGroups(themes, ["orbit", "win98"], "orbit")), [["ink"], ["paper"]]);
  assert.deepEqual(names(themeGroups(themes, ["orbit", "win98"], "win98")), [["ink"], ["paper", "win98"]]);
});
