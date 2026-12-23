import { describe, expect, it } from "bun:test";
import {
  advisoryGapMessage,
  formatCompactCoverageGaps,
  formatVerboseCoverageGaps,
  mentionsAdvisoryId,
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

  it("labels MCP guidance only with IDs it does not already name", () => {
    const step = "Check the publisher's affected releases.";
    const mcp = (gaps: ReturnType<typeof diverged>[]): string[] =>
      formatCompactCoverageGaps(gaps, false).slice(1);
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
    // A group keeps its label unless the guidance names every ID in it.
    const shared = "The fix for CVE-1 is on another path.";
    expect(mcp([diverged("CVE-1", shared), diverged("CVE-2", shared)])).toEqual(
      [`  CVE-1, CVE-2: ${shared} ${step}`],
    );
    const both = "CVE-1 and CVE-2 share a fix on another path.";
    expect(mcp([diverged("CVE-1", both), diverged("CVE-2", both)])).toEqual([
      `  ${both} ${step}`,
    ]);
    // The CLI never labels guidance; its lookup row names the IDs.
    expect(
      formatCompactCoverageGaps(
        [diverged("CVE-1", "The fix is on another path.")],
        true,
      ).slice(1),
    ).toEqual([
      `  The fix is on another path. ${step}`,
      "  Details: githits vulns CVE-1",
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
