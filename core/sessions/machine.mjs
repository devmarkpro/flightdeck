// Which machine this is, as the backup folder names it.

import fs from "node:fs";
import os from "node:os";

// WSL_DISTRO_NAME is only set in shells wsl.exe starts, not always in the
// environment Herdr's core hands a command; the release name is close enough
// to tell distros apart.
function osReleaseName() {
  try {
    return fs.readFileSync("/etc/os-release", "utf8").match(/^NAME="?([^"\n]+)"?/m)?.[1] ?? null;
  } catch {
    return null;
  }
}

export function machineId(info) {
  const raw = [info.os, info.hostname, info.os === "wsl" ? info.wsl_distro : null].filter(Boolean).join("-");
  return raw.toLowerCase().replace(/[^a-z0-9.-]+/g, "-").replace(/^-+|-+$/g, "") || "unknown";
}

export function machineTitle(info) {
  const os = { windows: "Windows", wsl: "WSL", macos: "macOS", linux: "Linux" }[info.os] ?? info.os;
  return [os, info.os === "wsl" ? info.wsl_distro : null, info.hostname].filter(Boolean).join(" · ");
}

export function machineInfo({ device = null, home = os.homedir() } = {}) {
  let kind = process.platform === "win32" ? "windows" : process.platform === "darwin" ? "macos" : "linux";
  if (kind === "linux") {
    try {
      if (/microsoft/i.test(fs.readFileSync("/proc/version", "utf8"))) kind = "wsl";
    } catch {}
  }
  const info = {
    os: kind,
    hostname: os.hostname(),
    wsl_distro: kind === "wsl" ? process.env.WSL_DISTRO_NAME || osReleaseName() : null,
    home,
    node: process.versions.node,
  };
  if (device) info.hostname = device;
  info.id = machineId(info);
  info.label = machineTitle(info);
  return info;
}
