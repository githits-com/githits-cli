import { terminalWidth } from "./terminal-width.js";

const ESC = String.fromCharCode(0x1b);

// Whole ANSI CSI/OSC/two-byte escape sequences, then any remaining C0/C1/DEL
// control characters that could re-style or spoof the caller's terminal.
const TERMINAL_CONTROL_PATTERN = new RegExp(
  `${ESC}(?:\\[[0-?]*[ -/]*[@-~]|\\][^\\u0007${ESC}]*(?:\\u0007|${ESC}\\\\)?|[@-_])|[\\u0000-\\u001f\\u007f-\\u009f]`,
  "g",
);

/** Strip terminal-control sequences while preserving printable text exactly. */
export function sanitizeTerminalText(value: string): string {
  return value.replace(TERMINAL_CONTROL_PATTERN, "");
}

/** Escape controls and backslashes while keeping ordinary path text literal. */
export function escapeLineValue(value: string): string {
  let escaped = "";
  for (const character of value) {
    if (character === "\\") {
      escaped += "\\\\";
      continue;
    }
    const shortEscape = SHORT_ESCAPES.get(character);
    if (shortEscape !== undefined) {
      escaped += shortEscape;
      continue;
    }
    const codePoint = character.codePointAt(0) ?? 0;
    if (
      codePoint <= 0x1f ||
      (codePoint >= 0x7f && codePoint <= 0x9f) ||
      codePoint === 0x2028 ||
      codePoint === 0x2029 ||
      (codePoint >= 0xd800 && codePoint <= 0xdfff)
    ) {
      escaped += `\\u${codePoint.toString(16).padStart(4, "0")}`;
      continue;
    }
    escaped += character;
  }
  return escaped;
}

const SHORT_ESCAPES = new Map<string, string>([
  ["\b", "\\b"],
  ["\t", "\\t"],
  ["\n", "\\n"],
  ["\f", "\\f"],
  ["\r", "\\r"],
]);

/**
 * Wrap human prose while retaining bullet and continuation indentation. A URL
 * right after the label that opens a line stays beside it, past the width if
 * need be.
 */
export function wrapTerminalProse(
  text: string,
  width: number = 80,
  continuationIndent?: string,
): string[] {
  return text.split("\n").flatMap((line) => {
    const safe = sanitizeTerminalText(line);
    if (!safe) return [""];
    const bullet = safe.startsWith("  - ");
    const prefix = safe.match(/^\s*/)?.[0] ?? "";
    const continuation = continuationIndent ?? (bullet ? "    " : prefix);
    const words = safe.trim().match(/\+\d+ more\b\S*|\S+/g) ?? [];
    let current = bullet ? "  -" : prefix;
    if (bullet) words.shift();
    const lines: string[] = [];
    for (const word of words) {
      const next = current.trim() ? `${current} ${word}` : `${current}${word}`;
      const labelled =
        !lines.length && current.endsWith(":") && /^https?:\/\//.test(word);
      if (current.trim() && !labelled && terminalWidth(next) > width) {
        lines.push(current);
        current = `${continuation}${word}`;
      } else current = next;
    }
    if (current.trim()) lines.push(current);
    return lines;
  });
}

/** Preserve source Markdown layout while neutralizing terminal controls. */
export function literalMarkdownLines(
  markdown: string,
  indent: string = "  ",
): string[] {
  return markdown.split(/\r\n|\r|\n/).map((line) => {
    const safe = sanitizeTerminalText(line.replace(/\t/g, "    "));
    return safe ? `${indent}${safe}` : "";
  });
}

/** Wrap sanitized prose, splitting long unbroken words to fit narrow terminals. */
export function wrapText(text: string, width: number): string {
  const safeWidth = Math.max(1, width);
  const words = sanitizeTerminalText(text.replace(/\s+/g, " ")).split(/\s+/);
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    if (terminalWidth(word) > safeWidth) {
      if (current.length > 0) {
        lines.push(current);
        current = "";
      }
      for (const character of word) {
        if (current && terminalWidth(current + character) > safeWidth) {
          lines.push(current);
          current = "";
        }
        current += character;
        if (terminalWidth(current) >= safeWidth) {
          lines.push(current);
          current = "";
        }
      }
      continue;
    }
    if (current.length === 0) {
      current = word;
      continue;
    }
    if (terminalWidth(current) + 1 + terminalWidth(word) > safeWidth) {
      lines.push(current);
      current = word;
    } else {
      current += ` ${word}`;
    }
  }
  if (current.length > 0) lines.push(current);
  return lines.join("\n");
}

/** Terminal-safe text on one line, for free prose and names. */
export function sanitizeProse(value: string): string {
  return sanitizeTerminalText(value.replace(/\s+/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}
