import { describe, expect, it } from "bun:test";
import recorded from "./fixtures/duplicate-output.json" with { type: "json" };
import {
  type VulnerabilityWireRequest,
  vulnerabilityWireHarness,
} from "./vulnerability-wire-test-helpers.js";

/** Backend responses of 2026-12-28, without the fields that no text uses. */
interface Recorded {
  operation: string;
  /** The selection of verbose text. */
  detailed: boolean;
  variables: Record<string, unknown>;
  response: { data: Record<string, unknown> };
}

function respond({ query, variables }: VulnerabilityWireRequest): unknown {
  const { outsideComponents, ...rest } = variables as Record<string, unknown>;
  const found = (recorded as unknown as Recorded[]).find(
    ({ operation, detailed, variables }) =>
      operation === /query (\w+)/.exec(query)?.[1] &&
      detailed === query.includes("memberPaths") &&
      Bun.deepEquals(variables, rest),
  );
  if (!found) throw new Error(`No recorded response: ${JSON.stringify(rest)}`);
  return found.response;
}

const PYMSSQL = "pypi:pymssql@2.4.8";
const PSYCOPG2 = "pypi:psycopg2-binary@2.9.13";
const GUAVA = "maven:com.google.guava:guava@31.1-android";

/**
 * A repeat that waits for a backend field. The check's text names one
 * architecture, and nothing else in the response ties the checks together.
 */
const waiting =
  /^Check incomplete \(<platform>\): The current .* <arch> catalogs do not publish/;

const PLATFORM = /\b(?:manylinux|musllinux|macosx|win)[\w.]*/;
const PLATFORMS = new RegExp(
  `${PLATFORM.source}(?:, ${PLATFORM.source})*`,
  "g",
);
const ARCHITECTURES =
  /\b(?:x86_64|aarch64|arm64|amd64|i686)\b(?:, (?:x86_64|aarch64|arm64|amd64|i686)\b)*/g;
const ADVISORY = /\b(?:CVE|GHSA|PYSEC|OSV|CURL-CVE)-[\w-]+/g;
/** A component row or group, which has its platforms after its version. */
const COMPONENT = new RegExp(
  `^(.*?) \\((?:${PLATFORM.source}|any platform|\\d+ platforms)`,
);

/** An advisory's own row: after its severity, or before it in a component. */
const ADVISORY_HEADING =
  /^(?:[a-z]+ +(?=GHSA|CVE|PYSEC|OSV)|(?=\S+ (?:\[[\d,]+\] )?\| ))(?<id>\S+-\S+)/;

/** Lines, with the files of a row as one line. */
function statements(text: string): { line: string; indent: number }[] {
  const all: { line: string; indent: number }[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    const last = all.at(-1);
    if (last && line.startsWith("File: ") && last.line.startsWith("File: "))
      last.line += ` ${line}`;
    else all.push({ line, indent: raw.length - raw.trimStart().length });
  }
  return all;
}

/**
 * The statements of an unwrapped report about one release that it has made
 * before: the same line, the same but for the platform, or the same IDs.
 *
 * What is under an advisory's own heading is about that advisory. Reasons,
 * their next steps, IDs and files are about one component version, of the
 * release or of one suggested upgrade.
 */
function repeats(text: string): string[] {
  const seen = new Set<string>();
  const found: string[] = [];
  let release = "";
  let component = "";
  let advisory: { id: string; indent: number } | undefined;
  const all = statements(text);
  for (const [index, { line, indent }] of all.entries()) {
    if (!line) continue;
    const upgrade = /^Upgrades? to .*/.exec(line)?.[0];
    if (upgrade || !indent) release = upgrade ?? "";
    const named = COMPONENT.exec(line)?.[1];
    if (named && !named.startsWith("Check incomplete")) component = named;
    if (advisory && indent <= advisory.indent) advisory = undefined;
    const heading = ADVISORY_HEADING.exec(line)?.groups?.id;
    if (heading) advisory = { id: heading, indent };

    const list = line.startsWith("IDs: ");
    const ids = [...new Set(line.match(ADVISORY))];
    if (line.length < 40 || (list && ids.length < 3)) continue;
    const said = list
      ? `IDs: ${ids.sort().join()}`
      : line.replace(PLATFORMS, "<platform>").replace(ARCHITECTURES, "<arch>");
    const reason = /^\d+: /;
    const ownText =
      list ||
      named !== undefined ||
      reason.test(line) ||
      reason.test(all[index + 1]?.line ?? "") ||
      /^File: |^Also\b|of these advisories|^Undecided: |^(?:CVE|GHSA)-\S+ requires /.test(
        said,
      );
    const about = advisory?.id ?? (ownText ? `${release} ${component}` : "");
    const key = `${about} ${said}`;
    if (seen.has(key)) found.push(said);
    seen.add(key);
  }
  return found;
}

