package noovauth

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	jose "github.com/go-jose/go-jose/v4"
)

type AppOnboarding struct {
	Audience    string   `json:"audience"`
	Redirects   []string `json:"redirects"`
	RegistryURL string   `json:"registry_url,omitempty"`
}
type AppUpdate struct {
	Disabled    *bool     `json:"disabled,omitempty"`
	Redirects   *[]string `json:"redirects,omitempty"`
	RegistryURL *string   `json:"registry_url,omitempty"`
}
type PolicyTemplate struct {
	Name        string   `json:"name"`
	Permissions []string `json:"permissions"`
	Version     int      `json:"version"`
}

func (c *Client) CreateApp(ctx context.Context, h map[string]string, app string, input AppOnboarding) (map[string]any, error) {
	return c.Administer(ctx, h, "/apps/"+url.PathEscape(app), "POST", input, nil)
}
func (c *Client) UpdateApp(ctx context.Context, h map[string]string, app string, input AppUpdate) (map[string]any, error) {
	return c.Administer(ctx, h, "/apps/"+url.PathEscape(app), "PATCH", input, nil)
}
func (c *Client) RotateAppSecret(ctx context.Context, h map[string]string, app string) (map[string]any, error) {
	return c.Administer(ctx, h, "/apps/"+url.PathEscape(app)+"/rotate-secret", "POST", map[string]any{}, nil)
}
func (c *Client) RevokeOldAppSecret(ctx context.Context, h map[string]string, app string) error {
	_, e := c.Administer(ctx, h, "/apps/"+url.PathEscape(app)+"/revoke-old", "POST", map[string]any{}, nil)
	return e
}
func (c *Client) PutPolicyTemplate(ctx context.Context, h map[string]string, org, id string, input PolicyTemplate) error {
	_, e := c.Administer(ctx, h, "/orgs/"+url.PathEscape(org)+"/templates/"+url.PathEscape(id), "PUT", input, nil)
	return e
}
func (c *Client) AttachPolicyTemplate(ctx context.Context, h map[string]string, org, id, member string, attached bool) error {
	method := "DELETE"
	var body any
	if attached {
		method = "PUT"
		body = map[string]any{}
	}
	_, e := c.Administer(ctx, h, "/orgs/"+url.PathEscape(org)+"/templates/"+url.PathEscape(id)+"/members/"+url.PathEscape(member), method, body, nil)
	return e
}

type authorizationEntry struct {
	permissions []string
	until       time.Time
	hardUntil   time.Time
	revision    int64
}

// AuthorizationCache belongs to ONE service instance. Restart creates an empty cache/cursor.
// Never persist grants or rebuild authority from JWT permissions. Share this object across handlers.
type authorizationFill struct {
	count    int
	revision int64
}

type AuthorizationCache struct {
	mu          sync.Mutex
	fills       map[string]*authorizationFill
	entries     map[string]authorizationEntry
	revision    string
	generation  uint64
	syncVersion uint64
}

func revisionNumber(v any) (int64, bool) {
	s, ok := v.(string)
	if !ok || s == "" || len(s) > 19 || len(s) > 1 && s[0] == '0' {
		return 0, false
	}
	n, e := strconv.ParseInt(s, 10, 64)
	return n, e == nil && n >= 0 && strconv.FormatInt(n, 10) == s
}

