"""Compare the built TypeScript CLI and native setup in isolated agent homes."""

from copy import deepcopy
from datetime import datetime, timedelta, timezone
import errno
import json
import os
import signal
import subprocess
import sys
import tempfile
import threading
from contextlib import ExitStack
from pathlib import Path

_PI = json.loads((Path(__file__).resolve().parents[1] / "crates/githits/data/init-hosts.json").read_text())["piAdapter"]
PI_ADAPTER_INSTALL = f"{_PI['package']}@{_PI['version']}"

from parallel_cases import each_case, run_groups


def exchange(writer, reader, tty_input):
    def send(method, params, request_id=None):
        message = {"jsonrpc": "2.0", "method": method, "params": params}
        if request_id is not None:
            message["id"] = request_id
        writer.write(json.dumps(message).encode() + b"\n")
        writer.flush()
        if request_id is not None:
            response = json.loads(reader.readline())
            assert response["id"] == request_id and "result" in response, method
            return response["result"]

    hello = send("initialize", {
        "protocolVersion": "2025-11-25",
        "clientInfo": {"name": "setup-test", "version": "1"},
        "capabilities": {},
    }, 1)
    assert hello["protocolVersion"] == "2025-11-25"
    send("notifications/initialized", {})
    catalog = send("tools/list", {}, 2)
    assert any(tool["name"] == "quick_start" for tool in catalog["tools"])
    if tty_input:
        writer.write(b"\x04")  # EOF in canonical terminal mode
        writer.flush()
    else:
        writer.close()
    return hello, catalog


def terminal(stack):
    import pty
    import termios

    master, slave = pty.openpty()
    slave = stack.enter_context(os.fdopen(slave, "r+b", buffering=0))
    stream = stack.enter_context(os.fdopen(master, "r+b", buffering=0))
    mode = termios.tcgetattr(slave)
    mode[3] &= ~termios.ECHO
    termios.tcsetattr(slave, termios.TCSANOW, mode)
    termios.tcsetwinsize(slave, (24, 48))
    return stream, slave


def drain(stream):
    chunks = []
    try:
        while chunk := stream.read(4096):
            chunks.append(chunk)
    except OSError as error:
        # Linux PTY masters signal EOF with EIO when the slave closes.
        if error.errno != errno.EIO:
            raise
    return b"".join(chunks).replace(b"\r\n", b"\n")


def run(cli, args, tty_in, tty_out, color=False):
    with tempfile.TemporaryDirectory() as root, ExitStack() as stack:
        home = Path(root) / "home"
        project = Path(root) / "project"
        home.mkdir()
        project.mkdir()
        env = {
            "HOME": str(home), "USERPROFILE": str(home), "PATH": root,
            "APPDATA": str(home), "LOCALAPPDATA": str(home),
            "XDG_CONFIG_HOME": str(home), "GITHITS_AUTH_STORAGE": "file",
            # Ephemeral invocation disables required and advisory npm checks.
            "npm_lifecycle_event": "npx", "TERM": "xterm",
        }
        if os.name == "nt":
            env["SystemRoot"] = os.environ["SystemRoot"]
        if not color:
            env["NO_COLOR"] = "1"
        master, slave = terminal(stack) if tty_in or tty_out else (None, None)
        with subprocess.Popen(
            [*cli, *args], cwd=project, env=env,
            stdin=slave if tty_in else subprocess.PIPE,
            stdout=slave if tty_out else subprocess.PIPE,
            stderr=subprocess.PIPE,
        ) as child:
            if slave:
                slave.close()
            show_help = tty_in and tty_out and args == ["mcp"]
            timer = threading.Timer(15, child.kill)
            timer.start()
            try:
                if show_help:
                    output = drain(master)
                    assert output.startswith(b"MCP Server Setup\n")
                else:
                    output = exchange(master if tty_in else child.stdin,
                                      master if tty_out else child.stdout, tty_in)
                assert child.wait() == 0
                assert child.stderr.read() == b""
                if not show_help:
                    assert drain(master if tty_out else child.stdout) == b""
            finally:
                timer.cancel()
                if child.poll() is None:
                    child.kill()
        for directory in (home, project):
            assert not list(directory.iterdir()), (cli, list(directory.rglob("*")))
        return output


def discovery(control):
    # Explicit start already differs in version, tool order and search offset
    # bound. Compare everything else across hosts and full responses within each.
    hello, catalog = deepcopy(control)
    del hello["serverInfo"]["version"]
    catalog["tools"].sort(key=lambda tool: tool["name"])
    search = next(tool for tool in catalog["tools"] if tool["name"] == "search")
    del search["inputSchema"]["properties"]["offset"]["maximum"]
    return hello, catalog


def cancel_prompt(cli, args, prompts, expected, status=0, telemetry=False):
    import select

    with tempfile.TemporaryDirectory() as root, ExitStack() as stack:
        home = Path(root)
        agent = home / (".codeium/windsurf" if "--local" in args else ".cursor")
        agent.mkdir(parents=True)
        cwd = home / "project" if "--project" in args else home
        config = cwd / ".mcp.json"
        original = '{"mcpServers":{"GitHits":{"command":"npx","args":["-y","githits@latest","mcp","start"]}}}'
        if "--project" in args:
            cwd.mkdir()
            config.write_text(original)
        env = {
            "HOME": root, "PATH": root, "XDG_CONFIG_HOME": root,
            "GITHITS_AUTH_STORAGE": "file", "npm_lifecycle_event": "npx",
            "GITHITS_ACCOUNTS_URL": "http://127.0.0.1:1",
            "GITHITS_MCP_URL": "http://127.0.0.1:1", "NO_COLOR": "1", "TERM": "xterm",
        }
        if telemetry:
            env["GITHITS_TELEMETRY"] = "1"
        master, slave = terminal(stack)
        with subprocess.Popen([*cli, *args], cwd=cwd, env=env, stdin=slave,
                              stdout=slave, stderr=subprocess.PIPE) as child:
            slave.close()
            try:
                output = b""
                for prompt, answer in [*prompts, (expected, None)]:
                    while prompt not in (output if answer is not None else b" ".join(output.split())):
                        assert select.select([master], [], [], 10)[0], prompt
                        chunk = master.read(4096)
                        assert chunk, prompt
                        output += chunk
                    if answer is not None:
                        master.write(answer)
                assert child.wait(timeout=10) == status, args
                stderr = child.stderr.read()
                if telemetry:
                    assert stderr.startswith(b"[githits telemetry]\nexit: 130\n")
                else:
                    assert not stderr, args
                assert not list(agent.iterdir()), args
                if "--project" in args:
                    assert config.read_text() == original
            finally:
                if child.poll() is None:
                    child.kill()


def doctor(cli):
    import termios

    with tempfile.TemporaryDirectory() as root:
        env = {
            "HOME": root, "XDG_CONFIG_HOME": root, "PATH": root,
            "npm_lifecycle_event": "npx", "NO_COLOR": "1",
            "GITHITS_AUTH_STORAGE": "keychain",
        }
        directory = Path(root) / "githits" / "auth"
        directory.mkdir(parents=True)
        url = "https://mcp.githits.com"
        when = "2026-01-02T03:04:05.000Z"

        def write(name, key, record):
            (directory / name).write_text(json.dumps({"version": 1, key: {url: record}}))

        invalid = {**env, "GITHITS_ACCOUNTS_URL": "https://accounts.example.test?query"}
        def render(environment, width):
            with ExitStack() as stack:
                master, slave = terminal(stack)
                termios.tcsetwinsize(slave, (24, width))
                with subprocess.Popen([*cli, "doctor"], env=environment, stdout=slave) as child:
                    slave.close()
                    text = drain(master).decode()
                    assert child.wait() == 0
                    return text

        for width in (22, 80):
            services = render(invalid, width).split("Services:\n")[1].split("Config:")[0]
            assert "GITHITS_ACCOUNTS_URL:" in services, services
            assert "remove the user name, password, query and fragment." in " ".join(services.split())
            accounts = services.split("  Accounts URL:", 1)[1].split("  Code navigation", 1)[0]
            assert all(len(line) <= width for line in ("  Accounts URL:" + accounts).splitlines())

        if len(cli) == 1:  # Native login rejects user names before discovery.
            login_env = {**env, "GITHITS_AUTH_STORAGE": "file", "GITHITS_MCP_URL": "https://fixture@example.test"}
            with ExitStack() as stack:
                master, slave = terminal(stack)
                termios.tcsetwinsize(slave, (24, 80))
                with subprocess.Popen([*cli, "login", "--no-browser"], env=login_env,
                                      stderr=slave, stdout=subprocess.DEVNULL) as child:
                    slave.close()
                    lines = drain(master).decode().splitlines()
                    assert child.wait() == 1
            assert "remove the user name and password." in " ".join(lines)
            assert all(len(line) <= 80 for line in lines), lines

        def recommendations():
            report = json.loads(subprocess.check_output([*cli, "doctor", "--json"], env=env))
            assert report["auth"]["files"][0]["token"]["status"] == "present"
            return report["recommendations"]

        write("auth.json", "tokens", {"accessToken": "fixture", "refreshToken": "fixture",
                                     "createdAt": when, "expiresAt": None})
        write("diagnostics.json", "events", {"at": when, "reason": "terminal_invalid_refresh_token"})
        advice = recommendations()
        for width in (24, 32, 48, 120):
            lines = render(env, width).split("Recommendations:\n")[1].splitlines()
            assert all(len(line) <= width for line in lines), lines
            assert any("`githits doctor --json`" in line for line in lines)
            assert all(line.startswith("    ") or line.startswith("  XDG_CONFIG_HOME") or
                       line.startswith("  GitHits rejected") or line.lstrip().startswith("`") for line in lines), lines
            if width >= 48:
                assert sum(not line.startswith("    ") for line in lines) == len(advice)
                assert " ".join(line.strip() for line in lines) == " ".join(advice)
            else:
                assert "".join("".join(lines).split()) == "".join("".join(advice).split())
            assert all("\n" not in item for item in advice)

        assert any("GitHits rejected your saved sign-in." in line and "githits login" in line for line in advice)
        env["GITHITS_AUTH_STORAGE"] = "file"
        assert not any("githits login" in line for line in recommendations())
        env["GITHITS_AUTH_STORAGE"] = "keychain"
        write("metadata.json", "sessions", {"createdAt": when, "expiresAt": None,
                                          "updatedAt": "2026-01-03T03:04:05.000Z"})
        assert not any("githits login" in line for line in recommendations())


def stub_pi_project(binaries):
    for name in ("pi", "claude"):
        path = binaries / name
        path.write_text("""#!/bin/sh
if [ "$1" = install ]; then echo "$@" >> "$HOME/installed"; fi
if [ "$1" = list ] && [ -f "$HOME/installed" ]; then printf 'User packages:\\n  npm:pi-mcp-adapter\\n'; fi
exit 0
""")
        path.chmod(0o755)


