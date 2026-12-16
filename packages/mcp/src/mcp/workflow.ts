/**
 * Single source for the retrieval workflow shared by the MCP guide
 * (`quick_start` and the `githits-mcp` skill) and the CLI `githits-code`
 * skill. The rules are surface-neutral; only tool references differ, so
 * each surface supplies its own spellings.
 *
 * `bun run plugins:generate` renders the CLI copy between
 * `RETRIEVAL_WORKFLOW_MARKERS` in `skills/githits-code/SKILL.md`, and
 * `bun run plugins:check` rejects drift. Edit the workflow here, never in
 * the generated skill section.
 */

/** Tool references a surface substitutes into the shared workflow. */
export interface RetrievalWorkflowTerms {
  /** Read a known declaration by name. */
  readSymbol: string;
  /** Find an unknown declaration. */
  symbolSearch: string;
  /** Find occurrences, call sites or text. */
  grep: string;
  /** Request a member or excerpt directly. */
  directRead: string;
  /** What a rejected invocation is called on this surface. */
  invocation: string;
  /** Discover layout. */
  list: string;
  /** Ask a question answered with sources. */
  research: string;
  /** Find cross-project usage examples. */
  example: string;
}

export const MCP_WORKFLOW_TERMS: RetrievalWorkflowTerms = {
  readSymbol: "`read` with `selector`",
  symbolSearch: '`search` with `source: "symbol"`',
  grep: "`grep`",
  directRead: "`read` with `selector` or `start_line`/`end_line`",
  invocation: "tool call",
  list: "`list`",
  research: "`research`",
  example: "`get_example`",
};

export const CLI_WORKFLOW_TERMS: RetrievalWorkflowTerms = {
  readSymbol: "`read --selector`",
  symbolSearch: "`search --source symbol`",
  grep: "`grep`",
  directRead: "`--selector` or `--lines`",
  invocation: "command",
  list: "`list`",
  research: "`research`",
  example: "`example`",
};

/** Markers that delimit the generated workflow in the CLI skill. */
export const RETRIEVAL_WORKFLOW_MARKERS = {
  start: "<!-- retrieval-workflow:start -->",
  end: "<!-- retrieval-workflow:end -->",
} as const;

/** Render the shared retrieval workflow with one surface's tool references. */
export function renderRetrievalWorkflow(terms: RetrievalWorkflowTerms): string {
  return [
    "Follow this retrieval workflow to save time and reduce token usage while preserving correctness.",
    "",
    "- When implementing, look things up to make a change, not to find changes to make.",
    `- For a question whose answer is the deliverable, or behavior spanning files, projects or versions, start with ${terms.research}; use ${terms.example} for cross-project usage patterns.`,
    "- Write a first version once you know its entry points and the types you will call. Let compile errors and failing checks choose further lookups.",
    "- Before a lookup, name the exact missing fact that could change your next action. Reuse retrieved snippets that already support that action. Familiar APIs need no lookup.",
    "- For an unfamiliar API, read its public signature, docs or one focused example. Read implementation source only when an observed error, or required lifecycle or failure behavior, depends on something the public surface leaves unstated.",
    `- Known API: ${terms.readSymbol}; skip layout discovery unless you need a file. Unknown declaration: ${terms.symbolSearch}. Occurrences, call sites or text: ${terms.grep}.`,
    `- Request ${terms.directRead} directly; prefer one selector read over successive small ranges. Reuse retrieved excerpts; fetch only the missing member or range.`,
    "- Batch independent known lookups; inspect results before dependent follow-ups.",
    "- If two consecutive lookups have not changed what you will write, write or test the code.",
    `- If a ${terms.invocation} rejects an option or range, fix the syntax before reading the result. After no matches, check the target and path against returned locations, then use ${terms.symbolSearch} or ${terms.list}.`,
    "- Stop when the question is answered.",
  ].join("\n");
}
