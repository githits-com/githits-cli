import { afterEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AuthenticationError,
  FetchTimeoutError,
  OAuthTimeoutError,
  SERVER_AUTHENTICATION_REJECTED_MESSAGE,
  ServiceUrlConfigError,
  SessionIdConfigError,
  TokenRefreshError,
} from "@githits/core-internal";
import { AuthRequiredError } from "@githits/mcp/internal";
import { CommanderError, InvalidArgumentError } from "commander";
import { AuthConfigError } from "../services/auth-config.js";
import { ExperimentalConfigError } from "../services/experimental-config.js";
import { KeychainReadTimeoutError } from "../services/keyring-service.js";
import { AuthStorageLockTimeoutError } from "../services/locked-auth-storage.js";
import { AuthStoragePolicyError } from "../services/mode-aware-file-auth-storage.js";
import { SettingsError } from "../services/settings-service.js";
import { BlankArgumentError } from "./arguments.js";
import { handleCliError, runCliMain } from "./errors.js";

const configHomeEnvKey =
  process.platform === "win32" ? "APPDATA" : "XDG_CONFIG_HOME";
const alternateConfigHomeEnvKey =
  configHomeEnvKey === "APPDATA" ? "XDG_CONFIG_HOME" : "APPDATA";

function withConfigHomeEnv(
  env: NodeJS.ProcessEnv,
  configHome: string,
): NodeJS.ProcessEnv {
  const configured = {
    ...env,
    [configHomeEnvKey]: configHome,
  };
  delete configured[alternateConfigHomeEnvKey];
  return configured;
}

