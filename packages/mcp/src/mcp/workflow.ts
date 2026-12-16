/**
 * Single source for the retrieval workflow shared by the MCP guide
 * (`quick_start` and the `githits-mcp` skill) and the CLI `githits-code`
 * skill. The rules are surface-neutral; only tool references differ, so
 * each surface supplies its own spellings.
 *
 * The CLI rendering is byte-for-byte the benchmarked skill text, including
 * line wrapping and rule order. Small wording, order or layout changes have
 * measurably changed agent cost, so change this text only with a paired
 * benchmark run.
 *
 * `bun run plugins:generate` writes the CLI rendering into
 * `skills/githits-code/SKILL.md` between `RETRIEVAL_WORKFLOW_FIRST_LINE` and
 * `RETRIEVAL_WORKFLOW_LAST_LINE`, and `bun run plugins:check` rejects drift.
 * Edit the workflow here, never in the generated skill section.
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

export const RETRIEVAL_WORKFLOW_FIRST_LINE =
  "Follow this retrieval workflow to save time and reduce token usage while preserving correctness.";

export const RETRIEVAL_WORKFLOW_LAST_LINE =
  "- Stop when the question is answered.";

/** One workflow rule; `\n  ` marks where the CLI skill wraps it. */
export interface RetrievalWorkflowRule {
  id: string;
  text: string;
}

/** Workflow rules in benchmarked CLI order. */
export function retrievalWorkflowRules(
  t: RetrievalWorkflowTerms,
): RetrievalWorkflowRule[] {
  return [
    {
      id: "purpose",
      text: "When implementing, look things up to make a change, not to find changes to make.",
    },
    {
      id: "draft",
      text: "Write a first version once you know its entry points and the types you will call.\n  Let compile errors and failing checks choose further lookups.",
    },
    {
      id: "missing-fact",
      text: "Before a lookup, name the exact missing fact that could change your next action.\n  Reuse retrieved snippets that already support that action. Familiar APIs need no lookup.",
    },
    {
      id: "public-surface",
      text: "For an unfamiliar API, read its public signature, docs or one focused example. Read\n  implementation source only when an observed error, or required lifecycle or failure\n  behavior, depends on something the public surface leaves unstated.",
    },
    {
      id: "routing",
      text: `Known API: ${t.readSymbol}; skip layout discovery unless you need a file.\n  Unknown declaration: ${t.symbolSearch}. Occurrences, call sites or text: ${t.grep}.`,
    },
    {
      id: "direct-read",
      text: `Request ${t.directRead} directly; prefer one selector read over successive\n  small ranges. Reuse retrieved excerpts; fetch only the missing member or range.`,
    },
    {
      id: "batch",
      text: "Batch independent known lookups; inspect results before dependent follow-ups.",
    },
    {
      id: "stop-two",
      text: "If two consecutive lookups have not changed what you will write, write or test the code.",
    },
    {
      id: "recovery",
      text: `If a ${t.invocation} rejects an option or range, fix the syntax before reading the result.\n  After no matches, check the target and path against returned locations, then use\n  ${t.symbolSearch} or ${t.list}.`,
    },
    {
      id: "research",
      text: `When the answer is the deliverable or spans files, projects or versions, ask\n  ${t.research}; use ${t.example} for cross-project usage patterns.`,
    },
  ];
}

/** CLI skill section: the benchmarked bytes, wrapped, in benchmarked order. */
export function renderCliRetrievalWorkflow(
  terms: RetrievalWorkflowTerms = CLI_WORKFLOW_TERMS,
): string {
  return [
    RETRIEVAL_WORKFLOW_FIRST_LINE,
    "",
    ...retrievalWorkflowRules(terms).map(({ text }) => `- ${text}`),
    RETRIEVAL_WORKFLOW_LAST_LINE,
  ].join("\n");
}

/**
 * MCP guide section: the same rules unwrapped. The research rule leads as its
 * own sentence, the layout that kept research use in MCP agent evals.
 */
export function renderMcpRetrievalWorkflow(
  terms: RetrievalWorkflowTerms = MCP_WORKFLOW_TERMS,
): string {
  const unwrap = (text: string): string => text.replaceAll("\n  ", " ");
  const rules = retrievalWorkflowRules(terms);
  const research = rules.find(({ id }) => id === "research");
  if (!research) throw new Error("The workflow requires a research rule");
  return [
    unwrap(research.text),
    "",
    RETRIEVAL_WORKFLOW_FIRST_LINE,
    "",
    ...rules
      .filter(({ id }) => id !== "research")
      .map(({ text }) => `- ${unwrap(text)}`),
    RETRIEVAL_WORKFLOW_LAST_LINE,
  ].join("\n");
}