async function atWidth<T>(width: number, run: () => Promise<T>): Promise<T> {
  const columns = process.stdout.columns;
  process.stdout.columns = width;
  try {
    return await run();
  } finally {
    process.stdout.columns = columns;
  }
}

/** Lines that the MCP text has more often than the CLI text of its width. */
function extraRepeats(mcp: string, cli: string): string[] {
  const count = (text: string) =>
    Map.groupBy(
      text.split("\n").filter((line) => line.trim().length >= 40),
      (line) => line,
    );
  const known = count(cli);
  return [...count(mcp)].flatMap(([line, { length }]) =>
    length > Math.max(1, known.get(line)?.length ?? 0) ? line : [],
  );
}

/** Every text of the MCP tool or the CLI, which differ only in their hints. */
async function expectNoRepeats(
  { cli, mcp }: ReturnType<typeof vulnerabilityWireHarness>,
  verbose: boolean,
): Promise<string[]> {
  const text = await atWidth(100_000, () => cli({ verbose }));
  const found = repeats(text);
  expect(found.filter((line) => !waiting.test(line))).toEqual([]);
  expect(
    extraRepeats(
      await mcp({ verbose }),
      await atWidth(80, () => cli({ verbose })),
    ),
  ).toEqual([]);
  return found;
}

/** The text at a width that wraps nothing. */
const wide = (target: string, verbose: boolean): Promise<string> =>
  atWidth(100_000, () =>
    vulnerabilityWireHarness(target, respond).cli({ verbose }),
  );

interface Member {
  path: string;
  distributionOrigins: { memberPaths: string[] }[];
}
interface RecordedRow {
  component: string;
  componentVersion: string;
  platform: string;
  distributionOrigins:
    | {
        packageName: string;
        release: string;
        architecture: string;
        memberPaths: string[];
      }[]
    | null;
  reasons: { summary: string; nextStep: string; advisoryIds: string[] }[];
}
interface RecordedSecurity {
  bundledAdvisoryGroups: {
    component: string;
    componentVersion: string;
    platform: string;
    componentAdvisories: { advisoryId: string }[];
  }[];
  componentCoverage: RecordedRow[];
  bundledAdvisories: {
    entries: {
      osvId: string;
      evidence: {
        entries: {
          sourcePublisher: string;
          assessmentStatus: string;
          bundledArtifact: { platform: string; members: Member[] };
        }[];
      };
    }[];
  };
}

/** What the backend sent for one package, from the page that has `field`. */
function sent<K extends keyof RecordedSecurity>(
  name: string,
  field: K,
  detailed: boolean,
): RecordedSecurity[K] {
  for (const entry of recorded as unknown as Recorded[]) {
    const { security } = (entry.response.data.packageVulnerabilities ?? {}) as {
      security?: RecordedSecurity;
    };
    if (
      entry.variables.name === name &&
      entry.detailed === detailed &&
      security?.[field]
    )
      return security[field];
  }
  throw new Error(`No recorded ${field}`);
}

/** The lines at an indent, each with the deeper lines under it. */
function blocksAt(lines: readonly string[], indent: number): string[][] {
  const blocks: string[][] = [];
  let open = false;
  for (const line of lines) {
    const depth = line.length - line.trimStart().length;
    if (line && depth === indent) blocks.push([]);
    if (line) open = depth === indent || (open && depth > indent);
    else open = false;
    if (open) blocks.at(-1)?.push(line);
  }
  return blocks;
}

