import { describe, expect, it } from "bun:test";
import { knownPkgseerRegistryArgs } from "@githits/core-internal";
import {
  InvalidPackageSpecError,
  UnsupportedRegistryError,
} from "./package-spec.js";
import { buildPackageSummaryParams } from "./package-summary-request.js";

describe("buildPackageSummaryParams", () => {
  it("maps lowercase registry to uppercase backend enum", () => {
    const { params } = buildPackageSummaryParams({
      registry: "npm",
      packageName: "express",
    });
    expect(params.registry).toBe("NPM");
    expect(params.packageName).toBe("express");
  });

  it("normalises whitespace on package name", () => {
    const { params } = buildPackageSummaryParams({
      registry: "npm",
      packageName: "  express  ",
    });
    expect(params.packageName).toBe("express");
  });

  it("preserves the scoped name and the exact or prefix selector", () => {
    for (const version of ["22", "22.0.0", "1.2.3+build.7"]) {
      const { params } = buildPackageSummaryParams({
        registry: "npm",
        packageName: "@types/node",
        version: ` ${version} `,
      });
      expect(params).toEqual({
        registry: "NPM",
        packageName: "@types/node",
        version,
      });
    }
  });

  it("rejects an explicitly blank selector", () => {
    expect(() =>
      buildPackageSummaryParams({
        registry: "npm",
        packageName: "express",
        version: " ",
      }),
    ).toThrow(InvalidPackageSpecError);
  });

  it("normalises registry case and whitespace", () => {
    const { params } = buildPackageSummaryParams({
      registry: "  NPM  ",
      packageName: "express",
    });
    expect(params.registry).toBe("NPM");
  });

  it("normalizes cargo spellings to the full crates result", () => {
    const expected = buildPackageSummaryParams({
      registry: "crates",
      packageName: "serde",
    });

    for (const registry of ["cargo", "CARGO", " cargo "]) {
      expect(
        buildPackageSummaryParams({ registry, packageName: "serde" }),
      ).toEqual(expected);
    }
  });

  it("rejects empty packageName with InvalidPackageSpecError", () => {
    expect(() =>
      buildPackageSummaryParams({ registry: "npm", packageName: "" }),
    ).toThrow(InvalidPackageSpecError);
    expect(() =>
      buildPackageSummaryParams({ registry: "npm", packageName: "   " }),
    ).toThrow(InvalidPackageSpecError);
  });

  it("rejects unknown registry with UnsupportedRegistryError", () => {
    expect(() =>
      buildPackageSummaryParams({ registry: "foobar", packageName: "serde" }),
    ).toThrow(UnsupportedRegistryError);
  });

  it("rejects empty registry", () => {
    expect(() =>
      buildPackageSummaryParams({ registry: "", packageName: "express" }),
    ).toThrow(UnsupportedRegistryError);
  });

  it("accepts every supported registry", () => {
    for (const registry of knownPkgseerRegistryArgs()) {
      expect(() =>
        buildPackageSummaryParams({ registry, packageName: "x" }),
      ).not.toThrow();
    }
  });
});
