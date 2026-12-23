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

/** Gemini uses the same home override for settings, skills and instructions. */
export function getGeminiHome(
  fs: FileSystemService,
  env: Record<string, string | undefined> = process.env,
): string {
  const value = env.GEMINI_CLI_HOME;
  if (!value) return fs.getHomeDir();
  const paths = process.platform === "win32" ? win32 : posix;
  return paths.isAbsolute(value) &&
    (paths !== win32 || win32.parse(value).root.length > 1)
    ? paths.normalize(value)
    : paths.resolve(fs.getCwd(), value);
}

/** Resolve CLI settings independently of any legacy editor extension storage. */
export function getClinePath(
  fs: FileSystemService,
  target: "cline" | "clineSettings",
): string {
  const paths = process.platform === "win32" ? win32 : posix;
  const override = (key: string): string | undefined => {
    const value = process.env[key]?.trim();
    return value ? paths.resolve(fs.getCwd(), value) : undefined;
  };
  const home = override("CLINE_DIR") ?? fs.joinPath(fs.getHomeDir(), ".cline");
  const data = override("CLINE_DATA_DIR");
  if (target === "cline") return data ?? home;
  return (
    override("CLINE_MCP_SETTINGS_PATH") ??
    fs.joinPath(
      data ?? fs.joinPath(home, "data"),
      "settings",
      "cline_mcp_settings.json",
    )
  );
}

/** Follow the editor's user data resolver without redirecting other app profiles. */
export function getVSCodeHome(
  fs: FileSystemService,
  insiders: boolean,
): string {
  const paths = process.platform === "win32" ? win32 : posix;
  const cwd = paths.resolve(fs.getCwd(), process.env.VSCODE_CWD || "");
  const portable = process.env.VSCODE_PORTABLE;
  if (portable) return paths.resolve(cwd, portable, "user-data");
  const custom =
    process.env.VSCODE_APPDATA ||
    (process.platform === "linux" && process.env.XDG_CONFIG_HOME);
  return fs.joinPath(
    custom ? paths.resolve(cwd, custom) : getAppDataPath(fs),
    insiders ? "Code - Insiders" : "Code",
  );
}

/** OpenCode and Kilo resolve an explicit config directory before the XDG default. */
export function getXdgAgentHome(
  fs: FileSystemService,
  agent: "opencode" | "kilo",
): string {
  const paths = process.platform === "win32" ? win32 : posix;
  const override =
    agent === "opencode"
      ? process.env.OPENCODE_CONFIG_DIR
      : process.env.KILO_CONFIG_DIR;
  if (override) return paths.resolve(fs.getCwd(), override);
  const xdg = process.env.XDG_CONFIG_HOME;
  return fs.joinPath(
    xdg
      ? paths.resolve(fs.getCwd(), xdg)
      : fs.joinPath(fs.getHomeDir(), ".config"),
    agent,
  );
}

/** Use the same user directory for MCP settings and global instructions. */
export function getZedHome(fs: FileSystemService): string {
  if (process.platform === "win32")
    return fs.joinPath(getAppDataPath(fs), "Zed");
  const xdg = process.platform !== "darwin" && process.env.XDG_CONFIG_HOME;
  return fs.joinPath(
    xdg
      ? posix.resolve(fs.getCwd(), xdg)
      : fs.joinPath(fs.getHomeDir(), ".config"),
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
