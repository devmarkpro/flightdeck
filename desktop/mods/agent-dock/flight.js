import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { agents, closeOverlay, focused, layout, layoutOptions, openOverlay, props, run, setShared, shared, spaces, terminals } from "herdr";
import { currentBrand, customize, wordmark } from "./personalize.js";
import { attention, findNode } from "./model.js";

const plane = "mods/agent-dock/flight.svg";
const history = "mods/agent-sessions/history.svg";
const guide = () => run("mod.open", { name: "agent-dock" });
const sessions = () => run("mod.open", { name: "agent-sessions" });
export const look = () => openOverlay({ mod: "agent-dock", kind: "dialog", width: 600, height: 640, props: { part: "look" } });
const switchView = (child) => run("layout.select", { stack: "flight-views", child });

function action(t, id, label, click) {
  return h_flex().id(id).h(28).px(8).gap(6).items_center().justify_center().rounded(7)
    .text_size(12).text_color(t.muted).cursor_pointer().accessibility_label(label).tooltip(label)
    .hover((s) => s.bg(t.hover).text_color(t.foreground))
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_click((_e, cx) => { click(); cx.notify(); });
}

export function navigation(t, rail, expand) {
  const list = agents();
  const { target, waiting, count } = attention(list, terminals(), focused()?.terminal);
  const working = list.filter((a) => a.status === "working").length;
  const active = findNode(layout(), "flight-views")?.active ?? "inbox";
  const hint = waiting ? `${waiting} waiting` : target ? `Review ${count}` : "Quick start";
  const color = waiting ? t.blocked : t.accent;
  const views = layoutOptions().sessions === "tab" ? ["inbox", "spaces", "sessions"] : ["inbox", "spaces"];
  // The tab can go away while it is the one shown.
  if (active === "sessions" && !views.includes(active)) switchView("inbox");
  const jump = () => target ? run("agent.focus", { terminal: target }) : guide();
  if (rail) {
    const other = views[(views.indexOf(active) + 1) % views.length];
    const glyph = { inbox: plane, spaces: "mods/agent-dock/dock.svg", sessions: history }[other];
    return v_flex().size_full().items_center().gap(4)
      .child(action(t, "expand", "Expand sidebar", expand).child(svg("mods/agent-dock/chevron-right.svg").size(16)))
      .child(action(t, "switch", `Show ${other}`, () => switchView(other)).child(svg(glyph).size(16)))
      .child(action(t, "jump", hint, jump).text_color(color).child(target ? `${waiting ? "!" : "✓"} ${count}` : svg(plane).size(17)));
  }
  const tab = (id, title, count) => action(t, `view-${id}`, `Show ${title}`, () => switchView(id))
    .flex_1().min_w(0).when(id === active, (el) => el.bg(t.selected).text_color(t.foreground).font_semibold())
    .child(div().truncate().child(title)).when(count != null, (el) => el.child(div().text_size(11).text_color(t.muted).child(String(count))));
  const subtitle = working ? `${working} working` : waiting ? "Needs your input" : target ? "Ready for review" : "All clear";
  const scoped = layoutOptions().scope === "space";
  return v_flex().size_full().px(10).gap(9)
    .child(h_flex().h(48).items_center().gap(4)
      .child(action(t, "customize", "Personalize name, logo, color and font", customize)
        .flex_1().min_w(0).justify_start().h(46).child(wordmark(t, currentBrand(), subtitle)))
      .when(Boolean(target), (el) => el.child(action(t, "jump", hint, jump).flex_none().h(34).px(12).bg(color).text_color(t.chrome)
        .child(div().truncate().font_semibold().child(`${hint}  →`)))))
    .child(h_flex().p(3).gap(2).rounded(9).bg(t.surface)
      .child(tab("inbox", scoped ? "Here + waits" : "Inbox", scoped ? null : list.length)).child(tab("spaces", "Spaces", spaces().length))
      .when(views.includes("sessions"), (el) => el.child(tab("sessions", "Sessions", null))));
}

export function tools(t, rail) {
  const visited = shared("flightdeck.guide-seen");
  return h_flex().size_full().px(rail ? 0 : 10).gap(4).justify_center().items_center().border_t(1).border_color(t.border)
    .child(action(t, "history", "Find a session on any machine", sessions).min_w(0)
      .child(svg(history).size(15)).when(!rail, (el) => el.child("Search sessions")))
    .when(!rail, (el) => el.child(div().flex_1())
      .child(action(t, "guide", "Quick start and settings", guide).min_w(0).text_color(visited ? t.muted : t.accent)
        .child(div().truncate().child(visited ? "Guide" : "Start here  →"))));
}

export function quickStart(t) {
  const leave = (then) => () => {
    setShared("flightdeck.guide-seen", true);
    if (props()?.overlay) closeOverlay(props().overlay);
    then?.();
  };
  const item = (id, title, text, go) => action(t, id, title, leave(go)).h(74).flex_none().gap(12).px(12).justify_start()
    .child(div().text_size(11).font_semibold().text_color(t.accent).child(id))
    .child(v_flex().flex_1().min_w(0).gap(4)
      .child(div().font_semibold().text_size(13).text_color(t.foreground).child(title))
      .child(div().text_size(12).text_color(t.muted).child(text)))
    .child(svg("mods/agent-dock/chevron-right.svg").size(14));
  const onboard = shared("layout") !== "flightdeck";
  return v_flex().id("flight-guide").size_full().bg(t.popover).p(20).gap(6).overflow_y_scrollbar()
    .child(h_flex().h(40).flex_none().gap(10).items_center().text_color(t.accent)
      .child(wordmark(t, currentBrand(), "", 18))
      .child(action(t, "customize", "Personalize", leave(customize)).child("Personalize"))
      .child(div().flex_1()).child(action(t, "close", "Close", leave()).child("Close")))
    .child(item("01", onboard ? "Switch to Flightdeck" : "Open the inbox", "Select a task to jump to it. Waiting jumps to the oldest request. Hover a task to pin it or see details.",
      () => onboard ? run("layout.switch", { name: "flightdeck" }) : switchView("inbox")))
    .child(item("02", "Find a session", "Search across machines. Select a result to resume it or copy context from a backup.", sessions))
    .child(item("03", "Make it yours", "Choose Blue Hour or keep your theme. Adjust density, motion, memory and work hours in Look.", look))
    .child(item("04", "See all commands", "Search for Flightdeck, Sessions, or Git. The menu at the bottom right switches views without stopping your agents.", () => run("app.palette")))
    .child(div().px(12).text_size(11.5).text_color(t.dim).child("Backups are optional. Open Sessions and select Backup to check your folder and sharing mode."));
}
