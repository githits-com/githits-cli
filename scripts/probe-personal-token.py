"""Check whether the development public API accepts an approved personal token."""

import http.client
import json
import os
import re
import sys


def probe():
    token = os.environ.get("GITHITS_DEV_PERSONAL_TOKEN", "")
    if not token.startswith(("ghi-", "sk-githits-")) or token.startswith("sk-githits-proj-"):
        return None, None

    connection = http.client.HTTPSConnection("api-dev.githits.dev", timeout=10)
    try:
        # Use the fixed HTTPS host directly, with no redirect or proxy forwarding.
        connection.request("GET", "/v1/packages/npm/express", headers={
            "Accept": "application/json",
            "Authorization": f"Bearer {token}",
        })
        response = connection.getresponse()
        status = response.status
        if status < 400:
            return status, None
        try:
            problem = json.loads(response.read(8192))
        except (ValueError, OSError, http.client.HTTPException):
            return status, None
        code = problem.get("code") if isinstance(problem, dict) else None
        if isinstance(code, str) and re.fullmatch(r"[A-Z][A-Z0-9_]{0,63}", code):
            return status, code
        return status, None
    except (ValueError, OSError, http.client.HTTPException):
        return None, None
    finally:
        connection.close()


if __name__ == "__main__":
    status, code = probe()
    print(json.dumps({"status": status, "code": code}))
    sys.exit(2 if status is None else int(not 200 <= status < 300))
