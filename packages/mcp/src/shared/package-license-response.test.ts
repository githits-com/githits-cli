import { describe, expect, it } from "bun:test";
import type {
  PackageIdentity,
  PackageOverviewLicenseInfo,
  PublisherLicenseEvidence,
  RepositoryLicenseEvidence,
} from "@githits/core-internal";
import { formatPackageLicense } from "./package-license-response.js";

const sha = "0123456789abcdef0123456789abcdef01234567";
const hash = "0123456789abcdef".repeat(4);
const time = "2026-12-04T18:20:30.123456Z";

function identity(info?: PackageOverviewLicenseInfo): PackageIdentity {
  return {
    registry: "npm",
    name: "@example/library",
    version: "1.2.3",
    license: "mit",
    licenseInfo: info,
  };
}
function assessment(
  overrides: Partial<PackageOverviewLicenseInfo> = {},
): PackageOverviewLicenseInfo {
  return {
    identifiedExpression: null,
    displayValue: "Opaque terms",
    releaseValue: "Opaque terms",
    kind: "PUBLISHER_DECLARATION",
    scope: "RELEASE",
    status: "unrecognized",
    explanation: "The retained terms are not identified for this release.",
    ...overrides,
  };
}
function publisher(): PublisherLicenseEvidence {
  return {
    coverage: "COMPLETE",
    captureStatus: "PRESENT",
    status: "UNRECOGNIZED",
    reason: "PUBLISHER_RELEASE_METADATA",
    controllingIndex: 0,
    expression: null,
    displayValue: "Opaque terms",
    fileReferences: null,
    npmLicensing: null,
    archiveEvidence: null,
    observations: [],
  };
}
function repository(): RepositoryLicenseEvidence {
  const action = {
    target: `github:example/library@${sha}`,
    path: "LICENSE:1-4",
    selector: null,
    startLine: null,
    endLine: null,
  };
  return {
    registry: "NPM",
    name: "@example/library",
    version: "1.2.3",
    repositoryUrl: "https://github.com/example/library",
    commitSha: sha,
    mode: "git",
    contractRevision: 7,
    currentContract: true,
    nativeManifestVersion: 30,
    status: "unclassified",
    checkedAt: time,
    lastAttemptAt: time,
    lastAttemptStatus: "analysis_limit",
    root: "",
    basis: "native_manifest",
    artifactVerification: "not_checked",
    conclusion: null,
    manifests: [],
    files: [
      {
        path: "LICENSE:1-4",
        sha256: hash,
        license: "MIT",
        method: "license_text_match",
        completeText: true,
        sourceUrl: `https://github.com/example/library/blob/${sha}/LICENSE:1-4`,
        readTarget: action,
      },
    ],
    fileSelection: {
      status: "scope_blocked",
      blockers: [{ path: "nested/LICENSE", kind: "symlink" }],
      incompleteReads: [
        {
          path: "-COPYING",
          readStatus: "analysis_limit",
          sourceUrl: null,
          readTarget: {
            ...action,
            path: "-COPYING",
            selector: "Terms",
            startLine: 3,
            endLine: 9,
          },
        },
      ],
    },
  };
}

