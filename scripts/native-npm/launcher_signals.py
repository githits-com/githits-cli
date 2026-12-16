"""Drive the staged Node launcher and its test executable in a private session."""

import fcntl
import os
import pty
import select
import signal
import subprocess
import sys
import termios

node, entry = sys.argv[1:]
# The staged test copies Node into the native executable slot. Count the
# interrupts reaching it before and after the simulated host exits.
child = """
let interrupts = 0;
process.on("SIGINT", () => {
  if (++interrupts === 1) console.log("RECHECK");
  else process.exit(77);
});
process.on("SIGTERM", () => process.exit(interrupts === Number(process.argv[1]) ? 23 : 78));
console.log("READY");
setInterval(() => {}, 60000);
"""


def expect_line(proc, text):
    assert select.select([proc.stdout], [], [], 5)[0], text
    line = proc.stdout.readline().strip()
    assert line == text, (text, line, proc.poll())


def foreground():
    os.setsid()
    fcntl.ioctl(0, termios.TIOCSCTTY, 0)
    os.tcsetpgrp(0, os.getpgrp())


def terminal(keypress):
    master, slave = pty.openpty()
    mode = termios.tcgetattr(slave)
    mode[3] &= ~termios.ECHO
    termios.tcsetattr(slave, termios.TCSANOW, mode)
    # Observe the end of the launcher's SIGINT turn before testing SIGTERM.
    observer = 'process.once("SIGINT",()=>setImmediate(()=>console.log("RESUMED")))'
    proc = subprocess.Popen(
        [node, "--import", "data:text/javascript," + observer, entry, "-e", child, "1" if keypress else "0"],
        stdin=slave, stdout=subprocess.PIPE, bufsize=0, preexec_fn=foreground,
    )
    try:
        expect_line(proc, b"READY")
        # Force the launcher to handle the same key after the child has
        # entered the recheck. A second delivery exits the child with 77.
        if keypress:
            proc.send_signal(signal.SIGSTOP)
            assert os.WIFSTOPPED(os.waitpid(proc.pid, os.WUNTRACED)[1])
            os.write(master, b"\x03")
            expect_line(proc, b"RECHECK")
            proc.send_signal(signal.SIGCONT)
        else:
            # Even a signal sent to the wrapper alone stays there on a TTY.
            proc.send_signal(signal.SIGINT)
        expect_line(proc, b"RESUMED")
        proc.terminate()
        code = proc.wait(timeout=5)
        assert code == 23, code
    finally:
        if proc.poll() is None:
            os.killpg(proc.pid, signal.SIGKILL)
            proc.wait()
        os.close(slave)
        os.close(master)


terminal(True)
terminal(False)
for sig in (signal.SIGINT, signal.SIGTERM):
    # A supervisor with piped stdin signals only the wrapper. The child
    # must receive the signal and its termination must propagate back.
    proc = subprocess.Popen(
        [node, entry, "-e", 'console.log("READY"); setInterval(()=>{},60000)'],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, start_new_session=True,
    )
    try:
        expect_line(proc, b"READY")
        proc.send_signal(sig)
        assert proc.wait(timeout=5) == -sig
    finally:
        if proc.poll() is None:
            os.killpg(proc.pid, signal.SIGKILL)
            proc.wait()
