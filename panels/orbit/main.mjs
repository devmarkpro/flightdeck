// Orbit as a terminal panel: live agents above recent sessions, each list
// with All and Here. In Rex it runs in a pane beside your work (the
// "Flightdeck: Orbit" action opens it); it also runs in any other terminal.

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { harnessById, sessionCommand } from "../../core/harnesses/index.mjs";
import { loadHosts, repoRoot } from "../../core/hosts.mjs";
import { stateFile } from "../../core/paths.mjs";
import { Row, compose, hitAt, mix, takeScreen } from "../term.mjs";
import { pickTheme, resetTerminalColors, terminalColors } from "../theme.mjs";
import * as M from "./model.mjs";

const INDEXER = path.join(repoRoot, "core", "sessions", "indexer.mjs");
const PREFS = stateFile("orbit.json");
const SESSIONS_EVERY = 60_000;

// ---------------------------------------------------------------- state

function loadPrefs() {
  try {
    const p = JSON.parse(fs.readFileSync(PREFS, "utf8"));
    return {
      scope: { agents: p.scope?.agents === "here" ? "here" : "all", sessions: p.scope?.sessions === "all" ? "all" : "here" },
      collapsed: { agents: p.collapsed?.agents === true, sessions: p.collapsed?.sessions === true },
    };
  } catch {
    return { scope: { agents: "all", sessions: "here" }, collapsed: { agents: false, sessions: false } };
  }
}

function savePrefs(st) {
  try {
    fs.mkdirSync(path.dirname(PREFS), { recursive: true });
    fs.writeFileSync(PREFS, `${JSON.stringify({ scope: st.scope, collapsed: st.collapsed })}\n`);
  } catch {
    // A preference that doesn't stick isn't worth interrupting anyone over.
  }
}

export function initialState({ theme, prefs = loadPrefs(), now = Date.now() } = {}) {
  return {
    theme,
    now,
    host: null,
    agents: [],
    here: null,
    agentsProblem: null,
    sessions: [],
    sessionsAt: null,
    sessionsProblem: null,
    indexing: false,
    focus: "agents",
    scope: prefs.scope,
    collapsed: prefs.collapsed,
    sel: { agents: null, sessions: null },
    scroll: { agents: 0, sessions: 0 },
    query: "",
    searching: false,
    hover: null,
    help: false,
    toast: null,
    active: true,
  };
}

// ---------------------------------------------------------------- view

function palette(theme) {
  const u = theme.ui;
  return {
    bg: u.chrome,
    card: u.surface,
    hover: u.hover,
    sel: u.selected,
    text: u.foreground,
    muted: u.muted,
    dim: u.dim,
    accent: u.accent,
    onAccent: u.accent_foreground,
    border: u.border,
    working: u.working,
    blocked: u.blocked,
    done: u.done,
    idle: u.idle,
    other: u.unknown,
  };
}

const harnessColor = (id, P) => harnessById(id)?.color ?? P.other;
const sameHit = (a, b) => a && b && a.act === b.act && a.list === b.list && a.id === b.id && a.value === b.value;

// The lines a list shows: group labels and cards, each line tagged with the
// card it belongs to so scrolling and clicking can find it.
function agentLines(st, P) {
  const { groups, hidden } = M.planAgents(st.agents, { scope: st.scope.agents, here: st.here });
  const lines = [];
  const selected = st.sel.agents;
  for (const g of groups) {
    const tone = P[g.key] ?? P.other;
    lines.push({ kind: "label", text: g.label.toUpperCase(), count: g.members.length, tone });
    for (const a of g.members) {
      const hit = { act: "agent", list: "agents", id: a.id };
      const state = selected === a.id && st.focus === "agents" && st.active ? "sel" : sameHit(st.hover, hit) ? "hover" : "card";
      const line = M.agentLine(a);
      const extra = [a.activity?.subagents ? `${a.activity.subagents} sub` : null, a.helpers ? `+${a.helpers}` : null].filter(Boolean).join("  ");
      lines.push({ kind: "card1", id: a.id, hit, state, bar: harnessColor(a.harness, P), name: M.agentName(a), folder: M.agentFolder(a), right: `${a.location?.focused ? "● " : ""}${M.ageLabel(a.updated_at, st.now)}` });
      lines.push({ kind: "card2", id: a.id, hit, state, bar: harnessColor(a.harness, P), text: line.text, tone: line.tone, right: extra });
      lines.push({ kind: "gap", id: a.id });
    }
  }
  if (!st.agents.length) {
    lines.push({ kind: "note", text: st.agentsProblem ?? "No agents running. Start one, and it shows up here as it works." });
  } else if (!groups.length) {
    lines.push({ kind: "note", text: `None in this session. ${hidden} elsewhere; press a for All.` });
  }
  return lines;
}

