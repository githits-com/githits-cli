# Selected-release license inspection

The backend owns license acquisition, interpretation and authority. The core
service validates and retains its selected-release assessment in the existing
single `packageInfo` request. The shared MCP/CLI summary formatter delegates
human licensing to `package-license-response.ts`; both caller boundaries require
explicit CLI or MCP syntax. No additional read or classifier runs in the client.

Only `licenseInfo.identifiedExpression` establishes a selected-release expression,
including complete AND/OR expressions. Explicit null means unidentified, not no
license. Missing identification in an injected legacy DTO is unavailable. Display
and release labels, individual file detections and Pub package context cannot
override this answer. Independent failed checks cannot erase an established answer.

## Modes

Compact text answers first, qualifies unresolved release/context/unknown-origin
terms and uses the backend explanation. Unresolved or unavailable answers give a
caller-native details action for the concrete resolved release; identified answers
omit that extra follow-up. Numeric prefixes and default selectors are not
replayed as the details selector. Verbose licensing evidence follows the ordinary
overview; the answer, terms and explanation remain near its header. It expands
originals and attribution, limitations, inspection/capture facts and file outcomes.
Empty ABSENT observations
share a concise field list only when source, scope, version and relationship match;
selected empty observations retain an explicit field marker, and present/limited
originals remain complete. Publisher, repository, provider and Pub context remain
distinct. Maven original/resolved values retain their declaring POM;
native npm JSON is labelled as original structured data.

Both JSON modes request and preserve the complete selected licensing assessment
and evidence independent of verbose. This is a deliberate exception to the general
summary/verbosity convention. The nullable legacy scalars (`displayValue`,
`releaseValue` and `scope`) remain omitted when null; new evidence retains explicit
nulls, empty arrays/strings, order, duplicates, zero values, original JSON and
complete timestamps. Compatibility top-level license
labels retain their existing meaning. Lifecycle JSON still expands publisher reasons
and source facts only with verbose. Text sanitation never changes machine evidence.

## Inspection and limitations

Completed files retain full commit/hash proof and their supplied source URL and
read target. Text uses existing native read rendering through a nullable-options
view; machine locators keep target/path/selector/startLine/endLine unchanged. Paths,
selectors, ranges and full SHAs are not reconstructed or shortened. Control-bearing
CLI arguments use the existing ANSI-C shell quoting. MCP JSON string arguments
additionally escape DEL/C1 so terminal sanitation preserves the supplied argument
values. Source bodies are not fetched by the overview. Original text retains
printable Unicode and line
structure, neutralizes terminal controls and is not truncated; prose wraps to width.
Exact path/field locator lines preserve whitespace without prose wrapping. Capture
coverage, declaration state, source-rule applicability and published-artifact trust
are labelled; internal revision counters remain in JSON only. Authored punctuation
and meaning do not depend on color.

Repository `fileSelection: null` means selection was not recorded. Non-null status
covers the backend's supported filename scope; `no_candidates` is not proof of no
license. Blockers show actual path and kind without a fabricated read action.
Incomplete reads show the backend outcome and exact supplied URL/read target;
completed files appear once. Publisher reference outcomes and capture limitations
remain available. Limitation code, source and message are required open strings;
new codes retain their backend message in text and their full record in JSON.

Ordinary selection, package health/download/security/history/lifecycle behavior,
root errors and nullable-facet boundaries remain owned by their existing services.
License uncertainty is successful evidence and creates no new exit or acceptance
policy. `githits` and `@githits/mcp` are distinct release artifacts; hosted MCP adopts
this behavior only after its package update and deployment.
