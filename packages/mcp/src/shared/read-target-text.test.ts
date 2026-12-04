import { describe, expect, it } from "bun:test";
import type { ReadTarget } from "@githits/core-internal";
import { buildReadContinuationHint } from "./read-target-range.js";
import { renderReadTarget } from "./read-target-text.js";
import { sanitizeTerminalText } from "./terminal-text.js";

describe("renderReadTarget", () => {
  it("renders the target alone with MCP syntax by default", () => {
    const action: ReadTarget = { target: "opaque-target" };

    expect(renderReadTarget(action)).toBe('read target="opaque-target"');
    expect(parseMcpAssignments(renderReadTarget(action))).toEqual({
      target: "opaque-target",
    });
    expect(parseCliArguments(renderReadTarget(action, "cli"))).toEqual([
      "githits",
      "read",
      "opaque-target",
    ]);
  });

  it("round-trips opaque text arguments in both syntaxes", () => {
    const action = {
      target: 'https://例え.test/guide?q=O\'Reilly%2F&note="two words"',
      path: 'src/目录/file name.ts?raw="yes"&value=%25',
      selector: "Heading: “it's quoted” / symbol%2Fname?x=a b",
    } satisfies ReadTarget;
    const mcp = renderReadTarget(action);
    const cli = renderReadTarget(action, "cli");

    expect(parseMcpAssignments(mcp)).toEqual({
      target: action.target,
      path: action.path,
      selector: action.selector,
    });
    expect(parseCliArguments(cli)).toEqual([
      "githits",
      "read",
      action.target,
      action.path,
      "--selector",
      action.selector,
    ]);
  });

  it("renders either half of a line range", () => {
    expect(
      parseMcpAssignments(renderReadTarget({ target: "t", startLine: 12 })),
    ).toEqual({ target: "t", start_line: 12 });
    expect(
      parseCliArguments(
        renderReadTarget({ target: "t", startLine: 12 }, "cli"),
      ),
    ).toEqual(["githits", "read", "t", "--lines", "12-"]);

    expect(
      parseMcpAssignments(renderReadTarget({ target: "t", endLine: 29 })),
    ).toEqual({ target: "t", end_line: 29 });
    expect(
      parseCliArguments(renderReadTarget({ target: "t", endLine: 29 }, "cli")),
    ).toEqual(["githits", "read", "t", "--lines", "-29"]);
  });

  it("renders a full range and all optional arguments", () => {
    const action: ReadTarget = {
      target: "t",
      path: "src/file.ts",
      selector: "function f",
      startLine: 4,
      endLine: 17,
    };

    expect(parseMcpAssignments(renderReadTarget(action))).toEqual({
      target: "t",
      path: "src/file.ts",
      selector: "function f",
      start_line: 4,
      end_line: 17,
    });
    expect(parseCliArguments(renderReadTarget(action, "cli"))).toEqual([
      "githits",
      "read",
      "t",
      "src/file.ts",
      "--selector",
      "function f",
      "--lines",
      "4-17",
    ]);
  });

  it("preserves explicitly supplied empty strings", () => {
    const action: ReadTarget = { target: "t", path: "", selector: "" };

    expect(renderReadTarget(action)).toBe(
      'read target="t" path="" selector=""',
    );
    expect(parseMcpAssignments(renderReadTarget(action))).toEqual({
      target: "t",
      path: "",
      selector: "",
    });
    expect(parseCliArguments(renderReadTarget(action, "cli"))).toEqual([
      "githits",
      "read",
      "t",
      "",
      "--selector",
      "",
    ]);
  });
  it("escapes opaque control characters without changing MCP assignments", () => {
    const action = {
      target: "repo\ttarget",
      path: "-LICENSE\nTERMS:4",
      selector: "O'Reilly\u001b[31m\u0085",
      startLine: 3,
      endLine: 9,
    } satisfies ReadTarget;
    const cli = renderReadTarget(action, "cli");
    expect(cli).toBe(
      "githits read $'repo\\x09target' --literal-path --selector $'O\\'Reilly\\x1b[31m\\xc2\\x85' --lines 3-9 -- $'-LICENSE\\x0aTERMS:4'",
    );
    expect(parseMcpAssignments(renderReadTarget(action, "mcp"))).toEqual({
      target: action.target,
      path: action.path,
      selector: action.selector,
      start_line: 3,
      end_line: 9,
    });
    expect(cli).not.toContain("\u001b");
  });

  it("round-trips DEL and every C1 code point in MCP arguments after sanitation", () => {
    const controls = String.fromCharCode(
      ...Array.from({ length: 33 }, (_, index) => 0x7f + index),
    );
    const value = `opaque${controls}\n\u001b"'例え\\`;
    const action = {
      target: value,
      path: `path ${value}`,
      selector: `selector ${value}`,
    } satisfies ReadTarget;
    const before = JSON.stringify(action);
    const text = sanitizeTerminalText(renderReadTarget(action, "mcp"));
    expect(parseMcpAssignments(text)).toEqual(action);
    expect(text).toContain("\\u007f");
    expect(text).toContain("\\u009f");
    expect(text).not.toMatch(/[\u007f-\u009f]/);
    expect(JSON.stringify(action)).toBe(before);
    const continuation = sanitizeTerminalText(
      buildReadContinuationHint(action, 40, 80),
    );
    expect(parseMcpAssignments(continuation)).toEqual({
      target: action.target,
      path: action.path,
      start_line: 40,
      end_line: 80,
    });
  });

  it.skipIf(process.platform === "win32")(
    "round-trips escaped controls through an actual ANSI-C compatible shell",
    async () => {
      const action = {
        target: "repo\ttarget",
        path: "-LICENSE\nTERMS:4",
        selector: "O'Reilly\u001b[31m\u0085",
        startLine: 3,
        endLine: 9,
      } satisfies ReadTarget;
      const child = Bun.spawn(
        [
          "/bin/bash",
          "-c",
          `githits() { printf '%s\\0' "$@"; }; ${renderReadTarget(action, "cli")}`,
        ],
        { env: {}, stdout: "pipe", stderr: "pipe" },
      );
      const stdout = await new Response(child.stdout).text();
      expect(await child.exited).toBe(0);
      expect(stdout.split("\0").slice(0, -1)).toEqual([
        "read",
        action.target,
        "--literal-path",
        "--selector",
        action.selector,
        "--lines",
        "3-9",
        "--",
        action.path,
      ]);
    },
  );
});

function parseMcpAssignments(command: string): Record<string, string | number> {
  const assignments: Record<string, string | number> = {};
  const pattern = /(?:^| )(\w+)=((?:"(?:\\.|[^"\\])*"|-?\d+))/g;
  for (const match of command.matchAll(pattern)) {
    assignments[match[1]!] = JSON.parse(match[2]!) as string | number;
  }
  return assignments;
}

function parseCliArguments(command: string): string[] {
  const args: string[] = [];
  let value = "";
  let quote: "'" | '"' | undefined;
  let started = false;

  for (const character of command) {
    if (quote === "'") {
      if (character === "'") quote = undefined;
      else value += character;
      continue;
    }
    if (quote === '"') {
      if (character === '"') quote = undefined;
      else value += character;
      continue;
    }
    if (character === "'" || character === '"') {
      quote = character;
      started = true;
    } else if (/\s/.test(character)) {
      if (started) {
        args.push(value);
        value = "";
        started = false;
      }
    } else {
      value += character;
      started = true;
    }
  }

  if (started) args.push(value);
  return args;
}
