package noovauth

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestSecretRedaction(t *testing.T) {
	c := &Client{secret: "DO_NOT_LEAK", key: "KEY_LEAK"}
	for _, s := range []string{fmt.Sprint(c), fmt.Sprintf("%+v", c), fmt.Sprintf("%#v", c), fmt.Sprintf("%s", c)} {
		if strings.Contains(s, "DO_NOT_LEAK") || strings.Contains(s, "KEY_LEAK") {
			t.Fatal("credential exposure")
		}
	}
}
func TestResourceCacheAndReplicaRace(t *testing.T) {
	var mu sync.Mutex
	counts := map[string]int{}
	stored := false
	s := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		if strings.HasSuffix(r.URL.Path, "/oauth2/token") {
			r.ParseForm()
			counts[r.Form.Get("resource")]++
			io.WriteString(w, `{"access_token":"machine","token_type":"Bearer","expires_in":600}`)
			return
		}
		if strings.HasSuffix(r.URL.Path, "/decisions") {
			io.WriteString(w, `{"allow":true,"revision":"r"}`)
			return
		}
		if r.Method == "GET" {
			if stored {
				w.Header().Set("ETag", `"1"`)
				io.WriteString(w, `{"manifest_version":1}`)
			} else {
				w.WriteHeader(404)
				io.WriteString(w, `{"code":"not_found"}`)
			}
			return
		}
		stored = true
		w.WriteHeader(412)
		io.WriteString(w, `{"code":"precondition_failed"}`)
	}))
	defer s.Close()
	c := &Client{issuer: s.URL + "/api/auth", app: "dashboard", clientID: "client", secret: "s", HTTPClient: s.Client()}
	var wg sync.WaitGroup
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if e := c.RegisterPermissions(context.Background(), map[string]any{"manifest_version": 1}); e != nil {
				t.Error(e)
			}
		}()
	}
	wg.Wait()
	for i := 0; i < 2; i++ {
		if _, e := c.Decide(context.Background(), "u", "o_1", "dashboard:box:read"); e != nil {
			t.Fatal(e)
		}
	}
	if counts[s.URL+"/v1/apps"] != 1 || counts[s.URL+"/v1/decisions"] != 1 {
		t.Fatal(counts)
	}
}
func TestReadOnlyClaims(t *testing.T) {
	c := &Claims{raw: map[string]any{"scope": "decisions", "client_id": "c", "nested": map[string]any{"x": "a"}}, orgs: []Org{{Path: []string{"o"}, Permissions: []string{"dashboard:box:read"}}}}
	if c.Scope() != "decisions" || c.ClientID() != "c" {
		t.Fatal("accessors")
	}
	o := c.Orgs()
	o[0].Permissions[0] = "bad"
	if c.orgs[0].Permissions[0] == "bad" {
		t.Fatal("mutable")
	}
	v, _ := c.Claim("nested")
	v.(map[string]any)["x"] = "bad"
	if c.raw["nested"].(map[string]any)["x"] == "bad" {
		t.Fatal("mutable claim")
	}
}
func TestMiddlewareProblem(t *testing.T) {
	w := httptest.NewRecorder()
	Middleware(Options{}, http.HandlerFunc(func(http.ResponseWriter, *http.Request) { t.Fatal("reached") })).ServeHTTP(w, httptest.NewRequest("GET", "/", nil))
	if w.Header().Get("WWW-Authenticate") == "" || w.Header().Get("Content-Type") != "application/problem+json" {
		t.Fatal(w.Header())
	}
	var b map[string]any
	if json.Unmarshal(w.Body.Bytes(), &b) != nil || b["code"] != "unauthorized" {
		t.Fatal(w.Body)
	}
}
func TestJWKSNegativeCache(t *testing.T) {
	var calls atomic.Int32
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { calls.Add(1); w.WriteHeader(503) }))
	defer s.Close()
	var wg sync.WaitGroup
	for i := 0; i < 10; i++ {
		wg.Add(1)
		go func() { defer wg.Done(); keys(Options{JWKSURL: s.URL}, "missing") }()
	}
	wg.Wait()
	if calls.Load() != 1 {
		t.Fatal(calls.Load())
	}
}
func TestWebhookReplayHook(t *testing.T) {
	b, _ := os.ReadFile("../../contract/vectors/vectors.json")
	var vs []struct {
		Profile string
		Raw     string `json:"raw_body"`
		Now     int64
		Headers map[string]string
		Secrets []string
		Expect  struct{ Valid bool }
	}
	json.Unmarshal(b, &vs)
	for _, v := range vs {
		if v.Profile == "webhook" && v.Expect.Valid {
			calls := 0
			_, e := VerifyWebhook([]byte(v.Raw), v.Headers, v.Secrets, v.Now, func(string) bool { calls++; return true })
			if e == nil || calls != 1 {
				t.Fatal(e, calls)
			}
			return
		}
	}
	t.Fatal("fixture absent")
}
func TestFactsCacheBound(t *testing.T) {
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprintf(w, `{"id":"o","audience":"https://app.example","path":["o"],"status":"active","eligible":true,"ceiling":[],"revision":"r","expires_at":%d}`, time.Now().Unix()+1000)
	}))
	defer s.Close()
	c := &Claims{verified: true, audience: "https://app.example"}
	f, e := OrgFactsClient(context.Background(), Transport{BaseURL: s.URL}, c, "o")
	if e != nil || f.ExpiresAt > time.Now().Unix()+300 {
		t.Fatal(e, f)
	}
}
func TestVersionError(t *testing.T) {
	b, _ := os.ReadFile("../../contract/vectors/vectors.json")
	var vs []struct {
		ID, Token, Issuer, Audience string
		Now                         int64
		JWKS                        json.RawMessage
	}
	json.Unmarshal(b, &vs)
	for _, v := range vs {
		if v.ID == "C1-nv-reject" {
			_, e := VerifyAccessToken(v.Token, Options{Issuer: v.Issuer, Audience: v.Audience, Now: v.Now, JWKS: v.JWKS})
			if !errors.Is(e, ErrVersion) {
				t.Fatal(e)
			}
			return
		}
	}
	t.Fatal("fixture")
}
func TestTokenExpiryCache(t *testing.T) {
	calls := 0
	s := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/oauth2/token") {
			calls++
			fmt.Fprintf(w, `{"access_token":"e30.%s.sig","token_type":"Bearer","expires_in":600}`, base64.RawURLEncoding.EncodeToString([]byte(fmt.Sprintf(`{"exp":%d}`, time.Now().Unix()+30))))
			return
		}
		io.WriteString(w, `{"allow":true,"revision":"r"}`)
	}))
	defer s.Close()
	c := &Client{issuer: s.URL, secret: "s", HTTPClient: s.Client()}
	for i := 0; i < 2; i++ {
		if _, e := c.Decide(context.Background(), "u", "o_1", "dashboard:box:read"); e != nil {
			t.Fatal(e)
		}
	}
	if calls != 2 {
		t.Fatal(calls)
	}
}
func TestRegistrationRetryBound(t *testing.T) {
	puts := 0
	s := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/oauth2/token") {
			io.WriteString(w, `{"access_token":"m","token_type":"Bearer"}`)
			return
		}
		if r.Method == "GET" {
			w.WriteHeader(404)
			io.WriteString(w, `{"code":"not_found"}`)
			return
		}
		puts++
		w.WriteHeader(412)
		io.WriteString(w, `{"code":"precondition_failed"}`)
	}))
	defer s.Close()
	c := &Client{issuer: s.URL, app: "dashboard", secret: "s", HTTPClient: s.Client()}
	if c.RegisterPermissions(context.Background(), map[string]any{"manifest_version": 1}) == nil || puts != 6 {
		t.Fatal(puts)
	}
}
