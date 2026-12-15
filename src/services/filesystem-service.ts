import { isUtf8 } from "node:buffer";
import { randomUUID } from "node:crypto";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  realpath as realpathPath,
  rename as renamePath,
  rmdir,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join, sep } from "node:path";

/**
 * Service interface for file system operations.
 * Abstraction allows for easy testing with mock implementations.
 */
export interface FileSystemService {
  /** Read file contents as string */
  readFile(path: string, decoding?: "strict"): Promise<string>;

  /** Return a dangling file or ancestor link and its intended target. */
  danglingLink(
    path: string,
  ): Promise<{ link: string; target: string } | undefined>;

  /** Write string contents to file with optional mode */
  writeFile(path: string, contents: string, mode?: number): Promise<void>;

  /** Create a new file exclusively, failing if the path already exists */
  writeFileExclusive(
    path: string,
    contents: string,
    mode?: number,
  ): Promise<void>;

  /** Delete file if it exists */
  deleteFile(path: string): Promise<void>;

  /** Delete directory if it exists and is empty */
  deleteDirIfEmpty(path: string): Promise<void>;

  /** Atomically rename a path on the same filesystem */
  rename(source: string, destination: string): Promise<void>;

  /** Check if file exists */
  exists(path: string): Promise<boolean>;

  /** Ensure directory exists, creating parent directories recursively as needed */
  ensureDir(path: string, mode?: number): Promise<void>;

  /** Create a unique temporary directory owned by the caller. */
  createTempDir(prefix: string): Promise<string>;

  /** Get user home directory */
  getHomeDir(): string;

  /** Join path segments */
  joinPath(...segments: string[]): string;

  /** Get current working directory */
  getCwd(): string;

  /** Get directory name from path */
  getDirname(path: string): string;

  /** List directory contents */
  readdir(path: string): Promise<string[]>;

  /** Resolve a path to its canonical path, following symbolic links. */
  realpath(path: string): Promise<string>;

  /** Check if path is a directory */
  isDirectory(path: string): Promise<boolean>;

  /** Check the path itself for a symbolic link; return false when missing. */
  isSymbolicLink(path: string): Promise<boolean>;

  /** Immediate destination, retaining any intermediate symbolic links. */
  linkTarget(path: string): Promise<string | undefined>;

  /** Check if the followed path is a regular file; return false when missing. */
  isFile(path: string): Promise<boolean>;

  /**
   * Write file atomically by writing to a temp file then renaming.
   * Ensures the target file is never left in a half-written state.
   * The temp file is created in the same directory as the target
   * so rename() is atomic on the same filesystem.
   * An optional maximum mode intersects with an existing file's permissions.
   */
  atomicWriteFile(
    path: string,
    contents: string,
    maximumMode?: number,
  ): Promise<void>;
}

export class InvalidUtf8Error extends Error {
  constructor(readonly path: string) {
    super("Invalid UTF-8");
  }
}

/**
 * Production implementation using node:fs/promises.
 */
export class FileSystemServiceImpl implements FileSystemService {
  async readFile(path: string, decoding?: "strict"): Promise<string> {
    if (!decoding) return readFile(path, "utf-8");
    const bytes = await readFile(path);
    if (!isUtf8(bytes)) throw new InvalidUtf8Error(path);
    return bytes.toString("utf8");
  }

