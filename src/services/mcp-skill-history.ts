import installedMcpSkill from "../../crates/githits/data/installed-mcp-skill.json";

/** Verified exact skill hashes from published CLI releases before managed installs. */
export const LEGACY_MCP_SKILL_HASHES: readonly string[] =
  installedMcpSkill.legacyHashes;
