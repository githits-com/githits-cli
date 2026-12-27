import { stripVTControlCharacters } from "node:util";
import catalog from "../../../crates/githits/data/init-hosts.json";
import type { ExecService } from "../../services/exec-service.js";

const PI_VERSION_TIMEOUT_MS = 5_000;
const VERSION = /^(?:pi\s+)?v?(\d+)\.(\d+)\.\d+(?:[-+]\S+)?$/i;

/** Whether `pi --version` output names a release with built-in MCP support. */
export function hasNativePiMcp(output: string): boolean {
  const [minMajor = 0, minMinor = 0] = catalog.piNative.since;
  for (const line of stripVTControlCharacters(output).split(/\r?\n/)) {
    const version = line.trim().match(VERSION);
    if (!version) continue;
    const major = Number(version[1]);
    return (
      major > minMajor || (major === minMajor && Number(version[2]) >= minMinor)
    );
  }
  return false;
}

/**
 * Unknown versions report false, so setup keeps the pi-mcp-adapter route used
 * for older Pi releases.
 */
export async function supportsNativePiMcp(
  exec: ExecService,
  command: string,
): Promise<boolean> {
  try {
    const result = await exec.exec(command, ["--version"], {
      timeoutMs: PI_VERSION_TIMEOUT_MS,
    });
    return (
      result.exitCode === 0 &&
      hasNativePiMcp(`${result.stdout}\n${result.stderr}`)
    );
  } catch {
    return false;
  }
}
