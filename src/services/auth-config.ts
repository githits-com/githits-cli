import { validateHeaderValue } from "node:http";
import { z } from "zod";
import { AppConfigError, readAppConfig } from "./app-config.js";
import { getAuthConfigPath } from "./app-config-paths.js";
import { formatSettingsPath } from "./config-diagnostics.js";
import type { FileSystemService } from "./filesystem-service.js";

export const AUTH_STORAGE_MODES = ["keychain", "file"] as const;
export type AuthStorageMode = (typeof AUTH_STORAGE_MODES)[number];

const AUTH_STORAGE_MODE_VALUES = new Set<string>(AUTH_STORAGE_MODES);
const AUTH_TABLE_ERROR = "Expected auth to be a TOML table.";
const CONFIG_SCHEMA = z
  .object({
    auth: z
      .custom<Record<string, unknown>>((value) => {
        if (typeof value !== "object" || value === null) return false;
        const prototype = Object.getPrototypeOf(value);
        return prototype === null || prototype === Object.prototype;
      }, AUTH_TABLE_ERROR)
      .pipe(
        z.object({
          storage: z.string("Expected auth.storage to be a string.").optional(),
        }),
      )
      .optional(),
  })
  .passthrough();

export class AuthConfigError extends Error {
  constructor(
    message: string,
    readonly invalidStorageSetting?: string,
  ) {
    super(message);
    this.name = "AuthConfigError";
  }
}

export function overrideStatus(
  token: string,
): "authenticated" | "empty_override" | "invalid_override" {
  // Fetch strips trailing HTTP whitespace from the complete header value.
  const value = token.replace(/[ \t\r\n]+$/, "");
  if (!value) return "empty_override";
  try {
    validateHeaderValue("Authorization", `Bearer ${value}`);
    return "authenticated";
  } catch {
    return "invalid_override";
  }
}

export function overrideProblem(
  status: "empty_override" | "invalid_override",
): string {
  const reason =
    status === "empty_override"
      ? "GITHITS_API_TOKEN is set but empty."
      : "GITHITS_API_TOKEN contains a line break or another character that a token cannot contain.";
  return `${reason} Set it to your GitHits API token, or unset it to use your saved GitHits sign-in.`;
}

export interface AuthConfig {
  storage: AuthStorageMode;
  configPath: string;
}

export function invalidStorageMessage(setting: string): string {
  return `${setting} must be "keychain" or "file". With "file", your GitHits sign-in is stored unencrypted on disk.`;
}

export function parseAuthStorageMode(
  value: string,
  setting = "The storage mode",
): AuthStorageMode {
  const normalized = value.trim().toLowerCase();
  if (AUTH_STORAGE_MODE_VALUES.has(normalized)) {
    return normalized as AuthStorageMode;
  }
  throw new AuthConfigError(invalidStorageMessage(setting), setting);
}

/** Validate the auth table in an already parsed GitHits config document. */
export function parseAuthConfigStorage(
  data: unknown,
  setting?: string,
): string | undefined {
  const parsed = CONFIG_SCHEMA.safeParse(data);
  if (!parsed.success) {
    throw new AuthConfigError(
      parsed.error.issues[0]?.message ?? AUTH_TABLE_ERROR,
      parsed.error.issues[0]?.path[1] === "storage" ? setting : undefined,
    );
  }
  return parsed.data.auth?.storage;
}

export async function loadAuthConfig(
  fs: FileSystemService,
): Promise<AuthConfig> {
  const envMode = process.env.GITHITS_AUTH_STORAGE;
  if (envMode !== undefined && envMode.trim() !== "") {
    return {
      storage: parseAuthStorageMode(envMode, "`GITHITS_AUTH_STORAGE`"),
      configPath: getAuthConfigPath(fs),
    };
  }

  let document: Awaited<ReturnType<typeof readAppConfig>>;
  try {
    document = await readAppConfig(fs);
  } catch (error) {
    if (error instanceof AppConfigError) {
      throw new AuthConfigError(error.message);
    }
    throw error;
  }

  const setting = `\`auth.storage\` in \`${formatSettingsPath(document.configPath, fs)}\``;
  let configuredMode: string | undefined;
  try {
    configuredMode = parseAuthConfigStorage(document.data, setting);
  } catch (error) {
    if (error instanceof AuthConfigError) {
      throw new AuthConfigError(
        `Invalid GitHits config at ${document.configPath}: ${error.message}`,
        error.invalidStorageSetting,
      );
    }
    throw error;
  }
  return {
    storage: configuredMode?.trim()
      ? parseAuthStorageMode(configuredMode, setting)
      : "keychain",
    configPath: document.configPath,
  };
}