// Authorize reuses current authority for at most 30 seconds (also bounded by JWT expiry).
// A timeout/outage/replayed token never extends a cached lease. Use Decide for sensitive writes.
func (c *Client) Authorize(ctx context.Context, cache *AuthorizationCache, token, audience, org, permission string) (bool, error) {
	if cache == nil || !ident.MatchString(org) || !Permission(permission) {
		return false, rejected
	}
	started := time.Now()
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	claims, e := c.VerifyAccessToken(token, audience)
	if e != nil {
		return false, e
	}
	if claims.raw["azp"] != c.clientID {
		return false, rejected
	}
	h := sha256.Sum256([]byte(token))
	key := hex.EncodeToString(h[:]) + ":" + org
	cache.mu.Lock()
	generation := cache.generation
	if hit, ok := cache.entries[key]; ok && time.Now().Before(hit.until) && time.Now().Before(hit.hardUntil) {
		allowed := contains(hit.permissions, permission)
		cache.mu.Unlock()
		return allowed, nil
	}
	fill := cache.fills[key]
	if fill == nil {
		if len(cache.fills) >= 1024 {
			cache.mu.Unlock()
			return false, rejected
		}
		if cache.fills == nil {
			cache.fills = map[string]*authorizationFill{}
		}
		fill = &authorizationFill{revision: cache.entries[key].revision}
		cache.fills[key] = fill
	}
	fill.count++
	delete(cache.entries, key)
	cache.mu.Unlock()
	defer func() {
		cache.mu.Lock()
		defer cache.mu.Unlock()
		fill.count--
		if fill.count == 0 && cache.fills[key] == fill {
			delete(cache.fills, key)
		}
	}()
	transport, e := c.credentials(ctx, "/v1/decisions")
	if e != nil {
		return false, e
	}
	b, _, e := request(ctx, transport, "/v1/engine/authorization", "POST", map[string]string{"token": token, "org": org}, nil)
	if e != nil {
		return false, e
	}
	permissions, ok := arr(b["permissions"])
	exp, valid := number(b["expires_at"])
	responseRevision, revOK := revisionNumber(b["revision"])
	if !ok || !valid || !revOK || b["subject"] != claims.Subject() || b["client_id"] != c.clientID || b["audience"] != audience || b["org"] != org {
		return false, rejected
	}
	for _, p := range permissions {
		if !Permission(p) {
			return false, rejected
		}
	}
	until, hardUntil := authorizationLease(started, claims.exp, exp)
	cache.mu.Lock()
	defer cache.mu.Unlock()
	if !time.Now().Before(hardUntil) || !time.Now().Before(until) || generation != cache.generation || responseRevision < fill.revision || ctx.Err() != nil {
		return false, ErrExpired
	}
	if cache.revision != "" {
		current, _ := revisionNumber(cache.revision)
		response, _ := revisionNumber(b["revision"])
		if response < current {
			return false, ErrExpired
		}
	}
	if cache.entries == nil || len(cache.entries) >= 1024 {
		cache.entries = map[string]authorizationEntry{}
	}
	fill.revision = responseRevision
	cache.entries[key] = authorizationEntry{append([]string(nil), permissions...), until, hardUntil, responseRevision}
	return contains(permissions, permission), nil
}

// Project the wall-clock expiry onto started's monotonic clock. A later wall-clock
// rollback must not extend a short server lease to the general 30-second ceiling.
func authorizationLease(started time.Time, expiries ...int64) (time.Time, time.Time) {
	until := started.Add(30 * time.Second)
	for _, expiry := range expiries {
		if t := time.Unix(expiry, 0); t.Before(until) {
			until = t
		}
	}
	return until, started.Add(until.Sub(started))
}

func sameChangeEvents(a, b any) bool {
	x, ok := a.([]any)
	y, yes := b.([]any)
	if !ok || !yes || len(x) != len(y) {
		return false
	}
	for i, v := range x {
		p, ok := v.(map[string]any)
		q, yes := y[i].(map[string]any)
		if !ok || !yes {
			return false
		}
		if _, valid := revisionNumber(p["revision"]); !valid {
			return false
		}
		if _, valid := p["kind"].(string); !valid || p["revision"] != q["revision"] || p["kind"] != q["kind"] {
			return false
		}
	}
	return true
}

