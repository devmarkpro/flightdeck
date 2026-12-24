// A small terminal kit for Flightdeck's panels: measuring and fitting text,
// drawing whole frames, and reading keys and the mouse. Node's standard
// library only, so a panel runs wherever the indexer does.

// ---------------------------------------------------------------- width

// East Asian wide and fullwidth ranges, the ones that turn up in prompts and
// folder names. Emoji are handled by their Unicode property below.
const WIDE = [
  [0x1100, 0x115f], [0x2e80, 0x303e], [0x3041, 0x33ff], [0x3400, 0x4dbf], [0x4e00, 0x9fff],
  [0xa000, 0xa4cf], [0xac00, 0xd7a3], [0xf900, 0xfaff], [0xfe30, 0xfe4f], [0xff00, 0xff60],
  [0xffe0, 0xffe6], [0x20000, 0x3fffd],
];
const isWide = (cp) => WIDE.some(([a, b]) => cp >= a && cp <= b);
const ZERO = /^(?:\p{M}|\u200d|[\ufe00-\ufe0f])$/u;
// Emoji drawn as pictures take two columns; text-style symbols such as ✓ take one.
const EMOJI = /^\p{Emoji_Presentation}$/u;
const segmenter = new Intl.Segmenter("en", { granularity: "grapheme" });

export function charWidth(grapheme) {
  const cp = grapheme.codePointAt(0);
  if (cp < 32 || (cp >= 0x7f && cp < 0xa0)) return 0;
  if (ZERO.test(grapheme)) return 0;
  if (grapheme.includes("\ufe0f") || EMOJI.test(String.fromCodePoint(cp))) return 2;
  return isWide(cp) ? 2 : 1;
}

export function width(text) {
  let w = 0;
  for (const { segment } of segmenter.segment(String(text))) w += charWidth(segment);
  return w;
}

// Cuts text to at most `max` columns, ending in "…" when anything was cut.
export function fit(text, max) {
  const s = String(text ?? "").replace(/[\r\n\t]+/g, " ");
  if (max <= 0) return "";
  if (width(s) <= max) return s;
  let out = "";
  let w = 0;
  for (const { segment } of segmenter.segment(s)) {
    const cw = charWidth(segment);
    if (w + cw > max - 1) break;
    out += segment;
    w += cw;
  }
  return `${out}…`;
}

// ---------------------------------------------------------------- color

const hex = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
const fgCode = (c) => `38;2;${hex(c).join(";")}`;
const bgCode = (c) => `48;2;${hex(c).join(";")}`;

// Blends two #rrggbb colors, `t` of the way from a to b.
export function mix(a, b, t) {
  const [x, y] = [hex(a), hex(b)];
  return `#${x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, "0")).join("")}`;
}

function sgr(style) {
  const codes = ["0"];
  if (style.bold) codes.push("1");
  if (style.dim) codes.push("2");
  if (style.italic) codes.push("3");
  if (style.underline) codes.push("4");
  if (style.fg) codes.push(fgCode(style.fg));
  if (style.bg) codes.push(bgCode(style.bg));
  return `\x1b[${codes.join(";")}m`;
}

// ---------------------------------------------------------------- frames

// One row of a frame: styled pieces laid left to right, then padded to the
// full width in the row's background. `right` pieces are pinned to the end.
export class Row {
  constructor(bg) {
    this.bg = bg;
    this.left = [];
    this.right = [];
    this.hits = [];
  }

  add(text, style = {}, hit = null) {
    this.left.push({ text: String(text ?? ""), style, hit });
    return this;
  }

  end(text, style = {}, hit = null) {
    this.right.push({ text: String(text ?? ""), style, hit });
    return this;
  }

  // Lays the row out in `cols` columns. Left pieces give way to right ones,
  // and the last left piece that doesn't fit is cut with an ellipsis.
  layout(cols) {
    const rightWidth = this.right.reduce((n, p) => n + width(p.text), 0);
    const room = Math.max(0, cols - rightWidth);
    const pieces = [];
    let x = 0;
    for (const p of this.left) {
      if (x >= room) break;
      const text = fit(p.text, room - x);
      pieces.push({ ...p, text, x });
      x += width(text);
    }
    const pad = Math.max(0, cols - x - rightWidth);
    if (pad) pieces.push({ text: " ".repeat(pad), style: {}, hit: null, x });
    x += pad;
    for (const p of this.right) {
      const text = fit(p.text, cols - x);
      pieces.push({ ...p, text, x });
      x += width(text);
    }
    return pieces;
  }
}

