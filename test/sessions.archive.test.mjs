// node --test sessions.archive.test.mjs
// Runs the sessions indexer against a temp HOME and a temp Drive archive.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { makeHome } from "./fixtures.mjs";

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "core", "sessions", "indexer.mjs");

function envFor(home, archive) {
  return {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    HOME: home,
    USERPROFILE: home,
    XDG_CACHE_HOME: path.join(home, ".cache"),
    XDG_DATA_HOME: "",
    CLAUDE_CONFIG_DIR: "",
    CODEX_HOME: "",
    HERDR_SESSIONS_ARCHIVE: archive,
  };
}

function run(home, archive, extra = []) {
  // Exercise the full summary round trip with explicit consent.
  const settings = path.join(home, ".config", "herdr-sessions", "config.json");
  fs.mkdirSync(path.dirname(settings), { recursive: true });
  fs.writeFileSync(settings, JSON.stringify({ archive, mode: "summary", relay: extra.includes("--relay") }));
  const r = spawnSync(process.execPath, [SCRIPT, ...extra], {
    encoding: "utf8",
    env: envFor(home, archive),
  });
  assert.equal(r.status, 0, r.stderr);
  return { out: r.stdout.trim() ? JSON.parse(r.stdout) : null, raw: r.stdout, stderr: r.stderr };
}

function tempArchive() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "herdr-archive-"));
}

const safeId = (id) => String(id).replace(/[^A-Za-z0-9._-]/g, "_");

function recordPath(archive, machineId, s) {
  return path.join(archive, "machines", machineId, s.harness, `${safeId(s.id)}.json`);
}

function walkFiles(dir, out = []) {
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walkFiles(p, out);
    else if (e.isFile()) out.push(p);
  }
  return out;
}

test("writes one record per session and a machine.json", () => {
  const { home } = makeHome();
  const archive = tempArchive();
  const { out } = run(home, archive);
  const mid = out.machine.id;
  assert.ok(mid, "machine has an id");
  assert.equal(out.archive.dir, archive);
  assert.equal(out.archive.write.wrote, out.sessions.length);
  for (const s of out.sessions) {
    const file = recordPath(archive, mid, s);
    assert.ok(fs.existsSync(file), file);
    const rec = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.equal(rec.v, 1);
    assert.equal(rec.machine_id, mid);
    assert.ok(rec.backup_at);
    assert.equal(rec.backup_first_at, rec.backup_at);
    assert.equal(rec.gone_at, null);
    assert.equal(rec.daily, undefined);
  }
  const machine = JSON.parse(fs.readFileSync(path.join(archive, "machines", mid, "machine.json"), "utf8"));
  assert.equal(machine.id, mid);
  assert.equal(machine.label, out.machine.label);
  assert.equal(machine.relayed_by, null);
});

test("a second run writes nothing and leaves mtimes unchanged", () => {
  const { home } = makeHome();
  const archive = tempArchive();
  const first = run(home, archive).out;
  const files = walkFiles(archive).filter((f) => f.endsWith(".json"));
  const before = new Map(files.map((f) => [f, fs.statSync(f).mtimeMs]));
  const second = run(home, archive).out;
  assert.equal(second.archive.write.wrote, 0);
  assert.equal(second.archive.write.gone, 0);
  for (const f of files) assert.equal(fs.statSync(f).mtimeMs, before.get(f), f);
  assert.equal(second.archive.dir, archive);
  assert.equal(first.archive.write.wrote, first.sessions.length);
});

test("changing a transcript rewrites only that record and keeps first-seen time", () => {
  const { home, work } = makeHome();
  const archive = tempArchive();
  const first = run(home, archive).out;
  const mid = first.machine.id;
  const c = first.sessions.find((s) => s.id === "c1");
  const file = recordPath(archive, mid, c);
  const old = JSON.parse(fs.readFileSync(file, "utf8"));
  const other = first.sessions.find((s) => s.id === "x1");
  const otherFile = recordPath(archive, mid, other);
  const otherBefore = fs.statSync(otherFile).mtimeMs;
  const otherRec = JSON.parse(fs.readFileSync(otherFile, "utf8"));

  const transcript = path.join(home, ".claude", "projects", "-work", "c1.jsonl");
  fs.appendFileSync(
    transcript,
    `${JSON.stringify({ type: "user", sessionId: "c1", cwd: work, timestamp: new Date().toISOString(), message: { role: "user", content: "one more prompt" } })}\n`,
  );
  const second = run(home, archive).out;
  assert.equal(second.archive.write.wrote, 1);
  const now = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(now.backup_first_at, old.backup_first_at);
  assert.ok(now.backup_at > old.backup_at);
  assert.ok(now.turns > old.turns);
  assert.equal(now.gone_at, null);
  assert.equal(fs.statSync(otherFile).mtimeMs, otherBefore);
  assert.equal(JSON.parse(fs.readFileSync(otherFile, "utf8")).backup_at, otherRec.backup_at);
});

