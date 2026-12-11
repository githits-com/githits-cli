import { AsyncEntry, Entry } from "@napi-rs/keyring";

/**
 * Service interface for system keychain operations.
 * Wraps @napi-rs/keyring Entry API for dependency injection and testability.
 */
export interface KeyringService {
  /** Get a password from the keychain. Returns null if not found. */
  getPassword(service: string, account: string): Promise<string | null>;

  /** Set a password in the keychain. Throws KeychainUnavailableError on failure. */
  setPassword(
    service: string,
    account: string,
    password: string,
  ): Promise<void>;

  /** Delete a password from the keychain. Returns false if not found. */
  deletePassword(service: string, account: string): Promise<boolean>;
}

/**
 * Error thrown when the system keychain is not available or accessible.
 * Occurs when there is no keychain daemon, access is denied, or the
 * platform does not support keychain storage.
 */
export class KeychainUnavailableError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message);
    this.name = "KeychainUnavailableError";
    this.cause = cause;
  }
}

export class KeychainReadTimeoutError extends Error {
  constructor() {
    super(
      "System keychain access timed out. Approve any keychain access prompt or unlock the keychain, then retry.",
    );
    this.name = "KeychainReadTimeoutError";
  }
}

/** Preserve deadline failures when other keychain errors are best-effort. */
export function rethrowKeychainReadTimeout(error: unknown): void {
  if (error instanceof KeychainReadTimeoutError) throw error;
}

/**
 * Wrap a keyring operation, converting platform errors into KeychainUnavailableError.
 * The @napi-rs/keyring binding throws plain Error objects with message strings
 * from the Rust keyring-rs crate. We classify these by string matching.
 */
function wrapKeyringError(error: unknown): never {
  const message = error instanceof Error ? error.message : String(error);
  throw new KeychainUnavailableError(
    `System keychain unavailable: ${message}`,
    error,
  );
}

/**
 * Read off the JS thread so an OS prompt or stalled credential service cannot
 * indefinitely block credential acquisition. Writes still complete under the
 * auth storage lock before the caller can continue.
 */
export class KeyringServiceImpl implements KeyringService {
  constructor(
    private readonly noticeAfterMs = 3_000,
    private readonly deadlineMs = process.stderr.isTTY ? 60_000 : 10_000,
    private readonly onWait = () => {
      if (process.stderr.isTTY) {
        console.error(
          "Waiting for keychain access. Respond to the system keychain prompt if one is open.",
        );
      }
    },
  ) {}

  async getPassword(service: string, account: string): Promise<string | null> {
    const controller = new AbortController();
    const notice = setTimeout(this.onWait, this.noticeAfterMs);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new KeychainReadTimeoutError());
        controller.abort();
      }, this.deadlineMs);
    });
    try {
      const read = new AsyncEntry(service, account).getPassword(
        controller.signal,
      );
      return (await Promise.race([read, deadline])) ?? null;
    } catch (error) {
      if (error instanceof KeychainReadTimeoutError) throw error;
      wrapKeyringError(error);
    } finally {
      clearTimeout(notice);
      clearTimeout(timer);
    }
  }

  async setPassword(
    service: string,
    account: string,
    password: string,
  ): Promise<void> {
    try {
      new Entry(service, account).setPassword(password);
    } catch (error) {
      wrapKeyringError(error);
    }
  }

  async deletePassword(service: string, account: string): Promise<boolean> {
    try {
      return new Entry(service, account).deleteCredential();
    } catch (error) {
      wrapKeyringError(error);
    }
  }
}
