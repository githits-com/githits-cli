"""Cross-client checks for native MCP paths, overrides and uninstall without a CLI."""

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
from contextlib import contextmanager, nullcontext


@contextmanager
def slow_windows_shim(shim, argument):
    """Keep both pipes silent and hold a Windows file open until the child exits."""
    child = shim.with_suffix(".py")
    marker = shim.with_suffix(".running")
    child.write_text(
        "from pathlib import Path\n"
        "import time\n"
        "script = Path(__file__)\n"
        "with script.with_suffix('.running').open('w'):\n"
        "    for _ in range(200):\n"
        "        if not script.exists(): break\n"
        "        time.sleep(0.1)\n"
    )
    shim.write_text(
        f'@echo off\nif "%~1"=="{argument}" (cd /d "%SystemRoot%" & "{sys.executable}" -I "{child}")\n'
    )
    try:
        yield
        # Windows denies deletion while the child holds this file. Require
        # the child to have started and allow a short wait for termination.
        for attempt in range(20):
            try:
                marker.unlink()
                break
            except PermissionError:
                if attempt == 19:
                    raise AssertionError(f"{shim.name} child survived probe timeout")
                time.sleep(0.05)
    finally:
        child.unlink()
        # If cleanup regresses, let the fixture exit so a locked temp
        # directory does not mask the original assertion.
        if marker.exists():
            time.sleep(0.25)