describe("selected-release license presentation", () => {
  it("uses only the backend identification answer and keeps complete expressions", () => {
    const info = assessment({
      identifiedExpression: "MIT OR Apache-2.0",
      limitations: [
        {
          code: "CAPTURE_INCOMPLETE",
          source: "PUBLISHER",
          message: "A secondary capture is incomplete.",
        },
      ],
    });
    const result = formatPackageLicense(identity(info), {
      syntax: "cli",
      verbose: true,
    });
    expect(result.headline).toBe(
      "MIT OR Apache-2.0 (identified; publisher declaration)",
    );
    expect(result.evidence).toContain("A secondary capture is incomplete.");
    expect(result.headline).not.toContain("unidentified");
  });

  it.each(["cli", "mcp"] as const)(
    "keeps opaque terms and a concrete release details route for %s",
    (syntax) => {
      const result = formatPackageLicense(identity(assessment()), { syntax });
      expect(result.headline).toBe("License not identified");
      expect(result.text).toContain("Opaque terms");
      expect(result.text).toContain(
        "The retained terms are not identified for this release.",
      );
      expect(result.text).toContain(
        syntax === "cli"
          ? "githits pkg info 'npm:@example/library@1.2.3' --verbose"
          : 'pkg_info target="npm:@example/library@1.2.3" verbose=true',
      );
      expect(result.text).not.toContain("Publisher declarations");
    },
  );

  it("labels context, unknown origin and legacy missing identification without guessing", () => {
    const context = formatPackageLicense(
      identity(
        assessment({
          displayValue: "MIT",
          releaseValue: undefined,
          kind: "CONTEXT",
          scope: "PACKAGE",
        }),
      ),
      { syntax: "cli" },
    );
    expect(context.headline).toBe("License not identified");
    expect(context.text).toContain("License context");
    expect(context.text).toContain("package metadata");
    const unknown = formatPackageLicense(
      identity(
        assessment({
          displayValue: "MIT",
          releaseValue: undefined,
          kind: "UNKNOWN_ORIGIN",
          scope: undefined,
        }),
      ),
      { syntax: "cli" },
    );
    expect(unknown.text).toContain("Unverified label: MIT (origin unknown)");
    const legacy = formatPackageLicense(
      identity({
        displayValue: "mit",
        kind: "PUBLISHER_DECLARATION",
        scope: "RELEASE",
      }),
      { syntax: "cli" },
    );
    expect(legacy.headline).toBe("License information unavailable");
    expect(legacy.text).toContain("Unverified label: mit");
    expect(formatPackageLicense(identity(), { syntax: "mcp" }).headline).toBe(
      "License information unavailable",
    );
  });

  it.each(["cli", "mcp"] as const)(
    "retains completed files, blockers and exact incomplete-read actions for %s",
    (syntax) => {
      const info = assessment({
        displayValue: undefined,
        releaseValue: undefined,
        repositoryEvidence: repository(),
        limitations: [
          {
            code: "NEW_CODE",
            source: "NEW_SOURCE",
            message: "The backend has a new scoped explanation.",
          },
        ],
      });
      const before = JSON.stringify(info);
      const result = formatPackageLicense(identity(info), {
        syntax,
        verbose: true,
        width: 43,
      });
      expect(result.headline).toBe("License not identified");
      for (const value of [
        sha,
        hash,
        time,
        "NEW_SOURCE",
        "new scoped explanation",
        "scope_blocked",
        "nested/LICENSE",
        "symlink",
        "-COPYING",
        "analysis_limit",
      ])
        expect(result.evidence.replace(/\s+/g, " ")).toContain(value);
      expect(result.text).not.toContain("License context (release): mit");
      expect(result.evidence).toContain(
        syntax === "cli"
          ? `githits read 'github:example/library@${sha}' 'LICENSE:1-4' --literal-path`
          : `read target="github:example/library@${sha}" path="LICENSE:1-4"`,
      );
      expect(result.evidence).toContain(
        syntax === "cli"
          ? `githits read 'github:example/library@${sha}' --selector 'Terms' --lines 3-9 -- '-COPYING'`
          : `path="-COPYING" selector="Terms" start_line=3 end_line=9`,
      );
      expect(result.evidence.match(/SHA-256:/g)).toHaveLength(1);
      expect(result.evidence).not.toContain('path="nested/LICENSE"');
      expect(result.evidence).not.toContain("no license exists");
      expect(JSON.stringify(info)).toBe(before);
    },
  );

  it("distinguishes unrecorded selection and supported no-candidate outcomes", () => {
    const repo = { ...repository(), files: [], fileSelection: null };
    expect(
      formatPackageLicense(identity(assessment({ repositoryEvidence: repo })), {
        syntax: "cli",
        verbose: true,
      }).evidence,
    ).toContain("File selection: unrecorded");
    const selected = {
      ...repo,
      fileSelection: {
        status: "no_candidates",
        blockers: [],
        incompleteReads: [],
      },
    };
    const text = formatPackageLicense(
      identity(assessment({ repositoryEvidence: selected })),
      { syntax: "cli", verbose: true },
    ).evidence;
    expect(text).toContain("no_candidates");
    expect(text).not.toContain("no license file exists");
    const unknownFile = repository();
    unknownFile.files[0]!.license = null;
    unknownFile.fileSelection = {
      status: "selected",
      blockers: [],
      incompleteReads: [],
    };
    const unknown = formatPackageLicense(
      identity(assessment({ repositoryEvidence: unknownFile })),
      { syntax: "mcp", verbose: true },
    );
    expect(unknown.headline).toBe("License not identified");
    expect(unknown.evidence).toContain("Detection: not identified");
    expect(unknown.evidence).toContain(hash);
    expect(unknown.evidence).toContain(
      `read target="github:example/library@${sha}"`,
    );
  });

  it("groups only empty absent observations with the same attribution and keeps originals complete", () => {
    const evidence = publisher();
    const absent = (
      field: string,
      scope: string,
      version: string | null,
      relationship = "CONTEXT",
    ) => ({
      relationship,
      observation: {
        source: "pypi_metadata",
        scope,
        field,
        version,
        statements: [],
        relation: "SINGLE",
        status: "ABSENT",
        mavenLicenses: null,
      },
      interpretation: {
        syntax: "spdx",
        status: "ABSENT",
        expression: null,
        interpretationMethods: [],
        issues: [],
      },
    });
    evidence.observations = [
      absent("license_expression", "RELEASE", "1.2.3"),
      absent("license", "RELEASE", "1.2.3"),
      absent("classifiers", "RELEASE", "1.2.3"),
      absent("license", "PACKAGE", null),
      absent("classifiers", "PACKAGE", null),
      absent("license", "RELEASE", "1.2.2", "CONTROLLING"),
      {
        ...absent("license", "PACKAGE", null),
        observation: {
          ...absent("license", "PACKAGE", null).observation,
          status: "PRESENT",
          statements: [`α original\nsecond line ${"complete ".repeat(80)}`],
        },
      },
    ];
    const info = assessment({ publisherEvidence: evidence });
    const before = JSON.stringify(info);
    const text = formatPackageLicense(identity(info), {
      syntax: "cli",
      verbose: true,
      width: 44,
    }).evidence;
    expect(text.match(/Absent fields/g)).toHaveLength(3);
    expect(text.replace(/\s+/g, " ")).toContain(
      "license_expression, license, classifiers",
    );
    expect(text).toContain("1.2.3");
    expect(text).toContain("1.2.2");
    expect(text).toContain("CONTROLLING");
    expect(text).toContain("α original");
    expect(text).toContain(`second line ${"complete ".repeat(80)}`);
    expect(JSON.stringify(info)).toBe(before);
  });

  it("preserves source roles, references and native originals while neutralizing terminal controls", () => {
    const evidence = publisher();
    evidence.npmLicensing = {
      source: "npm_manifest",
      scope: "RELEASE",
      captureStatus: "present",
      manifestPath: "package.json",
      original: { license: ["mit", null, { custom: "α\nβ" }] },
      references: [
        {
          pointer: "/license/2/url",
          url: "https://example.test/terms",
          omissionReason: null,
          readStatus: "not_read",
        },
      ],
    };
    evidence.fileReferences = {
      source: "pypi_metadata",
      scope: "RELEASE",
      captureStatus: "present",
      coverage: "complete",
      version: "1.2.3",
      manifestPath: null,
      metadataUrl: "https://pypi.org/pypi/example/1.2.3/json",
      references: [
        {
          role: "license_file",
          field: "license_files",
          readStatus: "missing",
          value: "LICENSE",
          valueOmissionReason: null,
        },
      ],
    };
    const info = assessment({
      explanation: "Backend \u001b[31mreason\u001b[0m α.",
      publisherEvidence: evidence,
      sourceEvidence: {
        provider: "pkg_go_dev",
        method: "licensecheck",
        url: "https://pkg.go.dev/example?licenses=true",
        checkedAt: time,
        status: "ambiguous",
        files: [{ path: "LICENSE", detectedLicenses: ["MIT", "", "MIT"] }],
      },
      pubScoreEvidence: {
        provider: "pub_dev",
        method: "score_tags",
        name: "example",
        url: "https://pub.dev/api/packages/example/score",
        scope: "PACKAGE",
        checkedAt: time,
        status: "classified",
        tags: ["license:mit"],
        identifiers: ["MIT"],
        lastAttemptAt: time,
        lastAttemptStatus: "unavailable",
      },
    });
    const before = JSON.stringify(info);
    const presentation = formatPackageLicense(identity(info), {
      syntax: "mcp",
      verbose: true,
      width: 45,
    });
    expect(presentation.text).toContain("Backend reason α.");
    expect(presentation.text).not.toContain("\u001b");
    const text = presentation.evidence;
    for (const value of [
      "Native npm originals",
      '"custom": "α\\nβ"',
      "not_read",
      "missing",
      "Provider detections",
      '["MIT","","MIT"]',
      "Pub package context",
      "license:mit",
    ])
      expect(text).toContain(value);
    expect(text).not.toContain("\u001b");
    expect(text).toContain("Last score attempt: unavailable");
    expect(text).not.toContain(`Last score attempt: unavailable at ${time}`);
    expect(JSON.stringify(info)).toBe(before);
  });
});

