// Use theme roles rather than hard-coded swatches so each preset works in
// both appearances. Only the optional custom color stays fixed across themes.
export const STYLES = [
  { key: "flight", label: "Paper plane", tone: "accent" },
  { key: "console", label: "Terminal", tone: "done", mono: true },
  { key: "peak", label: "Alpine", tone: "working", uppercase: true },
  { key: "bloom", label: "Bloom", tone: "unknown" },
  { key: "pixel", label: "Pixel pal", tone: "blocked", mono: true },
  { key: "type", label: "Wordmark", tone: "foreground", textOnly: true },
];

const clean = (value, max) => typeof value === "string"
  ? [...value.replace(/[\u0000-\u001f\u007f]/g, " ").trim()].slice(0, max).join("") : "";

export function identity(value) {
  const style = STYLES.find((s) => s.key === value?.style) ?? STYLES[0];
  const color = clean(value?.color, 16);
  return {
    name: clean(value?.name, 32) || "Flightdeck",
    style: style.key,
    font: clean(value?.font, 80),
    color: /^#[0-9a-f]{6}$/i.test(color) ? color : "",
  };
}

export function readableInk(ink, background) {
  function luminance(hex) {
    const rgb = [1, 3, 5].map((offset) => {
      const v = parseInt(hex.slice(offset, offset + 2), 16) / 255;
      return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    });
    return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
  }
  const a = luminance(ink);
  const b = luminance(background);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) >= 4.5;
}
