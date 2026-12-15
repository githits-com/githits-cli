import { AsyncLocalStorage } from "node:async_hooks";
import { KeychainReadTimeoutError } from "@githits/core-internal";
import { wrapTerminalProse } from "@githits/mcp/internal";
import { AsyncEntry } from "@napi-rs/keyring";

export { KeychainReadTimeoutError };

type WaitNotice = (message: string, level?: "info" | "warning") => void;

export const keychainWaitNotice = new AsyncLocalStorage<WaitNotice>();

const stderrWaitNotice: WaitNotice = (message) => console.error(message);

interface CredentialRead {
  service: string;
  account: string;
  result: Promise<string | null>;
  waiters: Set<WaitNotice>;
  slow: boolean;
  timedOut: boolean;
}

// One OS prompt can outlive a caller deadline. Keep the slot until the native
// operation settles, including after a timeout.
let activeRead: CredentialRead | undefined;

export function keychainReadDeadline(
  stderrIsTerminal: boolean,
  mcp: boolean,
): number {
  return stderrIsTerminal && !mcp ? 60_000 : 10_000;
}

function waitMessage(): string {
  const store =
    process.platform === "darwin"
      ? "macOS Keychain"
      : process.platform === "win32"
        ? "Windows Credential Manager"
        : process.platform === "linux"
          ? "Secret Service"
          : "system keychain";
  return `Waiting for ${store} access. Approve the prompt or unlock the keychain.`;
}

/**
 * Report something the user must know about their stored sign-in: on stderr,
 * and to the MCP client when a tool call is running.
 */
export function reportUnsavedSignIn(reason: string): void {
  const notify = keychainWaitNotice.getStore();
  const scope = notify ? "session" : "command";
  const intro = `Could not save your refreshed GitHits sign-in: ${reason}. This ${scope} continues. Once credential storage is writable, sign in again:`;
  const command = "  githits login --force";
  const prose = process.stderr.isTTY
    ? wrapTerminalProse(intro, process.stderr.columns).join("\n")
    : intro;
  console.error(`${prose}\n${command}`);
  notify?.(`${intro}\n${command}`, "warning");
}

/**
 * Service interface for system keychain operations.
 * Wraps @napi-rs/keyring Entry API for dependency injection and testability.
 */
export interface KeyringService {
  /** Get a password from the keychain. Returns null if not found. */
  getPassword(service: string, account: string): Promise<string | null>;

  /**
   * Set a password in the keychain. Only rotation may skip cleanup after
   * a sentinel read timeout because the previous refresh token is spent.
   * Platform writes throw KeychainUnavailableError on failure. Non-rotation
   * writes propagate KeychainReadTimeoutError if the old sentinel stalls.
   */
  setPassword(
    service: string,
    account: string,
    password: string,
    purpose?: "rotation",
  ): Promise<void>;

  /**
   * Chunked stores read all prior sentinels before replacing a sign-in.
   * A KeychainReadTimeoutError stops the batch before any platform write.
   */
  setPasswords?(
    service: string,
    entries: readonly [account: string, password: string][],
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
 * Read and write off the JS thread so an OS prompt or stalled credential
 * service cannot block the process. Reads have a deadline. Writes and
 * deletes have none and complete under the auth storage lock before the
 * caller can continue. Every operation shows the waiting notice when slow.
 */
export class KeyringServiceImpl implements KeyringService {
  constructor(
    private readonly noticeAfterMs = 500,
    private readonly deadlineMs?: number,
    private readonly onWait: WaitNotice = stderrWaitNotice,
  ) {}

  async getPassword(service: string, account: string): Promise<string | null> {
    const notify = keychainWaitNotice.getStore() ?? this.onWait;
    while (true) {
      const current = activeRead ?? this.startRead(service, account);
      if (!current.timedOut && !current.waiters.has(notify)) {
        current.waiters.add(notify);
        if (current.slow) notify(waitMessage());
      }
      if (current.service === service && current.account === account) {
        return current.result;
      }
      // A different key must wait for the OS operation without taking its
      // value or its account-specific error. A pending prompt blocks both.
      await current.result.catch(rethrowKeychainReadTimeout);
    }
  }

  private startRead(service: string, account: string): CredentialRead {
    const waiters = new Set<WaitNotice>();
    const native = Promise.resolve().then(async () => {
      try {
        return (await new AsyncEntry(service, account).getPassword()) ?? null;
      } catch (error) {
        wrapKeyringError(error);
      }
    });
    let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      deadlineTimer = setTimeout(() => {
        current.timedOut = true;
        reject(new KeychainReadTimeoutError());
      }, this.deadlineMs ??
        keychainReadDeadline(
          !!process.stderr.isTTY,
          !!keychainWaitNotice.getStore(),
        ));
    });
    const notice = setTimeout(() => {
      current.slow = true;
      for (const notify of waiters) notify(waitMessage());
    }, this.noticeAfterMs);
    const current: CredentialRead = {
      service,
      account,
      waiters,
      slow: false,
      timedOut: false,
      result: Promise.race([native, deadline]).finally(() => {
        clearTimeout(deadlineTimer);
        clearTimeout(notice);
        waiters.clear();
      }),
    };
    activeRead = current;
    const release = (): void => {
      activeRead = undefined;
    };
    void native.then(release, release);
    return current;
  }

  /** Run a write or delete, which has no deadline, with the slow-wait notice. */
  private async withWaitNotice<T>(operation: () => Promise<T>): Promise<T> {
    const notify = keychainWaitNotice.getStore() ?? this.onWait;
    const notice = setTimeout(() => notify(waitMessage()), this.noticeAfterMs);
    try {
      return await operation();
    } catch (error) {
      wrapKeyringError(error);
    } finally {
      clearTimeout(notice);
    }
  }

  async setPassword(
    service: string,
    account: string,
    password: string,
  ): Promise<void> {
    // Off the JS thread: a write can wait on an OS prompt, and a stdio MCP
    // server must keep answering meanwhile. It has no deadline because the
    // value can be a rotated credential that exists nowhere else.
    await this.withWaitNotice(() =>
      new AsyncEntry(service, account).setPassword(password),
    );
  }

  async deletePassword(service: string, account: string): Promise<boolean> {
    return this.withWaitNotice(() =>
      new AsyncEntry(service, account).deleteCredential(),
    );
  }
}