function sessionLines(st, P) {
  const list = M.recentSessions(st.sessions, { scope: st.scope.sessions, here: st.here, home: os.homedir(), query: st.query }).slice(0, 200);
  const lines = [];
  for (const s of list) {
    const hit = { act: "session", list: "sessions", id: key(s) };
    const isSel = st.sel.sessions === key(s);
    const state = isSel && st.focus === "sessions" && st.active ? "sel" : sameHit(st.hover, hit) ? "hover" : "card";
    const live = M.liveAgentFor(s, st.agents);
    const h = harnessById(s.harness);
    lines.push({ kind: "s1", id: key(s), hit, state, bar: harnessColor(s.harness, P), text: M.sessionTitle(s), live: Boolean(live), right: M.ageLabel(s.updated, st.now) });
    lines.push({ kind: "s2", id: key(s), hit, state, bar: harnessColor(s.harness, P), name: h?.short ?? s.harness, folder: s.cwd ? M.basename(s.cwd) : "", right: M.formatTokens(s.tokens?.total) });
    if (isSel) lines.push({ kind: "actions", id: key(s), state, session: s, live: Boolean(live) });
    lines.push({ kind: "gap", id: key(s) });
  }
  if (!lines.length) {
    const text = st.indexing && !st.sessionsAt
      ? "Reading sessions…"
      : st.sessionsProblem
        ? st.sessionsProblem
        : st.query
          ? "No matches. Esc clears the search."
          : st.scope.sessions === "here"
            ? "Nothing from this session's folders yet; press a for All."
            : "No sessions yet.";
    lines.push({ kind: "note", text });
  }
  return { lines, list };
}

const key = (s) => `${s.harness}|${s.id}`;

function cardRow(P, line, build) {
  const bg = line.state === "sel" ? P.sel : line.state === "hover" ? P.hover : P.card;
  const row = new Row(bg);
  row.hit = line.hit;
  row.add(" ", { bg: P.bg }).add("▎", { fg: line.bar });
  build(row, bg);
  row.end(" ", { bg: P.bg });
  return row;
}

function drawLine(line, P) {
  switch (line.kind) {
    case "label":
      return new Row(P.bg).add("  ").add(line.text, { fg: line.tone, bold: true }).add(`  ${line.count}`, { fg: P.dim });
    case "gap":
      return new Row(P.bg);
    case "note":
      return new Row(P.bg).add("  ").add(line.text, { fg: P.muted, italic: true });
    case "card1":
      return cardRow(P, line, (row) => {
        row.add(` ${line.name}`, { fg: line.bar, bold: true });
        if (line.folder) row.add(`  ${line.folder}`, { fg: P.muted });
        row.end(`${line.right} `, { fg: P.dim });
      });
    case "card2":
      return cardRow(P, line, (row) => {
        const fg = line.tone === "blocked" ? P.blocked : line.tone === "working" ? P.text : P.muted;
        row.add(` ${line.text}`, { fg });
        if (line.right) row.end(`${line.right} `, { fg: P.dim });
      });
    case "s1":
      return cardRow(P, line, (row) => {
        row.add(` ${line.text}`, { fg: P.text, bold: line.state === "sel" });
        if (line.live) row.end("● live ", { fg: P.working });
        else row.end(`${line.right} `, { fg: P.dim });
      });
    case "s2":
      return cardRow(P, line, (row) => {
        row.add(` ${line.name}`, { fg: line.bar });
        if (line.folder) row.add(`  ${line.folder}`, { fg: P.muted });
        if (line.right) row.end(`${line.right} `, { fg: P.dim });
      });
    case "actions":
      return cardRow(P, { ...line, bar: P.sel }, (row) => {
        const s = line.session;
        const button = (label, act) => row.add(` ${label} `, { fg: P.onAccent, bg: P.accent, bold: true }, { act, list: "sessions", id: line.id }).add(" ");
        row.add(" ");
        if (line.live) button("↵ Go", "open");
        else if (M.canResume(s)) button("↵ Resume", "open");
        if (M.canFork(s)) button("f Fork", "fork");
        if (M.canResume(s)) row.add(" c Copy ", { fg: P.text, bg: P.border }, { act: "copy", list: "sessions", id: line.id });
        if (!M.canResume(s) && !line.live) row.add(" Resume isn't available for this one", { fg: P.dim });
      });
    default:
      return new Row(P.bg);
  }
}

