"""Exercise installed entry points with real pipes, npm wrappers and signals."""

import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import time

windows = os.name == "nt"
version, kind, runtime, *command = sys.argv[1:]
home = Path.cwd()
trace = home / "entry.json"
observer = home / "entry.cjs"
# Observe the JS entry and the native process it spawns without modifying either package.
observer.write_text("""
const fs = require("node:fs");
const path = require("node:path");
const entry = fs.realpathSync(process.argv[1]);
if (path.basename(entry) === "cli.js") {
  const record = (child, childArgs) => {
    fs.writeFileSync("entry.tmp", JSON.stringify({
      entry, pid:process.pid, child, childArgs, args:process.argv.slice(2), cwd:process.cwd()
    }));
    fs.renameSync("entry.tmp","entry.json");
  };
  if (process.env.REHEARSAL_RUNTIME === "js") record();
  const cp = require("node:child_process");
  const spawn = cp.spawn;
  cp.spawn = (...args) => {
    const child = spawn(...args);
    // Let the launcher register signal handlers before reporting its PID.
    queueMicrotask(() => record(child.pid, args[1]));
    child.once("exit", (code, signal) => fs.writeFileSync("child-status.json", JSON.stringify({code,signal})));
    return child;
  };
  require("node:module").syncBuiltinESMExports();
}
""")
os.environ["REHEARSAL_RUNTIME"] = runtime
os.environ["NODE_OPTIONS"] = f'--require "{observer.as_posix()}"'


def observed(args):
    # The native child can respond before spawn() returns to the launcher.
    deadline = time.monotonic() + 5
    while not trace.exists():
        assert time.monotonic() < deadline, "Missing launcher record"
        time.sleep(0.02)
    record = json.loads(trace.read_text(encoding="utf-8"))
    trace.unlink()
    assert ("child" in record) == (runtime == "native"), record
    if runtime == "native":
        assert record["childArgs"] == args, record
    assert Path(record["entry"]).is_relative_to(home / ("cache" if kind == "npx" else "prefix"))
    assert record["args"] == args and Path(record["cwd"]) == home, record
    return record


def require_exit(pid):
    if windows:
        import ctypes
        from ctypes import wintypes
        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel.OpenProcess.restype = wintypes.HANDLE
        handle = kernel.OpenProcess(0x100000, False, pid)  # SYNCHRONIZE
        if not handle:
            assert ctypes.get_last_error() == 87  # process already gone
            return
        try:
            assert kernel.WaitForSingleObject(wintypes.HANDLE(handle), 5000) == 0
        finally:
            kernel.CloseHandle(wintypes.HANDLE(handle))
        return
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            return
        time.sleep(0.02)
    raise AssertionError(f"Process {pid} survived shutdown")


def check_shutdown(entry):
    require_exit(entry["pid"])
    if runtime == "native":
        require_exit(entry["child"])


def stop(method):
    args = ["mcp", "start"]
    if method == "terminal" and not windows:
        import fcntl
        import pty
        import termios
        master, slave = pty.openpty()
        attrs = termios.tcgetattr(slave)
        attrs[3] &= ~termios.ECHO
        termios.tcsetattr(slave, termios.TCSANOW, attrs)
        def attach():
            os.setsid()
            fcntl.ioctl(slave, termios.TIOCSCTTY, 0)
            os.tcsetpgrp(slave, os.getpgrp())
        options = dict(pass_fds=(slave,), preexec_fn=attach)
    else:
        options = {}
    proc = subprocess.Popen([*command, *args], stdin=subprocess.PIPE, stdout=subprocess.PIPE, **options)
    try:
        proc.stdin.write(json.dumps({
            "jsonrpc": "2.0", "id": 1, "method": "initialize",
            "params": {"protocolVersion": "2025-06-18", "capabilities": {},
                       "clientInfo": {"name": "local-check", "version": "1"}},
        }).encode() + b"\n")
        proc.stdin.flush()
        assert json.loads(proc.stdout.readline())["result"]["serverInfo"]["version"] == version
        entry = observed(args)
        if method == "terminal":
            if windows:
                # Ignore the broadcast in the driver only after spawning the
                # command, so the wrapper and its children receive Ctrl-C.
                assert kernel.SetConsoleCtrlHandler(None, True)
                assert kernel.GenerateConsoleCtrlEvent(0, 0)
            else:
                os.write(master, b"\x03")
        elif method == "outer":
            proc.stdin.close()
            proc.terminate()
        elif method == "eof":
            proc.stdin.close()
        else:
            os.kill(entry["pid"], getattr(signal, method))
        try:
            code = proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            if windows and method == "terminal":
                from ctypes import wintypes
                pids = (wintypes.DWORD * 64)()
                n = kernel.GetConsoleProcessList(pids, 64)
                print("diagnostic", {"console_processes": n, "shell": proc.pid in pids[:n],
                      "node": entry["pid"] in pids[:n], "native": entry.get("child") in pids[:n],
                      "python": os.getpid() in pids[:n]}, file=sys.stderr)
                kernel.CreateFileW.restype = wintypes.HANDLE
                console = wintypes.HANDLE(kernel.CreateFileW("CONOUT$", 0x80000000, 3, None, 3, 0, None))
                buf = ctypes.create_unicode_buffer(8192)
                copied = wintypes.DWORD()
                ok = kernel.ReadConsoleOutputCharacterW(console, buf, len(buf), 0, ctypes.byref(copied))
                print("console-success", ok, "console-prompt", "terminate batch" in buf.value.lower(), file=sys.stderr)
                kernel.CloseHandle(console)
                import msvcrt
                pipe = ctypes.create_string_buffer(8192)
                ok = kernel.PeekNamedPipe(wintypes.HANDLE(msvcrt.get_osfhandle(proc.stdout.fileno())), pipe, len(pipe),
                                          ctypes.byref(copied), None, None)
                print("pipe-success", ok, "pipe-prompt", b"terminate batch" in pipe.value.lower(), file=sys.stderr)
            raise
        if method == "eof":
            assert code == 0
        check_shutdown(entry)
        if windows and method == "terminal" and runtime == "native":
            status = json.loads((home / "child-status.json").read_bytes())
            assert status["code"] == code, (status, code)
            print(json.dumps({"child_exit":status,"wrapper_exit":code}), file=sys.stderr)
        assert not proc.stdout.read()
        return code
    finally:
        if method == "terminal" and windows:
            assert kernel.SetConsoleCtrlHandler(None, False)
        if method == "terminal" and not windows:
            os.close(slave)
            os.close(master)
        if proc.poll() is None:
            proc.kill()
            proc.wait()


