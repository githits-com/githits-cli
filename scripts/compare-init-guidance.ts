// The native comparison creates a private home and project for each fixture.
import { join, relative } from "node:path";
import type {
  ManagedBlockSetup,
  SkillSetup,
} from "../src/commands/init/agent-definitions.js";
import {
  GITHITS_CLI_GUIDANCE_BLOCK,
  GITHITS_CLI_VSCODE_INSTRUCTIONS_HEADER,
  GITHITS_GUIDANCE_BLOCK,
  GITHITS_GUIDANCE_MARKER,
  GITHITS_SKILL_CATALOG,
  GITHITS_SKILL_SOURCE_PATHS,
  GITHITS_VSCODE_INSTRUCTIONS_HEADER,
  GUIDANCE_SKILL_TARGETS,
  HISTORICAL_GUIDANCE_SKILL_TARGETS,
} from "../src/commands/init/guidance-assets.js";
import {
  guidanceBase,
  resolveGuidanceInstructionPath,
} from "../src/commands/init/guidance-paths.js";
import {
  executeCompositeSetup,
  executeManagedBlockUninstall,
  executeSkillUninstall,
  isSetupAlreadyConfigured,
} from "../src/commands/init/setup-handlers.js";
import { ExecServiceImpl } from "../src/services/exec-service.js";
import { FileSystemServiceImpl } from "../src/services/filesystem-service.js";

const [scope, action, selection] = process.argv.slice(2);
if (
  !selection ||
  (scope !== "user" && scope !== "project") ||
  !process.env.INIT_FIXTURE
)
  throw new Error("Missing isolated fixture");
const fs = new FileSystemServiceImpl();
const exec = new ExecServiceImpl();
const base = scope === "user" ? fs.getHomeDir() : fs.getCwd();
const skills = new Map<string, SkillSetup>();
const blocks = new Map<string, ManagedBlockSetup>();
const historical = new Map<string, SkillSetup>();
for (const [id, profile] of JSON.parse(selection) as [string, string][]) {
  for (const [targets, map] of [
    [GUIDANCE_SKILL_TARGETS, skills],
    [HISTORICAL_GUIDANCE_SKILL_TARGETS, historical],
  ] as const) {
    if (map === historical && action === "direct") continue;
    for (const root of targets[id]?.[scope] ?? []) {
      for (const { name } of GITHITS_SKILL_CATALOG) {
        if (
          map === historical ||
          (action === "install" && profile === "remote")
        ) {
          if (name !== "githits-mcp") continue;
        } else if (
          action === "direct" &&
          name !== "githits-code" &&
          name !== "githits-package"
        )
          continue;
        const targetPath = join(
          guidanceBase(id, scope, fs),
          ...root,
          name,
          "SKILL.md",
        );
        map.set(targetPath, {
          method: "skill",
          skillName: name,
          targetPath,
          ...GITHITS_SKILL_SOURCE_PATHS[name],
        });
      }
    }
  }
  const targetPath = resolveGuidanceInstructionPath(id, scope, fs);
  if (targetPath) {
    const cli = action === "direct";
    blocks.set(targetPath, {
      method: "managed-block",
      targetPath,
      marker: GITHITS_GUIDANCE_MARKER,
      ...(cli
        ? { blockContent: GITHITS_CLI_GUIDANCE_BLOCK, keepNonCliBlock: true }
        : { blockContent: GITHITS_GUIDANCE_BLOCK }),
      ...(scope === "user" && (id === "vscode" || id === "vscode-insiders")
        ? {
            fileHeader: cli
              ? GITHITS_CLI_VSCODE_INSTRUCTIONS_HEADER
              : GITHITS_VSCODE_INSTRUCTIONS_HEADER,
          }
        : {}),
    });
  }
}
const steps = [...skills.values(), ...blocks.values()];
const rows: unknown[] = [];
if (action !== "remove") {
  const setup = { method: "composite" as const, steps };
  const result = await executeCompositeSetup(setup, fs, exec);
  if (
    result.status === "failed" ||
    !(await isSetupAlreadyConfigured(setup, fs, exec))
  )
    throw new Error(result.message);
  for (const change of result.changes ?? []) {
    if (change.kind === "command") throw new Error("Unexpected command");
    rows.push([relative(base, change.path), change.kind, change.change]);
  }
}
for (const step of [
  ...(action === "remove" ? steps : []),
  ...historical.values(),
]) {
  const result =
    step.method === "skill"
      ? await executeSkillUninstall(step, fs)
      : await executeManagedBlockUninstall(step, fs);
  if (result.status === "failed") throw new Error(result.message);
  for (const change of result.changes ?? []) {
    if (change.kind === "command") throw new Error("Unexpected command");
    rows.push([relative(base, change.path), change.kind, change.change]);
  }
}
process.stdout.write(JSON.stringify(rows));
