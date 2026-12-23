"""Cross-client checks for native MCP paths, overrides and uninstall without a CLI."""

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile


def compare_init_paths(commands):
    for cli in commands:
        with tempfile.TemporaryDirectory() as root:
            base = Path(root).resolve()
            home, cwd, binaries = (base / key for key in ("home", "project", "bin"))
            for folder in (home, cwd, binaries):
                folder.mkdir()
            env = dict(HOME=str(home), USERPROFILE=str(home), PATH=str(binaries),
                       APPDATA=str(home / "app"), LOCALAPPDATA=str(home / "local"),
                       XDG_CONFIG_HOME=str(home / "xdg"), NO_COLOR="1",
                       GITHITS_AUTH_STORAGE="file", npm_lifecycle_event="npx",
                       COPILOT_HOME=str(home / "copilot"), CODEX_HOME=str(home / "codex"),
                       CLINE_MCP_SETTINGS_PATH=str(home / "custom.json"),
                       TEMP=root, TMP=root, TMPDIR=root)
            if os.name == "nt":
                env.update(SystemRoot=os.environ["SystemRoot"], PATHEXT=".EXE;.CMD")
                env["PATH"] += os.pathsep + str(Path(env["SystemRoot"]) / "System32")
            else:
                (binaries / "which").symlink_to("/usr/bin/which")

            def stub(name):
                path = binaries / (name + ".cmd" if os.name == "nt" else name)
                path.write_text("@echo off\nexit /b 0\n" if os.name == "nt" else "#!/bin/sh\nexit 0\n")
                path.chmod(0o755)
                return path

            def run(*args, expected=0):
                result = subprocess.run([*cli, *args], env=env, cwd=cwd, stdin=subprocess.DEVNULL,
                                        capture_output=True, timeout=30)
                assert result.returncode == expected, (cli, args, result.stdout, result.stderr)
                return result.stdout

            app = home / "app" if os.name == "nt" else home / (
                "Library/Application Support" if sys.platform == "darwin" else ".config")
            zed = (app / "Zed" if os.name == "nt" else
                   home / (".config" if sys.platform == "darwin" else "xdg") / "zed")
            devin = (app if os.name == "nt" else home / ".config") / "devin"
            insiders = app / "Code - Insiders"
            for directory in (zed, devin, insiders, home / "copilot"):
                directory.mkdir(parents=True)
            (home / "copilot/config.json").write_text("{}")
            for name in ("kiro-cli", "cline", "opencode", "kilo"):
                stub(name)
            codex = stub("codex")
            targets = "github-copilot-cli,devin,vscode-insiders,kiro,zed,cline,codex-cli"
            install = ["init", "--install-agents", targets, "--remote", "--no-guidance", "--json"]
            url = "https://mcp.githits.com"
            run(*install)
            files = [
                (home / "copilot/mcp-config.json", "mcpServers", {"type": "http", "url": url}),
                (devin / "mcp_config.json", "mcpServers", {"transport": "http", "url": url}),
                (insiders / "User/mcp.json", "servers", {"type": "http", "url": url}),
                (home / ".kiro/settings/mcp.json", "mcpServers", {"url": url}),
                (zed / "settings.json", "context_servers", {"url": url}),
                (home / "custom.json", "mcpServers", {"type": "streamableHttp", "url": url}),
            ]
            first = {path: path.read_bytes() for path, _, _ in files}
            run(*install)
            for path, key, entry in files:
                assert first[path] == path.read_bytes()
                assert json.loads(first[path])[key]["GitHits"] == entry, path
            toml = home / "codex/config.toml"
            assert url in toml.read_text()
            codex.unlink()
            suffix = ".cmd" if os.name == "nt" else ""
            (binaries / ("cline" + suffix)).unlink()
            (binaries / ("opencode" + suffix)).unlink()
            opencode = home / ".config/opencode/opencode.jsonc"
            opencode.parent.mkdir(parents=True, exist_ok=True)
            opencode.write_text('{"mcp":{"GitHits":{"type":"remote","url":"https://mcp.githits.com"}}}')
            run("uninstall", "--yes", "--keep-guidance")
            assert not opencode.exists() or url not in opencode.read_text()
            stub("opencode")
            assert not toml.exists() or url not in toml.read_text()
            for path, _, _ in files:
                assert not path.exists() or url not in path.read_text(), path

            for agent, original, alternate in [
                ("opencode", "opencode.jsonc", "opencode.json"),
                ("kilo-code", "kilo.json", ".kilo/kilo.jsonc"),
            ]:
                path, other = cwd / original, cwd / alternate
                setup = ["init", "--project", "--install-agents", agent, "--no-guidance", "--json"]
                disabled = json.dumps({"mcp": {"GitHits": {"enabled": False}}})
                path.write_text(disabled)
                run(*setup, "--remote", expected=1)
                assert path.read_text() == disabled and not other.exists()
                path.write_text('{// keep\n"mcp":{"Other":{}}}')
                run(*setup, "--remote")
                installed = path.read_bytes()
                assert b"// keep" in installed and url.encode() in installed and not other.exists()
                run(*setup)
                assert installed == path.read_bytes()
                other.parent.mkdir(parents=True, exist_ok=True)
                other.write_text("{}")
                error = run(*setup, "--local", expected=1)
                assert b"configuration conflict" in error and installed == path.read_bytes(), error
                other.unlink()
                run("uninstall", "--yes", "--project", "--keep-guidance")
                assert "Other" in path.read_text() and url not in path.read_text()

            # A non-directory parent means its children cannot exist.
            marker = cwd / ".opencode"
            marker.write_text("not a folder")
            run("init", "--project", "--install-agents", "opencode", "--remote", "--no-guidance")
            marker.unlink()
            run("uninstall", "--project", "--yes", "--keep-guidance")

            # A second user candidate remains protected even under a conflict.
            primary = opencode.with_suffix(".json")
            primary.write_text("{}")
            user_entry = '{"mcp":{"GitHits":{"type":"remote","url":"https://mcp.githits.com"}}}'
            opencode.write_text(user_entry)
            linked = cwd / "opencode.jsonc"
            linked.unlink(missing_ok=True)
            (cwd / "opencode.json").unlink(missing_ok=True)
            try:
                linked.symlink_to(opencode)
            except OSError as error:
                if getattr(error, "winerror", None) != 1314:
                    raise
            else:
                message = run("uninstall", "--project", "--yes", "--keep-guidance", expected=1)
                assert b"same file" in b" ".join(message.split()) and opencode.read_text() == user_entry, message
                linked.unlink()
            primary.unlink()
            opencode.unlink()

            # The VS Code instructions directory by itself cannot establish a CLI install.
            marker = home / "copilot/config.json"
            marker.unlink()
            (home / "copilot/instructions").mkdir()
            (home / "copilot/mcp-config.json").unlink(missing_ok=True)
            detected = json.loads(run("init", "--detect-agents", "--json", "--no-guidance"))
            copilot = next(row for row in detected["agents"] if row["id"] == "github-copilot-cli")
            assert copilot["status"] == "not_detected", copilot
            stub("copilot")
            for agent, original, fallback in [
                ("github-copilot-cli", ".github/mcp.json", ".mcp.json"),
                ("devin", ".devin/mcp_config.local.json", ".devin/mcp_config.json"),
            ]:
                path = cwd / original
                path.parent.mkdir(exist_ok=True)
                path.write_text('{"mcpServers":{"Other":{}}}')
                run("init", "--project", "--remote", "--install-agents", agent, "--no-guidance")
                assert url in path.read_text() and not (cwd / fallback).exists()
                if agent == "github-copilot-cli":
                    claude = stub("claude")
                    error = run("init", "--project", "--remote", "--install-agents",
                                "claude-code,github-copilot-cli", "--no-guidance", "--json", expected=1)
                    assert b"configuration conflict" in error and not (cwd / fallback).exists(), error
                    claude.unlink()
                    # Claude sees the shared entry first. Keep Copilot's conflict diagnostic.
                    shared = cwd / fallback
                    shared.write_bytes(path.read_bytes())
                    run("uninstall", "--yes", "--project", "--keep-guidance", expected=1)
                    assert url in path.read_text() and shared.read_bytes() == path.read_bytes()
                    shared.unlink()
                run("uninstall", "--yes", "--project", "--keep-guidance")
                assert json.loads(path.read_text()) == {"mcpServers": {"Other": {}}}

            # A modern Pi must never install or remove the shared adapter.
            pi = stub("pi")
            pi.write_text(
                '@echo off\nif "%~1"=="--version" echo 0.99.0\n'
                'if "%~1"=="install" echo install > "%HOME%\\changed"\n'
                'if "%~1"=="remove" echo remove > "%HOME%\\changed"\nexit /b 0\n'
                if os.name == "nt" else
                '#!/bin/sh\ncase "$1" in\n--version) echo 0.99.0;;\n'
                'install|remove) echo "$1" > "$HOME/changed";;\nesac\nexit 0\n'
            )
            for scope, path in [([], home / ".pi/agent/mcp.json"), (["--project"], cwd / ".pi/mcp.json")]:
                output = run("init", *scope, "--install-agents", "pi", "--remote", "--no-guidance")
                assert b"pi mcp login GitHits" in output, output
                assert json.loads(path.read_text())["mcpServers"]["GitHits"] == {"url": url, "exposure": "direct"}
                assert not (cwd / ".mcp.json").exists()
                run("uninstall", *scope, "--yes", "--keep-guidance")
                assert not path.exists() or url not in path.read_text()
                assert not (home / "changed").exists()
            pi.write_text(
                '@echo off\necho %* >> "%HOME%\\calls"\necho User packages:\necho   npm:pi-mcp-adapter\nexit /b 0\n'
                if os.name == "nt" else
                '#!/bin/sh\necho "$@" >> "$HOME/calls"\necho "User packages:"\necho "  npm:pi-mcp-adapter"\n'
            )
            unrelated = home / ".pi/agent/mcp.json"
            unrelated.write_text('{"mcpServers":{"Other":{"command":"other"}}}')
            before = unrelated.read_bytes()
            run("uninstall", "--yes", "--keep-guidance")
            assert unrelated.read_bytes() == before and not (home / "calls").exists()
    print("PASS init config locations, preservation, conflicts and cleanup")