// Turns rows into one escape string for the whole screen, and the clickable
// areas each row ended up with.
export function compose(rows, cols, lines, fallbackBg) {
  let out = "\x1b[?2026h\x1b[H";
  const hits = [];
  for (let y = 0; y < lines; y++) {
    const row = rows[y] ?? new Row(fallbackBg);
    const pieces = row.layout(cols);
    out += `\x1b[${y + 1};1H`;
    for (const p of pieces) {
      out += sgr({ bg: row.bg, ...p.style }) + p.text;
      if (p.hit) hits.push({ y, x0: p.x, x1: p.x + width(p.text), hit: p.hit });
    }
    if (row.hit) hits.push({ y, x0: 0, x1: cols, hit: row.hit, row: true });
  }
  out += "\x1b[0m\x1b[?2026l";
  return { out, hits };
}

// The most specific clickable area under a cell: a piece beats its row.
export function hitAt(hits, x, y) {
  const here = hits.filter((h) => h.y === y && x >= h.x0 && x < h.x1);
  return (here.find((h) => !h.row) ?? here[0])?.hit ?? null;
}

// ---------------------------------------------------------------- input

// Splits raw stdin bytes into keys and mouse events. Returns what it read and
// whatever trailing bytes still need more input.
export function parseInput(data) {
  const events = [];
  let s = data;
  while (s.length) {
    const mouse = /^\x1b\[<(\d+);(\d+);(\d+)([Mm])/.exec(s);
    if (mouse) {
      const b = Number(mouse[1]);
      const x = Number(mouse[2]) - 1;
      const y = Number(mouse[3]) - 1;
      const release = mouse[4] === "m";
      if (b & 64) events.push({ type: "wheel", dir: b & 1 ? 1 : -1, x, y });
      else if (b & 32) events.push({ type: "move", x, y });
      else if (!release) events.push({ type: "click", button: b & 3, x, y });
      s = s.slice(mouse[0].length);
      continue;
    }
    if (/^\x1b\[<[\d;]*$/.test(s)) break;
    const csi = /^\x1b\[([\d;]*)([A-Za-z~])/.exec(s);
    if (csi) {
      const name = { A: "up", B: "down", C: "right", D: "left", H: "home", F: "end", Z: "backtab", I: "focusin", O: "focusout" }[csi[2]]
        ?? { "5~": "pageup", "6~": "pagedown", "3~": "delete", "1~": "home", "4~": "end" }[`${csi[1]}${csi[2]}`]
        ?? null;
      if (name) events.push({ type: "key", name });
      s = s.slice(csi[0].length);
      continue;
    }
    const ss3 = /^\x1bO([A-D])/.exec(s);
    if (ss3) {
      events.push({ type: "key", name: { A: "up", B: "down", C: "right", D: "left" }[ss3[1]] });
      s = s.slice(3);
      continue;
    }
    if (s === "\x1b" || /^\x1b\[[\d;]*$/.test(s)) {
      // A lone escape is the Esc key; a cut-off sequence waits for the rest.
      if (s === "\x1b") events.push({ type: "key", name: "escape" });
      else break;
      s = "";
      continue;
    }
    const ch = s[0];
    const named = { "\r": "enter", "\n": "enter", "\t": "tab", "\x7f": "backspace", "\b": "backspace", "\x03": "ctrl-c", "\x15": "ctrl-u" }[ch];
    if (named) events.push({ type: "key", name: named });
    else if (ch === "\x1b") {
      events.push({ type: "key", name: "escape" });
    } else if (ch >= " ") {
      const cp = s.codePointAt(0);
      const char = String.fromCodePoint(cp);
      events.push({ type: "key", name: char, char });
      s = s.slice(char.length);
      continue;
    }
    s = s.slice(1);
  }
  return { events, rest: s };
}

// ---------------------------------------------------------------- screen

// Takes over the terminal: alternate screen, no cursor, raw keys, mouse with
// motion, focus reports. Puts everything back on exit, however it exits.
export function takeScreen({ stdin = process.stdin, stdout = process.stdout, onInput, onResize, onExit }) {
  const enter = "\x1b[?1049h\x1b[?25l\x1b[?1003h\x1b[?1006h\x1b[?1004h\x1b[?7l";
  const leave = "\x1b[?7h\x1b[?1004l\x1b[?1006l\x1b[?1003l\x1b[?25h\x1b[?1049l";
  let rest = "";
  let restored = false;
  const restore = (extra = "") => {
    if (restored) return;
    restored = true;
    stdout.write(extra + leave);
    if (stdin.isTTY) stdin.setRawMode(false);
  };
  stdout.write(enter);
  if (stdin.isTTY) stdin.setRawMode(true);
  stdin.setEncoding("utf8");
  stdin.on("data", (chunk) => {
    const { events, rest: left } = parseInput(rest + chunk);
    rest = left;
    for (const e of events) onInput(e);
  });
  stdin.resume();
  stdout.on("resize", () => onResize?.());
  const quit = (code = 0) => {
    onExit?.();
    restore();
    process.exit(code);
  };
  process.on("SIGTERM", () => quit(0));
  process.on("SIGHUP", () => quit(0));
  process.on("exit", () => restore());
  return { restore, quit, size: () => ({ cols: stdout.columns || 40, lines: stdout.rows || 20 }), write: (s) => stdout.write(s) };
}
