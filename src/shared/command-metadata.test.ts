import { describe, expect, it } from "bun:test";
import { Command } from "commander";
import {
  registerCliCommands,
  registerRequestedCliCommands,
  requestValidators,
} from "../cli/register-commands.js";
import { getCommandPath } from "./auto-login.js";
import {
  AUTHENTICATED_COMMANDS,
  getAuthenticatedCommandMetadata,
} from "./command-metadata.js";

describe("authenticated command metadata", () => {
  it("classifies every registered command for automatic sign-in", async () => {
    const excluded = new Map([
      ["auth", "Groups the credential inspection commands."],
      [
        "auth status",
        "Reports credential state, including missing credentials.",
      ],
      ["auth token", "Reads an existing credential for command substitution."],
      ["login", "Starts explicit sign-in."],
      ["logout", "Removes local credentials and must work without a session."],
      ["doctor", "Diagnoses configuration and credential storage."],
      ["mcp", "Shows setup instructions or starts the stdio server."],
      ["mcp start", "Agent hosts start stdio MCP without interactive sign-in."],
      ["init", "Owns sign-in ordering and supports setup without sign-in."],
      [
        "init uninstall",
        "Removes local agent configuration without signing in.",
      ],
      ["uninstall", "Removes local agent configuration without signing in."],
      ["code", "Groups the source navigation commands."],
      ["docs", "Groups the documentation commands."],
      ["pkg", "Groups the package commands."],
    ]);
    const eligible = new Map(
      AUTHENTICATED_COMMANDS.map((entry) => [entry.path, entry]),
    );
    expect(eligible.size).toBe(AUTHENTICATED_COMMANDS.length);
    // Settings prompts and per-ID advisory results determine if a request is needed.
    const eager = [...eligible.keys()].filter(
      (path) => path.split(" ")[0] !== "settings" && path !== "vulns",
    );
    expect(Object.keys(requestValidators).sort()).toEqual(eager.sort());

    const program = new Command().name("githits");
    registerCliCommands(program);
    await registerRequestedCliCommands(program, []);

    function walk(parent: Command): void {
      for (const command of parent.commands) {
        const path = getCommandPath(command).join(" ");
        const metadata = eligible.get(path);
        const reason = excluded.get(path);
        expect(
          Boolean(metadata) !== Boolean(reason),
          `classify ${path} exactly once`,
        ).toBe(true);
        if (metadata) {
          expect(metadata.autoLoginEligible, path).toBe(true);
          expect(metadata.jsonCapable, path).toBe(true);
          expect(
            command.options.some((option) => option.long === "--json"),
            path,
          ).toBe(true);
          eligible.delete(path);
        } else {
          excluded.delete(path);
        }
        walk(command);
      }
    }

    walk(program);
    expect([...eligible.keys()]).toEqual([]);
    expect([...excluded.keys()]).toEqual([]);
  });

  it("marks unified read as auto-login eligible and JSON-capable", () => {
    expect(getAuthenticatedCommandMetadata("read")).toEqual({
      path: "read",
      autoLoginEligible: true,
      postLoginMessage: "Authentication complete. Running command...",
      jsonCapable: true,
    });
  });

  it("marks unified list as auto-login eligible and JSON-capable", () => {
    expect(getAuthenticatedCommandMetadata("list")).toEqual({
      path: "list",
      autoLoginEligible: true,
      postLoginMessage: "Authentication complete. Listing target inventory...",
      jsonCapable: true,
    });
  });

  it("marks research as auto-login eligible and JSON-capable", () => {
    expect(getAuthenticatedCommandMetadata("research")).toEqual({
      path: "research",
      autoLoginEligible: true,
      postLoginMessage: "Authentication complete. Running research...",
      jsonCapable: true,
    });
  });

  it("marks resolve as auto-login eligible and JSON-capable", () => {
    expect(getAuthenticatedCommandMetadata("resolve")).toEqual({
      path: "resolve",
      autoLoginEligible: true,
      postLoginMessage: "Authentication complete. Resolving target...",
      jsonCapable: true,
    });
  });

  it("marks pkg upgrade-review as auto-login eligible", () => {
    expect(getAuthenticatedCommandMetadata("pkg upgrade-review")).toMatchObject(
      {
        autoLoginEligible: true,
        jsonCapable: true,
        postLoginMessage: "Authentication complete. Running command...",
      },
    );
  });
});
