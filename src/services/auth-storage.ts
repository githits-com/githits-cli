import { getAuthFileStorageDir } from "./app-config-paths.js";
import { formatSettingsPath } from "./config-diagnostics.js";
import type { FileSystemService } from "./filesystem-service.js";

/**
 * Token data for a single environment.
 */
export interface TokenData {
  accessToken: string;
  refreshToken: string;
  expiresAt: string | null;
  createdAt: string;
}

/**
 * Stored authentication data structure.
 * Supports multiple tokens keyed by MCP server base URL.
 */
export interface StoredAuth {
  version: 1;
  tokens: Record<string, TokenData>;
}

/**
 * OAuth client registration from DCR.
 */
export interface ClientRegistration {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  registeredAt: string;
}

/**
 * Stored client registrations.
 * Keyed by MCP server base URL.
 */
export interface StoredClients {
  version: 1;
  clients: Record<string, ClientRegistration>;
}

/** Explicit logout confirms removal from readable plaintext stores. */
export interface ClearAuthSessionOptions {
  confirmPlaintextRemoval: true;
}

/**
 * Interface for authentication storage operations.
 * Abstraction allows for easy testing with mock implementations.
 */
export interface AuthStorage {
  /** Preferred locking permits a read-only load if filesystem permissions deny the lock. */
  readonly loadLock?: "required" | "preferred";

  /** Load tokens for a specific base URL. Preferred locking supports read-only loads. */
  loadTokens(
    baseUrl: string,
    options?: { readOnly: true },
  ): Promise<TokenData | null>;

  /** Save a rotated token pair after refresh. Sign-in must use saveAuthSession. */
  saveTokens(baseUrl: string, data: TokenData): Promise<void>;

  /** Clear tokens for a specific base URL */
  clearTokens(baseUrl: string): Promise<void>;

  /** Clear tokens only when the currently stored token still matches expected */
  clearTokensIfUnchanged(
    baseUrl: string,
    expected: TokenData | null,
  ): Promise<boolean>;

  /**
   * Clear tokens from the active storage backend only, when unchanged.
   *
   * Used by automatic refresh-failure cleanup so a stale credential in an
   * inactive backend cannot wipe a good credential in the active one. For
   * single-backend stores this delegates to {@link clearTokensIfUnchanged};
   * the active-vs-all distinction only matters in the composite storage.
   */
  clearActiveTokensIfUnchanged(
    baseUrl: string,
    expected: TokenData | null,
  ): Promise<boolean>;

  /** Load client registration for a specific base URL */
  loadClient(baseUrl: string): Promise<ClientRegistration | null>;

  /** Save client registration for a specific base URL */
  saveClient(baseUrl: string, data: ClientRegistration): Promise<void>;

  /** Clear client registration for a specific base URL */
  clearClient(baseUrl: string): Promise<void>;

  /**
   * Clear client registration from the active storage backend only.
   *
   * Active-scoped counterpart to {@link clearClient}; single-backend stores
   * delegate to it.
   */
  clearActiveClient(baseUrl: string): Promise<void>;

  /** Save client registration and tokens as one auth session update */
  saveAuthSession(
    baseUrl: string,
    client: ClientRegistration,
    tokens: TokenData,
  ): Promise<void>;

  /** Clear client registration and tokens as one auth session update */
  clearAuthSession(
    baseUrl: string,
    options?: ClearAuthSessionOptions,
  ): Promise<void>;

  /** Get a human-readable description of where credentials are stored */
  getStorageLocation(): string;
}

const AUTH_FILE = "auth.json";
const CLIENT_FILE = "client.json";
const DIR_MODE = 0o700;
const FILE_MODE = 0o600;

/**
 * File-based auth storage implementation.
 * Stores auth under the platform config directory with secure permissions.
 */
export class AuthStorageImpl implements AuthStorage {
  private readonly configDir: string;
  private readonly authPath: string;
  private readonly clientPath: string;

  constructor(
    private readonly fs: FileSystemService,
    configDir?: string,
  ) {
    this.configDir = configDir ?? getAuthFileStorageDir(fs);
    this.authPath = fs.joinPath(this.configDir, AUTH_FILE);
    this.clientPath = fs.joinPath(this.configDir, CLIENT_FILE);
  }

  getStorageLocation(): string {
    return this.configDir;
  }

  async loadTokens(baseUrl: string): Promise<TokenData | null> {
    const stored = await this.loadAuthFile();
    if (!stored) return null;
    return stored.tokens[normalizeBaseUrl(baseUrl)] ?? null;
  }

  async saveTokens(baseUrl: string, data: TokenData): Promise<void> {
    const stored = (await this.loadAuthFile()) ?? {
      version: 1 as const,
      tokens: {},
    };
    stored.tokens[normalizeBaseUrl(baseUrl)] = data;

    await this.fs.ensureDir(this.configDir, DIR_MODE);
    await this.fs.atomicWriteFile(
      this.authPath,
      JSON.stringify(stored, null, 2),
      FILE_MODE,
    );
  }

  async clearTokens(baseUrl: string, confirmReadable = false): Promise<void> {
    await clearAuthDocument(
      this.fs,
      this.authPath,
      "tokens",
      baseUrl,
      confirmReadable,
    );
  }

  async clearTokensIfUnchanged(
    baseUrl: string,
    expected: TokenData | null,
  ): Promise<boolean> {
    const current = await this.loadTokens(baseUrl);
    if (!sameTokenData(current, expected)) return false;
    await this.clearTokens(baseUrl);
    return true;
  }

  // Single-backend store: the active backend is the only backend.
  clearActiveTokensIfUnchanged(
    baseUrl: string,
    expected: TokenData | null,
  ): Promise<boolean> {
    return this.clearTokensIfUnchanged(baseUrl, expected);
  }

