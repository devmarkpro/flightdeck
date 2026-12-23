// Pure logic for the agent dock: no Herdr or GPUI imports, so node can test it.

const RANK = { blocked: 4, done: 3, working: 2, idle: 1 };
const urgency = (status) => RANK[status] ?? 0;

// Herdr's own words and order, so the dock reads like the pulse bar and Studio's list.
// An unrecognized status gets its own group rather than passing as idle.
export const SECTIONS = [
  { key: "blocked", label: "Needs you" },
  { key: "done", label: "Done" },
  { key: "working", label: "Working" },
  { key: "other", label: "Unclear" },
  { key: "idle", label: "Idle" },
];
const sectionKey = (status) => (status in RANK ? status : "other");

export const DOCK_WIDTH = 312;
export const RAIL_WIDTH = 52;
export const expanded = (width) => typeof width === "number" && width >= 160;

export function findNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

// The same leading-marker rules as Herdr's own agent list: drop spinners, "[ ! ]" and emoji
// status prefixes that agents put in terminal titles.
const cleanTitle = (raw) =>
  String(raw ?? "")
    .replace(
      /^(?:\[ [!.] \] |[✋⏳]\uFE0F?(?=\s)|(?!(?:\p{Emoji}\uFE0F|[#*]\u20E3))[^\p{L}\p{N}\p{Ps}\p{Pi}\p{Emoji_Presentation}])+/u,
      "",
    )
    .trim();

// Checked on the raw title with only leading markers dropped: cleaning it would strip "~/" too.
const looksLikePath = (raw) => /^[~/]|^[A-Za-z]:\\/.test(String(raw ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));

// A live title the agent set beats the session's stored title, which beats a tab the person
// named. A bare path, the program's own name or a numbered tab says nothing, so skip those.
export function agentTitle(agent, { tab = null, pane = null, telemetry = null } = {}) {
  const raw = agent?.title || pane?.title;
  const live = cleanTitle(raw);
  const program = agent?.program?.name ?? "Agent";
  const key = String(agent?.program?.key ?? "").toLowerCase();
  if (live && live !== agent?.address && live !== program && live.toLowerCase() !== key && !looksLikePath(raw)) {
    return live;
  }
  if (telemetry?.session_title) return telemetry.session_title;
  if (agent?.pane_name) return agent.pane_name;
  if (tab?.named && tab.name && !/^\d+$/.test(tab.name)) return tab.name;
  return program;
}

export function ageLabel(ms) {
  if (!Number.isFinite(ms) || ms < 0) return "";
  const minutes = Math.floor(ms / 60000);
  if (minutes < 1) return "<1m";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

// "Claude Example 1.0 (1M context)" and "provider/demo-pro" are too long for a card line.
export function shortModel(model) {
  return String(model ?? "")
    .replace(/\s*\([^)]*\)\s*$/, "")
    .replace(/^claude\s+/i, "")
    .replace(/^[\w.-]+\//, "")
    .trim();
}

export function formatTokens(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v < 0) return "";
  if (v >= 1e6) return `${(v / 1e6).toFixed(2).replace(/\.?0+$/, "")}M`;
  if (v >= 1000) return `${Math.round(v / 1000)}k`;
  return String(Math.round(v));
}

export function formatUsd(usd) {
  const v = Number(usd);
  if (!Number.isFinite(v) || v <= 0) return "";
  return v >= 100 ? `$${Math.round(v)}` : `$${v.toFixed(2)}`;
}

// What the agent is doing right now, from the hook-fed runtime (Claude Code, Codex,
// Antigravity) or OpenCode's plugin, both merged into dev-pulse's shared telemetry.
// Returns null when nothing is reported, never a guess.
export function activityOf(agent, telemetry) {
  const runtime = telemetry?.runtime ?? null;
  const opencode = telemetry?.opencode ?? null;
  const blocker = runtime?.blocker?.label ?? opencode?.blocker?.label ?? null;
  // The hook-fed runtime always reports a count, often 0, so OpenCode's own count can be the real one.
  const subagents = Math.max(Number(runtime?.subagents) || 0, Number(opencode?.internal_subagents) || 0);

  if (agent?.status === "blocked") {
    return { tone: "blocked", tool: null, text: blocker ?? "Waiting for you", subagents };
  }
  if (agent?.status === "working") {
    const label = runtime?.tool?.label ?? null;
    if (label) {
      const split = label.indexOf(": ");
      const tool = split > 0 ? label.slice(0, split) : label;
      const text = split > 0 ? label.slice(split + 2) : "";
      return { tone: "working", tool, text, subagents };
    }
    return { tone: "working", tool: null, text: "Thinking", subagents };
  }
  if (runtime?.last_error?.label) {
    return { tone: "blocked", tool: null, text: `Turn failed: ${runtime.last_error.label}`, subagents: 0 };
  }
  return null;
}

// Live helper terminals (`terminals()[].parent`) under each agent, as a flat tree with the
// connector each row draws. A helper's status is its own agent report when it has one.
export function helperTree(terminals, statusByAddress) {
  const families = new Map();
  for (const t of terminals ?? []) {
    if (!t?.parent || t.state !== "live") continue;
    if (!families.has(t.parent)) families.set(t.parent, []);
    families.get(t.parent).push(t);
  }
  const walk = (parent, lead, seen) => {
    const members = (families.get(parent) ?? []).filter((t) => !seen.has(t.address));
    return members.flatMap((t, i) => {
      const last = i === members.length - 1;
      const reported = statusByAddress.get(t.address);
      const status =
        reported ?? (t.status === "error" ? "blocked" : t.status === "done" ? "idle" : t.status ?? "idle");
      const next = new Set(seen).add(t.address);
      return [{ terminal: t, status, lines: [...lead, last ? "└" : "├"] }, ...walk(t.address, [...lead, last ? "" : "│"], next)];
    });
  };
  return (address) => walk(address, [], new Set([address]));
}

// The groups a fresh list shows, top to bottom: pinned agents, then one group per status.
function freshGroups(shown, groupKey, byAddress) {
  const groups = ["pinned", ...SECTIONS.map((s) => s.key)].map((key) => ({ key, members: [] }));
  for (const a of shown) groups.find((g) => g.key === groupKey(a)).members.push(a.address);
  // The longest wait first among those that need you; elsewhere space, tab and pane order,
  // which keeps rows still while agents change state.
  const since = (address) => byAddress.get(address).agent.since ?? Infinity;
  const index = (address) => byAddress.get(address).index;
  groups.find((g) => g.key === "blocked").members.sort((x, y) => since(x) - since(y) || index(x) - index(y));
  return groups;
}

// The last groups with gone agents dropped and new ones added at the end of their group.
function keptGroups(frozen, shown, groupKey) {
  const live = new Set(shown.map((a) => a.address));
  const placed = new Set();
  const groups = frozen.map((g) => {
    const members = [];
    for (const address of g.members) {
      if (!live.has(address) || placed.has(address)) continue;
      members.push(address);
      placed.add(address);
    }
    return { key: g.key, members };
  });
  for (const a of shown) {
    if (placed.has(a.address)) continue;
    const key = groupKey(a);
    let group = groups.find((g) => g.key === key);
    if (!group) {
      group = { key, members: [] };
      groups.push(group);
    }
    group.members.push(a.address);
  }
  return groups;
}

// What the dock shows. `scope` "space" keeps only the shown space's agents, except those
// that need you, which always show so nothing waiting is hidden. `frozen` (the last groups,
// passed while the pointer is on the list) keeps every row where it was: badges still
// update, but a finishing agent cannot move the row about to be clicked.
export function plan(agents, { helpersOf = null, scope = "all", space = null, frozen = null } = {}) {
  const byAddress = new Map(agents.map((a, i) => [a.address, { agent: a, index: i }]));
  const helpers = new Map(agents.map((a) => [a.address, helpersOf ? helpersOf(a.address) : []]));
  const nested = new Set([...helpers.values()].flatMap((kids) => kids.map((k) => k.terminal.address)));
  // An agent's family is as urgent as its most urgent helper.
  const familyStatus = (a) =>
    helpers
      .get(a.address)
      .map((k) => (k.status === "done" ? "idle" : k.status))
      .reduce((top, s) => (urgency(s) > urgency(top) ? s : top), a.status);
  const groupKey = (a) => (a.pinned ? "pinned" : sectionKey(familyStatus(a)));

  const top = agents.filter((a) => a.pinned || !nested.has(a.address));
  const shown = top.filter((a) => scope !== "space" || a.space === space || familyStatus(a) === "blocked");
  const groups = (frozen ? keptGroups(frozen, shown, groupKey) : freshGroups(shown, groupKey, byAddress)).filter(
    (g) => g.members.length > 0,
  );
  return {
    groups,
    order: groups.flatMap((g) => g.members),
    helpers,
    familyStatus: new Map(top.map((a) => [a.address, familyStatus(a)])),
    hidden: top.length - shown.length,
  };
}

// Every blocked terminal, helpers included, longest wait first: what "Next" cycles through.
export function waitingQueue(agents, terminals) {
  const listed = new Set(agents.map((a) => a.address));
  const blocked = agents.filter((a) => a.status === "blocked").map((a) => ({ address: a.address, since: a.since }));
  for (const t of terminals ?? []) {
    if (t?.parent && t.state === "live" && t.status === "error" && !listed.has(t.address)) {
      blocked.push({ address: t.address, since: null });
    }
  }
  return blocked.sort((a, b) => (a.since ?? Infinity) - (b.since ?? Infinity)).map((b) => b.address);
}

export function nextInQueue(queue, current) {
  if (!queue.length) return null;
  const at = queue.indexOf(current);
  return queue[(at + 1) % queue.length];
}

// Mouse and palette must advance the same queue. A completion can still
// appear as done in the frame that immediately follows a focus change.
export function attention(agents, terminals, current) {
  const waiting = waitingQueue(agents, terminals);
  const done = agents.filter((a) => a.status === "done").map((a) => a.address);
  const queue = waiting.length ? waiting : done;
  return { target: nextInQueue(queue, current), waiting: waiting.length, count: queue.length };
}

// Agents that finished since the last look. The first look only takes note: an agent that was
// already done when the dock opened is not news.
export function justFinished(before, agents) {
  if (!before) return [];
  return agents.filter((a) => a.status === "done" && before.has(a.address) && before.get(a.address) !== "done").map((a) => a.address);
}
