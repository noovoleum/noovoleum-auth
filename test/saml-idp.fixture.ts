// A local SAML identity provider for the f-saml proofs (contract/designs/sso-self-serve.md §Proofs, SAML rows): an RSA
// key, a self-signed X.509 certificate built here as DER (no openssl, no XML library), its IdP metadata, and Responses
// whose Assertion carries an enveloped RSA-SHA256 XML signature over its exclusive-c14n form. The XML is written
// already canonical — attributes in c14n order, no self-closing tags and no whitespace inside the signed subtree, the
// namespaces it uses declared on its root — so the bytes signed are the bytes a verifier canonicalizes.
import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto"

const der = (tag: number, ...parts: Buffer[]) => {
  const body = Buffer.concat(parts)
  const len: number[] = []
  for (let n = body.length; n > 0; n >>= 8) len.unshift(n & 0xff)
  return Buffer.concat([Buffer.from([tag, ...(body.length < 0x80 ? [body.length] : [0x80 | len.length, ...len])]), body])
}
const seq = (...parts: Buffer[]) => der(0x30, ...parts)
const oid = (hex: string) => der(0x06, Buffer.from(hex, "hex"))
const utcTime = (d: Date) => der(0x17, Buffer.from(`${d.toISOString().replace(/[-:T]/g, "").slice(2, 14)}Z`))
const SHA256_WITH_RSA = seq(oid("2a864886f70d01010b"), der(0x05))

/** A one-day self-signed RSA certificate: base64 DER body, PEM, and the private key that signs for it. */
export function selfSignedCertificate(cn: string): { privateKey: KeyObject; body: string; pem: string } {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 })
  const name = seq(der(0x31, seq(oid("550403"), der(0x0c, Buffer.from(cn)))))
  const now = Date.now()
  const tbs = seq(der(0xa0, der(0x02, Buffer.from([2]))), der(0x02, Buffer.concat([Buffer.from([1]), randomBytes(8)])), SHA256_WITH_RSA, name,
    seq(utcTime(new Date(now - 3_600_000)), utcTime(new Date(now + 86_400_000))), name, publicKey.export({ type: "spki", format: "der" }))
  const body = seq(tbs, SHA256_WITH_RSA, der(0x03, Buffer.concat([Buffer.from([0]), sign("sha256", tbs, privateKey)]))).toString("base64")
  return { privateKey, body, pem: `-----BEGIN CERTIFICATE-----\n${body.match(/.{1,64}/g)!.join("\n")}\n-----END CERTIFICATE-----` }
}

const NS_P = "urn:oasis:names:tc:SAML:2.0:protocol"
const NS_A = "urn:oasis:names:tc:SAML:2.0:assertion"
const NS_DS = "http://www.w3.org/2000/09/xmldsig#"
const PERSISTENT = "urn:oasis:names:tc:SAML:2.0:nameid-format:persistent"

export type SamlResponseInput = {
  acsUrl: string; audience: string; nameId: string; email: string
  /** Which element carries the enveloped signature: the Assertion (default), only the outer Response, or none. */
  inResponseTo?: string; sign?: "assertion" | "response" | "none"; assertionId?: string; signer?: KeyObject
  /** NameID Format: defaults to persistent; null omits the attribute (unspecified/transient cases). */
  nameIdFormat?: string | null
}

