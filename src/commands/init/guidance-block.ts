import { createHash } from "node:crypto";
import guidance from "../../../crates/githits/data/init-guidance.json";

export type ManagedBlockMergeResult =
  | { status: "added" | "updated"; content: string }
  | { status: "already_configured" };

export type ManagedBlockRemoveResult =
  | { status: "removed"; content: string }
  | { status: "not_configured" };

interface Markers {
  start: number;
  end?: number;
}

function sha256(body: string): string {
  return createHash("sha256").update(body).digest("hex");
}

/** Whether a block body is a current or earlier CLI-only GitHits block. */
export function isCliGuidanceBody(body: string): boolean {
  return (
    body === guidance.cliBlock ||
    // The checked-in list starts empty, which JSON typing infers as never[].
    (guidance.historicalCliBlockHashes as readonly string[]).includes(
      sha256(body),
    )
  );
}

function shipped(body: string): boolean {
  return (
    body === guidance.block ||
    guidance.historicalBlockHashes.includes(sha256(body)) ||
    isCliGuidanceBody(body)
  );
}

export interface MergeManagedBlockOptions {
  /**
   * Keep an existing block unless it is a CLI-only block. CLI-only setup uses
   * this so it never replaces the MCP block or a block the user edited.
   */
  keepNonCliBlock?: boolean;
}

/** Offsets include the marker lines but leave their surrounding line endings intact. */
function locate(source: string, marker: string): Markers | undefined {
  const starts: number[] = [];
  for (let at = source.startsWith("\uFEFF") ? 1 : 0; at < source.length; ) {
    const lf = source.indexOf("\n", at);
    const end = lf < 0 ? source.length : source[lf - 1] === "\r" ? lf - 1 : lf;
    if (source.slice(at, end) === marker) starts.push(at);
    if (lf < 0 || starts.length === 4) break;
    at = lf + 1;
  }
  const [first, second, third] = starts;
  if (first === undefined) return;
  if (second === undefined) return { start: first };
  // Early installers appended after an orphan. Recover only the verified
  // three-marker shape, never guess from a mention of the skill name.
  if (
    starts.length === 3 &&
    third !== undefined &&
    marker === guidance.marker
  ) {
    const between = (a: number, b: number): string =>
      source
        .slice(a + marker.length, b)
        .replace(/^\r?\n/, "")
        .replace(/\r?\n$/, "");
    if (shipped(between(second, third)) && !shipped(between(first, second)))
      return { start: second, end: third + marker.length };
  }
  return { start: first, end: second + marker.length };
}

export function hasManagedBlock(source: string, marker: string): boolean {
  // UTF-16 adds NULs between ASCII marker bytes and its BOM decodes
  // as replacement characters. Strip these only for the presence checks.
  const probe = source.replaceAll("\0", "").replace(/^\uFFFD+/, "");
  return locate(probe, marker)?.end !== undefined;
}

function ending(source: string): string {
  return source.match(/\r?\n/)?.[0] ?? "\n";
}

/** Replace the first owned pair or insert directly before a lone marker. */
export function mergeManagedBlock(
  source: string,
  marker: string,
  body: string,
  fileHeader?: string,
  options: MergeManagedBlockOptions = {},
): ManagedBlockMergeResult {
  const marks = locate(source, marker);
  const old =
    marks?.end === undefined ? undefined : source.slice(marks.start, marks.end);
  if (
    options.keepNonCliBlock &&
    old !== undefined &&
    !isCliGuidanceBody(
      old
        .slice(marker.length, old.length - marker.length)
        .replaceAll("\r\n", "\n")
        .trim(),
    )
  )
    return { status: "already_configured" };
  const eol = ending(old ?? source);
  const block = [marker, body.trim().replaceAll("\r\n", "\n"), marker].join(
    "\n",
  );
  if (old?.replaceAll("\r\n", "\n") === block)
    return { status: "already_configured" };
  const content = block.replaceAll("\n", eol);
  if (marks) {
    const replacement = marks.end === undefined ? content + eol : content;
    return {
      status: marks.end === undefined ? "added" : "updated",
      content:
        source.slice(0, marks.start) +
        replacement +
        source.slice(marks.end ?? marks.start),
    };
  }
  const bom = source.startsWith("\uFEFF") ? "\uFEFF" : "";
  let before = source;
  if (!source.trim() && fileHeader?.trim())
    before = bom + fileHeader.trim().replace(/\r?\n/g, eol);
  if (before !== bom && !before.endsWith("\n")) before += eol;
  if (before.trim()) before += eol;
  return { status: "added", content: before + content + eol };
}

export function removeManagedBlock(
  source: string,
  marker: string,
  fileHeader?: string,
): ManagedBlockRemoveResult {
  const marks = locate(source, marker);
  if (marks?.end === undefined) return { status: "not_configured" };
  let before = source.slice(0, marks.start);
  const after = source.slice(marks.end).replace(/^\r?\n/, "");
  // A line typed immediately under the block needs the paragraph break.
  if ((!after || /^\r?\n/.test(after)) && /\n\r?\n$/.test(before))
    before = before.replace(/\r?\n$/, "");
  const content = before + after;
  const remaining = content.trim().replaceAll("\r\n", "\n");
  // Either setup may have created the file, so both GitHits headers count.
  const headers = [fileHeader, guidance.vscodeHeader, guidance.cliVscodeHeader]
    .filter((header): header is string => header !== undefined)
    .map((header) => header.trim().replaceAll("\r\n", "\n"));
  return {
    status: "removed",
    content: !remaining || headers.includes(remaining) ? "" : content,
  };
}
