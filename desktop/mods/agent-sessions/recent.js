// Pure logic for the short list in Orbit's dock: no Herdr or GPUI imports, so node can test it.

export function normPath(p) {
  return String(p ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
}

// A folder counts with everything under it. A home folder, anything above it and a drive's
// root count only as themselves: a space opened there would otherwise claim every project.
export function inFolder(cwd, folder, { home = null, windows = false } = {}) {
  const fold = (p) => (windows ? normPath(p).toLowerCase() : normPath(p));
  const at = fold(cwd);
  const root = fold(folder);
  if (!at || !root) return false;
  if (at === root) return true;
  const broad = /^[a-z]:$/i.test(root) || `${fold(home)}/`.startsWith(`${root}/`);
  return !broad && at.startsWith(`${root}/`);
}

// The folders a space stands for: its own, and wherever its terminals are now. One without
// a folder starts in its machine's home.
export function spaceFolders(space, panes, home) {
  const tabs = new Set((space?.tabs ?? []).map((tab) => tab.id));
  const live = panes.filter((p) => tabs.has(p.tab) && p.cwd).map((p) => p.cwd);
  return [...new Set([space?.folder || home, ...live].filter(Boolean))];
}

// Newest first, without subagents and backups: a row here is something to go back to.
export function recentSessions(sessions, here = null) {
  return sessions
    .filter((s) => !s.parent && !s.backup_only && (!here || here(s)))
    .sort((a, b) => (b.updated ?? 0) - (a.updated ?? 0));
}
