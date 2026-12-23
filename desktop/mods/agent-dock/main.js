import { View, div, image, svg } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle } from "gpui-base";
import {
  agents,
  checking,
  focused,
  layout,
  layoutOptions,
  nextCommand,
  openOverlay,
  panes,
  props,
  run,
  setAgentOrder,
  setShared,
  shared,
  spaces,
  terminals,
  theme,
  window as win,
} from "herdr";
import {
  DOCK_WIDTH,
  RAIL_WIDTH,
  SECTIONS,
  activityOf,
  ageLabel,
  agentTitle,
  expanded,
  findNode,
  formatTokens,
  formatUsd,
  helperTree,
  justFinished,
  attention,
  plan,
  shortModel,
  waitingQueue,
} from "./model.js";

import { customize, newEditor, personalize } from "./personalize.js";
import { look, navigation, quickStart, tools } from "./flight.js";
import { lookPanel, newLook } from "./look.js";

const DOCK = "dock";
const SIDEBAR = "sidebar";
const AGENT_LIST = "dock-list";
const SESSIONS = "dock-sessions";
const SESSIONS_BAR = 36;
const SIDEBAR_EXPAND = "sidebar-expand";
const DEFAULT_SIDEBAR_WIDTH = 240;
// Shared rather than localStorage: the head, list and foot are separate copies with
// different props, and localStorage is per mod and props.
const WIDTH_KEY = "agent-dock.width";
const SCOPE_KEY = "agent-dock.scope";
const FOCUS_KEY = "agent-dock.focus";
const AUTO_FOLDED_KEY = "agent-dock.auto-folded";

const icon = (name) => `mods/agent-dock/${name}.svg`;
// With a backdrop the layout paints behind the dock. A veil lets it through but keeps small text readable.
const hasBackdrop = () => (layoutOptions().backdrop ?? "off") !== "off";
const stop = (_e, cx) => cx.stop_propagation();

