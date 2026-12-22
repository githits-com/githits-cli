import { describe, expect, it } from "bun:test";
import {
  AuthenticationError,
  ClientUpdateRequiredError,
  ListAccessError,
  ListBackendError,
  ListGraphQLError,
  ListNetworkError,
  MalformedListResponseError,
  TermsAcceptanceRequiredError,
} from "@githits/core-internal";
import { mapListError, withListScopeRecovery } from "./list-error-map.js";
import { InvalidListRequestError } from "./list-request.js";
import {
  InvalidArgumentError,
  InvalidPackageSpecError,
  UnsupportedRegistryError,
} from "./package-spec.js";
import { AuthRequiredError } from "./require-auth.js";

describe("mapListError", () => {
  it("preserves silent output mode on a repository-scope retry", () => {
    const mapped = withListScopeRecovery(
      mapListError(
        new ListGraphQLError(
          "Scope unavailable.",
          "SOURCE_INVENTORY_SCOPE_UNAVAILABLE",
          false,
          "https://github.com/example/repo",
          "01234567",
        ),
      ),
      "cli",
      { includeTargetProvenance: false, includeDetailedFields: false },
    );
    expect(mapped.details?.action).toBe(
      "githits list --silent -- 'github:example/repo@01234567'",
    );
  });
  it.each(["mcp", "cli"] as const)(
    "keeps paths in a pinned repository retry (%s)",
    (syntax) => {
      const mapped = withListScopeRecovery(
        mapListError(
          new ListGraphQLError(
            "Scope unavailable.",
            "SOURCE_INVENTORY_SCOPE_UNAVAILABLE",
            false,
            "https://github.com/danielgatis/rembg",
            "860b39d0",
          ),
        ),
        syntax,
        { paths: ["rembg/sessions/", "space's path/"] },
      );
      if (syntax === "mcp")
        expect(JSON.parse(mapped.details!.action!.slice(5))).toEqual({
          target: "github:danielgatis/rembg@860b39d0",
          paths: ["rembg/sessions/", "space's path/"],
        });
      else
        expect(mapped.details?.action).toBe(
          `githits list -- 'github:danielgatis/rembg@860b39d0' 'rembg/sessions/' 'space'"'"'s path/'`,
        );
      expect(mapped.message).toContain("package folder prefix");
      expect(mapped.message).toContain("Try listing the repository instead");
    },
  );
  it("maps common list, auth, update, terms, and invalid-input errors", () => {
    expect(mapListError(new TermsAcceptanceRequiredError())).toMatchObject({
      code: "TERMS_ACCEPTANCE_REQUIRED",
      retryable: false,
      details: {
        termsUrl: "https://githits.com/legal/terms-of-service/",
        acceptanceUrl: "https://app.githits.com/settings/privacy",
      },
    });
    expect(
      mapListError(
        new ClientUpdateRequiredError(undefined, undefined, "1.2.3"),
      ),
    ).toEqual({
      code: "UPDATE_REQUIRED",
      message: "Update required: Backend protocol changed",
      retryable: false,
      details: {
        currentVersion: "1.2.3",
        reason: "Backend protocol changed",
      },
    });
    expect(
      mapListError(new AuthenticationError("token rejected", "server")),
    ).toEqual({
      code: "AUTH_REQUIRED",
      message: "token rejected",
      retryable: false,
      details: { authSource: "server" },
    });
    expect(
      mapListError(new AuthRequiredError("login required", "https://mcp")),
    ).toEqual({
      code: "AUTH_REQUIRED",
      message: "login required",
      retryable: false,
      details: { authSource: "local" },
    });
    expect(mapListError(new ListAccessError("denied"))).toEqual({
      code: "ACCESS_DENIED",
      message: "denied",
      retryable: false,
    });
    expect(mapListError(new ListNetworkError("offline"))).toEqual({
      code: "NETWORK",
      message: "offline",
      retryable: true,
    });
    expect(mapListError(new MalformedListResponseError("bad shape"))).toEqual({
      code: "PROTOCOL_ERROR",
      message: "bad shape",
      retryable: false,
    });

    for (const error of [
      new InvalidListRequestError("paths", "Bad paths."),
      new InvalidArgumentError("Bad argument."),
      new InvalidPackageSpecError("Bad package spec."),
      new UnsupportedRegistryError("unknown"),
    ]) {
      expect(mapListError(error)).toMatchObject({
        code: "INVALID_ARGUMENT",
        message: error.message,
        retryable: false,
      });
    }
  });

  it.each([
    ["NOT_FOUND", "NOT_FOUND", false],
    ["INDEXING", "INDEXING", true],
    ["PACKAGE_INDEXING", "INDEXING", true],
    ["VALIDATION_ERROR", "INVALID_ARGUMENT", false],
    [
      "SOURCE_INVENTORY_SCOPE_UNAVAILABLE",
      "SOURCE_INVENTORY_SCOPE_UNAVAILABLE",
      false,
    ],
    ["LIST_UNSUPPORTED_API", "LIST_UNSUPPORTED_API", false],
    ["LIST_PAGE_TOO_LARGE", "LIST_PAGE_TOO_LARGE", false],
    ["TIMEOUT", "TIMEOUT", true],
    ["RATE_LIMITED", "RATE_LIMITED", true],
    ["INTERNAL_ERROR", "BACKEND_ERROR", false],
  ] as const)(
    "maps GraphQL code %s and honors backend retryability",
    (code, mappedCode, defaultRetryable) => {
      const defaultResult = mapListError(
        new ListGraphQLError("Backend message", code),
      );
      expect(defaultResult).toMatchObject({
        code: mappedCode,
        message:
          code === "VALIDATION_ERROR"
            ? "Backend message Correct the request and try again."
            : code === "SOURCE_INVENTORY_SCOPE_UNAVAILABLE"
              ? "GitHits could not determine which repository files belong to this package."
              : "Backend message",
        retryable: defaultRetryable,
        details: { graphqlCode: code },
      });

      const overridden = mapListError(
        new ListGraphQLError("Backend message", code, !defaultRetryable),
      );
      expect(overridden.retryable).toBe(!defaultRetryable);
    },
  );

  it("uses cursor context for validation guidance without inspecting the message", () => {
    const cursorContext = mapListError(
      new ListGraphQLError("Generic validation failure", "VALIDATION_ERROR"),
      { hasAfter: true },
    );
    expect(cursorContext).toEqual({
      code: "INVALID_ARGUMENT",
      message:
        "Generic validation failure Retry once without `after`; if validation still fails, correct the request.",
      retryable: false,
      details: { graphqlCode: "VALIDATION_ERROR" },
    });

    const noCursorContext = mapListError(
      new ListGraphQLError(
        "Cursor text does not mean after was supplied",
        "VALIDATION_ERROR",
      ),
      { hasAfter: false },
    );
    expect(noCursorContext.message).toBe(
      "Cursor text does not mean after was supplied Correct the request and try again.",
    );
    expect(noCursorContext.message).not.toContain("without `after`");
  });

  it("chooses repository URL next steps from structured facts, not message text", () => {
    const cases = [
      [
        "git.example.org is not a supported repository host.",
        "unsupported_host",
        "If the repository has a public mirror on a supported host, use the mirror's URL.\nTo request support for this host, contact support@githits.com.",
      ],
      [
        "Repository target must be a supported public URL.",
        "invalid_url",
        "Check the repository's public HTTPS clone URL.\nIf it is correct, contact support@githits.com.",
      ],
      [
        "Repository target must include a public repository root.",
        "invalid_url",
        "Check the repository's public HTTPS clone URL.\nIf it is correct, contact support@githits.com.",
      ],
    ] as const;
    for (const [message, rejection, action] of cases) {
      const mapped = mapListError(
        new ListGraphQLError(
          message,
          "VALIDATION_ERROR",
          false,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          rejection,
        ),
      );
      expect(mapped).toEqual({
        code: "INVALID_ARGUMENT",
        message,
        retryable: false,
        details: { graphqlCode: "VALIDATION_ERROR", action },
      });
    }
  });

  it("offers the exact pinned repository target only when both scope fields exist", () => {
    const repoUrl = "https://github.com/example/repo";
    const commitSha = "0123456789abcdef0123456789abcdef01234567";
    const complete = mapListError(
      new ListGraphQLError(
        "Package source scope is unavailable.",
        "SOURCE_INVENTORY_SCOPE_UNAVAILABLE",
        true,
        repoUrl,
        commitSha,
        "index-7",
        "Repository scope is broader.",
      ),
    );
    expect(complete).toEqual({
      code: "SOURCE_INVENTORY_SCOPE_UNAVAILABLE",
      message:
        "GitHits could not determine which repository files belong to this package. Try listing the repository instead; add the package folder prefix to paths if needed.",
      retryable: true,
      details: {
        graphqlCode: "SOURCE_INVENTORY_SCOPE_UNAVAILABLE",
        indexingRef: "index-7",
        hint: "Repository scope is broader.",
        repoUrl,
        commitSha,
      },
    });

    const repoOnly = mapListError(
      new ListGraphQLError(
        "Scope unavailable.",
        "SOURCE_INVENTORY_SCOPE_UNAVAILABLE",
        undefined,
        repoUrl,
      ),
    );
    expect(repoOnly.message).toBe(
      "GitHits could not determine which repository files belong to this package.",
    );
    expect(repoOnly.details).toEqual({
      graphqlCode: "SOURCE_INVENTORY_SCOPE_UNAVAILABLE",
      repoUrl,
    });

    const commitOnly = mapListError(
      new ListGraphQLError(
        "Scope unavailable.",
        "SOURCE_INVENTORY_SCOPE_UNAVAILABLE",
        undefined,
        undefined,
        commitSha,
      ),
    );
    expect(commitOnly.message).toBe(
      "GitHits could not determine which repository files belong to this package.",
    );
    expect(commitOnly.details).toEqual({
      graphqlCode: "SOURCE_INVENTORY_SCOPE_UNAVAILABLE",
      commitSha,
    });

    const emptyRecovery = mapListError(
      new ListGraphQLError(
        "Scope unavailable.",
        "SOURCE_INVENTORY_SCOPE_UNAVAILABLE",
        undefined,
        "",
        " ",
        "",
        " ",
      ),
    );
    expect(emptyRecovery.message).toBe(
      "GitHits could not determine which repository files belong to this package.",
    );
    expect(emptyRecovery.details).toEqual({
      graphqlCode: "SOURCE_INVENTORY_SCOPE_UNAVAILABLE",
    });
  });

  it("preserves GraphQL metadata for unknown codes and uses stable unknown fallbacks", () => {
    expect(
      mapListError(
        new ListGraphQLError(
          "Exact backend wording.",
          "FUTURE_LIST_CODE",
          true,
          undefined,
          undefined,
          "index-9",
          "try again later",
        ),
      ),
    ).toEqual({
      code: "BACKEND_ERROR",
      message: "Exact backend wording.",
      retryable: true,
      details: {
        graphqlCode: "FUTURE_LIST_CODE",
        indexingRef: "index-9",
        hint: "try again later",
      },
    });
    expect(mapListError(new Error("unknown exception"))).toEqual({
      code: "UNKNOWN",
      message: "unknown exception",
      retryable: false,
    });
    expect(mapListError(undefined)).toEqual({
      code: "UNKNOWN",
      message: "Unknown error",
      retryable: false,
    });
  });

  it("maps backend status and codes with the documented retry defaults", () => {
    const cases = [
      [new ListBackendError("Timed out", 504, "TIMEOUT"), "TIMEOUT", true],
      [
        new ListBackendError("Timed out", 504, "TIMEOUT", false),
        "TIMEOUT",
        false,
      ],
      [new ListBackendError("Busy", 429, "RATE_LIMITED"), "RATE_LIMITED", true],
      [
        new ListBackendError("Busy", 429, "RATE_LIMITED", false),
        "RATE_LIMITED",
        false,
      ],
      [
        new ListBackendError("Unavailable", 503, "INTERNAL_ERROR"),
        "BACKEND_ERROR",
        false,
      ],
      [
        new ListBackendError("Retry later", 503, "INTERNAL_ERROR", true),
        "BACKEND_ERROR",
        true,
      ],
    ] as const;

    for (const [error, code, retryable] of cases) {
      expect(mapListError(error)).toEqual({
        code,
        message: error.message,
        retryable,
        details: { status: error.status, graphqlCode: error.graphqlCode },
      });
    }
  });
});
