"""Compare the CLI auto-login entry points with loopback service fixtures."""

import errno
import json
import os
import pty
import re
import selectors
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import termios
import threading
import time
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlencode, urlsplit
from urllib.request import ProxyHandler, build_opener


DISCOVER = "/.well-known/oauth-authorization-server"
SETTINGS = "/functions/v1/settings/me"
ACCEPT = SETTINGS + "/terms/accept"
TOKENS = {"access_token": "fixture-access", "refresh_token": "fixture-refresh",
          "expires_in": 3600, "token_type": "Bearer"}
ACCOUNT = {"user_id": "a67443a1-a254-44a7-accd-cd842d609f4a",
           "default_language_id": None, "license_mode": "safe",
           "blocked_license_ids": None, "marketing_email_opted_out": False,
           "example_generation_limit": 0}
BROWSER_URL = re.compile(rb"^ {2}(http://127\.0\.0\.1:[0-9]+/authorize\?[^\r\n]+)", re.M)
JSON_LINE = re.compile(r'(\{[^\n]*\})$', re.M)
TERMS = ["settings", "terms"]
TERMS_ACCEPT = [*TERMS, "accept"]
EXAMPLE_PATHS = ("/search", "/v1/examples/search")
RESEARCH_ARGS = ["research", "npm:express", "How does routing work?"]
RESEARCH_ANSWER = {"display_markdown": "Fixture research answer."}
RESEARCH_STREAM = "/v1/experimental/research/stream"
NATIVE_SEARCH = "/v1/searches"
NATIVE_RESOLVE = "/v1/experimental/targets/resolve"
NATIVE_GREP = "/v1/grep"
NATIVE_CODE_DIFF = "/v1/code/diff"
LOOPBACK = build_opener(ProxyHandler({}))


