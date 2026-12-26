import { describe, expect, it } from "bun:test";
import {
  compareLibraries,
  rankAdvisories,
  severitySpread,
} from "./bundled-severity.js";

const row = (
  id: string,
  severityScore: number | null,
  severityBand?: string,
) => ({
  id,
  severityScore,
  ...(severityBand && { severityBand }),
});

describe("rankAdvisories", () => {
  it("orders by band, then score, then ID", () => {
    expect(
      rankAdvisories([
        row("D", null),
        row("C", 7.5),
        row("B", 7.5),
        row("A", 8.1),
        // The publisher's band outranks a higher score.
        row("E", 6.9, "CRITICAL"),
      ]).map(({ id }) => id),
    ).toEqual(["E", "A", "B", "C", "D"]);
  });

  it("keeps an advisory of several artifacts once, at its highest severity", () => {
    expect(rankAdvisories([row("A", 5), row("A", 9.1), row("A", 7)])).toEqual([
      row("A", 9.1),
    ]);
  });
});

describe("compareLibraries", () => {
  const order = (libraries: Record<string, ReturnType<typeof row>[]>) =>
    Object.entries(libraries)
      .sort(([, a], [, b]) => compareLibraries(a, b))
      .map(([name]) => name);

  it("orders by highest band, then score, then distinct advisories", () => {
    expect(
      order({
        many: [row("A", 5), row("B", 5), row("C", 5)],
        // Two rows, one advisory.
        repeated: [row("D", 8), row("D", 8), row("D", 8)],
        two: [row("E", 8), row("F", 4)],
        higher: [row("G", 8.1)],
        critical: [row("H", 9)],
        unscored: [row("I", null)],
      }),
    ).toEqual(["critical", "higher", "two", "repeated", "many", "unscored"]);
  });

  it("keeps the given order of libraries that rank the same", () => {
    expect(order({ b: [row("A", 8)], a: [row("B", 8)] })).toEqual(["b", "a"]);
  });
});

describe("severitySpread", () => {
  it("counts each advisory once and names only the bands present", () => {
    expect(
      severitySpread([
        row("A", 9.8),
        row("A", 9.8),
        row("B", 7),
        row("C", 7.2),
        row("D", null),
        row("E", 1, "FUTURE_BAND"),
      ]),
    ).toBe("1 critical, 2 high, 1 unscored, 1 future_band");
    expect(severitySpread([])).toBe("");
  });
});
