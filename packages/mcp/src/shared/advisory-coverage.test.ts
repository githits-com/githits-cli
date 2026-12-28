import { describe, expect, it } from "bun:test";
import {
  advisoryGapMessage,
  affectedOutcome,
  componentCheckLines,
  formatCompactCoverage,
  formatComponentCoverage,
  formatCoverageGaps,
  formatReportChecks,
  formatVerboseCoverage,
  mentionsAdvisoryId,
  placeComponentChecks,
  placeListedChecks,
  undecidedCoverageGaps,
  undecidedStatement,
  undecidedStatementLines,
  verboseRetryNote,
  wrapCoverageLines,
} from "./advisory-coverage.js";
import { detailedOrigins } from "./distribution-origin.js";
import { wrapTerminalProse } from "./terminal-text.js";

/** Backend messages and next steps for the reasons that once had generic wording. */
const reasons = [
  {
    reason: "diverged_git_fix_boundary",
    message:
      "A Git scope for CVE-2024-25062 remains unresolved. The advisory supplies a release range, but it does not settle all recorded Git boundaries. GitHits needs release evidence that accounts for those boundaries.",
    nextStep:
      "Check the publisher's affected releases or confirm whether an equivalent fix reached this Git path.",
  },
  {
    reason: "invalid_range",
    message:
      "CVE-2024-25062 — GitHits could not evaluate the advisory's affected range.",
    nextStep: "Check the publisher's release ranges.",
    shown: "GitHits could not evaluate the advisory's affected range.",
  },
  {
    reason: "exact_publisher_unproved",
    message:
      "GitHits could not verify all GitHub publishers declared for this package and release.",
    nextStep: "Retry after the repository identity is available.",
  },
  {
    reason: "publisher_coverage_limited",
    message:
      "Microsoft's vcpkg advisory feed covers selected known port findings. The exact port and related upstream findings shown use the available evidence.",
    nextStep:
      "For a port-level conclusion on other upstream findings, consult the port maintainer or verify the component and patches in the requested recipe.",
  },
  {
    reason: "missing_recipe_source",
    message: "The exact port recipe has no verified upstream source commit.",
    nextStep: "Check the recipe's declared source.",
  },
  {
    reason: "source_unavailable",
    message:
      "GitHits could not read the CVE product evidence. Upgrades above the reviewed ceiling remain unverified.",
    nextStep: "Retry the package check.",
  },
  {
    reason: "related_component_unproved",
    message:
      "An advisory affects the upstream commit. The evidence does not establish that the affected component is included in this package release.",
    nextStep:
      "Check for a maintainer advisory naming the package, or compare the affected component with the files and patches included in this release.",
  },
];

describe("compact coverage gaps", () => {
  describe("undecided advisory count", () => {
    const single = (advisoryId: string) => ({
      reason: "fixture_single",
      advisoryId,
      message: "Fixture single message.",
      nextStep: "Fixture action.",
    });
    const group = {
      reason: "fixture_group",
      advisoryId: null,
      advisoryCount: 3,
      advisoryIds: ["CVE-2030-1", "CVE-2030-2", "CVE-2030-3"],
      message: "Fixture group message.",
      nextStep: "Fixture action.",
    };
    const reportWide = {
      reason: "fixture_report",
      message: "Fixture report message.",
      nextStep: "Fixture action.",
    };

    it.each([true, false])(
      "counts each advisory of single and grouped rows once (lookup=%s)",
      (lookup) => {
        // CVE-2030-3 is in both rows; the report check names no advisory.
        const lines = formatCoverageGaps(
          [single("CVE-2030-3"), single("CVE-2030-4"), group, reportWide],
          lookup,
        );
        expect(lines).toEqual([
          "4 undecided advisories",
          "  Fixture group message. Fixture action.",
          "  IDs: CVE-2030-1, CVE-2030-2, CVE-2030-3",
          "  Fixture single message. Fixture action.",
          "  IDs: CVE-2030-3, CVE-2030-4",
          "Fixture report message. Fixture action.",
        ]);
      },
    );

    it("leaves confirmed advisories of a group out", () => {
      const lines = formatCoverageGaps([
        { ...group, undecidedAdvisoryIds: ["CVE-2030-2"] },
      ]);
      expect(lines[0]).toBe("1 undecided advisory");
    });

    it("gives no number when a group's IDs were not selected", () => {
      const { advisoryIds: _ids, ...counted } = group;
      expect(formatCoverageGaps([single("CVE-2030-3"), counted])[0]).toBe(
        "Undecided advisories",
      );
      expect(formatCoverageGaps([counted, reportWide])).toEqual([
        "Fixture group message. Fixture action.",
        "Fixture report message. Fixture action.",
      ]);
    });
  });

  it.each(
    reasons.flatMap((gap) => [
      [gap.reason, "CVE-2024-25062", gap] as const,
      [gap.reason, undefined, gap] as const,
    ]),
  )("states the backend reason for %s (advisory %s)", (_reason, id, gap) => {
    const text = formatCoverageGaps([
      {
        reason: gap.reason,
        message: gap.message,
        nextStep: gap.nextStep,
        ...(id ? { advisoryId: id } : {}),
      },
    ]).join(" ");
    const reason = id && gap.shown ? gap.shown : gap.message;
    expect(text).toContain(`${reason} ${gap.nextStep}`);
  });

  const diverged = (
    advisoryId: string,
    message: string,
    nextStep = "Check the publisher's affected releases.",
  ) => ({
    reason: "diverged_git_fix_boundary",
    advisoryId,
    message,
    nextStep,
  });

  it("prints a message that names its advisory verbatim, ungrouped", () => {
    const lines = formatCoverageGaps(
      ["CVE-1", "CVE-2"].map((id) =>
        diverged(
          id,
          `A Git scope for ${id} remains unresolved. Needs evidence.`,
        ),
      ),
      true,
    );
    expect(lines).toEqual([
      "2 undecided advisories",
      "  A Git scope for CVE-1 remains unresolved. Needs evidence. Check the publisher's affected releases.",
      "  Details: githits vulns CVE-1",
      "  A Git scope for CVE-2 remains unresolved. Needs evidence. Check the publisher's affected releases.",
      "  Details: githits vulns CVE-2",
    ]);
  });

  it("labels MCP guidance only with IDs it does not already name", () => {
    const step = "Check the publisher's affected releases.";
    const mcp = (gaps: ReturnType<typeof diverged>[]): string[] =>
      formatCoverageGaps(gaps, false).slice(1);
    // The message names its advisory, so a label would repeat it.
    expect(
      mcp([
        diverged(
          "CVE-2020-14212",
          "A Git scope for CVE-2020-14212 remains unresolved.",
        ),
      ]),
    ).toEqual([`  A Git scope for CVE-2020-14212 remains unresolved. ${step}`]);
    // A longer ID that merely contains the advisory ID does not name it.
    expect(
      mcp([
        diverged(
          "CVE-2024-1000",
          "A Git scope for CVE-2024-10001 remains unresolved.",
        ),
      ]),
    ).toEqual([
      `  CVE-2024-1000: A Git scope for CVE-2024-10001 remains unresolved. ${step}`,
    ]);
    // A group lists its IDs on a row of their own.
    const shared = "The fix for CVE-1 is on another path.";
    expect(mcp([diverged("CVE-1", shared), diverged("CVE-2", shared)])).toEqual(
      [`  ${shared} ${step}`, "  IDs: CVE-1, CVE-2"],
    );
    const both = "CVE-1 and CVE-2 share a fix on another path.";
    expect(mcp([diverged("CVE-1", both), diverged("CVE-2", both)])).toEqual([
      `  ${both} ${step}`,
      "  IDs: CVE-1, CVE-2",
    ]);
    // The CLI never labels guidance; one advisory gets a lookup row.
    expect(
      formatCoverageGaps(
        [diverged("CVE-1", "The fix is on another path.")],
        true,
      ).slice(1),
    ).toEqual([
      `  The fix is on another path. ${step}`,
      "  Details: githits vulns CVE-1",
    ]);
  });

  it("keeps different causes under one reason code separate", () => {
    const lines = formatCoverageGaps(
      [
        diverged("CVE-1", "The fix is on another path."),
        diverged("CVE-2", "The tag is unproved."),
      ],
      false,
    );
    expect(lines.slice(1)).toEqual([
      "  CVE-1: The fix is on another path. Check the publisher's affected releases.",
      "  CVE-2: The tag is unproved. Check the publisher's affected releases.",
    ]);
  });

  it("groups gaps whose message and next step match after whitespace", () => {
    const lines = formatCoverageGaps(
      [
        diverged("CVE-1", "Needs  release\nevidence."),
        diverged("CVE-2", "Needs release evidence."),
        diverged("CVE-3", "Needs release evidence.", "Check the fix history."),
      ],
      false,
    );
    expect(lines.slice(1)).toEqual([
      "  Needs release evidence. Check the publisher's affected releases.",
      "  IDs: CVE-1, CVE-2",
      "  CVE-3: Needs release evidence. Check the fix history.",
    ]);
  });

  it.each([true, false])(
    "states guidance several share once and an advisory's own check apart (lookup=%s)",
    (lookup) => {
      const shared = "The component is not proved to ship.";
      const step = "Check the publisher's affected releases.";
      const gaps = [
        diverged("CVE-3", "The range is unusable."),
        ...["CVE-3", "CVE-1", "CVE-2"].map((id) => diverged(id, shared)),
      ];
      const lines = [
        "3 undecided advisories",
        `  ${shared} ${step}`,
        "  IDs: CVE-1, CVE-2, CVE-3",
        ...(lookup
          ? [
              `  The range is unusable. ${step}`,
              "  Details: githits vulns CVE-3",
            ]
          : [`  CVE-3: The range is unusable. ${step}`]),
      ];
      expect(formatCoverageGaps(gaps, lookup)).toEqual(lines);
      expect(formatCoverageGaps(gaps.toReversed(), lookup)).toEqual(lines);
    },
  );

  it("states one advisory's reasons with a shared next step once", () => {
    const [text] = formatCoverageGaps([
      {
        reason: "invalid_range",
        advisoryId: "CVE-1",
        message: "CVE-1 — The range is invalid.",
        nextStep: "Check the publisher's releases.",
      },
      {
        reason: "related_component_unproved",
        advisoryId: "CVE-1",
        message: "The component is not proved to ship.",
        nextStep: "Check the publisher's releases.",
      },
    ]).slice(1);
    expect(text).toBe(
      "  CVE-1: The range is invalid. The component is not proved to ship. Check the publisher's releases.",
    );
  });
});

