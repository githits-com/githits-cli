"""Exercise the native release's HTTPS clients with a private loopback CA."""

import json
from pathlib import Path
import socketserver
import ssl
import subprocess
import sys
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit


def make_certificates(directory):
    root, cert, key = (directory / name for name in ("root.pem", "leaf.pem", "leaf.key"))
    root_key = directory / "root.key"
    csr = directory / "leaf.csr"
    extensions = directory / "leaf.cnf"
    extensions.write_text(
        "basicConstraints=critical,CA:FALSE\n"
        "extendedKeyUsage=serverAuth\n"
        "subjectAltName=DNS:localhost,DNS:registry.npmjs.org\n"
    )

    def openssl(*args):
        subprocess.run(["openssl", *args], check=True, capture_output=True, timeout=10)

    openssl(
        "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2",
        "-subj", "/CN=GitHits TLS smoke root",
        "-addext", "basicConstraints=critical,CA:TRUE",
        "-keyout", root_key, "-out", root,
    )
    openssl(
        "req", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=GitHits TLS smoke leaf",
        "-keyout", key, "-out", csr,
    )
    openssl(
        "x509", "-req", "-in", csr, "-CA", root, "-CAkey", root_key,
        "-CAcreateserial", "-days", "2", "-extfile", extensions, "-out", cert,
    )
    roots = directory / "roots"
    roots.mkdir()
    (roots / "root.pem").write_bytes(root.read_bytes())
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain(cert, key)
    return tls, root, roots


def seed_oauth(home, mcp_url):
    auth = Path(home) / "githits" / "auth"
    auth.mkdir(parents=True)
    old = "2025-01-02T03:04:05.000Z"
    tokens = {
        "accessToken": "synthetic-expired-access",
        "refreshToken": "synthetic-refresh",
        "createdAt": old,
        "expiresAt": old,
    }
    client = {
        "clientId": "synthetic-client",
        "clientSecret": "synthetic-client-secret",
        "redirectUri": "http://127.0.0.1:1",
        "registeredAt": old,
    }
    (auth / "auth.json").write_text(json.dumps({"version": 1, "tokens": {mcp_url: tokens}}))
    (auth / "client.json").write_text(json.dumps({"version": 1, "clients": {mcp_url: client}}))


