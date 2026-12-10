import { describe, expect, it } from "bun:test";
import { extractSolutionId } from "./extract-solution-id.js";

const earlier = "01900000-0000-7000-8000-000000000001";
const saved = "01900000-0000-7000-8000-000000000002";
const reference = `[Earlier example](https://app.githits.com/solutions/${earlier})`;
const footer = `[Open in GitHits Web App](https://app.githits.com/solutions/${saved})`;

describe("extractSolutionId", () => {
  it("uses the canonical saved footer and ignores earlier solution links", () => {
    expect(extractSolutionId(`${reference}\n\n---\n\n${footer}\n`)).toBe(saved);
  });

  it("does not assign a solution ID when the saved footer is absent", () => {
    expect(extractSolutionId(reference)).toBeUndefined();
  });
});
