/** Exercise both package-info entry points against an isolated GraphQL fixture. */
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createIsolatedSmokeEnvironment } from "./smoke-environment.js";
import {
  appendCliArgs,
  parseCliLaunchTarget,
  toStdioLaunch,
} from "./smoke-launch-target.js";

interface Target {
  registry: string;
  name: string;
  version?: string;
}

interface GraphQLRequest {
  query: string;
  variables: Partial<Target> & {
    targets?: Target[];
    includeVerboseFields: boolean;
  };
}

const launch = parseCliLaunchTarget(process.argv.slice(2));
assert.deepEqual(launch.remainingArgs, []);
const requests: GraphQLRequest[] = [];
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request): Promise<Response> {
    if (new URL(request.url).pathname !== "/api/graphql")
      return new Response(null, { status: 404 });
    const operation = (await request.json()) as GraphQLRequest;
    requests.push(operation);
    const { targets, includeVerboseFields, ...target } = operation.variables;
    if (!targets) {
      assert.match(operation.query, /query PackageInfoOverview\b/);
      assert(target.name && target.registry);
      return Response.json({
        data: {
          packageInfo: fixtureInfo(
            {
              name: target.name,
              registry: target.registry,
              version: target.version,
            },
            includeVerboseFields,
          ),
        },
      });
    }
    assert.match(operation.query, /query PackageInfoBatch\b/);
    assert(targets.length >= 1 && targets.length <= 30);
    const errors: Array<{
      path: (string | number)[];
      message: string;
      extensions: object;
    }> = [];
    const data = targets.map((target, index) => {
      const path = ["packageInfoBatch", index, "info"];
      if (target.version === "99.0.0") {
        errors.push({
          path,
          message: "Version unavailable",
          extensions: {
            code: "VERSION_NOT_FOUND",
            package: "npm:express",
            requested_version: target.version,
            available_package_versions: ["4.21.2"],
          },
        });
        return { info: null };
      }
      if (target.name === "@types/node" && includeVerboseFields) {
        errors.push({
          path: [...path, "selectedVersion", "changelog"],
          message: "Fixture private detail that must stay out of output",
          extensions: { code: "NOT_FOUND" },
        });
      }
      if (target.name === "throttled-fixture") {
        errors.push({
          path: [...path, "security"],
          message: "Fixture private assessment detail",
          extensions: { code: "RATE_LIMITED", retryable: true, retryAfter: 3 },
        });
      }
      return { info: fixtureInfo(target, includeVerboseFields) };
    });
    return Response.json({ data: { packageInfoBatch: data }, errors });
  },
});

function fixtureInfo(target: Target, detailed: boolean): object {
  const resolvedVersion =
    target.version === "2.32" ? "2.32.5" : (target.version ?? "5.2.1");
  return {
    package: {
      name: target.name,
      registry: target.registry,
      latestVersion: target.name === "requests" ? "2.33.0" : "5.2.1",
    },
    ...(target.name === "requests"
      ? {
          security: {
            selectedVersionAffected: false,
            assessmentStatus: "UNKNOWN",
            assessmentComplete: false,
            assessmentReasons: ["MISSING_RANGES", "SOURCE_INCOMPLETE"],
            affectedVulnerabilityCount: 0,
            affectedSeveritySummary: {
              critical: 0,
              high: 0,
              medium: 0,
              low: 0,
              unscored: 0,
            },
            affectedMalwareCount: 0,
            undecidedBundledAdvisoryCount: 0,
            versionMatchedBundledAdvisoryCount: 0,
            versionMatchedBundledSeveritySummary: {
              critical: 0,
              high: 0,
              medium: 0,
              low: 0,
              unscored: 0,
            },
            unknownVulnerabilityCount: 1,
            coverageGaps: [
              {
                check: "package_version_ranges",
                reason: "missing_ranges",
                message:
                  "The advisory publisher did not supply affected versions or a usable range.",
                nextStep:
                  "Check the publisher's advisory and fix history for the selected release.",
              },
            ],
          },
        }
      : {}),
    ...(target.name === "throttled-fixture" ? { security: null } : {}),
    selectedVersion: {
      requestedVersion: target.version ?? null,
      resolvedVersion,
      isLatest: target.version === undefined,
      licenseInfo: { displayValue: "MIT" },
      ...(detailed &&
        (target.version
          ? {
              changelog:
                target.name === "@types/node"
                  ? null
                  : {
                      hasChangelog: true,
                      entry: { body: "Exact release notes" },
                    },
            }
          : {
              recentChangelogs: [
                { version: resolvedVersion, body: "Recent release notes" },
              ],
            })),
    },
  };
}

