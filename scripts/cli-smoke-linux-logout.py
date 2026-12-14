"""Compare Linux logout against a private Secret Service that records prompts."""

import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import textwrap

import dbus
import dbus.service
from dbus.mainloop.glib import DBusGMainLoop
from gi.repository import GLib

DESTINATION = "org.freedesktop.secrets"
ROOT = "/org/freedesktop/secrets"
SERVICE = "org.freedesktop.Secret.Service"
ITEM = "org.freedesktop.Secret.Item"
PROMPT = "org.freedesktop.Secret.Prompt"
PROPERTIES = "org.freedesktop.DBus.Properties"
PROMPT_PATH = ROOT + "/prompt/fixture"
SCOPE = "http://127.0.0.1:51345"
OTHER = SCOPE + "/other"
TS_WARNING = textwrap.fill(
    "The system keychain still holds your OAuth tokens. Unlock it and rerun "
    "your logout command with GITHITS_AUTH_STORAGE=keychain. "
    "Approve any prompt to finish keychain cleanup.", 80
) + "\n"
WARNING = textwrap.fill(
    "Your system keychain still contains part of your GitHits sign-in. "
    "Unlock the keychain and rerun your logout command with `GITHITS_AUTH_STORAGE=keychain`. "
    "Approve any prompts.", 80, break_on_hyphens=False, break_long_words=False
) + "\n"
DUPLICATES = ("duplicate", "duplicate-locked", "duplicate-unlocked")
DUPLICATE_WARNING = textwrap.fill(
    "Your system keychain has duplicate entries for your GitHits sign-in. "
    f"In your keychain manager, remove all entries named `keyring:v1:tokens:{SCOPE}@githits`.", 80, break_on_hyphens=False, break_long_words=False
) + "\n"
INVALID_DOCUMENT = '{"version":2,"tokens":{}}'
REQUIRES_INTERACTION = (
    "locked", "delete-prompt", "relock", "invalid-file",
)


class Item(dbus.service.Object):
    def __init__(self, bus, suffix, kind, scenario, locked=False):
        self.path = f"{ROOT}/collection/fixture/{suffix}"
        super().__init__(bus, self.path)
        self.scenario = scenario
        self.username = f"v1:{kind}:{SCOPE}"
        self.locked = locked
        self.deleted = False

    @dbus.service.method(PROPERTIES, in_signature="ss", out_signature="v")
    def Get(self, interface, name):
        assert (interface, name) == (ITEM, "Locked")
        return dbus.Boolean(self.locked)

    @dbus.service.method(ITEM, out_signature="o")
    def Delete(self):
        print(f"Delete {self.path.rsplit('/', 1)[-1]}", flush=True)
        if self.locked:
            raise dbus.exceptions.DBusException(
                "Item is locked", name="org.freedesktop.Secret.Error.IsLocked"
            )
        if self.scenario == "delete-prompt" and self.username.startswith("v1:tokens:"):
            return PROMPT_PATH
        self.deleted = True
        return "/"


class SecretService(dbus.service.Object):
    def __init__(self, bus, items, scenario):
        super().__init__(bus, ROOT)
        self.items = items
        self.scenario = scenario

    @dbus.service.method(SERVICE, in_signature="sv", out_signature="vo")
    def OpenSession(self, algorithm, _input):
        value = "" if algorithm == "plain" else dbus.ByteArray(bytes([2]))
        return value, ROOT + "/session/fixture"

    @dbus.service.method(SERVICE, in_signature="a{ss}", out_signature="aoao")
    def SearchItems(self, attributes):
        kind = attributes["username"].split(":", 2)[1]
        print(f"Search {kind}", flush=True)
        home = Path(os.environ["HOME"])
        assert (home / ".githits/auth.lock/owner.json").is_file()
        if self.scenario != "active":
            assert_plaintext_cleared(home, invalid_file=self.scenario == "invalid-file")
        matches = [
            item for item in self.items
            if not item.deleted and attributes == {
                "service": "githits", "username": item.username
            }
        ]
        unlocked = [item.path for item in matches if not item.locked]
        locked = [item.path for item in matches if item.locked]
        if self.scenario == "relock" and kind == "tokens":
            for item in matches:
                item.locked = True
        return unlocked, locked

    @dbus.service.method(SERVICE, in_signature="ao", out_signature="aoo")
    def Unlock(self, paths):
        print("Unlock " + " ".join(path.rsplit("/", 1)[-1] for path in paths), flush=True)
        return [], PROMPT_PATH


