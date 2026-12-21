import { EXTERNAL_CONTENT_POSTURE } from "../tools/guardrails.js";
import { renderMcpRetrievalWorkflow } from "./workflow.js";

/**
 * Shared guide: cross-tool workflow and conventions that no single tool
 * description owns. Selected descriptions and schemas own call mechanics.
 *
 * Research guidance includes RESEARCH_VERIFIED_ANSWER_GUIDANCE; tests
 * keep its whitespace-normalized text identical to the shared constant.
 */
const GUIDE = `# GitHits

GitHits provides open-source code, documentation, examples, and package information for API usage, implementation, dependencies, vulnerabilities, and release comparisons.

GitHits cannot access private repositories, your local workspace, or uncommitted changes. Inspect those with local tools. Never send private targets, private code, local paths, credentials, personal data, or proprietary content.

Load this guide through \`githits-mcp\` or \`quick_start\` once; do not load both.

## Choose a tool

| Need | Tool |
| --- | --- |
| A known symbol, file, or docs section | \`read\` |
| Relevant code/docs at an unknown location | \`search\` |
| An unknown declaration | \`search\` with \`source: "symbol"\` |
| Exact text, regex patterns, or call sites | \`grep\` |
| File names or directory structure | \`list\` |
| A question about behavior across code, docs, or versions | \`research\` |
| Usage patterns or examples from other projects | \`get_example\` |
| Package metadata, registry source, or maintenance | \`pkg_info\` |
| Vulnerabilities | \`pkg_vulns\` |
| Dependencies | \`pkg_deps\` |
| Release notes | \`pkg_changelog\` |
| A dependency upgrade assessment | \`pkg_upgrade_review\` |
| Exact source changes | \`code_diff\` |
| An unclear project/package name | \`resolve_target\` |
| Active returned search continuation | \`search_status\` |

Use canonical targets without resolution; follow resolver ambiguity rules for unclear names. Read the selected schema; omit unused optional arguments.

## Depth and symbol following

Stop when enough is known; state material gaps.

${renderMcpRetrievalWorkflow()}

For usage/setup, an authoritative example or declaration may suffice. For implementation, cover requested behavior, comparison alternatives, and deciding conditions. Keep separate implementations, versions, and execution paths distinct; state which were not inspected. Preserve which function each source assigns behavior to. Establish imports, call shapes, and lifecycle steps required by your code.

Follow needed helpers/re-exports by declaration name and reuse definitions already read. Follow actual imports/calls: shared names or helpers do not establish shared behavior, and a call site alone does not establish implementation.

## Retrieval

- Search concepts; literal-grep known text. Regex patterns use grep, never search. Omit project/version terms already in the target.
- Use known locations before searching again. Revise failed queries from results; do not repeat equivalent searches.
- Use sufficient content directly. Read omitted deciding conditions or bodies; combine nearby needed code and avoid repeated small windows.
- Reuse returned targets, paths, selectors, and ranges: package-relative paths for packages, repository-relative paths for repositories. Discover docs with \`search\` and its \`source: "docs"\` argument; reuse returned site/page locators and exact heading IDs, not titles.
- Filter/limit output; paginate only for needed information.

## Versions, research, and recovery

Packages use \`REGISTRY:NAME@VERSION\`, for example \`npm:express@5.2.1\`. Repositories use \`github:OWNER/REPO@REF\` or another supported provider. Docs use \`site:HOST\` or \`site:HOST/PATH\`. Swift uses \`swift:github.com/OWNER/REPO\`. Zig uses \`zig:gh/OWNER/REPO\`. Replace uppercase placeholders with actual values. Never infer a provider. Omit the version or ref for default selection. Use \`#\` for a symbol or heading selector and \`@\` for a revision.

Package reads accept exact published versions or numeric prefixes: \`npm:express@5\` selects newest eligible stable 5.x.y; \`crates:tokio@1.43\` selects 1.43.x. Use component matching in every ecosystem; do not pass ranges (\`^\`, \`~\`, comparisons, unions, intervals). Use \`from..to\` for release comparisons.

Cite the source supporting each claim, including advisory IDs for vulnerability claims. Preserve versions and served provenance. Do not guess tags, investigate unrelated versions, or substitute current docs for historical behavior. Retrieval time does not prove freshness.

For \`research\`: Ask for missing information; sources are included. Use and cite a sufficient answer directly. Open sources only for a specific missing detail, contradiction, or explicit source-inspection request; citations are not a reading checklist. Reuse \`thread_id\` and state scope changes.

A Research rate limit applies across questions/targets: wait the returned delay; do not retry daily limits before reset. Otherwise retrieve only a specific remaining gap. Correct invalid arguments before retrying; never repeat an unchanged invalid call.

## Packages and dependencies

For a published release alone, skip workspace inspection. For project exposure, reviews or changes, inspect the local manifest, lockfile, build records and relevant callers.

When reviewing, look things up to assess the proposed change, not to find other changes to make. Before a lookup, name the exact missing fact that could change your verdict or a required finding. Reuse evidence you already have, test another dependency change only when asked, and stop when the question is answered.

- For a review, first read the project's README and contribution or release rules and apply them to each change. Separate blockers from follow-ups; without a policy, state the basis for your recommendation.
- Check what actually ships: compare the original and proposed builds, including retained pins, transitive dependencies and bundled libraries. Distinguish new risks from existing ones and runtime dependencies from build tools.
- Before answering, match findings to the final build. For each affected component, give its version and one specific advisory or flaw, with severity, source and fix when known. Distinguish affected versions from actual exposure.
- Batch independent checks. Follow up only for a missing fact that could change the decision, implementation or risk disclosure.

Use package facts directly. Preserve unknown assessments and coverage limits. Cite returned advisory links without separate web verification. Count aliases once; no matches means none known in the checked scope.

Advisories: If the \`pkg_vulns\` schema includes \`targets\`, check up to 30 exact releases together for direct findings. Otherwise use one \`target\` per call. Each position costs one lookup. Use \`target\` for prefixes, filters, details or transitive checks. For a named CVE or GHSA, run \`pkg_vulns\` on the exact shipped release of the affected package. If the ID or an alias is not listed, widen with \`advisory_scope: "all"\` and \`verbose\`, since text output is capped; keep an ID that stays unresolved explicit, and request \`details\` only for a remaining prerequisite gap. Compare its affected ranges and prerequisites with the shipped versions and build settings, and distinguish affected code from runtime reachability.

Choosing a dependency: Check platform, runtime, peer requirements (\`pkg_deps\` with \`lifecycle: "peer"\`) and required behavior against candidate releases, using versioned evidence, and explain why the selected release fits. For an embedded or statically linked component, establish its version in the selected build and check it against upstream advisories even if its wrapper has none.

Upgrades: Start with \`pkg_upgrade_review\` on the exact current and target releases of the same package, including patches; batch independent pairs. Add \`pkg_changelog\` or \`code_diff\` (\`path_glob\`, \`view: "patch"\`) only for a missing detail. For a different package identity, confirm the target artifact, find the versioned migration guide and check the target with \`pkg_vulns\`. When the first fix is still unsafe, keep the deciding advisory for the rejected release and explain it. Reviews do not authorize modifications. For authorized upgrades, preserve original source/lockfiles; check behavior on the original resolved build before editing and compare the same affected behavior before and after, including untested and omitted/null-input paths. Use isolated fixtures without credentials or production data. Reconcile the resolved graph locally and check the remaining exact releases together with \`pkg_vulns\`. Passing tests alone does not prove compatibility. Report what changed, which behavior you tested, and each remaining material advisory with ID, severity, source and, when known, fixed release.`;