  async danglingLink(
    path: string,
  ): Promise<{ link: string; target: string } | undefined> {
    for (let link = path; ; link = dirname(link)) {
      try {
        await stat(link);
        return undefined;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      if (await this.isSymbolicLink(link)) {
        // Resolve leading parent steps from the existing link directory.
        // Leave "missing/../file" intact: the OS must traverse "missing".
        let target = link;
        do {
          let value = await readlink(target);
          if (isAbsolute(value)) target = value;
          else {
            let base = dirname(target);
            while (
              value.startsWith(`..${sep}`) ||
              value.startsWith(`.${sep}`)
            ) {
              if (value.startsWith(`..${sep}`))
                base = dirname(await realpathPath(base));
              value = value.slice(value.indexOf(sep) + 1);
            }
            target = `${base}${sep}${value}`;
          }
        } while (await this.isSymbolicLink(target));
        return { link, target };
      }
      if (dirname(link) === link) return undefined;
    }
  }

  async writeFile(
    path: string,
    contents: string,
    mode?: number,
  ): Promise<void> {
    await writeFile(path, contents, { mode });
  }

  async writeFileExclusive(
    path: string,
    contents: string,
    mode?: number,
  ): Promise<void> {
    await writeFile(path, contents, { mode, flag: "wx" });
  }

  async deleteFile(path: string): Promise<void> {
    try {
      await unlink(path);
    } catch (error) {
      // Ignore if file doesn't exist
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw error;
      }
    }
  }

  async deleteDirIfEmpty(path: string): Promise<void> {
    try {
      await rmdir(path);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (
        code !== "ENOENT" &&
        code !== "ENOTEMPTY" &&
        code !== "EEXIST" &&
        code !== "ENOTDIR"
      ) {
        throw error;
      }
    }
  }

  async rename(source: string, destination: string): Promise<void> {
    await renamePath(source, destination);
  }

  async exists(path: string): Promise<boolean> {
    try {
      await stat(path);
      return true;
    } catch {
      return false;
    }
  }

  async ensureDir(path: string, mode?: number): Promise<void> {
    await mkdir(path, { recursive: true, mode });
  }

  async createTempDir(prefix: string): Promise<string> {
    return mkdtemp(join(tmpdir(), prefix));
  }

  getHomeDir(): string {
    return homedir();
  }

  joinPath(...segments: string[]): string {
    return join(...segments);
  }

  getCwd(): string {
    return process.cwd();
  }

  getDirname(path: string): string {
    return dirname(path);
  }

  async readdir(path: string): Promise<string[]> {
    return readdir(path);
  }

  async realpath(path: string): Promise<string> {
    return realpathPath(path);
  }

  async isDirectory(path: string): Promise<boolean> {
    try {
      const stats = await stat(path);
      return stats.isDirectory();
    } catch {
      return false;
    }
  }

  async isSymbolicLink(path: string): Promise<boolean> {
    try {
      return (await lstat(path)).isSymbolicLink();
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") return false;
      throw error;
    }
  }

  async linkTarget(path: string): Promise<string | undefined> {
    if (!(await this.isSymbolicLink(path))) return;
    const target = await readlink(path);
    // A symlink before ".." must be traversed before the parent step.
    return isAbsolute(target)
      ? target
      : `${await realpathPath(dirname(path))}${sep}${target}`;
  }

  async isFile(path: string): Promise<boolean> {
    try {
      return (await stat(path)).isFile();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw error;
    }
  }

  async atomicWriteFile(
    path: string,
    contents: string,
    maximumMode?: number,
  ): Promise<void> {
    const tmpPath = `${path}.${process.pid}.${randomUUID()}.tmp`;
    const normalizedMaximum =
      maximumMode === undefined ? undefined : maximumMode & 0o777;
    // Existing modes are preserved unless a caller supplies a cap. New files
    // use that cap or default to 0600. Rename is atomic at filesystem rename
    // granularity; this does not claim power-loss durability.
    let mode = normalizedMaximum ?? 0o600;
    try {
      const existing = await stat(path);
      const existingMode = existing.mode & 0o777;
      mode =
        normalizedMaximum === undefined
          ? existingMode
          : existingMode & normalizedMaximum;
    } catch {
      // File doesn't exist yet — use default
    }
    try {
      await writeFile(tmpPath, contents, { mode });
      // File creation applies the process umask even to a preserved mode.
      if (normalizedMaximum === undefined && process.platform !== "win32")
        await chmod(tmpPath, mode);
      await renamePath(tmpPath, path);
    } catch (error) {
      // Clean up temp file on failure
      try {
        await unlink(tmpPath);
      } catch {
        // Ignore cleanup errors
      }
      throw error;
    }
  }
}