class Prompt(dbus.service.Object):
    def __init__(self, bus, items, scenario):
        super().__init__(bus, PROMPT_PATH)
        self.items = items
        self.scenario = scenario

    @dbus.service.method(PROMPT, in_signature="s")
    def Prompt(self, _window):
        print("Prompt", flush=True)
        if self.scenario == "active":
            GLib.idle_add(self.finish)

    def finish(self):
        unlocked = [item.path for item in self.items if item.locked]
        for item in self.items:
            item.locked = False
        self.Completed(False, dbus.Array(unlocked, signature="o"))
        return False

    @dbus.service.signal(PROMPT, signature="bv")
    def Completed(self, dismissed, result):
        pass


def serve(scenario):
    DBusGMainLoop(set_as_default=True)
    bus = dbus.service.BusName(DESTINATION, bus=dbus.SessionBus())
    items = [
        Item(bus, "tokens", "tokens", scenario, locked=scenario in ("locked", "active", "invalid-file", "duplicate-locked")),
        Item(bus, "client", "client", scenario),
    ]
    if scenario in DUPLICATES:
        items.append(Item(bus, "duplicate", "tokens", scenario, locked=scenario != "duplicate-unlocked"))
    service = SecretService(bus, items, scenario)
    prompt = Prompt(bus, items, scenario)
    GLib.MainLoop().run()


def documents(home):
    canonical = home / "config/githits/auth"
    for directory in (canonical, home / ".githits"):
        yield directory / "auth.json", "tokens"
        yield directory / "client.json", "clients"
    yield canonical / "metadata.json", "sessions"


def assert_plaintext_cleared(home, invalid_file=False):
    for path, field in documents(home):
        if invalid_file and path == home / ".githits/auth.json":
            assert path.read_text() == INVALID_DOCUMENT
            continue
        entries = json.loads(path.read_text())[field]
        assert set(entries) == {OTHER}, (path.name, list(entries))


