// The view menu and Look button. Every layout's bottom bar ends with these, so they are
// always in the same place.
import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { closeOverlay, layouts, openOverlay, props, run, shared } from "herdr";

const VIEWS = [
  { id: "flightdeck", label: "Flightdeck", about: "Inbox, spaces and sessions in one sidebar" },
  { id: "orbit", label: "Orbit", about: "Agents and sessions on the right" },
  { id: "studio", label: "Studio", about: "The traditional workspace" },
  { id: "board", label: "Board", about: "Agents grouped by status" },
  { id: "zen", label: "Zen", about: "Only the terminals" },
  { id: "main", label: "Classic", about: "Herdr's own layout, without this menu" },
];
const ROW = 42;

const current = () => String(shared("layout") ?? "main");
const labelOf = (id) => VIEWS.find((v) => v.id === id)?.label ?? id.charAt(0).toUpperCase() + id.slice(1);

export function openLook() {
  openOverlay({ mod: "agent-dock", kind: "dialog", width: 600, height: 640, props: { part: "look" } });
}

// layouts() reads every layout file, so it runs on the click and not in a render.
export function openViews() {
  const installed = new Set(layouts());
  const names = VIEWS.map((v) => v.id).filter((id) => installed.has(id));
  openOverlay({ mod: "dev-pulse", kind: "popup", width: 290, height: names.length * ROW + 12, props: { popup: "views", names, opened: Date.now() } });
}

function control(t, id, tip, click) {
  return h_flex().id(id).h(24).px(7).gap(6).flex_none().items_center().rounded(6).text_size(12).text_color(t.muted)
    .cursor_pointer().tooltip(tip).accessibility_label(tip)
    .hover((s) => s.bg(t.hover).text_color(t.foreground))
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click(click);
}

export function viewControls(t, compact = false) {
  const label = labelOf(current());
  return h_flex().flex_none().gap(4).items_center()
    .child(control(t, "look", "Look: themes and layout options", openLook)
      .child(svg("mods/dev-pulse/palette.svg").size(14).flex_none())
      .when(!compact, (el) => el.child("Look")))
    .child(control(t, "views", `Switch view. Now ${label}`, openViews).bg(t.hover)
      .child(svg("mods/dev-pulse/views.svg").size(14).flex_none().text_color(t.accent))
      .when(!compact, (el) => el.child(div().text_color(t.foreground).child(label)))
      .child(svg("mods/agent-dock/chevron-down.svg").size(11).flex_none()));
}

export function viewMenu(t) {
  const { names = [], overlay, opened = 0 } = props() ?? {};
  const active = current();
  return v_flex().size_full().p(6).bg(t.popover).children(names.map((id) => {
    const { label, about } = VIEWS.find((v) => v.id === id);
    const on = id === active;
    return h_flex().id(`view-${id}`).h(ROW).flex_none().px(10).gap(10).items_center().rounded(7).cursor_pointer()
      .accessibility_label(`${label}. ${about}`).aria_selected(on)
      .when(on, (el) => el.bg(t.selected)).hover((s) => s.bg(t.hover))
      .on_click(() => {
        // The menu opens under the pointer, so the second half of a double-click lands on a row.
        if (Date.now() - opened < 350) return;
        closeOverlay(overlay);
        if (!on) run("layout.switch", { name: id });
      })
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(div().text_size(12.5).font_medium().text_color(t.foreground).child(label))
        .child(div().truncate().text_size(11).text_color(t.muted).child(about)))
      .when(on, (el) => el.child(div().text_size(12).text_color(t.accent).child("✓")));
  }));
}