def compare_init(commands):
    """Compare exact bytes and exit codes, including rejection before discovery."""
    from hashlib import sha256
    import difflib
    import shutil
    with tempfile.TemporaryDirectory() as root:
        base = Path(root).resolve()
        home, project, binaries = (base / key for key in ("home", "project", "bin"))
        for directory in (home, project, binaries):
            directory.mkdir()
        env = {
            "HOME": str(home), "USERPROFILE": str(home), "PATH": str(binaries),
            "APPDATA": str(home), "LOCALAPPDATA": str(home), "NO_COLOR": "1",
            "XDG_CONFIG_HOME": str(home), "GITHITS_AUTH_STORAGE": "file",
            "npm_lifecycle_event": "npx", "TERM": "xterm",
            "TMP": root, "TEMP": root, "TMPDIR": root,
        }
        if os.name == "nt":
            env["SystemRoot"] = os.environ["SystemRoot"]
            env["PATHEXT"] = ".EXE;.CMD"
            env["PATH"] += os.pathsep + str(Path(env["SystemRoot"]) / "System32")
        else:
            (binaries / "which").symlink_to("/usr/bin/which")

        def stub(name):
            path = binaries / (name + ".cmd" if os.name == "nt" else name)
            path.write_bytes(b"@echo ok\r\n" if os.name == "nt" else b"#!/bin/sh\necho ok\n")
            path.chmod(0o755)

        def write(path, content):
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(content.encode())

        def snapshot():
            return {p.relative_to(base): p.read_bytes() if p.is_file() else None
                    for p in base.rglob("*") if not p.is_symlink()}

        count = 0

        def compare(flags, tty=False, prefix=()):
            nonlocal count
            before = snapshot()
            outcomes = []
            for cli in commands:
                with ExitStack() as stack:
                    master, slave = terminal(stack) if tty else (None, None)
                    with subprocess.Popen([*cli, *prefix, "init", *flags.split()], env=env, cwd=project,
                                          stdin=subprocess.DEVNULL, stdout=slave or subprocess.PIPE,
                                          stderr=subprocess.PIPE) as child:
                        if slave:
                            slave.close()
                        out = drain(master) if master else None
                        stdout, stderr = child.communicate(timeout=20)
                        outcomes.append((child.returncode, out if master else stdout, stderr))
                assert snapshot() == before, (cli, flags, "setup detection mutated files")
            expected, actual = outcomes
            if expected != actual:
                diff = "".join("".join(difflib.unified_diff(a.decode().splitlines(True),
                                                           b.decode().splitlines(True), n=1))
                               for a, b in zip(expected[1:], actual[1:]))
                raise AssertionError((flags, tty, expected[0], actual[0], diff[:1200]))
            count += 1
            return actual[1]

        def detect(flags=""):
            compare("--detect-agents " + flags)
            return json.loads(compare("--detect-agents --json " + flags))

        before_version = snapshot()
        for cli in commands:
            # Native root --version includes the binary name. Both clients
            # print just the version when invoked through setup or removal.
            version = subprocess.check_output([*cli, "--version"], env=env, cwd=project).strip().removeprefix(b"githits ")
            for command in ("init", "init uninstall", "uninstall"):
                for flags in ("--version", "-V", "-Vy", "-Vh", "--bad -V", "--yes --version", "--port --version"):
                    args = [*cli, *command.split(), *flags.split()]
                    assert subprocess.check_output(args, env=env, cwd=project).strip() == version, args
                    assert snapshot() == before_version, args
            for command in ("init uninstall", "uninstall"):
                help_text = subprocess.check_output([*cli, *command.split(), "extra", "--help"], env=env, cwd=project)
                assert b"--keep-guidance" in help_text and b"diagnostic" not in help_text
        for flags in ("-- --version", "-- --local --json", "uninstall -- --json", "--install-agents --json bad more"):
            compare(flags)

        for flags in ("", "--project --local --no-guidance", "--yes", "-y --remote --project",
                      "--json", "--remote --local --json", "--yes --detect-agents",
                      "--detect-agents --install-agents cursor --json", "--install-agents",
                      "--detect-agents --port x --json", "--bad --json", "bad",
                      "--project uninstal --yes", "bad --detect-agents --json", "bad --json", "bad extra --json", "--detect-agents --remot", "--detect-agents --remote=1 --json",
                      "--detect-agents --foo=bar", "--detect-agents --port --json",
                      "--bad -- --json", "--bad --port", "--bad --json --port",
                      "--detect-agents --bad --install-agents", "--verison", "-yxz",
                      "--json --json --bad", "--bad --port x", "--bad --port=x",
                      "--bad --install-agents --port x", "--bad -- --port x",
                      "--bad --install-agents --port", "--bad --port --install-agents",
                      "--bad --port 4 --port x", "--bad --port x --install-agents",
                      "--detect-agents --json --no-browser --skip-login --port 3030"):
            compare(flags)
        detect()
        detect("--project --remote")
        if os.name != "nt":
            compare("", tty=True)
        app = home if os.name == "nt" else (home / "Library/Application Support"
                                            if sys.platform == "darwin" else home / ".config")
        cursor = home / ".cursor/mcp.json"
        write(cursor, '{"mcpServers":{"GitHits":{"url":"https://mcp.githits.com"}}}')
        for tty in ([False] if os.name == "nt" else [False, True]):
            unchanged = compare("--install-agents cursor --no-guidance", tty=tty)
            assert b"No MCP changes were needed" in unchanged
            assert b"Grok Build (Cursor)" in unchanged and b"/mcps" in unchanged, unchanged
            assert b"grok inspect" in unchanged, unchanged
            assert b"agent mcp login GitHits" in unchanged, unchanged
        write(cursor, '{"mcpServers":{"GitHits":{"disabled":true}}}')
        detect()
        detect("--no-guidance")
        cursor.write_bytes(b'{"keep":"\xff"}')
        detect("--remote")
        if os.name != "nt":
            cursor.unlink()
            for target in ("../dotfiles/cursor.json", "./shared.json"):
                cursor.symlink_to(target)
                detect("--remote")
                cursor.unlink()
            folder = home / ".cline/data"
            folder.parent.mkdir()
            folder.symlink_to("../dotfiles/cline")
            detect()
            folder.unlink()
            folder.parent.rmdir()
        write(cursor, "{invalid")
        detect("--remote")
        write(project / ".cursor/mcp.json", "{invalid")
        detect("--project")
        cursor.unlink()
        cursor.parent.rmdir()
        desktop = app / "Claude/claude_desktop_config.json"
        write(desktop, '{"mcpServers":{"GitHits":{"disabled":true}}}')
        detect()
        detect("--project")
        cursor.parent.mkdir()
        detect("--project")
        write(cursor, "{invalid")
        detect()
        write(cursor, '{"mcpServers":{"GitHits":{"url":"https://mcp.githits.com"}}}')
        detect("--no-guidance")
        detect("--remote")
        skills = home / ".agents/skills"
        shutil.copytree("skills", skills)
        skill = skills / "githits-mcp/SKILL.md"
        source = skill.read_bytes()
        newline = b"\r\n" if source.startswith(b"---\r\n") else b"\n"
        delimiter = newline + b"---" + newline
        header, body = source.split(delimiter, 1)
        marker = f"<!-- githits-managed-skill v1 version=0.1.0 sha256={sha256(source).hexdigest()} -->"
        skill.write_bytes(header + delimiter + marker.encode() + newline + body)
        detect("--remote")
        detect()
        (skills / "githits-code/references/code-and-docs.md").unlink()
        detect("--local")
        detect("--no-guidance --guidance")
        for name in ("claude", "pi", "qchat", "gemini"):
            stub(name)
        (home / ".junie").mkdir()
        (home / ".cline").mkdir()
        write(home / ".cline/skills/githits-mcp/SKILL.md", "old")
        claude = home / ".claude.json"
        write(claude, '\ufeff{// user\n"mcpServers":{"githits":{"type":"http","url":"https://mcp.githits.com"},}}')
        detect()
        gemini = home / ".gemini/settings.json"
        write(claude, '// user settings\n{"mcpServers":{"GitHits":{"type":"http","url":"https://mcp.githits.com"},}}')
        write(gemini, '{"mcpServers":{"GITHITS":{"httpUrl":"https://mcp.githits.com"}}}')
        result = detect("--no-guidance")
        for agent_id in ("claude-code", "gemini-cli"):
            entry = next(agent for agent in result["agents"] if agent["id"] == agent_id)
            assert entry["status"] == "needs_setup" and entry["setupProfile"] == "remote", entry
        gemini.unlink()
        write(claude, '{"mcpServers":{"githits":{"enabled":false}}}')
        detect("--local")
        write(claude, '{"mcpServers":{"githits":{"disabled":true}}}')
        detect("--remote")
        shared = project / ".mcp.json"
        write(shared, '{"mcpServers":{"GitHits":{"type":"http","url":"https://mcp.githits.com"}}}')
        result = detect("--project --no-guidance")
        entry = next(agent for agent in result["agents"] if agent["id"] == "pi")
        assert entry["status"] == "needs_setup" and entry["setupProfile"] == "remote", entry
        write(shared, '{"mcpServers":{"githits":{"type":"http","url":"https://mcp.githits.com"}}}')
        result = detect("--project --no-guidance")
        for agent_id in ("pi", "claude-code"):
            entry = next(agent for agent in result["agents"] if agent["id"] == agent_id)
            assert entry["status"] == "needs_setup" and entry["setupProfile"] == "remote", entry
        # Parsed JSON hides duplicate members with identical spelling.
        write(shared, '{"mcpServers":{"githits":{"command":"custom"},"githits":{"type":"http","url":"https://mcp.githits.com"}}}')
        result = detect("--project --no-guidance")
        for agent_id in ("pi", "claude-code"):
            entry = next(agent for agent in result["agents"] if agent["id"] == agent_id)
            assert entry["status"] == "probe_failed" and "lists `githits` twice" in entry["reason"], entry
            assert "Remove one GitHits entry, then run detection again." in entry["reason"]
            assert agent_id not in result["actionableIds"]
        shared.unlink()
        # A failed settings read omits one scope from an otherwise successful list.
        pi = binaries / ("pi.cmd" if os.name == "nt" else "pi")
        warning = "Warning (package command, global settings): failed to read"
        for package in ("npm:other", "npm:pi-mcp-adapter"):
            lines = ["echo Project packages:", f"echo   {package}"]
            if os.name == "nt":
                body = "\r\n".join(["@echo off", *lines, f"echo {warning} 1>&2", ""])
            else:
                body = "\n".join(["#!/bin/sh", *lines, f"echo '{warning}' >&2", ""])
            write(pi, body)
            result = detect()
            entry = next(agent for agent in result["agents"] if agent["id"] == "pi")
            assert entry["status"] == "probe_failed" and "pi list" in entry["reason"], entry
            assert "pi" not in result["actionableIds"]
            project_result = detect("--project")
            project_entry = next(agent for agent in project_result["agents"] if agent["id"] == "pi")
            expected = "probe_failed" if package == "npm:other" else "needs_setup"
            assert project_entry["status"] == expected, project_entry
        stub("pi")
        write(home / ".claude.json", '{"mcpServers":{"githits":{"type":"http","url":"https://mcp.githits.com"}}}')
        (home / ".claude/skills").mkdir(parents=True)
        shutil.copytree(skill.parent, home / ".claude/skills/githits-mcp")
        data = json.loads(Path("crates/githits/data/init-guidance.json").read_text())
        write(home / ".claude/CLAUDE.md", "\n".join(("user text", data["marker"], data["block"], data["marker"], "")))
        detect()
        write(cursor, "{invalid")
        detect("--remote")
        detect("--no-guidance")
        instructions = home / ".claude/CLAUDE.md"
        original = instructions.read_bytes()
        instructions.write_bytes(b"\xef\xbb\xbf" + original)
        detect("--remote")
        instructions.write_bytes(original.replace(b"\n", b"\r\n"))
        detect("--remote")
        # An older installer could append a complete pair after an orphan.
        instructions.write_bytes((data["marker"] + "\nUser text\n").encode() + original)
        detect("--remote")
        instructions.write_bytes(b"caf\xe9\n" + original)
        detect("--remote")
        detect("--project --remote")
        detect("--project --local --no-guidance")
        if os.name != "nt":
            compare("--detect-agents", tty=True)
            del env["NO_COLOR"]
            compare("--detect-agents --no-color", tty=True)
            compare("--detect-agents", tty=True, prefix=("--no-color",))
            compare("--detect-agents", tty=True)
            compare("", tty=True)
        stub("codex")
        write(home / ".claude.json", '{"private":"never-log-this"}')
        write(home / ".pi/agent/mcp.json", '{"private":"never-log-this","mcpServers":{"GitHits":{"url":"https://mcp.githits.com","lifecycle":"eager","directTools":true}}}')
        for cli in commands:
            result = subprocess.run([*cli, "init", "--detect-agents", "--json"], cwd=project,
                                    env={**env, "GITHITS_INIT_TRACE": "1"}, capture_output=True,
                                    check=True, timeout=20)
            assert json.loads(result.stdout)["mode"] == "detect-agents"
            for event in (b"scan:start scope=user", b"agent:start agent=codex-cli",
                          b"probe:start agent=codex-cli phase=check", b"exitCode=0",
                          b"agent:end agent=codex-cli status=probe_failed", b"scan:end elapsedMs="):
                assert event in result.stderr, event
            assert b"never-log-this" not in result.stderr + result.stdout
            assert result.stderr.count(b"probe:start agent=pi phase=check path=") == 2
            checks = [line for line in result.stderr.splitlines() if b"probe:end agent=pi phase=check" in line]
            for status in (b"non_canonical", b"configured"):
                assert any(b"result=" + status in line for line in checks), status
        print(f"PASS native init comparisons ({count} cases)")


