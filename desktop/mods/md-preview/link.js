import { run, setShared } from "herdr";

export async function handleLink(click) {
  if (click.link.kind !== "file") return "pass";
  let target = click.link.path || click.link.raw || "";
  if (!target) return "pass";
  target = target.replace(/^file:\/\/(?:localhost)?/i, "");
  if (/^\/[A-Za-z]:\//.test(target)) target = target.slice(1);
  target = target.replace(/(?::\d+(?:-\d+)?(?::\d+)?|#L\d+(?:-L?\d+)?)$/, "");
  if (!/\.(md|markdown)$/i.test(target)) return "pass";

  setShared("md-preview.target", {
    path: target,
    machine: click.source.machine ?? null,
    cwd: click.source.cwd ?? null,
    at: Date.now(),
  });
  run("mod.open", { name: "md-preview" });
  return "handled";
}
