export const PROCESS_KILL_GRACE_MS = 2_000;

type StopSignal = "SIGINT" | "SIGTERM" | "SIGKILL";

interface EvalSubprocess {
  pid?: number;
  kill(signal: StopSignal): void;
}

/** Stop an eval subprocess and the children in its own process group. */
export async function killProcessTree(
  proc: EvalSubprocess,
  signal: StopSignal,
): Promise<void> {
  const pid = proc.pid;
  if (pid === undefined) {
    proc.kill(signal);
    return;
  }

  if (process.platform === "win32") {
    const taskkill = Bun.spawn(
      [
        "taskkill",
        "/PID",
        String(pid),
        "/T",
        ...(signal === "SIGKILL" ? ["/F"] : []),
      ],
      { stdout: "ignore", stderr: "ignore" },
    );
    await taskkill.exited.catch(() => undefined);
    return;
  }

  try {
    process.kill(-pid, signal);
  } catch {
    proc.kill(signal);
  }
}
