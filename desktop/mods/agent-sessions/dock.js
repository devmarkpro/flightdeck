// The short sessions list: under Orbit's agents, or in Flightdeck's sidebar or right panel. The view in main.js owns the data and the
// actions; this only draws them.
import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { checking, layout, layoutOptions, openOverlay, props, run, setShared, settings, shared } from "herdr";
import { HARNESS, sessionArgs } from "./harnesses.js";
import { normPath } from "./recent.js";

const SCOPE_KEY = "agent-sessions.scope";
const WEIGHT_KEY = "agent-sessions.dock-weight";
const NODE = "dock-sessions";
const DEFAULT_WEIGHT = 2;
// The title bar's height: also the node's minimum in the layout, so a drag can close it too.
const BAR_H = 36;
const RAIL_MAX_WIDTH = 160;
// Rows here are drawn on every update; the full view lists the rest.
const MAX_ROWS = 40;

export const dockScope = () => (shared(SCOPE_KEY) === "space" ? "space" : "all");
export const setDockScope = (scope) => setShared(SCOPE_KEY, scope);

const zoom = () => Number(settings()?.zoom) || 1;
// Only Orbit's list shares its column with another, so only that one has a drawer to close.
const place = () => props()?.place ?? "dock";
const minimized = (view) => place() === "dock" && view.height != null && view.height / zoom() < BAR_H * 1.5;

function findNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

// Minimized, the sessions are just their title bar and the agents above take the height.
export function toggleSessions(view) {
  if (place() !== "dock") return;
  if (minimized(view)) {
    run("layout.resize", { id: NODE, weight: Number(shared(WEIGHT_KEY)) || DEFAULT_WEIGHT });
    return;
  }
  setShared(WEIGHT_KEY, findNode(layout(), NODE)?.size?.weight ?? DEFAULT_WEIGHT);
  run("layout.resize", { id: NODE, px: BAR_H });
}

export function openSessions(selected = null) {
  openOverlay({
    mod: "agent-sessions",
    kind: "dialog",
    width: 1040,
    height: 760,
    props: selected ? { state: { selected } } : {},
  });
}

// A running session is shown where it runs; any other opens in the full view, where resume
// is one of several choices.
export function openRow(s, live) {
  if (live) run("agent.focus", { terminal: live.address });
  else openSessions(s.key);
}

const press = (el) => el.on_mouse_down("left", (_e, cx) => cx.stop_propagation());

