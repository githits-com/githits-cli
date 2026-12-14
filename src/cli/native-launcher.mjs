#!/usr/bin/env node
// @ts-check
import { spawn } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

/** @param {string} message */
function fail(message) {
  if (process.argv.slice(2).includes("--json")) {
    console.error(
      JSON.stringify({ error: message, code: "UNKNOWN", retryable: false }),
    );
  } else {
    const width = process.stderr.columns || 80;
    let line = "githits:";
    for (const word of message.split(/\s+/)) {
      if (line.length + word.length + 1 > width) {
        console.error(line);
        line = word;
      } else {
        line += ` ${word}`;
      }
    }
    console.error(line);
  }
  process.exitCode = 1;
}

async function launch() {
  // npm bin symlinks may be preserved by NODE_OPTIONS.
  const entry = pathToFileURL(realpathSync(new URL(import.meta.url)));
  /** @type {typeof import("./native-targets.mjs")} */
  const { targets } = await import(new URL("./native-targets.mjs", entry).href);
  const platform = `${process.platform}-${process.arch}`;
  const target = targets.find(
    (t) => t.os === process.platform && t.cpu === process.arch,
  );
  if (!target) {
    return fail(
      `Unsupported platform ${platform}. Use a supported Node platform or install the last TypeScript CLI release.`,
    );
  }

  const require = createRequire(entry);
  const { version } = JSON.parse(
    readFileSync(new URL("../package.json", entry), "utf8"),
  );
  const reinstall = `Reinstall githits@${version} from the same source with --include=optional.`;
  let manifest, installed;
  try {
    manifest = require.resolve(`${target.name}/package.json`);
    installed = require(manifest);
  } catch {
    return fail(`Missing or invalid ${target.name}. ${reinstall}`);
  }
  if (installed.version !== version) {
    return fail(
      `Found ${target.name}@${installed.version}, expected ${version}. ${reinstall}`,
    );
  }
  const child = spawn(
    join(dirname(manifest), target.executable),
    process.argv.slice(2),
    {
      stdio: "inherit",
      env: {
        ...process.env,
        GITHITS_LAUNCHER_PIDS: `${process.pid},${process.ppid}`,
      },
    },
  );
  const interrupt = () => child.kill("SIGINT");
  const terminate = () => child.kill("SIGTERM");
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", terminate);
  child.on("error", (err) =>
    fail(`Cannot run ${target.name}. ${err.message}. ${reinstall}`),
  );
  child.on("close", (code, signal) => {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", terminate);
    if (signal) process.kill(process.pid, signal);
    else if (code !== null && code >= 0) process.exitCode = code;
  });
}

launch();
