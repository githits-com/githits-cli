import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";

/** Probe the controlling terminal even when the CLI or stdio MCP uses pipes. */
export function getTerminalSession(): string | undefined {
  if (process.platform === "linux") {
    return linuxTerminalSession(readFileSync("/proc/self/stat", "utf8"));
  }
  if (process.platform === "darwin") {
    const tty = execFileSync(
      "/bin/ps",
      ["-o", "tty=", "-p", String(process.pid)],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    ).trim();
    if (/^ttys\d+$/.test(tty)) {
      // macOS can reuse the PTY name immediately after a session closes.
      const { ino } = statSync(`/dev/${tty}`, { bigint: true });
      return `terminal:darwin:${tty}:${ino}`;
    }
  }
  return undefined;
}

/** Linux procfs places session and tty_nr after the executable name in parentheses. */
export function linuxTerminalSession(stat: string): string | undefined {
  const commandEnd = stat.lastIndexOf(")");
  if (commandEnd === -1) return undefined;
  const [, , , session, tty] = stat
    .slice(commandEnd + 1)
    .trim()
    .split(/\s+/);
  if (
    session &&
    tty &&
    /^[1-9]\d*$/.test(session) &&
    /^-?[1-9]\d*$/.test(tty)
  ) {
    return `terminal:linux:${session}:${tty}`;
  }
  return undefined;
}
