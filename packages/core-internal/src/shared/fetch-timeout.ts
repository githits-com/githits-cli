import type { ServiceDiagnostics } from "../services/runtime-diagnostics.js";

export const DEFAULT_FETCH_TIMEOUT_MS = 120_000;

/** Preparation waits shared by CLI/MCP adapters and direct service callers. */
export const DEFAULT_WAIT_TIMEOUT_MS = 30_000;

/** Allow the backend to return results or progress after its preparation wait. */
export function indexingRequestTimeoutMs(waitTimeoutMs: number): number {
  return Math.max(DEFAULT_FETCH_TIMEOUT_MS, waitTimeoutMs + 30_000);
}

export class FetchTimeoutError extends Error {
  readonly timeoutMs: number;

  constructor(timeoutMs: number, options?: { cause?: unknown }) {
    super(`Request timed out after ${timeoutMs}ms.`, options);
    this.name = "FetchTimeoutError";
    this.timeoutMs = timeoutMs;
  }
}

export interface FetchWithTimeoutOptions {
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}

export function fetchWithTimeout<T>(
  input: Parameters<typeof fetch>[0],
  init: RequestInit,
  options: FetchWithTimeoutOptions,
  consumeResponse: (response: Response) => Promise<T>,
): Promise<T>;
export function fetchWithTimeout(
  input: Parameters<typeof fetch>[0],
  init?: RequestInit,
  options?: FetchWithTimeoutOptions,
): Promise<Response>;
/** Consume an optional response body within the original request deadline. */
export async function fetchWithTimeout<T>(
  input: Parameters<typeof fetch>[0],
  init: RequestInit = {},
  options: FetchWithTimeoutOptions = {},
  consumeResponse?: (response: Response) => Promise<T>,
): Promise<Response | T> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;
  const callerSignal = init.signal;
  callerSignal?.throwIfAborted();

  // Only the callback path knows when it can release the transport deadline.
  const deadlineController = consumeResponse
    ? new AbortController()
    : undefined;
  const timeoutSignal =
    deadlineController?.signal ?? AbortSignal.timeout(timeoutMs);
  const signal = callerSignal
    ? AbortSignal.any([callerSignal, timeoutSignal])
    : timeoutSignal;
  const fetchFn = options.fetchFn ?? globalThis.fetch;

  let onAbort!: () => void;
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const cancellation = new Promise<never>((_, reject) => {
    onAbort = () => {
      const cause = signal.reason;
      reject(
        timeoutSignal.aborted && cause === timeoutSignal.reason
          ? new FetchTimeoutError(timeoutMs, { cause })
          : cause,
      );
    };
    signal.addEventListener("abort", onAbort, { once: true });
    // Keep the wrapper alive while pending, even with no transport handles.
    // For raw responses the unreferenced native deadline outlives this timer.
    timeoutId = setTimeout(() => {
      if (deadlineController) {
        deadlineController.abort(
          new DOMException("The operation timed out.", "TimeoutError"),
        );
      } else {
        reject(new FetchTimeoutError(timeoutMs));
      }
    }, timeoutMs);
  });

  try {
    const operation = Promise.resolve()
      .then(() => {
        signal.throwIfAborted();
        return fetchFn(input, { ...init, signal });
      })
      .then<Response | T>((response) =>
        consumeResponse ? consumeResponse(response) : response,
      );

    return await Promise.race([operation, cancellation]);
  } finally {
    clearTimeout(timeoutId);
    signal.removeEventListener("abort", onAbort);
  }
}

export function isFetchTimeoutError(
  error: unknown,
): error is FetchTimeoutError {
  return error instanceof FetchTimeoutError;
}

/** Read the response within its deadline and measure the decoded HTTP payload. */
export async function fetchTextWithDiagnostics(
  url: string,
  init: RequestInit,
  options: FetchWithTimeoutOptions,
  diagnostics: ServiceDiagnostics | undefined,
): Promise<{ response: Response; body: string }> {
  const area = "http-request";
  if (!diagnostics?.isEnabled(area)) {
    return fetchWithTimeout(url, init, options, async (response) => ({
      response,
      body: await response.text(),
    }));
  }

  const start = performance.now();
  let status: number | null = null;
  let responseBytes = 0;
  try {
    return await fetchWithTimeout(url, init, options, async (response) => {
      status = response.status;
      const buffer = await response.arrayBuffer();
      responseBytes = buffer.byteLength;
      return { response, body: new TextDecoder().decode(buffer) };
    });
  } finally {
    diagnostics.debug(area, {
      method: init.method ?? "GET",
      path: new URL(url).pathname,
      status,
      durationMs: performance.now() - start,
      responseBytes,
    });
  }
}

/** Only these transport codes establish failure before submission. */
export function connectionFailureCode(error: TypeError): string | undefined {
  const cause = error.cause;
  const code =
    cause && typeof cause === "object" && "code" in cause
      ? cause.code
      : "code" in error
        ? error.code
        : undefined;
  return code === "ECONNREFUSED" ||
    code === "ENOTFOUND" ||
    code === "EAI_AGAIN" ||
    code === "ENETUNREACH" ||
    code === "EHOSTUNREACH" ||
    code === "UND_ERR_CONNECT_TIMEOUT"
    ? code
    : undefined;
}

export class OAuthTimeoutError extends FetchTimeoutError {}
export class OAuthNetworkError extends TypeError {
  constructor() {
    super("Could not reach GitHits OAuth. Check your connection.");
  }
}
