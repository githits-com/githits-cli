import {
  applyEdits,
  createScanner,
  type Edit,
  type Node,
  parseTree,
} from "jsonc-parser";

const options = { allowTrailingComma: true };

// The caller validated both the root and the server map as objects. For a
// parsed property jsonc-parser supplies a key, a colon and a value.
interface Property extends Node {
  children: [Node, Node];
  colonOffset: number;
}
function properties(object: Node): Property[] {
  return object.children as Property[];
}

/** Parsed objects hide duplicate members with identical spelling. */
export function jsonServerNames(
  source: string,
  section: string,
  name: string,
): string[] {
  const root = parseTree(source.replace(/^\uFEFF/, ""), [], options);
  if (root?.type !== "object") return [];
  const matches = properties(root)
    .filter(
      (p) => p.children[0].value === section && p.children[1].type === "object",
    )
    .flatMap((p) => properties(p.children[1]))
    .filter((p) => p.children[0].value.toLowerCase() === name.toLowerCase());
  return matches.map((p) => p.children[0].value);
}

function end(node: Node): number {
  return node.offset + node.length;
}

function lineStart(source: string, offset: number): number {
  return (
    Math.max(
      source.lastIndexOf("\n", offset - 1),
      source.lastIndexOf("\r", offset - 1),
    ) + 1
  );
}

function indent(source: string, offset: number): string {
  const start = lineStart(source, offset);
  return source.slice(start, offset).match(/^[\t ]*/)?.[0] ?? "";
}

// A property ends at its value. Find its actual separator, skipping comments
// containing commas and respecting a trailing comma after the last property.
function comma(source: string, property: Property): number | undefined {
  const scanner = createScanner(source, true);
  scanner.setPosition(end(property));
  scanner.scan();
  return source[scanner.getTokenOffset()] === ","
    ? scanner.getTokenOffset()
    : undefined;
}

function valueText(
  value: unknown,
  indentation: string,
  unit: string,
  newline: string,
): string {
  return JSON.stringify(value, null, unit).replaceAll(
    "\n",
    newline + indentation,
  );
}

function inlineValue(value: unknown, spaced: boolean): string {
  if (!spaced) return JSON.stringify(value);
  // Only formatter newlines are literal. String contents stay escaped.
  return JSON.stringify(value, null, 1)
    .replace(/,\n +/g, ", ")
    .replace(/\n */g, "");
}

function append(
  source: string,
  parent: Node,
  key: string,
  value: unknown,
  unit: string,
  newline: string,
): Edit[] {
  const last = properties(parent).at(-1);
  const close = end(parent) - 1;
  const line = lineStart(source, close);
  const multiline =
    line > parent.offset && /^[\t ]*$/.test(source.slice(line, close));
  const edits: Edit[] = [];
  const trailing = last && comma(source, last) !== undefined;
  if (last && !trailing)
    edits.push({ offset: end(last), length: 0, content: "," });
  const name = JSON.stringify(key);
  if (multiline) {
    const padding = last
      ? indent(source, last.offset)
      : source.slice(line, close) + unit;
    const body = valueText(value, padding, unit, newline);
    edits.push({
      offset: line,
      length: 0,
      content: `${padding}${name}: ${body}${trailing ? "," : ""}${newline}`,
    });
  } else {
    const spaced = !!last && source[last.colonOffset + 1] === " ";
    const gap = last
      ? (source.slice(parent.offset, last.offset).match(/,([ \t]*)$/)?.[1] ??
        (spaced ? " " : ""))
      : "";
    const offset =
      parent.offset +
      1 +
      source.slice(parent.offset + 1, close).trimEnd().length;
    edits.push({
      offset,
      length: 0,
      content: `${gap}${name}:${spaced ? " " : ""}${inlineValue(value, spaced)}${trailing ? "," : ""}`,
    });
  }
  return edits;
}