function sectionHeader(st, P, list, title, count) {
  const row = new Row(P.bg);
  row.hit = { act: "collapse", list };
  const focused = st.focus === list && st.active;
  row.add(st.collapsed[list] ? " ▸ " : " ▾ ", { fg: P.dim });
  row.add(title, { fg: focused ? P.accent : P.text, bold: true });
  row.add(`  ${count}`, { fg: P.dim });
  const seg = (label, value) => {
    const on = st.scope[list] === value;
    row.end(` ${label} `, on ? { fg: P.text, bg: P.sel, bold: true } : { fg: P.dim, bg: P.card }, { act: "scope", list, value });
  };
  if (st.here) {
    seg("All", "all");
    seg("Here", "here");
  }
  row.end(" ", { bg: P.bg });
  return row;
}

// Fits two lists into the height between the header and the footer. The
// agents take what they need up to most of it, the sessions the rest.
export function layoutHeights(total, agentsNeed, { agentsCollapsed, sessionsCollapsed }) {
  const headers = 2 + 1; // a header row for each list and a blank between them
  const room = Math.max(0, total - headers);
  if (agentsCollapsed && sessionsCollapsed) return { agents: 0, sessions: 0 };
  if (agentsCollapsed) return { agents: 0, sessions: room };
  if (sessionsCollapsed) return { agents: room, sessions: 0 };
  const cap = Math.max(3, Math.floor(room * 0.6));
  const agents = Math.min(agentsNeed, cap, room);
  return { agents, sessions: room - agents };
}

// Scrolls so the selected card's lines are in view.
function keepInView(lines, id, scroll, height) {
  if (!id || height <= 0) return Math.max(0, Math.min(scroll, Math.max(0, lines.length - height)));
  const first = lines.findIndex((l) => l.id === id && l.kind !== "gap");
  if (first < 0) return Math.max(0, Math.min(scroll, Math.max(0, lines.length - height)));
  let last = first;
  while (last + 1 < lines.length && lines[last + 1].id === id && lines[last + 1].kind !== "gap") last++;
  if (first < scroll) return Math.max(0, first - 1);
  if (last >= scroll + height) return Math.min(Math.max(0, lines.length - height), last - height + 2);
  return Math.max(0, Math.min(scroll, Math.max(0, lines.length - height)));
}

