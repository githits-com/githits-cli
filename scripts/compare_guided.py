"""Interactive setup comparison. Only synthetic homes, local agents and keyboard input."""

import errno
import os
from pathlib import Path
import pty
import re
import select
import shutil
import signal
import subprocess
import sys
import tempfile
import termios

from compare_uninstall import snapshot


ENTER = b"\r"
DOWN = b"\x1b[B"
INTERRUPT = b"\x03"
EOF = b"\x04"
ROUTE = "How would you like"
SCOPE = "Where should"
PICK = "Select which tools"
GUIDANCE = "Install supporting"
CONFIRM = "Continue with GitHits setup?"
HOST = "Complete sign-in now?"
RUN = "Run this command?"
SKILLS = "Select which agents"
INSTALL = "Install CLI skills for these agents?"
ANSI = re.compile(rb"\x1b\[[0-9;?]*[a-zA-Z]")


def drive(cli, home, args, prompts, width=80, shell=False):
    base = home.parent
    env = dict(HOME=str(home), PATH=str(base / "bin"), TMPDIR=str(base),
               XDG_CONFIG_HOME=str(home / ".config"), GITHITS_AUTH_STORAGE="file",
               GITHITS_ACCOUNTS_URL="http://127.0.0.1:1", GITHITS_MCP_URL="http://127.0.0.1:1",
               npm_lifecycle_event="npx", NO_COLOR="1", TERM="xterm")
    if (home / ".config/githits/config.toml").exists():
        del env["GITHITS_AUTH_STORAGE"]
    if (home / "bad-storage").exists():
        env["GITHITS_AUTH_STORAGE"] = "invalid"
    master, slave = pty.openpty()
    termios.tcsetwinsize(slave, (24, width))
    if shell:
        cli = ["/bin/sh", "-c", 'trap ":" INT; "$@"; echo "shell-status=$?"', "test", *cli]
    output = bytearray()

    def read():
        assert select.select([master], [], [], 12)[0], output[-400:]
        try:
            chunk = os.read(master, 16384)
        except OSError as error:
            if error.errno != errno.EIO:
                raise
            return False
        output.extend(chunk)
        return bool(chunk)

    try:
        with subprocess.Popen([*cli, "init", *args], env=env, cwd=base / "project",
                              stdin=slave, stdout=slave, stderr=slave) as child:
            os.close(slave)
            try:
                for label, key in prompts:
                    start = len(output)
                    while not re.search(rb"\? +" + re.escape(label.encode()), output[start:]):
                        if not read():
                            calls = home / "calls"
                            raise AssertionError((label, output[-500:], calls.read_text() if calls.exists() else ""))
                    if label == "Continue with browser" and (home / "edit-skill").exists():
                        (home / ".agents/skills/githits-package/references/package.md").write_text("edited")
                    os.write(master, key)
                while read():
                    pass
                _, raw = os.waitpid(child.pid, 0)
                child.returncode = os.waitstatus_to_exitcode(raw)
                if child.returncode == -signal.SIGINT:
                    assert os.WIFSIGNALED(raw) and os.WTERMSIG(raw) == signal.SIGINT
            finally:
                if child.poll() is None:
                    child.kill()
    finally:
        os.close(master)
    assert b"private-sentinel" not in output
    assert not re.search(rb"\x1b\[[;0-9]*3[1-7]m", output)
    return child.returncode, ANSI.sub(b"", output).decode().replace("\r", "")


def hosts(binaries):
    for name in ("kilo", "opencode"):
        script = binaries / name
        script.write_text("""#!/bin/sh
name=${0##*/}
interrupt_check() {
    kill -INT "$PPID"
    : < "$TMPDIR/until-cancelled"
    exit 1
}
[ "$1" = --version ] && { echo fixture; exit 0; }
echo "$name $*" >> "$HOME/calls"
if [ -f "$HOME/confirmed" ] && [ "$name" = opencode ] && [ "$3" = list ]; then
    echo 'GitHits authenticated'
    echo 'https://mcp.githits.com'
    exit 0
fi
if [ -f "$HOME/initial" ] && [ "$3" = "$(/bin/cat "$HOME/initial")" ]; then
    interrupt_check
fi
case "$*" in
  'mcp auth --help') echo "$name mcp auth list"; echo "$name mcp auth [name]";;
  'mcp auth list')
    if [ -f "$HOME/recheck" ] && [ -f "$HOME/ran" ]; then
        interrupt_check
    fi
    echo 'GitHits not authenticated'
    echo 'https://mcp.githits.com';;
  'mcp auth GitHits') echo "$name" > "$HOME/ran"; [ -f "$HOME/interrupt" ] && exit 130; exit 0;;
  *) exit 2;;
esac
""")
        script.chmod(0o755)