it("retains qualified Go source conclusions, manifest locators and inherited Maven originals", () => {
  const repo = repository();
  repo.registry = "GO";
  repo.name = "example.org/module";
  repo.conclusion = {
    expression: "MIT AND BSD-3-Clause",
    method: "whole_module",
    statementPath: "go.mod",
    readTarget: repo.files[0]!.readTarget,
    qualifications: [
      {
        kind: "SUBDIRECTORY",
        expression: "BSD-3-Clause",
        scopeDescription: "Nested package only\nnot a root grant",
      },
    ],
  };
  repo.manifests = [
    {
      path: "go.mod",
      nativeName: "go",
      name: repo.name,
      version: "v1.2.3",
      readTarget: repo.files[0]!.readTarget,
      fileReferences: null,
      originals: [
        {
          field: "license",
          authoredState: "PRESENT",
          path: "go.mod",
          state: "PRESENT",
          values: ["Opaque original"],
          readTarget: repo.files[0]!.readTarget,
          declaringPath: "parent/go.mod",
          declaringField: "license",
          declaringReadTarget: repo.files[0]!.readTarget,
          valueOmissionReason: null,
          npmLicensing: null,
        },
      ],
    },
  ];
  const pub = publisher();
  pub.observations = [
    {
      relationship: "CONTEXT",
      observation: {
        source: "maven_pom",
        scope: "RELEASE",
        field: "licenses",
        version: "1.2.3",
        statements: [],
        relation: "LIST",
        status: "PRESENT",
        mavenLicenses: {
          complete: false,
          diagnostics: [
            { code: "PARENT_UNAVAILABLE", field: "parent", declaringPom: null },
          ],
          entries: [
            {
              original: {
                name: `\${license.name}`,
                url: `\${license.url}`,
                distribution: "repo",
                comments: "Original\nUnicode © terms",
              },
              resolved: {
                name: "MIT",
                url: "https://example.test/terms",
                distribution: "repo",
                comments: null,
              },
              declaringPom: {
                groupId: "org.example",
                artifactId: "parent",
                version: "1.0",
                repositoryId: "central",
                section: "licenses",
                index: 0,
              },
              diagnostics: [
                { code: "UNRESOLVED", field: "comments", declaringPom: null },
              ],
            },
          ],
        },
      },
      interpretation: {
        expression: null,
        status: "UNRECOGNIZED",
        syntax: "MAVEN",
        interpretationMethods: [],
        issues: [{ code: "UNRESOLVED", offset: 0, identifier: null }],
      },
    },
  ];
  const info = assessment({ repositoryEvidence: repo, publisherEvidence: pub });
  const before = structuredClone(info);
  const output = formatPackageLicense(identity(info), {
    syntax: "cli",
    verbose: true,
    width: 60,
  });
  expect(output.headline).toBe("License not identified");
  for (const value of [
    "Independent source conclusion: MIT AND BSD-3-Clause",
    "Source qualification (kind: SUBDIRECTORY): BSD-3-Clause",
    "Nested package only",
    "Opaque original",
    "Declaring path: parent/go.mod",
    "org.example:parent@1.0",
    "entry 0",
    `\${license.name}`,
    `\${license.url}`,
    "Unicode © terms",
    "Maven comments: UNRESOLVED",
    "Maven parent: PARENT_UNAVAILABLE",
    "at offset 0",
  ])
    expect(output.evidence.replace(/\s+/g, " ")).toContain(value);
  expect(info).toEqual(before);
  expect(output.evidence.match(/Read: /g)).toHaveLength(5);
  repo.manifests[0]!.originals[0]!.readTarget = {
    ...repo.manifests[0]!.readTarget,
    selector: "original",
  };
  const distinct = formatPackageLicense(identity(info), {
    syntax: "cli",
    verbose: true,
  });
  expect(distinct.evidence).toContain("--selector 'original'");
  expect(distinct.evidence.match(/Read: /g)).toHaveLength(6);
});

