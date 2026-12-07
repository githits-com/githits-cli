import {
  memorySkillFiles,
  SkillsExtension,
} from "@modelcontextprotocol/server/ext/skills";
import skill from "../../../../skills/githits-mcp/SKILL.md" with {
  type: "text",
};

/** Prepare the embedded GitHits guide for attachment to modern MCP servers. */
export function loadGitHitsSkill(): Promise<SkillsExtension> {
  return SkillsExtension.load(
    memorySkillFiles({ "githits-mcp/SKILL.md": skill }),
    { strict: true },
  );
}