describe("advisory naming", () => {
  const id = "CVE-2024-1000";
  it.each([
    ["The range is invalid.", false],
    [`${id} — The range is invalid.`, true],
    [`The range for ${id}.`, true],
    ["CVE-2024-10001 — The range is invalid.", false],
    [`X${id} and ${id}_b.`, false],
    [`CVE-2024-10001 and ${id} differ.`, true],
    [`${id}\u{1D7D9} — The range is invalid.`, false],
    [`\u{1D7D9}${id} — The range is invalid.`, false],
    [`\u{1F600}${id} — The range is invalid.`, true],
    [`${id}\u0345 — The range is invalid.`, false],
  ])(
    "names the advisory beside %p unless it is already named",
    (message, named) => {
      expect(mentionsAdvisoryId(message, id)).toBe(named);
      const gap = {
        reason: "invalid_range",
        advisoryId: id,
        message,
        nextStep: "Check it.",
      };
      expect(advisoryGapMessage(gap)).toBe(
        named ? message : `${id} — ${message}`,
      );
      const [heading, line] = formatVerboseCoverage([gap], [], "mcp");
      expect(heading).toBe("1 undecided advisory");
      // Grouping leaves out a leading ID, so the label names it again.
      const reason = message.startsWith(`${id} — `)
        ? message.slice(id.length + 3)
        : message;
      expect(line).toBe(
        `  ${mentionsAdvisoryId(reason, id) ? "" : `${id}: `}${reason} Check it.`,
      );
    },
  );
});

it("treats an empty advisory ID as absent", () => {
  const gap = {
    reason: "invalid_range",
    advisoryId: "",
    message: "The range is invalid.",
    nextStep: "Check it.",
  };
  expect(advisoryGapMessage(gap)).toBe("The range is invalid.");
  expect(formatVerboseCoverage([gap], [], "cli")).toEqual([
    "The range is invalid. Check it.",
  ]);
});

const ids = (from: number, count: number): string[] =>
  Array.from({ length: count }, (_, at) => `CVE-2030-${from + at}`);
const fixStep = "Check whether this release contains the fix.";
const listStep = "Check which releases the publisher lists as affected.";
const reason = (
  summary: string,
  nextStep: string,
  advisoryIds: string[],
  progress = "STOPPED",
) => ({
  reasonCode: "bundled_git_scope_unresolved",
  summary,
  nextStep,
  progress,
  advisoryCount: advisoryIds.length,
  advisoryIds,
});
/**
 * Synthetic shape: reasons share a code with different summaries, one
 * advisory has two causes, and next steps interleave.
 */
const libfoo = {
  component: "libfoo",
  componentVersion: "2.1.0",
  platform: "manylinux_2_28_x86_64",
  unresolvedAdvisoryCount: 6,
  continuingAdvisoryCount: 0,
  reasons: [
    reason("The fix is on another branch.", fixStep, ids(1001, 3)),
    reason("The last affected commit is on another branch.", listStep, [
      "CVE-2030-1003",
      "CVE-2030-1004",
    ]),
    reason("The range names one commit.", fixStep, ["CVE-2030-1005"]),
    reason("GitHits does not support the Git host.", listStep, [
      "CVE-2030-1006",
    ]),
  ],
};
const libbar = {
  ...libfoo,
  component: "libbar",
  componentVersion: "1.0.4",
  unresolvedAdvisoryCount: 1,
  reasons: [reason("The range is unusable.", listStep, ["CVE-2030-2001"])],
};
const libfooGroupGap = {
  reason: "bundled_git_scope_unresolved",
  message: "3 libfoo advisories (CVE-2030-1001 +2 more). Branches diverge.",
  nextStep: fixStep,
  progress: "STOPPED",
  component: "libfoo",
  componentVersion: "2.1.0",
  platform: "manylinux_2_28_x86_64",
  advisoryCount: 3,
  advisoryIds: ids(1001, 3),
};
const libfooRemainderGap = {
  reason: "additional_advisory_gaps",
  message: "9 more advisories have incomplete checks for libfoo 2.1.0.",
  nextStep: listStep,
  progress: "STOPPED",
  component: "libfoo",
  componentVersion: "2.1.0",
  platform: "manylinux_2_28_x86_64",
  advisoryCount: 9,
  advisoryIds: ids(1001, 9),
};
const libbarGap = {
  reason: "diverged_git_fix_boundary",
  message: "A Git scope for CVE-2030-2001 remains unresolved.",
  nextStep: "Confirm the fix reached this Git path.",
  progress: "STOPPED",
  component: "libbar",
  componentVersion: "1.0.4",
  platform: "manylinux_2_28_x86_64",
  advisoryId: "CVE-2030-2001",
  advisoryIds: ["CVE-2030-2001"],
};
const componentGaps = [libfooGroupGap, libfooRemainderGap, libbarGap];
const releaseGap = {
  reason: "release_ref_not_found",
  message: "GitHits could not match this release to a public source ref.",
  nextStep: "Check the publisher's source declaration.",
  progress: "STOPPED",
};
const jrubyGap = {
  reason: "publisher_condition",
  message: "The publisher limits the affected versions to JRuby.",
  nextStep: "Check whether you run JRuby.",
  progress: "STOPPED",
  advisoryId: "GHSA-qwq9-89rg-ww72",
};
const componentArchiveGap = {
  reason: "archive_unreadable",
  message: "GitHits could not read the libfoo archive.",
  nextStep: "Retry later.",
  progress: "STOPPED",
  component: "libfoo",
};
/** A grouped package gap that no component row lists. */
const packageGroupGap = {
  reason: "disputed_release",
  message: "120 advisories dispute this release.",
  nextStep: "Check the publisher's release notes.",
  progress: "STOPPED",
  advisoryCount: 120,
  advisoryIds: ids(3001, 120),
};

const libfooCli = [
  "  libfoo 2.1.0: 6 advisories, some with several reasons",
  `    ${fixStep}`,
  "      3: The fix is on another branch.",
  "        IDs: CVE-2030-1001, CVE-2030-1002, CVE-2030-1003",
  "      1: The range names one commit.",
  "        IDs: CVE-2030-1005",
  `    ${listStep}`,
  "      2: The last affected commit is on another branch.",
  "        IDs: CVE-2030-1003, CVE-2030-1004",
  "      1: GitHits does not support the Git host.",
  "        IDs: CVE-2030-1006",
];