it("retains control-bearing locators after final text sanitation without changing machine evidence", () => {
  const repo = repository();
  const action = {
    ...repo.files[0]!.readTarget,
    path: "-LICENSE\nTERMS",
    selector: "Terms\u001b[31m",
  };
  repo.files[0]!.readTarget = action;
  const info = assessment({ repositoryEvidence: repo });
  const before = JSON.stringify(info);
  const cli = formatPackageLicense(identity(info), {
    syntax: "cli",
    verbose: true,
  }).evidence;
  expect(cli).toContain(
    "--selector $'Terms\\x1b[31m' -- $'-LICENSE\\x0aTERMS'",
  );
  expect(cli).not.toContain("\u001b");
  expect(JSON.stringify(info)).toBe(before);
  const controls = String.fromCharCode(
    ...Array.from({ length: 33 }, (_, index) => 0x7f + index),
  );
  const mcpAction = {
    ...action,
    target: `${action.target}${controls}`,
    path: `${action.path}${controls}例え`,
    selector: `${action.selector}${controls}"quoted"`,
  };
  repo.files[0]!.readTarget = mcpAction;
  const beforeMcp = JSON.stringify(info);
  const mcp = formatPackageLicense(identity(info), {
    syntax: "mcp",
    verbose: true,
  }).evidence;
  const read = mcp.split("\n").find((line) => line.startsWith("Read:"))!;
  const argumentsByName = Object.fromEntries(
    [...read.matchAll(/(\w+)=("(?:\\.|[^"\\])*")/g)].map((match) => [
      match[1],
      JSON.parse(match[2]!),
    ]),
  );
  expect(argumentsByName).toEqual({
    target: mcpAction.target,
    path: mcpAction.path,
    selector: mcpAction.selector,
  });
  expect(read).not.toMatch(/[\u007f-\u009f]/);
  expect(JSON.stringify(info)).toBe(beforeMcp);
});

