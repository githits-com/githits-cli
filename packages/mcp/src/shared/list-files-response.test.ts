import { describe, expect, it } from "bun:test";
import type { ListFilesResult } from "@githits/core-internal";
import {
  buildListFilesSuccessPayload,
  formatListFilesTerminal,
} from "./list-files-response.js";

const baseResult: ListFilesResult = {
  files: [
    {
      path: "src/index.js",
      name: "index.js",
      language: "javascript",
      fileType: "SOURCE",
      byteSize: 1234,
    },
    {
      path: "src/lib/app.js",
      name: "app.js",
      language: "javascript",
      fileType: "SOURCE",
      byteSize: 8500,
    },
  ],
  total: 2,
  hasMore: false,
  indexedVersion: "v5.2.1",
  resolution: {
    requestedVersion: undefined,
    requestedRef: undefined,
    resolvedRef: "v5.2.1",
    commitSha: "abc123def456",
  },
  hint: undefined,
};

const baseOptions = {
  registry: "npm",
  name: "express",
  explicit: {
    path: false,
    pathPrefix: false,
    globs: false,
    extensions: false,
    fileTypes: false,
    languages: false,
    fileIntent: false,
    fileIntents: false,
    excludeFileIntents: false,
    excludeDocFiles: false,
    excludeTestFiles: false,
    includeHidden: false,
    limit: false,
  },
};

describe("buildListFilesSuccessPayload", () => {
  it("projects the basic envelope shape for spec addressing", () => {
    const envelope = buildListFilesSuccessPayload(baseResult, baseOptions);
    expect(envelope.registry).toBe("npm");
    expect(envelope.name).toBe("express");
    expect(envelope.repoUrl).toBeUndefined();
    expect(envelope.total).toBe(2);
    expect(envelope.hasMore).toBe(false);
    expect(envelope.files.length).toBe(2);
    expect(envelope.files[0]).toEqual({
      path: "src/index.js",
      name: "index.js",
      language: "javascript",
      fileType: "SOURCE",
      byteSize: 1234,
    });
    expect(envelope.indexedVersion).toBe("v5.2.1");
    expect(envelope.resolution).toEqual({
      resolvedRef: "v5.2.1",
      commitSha: "abc123def456",
    });
    expect(envelope.filter).toBeUndefined();
    expect(envelope.hint).toBeUndefined();
  });

  it("emits filter.limit only when the caller supplied it explicitly", () => {
    const withoutFilter = buildListFilesSuccessPayload(baseResult, baseOptions);
    expect(withoutFilter.filter).toBeUndefined();

    const withFilter = buildListFilesSuccessPayload(baseResult, {
      ...baseOptions,
      limit: 100,
      explicit: { ...baseOptions.explicit, limit: true },
    });
    expect(withFilter.filter).toEqual({ limit: 100 });
  });

  it("echoes pathPrefix in filter only when explicit", () => {
    const envelope = buildListFilesSuccessPayload(baseResult, {
      ...baseOptions,
      pathPrefix: "src/",
      explicit: { ...baseOptions.explicit, pathPrefix: true },
    });
    expect(envelope.filter).toEqual({ pathPrefix: "src/" });
  });

  it("echoes advanced filters only when explicit", () => {
    const envelope = buildListFilesSuccessPayload(baseResult, {
      ...baseOptions,
      path: "README.md",
      globs: ["test/**/*.js"],
      extensions: ["js"],
      fileTypes: ["source"],
      languages: ["JavaScript"],
      fileIntents: ["production", "test"],
      excludeFileIntents: ["generated"],
      excludeDocFiles: true,
      includeHidden: true,
      explicit: {
        ...baseOptions.explicit,
        path: true,
        globs: true,
        extensions: true,
        fileTypes: true,
        languages: true,
        fileIntents: true,
        excludeFileIntents: true,
        excludeDocFiles: true,
        includeHidden: true,
      },
    });
    expect(envelope.filter).toEqual({
      path: "README.md",
      globs: ["test/**/*.js"],
      extensions: ["js"],
      fileTypes: ["source"],
      languages: ["JavaScript"],
      fileIntents: ["production", "test"],
      excludeFileIntents: ["generated"],
      excludeDocFiles: true,
      includeHidden: true,
    });
  });

  it("emits repoUrl + gitRef for repo-URL addressing", () => {
    const envelope = buildListFilesSuccessPayload(baseResult, {
      repoUrl: "https://github.com/expressjs/express",
      gitRef: "main",
      explicit: baseOptions.explicit,
    });
    expect(envelope.registry).toBeUndefined();
    expect(envelope.name).toBeUndefined();
    expect(envelope.repoUrl).toBe("https://github.com/expressjs/express");
    expect(envelope.gitRef).toBe("main");
  });

  it("emits hint when the backend supplied one", () => {
    const envelope = buildListFilesSuccessPayload(
      { ...baseResult, files: [], total: 0, hint: "No files match src/foo/" },
      baseOptions,
    );
    expect(envelope.files).toEqual([]);
    expect(envelope.total).toBe(0);
    expect(envelope.hint).toBe("No files match src/foo/");
  });

  it("strips null per-entry fields", () => {
    const envelope = buildListFilesSuccessPayload(
      {
        ...baseResult,
        files: [
          {
            path: "src/only-path.txt",
            name: undefined,
            language: undefined,
            fileType: undefined,
            byteSize: undefined,
          },
        ],
      },
      baseOptions,
    );
    expect(envelope.files[0]).toEqual({ path: "src/only-path.txt" });
  });
});

