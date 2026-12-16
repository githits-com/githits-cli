import { describe, expect, it } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  CLI_WORKFLOW_TERMS,
  RETRIEVAL_WORKFLOW_MARKERS,
  renderRetrievalWorkflow,
} from "../packages/mcp/src/mcp/workflow.ts";
import {
  CLI_CODE_SKILL,
  renderCliSkillWorkflow,
} from "./generate-skill-workflow.ts";

const { start, end } = RETRIEVAL_WORKFLOW_MARKERS;

describe("renderCliSkillWorkflow", () => {
  it("replaces only the marked section and is idempotent", () => {
    const skill = `intro\n\n${start}\nstale text\n${end}\n\noutro\n`;
    const rendered = renderCliSkillWorkflow(skill);
    expect(rendered).toBe(
      `intro\n\n${start}\n${renderRetrievalWorkflow(CLI_WORKFLOW_TERMS)}\n${end}\n\noutro\n`,
    );
    expect(renderCliSkillWorkflow(rendered)).toBe(rendered);
  });

  it("rejects missing, repeated or reversed markers", () => {
    for (const skill of [
      "no markers",
      `${start}\nonly start`,
      `${end}\n${start}`,
      `${start}\n${end}\n${start}\n${end}`,
    ]) {
      expect(() => renderCliSkillWorkflow(skill), skill).toThrow(
        "needs exactly one",
      );
    }
  });

  it("keeps the committed CLI skill in sync with the shared source", async () => {
    const committed = (
      await readFile(join(import.meta.dir, "..", CLI_CODE_SKILL), "utf8")
    ).replaceAll("\r\n", "\n");
    expect(renderCliSkillWorkflow(committed)).toBe(committed);
  });
});
