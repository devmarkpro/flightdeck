// Herdr desktop. Flightdeck runs inside Herdr as mods, which read live agents
// from Herdr's own runtime, so this adapter only installs and detects. It
// offers no agents feed to other frontends.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { linkEntries } from "../../core/install.mjs";
import { expandHome } from "../../core/paths.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));

function appHome(env, home) {
  return env.HERDR_APP_HOME ? expandHome(env.HERDR_APP_HOME) : path.join(home, ".config", "herdr-app");
}

function onPath(bin) {
  const r = spawnSync(bin, ["--version"], { encoding: "utf8", timeout: 3000, windowsHide: true });
  return r.status === 0;
}

export default {
  id: "herdr",
  name: "Herdr desktop",
  capabilities: { agents: false, watch: false, focus: false, open: false },

  detect({ env = process.env, home } = {}) {
    if (env.HERDR_APP_HOME) return { installed: true, reason: "HERDR_APP_HOME is set" };
    if (fs.existsSync(appHome(env, home))) return { installed: true, reason: "Herdr's app home exists" };
    if (onPath("herdr-app")) return { installed: true, reason: "herdr-app is on PATH" };
    return { installed: false, reason: "Herdr desktop not found" };
  },

  installPlan({ env = process.env, home }) {
    const app = appHome(env, home);
    return {
      home: app,
      links: [
        ...linkEntries(path.join(here, "themes"), path.join(app, "themes"), { ext: ".json" }),
        ...linkEntries(path.join(here, "mods"), path.join(app, "mods"), { dirs: true }),
        ...linkEntries(path.join(here, "layouts"), path.join(app, "layouts"), { ext: ".json" }),
      ],
      next: "In Herdr, choose Flightdeck in Settings > Look, then select Start here.",
    };
  },

  async agents() {
    throw new Error("Herdr shows live agents in its own window; there is no feed to read from outside it.");
  },
};
