import type { PackageSecurityOverview } from "@githits/core-internal";
import { sanitizeTerminalText, wrapTerminalProse } from "./terminal-text.js";

type Checks = NonNullable<PackageSecurityOverview["corpusChecks"]>;
export type CorpusEvidence =
  | Checks
  | Record<string, { state: string; refresh?: string }>;

export function corpusEvidence(
  checks: Checks,
  compact: boolean,
): CorpusEvidence {
  if (!compact) return checks;
  return Object.fromEntries(
    checks.map(({ corpus, state, acquisitionStatus }) => [
      corpus,
      {
        state,
        ...(acquisitionStatus !== null ? { refresh: acquisitionStatus } : {}),
      },
    ]),
  );
}

const scopes: Record<string, string> = {
  OSV_PACKAGES: "OSV registry",
  CVE_LIST_PACKAGES: "CVE compatible import",
  GITHUB_PROJECT_PACKAGES: "GitHub project poll",
  OSV_REPOSITORY: "OSV repository",
  VCPKG: "vcpkg ports",
};
const states: Record<string, string> = {
  READ: "records read",
  EMPTY: "no records",
  PARTIAL: "partial",
  UNAVAILABLE: "unavailable",
  NOT_CHECKED: "not checked",
};
const refresh: Record<string, string> = {
  FAILED: "refresh failed",
  PARTIAL: "refresh partial",
  NOT_TRACKED: "untracked",
  NOT_STARTED: "no poll yet",
  RUNNING: "refresh running",
  UNAVAILABLE: "refresh history unavailable",
  SUCCEEDED: "refresh succeeded",
};
function label(labels: Record<string, string>, key: string): string {
  return sanitizeTerminalText(
    Object.hasOwn(labels, key) ? String(labels[key]) : key,
  );
}

/** A backend timestamp as the report prints times, e.g. `2026-12-23 12:00Z`. */
export function formatClock(value: string): string {
  return sanitizeTerminalText(value).replace(
    /T(\d\d:\d\d):\d\d(?:\.\d+)?Z$/,
    " $1Z",
  );
}

const compactScopes: Record<string, string> = {
  ...scopes,
  CVE_LIST_PACKAGES: "CVE",
  GITHUB_PROJECT_PACKAGES: "GitHub project",
  OSV_REPOSITORY: "OSV repo",
};
const compactStates: Record<string, string> = {
  READ: "Records",
  EMPTY: "Empty",
  PARTIAL: "Partial",
  UNAVAILABLE: "Unavailable",
  NOT_CHECKED: "Not checked",
};

function compactChecks(
  checks: NonNullable<PackageSecurityOverview["corpusChecks"]>,
): string {
  const groups = new Map<string, string[]>();
  for (const { corpus, state, acquisitionStatus } of checks) {
    const names = groups.get(state) ?? [];
    const name = label(compactScopes, corpus);
    const issue =
      acquisitionStatus && acquisitionStatus !== "SUCCEEDED"
        ? label(refresh, acquisitionStatus)
        : undefined;
    names.push(issue ? `${name} (${issue})` : name);
    groups.set(state, names);
  }
  return [...groups]
    .map(
      ([state, names]) => `${label(compactStates, state)}: ${names.join(", ")}`,
    )
    .join(" | ");
}

/** Local reads and acquisition history are independent of release matches. */
export function formatCorpusChecks(
  checks: PackageSecurityOverview["corpusChecks"],
  width: number,
  verbose: boolean,
  gaps?: PackageSecurityOverview["coverageGaps"],
): string[] {
  if (!checks?.length) return [];
  const lines = verbose
    ? checks.map(
        ({
          corpus,
          state,
          acquisitionStatus,
          lastSuccessAt,
          lastFullSuccessAt,
        }) => {
          const parts = [label(states, state)];
          if (
            acquisitionStatus &&
            !(acquisitionStatus === "SUCCEEDED" && lastSuccessAt)
          )
            parts.push(label(refresh, acquisitionStatus));
          if (corpus !== "OSV_REPOSITORY") {
            if (lastSuccessAt)
              parts.push(`success ${formatClock(lastSuccessAt)}`);
            if (corpus === "OSV_PACKAGES" && lastFullSuccessAt)
              parts.push(`full ${formatClock(lastFullSuccessAt)}`);
          }
          return `${label(scopes, corpus)}: ${parts.join(", ")}`;
        },
      )
    : [compactChecks(checks)];
  if (
    !gaps?.length &&
    checks.some(
      (check) =>
        ["FAILED", "PARTIAL", "UNAVAILABLE"].includes(
          check.acquisitionStatus ?? "",
        ) || ["PARTIAL", "NOT_CHECKED", "UNAVAILABLE"].includes(check.state),
    )
  ) {
    lines.push(
      "Check current maintainer advisories before relying on these results.",
    );
  }
  return lines.flatMap((line) => wrapTerminalProse(line, width, "  "));
}
