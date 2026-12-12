import { expect, it } from "bun:test";
import { ApiRateLimitError } from "@githits/core-internal";
import { mapCodeNavigationError } from "./code-navigation-error-map.js";
import { mapGrepError } from "./grep-error-map.js";
import { mapListError } from "./list-error-map.js";
import { mapPackageIntelligenceError } from "./package-intelligence-error-map.js";

for (const mapError of [
  mapCodeNavigationError,
  mapPackageIntelligenceError,
  mapGrepError,
  mapListError,
]) {
  it(`${mapError.name} keeps OAuth throttling and its retry window`, () => {
    expect(mapError(new ApiRateLimitError("Slow down.", 14))).toMatchObject({
      code: "RATE_LIMITED",
      retryable: true,
      details: { status: 429, retryAfterSeconds: 14 },
    });
  });
}
