import { expect, it } from "bun:test";
import { linuxProcessTerminal, outerTerminal } from "./terminal-session.js";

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
