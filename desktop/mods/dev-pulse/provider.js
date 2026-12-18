// Config belongs to the desktop, never to the focused project or an archive.
export function providerConfig(config, expand) {
  if (config === null) return null;
  const argv = config?.command;
  if (!Array.isArray(argv) || !argv.length || !argv.every((part) => typeof part === "string") || !argv[0].trim()) {
    return { name: "Memory", error: "Set command to a non-empty list in memory-provider.json" };
  }
  return {
    name: String(config.name || "Memory").slice(0, 48),
    icon: typeof config.icon === "string" && config.icon ? config.icon : null,
    command: argv.map(expand),
  };
}

export function providerResult({ code, stdout }) {
  if (code !== 0 || !stdout || stdout.length > 32768) throw new Error("Adapter failed or exceeded the output limit");
  const data = JSON.parse(stdout);
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Expected a status object");
  const text = (s) => typeof s === "string" ? s.slice(0, 512) : "";
  const row = (item) => ({
    label: text(item?.label), value: text(item?.value),
    url: typeof item?.url === "string" && /^https?:\/\/[^\s]+$/i.test(item.url) ? item.url : null,
  });
  return {
    status: text(data.status), label: text(data.label), tooltip: text(data.tooltip), title: text(data.title),
    tone: ["ok", "warn", "error", "off"].includes(data.tone) ? data.tone : "off",
    lines: Array.isArray(data.lines) ? data.lines.slice(0, 4).map(text) : [],
    itemsTitle: text(data.itemsTitle), items: Array.isArray(data.items) ? data.items.slice(0, 4).map(row) : [],
    link: row(data.link), footer: row(data.footer),
    command: { label: text(data.command?.label), text: text(data.command?.text) },
  };
}
