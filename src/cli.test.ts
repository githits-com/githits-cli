import { afterEach, describe, expect, it, mock, spyOn } from "bun:test";
import { KeychainReadTimeoutError } from "@githits/core-internal";
import { Command } from "commander";
import {
  registerCliCommands,
  registerRequestedCliCommands,
} from "./cli/register-commands.js";
import {
  loginFlow as executeLoginFlow,
  type LoginDependencies,
  silentLoginOutput,
} from "./commands/login.js";
import { registerSettingsCommand } from "./commands/settings.js";
import {
  createMockAuthService,
  createMockAuthStorage,
  createMockBrowserService,
  createMockPromptService,
  createMockTokenProvider,
} from "./services/test-helpers.js";
import {
  createRootCliPreAction,
  registerRootCliPreAction,
} from "./shared/root-cli-pre-action.js";

describe("--no-color flag", () => {
  const origNoColor = process.env.NO_COLOR;

  afterEach(() => {
    if (origNoColor === undefined) {
      delete process.env.NO_COLOR;
    } else {
      process.env.NO_COLOR = origNoColor;
    }
  });

  it("sets NO_COLOR env var when --no-color is passed", async () => {
    delete process.env.NO_COLOR;

    const program = new Command();
    program
      .option("--no-color", "Disable colored output")
      .hook("preAction", (thisCommand) => {
        if (thisCommand.opts().color === false) {
          process.env.NO_COLOR = "1";
        }
      });

    let captured: string | undefined;
    program.command("test-cmd").action(() => {
      captured = process.env.NO_COLOR;
    });

    await program.parseAsync(["node", "githits", "--no-color", "test-cmd"]);

    expect(captured).toBe("1");
  });

  it("does not set NO_COLOR when flag is omitted", async () => {
    delete process.env.NO_COLOR;

    const program = new Command();
    program
      .option("--no-color", "Disable colored output")
      .hook("preAction", (thisCommand) => {
        if (thisCommand.opts().color === false) {
          process.env.NO_COLOR = "1";
        }
      });

    let captured: string | undefined;
    program.command("test-cmd").action(() => {
      captured = process.env.NO_COLOR;
    });

    await program.parseAsync(["node", "githits", "test-cmd"]);

    expect(captured).toBeUndefined();
  });
});

function createLoginDeps(
  overrides: Partial<LoginDependencies & { hasValidToken: boolean }> = {},
): LoginDependencies & { hasValidToken: boolean } {
  return {
    authService: createMockAuthService(),
    authStorage: createMockAuthStorage(),
    browserService: createMockBrowserService(),
    mcpUrl: "https://mcp.githits.com",
    hasValidToken: false,
    ...overrides,
  };
}

function createProgramWithRootPreAction(
  dependencies: Parameters<typeof createRootCliPreAction>[0],
): Command {
  const program = new Command();
  program
    .name("githits")
    .option("--no-color", "Disable colored output")
    .hook(
      "preAction",
      createRootCliPreAction({
        stdinIsTTY: true,
        stdoutIsTTY: true,
        ...dependencies,
      }),
    );
  return program;
}

