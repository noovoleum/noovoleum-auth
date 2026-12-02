package noovauth

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	jose "github.com/go-jose/go-jose/v4"
	"io"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"
)

type engineRoundTrip func(*http.Request) (*http.Response, error)

func (f engineRoundTrip) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }
func engineResponse(body any) *http.Response {
	b, _ := json.Marshal(body)
	return &http.Response{StatusCode: 200, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(string(b)))}
}
func engineFixture(t *testing.T) (*Client, string, string, map[string]any, jose.Signer) {
	t.Helper()
	raw, err := os.ReadFile("../../contract/vectors/vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var vectors []struct {
		ID, Token, Issuer, Audience string
		JWKS                        json.RawMessage
	}
	if err = json.Unmarshal(raw, &vectors); err != nil {
		t.Fatal(err)
	}
	for _, v := range vectors {
		if v.ID != "C4.1-typ-accept" {
			continue
		}
		raw, err = os.ReadFile("../../contract/vectors/TEST-ONLY-private.jwk.json")
		if err != nil {
			t.Fatal(err)
		}
		var key jose.JSONWebKey
		if err = json.Unmarshal(raw, &key); err != nil {
			t.Fatal(err)
		}
		header, _ := base64.RawURLEncoding.DecodeString(strings.Split(v.Token, ".")[0])
		var h map[string]any
		json.Unmarshal(header, &h)
		signer, err := jose.NewSigner(jose.SigningKey{Algorithm: jose.ES256, Key: key}, (&jose.SignerOptions{}).WithType("at+jwt").WithHeader("kid", h["kid"]))
		if err != nil {
			t.Fatal(err)
		}
		payload, _ := base64.RawURLEncoding.DecodeString(strings.Split(v.Token, ".")[1])
		var claims map[string]any
		json.Unmarshal(payload, &claims)
		claims["iat"] = time.Now().Unix()
		claims["exp"] = time.Now().Unix() + 300
		payload, _ = json.Marshal(claims)
		signed, err := signer.Sign(payload)
		if err != nil {
			t.Fatal(err)
		}
		token, err := signed.CompactSerialize()
		if err != nil {
			t.Fatal(err)
		}
		return &Client{issuer: v.Issuer, app: "dashboard", clientID: claims["azp"].(string), secret: "fixture", JWKS: v.JWKS}, token, v.Audience, claims, signer
	}
	t.Fatal("missing vector")
	return nil, "", "", nil, nil
}
func engineAwait[T any](t *testing.T, ch <-chan T) T {
	t.Helper()
	select {
	case v := <-ch:
		return v
	case <-time.After(2 * time.Second):
		t.Fatal("barrier timeout")
		var zero T
		return zero
	}
}
func TestAuthorizationFillOrdering(t *testing.T) {
	for _, newerAllow := range []bool{false, true} {
		t.Run(map[bool]string{false: "newer-deny", true: "newer-allow"}[newerAllow], func(t *testing.T) {
			c, token, aud, claims, _ := engineFixture(t)
			cache := &AuthorizationCache{}
			started := make(chan chan *http.Response, 2)
			c.HTTPClient = &http.Client{Transport: engineRoundTrip(func(r *http.Request) (*http.Response, error) {
				if strings.HasSuffix(r.URL.Path, "/oauth2/token") {
					return engineResponse(map[string]any{"access_token": "machine", "token_type": "Bearer", "expires_in": 300}), nil
				}
				release := make(chan *http.Response, 1)
				started <- release
				return <-release, nil
			})}
			type result struct {
				allow bool
				err   error
			}
			call := func() <-chan result {
				done := make(chan result, 1)
				go func() {
					a, e := c.Authorize(context.Background(), cache, token, aud, "o_1", "dashboard:box:read")
					done <- result{a, e}
				}()
				return done
			}
			old := call()
			releaseOld := engineAwait(t, started)
			newer := call()
			releaseNew := engineAwait(t, started)
			response := func(rev string, allow bool) *http.Response {
				p := []string{}
				if allow {
					p = []string{"dashboard:box:read"}
				}
				return engineResponse(map[string]any{"subject": claims["sub"], "client_id": c.clientID, "audience": aud, "org": "o_1", "permissions": p, "revision": rev, "expires_at": time.Now().Unix() + 300})
			}
			releaseNew <- response("2", newerAllow)
			if got := engineAwait(t, newer); got.err != nil || got.allow != newerAllow {
				t.Fatal("newer response", got)
			}
			releaseOld <- response("1", !newerAllow)
			if got := engineAwait(t, old); !errors.Is(got.err, ErrExpired) {
				t.Fatal("older fill was not rejected", got)
			}
			if got, e := c.Authorize(context.Background(), cache, token, aud, "o_1", "dashboard:box:read"); e != nil || got != newerAllow {
				t.Fatal("newer cached authority lost", got, e)
			}
		})
	}
}
func TestInvalidationDuringFillAndCancelledLateFeed(t *testing.T) {
	c, token, aud, claims, _ := engineFixture(t)
	cache := &AuthorizationCache{}
	raw, _ := os.ReadFile("../../contract/vectors/TEST-ONLY-private.jwk.json")
	var key jose.JSONWebKey
	json.Unmarshal(raw, &key)
	userParts := strings.Split(token, ".")
	hraw, _ := base64.RawURLEncoding.DecodeString(userParts[0])
	var h map[string]any
	json.Unmarshal(hraw, &h)
	signer, err := jose.NewSigner(jose.SigningKey{Algorithm: jose.ES256, Key: key}, (&jose.SignerOptions{}).WithType("noov-invalidation+jwt").WithHeader("kid", h["kid"]))
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().Unix()
	event := map[string]any{"app": "dashboard", "revision": "2", "reset": false, "events": []any{}, "iss": c.issuer, "aud": c.clientID, "iat": now, "exp": now + 30}
	payload, _ := json.Marshal(event)
	signed, _ := signer.Sign(payload)
	notification, _ := signed.CompactSerialize()
	feeds := make(chan chan *http.Response, 2)
	fills := make(chan chan *http.Response, 2)
	c.HTTPClient = &http.Client{Transport: engineRoundTrip(func(r *http.Request) (*http.Response, error) {
		if strings.HasSuffix(r.URL.Path, "/oauth2/token") {
			return engineResponse(map[string]any{"access_token": "machine", "token_type": "Bearer", "expires_in": 300}), nil
		}
		ch := make(chan *http.Response, 1)
		if strings.HasSuffix(r.URL.Path, "/changes") {
			feeds <- ch
		} else {
			fills <- ch
		}
		return <-ch, nil
	})}
	response := func() *http.Response {
		return engineResponse(map[string]any{"subject": claims["sub"], "client_id": c.clientID, "audience": aud, "org": "o_1", "permissions": []string{}, "revision": "2", "expires_at": now + 300})
	}
	feedResponse := func() *http.Response {
		return engineResponse(map[string]any{"app": "dashboard", "revision": "2", "reset": false, "events": []any{}, "notification": notification})
	}
	done := make(chan error, 1)
	go func() {
		_, e := c.Authorize(context.Background(), cache, token, aud, "o_1", "dashboard:box:read")
		done <- e
	}()
	fill := engineAwait(t, fills)
	sync := make(chan error, 1)
	go func() { sync <- c.SyncAuthorizationChanges(context.Background(), cache) }()
	engineAwait(t, feeds) <- feedResponse()
	if e := engineAwait(t, sync); e != nil {
		t.Fatal(e)
	}
	fill <- response()
	if e := engineAwait(t, done); !errors.Is(e, ErrExpired) {
		t.Fatal("invalidation accepted late fill", e)
	}
	go func() {
		_, e := c.Authorize(context.Background(), cache, token, aud, "o_1", "dashboard:box:read")
		done <- e
	}()
	engineAwait(t, fills) <- response()
	if e := engineAwait(t, done); e != nil {
		t.Fatal(e)
	}
	ctx, cancel := context.WithCancel(context.Background())
	go func() { sync <- c.SyncAuthorizationChanges(ctx, cache) }()
	late := engineAwait(t, feeds)
	cancel()
	event["reset"] = true
	payload, _ = json.Marshal(event)
	signed, _ = signer.Sign(payload)
	notification, _ = signed.CompactSerialize()
	late <- engineResponse(map[string]any{"app": "dashboard", "revision": "2", "reset": true, "events": []any{}, "notification": notification})
	if e := engineAwait(t, sync); e == nil {
		t.Fatal("cancelled feed applied")
	}
	cache.mu.Lock()
	defer cache.mu.Unlock()
	if len(cache.entries) != 1 {
		t.Fatal("cancelled feed cleared authority")
	}
}
