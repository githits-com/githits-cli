import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";

interface ProcessTerminal {
  parent: number;
  terminal: string | undefined;
}

/** Probe the controlling terminal even when the CLI or stdio MCP uses pipes. */
export function getTerminalSession(): string | undefined {
  const probe =
    process.platform === "linux"
      ? (pid: number) =>
          linuxProcessTerminal(readFileSync(`/proc/${pid}/stat`, "utf8"))
      : process.platform === "darwin"
        ? macProcessTerminal
        : undefined;
  const current = probe?.(process.pid);
  if (probe && current && process.env.GEMINI_CLI_IN_SHELL === "1") {
    return outerTerminal(current, probe);
  }
  return current?.terminal;
}

/** Gemini gives shell commands a private PTY or detaches them from its terminal. */
export function outerTerminal(
  current: ProcessTerminal,
  probe: (pid: number) => ProcessTerminal | undefined,
): string | undefined {
  let ancestor = current;
  while (ancestor.parent > 1) {
    const parent = probe(ancestor.parent);
    if (!parent || parent.terminal !== current.terminal) {
      return parent?.terminal;
    }
    ancestor = parent;
  }
  return undefined;
}

/** Linux procfs places session and tty_nr after the executable name in parentheses. */
export function linuxProcessTerminal(
  stat: string,
): ProcessTerminal | undefined {
  const commandEnd = stat.lastIndexOf(")");
  if (commandEnd === -1) return undefined;
  const [, parent, , session, tty] = stat
    .slice(commandEnd + 1)
    .trim()
    .split(/\s+/);
  if (!(parent && session && tty)) return undefined;
  const terminal =
    /^[1-9]\d*$/.test(session) && /^-?[1-9]\d*$/.test(tty)
      ? `terminal:linux:${session}:${tty}`
      : undefined;
  return { parent: Number(parent), terminal };
}

function macProcessTerminal(pid: number): ProcessTerminal | undefined {
  const output = execFileSync(
    "/bin/ps",
    ["-o", "ppid=", "-o", "tty=", "-p", String(pid)],
    { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
  );
  return parseMacProcessTerminal(
    output,
    (tty) => statSync(`/dev/${tty}`, { bigint: true }).ino,
  );
}

/** Parse macOS ps fields before looking up the controlling PTY inode. */
export function parseMacProcessTerminal(
  output: string,
  inode: (tty: string) => bigint,
): ProcessTerminal | undefined {
  const [parent, tty] = output.trim().split(/\s+/);
  if (!parent || !/^\d+$/.test(parent) || !tty) return undefined;
  // macOS can reuse the PTY name immediately after a session closes.
  const terminal = /^ttys\d+$/.test(tty)
    ? `terminal:darwin:${tty}:${inode(tty)}`
    : undefined;
  return { parent: Number(parent), terminal };
}
