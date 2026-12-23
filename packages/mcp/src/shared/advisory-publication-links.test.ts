import { describe, expect, it } from "bun:test";
import { AdvisoryPublicationLinks } from "./advisory-publication-links.js";

describe("AdvisoryPublicationLinks", () => {
  it("names each original ID once with every publisher that carries it", () => {
    const links = new AdvisoryPublicationLinks();
    const url = "https://example.test/GHSA-x";
    expect(
      links.references("GHSA-x", [
        {
          advisoryId: "GHSA-x",
          originalId: "GHSA-x",
          sourcePublisher: "GITHUB_PROJECT",
          url,
        },
        {
          advisoryId: "GHSA-x",
          originalId: "GHSA-x",
          sourcePublisher: "OSV",
          url,
        },
        {
          advisoryId: "GHSA-x",
          originalId: "CVE-x",
          sourcePublisher: "OSV",
          url,
        },
      ]),
    ).toBe(" [1]");
    expect(links.format(200)).toEqual([
      "Advisory sources",
      `  [1] GHSA-x (GITHUB_PROJECT, OSV), CVE-x (OSV) - ${url}`,
    ]);
  });
});