def compare_install(commands):
    """Run each side from its own empty agent home, including repeated calls."""
    import difflib

    def run_install(cli, ids, flags, scenario, structured, now):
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
            if scenario != "empty":
                for rel in (".cursor", ".cline/data/settings", ".kiro"):
                    (home / rel).mkdir(parents=True)
            selected = cwd if "--project" in flags else home
            if scenario == "manual":
                for rel in ("Claude", "Library/Application Support/Claude", ".config/Claude"):
                    (home / rel).mkdir(parents=True)
            if scenario == "unchanged-cursor":
                (home / ".cursor/mcp.json").write_text('{"mcpServers":{"GitHits":{"url":"https://mcp.githits.com"}}}')
                if "kiro" in ids:
                    (home / ".kiro/settings").mkdir()
                    (home / ".kiro/settings/mcp.json").write_text("{")
            if scenario in ("blocked", "unchanged-cursor"):
                (home / ".cline/data/settings/cline_mcp_settings.json").write_text("{")
            if scenario == "yaml-location":
                (home / ".hermes").mkdir()
                (home / ".hermes/config.yaml").write_text("value: [bad\nother: private-sentinel")
            if scenario == "disabled":
                (home / ".cline/data/settings/cline_mcp_settings.json").write_text(
                    '{"mcpServers":{"GitHits":{"disabled":true,"command":"custom"}}}')
            if scenario == "guidance":
                (selected / "AGENTS.md").write_bytes(b"Keep this\n")
            if scenario in ("pi-warning", "pi-recheck"):
                path = binaries / "pi"
                path.write_text("""#!/bin/sh
if [ "$1" = --version ]; then echo 0.98.0; exit 0; fi
if [ "$1" != list ]; then echo unexpected > "$HOME/installed"; exit 1; fi
if [ -f "$HOME/listed" ]; then
    echo 'Warning (package command, global settings): read failed' >&2
fi
echo 'Project packages:'
echo '  npm:other'
echo checked > "$HOME/listed"
""")
                path.chmod(0o755)
                if scenario == "pi-warning":
                    (home / "listed").touch()
            if scenario == "pi-native":
                stub = binaries / "pi"
                stub.write_text("""#!/bin/sh
if [ "$1" = --version ]; then echo 0.99.0; fi
if [ "$1" = install ]; then echo unexpected > "$HOME/installed"; fi
exit 0
""")
                stub.chmod(0o755)
                if selected == home:
                    # Hosted entry left by an earlier adapter setup.
                    config = home / ".pi/agent/mcp.json"
                    config.parent.mkdir(parents=True)
                    config.write_text('{"mcpServers":{"other":{},"GitHits":{"url":"https://mcp.githits.com","lifecycle":"eager","directTools":true}}}')
            if scenario in ("pi-file", "pi-late-file", "pi-late-encoding"):
                config = home / ".pi/agent/mcp.json"
                config.parent.mkdir(parents=True)
                if scenario == "pi-file":
                    config.write_text("{private-sentinel")
                stub = binaries / "pi"
                stub.write_text("""#!/bin/sh
if [ "$1" = install ]; then echo '{private-sentinel' > "$HOME/.pi/agent/mcp.json"; fi
exit 0
""")
                if scenario == "pi-late-encoding":
                    stub.write_text(stub.read_text().replace("echo '{private-sentinel'", "printf '\\377'"))
                stub.chmod(0o755)
            if scenario in ("repeated", "variants", "masked"):
                config = selected / ".kiro/settings/mcp.json"
                config.parent.mkdir(parents=True)
                first = "GitHits" if scenario == "variants" else "githits"
                config.write_text('// retained\n{"mcpServers":{"' + first + '":{"command":"custom"},"githits":{"url":"https://mcp.githits.com"}}}')
                if scenario == "masked":
                    config.write_text('{"mcpServers":{"githits":{},"githits":{}},"mcpServers":null}')
            if scenario in ("local-alias", "custom-alias", "q-conflict", "disabled-alias", "invalid-alias"):
                codex = ids == "codex-cli"
                config = home / (".codex/config.toml" if codex else ".aws/amazonq/mcp.json")
                config.parent.mkdir(parents=True)
                if codex:
                    entry = ('command = "npx"\nargs = ["-y", "githits@latest", "mcp", "start"]\n'
                             if scenario == "local-alias" else 'url = "https://mcp.githits.com"\ntimeout = 5\n')
                    if scenario == "disabled-alias":
                        entry = "enabled = false\n"
                    if scenario == "invalid-alias":
                        entry = "url = 42\n"
                    config.write_text("[mcp_servers.GitHits]\n" + entry)
                else:
                    servers = {"GitHits": {"type": "http", "url": "https://mcp.githits.com", "timeout": 60000}}
                    if scenario == "q-conflict":
                        servers["githits"] = {}
                    config.write_text(json.dumps({"mcpServers": servers}))
                stub = binaries / ("codex" if codex else "q")
                stub.write_text("""#!/bin/sh
if [ "$2" = add ]; then echo unexpected > "$HOME/added"; exit 1; fi
if [ "$2" = get ]; then
    read -r table < "$HOME/.codex/config.toml"
    if [ "$table" = '[mcp_servers.githits]' ]; then
        echo '{"name":"githits","transport":{"type":"stdio"}}'
        exit 0
    fi
    echo "Error: No MCP server named 'githits' found." >&2
    exit 1
fi
exit 0
""")
                stub.chmod(0o755)
            if scenario == "mixed-keys":
                stub = binaries / "codex"
                stub.write_text("#!/bin/sh\nexit 0\n")
                stub.chmod(0o755)
            if scenario == "key":
                if ids == "cursor":
                    config = home / ".cursor/mcp.json"
                    config.write_text('{"mcpServers":{"githits":{"url":"https://mcp.githits.com"}}}')
                if ids == "kiro":
                    config = cwd / ".kiro/settings/mcp.json"
                    config.parent.mkdir(parents=True)
                    config.write_text('// keep me\n{"mcpServers":{"githits":{"url":"https://mcp.githits.com"}}}')
                if ids == "hermes-agent":
                    config = home / ".hermes/config.yaml"
                    config.parent.mkdir()
                    config.write_text("mcp_servers:\n  githits:\n    auth: oauth\n    url: &shared https://mcp.githits.com\n  other:\n    url: *shared\n")
                if ids == "codex-cli":
                    config = home / ".codex/config.toml"
                    config.parent.mkdir()
                    config.write_text('[mcp_servers.GitHits]\nurl = "https://mcp.githits.com"\n')
                    stub = binaries / "codex"
                    stub.write_text("""#!/bin/sh
if [ "$1" = --version ]; then exit 0; fi
if [ "$2" != get ]; then echo unexpected > "$HOME/added"; exit 1; fi
read -r table < "$HOME/.codex/config.toml"
if [ "$table" = '[mcp_servers.githits]' ]; then
    echo '{"name":"githits","transport":{"type":"streamable_http"}}'
else
    echo "Error: No MCP server named 'githits' found." >&2
    exit 1
fi
""")
                    stub.chmod(0o755)
            if scenario in ("adapter", "adapter-key"):
                config = cwd / ".mcp.json" if selected == cwd else home / ".pi/agent/mcp.json"
                config.parent.mkdir(parents=True, exist_ok=True)
                entry = {"type": "http"} if selected == cwd else {"lifecycle": "eager", "directTools": True}
                entry["url"] = "https://mcp.githits.com"
                name = "githits" if scenario == "adapter-key" else "GitHits"
                config.write_text(json.dumps({"mcpServers": {name: entry}}))
                stub_pi_project(binaries)
            if scenario == "probe":
                env["CODEX_HOME"] = ".codex-dev"
            if scenario in ("probe", "codex", "verify-codex", "codex-missing", "late-cursor"):
                stub = binaries / "codex"
                stub.write_text("""#!/bin/sh
if [ "$1" = --version ]; then echo "codex fixture"; exit 0; fi
echo "$@" >> "$HOME/codex.log"
if [ "$2" = add ]; then echo configured > "$HOME/installed"; exit 0; fi
if [ -f "$HOME/installed" ]; then
    echo '{"name":"githits","transport":{"type":"stdio"}}'
else
    echo "Error: No MCP server named 'githits' found." >&2
    exit 1
fi
""" if scenario != "probe" else '#!/bin/sh\n[ "$1" = --version ] && exit 0\nexit 1\n')
                if scenario == "late-cursor":
                    stub.write_text(stub.read_text().replace("then echo configured", """then echo '{private-sentinel' > "$HOME/.cursor/mcp.json"; echo configured"""))
                if scenario == "verify-codex":
                    stub.write_text(stub.read_text().replace('if [ -f "$HOME/installed" ]; then', 'if [ -f "$HOME/installed" ]; then exit 2;'))
                if scenario == "codex-missing":
                    stub.write_text(stub.read_text().replace('if [ -f "$HOME/installed" ]; then', 'if false; then'))
                stub.chmod(0o755)
            if scenario == "alternate-codex":
                (home / ".codex").mkdir()
                (home / ".codex/config.toml").write_text("{private-sentinel")
                stub = binaries / "codex"
                stub.write_text("""#!/bin/sh
echo '{"name":"githits","transport":{"type":"streamable_http"}}'
""")
                stub.chmod(0o755)
            if scenario == "environment":
                env["GITHITS_ENV"] = "invalid"
            if scenario == "malformed":
                env["GITHITS_AUTH_STORAGE"] = "invalid"
            if scenario == "encoding":
                (home / ".cursor/mcp.json").write_bytes(b'{"keep":"\xff"}')
            if scenario == "guidance-link":
                skill = selected / ".agents/skills/githits-mcp"
                skill.mkdir(parents=True)
                (skill / "SKILL.md").symlink_to("missing")
            if scenario == "folder":
                (home / ".cursor").rmdir()
                (home / ".cursor").symlink_to("dotfiles/cursor")
            if scenario == "blank":
                env["GITHITS_API_TOKEN"] = "   "
            if scenario == "line-break":
                env["GITHITS_API_TOKEN"] = "x\ny"
            if scenario in ("blank", "line-break") and structured:
                status = subprocess.run([*cli, "auth", "status"], env=env, cwd=cwd,
                                        stdin=subprocess.DEVNULL, capture_output=True, timeout=20)
                assert status.returncode == 1 and not status.stdout, scenario
                reason = "is set but empty" if scenario == "blank" else "contains a line break"
                assert f"GITHITS_API_TOKEN {reason}" in " ".join(status.stderr.decode().split()), scenario
            if scenario == "invalid-utf8":
                env["GITHITS_API_TOKEN"] = b"\xff"
            if scenario == "proxy":
                env["HTTPS_PROXY"] = "invalid"
            if scenario == "auth-file":
                del env["GITHITS_AUTH_STORAGE"]
                (home / "githits").mkdir()
                (home / "githits/config.toml").write_text("=private-sentinel")
            if scenario.startswith("refresh-"):
                url = "http://127.0.0.1:1"
                if scenario == "refresh-invalid-url":
                    url = "private-sentinel"
                elif scenario == "refresh-url":
                    url = "http://private-sentinel@127.0.0.1:1"
                else:
                    env["HTTPS_PROXY"] = "private-sentinel"
                env["GITHITS_MCP_URL"] = url
                directory = home / "githits/auth"
                directory.mkdir(parents=True)
                when = "2025-01-01T00:00:00.000Z"
                expires = None if scenario == "refresh-fresh" else "2025-01-02T00:00:00.000Z"
                if scenario == "refresh-proactive":
                    when = (now - timedelta(minutes=58)).isoformat(timespec="milliseconds").replace("+00:00", "Z")
                    expires = (now + timedelta(minutes=2)).isoformat(timespec="milliseconds").replace("+00:00", "Z")
                token = dict(accessToken="fixture", refreshToken="fixture", createdAt=when, expiresAt=expires)
                client = dict(clientId="fixture", clientSecret="fixture", registeredAt=when,
                              redirectUri="http://127.0.0.1:1/callback")
                for name, key, record in [("auth", "tokens", token), ("client", "clients", client)]:
                    (directory / (name + ".json")).write_text(json.dumps({"version": 1, key: {url: record}}))
                if structured and scenario not in ("refresh-fresh", "refresh-proactive"):
                    status = subprocess.run([*cli, "auth", "status"], env=env, cwd=cwd,
                                            stdin=subprocess.DEVNULL, capture_output=True, timeout=20)
                    assert status.returncode == 1 and not status.stdout
                    assert b"private-sentinel" not in status.stderr and b"login" not in status.stderr
                    assert (b"GITHITS_MCP_URL" if scenario.endswith("-url") else b"HTTPS_PROXY") in status.stderr
            if scenario == "public-url":
                env["GITHITS_PUBLIC_API_URL"] = "invalid"
            if scenario == "dangling":
                (home / ".cursor/mcp.json").symlink_to("../dotfiles/cursor.json")
            if scenario == "symlink":
                (home / "shared.json").write_text('{"other":true}')
                (home / ".cursor/mcp.json").symlink_to("../shared.json")
            if scenario in ("post-encoding", "post-encoding-existing"):
                if scenario == "post-encoding-existing":
                    (home / ".claude.json").write_text('{"mcpServers":{"githits":{"command":"abc"}}}')
                stub = binaries / "claude"
                stub.write_text("""#!/bin/sh
echo "$@" >> "$HOME/calls"
if [ "$2" = add ]; then printf '\\377' > "$HOME/.claude.json"; fi
exit 0
""")
                stub.chmod(0o755)
            if scenario == "agy":
                stub = binaries / ("agy.cmd" if os.name == "nt" else "agy")
                stub.write_text("@exit /b 0\n" if os.name == "nt" else "#!/bin/sh\nexit 0\n")
                stub.chmod(0o755)
            if scenario in ("codex-plugin", "codex-project", "codex-disabled", "codex-link"):
                if scenario == "codex-link":
                    (home / ".codex").mkdir()
                    (home / ".codex/config.toml").symlink_to("missing.toml")
                listing = json.dumps({"installed": [{
                    "marketplaceName": "openai-curated-remote", "enabled": scenario != "codex-disabled", "installed": True,
                    "source": {"source": "remote", "id": "plugin_asdk_app_6ae059be511481918e3573fb5885dbb8"},
                }]})
                stub = binaries / ("codex.cmd" if os.name == "nt" else "codex")
                missing = "Error: No MCP server named 'githits' found."
                if os.name == "nt":
                    stub.write_text('@echo off\nif "%~1"=="--version" exit /b 0\n'
                                    f'if "%~2"=="get" (echo {missing} & exit /b 1)\n'
                                    f'if "%~1"=="plugin" echo {listing}\n')
                else:
                    stub.write_text(f'#!/bin/sh\nif [ "$2" = get ]; then echo "{missing}"; exit 1; fi\n'
                                    f'if [ "$1" = plugin ]; then echo \'{listing}\'; fi\n')
                stub.chmod(0o755)
            if scenario == "claude-plugin":
                # An enabled plugin serves hosted GitHits; init must reuse it untouched.
                stub = binaries / "claude"
                listing = json.dumps([{"id": "githits@githits-plugins", "scope": "user", "enabled": True,
                                       "mcpServers": {"githits": {"type": "http", "url": "https://mcp.githits.com"}}}])
                stub.write_text("#!/bin/sh\n"
                                'echo "$@" >> "$HOME/claude.log"\n'
                                f"if [ \"$1 $2\" = 'plugin list' ]; then echo '{listing}'; fi\n")
                stub.chmod(0o755)
            if scenario in ("verify", "command", "multiline"):
                for agent in ("gemini", "claude"):
                    path = binaries / agent
                    path.write_text('#!/bin/sh\necho "$@" >> "$HOME/' + agent + '.log"\n')
                    if scenario == "command":
                        with path.open("a") as stream:
                            stream.write('if [ "$2" = add ]; then echo "stub failed" >&2; exit 1; fi\n')
                    if scenario == "multiline":
                        with path.open("a") as stream:
                            detail = "short" if agent == "claude" else "long error detail " * 7
                            stream.write(f'if [ "$2" = add ]; then echo "first" >&2; echo "{detail}" >&2; exit 1; fi\n')
                    path.chmod(0o755)
            if scenario.startswith("alias-"):
                claude = ids == "claude-code"
                binary = "claude" if claude else "gemini"
                root = home / "custom home"
                env["CLAUDE_CONFIG_DIR" if claude else "GEMINI_CLI_HOME"] = str(root)
                config = root / (".claude.json" if claude else ".gemini/settings.json")
                config.parent.mkdir(parents=True)
                url = "https://mcp.githits.com"
                hosted = {"type": "http", "url": url}
                entry = {"httpUrl": url} if scenario == "alias-legacy" else hosted
                if scenario == "alias-custom":
                    entry = {**hosted, "timeout": 5}
                elif scenario == "alias-local":
                    entry = {"command":"npx", "args":["-y","githits@latest","mcp","start"]}
                elif scenario == "alias-disabled":
                    entry = {**hosted, "disabled": True}
                elif scenario == "alias-malformed":
                    entry = 1
                config.write_text(json.dumps({"mcpServers": {"GitHits": entry}}))
                if scenario in ("alias-duplicate", "alias-conflict"):
                    second = "GitHits" if scenario == "alias-duplicate" else "githits"
                    config.write_text('{"mcpServers":{"GitHits":' + json.dumps(entry) + ',"' + second + '":{}}}')
                env.update(TARGET=str(config), CASE=scenario)
                stub = binaries / binary
                stub.write_text(f"#!{sys.executable}\n" + r"""
import json, os, sys
from pathlib import Path
args = sys.argv[1:]
home, path = Path(os.environ["HOME"]), Path(os.environ["TARGET"])
scenario = os.environ["CASE"]
if args[:2] == ["plugin", "list"]:
    # Init only reads Claude plugins; no fixture installs one.
    print("[]")
    sys.exit(0)
with (home / "calls").open("a") as log:
    print(" ".join(args), file=log)
servers = json.loads(path.read_text())["mcpServers"] if path.read_text().strip() else {}
if args[0] != "mcp":
    if scenario == "alias-vanished":
        servers.pop("GitHits", None)
    if scenario == "alias-changed":
        servers["GitHits"]["timeout"] = 42
    if scenario == "alias-unreadable" and args[0] == "extensions":
        path.unlink()
        path.mkdir()
        sys.exit(0)
elif args[1] == "remove":
    name = args[2] if args[2] != "--scope" else args[-1]
    if scenario == "alias-remove-failure":
        sys.exit("cannot remove")
    if scenario == "alias-blank":
        path.write_text("   ")
        sys.exit(0)
    if scenario != "alias-stale":
        servers.pop(name, None)
else:
    if servers:
        (home / "added-before-removal").touch()
    if scenario in ("alias-add-failure", "alias-exists") and not (home / "failed").exists():
        (home / "failed").touch()
        sys.exit("cannot add" if scenario == "alias-add-failure" else "MCP server already exists")
    servers[args[6]] = ({"type":"http","url":args[7]} if args[3] == "http" else
                        {"command":"npx","args":["-y","githits@latest","mcp","start"]})
    if scenario == "alias-post-invalid":
        path.write_text('!"private-sentinel"')
        sys.exit(0)
    if scenario == "alias-post-encoding":
        path.write_bytes(b"\xff")
        sys.exit(0)
    if scenario == "alias-post-link":
        path.unlink()
        path.symlink_to(os.path.relpath(home / "missing", path.parent))
        sys.exit(0)
    if scenario == "alias-post-unreadable":
        path.unlink()
        path.mkdir()
        sys.exit(0)
    if scenario == "alias-extra":
        servers["GitHits"] = servers[args[6]]
path.write_text(json.dumps({"mcpServers":servers}))
""")
                stub.chmod(0o755)
                retry = None
                # Claude plugins are never removed; Gemini keeps legacy extension cleanup.
                cleanup = [] if claude else ["extensions uninstall githits"]
                remove = "mcp remove GitHits --scope user" if claude else "mcp remove --scope user GitHits"
            def snapshot():
                return {str(p.relative_to(base)): os.readlink(p) if p.is_symlink() else
                        p.read_bytes() if p.is_file() else None
                        for tree in (home, cwd) for p in tree.rglob("*")}
            results = []
            runs = {"guidance": 3, "migrate": 3, "codex": 3, "adapter": 2, "key": 2, "adapter-key": 2, "local-alias": 2, "custom-alias": 2}
            if scenario == "codex-plugin" and "--no-guidance" not in flags:
                runs[scenario] = 2
            if scenario in ("alias-repair", "alias-legacy", "alias-add-failure", "alias-exists", "alias-vanished"):
                runs[scenario] = 2
            for run in range(runs.get(scenario, 1)):
                if run == 2 and scenario == "guidance":
                    (selected / "AGENTS.md").write_bytes(b"Keep this\n")
                args = ["init", "--install-agents", ids, *flags.split()]
                if scenario == "migrate" and run != 1:
                    args.append("--remote" if run == 0 else "--local")
                if structured:
                    args.append("--json")
                if scenario.startswith("alias-") and retry:
                    args = retry
                before = snapshot()
                proc = subprocess.run([*cli, *args], env=env, cwd=cwd,
                                      stdin=subprocess.DEVNULL, capture_output=True, timeout=20)
                assert b"private-sentinel" not in proc.stdout + proc.stderr
                def normalize(data):
                    text = data.decode()
                    if scenario == "yaml-location" and data == proc.stdout:
                        # The YAML parsers flag the new key (TS) or its colon (Rust).
                        # Require both real locations and compare everything else verbatim.
                        location = "line 2, column 1" if cli == commands[0] else "line 2, column 6"
                        assert proc.returncode == 1 and location in text
                        text = text.replace(location, "line 2, column 1")
                    if structured and text:
                        text = json.dumps(json.loads(text), sort_keys=True, ensure_ascii=False)
                        return text.replace(json.dumps(str(base))[1:-1], "<root>")
                    return text.replace(str(base), "<root>")
                after = snapshot()
                if scenario.startswith("refresh-"):
                    # Each status read records its own wall-clock time.
                    path = str(directory.relative_to(base) / "metadata.json")
                    metadata = json.loads(after[path])
                    assert metadata["sessions"][url].pop("updatedAt")
                    after[path] = metadata
                    if scenario == "refresh-proactive":
                        # Check the suggested command while the original bearer is still valid.
                        status = subprocess.run([*cli, "auth", "status"], env=env, cwd=cwd,
                                                stdin=subprocess.DEVNULL, capture_output=True, timeout=20)
                        assert status.returncode == 0 and b"Authenticated." in status.stdout
                if scenario.startswith("alias-"):
                    calls = (home / "calls").read_text().splitlines() if (home / "calls").exists() else []
                    servers = ({} if scenario.startswith("alias-post-") or not config.is_file() or not config.read_text().strip()
                               else json.loads(config.read_text())["mcpServers"])
                    if not run and scenario in ("alias-remove-failure", "alias-add-failure"):
                        assert ("cannot remove" if scenario == "alias-remove-failure" else "cannot add") in " ".join(proc.stdout.decode().split()), scenario
                        failed = remove if scenario == "alias-remove-failure" else calls[-1]
                        assert f"`{binary} {failed}`" in proc.stdout.decode() and b"exit code 1" in proc.stdout
                        if not structured:
                            assert b"\n      `GitHits` is still listed" in proc.stdout or b"\n      The hosted" in proc.stdout
                    assert not (home / "added-before-removal").exists(), (ids, scenario, calls)
                    if scenario in ("alias-changed", "alias-stale", "alias-remove-failure", "alias-unreadable"):
                        message = json.loads(proc.stdout)["outcomes"][0]["message"] if structured else proc.stdout.decode()
                        retry_line = f"npx -y githits@latest init --install-agents {ids} {flags}" + (" --json" if structured else "")
                        assert retry_line in [line.strip() for line in message.splitlines()], message
                    if scenario in ("alias-custom","alias-local","alias-disabled","alias-malformed"):
                        assert not calls and before == after and proc.returncode == 1, (scenario,calls)
                        message = json.loads(proc.stdout)["outcomes"][0]["message"] if structured else proc.stdout.decode()
                        assert f"`~/custom home/{config.relative_to(root)}`" in message
                        assert "Rename `GitHits` to `githits` or remove it" in " ".join(message.split()), message
                    elif scenario in ("alias-duplicate", "alias-conflict"):
                        assert proc.returncode == 1 and before == after and not calls and b"GitHits" in proc.stdout
                    elif scenario.startswith("alias-post-"):
                        assert proc.returncode == 1 and calls[-1].startswith("mcp add")
                        advice = json.loads(proc.stdout)["auth"]["reason"] if structured else proc.stdout.decode()
                        assert "Could not confirm setup in" in advice
                        message = json.loads(proc.stdout)["outcomes"][0]["message"] if structured else proc.stdout.decode()
                        detail = {"alias-post-invalid": "line 1, column 1", "alias-post-link": "~/missing",
                                  "alias-post-encoding": "UTF-8", "alias-post-unreadable": "Could not read"}[scenario]
                        assert detail in " ".join(message.split()) and "--remote --no-guidance" in message, message
                    elif scenario == "alias-unreadable":
                        assert proc.returncode == 1 and calls == cleanup and f"Could not read `~/custom home/{config.relative_to(root)}`" in message
                    elif scenario == "alias-changed":
                        assert proc.returncode == 1 and calls == cleanup and servers["GitHits"]["timeout"] == 42
                    elif scenario in ("alias-stale", "alias-remove-failure"):
                        assert proc.returncode == 1 and calls == cleanup + [remove] and servers == {"GitHits": entry}
                    elif scenario == "alias-extra":
                        assert proc.returncode == 1 and len(servers) == 2
                        assert b"Could not confirm setup in" in proc.stdout
                        text = " ".join(proc.stdout.decode().split())
                        assert f"`~/custom home/{config.relative_to(root)}` now lists more than one GitHits entry (`githits`, `GitHits`). Remove the extra one" in text
                    elif not run and scenario in ("alias-add-failure", "alias-exists", "alias-vanished"):
                        assert proc.returncode == 1 and not servers
                        if scenario == "alias-vanished":
                            assert calls == cleanup and b"is no longer listed" in proc.stdout
                        else:
                            assert calls[:len(cleanup)+1] == cleanup + [remove]
                        message = json.loads(proc.stdout)["outcomes"][0]["message"] if structured else proc.stdout.decode()
                        restore = f"{binary} mcp add --transport http --scope user GitHits {url}"
                        assert restore in [line.strip() for line in message.splitlines()], message
                        retry = next(line.strip().split()[3:] for line in message.splitlines()
                                     if line.strip().startswith("npx -y githits@latest init --install-agents"))
                        assert retry == ["init", "--install-agents", ids, "--local" if "--local" in flags else "--remote",
                                         "--no-guidance"] + (["--json"] if structured else [])
                    else:
                        assert proc.returncode == 0 and list(servers) == ["githits"], (ids, scenario, calls)
                        if "--local" in flags:
                            assert servers["githits"]["command"] == "npx"
                        else:
                            assert servers["githits"] == hosted
                        if not run:
                            assert calls[:-1] == cleanup + [remove] and calls[-1].startswith("mcp add --transport ")
                        elif retry is None:
                            assert before == after
                if scenario.startswith("post-encoding"):
                    assert b"Open a new coding agent session" in proc.stdout
                    removed = "mcp remove" in (home / "calls").read_text()
                    assert removed == (scenario == "post-encoding-existing")
                    assert proc.returncode == 1 and b"Save it as UTF-8" in proc.stdout.replace(b"\n      ", b" ")
                    if not structured:
                        assert (b"mcp remove" in proc.stdout) == removed
                    else:
                        changes = json.loads(proc.stdout)["outcomes"][0]["changes"]
                        assert changes[0]["change"] == ("ran" if removed else "unchanged")
                if scenario in ("pi-warning", "pi-recheck"):
                    assert proc.returncode == 1 and not (home / "installed").exists()
                    assert not (home / ".pi/agent/mcp.json").exists()
                    assert "pi list" in proc.stdout.decode()
                if scenario == "pi-native":
                    config = cwd / ".pi/mcp.json" if selected == cwd else home / ".pi/agent/mcp.json"
                    entry = json.loads(config.read_text())["mcpServers"]["GitHits"]
                    assert entry == {"url": "https://mcp.githits.com", "exposure": "direct"}, entry
                    assert proc.returncode == 0 and b"pi mcp login GitHits" in proc.stdout, proc.stdout
                    assert not (home / "installed").exists() and not (cwd / ".mcp.json").exists()
                if scenario in ("disabled-alias", "invalid-alias"):
                    assert proc.returncode == 1 and before == after
                    expected = b"Re-enable" if scenario == "disabled-alias" else b"Could not check Codex CLI"
                    assert expected in proc.stdout and b"config.toml" in proc.stdout
                if scenario == "q-conflict":
                    assert proc.returncode == 1 and before == after
                    if structured:
                        assert json.loads(proc.stdout)["guidance"]["message"] == "no selected tools need guidance"
                if scenario in ("local-alias", "custom-alias"):
                    assert proc.returncode == 0 and not (home / "added").exists(), (
                        ids, flags, scenario, run, proc.returncode, proc.stdout[-600:], proc.stderr[-300:])
                    data = config.read_text()
                    if codex:
                        assert data.count("[mcp_servers.") == 1 and '[mcp_servers.githits]' in data and 'command = "npx"' in data
                    else:
                        servers = json.loads(data)["mcpServers"]
                        assert list(servers) == ["githits"] and servers["githits"]["command"] == "npx"
                    if run:
                        assert before == after
                    if structured:
                        outcome = json.loads(proc.stdout)["outcomes"][0]
                        assert outcome["status"] == ("already_configured" if run else "success")
                        assert outcome["changes"][0].get("replacedKey") == (None if run else "GitHits")
                    else:
                        assert (b"(replaced `GitHits`)" in proc.stdout) == (run == 0)
                if scenario == "mixed-keys" and not structured:
                    assert proc.returncode == 0
                    lines = " ".join(proc.stdout.decode().split())
                    for key, agent in [("GitHits", "Grok Build (Cursor)"), ("githits", "Codex CLI")]:
                        assert f'Configured MCP server "{key}": remote MCP at https://mcp.githits.com for {agent}' in lines, lines
                if scenario in ("repeated", "variants", "masked"):
                    if scenario == "variants" and ("--remote" in flags or "--local" in flags):
                        assert proc.returncode == 0 and list(json.loads(config.read_text().splitlines()[1])["mcpServers"]) == ["GitHits"]
                    else:
                        assert proc.returncode == 1 and before == after
                        message = json.loads(proc.stdout)["outcomes"][0]["message"] if structured else proc.stdout.decode()
                        reason = "lists `githits` twice" if scenario != "variants" else "contains both `GitHits` and `githits`"
                        assert reason in " ".join(message.split()) and "Nothing was changed." in " ".join(message.split())
                        retry = "npx -y githits@latest init --project --install-agents kiro" + flags.replace("--project", "") + (" --json" if structured else "")
                        assert retry in [line.strip() for line in message.splitlines()], message
                        if structured and "--no-guidance" not in flags:
                            response = json.loads(proc.stdout)
                            assert response["guidance"]["status"] == "skipped"
                            assert response["guidance"]["message"] in response["instructions"]
                            assert "Running setup again installs it." in response["guidance"]["message"]
                if scenario in ("key", "adapter-key"):
                    assert proc.returncode == 0 and not (home / "added").exists(), (ids, run)
                    data = config.read_text()
                    assert ("https://mcp.githits.com" in data) == ("--local" not in flags)
                    name = "githits" if ids == "codex-cli" else "GitHits"
                    assert name in data and data.lower().count("githits") == 2, (ids, run)
                    if ids == "hermes-agent":
                        assert data == "mcp_servers:\n  GitHits:\n    auth: oauth\n    url: &shared https://mcp.githits.com\n  other:\n    url: *shared\n"
                    if ids == "kiro":
                        assert data.startswith("// keep me")
                    if ids == "cursor":
                        assert len(list((home / ".agents/skills").glob("*/SKILL.md"))) == 4
                    if run:
                        assert before == after
                        if structured:
                            assert all(o["status"] == "already_configured" for o in json.loads(proc.stdout)["outcomes"])
                if scenario in ("adapter", "adapter-key"):
                    assert proc.returncode == 0 and (home / "installed").read_text().splitlines() == ["install " + PI_ADAPTER_INSTALL]
                    assert proc.stdout.count(b"Open a new coding agent session") == (1 if run == 0 else 0)
                    path = str(config.relative_to(base))
                    assert (before[path] == after[path]) == (scenario == "adapter" or run == 1)
                if scenario == "agy":
                    config = cwd / ".agents/mcp_config.json"
                    assert b"`/mcp` in agy" in proc.stdout
                    assert proc.returncode == 0 and json.loads(config.read_text()) == {
                        "mcpServers": {"GitHits": {"serverUrl": "https://mcp.githits.com"}}}
                    assert set(after) - set(before) == {str(p.relative_to(base)) for p in (config.parent, config)}
                if scenario in ("codex-project", "codex-disabled"):
                    assert proc.returncode == 0 and b"ChatGPT" not in proc.stdout
                    assert "https://mcp.githits.com" in (selected / ".codex/config.toml").read_text()
                if scenario == "codex-link" and "--remote" in flags:
                    assert proc.returncode == 1 and before == after
                    assert b"missing.toml" in proc.stdout and b"ChatGPT" not in proc.stdout
                elif scenario == "codex-link":
                    # Preserve mode trusts a clean Codex CLI miss. The secondary
                    # file read only checks for duplicate or repairable keys.
                    assert proc.returncode == 0 and before == after and b"ChatGPT" in proc.stdout
                if scenario == "codex-missing":
                    calls = (home / "codex.log").read_text().splitlines()
                    # Preserve mode checks plugins only before adding a direct server.
                    assert proc.returncode == 1 and (home / "installed").exists(), calls
                    assert sum(call.startswith("plugin list") for call in calls) == 1, calls
                    assert calls[-1].startswith("mcp get"), calls
                if scenario == "codex-plugin" and not structured:
                    banner = b"GitHits MCP was already configured.\n\n"
                    heading = b"  Complete sign-in in ChatGPT:"
                    assert banner in proc.stdout and b"\n\n" + heading in proc.stdout
                    assert b"\n\n\n" + heading not in proc.stdout
                    if "--no-guidance" not in flags:
                        assert banner + b"  GitHits skills in " in proc.stdout
                        if run:
                            assert before == after
                    assert b"remote MCP at" not in proc.stdout
                if scenario in ("invalid", "empty", "encoding", "dangling", "folder"):
                    assert before == after and proc.returncode == 1
                elif structured:
                    value = json.loads(proc.stdout)
                    assert value["mode"] == "install-agents" and value["outcomes"]
                    if scenario == "guidance-link":
                        assert proc.returncode == 1 and value["guidance"]["status"] == "failed"
                    if scenario == "codex":
                        assert value["outcomes"][0]["status"] == ("success" if run == 0 else "already_configured")
                    if scenario in ("probe", "verify-codex"):
                        message = value["outcomes"][-1]["message"]
                        assert "from your home folder" in message.lower() and "`codex mcp get githits`" in message
                        assert "codex mcp get githits --json" not in message
                        if scenario == "probe":
                            assert str(cwd / ".codex-dev") in message
                            assert value["auth"]["reason"] == "Codex CLI was not set up. Fix the error above and retry, then sign in."
                        else:
                            advice = "Could not confirm setup in Codex CLI. Check the result above before signing in."
                            assert advice in value["instructions"]
                            if "cursor" in ids:
                                assert value["auth"]["status"] == "managed_by_cursor"
                            else:
                                assert value["auth"]["reason"] == advice
                    if scenario == "late-cursor":
                        assert "is not valid JSON or JSONC (line 1, column 2)" in value["outcomes"][-1]["message"]
                        assert (home / ".cursor/mcp.json").read_text() == "{private-sentinel\n"
                    if scenario == "pi-late-encoding":
                        outcome = value["outcomes"][0]
                        assert proc.returncode == 1 and outcome["changes"][0]["change"] == "ran"
                        assert "not valid UTF-8 text. The MCP configuration was left unchanged." in outcome["message"]
                    if scenario in ("pi-file", "pi-late-file", "alternate-codex"):
                        message = value["outcomes"][0]["message"]
                        assert proc.returncode == 1 and "line 1, column" in message, message
                        assert ("config.toml" if scenario == "alternate-codex" else "mcp.json") in message
                    if scenario == "codex-plugin":
                        outcome = value["outcomes"][0]
                        assert proc.returncode == 0 and outcome["status"] == "already_configured", value
                        assert outcome["changes"] == [] and "GitHits plugin" in outcome["reason"]
                        assert b"ChatGPT" in proc.stdout and b"codex mcp login" not in proc.stdout
                        assert not (home / ".codex/config.toml").exists()
                    if scenario == "claude-plugin":
                        outcome = value["outcomes"][0]
                        assert proc.returncode == 0 and outcome["status"] == "already_configured", value
                        assert outcome["changes"] == [] and "githits@githits-plugins" in outcome["reason"]
                    if scenario == "claude-plugin":
                        calls = (home / "claude.log").read_text().splitlines()
                        assert calls == ["plugin list --json"], calls
                    if scenario in ("blocked", "disabled", "verify", "probe", "command", "multiline", "verify-codex"):
                        assert proc.returncode == 1 and any(o["status"] == "failed" for o in value["outcomes"])
                results.append((proc.returncode, normalize(proc.stdout), normalize(proc.stderr), after))
            return results

    cases = [
        (" , ", "", "empty"), (" , ", "", "invalid"),
        ("cursor,bogus,other", "", "invalid"), ("cline,cursor", "--project", "invalid"),
        ("cursor,junie", "", "invalid"), ("cursor", "--no-guidance", ""),
        ("cursor", "--guidance", "key"), ("hermes-agent", "--no-guidance", "key"),
        ("kiro", "--project --no-guidance", "key"),
        ("kiro", "--project", "repeated"),
        ("kiro", "--project", "masked"),
        ("kiro", "--project --remote --no-guidance", "repeated"),
        ("kiro", "--project --no-guidance", "variants"),
        ("kiro", "--project --local --no-guidance", "variants"),
        ("kiro", "--project --remote --no-guidance", "variants"),
        ("kiro", "--project --local --no-guidance", "key"),
        ("google-antigravity", "--project --remote --no-guidance", "agy"),
        ("codex-cli", "--remote --no-guidance", "codex-plugin"),
        ("codex-cli", "--remote", "codex-plugin"),
        ("codex-cli", "--no-guidance", "codex-plugin"),
        ("codex-cli", "--project --remote --no-guidance", "codex-project"),
        ("codex-cli", "--remote --no-guidance", "codex-disabled"),
        ("kiro", "--project --remote --no-guidance", "key"),
        ("cursor", "--project --guidance", "guidance"),
        ("cursor", "--no-guidance --remote", "encoding"),
        ("cursor", "--remote", ""), ("cline", "--skip-login", ""),
        ("kiro", "--project", "migrate"), ("cline", "--no-guidance", "blocked"),
        ("hermes-agent", "--no-guidance", "yaml-location"),
        ("cline", "--skip-login", "disabled"), ("cline", "--no-guidance", "public-url"),
        (" kiro, cursor,kiro ", "--project --local", "guidance"),
        ("cursor,cline", "--no-guidance --skip-login", "blocked"),
        ("cursor,cline", "--no-guidance --remote", "blocked"),
        ("cursor,cline", "--no-guidance", "unchanged-cursor"),
        ("cursor,cline,kiro", "--no-guidance", "unchanged-cursor"),
        ("cline", "--no-guidance", "blank"), ("cline", "--no-guidance", "line-break"),
        ("cline", "--no-guidance", "proxy"),
        ("cline", "--no-guidance", "environment"), ("cline", "--no-guidance", "malformed"), ("cursor", "--no-guidance", "malformed"),
        ("kiro,cline,cursor", "--remote", ""), ("claude-desktop", "", "manual"), ("claude-desktop,cursor", "--remote", "manual"),
    ]
    if os.name != "nt":
        cases.extend([("cline", "--no-guidance", "auth-file"),
                      ("codex-cli", "--remote --no-guidance", "codex-link"),
                      ("codex-cli", "--no-guidance", "codex-link"),
                      ("codex-cli", "--no-guidance", "codex-missing"),
                      ("cline", "--no-guidance", "refresh-url"),
                      ("cline", "--no-guidance", "refresh-invalid-url"),
                      ("cline,cursor", "--no-guidance", "refresh-proxy"),
                      ("cline", "--no-guidance", "refresh-fresh"),
                      ("cline", "--no-guidance", "refresh-proactive"),
                      ("claude-code,pi", "--project --no-guidance", "adapter"),
                      ("pi,claude-code", "--project --no-guidance", "adapter"),
                      ("pi", "--no-guidance", "adapter"),
                      ("claude-code,pi", "--project --no-guidance", "adapter-key"),
                      ("pi,claude-code", "--project --no-guidance", "adapter-key"),
                      ("pi", "--no-guidance", "adapter-key"),
                      ("codex-cli", "--no-guidance", "key"),
                      ("codex-cli", "--no-guidance", "local-alias"),
                      ("codex-cli", "--no-guidance", "disabled-alias"),
                      ("codex-cli", "--local --no-guidance", "disabled-alias"),
                      ("codex-cli", "--no-guidance", "invalid-alias"),
                      ("codex-cli", "--local --no-guidance", "invalid-alias"),
                      ("codex-cli", "--no-guidance", "custom-alias"),
                      ("codex-cli", "--local --no-guidance", "custom-alias"),
                      ("amazon-q-cli", "--no-guidance", "custom-alias"),
                      ("amazon-q-cli", "--local --no-guidance", "custom-alias"),
                      ("amazon-q-cli", "", "q-conflict"),
                      ("cursor,codex-cli", "--remote --no-guidance", "mixed-keys"),
                      ("gemini-cli,claude-code", "--no-guidance", "verify"),
                      ("claude-code", "--no-guidance", "claude-plugin"),
                      ("claude-code", "--remote --no-guidance", "claude-plugin"),
                      ("gemini-cli,claude-code", "--no-guidance --remote", "command"),
                      ("gemini-cli,claude-code", "--no-guidance --remote", "multiline"),
                      ("codex-cli", "--no-guidance --local", "verify-codex"),
                      ("cursor,codex-cli", "--no-guidance", "verify-codex"),
                      ("codex-cli,cursor", "--no-guidance", "late-cursor"),
                      ("claude-code", "--no-guidance", "post-encoding"),
                      ("claude-code", "--no-guidance", "post-encoding-existing"),
                      ("codex-cli", "--no-guidance", "alternate-codex"),
                      ("pi", "--no-guidance", "pi-file"),
                      ("pi", "--no-guidance", "pi-late-file"),
                      ("pi", "--no-guidance", "pi-late-encoding"),
                      ("pi", "--local --no-guidance", "pi-warning"),
                      ("pi", "--local --no-guidance", "pi-recheck"),
                      ("pi", "--no-guidance", "pi-native"),
                      ("pi", "--project --remote --no-guidance", "pi-native"),
                      ("cursor", "--no-guidance", "symlink"),
                      ("cursor", "--no-guidance", "dangling"),
                      ("cursor", "--project --guidance", "guidance-link"),
                      ("cline,cursor,unknown", "--local --no-guidance", "folder"),
                      ("codex-cli", "--no-guidance --local", "probe"),
                      ("codex-cli", "--no-guidance --local", "codex")])
        for agent in ("claude-code", "gemini-cli"):
            cases.extend((agent, "--no-guidance", case) for case in (
                "alias-repair", "alias-stale", "alias-remove-failure",
                "alias-add-failure", "alias-exists", "alias-extra", "alias-post-unreadable",
                "alias-duplicate", "alias-conflict",
                "alias-custom", "alias-local", "alias-disabled", "alias-malformed"))
            cases.extend([(agent, "--remote", "alias-custom"), (agent, "--local", "alias-local"),
                          (agent, "--remote --no-guidance", "alias-conflict"),
                          (agent, "--local --no-guidance", "alias-conflict"),
                          (agent, "--remote --no-guidance", "alias-duplicate"),
                          (agent, "--remote --no-guidance", "alias-repair"),
                          (agent, "--local --no-guidance", "alias-repair"),
                          (agent, "--local --no-guidance", "alias-add-failure")])
        # These change the config during legacy cleanup, which only Gemini still runs.
        cases.extend(("gemini-cli", "--no-guidance", case) for case in (
            "alias-changed", "alias-unreadable", "alias-vanished"))
        cases.extend([("claude-code", "--no-guidance", "alias-post-invalid"),
                      ("gemini-cli", "--no-guidance", "alias-post-link"),
                      ("gemini-cli", "--no-guidance", "alias-post-encoding"),
                      ("gemini-cli", "--no-guidance", "alias-legacy"),
                      ("gemini-cli", "--no-guidance", "alias-blank")])
    # Node replaces invalid bytes before setup can inspect the environment.
    if os.name != "nt":
        raw = run_install(commands[1], "cline", "--no-guidance", "invalid-utf8", True, datetime.now(timezone.utc))[0]
        assert "not valid UTF-8" in json.loads(raw[1])["auth"]["reason"]

    def check(ids, flags, scenario, structured):
        now = datetime.now(timezone.utc)
        expected, actual = [run_install(cli, ids, flags, scenario, structured, now) for cli in commands]
        for i, (left, right) in enumerate(zip(expected, actual)):
            label = (ids, flags, scenario, structured, i)
            assert left[0] == right[0], (label, left[0], right[0])
            if scenario == "manual" and not structured:
                assert "Claude Desktop  configured" not in left[1] and "https://claude.ai/directory/githits" in left[1]
            if scenario in ("blocked", "unchanged-cursor") and ids.startswith("cursor,cline"):
                assert left[0] == 1 and "agent mcp login GitHits" in left[1]
                if structured and scenario == "blocked":
                    assert json.loads(left[1])["auth"]["status"] == "managed_by_cursor"
                if scenario == "unchanged-cursor":
                    failure = "Cline CLI and Kiro were not set up." if "kiro" in ids else "Cline CLI was not set up."
                    assert failure in left[1]
                    if structured:
                        result = json.loads(left[1])
                        assert result["auth"]["reason"] in result["instructions"]
            if scenario in ("blank", "line-break"):
                reason = "is set but empty" if scenario == "blank" else "contains a line break"
                assert reason in " ".join(left[1].split())
                if structured:
                    auth = json.loads(left[1])["auth"]
                    assert auth["status"] == "not_checked" and "command" not in auth
            if scenario in ("environment", "malformed", "auth-file", "refresh-url", "refresh-invalid-url", "refresh-proxy", "refresh-proactive") and ids != "cursor":
                command = "npx -y githits@latest auth status"
                assert left[0] == 0 and "githits@latest login" not in left[1]
                if structured:
                    report = json.loads(left[1])
                    reason = report["auth"]["reason"]
                    assert report["auth"] == {"required": None, "status": "not_checked", "reason": reason}
                    assert reason.endswith("\n" + command) and reason in report["instructions"]
                    assert "run the command again" not in reason
                    if "cursor" in ids:
                        assert "agent mcp login GitHits" in left[1]
                else:
                    assert "\n\n    " + command + "\n" in left[1]
            if scenario == "refresh-fresh" and structured:
                assert json.loads(left[1])["auth"]["status"] == "authenticated"
            if scenario == "proxy" and structured:
                assert json.loads(left[1])["auth"]["status"] == "required"
            for a, b in zip(left[1:3], right[1:3]):
                if a != b:
                    raise AssertionError((label, "".join(difflib.unified_diff(
                        a.splitlines(True), b.splitlines(True), n=1))[:1200]))
            changes = [p for p in left[3].keys() | right[3].keys()
                       if left[3].get(p, False) != right[3].get(p, False)]
            assert not changes, (label, changes)

    each_case(check, [(*case, structured) for case in cases for structured in (False, True)])
    print(f"PASS staged init comparisons ({len(cases)} scenarios in text and JSON)")


