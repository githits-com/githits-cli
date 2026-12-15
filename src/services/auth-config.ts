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
  constructor(message: string) {
    super(message);
    this.name = "AuthConfigError";
  }
}

export interface AuthConfig {
  storage: AuthStorageMode;
  configPath: string;
}

export function parseAuthStorageMode(
  value: string,
  setting = "The storage mode",
): AuthStorageMode {
  const normalized = value.trim().toLowerCase();
  if (AUTH_STORAGE_MODE_VALUES.has(normalized)) {
    return normalized as AuthStorageMode;
  }
  throw new AuthConfigError(
    `${setting} must be "keychain" or "file". With "file", your GitHits sign-in is stored unencrypted on disk.`,
  );
}

/** Validate the auth table in an already parsed GitHits config document. */
export function parseAuthConfigStorage(data: unknown): string | undefined {
  const parsed = CONFIG_SCHEMA.safeParse(data);
  if (!parsed.success) {
    throw new AuthConfigError(
      parsed.error.issues[0]?.message ?? AUTH_TABLE_ERROR,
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

  let configuredMode: string | undefined;
  try {
    configuredMode = parseAuthConfigStorage(document.data);
  } catch (error) {
    if (error instanceof AuthConfigError) {
      throw new AuthConfigError(
        `Invalid GitHits config at ${document.configPath}: ${error.message}`,
      );
    }
    throw error;
  }
  return {
    storage: configuredMode?.trim()
      ? parseAuthStorageMode(
          configuredMode,
          `\`auth.storage\` in \`${formatSettingsPath(document.configPath, fs)}\``,
        )
      : "keychain",
    configPath: document.configPath,
  };
}
