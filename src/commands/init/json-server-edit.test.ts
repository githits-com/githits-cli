import { describe, expect, it } from "bun:test";
import { mergeServerConfig, removeServerConfig } from "./setup-handlers.js";

const server = { url: "fixture" };
const add = (source: string) =>
  mergeServerConfig(source, "mcpServers", "GitHits", server);
const remove = (source: string) =>
  removeServerConfig(source, "mcpServers", "GitHits");

describe("localized JSON and JSONC server edits", () => {
  for (const [label, before, after] of [
    [
      "compact",
      '{"nested":{"n":1.00},"mcpServers":{"x":{}}}',
      '{"nested":{"n":1.00},"mcpServers":{"x":{},"GitHits":{"url":"fixture"}}}',
    ],
    [
      "spaced inline",
      '{"mcpServers": {"x": 1}}',
      '{"mcpServers": {"x": 1, "GitHits": {"url": "fixture"}}}',
    ],
    [
      "custom separator",
      '{"mcpServers":{"x":1,  "y":2,}}',
      '{"mcpServers":{"x":1,  "y":2,  "GitHits":{"url":"fixture"},}}',
    ],
    [
      "empty map",
      '{"mcpServers":{}}\n',
      '{"mcpServers":{"GitHits":{"url":"fixture"}}}\n',
    ],
    [
      "compact trailing comma",
      '{"mcpServers":{"x":{},},}',
      '{"mcpServers":{"x":{},"GitHits":{"url":"fixture"},},}',
    ],
    [
      "spaced comment before closing brace",
      '{"mcpServers":{"x": 1, /* keep */ }}',
      '{"mcpServers":{"x": 1, /* keep */ "GitHits": {"url": "fixture"}, }}',
    ],
    [
      "adjacent comment",
      '{"mcpServers":{"x":{} /* , */}}',
      '{"mcpServers":{"x":{}, /* , */"GitHits":{"url":"fixture"}}}',
    ],
    [
      "tabbed CRLF with BOM and comments",
      '\uFEFF{\r\n\t"mcpServers": {\r\n\t\t"a": {}, // other\r\n\t\t// keep\r\n\t}\r\n}\r\n',
      '\uFEFF{\r\n\t"mcpServers": {\r\n\t\t"a": {}, // other\r\n\t\t// keep\r\n\t\t"GitHits": {\r\n\t\t\t"url": "fixture"\r\n\t\t},\r\n\t}\r\n}\r\n',
    ],
    [
      "trailing line comment",
      '{\n  "mcpServers": {\n    "other": 1e3 // keep me\n  }\n}',
      '{\n  "mcpServers": {\n    "other": 1e3, // keep me\n    "GitHits": {\n      "url": "fixture"\n    }\n  }\n}',
    ],
    [
      "empty commented block",
      '{\n    "mcpServers": {\n        // empty\n    }\n}',
      '{\n    "mcpServers": {\n        // empty\n        "GitHits": {\n            "url": "fixture"\n        }\n    }\n}',
    ],
  ] as const) {
    it(`round trips ${label} byte-for-byte`, () => {
      expect(add(before)).toEqual({ status: "added", content: after });
      expect(add(after)).toEqual({ status: "already_configured" });
      expect(remove(after)).toEqual({ status: "removed", content: before });
      expect(remove(before)).toEqual({ status: "not_configured" });
    });
  }

  it("adds a missing section and keeps it empty on removal", () => {
    const source = '{\n  "x": 1 // preserved\n}\n';
    const added =
      '{\n  "x": 1, // preserved\n  "mcpServers": {\n    "GitHits": {\n      "url": "fixture"\n    }\n  }\n}\n';
    expect(add(source)).toEqual({ status: "added", content: added });
    expect(remove(added)).toEqual({
      status: "removed",
      content: '{\n  "x": 1, // preserved\n  "mcpServers": {\n  }\n}\n',
    });
  });
  it("normalizes the owned key and updates only its value", () => {
    const source =
      '{"mcpServers":{"gItHiTs" /* keep */ : {"command":"old"}, "x": 2.00}}';
    expect(add(source)).toEqual({
      status: "updated",
      content: source
        .replace("gItHiTs", "GitHits")
        .replace('{"command":"old"}', '{"url": "fixture"}'),
    });
  });
  for (const prefix of [
    '"GitHits": {}, ',
    '"githits": {},  "GitHits": {},\t',
  ]) {
    it(`removes the separator gap after an inline prefix ${prefix}`, () => {
      const source = `{"mcpServers": {${prefix}"x": 1}}`;
      expect(remove(source)).toEqual({
        status: "removed",
        content: '{"mcpServers": {"x": 1}}',
      });
    });
  }
  it("keeps the neighbor comment when deleting the first key", () => {
    const before =
      '{\n  "mcpServers": {\n    "GitHits": {},\n    // belongs to x\n    "x": {}\n  }\n}';
    expect(remove(before)).toEqual({
      status: "removed",
      content: before.replace('    "GitHits": {},\n', ""),
    });
  });
  it("removes the sole entry and its trailing comma", () => {
    expect(remove('{"mcpServers":{"GitHits":{},}}')).toEqual({
      status: "removed",
      content: '{"mcpServers":{}}',
    });
  });
  it("collapses case variants without reordering neighbors", () => {
    const source = '{"mcpServers":{"x":1,"githits":{},"y":2,"GitHits":{}}}';
    expect(add(source)).toEqual({
      status: "updated",
      content: '{"mcpServers":{"x":1,"GitHits":{"url":"fixture"},"y":2}}',
    });
    expect(remove(source)).toEqual({
      status: "removed",
      content: '{"mcpServers":{"x":1,"y":2}}',
    });
  });
  it("replaces a commented CRLF entry without moving the next key", () => {
    const source =
      '{\r\n    "mcpServers": {\r\n        "GITHITS": {"command":"old"}, // preserve\r\n        "x": 1.00,\r\n    }\r\n}';
    const after = source.replace(
      '"GITHITS": {"command":"old"}',
      '"GitHits": {\r\n            "url": "fixture"\r\n        }',
    );
    expect(add(source)).toEqual({ status: "updated", content: after });
    expect(remove(after)).toEqual({
      status: "removed",
      content: source.replace('"GITHITS": {"command":"old"},', ""),
    });
  });

  it("retains comments between key, colon, value and comma", () => {
    const source = '{"mcpServers":{"GitHits"/*a*/:/*b*/{}/*c*/, "x":2}}';
    expect(remove(source)).toEqual({
      status: "removed",
      content: '{"mcpServers":{/*a*//*b*//*c*/"x":2}}',
    });
  });

  it("preserves other paths and number spellings in VS Code files", () => {
    const source = '// 🎯\n{"servers":{"other":{"args":["}",","]}},"x":1e2}';
    const result = mergeServerConfig(source, "servers", "GitHits", server);
    expect(result).toEqual({
      status: "added",
      content: source.replace("]}}", ']},"GitHits":{"url":"fixture"}}'),
    });
  });
  it("recognizes CR-only comment terminators", () => {
    const source = '{"mcpServers":{"x":{} // keep\r}}';
    const added =
      '{"mcpServers":{"x":{}, // keep\r"GitHits": {\r  "url": "fixture"\r}\r}}';
    expect(add(source)).toEqual({ status: "added", content: added });
    expect(remove(added)).toEqual({ status: "removed", content: source });
  });

  for (const prefix of ["", "// header\n"]) {
    it(`keeps literal __proto__ keys in ${prefix ? "JSONC" : "strict JSON"}`, () => {
      const source = `${prefix}{"mcpServers":{"__proto__":{"custom":true}}}`;
      const added = source.replace("}}}", '},"GitHits":{"url":"fixture"}}}');
      expect(add(source)).toEqual({ status: "added", content: added });
      expect(remove(added)).toEqual({ status: "removed", content: source });
    });
  }
  it("keeps punctuation inside strings when matching inline spacing", () => {
    const source = '{"mcpServers": {"GitHits": {}}}';
    const result = mergeServerConfig(source, "mcpServers", "GitHits", {
      args: ["a,b", "a:b"],
      url: "https://fixture",
    });
    expect(result).toEqual({
      status: "updated",
      content:
        '{"mcpServers": {"GitHits": {"args": ["a,b", "a:b"], "url": "https://fixture"}}}',
    });
  });
});
