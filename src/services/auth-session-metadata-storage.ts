import { getAuthFileStorageDir } from "./app-config-paths.js";
import {
  type ClearAuthSessionOptions,
  clearAuthDocument,
  normalizeBaseUrl,
  readAuthDocument,
  type TokenData,
} from "./auth-storage.js";
import type { FileSystemService } from "./filesystem-service.js";

export interface AuthSessionMetadata {
  createdAt: string;
  expiresAt: string | null;
  updatedAt: string;
}

export interface AuthSessionMetadataStore {
  load(baseUrl: string): Promise<AuthSessionMetadata | null>;
  saveFromTokens(baseUrl: string, tokens: TokenData): Promise<void>;
  clear(baseUrl: string, options?: ClearAuthSessionOptions): Promise<void>;
}

interface StoredAuthSessionMetadata {
  version: 1;
  sessions: Record<string, AuthSessionMetadata>;
}

const METADATA_FILE = "metadata.json";
const DIR_MODE = 0o700;
const FILE_MODE = 0o600;

/**
 * Stores non-secret auth metadata used for startup decisions without touching
 * OS keychain entries. Tokens and client secrets stay in the configured store.
 */
export class AuthSessionMetadataStorage implements AuthSessionMetadataStore {
  private readonly configDir: string;
  private readonly metadataPath: string;

  constructor(
    private readonly fs: FileSystemService,
    configDir?: string,
  ) {
    this.configDir = configDir ?? getAuthFileStorageDir(fs);
    this.metadataPath = fs.joinPath(this.configDir, METADATA_FILE);
  }

  async load(baseUrl: string): Promise<AuthSessionMetadata | null> {
    const stored = await this.loadFile();
    if (!stored) return null;
    const metadata = stored.sessions[normalizeBaseUrl(baseUrl)] ?? null;
    return isAuthSessionMetadata(metadata) ? metadata : null;
  }

  async saveFromTokens(baseUrl: string, tokens: TokenData): Promise<void> {
    const stored = (await this.loadFile()) ?? {
      version: 1 as const,
      sessions: {},
    };
    stored.sessions[normalizeBaseUrl(baseUrl)] = {
      createdAt: tokens.createdAt,
      expiresAt: tokens.expiresAt,
      updatedAt: new Date().toISOString(),
    };

    await this.fs.ensureDir(this.configDir, DIR_MODE);
    await this.fs.atomicWriteFile(
      this.metadataPath,
      JSON.stringify(stored, null, 2),
      FILE_MODE,
    );
  }

  async clear(
    baseUrl: string,
    options?: ClearAuthSessionOptions,
  ): Promise<void> {
    await clearAuthDocument(
      this.fs,
      this.metadataPath,
      "sessions",
      baseUrl,
      options?.confirmPlaintextRemoval,
    );
  }

  private loadFile(): Promise<StoredAuthSessionMetadata | null> {
    return readAuthDocument<StoredAuthSessionMetadata>(
      this.fs,
      this.metadataPath,
      "sessions",
    );
  }
}

function isAuthSessionMetadata(
  value: AuthSessionMetadata | null,
): value is AuthSessionMetadata {
  if (value === null || typeof value !== "object") return false;
  return (
    typeof value.createdAt === "string" &&
    value.createdAt.length > 0 &&
    typeof value.updatedAt === "string" &&
    value.updatedAt.length > 0 &&
    (value.expiresAt === null ||
      (typeof value.expiresAt === "string" && value.expiresAt.length > 0))
  );
}
