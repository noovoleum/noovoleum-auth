package noovauth

import (
	"context"
	"crypto/rand"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	jose "github.com/go-jose/go-jose/v4"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"strings"
	"sync"
	"time"
)

type cachedToken struct {
	transport Transport
	until     time.Time
}
type Client struct {
	mu                                 sync.Mutex
	tokens                             map[string]cachedToken
	issuer, app, clientID, secret, key string
	HTTPClient                         *http.Client
	JWKS                               json.RawMessage // optional operator-pinned keys
	Log                                func(string)
}

func FromEnv() (*Client, error) {
	c := &Client{issuer: os.Getenv("NOOV_AUTH_ISSUER"), app: os.Getenv("NOOV_AUTH_APP"), clientID: os.Getenv("NOOV_AUTH_CLIENT_ID"), secret: os.Getenv("NOOV_AUTH_CLIENT_SECRET"), key: os.Getenv("NOOV_AUTH_CLIENT_KEY"), Log: func(s string) { log.Print(s) }}
	if c.issuer == "" || c.app == "" || c.clientID == "" || c.secret == "" && c.key == "" {
		return nil, errors.New("noovauth: missing environment variable")
	}
	u, e := url.Parse(c.issuer)
	if e != nil || u.Scheme != "https" || u.Host == "" || !ident.MatchString(c.clientID) || !regexpApp(c.app) {
		return nil, rejected
	}
	return c, nil
}
func regexpApp(s string) bool                { return len(s) >= 2 && len(s) <= 32 && role.MatchString(s) }
func (c *Client) String() string             { return "NoovAuth{credentials:[REDACTED]}" }
func (c *Client) GoString() string           { return c.String() }
func (c *Client) Format(s fmt.State, v rune) { io.WriteString(s, c.String()) }
func (c *Client) credentials(ctx context.Context, path string) (Transport, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	u, _ := url.Parse(c.issuer)
	resource := u.Scheme + "://" + u.Host + path
	if cache, ok := c.tokens[resource]; ok && time.Now().Before(cache.until) {
		// Cache the credential lease, not a stale transport configuration.
		t := cache.transport
		t.Client = c.HTTPClient
		return t, nil
	}
	endpoint := c.issuer + "/oauth2/token"
	form := url.Values{"grant_type": {"client_credentials"}, "resource": {resource}}
	scope := "apps:register"
	if path == "/v1/decisions" {
		scope = "decisions"
	}
	form.Set("scope", scope)
	auth := ""
	if c.key != "" {
		var key any
		alg := jose.ES256
		var kid string
		if strings.HasPrefix(c.key, "{") {
			var j jose.JSONWebKey
			if e := json.Unmarshal([]byte(c.key), &j); e != nil {
				return Transport{}, e
			}
			key = j.Key
			kid = j.KeyID
			if j.Algorithm != "" {
				alg = jose.SignatureAlgorithm(j.Algorithm)
			}
		} else {
			p, _ := pem.Decode([]byte(c.key))
			if p == nil {
				return Transport{}, rejected
			}
			var e error
			key, e = x509.ParsePKCS8PrivateKey(p.Bytes)
			if e != nil {
				return Transport{}, e
			}
		}
		opts := &jose.SignerOptions{}
		if kid != "" {
			opts.WithHeader("kid", kid)
		}
		signer, e := jose.NewSigner(jose.SigningKey{Algorithm: alg, Key: key}, opts)
		if e != nil {
			return Transport{}, e
		}
		nonce := make([]byte, 16)
		if _, e = rand.Read(nonce); e != nil {
			return Transport{}, e
		}
		b, _ := json.Marshal(map[string]any{"iss": c.clientID, "sub": c.clientID, "aud": endpoint, "iat": time.Now().Unix(), "exp": time.Now().Unix() + 60, "jti": hex.EncodeToString(nonce)})
		signed, e := signer.Sign(b)
		if e != nil {
			return Transport{}, e
		}
		assertion, e := signed.CompactSerialize()
		if e != nil {
			return Transport{}, e
		}
		form.Set("client_id", c.clientID)
		form.Set("client_assertion_type", "urn:ietf:params:oauth:client-assertion-type:jwt-bearer")
		form.Set("client_assertion", assertion)
	} else {
		auth = "Basic " + base64.StdEncoding.EncodeToString([]byte(url.QueryEscape(c.clientID)+":"+url.QueryEscape(c.secret)))
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	r, e := http.NewRequestWithContext(ctx, "POST", endpoint, strings.NewReader(form.Encode()))
	if e != nil {
		return Transport{}, e
	}
	r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	if auth != "" {
		r.Header.Set("Authorization", auth)
	}
	cl := c.HTTPClient
	if cl == nil {
		cl = &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return rejected }}
	}
	res, e := cl.Do(r)
	if e != nil {
		return Transport{}, e
	}
	defer res.Body.Close()
	b, e := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	if e != nil {
		return Transport{}, e
	}
	m, e := StrictJSON(b)
	if e != nil {
		return Transport{}, e
	}
	typ, _ := m["token_type"].(string)
	if res.StatusCode != 200 || !text(m["access_token"]) || !strings.EqualFold(typ, "Bearer") {
		return Transport{}, rejected
	}
	t := Transport{BaseURL: u.Scheme + "://" + u.Host, Token: m["access_token"].(string), Client: c.HTTPClient}
	var expiry int64
	if seconds, ok := number(m["expires_in"]); ok && seconds > 0 {
		expiry = time.Now().Unix() + seconds
	}
	parts := strings.Split(t.Token, ".")
	if len(parts) == 3 {
		if raw, e := base64.RawURLEncoding.DecodeString(parts[1]); e == nil {
			if claims, e := StrictJSON(raw); e == nil {
				if exp, ok := number(claims["exp"]); ok && (expiry == 0 || exp < expiry) {
					expiry = exp
				}
			}
		}
	}
	if expiry > 0 {
		if c.tokens == nil {
			c.tokens = map[string]cachedToken{}
		}
		c.tokens[resource] = cachedToken{t, time.Unix(expiry-30, 0)}
	}
	return t, nil
}
func (c *Client) RegisterPermissions(ctx context.Context, manifest any) error {
	raw, e := json.Marshal(manifest)
	if e != nil {
		return e
	}
	m, e := StrictJSON(raw)
	if e != nil {
		return e
	}
	version, ok := number(m["manifest_version"])
	if !ok || version < 0 {
		return rejected
	}
	t, e := c.credentials(ctx, "/v1/apps")
	if e != nil {
		return e
	}
	for attempt := 0; attempt <= 5; attempt++ {
		stored, etag, e := request(ctx, t, "/v1/apps/"+c.app, "GET", nil, nil)
		if e != nil {
			var he *HTTPError
			if !errors.As(e, &he) || he.Status != 404 {
				return e
			}
			etag = ""
		} else {
			if v, ok := number(stored["manifest_version"]); ok && v >= version {
				return nil
			}
			if etag == "" {
				return errors.New("noovauth: missing ETag")
			}
		}
		_, e = RegisterPermissions(ctx, t, c.app, manifest, etag)
		if e == nil {
			return nil
		}
		var he *HTTPError
		if errors.As(e, &he) && he.Status == 409 && he.Code == "stale_manifest" {
			if c.Log != nil {
				c.Log("noovauth: stale_manifest ignored")
			}
			return nil
		}
		if !errors.As(e, &he) || he.Status != 412 || attempt == 5 {
			return e
		}
		jitter := make([]byte, 1)
		if _, e = rand.Read(jitter); e != nil {
			return e
		}
		timer := time.NewTimer(time.Duration(10+int(jitter[0])%40) * time.Millisecond)
		select {
		case <-ctx.Done():
			timer.Stop()
			return ctx.Err()
		case <-timer.C:
		}
	}
	return rejected
}
func (c *Client) VerifyAccessToken(token, audience string) (*Claims, error) {
	o := Options{Issuer: c.issuer, Audience: audience, JWKSURL: c.issuer + "/jwks"}
	if len(c.JWKS) > 0 {
		o.JWKS = c.JWKS
		o.JWKSURL = ""
	}
	return VerifyAccessToken(token, o)
}
func (c *Client) Decide(ctx context.Context, token, org, p string) (Decision, error) {
	t, e := c.credentials(ctx, "/v1/decisions")
	if e != nil {
		return Decision{}, e
	}
	return Decide(ctx, t, token, org, p)
}
