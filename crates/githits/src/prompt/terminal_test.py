"""Drive the unit test executable only. No CLI command or agent runs."""
import os
import subprocess
import sys
import time
import tempfile

command = [sys.argv[1], "--exact", sys.argv[2], "--nocapture"]
os.environ["NO_COLOR"] = "1"


def exercise(case, send, receive):
    if case == "success":
        receive(b"cancel")
        for key in [b"\x1b[B", b"k"]:
            send(key)
            receive(b"cancel")
        send(b"\r")
        receive(b"cancel")
        for key in [b"j", b" "]:
            send(key)
            receive(b"cancel")
        send(b"\r")
        receive(b"(Y/n)")
        send(b"not today\r")
        receive(b"Type y or n, then press Enter.")
        send(b"\x7f" * len("t today") + b"\r")
        receive(b"(y/N)")
        send(b"yes\x15\r")
        receive(b"    No")
    else:
        receive(b"cancel")
        if case == "child":
            time.sleep(0.35)  # let the short-lived child exit during the read
        send({"escape": b"\x1b", "queued": b"\x1b", "ctrl-c": b"\x03", "eof": b"\x04", "child": b"\r"}[case])


def unix(case):
    import fcntl
    import struct
    import pty
    import select
    import termios
    import tty

    master, slave = pty.openpty()
    fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 24, 80, 0, 0))
    # macOS sets PENDIN on a canonical-mode transition, including a plain
    # tcsetattr restore. Establish the baseline after the same transition.
    original = termios.tcgetattr(slave)
    tty.setraw(slave, termios.TCSADRAIN)
    termios.tcsetattr(slave, termios.TCSADRAIN, original)
    before = termios.tcgetattr(slave)
    output = bytearray()

    def receive(text):
        start = len(output)
        while text not in output[start:]:
            assert select.select([master], [], [], 4)[0], (text, output[-500:])
            output.extend(os.read(master, 8192))

    def send(data):
        deadline = time.monotonic() + 4
        while termios.tcgetattr(slave)[3] & termios.ICANON:
            assert time.monotonic() < deadline, (case, output[-500:])
            time.sleep(0.001)
        os.write(master, data)

    try:
        if case == "queued":
            # An Enter typed during detection must not accept a later question.
            os.write(master, b"\r")
            assert select.select([slave], [], [], 4)[0]
        with subprocess.Popen(command, stdin=slave, stdout=slave, stderr=slave) as child:
            try:
                if case == "redraw":
                    receive(b"First frame")
                    send(b"j")
                    receive(b"Second frame")
                    assert not termios.tcgetattr(slave)[3] & termios.ISIG, "signals enabled during redraw"
                    os.write(master, b"\x03")
                else:
                    exercise(case, send, receive)
                assert child.wait(timeout=5) == 0, case
                while select.select([master], [], [], 0)[0]:
                    output.extend(os.read(master, 8192))
                assert before == termios.tcgetattr(slave)
                assert output.count(b"\x1b[?25l") == output.count(b"\x1b[?25h") > 0
                assert b"\x1b[1;36m" not in output
            finally:
                if child.poll() is None:
                    child.kill()
    finally:
        os.close(slave)
        os.close(master)


