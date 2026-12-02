package noovauth

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"testing"
	"time"

	jose "github.com/go-jose/go-jose/v4"
)

func TestAuthorizationLeaseMonotonicBound(t *testing.T) {
	started := time.Now()
	for _, seconds := range []int64{2, 5, 300} {
		expiry := started.Unix() + seconds
		until, hard := authorizationLease(started, started.Unix()+300, expiry)
		want := time.Unix(expiry, 0).Sub(started)
		if want > 30*time.Second {
			want = 30 * time.Second
		}
		if hard.Sub(started) != want || !hard.Equal(until) {
			t.Fatal("elapsed lease differs from response ceiling", hard.Sub(started), want)
		}
		// The hard bound retains the monotonic component even when until is wall-only.
		if seconds < 30 && hard.String() == hard.Round(0).String() {
			t.Fatal("short lease lost monotonic clock")
		}
	}
}

func TestAuthenticatedCursorResetOrdering(t *testing.T) {
	c, token, aud, claims, _ := engineFixture(t)
	raw, err := os.ReadFile("../../contract/vectors/TEST-ONLY-private.jwk.json")
	if err != nil {
		t.Fatal(err)
	}
	var key jose.JSONWebKey
	if err = json.Unmarshal(raw, &key); err != nil {
		t.Fatal(err)
	}
	signer, err := jose.NewSigner(jose.SigningKey{Algorithm: jose.ES256, Key: key}, (&jose.SignerOptions{}).WithType("noov-invalidation+jwt").WithHeader("kid", key.KeyID))
	if err != nil {
		t.Fatal(err)
	}
	feed := func(rev string, reset bool) *http.Response {
		now := time.Now().Unix()
		b := map[string]any{"app": c.app, "revision": rev, "reset": reset, "events": []any{}}
		n := map[string]any{"app": c.app, "revision": rev, "reset": reset, "events": []any{}, "iss": c.issuer, "aud": c.clientID, "iat": now, "exp": now + 30}
		payload, e := json.Marshal(n)
		if e != nil {
			t.Fatal(e)
		}
		signed, e := signer.Sign(payload)
		if e != nil {
			t.Fatal(e)
		}
		b["notification"], e = signed.CompactSerialize()
		if e != nil {
			t.Fatal(e)
		}
		return engineResponse(b)
	}
	feeds := make(chan chan *http.Response, 4)
	fills := make(chan chan *http.Response, 4)
	cache := &AuthorizationCache{revision: "100", entries: map[string]authorizationEntry{"old": {revision: 100}}}
	c.HTTPClient = &http.Client{Transport: engineRoundTrip(func(r *http.Request) (*http.Response, error) {
		if r.URL.Path == "/api/auth/oauth2/token" {
			return engineResponse(map[string]any{"access_token": "machine", "token_type": "Bearer", "expires_in": 300}), nil
		}
		ch := make(chan *http.Response, 1)
		if r.URL.Path == "/v1/engine/changes" {
			feeds <- ch
		} else {
			fills <- ch
		}
		return <-ch, nil
	})}
	call := func() <-chan error {
		done := make(chan error, 1)
		go func() { done <- c.SyncAuthorizationChanges(context.Background(), cache) }()
		return done
	}
	authorize := func() <-chan error {
		done := make(chan error, 1)
		go func() {
			_, e := c.Authorize(context.Background(), cache, token, aud, "o_1", "dashboard:box:read")
			done <- e
		}()
		return done
	}
	// A signed lower non-reset and an unsigned reset cannot change the old cursor.
	for _, response := range []*http.Response{feed("90", false), engineResponse(map[string]any{"app": c.app, "revision": "90", "reset": true, "events": []any{}, "notification": "not.signed.invalid"})} {
		done := call()
		engineAwait(t, feeds) <- response
		if engineAwait(t, done) == nil || cache.revision != "100" || len(cache.entries) != 1 {
			t.Fatal("unverified/non-reset rewind accepted")
		}
	}
	oldFill := authorize()
	releaseOldFill := engineAwait(t, fills)
	lateFeed := call()
	releaseLateFeed := engineAwait(t, feeds)
	lateReset := call()
	releaseLateReset := engineAwait(t, feeds)
	reset := call()
	engineAwait(t, feeds) <- feed("90", true)
	if e := engineAwait(t, reset); e != nil || cache.revision != "90" || len(cache.entries) != 0 {
		t.Fatal("authenticated reset not adopted", e)
	}
	newFill := authorize()
	releaseNewFill := engineAwait(t, fills)
	response := func(rev string) *http.Response {
		return engineResponse(map[string]any{"subject": claims["sub"], "client_id": c.clientID, "audience": aud, "org": "o_1", "permissions": []string{}, "revision": rev, "expires_at": time.Now().Unix() + 300})
	}
	releaseOldFill <- response("100")
	if e := engineAwait(t, oldFill); !errors.Is(e, ErrExpired) {
		t.Fatal("pre-reset fill retained authority", e)
	}
	cache.mu.Lock()
	active := len(cache.fills)
	cache.mu.Unlock()
	if active != 1 {
		t.Fatal("old cleanup removed post-reset fill")
	}
	releaseNewFill <- response("90")
	if e := engineAwait(t, newFill); e != nil {
		t.Fatal("old floor prevented recovery", e)
	}
	releaseLateFeed <- feed("110", false)
	releaseLateReset <- feed("80", true)
	if engineAwait(t, lateFeed) == nil || engineAwait(t, lateReset) == nil || cache.revision != "90" || len(cache.entries) != 1 {
		t.Fatal("late pre-reset feed replaced newer state")
	}
	if allow, e := c.Authorize(context.Background(), cache, token, aud, "o_1", "dashboard:box:read"); e != nil || allow {
		t.Fatal("recovered deny cache lost", allow, e)
	}
}
