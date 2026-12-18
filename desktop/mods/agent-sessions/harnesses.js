// Every harness's own CLI verbs for a session id. Fork is null where the
// harness only forks inside its TUI (Antigravity's /fork) or not at all
// (OpenCode), rather than faking it.
export const HARNESS = {
  claude: {
    name: "Claude Code", short: "Claude", icon: "icons/claude.svg", tint: false, color: "#d97757", bin: "claude",
    resume: (id) => ["--resume", id], fork: (id) => ["--resume", id, "--fork-session"],
  },
  codex: {
    name: "Codex", short: "Codex", icon: "icons/codex.svg", tint: false, color: "#5b9cf6", bin: "codex",
    resume: (id) => ["resume", id], fork: (id) => ["fork", id],
  },
  antigravity: {
    name: "Antigravity", short: "Antigravity", icon: "icons/antigravity.svg", tint: false, color: "#a78bfa", bin: "agy",
    resume: (id) => ["--conversation", id], fork: null,
  },
  opencode: {
    name: "OpenCode", short: "OpenCode", icon: "icons/opencode.svg", tint: true, color: "#3fbf8f", bin: "opencode",
    resume: (id) => ["--session", id], fork: null,
  },
  pi: {
    name: "Pi", short: "Pi", icon: "icons/pi.svg", tint: true, color: "#ca94fc", bin: "pi",
    resume: (id) => ["--session", id], fork: (id) => ["--fork", id],
  },
  omp: {
    name: "Oh My Pi", short: "Oh My Pi", icon: "icons/omp.svg", tint: false, color: "#e5af63", bin: "omp",
    resume: (id) => ["--session", id], fork: (id) => ["--fork", id],
  },
  imported: {
    name: "Imported", short: "Imported", icon: "mods/agent-sessions/history.svg", tint: true, color: "#84b6bf",
    bin: null, resume: null, fork: null,
  },
};

export const HARNESS_ORDER = Object.keys(HARNESS);

export function sessionArgs(session, kind) {
  if (session.backup_only || !Object.hasOwn(HARNESS, session.harness)) return null;
  const adapter = HARNESS[session.harness];
  const makeArgs = kind === "fork" ? adapter.fork : adapter.resume;
  if (!makeArgs) return null;
  // Both Pi clients can open a file directly, even when its original project is gone.
  const byFile = session.harness === "pi" || session.harness === "omp";
  return makeArgs(byFile && session.file ? session.file : session.id);
}