describe("handleCliError", () => {
  const originalDebug = process.env.GITHITS_DEBUG;

  afterEach(() => {
    if (originalDebug === undefined) delete process.env.GITHITS_DEBUG;
    else process.env.GITHITS_DEBUG = originalDebug;
  });

  it.each([AuthConfigError, ServiceUrlConfigError])(
    "wraps configuration recovery on stderr and keeps JSON intact",
    (ConfigError) => {
      const message = "Fix this setting, then check your sign-in.";
      const error = new ConfigError(message);
      expect(captureCliError(error, false, 24).output.trim()).toBe(
        "Fix this setting, then\ncheck your sign-in.",
      );
      expect(JSON.parse(captureCliError(error, true, 24).output).error).toBe(
        message,
      );
    },
  );

  it("wraps blank argument guidance but preserves copyable refs", () => {
    const blank = new BlankArgumentError(
      "Provide a non-empty target or omit it.",
    );
    expect(captureCliError(blank, false, 24).output.trim()).toBe(
      "Provide a non-empty\ntarget or omit it.",
    );
    const message = "Try github:org/repo@release\u00a0candidate instead.";
    expect(
      captureCliError(
        new InvalidArgumentError(message),
        false,
        24,
      ).output.trim(),
    ).toBe(message);
  });

  it("exits without writing a stack trace for AuthRequiredError", () => {
    const stderrWrites: string[] = [];
    const exit = ((code: number) => {
      throw new Error(`process.exit:${code}`);
    }) as (code: number) => never;

    expect(() =>
      handleCliError(
        new AuthRequiredError(
          "Authentication required.",
          "https://mcp.githits.com",
        ),
        {
          stderr: {
            write: (chunk: string | Uint8Array) => {
              stderrWrites.push(String(chunk));
              return true;
            },
          },
          exit,
        },
      ),
    ).toThrow("process.exit:1");

    const output = stderrWrites.join("");
    expect(output).toContain("Authentication required.");
    expect(output).toContain("githits login");
    expect(output).not.toContain("AuthRequiredError");
    expect(output).not.toContain("at ");
  });

  it("reports a rejected Settings credential with server sign-in guidance", () => {
    const error = new AuthenticationError(
      SERVER_AUTHENTICATION_REJECTED_MESSAGE,
      "server",
    );
    const json = captureCliError(error, true);
    expect(json.exitCodes).toEqual([1]);
    expect(JSON.parse(json.output)).toEqual({
      error: "GitHits could not accept the authentication token.",
      code: "AUTH_REQUIRED",
      retryable: false,
      details: { authSource: "server" },
    });

    const text = captureCliError(error);
    expect(text.exitCodes).toEqual([1]);
    expect(text.output).toBe(
      "GitHits could not accept the authentication token. Re-authenticate with `githits login` or update GITHITS_API_TOKEN if set. If this persists, contact support@githits.com.\n",
    );
  });

  it("prints lock timeout errors without an uncaught stack trace", () => {
    const stderrWrites: string[] = [];
    const exit = ((code: number) => {
      throw new Error(`process.exit:${code}`);
    }) as (code: number) => never;

    expect(() =>
      handleCliError(new AuthStorageLockTimeoutError("lock timed out"), {
        stderr: {
          write: (chunk: string | Uint8Array) => {
            stderrWrites.push(String(chunk));
            return true;
          },
        },
        exit,
      }),
    ).toThrow("process.exit:1");

    const output = stderrWrites.join("");
    expect(output).toContain("lock timed out");
    expect(output).not.toContain("AuthStorageLockTimeoutError");
    expect(output).not.toContain("at ");
  });

  it("reports a stalled keychain read with recovery guidance", () => {
    const error = new KeychainReadTimeoutError();
    const text = captureCliError(error);
    const json = captureCliError(error, true);
    expect(text.exitCodes).toEqual([1]);
    expect(text.output.trim().replace(/\s+/g, " ")).toContain(
      "Approve any keychain access prompt or unlock the keychain, then retry.",
    );
    expect(json.exitCodes).toEqual([1]);
    expect(JSON.parse(json.output)).toEqual({
      error: error.message,
      code: "KEYCHAIN_TIMEOUT",
      retryable: true,
    });
  });

  it("uses the default width on unsized terminals", () => {
    const error = new FetchTimeoutError(1234);
    expect(captureCliError(error, false, 0).output).toBe(
      captureCliError(error).output,
    );
  });

  it("wraps keychain timeouts and prints debug stacks only as text", () => {
    const error = new KeychainReadTimeoutError();
    process.env.GITHITS_DEBUG = "cli";
    const text = captureCliError(error, false, 24).output;
    expect(text).toContain(error.stack!);
    expect(
      text
        .split(error.stack!)[0]!
        .split("\n")
        .every((line) => line.length <= 24),
    ).toBe(true);
    expect(JSON.parse(captureCliError(error, true, 24).output).code).toBe(
      "KEYCHAIN_TIMEOUT",
    );
  });

  it("wraps mapped startup timeouts on stderr and keeps CLI debug stacks out of JSON", () => {
    const error = new FetchTimeoutError(1234);
    process.env.GITHITS_DEBUG = "cli";
    const text = captureCliError(error, false, 24).output;
    expect(text).toContain(error.stack!);
    const prose = text.split(error.stack!)[0]!;
    expect(prose).toContain("Try again.");
    expect(prose.split("\n").every((line) => line.length <= 24)).toBe(true);
    expect(JSON.parse(captureCliError(error, true, 24).output)).toEqual({
      error: "Failed to run command: Request timed out after 1234ms.",
      code: "TIMEOUT",
      retryable: true,
      details: { timeoutMs: 1234 },
    });
  });

  it("reports a startup transport deadline as a retryable timeout", () => {
    const timeout = new FetchTimeoutError(1_234);
    const message = "Failed to run command: Request timed out after 1234ms.";
    expect(captureCliError(timeout).output).toBe(`${message}\n\nTry again.\n`);
    expect(JSON.parse(captureCliError(timeout, true).output)).toEqual({
      error: message,
      code: "TIMEOUT",
      retryable: true,
      details: { timeoutMs: 1_234 },
    });
  });

  it("reports a retryable OAuth outage without echoing the response body", () => {
    const error = new TokenRefreshError(
      503,
      '{"detail":"fixture-private-detail"}',
    );
    expect(captureCliError(error).output).toBe(
      "Could not refresh your GitHits sign-in: the sign-in service returned HTTP 503.\n\nTry again.\n",
    );
    expect(JSON.parse(captureCliError(error, true).output)).toEqual({
      error:
        "Could not refresh your GitHits sign-in: the sign-in service returned HTTP 503.",
      code: "BACKEND_ERROR",
      retryable: true,
    });
  });

  it("identifies an OAuth client deadline and preserves its retry metadata", () => {
    const timeout = new OAuthTimeoutError(120_000);
    expect(captureCliError(timeout).output).toBe(
      "The GitHits sign-in service did not respond in time.\n\nTry again.\n",
    );
    expect(JSON.parse(captureCliError(timeout, true).output)).toEqual({
      error: "The GitHits sign-in service did not respond in time.",
      code: "TIMEOUT",
      retryable: true,
      details: { timeoutMs: 120_000 },
    });
  });

  it("keeps the issuer response out of the OAuth debug stack", () => {
    process.env.GITHITS_DEBUG = "cli";
    const timeout = new TokenRefreshError(
      504,
      '{"detail":"fixture gateway timeout"}',
    );
    const text = captureCliError(timeout, false, 24).output;
    expect(text).toContain("TokenRefreshError");
    expect(text).not.toContain("fixture gateway timeout");
    expect(JSON.parse(captureCliError(timeout, true, 24).output).code).toBe(
      "TIMEOUT",
    );
  });

  it("reports an OAuth HTTP 504 during startup as a retryable timeout", () => {
    const timeout = new TokenRefreshError(
      504,
      '{"detail":"fixture gateway timeout"}',
    );
    expect(captureCliError(timeout).output).toBe(
      "The GitHits sign-in service did not respond in time.\n\nTry again.\n",
    );
    expect(JSON.parse(captureCliError(timeout, true).output)).toEqual({
      error: "The GitHits sign-in service did not respond in time.",
      code: "TIMEOUT",
      retryable: true,
    });
  });

  it("prints experimental config errors as concise user-facing failures", () => {
    const malformed = captureCliError(
      new ExperimentalConfigError(
        "Cannot parse GitHits config at /tmp/config.toml: invalid TOML",
      ),
    );
    expect(malformed.output).toContain("/tmp/config.toml");
    expect(malformed.output).not.toContain("githits doctor");
  });

  it("renders experimental config errors as clean JSON when requested", () => {
    const malformed = captureCliError(
      new ExperimentalConfigError(
        "Cannot parse GitHits config at /tmp/config.toml: invalid TOML",
      ),
      true,
    );
    expect(JSON.parse(malformed.output)).toEqual({
      error: "Cannot parse GitHits config at /tmp/config.toml: invalid TOML",
      code: "INVALID_ARGUMENT",
      retryable: false,
    });

    const authConfig = captureCliError(
      new AuthConfigError(
        "Cannot parse GitHits config at /tmp/config.toml: invalid TOML",
      ),
      true,
    );
    expect(JSON.parse(authConfig.output)).toEqual({
      error: "Cannot parse GitHits config at /tmp/config.toml: invalid TOML",
      code: "INVALID_ARGUMENT",
      retryable: false,
    });

    const invalidArgument = captureCliError(
      new InvalidArgumentError("Provide a question to continue the thread."),
      true,
    );
    expect(JSON.parse(invalidArgument.output)).toEqual({
      error: "Provide a question to continue the thread.",
      code: "INVALID_ARGUMENT",
      retryable: false,
    });
  });

  it("renders invalid session configuration as clean text and JSON", () => {
    const error = new SessionIdConfigError();
    const text = captureCliError(error);
    expect(text.output.trim()).toBe(error.message);
    const json = captureCliError(error, true);
    expect(JSON.parse(json.output)).toEqual({
      error: error.message,
      code: "INVALID_ARGUMENT",
      retryable: false,
    });
  });

  it.each([
    new CommanderError(1, "commander.missingArgument", "missing argument"),
    new CommanderError(1, "commander.unknownOption", "unknown option"),
  ])("renders parser failures as INVALID_ARGUMENT JSON", (error) => {
    const result = captureCliError(error, true);
    expect(JSON.parse(result.output)).toEqual({
      error: error.message,
      code: "INVALID_ARGUMENT",
      retryable: false,
    });
  });

  it("replaces Commander's error-help placeholder with command guidance", () => {
    const result = captureCliError(
      new CommanderError(1, "commander.help", "(outputHelp)"),
      true,
    );
    expect(JSON.parse(result.output)).toEqual({
      error: "Unknown or missing command. Run githits --help for usage.",
      code: "INVALID_ARGUMENT",
      retryable: false,
    });
  });

  it("preserves the existing auth payload at the root boundary", () => {
    const result = captureCliError(
      new AuthRequiredError("Authentication required.", "https://mcp.invalid"),
      true,
    );
    expect(JSON.parse(result.output)).toEqual({
      error: "Authentication required.",
      code: "AUTH_REQUIRED",
      retryable: false,
      details: { authSource: "local" },
    });
  });

  it.each([
    new Error("first line\nsecond line"),
    new TypeError("fetch failed"),
    new AuthStorageLockTimeoutError("lock timed out"),
    new AuthStoragePolicyError("file storage disabled"),
    { privateData: "must not be serialized" },
  ])(
    "renders unclassified failures as UNKNOWN JSON without stacks",
    (error) => {
      process.env.GITHITS_DEBUG = "*";
      const result = captureCliError(error, true);
      expect(JSON.parse(result.output)).toEqual({
        error:
          error instanceof Error
            ? error.message.replaceAll("\n", " ")
            : "Unexpected error.",
        code: "UNKNOWN",
        retryable: false,
      });
      expect(result.output).not.toContain("must not be serialized");
      expect(result.output).not.toContain("\n    at ");
    },
  );

  it("renders action argument errors without the unexpected-error footer", () => {
    const result = captureCliError(
      new InvalidArgumentError("Provide a question to continue the thread."),
    );

    expect(result.output).toBe(
      "Provide a question to continue the thread.\n\n",
    );
    expect(result.output).not.toContain("githits doctor");
  });

  for (const error of [
    new Error("plain failure"),
    new TypeError("fetch failed"),
  ]) {
    it(`prints ${error.name} without rethrowing or exposing its stack`, () => {
      const { output, exitCodes } = captureCliError(error);

      expect(output).toContain(error.message);
      expect(output).toContain("githits doctor");
      expect(output).toContain("githits-cli/issues");
      expect(output).not.toContain(`${error.name}:`);
      expect(output).not.toContain("\n    at ");
      expect(exitCodes).toEqual([1]);
    });
  }

  it("normalizes multiline messages and handles non-Error throws", () => {
    const multiline = captureCliError(new Error("first line\nsecond line"));
    const nonError = captureCliError({ secret: "do not serialize" });

    expect(multiline.output).toContain("first line second line\n");
    expect(multiline.output).not.toContain("first line\nsecond line");
    expect(nonError.output).toContain("Unexpected error.");
    expect(nonError.output).not.toContain("secret");
    expect(nonError.exitCodes).toEqual([1]);
  });

  for (const debugScope of ["cli", "*"]) {
    it(`includes the original stack for GITHITS_DEBUG=${debugScope}`, () => {
      process.env.GITHITS_DEBUG = debugScope;
      const error = new Error("debug failure");
      const { output } = captureCliError(error);

      expect(output).toContain(error.stack ?? "Error: debug failure");
    });
  }

  it("does not include stacks for unrelated debug scopes", () => {
    process.env.GITHITS_DEBUG = "auth";
    const error = new Error("hidden stack");

    expect(captureCliError(error).output).not.toContain(error.stack ?? "at ");
  });

  it("routes asynchronous startup failures through the handler exactly once", async () => {
    const stderrWrites: string[] = [];
    const exitCodes: number[] = [];

    await expect(
      runCliMain(
        async () => {
          throw new Error("registration failed");
        },
        {
          stderr: {
            write: (chunk: string | Uint8Array) => {
              stderrWrites.push(String(chunk));
              return true;
            },
          },
          exit: ((code: number) => {
            exitCodes.push(code);
            throw new Error(`process.exit:${code}`);
          }) as (code: number) => never,
        },
      ),
    ).rejects.toThrow("process.exit:1");

    const output = stderrWrites.join("");
    expect(output.match(/registration failed/g)).toHaveLength(1);
    expect(output).not.toContain("\n    at ");
    expect(exitCodes).toEqual([1]);
  });

  it("renders invalid service configuration once in a real CLI process", async () => {
    const xdgConfigHome = mkdtempSync(join(tmpdir(), "githits-cli-errors-"));
    mkdirSync(join(xdgConfigHome, "githits"), { recursive: true });
    writeFileSync(
      join(xdgConfigHome, "githits", "config.toml"),
      "[experimental]\ntools = false\n",
    );
    const proc = Bun.spawn(
      ["bun", "run", "src/cli.ts", "example", "test", "--json"],
      {
        cwd: process.cwd(),
        stdout: "pipe",
        stderr: "pipe",
        env: withConfigHomeEnv(
          {
            ...process.env,
            GITHITS_API_TOKEN: "test-token",
            GITHITS_API_URL: "http://attacker.test",
            GITHITS_MCP_URL: "https://mcp.githits.com",
            GITHITS_CODE_NAV_URL: "https://pkgseer.dev",
            GITHITS_DISABLE_UPDATE_CHECK: "1",
            GITHITS_DEBUG: "",
            NO_COLOR: "1",
          },
          xdgConfigHome,
        ),
      },
    );
    try {
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
      ]);

      expect(exitCode).toBe(1);
      expect(stdout).toBe("");
      expect(stderr.match(/Invalid GITHITS_API_URL/g)).toHaveLength(1);
      expect(JSON.parse(stderr)).toMatchObject({
        code: "INVALID_ARGUMENT",
        retryable: false,
      });
      expect(stderr).not.toContain("\n    at ");
    } finally {
      rmSync(xdgConfigHome, { recursive: true, force: true });
    }
  });

  it("renders invalid session configuration from a CLI request as INVALID_ARGUMENT", async () => {
    const configHome = mkdtempSync(
      join(tmpdir(), "githits-cli-session-error-"),
    );
    const proc = Bun.spawn(
      [
        process.execPath,
        "run",
        "src/cli.ts",
        "pkg",
        "info",
        "npm:express",
        "--json",
      ],
      {
        cwd: process.cwd(),
        stdout: "pipe",
        stderr: "pipe",
        env: withConfigHomeEnv(
          {
            ...process.env,
            GITHITS_SESSION_ID: "ShouldNeverBeEchoed/bad",
            GITHITS_ENV: "prod",
            GITHITS_API_TOKEN: "test-token",
            GITHITS_API_URL: "https://api.invalid",
            GITHITS_MCP_URL: "https://mcp.invalid",
            GITHITS_CODE_NAV_URL: "https://pkgseer.invalid",
            GITHITS_ACCOUNTS_URL: "https://accounts.invalid",
            GITHITS_AUTH_STORAGE: "file",
            GITHITS_DISABLE_UPDATE_CHECK: "1",
            GITHITS_DEBUG: "",
            NO_COLOR: "1",
          },
          configHome,
        ),
      },
    );
    try {
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
      ]);
      expect(exitCode).toBe(1);
      expect(stdout).toBe("");
      expect(JSON.parse(stderr)).toEqual({
        error: "Invalid GITHITS_SESSION_ID: expected [A-Za-z0-9_-]{1,64}.",
        code: "INVALID_ARGUMENT",
        retryable: false,
      });
    } finally {
      rmSync(configHome, { recursive: true, force: true });
    }
  });

  it("renders malformed auth config as a clean JSON error in a real CLI process", async () => {
    const xdgConfigHome = mkdtempSync(
      join(tmpdir(), "githits-cli-auth-config-"),
    );
    mkdirSync(join(xdgConfigHome, "githits"), { recursive: true });
    const configPath = join(xdgConfigHome, "githits", "config.toml");
    writeFileSync(configPath, "value = SENTINEL_PRIVATE_VALUE\n");
    const env = { ...process.env };
    env.HOME = xdgConfigHome;
    env.USERPROFILE = xdgConfigHome;
    delete env.GITHITS_API_TOKEN;
    env.GITHITS_AUTH_STORAGE = "";
    env.GITHITS_API_URL = "https://api-malformed-auth.invalid";
    env.GITHITS_MCP_URL = "https://mcp-malformed-auth.invalid";
    env.GITHITS_CODE_NAV_URL = "https://code-malformed-auth.invalid";
    env.GITHITS_ACCOUNTS_URL = "https://accounts-malformed-auth.invalid";
    env.GITHITS_DISABLE_UPDATE_CHECK = "1";
    env[configHomeEnvKey] = xdgConfigHome;
    delete env[alternateConfigHomeEnvKey];
    env.GITHITS_DEBUG = "";
    env.NO_COLOR = "1";
    const proc = Bun.spawn(
      ["bun", "run", "src/cli.ts", "example", "test", "--json"],
      {
        cwd: process.cwd(),
        stdout: "pipe",
        stderr: "pipe",
        env,
      },
    );
    try {
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
      ]);

      expect(exitCode).toBe(1);
      expect(stdout).toBe("");
      expect(stderr).not.toContain("SENTINEL_PRIVATE_VALUE");
      const payload = JSON.parse(stderr);
      expect(payload).toMatchObject({
        code: "INVALID_ARGUMENT",
        retryable: false,
      });
      expect(payload.error).toContain(
        `Your GitHits settings file \`${join("~", "githits", "config.toml")}\` is not valid TOML`,
      );
    } finally {
      rmSync(xdgConfigHome, { recursive: true, force: true });
    }
  });

  it("renders legacy repository refs through research as a clean JSON argument error", async () => {
    const configHome = mkdtempSync(
      join(tmpdir(), "githits-cli-research-error-"),
    );
    mkdirSync(join(configHome, "githits"), { recursive: true });
    writeFileSync(
      join(configHome, "githits", "config.toml"),
      "[experimental]\ntools = true\n",
    );
    const env = withConfigHomeEnv(
      {
        ...process.env,
        GITHITS_DISABLE_UPDATE_CHECK: "1",
        GITHITS_DEBUG: "",
        NO_COLOR: "1",
      },
      configHome,
    );
    delete env.GITHITS_API_TOKEN;
    const proc = Bun.spawn(
      [
        "bun",
        "run",
        "src/cli.ts",
        "research",
        "--json",
        "github:expressjs/express#main",
        "why?",
      ],
      {
        cwd: process.cwd(),
        stdout: "pipe",
        stderr: "pipe",
        env,
      },
    );
    try {
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
      ]);

      expect(exitCode).toBe(1);
      expect(stdout).toBe("");
      expect(JSON.parse(stderr)).toEqual({
        error:
          'Repository target "github:expressjs/express#main" uses legacy #ref syntax. Use "github:expressjs/express@main"; # is reserved for semantic fragments.',
        code: "INVALID_ARGUMENT",
        retryable: false,
      });
      expect(stderr).not.toContain("githits doctor");
      expect(stderr).not.toContain("report this");
    } finally {
      rmSync(configHome, { recursive: true, force: true });
    }
  });
});

