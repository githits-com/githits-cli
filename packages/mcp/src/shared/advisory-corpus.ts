import type { PackageSecurityOverview } from "@githits/core-internal";
import { sanitizeTerminalText, wrapTerminalProse } from "./terminal-text.js";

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

function clock(value: string): string {
  return sanitizeTerminalText(value).replace(
    /T(\d\d:\d\d):\d\d(?:\.\d+)?Z$/,
    " $1Z",
  );
}

/** Local reads and acquisition history are independent of release matches. */
export function formatCorpusChecks(
  checks: PackageSecurityOverview["corpusChecks"],
  width: number,
  gaps?: PackageSecurityOverview["coverageGaps"],
): string[] {
  if (!checks?.length) return [];
  const lines = checks.map(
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
        if (lastSuccessAt) parts.push(`success ${clock(lastSuccessAt)}`);
        if (corpus === "OSV_PACKAGES" && lastFullSuccessAt)
          parts.push(`full ${clock(lastFullSuccessAt)}`);
      }
      return `${label(scopes, corpus)}: ${parts.join(", ")}`;
    },
  );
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
