import { describe, expect, it } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  RETRIEVAL_WORKFLOW_FIRST_LINE,
  RETRIEVAL_WORKFLOW_LAST_LINE,
  renderCliRetrievalWorkflow,
} from "../packages/mcp/src/mcp/workflow.ts";
import {
  CLI_CODE_SKILL,
  renderCliSkillWorkflow,
} from "./generate-skill-workflow.ts";

const first = RETRIEVAL_WORKFLOW_FIRST_LINE;
const last = RETRIEVAL_WORKFLOW_LAST_LINE;

// SHA-256 of the benchmarked githits-code SKILL.md (LF line endings).
const BENCHMARKED_SKILL_SHA256 =
  "4ee85eeeb9aa6775e0050c89e6fd4e250942e5c8d62e8f19f988487545fc1f97";

describe("renderCliSkillWorkflow", () => {
  it("replaces only the workflow section and is idempotent", () => {
    const skill = `intro\n\n${first}\nstale rule\n${last}\n\noutro\n`;
    const rendered = renderCliSkillWorkflow(skill);
    expect(rendered).toBe(
      `intro\n\n${renderCliRetrievalWorkflow()}\n\noutro\n`,
    );
    expect(renderCliSkillWorkflow(rendered)).toBe(rendered);
  });

  it("rejects missing, repeated or reversed section lines", () => {
    for (const skill of [
      "no workflow",
      `${first}\nonly the first line\n`,
      `\n${last}\n${first}\n`,
      `${first}\n\n${last}\n${first}\n\n${last}\n`,
    ]) {
      expect(() => renderCliSkillWorkflow(skill), skill).toThrow(
        "needs exactly one workflow section",
      );
    }
  });

  it("keeps the committed CLI skill identical to the benchmarked bytes", async () => {
    const committed = (
      await readFile(join(import.meta.dir, "..", CLI_CODE_SKILL), "utf8")
    ).replaceAll("\r\n", "\n");
    expect(renderCliSkillWorkflow(committed)).toBe(committed);
    expect(new Bun.CryptoHasher("sha256").update(committed).digest("hex")).toBe(
      BENCHMARKED_SKILL_SHA256,
    );
  });
});