function withAlpha(hex, alpha2) {
  const raw = String(hex ?? "").trim();
  if (/^#[0-9a-fA-F]{6}$/.test(raw)) return `${raw}${alpha2}`;
  if (/^#[0-9a-fA-F]{8}$/.test(raw)) return `${raw.slice(0, 7)}${alpha2}`;
  return raw || "#00000000";
}

function pressureTone(t, pct) {
  if (pct >= 90) return t.blocked;
  if (pct >= 75) return t.working;
  if (pct >= 50) return t.foreground;
  return t.muted;
}

const dockNode = () => findNode(layout(), DOCK);
const dockWidth = () => dockNode()?.size?.px ?? DOCK_WIDTH;
const flight = () => shared("layout") === "flightdeck";
const isRail = () => !expanded(flight() ? sidebarWidth() : dockWidth());
// The macOS rail leaves room for the window buttons, as the shipped sidebar does.
const sidebarRail = () => (win()?.platform === "macos" ? 76 : 44);
const sidebarWidth = () => {
  const node = findNode(layout(), SIDEBAR);
  return node && !node.hidden ? node.size?.px ?? null : null;
};

function foldDock() {
  const width = dockWidth();
  if (expanded(width)) setShared(WIDTH_KEY, width);
  run("layout.resize", { id: DOCK, px: RAIL_WIDTH });
}

function unfoldDock() {
  const saved = shared(WIDTH_KEY);
  run("layout.resize", { id: DOCK, px: expanded(saved) ? saved : DOCK_WIDTH });
}

// A fold by hand ends any automatic fold, so closing Files later leaves the dock alone,
// and ends Focus, so a later Focus click does not restore widths from before.
function toggleDock() {
  setShared(AUTO_FOLDED_KEY, null);
  setShared(FOCUS_KEY, null);
  if (isRail()) unfoldDock();
  else foldDock();
}

const agentsMinimized = () => Boolean(findNode(layout(), AGENT_LIST)?.hidden);

// Minimized, the agents are just their title bar and the sessions below take the height.
function toggleAgents() {
  const root = layout();
  const list = findNode(root, AGENT_LIST);
  if (!list) return;
  // A sessions list dragged open from its own title bar has a fixed height, which would not fill.
  if (!list.hidden && findNode(root, SESSIONS)?.size?.px > SESSIONS_BAR) run("layout.resize", { id: SESSIONS, weight: 2 });
  run(list.hidden ? "layout.show" : "layout.hide", { id: AGENT_LIST });
}

// A hidden sidebar counts as folded: either way the panes have the width.
const bothFolded = () => !expanded(sidebarWidth()) && isRail();

// Focus folds both sides to rails and remembers their widths. It counts as on only while
// both are still rails; the head forgets the widths once either side unfolds.
function focusActive() {
  return Boolean(shared(FOCUS_KEY)) && bothFolded();
}

// One button for both directions: with both sides folded, by Focus or by hand, it unfolds
// them, to the widths Focus saved or else each side's last width.
function toggleFocus() {
  const saved = shared(FOCUS_KEY);
  if (bothFolded()) {
    setShared(FOCUS_KEY, null);
    setShared(AUTO_FOLDED_KEY, null);
    if (expanded(saved?.sidebar)) run("layout.resize", { id: SIDEBAR, px: saved.sidebar });
    else expandSidebar();
    if (expanded(saved?.dock)) run("layout.resize", { id: DOCK, px: saved.dock });
    else unfoldDock();
    return;
  }
  const left = sidebarWidth();
  const right = dockWidth();
  setShared(FOCUS_KEY, { sidebar: left, dock: right });
  if (expanded(left)) {
    // The shipped sidebar's own expand button reads this key, so it restores the same width.
    setShared(JSON.stringify(["sidebar.width", shared("layout")]), left);
    run("layout.resize", { id: SIDEBAR, px: sidebarRail() });
  }
  if (expanded(right)) foldDock();
}

// The shipped sidebar's expand button sits at the foot of its agents list, which Orbit
// moves to the dock, so a folded sidebar gets this one instead.
function expandSidebar() {
  setShared(FOCUS_KEY, null);
  const remembered = shared(JSON.stringify(["sidebar.width", shared("layout")]));
  run("layout.resize", { id: SIDEBAR, px: expanded(remembered) ? remembered : DEFAULT_SIDEBAR_WIDTH });
}

function syncSidebarExpand() {
  const root = layout();
  const sidebar = findNode(root, SIDEBAR);
  const button = findNode(root, SIDEBAR_EXPAND);
  if (!sidebar || !button) return;
  // The shipped top row draws its own toggle on a folded rail, except where the macOS window
  // buttons take that spot.
  const w = win();
  const noTopToggle = w?.platform === "macos" && !w?.fullscreen && w?.titlebar === "none";
  const wanted = noTopToggle && !sidebar.hidden && !expanded(sidebar.size?.px);
  if (Boolean(button.hidden) === wanted) run(wanted ? "layout.show" : "layout.hide", { id: SIDEBAR_EXPAND });
}

function toggleScope() {
  setShared(SCOPE_KEY, shared(SCOPE_KEY) === "space" ? "all" : "space");
}

function focusNextWaiting() {
  const { target, waiting } = attention(agents(), terminals(), focused()?.terminal);
  if (target && (waiting || flight())) run("agent.focus", { terminal: target });
}

// Dev Pulse publishes the telemetry, and Herdr keeps the last copy across restarts. With the
// bar hidden, Dev Pulse may never have started, so that copy could be from a past session.
function liveTelemetry() {
  const barShown = layoutOptions().telemetry_bar !== false && !findNode(layout(), "pulse")?.hidden;
  return barShown ? shared("herdr.telemetry")?.byAddress ?? {} : {};
}

function programIcon(program, size, color) {
  if (!program?.icon) return null;
  return program.tint ? svg(program.icon).size(size).flex_none().text_color(color) : image(program.icon).size(size).flex_none();
}

function statusMark(t, status, size = 12) {
  const slot = h_flex().w(14).flex_none().items_center().justify_center();
  if (status === "working" && layoutOptions().motion === false) return slot.child(div().size(7).rounded(2).bg(t.working));
  if (status === "working") return slot.child(svg(icon("spinner")).size(size).text_color(t.working).spin(900));
  if (status === "blocked") return slot.child(div().font_semibold().text_size(13).text_color(t.blocked).child("!"));
  if (status === "done") return slot.child(div().font_semibold().text_size(13).text_color(t.done).child("✓"));
  if (status === "idle") return slot.child(div().size(7).rounded_full().border(1.5).border_color(t.idle ?? t.dim));
  return slot.child(div().size(7).rounded_full().border(1.5).border_color(t.unknown ?? t.dim));
}

// Two drawings on top of each other, each in one theme color, so they follow any theme.
function illustration(t, name) {
  const layer = (file, color) => svg(`mods/agent-dock/art/${file}.svg`).absolute().top(0).left(0).w(120).h(72).text_color(color);
  return div().relative().flex_none().w(120).h(72).mb(4).child(layer(name, t.dim)).child(layer(`${name}-light`, t.accent));
}

function iconButton(t, id, glyph, label, action, { active = false, size = 26 } = {}) {
  return h_flex()
    .id(id)
    .size(size)
    .flex_none()
    .items_center()
    .justify_center()
    .rounded(7)
    .text_color(active ? t.accent : t.dim)
    .when(active, (el) => el.bg(withAlpha(t.accent, "1f")))
    .hover((s) => s.bg(t.hover).text_color(active ? t.accent : t.foreground))
    .cursor_pointer()
    .tooltip(label)
    .accessibility_label(label)
    .on_mouse_down("left", stop)
    .on_click((_e, cx) => {
      cx.stop_propagation();
      action();
      // Some actions only change this copy's own state, which no live data change redraws.
      cx.notify();
    })
    .child(svg(icon(glyph)).size(15));
}

export default class AgentDock extends View {
  init(_props, cx) {
    this.part = props()?.part ?? (props()?.overlay ? "guide" : "list");
    if (this.part === "personalize") this.editor = newEditor();
    if (this.part === "look") this.look = newLook(cx);
    this.hoveredCard = null;
    this.hovering = false;
    this.lastGroups = null;
    this.details = new Set();
    this.folded = new Set();
    this.lit = new Set();
    this.idleKey = flight() ? "flightdeck.idle.open" : "idle.open";
    const idle = localStorage.getItem(this.idleKey);
    this.idleChoice = idle == null ? null : idle === "true";
    this.scroll = ScrollHandle.new();
    if (checking()) return;

    if (this.part === "list") {
      // Ages are in minutes, so a redraw every half minute is enough; none while hidden.
      cx.timer.every(30000, (cx) => {
        if (win()?.visible !== false && agents().length > 0) cx.notify();
      });
    }
    if (this.part === "head" || this.part === "nav") {
      // Mod commands reach every shown copy, so exactly one part answers them.
      cx.spawn(async (cx) => {
        for (;;) {
          const command = await nextCommand();
          if (command === "customize") customize();
          else if (command === "next") focusNextWaiting();
          else if (this.part === "nav") continue;
          else if (command === "fold") toggleDock();
          else if (command === "focus") toggleFocus();
          else if (command === "scope") toggleScope();
          else if (command === "minimize") toggleAgents();
          cx.notify();
        }
      });
    }
  }

  // Files and Changes open beside the panes; the dock steps down to its rail meanwhile so the
  // terminals keep their width, and comes back when the panel closes if it folded itself.
  syncPanel() {
    const panel = findNode(layout(), "panel");
    const open = Boolean(panel && !panel.hidden);
    if (this.panelOpen === undefined || checking()) {
      this.panelOpen = open;
      return;
    }
    if (open === this.panelOpen) return;
    this.panelOpen = open;
    if (open) {
      if (layoutOptions().files_panel !== "keep" && !isRail()) {
        foldDock();
        setShared(AUTO_FOLDED_KEY, true);
      }
      return;
    }
    // A dock that folded itself unfolds itself, whatever the option says by now. Under Focus
    // it stays a rail, and Focus brings it back at its full width instead.
    if (!shared(AUTO_FOLDED_KEY)) return;
    setShared(AUTO_FOLDED_KEY, null);
    if (focusActive()) setShared(FOCUS_KEY, { ...shared(FOCUS_KEY), dock: shared(WIDTH_KEY) ?? DOCK_WIDTH });
    else unfoldDock();
  }

  // Unfolding either side by hand, by any control, ends Focus. Waiting until Focus has been
  // seen on keeps the moment it starts, before the resizes land, from ending it.
  syncFocus() {
    if (focusActive()) this.focusSeen = true;
    else if (this.focusSeen) {
      this.focusSeen = false;
      if (shared(FOCUS_KEY)) setShared(FOCUS_KEY, null);
    }
  }

  // ---- head ---------------------------------------------------------------------------

  scopeToggle(t) {
    const scope = shared(SCOPE_KEY) === "space" ? "space" : "all";
    const segment = (value, label, tip) =>
      h_flex()
        .id(`dock-scope-${value}`)
        .h(20)
        .px(8)
        .items_center()
        .rounded(5)
        .text_size(11.5)
        .cursor_pointer()
        .tooltip(tip)
        .on_mouse_down("left", stop)
        .on_click((_e, cx) => {
          cx.stop_propagation();
          setShared(SCOPE_KEY, value);
        })
        .when(scope === value, (el) => el.bg(t.background).text_color(t.foreground).font_medium())
        .when(scope !== value, (el) => el.text_color(t.dim).hover((s) => s.text_color(t.foreground)))
        .child(label);
    return h_flex()
      .flex_none()
      .h(24)
      .p(2)
      .gap(2)
      .items_center()
      .rounded(7)
      .bg(t.hover)
      .child(segment("all", "All", "Agents in every space"))
      .child(segment("space", "Here", "Agents in this space. Needs you always lists every space."));
  }

  head(t) {
    this.syncPanel();
    if (!checking()) {
      this.syncFocus();
      syncSidebarExpand();
    }
    const rail = isRail();
    const fold = iconButton(t, "dock-fold", "dock", rail ? "Expand agents" : "Fold agents to a rail", toggleDock);
    // pt(11): the row's middle meets the tab labels, one line across the top, as on the left.
    if (rail) return h_flex().size_full().pt(11).justify_center().child(fold);

    const list = agents();
    const waiting = waitingQueue(list, terminals()).length;
    const minimized = agentsMinimized();
    return h_flex()
      .size_full()
      .pt(11)
      .pl(8)
      .pr(10)
      .gap(6)
      .items_center()
      .child(fold)
      .child(
        h_flex()
          .flex_1()
          .min_w(0)
          .gap(4)
          .items_center()
          .text_size(13)
          .child(
            h_flex()
              .id("dock-minimize")
              .h(24)
              .px(4)
              .gap(6)
              .flex_none()
              .items_center()
              .rounded(6)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover))
              .tooltip(minimized ? "Expand agents" : "Minimize agents")
              .on_mouse_down("left", stop)
              .on_click((_e, cx) => {
                cx.stop_propagation();
                toggleAgents();
              })
              .child(div().font_medium().text_color(t.foreground).child("Agents"))
              .when(list.length > 0, (el) => el.child(div().text_color(t.dim).child(String(list.length))))
              .child(svg(icon(minimized ? "chevron-right" : "chevron-down")).size(12).text_color(t.dim)),
          )
          .when(waiting > 0, (el) =>
            el.child(
              h_flex()
                .h(18)
                .px(6)
                .flex_none()
                .items_center()
                .rounded(5)
                .bg(withAlpha(t.blocked, "26"))
                .text_size(10.5)
                .font_semibold()
                .text_color(t.blocked)
                .child(`${waiting} ${waiting === 1 ? "needs" : "need"} you`),
            ),
          ),
      )
      .when(!minimized, (el) => el.child(this.scopeToggle(t)));
  }

  // ---- foot ---------------------------------------------------------------------------

  foot(t) {
    const rail = isRail();
    const list = agents();
    const waiting = waitingQueue(list, terminals()).length;
    const folded = bothFolded();
    const focusButton = iconButton(t, "dock-focus", "focus", folded ? "Unfold both sides" : "Focus: fold both sides to rails", toggleFocus, {
      active: folded,
    });

    const next = h_flex()
      .id("dock-next")
      .h(24)
      .px(rail ? 0 : 8)
      .when(rail, (el) => el.w(36).justify_center())
      .gap(6)
      .items_center()
      .rounded(6)
      .bg(withAlpha(t.blocked, "22"))
      .text_color(t.blocked)
      .text_size(11.5)
      .font_semibold()
      .cursor_pointer()
      .hover((s) => s.bg(withAlpha(t.blocked, "38")))
      .tooltip("Show the agent that has waited longest")
      .on_click(() => focusNextWaiting())
      .child(svg(icon("next")).size(13))
      .child(rail ? String(waiting) : `Next · ${waiting} waiting`);

    if (rail) {
      return v_flex()
        .size_full()
        .border_t(1)
        .border_color(t.border)
        .items_center()
        .justify_center()
        .child(waiting > 0 ? next : focusButton);
    }

    const count = (status) => list.filter((a) => a.status === status).length;
    const summary = h_flex()
      .gap(10)
      .items_center()
      .text_size(11.5)
      .text_color(t.dim)
      .when(list.length === 0, (el) => el.child("No agents"))
      .children(
        ["working", "done", "idle"]
          .filter((s) => count(s) > 0)
          .map((s) => h_flex().gap(4).items_center().child(statusMark(t, s, 11).w(11)).child(`${count(s)} ${s}`)),
      );

    return h_flex()
      .size_full()
      .px(8)
      .gap(6)
      .items_center()
      .justify_between()
      .border_t(1)
      .border_color(t.border)
      .child(waiting > 0 ? next : summary)
      .child(focusButton);
  }

  // ---- list ---------------------------------------------------------------------------

  helperChoices() {
    try {
      const value = JSON.parse(localStorage.getItem("helpers.shown") ?? "{}");
      return value && typeof value === "object" && !Array.isArray(value) ? value : {};
    } catch {
      return {};
    }
  }

  helpersShown(address, kids) {
    if (kids.some((k) => k.status === "blocked")) return true;
    const choice = this.helperChoices()[address];
    return choice ?? layoutOptions().helpers === "show";
  }

  toggleHelpers(address, kids, cx) {
    const shown = this.helpersShown(address, kids);
    localStorage.setItem("helpers.shown", JSON.stringify({ ...this.helperChoices(), [address]: !shown }));
    cx.notify();
  }

  sectionHeader(t, group, members) {
    const meta = SECTIONS.find((s) => s.key === group.key);
    const label = group.key === "pinned" ? "Pinned" : meta?.label ?? group.key;
    const idle = group.key === "idle";
    const open = idle ? this.idleOpen : !this.folded.has(group.key);
    const tone = group.key === "blocked" ? t.blocked : group.key === "working" ? t.working : group.key === "done" ? t.done : t.muted;
    return h_flex()
      .id(`dock-section-${group.key}`)
      .flex_none()
      .h(24)
      .mt(4)
      .px(4)
      .gap(6)
      .items_center()
      .rounded(6)
      .text_size(11.5)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => {
        if (idle) {
          this.idleChoice = !open;
          localStorage.setItem(this.idleKey, String(this.idleChoice));
        } else if (open) this.folded.add(group.key);
        else this.folded.delete(group.key);
        cx.notify();
      })
      .child(div().font_medium().text_color(tone).child(label))
      .child(div().text_color(t.dim).child(String(members)))
      .child(div().flex_1())
      .child(svg(icon(open ? "chevron-down" : "chevron-right")).size(12).text_color(t.dim));
  }

  helperRows(t, parent, kids, listed, shownTerminal) {
    return kids.map((k) => {
      const pic = programIcon(k.terminal.program, 13, t.muted);
      const name = k.terminal.name || k.terminal.template || k.terminal.program?.name || k.terminal.address;
      return h_flex()
        .id(`dock-helper-${parent}-${k.terminal.address}`)
        .h(24)
        .pr(4)
        .items_center()
        .rounded(6)
        .when(k.terminal.address === shownTerminal, (el) => el.bg(t.selected))
        .hover((s) => s.bg(t.hover))
        .cursor_pointer()
        .on_click((_e, cx) => {
          cx.stop_propagation();
          run(listed.has(k.terminal.address) ? "agent.focus" : "terminal.peek", { terminal: k.terminal.address });
        })
        .children(
          k.lines.map((line) =>
            div()
              .self_start()
              .mt(-3)
              .ml(6)
              .w(8)
              .h(15)
              .flex_none()
              .when(Boolean(line), (el) => el.border_l(1.5).border_color(t.input))
              .when(line === "└" || line === "├", (el) => el.border_b(1.5).rounded_bl(5)),
          ),
        )
        .when(Boolean(pic), (el) => el.child(div().ml(4).mr(6).child(pic)))
        .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.muted).child(name))
        .child(statusMark(t, k.status, 11));
    });
  }

  detailChips(t, tel) {
    const chips = [];
    const chip = (label, value, tone = t.muted) =>
      h_flex()
        .h(18)
        .px(6)
        .gap(4)
        .items_center()
        .rounded(5)
        .bg(t.chrome)
        .text_size(10.5)
        .child(div().text_color(t.dim).child(label))
        .child(div().text_color(tone).child(value));
    if (tel?.model) chips.push(chip("model", [tel.model, tel.effort, tel.mode].filter(Boolean).join(" · ")));
    const c = tel?.context;
    if (c?.pct != null) {
      const span = c.used && c.limit ? ` · ${formatTokens(c.used)}/${formatTokens(c.limit)}` : "";
      chips.push(chip("context", `${c.pct}%${span}`, pressureTone(t, c.pct)));
    }
    const cost = formatUsd(tel?.cost?.usd);
    if (cost) {
      const burn = Number(tel?.burn_usd_hr ?? 0);
      const spent = `${tel.cost.estimated ? "~" : ""}${cost}`;
      chips.push(chip("cost", burn > 0.01 ? `${spent} · $${burn.toFixed(2)}/h` : spent));
    }
    const diff = tel?.diff;
    if (diff && (diff.added > 0 || diff.removed > 0)) {
      chips.push(
        h_flex()
          .h(18)
          .px(6)
          .gap(4)
          .items_center()
          .rounded(5)
          .bg(t.chrome)
          .text_size(10.5)
          .child(div().text_color(t.dim).child("diff"))
          .child(div().text_color(t.done).child(`+${diff.added}`))
          .child(div().text_color(t.blocked).child(`−${diff.removed}`)),
      );
    }
    if (Number(tel?.turn) > 0) chips.push(chip("turns", String(tel.turn)));
    const compactions = Number(tel?.runtime?.compactions ?? 0);
    if (compactions > 0) chips.push(chip("compacted", `${compactions}×`));
    if (tel?.runtime?.permission_mode) chips.push(chip("mode", tel.runtime.permission_mode));
    const limitsOn = layoutOptions().agent_limits !== "hide" && shared("herdr.agent_limits") !== "off";
    if (limitsOn) {
      const nowSec = Date.now() / 1000;
      for (const l of tel?.limits ?? []) {
        if (l.resets_at && l.resets_at <= nowSec) continue;
        chips.push(chip(l.label, `${l.used_pct}%`, pressureTone(t, l.used_pct)));
      }
    }
    return chips;
  }

  // Light under a card: a slow pulse while the agent waits, one fade when it finishes. Both
  // run natively, without redrawing the dock.
  glow(t, a) {
    const light = (id, color) => div().id(id).absolute().inset_0().rounded(8).bg(withAlpha(color, "38"));
    if (a.status === "blocked") return light(`dock-glow-${a.address}`, t.blocked).loop("opacity", { from: 0.1, to: 1, period: 2800 });
    if (a.status !== "done") return null;
    return light(`dock-lit-${a.address}`, t.done)
      .opacity(this.lit.has(a.address) ? 1 : 0)
      .transition("opacity", { duration: 2400, easing: "ease-out" });
  }

  noteFinished(all, cx) {
    const fresh = layoutOptions().status_glow === true ? justFinished(this.statuses, all) : [];
    this.statuses = new Map(all.map((a) => [a.address, a.status]));
    if (fresh.length === 0) return;
    for (const address of fresh) this.lit.add(address);
    // Drawn lit once, then let go: the change is what the transition fades.
    cx.timer.after(120, (cx) => {
      for (const address of fresh) this.lit.delete(address);
      cx.notify();
    });
  }

  card(t, a, ctx) {
    const { tabs, paneMap, spaceMap, telemetry, plan: p, listed, shownTerminal, now, compact } = ctx;
    const tel = telemetry[a.address] ?? null;
    const pane = paneMap.get(a.pane);
    const space = spaceMap.get(a.space);
    const title = agentTitle(a, { tab: tabs.get(a.tab), pane, telemetry: tel });
    const branch = pane?.branch ?? space?.branch ?? null;
    const machine = space?.machine ?? (a.address.includes("/") ? a.address.split("/")[0] : null);
    const activity = activityOf(a, tel);
    const kids = p.helpers.get(a.address) ?? [];
    const kidsShown = kids.length > 0 && this.helpersShown(a.address, kids);
    const familyStatus = p.familyStatus.get(a.address) ?? a.status;
    const isFocused = a.focused || a.address === shownTerminal;
    const hovered = this.hoveredCard === a.address;
    const showDetails = this.details.has(a.address);
    const age = a.since ? ageLabel(now - a.since) : "";
    const blocked = a.status === "blocked";
    const ctxPct = tel?.context?.pct;
    const model = shortModel(tel?.model);
    const meta = [model, tel?.effort].filter(Boolean).join(" · ");
    const where = [a.space_name, compact && a.program?.name, branch, machine].filter(Boolean).join(" · ");

    // A pin is the one change made from inside the list that should move rows at once.
    const pin = iconButton(t, `dock-pin-${a.address}`, a.pinned ? "pin-off" : "pin", a.pinned ? "Unpin" : "Pin to the top", () => {
      this.lastGroups = null;
      run("terminal.pin", { terminal: a.address, pinned: !a.pinned });
    }, { size: 20 });
    const more = iconButton(t, `dock-more-${a.address}`, showDetails ? "chevron-down" : "chevron-right", showDetails ? "Hide details" : "Details", () => {
      if (showDetails) this.details.delete(a.address);
      else this.details.add(a.address);
    }, { size: 20 });

    // Both states take the same width, so hovering never shifts the title.
    const corner = h_flex()
      .w(48)
      .flex_none()
      .gap(2)
      .items_center()
      .justify_end()
      .when(hovered, (el) => el.child(pin).child(more))
      .when(!hovered, (el) =>
        el
          .when(Boolean(age), (x) =>
            x.child(
              blocked
                ? h_flex().h(16).px(4).items_center().rounded(4).bg(withAlpha(t.blocked, "26")).text_size(10.5).font_semibold().text_color(t.blocked).child(age)
                : div().text_size(10.5).text_color(t.dim).child(age),
            ),
          )
          .child(statusMark(t, a.status)),
      );

    const titleRow = h_flex()
      .h(18)
      .gap(7)
      .items_center()
      .child(programIcon(a.program, 15, t.foreground) ?? div().size(15).flex_none())
      .child(
        div()
          .flex_1()
          .min_w(0)
          .truncate()
          .text_size(12.5)
          .font_semibold()
          .text_color(a.status === "idle" && !isFocused ? t.muted : t.foreground)
          .child(title),
      )
      .child(corner);

    const hasDetail = activity?.tool || activity?.subagents || activity?.tone === "blocked";
    const activityRow =
      activity && (!flight() || hasDetail) &&
      h_flex()
        .h(16)
        .gap(5)
        .items_center()
        .text_size(11.5)
        .when(Boolean(activity.tool), (el) => el.child(div().flex_none().font_medium().text_color(t.working).child(activity.tool)))
        .when(!activity.tool && activity.tone === "working", (el) =>
          el.child(div().flex_none().text_color(t.working)
              .when(layoutOptions().motion === false, (x) => x.child("Thinking"))
              .when(layoutOptions().motion !== false, (x) => x.frames(["Thinking", "Thinking.", "Thinking..", "Thinking..."], 450))),
        )
        .when(activity.tone !== "working" || Boolean(activity.tool), (el) =>
          el.child(
            div()
              .flex_1()
              .min_w(0)
              .truncate()
              .text_color(activity.tone === "blocked" ? t.blocked : t.muted)
              .child(activity.text),
          ),
        )
        .when(!activity.tool && activity.tone === "working", (el) => el.child(div().flex_1()))
        .when(activity.subagents > 0, (el) =>
          el.child(
            div()
              .flex_none()
              .text_size(10.5)
              .text_color(t.dim)
              .child(`${activity.subagents} ${activity.subagents === 1 ? "subagent" : "subagents"}`),
          ),
        );

    const helperToggle =
      kids.length > 0 &&
      h_flex()
        .id(`dock-helpers-${a.address}`)
        .h(16)
        .px(4)
        .gap(3)
        .flex_none()
        .items_center()
        .rounded(4)
        .text_size(10.5)
        .text_color(familyStatus !== a.status && !kidsShown ? t[familyStatus] ?? t.dim : t.dim)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .tooltip(kidsShown ? "Hide helpers" : "Show helpers")
        .on_mouse_down("left", stop)
        .on_click((_e, cx) => {
          cx.stop_propagation();
          this.toggleHelpers(a.address, kids, cx);
        })
        .child(svg(icon(kidsShown ? "chevron-down" : "chevron-right")).size(10))
        .child(`${kids.length} ${kids.length === 1 ? "helper" : "helpers"}`);

    const metaRow = h_flex()
      .h(15)
      .gap(6)
      .items_center()
      .text_size(11)
      .text_color(t.dim)
      .child(div().flex_1().min_w(0).truncate().child(compact ? where : meta || a.program?.name || ""))
      .when(flight() && isFocused && !hovered, (el) => el.child(pin).child(more))
      .when(Boolean(helperToggle), (el) => el.child(helperToggle))
      .when(ctxPct != null, (el) =>
        el.child(
          h_flex()
            .flex_none()
            .gap(5)
            .items_center()
            .tooltip(`Context ${ctxPct}% used`)
            .child(
              div()
                .w(26)
                .h(4)
                .rounded_full()
                .bg(t.hover)
                .child(div().h_full().w(`${Math.max(4, Math.min(100, ctxPct))}%`).rounded_full().bg(pressureTone(t, ctxPct))),
            )
            .child(div().text_color(pressureTone(t, ctxPct)).child(`${ctxPct}%`)),
        ),
      );

    const inbox = flight();
    const glow = layoutOptions().status_glow === true ? this.glow(t, a) : null;
    // An ordinary inbox row blends into the sidebar, so over a backdrop it has no fill of its own.
    const plain = hasBackdrop() ? withAlpha(t.chrome, "00") : t.chrome;
    const borderColor = blocked ? t.blocked : isFocused ? t.accent : inbox ? plain : t.border;
    return v_flex()
      .id(`dock-card-${a.address}`)
      .flex_none()
      .px(10)
      .py(8)
      .gap(compact ? 3 : 4)
      .rounded(9)
      .bg(inbox ? (isFocused ? t.selected : blocked ? t.surface : plain) : t.background)
      .border(1)
      .accessibility_label(`${title}, ${a.status}, ${where}`)
      .when(blocked, (el) => el.border_l(3))
      .border_color(borderColor)
      .hover((s) => s.bg(t.hover).border_color(blocked ? t.blocked : isFocused ? t.accent : t.input))
      .cursor_pointer()
      .tooltip([title, where].filter(Boolean).join("\n"))
      .on_hover((over, cx) => {
        if (over) this.hoveredCard = a.address;
        else if (this.hoveredCard === a.address) this.hoveredCard = null;
        cx.notify();
      })
      .on_click(() => run("agent.focus", { terminal: a.address }))
      .when(Boolean(glow), (el) => el.relative().child(glow))
      .child(titleRow)
      .when(!compact && Boolean(where), (el) => el.child(div().h(15).truncate().text_size(11).text_color(t.dim).child(where)))
      .when(Boolean(activityRow), (el) => el.child(activityRow))
      .child(metaRow)
      .when(showDetails, (el) => {
        const chips = this.detailChips(t, tel);
        return el.child(
          h_flex()
            .pt(4)
            .gap(4)
            .flex_wrap()
            .border_t(1)
            .border_color(t.border)
            .mt(2)
            .when(chips.length === 0, (x) => x.child(div().text_size(10.5).text_color(t.dim).child("No details reported. See Activity in the setup guide.")))
            .children(chips),
        );
      })
      .when(kidsShown, (el) =>
        el.child(v_flex().mt(2).pt(2).border_t(1).border_color(t.border).children(this.helperRows(t, a.address, kids, listed, shownTerminal))),
      );
  }

  railCell(t, a, shownTerminal, tabs, paneMap, telemetry) {
    const isFocused = a.focused || a.address === shownTerminal;
    const title = agentTitle(a, { tab: tabs.get(a.tab), pane: paneMap.get(a.pane), telemetry: telemetry[a.address] ?? null });
    return h_flex()
      .flex_none()
      .justify_center()
      .child(
        h_flex()
          .id(`dock-rail-${a.address}`)
          .relative()
          .w(38)
          .h(34)
          .items_center()
          .justify_center()
          .rounded(8)
          .when(isFocused, (el) => el.bg(t.selected))
          .when(a.status === "blocked", (el) => el.bg(withAlpha(t.blocked, "22")))
          .hover((s) => s.bg(t.hover))
          .cursor_pointer()
          .accessibility_label(`${title}, ${a.status}, ${a.space_name}`)
          .tooltip(`${title} · ${a.status} · ${a.space_name}`)
          .on_click(() => run("agent.focus", { terminal: a.address }))
          .child(programIcon(a.program, 18, t.foreground) ?? div().text_color(t.muted).child("•"))
          .when(["working", "blocked", "done"].includes(a.status), (el) =>
            el.child(div().absolute().right(0).bottom(0).rounded_full().bg(t.chrome).child(statusMark(t, a.status, 11))),
          ),
      );
  }

  emptyState(t, art, title, body, action) {
    return v_flex()
      .flex_1()
      .px(16)
      .pt(24)
      .gap(8)
      .items_center()
      .when(layoutOptions().illustrations === true, (el) => el.child(illustration(t, art)))
      .child(div().text_size(12.5).font_medium().text_color(t.muted).child(title))
      .child(div().text_size(11.5).line_height("17px").text_color(t.dim).text_center().child(body))
      .when(Boolean(action), (el) =>
        el.child(
          h_flex()
            .id("dock-empty-action")
            .mt(4)
            .h(26)
            .px(10)
            .items_center()
            .rounded(7)
            .bg(t.hover)
            .text_size(12)
            .text_color(t.foreground)
            .cursor_pointer()
            .hover((s) => s.bg(t.selected))
            .on_click((_e, cx) => {
              action.run();
              cx.notify();
            })
            .child(action.label),
        ),
      );
  }

  list(t, cx) {
    const rail = isRail();
    const all = agents();
    this.noteFinished(all, cx);
    const terms = terminals();
    const statusBy = new Map(all.map((a) => [a.address, a.status]));
    const activeSpace = spaces().find((s) => s.active)?.id ?? null;
    const preference = flight() ? layoutOptions().scope : shared(SCOPE_KEY);
    const scope = !rail && preference === "space" ? "space" : "all";
    const p = plan(all, {
      helpersOf: helperTree(terms, statusBy),
      scope,
      space: activeSpace,
      frozen: this.hovering && this.lastScope === scope ? this.lastGroups : null,
    });
    this.lastGroups = p.groups;
    this.lastScope = scope;
    // agent.next and agent.prev then walk the dock top to bottom.
    setAgentOrder(p.order);

    const byAddress = new Map(all.map((a) => [a.address, a]));
    const tabs = new Map(spaces().flatMap((s) => s.tabs).map((tab) => [tab.id, tab]));
    const paneMap = new Map(panes().map((x) => [x.pane, x]));
    const spaceMap = new Map(spaces().map((s) => [s.id, s]));
    const telemetry = liveTelemetry();
    const shownTerminal = focused()?.terminal ?? null;

    const root = v_flex()
      .id("dock-list")
      .size_full()
      .min_h(0)
      .on_hover((over, cx) => {
        this.hovering = over;
        if (!over) cx.notify();
      });

    if (rail) {
      const cells = [];
      p.groups.forEach((g, i) => {
        if (i > 0) cells.push(div().flex_none().mx(14).my(3).h(1).bg(t.border));
        for (const address of g.members) cells.push(this.railCell(t, byAddress.get(address), shownTerminal, tabs, paneMap, telemetry));
      });
      return root.child(v_flex().id("dock-rail").flex_1().min_h(0).pt(4).gap(4).overflow_y_scrollbar().mode("hover").children(cells));
    }

    if (all.length === 0) {
      return root.child(
        this.emptyState(t, "empty-agents", "Start with one task", "Open an agent in a new tab. When it needs you, its task will appear here.", {
          label: "Choose an agent",
          run: () => openOverlay({ mod: "new-menu", kind: "popup", width: 250, height: 512 }),
        }),
      );
    }
    if (p.groups.length === 0) {
      return root.child(
        this.emptyState(t, "empty-space", "No agents in this space", `${p.hidden} more in other spaces.`, {
          label: flight() ? "Change scope" : "Show all",
          run: () => flight() ? look() : setShared(SCOPE_KEY, "all"),
        }),
      );
    }

    const listed = new Set(all.map((a) => a.address));
    const ctx = {
      tabs,
      paneMap,
      spaceMap,
      telemetry,
      plan: p,
      listed,
      shownTerminal,
      now: Date.now(),
      compact: layoutOptions().agent_cards === "compact",
    };
    // Keep the inbox useful with only idle agents, but leave room for work
    // that needs attention. A deliberate fold always takes precedence.
    this.idleOpen = this.idleChoice ?? (flight() && p.groups.every((group) => group.key === "idle"));
    const rows = [];
    let focusedAt = -1;
    for (const g of p.groups) {
      rows.push(this.sectionHeader(t, g, g.members.length));
      const open = g.key === "idle" ? this.idleOpen : !this.folded.has(g.key);
      if (!open) continue;
      for (const address of g.members) {
        const a = byAddress.get(address);
        if (a.focused || a.address === shownTerminal) focusedAt = rows.length;
        rows.push(this.card(t, a, ctx));
      }
    }
    if (p.hidden > 0) {
      rows.push(
        h_flex()
          .id("dock-hidden")
          .flex_none()
          .h(24)
          .mt(2)
          .px(4)
          .items_center()
          .rounded(6)
          .text_size(11.5)
          .text_color(t.dim)
          .cursor_pointer()
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_click(() => flight() ? look() : setShared(SCOPE_KEY, "all"))
          .child(`${p.hidden} more in other spaces`),
      );
    }

    // Keep the focused agent in view when it changes, the way the shipped sidebar does.
    const focusKey = `${shownTerminal}:${focusedAt}`;
    if (focusedAt >= 0 && focusKey !== this.revealed) {
      this.revealed = focusKey;
      this.scroll.scroll_to_item(focusedAt);
    }

    return root.child(
      v_flex()
        .id("dock-scroll")
        .flex_1()
        .min_h(0)
        .px(8)
        .pb(8)
        .gap(6)
        .overflow_y_scrollbar()
        .mode("hover")
        .track_scroll(this.scroll)
        .children(rows),
    );
  }

  expandLeft(t) {
    return h_flex()
      .size_full()
      .items_center()
      .justify_center()
      .child(
        div()
          .id("dock-sidebar-expand")
          .px(8)
          .text_size(14)
          .text_color(t.dim)
          .hover((s) => s.text_color(t.foreground))
          .cursor_pointer()
          .tooltip("Expand sidebar")
          .on_click(() => expandSidebar())
          .child("»"),
      );
  }

  render(cx) {
    const t = theme();
    if (this.part === "personalize") return personalize(t, this.editor);
    if (this.part === "look") return lookPanel(t, this.look);
    if (this.part === "guide") return quickStart(t);
    const parts = {
      nav: () => navigation(t, isRail(), expandSidebar),
      tools: () => tools(t, isRail()),
      head: () => this.head(t),
      foot: () => this.foot(t),
      "expand-left": () => this.expandLeft(t),
    };
    const body = (parts[this.part] ?? (() => this.list(t, cx)))();
    return div().size_full().bg(hasBackdrop() ? withAlpha(t.chrome, "a6") : t.chrome).child(body);
  }
}
