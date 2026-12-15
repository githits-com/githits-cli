"""Measure Ctrl-C while a Research response is pending or blocked on stdout."""
import ctypes
import os
import signal
import json
import subprocess
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

if os.name == "nt":
    kernel=ctypes.WinDLL("kernel32",use_last_error=True)
    kernel.FreeConsole()
    assert kernel.AllocConsole()

class Handler(BaseHTTPRequestHandler):
    def log_message(self,*args):
        pass
    def do_POST(self):
        assert self.path == "/v1/experimental/research/stream", self.path
        self.rfile.read(int(self.headers['content-length']))
        self.server.arrived.set()
        if self.server.pending:
            self.server.release.wait(15)
            return
        answer={"display_markdown":"test output "*16000}
        data=("event: result\ndata: "+json.dumps(answer)+"\n\n").encode()
        self.send_response(200)
        self.send_header("Content-Type","text/event-stream")
        self.send_header("Content-Length",str(len(data)))
        self.end_headers()
        self.wfile.write(data)

with ThreadingHTTPServer(("127.0.0.1",0),Handler) as server:
    threading.Thread(target=server.serve_forever,daemon=True).start()
    url="http://127.0.0.1:"+str(server.server_port)
    env={**os.environ,"GITHITS_DISABLE_UPDATE_CHECK":"1"}
    for var in ["GITHITS_PUBLIC_API_URL","GITHITS_API_URL","GITHITS_CODE_NAV_URL","GITHITS_MCP_URL"]:
        env[var]=url
    for pending in (True,False):
        server.arrived=threading.Event()
        server.release=threading.Event()
        server.pending=pending
        if os.name=="nt":
            assert kernel.SetConsoleCtrlHandler(None,False)
        p=subprocess.Popen([sys.argv[1],"research","npm:express","How does routing work?","--json"],env=env,stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.PIPE,bufsize=0)
        try:
            assert server.arrived.wait(10),("no loopback request",p.poll())
            if not pending:
                assert p.stdout.read(1)==b"{"
                assert p.poll() is None
            if os.name=="nt":
                assert kernel.SetConsoleCtrlHandler(None,True)
                assert kernel.GenerateConsoleCtrlEvent(0,0)
            else:
                p.send_signal(signal.SIGINT)
            result={"case":"pending" if pending else "blocked"}
            try:
                result["exit"]=p.wait(timeout=5)
            except subprocess.TimeoutExpired:
                result["timeout"]=True
                data,err=p.communicate(timeout=5)
                result["drained"]=len(data)
                result["after_drain"]=p.returncode
            print(json.dumps(result),flush=True)
        finally:
            server.release.set()
            if p.poll() is None:
                p.kill()
                p.wait()
    server.shutdown()
