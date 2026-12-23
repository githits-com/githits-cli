"""Exercise both uninstall spellings against the built TypeScript CLI."""

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

from parallel_cases import each_case


def snapshot(base):
    tree = {}
    for folder in ("home", "project"):
        for path in (base / folder).rglob("*"):
            tree[path.relative_to(base)] = (
                ("link", os.readlink(path)) if path.is_symlink() else
                path.read_bytes() if path.is_file() else None
            )
    return tree


def exercise(cli, args, scenario):
    with tempfile.TemporaryDirectory() as root:
        base = Path(root).resolve()
        home, cwd, binaries = (base / key for key in ("home", "project", "bin"))
        for folder in (home, cwd, binaries):
            folder.mkdir()
        env = dict(HOME=str(home), USERPROFILE=str(home), PATH=str(binaries),
                   APPDATA=str(home), LOCALAPPDATA=str(home), NO_COLOR="1",
                   XDG_CONFIG_HOME=str(home), GITHITS_AUTH_STORAGE="file",
                   npm_lifecycle_event="npx", TMP=root, TEMP=root, TMPDIR=root)
        if os.name == "nt":
            env.update(SystemRoot=os.environ["SystemRoot"], PATHEXT=".EXE;.CMD")
            env["PATH"] += os.pathsep + str(Path(env["SystemRoot"]) / "System32")
        else:
            (binaries / "which").symlink_to("/usr/bin/which")

        def write(path, data):
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)

        config = b'{// preserve\r\n"mcpServers":{"other":{}, "GitHits":{"disabled":true}, "githits":null}}\r\n'
        selected = cwd if "--project" in args else home
        if scenario not in ("empty", "no-guidance"):
            write(selected / ".agents/skills/githits-code/SKILL.md", b"cli")
            write(selected / ".agents/skills/githits-code/references/code-and-docs.md", b"ref")
            write(selected / ".agents/skills/githits-code/keep", b"mine")
            write(selected / ".cline/skills/githits-mcp/SKILL.md", b"old")
        if scenario in ("no-guidance", "files", "broken", "link", "rejection"):
            write(home / ".cursor/mcp.json", config)
            write(home / ".pi/agent/mcp.json", config)
            write(cwd / ".mcp.json", config)
            write(cwd / ".codex/config.toml", b'# keep\n[mcp_servers.githits]\ncommand="custom"\n')
            write(cwd / ".githits/init/project-setup.json", b"old")
            if scenario != "no-guidance":
                write(cwd / "AGENTS.md", b"keep\n<!-- githits -->\nold\n<!-- githits -->\n")
            if scenario == "broken":
                write(selected / ".kiro/settings/mcp.json", b'{private-sentinel')
                write(selected / ".qwen/settings.json", b'{"mcpServers":{"GitHits":"\xff"}}')
            if scenario == "link":
                path = selected / ".cursor/mcp.json"
                path.parent.mkdir(exist_ok=True)
                write(selected / "actual.json", config)
                path.unlink(missing_ok=True)
                path.symlink_to("../actual.json")
        if scenario == "hermes":
            write(home / ".hermes/config.yaml", b"# empty\n")
        if scenario == "catalog":
            app = home if os.name == "nt" else home / (
                "Library/Application Support" if sys.platform == "darwin" else ".config")
            roots = {"home": home, "app": app, "pi": home / ".pi/agent",
                     "hermes": home / ".hermes", "opencode": home / (
                         "opencode" if os.name == "nt" else ".config/opencode")}
            catalog = Path(__file__).resolve().parents[1] / "crates/githits/data/init-hosts.json"
            for host in json.loads(catalog.read_text())["hosts"].values():
                if selected == cwd:
                    if not host.get("project"):
                        continue
                    target = cwd / host["project"]
                else:
                    if host.get("method") == "cli":
                        continue
                    prefix, name = host["user"].split("/", 1)
                    target = roots[prefix] / name
                key = host.get("key", "mcpServers")
                if target.suffix == ".toml":
                    data = b'# keep\n[mcp_servers.githits]\ncommand="custom"\n'
                elif target.suffix == ".yaml":
                    data = b'# keep\nmcp_servers:\n  githits:\n    command: custom\n'
                else:
                    data = json.dumps({key: {"other": {}, "githits": {"command": "custom"}}}).encode()
                write(target, data)
        if scenario.startswith("command-"):
            binary = scenario.split("-")[1]
            path = home / {"claude": ".claude.json", "gemini": ".gemini/settings.json",
                           "q": ".aws/amazonq/mcp.json", "codex": "lookup"}[binary]
            write(path, b'{"name":"githits","transport":{"type":"stdio"}}' if binary == "codex"
                  else b'{"mcpServers":{"githits":{"command":"custom"}}}')
            if scenario == "command-claude-unrelated":
                write(path, b'{"note":"\xff"}')
            if scenario == "command-claude-case":
                write(path, b'{"note":"\xff","mcpServers":{"GitHits":{}}}')
            env.update(TARGET=str(path), CASE=scenario)
            stub = binaries / binary
            stub.write_text("""#!/bin/sh
echo "$@" >> "$HOME/calls"
if [ "$CASE" = command-gemini-absent ]; then echo "Unknown server githits" >&2; exit 1; fi
case "$2" in
  get) if [ -f "$TARGET" ]; then /bin/cat "$TARGET"; else
    if [ "$CASE" = command-codex-unverified ]; then exit 2; fi
    echo "Error: No MCP server named 'githits' found." >&2; exit 1; fi ;;
  remove) if [ "$CASE" = command-claude-fail ]; then echo "removal failed" >&2; exit 2; fi
    if [ "$CASE" = command-codex-absent ]; then echo "No MCP server named 'githits' found."; fi
    case "$CASE" in *-stale) ;; *) /bin/rm -f "$TARGET" ;; esac ;;
esac
exit 0
""")
            stub.chmod(0o755)
        if scenario.startswith("pi-"):
            if scenario not in ("pi-adapter", "pi-unreadable", "pi-settings"):
                write(home / ".pi/agent/mcp.json", config)
            stub = binaries / "pi"
            stub.write_text("""#!/bin/sh
echo "$@" >> "$HOME/calls"
if [ "$1" = list ]; then
  if [ "$CASE" = pi-settings ]; then echo 'Warning (package command, global settings): unreadable settings' >&2; exit 0; fi
  if [ "$CASE" = pi-error ] || [ "$CASE" = pi-unreadable ]; then echo private-sentinel >&2; exit 1; fi
  if [ ! -f "$HOME/removed" ]; then printf 'User packages:\\n  npm:pi-mcp-adapter\\n'; fi
fi
if [ "$1" = remove ]; then
  if [ "$CASE" = pi-fail ]; then exit 2; fi
  if [ "$CASE" != pi-stale ]; then echo ok > "$HOME/removed"; fi
  if [ "$CASE" = pi-recreate ]; then echo '{"mcpServers":{"githits":{}}}' > "$HOME/.pi/agent/mcp.json"; fi
fi
exit 0
""")
            stub.chmod(0o755)
            env["CASE"] = scenario
        before = snapshot(base)
        result = subprocess.run([*cli, *args], env=env, cwd=cwd, stdin=subprocess.DEVNULL,
                                capture_output=True, timeout=30)
        after = snapshot(base)
        out = result.stdout.decode().replace(str(base), "BASE")
        err = result.stderr.decode().replace(str(base), "BASE")
        assert "private-sentinel" not in out + err, (args, out, err)
        if "--json" in args:
            err = json.loads(err)
        if "--yes" not in args or scenario == "empty":
            assert before == after, args
        return result.returncode, out, err, before, after


