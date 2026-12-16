import { describe, expect, it } from "bun:test";
import {
  CLI_WORKFLOW_TERMS,
  MCP_WORKFLOW_TERMS,
  RETRIEVAL_WORKFLOW_FIRST_LINE,
  RETRIEVAL_WORKFLOW_LAST_LINE,
  type RetrievalWorkflowTerms,
  renderCliRetrievalWorkflow,
  renderMcpRetrievalWorkflow,
  retrievalWorkflowRules,
} from "./workflow.js";

const TERM_KEYS = Object.keys(
  MCP_WORKFLOW_TERMS,
) as (keyof RetrievalWorkflowTerms)[];

/** Rule texts with wrapping removed and terms replaced by their keys. */
function neutralRules(terms: RetrievalWorkflowTerms): string[] {
  return retrievalWorkflowRules(terms).map(({ text }) =>
    [...TERM_KEYS]
      // Longest first so a term that contains another is replaced whole.
      .sort((a, b) => terms[b].length - terms[a].length)
      .reduce(
        (out, key) => out.replaceAll(terms[key], `<${key}>`),
        text.replaceAll("\n  ", " "),
      ),
  );
}

describe("retrieval workflow", () => {
  it("states the same rules on both surfaces", () => {
    expect(neutralRules(MCP_WORKFLOW_TERMS)).toEqual(
      neutralRules(CLI_WORKFLOW_TERMS),
    );
  });

  it("substitutes every term and leaves no placeholder", () => {
    for (const [render, terms] of [
      [renderCliRetrievalWorkflow, CLI_WORKFLOW_TERMS],
      [renderMcpRetrievalWorkflow, MCP_WORKFLOW_TERMS],
    ] as const) {
      const text = render();
      for (const key of TERM_KEYS) expect(text, key).toContain(terms[key]);
      expect(text).not.toMatch(/\$\{|undefined/);
    }
  });

  it("renders the CLI section wrapped, with research routing near the end", () => {
    const lines = renderCliRetrievalWorkflow().split("\n");
    expect(lines[0]).toBe(RETRIEVAL_WORKFLOW_FIRST_LINE);
    expect(lines.at(-1)).toBe(RETRIEVAL_WORKFLOW_LAST_LINE);
    expect(lines[2]).toBe(
      "- When implementing, look things up to make a change, not to find changes to make.",
    );
    expect(lines.at(-3)).toBe(
      "- When the answer is the deliverable or spans files, projects or versions, ask",
    );
    expect(lines.at(-2)).toBe(
      "  `research`; use `example` for cross-project usage patterns.",
    );
  });

  it("leads the MCP section with research routing and unwraps the rules", () => {
    const text = renderMcpRetrievalWorkflow();
    expect(text).toStartWith(
      "When the answer is the deliverable or spans files, projects or versions, ask `research`; use `get_example` for cross-project usage patterns.\n\n",
    );
    expect(text).not.toContain("\n  ");
    expect(text.match(/use `get_example`/g)).toHaveLength(1);
    expect(text).toContain(
      'Unknown declaration: `search` with `source: "symbol"`.',
    );
  });
});
