// Only called through the temporary executable shims in the comparison test.
import {
  appendFileSync,
  existsSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";

const [binary, ...args] = process.argv.slice(2);
const {
  INIT_FIXTURE: scenario,
  INIT_TARGET: target,
  INIT_CALLS: calls,
} = process.env;
if (!target || !scenario || !calls) throw new Error("Missing isolated fixture");
appendFileSync(calls, `${JSON.stringify([binary, ...args])}\n`);
function fail(message: string): never {
  console.error(message);
  process.exit(2);
}
const [verb, op] = args;
if (verb === "--version") process.exit(0);
if (binary === "pi") {
  const installed = "adapter";
  if (verb === "list") {
    if (
      scenario === "failed-inspection" ||
      (scenario === "failed-verification" && !existsSync(installed))
    )
      fail("cannot list packages");
    if (scenario === "settings-warning") {
      console.error(
        "Warning (package command, global settings): unreadable settings",
      );
    } else if (existsSync(installed))
      console.log("User packages:\n  npm:pi-mcp-adapter");
    if (scenario === "project-adapter")
      console.log("Project packages:\n  npm:pi-mcp-adapter");
  } else if (verb === "install") {
    if (scenario === "install-failure") fail("install failed");
    writeFileSync(installed, "");
    if (scenario === "file-failure") writeFileSync(target, "{");
  } else if (verb === "remove") {
    if (scenario === "remove-failure") fail("removal failed");
    if (
      !existsSync(installed) ||
      scenario === "false-absence" ||
      scenario === "settings-warning"
    ) {
      const message = "No matching package found for npm:pi-mcp-adapter";
      console.error(
        scenario === "colored" ? `\x1b[31m${message}\x1b[39m` : message,
      );
      process.exit(1);
    }
    if (scenario !== "still-installed") unlinkSync(installed);
  } else fail("unexpected Pi command");
} else if (op === "get") {
  if (!existsSync(target)) fail("Error: No MCP server named 'githits' found.");
  console.log(readFileSync(target, "utf8"));
} else if (verb === "plugin" || verb === "extensions") {
  if (scenario === "break-presence") writeFileSync(target, "{");
  if (scenario === "cleanup-failure" && op === "uninstall")
    fail("legacy cleanup failed");
  if (scenario !== "cleaned" && scenario !== "alias-plugin")
    fail(
      op === "marketplace"
        ? "Marketplace githits-plugins was not found"
        : "Unknown plugin githits",
    );
} else if (op === "remove") {
  if (scenario === "wrong-scope")
    fail('No MCP server named "githits" in project scope');
  if (scenario === "remove-failure") fail("removal failed");
  if (!existsSync(target) || scenario === "layered") {
    if (binary !== "codex") fail("MCP server 'githits' not found");
    // Codex run_remove returns success for an absent server, unlike get.
    console.log("No MCP server named 'githits' found.");
    process.exit(0);
  }
  if (scenario === "alias-both") {
    const state = JSON.parse(readFileSync(target, "utf8"));
    delete state.mcpServers.githits;
    writeFileSync(target, JSON.stringify(state));
  } else if (scenario !== "stale") unlinkSync(target);
} else if (op === "add") {
  if (scenario === "add-failure") fail("cannot add");
  if (scenario === "unchanged") fail("GitHits already exists");
  if (scenario === "stale") process.exit(0);
  const http = args.includes("http");
  const launch = args.includes("--args")
    ? args.filter((_, index) => args[index - 1] === "--args")
    : args.slice(args.indexOf("--") + 1).filter((value) => value !== "npx");
  const entry = http
    ? binary === "claude"
      ? { type: "http", url: args.at(-1) }
      : { httpUrl: args.at(-1) }
    : { command: "npx", args: launch };
  writeFileSync(
    target,
    JSON.stringify(
      binary === "codex"
        ? { name: "githits", transport: { type: "stdio" } }
        : { mcpServers: { githits: entry } },
    ),
  );
} else fail("unexpected stub call");
