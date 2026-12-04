import type { ReadTarget } from "@githits/core-internal";
import { shellQuoteExact } from "./shell-quote.js";

/** Render opaque backend arguments using the caller's command syntax. */
export function renderReadTarget(
  action: ReadTarget,
  syntax: "mcp" | "cli" = "mcp",
): string {
  return syntax === "cli"
    ? renderCliReadTarget(action)
    : renderMcpReadTarget(action);
}

function renderMcpReadTarget(action: ReadTarget): string {
  // JSON.stringify leaves DEL/C1 literal; protect them from text sanitation.
  const jsonArgument = (value: string): string =>
    JSON.stringify(value).replace(
      /[\u007f-\u009f]/g,
      (character) => `\\u00${character.charCodeAt(0).toString(16)}`,
    );
  const parts = [`read target=${jsonArgument(action.target)}`];
  if (action.path !== undefined) {
    parts.push(`path=${jsonArgument(action.path)}`);
  }
  if (action.selector !== undefined) {
    parts.push(`selector=${jsonArgument(action.selector)}`);
  }
  if (action.startLine !== undefined) {
    parts.push(`start_line=${action.startLine}`);
  }
  if (action.endLine !== undefined) {
    parts.push(`end_line=${action.endLine}`);
  }
  return parts.join(" ");
}

function renderCliReadTarget(action: ReadTarget): string {
  const parts = [`githits read ${shellQuoteExact(action.target)}`];
  const pathNeedsTerminator = action.path?.startsWith("-") === true;
  if (action.path !== undefined && !pathNeedsTerminator) {
    parts.push(shellQuoteExact(action.path));
  }
  // Backend paths are literal; shell quoting alone cannot escape CLI :line syntax.
  if (action.path !== undefined && /:\d+(?:-\d*)?$/.test(action.path)) {
    parts.push("--literal-path");
  }
  if (action.selector !== undefined) {
    parts.push("--selector", shellQuoteExact(action.selector));
  }
  if (action.startLine !== undefined || action.endLine !== undefined) {
    parts.push("--lines", `${action.startLine ?? ""}-${action.endLine ?? ""}`);
  }
  if (action.path !== undefined && pathNeedsTerminator) {
    parts.push("--", shellQuoteExact(action.path));
  }
  return parts.join(" ");
}