describe("bundled component rows", () => {
  it("replaces component-scoped advisory gaps with one count per component", () => {
    const lines = formatCompactCoverage(
      [...componentGaps, releaseGap, jrubyGap, componentArchiveGap],
      [libfoo, libbar],
      "cli",
    );
    const text = lines.join("\n");
    for (const gap of componentGaps) expect(text).not.toContain(gap.message);
    // Package advisories, report-wide gaps and component gaps without an
    // advisory stay.
    expect(text).toContain(releaseGap.message);
    expect(text).toContain(jrubyGap.message);
    expect(text).toContain("Details: githits vulns GHSA-qwq9-89rg-ww72");
    expect(text).toContain(componentArchiveGap.message);
    expect(text).not.toContain("Sample:");
    // Counts, reasons and IDs are in verbose text.
    for (const { summary, nextStep, advisoryIds } of [
      ...libfoo.reasons,
      ...libbar.reasons,
    ])
      for (const part of [summary, nextStep, ...advisoryIds])
        expect(text).not.toContain(part);
  });

  it("groups reasons by next step, never by reason code, in first-appearance order", () => {
    const lines = formatComponentCoverage([libfoo]);
    // All four reasons share one code, yet each keeps its own summary.
    expect(lines.filter((line) => /^ {6}\d+: /.test(line))).toHaveLength(4);
    expect(lines.filter((line) => line.trim() === fixStep)).toHaveLength(1);
    expect(lines.indexOf(`    ${fixStep}`)).toBeLessThan(
      lines.indexOf(`    ${listStep}`),
    );
  });

  it("lists an advisory under each of its reasons and never sums reason counts", () => {
    const text = formatComponentCoverage([libfoo]).join("\n");
    expect(text.match(/CVE-2030-1003\b/g)).toHaveLength(2);
    expect(text).toContain("libfoo 2.1.0: 6 advisories");
    // 3+2+1+1 reasons, 3+9 gaps.
    expect(text).not.toMatch(/\b(7|12|13)\b/);
  });

  it("counts each advisory once, the same from a row's own IDs as from its reasons", () => {
    // Compact text selects the row's IDs and no reasons.
    const { reasons, ...row } = libfoo;
    const compact = {
      ...row,
      reasons: [],
      advisoryIds: [...new Set(reasons.flatMap((r) => r.advisoryIds))],
    };
    for (const rows of [[compact], [libfoo], [compact, libfoo]])
      expect(undecidedStatement(rows)).toBe(
        "GitHits could not determine whether 6 bundled advisories apply.",
      );
  });

  it("leaves out advisories already affected or listed, also per platform", () => {
    const row = (platform: string, ids: string[], continuing = 0) => ({
      ...libbar,
      platform,
      reasons: [],
      advisoryIds: ids,
      unresolvedAdvisoryCount: ids.length,
      continuingAdvisoryCount: continuing,
    });
    // CVE-1 affects one platform and is undecided on the other.
    const rows = [row("a", ["CVE-1", "CVE-2", "CVE-3"]), row("b", ["CVE-3"])];
    const confirmed = ["CVE-1", "CVE-9"];
    expect(undecidedStatement(rows, { confirmed })).toBe(
      "GitHits could not determine whether 2 more bundled advisories apply: 2 on a; 1 on b.",
    );
    // Whether or not a row holds the listed advisory, it is not counted twice.
    for (const listed of [["CVE-2"], ["CVE-2", "CVE-8"]])
      expect(undecidedStatement(rows, { confirmed, listed })).toBe(
        "GitHits could not determine whether 1 other bundled advisory applies.",
      );
    expect(undecidedStatement(rows, { confirmed, listed: ["CVE-8"] })).toBe(
      "GitHits could not determine whether 2 other bundled advisories apply: 2 on a; 1 on b.",
    );
    expect(undecidedStatement(rows, { confirmed, verbose: true })).toEndWith(
      "1 on b. 1 of the affected advisories is also undecided for another component, version or platform.",
    );
    const all = ["CVE-1", "CVE-2", "CVE-3"];
    expect(undecidedStatement(rows, { confirmed: all })).toBeUndefined();
    expect(undecidedStatement(rows, { confirmed: all, verbose: true })).toBe(
      "3 of the affected advisories are also undecided for another component, version or platform.",
    );
    // The backend's count of a row can include the one left out.
    expect(undecidedStatement([row("a", all, 3)], { confirmed })).toContain(
      "whether 2 more bundled advisories apply (some still being",
    );
  });

  it("says more only when every confirmed advisory is known", () => {
    const more = (confirmed: string[], unknownConfirmed = false) =>
      undecidedStatement([libbar], { confirmed, unknownConfirmed });
    const [id = ""] = libbar.reasons.flatMap((row) => row.advisoryIds);
    expect(more(["CVE-2030-9999"])).toContain(
      "whether 1 more bundled advisory applies.",
    );
    // A confirmed advisory the view did not select could be the same one.
    expect(more(["CVE-2030-9999"], true)).toContain(
      "whether 1 bundled advisory applies.",
    );
    // Confirmed in one component and undecided in another.
    expect(more(["CVE-2030-9999", id])).toBeUndefined();
    expect(more([])).toContain("whether 1 bundled advisory applies.");
  });

  it("counts what is still being checked, unless rows share advisories", () => {
    const pending = { ...libfoo, continuingAdvisoryCount: 2 };
    const other = { ...libbar, continuingAdvisoryCount: 1 };
    const mac = { ...pending, platform: "macosx_11_0_arm64" };
    expect(undecidedStatement([pending, libbar])).toEndWith(
      "apply (2 still being checked; read again later).",
    );
    expect(undecidedStatement([pending, other])).toContain(
      "(3 still being checked;",
    );
    expect(undecidedStatement([pending, mac])).toContain(
      "(some still being checked;",
    );
    // Every advisory still being checked is listed above the statement.
    const listed = libbar.reasons.flatMap((reason) => reason.advisoryIds);
    expect(undecidedStatement([libfoo, other], { listed })).toBe(
      "GitHits could not determine whether 6 other bundled advisories apply.",
    );
  });

  it("follows the statement with the call for reasons and IDs", () => {
    const lines = (progress: string, surface: "cli" | "mcp") =>
      undecidedStatementLines(
        "Statement.",
        "CALL",
        [{ ...libbarGap, progress }],
        surface,
      );
    expect(lines("STOPPED", "cli")).toEqual({
      sentence: "Statement.",
      command: "Reasons and IDs: CALL",
    });
    expect(lines("REQUEST_AGAIN", "mcp").sentence).toBe(
      "Statement. Some checks can be requested again; verbose=true shows when.",
    );
    expect(undecidedStatementLines(undefined, "CALL", [], "cli")).toEqual({});
  });

  it("keeps the call for reasons when every undecided advisory is listed", () => {
    const lines = (progress: string, listed: "all" | "some") =>
      undecidedStatementLines(
        undefined,
        "CALL",
        [{ ...libbarGap, progress }],
        "cli",
        listed,
      );
    expect(lines("STOPPED", "all")).toEqual({
      sentence: undefined,
      command: "Reasons: CALL",
    });
    expect(lines("STOPPED", "some").command).toBe("Reasons and IDs: CALL");
    expect(lines("REQUEST_AGAIN", "all").sentence).toBe(
      "Some checks can be requested again; --verbose shows when.",
    );
  });

  it("folds identical platforms into one row and names them where the report has several", () => {
    const mac = { ...libbar, platform: "macosx_11_0_arm64" };
    const heads = (rows: Parameters<typeof formatComponentCoverage>[0]) =>
      formatComponentCoverage(rows).filter((line) => /^ {2}\S/.test(line));
    expect(heads([libfoo, libbar])).toEqual([
      "  libfoo 2.1.0: 6 advisories, some with several reasons",
      "  libbar 1.0.4: 1 advisory",
    ]);
    const named =
      "  libfoo 2.1.0 (manylinux_2_28_x86_64): 6 advisories, some with several reasons";
    expect(heads([libfoo, libbar, mac])).toEqual([
      named,
      "  libbar 1.0.4 (manylinux_2_28_x86_64, macosx_11_0_arm64): 1 advisory",
    ]);
    // Another reason is another result.
    const [reason] = mac.reasons;
    expect(
      heads([
        libfoo,
        libbar,
        { ...mac, reasons: [{ ...reason!, summary: "Another cause." }] },
      ]),
    ).toEqual([
      named,
      "  libbar 1.0.4 (manylinux_2_28_x86_64): 1 advisory",
      "  libbar 1.0.4 (macosx_11_0_arm64): 1 advisory",
    ]);
  });

  it("verbose text groups every reason and ID", () => {
    expect(formatComponentCoverage([libfoo])).toEqual([
      "GitHits could not determine whether 6 bundled advisories apply.",
      ...libfooCli,
    ]);
  });

  it("never lists a row without unresolved advisories as unresolved", () => {
    const origin = {
      evidenceKind: "VERIFIED_BUILD",
      distribution: "almalinux",
      stream: "almalinux:8",
      packageName: "libbaz",
      release: "1.2-3.el8",
      architecture: "x86_64",
      memberPaths: ["pkg.libs/libbaz.so"],
    };
    const settled = {
      ...libbar,
      component: "libbaz",
      unresolvedAdvisoryCount: 0,
      reasons: [],
      distributionOrigins: [origin],
      memberCount: 2,
      uncheckedVendorPatchMemberCount: 1,
    };
    const bare = { ...settled, component: "libqux", memberCount: 1 };
    const checked = {
      ...bare,
      distributionOrigins: undefined,
      uncheckedVendorPatchMemberCount: 0,
    };
    for (const surface of ["cli", "mcp"] as const) {
      expect(formatCompactCoverage([], [settled, checked], surface)).toEqual(
        [],
      );
      expect(formatCompactCoverage([], [libbar, settled], surface)).toEqual(
        formatCompactCoverage([], [libbar], surface),
      );
    }
    // Verbose text keeps the row's facts, apart from the unresolved rows.
    const facts = [
      "Bundled components without undecided advisories",
      "  libbaz 1.0.4",
      "    Verified distribution build: almalinux:8 libbaz 1.2-3.el8 (x86_64)",
      "      File: pkg.libs/libbaz.so",
      "    Vendor patches not checked for libbaz 1.0.4 (1 of 2 files).",
    ];
    expect(formatComponentCoverage([settled, checked])).toEqual(facts);
    expect(formatComponentCoverage([settled, libfoo])).toEqual([
      "GitHits could not determine whether 6 bundled advisories apply.",
      ...libfooCli,
      ...facts,
    ]);
    // An origin a group or gap already lists is not repeated.
    expect(
      formatComponentCoverage([settled], {
        gapOrigins: detailedOrigins([settled]),
      }),
    ).toEqual([facts[0]!, facts[1]!, facts[4]!]);
    // Unresolved IDs of such a component still stand on their own.
    expect(
      formatComponentCoverage([settled], {
        unlisted: [{ component: "libbaz", ids: ["CVE-2030-3001"] }],
      }).slice(1),
    ).toEqual([
      "  libbaz: 1 advisory without a per-advisory check",
      "    IDs: CVE-2030-3001",
      ...facts,
    ]);
  });

  it("marks a continuing reason and states counts, never a time", () => {
    const continuing = {
      ...libfoo,
      continuingAdvisoryCount: 2,
      reasons: [
        reason(
          "The fix is on another branch.",
          fixStep,
          ids(1001, 2),
          "CONTINUING",
        ),
        reason(
          "The range is unusable.",
          listStep,
          ids(1003, 1),
          "REQUEST_AGAIN",
        ),
        reason("The host is unsupported.", listStep, ids(1004, 1), "PAUSED"),
      ],
    };
    const verbose = formatComponentCoverage([continuing]);
    expect(verbose[1]).toBe(
      "  libfoo 2.1.0: 6 advisories, 2 still being checked",
    );
    expect(verbose).toContain(
      "      2, still being checked: The fix is on another branch.",
    );
    // REQUEST_AGAIN and unknown add nothing; each gap has its own time.
    expect(verbose).toContain("      1: The range is unusable.");
    expect(verbose).toContain("      1: The host is unsupported.");
    expect(verbose.join("\n")).not.toContain("requested again");
  });

  it("names every ID of a grouped gap no row lists, or keeps the gap's text without them", () => {
    const cli = formatCompactCoverage([packageGroupGap], [], "cli");
    expect(cli).toEqual([
      "120 undecided advisories",
      "  120 advisories dispute this release. Check the publisher's release notes.",
      `  IDs: ${ids(3001, 120).join(", ")}`,
    ]);
    const mcp = formatCompactCoverage([packageGroupGap], [], "mcp");
    expect(mcp[2]).toBe(`  IDs: ${ids(3001, 120).join(", ")}`);
    // A report-wide check has no IDs and keeps its current text.
    const reportWide = { ...packageGroupGap, advisoryIds: undefined };
    expect(formatCompactCoverage([reportWide], [], "cli")).toEqual([
      "120 advisories dispute this release. Check the publisher's release notes.",
    ]);
    // Verbose output names them too, except where a component row does.
    expect(formatVerboseCoverage([packageGroupGap], [], "cli").at(-1)).toBe(
      `  IDs: ${ids(3001, 120).join(", ")}`,
    );
    expect(formatVerboseCoverage([libfooGroupGap], [libfoo], "cli")).toEqual(
      [],
    );
    // Without a matching row the component gap names its own IDs.
    expect(formatVerboseCoverage([libfooGroupGap], [], "cli").at(-1)).toBe(
      `  IDs: ${ids(1001, 3).join(", ")}`,
    );
  });

  it("wraps 100 IDs as a list, wraps summaries under a hanging indent and keeps the follow-up call whole", () => {
    const wide = {
      ...libbar,
      unresolvedAdvisoryCount: 100,
      reasons: [
        reason(
          "The advisory's fix commits are on another branch, and it gives no affected release range.",
          listStep,
          ids(4001, 100),
        ),
      ],
    };
    const wrap = (lines: string[]) =>
      lines.flatMap((line) =>
        wrapCoverageLines(line, (part, hang) =>
          wrapTerminalProse(part, 60, hang),
        ),
      );
    // After the statement, which takes two lines here.
    const lines = wrap(formatComponentCoverage([wide])).slice(1);
    expect(lines.slice(3, 5)).toEqual([
      "      100: The advisory's fix commits are on another branch,",
      "        and it gives no affected release range.",
    ]);
    const list = lines.slice(5);
    expect(list.length).toBeGreaterThan(1);
    expect(list.every((line) => /^ {8}\S/.test(line))).toBe(true);
    expect(list.every((line) => line.length <= 60)).toBe(true);
    expect(list.map((line) => line.trim()).join(" ")).toBe(
      `IDs: ${ids(4001, 100).join(", ")}`,
    );
    const call = `githits pkg vulns 'npm:${"long-name-".repeat(8)}@1.0.0' --verbose`;
    expect(
      wrap([
        undecidedStatementLines("Statement.", call, [], "cli").command ?? "",
      ]).at(-1),
    ).toBe(`Reasons and IDs: ${call}`);
  });

  it("keeps each replaced gap's own progress and time in verbose text", () => {
    const gaps = [
      {
        ...libfooGroupGap,
        progress: "CONTINUING",
        retryAt: "2026-12-24T10:00:00Z",
      },
      {
        ...libbarGap,
        progress: "REQUEST_AGAIN",
        retryAt: "2026-12-25T08:00:00Z",
      },
    ];
    const lines = formatComponentCoverage([libfoo, libbar], { gaps });
    expect(formatVerboseCoverage(gaps, [libfoo, libbar], "cli")).toEqual([]);
    expect(lines.filter((line) => line.includes("Also"))).toEqual([
      `        Also (still being checked, read again after 2026-12-24T10:00:00Z): 3 libfoo advisories (CVE-2030-1001 +2 more). Branches diverge. ${libfooGroupGap.nextStep}`,
      `        Also (request again after 2026-12-25T08:00:00Z): A Git scope for CVE-2030-2001 remains unresolved. ${libbarGap.nextStep}`,
    ]);
  });
});

