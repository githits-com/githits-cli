import { posix, win32 } from "node:path";
import type { FileSystemService } from "../../services/filesystem-service.js";

/**
 * Returns platform-specific application data directory path.
 * macOS: ~/Library/Application Support
 * Windows: %APPDATA%
 * Linux: ~/.config
 */
export function getAppDataPath(fs: FileSystemService): string {
  const home = fs.getHomeDir();
  switch (process.platform) {
    case "win32":
      return fs.joinPath(
        process.env.APPDATA ?? fs.joinPath(home, "AppData", "Roaming"),
      );
    case "darwin":
      return fs.joinPath(home, "Library", "Application Support");
    default:
      return fs.joinPath(home, ".config");
  }
}

/** Use the same user directory for MCP settings and global instructions. */
export function getZedHome(fs: FileSystemService): string {
  if (process.platform === "win32")
    return fs.joinPath(getAppDataPath(fs), "Zed");
  return fs.joinPath(
    (process.platform !== "darwin" && process.env.XDG_CONFIG_HOME) ||
      fs.joinPath(fs.getHomeDir(), ".config"),
    "zed",
  );
}

export function relativeCodexHome(fs: FileSystemService): string | undefined {
  const override = process.env.CODEX_HOME;
  const paths = process.platform === "win32" ? win32 : posix;
  return override && !paths.isAbsolute(override)
    ? paths.resolve(fs.getCwd(), override)
    : undefined;
}

export function getCodexHome(fs: FileSystemService): string {
  return (
    relativeCodexHome(fs) ??
    (process.env.CODEX_HOME || fs.joinPath(fs.getHomeDir(), ".codex"))
  );
}
