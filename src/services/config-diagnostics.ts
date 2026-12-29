import { TomlError } from "smol-toml";
import type { FileSystemService } from "./filesystem-service.js";

/** Only structured positions are safe. Parser messages can quote unrelated settings. */
export function invalidConfig(
  format: "JSON or JSONC" | "TOML" | "YAML",
  line?: number,
  column?: number,
): string {
  const location =
    line !== undefined && column !== undefined
      ? ` (line ${line}, column ${column})`
      : "";
  return `is not valid ${format}${location}`;
}

export function invalidToml(error: unknown): string {
  return error instanceof TomlError
    ? invalidConfig("TOML", error.line, error.column)
    : invalidConfig("TOML");
}

/** Settings are per user, regardless of the current project. */
export function formatSettingsPath(
  path: string,
  fs: FileSystemService,
): string {
  return collapsePrefix(path, fs.getHomeDir(), "~") ?? path;
}

/**
 * Collapse a known root prefix (home or cwd) in an absolute config path for
 * display. Picks the longest matching prefix so a repository checked out under
 * the home directory still renders as `./…` rather than `~/…`.
 *
 * Separator-agnostic (`/` or `\`) so it behaves correctly for Windows paths in
 * tests and at runtime.
 */
export function formatConfigPath(path: string, fs: FileSystemService): string {
  const candidates: Array<{ prefix: string; replacement: string }> = [
    { prefix: fs.getCwd(), replacement: "." },
    { prefix: fs.getHomeDir(), replacement: "~" },
  ];

  let best: { length: number; collapsed: string } | null = null;
  for (const { prefix, replacement } of candidates) {
    const collapsed = collapsePrefix(path, prefix, replacement);
    if (collapsed === null) continue;
    if (!best || prefix.length > best.length) {
      best = { length: prefix.length, collapsed };
    }
  }
  return best ? best.collapsed : path;
}

/**
 * A path from `realpath` or a link target, under the home folder as the user
 * knows it. When the home folder is itself a link, a resolved path does not
 * start with it, so `formatConfigPath` could not shorten it.
 */
export async function restoreHomePrefix(
  path: string,
  fs: FileSystemService,
): Promise<string> {
  const home = fs.getHomeDir();
  const cwd = fs.getCwd();
  const resolved = await fs.realpath(home).catch(() => home);
  // As in `formatConfigPath`, the longest matching prefix wins.
  if (cwd.length >= resolved.length && collapsePrefix(path, cwd, ".") !== null)
    return path;
  return collapsePrefix(path, resolved, home) ?? path;
}

/** Whether a path looks like a Windows path (drive letter or backslashes). */
function isWindowsLikePath(path: string): boolean {
  return /^[a-zA-Z]:/.test(path) || path.includes("\\");
}

/**
 * Replace `prefix` with `replacement` when `path` is `prefix` itself or sits
 * directly beneath it. Returns null when `path` is not under `prefix`. The
 * boundary must be a path separator so `/home/user2` is not treated as being
 * under `/home/user`. Windows paths are matched case-insensitively (the
 * filesystem is), while preserving the original casing in the output.
 */
function collapsePrefix(
  path: string,
  prefix: string,
  replacement: string,
): string | null {
  if (!prefix || prefix.length === 0) return null;
  const caseInsensitive = isWindowsLikePath(prefix);
  const cmpPath = caseInsensitive ? path.toLowerCase() : path;
  const cmpPrefix = caseInsensitive ? prefix.toLowerCase() : prefix;
  if (cmpPath === cmpPrefix) return replacement;
  if (!cmpPath.startsWith(cmpPrefix)) return null;
  const boundary = path.charAt(prefix.length);
  if (boundary !== "/" && boundary !== "\\") return null;
  return `${replacement}${path.slice(prefix.length)}`;
}