describe("undecided gap IDs", () => {
  const undecided = <T extends object>(
    gap: T,
    undecidedAdvisoryIds: string[] | null,
  ) => ({ ...gap, undecidedAdvisoryIds });

  it("names the backend's undecided IDs, not every ID of the gap", () => {
    // A compact view selects only the undecided IDs.
    const { advisoryIds: _all, ...compact } = packageGroupGap;
    const gap = undecided(compact, ["CVE-2030-3119", "CVE-2030-3120"]);
    expect(formatCompactCoverage([gap], [], "cli")).toEqual([
      "2 undecided advisories",
      "  120 advisories dispute this release. Check the publisher's release notes.",
      "  IDs: CVE-2030-3119, CVE-2030-3120",
    ]);
    expect(formatCompactCoverage([gap], [], "mcp")).toEqual([
      "2 undecided advisories",
      "  120 advisories dispute this release. Check the publisher's release notes.",
      "  IDs: CVE-2030-3119, CVE-2030-3120",
    ]);
    // Verbose also has every ID, for bundled rows, and still names the undecided.
    const verbose = undecided(packageGroupGap, [
      "CVE-2030-3119",
      "CVE-2030-3120",
    ]);
    expect(formatVerboseCoverage([verbose], [], "mcp").at(-1)).toBe(
      "  IDs: CVE-2030-3119, CVE-2030-3120",
    );
  });

  it("drops a gap with nothing undecided and keeps report-wide checks", () => {
    const confirmed = undecided(packageGroupGap, []);
    const single = undecided(jrubyGap, []);
    const reportWide = undecided(releaseGap, null);
    const open = undecided(jrubyGap, [jrubyGap.advisoryId]);
    expect(
      undecidedCoverageGaps([confirmed, single, reportWide, open]),
    ).toEqual([reportWide, open]);
    expect(formatCompactCoverage([reportWide], [], "cli")).toEqual([
      `${releaseGap.message} ${releaseGap.nextStep}`,
    ]);
  });

  it("keeps every gap and its IDs from a backend without the field", () => {
    expect(undecidedCoverageGaps([packageGroupGap, releaseGap])).toEqual([
      packageGroupGap,
      releaseGap,
    ]);
    expect(formatVerboseCoverage([packageGroupGap], [], "cli").at(-1)).toBe(
      `  IDs: ${ids(3001, 120).join(", ")}`,
    );
    // Compact views select no ID list, so the gap keeps its message alone.
    const { advisoryIds: _all, ...compact } = packageGroupGap;
    expect(formatCompactCoverage([compact], [], "cli")).toEqual([
      `${packageGroupGap.message} ${packageGroupGap.nextStep}`,
    ]);
  });

  it("names a component gap's undecided IDs only without a matching row", () => {
    const linux = undecided(libfooGroupGap, ids(1001, 2));
    // Same component, other platform: no row matches.
    const mac = { ...linux, platform: "macosx_11_0_arm64" };
    for (const surface of ["cli", "mcp"] as const) {
      const lines = formatCompactCoverage([linux, mac], [libfoo], surface);
      expect(lines.filter((line) => line.includes(mac.message))).toHaveLength(
        1,
      );
      expect(lines[2]).toBe("  IDs: CVE-2030-1001, CVE-2030-1002");
    }
    // The row lists the matching gap's advisories; verbose does not repeat them.
    expect(formatVerboseCoverage([linux], [libfoo], "cli")).toEqual([]);
  });
});