/** One IdP: entity ID, redirect-binding SSO URL, signing certificate, its metadata document and a Response builder. */
export function samlIdp(entityId: string, ssoUrl: string, cert = selfSignedCertificate("stub-saml-idp")) {
  const metadata = `<md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata" entityID="${entityId}">`
    + `<md:IDPSSODescriptor WantAuthnRequestsSigned="false" protocolSupportEnumeration="${NS_P}">`
    + `<md:KeyDescriptor use="signing"><ds:KeyInfo xmlns:ds="${NS_DS}"><ds:X509Data><ds:X509Certificate>${cert.body}</ds:X509Certificate></ds:X509Data></ds:KeyInfo></md:KeyDescriptor>`
    + `<md:NameIDFormat>${PERSISTENT}</md:NameIDFormat>`
    + `<md:SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect" Location="${ssoUrl}"/>`
    + `</md:IDPSSODescriptor></md:EntityDescriptor>`
  /** The ds:Signature over `canonical` (the signed element as exclusive c14n renders it once the signature is removed). */
  const signature = (id: string, canonical: string, signer: KeyObject) => {
    const digest = createHash("sha256").update(canonical).digest("base64")
    const signedInfo = (decl: string) => `<ds:SignedInfo${decl}>`
      + `<ds:CanonicalizationMethod Algorithm="http://www.w3.org/2001/10/xml-exc-c14n#"></ds:CanonicalizationMethod>`
      + `<ds:SignatureMethod Algorithm="http://www.w3.org/2001/04/xmldsig-more#rsa-sha256"></ds:SignatureMethod>`
      + `<ds:Reference URI="#${id}"><ds:Transforms>`
      + `<ds:Transform Algorithm="http://www.w3.org/2000/09/xmldsig#enveloped-signature"></ds:Transform>`
      + `<ds:Transform Algorithm="http://www.w3.org/2001/10/xml-exc-c14n#"></ds:Transform></ds:Transforms>`
      + `<ds:DigestMethod Algorithm="http://www.w3.org/2001/04/xmlenc#sha256"></ds:DigestMethod><ds:DigestValue>${digest}</ds:DigestValue>`
      + `</ds:Reference></ds:SignedInfo>`
    // Exclusive c14n renders the ds namespace on SignedInfo itself (visibly used, no rendered ancestor).
    const value = sign("sha256", Buffer.from(signedInfo(` xmlns:ds="${NS_DS}"`)), signer).toString("base64")
    return `<ds:Signature xmlns:ds="${NS_DS}">${signedInfo("")}<ds:SignatureValue>${value}</ds:SignatureValue></ds:Signature>`
  }
  /** Base64 SAMLResponse (HTTP-POST binding). Values are plain ASCII without XML specials, so no escaping is needed.
   *  Each element declares the namespaces it uses itself, so the Response is canonical as written too. */
  const response = (r: SamlResponseInput) => {
    const now = Date.now()
    const at = (ms: number) => new Date(now + ms).toISOString()
    const mode = r.sign ?? "assertion"
    const signer = r.signer ?? cert.privateKey
    const id = r.assertionId ?? `_a${randomBytes(16).toString("hex")}`
    const rid = `_r${randomBytes(16).toString("hex")}`
    const irt = r.inResponseTo ? ` InResponseTo="${r.inResponseTo}"` : ""
    const fmt = r.nameIdFormat === undefined ? PERSISTENT : r.nameIdFormat
    const open = `<saml:Assertion xmlns:saml="${NS_A}" ID="${id}" IssueInstant="${at(0)}" Version="2.0">`
    const issuer = `<saml:Issuer>${entityId}</saml:Issuer>`
    const rest = `<saml:Subject><saml:NameID${fmt === null ? "" : ` Format="${fmt}"`}>${r.nameId}</saml:NameID>`
      + `<saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer">`
      + `<saml:SubjectConfirmationData${irt} NotOnOrAfter="${at(300_000)}" Recipient="${r.acsUrl}"></saml:SubjectConfirmationData>`
      + `</saml:SubjectConfirmation></saml:Subject>`
      + `<saml:Conditions NotBefore="${at(-60_000)}" NotOnOrAfter="${at(300_000)}"><saml:AudienceRestriction><saml:Audience>${r.audience}</saml:Audience></saml:AudienceRestriction></saml:Conditions>`
      + `<saml:AuthnStatement AuthnInstant="${at(0)}" SessionIndex="${id}"><saml:AuthnContext><saml:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport</saml:AuthnContextClassRef></saml:AuthnContext></saml:AuthnStatement>`
      + `<saml:AttributeStatement><saml:Attribute Name="email" NameFormat="urn:oasis:names:tc:SAML:2.0:attrname-format:basic"><saml:AttributeValue>${r.email}</saml:AttributeValue></saml:Attribute></saml:AttributeStatement>`
      + `</saml:Assertion>`
    const assertion = open + issuer + (mode === "assertion" ? signature(id, open + issuer + rest, signer) : "") + rest
    const head = `<samlp:Response xmlns:samlp="${NS_P}" Destination="${r.acsUrl}" ID="${rid}"${irt} IssueInstant="${at(0)}" Version="2.0">`
      + `<saml:Issuer xmlns:saml="${NS_A}">${entityId}</saml:Issuer>`
    const tail = `<samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"></samlp:StatusCode></samlp:Status>${assertion}</samlp:Response>`
    const xml = head + (mode === "response" ? signature(rid, head + tail, signer) : "") + tail
    return Buffer.from(xml).toString("base64")
  }
  return { entityId, ssoUrl, cert, metadata, response }
}