/** The blocks of a component version that name its platform. */
function componentBlocks(
  lines: readonly string[],
  { component, componentVersion, platform }: RecordedRow,
): string[][] {
  return blocksAt(lines, 2).filter(([head = ""]) => {
    const start = `  ${component} ${componentVersion} (`;
    const end = head.indexOf(")", start.length);
    return (
      head.startsWith(start) &&
      head.slice(start.length, end).split(", ").includes(platform)
    );
  });
}

describe("duplicate output (recorded reports)", () => {
  it.each([
    [PYMSSQL, false, 0],
    [PYMSSQL, true, 0],
    // Delete the exception once this has none.
    [PSYCOPG2, false, 1],
  ])("repeats no line: %s, verbose %p", async (target, verbose, known) => {
    const found = await expectNoRepeats(
      vulnerabilityWireHarness(target, respond),
      verbose,
    );
    expect(found).toHaveLength(known);
  });

  it.each([false, true])(
    "repeats no line in a batch, verbose %p",
    async (verbose) => {
      await expectNoRepeats(
        vulnerabilityWireHarness([PYMSSQL, GUAVA], respond),
        verbose,
      );
    },
  );

  it("repeats no line in a package overview", async () => {
    const { info } = vulnerabilityWireHarness("pypi:memray", respond);
    // This text has a fixed width, so its paragraphs are joined here.
    const text = (await info()).replace(/(?<=\n( *)\S.*)\n\1(?=[a-z])/g, " ");
    expect(text).toContain("affect this version");
    expect(repeats(text)).toEqual([]);
  });

  it("keeps the platform and publisher of every matched file", async () => {
    const lines = (await wide(PYMSSQL, true)).split("\n");
    const publishers = { CVE_LIST: "CVE List", OSV: "OSV" };
    let matches = 0;
    for (const { osvId, evidence } of sent("pymssql", "bundledAdvisories", true)
      .entries)
      for (const {
        sourcePublisher,
        bundledArtifact,
      } of evidence.entries.filter(
        (entry) => entry.assessmentStatus === "AFFECTED",
      ))
        for (const { path } of bundledArtifact.members) {
          const file = lines.filter((line) => line.includes(`File: ${path} `));
          expect(file).toHaveLength(1);
          expect(file[0]).toContain(`(${bundledArtifact.platform};`);
          const publisher =
            publishers[sourcePublisher as keyof typeof publishers];
          // On the file, or on the advisory that differs from it.
          const own = lines.find((line) => line.startsWith(`    ${osvId} [`));
          expect(`${file[0]} ${own}`).toContain(publisher);
          matches += 1;
        }
    expect(matches).toBeGreaterThan(0);
  });

  it("keeps every platform's files under their build", async () => {
    const lines = (await wide(PYMSSQL, true)).split("\n");
    let files = 0;
    for (const row of sent("pymssql", "componentCoverage", true))
      for (const origin of row.distributionOrigins ?? []) {
        // The builds that the component's own blocks have for the platform.
        const builds = componentBlocks(lines, row)
          .flatMap((block) => blocksAt(block, 4))
          .filter(
            ([head]) =>
              head?.startsWith("    Verified distribution build: ") &&
              head.includes(` ${origin.packageName} ${origin.release} (`) &&
              head.includes(origin.architecture),
          );
        expect(builds).toHaveLength(1);
        for (const path of origin.memberPaths) {
          const own = builds.flat().filter((line) => line.includes(path));
          expect(own).toHaveLength(1);
          expect(own[0]).toMatch(
            new RegExp(`^ {6}File: \\S+ \\(${row.platform}[;)]`),
          );
          files += 1;
        }
      }
    expect(files).toBeGreaterThan(0);
  });

  it("keeps every platform's reasons with their next step and advisories", async () => {
    const lines = (await wide(PYMSSQL, true)).split("\n");
    const possible = lines.indexOf("Possibly affected bundled components");
    const undecided = lines.findIndex((line) =>
      line.startsWith("GitHits could not determine whether "),
    );
    expect(possible).toBeGreaterThan(-1);
    expect(undecided).toBeGreaterThan(possible);
    const rows = sent("pymssql", "componentCoverage", true);
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      const blocks = componentBlocks(lines.slice(undecided), row);
      expect(blocks).toHaveLength(row.reasons.length ? 1 : 0);
      const listed = componentBlocks(lines.slice(possible, undecided), row)
        .flat()
        .flatMap((line): string[] => line.match(ADVISORY) ?? []);
      const reasons = blocksAt(blocks[0] ?? [], 4).flatMap(
        ([step = "", ...own]) =>
          blocksAt(own, 6).flatMap(([head = "", ids = ""]) => {
            const [, count, summary] = /^ {6}(\d+): (.*)$/.exec(head) ?? [];
            if (!count) return [];
            // The one pointer in this report is to the section above.
            const pointed = ids.startsWith(
              `        All ${count} listed above as possibly affecting it.`,
            );
            const advisoryIds = pointed ? listed : (ids.match(ADVISORY) ?? []);
            expect(advisoryIds).toHaveLength(Number(count));
            return {
              summary,
              nextStep: step.trim(),
              advisoryIds: advisoryIds.toSorted(),
            };
          }),
      );
      const byText = (a: object, b: object) =>
        JSON.stringify(a) < JSON.stringify(b) ? -1 : 1;
      expect(reasons.toSorted(byText)).toEqual(
        row.reasons
          .map(({ summary, nextStep, advisoryIds }) => ({
            summary,
            nextStep,
            advisoryIds: advisoryIds.toSorted(),
          }))
          .toSorted(byText),
      );
    }
  });

  it("keeps the advisories of a row folded into another", async () => {
    const lines = (await wide(PSYCOPG2, false)).split("\n");
    const groups = sent("psycopg2-binary", "bundledAdvisoryGroups", false);
    // One an optional feature can disable is in a group of its own.
    const of = (platform: string) =>
      groups
        .filter(
          (group) =>
            group.component === "OpenSSL" &&
            group.componentVersion === "3.5.7" &&
            group.platform === platform,
        )
        .flatMap(({ componentAdvisories }) =>
          componentAdvisories.map(({ advisoryId }) => advisoryId),
        );
    const whole = of("musllinux_1_2_aarch64");
    const folded = of("musllinux_1_2_x86_64");
    const at = lines.findIndex((line) =>
      line.startsWith("  OpenSSL 3.5.7 (musllinux_1_2_aarch64): 38 "),
    );
    const listed: string[] = lines[at + 1]?.match(ADVISORY) ?? [];
    expect(listed.toSorted()).toEqual(whole.toSorted());
    const fold = lines
      .slice(at)
      .find((line) => line.startsWith("    musllinux_1_2_x86_64: "));
    expect(fold).toContain(`${folded.length} of these advisories`);
    const missing: string[] = fold?.match(ADVISORY) ?? [];
    expect(missing).toEqual(whole.filter((id) => !folded.includes(id)));
    expect(folded.filter((id) => !whole.includes(id))).toEqual([]);
  });

  it("finds each kind of repeat", () => {
    const row = (platform: string, extra = "") =>
      `  OpenSSL 3.5.9 (${platform}): 3 advisories, 3 high (highest 7.5)${extra}\n    IDs: CVE-2026-1001, CVE-2026-1002, CVE-2026-1003`;
    expect(repeats(`${row("manylinux_2_28_x86_64")}\n`)).toEqual([]);
    expect(
      repeats(
        `${row("manylinux_2_28_x86_64")}\n${row("musllinux_1_2_x86_64")}`,
      ),
    ).toEqual([
      "OpenSSL 3.5.9 (<platform>): 3 advisories, 3 high (highest 7.5)",
      "IDs: CVE-2026-1001,CVE-2026-1002,CVE-2026-1003",
    ]);
    const step = "    Check the distribution advisories for this release.";
    const reason = "      2: GitHits found no fix record for this package.";
    const rows = (version: string) =>
      `  krb5 ${version} (manylinux_2_28_x86_64)\n${step}\n${reason}`;
    expect(repeats(`${rows("1.21")}\n${rows("1.22")}`)).toEqual([]);
    expect(repeats(`${rows("1.21")}\n${rows("1.21")}`)).toEqual([
      step.trim(),
      reason.trim(),
    ]);
  });
});
