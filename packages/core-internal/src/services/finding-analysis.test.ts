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
    // Compact text names claims but never prints links or check provenance.
    expect(compact).not.toMatch(/Url\b/);
    expect(compact).toMatch(/openChecks \{ code retryAt \}/);
    expect(compact).not.toContain("kind decidedByClaimId");
    // Verbose text links each claim and check.
    for (const field of ["sourceUrl", "commitUrl", "backportUrl"])
      expect(verbose).toContain(field);
    expect(verbose).toMatch(/openChecks \{[^}]*referenceUrl linkedCommitSha/);
    expect(json).toMatch(
      /openChecks \{ code retryAt sourceId sourcePublisher referenceUrl linkedCommitSha \}/,
    );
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
      openChecks: [{ code: "FIRST_RELEASE", retryAt: null }],
    };
    expect(findingAnalysisSchema.parse(compact)).toEqual(compact);
    expect(findingAnalysisSchema.parse(null)).toBeNull();
    expect(
      findingAnalysisSchema.safeParse({ ...compact, conclusion: undefined })
        .success,
    ).toBe(false);
  });
});
