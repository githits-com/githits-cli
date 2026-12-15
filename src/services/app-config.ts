import { parse as parseToml } from "smol-toml";
import {
  getAuthConfigPath,
  getLegacyMacAuthConfigPath,
} from "./app-config-paths.js";
import { formatSettingsPath, invalidToml } from "./config-diagnostics.js";
import type { FileSystemService } from "./filesystem-service.js";

/** The parsed contents of the shared GitHits TOML configuration document. */
export interface AppConfigDocument {
  configPath: string;
  data: unknown;
}

/** Raised when the shared GitHits configuration cannot be read or parsed. */
export class AppConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AppConfigError";
  }
}

/**
 * Locate and parse GitHits' shared TOML configuration document.
 *
 * A missing document is represented by an empty object at the canonical path.
 * On macOS, an existing legacy Application Support document is read when the
 * canonical document is absent. Surface-specific loaders validate `data`.
 */
export async function readAppConfig(
  fs: FileSystemService,
): Promise<AppConfigDocument> {
  const canonical = getAuthConfigPath(fs);
  const paths = [canonical];
  if (process.platform === "darwin") paths.push(getLegacyMacAuthConfigPath(fs));

  for (const configPath of paths) {
    const path = formatSettingsPath(configPath, fs);
    let source: string;
    try {
      source = await fs.readFile(configPath);
    } catch (error) {
      // Only a missing file allows switching to another storage configuration.
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT") continue;
      throw new AppConfigError(
        `Could not read your GitHits settings file \`${path}\`. Check that the path points to a file you can read, then run the command again.`,
      );
    }
    try {
      return { configPath, data: parseToml(source) };
    } catch (error) {
      throw new AppConfigError(
        `Your GitHits settings file \`${path}\` ${invalidToml(error)}. Fix the file, then run the command again.`,
      );
    }
  }
  return { configPath: canonical, data: {} };
}
