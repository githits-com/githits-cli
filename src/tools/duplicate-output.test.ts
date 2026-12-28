import { describe, expect, it } from "bun:test";
import { brotliDecompressSync } from "node:zlib";
import {
  type VulnerabilityWireRequest,
  vulnerabilityWireHarness,
} from "./vulnerability-wire-test-helpers.js";

// Complete backend responses for the reports below, recorded on 2026-12-28 and
// keyed by operation, detailed selection and variables. Decompress the file
// with any brotli tool to read them.
const responses: Record<string, unknown> = JSON.parse(
  brotliDecompressSync(
    await Bun.file(
      `${import.meta.dir}/fixtures/duplicate-output.json.br`,
    ).bytes(),
  ).toString(),
);

function respond({ query, variables }: VulnerabilityWireRequest): unknown {
  const { outsideComponents, ...rest } = variables as Record<string, unknown>;
  const key = JSON.stringify([
    /query (\w+)/.exec(query)?.[1],
    query.includes("memberPaths"),
    Object.entries(rest).sort(),
  ]);
  const response = responses[key];
  if (!response) throw new Error(`No recorded response for ${key}`);
  return response;
}

const targets = [
  "pypi:memray@1.21.0",
  "pypi:cryptography@42.0.0",
  "pypi:pymssql@2.4.8",
  "pypi:lxml@5.3.0",
  "pypi:psycopg2-binary@2.9.13",
  "pypi:pillow@10.0.0",
  "pypi:opencv-python@4.10.0.84",
  "maven:com.google.guava:guava@31.1-android",
];

/**
 * Repeats that wait for a backend field. The check's text names one
 * architecture, and nothing else in the response ties the checks together.
 */
const waiting =
  /^(?:Check incomplete|OpenSSL 3\.5\.7) \(<platform>\): The current .* <arch> catalogs do not publish/;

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
      /^File: |of these advisories|^Undecided: |^(?:CVE|GHSA)-\S+ requires /.test(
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
  sections: (text: string) => string[] = (text) => [text],
): Promise<string[]> {
  const text = await atWidth(100_000, () => cli({ verbose }));
  const found = sections(text).flatMap(repeats);
  expect(found.filter((line) => !waiting.test(line))).toEqual([]);
  expect(
    extraRepeats(
      await mcp({ verbose }),
      await atWidth(80, () => cli({ verbose })),
    ),
  ).toEqual([]);
  return found;
}

describe("duplicate output (recorded reports)", () => {
  for (const verbose of [false, true]) {
    const mode = verbose ? "verbose" : "default";
    it.each(targets)(`${mode} text says each fact once: %s`, async (target) => {
      const found = await expectNoRepeats(
        vulnerabilityWireHarness(target, respond),
        verbose,
      );
      // Delete the exception once this no longer holds.
      expect(found).toHaveLength(target.includes("psycopg2") ? 1 : 0);
    });

    it(`${mode} batch text says each fact once per target`, async () => {
      let sections = 0;
      await expectNoRepeats(
        vulnerabilityWireHarness(targets, respond),
        verbose,
        (text) => {
          const parts = text
            .split(/^\[\d+\] (?=\w+:\S+$)/m)
            .map((part) => part.replace(/^ {2}/gm, ""));
          sections = parts.length - 1;
          return parts;
        },
      );
      expect(sections).toBe(targets.length);
    });

    it.each(targets)(
      `${mode} package info says each fact once: %s`,
      async (target) => {
        // Default text was recorded for the latest release.
        const spec = verbose ? target : target.replace(/@[^@]*$/, "");
        const { info } = vulnerabilityWireHarness(spec, respond);
        // This text has a fixed width, so its paragraphs are joined here.
        const text = (await info({ verbose })).replace(
          /(?<=\n( +)\S.*)\n\1(?=[a-z])/g,
          " ",
        );
        expect(text).toContain(spec.split(/[:@]/)[1] ?? spec);
        expect(repeats(text).filter((line) => !waiting.test(line))).toEqual([]);
      },
    );
  }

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