it.each(["cli", "mcp"] as const)(
  "offers compact details only for unresolved or unavailable answers in %s",
  (syntax) => {
    expect(
      formatPackageLicense(
        identity(assessment({ identifiedExpression: "MIT" })),
        { syntax },
      ).text,
    ).not.toContain("License details");
    for (const info of [
      assessment(),
      assessment({ kind: "CONTEXT", releaseValue: undefined }),
      assessment({ kind: "UNKNOWN_ORIGIN" }),
      undefined,
    ]) {
      expect(formatPackageLicense(identity(info), { syntax }).text).toContain(
        "License details:",
      );
    }
  },
);

it("labels capture concepts, trust facts and unfamiliar interpretations without internal counters or repeated dates", () => {
  const pub = publisher();
  pub.observations = [
    {
      relationship: "CONTROLLING",
      observation: {
        source: "registry",
        scope: "RELEASE",
        field: "license",
        version: "1.2.3",
        statements: ["MIT"],
        relation: "SINGLE",
        status: "PRESENT",
        mavenLicenses: null,
      },
      interpretation: {
        expression: "MIT",
        status: "EXPRESSION",
        syntax: "spdx",
        interpretationMethods: ["EXPRESSION"],
        issues: [],
      },
    },
  ];
  const repo = repository();
  const info = assessment({ publisherEvidence: pub, repositoryEvidence: repo });
  const output = formatPackageLicense(identity(info), {
    syntax: "cli",
    verbose: true,
    width: 120,
  });
  expect(output.text).not.toContain("Publisher declarations");
  expect(output.evidence).toContain(
    "coverage: COMPLETE; capture: PRESENT; declaration: UNRECOGNIZED",
  );
  expect(output.evidence).toContain("Reason: PUBLISHER_RELEASE_METADATA");
  expect(output.evidence).toContain(
    "Source assessment: evaluated under current rules",
  );
  expect(output.evidence).toContain("Published artifact: not verified");
  expect(output.evidence).not.toContain("native capture");
  expect(output.evidence).not.toContain("contract 7");
  expect(output.evidence).not.toContain("mode git");
  expect(output.evidence).toContain("Subject: npm:@example/library@1.2.3");
  expect(output.evidence.split(time).length - 1).toBe(1);
  expect(output.evidence).toContain("Last source attempt: analysis_limit");
  expect(output.evidence).toContain(
    "Interpreted expression: MIT (status: EXPRESSION; syntax: spdx; relation: SINGLE)",
  );
  expect(output.evidence).not.toContain("Methods: EXPRESSION");
  repo.currentContract = false;
  repo.artifactVerification = "future_artifact_state";
  repo.lastAttemptAt = "2026-12-05T00:00:00Z";
  pub.captureStatus = "FUTURE_CAPTURE";
  pub.observations[0]!.interpretation.status = "FUTURE_STATUS";
  pub.observations[0]!.interpretation.syntax = "future_syntax";
  pub.observations[0]!.interpretation.interpretationMethods = [
    "EXPRESSION",
    "future_method",
  ];
  const future = formatPackageLicense(identity(info), {
    syntax: "mcp",
    verbose: true,
  }).evidence;
  expect(future).toContain("historical capture; no current conclusion");
  expect(future).toContain(
    "Published artifact verification: future_artifact_state",
  );
  expect(future.replace(/\s+/g, " ")).toContain(
    "methods: EXPRESSION, future_method",
  );
  expect(future).toContain("capture: FUTURE_CAPTURE");
  expect(future).toContain("status: FUTURE_STATUS");
  expect(future).toContain("syntax: future_syntax");
  expect(future).toContain("2026-12-05T00:00:00Z");
});