class Fixture(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def reply(self, payload, status=200):
        self.reply_bytes(json.dumps(payload).encode(), status, "application/json")

    def reply_bytes(self, body, status, content_type):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def serve(self):
        path = urlsplit(self.path).path
        self.server.requests.append((self.command, path))
        length = int(self.headers.get("Content-Length", "0"))
        body = self.rfile.read(length)
        # After a rejected refresh, hold the second discovery (browser login).
        if (self.server.mode.startswith("interrupt") and path in (DISCOVER, "/ask", RESEARCH_STREAM)
                and (self.server.mode != "interrupt-relogin" or len(self.server.requests) > 1)):
            if self.server.mode == "interrupt-refresh" and path != DISCOVER:
                self.send_response(401)
                self.send_header("Content-Type", "application/json")
                self.send_header("X-GitHits-Tool-Call-Id", "01900000-0000-7000-8000-000000000002")
                self.end_headers()
                self.wfile.write(b'{"code":"AUTHENTICATION_REQUIRED","detail":"Refresh sign-in."}')
                return
            if self.server.mode in ("interrupt-headers", "interrupt-denied"):
                self.connection.setsockopt(socket.SOL_SOCKET, socket.SO_SNDBUF, 16384)
                self.send_response(403 if self.server.mode == "interrupt-denied" else 200)
                self.send_header("Content-Type", "text/event-stream" if path == RESEARCH_STREAM else "application/json")
                self.send_header("X-GitHits-Tool-Call-Id", "01900000-0000-7000-8000-000000000002")
                self.send_header("X-GitHits-Thread-Id", "01900000-0000-7000-8000-000000000001")
                self.end_headers()
                # Make the client consume the headers and start reading the body.
                self.wfile.write(b": waiting\n\n" * 200_000 if path == RESEARCH_STREAM else b"{" + b" " * 2_000_000)
            self.server.received.set()
            # Keep the response pending until the client disconnects.
            self.connection.settimeout(10)
            try:
                self.rfile.read(1)
            except ConnectionResetError:
                pass  # The interrupted process can reset a partially read response.
            return

        if self.server.mode in ("bad-refresh", "missing-client") and path in (*EXAMPLE_PATHS, "/ask", RESEARCH_STREAM):
            self.reply({"code": "AUTHENTICATION_REQUIRED", "detail": "Sign in."}, 401)
        elif self.server.mode == "bad-refresh" and path == "/token":
            self.reply_bytes(b"{", 200, "application/json")
        elif self.server.mode == f"malformed-{path}":
            self.reply_bytes(b"{", 200, "application/json")
        elif path == DISCOVER and self.server.mode.startswith("bad-url:"):
            self.reply({f"{name}_endpoint": self.server.mode.removeprefix("bad-url:")
                        for name in ("authorization", "registration", "token")})
        elif path == DISCOVER:
            self.reply({f"{name}_endpoint": self.server.base + route for name, route in [
                ("authorization", "/authorize"), ("registration", "/register"),
                ("token", "/token"),
            ]})
        elif path == "/register":
            if self.server.mode == "registration":
                self.reply({"detail": "Registration is unavailable."}, 503)
            else:
                self.reply({"client_id": "fixture-client", "client_secret": "fixture-secret"})
        elif path == "/token":
            form = parse_qs(body.decode())
            if self.server.mode.startswith("refresh-save") and form["grant_type"] == ["refresh_token"]:
                # Replace only the test session after the exchange starts.
                self.server.token_path.unlink()
                self.server.token_path.mkdir()
            if self.server.mode == "save":
                # OAuth and the persistence probe completed. Block only the final token write.
                self.server.token_path.mkdir()
            if self.server.mode == "interrupt-relogin":
                self.reply({"error": "invalid_grant"}, 400)
            elif self.server.mode == "exchange":
                self.reply({"error": "temporarily_unavailable"}, 503)
            else:
                assert form["grant_type"] in (["authorization_code"], ["refresh_token"])
                self.reply(TOKENS)
        elif path in (*EXAMPLE_PATHS, NATIVE_GREP, NATIVE_CODE_DIFF, NATIVE_SEARCH, NATIVE_RESOLVE):
            assert self.headers["Authorization"] == "Bearer fixture-access"
            self.reply({"code": "TERMS_ACCEPTANCE_REQUIRED",
                        "detail": "Terms acceptance required.",
                        "terms_url": "https://example.test/terms",
                        "acceptance_url": "https://example.test/accept"}, 403)
        elif path in ("/ask", RESEARCH_STREAM):
            assert self.headers["Authorization"] == "Bearer fixture-access"
            assert json.loads(body) == {
                "target": RESEARCH_ARGS[1], "question": RESEARCH_ARGS[2], "source_format": "cli",
            }
            if self.server.mode == "daily":
                self.reply({"code": "RATE_LIMITED", "detail": "Research daily request limit exceeded",
                            "rate_limit_scope": "daily"}, 429)
            elif self.server.mode == "terms":
                self.reply({"code": "TERMS_ACCEPTANCE_REQUIRED", "detail": "Accept terms."}, 403)
            elif self.server.mode == "reauth":
                self.reply({"code": "REAUTH_REQUIRED", "detail": "Provider expired."}, 401)
            elif self.server.mode == "hint":
                self.reply({"code": "VALIDATION_ERROR", "detail": "Invalid target.",
                            "hint": "Try this command:\ngithits pkg info npm:express"}, 400)
            elif path == RESEARCH_STREAM:
                frame = f"event: result\ndata: {json.dumps(RESEARCH_ANSWER)}\n\n"
                self.reply_bytes(frame.encode(), 200, "text/event-stream")
            else:
                self.reply(RESEARCH_ANSWER)
        elif path in (SETTINGS, ACCEPT):
            assert self.headers["Authorization"] == "Bearer fixture-access"
            self.reply({**ACCOUNT, "terms_required": path != ACCEPT or self.server.mode == "refresh-save-required"})
        else:
            self.reply({"code": "FIXTURE_UNEXPECTED_ROUTE"}, 404)

    do_GET = do_POST = do_PATCH = serve


def launch(entry, args, home, env, mode, confirmation, tty_in, tty_out, stderr_width, received):
    master, slave = pty.openpty()
    child = None
    try:
        if stderr_width:
            termios.tcsetwinsize(slave, (24, stderr_width))
        child = subprocess.Popen(
            [*entry, *args], cwd=home, env=env,
            stdin=slave if tty_in else subprocess.DEVNULL,
            stdout=slave if tty_out else subprocess.PIPE,
            stderr=slave if stderr_width else subprocess.PIPE,
        )
        if mode.startswith("interrupt"):
            assert received.wait(8), "No request to interrupt"
            child.send_signal(signal.SIGINT)
        with selectors.DefaultSelector() as selector:
            if tty_out:
                selector.register(master, selectors.EVENT_READ, "stdout")
            else:
                selector.register(child.stdout, selectors.EVENT_READ, "stdout")
            # For interactive spinner tests the same terminal captures both streams.
            if not (stderr_width and tty_out):
                selector.register(master if stderr_width else child.stderr, selectors.EVENT_READ, "stderr")
            os.close(slave)
            slave = None
            captured = {"stdout": b"", "stderr": b""}
            sent_callback = False
            deadline = time.monotonic() + 10
            while selector.get_map():
                remaining = deadline - time.monotonic()
                assert remaining > 0, "CLI did not exit after the fixture response"
                for key, _ in selector.select(remaining):
                    try:
                        chunk = os.read(key.fd, 8192)
                    except OSError as error:
                        if error.errno != errno.EIO or key.fd != master:
                            raise
                        chunk = b""  # Linux signals PTY EOF with EIO.
                    if chunk:
                        captured[key.data] += chunk
                    else:
                        selector.unregister(key.fileobj)
                if confirmation and b"Accept the GitHits Terms of Service at" in captured["stdout"]:
                    os.write(master, confirmation)
                    confirmation = None
                if not sent_callback and (match := BROWSER_URL.search(captured["stderr"])):
                    sent_callback = True
                    query = parse_qs(urlsplit(match[1].decode()).query)
                    params = ({"error": "access_denied"} if mode == "cancel" else
                              {"state": query["state"][0], "code": "fixture-code"})
                    callback = query["redirect_uri"][0] + "&" + urlencode(params)
                    assert urlsplit(callback).hostname == "127.0.0.1"
                    with LOOPBACK.open(callback, timeout=3) as response:
                        assert response.status == 200
            return child.wait(timeout=1), {
                stream: data.decode(errors="replace").replace("\r", "")
                for stream, data in captured.items()
            }
    finally:
        if child is not None and child.poll() is None:
            child.kill()
            child.wait()
        os.close(master)
        if slave is not None:
            os.close(slave)


def run(server, entry, args, *, mode="success", tty=(True, True),
        confirmation=None, seed=None, accounts_url=None, stderr_width=None, overrides=None):
    server.mode, server.requests = mode, []
    server.received = threading.Event()
    with tempfile.TemporaryDirectory(prefix="githits-auto-login-") as root:
        home = Path(root)
        # Intercept both native launchers and the TypeScript open package.
        for launcher in ("open", "xdg-open", "fixture-browser"):
            shim = home / launcher
            shim.write_text("#!/bin/sh\nexit 0\n")
            shim.chmod(0o700)
        env = {
            "PATH": f"{home}:/usr/bin:/bin",
            "BROWSER": str(home / "fixture-browser"),
            "TERM": "xterm", "NO_COLOR": "1", "COLUMNS": "60",
            "HOME": root, "XDG_CONFIG_HOME": root,
            "GITHITS_ENV": "prod", "GITHITS_AUTH_STORAGE": "file",
            "GITHITS_DISABLE_UPDATE_CHECK": "1",
            **{f"GITHITS_{service}_URL": server.base for service in (
                "MCP", "API", "CODE_NAV", "PUBLIC_API", "ACCOUNTS",
            )},
        }
        env.update(overrides or {})
        if accounts_url is not None:
            env["GITHITS_ACCOUNTS_URL"] = accounts_url
        auth = home / "githits" / "auth"
        server.token_path = auth / "auth.json"
        if seed == "env":
            env["GITHITS_API_TOKEN"] = "fixture-access"
        elif seed:
            auth.mkdir(parents=True)
            now = datetime.now(timezone.utc)
            updated = now + timedelta(minutes={"recent": 0, "future": 11}.get(seed, -11))
            metadata = {"createdAt": now.isoformat(), "expiresAt": None,
                        "updatedAt": updated.isoformat()}
            (auth / "metadata.json").write_text(json.dumps({
                "version": 1, "sessions": {server.base: metadata},
            }))
            if seed in ("stored", "expired", "proactive"):
                expires = now + timedelta(hours=-1 if seed == "expired" else 1)
                (auth / "client.json").write_text(json.dumps({
                    "version": 1, "clients": {server.base: {
                        "clientId": "fixture-client", "clientSecret": "fixture-secret",
                        "registeredAt": now.isoformat(), "redirectUri": server.base,
                    }},
                }))
                (auth / "auth.json").write_text(json.dumps({
                    "version": 1, "tokens": {server.base: {
                        "accessToken": "old-access" if seed == "proactive" else TOKENS["access_token"],
                        "refreshToken": TOKENS["refresh_token"],
                        "createdAt": (now - timedelta(hours=24 if seed == "proactive" else 2)).isoformat(),
                        "expiresAt": expires.isoformat(),
                    }},
                }))
        if mode == "missing-client":
            (auth / "client.json").unlink()
        if seed == "proactive":
            auth.chmod(0o500)
        try:
            code, output = launch(entry, args, home, env, mode, confirmation, *tty, stderr_width, server.received)
        finally:
            if seed == "proactive":
                auth.chmod(0o700)
        assert not BROWSER_URL.search(output["stdout"].encode()), "OAuth URL on stdout"
        if seed in ("recent", "future"):
            assert not (auth / "metadata.json").exists(), "Missing credentials left a session hint"
        if mode in ("cancel", "exchange", "registration"):
            assert not (auth / "auth.json").exists(), "Failed sign-in saved a token"
        if any(path == "/token" for _, path in server.requests) and mode == "success":
            assert (auth / "auth.json").is_file(), "Successful sign-in did not save its session"
        return code, output["stdout"], output["stderr"], server.requests


INVALID_REQUESTS = [
    ["read", "--repo-url", "https://unsupported.example/org/repo", "file"],
    ["read", "--repo-url", "https://unsupported.example/org/repo", "--selector", "Router"],
    ["search-status", ""],
    ["read", "npm:express#Router", "--selector", "Router"],
    ["read", "npm:express", "--selector", "a\nb"],
    ["read", "npm:", "index.js"],
    ["grep", "x", "npm:express", "--limit", "0"],
    ["list", "npm:express", "--limit", "0"],
    ["read", "npm:express", "index.js", "--lines", "1-3", "--start", "2"],
    ["resolve", "express", "--limit", "0"],
    ["search", "express", "--in", "npm:express", "--limit", "0"],
    ["search-status", "fixture", "--wait", "-1"],
    ["code", "diff", "npm:express", "4.18.1...4.18.2"],
    ["pkg", "info"],
    ["pkg", "info", "npm:express", "--package", "npm:zod"],
    ["pkg", "info", "--package", "invalid"],
    ["pkg", "deps", "npm:express", "--depth", "0"],
    ["pkg", "changelog", "npm:express", "--limit", "0"],
    ["pkg", "upgrade-review", "npm:express"],
    ["pkg", "vulns", "invalid"],
]
TS_REQUESTS = [
    ["code", "read", "--repo-url", "https://unsupported.example/org/repo", "file"],
    ["code", "files", "--repo-url", "https://unsupported.example/org/repo"],
    ["code", "grep", "--repo-url", "https://unsupported.example/org/repo", "x"],
    ["code", "files", "npm:express", "--limit", "0"],
    ["code", "read", "npm:express", "index.js", "--lines", "0"],
    ["code", "grep", "npm:express", "x", "--limit", "0"],
    ["docs", "list", "npm:express", "--limit", "0"],
    ["docs", "read", "page", "--lines", "0"],
    ["read", "--repo-url", "https://github.com/org/repo", "file", "--lines", "0"],
]


def check_preparation(server, entry, native):
    code, stdout, stderr, calls = run(
        server, entry, [*TERMS, "--json"], overrides={"GITHITS_MCP_URL": "bad-url"},
    )
    assert code == 1 and not stdout and not calls
    error = json.loads(stderr)
    assert error["code"] == "INVALID_ARGUMENT" and "GITHITS_MCP_URL" in error["error"], error
    if native:
        assert "To use the default GitHits service, unset GITHITS_MCP_URL." in error["error"]
        code, stdout, stderr, calls = run(
            server, entry, TERMS, overrides={"GITHITS_MCP_URL": "bad-url"},
        )
        assert code == 1 and not stdout and not calls
        assert "To use the default GitHits service, unset GITHITS_MCP_URL." in " ".join(stderr.split())
        assert "githits login" not in stderr and "githits auth status" not in stderr
    for args in INVALID_REQUESTS + ([] if native else TS_REQUESTS):
        for terminal, seed in [(True, None), (False, "expired")]:
            code, stdout, stderr, calls = run(
                server, entry, [*args, "--json"], tty=(terminal, terminal), seed=seed,
            )
            assert code != 0 and stdout == "" and not calls, (args, seed, calls)
            assert json.loads(stderr)["code"] == "INVALID_ARGUMENT", (args, stderr)

    for terminal, seed in [(True, None), (True, "expired"), (False, "expired")]:
        code, stdout, stderr, calls = run(
            server, entry, ["example", "why", "--json"], seed=seed, tty=(terminal, terminal),
            overrides={"GITHITS_SESSION_ID": "invalid value"},
        )
        assert code == 1 and stdout == "" and not calls, (seed, calls)
        assert json.loads(stderr)["code"] == "INVALID_ARGUMENT" and "GITHITS_SESSION_ID" in stderr

    if not native:
        # Legacy TypeScript positional parsing treats an empty override as omitted.
        for command in [["read"], ["code", "read"]]:
            code, stdout, stderr, calls = run(
                server, entry, [*command, "npm:express", "index.js", "--repo-url", "", "--json"],
                mode="cancel",
            )
            assert code == 1 and not stdout and calls == [("GET", DISCOVER), ("POST", "/register")]
            assert json.loads(stderr.splitlines()[-1])["code"] == "AUTH_REQUIRED"

    for seed in (None, "expired"):
        code, stdout, stderr, calls = run(
            server, entry, ["vulns", "bad id", "--json"], seed=seed,
            overrides={"GITHITS_SESSION_ID": "invalid value"},
        )
        assert code == 1 and stderr == "" and not calls
        assert json.loads(stdout)["results"][0]["diagnostics"][0]["code"] == "VALIDATION_ERROR"
        code, stdout, stderr, calls = run(
            server, entry, ["vulns", "CVE-2026-26996", "bad id", "CVE-2026-26996", "--json"],
            seed=seed, overrides={"GITHITS_SESSION_ID": "invalid value"},
        )
        assert code == 1 and stderr == "" and not calls
        results = json.loads(stdout)["results"]
        assert [r["diagnostics"][0]["code"] for r in results] == [
            "INVALID_ARGUMENT", "VALIDATION_ERROR", "INVALID_ARGUMENT",
        ]
    code, stdout, stderr, calls = run(
        server, entry, ["vulns", "bad id", "CVE-2026-26996", "--json"], mode="cancel",
    )
    assert code == 1 and not stdout and calls == [("GET", DISCOVER), ("POST", "/register")]
    assert json.loads(stderr.splitlines()[-1])["code"] == "AUTH_REQUIRED"
    if native:
        for seed in (None, "expired"):
            code, stdout, stderr, calls = run(
                server, entry, ["list", "npm:express", "--json"], seed=seed,
                overrides={"GITHITS_ENV": b"\xff"},
            )
            assert code == 1 and not stdout and not calls
            assert json.loads(stderr)["code"] == "INVALID_ARGUMENT" and "GITHITS_ENV" in stderr
        code, stdout, stderr, calls = run(
            server, entry, ["doctor", "--json"], overrides={"GITHITS_ENV": b"\xff"},
        )
        assert code == 0 and not calls
        assert json.loads(stdout)["environment"]["backendEnvironment"]["status"] == "invalid"
        code, stdout, stderr, calls = run(
            server, entry, [*TERMS, "--json"],
            overrides={"GITHITS_PUBLIC_API_URL": "unused", "GITHITS_SESSION_ID": "unused value"},
        )
        assert code == 0 and json.loads(stdout) == {"terms_required": True}
        assert calls[-1] == ("GET", SETTINGS)
        for args in [["example", "why"], RESEARCH_ARGS, ["search", "x", "--in", "npm:express"],
                     ["resolve", "express"], ["code", "diff", "npm:express", "1..2"],
                     ["pkg", "vulns", "npm:express"], ["grep", "x", "npm:express"]]:
            for key, value in [("GITHITS_ENV", "staging"), ("GITHITS_PUBLIC_API_URL", "bad")]:
                for seed in (None, "expired"):
                    code, stdout, stderr, calls = run(
                        server, entry, [*args, "--json"], seed=seed, overrides={key: value},
                    )
                    assert code == 1 and stdout == "" and not calls, (args, key, seed, calls)
                    error = json.loads(stderr)
                    assert error["code"] == "INVALID_ARGUMENT" and key in error["error"], error


def check_research_interrupt(server, entry, research_path):
    code, stdout, stderr, calls = run(server, entry, RESEARCH_ARGS, mode="interrupt",
                                      seed="expired", tty=(False, False))
    assert code in (-signal.SIGINT, 130) and not stdout and not stderr, (code, stdout, stderr)
    assert calls == [("GET", DISCOVER)], calls
    code, stdout, stderr, calls = run(server, entry, RESEARCH_ARGS, mode="interrupt-refresh",
                                      seed="stored", tty=(False, False))
    assert code in (-signal.SIGINT, 130) and not stdout and not stderr, (code, stdout, stderr)
    assert calls == [("POST", research_path), ("GET", DISCOVER)], calls
    if research_path == RESEARCH_STREAM:
        code, _, _, calls = run(server, entry, RESEARCH_ARGS, mode="interrupt-relogin", seed="expired")
        assert code == -signal.SIGINT, code
        assert calls == [("GET", DISCOVER), ("POST", "/token"), ("GET", DISCOVER)], calls
    modes = ["interrupt-headers"]
    if research_path == "/ask":
        modes.append("interrupt-denied")
    for mode in modes:
        code, stdout, stderr, calls = run(server, entry, [*RESEARCH_ARGS, "--json"],
                                          mode=mode, seed="env", tty=(False, False))
        assert code == 130 and not stdout, (code, stdout, stderr)
        body = json.loads(stderr)
        assert body["tool_call_id"] == "01900000-0000-7000-8000-000000000002", body
        assert body["thread_id"] == "01900000-0000-7000-8000-000000000001", body
        assert body["error"].endswith("include tool_call_id and thread_id."), body
        assert "Research stopped. GitHits received your request, so it may still use credits." in body["error"], body
    thread = "018f47a6-7b32-7b1e-8f45-6a2d39c81720"
    for json_mode in (False, True):
        args = ["research", "--thread", thread, "Continue?"]
        if json_mode:
            args.append("--json")
        code, stdout, stderr, calls = run(server, entry, args, mode="interrupt",
                                         seed="env", tty=(False, False))
        assert calls == [("POST", research_path)], calls
        assert code == 130 and not stdout, (code, stdout, stderr)
        if json_mode:
            body = json.loads(stderr)
            assert body["code"] == "CANCELLED" and body["retryable"] is False
            assert body["thread_id"] == thread
            message = body["error"]
        else:
            assert f"Thread ID: {thread}" in stderr, stderr
            message = " ".join(stderr.split())
        assert "Research stopped. GitHits may have received your request, so it may still use credits." in message
        assert "Running it again may use more credits." in message
        if json_mode:
            assert message.endswith("include thread_id."), message
        else:
            assert f"include:\n\n  Thread ID: {thread}" in stderr, stderr


def check_research_terminal(server, entry, research_path):
    code, terminal, _, calls = run(server, entry, RESEARCH_ARGS, tty=(False, True),
                                   stderr_width=24, seed="env")
    assert code == 0 and calls.count(("POST", research_path)) == 1
    frames = terminal.split("\x1b[2K")[1:-1]
    assert frames and all(len(frame) <= 24 and frame.endswith("...") for frame in frames), frames
    assert RESEARCH_ANSWER["display_markdown"] in terminal

    if research_path == RESEARCH_STREAM:
        code, stdout, stderr, calls = run(
            server, entry, ["research", "github:org/repo#release  candidate", "why"],
            tty=(False, False), stderr_width=24,
        )
        assert code == 1 and not stdout and not calls
        assert '"github:org/repo@release  candidate"' in stderr
        code, stdout, stderr, calls = run(server, entry, RESEARCH_ARGS, tty=(False, False),
                                          stderr_width=24, seed="env", mode="terms")
        assert code == 1 and not stdout and calls == [("POST", research_path)]
        assert "githits settings terms accept" in [line.strip() for line in stderr.splitlines()]
        code, stdout, stderr, calls = run(server, entry, RESEARCH_ARGS, tty=(False, False),
                                          stderr_width=24, seed="env", mode="reauth")
        assert code == 1 and not stdout and calls == [("POST", research_path)]
        assert "Sign in again in the GitHits app" in " ".join(stderr.split())
        assert all(len(line) <= 24 for line in stderr.splitlines())
        code, stdout, stderr, calls = run(server, entry, RESEARCH_ARGS, tty=(False, False),
                                          stderr_width=24, seed="env", mode="hint")
        assert code == 1 and not stdout and calls == [("POST", research_path)]
        assert "githits pkg info npm:express" in [line.strip() for line in stderr.splitlines()]
        code, stdout, stderr, calls = run(server, entry, RESEARCH_ARGS, tty=(False, False),
                                          stderr_width=24, seed="env", mode="daily")
        assert code == 1 and not stdout and calls == [("POST", research_path)]
        assert "00:00 UTC" in " ".join(stderr.split()) and "\x1b" not in stderr
        assert "githits search --in 'npm:express' -- 'your query'" in stderr.splitlines()
        assert all(len(line) <= 24 or line.startswith("githits search ") for line in stderr.splitlines())
        _, _, wide, _ = run(server, entry, RESEARCH_ARGS, tty=(False, False),
                            stderr_width=200, seed="env", mode="daily")
        assert " ".join(wide.split()) == " ".join(stderr.split())
        assert all(len(line) <= 80 for line in wide.splitlines())
        code, stdout, stderr, calls = run(server, entry, RESEARCH_ARGS, tty=(False, False), stderr_width=24)
        assert code == 1 and not stdout and not calls
        assert "githits login" in stderr
        assert all(len(line) <= 24 for line in stderr.splitlines()), stderr


def check_accounts_config(server, entry):
    code, stdout, stderr, calls = run(
        server, entry, ["doctor", "--json"], accounts_url=server.base + "/prefix ",
    )
    assert code == 0 and not calls
    assert json.loads(stdout)["services"]["accountsUrl"]["value"] == server.base + "/prefix"

    code, stdout, stderr, calls = run(
        server, entry, ["settings", "--json", "show"], mode="cancel",
    )
    assert code == 1 and stdout == "" and calls == [("GET", DISCOVER), ("POST", "/register")]
    assert json.loads(stderr.splitlines()[-1])["code"] == "AUTH_REQUIRED"

    for args, base in [
        (["settings"], "http://remote.invalid"),
        (["settings", "show"], "https://user@accounts.invalid"),
        (["settings", "get", "license-mode"], "https://accounts.invalid?query"),
        (["settings", "set", "license-mode", "safe"], "https://accounts.invalid#fragment"),
        (["settings", "clear", "default-language-id"], "http://remote.invalid"),
        (TERMS, "http://remote.invalid"),
        ([*TERMS_ACCEPT, "--yes"], "http://remote.invalid"),
    ]:
        code, stdout, stderr, calls = run(
            server, entry, [*args, "--json"], accounts_url=base,
        )
        assert not calls, (args, calls)
        assert code == 1 and stdout == "" and base not in stderr, args
        assert "Invalid GITHITS_ACCOUNTS_URL" in json.loads(stderr)["error"], args


def sign_in_failure(client, mode, code, stdout, stderr, calls, expected_calls):
    # The browser URL contains per-attempt OAuth state and a PKCE challenge.
    def redact(text):
        text = re.sub(r'https?://[^\s"]+', "[URL]", text)
        for value in (TOKENS["access_token"], TOKENS["refresh_token"], "fixture-secret", "fixture-code"):
            text = text.replace(value, "[redacted]")
        return text

    return (f"{client} {mode}: code={code}, stdout={redact(stdout)!r}, stderr={redact(stderr)!r}, "
            f"calls={redact(repr(calls))}, expected_calls={expected_calls!r}")


def check(server, entry, research_path, client):
    code, stdout, stderr, calls = run(
        server, entry, [*TERMS, "--json"], seed="stale", accounts_url=server.base + " ",
    )
    assert code == 0 and json.loads(stdout) == {"terms_required": True}
    assert "Authentication complete. Loading terms status..." in stderr
    assert calls == [("GET", DISCOVER), ("POST", "/register"), ("POST", "/token"), ("GET", SETTINGS)]

    for seed in ("env", "stored"):
        code, stdout, stderr, calls = run(server, entry, [*TERMS, "--json"], seed=seed)
        assert code == 0 and json.loads(stdout) == {"terms_required": True}
        assert stderr == "" and calls == [("GET", SETTINGS)], seed

    code, stdout, stderr, calls = run(
        server, entry, [*TERMS_ACCEPT, "--yes"], mode="refresh-save", seed="stored", tty=(False, False), stderr_width=24,
    )
    assert code == 0 and "Terms of Service accepted." in stdout
    assert "  githits login --force" in stderr.splitlines()
    assert "the sign-in file could not be written. This command continues." in " ".join(stderr.split())
    for mode in ("refresh-save", "refresh-save-required"):
        code, stdout, stderr, calls = run(
            server, entry, [*TERMS_ACCEPT, "--yes", "--json"], mode=mode,
        )
        result = json.loads(JSON_LINE.findall(stdout)[-1])
        assert code == 0 and result["accepted"] == (mode == "refresh-save")
        assert result["token_refreshed"] is False
        assert result["warning"] == "Could not save your refreshed GitHits sign-in: the sign-in file could not be written. Once credential storage is writable, run `githits login --force`."
        assert stderr.count("Could not save your refreshed GitHits sign-in: the sign-in file could not be written. This command continues. Once credential storage is writable, sign in again:\n  githits login --force") == 1
        assert calls[-3:] == [("POST", ACCEPT), ("GET", DISCOVER), ("POST", "/token")]

    # A privileged process can still write in the read-only fixture directory.
    for interactive in ([False, True] if os.geteuid() != 0 else []):
        code, stdout, stderr, calls = run(
            server, entry, [*TERMS_ACCEPT, "--yes", "--json"], seed="proactive",
            tty=(interactive, interactive),
        )
        result = json.loads(stdout)
        assert code == 0 and result["accepted"] is True
        assert result["token_refreshed"] is False and "the sign-in file could not be written" in result["warning"]
        assert stderr.count("Could not save your refreshed GitHits sign-in: the sign-in file could not be written. This command continues. Once credential storage is writable, sign in again:\n  githits login --force") == 1
        assert calls == [("GET", DISCOVER), ("POST", "/token"), ("POST", ACCEPT)]

    code, stdout, stderr, calls = run(
        server, entry, [*TERMS_ACCEPT, "--json"], confirmation=b"y\n",
    )
    assert code == 0 and json.loads(JSON_LINE.findall(stdout)[-1])["accepted"] is True
    assert "Accept the GitHits Terms of Service at" in stdout
    assert "Authentication complete. Accepting terms..." in stderr
    assert calls == [
        ("GET", DISCOVER), ("POST", "/register"), ("POST", "/token"),
        ("POST", ACCEPT), ("GET", DISCOVER), ("POST", "/token"),
    ]

    code, stdout, stderr, calls = run(
        server, entry, [*TERMS_ACCEPT, "--json"], confirmation=b"\n",
        accounts_url="http://remote.invalid",
    )
    assert code == 0 and json.loads(JSON_LINE.findall(stdout)[-1]) == {"accepted": False}
    assert stderr == "" and not calls

    for args, field in [
        (["example", ""], "query"),
        (["example", "   "], "query"),
        (["example", "\n"], "query"),
        (["example", "\ufeff"], "query"),
        (["example", "fixture query", "--lang", "\u0085"], "--lang"),
        (["example", "fixture query", "--lang", ""], "--lang"),
        (["example", "fixture query", "-l", "  "], "--lang"),
        (["research", "", "fixture question"], "target"),
        (["research", "  ", "fixture question"], "target"),
        (["research", "\ufeff", "fixture question"], "target"),
        (["research", "\u0085"], "question"),
        (["research", "\ufeff"], "question"),
        (["research", "--thread", "11111111-1111-4111-8111-111111111111", "", "why"], "--thread"),
        (["research", "  "], "question"),
    ]:
        for terminal in (True, False):
            code, stdout, stderr, calls = run(
                server, entry, [*args, "--json"], tty=(terminal, terminal), mode="cancel",
            )
            assert code == 1 and stdout == "" and not calls, (args, calls)
            error = json.loads(stderr)
            assert error["code"] == "INVALID_ARGUMENT" and field in error["error"], args
            assert "\n" not in error["error"] and error["retryable"] is False, args

    code, stdout, stderr, calls = run(
        server, entry, ["research", "github:org/repo#release\u00a0candidate", "why"],
    )
    assert code == 1 and stdout == "" and not calls
    assert "github:org/repo@release\u00a0candidate" in stderr

    for args, field in [
        (["example", "--lang", "", "--", "--json"], "--lang"),
        (["research", "", "why"], "target"),
    ]:
        code, stdout, stderr, calls = run(
            server, entry, args, tty=(False, False), stderr_width=24,
        )
        assert code == 1 and stdout == "" and not calls
        assert field in stderr and not stderr.startswith("{"), args
        assert all(len(line) <= 24 for line in stderr.splitlines()), args

    code, stdout, stderr, calls = run(server, entry, ["example", "fixture query", "--json"])
    assert code == 1 and stdout == ""
    assert "Authentication complete. Running example search..." in stderr
    assert json.loads(stderr.splitlines()[-1])["code"] == "TERMS_ACCEPTANCE_REQUIRED"
    assert calls[:3] == [("GET", DISCOVER), ("POST", "/register"), ("POST", "/token")]
    assert calls[-1][1] in EXAMPLE_PATHS
    assert sum(path == "/register" for _, path in calls) == 1

    for json_flag in ([], ["--json"]):
        code, stdout, stderr, calls = run(server, entry, [*RESEARCH_ARGS, *json_flag])
        assert code == 0
        if json_flag:
            assert json.loads(stdout) == RESEARCH_ANSWER
        else:
            assert stdout.strip() == RESEARCH_ANSWER["display_markdown"]
        assert "Authentication complete. Running research..." in stderr
        assert calls == [
            ("GET", DISCOVER), ("POST", "/register"), ("POST", "/token"), ("POST", research_path),
        ]

    code, stdout, stderr, calls = run(
        server, entry, [*RESEARCH_ARGS, "--json"], mode="cancel",
    )
    assert code == 1 and stdout == "" and calls == [("GET", DISCOVER), ("POST", "/register")]
    assert json.loads(stderr.splitlines()[-1])["code"] == "AUTH_REQUIRED"

    code, stdout, stderr, calls = run(server, entry, ["research", "--json"])
    assert code == 1 and stdout == "" and not calls
    assert json.loads(stderr)["code"] == "INVALID_ARGUMENT"
    assert "Provide a question" in stderr

    eligible = ["pkg", "info", "npm:express", "--json"]
    action = "If this keeps happening, contact support@githits.com."
    recovery = (f"  Environment: {server.base}\n  You're using a custom environment.\n\n"
                "Sign in again:\n  githits login --force")
    for seed, command in [("expired", eligible[:-1]), ("stored", ["example", "why"])]:
        for flags in ([], ["--json"]):
            code, stdout, stderr, calls = run(
                server, entry, [*command, *flags], mode="missing-client", seed=seed, tty=(False, False),
            )
            assert code == 1 and not stdout and len(calls) == (1 if seed == "stored" else 0)
            if flags:
                payload = json.loads(stderr)
                assert payload["code"] == "AUTH_REQUIRED"
                assert payload["details"] == {"authSource": "local", "action": recovery}
            else:
                assert stderr.endswith(f"\n\n{recovery}\n")
    for command in (["example", "why"], RESEARCH_ARGS):
        for flags in ([], ["--json"]):
            code, stdout, stderr, calls = run(
                server, entry, [*command, *flags], seed="stored", mode="bad-refresh", tty=(False, False),
            )
            assert code == 1 and not stdout and len(calls) == 3
            assert calls[1:] == [("GET", DISCOVER), ("POST", "/token")]
            message = "The GitHits sign-in service returned an incomplete response."
            if flags:
                assert json.loads(stderr) == {
                    "error": message, "code": "PROTOCOL_ERROR", "retryable": False,
                    "details": {"action": action},
                }
            else:
                assert stderr == f"{message}\n\n{action}\n"
    for url, reason in [
        ("not-a-url", "an invalid URL"),
        ("http://example.test", "an insecure URL"),
        ("https://fixture@example.test", "a URL with a user name or password"),
    ]:
        code, stdout, stderr, calls = run(server, entry, eligible, mode=f"bad-url:{url}")
        assert code == 1 and not stdout and calls == [("GET", DISCOVER)]
        assert json.loads(stderr.splitlines()[-1]) == {
            "error": f"Could not start sign-in: The GitHits sign-in service returned {reason}.",
            "code": "AUTH_REQUIRED", "retryable": False, "details": {"action": action},
        }
    code, terminal, _, calls = run(
        server, entry, eligible[:-1], mode=f"malformed-{DISCOVER}", stderr_width=44,
    )
    assert code == 1 and calls == [("GET", DISCOVER)]
    assert action in " ".join(terminal.split())
    assert all(len(line) <= 44 for line in terminal[terminal.index("Could not start"):].splitlines())
    for path in (DISCOVER, "/register", "/token"):
        prefix = "Could not finish sign-in: " if path == "/token" else "Could not start sign-in: "
        message = prefix + "The GitHits sign-in service returned an incomplete response."
        for args in (eligible, eligible[:-1]):
            code, stdout, stderr, calls = run(server, entry, args, mode=f"malformed-{path}")
            assert code == 1 and not stdout and calls[-1][1] == path
            if "--json" in args:
                assert json.loads(stderr.splitlines()[-1]) == {
                    "error": message, "code": "AUTH_REQUIRED", "retryable": False,
                    "details": {"action": action},
                }
            else:
                assert stderr.endswith(f"{message}\n\n{action}\n")
    for mode, expected_calls in [
        ("cancel", [("GET", DISCOVER), ("POST", "/register")]),
        ("exchange", [("GET", DISCOVER), ("POST", "/register"), ("POST", "/token")]),
        ("registration", [("GET", DISCOVER), ("POST", "/register")]),
        ("save", [("GET", DISCOVER), ("POST", "/register"), ("POST", "/token")]),
    ]:
        code, stdout, stderr, calls = run(server, entry, eligible, mode=mode)
        failure = sign_in_failure(client, mode, code, stdout, stderr, calls, expected_calls)
        assert code == 1 and stdout == "" and calls == expected_calls, failure
        try:
            error = json.loads(stderr.splitlines()[-1])
        except (IndexError, json.JSONDecodeError):
            raise AssertionError(failure) from None
        assert isinstance(error, dict) and error.keys() == {"error", "code", "retryable"}, failure
        assert error["code"] == "AUTH_REQUIRED" and error["retryable"] is False, failure
        assert "try signing in again" not in stderr, failure
        if mode == "save":
            assert "run `githits login --force`" in error["error"], failure

    code, stdout, stderr, calls = run(server, entry, eligible[:-1], mode="registration")
    assert code == 1 and stdout == "" and len(calls) == 2
    assert "Run the same command again to try signing in again." in stderr

    for tty in [(False, False), (True, False), (False, True)]:
        code, stdout, stderr, calls = run(server, entry, eligible, tty=tty)
        assert code == 1 and stdout == "" and not calls, tty
        assert json.loads(stderr)["code"] == "AUTH_REQUIRED", tty

    for seed in ("recent", "future"):
        code, stdout, stderr, calls = run(server, entry, eligible, seed=seed)
        assert code == 1 and stdout == "" and not calls, seed
        assert json.loads(stderr)["code"] == "AUTH_REQUIRED", seed

    for args, expected in [
        (["settings", "set", "license-mode", "bogus"], None),
        (["settings", "get", "unknown"], "INVALID_ARGUMENT"),
        (["settings", "clear", "license-mode"], "INVALID_ARGUMENT"),
        ([*TERMS_ACCEPT, "--yes"], "AUTH_REQUIRED"),
        (TERMS_ACCEPT, "INVALID_ARGUMENT"),
    ]:
        tty = (False, False) if args[:len(TERMS_ACCEPT)] == TERMS_ACCEPT else (True, True)
        code, stdout, stderr, calls = run(server, entry, [*args, "--json"], tty=tty)
        assert code == 1 and stdout == "" and not calls, args
        error = json.loads(stderr)
        if expected:
            assert error["code"] == expected, args
        else:
            assert "Expected 'safe', 'yolo', or 'custom'." in error["error"], args


def main():
    typescript = Path(__file__).resolve().parent.parent / "src" / "cli.ts"
    native = Path(sys.argv[1]).resolve(strict=True)
    bun = shutil.which("bun")
    assert bun, "Bun is required for the TypeScript comparison"
    # Exercise explicit login and refresh before the automatic sign-in PTY cases.
    root = typescript.parent.parent
    subprocess.run([
        bun, "scripts/cli-smoke.ts", "--case", "auth", "--cli-bin", str(native),
        "--compare-cli-entry", "dist/cli.js",
    ], cwd=root, check=True)
    with ThreadingHTTPServer(("127.0.0.1", 0), Fixture) as server:
        server.base = f"http://127.0.0.1:{server.server_port}"
        thread = threading.Thread(target=server.serve_forever)
        thread.start()
        try:
            for name, entry, research_path in [
                ("TypeScript", [bun, str(typescript)], "/ask"),
                ("Rust", [str(native)], RESEARCH_STREAM),
            ]:
                check_research_terminal(server, entry, research_path)
                check_research_interrupt(server, entry, research_path)
                if name == "TypeScript":
                    for key, value in [
                        ("GITHITS_ENV", "staging"), ("GITHITS_MCP_URL", "bad"),
                        ("GITHITS_API_URL", "bad"), ("GITHITS_CODE_NAV_URL", "bad"),
                        ("HTTPS_PROXY", "proxy.corp:8080"),
                    ]:
                        code, stdout, stderr, calls = run(
                            server, entry, ["example", "fixture", "--json"], overrides={key: value},
                        )
                        assert code == 1 and not stdout and not calls, key
                        error = json.loads(stderr)
                        assert key in error["error"] and error["code"] == "INVALID_ARGUMENT", key
                    # Commander accepts "--" as a required option value.
                    code, stdout, stderr, calls = run(
                        server, entry, ["research", "why", "--thread", "--", "--json"],
                    )
                    assert code == 1 and stdout == "" and not calls
                    assert json.loads(stderr)["code"] == "INVALID_ARGUMENT"
                check_preparation(server, entry, name == "Rust")
                check_accounts_config(server, entry)
                check(server, entry, research_path, name)
                print(f"{name} automatic sign-in parity cases passed")
            code, stdout, stderr, calls = run(
                server, [str(native)], ["auth", "token"], tty=(False, False), stderr_width=24,
            )
            assert code == 1 and stdout == "" and not calls
            headline = stderr.split("\n\n")[0]
            assert " ".join(headline.split()) == "Authentication required to print token."
            assert all(len(line) <= 24 for line in headline.splitlines())
            origin = "https://git.kernel.org/pub/scm/git/git.git"
            for args, path in [
                (["search", "parse_options", "--in", f"{origin}@main"], NATIVE_SEARCH),
                (["resolve", "git"], NATIVE_RESOLVE),
                (["grep", "router", "npm:express"], NATIVE_GREP),
                (["code", "diff", "npm:express", "4.18.1..4.18.2", "--name-only"], NATIVE_CODE_DIFF),
            ]:
                code, stdout, stderr, calls = run(server, [str(native)], [*args, "--json"])
                assert code == 1 and stdout == ""
                continuation = "Resolving target" if path == NATIVE_RESOLVE else "Running command"
                assert f"Authentication complete. {continuation}..." in stderr
                assert json.loads(stderr.splitlines()[-1])["code"] == "TERMS_ACCEPTANCE_REQUIRED"
                assert calls == [
                    ("GET", DISCOVER), ("POST", "/register"), ("POST", "/token"), ("POST", path),
                    ("GET", DISCOVER), ("POST", "/token"), ("POST", path),
                ]
            for args, guidance in [
                (["resolve", origin], "Canonical target"),
                (["search", "parse_options", "--in", f"{origin}#main"], f"{origin}@main"),
            ]:
                code, stdout, stderr, calls = run(server, [str(native)], [*args, "--json"])
                assert code == 1 and stdout == "" and not calls
                error = json.loads(stderr)
                assert error["code"] == "INVALID_ARGUMENT" and guidance in error["error"]
            args = ["code", "diff", "npm:express", "4.18.1..4.18.2", "--stat", "--name-only", "--json"]
            code, stdout, stderr, calls = run(server, [str(native)], args)
            assert code == 1 and stdout == "" and not calls
            error = json.loads(stderr)
            assert error["code"] == "INVALID_ARGUMENT"
            assert "Choose only one diff view" in error["error"]
            # The native public API lacks explanations, so this is a local error.
            args = ["example", "fixture query", "--explain", "--json"]
            code, stdout, stderr, calls = run(server, [str(native)], args)
            assert code == 1 and stdout == "" and not calls
            assert json.loads(stderr)["code"] == "UNSUPPORTED_OPTION"
        finally:
            server.shutdown()
            thread.join()


if __name__ == "__main__":
    main()