test("a deleted transcript sets gone_at and keeps the record", () => {
  const { home } = makeHome();
  const archive = tempArchive();
  const first = run(home, archive).out;
  const mid = first.machine.id;
  const c = first.sessions.find((s) => s.id === "c1");
  const file = recordPath(archive, mid, c);
  const old = JSON.parse(fs.readFileSync(file, "utf8"));
  fs.rmSync(path.join(home, ".claude", "projects", "-work", "c1.jsonl"));
  const second = run(home, archive).out;
  assert.equal(second.archive.write.gone, 1);
  assert.ok(fs.existsSync(file), "record is never deleted");
  const rec = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.ok(rec.gone_at);
  assert.equal(rec.backup_first_at, old.backup_first_at);
  assert.equal(rec.backup_at, old.backup_at);
});

test("--read-archive returns records and machines, and counts corrupt files", () => {
  const { home } = makeHome();
  const archive = tempArchive();
  const first = run(home, archive, ["--read-archive"]).out;
  const read = first.archive.read;
  assert.ok(read);
  assert.equal(read.dir, archive);
  assert.equal(read.bad, 0);
  assert.equal(read.sessions.length, first.sessions.length);
  assert.ok(read.machines.some((m) => m.id === first.machine.id));
  assert.ok(read.machines.some((m) => m.label === first.machine.label));
  const corrupt = path.join(archive, "machines", first.machine.id, "claude", "corrupt.json");
  fs.writeFileSync(corrupt, "{ not json");
  const second = run(home, archive, ["--read-archive"]).out;
  assert.equal(second.archive.read.bad, 1);
  assert.equal(second.archive.read.sessions.length, first.sessions.length);
});

