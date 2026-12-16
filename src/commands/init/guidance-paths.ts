import { basename } from "node:path";
import type { FileSystemService } from "../../services/filesystem-service.js";
import type { ManagedBlockSetup, SkillSetup } from "./agent-definitions.js";
import { GUIDANCE_INSTRUCTIONS, getSkillFilePaths } from "./guidance-assets.js";
import { hasManagedBlock } from "./guidance-block.js";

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
    const base = scope === "project" ? fs.getCwd() : fs.getHomeDir();
    const paths = new Set<string>();
    for (const target of Object.values(GUIDANCE_INSTRUCTIONS)) {
      const relative = target[scope];
      if (relative) paths.add(fs.joinPath(base, ...relative.split("/")));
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

/** Preserve every alias needed to reach retained files. Resolve only the
 * parent when comparing entries we would unlink, including a directory link. */
export async function unprotectedGuidance<T extends Target>(
  selected: T[],
  retained: Target[],
  fs: FileSystemService,
): Promise<T[]> {
  if (!selected.length || !retained.length) return selected;
  const kept = new Set<string>();
  const resolve = async (path: string): Promise<string> =>
    fs.realpath(path).catch(() => path);
  const entry = async (path: string): Promise<string> =>
    fs.joinPath(await resolve(fs.getDirname(path)), basename(path));
  async function protectedEntry(path: string): Promise<boolean> {
    const name = await entry(path);
    if (kept.has(name)) return true;
    // Do not infer the volume's case sensitivity from the platform.
    for (const other of kept) {
      if (
        other.toLowerCase() === name.toLowerCase() &&
        (await resolve(other)) === (await resolve(name))
      )
        return true;
    }
    return false;
  }
  async function keep(path: string): Promise<void> {
    for (let at = path; fs.getDirname(at) !== at; at = fs.getDirname(at)) {
      const name = await entry(at);
      if (kept.has(name)) continue;
      kept.add(name);
      // Keep the named entry even if this retained tool cannot be read.
      // An inaccessible selected entry is reported by its own removal step.
      const target = await fs.linkTarget(name).catch(() => undefined);
      if (target) await keep(target);
    }
  }
  for (const step of retained)
    for (const path of files(step, fs)) await keep(path);
  const result: T[] = [];
  for (const step of selected) {
    if (step.method === "managed-block") {
      if (
        !(await protectedEntry(step.targetPath)) &&
        !(await protectedEntry(await resolve(step.targetPath)))
      )
        result.push(step);
      continue;
    }
    const dir = fs.getDirname(step.targetPath);
    if (await protectedEntry(dir)) continue;
    if (await fs.isSymbolicLink(dir).catch(() => false)) {
      result.push(step);
      continue;
    }
    const protectedFiles = await Promise.all(
      files(step, fs).map(protectedEntry),
    );
    if (!protectedFiles.includes(true)) result.push(step);
  }
  return result;
}
