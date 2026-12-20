import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

// Examples are argv, never shell input. Include optional flags in usage
// templates and substitute numbers where the parser expects a count.
export function documentedCommands(text: string): string[][] {
  const commands: string[][] = [];
  for (const line of text.split(/\r?\n/)) {
    const snippets = Array.from(line.matchAll(/`([^`]+)`/g), (m) =>
      m[0].slice(1, -1),
    );
    snippets.push(
      line.trim().replace(/^Example: |^GITHITS_AUTH_STORAGE=file /, ""),
    );
    for (const snippet of snippets) {
      const match =
        /^(?:npx (?:-y )?)?(?:\.\/target\/release\/)?githits(?:@\S+)? (.+)$/.exec(
          snippet,
        );
      if (!match?.[1] || match[1] === "...") continue;
      const example = match[1]
        .replace(/ {3,}.*/, "")
        .replace(/\[(--?[^\]]+|path|paths\.\.\.|target)\]/g, "$1")
        .replace(/\bN-M\b/g, "1-5")
        .replace(/\bN\b|<lines>|<ms>/g, "5")
        .replace(/ \.\.\.$/, "");
      const args = Array.from(
        example.matchAll(/"([^"]*)"|'([^']*)'|\S+/g),
        (m) => m[1] ?? m[2] ?? m[0],
      );
      commands.push(args);
    }
  }
  return commands;
}

/** Walk the release binary's command tree and check its own examples too. */
export async function checkNativeCommands(
  rootHelp: string,
  children: (help: string) => string[],
  help: (args: string[]) => Promise<string>,
): Promise<void> {
  const root = join(import.meta.dir, "..");
  const files = ["README.md", "docs/native-cli.md"];
  for (const path of await readdir(join(root, "skills"), { recursive: true })) {
    if (path.endsWith(".md")) files.push(join("skills", path));
  }
  const commands = new Map<string, string[]>();
  function collect(text: string): void {
    for (const args of documentedCommands(text))
      commands.set(JSON.stringify(args), args);
  }
  for (const file of files) collect(await readFile(join(root, file), "utf8"));
  async function visit(path: string[], text: string): Promise<void> {
    collect(text);
    for (const name of children(text)) {
      const child = [...path, name];
      await visit(child, await help(child));
    }
  }
  await visit([], rootHelp);
  for (const args of commands.values()) {
    // Keep --help before a literal separator so setup, sign-in and paid
    // commands cannot execute. Their operands are covered by command smoke.
    const end = args.indexOf("--");
    await help(end < 0 ? args : args.slice(0, end));
  }
  console.log(
    `Checked ${commands.size} GitHits command examples in docs, skills and help`,
  );
}
