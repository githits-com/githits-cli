import { describe, expect, it } from "bun:test";
import {
  advisoryGapMessage,
  formatCompactCoverage,
  formatCompactCoverageGaps,
  formatComponentCoverage,
  formatVerboseCoverageGaps,
  mentionsAdvisoryId,
  verboseRetryNote,
} from "./advisory-coverage.js";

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
  it.each(
    reasons.flatMap((gap) => [
      [gap.reason, "CVE-2024-25062", gap] as const,
      [gap.reason, undefined, gap] as const,
    ]),
  )("states the backend reason for %s (advisory %s)", (_reason, id, gap) => {
    const text = formatCompactCoverageGaps([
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
    const lines = formatCompactCoverageGaps(
      ["CVE-1", "CVE-2"].map((id) =>
        diverged(
          id,
          `A Git scope for ${id} remains unresolved. Needs evidence.`,
        ),
      ),
      true,
    );
    expect(lines).toEqual([
      "2 unresolved advisory checks",
      "  A Git scope for CVE-1 remains unresolved. Needs evidence. Check the publisher's affected releases.",
      "  Details: githits vulns CVE-1",
      "  A Git scope for CVE-2 remains unresolved. Needs evidence. Check the publisher's affected releases.",
      "  Details: githits vulns CVE-2",
    ]);
  });

  it("keeps different causes under one reason code separate", () => {
    const lines = formatCompactCoverageGaps(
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
    const lines = formatCompactCoverageGaps(
      [
        diverged("CVE-1", "Needs  release\nevidence."),
        diverged("CVE-2", "Needs release evidence."),
        diverged("CVE-3", "Needs release evidence.", "Check the fix history."),
      ],
      false,
    );
    expect(lines.slice(1)).toEqual([
      "  CVE-1, CVE-2: Needs release evidence. Check the publisher's affected releases.",
      "  CVE-3: Needs release evidence. Check the fix history.",
    ]);
  });

  it("states one advisory's reasons with a shared next step once", () => {
    const [text] = formatCompactCoverageGaps([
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
      expect(formatVerboseCoverageGaps([gap])[0]).toBe(
        `invalid_range: ${named ? "" : `${id}. `}${message} Check it.`,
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
  expect(formatVerboseCoverageGaps([gap], true)).toEqual([
    "invalid_range: The range is invalid. Check it.",
  ]);
});

/** The opencv-python-headless 5.1.0.95 shape: 167 unresolved FFmpeg advisories, 265 in the detailed gaps. */
const ffmpeg = {
  component: "FFmpeg",
  componentVersion: "9.0.2",
  platform: "manylinux_2_28_x86_64",
  unresolvedAdvisoryCount: 167,
  continuingAdvisoryCount: 0,
  sampleAdvisoryIds: ["CVE-2017-16840", "CVE-2017-7859", "CVE-2019-12730"],
};
const libpng = {
  ...ffmpeg,
  component: "libpng",
  componentVersion: "1.6.59",
  unresolvedAdvisoryCount: 2,
  sampleAdvisoryIds: ["CVE-2026-22695", "CVE-2026-40930"],
};
const ffmpegGroupGap = {
  reason: "bundled_git_scope_unresolved",
  message: "10 FFmpeg advisories (CVE-2016-2213 +9 more). Branches diverge.",
  nextStep: "Check the publisher's affected releases.",
  progress: "STOPPED",
  component: "FFmpeg",
  advisoryCount: 10,
};
const ffmpegRemainderGap = {
  reason: "additional_advisory_gaps",
  message: "255 more advisories have incomplete checks for FFmpeg 9.0.2.",
  nextStep: "Check the publisher's affected releases.",
  progress: "STOPPED",
  component: "FFmpeg",
  advisoryCount: 255,
};
const libpngGap = {
  reason: "diverged_git_fix_boundary",
  message: "A Git scope for CVE-2026-22695 remains unresolved.",
  nextStep: "Confirm the fix reached this Git path.",
  progress: "STOPPED",
  component: "libpng",
  advisoryId: "CVE-2026-22695",
};
const componentGaps = [ffmpegGroupGap, ffmpegRemainderGap, libpngGap];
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
  message: "GitHits could not read the FFmpeg archive.",
  nextStep: "Retry later.",
  progress: "STOPPED",
  component: "FFmpeg",
};

describe("bundled component rows", () => {
  it("replaces component-scoped advisory gaps with one entry per component", () => {
    const text = formatCompactCoverage(
      [...componentGaps, releaseGap, jrubyGap, componentArchiveGap],
      [ffmpeg, libpng],
      "cli",
    ).join("\n");
    for (const gap of componentGaps) expect(text).not.toContain(gap.message);
    // Package advisories, report-wide gaps and component gaps without an
    // advisory stay.
    expect(text).toContain(releaseGap.message);
    expect(text).toContain(jrubyGap.message);
    expect(text).toContain("Details: githits vulns GHSA-qwq9-89rg-ww72");
    expect(text).toContain(componentArchiveGap.message);
    expect(text.split("\n").slice(-5)).toEqual([
      "Unresolved bundled advisories; --verbose shows why",
      "  FFmpeg 9.0.2: 167 advisories",
      "    Sample: githits vulns CVE-2017-16840 CVE-2017-7859 CVE-2019-12730",
      "  libpng 1.6.59: 2 advisories",
      "    Details: githits vulns CVE-2026-22695 CVE-2026-40930",
    ]);
  });

  it("never adds the unresolved count to the detailed gap counts", () => {
    const text = formatCompactCoverage(componentGaps, [ffmpeg], "mcp").join(
      "\n",
    );
    expect(text).toContain("FFmpeg 9.0.2: 167 advisories");
    expect(text).not.toMatch(/\b(265|432|177)\b/);
  });

  it("names the IDs on the row in MCP, which has no lookup tool", () => {
    expect(formatCompactCoverage([], [ffmpeg, libpng], "mcp")).toEqual([
      "Unresolved bundled advisories; verbose=true shows why",
      "  FFmpeg 9.0.2: 167 advisories (CVE-2017-16840, CVE-2017-7859, CVE-2019-12730 +164 more)",
      "  libpng 1.6.59: 2 advisories (CVE-2026-22695, CVE-2026-40930)",
    ]);
  });

  it("names the platform only when it tells two rows apart", () => {
    const mac = { ...libpng, platform: "macosx_11_0_arm64" };
    const lines = formatCompactCoverage([], [ffmpeg, libpng, mac], "mcp");
    expect(lines[1]).toStartWith("  FFmpeg 9.0.2: ");
    expect(lines[2]).toStartWith("  libpng 1.6.59 (manylinux_2_28_x86_64): ");
    expect(lines[3]).toStartWith("  libpng 1.6.59 (macosx_11_0_arm64): ");
  });

  it("verbose text keeps the rows without the pointer", () => {
    expect(formatComponentCoverage([libpng], "cli", { verbose: true })).toEqual(
      [
        "Unresolved bundled advisories",
        "  libpng 1.6.59: 2 advisories",
        "    Details: githits vulns CVE-2026-22695 CVE-2026-40930",
      ],
    );
  });

  it("states the row's continuing count and no time aggregated from hidden gaps", () => {
    const continuing = { ...ffmpeg, continuingAdvisoryCount: 12 };
    // Mixed states and times across the replaced gaps.
    const replaced = [
      {
        ...ffmpegGroupGap,
        progress: "CONTINUING",
        retryAt: "2026-12-24T10:00:00Z",
      },
      {
        ...ffmpegRemainderGap,
        progress: "REQUEST_AGAIN",
        retryAt: "2026-12-24T09:30:20Z",
      },
      {
        ...libpngGap,
        progress: "REQUEST_AGAIN",
        retryAt: "2026-12-25T08:00:00Z",
      },
    ];
    const mcp = formatCompactCoverage(replaced, [continuing, libpng], "mcp");
    expect(mcp).toEqual([
      "Unresolved bundled advisories; verbose=true shows why",
      "  FFmpeg 9.0.2: 167 advisories (CVE-2017-16840, CVE-2017-7859, CVE-2019-12730 +164 more), 12 still being checked",
      "  libpng 1.6.59: 2 advisories (CVE-2026-22695, CVE-2026-40930)",
      "  Some checks can be requested again; verbose=true shows when.",
    ]);
    const cli = formatCompactCoverage(replaced, [continuing], "cli");
    expect(cli[1]).toBe(
      "  FFmpeg 9.0.2: 167 advisories, 12 still being checked",
    );
    expect(cli.at(-1)).toBe(
      "  Some checks can be requested again; --verbose shows when.",
    );
    expect([...mcp, ...cli].join("\n")).not.toMatch(/2026-12-2|UTC|later/);
  });

  it("adds no action line when no hidden gap can be requested again", () => {
    const replaced = [
      {
        ...ffmpegGroupGap,
        progress: "CONTINUING",
        retryAt: "2026-12-24T10:00:00Z",
      },
    ];
    expect(formatCompactCoverage(replaced, [ffmpeg], "cli")).toEqual([
      "Unresolved bundled advisories; --verbose shows why",
      "  FFmpeg 9.0.2: 167 advisories",
      "    Sample: githits vulns CVE-2017-16840 CVE-2017-7859 CVE-2019-12730",
    ]);
  });

  it("keeps each replaced gap's own progress and time in verbose text", () => {
    const lines = formatVerboseCoverageGaps([
      {
        ...ffmpegGroupGap,
        progress: "CONTINUING",
        retryAt: "2026-12-24T10:00:00Z",
      },
      {
        ...libpngGap,
        progress: "REQUEST_AGAIN",
        retryAt: "2026-12-25T08:00:00Z",
      },
    ]);
    expect(lines).toContain(
      "GitHits is still checking; read again after 2026-12-24T10:00:00Z.",
    );
    expect(lines).toContain("Request again after 2026-12-25T08:00:00Z.");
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
      "GitHits could not read the source. Check the source. GitHits is still checking; read again after 2026-12-24 10:00 UTC.",
      "GitHits is still checking; read again after 2026-12-24T10:00:00Z.",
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
    expect(formatCompactCoverageGaps([{ ...gap, progress }])).toEqual([
      compact,
    ]);
    expect(formatVerboseCoverageGaps([{ ...gap, progress }])).toEqual([
      "source_unavailable: GitHits could not read the source. Check the source.",
      ...(verbose ? [verbose] : []),
    ]);
    expect(verboseRetryNote({ ...gap, progress })).toBe(verbose ?? "");
  });

  it("words a missing time by state", () => {
    const { retryAt: _retryAt, ...untimed } = gap;
    expect(verboseRetryNote({ ...untimed, progress: "CONTINUING" })).toBe(
      "GitHits is still checking; read again later.",
    );
    expect(verboseRetryNote({ ...untimed, progress: "REQUEST_AGAIN" })).toBe(
      "Request again to continue this check.",
    );
  });

  it("keeps the scheduled retry when the view selected no progress", () => {
    expect(formatCompactCoverageGaps([gap])).toEqual([
      "GitHits could not read the source. Check the source (retry after 2026-12-24 10:00 UTC).",
    ]);
    expect(verboseRetryNote(gap)).toBe(
      "Scheduled retry: 2026-12-24T10:00:00Z.",
    );
  });
});