def check_detached_helper(code, editor_ids):
    """A successful host may leave a background helper with independent pipes."""
    helper = code.with_suffix(".py")
    release = code.with_suffix(".release")
    done = code.with_suffix(".done")
    helper.write_text(
        "from pathlib import Path\n"
        "import time\n"
        "script = Path(__file__)\n"
        "for _ in range(200):\n"
        "    if not script.exists(): break\n"
        "    if script.with_suffix('.release').exists():\n"
        "        script.with_suffix('.done').touch()\n"
        "        break\n"
        "    time.sleep(0.1)\n"
    )
    launcher = code.with_suffix(".launcher.py")
    launcher.write_text(
        "from pathlib import Path\n"
        "from subprocess import DETACHED_PROCESS, DEVNULL, Popen\n"
        "import sys\n"
        "Popen([sys.executable, '-I', str(Path(__file__).with_name('code.py'))], "
        "creationflags=DETACHED_PROCESS, stdin=DEVNULL, stdout=DEVNULL, stderr=DEVNULL)\n"
        "print('Visual Studio Code 1.151.0')\n"
        "print('--user-data-dir <dir>')\n"
    )
    code.write_text(f'@echo off\n"{sys.executable}" -I "{launcher}"\n')
    try:
        assert editor_ids(timeout=13) == {"vscode"}
        release.touch()
        for _ in range(50):
            if done.exists():
                break
            time.sleep(0.1)
        assert done.exists(), "successful probe killed an independent helper"
    finally:
        helper.unlink()
        launcher.unlink()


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

            def run(*args, expected=0, timeout=30):
                result = subprocess.run([*cli, *args], env=env, cwd=cwd, stdin=subprocess.DEVNULL,
                                        capture_output=True, timeout=timeout)
                assert result.returncode == expected, (cli, args, result.stdout, result.stderr)
                return result.stdout

            app = home / "app" if os.name == "nt" else home / (
                "Library/Application Support" if sys.platform == "darwin" else ".config")
            zed = (app / "Zed" if os.name == "nt" else
                   home / (".config" if sys.platform == "darwin" else "xdg") / "zed")
            devin = (app if os.name == "nt" else home / ".config") / "devin"
            code_root = home / "xdg" if sys.platform == "linux" else app
            insiders = code_root / "Code - Insiders"
            for directory in (zed, devin, insiders, home / "copilot"):
                directory.mkdir(parents=True)
            (home / "copilot/config.json").write_text("{}")
            for name in ("kiro-cli", "cline", "opencode", "kilo"):
                stub(name)
            targets = "github-copilot-cli,devin,vscode-insiders,kiro,zed,cline,codex-cli"
            install = ["init", "--install-agents", targets, "--remote", "--no-guidance", "--json"]
            url = "https://mcp.githits.com"
            # Gemini's home override scopes skills, instructions and MCP together.
            gemini = stub("gemini")
            env["GEMINI_CLI_HOME"] = "../gemini-profile"
            profile = base / "gemini-profile"
            settings = profile / ".gemini/settings.json"
            settings.parent.mkdir(parents=True)
            settings.write_text(json.dumps({"mcpServers": {"githits": {"httpUrl": url}}}))
            instruction = settings.with_name("GEMINI.md")
            instruction.write_text("Personal notes\n")
            skill = profile / ".agents/skills/githits-mcp/SKILL.md"
            default = home / ".gemini/GEMINI.md"
            default.parent.mkdir(parents=True, exist_ok=True)
            default.write_text("Other profile\n")
            setup = ["init", "--install-agents", "gemini-cli", "--remote", "--json"]
            for status in ("success", "already_configured", "success"):
                guidance = json.loads(run(*setup))["guidance"]
                assert guidance["status"] == status, guidance
                assert {Path(change["path"]) for change in guidance["changes"]} == {instruction, skill}
                assert skill.is_file() and "Personal notes" in instruction.read_text()
                assert not (home / ".agents/skills/githits-mcp/SKILL.md").exists()
                assert default.read_text() == "Other profile\n"
                if status == "already_configured":
                    skill.unlink()
            settings.unlink()
            run("uninstall", "--yes")
            assert not skill.exists()
            assert instruction.read_text().strip() == "Personal notes"
            assert default.read_text() == "Other profile\n"
            del env["GEMINI_CLI_HOME"]
            gemini.unlink()
            codex = stub("codex")

            # A slow marketplace must not turn a missing direct entry into a
            # second GitHits connection. Keep both pipes open past the outer
            # deadline to catch Windows shims whose children stall CLI exit.
            if os.name != "nt":
                codex.write_text('#!/bin/sh\nif [ "$1" = plugin ]; then exec /bin/sleep 20; fi\n')
            with slow_windows_shim(codex, "plugin") if os.name == "nt" else nullcontext():
                slow = json.loads(run("init", "--install-agents", "codex-cli", "--remote", "--json",
                                      expected=1, timeout=13))
            failure = slow["outcomes"][0]
            assert failure["status"] == "failed" and failure["changes"] == [], slow
            assert "Codex plugin check timed out" in failure["message"], slow
            assert "--install-agents codex-cli" in failure["message"], slow
            assert slow["guidance"]["status"] == "skipped" and not slow["remoteAuth"], slow
            assert not (home / "codex/config.toml").exists() and not (home / "codex/AGENTS.md").exists()
            stub("codex")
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
            # Codex chooses the first nonblank user file, but the first existing
            # project file. Setup keeps the managed block in AGENTS.md for other hosts.
            setup = ["init", "--install-agents", "codex-cli", "--remote"]
            project_dir = cwd
            cwd = base / "override-project"
            cwd.mkdir()
            for directory, scope in [(toml.parent, []), (cwd, ["--project"])]:
                override = directory / "AGENTS.override.md"
                rules = directory / "AGENTS.md"
                override.write_bytes(b"private rules")
                assert b"AGENTS.override.md" not in run(*setup, *scope, "--no-guidance")
                for status in ("success", "already_configured"):
                    output = run(*setup, *scope, "--json")
                    data = json.loads(output)
                    assert data["guidance"]["status"] == status, data
                    assert sum("AGENTS.override.md" in line for line in data["instructions"]) == 1, data
                    assert b"private rules" not in output and "GitHits" in rules.read_text()
                assert b"AGENTS.override.md" in run(*setup, *scope)
                assert override.read_bytes() == b"private rules"
                override.write_bytes(b"  ")
                assert (b"AGENTS.override.md" in run(*setup, *scope)) == bool(scope)
                if scope:
                    run("uninstall", *scope, "--yes")
                    assert override.read_bytes() == b"  "
                override.unlink()
            cwd = project_dir
            codex.unlink()
            suffix = ".cmd" if os.name == "nt" else ""
            (binaries / ("cline" + suffix)).unlink()
            (binaries / ("opencode" + suffix)).unlink()
            opencode = home / "xdg/opencode/opencode.jsonc"
            opencode.parent.mkdir(parents=True, exist_ok=True)
            opencode.write_text('{"mcp":{"GitHits":{"type":"remote","url":"https://mcp.githits.com"}}}')
            legacy = []
            if os.name == "nt":
                legacy = [(app / "opencode/opencode.json", "mcp"),
                          (home / ".config/zed/settings.json", "context_servers")]
                for path, key in legacy:
                    path.parent.mkdir(parents=True, exist_ok=True)
                    path.write_text(json.dumps({key: {"GitHits": {}, "Keep": {}}}))
            run("uninstall", "--yes", "--keep-guidance")
            for path, key in legacy:
                assert json.loads(path.read_text()) == {key: {"Keep": {}}}, path
            assert not opencode.exists() or url not in opencode.read_text()
            stub("opencode")
            assert not toml.exists() or url not in toml.read_text()
            for path, _, _ in files:
                assert not path.exists() or url not in path.read_text(), path

            # Insiders uses the same personal instructions as stable VS Code.
            instructions = home / ".copilot/instructions/githits.instructions.md"
            run("init", "--install-agents", "vscode-insiders", "--remote")
            assert instructions.read_text().startswith("---\nname: GitHits")
            run("uninstall", "--yes")
            assert not instructions.exists() or "GitHits" not in instructions.read_text()

            # Cline's explicit file wins, then its data directory, then its home.
            cline_file = env["CLINE_MCP_SETTINGS_PATH"]
            env.update(CLINE_DIR="  ../profile  ", CLINE_DATA_DIR="../cline-data")
            cline_setup = ["init", "--install-agents", "cline", "--remote", "--no-guidance", "--json"]
            for key, path in [("CLINE_MCP_SETTINGS_PATH", Path(cline_file)),
                              ("CLINE_DATA_DIR", base / "cline-data/settings/cline_mcp_settings.json"),
                              ("CLINE_DIR", base / "profile/data/settings/cline_mcp_settings.json")]:
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text('{"mcpServers":{"Keep":{}}}')
                report = json.loads(run(*cline_setup))
                assert report["outcomes"][0]["name"] == "Cline CLI"
                instructions = " ".join(report["remoteAuth"][0]["instructions"])
                assert "cline mcp" in instructions and "Cline extension" in instructions, report
                assert url in path.read_text()
                assert json.loads(run(*cline_setup))["outcomes"][0]["status"] == "already_configured"
                run("uninstall", "--yes", "--keep-guidance")
                assert json.loads(path.read_text()) == {"mcpServers": {"Keep": {}}}
                env[key] = "   "
            assert not (home / ".cline").exists()
            env["CLINE_MCP_SETTINGS_PATH"] = cline_file

            # Reject an unrelated code binary, then discover the two editor builds
            # before either has created a settings directory.
            env["VSCODE_APPDATA"] = "../editors"
            code = stub("code")
            def editor_ids(timeout=30):
                rows = json.loads(run("init", "--detect-agents", "--remote", "--no-guidance", "--json",
                                      timeout=timeout))["agents"]
                return {row["id"] for row in rows if row["id"].startswith("vscode") and row["status"] != "not_detected"}

            assert not editor_ids()
            if os.name == "nt":
                with slow_windows_shim(code, "--help"):
                    assert not editor_ids(timeout=13)
                check_detached_helper(code, editor_ids)

            def editor_stub(binary, version, desktop=True):
                header = "@echo off" if os.name == "nt" else "#!/bin/sh"
                edition = " - Insiders" if version.endswith("-insider") else ""
                option = "--user-data-dir" if desktop else "--folder-uri"
                binary.write_text(f"{header}\necho Visual Studio Code{edition} {version}\necho {option}\n")

            # Even asking the Windows shim for help can install a server in WSL.
            if sys.platform == "linux":
                preview = stub("code-insiders")
                for launcher in (code, preview):
                    launcher.write_text("#!/bin/sh\necho called > \"$HOME/probed\"\n")
                for key in ("WSL_DISTRO_NAME", "WSL_INTEROP"):
                    env[key] = "present"
                    assert not editor_ids()
                    profile = base / "editors/Code"
                    profile.mkdir(parents=True)
                    assert editor_ids() == {"vscode"}
                    profile.rmdir()
                    assert not (home / "probed").exists()
                    del env[key]
                preview.unlink()

            # Remote launchers can have the same product and version as desktop.
            editor_stub(code, "1.151.0", desktop=False)
            assert not editor_ids()
            checkout_launcher = cwd / code.name
            editor_stub(checkout_launcher, "1.152.0-insider")
            checkout_launcher.chmod(0o755)
            editor_stub(code, "1.151.0")
            preview = stub("code-insiders")
            editor_stub(preview, "1.152.0-insider")
            assert editor_ids() == {"vscode", "vscode-insiders"}
            checkout_launcher.unlink()
            run("init", "--install-agents", "vscode,vscode-insiders", "--remote", "--no-guidance")
            code.unlink()
            preview.unlink()
            editor_files = [base / "editors" / product / "User/mcp.json" for product in ("Code", "Code - Insiders")]
            assert all(url in file.read_text() for file in editor_files)
            run("uninstall", "--yes", "--keep-guidance")
            assert all(not file.exists() or url not in file.read_text() for file in editor_files)
            # Portable user data is common to both products. The directory
            # alone cannot tell us which edition is installed.
            env["VSCODE_PORTABLE"] = str(home / "portable")
            portable = home / "portable/user-data/User/mcp.json"
            code = stub("code")
            editor_stub(code, "1.151.0")
            assert not editor_ids()
            assert not (home / "portable").exists()
            portable.parent.mkdir(parents=True)
            code.unlink()
            assert not editor_ids()
            code = stub("code")
            editor_stub(code, "1.152.0-insider")
            assert not editor_ids()
            editor_stub(code, "1.151.0")
            assert editor_ids() == {"vscode"}
            run("init", "--install-agents", "vscode", "--local", "--no-guidance")
            assert json.loads(portable.read_text())["servers"]["GitHits"]["type"] == "stdio"
            code.unlink()
            removed = run("uninstall", "--yes", "--keep-guidance")
            assert b"portable" in removed and b"mcp.json" in removed, removed
            assert not portable.exists() or "GitHits" not in portable.read_text()
            del env["VSCODE_PORTABLE"], env["VSCODE_APPDATA"]

            # User settings and instructions follow XDG. Keep unrelated guidance intact.
            default_rules = home / ".config/opencode/AGENTS.md"
            default_rules.parent.mkdir(parents=True, exist_ok=True)
            default_rules.write_text("default rules")
            xdg_rules = opencode.parent / "AGENTS.md"
            xdg_rules.write_text("xdg rules")
            kilo = home / "xdg/kilo/kilo.jsonc"
            run("init", "--install-agents", "opencode,kilo-code", "--remote")
            assert "githits" in xdg_rules.read_text().lower() and url in kilo.read_text()
            assert default_rules.read_text() == "default rules"
            run("uninstall", "--yes")
            assert xdg_rules.read_text().strip() == "xdg rules"
            assert not kilo.exists() or url not in kilo.read_text()

            # A custom OpenCode home overrides XDG without modifying other profiles.
            env["OPENCODE_CONFIG_DIR"] = str(home / "custom-opencode")
            opencode.write_text('{"mcp":{"GitHits":{"enabled":false}}}')
            inactive = opencode.read_bytes()
            env["KILO_CONFIG_DIR"] = str(home / "custom-kilo")
            custom_kilo = home / "custom-kilo/kilo.jsonc"
            run("init", "--install-agents", "opencode,kilo-code", "--remote")
            assert url in custom_kilo.read_text()
            active_rules = home / "custom-opencode/AGENTS.md"
            assert "githits" in active_rules.read_text().lower()
            assert "githits" not in xdg_rules.read_text().lower()
            active = home / "custom-opencode/opencode.json"
            assert url in active.read_text()
            alternate = active.with_suffix(".jsonc")
            alternate.write_text('{"mcp":{"Other":{}}}')
            run("init", "--install-agents", "opencode", "--remote", "--no-guidance")
            assert url not in alternate.read_text()
            alternate.write_text('{"mcp":{"Other":{},"GitHits":{"enabled":false}}}')
            run("init", "--install-agents", "opencode", "--remote", "--no-guidance", expected=1)
            removed = run("uninstall", "--yes")
            assert b"from 3 tools" not in removed, removed
            assert not active_rules.exists() or "githits" not in active_rules.read_text().lower()
            assert not custom_kilo.exists() or url not in custom_kilo.read_text()
            assert default_rules.read_text() == "default rules"
            del env["KILO_CONFIG_DIR"]
            assert not active.exists() or url not in active.read_text()
            assert json.loads(alternate.read_text()) == {"mcp": {"Other": {}}}
            assert opencode.read_bytes() == inactive
            del env["OPENCODE_CONFIG_DIR"]
            opencode.unlink()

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
                run(*setup, "--remote")
                assert installed == path.read_bytes() and other.read_text() == "{}"
                other.write_text(disabled)
                error = run(*setup, "--local", expected=1)
                assert b"configuration conflict" in error and installed == path.read_bytes(), error
                assert other.read_text() == disabled
                run("uninstall", "--yes", "--project", "--keep-guidance")
                assert "Other" in path.read_text() and url not in path.read_text()
                assert not other.exists() or "GitHits" not in other.read_text()

            # Conflicting files should not install fallback guidance.
            primary = cwd / "opencode.json"
            secondary = cwd / "opencode.jsonc"
            primary.write_text(json.dumps({"mcp": {"GitHits": {"type": "remote", "url": url}}}))
            secondary.write_bytes(primary.read_bytes())
            assert not (cwd / "AGENTS.md").exists()
            failure = run("init", "--project", "--install-agents", "opencode", "--json", expected=1)
            assert b"Skipped until the GitHits entry" in failure and b"before retrying" not in failure, failure
            assert not (cwd / "AGENTS.md").exists() and not (cwd / ".agents/skills").exists()
            detected = run("init", "--project", "--detect-agents")
            assert any(b"OpenCode" in line and b"conflict" in line for line in detected.splitlines()), detected
            primary.unlink()
            secondary.unlink()

            # An unreadable alternate must not block removal from a healthy file.
            broken = opencode.with_suffix(".json")
            for bad, good in ((broken, opencode), (opencode, broken)):
                bad.write_text("{")
                good.write_text('{"mcp":{"Other":{},"GitHits":{}}}')
                error = run("uninstall", "--yes", "--keep-guidance", expected=1)
                assert bad.name.encode() in error and bad.read_text() == "{", error
                assert json.loads(good.read_text()) == {"mcp": {"Other": {}}}
                bad.unlink()
                good.unlink()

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
                print("SKIP secondary config symlink (Windows privilege unavailable)")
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
            # A shared Copilot config must never block Claude, even without Copilot.
            shared = cwd / ".github/mcp.json"
            shared.parent.mkdir(exist_ok=True)
            checkout = cwd / ".mcp.json"
            foreign = '{"mcpServers":{"Other":{}}}'
            shared.write_text(foreign)
            claude = stub("claude")
            if os.name == "nt":
                # System lookup must work with a narrow PATH and ignore a
                # checkout-local script that shadows the system tool.
                fake = cwd / "where.cmd"
                fake.write_text('@echo off\necho called > "%HOME%\\called"\nexit /b 1\n')
                original_path = env["PATH"]
                env["PATH"] = str(binaries)
                rows = json.loads(run("init", "--project", "--remote", "--detect-agents",
                                      "--no-guidance", "--json"))["agents"]
                assert next(row for row in rows if row["id"] == "claude-code")["status"] == "needs_setup"
                assert not (home / "called").exists()
                env["PATH"] = original_path
                fake.unlink()

            def project(ids):
                return run("init", "--project", "--remote", "--install-agents", ids, "--no-guidance", "--json")

            notice = "Copilot CLI now reads .mcp.json instead of .github/mcp.json"
            assert notice in " ".join(json.loads(project("claude-code"))["instructions"])
            before = checkout.read_bytes()
            assert notice not in " ".join(json.loads(project("claude-code"))["instructions"])
            assert url.encode() in before and before == checkout.read_bytes() and shared.read_text() == foreign
            run("uninstall", "--yes", "--project", "--keep-guidance")
            assert not checkout.exists() or url not in checkout.read_text()
            checkout.unlink(missing_ok=True)
            hosted = json.dumps({"mcpServers": {"GitHits": {"type": "http", "url": url}}})
            for key in ("GitHits", "githits"):
                shared.write_text(hosted.replace("GitHits", key))
                before = shared.read_bytes()
                for flags in ([], ["--local"]):
                    run("init", "--project", "--install-agents", "claude-code", "--no-guidance", *flags)
                    assert (url in checkout.read_text()) == (not flags)
                    assert shared.read_bytes() == before
                    checkout.unlink()
            shared.write_text(foreign)
            stub("copilot")
            # Copilot CLI uses just one config per folder. Do not mask existing servers.
            project("github-copilot-cli")
            assert not checkout.exists() and url in shared.read_text()
            assert "Other" in json.loads(shared.read_text())["mcpServers"]
            shared.write_text(hosted)
            for original in ("{}", foreign):
                checkout.write_text(original)
                detected = json.loads(run("init", "--project", "--remote", "--detect-agents", "--json"))
                row = next(item for item in detected["agents"] if item["id"] == "github-copilot-cli")
                assert row["status"] == "needs_setup", row
                result = json.loads(project("github-copilot-cli"))
                assert result["outcomes"][0]["status"] == "success", result
                assert url in checkout.read_text() and shared.read_text() == hosted
                checkout.unlink()
            shared.write_text(foreign)
            output = run("init", "--project", "--remote", "--install-agents", "claude-code,github-copilot-cli", "--no-guidance")
            assert notice in " ".join(output.decode().split()), output
            assert url in checkout.read_text() and shared.read_text() == foreign
            run("uninstall", "--yes", "--project", "--keep-guidance")
            checkout.unlink(missing_ok=True)
            shared.write_text('{"mcpServers":{"GitHits":{"command":"npx","args":["-y","githits@latest","mcp","start"]}}}')
            before = shared.read_bytes()
            for ids in ("claude-code,github-copilot-cli", "github-copilot-cli,claude-code"):
                result = json.loads(project(ids))
                for field in ("outcomes", "remoteAuth"):
                    assert [row["id"] for row in result[field]] == ids.split(","), result
                assert url in checkout.read_text() and shared.read_bytes() == before
                checkout.unlink()
            for key in ("GitHits", "githits"):
                for ids in ("claude-code,github-copilot-cli", "github-copilot-cli,claude-code"):
                    shared.write_text(json.dumps({"mcpServers": {key: {"type": "http", "url": url}}}))
                    before = shared.read_bytes()
                    run("init", "--project", "--install-agents", ids, "--no-guidance", "--json")
                    assert url in checkout.read_text() and url in shared.read_text()
                    assert shared.read_bytes() == before
                    checkout.unlink()
            # A checkout entry supersedes the shared file and its diagnostics.
            http = {"type": "http", "url": url}
            for body, flags in (
                (json.dumps({"mcpServers": {"GitHits": {**http, "disabled": True}}}), ["--remote"]),
                (json.dumps({"mcpServers": {"GitHits": http, "githits": http}}), []),
                ("{", ["--remote"]),
            ):
                shared.write_text(body)
                before = shared.read_bytes()
                args = ["init", "--project", "--no-guidance", "--json", *flags, "--install-agents"]
                failed = json.loads(run(*args, "github-copilot-cli", expected=1))
                assert ".github" in failed["outcomes"][0]["message"], failed
                assert not checkout.exists() and shared.read_bytes() == before
                for ids in ("claude-code,github-copilot-cli", "github-copilot-cli,claude-code"):
                    result = json.loads(run(*args, ids))
                    outcomes = {o["id"]: o for o in result["outcomes"]}
                    assert list(outcomes) == ids.split(","), result
                    assert outcomes["github-copilot-cli"]["status"] == "already_configured", result
                    assert outcomes["github-copilot-cli"]["changes"][0]["change"] == "unchanged", result
                    assert "GitHits" in json.loads(checkout.read_text())["mcpServers"]
                    assert shared.read_bytes() == before
                    checkout.unlink()
            shared.write_text(foreign)
            claude.unlink()
            run("uninstall", "--yes", "--project", "--keep-guidance")

            # Independent layers can coexist. Reuse a single existing entry,
            # honor the host's precedence and remove GitHits from both files.
            for agent, upper, lower, entry in [
                ("github-copilot-cli", checkout, shared, {"type": "http", "url": url}),
                ("devin", cwd / ".devin/mcp_config.local.json", cwd / ".devin/mcp_config.json",
                 {"transport": "http", "url": url}),
            ]:
                upper.parent.mkdir(exist_ok=True)
                upper.write_text(foreign)
                lower.write_text(foreign)
                run("uninstall", "--yes", "--project", "--keep-guidance")
                assert upper.read_text() == lower.read_text() == foreign
                project(agent)
                assert url in upper.read_text() and lower.read_text() == foreign
                upper.write_text(foreign)
                lower.write_text(json.dumps({"mcpServers": {"GitHits": entry, "Other": {}}}))
                before = lower.read_bytes()
                project(agent)
                assert lower.read_bytes() == before
                if agent == "github-copilot-cli":
                    assert url in upper.read_text() and "Other" in upper.read_text()
                else:
                    assert upper.read_text() == foreign
                upper.write_text(json.dumps({"mcpServers": {"GitHits": entry, "Other": {}}}))
                run("init", "--project", "--local", "--install-agents", agent, "--no-guidance")
                assert url not in upper.read_text() and lower.read_bytes() == before
                run("uninstall", "--yes", "--project", "--keep-guidance")
                for path in (upper, lower):
                    assert json.loads(path.read_text()) == json.loads(foreign)
                    path.unlink()

                # A dangling link only blocks setup while its layer is active.
                try:
                    lower.symlink_to(cwd / "missing-config.json")
                except OSError as error:
                    if getattr(error, "winerror", None) != 1314:
                        raise
                    print(f"SKIP {agent} layer symlink (Windows privilege unavailable)")
                else:
                    run("init", "--project", "--remote", "--install-agents", agent, "--no-guidance", expected=1)
                    assert not upper.exists() and lower.is_symlink()
                    upper.write_text(json.dumps({"mcpServers": {"GitHits": entry}}))
                    before = upper.read_bytes()
                    project(agent)
                    assert upper.read_bytes() == before and lower.is_symlink() and not lower.exists()
                    lower.unlink()
                    upper.unlink()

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

            # An installed Pi adapter is also a checkout writer.
            shared.write_text("{")
            result = json.loads(project("github-copilot-cli,pi"))
            assert result["outcomes"][0]["status"] == "already_configured", result
            assert shared.read_text() == "{" and url in checkout.read_text()
            calls = (home / "calls").read_text().splitlines()
            assert {line.strip().strip('"') for line in calls} == {"list"}, calls
    print("PASS init config locations, preservation, conflicts and cleanup")