def verify(binary, tls, root, roots):
    seen = set()
    api_rejected = threading.Event()
    update_finished = threading.Event()

    class Api(BaseHTTPRequestHandler):
        def do_GET(self):
            path = urlsplit(self.path).path
            seen.add(path)
            if path == "/mcp/.well-known/oauth-authorization-server":
                self.respond(
                    200,
                    {f"{kind}_endpoint": f"{origin}/{kind}"
                     for kind in ("authorization", "registration", "token")},
                )
            elif path.startswith("/githits/"):
                update_finished.set()
                self.respond(200, {"name": "githits"})
            else:
                if self.server is action:
                    # Keep the plaintext action alive until the registry handshake completes.
                    update_finished.wait(timeout=2)
                self.respond(401, {"message": "Synthetic authentication rejection"})

        def do_POST(self):
            seen.add(urlsplit(self.path).path)
            self.rfile.read(int(self.headers["Content-Length"]))
            self.respond(200, {"access_token": "synthetic-rotated-access", "expires_in": 9000})

        def respond(self, status, body):
            payload = json.dumps(body).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        def log_message(self, *_):
            pass

    class HttpsApi(ThreadingHTTPServer):
        def get_request(self):
            connection, address = super().get_request()
            try:
                return tls.wrap_socket(connection, server_side=True), address
            except ssl.SSLError:
                api_rejected.set()
                raise

    class RegistryProxy(socketserver.StreamRequestHandler):
        def handle(self):
            # Handle only npm's CONNECT request. TLS terminates inside this fixture.
            self.request.settimeout(3)
            try:
                request = self.rfile.readline(1024)
                if request.split()[:2] != [b"CONNECT", b"registry.npmjs.org:443"]:
                    return
                while self.rfile.readline(1024) not in (b"\r\n", b""):
                    pass
                self.wfile.write(b"HTTP/1.1 200 Connection Established\r\n\r\n")
                with tls.wrap_socket(self.request, server_side=True) as tunnel:
                    Api(tunnel, self.client_address, self.server)
            except ssl.SSLError:
                update_finished.set()
            except OSError:
                # The CLI can close a timed-out connection.
                pass

    class ProxyServer(socketserver.ThreadingTCPServer):
        daemon_threads = True

    modes = [
        ("system roots reject private CA", "localhost", {}, False),
        ("SSL_CERT_FILE", "localhost", {"SSL_CERT_FILE": str(root)}, True),
        ("SSL_CERT_DIR", "localhost", {"SSL_CERT_DIR": str(roots)}, True),
        ("NODE_EXTRA_CA_CERTS", "localhost", {"NODE_EXTRA_CA_CERTS": str(root)}, False),
        ("wrong hostname", "127.0.0.1", {"SSL_CERT_FILE": str(root)}, False),
    ]
    commands = [
        ("public API", ["pkg", "info", "npm:express", "--json"], "/v1/packages/npm/express"),
        ("Accounts API", ["settings", "--json"], "/functions/v1/settings/me"),
        ("OAuth refresh", ["auth", "status"], "/token"),
    ]
    with (
        HttpsApi(("127.0.0.1", 0), Api) as api,
        ThreadingHTTPServer(("127.0.0.1", 0), Api) as action,
        ProxyServer(("127.0.0.1", 0), RegistryProxy) as proxy,
    ):
        for endpoint in (api, action, proxy):
            threading.Thread(target=endpoint.serve_forever, daemon=True).start()
        try:
            for label, host, trust, expected in modes:
                origin = f"https://{host}:{api.server_port}"
                cases = list(commands)
                if host == "localhost":
                    cases.append(("npm update", ["pkg", "info", "npm:express", "--json"], None))
                for client, args, path in cases:
                    seen.clear()
                    api_rejected.clear()
                    update_finished.clear()
                    check_update = client == "npm update"
                    public_api = f"http://127.0.0.1:{action.server_port}" if check_update else origin
                    with tempfile.TemporaryDirectory(prefix="githits-tls-home-") as home:
                        mcp = f"{origin}/mcp"
                        environment = {
                            "HOME": home, "XDG_CONFIG_HOME": home, "NO_COLOR": "1",
                            "GITHITS_AUTH_STORAGE": "file",
                            "GITHITS_PUBLIC_API_URL": public_api,
                            "GITHITS_ACCOUNTS_URL": origin, "GITHITS_MCP_URL": mcp,
                            "HTTPS_PROXY": f"http://127.0.0.1:{proxy.server_address[1]}",
                            "NO_PROXY": "localhost,127.0.0.1", **trust,
                        }
                        if check_update:
                            environment["CI"] = "1"  # Required-version lookup only.
                        else:
                            environment["npm_lifecycle_event"] = "npx"
                        if client == "OAuth refresh":
                            seed_oauth(home, mcp)
                        else:
                            environment["GITHITS_API_TOKEN"] = "synthetic-tls-token"
                        result = subprocess.run(
                            [binary, *args], env=environment, capture_output=True, timeout=8,
                        )
                    if check_update:
                        assert update_finished.is_set(), f"{label}: no npm TLS outcome"
                        reached = any(request.startswith("/githits/") for request in seen)
                    else:
                        reached = path in seen
                        # The server may process the last handshake record after the CLI exits.
                        rejected = api_rejected.is_set() if expected else api_rejected.wait(timeout=2)
                        assert rejected != expected, f"{label}: {client} TLS rejection"
                    assert reached == expected, f"{label}: {client} TLS request"
                    if client == "OAuth refresh" and expected:
                        assert result.stdout.startswith(b"Authenticated (token refreshed).")
                print(f"{label}: native HTTPS checks passed")
        finally:
            for endpoint in (api, action, proxy):
                endpoint.shutdown()


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="githits-tls-ca-") as directory:
        verify(str(Path(sys.argv[1]).resolve()), *make_certificates(Path(directory)))
