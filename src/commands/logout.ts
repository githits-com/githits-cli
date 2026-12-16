import { existsSync } from "node:fs";
import { join } from "node:path";
import { wrapTerminalProse } from "@githits/mcp/internal";
import type { Command } from "commander";
import { createLogoutCommandDependencies } from "../container.js";
import type { AuthDiagnosticsStore } from "../services/auth-diagnostics-storage.js";
import type { AuthStorage } from "../services/auth-storage.js";
import { withTelemetrySpan } from "../shared/telemetry.js";

export interface LogoutDependencies {
  authStorage: AuthStorage;
  storageMode: "keychain" | "file";
  mcpUrl: string;
  authDiagnostics?: AuthDiagnosticsStore;
}

/**
 * Core logout logic, separated for testability.
 *
 * Clears both tokens and client registration as one auth-session update so
 * concurrent MCP servers and login/logout commands cannot observe split state.
 */
export async function logoutAction(deps: LogoutDependencies): Promise<void> {
  const { authStorage, mcpUrl, authDiagnostics } = deps;

  await withTelemetrySpan(
    "auth.clear",
    () =>
      authStorage.clearAuthSession(mcpUrl, { confirmPlaintextRemoval: true }),
    { reason: "logout" },
  );
  await authDiagnostics?.recordClear(mcpUrl, "logout");

  console.log("Logged out.");
  if (
    process.platform === "linux" &&
    deps.storageMode === "keychain" &&
    noSessionBus(process.env)
  ) {
    console.log(
      wrapTerminalProse(
        "This session has no desktop keychain. If you also signed in from the desktop, run logout there too.",
        process.stdout.columns,
      ).join("\n"),
    );
  }
}

export function noSessionBus(env: NodeJS.ProcessEnv): boolean {
  return (
    !env.DBUS_SESSION_BUS_ADDRESS &&
    !(env.XDG_RUNTIME_DIR && existsSync(join(env.XDG_RUNTIME_DIR, "bus")))
  );
}

const LOGOUT_DESCRIPTION = `Remove stored credentials.

Removes saved GitHits sign-in details from the system keychain, file
storage and older local files. Tokens already issued stay valid until they expire.`;

/**
 * Register the logout command on the given program.
 * Uses lazy container creation so `--help` doesn't trigger auth.
 */
export function registerLogoutCommand(program: Command) {
  program
    .command("logout")
    .summary("Remove stored credentials")
    .description(LOGOUT_DESCRIPTION)
    .action(async () => {
      const deps = await createLogoutCommandDependencies();
      await logoutAction(deps);
    });
}
