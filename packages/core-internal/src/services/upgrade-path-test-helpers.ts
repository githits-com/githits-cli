import type { UpgradePathDetail } from "./upgrade-path-detail.js";

/** Both upgrade path fields as the backend sends them for published fixes. */
export function verifiedPaths(
  ...paths: (
    | string
    | (Pick<UpgradePathDetail, "version"> & Partial<UpgradePathDetail>)
  )[]
): { upgradePaths: string[]; upgradePathDetails: UpgradePathDetail[] } {
  const details = paths.map((path) => ({
    direction: "UPGRADE",
    prerelease: false,
    publication: "PUBLISHED",
    sourceNamedVersion: null,
    ...(typeof path === "string" ? { version: path } : path),
  }));
  return {
    upgradePaths: details.map(({ version }) => version),
    upgradePathDetails: details,
  };
}
