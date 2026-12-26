type CodeEmailKind = "sign-in" | "confirmation"

const sixDigits = (otp: string) => { if (otp.length !== 6 || /[^0-9]/.test(otp)) throw new Error("Invalid email code format") }
const codeBlock = (otp: string) =>
  `<div style="font-family:Consolas,'Courier New',monospace;font-size:36px;font-weight:700;letter-spacing:5px;line-height:44px">${otp}</div>`

/** One sign-in email, two ways in: the link for the browser that asked, the code for any other device. */
export function magicLinkEmail(link: string, otp: string) {
  const url = new URL(link)
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.pathname !== "/sign-in" || url.search || !/^#magic=[A-Za-z0-9_-]{43}$/.test(url.hash)) throw new Error("Invalid sign-in link")
  sixDigits(otp)
  const href = url.href.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;")
  const instruction = "Open the link in the browser where you started signing in, then confirm. On another device, enter the code instead."
  const expiry = "The link and code expire in 5 minutes and work once."
  const warning = "Do not forward this email or share the code."
  const unexpected = "If you didn't try to sign in, ignore this email."
  return authEmail("Your Noovoleum sign-in link and code", "Account sign-in", "Sign in to Noovoleum", instruction,
    `<a href="${href}" style="display:inline-block;padding:13px 22px;border-radius:6px;background:#0a5914;color:#fff;font-weight:700;text-decoration:none">Open sign-in link</a>
              <div style="margin:18px 0 2px;font-size:14px;line-height:20px;color:#315438">or enter this code</div>
              ${codeBlock(otp)}`,
    expiry, warning, unexpected,
    `Your Noovoleum sign-in code is ${otp}. ${expiry}\n\n${instruction}\n\n${url.href}\n\n${warning}\n\n${unexpected}`)
}

/** Code-only emails deliberately have no links, remote images or tracking. */
export function codeEmail(otp: string, kind: CodeEmailKind) {
  sixDigits(otp)
  const signIn = kind === "sign-in"
  const subject = `Your Noovoleum ${kind} code`
  const title = signIn ? "Your sign-in code" : "Confirm a security action"
  const instruction = signIn
    ? "Enter this code where you started signing in."
    : "Enter this code on the Noovoleum screen that asked for it."
  const unexpected = signIn ? "If you didn't try to sign in, ignore this email." : "If you didn't start this change, ignore this email."
  const expiry = "It expires in 5 minutes."
  const text = `${subject} is ${otp}. ${expiry}\n\n${instruction} Do not share this code.\n\n${unexpected}`
  return authEmail(subject, signIn ? "Account sign-in" : "Security confirmation", title, instruction,
    codeBlock(otp),
    expiry, "Do not share this code.", unexpected, text)
}

/** CONSOLE §1 alert: an owner added another owner. Sent to every owner, including the new one. */
export function ownerChangeEmail(name: string, email: string, by: string, removed: boolean) {
  const html = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
  const subject = removed ? "A Noovoleum instance owner was removed" : "A Noovoleum instance owner was added"
  const instruction = removed ? `${by} removed ${name} (${email}) as an instance owner.` : `${by} added ${name} (${email}) as an instance owner.`
  const expiry = "Owners have full control of Noovoleum Auth."
  const unexpected = "If you didn't expect this change, check Instance admins and the audit log now."
  return authEmail(subject, "Security alert", removed ? "Instance owner removed" : "New instance owner", html(instruction),
    `<div style="font-size:18px;font-weight:700;line-height:26px">${html(name)}<br><span style="font-size:14px;font-weight:400">${html(email)}</span></div>`,
    expiry, "This alert is sent to every instance owner.", unexpected,
    `${instruction}\n\n${expiry}\n\n${unexpected}`)
}

