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

const plainSources: Record<string, string> = {
  OSV_PACKAGES: "OSV",
  CVE_LIST_PACKAGES: "CVE List",
  GITHUB_PROJECT_PACKAGES: "GitHub project advisories",
  OSV_REPOSITORY: "OSV repository data",
  VCPKG: "vcpkg ports",
};
const plainStates: Record<string, string> = {
  READ: "records found in",
  EMPTY: "no records in",
  PARTIAL: "only partly read:",
  UNAVAILABLE: "unavailable:",
  NOT_CHECKED: "not checked:",
};
const plainReasons: Record<string, string> = {
  FAILED: "last update failed",
  PARTIAL: "last update incomplete",
  NOT_TRACKED: "project not tracked",
  NOT_STARTED: "not fetched yet",
  RUNNING: "update in progress",
  UNAVAILABLE: "update status unknown",
};

/** One sentence: which sources have records, which have none, which are missing. */
function compactChecks(checks: Checks): string {
  const groups = new Map<string, string[]>();
  for (const { corpus, state, acquisitionStatus } of checks) {
    const names = groups.get(state) ?? [];
    const name = label(plainSources, corpus);
    names.push(
      acquisitionStatus && acquisitionStatus !== "SUCCEEDED"
        ? `${name} (${label(plainReasons, acquisitionStatus)})`
        : name,
    );
    groups.set(state, names);
  }
  // Found, none, then what was not read, whatever order the sources have.
  const order = Object.keys(plainStates);
  const rank = (state: string): number =>
    order.includes(state) ? order.indexOf(state) : order.length;
  const parts = [...groups]
    .sort(([a], [b]) => rank(a) - rank(b))
    .map(([state, names]) => {
      const last = names.pop();
      const joined = names.length
        ? `${names.join(", ")} ${state === "EMPTY" ? "or" : "and"} ${last}`
        : last;
      return Object.hasOwn(plainStates, state)
        ? `${plainStates[state]} ${joined}`
        : `${sanitizeTerminalText(state)}: ${joined}`;
    });
  return `Advisory sources: ${parts.join("; ")}.`;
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
