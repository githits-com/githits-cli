"""Compare the built TypeScript CLI and native setup in isolated agent homes."""

from copy import deepcopy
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
        config = home / ".mcp.json"
        original = '{"mcpServers":{"GitHits":{"command":"npx","args":["-y","githits@latest","mcp","start"]}}}'
        if "--project" in args:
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
        with subprocess.Popen([*cli, *args], cwd=root, env=env, stdin=slave,
                              stdout=slave, stderr=subprocess.PIPE) as child:
            slave.close()
            try:
                output = b""
                for prompt, answer in [*prompts, (expected, None)]:
                    while prompt not in output:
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


def main():
    if not __debug__:
        raise RuntimeError("Run setup comparisons with Python assertions enabled")
    node = subprocess.check_output(["node", "-p", "process.execPath"], text=True).strip()
    typescript = [node, str(Path("dist/cli.js").resolve(strict=True))]
    native = [str(Path(sys.argv[1]).resolve(strict=True))]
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
                          b"Setup cancelled. No changes made.", status)
            cancel_prompt(typescript, ["uninstall"],
                          [(b"What should GitHits be removed from?", key)],
                          b"Uninstall cancelled. No changes made.", status)
        cancel_prompt(typescript, setup, [*steps[:-1], (steps[-1][0], b"n\r")],
                      b"Setup cancelled. No changes made.")
        cancel_prompt(typescript, ["uninstall", "--project"],
                      [(b"Remove GitHits MCP config", b"\x03")],
                      b"Uninstall cancelled. No changes made.", interrupted)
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