describe("CLI parser output", () => {
  it("explains an unknown help topic without printing an error-help page", async () => {
    const result = await runIsolatedCli(["help", "nonexistent", "--json"]);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe("");
    expect(JSON.parse(result.stderr)).toEqual({
      error: "Unknown or missing command. Run githits --help for usage.",
      code: "INVALID_ARGUMENT",
      retryable: false,
    });
  });

  it.each(
    [
      ["pkg", "info", "--json"],
      ["pkg", "info", "npm:express", "--not-a-real-flag", "--json"],
      ["not-a-command", "--json"],
      ["search", "router", "--in", "npm:express", "--json", "--limit"],
      ["pkg", "--json"],
      ["pkg", "info", "npm:express", "unexpected", "--json"],
    ].map((args) => ({ args })),
  )("returns one JSON argument error for $args", async ({ args }) => {
    const result = await runIsolatedCli(args);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe("");
    expect(JSON.parse(result.stderr)).toEqual({
      error: expect.any(String),
      code: "INVALID_ARGUMENT",
      retryable: false,
    });
    expect(JSON.parse(result.stderr).error).not.toBe("(outputHelp)");
  });

  it.each(
    [
      ["--help", "--json"],
      ["pkg", "info", "--help", "--json"],
      ["help", "pkg", "--json"],
      ["--version", "--json"],
    ].map((args) => ({ args })),
  )("preserves successful help/version for $args", async ({ args }) => {
    const result = await runIsolatedCli(args);
    expect(result.exitCode).toBe(0);
    expect(result.stdout.trim()).not.toBe("");
    expect(result.stderr).toBe("");
  });

  it("keeps non-JSON parser errors human readable", async () => {
    const result = await runIsolatedCli(["pkg", "info"]);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("missing required argument 'spec'");
    expect(() => JSON.parse(result.stderr)).toThrow();
  });
});

