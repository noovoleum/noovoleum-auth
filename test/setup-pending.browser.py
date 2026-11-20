"""Browser regression against a disposable Auth server with an existing local user."""
from playwright.sync_api import expect


def verify_pending_sign_in(page, origin, email, password):
    page.goto(origin + "/")
    expect(page).to_have_url(origin + "/setup")
    page.goto(origin + "/sign-in")
    page.get_by_label("Email", exact=True).fill(email)
    page.get_by_label("Password", exact=True).fill(password)
    with page.expect_response("**/api/auth/sign-in/email") as sign_in:
        page.get_by_role("button", name="Sign in", exact=True).click()
    assert sign_in.value.ok, "Existing account sign-in failed"
    expect(page.get_by_role("main").get_by_text("You are not a member of any organisation yet.", exact=False)).to_be_visible()
    expect(page).to_have_url(origin + "/")
    assert page.request.get(origin + "/v1/me").ok
    assert page.request.get(origin + "/v1/setup").ok, "Normal sign-in must leave setup pending"
