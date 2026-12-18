import { View, div, image, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import {
  agents,
  checking,
  focused,
  layoutOptions,
  panes,
  props,
  run,
  shared,
  spaces,
  terminals,
  theme,
  window as win,
} from "herdr";

const COLUMNS = [
  { key: "blocked", title: "Needs You", tone: "blocked" },
  { key: "working", title: "Working", tone: "working" },
  { key: "done", title: "Done", tone: "done" },
  { key: "idle", title: "Idle", tone: "dim" },
];

function withAlpha(hex, alpha2) {
  const raw = String(hex ?? "").trim();
  if (/^#[0-9a-fA-F]{6}$/.test(raw)) return `${raw}${alpha2}`;
  if (/^#[0-9a-fA-F]{8}$/.test(raw)) return `${raw.slice(0, 7)}${alpha2}`;
  if (/^#[0-9a-fA-F]{3}$/.test(raw)) {
    return `#${raw[1]}${raw[1]}${raw[2]}${raw[2]}${raw[3]}${raw[3]}${alpha2}`;
  }
  return raw || "#00000000";
}

function cleanTitle(raw) {
  return String(raw ?? "")
    .replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}~/]+/u, "")
    .replace(/^\[ [!.] \] /, "")
    .trim();
}

function ageLabel(since) {
  if (!since || !Number.isFinite(since)) return "";
  const ms = Math.max(0, Date.now() - since);
  const mins = Math.floor(ms / 60000);
  if (mins < 1) return "<1m";
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  return hrs < 24 ? `${hrs}h` : `${Math.floor(hrs / 24)}d`;
}

function formatTokens(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v < 0) return "0";
  if (v >= 1000000) return `${(v / 1000000).toFixed(1).replace(/\.0$/, "")}M`;
  if (v >= 1000) return `${Math.round(v / 1000)}k`;
  return String(Math.round(v));
}