def exercise(cli, case, flags, rounds, width=80, shell=False):
    with tempfile.TemporaryDirectory() as root:
        base = Path(root).resolve()
        home, cwd, binaries = (base / name for name in ("home", "project", "bin"))
        for directory in (home, cwd, binaries):
            directory.mkdir()
        (binaries / "which").symlink_to("/usr/bin/which")
        (binaries / "stty").symlink_to(shutil.which("stty"))
        if case.startswith("host"):
            hosts(binaries)
            if "initial" in case or "recheck" in case:
                # A child can exit before the OS delivers its SIGINT. No writer
                # opens this FIFO, so the parent must cancel the in-flight check.
                os.mkfifo(base / "until-cancelled")
            if "initial" in case:
                (home / "initial").write_text("--help" if "help" in case else "list")
            if "confirmed" in case:
                (home / "confirmed").touch()
            if "interrupt" in case:
                (home / "interrupt").touch()
            if "recheck" in case:
                (home / "recheck").touch()
        if "failed" in case or case in ("blocked", "all-blocked"):
            (home / ".cursor").mkdir()
            (home / ".cursor/mcp.json").write_text("{private-sentinel")
        if case == "all-blocked":
            config = home / ".cline/data/settings/cline_mcp_settings.json"
            config.parent.mkdir(parents=True)
            config.write_text("{private-sentinel")
        if case == "recovery":
            (home / "bad-storage").touch()
        if case in ("bad-file", "bad-type", "unreadable", "skills-recovery"):
            if case == "skills-recovery":
                (home / ".cursor").mkdir()
            settings = home / ".config/githits/config.toml"
            settings.parent.mkdir(parents=True)
            if case in ("unreadable", "skills-recovery"):
                settings.mkdir()
            else:
                value = '42' if case == "bad-type" else '"invalid"'
                settings.write_text(f'[auth]\nstorage={value}\n')
        if case in ("basic", "shared", "blocked", "local", "skills", "recovery", "bad-file", "bad-type", "unreadable"):
            (home / ".cline/data/settings").mkdir(parents=True)
        if case in ("basic", "shared", "skills"):
            (home / ".cursor").mkdir()
        if case == "verify-skills":
            (home / ".cursor").mkdir()
            (home / "edit-skill").touch()
            for skill in ("githits-code", "githits-package"):
                shutil.copytree(Path("skills") / skill, home / ".agents/skills" / skill)
        if case == "antigravity":
            (home / ".gemini/antigravity").mkdir(parents=True)
        if case == "project":
            (home / ".kiro").mkdir()
        if case == "manual":
            (home / ("Library/Application Support/Claude" if sys.platform == "darwin"
                     else ".config/Claude")).mkdir(parents=True)
        if case == "skills":
            (home / ".cursor/mcp.json").write_text("{private-sentinel")
        original = snapshot(base)
        results = []
        for prompts in rounds:
            if results and case == "shared":
                # Restore MCP on a rerun with the shared skill already installed.
                (home / ".cline/data/settings/cline_mcp_settings.json").unlink()
            code, text = drive(cli, home, flags, prompts, width, shell)
            results.append((code, text, snapshot(base), original))
        return results


