import type { ListFileIntent, ListParams } from "@githits/core-internal";
import {
  DEFAULT_WAIT_TIMEOUT_MS,
  MAX_GREP_LIST_WAIT_TIMEOUT_MS,
} from "./code-navigation-defaults.js";
import { InvalidArgumentError } from "./package-spec.js";

const MAX_PATHS = 1000;
const MAX_PATH_BYTES = 2048;
const MAX_SOURCE_FILTER_VALUES = 64;
const MIN_LIMIT = 1;
const MAX_LIMIT = 500;
const MIN_WAIT_TIMEOUT_MS = 0;

const LIST_FILE_INTENTS = [
  "PRODUCTION",
  "TEST",
  "BENCHMARK",
  "EXAMPLE",
  "GENERATED",
  "FIXTURE",
  "BUILD",
  "VENDOR",
] as const satisfies readonly ListFileIntent[];

export type ListRequestField =
  | "target"
  | "paths"
  | "fileTypes"
  | "languages"
  | "intents"
  | "limit"
  | "waitTimeoutMs"
  | "after"
  | "recursive"
  | "includeDetailedFields";

/** A caller-input error raised while normalizing a unified list request. */
export class InvalidListRequestError extends InvalidArgumentError {
  constructor(
    public readonly field: ListRequestField,
    message: string,
  ) {
    super(message);
    this.name = "InvalidListRequestError";
  }
}

export interface ListRequestInput {
  target: string;
  paths?: readonly string[];
  recursive?: boolean;
  fileTypes?: readonly string[];
  languages?: readonly string[];
  intents?: readonly string[];
  limit?: number;
  after?: string;
  waitTimeoutMs?: number;
  includeDetailedFields: boolean;
  includeTargetProvenance?: boolean;
}

/**
 * Validate raw CLI or MCP list fields and normalize them into core parameters.
 * Targets, source path selectors, and nonblank cursors retain their exact input
 * text. Site selectors accept one leading slash before the backend-relative
 * path; page size remains backend-owned while preparation uses the shared default.
 */
export function buildListParams(input: ListRequestInput): ListParams {
  if (typeof input.target !== "string" || input.target.trim().length === 0) {
    throw invalid("target", "`target` is required.");
  }
  if (hasLoneSurrogate(input.target)) {
    throw invalid("target", "`target` must contain valid Unicode.");
  }
  if (typeof input.includeDetailedFields !== "boolean") {
    throw invalid(
      "includeDetailedFields",
      "`includeDetailedFields` must be a boolean.",
    );
  }

  const isSiteTarget = input.target.trim().startsWith("site:");
  const paths = normalizePaths(input.paths, isSiteTarget);
  const fileTypes = normalizeStringList(input.fileTypes, "fileTypes");
  const languages = normalizeStringList(input.languages, "languages");
  const intents = normalizeIntents(input.intents);
  const limit = normalizeInteger(input.limit, "limit", MIN_LIMIT, MAX_LIMIT);
  const waitTimeoutMs = normalizeInteger(
    input.waitTimeoutMs,
    "waitTimeoutMs",
    MIN_WAIT_TIMEOUT_MS,
    MAX_GREP_LIST_WAIT_TIMEOUT_MS,
  );
  const after = normalizeAfter(input.after);

  if (
    isSiteTarget &&
    (fileTypes.length > 0 || languages.length > 0 || intents.length > 0)
  ) {
    const field =
      fileTypes.length > 0
        ? "fileTypes"
        : languages.length > 0
          ? "languages"
          : "intents";
    throw invalid(field, `${field} cannot be used with a site target.`);
  }

  return {
    target: input.target,
    ...(paths.length > 0 ? { paths } : {}),
    ...(input.recursive !== undefined ? { recursive: input.recursive } : {}),
    ...(fileTypes.length > 0 ? { fileTypes } : {}),
    ...(languages.length > 0 ? { languages } : {}),
    ...(intents.length > 0 ? { intents } : {}),
    ...(limit !== undefined ? { limit } : {}),
    ...(after !== undefined ? { after } : {}),
    waitTimeoutMs: waitTimeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS,
    includeDetailedFields: input.includeDetailedFields,
    ...(input.includeTargetProvenance !== undefined
      ? { includeTargetProvenance: input.includeTargetProvenance }
      : {}),
    includeReadActions: input.includeDetailedFields || isSiteTarget,
  };
}

