import { describe, expect, it } from "bun:test";
import {
  findingAnalysisSchema,
  findingAnalysisSelection,
} from "./finding-analysis.js";

/** Fields selected directly inside `analysis { ... }`, outside nested blocks. */
function topLevel(selection: string): string {
  const body = selection.slice(selection.indexOf("{") + 1);
  let depth = 0;
  let out = "";
  for (const character of body) {
    if (character === "{") depth++;
    else if (character === "}") depth--;
    else if (depth === 0) out += character;
  }
  return out.replace(/\s+/g, " ").trim();
}

describe("findingAnalysisSelection", () => {
  it("selects claim lists and links only for the views that render them", () => {
    const compact = findingAnalysisSelection("compact");
    const verbose = findingAnalysisSelection("verbose");
    const compactJson = findingAnalysisSelection("compact-json");
    const json = findingAnalysisSelection("json");
    // Only full JSON carries the per-finding claim list and source commit link.
    expect(topLevel(json)).toBe(
      "packageVersion sourceCommitSha sourceCommitUrl conclusion reasonCode reason claims conflicts openChecks",
    );
    for (const view of [compact, verbose, compactJson]) {
      expect(topLevel(view)).not.toContain("claims");
      expect(view).not.toContain("sourceCommitUrl");
    }
    // Compact JSON drops facts every reason sentence already names.
    expect(topLevel(compactJson)).toBe(
      "conclusion reasonCode reason conflicts openChecks",
    );
    // Text renders claims from their statements, never from range or kind.
    for (const view of [compact, verbose]) {
      expect(view).toContain("statement");
      expect(view).not.toMatch(/\b(kind|versionRange)\b/);
    }
    // Compact text never prints links or check provenance.
    expect(compact).not.toMatch(/Url\b/);
    expect(compact).toMatch(/openChecks \{ code retryAt \}/);
    // Verbose text links each claim and names every source behind a check.
    for (const field of ["sourceUrl", "commitUrl", "backportUrl"])
      expect(verbose).toContain(field);
    expect(verbose).toContain(
      "openChecks { code retryAt referenceUrl linkedCommitSha sources { sourceId sourcePublisher } }",
    );
    // JSON keeps every claim and check field.
    for (const view of [compactJson, json]) {
      expect(view).toContain("kind statement versionRange");
      expect(view).toContain(
        "openChecks { code retryAt sourceId sourcePublisher referenceUrl linkedCommitSha sources { sourceId sourcePublisher } }",
      );
    }
  });
});

describe("findingAnalysisSchema", () => {
  it("accepts a compact projection and rejects a missing conclusion", () => {
    const compact = {
      packageVersion: "7.5.1",
      sourceCommitSha: null,
      conclusion: "AFFECTED",
      reasonCode: "SOURCES_AGREE",
      reason: "Package version 7.5.1 is affected.",
      conflicts: [],
      openChecks: [
        {
          code: "FIRST_RELEASE",
          retryAt: null,
          sources: [{ sourceId: "GHSA-a", sourcePublisher: "OSV" }],
        },
      ],
    };
    expect(findingAnalysisSchema.parse(compact)).toEqual(compact);
    expect(findingAnalysisSchema.parse(null)).toBeNull();
    // A version claim can cite no specific range, such as a default status.
    const defaultStatus = {
      ...compact,
      conflicts: [
        {
          decidedByClaimId: null,
          reason: "The sources disagree.",
          claims: [
            {
              id: "c",
              sourcePublisher: "CVE_LIST",
              sourceId: "CVE-1",
              origin: "PUBLISHED",
              kind: "AFFECTED_VERSIONS",
              statement:
                "The CVE record lists package version 1 as affected by default.",
              versionRange: null,
              implies: "AFFECTED",
            },
          ],
        },
      ],
    };
    expect(findingAnalysisSchema.parse(defaultStatus)).toEqual(defaultStatus);
    // The backend omits a conflict reason the finding's reason already states.
    const omittedReason = {
      ...defaultStatus,
      conflicts: [{ ...defaultStatus.conflicts[0]!, reason: null }],
    };
    expect(findingAnalysisSchema.parse(omittedReason)).toEqual(omittedReason);
    expect(
      findingAnalysisSchema.safeParse({ ...compact, conclusion: undefined })
        .success,
    ).toBe(false);
  });
});
