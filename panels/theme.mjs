// Picks a panel's theme from design/tokens/themes/: the one named in
// FLIGHTDECK_THEME, else the dark or light one that matches the system.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "design", "tokens", "themes");

export function themes() {
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")));
}

// macOS says Dark when dark mode is on and nothing at all in light mode.
// Elsewhere a terminal panel can't ask, so it stays dark unless told.
export function systemAppearance(platform = process.platform) {
  if (platform !== "darwin") return "dark";
  const r = spawnSync("defaults", ["read", "-g", "AppleInterfaceStyle"], { encoding: "utf8", timeout: 2000 });
  return r.status === 0 && /dark/i.test(r.stdout) ? "dark" : "light";
}

export function pickTheme({ choice = process.env.FLIGHTDECK_THEME, appearance = null, all = themes() } = {}) {
  const named = choice && choice !== "system" ? all.find((t) => t.id === choice) : null;
  if (named) return named;
  const want = appearance ?? systemAppearance();
  return all.find((t) => t.appearance === want) ?? all[0];
}

// Sets the terminal's own default colors to the theme's, so the gaps a panel
// doesn't paint match it. Rex and Ghostty honor these; others ignore them.
export function terminalColors(theme, bg) {
  return `\x1b]11;${bg}\x07\x1b]10;${theme.ui.foreground}\x07`;
}
export const resetTerminalColors = "\x1b]110\x07\x1b]111\x07";