def compare_guided(commands):
    typescript, native = commands
    default = [(ROUTE, ENTER), (SCOPE, ENTER), (PICK, ENTER), (GUIDANCE, ENTER), (CONFIRM, ENTER)]
    remote = ["--remote", "--no-guidance"]
    tools = [(SCOPE, ENTER), (PICK, ENTER), (CONFIRM, ENTER)]
    skills = [(ROUTE, DOWN * 2 + ENTER), (SCOPE, ENTER), (SKILLS, ENTER)]
    skip = ["--skip-login"]

    def compare(case, flags, rounds, markers, status=0, width=80, unchanged=False):
        left = exercise(typescript, case, flags, rounds, width)
        right = exercise(native, case, flags, rounds, width)
        for i, ((ts, control, expected, _), (rs, output, actual, original)) in enumerate(zip(left, right)):
            assert ts == rs == status, (case, i, ts, rs, output[-240:])
            differences = [p for p in actual.keys() | expected.keys()
                           if actual.get(p, False) != expected.get(p, False)]
            assert not differences, (case, i, [
                (str(p), expected.get(p), actual.get(p)) for p in differences])
            if unchanged:
                assert actual == original, case
            for marker in markers[i]:
                for text in (control, output):
                    assert marker in " ".join(text.split()), (case, marker, text[-320:])
            # Prompt widgets differ. Compare the final instructions exactly.
            if "\n  Next Steps\n" in control:
                assert control.split("\n  Next Steps\n")[-1] == output.split("\n  Next Steps\n")[-1], case
        return right[-1]

    compare("basic", skip, [default, default[:2]],
            [["Skills and instructions: Grok Build (Cursor), Cline CLI", "2 tools configured"],
             ["MCP tools to configure: none", "Skills and instructions: none", "Nothing to change", "verification only"]])
    mcp_only = [*default[:3], (GUIDANCE, DOWN + ENTER), default[-1]]
    _, summary, _, _ = compare("shared", skip, [default, mcp_only],
                               [["GitHits skills in"], ["MCP only", "1 tool configured"]])
    assert "GitHits skills in" not in summary
    compare("basic", skip, [mcp_only],
            [["MCP only", "MCP transport: remote MCP at https://mcp.githits.com Skills and instructions: none"]], width=48)
    compare("basic", skip, [[*default[:2], (PICK, b"i\r")]],
            [["Nothing selected"]], unchanged=True)
    compare("basic", skip, [[*default[:-1], (CONFIRM, b"n\r")]],
            [["Setup cancelled. No changes made."]], unchanged=True)
    compare("basic", skip, [[(ROUTE, DOWN * 3 + ENTER)]],
            [["npx -y githits@latest init"]], unchanged=True)
    compare("empty", skip, [default[:2]], [["No supported AI coding tools"]], unchanged=True)
    compare("manual", skip, [default[:3]], [["External action required"]], unchanged=True)
    compare("manual", skip, [[*default[:2], (PICK, b" \r")]], [["Nothing selected"]], unchanged=True)
    _, skipped, _, _ = compare("blocked", remote + skip, [tools],
                                [["settings unreadable", "Skipped Grok Build (Cursor): `~/.cursor/mcp.json`", "Fix the file, then run setup again:", "npx -y githits@latest init --remote --no-guidance --skip-login", "1 tool configured"]])
    assert "Skipped Grok Build (Cursor):" in skipped and "Grok Build (Cursor): Could not check Grok Build (Cursor)" not in skipped
    for cli in commands:
        code, text, tree, original = exercise(cli, "all-blocked", remote + skip, [tools[:2]])[0]
        assert code == 0 and tree == original
        assert "--skip-login\n\n  Skipped Cline CLI:" in text
        assert "--skip-login\n\n  Nothing selected, no changes made." in text
    _, narrow, _, _ = compare("antigravity", remote + skip, [tools],
                                 [["Complete sign-in in Google Antigravity:"]], width=40)
    assert "  Complete sign-in in\n  Google Antigravity:" in narrow
    compare("project", ["--remote", "--project", *skip], [default[2:]],
            [["Scope: Project", "Kiro", "project config"]])
    compare("project", skip, [[default[0], (SCOPE, DOWN + ENTER), *default[2:]]],
            [["Scope: Project", "Kiro"]])
    compare("skills", skip, [[*skills, (INSTALL, ENTER)], skills],
            [["references/code-and-docs.md", "references/package.md", "CLI skills installed"],
             ["CLI skills installed"]])
    _, _, changed, _ = compare("verify-skills", [], [[*skills, ("Continue with browser", DOWN + ENTER)]],
                               [["CLI skill or instruction verification failed."]], 1)
    assert changed[Path("home/.agents/skills/githits-package/references/package.md")] == b"edited"
    compare("skills", ["--no-guidance", *skip], [skills[:1]],
            [["CLI setup requires supporting skills"]], 1, unchanged=True)
    compare("empty", skip, [skills[:2]], [["No coding agents with supported skill folders"]], unchanged=True)
    compare("local", ["--local", "--no-guidance"], [[*tools, ("Continue with browser", DOWN + ENTER)]],
            [["Sign-in skipped", "local stdio MCP"]])
    local = ["--local", "--no-guidance"]
    compare("unreadable", local, [[*tools, ("Authentication failed", ENTER),
                                 ("Authentication failed", DOWN + ENTER)]],
            [["Retry sign in", "Continue setup without signing in"]])
    for case in ("recovery", "bad-file", "bad-type"):
        setting = "`GITHITS_AUTH_STORAGE`" if case == "recovery" else "`auth.storage` in `~/.config/githits/config.toml`"
        ssh = " --no-browser --port 49152" if case == "bad-type" else ""
        for flags, prompts in ((local, tools), ([*local, "--yes"], [])):
            flags = [*flags, *ssh.split()]
            _, text, _, _ = compare(case, flags, [prompts],
                [[f"Sign-in skipped: {setting}", 'Set it to "keychain" or "file"',
                  f'Set {setting} to "keychain" or "file"', f"npx -y githits@latest login{ssh}", "1 tool configured"]])
            assert "Retry sign in" not in text and text.count(f"npx -y githits@latest login{ssh}") == 2
    _, recovery, _, _ = compare("skills-recovery", [], [[*skills, (INSTALL, ENTER),
                                    ("Authentication failed", DOWN + ENTER)]],
                               [["Retry sign in", "You can still install the CLI skills", "CLI skills installed"]])
    assert "You can still install the CLI skills" in recovery and "still configure MCP" not in recovery
    for key, status in ((EOF, 0), (INTERRUPT, -signal.SIGINT), (DOWN * 2 + ENTER, 0)):
        _, cancellation, after, before = compare("local", local, [[*tools, ("Continue with browser", key)]],
                                                  [["Setup cancelled. No changes made to your tools."]], status)
        # Both session checks can create the empty storage directory.
        after.pop(Path("home/.githits"), None)
        assert after == before
        assert "No changes made to your tools." in cancellation
        compare("unreadable", local, [[*tools, ("Authentication failed", key)]],
                [["No changes made to your tools."]], status, unchanged=True)
    for key, status in ((EOF, 0), (INTERRUPT, -signal.SIGINT)):
        for i, (label, _) in enumerate(default):
            compare("basic", skip, [[*default[:i], (label, key)]],
                    [["Setup cancelled. No changes made."]], status, unchanged=True)

    for failed in (False, True):
        case = "host-failed" if failed else "host"
        review = [tools[0], (PICK, b"a\r" if failed else ENTER), tools[2]]
        for before, prompt in (([], HOST), ([(HOST, ENTER)], RUN), ([(HOST, ENTER), (RUN, ENTER)], RUN)):
            for key, status in ((EOF, int(failed)), (INTERRUPT, -signal.SIGINT)):
                _, _, tree, _ = compare(case, remote, [[*review, *before, (prompt, key)]],
                                        [["Sign-in cancelled.", "kilo mcp auth GitHits"]], status)
                calls = tree[Path("home/calls")]
                assert calls.count(b"mcp auth GitHits") == int(len(before) == 2)
            code, text, _, _ = exercise(native, case, remote, [[*review, *before, (prompt, b"\x1b")]])[0]
            assert code == int(failed) and "Sign-in cancelled." in text
        checks = [b"opencode mcp auth --help", b"opencode mcp auth list",
                  b"kilo mcp auth --help", b"kilo mcp auth list"]
        for phase, count in (("initial-help", 1), ("initial-status", 2), ("initial-confirmed", 4)):
            _, text, tree, _ = compare(case + "-" + phase, remote, [review],
                                        [["Sign-in cancelled.", "kilo mcp auth GitHits"]], int(failed))
            pending = "Kilo Code" if phase == "initial-confirmed" else "each tool"
            assert f"Complete sign-in in {pending}:" in text
            assert ("opencode mcp auth GitHits" in text) == (phase != "initial-confirmed")
            calls = tree[Path("home/calls")].splitlines()
            assert calls == checks[:count], calls
        for phase in ("interrupt", "recheck"):
            _, _, tree, _ = compare(case + "-" + phase, remote,
                                    [[*review, (HOST, ENTER), (RUN, ENTER)]],
                                    [["Sign-in cancelled.", "kilo mcp auth GitHits"]], int(failed))
            assert b"kilo mcp auth GitHits" not in tree[Path("home/calls")]
        _, _, tree, _ = compare(case, remote, [[*review, (HOST, DOWN + ENTER)]],
                                [["Show instructions"]], int(failed))
        assert b"mcp auth GitHits" not in tree[Path("home/calls")]

    for case, flags, steps in [("basic", skip, [(ROUTE, INTERRUPT)]),
                               ("host", remote, [*tools, (HOST, ENTER), (RUN, ENTER), (RUN, INTERRUPT)])]:
        code, text, _, _ = exercise(native, case, flags, [steps], shell=True)[0]
        assert code == 0 and "shell-status=130" in text
    print("PASS guided setup, direct skills, hosted consent, retries and interruption")