// Delete the property's own line when possible. Never consume a neighbor's
// comment or a comment between the property and its separator.
function remove(
  source: string,
  property: Property,
  separator: number | undefined,
): Edit[] {
  const start = lineStart(source, property.offset);
  const finish = end(property);
  const through = separator === undefined ? finish : separator + 1;
  const newline = /^[ \t]*(?:\r\n|[\r\n])/.exec(source.slice(through));
  if (
    newline &&
    /^[ \t]*$/.test(source.slice(start, property.offset)) &&
    !source.slice(property.offset, property.children[1].offset).includes("/") &&
    !source.slice(finish, through).includes("/")
  ) {
    return [
      {
        offset: start,
        length: through + newline[0].length - start,
        content: "",
      },
    ];
  }
  const [key, value] = property.children;
  const gap = source
    .slice(start, property.offset)
    .match(/(?:,|\*\/)([ \t]+)$/)?.[1];
  const edits: Edit[] = source.slice(end(key), value.offset).includes("/")
    ? [
        { offset: key.offset, length: key.length, content: "" },
        { offset: property.colonOffset, length: 1, content: "" },
        { offset: value.offset, length: value.length, content: "" },
      ]
    : [{ offset: property.offset, length: property.length, content: "" }];
  if (gap)
    edits.push({
      offset: property.offset - gap.length,
      length: gap.length,
      content: "",
    });
  if (separator !== undefined)
    edits.push({ offset: separator, length: 1, content: "" });
  return edits;
}

function patch(
  source: string,
  root: Node,
  serversKey: string,
  serverName: string,
  replacement: Record<string, unknown> | undefined,
): Edit[] {
  const newline = source.match(/\r\n|[\r\n]/)?.[0] ?? "\n";
  const top = properties(root);
  const section = top.findLast((p) => p.children[0].value === serversKey);
  const servers = section?.children[1];
  const base = indent(source, root.offset);
  const unit =
    top.map((p) => indent(source, p.offset).slice(base.length)).find(Boolean) ||
    (servers &&
      properties(servers)
        .map((p) =>
          indent(source, p.offset).slice(indent(source, servers.offset).length),
        )
        .find(Boolean)) ||
    "  ";
  if (!servers)
    return append(
      source,
      root,
      serversKey,
      { [serverName]: replacement },
      unit,
      newline,
    );
  const members = properties(servers);
  const matches = members.filter(
    (p) => p.children[0].value.toLowerCase() === serverName.toLowerCase(),
  );
  const first = matches[0];
  if (!first)
    return append(source, servers, serverName, replacement, unit, newline);
  const edits: Edit[] = [];
  if (replacement) {
    matches.shift();
    const [key, value] = first.children;
    const padding = indent(source, first.offset);
    const multiline = /[\r\n]/.test(source.slice(servers.offset, end(servers)));
    edits.push(
      {
        offset: key.offset,
        length: key.length,
        content: JSON.stringify(serverName),
      },
      {
        offset: value.offset,
        length: value.length,
        content: multiline
          ? valueText(replacement, padding, unit, newline)
          : inlineValue(replacement, source[first.colonOffset + 1] === " "),
      },
    );
  }
  for (const property of matches)
    edits.push(...remove(source, property, comma(source, property)));
  // A removed prefix has no preceding separator. Consume the gap after
  // its last comma once, even when several adjacent variants were removed.
  const next = members.find((p) => !matches.includes(p));
  if (next && next !== members[0]) {
    const gap = source
      .slice(servers.offset, next.offset)
      .match(/,([ \t]+)$/)?.[1];
    if (gap)
      edits.push({
        offset: next.offset - gap.length,
        length: gap.length,
        content: "",
      });
  }
  // Removing a suffix from a map without a trailing comma also removes the
  // separator after the last retained property.
  const last = members.at(-1);
  if (last && matches.includes(last) && comma(source, last) === undefined) {
    const retained = members.findLast((p) => !matches.includes(p));
    const offset = retained && comma(source, retained);
    if (offset !== undefined) edits.push({ offset, length: 1, content: "" });
  }
  return edits;
}

/** Patch a validated JSON/JSONC document without reformatting unrelated settings. */
export function editJsonServer(
  original: string,
  serversKey: string,
  serverName: string,
  replacement: Record<string, unknown> | undefined,
  expected: Record<string, unknown>,
): string {
  const bom = original.startsWith("\uFEFF") ? "\uFEFF" : "";
  const source = original.slice(bom.length);
  if (!source.trim()) return `${bom}${JSON.stringify(expected, null, 2)}\n`;
  const root = parseTree(source, [], options);
  if (!root) throw new Error("Cannot locate the JSON configuration object.");
  const content = applyEdits(
    source,
    patch(source, root, serversKey, serverName, replacement),
  );
  return bom + content;
}
