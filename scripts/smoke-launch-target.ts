import { statSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface CliLaunchTarget {
  kind: "source" | "built" | "native";
  argv: readonly [executable: string, ...baseArgs: string[]];
  cliEntry?: string;
}

export interface ParsedCliLaunchTarget {
  target: CliLaunchTarget;
  remainingArgs: string[];
}

export const SOURCE_CLI_LAUNCH_TARGET: CliLaunchTarget = {
  kind: "source",
  argv: [
    "bun",
    "run",
    fileURLToPath(new URL("../src/cli.ts", import.meta.url)),
  ],
};

/** Extracts a built JavaScript entry or native binary without consuming script options. */
export function parseCliLaunchTarget(
  argv: readonly string[],
  cwd = process.cwd(),
): ParsedCliLaunchTarget {
  let launch: { option: "--cli-entry" | "--cli-bin"; path: string } | undefined;
  const remainingArgs: string[] = [];

  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (value !== "--cli-entry" && value !== "--cli-bin") {
      if (value !== undefined) remainingArgs.push(value);
      continue;
    }

    if (launch !== undefined) {
      if (value === launch.option) {
        throw new Error(`${value} may only be specified once`);
      }
      throw new Error("Specify one of --cli-entry or --cli-bin");
    }
    const entry = argv[index + 1];
    if (!entry || entry.startsWith("--")) {
      throw new Error(`${value} requires a file path`);
    }
    launch = { option: value, path: resolve(cwd, entry) };
    index += 1;
  }

  if (launch === undefined) {
    return { target: SOURCE_CLI_LAUNCH_TARGET, remainingArgs };
  }

  let isFile = false;
  try {
    isFile = statSync(launch.path).isFile();
  } catch {
    // The shared validation error below includes the resolved path.
  }
  if (!isFile) {
    throw new Error(
      `${launch.option} must reference an existing file: ${launch.path}`,
    );
  }

  const cliEntry = launch.path;
  return {
    target:
      launch.option === "--cli-bin"
        ? { kind: "native", argv: [cliEntry], cliEntry }
        : { kind: "built", argv: ["node", cliEntry], cliEntry },
    remainingArgs,
  };
}

export function appendCliArgs(
  target: CliLaunchTarget,
  args: readonly string[],
): string[] {
  return [...target.argv, ...args];
}

export function toStdioLaunch(
  target: CliLaunchTarget,
  args: readonly string[],
): { command: string; args: string[] } {
  const [command, ...baseArgs] = target.argv;
  return { command, args: [...baseArgs, ...args] };
}

export function forwardedCliEntryArgs(target: CliLaunchTarget): string[] {
  return target.cliEntry
    ? [target.kind === "native" ? "--cli-bin" : "--cli-entry", target.cliEntry]
    : [];
}

export function formatCliLaunchTarget(target: CliLaunchTarget): string {
  return JSON.stringify(target.argv);
}