it("retains the selected empty observation in its precise absence group", () => {
  const pub = publisher();
  const absent = (field: string) => ({
    relationship: "CONTROLLING",
    observation: {
      source: "registry",
      scope: "RELEASE",
      field,
      version: "1.2.3",
      statements: [],
      relation: "SINGLE",
      status: "ABSENT",
      mavenLicenses: null,
    },
    interpretation: {
      expression: null,
      status: "ABSENT",
      syntax: "spdx",
      interpretationMethods: [],
      issues: [],
    },
  });
  pub.observations = [absent("licenses"), absent("license_file")];
  const info = assessment({
    publisherEvidence: pub,
    selectedObservationIndex: 0,
  });
  const before = JSON.stringify(info);
  const output = formatPackageLicense(identity(info), {
    syntax: "cli",
    verbose: true,
    width: 40,
  }).evidence;
  expect(output.match(/Absent fields/g)).toHaveLength(1);
  expect(output).toContain(
    "licenses, license_file (selected observation: licenses)",
  );
  expect(JSON.stringify(info)).toBe(before);
  const lines = output.split("\n");
  const heading = lines.slice(
    lines.findIndex((line) => line.startsWith("Absent fields")),
    lines.findIndex((line) => line.startsWith("Fields:")),
  );
  expect(heading.length).toBeGreaterThan(1);
  for (const line of heading) expect(line.length).toBeLessThanOrEqual(40);
  expect(heading.join(" ")).toContain(
    "source: registry; scope: RELEASE; version: 1.2.3; relationship: CONTROLLING",
  );
  const field = `  long  ${"field ".repeat(12)} `;
  pub.observations[0]!.observation.field = field;
  const rawBefore = JSON.stringify(info);
  const exact = formatPackageLicense(identity(info), {
    syntax: "cli",
    verbose: true,
    width: 40,
  }).evidence;
  expect(exact.split("\n")).toContain(
    `Fields: ${field}, license_file (selected observation: ${field})`,
  );
  expect(JSON.stringify(info)).toBe(rawBefore);
});