const smoke = createIsolatedSmokeEnvironment("githits-package-info-batch-", {
  PATH: process.env.PATH,
});
smoke.env.GITHITS_CODE_NAV_URL = server.url.origin;
smoke.env.GITHITS_API_TOKEN = "local-smoke-fixture";
smoke.env.GITHITS_DISABLE_SKILL_UPDATE = "1";
const client = new Client({
  name: "package-info-batch-smoke",
  version: "1.0.0",
});

async function cli(
  args: string[],
  expectedExit: number,
): Promise<{ stdout: string; stderr: string }> {
  const process = Bun.spawn(
    appendCliArgs(launch.target, ["pkg", "info", ...args]),
    {
      env: smoke.env,
      cwd: smoke.root,
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const [stdout, stderr, exit] = await Promise.all([
    new Response(process.stdout).text(),
    new Response(process.stderr).text(),
    process.exited,
  ]);
  assert.equal(exit, expectedExit, stderr);
  return { stdout, stderr };
}

async function mcp(
  args: Record<string, unknown>,
  isError = false,
): Promise<string> {
  const result = await client.callTool({ name: "pkg_info", arguments: args });
  assert.equal(Boolean(result.isError), isError);
  const blocks = result.content;
  assert(Array.isArray(blocks) && blocks.length === 1);
  const block = blocks[0];
  assert(block?.type === "text" && typeof block.text === "string");
  return block.text;
}

async function oneRequest<T>(
  detailed: boolean,
  call: () => Promise<T>,
): Promise<T> {
  const before = requests.length;
  const result = await call();
  assert.equal(requests.length, before + 1);
  assert.equal(requests[before]?.variables.includeVerboseFields, detailed);
  return result;
}

const single = "npm:express@4.21.2";
const missing = "npm:express@99.0.0";
const targets = [
  "npm:express",
  missing,
  "pypi:requests@2.32",
  "npm:@types/node@22.10.0",
  single,
  single,
];
const asOptions = (values: string[]): string[] =>
  values.flatMap((target) => ["--package", target]);

try {
  await client.connect(
    new StdioClientTransport({
      ...toStdioLaunch(launch.target, ["mcp", "start"]),
      cwd: smoke.root,
      env: smoke.env,
    }),
  );

  const singleCli = await oneRequest(true, () => cli([single, "--json"], 0));
  const singleMcp = await oneRequest(true, () =>
    mcp({ target: single, format: "json" }),
  );
  assert.deepEqual(JSON.parse(singleCli.stdout), JSON.parse(singleMcp));
  const singleItems = JSON.parse(singleMcp).results;
  assert.equal(singleItems.length, 1);
  assert.equal(singleItems[0].target, single);
  assert.equal(singleItems[0].info.version, "4.21.2");
  assert.equal(JSON.parse(singleMcp).version, undefined);
  const singleText = await oneRequest(false, () => cli([single], 0));
  assert.equal(
    singleText.stdout.trimEnd(),
    await oneRequest(false, () => mcp({ target: single })),
  );
  assert.match(singleText.stdout, /^express @ 4\.21\.2\n/);
  assert.deepEqual(
    requests.slice(0, 4).map(({ variables }) => variables.targets?.length),
    [1, 1, undefined, undefined],
  );

  const mixedCli = await oneRequest(true, () =>
    cli([...asOptions(targets), "--json"], 1),
  );
  const mixedMcp = await oneRequest(true, () =>
    mcp({ targets, format: "json" }),
  );
  assert.equal(mixedCli.stderr, "");
  const { results } = JSON.parse(mixedMcp);
  assert.deepEqual(
    results.map((item: { target: string }) => item.target),
    targets,
  );
  assert.equal(results[0].info.version, "5.2.1");
  assert.equal(results[1].code, "VERSION_NOT_FOUND");
  assert.deepEqual(results[1].details.availablePackageVersions, ["4.21.2"]);
  assert.equal(results[2].info.requestedVersion, "2.32");
  assert.equal(results[2].info.version, "2.32.5");
  assert.equal(
    results[2].info.vulnerabilities.coverageGaps[0].reason,
    "missing_ranges",
  );
  assert.deepEqual(results[4], singleItems[0]);
  assert.equal(results[3].info.version, "22.10.0");
  assert.equal(results[3].fieldErrors[0].code, "NOT_FOUND");
  assert.deepEqual(results[4], results[5]);
  assert.doesNotMatch(mixedMcp + mixedCli.stdout, /Fixture private detail/);
  const cliResults = JSON.parse(mixedCli.stdout).results;
  assert.deepEqual(
    cliResults.filter((item: { info?: object }) => item.info),
    results.filter((item: { info?: object }) => item.info),
  );
  assert.equal(cliResults[1].code, results[1].code);
  assert.deepEqual(
    requests[4]?.variables.targets,
    requests[5]?.variables.targets,
  );
  assert.deepEqual(
    requests[4]?.variables.targets?.map(({ version }) => version),
    [undefined, "99.0.0", "2.32", "22.10.0", "4.21.2", "4.21.2"],
  );

  const mixedText = await oneRequest(false, () => cli(asOptions(targets), 1));
  const mixedMcpText = await oneRequest(false, () => mcp({ targets }));
  for (const output of [mixedText.stdout, mixedMcpText]) {
    assert.match(output, /Version not found/);
    assert.match(output, /^\[3\] pypi:requests @ 2\.32\.5/m);
    assert.match(output, /Registry latest +2\.33\.0/);
    assert.match(
      output,
      /The advisory publisher did not supply affected versions or a usable range/,
    );
    assert.doesNotMatch(
      output,
      /Some advisory results could not be determined/,
    );
    assert.equal(output.match(/express @ 4\.21\.2/g)?.length, 2);
    assert.doesNotMatch(output, /^express @/m);
  }
  assert.match(
    mixedText.stdout,
    /githits pkg vulns ['"]?pypi:requests@2\.32\.5['"]? --scope unknown/,
  );
  assert.match(
    mixedMcpText,
    /pkg_vulns target="pypi:requests@2\.32\.5" advisory_scope="unknown"/,
  );
  const missingCli = await oneRequest(true, () => cli([missing, "--json"], 1));
  assert.equal(missingCli.stderr, "");
  assert.equal(
    JSON.parse(missingCli.stdout).results[0].code,
    "VERSION_NOT_FOUND",
  );
  const missingMcp = await oneRequest(true, () =>
    mcp({ target: missing, format: "json" }, true),
  );
  assert.equal(JSON.parse(missingMcp).results[0].code, "VERSION_NOT_FOUND");
  const verboseText = await oneRequest(true, () =>
    mcp({ targets: [targets[3]], verbose: true }),
  );
  assert.match(verboseText, /Selected-release changelog/i);

  const optionalCli = await oneRequest(true, () =>
    cli([...asOptions(["npm:@types/node@22.10.0"]), "--json"], 0),
  );
  assert.equal(
    JSON.parse(optionalCli.stdout).results[0].fieldErrors[0].code,
    "NOT_FOUND",
  );

  const throttled = "npm:throttled-fixture";
  const throttledCli = await oneRequest(true, () =>
    cli([...asOptions([throttled]), "--json"], 1),
  );
  const throttledMcp = await oneRequest(true, () =>
    mcp({ targets: [throttled], format: "json" }),
  );
  assert.deepEqual(JSON.parse(throttledCli.stdout), JSON.parse(throttledMcp));
  const throttledItem = JSON.parse(throttledMcp).results[0];
  assert.equal(throttledItem.info.version, "5.2.1");
  assert.equal(throttledItem.info.securityError.code, "RATE_LIMITED");
  assert.equal(throttledItem.info.securityError.retryAfterSeconds, 3);
  assert.equal(throttledItem.fieldErrors, undefined);
  assert.doesNotMatch(throttledMcp, /Fixture private/);

  const full = Array.from({ length: 30 }, () => single);
  const maxCli = await oneRequest(true, () =>
    cli([...asOptions(full), "--json"], 0),
  );
  assert.equal(JSON.parse(maxCli.stdout).results.length, 30);
  const maxMcp = await oneRequest(true, () =>
    mcp({ targets: full, format: "json" }),
  );
  assert.equal(JSON.parse(maxMcp).results.length, 30);
  assert.equal(requests.at(-1)?.variables.targets?.length, 30);

  const beforeInvalid = requests.length;
  const tooMany = [...full, single];
  const invalidCli = await cli([...asOptions(tooMany), "--json"], 1);
  assert.equal(JSON.parse(invalidCli.stderr).code, "INVALID_ARGUMENT");
  const invalidMcp = await mcp({ targets: tooMany, format: "json" }, true);
  assert.equal(JSON.parse(invalidMcp).code, "INVALID_ARGUMENT");
  const bothForms = await cli([single, ...asOptions([single]), "--json"], 1);
  assert.equal(JSON.parse(bothForms.stderr).code, "INVALID_ARGUMENT");
  assert.equal(requests.length, beforeInvalid);

  const allFailed = [missing, missing];
  const noCliResults = await oneRequest(true, () =>
    cli([...asOptions(allFailed), "--json"], 1),
  );
  const noMcpResults = await oneRequest(true, () =>
    mcp({ targets: allFailed, format: "json" }, true),
  );
  for (const output of [noCliResults.stdout, noMcpResults]) {
    assert.deepEqual(
      JSON.parse(output).results.map((item: { code: string }) => item.code),
      ["VERSION_NOT_FOUND", "VERSION_NOT_FOUND"],
    );
  }
  console.log("Package info batch smoke passed on CLI and MCP.");
} finally {
  await client.close();
  await server.stop(true);
  smoke.cleanup();
}
