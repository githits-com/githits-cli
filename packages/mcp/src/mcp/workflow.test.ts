import { describe, expect, it } from "bun:test";
import {
  CLI_WORKFLOW_TERMS,
  MCP_WORKFLOW_TERMS,
  type RetrievalWorkflowTerms,
  renderRetrievalWorkflow,
} from "./workflow.js";

const TERM_KEYS = Object.keys(
  MCP_WORKFLOW_TERMS,
) as (keyof RetrievalWorkflowTerms)[];

/** Replace each surface term with its key so both renderings can be compared. */
function neutral(text: string, terms: RetrievalWorkflowTerms): string {
  // Longest first so a term that contains another is replaced whole.
  return [...TERM_KEYS]
    .sort((a, b) => terms[b].length - terms[a].length)
    .reduce((out, key) => out.replaceAll(terms[key], `<${key}>`), text);
}

describe("renderRetrievalWorkflow", () => {
  it("renders the same rules for the MCP and CLI surfaces", () => {
    const mcp = renderRetrievalWorkflow(MCP_WORKFLOW_TERMS);
    const cli = renderRetrievalWorkflow(CLI_WORKFLOW_TERMS);
    expect(neutral(mcp, MCP_WORKFLOW_TERMS)).toBe(
      neutral(cli, CLI_WORKFLOW_TERMS),
    );
  });

  it("substitutes every term and leaves no placeholder", () => {
    for (const terms of [MCP_WORKFLOW_TERMS, CLI_WORKFLOW_TERMS]) {
      const text = renderRetrievalWorkflow(terms);
      for (const key of TERM_KEYS) expect(text, key).toContain(terms[key]);
      expect(text).not.toMatch(/\$\{|undefined/);
    }
  });

  it("uses each surface's tool spellings", () => {
    expect(renderRetrievalWorkflow(MCP_WORKFLOW_TERMS)).toContain(
      'Unknown declaration: `search` with `source: "symbol"`',
    );
    expect(renderRetrievalWorkflow(CLI_WORKFLOW_TERMS)).toContain(
      "Unknown declaration: `search --source symbol`",
    );
    expect(renderRetrievalWorkflow(MCP_WORKFLOW_TERMS)).toContain(
      "use `get_example` for cross-project usage patterns",
    );
    expect(renderRetrievalWorkflow(CLI_WORKFLOW_TERMS)).toContain(
      "use `example` for cross-project usage patterns",
    );
  });

  it("keeps the implementation purpose line first", () => {
    const [, , firstRule] =
      renderRetrievalWorkflow(CLI_WORKFLOW_TERMS).split("\n");
    expect(firstRule).toBe(
      "- When implementing, look things up to make a change, not to find changes to make.",
    );
  });
});