// Everything on screen, as rows, plus where each list landed.
export function render(st, cols, linesTotal) {
  const P = palette(st.theme);
  const rows = [];
  const waiting = st.agents.filter((a) => M.statusOf(a) === "blocked").length;

  const head = new Row(P.bg).add(" ◆ ", { fg: P.accent, bold: true }).add("Flightdeck", { fg: P.text, bold: true });
  if (st.here?.label) head.add(`  ${st.here.label}`, { fg: P.dim });
  if (waiting) head.end(` ${waiting} waiting `, { fg: P.onAccent, bg: P.blocked, bold: true }, { act: "next" });
  else head.end("all clear", { fg: P.dim });
  head.end(" ", { bg: P.bg });
  rows.push(head, new Row(P.bg));

  if (st.help) {
    const help = [
      ["↑ ↓  j k", "Move"],
      ["Tab", "Agents or sessions"],
      ["Enter", "Go to the agent, or resume"],
      ["f", "Fork the session"],
      ["c", "Copy its resume command"],
      ["a", "All or Here"],
      ["/", "Search sessions"],
      ["n", "Next waiting agent"],
      ["r", "Refresh sessions"],
      ["q", "Close Orbit"],
    ];
    for (const [k, v] of help) rows.push(new Row(P.bg).add(`  ${k.padEnd(10)}`, { fg: P.accent, bold: true }).add(v, { fg: P.text }));
    rows.push(new Row(P.bg), new Row(P.bg).add("  Click a card to use it, and a list's title to fold it.", { fg: P.muted }));
    rows.push(new Row(P.bg).add("  Press ? or Esc to go back.", { fg: P.dim }));
    return { rows, P, regions: {} };
  }

  const agents = agentLines(st, P);
  const { lines: sessions, list: sessionList } = sessionLines(st, P);
  const body = linesTotal - 3; // header, blank, footer
  const h = layoutHeights(body, agents.length, { agentsCollapsed: st.collapsed.agents, sessionsCollapsed: st.collapsed.sessions });
  const regions = {};

  const section = (list, title, count, lines, height) => {
    rows.push(sectionHeader(st, P, list, title, count));
    if (st.collapsed[list]) return;
    st.scroll[list] = keepInView(lines, st.sel[list], st.scroll[list], height);
    const top = rows.length;
    const shown = lines.slice(st.scroll[list], st.scroll[list] + height);
    for (const l of shown) rows.push(drawLine(l, P));
    for (let i = shown.length; i < height; i++) rows.push(new Row(P.bg));
    regions[list] = { top, height, total: lines.length };
  };

  section("agents", "Agents", st.agents.length, agents, h.agents);
  rows.push(new Row(P.bg));
  section("sessions", "Sessions", sessionList.length, sessions, h.sessions);
  while (rows.length < linesTotal - 1) rows.push(new Row(P.bg));

  const foot = new Row(P.bg);
  if (st.searching || st.query) {
    foot.add(" / ", { fg: P.accent, bold: true }).add(st.query, { fg: P.text }).add(st.searching ? "▏" : "", { fg: P.accent });
    foot.end(st.searching ? "Enter keeps · Esc clears " : "Esc clears ", { fg: P.dim });
  } else if (st.toast && st.toast.until > st.now) {
    foot.add(` ${st.toast.text}`, { fg: st.toast.problem ? P.blocked : P.done });
  } else {
    foot.add(" ↵ open  ⇥ switch  / search", { fg: P.dim });
    foot.end("? keys ", { fg: P.dim });
  }
  rows.push(foot);
  return { rows, P, regions, sessionList };
}

// ---------------------------------------------------------------- app

function copyText(text, write) {
  const tools = process.platform === "darwin" ? [["pbcopy"]] : process.platform === "win32" ? [["clip.exe"]] : [["wl-copy"], ["xclip", "-selection", "clipboard"]];
  for (const [cmd, ...args] of tools) {
    const r = spawnSync(cmd, args, { input: text, timeout: 3000 });
    if (r.status === 0) return true;
  }
  // No clipboard program: ask the terminal (OSC 52), which most honor.
  write(`\x1b]52;c;${Buffer.from(text).toString("base64")}\x07`);
  return true;
}

