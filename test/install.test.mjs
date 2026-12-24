// The installer: preview, conflicts, our own stale links, Rex's config.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const temp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "flightdeck-install-")));
const posix = process.platform !== "win32";

function install(home, args, { env = {}, fail = false } = {}) {
  const r = spawnSync(process.execPath, [path.join(root, "install.mjs"), ...args], {
    // No rex on PATH, so only the hosts a test names are installed.
    env: { HOME: home, USERPROFILE: home, PATH: path.dirname(process.execPath), SystemRoot: process.env.SystemRoot, ...env },
    encoding: "utf8",
  });
  assert.equal(r.status, fail ? 1 : 0, r.stderr + r.stdout);
  return r.stdout + r.stderr;
}

test("links that point into an older layout of this checkout are re-pointed, and stale ones removed", { skip: !posix }, () => {
  const home = temp();
  const app = path.join(home, "herdr app");
  const env = { HERDR_APP_HOME: app };
  fs.mkdirSync(path.join(app, "mods"), { recursive: true });
  fs.mkdirSync(path.join(app, "layouts"), { recursive: true });
  // What an install from before hosts/ existed left behind.
  fs.symlinkSync(path.join(root, "desktop", "mods", "agent-dock"), path.join(app, "mods", "agent-dock"));
  fs.symlinkSync(path.join(root, "desktop", "layouts", "zen.json"), path.join(app, "layouts", "zen.json"));
  fs.symlinkSync(path.join(root, "desktop", "mods", "retired-mod"), path.join(app, "mods", "retired-mod"));
  // Someone else's link and file stay exactly as they are.
  const elsewhere = path.join(home, "my-mod");
  fs.mkdirSync(elsewhere);
  fs.symlinkSync(elsewhere, path.join(app, "mods", "my-mod"));
  fs.writeFileSync(path.join(app, "layouts", "mine.json"), "{}");

  const preview = install(home, ["--host", "herdr"], { env });
  assert.match(preview, /~ .*agent-dock -> .*hosts\/herdr\/mods\/agent-dock \(was .*desktop\/mods\/agent-dock\)/);
  assert.match(preview, /- .*retired-mod \(stale link/);
  assert.match(preview, /Preview only/);
  assert.ok(fs.lstatSync(path.join(app, "mods", "retired-mod")).isSymbolicLink(), "a preview changes nothing");

  const out = install(home, ["--host", "herdr", "--apply"], { env });
  assert.match(out, /Updated 2 links/);
  assert.match(out, /Removed 1 stale links/);
  assert.equal(fs.realpathSync(path.join(app, "mods", "agent-dock")), fs.realpathSync(path.join(root, "hosts/herdr/mods/agent-dock")));
  assert.equal(fs.realpathSync(path.join(app, "layouts", "zen.json")), fs.realpathSync(path.join(root, "hosts/herdr/layouts/zen.json")));
  assert.ok(!fs.existsSync(path.join(app, "mods", "retired-mod")) && !fs.lstatSync(path.join(app, "mods", "retired-mod"), { throwIfNoEntry: false }));
  assert.equal(fs.readlinkSync(path.join(app, "mods", "my-mod")), elsewhere);
  assert.equal(fs.readFileSync(path.join(app, "layouts", "mine.json"), "utf8"), "{}");
  assert.match(install(home, ["--host", "herdr", "--apply"], { env }), /Created 0 links/);
});

test("a link to another checkout is a conflict, not ours to move", { skip: !posix }, () => {
  const home = temp();
  const app = path.join(home, "app");
  const other = temp();
  fs.mkdirSync(path.join(other, "zen.json"), { recursive: true });
  fs.mkdirSync(path.join(app, "layouts"), { recursive: true });
  fs.symlinkSync(path.join(other, "zen.json"), path.join(app, "layouts", "zen.json"));
  assert.match(install(home, ["--host", "herdr", "--apply"], { env: { HERDR_APP_HOME: app }, fail: true }), /Already in use: .*zen\.json/);
  assert.ok(!fs.existsSync(path.join(app, "mods")), "nothing is half-installed");
});

test("Rex gets the palette module, a new init.lua only when it has none, and an install record", { skip: !posix }, () => {
  const home = temp();
  const out = install(home, ["--host", "rex", "--apply"]);
  const config = path.join(home, ".config", "rex");
  assert.equal(fs.realpathSync(path.join(config, "flightdeck.lua")), fs.realpathSync(path.join(root, "hosts/rex/lua/flightdeck.lua")));
  assert.match(fs.readFileSync(path.join(config, "init.lua"), "utf8"), /require\("flightdeck"\)\.setup\{\}/);
  assert.match(out, /rex config reload/);
  const rec = JSON.parse(fs.readFileSync(path.join(home, ".local/share/flightdeck/install.json"), "utf8"));
  assert.equal(rec.root, fs.realpathSync(root));
  assert.equal(rec.node, process.execPath);
  assert.deepEqual(rec.hosts, ["rex"]);
  install(home, ["--host", "herdr", "--apply"], { env: { HERDR_APP_HOME: path.join(home, "herdr") } });
  const both = JSON.parse(fs.readFileSync(path.join(home, ".local/share/flightdeck/install.json"), "utf8"));
  assert.deepEqual(both.hosts, ["rex", "herdr"], "a later install adds its host");
  assert.equal(fs.realpathSync(path.join(home, ".local/bin/flightdeck")), fs.realpathSync(path.join(root, "bin/flightdeck")));

  // Someone's own init.lua is never edited; they're told the one line to add.
  const mine = "rex.bind('cmd+d', 'pane.split')\n";
  fs.writeFileSync(path.join(config, "init.lua"), mine);
  assert.match(install(home, ["--host", "rex", "--apply"]), /Add this line to .*init\.lua/);
  assert.equal(fs.readFileSync(path.join(config, "init.lua"), "utf8"), mine);
});

test("index-only links just the indexer, which runs through its link", { skip: !posix }, () => {
  const home = temp();
  install(home, ["--index-only", "--apply"]);
  const link = path.join(home, ".local/share/herdr-sessions/sessions.mjs");
  assert.equal(fs.realpathSync(link), fs.realpathSync(path.join(root, "core/sessions/indexer.mjs")));
  assert.ok(!fs.existsSync(path.join(home, ".local/bin/flightdeck")));
  assert.ok(!fs.existsSync(path.join(home, ".config")));
  const r = spawnSync(process.execPath, [link, "--status"], { env: { HOME: home, USERPROFILE: home, PATH: process.env.PATH }, encoding: "utf8" });
  assert.equal(JSON.parse(r.stdout).state, "off");
});

test("an unknown host or option is refused before anything happens", () => {
  const home = temp();
  assert.match(install(home, ["--host", "nope"], { fail: true }), /Unknown host: nope/);
  assert.match(install(home, ["--bogus"], { fail: true }), /Usage/);
});
