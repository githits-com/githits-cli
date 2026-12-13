import type { Command } from "commander";
import {
  type LoginDependencies,
  type LoginFlowResult,
  type LoginOptions,
  printAutoLoginRecoveryHint,
} from "../commands/login.js";
import type { AuthSessionMetadata } from "../services/auth-session-metadata-storage.js";
import { getCommandPath, maybeAutoLoginBeforeCommand } from "./auto-login.js";
import { getAuthenticatedCommandMetadata } from "./command-metadata.js";

export interface RootCliPreActionDependencies {
  loadAuthSessionMetadata?: () => Promise<AuthSessionMetadata | null>;
  clearAuthSessionMetadata?: () => Promise<void>;
  createContainer: () => Promise<
    LoginDependencies & { hasValidToken: boolean }
  >;
  loginFlow: (
    options: LoginOptions,
    deps: LoginDependencies,
  ) => Promise<LoginFlowResult>;
  stdinIsTTY?: boolean;
  stdoutIsTTY?: boolean;
  exit?: (code: number) => void;
}

export function registerRootCliPreAction(
  program: Command,
  deps: RootCliPreActionDependencies,
  registerDeferredCommands: (
    autoLogin: (command: Command) => Promise<void>,
  ) => readonly Command[],
  beforeAction?: (command: Command) => void,
): void {
  const preAction = createRootCliPreAction(deps);
  const deferred = registerDeferredCommands((command) =>
    preAction(program, command),
  );
  program.hook("preAction", async (root, actionCommand) => {
    const command = actionCommand ?? root;
    beforeAction?.(command);
    await preAction(root, command, {
      deferAutoLogin: deferred.includes(command),
    });
  });
}

export function createRootCliPreAction(
  deps: RootCliPreActionDependencies,
): (
  thisCommand: Command,
  actionCommand?: Command,
  options?: { deferAutoLogin?: boolean },
) => Promise<void> {
  return async (thisCommand, actionCommand, { deferAutoLogin } = {}) => {
    if (thisCommand.opts().color === false) {
      process.env.NO_COLOR = "1";
    }
    if (deferAutoLogin) return;

    const command = actionCommand ?? thisCommand;
    const authResult = await maybeAutoLoginBeforeCommand(command, {
      ...deps,
      stdinIsTTY: deps.stdinIsTTY,
      stdoutIsTTY: deps.stdoutIsTTY,
    });
    if (authResult.status === "authenticated") {
      const continuationMessage = getPostLoginContinuationMessage(command);
      if (continuationMessage) {
        console.error(continuationMessage);
      }
    }

    if (authResult.status !== "failed") {
      return;
    }

    const failureMessage = authResult.message ?? "Authentication failed.";
    if (shouldRenderJsonAuthFailure(command)) {
      console.error(
        JSON.stringify({
          error: failureMessage,
          code: authResult.code ?? "AUTH_REQUIRED",
          retryable: authResult.code === "KEYCHAIN_TIMEOUT",
        }),
      );
      (deps.exit ?? process.exit)(1);
      return;
    }

    console.error(`${failureMessage}\n`);
    printAutoLoginRecoveryHint(failureMessage);
    (deps.exit ?? process.exit)(1);
  };
}

function shouldRenderJsonAuthFailure(command: Command): boolean {
  const metadata = getAuthenticatedCommandMetadata(
    getCommandPath(command).join(" "),
  );
  return (
    metadata?.jsonCapable === true && command.optsWithGlobals().json === true
  );
}

function getPostLoginContinuationMessage(command: Command): string | undefined {
  return getAuthenticatedCommandMetadata(getCommandPath(command).join(" "))
    ?.postLoginMessage;
}
