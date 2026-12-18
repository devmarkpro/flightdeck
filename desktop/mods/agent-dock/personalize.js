import { div, svg } from "gpui-kit";
import { Input, InputState, h_flex, v_flex } from "gpui-base";
import { closeOverlay, openOverlay, props, settings, setShared, shared } from "herdr";
import { identity, readableInk, STYLES } from "./identity.js";

const KEY = "flightdeck.identity";
export const currentBrand = () => identity(shared(KEY));
export const customize = () => openOverlay({
  mod: "agent-dock", kind: "dialog", width: 480, height: 506, props: { part: "personalize" },
});

export function wordmark(t, brand, subtitle = "", size = 14) {
  const style = STYLES.find((s) => s.key === brand.style) ?? STYLES[0];
  const ink = brand.color || t[style.tone] || t.accent;
  const font = brand.font || (style.mono ? settings()?.font : "");
  return h_flex().gap(10).min_w(0).items_center()
    .when(!style.textOnly, (row) => row.child(svg(`mods/agent-dock/${style.key}.svg`).size(size + 10).flex_none().text_color(ink)))
    .child(v_flex().min_w(0).gap(2)
      .child(div().truncate().font_semibold().text_size(size).text_color(readableInk(ink, t.chrome) ? ink : t.foreground)
        .when(Boolean(font), (el) => el.font_family(String(font)))
        .child(style.uppercase ? brand.name.toUpperCase() : brand.name))
      .when(Boolean(subtitle), (el) => el.child(div().truncate().text_size(12).text_color(t.muted).child(subtitle))));
}

export function newEditor() {
  const brand = currentBrand();
  const field = (value, placeholder) => {
    const state = InputState.new({ value, placeholder });
    state.on("change", (_event, cx) => cx.notify());
    return state;
  };
  return {
    style: brand.style, name: field(brand.name, "Flightdeck"),
    color: field(brand.color, "Theme color or #RRGGBB"), font: field(brand.font, "Default or installed font name"),
  };
}

export function personalize(t, editor) {
  const brand = identity({ style: editor.style, name: editor.name.value(), color: editor.color.value(), font: editor.font.value() });
  const invalid = editor.color.value().trim() && !brand.color;
  const close = () => closeOverlay(props().overlay);
  const button = (id, label, click) => h_flex().id(id).h(30).px(10).rounded(7).items_center().cursor_pointer()
    .text_size(12).accessibility_label(label).text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
    .on_click((_event, cx) => { click(); cx.notify(); }).child(label);
  const input = (name, state) => h_flex().h(34).flex_none().gap(8).items_center()
    .child(div().w(56).text_size(12).text_color(t.muted).child(name))
    .child(div().flex_1().h_full().rounded(7).px(10).border(1).border_color(t.input).bg(t.background)
      .child(Input.new(state).accessibility_label(name).h_full().text_size(13).text_color(t.foreground)));
  const tile = (style) => h_flex().id(`style-${style.key}`).flex_1().h(46).px(10).min_w(0).items_center().rounded(8)
    .bg(t.chrome).border(1).border_color(brand.style === style.key ? t.accent : t.border).cursor_pointer()
    .hover((s) => s.border_color(t.muted)).accessibility_label(style.label)
    .on_click((_event, cx) => { editor.style = style.key; cx.notify(); })
    .child(wordmark(t, identity({ style: style.key, name: style.label }), "", 12));
  return v_flex().id("personalize").size_full().p(20).gap(10).bg(t.popover).overflow_y_scrollbar()
    .child(div().text_size(17).text_color(t.foreground).font_semibold().child("Your sidebar"))
    .child(h_flex().h(58).flex_none().px(14).items_center().rounded(9).bg(t.chrome).child(wordmark(t, brand, "Preview")))
    .children([0, 2, 4].map((i) => h_flex().gap(8).flex_none().children(STYLES.slice(i, i + 2).map(tile))))
    .child(input("Name", editor.name)).child(input("Color", editor.color)).child(input("Font", editor.font))
    .child(div().text_size(11.5).text_color(invalid ? t.blocked : t.muted).child(invalid ? "Use six hex digits, for example #83e7cd."
      : brand.color && !readableInk(brand.color, t.chrome) ? "Low contrast. The name will use the theme’s text color." : "Leave color and font blank to follow the preset."))
    .child(h_flex().items_center().gap(6).flex_none()
      .child(button("reset", "Reset", () => {
        editor.style = "flight";
        editor.name.set_value("Flightdeck");
        editor.color.set_value("");
        editor.font.set_value("");
      }))
      .child(div().flex_1()).child(button("cancel", "Cancel", close))
      .when(Boolean(invalid), (el) => el.child(div().px(10).text_size(12).text_color(t.dim).child("Save")))
      .when(!invalid, (el) => el.child(button("save", "Save", () => { setShared(KEY, brand); close(); })
        .bg(t.solid).text_color(t.solid_foreground))));
}