def windows(case):
    """Attach the Rust test child to a Windows console, even under redirected CI."""
    import ctypes as c
    from ctypes import wintypes as w
    from contextlib import ExitStack
    import msvcrt
    import queue
    import threading

    class StartupInfoEx(c.Structure):
        _fields_ = [
            ("cb", w.DWORD), ("reserved", w.LPWSTR), ("desktop", w.LPWSTR),
            ("title", w.LPWSTR), ("dimensions", w.DWORD * 7), ("flags", w.DWORD),
            ("show", w.WORD),
            ("reserved_size", w.WORD), ("reserved_data", c.c_void_p),
            ("stdin", w.HANDLE), ("stdout", w.HANDLE), ("stderr", w.HANDLE),
            ("attributes", c.c_void_p),
        ]

    class ProcessInfo(c.Structure):
        _fields_ = [("process", w.HANDLE), ("thread", w.HANDLE),
                    ("pid", w.DWORD), ("tid", w.DWORD)]

    api = c.WinDLL("kernel32", use_last_error=True)

    def check(ok):
        if not ok:
            raise c.WinError(c.get_last_error())

    with ExitStack() as cleanup:
        reader, writer = os.pipe()
        output, console_out = os.pipe()
        for fd in [reader, writer, output, console_out]:
            cleanup.callback(os.close, fd)
        console = w.HANDLE()
        size = 100 | (24 << 16)  # COORD passed by value
        result = api.CreatePseudoConsole(
            size, w.HANDLE(msvcrt.get_osfhandle(reader)),
            w.HANDLE(msvcrt.get_osfhandle(console_out)), 0, c.byref(console))
        assert result == 0, hex(result)
        cleanup.callback(api.ClosePseudoConsole, console)

        # ConPTY can block during close unless its output is drained concurrently.
        data = queue.Queue()

        def drain():
            try:
                while chunk := os.read(output, 8192):
                    data.put(chunk)
            except OSError:
                pass

        threading.Thread(target=drain, daemon=True).start()
        def holders(label):
            api.CreateFileW.restype = w.HANDLE
            directory = w.HANDLE(api.CreateFileW(os.environ["HOME"], 128, 7, None, 3, 0x02000000, None))
            check(directory.value != w.HANDLE(-1).value)
            ios = (c.c_size_t * 2)()
            ids = (c.c_size_t * 64)()
            status = c.WinDLL("ntdll").NtQueryInformationFile(directory, ios, ids, c.sizeof(ids), 47)
            check(api.CloseHandle(directory))
            api.OpenProcess.restype = w.HANDLE
            names = []
            for pid in ids[1:1+ids[0]]:
                proc = w.HANDLE(api.OpenProcess(0x1000, False, pid))
                name = c.create_unicode_buffer(512)
                if proc:
                    api.QueryFullProcessImageNameW(proc, 0, name, c.byref(w.DWORD(512)))
                    check(api.CloseHandle(proc))
                names.append((pid, os.path.basename(name.value)))
            print("ConPTY holders", label, status, names, file=sys.stderr, flush=True)

        if case == "guided":
            os.chdir(os.path.dirname(__file__))
            holders("before Rust child")

        length = c.c_size_t()
        api.InitializeProcThreadAttributeList(None, 1, 0, c.byref(length))
        attrs = c.create_string_buffer(length.value)
        check(api.InitializeProcThreadAttributeList(attrs, 1, 0, c.byref(length)))
        cleanup.callback(api.DeleteProcThreadAttributeList, attrs)
        pseudo_console_attribute = 0x00020016
        check(api.UpdateProcThreadAttribute(attrs, 0, pseudo_console_attribute,
                                            console, c.sizeof(console), None, None))
        info = StartupInfoEx()
        info.cb = c.sizeof(info)
        info.attributes = c.addressof(attrs)
        child = ProcessInfo()
        args = c.create_unicode_buffer(subprocess.list2cmdline(command))
        extended_startup = 0x00080000
        # Do not let the test runner's pipes override the pseudoconsole.
        # Only this launcher process is affected. Its drain thread uses a
        # separate pipe and never touches the standard handles.
        api.GetStdHandle.restype = w.HANDLE
        with ExitStack() as restore:
            for stream in (-10, -11, -12):  # STD_INPUT, STD_OUTPUT, STD_ERROR
                previous = api.GetStdHandle(stream)
                check(api.SetStdHandle(stream, None))
                restore.callback(api.SetStdHandle, stream, w.HANDLE(previous))
            check(api.CreateProcessW(None, args, None, None, False, extended_startup,
                                     None, os.environ["HOME"] if case == "guided" else None, c.byref(info), c.byref(child)))
        process = w.HANDLE(child.process)
        cleanup.callback(api.CloseHandle, process)
        api.CloseHandle(w.HANDLE(child.thread))
        transcript = bytearray()

        def receive(text):
            start = len(transcript)
            while text not in transcript[start:]:
                try:
                    transcript.extend(data.get(timeout=5))
                except queue.Empty:
                    raise AssertionError((case, text, transcript[-500:])) from None

        try:
            receive(b"cancel")
            if case == "guided":
                os.write(writer, b"\x03")
            elif case == "success":
                # ConPTY sends only changed cells on redraw. Synchronize on the
                # following question instead of expecting duplicate hint lines.
                os.write(writer, b"\x1b[Bk\r")
                receive(b"Space toggle")
                os.write(writer, b"j \r")
                receive(b"(Y/n)")
                os.write(writer, b"n\r")
                receive(b"(y/N)")
                os.write(writer, b"yes\x15\r")
            else:
                os.write(writer, {"escape": b"\x1b", "color": b"\x1b", "ctrl-c": b"\x03"}[case])
            assert api.WaitForSingleObject(process, 5000) == 0, case
            status = w.DWORD()
            check(api.GetExitCodeProcess(process, c.byref(status)))
            assert status.value == (130 if case == "guided" else 0), (case, status.value)
            if case == "guided":
                holders("after Rust child exit 130")
        finally:
            if api.WaitForSingleObject(process, 0) != 0:
                api.TerminateProcess(process, 1)


for scenario in ["success", "escape", "ctrl-c", "eof", "child", "redraw", "queued", "pipe", "color"]:
    os.environ["GITHITS_PROMPT_TEST_CHILD"] = scenario
    if scenario == "color":
        if sys.platform == "win32":
            os.environ.pop("NO_COLOR")
            windows(scenario)
    elif scenario == "pipe":
        subprocess.run(command, stdin=subprocess.PIPE, timeout=5, check=True)
    elif sys.platform != "win32":
        unix(scenario)
    elif scenario in ("success", "escape", "ctrl-c"):
        windows(scenario)

if sys.platform == "win32":
    with tempfile.TemporaryDirectory() as root:
        os.chdir(root)
        os.environ.update(HOME=root, USERPROFILE=root, APPDATA=root, LOCALAPPDATA=root,
                          GITHITS_PROMPT_TEST_CHILD="guided", NO_COLOR="1", PATH=root)
        try:
            windows("guided")
        finally:
            os.chdir(os.path.dirname(__file__))