def check_uninstall_terminal(commands):
    import select
    import termios
    import time
    from compare_uninstall import snapshot

    def execute(cli, args, steps, scenario="files"):
        with tempfile.TemporaryDirectory() as root, ExitStack() as stack:
            base = Path(root).resolve()
            home, cwd, binaries = (base / key for key in ("home", "project", "bin"))
            for folder in (home, cwd, binaries):
                folder.mkdir()
            env = dict(HOME=str(home), PATH=str(binaries), XDG_CONFIG_HOME=str(home),
                       NO_COLOR="1", TERM="xterm", npm_lifecycle_event="npx",
                       GITHITS_AUTH_STORAGE="file")
            (binaries / "which").symlink_to("/usr/bin/which")
            skill_failure = scenario in ("skill-link", "skill-folder", "reference-file", "reference-folder")
            last_tool = scenario == "last-tool" or skill_failure
            configs = () if last_tool else (home / cursor, home / windsurf)
            for path in (*configs, cwd / ".mcp.json"):
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(b'{"mcpServers":{"githits":{"command":"custom"},"other":{}}}\n')
            if scenario in ("gemini", "claude"):
                path = home / (".gemini/settings.json" if scenario == "gemini" else ".claude.json")
                path.parent.mkdir(parents=True, exist_ok=True)
                path.symlink_to(home / cursor)
                if scenario == "claude":
                    (home / cursor).write_text('{"mcpServers":{"githits":{"command":42}}}')
                    stub = binaries / "claude"
                    stub.write_bytes(b"#!/bin/sh\nexit 0\n")
                    stub.chmod(0o755)
            if scenario == "cross-reverse":
                (cwd / ".cursor").mkdir()
                (home / cursor).rename(cwd / cursor)
                (home / cursor).symlink_to(cwd / cursor)
            if scenario == "cross-invalid":
                (home / cursor).write_bytes(b'{"other":"\xff","mcpServers":{"githits":{}}}')
            if scenario in ("cross", "cross-invalid"):
                (cwd / ".cursor").mkdir()
                (cwd / cursor).symlink_to(home / cursor)
            if scenario == "home":
                cwd = home
            if scenario == "shared":
                (home / cursor).rename(home / "shared.json")
                (home / cursor).symlink_to("../shared.json")
                (home / windsurf).unlink()
                (home / windsurf).symlink_to("../../shared.json")
            if last_tool or scenario in ("guidance", "permission", "mixed"):
                for path in configs:
                    path.unlink()
                config = home / ".kiro/settings/mcp.json"
                config.parent.mkdir(parents=True)
                config.write_bytes(b'{"mcpServers":{"githits":{"command":"custom"}}}')
                block = home / ".kiro/steering/AGENTS.md"
                block.parent.mkdir()
                block.write_bytes(b"\xff\n<!-- githits -->\nold\n<!-- githits -->\n")
                if scenario == "permission":
                    block.write_bytes(b"<!-- githits -->\nold\n<!-- githits -->\n")
                    block.parent.chmod(0o555)
                    stack.callback(block.parent.chmod, 0o755)
                if scenario == "mixed":
                    broken = home / ".qwen/settings.json"
                    broken.parent.mkdir(parents=True)
                    broken.write_bytes(b"{")
                if skill_failure:
                    block.unlink()
                    root = home / ".kiro/skills"
                    root.mkdir()
                    folder = root / "githits-code"
                    if scenario == "skill-link":
                        (home / "shared").mkdir()
                        folder.symlink_to(home / "shared", target_is_directory=True)
                    else:
                        folder.mkdir()
                    (folder / "SKILL.md").write_bytes(b"old")
                    locked = root
                    if scenario.startswith("reference-"):
                        refs = folder / "references"
                        refs.mkdir()
                        (refs / "code-and-docs.md").write_text("reference")
                        locked = refs if scenario == "reference-file" else folder
                    locked.chmod(0o555)
                    stack.callback(locked.chmod, 0o755)
                if scenario == "last-tool":
                    guidance = json.loads((Path(__file__).resolve().parents[1] / "crates/githits/data/init-guidance.json").read_text())["block"]
                    block.write_bytes(b"\xff\n<!-- githits -->\nuser notes\n<!-- githits -->\n" + guidance.encode() + b"\n<!-- githits -->\n")
                if not last_tool:
                    kept = home / ".cline/skills/githits-mcp/SKILL.md"
                    kept.parent.mkdir(parents=True)
                    kept.write_bytes(b"old")
            if scenario == "broken":
                broken = home / ".kiro/settings/mcp.json"
                broken.parent.mkdir(parents=True)
                broken.write_bytes(b"{private-sentinel")
            for path in {home / skill, cwd / skill}:
                path.parent.mkdir(parents=True)
                path.write_bytes(b"cli")
            if scenario == "mcp-only":
                (home / skill).unlink()
            if scenario in ("partial-reference", "partial-folder"):
                folder = (cwd / skill).parent
                refs = folder / "references"
                refs.mkdir()
                (refs / "code-and-docs.md").write_text("remove")
                locked = folder if scenario == "partial-reference" else folder.parent
                locked.chmod(0o555)
                stack.callback(locked.chmod, 0o755)
            if scenario == "protected-only":
                (cwd / ".mcp.json").unlink()
                (cwd / skill).unlink()
                agent = home / ".claude/CLAUDE.md"
                agent.parent.mkdir()
                agent.write_bytes(b"keep\n<!-- githits -->\nold\n<!-- githits -->\n")
                (cwd / "CLAUDE.md").symlink_to(agent)
            if scenario == "references":
                refs = (home / skill).parent / "references"
                refs.mkdir()
                (refs / "code-and-docs.md").write_text("keep")
                ((cwd / skill).parent / "references").symlink_to(refs)
            if scenario in ("linked-guidance", "reverse-guidance"):
                (cwd / skill).unlink()
                (cwd / skill).parent.rmdir()
                (cwd / ".agents/skills").rmdir()
                (cwd / ".agents/skills").symlink_to(home / ".agents/skills")
                agent = home / ".claude/CLAUDE.md"
                agent.parent.mkdir()
                agent.write_bytes(b"keep\n<!-- githits -->\nold\n<!-- githits -->\n")
                if scenario == "linked-guidance":
                    (cwd / "CLAUDE.md").symlink_to(agent)
                else:
                    agent.rename(cwd / "CLAUDE.md")
                    agent.symlink_to(cwd / "CLAUDE.md")
            before = snapshot(base)
            master, slave = terminal(stack)
            output = bytearray()
            with subprocess.Popen([*cli, *args], cwd=cwd, env=env,
                                  stdin=slave if steps else subprocess.DEVNULL,
                                  stdout=slave, stderr=subprocess.PIPE) as child:
                try:
                    for prompt, answer in steps:
                        start = len(output)
                        deadline = time.monotonic() + 10
                        while prompt not in output[start:]:
                            assert time.monotonic() < deadline and child.poll() is None, (prompt, output[-500:])
                            if select.select([master], [], [], 0.1)[0]:
                                output.extend(master.read(8192))
                        while termios.tcgetattr(slave)[3] & termios.ICANON:
                            assert time.monotonic() < deadline, (prompt, output[-500:])
                            time.sleep(0.001)
                        master.write(answer)
                    deadline = time.monotonic() + 10
                    while child.poll() is None or select.select([master], [], [], 0)[0]:
                        assert time.monotonic() < deadline, output[-500:]
                        if select.select([master], [], [], 0.1)[0]:
                            output.extend(master.read(8192))
                    assert not child.stderr.read(), args
                finally:
                    if child.poll() is None:
                        child.kill()
            return child.returncode, bytes(output).replace(b"\r", b""), before, snapshot(base)

    cursor = ".cursor/mcp.json"
    windsurf = ".codeium/windsurf/mcp_config.json"
    skill = ".agents/skills/githits-code/SKILL.md"
    scope = b"What should GitHits be removed from?"
    tools = b"Select which tools"
    project = b"Remove GitHits MCP config"
    user = [(scope, b"\r")]
    cases = [
        ("uninstall --keep-guidance", [], 0, []),
        ("uninstall", user + [(tools, b"\r")], 0, [cursor, windsurf, skill]),
        ("init uninstall", user + [(tools, b" \r")], 0, [windsurf]),
        ("uninstall --keep-guidance", user + [(tools, b"\r")], 0, [cursor, windsurf]),
        ("uninstall", user + [(tools, b"a\r")], 0, []),
        ("uninstall --no-color", user + [(tools, b" \r")], 1, [windsurf]),
        ("init --project uninstall", [(project, b"\r")], 0, []),
        ("init uninstall --project --keep-guidance", [(project, b"y\r")], 0, [".mcp.json"]),
        ("uninstall", [(scope, b"\x1b[B\r"), (project, b"y\r")], 0, [".mcp.json", skill]),
    ]
    for erase in (b"\x15", b"\x17", b"\x1b\x7f"):
        cases.append(("uninstall --project", [(project, b"yes" + erase + b"\r")], 0, []))
    for key, status in [(b"\x04", 0), (b"\x03", -signal.SIGINT)]:
        cases += [("uninstall", [(scope, key)], status, []),
                  ("uninstall", user + [(tools, key)], status, []),
                  ("uninstall --project", [(project, key)], status, [])]
    for cli in commands:
        if os.geteuid() != 0:
            for case in ("partial-reference", "partial-folder"):
                code, output, before, after = execute(cli, ["uninstall", "--project", "--yes"], [], case)
                text = b" ".join(output.split())
                assert code == 1 and b"code-and-docs.md" in text, text
                assert not any(path.name == "code-and-docs.md" for path in after)
                kept = Path("project") / skill in after
                assert kept == (case == "partial-reference")
                assert (b"no longer see these skills" in text) == (not kept), text
                if cli == commands[0]:
                    # One config entry plus one skill, even after a partial cleanup.
                    assert b"Removed 2 items." in text, text
        for args, steps in [(["uninstall", "--project"], []),
                            (["uninstall", "--project", "--yes"], []),
                            (["uninstall"], [(scope, b"\x1b[B\r")])]:
            code, output, before, after = execute(cli, args, steps, "protected-only")
            assert code == 0 and before == after, output
            text = b" ".join(output.split())
            assert b"from this project?" not in text and b"needs confirmation" not in text and b"Config:" not in text, text
            assert text.endswith(b"Kept `./CLAUDE.md`: it links to your user file `~/.claude/CLAUDE.md`. Nothing to uninstall in this project."), text
        code, output, _, _ = execute(cli, ["uninstall", "--project", "--yes"], [])
        assert code == 0 and b"Config:" not in output and b"./.mcp.json" in output, output
        if cli == commands[0]:
            text = b" ".join(output.split())
            assert b"Project:" in text and b"Skipped" not in text and b"guidance unchanged" not in text
            assert b"`./.agents/skills` is shared, so other tools that read it no longer see these skills." in text
            assert text.endswith(b"Done! Removed 2 items from this project."), text
            rows = output.decode().splitlines()
            assert next(row.index("updated") for row in rows if "updated" in row) == next(
                row.index("removed") for row in rows if "GitHits guidance" in row
            )

    def check(flags, steps, status, changed):
        results = [execute(cli, flags.split(), steps, "broken" if status == 1 else "files") for cli in commands]
        for code, output, before, after in results:
            assert code == status, (flags, steps, code, output[-500:])
            if steps and steps[-1][0] == project:
                preview = output.split(b"from this project?")[0]
                assert b"Config: ./.mcp.json" in preview and preview.count(b"Config:") == 1, preview
            if not changed:
                assert before == after, (flags, steps)
            for path in changed:
                key = Path("project" if ".mcp.json" in changed else "home") / path
                assert key in before and (key not in after if path == skill else
                                          json.loads(after[key])["mcpServers"] == {"other": {}}), (flags, path)
        assert results[0][3] == results[1][3], (flags, steps)
        native = results[1][1]
        assert b"private-sentinel" not in native
        if changed == [windsurf]:
            assert b"Kept GitHits guidance in 1 place other tools may still use." in b" ".join(native.split()), native
            assert after[Path("home") / skill] == before[Path("home") / skill]
        if status == 1:
            assert b"Kiro (cannot inspect config)" in native, native
            assert b"Fix the file, then run this again:" in b" ".join(native.split()), native
            assert b"\n      npx -y githits@latest uninstall\n" in native and b"--yes" not in native, native
        if steps and steps[-1][1] in (b"\x03", b"\x04"):
            assert b"Uninstall cancelled. No changes made." in native, native
        if steps and steps[-1][0] == project and steps[-1][1].endswith(b"\r") and not changed:
            assert b"Project uninstall skipped. No changes made." in native, native
        if not steps:
            assert all(len(line) <= 48 or line.startswith(b"    npx ") for line in native.splitlines())
            assert b"    npx -y githits@latest uninstall --project --yes --keep-guidance" in results[1][1]

    each_case(check, cases)
    for cli in commands:
        code, output, before, after = execute(cli, ["uninstall"], user + [(tools, b"\r")], "guidance")
        assert code == 1 and b"npx -y githits@latest uninstall" not in output, output
        assert b"<!-- githits -->" in output and b"AGENTS.md" in output, output
        kept = Path("home/.cline/skills/githits-mcp/SKILL.md")
        assert before[kept] == after[kept]
        code, output, _, after = execute(cli, ["uninstall", "--yes"], [], "shared")
        assert code == 0 and json.loads(after[Path("home/shared.json")])["mcpServers"] == {"other": {}}, output
    code, output, before, after = execute(commands[1], ["uninstall"], user + [(tools, b" \r")], "shared")
    assert code == 1 and before == after, output
    text = b" ".join(output.split())
    assert b"Windsurf and Grok Build (Cursor) share the GitHits entry in `~/shared.json`." in text, text
    assert b"To choose again, run:" in text and text.endswith(b"No changes made."), text
    assert b"completed with errors" not in text and b"--yes" not in text, text
    for text in (b"not today", b"yes please"):
        code, output, before, after = execute(commands[1], ["uninstall", "--project"],
            [(project, text + b"\r"), (b"Type y or n, then press Enter.", b"\x04")])
        assert code == 0 and before == after, output
        assert b"Uninstall cancelled. No changes made." in output, output
    for scenario, name in [("gemini", b"Gemini CLI"), ("claude", b"Claude Code")]:
        code, output, before, after = execute(commands[1], ["uninstall"], user + [(tools, b"\r")], scenario)
        assert code == 1 and before == after, output
        assert b"Grok Build (Cursor) and " + name + b" share the GitHits entry" in b" ".join(output.split())
    code, output, _, _ = execute(commands[1], ["uninstall"], user + [(tools, b" \r")], "mcp-only")
    assert code == 0 and b"Kept GitHits guidance" not in output, output
    for scenario in ("linked-guidance", "reverse-guidance", "references"):
        code, output, before, after = execute(commands[1], ["uninstall", "--project", "--yes"], [], scenario)
        assert code == 0 and {k for k in before.keys() | after.keys() if before.get(k) != after.get(k)} == {Path("project/.mcp.json")}, output
        text = b" ".join(output.split())
        if scenario == "references":
            assert b"Kept `./.agents/skills/githits-code/references`: it links to your user folder `~/.agents/skills/githits-code/references`." in text, text
            continue
        if scenario == "linked-guidance":
            assert b"Kept `./CLAUDE.md`: it links to your user file `~/.claude/CLAUDE.md`." in text, text
        else:
            assert b"Kept `./CLAUDE.md`: your user file `~/.claude/CLAUDE.md` links to it." in text, text
        assert b"Kept `./.agents/skills`: it links to your user folder `~/.agents/skills`." in text, text
    for scenario in ("cross", "cross-invalid", "cross-reverse", "home"):
        for args, steps in [(["uninstall", "--project", "--yes"], []),
                            (["uninstall"], [(scope, b"\x1b[B\r")])]:
            code, output, before, after = execute(commands[1], args, steps, scenario)
            assert code == 1 and before == after, output
            text = b" ".join(output.split())
            assert text.endswith(b"No changes made."), text
            assert b"run in a terminal:" in text, text
            if scenario != "home":
                assert b"Grok Build (Cursor) config is the same file as your user Grok Build (Cursor) config" in text, text
                assert b"~/.cursor/mcp.json" in text and b"uninstall --project" in text, text
            else:
                assert b"Your home folder is not a project" in text and b"--project" not in text, text
    # No other detected tool protects the orphaned skill. After the last
    # configured entry is gone, a second uninstall would clean all guidance.
    code, output, before, after = execute(commands[1], ["uninstall"], user + [(tools, b"\r")], "last-tool")
    text = b" ".join(output.split())
    assert code == 1 and b"AGENTS.md" in text and b"<!-- githits -->" in text, text
    assert b"Keep all other text." in text, text
    assert b"npx -y githits@latest uninstall" not in output, output
    assert b"githits" not in after[Path("home/.kiro/settings/mcp.json")].lower()
    assert before[Path("home") / skill] == after[Path("home") / skill]
    if os.geteuid() != 0:
        for scenario in ("skill-link", "skill-folder", "reference-file", "reference-folder"):
            code, output, before, after = execute(commands[1], ["uninstall"], user + [(tools, b"\r")], scenario)
            text = b" ".join(output.split())
            assert code == 1 and b"npx -y githits@latest uninstall" not in text, text
            if scenario == "skill-link":
                assert b"remove only the link. Keep its destination." in text, text
                assert before[Path("home/shared/SKILL.md")] == after[Path("home/shared/SKILL.md")]
            elif scenario == "skill-folder":
                assert b"remove the folder only if it is empty." in text, text
                assert Path("home/.kiro/skills/githits-code/SKILL.md") not in after
            else:
                assert b"Could not clean up GitHits guidance in `~/.kiro/skills/githits-code`." in text, text
                folder = Path("home/.kiro/skills/githits-code")
                assert after[folder / "SKILL.md"] == b"old"
                assert ((folder / "references/code-and-docs.md") in after) == (scenario == "reference-file")
    for scenario in ("permission", "mixed"):
        if scenario == "permission" and os.geteuid() == 0:
            continue
        code, output, before, after = execute(commands[1], ["uninstall"], user + [(tools, b"\r")], scenario)
        assert code == 1 and b"AGENTS.md" in output, output
        if scenario == "mixed":
            assert b"npx -y githits@latest uninstall --keep-guidance" in output, output
        else:
            assert b"npx -y githits@latest uninstall" not in output, output
        kept = Path("home/.cline/skills/githits-mcp/SKILL.md")
        assert before[kept] == after[kept]
    print(f"PASS interactive uninstall ({len(cases)+26+(6 if os.geteuid() != 0 else 0)} cases)")