const FACTOR = {
  "pin-set": ["A PIN was set", "A PIN was set on your account. It confirms actions while you are signed in."],
  "pin-changed": ["Your PIN was changed", "The PIN of your account was changed."],
  "pin-reset": ["Your PIN was removed", "An administrator removed the PIN of your account. You choose a new one at your next sign-in or the next time you confirm something."],
  "passkeys-reset": ["Your PIN and passkeys were removed", "An administrator removed the PIN and passkeys of your account. You set up a new one at your next sign-in or the next time you confirm something."],
  "passkey-added": ["A passkey was added", "A passkey was added to your account. It signs you in and confirms actions."],
  "passkey-removed": ["A passkey was removed", "A passkey was removed from your account. It no longer signs you in."],
  "authenticator-added": ["An authenticator was set up", "An authenticator app was set up on your account. It confirms actions."],
} as const
/** What confirms this person's actions changed. No links, like every other Auth email. */
export function factorEmail(what: keyof typeof FACTOR) {
  const [title, text] = FACTOR[what], unexpected = "If this wasn't you, tell an administrator now."
  return authEmail(title, "Security notice", title, text, `<div style="font-size:16px;font-weight:700;line-height:24px">${title}</div>`,
    "Nothing to do if this was you.", unexpected, "", `${text}\n\n${unexpected}`)
}
/** An account with an instance role got a passkey or an authenticator: to the other instance owners. */
export function ownerFactorEmail(name: string, email: string, kind: "passkey" | "authenticator") {
  const html = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
  const what = kind === "passkey" ? "a passkey" : "an authenticator", subject = `An instance admin added ${what}`
  const instruction = `${name} (${email}) added ${what}. It can confirm changes to Noovoleum Auth.`
  const expiry = "If you didn't expect this, ask them another way than email.", unexpected = "If it wasn't them, remove their instance roles first, then suspend the account."
  return authEmail(subject, "Security alert", subject, html(instruction),
    `<div style="font-size:18px;font-weight:700;line-height:26px">${html(name)}<br><span style="font-size:14px;font-weight:400">${html(email)}</span></div>`,
    expiry, "This alert is sent to the other instance owners.", unexpected, `${instruction}\n\n${expiry}\n\n${unexpected}`)
}

function authEmail(subject: string, label: string, title: string, instruction: string, action: string, expiry: string, warning: string, unexpected: string, text: string) {
  const html = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title></head>
<body style="margin:0;padding:0;background:#f2f6f0;color:#17251a;font-family:Arial,Helvetica,sans-serif">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" bgcolor="#f2f6f0" style="background:#f2f6f0">
    <tr><td align="center" style="padding:32px 12px">
      <!--[if mso]><table role="presentation" width="536" align="center" cellspacing="0" cellpadding="0"><tr><td><![endif]-->
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:536px;border:1px solid #d9e5d9;border-radius:16px">
        <tr><td bgcolor="#0a5914" style="padding:18px 24px;border-radius:15px 15px 0 0;background:#0a5914;color:#ffffff;font-size:20px;font-weight:700;line-height:26px">Noovoleum <span style="color:#d5eed8;font-size:14px;font-weight:400">&nbsp; / &nbsp; Auth</span></td></tr>
        <tr><td bgcolor="#ffffff" style="padding:28px 24px;border-radius:0 0 15px 15px;background:#ffffff;color:#17251a">
          <p style="margin:0 0 8px;color:#0a5914;font-size:12px;font-weight:700;letter-spacing:1.4px;line-height:18px;text-transform:uppercase">${label}</p>
          <h1 style="margin:0 0 12px;color:#17251a;font-size:28px;line-height:34px;font-weight:700">${title}</h1>
          <p style="margin:0 0 20px;color:#3a4d3d;font-size:16px;line-height:24px">${instruction}</p>
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
            <tr><td align="center" bgcolor="#eaf5ea" style="padding:16px 10px;border:1px solid #cce3ce;border-radius:10px;background:#eaf5ea;color:#0a4512">
              ${action}
              <div style="margin-top:4px;font-size:14px;line-height:20px;color:#315438">${expiry}</div>
            </td></tr>
          </table>
          <p style="margin:18px 0 0;color:#17251a;font-size:14px;font-weight:700;line-height:20px">${warning}</p>
          <p style="margin:4px 0 0;color:#4b5d4d;font-size:14px;line-height:20px">${unexpected}</p>
        </td></tr>
      </table>
      <!--[if mso]></td></tr></table><![endif]-->
    </td></tr>
  </table>
</body>
</html>`
  return {
    Subject: { Data: subject, Charset: "UTF-8" },
    Body: { Text: { Data: text, Charset: "UTF-8" }, Html: { Data: html, Charset: "UTF-8" } },
  }
}
