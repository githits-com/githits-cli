# Backlog

## Synchronize the advisory lookup skill at CLI release

When the next `githits` release includes the package publisher claims from
[PR #882](https://github.com/githits-com/githits-cli/pull/882), update
[`skills/githits-package/references/package.md`](../skills/githits-package/references/package.md)
on that release branch and ship the same
update in the CLI artifact. The release procedure owns this timing so the public
skill does not advertise behavior ahead of the released CLI. Explain that
`githits vulns <id>` shows publisher-reported affected versions with original
advisory links, and that both JSON modes retain package `publisherClaims` beside
existing evidence. Keep installed-release assessment on `githits pkg vulns`.
Then run `bun run plugins:generate` and `bun run plugins:check` so the generated
copies match the released behavior.
Use the [command reference](implementation/cli-commands.md#githits-vulns) and
[claim contract](implementation/advisory-lookup.md#package-publisher-claims), and
follow the [public Agent Skill lifecycle](implementation/release-process.md#public-agent-skill-lifecycle).

## Investigate production Research timeouts

Observed during 0.24.0 release validation on 2026-09-30. The live local MCP
smoke completed its initial Research JSON request and URL follow-up, then
failed the text follow-up. A separate local MCP request for
`npm:express`, "Where is router dispatch implemented?", returned
`TIMEOUT` with "Research timed out." The service maps that exact message from
HTTP 504; the client request timeout has a different message.

The hosted Research API owns the failed operation. Investigate its execution
and HTTP timeout boundaries, then verify the initial request and both thread
follow-ups through local MCP. The root cause is unverified; no client retry or
timeout workaround is proposed. This requires backend investigation outside
this CLI worktree. Earlier release validation also stalled in experimental
Research, so the evidence does not establish a new 0.24.0 regression. Stable
agent evals exclude this experimental tool.

On 2026-10-05, authenticated dev MCP stable smoke passed; the experimental
Research initial JSON succeeded in 107.1s, then its URL-source thread follow-up
failed the expected-success assertion after 200.4s. The assertion did not expose
the underlying error code, so this is additional Research investigation evidence,
not a confirmed diagnosis or regression in indexing metadata. No client timeout
or retry workaround was added.

## Investigate unified read preparation metadata at deadline and readiness

Authenticated dev CLI/MCP checks on 2026-10-05 verified the normal pending
read/list estimate and native retry messages. Two edge transitions remain:

- A read of `github:sqlalchemy/sqlalchemy@rel_2_0_0` with `wait_timeout_ms: 1`
  returned `TIMEOUT`, retryable, and no indexing metadata. Its backend message
  was "Repository preparation exceeded waitTimeoutMs before an indexing target
  was available." The CLI cannot infer that indexing has started or invent an
  estimate. Backend target preparation owns the deadline classification and
  available metadata; inspect that path before changing the client contract.
- Bounded readable results for rel_2_0_0 and rel_2_0_1 briefly had provisional
  target resolution and empty `indexingEstimates`; a later rel_2_0_0 read was
  current. Verify whether work was still active when these states were captured
  or whether resolution and timing observed different readiness stages. Do not
  infer an estimate or remaining ETA from provisional resolution alone.

The existing provisional provenance footer still uses internal field labels.
Resolve the state semantics before redesigning that footer around preparation
status. This requires backend investigation outside this CLI lane; no backend
edits, extra polling or inferred timing were introduced.

## Accepted resolve-target launch limits

The user accepted the 2026-10-06 production audit for GA and prefers adjustment
when issues appear. These are retained findings, not additional release gates;
see [target resolution](implementation/resolve-target.md) for audit scope.

- Backend identity/admission: docs.rs and Cloudflare standalone sites may be
  absent, Swift kind preference stays soft, and Emacs binding candidates do not
  establish GNU Emacs core identity on unsupported Savannah. Future fixes should
  reproduce the affected input, preserve unrelated package matches, and return
  the requested supported identity or honest uncertainty without unrelated-site
  substitution. Provider/vendor coverage expansion requires a product decision.
- Pydantic site refresh: usable stale docs and emitted read actions succeeded,
  while one status follow-up remained INDEXING at about 80.7 seconds. Completion
  was not verified; this is not proof of a stuck refresh. Investigate backend
  refresh state if reported again, and verify completion/current freshness with
  readable results. No client timer workaround or repeated polling is proposed.

Docker MEDIUM SDK resolution without a kind preference is explicitly accepted;
repository-preferred Docker Engine remains HIGH Moby. No new ranking change or
coverage requirement is inferred from GA promotion.

## Investigate intermittent production Launchpad shortcut timeouts

During 0.33.0 release validation on 2026-10-20, the production CLI skill eval
reported repository-provider timeouts while resolving `lp:software-properties`
at `02bfa5ae3026843835e540bc507a517863e39c64` and
`lp:ubuntu/+source/hello` at `c80e07d07e4ea27e0847ed731da7138b9e1df5d0`.
Three list calls and two search calls failed. Other searches acquired canonical
owners, and five canonical source reads succeeded; the eval completed with a
cited answer. This is tool-use evidence, not an independently graded quality
result.

A subsequent bounded comparison through the built Node CLI passed both short
and canonical list targets: short inputs completed in 1.5 seconds each and
canonical inputs in 1.2 seconds each. The failure is intermittent; this check
does not establish its root cause or recovery mechanism. The backend's provider
resolution path owns shortcut acquisition. Inspect its provider calls and
request deadlines using the failed eval time window (09:02:57-09:03:43 UTC)
before changing client behavior. No CLI retry layer or caller constraint was
introduced. Backend investigation is outside this release-preparation worktree.
Local evidence is retained under `.agent-eval/release-0.33.0-launchpad-skills`
and `/tmp/murex-release-launchpad-pairs.json`.

## Investigate stable macOS signing for native Keychain access

A real SecurityAgent prompt on macOS produced the delayed notice and
`KEYCHAIN_TIMEOUT` in PR #667. The user also reports that **Always Allow**
does not remain effective. The native CLI uses the macOS user Keychain.
`codesign -dv` reported an ad hoc signature on the local Rust release build.
The installed Bun executable had a signing team.
Apple documents that an item's access control list can use a code-signing
requirement to recognize a trusted application. Unsigned or ad hoc signed
rebuilds of the Rust executable, and replacements of the Bun executable
during TypeScript development, can change the identity or code hash the
Keychain sees. That is a plausible explanation for the recurring prompt.
The affected item's exact access rule and the identity recorded for each
runtime remain unverified.
[Apple's macOS code signing technical note](https://developer.apple.com/library/archive/technotes/tn2206/_index.html)

Research Developer ID Application signing for the native macOS executable
with a stable identifier and designated requirement. Release packaging owns
the distributed executable and its signing identity. Verify which identity
SecurityAgent sees for the native CLI and for Bun or Node. With disposable
Keychain entries, check whether a persisted grant survives successive
signed builds, installation-path changes, both supported architectures,
and certificate renewal. Establish whether existing entries ask for approval
once after switching identities and how direct distribution, Homebrew, and
notarization would affect the rollout.
[Apple's distribution-signing guide](https://developer.apple.com/documentation/xcode/creating-distribution-signed-code-for-the-mac/)