/**
 * Build the guide returned by `quick_start` and published as the skill body.
 */
export interface BuildMcpQuickStartOptions {
  /**
   * Include the external-content posture (shared guardrail block).
   * Defaults to `true` — production always wants it. The eval mock
   * MCP server passes `false` so it can compare baseline (no
   * guardrail) vs guardrailed instructions cleanly.
   */
  includeExternalContentPosture?: boolean;
}

/** @deprecated Use `BuildMcpQuickStartOptions`; retained for API compatibility. */
export type BuildMcpInstructionsOptions = BuildMcpQuickStartOptions;

export function buildMcpQuickStart(
  options: BuildMcpQuickStartOptions = {},
): string {
  const includeExternalContentPosture =
    options.includeExternalContentPosture ?? true;
  return includeExternalContentPosture
    ? `${GUIDE}\n\n${EXTERNAL_CONTENT_POSTURE}`
    : GUIDE;
}

/**
 * @deprecated Use `buildMcpQuickStart`. GitHits no longer publishes MCP
 * initialize instructions because clients expose them inconsistently.
 */
export function buildMcpInstructions(
  options: BuildMcpInstructionsOptions = {},
): string {
  return buildMcpQuickStart(options);
}

/** Guidance a local-only experimental tool adds to the local quick-start guide. */
export interface LocalExperimentalToolGuidance {
  name: string;
  /** One Markdown bullet with the tool's routing and contract. */
  guidance: string;
}

export interface BuildLocalMcpQuickStartOptions {
  enabledExperimentalTools: readonly LocalExperimentalToolGuidance[];
}

/** @deprecated Use `BuildLocalMcpQuickStartOptions`. */
export type BuildLocalMcpInstructionsOptions = BuildLocalMcpQuickStartOptions;

const LOCAL_EXPERIMENTAL_HEADING = "## Local experimental tools";

const LOCAL_EXPERIMENTAL_PRIVACY =
  "Inputs are sent to GitHits. Never send credentials, personal data, private or proprietary content, local paths, or private targets.";

/**
 * Compose local-only experimental guidance without changing the public
 * `buildMcpQuickStart()` output or public package surface. With no enabled
 * experimental tools the result is exactly the public guide.
 */
export function buildLocalMcpQuickStart(
  options: BuildLocalMcpQuickStartOptions,
): string {
  if (options.enabledExperimentalTools.length === 0)
    return buildMcpQuickStart();

  const guidance = [
    LOCAL_EXPERIMENTAL_HEADING,
    LOCAL_EXPERIMENTAL_PRIVACY,
    options.enabledExperimentalTools.map((tool) => tool.guidance).join("\n"),
  ];
  return `${buildMcpQuickStart()}\n\n${guidance.join("\n\n")}`;
}

/** @deprecated Use `buildLocalMcpQuickStart`. */
export function buildLocalMcpInstructions(
  options: BuildLocalMcpInstructionsOptions,
): string {
  return buildLocalMcpQuickStart(options);
}
