import { View, div, svg } from "gpui-kit";
import { TextView, h_flex, v_flex } from "gpui-base";
import {
  checking,
  closeOverlay,
  exec,
  focused,
  panes,
  props,
  readTextFile,
  run,
  setShared,
  shared,
  spaces,
  theme,
} from "herdr";

const PRIORITY_DOCS = [
  "PLAN.md",
  "REVIEW.md",
  "REPORT.md",
  "TODO.md",
  "CLAUDE.md",
  "README.md",
  "AGENTS.md",
  "MACHINE.md",
  "CHANGELOG.md",
];
const HIGHLIGHT_RE = /(?:plan|review|report|spec|design)/i;

function joinPath(base, rel, isWindows) {
  if (!base) return rel;
  if (/^[A-Za-z]:[\\/]/.test(rel) || rel.startsWith("/")) return rel;
  const sep = isWindows && base.includes("\\") ? "\\" : "/";
  const cleanBase = base.replace(/[\\/]+$/, "");
  const cleanRel = rel.replace(/^[\\/]+/, "").replace(/[\\/]/g, sep);
  return `${cleanBase}${sep}${cleanRel}`;
}

function baseName(p) {
  return String(p ?? "").split(/[\\/]/).pop() || "Document.md";
}

export default class MdPreview extends View {
  init(_props, cx) {
    const p = props() ?? {};
    this.overlay = p.overlay ?? null;
    this.files = [];
    this.currentPath = p.path ?? null;
    this.machine = p.machine ?? null;
    this.folder = p.folder ?? null;
    this.content = "";
    this.loading = true;
    this.error = null;

    if (checking()) {
      this.loading = false;
      this.content = "# Markdown Docs Preview\n\nSelect a Markdown document to preview.";
      return;
    }

    this.discoverAndLoad(cx);
  }

  discoverAndLoad(cx) {
    cx.spawn(async (cx) => {
      this.loading = true;
      this.error = null;
      cx.notify();

      const activeSpace = spaces().find((s) => s.active) ?? spaces()[0] ?? null;
      const clickTarget = shared("md-preview.target");
      if (!this.currentPath && clickTarget && typeof clickTarget === "object" && clickTarget.path) {
        const age = Date.now() - Number(clickTarget.at ?? 0);
        if (age < 15000) {
          this.currentPath = String(clickTarget.path);
          this.machine = clickTarget.machine ?? activeSpace?.machine ?? null;
          this.folder = clickTarget.cwd ?? activeSpace?.folder ?? null;
        }
        setShared("md-preview.target", null);
      }

      if (!this.folder) {
        const foc = focused();
        const activeTab = activeSpace?.tabs?.find((tb) => tb.active);
        const tabPane = panes().find((p) => p.tab === activeTab?.id && p.cwd) ?? panes().find((p) => p.focused && p.cwd);
        this.folder = foc?.cwd || tabPane?.cwd || activeSpace?.folder || null;
        if (this.machine === null) this.machine = activeSpace?.machine ?? null;
      }

      const isWinPath = !this.machine && Boolean(this.folder && /^[A-Za-z]:[\\/]/.test(this.folder));
      const candidates = [];

      if (this.folder) {
        for (const name of PRIORITY_DOCS) {
          const full = joinPath(this.folder, name, isWinPath);
          const text = await readTextFile(full, { on: this.machine }).catch(() => null);
          if (text !== null) {
            candidates.push({ label: name, path: full, highlight: HIGHLIGHT_RE.test(name) });
          }
        }
        try {
          const git = await exec("git", ["ls-files", "*.md", "**/*.md"], {
            cwd: this.folder,
            on: this.machine,
            timeout: 4000,
          });
          if (git.code === 0 && git.stdout) {
            const extra = git.stdout
              .split(/\r?\n/)
              .map((l) => l.trim())
              .filter(Boolean)
              .sort((a, b) => Number(HIGHLIGHT_RE.test(b)) - Number(HIGHLIGHT_RE.test(a)));
            for (const rel of extra) {
              if (candidates.length >= 14) break;
              const full = joinPath(this.folder, rel, isWinPath);
              if (!candidates.some((c) => c.path === full)) {
                candidates.push({ label: rel, path: full, highlight: HIGHLIGHT_RE.test(rel) });
              }
            }
          }
        } catch {
          // Ignore non-git folders.
        }
      }

      if (this.currentPath && !candidates.some((c) => c.path === this.currentPath)) {
        const resolved =
          this.folder && !/^[A-Za-z]:[\\/]|^\//.test(this.currentPath)
            ? joinPath(this.folder, this.currentPath, isWinPath)
            : this.currentPath;
        this.currentPath = resolved;
        candidates.unshift({ label: baseName(resolved), path: resolved });
      }

      this.files = candidates;
      if (!this.currentPath && candidates.length > 0) {
        this.currentPath = candidates[0].path;
      }

      await this.loadFile(this.currentPath);
      cx.notify();
    });
  }

  async loadFile(targetPath) {
    if (!targetPath) {
      this.loading = false;
      this.content =
        "# No Markdown files found\n\nThis space does not have a `CLAUDE.md` or `README.md` in its root directory yet.";
      return;
    }
    try {
      const text = await readTextFile(targetPath, { on: this.machine });
      if (text === null) {
        this.error = `Could not read ${targetPath}`;
        this.content = "";
      } else {
        this.error = null;
        this.content = text;
      }
    } catch (e) {
      this.error = String(e?.message ?? e);
      this.content = "";
    }
    this.loading = false;
  }

