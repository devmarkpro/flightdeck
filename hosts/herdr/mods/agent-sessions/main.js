import { View, div, image, svg } from "gpui-kit";
import { h_flex, v_flex, Input, InputState, Scrollbar, v_virtual_list } from "gpui-base";
import {
  agents,
  checking,
  closeOverlay,
  exec,
  home,
  knownAgents,
  machines,
  nextCommand,
  openOverlay,
  panes,
  props,
  run,
  shared,
  spaces,
  theme,
  window as win,
  writeTextFile,
} from "herdr";

import { backupView } from "./backup-state.js";
import { dockScope, sessionsDock, setDockScope, toggleSessions } from "./dock.js";
import { HARNESS, HARNESS_ORDER, sessionArgs } from "./harnesses.js";
import { inFolder, normPath, recentSessions, spaceFolders } from "./recent.js";

const PERIODS = [
  { key: "24h", label: "24h", ms: 864e5 },
  { key: "7d", label: "7d", ms: 7 * 864e5 },
  { key: "30d", label: "30d", ms: 30 * 864e5 },
  { key: "all", label: "All", ms: null },
];
const GROUPS = { none: "No grouping", project: "By project", machine: "By machine", harness: "By harness" };
const SORTS = { recent: "Recent", tokens: "Tokens", turns: "Turns" };
// Where the view can live; each copy offers the other two and hands over
// its filters, search and selection.
const MODES = [
  { key: "quick", label: "Quick look", tip: "A popup over everything; Esc closes it" },
  { key: "side", label: "Beside", tip: "A pane beside the current terminal" },
  { key: "tab", label: "Tab", tip: "A tab of its own" },
];
const ROW_H = 54;
const GROUP_H = 28;
const CHART_DAYS = 14;
// Indexing is a scan of every transcript on every machine: often enough to
// keep a pane left open current, rarely enough that it never shows on CPU.
const REFRESH_MS = 90_000;
// A failed load leaves the list empty, so it tries again much sooner.
const RETRY_MS = 15_000;
// Local sessions come back without waiting on the backup folder, which can
// block for minutes on a synced drive. The full view reads it in a second pass.
const LOCAL_ONLY = ["--backup-later"];
// Use the same link on every machine, independent of the checkout location.
const INDEXER = ".local/share/herdr-sessions/sessions.mjs";
// Finds node the way a login shell would, since a remote core's environment
// may not have run nvm, fnm, volta or Homebrew's shellenv. $1 is a fallback
// indexer path: this computer's copy as seen from WSL. Remaining arguments are
// passed through to the indexer.
const UNIX_RUNNER = `f="$1"; [ $# -gt 0 ] && shift
s="$HOME/${INDEXER}"
[ -f "$s" ] || s="$f"
if [ -z "$s" ] || [ ! -f "$s" ]; then printf '{"error":"no-indexer"}\\n'; exit 0; fi
n=$(command -v node 2>/dev/null)
if [ -z "$n" ]; then
  for c in "$HOME"/.nvm/versions/node/*/bin/node "$HOME"/.volta/bin/node "$HOME"/.local/share/fnm/aliases/default/bin/node \\
    "$HOME"/.local/share/mise/shims/node "$HOME"/.asdf/shims/node "$HOME"/.local/bin/node /opt/homebrew/bin/node /usr/local/bin/node /usr/bin/node; do
    [ -x "$c" ] && n="$c"
  done
fi
[ -n "$n" ] || { printf '{"error":"no-node"}\\n'; exit 0; }
exec "$n" "$s" "$@"`;

function own(el) {
  return el
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_mouse_down("right", (_e, cx) => cx.stop_propagation());
}

function withAlpha(hex, a2) {
  const raw = String(hex ?? "").trim();
  if (/^#[0-9a-fA-F]{6}$/.test(raw)) return `${raw}${a2}`;
  if (/^#[0-9a-fA-F]{8}$/.test(raw)) return `${raw.slice(0, 7)}${a2}`;
  return raw || "#00000000";
}

function fmtTokens(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v <= 0) return "0";
  if (v >= 1e9) return `${(v / 1e9).toFixed(v >= 1e10 ? 0 : 1).replace(/\.0$/, "")}B`;
  if (v >= 1e6) return `${(v / 1e6).toFixed(v >= 1e7 ? 0 : 1).replace(/\.0$/, "")}M`;
  if (v >= 1e3) return `${Math.round(v / 1e3)}k`;
  return String(Math.round(v));
}

function fmtCost(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v <= 0) return null;
  return v >= 100 ? `$${Math.round(v)}` : `$${v.toFixed(2)}`;
}

function ago(ms) {
  if (!ms) return "";
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)}d`;
  const d = new Date(ms);
  return `${d.toLocaleString("en", { month: "short" })} ${d.getDate()}`;
}

function span(ms) {
  if (!ms || ms < 0) return "";
  if (ms < 60000) return "<1m";
  const m = Math.round(ms / 60000);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h ${m % 60}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

function when(ms) {
  if (!ms) return "";
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function dayKey(ms) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function samePath(a, b, windows) {
  const x = normPath(a);
  const y = normPath(b);
  return windows ? x.toLowerCase() === y.toLowerCase() : x === y;
}

function baseName(p) {
  return normPath(p).split("/").pop() || p || "";
}

function shortPath(p, homeDir) {
  const n = normPath(p);
  const h = normPath(homeDir);
  if (h && (n === h || n.toLowerCase().startsWith(`${h.toLowerCase()}/`))) return `~${n.slice(h.length)}`;
  return n;
}

function shQuote(s) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

function psQuote(s) {
  return `'${String(s).replace(/'/g, "''")}'`;
}

// A Windows path as WSL mounts it, so a WSL machine without its own clone can
// still run this computer's indexer.
function wslMountPath(p) {
  const m = String(p ?? "").match(/^([A-Za-z]):[\\/](.*)$/);
  return m ? `/mnt/${m[1].toLowerCase()}/${m[2].replace(/\\/g, "/")}` : "";
}

function machineLabel(info, key) {
  if (String(key ?? "").startsWith("backup:")) return `${info?.label || String(key).slice(7)} (backup)`;
  if (!info) return key === "local" ? "This computer" : key;
  if (info.os === "wsl") return `WSL · ${info.wsl_distro || key}`;
  if (info.os === "windows") return key === "local" ? "Windows" : `Windows · ${key}`;
  if (info.os === "macos") return key === "local" ? "macOS" : `macOS · ${key}`;
  return key === "local" ? "Linux" : `Linux · ${key}`;
}

function machineGlyph(info) {
  return { wsl: "🐧", windows: "⊞", macos: "", linux: "🐧" }[info?.os] ?? "▣";
}

