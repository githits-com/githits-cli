import { describe, expect, it } from "bun:test";
import { formatCorpusChecks } from "./advisory-corpus.js";

const check = (
  corpus: string,
  state: string,
  acquisitionStatus: string | null = "SUCCEEDED",
) => ({
  corpus,
  state,
  acquisitionStatus,
  lastSuccessAt: null,
  lastFullSuccessAt: null,
});

const sentence = (...checks: ReturnType<typeof check>[]) =>
  formatCorpusChecks(checks as never, 400, false)[0];

describe("advisory sources sentence", () => {
  it("states what was found, what has nothing, and what was not checked", () => {
    expect(
      sentence(
        check("GITHUB_PROJECT_PACKAGES", "NOT_CHECKED", "NOT_TRACKED"),
        check("OSV_REPOSITORY", "NOT_CHECKED", null),
        check("CVE_LIST_PACKAGES", "EMPTY"),
        check("OSV_PACKAGES", "READ"),
      ),
    ).toBe(
      "Advisory sources: records found in OSV; no records in CVE List; not checked: GitHub project advisories (project not tracked) and OSV repository data.",
    );
  });

  it("joins several sources in one state", () => {
    expect(
      sentence(
        check("OSV_PACKAGES", "EMPTY"),
        check("CVE_LIST_PACKAGES", "EMPTY", "FAILED"),
        check("GITHUB_PROJECT_PACKAGES", "EMPTY"),
      ),
    ).toBe(
      "Advisory sources: no records in OSV, CVE List (last update failed) or GitHub project advisories.",
    );
  });

  it("prints a source, state or reason it does not know", () => {
    expect(
      sentence(
        check("NEW_SOURCE", "DEFERRED", "THROTTLED"),
        check("OSV_PACKAGES", "READ"),
      ),
    ).toBe(
      "Advisory sources: records found in OSV; DEFERRED: NEW_SOURCE (THROTTLED).",
    );
  });
});
