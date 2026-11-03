package noovauth

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	jose "github.com/go-jose/go-jose/v4"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"time"
)

var rejected = errors.New("noovauth: rejected")
var ident = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)
var perm = regexp.MustCompile(`^[a-z][a-z0-9_-]{1,31}:[a-z][a-z0-9_-]{0,31}(\.[a-z][a-z0-9_-]{0,31})*:[a-z][a-z0-9_-]{0,31}$`)
var role = regexp.MustCompile(`^[a-z][a-z0-9_-]{0,63}$`)
var slug = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{1,62}$`)

func Permission(p string) bool { return len(p) <= 128 && perm.MatchString(p) }

type Org struct {
	ID          string   `json:"id"`
	Slug        string   `json:"slug"`
	Name        string   `json:"name"`
	Kind        string   `json:"kind"`
	ParentID    *string  `json:"parent_id"`
	Path        []string `json:"path"`
	Scope       string   `json:"scope"`
	Roles       []string `json:"roles"`
	Permissions []string `json:"permissions"`
}
type OrgFacts struct {
	ID        string   `json:"id"`
	Audience  string   `json:"audience"`
	Path      []string `json:"path"`
	Status    string   `json:"status"`
	Eligible  bool     `json:"eligible"`
	Ceiling   []string `json:"ceiling"`
	Revision  string   `json:"revision"`
	ExpiresAt int64    `json:"expires_at"`
}

// Claims and OrgSet hold private verified state; callers cannot forge or mutate grants.
type Claims struct {
	raw      map[string]any
	orgs     []Org
	audience string
	exp      int64
	verified bool
}

func (c *Claims) Subject() string {
	if c == nil {
		return ""
	}
	s, _ := c.raw["sub"].(string)
	return s
}

type OrgSet struct {
	claims  *Claims
	items   []Org
	expires int64
}
type Options struct {
	Issuer, Audience string
	JWKS             json.RawMessage
	JWKSURL          string
	Now              int64
	Algorithms       []jose.SignatureAlgorithm
}
type Transport struct {
	BaseURL, Token string
	Client         *http.Client
}

func now(v int64) int64 {
	if v == 0 {
		return time.Now().Unix()
	}
	return v
}
func StrictJSON(b []byte) (map[string]any, error) {
	d := json.NewDecoder(bytes.NewReader(b))
	d.UseNumber()
	var walk func() (any, error)
	walk = func() (any, error) {
		t, e := d.Token()
		if e != nil {
			return nil, e
		}
		switch t {
		case json.Delim('{'):
			m := map[string]any{}
			for d.More() {
				k, e := d.Token()
				if e != nil {
					return nil, e
				}
				s, ok := k.(string)
				if !ok {
					return nil, rejected
				}
				if _, ok = m[s]; ok {
					return nil, rejected
				}
				v, e := walk()
				if e != nil {
					return nil, e
				}
				m[s] = v
			}
			_, e = d.Token()
			return m, e
		case json.Delim('['):
			a := []any{}
			for d.More() {
				v, e := walk()
				if e != nil {
					return nil, e
				}
				a = append(a, v)
			}
			_, e = d.Token()
			return a, e
		default:
			return t, nil
		}
	}
	v, e := walk()
	if e != nil {
		return nil, e
	}
	if _, e = d.Token(); e != io.EOF {
		return nil, rejected
	}
	m, ok := v.(map[string]any)
	if !ok {
		return nil, rejected
	}
	return m, nil
}
func text(v any) bool { s, ok := v.(string); return ok && s != "" }
func number(v any) (int64, bool) {
	n, ok := v.(json.Number)
	if !ok {
		return 0, false
	}
	i, e := n.Int64()
	return i, e == nil && i >= -9007199254740991 && i <= 9007199254740991
}
func arr(v any) ([]string, bool) {
	a, ok := v.([]any)
	if !ok {
		return nil, false
	}
	r := []string{}
	for _, v := range a {
		s, ok := v.(string)
		if !ok {
			return nil, false
		}
		r = append(r, s)
	}
	return r, true
}
func contains(a []string, s string) bool {
	for _, v := range a {
		if v == s {
			return true
		}
	}
	return false
}
func pathOK(p []string, id string, parent *string, check bool) bool {
	if len(p) < 1 || len(p) > 9 || p[len(p)-1] != id {
		return false
	}
	seen := map[string]bool{}
	for _, s := range p {
		if !ident.MatchString(s) || seen[s] {
			return false
		}
		seen[s] = true
	}
	if check {
		if len(p) == 1 {
			return parent == nil
		}
		return parent != nil && p[len(p)-2] == *parent
	}
	return true
}
func parseOrgs(v any) ([]Org, error) {
	a, ok := v.([]any)
	if !ok {
		return nil, rejected
	}
	out := []Org{}
	last := ""
	for _, v := range a {
		m, ok := v.(map[string]any)
		if !ok {
			return nil, rejected
		}
		for _, k := range []string{"id", "slug", "name", "kind", "scope"} {
			if _, ok = m[k].(string); !ok {
				return nil, rejected
			}
		}
		if _, ok = m["parent_id"]; !ok {
			return nil, rejected
		}
		var parent *string
		if m["parent_id"] != nil {
			s, ok := m["parent_id"].(string)
			if !ok || !ident.MatchString(s) {
				return nil, rejected
			}
			parent = &s
		}
		path, pok := arr(m["path"])
		roles, rok := arr(m["roles"])
		perms, qok := arr(m["permissions"])
		o := Org{m["id"].(string), m["slug"].(string), m["name"].(string), m["kind"].(string), parent, path, m["scope"].(string), roles, perms}
		if !pok || !rok || !qok || !ident.MatchString(o.ID) || !slug.MatchString(o.Slug) || !pathOK(path, o.ID, parent, true) {
			return nil, rejected
		}
		for _, r := range roles {
			if !role.MatchString(r) {
				return nil, rejected
			}
		}
		for i, p := range perms {
			if !Permission(p) || (i > 0 && perms[i-1] >= p) {
				return nil, rejected
			}
		}
		key := o.ID + "\x00" + o.Scope
		if last != "" && last >= key {
			return nil, rejected
		}
		last = key
		out = append(out, o)
	}
	return out, nil
}

var keyCache = struct {
	sync.Mutex
	m map[string]cacheEntry
}{m: map[string]cacheEntry{}}

type cacheEntry struct {
	set jose.JSONWebKeySet
	at  time.Time
}

func keys(o Options, kid string) (jose.JSONWebKeySet, error) {
	var s jose.JSONWebKeySet
	if o.JWKSURL == "" {
		e := json.Unmarshal(o.JWKS, &s)
		return s, e
	}
	keyCache.Lock()
	defer keyCache.Unlock()
	c, exists := keyCache.m[o.JWKSURL]
	if exists && (time.Since(c.at) < 60*time.Second || len(c.set.Key(kid)) > 0 && time.Since(c.at) < 5*time.Minute) {
		return c.set, nil
	}
	cl := &http.Client{Timeout: 10 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return rejected }}
	r, e := cl.Get(o.JWKSURL)
	if e != nil {
		return s, e
	}
	defer r.Body.Close()
	if r.StatusCode != 200 {
		return s, rejected
	}
	b, e := io.ReadAll(io.LimitReader(r.Body, 1<<20))
	if e != nil {
		return s, e
	}
	if e = json.Unmarshal(b, &s); e == nil {
		keyCache.m[o.JWKSURL] = cacheEntry{s, time.Now()}
	}
	return s, e
}
func VerifyAccessToken(token string, o Options) (*Claims, error)  { return verify(token, o, false) }
func VerifyMachineToken(token string, o Options) (*Claims, error) { return verify(token, o, true) }
func verify(token string, o Options, machine bool) (*Claims, error) {
	if len(token) > 6144 {
		return nil, rejected
	}
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return nil, rejected
	}
	hb, e := base64.RawURLEncoding.DecodeString(parts[0])
	if e != nil {
		return nil, e
	}
	h, e := StrictJSON(hb)
	if e != nil || h["typ"] != "at+jwt" {
		return nil, rejected
	}
	alg, sok := h["alg"].(string)
	algs := o.Algorithms
	if len(algs) == 0 {
		algs = []jose.SignatureAlgorithm{jose.ES256}
	}
	allowed := false
	for _, a := range algs {
		if string(a) == alg {
			allowed = true
		}
	}
	kid, kok := h["kid"].(string)
	if !sok || !allowed || !kok || kid == "" {
		return nil, rejected
	}
	ks, e := keys(o, kid)
	if e != nil {
		return nil, e
	}
	matched := ks.Key(kid)
	if len(matched) != 1 || matched[0].Algorithm != alg {
		return nil, rejected
	}
	sig, e := jose.ParseSigned(token, algs)
	if e != nil {
		return nil, e
	}
	payload, e := sig.Verify(matched[0].Key)
	if e != nil {
		return nil, e
	}
	c, e := StrictJSON(payload)
	if e != nil {
		return nil, e
	}
	if c["iss"] != o.Issuer {
		return nil, rejected
	}
	var aud []string
	if s, ok := c["aud"].(string); ok {
		aud = []string{s}
	} else {
		var ok bool
		aud, ok = arr(c["aud"])
		if !ok {
			return nil, rejected
		}
	}
	count := 0
	for _, s := range aud {
		u, e := url.Parse(s)
		if e != nil || u.Scheme != "https" || u.Host == "" {
			return nil, rejected
		}
		if s != o.Issuer+"/oauth2/userinfo" {
			count++
		}
	}
	if !contains(aud, o.Audience) || count != 1 {
		return nil, rejected
	}
	exp, ok := number(c["exp"])
	if !ok || now(o.Now) >= exp+30 {
		return nil, rejected
	}
	if v, exists := c["nbf"]; exists {
		n, ok := number(v)
		if !ok || n > now(o.Now)+30 {
			return nil, rejected
		}
	}
	if c["nv"] != "1" {
		return nil, rejected
	}
	for _, k := range []string{"iss", "sub", "jti", "nv", "client_id", "azp"} {
		if !text(c[k]) {
			return nil, rejected
		}
	}
	for _, k := range []string{"sub", "client_id", "azp"} {
		if !ident.MatchString(c[k].(string)) {
			return nil, rejected
		}
	}
	if c["client_id"] != c["azp"] {
		return nil, rejected
	}
	if _, ok = number(c["iat"]); !ok {
		return nil, rejected
	}
	for _, k := range []string{"nbf", "auth_time"} {
		if v, exists := c[k]; exists {
			if _, ok = number(v); !ok {
				return nil, rejected
			}
		}
	}
	for _, k := range []string{"sid", "email", "name", "scope"} {
		if v, exists := c[k]; exists {
			if _, ok = v.(string); !ok || k == "sid" && !text(v) {
				return nil, rejected
			}
		}
	}
	for _, k := range []string{"email_verified", "orgs_overflow"} {
		if v, exists := c[k]; exists {
			if _, ok = v.(bool); !ok {
				return nil, rejected
			}
		}
	}
	for _, k := range []string{"act", "cnf"} {
		if _, exists := c[k]; exists {
			return nil, rejected
		}
	}
	if v, exists := c["nv_crit"]; exists {
		a, ok := arr(v)
		if !ok || len(a) > 0 {
			return nil, rejected
		}
	}
	var orgs []Org
	if machine {
		for _, k := range []string{"orgs", "orgs_overflow", "sid", "email", "email_verified", "name", "auth_time"} {
			if _, exists := c[k]; exists {
				return nil, rejected
			}
		}
		scope, ok := c["scope"].(string)
		if !ok || c["sub"] != c["azp"] {
			return nil, rejected
		}
		if scope != "" {
			for _, s := range strings.Split(scope, " ") {
				if !regexp.MustCompile(`^[a-z][a-z0-9_.:-]{0,63}$`).MatchString(s) {
					return nil, rejected
				}
			}
		}
	} else {
		orgs, e = parseOrgs(c["orgs"])
		if e != nil {
			return nil, e
		}
		if c["orgs_overflow"] == true && len(orgs) != 0 {
			return nil, rejected
		}
	}
	return &Claims{c, orgs, o.Audience, exp, true}, nil
}
func Can(input any, org, p string, f *OrgFacts, at ...int64) bool {
	var c *Claims
	var items []Org
	var expiry int64
	switch v := input.(type) {
	case *Claims:
		c = v
		if c != nil {
			items = c.orgs
			expiry = c.exp
			if c.raw["orgs_overflow"] == true {
				return false
			}
		}
	case *OrgSet:
		if v != nil {
			c = v.claims
			items = v.items
			expiry = v.expires
		}
	default:
		return false
	}
	t := time.Now().Unix()
	if len(at) > 0 {
		t = at[0]
	}
	if c == nil || !c.verified || t >= expiry || !ident.MatchString(org) || !Permission(p) {
		return false
	}
	for _, o := range items {
		if o.Scope != "org" && o.Scope != "subtree" {
			continue
		}
		if !contains(o.Permissions, p) {
			continue
		}
		if o.ID == org {
			return true
		}
		if o.Scope == "subtree" && f != nil && f.ID == org && f.Audience == c.audience && pathOK(f.Path, f.ID, nil, false) && f.Status == "active" && f.Eligible && f.ExpiresAt > t && f.Revision != "" && contains(f.Ceiling, p) && contains(f.Path, o.ID) {
			return true
		}
	}
	return false
}

type HTTPError struct {
	Status int
	Code   string
}

func (e *HTTPError) Error() string { return fmt.Sprintf("noovauth HTTP %d %s", e.Status, e.Code) }
func request(ctx context.Context, t Transport, path, method string, body any, headers map[string]string) (map[string]any, string, error) {
	var b io.Reader
	if body != nil {
		raw, e := json.Marshal(body)
		if e != nil {
			return nil, "", e
		}
		b = bytes.NewReader(raw)
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	r, e := http.NewRequestWithContext(ctx, method, strings.TrimRight(t.BaseURL, "/")+path, b)
	if e != nil {
		return nil, "", e
	}
	r.Header.Set("Authorization", "Bearer "+t.Token)
	if body != nil {
		r.Header.Set("Content-Type", "application/json")
	}
	for k, v := range headers {
		r.Header.Set(k, v)
	}
	cl := t.Client
	if cl == nil {
		cl = &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return rejected }}
	}
	res, e := cl.Do(r)
	if e != nil {
		return nil, "", e
	}
	defer res.Body.Close()
	raw, e := io.ReadAll(io.LimitReader(res.Body, 4<<20))
	if e != nil {
		return nil, "", e
	}
	m, e := StrictJSON(raw)
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		code, _ := m["code"].(string)
		return nil, "", &HTTPError{res.StatusCode, code}
	}
	if e != nil {
		return nil, "", e
	}
	return m, res.Header.Get("ETag"), nil
}
func ResolveOrgs(ctx context.Context, c *Claims, t Transport, clock func() int64) (*OrgSet, error) {
	if c == nil || !c.verified {
		return nil, rejected
	}
	if clock == nil {
		clock = func() int64 { return time.Now().Unix() }
	}
	expiry := c.exp
	items := c.orgs
	if c.raw["orgs_overflow"] == true {
		items = []Org{}
		cursor, revision := "", ""
		seen := map[string]bool{}
		for {
			if clock() >= expiry {
				return nil, rejected
			}
			path := "/v1/me/orgs"
			if cursor != "" {
				path += "?cursor=" + url.QueryEscape(cursor)
			}
			b, _, e := request(ctx, t, path, "GET", nil, nil)
			if e != nil {
				return nil, e
			}
			page, e := parseOrgs(b["items"])
			if e != nil || len(page) > 200 || !text(b["revision"]) {
				return nil, rejected
			}
			rev := b["revision"].(string)
			if revision != "" && revision != rev {
				return nil, rejected
			}
			revision = rev
			ex, ok := number(b["expires_at"])
			if !ok {
				return nil, rejected
			}
			if ex < expiry {
				expiry = ex
			}
			if clock() >= expiry {
				return nil, rejected
			}
			items = append(items, page...)
			for i := 1; i < len(items); i++ {
				if items[i-1].ID+"\x00"+items[i-1].Scope >= items[i].ID+"\x00"+items[i].Scope {
					return nil, rejected
				}
			}
			v, exists := b["next_cursor"]
			if !exists {
				return nil, rejected
			}
			if v == nil {
				break
			}
			if !text(v) {
				return nil, rejected
			}
			cursor = v.(string)
			if seen[cursor] {
				return nil, rejected
			}
			seen[cursor] = true
		}
	}
	return &OrgSet{c, items, expiry}, nil
}
func OrgFactsClient(ctx context.Context, t Transport, c *Claims, id string) (*OrgFacts, error) {
	if c == nil || !c.verified || !ident.MatchString(id) {
		return nil, rejected
	}
	m, _, e := request(ctx, t, "/v1/orgs/"+id, "GET", nil, nil)
	if e != nil {
		return nil, e
	}
	for _, k := range []string{"id", "audience", "status", "revision"} {
		if !text(m[k]) {
			return nil, rejected
		}
	}
	if _, ok := m["eligible"].(bool); !ok {
		return nil, rejected
	}
	p, ok := arr(m["path"])
	if !ok || !pathOK(p, id, nil, false) {
		return nil, rejected
	}
	ceiling, ok := arr(m["ceiling"])
	if !ok {
		return nil, rejected
	}
	for _, p := range ceiling {
		if !Permission(p) {
			return nil, rejected
		}
	}
	ex, ok := number(m["expires_at"])
	if !ok || ex <= time.Now().Unix() || m["id"] != id || m["audience"] != c.audience {
		return nil, rejected
	}
	return &OrgFacts{id, c.audience, p, m["status"].(string), m["eligible"].(bool), ceiling, m["revision"].(string), ex}, nil
}

type Decision struct {
	Allow    bool
	Revision string
}

func Decide(ctx context.Context, t Transport, token, org, p string) (Decision, error) {
	if !ident.MatchString(org) || !Permission(p) {
		return Decision{}, rejected
	}
	m, _, e := request(ctx, t, "/v1/decisions", "POST", map[string]string{"token": token, "org": org, "permission": p}, nil)
	if e != nil {
		return Decision{}, e
	}
	a, ok := m["allow"].(bool)
	if !ok || !text(m["revision"]) {
		return Decision{}, rejected
	}
	return Decision{a, m["revision"].(string)}, nil
}
func RegisterPermissions(ctx context.Context, t Transport, app string, manifest any, etag string) (string, error) {
	if !regexp.MustCompile(`^[a-z][a-z0-9_-]{1,31}$`).MatchString(app) {
		return "", rejected
	}
	h := map[string]string{"If-None-Match": "*"}
	if etag != "" {
		h = map[string]string{"If-Match": etag}
	}
	_, tag, e := request(ctx, t, "/v1/apps/"+app, "PUT", manifest, h)
	return tag, e
}
func VerifyWebhook(raw []byte, headers map[string]string, secrets []string, at int64) (map[string]any, error) {
	stamp, id, sigs := headers["webhook-timestamp"], headers["webhook-id"], headers["webhook-signature"]
	if id == "" || !regexp.MustCompile(`^[0-9]+$`).MatchString(stamp) {
		return nil, rejected
	}
	var ts int64
	if _, e := fmt.Sscan(stamp, &ts); e != nil || ts > now(at)+300 || ts < now(at)-300 {
		return nil, rejected
	}
	valid := false
	for _, secret := range secrets {
		if !strings.HasPrefix(secret, "whsec_") {
			continue
		}
		key, e := base64.StdEncoding.DecodeString(secret[6:])
		if e != nil || len(key) < 16 {
			continue
		}
		mac := hmac.New(sha256.New, key)
		mac.Write([]byte(id + "." + stamp + "."))
		mac.Write(raw)
		expected := mac.Sum(nil)
		for _, s := range strings.Split(sigs, " ") {
			parts := strings.SplitN(s, ",", 2)
			if len(parts) != 2 || parts[0] != "v1" {
				continue
			}
			actual, e := base64.StdEncoding.DecodeString(parts[1])
			if e == nil {
				equal := hmac.Equal(actual, expected)
				valid = equal || valid
			}
		}
	}
	if !valid {
		return nil, rejected
	}
	m, e := StrictJSON(raw)
	if e != nil {
		return nil, e
	}
	version, ok := number(m["subject_version"])
	schema, sok := number(m["schema"])
	_, dok := m["data"].(map[string]any)
	if m["id"] != id || !text(m["type"]) || !text(m["subject"]) || !text(m["occurred_at"]) || !ok || version < 0 || !sok || schema != 1 || !dok {
		return nil, rejected
	}
	return m, nil
}

type claimsKey struct{}

func Middleware(o Options, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := r.Header.Get("Authorization")
		if !strings.HasPrefix(h, "Bearer ") {
			http.Error(w, "unauthorized", 401)
			return
		}
		c, e := VerifyAccessToken(strings.TrimPrefix(h, "Bearer "), o)
		if e != nil {
			http.Error(w, "unauthorized", 401)
			return
		}
		next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), claimsKey{}, c)))
	})
}
func FromContext(ctx context.Context) *Claims { c, _ := ctx.Value(claimsKey{}).(*Claims); return c }
