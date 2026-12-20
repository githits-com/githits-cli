#!/usr/bin/env node
// @ts-check
/**
 * @param {string} message
 * @param {string} [pin]
 */
function fail(message, pin = "") {
  const advice = `If an AI tool starts GitHits for you, replace githits@latest with ${pin} in its MCP settings.`;
  const nextStep = pin ? `\n\n  npx -y ${pin}\n\n${advice}` : "";
  const separator = process.argv.indexOf("--", 2);
  if (
    process.argv
      .slice(2, separator < 0 ? undefined : separator)
      .includes("--json")
  ) {
    console.error(
      JSON.stringify({
        error: message + nextStep,
        code: "UNKNOWN",
        retryable: false,
      }),
    );
  } else {
    const width = process.stderr.columns || 80;
    for (const paragraph of (pin
      ? message + nextStep
      : `githits: ${message}`
    ).split("\n")) {
      if (paragraph.startsWith("  ")) {
        console.error(paragraph);
        continue;
      }
      let line = "";
      for (const word of paragraph.split(/\s+/)) {
        if (line && line.length + word.length + 1 > width) {
          console.error(line);
          line = "";
        }
        line = line ? `${line} ${word}` : word;
      }
      console.error(line);
    }
  }
  process.exitCode = 1;
}

async function launch() {
  // A preserved extensionless npm symlink may start under the CommonJS
  // loader. Dynamic imports work under either loader.
  const { spawn } = await import("node:child_process");
  const { isatty } = await import("node:tty");
  const { readFileSync, realpathSync } = await import("node:fs");
  const { createRequire } = await import("node:module");
  const { dirname, join } = await import("node:path");
  const { pathToFileURL } = await import("node:url");
  const entry = pathToFileURL(
    realpathSync(/** @type {string} */ (process.argv[1])),
  );
  /** @type {typeof import("./native-targets.mjs")} */
  const { targets, lastTypeScriptVersion } = await import(
    new URL("./native-targets.mjs", entry).href
  );
  const platform = `${process.platform}-${process.arch}`;
  const target = targets.find(
    (t) => t.os === process.platform && t.cpu === process.arch,
  );
  if (!target) {
    const supportedByPreviousCli = new Map([
      ["darwin-x64", "Intel Macs"],
      ["win32-ia32", "32-bit Windows"],
      ["freebsd-x64", "FreeBSD"],
    ]);
    const name = supportedByPreviousCli.get(platform);
    if (!name) {
      const label =
        process.platform === "freebsd" ? `FreeBSD (${platform})` : platform;
      return fail(`This version of GitHits does not run on ${label}.`);
    }
    const pin = `githits@${lastTypeScriptVersion}`;
    return fail(
      `This version of GitHits does not run on ${name} (${platform}). Use the last version that does:`,
      pin,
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
  // A terminal sends Ctrl-C to the whole foreground group. Forwarding it
  // again can cancel the next operation after the child handled the key.
  // Keep the listener so the launcher waits for the child's exit status.
  const forwardInterrupt = process.platform !== "win32" && !isatty(0);
  const interrupt = () => {
    if (forwardInterrupt) child.kill("SIGINT");
  };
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
