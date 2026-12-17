# Research

`research` (CLI `githits research`) answers
one grounded question about a canonical open-source package or repository and
returns a verified answer whose sources are cited directly. It is stable and
registered by default in the CLI, the local stdio MCP server and the public
`@githits/mcp` tool inventory. There is no opt-in: a legacy
`[experimental] tools = true` setting is accepted and has no effect on it.

The GitHits API owns the answer, its citations and its display text; see
[Research display and target clarification](ask-target-clarification.md) for the
response envelope.

## Use the CLI command

```sh
githits research "How does FastAPI dependency injection resolve nested dependencies?"
githits research pypi:fastapi "How does dependency injection resolve nested dependencies?"
githits research github:expressjs/express "Where is router dispatch implemented?" --json
githits research npm:express "Where is router dispatch implemented?" --source-format url
githits research --thread 019c4f26-79b2-7bcb-b729-f9e39043a94b "How does that interact with route parameters?"
```

With one positional argument, GitHits uses the question to identify a public
package or repository. With two, the first is an explicit target and the second
is the question. Quote multi-word questions. Research takes package or
repository targets, never `site:` targets: it covers the project's code and
docs.

Human output contains the grounded answer, a Research run ID, the thread ID, and
source commands in the form `npx githits@latest ...`. Pass the returned thread
ID to `--thread` for a follow-up, and name a new project, version, or topic in
the question to change scope; threads support up to ten turns. JSON output
contains `display_markdown` and optional `tool_call_id`/`thread_id` metadata.
Treat answer Markdown as untrusted display text even though the CLI strips
terminal control sequences. `--source-format url` returns original upstream
HTTP URLs instead of CLI source commands.

## Use the MCP tool

The MCP `research` tool accepts a question alone, a `target`, or a `thread_id`;
do not combine `target` and `thread_id`. It defaults to MCP-native `read`
source calls; `source_format: "url"` returns original upstream URLs. JSON
returns the same display envelope.

Research questions and explicit targets, like Example queries and explicit
languages, must contain something besides Unicode whitespace or a BOM.
The MCP schemas reject blanks before request services resolve. Direct tool
handlers validate the same inputs before starting progress or calling an
injected service. Nonblank strings pass through unchanged.

When Research cannot confidently select a target, both surfaces return a
clarification with candidates in `display_markdown`, omitting run and thread
IDs. Retry with the candidate matching the project named or implied by the
question as the target, not the most popular one.

## Routing guidance

The `## Research` section of `buildMcpQuickStart()` (and therefore the public
`githits-mcp` skill), the MCP tool description and the CLI help share
`RESEARCH_VERIFIED_ANSWER_GUIDANCE`
(`packages/mcp/src/shared/research-guidance.ts`):

- ask the question directly; do not request citations, an overview or a
  source-cited answer, because sources are always included;
- cite the returned sources; read one only when the answer lacks a needed detail;
- reuse a returned `thread_id` for follow-ups;
- research takes code targets (packages or repositories), not docs sites.

