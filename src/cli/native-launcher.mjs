#!/usr/bin/env node
// @ts-check
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { targets } from "./native-targets.mjs";

/** @param {string} message */
function fail(message) {
  console.error(`githits: ${message}`);
  process.exitCode = 1;
}

function launch() {
  const platform = `${process.platform}-${process.arch}`;
  const target = targets.find(t => t.os === process.platform && t.cpu === process.arch);
  if (!target) {
    return fail(`Unsupported platform ${platform}. Use a supported Node platform or install the last TypeScript CLI release.`);
  }

  const require = createRequire(import.meta.url);
  const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const reinstall = `Reinstall githits@${version} with --include=optional.`;
  let manifest;
  try {
    manifest = require.resolve(`${target.name}/package.json`);
  } catch {
    return fail(`Missing ${target.name}. ${reinstall}`);
  }
  const installed = require(manifest);
  if (installed.version !== version) {
    return fail(`Found ${target.name}@${installed.version}, expected ${version}. ${reinstall}`);
  }
  const child = spawn(join(dirname(manifest), target.executable), process.argv.slice(2), {
    stdio: "inherit",
    env: { ...process.env, GITHITS_LAUNCHER_PIDS: `${process.pid},${process.ppid}` },
  });
  const interrupt = () => child.kill("SIGINT");
  const terminate = () => child.kill("SIGTERM");
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", terminate);
  child.on("error", err => fail(`Cannot run ${target.name}. ${err.message}. ${reinstall}`));
  child.on("close", (code, signal) => {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", terminate);
    if (signal) process.kill(process.pid, signal);
    else if (code !== null && code >= 0) process.exitCode = code;
  });
}

launch();
