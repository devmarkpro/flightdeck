import { View, div, image, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import {
  agents,
  appHome,
  checking,
  closeOverlay,
  exec,
  focused,
  home,
  knownAgents,
  layoutOptions,
  layouts,
  nextCommand,
  openOverlay,
  panes,
  props,
  readTextFile,
  run,
  setBadge,
  setShared,
  setWindowTitle,
  settings,
  shared,
  spaces,
  terminals,
  theme,
  themes,
  watchFolder,
  window as win,
} from "herdr";

import { providerConfig, providerResult } from "./provider.js";
import { flightBar } from "./flight-bar.js";

const AW_URL = "http://127.0.0.1:5600";
const DEFAULT_HS_API = "http://127.0.0.1:8888";
const DEFAULT_HS_UI = "http://127.0.0.1:9999";
// A machine can put another memory service in the memory pill in place of
// Hindsight by describing it in this file in Herdr's app folder, which no
// repository owns: {"name", "icon" (an svg path inside the app folder),
// "command": [program, ...args]}. The command gets the pane's folder as its
// last argument and prints the JSON renderMemoryPopup reads.
const MEMORY_PROVIDER_FILE = "memory-provider.json";
const MEMORY_PROVIDER_TTL_MS = 60000;
const MEMORY_TONES = { ok: "done", warn: "working", error: "blocked", off: "dim" };
const GOAL_HOURS = 8;
const TELEMETRY_REFRESH_MS = 25000;
// Sidecar writes (Claude hooks fire on every tool call) are coalesced into one
// re-read, so a burst of tool calls costs one refresh rather than dozens.
const TELEMETRY_WATCH_DEBOUNCE_MS = 400;
const AGY_USAGE_TTL_MS = 60000;
const OPENCODE_LIMITS_TTL_MS = 60000;
const OPENCODE_STATS_TTL_MS = 120000;
const GH_PR_TTL_MS = 60000;
const OPENCODE_PATH_PREFIX = 'PATH="$HOME/.opencode/bin:$HOME/.local/bin:$HOME/.bun/bin:$PATH"';

const THEME_LABELS = {
  "ayu-dark": "Ayu",
  "tokyo-night": "Tokyo",
  "tango-dark": "Tango",
  graphite: "Graphite",
  ink: "Ink",
  moss: "Moss",
  paper: "Paper",
};

// A theme without a short label above shows its file name as words:
// "buoy-at-dusk" reads "Buoy at Dusk".
function themeLabel(name) {
  if (THEME_LABELS[name]) return THEME_LABELS[name];
  const minor = new Set(["a", "an", "and", "at", "by", "in", "of", "on", "the"]);
  return String(name)
    .split(/[-_]+/)
    .filter(Boolean)
    .map((w, i) => (i > 0 && minor.has(w) ? w : w[0].toUpperCase() + w.slice(1)))
    .join(" ");
}

const LAYOUT_SPECS = [
  { id: "flightdeck", label: "Flight" },
  { id: "studio", label: "Studio" },
  { id: "orbit", label: "Orbit" },
  { id: "board", label: "Board" },
  { id: "zen", label: "Zen" },
  { id: "main", label: "Classic" },
];

const CODEX_PS_SCRIPT = [
  "$root = if ($env:CODEX_HOME) { Join-Path $env:CODEX_HOME 'sessions' } else { Join-Path $env:USERPROFILE '.codex\\sessions' }",
  "if (-not (Test-Path $root)) { '[]'; exit 0 }",
  "$files = Get-ChildItem -Path $root -Recurse -Filter 'rollout-*.jsonl' -File -ErrorAction SilentlyContinue | Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 4",
  "$out = foreach ($f in $files) {",
  "  $cwd = $null; $model = $null; $effort = $null; $tcInfo = $null; $tcRl = $null; $tcTs = $null",
  "  foreach ($line in (Get-Content -LiteralPath $f.FullName -ErrorAction SilentlyContinue)) {",
  "    if (-not $cwd -and $line -match 'session_meta') {",
  "      try { $o = $line | ConvertFrom-Json; if ($o.type -eq 'session_meta') { $cwd = $o.payload.cwd } } catch {}",
  "    } elseif ($line -match 'turn_context') {",
  "      try { $o = $line | ConvertFrom-Json; if ($o.type -eq 'turn_context') { if ($o.payload.model) { $model = $o.payload.model }; if ($o.payload.effort) { $effort = $o.payload.effort } } } catch {}",
  "    } elseif ($line -match 'token_count') {",
  "      try { $o = $line | ConvertFrom-Json; if ($o.type -eq 'event_msg' -and $o.payload.type -eq 'token_count') { if ($o.payload.info) { $tcInfo = $o.payload.info; $tcTs = $o.timestamp }; if ($o.payload.rate_limits) { $tcRl = $o.payload.rate_limits; if (-not $tcTs) { $tcTs = $o.timestamp } } } } catch {}",
  "    }",
  "  }",
  "  [pscustomobject]@{",
  "    mtime = [int64][DateTimeOffset]::new($f.LastWriteTimeUtc).ToUnixTimeSeconds()",
  "    cwd = $cwd",
  "    model = $model",
  "    effort = $effort",
  "    ts = $tcTs",
  "    info = $tcInfo",
  "    rate_limits = $tcRl",
  "  }",
  "}",
  "if (-not $out) { '[]'; exit 0 }",
  "ConvertTo-Json -InputObject @($out) -Depth 8 -Compress",
].join("\n");

const CODEX_SH_SCRIPT = `
root="\${CODEX_HOME:-\$HOME/.codex}/sessions"
[ -d "$root" ] || { printf '[]\\n'; exit 0; }
if command -v python3 >/dev/null 2>&1; then
  python3 - "$root" <<'PY'
import json, os, sys
root = sys.argv[1]
files = []
for dp, _, fns in os.walk(root):
  for fn in fns:
    if fn.startswith("rollout-") and fn.endswith(".jsonl"):
      p = os.path.join(dp, fn)
      try:
        files.append((os.path.getmtime(p), p))
      except OSError:
        pass
files.sort(reverse=True)
out = []
for mtime, p in files[:4]:
  cwd = model = effort = tc_info = tc_rl = tc_ts = None
  try:
    with open(p, "r", encoding="utf-8", errors="ignore") as f:
      for line in f:
        if '"session_meta"' in line and cwd is None:
          try:
            cwd = (json.loads(line).get("payload") or {}).get("cwd")
          except Exception:
            pass
        elif '"turn_context"' in line:
          try:
            pl = json.loads(line).get("payload") or {}
            if pl.get("model"):
              model = pl["model"]
            if pl.get("effort"):
              effort = pl["effort"]
          except Exception:
            pass
        elif '"token_count"' in line:
          try:
            obj = json.loads(line)
            pl = obj.get("payload") or {}
            if pl.get("info"):
              tc_info = pl["info"]
              tc_ts = obj.get("timestamp")
            if pl.get("rate_limits"):
              tc_rl = pl["rate_limits"]
              if not tc_ts:
                tc_ts = obj.get("timestamp")
          except Exception:
            pass
  except OSError:
    continue
  out.append({
    "mtime": int(mtime),
    "cwd": cwd,
    "model": model,
    "effort": effort,
    "ts": tc_ts,
    "info": tc_info,
    "rate_limits": tc_rl,
  })
print(json.dumps(out))
PY
else
  printf '[]\\n'
fi
`;

const OPENCODE_SESSIONS_SH_SCRIPT = `
db="\${XDG_DATA_HOME:-\$HOME/.local/share}/opencode/opencode.db"
[ -f "$db" ] || { printf '[]\\n'; exit 0; }
if command -v python3 >/dev/null 2>&1; then
  python3 - "$db" <<'PY'
import json, sqlite3, sys
db = sys.argv[1]
try:
  con = sqlite3.connect(f"file:{db}?mode=ro", uri=True, timeout=1.5)
  rows = con.execute("""
    SELECT s.id, s.directory, s.title, s.agent, s.model, s.cost,
           s.summary_additions, s.summary_deletions, s.share_url,
           (SELECT COUNT(*) FROM session_v2 c WHERE c.parent_id = s.id AND c.time_archived IS NULL)
    FROM session_v2 s
    WHERE s.parent_id IS NULL AND s.time_archived IS NULL
    ORDER BY s.time_updated DESC
    LIMIT 6
  """).fetchall()
  out = []
  for r in rows:
    mod = None
    if r[4]:
      try:
        mod = json.loads(r[4])
      except Exception:
        mod = None
    out.append({
      "id": r[0],
      "cwd": r[1],
      "title": r[2],
      "agent": r[3],
      "model": mod,
      "cost": r[5] or 0,
      "added": r[6] or 0,
      "removed": r[7] or 0,
      "share_url": r[8],
      "subagents": r[9] or 0,
    })
  print(json.dumps(out))
except Exception:
  print("[]")
PY
else
  printf '[]\\n'
fi
`;

function own(el) {
  return el
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_mouse_down("right", (_e, cx) => cx.stop_propagation());
}

function withAlpha(hex, alpha2) {
  const raw = String(hex ?? "").trim();
  if (/^#[0-9a-fA-F]{6}$/.test(raw)) return `${raw}${alpha2}`;
  if (/^#[0-9a-fA-F]{8}$/.test(raw)) return `${raw.slice(0, 7)}${alpha2}`;
  if (/^#[0-9a-fA-F]{3}$/.test(raw)) {
    const r = raw[1];
    const g = raw[2];
    const b = raw[3];
    return `#${r}${r}${g}${g}${b}${b}${alpha2}`;
  }
  return raw || "#00000000";
}

function formatDuration(sec) {
  if (!Number.isFinite(sec) || sec <= 0) return "0m";
  const total = Math.round(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  return h > 0 ? `${h}h ${String(m).padStart(2, "0")}m` : `${m}m`;
}

function formatResetShort(resetsAtUnix) {
  if (!Number.isFinite(resetsAtUnix)) return "";
  const left = Math.max(0, Math.floor(resetsAtUnix - Date.now() / 1000));
  if (left <= 0) return "now";
  if (left >= 86400) {
    const d = Math.floor(left / 86400);
    const h = Math.floor((left % 86400) / 3600);
    return `${d}d${String(h).padStart(2, "0")}h`;
  }
  if (left >= 3600) {
    const h = Math.floor(left / 3600);
    const m = Math.floor((left % 3600) / 60);
    return `${h}h${String(m).padStart(2, "0")}m`;
  }
  if (left >= 60) return `${Math.floor(left / 60)}m`;
  return `${left}s`;
}

function formatCountdownMinSec(targetUnix) {
  if (!Number.isFinite(targetUnix)) return "";
  const left = Math.max(0, Math.floor(targetUnix - Date.now() / 1000));
  const m = Math.floor(left / 60);
  const s = left % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function formatTokens(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v < 0) return "0";
  if (v >= 1000000) {
    const m = v / 1000000;
    return Number.isInteger(m) ? `${m}M` : `${m.toFixed(1).replace(/\.0$/, "")}M`;
  }
  if (v >= 1000) return `${Math.round(v / 1000)}k`;
  return String(Math.round(v));
}

function formatUsd(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return "0.00";
  if (n < 10) return n.toFixed(2);
  if (n < 100) return n.toFixed(1);
  return String(Math.round(n));
}

function formatRelativeIso(iso) {
  if (!iso) return "";
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "";
  const mins = Math.max(0, Math.floor((Date.now() - ts) / 60000));
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  return hrs < 24 ? `${hrs}h ago` : `${Math.floor(hrs / 24)}d ago`;
}

function cleanAppName(raw) {
  const s = String(raw ?? "").trim();
  if (!s) return "Unknown";
  return s.replace(/\.exe$/i, "");
}

function shortBankLabel(bankId) {
  if (!bankId) return "";
  return String(bankId).replace(/^coding-agent::/, "");
}

function normPath(p, lower = false) {
  let s = String(p ?? "").trim().replace(/\\/g, "/").replace(/\/+$/, "");
  if (lower) s = s.toLowerCase();
  return s;
}

function joinMachinePath(base, parts, isWindows) {
  const sep = isWindows ? "\\" : "/";
  const cleanBase = String(base ?? "").replace(/[\\/]+$/, "");
  return [cleanBase, ...parts].filter(Boolean).join(sep);
}

function expandTilde(p, homeDir) {
  const s = String(p ?? "").trim();
  if (!homeDir) return s;
  if (s === "~") return homeDir;
  if (s.startsWith("~/") || s.startsWith("~\\")) {
    return `${homeDir.replace(/[\\/]+$/, "")}/${s.slice(2)}`;
  }
  return s;
}

function pathHasPrefix(target, prefix, caseInsensitive) {
  const t = normPath(target, caseInsensitive);
  const p = normPath(prefix, caseInsensitive);
  if (!t || !p) return false;
  return t === p || t.startsWith(`${p}/`);
}

function openExternalUrl(url) {
  if (!url) return;
  const platform = win()?.platform;
  if (platform === "windows") {
    exec("rundll32", ["url.dll,FileProtocolHandler", url]).catch(() => {});
  } else if (platform === "macos") {
    exec("open", [url]).catch(() => {});
  } else {
    exec("xdg-open", [url]).catch(() => {});
  }
}

function readCached(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function quotaAgentKind(agentOrPane) {
  const key = String(agentOrPane?.program?.key ?? "").toLowerCase();
  const app = String(agentOrPane?.app ?? "").toLowerCase();
  for (const cand of [key, app]) {
    if (cand === "claude" || cand === "claude-code") return "claude";
    if (cand === "codex" || cand === "openai-codex") return "codex";
    if (cand === "antigravity" || cand === "agy") return "antigravity";
    if (cand === "opencode") return "opencode";
    if (cand === "pi") return "pi";
    if (cand === "omp" || cand === "oh-my-pi") return "omp";
  }
  return null;
}

// What each harness's own CLI can do with a session id. Fork is null where
// the harness only offers it inside its TUI (Antigravity's /fork) or not at
// all (OpenCode), rather than faking it by attaching a second client.
const SESSION_ACTIONS = {
  pi: { title: "PI", bin: "pi", resume: (id) => ["--session", id], fork: (id) => ["--fork", id] },
  omp: { title: "OH MY PI", bin: "omp", resume: (id) => ["--session", id], fork: (id) => ["--fork", id] },
  claude: { title: "CLAUDE CODE", bin: "claude", resume: (id) => ["--resume", id], fork: (id) => ["--resume", id, "--fork-session"] },
  codex: { title: "CODEX", bin: "codex", resume: (id) => ["resume", id], fork: (id) => ["fork", id] },
  antigravity: { title: "ANTIGRAVITY", bin: "agy", resume: (id) => ["--conversation", id], fork: null },
  opencode: { title: "OPENCODE", bin: "opencode", resume: (id) => ["--session", id], fork: null },
};

// Folds herdr/agent-activity.mjs's hook state (Claude Code, Codex,
// Antigravity) into what the popup, pill and cards show. Returns null when
// nothing is going on, so idle sessions add no rows. OpenCode reports the same
// things through its own plugin (entry.opencode), shown in its own block.
function agentRuntimeFrom(act, entry) {
  const tools = Object.values(act?.v === 1 ? act.tools ?? {} : {}).sort((x, y) => (y.since ?? 0) - (x.since ?? 0));
  const mainTool = tools.find((x) => !x.agent_id) ?? null;
  const subs = Object.values(act?.v === 1 ? act.subagents ?? {} : {});
  const byType = new Map();
  for (const s of subs) byType.set(s.type, (byType.get(s.type) ?? 0) + 1);
  // Antigravity has no subagent hooks, but its status line counts them.
  const agySubs = Number(entry?.antigravity?.subagents_running ?? 0);
  const rt = {
    blocker: act?.blocker?.label ? { label: act.blocker.label, kind: act.blocker.kind, since: act.blocker.since ?? null } : null,
    tool: mainTool ? { label: mainTool.label, since: mainTool.since ?? null } : null,
    tools_running: tools.length,
    subagents: Math.max(subs.length, agySubs),
    subagent_types: Array.from(byType, ([type, n]) => (n > 1 ? `${n}× ${type}` : type)).join(", "),
    compactions: Number(act?.compactions ?? 0),
    turn_started_at: act?.turn_started_at ?? null,
    last_error: act?.last_error?.label ? act.last_error : null,
    permission_mode: act?.permission_mode ?? null,
  };
  const live =
    rt.blocker ||
    rt.tool ||
    rt.subagents > 0 ||
    rt.compactions > 0 ||
    rt.last_error ||
    rt.turn_started_at ||
    modeLabel(rt.permission_mode);
  return live ? rt : null;
}

// Must match what renderSessionSection draws, or the popup clips or gapes.
function sessionSectionHeight(entry, kind) {
  const rt = entry?.runtime;
  const sid = SESSION_ACTIONS[kind] ? entry?.session_id : null;
  if (!rt && !sid) return 0;
  let h = 44; // padding, title row, gaps
  if (rt?.blocker) h += 26;
  if (rt?.tool) h += 20;
  if (rt?.last_error) h += 20;
  if (runtimeChips(rt).length > 0) h += 20;
  if (sid) h += 32;
  return h;
}

function runtimeChips(rt) {
  if (!rt) return [];
  const chips = [];
  if (rt.subagents > 0) {
    chips.push({
      text: `${rt.subagents} subagent${rt.subagents > 1 ? "s" : ""}${rt.subagent_types ? ` · ${rt.subagent_types}` : ""}`,
      tone: "working",
    });
  }
  if (rt.compactions > 0) chips.push({ text: `compacted ×${rt.compactions}`, tone: "muted" });
  const mode = modeLabel(rt.permission_mode);
  if (mode) chips.push({ text: mode, tone: /bypass|never|full/i.test(rt.permission_mode) ? "blocked" : "accent" });
  return chips;
}

function formatElapsed(sinceSec) {
  if (!Number.isFinite(sinceSec)) return "";
  const s = Math.max(0, Math.floor(Date.now() / 1000 - sinceSec));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m${String(s % 60).padStart(2, "0")}s`;
  return `${Math.floor(s / 3600)}h${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}m`;
}

// Claude Code's permission_mode values. Codex sends the field too but does
// not document its values, so any other non-default value shows as sent.
const PERMISSION_MODE_LABELS = {
  plan: "plan mode",
  acceptEdits: "accept edits",
  auto: "auto mode",
  dontAsk: "don't ask",
  bypassPermissions: "bypass perms",
};

function modeLabel(mode) {
  if (!mode || mode === "default") return null;
  return PERMISSION_MODE_LABELS[mode] ?? String(mode);
}

function areLimitsEnabled() {
  if (String(layoutOptions()?.agent_limits ?? "show") === "hide") return false;
  if (shared("herdr.agent_limits") === "off") return false;
  return true;
}

function pressureTone(t, pct, high = 90, warn = 75) {
  const p = Number(pct ?? 0);
  if (p >= high) return t.blocked;
  if (p >= warn) return t.working;
  if (p >= 50) return t.foreground;
  return t.muted;
}

function codexWindowLabel(minutes) {
  const m = Number(minutes);
  if (!Number.isFinite(m) || m <= 0) return "quota";
  if (m === 300) return "5h";
  if (m === 10080) return "7d";
  if (m === 1440) return "24h";
  if (m >= 1440 && m % 1440 === 0) return `${m / 1440}d`;
  if (m >= 60 && m % 60 === 0) return `${m / 60}h`;
  return `${m}m`;
}

function agyBucketLabel(bucket) {
  const w = String(bucket?.window ?? "").toLowerCase();
  if (w === "5h" || w === "five_hour") return "5h";
  if (w === "weekly" || w === "7d") return "7d";
  const id = String(bucket?.id ?? "");
  if (id.includes("5h")) return "5h";
  if (id.includes("weekly") || id.includes("7d")) return "7d";
  return w || id.replace(/^gemini-/, "") || "quota";
}

function selectAgyGroup(groups, modelHint) {
  if (!Array.isArray(groups) || groups.length === 0) return null;
  const m = String(modelHint ?? "").toLowerCase();
  if (m && /(claude|opus|sonnet|haiku|gpt)/.test(m)) {
    const match = groups.find((g) => /claude|gpt/i.test(`${g.name} ${g.description ?? ""}`));
    if (match) return match;
  }
  return groups[0];
}

function windowSortRank(label) {
  const s = String(label ?? "").toLowerCase();
  if (s === "mo" || s === "monthly") return 43200;
  const m = s.match(/^(\d+)([mhd])$/);
  if (!m) return 999999;
  const n = Number(m[1]);
  return m[2] === "m" ? n : m[2] === "h" ? n * 60 : n * 1440;
}

function providerDisplayName(providerId) {
  const id = String(providerId ?? "");
  if (id === "opencode-go") return "OpenCode Go";
  if (id === "opencode") return "OpenCode";
  return id || null;
}

function activeLimitsFor(entry) {
  if (!entry) return [];
  const nowSec = Math.floor(Date.now() / 1000);
  return (entry.limits ?? [])
    .filter((l) => !l.resets_at || l.resets_at > nowSec)
    .sort((a, b) => windowSortRank(a.label) - windowSortRank(b.label));
}

function programBadge(t, prog) {
  const bg = prog?.tile ?? t.raised;
  const fg = prog?.color ?? t.foreground;
  return h_flex()
    .size(26)
    .flex_none()
    .items_center()
    .justify_center()
    .rounded(6)
    .bg(bg)
    .border(1)
    .border_color(t.border)
    .when(Boolean(prog?.icon), (el) =>
      el.child(
        prog.tint
          ? svg(prog.icon).size(14).text_color(fg)
          : image(prog.icon).w(14).h(14),
      ),
    );
}

export default class DevPulse extends View {
  init(_props, cx) {
    const p = props() ?? {};
    this.popup = p.popup ?? null;
    this.overlay = p.overlay ?? null;
    this.header = Boolean(p.header);

    this.aw = readCached("dev-pulse.aw", {
      online: false,
      installed: false,
      todaySec: 0,
      goalHours: GOAL_HOURS,
      apps: [],
      afkBucket: "",
      winBucket: "",
    });
    this.hs = readCached("dev-pulse.hs", {
      installed: false,
      online: false,
      status: "offline",
      apiUrl: DEFAULT_HS_API,
      uiUrl: DEFAULT_HS_UI,
      dbMs: null,
      banks: [],
    });
    this.memProvider = p.provider ?? null;
    this.memStatus = new Map();
    this.memPending = new Set();
    this.git = readCached("dev-pulse.git", {
      isRepo: false,
      cwd: "",
      machine: null,
      branch: "",
      ahead: 0,
      behind: 0,
      staged: 0,
      unstaged: 0,
      untracked: 0,
      conflicts: 0,
      added: 0,
      removed: 0,
      filesChanged: 0,
      pr: null,
    });

    this.machineCfgCache = new Map();
    this.sessionBankCache = new Map();
    this.agyUsageCache = new Map();
    this.codexRolloutCache = new Map();
    this.opencodeLimitsCache = new Map();
    this.opencodeStatsCache = new Map();
    this.opencodeSessionsCache = new Map();
    this.ghPrCache = new Map();
    this.costHistory = new Map();
    this.telemetry = {};
    this.lastTelemetryDigest = "";
    this.lastBlockedBadge = null;
    this.refreshInFlight = false;
    this.resolvingKey = null;

    if (checking() || this.popup) return;

    this.refresh(cx);
    cx.timer.every(TELEMETRY_REFRESH_MS, (cx) => {
      if (win()?.visible !== false) this.refresh(cx);
    });
    this.watchTelemetry(cx);
    cx.spawn(async (cx) => {
      for (;;) {
        const cmd = await nextCommand();
        if (cmd === "hindsight" && this.shouldShowHindsight()) {
          if (this.memProvider) this.openMemoryPopup();
          else this.openHindsightPopup();
          cx.notify();
        } else if (cmd === "workhours" && this.shouldShowWorkHours()) {
          this.openWorkHoursPopup();
          cx.notify();
        } else if (cmd === "telemetry") {
          this.openTelemetryPopup();
          cx.notify();
        } else if (cmd === "toggle-limits") {
          this.toggleLimits();
          cx.notify();
        } else if (cmd === "git" && this.git?.isRepo) {
          this.openGitPopup();
          cx.notify();
        } else if (cmd === "look") {
          this.openLook();
        } else if (cmd === "next-blocked") {
          this.focusStatus("blocked");
        }
      }
    });
  }

  // The panel lives with the dock's other dialogs.
  openLook() {
    openOverlay({ mod: "agent-dock", kind: "dialog", width: 600, height: 640, props: { part: "look" } });
  }

  toggleLimits() {
    const next = shared("herdr.agent_limits") === "off" ? "on" : "off";
    setShared("herdr.agent_limits", next);
  }

  resolveFocusedAgent() {
    const list = agents();
    if (!list.length) return null;
    const foc = focused();
    const activeSpace = spaces().find((s) => s.active) ?? spaces()[0] ?? null;
    const activeTab = activeSpace?.tabs?.find((tb) => tb.active);
    const paneMatch = foc?.pane ? panes().find((p) => p.pane === foc.pane) : null;
    return (
      (foc?.terminal && list.find((a) => a.address === foc.terminal)) ||
      (foc?.agent && list.find((a) => a.address === foc.agent)) ||
      (paneMatch?.terminal && list.find((a) => a.address === paneMatch.terminal)) ||
      (foc?.pane && list.find((a) => a.pane === foc.pane)) ||
      list.find((a) => a.focused) ||
      (activeTab && list.find((a) => a.tab === activeTab.id)) ||
      null
    );
  }

  openWorkHoursPopup() {
    openOverlay({
      mod: "dev-pulse",
      kind: "popup",
      width: 268,
      height: 230,
      props: { popup: "workhours", aw: this.aw },
    });
  }

  currentCachedSession() {
    const target = this.currentSessionTarget();
    const cacheKey = `${target.machine ?? "local"}|${target.cwd}`;
    return this.sessionBankCache.get(cacheKey) ?? readCached("dev-pulse.session", null);
  }

  openHindsightPopup() {
    const session = this.currentCachedSession();
    const activeBankId = session?.state === "active" ? session.bankId : null;
    const otherBanksCount = (this.hs.banks ?? []).filter((b) => b.id !== activeBankId).length;
    const hsPopupHeight = !this.hs.online
      ? 156
      : (activeBankId ? 216 : 164) + (otherBanksCount > 0 ? 32 + Math.min(3, otherBanksCount) * 28 : 0);
    openOverlay({
      mod: "dev-pulse",
      kind: "popup",
      width: 304,
      height: hsPopupHeight,
      props: { popup: "hindsight", hs: this.hs, session },
    });
  }

  openTelemetryPopup() {
    const agent = this.resolveFocusedAgent();
    const entry = agent ? this.telemetry[agent.address] ?? null : null;
    const groups = entry?.limit_groups?.length ?? (activeLimitsFor(entry).length > 0 ? 1 : 0);
    const limitRows = entry?.limit_groups?.reduce((acc, g) => acc + g.buckets.length, 0) ?? activeLimitsFor(entry).length;
    const hasCtx = Boolean(entry?.context || entry?.cache || entry?.opencode?.decode_tok_s);
    const hasCost = Boolean(entry?.cost || entry?.turn || entry?.subagents || entry?.diff);
    const oc = entry?.opencode;
    const hasOcRuntime = Boolean(
      oc &&
        (oc.blocker ||
          oc.mcp ||
          oc.internal_subagents > 0 ||
          oc.bg_shells > 0 ||
          oc.running_jobs > 0 ||
          oc.queued_prompts > 0 ||
          oc.share_url),
    );
    const hasOcStats = Boolean(entry?.opencode_stats);
    let height = 148;
    if (areLimitsEnabled() && quotaAgentKind(agent)) {
      height += limitRows > 0 ? 48 + groups * 20 + limitRows * 26 : 58;
      if (entry?.spend) height += 30;
      if (entry?.usage_url) height += 34;
    } else if (quotaAgentKind(agent)) {
      height += 54;
    }
    if (hasCtx) height += 116;
    if (hasOcRuntime) height += 108;
    if (hasOcStats) height += 112;
    if (hasCost) height += 84;
    height += sessionSectionHeight(entry, quotaAgentKind(agent));
    height = Math.max(180, Math.min(600, height));
    openOverlay({
      mod: "dev-pulse",
      kind: "popup",
      width: 332,
      height,
      props: {
        popup: "telemetry",
        agentAddress: agent?.address ?? null,
        entry,
      },
    });
  }

  openGitPopup() {
    const g = this.git;
    const failing = g?.pr?.checks?.failingNames?.length ?? 0;
    let height = 216;
    if (g?.pr) height += 116 + Math.min(2, failing) * 18;
    openOverlay({
      mod: "dev-pulse",
      kind: "popup",
      width: 312,
      height: Math.min(400, height),
      props: { popup: "git", git: g },
    });
  }

  refresh(cx) {
    if (this.refreshInFlight) return;
    this.refreshInFlight = true;
    cx.spawn(async (cx) => {
      try {
        this.machineCfgCache.clear();
        this.sessionBankCache.clear();
        const enabled = layoutOptions().hindsight !== "hide";
        const provider = enabled ? await this.loadMemoryProvider() : null;
        if (JSON.stringify(provider) !== JSON.stringify(this.memProvider)) {
          this.memProvider = provider;
          this.memStatus.clear();
        }
        await Promise.all([
          layoutOptions().hours === false ? null : this.fetchWorkHours(),
          enabled && !this.memProvider ? this.fetchHindsight() : null,
          this.fetchAgentTelemetry(),
          this.fetchWorkspaceGit(),
        ]);
      } finally {
        this.refreshInFlight = false;
        cx.notify();
      }
    });
  }

  // This machine's sidecars change the moment an agent does something (a
  // Claude hook on every tool call), so watching their folder lets the pill
  // and popup follow within a second instead of on the 25s poll. Remote
  // machines' sidecars still arrive with the poll.
  watchTelemetry(cx) {
    const homeDir = home();
    if (!homeDir) return;
    const dir = joinMachinePath(homeDir, [".cache", "herdr-telemetry"], win()?.platform === "windows");
    cx.spawn(async (cx) => {
      for (;;) {
        try {
          const changed = await watchFolder(dir);
          // [] means the watch was released or reclaimed; don't spin on it.
          if (!changed || changed.length === 0) {
            await cx.sleep(TELEMETRY_REFRESH_MS);
            continue;
          }
        } catch {
          // No agent has written a sidecar yet, so the folder may not exist.
          await cx.sleep(TELEMETRY_REFRESH_MS);
          continue;
        }
        await cx.sleep(TELEMETRY_WATCH_DEBOUNCE_MS);
        if (this.refreshInFlight || this.telemetryOnlyInFlight || win()?.visible === false) continue;
        this.telemetryOnlyInFlight = true;
        try {
          await this.fetchAgentTelemetry();
        } catch {
          // The next change or the poll tries again.
        } finally {
          this.telemetryOnlyInFlight = false;
        }
        cx.notify();
      }
    });
  }

  async loadMachineHome(machine) {
    if (!machine) return home() || "";
    try {
      const res = await exec("sh", ["-c", 'printf "%s" "$HOME"'], { on: machine, timeout: 3000 });
      return res.code === 0 ? res.stdout.trim() : "";
    } catch {
      return "";
    }
  }

  async loadMachineHindsightConfig(machine) {
    const key = machine ?? "local";
    if (this.machineCfgCache.has(key)) return this.machineCfgCache.get(key);

    let homeDir = "";
    let rawJson = null;
    try {
      if (!machine) {
        homeDir = home() || "";
        if (homeDir) {
          const sep = homeDir.includes("\\") ? "\\" : "/";
          rawJson = await readTextFile(`${homeDir.replace(/[\\/]+$/, "")}${sep}.hindsight${sep}coding-agent.json`);
        }
      } else {
        const res = await exec(
          "sh",
          ["-c", 'printf "%s\\n" "$HOME"; cat "$HOME/.hindsight/coding-agent.json" 2>/dev/null || true'],
          { on: machine, timeout: 3000 },
        );
        if (res.code === 0 && res.stdout) {
          const nl = res.stdout.indexOf("\n");
          if (nl >= 0) {
            homeDir = res.stdout.slice(0, nl).trim();
            const rest = res.stdout.slice(nl + 1).trim();
            if (rest.startsWith("{")) rawJson = rest;
          } else {
            homeDir = res.stdout.trim();
          }
        }
      }
    } catch {
      // Machine unreachable or config absent.
    }

    let cfg = null;
    if (rawJson) {
      try {
        const parsed = JSON.parse(rawJson);
        if (parsed && typeof parsed === "object") cfg = parsed;
      } catch {
        cfg = null;
      }
    }

    const result = { homeDir, cfg, present: Boolean(cfg) };
    this.machineCfgCache.set(key, result);
    return result;
  }

  async fetchAgyUsageForMachine(machine) {
    const key = machine ?? "local";
    const cached = this.agyUsageCache.get(key);
    if (cached && Date.now() - cached.at < AGY_USAGE_TTL_MS) return cached.groups;
    try {
      const res = await exec("agy", ["usage", "--json"], { on: machine, timeout: 6000 });
      if (res.code !== 0 || !res.stdout) return cached?.groups ?? [];
      const parsed = JSON.parse(res.stdout);
      const rawGroups = parsed?.command?.data?.groups ?? [];
      const nowSec = Math.floor(Date.now() / 1000);
      const groups = rawGroups
        .map((g) => {
          const buckets = (g.buckets ?? [])
            .filter((b) => !b.disabled && typeof b.remaining_fraction === "number")
            .map((b) => {
              const resetsAt = b.reset_time ? Math.floor(Date.parse(b.reset_time) / 1000) : null;
              const usedPct = Math.max(0, Math.min(100, Math.round((1 - b.remaining_fraction) * 100)));
              return {
                id: String(b.id ?? ""),
                label: agyBucketLabel(b),
                group: String(g.name ?? ""),
                used_pct: usedPct,
                resets_at: Number.isFinite(resetsAt) ? resetsAt : null,
              };
            })
            .filter((b) => !b.resets_at || b.resets_at > nowSec)
            .sort((a, b) => windowSortRank(a.label) - windowSortRank(b.label));
          return {
            name: String(g.name ?? ""),
            description: String(g.description ?? ""),
            buckets,
          };
        })
        .filter((g) => g.buckets.length > 0);
      this.agyUsageCache.set(key, { at: Date.now(), groups });
      return groups;
    } catch {
      return cached?.groups ?? [];
    }
  }

  async fetchCodexRolloutsForMachine(machine) {
    const key = machine ?? "local";
    const cached = this.codexRolloutCache.get(key);
    if (cached && Date.now() - cached.at < TELEMETRY_REFRESH_MS - 2000) return cached.rows;
    try {
      const isWinLocal = !machine && win()?.platform === "windows";
      const res = isWinLocal
        ? await exec("powershell.exe", ["-NoProfile", "-Command", CODEX_PS_SCRIPT], { timeout: 5000 })
        : await exec("sh", ["-c", CODEX_SH_SCRIPT], { on: machine, timeout: 5000 });
      if (res.code !== 0 || !res.stdout) return cached?.rows ?? [];
      const parsed = JSON.parse(res.stdout.trim());
      const rows = Array.isArray(parsed) ? parsed : [parsed];
      this.codexRolloutCache.set(key, { at: Date.now(), rows });
      return rows;
    } catch {
      return cached?.rows ?? [];
    }
  }

  async fetchOpenCodeLimitsForMachine(machine) {
    const key = machine ?? "local";
    const cached = this.opencodeLimitsCache.get(key);
    if (cached && Date.now() - cached.at < OPENCODE_LIMITS_TTL_MS) return cached.data;
    try {
      const isWinLocal = !machine && win()?.platform === "windows";
      const res = isWinLocal
        ? await exec("opencode", ["api", "GET", "/api/experimental/usage/limits"], { timeout: 5000 })
        : await exec(
            "sh",
            ["-c", `${OPENCODE_PATH_PREFIX} opencode api GET /api/experimental/usage/limits`],
            { on: machine, timeout: 5000 },
          );
      if (res.code !== 0 || !res.stdout) return cached?.data ?? null;
      const parsed = JSON.parse(res.stdout.trim());
      const data = parsed?.data ?? null;
      this.opencodeLimitsCache.set(key, { at: Date.now(), data });
      return data;
    } catch {
      return cached?.data ?? null;
    }
  }

  async fetchOpenCodeStatsForMachine(machine) {
    const key = machine ?? "local";
    const cached = this.opencodeStatsCache.get(key);
    if (cached && Date.now() - cached.at < OPENCODE_STATS_TTL_MS) return cached.stats;
    try {
      const isWinLocal = !machine && win()?.platform === "windows";
      const res = isWinLocal
        ? await exec("opencode", ["stats", "--days", "7", "--full", "--limit", "4", "--json"], { timeout: 5000 })
        : await exec(
            "sh",
            ["-c", `${OPENCODE_PATH_PREFIX} opencode stats --days 7 --full --limit 4 --json`],
            { on: machine, timeout: 5000 },
          );
      if (res.code !== 0 || !res.stdout) return cached?.stats ?? null;
      const raw = JSON.parse(res.stdout.trim());
      const totals = raw?.tools?.totals ?? {};
      const calls = Number(totals.calls ?? 0);
      const succeeded = Number(totals.succeeded ?? 0);
      const failed = Number(totals.failed ?? 0);
      const stats = {
        streak: Number(raw?.streak ?? 0),
        activeDays: Number(raw?.activeDays ?? 0),
        sessions: Number(raw?.sessions ?? 0),
        steps: Number(raw?.steps ?? 0),
        tools: {
          calls,
          succeeded,
          failed,
          success_pct: calls > 0 ? Math.round((succeeded * 100) / calls) : null,
          top: (raw?.tools?.usage ?? []).slice(0, 3).map((u) => ({
            name: String(u.name ?? ""),
            calls: Number(u.calls ?? 0),
            failed: Number(u.failed ?? 0),
            p50: Number.isFinite(u.durationP50) ? Math.round(u.durationP50) : null,
          })),
        },
        models: (raw?.models ?? []).slice(0, 3).map((m) => ({
          id: String(m?.model?.id ?? ""),
          providerID: String(m?.model?.providerID ?? ""),
          steps: Number(m?.steps ?? 0),
          tokens:
            Number(m?.tokens?.input ?? 0) +
            Number(m?.tokens?.output ?? 0) +
            Number(m?.tokens?.reasoning ?? 0) +
            Number(m?.tokens?.cache?.read ?? 0),
        })),
      };
      this.opencodeStatsCache.set(key, { at: Date.now(), stats });
      return stats;
    } catch {
      return cached?.stats ?? null;
    }
  }

  async fetchOpenCodeSessionsForMachine(machine) {
    const key = machine ?? "local";
    const cached = this.opencodeSessionsCache.get(key);
    if (cached && Date.now() - cached.at < TELEMETRY_REFRESH_MS - 2000) return cached.rows;
    try {
      const isWinLocal = !machine && win()?.platform === "windows";
      if (isWinLocal) return cached?.rows ?? [];
      const res = await exec("sh", ["-c", OPENCODE_SESSIONS_SH_SCRIPT], { on: machine, timeout: 4500 });
      if (res.code !== 0 || !res.stdout) return cached?.rows ?? [];
      const parsed = JSON.parse(res.stdout.trim());
      const rows = Array.isArray(parsed) ? parsed : [];
      this.opencodeSessionsCache.set(key, { at: Date.now(), rows });
      return rows;
    } catch {
      return cached?.rows ?? [];
    }
  }

  recordCostSample(address, usd) {
    if (!Number.isFinite(usd) || usd < 0) return { burnRate: null, spark: [] };
    const now = Date.now();
    const list = this.costHistory.get(address) ?? [];
    const last = list[list.length - 1];
    if (!last || Math.abs(last.usd - usd) >= 0.0005 || now - last.ts >= 60000) {
      list.push({ ts: now, usd });
      const cutoff = now - 60 * 60 * 1000;
      const trimmed = list.filter((p) => p.ts >= cutoff).slice(-16);
      this.costHistory.set(address, trimmed);
    }
    const samples = this.costHistory.get(address) ?? [];
    let burnRate = null;
    if (samples.length >= 2) {
      const first = samples[0];
      const latest = samples[samples.length - 1];
      const spanHours = (latest.ts - first.ts) / 3600000;
      const delta = latest.usd - first.usd;
      if (spanHours >= 90 / 3600 && delta >= 0) {
        burnRate = delta / spanHours;
      }
    }
    const spark = [];
    for (let i = 1; i < samples.length && spark.length < 10; i++) {
      const d = samples[i].usd - samples[i - 1].usd;
      if (d >= 0) spark.push(d);
    }
    return { burnRate, spark };
  }

  async fetchAgentTelemetry() {
    const agentList = agents();
    const allPanes = panes();
    const allSpaces = spaces();
    const allTerms = terminals();

    const spaceMap = new Map(allSpaces.map((s) => [s.id, s]));
    const paneMap = new Map(allPanes.map((p) => [p.pane, p]));
    const termMap = new Map(allTerms.map((tr) => [tr.address, tr]));
    const subCountMap = new Map();
    for (const tr of allTerms) {
      if (tr.parent) {
        subCountMap.set(tr.parent, (subCountMap.get(tr.parent) ?? 0) + 1);
      }
    }

    const machinesNeedingAgy = new Set();
    const machinesNeedingCodex = new Set();
    const machinesNeedingOpenCode = new Set();
    const machineHomes = new Map();

    for (const a of agentList) {
      const kind = quotaAgentKind(a);
      if (!kind) continue;
      const sp = spaceMap.get(a.space);
      const machine = sp?.machine ?? (a.space.includes("/") ? a.space.split("/")[0] : null);
      const mKey = machine ?? "local";
      if (!machineHomes.has(mKey)) {
        machineHomes.set(mKey, await this.loadMachineHome(machine));
      }
      if (kind === "codex") machinesNeedingCodex.add(machine);
      if (kind === "antigravity") machinesNeedingAgy.add(machine);
      if (kind === "opencode") machinesNeedingOpenCode.add(machine);
    }

    const agyGroupsByMachine = new Map();
    const codexRolloutsByMachine = new Map();
    const openCodeLimitsByMachine = new Map();
    const openCodeStatsByMachine = new Map();
    const openCodeSessionsByMachine = new Map();

    await Promise.all([
      ...Array.from(machinesNeedingAgy).map(async (m) => {
        agyGroupsByMachine.set(m ?? "local", await this.fetchAgyUsageForMachine(m));
      }),
      ...Array.from(machinesNeedingCodex).map(async (m) => {
        codexRolloutsByMachine.set(m ?? "local", await this.fetchCodexRolloutsForMachine(m));
      }),
      ...Array.from(machinesNeedingOpenCode).map(async (m) => {
        const [lim, st, sess] = await Promise.all([
          this.fetchOpenCodeLimitsForMachine(m),
          this.fetchOpenCodeStatsForMachine(m),
          this.fetchOpenCodeSessionsForMachine(m),
        ]);
        openCodeLimitsByMachine.set(m ?? "local", lim);
        openCodeStatsByMachine.set(m ?? "local", st);
        openCodeSessionsByMachine.set(m ?? "local", sess);
      }),
    ]);

    // Count how many live Codex/OpenCode panes share the same machine+cwd so
    // per-session fallbacks are only attached when unambiguous.
    const codexCwdCounts = new Map();
    const openCodeCwdCounts = new Map();
    for (const a of agentList) {
      const kind = quotaAgentKind(a);
      if (kind !== "codex" && kind !== "opencode") continue;
      const sp = spaceMap.get(a.space);
      const pane = paneMap.get(a.pane);
      const machine = sp?.machine ?? (a.space.includes("/") ? a.space.split("/")[0] : null);
      const cwd = pane?.cwd || "";
      if (!cwd) continue;
      const ck = `${machine ?? "local"}|${normPath(cwd, !machine && win()?.platform === "windows")}`;
      const counts = kind === "codex" ? codexCwdCounts : openCodeCwdCounts;
      counts.set(ck, (counts.get(ck) ?? 0) + 1);
    }

    const nowSec = Math.floor(Date.now() / 1000);
    const byAddress = {};

    await Promise.all(
      agentList.map(async (a) => {
        const kind = quotaAgentKind(a);
        const sp = spaceMap.get(a.space);
        const pane = paneMap.get(a.pane);
        const term = termMap.get(a.address);
        const machine = sp?.machine ?? (a.space.includes("/") ? a.space.split("/")[0] : null);
        const mKey = machine ?? "local";
        const homeDir = machineHomes.get(mKey) ?? "";
        const isWinLocal = !machine && win()?.platform === "windows";
        const bareId = a.address.split("/").pop();
        const turnCount = Number(term?.turn ?? 0);
        const subagents = subCountMap.get(a.address) ?? 0;

        let entry = {
          kind,
          turn: turnCount,
          subagents,
          since: a.since ?? null,
          model: null,
          model_id: null,
          provider: null,
          provider_id: null,
          effort: null,
          mode: null,
          session_title: null,
          context: null,
          cache: null,
          limits: [],
          limit_groups: null,
          spend: null,
          usage_url: null,
          cost: null,
          burn_usd_hr: null,
          spark: [],
          diff: null,
          pr: null,
          opencode: null,
          opencode_stats: null,
          claude: null,
          antigravity: null,
          runtime: null,
          session_id: null,
          project_dir: null,
          agent_version: null,
        };

        let hasSidecar = false;
        if (kind && kind !== "codex" && homeDir && bareId) {
          const sidecarPath = joinMachinePath(
            homeDir,
            [".cache", "herdr-telemetry", `${bareId}.json`],
            isWinLocal,
          );
          try {
            const raw = await readTextFile(sidecarPath, { on: machine });
            if (raw) {
              const sc = JSON.parse(raw);
              const freshForTerm = !term?.created_ms || !sc?.ts || sc.ts * 1000 + 5000 >= term.created_ms;
              if (sc && sc.v === 1 && freshForTerm) {
                hasSidecar = true;
                entry.model = sc.model ?? null;
                entry.model_id = sc.model_id ?? null;
                entry.provider = sc.provider ?? null;
                entry.provider_id = sc.provider_id ?? null;
                entry.effort = sc.effort ?? null;
                entry.mode = sc.mode ?? null;
                entry.session_title = sc.session_title ?? null;
                entry.context = sc.context ?? null;
                entry.cache = sc.cache ?? null;
                entry.limits = (sc.limits ?? []).filter((l) => !l.resets_at || l.resets_at > nowSec);
                entry.spend = sc.spend && (!sc.spend.resets_at || sc.spend.resets_at > nowSec) ? sc.spend : null;
                entry.usage_url = sc.usage_url ?? null;
                entry.cost = sc.cost ?? null;
                entry.diff = sc.diff ?? null;
                entry.pr = sc.pr ?? null;
                entry.opencode = sc.opencode ?? null;
                entry.claude = sc.claude ?? null;
                entry.antigravity = sc.antigravity ?? null;
                entry.session_id = sc.session_id ?? null;
                entry.project_dir = sc.project_dir ?? null;
                entry.agent_version = sc.agent_version ?? null;
              }
            }
          } catch {
            // Sidecar absent or partial.
          }
        }

        // herdr/agent-activity.mjs (Claude Code, Codex and Antigravity hooks)
        // says what the session is doing right now, which a status line can't:
        // Herdr knows the agent is blocked, this says on what. Codex has no
        // status line sidecar, so this is also where its session id comes from.
        if ((kind === "claude" || kind === "codex" || kind === "antigravity") && homeDir && bareId) {
          let act = null;
          try {
            const raw = await readTextFile(
              joinMachinePath(homeDir, [".cache", "herdr-telemetry", `${bareId}.activity.json`], isWinLocal),
              { on: machine },
            );
            const parsed = raw ? JSON.parse(raw) : null;
            const freshForTerm = !term?.created_ms || !parsed?.ts || parsed.ts * 1000 + 5000 >= term.created_ms;
            // A file left by another harness in the same terminal says nothing about this one.
            if (parsed && freshForTerm && (!parsed.agent || parsed.agent === kind)) act = parsed;
          } catch {
            // Hooks not registered, or a write in progress.
          }
          entry.runtime = agentRuntimeFrom(act, entry);
          // Resume and fork work before the first status line run, too.
          if (!entry.session_id && act?.session_id) entry.session_id = act.session_id;
        }

        if (kind === "antigravity") {
          const groups = agyGroupsByMachine.get(mKey) ?? [];
          if (groups.length > 0) {
            entry.limit_groups = groups;
            if (entry.limits.length === 0) {
              const picked = selectAgyGroup(groups, entry.model || entry.model_id);
              if (picked) entry.limits = picked.buckets;
            }
          }
        }

        if (kind === "codex") {
          const rollouts = codexRolloutsByMachine.get(mKey) ?? [];
          const rlRow = rollouts.find((r) => r?.rate_limits);
          if (rlRow?.rate_limits) {
            const rl = rlRow.rate_limits;
            const wins = [];
            for (const w of [rl.primary, rl.secondary]) {
              if (!w || typeof w.used_percent !== "number") continue;
              if (w.resets_at && w.resets_at <= nowSec) continue;
              wins.push({
                id: codexWindowLabel(w.window_minutes),
                label: codexWindowLabel(w.window_minutes),
                group: rl.plan_type ? `Codex ${rl.plan_type}` : null,
                used_pct: Math.max(0, Math.min(100, Math.round(w.used_percent))),
                resets_at: w.resets_at ?? null,
              });
            }
            entry.limits = wins;
          }

          const paneCwd = pane?.cwd || "";
          const normPaneCwd = normPath(paneCwd, isWinLocal);
          const ck = `${mKey}|${normPaneCwd}`;
          if (normPaneCwd && codexCwdCounts.get(ck) === 1) {
            const match = rollouts.find((r) => normPath(r?.cwd, isWinLocal) === normPaneCwd);
            if (match) {
              entry.model = match.model ?? entry.model;
              entry.effort = match.effort ?? entry.effort;
              const info = match.info;
              const lastTok = info?.last_token_usage;
              const winSize = Number(info?.model_context_window ?? 0);
              const usedTok = Number(lastTok?.total_tokens ?? 0);
              if (winSize > 0 && usedTok > 0) {
                entry.context = {
                  pct: Math.min(100, Math.round((usedTok * 100) / winSize)),
                  used: usedTok,
                  limit: winSize,
                  window: winSize,
                  estimated_limit: false,
                };
              }
              const inTok = Number(lastTok?.input_tokens ?? 0);
              const cachedTok = Number(lastTok?.cached_input_tokens ?? 0);
              if (inTok > 0 && cachedTok > 0) {
                entry.cache = {
                  warm: null,
                  expires_at: null,
                  hit_pct: Math.min(100, Math.round((cachedTok * 100) / inTok)),
                  read_tokens: cachedTok,
                  recache_tokens: null,
                };
              }
            }
          }
        }

        if (kind === "opencode") {
          entry.opencode_stats = openCodeStatsByMachine.get(mKey) ?? null;

          if (!hasSidecar) {
            const sessions = openCodeSessionsByMachine.get(mKey) ?? [];
            const paneCwd = pane?.cwd || "";
            const normPaneCwd = normPath(paneCwd, isWinLocal);
            const ck = `${mKey}|${normPaneCwd}`;
            if (normPaneCwd && openCodeCwdCounts.get(ck) === 1) {
              const match = sessions.find((s) => normPath(s?.cwd, isWinLocal) === normPaneCwd);
              if (match) {
                const mod = match.model ?? {};
                entry.model = mod.id ?? null;
                entry.model_id = mod.id ?? null;
                entry.provider_id = mod.providerID ?? null;
                entry.provider = providerDisplayName(mod.providerID);
                entry.effort = mod.variant ?? null;
                entry.mode = match.agent ?? null;
                entry.session_title = match.title ?? null;
                if (Number(match.cost ?? 0) > 0) {
                  entry.cost = { usd: Number(match.cost), estimated: false };
                }
                if (match.added > 0 || match.removed > 0) {
                  entry.diff = { added: Number(match.added), removed: Number(match.removed) };
                }
                if (match.subagents > 0 || match.share_url) {
                  entry.opencode = {
                    decode_tok_s: null,
                    output_tokens: null,
                    reasoning_tokens: null,
                    mcp: null,
                    blocker: null,
                    internal_subagents: Number(match.subagents ?? 0),
                    bg_shells: 0,
                    running_jobs: 0,
                    queued_prompts: 0,
                    share_url: match.share_url ?? null,
                  };
                }
              }
            }
          }

          const ocLim = openCodeLimitsByMachine.get(mKey);
          if (ocLim) {
            const isGo = entry.provider_id === "opencode-go";
            const isConsole = entry.provider_id === "opencode";
            if ((isGo || isConsole) && !entry.usage_url && ocLim.workspace?.usageURL) {
              entry.usage_url = String(ocLim.workspace.usageURL);
            }
            if (isGo && entry.limits.length === 0 && ocLim.go) {
              const specs = [
                ["rolling", "5h"],
                ["weekly", "7d"],
                ["monthly", "mo"],
              ];
              const wins = [];
              for (const [k, label] of specs) {
                const m = ocLim.go[k];
                if (!m || typeof m.percent !== "number") continue;
                const rSec = m.resetsAt ? Math.floor(m.resetsAt / 1000) : null;
                if (rSec && rSec <= nowSec) continue;
                wins.push({
                  id: `go-${k}`,
                  label,
                  group: "OpenCode Go",
                  used_pct: Math.max(0, Math.min(100, Math.round(m.percent))),
                  resets_at: rSec,
                });
              }
              entry.limits = wins;
            }
            if (isConsole && !entry.spend && Array.isArray(ocLim.budgets)) {
              const cands = [];
              for (const b of ocLim.budgets) {
                if (typeof b?.limit !== "number" || b.limit <= 0) continue;
                const rSec = b.resetsAt ? Math.floor(b.resetsAt / 1000) : null;
                if (rSec && rSec <= nowSec) continue;
                let spent = null;
                if (b.coverage === "all") {
                  spent = Number(b.spent ?? 0);
                } else if (entry.model_id) {
                  const mm = (b.models ?? []).find(
                    (x) => x.modelID === entry.model_id && (!x.providerID || x.providerID === entry.provider_id),
                  );
                  if (mm) spent = b.per === "model" ? Number(mm.spent ?? 0) : Number(b.spent ?? 0);
                }
                if (spent === null) continue;
                cands.push({
                  left: Math.max(0, b.limit - spent),
                  spend: {
                    used_pct: Math.max(0, Math.min(100, Math.round((spent * 100) / b.limit))),
                    used_usd: spent,
                    limit_usd: b.limit,
                    period: "budget",
                    resets_at: rSec,
                  },
                });
              }
              cands.sort((x, y) => x.left - y.left);
              if (cands[0]) entry.spend = cands[0].spend;
            }
          }
        }

        if (entry.cost && typeof entry.cost.usd === "number") {
          const stats = this.recordCostSample(a.address, entry.cost.usd);
          entry.burn_usd_hr = stats.burnRate;
          entry.spark = stats.spark;
        }

        byAddress[a.address] = entry;
      }),
    );

    this.telemetry = byAddress;
    const digest = JSON.stringify(byAddress);
    if (digest !== this.lastTelemetryDigest) {
      this.lastTelemetryDigest = digest;
      setShared("herdr.telemetry", { updatedAt: Date.now(), byAddress });
    }
  }

  async fetchWorkspaceGit() {
    const target = this.currentSessionTarget();
    if (!target.cwd) {
      this.git = { ...this.git, isRepo: false };
      localStorage.setItem("dev-pulse.git", JSON.stringify(this.git));
      return;
    }

    try {
      const stRes = await exec(
        "git",
        ["-C", target.cwd, "--no-optional-locks", "status", "--porcelain=v2", "--branch"],
        { on: target.machine, timeout: 3500 },
      );
      if (stRes.code !== 0) {
        this.git = { ...this.git, isRepo: false, cwd: target.cwd, machine: target.machine };
        localStorage.setItem("dev-pulse.git", JSON.stringify(this.git));
        return;
      }

      let branch = "";
      let ahead = 0;
      let behind = 0;
      let staged = 0;
      let unstaged = 0;
      let untracked = 0;
      let conflicts = 0;

      for (const line of stRes.stdout.split(/\r?\n/)) {
        if (line.startsWith("# branch.head ")) {
          branch = line.slice(14).trim();
        } else if (line.startsWith("# branch.ab ")) {
          const m = line.match(/\+(\d+)\s+-(\d+)/);
          if (m) {
            ahead = Number(m[1]);
            behind = Number(m[2]);
          }
        } else if (line.startsWith("? ")) {
          untracked++;
        } else if (line.startsWith("u ")) {
          conflicts++;
        } else if (line.startsWith("1 ") || line.startsWith("2 ")) {
          const xy = line.slice(2, 4);
          if (xy[0] && xy[0] !== ".") staged++;
          if (xy[1] && xy[1] !== ".") unstaged++;
        }
      }

      let added = 0;
      let removed = 0;
      let filesChanged = 0;
      try {
        const diffRes = await exec(
          "git",
          ["-C", target.cwd, "--no-optional-locks", "diff", "--shortstat", "HEAD"],
          { on: target.machine, timeout: 3500 },
        );
        if (diffRes.code === 0 && diffRes.stdout) {
          const fm = diffRes.stdout.match(/(\d+)\s+files?\s+changed/);
          const am = diffRes.stdout.match(/(\d+)\s+insertions?\(\+\)/);
          const rm = diffRes.stdout.match(/(\d+)\s+deletions?\(-\)/);
          if (fm) filesChanged = Number(fm[1]);
          if (am) added = Number(am[1]);
          if (rm) removed = Number(rm[1]);
        }
      } catch {
        // Ignore unborn HEAD.
      }

      let pr = null;
      if (layoutOptions().checks !== false && branch && branch !== "(detached)" && branch !== "HEAD") {
        const prKey = `${target.machine ?? "local"}|${target.cwd}|${branch}`;
        const cachedPr = this.ghPrCache.get(prKey);
        if (cachedPr && Date.now() - cachedPr.at < GH_PR_TTL_MS) {
          pr = cachedPr.pr;
        } else {
          try {
            const prRes = await exec(
              "gh",
              ["pr", "view", "--json", "number,title,state,isDraft,reviewDecision,url,statusCheckRollup"],
              { cwd: target.cwd, on: target.machine, timeout: 5000 },
            );
            if (prRes.code === 0 && prRes.stdout) {
              const raw = JSON.parse(prRes.stdout);
              const rollup = Array.isArray(raw?.statusCheckRollup) ? raw.statusCheckRollup : [];
              let passing = 0;
              let failing = 0;
              let pending = 0;
              const failingNames = [];
              for (const ck of rollup) {
                const conc = String(ck?.conclusion ?? ck?.state ?? "").toUpperCase();
                const st = String(ck?.status ?? "").toUpperCase();
                if (["FAILURE", "TIMED_OUT", "ACTION_REQUIRED", "CANCELLED", "STARTUP_FAILURE", "ERROR"].includes(conc)) {
                  failing++;
                  const name = ck?.name || ck?.context;
                  if (name && failingNames.length < 3) failingNames.push(String(name));
                } else if (["IN_PROGRESS", "QUEUED", "PENDING", "WAITING", "REQUESTED"].includes(st) || conc === "PENDING") {
                  pending++;
                } else if (["SUCCESS", "NEUTRAL", "SKIPPED"].includes(conc)) {
                  passing++;
                }
              }
              pr = {
                number: Number(raw.number),
                title: String(raw.title ?? ""),
                state: String(raw.state ?? ""),
                isDraft: Boolean(raw.isDraft),
                review: String(raw.reviewDecision ?? ""),
                url: String(raw.url ?? ""),
                checks: { passing, failing, pending, total: rollup.length, failingNames },
              };
            }
          } catch {
            pr = null;
          }
          this.ghPrCache.set(prKey, { at: Date.now(), pr });
        }
      }

      this.git = {
        isRepo: true,
        cwd: target.cwd,
        machine: target.machine,
        branch,
        ahead,
        behind,
        staged,
        unstaged,
        untracked,
        conflicts,
        added,
        removed,
        filesChanged,
        pr,
      };
      localStorage.setItem("dev-pulse.git", JSON.stringify(this.git));
    } catch {
      this.git = { ...this.git, isRepo: false };
      localStorage.setItem("dev-pulse.git", JSON.stringify(this.git));
    }
  }

  async fetchWorkHours() {
    try {
      let { afkBucket, winBucket } = this.aw;
      if (!afkBucket) {
        const res = await fetch(`${AW_URL}/api/0/buckets/`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const buckets = await res.json();
        let bestTs = "";
        for (const [key, info] of Object.entries(buckets ?? {})) {
          if (key.startsWith("aw-watcher-afk_")) {
            const ts = String(info?.last_updated ?? info?.created ?? "");
            if (!afkBucket || ts >= bestTs) {
              afkBucket = key;
              bestTs = ts;
            }
          }
        }
        if (!afkBucket) throw new Error("No AFK bucket");
        const host = buckets[afkBucket]?.hostname;
        winBucket = "";
        for (const [key, info] of Object.entries(buckets ?? {})) {
          if (key.startsWith("aw-watcher-window_") && info?.hostname === host) {
            winBucket = key;
            break;
          }
        }
      }

      const now = new Date();
      const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();
      const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).toISOString();
      const query = [
        `afk = query_bucket("${afkBucket}");`,
        `not_afk = filter_keyvals(afk, "status", ["not-afk"]);`,
      ];
      if (winBucket) {
        query.push(
          `w = query_bucket("${winBucket}");`,
          `w = filter_period_intersect(w, not_afk);`,
          `by_app = merge_events_by_keys(w, ["app"]);`,
          `by_app = sort_by_duration(by_app);`,
          `RETURN = {"total": sum_durations(not_afk), "apps": limit_events(by_app, 5)};`,
        );
      } else {
        query.push(`RETURN = {"total": sum_durations(not_afk), "apps": []};`);
      }

      const qRes = await fetch(`${AW_URL}/api/0/query/`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ timeperiods: [`${start}/${end}`], query }),
      });
      if (!qRes.ok) {
        this.aw.afkBucket = "";
        this.aw.winBucket = "";
        throw new Error(`Query HTTP ${qRes.status}`);
      }
      const rows = await qRes.json();
      const item = Array.isArray(rows) && rows.length > 0 ? rows[0] : {};
      const apps = (item.apps ?? [])
        .filter((ev) => (ev?.duration ?? 0) >= 30)
        .map((ev) => ({
          name: cleanAppName(ev?.data?.app),
          sec: Number(ev?.duration ?? 0),
        }));

      this.aw = {
        online: true,
        installed: true,
        todaySec: Number(item.total ?? 0),
        goalHours: GOAL_HOURS,
        apps,
        afkBucket,
        winBucket,
      };
      localStorage.setItem("dev-pulse.aw", JSON.stringify(this.aw));
    } catch {
      this.aw = { ...this.aw, online: false };
      localStorage.setItem("dev-pulse.aw", JSON.stringify(this.aw));
    }
  }

  async fetchHindsight() {
    const localMeta = await this.loadMachineHindsightConfig(null);
    const activeSpace = spaces().find((s) => s.active);
    const activeMeta =
      activeSpace?.machine ? await this.loadMachineHindsightConfig(activeSpace.machine) : localMeta;

    const cfg = activeMeta.cfg ?? localMeta.cfg;
    const configured = Boolean(
      (localMeta.present && !localMeta.cfg?.disabled) || (activeMeta.present && !activeMeta.cfg?.disabled),
    );
    const apiUrl = String(cfg?.apiUrl ?? DEFAULT_HS_API).replace(/\/+$/, "") || DEFAULT_HS_API;
    const uiUrl = DEFAULT_HS_UI;

    try {
      const res = await fetch(`${apiUrl}/health`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      let banks = [];
      try {
        const bRes = await fetch(`${apiUrl}/v1/default/banks`);
        if (bRes.ok) {
          const bJson = await bRes.json();
          banks = (bJson?.banks ?? [])
            .map((b) => ({
              id: String(b.bank_id ?? b.name ?? ""),
              name: String(b.display_alias || b.name || b.bank_id || ""),
              facts: Number(b.fact_count ?? 0),
              updatedAt: b.last_write_at || b.updated_at || null,
            }))
            .filter((b) => Boolean(b.id))
            .sort((a, b) => String(b.updatedAt ?? "").localeCompare(String(a.updatedAt ?? "")));
        }
      } catch {
        banks = this.hs.banks ?? [];
      }

      this.hs = {
        installed: true,
        online: data?.status === "healthy",
        status: String(data?.status ?? "unknown"),
        apiUrl,
        uiUrl,
        dbMs: typeof data?.db_acquire_ms === "number" ? data.db_acquire_ms : null,
        banks,
      };
      localStorage.setItem("dev-pulse.hs", JSON.stringify(this.hs));
    } catch {
      this.hs = {
        ...this.hs,
        installed: configured,
        online: false,
        status: "offline",
        apiUrl,
        uiUrl,
      };
      localStorage.setItem("dev-pulse.hs", JSON.stringify(this.hs));
    }
  }

  currentSessionTarget() {
    const activeSpace = spaces().find((s) => s.active) ?? spaces()[0] ?? null;
    const foc = focused();
    const activeTab = activeSpace?.tabs?.find((tb) => tb.active);
    const tabPane =
      panes().find((p) => p.pane === foc?.pane && p.cwd) ??
      panes().find((p) => p.tab === activeTab?.id && p.focused && p.cwd) ??
      panes().find((p) => p.tab === activeTab?.id && p.cwd);
    const cwd = foc?.cwd || tabPane?.cwd || activeSpace?.folder || "";
    const machine = activeSpace?.machine ?? null;
    return { cwd, machine, spaceName: activeSpace?.name ?? "" };
  }

  ensureSessionBankResolved(target, cx) {
    if (checking() || this.popup || !target.cwd) return null;
    const cacheKey = `${target.machine ?? "local"}|${target.cwd}`;
    if (this.sessionBankCache.has(cacheKey)) {
      const resolved = this.sessionBankCache.get(cacheKey);
      localStorage.setItem("dev-pulse.session", JSON.stringify(resolved));
      return resolved;
    }
    if (this.resolvingKey === cacheKey) return readCached("dev-pulse.session", null);

    this.resolvingKey = cacheKey;
    cx.spawn(async (cx) => {
      try {
        const resolved = await this.resolveBankForTarget(target);
        this.sessionBankCache.set(cacheKey, resolved);
        localStorage.setItem("dev-pulse.session", JSON.stringify(resolved));
      } finally {
        if (this.resolvingKey === cacheKey) this.resolvingKey = null;
        cx.notify();
      }
    });
    return readCached("dev-pulse.session", null);
  }

  async resolveBankForTarget({ cwd, machine }) {
    const caseInsensitive = !machine && /^[A-Za-z]:[\\/]/.test(cwd);
    const meta = await this.loadMachineHindsightConfig(machine);
    const cfg = meta.cfg;
    const homeDir = meta.homeDir;

    let mainRoot = cwd;
    try {
      const git = await exec("git", ["-C", cwd, "rev-parse", "--show-toplevel", "--git-common-dir"], {
        on: machine,
        timeout: 3000,
      });
      if (git.code === 0 && git.stdout) {
        const lines = git.stdout
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
        const top = lines[0] || cwd;
        let common = lines[1] || "";
        if (common) {
          const isAbs = /^[A-Za-z]:[\\/]/.test(common) || common.startsWith("/");
          if (!isAbs) common = `${normPath(top)}/${normPath(common)}`;
          const normCommon = normPath(common);
          const wtIdx = normCommon.lastIndexOf("/.git/worktrees/");
          if (wtIdx > 0) {
            mainRoot = normCommon.slice(0, wtIdx);
          } else if (normCommon.endsWith("/.git")) {
            mainRoot = normCommon.slice(0, -5);
          } else {
            mainRoot = top;
          }
        } else {
          mainRoot = top;
        }
      }
    } catch {
      mainRoot = cwd;
    }

    const project = normPath(mainRoot).split("/").filter(Boolean).pop() || "";

    if (!cfg) {
      const candidate = project ? `coding-agent::${project.replace(/^\./, "")}` : null;
      const found = candidate && (this.hs.banks ?? []).find((b) => b.id === candidate);
      return found
        ? { state: "active", bankId: found.id, project, cwd }
        : { state: "unconfigured", bankId: null, project, cwd };
    }

    if (cfg.disabled === true) {
      return { state: "disabled", bankId: null, project, cwd };
    }

    let mappedBank = null;
    let bestPrefixLen = -1;
    if (cfg.mapPathToBank && typeof cfg.mapPathToBank === "object") {
      for (const [rawPrefix, bankName] of Object.entries(cfg.mapPathToBank)) {
        const expanded = expandTilde(rawPrefix, homeDir);
        if (
          pathHasPrefix(cwd, expanded, caseInsensitive) ||
          (cfg.resolveWorktrees !== false && pathHasPrefix(mainRoot, expanded, caseInsensitive))
        ) {
          const len = normPath(expanded).length;
          if (len > bestPrefixLen && typeof bankName === "string" && bankName) {
            bestPrefixLen = len;
            mappedBank = bankName;
          }
        }
      }
    }

    if (!mappedBank && cfg.optInOnly === true) {
      const optPaths = Array.isArray(cfg.optInPaths) ? cfg.optInPaths : [];
      const approved = optPaths.some((rawPrefix) => {
        const expanded = expandTilde(rawPrefix, homeDir);
        return (
          pathHasPrefix(cwd, expanded, caseInsensitive) ||
          (cfg.resolveWorktrees !== false && pathHasPrefix(mainRoot, expanded, caseInsensitive))
        );
      });
      if (!approved) {
        return { state: "not-opted-in", bankId: null, project, cwd };
      }
    }

    let bankId = mappedBank;
    if (!bankId) {
      if (typeof cfg.bankId === "string" && cfg.bankId && cfg.dynamicBankId === false) {
        bankId = cfg.bankId;
      } else if (project) {
        const tpl = typeof cfg.bankIdTemplate === "string" && cfg.bankIdTemplate
          ? cfg.bankIdTemplate
          : "coding-agent::{gitProject}";
        bankId = tpl.replace(/\{gitProject\}/g, project);
      }
    }

    if (bankId && cfg.banks && typeof cfg.banks === "object" && cfg.banks[bankId]) {
      const override = cfg.banks[bankId];
      if (override?.disabled === true) {
        return { state: "disabled", bankId: null, project, cwd };
      }
      if (typeof override?.bank === "string" && override.bank) {
        bankId = override.bank;
      }
    }

    return bankId
      ? { state: "active", bankId, project, cwd }
      : { state: "none", bankId: null, project, cwd };
  }

  shouldShowHindsight() {
    const pref = String(layoutOptions()?.hindsight ?? "auto");
    if (pref === "hide") return false;
    if (pref === "show" || this.memProvider) return true;
    return Boolean(this.hs.installed || this.hs.online);
  }

  // The machine's memory provider from MEMORY_PROVIDER_FILE, or null when the
  // file is absent and Hindsight keeps the pill. A file that cannot be used
  // still returns a provider, so the pill shows the problem instead of
  // quietly falling back to Hindsight.
  async loadMemoryProvider() {
    const dir = String(appHome() ?? "").replace(/[\\/]+$/, "");
    if (!dir) return null;
    const sep = dir.includes("\\") ? "\\" : "/";
    const file = `${dir}${sep}${MEMORY_PROVIDER_FILE}`;
    let cfg;
    try {
      cfg = JSON.parse((await readTextFile(file)) ?? "null");
    } catch {
      return { name: "Memory", icon: null, command: [], error: `${file} is not valid JSON` };
    }
    return providerConfig(cfg, (part) => expandTilde(part, home()));
  }

  memoryKey(target) {
    return target.machine ? "" : target.cwd;
  }

  // The provider's answer for the pane's folder. It refreshes in the
  // background once older than MEMORY_PROVIDER_TTL_MS, so the bar never waits
  // on it. A pane on another machine gets the provider's general answer,
  // because the provider runs on this computer.
  ensureMemoryStatus(target, cx) {
    const provider = this.memProvider;
    if (!provider) return null;
    if (provider.error) {
      return { status: "Setup error", tone: "error", tooltip: provider.error, lines: [provider.error] };
    }
    const folder = this.memoryKey(target);
    const cached = this.memStatus.get(folder) ?? null;
    const fresh = cached && Date.now() - cached.at < MEMORY_PROVIDER_TTL_MS;
    if (!fresh && !checking() && !this.memPending.has(folder)) {
      this.memPending.add(folder);
      cx.spawn(async (cx) => {
        try {
          const data = await this.runMemoryProvider(provider, folder);
          if (this.memProvider === provider) {
            if (this.memStatus.size >= 64) this.memStatus.delete(this.memStatus.keys().next().value);
            this.memStatus.set(folder, { at: Date.now(), data });
          }
        } finally {
          this.memPending.delete(folder);
          cx.notify();
        }
      });
    }
    return cached?.data ?? null;
  }

  async runMemoryProvider(provider, folder) {
    const [program, ...args] = provider.command;
    try {
      return providerResult(await exec(program, folder ? [...args, folder] : args, { timeout: 10000 }));
    } catch {
      // stderr and parse errors can include private adapter output.
      const msg = "Check the local provider command and its JSON output.";
      return { status: "Unavailable", tone: "error", tooltip: `${provider.name}: ${msg}`, lines: [msg] };
    }
  }

  memoryTone(t, memory) {
    return t[MEMORY_TONES[memory?.tone] ?? "dim"] ?? t.dim;
  }

  openMemoryPopup() {
    const memory = this.memProvider?.error
      ? { status: "Setup error", tone: "error", lines: [this.memProvider.error] }
      : this.memStatus.get(this.memoryKey(this.currentSessionTarget()))?.data ?? null;
    const lines = Math.min(4, memory?.lines?.length ?? 0);
    const items = Math.min(4, memory?.items?.length ?? 0);
    // Padding, header and a little slack, then each section with the 10px gap
    // before it. Row heights are measured from the rendered popup, since the
    // UI font's line height sets them.
    const SECTION_GAP = 10;
    const card = memory?.title || lines
      ? 37 + (memory?.title ? 27 : 0) + lines * 25 + (memory?.link?.url ? 33 : 0)
      : 0;
    const height =
      55 +
      (memory ? 0 : SECTION_GAP + 18) +
      (card ? SECTION_GAP + card : 0) +
      (items ? SECTION_GAP + 17 + items * 28 : 0) +
      (memory?.command?.text ? SECTION_GAP + 54 : 0) +
      (memory?.footer?.url ? SECTION_GAP + 26 : 0);
    openOverlay({
      mod: "dev-pulse",
      kind: "popup",
      width: 320,
      height,
      props: { popup: "memory", memory, provider: { name: this.memProvider.name, icon: this.memProvider.icon } },
    });
  }

  renderMemoryPill(t, memory) {
    const name = this.memProvider?.name ?? "Memory";
    const label = memory?.label ? `${name} · ${memory.label}` : name;
    return own(
      h_flex()
        .id("dp-memory")
        .h(22)
        .px(7)
        .gap(5)
        .items_center()
        .rounded(6)
        .text_color(memory ? t.muted : t.dim)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .tooltip(memory?.tooltip || memory?.status || `${name}: checking`)
        .on_click(() => this.openMemoryPopup())
        .child(svg(this.memProvider?.icon || "mods/dev-pulse/brain.svg").size(12).text_color(this.memoryTone(t, memory)))
        .child(div().max_w(168).truncate().child(label)),
    );
  }

  // What a provider may print, every field optional:
  //   status   short badge text, such as "Saving"
  //   tone     ok | warn | error | off, for the dot and the badge
  //   label    shown after the provider's name in the bar
  //   tooltip  the bar's tooltip
  //   title, lines, link {label, url}   the pane's folder
  //   itemsTitle, items [{label, value, url}]   related entries, such as banks
  //   command {label, text}   a next step, copied on click
  //   footer {label, url}   the service's own page
  renderMemoryPopup(t) {
    const p = props() ?? {};
    const memory = p.memory ?? null;
    const provider = p.provider ?? this.memProvider ?? { name: "Memory", icon: null };
    const tone = this.memoryTone(t, memory);
    const lines = (memory?.lines ?? []).slice(0, 4).map(String);
    const items = (memory?.items ?? []).slice(0, 4);
    const copied = this.memCopiedAt && Date.now() - this.memCopiedAt < 2500;
    const openUrlAndClose = (url) => {
      if (this.overlay) closeOverlay(this.overlay);
      openExternalUrl(url);
    };
    const linkButton = (id, link, accent) =>
      own(
        h_flex()
          .id(id)
          .h(26)
          .px(10)
          .gap(6)
          .items_center()
          .justify_center()
          .rounded(6)
          .bg(accent ? withAlpha(t.accent, "24") : t.hover)
          .text_color(accent ? t.accent : t.foreground)
          .font_medium()
          .cursor_pointer()
          .hover((s) => s.bg(accent ? withAlpha(t.accent, "38") : t.selected))
          .on_click(() => openUrlAndClose(link.url))
          .child(String(link.label ?? "Open"))
          .child(svg("mods/dev-pulse/external.svg").size(12).text_color(accent ? t.accent : t.muted)),
      );

    return v_flex()
      .id("memory-popup")
      .size_full()
      .bg(t.popover)
      .p(14)
      .gap(10)
      .text_size(12)
      .child(
        h_flex()
          .items_center()
          .justify_between()
          .gap(8)
          .child(
            h_flex()
              .gap(7)
              .items_center()
              .min_w(0)
              .child(svg(provider.icon || "mods/dev-pulse/brain.svg").size(14).text_color(tone))
              .child(div().font_semibold().truncate().text_color(t.foreground).child(`${provider.name} Memory`)),
          )
          .when(Boolean(memory?.status), (el) =>
            el.child(
              div()
                .flex_none()
                .px(6)
                .py(2)
                .rounded(4)
                .bg(withAlpha(tone, "24"))
                .text_color(tone)
                .text_size(10.5)
                .font_semibold()
                .child(String(memory.status)),
            ),
          ),
      )
      .when(!memory, (el) => el.child(div().text_size(11.5).text_color(t.muted).child("Checking…")))
      .when(Boolean(memory?.title || lines.length), (el) =>
        el.child(
          v_flex()
            .p(10)
            .gap(7)
            .rounded(8)
            .bg(t.surface)
            .border(1)
            .border_color(memory?.tone === "ok" ? withAlpha(t.accent, "66") : t.border)
            .child(div().text_size(10.5).font_medium().text_color(t.dim).child("THIS FOLDER"))
            .when(Boolean(memory?.title), (cEl) =>
              cEl.child(
                div().text_size(12.5).font_semibold().truncate().text_color(t.foreground).child(String(memory.title)),
              ),
            )
            .children(
              lines.map((line, idx) => div().id(`mem-line-${idx}`).text_size(11).text_color(t.muted).truncate().child(line)),
            )
            .when(Boolean(memory?.link?.url), (cEl) => cEl.child(linkButton("mem-link", memory.link, true))),
        ),
      )
      .when(items.length > 0, (el) =>
        el.child(
          v_flex()
            .gap(4)
            .child(div().text_size(10.5).font_medium().text_color(t.dim).child(String(memory.itemsTitle ?? "RELATED")))
            .children(
              items.map((item, idx) =>
                own(
                  h_flex()
                    .id(`mem-item-${idx}`)
                    .h(24)
                    .px(8)
                    .gap(6)
                    .items_center()
                    .justify_between()
                    .rounded(5)
                    .when(Boolean(item?.url), (iEl) =>
                      iEl.cursor_pointer().hover((s) => s.bg(t.hover)).on_click(() => openUrlAndClose(item.url)),
                    )
                    .child(div().flex_1().truncate().text_size(11.5).text_color(t.muted).child(String(item?.label ?? "")))
                    .child(
                      h_flex()
                        .gap(4)
                        .items_center()
                        .flex_none()
                        .when(Boolean(item?.value), (vEl) =>
                          vEl.child(div().text_size(10.5).text_color(t.dim).child(String(item.value))),
                        )
                        .when(Boolean(item?.url), (vEl) =>
                          vEl.child(svg("mods/dev-pulse/external.svg").size(11).text_color(t.dim)),
                        ),
                    ),
                ),
              ),
            ),
        ),
      )
      .when(Boolean(memory?.command?.text), (el) =>
        el.child(
          own(
            v_flex()
              .id("mem-command")
              .p(8)
              .gap(3)
              .rounded(6)
              .bg(t.surface)
              .border(1)
              .border_color(t.border)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover))
              .tooltip("Copy the command")
              .on_click((_e, cx) => {
                cx.write_to_clipboard(String(memory.command.text));
                this.memCopiedAt = Date.now();
                cx.notify();
              })
              .child(
                h_flex()
                  .justify_between()
                  .child(div().text_size(10.5).text_color(t.dim).child(String(memory.command.label ?? "Next step")))
                  .child(div().text_size(10.5).text_color(copied ? t.done : t.dim).child(copied ? "Copied" : "Copy")),
              )
              .child(
                div()
                  .text_size(11.5)
                  .when(Boolean(settings()?.font), (fEl) => fEl.font_family(String(settings().font)))
                  .truncate()
                  .text_color(t.foreground)
                  .child(String(memory.command.text)),
              ),
          ),
        ),
      )
      .when(Boolean(memory?.footer?.url), (el) => el.child(linkButton("mem-footer", memory.footer, false)));
  }

  shouldShowWorkHours() {
    return Boolean(this.aw.installed || this.aw.online);
  }

  focusStatus(status) {
    const matching = agents()
      .filter((a) => a.status === status)
      .sort((a, b) => (a.since ?? Infinity) - (b.since ?? Infinity));
    if (!matching.length) return;
    const idx = matching.findIndex((a) => a.focused);
    const target = matching[(idx + 1) % matching.length];
    run("agent.focus", { terminal: target.address });
  }

  // Steps through every theme Herdr has that matches the current one's
  // lightness, in Herdr's own order, so a theme file added to themes/ joins
  // the cycle without a change here. A theme named like a layout belongs to
  // that layout alone, as in Herdr's own picker, so it stays out.
  cycleTheme() {
    const all = themes();
    const ownedByLayout = new Set(layouts());
    const current = String(settings()?.theme ?? "");
    const light = all.find((x) => x.name === current)?.light ?? false;
    const cycle = all.filter((x) => x.light === light && !ownedByLayout.has(x.name)).map((x) => x.name);
    if (!cycle.length) return;
    run("app.theme", { name: cycle[(cycle.indexOf(current) + 1) % cycle.length] });
  }

  renderWorkHoursPopup(t) {
    const aw = props()?.aw ?? readCached("dev-pulse.aw", this.aw);
    const goalSec = (aw.goalHours || GOAL_HOURS) * 3600;
    const pct = goalSec > 0 ? Math.min(100, Math.round((aw.todaySec / goalSec) * 100)) : 0;
    const barPx = Math.max(4, Math.round((pct / 100) * 236));
    const maxApp = Math.max(1, ...(aw.apps ?? []).map((a) => a.sec));

    return v_flex()
      .id("wh-popup")
      .size_full()
      .bg(t.popover)
      .p(14)
      .gap(10)
      .text_size(12)
      .child(
        h_flex()
          .items_center()
          .justify_between()
          .child(
            h_flex()
              .gap(7)
              .items_center()
              .child(svg("mods/dev-pulse/clock.svg").size(14).text_color(t.accent))
              .child(div().font_semibold().text_color(t.foreground).child("Work Hours Today")),
          )
          .child(
            div()
              .text_size(11)
              .text_color(aw.online ? t.done : t.dim)
              .child(aw.online ? `${pct}% of ${aw.goalHours}h` : "Offline"),
          ),
      )
      .child(
        div()
          .text_size(20)
          .font_semibold()
          .text_color(t.foreground)
          .child(aw.online ? formatDuration(aw.todaySec) : "--"),
      )
      .child(
        div()
          .w(236)
          .h(6)
          .rounded_full()
          .bg(t.hover)
          .child(
            div()
              .w(barPx)
              .h(6)
              .rounded_full()
              .bg(pct >= 100 ? t.done : t.accent),
          ),
      )
      .when((aw.apps ?? []).length > 0, (el) =>
        el.child(
          v_flex()
            .gap(6)
            .pt(4)
            .border_t(1)
            .border_color(t.border)
            .children(
              aw.apps.map((a, i) => {
                const w = Math.max(6, Math.round((a.sec / maxApp) * 90));
                return h_flex()
                  .id(`wh-app-${i}`)
                  .items_center()
                  .justify_between()
                  .gap(8)
                  .child(div().flex_1().truncate().text_color(t.muted).child(a.name))
                  .child(
                    div()
                      .w(90)
                      .h(4)
                      .rounded_full()
                      .bg(t.hover)
                      .child(div().w(w).h(4).rounded_full().bg(t.working)),
                  )
                  .child(div().w(48).text_color(t.dim).text_size(11).child(formatDuration(a.sec)));
              }),
            ),
        ),
      );
  }

  renderHindsightPopup(t) {
    const p = props() ?? {};
    const hs = p.hs ?? readCached("dev-pulse.hs", this.hs);
    const session = p.session ?? readCached("dev-pulse.session", null);
    const uiUrl = String(hs.uiUrl || DEFAULT_HS_UI).replace(/\/+$/, "");
    const activeBankId = session?.state === "active" ? session.bankId : null;
    const activeBankStats = activeBankId
      ? (hs.banks ?? []).find((b) => b.id === activeBankId) ?? null
      : null;
    const otherBanks = (hs.banks ?? []).filter((b) => b.id !== activeBankId).slice(0, 3);

    const openUrlAndClose = (url) => {
      if (this.overlay) closeOverlay(this.overlay);
      openExternalUrl(url);
    };

    return v_flex()
      .id("hs-popup")
      .size_full()
      .bg(t.popover)
      .p(14)
      .gap(10)
      .text_size(12)
      .child(
        h_flex()
          .items_center()
          .justify_between()
          .child(
            h_flex()
              .gap(7)
              .items_center()
              .child(svg("mods/dev-pulse/hindsight.svg").size(14).text_color(hs.online ? t.done : t.blocked))
              .child(div().font_semibold().text_color(t.foreground).child("Hindsight Memory")),
          )
          .child(
            div()
              .px(6)
              .py(2)
              .rounded(4)
              .bg(withAlpha(hs.online ? t.done : t.blocked, "24"))
              .text_color(hs.online ? t.done : t.blocked)
              .text_size(10.5)
              .font_semibold()
              .child(
                hs.online
                  ? hs.dbMs !== null
                    ? `Healthy · ${hs.dbMs}ms`
                    : "Healthy"
                  : "Offline",
              ),
          ),
      )
      .child(
        v_flex()
          .p(10)
          .gap(7)
          .rounded(8)
          .bg(t.surface)
          .border(1)
          .border_color(activeBankId ? withAlpha(t.accent, "66") : t.border)
          .child(div().text_size(10.5).font_medium().text_color(t.dim).child("CURRENT SESSION BANK"))
          .when(Boolean(activeBankId), (el) =>
            el
              .child(
                div()
                  .text_size(12.5)
                  .font_semibold()
                  .truncate()
                  .text_color(t.foreground)
                  .child(activeBankId),
              )
              .child(
                div()
                  .text_size(11)
                  .text_color(t.muted)
                  .child(
                    activeBankStats
                      ? `${activeBankStats.facts} memories${
                          activeBankStats.updatedAt
                            ? ` · updated ${formatRelativeIso(activeBankStats.updatedAt)}`
                            : ""
                        }`
                      : "Bank resolved from coding-agent.json (no memories stored yet)",
                  ),
              )
              .when(hs.online, (bEl) =>
                bEl.child(
                  own(
                    h_flex()
                      .id("hs-open-active-bank")
                      .h(26)
                      .px(10)
                      .gap(6)
                      .items_center()
                      .justify_center()
                      .rounded(6)
                      .bg(withAlpha(t.accent, "24"))
                      .text_color(t.accent)
                      .font_medium()
                      .cursor_pointer()
                      .hover((s) => s.bg(withAlpha(t.accent, "38")))
                      .on_click(() =>
                        openUrlAndClose(`${uiUrl}/banks/${encodeURIComponent(activeBankId)}`),
                      )
                      .child("Open Bank in Dashboard")
                      .child(svg("mods/dev-pulse/external.svg").size(12)),
                  ),
                ),
              ),
          )
          .when(!activeBankId, (el) =>
            el.child(
              div()
                .text_size(11.5)
                .text_color(t.muted)
                .child(
                  session?.state === "not-opted-in"
                    ? `Inactive for ${session.project || "this folder"} (not in optInPaths)`
                    : session?.state === "disabled"
                      ? "Disabled in coding-agent.json"
                      : "No active repository bank for this pane",
                ),
            ),
          ),
      )
      .when(hs.online && otherBanks.length > 0, (el) =>
        el.child(
          v_flex()
            .gap(4)
            .child(div().text_size(10.5).font_medium().text_color(t.dim).child("OTHER BANKS"))
            .children(
              otherBanks.map((b, idx) =>
                own(
                  h_flex()
                    .id(`hs-bank-${idx}`)
                    .h(24)
                    .px(8)
                    .gap(6)
                    .items_center()
                    .justify_between()
                    .rounded(5)
                    .cursor_pointer()
                    .hover((s) => s.bg(t.hover))
                    .on_click(() => openUrlAndClose(`${uiUrl}/banks/${encodeURIComponent(b.id)}`))
                    .child(div().flex_1().truncate().text_size(11.5).text_color(t.muted).child(b.id))
                    .child(
                      h_flex()
                        .gap(4)
                        .items_center()
                        .flex_none()
                        .child(div().text_size(10.5).text_color(t.dim).child(`${b.facts} mem`))
                        .child(svg("mods/dev-pulse/external.svg").size(11).text_color(t.dim)),
                    ),
                ),
              ),
            ),
        ),
      )
      .when(hs.online, (el) =>
        el.child(
          own(
            h_flex()
              .id("hs-open-dashboard")
              .h(26)
              .px(10)
              .gap(6)
              .items_center()
              .justify_center()
              .rounded(6)
              .bg(t.hover)
              .text_color(t.foreground)
              .cursor_pointer()
              .hover((s) => s.bg(t.selected))
              .on_click(() => openUrlAndClose(uiUrl))
              .child("Open Control Plane")
              .child(svg("mods/dev-pulse/external.svg").size(12).text_color(t.muted)),
          ),
        ),
      );
  }

  renderMeterRow(t, id, label, pct, suffix) {
    const clamped = Math.max(0, Math.min(100, Math.round(pct)));
    const barW = Math.max(3, Math.round((clamped / 100) * 116));
    const tone = pressureTone(t, clamped);
    const barTone = clamped >= 75 ? tone : t.accent;
    return h_flex()
      .id(id)
      .items_center()
      .justify_between()
      .gap(8)
      .child(div().w(44).text_size(11).text_color(t.muted).child(label))
      .child(
        div()
          .w(116)
          .h(5)
          .rounded_full()
          .bg(t.hover)
          .child(div().w(barW).h(5).rounded_full().bg(barTone)),
      )
      .child(
        h_flex()
          .gap(5)
          .items_center()
          .justify_end()
          .w(104)
          .child(div().text_size(11).font_semibold().text_color(tone).child(`${clamped}%`))
          .when(Boolean(suffix), (el) =>
            el.child(div().text_size(10.5).text_color(t.dim).child(suffix)),
          ),
      );
  }

  // Forks the session in a new tab beside the original (`claude --resume <id>
  // --fork-session`, `codex fork <id>`): the same conversation, branched, so
  // an idea can be tried without derailing the running one. Started in the
  // session's project folder, because harnesses keep sessions per project.
  async forkAgentSession(agent, entry, kind) {
    const actions = SESSION_ACTIONS[kind];
    const sid = entry?.session_id;
    if (!actions?.fork || !sid || !agent) return;
    const sp = spaces().find((s) => s.id === agent.space);
    const machine = sp?.machine ?? null;
    // The menu's own launch line for this agent, so wrappers and flags match.
    let base = [actions.bin];
    try {
      const known = await knownAgents({ on: machine });
      const entryForKind = known.find((k) => k.installed && quotaAgentKind({ program: { key: k.key } }) === kind);
      if (entryForKind?.run?.length) base = [...entryForKind.run];
    } catch {
      // Fall back to the binary on PATH.
    }
    const folder = entry?.project_dir || panes().find((p) => p.pane === agent.pane)?.cwd || undefined;
    run("tab.new", {
      name: `${agent.tab_name || actions.bin} fork`,
      space: agent.space,
      folder,
      argv: [...base, ...actions.fork(sid)],
    });
  }

  renderSessionSection(t, entry, agent, kind) {
    const rt = entry?.runtime ?? null;
    const actions = SESSION_ACTIONS[kind] ?? null;
    const sid = actions ? entry?.session_id ?? null : null;
    const chips = runtimeChips(rt);
    const title = [
      actions?.title ?? "SESSION",
      entry?.agent_version ? `v${entry.agent_version}` : null,
      entry?.claude?.output_style ?? null,
    ]
      .filter(Boolean)
      .join(" · ");
    const resumeCmd = sid ? [actions.bin, ...actions.resume(sid)].join(" ") : "";
    const copied = this.sessionCopiedAt && Date.now() - this.sessionCopiedAt < 2500;
    const button = (id, label, tooltip, onClick) =>
      own(
        h_flex()
          .id(id)
          .flex_1()
          .h(24)
          .px(8)
          .items_center()
          .justify_center()
          .rounded(6)
          .bg(t.hover)
          .text_color(t.foreground)
          .text_size(11)
          .cursor_pointer()
          .hover((s) => s.bg(t.selected))
          .tooltip(tooltip)
          .on_click(onClick)
          .child(label),
      );

    return v_flex()
      .p(10)
      .gap(6)
      .rounded(8)
      .bg(t.surface)
      .border(1)
      .border_color(rt?.blocker || rt?.last_error ? withAlpha(t.blocked, "55") : t.border)
      .child(
        h_flex()
          .items_center()
          .justify_between()
          .child(div().text_size(10.5).font_medium().text_color(t.dim).child(title))
          .when(Boolean(rt?.turn_started_at), (el) =>
            el.child(
              div().text_size(10.5).text_color(t.working).child(`turn ${formatElapsed(rt.turn_started_at)}`),
            ),
          ),
      )
      .when(Boolean(rt?.blocker), (el) =>
        el.child(
          h_flex()
            .px(7)
            .py(3)
            .gap(6)
            .items_center()
            .justify_between()
            .rounded(5)
            .bg(withAlpha(t.blocked, "22"))
            .text_size(11)
            .child(div().font_medium().truncate().text_color(t.blocked).child(rt.blocker.label))
            .when(Boolean(rt.blocker.since), (x) =>
              x.child(div().text_size(10.5).text_color(t.blocked).child(formatElapsed(rt.blocker.since))),
            ),
        ),
      )
      .when(Boolean(rt?.tool), (el) =>
        el.child(
          h_flex()
            .gap(6)
            .items_center()
            .justify_between()
            .text_size(11)
            .child(
              h_flex()
                .gap(5)
                .items_center()
                .min_w(0)
                .child(div().size(6).rounded_full().bg(t.working))
                .child(div().truncate().text_color(t.foreground).child(rt.tool.label)),
            )
            .child(
              div()
                .text_size(10.5)
                .text_color(t.dim)
                .child(
                  rt.tools_running > 1
                    ? `+${rt.tools_running - 1} · ${formatElapsed(rt.tool.since)}`
                    : formatElapsed(rt.tool.since),
                ),
            ),
        ),
      )
      .when(Boolean(rt?.last_error), (el) =>
        el.child(
          div().text_size(11).truncate().text_color(t.blocked).child(`Turn failed: ${rt.last_error.label}`),
        ),
      )
      .when(chips.length > 0, (el) =>
        el.child(
          h_flex()
            .gap(8)
            .flex_wrap()
            .text_size(11)
            .children(chips.map((c, i) => div().id(`tp-cc-chip-${i}`).text_color(t[c.tone] ?? t.muted).child(c.text))),
        ),
      )
      .when(Boolean(sid), (el) =>
        el.child(
          h_flex()
            .gap(6)
            .when(Boolean(actions?.fork), (bEl) =>
              bEl.child(
                button("tp-cc-fork", "Fork into new tab", "Branch this conversation into a new tab", () => {
                  if (this.overlay) closeOverlay(this.overlay);
                  this.forkAgentSession(agent, entry, kind);
                }),
              ),
            )
            .child(
              button(
                "tp-cc-resume",
                copied ? "Copied" : "Copy resume cmd",
                entry?.project_dir ? `${resumeCmd}  (run in ${entry.project_dir})` : resumeCmd,
                (_e, cx) => {
                  cx.write_to_clipboard(resumeCmd);
                  this.sessionCopiedAt = Date.now();
                  cx.notify();
                },
              ),
            ),
        ),
      );
  }

  renderTelemetryPopup(t) {
    const p = props() ?? {};
    const liveMap = shared("herdr.telemetry")?.byAddress ?? {};
    const addr = p.agentAddress ?? this.resolveFocusedAgent()?.address ?? null;
    const agent = (addr && agents().find((a) => a.address === addr)) ?? this.resolveFocusedAgent();
    const entry = (addr && liveMap[addr]) ?? p.entry ?? null;
    const kind = quotaAgentKind(agent);
    const limitsOn = areLimitsEnabled();
    const layoutOff = String(layoutOptions()?.agent_limits ?? "show") === "hide";
    const limits = activeLimitsFor(entry);
    const groups = entry?.limit_groups ?? [];
    const subtitleParts = [
      entry?.model || agent?.program?.name || "Agent",
      entry?.effort,
      entry?.mode,
      entry?.provider,
    ].filter(Boolean);

    const ctx = entry?.context;
    const cache = entry?.cache;
    const cost = entry?.cost;
    const oc = entry?.opencode;
    const ocStats = entry?.opencode_stats;
    const hasOcRuntime = Boolean(
      oc &&
        (oc.blocker ||
          oc.mcp ||
          oc.internal_subagents > 0 ||
          oc.bg_shells > 0 ||
          oc.running_jobs > 0 ||
          oc.queued_prompts > 0 ||
          oc.share_url),
    );
    const spark = entry?.spark ?? [];
    const maxSpark = Math.max(0.0001, ...spark);

    const openUrlAndClose = (url) => {
      if (!url) return;
      if (this.overlay) closeOverlay(this.overlay);
      openExternalUrl(url);
    };

    return v_flex()
      .id("telemetry-popup")
      .size_full()
      .bg(t.popover)
      .p(14)
      .gap(10)
      .text_size(12)
      .overflow_y_scrollbar()
      .child(
        h_flex()
          .items_center()
          .justify_between()
          .gap(8)
          .child(
            h_flex()
              .gap(8)
              .items_center()
              .flex_1()
              .min_w(0)
              .child(programBadge(t, agent?.program))
              .child(
                v_flex()
                  .flex_1()
                  .min_w(0)
                  .gap(1)
                  .child(
                    div()
                      .font_semibold()
                      .truncate()
                      .text_color(t.foreground)
                      .child(agent?.space_name || "Focused Agent"),
                  )
                  .child(
                    div()
                      .text_size(10.5)
                      .truncate()
                      .text_color(t.muted)
                      .child(subtitleParts.join(" · ")),
                  ),
              ),
          )
          .when(Boolean(kind), (el) =>
            el.child(
              own(
                h_flex()
                  .id("tp-toggle-limits")
                  .h(22)
                  .px(8)
                  .items_center()
                  .rounded(5)
                  .bg(limitsOn ? withAlpha(t.accent, "24") : t.surface)
                  .border(1)
                  .border_color(limitsOn ? withAlpha(t.accent, "55") : t.border)
                  .text_size(10.5)
                  .font_medium()
                  .text_color(limitsOn ? t.accent : t.dim)
                  .cursor_pointer()
                  .hover((s) => s.bg(t.hover))
                  .tooltip(
                    layoutOff
                      ? "Re-enable Agent quota limits in Settings > Look"
                      : "Toggle quota limit indicators across Herdr",
                  )
                  .on_click((_e, cx) => {
                    if (!layoutOff) {
                      this.toggleLimits();
                      cx.notify();
                    }
                  })
                  .child(limitsOn ? "Limits: On" : "Limits: Off"),
              ),
            ),
          ),
      )
      .when(Boolean(kind), (el) =>
        el.child(
          v_flex()
            .p(10)
            .gap(6)
            .rounded(8)
            .bg(t.surface)
            .border(1)
            .border_color(t.border)
            .child(div().text_size(10.5).font_medium().text_color(t.dim).child("QUOTA LIMITS"))
            .when(!limitsOn, (offEl) =>
              offEl.child(
                div()
                  .text_size(11)
                  .text_color(t.muted)
                  .child(
                    layoutOff
                      ? "Disabled in Settings > Look (Agent quota limits)."
                      : "Quota limits hidden. Click Limits: On above to show.",
                  ),
              ),
            )
            .when(limitsOn && groups.length > 0, (gEl) =>
              gEl.children(
                groups.map((grp, gi) =>
                  v_flex()
                    .gap(4)
                    .when(gi > 0, (s) => s.pt(4).border_t(1).border_color(t.border))
                    .child(div().text_size(10.5).font_medium().text_color(t.muted).child(grp.name))
                    .children(
                      grp.buckets.map((b, bi) =>
                        this.renderMeterRow(
                          t,
                          `tp-ag-${gi}-${bi}`,
                          b.label,
                          b.used_pct,
                          b.resets_at ? `↻${formatResetShort(b.resets_at)}` : "",
                        ),
                      ),
                    ),
                ),
              ),
            )
            .when(limitsOn && groups.length === 0 && limits.length > 0, (lEl) =>
              lEl.children(
                limits.map((l, li) =>
                  this.renderMeterRow(
                    t,
                    `tp-lim-${li}`,
                    l.label,
                    l.used_pct,
                    l.resets_at ? `↻${formatResetShort(l.resets_at)}` : "",
                  ),
                ),
              ),
            )
            .when(limitsOn && Boolean(entry?.spend), (spEl) => {
              const sp = entry.spend;
              const spendSuffix =
                sp.used_usd !== null && sp.limit_usd !== null
                  ? `$${formatUsd(sp.used_usd)}/$${formatUsd(sp.limit_usd)}`
                  : sp.period || "";
              return spEl.child(
                this.renderMeterRow(t, "tp-spend", "Spend", sp.used_pct, spendSuffix),
              );
            })
            .when(limitsOn && groups.length === 0 && limits.length === 0 && !entry?.spend, (emptyEl) =>
              emptyEl.child(
                div()
                  .text_size(11)
                  .text_color(t.muted)
                  .child("No subscription quota reported for this session yet."),
              ),
            )
            .when(limitsOn && Boolean(entry?.usage_url), (uEl) =>
              uEl.child(
                own(
                  h_flex()
                    .id("tp-open-usage")
                    .h(24)
                    .px(10)
                    .gap(6)
                    .items_center()
                    .justify_center()
                    .rounded(6)
                    .bg(withAlpha(t.accent, "24"))
                    .text_color(t.accent)
                    .text_size(11)
                    .font_medium()
                    .cursor_pointer()
                    .hover((s) => s.bg(withAlpha(t.accent, "38")))
                    .on_click(() => openUrlAndClose(entry.usage_url))
                    .child(kind === "claude" ? "Open Claude Usage" : kind === "opencode" ? "Open OpenCode Usage" : "Open Usage")
                    .child(svg("mods/dev-pulse/external.svg").size(11)),
                ),
              ),
            ),
        ),
      )
      .when(Boolean(ctx || cache || oc?.decode_tok_s || oc?.output_tokens), (el) =>
        el.child(
          v_flex()
            .p(10)
            .gap(6)
            .rounded(8)
            .bg(t.surface)
            .border(1)
            .border_color(t.border)
            .child(div().text_size(10.5).font_medium().text_color(t.dim).child("CONTEXT & PROMPT CACHE"))
            .when(Boolean(ctx), (cEl) => {
              const tokLabel = ctx.limit
                ? `${formatTokens(ctx.used)}/${ctx.estimated_limit ? "~" : ""}${formatTokens(ctx.limit)}`
                : formatTokens(ctx.used);
              return cEl.child(this.renderMeterRow(t, "tp-ctx", "Context", ctx.pct, tokLabel));
            })
            .when(Boolean(cache), (caEl) => {
              const nowSec = Math.floor(Date.now() / 1000);
              const isWarm = cache.warm === true && cache.expires_at && cache.expires_at > nowSec;
              let statusText = "Cache";
              let statusTone = t.muted;
              if (cache.warm === true && isWarm) {
                const left = cache.expires_at - nowSec;
                statusText = `Warm ${cache.estimated_ttl ? "~" : ""}${formatCountdownMinSec(cache.expires_at)}`;
                statusTone = left < 60 ? t.working : t.done;
              } else if (cache.warm === false || (cache.warm === true && cache.expires_at && !isWarm)) {
                statusText = cache.recache_tokens
                  ? `Cold · ↻${formatTokens(cache.recache_tokens)}`
                  : "Cold";
                statusTone = t.accent;
              } else if (cache.read_tokens) {
                statusText = `${formatTokens(cache.read_tokens)} cached`;
              }
              return caEl.child(
                h_flex()
                  .items_center()
                  .justify_between()
                  .text_size(11)
                  .child(div().font_medium().text_color(statusTone).child(statusText))
                  .when(cache.hit_pct !== null && cache.hit_pct !== undefined, (hEl) =>
                    hEl.child(div().text_color(t.muted).child(`hit ${cache.hit_pct}%`)),
                  ),
              );
            })
            .when(Boolean(oc?.decode_tok_s || oc?.output_tokens), (dEl) =>
              dEl.child(
                h_flex()
                  .items_center()
                  .justify_between()
                  .text_size(11)
                  .when(Boolean(oc?.decode_tok_s), (rEl) =>
                    rEl.child(div().text_color(t.accent).font_medium().child(`${oc.decode_tok_s} tok/s`)),
                  )
                  .when(Boolean(oc?.output_tokens), (oEl) =>
                    oEl.child(
                      div()
                        .text_color(t.muted)
                        .child(
                          oc.reasoning_tokens
                            ? `${formatTokens(oc.output_tokens)} out · ${formatTokens(oc.reasoning_tokens)} think`
                            : `${formatTokens(oc.output_tokens)} out`,
                        ),
                    ),
                  ),
              ),
            ),
        ),
      )
      .when(hasOcRuntime, (el) =>
        el.child(
          v_flex()
            .p(10)
            .gap(6)
            .rounded(8)
            .bg(t.surface)
            .border(1)
            .border_color(oc.blocker || oc.mcp?.attention > 0 ? withAlpha(t.blocked, "55") : t.border)
            .child(div().text_size(10.5).font_medium().text_color(t.dim).child("OPENCODE RUNTIME"))
            .when(Boolean(oc.blocker?.label), (bEl) =>
              bEl.child(
                div()
                  .px(7)
                  .py(3)
                  .rounded(5)
                  .bg(withAlpha(t.blocked, "22"))
                  .text_size(11)
                  .font_medium()
                  .truncate()
                  .text_color(t.blocked)
                  .child(oc.blocker.label),
              ),
            )
            .when(Boolean(oc.mcp), (mEl) =>
              mEl.child(
                v_flex()
                  .gap(3)
                  .child(
                    h_flex()
                      .items_center()
                      .justify_between()
                      .text_size(11)
                      .child(div().text_color(t.muted).child("MCP servers"))
                      .child(
                        div()
                          .font_medium()
                          .text_color(oc.mcp.attention > 0 ? t.blocked : t.done)
                          .child(
                            oc.mcp.attention > 0
                              ? `${oc.mcp.ready} ready · ${oc.mcp.attention} attention`
                              : `${oc.mcp.ready} ready`,
                          ),
                      ),
                  )
                  .children(
                    (oc.mcp.issues ?? []).slice(0, 2).map((iss, idx) =>
                      div()
                        .id(`tp-mcp-iss-${idx}`)
                        .text_size(10.5)
                        .truncate()
                        .text_color(iss.status === "failed" ? t.blocked : t.working)
                        .child(`${iss.name}: ${iss.status.replace(/_/g, " ")}`),
                    ),
                  ),
              ),
            )
            .when(
              oc.internal_subagents > 0 || oc.bg_shells > 0 || oc.running_jobs > 0 || oc.queued_prompts > 0,
              (rEl) =>
                rEl.child(
                  h_flex()
                    .gap(8)
                    .flex_wrap()
                    .text_size(11)
                    .text_color(t.muted)
                    .when(oc.internal_subagents > 0, (x) => x.child(`${oc.internal_subagents} subagents`))
                    .when(oc.bg_shells > 0, (x) => x.child(`${oc.bg_shells} bg shells`))
                    .when(oc.running_jobs > 0, (x) => x.child(`${oc.running_jobs} jobs`))
                    .when(oc.queued_prompts > 0, (x) =>
                      x.child(div().text_color(t.accent).child(`${oc.queued_prompts} queued`)),
                    ),
                ),
            )
            .when(Boolean(oc.share_url), (sEl) =>
              sEl.child(
                own(
                  h_flex()
                    .id("tp-open-share")
                    .h(24)
                    .px(10)
                    .gap(6)
                    .items_center()
                    .justify_center()
                    .rounded(6)
                    .bg(t.hover)
                    .text_color(t.foreground)
                    .text_size(11)
                    .cursor_pointer()
                    .hover((s) => s.bg(t.selected))
                    .on_click(() => openUrlAndClose(oc.share_url))
                    .child("Open Shared Session")
                    .child(svg("mods/dev-pulse/external.svg").size(11)),
                ),
              ),
            ),
        ),
      )
      .when(sessionSectionHeight(entry, kind) > 0, (el) =>
        el.child(this.renderSessionSection(t, entry, agent, kind)),
      )
      .when(Boolean(ocStats), (el) => {
        const tools = ocStats.tools ?? {};
        const topTools = (tools.top ?? [])
          .map((x) => `${x.name}${x.p50 !== null ? ` ${x.p50}ms` : ""}`)
          .join(" · ");
        const topModel = ocStats.models?.[0];
        return el.child(
          v_flex()
            .p(10)
            .gap(5)
            .rounded(8)
            .bg(t.surface)
            .border(1)
            .border_color(t.border)
            .child(
              h_flex()
                .items_center()
                .justify_between()
                .child(div().text_size(10.5).font_medium().text_color(t.dim).child("7-DAY OPENCODE PULSE"))
                .child(
                  div()
                    .text_size(10.5)
                    .text_color(t.accent)
                    .child(`${ocStats.streak}d streak · ${ocStats.steps} steps`),
                ),
            )
            .when((tools.calls ?? 0) > 0, (tEl) =>
              tEl.child(
                h_flex()
                  .items_center()
                  .justify_between()
                  .text_size(11)
                  .child(div().text_color(t.muted).child("Tool reliability"))
                  .child(
                    div()
                      .font_medium()
                      .text_color(tools.failed > 0 ? t.working : t.done)
                      .child(
                        `${tools.success_pct ?? 100}% ok · ${tools.calls} calls${
                          tools.failed > 0 ? ` (${tools.failed} fail)` : ""
                        }`,
                      ),
                  ),
              ),
            )
            .when(Boolean(topTools), (pEl) =>
              pEl.child(div().text_size(10.5).truncate().text_color(t.dim).child(`P50: ${topTools}`)),
            )
            .when(Boolean(topModel?.id), (mEl) =>
              mEl.child(
                h_flex()
                  .items_center()
                  .justify_between()
                  .text_size(10.5)
                  .child(div().truncate().text_color(t.muted).child(`Top: ${topModel.id}`))
                  .child(div().text_color(t.dim).child(`${formatTokens(topModel.tokens)} tok`)),
              ),
            ),
        );
      })
      .when(Boolean(cost || entry?.turn || entry?.subagents || entry?.diff), (el) =>
        el.child(
          v_flex()
            .p(10)
            .gap(6)
            .rounded(8)
            .bg(t.surface)
            .border(1)
            .border_color(t.border)
            .child(div().text_size(10.5).font_medium().text_color(t.dim).child("SESSION ACTIVITY & COST"))
            .child(
              h_flex()
                .items_center()
                .justify_between()
                .gap(8)
                .child(
                  h_flex()
                    .gap(8)
                    .items_center()
                    .when(Boolean(cost), (cEl) =>
                      cEl.child(
                        div()
                          .text_size(13)
                          .font_semibold()
                          .text_color(t.foreground)
                          .child(`${cost.estimated ? "~" : ""}$${formatUsd(cost.usd)}`),
                      ),
                    )
                    .when(entry?.burn_usd_hr !== null && entry?.burn_usd_hr !== undefined, (bEl) =>
                      bEl.child(
                        div()
                          .text_size(11)
                          .text_color(t.working)
                          .child(`$${formatUsd(entry.burn_usd_hr)}/hr`),
                      ),
                    ),
                )
                .when(spark.length >= 3, (sEl) =>
                  sEl.child(
                    h_flex()
                      .gap(2)
                      .items_end()
                      .h(14)
                      .children(
                        spark.map((v, i) =>
                          div()
                            .id(`tp-spk-${i}`)
                            .w(4)
                            .h(Math.max(2, Math.round((v / maxSpark) * 14)))
                            .rounded(1)
                            .bg(t.accent),
                        ),
                      ),
                  ),
                ),
            )
            .child(
              h_flex()
                .gap(10)
                .items_center()
                .text_size(11)
                .text_color(t.muted)
                .when((entry?.turn ?? 0) > 0, (tEl) => tEl.child(`${entry.turn} turns`))
                .when((entry?.subagents ?? 0) > 0, (sEl) => sEl.child(`${entry.subagents} helpers`))
                .when(
                  Boolean(entry?.diff && (entry.diff.added > 0 || entry.diff.removed > 0)),
                  (dEl) =>
                    dEl.child(
                      h_flex()
                        .gap(4)
                        .child(div().text_color(t.done).child(`+${entry.diff.added}`))
                        .child(div().text_color(t.blocked).child(`-${entry.diff.removed}`)),
                    ),
                ),
            ),
        ),
      );
  }

  renderGitPopup(t) {
    const g = (props() ?? {}).git ?? readCached("dev-pulse.git", this.git);
    const pr = g?.pr;
    const checks = pr?.checks;

    const openPr = () => {
      if (!pr?.url) return;
      if (this.overlay) closeOverlay(this.overlay);
      openExternalUrl(pr.url);
    };

    return v_flex()
      .id("git-popup")
      .size_full()
      .bg(t.popover)
      .p(14)
      .gap(10)
      .text_size(12)
      .child(
        h_flex()
          .items_center()
          .justify_between()
          .child(
            h_flex()
              .gap(7)
              .items_center()
              .child(svg("mods/dev-pulse/git-branch.svg").size(14).text_color(t.accent))
              .child(div().font_semibold().truncate().text_color(t.foreground).child(g.branch || "HEAD")),
          )
          .when(g.ahead > 0 || g.behind > 0, (el) =>
            el.child(
              h_flex()
                .gap(5)
                .text_size(11)
                .when(g.ahead > 0, (aEl) => aEl.child(div().text_color(t.accent).child(`⇡${g.ahead}`)))
                .when(g.behind > 0, (bEl) => bEl.child(div().text_color(t.working).child(`⇣${g.behind}`))),
            ),
          ),
      )
      .child(
        v_flex()
          .p(10)
          .gap(6)
          .rounded(8)
          .bg(t.surface)
          .border(1)
          .border_color(t.border)
          .child(div().text_size(10.5).font_medium().text_color(t.dim).child("WORKING TREE"))
          .child(
            h_flex()
              .gap(10)
              .items_center()
              .text_size(11.5)
              .when(g.added > 0 || g.removed > 0, (el) =>
                el.child(
                  h_flex()
                    .gap(5)
                    .child(div().font_semibold().text_color(t.done).child(`+${g.added}`))
                    .child(div().font_semibold().text_color(t.blocked).child(`-${g.removed}`)),
                ),
              )
              .when(g.staged > 0, (el) => el.child(div().text_color(t.done).child(`${g.staged} staged`)))
              .when(g.unstaged > 0, (el) => el.child(div().text_color(t.working).child(`${g.unstaged} modified`)))
              .when(g.untracked > 0, (el) => el.child(div().text_color(t.muted).child(`${g.untracked} untracked`)))
              .when(g.conflicts > 0, (el) => el.child(div().font_semibold().text_color(t.blocked).child(`${g.conflicts} conflicts`)))
              .when(
                g.staged + g.unstaged + g.untracked + g.conflicts === 0,
                (el) => el.child(div().text_color(t.done).child("Clean working tree")),
              ),
          ),
      )
      .when(Boolean(pr), (el) =>
        el.child(
          v_flex()
            .p(10)
            .gap(6)
            .rounded(8)
            .bg(t.surface)
            .border(1)
            .border_color(checks?.failing > 0 ? withAlpha(t.blocked, "66") : t.border)
            .child(
              h_flex()
                .items_center()
                .justify_between()
                .child(div().text_size(10.5).font_medium().text_color(t.dim).child(`PULL REQUEST #${pr.number}`))
                .when(Boolean(pr.review || pr.isDraft), (rEl) =>
                  rEl.child(
                    div()
                      .text_size(10.5)
                      .text_color(pr.review === "APPROVED" ? t.done : pr.review === "CHANGES_REQUESTED" ? t.blocked : t.muted)
                      .child(pr.isDraft ? "Draft" : pr.review.replace(/_/g, " ").toLowerCase()),
                  ),
                ),
            )
            .child(div().text_size(11.5).truncate().text_color(t.foreground).child(pr.title))
            .when(Boolean(checks && checks.total > 0), (cEl) =>
              cEl.child(
                v_flex()
                  .gap(2)
                  .child(
                    div()
                      .text_size(11)
                      .text_color(checks.failing > 0 ? t.blocked : checks.pending > 0 ? t.working : t.done)
                      .child(
                        checks.failing > 0
                          ? `${checks.failing} failing · ${checks.passing}/${checks.total} passing`
                          : checks.pending > 0
                            ? `${checks.pending} pending · ${checks.passing}/${checks.total} passing`
                            : `All ${checks.passing} checks passing`,
                      ),
                  )
                  .children(
                    (checks.failingNames ?? []).slice(0, 2).map((name, idx) =>
                      div()
                        .id(`git-fail-${idx}`)
                        .text_size(10.5)
                        .truncate()
                        .text_color(t.blocked)
                        .child(`x ${name}`),
                    ),
                  ),
              ),
            )
            .when(Boolean(pr.url), (bEl) =>
              bEl.child(
                own(
                  h_flex()
                    .id("git-open-pr")
                    .h(26)
                    .px(10)
                    .gap(6)
                    .items_center()
                    .justify_center()
                    .rounded(6)
                    .bg(withAlpha(t.accent, "24"))
                    .text_color(t.accent)
                    .font_medium()
                    .cursor_pointer()
                    .hover((s) => s.bg(withAlpha(t.accent, "38")))
                    .on_click(openPr)
                    .child(`Open PR #${pr.number}`)
                    .child(svg("mods/dev-pulse/external.svg").size(12)),
                ),
              ),
            ),
        ),
      );
  }

  renderAgentTelemetryPill(t, activeLayout, focAgent) {
    if (!focAgent) return null;
    const entry = this.telemetry[focAgent.address] ?? null;
    const kind = quotaAgentKind(focAgent);
    const limitsOn = areLimitsEnabled();
    const limits = limitsOn && kind ? activeLimitsFor(entry) : [];
    const ctx = entry?.context ?? null;
    const cache = entry?.cache ?? null;
    const oc = entry?.opencode ?? null;
    const nowSec = Math.floor(Date.now() / 1000);
    const warmCache = cache?.warm === true && cache.expires_at && cache.expires_at > nowSec;
    const mcpAlert = Boolean(oc?.mcp?.attention > 0);
    const queuedCount = Number(oc?.queued_prompts ?? 0);
    const decodeRate = Number(oc?.decode_tok_s ?? 0);
    const maxInlineLimits = kind === "opencode" ? 3 : 2;
    // Any harness: hook-fed runtime, or OpenCode's own plugin report.
    const crt = entry?.runtime ?? null;
    const ccWaiting = Boolean(crt?.blocker || oc?.blocker);
    const ccSubagents = Number(crt?.subagents || oc?.internal_subagents || 0);

    if (!ctx && limits.length === 0 && !warmCache && !kind && !mcpAlert && !decodeRate) return null;

    // Zen has no room for the full pill, and Orbit's agent cards already carry its details.
    if (activeLayout === "zen" || activeLayout === "orbit" || activeLayout === "flightdeck") {
      const topLimit = limits.reduce(
        (best, cur) => (!best || cur.used_pct > best.used_pct ? cur : best),
        null,
      );
      const zenLabel =
        topLimit && (!ctx || topLimit.used_pct >= ctx.pct)
          ? `${topLimit.label} ${topLimit.used_pct}%`
          : ctx
            ? `ctx ${ctx.pct}%`
            : entry?.model || focAgent.program?.name || "telemetry";
      const zenPct = Math.max(topLimit?.used_pct ?? 0, ctx?.pct ?? 0);
      const zenTone = pressureTone(t, zenPct);
      return own(
        h_flex()
          .id("dp-agent-telemetry")
          .h(22)
          .px(7)
          .gap(5)
          .items_center()
          .rounded(6)
          .text_color(zenTone)
          .cursor_pointer()
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .tooltip("Focused Agent Telemetry")
          .on_click(() => this.openTelemetryPopup())
          .child(div().size(6).rounded_full().bg(zenPct >= 75 ? zenTone : t.accent))
          .child(div().text_size(11).child(zenLabel)),
      );
    }

    const ctxPct = ctx ? Math.max(0, Math.min(100, Math.round(ctx.pct))) : null;
    const ctxBarW = ctxPct !== null ? Math.max(2, Math.round((ctxPct / 100) * 26)) : 0;
    const ctxTone = ctxPct !== null ? pressureTone(t, ctxPct) : t.muted;

    return own(
      h_flex()
        .id("dp-agent-telemetry")
        .h(22)
        .px(7)
        .gap(6)
        .items_center()
        .rounded(6)
        .bg(t.surface)
        .border(1)
        .border_color(t.border)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .tooltip("Agent Session & Quota Telemetry (click for details)")
        .on_click(() => this.openTelemetryPopup())
        .child(svg("mods/dev-pulse/gauge.svg").size(12).text_color(t.accent))
        .when(ctxPct !== null, (el) =>
          el
            .child(
              div()
                .w(26)
                .h(4)
                .rounded_full()
                .bg(t.border)
                .child(div().w(ctxBarW).h(4).rounded_full().bg(ctxPct >= 75 ? ctxTone : t.accent)),
            )
            .child(div().text_size(11).text_color(ctxTone).child(`ctx ${ctxPct}%`)),
        )
        .when(warmCache, (el) => {
          const left = cache.expires_at - nowSec;
          return el.child(
            div()
              .text_size(10.5)
              .text_color(left < 60 ? t.working : t.done)
              .child(formatCountdownMinSec(cache.expires_at)),
          );
        })
        .when(limits.length > 0, (el) =>
          el.children(
            limits.slice(0, maxInlineLimits).map((l, idx) =>
              h_flex()
                .id(`dp-lim-${idx}`)
                .gap(3)
                .items_center()
                .child(div().text_size(10.5).text_color(t.dim).child(l.label))
                .child(
                  div()
                    .text_size(11)
                    .font_medium()
                    .text_color(pressureTone(t, l.used_pct))
                    .child(`${l.used_pct}%`),
                ),
            ),
          ),
        )
        .when(decodeRate > 0, (el) =>
          el.child(div().text_size(10.5).text_color(t.dim).child(`${decodeRate}t/s`)),
        )
        .when(queuedCount > 0, (el) =>
          el.child(div().text_size(10.5).font_medium().text_color(t.accent).child(`${queuedCount}q`)),
        )
        .when(mcpAlert, (el) =>
          el.child(div().text_size(10.5).font_semibold().text_color(t.blocked).child("!MCP")),
        )
        .when(ccSubagents > 0, (el) =>
          el.child(div().text_size(10.5).font_medium().text_color(t.working).child(`${ccSubagents}sub`)),
        )
        .when(ccWaiting, (el) =>
          el.child(div().text_size(10.5).font_semibold().text_color(t.blocked).child("!ASK")),
        )
        .when(ctxPct === null && limits.length === 0 && !decodeRate && !mcpAlert && Boolean(kind), (el) =>
          el.child(div().text_size(10.5).text_color(t.dim).child(limitsOn ? "limits --" : "limits off")),
        ),
    );
  }

  renderGitPill(t, activeLayout) {
    if (activeLayout === "zen" || !this.git?.isRepo) return null;
    const g = this.git;
    const pr = g.pr;
    const checks = pr?.checks;
    const dirtyTotal = g.staged + g.unstaged + g.untracked;
    const hasDiff = g.added > 0 || g.removed > 0;

    return own(
      h_flex()
        .id("dp-git-health")
        .h(22)
        .px(7)
        .gap(5)
        .items_center()
        .rounded(6)
        .text_color(t.muted)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .tooltip(`${g.branch || "HEAD"} (click for Git / PR / CI details)`)
        .on_click(() => this.openGitPopup())
        .child(svg("mods/dev-pulse/git-branch.svg").size(12).text_color(g.conflicts > 0 ? t.blocked : t.dim))
        .when(hasDiff, (el) =>
          el
            .child(div().text_size(10.5).text_color(t.done).child(`+${g.added}`))
            .child(div().text_size(10.5).text_color(t.blocked).child(`-${g.removed}`)),
        )
        .when(!hasDiff && dirtyTotal > 0, (el) =>
          el.child(div().text_size(10.5).text_color(t.working).child(`${dirtyTotal} dirty`)),
        )
        .when(g.ahead > 0, (el) => el.child(div().text_size(10.5).text_color(t.accent).child(`⇡${g.ahead}`)))
        .when(g.behind > 0, (el) => el.child(div().text_size(10.5).text_color(t.working).child(`⇣${g.behind}`)))
        .when(Boolean(pr), (el) => {
          const ciTone =
            checks?.failing > 0 ? t.blocked : checks?.pending > 0 ? t.working : checks?.total > 0 ? t.done : t.muted;
          return el.child(
            h_flex()
              .gap(4)
              .items_center()
              .child(div().size(5).rounded_full().bg(ciTone))
              .child(div().text_size(10.5).text_color(ciTone).child(`#${pr.number}`)),
          );
        }),
    );
  }

  windowControls(t) {
    const w = win();
    if (!this.header || !w?.buttons || w.platform === "macos") return null;
    const btn = (id, iconName, cmd, danger = false) =>
      own(
        h_flex()
          .id(id)
          .w(32)
          .h(26)
          .items_center()
          .justify_center()
          .rounded(5)
          .text_color(t.dim)
          .cursor_pointer()
          .hover((s) =>
            danger
              ? s.bg(t.blocked).text_color("#ffffff")
              : s.bg(t.hover).text_color(t.foreground),
          )
          .on_click(() => run(cmd))
          .child(svg(`mods/dev-pulse/${iconName}.svg`).size(13)),
      );
    return h_flex()
      .gap(2)
      .pl(6)
      .items_center()
      .child(btn("dp-win-min", "win-min", "window.minimize"))
      .child(btn("dp-win-max", w.maximized ? "win-restore" : "win-max", "window.maximize"))
      .child(btn("dp-win-close", "win-close", "window.close", true));
  }

  render(cx) {
    const t = theme();
    if (this.popup === "workhours") return this.renderWorkHoursPopup(t);
    if (this.popup === "hindsight") return this.renderHindsightPopup(t);
    if (this.popup === "memory") return this.renderMemoryPopup(t);
    if (this.popup === "telemetry") return this.renderTelemetryPopup(t);
    if (this.popup === "git") return this.renderGitPopup(t);

    const allAgents = agents();
    const blocked = allAgents.filter((a) => a.status === "blocked").length;
    const working = allAgents.filter((a) => a.status === "working").length;
    const done = allAgents.filter((a) => a.status === "done").length;
    const idle = allAgents.filter((a) => a.status === "idle").length;

    if (!checking() && this.lastBlockedBadge !== blocked) {
      this.lastBlockedBadge = blocked;
      setBadge(blocked > 0 ? String(blocked) : null);
      setWindowTitle(blocked > 0 ? `(${blocked} waiting) Herdr` : null);
    }

    const activeSpace = spaces().find((s) => s.active);
    const activeLayout = String(shared("layout") ?? "main");
    // Orbit's agent dock already counts agents by status, so the bar leaves that to it.
    const showStatusPills = activeLayout !== "orbit";
    const installedLayouts = new Set(layouts());
    const currentTheme = String(settings()?.theme ?? "ayu-dark");
    const currentThemeLabel = themeLabel(currentTheme);

    const showWorkHours = this.shouldShowWorkHours();
    const showHindsight = this.shouldShowHindsight();
    const memory = showHindsight && this.memProvider
      ? this.ensureMemoryStatus(this.currentSessionTarget(), cx)
      : null;
    const session = showHindsight && !this.memProvider
      ? this.ensureSessionBankResolved(this.currentSessionTarget(), cx)
      : null;
    const activeBankId = session?.state === "active" ? session.bankId : null;
    const bankShort = shortBankLabel(activeBankId);
    const hsLabel = bankShort ? `Hindsight · ${bankShort}` : "Hindsight";

    const goalSec = (this.aw.goalHours || GOAL_HOURS) * 3600;
    const progressRatio = goalSec > 0 ? Math.min(1, Math.max(0, this.aw.todaySec / goalSec)) : 0;
    const progressFillPx = Math.max(2, Math.round(progressRatio * 34));

    const focAgent = this.resolveFocusedAgent();
    const telemetryPill = this.renderAgentTelemetryPill(t, activeLayout, focAgent);
    if (activeLayout === "flightdeck") {
      return flightBar(t, this, {
        telemetry: telemetryPill, memory, showMemory: showHindsight, bank: bankShort,
        hours: layoutOptions().hours && showWorkHours, hoursLabel: formatDuration(this.aw.todaySec),
      });
    }
    const gitPill = this.renderGitPill(t, activeLayout);

    return h_flex()
      .id("dev-pulse-bar")
      .size_full()
      .px(12)
      .items_center()
      .justify_between()
      .when((layoutOptions().backdrop ?? "off") === "off", (el) => el.bg(t.chrome))
      .when(!this.header, (el) => el.border_t(1).border_color(t.border))
      .when(this.header, (el) => el.border_b(1).border_color(t.border))
      .text_size(11.5)
      .child(
        h_flex()
          .gap(8)
          .items_center()
          .min_w(0)
          .when(this.header, (el) =>
            el.child(
              own(
                h_flex()
                  .id("dp-palette")
                  .h(24)
                  .px(8)
                  .gap(6)
                  .items_center()
                  .rounded(6)
                  .bg(t.hover)
                  .text_color(t.muted)
                  .cursor_pointer()
                  .hover((s) => s.bg(t.selected).text_color(t.foreground))
                  .tooltip("Command Palette (Ctrl+Shift+P)")
                  .on_click(() => run("app.palette"))
                  .child(div().font_semibold().text_color(t.accent).child("Herdr"))
                  .when(Boolean(activeSpace), (sEl) =>
                    sEl
                      .child(div().text_color(t.dim).child("/"))
                      .child(
                        div()
                          .max_w(160)
                          .truncate()
                          .text_color(t.foreground)
                          .child(
                            activeSpace.machine
                              ? `${activeSpace.machine}:${activeSpace.name}`
                              : activeSpace.name,
                          ),
                      )
                      .when(Boolean(activeSpace.branch), (bEl) =>
                        bEl.child(div().max_w(110).truncate().text_color(t.dim).child(activeSpace.branch)),
                      ),
                  ),
              ),
            ),
          )
          .when(showStatusPills && blocked > 0, (el) =>
            el.child(
              own(
                h_flex()
                  .id("dp-st-blocked")
                  .h(20)
                  .px(7)
                  .gap(5)
                  .items_center()
                  .rounded(5)
                  .bg(withAlpha(t.blocked, "26"))
                  .text_color(t.blocked)
                  .font_semibold()
                  .cursor_pointer()
                  .hover((s) => s.bg(withAlpha(t.blocked, "38")))
                  .tooltip("Jump to longest-waiting agent")
                  .on_click(() => this.focusStatus("blocked"))
                  .child(div().size(6).rounded_full().bg(t.blocked))
                  .child(`${blocked} needs you`),
              ),
            ),
          )
          .when(showStatusPills && working > 0, (el) =>
            el.child(
              own(
                h_flex()
                  .id("dp-st-working")
                  .h(20)
                  .px(7)
                  .gap(5)
                  .items_center()
                  .rounded(5)
                  .bg(t.hover)
                  .text_color(t.working)
                  .cursor_pointer()
                  .hover((s) => s.bg(t.selected))
                  .tooltip("Cycle working agents")
                  .on_click(() => this.focusStatus("working"))
                  .child(svg("mods/dev-pulse/spinner.svg").size(11).text_color(t.working).spin(900))
                  .child(`${working} working`),
              ),
            ),
          )
          .when(showStatusPills && done > 0, (el) =>
            el.child(
              own(
                h_flex()
                  .id("dp-st-done")
                  .h(20)
                  .px(7)
                  .gap(5)
                  .items_center()
                  .rounded(5)
                  .bg(withAlpha(t.done, "20"))
                  .text_color(t.done)
                  .cursor_pointer()
                  .hover((s) => s.bg(withAlpha(t.done, "33")))
                  .tooltip("Jump to finished agent")
                  .on_click(() => this.focusStatus("done"))
                  .child(div().size(6).rounded_full().bg(t.done))
                  .child(`${done} done`),
              ),
            ),
          )
          .when(showStatusPills && (idle > 0 || allAgents.length === 0), (el) =>
            el.child(
              own(
                h_flex()
                  .id("dp-st-idle")
                  .h(20)
                  .px(6)
                  .gap(5)
                  .items_center()
                  .rounded(5)
                  .text_color(t.dim)
                  .cursor_pointer()
                  .hover((s) => s.bg(t.hover).text_color(t.muted))
                  .tooltip("Cycle idle agents")
                  .on_click(() => this.focusStatus("idle"))
                  .child(`${idle} idle`),
              ),
            ),
          ),
      )
      .child(
        h_flex()
          .gap(6)
          .items_center()
          .flex_none()
          .when(Boolean(telemetryPill), (el) => el.child(telemetryPill))
          .when(Boolean(gitPill), (el) => el.child(gitPill))
          .when(showWorkHours, (el) =>
            el.child(
              own(
                h_flex()
                  .id("dp-workhours")
                  .h(22)
                  .px(8)
                  .gap(6)
                  .items_center()
                  .rounded(6)
                  .text_color(this.aw.online ? t.muted : t.dim)
                  .cursor_pointer()
                  .hover((s) => s.bg(t.hover).text_color(t.foreground))
                  .tooltip(
                    this.aw.online
                      ? `Work Hours today: ${formatDuration(this.aw.todaySec)} / ${GOAL_HOURS}h`
                      : "ActivityWatch offline",
                  )
                  .on_click(() => this.openWorkHoursPopup())
                  .child(svg("mods/dev-pulse/clock.svg").size(12).text_color(this.aw.online ? t.accent : t.dim))
                  .child(div().child(this.aw.online ? formatDuration(this.aw.todaySec) : "--"))
                  .when(this.aw.online, (pEl) =>
                    pEl.child(
                      div()
                        .w(34)
                        .h(4)
                        .rounded_full()
                        .bg(t.border)
                        .child(
                          div()
                            .w(progressFillPx)
                            .h(4)
                            .rounded_full()
                            .bg(progressRatio >= 1 ? t.done : t.accent),
                        ),
                    ),
                  ),
              ),
            ),
          )
          .when(showHindsight && Boolean(this.memProvider), (el) => el.child(this.renderMemoryPill(t, memory)))
          .when(showHindsight && !this.memProvider, (el) =>
            el.child(
              own(
                h_flex()
                  .id("dp-hindsight")
                  .h(22)
                  .px(7)
                  .gap(5)
                  .items_center()
                  .rounded(6)
                  .text_color(this.hs.online ? t.muted : t.dim)
                  .cursor_pointer()
                  .hover((s) => s.bg(t.hover).text_color(t.foreground))
                  .tooltip(
                    !this.hs.online
                      ? "Hindsight unreachable"
                      : activeBankId
                        ? `Hindsight bank: ${activeBankId}`
                        : "Hindsight healthy (memory inactive for this folder)",
                  )
                  .on_click(() => this.openHindsightPopup())
                  .child(
                    svg("mods/dev-pulse/hindsight.svg")
                      .size(12)
                      .text_color(
                        !this.hs.online
                          ? t.blocked
                          : activeBankId
                            ? t.done
                            : t.dim,
                      ),
                  )
                  .child(div().max_w(168).truncate().child(hsLabel)),
              ),
            ),
          )
          .child(
            own(
              h_flex()
                .id("dp-docs")
                .h(22)
                .px(7)
                .gap(5)
                .items_center()
                .rounded(6)
                .text_color(t.muted)
                .cursor_pointer()
                .hover((s) => s.bg(t.hover).text_color(t.foreground))
                .tooltip("Preview Space Markdown Docs")
                .on_click(() => run("mod.open", { name: "md-preview" }))
                .child(svg("mods/dev-pulse/book.svg").size(12).text_color(t.dim))
                .child("Docs"),
            ),
          )
          // Every session on every machine, from the agent-sessions mod: a
          // click for a quick look, a right-click to keep it open beside.
          .child(
            h_flex()
              .id("dp-sessions")
              .h(22)
              .px(7)
              .gap(5)
              .items_center()
              .rounded(6)
              .text_color(t.muted)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .tooltip("All agent sessions on every machine (right-click: open beside)")
              .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
              .on_mouse_down("right", (_e, cx) => {
                cx.stop_propagation();
                run("pane.split", { direction: "right", mod: "agent-sessions" });
              })
              .on_click(() => run("mod.open", { name: "agent-sessions" }))
              .child(svg("mods/agent-sessions/history.svg").size(12).text_color(t.dim))
              .child("Sessions"),
          )
          .child(
            own(
              h_flex()
                .id("dp-theme")
                .h(22)
                .px(7)
                .gap(5)
                .items_center()
                .rounded(6)
                .text_color(t.muted)
                .cursor_pointer()
                .hover((s) => s.bg(t.hover).text_color(t.foreground))
                .tooltip("Cycle themes for this appearance")
                .on_click(() => this.cycleTheme())
                .child(svg("mods/dev-pulse/palette.svg").size(12).text_color(t.accent))
                .child(currentThemeLabel),
            ),
          )
          .child(
            own(
              h_flex()
                .id("dp-look")
                .size(22)
                .flex_none()
                .items_center()
                .justify_center()
                .rounded(6)
                .text_color(t.muted)
                .cursor_pointer()
                .hover((s) => s.bg(t.hover).text_color(t.foreground))
                .tooltip("Look: themes and layout options")
                .accessibility_label("Look: themes and layout options")
                .on_click(() => this.openLook())
                .child(svg("mods/dev-pulse/sliders.svg").size(12)),
            ),
          )
          .child(
            h_flex()
              .h(22)
              .p(2)
              .gap(2)
              .items_center()
              .rounded(6)
              .bg(t.surface)
              .border(1)
              .border_color(t.border)
              .children(
                LAYOUT_SPECS.filter((l) => installedLayouts.size === 0 || installedLayouts.has(l.id)).map(
                  (l) => {
                    const active = activeLayout === l.id;
                    return own(
                      h_flex()
                        .id(`dp-ly-${l.id}`)
                        .h(16)
                        .px(7)
                        .items_center()
                        .rounded(4)
                        .when(active, (pEl) => pEl.bg(t.selected).text_color(t.foreground).font_medium())
                        .when(!active, (pEl) =>
                          pEl
                            .text_color(t.dim)
                            .hover((s) => s.bg(t.hover).text_color(t.foreground)),
                        )
                        .cursor_pointer()
                        .on_click(() => run("layout.switch", { name: l.id }))
                        .child(div().text_size(11).child(l.label)),
                    );
                  },
                ),
              ),
          )
          .when(Boolean(this.windowControls(t)), (el) => el.child(this.windowControls(t))),
      );
  }
}
