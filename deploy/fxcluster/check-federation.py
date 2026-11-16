#!/usr/bin/env python3
"""Verify public federation initiation without a user password or token."""
import json
import os
import re
import urllib.parse
import urllib.request

# Historical probe: supply the approved EXISTING values; no inferred company/private origin.
base = os.environ["PUBLIC_URL"].rstrip("/")
provider = os.environ["FEDERATION_PROVIDER"]
expected = urllib.parse.urlsplit(os.environ["FEDERATION_AUTHORIZE_URL"])
assert urllib.parse.urlsplit(base).scheme == "https" and expected.scheme == "https"
request = urllib.request.Request(
    base + "/api/auth/sign-in/social",
    data=json.dumps({"provider": provider, "callbackURL": base + "/", "disableRedirect": True}).encode(),
    headers={"Content-Type": "application/json", "Origin": base, "User-Agent": "Mozilla/5.0"},
)
with urllib.request.urlopen(request, timeout=20) as response:
    body = json.load(response)
    url = urllib.parse.urlsplit(body["url"])
    params = urllib.parse.parse_qs(url.query)
    checks = {
        "provider host": url.scheme == expected.scheme and url.netloc == expected.netloc,
        "authorize path": url.path == expected.path,
        "exact callback": params.get("redirect_uri") == [base + "/api/auth/callback/" + provider],
        "PKCE S256": params.get("code_challenge_method") == ["S256"],
        "PKCE challenge": re.fullmatch(r"[A-Za-z0-9_-]{43,128}", (params.get("code_challenge") or [""])[0]) is not None,
        "state and nonce": bool(params.get("state") and params.get("nonce")),
        "cookie": bool(response.headers.get_all("Set-Cookie")),
    }
    failed = [name for name, ok in checks.items() if not ok]
    if failed:
        raise SystemExit("FAIL: " + ", ".join(failed))
print("PASS: real provider redirect, exact callback, PKCE S256, state, nonce, cookie")
print("Interactive completion requires the user's own Zitadel session.")