function scopeToggle(t) {
  const scope = dockScope();
  const segment = (value, label, tip) =>
    press(h_flex().id(`sessions-scope-${value}`))
      .h(20)
      .px(8)
      .items_center()
      .rounded(5)
      .text_size(11.5)
      .cursor_pointer()
      .tooltip(tip)
      .on_click((_e, cx) => {
        cx.stop_propagation();
        setDockScope(value);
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
    .child(segment("all", "All", "Recent sessions in every folder"))
    .child(segment("space", "Here", "Recent sessions in this space's folders"));
}

function openButton(t, size) {
  return press(h_flex().id("sessions-open"))
    .size(size)
    .flex_none()
    .items_center()
    .justify_center()
    .rounded(7)
    .text_color(t.dim)
    .cursor_pointer()
    .hover((s) => s.bg(t.hover).text_color(t.foreground))
    .tooltip("Open Sessions: search, filters and details")
    .accessibility_label("Open Sessions")
    .on_click((_e, cx) => {
      cx.stop_propagation();
      openSessions();
    })
    .child(svg("mods/agent-sessions/history.svg").size(14));
}

function header(view, t, count) {
  const closed = minimized(view);
  const title = div().font_medium().text_color(t.foreground).child(place() === "tab" ? "Recent" : "Sessions");
  const total = div().text_color(t.dim).child(String(count));
  if (place() !== "dock") {
    return h_flex().flex_none().h(BAR_H).pl(16).pr(10).gap(6).items_center().text_size(13)
      .child(title).when(count > 0, (el) => el.child(total))
      .child(div().flex_1()).child(openButton(t, 24)).child(scopeToggle(t));
  }
  return h_flex()
    .flex_none()
    .h(BAR_H)
    .pl(8)
    .pr(10)
    .gap(4)
    .items_center()
    .child(
      press(h_flex().id("sessions-minimize"))
        .h(24)
        .px(4)
        .gap(6)
        .items_center()
        .rounded(6)
        .text_size(13)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .tooltip(closed ? "Expand sessions" : "Minimize sessions")
        .on_click((_e, cx) => {
          cx.stop_propagation();
          toggleSessions(view);
        })
        .child(title)
        .when(count > 0, (el) => el.child(total))
        .child(svg(`mods/agent-dock/chevron-${closed ? "right" : "down"}.svg`).size(12).text_color(t.dim)),
    )
    .child(div().flex_1())
    .child(openButton(t, 24))
    .when(!closed, (el) => el.child(scopeToggle(t)));
}

function row(view, t, s, live, { ago, machineLabel }) {
  const status = live?.agent.status;
  const hovered = view.hoveredRow === s.key;
  const canResume = !live && Boolean(sessionArgs(s, "resume"));
  const where = [
    normPath(s.cwd).split("/").pop() || "No folder",
    s.branch,
    view.byMachine.size > 1 && s.machine ? machineLabel(s.minfo, s.mkey) : null,
  ].filter(Boolean).join(" · ");
  const title = s.title || s.prompt || s.id;
  // Both states take the same width, so hovering never shifts the title.
  const corner = h_flex()
    .w(48)
    .flex_none()
    .justify_end()
    .when(hovered && canResume, (el) =>
      el.child(
        press(h_flex().id(`sessions-resume-${s.key}`))
          .h(20)
          .px(5)
          .items_center()
          .rounded(5)
          .bg(t.selected)
          .text_size(10.5)
          .text_color(t.foreground)
          .cursor_pointer()
          .tooltip("Resume in a new tab")
          .on_click((_e, cx) => {
            cx.stop_propagation();
            cx.spawn(async (cx) => view.open(s, "resume", cx));
          })
          .child("Resume"),
      ),
    )
    .when(!(hovered && canResume), (el) =>
      live
        ? el.child(div().size(7).rounded_full().bg(t[status] ?? t.dim))
        : el.child(div().text_size(10.5).text_color(t.dim).child(ago(s.updated))),
    );
  return h_flex()
    .id(`sessions-row-${s.key}`)
    .h(40)
    .flex_none()
    .px(8)
    .gap(8)
    .items_center()
    .rounded(7)
    .when(view.selected === s.key, (el) => el.bg(t.selected))
    .hover((x) => x.bg(t.hover))
    .cursor_pointer()
    .accessibility_label(`${title}, ${where}`)
    .tooltip([title, where, live ? `${status === "blocked" ? "needs you" : status} · ${live.address}` : null].filter(Boolean).join("\n"))
    .on_click(() => openRow(s, live))
    .on_hover((over, cx) => {
      if (over) view.hoveredRow = s.key;
      else if (view.hoveredRow === s.key) view.hoveredRow = null;
      cx.notify();
    })
    .child(view.icon(s.harness, 14))
    .child(
      v_flex()
        .flex_1()
        .min_w(0)
        .gap(1)
        .child(div().truncate().text_size(12).text_color(t.foreground).child(title))
        .child(div().truncate().text_size(10.5).text_color(t.dim).child(where)),
    )
    .child(corner);
}

function railRow(view, t, s, live) {
  const title = s.title || s.prompt || s.id;
  return h_flex()
    .id(`sessions-rail-${s.key}`)
    .relative()
    .w(38)
    .h(34)
    .flex_none()
    .items_center()
    .justify_center()
    .rounded(8)
    .hover((x) => x.bg(t.hover))
    .cursor_pointer()
    .accessibility_label(title)
    .tooltip(`${title} · ${HARNESS[s.harness].short}`)
    .on_click(() => openRow(s, live))
    .child(view.icon(s.harness, 18))
    .when(Boolean(live), (el) =>
      el.child(div().absolute().right(3).bottom(3).size(7).rounded_full().bg(t[live.agent.status] ?? t.dim)),
    );
}

function emptyText(view, scope) {
  if (checking()) return "Recent sessions appear here.";
  const local = view.byMachine.get("local");
  if (!view.byMachine.size || [...view.byMachine.values()].some((m) => m.status === "loading")) return "Indexing sessions…";
  if (local?.status === "error") return `Sessions unavailable: ${local.error}`;
  return scope === "space" ? "No sessions in this space's folders" : "No sessions found yet";
}

// Two drawings on top of each other, each in one theme color, so they follow any theme.
function illustration(t) {
  const layer = (file, color) => svg(`mods/agent-dock/art/${file}.svg`).absolute().top(0).left(0).w(120).h(72).text_color(color);
  return div().relative().flex_none().w(120).h(72).child(layer("empty-sessions", t.dim)).child(layer("empty-sessions-light", t.accent));
}

export function sessionsDock(view, t, labels) {
  const rail = view.width / zoom() < RAIL_MAX_WIDTH;
  const scope = rail ? "all" : dockScope();
  const live = view.runningSessions();
  const list = view.dockSessions(scope, live);
  const shown = list.slice(0, MAX_ROWS);
  const more = list.length - shown.length;
  const nothing = list.length === 0 ? emptyText(view, scope) : "";
  // Only for a list that is really empty, not one still loading or failing.
  const drawn = nothing.startsWith("No sessions") && layoutOptions().illustrations === true;
  const body = v_flex()
    .id(rail ? "sessions-rail" : "sessions-dock")
    .flex_1()
    .min_h(0)
    .overflow_y_scrollbar()
    .mode("hover")
    .when(rail, (el) => el.items_center().gap(4).children(shown.map((s) => railRow(view, t, s, live.get(s.key)))))
    .when(!rail, (el) =>
      el
        .px(8)
        .pb(8)
        .gap(2)
        .children(shown.map((s) => row(view, t, s, live.get(s.key), labels)))
        .when(more > 0, (x) =>
          x.child(
            h_flex()
              .id("sessions-more")
              .flex_none()
              .h(24)
              .px(8)
              .items_center()
              .rounded(6)
              .text_size(11.5)
              .text_color(t.dim)
              .cursor_pointer()
              .hover((h) => h.bg(t.hover).text_color(t.foreground))
              .on_click(() => openSessions())
              .child(`${more} more in Sessions`),
          ),
        )
        .when(drawn, (x) => x.child(h_flex().flex_none().pt(16).justify_center().child(illustration(t))))
        .when(Boolean(nothing), (x) =>
          x.child(div().pt(12).px(8).text_center().text_size(11.5).line_height("17px").text_color(t.dim).child(nothing)),
        ),
    );
  return v_flex()
    .id("agent-sessions-dock")
    .size_full()
    .min_h(0)
    .overflow_hidden()
    // The panel's node paints its own rounded background; a fill here would square its corners.
    .when(place() !== "panel", (el) => el.bg((layoutOptions().backdrop ?? "off") === "off" ? t.chrome : `${t.chrome.slice(0, 7)}a6`))
    .text_color(t.foreground)
    .on_size_change(({ width, height }, cx) => {
      view.width = width;
      view.height = height;
      cx.notify();
    })
    .track_focus(view.handle)
    .on_key_down((e, cx) => {
      if (e.key === "down" || e.key === "up") {
        const at = shown.findIndex((s) => s.key === view.selected);
        const next = e.key === "down" ? at + 1 : Math.max(0, at - 1);
        view.selected = shown[Math.min(next, shown.length - 1)]?.key ?? null;
      } else if (e.key === "enter") {
        const s = shown.find((x) => x.key === view.selected);
        if (s) openRow(s, live.get(s.key));
      } else return;
      cx.stop_propagation();
      cx.notify();
    })
    .child(rail ? h_flex().flex_none().h(BAR_H).justify_center().items_center().child(openButton(t, 26)) : header(view, t, list.length))
    .when(!minimized(view), (el) => el.child(body));
}