def verify(command, scenario, transport, bus_address="standard"):
    with tempfile.TemporaryDirectory(prefix="githits-logout-") as directory:
        home = Path(directory)
        for path, field in documents(home):
            path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
            path.write_text(json.dumps({"version": 1, field: {SCOPE: {}, OTHER: {}}}))
        if scenario == "invalid-file":
            (home / ".githits/auth.json").write_text(INVALID_DOCUMENT)
        env = {
            "PATH": os.environ["PATH"],
            "HOME": directory,
            "XDG_CONFIG_HOME": str(home / "config"),
            "XDG_DATA_HOME": str(home / "data"),
            "XDG_RUNTIME_DIR": str(home / "runtime"),
            "GITHITS_AUTH_STORAGE": "keychain" if scenario == "active" else "file",
            "GITHITS_MCP_URL": SCOPE,
        }
        (home / "runtime").mkdir(mode=0o700)
        with subprocess.Popen(
            ["dbus-daemon", "--session", "--nofork", "--print-address=1",
             f"--address=unix:{transport}={home}/runtime/bus"],
            env=env, stdout=subprocess.PIPE, text=True,
        ) as daemon:
            try:
                env["DBUS_SESSION_BUS_ADDRESS"] = daemon.stdout.readline().strip()
                assert env["DBUS_SESSION_BUS_ADDRESS"].startswith(f"unix:{transport}=")
                with (home / "calls").open("w+") as calls, subprocess.Popen(
                    [sys.executable, __file__, "--service", scenario],
                    env=env, stdout=calls, text=True,
                ) as server:
                    try:
                        subprocess.run(
                            ["gdbus", "wait", "--session", "--timeout=5", DESTINATION],
                            env=env, check=True, timeout=6,
                        )
                        cli_env = env.copy()
                        if bus_address == "alternate":
                            cli_env["DBUS_SESSION_BUS_ADDRESS"] = (
                                f"unix:path={home}/missing;" + env["DBUS_SESSION_BUS_ADDRESS"]
                            )
                        if bus_address == "empty":
                            cli_env["DBUS_SESSION_BUS_ADDRESS"] = ""
                        result = subprocess.run(
                            [*command, "logout"], env=cli_env, text=True,
                            capture_output=True, timeout=8,
                        )
                    finally:
                        server.terminate()
                    calls.seek(0)
                    trace = calls.read().splitlines()
            finally:
                daemon.terminate()

        expected = ["Search tokens"]
        if scenario == "active":
            expected.extend(["Unlock tokens", "Prompt"])
        if scenario not in ("locked", *DUPLICATES, "invalid-file"):
            expected.append("Delete tokens")
        expected.extend(["Search client", "Delete client"])
        assert trace == expected, (scenario, trace, result.stderr)
        warning = TS_WARNING if command[0] in ("node", "bun") else WARNING
        if scenario == "invalid-file":
            assert result.returncode == 1, result.stderr
            assert result.stdout == "", result.stdout
            assert warning in result.stderr and "auth.json" in result.stderr, result.stderr
        else:
            assert result.returncode == 0, (scenario, result.returncode, result.stderr)
            assert result.stdout == "Logged out.\n", (scenario, result.stdout)
            expected_warning = warning if scenario in REQUIRES_INTERACTION else ""
            if scenario in DUPLICATES and command[0] not in ("node", "bun"):
                expected_warning = DUPLICATE_WARNING
            assert result.stderr == expected_warning, (scenario, result.stderr)
        assert_plaintext_cleared(home, invalid_file=scenario == "invalid-file")
        assert not (home / ".githits/auth.lock").exists()
        route = f"{transport} socket" if bus_address == "standard" else f"{bus_address} bus address"
        print(f"{Path(command[0]).name} {route}, {scenario}: passed")


def verify_stalled_hello(command):
    with tempfile.TemporaryDirectory(prefix="githits-hello-") as home, socket.socket(
        socket.AF_UNIX
    ) as bus:
        path = str(Path(home) / "bus")
        bus.bind(path)
        bus.listen()
        bus.settimeout(4)
        env = {
            "PATH": os.environ["PATH"],
            "HOME": home,
            "DBUS_SESSION_BUS_ADDRESS": f"unix:path={path}",
            "GITHITS_AUTH_STORAGE": "file",
            "GITHITS_MCP_URL": SCOPE,
        }
        with subprocess.Popen(
            [*command, "logout"], env=env, stdout=subprocess.PIPE,
            stderr=subprocess.PIPE, text=True,
        ) as process:
            try:
                connection, _ = bus.accept()
                with connection, connection.makefile("rb") as request:
                    connection.settimeout(4)
                    assert request.readline().startswith(b"\0AUTH EXTERNAL")
                    connection.sendall(b"OK 0123456789abcdef0123456789abcdef\r\n")
                    assert request.readline() == b"BEGIN\r\n"
                    # Keep the bus connected while withholding the Hello reply.
                    stdout, stderr = process.communicate(timeout=6)
            finally:
                if process.poll() is None:
                    process.kill()
        assert (process.returncode, stdout, stderr) == (0, "Logged out.\n", "")
        print("node stalled D-Bus Hello: passed")


if __name__ == "__main__":
    if sys.argv[1] == "--service":
        serve(sys.argv[2])
    else:
        native = [str(Path(sys.argv[1]).resolve())]
        typescript = ["node", str(Path(sys.argv[2]).resolve())]
        for command in (native, typescript):
            for case in ("locked", "unlocked", "duplicate", "relock", "delete-prompt", "active", "invalid-file"):
                verify(command, case, "path")
            verify(command, "locked", "abstract")
        for case in ("duplicate-locked", "duplicate-unlocked"):
            verify(native, case, "path")
        verify(typescript, "locked", "path", bus_address="alternate")
        verify(typescript, "locked", "path", bus_address="empty")
        verify_stalled_hello(typescript)
        verify(["bun", str(Path("src/cli.ts").resolve())], "locked", "path")
