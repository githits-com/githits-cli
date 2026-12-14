import type { Command } from "commander";
import {
  registerAuthStatusCommand,
  registerCodeCommandGroup,
  registerDocsCommandGroup,
  registerDoctorCommand,
  registerExampleCommand,
  registerGrepCommand,
  registerInitCommand,
  registerListCommand,
  registerLoginCommand,
  registerLogoutCommand,
  registerMcpCommand,
  registerPkgCommandGroup,
  registerReadCommand,
  registerResearchCommand,
  registerResolveCommand,
  registerSettingsCommand,
  registerUnifiedSearchCommands,
  registerVulnsCommand,
  validateExampleCommandBeforeAction,
  validateResearchCommandBeforeAction,
} from "../commands/index.js";
import { loginFlow, stderrLoginOutput } from "../commands/login.js";
import { validatePkgVulnsBeforeAction } from "../commands/pkg/vulns.js";
import {
  clearAutoLoginAuthSessionMetadata,
  createContainer,
  loadAutoLoginAuthSessionMetadata,
} from "../container.js";
import { registerRootCliPreAction } from "../shared/root-cli-pre-action.js";
import { withTelemetrySpan } from "../shared/telemetry.js";

/** Register commands available on every invocation, including their sign-in policy. */
export function registerCliCommands(
  program: Command,
  beforeAction?: (command: Command) => void,
): void {
  registerInitCommand(program);
  registerLoginCommand(program);
  registerLogoutCommand(program);
  registerMcpCommand(program);
  registerExampleCommand(program);
  registerDoctorCommand(program);
  registerResearchCommand(program);
  registerResolveCommand(program);
  registerRootCliPreAction(
    program,
    {
      createContainer,
      loadAuthSessionMetadata: loadAutoLoginAuthSessionMetadata,
      clearAuthSessionMetadata: clearAutoLoginAuthSessionMetadata,
      loginFlow: (options, deps) => loginFlow(options, deps, stderrLoginOutput),
    },
    (autoLogin) => registerSettingsCommand(program, undefined, { autoLogin }),
    (command) => {
      validateExampleCommandBeforeAction(command);
      validateResearchCommandBeforeAction(command);
      validatePkgVulnsBeforeAction(command);
      beforeAction?.(command);
    },
  );
  registerReadCommand(program);
  registerListCommand(program);
  registerGrepCommand(program);
  registerVulnsCommand(program);
}

/** Register groups for the invocation and append auth last in the help order. */
export async function registerRequestedCliCommands(
  program: Command,
  argv: readonly string[],
): Promise<void> {
  // Registration precedes Commander parsing, so ignore --no-color before a subcommand.
  const [first, helpTarget] = argv.filter((arg) => arg !== "--no-color");
  const all =
    first === undefined ||
    first === "--help" ||
    first === "-h" ||
    (first === "help" && !helpTarget);
  const requested = first === "help" ? helpTarget : first;
  if (all || requested === "search" || requested === "search-status") {
    await withTelemetrySpan("cli.register.search", () =>
      registerUnifiedSearchCommands(program),
    );
  }
  if (all || requested === "code") {
    await withTelemetrySpan("cli.register.code-group", () =>
      registerCodeCommandGroup(program),
    );
  }
  if (all || requested === "pkg") {
    await withTelemetrySpan("cli.register.pkg-group", () =>
      registerPkgCommandGroup(program),
    );
  }
  if (all || requested === "docs") {
    await withTelemetrySpan("cli.register.docs-group", () =>
      registerDocsCommandGroup(program),
    );
  }

  const auth = program
    .command("auth")
    .summary("Manage authentication")
    .description("Manage authentication with GitHits.");
  registerAuthStatusCommand(auth);
}
