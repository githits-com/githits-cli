import { AuthRequiredError } from "@githits/mcp/internal";
import type { Command } from "commander";
import { createAuthStatusDependencies } from "../container.js";
import {
  AuthConfigError,
  overrideProblem,
  overrideStatus,
} from "../services/auth-config.js";
import type { AuthDiagnosticsStore } from "../services/auth-diagnostics-storage.js";
import type { AuthService } from "../services/auth-service.js";
import type { LockingAuthStorage } from "../services/locked-auth-storage.js";
import { refreshExpiredToken } from "../services/token-manager.js";
import { authNamespaceForDisplay } from "../shared/auth-namespace.js";

export interface AuthStatusDependencies {
  authStorage: LockingAuthStorage;
  authService: AuthService;
  authDiagnostics: AuthDiagnosticsStore;
  mcpUrl: string;
  envApiToken: string | undefined;
}

export interface AuthTokenOutput {
  write(text: string): void;
}

/**
 * Display token expiry information.
 */
function displayExpiry(expiresAt: string | null): void {
  if (!expiresAt) {
    console.log("  Expires: never");
    return;
  }

  const expiresAtDate = new Date(expiresAt);
  const minutesLeft = Math.ceil(
    (expiresAtDate.getTime() - Date.now()) / (1000 * 60),
  );
  if (minutesLeft > 60) {
    const hoursLeft = Math.round(minutesLeft / 60);
    console.log(`  Expires: in ${hoursLeft} hour${hoursLeft !== 1 ? "s" : ""}`);
  } else {
    console.log(
      `  Expires: in ${minutesLeft} minute${minutesLeft !== 1 ? "s" : ""}`,
    );
  }
}

/**
 * Core auth status logic, separated for testability.
 */
export async function authStatusAction(
  deps: AuthStatusDependencies,
): Promise<void> {
  const { authStorage, authService, mcpUrl, envApiToken } = deps;

  // Check for env API token
  if (envApiToken) {
    const status = overrideStatus(envApiToken);
    if (status !== "authenticated")
      throw new AuthConfigError(overrideProblem(status));
    console.log("Authenticated via environment variable.\n");
    console.log(`  Source: GITHITS_API_TOKEN`);
    return;
  }

  const auth = await authStorage.loadTokens(mcpUrl);
  const environment =
    authNamespaceForDisplay(mcpUrl) ?? "(invalid GITHITS_MCP_URL)";

  if (!auth) {
    console.log("Not authenticated.\n");
    console.log(`  Environment: ${environment}\n`);
    console.log(`  Storage: ${authStorage.getStorageLocation()}\n`);
    printAuthTroubleshooting();
    return;
  }

  // Check if token is expired — attempt refresh before reporting
  if (auth.expiresAt && new Date(auth.expiresAt) < new Date()) {
    const refreshed = await refreshExpiredToken(
      authService,
      authStorage,
      mcpUrl,
      deps.authDiagnostics,
    );
    // Report from the refresh result without reading the store again, so a
    // stalled read cannot fail the status of a sign-in that was just saved. A
    // refresh that could not be saved leaves the expired record in the store,
    // so the sign-in is not usable by the next command and is reported as
    // expired.
    if (refreshed?.saved) {
      console.log("Authenticated (token refreshed).\n");
      console.log(`  Environment: ${environment}`);
      displayExpiry(refreshed.tokens.expiresAt);
      console.log(`\n  Storage: ${authStorage.getStorageLocation()}`);
      return;
    }

    console.log("Token expired.\n");
    console.log(`  Environment: ${environment}`);
    console.log(
      `  Expired: ${new Date(auth.expiresAt).toLocaleDateString()}\n`,
    );
    console.log(`  Storage: ${authStorage.getStorageLocation()}\n`);
    printAuthTroubleshooting("expired");
    return;
  }

  console.log("Authenticated.\n");
  console.log(`  Environment: ${environment}`);
  displayExpiry(auth.expiresAt);
  console.log(`\n  Storage: ${authStorage.getStorageLocation()}`);
}

/**
 * Print the currently usable access token for command substitution.
 */
export async function authTokenAction(
  deps: AuthStatusDependencies,
  output: AuthTokenOutput = process.stdout,
): Promise<void> {
  const { authStorage, authService, mcpUrl, envApiToken } = deps;

  if (envApiToken) {
    output.write(`${envApiToken}\n`);
    return;
  }

  const auth = await authStorage.loadTokens(mcpUrl);
  if (!auth) {
    throw new AuthRequiredError(
      "Authentication required to print token.",
      mcpUrl,
    );
  }

  if (auth.expiresAt && new Date(auth.expiresAt) <= new Date()) {
    const refreshed = await refreshExpiredToken(
      authService,
      authStorage,
      mcpUrl,
      deps.authDiagnostics,
      "throw-exchange-errors",
    );
    if (!refreshed) {
      throw new AuthRequiredError(
        "Authentication required to print token.",
        mcpUrl,
      );
    }
    output.write(`${refreshed.tokens.accessToken}\n`);
    return;
  }

  output.write(`${auth.accessToken}\n`);
}

function printAuthTroubleshooting(reason: "missing" | "expired" = "missing") {
  const loginCommand =
    reason === "expired" ? "githits login --force" : "githits login";
  console.log("Recovery steps:");
  console.log(`  ${loginCommand}`);
  if (reason === "missing") {
    console.log("  githits login --force  # if a previous login is stale");
  }
  console.log("For CI/automation, set GITHITS_API_TOKEN.");
  console.log(
    "If your system keychain is locked or unavailable, unlock it and retry.",
  );
  console.log(
    "As a last resort, set GITHITS_AUTH_STORAGE=file to use plaintext file storage.",
  );
}

const STATUS_DESCRIPTION = `Show current authentication status.

Displays details about the stored token including environment
and expiration. If GITHITS_API_TOKEN is set, reports that source
without reading your saved GitHits sign-in.`;

const TOKEN_DESCRIPTION = `Print the current access token.

Writes only the bearer token to stdout so command substitution stays clean.
If the stored token has expired, GitHits uses your saved sign-in to refresh it.
Fails non-zero instead of starting an interactive login when no token is available.
If GITHITS_API_TOKEN is set, prints that value without reading your saved
GitHits sign-in.`;

/**
 * Register the auth status command on the given program.
 * Uses lazy container creation so \`--help\` doesn't trigger auth.
 */
export function registerAuthStatusCommand(program: Command) {
  program
    .command("status")
    .summary("Show authentication status")
    .description(STATUS_DESCRIPTION)
    .action(async () => {
      const deps = await createAuthStatusDependencies();
      await authStatusAction(deps);
    });

  program
    .command("token")
    .summary("Print current access token")
    .description(TOKEN_DESCRIPTION)
    .action(async () => {
      const deps = await createAuthStatusDependencies();
      await authTokenAction(deps);
    });
}
