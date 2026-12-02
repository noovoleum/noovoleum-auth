package noovauth

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"os"
	"testing"
	"time"
)

type engineIngress struct{ base string }
type engineOffline struct{}

func (engineOffline) RoundTrip(*http.Request) (*http.Response, error) {
	return nil, errors.New("offline")
}
func (x engineIngress) RoundTrip(r *http.Request) (*http.Response, error) {
	clone := r.Clone(r.Context())
	u, _ := url.Parse(x.base)
	clone.URL.Scheme = u.Scheme
	clone.URL.Host = u.Host
	clone.Host = r.URL.Host
	return http.DefaultTransport.RoundTrip(clone)
}

// Invoked by the real-server proof while its throwaway database/server are alive.
func TestEngineLive(t *testing.T) {
	path := os.Getenv("NOOV_ENGINE_LIVE")
	if path == "" {
		t.Skip("requires live proof fixture")
	}
	raw, e := os.ReadFile(path)
	if e != nil {
		t.Fatal(e)
	}
	var f struct {
		Issuer, App, ClientID, Secret, Token, Audience, Org, Base, Cookie, PolicyPath, Member string
		JWKS                                                                                  json.RawMessage
	}
	if e = json.Unmarshal(raw, &f); e != nil {
		t.Fatal(e)
	}
	c := &Client{issuer: f.Issuer, app: f.App, clientID: f.ClientID, secret: f.Secret, JWKS: f.JWKS, HTTPClient: &http.Client{Transport: engineIngress{f.Base}}}
	ctx := context.Background()
	cache := &AuthorizationCache{}
	if e = c.SyncAuthorizationChanges(ctx, cache); e != nil {
		t.Fatal(e)
	}
	allowed, e := c.Authorize(ctx, cache, f.Token, f.Audience, f.Org, "nexus:box:read")
	if e != nil || !allowed {
		t.Fatalf("initial current authority: allowed=%v error=%v", allowed, e)
	}
	// Initialize each cursor BEFORE filling: first sync deliberately clears all cached grants.
	peer := &AuthorizationCache{}
	if e = c.SyncAuthorizationChanges(ctx, peer); e != nil {
		t.Fatal(e)
	}
	if ok, err := c.Authorize(ctx, peer, f.Token, f.Audience, f.Org, "nexus:box:read"); err != nil || !ok {
		t.Fatal("peer initial authority", err)
	}
	for _, local := range []*AuthorizationCache{cache, peer} {
		local.mu.Lock()
		n := len(local.entries)
		local.mu.Unlock()
		if n != 1 {
			t.Fatal("watcher proof requires one populated entry in each cache")
		}
	}
	watchCtx, cancel := context.WithCancel(ctx)
	done := make(chan struct{}, 2)
	for _, local := range []*AuthorizationCache{cache, peer} {
		go func(local *AuthorizationCache) {
			c.WatchAuthorizationChanges(watchCtx, local, nil)
			done <- struct{}{}
		}(local)
	}
	stopped := false
	stopWatchers := func() {
		if stopped {
			return
		}
		stopped = true
		cancel()
		for range 2 {
			select {
			case <-done:
			case <-time.After(2 * time.Second):
				t.Error("watcher cancellation blocked")
			}
		}
	}
	defer stopWatchers()
	headers := map[string]string{"Cookie": f.Cookie}
	if _, e = c.Administer(ctx, headers, f.PolicyPath+"/members/"+f.Member, "DELETE", nil, nil); e != nil {
		t.Fatal(e)
	}
	// Wait for BOTH watchers to observe at least the committed removal revision, not just any eviction.
	checkpoint := &AuthorizationCache{}
	if e = c.SyncAuthorizationChanges(ctx, checkpoint); e != nil {
		t.Fatal(e)
	}
	target, _ := revisionNumber(checkpoint.revision)
	deadline := time.Now().Add(3 * time.Second)
	for {
		observed := true
		for _, local := range []*AuthorizationCache{cache, peer} {
			local.mu.Lock()
			revision, valid := revisionNumber(local.revision)
			observed = observed && valid && revision >= target && len(local.entries) == 0
			local.mu.Unlock()
		}
		if observed {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("both watchers did not observe removal and evict")
		}
		time.Sleep(20 * time.Millisecond)
	}
	// A racing fill must fail closed with ErrExpired. Stable-denial assertions require quiescent watchers.
	stopWatchers()
	if e = c.SyncAuthorizationChanges(ctx, peer); e != nil {
		t.Fatal(e)
	}
	if ok, err := c.Authorize(ctx, peer, f.Token, f.Audience, f.Org, "nexus:box:read"); err != nil || ok {
		t.Fatal("peer retained old JWT authority", err)
	}
	if e = c.SyncAuthorizationChanges(ctx, cache); e != nil {
		t.Fatal(e)
	}
	allowed, e = c.Authorize(ctx, cache, f.Token, f.Audience, f.Org, "nexus:box:read")
	if e != nil || allowed {
		t.Fatalf("old JWT must not restore deleted attachment: allowed=%v error=%v", allowed, e)
	}
	if _, e = c.Administer(ctx, headers, f.PolicyPath+"/members/"+f.Member, "PUT", map[string]any{}, nil); e != nil {
		t.Fatal(e)
	}
	if e = c.SyncAuthorizationChanges(ctx, cache); e != nil {
		t.Fatal(e)
	}
	allowed, e = c.Authorize(ctx, cache, f.Token, f.Audience, f.Org, "nexus:box:read")
	if e != nil || !allowed {
		t.Fatalf("addition without relogin: allowed=%v error=%v", allowed, e)
	}
	// Replay the current cursor cannot extend any grant's hard lease.
	cache.mu.Lock()
	leases := map[string]authorizationEntry{}
	for k, v := range cache.entries {
		leases[k] = v
	}
	cache.mu.Unlock()
	if e = c.SyncAuthorizationChanges(ctx, cache); e != nil {
		t.Fatal(e)
	}
	cache.mu.Lock()
	for k, v := range leases {
		if got, ok := cache.entries[k]; ok && got.until.After(v.until) {
			t.Error("feed replay extended lease")
		}
	}
	cache.mu.Unlock()
	cache.mu.Lock()
	for k, v := range cache.entries {
		v.hardUntil = time.Now().Add(-time.Second)
		cache.entries[k] = v
	}
	cache.mu.Unlock()
	// Watchers were joined before deterministic fills and before changing transport configuration.
	c.HTTPClient = &http.Client{Transport: engineOffline{}}
	allowed, e = c.Authorize(ctx, cache, f.Token, f.Audience, f.Org, "nexus:box:read")
	if e == nil || allowed {
		t.Fatal("outage resurrected expired authority")
	}
}