describe("check progress", () => {
  const gap = {
    reason: "source_unavailable",
    message: "GitHits could not read the source.",
    nextStep: "Check the source.",
    retryAt: "2026-12-24T10:00:00Z",
  };

  it.each([
    [
      "CONTINUING",
      "GitHits could not read the source. Check the source. Read again after 2026-12-24 10:00 UTC.",
      "Read again after 2026-12-24T10:00:00Z.",
    ],
    [
      "REQUEST_AGAIN",
      "GitHits could not read the source. Check the source. Request again after 2026-12-24 10:00 UTC.",
      "Request again after 2026-12-24T10:00:00Z.",
    ],
    [
      "STOPPED",
      "GitHits could not read the source. Check the source.",
      undefined,
    ],
    // An unknown value is STOPPED.
    [
      "PAUSED",
      "GitHits could not read the source. Check the source.",
      undefined,
    ],
  ])("reads %s before the retry time", (progress, compact, verbose) => {
    expect(formatCoverageGaps([{ ...gap, progress }])).toEqual([compact]);
    expect(formatVerboseCoverage([{ ...gap, progress }], [], "cli")).toEqual([
      ["GitHits could not read the source. Check the source.", verbose]
        .filter(Boolean)
        .join(" "),
    ]);
    expect(verboseRetryNote({ ...gap, progress })).toBe(verbose ?? "");
  });

  it("words a missing time by state", () => {
    const { retryAt: _retryAt, nextStep: _nextStep, ...untimed } = gap;
    expect(verboseRetryNote({ ...untimed, progress: "CONTINUING" })).toBe(
      "GitHits is still checking; read again later.",
    );
    expect(verboseRetryNote({ ...untimed, progress: "REQUEST_AGAIN" })).toBe(
      "Request again to continue this check.",
    );
  });

  it("does not repeat that a check continues when the next step says so", () => {
    const running = {
      ...gap,
      progress: "CONTINUING",
      nextStep:
        "The check continues automatically. Read the report again later.",
      retryAt: null,
    };
    const text = `${running.message} ${running.nextStep}`;
    expect(formatCoverageGaps([running])).toEqual([text]);
    expect(verboseRetryNote(running)).toBe("");
    expect(
      formatCoverageGaps([{ ...running, retryAt: "2026-12-24T10:00:00Z" }]),
    ).toEqual([`${text} Read again after 2026-12-24 10:00 UTC.`]);
  });

  it("leaves an untimed new request to the backend's next step", () => {
    // Production lxml 5.3.0.
    const archive = {
      reason: "artifact_schedule_failed",
      message:
        "GitHits could not schedule the selected archive for inspection.",
      nextStep: "Retry the exact release to schedule the archive check.",
      retryAt: null,
      progress: "REQUEST_AGAIN",
    };
    const text = `${archive.message} ${archive.nextStep}`;
    expect(formatCoverageGaps([archive])).toEqual([text]);
    expect(formatVerboseCoverage([archive], [], "cli")).toEqual([text]);
    expect(verboseRetryNote(archive)).toBe("");
    // Without a next step the note is the only recovery advice.
    expect(formatCoverageGaps([{ ...archive, nextStep: "" }])).toEqual([
      `${archive.message} Request again to continue this check.`,
    ]);
    // A known time is new information, so it stays.
    expect(
      formatCoverageGaps([{ ...archive, retryAt: "2026-12-24T10:00:00Z" }]),
    ).toEqual([`${text} Request again after 2026-12-24 10:00 UTC.`]);
  });

  it("keeps the scheduled retry when the view selected no progress", () => {
    expect(formatCoverageGaps([gap])).toEqual([
      "GitHits could not read the source. Check the source (retry after 2026-12-24 10:00 UTC).",
    ]);
    expect(verboseRetryNote(gap)).toBe(
      "Scheduled retry: 2026-12-24T10:00:00Z.",
    );
  });
});

it("keeps a component check's origin details wherever it stands in verbose text", () => {
  const gap = {
    check: "shipped_components",
    reason: "fixture",
    component: "libbar",
    message: "Fixture message.",
    nextStep: "Fixture action.",
    distributionOrigins: [
      {
        evidenceKind: "DECLARED_SBOM",
        distribution: "centos",
        packageName: "libbar",
        release: "1.0-1.el7",
        declarationPath: "demo.dist-info/sboms/a.json",
      },
    ],
  };
  const lines = formatReportChecks([gap], true);
  expect(lines[0]).toBe("Incomplete checks for bundled components");
  expect(lines[1]).toBe("  libbar: Fixture message. Fixture action.");
  expect(lines).toContain("    Declared in: demo.dist-info/sboms/a.json");
  expect(formatReportChecks([gap], false)).toEqual(lines.slice(0, 2));

  const placed = componentCheckLines([gap], true);
  expect(placed[0]).toBe(
    "    Check incomplete: Fixture message. Fixture action.",
  );
  expect(placed).toContain("      Declared in: demo.dist-info/sboms/a.json");
  expect(componentCheckLines([gap], false)).toEqual(placed.slice(0, 1));
});

describe("bundled outcome", () => {
  const row = (component: string, advisoryIds: string[]) => ({
    ...libfoo,
    component,
    unresolvedAdvisoryCount: advisoryIds.length,
    reasons: [
      {
        summary: "Fixture summary.",
        nextStep: "Fixture action.",
        progress: "STOPPED",
        advisoryCount: advisoryIds.length,
        advisoryIds,
      },
    ],
  });
  const outcome = (
    direct: number | undefined,
    bundledIds: string[],
    rows: ReturnType<typeof row>[] = [],
    spreads: { directSpread?: string; bundledSpread?: string } = {},
  ) =>
    affectedOutcome({
      direct: direct ?? 0,
      directChecked: direct !== undefined,
      bundledIds,
      undecided: undecidedStatement(rows),
      ...spreads,
    });

  it("counts each part once with its severities and never adds the parts", () => {
    // CVE-2030-2 is in two groups. Undecided advisories follow the findings.
    expect(
      outcome(
        1,
        ["CVE-2030-1", "CVE-2030-2", "CVE-2030-2"],
        [row("liba", ["CVE-2030-3"])],
        { directSpread: "1 high", bundledSpread: "1 critical, 1 low" },
      ),
    ).toBe(
      "1 advisory affects the package itself (1 high); 2 affect bundled components (1 critical, 1 low).",
    );
  });

  it("says nothing about the package itself without its count", () => {
    expect(outcome(0, ["CVE-2030-1"])).toBe(
      "1 advisory affects bundled components; none are known to affect the package itself.",
    );
    expect(outcome(undefined, ["CVE-2030-1"])).toBe(
      "1 advisory affects bundled components.",
    );
    expect(outcome(undefined, [], [row("liba", ["CVE-2030-3"])])).toBe(
      "GitHits could not determine whether 1 bundled advisory applies.",
    );
  });

  it("qualifies a clean result with what could not be determined", () => {
    expect(
      outcome(
        0,
        [],
        [
          row("liba", ["CVE-2030-2", "CVE-2030-3"]),
          row("libb", ["CVE-2030-2"]),
        ],
      ),
    ).toBe(
      "No advisories are confirmed to affect this version; GitHits could not determine whether 2 bundled advisories apply.",
    );
  });

  it("names the version, not the package itself, without bundled components", () => {
    const text = "3 advisories affect this version (3 high).";
    const spread = { directSpread: "3 high" };
    expect(outcome(3, [], [], spread)).toBe(text);
    expect(outcome(3, [], [row("liba", [])], spread)).toBe(text);
    expect(outcome(1, [])).toBe("1 advisory affects this version.");
    expect(outcome(0, [])).toBeUndefined();
  });
});

describe("checks that name no advisory", () => {
  const check = {
    reason: "distribution_fix_unresolved",
    message: "GitHits has no fix record for this build.",
    nextStep: "Check the distribution advisories.",
    progress: "STOPPED",
    component: "libfoo",
    componentVersion: "2.1.0",
    platform: "manylinux_2_28_x86_64",
  };
  const at = (component: string, platform = check.platform) => ({
    component,
    componentVersion: "2.1.0",
    platform,
  });
  const text = `${check.message} ${check.nextStep}`;

  it("go with the component's entry, or to verbose text when it is only counted", () => {
    const placed = (
      gap: object,
      rows = [libfoo],
      groups = [at("libfoo"), at("libfoo", "win_amd64")],
    ) =>
      [true, false].map((verbose) => {
        const { undecided, affected, rest } = placeComponentChecks(
          [{ ...check, ...gap }],
          rows,
          groups,
          verbose,
        );
        return [undecided.length, affected.length, rest.length];
      });
    // Verbose text lists the undecided rows; compact text only the groups.
    const both = [
      [1, 0, 0],
      [0, 1, 0],
    ];
    expect(placed({})).toEqual(both);
    expect(placed({ component: "LibFoo" })).toEqual(both);
    // A missing platform matches any of the version.
    expect(placed({ platform: null })).toEqual(both);
    // Counted, but not listed as affected.
    expect(placed({}, [libfoo], [])).toEqual([
      [1, 0, 0],
      [1, 0, 0],
    ]);
    const affected = [
      [0, 1, 0],
      [0, 1, 0],
    ];
    // Another platform or version is another entry.
    expect(placed({ platform: "win_amd64" })).toEqual(affected);
    // A row with nothing undecided is no entry.
    expect(placed({}, [{ ...libfoo, unresolvedAdvisoryCount: 0 }])).toEqual(
      affected,
    );
    const rest = [
      [0, 0, 1],
      [0, 0, 1],
    ];
    expect(placed({ componentVersion: "9" })).toEqual(rest);
    // Only the backend knows which version a check without one is about.
    expect(placed({ componentVersion: null })).toEqual(rest);
    expect(placed({}, [], [])).toEqual(rest);
    expect(placed({ component: null })).toEqual(rest);
  });

  it("print once, verbatim, under the row in verbose text", () => {
    const twin = { ...libfoo, platform: "win_amd64" };
    const untied = { ...check, platform: null };
    const lines = formatComponentCoverage([libfoo, twin], {
      gaps: [untied, untied],
    });
    expect(lines[2]).toBe(`    Check incomplete: ${text}`);
    expect(lines.filter((line) => line.includes(text))).toHaveLength(1);
  });

  it("name a component the report shows nowhere, apart from release checks", () => {
    for (const verbose of [false, true])
      expect(formatReportChecks([releaseGap, check], verbose)).toEqual([
        "Incomplete checks for bundled components",
        `  libfoo 2.1.0 (manylinux_2_28_x86_64): ${text}`,
        "",
        "Incomplete checks for this release",
        `  ${releaseGap.message} ${releaseGap.nextStep}`,
      ]);
    // Each keeps the platform it gives.
    expect(
      formatReportChecks([check, { ...check, platform: "win_amd64" }], false),
    ).toEqual([
      "Incomplete checks for bundled components",
      `  libfoo 2.1.0 (manylinux_2_28_x86_64): ${text}`,
      `  libfoo 2.1.0 (win_amd64): ${text}`,
    ]);
  });
});

