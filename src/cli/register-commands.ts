import { getEnvSessionId } from "@githits/core-internal";
import type { Command } from "commander";
import { validateCodeDiffBeforeAction } from "../commands/code/diff.js";
import { validatePkgFilesBeforeAction } from "../commands/code/files.js";
import { validatePkgGrepBeforeAction } from "../commands/code/grep.js";
import { validatePkgReadBeforeAction } from "../commands/code/read.js";
import { validateDocsListBeforeAction } from "../commands/docs/list.js";
import { validateDocsReadBeforeAction } from "../commands/docs/read.js";
import { validateGrepBeforeAction } from "../commands/grep.js";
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
import { validateListBeforeAction } from "../commands/list.js";
import { loginFlow, stderrLoginOutput } from "../commands/login.js";
import { validatePkgChangelogBeforeAction } from "../commands/pkg/changelog.js";
import { validatePkgDepsBeforeAction } from "../commands/pkg/deps.js";
import { validatePkgInfoBeforeAction } from "../commands/pkg/info.js";
import { validatePkgUpgradeReviewBeforeAction } from "../commands/pkg/upgrade-review.js";
import { validatePkgVulnsBeforeAction } from "../commands/pkg/vulns.js";
import { validateReadBeforeAction } from "../commands/read.js";
import { validateResolveBeforeAction } from "../commands/resolve.js";
import {
  validateSearchBeforeAction,
  validateSearchStatusBeforeAction,
} from "../commands/search.js";
import {
  clearAutoLoginAuthSessionMetadata,
  createContainer,
  loadAutoLoginAuthSessionMetadata,
} from "../container.js";
import { getCommandPath } from "../shared/auto-login.js";
import { registerRootCliPreAction } from "../shared/root-cli-pre-action.js";
import { withTelemetrySpan } from "../shared/telemetry.js";

/** Canonical Commander paths include the groups registered on demand. */
export const requestValidators: Readonly<
  Record<string, (command: Command) => void>
> = {
  example: validateExampleCommandBeforeAction,
  research: validateResearchCommandBeforeAction,
  "pkg vulns": validatePkgVulnsBeforeAction,
  grep: validateGrepBeforeAction,
  list: validateListBeforeAction,
  resolve: validateResolveBeforeAction,
  search: validateSearchBeforeAction,
  "pkg deps": validatePkgDepsBeforeAction,
  "pkg changelog": validatePkgChangelogBeforeAction,
  "pkg upgrade-review": validatePkgUpgradeReviewBeforeAction,
  "pkg info": validatePkgInfoBeforeAction,
  "docs list": validateDocsListBeforeAction,
  "docs read": validateDocsReadBeforeAction,
  "code files": validatePkgFilesBeforeAction,
  "code read": validatePkgReadBeforeAction,
  "code grep": validatePkgGrepBeforeAction,
  "code diff": validateCodeDiffBeforeAction,
  read: validateReadBeforeAction,
  "search-status": validateSearchStatusBeforeAction,
};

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
    (autoLogin) => {
      const settings = registerSettingsCommand(program, undefined, {
        autoLogin,
      });
      registerReadCommand(program);
      registerListCommand(program);
      registerGrepCommand(program);
      return [...settings, registerVulnsCommand(program, autoLogin)];
    },
    (command) => {
      const validate = requestValidators[getCommandPath(command).join(" ")];
      if (validate) {
        validate(command);
        getEnvSessionId();
      }
      beforeAction?.(command);
    },
  );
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