def compare_terminal_yes(commands):
    """Only isolated homes and stubs. Never let a test open a browser."""
    import difflib
    import re
    import termios

    def execute(cli, case, width, flags):
        with tempfile.TemporaryDirectory() as root:
            base = Path(root).resolve()
            home, cwd, binaries = (base / name for name in ("home", "work", "bin"))
            for folder in (home, cwd, binaries):
                folder.mkdir()
            (binaries / "which").symlink_to("/usr/bin/which")
            env = dict(HOME=str(home), PATH=str(binaries), TMPDIR=root,
                       GITHITS_AUTH_STORAGE="file", XDG_CONFIG_HOME=str(home / ".config"),
                       GITHITS_MCP_URL="http://127.0.0.1:1", npm_lifecycle_event="npx",
                       NO_COLOR="1", TERM="xterm")
            def folder(name):
                path = home / name
                path.mkdir(parents=True, exist_ok=True)
                return path

            if case == "shared":
                stub_pi_project(binaries)
                (cwd / ".mcp.json").write_text('{"mcpServers":{"GitHits":{"type":"http","url":"https://mcp.githits.com"}}}')
            if case in ("manual", "manual-mixed"):
                folder("Library/Application Support/Claude" if sys.platform == "darwin" else ".config/Claude")
            if case in ("mixed", "invalid-mixed", "manual-mixed", "hosted", "partial", "alias", "guidance"):
                cursor = folder(".cursor") / "mcp.json"
                if case == "alias":
                    cursor.write_text('{"mcpServers":{"githits":{"url":"https://mcp.githits.com"}}}')
            if case in ("GITHITS_API_URL", "GITHITS_CODE_NAV_URL", "mixed", "invalid-mixed", "partial", "disabled", "local", "color", "migrate", "guidance-failure", "token", "invalid-token", "invalid-env", "invalid-storage", "proxy"):
                cline = folder(".cline/data/settings") / "cline_mcp_settings.json"
                if case == "color":
                    del env["NO_COLOR"]
                    env["FORCE_COLOR"] = "1"
                if case == "migrate":
                    cline.write_text('{"mcpServers":{"GitHits":{"url":"https://mcp.githits.com"}}}')
                if case == "partial":
                    cline.write_text("{private-sentinel")
                if case == "disabled":
                    cline.write_text('{"mcpServers":{"GitHits":{"disabled":true}}}')
            if case in ("project", "conflict"):
                folder(".kiro")
                if case == "conflict":
                    path = cwd / ".kiro/settings/mcp.json"
                    path.parent.mkdir(parents=True)
                    path.write_text('{"mcpServers":{"GitHits":{},"githits":{}}}')
            if case in ("command", "probe", "verify", "failed"):
                stub = binaries / "codex"
                stub.write_text("""#!/bin/sh
echo "$@" >> "$HOME/commands"
if [ "$1" = --version ]; then echo fixture; exit 0; fi
if [ "$2" = add ]; then
    if [ "$CASE" = failed ]; then echo failure >&2; exit 1; fi
    echo installed > "$HOME/installed"; exit 0
fi
if [ "$CASE" = probe ]; then exit 2; fi
if [ -f "$HOME/installed" ] && [ "$CASE" != verify ]; then
    echo '{"name":"githits","transport":{"type":"stdio"}}'
else
    echo "Error: No MCP server named 'githits' found." >&2; exit 1
fi
""")
                stub.chmod(0o755)
                env["CASE"] = case
            if case == "claude-plugin":
                # Guidance-only setup beside an enabled plugin that serves hosted GitHits.
                listing = json.dumps([{"id": "githits@githits-plugins", "scope": "user", "enabled": True,
                                       "mcpServers": {"githits": {"type": "http", "url": "https://mcp.githits.com"}}}])
                stub = binaries / "claude"
                stub.write_text("#!/bin/sh\n"
                                'echo "$@" >> "$HOME/claude-calls"\n'
                                f"if [ \"$1 $2\" = 'plugin list' ]; then echo '{listing}'; fi\n")
                stub.chmod(0o755)
            args = ["init", "-y" if case == "local" else "--yes", *flags.split()]
            if case in ("GITHITS_API_URL", "GITHITS_CODE_NAV_URL"):
                env["GITHITS_API_TOKEN"] = "fixture"
                env[case] = "invalid"
            elif case in ("token", "invalid-token", "invalid-mixed"):
                env["GITHITS_API_TOKEN"] = "fixture" if case == "token" else "   "
            elif case == "invalid-storage":
                env["GITHITS_AUTH_STORAGE"] = "private-sentinel"
            elif case == "invalid-env":
                env["GITHITS_ENV"] = "private-sentinel"
            elif case == "proxy":
                env["HTTPS_PROXY"] = "private-sentinel"
            elif case != "hosted":
                args.append("--skip-login")
            if case in ("hosted", "mixed"):
                env.update(GITHITS_ENV="private-sentinel", HTTPS_PROXY="private-sentinel")

            results = []
            for run_number in range(2):
                if case == "guidance-failure" and run_number:
                    (home / ".agents").symlink_to("missing-skills")
                    args.remove("--no-guidance")
                if case == "guidance" and run_number:
                    (home / ".agents/skills/githits-mcp/SKILL.md").unlink()
                if case == "failed":
                    (home / "commands").write_text("")
                with ExitStack() as stack:
                    master, slave = terminal(stack)
                    # Inspect the CLI's actual bytes. macOS can expand a single
                    # LF to CR CR LF in a PTY with output processing enabled.
                    mode = termios.tcgetattr(slave)
                    mode[1] &= ~termios.ONLCR
                    termios.tcsetattr(slave, termios.TCSANOW, mode)
                    termios.tcsetwinsize(slave, (24, width))
                    with subprocess.Popen([*cli, *args], env=env, cwd=cwd,
                                          stdin=slave, stdout=slave, stderr=subprocess.PIPE) as child:
                        slave.close()
                        text = drain(master).decode()
                        status = child.wait(timeout=20)
                        error = child.stderr.read().decode()
                assert "private-sentinel" not in text + error
                # Progress is erased, and scan completions arrive in arbitrary order.
                assert "Scanning " in text, (case, run_number, status, error[:240])
                text = re.sub(r"[^\n]*\r\x1b\[2K", "", text)
                if case == "failed":
                    calls = (home / "commands").read_text().splitlines()
                    phases = ["version" if c == "--version" else "get" if c.startswith("mcp get ")
                              else "add" if c.startswith("mcp add ") else "other" for c in calls]
                    assert phases.count("add") == 1 and status == 1, (
                        case, Path(cli[0]).name, run_number, status, phases,
                        "no tools" if "No supported AI coding tools" in text else "scan completed")
                snapshot = {str(p.relative_to(base)): os.readlink(p) if p.is_symlink() else
                            p.read_bytes() if p.is_file() else None
                            for tree in (home, cwd) for p in tree.rglob("*")}
                results.append((status, text.replace(str(base), "<root>"), error.replace(str(base), "<root>"), snapshot))
            return results

    cases = [
        ("shared", 80, "--project --no-guidance"), ("color", 80, "--no-guidance"),
        ("migrate", 80, "--local --no-guidance"), ("migrate", 80, "--no-guidance"),
        ("none", 80, ""), ("manual", 80, ""), ("manual-mixed", 80, "--no-guidance"),
        ("mixed", 80, "--no-guidance"), ("mixed", 48, "--remote"),
        ("project", 48, "--project --local --guidance"), ("project", 80, "--project --remote"),
        ("conflict", 80, "--project"), ("alias", 80, "--no-guidance"),
        ("guidance", 80, ""), ("hosted", 80, "--remote"), ("local", 48, "--local"),
        ("partial", 80, "--no-guidance"), ("disabled", 80, "--no-guidance"),
        ("command", 80, "--no-guidance"), ("failed", 80, "--no-guidance"),
        ("probe", 80, "--no-guidance"), ("verify", 80, "--no-guidance"),
        ("guidance-failure", 80, "--no-guidance"),
        ("invalid-token", 80, "--no-guidance"), ("invalid-mixed", 48, "--no-guidance"),
        ("GITHITS_API_URL", 80, "--no-guidance"), ("GITHITS_CODE_NAV_URL", 80, "--no-guidance"),
        ("token", 80, "--no-guidance"), ("invalid-env", 80, "--no-guidance"),
        ("invalid-storage", 80, "--no-guidance"), ("proxy", 80, "--no-guidance"),
        ("claude-plugin", 80, ""),
    ]
    def check(case, width, flags):
        expected, actual = [execute(cli, case, width, flags) for cli in commands]
        for i, (left, right) in enumerate(zip(expected, actual)):
            label = (case, width, flags, i)
            assert left[0] == right[0], (label, left[0], right[0])
            if case in ("proxy", "invalid-env"):
                assert left[0] == 1 and not any(p.endswith(".json") for p in left[3]), label
            if case == "shared":
                assert left[3].get("home/installed") == f"install {PI_ADAPTER_INSTALL}\n".encode(), label
                assert b"https://mcp.githits.com" in left[3]["work/.mcp.json"], label
            if case in ("GITHITS_API_URL", "GITHITS_CODE_NAV_URL"):
                assert left[0] == 0 and "home/.cline/data/settings/cline_mcp_settings.json" in left[3], label
            if case in ("token", "GITHITS_API_URL", "GITHITS_CODE_NAV_URL") and not i:
                assert "Already signed in" in left[1] and "Ready" in left[1], label
            if case == "claude-plugin":
                assert left[0] == 0 and "authenticate githits." not in left[1], label
                if not i:
                    assert "authenticate the GitHits plugin server" in left[1], label
                calls = left[3]["home/claude-calls"].decode().splitlines()
                assert calls and all(call == "plugin list --json" for call in calls), (label, calls)
            if case == "manual-mixed" and i:
                assert "Claude Desktop" in left[1] and "Open a new coding agent session" not in left[1], label
            if case == "guidance-failure" and i:
                assert left[0] == 1 and "Setup completed with errors." in right[1], label
                assert "failed to configure." not in right[1], label
            if case == "invalid-mixed" and not i:
                assert "GitHits CLI (local integrations)\n    Fix GITHITS_API_TOKEN" in right[1], label
                assert "\n      npx -y githits@latest auth status" in right[1], label
            if case == "invalid-token" and not i:
                assert "Ready" not in right[1], label
                assert "GITHITS_API_TOKEN is set but empty." in right[1], label
                assert "npx -y githits@latest auth status" in right[1] and "login" not in right[1], label
            for a, b in zip(left[1:3], right[1:3]):
                assert a == b, (label, "".join(difflib.unified_diff(
                    a.splitlines(True), b.splitlines(True), n=1))[:1200])
            changes = [p for p in left[3].keys() | right[3].keys()
                       if left[3].get(p, False) != right[3].get(p, False)]
            assert not changes, (label, changes)

    each_case(check, cases)
    print(f"PASS terminal --yes first and repeat runs ({len(cases)} scenarios)")