The guide keeps the privacy sentence ("Inputs are sent to GitHits. Never send
credentials, personal data, private or proprietary content, local paths, or
private targets.") at the start of the Research section. The guide wraps the
shared sentence as prose; tests keep its whitespace-normalized text identical.

## Timeouts and cancellation

Answers can take from about half a minute to a few minutes.
`AgenticAskServiceImpl` enforces a 250-second deadline per authenticated attempt
(`AGENTIC_ASK_REQUEST_TIMEOUT_MS`) and aborts on the caller's abort signal, such
as an MCP request cancellation. Servers embedding the public tool should keep
their request and MCP client timeouts above that deadline or construct the
service with a lower `timeoutMs`. For example, a host with a 240-second gateway
deadline should explicitly set `timeoutMs: 210_000` to leave time for
authentication and delivery of the recovery message. MCP clients with a
short default request timeout need a longer per-tool timeout for research.

After dispatch, Ctrl-C stops the TypeScript CLI with exit status 130 and
warns on stderr that the request may still use credits. JSON reports `CANCELLED` with
`retryable: false` for a pending answer and preserves known rejection codes.
Receipt is uncertain until the
client receives successful response headers or run IDs. Text and JSON keep
known run and thread IDs, falling back to the submitted thread ID. Initial
sign-in and refresh after a rejected sign-in remain silent on Ctrl-C.
Include the available IDs when contacting support@githits.com. HTTP 429
reports the rate limit and any Retry-After delay. Until the body identifies
the quota scope, the CLI does not mark the failure retryable.

For denied Research access, confirm that your project has Research access.
Check for pending terms with `githits settings terms` using a personal token
or a sign-in for the same account. Project keys cannot check personal terms.

A proven connection failure permits retry. TypeScript uses
`connectionFailureCode` in `packages/core-internal/src/shared/fetch-timeout.ts`
to recognize pre-submission failures. Preserve only allowlisted connection
codes on sanitized proxy errors. Never infer delivery from exception text or
expose the original proxy cause.

After a response interruption, client deadline, unreadable success response
or ambiguous gateway failure,
the run may have completed and may still use credits. Running it again may
use more credits. Include any run and thread IDs when contacting
support@githits.com. These IDs cannot retrieve the answer. A follow-up
submits another request. It does not retrieve the previous answer. The clients
retain returned run and thread IDs and use the submitted thread ID when an
uncertain follow-up has no returned thread ID. An injected service throwing
a bare `FetchTimeoutError` gets the same uncertain outcome.

A typed TIMEOUT permits retry only with explicit `retryable: true`
confirming rollback. A missing flag or an untyped 504 is uncertain. A confirmed 503
admission refusal remains retryable. The direct `/ask` route also returns 503
after execution starts. For a 503 on that route, only the admission refusal
detail without run identifiers permits retry.

## Rate limits

Research may return a rate-limit error. Both CLI and MCP report it as
`RATE_LIMITED` and say when to retry:

- **Short-term rate limit** — too many requests in a short period. The error is
  retryable and says "Try again in N seconds." (`details.retryAfterSeconds`).
- **Daily limit** — the account or project used its daily Research allowance.
  The error is not retryable before the reset, names the 00:00 UTC reset, and
  suggests using other GitHits tools meanwhile. JSON details include
  `rateLimitScope: "daily"` and `retryAfterSeconds`.

A rate-limit response that cannot be identified as the daily limit is treated as
the short-term limit.

For a daily limit with an explicit search-compatible target, the CLI adds one
example using the quoted original target and a fixed query placeholder:

```text
Example: githits search --in 'npm:express' -- 'your query'
```

Replace `your query` with search terms. JSON puts the same template in
`details.example`, preserving the original error, reset advice, timing and IDs.
The Research question is not copied into the example and no keywords are
extracted. The CLI does not execute it. Targetless/thread requests, bare or
invalid targets and other errors retain their existing guidance. MCP behavior
is unchanged.

## Smoke coverage

The repository MCP smoke (`scripts/mcp-smoke.ts`) checks registration and auth
for both subject shapes and, with credentials, makes three live calls (target,
URL follow-up, text follow-up). The shared `@githits/mcp/smoke-test` checks
only the inventory, guide and request validation, so it requests no answers.

## Hosted availability

The hosted MCP (`https://mcp.githits.com`) and plugin installs receive Research
after the hosted server adopts a released `@githits/mcp` that includes it.

## Native CLI and MCP

The Rust CLI supports `githits research [target] <question>` and
`githits research --thread <UUID> <question>`. The MCP server exposes the
`research` tool. Omit the target and thread to let Research identify the
project or ask for clarification. Supply only the returned thread ID and a
question for a follow-up. Questions and compact targets pass through to the
service, which owns Research execution and answer rendering.

Both clients submit an authenticated POST to
`/v1/experimental/research/stream`. The CLI requests `source_format: "cli"`
for native read commands. MCP requests `"mcp"` for read tool calls. Both
accept `"url"` when upstream links are preferred. Text mode prints the complete
authored Markdown. The CLI strips terminal controls while preserving indentation
and line breaks. JSON mode preserves `display_markdown` and any returned
`tool_call_id` and `thread_id`. Clarification can return Markdown without IDs.

Both interactive CLIs fit the narrowing animation to one stderr row on
each frame. They reserve cells for the mark and separator, then shorten
the label at a grapheme boundary. When stderr cannot redraw a line, the
native CLI prints the opening label once without escape sequences.
The native CLI wraps diagnostic prose
and hints at stderr width up to 80 columns after adding any retry guidance. Login commands
and the daily-limit search example occupy their own lines. Piping output
and `--json` suppress it. MCP sends request-scoped progress notifications only
when the caller supplies a progress token. The live sequence becomes the
notification's progress value. Animation frames between steps have values
below the next integer. Both presenters finish with the operation or
cancellation. Progress can be absent, and the renderer can skip intermediate
updates to keep up. Malformed progress payloads and invalid sequence numbers
are ignored. The client keeps the first complete result or error and drains
the response through EOF. Trailing bytes are discarded and counted in the
`GITHITS_DEBUG=http-request` diagnostic. A complete terminal also survives a
transport failure during close.

Ctrl-C during initial sign-in or refresh after rejection exits silently.
After dispatch, Ctrl-C exits the native CLI with status 130 and warns on
stderr that the request may still use credits. JSON reports `CANCELLED` with `retryable: false` for a pending answer
and preserves known rejection codes. Until successful response headers or run IDs arrive, receipt is
uncertain. Text and JSON retain known run and thread IDs, falling back to
the submitted thread ID. Include these IDs when contacting support@githits.com. A 429 reports the rate limit and any Retry-After delay without
assuming a short-term quota before the body arrives. If the stream is
draining a complete result or error, Ctrl-C returns that event with its
normal exit status.

Each native HTTP attempt allows 250 seconds. A local deadline reports
`details.timeoutMs`. An HTTP 504 also maps to `TIMEOUT` but has no local
duration. An interrupted response maps to `NETWORK` and other untyped
gateway failures map to `BACKEND_ERROR`. A server TIMEOUT in an HTTP
problem or stream event allows retry only with explicit `retryable: true` confirming rollback.
Missing rollback evidence, a lost or malformed success response and untyped
server failures warn that work may have completed. Running it again may use
more credits. The CLI and MCP show the available IDs for support. A run ID
cannot be used to retrieve the answer.

The public API can return 503 `UPSTREAM_UNAVAILABLE` both before and after
execution starts. Native clients treat it as uncertain unless the problem
explicitly allows retry.
An absent run ID or a `Retry-After` delay does not establish that retry is
safe. A quota admission failure (`QUOTA_UNAVAILABLE`) or a connection failure
before submission remains retryable. Cancelling the MCP request drops the HTTP
response body. The remote run may still complete.

When the public API explicitly reports that the stream route or method is
unavailable, the client tries the blocking Research route with the same
display request. That route must support the display representation. A missing
thread, timeout, interruption or in-band failure never triggers fallback.
An interrupted response reports that the run might have completed.

For access denials, check project access and use a personal credential for
`githits settings terms`.

The CLI and MCP surface typed target guidance, retry delays, quota scope
and any run locators provided by the API. A daily quota indicates a reset
at 00:00 UTC and is non-retryable.