test("--relay writes another machine's sessions under its id and deletes the relay file", () => {
  const { home } = makeHome();
  const archive = tempArchive();
  const local = run(home, "off").out;
  const localId = local.machine.id;
  const relayed = JSON.parse(JSON.stringify(local));
  relayed.machine.hostname = "other-pc";
  relayed.machine.os = "windows";
  relayed.machine.id = "windows-other-pc";
  delete relayed.machine.label;
  relayed.backup = { state: "off", allowRelay: true };
  const file = path.join(home, ".cache", "flightdeck", "sessions", "relay", "relay-other-123.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(relayed));
  const out = run(home, archive, ["--relay", file]).out;
  assert.ok(out.relay.wrote > 0);
  assert.equal(fs.existsSync(file), false, "relay file is deleted");
  const machine = JSON.parse(fs.readFileSync(path.join(archive, "machines", "windows-other-pc", "machine.json"), "utf8"));
  assert.equal(machine.id, "windows-other-pc");
  assert.equal(machine.label, "Windows · other-pc");
  assert.equal(machine.relayed_by, localId);
  for (const s of relayed.sessions) {
    const rec = JSON.parse(fs.readFileSync(recordPath(archive, "windows-other-pc", s), "utf8"));
    assert.equal(rec.machine_id, "windows-other-pc");
  }
  assert.equal(fs.existsSync(path.join(archive, "machines", localId)), false, "nothing written under the relaying machine");
});

test("--read-archive sends this machine's backup of a listed session as a stub, and a gone one whole", () => {
  const { home } = makeHome();
  const archive = tempArchive();
  run(home, archive);
  fs.rmSync(path.join(home, ".claude", "projects", "-work", "c1.jsonl"));
  const { out } = run(home, archive, ["--read-archive"]);
  const mid = out.machine.id;
  const listed = new Set(out.sessions.map((s) => `${s.harness}|${s.id}`));
  const own = out.archive.read.sessions.filter((r) => r.machine_id === mid);
  const stubs = own.filter((r) => listed.has(`${r.harness}|${r.id}`));
  assert.equal(stubs.length, out.sessions.length);
  for (const r of stubs) {
    assert.ok(r.backup_at && r.backup_first_at, `${r.id} keeps its backup times`);
    assert.equal(r.updated, undefined, `${r.id} is a stub`);
    assert.equal(r.prompt, undefined, `${r.id} is a stub`);
  }
  const gone = own.find((r) => r.id === "c1");
  assert.ok(gone.gone_at);
  assert.equal(gone.title, "Fix login");
  assert.ok(gone.updated);
});

// A backup record of another machine's session, padded so a few of them
// outweigh the local list. Lower i means more recently updated.
function writeRemoteRecord(archive, i) {
  const now = Date.now();
  const rec = {
    v: 1, machine_id: "linux-remote", harness: "claude", id: `r${i}`, title: `remote ${i}`,
    prompt: "x".repeat(2000), updated: now - i * 60000, backup_at: now, backup_first_at: now, gone_at: null,
  };
  const file = path.join(archive, "machines", "linux-remote", "claude", `r${i}.json`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(rec));
}

test("--read-budget leaves uncached records pending and a later run reads them", () => {
  const { home } = makeHome();
  const archive = tempArchive();
  for (let i = 0; i < 10; i++) writeRemoteRecord(archive, i);
  const starved = run(home, archive, ["--read-archive", "--read-budget", "0"]).out.archive.read;
  assert.ok(starved.pending >= 10, `pending ${starved.pending}`);
  assert.equal(starved.sessions.filter((r) => r.machine_id === "linux-remote").length, 0);
  const later = run(home, archive, ["--read-archive"]).out.archive.read;
  assert.equal(later.pending, 0);
  assert.equal(later.sessions.filter((r) => r.machine_id === "linux-remote").length, 10);
  // Once cached, a starved run still serves every record.
  const cached = run(home, archive, ["--read-archive", "--read-budget", "0"]).out.archive.read;
  assert.equal(cached.pending, 0);
  assert.equal(cached.sessions.filter((r) => r.machine_id === "linux-remote").length, 10);
});

test("--max-bytes keeps every local session and the newest backup records that fit", () => {
  const { home } = makeHome();
  const archive = tempArchive();
  for (let i = 0; i < 40; i++) writeRemoteRecord(archive, i);
  const full = run(home, archive, ["--read-archive"]).out;
  assert.equal(full.archive.read.truncated, false);
  // Room for roughly half of the remote records.
  const budget = Buffer.byteLength(JSON.stringify(full)) - 20 * 2100;
  const { out, raw } = run(home, archive, ["--read-archive", "--max-bytes", String(budget)]);
  assert.ok(Buffer.byteLength(raw.trim()) <= budget, `${Buffer.byteLength(raw.trim())} > ${budget}`);
  assert.deepEqual(out.sessions.map((s) => s.id), full.sessions.map((s) => s.id));
  assert.equal(out.truncated, full.truncated);
  assert.equal(out.archive.read.truncated, true);
  const remote = out.archive.read.sessions.filter((r) => r.machine_id === "linux-remote").map((r) => r.id);
  assert.ok(remote.length > 0 && remote.length < 40, `kept ${remote.length} remote records`);
  assert.deepEqual(remote, remote.map((_, i) => `r${i}`), "the newest remote records are kept");
});

test("--max-bytes below the local list keeps the newest sessions and marks the list truncated", () => {
  const { home } = makeHome();
  const full = run(home, "off").out;
  assert.ok(full.sessions.length > 1);
  const budget = Buffer.byteLength(JSON.stringify({ ...full, sessions: full.sessions.slice(0, 1) })) + 10;
  const { out, raw } = run(home, "off", ["--max-bytes", String(budget)]);
  assert.ok(Buffer.byteLength(raw.trim()) <= budget, `${Buffer.byteLength(raw.trim())} > ${budget}`);
  assert.equal(out.truncated, true);
  assert.deepEqual(out.sessions.map((s) => s.id), [full.sessions[0].id]);
});

test("with the archive off the output has archive: null and --archive-only prints nothing", () => {
  const { home } = makeHome();
  const { out } = run(home, "off");
  assert.equal(out.archive, null);
  const r = spawnSync(process.execPath, [SCRIPT, "--archive-only"], {
    encoding: "utf8",
    env: envFor(home, "off"),
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "");
});

test("privacy: no secret fixture strings reach any archive file", () => {
  const { home } = makeHome();
  const archive = tempArchive();
  run(home, archive);
  const files = walkFiles(archive);
  assert.ok(files.length > 0);
  for (const f of files) {
    const text = fs.readFileSync(f, "utf8");
    assert.ok(!text.includes("SECRET-ACCESS-TOKEN"), f);
    assert.ok(!text.includes("SECRET-TOOL-OUTPUT"), f);
  }
});

test("--backup-later lists local sessions without touching the backup folder, then backs up on its own", async () => {
  const { home } = makeHome();
  const archive = path.join(tempArchive(), "not-there-yet");
  // A folder that doesn't exist stands in for one that would block: the run
  // must not look at it before printing.
  const { out } = run(home, archive, ["--backup-later"]);
  assert.ok(out.sessions.length > 0);
  assert.equal(out.archive.dir, archive);
  assert.deepEqual(out.archive.write, { later: true });
  assert.equal(out.archive.read, null);

  // Once the folder is there, the background writer fills it.
  fs.mkdirSync(archive, { recursive: true });
  run(home, archive, ["--backup-later"]);
  const deadline = Date.now() + 15_000;
  let records = [];
  while (Date.now() < deadline) {
    records = walkFiles(path.join(archive, "machines")).filter((f) => !f.endsWith("machine.json"));
    if (records.length >= out.sessions.length) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.equal(records.length, out.sessions.length);
});

test("--backup-later is ignored with --read-archive, which needs the folder", () => {
  const { home } = makeHome();
  const archive = tempArchive();
  const { out } = run(home, archive, ["--backup-later", "--read-archive"]);
  assert.ok(out.archive.write.wrote > 0);
  assert.ok(out.archive.read);
});
