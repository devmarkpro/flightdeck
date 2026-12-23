// Flightdeck's own Look panel. Herdr stops a render that runs past 50 ms, and its Settings page
// reads every layout file once per theme, so with these layouts installed it can run out of time.
// Here layouts() and themes(), the slow reads, happen once, when the panel opens.
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { appHome, checking, closeOverlay, layout, layoutOptions, layouts, props, readTextFile, run, settings, shared, themes, writeTextFile } from "herdr";
import { APPEARANCES, optionRows, parseSettings, themeGroups, themeLabel, withAppearance, withOption } from "./look-model.js";

const path = () => `${appHome()}/settings.json`;

export function newLook(cx) {
  const look = { names: layouts(), themes: themes(), appearance: "system", error: "", saving: Promise.resolve() };
  if (checking()) return look;
  cx.spawn(async (cx) => {
    try {
      look.appearance = parseSettings(await readTextFile(path())).appearance ?? "system";
    } catch (e) {
      look.error = String(e?.message ?? e);
    }
    cx.notify();
  });
  return look;
}

// Another writer may win between the read and the write, so apply the change to the new text.
async function save(edit) {
  for (let attempt = 0; ; attempt++) {
    const raw = await readTextFile(path());
    const next = edit(parseSettings(raw));
    try {
      await writeTextFile(path(), `${JSON.stringify(next, null, 2)}\n`, raw);
      return next;
    } catch (e) {
      if (attempt === 2) throw e;
    }
  }
}

function change(look, cx, edit) {
  cx.spawn(async (cx) => {
    // One at a time, so quick clicks land in order.
    const mine = look.saving.then(() => save(edit));
    look.saving = mine.catch(() => {});
    try {
      look.appearance = (await mine).appearance ?? "system";
      look.error = "";
    } catch (e) {
      look.error = `Not saved. ${e?.message ?? e}`;
    }
    cx.notify();
  });
}

function segments(t, id, label, choices, value, pick) {
  return h_flex().flex_none().max_w(300).flex_wrap().p(2).gap(2).rounded(8).border(1).border_color(t.border).bg(t.background)
    .children(choices.map((c) => {
      const on = c.value === value;
      return h_flex().id(`${id}-${c.value}`).h(24).px(10).items_center().rounded(6).text_size(12).cursor_pointer()
        .accessibility_label(`${label}: ${c.label}`).aria_selected(on)
        .bg(on ? t.selected : t.background).text_color(on ? t.foreground : t.muted)
        .hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => pick(c.value, cx)).child(c.label);
    }));
}

function row(t, label, description, control) {
  return h_flex().flex_none().py(9).gap(16).items_center().border_t(1).border_color(t.border)
    .child(v_flex().flex_1().min_w(0).gap(2)
      .child(div().text_size(13).text_color(t.foreground).child(label))
      .when(Boolean(description), (el) => el.child(div().text_size(11.5).line_height("16px").text_color(t.muted).child(description))))
    .child(control);
}

function themeTiles(t, title, list, current) {
  return v_flex().flex_none().pt(9).gap(6).border_t(1).border_color(t.border)
    .child(div().text_size(13).text_color(t.foreground).child(title))
    .child(h_flex().flex_wrap().gap(6).pb(9).children(list.map(({ name, colors: c }) => {
      const on = name === current;
      const label = themeLabel(name);
      return h_flex().id(`look-theme-${name}`).h(28).px(9).gap(7).items_center().rounded(7).border(1).cursor_pointer()
        .border_color(on ? t.accent : t.border).bg(c.background).accessibility_label(label).aria_selected(on)
        .on_click((_e, cx) => { run("app.theme", { name }); cx.notify(); })
        .child(div().size(8).rounded_full().bg(c.accent))
        .child(div().text_size(12).text_color(c.foreground).child(label));
    })));
}

export function lookPanel(t, look) {
  const shown = layout();
  const name = shared("layout");
  const s = settings();
  const groups = themeGroups(look.themes, look.names, name);
  const button = (id, label, click) => h_flex().id(id).h(28).px(10).rounded(7).items_center().text_size(12).text_color(t.muted)
    .cursor_pointer().accessibility_label(label).hover((x) => x.bg(t.hover).text_color(t.foreground)).on_click(click).child(label);
  return v_flex().size_full().bg(t.popover)
    .child(h_flex().flex_none().h(52).pl(20).pr(12).gap(8).items_center()
      .child(div().text_size(17).font_semibold().text_color(t.foreground).child("Look"))
      .child(div().text_size(12).text_color(t.muted).child(`${shown?.title || themeLabel(String(name ?? ""))} layout`))
      .child(div().flex_1())
      .child(button("look-close", "Close", () => closeOverlay(props().overlay))))
    .when(Boolean(look.error), (el) => el.child(div().flex_none().px(20).pb(8).text_size(12).text_color(t.blocked).child(look.error)))
    .child(v_flex().id("look-body").flex_1().min_h(0).px(20).pb(16).overflow_y_scrollbar()
      .child(row(t, "Appearance", "Light, dark, or match your system.",
        segments(t, "look-appearance", "Appearance", APPEARANCES, look.appearance, (v, cx) => change(look, cx, (p) => withAppearance(p, v)))))
      .child(themeTiles(t, "Dark theme", groups.dark, s.theme_dark))
      .child(themeTiles(t, "Light theme", groups.light, s.theme_light))
      .children(optionRows(shown?.options, layoutOptions()).map((o) => row(t, o.label, o.description,
        segments(t, `look-${o.key}`, o.label, o.choices, o.value, (v, cx) => change(look, cx, (p) => withOption(p, name, o.key, v))))))
      .child(row(t, "More settings", "Fonts, sizes, sounds, machines and updates.",
        button("look-more", "Open Herdr settings", () => { closeOverlay(props().overlay); run("app.settings", { section: "look" }); }))));
}