describe("formatListFilesTerminal", () => {
  it("plain mode: stdout is bare paths only — no header, no classification", () => {
    const envelope = buildListFilesSuccessPayload(baseResult, baseOptions);
    const { stdout, stderr } = formatListFilesTerminal(envelope, {
      useColors: false,
    });
    expect(stdout).toContain("src/index.js");
    expect(stdout).toContain("src/lib/app.js");
    // Header and resolution context are verbose-only.
    expect(stdout).not.toContain("express · npm");
    expect(stdout).not.toContain("indexed at v5.2.1");
    // Classification annotations are verbose-only.
    expect(stdout).not.toContain("javascript");
    expect(stdout).not.toContain("SOURCE");
    expect(stdout).not.toContain("KB");
    // No stderr under happy-path plain mode.
    expect(stderr).toBeUndefined();
  });

  it("verbose mode: stdout carries header + classification annotations alongside paths", () => {
    const envelope = buildListFilesSuccessPayload(baseResult, baseOptions);
    const { stdout } = formatListFilesTerminal(envelope, {
      verbose: true,
      useColors: false,
    });
    expect(stdout).toContain("express · npm");
    expect(stdout).toContain("2 files");
    expect(stdout).toContain("indexed at v5.2.1");
    expect(stdout).toContain("commit abc123d");
    expect(stdout).toContain("src/index.js");
    expect(stdout).toContain("javascript");
    expect(stdout).toContain("1.2 KB");
    expect(stdout).toContain("8.3 KB");
  });

  it("verbose mode: aligns annotations by terminal-cell width", () => {
    const envelope = buildListFilesSuccessPayload(
      {
        ...baseResult,
        files: [
          { path: "한", language: "text" },
          { path: "longer", language: "text" },
        ],
        total: 2,
      },
      baseOptions,
    );
    const { stdout } = formatListFilesTerminal(envelope, {
      verbose: true,
      useColors: false,
    });

    expect(stdout).toContain("한      · text\nlonger  · text");
  });

  it("verbose mode: uses the canonical repo target as identity for repo addressing", () => {
    const envelope = buildListFilesSuccessPayload(baseResult, {
      ...baseOptions,
      registry: undefined,
      name: undefined,
      repoUrl: "https://github.com/expressjs/express",
      gitRef: "main",
    });
    const { stdout } = formatListFilesTerminal(envelope, {
      verbose: true,
      useColors: false,
    });
    expect(stdout).toContain("github:expressjs/express@main");
  });

  it("plain mode hasMore: stdout stays clean; warning goes to stderr", () => {
    const envelope = buildListFilesSuccessPayload(
      { ...baseResult, total: 200, hasMore: true },
      {
        ...baseOptions,
        limit: 200,
        explicit: { ...baseOptions.explicit, limit: true },
      },
    );
    const { stdout, stderr } = formatListFilesTerminal(envelope, {
      useColors: false,
    });
    // stdout carries only paths — no truncation warning to poison pipes.
    expect(stdout).not.toContain("More files available");
    expect(stdout).not.toContain("2+ files");
    // stderr carries the human-facing warning.
    expect(stderr).toContain("More files available");
    expect(stderr).toContain("pass --limit higher");
  });

  it("verbose mode hasMore: truncation warning included inline", () => {
    const envelope = buildListFilesSuccessPayload(
      { ...baseResult, total: 200, hasMore: true },
      {
        ...baseOptions,
        limit: 200,
        explicit: { ...baseOptions.explicit, limit: true },
      },
    );
    const { stdout } = formatListFilesTerminal(envelope, {
      verbose: true,
      useColors: false,
    });
    // Backend `total` is capped to the returned count when hasMore is
    // true — surface as "N+" so the truncation is obvious.
    expect(stdout).toContain("2+ files");
    expect(stdout).toContain("More files available");
  });

  it("plain mode empty: stdout silent; hint on stderr", () => {
    const envelope = buildListFilesSuccessPayload(
      { ...baseResult, files: [], total: 0, hint: "No files match src/foo/" },
      baseOptions,
    );
    const { stdout, stderr } = formatListFilesTerminal(envelope, {
      useColors: false,
    });
    expect(stdout).toBe("");
    expect(stderr).toContain("No files match src/foo/");
  });

  it("verbose mode empty: hint rendered inline under header", () => {
    const envelope = buildListFilesSuccessPayload(
      { ...baseResult, files: [], total: 0, hint: "No files match src/foo/" },
      baseOptions,
    );
    const { stdout } = formatListFilesTerminal(envelope, {
      verbose: true,
      useColors: false,
    });
    expect(stdout).toContain("express · npm");
    expect(stdout).toContain("No files match src/foo/");
  });

  it("plain mode empty without hint: stderr carries fallback message", () => {
    const envelope = buildListFilesSuccessPayload(
      { ...baseResult, files: [], total: 0 },
      baseOptions,
    );
    const { stdout, stderr } = formatListFilesTerminal(envelope, {
      useColors: false,
    });
    expect(stdout).toBe("");
    expect(stderr).toContain("No files match");
  });
});