describe("placeListedChecks", () => {
  const gap = (message: string, ids: string | string[]) => ({
    check: "advisory_sources",
    reason: "fixture",
    message,
    nextStep: "Act.",
    ...(typeof ids === "string"
      ? { advisoryId: ids }
      : { advisoryCount: ids.length, undecidedAdvisoryIds: ids }),
  });

  it("puts a check under its listed advisory, by any name, and keeps the rest", () => {
    const other = gap("Two.", "CVE-2");
    expect(
      placeListedChecks([gap("One.", "GHSA-1"), other], [["CVE-1", "GHSA-1"]]),
    ).toEqual({ shared: [], reasons: ["One. Act."], rest: [other] });
    // A bundled advisory is never the listed one.
    const bundled = { ...gap("Three.", "CVE-1"), component: "libfoo" };
    expect(placeListedChecks([bundled], [["CVE-1"]])).toEqual({
      shared: [],
      reasons: [undefined],
      rest: [bundled],
    });
  });

  it("states guidance several share once with their IDs and narrows a group to unlisted IDs", () => {
    const group = gap("Many.", ["CVE-1", "CVE-2", "CVE-9"]);
    const listed = [["CVE-1"], ["CVE-2"], ["CVE-3"]];
    expect(placeListedChecks([group, gap("Own.", "CVE-3")], listed)).toEqual({
      shared: [{ guidance: "Many. Act.", ids: ["CVE-1", "CVE-2"] }],
      reasons: [undefined, undefined, "Own. Act."],
      rest: [{ ...group, undecidedAdvisoryIds: ["CVE-9"] }],
    });
    // The list itself names the advisories of guidance about all of them.
    expect(placeListedChecks([group], listed.slice(0, 2)).shared).toEqual([
      { guidance: "Many. Act.", ids: [] },
    ]);
  });

  it("states every repeated guidance once, widest first, and keeps the unique ones", () => {
    const listed = ["CVE-1", "CVE-2", "CVE-3", "CVE-4", "CVE-5", "CVE-6"].map(
      (id) => [id, `GHSA-${id}`],
    );
    const gaps = [
      gap("Pair.", "CVE-4"),
      gap("Pair.", "GHSA-CVE-5"),
      gap("Many.", ["CVE-1", "CVE-2", "CVE-3"]),
      gap("Own.", "CVE-5"),
    ];
    expect(placeListedChecks(gaps, listed)).toEqual({
      shared: [
        { guidance: "Many. Act.", ids: ["CVE-1", "CVE-2", "CVE-3"] },
        { guidance: "Pair. Act.", ids: ["CVE-4", "CVE-5"] },
      ],
      reasons: [
        undefined,
        undefined,
        undefined,
        undefined,
        "Own. Act.",
        undefined,
      ],
      rest: [],
    });
    // Checks about the same advisories share one entry.
    expect(
      placeListedChecks(
        [gap("One.", ["CVE-1", "CVE-2"]), gap("Two.", ["CVE-1", "CVE-2"])],
        listed,
      ).shared,
    ).toEqual([{ guidance: "One. Two. Act.", ids: ["CVE-1", "CVE-2"] }]);
  });
});

