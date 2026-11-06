#!/usr/bin/env python3
"""Verify public federation initiation without a user password or token."""
import json
import re
import urllib.parse
import urllib.request

base = "https://noov-auth.entelechia.cloud"
request = urllib.request.Request(
    base + "/api/auth/sign-in/social",
    data=json.dumps({"provider": "zitadel", "callbackURL": base + "/", "disableRedirect": True}).encode(),
    headers={"Content-Type": "application/json", "Origin": base, "User-Agent": "Mozilla/5.0"},
)
with urllib.request.urlopen(request, timeout=20) as response:
    body = json.load(response)
    url = urllib.parse.urlsplit(body["url"])
    params = urllib.parse.parse_qs(url.query)
    checks = {
        "zitadel host": url.scheme == "https" and url.netloc == "auth.entelechia.cloud",
        "authorize path": url.path == "/oauth/v2/authorize",
        "exact callback": params.get("redirect_uri") == [base + "/api/auth/callback/zitadel"],
        "PKCE S256": params.get("code_challenge_method") == ["S256"],
        "PKCE challenge": re.fullmatch(r"[A-Za-z0-9_-]{43,128}", (params.get("code_challenge") or [""])[0]) is not None,
        "state and nonce": bool(params.get("state") and params.get("nonce")),
        "cookie": bool(response.headers.get_all("Set-Cookie")),
    }
    failed = [name for name, ok in checks.items() if not ok]
    if failed:
        raise SystemExit("FAIL: " + ", ".join(failed))
print("PASS: real Zitadel redirect, exact callback, PKCE S256, state, nonce, cookie")
print("Interactive completion requires the user's own Zitadel session.")
