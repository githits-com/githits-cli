import {
  ApiRateLimitError,
  AuthenticationError,
  FetchTimeoutError,
  isTokenRefreshTimeout,
  MissingSignInDetailsError,
  normalizeSingleLineText,
  OAuthNetworkError,
  ServiceUrlConfigError,
  SessionIdConfigError,
  TokenRefreshError,
} from "@githits/core-internal";
import {
  AuthRequiredError,
  buildAuthRequiredErrorPayload,
  formatMappedErrorText,
  mapGitHitsServiceError,
  wrapTerminalProse,
} from "@githits/mcp/internal";
import { CommanderError, InvalidArgumentError } from "commander";
import {
  buildCliMappedErrorPayload,
  formatCliMappedError,
} from "../commands/format-mapped-error.js";
import { AuthConfigError } from "../services/auth-config.js";
import { OAuthResponseError } from "../services/auth-service.js";
import { LogoutError } from "../services/auth-storage.js";
import { ExperimentalConfigError } from "../services/experimental-config.js";
import { KeychainReadTimeoutError } from "../services/keyring-service.js";
import { AuthStorageLockTimeoutError } from "../services/locked-auth-storage.js";
import { AuthStoragePolicyError } from "../services/mode-aware-file-auth-storage.js";
import { SettingsError } from "../services/settings-service.js";
import { authEnvironmentReminder } from "../shared/auth-namespace.js";
import { isDebugAreaEnabled } from "../shared/debug-log.js";

import { BlankArgumentError } from "./arguments.js";

export interface CliErrorHandlerDeps {
  stderr: Pick<NodeJS.WriteStream, "write"> & { columns?: number };
  exit: (code: number) => never;
  json?: boolean;
}

export async function runCliMain(
  operation: () => Promise<void>,
  deps: CliErrorHandlerDeps,
): Promise<void> {
  try {
    await operation();
  } catch (error) {
    handleCliError(error, deps);
  }
}

