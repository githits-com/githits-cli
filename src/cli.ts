#!/usr/bin/env node
import { colorizeBrand, shouldUseColors } from "@githits/mcp/internal";
import { Command } from "commander";
import { description as productDescription, version } from "../package.json";
import { runCliMain } from "./cli/errors.js";
import {
  registerCliCommands,
  registerRequestedCliCommands,
} from "./cli/register-commands.js";
import {
  enforceCachedRequiredUpdateForInvocation,
  runWithUpdateCheckFlush,
  startUpdateChecksForInvocation,
} from "./cli/update-check.js";
import { FileSystemServiceImpl } from "./services/filesystem-service.js";
import { createLazyCliFetch } from "./services/proxy-fetch.js";
import { NpmRegistryUpdateCheckService } from "./services/update-check-service.js";
import {
  endTelemetrySpan,
  flushTelemetry,
  isTelemetryEnabled,
  startTelemetrySpan,
  withTelemetrySpan,
} from "./shared/telemetry.js";

const program = new Command();
const argv = process.argv.slice(2);
const errorOutput = {
  stderr: process.stderr,
  exit: process.exit as (code: number) => never,
  json: argv.includes("--json"),
};
if (errorOutput.json) {
  // Children inherit these settings at registration. Route parser failures
  // through our JSON boundary instead of Commander's write-and-exit path.
  program.configureOutput({ writeErr: () => {} }).exitOverride();
}
// Bridge the --no-color flag to the NO_COLOR convention that every
// shouldUseColors() call across the CLI reads.
if (argv.includes("--no-color")) {
  process.env.NO_COLOR = "1";
}
const useColors = shouldUseColors();
const commandSpans = new WeakMap<
  Command,
  ReturnType<typeof startTelemetrySpan>
>();
const createUpdateCheckService = () =>
  new NpmRegistryUpdateCheckService({
    currentVersion: version,
    fileSystemService: new FileSystemServiceImpl(),
    fetcher: createLazyCliFetch(),
  });

if (isTelemetryEnabled()) {
  process.once("exit", (exitCode) => {
    flushTelemetry(exitCode);
  });
}

async function main(): Promise<void> {
  await enforceCachedRequiredUpdateForInvocation({
    args: argv,
    env: process.env,
    createService: createUpdateCheckService,
    stderr: process.stderr,
    exit: process.exit as (code: number) => never,
  });

  program
    .name("githits")
    .description(productDescription)
    .version(version)
    .option("--no-color", "Disable colored output")
    .configureHelp({
      styleTitle: (title: string) =>
        colorizeBrand(title, "primary", useColors, { bold: true }),
    })
    .hook("preAction", (_root, command) => {
      // After parsing, Commander knows which tokens were operands or option values.
      errorOutput.json = command.optsWithGlobals().json === true;
    })
    .hook("postAction", (_thisCommand, actionCommand) => {
      endTelemetrySpan(commandSpans.get(actionCommand));
    })
    .addHelpText("after", buildGettingStartedText());

  registerCliCommands(program, (command) => {
    commandSpans.set(
      command,
      startTelemetrySpan(getTelemetryCommandName(command)),
    );
  });
  const updateCheckTask = startUpdateChecksForInvocation({
    args: argv,
    env: process.env,
    stderrIsTTY: process.stderr.isTTY === true,
    stdinIsTTY: process.stdin.isTTY === true,
    stdoutIsTTY: process.stdout.isTTY === true,
    createService: createUpdateCheckService,
  });

  await runWithUpdateCheckFlush(
    async () => {
      await registerRequestedCliCommands(program, argv);
      await withTelemetrySpan("cli.parse", () => program.parseAsync());
    },
    updateCheckTask,
    { stderr: process.stderr },
  );
}

await runCliMain(main, errorOutput);
// Inquirer consumes Ctrl-C in raw mode. Restore the signal after cleanup so
// POSIX parents observe the same termination as with the native command.
if (process.exitCode === 130 && process.platform !== "win32") {
  flushTelemetry(130);
  process.kill(process.pid, "SIGINT");
}

function buildGettingStartedText(): string {
  return `
${colorizeBrand("Getting started:", "primary", useColors, { bold: true })}
  githits init                         Connect GitHits to your coding agents
  githits login                        Sign in to your GitHits account
  githits mcp                          Show MCP setup instructions
  githits example "query"              Find real-world implementations
  githits research npm:express "How?"  Research one open-source target
  githits resolve express              Resolve a package, repository, or documentation site

Learn more at https://githits.com
Docs: https://docs.githits.com
Support: support@githits.com`;
}

function getTelemetryCommandName(command: Command): string {
  const names: string[] = [];
  let current: Command | null = command;

  while (current) {
    const name = current.name();
    if (name && name !== "githits") {
      names.unshift(name);
    }
    current = current.parent ?? null;
  }

  return `command.${names.join(".")}`;
}
