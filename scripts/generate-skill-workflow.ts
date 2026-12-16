import {
  RETRIEVAL_WORKFLOW_FIRST_LINE,
  RETRIEVAL_WORKFLOW_LAST_LINE,
  renderCliRetrievalWorkflow,
} from "../packages/mcp/src/mcp/workflow.ts";

/** The CLI skill whose workflow section is generated from the shared source. */
export const CLI_CODE_SKILL = "skills/githits-code/SKILL.md";

const ROOT = new URL("../", import.meta.url);

/**
 * Replace the workflow section of a skill, from its fixed first line through
 * its fixed last line, with the shared CLI rendering. The skill carries no
 * markers so its bytes stay identical to the benchmarked text. Throws when
 * either line is missing, repeated or out of order.
 */
export function renderCliSkillWorkflow(skill: string): string {
  const first = `${RETRIEVAL_WORKFLOW_FIRST_LINE}\n`;
  const last = `\n${RETRIEVAL_WORKFLOW_LAST_LINE}\n`;
  const start = skill.indexOf(first);
  const end = skill.indexOf(last, start);
  if (
    start === -1 ||
    end === -1 ||
    skill.indexOf(first, start + 1) !== -1 ||
    skill.indexOf(last, end + 1) !== -1
  ) {
    throw new Error(
      `${CLI_CODE_SKILL} needs exactly one workflow section from "${RETRIEVAL_WORKFLOW_FIRST_LINE}" to "${RETRIEVAL_WORKFLOW_LAST_LINE}"`,
    );
  }
  return (
    skill.slice(0, start) +
    `${renderCliRetrievalWorkflow()}\n` +
    skill.slice(end + last.length)
  );
}

async function generate(check: boolean): Promise<void> {
  const file = Bun.file(new URL(CLI_CODE_SKILL, ROOT));
  const current = (await file.text()).replaceAll("\r\n", "\n");
  const next = renderCliSkillWorkflow(current);
  if (check) {
    if (current !== next) {
      throw new Error(
        `Run bun run plugins:generate to update ${CLI_CODE_SKILL} from packages/mcp/src/mcp/workflow.ts`,
      );
    }
    return;
  }
  if (current !== next) await Bun.write(file, next);
}

if (import.meta.main) {
  await generate(process.argv.includes("--check"));
}
