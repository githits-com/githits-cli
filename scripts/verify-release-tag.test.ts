import { expect, it } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

it.skipIf(process.platform === "win32")(
  "requires the package tag, checkout, dispatch and successful Main run to agree",
  async () => {
    const cwd = await mkdtemp(join(tmpdir(), "release-tag-"));
    try {
      const git = (...args: string[]): string =>
        execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
      git("init", "--quiet", "-b", "main");
      git("remote", "add", "origin", ".");
      await mkdir(join(cwd, "packages/mcp"), { recursive: true });
      for (const [path, name] of [
        ["package.json", "githits"],
        ["packages/mcp/package.json", "@githits/mcp"],
      ] as const) {
        await writeFile(
          join(cwd, path),
          JSON.stringify({ name, version: "1.2.3" }),
        );
      }
      git("add", ".");
      git("config", "user.name", "Test");
      git("config", "user.email", "test@example.invalid");
      git("config", "commit.gpgsign", "false");
      git("commit", "-qm", "fixture");
      const sha = git("rev-parse", "HEAD");
      await writeFile(
        join(cwd, "gh"),
        `#!/bin/bash
[[ $2 == *"actions/workflows/main.yml/runs?"*"head_sha=$RUN_SHA"* ]] || exit 1
echo "$RUNS"
`,
        { mode: 0o755 },
      );
      await writeFile(
        join(cwd, "curl"),
        '#!/bin/bash\n[[ $1 == --max-time && $2 == 15 ]] || exit 1\necho "$HTTP_CODE"\n',
        {
          mode: 0o755,
        },
      );
      const verify = async (
        name: string,
        dispatch = sha,
        run = sha,
        ref = name === "githits" ? "refs/tags/v1.2.3" : "refs/tags/mcp-v1.2.3",
        conclusion = "success",
        httpCode?: string,
      ): Promise<number> => {
        const proc = Bun.spawn(
          [
            "bash",
            join(import.meta.dir, "verify-release-tag.sh"),
            name,
            ...(httpCode ? ["--prepare", dispatch] : []),
          ],
          {
            cwd,
            stdout: "pipe",
            stderr: "ignore",
            env: {
              PATH: `${cwd}:${process.env.PATH}`,
              GITHUB_SHA: dispatch,
              GITHUB_REF: ref,
              GITHUB_REPOSITORY: "test/fixture",
              HTTP_CODE: httpCode,
              RUN_SHA: git("rev-parse", "HEAD"),
              RUNS: JSON.stringify({
                workflow_runs: [
                  {
                    head_branch: "main",
                    event: "push",
                    conclusion,
                    head_sha: run,
                  },
                ],
              }),
            },
          },
        );
        const stdout = await new Response(proc.stdout).text();
        const status = await proc.exited;
        if (httpCode) {
          expect(stdout).toBe(status === 0 ? "v1.2.3\n" : "");
        }
        return status;
      };
      const prepare = (code: string): Promise<number> =>
        verify("githits", sha, sha, undefined, "success", code);
      expect(await prepare("404")).not.toBe(0);
      git("update-ref", "refs/remotes/origin/main", sha);
      expect(await prepare("404")).toBe(0);
      expect(await prepare("200")).not.toBe(0);
      expect(await prepare("503")).not.toBe(0);
      expect(await verify("githits")).not.toBe(0);
      git("update-ref", "refs/tags/v1.2.3", sha);
      expect(await verify("githits")).toBe(0);
      expect(await prepare("404")).not.toBe(0);
      expect(await verify("@githits/mcp")).not.toBe(0);
      git("update-ref", "refs/tags/mcp-v1.2.3", sha);
      expect(await verify("@githits/mcp")).toBe(0);
      expect(await verify("githits", sha, sha, "refs/heads/main")).not.toBe(0);
      expect(await verify("githits", sha, sha, "refs/tags/v1.2.4")).not.toBe(0);
      expect(
        await verify("@githits/mcp", sha, sha, "refs/tags/v1.2.3"),
      ).not.toBe(0);
      expect(await verify("githits", sha, sha, undefined, "failure")).not.toBe(
        0,
      );
      const other = "0".repeat(40);
      expect(await verify("githits", other)).not.toBe(0);
      expect(await verify("githits", sha, other)).not.toBe(0);

      git("commit", "--allow-empty", "-qm", "later merge");
      const later = git("rev-parse", "HEAD");
      git("update-ref", "refs/remotes/origin/main", later);
      expect(await verify("githits", later, later)).not.toBe(0);
    } finally {
      await rm(cwd, { force: true, recursive: true });
    }
  },
);
