import { basename } from "node:path";
import type { FileSystemService } from "../../services/filesystem-service.js";
import type {
  InitSetupScope,
  ManagedBlockSetup,
  SkillSetup,
} from "./agent-definitions.js";
import {
  getCodexHome,
  getGeminiHome,
  getXdgAgentHome,
  getZedHome,
} from "./config-homes.js";
import { GUIDANCE_INSTRUCTIONS, getSkillFilePaths } from "./guidance-assets.js";
import { hasManagedBlock } from "./guidance-block.js";
import { formatConfigPath } from "./setup-format.js";

/** Shared destinations are relative to the selected host's active profile. */
export function guidanceBase(
  agentId: string,
  scope: InitSetupScope,
  fs: FileSystemService,
): string {
  if (scope === "project") return fs.getCwd();
  return agentId === "gemini-cli" ? getGeminiHome(fs) : fs.getHomeDir();
}

/** Resolve an agent's instruction file path for the requested scope. */
export function resolveGuidanceInstructionPath(
  agentId: string,
  scope: InitSetupScope,
  fs: FileSystemService,
): string | null {
  const relative = GUIDANCE_INSTRUCTIONS[agentId]?.[scope];
  if (!relative) return null;
  if (scope === "user" && agentId === "codex-cli") {
    return fs.joinPath(getCodexHome(fs), "AGENTS.md");
  }
  if (scope === "user" && agentId === "opencode")
    return fs.joinPath(getXdgAgentHome(fs, agentId), "AGENTS.md");
  if (scope === "user" && agentId === "zed")
    return fs.joinPath(getZedHome(fs), "AGENTS.md");
  const base = guidanceBase(agentId, scope, fs);
  return fs.joinPath(base, ...relative.split("/"));
}

/** Codex skips blank global instructions, but selects project files by name first. */
export async function codexOverrideNotice(
  agents: readonly { id: string }[],
  scope: InitSetupScope,
  fs: FileSystemService,
): Promise<string | undefined> {
  if (!agents.some(({ id }) => id === "codex-cli")) return;
  const rules = resolveGuidanceInstructionPath("codex-cli", scope, fs);
  if (!rules) return;
  const override = fs.joinPath(fs.getDirname(rules), "AGENTS.override.md");
  if (!(await fs.isFile(override))) return;
  if (
    scope === "user" &&
    !(await fs.readFile(override, "strict").catch(() => "")).trim()
  )
    return;
  return `Codex reads ${formatConfigPath(override, fs)} instead of the adjacent AGENTS.md. Copy the GitHits block into the override file if you want Codex to use it.`;
}

interface ProtectedEntry {
  path: string;
  owner: string;
}

type Target = SkillSetup | ManagedBlockSetup;

function files(step: Target, fs: FileSystemService): string[] {
  if (step.method === "managed-block") return [step.targetPath];
  const root = fs.getDirname(step.targetPath);
  return getSkillFilePaths(step.skillName).map((relative) =>
    fs.joinPath(root, ...relative.split("/")),
  );
}

/** Skipping a catalog target does not imply that guidance is installed. */
export async function containsGuidance(
  step: Target,
  fs: FileSystemService,
): Promise<boolean> {
  if (step.method === "skill") {
    for (const path of files(step, fs)) {
      if (await fs.exists(path)) return true;
    }
    return false;
  }
  const content = await fs.readFile(step.targetPath).catch(() => undefined);
  return content !== undefined && hasManagedBlock(content, step.marker);
}

/** An instruction link can belong to a tool omitted from uninstall. */
export async function hasInstructionLink(
  path: string,
  fs: FileSystemService,
): Promise<boolean> {
  for (const scope of ["project", "user"] as const) {
    const paths = new Set<string>();
    for (const agentId of Object.keys(GUIDANCE_INSTRUCTIONS)) {
      const target = resolveGuidanceInstructionPath(agentId, scope, fs);
      if (target) paths.add(target);
    }
    if (!paths.has(path)) continue;
    for (const other of paths) {
      if (
        other !== path &&
        (await fs.isSymbolicLink(other).catch(() => false)) &&
        (await fs.realpath(other).catch(() => undefined)) ===
          (await fs.realpath(path))
      )
        return true;
    }
  }
  return false;
}

/** A broken link is removable even when another step already removed its target. */
export async function removableSkillFiles(
  step: SkillSetup,
  fs: FileSystemService,
): Promise<string[]> {
  const dir = fs.getDirname(step.targetPath);
  const linked = await fs.isSymbolicLink(dir);
  if (linked && (await fs.danglingLink(dir))) return [dir];
  const paths: string[] = [];
  for (const path of files(step, fs).reverse()) {
    if ((await fs.exists(path)) || (await fs.isSymbolicLink(path))) {
      if (linked) return [dir];
      paths.push(path);
    }
  }
  return paths;
}

export async function unprotectedGuidance<T extends Target>(
  selected: T[],
  retained: Target[],
  fs: FileSystemService,
): Promise<T[]> {
  return (await partitionGuidance(selected, retained, fs)).removable;
}

/** Preserve every alias needed to reach retained files. Resolve only the
 * parent when comparing entries we would unlink, including a directory link. */
export async function partitionGuidance<T extends Target>(
  selected: T[],
  retained: Target[],
  fs: FileSystemService,
): Promise<{ removable: T[]; protectedBy: Map<T, ProtectedEntry> }> {
  const protectedBy = new Map<T, ProtectedEntry>();
  if (!selected.length || !retained.length)
    return { removable: selected, protectedBy };
  const kept = new Map<string, string>();
  const resolve = async (path: string): Promise<string> =>
    fs.realpath(path).catch(() => path);
  const entry = async (path: string): Promise<string> =>
    fs.joinPath(await resolve(fs.getDirname(path)), basename(path));
  async function protectedEntry(path: string): Promise<string | undefined> {
    const name = await entry(path);
    if (kept.has(name)) return kept.get(name);
    // Do not infer the volume's case sensitivity from the platform.
    for (const [other, owner] of kept) {
      if (
        other.toLowerCase() === name.toLowerCase() &&
        (await resolve(other)) === (await resolve(name))
      )
        return owner;
    }
  }
  async function keep(path: string, owner: string): Promise<void> {
    for (let at = path; fs.getDirname(at) !== at; at = fs.getDirname(at)) {
      const name = await entry(at);
      if (kept.has(name)) continue;
      kept.set(name, owner);
      // Keep the named entry even if this retained tool cannot be read.
      // An inaccessible selected entry is reported by its own removal step.
      const target = await fs.linkTarget(name).catch(() => undefined);
      if (target) await keep(target, owner);
    }
  }
  for (const step of retained)
    for (const path of files(step, fs)) await keep(path, path);
  async function ownerOf(step: T): Promise<ProtectedEntry | undefined> {
    if (step.method === "managed-block") {
      const path = step.targetPath;
      const owner =
        (await protectedEntry(path)) ??
        (await protectedEntry(await resolve(path)));
      return owner ? { path, owner } : undefined;
    }
    const dir = fs.getDirname(step.targetPath);
    const owner = await protectedEntry(dir);
    if (owner) return { path: dir, owner };
    if (await fs.isSymbolicLink(dir).catch(() => false)) return;
    for (const path of files(step, fs)) {
      const retainedPath = await protectedEntry(path);
      if (retainedPath) return { path, owner: retainedPath };
    }
  }
  const removable: T[] = [];
  for (const step of selected) {
    const owner = await ownerOf(step);
    if (owner) protectedBy.set(step, owner);
    else removable.push(step);
  }
  return { removable, protectedBy };
}