describe("legacy file list source rows", () => {
  const repoUrl = "https://github.com/acme/project";
  const sha = "1234567890abcdef1234567890abcdef12345678";
  it("retains an indexed-ref diagnostic without inventing a package version", () => {
    const value = buildListFilesSuccessPayload(
      { ...baseResult, indexedVersion: "release-branch" },
      baseOptions,
    );
    const shown = formatListFilesTerminal(value, {
      verbose: true,
      useColors: false,
    }).stdout;
    expect(shown).not.toContain("Sources:");
    expect(shown).toContain("indexed at v5.2.1");
    expect(shown).not.toContain("npm:express@release-branch");
  });
  it("uses a dated eight-character pin and removes only covered legacy resolution facts", () => {
    const value = buildListFilesSuccessPayload(
      {
        ...baseResult,
        indexedVersion: "main",
        resolution: { resolvedRef: "main", commitSha: sha },
        targetResolution: {
          availableVersions: [],
          availableRefs: [],
          served: {
            repoUrl,
            gitRef: "main",
            commitSha: sha,
            committedAt: "2026-01-02T00:00:00Z",
          },
          freshness: "current",
          freshnessReason: "exact_current",
        },
      },
      { ...baseOptions, repoUrl },
    );
    const shown = formatListFilesTerminal(value, {
      verbose: true,
      useColors: false,
      width: 200,
    }).stdout;
    expect(shown).toContain(
      "Sources:\n  - github:acme/project@12345678 (committed 2026-01-02, indexed from ref main)",
    );
    expect(shown).not.toContain("commit 1234567");
    expect(shown).not.toContain("indexed at main");
    const different = formatListFilesTerminal(
      {
        ...value,
        resolution: { resolvedRef: "other", commitSha: "fedcba9876543210" },
      },
      { verbose: true, useColors: false },
    ).stdout;
    expect(different).toContain("indexed at other");
    expect(different).toContain("commit fedcba9");
    expect(formatListFilesTerminal(value, { useColors: false })).toEqual({
      stdout: "src/index.js\nsrc/lib/app.js\n",
      stderr: undefined,
    });
  });
  it("keeps empty verbose provenance and deferred recovery while plain output stays empty", () => {
    const value = buildListFilesSuccessPayload(
      {
        ...baseResult,
        files: [],
        total: 0,
        targetResolution: {
          availableVersions: [],
          availableRefs: [],
          served: { repoUrl, gitRef: "main", commitSha: sha },
          freshness: "fallback_recent",
          freshnessReason: "ref_resolution_deferred",
          suggestedRefs: [{ ref: "candidate" }],
        },
      },
      baseOptions,
    );
    const shown = formatListFilesTerminal(value, {
      verbose: true,
      useColors: false,
    }).stdout;
    expect(shown).toContain("Sources:");
    expect(shown).toContain("older snapshot");
    expect(shown).toContain("Branch resolution is deferred.");
    expect(shown).toContain("suggested refs (may need indexing): candidate");
    expect(formatListFilesTerminal(value, { useColors: false }).stdout).toBe(
      "",
    );
  });
});

describe("formatListFilesTerminal byte-size boundaries", () => {
  it("promotes rounded integer sizes while preserving lower-unit values", () => {
    const envelope = buildListFilesSuccessPayload(
      {
        ...baseResult,
        files: [
          { path: "near-boundary.js", byteSize: 1048575 },
          { path: "control.js", byteSize: 524288 },
        ],
        total: 2,
      },
      baseOptions,
    );
    const { stdout } = formatListFilesTerminal(envelope, {
      verbose: true,
      useColors: false,
    });

    expect(stdout).toContain("near-boundary.js  · 1.0 MB");
    expect(stdout).toContain("512.0 KB");
  });
});
