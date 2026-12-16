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
WARNING = textwrap.fill(
    "Your system keychain still contains part of your GitHits sign-in. "
    "Unlock the keychain, approve any prompts, and run:", 80, break_on_hyphens=False
) + "\n  GITHITS_AUTH_STORAGE=keychain githits logout\n"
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
        if self.scenario in ("active-denied", "active-combined") and self.username.startswith("v1:tokens:"):
            raise dbus.exceptions.DBusException(
                "private-sentinel", name="org.freedesktop.DBus.Error.AccessDenied"
            )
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
        if not self.scenario.startswith("active") and not (home / "retry").exists():
            assert_plaintext_cleared(home, invalid_file=self.scenario == "invalid-file")
        if self.scenario == "active-missing":
            return [], []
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
        if self.scenario in ("active", "invalid-file"):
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
    if scenario in (*DUPLICATES, "active-duplicate"):
        items.append(Item(bus, "duplicate", "tokens", scenario, locked=scenario not in ("duplicate-unlocked", "active-duplicate")))
    service = SecretService(bus, items, scenario)
    prompt = Prompt(bus, items, scenario)
    GLib.MainLoop().run()


def documents(home):
    canonical = home / "config/githits/auth"
    for directory in (canonical, home / ".githits"):
        yield directory / "auth.json", "tokens"
        yield directory / "client.json", "clients"
    yield canonical / "metadata.json", "sessions"


def assert_plaintext_cleared(home, invalid_file=False, invalid_metadata=False):
    for path, field in documents(home):
        if (invalid_file and path == home / ".githits/auth.json") or (invalid_metadata and field == "sessions"):
            assert path.read_text() == INVALID_DOCUMENT
            continue
        entries = json.loads(path.read_text())[field]
        assert set(entries) == {OTHER}, (path.name, list(entries))


def verify_combined_retry(command, home, env, result):
    assert result.returncode == 1 and not result.stdout
    assert "Unlock the keychain and approve any prompts" in " ".join(result.stderr.split())
    assert result.stderr.count("githits@latest logout") == 1
    assert result.stderr.endswith("  GITHITS_AUTH_STORAGE=keychain npx -y githits@latest logout\n")
    assert not (home / "config/githits/auth/diagnostics.json").exists()
    assert_plaintext_cleared(home, invalid_file=True)
    # Repair the unreadable file and run the suggested override using the built CLI.
    (home / ".githits/auth.json").write_text(json.dumps({"version": 1, "tokens": {SCOPE: {}, OTHER: {}}}))
    (home / "retry").touch()
    retry = subprocess.run([*command, "logout"], env={**env, "GITHITS_AUTH_STORAGE": "keychain"},
                           text=True, capture_output=True, timeout=8)
    assert retry.returncode == 0 and retry.stdout == "Logged out.\n" and not retry.stderr, retry


def verify(command, scenario, transport, bus_address="standard"):
    with tempfile.TemporaryDirectory(prefix="githits-logout-") as directory:
        home = Path(directory)
        for path, field in documents(home):
            path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
            path.write_text(json.dumps({"version": 1, field: {SCOPE: {}, OTHER: {}}}))
        invalid_file = scenario in ("invalid-file", "active-invalid-file", "active-combined")
        if invalid_file:
            (home / ".githits/auth.json").write_text(INVALID_DOCUMENT)
        if scenario == "active-combined":
            (home / "config/githits/auth/metadata.json").write_text(INVALID_DOCUMENT)
        env = {
            "PATH": os.environ["PATH"],
            "HOME": directory,
            "XDG_CONFIG_HOME": str(home / "config"),
            "XDG_DATA_HOME": str(home / "data"),
            "XDG_RUNTIME_DIR": str(home / "runtime"),
            "GITHITS_AUTH_STORAGE": "keychain" if scenario.startswith("active") else "file",
            "GITHITS_MCP_URL": SCOPE,
        }
        if scenario == "active-combined":
            del env["GITHITS_AUTH_STORAGE"]  # default keychain, no one-shot override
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
                        if scenario == "invalid-file":
                            verify_combined_retry(command, home, cli_env, result)
                    finally:
                        server.terminate()
                    calls.seek(0)
                    trace = calls.read().splitlines()
            finally:
                daemon.terminate()

        expected = ["Search tokens"]
        if scenario == "active":
            expected.extend(["Unlock tokens", "Prompt"])
        if scenario not in ("locked", *DUPLICATES, "invalid-file", "active-missing", "active-duplicate"):
            expected.append("Delete tokens")
        expected.append("Search client")
        if scenario != "active-missing":
            expected.append("Delete client")
        if scenario == "invalid-file":
            expected.extend(["Search tokens", "Unlock tokens", "Prompt", "Delete tokens", "Search client"])
        assert trace == expected, (scenario, trace, result.stderr)
        if invalid_file or scenario in ("active-denied", "active-duplicate"):
            assert result.returncode == 1, result.stderr
            assert result.stdout == "", result.stdout
            if scenario != "invalid-file":
                assert not (home / "config/githits/auth/diagnostics.json").exists()
            if invalid_file:
                assert "auth.json" in result.stderr, result.stderr
            if scenario.startswith("active"):
                assert "private-sentinel" not in result.stderr
                assert result.stderr.count("npx -y githits@latest logout") == 1, result.stderr
                assert ("GITHITS_AUTH_STORAGE=keychain " in result.stderr) == (scenario != "active-combined")
                prose = " ".join(result.stderr.split())
                if scenario == "active-combined":
                    assert prose.count("metadata.json") == prose.count("auth.json") == 1, prose
                if scenario == "active-duplicate":
                    assert "more than one GitHits entry" in prose, prose
                if scenario in ("active-denied", "active-combined"):
                    assert "Unlock the keychain or allow access" in prose, prose
        else:
            assert result.returncode == 0, (scenario, result.returncode, result.stderr)
            assert result.stdout == "Logged out.\n", (scenario, result.stdout)
            expected_warning = WARNING if scenario in REQUIRES_INTERACTION else ""
            if scenario in DUPLICATES:
                expected_warning = DUPLICATE_WARNING
            assert result.stderr == expected_warning, (scenario, result.stderr)
        assert_plaintext_cleared(home, invalid_file=invalid_file and scenario != "invalid-file", invalid_metadata=scenario == "active-combined")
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
            for case in ("locked", "unlocked", *DUPLICATES, "relock", "delete-prompt",
                         "invalid-file", "active", "active-invalid-file", "active-denied",
                         "active-duplicate", "active-missing", "active-combined"):
                verify(command, case, "path")
            verify(command, "locked", "abstract")
        verify(typescript, "locked", "path", bus_address="alternate")
        verify(typescript, "locked", "path", bus_address="empty")
        verify_stalled_hello(typescript)
        verify(["bun", str(Path("src/cli.ts").resolve())], "locked", "path")
