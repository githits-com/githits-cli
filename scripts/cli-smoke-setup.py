"""Compare the built TypeScript CLI and native setup in isolated agent homes."""

from copy import deepcopy
import errno
import json
import os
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


def terminal(stack, size):
    import pty
    import termios

    master, slave = pty.openpty()
    slave = stack.enter_context(os.fdopen(slave, "r+b", buffering=0))
    stream = stack.enter_context(os.fdopen(master, "r+b", buffering=0))
    mode = termios.tcgetattr(slave)
    mode[3] &= ~termios.ECHO
    termios.tcsetattr(slave, termios.TCSANOW, mode)
    termios.tcsetwinsize(slave, size)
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


def run(cli, args, tty_in, tty_out, color=False, size=(24, 48)):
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
        master, slave = terminal(stack, size) if tty_in or tty_out else (None, None)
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


def main():
    if not __debug__:
        raise RuntimeError("Run setup comparisons with Python assertions enabled")
    node = subprocess.check_output(["node", "-p", "process.execPath"], text=True).strip()
    typescript = [node, str(Path("dist/cli.js").resolve(strict=True))]
    native = [str(Path(sys.argv[1]).resolve(strict=True))]
    cases = [(False, False)]
    if os.name != "nt":
        cases.extend([(True, False), (False, True), (True, True)])
        for size, color in [
            ((24, 0), False), ((0, 48), False), ((24, 32), False),
            ((24, 48), False), ((24, 48), True), ((24, 80), False), ((24, 180), False),
        ]:
            expected = run(typescript, ["mcp"], True, True, color, size)
            if color:
                assert b"\x1b[1m\x1b[36mClaude Code" in expected
            else:
                assert b"\x1b" not in expected
            assert run(native, ["mcp"], True, True, color, size) == expected
            print(f"PASS terminal setup size={size} color={color}")

    commands = (typescript, native)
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
