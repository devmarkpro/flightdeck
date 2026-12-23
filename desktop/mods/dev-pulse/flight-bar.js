import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { layoutOptions, run } from "herdr";
import { viewControls } from "./views.js";

// Measure the work column, not the screen. A split view or an expanded
// sidebar can leave a wide monitor with a very small command strip.
export function flightBar(t, view, { telemetry, memory, showMemory, bank, hours, hoursLabel }) {
  const width = view.width ?? 0;
  const control = (id, icon, label, tip, action, color = t.muted) =>
    h_flex().id(id).gap(6).h(26).px(7).items_center().rounded(6).cursor_pointer()
      .accessibility_label(tip).tooltip(tip).text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click(action).child(svg(icon === "console" ? "mods/agent-dock/console.svg" : `mods/dev-pulse/${icon}.svg`).size(14).flex_none().text_color(color))
      .when(Boolean(label), (el) => el.child(div().max_w(118).truncate().child(label)));
  const provider = view.memProvider;
  const name = provider?.name ?? "Hindsight";
  const git = view.git;
  const changes = git.staged + git.unstaged + git.untracked;
  const memoryLabel = [name, provider ? memory?.label : bank].filter(Boolean).join(" · ");
  return h_flex().id("flight-bar").size_full().overflow_hidden().items_center().px(8).gap(4).text_size(12)
    .when((layoutOptions().backdrop ?? "off") === "off", (el) => el.bg(t.chrome))
    .on_size_change(({ width }, cx) => { view.width = width; cx.notify(); })
    .child(control("commands", "console", width > 640 ? "Commands" : "", "Search commands", () => run("app.palette"), t.accent))
    .when(git.isRepo && width > 270, (el) => el.child(control("branch", "git-branch",
      width > 590 ? `${git.branch || "HEAD"}${changes ? ` · ${changes}` : ""}` : "",
      `${git.branch || "HEAD"} · Git and checks`, () => view.openGitPopup(), git.conflicts ? t.blocked : t.muted)))
    .child(div().flex_1())
    .when(Boolean(telemetry) && width > 440, (el) => el.child(telemetry.max_w(160).overflow_hidden()))
    .when(hours && width > 810, (el) => el.child(control("hours", "clock", hoursLabel, "Work hours", () => view.openWorkHoursPopup())))
    .when(showMemory && width > 170, (el) => el.child(control("memory", "brain", width > 520 ? memoryLabel : "",
      memory?.tooltip || memoryLabel, () => provider ? view.openMemoryPopup() : view.openHindsightPopup(),
      provider ? view.memoryTone(t, memory) : view.hs.online ? t.done : t.dim)))
    .when(width > 240, (el) => el.child(control("docs", "book", width > 750 ? "Docs" : "", "Preview Markdown", () => run("mod.open", { name: "md-preview" }))))
    .child(viewControls(t, width <= 440));
}
