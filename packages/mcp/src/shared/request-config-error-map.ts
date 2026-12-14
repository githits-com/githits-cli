import type { MappedError } from "./mapped-error.js";

/**
 * Map the shared configuration errors without importing Node-only
 * header utilities into browser-safe tool error classifiers.
 */
export function mapRequestConfigError(error: unknown): MappedError | undefined {
  if (
    !(error instanceof Error) ||
    (error.name !== "SessionIdConfigError" &&
      error.name !== "ServiceUrlConfigError")
  )
    return undefined;
  return {
    code: "INVALID_ARGUMENT",
    message: error.message,
    retryable: false,
  };
}