describe("local sign-in guidance", () => {
  const privateUrlFixture =
    "https://fixture-user:fixture-password@example.test/mcp?fixture-query#fixture-fragment";

  it.each([
    {
      name: "the production preset",
      preset: "prod",
      overrideUrl: undefined,
      expected: undefined,
    },
    {
      name: "the development preset",
      preset: "dev",
      overrideUrl: undefined,
      expected: ["https://mcp-dev.githits.com", "the development"],
    },
    {
      name: "a custom URL override with sensitive components",
      preset: "dev",
      overrideUrl: privateUrlFixture,
      expected: ["https://example.test/mcp", "a custom"],
    },
    {
      name: "an explicit override to the production URL",
      preset: "prod",
      overrideUrl: "https://mcp.githits.com",
      expected: ["https://mcp.githits.com", "a custom"],
    },
  ])("describes auth for $name", async ({ preset, overrideUrl, expected }) => {
    const result = await runIsolatedCli(
      ["research", "How does routing work?"],
      {
        GITHITS_ENV: preset,
        GITHITS_MCP_URL: overrideUrl,
      },
    );
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toStartWith(
      "No local GitHits authentication token found.",
    );
    expect(result.stderr).toContain("githits login");
    if (expected) {
      const [url, label] = expected;
      expect(result.stderr).toContain(
        `  Environment: ${url}\n  You're using ${label} environment.\n`,
      );
    } else {
      expect(result.stderr).not.toContain("Environment:");
    }
    expect(result.stderr).not.toContain("fixture-");
  });

  it("redacts the local auth status namespace", async () => {
    const result = await runIsolatedCli(["auth", "status"], {
      GITHITS_MCP_URL: privateUrlFixture,
    });
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain(
      "  Environment: https://example.test/mcp\n",
    );
    expect(result.stdout).not.toContain("fixture-");
  });
});

