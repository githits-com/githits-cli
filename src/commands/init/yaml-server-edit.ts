import { isDeepStrictEqual } from "node:util";
import {
  type CST,
  type Document,
  isMap,
  isScalar,
  parse,
  stringify,
  type YAMLMap,
} from "yaml";

type Member = YAMLMap.Parsed["items"][number];

interface Edit {
  keepFinalNewline?: boolean;
  start: number;
  end: number;
  text: string;
}

function indent(source: string, offset: number): string {
  const start = source.lastIndexOf("\n", offset - 1) + 1;
  return source.slice(start, offset).match(/^ */)?.[0] ?? "";
}

function flow(value: unknown): string {
  return stringify(value, { collectionStyle: "flow", lineWidth: 0 }).trimEnd();
}

function block(
  value: unknown,
  padding: string,
  unit: number,
  newline: string,
): string {
  return stringify(value, { indent: unit, lineWidth: 0 })
    .trimEnd()
    .replaceAll("\n", newline + padding);
}

function insert(offset: number, text: string): Edit {
  return { start: offset, end: offset, text };
}

// The concrete token stream distinguishes a separator from a comma inside
// a comment, quoted key, or nested flow collection.
function commas(map: YAMLMap.Parsed): number[] {
  if (map.srcToken?.type !== "flow-collection") return [];
  return map.srcToken.items.flatMap((item) =>
    item.start.filter((t) => t.type === "comma").map((t) => t.offset),
  );
}

function pairStart(pair: Member): number {
  return (
    pair.srcToken?.start.find((t) => t.type === "explicit-key-ind")?.offset ??
    pair.key.range[0]
  );
}

function flowEnd(pair: Member): number {
  if (pair.value && pair.value.range[0] !== pair.value.range[1])
    return pair.value.range[1];
  const colon = pair.srcToken?.sep?.find((t) => t.type === "map-value-ind");
  return colon ? colon.offset + 1 : pair.key.range[1];
}

function keyComments(source: string, pair: Member, end: number): string {
  const newline = source.includes("\r\n") ? "\r\n" : "\n";
  return (
    pair.srcToken?.sep
      ?.filter((t) => t.type === "comment" && t.offset < end)
      .map((t) => t.source)
      .join(newline + indent(source, pairStart(pair))) ?? ""
  );
}

// A block's range may extend over comments and indentation belonging to
// its siblings. End at the newline of its last actual field or list item.
function boundary(node: Member["key"]): {
  end: number;
  keepsNewlines?: boolean;
} {
  let token: CST.Token | undefined = node.srcToken;
  while (token?.type === "block-map" || token?.type === "block-seq") {
    // A standalone comment can appear as an item with no key or dash.
    const last: CST.CollectionItem | undefined = token.items.findLast(
      (item) =>
        item.key ||
        item.value ||
        item.sep ||
        item.start.some((part) => part.type === "seq-item-ind"),
    );
    if (!last) break;
    const value: CST.Token | undefined = last.value;
    if (value?.type === "block-map" || value?.type === "block-seq") {
      token = value;
      continue;
    }
    if (value?.type === "block-scalar") {
      const header = value.props.at(-1);
      if (header?.type === "newline")
        return {
          end: header.offset + header.source.length + value.source.length,
          keepsNewlines: value.props.some(
            (part) =>
              part.type === "block-scalar-header" && part.source.includes("+"),
          ),
        };
    }
    // Empty values store their line ending with the colon or dash.
    const parts = value
      ? "end" in value
        ? value.end
        : undefined
      : (last.sep ?? last.start);
    if (!parts) break;
    const marker = parts.findLastIndex(
      (part) =>
        part.type === "map-value-ind" ||
        part.type === "seq-item-ind" ||
        part.type === "tag" ||
        part.type === "anchor",
    );
    const newline = parts.find(
      (part, i) => i > marker && part.type === "newline",
    );
    if (newline) return { end: newline.offset + newline.source.length };
    break;
  }
  return { end: node.range[1] };
}

