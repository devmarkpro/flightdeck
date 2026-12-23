// The Look panel's data, without Herdr imports so node can test it.
export const APPEARANCES = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

// A switch is a choice between off and on, so every option draws the same control.
export function optionRows(declared, active) {
  return Object.entries(declared ?? {})
    .filter(([, o]) => o?.kind === "switch" || (o?.kind === "choice" && Array.isArray(o.choices)))
    .map(([key, o]) => ({
      key,
      label: o.label || key,
      description: o.description || "",
      choices: o.kind === "switch" ? [{ value: false, label: "Off" }, { value: true, label: "On" }] : o.choices,
      value: active && Object.hasOwn(active, key) ? active[key] : o.default,
    }));
}

// A theme named like a layout belongs to that layout alone, as in Herdr's own picker.
export function themeGroups(themes, layoutNames, shown) {
  const owned = new Set(layoutNames);
  const offered = themes.filter((x) => x.name === shown || !owned.has(x.name));
  return { dark: offered.filter((x) => !x.light), light: offered.filter((x) => x.light) };
}

export const themeLabel = (name) => name.split(/[-_]+/).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");

const isMap = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);

// settings.json is the person's file: refuse to guess at one that does not parse.
export function parseSettings(raw) {
  if (raw == null || raw === "") return {};
  let person;
  try {
    person = JSON.parse(raw);
  } catch {}
  if (!isMap(person)) throw new Error("settings.json has errors. Fix it first.");
  return person;
}

export function withOption(person, layout, key, value) {
  const { layouts } = person;
  const saved = isMap(layouts) && Object.hasOwn(layouts, layout) ? layouts[layout] : undefined;
  if ((layouts !== undefined && !isMap(layouts)) || (saved !== undefined && !isMap(saved))) {
    throw new Error("The layouts section of settings.json has errors. Fix it first.");
  }
  return { ...person, layouts: { ...layouts, [layout]: { ...saved, [key]: value } } };
}

export function withAppearance(person, value) {
  const { appearance: _old, ...rest } = person;
  return value === "system" ? rest : { ...rest, appearance: value };
}