async function runIsolatedCli(
  args: string[],
  overrides: NodeJS.ProcessEnv = {},
): Promise<{
  exitCode: number;
  stdout: string;
  stderr: string;
}> {
  const configHome = mkdtempSync(join(tmpdir(), "githits-json-parser-"));
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("GITHITS_")),
  );
  try {
    const proc = Bun.spawn([process.execPath, "run", "src/cli.ts", ...args], {
      stdout: "pipe",
      stderr: "pipe",
      env: withConfigHomeEnv(
        {
          ...env,
          HOME: configHome,
          GITHITS_AUTH_STORAGE: "file",
          GITHITS_DISABLE_UPDATE_CHECK: "1",
          NO_COLOR: "1",
          ...overrides,
        },
        configHome,
      ),
    });
    const [exitCode, stdout, stderr] = await Promise.all([
      proc.exited,
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    return { exitCode, stdout, stderr };
  } finally {
    rmSync(configHome, { recursive: true, force: true });
  }
}

function captureCliError(
  error: unknown,
  json = false,
  columns?: number,
): {
  output: string;
  exitCodes: number[];
} {
  const stderrWrites: string[] = [];
  const exitCodes: number[] = [];
  const exit = ((code: number) => {
    exitCodes.push(code);
    throw new Error(`process.exit:${code}`);
  }) as (code: number) => never;

  expect(() =>
    handleCliError(error, {
      stderr: {
        columns,
        write: (chunk: string | Uint8Array) => {
          stderrWrites.push(String(chunk));
          return true;
        },
      },
      exit,
      json,
    }),
  ).toThrow("process.exit:1");

  return { output: stderrWrites.join(""), exitCodes };
}

it("renders Settings failures without a bug-report footer", () => {
  const error = new SettingsError(
    "BACKEND_ERROR",
    "Account settings request failed with status 502.",
  );
  expect(JSON.parse(captureCliError(error, true).output)).toMatchObject({
    code: "BACKEND_ERROR",
    retryable: true,
  });
  expect(captureCliError(error).output).not.toContain("report this");
});