describe("gaps a component row states", () => {
  const origin = {
    evidenceKind: "VERIFIED_BUILD",
    distribution: "centos",
    stream: "centos:7",
    packageName: "krb5-libs",
    release: "1.15.1-50.el7",
    architecture: "x86_64",
  } as never;
  const row = {
    component: "krb5",
    componentVersion: "1.15.1",
    platform: "linux_x86_64",
    unresolvedAdvisoryCount: 2,
    continuingAdvisoryCount: 0,
    distributionOrigins: [origin],
    reasons: [
      {
        summary:
          "The distribution publishes a fix at 1.15.1-51.el7_9 (https://example.test/RHSA-1).",
        nextStep: "Upgrade to a rebuilt wheel.",
        progress: "STOPPED",
        advisoryCount: 2,
        advisoryIds: ["CVE-2030-1", "CVE-2030-2"],
      },
    ],
  };
  // Each sentence is in the row, word for word.
  const gap = {
    reason: "another_check",
    component: "krb5",
    componentVersion: "1.15.1",
    platform: "linux_x86_64",
    message:
      "The distribution publishes a fix at 1.15.1-51.el7_9 (https://example.test/RHSA-1).",
    nextStep: "Upgrade to a rebuilt wheel.",
    progress: "STOPPED",
    advisoryCount: 2,
    advisoryIds: ["CVE-2030-1", "CVE-2030-2"],
    distributionOrigins: [origin],
  };
  const lines = (gaps: object[], rows: object[] = [row]): string[] => [
    ...formatComponentCoverage(rows as never, { gaps: gaps as never }),
    ...formatVerboseCoverage(gaps as never, rows as never, "cli"),
  ];
  /** What the gap adds to the text of the row alone. */
  const added = (change: object = {}): string => {
    const alone = lines([]);
    return lines([{ ...gap, ...change }])
      .filter((line) => !alone.includes(line))
      .join("\n");
  };

  it("leaves out a gap whose every sentence is in the row", () => {
    expect(added()).toBe("");
  });

  it("keeps a next step that differs only by an added clause", () => {
    const nextStep =
      "Upgrade to a rebuilt wheel or confirm whether an equivalent fix reached this Git path.";
    expect(added({ nextStep })).toBe(`        Also: ${nextStep}`);
  });

  it("keeps a sentence whose link differs from the row's by a final period", () => {
    // The period can belong to the link, so only the same text is a match.
    const notice = "Distribution notice: https://example.test/notice";
    const [reason] = row.reasons;
    const also = (summary: string, message: string) =>
      lines(
        [{ ...gap, message }],
        [{ ...row, reasons: [{ ...reason!, summary }] }],
      ).filter((line) => line.includes("Also: "));
    expect(also(notice, notice)).toEqual([]);
    expect(also(notice, `${notice}.`)).toEqual([`        Also: ${notice}.`]);
    expect(also(`${notice}.`, notice)).toEqual([`        Also: ${notice}`]);
  });

  it("prints only the sentences the row lacks, under their reason", () => {
    const message = `${gap.message} GitHits needs that release to verify this fix.`;
    expect(added({ message })).toBe(
      "        Also: GitHits needs that release to verify this fix.",
    );
    const text = lines([{ ...gap, message }]);
    const at = text.findIndex((line) => line.includes("Also: "));
    expect(text[at - 1]).toBe("        IDs: CVE-2030-1, CVE-2030-2");
  });

  // Known limitation: text is compared by sentence, and an abbreviation looks
  // like the end of one, so "Contact Prof." counts as stated and the message
  // loses its start. No recorded backend text has an abbreviation before more
  // text. The fix is to compare whole fields once the backend sends check text
  // without IDs and with only added facts (docs/plans/open-backlog.md).
  it("cuts a message at an abbreviation (known limitation)", () => {
    const [reason] = row.reasons;
    expect(
      lines(
        [{ ...gap, message: "Contact Prof. Adams about the fix." }],
        [
          {
            ...row,
            reasons: [
              { ...reason!, summary: "Contact Prof. Brown about the build." },
            ],
          },
        ],
      ),
    ).toEqual([
      "GitHits could not determine whether 2 bundled advisories apply.",
      "  krb5 1.15.1: 2 advisories",
      "    Verified distribution build: centos:7 krb5-libs 1.15.1-50.el7 (x86_64)",
      "    Upgrade to a rebuilt wheel.",
      "      2: Contact Prof. Brown about the build.",
      "        IDs: CVE-2030-1, CVE-2030-2",
      "        Also: Adams about the fix.",
    ]);
  });

  it.each([
    [
      "advisory",
      { advisoryIds: ["CVE-2030-1", "CVE-2030-9"] },
      `  ${gap.message} ${gap.nextStep}\n  IDs: CVE-2030-1, CVE-2030-9`,
    ],
    [
      "count without IDs",
      { advisoryIds: undefined },
      `${gap.message} ${gap.nextStep}`,
    ],
    [
      "retry time",
      { progress: "REQUEST_AGAIN", retryAt: "2030-01-02T03:04:05Z" },
      `Also (request again after 2030-01-02T03:04:05Z): ${gap.message} ${gap.nextStep}`,
    ],
    [
      "progress",
      { progress: "CONTINUING", nextStep: "The check continues." },
      `Also (still being checked): ${gap.message} The check continues.`,
    ],
    [
      "fixed release",
      { message: "A fix is at 1.15.1-55.el7_9." },
      "Also: A fix is at 1.15.1-55.el7_9.",
    ],
    [
      "source URL",
      { nextStep: "See https://example.test/errata." },
      "Also: See https://example.test/errata.",
    ],
    [
      "origin",
      {
        distributionOrigins: [
          { ...(origin as object), sourcePackage: "krb5-src" },
        ],
      },
      "krb5-src",
    ],
    [
      "platform",
      { platform: "linux_aarch64" },
      `  ${gap.message} ${gap.nextStep}`,
    ],
  ])("keeps a gap that alone has a fact: %s", (_fact, change, expected) => {
    expect(added(change)).toContain(expected);
  });

  it("keeps a running check whose words only a stopped reason has", () => {
    const [stopped] = row.reasons;
    const reasons = [
      { ...stopped!, summary: "The fix boundary is unknown.", nextStep: "" },
      {
        ...stopped!,
        summary: "The source checkout is pending.",
        nextStep: "Read again later.",
        progress: "CONTINUING",
      },
    ];
    const mixed = { ...row, continuingAdvisoryCount: 2, reasons };
    const running = {
      ...gap,
      message: "The fix boundary is unknown.",
      nextStep: "Read again later.",
      progress: "CONTINUING",
    };
    // It is under a reason that has its advisories, which says nothing of its
    // progress.
    expect(lines([running], [mixed])).toEqual([
      "GitHits could not determine whether 2 bundled advisories apply (2 still being checked; read again later).",
      "  krb5 1.15.1: 2 advisories, 2 still being checked, some with several reasons",
      "    Verified distribution build: centos:7 krb5-libs 1.15.1-50.el7 (x86_64)",
      "      2: The fix boundary is unknown.",
      "        IDs: CVE-2030-1, CVE-2030-2",
      "        Also (still being checked): The fix boundary is unknown.",
      "    Read again later.",
      "      2, still being checked: The source checkout is pending.",
      "        IDs: CVE-2030-1, CVE-2030-2",
    ]);
    // The stopped reason has all of the same check once it stopped.
    expect(
      lines([{ ...running, nextStep: "", progress: "STOPPED" }], [mixed]),
    ).toEqual(lines([], [mixed]));
  });

  describe("checks with the same text", () => {
    const [stopped] = row.reasons;
    const reason = (
      summary: string,
      advisoryIds: string[],
      progress: string,
    ) => ({
      ...stopped!,
      summary,
      nextStep: "",
      progress,
      advisoryIds,
      advisoryCount: advisoryIds.length,
    });
    const about = (advisoryIds: string[], progress: string, fields = {}) => ({
      ...gap,
      message: "The branches diverge.",
      nextStep: "",
      advisoryIds,
      progress,
      ...fields,
    });
    const [one, two, three] = ["CVE-2030-1", "CVE-2030-2", "CVE-2030-3"];
    const reasons = [
      reason("No tag.", [one!, two!], "STOPPED"),
      reason("A check runs.", [three!], "CONTINUING"),
    ];
    const text = (gaps: object[], own: object[] = reasons, platforms = 1) =>
      lines(
        gaps,
        ["linux_x86_64", "linux_aarch64"]
          .slice(0, platforms)
          .map((platform) => ({
            ...row,
            platform,
            unresolvedAdvisoryCount: 3,
            reasons: own,
          })),
      );
    const heading = [
      "GitHits could not determine whether 3 bundled advisories apply.",
      "  krb5 1.15.1: 3 advisories",
      "    Verified distribution build: centos:7 krb5-libs 1.15.1-50.el7 (x86_64)",
    ] as const;
    const [stoppedLine, stoppedIds, runningLine, runningIds] = [
      "      2: No tag.",
      "        IDs: CVE-2030-1, CVE-2030-2",
      "      1, still being checked: A check runs.",
      "        IDs: CVE-2030-3",
    ] as const;
    /** The whole text, with what follows each of the two reasons. */
    const report = (
      first: string[],
      second: string[],
      end: string[] = [],
      platforms = "",
    ) => [
      heading[0],
      `  krb5 1.15.1${platforms}: 3 advisories`,
      heading[2],
      stoppedLine,
      stoppedIds,
      ...first,
      runningLine,
      runningIds,
      ...second,
      ...end,
    ];

    it("print once with the advisories of each progress", () => {
      expect(
        text([about([one!, two!], "STOPPED"), about([three!], "CONTINUING")]),
      ).toEqual(
        report(
          [],
          [],
          [
            "    Also: The branches diverge.",
            "      stopped:",
            "        IDs: CVE-2030-1, CVE-2030-2",
            "      still being checked:",
            "        IDs: CVE-2030-3",
          ],
        ),
      );
    });

    it("print once with every progress of the same advisories", () => {
      expect(
        text([
          about([one!, two!], "STOPPED"),
          about([one!, two!], "CONTINUING"),
          about([one!, two!], "REQUEST_AGAIN"),
        ]),
      ).toEqual(
        report(
          [
            "        Also (stopped; still being checked; can be requested again): The branches diverge.",
          ],
          [],
        ),
      );
    });

    it("are combined whatever runs elsewhere in the row", () => {
      const own = [
        reason("No tag.", [one!], "STOPPED"),
        reason("No range.", [two!], "STOPPED"),
        reasons[1]!,
      ];
      expect(
        text([about([one!], "STOPPED"), about([two!], "STOPPED")], own),
      ).toEqual([
        ...heading,
        "      1: No tag.",
        "        IDs: CVE-2030-1",
        "      1: No range.",
        "        IDs: CVE-2030-2",
        runningLine,
        runningIds,
        "    Also: The branches diverge.",
        "      IDs: CVE-2030-1, CVE-2030-2",
      ]);
    });

    it("name a progress that the line above does not have", () => {
      for (const [progress, label] of [
        ["CONTINUING", ""],
        ["STOPPED", " (stopped)"],
        ["REQUEST_AGAIN", " (can be requested again)"],
      ] as const)
        expect(text([about([three!], progress)])).toEqual(
          report([], [`        Also${label}: The branches diverge.`]),
        );
      const retryAt = "2030-01-02T03:04:05Z";
      expect(text([about([one!, two!], "CONTINUING", { retryAt })])).toEqual(
        report(
          [
            `        Also (still being checked, read again after ${retryAt}): The branches diverge.`,
          ],
          [],
        ),
      );
    });

    const arm = { platform: "linux_aarch64" };
    const both = " (linux_x86_64, linux_aarch64)";

    it("print once with the platforms of each", () => {
      expect(
        text(
          [
            about([one!, two!], "STOPPED"),
            about([one!, two!], "CONTINUING", arm),
          ],
          reasons,
          2,
        ),
      ).toEqual(
        report(
          [
            "        Also (linux_x86_64, stopped; linux_aarch64, still being checked): The branches diverge.",
          ],
          [],
          [],
          both,
        ),
      );
      const each = [one!, two!].map((id) => about([id], "STOPPED"));
      expect(
        text([...each, about([one!], "STOPPED", arm)], reasons, 2),
      ).toEqual(
        report(
          [
            "        Also: The branches diverge.",
            "          all platforms:",
            "            IDs: CVE-2030-1",
            "          linux_x86_64:",
            "            IDs: CVE-2030-2",
          ],
          [],
          [],
          both,
        ),
      );
    });

    it("print once with the retry time of each platform and advisory", () => {
      const [early, late] = ["2030-01-02T03:04:05Z", "2030-01-03T00:00:00Z"];
      expect(
        text(
          [
            about([one!, two!], "CONTINUING", { retryAt: early }),
            about([one!, two!], "CONTINUING", { ...arm, retryAt: late }),
          ],
          reasons,
          2,
        ),
      ).toEqual(
        report(
          [
            `        Also (linux_x86_64, still being checked, read again after ${early}; linux_aarch64, still being checked, read again after ${late}): The branches diverge.`,
          ],
          [],
          [],
          both,
        ),
      );
      expect(
        text(
          [
            about([one!], "CONTINUING", { retryAt: early }),
            about([two!], "REQUEST_AGAIN", { ...arm, retryAt: late }),
            about([three!], "REQUEST_AGAIN", { retryAt: early }),
            about([three!], "REQUEST_AGAIN", { ...arm, retryAt: early }),
          ],
          reasons,
          2,
        ),
      ).toEqual(
        report(
          [],
          [],
          [
            "    Also: The branches diverge.",
            `      linux_x86_64, still being checked, read again after ${early}:`,
            "        IDs: CVE-2030-1",
            `      linux_aarch64, request again after ${late}:`,
            "        IDs: CVE-2030-2",
            `      all platforms, request again after ${early}:`,
            "        IDs: CVE-2030-3",
          ],
          both,
        ),
      );
    });
  });

  it("names the build of a check that is about one of the row's", () => {
    const build = {
      ...(origin as object),
      memberPaths: ["libs/libkrb5.so.3"],
    };
    const other = {
      ...build,
      release: "1.15.1-55.el7_9",
      memberPaths: ["libs/libk5crypto.so.3"],
    };
    const several = { ...row, distributionOrigins: [build, other] };
    const whole = { ...gap, distributionOrigins: [other, build] };
    expect(lines([whole], [several])).toEqual(lines([], [several]));
    const about = (one: object, among: object = several) => {
      const text = lines([{ ...gap, distributionOrigins: [one] }], [among]);
      return text.slice(text.findIndex((line) => line.includes("Also: ")));
    };
    const also = `        Also: ${gap.message} ${gap.nextStep}`;
    expect(about(build)).toEqual([
      also,
      "          Origin: centos:7 krb5-libs 1.15.1-50.el7 (x86_64)",
    ]);
    expect(about(other)).toEqual([
      also,
      "          Origin: centos:7 krb5-libs 1.15.1-55.el7_9 (x86_64)",
    ]);
    // The name alone does not tell builds of one release apart, and the row
    // does not have the files of a build it lacks.
    const twin = { ...build, memberPaths: ["libs/libcom_err.so.2"] };
    for (const [one, builds] of [
      [twin, [build, twin]],
      [twin, [build]],
    ] as const)
      expect(about(one, { ...row, distributionOrigins: builds })).toEqual([
        also,
        "          Origin: centos:7 krb5-libs 1.15.1-50.el7 (x86_64)",
        "            File: libs/libcom_err.so.2",
      ]);
  });

  it("does not count a sentence that the row gives for another advisory", () => {
    const other = {
      ...row,
      unresolvedAdvisoryCount: 3,
      reasons: [
        ...row.reasons,
        {
          ...row.reasons[0]!,
          summary: "No record.",
          nextStep: "Check the source.",
          advisoryCount: 1,
          advisoryIds: ["CVE-2030-3"],
        },
      ],
    };
    const about = (advisoryIds: string[]) =>
      lines([{ ...gap, message: "No record.", advisoryIds }], [other]);
    expect(about(["CVE-2030-1", "CVE-2030-2"])).toContain(
      "        Also: No record.",
    );
    // No reason has both, so the line follows all reasons and lists them.
    const text = about(["CVE-2030-1", "CVE-2030-3"]);
    expect(text.slice(-2)).toEqual([
      "    Also: No record. Upgrade to a rebuilt wheel.",
      "      IDs: CVE-2030-1, CVE-2030-3",
    ]);
  });

  it("keeps a check that says in other words what its reason says", () => {
    // The check's code cannot tell whether its text has more than the reason.
    for (const reason of ["OPENSSL_LINE_UNASSESSED", "another_check"])
      expect(added({ reason, message: "No fix record was found." })).toBe(
        "        Also: No fix record was found.",
      );
  });

  it("follows several reasons with a check that all of them have", () => {
    const [reason] = row.reasons;
    const other = {
      ...reason!,
      summary: "No tag.",
      advisoryIds: ["CVE-2030-3"],
      advisoryCount: 1,
    };
    const text = lines(
      [["CVE-2030-1", "CVE-2030-2"], ["CVE-2030-3"]].map((advisoryIds) => ({
        ...gap,
        message: "The branches diverge.",
        advisoryIds,
      })),
      [{ ...row, unresolvedAdvisoryCount: 3, reasons: [reason!, other] }],
    );
    expect(text.slice(-2)).toEqual([
      "    Also: The branches diverge.",
      "      IDs: CVE-2030-1, CVE-2030-2, CVE-2030-3",
    ]);
  });

  it("prints each advisory's own sentence unchanged and the shared ones once", () => {
    const scoped = ["CVE-2030-1", "CVE-2030-2"].map((advisoryId) => ({
      ...gap,
      advisoryId,
      advisoryIds: [advisoryId],
      message: `A Git scope for ${advisoryId} remains unresolved. The branches diverge.`,
      nextStep: "Check the fork.",
    }));
    expect(lines(scoped)).toEqual([
      "GitHits could not determine whether 2 bundled advisories apply.",
      "  krb5 1.15.1: 2 advisories",
      "    Verified distribution build: centos:7 krb5-libs 1.15.1-50.el7 (x86_64)",
      "    Upgrade to a rebuilt wheel.",
      "      2: The distribution publishes a fix at 1.15.1-51.el7_9 (https://example.test/RHSA-1).",
      "        IDs: CVE-2030-1, CVE-2030-2",
      "        Also: A Git scope for CVE-2030-1 remains unresolved. A Git scope for CVE-2030-2 remains unresolved. The branches diverge. Check the fork.",
    ]);
    // A single one whose text does not name it gets its ID.
    const [first] = scoped;
    const text = lines([{ ...first, message: "The branches diverge." }]);
    expect(text.slice(-2)).toEqual([
      "        Also: The branches diverge. Check the fork.",
      "          IDs: CVE-2030-1",
    ]);
  });

  it("names the platforms of a gap that is not about all of its row's", () => {
    const rows = [row, { ...row, platform: "linux_aarch64" }];
    const change = { ...gap, message: "The branches diverge." };
    expect(lines([change], rows)).toContain(
      "        Also (linux_x86_64): The branches diverge.",
    );
    expect(
      lines([change, { ...change, platform: "linux_aarch64" }], rows),
    ).toContain("        Also: The branches diverge.");
  });

  it("places an upgrade's gap without a version only when one version fits", () => {
    const loose = {
      ...gap,
      componentVersion: undefined,
      platform: undefined,
      message: "The branches diverge.",
    };
    expect(lines([loose])).toContain("        Also: The branches diverge.");
    const text = lines([loose], [row, { ...row, componentVersion: "1.21.3" }]);
    expect(text.join("\n")).not.toContain("Also");
    expect(text).toContain(
      "  The branches diverge. Upgrade to a rebuilt wheel.",
    );
  });

  it("wraps what a gap adds under a hanging indent", () => {
    expect(
      wrapCoverageLines("    Also (linux): one two three", (line, hang) =>
        wrapTerminalProse(line, 24, hang),
      ),
    ).toEqual(["    Also (linux): one", "      two three"]);
  });
});

