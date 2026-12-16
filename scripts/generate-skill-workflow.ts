import {
  CLI_WORKFLOW_TERMS,
  RETRIEVAL_WORKFLOW_MARKERS,
  renderRetrievalWorkflow,
} from "../packages/mcp/src/mcp/workflow.ts";

/** The CLI skill whose workflow section is generated from the shared source. */
export const CLI_CODE_SKILL = "skills/githits-code/SKILL.md";

const ROOT = new URL("../", import.meta.url);

/**
 * Replace the marked workflow section of a skill with the shared CLI
 * rendering. Throws when the markers are missing, repeated or out of order.
 */
export function renderCliSkillWorkflow(skill: string): string {
  const { start, end } = RETRIEVAL_WORKFLOW_MARKERS;
  const first = skill.indexOf(start);
  const last = skill.indexOf(end);
  if (
    first === -1 ||
    last === -1 ||
    last < first ||
    skill.indexOf(start, first + 1) !== -1 ||
    skill.indexOf(end, last + 1) !== -1
  ) {
    throw new Error(
      `${CLI_CODE_SKILL} needs exactly one ${start} ... ${end} section`,
    );
  }
  const section = `${start}\n${renderRetrievalWorkflow(CLI_WORKFLOW_TERMS)}\n${end}`;
  return skill.slice(0, first) + section + skill.slice(last + end.length);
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