describe("root CLI preAction", () => {
  it.each([
    {
      label: "an invalid setting value",
      args: ["settings", "set", "default-language-id", "invalid", "--json"],
      confirmed: false,
      error: "Expected a UUID.",
      expectedOrder: [],
    },
    {
      label: "declined Terms",
      args: ["settings", "terms", "accept", "--json"],
      confirmed: false,
      expectedOrder: ["confirm"],
    },
    {
      label: "confirmed Terms",
      args: ["settings", "terms", "accept", "--json"],
      confirmed: true,
      error: "Account action reached",
      expectedOrder: ["confirm", "auth", "login", "account"],
    },
  ])(
    "orders local settings checks and interactive login for $label",
    async ({ args, confirmed, error, expectedOrder }) => {
      const calls: string[] = [];
      const program = new Command().name("githits");
      registerRootCliPreAction(
        program,
        {
          stdinIsTTY: true,
          stdoutIsTTY: true,
          createContainer: async () => {
            calls.push("auth");
            return {
              ...createLoginDeps(),
              tokenProvider: createMockTokenProvider(),
            };
          },
          loginFlow: async () => {
            calls.push("login");
            return { status: "success", message: "Logged in successfully." };
          },
        },
        (autoLogin) =>
          registerSettingsCommand(
            program,
            async () => {
              calls.push("account");
              throw new Error("Account action reached");
            },
            {
              autoLogin,
              termsConfirmation: {
                stdinIsTTY: true,
                stdoutIsTTY: true,
                promptService: createMockPromptService({
                  confirm: async () => {
                    calls.push("confirm");
                    return confirmed;
                  },
                }),
              },
            },
          ),
      );
      const stdout = spyOn(console, "log").mockImplementation(() => {});
      const stderr = spyOn(console, "error").mockImplementation(() => {});
      try {
        const invocation = program.parseAsync(["node", "githits", ...args]);
        if (error) await expect(invocation).rejects.toThrow(error);
        else await invocation;
        expect(calls).toEqual([...expectedOrder]);
      } finally {
        stdout.mockRestore();
        stderr.mockRestore();
      }
    },
  );

  it("does not trigger auto-login for exempt commands", async () => {
    const createContainer = mock(() => Promise.resolve(createLoginDeps()));
    const loginFlow = mock(() =>
      Promise.resolve({
        status: "success" as const,
        message: "Logged in successfully.",
      }),
    );
    const program = createProgramWithRootPreAction({
      createContainer,
      loginFlow,
    });

    let ran = false;
    program.command("logout").action(() => {
      ran = true;
    });

    await program.parseAsync(["node", "githits", "logout"]);

    expect(ran).toBe(true);
    expect(createContainer).not.toHaveBeenCalled();
    expect(loginFlow).not.toHaveBeenCalled();
  });

  it("triggers auto-login for eligible commands before the action runs", async () => {
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    const container = createLoginDeps({ hasValidToken: false });
    const createContainer = mock(() => Promise.resolve(container));
    const loginFlow = mock(() =>
      Promise.resolve({
        status: "success" as const,
        message: "Logged in successfully.",
      }),
    );
    const program = createProgramWithRootPreAction({
      createContainer,
      loginFlow,
    });

    let ran = false;
    program.command("example").action(() => {
      ran = true;
    });

    await program.parseAsync(["node", "githits", "example"]);

    expect(ran).toBe(true);
    expect(createContainer).toHaveBeenCalledTimes(1);
    expect(loginFlow).toHaveBeenCalledWith({}, container);
    expect(errorSpy.mock.calls.map((call) => call[0])).toEqual([
      "Authentication complete. Running example search...",
    ]);
    errorSpy.mockRestore();
  });

  it("uses auth metadata to avoid startup container creation", async () => {
    const createContainer = mock(() => Promise.resolve(createLoginDeps()));
    const loginFlow = mock(() =>
      Promise.resolve({
        status: "success" as const,
        message: "Logged in successfully.",
      }),
    );
    const loadAuthSessionMetadata = mock(() =>
      Promise.resolve({
        createdAt: "2026-01-01T00:00:00Z",
        expiresAt: "2999-01-01T00:00:00Z",
        updatedAt: new Date().toISOString(),
      }),
    );
    const program = createProgramWithRootPreAction({
      createContainer,
      loadAuthSessionMetadata,
      loginFlow,
    });

    let ran = false;
    program.command("example").action(() => {
      ran = true;
    });

    await program.parseAsync(["node", "githits", "example"]);

    expect(ran).toBe(true);
    expect(loadAuthSessionMetadata).toHaveBeenCalledTimes(1);
    expect(createContainer).not.toHaveBeenCalled();
    expect(loginFlow).not.toHaveBeenCalled();
  });

  it("runs the top-level list command through the standard auth metadata gate", async () => {
    const container = createLoginDeps({ hasValidToken: false });
    const createContainer = mock(() => Promise.resolve(container));
    const loginFlow = mock(() =>
      Promise.resolve({
        status: "success" as const,
        message: "Logged in successfully.",
      }),
    );
    const program = createProgramWithRootPreAction({
      createContainer,
      loginFlow,
    });
    let ran = false;
    program.command("list").action(() => {
      ran = true;
    });

    await program.parseAsync(["node", "githits", "list"]);

    expect(ran).toBe(true);
    expect(createContainer).toHaveBeenCalledTimes(1);
    expect(loginFlow).toHaveBeenCalledWith({}, container);
  });

  it("clears stale metadata when stored credentials are missing", async () => {
    const createContainer = mock(() =>
      Promise.resolve(createLoginDeps({ hasValidToken: false })),
    );
    const clearAuthSessionMetadata = mock(() => Promise.resolve());
    const loginFlow = mock(() =>
      Promise.resolve({
        status: "success" as const,
        message: "Logged in successfully.",
      }),
    );
    const program = createProgramWithRootPreAction({
      createContainer,
      clearAuthSessionMetadata,
      loginFlow,
    });

    program.command("example").action(() => {});

    await program.parseAsync(["node", "githits", "example"]);

    expect(clearAuthSessionMetadata).toHaveBeenCalledTimes(1);
  });

  it("leaves init auth handling to the init command", async () => {
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    const container = createLoginDeps({ hasValidToken: false });
    const createContainer = mock(() => Promise.resolve(container));
    const loginFlow = mock(() =>
      Promise.resolve({
        status: "success" as const,
        message: "Logged in successfully.",
      }),
    );
    const program = createProgramWithRootPreAction({
      createContainer,
      loginFlow,
    });

    let ran = false;
    program.command("init").action(() => {
      ran = true;
    });

    await program.parseAsync(["node", "githits", "init"]);

    expect(ran).toBe(true);
    expect(createContainer).not.toHaveBeenCalled();
    expect(loginFlow).not.toHaveBeenCalled();
    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it("triggers auto-login for nested package/source commands", async () => {
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    const container = createLoginDeps({ hasValidToken: false });
    const createContainer = mock(() => Promise.resolve(container));
    const loginFlow = mock(() =>
      Promise.resolve({
        status: "success" as const,
        message: "Logged in successfully.",
      }),
    );
    const program = createProgramWithRootPreAction({
      createContainer,
      loginFlow,
    });

    let ran = false;
    const pkgCommand = program.command("pkg");
    pkgCommand.command("info").action(() => {
      ran = true;
    });

    await program.parseAsync(["node", "githits", "pkg", "info"]);

    expect(ran).toBe(true);
    expect(createContainer).toHaveBeenCalledTimes(1);
    expect(loginFlow).toHaveBeenCalledWith({}, container);
    expect(errorSpy.mock.calls.map((call) => call[0])).toEqual([
      "Authentication complete. Running command...",
    ]);
    errorSpy.mockRestore();
  });

  it("preserves a clear failure path when auto-login fails", async () => {
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    const createContainer = mock(() => Promise.resolve(createLoginDeps()));
    const loginFlow = mock(() =>
      Promise.resolve({
        status: "failed" as const,
        message: "Authentication timed out.",
      }),
    );
    const exit = mock(() => {
      throw new Error("process.exit");
    });
    const program = createProgramWithRootPreAction({
      createContainer,
      loginFlow,
      exit,
    });

    let ran = false;
    program.command("example").action(() => {
      ran = true;
    });

    await expect(
      program.parseAsync(["node", "githits", "example"]),
    ).rejects.toThrow("process.exit");

    expect(ran).toBe(false);
    expect(errorSpy.mock.calls.map((call) => call[0])).toEqual([
      "Authentication timed out.\n",
      "Run the same command again to open a fresh sign-in link.",
      "If the browser did not open, run `githits login --no-browser` and follow the printed link.",
      "If sign-in keeps failing after a retry, run `githits logout` and then run your command again.",
    ]);
    errorSpy.mockRestore();
  });

  it.each(["example", "read"])(
    "keeps stdout clean for interactive %s --json auto-login",
    async (command) => {
      const logSpy = spyOn(console, "log").mockImplementation(() => {});
      const errorSpy = spyOn(console, "error").mockImplementation(() => {});
      const createContainer = mock(() => Promise.resolve(createLoginDeps()));
      const loginFlow = mock(() => {
        console.error("Opening browser for GitHits sign-in...");
        console.error("Waiting for sign-in to finish...\n");
        return Promise.resolve({
          status: "success" as const,
          message: "Logged in successfully.",
        });
      });
      const program = createProgramWithRootPreAction({
        createContainer,
        loginFlow,
      });

      program
        .command(command)
        .option("--json", "Output JSON")
        .action((options: { json?: boolean }) => {
          console.log(JSON.stringify({ ok: options.json === true }));
        });

      await program.parseAsync(["node", "githits", command, "--json"]);

      expect(logSpy.mock.calls.map((call) => call[0])).toEqual([
        JSON.stringify({ ok: true }),
      ]);
      expect(errorSpy.mock.calls.map((call) => call[0])).toEqual([
        "Opening browser for GitHits sign-in...",
        "Waiting for sign-in to finish...\n",
        command === "read"
          ? "Authentication complete. Running command..."
          : "Authentication complete. Running example search...",
      ]);
      logSpy.mockRestore();
      errorSpy.mockRestore();
    },
  );

  it("reports a retryable keychain deadline after exchanging the sign-in code", async () => {
    const deadline = new KeychainReadTimeoutError();
    const saveAuthSession = mock(async (url: string) => {
      if (!url.endsWith("/__githits_storage_probe__")) throw deadline;
    });
    const container = createLoginDeps({
      authStorage: createMockAuthStorage({ saveAuthSession }),
    });
    const exit = mock(() => {
      throw new Error("process.exit");
    });
    const program = createProgramWithRootPreAction({
      createContainer: async () => container,
      loginFlow: (options, deps) =>
        executeLoginFlow({ ...options, port: 8080 }, deps, silentLoginOutput),
      exit,
    });
    const action = mock(() => {});
    program.command("read").option("--json").action(action);
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(
        program.parseAsync(["node", "githits", "read", "--json"]),
      ).rejects.toThrow("process.exit");
      expect(action).not.toHaveBeenCalled();
      expect(container.authService.exchangeCodeForTokens).toHaveBeenCalledTimes(
        1,
      );
      expect(saveAuthSession).toHaveBeenCalledTimes(2);
      expect(errorSpy.mock.calls).toHaveLength(1);
      expect(JSON.parse(String(errorSpy.mock.calls[0]?.[0]))).toEqual({
        error: expect.stringContaining("run `githits login --force`"),
        code: "KEYCHAIN_TIMEOUT",
        retryable: true,
      });
      expect(String(errorSpy.mock.calls[0]?.[0])).toContain(deadline.message);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it.each(["example", "read"])(
    "emits JSON when interactive %s --json auto-login fails",
    async (command) => {
      const logSpy = spyOn(console, "log").mockImplementation(() => {});
      const errorSpy = spyOn(console, "error").mockImplementation(() => {});
      const createContainer = mock(() => Promise.resolve(createLoginDeps()));
      const loginFlow = mock(() =>
        Promise.resolve({
          status: "failed" as const,
          message: "Authentication timed out.",
        }),
      );
      const exit = mock(() => {
        throw new Error("process.exit");
      });
      const program = createProgramWithRootPreAction({
        createContainer,
        loginFlow,
        exit,
      });

      program
        .command(command)
        .option("--json", "Output JSON")
        .action(() => {});

      await expect(
        program.parseAsync(["node", "githits", command, "--json"]),
      ).rejects.toThrow("process.exit");

      expect(logSpy).not.toHaveBeenCalled();
      expect(JSON.parse(String(errorSpy.mock.calls[0]?.[0]))).toEqual({
        error: "Authentication timed out.",
        code: "AUTH_REQUIRED",
        retryable: false,
      });
      expect(exit).toHaveBeenCalledWith(1);

      logSpy.mockRestore();
      errorSpy.mockRestore();
    },
  );
});

describe("package vulnerability request validation", () => {
  it("rejects Zig before resolving authentication or service configuration", async () => {
    const child = Bun.spawn(
      [
        process.execPath,
        "run",
        "src/cli.ts",
        "pkg",
        "vulns",
        "zig:foo",
        "--json",
      ],
      {
        env: {
          PATH: process.env.PATH,
          GITHITS_ENV: "invalid-vulnerability-fixture",
        },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const [status, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    expect(status).toBe(1);
    expect(stdout).toBe("");
    expect(JSON.parse(stderr)).toEqual({
      error: expect.stringContaining("Got: zig."),
      code: "INVALID_ARGUMENT",
      retryable: false,
    });
  });
});

describe("CLI help surface", () => {
  it("always shows package/source commands without resolving URLs", async () => {
    const program = new Command().name("githits");
    registerCliCommands(program);
    await registerRequestedCliCommands(program, ["--help"]);

    const help = program.helpInformation();

    expect(help).toMatch(/^\s{2}example\b/m);
    expect(help).not.toMatch(/^\s{2}languages\b/m);
    expect(help).toMatch(/^\s{2}list\b/m);
    expect(help).toMatch(/^\s{2}grep\b/m);
    expect(help).not.toMatch(/^\s{2}feedback\b/m);
    expect(help).toMatch(/^\s{2}search\b/m);
    expect(help).toMatch(/^\s{2}code\b/m);
    expect(help).toMatch(/^\s{2}docs\b/m);
    expect(help).toMatch(/^\s{2}pkg\b/m);

    const search = program.commands.find(
      (command) => command.name() === "search",
    );
    expect(search?.helpInformation().replace(/\s+/g, " ")).toContain(
      "Hosted docs are mutable",
    );
    expect(search?.helpInformation().replace(/\s+/g, " ")).toContain(
      "repository docs address snapshots",
    );
  });
});
