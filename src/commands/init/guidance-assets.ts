import { fileURLToPath } from "node:url";
import guidance from "../../../crates/githits/data/init-guidance.json";
import installedMcpSkill from "../../../crates/githits/data/installed-mcp-skill.json";
import type { FileSystemService } from "../../services/filesystem-service.js";
import type { SkillSetup } from "./agent-definitions.js";

export const GITHITS_GUIDANCE_MARKER = guidance.marker;

export const GITHITS_MCP_SKILL_NAME = "githits-mcp";

/** Canonical packaged skills copied by guided setup and removed by uninstall. */
export const GITHITS_SKILL_CATALOG = [
  {
    name: "githits-code",
    relativePath: ["skills", "githits-code", "SKILL.md"],
    references: ["references/code-and-docs.md"],
  },
  {
    name: GITHITS_MCP_SKILL_NAME,
    relativePath: ["skills", "githits-mcp", "SKILL.md"],
    references: [],
  },
  {
    name: "githits-onboarding",
    relativePath: ["skills", "githits-onboarding", "SKILL.md"],
    references: ["references/troubleshooting.md"],
  },
  {
    name: "githits-package",
    relativePath: ["skills", "githits-package", "SKILL.md"],
    references: ["references/package.md"],
  },
] as const;

/** Instruction block for setups that configure GitHits MCP. */
export const GITHITS_GUIDANCE_BLOCK = guidance.block;

/** Instruction block for CLI-only setups that install the CLI skills. */
export const GITHITS_CLI_GUIDANCE_BLOCK = guidance.cliBlock;

type GithitsSkillName = (typeof GITHITS_SKILL_CATALOG)[number]["name"];

/** Canonical and bundled-runtime candidate paths for each packaged skill. */
export const GITHITS_SKILL_SOURCE_PATHS: Record<
  GithitsSkillName,
  { sourcePath: string; sourcePathCandidates: string[] }
> = Object.fromEntries(
  GITHITS_SKILL_CATALOG.map((skill) => {
    const packagePath = skill.relativePath.join("/");
    return [
      skill.name,
      {
        sourcePath: fileURLToPath(
          new URL(`../../../${packagePath}`, import.meta.url),
        ),
        sourcePathCandidates: [
          fileURLToPath(new URL(`../${packagePath}`, import.meta.url)),
          fileURLToPath(new URL(`../../${packagePath}`, import.meta.url)),
        ],
      },
    ];
  }),
) as Record<
  GithitsSkillName,
  { sourcePath: string; sourcePathCandidates: string[] }
>;

/** Shared root used by agents that follow the Agent Skills convention. */
export const SHARED_AGENTS_SKILL_ROOT = [".agents", "skills"] as const;

/** Active agent skill installation roots keyed by detected agent and scope. */
export const GUIDANCE_SKILL_TARGETS: Record<
  string,
  {
    user?: readonly (readonly string[])[];
    project?: readonly (readonly string[])[];
  }
> = installedMcpSkill.roots;

/** Legacy skill roots retained only for explicit migration and uninstall. */
export const HISTORICAL_GUIDANCE_SKILL_TARGETS: Record<
  string,
  {
    user?: readonly (readonly string[])[];
    project?: readonly (readonly string[])[];
  }
> = guidance.historical;

export const GUIDANCE_INSTRUCTIONS: Record<
  string,
  { user?: string; project?: string }
> = guidance.instructions;
export const GITHITS_VSCODE_INSTRUCTIONS_HEADER = guidance.vscodeHeader;

/** VS Code user instruction header for CLI-only setups. */
export const GITHITS_CLI_VSCODE_INSTRUCTIONS_HEADER = guidance.cliVscodeHeader;

/** Files owned by direct skill setup, relative to the skill directory. */
export function getSkillFilePaths(skillName: string): readonly string[] {
  const skill = GITHITS_SKILL_CATALOG.find((entry) => entry.name === skillName);
  return ["SKILL.md", ...(skill?.references ?? [])];
}

/** One packaged skill file, retaining its exact authored text. */
export interface SkillSourceFile {
  relativePath: string;
  content: string;
}

/** Read a complete skill from the first available source directory. */
export async function readSkillSourceFiles(
  setup: SkillSetup,
  fs: FileSystemService,
): Promise<[SkillSourceFile, ...SkillSourceFile[]]> {
  const paths = Array.from(
    new Set([setup.sourcePath, ...(setup.sourcePathCandidates ?? [])]),
  );
  let lastError: unknown;
  for (const path of paths) {
    try {
      const files: [SkillSourceFile, ...SkillSourceFile[]] = [
        { relativePath: "SKILL.md", content: await fs.readFile(path) },
      ];
      for (const relativePath of getSkillFilePaths(setup.skillName).slice(1)) {
        const sourcePath = fs.joinPath(
          fs.getDirname(path),
          ...relativePath.split("/"),
        );
        files.push({ relativePath, content: await fs.readFile(sourcePath) });
      }
      return files;
    } catch (err) {
      lastError = err;
    }
  }

  const suffix = paths.length > 1 ? ` from ${paths.join(", ")}` : "";
  const detail =
    lastError instanceof Error ? lastError.message : String(lastError);
  throw new Error(
    `Cannot read ${setup.skillName} skill source${suffix}: ${detail}`,
  );
}

/** Read the packaged main skill content without altering its bytes. */
export async function readSkillSourceContent(
  setup: SkillSetup,
  fs: FileSystemService,
): Promise<string> {
  const files = await readSkillSourceFiles(setup, fs);
  return files[0].content;
}