  selectDoc(path, cx) {
    this.currentPath = path;
    this.loading = true;
    cx.notify();
    cx.spawn(async (cx) => {
      await this.loadFile(path);
      cx.notify();
    });
  }

  render() {
    const t = theme();
    const title = this.currentPath ? baseName(this.currentPath) : "Markdown Docs";

    return v_flex()
      .id("md-preview-root")
      .size_full()
      .bg(t.background)
      .child(
        // Top header bar
        h_flex()
          .h(42)
          .px(14)
          .gap(8)
          .items_center()
          .justify_between()
          .bg(t.chrome)
          .border_b(1)
          .border_color(t.border)
          .child(
            h_flex()
              .gap(8)
              .items_center()
              .flex_1()
              .min_w(0)
              .child(svg("mods/md-preview/book.svg").size(15).text_color(t.accent))
              .child(div().font_semibold().text_size(13).text_color(t.foreground).child(title))
              .when(Boolean(this.machine), (el) =>
                el.child(
                  div()
                    .px(6)
                    .py(1)
                    .rounded(4)
                    .bg(t.surface)
                    .text_size(10.5)
                    .text_color(t.accent)
                    .child(this.machine),
                ),
              )
              .when(Boolean(this.currentPath), (el) =>
                el.child(
                  div()
                    .flex_1()
                    .min_w(0)
                    .truncate()
                    .text_size(11)
                    .text_color(t.dim)
                    .child(this.currentPath),
                ),
              ),
          )
          .child(
            h_flex()
              .gap(6)
              .items_center()
              .flex_none()
              .when(Boolean(this.overlay && this.currentPath), (el) =>
                el.child(
                  h_flex()
                    .id("md-dock-tab")
                    .h(26)
                    .px(9)
                    .items_center()
                    .rounded(6)
                    .bg(t.surface)
                    .border(1)
                    .border_color(t.border)
                    .text_size(11.5)
                    .text_color(t.muted)
                    .cursor_pointer()
                    .hover((s) => s.bg(t.hover).text_color(t.foreground))
                    .on_click(() => {
                      const openPath = this.currentPath;
                      const openMachine = this.machine;
                      const openFolder = this.folder;
                      if (this.overlay) closeOverlay(this.overlay);
                      run("tab.new", {
                        name: baseName(openPath),
                        mod: "md-preview",
                        props: { path: openPath, machine: openMachine, folder: openFolder },
                      });
                    })
                    .child("Open as Tab"),
                ),
              )
              .child(
                h_flex()
                  .id("md-reload")
                  .size(26)
                  .items_center()
                  .justify_center()
                  .rounded(6)
                  .text_color(t.dim)
                  .cursor_pointer()
                  .hover((s) => s.bg(t.hover).text_color(t.foreground))
                  .tooltip("Reload Markdown")
                  .on_click((_e, cx) => this.discoverAndLoad(cx))
                  .child(svg("mods/md-preview/refresh.svg").size(13)),
              )
              .when(Boolean(this.overlay), (el) =>
                el.child(
                  h_flex()
                    .id("md-close")
                    .size(26)
                    .items_center()
                    .justify_center()
                    .rounded(6)
                    .text_color(t.dim)
                    .cursor_pointer()
                    .hover((s) => s.bg(t.hover).text_color(t.foreground))
                    .tooltip("Close (Esc)")
                    .on_click(() => closeOverlay(this.overlay))
                    .child(svg("mods/md-preview/close.svg").size(14)),
                ),
              ),
          ),
      )
      .when(this.files.length > 1, (el) =>
        el.child(
          h_flex()
            .id("md-file-pills")
            .h(34)
            .px(12)
            .gap(6)
            .items_center()
            .bg(t.surface)
            .border_b(1)
            .border_color(t.border)
            .overflow_x_scroll()
            .children(
              this.files.map((f, idx) => {
                const active = f.path === this.currentPath;
                return h_flex()
                  .id(`md-pill-${idx}`)
                  .h(22)
                  .px(8)
                  .gap(5)
                  .flex_none()
                  .items_center()
                  .rounded(5)
                  .text_size(11.5)
                  .cursor_pointer()
                  .when(active, (pEl) =>
                    pEl.bg(t.selected).text_color(t.foreground).font_medium(),
                  )
                  .when(!active, (pEl) =>
                    pEl.text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)),
                  )
                  .on_click((_e, cx) => this.selectDoc(f.path, cx))
                  .when(Boolean(f.highlight), (hEl) =>
                    hEl.child(div().size(5).rounded_full().bg(t.accent)),
                  )
                  .child(f.label);
              }),
            ),
        ),
      )
      .child(
        v_flex()
          .id("md-body-scroll")
          .flex_1()
          .min_h(0)
          .p(22)
          .overflow_y_scrollbar()
          .when(this.loading, (el) =>
            el.child(div().text_size(13).text_color(t.dim).child("Loading document...")),
          )
          .when(!this.loading && Boolean(this.error), (el) =>
            el.child(div().text_size(13).text_color(t.blocked).child(this.error ?? "Error")),
          )
          .when(!this.loading && !this.error, (el) =>
            el.child(
              TextView.markdown("md-rendered-doc", this.content || "")
                .selectable(true)
                .raw_html(false),
            ),
          ),
      );
  }
}
