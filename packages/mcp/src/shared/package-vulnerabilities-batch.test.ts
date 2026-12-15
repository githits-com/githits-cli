import { expect, it } from "bun:test";
import { PackageIntelligenceVersionNotFoundError } from "@githits/core-internal";
import { createMockPackageIntelligenceService } from "../services/test-helpers.js";
import {
  prepareVulnerabilityBatch,
  renderVulnerabilityBatch,
} from "./package-vulnerabilities-batch.js";

it("wraps narrow batch prose without splitting the single-pin retry", async () => {
  const service = createMockPackageIntelligenceService({
    packageVulnerabilitiesBatch: async () => [
      {
        error: new PackageIntelligenceVersionNotFoundError(
          "Missing version",
          "npm:demo",
          "1",
          ["2"],
        ),
      },
    ],
  });
  const { output } = await renderVulnerabilityBatch(
    service,
    prepareVulnerabilityBatch(["npm:demo@1"], { verbose: true }),
    { surface: "cli", width: 24 },
  );
  expect(output.split("\n")[0]?.length).toBeLessThanOrEqual(24);
  expect(output.split("\n")).toContain(
    "Try: githits pkg vulns npm:demo@2 --verbose",
  );
});
