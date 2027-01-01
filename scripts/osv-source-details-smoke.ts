/** Focused authenticated dev validation of full source evidence on both transports. */
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import type {
  OsvSourceDetails,
  VulnerabilitySourceEntry,
} from "@githits/core-internal";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { LeanVulnerabilityReport } from "../packages/mcp/src/shared/package-vulnerabilities-response.js";
import type { VulnsResponse } from "../src/commands/vulns-response.js";

if (process.env.GITHITS_ENV !== "dev")
  throw new Error("Run with GITHITS_ENV=dev.");
for (const name of [
  "GITHITS_MCP_URL",
  "GITHITS_API_URL",
  "GITHITS_CODE_NAV_URL",
  "GITHITS_ACCOUNTS_URL",
]) {
  if (process.env[name])
    throw new Error(`Unset ${name} for canonical dev verification.`);
}
const target = "npm:minimatch@10.2.1";
const cliEntry = fileURLToPath(new URL("../src/cli.ts", import.meta.url));

async function cli(args: string[]): Promise<string> {
  const child = Bun.spawn(["bun", cliEntry, ...args], {
    env: { ...process.env, GITHITS_DISABLE_SKILL_UPDATE: "1" },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exit] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  assert.equal(exit, 0, `CLI command failed: ${stderr}`);
  return stdout;
}
interface SourceReport extends LeanVulnerabilityReport {
  sourceDetails: Array<VulnerabilitySourceEntry & { source: OsvSourceDetails }>;
}
function check(
  report: LeanVulnerabilityReport,
): asserts report is SourceReport {
  assert(
    report.sourceDetails && report.sourceDetails.length > 3,
    "Need multiple source pages",
  );
  for (const entry of report.sourceDetails) {
    assert(entry.source && !entry.error, "Source must be available");
    assert.equal(entry.advisoryId, entry.source.osvId);
    assert(entry.source.schemaVersion);
    assert(Array.isArray(entry.source.credits));
    assert(Array.isArray(entry.source.relatedIds));
    assert(Array.isArray(entry.source.upstreamIds));
    assert(entry.source.modifiedAt);
  }
}
const advisoryIds = (report: LeanVulnerabilityReport): string[] =>
  (report.advisories ?? []).map(({ id }) => {
    assert(id, "Every advisory needs an ID");
    return id;
  });
const packageReport = async (
  ...flags: string[]
): Promise<LeanVulnerabilityReport> =>
  JSON.parse(
    await cli(["pkg", "vulns", target, "--scope", "all", ...flags, "--json"]),
  );
const compact = await packageReport();
const verbose = await packageReport("--verbose");
const full = await packageReport("--details");
check(full);
assert.deepEqual(
  full.sourceDetails.map((entry) => entry.advisoryId).sort(),
  advisoryIds(full).sort(),
  "Every package advisory needs one source report",
);
const { sourceDetails: _, related, ...assessment } = full;
assert(related, "Related connection must be present");
assert.equal(related.sourceDetails?.length, related.advisories.length);
const { sourceDetails: _relatedSources, ...relatedAssessment } = related;
assert.deepEqual(
  { ...assessment, related: relatedAssessment },
  verbose,
  "Source reports must be the only difference from --verbose",
);
// Default JSON leaves provenance out, so only its findings must agree.
assert.equal(compact.sourceDetails, undefined);
assert.deepEqual(advisoryIds(compact), advisoryIds(full));
assert.equal(compact.summary.total, full.summary.total);
assert.deepEqual(compact.summary.bySeverity, full.summary.bySeverity);
assert.deepEqual(compact.upgradePaths, full.upgradePaths);
const text = await cli(["pkg", "vulns", target, "--scope", "all", "--details"]);
let osvRecords = 0;
let bothRecords = 0;
for (const entry of full.sourceDetails) {
  const source = entry.source;
  const direct: VulnsResponse = JSON.parse(
    await cli(["vulns", source.osvId, "--verbose", "--json"]),
  );
  const result = direct.results[0];
  assert.equal(result?.status, "success");
  if (result.advisory && result.advisory.url !== source.sourceUrl) {
    // OSV and the project both have a record, and this finding cites the
    // project's. The lookup does not return the text of that one.
    assert.match(source.sourceUrl, /^https:\/\/github\.com\/.+\/advisories\//);
    bothRecords++;
  } else if (result.advisory) {
    osvRecords++;
    assert.equal(result.advisory.explanation, source.details);
    assert.equal(result.advisory.schemaVersion, source.schemaVersion);
    assert.equal(result.advisory.modifiedAt, source.modifiedAt);
  } else {
    // Published by the project only: the lookup says OSV has no record and
    // returns the publisher's text, cut and flagged when it is long.
    assert(
      result.diagnostics?.some(
        ({ code, section }) => code === "NOT_FOUND" && section === "ADVISORY",
      ),
      `${source.osvId} has no OSV record and no reason`,
    );
    const published = result.advisoryResult?.advisory;
    assert(published?.explanation, `No publisher text for ${source.osvId}`);
    assert.equal(published.modifiedAt, source.modifiedAt);
    if (published.detailsTruncated)
      assert(
        source.details?.startsWith(published.explanation) &&
          source.details.length > published.explanation.length,
        `The source report of ${source.osvId} must go on past the cut text`,
      );
    else assert.equal(published.explanation, source.details);
  }
  if (source.details) {
    const normalizedLines = source.details
      .split(/\r\n|\r|\n/)
      .map((line) => line.replace(/\t/g, "    "));
    for (const line of normalizedLines)
      if (line)
        assert(text.includes(line), `Missing body line for ${source.osvId}`);
  }
}
assert(osvRecords > 0, "Need at least one advisory with an OSV record");
const projectOnly = full.sourceDetails.length - osvRecords - bothRecords;
assert(projectOnly > 0, "Need at least one project-only advisory");
const env = Object.fromEntries(
  Object.entries(process.env).filter(
    (pair): pair is [string, string] => pair[1] !== undefined,
  ),
);
env.GITHITS_DISABLE_SKILL_UPDATE = "1";
const transport = new StdioClientTransport({
  command: "bun",
  args: [cliEntry, "mcp", "start"],
  env,
  stderr: "pipe",
});
const client = new Client({
  name: "osv-source-details-smoke",
  version: "1.0.0",
});
try {
  await client.connect(transport);
  const response = await client.callTool({
    name: "pkg_vulns",
    arguments: {
      target,
      advisory_scope: "all",
      details: true,
      format: "json",
    },
  });
  assert(!response.isError);
  const content = response.content as Array<{ type: string; text?: string }>;
  const first = content[0];
  assert(first?.type === "text" && typeof first.text === "string");
  const mcp: LeanVulnerabilityReport = JSON.parse(first.text);
  check(mcp);
  assert.deepEqual(mcp, full);
  const responseText = await client.callTool({
    name: "pkg_vulns",
    arguments: { target, advisory_scope: "all", details: true },
  });
  assert(!responseText.isError);
  const textBlock = (
    responseText.content as Array<{ type: string; text?: string }>
  )[0];
  assert(textBlock?.type === "text" && typeof textBlock.text === "string");
  const mcpText = textBlock.text;
  for (const entry of full.sourceDetails) {
    assert(mcpText.includes(entry.source.osvId));
    if (entry.source.details)
      for (const line of entry.source.details.split(/\r\n|\r|\n/))
        if (line) assert(mcpText.includes(line.replace(/\t/g, "    ")));
  }
  const compactResponse = await client.callTool({
    name: "pkg_vulns",
    arguments: { target, advisory_scope: "all" },
  });
  assert(!compactResponse.isError);
  const compactBlock = (
    compactResponse.content as Array<{ type: string; text?: string }>
  )[0];
  assert(
    compactBlock?.type === "text" && typeof compactBlock.text === "string",
  );
  assert(
    compactBlock.text.includes("Use details=true for full advisory texts"),
  );
  assert(!compactBlock.text.includes("githits vulns"));
} finally {
  await client.close();
}
console.log(
  JSON.stringify({
    status: "passed",
    target,
    affected: full.summary.total,
    sources: full.sourceDetails.length,
    osvRecords,
    bothRecords,
    projectOnly,
    markdownLengths: full.sourceDetails.map(
      (entry) => entry.source.details?.length ?? 0,
    ),
    cliMcpParity: true,
    directBodiesMatch: true,
  }),
);
