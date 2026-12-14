"""Compare Linux logout against a private Secret Service that records prompts."""

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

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
WARNING = (
    "The system keychain still holds your OAuth tokens. "
    "Unlock it and rerun githits logout.\n"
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
            assert_plaintext_cleared(home)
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
        Item(bus, "tokens", "tokens", scenario, locked=scenario in ("locked", "active")),
        Item(bus, "client", "client", scenario),
    ]
    if scenario == "duplicate":
        items.append(Item(bus, "duplicate", "tokens", scenario, locked=True))
    service = SecretService(bus, items, scenario)
    prompt = Prompt(bus, items, scenario)
    GLib.MainLoop().run()


def documents(home):
    canonical = home / "config/githits/auth"
    for directory in (canonical, home / ".githits"):
        yield directory / "auth.json", "tokens"
        yield directory / "client.json", "clients"
    yield canonical / "metadata.json", "sessions"


def assert_plaintext_cleared(home):
    for path, field in documents(home):
        entries = json.loads(path.read_text())[field]
        assert set(entries) == {OTHER}, (path.name, list(entries))


def verify(command, scenario, socket):
    with tempfile.TemporaryDirectory(prefix="githits-logout-") as directory:
        home = Path(directory)
        for path, field in documents(home):
            path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
            path.write_text(json.dumps({"version": 1, field: {SCOPE: {}, OTHER: {}}}))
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
             f"--address=unix:{socket}={home}/bus"],
            env=env, stdout=subprocess.PIPE, text=True,
        ) as daemon:
            try:
                env["DBUS_SESSION_BUS_ADDRESS"] = daemon.stdout.readline().strip()
                assert env["DBUS_SESSION_BUS_ADDRESS"].startswith(f"unix:{socket}=")
                with (home / "calls").open("w+") as calls, subprocess.Popen(
                    [sys.executable, __file__, "--service", scenario],
                    env=env, stdout=calls, text=True,
                ) as server:
                    try:
                        subprocess.run(
                            ["gdbus", "wait", "--session", "--timeout=5", DESTINATION],
                            env=env, check=True, timeout=6,
                        )
                        result = subprocess.run(
                            [*command, "logout"], env=env, text=True,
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
        if scenario not in ("locked", "duplicate"):
            expected.append("Delete tokens")
        expected.extend(["Search client", "Delete client"])
        assert trace == expected, (scenario, trace, result.stderr)
        assert result.returncode == 0, (scenario, result.returncode, result.stderr)
        assert result.stdout == "Logged out.\n", (scenario, result.stdout)
        expected_warning = WARNING if scenario in ("locked", "delete-prompt", "relock") else ""
        assert result.stderr == expected_warning, (scenario, result.stderr)
        assert_plaintext_cleared(home)
        assert not (home / ".githits/auth.lock").exists()
        print(f"{Path(command[0]).name} {socket} socket, {scenario}: passed")


if __name__ == "__main__":
    if sys.argv[1] == "--service":
        serve(sys.argv[2])
    else:
        native = [str(Path(sys.argv[1]).resolve())]
        typescript = ["node", str(Path(sys.argv[2]).resolve())]
        for command in (native, typescript):
            for case in ("locked", "unlocked", "duplicate", "relock", "delete-prompt", "active"):
                verify(command, case, "path")
            verify(command, "locked", "abstract")
