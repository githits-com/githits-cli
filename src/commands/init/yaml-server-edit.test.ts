import { describe, expect, it } from "bun:test";
import { mergeServerConfig, removeServerConfig } from "./setup-handlers.js";

const server = { url: "fixture" };
const add = (source: string) =>
  mergeServerConfig(source, "mcp_servers", "GitHits", server, "yaml");
const remove = (source: string) =>
  removeServerConfig(source, "mcp_servers", "GitHits", "yaml");

describe("Hermes YAML source edits", () => {
  for (const [label, before, after] of [
    [
      "no final LF",
      "mcp_servers:\n  other: {} # keep",
      "mcp_servers:\n  other: {} # keep\n  GitHits:\n    url: fixture",
    ],
    [
      "block",
      "# top\nprovider: 'kept'\nmcp_servers:\n  # other\n  other: {x: 1.00} # inline\n  # tail\nnext: yes\n",
      "# top\nprovider: 'kept'\nmcp_servers:\n  # other\n  other: {x: 1.00} # inline\n  GitHits:\n    url: fixture\n  # tail\nnext: yes\n",
    ],
    [
      "BOM, four-space CRLF",
      "\uFEFFmcp_servers:\r\n    other:\r\n        x: 01 # hi\r\n# footer\r\n",
      "\uFEFFmcp_servers:\r\n    other:\r\n        x: 01 # hi\r\n    GitHits:\r\n        url: fixture\r\n# footer\r\n",
    ],
    [
      "inline",
      "mcp_servers: { other: {x: 01} } # keep\n",
      "mcp_servers: { other: {x: 01}, GitHits: { url: fixture } } # keep\n",
    ],
    [
      "inline trailing comma",
      "mcp_servers: {other: {},}",
      "mcp_servers: {other: {}, GitHits: { url: fixture },}",
    ],
    [
      "padded empty flow",
      "mcp_servers: {  }\n",
      "mcp_servers: {GitHits: { url: fixture }  }\n",
    ],
    [
      "empty flow",
      "mcp_servers: {}\n",
      "mcp_servers: {GitHits: { url: fixture }}\n",
    ],
    [
      "flow comment",
      "mcp_servers: {\n  x: {}, # comment\n}\n",
      "mcp_servers: {\n  x: {}, # comment\n  GitHits: { url: fixture },\n}\n",
    ],
  ] as const) {
    it(`round trips ${label} byte-for-byte`, () => {
      expect(add(before)).toEqual({ status: "added", content: after });
      expect(add(after)).toEqual({ status: "already_configured" });
      expect(remove(after)).toEqual({ status: "removed", content: before });
      expect(remove(before)).toEqual({ status: "not_configured" });
    });
  }
  it("adds a missing section before document end without touching comments", () => {
    const source = "---\nprovider: 'fixture' # keep\n# footer\n...\n";
    const after = source.replace(
      "# footer",
      "mcp_servers:\n  GitHits:\n    url: fixture\n# footer",
    );
    expect(add(source)).toEqual({ status: "added", content: after });
    expect(remove(after)).toEqual({
      status: "removed",
      content: source.replace("# footer", "mcp_servers:\n  {}\n# footer"),
    });
  });
  it("updates a block value without moving the next member", () => {
    const source =
      "mcp_servers:\r\n    githits: # keep\r\n        command: old\r\n    # next\r\n    other: {}\r\n";
    expect(add(source)).toEqual({
      status: "updated",
      content: source
        .replace("githits:", "GitHits:")
        .replace("command: old", "url: fixture"),
    });
  });
  it("separates a plain server key from a compact flow value", () => {
    const source = 'mcp_servers: {"GitHits":{"url":"old"}}';
    expect(add(source)).toEqual({
      status: "updated",
      content: "mcp_servers: {GitHits: { url: fixture }}",
    });
  });
  for (const newline of ["\n", "\r\n"]) {
    it(`keeps sibling comments after nested empty fields with ${JSON.stringify(newline)}`, () => {
      const prefix = "mcp_servers:" + newline;
      const tail = "  # keep" + newline + "  other: {}" + newline;
      const member = ["  GitHits:", "    env:", "      key: # old", ""].join(
        newline,
      );
      const source = prefix + member + tail;
      expect(add(source)).toEqual({
        status: "updated",
        content:
          prefix + "  GitHits:" + newline + "    url: fixture" + newline + tail,
      });
      expect(remove(source)).toEqual({
        status: "removed",
        content: prefix + tail,
      });
    });
  }
  for (const field of [
    "    ? env\n    : # old\n",
    "    notes:\n      - # old\n",
  ]) {
    it(`keeps comments after ${JSON.stringify(field)}`, () => {
      const prefix = "mcp_servers:\n";
      const tail = "  # keep\n  other: {}\n";
      const source = prefix + "  GitHits:\n" + field + tail;
      expect(add(source)).toEqual({
        status: "updated",
        content: prefix + "  GitHits:\n    url: fixture\n" + tail,
      });
      expect(remove(source)).toEqual({
        status: "removed",
        content: prefix + tail,
      });
    });
  }
  it("removes nested comments and keeps the next server's comment", () => {
    const prefix = "mcp_servers:\n";
    const tail = "  # keep\n  other: {}\n";
    const source =
      prefix +
      "  GitHits:\n    command: npx\n    env:\n      A: b\n      # C: d\n" +
      tail;
    expect(add(source)).toEqual({
      status: "updated",
      content: prefix + "  GitHits:\n    url: fixture\n" + tail,
    });
    expect(remove(source)).toEqual({
      status: "removed",
      content: prefix + tail,
    });
  });
  it("appends after commented-out arguments without splitting them", () => {
    const prefix =
      "mcp_servers:\n  other:\n    args:\n      - a\n      # - b\n      # - c\n";
    expect(add(prefix + "next: 1\n")).toEqual({
      status: "added",
      content: prefix + "  GitHits:\n    url: fixture\nnext: 1\n",
    });
  });
  it("removes the empty field's tag on a separate line", () => {
    const source =
      "mcp_servers:\n  GitHits:\n    env:\n      !!null # old\n  # keep\n  other: {}\n";
    expect(remove(source)).toEqual({
      status: "removed",
      content: "mcp_servers:\n  # keep\n  other: {}\n",
    });
  });
  it("drops nested comments after a scalar during replacement and removal", () => {
    const source = "mcp_servers:\n  GitHits:\n    url: old\n      # keep\n";
    expect(add(source)).toEqual({
      status: "updated",
      content: "mcp_servers:\n  GitHits:\n    url: fixture\n",
    });
    expect(remove(source)).toEqual({
      status: "removed",
      content: "mcp_servers:\n  {}\n",
    });
  });
  it("keeps blank lines before commented-out settings with the previous server", () => {
    const prefix = "mcp_servers:\n  other:\n    url: old\n\n    # headers: x\n";
    expect(add(prefix + "next: 1\n")).toEqual({
      status: "added",
      content: prefix + "  GitHits:\n    url: fixture\nnext: 1\n",
    });
  });
  it("keeps a previous server's multiline text unchanged", () => {
    const source =
      "mcp_servers:\n  other:\n    text: |\n      preserved\n  GitHits:\n    url: old\n      # comment\n";
    expect(remove(source)).toEqual({
      status: "removed",
      content: "mcp_servers:\n  other:\n    text: |\n      preserved\n",
    });
  });
  it("does not add blank lines to a preceding keep-chomp scalar", () => {
    const before = "mcp_servers:\n  other:\n    text: |+\n      preserved\n\n";
    const source = before + "  GitHits:\n    url: old\n\n  # keep\n";
    expect(remove(source)).toEqual({
      status: "removed",
      content: before + "  # keep\n",
    });
  });
  it("keeps a scalar's last newline through contiguous removals", () => {
    const prefix = "mcp_servers:\n  other:\n    text: |+\n      preserved\n\n";
    for (const tail of [
      "  GitHits: {url: old}\n      # nested\n",
      "  GitHits: {url: old}\n  githits: {url: old}\n\n",
      "  GitHits:\n    url: old",
    ]) {
      expect(remove(prefix + tail)).toEqual({
        status: "removed",
        content: prefix,
      });
    }
  });
  it("appends before a footer after an empty field in a neighboring server", () => {
    const prefix = "mcp_servers:\n  other:\n    key:\n";
    expect(add(prefix + "# footer\n")).toEqual({
      status: "added",
      content: prefix + "  GitHits:\n    url: fixture\n# footer\n",
    });
  });
  it("replaces a flow member in place and removes variants", () => {
    const source =
      "mcp_servers: {githits: {url: old}, x: 1.00, GitHits: {}} # keep\n";
    expect(add(source)).toEqual({
      status: "updated",
      content: "mcp_servers: {GitHits: { url: fixture }, x: 1.00} # keep\n",
    });
    expect(remove(source)).toEqual({
      status: "removed",
      content: "mcp_servers: {x: 1.00} # keep\n",
    });
  });
  it("preserves the section comment after removing the last block entry", () => {
    const source =
      "mcp_servers: # keep\n  # comment\n  GitHits:\n    url: old\n# footer\n";
    expect(remove(source)).toEqual({
      status: "removed",
      content: "mcp_servers: # keep\n  # comment\n  {}\n# footer\n",
    });
  });
  it("renames only an exact hosted key and keeps aliases usable", () => {
    for (const source of [
      "mcp_servers:\n  ? |-\n    githits\n  : {url: fixture}\n",
      "mcp_servers:\n  githits:\n    url: &shared fixture # keep\n  other: {url: *shared}\n",
      '\uFEFFmcp_servers: {"githits":{"url":"fixture"}}\r\n',
    ]) {
      expect(add(source)).toEqual({
        status: "updated",
        content: source.replace("githits", "GitHits"),
      });
    }
  });

  it("preserves unrelated anchors and scalar layout", () => {
    const before =
      "defaults: &a {x: 1.00}\ncopy: *a\ntext: |-\n  verbatim\n  here\n";
    expect(add(before)).toEqual({
      status: "added",
      content: `${before}mcp_servers:\n  GitHits:\n    url: fixture\n`,
    });
  });
  it("keeps the existing empty section comment", () => {
    expect(add("mcp_servers: # keep\n")).toEqual({
      status: "added",
      content: "mcp_servers: { GitHits: { url: fixture } } # keep\n",
    });
  });
  it("uses the actual colon when initializing a spaced null section", () => {
    expect(add("mcp_servers  : # keep\n")).toEqual({
      status: "added",
      content: "mcp_servers  : { GitHits: { url: fixture } } # keep\n",
    });
  });

  it("keeps a key-line comment when removing a block", () => {
    expect(
      remove("mcp_servers:\n  GitHits: # note\n    url: old\n  x: {}\n"),
    ).toEqual({
      status: "removed",
      content: "mcp_servers:\n  # note\n  x: {}\n",
    });
  });

  it("retains a comment on an implicit null exactly once", () => {
    expect(remove("mcp_servers:\n  GitHits: # note\n  x: {}\n")).toEqual({
      status: "removed",
      content: "mcp_servers:\n  # note\n  x: {}\n",
    });
  });
  it("indents a new flow entry after a key on the opening line", () => {
    expect(add("mcp_servers: { other: {} # hi\n}\n")).toEqual({
      status: "added",
      content:
        "mcp_servers: { other: {}, # hi\n  GitHits: { url: fixture }\n}\n",
    });
  });
  it("retains CRLF in an empty document", () => {
    expect(add("\r\n")).toEqual({
      status: "added",
      content: "mcp_servers:\r\n  GitHits:\r\n    url: fixture\r\n",
    });
  });
  it("refuses to change unrelated settings through an alias", () => {
    expect(() => add("mcp_servers: &shared\n  x: {}\ncopy: *shared\n")).toThrow(
      "File left unchanged",
    );
  });
  it("keeps a flow value on a separate line inside a flow mapping", () => {
    const source = "mcp_servers: { GitHits:\n    {command: old} }\n";
    expect(add(source)).toEqual({
      status: "updated",
      content: source.replace("{command: old}", "{ url: fixture }"),
    });
  });
  it("replaces a null on the next line inside a flow mapping", () => {
    expect(add("mcp_servers: { GitHits:\n    null }\n")).toEqual({
      status: "updated",
      content: "mcp_servers: { GitHits:\n    { url: fixture } }\n",
    });
  });
  it("removes the explicit key indicator with the entry", () => {
    expect(remove("mcp_servers:\n  ? GitHits\n  : {url: old}\n")).toEqual({
      status: "removed",
      content: "mcp_servers:\n  {}\n",
    });
    expect(remove("mcp_servers: { ? GitHits: {url: old} }\n")).toEqual({
      status: "removed",
      content: "mcp_servers: {  }\n",
    });
  });
  it("inserts before standalone flow footer comments", () => {
    const source = "mcp_servers: {\n  x: {}, # inline\n  # footer\n}\n";
    const after = source.replace(
      "  # footer",
      "  GitHits: { url: fixture },\n  # footer",
    );
    expect(add(source)).toEqual({ status: "added", content: after });
    expect(remove(after)).toEqual({ status: "removed", content: source });
  });
  it("adds after a flow implicit null without moving trailing whitespace", () => {
    const source = "mcp_servers: {other: }";
    const after = "mcp_servers: {other:, GitHits: { url: fixture } }";
    expect(add(source)).toEqual({ status: "added", content: after });
    expect(remove(after)).toEqual({ status: "removed", content: source });
  });
  it("keeps a flow key-line comment on removal", () => {
    const source =
      "mcp_servers: {\n  GitHits: # note\n    {url: old},\n  other: {}\n}\n";
    expect(remove(source)).toEqual({
      status: "removed",
      content: "mcp_servers: {\n  # note\n  other: {}\n}\n",
    });
  });
  for (const [label, source] of [
    ["block", "mcp_servers:\n  GitHits: {url: old} # note\n  x: {}\n"],
    ["flow", "mcp_servers: {\n  GitHits: {url: old}, # note\n  x: {}\n}\n"],
  ] as const) {
    it(`aligns a trailing comment in a ${label} mapping on removal`, () => {
      expect(remove(source)).toEqual({
        status: "removed",
        content: source.replace(/GitHits: \{url: old\},? /, ""),
      });
    });
  }
  it("removes whitespace before the flow separator with the server", () => {
    for (const note of [" # note", ""]) {
      const source = `mcp_servers: {\n  GitHits: {} ,${note}\n  x: {}\n}\n`;
      expect(remove(source)).toEqual({
        status: "removed",
        content: source.replace(
          `  GitHits: {} ,${note}\n`,
          note ? "  # note\n" : "",
        ),
      });
    }
  });
});