export default class AgentSessions extends View {
  init(_props, cx) {
    this.overlay = props()?.overlay ?? null;
    // Orbit and Flightdeck keep a short copy on screen, next to any full one.
    this.dock = props()?.part === "dock";
    this.hoveredRow = null;
    this.height = null;
    this.byMachine = new Map(); // key -> { name, status, data, error, at }
    this.backup = null;
    this.relayedAt = new Map();
    this._allCache = null;
    this._allStamp = null;
    this.harnessFilter = new Set();
    this.machineFilter = "all";
    this.period = "all";
    this.group = "none";
    this.sort = "recent";
    this.showChildren = false;
    this.showBackup = true;
    this.showStats = false;
    this.filtersOpen = false;
    this.backupOpen = false;
    this.width = 1040;
    this.destination = InputState.new({ placeholder: "~/Sync/agent-history or an absolute path" });
    // Approval for searchable text belongs to one destination, not every
    // new folder a person might type into the field later.
    this.destination.on("change", (_event, cx) => {
      this.confirmText = false;
      if (this.destination.value().trim() !== this.backup?.dir) this.modeChoice = "counts";
      this.message = null;
      cx.notify();
    });
    this.parentFilter = null;
    this.selected = null;
    this.collapsed = new Set();
    this.query = "";
    this.copied = null;
    this.busy = false;
    this.knownRun = new Map();
    this.handle = cx.focus_handle();
    const st = props()?.state ?? null;
    if (st && typeof st === "object") this.restore(st);
    this.input = InputState.new({ placeholder: "Search title, prompt, folder, branch, model, id…", value: this.query });
    this.input.on("change", (_e, cx) => {
      this.query = this.input.value();
      this.selected = null;
      cx.notify();
    });
    // Enter opens what is selected; with nothing selected it picks the
    // first match, so search, Enter, Enter resumes.
    this.input.on("submit", (_e, cx) => {
      const sel = this.selectedSession();
      if (sel) {
        if (!sel.backup_only) this.open(sel, "resume", cx);
      } else this.move(1, cx);
    });
    if (checking()) return;
    cx.spawn(async (cx) => {
      for (;;) {
        if (!this.byMachine.size || win()?.visible !== false) await this.refreshAll(cx);
        await cx.sleep(this.byMachine.get("local")?.status === "error" ? RETRY_MS : REFRESH_MS);
      }
    });
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        // Commands reach every shown copy; all but these belong to the full view.
        if (this.dock) {
          if (c === "focus") this.handle.focus();
          else if (c === "scope") setDockScope(dockScope() === "space" ? "all" : "space");
          else if (c === "minimize") toggleSessions(this);
          cx.notify();
          continue;
        }
        // Bindable in keys.json as agent-sessions.<command>.
        if (c === "focus") this.input.focus();
        else if (c === "refresh") this.refreshAll(cx);
        else if (c === "next") this.move(1, cx);
        else if (c === "prev") this.move(-1, cx);
        else if (c === "resume" && this.selectedSession()) this.open(this.selectedSession(), "resume", cx);
        else if (c === "fork" && this.selectedSession()) this.open(this.selectedSession(), "fork", cx);
        else if (c === "copy" && this.selectedSession()) {
          const s = this.selectedSession();
          this.copy(this.resumeCommand(s) ?? this.contextText(s), "cmd", cx);
        } else if (c === "backup") this.toggleBackup();
        else if (c === "stats") this.showStats = !this.showStats;
        else if (c.startsWith("mode-")) this.switchMode(c.slice(5));
        cx.notify();
      }
    });
  }

  // ------------------------------------------------------------ modes

  snapshot() {
    return {
      harness: [...this.harnessFilter],
      machine: this.machineFilter,
      period: this.period,
      group: this.group,
      sort: this.sort,
      children: this.showChildren,
      backup: this.showBackup,
      stats: this.showStats,
      filtersOpen: this.filtersOpen,
      query: this.query,
      selected: this.selected,
    };
  }

  restore(st) {
    if (Array.isArray(st.harness)) this.harnessFilter = new Set(st.harness.filter((h) => HARNESS[h]));
    if (typeof st.machine === "string") this.machineFilter = st.machine;
    if (PERIODS.some((p) => p.key === st.period)) this.period = st.period;
    if (GROUPS[st.group]) this.group = st.group;
    if (SORTS[st.sort]) this.sort = st.sort;
    this.showChildren = Boolean(st.children);
    this.filtersOpen = Boolean(st.filtersOpen);
    if (typeof st.backup === "boolean") this.showBackup = st.backup;
    if (typeof st.stats === "boolean") this.showStats = st.stats;
    if (typeof st.query === "string") this.query = st.query;
    if (typeof st.selected === "string") this.selected = st.selected;
  }

  // A mod pane is not told its own id; clicking it focuses it, so the
  // focused one is this copy whenever one of its buttons was pressed.
  ownPane() {
    const mine = panes().filter((p) => p.mod === "agent-sessions");
    return mine.find((p) => p.focused) ?? (mine.length === 1 ? mine[0] : null);
  }

  mode() {
    if (this.overlay) return "quick";
    const pane = this.ownPane();
    if (!pane) return "side";
    return panes().filter((p) => p.tab === pane.tab).length > 1 ? "side" : "tab";
  }

  switchMode(to) {
    const from = this.mode();
    if (to === from) return;
    const state = this.snapshot();
    const pane = this.overlay ? null : this.ownPane();
    const leave = () => {
      if (this.overlay) closeOverlay(this.overlay);
      else if (pane) run("pane.close", { pane: pane.pane });
    };
    if (to === "quick") {
      openOverlay({ mod: "agent-sessions", kind: "dialog", width: 1040, height: 760, props: { state } });
      leave();
    } else if (to === "tab") {
      run("tab.new", { name: "Sessions", mod: "agent-sessions", props: { state } });
      leave();
    } else {
      // Beside the terminal the person was in: leave first, so the split
      // lands on the pane that gets the focus back, not on this one.
      leave();
      run("pane.split", { direction: "right", mod: "agent-sessions", props: { state } });
    }
  }

  renderModes(t) {
    const current = this.mode();
    return h_flex()
      .gap(2)
      .p(2)
      .rounded(7)
      .bg(t.chrome ?? t.surface)
      .border_1()
      .border_color(t.border)
      .children(
        MODES.map((m) => {
          const sel = m.key === current;
          return own(
            h_flex()
              .id(`mode-${m.key}`)
              .h(22)
              .px(8)
              .items_center()
              .rounded(5)
              .text_size(11)
              .tooltip(sel ? `Showing as: ${m.label}` : `Move to: ${m.tip}`)
              .when(sel, (el) => el.bg(t.selected).text_color(t.foreground).font_medium())
              .when(!sel, (el) =>
                el
                  .text_color(t.dim)
                  .cursor_pointer()
                  .hover((x) => x.bg(t.hover).text_color(t.foreground))
                  .on_click(() => this.switchMode(m.key)),
              )
              .child(m.label),
          );
        }),
      );
  }

  // ------------------------------------------------------------ data

  async refreshAll(cx) {
    if (this.busy || this.saving) return;
    this.busy = true;
    cx.notify();
    try {
      // This computer first: its answer names the indexer's real path, which
      // WSL machines without their own clone fall back to.
      // The first load lists this computer's sessions before anything slow.
      if (this.dock || !this.byMachine.get("local")?.data) await this.refreshMachine(null, cx, "", LOCAL_ONLY);
      if (!this.dock) await this.refreshMachine(null, cx, "", ["--read-archive"]);
      const fallback = wslMountPath(this.byMachine.get("local")?.data?.script ?? "");
      const others = machines().filter((m) => m.name && m.layout !== "unavailable");
      await Promise.all(others.map((m) => this.refreshMachine(m.name, cx, fallback, LOCAL_ONLY)));
      for (const key of [...this.byMachine.keys()]) {
        if (key !== "local" && !others.some((m) => m.name === key)) this.byMachine.delete(key);
      }
      if (!this.dock) await this.relayAll();
    } finally {
      this.busy = false;
      cx.notify();
    }
  }

  runIndexer(name, fallback, extra) {
    const winLocal = !name && win()?.platform === "windows";
    return winLocal
      ? exec("node", [`${home()}\\${INDEXER.replace(/\//g, "\\")}`, ...extra], { timeout: 60000 })
      : exec("sh", ["-c", UNIX_RUNNER, "sh", fallback, ...extra], { on: name, timeout: 60000 });
  }

  async refreshMachine(name, cx, fallback = "", extra = []) {
    const key = name ?? "local";
    const prev = this.byMachine.get(key);
    this.byMachine.set(key, { ...(prev ?? {}), name, status: "loading" });
    cx.notify();
    try {
      const res = await this.runIndexer(name, fallback, extra);
      let data = null;
      try {
        data = JSON.parse(String(res.stdout ?? "").trim() || "null");
      } catch {}
      if (!data) throw new Error(String(res.stderr || `exit ${res.code}`).trim().split("\n").pop() || "no output");
      if (data.error === "no-indexer") throw new Error("run node install.mjs --index-only --apply on this machine");
      if (data.error === "no-node") throw new Error("node not found: install node 22.5+ on this machine");
      if (!name) {
        this.backup = data.archive ?? null;
        this.backupState = data.backup;
      }
      this.byMachine.set(key, { name, status: "ok", data, error: null, at: Date.now() });
    } catch (e) {
      if (!name) this.backupState = { state: "error", error: "Local index unavailable" };
      const msg = String(e?.message ?? e);
      this.byMachine.set(key, {
        name,
        status: "error",
        data: prev?.data ?? null,
        error: /ENOENT|cannot find|not recognized/i.test(msg) && !name
          ? "install Node and link the indexer on this machine"
          : msg.slice(0, 200),
        at: Date.now(),
      });
    }
    // A task may run far longer than a render, so the new data is indexed here.
    if (this.dock) this.allSessions();
    else this.view();
    cx.notify();
  }

  // Both ends must agree to relay. A disconnected mount is not consent.
  async relayAll() {
    const dir = this.backup?.dir;
    const relayDir = this.backup?.relay_dir;
    if (!dir || !relayDir) return;
    const sep = win()?.platform === "windows" ? "\\" : "/";
    for (const [key, m] of this.byMachine) {
      if (key === "local") continue;
      if (m.status !== "ok" || !m.data) continue;
      if (m.data.archive || !this.backupState?.relay || !m.data.backup?.allowRelay) continue;
      if (m.data.generated_at === this.relayedAt.get(key)) continue;
      try {
        const file = relayDir + sep + "relay-" + key.replace(/[^A-Za-z0-9_-]/g, "_") + "-" + Date.now() + ".json";
        await writeTextFile(file, JSON.stringify(m.data), null);
        const res = await this.runIndexer(null, "", ["--relay", file]);
        let result = null;
        try {
          result = JSON.parse(String(res.stdout ?? "").trim() || "null");
        } catch {}
        if (!result?.relay) {
          result = { relay: { error: String(res.stderr || `exit ${res.code}`).trim().split("\n").pop() || "no output" } };
        }
        m.relay = { at: Date.now(), result };
        const rr = result.relay;
        if (!rr.error && !rr.skipped) this.relayedAt.set(key, m.data.generated_at);
      } catch (e) {
        m.relay = { at: Date.now(), result: { relay: { error: String(e?.message ?? e).slice(0, 200) } } };
      }
    }
  }

  allSessions() {
    const machinesUp = [...this.byMachine.values()];
    const stamp = `${machinesUp.map((m) => m.at ?? "").join(",")}|${this.backup?.read?.sessions?.length ?? ""}|${this.backup?.dir ?? ""}`;
    if (this._allCache && this._allStamp === stamp) return this._allCache;
    const out = [];
    for (const [key, m] of this.byMachine) {
      const info = m.data?.machine ?? null;
      for (const s of m.data?.sessions ?? []) {
        if (!Object.hasOwn(HARNESS, s.harness)) continue;
        out.push({
          ...s,
          mid: info?.id,
          machine: m.name,
          mkey: key,
          minfo: info,
          key: `${key}|${s.harness}|${s.id}`,
        });
      }
    }
    const backup = this.backup?.read;
    if (!backup) {
      this._allCache = out;
      this._allStamp = stamp;
      return out;
    }
    const byMid = new Map();
    for (const [key, m] of this.byMachine) {
      const id = m.data?.machine?.id;
      if (id) byMid.set(id, key);
    }
    const liveKeys = new Map(out.map((s) => [`${s.mid ?? ""}|${s.harness}|${s.id}`, s]));
    const bmach = new Map((backup.machines ?? []).map((x) => [x.id, x]));
    for (const r of backup.sessions ?? []) {
      if (!Object.hasOwn(HARNESS, r.harness)) continue;
      const k = `${r.machine_id}|${r.harness}|${r.id}`;
      const s = liveKeys.get(k);
      if (s) {
        s.backup = { at: r.backup_at, first: r.backup_first_at };
        for (const f of ["title", "prompt", "last_prompt", "model", "effort", "branch", "cwd"]) {
          if (s[f] == null && r[f] != null) s[f] = r[f];
        }
        continue;
      }
      const mkey = byMid.get(r.machine_id);
      const m = mkey ? this.byMachine.get(mkey) : null;
      const reachable = Boolean(m?.data);
      const gone = Boolean(r.gone_at) || (reachable && !m.data.truncated);
      out.push({
        ...r,
        machine: reachable ? m.name : undefined,
        mkey: mkey ?? `backup:${r.machine_id}`,
        minfo: reachable ? m.data.machine : { ...(bmach.get(r.machine_id) ?? {}), backup: true },
        key: `${mkey ?? "backup:" + r.machine_id}|${r.harness}|${r.id}`,
        backup: { at: r.backup_at, first: r.backup_first_at, gone_at: r.gone_at },
        backup_only: true,
        reachable,
        gone,
      });
    }
    this._allCache = out;
    this._allStamp = stamp;
    return out;
  }

  // Herdr stops a render that runs past about 60 ms, and this view re-renders on every
  // agent update. So what only changes with the data is worked out once per refresh here,
  // and what only changes with the filters once per change in view(), not on each render.
  index() {
    const all = this.allSessions();
    if (this._index?.all === all) return this._index;
    const byKey = new Map();
    const harness = new Map();
    const machine = new Map();
    const info = new Map();
    const backupMachines = new Set();
    for (const s of all) {
      byKey.set(s.key, s);
      harness.set(s.harness, (harness.get(s.harness) ?? 0) + 1);
      machine.set(s.mkey, (machine.get(s.mkey) ?? 0) + 1);
      if (!info.has(s.mkey)) info.set(s.mkey, s.minfo);
      if (s.backup_only) backupMachines.add(s.mkey);
    }
    this._index = { all, byKey, harness, machine, info, backupMachines };
    return this._index;
  }

  view() {
    const index = this.index();
    const period = PERIODS.find((p) => p.key === this.period);
    const stamp = JSON.stringify([
      this.period,
      // A period's cutoff moves with the clock, so its list is redone once a minute.
      period?.ms ? Math.floor(Date.now() / 60000) : 0,
      dayKey(Date.now()),
      this.query,
      [...this.harnessFilter].sort(),
      this.machineFilter,
      this.showBackup,
      this.showChildren,
      this.parentFilter?.key ?? null,
      this.sort,
      this.group,
      [...this.collapsed].sort(),
      this.showStats,
    ]);
    if (this._view?.index === index && this._view.stamp === stamp) return this._view;
    const list = this.visibleSessions();
    const rows = this.rows(list);
    this._view = {
      index,
      stamp,
      rows,
      heights: rows.map((r) => (r.kind === "g" ? GROUP_H : ROW_H)),
      keys: new Set(rows.filter((r) => r.kind === "s").map((r) => r.s.key)),
      stats: this.showStats ? this.statsOf(list) : null,
    };
    return this._view;
  }

  // Session ids of agents running in Herdr right now, from the sidecars
  // dev-pulse publishes (status lines, hooks and the OpenCode plugin).
  liveIndex() {
    const map = new Map();
    const byAddress = shared("herdr.telemetry")?.byAddress ?? {};
    const status = new Map(agents().map((a) => [a.address, a]));
    for (const [addr, e] of Object.entries(byAddress)) {
      if (!e?.session_id || !e?.kind) continue;
      const slash = addr.lastIndexOf("/");
      const mkey = slash > 0 ? addr.slice(0, slash) : "local";
      map.set(`${mkey}|${e.kind}|${e.session_id}`, { address: addr, agent: status.get(addr) ?? null });
    }
    return map;
  }

  // ------------------------------------------------------------ the short list

  // Only sessions whose agent is still listed: telemetry can outlive the terminal.
  runningSessions() {
    return new Map([...this.liveIndex()].filter(([, l]) => l.agent));
  }

  dockSessions(scope, live) {
    const all = this.allSessions();
    const space = scope === "space" ? spaces().find((sp) => sp.active) ?? null : null;
    const machine = space?.machine ?? null;
    const info = this.byMachine.get(machine ?? "local")?.data?.machine ?? null;
    const folders = space ? spaceFolders(space, panes(), info?.home) : [];
    const running = space ? [...live].filter(([, l]) => l.agent.space === space.id).map(([key]) => key) : [];
    const stamp = JSON.stringify([scope, space?.id ?? null, folders, running]);
    if (this._dock?.all === all && this._dock.stamp === stamp) return this._dock.list;
    const options = { home: info?.home, windows: info?.os === "windows" };
    const inSpace = new Set(running);
    const here = (s) =>
      inSpace.has(s.key) || ((s.machine ?? null) === machine && folders.some((f) => inFolder(s.cwd, f, options)));
    this._dock = { all, stamp, list: recentSessions(all, scope === "space" ? here : null) };
    return this._dock.list;
  }

  filtered() {
    const period = PERIODS.find((p) => p.key === this.period);
    const cutoff = period?.ms ? Date.now() - period.ms : 0;
    const terms = this.query.toLowerCase().split(/\s+/).filter(Boolean);
    return this.allSessions().filter((s) => {
      if (this.harnessFilter.size && !this.harnessFilter.has(s.harness)) return false;
      if (this.machineFilter !== "all" && s.mkey !== this.machineFilter) return false;
      if (s.backup_only && !this.showBackup) return false;
      if (cutoff && (s.updated ?? 0) < cutoff) return false;
      if (this.parentFilter) {
        if (s.key !== this.parentFilter.key && !(s.parent === this.parentFilter.id && s.mkey === this.parentFilter.mkey)) return false;
      } else if (s.parent && !this.showChildren) return false;
      if (!terms.length) return true;
      // Kept on the session, which lives until the next refresh, so typing only searches.
      s._hay ??= [s.title, s.prompt, s.last_prompt, s.cwd, s.branch, s.model, s.effort, s.id, s.agent, HARNESS[s.harness]?.name, machineLabel(s.minfo, s.mkey)]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return terms.every((t) => s._hay.includes(t));
    });
  }

  visibleSessions() {
    const list = this.filtered();
    const tok = (s) => s.tokens?.total ?? -1;
    if (this.sort === "tokens") list.sort((a, b) => tok(b) - tok(a) || (b.updated ?? 0) - (a.updated ?? 0));
    else if (this.sort === "turns") list.sort((a, b) => (b.turns ?? b.steps ?? 0) - (a.turns ?? a.steps ?? 0));
    else list.sort((a, b) => (b.updated ?? 0) - (a.updated ?? 0));
    return list;
  }

  rows(list) {
    if (this.group === "none") return list.map((s) => ({ kind: "s", s }));
    const groups = new Map();
    for (const s of list) {
      const g =
        this.group === "project" ? `${s.mkey}|${normPath(s.cwd) || "?"}`
        : this.group === "machine" ? s.mkey
        : s.harness;
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push(s);
    }
    const ordered = [...groups.entries()].sort((a, b) => {
      if (this.sort === "tokens") return sumTokens(b[1]) - sumTokens(a[1]);
      return (b[1][0]?.updated ?? 0) - (a[1][0]?.updated ?? 0);
    });
    const out = [];
    for (const [g, items] of ordered) {
      const first = items[0];
      const label =
        this.group === "project" ? `${baseName(first.cwd) || "No folder"}  ·  ${machineLabel(first.minfo, first.mkey)}`
        : this.group === "machine" ? machineLabel(first.minfo, first.mkey)
        : HARNESS[g]?.name ?? g;
      const sub = this.group === "project" ? shortPath(first.cwd, first.minfo?.home) : "";
      out.push({ kind: "g", g, label, sub, count: items.length, tokens: sumTokens(items), harness: this.group === "harness" ? g : null });
      if (!this.collapsed.has(g)) for (const s of items) out.push({ kind: "s", s });
    }
    return out;
  }

  // ------------------------------------------------------------ actions

  selectedSession() {
    return this.selected && this.view().keys.has(this.selected) ? this.index().byKey.get(this.selected) : null;
  }

  move(delta, cx) {
    const list = this.view().rows.filter((r) => r.kind === "s").map((r) => r.s);
    if (!list.length) return;
    const i = list.findIndex((s) => s.key === this.selected);
    const next = i < 0 ? (delta > 0 ? 0 : list.length - 1) : Math.min(list.length - 1, Math.max(0, i + delta));
    this.selected = list[next].key;
    cx.notify();
  }

  async launchArgv(s) {
    const h = HARNESS[s.harness];
    const key = s.mkey;
    let base = [h.bin];
    try {
      if (!this.knownRun.has(key)) this.knownRun.set(key, await knownAgents({ on: s.machine }));
      const k = this.knownRun.get(key).find((a) => {
        const id = String(a.key ?? "").toLowerCase();
        return a.installed && (id === s.harness || (s.harness === "antigravity" && id === "agy") || (s.harness === "claude" && id === "claude-code"));
      });
      // The + menu's own launch line, so wrappers and flags people chose stay.
      if (k?.run?.length) base = [...k.run];
    } catch {}
    return base;
  }

  targetSpace(s) {
    const onMachine = spaces().filter((sp) => (sp.machine ?? null) === (s.machine ?? null));
    const windows = s.minfo?.os === "windows";
    return (
      onMachine.find((sp) => s.cwd && samePath(sp.folder, s.cwd, windows)) ??
      onMachine.find((sp) => sp.active) ??
      onMachine[0] ??
      null
    );
  }

  async open(s, kind, cx) {
    if (s.backup_only) return;
    const h = HARNESS[s.harness];
    const verbs = sessionArgs(s, kind);
    if (!verbs) return;
    const argv = [...(await this.launchArgv(s)), ...verbs];
    const folder = s.cwd && !s.cwd_missing ? s.cwd : undefined;
    const name = `${kind === "fork" ? "fork: " : ""}${(s.title || h.short).slice(0, 28)}`;
    const sp = this.targetSpace(s);
    if (sp) run("tab.new", { space: sp.id, folder, argv, name });
    else run("space.new", { machine: s.machine ?? "", folder, argv });
    if (this.overlay) closeOverlay(this.overlay);
    cx?.notify();
  }

  async startFresh(s, cx) {
    const h = HARNESS[s.harness];
    if (!h) return;
    const argv = await this.launchArgv(s);
    const folder = s.cwd && !s.cwd_missing ? s.cwd : undefined;
    const name = `new: ${(s.title || h.short).slice(0, 28)}`;
    const sp = this.targetSpace(s);
    if (sp) run("tab.new", { space: sp.id, folder, argv, name });
    else run("space.new", { machine: s.machine ?? "", folder, argv });
    if (this.overlay) closeOverlay(this.overlay);
    cx?.notify();
  }

  contextText(s) {
    const tk = s.tokens;
    const lines = [
      `# ${s.title || s.prompt || s.id}`,
      s.cwd ? `Folder: ${s.cwd}` : null,
      `Machine: ${machineLabel(s.minfo, s.mkey)}`,
      s.branch ? `Branch: ${s.branch}` : null,
      s.model ? `Model: ${[s.model, s.effort].filter(Boolean).join(" · ")}` : null,
      s.created ? `Started: ${when(s.created)}` : null,
      s.updated ? `Last active: ${when(s.updated)}` : null,
      tk ? `Tokens: ${fmtTokens(tk.total)} total · in ${fmtTokens(tk.input)} · out ${fmtTokens(tk.output)}` : null,
      `Session id: ${s.id}`,
      s.prompt ? `First prompt: ${s.prompt}` : null,
      s.last_prompt ? `Last prompt: ${s.last_prompt}` : null,
    ].filter(Boolean);
    return lines.join("\n");
  }

  openShell(s) {
    const sp = this.targetSpace(s);
    if (!s.cwd || s.cwd_missing) return;
    if (sp) run("tab.new", { space: sp.id, folder: s.cwd, name: baseName(s.cwd) });
    else run("space.new", { machine: s.machine ?? "", folder: s.cwd });
    if (this.overlay) closeOverlay(this.overlay);
  }

  resumeCommand(s) {
    const h = HARNESS[s.harness];
    if (!h?.resume) return null;
    const quote = s.minfo?.os === "windows" ? psQuote : shQuote;
    const cmd = [h.bin, ...h.resume(quote(s.id))].join(" ");
    if (!s.cwd || s.cwd_missing) return cmd;
    return s.minfo?.os === "windows" ? `Set-Location -LiteralPath ${psQuote(s.cwd)}; ${cmd}` : `cd ${shQuote(s.cwd)} && ${cmd}`;
  }

  copy(text, what, cx) {
    cx.write_to_clipboard(text);
    this.copied = { what, at: Date.now() };
    cx.notify();
    cx.spawn(async (cx) => {
      await cx.sleep(2600);
      cx.notify();
    });
  }

  copiedLabel(what, label) {
    return this.copied?.what === what && Date.now() - this.copied.at < 2500 ? "Copied ✓" : label;
  }

  // ------------------------------------------------------------ render pieces

  icon(harness, size = 15) {
    const h = HARNESS[harness];
    if (!h) return div().size(size);
    return h.tint ? svg(h.icon).size(size).text_color(h.color) : image(h.icon).w(size).h(size);
  }

  chip(id, label, active, t, onClick, opts = {}) {
    return own(
      h_flex()
        .id(id)
        .h(24)
        .px(9)
        .gap(5)
        .items_center()
        .rounded(12)
        .text_size(11.5)
        .cursor_pointer()
        .border_1()
        .border_color(active ? opts.color ?? t.accent : t.border)
        .bg(active ? withAlpha(opts.color ?? t.accent, "26") : "#00000000")
        .text_color(active ? t.foreground : t.muted)
        .hover((s) => s.bg(t.hover))
        .when(Boolean(opts.tooltip), (el) => el.tooltip(opts.tooltip))
        .on_click((_e, cx) => {
          onClick(cx);
          cx.notify();
        })
        .when(Boolean(opts.prefix), (el) => el.child(opts.prefix))
        .child(label)
        .when(opts.count != null, (el) => el.child(div().text_size(10.5).text_color(t.dim).child(String(opts.count)))),
    );
  }

  button(id, label, t, onClick, opts = {}) {
    return own(
      h_flex()
        .id(id)
        .h(26)
        .px(10)
        .gap(6)
        .items_center()
        .justify_center()
        .rounded(6)
        .text_size(11.5)
        .cursor_pointer()
        .bg(opts.primary ? t.solid : t.hover)
        .text_color(opts.primary ? t.solid_foreground : t.foreground)
        .hover((s) => s.bg(opts.primary ? withAlpha(t.solid, "dd") : t.selected))
        .when(Boolean(opts.tooltip), (el) => el.tooltip(opts.tooltip))
        .on_click((_e, cx) => onClick(cx))
        .child(label),
    );
  }

  // Machines known only from the backup count too: their sessions are in the
  // list, so counting only the ones Herdr reaches live undersells it.
  machineCount() {
    const { machine, backupMachines } = this.index();
    const total = Math.max(machine.size, this.byMachine.size);
    const word = total === 1 ? "machine" : "machines";
    const fromBackup = [...backupMachines].filter((k) => !this.byMachine.has(k)).length;
    return fromBackup ? `${total} ${word} (${fromBackup} from backup)` : `${total} ${word}`;
  }

  renderHeader(t, indexed, live) {
    const loading = [...this.byMachine.values()].some((m) => m.status === "loading");
    const machinesUp = [...this.byMachine.entries()];
    const b = this.backup;
    const problem = this.backupState?.error || b?.write?.error || b?.read?.error ||
      machinesUp.find(([, m]) => m.relay?.result?.relay?.error)?.[1].relay.result.relay.error;
    let state = b ? this.backupState?.mode === "summary" ? "text" : "counts" : "off";
    if (b?.read?.bad || b?.read?.truncated || b?.read?.pending) state = "partial";
    if (b?.write?.skipped) state = b.write.skipped;
    if (loading && !this.backupState) state = "checking";
    if (problem) state = "error";
    return h_flex()
      .h(42)
      .flex_none()
      .px(14)
      .gap(10)
      .items_center()
      .border_b(1)
      .border_color(t.border)
      .child(div().text_size(15).font_semibold().child("Sessions"))
      .when(this.width >= 580, (el) => el.child(div().text_size(12).text_color(t.muted)
        .child(`${indexed} indexed  ·  ${live} linked  ·  ${this.machineCount()}`)))
      .child(div().flex_1())
      .child(this.chip("backup-state", `Backup: ${state}`, this.backupOpen && state !== "off", t, () => {
        this.toggleBackup();
      }, { tooltip: problem || b?.dir || "Choose a folder for this machine", color: problem ? t.blocked : t.accent })
        .text_color(problem ? t.blocked : t.muted))
      .when(this.width >= 780, (el) => el.child(this.renderModes(t)))
      .child(
        this.button("refresh", loading || this.busy ? "Scanning…" : "Refresh", t, (cx) => this.refreshAll(cx), {
          tooltip: "Re-index every machine",
        }),
      )
      .when(Boolean(this.overlay), (el) =>
        el.child(this.button("close", "Close", t, () => closeOverlay(this.overlay))),
      );
  }

  toggleBackup() {
    this.confirmText = false;
    this.backupOpen = !this.backupOpen;
    this.message = null;
    if (this.backupOpen) {
      this.destination.set_value(this.backup?.dir ?? "");
      this.modeChoice = this.backupState?.mode ?? "counts";
    }
  }

  saveBackup(disable, cx) {
    if (this.saving || this.busy) return;
    const path = this.destination.value().trim();
    if (!disable && (!path || ["off", "0"].includes(path))) {
      this.message = "Enter an existing folder first.";
      cx.notify();
      return;
    }
    const draft = backupView(this.backupState, path, this.modeChoice, this.confirmText);
    if (!disable && draft.needsConsent && !this.confirmText) {
      this.confirmText = true;
      this.message = null;
      cx.notify();
      return;
    }
    const mode = this.modeChoice;
    this.confirmText = false;
    this.saving = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const reply = await this.runIndexer(null, "", ["--configure", disable ? "off" : path, "--mode", mode]);
        const state = JSON.parse(reply.stdout || "{}");
        if (reply.code !== 0 || state.state !== (disable ? "off" : "enabled")) {
          throw new Error(reply.stderr || "Update the local sessions indexer first.");
        }
        this.backupState = state;
        this.destination.set_value(state.dir ?? "");
        this.modeChoice = state.mode ?? "counts";
        this.message = disable ? "Backups off. Existing files remain in the folder." : "Saved. Check backup status after indexing.";
      } catch (error) {
        this.message = String(error.message).slice(0, 160);
      } finally {
        this.saving = false;
        await this.refreshAll(cx);
        cx.notify();
      }
    });
  }

  backupPanel(t) {
    const read = this.backup?.read;
    const error = this.backupState?.error || this.backup?.write?.error || read?.error;
    const draft = backupView(this.backupState, this.destination.value().trim(), this.modeChoice, this.confirmText);
    const choose = (mode) => {
      this.modeChoice = mode;
      this.message = null;
      this.confirmText = false;
    };
    return v_flex().id("backup-options").flex_none().p(14).gap(8).bg(t.surface).text_size(12)
      .child(div().font_semibold().child(`Current backup: ${error ? "Check settings" : draft.active}${draft.dirty ? "   ·   Unsaved changes" : ""}`))
      .child(div().text_color(t.muted).child("Private sync folder on this computer. Your sync app transfers files. Changing modes won't remove old backups."))
      .child(div().h(34).px(9).bg(t.background).border(1).border_color(t.ring).rounded(6)
        .child(Input.new(this.destination).accessibility_label("Private sync folder").h_full().text_size(12)))
      .child(h_flex().gap(6).flex_wrap().items_center()
        .child(this.chip("counts", "Counts only", this.modeChoice === "counts", t, () => choose("counts")))
        .child(this.chip("summary", "Searchable text", this.modeChoice === "summary", t, () => choose("summary"))))
      .child(div().text_color(this.modeChoice === "summary" ? t.blocked : t.muted).child(this.modeChoice === "summary"
        ? this.confirmText ? "Confirm sharing titles, paths and prompt excerpts in plain text with anyone who can read this folder."
          : "Searchable text includes titles, folders, branches and prompt excerpts. These may contain sensitive text."
        : "Counts only includes machine name, session IDs, harness, times, usage and cost. No prompts, titles or paths."))
      .child(h_flex().gap(8).items_center().flex_wrap()
        .when(Boolean(this.backup || this.backupState?.error), (el) => el.child(this.button("off", "Turn off", t, (cx) => this.saveBackup(true, cx))))
        .when(draft.dirty, (el) => el.child(this.button("save", this.saving || this.busy ? "Busy…" : draft.label, t,
          (cx) => this.saveBackup(false, cx), { primary: true })))
        .when(this.confirmText, (el) => el.child(this.chip("cancel-text", "Cancel", false, t, () => choose("counts")))))
      .child(div().text_color(error ? t.blocked : t.dim).child(error || this.message || (read
        ? `${read.sessions.length} records · ${read.machines.length} machines · ${read.bad} unreadable${read.pending ? ` · ${read.pending} still loading` : ""}${read.truncated ? " · newest only" : ""}`
        : "Backups are for reference. Resume needs the original transcript.")));
  }

  hasFilters() {
    return this.period !== "all" || this.sort !== "recent" || this.group !== "none" ||
      this.machineFilter !== "all" || this.harnessFilter.size > 0 || this.showChildren || !this.showBackup;
  }

  renderFilters(t, index) {
    const machineKeys = [...new Set([...this.byMachine.keys(), ...index.backupMachines])];
    return v_flex()
      .flex_none()
      .px(14)
      .py(8)
      .gap(7)
      .border_b(1)
      .border_color(t.border)
      .child(
        h_flex()
          .gap(8)
          .items_center()
          .child(
            own(
              div()
                .flex_1()
                .min_w(0)
                .h(30)
                .px(10)
                .flex()
                .items_center()
                .rounded(8)
                .border_1()
                .border_color(t.input ?? t.border)
                .bg(t.background)
                .cursor_text()
                .child(Input.new(this.input).h_full().text_size(12).text_color(t.foreground)),
            ),
          )
          .child(this.chip("filters", this.filtersOpen ? "Hide filters" : this.hasFilters() ? "Filters •" : "Filters", this.filtersOpen, t,
            () => { this.filtersOpen = !this.filtersOpen; }))
          .child(this.chip("stats", "Stats", this.showStats, t, () => { this.showStats = !this.showStats; })),
      )
      .when(this.filtersOpen, (el) => el.child(
        h_flex().gap(6).flex_wrap().items_center()
          .when(this.width < 780, (row) => row.child(this.renderModes(t)))
          .child(
            this.chip("sort", `Sort: ${SORTS[this.sort]}`, false, t, () => {
              const keys = Object.keys(SORTS);
              this.sort = keys[(keys.indexOf(this.sort) + 1) % keys.length];
            }, { tooltip: "Recent, most tokens, or most turns" }),
          )
          .child(
            this.chip("group", GROUPS[this.group], this.group !== "none", t, () => {
              const keys = Object.keys(GROUPS);
              this.group = keys[(keys.indexOf(this.group) + 1) % keys.length];
              this.collapsed.clear();
            }, { tooltip: "Group by project, machine or harness" }),
          )
          .children(
            HARNESS_ORDER.filter((h) => index.harness.has(h) || this.harnessFilter.has(h)).map((h) =>
              this.chip(`h-${h}`, HARNESS[h].short, this.harnessFilter.has(h), t, () => {
                if (this.harnessFilter.has(h)) this.harnessFilter.delete(h);
                else this.harnessFilter.add(h);
              }, { prefix: this.icon(h, 13), color: HARNESS[h].color, count: index.harness.get(h) ?? 0 }),
            ),
          )
          .child(div().w(1).h(16).bg(t.border))
          .child(this.chip("m-all", "All machines", this.machineFilter === "all", t, () => (this.machineFilter = "all")))
          .children(
            machineKeys.map((k) => {
              const info = this.byMachine.get(k)?.data?.machine ?? index.info.get(k);
              return this.chip(`m-${k}`, machineLabel(info, k), this.machineFilter === k, t, () => {
                this.machineFilter = this.machineFilter === k ? "all" : k;
              }, { count: index.machine.get(k) ?? 0, prefix: div().text_size(11).child(machineGlyph(info)) });
            }),
          )
          .child(div().w(1).h(16).bg(t.border))
          .children(
            PERIODS.map((p) => this.chip(`p-${p.key}`, p.label, this.period === p.key, t, () => (this.period = p.key))),
          )
          .child(div().w(1).h(16).bg(t.border))
          .child(
            this.chip("children", "Subagents", this.showChildren, t, () => (this.showChildren = !this.showChildren), {
              tooltip: "Also list spawned agents and child conversations as their own rows",
            }),
          )
          .child(
            this.chip("backup", "Include backups", this.showBackup, t, () => (this.showBackup = !this.showBackup), {
              tooltip: "Also list sessions known only from the backup: on other machines, or whose transcript is gone",
            }),
          )
      ))
      .when(Boolean(this.parentFilter), (el) =>
        el.child(
          h_flex()
            .gap(8)
            .items_center()
            .text_size(11.5)
            .text_color(t.accent)
            .child(`Showing "${(this.parentFilter.title || this.parentFilter.id).slice(0, 60)}" and its subagents`)
            .child(this.chip("clear-parent", "Show all", false, t, () => (this.parentFilter = null))),
        ),
      );
  }

  // Token totals by day, harness and project for what the filters leave,
  // so the charts answer "where did my tokens go" for the current view.
  statsOf(list) {
    const tokens = { total: 0, input: 0, output: 0, cache_read: 0, cache_write: 0 };
    let cost = 0;
    const byHarness = new Map();
    const byProject = new Map();
    for (const s of list) {
      const tt = s.tokens;
      if (tt) for (const k of Object.keys(tokens)) tokens[k] += Number(tt[k]) || 0;
      cost += Number(s.cost) || 0;
      const h = byHarness.get(s.harness) ?? { tokens: 0, n: 0 };
      h.tokens += tt?.total ?? 0;
      h.n += 1;
      byHarness.set(s.harness, h);
      const pk = `${s.mkey}|${normPath(s.cwd)}`;
      const p = byProject.get(pk) ?? { name: baseName(s.cwd) || "No folder", where: machineLabel(s.minfo, s.mkey), tokens: 0, n: 0 };
      p.tokens += tt?.total ?? 0;
      p.n += 1;
      byProject.set(pk, p);
    }

    // Daily tokens come from each machine's own day buckets, filtered the
    // same way as the list (harness and machine; the period is the chart).
    const days = [];
    for (let i = CHART_DAYS - 1; i >= 0; i--) days.push(dayKey(Date.now() - i * 864e5));
    const perDay = new Map(days.map((d) => [d, {}]));
    for (const [key, m] of this.byMachine) {
      if (this.machineFilter !== "all" && key !== this.machineFilter) continue;
      for (const [d, row] of Object.entries(m.data?.daily ?? {})) {
        const slot = perDay.get(d);
        if (!slot) continue;
        for (const [h, n] of Object.entries(row)) {
          if (this.harnessFilter.size && !this.harnessFilter.has(h)) continue;
          slot[h] = (slot[h] ?? 0) + n;
        }
      }
    }
    const dayTotal = (d) => Object.values(perDay.get(d) ?? {}).reduce((a, b) => a + b, 0);
    const maxDay = Math.max(1, ...days.map(dayTotal));
    const today = dayTotal(days[days.length - 1]);
    const week = days.slice(-7).reduce((a, d) => a + dayTotal(d), 0);
    const harnessTotal = [...byHarness.values()].reduce((a, b) => a + b.tokens, 0);
    const topProjects = [...byProject.values()].sort((a, b) => b.tokens - a.tokens || b.n - a.n).slice(0, 5);
    const nameCount = new Map();
    for (const p of byProject.values()) nameCount.set(p.name, (nameCount.get(p.name) ?? 0) + 1);
    for (const p of topProjects) p.label = nameCount.get(p.name) > 1 ? `${p.name} · ${p.where}` : p.name;
    const maxProject = Math.max(1, ...topProjects.map((p) => p.tokens));
    const cacheShare = tokens.total ? Math.round((tokens.cache_read / tokens.total) * 100) : 0;
    return {
      count: list.length,
      noTokens: list.length > 0 && list.every((s) => !s.tokens),
      tokens,
      cost,
      byHarness,
      projects: byProject.size,
      days,
      perDay,
      dayTotals: new Map(days.map((d) => [d, dayTotal(d)])),
      maxDay,
      today,
      week,
      harnessTotal,
      topProjects,
      maxProject,
      cacheShare,
    };
  }

  renderStats(t, stats, live) {
    const { count, noTokens, tokens, cost, byHarness, projects, days, perDay, dayTotals, maxDay, today, week, harnessTotal, topProjects, maxProject, cacheShare } = stats;
    const narrow = this.width < 720;
    const card = (id, label, value, sub, tone) =>
      v_flex()
        .id(id)
        .flex_1()
        .min_w(110)
        .p(10)
        .gap(2)
        .rounded(8)
        .bg(t.surface)
        .border_1()
        .border_color(t.border)
        .child(div().text_size(10).font_medium().text_color(t.dim).child(label))
        .child(div().text_size(17).font_semibold().text_color(tone ?? t.foreground).child(value))
        .child(div().text_size(10.5).text_color(t.muted).truncate().child(sub));

    return v_flex()
      .id("session-stats")
      .when(narrow, (el) => el.max_h(230).overflow_y_scrollbar())
      .flex_none()
      .px(14)
      .py(10)
      .gap(10)
      .border_b(1)
      .border_color(t.border)
      .child(
        h_flex()
          .gap(8)
          .flex_wrap()
          .child(card("c-sessions", "SESSIONS", String(count), `${live} linked · ${projects} projects`))
          .child(
            card("c-tokens", "TOKENS", noTokens ? "–" : fmtTokens(tokens.total),
              `in ${fmtTokens(tokens.input)} · out ${fmtTokens(tokens.output)} · cache ${cacheShare}%`),
          )
          .child(card("c-today", "TODAY", fmtTokens(today), `7 days ${fmtTokens(week)}`, t.working))
          .when(cost > 0, (el) => el.child(card("c-cost", "REPORTED COST", fmtCost(cost), "Where reported", t.done))),
      )
      .child(
        (narrow ? v_flex().flex_none() : h_flex())
          .gap(14)
          .items_start()
          // Tokens per day, stacked by harness.
          .child(
            (narrow ? v_flex().w_full().flex_none() : v_flex().flex_1())
              .min_w(0)
              .gap(4)
              .child(div().text_size(10).font_medium().text_color(t.dim).child(`TOKENS PER DAY · ${CHART_DAYS} DAYS`))
              .child(
                h_flex()
                  .h(64)
                  .gap(3)
                  .items_end()
                  .children(
                    days.map((d) => {
                      const row = perDay.get(d) ?? {};
                      const total = dayTotals.get(d) ?? 0;
                      const col = v_flex()
                        .id(`day-${d}`)
                        .flex_1()
                        .h(64)
                        .justify_end()
                        .rounded(2)
                        .hover((s) => s.bg(t.hover))
                        .tooltip(
                          `${d}: ${fmtTokens(total)}${HARNESS_ORDER.filter((h) => row[h]).map((h) => `\n${HARNESS[h].short} ${fmtTokens(row[h])}`).join("")}`,
                        );
                      if (!total) return col.child(div().h(1).bg(t.border));
                      return col.children(
                        HARNESS_ORDER.filter((h) => row[h]).map((h) =>
                          div().h(Math.max(1, (row[h] / maxDay) * 62)).bg(HARNESS[h].color),
                        ),
                      );
                    }),
                  ),
              )
              .child(
                h_flex()
                  .justify_between()
                  .text_size(9.5)
                  .text_color(t.dim)
                  .child(days[0].slice(5))
                  .child("today"),
              ),
          )
          // Which harness the tokens went to.
          .child(
            v_flex()
              .w(220)
              .flex_none()
              .gap(6)
              .child(div().text_size(10).font_medium().text_color(t.dim).child("BY HARNESS"))
              .child(
                h_flex()
                  .h(8)
                  .w_full()
                  .rounded(4)
                  .overflow_hidden()
                  .bg(t.hover)
                  .children(
                    HARNESS_ORDER.filter((h) => byHarness.get(h)?.tokens).map((h) =>
                      div()
                        .h_full()
                        .w(Math.max(2, (byHarness.get(h).tokens / Math.max(1, harnessTotal)) * 220))
                        .bg(HARNESS[h].color),
                    ),
                  ),
              )
              .children(
                HARNESS_ORDER.filter((h) => byHarness.has(h)).map((h) => {
                  const v = byHarness.get(h);
                  return h_flex()
                    .gap(6)
                    .items_center()
                    .text_size(11)
                    .child(this.icon(h, 12))
                    .child(div().flex_1().text_color(t.muted).child(HARNESS[h].short))
                    .child(div().text_color(t.dim).child(`${v.n}`))
                    .child(div().w(46).text_color(t.foreground).child(v.tokens ? fmtTokens(v.tokens) : "–"));
                }),
              ),
          )
          // Where the tokens went.
          .child(
            v_flex()
              .w(240)
              .flex_none()
              .gap(5)
              .child(div().text_size(10).font_medium().text_color(t.dim).child("TOP PROJECTS"))
              .children(
                topProjects.map((p, i) =>
                  v_flex()
                    .id(`proj-${i}`)
                    .gap(2)
                    .tooltip(`${p.name} on ${p.where}: ${p.n} sessions, ${fmtTokens(p.tokens)} tokens`)
                    .child(
                      h_flex()
                        .gap(6)
                        .text_size(11)
                        .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(p.label))
                        .child(div().text_color(t.dim).child(`${p.n}×`))
                        .child(div().w(40).text_color(t.muted).child(p.tokens ? fmtTokens(p.tokens) : "–")),
                    )
                    .child(
                      div()
                        .h(3)
                        .rounded(2)
                        .bg(t.accent)
                        .w(Math.max(2, (p.tokens / maxProject) * 240)),
                    ),
                ),
              ),
          ),
      );
  }

  renderRow(row, t, live) {
    if (row.kind === "g") {
      const folded = this.collapsed.has(row.g);
      return h_flex()
        .h(GROUP_H)
        .px(14)
        .gap(8)
        .items_center()
        .bg(t.surface)
        .border_b(1)
        .border_color(t.border)
        .hover((s) => s.bg(t.hover))
        .cursor_pointer()
        .child(div().w(10).text_size(10).text_color(t.dim).child(folded ? "▸" : "▾"))
        .when(Boolean(row.harness), (el) => el.child(this.icon(row.harness, 13)))
        .child(div().text_size(11.5).font_semibold().text_color(t.foreground).truncate().child(row.label))
        .when(Boolean(row.sub), (el) => el.child(div().flex_1().min_w(0).text_size(10.5).text_color(t.dim).truncate().child(row.sub)))
        .when(!row.sub, (el) => el.child(div().flex_1()))
        .child(div().text_size(10.5).text_color(t.dim).child(`${row.count}`))
        .child(div().w(52).text_size(10.5).text_color(t.muted).child(row.tokens ? fmtTokens(row.tokens) : ""));
    }
    const s = row.s;
    const h = HARNESS[s.harness];
    const l = live.get(s.key);
    const sel = this.selected === s.key;
    const status = l?.agent?.status ?? (l ? "idle" : null);
    const meta = [
      s.harness === "imported" ? s.agent : h.short,
      shortPath(s.cwd, s.minfo?.home) || (s.backup_only ? "folder not shared" : "no folder"),
      s.branch ? `⎇ ${s.branch}` : null,
      this.machineFilter === "all" && this.byMachine.size > 1 ? machineLabel(s.minfo, s.mkey) : null,
      s.model ? s.model.replace(/^claude-/, "") : null,
    ].filter(Boolean);
    const work = s.turns != null ? `${s.turns} ${s.turns === 1 ? "turn" : "turns"}` : s.steps != null ? `${s.steps} steps` : "";
    return h_flex()
      .h(ROW_H)
      .px(14)
      .gap(10)
      .items_center()
      .border_b(1)
      .border_color(withAlpha(t.border, "88"))
      .bg(sel ? t.selected : "#00000000")
      .hover((st) => st.bg(sel ? t.selected : t.hover))
      .cursor_pointer()
      .child(div().w(3).h(30).rounded(2).bg(sel ? h.color : "#00000000"))
      .child(this.icon(s.harness, 16))
      .child(
        v_flex()
          .flex_1()
          .min_w(0)
          .gap(3)
          .child(
            h_flex()
              .gap(6)
              .items_center()
              .min_w(0)
              .child(div().min_w(0).truncate().text_size(12.5).font_medium().text_color(t.foreground).child(s.title || s.prompt || s.id))
              .when(Boolean(l), (el) =>
                el.child(
                  h_flex()
                    .flex_none()
                    .px(5)
                    .gap(4)
                    .items_center()
                    .rounded(4)
                    .bg(withAlpha(t[status] ?? t.working, "22"))
                    .text_size(10)
                    .text_color(t[status] ?? t.working)
                    .child(div().size(5).rounded_full().bg(t[status] ?? t.working))
                    .child(`${status === "blocked" ? "needs you" : status} · ${l.address}`),
                ),
              )
              .when(s.subagents > 0, (el) =>
                el.child(div().flex_none().text_size(10).text_color(t.dim).child(`+${s.subagents} sub`)),
              )
              .when(Boolean(s.parent), (el) => el.child(div().flex_none().text_size(10).text_color(t.dim).child("subagent")))
              .when(Boolean(s.archived), (el) => el.child(div().flex_none().text_size(10).text_color(t.dim).child("archived")))
              .when(Boolean(s.backup_only && s.gone), (el) => el.child(div().flex_none().text_size(10).text_color(t.blocked).child("transcript gone")))
              .when(Boolean(s.backup_only && !s.gone), (el) => el.child(div().flex_none().text_size(10).text_color(t.dim).child("backup"))),
          )
          .child(div().min_w(0).truncate().text_size(10.5).text_color(t.dim).child(meta.join("  ·  "))),
      )
      .child(
        v_flex()
          .flex_none()
          .w(78)
          .items_end()
          .gap(3)
          .child(div().text_size(11).text_color(t.muted).child(ago(s.updated)))
          .child(
            div()
              .text_size(10.5)
              .text_color(t.dim)
              .child(s.tokens ? `${fmtTokens(s.tokens.total)} tok` : work),
          ),
      );
  }

  renderDetail(s, t, live) {
    const h = HARNESS[s.harness];
    const l = live.get(s.key);
    const tk = s.tokens;
    const fact = (label, value, tone) =>
      value == null || value === ""
        ? null
        : h_flex()
            .gap(8)
            .min_w(0)
            .text_size(11.5)
            .child(div().w(76).flex_none().text_color(t.dim).child(label))
            .child(div().flex_1().min_w(0).text_color(tone ?? t.foreground).child(String(value)));
    const backupFact = (() => {
      if (!this.backup) return null;
      if (s.backup_only && s.backup) {
        const removed = s.backup.gone_at ? ` · transcript removed ${when(s.backup.gone_at)}` : "";
        return `from backup, saved ${when(s.backup.at)}${removed}`;
      }
      if (s.backup) return `saved ${ago(s.backup.at)} ago`;
      return "not saved yet";
    })();
    const facts = [
      fact("Folder", s.cwd ? `${s.cwd}${s.cwd_missing ? "  (gone)" : ""}` : null, s.cwd_missing ? t.blocked : null),
      fact("Machine", machineLabel(s.minfo, s.mkey)),
      fact("Backup", backupFact),
      fact("Branch", s.branch),
      fact("Model", [s.model, s.effort].filter(Boolean).join(" · ")),
      fact("Agent", s.agent),
      fact("Started", when(s.created)),
      fact("Last active", s.updated ? `${when(s.updated)}  (${ago(s.updated)} ago)` : null),
      fact("Duration", s.created && s.updated ? span(s.updated - s.created) : null),
      fact("Work", [s.turns != null ? `${s.turns} ${s.turns === 1 ? "turn" : "turns"}` : null, s.steps != null ? `${s.steps} steps` : null, s.requests ? `${s.requests} model calls` : null].filter(Boolean).join(" · ")),
      fact(
        "Tokens",
        tk
          ? `${fmtTokens(tk.total)} total · in ${fmtTokens(tk.input)} · out ${fmtTokens(tk.output)}${tk.reasoning ? ` (thinking ${fmtTokens(tk.reasoning)})` : ""} · cache read ${fmtTokens(tk.cache_read)} · write ${fmtTokens(tk.cache_write)}`
          : null,
      ),
      fact("Cost", fmtCost(s.cost)),
      fact("Changes", s.changes ? `${s.changes.files} files  +${s.changes.additions}  −${s.changes.deletions}` : null),
      fact("Status", [s.status, s.killed ? "killed" : null, s.mode ? `mode ${s.mode}` : null].filter(Boolean).join(" · ")),
      fact("Version", s.version),
      fact("Session id", s.id),
    ].filter(Boolean);
    const quote = (label, text) =>
      text
        ? v_flex()
            .gap(3)
            .child(div().text_size(10).font_medium().text_color(t.dim).child(label))
            .child(
              div()
                .p(8)
                .rounded(6)
                .bg(t.background)
                .border_1()
                .border_color(t.border)
                .text_size(11.5)
                .text_color(t.muted)
                .child(text),
            )
        : null;
    const resumeCmd = this.resumeCommand(s);
    const resumeLabel = s.backup_only ? `Copy resume cmd (run on ${machineLabel(s.minfo, s.mkey)})` : "Copy resume cmd";
    // Beside the list rather than under it, so selecting a session never
    // squeezes the list in a short pane or popup.
    return v_flex()
      .id("detail")
      .w(this.width < 760 ? this.width : 380)
      .flex_none()
      .h_full()
      .min_h(0)
      .overflow_y_scroll()
      .px(14)
      .py(12)
      .gap(10)
      .border_l(1)
      .border_color(t.border)
      .bg(t.surface)
      .child(
        h_flex()
          .gap(8)
          .items_center()
          .when(this.width < 760, (el) => el.child(this.button("back", "Back", t, (cx) => { this.selected = null; cx.notify(); })))
          .child(this.icon(s.harness, 18))
          .child(div().flex_1().min_w(0).text_size(13.5).font_semibold().text_color(t.foreground).child(s.title || s.prompt || s.id))
          .child(div().text_size(11).text_color(h.color).child(h.name)),
      )
      .child(
        h_flex()
          .gap(6)
          .flex_wrap()
          .when(Boolean(s.backup_only && s.reachable && s.gone), (el) =>
            el.child(div().text_size(11).text_color(t.blocked).child("Transcript is gone on this machine")),
          )
          .when(Boolean(!s.backup_only && l), (el) =>
            el.child(
              this.button("go-live", `Go to ${l.address}`, t, () => {
                run("pane.focus", { terminal: l.address });
                if (this.overlay) closeOverlay(this.overlay);
              }, { primary: true, tooltip: "This session is open in a Herdr terminal" }),
            ),
          )
          .when(Boolean(!s.backup_only && h.resume), (el) =>
            el.child(
              this.button("resume", "Resume in new tab", t, (cx) => this.open(s, "resume", cx), {
                primary: !l,
                tooltip: `${HARNESS[s.harness].bin} ${sessionArgs(s, "resume").join(" ")}  on ${machineLabel(s.minfo, s.mkey)}`,
              }),
            ),
          )
          .when(Boolean(!s.backup_only && h.fork), (el) =>
            el.child(
              this.button("fork", "Fork", t, (cx) => this.open(s, "fork", cx), {
                tooltip: "Branch this conversation into a new session, in a new tab",
              }),
            ),
          )
          .when(Boolean(resumeCmd && (!s.backup_only || !s.reachable)), (el) =>
            el.child(
              this.button("copy-cmd", this.copiedLabel("cmd", resumeLabel), t, (cx) => this.copy(resumeCmd, "cmd", cx), {
                tooltip: resumeCmd,
              }),
            ),
          )
          .when(Boolean(h.bin && s.backup_only && s.reachable && s.cwd), (el) =>
            el.child(
              this.button("fresh", "Start fresh here", t, (cx) => this.startFresh(s, cx), {
                primary: true,
                tooltip: "Start a new session in this folder on this machine",
              }),
            ),
          )
          .when(Boolean(s.backup_only || !h.resume), (el) =>
            el.child(
              this.button("copy-ctx", this.copiedLabel("ctx", "Copy context"), t, (cx) => this.copy(this.contextText(s), "ctx", cx), {
                tooltip: "Paste into a new session to pick up where this one left off",
              }),
            ),
          )
          .child(this.button("copy-id", this.copiedLabel("id", "Copy id"), t, (cx) => this.copy(s.id, "id", cx)))
          .when(Boolean(s.cwd), (el) =>
            el
              .child(this.button("copy-dir", this.copiedLabel("dir", "Copy folder"), t, (cx) => this.copy(s.cwd, "dir", cx)))
              .when(Boolean(h.bin && !s.backup_only && !s.cwd_missing), (x) =>
                x.child(this.button("shell", "Shell here", t, () => this.openShell(s), { tooltip: "Open a terminal tab in this folder" })),
              ),
          )
          .when(Boolean(s.file && !s.backup_only), (el) =>
            el.child(
              this.button("copy-file", this.copiedLabel("file", "Copy transcript path"), t, (cx) => this.copy(s.file, "file", cx), {
                tooltip: s.file,
              }),
            ),
          )
          .when(s.harness !== "claude" && s.subagents > 0 && !this.parentFilter, (el) =>
            el.child(
              this.button("subs", `Show ${s.subagents} subagents`, t, (cx) => {
                this.parentFilter = { key: s.key, id: s.id, mkey: s.mkey, title: s.title };
                cx.notify();
              }, { tooltip: "List the child sessions this one started" }),
            ),
          ),
      )
      .when(Boolean(!s.backup_only && h.resume && !h.fork), (el) =>
        el.child(div().text_size(11.5).text_color(t.muted).child(`Fork is not available from Sessions for ${h.name}.`)))
      .child(v_flex().gap(4).children(facts))
      .when(Boolean(s.prompt), (el) => el.child(quote("FIRST PROMPT", s.prompt)))
      .when(Boolean(s.last_prompt && s.last_prompt !== s.prompt), (el) => el.child(quote("LAST PROMPT", s.last_prompt)));
  }

  renderFooter(t) {
    const notes = [];
    if (this.backupState?.error) notes.push(this.backupState.error);
    if (this.backup?.read?.truncated) notes.push("Showing only the newest backup records that fit.");
    if (this.backup?.read?.pending) notes.push(`${this.backup.read.pending} backup records still loading; each refresh reads more.`);
    for (const [key, m] of this.byMachine) {
      const label = machineLabel(m.data?.machine, key);
      if (m.status === "error") notes.push(`${label}: ${m.error}`);
      for (const [h, v] of Object.entries(m.data?.harnesses ?? {})) {
        if (v.error) notes.push(`${label} · ${HARNESS[h]?.short ?? h}: ${v.error}`);
      }
      if (m.data?.truncated) notes.push(`${label}: showing the newest ${m.data.sessions.length} sessions`);
    }
    if (!notes.length) return null;
    return v_flex()
      .flex_none()
      .px(14)
      .py(6)
      .gap(2)
      .border_t(1)
      .border_color(t.border)
      .children(notes.slice(0, 4).map((n) => div().text_size(10.5).text_color(t.blocked).truncate().child(n)));
  }

  render(cx) {
    const t = theme();
    if (this.dock) return sessionsDock(this, t, { ago, machineLabel });
    const view = this.view();
    const { index, rows } = view;
    const live = this.liveIndex();
    // Counted from the few live agents rather than from every session.
    const liveKeys = [...live.keys()];
    const liveCount = liveKeys.filter((k) => index.byKey.has(k)).length;
    const selected = this.selectedSession();
    const loading = [...this.byMachine.values()].some((m) => m.status === "loading");
    const footer = this.renderFooter(t);

    return v_flex()
      .id("agent-sessions")
      .on_size_change(({ width }, cx) => { this.width = width; cx.notify(); })
      .size_full()
      .min_h(0)
      .overflow_hidden()
      .bg(t.background)
      .text_color(t.foreground)
      .track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key === "escape" && this.selected) {
          this.selected = null;
          cx.stop_propagation();
          cx.notify();
        } else if (e.key === "down" || e.key === "up") {
          this.move(e.key === "down" ? 1 : -1, cx);
          cx.stop_propagation();
        }
      })
      .child(this.renderHeader(t, index.all.length, liveCount))
      .when(this.backupOpen, (el) => el.child(this.backupPanel(t)))
      .child(this.renderFilters(t, index))
      .when(Boolean(view.stats) && index.all.length > 0, (el) =>
        el.child(this.renderStats(t, view.stats, liveKeys.filter((k) => view.keys.has(k)).length)),
      )
      .child(
        h_flex()
          .flex_1()
          .min_h(0)
          .when(!selected || this.width >= 760, (el) => el.child(
        div()
          .flex_1()
          .min_w(0)
          .h_full()
          .relative()
          .child(
            v_virtual_list(
              "sessions",
              rows.length,
              view.heights,
              (i) => (rows[i]?.kind === "g" ? `g:${rows[i].g}` : `s:${rows[i]?.s?.key ?? i}`),
              (range) => rows.slice(range.start, range.end).map((r) => this.renderRow(r, t, live)),
            )
              .size_full()
              .on_item_click((key, cx) => {
                if (key.startsWith("g:")) {
                  const g = key.slice(2);
                  if (this.collapsed.has(g)) this.collapsed.delete(g);
                  else this.collapsed.add(g);
                } else {
                  const k = key.slice(2);
                  this.selected = this.selected === k ? null : k;
                }
                cx.notify();
              }),
          )
          .child(Scrollbar.vertical("sessions").absolute().inset_0())
          .when(rows.length === 0, (el) =>
            el.child(
              div()
                .absolute()
                .top(16)
                .left(0)
                .right(0)
                .flex()
                .justify_center()
                .text_size(12)
                .text_color(t.dim)
                .child(
                  checking()
                    ? "Sessions from every machine appear here."
                    : loading || this.byMachine.size === 0
                      ? "Indexing sessions on every machine…"
                      : index.all.length
                        ? "No session matches these filters."
                        : "No sessions found yet.",
                ),
            ),
          ),
          ))
          .when(Boolean(selected), (el) => el.child(this.renderDetail(selected, t, live))),
      )
      .when(Boolean(footer), (el) => el.child(footer));
  }
}

function sumTokens(list) {
  return list.reduce((a, s) => a + (s.tokens?.total ?? 0), 0);
}