export function handleCliError(
  error: unknown,
  deps: CliErrorHandlerDeps,
): never {
  // Commander also throws after successfully printing help or version.
  if (error instanceof CommanderError && error.exitCode === 0) {
    deps.exit(0);
  }

  // TokenRefreshError includes issuer-supplied text for rejection classification.
  // Only a safe HTTP status belongs in a command diagnostic.
  if (error instanceof TokenRefreshError && !isTokenRefreshTimeout(error)) {
    error = new OAuthResponseError(
      `Could not refresh your GitHits sign-in: the sign-in service returned HTTP ${error.status}.`,
      error.status,
    );
  }

  if (
    error instanceof OAuthResponseError ||
    error instanceof KeychainReadTimeoutError ||
    error instanceof SettingsError ||
    error instanceof ApiRateLimitError ||
    error instanceof MissingSignInDetailsError ||
    error instanceof OAuthNetworkError ||
    error instanceof FetchTimeoutError ||
    isTokenRefreshTimeout(error)
  ) {
    const mapped =
      error instanceof SettingsError || error instanceof OAuthResponseError
        ? error
        : mapGitHitsServiceError("run command", error, "cli");
    const output = deps.json
      ? JSON.stringify(buildCliMappedErrorPayload(mapped))
      : formatMappedErrorText(mapped, {
          width: deps.stderr.columns || undefined,
        });
    deps.stderr.write(`${output}\n`);
    if (
      !deps.json &&
      (mapped.code === "TIMEOUT" || mapped.code === "KEYCHAIN_TIMEOUT") &&
      error instanceof Error &&
      isDebugAreaEnabled("cli") &&
      error.stack
    ) {
      // Token refresh messages may include details from the issuer's response.
      const stack = isTokenRefreshTimeout(error)
        ? error.stack.replace(error.message, mapped.message)
        : error.stack;
      deps.stderr.write(`${stack}\n`);
    }
    deps.exit(1);
  }

  if (error instanceof AuthenticationError && error.source === "server") {
    const mapped = mapGitHitsServiceError("authenticate", error, "cli");
    deps.stderr.write(`${formatCliMappedError(mapped, deps.json ?? false)}\n`);
    deps.exit(1);
  }

  if (error instanceof LogoutError) {
    const prefix =
      process.platform === "linux" &&
      (error.needsKeychain ||
        process.env.GITHITS_AUTH_STORAGE?.trim().toLowerCase() === "keychain")
        ? "GITHITS_AUTH_STORAGE=keychain "
        : "";
    const retry = `  ${prefix}npx -y githits@latest logout`;
    const prose = `${error.message.replace(/\.$/, "")}, then run this again:`;
    const message = deps.json
      ? prose
      : wrapTerminalProse(prose, deps.stderr.columns).join("\n");
    const text = `${message}\n\n${retry}`;
    const output = deps.json
      ? JSON.stringify({ error: text, code: "UNKNOWN", retryable: false })
      : text;
    deps.stderr.write(`${output}\n`);
    deps.exit(1);
  }

  if (deps.json) {
    const argumentError = isJsonArgumentError(error);
    const message =
      error instanceof CommanderError && error.code === "commander.help"
        ? "Unknown or missing command. Run githits --help for usage."
        : isUserFacingError(error) || error instanceof CommanderError
          ? error.message
          : error instanceof Error
            ? normalizeSingleLineText(error.message) || "Unexpected error."
            : "Unexpected error.";
    const payload =
      error instanceof AuthRequiredError
        ? buildAuthRequiredErrorPayload(error)
        : {
            error: message,
            code: argumentError ? "INVALID_ARGUMENT" : "UNKNOWN",
            retryable: false,
          };
    deps.stderr.write(`${JSON.stringify(payload)}\n`);
    deps.exit(1);
  }

  if (error instanceof AuthRequiredError) {
    deps.stderr.write(`${formatAuthRequiredForTerminal(error)}\n`);
    deps.exit(1);
  }

  if (isUserFacingError(error)) {
    const message =
      error instanceof BlankArgumentError ||
      error instanceof ServiceUrlConfigError ||
      error instanceof AuthConfigError
        ? wrapTerminalProse(error.message, deps.stderr.columns).join("\n")
        : error.message;
    deps.stderr.write(`${message}\n\n`);
    deps.exit(1);
  }

  const message =
    error instanceof Error
      ? normalizeSingleLineText(error.message) || "Unexpected error."
      : "Unexpected error.";
  deps.stderr.write(`${message}\n`);
  if (error instanceof Error && isDebugAreaEnabled("cli") && error.stack) {
    deps.stderr.write(`${error.stack}\n`);
  }
  deps.stderr.write(
    "Run 'githits doctor' to diagnose, or report this at https://github.com/githits-com/githits-cli/issues\n",
  );
  deps.exit(1);
}

function formatAuthRequiredForTerminal(error: AuthRequiredError): string {
  const lines = [`${error.message}\n`];
  const reminder = authEnvironmentReminder(error.mcpUrl);
  if (reminder) lines.push(reminder.trimEnd() + "\n");

  lines.push("To authenticate:");
  lines.push("  githits login\n");
  lines.push("Or set GITHITS_API_TOKEN environment variable.");
  lines.push("\nNeed help? support@githits.com");
  return lines.join("\n");
}

function isUserFacingError(error: unknown): error is Error {
  return (
    error instanceof ServiceUrlConfigError ||
    error instanceof AuthConfigError ||
    error instanceof SessionIdConfigError ||
    error instanceof ExperimentalConfigError ||
    error instanceof AuthStorageLockTimeoutError ||
    error instanceof AuthStoragePolicyError ||
    error instanceof InvalidArgumentError
  );
}

function isJsonArgumentError(error: unknown): error is Error {
  return (
    error instanceof CommanderError ||
    error instanceof ServiceUrlConfigError ||
    error instanceof AuthConfigError ||
    error instanceof SessionIdConfigError ||
    error instanceof ExperimentalConfigError ||
    error instanceof InvalidArgumentError
  );
}