  async loadClient(baseUrl: string): Promise<ClientRegistration | null> {
    const stored = await this.loadClientFile();
    if (!stored) return null;
    return stored.clients[normalizeBaseUrl(baseUrl)] ?? null;
  }

  async clearClient(baseUrl: string, confirmReadable = false): Promise<void> {
    await clearAuthDocument(
      this.fs,
      this.clientPath,
      "clients",
      baseUrl,
      confirmReadable,
    );
  }

  async saveClient(baseUrl: string, data: ClientRegistration): Promise<void> {
    const stored = (await this.loadClientFile()) ?? {
      version: 1 as const,
      clients: {},
    };
    stored.clients[normalizeBaseUrl(baseUrl)] = data;

    await this.fs.ensureDir(this.configDir, DIR_MODE);
    await this.fs.atomicWriteFile(
      this.clientPath,
      JSON.stringify(stored, null, 2),
      FILE_MODE,
    );
  }

  // Single-backend store: the active backend is the only backend.
  clearActiveClient(baseUrl: string): Promise<void> {
    return this.clearClient(baseUrl);
  }

  async saveAuthSession(
    baseUrl: string,
    client: ClientRegistration,
    tokens: TokenData,
  ): Promise<void> {
    await this.saveClient(baseUrl, client);
    await this.saveTokens(baseUrl, tokens);
  }

  async clearAuthSession(
    baseUrl: string,
    options?: ClearAuthSessionOptions,
  ): Promise<void> {
    await clearAuthSessionBestEffort(
      () => this.clearTokens(baseUrl, options?.confirmPlaintextRemoval),
      () => this.clearClient(baseUrl, options?.confirmPlaintextRemoval),
    );
  }

  private loadAuthFile(): Promise<StoredAuth | null> {
    return readAuthDocument<StoredAuth>(this.fs, this.authPath, "tokens");
  }

  private loadClientFile(): Promise<StoredClients | null> {
    return readAuthDocument<StoredClients>(this.fs, this.clientPath, "clients");
  }
}

/** Read the versioned plaintext auth format, confirming removal only on logout. */
export async function readAuthDocument<T extends { version: 1 }>(
  fs: FileSystemService,
  path: string,
  field: keyof T,
  requiredForClear = false,
): Promise<T | null> {
  if (!requiredForClear && !(await fs.exists(path))) return null;
  let content: string;
  try {
    content = requiredForClear
      ? await fs.readFile(path, "strict")
      : await fs.readFile(path);
  } catch (error) {
    if (requiredForClear && (error as NodeJS.ErrnoException)?.code !== "ENOENT")
      throw new Error("Cannot read sign-in data.");
    return null;
  }
  try {
    const data = JSON.parse(content);
    const records = data?.[field];
    if (
      data?.version === 1 &&
      records &&
      typeof records === "object" &&
      !Array.isArray(records)
    )
      return data as T;
  } catch {
    // Preserve the document. Logout cannot prove the selected session is gone.
  }
  if (requiredForClear) throw new Error("Cannot read sign-in data.");
  return null;
}

/** Only user-safe logout problems can be combined into the final diagnostic. */
export class LogoutError extends Error {
  constructor(
    message: string,
    readonly needsKeychain = false,
  ) {
    super(message);
  }

  static combine(first: unknown, next: unknown): unknown {
    if (first instanceof LogoutError && next instanceof LogoutError) {
      return new LogoutError(`${first.message}\n${next.message}`);
    }
    return first ?? next;
  }
}

/** All three versioned documents use the same remove-or-rewrite operation. */
export async function clearAuthDocument<
  F extends "tokens" | "clients" | "sessions",
>(
  fs: FileSystemService,
  path: string,
  field: F,
  baseUrl: string,
  confirm = false,
): Promise<void> {
  try {
    const stored = await readAuthDocument<
      { version: 1 } & Record<F, Record<string, unknown>>
    >(fs, path, field, confirm);
    const key = normalizeBaseUrl(baseUrl);
    if (!stored || !Object.hasOwn(stored[field], key)) return;
    delete stored[field][key];
    if (Object.keys(stored[field]).length === 0) {
      await fs.deleteFile(path);
    } else {
      await fs.atomicWriteFile(
        path,
        JSON.stringify(stored, null, 2),
        FILE_MODE,
      );
    }
  } catch (error) {
    if (!confirm) throw error;
    const label =
      field === "sessions" ? "sign-in metadata" : "your saved sign-in";
    throw new LogoutError(
      `Could not remove ${label} from \`${formatSettingsPath(path, fs)}\`. Check that the file is valid and writable.`,
    );
  }
}

/**
 * Normalize base URL for consistent key storage.
 * Strips trailing slashes so the same server URL always produces
 * the same storage key regardless of how the user typed it.
 */
export function normalizeBaseUrl(url: string): string {
  return url.replace(/\/+$/, "");
}

export function sameTokenData(
  a: TokenData | null,
  b: TokenData | null,
): boolean {
  if (a === null || b === null) return a === b;
  return (
    a.accessToken === b.accessToken &&
    a.refreshToken === b.refreshToken &&
    a.expiresAt === b.expiresAt &&
    a.createdAt === b.createdAt
  );
}

export async function clearAuthSessionBestEffort(
  clearTokens: () => Promise<void>,
  clearClient: () => Promise<void>,
): Promise<void> {
  let firstError: unknown;
  try {
    await clearTokens();
  } catch (error) {
    firstError = error;
  }
  try {
    await clearClient();
  } catch (error) {
    firstError = LogoutError.combine(firstError, error);
  }
  if (firstError) throw firstError;
}
