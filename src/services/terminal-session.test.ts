import { expect, it, mock } from "bun:test";
import {
  linuxProcessTerminal,
  outerTerminal,
  parseMacProcessTerminal,
} from "./terminal-session.js";

it("parses Linux session and device after the final command delimiter", () => {
  expect(
    linuxProcessTerminal("52 (name ) with parens) S 51 9 42 34816 51"),
  ).toEqual({ parent: 51, terminal: "terminal:linux:42:34816" });
});

it.each(["52 (node) S 51 9 42 0 51", "52 (partially read", "52 (node) S 51"])(
  "returns no identity when Linux has no usable controlling terminal (%s)",
  (stat) => {
    expect(linuxProcessTerminal(stat)?.terminal).toBeUndefined();
  },
);

it("uses the macOS PTY name and exact inode from ps and stat", () => {
  const inode = mock(() => 9_007_199_254_740_993n);
  expect(parseMacProcessTerminal("  1234 ttys007  \n", inode)).toEqual({
    parent: 1234,
    terminal: "terminal:darwin:ttys007:9007199254740993",
  });
  expect(inode).toHaveBeenCalledWith("ttys007");
  expect(parseMacProcessTerminal("1234 ttys007", () => 6n)?.terminal).toBe(
    "terminal:darwin:ttys007:6",
  );
});

it.each(["??", "console", "ttys", "ttys12x"])(
  "does not stat a non-PTY macOS terminal (%s)",
  (tty) => {
    const inode = mock(() => 1n);
    expect(parseMacProcessTerminal(`   1 ${tty}\n`, inode)).toEqual({
      parent: 1,
      terminal: undefined,
    });
    expect(inode).not.toHaveBeenCalled();
  },
);

it.each(["", "123", "parent ttys001"])(
  "rejects missing macOS ps fields or an invalid parent (%s)",
  (output) => {
    const inode = mock(() => 1n);
    expect(parseMacProcessTerminal(output, inode)).toBeUndefined();
    expect(inode).not.toHaveBeenCalled();
  },
);

it.each(["private-pty", undefined])(
  "finds Gemini's terminal beyond the shell tool's terminal (%s)",
  (terminal) => {
    const shell = { parent: 3, terminal };
    const ancestors = new Map<
      number,
      { parent: number; terminal: string | undefined }
    >([
      [4, shell],
      [3, { parent: 2, terminal: "gemini-host-pty" }],
    ]);
    expect(
      outerTerminal({ parent: 4, terminal }, (pid) => ancestors.get(pid)),
    ).toBe("gemini-host-pty");
    ancestors.set(3, { parent: 2, terminal: undefined });
    expect(
      outerTerminal({ parent: 4, terminal }, (pid) => ancestors.get(pid)),
    ).toBeUndefined();
  },
);