def compare_uninstall(commands):
    cases = [
        ("init uninstall --install-agents cursor --yes", "rejection"),
        ("init --install-agents cursor --yes uninstall --project --keep-guidance --json", "rejection"),
        ("init uninstall --json", "rejection"),
        ("init --remote uninstall --yes", "rejection"),
        ("init --yes uninstall --remote --project", "rejection"),
        ("init help", "rejection"),
        ("init --project uninstall extra --json", "rejection"),
        ("init --yes uninstall extra", "rejection"),
        ("init --json uninstall extra", "rejection"),
        ("init --remote uninstall extra", "rejection"),
        ("init --install-agents cursor uninstall extra", "rejection"),
        ("init --port=2121 uninstall extra", "rejection"),
        ("uninstall --project --keep-guidance", "files"),
        ("uninstall --yes", "hermes"),
        ("uninstall --project --yes", "no-guidance"),
        ("init uninstall --yes --no-guidance", "rejection"),
        ("init --skip-login uninstall --yes", "rejection"),
        ("init uninstall --no-browser --yes", "rejection"),
        ("init --port 4545 uninstall --yes", "rejection"),
        ("init uninstall --local --yes", "rejection"),
        ("init --guidance uninstall --yes", "rejection"),
        ("init uninstall --detect-agents --yes", "rejection"),
        ("init uninstall extra", "rejection"),
        ("uninstall extra", "rejection"),
        ("uninstall --yes extra more", "rejection"),
        ("uninstall extra --project --project", "rejection"),
        ("uninstall --unknown", "rejection"),
        ("uninstall -- --version", "rejection"),
        ("uninstall -- --json extra", "rejection"),
        ("uninstall", "files"), ("init uninstall --project", "files"),
        ("uninstall --project", "empty"), ("uninstall --yes", "empty"),
        ("init --yes uninstall", "files"), ("init uninstall --yes", "cli"),
        ("uninstall --yes --keep-guidance", "files"),
        ("init --project uninstall --yes", "files"),
        ("init --yes --project uninstall --keep-guidance", "files"),
        ("uninstall --yes", "catalog"), ("uninstall --project --yes", "catalog"),
        ("uninstall --yes", "broken"), ("uninstall --project --yes", "broken"),
        ("init unknown", "files"), ("init unknown --json", "files"),
        ("init unknown uninstall --yes", "files"),
    ]
    if os.name != "nt":
        cases += [("uninstall --yes", scenario) for scenario in
                  ("link", "command-claude", "command-gemini", "command-codex", "command-q",
                   "command-claude-fail", "command-codex-unverified", "command-gemini-stale", "pi-ok", "pi-fail", "pi-error",
                   "pi-recreate", "pi-adapter", "pi-unreadable", "command-claude-unrelated",
                   "command-claude-case", "pi-settings", "pi-stale", "command-codex-absent",
                   "command-gemini-absent", "command-codex-stale", "command-claude-stale", "command-q-stale")]

    def check(flags, scenario):
        args = flags.split()
        control, native = [exercise(cli, args, scenario) for cli in commands]
        status, out, err, before, after = native
        assert (status, err) == (control[0], control[2]), (flags, scenario, control[:3], native[:3])
        if scenario == "command-codex-unverified":
            assert status == 1 and "If it is still listed" in " ".join(out.split()), out
            assert "If it is still listed" in " ".join(control[1].split()), control[1]
        if scenario == "command-gemini-absent":
            assert status == 1 and "still lists GitHits" in out, out
            assert "Gemini CLI still lists GitHits after removal." in control[1]
            assert "Gemini CLI: Gemini CLI" not in control[1]
        if scenario.startswith("command-") and (scenario.endswith("-stale") or scenario == "command-gemini-absent"):
            check = {"codex": "codex mcp get githits", "claude": "~/.claude.json",
                     "q": "~/.aws/amazonq/mcp.json", "gemini": "~/.gemini/settings.json"}[scenario.split("-")[1]]
            for output in (out, control[1]):
                assert check in output and "then run this again:" in " ".join(output.split())
                assert output.count("npx -y githits@latest uninstall --yes") == 1, output
        assert before == control[3]
        if scenario.startswith("command-codex"):
            assert b"plugin" not in after[Path("home/calls")]
        assert after == control[4], (flags, scenario, {
            str(k): (control[4].get(k), after.get(k))
            for k in after.keys() | control[4].keys() if after.get(k) != control[4].get(k)
        })
        if "unknown" in args or scenario == "rejection":
            assert not out and before == after
        else:
            assert out and not err
            if scenario.endswith("-stale") and scenario.startswith("command-"):
                assert status == 1 and ("to check" in out or "Check `" in out), out
            if "--keep-guidance" in args and "--project" in args:
                if "--yes" in args:
                    assert out.index("Removed GitHits") < out.index("Kept GitHits")
                else:
                    assert "Kept GitHits" not in out
            if scenario == "no-guidance":
                assert out.count("GitHits guidance unchanged.") == 1, out
            if scenario == "command-codex-absent":
                assert "Codex CLI" in out and "not configured" in out and "mcp remove" not in out
            if scenario == "pi-recreate":
                assert "Check `~/.pi/agent/mcp.json`, then run this again:" in out and "\n      npx " in out, out
                for output in (out, control[1]):
                    assert "~/.pi/agent/mcp.json" in output and "`pi list`" not in output, output
            if scenario == "pi-stale":
                for output in (out, control[1]):
                    assert "no longer shows it under User packages" in " ".join(output.split()), output
                assert "User packages" in out and "\n      pi remove npm:pi-mcp-adapter" in out, out
                assert "\n    Check that `pi list`" in out and "\n      npx " in out, out
            if scenario == "pi-settings":
                assert "Pi: Pi" not in out
                assert "settings.json" in out and "left the pi-mcp-adapter package unchanged" in " ".join(out.split())
            if scenario == "empty":
                if "--project" in args:
                    for output in (out, control[1]):
                        assert output.strip().endswith("Nothing to uninstall in this project."), output
                else:
                    assert out.strip() == "Nothing to uninstall.", out
            if "--keep-guidance" in args and "--yes" in args:
                assert "Kept GitHits guidance (--keep-guidance)." in out
            if status:
                assert out.rstrip().endswith("Uninstall completed with errors."), out
                assert out.count("npx -y githits@latest uninstall") == 1, out
                if out.count("\n  - ") == 1:
                    assert "\n      npx -y githits@latest uninstall" in out, out
                else:
                    assert "\n  Then run this again:\n    npx " in out, out
            if scenario == "pi-error":
                assert "\n    Run `pi list`" in out and "\n      npx " in out, out
            if scenario == "broken":
                assert out.index("Removed skill") < out.index("UTF-8"), out
                assert "mcp.json" in out and "line" in out and status == 1, out
            if scenario == "cli":
                assert "githits-code" in out and "shared" in out, out
            if not status and "--yes" not in args and scenario != "empty":
                assert "npx -y githits@latest uninstall" in out and "--yes" in out

    each_case(check, cases)
    print(f"PASS uninstall comparisons ({len(cases)} cases)")
