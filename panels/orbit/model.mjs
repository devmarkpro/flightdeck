// Orbit's logic without the terminal: which agents and sessions to show, in
// what order, and what each card says. The rules match Herdr's Orbit
// (hosts/herdr/mods/agent-dock/model.js and agent-sessions/recent.js), so the
// two read the same.

import { harnessById, sessionCommand } from "../../core/harnesses/index.mjs";

export const SECTIONS = [
  { key: "blocked", label: "Needs you" },
  { key: "done", label: "Done" },
  { key: "working", label: "Working" },
  { key: "other", label: "Unclear" },
  { key: "idle", label: "Idle" },
];

// An error is something to look at, so it waits with the agents that need you.
export function statusOf(agent) {
  const s = agent?.state;
  if (s === "blocked" || s === "error") return "blocked";
  if (s === "done" || s === "working" || s === "idle") return s;
  return "other";
}

const placeKey = (a) => [a.location?.session_label ?? "", a.location?.window_label ?? "", a.location?.block_id ?? a.id].join("\u0000");

// Agents grouped for the list. "here" keeps the agents in this session, plus
// any that need you from anywhere, so nothing waiting is hidden.
export function planAgents(agents, { scope = "all", here = null } = {}) {
  const inScope = (a) => scope !== "here" || !here || a.location?.session_id === here.session_id || statusOf(a) === "blocked";
  const shown = agents.filter(inScope);
  const groups = SECTIONS.map((s) => ({ ...s, members: shown.filter((a) => statusOf(a) === s.key) })).filter((g) => g.members.length);
  for (const g of groups) {
    // The longest wait first among those that need you. Elsewhere place
    // order, which keeps rows still while agents change state.
    if (g.key === "blocked") g.members.sort((x, y) => (x.updated_at ?? Infinity) - (y.updated_at ?? Infinity));
    else g.members.sort((x, y) => placeKey(x).localeCompare(placeKey(y)));
  }
  return { groups, order: groups.flatMap((g) => g.members), hidden: agents.length - shown.length };
}

// Agents write their status in Markdown. A terminal line can't show
// emphasis, so keep the words and drop the marks.
export function plainText(text) {
  return String(text ?? "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/(^|[^\w*])[*_](\S(?:.*?\S)?)[*_](?![\w*])/g, "$1$2")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/^#+\s+/, "")
    .replace(/\s+/g, " ")
    .trim();
}

// What the card's second line says: what it waits on, what it's doing, or
// what it said last. Never a guess.
export function agentLine(a) {
  const status = statusOf(a);
  const message = plainText(a.message) || null;
  if (status === "blocked") return { tone: "blocked", text: a.activity?.waiting ?? message ?? (a.state === "error" ? "Something went wrong" : "Waiting for you") };
  if (status === "working") {
    const tool = a.activity?.tool;
    return { tone: "working", text: tool ?? message ?? "Thinking" };
  }
  return { tone: status, text: message ?? a.title ?? "" };
}

export function agentName(a) {
  const h = a.harness ? harnessById(a.harness) : null;
  return h?.short ?? a.app ?? "Agent";
}

export function agentFolder(a) {
  return a.cwd ? basename(a.cwd) : a.location?.session_label ?? "";
}

// ---------------------------------------------------------------- sessions

export const normPath = (p) => String(p ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
export const basename = (p) => normPath(p).split("/").filter(Boolean).pop() ?? "";

// A folder counts with everything under it. A home folder, anything above it
// and a drive's root count only as themselves: a session opened there would
// otherwise claim every project.
export function inFolder(cwd, folder, { home = null, windows = false } = {}) {
  const fold = (p) => (windows ? normPath(p).toLowerCase() : normPath(p));
  const at = fold(cwd);
  const root = fold(folder);
  if (!at || !root) return false;
  if (at === root) return true;
  const broad = root === "" || /^[a-z]:$/i.test(root) || `${fold(home)}/`.startsWith(`${root}/`);
  return !broad && at.startsWith(`${root}/`);
}

// Newest first, without subagents and backup-only rows: a row here is
// something to go back to on this machine.
export function recentSessions(sessions, { scope = "all", here = null, home = null, query = "" } = {}) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const folders = here?.folders ?? [];
  return sessions
    .filter((s) => !s.parent && !s.backup_only)
    .filter((s) => scope !== "here" || !here || folders.some((f) => inFolder(s.cwd, f, { home })))
    .filter((s) => {
      if (!words.length) return true;
      const hay = [s.title, s.prompt, s.last_prompt, s.cwd, s.model, s.branch, s.id, harnessById(s.harness)?.name].filter(Boolean).join(" ").toLowerCase();
      return words.every((w) => hay.includes(w));
    })
    .sort((a, b) => (b.updated ?? 0) - (a.updated ?? 0));
}

// The agent running a session right now, if any: opening that session means
// going to it rather than starting a second copy.
export function liveAgentFor(session, agents) {
  return agents.find((a) => a.session_id === session.id && (!a.harness || a.harness === session.harness)) ?? null;
}

export function sessionTitle(s) {
  return s.title || s.prompt || s.id;
}

export function canResume(s) {
  return !s.backup_only && Boolean(sessionCommand(s, "resume"));
}

export function canFork(s) {
  return !s.backup_only && Boolean(sessionCommand(s, "fork"));
}

// ---------------------------------------------------------------- formatting

export function ageLabel(ms, now = Date.now()) {
  if (!Number.isFinite(ms)) return "";
  const minutes = Math.floor(Math.max(0, now - ms) / 60000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

export function formatTokens(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v <= 0) return "";
  if (v >= 1e6) return `${(v / 1e6).toFixed(1).replace(/\.0$/, "")}M`;
  if (v >= 1000) return `${Math.round(v / 1000)}k`;
  return String(Math.round(v));
}

// The waiting agents, longest wait first, and the one after `current`.
export function nextWaiting(agents, current = null) {
  const queue = agents.filter((a) => statusOf(a) === "blocked").sort((x, y) => (x.updated_at ?? Infinity) - (y.updated_at ?? Infinity));
  const done = agents.filter((a) => a.state === "done").sort((x, y) => (y.updated_at ?? 0) - (x.updated_at ?? 0));
  const list = queue.length ? queue : done;
  if (!list.length) return null;
  const at = list.findIndex((a) => a.id === current);
  return list[(at + 1) % list.length];
}