function formatCountdownMinSec(targetUnix) {
  if (!Number.isFinite(targetUnix)) return "";
  const left = Math.max(0, Math.floor(targetUnix - Date.now() / 1000));
  const m = Math.floor(left / 60);
  const s = left % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function quotaAgentKind(a) {
  const key = String(a?.program?.key ?? "").toLowerCase();
  const app = String(a?.app ?? "").toLowerCase();
  for (const cand of [key, app]) {
    if (cand === "claude" || cand === "claude-code") return "claude";
    if (cand === "codex" || cand === "openai-codex") return "codex";
    if (cand === "antigravity" || cand === "agy") return "antigravity";
    if (cand === "opencode") return "opencode";
  }
  return null;
}

function areLimitsEnabled() {
  if (String(layoutOptions()?.agent_limits ?? "show") === "hide") return false;
  if (shared("herdr.agent_limits") === "off") return false;
  return true;
}

function windowSortRank(label) {
  const s = String(label ?? "").toLowerCase();
  if (s === "mo" || s === "monthly") return 43200;
  const m = s.match(/^(\d+)([mhd])$/);
  if (!m) return 999999;
  const n = Number(m[1]);
  return m[2] === "m" ? n : m[2] === "h" ? n * 60 : n * 1440;
}

function activeLimitsFor(entry) {
  if (!entry) return [];
  const nowSec = Math.floor(Date.now() / 1000);
  return (entry.limits ?? [])
    .filter((l) => !l.resets_at || l.resets_at > nowSec)
    .sort((a, b) => windowSortRank(a.label) - windowSortRank(b.label));
}

function pressureTone(t, pct) {
  const p = Number(pct ?? 0);
  if (p >= 90) return t.blocked;
  if (p >= 75) return t.working;
  if (p >= 50) return t.foreground;
  return t.muted;
}

function programBadge(t, prog) {
  const bg = prog?.tile ?? t.raised;
  const fg = prog?.color ?? t.foreground;
  return h_flex()
    .size(28)
    .flex_none()
    .items_center()
    .justify_center()
    .rounded(7)
    .bg(bg)
    .border(1)
    .border_color(t.border)
    .when(Boolean(prog?.icon), (el) =>
      el.child(
        prog.tint
          ? svg(prog.icon).size(15).text_color(fg)
          : image(prog.icon).w(15).h(15),
      ),
    );
}

export default class AgentBoard extends View {
  init(_props, cx) {
    this.machineFilter = "all";
    this.expandedParents = new Set();
    if (checking()) return;
    cx.timer.every(30000, (cx) => {
      if (win()?.visible !== false && agents().length > 0) cx.notify();
    });
  }

  cardTitle(a, tabMap, paneMap, tel = null) {
    const tab = tabMap.get(a.tab);
    const pane = paneMap.get(a.pane);
    const live = cleanTitle(a.title || pane?.title);
    const progName = a.program?.name ?? "Agent";
    const isPath = /^[~/]|^[A-Za-z]:\\/.test(live);
    if (live && live !== a.address && live !== progName && !isPath) return live;
    if (tel?.session_title) return tel.session_title;
    if (tab?.named && tab.name) return tab.name;
    if (a.pane_name) return a.pane_name;
    return progName;
  }

  focusNextBlocked(blockedItems) {
    if (!blockedItems.length) return;
    const idx = blockedItems.findIndex((a) => a.focused);
    const next = blockedItems[(idx + 1) % blockedItems.length];
    run("agent.focus", { terminal: next.address });
  }

  renderCard(
    t,
    a,
    spaceMap,
    tabMap,
    paneMap,
    termMap,
    childrenMap,
    telemetryMap,
    focusedAgent,
    limitsEnabled,
  ) {
    const sp = spaceMap.get(a.space);
    const pane = paneMap.get(a.pane);
    const term = termMap.get(a.address);
    const children = childrenMap.get(a.address) ?? [];
    const tel = telemetryMap[a.address] ?? null;
    const machine = sp?.machine ?? (a.space.includes("/") ? a.space.split("/")[0] : null);
    const branch = pane?.branch ?? sp?.branch ?? null;
    const title = this.cardTitle(a, tabMap, paneMap, tel);
    const isInspected = focusedAgent === a.address || a.focused;
    const age = ageLabel(a.since);
    const turnCount = Number(term?.turn ?? tel?.turn ?? 0);
    const kind = quotaAgentKind(a);
    const limits = limitsEnabled && kind ? activeLimitsFor(tel) : [];
    const maxLimits = kind === "opencode" ? 3 : 2;
    const ctx = tel?.context ?? null;
    const diff = tel?.diff ?? null;
    const hasDiff = Boolean(diff && (diff.added > 0 || diff.removed > 0));
    const oc = tel?.opencode ?? null;
    // The hook-fed runtime of Claude Code, Codex and Antigravity (dev-pulse
    // merges it as `runtime`) fills the same slots as OpenCode's plugin: what
    // it waits on, and its subagents.
    const crt = tel?.runtime ?? null;
    const ocBlocker = oc?.blocker?.label ?? crt?.blocker?.label ?? null;
    const ccTool = !ocBlocker && a.status === "working" ? crt?.tool?.label ?? null : null;
    const ocDecode = Number(oc?.decode_tok_s ?? 0);
    const ocSub = Number(oc?.internal_subagents ?? crt?.subagents ?? 0);
    const ocShells = Number(oc?.bg_shells ?? 0);
    const ocQueued = Number(oc?.queued_prompts ?? 0);
    const ocMcpAlert = Boolean(oc?.mcp?.attention > 0);
    const expanded = this.expandedParents.has(a.address);

    const subtitle = tel?.model
      ? [tel.model, tel.effort, tel.mode].filter(Boolean).join(" · ")
      : (a.program?.name ?? a.app ?? "Agent");

    const borderColor = isInspected
      ? t.accent
      : a.status === "blocked"
        ? t.blocked
        : a.status === "working"
          ? t.working
          : t.border;

    const childUrgent = children.some((c) => c.status === "blocked" || c.status === "working");

    return v_flex()
      .id(`ab-card-${a.address}`)
      .p(10)
      .gap(7)
      .rounded(9)
      .bg(isInspected ? t.raised : t.surface)
      .border(1)
      .border_l(a.status === "blocked" || a.status === "working" || isInspected ? 3 : 1)
      .border_color(borderColor)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_click(() => run("agent.focus", { terminal: a.address }))
      .child(
        h_flex()
          .gap(8)
          .items_center()
          .justify_between()
          .child(
            h_flex()
              .gap(8)
              .items_center()
              .flex_1()
              .min_w(0)
              .child(programBadge(t, a.program))
              .child(
                v_flex()
                  .flex_1()
                  .min_w(0)
                  .gap(1)
                  .child(
                    div()
                      .truncate()
                      .text_size(12.5)
                      .font_semibold()
                      .text_color(t.foreground)
                      .child(title),
                  )
                  .child(
                    div()
                      .truncate()
                      .text_size(11)
                      .text_color(t.muted)
                      .child(subtitle),
                  ),
              ),
          )
          .child(
            h_flex()
              .gap(5)
              .items_center()
              .flex_none()
              .when(a.status === "working", (el) =>
                el.child(svg("mods/agent-board/spinner.svg").size(12).text_color(t.working).spin(900)),
              )
              .when(a.status === "blocked" && Boolean(age), (el) =>
                el.child(
                  div()
                    .px(5)
                    .py(1)
                    .rounded(4)
                    .bg(withAlpha(t.blocked, "24"))
                    .text_size(10)
                    .font_semibold()
                    .text_color(t.blocked)
                    .child(`wait ${age}`),
                ),
              )
              .when(a.status !== "blocked" && Boolean(age), (el) =>
                el.child(div().text_size(10.5).text_color(t.dim).child(age)),
              ),
          ),
      )
      .child(
        h_flex()
          .gap(5)
          .items_center()
          .flex_wrap()
          .when(Boolean(machine), (el) =>
            el.child(
              div()
                .px(5)
                .py(1)
                .rounded(4)
                .bg(t.chrome)
                .text_size(10)
                .font_medium()
                .text_color(t.accent)
                .child(machine),
            ),
          )
          .child(
            div()
              .px(6)
              .py(1)
              .rounded(4)
              .bg(t.chrome)
              .max_w(130)
              .truncate()
              .text_size(10.5)
              .text_color(t.muted)
              .child(a.space_name || "space"),
          )
          .when(Boolean(branch), (el) =>
            el.child(
              div()
                .max_w(110)
                .truncate()
                .text_size(10.5)
                .text_color(t.dim)
                .child(branch),
            ),
          ),
      )
      .when(Boolean(ocBlocker), (el) =>
        el.child(
          div()
            .px(6)
            .py(2)
            .rounded(5)
            .bg(withAlpha(t.blocked, "22"))
            .text_size(10.5)
            .font_medium()
            .truncate()
            .text_color(t.blocked)
            .child(ocBlocker),
        ),
      )
      .when(Boolean(ccTool), (el) =>
        el.child(
          h_flex()
            .gap(5)
            .items_center()
            .min_w(0)
            .child(div().size(5).rounded_full().bg(t.working))
            .child(div().truncate().text_size(10.5).text_color(t.muted).child(ccTool)),
        ),
      )
      .when(
        turnCount > 0 ||
          children.length > 0 ||
          limits.length > 0 ||
          hasDiff ||
          ocDecode > 0 ||
          ocSub > 0 ||
          ocShells > 0 ||
          ocQueued > 0 ||
          ocMcpAlert,
        (el) =>
        el.child(
          h_flex()
            .gap(5)
            .items_center()
            .flex_wrap()
            .when(turnCount > 0, (tEl) =>
              tEl.child(
                div()
                  .px(5)
                  .py(1)
                  .rounded(4)
                  .bg(t.chrome)
                  .text_size(10)
                  .text_color(t.dim)
                  .child(`${turnCount}t`),
              ),
            )
            .when(children.length > 0, (cEl) =>
              cEl.child(
                h_flex()
                  .id(`ab-sub-${a.address}`)
                  .px(5)
                  .py(1)
                  .rounded(4)
                  .bg(childUrgent ? withAlpha(t.working, "22") : t.chrome)
                  .text_size(10)
                  .text_color(childUrgent ? t.working : t.muted)
                  .cursor_pointer()
                  .hover((s) => s.bg(t.selected))
                  .tooltip("Toggle child sub-agents")
                  .on_click((_e, cx) => {
                    cx.stop_propagation();
                    if (expanded) this.expandedParents.delete(a.address);
                    else this.expandedParents.add(a.address);
                    cx.notify();
                  })
                  .child(`${children.length} helper${children.length > 1 ? "s" : ""}`),
              ),
            )
            .when(ocSub > 0 || ocShells > 0, (sEl) =>
              sEl.child(
                div()
                  .px(5)
                  .py(1)
                  .rounded(4)
                  .bg(t.chrome)
                  .text_size(10)
                  .text_color(t.muted)
                  .child([ocSub > 0 ? `${ocSub} sub` : null, ocShells > 0 ? `${ocShells} sh` : null].filter(Boolean).join(" · ")),
              ),
            )
            .when(ocDecode > 0, (dEl) =>
              dEl.child(
                div()
                  .px(5)
                  .py(1)
                  .rounded(4)
                  .bg(t.chrome)
                  .text_size(10)
                  .text_color(t.dim)
                  .child(`${ocDecode}t/s`),
              ),
            )
            .when(ocQueued > 0, (qEl) =>
              qEl.child(
                div()
                  .px(5)
                  .py(1)
                  .rounded(4)
                  .bg(withAlpha(t.accent, "22"))
                  .text_size(10)
                  .text_color(t.accent)
                  .child(`${ocQueued}q`),
              ),
            )
            .when(ocMcpAlert, (mEl) =>
              mEl.child(
                div()
                  .px(5)
                  .py(1)
                  .rounded(4)
                  .bg(withAlpha(t.blocked, "22"))
                  .text_size(10)
                  .font_semibold()
                  .text_color(t.blocked)
                  .child("!MCP"),
              ),
            )
            .when(limits.length > 0, (lEl) =>
              lEl.child(
                h_flex()
                  .px(5)
                  .py(1)
                  .gap(5)
                  .rounded(4)
                  .bg(t.chrome)
                  .children(
                    limits.slice(0, maxLimits).map((l, idx) =>
                      h_flex()
                        .id(`ab-lim-${a.address}-${idx}`)
                        .gap(2)
                        .text_size(10)
                        .child(div().text_color(t.dim).child(l.label))
                        .child(div().font_medium().text_color(pressureTone(t, l.used_pct)).child(`${l.used_pct}%`)),
                    ),
                  ),
              ),
            )
            .when(hasDiff, (dEl) =>
              dEl.child(
                h_flex()
                  .gap(3)
                  .text_size(10)
                  .child(div().text_color(t.done).child(`+${diff.added}`))
                  .child(div().text_color(t.blocked).child(`-${diff.removed}`)),
              ),
            ),
        ),
      )
      .when(expanded && children.length > 0, (el) =>
        el.child(
          v_flex()
            .pl(8)
            .gap(4)
            .border_l(2)
            .border_color(t.border)
            .children(
              children.map((ch) => {
                const chTone =
                  ch.status === "blocked"
                    ? t.blocked
                    : ch.status === "working"
                      ? t.working
                      : ch.status === "done"
                        ? t.done
                        : t.dim;
                return h_flex()
                  .id(`ab-ch-${ch.address}`)
                  .h(20)
                  .px(6)
                  .gap(6)
                  .items_center()
                  .justify_between()
                  .rounded(4)
                  .bg(t.chrome)
                  .cursor_pointer()
                  .hover((s) => s.bg(t.selected))
                  .on_click((_e, cx) => {
                    cx.stop_propagation();
                    run("agent.focus", { terminal: ch.address });
                  })
                  .child(
                    h_flex()
                      .gap(5)
                      .items_center()
                      .flex_1()
                      .min_w(0)
                      .child(div().size(5).rounded_full().bg(chTone))
                      .child(
                        div()
                          .truncate()
                          .text_size(10.5)
                          .text_color(t.muted)
                          .child(ch.name || ch.template || ch.program?.name || ch.address),
                      ),
                  )
                  .when(Number(ch.turn ?? 0) > 0, (tEl) =>
                    tEl.child(div().text_size(10).text_color(t.dim).child(`${ch.turn}t`)),
                  );
              }),
            ),
        ),
      )
      .when(Boolean(ctx && typeof ctx.pct === "number"), (el) => {
        const pct = Math.max(0, Math.min(100, Math.round(ctx.pct)));
        const barTone = pct >= 75 ? pressureTone(t, pct) : t.accent;
        const tip = ctx.limit
          ? `Context ${pct}% (${formatTokens(ctx.used)}/${ctx.estimated_limit ? "~" : ""}${formatTokens(ctx.limit)})`
          : `Context ${pct}%`;
        return el.child(
          div()
            .w_full()
            .h(3)
            .rounded_full()
            .bg(t.chrome)
            .tooltip(tip)
            .child(div().w(`${Math.max(4, pct)}%`).h(3).rounded_full().bg(barTone)),
        );
      })
      .child(
        h_flex()
          .pt(4)
          .border_t(1)
          .border_color(t.border)
          .items_center()
          .justify_between()
          .child(
            h_flex()
              .gap(4)
              .items_center()
              .child(
                h_flex()
                  .id(`ab-peek-${a.address}`)
                  .h(20)
                  .px(6)
                  .gap(4)
                  .items_center()
                  .rounded(4)
                  .text_size(10.5)
                  .text_color(t.dim)
                  .hover((s) => s.bg(t.selected).text_color(t.foreground))
                  .tooltip("Peek terminal overlay")
                  .on_click((_e, cx) => {
                    cx.stop_propagation();
                    run("terminal.peek", { terminal: a.address });
                  })
                  .child(svg("mods/agent-board/eye.svg").size(11))
                  .child("Peek"),
              )
              .child(
                h_flex()
                  .id(`ab-open-${a.address}`)
                  .h(20)
                  .px(6)
                  .gap(4)
                  .items_center()
                  .rounded(4)
                  .text_size(10.5)
                  .text_color(t.dim)
                  .hover((s) => s.bg(t.selected).text_color(t.foreground))
                  .tooltip("Jump to full Studio tab")
                  .on_click((_e, cx) => {
                    cx.stop_propagation();
                    run("space.select", { id: a.space });
                    run("tab.select", { id: a.tab });
                    run("layout.switch", { name: "studio" });
                  })
                  .child(svg("mods/agent-board/arrow-up-right.svg").size(11))
                  .child("Studio"),
              ),
          )
          .child(
            h_flex()
              .id(`ab-pin-${a.address}`)
              .size(20)
              .items_center()
              .justify_center()
              .rounded(4)
              .text_color(a.pinned ? t.accent : t.dim)
              .hover((s) => s.bg(t.selected).text_color(t.foreground))
              .tooltip(a.pinned ? "Unpin agent" : "Pin agent")
              .on_click((_e, cx) => {
                cx.stop_propagation();
                run("terminal.pin", { terminal: a.address, pinned: !a.pinned });
              })
              .child(svg("mods/agent-board/pin.svg").size(11)),
          ),
      );
  }

  renderInspectorHeader(t) {
    const allSpaces = spaces();
    const spaceMap = new Map(allSpaces.map((s) => [s.id, s]));
    const tabMap = new Map(allSpaces.flatMap((s) => s.tabs).map((tb) => [tb.id, tb]));
    const paneMap = new Map(panes().map((p) => [p.pane, p]));
    const termMap = new Map(terminals().map((tr) => [tr.address, tr]));
    const telemetryMap = shared("herdr.telemetry")?.byAddress ?? {};
    const limitsEnabled = areLimitsEnabled();
    const focusAddr = focused()?.agent ?? null;
    const list = agents();
    const a = list.find((x) => x.address === focusAddr) ?? list.find((x) => x.focused) ?? list[0] ?? null;

    if (!a) {
      return h_flex()
        .id("ab-insp-empty")
        .size_full()
        .px(14)
        .items_center()
        .bg(t.chrome)
        .border_b(1)
        .border_color(t.border)
        .text_size(12)
        .text_color(t.dim)
        .child("Select an agent card to inspect its terminal");
    }

    const sp = spaceMap.get(a.space);
    const pane = paneMap.get(a.pane);
    const term = termMap.get(a.address);
    const tel = telemetryMap[a.address] ?? null;
    const machine = sp?.machine ?? (a.space.includes("/") ? a.space.split("/")[0] : null);
    const branch = pane?.branch ?? sp?.branch ?? null;
    const title = this.cardTitle(a, tabMap, paneMap, tel);
    const kind = quotaAgentKind(a);
    const limits = limitsEnabled && kind ? activeLimitsFor(tel) : [];
    const maxLimits = kind === "opencode" ? 3 : 2;
    const ctx = tel?.context ?? null;
    const cache = tel?.cache ?? null;
    const oc = tel?.opencode ?? null;
    const ocDecode = Number(oc?.decode_tok_s ?? 0);
    const ocMcpAlert = Boolean(oc?.mcp?.attention > 0);
    const nowSec = Math.floor(Date.now() / 1000);
    const warmCache = cache?.warm === true && cache.expires_at && cache.expires_at > nowSec;
    const turnCount = Number(term?.turn ?? tel?.turn ?? 0);

    return h_flex()
      .id("ab-insp-head")
      .size_full()
      .px(12)
      .gap(8)
      .items_center()
      .justify_between()
      .bg(t.chrome)
      .border_b(1)
      .border_color(t.border)
      .text_size(12)
      .child(
        h_flex()
          .gap(8)
          .items_center()
          .flex_1()
          .min_w(0)
          .child(programBadge(t, a.program))
          .child(div().font_semibold().truncate().max_w(180).text_color(t.foreground).child(title))
          .when(Boolean(machine), (el) =>
            el.child(
              div()
                .px(5)
                .py(1)
                .rounded(4)
                .bg(t.surface)
                .text_size(10.5)
                .text_color(t.accent)
                .child(machine),
            ),
          )
          .child(
            div()
              .truncate()
              .text_size(11.5)
              .text_color(t.dim)
              .child(branch ? `${a.space_name} · ${branch}` : a.space_name),
          ),
      )
      .child(
        h_flex()
          .gap(6)
          .items_center()
          .flex_none()
          .when(turnCount > 0, (el) =>
            el.child(
              div()
                .px(5)
                .py(1)
                .rounded(4)
                .bg(t.surface)
                .text_size(10.5)
                .text_color(t.dim)
                .child(`${turnCount}t`),
            ),
          )
          .when(Boolean(ctx && typeof ctx.pct === "number"), (el) =>
            el.child(
              div()
                .px(5)
                .py(1)
                .rounded(4)
                .bg(t.surface)
                .text_size(10.5)
                .text_color(pressureTone(t, ctx.pct))
                .child(`ctx ${Math.round(ctx.pct)}%`),
            ),
          )
          .when(warmCache, (el) =>
            el.child(
              div()
                .px(5)
                .py(1)
                .rounded(4)
                .bg(t.surface)
                .text_size(10.5)
                .text_color(cache.expires_at - nowSec < 60 ? t.working : t.done)
                .child(formatCountdownMinSec(cache.expires_at)),
            ),
          )
          .when(ocDecode > 0, (el) =>
            el.child(
              div()
                .px(5)
                .py(1)
                .rounded(4)
                .bg(t.surface)
                .text_size(10.5)
                .text_color(t.dim)
                .child(`${ocDecode}t/s`),
            ),
          )
          .when(ocMcpAlert, (el) =>
            el.child(
              div()
                .px(5)
                .py(1)
                .rounded(4)
                .bg(withAlpha(t.blocked, "22"))
                .text_size(10.5)
                .font_semibold()
                .text_color(t.blocked)
                .child("!MCP"),
            ),
          )
          .when(limits.length > 0, (el) =>
            el.child(
              h_flex()
                .px(5)
                .py(1)
                .gap(4)
                .rounded(4)
                .bg(t.surface)
                .children(
                  limits.slice(0, maxLimits).map((l, idx) =>
                    h_flex()
                      .id(`ab-insp-lim-${idx}`)
                      .gap(2)
                      .text_size(10.5)
                      .child(div().text_color(t.dim).child(l.label))
                      .child(div().font_medium().text_color(pressureTone(t, l.used_pct)).child(`${l.used_pct}%`)),
                  ),
                ),
            ),
          )
          .when(a.status === "working", (el) =>
            el.child(svg("mods/agent-board/spinner.svg").size(12).text_color(t.working).spin(900)),
          )
          .when(a.status === "blocked", (el) =>
            el.child(
              div()
                .px(6)
                .py(1)
                .rounded(4)
                .bg(withAlpha(t.blocked, "26"))
                .text_size(10.5)
                .font_semibold()
                .text_color(t.blocked)
                .child("Needs you"),
            ),
          )
          .child(
            h_flex()
              .id("ab-insp-studio")
              .h(22)
              .px(8)
              .gap(4)
              .items_center()
              .rounded(5)
              .bg(t.surface)
              .border(1)
              .border_color(t.border)
              .text_size(11)
              .text_color(t.muted)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .on_click(() => {
                run("space.select", { id: a.space });
                run("tab.select", { id: a.tab });
                run("layout.switch", { name: "studio" });
              })
              .child(svg("mods/agent-board/arrow-up-right.svg").size(11))
              .child("Open in Studio"),
          ),
      );
  }

  render() {
    const t = theme();
    if (props()?.part === "inspector-head") return this.renderInspectorHeader(t);
    const allSpaces = spaces();
    const spaceMap = new Map(allSpaces.map((s) => [s.id, s]));
    const tabMap = new Map(allSpaces.flatMap((s) => s.tabs).map((tb) => [tb.id, tb]));
    const paneMap = new Map(panes().map((p) => [p.pane, p]));
    const allTerms = terminals();
    const termMap = new Map(allTerms.map((tr) => [tr.address, tr]));
    const childrenMap = new Map();
    for (const tr of allTerms) {
      if (tr.parent) {
        const list = childrenMap.get(tr.parent) ?? [];
        list.push(tr);
        childrenMap.set(tr.parent, list);
      }
    }
    const telemetryMap = shared("herdr.telemetry")?.byAddress ?? {};
    const limitsEnabled = areLimitsEnabled();
    const focusedAgent = focused()?.agent ?? null;

    const machineSet = new Set(["local"]);
    for (const s of allSpaces) {
      if (s.machine) machineSet.add(s.machine);
    }
    const filterOptions = [
      { id: "all", label: "All machines" },
      ...Array.from(machineSet).map((m) => ({
        id: m,
        label: m === "local" ? "This computer" : m,
      })),
    ];

    const filtered = agents().filter((a) => {
      if (this.machineFilter === "all") return true;
      const sp = spaceMap.get(a.space);
      const m = sp?.machine ?? (a.space.includes("/") ? a.space.split("/")[0] : "local");
      return m === this.machineFilter;
    });
    const blockedItems = filtered
      .filter((a) => a.status === "blocked")
      .sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || (a.since ?? Infinity) - (b.since ?? Infinity));

    return v_flex()
      .id("agent-board-root")
      .size_full()
      .bg(t.background)
      .p(12)
      .gap(10)
      .child(
        h_flex()
          .items_center()
          .justify_between()
          .gap(8)
          .child(
            h_flex()
              .gap(8)
              .items_center()
              .child(div().text_size(14).font_semibold().text_color(t.foreground).child("Agent Mission Board"))
              .child(
                div()
                  .px(7)
                  .py(1)
                  .rounded_full()
                  .bg(t.surface)
                  .border(1)
                  .border_color(t.border)
                  .text_size(11)
                  .text_color(t.muted)
                  .child(`${filtered.length} active`),
              )
              .when(blockedItems.length > 0, (el) =>
                el.child(
                  h_flex()
                    .id("ab-next-blocked")
                    .h(22)
                    .px(8)
                    .gap(5)
                    .items_center()
                    .rounded_full()
                    .bg(withAlpha(t.blocked, "24"))
                    .border(1)
                    .border_color(withAlpha(t.blocked, "55"))
                    .text_size(11)
                    .font_semibold()
                    .text_color(t.blocked)
                    .cursor_pointer()
                    .hover((s) => s.bg(withAlpha(t.blocked, "38")))
                    .tooltip("Focus longest-waiting agent")
                    .on_click(() => this.focusNextBlocked(blockedItems))
                    .child(div().size(6).rounded_full().bg(t.blocked))
                    .child(`Next Waiting (${blockedItems.length})`),
                ),
              )
              .child(
                h_flex()
                  .id("ab-sessions")
                  .h(22)
                  .px(8)
                  .gap(5)
                  .items_center()
                  .rounded_full()
                  .border(1)
                  .border_color(t.border)
                  .text_size(11)
                  .text_color(t.muted)
                  .cursor_pointer()
                  .hover((s) => s.bg(t.hover).text_color(t.foreground))
                  .tooltip("All agent sessions on every machine: resume, fork, tokens")
                  .on_click(() => run("mod.open", { name: "agent-sessions" }))
                  .child(svg("mods/agent-sessions/history.svg").size(12).text_color(t.dim))
                  .child("All sessions"),
              ),
          )
          .child(
            h_flex()
              .gap(4)
              .p(2)
              .rounded(7)
              .bg(t.chrome)
              .border(1)
              .border_color(t.border)
              .children(
                filterOptions.map((opt) => {
                  const sel = this.machineFilter === opt.id;
                  return h_flex()
                    .id(`ab-flt-${opt.id}`)
                    .h(22)
                    .px(8)
                    .items_center()
                    .rounded(5)
                    .text_size(11)
                    .cursor_pointer()
                    .when(sel, (el) => el.bg(t.selected).text_color(t.foreground).font_medium())
                    .when(!sel, (el) =>
                      el.text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground)),
                    )
                    .on_click((_e, cx) => {
                      this.machineFilter = opt.id;
                      cx.notify();
                    })
                    .child(opt.label);
                }),
              ),
          ),
      )
      .child(
        div()
          .flex()
          .flex_row()
          .flex_1()
          .min_h(0)
          .gap(10)
          .children(
            COLUMNS.map((col) => {
              const items = filtered
                .filter((a) => a.status === col.key)
                .sort((a, b) =>
                  col.key === "blocked"
                    ? (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || (a.since ?? Infinity) - (b.since ?? Infinity)
                    : (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || (b.seq ?? 0) - (a.seq ?? 0),
                );
              const toneColor = t[col.tone] ?? t.muted;
              return v_flex()
                .flex_1()
                .h_full()
                .min_w(150)
                .min_h(0)
                .rounded(10)
                .bg(t.chrome)
                .border(1)
                .border_color(t.border)
                .p(8)
                .gap(8)
                .child(
                  h_flex()
                    .px(4)
                    .h(24)
                    .items_center()
                    .justify_between()
                    .child(
                      h_flex()
                        .gap(6)
                        .items_center()
                        .child(div().size(7).rounded_full().bg(toneColor))
                        .child(
                          div()
                            .text_size(12)
                            .font_semibold()
                            .text_color(t.foreground)
                            .child(col.title),
                        ),
                    )
                    .child(
                      div()
                        .px(6)
                        .py(1)
                        .rounded(4)
                        .bg(t.surface)
                        .text_size(10.5)
                        .text_color(toneColor)
                        .child(String(items.length)),
                    ),
                )
                .child(
                  v_flex()
                    .id(`ab-col-${col.key}`)
                    .flex_1()
                    .min_h(0)
                    .gap(8)
                    .overflow_y_scrollbar()
                    .when(items.length === 0, (el) =>
                      el.child(
                        div()
                          .p(12)
                          .text_size(11.5)
                          .text_color(t.dim)
                          .child(`No ${col.title.toLowerCase()} agents`),
                      ),
                    )
                    .children(
                      items.map((a) =>
                        this.renderCard(
                          t,
                          a,
                          spaceMap,
                          tabMap,
                          paneMap,
                          termMap,
                          childrenMap,
                          telemetryMap,
                          focusedAgent,
                          limitsEnabled,
                        ),
                      ),
                    ),
                );
            }),
          ),
      );
  }
}
