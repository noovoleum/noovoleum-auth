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
	jose "github.com/go-jose/go-jose/v4"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"
)

type Client struct {
	issuer, app, clientID, secret, key string
	HTTPClient                         *http.Client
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
func regexpApp(s string) bool { return len(s) >= 2 && len(s) <= 32 && role.MatchString(s) }
func (c *Client) credentials(ctx context.Context) (Transport, error) {
	endpoint := c.issuer + "/oauth2/token"
	form := url.Values{"grant_type": {"client_credentials"}, "resource": {"https://auth.noovoleum.com/v1/apps"}}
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
	u, _ := url.Parse(c.issuer)
	return Transport{BaseURL: u.Scheme + "://" + u.Host, Token: m["access_token"].(string), Client: c.HTTPClient}, nil
}
func (c *Client) RegisterPermissions(ctx context.Context, manifest any) error {
	t, e := c.credentials(ctx)
	if e != nil {
		return e
	}
	_, etag, e := request(ctx, t, "/v1/apps/"+c.app, "GET", nil, nil)
	if e != nil {
		var he *HTTPError
		if !errors.As(e, &he) || he.Status != 404 {
			return e
		}
		etag = ""
	} else if etag == "" {
		return errors.New("noovauth: missing ETag")
	}
	_, e = RegisterPermissions(ctx, t, c.app, manifest, etag)
	var he *HTTPError
	if errors.As(e, &he) && he.Status == 409 && he.Code == "stale_manifest" {
		if c.Log != nil {
			c.Log("noovauth: stale_manifest ignored")
		}
		return nil
	}
	return e
}
func (c *Client) VerifyAccessToken(token, audience string) (*Claims, error) {
	return VerifyAccessToken(token, Options{Issuer: c.issuer, Audience: audience, JWKSURL: c.issuer + "/jwks"})
}
func (c *Client) Decide(ctx context.Context, token, org, p string) (Decision, error) {
	t, e := c.credentials(ctx)
	if e != nil {
		return Decision{}, e
	}
	return Decide(ctx, t, token, org, p)
}