def terminal(interrupt):
    import errno
    import fcntl
    import pty
    import select
    import termios

    def foreground():
        os.setsid()
        fcntl.ioctl(0, termios.TIOCSCTTY, 0)

    master, slave = pty.openpty()
    args = ["settings", "terms", "accept"]
    proc = subprocess.Popen([*command, *args], stdin=slave, stdout=slave, stderr=slave, preexec_fn=foreground)
    os.close(slave)
    try:
        data = b""
        while b"Accept the GitHits Terms of Service at" not in data:
            assert select.select([master], [], [], 10)[0], "No interactive prompt"
            data += os.read(master, 8192)
        entry = observed(args)
        os.write(master, b"\x03" if interrupt else b"n\n")
        while select.select([master], [], [], 10)[0]:
            try:
                if not os.read(master, 8192):
                    break
            except OSError as exc:
                if exc.errno != errno.EIO:
                    raise
                break
        try:
            code = proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            if windows and method == "terminal":
                from ctypes import wintypes
                pids = (wintypes.DWORD * 64)()
                n = kernel.GetConsoleProcessList(pids, 64)
                print("diagnostic", {"console_processes": n, "shell": proc.pid in pids[:n],
                      "node": entry["pid"] in pids[:n], "native": entry.get("child") in pids[:n],
                      "python": os.getpid() in pids[:n]}, file=sys.stderr)
                kernel.CreateFileW.restype = wintypes.HANDLE
                console = wintypes.HANDLE(kernel.CreateFileW("CONOUT$", 0x80000000, 3, None, 3, 0, None))
                buf = ctypes.create_unicode_buffer(8192)
                copied = wintypes.DWORD()
                ok = kernel.ReadConsoleOutputCharacterW(console, buf, len(buf), 0, ctypes.byref(copied))
                print("console-success", ok, "console-prompt", "terminate batch" in buf.value.lower(), file=sys.stderr)
                kernel.CloseHandle(console)
                import msvcrt
                pipe = ctypes.create_string_buffer(8192)
                ok = kernel.PeekNamedPipe(wintypes.HANDLE(msvcrt.get_osfhandle(proc.stdout.fileno())), pipe, len(pipe),
                                          ctypes.byref(copied), None, None)
                print("pipe-success", ok, "pipe-prompt", b"terminate batch" in pipe.value.lower(), file=sys.stderr)
            raise
        if not interrupt:
            assert code == 0
        check_shutdown(entry)
        if windows and method == "terminal" and runtime == "native":
            status = json.loads((home / "child-status.json").read_bytes())
            assert status["code"] == code, (status, code)
            print(json.dumps({"child_exit":status,"wrapper_exit":code}), file=sys.stderr)
        return code
    finally:
        if proc.poll() is None:
            os.killpg(proc.pid, signal.SIGKILL)
            proc.wait()
        os.close(master)


if windows:
    import ctypes
    import shutil
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    # Own the console before generating Ctrl-C so the runner cannot receive it.
    kernel.FreeConsole()
    assert kernel.AllocConsole()
    # The runner can pass down an ignore-Ctrl-C flag. Clear it for children.
    assert kernel.SetConsoleCtrlHandler(None, False)
    if kind == "npx":
        command[0] = shutil.which("npx.cmd")
args = ["--version", "two words", "café", "a;b", "literal!"]
result = subprocess.run([*command, *args], capture_output=True, timeout=15)
assert result.returncode == 0 and not result.stderr, result.returncode
observed(args)
statuses = {"eof": stop("eof")}
if not windows:
    for method in ["SIGINT", "SIGTERM"]:
        statuses[method] = stop(method)
    statuses["decline"] = terminal(False)
    statuses["promptInterrupt"] = terminal(True)
    assert statuses["promptInterrupt"] != 0
statuses["terminal"] = stop("terminal")
assert statuses["terminal"] != 0
if kind == "npx":
    statuses["outer"] = stop("outer")
    assert statuses["outer"] in (0, 1 if windows else -signal.SIGTERM)
print(json.dumps(statuses))