// SyncAuthorizationChanges immediately reads the durable feed. WatchAuthorizationChanges uses bounded wakeup by default.
// The signature envelope is a Noovoleum invalidation extension, not CAEP/SSF or signed grants.
func (c *Client) SyncAuthorizationChanges(ctx context.Context, cache *AuthorizationCache) error {
	return c.syncAuthorizationChanges(ctx, cache, false)
}
func (c *Client) syncAuthorizationChanges(ctx context.Context, cache *AuthorizationCache, wait bool) error {
	if cache == nil {
		return rejected
	}
	cache.mu.Lock()
	before := cache.revision
	version := cache.syncVersion
	cache.mu.Unlock()
	if before == "" {
		before = "0"
	}
	t, e := c.credentials(ctx, "/v1/decisions")
	if e != nil {
		return e
	}
	path := "/v1/engine/changes?after=" + before
	if wait {
		path += "&wait=8"
	}
	b, _, e := request(ctx, t, path, "GET", nil, nil)
	if e != nil {
		return e
	}
	rev, ok := revisionNumber(b["revision"])
	reset, rok := b["reset"].(bool)
	notification, nok := b["notification"].(string)
	if !ok || !rok || !nok || b["app"] != c.app {
		return rejected
	}
	parts := strings.Split(notification, ".")
	if len(parts) != 3 {
		return rejected
	}
	raw, e := base64.RawURLEncoding.DecodeString(parts[0])
	if e != nil {
		return e
	}
	header, e := StrictJSON(raw)
	if e != nil || header["typ"] != "noov-invalidation+jwt" || header["alg"] != "ES256" {
		return rejected
	}
	kid, _ := header["kid"].(string)
	options := Options{JWKSURL: c.issuer + "/jwks"}
	if len(c.JWKS) > 0 {
		options.JWKS = c.JWKS
		options.JWKSURL = ""
	}
	set, e := keys(options, kid)
	if e != nil {
		return e
	}
	jws, e := jose.ParseSigned(notification, []jose.SignatureAlgorithm{jose.ES256})
	if e != nil {
		return e
	}
	var payload []byte
	for _, key := range set.Key(kid) {
		if payload, e = jws.Verify(key.Key); e == nil {
			break
		}
	}
	if e != nil || payload == nil {
		return rejected
	}
	n, e := StrictJSON(payload)
	if e != nil {
		return e
	}
	exp, ex := number(n["exp"])
	iat, ia := number(n["iat"])
	now := time.Now().Unix()
	if !ex || !ia || exp <= now || exp > iat+30 || iat > now+5 || n["iss"] != c.issuer || n["aud"] != c.clientID || n["app"] != b["app"] || n["revision"] != b["revision"] || n["reset"] != reset {
		return rejected
	}
	if !sameChangeEvents(n["events"], b["events"]) {
		return rejected
	}
	cache.mu.Lock()
	defer cache.mu.Unlock()
	if ctx.Err() != nil {
		return ctx.Err()
	}
	// A fully authenticated response may reset a cursor after restore. Only the
	// first response from this sync version can apply, even if its cursor drops.
	if cache.syncVersion != version {
		return rejected
	}
	if cache.revision != "" {
		previous, _ := revisionNumber(cache.revision)
		if rev < previous && !reset {
			return rejected
		}
	}
	if reset {
		cache.fills = map[string]*authorizationFill{}
	}
	cache.syncVersion++
	if cache.revision == "" || reset || cache.revision != b["revision"] {
		cache.entries = map[string]authorizationEntry{}
		cache.generation++
	}
	cache.revision = b["revision"].(string)
	return nil
}

// WatchAuthorizationChanges runs once per replica until ctx is cancelled. Call in an application-owned goroutine.
func (c *Client) WatchAuthorizationChanges(ctx context.Context, cache *AuthorizationCache, onError func(error), pollFallback ...bool) {
	for {
		if ctx.Err() != nil {
			return
		}
		poll := len(pollFallback) > 0 && pollFallback[0]
		e := c.syncAuthorizationChanges(ctx, cache, !poll)
		if e != nil && ctx.Err() == nil && onError != nil {
			onError(e)
		}
		delay := 100 * time.Millisecond
		if e != nil || poll {
			delay = 5 * time.Second
		}
		timer := time.NewTimer(delay)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
		}
	}
}

// ProtectedResourceMetadata is RFC 9728 metadata to serve on the application's resource origin.
func (c *Client) ProtectedResourceMetadata(audience string) (map[string]any, error) {
	u, e := url.Parse(audience)
	if e != nil || u.Scheme != "https" || u.Host == "" || u.User != nil || u.Fragment != "" {
		return nil, rejected
	}
	return map[string]any{"resource": audience, "authorization_servers": []string{c.issuer}, "bearer_methods_supported": []string{"header"}}, nil
}

// Administer invokes session-protected app/template lifecycle APIs. No service credential substitutes for the operator.
func (c *Client) Administer(ctx context.Context, sessionHeaders map[string]string, path, method string, body any, preconditions map[string]string) (map[string]any, error) {
	if (!strings.HasPrefix(path, "/apps") && !strings.HasPrefix(path, "/orgs/")) || strings.Contains(path, "..") || strings.ContainsAny(path, "?#") {
		return nil, rejected
	}
	u, e := url.Parse(c.issuer)
	if e != nil {
		return nil, e
	}
	base := u.Scheme + "://" + u.Host
	headers := map[string]string{}
	for k, v := range sessionHeaders {
		headers[k] = v
	}
	for k, v := range preconditions {
		headers[k] = v
	}
	headers["Origin"] = base
	b, _, e := request(ctx, Transport{BaseURL: base, Client: c.HTTPClient}, "/v1/engine"+path, method, body, headers)
	return b, e
}