function normalizePaths(
  paths: readonly string[] | undefined,
  isSiteTarget: boolean,
): string[] {
  if (paths === undefined || paths.length === 0) return [];
  if (paths.length > MAX_PATHS) {
    throw invalid("paths", `paths may contain at most ${MAX_PATHS} entries.`);
  }

  const normalized: string[] = [];
  for (const path of paths) {
    if (path.trim().length === 0) {
      throw invalid("paths", "`paths` entries cannot be blank.");
    }
    if (hasLoneSurrogate(path)) {
      throw invalid("paths", "`paths` entries must contain valid Unicode.");
    }
    if (Buffer.byteLength(path, "utf8") > MAX_PATH_BYTES) {
      throw invalid(
        "paths",
        `paths entries must be at most ${MAX_PATH_BYTES} UTF-8 bytes.`,
      );
    }
    normalized.push(
      isSiteTarget && path.startsWith("/") ? path.slice(1) : path,
    );
  }
  if (isSiteTarget && normalized.includes("")) {
    if (normalized.length > 1) {
      throw invalid("paths", "`/` cannot be combined with other site paths.");
    }
    return [];
  }
  return normalized;
}

function normalizeStringList(
  values: readonly string[] | undefined,
  field: "fileTypes" | "languages",
): string[] {
  if (values === undefined || values.length === 0) return [];
  if (values.length > MAX_SOURCE_FILTER_VALUES) {
    throw invalid(
      field,
      `${field} may contain at most ${MAX_SOURCE_FILTER_VALUES} entries.`,
    );
  }

  return values.map((value) => {
    if (hasLoneSurrogate(value)) {
      throw invalid(field, `${field} entries must contain valid Unicode.`);
    }
    const trimmed = value.trim();
    if (trimmed.length === 0) {
      throw invalid(field, `${field} entries cannot be blank.`);
    }
    return trimmed.toLowerCase();
  });
}

function normalizeIntents(
  values: readonly string[] | undefined,
): ListFileIntent[] {
  if (values === undefined || values.length === 0) return [];
  if (values.length > MAX_SOURCE_FILTER_VALUES) {
    throw invalid(
      "intents",
      `intents may contain at most ${MAX_SOURCE_FILTER_VALUES} entries.`,
    );
  }

  return values.map((value) => {
    if (hasLoneSurrogate(value)) {
      throw invalid("intents", "`intents` entries must contain valid Unicode.");
    }
    const trimmed = value.trim();
    const intent = uppercaseAscii(trimmed);
    if (!LIST_FILE_INTENTS.some((known) => known === intent)) {
      throw invalid(
        "intents",
        "`intents` entries must be PRODUCTION, TEST, BENCHMARK, EXAMPLE, GENERATED, FIXTURE, BUILD, or VENDOR.",
      );
    }
    return intent as ListFileIntent;
  });
}

function normalizeAfter(after: string | undefined): string | undefined {
  if (after === undefined || after.trim().length === 0) return undefined;
  if (hasLoneSurrogate(after)) {
    throw invalid("after", "`after` must contain valid Unicode.");
  }
  return after;
}

function normalizeInteger(
  value: number | undefined,
  field: "limit" | "waitTimeoutMs",
  minimum: number,
  maximum: number,
): number | undefined {
  if (value === undefined) return undefined;
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw invalid(
      field,
      `${field} must be an integer from ${minimum} to ${maximum}.`,
    );
  }
  return value;
}

function uppercaseAscii(value: string): string {
  return value.replace(/[a-z]/g, (letter) =>
    String.fromCharCode(letter.charCodeAt(0) - 32),
  );
}

function hasLoneSurrogate(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) {
      const nextCodeUnit = value.charCodeAt(index + 1);
      if (!(nextCodeUnit >= 0xdc00 && nextCodeUnit <= 0xdfff)) return true;
      index += 1;
    } else if (codeUnit >= 0xdc00 && codeUnit <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function invalid(
  field: ListRequestField,
  message: string,
): InvalidListRequestError {
  return new InvalidListRequestError(field, message);
}