function shellQuote(argv) {
  return argv.map((w) => (/^[\w./:=@+-]+$/.test(w) ? w : `'${w.replace(/'/g, `'\\''`)}'`)).join(" ");
}

export async function runOrbit({ hostId = null } = {}) {
  if (!process.stdout.isTTY) throw new Error("Orbit is a panel: run it in a terminal pane.");
  const hosts = await loadHosts();
  const env = process.env;
  const host =
    (hostId && hosts.find((h) => h.id === hostId)) ||
    (env.REX_BLOCK && hosts.find((h) => h.id === "rex")) ||
    hosts.find((h) => h.adapter.capabilities?.watch && h.adapter.detect({ env, home: os.homedir(), platform: process.platform }).installed) ||
    null;

  let theme = pickTheme();
  const st = initialState({ theme });
  st.host = host?.id ?? null;
  let frame = { hits: [] };
  let view = { regions: {} };

  const screen = takeScreen({
    onInput: (e) => handle(e),
    onResize: () => draw(),
    onExit: () => process.stdout.write(resetTerminalColors),
  });

  function draw() {
    st.now = Date.now();
    const { cols, lines } = screen.size();
    view = render(st, cols, lines);
    frame = compose(view.rows, cols, lines, view.P.bg);
    screen.write(frame.out);
  }

  function toast(text, problem = false) {
    st.toast = { text, problem, until: Date.now() + (problem ? 6000 : 3000) };
    draw();
    setTimeout(draw, problem ? 6100 : 3100);
  }

  function applyTheme() {
    theme = pickTheme();
    st.theme = theme;
    screen.write(terminalColors(theme, theme.ui.chrome));
  }
  applyTheme();

  // Agents, as the host reports them.
  if (host?.adapter.capabilities?.watch) {
    try {
      host.adapter.watch(
        (agents, extra = {}) => {
          st.agents = agents;
          if (extra.here !== undefined) st.here = extra.here;
          st.agentsProblem = null;
          draw();
        },
        { self: env.REX_BLOCK || null, onError: (e) => { st.agentsProblem = e.message; draw(); } },
      );
    } catch (e) {
      st.agentsProblem = e.message;
    }
  } else {
    st.agentsProblem = host ? `${host.name} shows its agents in its own window.` : "No terminal app with live agents found.";
  }

  // Sessions, from the indexer.
  function indexSessions() {
    if (st.indexing) return;
    st.indexing = true;
    draw();
    const child = spawn(process.execPath, [INDEXER, "--limit", "600"], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("close", (code) => {
      st.indexing = false;
      if (code === 0) {
        try {
          st.sessions = JSON.parse(out).sessions ?? [];
          st.sessionsAt = Date.now();
          st.sessionsProblem = null;
        } catch {
          st.sessionsProblem = "The session index wasn't readable.";
        }
      } else {
        st.sessionsProblem = err.trim().split("\n").pop() || `The indexer stopped (exit ${code}).`;
      }
      draw();
    });
  }
  indexSessions();
  setInterval(indexSessions, SESSIONS_EVERY);
  // Ages tick and the system can switch between light and dark.
  setInterval(() => {
    const before = st.theme.id;
    applyTheme();
    if (st.theme.id !== before) toast(`${st.theme.name}`);
    draw();
  }, 30_000);

  // ---------------------------------------------------------- actions

  const agentOrder = () => M.planAgents(st.agents, { scope: st.scope.agents, here: st.here }).order;
  const sessionOrder = () => view.sessionList ?? [];
  const findSession = (id) => st.sessions.find((s) => key(s) === id);

  async function goTo(agent) {
    if (!agent || !host?.adapter.capabilities?.focus) return;
    try {
      const r = await host.adapter.focus(agent.id);
      if (r?.hint) toast("Turn on Remote Control in Rex to switch tabs", true);
    } catch (e) {
      toast(e.message, true);
    }
  }

  async function openSession(s, fork = false) {
    if (!s) return;
    const live = M.liveAgentFor(s, st.agents);
    if (!fork && live) return goTo(live);
    const argv = sessionCommand(s, fork ? "fork" : "resume");
    if (!argv) return toast(fork ? "This harness can't fork from here" : "This session can't be resumed here", true);
    if (!host?.adapter.capabilities?.open) return toast(`${host?.name ?? "This terminal"} can't open tabs from Orbit`, true);
    try {
      await host.adapter.open({ cwd: s.cwd_missing ? null : s.cwd ?? null, argv, label: M.sessionTitle(s).slice(0, 40) });
      toast(fork ? "Forked in a new tab" : "Resumed in a new tab");
    } catch (e) {
      toast(e.message, true);
    }
  }

  function copyCommand(s) {
    const argv = s && sessionCommand(s, "resume");
    if (!argv) return toast("Nothing to copy for this one", true);
    let text = shellQuote(argv);
    if (s.cwd) text = `cd ${shellQuote([s.cwd])} && ${text}`;
    copyText(text, (x) => screen.write(x));
    toast("Copied the resume command");
  }

  function move(delta) {
    const list = st.focus;
    const order = list === "agents" ? agentOrder().map((a) => a.id) : sessionOrder().map(key);
    if (!order.length) return;
    const at = order.indexOf(st.sel[list]);
    const next = at < 0 ? (delta > 0 ? 0 : order.length - 1) : Math.max(0, Math.min(order.length - 1, at + delta));
    st.sel[list] = order[next];
  }

  function activate() {
    if (st.focus === "agents") return goTo(st.agents.find((a) => a.id === st.sel.agents));
    return openSession(findSession(st.sel.sessions));
  }

  function toggleScope(list) {
    if (!st.here) return;
    st.scope[list] = st.scope[list] === "here" ? "all" : "here";
    st.scroll[list] = 0;
    savePrefs(st);
  }

  function handle(e) {
    if (e.type === "key") return key_(e);
    if (e.type === "move") {
      const hit = hitAt(frame.hits, e.x, e.y);
      if (!sameHit(hit, st.hover)) {
        st.hover = hit;
        draw();
      }
      return;
    }
    if (e.type === "wheel") {
      const list = Object.entries(view.regions).find(([, r]) => e.y >= r.top && e.y < r.top + r.height)?.[0];
      if (list) {
        const r = view.regions[list];
        st.scroll[list] = Math.max(0, Math.min(Math.max(0, r.total - r.height), st.scroll[list] + e.dir * 2));
        // Scrolling by hand lets go of the selection, which would pull it back.
        st.sel[list] = null;
        draw();
      }
      return;
    }
    if (e.type === "click" && e.button === 0) {
      const hit = hitAt(frame.hits, e.x, e.y);
      if (!hit) return;
      if (hit.act === "next") goTo(M.nextWaiting(st.agents, st.agents.find((a) => a.location?.focused)?.id));
      if (hit.act === "collapse") {
        st.collapsed[hit.list] = !st.collapsed[hit.list];
        savePrefs(st);
      }
      if (hit.act === "scope") {
        st.scope[hit.list] = hit.value;
        st.scroll[hit.list] = 0;
        savePrefs(st);
      }
      if (hit.act === "agent") {
        st.focus = "agents";
        st.sel.agents = hit.id;
        goTo(st.agents.find((a) => a.id === hit.id));
      }
      if (hit.act === "session") {
        st.focus = "sessions";
        st.sel.sessions = st.sel.sessions === hit.id ? null : hit.id;
      }
      if (hit.act === "open") openSession(findSession(hit.id));
      if (hit.act === "fork") openSession(findSession(hit.id), true);
      if (hit.act === "copy") copyCommand(findSession(hit.id));
      draw();
    }
  }

  function key_(e) {
    const k = e.name;
    if (k === "focusin" || k === "focusout") {
      st.active = k === "focusin";
      if (!st.active) st.hover = null;
      return draw();
    }
    if (k === "ctrl-c") return screen.quit(0);
    if (st.searching) {
      if (k === "escape") {
        st.searching = false;
        st.query = "";
      } else if (k === "enter") st.searching = false;
      else if (k === "backspace") st.query = st.query.slice(0, -1);
      else if (k === "ctrl-u") st.query = "";
      else if (e.char) st.query += e.char;
      else if (k === "up" || k === "down") {
        st.searching = false;
        move(k === "down" ? 1 : -1);
      }
      st.sel.sessions = null;
      st.scroll.sessions = 0;
      return draw();
    }
    if (st.help) {
      if (k === "escape" || k === "?" || k === "q") st.help = false;
      return draw();
    }
    switch (k) {
      case "q":
        return screen.quit(0);
      case "up":
      case "k":
        move(-1);
        break;
      case "down":
      case "j":
        move(1);
        break;
      case "pageup":
        move(-5);
        break;
      case "pagedown":
        move(5);
        break;
      case "tab":
      case "backtab":
      case "left":
      case "right":
        st.focus = st.focus === "agents" ? "sessions" : "agents";
        if (st.collapsed[st.focus]) st.collapsed[st.focus] = false;
        break;
      case "enter":
        activate();
        break;
      case "f":
        if (st.focus === "sessions") openSession(findSession(st.sel.sessions), true);
        break;
      case "c":
        if (st.focus === "sessions") copyCommand(findSession(st.sel.sessions));
        break;
      case "a":
        toggleScope(st.focus);
        break;
      case "/":
        st.focus = "sessions";
        st.collapsed.sessions = false;
        st.searching = true;
        break;
      case "n":
        goTo(M.nextWaiting(st.agents, st.agents.find((a) => a.location?.focused)?.id));
        break;
      case "r":
        indexSessions();
        break;
      case "?":
        st.help = true;
        break;
      case "escape":
        st.query = "";
        st.sel[st.focus] = null;
        break;
      default:
        return;
    }
    draw();
  }

  draw();
}
