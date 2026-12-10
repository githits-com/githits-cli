import { expect, it } from "bun:test";
import { linuxTerminalSession } from "./terminal-session.js";

it("parses Linux session and device after the final command delimiter", () => {
  expect(
    linuxTerminalSession("52 (name ) with parens) S 51 9 42 34816 51"),
  ).toBe("terminal:linux:42:34816");
});

it.each(["52 (node) S 51 9 42 0 51", "52 (partially read", "52 (node) S 51"])(
  "returns no identity when Linux has no usable controlling terminal (%s)",
  (stat) => {
    expect(linuxTerminalSession(stat)).toBeUndefined();
  },
);