it("preserves exact whitespace and long path and field locators independently of prose width", () => {
  const path = `  nested  ${"long path ".repeat(12)}LICENSE  `;
  const repo = repository();
  repo.root = path;
  repo.files[0]!.path = path;
  repo.files[0]!.readTarget.path = path;
  repo.fileSelection!.blockers[0]!.path = path;
  repo.fileSelection!.incompleteReads[0]!.path = path;
  repo.manifests = [
    {
      path,
      name: "example",
      nativeName: "npm",
      version: "1.2.3",
      readTarget: repo.files[0]!.readTarget,
      fileReferences: null,
      originals: [
        {
          field: path,
          authoredState: null,
          declaringPath: path,
          declaringField: path,
          declaringReadTarget: null,
          valueOmissionReason: null,
          path,
          state: "PRESENT",
          values: [],
          readTarget: repo.files[0]!.readTarget,
          npmLicensing: null,
        },
      ],
    },
  ];
  const info = assessment({
    repositoryEvidence: repo,
    publisherEvidence: {
      ...publisher(),
      fileReferences: {
        source: "source",
        scope: "RELEASE",
        captureStatus: "PRESENT",
        coverage: "COMPLETE",
        version: "1.2.3",
        manifestPath: path,
        metadataUrl: null,
        references: [
          {
            role: "license",
            field: path,
            readStatus: "missing",
            value: null,
            valueOmissionReason: null,
          },
        ],
      },
      npmLicensing: {
        source: "source",
        scope: "RELEASE",
        captureStatus: "PRESENT",
        manifestPath: path,
        original: null,
        references: [
          {
            pointer: path,
            url: null,
            readStatus: "missing",
            omissionReason: null,
          },
        ],
      },
      archiveEvidence: {
        archiveUrl: "https://example.test/archive",
        metadataPath: path,
        sha256: hash,
        checksumMatches: false,
        checkedAt: time,
        lastAttemptAt: time,
        lastAttemptStatus: "captured",
      },
    },
    sourceEvidence: {
      provider: "provider",
      method: "method",
      url: "https://example.test",
      checkedAt: time,
      status: "unknown",
      files: [{ path, detectedLicenses: [] }],
    },
  });
  const before = JSON.stringify(info);
  const output = formatPackageLicense(identity(info), {
    syntax: "cli",
    verbose: true,
    width: 35,
  }).evidence;
  for (const label of [
    "Source root",
    "File",
    "Blocker",
    "Incomplete read",
    "Manifest",
    "Original field",
    "Context path",
    "Declaring path",
    "Declaring field",
    "Provider file",
    "Reference manifest",
    "Reference field",
    "npm manifest",
    "Reference pointer",
    "Hex archive metadata",
  ])
    expect(output.split("\n")).toContain(`${label}: ${path}`);
  expect(output).toContain(`'${path}'`);
  expect(output).toContain("Last archive attempt: captured");
  expect(output).not.toContain(`Last archive attempt: captured at ${time}`);
  expect(JSON.stringify(info)).toBe(before);
});