def main():
    if not __debug__:
        raise RuntimeError("Run setup comparisons with Python assertions enabled")
    native = [str(Path(sys.argv[1]).resolve(strict=True))]
    if sys.argv[2:] == ["--preview"]:
        version = os.environ["GITHITS_NATIVE_PREVIEW_VERSION"]
        assert subprocess.check_output([*native, "--version"], text=True).strip() == f"githits {version}"
        if os.name == "nt":
            # Windows arm64 can run x64 binaries under emulation. Check the PE machine field.
            with open(native[0], "rb") as binary:
                binary.seek(0x3C)
                binary.seek(int.from_bytes(binary.read(4), "little"))
                assert binary.read(4) == b"PE\0\0"
                machine = int.from_bytes(binary.read(2), "little")
                assert machine == {"x86_64-pc-windows-msvc": 0x8664,
                                   "aarch64-pc-windows-msvc": 0xAA64}[os.environ["TARGET"]]
        else:
            setup = run(native, ["mcp"], True, True)
            assert os.fsencode(native[0]) in setup and b"Arguments: mcp" in setup
            assert b"npx" not in setup and b"https://" not in setup
        hello, _ = run(native, ["mcp"], False, False)
        assert hello["serverInfo"]["version"] == version
        print("PASS preview identity and stdio discovery")
        return
    node = subprocess.check_output(["node", "-p", "process.execPath"], text=True).strip()
    typescript = [node, str(Path("dist/cli.js").resolve(strict=True))]
    cases = [(False, False)]
    if os.name != "nt":
        terms = ["settings", "terms", "accept"]
        setup = ["init", "--remote", "--no-guidance", "--skip-login"]
        interrupted = -signal.SIGINT
        for key, status in [(b"\x04", 0), (b"\x03", interrupted)]:
            cancel_prompt(typescript, terms, [(b"Accept the GitHits Terms", key)],
                          b"Terms were not accepted.", status)
            steps = []
            for prompt in [b"User-level config", b"Select which tools", b"Continue with GitHits setup?"]:
                cancel_prompt(typescript, setup, [*steps, (prompt, key)],
                              b"Setup cancelled. No changes made.", status)
                steps.append((prompt, b"\r"))
            cancel_prompt(typescript, ["init", "--local", "--no-guidance"],
                          [*steps, (b"Continue with browser sign-in", key)],
                          b"Setup cancelled. No changes made to your tools.", status)
            cancel_prompt(typescript, ["uninstall"],
                          [(b"What should GitHits be removed from?", key)],
                          b"Uninstall cancelled. No changes made.", status)
        cancel_prompt(typescript, setup, [*steps[:-1], (steps[-1][0], b"n\r")],
                      b"Setup cancelled. No changes made.")
        cancel_prompt(typescript, ["uninstall", "--project"],
                      [(b"Remove GitHits MCP config", b"\x03")],
                      b"Uninstall cancelled. No changes made.", interrupted)
        # Terminal EOF is a decline, including when a caller expects JSON.
        cancel_prompt(typescript, [*terms, "--json"],
                      [(b"Accept the GitHits Terms", b"\x04")], b'{"accepted":false}')
        # Readline can deliver both keys before the first rejection is observed.
        cancel_prompt(typescript, terms, [(b"Accept the GitHits Terms", b"\x03\x04")],
                      b"Terms were not accepted.", interrupted, telemetry=True)
        # Ctrl-A and Ctrl-D edit a nonempty answer. The "no" answer
        # must still be visible before we submit it with Enter.
        cancel_prompt(typescript, terms, [
            (b"Accept the GitHits Terms", b"xno\x01\x04"),
            (b"N) no", b"\r"),
        ], b"Terms were not accepted.")
        cases.extend([(True, False), (False, True), (True, True)])
        for color in (False, True):
            expected = run(typescript, ["mcp"], True, True, color)
            if color:
                assert b"\x1b[1m\x1b[36mClaude Code" in expected
            else:
                assert b"\x1b" not in expected
            assert run(native, ["mcp"], True, True, color) == expected
            print(f"PASS terminal setup color={color}")

    commands = (typescript, native)
    from compare_uninstall import compare_uninstall
    from compare_init_paths import compare_init_paths
    groups = [compare_init, compare_install, compare_uninstall, compare_init_paths]
    if os.name != "nt":
        from compare_guided import compare_guided
        groups += [check_uninstall_terminal, compare_terminal_yes, compare_guided]
    run_groups([(group, commands) for group in groups])
    if os.name != "nt":
        for cli in commands:
            doctor(cli)
        print("PASS doctor recovery and terminal width")
    controls = [run(cli, ["mcp", "start"], False, False) for cli in commands]
    assert discovery(controls[0]) == discovery(controls[1])
    print("PASS mcp start stdin_tty=False stdout_tty=False")
    for tty_in, tty_out in cases:
        args = ["mcp", "start"] if tty_in and tty_out else ["mcp"]
        for cli, expected in zip(commands, controls):
            assert run(cli, args, tty_in, tty_out) == expected, (cli, args, tty_in, tty_out)
            if tty_in != tty_out:
                assert run(cli, ["mcp", "start"], tty_in, tty_out) == expected
        print(f"PASS stdio stdin_tty={tty_in} stdout_tty={tty_out}")


if __name__ == "__main__":
    main()
