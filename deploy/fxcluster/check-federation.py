#!/usr/bin/env python3
"""Verify public federation initiation without a user password or token."""
import json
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
    assert url.scheme == "https" and url.netloc == "auth.entelechia.cloud"
    assert url.path == "/oauth/v2/authorize"
    assert params["redirect_uri"] == [base + "/api/auth/callback/zitadel"]
    assert params["code_challenge_method"] == ["S256"]
    assert params["state"] and params["nonce"]
    assert response.headers.get_all("Set-Cookie")
print("PASS: real Zitadel redirect, exact callback, PKCE S256, state, nonce, cookie")
print("Interactive completion requires the user's own Zitadel session.")