// Deeper comments belong to this field. A comment at its own column
// or farther left belongs to the surrounding mapping.
function afterComments(source: string, end: number, padding: string): number {
  let cursor = end;
  while (source[cursor - 1] === "\n" && cursor < source.length) {
    const next = source.indexOf("\n", cursor);
    const line = source.slice(cursor, next < 0 ? source.length : next);
    cursor += line.length + (next < 0 ? 0 : 1);
    if (!line.trim()) continue;
    if (!line.startsWith(padding + " ") || !/^ +#/.test(line)) break;
    end = cursor;
  }
  return end;
}

function append(
  source: string,
  map: YAMLMap.Parsed,
  entry: Record<string, unknown>,
  unit: number,
  newline: string,
): Edit[] {
  const start = map.range[0];
  let end = boundary(map).end;
  const padding = indent(source, start);
  if (!map.flow) {
    end = afterComments(source, end, padding);
    const terminated = source[end - 1] === "\n";
    const text = padding + block(entry, padding, unit, newline);
    return [insert(end, terminated ? text + newline : newline + text)];
  }
  const last = map.items.at(-1);
  const close = end - 1;
  const line = source.lastIndexOf("\n", close - 1) + 1;
  const edits: Edit[] = [];
  const separators = commas(map);
  const trailing = !!last && separators.length === map.items.length;
  if (last && !trailing) edits.push(insert(flowEnd(last), ","));
  const text = flow(entry).slice(2, -2) + (trailing ? "," : "");
  if (line > start && !source.slice(line, close).trim()) {
    const pad =
      last && source.slice(start, last.key.range[0]).includes("\n")
        ? indent(source, last.key.range[0])
        : source.slice(line, close) + " ".repeat(unit);
    const tail = trailing ? separators.at(-1) : last ? flowEnd(last) : start;
    const afterLastLine = source.indexOf("\n", tail) + 1;
    edits.push(insert(afterLastLine, pad + text + newline));
  } else {
    const offset = start + 1 + source.slice(start + 1, close).trimEnd().length;
    edits.push(insert(offset, (last ? " " : "") + text));
  }
  return edits;
}

// Implicit nulls have zero-width ranges, sometimes after a comment.
// Insert immediately after the colon instead of replacing that range.
function setEmpty(pair: Member, value: unknown): Edit {
  const colon = pair.srcToken?.sep?.find(
    (token) => token.type === "map-value-ind",
  );
  return colon
    ? insert(colon.offset + 1, ` ${flow(value)}`)
    : insert(pair.key.range[1], `: ${flow(value)}`);
}

function replace(
  source: string,
  pair: Member,
  name: string,
  value: Record<string, unknown>,
  unit: number,
  newline: string,
): Edit[] {
  const [start, end] = pair.key.range;
  const edits: Edit[] = [{ start, end, text: name }];
  if (!pair.value || pair.value.range[0] === pair.value.range[1])
    return [...edits, setEmpty(pair, value)];
  const from = pair.value.range[0];
  let to = boundary(pair.value).end;
  if (
    pair.srcToken?.value?.type === "block-map" ||
    pair.srcToken?.value?.type === "block-seq"
  ) {
    to = afterComments(source, to, indent(source, pairStart(pair)));
    const padding = indent(source, from);
    const suffix = source.slice(from, to).match(/\r?\n$/)?.[0] ?? "";
    edits.push({
      start: from,
      end: to,
      text: block(value, padding, unit, newline) + suffix,
    });
  } else {
    // A quoted JSON key can touch the value separator. Its plain YAML
    // replacement needs a space before the flow mapping.
    const gap = source[from - 1] === ":" ? " " : "";
    edits.push({ start: from, end: to, text: gap + flow(value) });
  }
  return edits;
}

// When a comment is all that remains on the line, keep the member's
// indentation without the spaces that separated its value from the comment.
function commentStart(source: string, end: number): number {
  return end + (/^[ \t]+(?=#)/.exec(source.slice(end))?.[0].length ?? 0);
}

function removeBlock(source: string, pair: Member, empty: boolean): Edit {
  const start = pairStart(pair);
  const end = afterComments(
    source,
    boundary(pair.value ?? pair.key).end,
    indent(source, start),
  );
  const text = empty ? "{}" : "";
  const finish =
    source[end - 1] === "\n" ? end - (source[end - 2] === "\r" ? 2 : 1) : end;
  const kept = keyComments(source, pair, finish);
  if (kept) {
    return { start, end: finish, text: empty ? `{} ${kept}` : kept };
  }
  if (empty) return { start, end: finish, text };
  const line = source.lastIndexOf("\n", start - 1) + 1;
  const suffix = /^[ \t]*(?:\r?\n|$)/.exec(source.slice(finish));
  if (!suffix) return { start, end: commentStart(source, finish), text };
  const stop = afterComments(
    source,
    finish + suffix[0].length,
    indent(source, start),
  );
  return { start: line, end: stop, text };
}

function removeFlow(
  source: string,
  map: YAMLMap.Parsed,
  removed: Set<Member>,
): Edit[] {
  const separators = commas(map);
  const edits: Edit[] = [];
  let retained = 0;
  for (const [index, pair] of map.items.entries()) {
    if (!removed.has(pair)) {
      retained++;
      continue;
    }
    const start = pairStart(pair);
    const end = flowEnd(pair);
    const gap =
      source.slice(map.range[0], start).match(/,([ \t]+)$/)?.[1] ?? "";
    const line = source.lastIndexOf("\n", start - 1) + 1;
    const comma = separators[index];
    const through =
      comma !== undefined && /^[ \t]*$/.test(source.slice(end, comma))
        ? comma + 1
        : end;
    const nl = /^[ \t]*\r?\n/.exec(source.slice(through));
    const kept = keyComments(source, pair, end);
    const ownLine = line > map.range[0] && !source.slice(line, start).trim();
    if (kept) {
      const suffix = nl
        ? ""
        : (source.includes("\r\n") ? "\r\n" : "\n") + indent(source, start);
      edits.push({ start, end: through, text: kept + suffix });
    } else if (ownLine && nl) {
      edits.push({ start: line, end: through + nl[0].length, text: "" });
    } else {
      edits.push({
        start: start - gap.length,
        end: ownLine ? commentStart(source, through) : through,
        text: "",
      });
    }
    if (comma !== undefined && through === end)
      edits.push({ start: comma, end: comma + 1, text: "" });
    const next = map.items[index + 1];
    if (!retained && comma !== undefined && next && !removed.has(next)) {
      const stop = next.key.range[0];
      if (/^[ \t]+$/.test(source.slice(comma + 1, stop)))
        edits.push({ start: comma + 1, end: stop, text: "" });
    }
  }
  if (separators.length < map.items.length) {
    const last = map.items.findLastIndex((pair) => !removed.has(pair));
    const offset = separators[last];
    if (offset !== undefined)
      edits.push({ start: offset, end: offset + 1, text: "" });
  }
  return edits;
}

function patch(
  source: string,
  root: YAMLMap.Parsed,
  key: string,
  name: string,
  value: Record<string, unknown> | undefined,
  existing: Record<string, unknown>,
): Edit[] {
  const newline = source.includes("\r\n") ? "\r\n" : "\n";
  const section = root.items.find(
    (p) => isScalar(p.key) && p.key.value === key,
  );
  const map = section?.value;
  const unit =
    root.items
      .map((pair) =>
        pair.value && isMap(pair.value) && !pair.value.flow
          ? indent(source, pair.value.range[0]).length -
            indent(source, pair.key.range[0]).length
          : 0,
      )
      .find((n) => n > 0) ?? 2;
  const entry = { [name]: value };
  if (!section) return append(source, root, { [key]: entry }, unit, newline);
  if (!isMap(map)) {
    if (!map || map.range[0] === map.range[1])
      return [setEmpty(section, entry)];
    const [start, end] = map.range;
    return [{ start, end, text: flow(entry) }];
  }
  const matches = map.items.filter(
    (pair) =>
      isScalar(pair.key) &&
      typeof pair.key.value === "string" &&
      pair.key.value.toLowerCase() === name.toLowerCase(),
  );
  if (!matches.length) return append(source, map, entry, unit, newline);
  const edits: Edit[] = [];
  const first = matches[0];
  if (first && value) {
    // A sibling may depend on an anchor in the existing value.
    if (
      matches.length === 1 &&
      isScalar(first.key) &&
      typeof first.key.value === "string" &&
      first.key.value !== name &&
      value.url &&
      isDeepStrictEqual(existing[first.key.value], value)
    ) {
      let [start, end] = first.key.range;
      // An explicit block key includes the line break before the value.
      if (source[start] === "|" || source[start] === ">") {
        start = source.indexOf(
          first.key.value,
          source.indexOf("\n", start) + 1,
        );
        if (start < 0 || start >= end)
          throw new Error("Cannot locate the GitHits YAML key.");
        end = start + first.key.value.length;
      }
      const quote =
        source[start] === '"' || source[start] === "'" ? source[start] : "";
      return [{ start, end, text: quote + name + quote }];
    }
    edits.push(...replace(source, first, name, value, unit, newline));
    matches.shift();
  }
  const removed = new Set(matches);
  if (map.flow) edits.push(...removeFlow(source, map, removed));
  else {
    // A surviving |+ or >+ scalar owns its final newline through any
    // contiguous run of removed entries. Never attach extra blank lines.
    let scalarEnd: number | undefined;
    for (const pair of map.items) {
      if (!removed.has(pair)) {
        const prior = pair.value && boundary(pair.value);
        scalarEnd = prior?.keepsNewlines ? prior.end : undefined;
        continue;
      }
      const edit = removeBlock(
        source,
        pair,
        pair === first && matches.length === map.items.length,
      );
      if (edit.start === scalarEnd && !edit.text) {
        edit.end +=
          /^(?:[ \t]*\r?\n)+/.exec(source.slice(edit.end))?.[0].length ?? 0;
        scalarEnd = edit.end;
        if (scalarEnd === source.length) edit.keepFinalNewline = true;
      }
      edits.push(edit);
    }
  }
  return edits;
}

/** Only the server entry belongs to setup. Verify every other setting before writing. */
export function editYamlServer(
  original: string,
  doc: Document.Parsed,
  key: string,
  name: string,
  value: Record<string, unknown> | undefined,
): string {
  const bom = original.startsWith("\uFEFF") ? "\uFEFF" : "";
  const source = original.slice(bom.length);
  if (!source.trim())
    return (
      bom +
      stringify({ [key]: { [name]: value } }).replaceAll(
        "\n",
        source.includes("\r\n") ? "\r\n" : "\n",
      )
    );
  try {
    const root = doc.contents;
    if (!isMap(root)) throw new Error();
    const expected = doc.toJS();
    const existing = expected[key];
    const servers = { ...existing };
    for (const k of Object.keys(servers))
      if (k.toLowerCase() === name.toLowerCase()) delete servers[k];
    if (value) servers[name] = value;
    expected[key] = servers;
    const edits = patch(source, root, key, name, value, existing);
    let result = source;
    // Apply later source ranges first. At a shared offset the comma
    // must precede the added member, so apply the member first.
    for (const edit of edits.reverse().sort((a, b) => b.start - a.start))
      result = result.slice(0, edit.start) + edit.text + result.slice(edit.end);
    if (
      !value &&
      !source.endsWith("\n") &&
      !edits.some((edit) => edit.keepFinalNewline)
    )
      result = result.replace(/\r?\n$/, "");
    if (!isDeepStrictEqual(parse(result, { logLevel: "error" }), expected))
      throw new Error();
    return bom + result;
  } catch {
    throw new Error(
      "Cannot edit the GitHits YAML entry while preserving other settings. File left unchanged.",
    );
  }
}