describe("a check without its component's version", () => {
  const entry = (componentVersion: string, platform = "linux_aarch64") => ({
    component: "OpenSSL",
    componentVersion,
    platform,
  });
  const check = {
    reason: "artifact_native_link_unconfirmed",
    component: "OpenSSL",
    platform: "linux_aarch64",
    message: "The linkage of libcrypto.so.1.1.1k is unverified.",
    nextStep: "Ask the publisher.",
  };
  const undecided = {
    ...entry("1.1.1k"),
    unresolvedAdvisoryCount: 1,
    continuingAdvisoryCount: 0,
    reasons: [],
    advisoryIds: ["CVE-2030-1"],
  };

  it.each([false, true])(
    "goes under no version when several are possible (verbose=%s)",
    (verbose) => {
      const placed = placeComponentChecks(
        [check],
        [undecided],
        [entry("3.5.8")],
        verbose,
      );
      expect(placed).toEqual({ undecided: [], affected: [], rest: [check] });
      expect(formatReportChecks(placed.rest, verbose)).toEqual([
        "Incomplete checks for bundled components",
        `  OpenSSL (linux_aarch64): ${check.message} ${check.nextStep}`,
      ]);
    },
  );

  it.each([false, true])(
    "goes under no version when the report has only one (verbose=%s)",
    (verbose) => {
      // Its message can be about a version that the report does not show.
      for (const [rows, groups] of [
        [[], [entry("3.5.8")]],
        [[{ ...undecided, ...entry("3.5.8") }], []],
      ] as const) {
        const placed = placeComponentChecks([check], rows, groups, verbose);
        expect(placed).toEqual({ undecided: [], affected: [], rest: [check] });
        expect(formatReportChecks(placed.rest, verbose)).toEqual([
          "Incomplete checks for bundled components",
          `  OpenSSL (linux_aarch64): ${check.message} ${check.nextStep}`,
        ]);
      }
    },
  );
});

describe("vendor patch caveat of an undecided row", () => {
  const row = { ...libfoo, memberCount: 4, uncheckedVendorPatchMemberCount: 4 };
  const group = {
    component: "libfoo",
    componentVersion: "2.1.0",
    platform: row.platform,
    uncertaintyFlags: ["DOWNSTREAM_PATCH_STATE"],
    memberPaths: ["a.so", "b.so", "c.so", "d.so"] as string[] | undefined,
  };
  const caveats = (rows: (typeof row)[], groups: (typeof group)[]): string[] =>
    formatComponentCoverage(rows, { groups }).filter((line) =>
      line.includes("Vendor patches"),
    );
  const whole = "    Vendor patches not checked for libfoo 2.1.0.";

  it("is left out when the affected group says it for every file", () => {
    expect(caveats([row], [group])).toEqual([]);
  });

  it("counts the files of all affected groups, each once", () => {
    const [a, b, c, d] = group.memberPaths!;
    const parts = (...lists: (string | undefined)[][]) =>
      lists.map((paths) => ({ ...group, memberPaths: paths as string[] }));
    expect(caveats([row], parts([a, b, c], [c, d]))).toEqual([]);
    expect(caveats([row], parts([a, b], [a, b]))).toEqual([whole]);
  });

  it("stays when the affected group does not cover every counted file", () => {
    const two = { ...row, memberCount: 2, uncheckedVendorPatchMemberCount: 2 };
    expect(caveats([two], [{ ...group, memberPaths: ["a.so"] }])).toEqual([
      whole,
    ]);
    // Batch groups have no paths, so nothing shows what they cover.
    expect(caveats([two], [{ ...group, memberPaths: undefined }])).toEqual([
      whole,
    ]);
  });

  it("stays when only some files are unchecked", () => {
    expect(
      caveats([{ ...row, uncheckedVendorPatchMemberCount: 1 }], [group]),
    ).toEqual([
      "    Vendor patches not checked for libfoo 2.1.0 (1 of 4 files).",
    ]);
  });

  it("stays when no affected group says it for each of its platforms", () => {
    expect(caveats([row], [])).toEqual([whole]);
    expect(caveats([row], [{ ...group, uncertaintyFlags: [] }])).toEqual([
      whole,
    ]);
    expect(
      formatComponentCoverage([row, { ...row, platform: "win_amd64" }], {
        groups: [group],
      }),
    ).toEqual(
      expect.arrayContaining(["    win_amd64:", `  ${whole}`]) as never,
    );
  });
});
