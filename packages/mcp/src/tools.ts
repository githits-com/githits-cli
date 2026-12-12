import {
  ApiRateLimitError as CoreApiRateLimitError,
  AuthenticationError as CoreAuthenticationError,
  FetchTimeoutError as CoreFetchTimeoutError,
  GitHitsRequestTimeoutError as CoreGitHitsRequestTimeoutError,
  ProviderReauthenticationRequiredError as CoreProviderReauthenticationRequiredError,
  TermsAcceptanceRequiredError as CoreTermsAcceptanceRequiredError,
} from "@githits/core-internal/browser";

interface AuthenticationErrorInstance extends Error {
  readonly source: "local" | "server";
}

interface AuthenticationErrorConstructor {
  new (
    message?: string,
    source?: "local" | "server",
  ): AuthenticationErrorInstance;
}

interface ApiRateLimitErrorInstance extends Error {
  readonly status: 429;
  readonly retryAfterSeconds: number | undefined;
}

interface ApiRateLimitErrorConstructor {
  new (message?: string, retryAfterSeconds?: number): ApiRateLimitErrorInstance;
}

interface FetchTimeoutErrorInstance extends Error {
  readonly timeoutMs: number;
}

interface FetchTimeoutErrorConstructor {
  new (
    timeoutMs: number,
    options?: { cause?: unknown },
  ): FetchTimeoutErrorInstance;
}

interface TermsAcceptanceRequiredErrorInstance extends Error {
  readonly code: "TERMS_ACCEPTANCE_REQUIRED";
  readonly termsUrl: string;
  readonly acceptanceUrl: string;
}

interface ProviderReauthenticationRequiredErrorInstance extends Error {
  readonly code: "REAUTH_REQUIRED";
  readonly reauthUrl: string | undefined;
}

interface ProviderReauthenticationRequiredErrorConstructor {
  new (reauthUrl?: string): ProviderReauthenticationRequiredErrorInstance;
}

/** Sign-in recovery required before the caller retries their request. */
export const ProviderReauthenticationRequiredError: ProviderReauthenticationRequiredErrorConstructor =
  CoreProviderReauthenticationRequiredError;

interface TermsAcceptanceRequiredErrorConstructor {
  new (remediation?: {
    termsUrl?: string;
    acceptanceUrl?: string;
  }): TermsAcceptanceRequiredErrorInstance;
}

/** Authentication failure raised by a GitHits service. */
export const AuthenticationError: AuthenticationErrorConstructor =
  CoreAuthenticationError;
/** Rate-limit failure raised by a GitHits service. */
export const ApiRateLimitError: ApiRateLimitErrorConstructor =
  CoreApiRateLimitError;
/** Request deadline failure raised by a GitHits service. */
export const FetchTimeoutError: FetchTimeoutErrorConstructor =
  CoreFetchTimeoutError;
/** A submitted example may be saved even though its deadline elapsed. */
export const GitHitsRequestTimeoutError: new (
  timeoutMs: number,
  cause: unknown,
  appUrl: string,
) => FetchTimeoutErrorInstance & { readonly appUrl: string } =
  CoreGitHitsRequestTimeoutError;
/** Terms gate raised by a GitHits service. */
export const TermsAcceptanceRequiredError: TermsAcceptanceRequiredErrorConstructor =
  CoreTermsAcceptanceRequiredError;

export {
  type CallableTool,
  type CallableToolExecutionOptions,
  type CallableToolInputSchema,
  toCallableTool,
} from "./tools/callable.js";
export {
  createGetExampleTool,
  type GetExampleInput,
  type GetExampleRequestOptions,
  type GetExampleSearchParams,
  type GetExampleService,
} from "./tools/get-example.js";
export {
  createResearchTool,
  type ResearchMcpArgs,
} from "./tools/research.js";
export {
  createResolveTargetTool,
  type ResolveTargetMcpArgs,
} from "./tools/resolve-target.js";
export type { CompleteToolAnnotations, ToolResult } from "./tools/types.js";
